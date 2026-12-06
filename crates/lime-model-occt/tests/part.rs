//! Fasteners and pulleys (docs/plan-mech-parts.md, sections 4, 5.1 and 9). The analytic box and volume are computed
//! here from the plan's rows. They are not read back from the solid. `LIME_REQUIRE_OCCT=1` makes a missing
//! kernel a failure.
//!
//! `cargo test -p lime-model-occt --test part -- --nocapture` prints measured volume and bounds against the analytic solid.

use std::collections::HashMap;

use base64::Engine;
use serde_json::{json, Value};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ok(request: Value) -> Value {
    let reply = call(request.clone());
    assert!(
        reply.get("error").is_none() && reply["ok"] != json!(false),
        "{} -> {}",
        short(&request),
        short(&reply)
    );
    reply
}

fn short(value: &Value) -> String {
    value.to_string().chars().take(500).collect()
}

fn kernel() -> bool {
    let probe = call(json!({ "call": "open", "key": "part-kernel", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return false;
    }
    true
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().expect("volumeMm3")
}

fn points(reply: &Value) -> Vec<[f64; 3]> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("positions"))
        .expect("base64");
    bytes
        .chunks_exact(12)
        .map(|corner| {
            let word =
                |i: usize| f64::from(f32::from_le_bytes(corner[i..i + 4].try_into().unwrap()));
            [word(0), word(4), word(8)]
        })
        .collect()
}

fn bounds(reply: &Value) -> [[f64; 3]; 2] {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for point in points(reply) {
        for axis in 0..3 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    [min, max]
}

fn near_box(got: [[f64; 3]; 2], want: [[f64; 3]; 2]) {
    for (side, (a, b)) in got.iter().zip(want.iter()).enumerate() {
        for axis in 0..3 {
            assert!(
                (a[axis] - b[axis]).abs() < 0.02,
                "box {got:?} is not near {want:?} (side {side}, axis {axis})"
            );
        }
    }
}

fn step_check(key: &str, node: u32) -> lime_model_occt::PartitionPiece {
    let exported = ok(json!({ "call": "export", "key": key, "node": node, "format": "step" }));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(exported["bytesBase64"].as_str().expect("bytesBase64"))
        .expect("base64");
    let solids = lime_model_occt::step_solids(&bytes).expect("the STEP file reads");
    assert_eq!(solids.len(), 1, "{solids:?}");
    solids[0].clone()
}

fn hex_x(s: f64) -> f64 {
    s / 3f64.sqrt()
}

fn nut_volume(s: f64, m: f64, drill: f64) -> f64 {
    (3f64.sqrt() / 2.0) * s * s * m - std::f64::consts::PI * (drill / 2.0).powi(2) * m
}

fn socket_volume(major: f64, dk: f64, k: f64, s: f64, t: f64, length: f64) -> f64 {
    std::f64::consts::PI * (dk / 2.0).powi(2) * k
        + std::f64::consts::PI * (major / 2.0).powi(2) * length
        - (3f64.sqrt() / 2.0) * s * s * t
}

fn hex_volume(major: f64, s: f64, k: f64, length: f64) -> f64 {
    (3f64.sqrt() / 2.0) * s * s * k + std::f64::consts::PI * (major / 2.0).powi(2) * length
}

fn washer_volume(d1: f64, d2: f64, h: f64) -> f64 {
    std::f64::consts::PI * ((d2 / 2.0).powi(2) - (d1 / 2.0).powi(2)) * h
}

/// Plan rows used as the oracle. M3, M6 and M12 of each table, with the default length under the head.
fn check_open(key: &str, solid: Value, want_volume: f64, want: [[f64; 3]; 2]) {
    let opened = ok(json!({ "call": "open", "key": key, "primitive": solid, "chordMm": 0.01 }));
    let got = volume(&opened);
    let box_ = bounds(&opened);
    println!(
        "part {key}: measured volume {got} mm3, analytic {want_volume} mm3, measured bounds {box_:?}, analytic bounds {want:?}"
    );
    assert!(
        (got - want_volume).abs() < 0.5,
        "{key}: volume {got} vs {want_volume}"
    );
    near_box(box_, want);
    let piece = step_check(key, 0);
    assert!(
        piece.valid && piece.closed && piece.solids == 1,
        "{key}: {piece:?}"
    );
}

#[test]
fn fasteners_match_the_analytic_solid_at_m3_m6_and_m12() {
    if !kernel() {
        return;
    }
    // ISO 4032. s, m, tap drill.
    for (nominal, s, m, drill) in [
        ("M3", 5.5, 2.4, 2.5),
        ("M6", 10.0, 5.2, 5.0),
        ("M12", 18.0, 10.8, 10.2),
    ] {
        let x = hex_x(s);
        check_open(
            &format!("nut-{nominal}"),
            json!({ "primitive": "part", "partKind": "nut", "nominal": nominal, "origin": [0.0, 0.0, 0.0] }),
            nut_volume(s, m, drill),
            [[-x, -s / 2.0, 0.0], [x, s / 2.0, m]],
        );
    }
    // ISO 4762. major, dk, k, key s, t min. Length under the head is the default 25.
    for (nominal, major, dk, k, s, t) in [
        ("M3", 3.0, 5.5, 3.0, 2.5, 1.3),
        ("M6", 6.0, 10.0, 6.0, 5.0, 3.0),
        ("M12", 12.0, 18.0, 12.0, 10.0, 6.0),
    ] {
        let r = dk / 2.0;
        check_open(
            &format!("socket-{nominal}"),
            json!({ "primitive": "part", "partKind": "socket", "nominal": nominal, "origin": [0.0, 0.0, 0.0] }),
            socket_volume(major, dk, k, s, t, 25.0),
            [[-r, -r, -25.0], [r, r, k]],
        );
    }
    // ISO 4017. major, s, k. Length under the head is the default 20.
    for (nominal, major, s, k) in [
        ("M3", 3.0, 5.5, 2.0),
        ("M6", 6.0, 10.0, 4.0),
        ("M12", 12.0, 18.0, 7.5),
    ] {
        let x = hex_x(s);
        check_open(
            &format!("hex-{nominal}"),
            json!({ "primitive": "part", "partKind": "hex", "nominal": nominal, "origin": [0.0, 0.0, 0.0] }),
            hex_volume(major, s, k, 20.0),
            [[-x, -s / 2.0, -20.0], [x, s / 2.0, k]],
        );
    }
    // ISO 7089. d1, d2, h.
    for (nominal, d1, d2, h) in [
        ("M3", 3.2, 7.0, 0.5),
        ("M6", 6.4, 12.0, 1.6),
        ("M12", 13.0, 24.0, 2.5),
    ] {
        let r = d2 / 2.0;
        check_open(
            &format!("washer-{nominal}"),
            json!({ "primitive": "part", "partKind": "washer", "nominal": nominal, "origin": [0.0, 0.0, 0.0] }),
            washer_volume(d1, d2, h),
            [[-r, -r, 0.0], [r, r, h]],
        );
    }
}

#[test]
fn a_socket_pocket_opens_the_top_of_the_head() {
    if !kernel() {
        return;
    }
    // k and t min from the ISO 4762 rows. The pocket point is halfway down the socket, inside the head's height.
    for (nominal, k, t) in [("M3", 3.0, 1.3), ("M6", 6.0, 3.0), ("M12", 12.0, 6.0)] {
        let key = format!("socket-pocket-{nominal}");
        let opened = ok(json!({
            "call": "open", "key": key, "chordMm": 0.01,
            "primitive": { "primitive": "part", "partKind": "socket", "nominal": nominal, "origin": [0.0, 0.0, 0.0] }
        }));
        let before = volume(&opened);
        let box_ = bounds(&opened);
        let pocket_z = k - t / 2.0;
        let probe = |at: [f64; 3]| {
            call(json!({
                "call": "probe", "key": key, "node": 0,
                "op": { "kind": "boolean", "op": "cut", "primitive": "sphere", "origin": at, "radius": 0.2 }
            }))
        };
        let pocket = probe([0.0, 0.0, pocket_z]);
        let pocket_volume = if pocket.get("error").is_some() {
            before
        } else {
            volume(&pocket)
        };
        println!(
            "socket {nominal}: point (0,0,{pocket_z}) probe volume {pocket_volume} mm3, solid {before} mm3, box z max {}",
            box_[1][2]
        );
        // A socket that started at z = k would still have metal here, and the probe would remove some.
        assert!(
            (pocket_volume - before).abs() < 0.01,
            "{nominal}: the pocket point is still material ({pocket_volume} vs {before})"
        );
        assert!(
            k + 1.0 > box_[1][2] + 0.5,
            "{nominal}: (0,0,k+1) is inside the box {box_:?}"
        );
        // A point in the head, below the pocket and inside the head radius, does remove metal.
        let metal_z = (k - t) / 2.0;
        let metal_x = match nominal {
            "M3" => 2.2,
            "M6" => 4.2,
            _ => 8.2,
        };
        let metal = probe([metal_x, 0.0, metal_z]);
        assert!(metal.get("error").is_none(), "{nominal}: {}", short(&metal));
        assert!(
            before - volume(&metal) > 0.02,
            "{nominal}: a point in the head removed nothing"
        );
    }
}

#[test]
fn a_turned_nut_turns_about_the_middle_of_its_box() {
    if !kernel() {
        return;
    }
    // M6 nut, s = 10, m = 5.2. A quarter turn about Z swaps the flat (y = ±5) onto x.
    let s = 10.0;
    let m = 5.2;
    let x = hex_x(s);
    let opened = ok(json!({
        "call": "open", "key": "nut-turned", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "nut", "nominal": "M6", "origin": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 90.0] }
    }));
    let box_ = bounds(&opened);
    println!("turned M6 nut bounds {box_:?}");
    near_box(box_, [[-s / 2.0, -x, 0.0], [s / 2.0, x, m]]);
}

