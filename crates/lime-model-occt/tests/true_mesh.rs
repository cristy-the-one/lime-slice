//! The mesh of a curved face stays within the chord of its surface (cpp/true_mesh.cpp). Open CASCADE checks that on
//! free-form surfaces only. A bore through several rings on a spine is one cylinder with a window between each two rings
//! once a step merges its faces, and its mesh had triangles that cut across a ring: 1 mm inside a hole of 3.12 mm radius,
//! at a chord of 0.05 mm, in the view, the slice and the STL (found on 8.13.0). The mesh closed, so nothing was said.
//! A long loft with a point at one end is one face closed on itself, and two thirds of it lay flat on its seam: that mesh
//! closed too.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use base64::Engine;
use serde_json::{json, Value};

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ok(request: Value) -> Value {
    let reply = call(request);
    assert!(reply.get("error").is_none(), "{reply}");
    reply
}

fn kernel() -> bool {
    let first = call(json!({ "call": "open", "key": "probe", "box": [1.0, 1.0, 1.0] }));
    if first.get("error").is_some() {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {first}");
        return false;
    }
    true
}

fn triangles(positions: &Value) -> Vec<[[f64; 3]; 3]> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(positions.as_str().expect("positions")).expect("base64");
    let at: Vec<f64> = bytes.chunks_exact(4).map(|word| f64::from(f32::from_le_bytes(word.try_into().expect("four bytes")))).collect();
    at.chunks_exact(9).map(|t| [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]]).collect()
}

/// How near any triangle comes to the line through (x, 0) along Z, seen at 28 places on each.
fn nearest(mesh: &[[[f64; 3]; 3]], x: f64) -> f64 {
    let mut least = f64::INFINITY;
    for t in mesh {
        for i in 0..=6 {
            for j in 0..=(6 - i) {
                let (a, b) = (f64::from(i) / 6.0, f64::from(j) / 6.0);
                let at = |k: usize| a * t[0][k] + b * t[1][k] + (1.0 - a - b) * t[2][k];
                least = least.min((at(0) - x).hypot(at(1)));
            }
        }
    }
    least
}

/// Sides used by one triangle only, corners matched bit for bit.
fn open_sides(mesh: &[[[f64; 3]; 3]]) -> usize {
    let mut uses = std::collections::HashMap::new();
    let key = |p: [f64; 3]| p.map(|v| (v + 0.0).to_bits());
    for t in mesh {
        for k in 0..3 {
            let (a, b) = (key(t[k]), key(t[(k + 1) % 3]));
            if a != b {
                *uses.entry(if a < b { (a, b) } else { (b, a) }).or_insert(0) += 1;
            }
        }
    }
    uses.values().filter(|&&n| n == 1).count()
}

const X: f64 = 80.3;

fn cylinder(op: &str, z: [f64; 2], radius: f64) -> Value {
    json!({ "kind": "boolean", "op": op, "primitive": "cylinder", "origin": [X, 0.0, z[0]], "radius": radius, "height": z[1] - z[0], "merge": true })
}

/// Eight rings on a spine, as a recipe builds them: the rings in one step, then the bore through them all.
fn rings(key: &str, bore: Value, chord: f64, extra: Value) -> Value {
    let mut bands = vec![[8.4, 48.6]];
    for _ in 0..3 {
        bands = bands.iter().flat_map(|b: &[f64; 2]| { let t = (b[1] - b[0]) / 3.0; [[b[0], b[0] + t], [b[1] - t, b[1]]] }).collect();
    }
    let group = |which: &str, steps: Vec<Value>| json!({ "kind": "group", "label": "queued", "source": { "kind": "queue", "ops": steps.len() }, "steps": steps, "combine": which });
    ok(json!({ "call": "open", "key": key, "primitive": { "primitive": "box", "origin": [76.0, -0.9, 8.4], "size": [1.38, 1.8, 40.2] }, "chordMm": chord }));
    ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "op": group("fuse", bands.iter().map(|b| cylinder("fuse", *b, 3.8)).collect()), "mesh": false }));
    let mut last = json!({ "call": "apply", "key": key, "parent": 1, "node": 2, "op": group("cut", vec![bore]), "chordMm": chord });
    for (name, value) in extra.as_object().expect("fields") {
        last[name] = value.clone();
    }
    ok(last)
}

#[test]
fn a_bore_through_rings_is_as_wide_in_the_mesh_as_in_the_solid() {
    if !kernel() {
        return;
    }
    for chord in [0.05, 0.04, 0.06, 0.1, 0.2] {
        let key = format!("rings-{chord}");
        let reply = rings(&key, cylinder("cut", [0.0, 60.0], 3.12), chord, json!({}));
        let mesh = triangles(&reply["positions"]);
        let least = nearest(&mesh, X);
        assert!(least > 3.12 - 1.05 * chord, "chord {chord}: the mesh comes within {least:.3} mm of the axis of a bore of radius 3.12");
        assert_eq!(open_sides(&mesh), 0, "chord {chord}: the faces meet point for point");
        let seen = ok(json!({ "call": "testMesh", "key": key, "node": 2, "chordMm": chord }));
        assert!(seen["maxDeviationMm"].as_f64().expect("maxDeviationMm") <= 1.05 * chord, "chord {chord}: {seen}");
        assert!(seen["areaOffPct"].as_f64().expect("areaOffPct") < 2.0, "chord {chord}, nothing folded or missing: {seen}");
        assert_eq!(seen["unmeshed"], json!(0), "chord {chord}: {seen}");
    }
}

/// The volume a mesh encloses.
fn volume(mesh: &[[[f64; 3]; 3]]) -> f64 {
    let of = |[a, b, c]: &[[f64; 3]; 3]| a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    (mesh.iter().map(of).sum::<f64>() / 6.0).abs()
}

