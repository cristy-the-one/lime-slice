//! A face pulled or pushed beside a rounded edge (docs/plan-direct-edit.md, DE1). The round travels with the face at the
//! radius it has, and no other face moves. Open CASCADE's offset carried the distance over to the round and to every
//! face that runs smoothly into it: one side of a 40 × 30 box pulled 5 mm gave 45 × 40, with its 3 mm rounds at 8 mm.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::f64::consts::PI;

use base64::Engine;
use serde_json::{json, Value};

type V3 = [f64; 3];

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

/// A box with a corner at the origin, or `None` without a kernel.
fn open(key: &str, size: V3) -> Option<Value> {
    let opened = call(json!({ "call": "open", "key": key, "box": size }));
    if opened.get("error").is_some() {
        assert!(
            std::env::var_os("LIME_REQUIRE_OCCT").is_none(),
            "OCCT was required: {opened}"
        );
        return None;
    }
    Some(opened)
}

fn apply(key: &str, parent: u32, node: u32, op: &Value) -> Value {
    call(json!({ "call": "apply", "key": key, "parent": parent, "node": node, "op": op }))
}

/// A step that has to land.
fn made(key: &str, parent: u32, node: u32, op: &Value) -> Value {
    let reply = apply(key, parent, node, op);
    assert!(reply.get("error").is_none(), "{op}: {reply}");
    reply
}

fn point(value: &Value) -> V3 {
    [0, 1, 2].map(|i| value[i].as_f64().expect("a number"))
}

fn words(reply: &Value, field: &str) -> Vec<[u8; 4]> {
    let text = reply[field]
        .as_str()
        .unwrap_or_else(|| panic!("no {field}: {reply}"));
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(text)
        .expect("base64");
    bytes
        .chunks_exact(4)
        .map(|w| [w[0], w[1], w[2], w[3]])
        .collect()
}

/// `field` as points.
fn points(reply: &Value, field: &str) -> Vec<V3> {
    let flat: Vec<f64> = words(reply, field)
        .into_iter()
        .map(|w| f64::from(f32::from_le_bytes(w)))
        .collect();
    flat.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect()
}

/// The upright edges at `x`.
fn upright(reply: &Value, x: f64) -> Vec<usize> {
    let mut found = Vec::new();
    for y in [0.0, 30.0] {
        found.extend(edges(reply, |p| {
            (p[0] - x).abs() < 1e-6 && (p[1] - y).abs() < 1e-6
        }));
    }
    found
}

/// The edges whose two ends both pass `keep`.
fn edges(reply: &Value, keep: impl Fn(V3) -> bool) -> Vec<usize> {
    let at = points(reply, "edgePoints");
    let offsets: Vec<usize> = words(reply, "edgeOffsets")
        .into_iter()
        .map(|w| u32::from_le_bytes(w) as usize)
        .collect();
    let found: Vec<usize> = (0..offsets.len() - 1)
        .filter(|&i| {
            offsets[i + 1] > offsets[i] && keep(at[offsets[i]]) && keep(at[offsets[i + 1] - 1])
        })
        .collect();
    assert!(!found.is_empty(), "no edge there");
    found
}

fn round(edges: Vec<usize>, size: f64) -> Value {
    json!({ "kind": "fillet", "edges": edges, "size": size })
}

fn pull(face: usize, distance: f64) -> Value {
    json!({ "kind": "moveFaces", "faces": [{ "face": face, "distance": distance }] })
}

/// The largest flat face that faces `normal`.
fn facing(reply: &Value, normal: V3) -> usize {
    let faces = reply["faces"].as_array().expect("faces");
    let area = |i: usize| faces[i]["areaMm2"].as_f64().unwrap();
    (0..faces.len())
        .filter(|&i| {
            faces[i]["normal"].is_array()
                && (0..3).all(|k| (point(&faces[i]["normal"])[k] - normal[k]).abs() < 1e-6)
        })
        .max_by(|&a, &b| area(a).total_cmp(&area(b)))
        .expect("a face facing that way")
}

