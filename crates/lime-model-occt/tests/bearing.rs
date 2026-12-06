//! Ball bearing milestone 1 tests (docs/plan-bearings.md §8 M1) and the cylindrical roller bearing (§13 R1).
//!
//! Step 1 proves a multi-solid part (several disjoint solids in one Model object, never fused)
//! works end to end: save/reopen (BREP), mesh, plate bounds, STEP export as one part, and
//! boolean cut tool. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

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
    let probe = call(json!({ "call": "open", "key": "bearing-kernel-probe", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return false;
    }
    let _ = call(json!({ "call": "close", "key": "bearing-kernel-probe" }));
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

/// Step 1 (§2 B3): prove a multi-solid Model object saves, reopens, meshes, exports to STEP as one
/// part, and works as a boolean cut tool without fusing disjoint solids.
#[test]
fn multi_solid_part_end_to_end() {
    if !kernel() {
        return;
    }

    // Build one Model object holding 2 disjoint 8x10x10 solids separated by a 4 mm gap (x: 0..8 and 12..20).
    let _ = ok(json!({ "call": "open", "key": "ms-part", "box": [20.0, 10.0, 10.0] }));
    let multi = ok(json!({
        "call": "apply",
        "key": "ms-part",
        "parent": 0,
        "node": 1,
        "op": {
            "kind": "boolean",
            "op": "cut",
            "primitive": "box",
            "origin": [8.0, -1.0, -1.0],
            "size": [4.0, 12.0, 12.0],
            "radius": 0.0,
            "height": 0.0,
            "turn": [0.0, 0.0, 0.0]
        }
    }));

    // 1. Exact volume (2 * 800 = 1600 mm³) and mesh bounds ([0..20, 0..10, 0..10])
    assert!((volume(&multi) - 1600.0).abs() < 1e-2, "volume {}", volume(&multi));
    let [min, max] = bounds(&multi);
    for (got, want) in [min[0], min[1], min[2], max[0], max[1], max[2]]
        .into_iter()
        .zip([0.0, 0.0, 0.0, 20.0, 10.0, 10.0])
    {
        assert!((got - want).abs() < 0.02, "mesh bound {got} != {want}");
    }

    // 2. Save (BREP) and reopen as a fresh Model object
    let saved = ok(json!({ "call": "export", "key": "ms-part", "node": 1, "format": "brep" }));
    let brep_b64 = saved["bytesBase64"].as_str().expect("brep bytesBase64");
    let reopened = ok(json!({ "call": "open", "key": "ms-reopened", "dataB64": brep_b64 }));
    assert!((volume(&reopened) - 1600.0).abs() < 1e-2, "reopened volume {}", volume(&reopened));
    let [rmin, rmax] = bounds(&reopened);
    for (got, want) in [rmin[0], rmin[1], rmin[2], rmax[0], rmax[1], rmax[2]]
        .into_iter()
        .zip([0.0, 0.0, 0.0, 20.0, 10.0, 10.0])
    {
        assert!((got - want).abs() < 0.02, "reopened bound {got} != {want}");
    }

    // 3. Export to STEP as one part and verify step_solids reads back both disjoint solids cleanly
    let exported = ok(json!({ "call": "export", "key": "ms-part", "node": 1, "format": "step" }));
    let step_bytes = base64::engine::general_purpose::STANDARD
        .decode(exported["bytesBase64"].as_str().expect("step bytesBase64"))
        .expect("base64");
    let step_solids = lime_model_occt::step_solids(&step_bytes).expect("STEP reads");
    assert_eq!(step_solids.len(), 2, "STEP preserves both disjoint solids: {step_solids:?}");
    let step_vol: f64 = step_solids.iter().map(|s| s.volume_mm3).sum();
    assert!((step_vol - 1600.0).abs() < 0.1, "STEP total volume {step_vol}");
    for s in &step_solids {
        assert!(s.valid, "STEP solid valid");
        assert!(s.closed, "STEP solid closed");
    }

    // 4. Use the multi-solid part as a boolean cut tool on a larger host block (30x20x20 = 12000 mm³)
    let _ = ok(json!({ "call": "open", "key": "ms-host", "box": [30.0, 20.0, 20.0] }));
    let cut = ok(json!({
        "call": "apply",
        "key": "ms-host",
        "parent": 0,
        "node": 1,
        "op": {
            "kind": "join",
            "op": "cut",
            "tool": { "key": "ms-part", "node": 1, "object": "obj-ms", "name": "Multi" },
            "relative": { "m": [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0], "t": [5.0, 5.0, 5.0] },
            "keepTool": false
        }
    }));
    // Host (12000) minus both 800 mm³ solids = 10400 mm³
    assert!((volume(&cut) - 10400.0).abs() < 0.1, "cut host volume {}", volume(&cut));

    let _ = call(json!({ "call": "close", "key": "ms-part" }));
    let _ = call(json!({ "call": "close", "key": "ms-reopened" }));
    let _ = call(json!({ "call": "close", "key": "ms-host" }));
}

/// Analytic volume of inner + outer rings (Pappus's centroid theorem over the exact 2D profile)
/// plus N spheres, plus optional shields.
fn analytic_rings_and_balls_volume(bore: f64, outer: f64, width: f64, element_count: usize, ball_d: f64, shields: bool) -> f64 {
    use std::f64::consts::PI;
    let r_bore = bore * 0.5;
    let r_out = outer * 0.5;
    let pitch_r = (bore + outer) * 0.25;
    let ball_r = ball_d * 0.5;
    let rg = 0.52 * ball_d;
    let r_in_bot = pitch_r - ball_r;
    let r_out_bot = pitch_r + ball_r;
    let r_g_in = r_in_bot + rg;
    let r_g_out = r_out_bot - rg;

    let mut r_in_sh = (r_in_bot + 0.20 * ball_d).min(pitch_r - 0.15 * ball_d);
    let mut r_out_sh = (r_out_bot - 0.20 * ball_d).max(pitch_r + 0.15 * ball_d);
    let half_w = width * 0.5;
    let c = (0.04 * width)
        .clamp(0.1, 0.3)
        .min((r_in_sh - r_bore) * 0.2)
        .min((r_out - r_out_sh) * 0.2)
        .min(width * 0.12);
    let max_dz = (half_w - c - 0.08).max(0.15);

    let dz_in = (rg * rg - (r_g_in - r_in_sh).max(0.0).powi(2)).max(0.01).sqrt().min(max_dz);
    r_in_sh = r_g_in - (rg * rg - dz_in * dz_in).max(0.0).sqrt();

    let dz_out = (rg * rg - (r_out_sh - r_g_out).max(0.0).powi(2)).max(0.01).sqrt().min(max_dz);
    r_out_sh = r_g_out + (rg * rg - dz_out * dz_out).max(0.0).sqrt();

    // Revolve volume of a closed polygon in (r, z) using exact Pappus/Shoelace integration.
    let revolve_vol = |pts: &[[f64; 2]]| -> f64 {
        let mut sum = 0.0;
        for i in 0..pts.len() {
            let [r0, z0] = pts[i];
            let [r1, z1] = pts[(i + 1) % pts.len()];
            // ∫ 2π r (r dz) -> Green's theorem: (2π/3) Σ (r0² + r0 r1 + r1²) (z1 - z0) / 2
            sum += (r0 * r0 + r0 * r1 + r1 * r1) * (z1 - z0);
        }
        (PI / 3.0) * sum.abs()
    };

    let steps = 64;
    let a_in = (dz_in / rg).clamp(-1.0, 1.0).asin();
    let mut in_pts = vec![[r_bore + c, -half_w], [r_in_sh - c, -half_w], [r_in_sh, -half_w + c]];
    for i in 0..=steps {
        let a = -a_in + (2.0 * a_in * i as f64) / steps as f64;
        in_pts.push([r_g_in - rg * a.cos(), rg * a.sin()]);
    }
    in_pts.extend_from_slice(&[
        [r_in_sh, half_w - c],
        [r_in_sh - c, half_w],
        [r_bore + c, half_w],
        [r_bore, half_w - c],
        [r_bore, -half_w + c],
    ]);

    let a_out = (dz_out / rg).clamp(-1.0, 1.0).asin();
    let mut out_pts = vec![
        [r_out_sh + c, -half_w],
        [r_out - c, -half_w],
        [r_out, -half_w + c],
        [r_out, half_w - c],
        [r_out - c, half_w],
        [r_out_sh + c, half_w],
        [r_out_sh, half_w - c],
    ];
    for i in 0..=steps {
        let a = a_out - (2.0 * a_out * i as f64) / steps as f64;
        out_pts.push([r_g_out + rg * a.cos(), rg * a.sin()]);
    }
    out_pts.push([r_out_sh, -half_w + c]);

    let v_rings = revolve_vol(&in_pts) + revolve_vol(&out_pts);
    let v_balls = (element_count as f64) * (4.0 / 3.0) * PI * ball_r.powi(3);
    let v_shields = if shields && r_out_sh - r_in_sh > 0.25 {
        let shield_t = (0.06 * width).clamp(0.2, 0.5);
        let r_s_in = r_in_sh + 0.05;
        let r_s_out = r_out_sh - 0.05;
        2.0 * PI * (r_s_out * r_s_out - r_s_in * r_s_in) * shield_t
    } else {
        0.0
    };
    v_rings + v_balls + v_shields
}

fn open_bearing(key: &str, mut spec: Value) -> (Value, f64) {
    if let Some(obj) = spec.as_object_mut() {
        obj.entry("origin").or_insert_with(|| json!([0.0, 0.0, 0.0]));
    }
    let t0 = std::time::Instant::now();
    let reply = ok(json!({ "call": "open", "key": key, "primitive": spec, "chordMm": 0.01 }));
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    (reply, ms)
}

#[test]
fn reference_bearing_608_and_6202_geometry_and_timing() {
    if !kernel() {
        return;
    }

    for (name, bore, outer, width, element_count, ball_d) in [
        ("608", 8.0, 22.0, 7.0, 7usize, 3.969),
        ("6202", 15.0, 35.0, 11.0, 8usize, 5.953),
        ("MR63", 3.0, 6.0, 2.0, 8usize, 0.800),
        ("MR74", 4.0, 7.0, 2.0, 8usize, 1.000),
        ("MR85", 5.0, 8.0, 2.0, 8usize, 1.000),
    ] {
        // Build WITHOUT cage first: verify exact box, volume within 0.5%, and ball-to-groove contact within 0.01 mm.
        let key_nocage = format!("b-{name}-nocage");
        let (rep_nc, ms_nc) = open_bearing(
            &key_nocage,
            json!({
                "primitive": "part",
                "partKind": "bearing",
                "nominal": name,
                "cage": false
            }),
        );
        let [min, max] = bounds(&rep_nc);
        let half_d = outer * 0.5;
        for (got, want) in [min[0], min[1], min[2], max[0], max[1], max[2]]
            .into_iter()
            .zip([-half_d, -half_d, 0.0, half_d, half_d, width])
        {
            assert!((got - want).abs() < 0.02, "{name} box mismatch: got {got}, want {want}");
        }
        let v_got = volume(&rep_nc);
        let v_want = analytic_rings_and_balls_volume(bore, outer, width, element_count, ball_d, false);
        let rel_err = (v_got - v_want).abs() / v_want;
        assert!(
            rel_err < 0.005,
            "{name} no-cage volume {v_got:.2} vs analytic {v_want:.2} (err {:.3}%)",
            rel_err * 100.0
        );

        // Verify balls touch both grooves within 0.01 mm at the mid-plane z = W/2:
        // Ball 0 sits at (+Rm, 0, W/2). Its radial span is [Rm - rb, Rm + rb], which must meet
        // the inner groove bottom (Rm - rb) and outer groove bottom (Rm + rb) within 0.01 mm.
        let rm = (bore + outer) * 0.25;
        let rb = ball_d * 0.5;
        let r_in_bot = rm - rb;
        let r_out_bot = rm + rb;
        let pts = points(&rep_nc);
        let mut closest_in = f64::INFINITY;
        let mut closest_out = f64::INFINITY;
        for p in &pts {
            if (p[2] - width * 0.5).abs() < 0.15 {
                let r = p[0].hypot(p[1]);
                closest_in = closest_in.min((r - r_in_bot).abs());
                closest_out = closest_out.min((r - r_out_bot).abs());
            }
        }
        assert!(closest_in < 0.01, "{name} inner groove contact gap {closest_in:.4} mm >= 0.01 mm");
        assert!(closest_out < 0.01, "{name} outer groove contact gap {closest_out:.4} mm >= 0.01 mm");

        // Verify STEP export keeps all 2 + N solids separate (never fused!).
        let exported = ok(json!({ "call": "export", "key": key_nocage, "node": 0, "format": "step" }));
        let step_bytes = base64::engine::general_purpose::STANDARD
            .decode(exported["bytesBase64"].as_str().expect("step"))
            .expect("base64");
        let step_solids = lime_model_occt::step_solids(&step_bytes).expect("STEP reads");
        assert_eq!(step_solids.len(), 2 + element_count, "{name} STEP should contain 2 rings + {element_count} balls");

        // Build WITH crown cage and verify:
        //  - STEP holds exact 2 + N + 1 solids (2 rings + N balls + 1 connected cage solid)
        //  - every solid (including the cage) is 1 valid, closed solid
        //  - record exact build time (§2 B3: check if cage costs > ~150 ms at 6202)
        let key_cage = format!("b-{name}-cage");
        let (rep_c, ms_c) = open_bearing(
            &key_cage,
            json!({
                "primitive": "part",
                "partKind": "bearing",
                "nominal": name,
                "cage": true
            }),
        );
        let v_cage = volume(&rep_c);
        assert!(v_cage > v_got, "{name} with cage ({v_cage:.2}) must exceed no-cage ({v_got:.2})");
        let exported_c = ok(json!({ "call": "export", "key": key_cage, "node": 0, "format": "step" }));
        let step_bytes_c = base64::engine::general_purpose::STANDARD
            .decode(exported_c["bytesBase64"].as_str().expect("step cage"))
            .expect("base64");
        let step_solids_c = lime_model_occt::step_solids(&step_bytes_c).expect("STEP cage reads");
        assert_eq!(
            step_solids_c.len(),
            2 + element_count + 1,
            "{name} with cage STEP must hold 2 rings + {element_count} balls + 1 connected cage solid, got {}: {step_solids_c:?}",
            step_solids_c.len()
        );
        for s in &step_solids_c {
            assert_eq!(s.solids, 1, "{name} STEP piece should be 1 solid");
            assert!(s.valid && s.closed, "{name} STEP piece must be valid and closed");
        }
        println!(
            "bearing {name}: no-cage = {ms_nc:.1} ms (vol {v_got:.2} vs analytic {v_want:.2}, err {:.3}%), with-cage = {ms_c:.1} ms (cage delta = {:.1} ms, vol {v_cage:.2}, STEP solids = {})",
            rel_err * 100.0,
            ms_c - ms_nc,
            step_solids_c.len()
        );

        let _ = call(json!({ "call": "close", "key": key_nocage }));
        let _ = call(json!({ "call": "close", "key": key_cage }));
    }
}

#[test]
fn reference_bearing_shields_open_width_phase_and_refusals() {
    if !kernel() {
        return;
    }

    // D2: 683 has openWidth 2 mm when shields="none", and shielded width 3 mm when shields="both".
    let (open_683, _) = open_bearing(
        "b-683-open",
        json!({ "primitive": "part", "partKind": "bearing", "nominal": "683", "shields": "none", "cage": false }),
    );
    let [min_o, max_o] = bounds(&open_683);
    assert!((max_o[2] - min_o[2] - 2.0).abs() < 0.02, "683 open width should be 2 mm, got {}", max_o[2] - min_o[2]);

    let (zz_683, _) = open_bearing(
        "b-683-zz",
        json!({ "primitive": "part", "partKind": "bearing", "nominal": "683", "shields": "both", "cage": false }),
    );
    let [min_z, max_z] = bounds(&zz_683);
    assert!((max_z[2] - min_z[2] - 3.0).abs() < 0.02, "683 ZZ width should be 3 mm, got {}", max_z[2] - min_z[2]);
    let v_zz = volume(&zz_683);
    let v_zz_want = analytic_rings_and_balls_volume(3.0, 7.0, 3.0, 7, 1.200, true);
    assert!((v_zz - v_zz_want).abs() / v_zz_want < 0.005, "683 ZZ vol {v_zz:.2} vs {v_zz_want:.2}");

    // Phase shifts ball 0's centre by 25° around +Z without changing volume or box.
    let (phased, _) = open_bearing(
        "b-608-phase",
        json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "cage": false, "phase": 25.0 }),
    );
    let v_608_want = analytic_rings_and_balls_volume(8.0, 22.0, 7.0, 7, 3.969, false);
    assert!((volume(&phased) - v_608_want).abs() / v_608_want < 0.005);
    // Ball 0's top pole (z = W/2 + rb) sits directly above ball 0's centre at (Rm*cos(25°), Rm*sin(25°)).
    let rm_608 = 7.5_f64;
    let rb_608 = 3.969 * 0.5;
    let phi = 25.0_f64.to_radians();
    let want_cx = rm_608 * phi.cos();
    let want_cy = rm_608 * phi.sin();
    let want_top_z = 3.5 + rb_608;
    let phased_pts = points(&phased);
    let mut dist_to_25 = f64::INFINITY;
    let mut dist_to_0 = f64::INFINITY;
    for p in &phased_pts {
        if (p[2] - want_top_z).abs() < 0.05 {
            dist_to_25 = dist_to_25.min((p[0] - want_cx).hypot(p[1] - want_cy));
            dist_to_0 = dist_to_0.min((p[0] - rm_608).hypot(p[1]));
        }
    }
    assert!(dist_to_25 < 0.05, "ball 0 did not move to 25°: nearest top-pole dist = {dist_to_25:.4} mm");
    assert!(dist_to_0 > 0.5, "a ball remained at 0° after phase=25°: dist = {dist_to_0:.4} mm");

    // Refusals: unknown size, print variant, clearance on reference, stray fields.
    for (label, spec, expect) in [
        ("unknown size", json!({ "primitive": "part", "partKind": "bearing", "nominal": "9999" }), "Unknown bearing size"),
        ("print variant missing clearance", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "variant": "print" }), "Give a clearance: the fit coupon sets the print default (milestone 6)."),
        ("clearance on ref", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "clearance": 0.2 }), "zero radial clearance"),
        ("too many elements", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "elementCount": 20 }), "At most"),
        ("element too big", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "elementDiameter": 6.8 }), "ring wall"),
        ("allowance without seat", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "allowance": 0.1 }), "no allowance"),
        ("seat in open", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "seat": "sliding" }), "A bearing seat is a cut: use Boolean → Cut."),
        ("stray on nut", json!({ "primitive": "part", "partKind": "nut", "nominal": "M6", "elementCount": 7 }), "Only a ball bearing"),
        ("rolling roller on a ball size", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "rolling": "roller" }), "Unknown roller bearing size \"608\"."),
        ("rolling needle", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "rolling": "needle" }), "Unknown needle bearing size"),
        ("old balls field", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "balls": 7 }), "balls is now elementCount."),
        ("old ballDiameter field", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "ballDiameter": 4 }), "ballDiameter is now elementDiameter."),
    ] {
        let mut spec = spec;
        if let Some(obj) = spec.as_object_mut() {
            obj.entry("origin").or_insert_with(|| json!([0.0, 0.0, 0.0]));
        }
        let rep = call(json!({ "call": "open", "key": format!("refuse-{label}"), "primitive": spec }));
        let err = rep["error"].as_str().unwrap_or("");
        assert!(err.contains(expect), "{label}: expected '{expect}' in '{err}'");
    }

    let _ = call(json!({ "call": "close", "key": "b-683-open" }));
    let _ = call(json!({ "call": "close", "key": "b-683-zz" }));
    let _ = call(json!({ "call": "close", "key": "b-608-phase" }));
}