#[test]
fn a_washer_cut_by_a_nut_stays_closed() {
    if !kernel() {
        return;
    }
    ok(json!({
        "call": "open", "key": "washer-cut", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "washer", "nominal": "M12", "origin": [0.0, 0.0, 0.0] }
    }));
    let cut = ok(json!({
        "call": "apply", "key": "washer-cut", "parent": 0, "node": 1,
        "op": { "kind": "boolean", "op": "cut", "primitive": "part", "partKind": "nut", "nominal": "M12", "origin": [0.0, 0.0, 0.0] }
    }));
    println!("M12 washer cut by an M12 nut: volume {} mm3", volume(&cut));
    let piece = step_check("washer-cut", 1);
    assert!(
        piece.valid && piece.closed && piece.solids == 1,
        "{piece:?}"
    );
}

#[test]
fn unknown_sizes_and_a_washer_with_no_wall_are_refused() {
    if !kernel() {
        return;
    }
    let refused = |key: &str, solid: Value, sentence: &str| {
        let reply = call(json!({ "call": "open", "key": key, "primitive": solid }));
        assert_eq!(reply["error"].as_str(), Some(sentence), "{}", short(&reply));
    };
    refused(
        "part-no-kind",
        json!({ "primitive": "part", "origin": [0.0, 0.0, 0.0] }),
        "A part needs a kind: nut, socket, hex, washer, spacer, shaft, collar, heat-set, plate, bracket, gt2, v, spring, or bearing.",
    );
    refused(
        "part-m7-nut",
        json!({ "primitive": "part", "partKind": "nut", "nominal": "M7", "origin": [0.0, 0.0, 0.0] }),
        "M7 is not in the ISO 4032 style 1 hex nut table.",
    );
    refused(
        "part-m7-socket",
        json!({ "primitive": "part", "partKind": "socket", "nominal": "M7", "origin": [0.0, 0.0, 0.0] }),
        "M7 is not in the ISO 4762 socket head cap screw table.",
    );
    refused(
        "part-m7-hex",
        json!({ "primitive": "part", "partKind": "hex", "nominal": "M7", "origin": [0.0, 0.0, 0.0] }),
        "M7 is not in the ISO 4017 hex head screw table.",
    );
    refused(
        "part-m7-washer",
        json!({ "primitive": "part", "partKind": "washer", "nominal": "M7", "origin": [0.0, 0.0, 0.0] }),
        "M7 is not in the ISO 7089 washer table.",
    );
    refused(
        "part-washer-wall",
        json!({ "primitive": "part", "partKind": "washer", "nominal": "M6", "allowance": 6.0, "origin": [0.0, 0.0, 0.0] }),
        "The allowance leaves no wall on this washer.",
    );
    refused(
        "part-thread",
        json!({ "primitive": "part", "partKind": "nut", "nominal": "M6", "boreKind": "thread", "origin": [0.0, 0.0, 0.0] }),
        "A modelled thread is not available yet. Use tap drill.",
    );
}

fn cylinder(radius: f64, height: f64) -> f64 {
    std::f64::consts::PI * radius * radius * height
}

fn tube_volume(od: f64, hole: f64, height: f64) -> f64 {
    cylinder(od / 2.0, height) - cylinder(hole / 2.0, height)
}

/// A cone (or a cylinder, when the taper is 0) less its through hole.
fn frustum_volume(boss: f64, taper: f64, hole: f64, height: f64) -> f64 {
    let big = boss / 2.0;
    let small = (boss - taper) / 2.0;
    let pi = std::f64::consts::PI;
    pi * height / 3.0 * (big * big + big * small + small * small) - cylinder(hole / 2.0, height)
}