/// The radii of the round faces, to a thousandth, in order.
fn radii(reply: &Value) -> Vec<i64> {
    let mut found: Vec<i64> = reply["faces"]
        .as_array()
        .expect("faces")
        .iter()
        .filter_map(|face| face["radiusMm"].as_f64())
        .map(|r| (r * 1000.0).round() as i64)
        .collect();
    found.sort_unstable();
    found
}

/// The part's box, from its mesh.
fn size(reply: &Value) -> V3 {
    let mut low = [f64::MAX; 3];
    let mut high = [f64::MIN; 3];
    for p in points(reply, "positions") {
        for i in 0..3 {
            low[i] = low[i].min(p[i]);
            high[i] = high[i].max(p[i]);
        }
    }
    [0, 1, 2].map(|i| high[i] - low[i])
}

/// The step's volume, box and radii are exactly these.
fn is(reply: &Value, what: &str, volume: f64, dims: V3, rounds: &[f64]) {
    let v = reply["volumeMm3"]
        .as_f64()
        .unwrap_or_else(|| panic!("{what}: {reply}"));
    assert!(
        (v - volume).abs() < 0.01,
        "{what}: volume {v}, not {volume}"
    );
    let got = size(reply);
    assert!(
        (0..3).all(|i| (got[i] - dims[i]).abs() < 1e-3),
        "{what}: size {got:?}, not {dims:?}"
    );
    let want: Vec<i64> = rounds.iter().map(|r| (r * 1000.0).round() as i64).collect();
    assert_eq!(radii(reply), want, "{what}: radii");
}

/// What an edge `length` long loses to a round of radius `r`.
fn lost(r: f64, length: f64) -> f64 {
    (1.0 - PI / 4.0) * r * r * length
}

/// How far each face is pulled in these tests: out and in, by little and by a lot.
const PULLS: [f64; 6] = [0.5, 5.0, 20.0, -0.5, -2.0, -8.0];

#[test]
fn a_side_between_two_upright_rounds() {
    let Some(opened) = open("side", [40.0, 30.0, 20.0]) else {
        return;
    };
    let rounded = made("side", 0, 1, &round(upright(&opened, 40.0), 3.0));
    let side = facing(&rounded, [1.0, 0.0, 0.0]);
    for (i, d) in PULLS.into_iter().enumerate() {
        let moved = apply("side", 1, 2 + i as u32, &pull(side, d));
        is(
            &moved,
            &format!("side {d}"),
            (40.0 + d) * 600.0 - 2.0 * lost(3.0, 20.0),
            [40.0 + d, 30.0, 20.0],
            &[3.0, 3.0],
        );
    }
}

#[test]
fn a_top_beside_one_round() {
    let Some(opened) = open("top", [40.0, 30.0, 20.0]) else {
        return;
    };
    let along = edges(&opened, |p| p[1] < 1e-6 && (p[2] - 20.0).abs() < 1e-6);
    let rounded = made("top", 0, 1, &round(along, 3.0));
    let top = facing(&rounded, [0.0, 0.0, 1.0]);
    for (i, d) in PULLS.into_iter().enumerate() {
        let moved = apply("top", 1, 2 + i as u32, &pull(top, d));
        is(
            &moved,
            &format!("top {d}"),
            (20.0 + d) * 1200.0 - lost(3.0, 40.0),
            [40.0, 30.0, 20.0 + d],
            &[3.0],
        );
    }
}

#[test]
fn the_top_of_a_box_rounded_all_over() {
    let Some(opened) = open("all", [40.0, 30.0, 20.0]) else {
        return;
    };
    let rounded = made("all", 0, 1, &round(edges(&opened, |_| true), 2.0));
    let before = rounded["volumeMm3"].as_f64().unwrap();
    let rounds = [2.0; 20];
    let top = facing(&rounded, [0.0, 0.0, 1.0]);
    // Between the rounds the part is the same outline all the way: a 40 × 30 rectangle with 2 mm corners.
    let outline = 1200.0 - 4.0 * lost(2.0, 1.0);
    for (i, d) in PULLS.into_iter().enumerate() {
        let moved = apply("all", 1, 2 + i as u32, &pull(top, d));
        is(
            &moved,
            &format!("rounded top {d}"),
            before + d * outline,
            [40.0, 30.0, 20.0 + d],
            &rounds,
        );
    }
}

