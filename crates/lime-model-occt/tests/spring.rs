//! Compression spring kernel tests (docs/plan-spring.md, milestone 1).
//!
//! Run with `-- --nocapture` to see measured volumes, bounds, two-way surface distance against
//! sweep-along-points (open and closed with blend), 30/100-coil checks, and build times for 3, 10, and 30 coils.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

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

/// Exact centreline z(u) and dz/du(u) for closed / closed-ground springs (matching kernel.cpp).
fn closed_axial_at(d: f64, coils: f64, pitch: f64, z0: f64, u: f64) -> (f64, f64) {
    let b = 0.25;
    let u1 = 1.0 - 0.5 * b;
    let u2 = 1.0 + 0.5 * b;
    let u3 = coils - 1.0 - 0.5 * b;
    let u4 = coils - 1.0 + 0.5 * b;
    if u <= u1 {
        return (z0 + d * u, d);
    }
    let z1 = z0 + d * u1;
    if u <= u2 {
        let t = (u - u1) / b;
        let smooth = 3.0 * t * t - 2.0 * t * t * t;
        let integ = t * t * t - 0.5 * t * t * t * t;
        return (z1 + d * (u - u1) + (pitch - d) * b * integ, d + (pitch - d) * smooth);
    }
    let z2 = z1 + 0.5 * (d + pitch) * b;
    if u <= u3 {
        return (z2 + pitch * (u - u2), pitch);
    }
    let z3 = z2 + pitch * (u3 - u2);
    if u <= u4 {
        let t = (u - u3) / b;
        let smooth = 3.0 * t * t - 2.0 * t * t * t;
        let integ = t * t * t - 0.5 * t * t * t * t;
        return (z3 + pitch * (u - u3) - (pitch - d) * b * integ, pitch - (pitch - d) * smooth);
    }
    let z4 = z3 + 0.5 * (pitch + d) * b;
    (z4 + d * (u - u4), d)
}

/// Exact volume of a closed (unground) spring by composite Simpson integration of its centreline arc length.
fn closed_analytic_volume(d: f64, big_d: f64, coils: f64, length: f64) -> f64 {
    let active = coils - 2.0;
    let pitch = (length - 3.0 * d) / active;
    let circ = PI * big_d;
    let seg_len = |u0: f64, u1: f64| -> f64 {
        let n = 400usize;
        let h = (u1 - u0) / n as f64;
        let f = |u: f64| {
            let (_, dz) = closed_axial_at(d, coils, pitch, d * 0.5, u);
            (circ * circ + dz * dz).sqrt()
        };
        let mut sum = f(u0) + f(u1);
        for i in 1..n {
            let w = if i % 2 == 0 { 2.0 } else { 4.0 };
            sum += w * f(u0 + h * i as f64);
        }
        sum * h / 3.0
    };
    let b = 0.25;
    let u1 = 1.0 - 0.5 * b;
    let u2 = 1.0 + 0.5 * b;
    let u3 = coils - 1.0 - 0.5 * b;
    let u4 = coils - 1.0 + 0.5 * b;
    let total_len = u1 * (circ * circ + d * d).sqrt()
        + seg_len(u1, u2)
        + (u3 - u2) * (circ * circ + pitch * pitch).sqrt()
        + seg_len(u3, u4)
        + (coils - u4) * (circ * circ + d * d).sqrt();
    PI * (d * 0.5).powi(2) * total_len
}