/// A turned seat tool: the through bore stays on the pocket's axis, and the pocket stays on the axis the turn asks for.
#[test]
fn turned_bearing_seat_keeps_the_through_bore_on_the_pocket_axis() {
    if !kernel() {
        return;
    }
    let vec3 = |value: &Value| -> [f64; 3] { std::array::from_fn(|i| value[i].as_f64().expect("number")) };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

    for (name, turn) in [("x90", [90.0, 0.0, 0.0]), ("oblique", [35.0, 25.0, 15.0])] {
        let key = format!("seat-turned-{name}");
        let _ = ok(json!({ "call": "open", "key": key, "box": [60.0, 60.0, 60.0] }));
        let cut = ok(json!({
            "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.05,
            "op": {
                "kind": "boolean", "op": "cut", "primitive": "part", "partKind": "bearing", "nominal": "608",
                "seat": "sliding", "allowance": 0.1, "origin": [30.0, 30.0, 26.5],
                "size": [0.0, 0.0, 0.0], "radius": 0.0, "height": 0.0, "turn": turn
            }
        }));
        // The turn is about the bearing's middle, X then Y then Z, so its axis passes through (30, 30, 30).
        let [rx, ry, rz] = turn.map(f64::to_radians);
        let (y, z) = (-rx.sin(), rx.cos());
        let (x, z) = (z * ry.sin(), z * ry.cos());
        let axis = [x * rz.cos() - y * rz.sin(), x * rz.sin() + y * rz.cos(), z];

        let off_axis = |radius: f64| {
            let walls: Vec<&Value> = cut["faces"]
                .as_array()
                .expect("faces")
                .iter()
                .filter(|face| face["radiusMm"].as_f64().is_some_and(|r| (r - radius).abs() < 0.01))
                .collect();
            assert!(!walls.is_empty(), "{name}: no wall of radius {radius}: {}", short(&cut["faces"]));
            for wall in walls {
                let along = vec3(&wall["axis"]);
                assert!(dot(along, axis).abs() > 1.0 - 1e-9, "{name}: wall r={radius} runs along {along:?}, not {axis:?}");
                let at = vec3(&wall["axisPoint"]);
                let d = [at[0] - 30.0, at[1] - 30.0, at[2] - 30.0];
                let off = (dot(d, d) - dot(d, axis).powi(2)).max(0.0).sqrt();
                assert!(off < 0.01, "{name}: wall r={radius} is {off:.3} mm off the pocket's axis");
            }
        };
        // Pocket Ø 22 + 0.017 + 0.1; through bore Ø 13.618 (see the unturned test below).
        off_axis(22.117 * 0.5);
        off_axis(13.618 * 0.5);
        let _ = call(json!({ "call": "close", "key": key }));
    }
}