#[test]
fn fittings_match_the_analytic_solid() {
    if !kernel() {
        return;
    }
    // Spacer. Outside, hole, length. The closed form is the tube, or the solid cylinder when hollow is off.
    for (name, od, hole, length, hollow) in [
        ("spacer-10", 10.0, 4.2, 12.0, true),
        ("spacer-5", 5.0, 2.0, 6.0, true),
        ("spacer-30", 30.0, 12.0, 50.0, true),
        ("spacer-solid", 10.0, 4.2, 12.0, false),
    ] {
        let r = od / 2.0;
        let want = if hollow { tube_volume(od, hole, length) } else { cylinder(r, length) };
        let mut solid = json!({ "primitive": "part", "partKind": "spacer", "diameter": od, "bore": hole, "height": length, "origin": [0.0, 0.0, 0.0] });
        if !hollow {
            solid["hollow"] = json!(false);
        }
        check_open(name, solid, want, [[-r, -r, 0.0], [r, r, length]]);
    }
    // Shaft. The diameter is the crate's, not a table copied into this test. Length is the default 40; allowance 0.1.
    for nominal in [3.0, 8.0, 25.0] {
        for (fit_name, fit) in [
            ("running", lime_recipe::horology::Fit::Running),
            ("sliding", lime_recipe::horology::Fit::Sliding),
            ("press", lime_recipe::horology::Fit::Press),
        ] {
            let diameter = lime_recipe::horology::shaft(nominal, fit, 0.1).expect("3, 8 and 25 mm are inside 0 to 30");
            let r = diameter / 2.0;
            check_open(
                &format!("shaft-{nominal}-{fit_name}"),
                json!({ "primitive": "part", "partKind": "shaft", "diameter": nominal, "fit": fit_name, "allowance": 0.1, "origin": [0.0, 0.0, 0.0] }),
                cylinder(r, 40.0),
                [[-r, -r, 0.0], [r, r, 40.0]],
            );
        }
    }
    // Heat-set. The rows are section 4.10. The taper case widens the boss by the taper, so the top is exactly d1 + 2W.
    for (name, article, d1, w, length, d3, taper) in [
        ("heat-m3", "RX-M3x5,7", 4.6, 1.6, 5.7, 4.0, 0.0),
        ("heat-m2", "RX-M2x4", 3.6, 1.3, 4.0, 3.2, 0.0),
        ("heat-m8", "RX-M8x12,7", 10.1, 4.5, 12.7, 9.6, 0.0),
        ("heat-taper", "RX-M3x5,7", 4.6, 1.6, 5.7, 4.0, 1.0),
    ] {
        let boss = d1 + 2.0 * w + taper;
        let r = boss / 2.0;
        let mut solid = json!({ "primitive": "part", "partKind": "heat-set", "article": article, "origin": [0.0, 0.0, 0.0] });
        if taper > 0.0 {
            solid["diameter"] = json!(boss);
            solid["taper"] = json!(taper);
        }
        check_open(name, solid, frustum_volume(boss, taper, d3, length), [[-r, -r, 0.0], [r, r, length]]);
    }
}

/// The set-screw hole and the slit cut curved faces, so the volume sits between two boxes around those cuts.
fn collar_bounds(od: f64, bore: f64, width: f64, screw: f64) -> (f64, f64, f64) {
    let tube = tube_volume(od, bore, width);
    let depth = (od - bore) / 2.0 + 0.2;
    let screw_tool = cylinder(screw / 2.0, depth);
    let slit_y = (od - bore) / 2.0 + 0.4;
    let slit_tool = 0.6 * slit_y * (width + 0.4);
    // A square inside the screw's circle, only as far as that square stays inside the outside radius.
    let side = screw / 2.0_f64.sqrt();
    let screw_len = (((od / 2.0).powi(2) - (side / 2.0).powi(2)).sqrt() - bore / 2.0).max(0.0);
    let screw_in = side * side * screw_len;
    let outer = ((od / 2.0).powi(2) - 0.3_f64.powi(2)).sqrt();
    let inner = ((bore / 2.0).powi(2) - 0.3_f64.powi(2)).sqrt();
    let slit_in = 0.6 * (outer - inner) * width;
    (tube, tube - screw_tool - slit_tool, tube - screw_in.max(0.0) - slit_in.max(0.0))
}

fn probe_at(key: &str, at: [f64; 3], radius: f64) -> Value {
    call(json!({
        "call": "probe", "key": key, "node": 0,
        "op": { "kind": "boolean", "op": "cut", "primitive": "sphere", "origin": at, "radius": radius }
    }))
}