/// Exact volume of a closed-ground spring: unground volume minus the two symmetric flat end cuts at z = 0 and z = L.
fn closed_ground_analytic_volume(d: f64, big_d: f64, coils: f64, length: f64) -> f64 {
    let active = coils - 2.0;
    let pitch = (length - 2.0 * d) / active;
    let circ = PI * big_d;
    let r_w = d * 0.5;
    let ds_dead = (circ * circ + d * d).sqrt();
    let cos_alpha = circ / ds_dead;

    let seg_len = |u0: f64, u1: f64| -> f64 {
        let n = 400usize;
        let h = (u1 - u0) / n as f64;
        let f = |u: f64| {
            let (_, dz) = closed_axial_at(d, coils, pitch, 0.0, u);
            (circ * circ + dz * dz).sqrt()
        };
        let mut sum = f(u0) + f(u1);
        for i in 1..n {
            let w = if i % 2 == 0 { 2.0 } else { 4.0 };
            sum += w * f(u0 + h * i as f64);
        }
        sum * h / 3.0
    };
    let b = 0.25;
    let u1 = 1.0 - 0.5 * b;
    let u2 = 1.0 + 0.5 * b;
    let u3 = coils - 1.0 - 0.5 * b;
    let u4 = coils - 1.0 + 0.5 * b;
    let total_len = u1 * ds_dead
        + seg_len(u1, u2)
        + (u3 - u2) * (circ * circ + pitch * pitch).sqrt()
        + seg_len(u3, u4)
        + (coils - u4) * ds_dead;
    let unground_vol = PI * r_w * r_w * total_len;

    // Bottom dead coil starts at z(0) = 0 with linear rise z(u) = d * u; the plane z = 0 cuts off the lower
    // circular segment of height h = z(u) / cos(alpha) for u in [0, r_w * cos(alpha) / d]. Top cut is symmetric.
    let u_clear = (r_w * cos_alpha) / d;
    let n = 400usize;
    let du = u_clear / n as f64;
    let cut_area = |u: f64| -> f64 {
        let h = (d * u) / cos_alpha;
        if h >= r_w {
            return 0.0;
        }
        let ratio = (h / r_w).clamp(-1.0, 1.0);
        r_w * r_w * ratio.acos() - h * (r_w * r_w - h * h).max(0.0).sqrt()
    };
    let mut sum = cut_area(0.0) + cut_area(u_clear);
    for i in 1..n {
        let w = if i % 2 == 0 { 2.0 } else { 4.0 };
        sum += w * cut_area(du * i as f64);
    }
    let one_cut_vol = (sum * du / 3.0) * ds_dead;
    unground_vol - 2.0 * one_cut_vol
}

