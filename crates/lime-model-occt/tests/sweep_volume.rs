//! The mass a sweep stores and the fixed-order mass `volume_of` computes.
//!
//! `volumePaths` is a debug hook. It runs `BRepGProp::VolumeProperties` and `integrated_volume`
//! on the solid the step holds and prints both masses as hex bits. A root sweep with one pipe
//! integrates that solid once. A hollow sweep integrates the outer, the hole, and the cut.

use serde_json::{json, Value};

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn has_occt() -> bool {
    let caps = call(json!({ "call": "capabilities" }));
    if caps["stepMeshing"].as_bool() == Some(true) {
        return true;
    }
    if std::env::var_os("LIME_REQUIRE_OCCT").is_some() {
        panic!("Open CASCADE is required (LIME_REQUIRE_OCCT is set) but not linked: {caps}");
    }
    false
}

fn stat(key: &str) -> i64 {
    let stats: Value = serde_json::from_str(&lime_model_occt::stats()).expect("stats");
    stats[key]
        .as_i64()
        .unwrap_or_else(|| panic!("{key} in {stats}"))
}

struct Row {
    name: &'static str,
    /// `1` for one pipe. `3` for a hollow pipe: outer, hole, and the cut.
    want_volumes: i64,
    volumes: i64,
    paths: Value,
}

fn open_sweep(key: &str, feature: Value) -> (Value, i64, i64) {
    let volumes = stat("volumes");
    let volume_us = stat("volumeUs");
    let reply = call(json!({
        "call": "open",
        "key": key,
        "feature": feature,
        "quiet": true
    }));
    assert!(reply.get("error").is_none(), "{key} -> {reply}");
    (
        reply,
        stat("volumes") - volumes,
        stat("volumeUs") - volume_us,
    )
}

fn paths_of(key: &str) -> Value {
    call(json!({ "call": "volumePaths", "key": key, "node": 0 }))
}

fn close(key: &str) {
    let reply = call(json!({ "call": "close", "key": key }));
    assert!(reply.get("error").is_none(), "{reply}");
}

fn square() -> Value {
    json!({
        "origin": [0.0, 0.0, 0.0],
        "turn": [0.0, 0.0, 0.0],
        "profile": [[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]]
    })
}

fn line_spine(x: f64) -> Value {
    json!({
        "kind": "segments",
        "start": [x, 0.0, 0.0],
        "segments": [{ "kind": "line", "to": [x, 0.0, 40.0] }]
    })
}

fn circle_loop(r: f64) -> Value {
    json!({
        "start": [r, 0.0],
        "segments": [
            { "kind": "arc", "through": [0.0, r], "to": [-r, 0.0] },
            { "kind": "arc", "through": [0.0, -r], "to": [r, 0.0] }
        ]
    })
}

fn nurbs_spine() -> Value {
    json!({
        "kind": "nurbs",
        "poles": [[0.0, 0.0, 0.0], [0.0, 0.0, 15.0], [15.0, 10.0, 30.0], [30.0, 10.0, 30.0]],
        "degree": 3
    })
}

/// The curved round-cap pipe from `mcp/pipe-caps-occt.test.ts`: one square at the path start,
/// a spline through that path, round caps. The section turn is what `bendingPathSweep` writes.
fn curved_round_cap() -> Value {
    json!({
        "kind": "sweep",
        "op": "fuse",
        "sections": [{
            "origin": [0.0, 0.0, 0.0],
            "turn": [90.0, 0.0, 93.814075],
            "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
        }],
        "spine": {
            "kind": "spline",
            "through": [[0.0, 0.0, 0.0], [15.0, 1.0, 0.0], [30.0, 4.0, 1.0], [45.0, 6.0, 1.0], [60.0, 4.0, 0.0]]
        },
        "mode": { "kind": "correctedFrenet" },
        "capStart": "round",
        "capEnd": "round"
    })
}

fn measure(name: &'static str, key: &str, feature: Value, want_volumes: i64) -> Row {
    let (_reply, volumes, volume_us) = open_sweep(key, feature);
    let paths = paths_of(key);
    println!(
        "SWEEP name={name} volumes={volumes} volumeUs={volume_us} properties={} bits={} integrated={} bits={} stored={} equal={}",
        paths["volumeProperties"],
        paths["volumePropertiesBits"],
        paths["integratedVolume"],
        paths["integratedVolumeBits"],
        paths["stored"],
        paths["equal"]
    );
    close(key);
    Row {
        name,
        want_volumes,
        volumes,
        paths,
    }
}

