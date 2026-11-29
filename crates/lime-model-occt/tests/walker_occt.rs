//! Walker-session geometry, against the real kernel.
//! A 1 mm lens cut from an r 0.8 sphere must come back closed, or be refused because the seed is outside the feature.
//! A 0.1 mm graze of a loft's side must report a removal no larger than the tool.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::f64::consts::PI;

use base64::Engine;
use serde_json::{json, Value};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn kernel() -> bool {
    let probe = call(json!({ "call": "open", "key": "walker-kernel", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return false;
    }
    true
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().unwrap_or(f64::NAN)
}

fn exact(key: &str, node: u32) -> f64 {
    let reply = call(json!({ "call": "exactVolume", "key": key, "node": node }));
    reply["exactVolumeMm3"].as_f64().unwrap_or(f64::NAN)
}

fn naked(reply: &Value) -> usize {
    reply.get("nakedEdges").and_then(Value::as_array).map(Vec::len).unwrap_or(0)
}

fn bounds(reply: &Value) -> ([f64; 3], [f64; 3]) {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("positions"))
        .expect("base64");
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for corner in bytes.chunks_exact(12) {
        for axis in 0..3 {
            let value = f64::from(f32::from_le_bytes(corner[axis * 4..axis * 4 + 4].try_into().unwrap()));
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    (min, max)
}

/// Two spheres of radius 0.8 whose centres are 0.6 mm apart meet in a lens 1 mm thick.
/// The seed is wider than that lens (diameter 1.6 mm).
#[test]
fn a_seed_sphere_wider_than_a_1mm_lens_is_not_an_open_solid() {
    if !kernel() {
        return;
    }
    let opened = call(json!({
        "call": "open", "key": "lens",
        "primitive": { "primitive": "sphere", "origin": [0.0, 0.0, 0.0], "radius": 0.8 }
    }));
    assert!(opened.get("error").is_none(), "the seed sphere did not open: {opened}");
    let lens = call(json!({
        "call": "apply", "key": "lens", "parent": 0, "node": 1,
        "op": { "kind": "boolean", "op": "common", "primitive": "sphere", "origin": [0.0, 0.0, 0.6], "radius": 0.8 }
    }));
    let solid = lens["solid"].as_bool().unwrap_or(false);
    let open = naked(&lens);
    eprintln!(
        "lens seed r=0.8 common with r=0.8 at z=0.6 (1 mm lens): solid={solid} naked={open} volume={:.4} error={}",
        volume(&lens),
        lens.get("error").map(|err| err.to_string()).unwrap_or_else(|| "none".into())
    );
    if let Some(err) = lens["error"].as_str() {
        assert!(
            err.to_lowercase().contains("seed") && err.to_lowercase().contains("outside"),
            "a refusal must say the seed is outside the feature: {lens}"
        );
        return;
    }
    assert!(!(solid && open > 0), "the lens returned open edges as a solid: {lens}");
    assert!(solid && open == 0, "the lens is not a closed solid: {lens}");
}

fn section(x: f64, w: f64, h: f64) -> Value {
    let mut profile = Vec::with_capacity(16);
    for i in 0..16 {
        let a = (i as f64 / 16.0) * PI * 2.0;
        let c = a.cos();
        let s = a.sin();
        let sign = |n: f64| if n > 0.0 { 1.0 } else if n < 0.0 { -1.0 } else { 0.0 };
        let u = -((h / 2.0) * sign(s) * s.abs().powf(0.6) + h / 2.0);
        let v = w * sign(c) * c.abs().powf(0.6);
        profile.push(json!([u, v]));
    }
    json!({ "origin": [x, 0.0, 0.0], "turn": [0.0, 90.0, 0.0], "profile": profile, "smooth": true })
}

/// A thin box 0.1 mm into the loft's +Y skin. The tool's box is what the volume guard compares against.
#[test]
fn a_thin_cut_grazing_a_loft_removes_no_more_than_its_tool() {
    if !kernel() {
        return;
    }
    const STATIONS: [f64; 7] = [-88.0, -86.0, -83.0, -76.0, -40.0, -5.0, 6.0];
    const HALF_WIDTH: [f64; 7] = [14.0, 20.0, 25.0, 29.0, 30.0, 27.0, 22.0];
    const HEIGHT: [f64; 7] = [30.0, 36.0, 40.0, 44.0, 46.0, 44.0, 38.0];
    let sections: Vec<Value> = STATIONS.iter().zip(HALF_WIDTH).zip(HEIGHT).map(|((x, w), h)| section(*x, w, h)).collect();
    let opened = call(json!({ "call": "open", "key": "graze", "feature": { "kind": "loft", "op": "fuse", "sections": sections } }));
    assert!(opened.get("error").is_none(), "the loft did not open: {opened}");
    let before = volume(&opened);
    let before_exact = exact("graze", 0);
    let (min, max) = bounds(&opened);
    eprintln!("loft mesh bounds min={min:?} max={max:?}");
    // The station at x = -40 is 30 mm off Y. 0.1 mm into that skin, the rest of the tool outside.
    // 10 × 2.1 × 1.05 mm, so the tool's box is 22.05 mm³.
    let origin = [-45.0, 29.9, 18.0];
    let size = [10.0, 2.1, 1.05];
    let tool = size[0] * size[1] * size[2];
    let cut = call(json!({
        "call": "apply", "key": "graze", "parent": 0, "node": 1,
        "op": { "kind": "boolean", "op": "cut", "primitive": "box", "origin": origin, "size": size }
    }));
    let after = volume(&cut);
    let after_exact = if cut.get("error").is_none() { exact("graze", 1) } else { f64::NAN };
    let removed = before - after;
    let removed_exact = before_exact - after_exact;
    eprintln!(
        "graze tool={tool:.3} mm3 quick before={before:.3} after={after:.3} removed={removed:.3} exact before={before_exact:.3} after={after_exact:.3} removed={removed_exact:.3} solid={} naked={} error={}",
        cut["solid"].as_bool().unwrap_or(false),
        naked(&cut),
        cut.get("error").map(|err| err.to_string()).unwrap_or_else(|| "none".into())
    );
    assert!(cut.get("error").is_none(), "the graze was refused: {cut}");
    let slack = (before * 1.0e-4).max(0.01);
    assert!(
        removed <= tool * 1.02 + slack,
        "quick volume removed {removed:.3} mm3 with a tool of {tool:.3} mm3"
    );
    assert!(
        removed_exact <= tool * 1.02 + slack && removed_exact > 0.0,
        "exact volume removed {removed_exact:.3} mm3 with a tool of {tool:.3} mm3"
    );
}