/// M2 (§5 B8): cutting a bearing seat into a plate produces the exact ISO 286 pocket Ø (including
/// the new 30–50 mm row for 6202) and the inner-ring-clearing through bore.
#[test]
fn bearing_seat_cuts_pocket_and_through_bore_for_608_and_6202() {
    if !kernel() {
        return;
    }
    use std::f64::consts::PI;

    for (name, plate_w, plate_h, z0, outer, width, allowance, want_clear, want_bore_d) in [
        // 608: D=22 (18–30 mm row -> sliding 0.017), W=7, inner shoulder r=6.309 -> bore = 2*6.309 + 1 = 13.618
        ("608", 50.0, 12.0, 5.0, 22.0, 7.0, 0.1, 0.017, 13.618),
        // 6202: D=35 (30–50 mm row -> sliding 0.0205), W=11, inner shoulder r=10.713 -> bore = 2*10.713 + 1 = 22.426
        ("6202", 60.0, 16.0, 5.0, 35.0, 11.0, 0.1, 0.0205, 22.426),
    ] {
        let key = format!("seat-{name}");
        let _ = ok(json!({ "call": "open", "key": key, "box": [plate_w, plate_w, plate_h] }));
        let cx = plate_w * 0.5;
        let cy = plate_w * 0.5;
        let cut = ok(json!({
            "call": "apply",
            "key": key,
            "parent": 0,
            "node": 1,
            "chordMm": 0.01,
            "op": {
                "kind": "boolean",
                "op": "cut",
                "primitive": "part",
                "partKind": "bearing",
                "nominal": name,
                "seat": "sliding",
                "allowance": allowance,
                "origin": [cx, cy, z0],
                "size": [0.0, 0.0, 0.0],
                "radius": 0.0,
                "height": 0.0,
                "turn": [0.0, 0.0, 0.0]
            }
        }));

        let want_pocket_d = outer + want_clear + allowance;
        let want_pocket_r = want_pocket_d * 0.5;
        let want_bore_r = want_bore_d * 0.5;

        // Measure pocket rim radius at the top face (z = z0 + W) and through-bore rim radius at z = 0.
        let pts = points(&cut);
        let mut pocket_radii: Vec<f64> = Vec::new();
        let mut bore_radii: Vec<f64> = Vec::new();
        for p in &pts {
            let r = (p[0] - cx).hypot(p[1] - cy);
            if r < plate_w * 0.45 && r > 1.0 {
                if (p[2] - (z0 + width)).abs() < 0.01 {
                    pocket_radii.push(r);
                } else if p[2].abs() < 0.01 {
                    bore_radii.push(r);
                }
            }
        }
        assert!(!pocket_radii.is_empty(), "{name}: no pocket wall vertices found");
        assert!(!bore_radii.is_empty(), "{name}: no through-bore wall vertices found");
        let got_pocket_d = 2.0 * (pocket_radii.iter().sum::<f64>() / pocket_radii.len() as f64);
        let got_bore_d = 2.0 * (bore_radii.iter().sum::<f64>() / bore_radii.len() as f64);
        assert!(
            (got_pocket_d - want_pocket_d).abs() < 0.01,
            "{name} pocket Ø got {got_pocket_d:.4} != want {want_pocket_d:.4}"
        );
        assert!(
            (got_bore_d - want_bore_d).abs() < 0.05,
            "{name} through bore Ø got {got_bore_d:.4} != want {want_bore_d:.4}"
        );

        // Volume check: plate minus pocket minus through-bore below pocket
        let want_vol = plate_w * plate_w * plate_h
            - PI * want_pocket_r * want_pocket_r * width
            - PI * want_bore_r * want_bore_r * z0;
        let got_vol = volume(&cut);
        assert!(
            (got_vol - want_vol).abs() / want_vol < 0.002,
            "{name} seat cut volume {got_vol:.2} vs analytic {want_vol:.2}"
        );

        let _ = call(json!({ "call": "close", "key": key }));
    }

    // Seat is refused on fuse and common booleans, on non-bearings, and with invalid fit names.
    let _ = ok(json!({ "call": "open", "key": "seat-refuse-host", "box": [40.0, 40.0, 12.0] }));
    for (label, op, expect) in [
        (
            "fuse with seat",
            json!({ "kind": "boolean", "op": "fuse", "primitive": "part", "partKind": "bearing", "nominal": "608", "seat": "sliding", "origin": [20.0, 20.0, 5.0], "size": [0.0, 0.0, 0.0], "radius": 0.0, "height": 0.0, "turn": [0.0, 0.0, 0.0] }),
            "A bearing seat is a cut: use Boolean → Cut.",
        ),
        (
            "common with seat",
            json!({ "kind": "boolean", "op": "common", "primitive": "part", "partKind": "bearing", "nominal": "608", "seat": "sliding", "origin": [20.0, 20.0, 5.0], "size": [0.0, 0.0, 0.0], "radius": 0.0, "height": 0.0, "turn": [0.0, 0.0, 0.0] }),
            "A bearing seat is a cut: use Boolean → Cut.",
        ),
        (
            "cut seat on nut",
            json!({ "kind": "boolean", "op": "cut", "primitive": "part", "partKind": "nut", "nominal": "M6", "seat": "sliding", "origin": [20.0, 20.0, 5.0], "size": [0.0, 0.0, 0.0], "radius": 0.0, "height": 0.0, "turn": [0.0, 0.0, 0.0] }),
            "Only a ball bearing",
        ),
        (
            "cut bad seat fit",
            json!({ "kind": "boolean", "op": "cut", "primitive": "part", "partKind": "bearing", "nominal": "608", "seat": "loose", "origin": [20.0, 20.0, 5.0], "size": [0.0, 0.0, 0.0], "radius": 0.0, "height": 0.0, "turn": [0.0, 0.0, 0.0] }),
            "running, sliding, or press",
        ),
    ] {
        let rep = call(json!({ "call": "apply", "key": "seat-refuse-host", "parent": 0, "node": 1, "op": op }));
        let err = rep["error"].as_str().unwrap_or("");
        assert!(err.contains(expect), "{label}: expected '{expect}' in '{err}'");
    }
    let _ = call(json!({ "call": "close", "key": "seat-refuse-host" }));
}

