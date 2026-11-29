//! The chameleon tail: a sweep with `capEnd: "point"` on a tight curl, fused onto the sphere at its root.
//!
//! The path is seventeen pivots in the XZ plane. `tail_len(i) = 11 * 0.93^i`, `tail_r(i) = 6.6 * 0.915^i`,
//! `angle(i)` degrees is `4` minus the sum over `k < i` of `1 + 2.9 k`, and `dir` is `[cos angle, 0, sin angle]`.
//! `pivot(0)` is `[75, 0, 59]` and each next pivot steps `dir(i) * tail_len(i)`. The sweep fuses a loft of that
//! path with `radius` and `radiusV` of `0.88 * tail_r(min(i, 15))`, up `[0, 1, 0]`, and no start cap, onto a
//! sphere of radius `tail_r(0)` at the first pivot. The sections are what `sweepSections` builds for that sweep.
//! On this input a point cap is a closed solid of one shell, and a round cap is too.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure. Cargo runs this on every OS the kernel is built for.

use serde_json::{json, Value};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn naked(reply: &Value) -> usize {
    reply["nakedEdges"].as_array().map(Vec::len).unwrap_or(0)
}

#[test]
fn point_cap_on_the_tail_is_one_closed_shell() {
    let sections: Value = serde_json::from_str(include_str!("tail-sections.json")).expect("tail sections");
    for cap in ["point", "round"] {
        let key = format!("tail-{cap}");
        let opened = call(json!({
            "call": "open",
            "key": &key,
            "primitive": { "primitive": "sphere", "origin": [75.0, 0.0, 59.0], "radius": 6.6 }
        }));
        if opened.get("error").is_some() {
            assert!(!require(), "OCCT was required: {opened}");
            return;
        }
        let op = json!({ "kind": "loft", "op": "fuse", "sections": sections[cap] });
        let probed = call(json!({ "call": "probe", "key": &key, "node": 0, "op": op }));
        assert!(
            probed.get("error").is_none() && probed["ok"] == json!(true),
            "{cap} was refused: {probed}"
        );
        assert_eq!(probed["solids"], json!(1), "{cap}: {probed}");
        assert_eq!(probed["shells"], json!(1), "{cap}: {probed}");
        let built = call(json!({ "call": "apply", "key": &key, "parent": 0, "node": 1, "op": op }));
        assert!(built.get("error").is_none(), "{cap} was refused: {built}");
        assert_eq!(built["solid"], json!(true), "{cap}: {built}");
        assert_eq!(naked(&built), 0, "{cap} left open edges: {built}");
        let volume = built["volumeMm3"].as_f64().unwrap_or(0.0);
        assert!(volume > 2_000.0, "{cap} did not fuse the tail onto the sphere: {built}");
    }
}