#[test]
fn a_collar_is_between_the_tube_and_the_cuts_and_the_cuts_land() {
    if !kernel() {
        return;
    }
    for (name, od, bore, width, screw) in [("collar-14", 14.0, 8.0, 6.0, 3.0), ("collar-16", 16.0, 10.0, 8.0, 4.0)] {
        let (tube, low, high) = collar_bounds(od, bore, width, screw);
        let opened = ok(json!({
            "call": "open", "key": name, "chordMm": 0.01,
            "primitive": { "primitive": "part", "partKind": "collar", "diameter": od, "bore": bore, "height": width, "setScrew": screw, "origin": [0.0, 0.0, 0.0] }
        }));
        let got = volume(&opened);
        let box_ = bounds(&opened);
        println!(
            "part {name}: measured volume {got} mm3, analytic tube {tube} mm3, volume window {low}..{high} mm3, measured bounds {box_:?}, analytic bounds {:?}",
            [[-od / 2.0, -od / 2.0, 0.0], [od / 2.0, od / 2.0, width]]
        );
        assert!(got + 1e-6 >= low && got <= high + 1e-6, "{name}: {got} is not in {low}..{high} (tube {tube})");
        near_box(box_, [[-od / 2.0, -od / 2.0, 0.0], [od / 2.0, od / 2.0, width]]);
        let piece = step_check(name, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{name}: {piece:?}");
        let before = got;
        // Just inside the bore, on the set-screw axis. The point is in the bore; the sphere reaches the wall, so a hole that stops short of the bore removes metal.
        let into_bore = [0.0, bore / 2.0 - 0.05, width / 2.0];
        let bored = probe_at(name, into_bore, 0.4);
        let bored_volume = if bored.get("error").is_some() { before } else { volume(&bored) };
        println!("part {name}: set-screw point {into_bore:?} probe {bored_volume} mm3, solid {before} mm3");
        assert!((bored_volume - before).abs() < 0.01, "{name}: the set screw does not reach the bore ({bored_volume} vs {before})");
        // The slit cuts through the ring on −Y.
        let slit_at = [0.0, -od / 2.0 + 0.5, width / 2.0];
        let slit = probe_at(name, slit_at, 0.2);
        let slit_volume = if slit.get("error").is_some() { before } else { volume(&slit) };
        println!("part {name}: slit point {slit_at:?} probe {slit_volume} mm3, solid {before} mm3");
        assert!((slit_volume - before).abs() < 0.01, "{name}: the slit does not cut the ring ({slit_volume} vs {before})");
        // The same radius, 20° off −Y, is still material.
        let y = -(od / 2.0 - 0.5);
        let turned = [-y * 20.0_f64.to_radians().sin(), y * 20.0_f64.to_radians().cos(), width / 2.0];
        let metal = probe_at(name, turned, 0.2);
        assert!(metal.get("error").is_none(), "{name}: {}", short(&metal));
        println!("part {name}: wall point {turned:?} probe {} mm3, solid {before} mm3", volume(&metal));
        assert!(before - volume(&metal) > 0.02, "{name}: the wall beside the slit is empty");
    }
}

#[test]
fn fittings_name_the_limit_they_refuse() {
    if !kernel() {
        return;
    }
    let refused = |key: &str, solid: Value, sentence: &str| {
        let reply = call(json!({ "call": "open", "key": key, "primitive": solid }));
        assert_eq!(reply["error"].as_str(), Some(sentence), "{}", short(&reply));
    };
    refused(
        "shaft-40",
        json!({ "primitive": "part", "partKind": "shaft", "diameter": 40.0, "origin": [0.0, 0.0, 0.0] }),
        "A printed shaft is only defined over 0 to 30 mm.",
    );
    refused(
        "heat-thin",
        json!({ "primitive": "part", "partKind": "heat-set", "article": "RX-M3x5,7", "diameter": 7.0, "origin": [0.0, 0.0, 0.0] }),
        "The boss must be at least 7.8 mm across, the insert's outside plus twice the minimum wall.",
    );
    refused(
        "heat-taper",
        json!({ "primitive": "part", "partKind": "heat-set", "article": "RX-M3x5,7", "taper": 0.2, "origin": [0.0, 0.0, 0.0] }),
        "A taper of 0.2 mm needs a boss at least 8 mm across.",
    );
    refused(
        "collar-wall",
        json!({ "primitive": "part", "partKind": "collar", "bore": 8.0, "diameter": 9.0, "origin": [0.0, 0.0, 0.0] }),
        "The outside diameter must be at least 10 mm, 2 mm above the bore.",
    );
    refused(
        "collar-screw",
        json!({ "primitive": "part", "partKind": "collar", "diameter": 14.0, "bore": 8.0, "height": 6.0, "setScrew": 5.5, "origin": [0.0, 0.0, 0.0] }),
        "The set screw must be at most 5 mm so 0.5 mm of the collar stays on each side.",
    );
    refused(
        "spacer-hole",
        json!({ "primitive": "part", "partKind": "spacer", "diameter": 10.0, "bore": 10.0, "hollow": true, "origin": [0.0, 0.0, 0.0] }),
        "The hole is at least as wide as the outside diameter. Turn hollow off, or use a smaller hole.",
    );
    // A nearest tenth can name a size that is still refused. Minimums round up, maximums down.
    refused(
        "heat-taper-tenth",
        json!({ "primitive": "part", "partKind": "heat-set", "article": "RX-M3x5,7", "taper": 0.23, "origin": [0.0, 0.0, 0.0] }),
        "A taper of 0.2 mm needs a boss at least 8.1 mm across.",
    );
    refused(
        "collar-screw-tenth",
        json!({ "primitive": "part", "partKind": "collar", "diameter": 14.0, "bore": 8.0, "height": 6.05, "setScrew": 5.1, "origin": [0.0, 0.0, 0.0] }),
        "The set screw must be at most 5 mm so 0.5 mm of the collar stays on each side.",
    );
}

#[test]
fn a_named_tenth_is_a_size_the_kernel_builds() {
    if !kernel() {
        return;
    }
    let boss = ok(json!({
        "call": "open", "key": "heat-taper-builds", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "heat-set", "article": "RX-M3x5,7", "diameter": 8.1, "taper": 0.23, "origin": [0.0, 0.0, 0.0] }
    }));
    println!("heat-set taper 0.23 on an 8.1 mm boss: measured volume {} mm3", volume(&boss));
    let piece = step_check("heat-taper-builds", 0);
    assert!(piece.valid && piece.closed && piece.solids == 1, "{piece:?}");
    let collar = ok(json!({
        "call": "open", "key": "collar-screw-builds", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "collar", "diameter": 14.0, "bore": 8.0, "height": 6.05, "setScrew": 5.0, "origin": [0.0, 0.0, 0.0] }
    }));
    println!("collar width 6.05 with a 5 mm set screw: measured volume {} mm3", volume(&collar));
    let piece = step_check("collar-screw-builds", 0);
    assert!(piece.valid && piece.closed && piece.solids == 1, "{piece:?}");
}

/// Section 4.8, copied here. The kernel's const is not the oracle.
const CLEARANCE: &[(&str, f64)] = &[
    ("M3", 3.4),
    ("M4", 4.5),
    ("M5", 5.5),
    ("M6", 6.6),
    ("M8", 9.0),
    ("M10", 11.0),
    ("M12", 13.5),
    ("M16", 17.5),
    ("M20", 22.0),
    ("M24", 26.0),
];

fn clearance(nominal: &str) -> f64 {
    CLEARANCE.iter().find(|row| row.0 == nominal).expect(nominal).1
}

fn hole_volume(diameter: f64, depth: f64, count: f64) -> f64 {
    std::f64::consts::PI * (diameter / 2.0).powi(2) * depth * count
}

