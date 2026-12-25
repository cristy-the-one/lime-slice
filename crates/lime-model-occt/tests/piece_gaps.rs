//! Where a cut left the part in pieces, and how far each piece is from the largest body (`pieces[].gapMm` in a probe).
//! A ragged cut through a part of a thousand faces spent more time on that than on its boolean, since Open CASCADE
//! prepared the whole body again for every piece. The body is now prepared once, and these hold the answer to the same
//! numbers: gaps known from the drawing, and Open CASCADE's own distance between the two solids.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use serde_json::{json, Value};

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ok(reply: Value) -> Value {
    assert!(reply.get("error").is_none(), "{reply}");
    reply
}

/// Opens a box standing on the origin. False when there is no kernel.
fn opened(key: &str, size: [f64; 3]) -> bool {
    let reply = call(json!({ "call": "open", "key": key, "box": size }));
    if reply.get("error").is_some() {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {reply}");
        return false;
    }
    true
}

fn near(actual: &Value, expected: f64) {
    let actual = actual.as_f64().unwrap_or(f64::NAN);
    assert!((actual - expected).abs() <= 1e-6, "{actual} is not {expected}");
}

fn outline(points: &[[f64; 2]]) -> Value {
    let to: Vec<Value> = points[1..].iter().chain(&points[..1]).map(|p| json!({ "kind": "line", "to": p })).collect();
    json!({ "start": points[0], "segments": to })
}

const TEETH: usize = 120;
/// How far island `i` stands from the tips of the teeth under it.
fn gap(i: usize) -> f64 {
    0.3 + 0.1 * i as f64
}
/// The side of island `i`: each its own size, so the report's order (largest first) is known.
fn side(i: usize) -> f64 {
    8.5 - 0.5 * i as f64
}

/// A window through a 130 × 50 × 3 plate, 120 teeth along each of its long sides, that leaves eight square islands.
fn ragged_window() -> Value {
    let mut ring: Vec<[f64; 2]> = vec![[5.0, 10.0]];
    for k in 0..TEETH {
        let x = 5.0 + k as f64;
        ring.extend([[x + 0.25, 10.0], [x + 0.25, 12.0], [x + 0.75, 12.0], [x + 0.75, 10.0]]);
    }
    ring.extend([[125.0, 10.0], [125.0, 40.0]]);
    for k in (0..TEETH).rev() {
        let x = 5.0 + k as f64;
        ring.extend([[x + 0.75, 40.0], [x + 0.75, 38.0], [x + 0.25, 38.0], [x + 0.25, 40.0]]);
    }
    ring.push([5.0, 40.0]);
    let mut loops = vec![outline(&ring)];
    for i in 0..8 {
        let (x, y, s) = (8.0 + 14.0 * i as f64, 12.0 + gap(i), side(i));
        loops.push(outline(&[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]));
    }
    json!({ "kind": "extrude", "op": "cut", "label": "window", "loops": loops, "depth": 5.0, "origin": [0.0, 0.0, -1.0], "turn": [0.0, 0.0, 0.0] })
}

#[test]
fn a_ragged_cut_says_how_far_each_island_is() {
    if !opened("ragged", [130.0, 50.0, 3.0]) {
        return;
    }
    let cut = json!({ "kind": "group", "label": "layers", "source": { "kind": "batch" }, "steps": [ragged_window()], "combine": "cut" });
    let probe = ok(call(json!({ "call": "probe", "key": "ragged", "node": 0, "op": cut })));
    assert_eq!(probe["solids"], json!(9), "{probe}");
    let pieces = probe["pieces"].as_array().expect("the islands");
    assert_eq!(pieces.len(), 8, "{probe}");
    for (i, piece) in pieces.iter().enumerate() {
        near(&piece["gapMm"], gap(i));
        near(&piece["volumeMm3"], side(i) * side(i) * 3.0);
        let (x, y, s) = (8.0 + 14.0 * i as f64, 12.0 + gap(i), side(i));
        for (end, want) in [("min", [x, y, 0.0]), ("max", [x + s, y + s, 3.0])] {
            for (axis, want) in want.into_iter().enumerate() {
                let got = piece[end][axis].as_f64().unwrap();
                assert!((got - want).abs() < 1e-3, "island {i}: {end} {got}, not {want}");
            }
        }
    }
    let applied = ok(call(json!({ "call": "apply", "key": "ragged", "parent": 0, "node": 1, "op": cut })));
    // The window's walls (four a tooth, and four at its ends), the plate's own six faces, and six an island.
    assert_eq!(applied["fingerprint"]["faces"], json!(4 * 2 * TEETH + 4 + 6 + 8 * 6), "{}", applied["fingerprint"]);
}