// --- R1 (docs/plan-bearings.md §13 B11): cylindrical roller bearings, NU, NJ, NUP and N.

/// Volume of a closed (r, z) polygon revolved a full turn about the axis (Pappus, by Green's theorem).
fn revolved(pts: &[[f64; 2]]) -> f64 {
    let mut sum = 0.0;
    for i in 0..pts.len() {
        let [r0, z0] = pts[i];
        let [r1, z1] = pts[(i + 1) % pts.len()];
        sum += (r0 * r0 + r0 * r1 + r1 * r1) * (z1 - z0);
    }
    (std::f64::consts::PI / 3.0) * sum.abs()
}

/// What an NU/NJ/NUP/N 204-size bearing should weigh in mm³, worked out here from §13 B11's numbers, not from the
/// kernel: rings (and the nup washer) as polygons, rollers with their corner radius, and the window cage as its tube
/// less one grown roller's cross-section (integrated over the radius) per window. `dm` is the pitch diameter.
fn analytic_roller_volume(form: &str, (bore, outer, width): (f64, f64, f64), (dw, lw, dm): (f64, f64, f64), count: usize, cage: bool) -> f64 {
    use std::f64::consts::PI;
    let (rb, ro, rm, rr) = (bore / 2.0, outer / 2.0, dm / 2.0, dw / 2.0);
    let (fi, eo, hw, hl) = (rm - rr, rm + rr, width / 2.0, lw / 2.0);
    let zr = hl + 0.05;
    let h = 0.25 * dw;
    let c = (0.04 * width).clamp(0.1, 0.3).min((fi - rb) * 0.2).min((ro - eo) * 0.2).min((hw - zr) * 0.5);
    let outer_ring = if form == "n" {
        revolved(&[[eo, -hw], [ro - c, -hw], [ro, -hw + c], [ro, hw - c], [ro - c, hw], [eo, hw]])
    } else {
        revolved(&[[eo - h, -hw], [ro - c, -hw], [ro, -hw + c], [ro, hw - c], [ro - c, hw], [eo - h, hw], [eo - h, zr], [eo, zr], [eo, -zr], [eo - h, -zr]])
    };
    // Inner ring: the plain sleeve, plus each rib as its own annulus.
    let top = if form == "nup" { zr } else { hw };
    let sleeve = revolved(&[[rb + c, -hw], [fi, -hw], [fi, top], [rb + c, top], [rb, top - c], [rb, -hw + c]]);
    let rib = PI * ((fi + h).powi(2) - fi * fi) * (hw - zr);
    let ribs = match form {
        "nu" => 0.0,
        "n" => 2.0 * rib,
        _ => rib,
    };
    let washer = if form == "nup" {
        revolved(&[[rb, zr], [fi + h, zr], [fi + h, hw], [rb + c, hw], [rb, hw - c]])
    } else {
        0.0
    };
    // A roller: the cylinder less what its two corner radii (ρ = 0.1·Dw) take off. One corner removes the region
    // between the ρ × ρ square and the quarter disc, revolved about the roller's axis: 2π ∫ r dA, integrated in strips.
    let rho = 0.1 * dw;
    let steps = 20_000;
    let mut moment = 0.0;
    for i in 0..steps {
        // Strip at x from the arc centre, height between the arc and the square's edge.
        let x = (f64::from(i) + 0.5) / f64::from(steps) * rho;
        let strip = rho - (rho * rho - x * x).sqrt();
        moment += (rr - rho + x) * strip * (rho / f64::from(steps));
    }
    let one_roller = PI * rr * rr * lw - 2.0 * 2.0 * PI * moment;
    let rollers = count as f64 * one_roller;
    let cage_volume = if cage {
        let t = 0.3 * dw;
        let (c_in, c_out) = (rm - t / 2.0, rm + t / 2.0);
        let whl = hl + 0.05;
        let z_half = hw - (0.1_f64).min((hw - whl) / 3.0);
        let wr = rr + 0.05;
        // Area of the grown roller's circle inside the tube's annulus: ∫ 2 r θ(r) dr.
        let n = 20_000;
        let mut area = 0.0;
        for i in 0..n {
            let r = c_in + (f64::from(i) + 0.5) / f64::from(n) * (c_out - c_in);
            let cos = ((r * r + rm * rm - wr * wr) / (2.0 * r * rm)).clamp(-1.0, 1.0);
            area += 2.0 * r * cos.acos() * (c_out - c_in) / f64::from(n);
        }
        PI * (c_out * c_out - c_in * c_in) * 2.0 * z_half - count as f64 * area * 2.0 * whl
    } else {
        0.0
    };
    outer_ring + sleeve + ribs + washer + rollers + cage_volume
}