#[test]
fn sweep_masses_and_one_integration_per_solid() {
    if !has_occt() {
        return;
    }

    let elbow = |transition: &str| {
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 4.0 }],
            "spine": { "kind": "polyline", "points": [[0.0, 0.0, 0.0], [0.0, 0.0, 20.0], [20.0, 0.0, 20.0]] },
            "transition": transition
        })
    };
    let ring = json!({ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 3.0 });
    let bend = |to: [f64; 3], transition: &str| {
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [ring.clone()],
            "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [
                { "kind": "line", "to": [0.0, 0.0, 20.0] },
                { "kind": "line", "to": to }
            ] },
            "transition": transition
        })
    };

    let mut rows = Vec::new();
    rows.push(measure(
        "curved-round-cap",
        "vol-curved-round",
        curved_round_cap(),
        1,
    ));
    rows.push(measure("elbow-round", "vol-elbow-round", elbow("round"), 1));
    rows.push(measure("elbow-right", "vol-elbow-right", elbow("right"), 1));
    rows.push(measure(
        "nurbs-rod",
        "vol-nurbs-rod",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 4.0 }],
            "spine": nurbs_spine()
        }),
        1,
    ));
    rows.push(measure(
        "nurbs-hollow",
        "vol-nurbs-hollow",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [0.0, 0.0, 0.0],
                "turn": [0.0, 0.0, 0.0],
                "loops": [circle_loop(4.0), circle_loop(2.0)]
            }],
            "spine": nurbs_spine()
        }),
        3,
    ));
    rows.push(measure(
        "taper",
        "vol-taper",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{ "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0], "radius": 5.0 }],
            "spine": { "kind": "polyline", "points": [[0.0, 0.0, 0.0], [0.0, 0.0, 20.0]] },
            "scale": [[0.0, 1.0], [1.0, 2.0]]
        }),
        1,
    ));
    rows.push(measure(
        "twist",
        "vol-twist",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [square()],
            "spine": { "kind": "polyline", "points": [[0.0, 0.0, 0.0], [0.0, 0.0, 30.0]] },
            "twistDeg": 90.0
        }),
        1,
    ));
    rows.push(measure(
        "aux-spine",
        "vol-aux",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [square()],
            "spine": line_spine(0.0),
            "mode": { "kind": "auxSpine", "spine": line_spine(10.0) }
        }),
        1,
    ));
    rows.push(measure(
        "spline-through",
        "vol-spline",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [ring.clone()],
            "spine": { "kind": "spline", "through": [[0.0, 0.0, 0.0], [0.0, 0.0, 20.0], [20.0, 0.0, 20.0]] }
        }),
        1,
    ));
    rows.push(measure(
        "transformed-gentle",
        "vol-transformed",
        bend([1.0, 0.0, 40.0], "transformed"),
        1,
    ));
    rows.push(measure(
        "elbow-ring-round",
        "vol-ring-round",
        bend([20.0, 0.0, 20.0], "round"),
        1,
    ));
    rows.push(measure(
        "elbow-ring-right",
        "vol-ring-right",
        bend([20.0, 0.0, 20.0], "right"),
        1,
    ));

    let mut problems = Vec::new();
    for row in &rows {
        let equal = row.paths["equal"].as_bool().unwrap_or(false);
        if !equal {
            problems.push(format!(
                "{} VolumeProperties {} ({}) integrated_volume {} ({})",
                row.name,
                row.paths["volumeProperties"],
                row.paths["volumePropertiesBits"],
                row.paths["integratedVolume"],
                row.paths["integratedVolumeBits"]
            ));
        }
        if row.volumes != row.want_volumes {
            problems.push(format!(
                "{} integrations {} want {} (one per solid; a hollow cut is not integrated again)",
                row.name, row.volumes, row.want_volumes
            ));
        }
    }
    assert!(
        problems.is_empty(),
        "sweep volume paths:\n{}",
        problems.join("\n")
    );
}