/// A timed probe says how long the report took, apart from the boolean and inside the whole.
#[test]
fn the_report_has_its_own_time() {
    if !opened("ragged-timed", [130.0, 50.0, 3.0]) {
        return;
    }
    let request = json!({ "call": "probe", "key": "ragged-timed", "node": 0, "op": ragged_window() }).to_string();
    let text = std::ffi::CString::new(format!("{{\"timing\":true,{}", &request[1..])).unwrap();
    // SAFETY: `text` ends in a null, and the answer is freed once.
    let reply: Value = unsafe {
        let answer = lime_model_occt::lime_occt_tree(text.as_ptr());
        let reply = serde_json::from_slice(std::ffi::CStr::from_ptr(answer).to_bytes()).expect("JSON");
        lime_model_occt::lime_occt_string_free(answer);
        reply
    };
    let kernel = &ok(reply)["kernelUs"];
    let phase = |name: &str| kernel[name].as_u64().unwrap_or_else(|| panic!("{name}: {kernel}"));
    assert!(phase("piecesUs") > 0 && phase("booleanUs") > 0, "{kernel}");
    let counted: u64 = ["booleanUs", "volumeUs", "meshUs", "readoutUs", "describeUs", "piecesUs"].iter().map(|name| phase(name)).sum();
    assert!(counted <= phase("us") + 50, "the parts are inside the whole: {kernel}");
}

#[cfg(debug_assertions)]
mod both_ways {
    use super::*;

    /// The gaps of step `node`, largest piece first: as a probe reports them and by Open CASCADE's distance between two
    /// solids, which must be the same numbers. Then the microseconds of each.
    fn gaps(key: &str, node: u32) -> (Vec<f64>, u64, u64) {
        let reply = ok(call(json!({ "call": "testGaps", "key": key, "node": node })));
        assert_eq!(reply["prepared"], reply["plain"], "{key}: {reply}");
        let list = reply["prepared"].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
        (list, reply["preparedUs"].as_u64().unwrap(), reply["plainUs"].as_u64().unwrap())
    }

    /// `solids` (a primitive and where it goes) as one part of separate bodies, by way of a STEP file, which may hold
    /// bodies that overlap: no boolean leaves those.
    fn bodies(key: &str, solids: &[(Value, [f64; 3])]) -> bool {
        let names: Vec<String> = (0..solids.len()).map(|i| format!("{key}-{i}")).collect();
        for (name, (primitive, _)) in names.iter().zip(solids) {
            let reply = call(json!({ "call": "open", "key": name, "primitive": primitive }));
            if reply.get("error").is_some() {
                assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {reply}");
                return false;
            }
        }
        let one = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let step = ok(call(json!({
            "call": "export", "key": names[0], "node": 0, "format": "step", "names": names,
            "pieces": names[1..].iter().map(|name| json!({ "key": name, "node": 0 })).collect::<Vec<_>>(),
            "poses": solids.iter().map(|(_, at)| json!({ "m": one, "t": at })).collect::<Vec<_>>(),
        })));
        ok(call(json!({ "call": "open", "key": key, "dataB64": step["bytesBase64"] })));
        true
    }

    fn cuboid(x: f64, y: f64, z: f64) -> Value {
        json!({ "primitive": "box", "origin": [0.0, 0.0, 0.0], "size": [x, y, z] })
    }

    fn ball(radius: f64) -> Value {
        json!({ "primitive": "sphere", "origin": [0.0, 0.0, 0.0], "radius": radius })
    }

    fn pin(radius: f64, height: f64) -> Value {
        json!({ "primitive": "cylinder", "origin": [0.0, 0.0, 0.0], "radius": radius, "height": height })
    }

    fn close(got: &[f64], want: &[f64]) {
        assert_eq!(got.len(), want.len(), "{got:?}");
        for (got, want) in got.iter().zip(want) {
            assert!((got - want).abs() <= 1e-6, "{got} is not {want}");
        }
    }