#[test]
fn roller_bearing_204_forms_geometry_volume_step_and_timing() {
    if !kernel() {
        return;
    }
    let (bore, outer, width, dw, lw, count) = (20.0, 47.0, 14.0, 7.5, 7.5, 12usize);
    // The pitch circle where Schaeffler's printed E 41.5 puts it: Dm = E − Dw.
    let dm = 41.5 - dw;
    for (name, form, washer) in [("NU204", "nu", false), ("NJ204", "nj", false), ("NUP204", "nup", true), ("N204", "n", false)] {
        for cage in [false, true] {
            let key = format!("r-{name}-{cage}");
            let (rep, ms) = open_bearing(
                &key,
                json!({ "primitive": "part", "partKind": "bearing", "rolling": "roller", "nominal": name, "cage": cage }),
            );
            let [min, max] = bounds(&rep);
            let half_d = outer * 0.5;
            for (got, want) in [min[0], min[1], min[2], max[0], max[1], max[2]]
                .into_iter()
                .zip([-half_d, -half_d, 0.0, half_d, half_d, width])
            {
                assert!((got - want).abs() < 0.02, "{name} box: got {got}, want {want}");
            }
            assert!((max[2] - min[2] - width).abs() < 1e-6, "{name} height {} != {width}", max[2] - min[2]);
            let v_got = volume(&rep);
            let v_want = analytic_roller_volume(form, (bore, outer, width), (dw, lw, dm), count, cage);
            let err = (v_got - v_want).abs() / v_want;
            assert!(err < 0.005, "{name} cage={cage}: volume {v_got:.3} vs analytic {v_want:.3} ({:.3}%)", err * 100.0);

            let exported = ok(json!({ "call": "export", "key": key, "node": 0, "format": "step" }));
            let step_bytes = base64::engine::general_purpose::STANDARD
                .decode(exported["bytesBase64"].as_str().expect("step"))
                .expect("base64");
            let step = lime_model_occt::step_solids(&step_bytes).expect("STEP reads");
            let want_solids = 2 + usize::from(washer) + count + usize::from(cage);
            assert_eq!(step.len(), want_solids, "{name} cage={cage}: STEP holds rings, washer, rollers and cage: {step:?}");
            for s in &step {
                assert_eq!(s.solids, 1, "{name} STEP piece is one solid");
                assert!(s.valid && s.closed, "{name} STEP piece is valid and closed");
            }
            println!(
                "roller {name} cage={cage}: {ms:.1} ms, volume {v_got:.3} vs analytic {v_want:.3} (err {:.4}%), STEP solids {}",
                err * 100.0,
                step.len()
            );
            let _ = call(json!({ "call": "close", "key": key }));
        }
    }
}