#[test]
fn a_round_beside_a_hole_and_an_upright_leaves_both() {
    let Some(_) = open("step", [40.0, 30.0, 8.0]) else {
        return;
    };
    // An L: the step is 30 long and 8 high, the upright 10 thick and 20 high, with a hole down through the step.
    made(
        "step",
        0,
        1,
        &json!({ "kind": "boolean", "op": "fuse", "primitive": "box", "origin": [0.0, 0.0, 0.0], "size": [10.0, 30.0, 20.0] }),
    );
    let drilled = made(
        "step",
        1,
        2,
        &json!({ "kind": "hole", "origin": [25.0, 15.0, 8.0], "axis": [0.0, 0.0, -1.0], "radius": 4.0, "depth": 8.0, "through": true }),
    );
    let outer = edges(&drilled, |p| {
        (p[0] - 40.0).abs() < 1e-6 && (p[2] - 8.0).abs() < 1e-6
    });
    let rounded = made("step", 2, 3, &round(outer, 3.0));
    let step = facing(&rounded, [0.0, 0.0, 1.0]);
    let volume = |h: f64| 10.0 * 30.0 * 20.0 + 30.0 * 30.0 * h - PI * 16.0 * h - lost(3.0, 30.0);
    for (i, d) in [4.0, 11.0, -3.0].into_iter().enumerate() {
        let moved = apply("step", 3, 4 + i as u32, &pull(step, d));
        is(
            &moved,
            &format!("step {d}"),
            volume(8.0 + d),
            [40.0, 30.0, 20.0],
            &[3.0, 4.0],
        );
    }
    // Past the top of the upright there is no wall left for the step to follow.
    let past = apply("step", 3, 20, &pull(step, 15.0));
    assert!(
        past["error"].is_string(),
        "the step went past the upright: {past}"
    );
}

#[test]
fn a_push_through_the_floor_or_into_a_void_is_refused() {
    let Some(opened) = open("deep", [40.0, 30.0, 20.0]) else {
        return;
    };
    let along = edges(&opened, |p| p[1] < 1e-6 && (p[2] - 20.0).abs() < 1e-6);
    let rounded = made("deep", 0, 1, &round(along.clone(), 3.0));
    let top = facing(&rounded, [0.0, 0.0, 1.0]);
    for d in [-17.0, -20.0, -25.0] {
        let reply = apply("deep", 1, 2, &pull(top, d));
        assert!(reply["error"].is_string(), "{d}: {reply}");
    }
    // A tunnel along X under the top, 6 mm down: the top cannot be pushed into it.
    let bored = made(
        "deep",
        0,
        3,
        &json!({ "kind": "hole", "origin": [40.0, 15.0, 10.0], "axis": [-1.0, 0.0, 0.0], "radius": 4.0, "depth": 40.0, "through": true }),
    );
    let along = edges(&bored, |p| p[1] < 1e-6 && (p[2] - 20.0).abs() < 1e-6);
    let rounded = made("deep", 3, 4, &round(along, 3.0));
    let top = facing(&rounded, [0.0, 0.0, 1.0]);
    is(
        &apply("deep", 4, 5, &pull(top, -5.0)),
        "above the tunnel",
        15.0 * 1200.0 - lost(3.0, 40.0) - PI * 16.0 * 40.0,
        [40.0, 30.0, 15.0],
        &[3.0, 4.0],
    );
    let reply = apply("deep", 4, 6, &pull(top, -9.0));
    assert!(
        reply["error"].is_string(),
        "the top went into the tunnel: {reply}"
    );
}