/// Exact B-rep surface comparison via kernel `surfaceAt`: shoot 4 orthogonal rays (`+r, -r, +b, -b`) from each
/// centreline sample `c(u)` against both solids and return `(max_surface_diff_mm, max_radius_err_mm, worst_u)`.
/// Measuring directly against the kernel's exact B-rep avoids the 0.01 mm chord-deflection floor of tessellation.
fn exact_surface_diff(
    key_spring: &str,
    key_sweep: &str,
    r: f64,
    wire_radius: f64,
    coils: f64,
    n_samples: usize,
    axial: impl Fn(f64) -> (f64, f64),
) -> (f64, f64, f64) {
    let mut rays: Vec<[f64; 6]> = Vec::with_capacity((n_samples + 1) * 4);
    let mut ray_u: Vec<f64> = Vec::with_capacity((n_samples + 1) * 4);
    let u_min = 0.02;
    let u_max = coils - 0.02;
    for i in 0..=n_samples {
        let u = u_min + (u_max - u_min) * (i as f64 / n_samples as f64);
        let a = 2.0 * PI * u;
        let (ca, sa) = (a.cos(), a.sin());
        let (z, dz) = axial(u);
        let origin = [r * ca, r * sa, z];
        let tx = -2.0 * PI * r * sa;
        let ty = 2.0 * PI * r * ca;
        let tz = dz;
        let t_len = (tx * tx + ty * ty + tz * tz).sqrt();
        let t = [tx / t_len, ty / t_len, tz / t_len];
        // Radial outward unit vector (orthogonal to tangent T) and binormal B = T x R.
        let er = [ca, sa, 0.0];
        let eb = [
            t[1] * er[2] - t[2] * er[1],
            t[2] * er[0] - t[0] * er[2],
            t[0] * er[1] - t[1] * er[0],
        ];
        for dir in [er, [-er[0], -er[1], -er[2]], eb, [-eb[0], -eb[1], -eb[2]]] {
            rays.push([origin[0], origin[1], origin[2], dir[0], dir[1], dir[2]]);
            ray_u.push(u);
        }
    }

    let query_hits = |key: &str| -> Vec<[f64; 3]> {
        let mut out = Vec::with_capacity(rays.len());
        for chunk in rays.chunks(400) {
            let reply = ok(json!({ "call": "surfaceAt", "key": key, "node": 0, "rays": chunk }));
            let hits = reply["hits"].as_array().expect("hits array");
            assert_eq!(hits.len(), chunk.len(), "{key}: hit count mismatch");
            for (idx, h) in hits.iter().enumerate() {
                assert!(
                    h["hit"].as_bool() == Some(true),
                    "{key}: ray {idx} missed exact B-rep surface: {h}"
                );
                let p = h["point"].as_array().expect("hit point");
                out.push([
                    p[0].as_f64().unwrap(),
                    p[1].as_f64().unwrap(),
                    p[2].as_f64().unwrap(),
                ]);
            }
        }
        out
    };

    let hits_spring = query_hits(key_spring);
    let hits_sweep = query_hits(key_sweep);
    let mut max_diff = 0.0_f64;
    let mut max_rad_err = 0.0_f64;
    let mut worst_u = 0.0_f64;
    for i in 0..rays.len() {
        let ps = hits_spring[i];
        let pw = hits_sweep[i];
        let dx = ps[0] - pw[0];
        let dy = ps[1] - pw[1];
        let dz = ps[2] - pw[2];
        let diff = (dx * dx + dy * dy + dz * dz).sqrt();
        if diff > max_diff {
            max_diff = diff;
            worst_u = ray_u[i];
        }
        let rx = ps[0] - rays[i][0];
        let ry = ps[1] - rays[i][1];
        let rz = ps[2] - rays[i][2];
        let rad_err = ((rx * rx + ry * ry + rz * rz).sqrt() - wire_radius).abs();
        if rad_err > max_rad_err {
            max_rad_err = rad_err;
        }
    }
    (max_diff, max_rad_err, worst_u)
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
            "open spring ({hand}): got {got_vol:.4} mm³, analytic {want_vol:.4} mm³, rel_err {rel_err:.7}"
        );
        assert!(
            rel_err < 1e-5,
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
    let d = 1.8_f64;
    let big_d = 15.0_f64;
    let coils = 5.0_f64;
    let free_length = 24.0_f64;
    let r_out = (big_d + d) * 0.5;

    for (label, hand, print_len) in [
        ("free-right", "right", free_length),
        ("free-left", "left", free_length),
        ("installed", "right", 21.0),
        ("lift", "right", 14.0),
    ] {
        let key = format!("spring-ground-{label}");
        let mut prim = json!({
            "primitive": "part",
            "partKind": "spring",
            "wire": d,
            "diameter": big_d,
            "coils": coils,
            "ends": "closed-ground",
            "hand": hand,
            "freeLength": free_length,
            "origin": [0.0, 0.0, 0.0]
        });
        if (print_len - free_length).abs() > 1e-9 {
            prim["printLength"] = json!(print_len);
        }
        let opened = ok(json!({ "call": "open", "key": key, "chordMm": 0.01, "primitive": prim }));
        let b = bounds(&opened);
        let vol = volume(&opened);
        let want_vol = closed_ground_analytic_volume(d, big_d, coils, print_len);
        let rel_err = (vol - want_vol).abs() / want_vol;
        println!("ground spring ({label}, L={print_len}): bounds={b:?}, vol={vol:.4} vs analytic={want_vol:.4} (rel_err {rel_err:.7})");
        assert!(rel_err < 1e-4, "{label}: ground volume {vol} vs analytic {want_vol} (rel_err {rel_err})");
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
        assert!(has_bottom_flat, "{label}: missing flat bottom seat face at z = 0");
        assert!(has_top_flat, "{label}: missing flat top seat face at z = {print_len}");

        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        let _ = call(json!({ "call": "close", "key": key }));
    }

    // Left-hand and right-hand ground springs must have identical exact volume.
    let _ = ok(json!({
        "call": "open", "key": "spring-ground-vol-r", "chordMm": 0.05,
        "primitive": { "primitive": "part", "partKind": "spring", "wire": d, "diameter": big_d, "coils": coils, "ends": "closed-ground", "hand": "right", "freeLength": free_length, "origin": [0.0, 0.0, 0.0] }
    }));
    let _ = ok(json!({
        "call": "open", "key": "spring-ground-vol-l", "chordMm": 0.05,
        "primitive": { "primitive": "part", "partKind": "spring", "wire": d, "diameter": big_d, "coils": coils, "ends": "closed-ground", "hand": "left", "freeLength": free_length, "origin": [0.0, 0.0, 0.0] }
    }));
    let vr = ok(json!({ "call": "exactVolume", "key": "spring-ground-vol-r", "node": 0 }))["exactVolumeMm3"].as_f64().unwrap();
    let vl = ok(json!({ "call": "exactVolume", "key": "spring-ground-vol-l", "node": 0 }))["exactVolumeMm3"].as_f64().unwrap();
    assert!((vr - vl).abs() / vr < 1e-6, "right/left exact ground volumes differ: {vr} vs {vl}");
    let _ = call(json!({ "call": "close", "key": "spring-ground-vol-r" }));
    let _ = call(json!({ "call": "close", "key": "spring-ground-vol-l" }));
}