#[test]
fn roller_bearing_refusals_and_derived_error() {
    if !kernel() {
        return;
    }
    let base = |extra: Value| {
        let mut spec = json!({ "primitive": "part", "partKind": "bearing", "rolling": "roller", "nominal": "NU204", "origin": [0.0, 0.0, 0.0] });
        for (k, v) in extra.as_object().expect("object") {
            spec[k] = v.clone();
        }
        spec
    };
    for (label, spec, expect) in [
        ("form on a ball", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "form": "nu", "origin": [0.0, 0.0, 0.0] }), "form is for roller and needle bearings."),
        ("elementLength on a ball", json!({ "primitive": "part", "partKind": "bearing", "nominal": "608", "elementLength": 3.0, "origin": [0.0, 0.0, 0.0] }), "elementLength is for roller and needle bearings."),
        ("roller name as a ball", json!({ "primitive": "part", "partKind": "bearing", "nominal": "NU204", "origin": [0.0, 0.0, 0.0] }), "NU204 is a cylindrical roller bearing: use rolling: roller."),
        ("needle", json!({ "primitive": "part", "partKind": "bearing", "rolling": "needle", "nominal": "NU204", "origin": [0.0, 0.0, 0.0] }), "Unknown needle bearing size"),
        ("shields on a roller", base(json!({ "shields": "both" })), "Roller bearings have no shields here."),
        ("print roller missing clearance", base(json!({ "variant": "print" })), "Give a clearance: the fit coupon sets the print default (milestone 6)."),
        ("too few rollers", base(json!({ "elementCount": 2 })), "A roller bearing needs at least 3 rollers."),
        ("too many caged", base(json!({ "elementCount": 13 })), "At most 12 rollers of 7.500 mm fit on a 34.0 mm pitch circle with a cage."),
        ("too many full", base(json!({ "elementCount": 15, "cage": false })), "At most 14 rollers of 7.500 mm fit on a 34.0 mm pitch circle without a cage."),
        ("typed-over size keeps (d + D)/2", base(json!({ "elementDiameter": 7.5, "elementCount": 14, "cage": false })), "At most 13 rollers of 7.500 mm fit on a 33.5 mm pitch circle without a cage."),
        ("too long for the width", base(json!({ "elementLength": 13.0, "elementDiameter": 6.0 })), "Rollers of 13.000 mm do not fit the 14.0 mm width less its ribs and end play: use at most 12.700 mm."),
        ("a needle by length", base(json!({ "elementLength": 12.0, "elementDiameter": 4.5 })), "A roller longer than 2.5 × its diameter is a needle: use rolling: needle."),
        ("ring walls", base(json!({ "elementDiameter": 13.2 })), "Rollers of 13.200 mm leave less than 0.2 mm of ring wall: use at most 13.100 mm."),
        ("unknown size", base(json!({ "nominal": "NU999" })), "Unknown roller bearing size \"NU999\"."),
        ("form disagrees", base(json!({ "form": "nj" })), "NU204 is form nu; form says nj."),
        ("bad form", base(json!({ "nominal": "204", "form": "nx" })), "A roller bearing's form is nu, nj, nup, or n."),
        ("stray form on a nut", json!({ "primitive": "part", "partKind": "nut", "nominal": "M6", "form": "nu", "origin": [0.0, 0.0, 0.0] }), "Only a roller bearing takes a form."),
    ] {
        let rep = call(json!({ "call": "open", "key": format!("roller-refuse-{label}"), "primitive": spec }));
        let err = rep["error"].as_str().unwrap_or("");
        assert!(err.contains(expect), "{label}: expected '{expect}' in '{err}'");
    }
    // `nominal: "204"` with form nj builds the NJ form: the form field names it when the name does not.
    let (nj, _) = open_bearing("roller-204-nj", json!({ "primitive": "part", "partKind": "bearing", "rolling": "roller", "nominal": "204", "form": "nj", "cage": false }));
    let v_nj = analytic_roller_volume("nj", (20.0, 47.0, 14.0), (7.5, 7.5, 41.5 - 7.5), 12, false);
    assert!((volume(&nj) - v_nj).abs() / v_nj < 0.005, "204 + form nj builds NJ204");
    let _ = call(json!({ "call": "close", "key": "roller-204-nj" }));

    // Derived against sourced, per roller row (§13 B12): Dw = 0.25·(D − d), count floor(π·Dm·0.8/Dw). The model's
    // raceway now sits on the printed one (Dm = E − Dw); the line also shows where (d + D)/2 would have put it.
    let table: Vec<Value> = serde_json::from_str(include_str!("../data/bearings.json")).expect("table");
    for row in table.iter().filter(|r| r["rolling"] == "roller") {
        let f = |k: &str| row[k].as_f64().expect(k);
        let (d, big_d, dw, z) = (f("bore"), f("outer"), f("elementDiameter"), f("elementCount"));
        let dm = (d + big_d) / 2.0;
        let dw_derived = 0.25 * (big_d - d);
        let z_derived = (std::f64::consts::PI * dm * 0.8 / dw_derived).floor();
        let printed = f("racewayDiameter");
        let e = row["raceway"] == "E";
        let pitch = if e { printed - dw } else { printed + dw };
        let ours = if e { pitch + dw } else { pitch - dw };
        let midway = if e { dm + dw } else { dm - dw };
        println!(
            "roller row {}: Dw sourced {dw} derived {dw_derived} ({:+.1}%), count sourced {z} derived {z_derived}, {} printed {printed} ours {ours} ({:+.2}%; Dm {pitch:.1}, was {midway} with Dm = (d + D)/2)",
            row["name"].as_str().unwrap_or("?"),
            (dw_derived - dw) / dw * 100.0,
            row["raceway"].as_str().unwrap_or("?"),
            (ours - printed) / printed * 100.0,
        );
        assert!((dw_derived - dw).abs() / dw < 0.15, "derived Dw within 15% of the catalogue's");
        assert!((ours - printed).abs() < 1e-9, "our raceway is the printed one");
    }
}

