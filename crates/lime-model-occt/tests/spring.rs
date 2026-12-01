//! Compression spring kernel tests (docs/plan-spring.md, milestone 1).
//!
//! Run with `-- --nocapture` to see measured volumes, bounds, sweep-along-points comparison,
//! and build times for 3, 10, and 30 coils. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::f64::consts::PI;
use std::time::Instant;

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
    let probe = call(json!({ "call": "open", "key": "spring-kernel-probe", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return false;
    }
    let _ = call(json!({ "call": "close", "key": "spring-kernel-probe" }));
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
            let word = |i: usize| f64::from(f32::from_le_bytes(corner[i..i + 4].try_into().unwrap()));
            [word(0), word(4), word(8)]
        })
        .collect()
}

fn bounds(reply: &Value) -> [[f64; 3]; 2] {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for p in points(reply) {
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
    [min, max]
}

fn step_check(key: &str, node: u32) -> lime_model_occt::PartitionPiece {
    let exported = ok(json!({ "call": "export", "key": key, "node": node, "format": "step" }));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(exported["bytesBase64"].as_str().expect("bytesBase64"))
        .expect("base64");
    let solids = lime_model_occt::step_solids(&bytes).expect("STEP reads");
    assert_eq!(solids.len(), 1, "{solids:?}");
    solids[0].clone()
}

#[test]
fn open_spring_volume_matches_wire_section_times_centreline() {
    if !kernel() {
        return;
    }
    for hand in ["right", "left"] {
        let d = 1.8;
        let big_d = 15.0;
        let coils = 5.0;
        let free_length = 24.0;
        let pitch = (free_length - d) / coils;
        let centreline_len = coils * ((PI * big_d).powi(2) + pitch * pitch).sqrt();
        let want_vol = PI * (d * 0.5).powi(2) * centreline_len;

        let key = format!("spring-open-{hand}");
        let opened = ok(json!({
            "call": "open",
            "key": key,
            "chordMm": 0.02,
            "primitive": {
                "primitive": "part",
                "partKind": "spring",
                "wire": d,
                "diameter": big_d,
                "coils": coils,
                "ends": "open",
                "hand": hand,
                "freeLength": free_length,
                "origin": [0.0, 0.0, 0.0]
            }
        }));
        let got_vol = volume(&opened);
        let rel_err = (got_vol - want_vol).abs() / want_vol;
        println!(
            "open spring ({hand}): got {got_vol:.4} mm³, analytic {want_vol:.4} mm³, rel_err {rel_err:.6}"
        );
        assert!(
            rel_err < 1e-3,
            "open spring ({hand}) volume {got_vol} vs analytic {want_vol} (rel_err {rel_err})"
        );
        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        let _ = call(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn ground_spring_has_exact_height_and_flat_end_faces() {
    if !kernel() {
        return;
    }
    let d = 1.8;
    let big_d = 15.0;
    let coils = 5.0;
    let free_length = 24.0;
    let r_out = (big_d + d) * 0.5;

    for (label, print_len) in [("free", free_length), ("installed", 21.0), ("lift", 14.0)] {
        let key = format!("spring-ground-{label}");
        let mut prim = json!({
            "primitive": "part",
            "partKind": "spring",
            "wire": d,
            "diameter": big_d,
            "coils": coils,
            "ends": "closed-ground",
            "freeLength": free_length,
            "origin": [0.0, 0.0, 0.0]
        });
        if label != "free" {
            prim["printLength"] = json!(print_len);
        }
        let opened = ok(json!({ "call": "open", "key": key, "chordMm": 0.01, "primitive": prim }));
        let b = bounds(&opened);
        println!("ground spring ({label}, L={print_len}): bounds={b:?}, vol={:.3}", volume(&opened));
        assert!(b[0][2].abs() < 0.01, "{label}: z_min {} != 0", b[0][2]);
        assert!((b[1][2] - print_len).abs() < 0.01, "{label}: z_max {} != {print_len}", b[1][2]);
        assert!((b[0][0] + r_out).abs() < 0.03, "{label}: x_min {} vs -{}", b[0][0], r_out);
        assert!((b[1][0] - r_out).abs() < 0.03, "{label}: x_max {} vs {}", b[1][0], r_out);

        // Verify flat planar faces at z = 0 (normal ~ [0, 0, -1]) and z = print_len (normal ~ [0, 0, +1]).
        // Planar faces omit `surface` in the kernel's `describe` output.
        let faces = opened["faces"].as_array().expect("faces array");
        let mut has_bottom_flat = false;
        let mut has_top_flat = false;
        for f in faces {
            if f.get("surface").is_some() {
                continue;
            }
            let Some(n) = f["normal"].as_array() else { continue };
            let nz = n[2].as_f64().unwrap();
            let area = f["areaMm2"].as_f64().unwrap_or(0.0);
            if nz < -0.999 && area > 1.0 {
                has_bottom_flat = true;
            }
            if nz > 0.999 && area > 1.0 {
                has_top_flat = true;
            }
        }
        assert!(has_bottom_flat, "{label}: missing flat bottom seat face at z = 0 (faces={faces:?})");
        assert!(has_top_flat, "{label}: missing flat top seat face at z = {print_len} (faces={faces:?})");

        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        let _ = call(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn closed_unground_spring_builds_clean_solid() {
    if !kernel() {
        return;
    }
    let key = "spring-closed-unground";
    let opened = ok(json!({
        "call": "open",
        "key": key,
        "chordMm": 0.02,
        "primitive": {
            "primitive": "part",
            "partKind": "spring",
            "wire": 1.5,
            "diameter": 12.0,
            "coils": 6,
            "ends": "closed",
            "freeLength": 24.0,
            "origin": [0.0, 0.0, 0.0]
        }
    }));
    let b = bounds(&opened);
    println!("closed unground spring: bounds={b:?}, vol={:.3}", volume(&opened));
    assert!(b[0][2] >= -0.02 && b[0][2] <= 0.15, "z_min {}", b[0][2]);
    assert!((b[1][2] - 24.0).abs() <= 0.15, "z_max {}", b[1][2]);
    let piece = step_check(key, 0);
    assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
    let _ = call(json!({ "call": "close", "key": key }));
}

#[test]
fn open_spring_matches_sweep_along_points_reference_within_0_01_mm() {
    if !kernel() {
        return;
    }
    let d = 1.8;
    let big_d = 15.0;
    let r = big_d * 0.5;
    let coils = 3.0;
    let free_length = 18.0;
    let pitch = (free_length - d) / coils;
    let z0 = d * 0.5;

    // 1. Kernel cylinder-curve spring
    let key_spring = "spring-ref-cyl";
    let rep_spring = ok(json!({
        "call": "open",
        "key": key_spring,
        "chordMm": 0.01,
        "primitive": {
            "primitive": "part",
            "partKind": "spring",
            "wire": d,
            "diameter": big_d,
            "coils": coils,
            "ends": "open",
            "freeLength": free_length,
            "origin": [0.0, 0.0, 0.0]
        }
    }));

    // 2. Reference sweep-along-points with FixedBinormal [0, 0, 1]
    let per_turn = 36usize;
    let n_pts = (coils * per_turn as f64).round() as usize;
    let through: Vec<[f64; 3]> = (0..=n_pts)
        .map(|i| {
            let u = i as f64 / per_turn as f64;
            let a = 2.0 * PI * u;
            [r * a.cos(), r * a.sin(), z0 + pitch * u]
        })
        .collect();
    let tilt = -(2.0 * PI * r).atan2(pitch).to_degrees();
    let key_sweep = "spring-ref-sweep";
    let rep_sweep = ok(json!({
        "call": "open",
        "key": key_sweep,
        "chordMm": 0.01,
        "feature": {
            "kind": "sweep",
            "op": "fuse",
            "mode": { "kind": "fixedBinormal", "dir": [0.0, 0.0, 1.0] },
            "sections": [{
                "origin": [r, 0.0, z0],
                "turn": [tilt, 0.0, 0.0],
                "loops": [{
                    "start": [d * 0.5, 0.0],
                    "segments": [
                        { "kind": "arc", "through": [0.0, d * 0.5], "to": [-d * 0.5, 0.0] },
                        { "kind": "arc", "through": [0.0, -d * 0.5], "to": [d * 0.5, 0.0] }
                    ]
                }]
            }],
            "spine": { "kind": "spline", "through": through }
        }
    }));

    let v_spring = volume(&rep_spring);
    let v_sweep = volume(&rep_sweep);
    let b_spring = bounds(&rep_spring);
    let b_sweep = bounds(&rep_sweep);
    println!(
        "spring vs sweep-along-points: vol {v_spring:.4} vs {v_sweep:.4} (diff {:.5} mm³), bounds {b_spring:?} vs {b_sweep:?}",
        (v_spring - v_sweep).abs()
    );
    assert!(
        (v_spring - v_sweep).abs() / v_spring < 1e-3,
        "volume mismatch: {v_spring} vs {v_sweep}"
    );
    for side in 0..2 {
        for axis in 0..3 {
            assert!(
                (b_spring[side][axis] - b_sweep[side][axis]).abs() < 0.01,
                "bounds differ by more than 0.01 mm at side {side} axis {axis}: {} vs {}",
                b_spring[side][axis],
                b_sweep[side][axis]
            );
        }
    }

    let _ = call(json!({ "call": "close", "key": key_spring }));
    let _ = call(json!({ "call": "close", "key": key_sweep }));
}

#[test]
fn spring_refusals_report_clear_sentences() {
    if !kernel() {
        return;
    }
    let expect_err = |name: &str, prim: Value, needle: &str| {
        let reply = call(json!({ "call": "open", "key": format!("spring-bad-{name}"), "primitive": prim }));
        let err = reply["error"].as_str().unwrap_or("");
        assert!(
            err.contains(needle),
            "{name}: expected error containing {needle:?}, got {reply}"
        );
    };

    expect_err(
        "wire-zero",
        json!({ "primitive": "part", "partKind": "spring", "wire": 0.0, "origin": [0.0, 0.0, 0.0] }),
        "wire diameter must be above 0",
    );
    expect_err(
        "diam-zero",
        json!({ "primitive": "part", "partKind": "spring", "diameter": 0.0, "origin": [0.0, 0.0, 0.0] }),
        "mean coil diameter must be above 0",
    );
    expect_err(
        "wire-too-thick",
        json!({ "primitive": "part", "partKind": "spring", "wire": 8.0, "diameter": 10.0, "origin": [0.0, 0.0, 0.0] }),
        "at least 1.5 times the wire diameter",
    );
    expect_err(
        "zero-coils",
        json!({ "primitive": "part", "partKind": "spring", "coils": 0.0, "origin": [0.0, 0.0, 0.0] }),
        "coil count must be above 0",
    );
    expect_err(
        "too-many-coils",
        json!({ "primitive": "part", "partKind": "spring", "coils": 101.0, "origin": [0.0, 0.0, 0.0] }),
        "at most 100 coils",
    );
    expect_err(
        "fewer-than-one-active",
        json!({ "primitive": "part", "partKind": "spring", "coils": 2.0, "ends": "closed-ground", "origin": [0.0, 0.0, 0.0] }),
        "at least 1 active coil",
    );
    expect_err(
        "below-solid-height",
        json!({
            "primitive": "part", "partKind": "spring",
            "wire": 1.8, "diameter": 15.0, "coils": 5.0, "ends": "closed-ground", "freeLength": 9.0,
            "origin": [0.0, 0.0, 0.0]
        }),
        "5 coils of 1.8 mm wire with closed, ground ends are solid at 9.00 mm: give a free length above that.",
    );
    expect_err(
        "helix-angle-over-30",
        json!({
            "primitive": "part", "partKind": "spring",
            "wire": 1.0, "diameter": 10.0, "coils": 3.0, "ends": "open", "freeLength": 80.0,
            "origin": [0.0, 0.0, 0.0]
        }),
        "above 30°",
    );
    expect_err(
        "print-longer-than-free",
        json!({
            "primitive": "part", "partKind": "spring",
            "wire": 1.8, "diameter": 15.0, "coils": 5.0, "ends": "closed-ground", "freeLength": 24.0, "printLength": 26.0,
            "origin": [0.0, 0.0, 0.0]
        }),
        "cannot be longer than the free length",
    );
    expect_err(
        "stray-wire-on-nut",
        json!({ "primitive": "part", "partKind": "nut", "wire": 1.0, "origin": [0.0, 0.0, 0.0] }),
        "Only a spring takes a wire diameter",
    );
}

#[test]
fn measure_spring_build_times_3_10_30_coils() {
    if !kernel() {
        return;
    }
    for ends in ["open", "closed-ground"] {
        for coils in [3.0, 10.0, 30.0] {
            let d = 1.5;
            let big_d = 12.0;
            let active = if ends == "open" { coils } else { coils - 2.0 };
            let free_length = if ends == "open" {
                active * 4.0 + d
            } else {
                active * 4.0 + 2.0 * d
            };
            let key = format!("spring-bench-{ends}-{coils}");
            let t0 = Instant::now();
            let reply = ok(json!({
                "call": "open",
                "key": key,
                "chordMm": 0.05,
                "primitive": {
                    "primitive": "part",
                    "partKind": "spring",
                    "wire": d,
                    "diameter": big_d,
                    "coils": coils,
                    "ends": ends,
                    "freeLength": free_length,
                    "origin": [0.0, 0.0, 0.0]
                }
            }));
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            println!(
                "TIMING spring {ends:>13} {coils:>4.0} coils: {elapsed_ms:7.1} ms (vol={:.2} mm³)",
                volume(&reply)
            );
            let _ = call(json!({ "call": "close", "key": key }));
        }
    }
}