/// A slug along X: `n` ellipses, closer together towards the ends, and a point at its tail. `bend` waves it up and down.
fn slug(n: u32, long: f64, wide: f64, high: f64, bend: f64) -> Value {
    let mut sections: Vec<Value> = (0..n)
        .map(|k| {
            let x = -long / 2.0 * (std::f64::consts::PI * f64::from(k) / f64::from(n - 1)).cos();
            let fat = 0.1 + 0.9 * (1.0 - (2.0 * x / long).powi(4)).max(0.0).sqrt();
            let profile: Vec<[f64; 2]> = (0..40)
                .map(|i| {
                    let (sin, cos) = (std::f64::consts::TAU * f64::from(i) / 40.0).sin_cos();
                    [-high * fat * sin, wide * fat * cos]
                })
                .collect();
            json!({ "origin": [x, 0.0, bend * (6.0 * x / long).sin()], "turn": [0.0, 90.0, 0.0], "profile": profile, "smooth": true })
        })
        .collect();
    let tail = [long / 2.0 + 3.0, 0.0, bend * 3.0f64.sin()];
    sections.push(json!({ "origin": tail, "turn": [0.0, 0.0, 0.0], "apex": tail }));
    json!({ "kind": "loft", "op": "fuse", "maxDegree": 5, "sections": sections })
}

/// Without the check of cpp/true_mesh.cpp, 62 to 69 % of the skin of each of these is missing at 0.05 mm.
#[test]
fn a_long_loft_with_one_point_keeps_all_of_its_skin() {
    if !kernel() {
        return;
    }
    for (n, bend) in [(7, 0.0), (7, 6.0), (9, 0.0), (9, 6.0), (13, 6.0)] {
        for (chord, quality) in [(0.05, "plate"), (0.03, "plate"), (0.05, "display")] {
            let key = format!("slug-{n}-{bend}-{chord}-{quality}");
            let mut open = json!({ "call": "open", "key": key, "feature": slug(n, 250.0, 16.0, 12.0, bend), "chordMm": chord });
            if quality == "display" {
                open["meshQuality"] = json!("display");
            }
            let reply = ok(open);
            let mesh = triangles(if quality == "display" { &reply["display"]["positions"] } else { &reply["positions"] });
            let real = reply["volumeMm3"].as_f64().expect("volumeMm3");
            assert!((volume(&mesh) - real).abs() < 0.01 * real, "{key}: the mesh holds {:.0} of {real:.0} mm³", volume(&mesh));
            if quality == "display" {
                continue;
            }
            assert_eq!(open_sides(&mesh), 0, "{key}: the faces meet point for point");
            let seen = ok(json!({ "call": "testMesh", "key": key, "node": 0, "chordMm": chord }));
            assert!(seen["areaOffPct"].as_f64().expect("areaOffPct") < 1.0, "{key}, skin missing or folded: {seen}");
            assert!(seen["maxDeviationMm"].as_f64().expect("maxDeviationMm") <= 1.05 * chord, "{key}: {seen}");
            // The skin is ours at 0.05 mm: no more points than it takes.
            assert!(chord < 0.05 || seen["triangles"].as_u64().expect("triangles") < 20_000, "{key}: {seen}");
        }
    }
    // A cut through it: the new faces meet the skin, which is meshed with them again.
    let key = "slug-7-0-0.05-plate";
    let hole = json!({ "kind": "boolean", "op": "cut", "primitive": "cylinder", "origin": [20.0, 0.0, -30.0], "radius": 4.0, "height": 60.0 });
    let cut = ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "op": hole, "chordMm": 0.05 }));
    let (mesh, real) = (triangles(&cut["positions"]), cut["volumeMm3"].as_f64().expect("volumeMm3"));
    assert!((volume(&mesh) - real).abs() < 0.01 * real, "cut: the mesh holds {:.0} of {real:.0} mm³", volume(&mesh));
    assert!(nearest(&mesh, 20.0) > 4.0 - 0.0525, "the hole is {:.3} mm wide", nearest(&mesh, 20.0));
    assert_eq!(open_sides(&mesh), 0);
}

/// The Model view's own finer mesh, made from a copy.
#[test]
fn the_display_mesh_keeps_to_the_bore_too() {
    if !kernel() {
        return;
    }
    let reply = rings("rings-shown", cylinder("cut", [0.0, 60.0], 3.12), 0.05, json!({ "meshQuality": "display" }));
    let least = nearest(&triangles(&reply["display"]["positions"]), X);
    assert!(least > 3.12 - 0.0525, "the view's mesh comes within {least:.3} mm of the axis");
}

/// A step built on it, and the step asked for again: a face that keeps its mesh keeps it as it was held.
#[test]
fn a_later_step_leaves_the_bore_as_it_is() {
    if !kernel() {
        return;
    }
    rings("rings-later", cylinder("cut", [0.0, 60.0], 3.12), 0.05, json!({}));
    let side = json!({ "kind": "boolean", "op": "cut", "primitive": "box", "origin": [82.9, -0.5, 8.0], "size": [2.0, 1.0, 1.0] });
    let cut = ok(json!({ "call": "apply", "key": "rings-later", "parent": 2, "node": 3, "op": side, "chordMm": 0.05 }));
    let back = ok(json!({ "call": "goto", "key": "rings-later", "node": 2, "chordMm": 0.05 }));
    for reply in [&cut, &back] {
        let mesh = triangles(&reply["positions"]);
        assert!(nearest(&mesh, X) > 3.12 - 0.0525, "{}", nearest(&mesh, X));
        assert_eq!(open_sides(&mesh), 0);
    }
}