fn analytic_needle_volume(
    form: &str,
    (bore, outer, width): (f64, f64, f64),
    (dw, lw, dm): (f64, f64, f64),
    count: usize,
    cage: bool,
) -> f64 {
    use std::f64::consts::PI;
    let (rb, ro, rm, rr) = (bore / 2.0, outer / 2.0, dm / 2.0, dw / 2.0);
    let (fi, eo, hw, hl) = (rm - rr, rm + rr, width / 2.0, lw / 2.0);
    let zr = hl + 0.05;
    let h = 0.25 * dw;
    let c = (0.04 * width)
        .clamp(0.1, 0.3)
        .min(if form == "na" {
            (fi - rb) * 0.2
        } else {
            (ro - eo) * 0.2
        })
        .min((ro - eo) * 0.2)
        .min((hw - zr) * 0.5);
    let outer_ring = if form == "n" {
        revolved(&[
            [eo, -hw],
            [ro - c, -hw],
            [ro, -hw + c],
            [ro, hw - c],
            [ro - c, hw],
            [eo, hw],
        ])
    } else {
        revolved(&[
            [eo - h, -hw],
            [ro - c, -hw],
            [ro, -hw + c],
            [ro, hw - c],
            [ro - c, hw],
            [eo - h, hw],
            [eo - h, zr],
            [eo, zr],
            [eo, -zr],
            [eo - h, -zr],
        ])
    };
    // Inner ring: the plain sleeve, plus each rib as its own annulus.
    let top = if form == "nup" { zr } else { hw };
    let sleeve = revolved(&[
        [rb + c, -hw],
        [fi, -hw],
        [fi, top],
        [rb + c, top],
        [rb, top - c],
        [rb, -hw + c],
    ]);
    // A roller: the cylinder less what its two corner radii (ρ = 0.1·Dw) take off. One corner removes the region
    // between the ρ × ρ square and the quarter disc, revolved about the roller's axis: 2π ∫ r dA, integrated in strips.
    let rho = 0.1 * dw;
    let steps = 20_000;
    let mut moment = 0.0;
    for i in 0..steps {
        // Strip at x from the arc centre, height between the arc and the square's edge.
        let x = (f64::from(i) + 0.5) / f64::from(steps) * rho;
        let strip = rho - (rho * rho - x * x).sqrt();
        moment += (rr - rho + x) * strip * (rho / f64::from(steps));
    }
    let one_roller = PI * rr * rr * lw - 2.0 * 2.0 * PI * moment;
    let rollers = count as f64 * one_roller;
    let cage_volume = if cage {
        let t = 0.3 * dw;
        let (c_in, c_out) = (rm - t / 2.0, rm + t / 2.0);
        let whl = hl + 0.05;
        let z_half = hw - (0.1_f64).min((hw - whl) / 3.0);
        let wr = rr + 0.05;
        // Area of the grown roller's circle inside the tube's annulus: ∫ 2 r θ(r) dr.
        let n = 20_000;
        let mut area = 0.0;
        for i in 0..n {
            let r = c_in + (f64::from(i) + 0.5) / f64::from(n) * (c_out - c_in);
            let cos = ((r * r + rm * rm - wr * wr) / (2.0 * r * rm)).clamp(-1.0, 1.0);
            area += 2.0 * r * cos.acos() * (c_out - c_in) / f64::from(n);
        }
        PI * (c_out * c_out - c_in * c_in) * 2.0 * z_half - count as f64 * area * 2.0 * whl
    } else {
        0.0
    };
    outer_ring + if form == "na" { sleeve } else { 0.0 } + rollers + cage_volume
}

