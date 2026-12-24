//! A face that closes on itself is meshed on its own surface, never flat onto its seam. A loft with a point at both ends is
//! one such face. At chords from 0.046 to 0.051 mm Open CASCADE 8.0.2 put no point inside this one and joined the two sides
//! of its seam: the mesh closed, enclosed nothing, and was sliced and exported (found on 8.12.0, whose chord is 0.05 mm).
//! A chord a little off that range is meshed right, so such a face is meshed again, finer (`fell_onto_seam`, kernel.cpp).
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

/// A body along X through five rounded sections, `even` for plain ellipses, with a point at both ends.
fn body(even: bool) -> Value {
    let power = if even { 1.0 } else { 0.86 };
    let mut sections = vec![json!({ "origin": [-65.0, 0.0, 27.0], "turn": [0.0, 0.0, 0.0], "apex": [-65.0, 0.0, 27.0] })];
    for [x, low, high, wide] in [[-60.0, 14.0, 42.0, 8.5], [-50.0, 8.0, 54.0, 13.0], [0.0, 2.0, 50.0, 15.6], [50.0, 4.0, 68.0, 15.0], [60.0, 14.0, 40.0, 8.0]] {
        let (half, middle): (f64, f64) = ((high - low) / 2.0, (high + low) / 2.0);
        let profile: Vec<[f64; 2]> = (0..40)
            .map(|i| {
                let (sin, cos) = (std::f64::consts::TAU * f64::from(i) / 40.0).sin_cos();
                let out = |v: f64| if v == 0.0 { 0.0 } else { v.signum() * v.abs().powf(power) };
                [-half * out(sin), wide * out(cos)]
            })
            .collect();
        sections.push(json!({ "origin": [x, 0.0, middle], "turn": [0.0, 90.0, 0.0], "profile": profile, "smooth": true }));
    }
    sections.push(json!({ "origin": [65.0, 0.0, 27.0], "turn": [0.0, 0.0, 0.0], "apex": [65.0, 0.0, 27.0] }));
    json!({ "kind": "loft", "op": "fuse", "maxDegree": 5, "sections": sections })
}

/// The volume a triangle soup encloses, and its box.
fn meshed(positions: &Value) -> (f64, [f64; 6]) {
    let bytes = base64::engine::general_purpose::STANDARD.decode(positions.as_str().expect("positions")).expect("base64");
    let at: Vec<f64> = bytes.chunks_exact(4).map(|word| f64::from(f32::from_le_bytes(word.try_into().expect("four bytes")))).collect();
    let corners: Vec<[f64; 3]> = at.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    let mut volume = 0.0;
    let mut range = [f64::INFINITY, f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for t in corners.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]];
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0;
    }
    for p in &corners {
        for k in 0..3 {
            range[k] = range[k].min(p[k]);
            range[k + 3] = range[k + 3].max(p[k]);
        }
    }
    (volume.abs(), range)
}

#[test]
fn a_loft_with_a_point_at_both_ends_is_meshed_whole() {
    let first = call(json!({ "call": "open", "key": "probe", "box": [1.0, 1.0, 1.0] }));
    if first.get("error").is_some() {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {first}");
        return;
    }
    for even in [false, true] {
        for chord in [0.05, 0.048, 0.0505, 0.06, 0.1] {
            let key = format!("body-{even}-{chord}");
            let reply = ok(json!({ "call": "open", "key": key, "feature": body(even), "chordMm": chord }));
            let real = reply["volumeMm3"].as_f64().expect("volumeMm3");
            let (volume, range) = meshed(&reply["positions"]);
            assert!((volume - real).abs() < 0.01 * real, "even {even}, chord {chord}: the mesh holds {volume:.0} of {real:.0} mm³");
            assert!(range[1] < -14.0 && range[4] > 14.0 && range[5] - range[2] > 60.0, "even {even}, chord {chord}: {range:?}");
        }
    }
    // Asked again, and for a step built on it: the face keeps its mesh, and the faces of the cut meet it.
    let key = "body-false-0.05";
    let cut = ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.05,
        "op": { "kind": "boolean", "op": "cut", "primitive": "cylinder", "origin": [0.0, 0.0, -5.0], "radius": 4.0, "height": 100.0 } }));
    let real = cut["volumeMm3"].as_f64().expect("volumeMm3");
    let (volume, _) = meshed(&cut["positions"]);
    assert!((volume - real).abs() < 0.01 * real, "after a cut the mesh holds {volume:.0} of {real:.0} mm³");
    let again = ok(json!({ "call": "goto", "key": key, "node": 0, "chordMm": 0.05 }));
    let (volume, _) = meshed(&again["positions"]);
    assert!((volume - again["volumeMm3"].as_f64().unwrap()).abs() < 0.01 * volume, "{volume}");
}

/// The Model view's finer mesh is its own, made from a copy: it is looked at in the same way.
#[test]
fn the_display_mesh_is_whole_too() {
    let reply = call(json!({ "call": "open", "key": "shown", "feature": body(false), "chordMm": 0.05, "meshQuality": "display" }));
    if reply.get("error").is_some() {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {reply}");
        return;
    }
    let (_, range) = meshed(&reply["display"]["positions"]);
    assert!(range[1] < -14.0 && range[4] > 14.0 && range[5] - range[2] > 60.0, "{range:?}");
}
