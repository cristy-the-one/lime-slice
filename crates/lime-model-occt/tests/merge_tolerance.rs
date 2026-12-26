//! A ball on the end of a sleeve, and a slot cut into the ball. After each boolean Open CASCADE merges the faces left on one
//! surface. Here what it makes is no closed solid, so the boolean's own solid is kept, but the merge had widened the
//! tolerance of a corner of that one to several millimetres, where the ball's seam ends. An extrude into it was then
//! refused ("does not change the part"), and a box took too little or nothing and said ok (found 2026-12-26 on 9.5.0).
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use serde_json::{json, Value};

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn volume(reply: &Value) -> f64 {
    assert!(reply.get("error").is_none(), "{reply}");
    reply["volumeMm3"].as_f64().expect("volumeMm3")
}

#[test]
fn a_slot_in_a_ball_on_a_sleeve_takes_what_it_covers() {
    // Outer radius, bore, from, to along X, and the ball's radius at the origin.
    for (k, [outer, bore, from, to, ball]) in [
        [10.0, 6.0, 2.0, 20.0, 8.0],
        [9.0, 7.0, 1.0, 20.0, 8.0],
        [12.0, 7.0, -3.0, 20.0, 9.0],
        [8.0, 5.0, 4.0, 20.0, 8.0],
    ]
    .into_iter()
    .enumerate()
    {
        let key = format!("merge-tolerance-{k}");
        let sleeve = call(json!({
            "call": "open", "key": key, "chordMm": 0.1,
            "feature": {
                "kind": "revolve", "op": "fuse", "origin": [0.0, 0.0, 0.0], "turn": [90.0, 0.0, 0.0], "axisDir": [1.0, 0.0],
                "profile": [[from, bore], [to, bore], [to, outer], [from, outer]],
            },
        }));
        if sleeve.get("error").is_some() {
            assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {sleeve}");
            return;
        }
        let apply = |parent: u64, node: u64, op: Value| call(json!({ "call": "apply", "key": key, "parent": parent, "node": node, "chordMm": 0.1, "op": op }));
        let whole = volume(&apply(0, 1, json!({ "kind": "boolean", "op": "fuse", "primitive": "sphere", "origin": [0.0, 0.0, 0.0], "radius": ball })));
        // The same slot, 4.6 x 3.8 x 16 mm, straight down from the ball's middle: extruded, and as a box.
        let extruded = whole - volume(&apply(1, 2, json!({
            "kind": "extrude", "op": "cut", "origin": [0.0, 1.9, 0.0], "turn": [90.0, 0.0, 0.0], "depth": 3.8,
            "profile": [[-2.3, -16.0], [2.3, -16.0], [2.3, 0.0], [-2.3, 0.0]],
        })));
        let boxed = whole - volume(&apply(1, 3, json!({
            "kind": "boolean", "op": "cut", "primitive": "box", "origin": [-2.3, -1.9, -16.0], "size": [4.6, 3.8, 16.0],
        })));
        // At least what it takes out of the ball alone, to the ball's surface at the slot's corner.
        let least = 4.6 * 3.8 * (ball * ball - 2.3f64.powi(2) - 1.9f64.powi(2)).sqrt();
        assert!(extruded > least && extruded < 4.6 * 3.8 * 16.0, "sleeve {k}: the slot took {extruded} of {whole}, at least {least}");
        assert!((extruded - boxed).abs() < 0.01, "sleeve {k}: extruded {extruded}, as a box {boxed}");
        call(json!({ "call": "close", "key": key }));
    }
}
