//! Edits on pipes with no caps, round caps and point caps, along a straight line, the curved round-cap pipe's spline and
//! a helix: shell (a closed void, 0.5 and 0.2 mm), a fillet on an end edge, and moving a wall face 0.2 mm.
//!
//! Run on 8.0.2 against main e18d00c2 (capped walls rebuilt C1 at degree 14) and against the capped walls of this branch
//! (C0 where the frame's turning rate jumps, at the spline's own knots), every edit gave the same answer on both. The
//! point-capped fillets give 986.878366 / 1639.834330 mm³ on main and 991.529081 / 1667.392993 here, from the walls'
//! own volumes. Shelling a spline or helix pipe is refused on both, with or without caps: an uncapped Frenet-framed wall
//! is C0 at those knots on main as well, and BRepOffset_MakeOffset stops with BRepOffset_C0Geometry; main's capped walls
//! got past that check and were then refused as not valid solids. Moving a wall face is refused on both for every
//! curved, round-capped and point-capped pipe. The test holds what works on both. `LIME_REQUIRE_OCCT=1` makes a missing
//! kernel a failure.

use base64::Engine;
use serde_json::{json, Value};
use std::f64::consts::PI;

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn has_occt() -> bool {
    let caps = call(json!({ "call": "capabilities" }));
    if caps["stepMeshing"].as_bool() == Some(true) {
        return true;
    }
    assert!(
        std::env::var_os("LIME_REQUIRE_OCCT").is_none(),
        "Open CASCADE is required but not linked: {caps}"
    );
    false
}

fn decode<T>(b64: &str, word: fn([u8; 4]) -> T) -> Vec<T> {
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .expect("valid base64")
        .chunks_exact(4)
        .map(|w| word([w[0], w[1], w[2], w[3]]))
        .collect()
}

/// The edges of a reply as sampled polylines.
fn edges_of(reply: &Value) -> Vec<Vec<[f64; 3]>> {
    let points = decode(
        reply["edgePoints"].as_str().unwrap_or(""),
        f32::from_le_bytes,
    );
    let offsets = decode(
        reply["edgeOffsets"].as_str().unwrap_or(""),
        u32::from_le_bytes,
    );
    let mut out = Vec::new();
    for i in 0..offsets.len().saturating_sub(1) {
        let row: Vec<[f64; 3]> = (offsets[i] as usize..offsets[i + 1] as usize)
            .filter(|k| k * 3 + 2 < points.len())
            .map(|k| {
                [
                    points[k * 3] as f64,
                    points[k * 3 + 1] as f64,
                    points[k * 3 + 2] as f64,
                ]
            })
            .collect();
        out.push(row);
    }
    out
}

/// The first edge lying in the start section's plane (origin, normal): the start end's own edge.
fn end_edge(reply: &Value, origin: [f64; 3], normal: [f64; 3]) -> Option<usize> {
    edges_of(reply).iter().position(|row| {
        row.len() >= 2
            && row.iter().all(|p| {
                ((p[0] - origin[0]) * normal[0]
                    + (p[1] - origin[1]) * normal[1]
                    + (p[2] - origin[2]) * normal[2])
                    .abs()
                    < 1e-3
            })
    })
}

struct Pipe {
    name: &'static str,
    feature: Value,
    start: [f64; 3],
    start_normal: [f64; 3],
    /// A ray [origin, direction] that meets a wall face first.
    wall_ray: [f64; 6],
}