#[test]
fn a_pull_up_into_an_overhang_is_refused() {
    let Some(_) = open("roof", [40.0, 30.0, 30.0]) else {
        return;
    };
    // A C: a slot 14 high between a floor 8 thick and a roof 8 thick, open at the front.
    let slotted = made(
        "roof",
        0,
        1,
        &json!({ "kind": "boolean", "op": "cut", "primitive": "box", "origin": [10.0, 0.0, 8.0], "size": [30.0, 30.0, 14.0] }),
    );
    let front = edges(&slotted, |p| {
        (p[0] - 40.0).abs() < 1e-6 && (p[2] - 8.0).abs() < 1e-6
    });
    let rounded = made("roof", 1, 2, &round(front, 3.0));
    let floor = facing(&rounded, [0.0, 0.0, 1.0]);
    // The floor of the slot, not the top of the part: it is the smaller of the two.
    let faces = rounded["faces"].as_array().unwrap();
    let floor = (0..faces.len())
        .find(|&i| {
            i != floor
                && faces[i]["normal"].is_array()
                && (point(&faces[i]["normal"])[2] - 1.0).abs() < 1e-6
        })
        .expect("the slot's floor");
    let moved = apply("roof", 2, 3, &pull(floor, 10.0));
    is(
        &moved,
        "floor 10",
        36000.0 - 30.0 * 30.0 * 4.0 - lost(3.0, 30.0),
        [40.0, 30.0, 30.0],
        &[3.0],
    );
    let reply = apply("roof", 2, 4, &pull(floor, 16.0));
    assert!(
        reply["error"].is_string(),
        "the floor went into the roof: {reply}"
    );
}

#[test]
fn a_wall_takes_the_round_at_its_foot_along_and_a_round_itself_is_refused() {
    let Some(_) = open("boss", [40.0, 30.0, 8.0]) else {
        return;
    };
    // A boss 6 in radius on the plate, rounded where it meets it. Its wall cannot grow without the round.
    let boss = made(
        "boss",
        0,
        1,
        &json!({ "kind": "boolean", "op": "fuse", "primitive": "cylinder", "origin": [20.0, 15.0, 6.0], "axis": [0.0, 0.0, 1.0], "radius": 6.0, "height": 12.0 }),
    );
    let faces = |reply: &Value, radius: f64| {
        reply["faces"]
            .as_array()
            .unwrap()
            .iter()
            .position(|face| {
                face["radiusMm"]
                    .as_f64()
                    .is_some_and(|r| (r - radius).abs() < 1e-6)
            })
            .expect("a round face")
    };
    // Without a round at its foot the wall moves alone, and the check on the other faces lets it.
    let wider = made("boss", 1, 2, &pull(faces(&boss, 6.0), 1.0));
    assert!(
        (wider["volumeMm3"].as_f64().unwrap() - (9600.0 + PI * 49.0 * 10.0)).abs() < 0.01,
        "{}",
        wider["volumeMm3"]
    );
    let foot: Vec<usize> = {
        let at = points(&boss, "edgePoints");
        let offsets: Vec<usize> = words(&boss, "edgeOffsets")
            .into_iter()
            .map(|w| u32::from_le_bytes(w) as usize)
            .collect();
        (0..offsets.len() - 1)
            .filter(|&i| {
                at[offsets[i]..offsets[i + 1]].iter().all(|p| {
                    (p[2] - 8.0).abs() < 1e-4
                        && ((p[0] - 20.0).hypot(p[1] - 15.0) - 6.0).abs() < 1e-3
                })
            })
            .collect()
    };
    let rounded = made("boss", 1, 3, &round(foot, 2.0));
    // Its wall takes the round along (DE2c): off, 1 mm out or in, and on again at 2 mm. The foot adds a ring whose
    // outline's middle is (10 - 3 pi) / (3 (4 - pi)) of its radius away from the wall.
    let wall = faces(&rounded, 6.0);
    let middle = 2.0 * (10.0 - 3.0 * PI) / (3.0 * (4.0 - PI));
    for (node, by) in [(6, 1.0), (7, -1.0)] {
        let radius = 6.0 + by;
        let want = 9600.0
            + PI * radius * radius * 10.0
            + 4.0 * (1.0 - PI / 4.0) * 2.0 * PI * (radius + middle);
        let moved = made("boss", 3, node, &pull(wall, by));
        assert!(
            (moved["volumeMm3"].as_f64().unwrap() - want).abs() < 0.01,
            "wall {by}: {} not {want}",
            moved["volumeMm3"]
        );
    }
    // The round itself is no face to pull.
    let itself = rounded["faces"]
        .as_array()
        .unwrap()
        .iter()
        .position(|f| {
            // The one that leans: its normal is read at its middle.
            f["surface"].is_null() && (0.1..0.9).contains(&point(&f["normal"])[2])
        })
        .unwrap_or_else(|| panic!("the round: {}", rounded["faces"]));
    let reply = apply("boss", 3, 4, &pull(itself, 1.0));
    assert!(
        reply["error"]
            .as_str()
            .is_some_and(|e| e.starts_with("This face runs into a round")),
        "{reply}"
    );
    // The boss's own top carries on as before, and so does the plate's top around the round.
    let top = facing(&rounded, [0.0, 0.0, 1.0]);
    let taller = made("boss", 3, 5, &pull(top, 0.0 + 1.0));
    assert!(taller["volumeMm3"].as_f64().unwrap() > rounded["volumeMm3"].as_f64().unwrap());
}