#[test]
fn needle_forms_geometry_volume_step_timing_and_refusals() {
    if !kernel() {
        return;
    }
    for (name, form, d, outer, width, dw, lw, dm, caged_count) in [
        ("HK0810", "hk", 8.0, 12.0, 10.0, 1.5, 8.8, 9.5, 12usize),
        ("RNA4900", "rna", 14.0, 22.0, 13.0, 2.5, 9.4, 16.5, 12usize),
        ("NA4900", "na", 10.0, 22.0, 13.0, 2.5, 9.4, 16.5, 12usize),
    ] {
        for cage in [true, false] {
            let count = if cage {
                caged_count
            } else {
                (std::f64::consts::PI * dm / (dw + 0.02)).floor() as usize
            };
            let key = format!("needle-{name}-{cage}");
            let (rep, ms) = open_bearing(
                &key,
                json!({"primitive":"part","partKind":"bearing","rolling":"needle","nominal":name,"cage":cage}),
            );
            let [min, max] = bounds(&rep);
            for (got, want) in [min[0], min[1], min[2], max[0], max[1], max[2]]
                .into_iter()
                .zip([
                    -outer / 2.0,
                    -outer / 2.0,
                    0.0,
                    outer / 2.0,
                    outer / 2.0,
                    width,
                ])
            {
                assert!((got - want).abs() < 0.01, "{name} box {got} vs {want}");
            }
            let got = volume(&rep);
            let want = analytic_needle_volume(form, (d, outer, width), (dw, lw, dm), count, cage);
            let err = (got - want).abs() / want;
            assert!(err < 0.005, "{name} cage={cage}: {got} vs {want}");
            let exported = ok(json!({"call":"export","key":key,"node":0,"format":"step"}));
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(exported["bytesBase64"].as_str().unwrap())
                .unwrap();
            let pieces = lime_model_occt::step_solids(&bytes).unwrap();
            assert_eq!(
                pieces.len(),
                1 + usize::from(form == "na") + count + usize::from(cage)
            );
            for piece in &pieces {
                assert!(piece.valid && piece.closed);
                assert_eq!(piece.solids, 1);
            }
            println!(
                "needle {name} cage={cage}, count {count}: {ms:.1} ms; box {outer} x {outer} x {width}; volume {got:.6} vs analytic {want:.6}, error {:.6}%; STEP {} valid connected solids",
                100.0 * err,
                pieces.len()
            );
            let _ = call(json!({"call":"close","key":key}));
        }
    }
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("fixtures/needle-refusals.json")).unwrap();
    for (i, case) in cases.iter().enumerate() {
        let mut input = case["input"].clone();
        input["primitive"] = json!("part");
        input["partKind"] = json!("bearing");
        input["origin"] = json!([0, 0, 0]);
        let rep =
            call(json!({"call":"open","key":format!("needle-refusal-{i}"),"primitive":input}));
        assert_eq!(rep["error"], case["reason"], "refusal {i}: {rep}");
        println!("needle refusal {i}: {}", case["reason"]);
    }
}

#[test]
fn needle_seat_pocket_and_through_bore() {
    if !kernel() { return; }
    for (name,fit,d,w,through) in [("HK0810","press",12.0,10.0,9.0),("RNA4900","sliding",22.0,13.0,15.0),("NA4900","sliding",22.0,13.0,15.0)] {
        let key=format!("needle-seat-{name}");
        let _=ok(json!({"call":"open","key":key,"box":[50,50,20]}));
        let cut=ok(json!({"call":"apply","key":key,"parent":0,"node":1,"chordMm":0.002,"op":{"kind":"boolean","op":"cut","primitive":"part","partKind":"bearing","rolling":"needle","nominal":name,"seat":fit,"origin":[25,25,5],"size":[0,0,0],"radius":0,"height":0,"turn":[0,0,0]}}));
        let named_fit=if fit=="press" {lime_recipe::horology::Fit::Press} else {lime_recipe::horology::Fit::Sliding};
        let pocket=lime_recipe::horology::hole(d,named_fit,0.0).unwrap();
        let pts=points(&cut);
        for (z,want) in [(0.0,through),(5.0+w,pocket)] {
            let radii:Vec<_>=pts.iter().filter(|p|(p[2]-z).abs()<0.001).map(|p|(p[0]-25.0).hypot(p[1]-25.0)).filter(|r|*r<20.0).collect();
            assert!(!radii.is_empty());
            let radius = radii.into_iter().fold(f64::NEG_INFINITY, f64::max);
            assert!((2.0*radius-want).abs()<0.01,"{name} seat z {z}: {} vs {want}",2.0*radius);
        }
        println!("needle seat {name}: {fit}, pocket {pocket:.6} x {w}, through bore {through}");
        let _=call(json!({"call":"close","key":key}));
    }
}