#[test]
fn brackets_match_the_analytic_solid() {
    if !kernel() {
        return;
    }
    let plate = |name: &str, solid: Value, width: f64, depth: f64, thick: f64, holes: f64, diameter: f64| {
        check_open(
            name,
            solid,
            width * depth * thick - hole_volume(diameter, thick, holes),
            [[-width / 2.0, -depth / 2.0, 0.0], [width / 2.0, depth / 2.0, thick]],
        );
    };
    let d4 = clearance("M4") + 0.2;
    plate(
        "plate-default",
        json!({ "primitive": "part", "partKind": "plate", "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 4.0, d4,
    );
    plate(
        "plate-m3",
        json!({ "primitive": "part", "partKind": "plate", "holeFor": "M3", "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 4.0, clearance("M3") + 0.2,
    );
    plate(
        "plate-m12",
        json!({ "primitive": "part", "partKind": "plate", "holeFor": "M12", "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 4.0, clearance("M12") + 0.2,
    );
    plate(
        "plate-free",
        json!({ "primitive": "part", "partKind": "plate", "holeFor": "free", "bore": 6.0, "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 4.0, 6.0,
    );
    plate(
        "plate-pitch",
        json!({ "primitive": "part", "partKind": "plate", "holes": 6.0, "pitchCircle": 40.0, "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 6.0, d4,
    );
    plate(
        "plate-five",
        json!({ "primitive": "part", "partKind": "plate", "holes": 5.0, "origin": [0.0, 0.0, 0.0] }),
        80.0, 60.0, 4.0, 5.0, d4,
    );
    let bracket = |name: &str, solid: Value, leg: f64, width: f64, thick: f64, per_leg: f64, diameter: f64| {
        let metal = width * thick * (2.0 * leg - thick);
        check_open(
            name,
            solid,
            metal - hole_volume(diameter, thick, per_leg * 2.0),
            [[-leg / 2.0, -width / 2.0, 0.0], [leg / 2.0, width / 2.0, leg]],
        );
    };
    bracket(
        "bracket-default",
        json!({ "primitive": "part", "partKind": "bracket", "origin": [0.0, 0.0, 0.0] }),
        40.0, 30.0, 3.0, 2.0, d4,
    );
    bracket(
        "bracket-m3",
        json!({ "primitive": "part", "partKind": "bracket", "holeFor": "M3", "origin": [0.0, 0.0, 0.0] }),
        40.0, 30.0, 3.0, 2.0, clearance("M3") + 0.2,
    );
    bracket(
        "bracket-m12",
        json!({ "primitive": "part", "partKind": "bracket", "holeFor": "M12", "origin": [0.0, 0.0, 0.0] }),
        40.0, 30.0, 3.0, 2.0, clearance("M12") + 0.2,
    );
    bracket(
        "bracket-free",
        json!({ "primitive": "part", "partKind": "bracket", "holeFor": "free", "bore": 6.0, "origin": [0.0, 0.0, 0.0] }),
        40.0, 30.0, 3.0, 2.0, 6.0,
    );
}

#[test]
fn bracket_holes_are_empty_and_the_metal_between_them_is_not() {
    if !kernel() {
        return;
    }
    let opened = ok(json!({
        "call": "open", "key": "plate-probe", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "plate", "origin": [0.0, 0.0, 0.0] }
    }));
    let before = volume(&opened);
    let hole = probe_at("plate-probe", [32.0, 22.0, 2.0], 0.3);
    let hole_volume = if hole.get("error").is_some() { before } else { volume(&hole) };
    println!("plate hole centre probe {hole_volume} mm3, solid {before} mm3");
    assert!((hole_volume - before).abs() < 0.01, "a plate hole centre is metal ({hole_volume} vs {before})");
    let wall = probe_at("plate-probe", [0.0, 22.0, 2.0], 0.3);
    assert!(wall.get("error").is_none(), "{}", short(&wall));
    println!("plate wall between holes probe {} mm3, solid {before} mm3", volume(&wall));
    assert!(before - volume(&wall) > 0.02, "the plate between two holes is empty");

    let opened = ok(json!({
        "call": "open", "key": "bracket-probe", "chordMm": 0.01,
        "primitive": { "primitive": "part", "partKind": "bracket", "origin": [0.0, 0.0, 0.0] }
    }));
    let before = volume(&opened);
    let base = probe_at("bracket-probe", [-10.75, 0.0, 1.5], 0.3);
    let base_volume = if base.get("error").is_some() { before } else { volume(&base) };
    println!("bracket base hole probe {base_volume} mm3, solid {before} mm3");
    assert!((base_volume - before).abs() < 0.01, "a base hole centre is metal ({base_volume} vs {before})");
    let between = probe_at("bracket-probe", [-1.5, 0.0, 1.5], 0.3);
    assert!(between.get("error").is_none(), "{}", short(&between));
    println!("bracket metal between base holes probe {} mm3, solid {before} mm3", volume(&between));
    assert!(before - volume(&between) > 0.02, "the base between two holes is empty");
    let upright = probe_at("bracket-probe", [18.5, 0.0, 12.25], 0.3);
    let upright_volume = if upright.get("error").is_some() { before } else { volume(&upright) };
    println!("bracket upright hole probe {upright_volume} mm3, solid {before} mm3");
    assert!((upright_volume - before).abs() < 0.01, "an upright hole centre is metal ({upright_volume} vs {before})");
    let through = probe_at("bracket-probe", [17.0, 0.0, 12.25], 0.15);
    let through_volume = if through.get("error").is_some() { before } else { volume(&through) };
    println!("bracket upright inner face probe {through_volume} mm3, solid {before} mm3");
    assert!((through_volume - before).abs() < 0.01, "the upright hole does not reach x = leg/2 − thickness ({through_volume} vs {before})");
}

#[test]
fn brackets_name_the_limit_they_refuse() {
    if !kernel() {
        return;
    }
    let refused = |key: &str, solid: Value, sentence: &str| {
        let reply = call(json!({ "call": "open", "key": key, "primitive": solid }));
        assert_eq!(reply["error"].as_str(), Some(sentence), "{}", short(&reply));
    };
    let plate = |extra: Value| {
        let mut solid = json!({ "primitive": "part", "partKind": "plate", "origin": [0.0, 0.0, 0.0] });
        if let (Some(map), Some(more)) = (solid.as_object_mut(), extra.as_object()) {
            for (key, value) in more { map.insert(key.clone(), value.clone()); }
        }
        solid
    };
    let bracket = |extra: Value| {
        let mut solid = json!({ "primitive": "part", "partKind": "bracket", "origin": [0.0, 0.0, 0.0] });
        if let (Some(map), Some(more)) = (solid.as_object_mut(), extra.as_object()) {
            for (key, value) in more { map.insert(key.clone(), value.clone()); }
        }
        solid
    };
    refused("plate-width", plate(json!({ "size": [20.0, 60.0, 4.0] })), "The width is from 30 to 250 mm.");
    refused("plate-depth", plate(json!({ "size": [80.0, 10.0, 4.0] })), "The depth is from 20 to 200 mm.");
    refused("plate-thick", plate(json!({ "size": [80.0, 60.0, 1.0] })), "The thickness is from 2 to 15 mm.");
    refused("plate-count", plate(json!({ "holes": 13.0 })), "The hole count is from 0 to 12.");
    refused("plate-pitch-range", plate(json!({ "pitchCircle": 201.0 })), "The pitch circle is from 0 to 200 mm.");
    refused("plate-allowance", plate(json!({ "allowance": 1.5 })), "The allowance is from 0 to 1 mm.");
    refused("plate-free-range", plate(json!({ "holeFor": "free", "bore": 1.0 })), "The free diameter is from 2 to 30 mm.");
    refused("plate-hole-for", plate(json!({ "holeFor": "M7" })), "Hole for is M3, M4, M5, M6, M8, M10, M12, M16, M20, M24, or free.");
    refused("plate-free-allowance", plate(json!({ "holeFor": "free", "allowance": 0.2 })), "A free diameter has no allowance; it is the hole's size.");
    refused("plate-bore", plate(json!({ "bore": 5.0 })), "A screw's hole comes from the clearance table.");
    refused("plate-height", plate(json!({ "height": 5.0 })), "A plate has no height.");
    refused("plate-length", plate(json!({ "length": 10.0 })), "A plate has no length.");
    refused("plate-nominal", plate(json!({ "nominal": "M6" })), "A plate has no nominal size.");
    refused("plate-one-wide", plate(json!({ "size": [30.0, 40.0, 4.0], "holes": 1.0, "holeFor": "free", "bore": 30.0 })), "A 30 mm hole needs a plate at least 32 mm wide.");
    refused("plate-one-deep", plate(json!({ "size": [40.0, 20.0, 4.0], "holes": 1.0, "holeFor": "free", "bore": 30.0 })), "A 30 mm hole needs a plate at least 32 mm deep.");
    refused(
        "plate-row",
        plate(json!({ "size": [100.0, 200.0, 4.0], "holes": 12.0, "holeFor": "M24", "allowance": 1.0 })),
        "6 holes of 27 mm in a row need a plate at least 194 mm wide.",
    );
    refused(
        "plate-rows",
        plate(json!({ "size": [250.0, 60.0, 4.0], "holes": 12.0, "holeFor": "M24", "allowance": 1.0 })),
        "Two rows of 27 mm holes need a plate at least 82 mm deep.",
    );
    refused("plate-pitch-big", plate(json!({ "pitchCircle": 54.0 })), "The pitch circle is at most 53.3 mm on this plate.");
    refused("plate-pitch-small", plate(json!({ "holes": 6.0, "pitchCircle": 10.0 })), "6 holes of 4.7 mm need a pitch circle of at least 11.4 mm.");
    refused("bracket-leg", bracket(json!({ "size": [10.0, 30.0, 3.0] })), "The leg is from 15 to 120 mm.");
    refused("bracket-width", bracket(json!({ "size": [40.0, 5.0, 3.0] })), "The width is from 10 to 80 mm.");
    refused("bracket-thick", bracket(json!({ "size": [40.0, 30.0, 1.0] })), "The thickness is from 1.5 to 10 mm.");
    refused("bracket-thicker", bracket(json!({ "size": [10.0, 30.0, 10.0] })), "The thickness must be less than the leg.");
    refused("bracket-count", bracket(json!({ "holes": 5.0 })), "The holes per leg are from 0 to 4.");
    refused("bracket-legs", bracket(json!({ "size": [20.0, 30.0, 3.0], "holes": 4.0 })), "4 holes of 4.7 mm need legs of at least 29.8 mm.");
    refused(
        "bracket-wide",
        bracket(json!({ "size": [40.0, 20.0, 3.0], "holes": 1.0, "holeFor": "M24", "allowance": 0.2 })),
        "A 26.2 mm hole needs the bracket at least 28.2 mm wide.",
    );
    refused("bracket-pitch", bracket(json!({ "pitchCircle": 20.0 })), "Only a plate takes a pitch circle.");
    refused("bracket-length", bracket(json!({ "length": 10.0 })), "An L-bracket has no length.");
    refused(
        "nut-hole-for",
        json!({ "primitive": "part", "partKind": "nut", "holeFor": "M4", "origin": [0.0, 0.0, 0.0] }),
        "Only a plate or an L-bracket takes a hole for.",
    );
    refused(
        "nut-holes",
        json!({ "primitive": "part", "partKind": "nut", "holes": 4.0, "origin": [0.0, 0.0, 0.0] }),
        "Only a plate or an L-bracket takes a hole count.",
    );
    refused(
        "spacer-pitch",
        json!({ "primitive": "part", "partKind": "spacer", "pitchCircle": 20.0, "origin": [0.0, 0.0, 0.0] }),
        "Only a plate takes a pitch circle.",
    );
}

fn gt2_radius(teeth: f64) -> f64 {
    (teeth * 2.0 / std::f64::consts::PI - 0.508) * 0.5
}

fn tenth_down(value: f64) -> f64 {
    (value * 10.0 + 1e-6).floor() / 10.0
}

fn mm_tenth(value: f64) -> String {
    let tenths = (value * 10.0).round() / 10.0;
    if (tenths - tenths.round()).abs() < 1e-9 {
        format!("{}", tenths.round() as i64)
    } else {
        format!("{tenths:.1}")
    }
}

/// Closed form while the grooves do not overlap. `a` is half the tangential groove width.
fn gt2_volume(teeth: f64, bore: f64, width: f64) -> f64 {
    let r = gt2_radius(teeth);
    let a = 0.705;
    let area = a * (r * r - a * a).sqrt() + r * r * (a / r).asin() - 2.0 * a * (r - 0.75);
    (std::f64::consts::PI * r * r - teeth * area - std::f64::consts::PI * (bore / 2.0).powi(2)) * width
}

fn angle_apart(a: f64, b: f64) -> f64 {
    let mut d = (a - b).rem_euclid(std::f64::consts::TAU);
    if d > std::f64::consts::PI {
        d = std::f64::consts::TAU - d;
    }
    d
}

/// Extent along the direction at `beta`: `R` when that direction misses every groove, else the
/// larger `R·cos` of the outside corners at `φ ± asin(0.705/R)`.
fn axis_extent(teeth: i32, radius: f64, beta: f64) -> f64 {
    let alpha = (0.705 / radius).asin();
    let mut hit = false;
    let mut best: f64 = 0.0;
    for i in 0..teeth {
        let phi = std::f64::consts::TAU * f64::from(i) / f64::from(teeth);
        if angle_apart(phi, beta) < alpha {
            hit = true;
            for sign in [-1.0, 1.0] {
                best = best.max(radius * angle_apart(phi + sign * alpha, beta).cos());
            }
        }
    }
    if hit { best } else { radius }
}

fn gt2_box(teeth: i32, width: f64) -> [[f64; 3]; 2] {
    let radius = gt2_radius(f64::from(teeth));
    let x_pos = axis_extent(teeth, radius, 0.0);
    let x_neg = axis_extent(teeth, radius, std::f64::consts::PI);
    let y_pos = axis_extent(teeth, radius, std::f64::consts::FRAC_PI_2);
    let y_neg = axis_extent(teeth, radius, -std::f64::consts::FRAC_PI_2);
    [[-x_neg, -y_neg, 0.0], [x_pos, y_pos, width]]
}

/// Edges of the triangle soup used once, and by more than two, with corners matched bit for bit.
fn mesh_edges(reply: &Value) -> (usize, usize) {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("positions"))
        .expect("base64");
    let corners: Vec<[u32; 3]> = bytes
        .chunks_exact(12)
        .map(|point| {
            let word = |at: usize| u32::from_le_bytes(point[at..at + 4].try_into().unwrap());
            [word(0), word(4), word(8)]
        })
        .collect();
    let mut ids: HashMap<[u32; 3], u32> = HashMap::new();
    let key = |p: [u32; 3]| p.map(|word| if word == 0x8000_0000 { 0 } else { word });
    let mut uses: HashMap<(u32, u32), u32> = HashMap::new();
    for triangle in corners.chunks_exact(3) {
        let mut id = [0u32; 3];
        for (slot, point) in id.iter_mut().zip(triangle) {
            let next = ids.len() as u32;
            *slot = *ids.entry(key(*point)).or_insert(next);
        }
        for k in 0..3 {
            let (a, b) = (id[k], id[(k + 1) % 3]);
            if a != b {
                *uses.entry((a.min(b), a.max(b))).or_insert(0) += 1;
            }
        }
    }
    (
        uses.values().filter(|&&count| count == 1).count(),
        uses.values().filter(|&&count| count > 2).count(),
    )
}

/// Clearance between adjacent groove boxes in the XY plane. Positive means they do not overlap.
/// They share the whole axial range, so a positive gap is a gap in 3D too.
fn groove_gap(teeth: i32) -> f64 {
    let radius = gt2_radius(f64::from(teeth));
    let centre = radius - 0.275;
    let step = std::f64::consts::TAU / f64::from(teeth);
    let hu = 0.475;
    let hv = 0.705;
    let normals = [0.0, std::f64::consts::FRAC_PI_2, step, step + std::f64::consts::FRAC_PI_2];
    let mut clearance = f64::NEG_INFINITY;
    for beta in normals {
        let n = [beta.cos(), beta.sin()];
        let p0 = centre * n[0];
        let p1 = centre * (step.cos() * n[0] + step.sin() * n[1]);
        let reach = |angle: f64| {
            hu * (angle.cos() * n[0] + angle.sin() * n[1]).abs()
                + hv * ((-angle.sin()) * n[0] + angle.cos() * n[1]).abs()
        };
        clearance = clearance.max((p0 - p1).abs() - (reach(0.0) + reach(step)));
    }
    clearance
}

#[test]
fn gt2_grooves_do_not_overlap_from_12_to_60_teeth() {
    let mut tightest = (0, f64::INFINITY);
    for teeth in 12..=60 {
        let gap = groove_gap(teeth);
        println!("gt2 groove gap at {teeth} teeth: {gap} mm");
        assert!(gap > 0.0, "{teeth} teeth: adjacent grooves overlap by {} mm", -gap);
        if gap < tightest.1 {
            tightest = (teeth, gap);
        }
    }
    println!("gt2 tightest groove gap: {} teeth, {} mm", tightest.0, tightest.1);
    assert_eq!(tightest.0, 12, "12 teeth is the tightest");
}

fn probe_removed(key: &str, at: [f64; 3], radius: f64, before: f64) -> f64 {
    let reply = probe_at(key, at, radius);
    if reply.get("error").is_some() {
        println!("gt2 {key}: probe at {at:?} r {radius} refused: {}", short(&reply));
        return 0.0;
    }
    let removed = before - volume(&reply);
    println!("gt2 {key}: probe at {at:?} r {radius} removed {removed} mm3 (solid {before} mm3)");
    removed
}

#[test]
fn gt2_pulleys_match_the_closed_form() {
    if !kernel() {
        return;
    }
    // 12, 16, 20 and 36 are multiples of 4, so a groove sits on every axis. 15 puts +Y
    // inside the groove at 96°, off that groove's centre, so the extent is R·cos of the corner.
    let cases: [(i32, f64, f64); 5] = [
        (20, 5.0, 6.0),
        (16, 5.0, 6.0),
        (36, 5.0, 6.0),
        (15, 5.0, 6.0),
        (12, 2.0 * (gt2_radius(12.0) - 1.75), 6.0),
    ];
    for (teeth, bore, width) in cases {
        let key = format!("gt2-{teeth}");
        let solid = json!({
            "primitive": "part", "partKind": "gt2", "teeth": teeth, "bore": bore, "height": width,
            "origin": [0.0, 0.0, 0.0]
        });
        let opened = ok(json!({ "call": "open", "key": key, "primitive": solid, "chordMm": 0.01 }));
        let got = volume(&opened);
        let box_ = bounds(&opened);
        let want_volume = gt2_volume(f64::from(teeth), bore, width);
        let want = gt2_box(teeth, width);
        let (open, shared) = mesh_edges(&opened);
        println!(
            "part {key}: measured volume {got} mm3, analytic {want_volume} mm3, measured bounds {box_:?}, analytic bounds {want:?}, open edges {open}, non-manifold edges {shared}"
        );
        assert!((got - want_volume).abs() < 0.5, "{key}: volume {got} vs {want_volume}");
        near_box(box_, want);
        if teeth == 15 {
            let radius = gt2_radius(15.0);
            let centred = (radius * radius - 0.705 * 0.705).sqrt();
            println!(
                "part {key}: +Y extent measured {} mm, analytic {} mm, centred-on-axis formula {} mm",
                box_[1][1], want[1][1], centred
            );
            assert!(
                (want[1][1] - centred).abs() > 0.02,
                "15 teeth +Y must be the off-centre corner, not the centred formula"
            );
        }
        assert_eq!(open, 0, "{key}: {open} open edges");
        assert_eq!(shared, 0, "{key}: {shared} non-manifold edges");
        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        if teeth == 20 {
            let radius = gt2_radius(20.0);
            let at = |deg: f64, rho: f64, z: f64| {
                let rad = deg.to_radians();
                [rho * rad.cos(), rho * rad.sin(), z]
            };
            let groove = at(18.0, radius - 0.2, width / 2.0);
            let low = at(18.0, radius - 0.2, 0.2);
            let land = at(27.0, radius - 0.2, width / 2.0);
            let root = at(18.0, radius - 0.8, width / 2.0);
            assert!(probe_removed(&key, groove, 0.12, got) < 1e-4, "tooth 1 at mid height is material");
            assert!(probe_removed(&key, low, 0.12, got) < 1e-4, "tooth 1 at z 0.2 is material");
            assert!(probe_removed(&key, land, 0.12, got) > 1e-3, "the land at 27° removed nothing");
            assert!(probe_removed(&key, root, 0.02, got) > 1e-6, "just inside the root is empty, so the groove is deeper than 0.75");
        }
    }
}

#[test]
fn gt2_and_the_v_pulley_name_the_limit_they_refuse() {
    if !kernel() {
        return;
    }
    let refused = |key: &str, solid: Value, sentence: &str| {
        let reply = call(json!({ "call": "open", "key": key, "primitive": solid }));
        let got = reply["error"].as_str().unwrap_or("");
        println!("part {key}: refused with {got:?}");
        assert_eq!(got, sentence, "{}", short(&reply));
    };
    refused(
        "gt2-11",
        json!({ "primitive": "part", "partKind": "gt2", "teeth": 11, "origin": [0.0, 0.0, 0.0] }),
        "A GT2 pulley takes 12 to 60 teeth.",
    );
    refused(
        "gt2-half",
        json!({ "primitive": "part", "partKind": "gt2", "teeth": 12.5, "origin": [0.0, 0.0, 0.0] }),
        "The teeth are a whole number from 12 to 60.",
    );
    let limit = 2.0 * (gt2_radius(20.0) - 1.75);
    let shown = mm_tenth(tenth_down(limit));
    refused(
        "gt2-bore",
        json!({ "primitive": "part", "partKind": "gt2", "teeth": 20, "bore": limit + 0.05, "origin": [0.0, 0.0, 0.0] }),
        &format!("The bore is at most {shown} mm on 20 teeth, so 1 mm stays inside the grooves."),
    );
    refused(
        "gt2-nominal",
        json!({ "primitive": "part", "partKind": "gt2", "nominal": "M6", "origin": [0.0, 0.0, 0.0] }),
        "A GT2 pulley has no nominal size.",
    );
    refused(
        "v-section",
        json!({ "primitive": "part", "partKind": "v", "section": "A", "origin": [0.0, 0.0, 0.0] }),
        "The V pulley takes SPZ, SPA, SPB or SPC.",
    );
    refused(
        "v-grooves-0",
        json!({ "primitive": "part", "partKind": "v", "grooves": 0, "origin": [0.0, 0.0, 0.0] }),
        "A V pulley takes 1 to 6 grooves.",
    );
    refused(
        "v-grooves-7",
        json!({ "primitive": "part", "partKind": "v", "grooves": 7, "origin": [0.0, 0.0, 0.0] }),
        "A V pulley takes 1 to 6 grooves.",
    );
    refused(
        "v-grooves-half",
        json!({ "primitive": "part", "partKind": "v", "grooves": 1.5, "origin": [0.0, 0.0, 0.0] }),
        "The grooves are a whole number from 1 to 6.",
    );
    refused(
        "v-dd-big",
        json!({ "primitive": "part", "partKind": "v", "diameter": 401.0, "origin": [0.0, 0.0, 0.0] }),
        "The datum diameter is at most 400 mm.",
    );
    refused(
        "v-dd-small",
        json!({ "primitive": "part", "partKind": "v", "section": "SPZ", "diameter": 24.0, "origin": [0.0, 0.0, 0.0] }),
        "An SPZ pulley needs a datum diameter of at least 25 mm.",
    );
    refused(
        "v-bore-small",
        json!({ "primitive": "part", "partKind": "v", "bore": 2.5, "origin": [0.0, 0.0, 0.0] }),
        "The bore is at least 3 mm.",
    );
    refused(
        "v-bore-big",
        json!({ "primitive": "part", "partKind": "v", "section": "SPZ", "diameter": 63.0, "bore": 42.0, "origin": [0.0, 0.0, 0.0] }),
        "The bore is at most 41 mm on this pulley, so 2 mm stays under the grooves.",
    );
    refused(
        "v-height",
        json!({ "primitive": "part", "partKind": "v", "height": 20.0, "origin": [0.0, 0.0, 0.0] }),
        "A V pulley's width comes from its section and grooves.",
    );
    refused(
        "gt2-section",
        json!({ "primitive": "part", "partKind": "gt2", "section": "SPZ", "origin": [0.0, 0.0, 0.0] }),
        "Only a V pulley takes a section.",
    );
}

struct VPulleyCase {
    key: &'static str,
    section: &'static str,
    bw: f64,
    c: f64,
    h: f64,
    e: f64,
    f: f64,
    dd_break: f64,
    dd: f64,
    grooves: i32,
    bore: f64,
}

/// Closed-form Pappus volume of an ISO 4183 V-belt pulley (docs/plan-mech-parts.md §5.2).
fn v_pulley_volume(case: &VPulleyCase) -> f64 {
    let alpha = if case.dd <= case.dd_break { 34.0_f64 } else { 38.0_f64 };
    let t = (alpha * 0.5).to_radians().tan();
    let rd = case.dd * 0.5;
    let re = rd + case.c;
    let rb = rd - case.h;
    let w = 2.0 * case.f + f64::from(case.grooves - 1) * case.e;
    let vg = 2.0
        * std::f64::consts::PI
        * (0.5 * (case.bw - 2.0 * rd * t) * (re * re - rb * rb)
            + (2.0 * t / 3.0) * (re.powi(3) - rb.powi(3)));
    std::f64::consts::PI * re * re * w
        - f64::from(case.grooves) * vg
        - std::f64::consts::PI * (case.bore * 0.5).powi(2) * w
}

#[test]
fn v_pulleys_match_the_iso_4183_table_and_point_probes() {
    if !kernel() {
        return;
    }
    let cases = [
        VPulleyCase { key: "v-spz-63", section: "SPZ", bw: 8.5, c: 2.0, h: 9.0, e: 12.0, f: 8.0, dd_break: 80.0, dd: 63.0, grooves: 1, bore: 8.0 },
        VPulleyCase { key: "v-spz-100", section: "SPZ", bw: 8.5, c: 2.0, h: 9.0, e: 12.0, f: 8.0, dd_break: 80.0, dd: 100.0, grooves: 1, bore: 12.0 },
        VPulleyCase { key: "v-spa-118", section: "SPA", bw: 11.0, c: 2.8, h: 11.0, e: 15.0, f: 10.0, dd_break: 118.0, dd: 118.0, grooves: 1, bore: 16.0 },
        VPulleyCase { key: "v-spb-200-3", section: "SPB", bw: 14.0, c: 3.5, h: 14.0, e: 19.0, f: 12.5, dd_break: 190.0, dd: 200.0, grooves: 3, bore: 25.0 },
        // Decision 19: small pulley under older ISO minimum (63 mm) still builds.
        VPulleyCase { key: "v-spz-45", section: "SPZ", bw: 8.5, c: 2.0, h: 9.0, e: 12.0, f: 8.0, dd_break: 80.0, dd: 45.0, grooves: 1, bore: 8.0 },
    ];
    for case in &cases {
        let VPulleyCase { key, section, c, h, e, f, dd, grooves, bore, .. } = *case;
        let solid = json!({
            "primitive": "part",
            "partKind": "v",
            "section": section,
            "diameter": dd,
            "grooves": grooves,
            "bore": bore,
            "origin": [0.0, 0.0, 0.0]
        });
        let opened = ok(json!({ "call": "open", "key": key, "primitive": solid, "chordMm": 0.01 }));
        let got = volume(&opened);
        let box_ = bounds(&opened);
        let re = dd * 0.5 + c;
        let w = 2.0 * f + f64::from(grooves - 1) * e;
        let want = [[-re, -re, 0.0], [re, re, w]];
        let want_volume = v_pulley_volume(case);
        let (open, shared) = mesh_edges(&opened);
        println!(
            "part {key}: measured volume {got} mm3, analytic {want_volume} mm3, measured bounds {box_:?}, analytic bounds {want:?}, open edges {open}, non-manifold edges {shared}"
        );
        assert!(
            (got - want_volume).abs() < 0.5,
            "{key}: volume {got} vs {want_volume}"
        );
        near_box(box_, want);
        assert_eq!(open, 0, "{key}: {open} open edges");
        assert_eq!(shared, 0, "{key}: {shared} non-manifold edges");
        let piece = step_check(key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");

        // Point probes on the groove geometry (§5.2):
        // 1. On the datum circle at groove 0's centre -> outside the material.
        assert!(
            probe_removed(key, [dd * 0.5, 0.0, f], 0.12, got) < 1e-4,
            "{key}: datum point at groove centre should be outside material"
        );
        // 2. Just below the groove bottom on groove 0's centre -> inside the material (not cut deeper than h).
        assert!(
            probe_removed(key, [dd * 0.5 - h - 0.2, 0.0, f], 0.08, got) > 1e-5,
            "{key}: point 0.2 mm under groove bottom should be inside material"
        );
        // 3. Between two grooves at the datum circle -> inside the material.
        if grooves >= 2 {
            assert!(
                probe_removed(key, [dd * 0.5, 0.0, f + e * 0.5], 0.12, got) > 1e-3,
                "{key}: datum point between grooves should be inside material"
            );
        }
    }
    // Turned V pulley: turning 90° about X puts its axis along -Y and swaps Y/Z extents around centre.
    let turned = ok(json!({
        "call": "open",
        "key": "v-spz-turned",
        "primitive": {
            "primitive": "part",
            "partKind": "v",
            "section": "SPZ",
            "origin": [0.0, 0.0, 0.0],
            "turn": [90.0, 0.0, 0.0]
        },
        "chordMm": 0.01
    }));
    let tbox = bounds(&turned);
    near_box(tbox, [[-33.5, -8.0, 8.0 - 33.5], [33.5, 8.0, 8.0 + 33.5]]);
}