/// Before 8.8 the same step moved other faces too. A saved history with one rebuilds with the repaired result, and the
/// steps after it go on from there. Any other step that comes out different is still stopped.
#[test]
fn a_saved_pull_from_before_the_repair_rebuilds_and_the_next_steps_follow() {
    let Some(opened) = open("old", [40.0, 30.0, 20.0]) else {
        return;
    };
    let rounded = made("old", 0, 1, &round(upright(&opened, 40.0), 3.0));
    let moved = made("old", 1, 2, &pull(facing(&rounded, [1.0, 0.0, 0.0]), 5.0));
    let hole = json!({ "kind": "hole", "origin": [10.0, 15.0, 20.0], "axis": [0.0, 0.0, -1.0], "radius": 4.0, "depth": 20.0, "through": true });
    let drilled = made("old", 2, 3, &hole);
    let saved = |id: u32, parent: u32, reply: &Value, print: Value| json!({ "id": id, "parent": parent, "op": reply["op"], "fingerprint": print });
    let old = |volume: f64, faces: u32, edges: u32| json!({ "volumeMm3": volume, "faces": faces, "edges": edges });
    let open_saved = |key: &str, second: Value, third: Value| {
        call(json!({
            "call": "open", "key": key, "box": [40.0, 30.0, 20.0], "current": 3,
            "nodes": [saved(1, 0, &rounded, rounded["fingerprint"].clone()), saved(2, 1, &moved, second), saved(3, 2, &drilled, third)],
        }))
    };
    // What 8.7 made of them: 45 × 40 with 8 mm rounds, and the hole through that.
    let wide = 45.0 * 40.0 * 20.0 - 2.0 * lost(8.0, 20.0);
    let reply = open_saved(
        "saved",
        old(wide, 8, 18),
        old(wide - PI * 16.0 * 20.0, 9, 21),
    );
    is(
        &reply,
        "rebuilt",
        45.0 * 600.0 - 2.0 * lost(3.0, 20.0) - PI * 16.0 * 20.0,
        [45.0, 30.0, 20.0],
        &[3.0, 3.0, 4.0],
    );
    // The hole alone wrong: that is no repaired pull.
    let reply = open_saved("wrong", moved["fingerprint"].clone(), old(1000.0, 9, 21));
    assert_eq!(reply["broken"], json!(3), "{reply}");
}
