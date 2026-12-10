//! Set origin (docs/plan-kicad-parts.md D7, milestone 3): a Model step that moves and turns a solid inside its own frame.
//! The point becomes 0, 0, 0, then the solid turns about X, then Y, then Z. The shape does not change: the volume, the
//! face and edge counts, each face's area in its place, and the step each face came from all stay; only the box moves.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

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
    assert!(reply.get("error").is_none(), "{request} -> {reply}");
    reply
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().expect("volumeMm3")
}

fn counts(reply: &Value) -> (u64, u64) {
    let fingerprint = &reply["fingerprint"];
    (fingerprint["faces"].as_u64().expect("faces"), fingerprint["edges"].as_u64().expect("edges"))
}

/// Each face's area, in face order.
fn areas(reply: &Value) -> Vec<f64> {
    reply["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .map(|face| face["areaMm2"].as_f64().expect("areaMm2"))
        .collect()
}

/// The step each face came from, in face order.
fn steps(reply: &Value) -> Vec<u64> {
    reply["stepFaces"]
        .as_array()
        .expect("stepFaces")
        .iter()
        .map(|step| step.as_u64().expect("a step"))
        .collect()
}

/// The box of the plate mesh's points: min then max.
fn bounds(reply: &Value) -> [[f64; 3]; 2] {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("positions"))
        .expect("base64");
    let mut out = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
    for (index, chunk) in bytes.chunks_exact(4).enumerate() {
        let value = f64::from(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        let axis = index % 3;
        out[0][axis] = out[0][axis].min(value);
        out[1][axis] = out[1][axis].max(value);
    }
    out
}

fn near_box(actual: [[f64; 3]; 2], expected: [[f64; 3]; 2], what: &str) {
    for side in 0..2 {
        for axis in 0..3 {
            assert!(
                (actual[side][axis] - expected[side][axis]).abs() < 1e-4,
                "{what}: {actual:?} is not {expected:?}"
            );
        }
    }
}

fn near(actual: f64, expected: f64, what: &str) {
    assert!((actual - expected).abs() < 1e-6 * expected.abs().max(1.0), "{what}: {actual} is not {expected}");
}

fn set_origin(key: &str, parent: u32, node: u32, point: [f64; 3], turn: [f64; 3]) -> Value {
    ok(json!({ "call": "apply", "key": key, "parent": parent, "node": node,
        "op": { "kind": "setOrigin", "point": point, "turn": turn } }))
}

#[test]
fn set_origin_moves_and_turns_the_solid_and_keeps_its_shape() {
    // A 20 x 10 x 6 box with its min corner on the origin.
    let opened = call(json!({ "call": "open", "key": "origin", "primitive":
        { "primitive": "box", "origin": [0.0, 0.0, 0.0], "size": [20.0, 10.0, 6.0] } }));
    if opened.get("error").is_some() {
        assert!(!require(), "OCCT was required: {opened}");
        return;
    }
    near_box(bounds(&opened), [[0.0, 0.0, 0.0], [20.0, 10.0, 6.0]], "the box as built");
    // A hole, so the solid has a face of each kind and a step of its own to keep.
    let holed = ok(json!({ "call": "apply", "key": "origin", "parent": 0, "node": 1,
        "op": { "kind": "hole", "origin": [5.0, 5.0, 6.0], "axis": [0.0, 0.0, -1.0], "radius": 1.5, "depth": 6.0, "through": true } }));

    // The middle of the box's base becomes the origin, then the part turns 90 degrees about Z: X runs along its short side.
    let moved = set_origin("origin", 1, 2, [10.0, 5.0, 0.0], [0.0, 0.0, 90.0]);
    near(volume(&moved), volume(&holed), "the volume");
    assert_eq!(counts(&moved), counts(&holed), "the face and edge counts");
    let (before, after) = (areas(&holed), areas(&moved));
    assert_eq!(before.len(), after.len());
    for (index, (a, b)) in before.iter().zip(&after).enumerate() {
        near(*b, *a, &format!("face {index}'s area"));
    }
    assert_eq!(steps(&moved), steps(&holed), "each face keeps the step that made it");
    near_box(bounds(&moved), [[-5.0, -10.0, 0.0], [5.0, 10.0, 6.0]], "moved to the base centre and turned about Z");

    // A turn alone, about the origin: 90 degrees about X stands the part's Y up along Z.
    let stood = set_origin("origin", 1, 3, [0.0, 0.0, 0.0], [90.0, 0.0, 0.0]);
    near(volume(&stood), volume(&holed), "the volume");
    assert_eq!(counts(&stood), counts(&holed));
    near_box(bounds(&stood), [[0.0, -6.0, 0.0], [20.0, 0.0, 10.0]], "turned about X");

    // A move alone.
    let shifted = set_origin("origin", 1, 4, [20.0, 0.0, 6.0], [0.0, 0.0, 0.0]);
    near_box(bounds(&shifted), [[-20.0, 0.0, -6.0], [0.0, 10.0, 0.0]], "moved only");

    // The turns apply about X, then Y, then Z, as every turn reads: [90, 0, 90] takes +X to +Y, +Y to +Z, +Z to +X.
    let both = set_origin("origin", 1, 5, [0.0, 0.0, 0.0], [90.0, 0.0, 90.0]);
    near_box(bounds(&both), [[0.0, 0.0, 0.0], [6.0, 20.0, 10.0]], "turned about X, then Z");

    // A step that changes nothing is refused, and nothing is added.
    let still = call(json!({ "call": "apply", "key": "origin", "parent": 1, "node": 6,
        "op": { "kind": "setOrigin", "point": [0.0, 0.0, 0.0], "turn": [0.0, 0.0, 0.0] } }));
    let error = still["error"].as_str().unwrap_or_else(|| panic!("not refused: {still}"));
    assert!(error.contains("changes nothing"), "{error}");

    // Edges keep their numbers: a fillet on the same edge index has the same size of result after the move.
    let edge = 0;
    let rounded_before = ok(json!({ "call": "apply", "key": "origin", "parent": 1, "node": 7,
        "op": { "kind": "fillet", "edges": [edge], "size": 1.0 } }));
    let rounded_after = ok(json!({ "call": "apply", "key": "origin", "parent": 2, "node": 8,
        "op": { "kind": "fillet", "edges": [edge], "size": 1.0 } }));
    near(volume(&rounded_after), volume(&rounded_before), "a fillet on the same edge number");
}