fn section(origin: [f64; 3], turn: [f64; 3]) -> Value {
    json!({ "origin": origin, "turn": turn, "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]] })
}

fn with_caps(mut feature: Value, caps: Option<&str>) -> Value {
    if let Some(cap) = caps {
        feature["capStart"] = json!(cap);
        feature["capEnd"] = json!(cap);
    }
    feature
}

fn curved(caps: Option<&str>) -> Pipe {
    let w = 93.814075f64.to_radians();
    Pipe {
        name: "curved",
        feature: with_caps(
            json!({
                "kind": "sweep", "op": "fuse",
                "sections": [section([0.0, 0.0, 0.0], [90.0, 0.0, 93.814075])],
                "spine": { "kind": "spline", "through": [[0.0, 0.0, 0.0], [15.0, 1.0, 0.0], [30.0, 4.0, 1.0], [45.0, 6.0, 1.0], [60.0, 4.0, 0.0]] },
                "mode": { "kind": "correctedFrenet" }
            }),
            caps,
        ),
        start: [0.0, 0.0, 0.0],
        start_normal: [w.sin(), -w.cos(), 0.0],
        wall_ray: [30.0, 4.0, 20.0, 0.0, 0.0, -1.0],
    }
}

fn straight(caps: Option<&str>) -> Pipe {
    Pipe {
        name: "straight",
        feature: with_caps(
            json!({
                "kind": "sweep", "op": "fuse",
                "sections": [section([0.0, 0.0, 0.0], [0.0, 0.0, 0.0])],
                "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [{ "kind": "line", "to": [0.0, 0.0, 40.0] }] }
            }),
            caps,
        ),
        start: [0.0, 0.0, 0.0],
        start_normal: [0.0, 0.0, 1.0],
        wall_ray: [20.0, 0.0, 20.0, -1.0, 0.0, 0.0],
    }
}

fn helix(caps: Option<&str>) -> Pipe {
    let (radius, pitch, per_turn) = (15.0, 40.0, 24usize);
    let micron = |v: f64| (v * 1e6).round() / 1e6;
    let through: Vec<[f64; 3]> = (0..=per_turn)
        .map(|i| {
            let t = i as f64 / per_turn as f64;
            let a = 2.0 * PI * t;
            [
                micron(radius * a.cos()),
                micron(radius * a.sin()),
                micron(pitch * t),
            ]
        })
        .collect();
    let tilt = micron(-(2.0 * PI * radius).atan2(pitch).to_degrees());
    let length = ((2.0 * PI * radius).powi(2) + pitch * pitch).sqrt();
    Pipe {
        name: "helix",
        feature: with_caps(
            json!({
                "kind": "sweep", "op": "fuse",
                "sections": [section([radius, 0.0, 0.0], [tilt, 0.0, 0.0])],
                "spine": { "kind": "spline", "through": through }
            }),
            caps,
        ),
        start: [radius, 0.0, 0.0],
        start_normal: [0.0, 2.0 * PI * radius / length, pitch / length],
        wall_ray: [-30.0, 0.0, 20.0, 1.0, 0.0, 0.0],
    }
}

/// One edit on a fresh copy of the pipe: "ok <volume>" or "refused: <sentence>".
fn edit(pipe: &Pipe, caps: &str, what: &str) -> String {
    let key = format!("edit-{}-{caps}-{what}", pipe.name);
    let opened = call(json!({ "call": "open", "key": &key, "feature": pipe.feature }));
    if let Some(error) = opened.get("error") {
        return format!("pipe refused: {error}");
    }
    let op = match what {
        "shell" => json!({ "kind": "shell", "thickness": 0.5, "openFaces": [] }),
        "shell-thin" => json!({ "kind": "shell", "thickness": 0.2, "openFaces": [] }),
        "fillet" => match end_edge(&opened, pipe.start, pipe.start_normal) {
            Some(edge) => json!({ "kind": "fillet", "edges": [edge], "size": 0.3 }),
            None => {
                call(json!({ "call": "close", "key": &key }));
                return "no end edge found".into();
            }
        },
        _ => {
            let hit = call(
                json!({ "call": "surfaceAt", "key": &key, "node": 0, "rays": [pipe.wall_ray] }),
            );
            let face = hit["hits"][0]["faceIndex"]
                .as_i64()
                .expect("the wall ray hits a face");
            json!({ "kind": "moveFaces", "faces": [{ "face": face, "distance": 0.2 }] })
        }
    };
    let reply = call(json!({ "call": "apply", "key": &key, "parent": 0, "node": 1, "op": op }));
    call(json!({ "call": "close", "key": &key }));
    match reply.get("error") {
        Some(error) => format!("refused: {error}"),
        None => match reply["volumeMm3"].as_f64() {
            Some(volume) if volume.is_finite() && volume > 0.0 => format!("ok {volume}"),
            _ => format!("no volume: {}", reply["volumeMm3"]),
        },
    }
}

#[test]
fn edits_on_capped_and_bare_pipes() {
    if !has_occt() {
        return;
    }
    let mut problems = Vec::new();
    for caps in ["none", "round", "point"] {
        let cap = if caps == "none" { None } else { Some(caps) };
        for pipe in [straight(cap), curved(cap), helix(cap)] {
            for what in ["shell", "shell-thin", "fillet", "move"] {
                let got = edit(&pipe, caps, what);
                println!("EDIT {} caps={caps} {what}: {got}", pipe.name);
                // What works on main e18d00c2 has to keep working.
                let works_on_main = matches!(
                    (pipe.name, caps, what),
                    (_, "none" | "point", "fillet")
                        | ("straight", "none" | "point", "shell" | "shell-thin")
                        | ("straight", "none", "move")
                );
                if works_on_main && !got.starts_with("ok ") {
                    problems.push(format!("{} caps={caps} {what}: {got}", pipe.name));
                }
            }
        }
    }
    assert!(
        problems.is_empty(),
        "edits that work on main fail here:\n{}",
        problems.join("\n")
    );
}