    #[test]
    fn a_body_prepared_once_gives_the_same_gaps_sooner() {
        if !opened("ragged-both", [130.0, 50.0, 3.0]) {
            return;
        }
        ok(call(json!({ "call": "apply", "key": "ragged-both", "parent": 0, "node": 1, "op": ragged_window() })));
        let (list, prepared, plain) = gaps("ragged-both", 1);
        close(&list, &(0..8).map(gap).collect::<Vec<_>>());
        eprintln!("eight gaps from a body of a thousand faces: {prepared} µs prepared once, {plain} µs one by one");
        // A third of the time here, where Open CASCADE spends what is left on the plate's two flat faces of a thousand
        // edges each; a twelfth on the ragged parts of a voxel garden. Both are timed in turn on one thread, so a busy
        // machine slows both.
        assert!(prepared * 3 < plain * 2, "{prepared} µs prepared once, {plain} µs one by one");
    }

    #[test]
    fn round_bodies_are_as_far_as_the_drawing_says() {
        // A ball 2.5 mm over a slab, away from its edges, and a pin whose side is 4 mm from the slab's.
        let solids = [(cuboid(40.0, 40.0, 10.0), [0.0; 3]), (ball(6.0), [20.0, 20.0, 18.5]), (pin(3.0, 10.0), [47.0, 20.0, 0.0])];
        if bodies("round", &solids) {
            close(&gaps("round", 0).0, &[2.5, 4.0]);
        }
    }

    #[test]
    fn bodies_that_touch_have_no_gap() {
        // At a face, at an edge, and at a corner.
        let solids = [
            (cuboid(20.0, 20.0, 20.0), [0.0; 3]),
            (cuboid(6.0, 6.0, 6.0), [20.0, 5.0, 5.0]),
            (cuboid(5.0, 5.0, 5.0), [-5.0, 5.0, 20.0]),
            (cuboid(4.0, 4.0, 4.0), [20.0, 20.0, 20.0]),
        ];
        if bodies("touch", &solids) {
            close(&gaps("touch", 0).0, &[0.0, 0.0, 0.0]);
        }
    }

    #[test]
    fn a_body_inside_another_has_no_gap() {
        // Wholly inside the block, where the skins are 3 mm apart, and half inside it.
        let solids = [(cuboid(20.0, 20.0, 20.0), [0.0; 3]), (cuboid(6.0, 6.0, 6.0), [3.0, 3.0, 3.0]), (ball(3.0), [20.0, 10.0, 10.0])];
        if bodies("inside", &solids) {
            close(&gaps("inside", 0).0, &[0.0, 0.0]);
        }
    }

    #[test]
    fn a_body_in_a_hollow_is_as_far_as_its_wall() {
        // A block with a sealed 12 mm hollow from 4 to 16, and a 5 mm block in it, 2 mm over the hollow's floor.
        if !opened("hollow", [20.0, 20.0, 20.0]) {
            return;
        }
        let hollow = json!({ "kind": "boolean", "op": "cut", "primitive": "box", "origin": [4.0, 4.0, 4.0], "size": [12.0, 12.0, 12.0], "turn": [0.0, 0.0, 0.0] });
        ok(call(json!({ "call": "apply", "key": "hollow", "parent": 0, "node": 1, "op": hollow })));
        let inner = json!({ "kind": "boolean", "op": "fuse", "primitive": "box", "origin": [7.0, 7.5, 6.0], "size": [5.0, 5.0, 5.0], "turn": [0.0, 0.0, 0.0] });
        let probe = ok(call(json!({ "call": "probe", "key": "hollow", "node": 1, "op": inner })));
        near(&probe["pieces"][0]["gapMm"], 2.0);
        ok(call(json!({ "call": "apply", "key": "hollow", "parent": 1, "node": 2, "op": inner })));
        close(&gaps("hollow", 2).0, &[2.0]);
    }

    #[test]
    fn a_body_in_the_hollow_of_a_smaller_one_is_as_far_as_its_wall() {
        // The core is the largest body here, and the thin shell around it the piece.
        if !opened("shell", [30.0, 30.0, 30.0]) {
            return;
        }
        let hollow = json!({ "kind": "boolean", "op": "cut", "primitive": "box", "origin": [0.5, 0.5, 0.5], "size": [29.0, 29.0, 29.0], "turn": [0.0, 0.0, 0.0] });
        ok(call(json!({ "call": "apply", "key": "shell", "parent": 0, "node": 1, "op": hollow })));
        let core = json!({ "kind": "boolean", "op": "fuse", "primitive": "box", "origin": [2.0, 2.0, 1.5], "size": [26.0, 26.0, 26.0], "turn": [0.0, 0.0, 0.0] });
        ok(call(json!({ "call": "apply", "key": "shell", "parent": 1, "node": 2, "op": core })));
        close(&gaps("shell", 2).0, &[1.0]);
    }
}