#[test]
fn closed_unground_spring_matches_analytic_volume_and_tight_bounds() {
    if !kernel() {
        return;
    }
    let d = 1.5;
    let big_d = 12.0;
    let coils = 6.0;
    let free_length = 24.0;
    let want_vol = closed_analytic_volume(d, big_d, coils, free_length);
    let alpha_dead = (d / (PI * big_d)).atan();
    let expected_z_min = (d * 0.5) * (1.0 - alpha_dead.cos());
    let expected_z_max = free_length - expected_z_min;

    for hand in ["right", "left"] {
        let key = format!("spring-closed-{hand}");
        let opened = ok(json!({
            "call": "open",
            "key": key,
            "chordMm": 0.01,
            "primitive": {
                "primitive": "part",
                "partKind": "spring",
                "wire": d,
                "diameter": big_d,
                "coils": coils,
                "ends": "closed",
                "hand": hand,
                "freeLength": free_length,
                "origin": [0.0, 0.0, 0.0]
            }
        }));
        let b = bounds(&opened);
        let got_vol = volume(&opened);
        let rel_err = (got_vol - want_vol).abs() / want_vol;
        println!(
            "closed unground ({hand}): vol {got_vol:.4} vs analytic {want_vol:.4} (rel_err {rel_err:.7}), z=[{:.5}, {:.5}] vs [{expected_z_min:.5}, {expected_z_max:.5}]",
            b[0][2], b[1][2]
        );
        assert!(
            rel_err < 1e-5,
            "closed ({hand}) volume {got_vol} vs analytic {want_vol} (rel_err {rel_err})"
        );
        assert!((b[0][2] - expected_z_min).abs() < 0.02, "z_min {} vs {expected_z_min}", b[0][2]);
        assert!((b[1][2] - expected_z_max).abs() < 0.02, "z_max {} vs {expected_z_max}", b[1][2]);
        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        let _ = call(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn thirty_and_hundred_coil_springs_build_accurately() {
    if !kernel() {
        return;
    }
    let d = 1.5_f64;
    let big_d = 12.0_f64;
    for (ends, coils) in [
        ("open", 30.0_f64),
        ("closed", 30.0_f64),
        ("closed-ground", 30.0_f64),
        ("open", 100.0_f64),
        ("closed", 100.0_f64),
        ("closed-ground", 100.0_f64),
    ] {
        let active = if ends == "open" { coils } else { coils - 2.0 };
        let pitch = 4.0;
        let free_length = match ends {
            "open" => active * pitch + d,
            "closed" => active * pitch + 3.0 * d,
            _ => active * pitch + 2.0 * d,
        };
        let key = format!("spring-long-{ends}-{coils}");
        let opened = ok(json!({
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
        let got_vol = volume(&opened);
        if ends == "open" {
            let want_vol = PI * (d * 0.5).powi(2) * coils * ((PI * big_d).powi(2) + pitch * pitch).sqrt();
            let rel_err = (got_vol - want_vol).abs() / want_vol;
            println!("long spring {ends} {coils} coils: vol {got_vol:.3} vs {want_vol:.3} (rel_err {rel_err:.7})");
            assert!(rel_err < 1e-5, "{key}: rel_err {rel_err}");
        } else if ends == "closed" {
            let want_vol = closed_analytic_volume(d, big_d, coils, free_length);
            let rel_err = (got_vol - want_vol).abs() / want_vol;
            println!("long spring {ends} {coils} coils: vol {got_vol:.3} vs {want_vol:.3} (rel_err {rel_err:.7})");
            assert!(rel_err < 1e-5, "{key}: rel_err {rel_err}");
        } else {
            let want_vol = closed_ground_analytic_volume(d, big_d, coils, free_length);
            let rel_err = (got_vol - want_vol).abs() / want_vol;
            let b = bounds(&opened);
            println!(
                "long spring {ends} {coils} coils: vol {got_vol:.3} vs {want_vol:.3} (rel_err {rel_err:.7}), z=[{:.4}, {:.4}]",
                b[0][2], b[1][2]
            );
            assert!(rel_err < 1e-4, "{key}: rel_err {rel_err}");
            assert!(b[0][2].abs() < 0.01 && (b[1][2] - free_length).abs() < 0.01, "{key}: z bounds {b:?}");
        }
        let piece = step_check(&key, 0);
        assert!(piece.valid && piece.closed && piece.solids == 1, "{key}: {piece:?}");
        let _ = call(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn open_and_closed_springs_match_sweep_along_points_within_0_01_mm() {
    if !kernel() {
        return;
    }
    let d = 1.8;
    let big_d = 15.0;
    let r = big_d * 0.5;

    // 1. Open spring (3 coils) vs Op::Sweep along spline points, compared on the exact B-rep surfaces via `surfaceAt`.
    {
        let coils = 3.0;
        let free_length = 18.0;
        let pitch = (free_length - d) / coils;
        let z0 = d * 0.5;

        let _ = ok(json!({
            "call": "open", "key": "spring-ref-open", "chordMm": 0.05,
            "primitive": {
                "primitive": "part", "partKind": "spring",
                "wire": d, "diameter": big_d, "coils": coils, "ends": "open", "freeLength": free_length,
                "origin": [0.0, 0.0, 0.0]
            }
        }));
        let per_turn = 72usize;
        let n_pts = (coils * per_turn as f64).round() as usize;
        let through: Vec<[f64; 3]> = (0..=n_pts)
            .map(|i| {
                let u = i as f64 / per_turn as f64;
                let a = 2.0 * PI * u;
                [r * a.cos(), r * a.sin(), z0 + pitch * u]
            })
            .collect();
        let tilt = -(2.0 * PI * r).atan2(pitch).to_degrees();
        let _ = ok(json!({
            "call": "open", "key": "sweep-ref-open", "chordMm": 0.05,
            "feature": {
                "kind": "sweep", "op": "fuse",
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

        let (max_diff, max_rad_err, worst_u) = exact_surface_diff(
            "spring-ref-open",
            "sweep-ref-open",
            r,
            d * 0.5,
            coils,
            150,
            |u| (z0 + pitch * u, pitch),
        );
        println!("open spring vs sweep-along-points exact B-rep diff: max={max_diff:.6} mm @u={worst_u:.3}, spring radius err={max_rad_err:.6} mm");
        assert!(max_diff < 0.01, "open exact B-rep diff exceeded 0.01 mm: {max_diff} @u={worst_u}");
        assert!(max_rad_err < 1e-3, "open spring wall radius err: {max_rad_err}");
        let _ = call(json!({ "call": "close", "key": "spring-ref-open" }));
        let _ = call(json!({ "call": "close", "key": "sweep-ref-open" }));
    }

    // 2. Closed spring with C2 quarter-turn blends (4 coils) vs Op::Sweep along blend spline points (96 pts/turn).
    {
        let coils = 4.0;
        let free_length = 20.0;
        let pitch = (free_length - 3.0 * d) / (coils - 2.0);
        let z0 = d * 0.5;

        let _ = ok(json!({
            "call": "open", "key": "spring-ref-closed", "chordMm": 0.05,
            "primitive": {
                "primitive": "part", "partKind": "spring",
                "wire": d, "diameter": big_d, "coils": coils, "ends": "closed", "freeLength": free_length,
                "origin": [0.0, 0.0, 0.0]
            }
        }));
        let per_turn = 96usize;
        let n_pts = (coils * per_turn as f64).round() as usize;
        let through: Vec<[f64; 3]> = (0..=n_pts)
            .map(|i| {
                let u = i as f64 / per_turn as f64;
                let a = 2.0 * PI * u;
                let (z, _) = closed_axial_at(d, coils, pitch, z0, u);
                [r * a.cos(), r * a.sin(), z]
            })
            .collect();
        let tilt = -(2.0 * PI * r).atan2(d).to_degrees();
        let _ = ok(json!({
            "call": "open", "key": "sweep-ref-closed", "chordMm": 0.05,
            "feature": {
                "kind": "sweep", "op": "fuse",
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

        let (max_diff, max_rad_err, worst_u) = exact_surface_diff(
            "spring-ref-closed",
            "sweep-ref-closed",
            r,
            d * 0.5,
            coils,
            200,
            |u| closed_axial_at(d, coils, pitch, z0, u),
        );
        println!("closed (blend) spring vs sweep-along-points exact B-rep diff: max={max_diff:.6} mm @u={worst_u:.3}, spring radius err={max_rad_err:.6} mm");
        assert!(max_diff < 0.01, "closed exact B-rep diff exceeded 0.01 mm: {max_diff} @u={worst_u}");
        assert!(max_rad_err < 1e-3, "closed spring wall radius err: {max_rad_err}");
        let _ = call(json!({ "call": "close", "key": "spring-ref-closed" }));
        let _ = call(json!({ "call": "close", "key": "sweep-ref-closed" }));
    }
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
    // Overlap band just above Hs: d=2, D=3, 12 coils closed-ground -> Hs=24, coils overlap until ~24.47 mm
    expect_err(
        "overlap-band-free",
        json!({
            "primitive": "part", "partKind": "spring",
            "wire": 2.0, "diameter": 3.0, "coils": 12.0, "ends": "closed-ground", "freeLength": 24.1,
            "origin": [0.0, 0.0, 0.0]
        }),
        "tilted coils overlap",
    );
    expect_err(
        "overlap-band-print",
        json!({
            "primitive": "part", "partKind": "spring",
            "wire": 2.0, "diameter": 3.0, "coils": 12.0, "ends": "closed-ground", "freeLength": 30.0, "printLength": 24.1,
            "origin": [0.0, 0.0, 0.0]
        }),
        "tilted coils overlap",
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
            // Warm up once, then average 3 runs (includes build + 0.05 mm tessellation + describe).
            let warm_key = format!("spring-bench-warm-{ends}-{coils}");
            let _ = ok(json!({
                "call": "open", "key": warm_key, "chordMm": 0.05,
                "primitive": { "primitive": "part", "partKind": "spring", "wire": d, "diameter": big_d, "coils": coils, "ends": ends, "freeLength": free_length, "origin": [0.0, 0.0, 0.0] }
            }));
            let _ = call(json!({ "call": "close", "key": warm_key }));

            let mut total_ms = 0.0;
            let mut last_vol = 0.0;
            let runs = 3;
            for r in 0..runs {
                let key = format!("spring-bench-{ends}-{coils}-{r}");
                let t0 = Instant::now();
                let reply = ok(json!({
                    "call": "open", "key": key, "chordMm": 0.05,
                    "primitive": { "primitive": "part", "partKind": "spring", "wire": d, "diameter": big_d, "coils": coils, "ends": ends, "freeLength": free_length, "origin": [0.0, 0.0, 0.0] }
                }));
                total_ms += t0.elapsed().as_secs_f64() * 1000.0;
                last_vol = volume(&reply);
                let _ = call(json!({ "call": "close", "key": key }));
            }
            println!(
                "TIMING spring {ends:>13} {coils:>4.0} coils: {:7.1} ms avg of {runs} (vol={last_vol:.2} mm³)",
                total_ms / runs as f64
            );
        }
    }
}
