//! Faces taken off a part, the ones around them closing the gap (docs/plan-direct-edit.md, DE4). Every wanted volume is
//! worked out here, without the kernel. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::f64::consts::PI;
use std::sync::atomic::{AtomicU32, Ordering};

use base64::Engine;
use serde_json::{json, Value};

type V3 = [f64; 3];

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn words(reply: &Value, field: &str) -> Vec<[u8; 4]> {
    let text = reply[field].as_str().unwrap_or_else(|| panic!("no {field}: {reply}"));
    base64::engine::general_purpose::STANDARD.decode(text).unwrap().chunks_exact(4).map(|w| [w[0], w[1], w[2], w[3]]).collect()
}

fn floats(reply: &Value, field: &str) -> Vec<V3> {
    let flat: Vec<f64> = words(reply, field).into_iter().map(|w| f64::from(f32::from_le_bytes(w))).collect();
    flat.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect()
}

fn edges(reply: &Value) -> Vec<Vec<V3>> {
    let at = floats(reply, "edgePoints");
    let offsets: Vec<usize> = words(reply, "edgeOffsets").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    offsets.windows(2).map(|w| at[w[0]..w[1]].to_vec()).collect()
}

/// The faces all of whose drawn corners pass.
fn faces_where(reply: &Value, keep: impl Fn(V3) -> bool) -> Vec<usize> {
    let at = floats(reply, "positions");
    let of: Vec<usize> = words(reply, "triangles").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    let count = reply["faces"].as_array().unwrap().len();
    (0..count)
        .filter(|&face| {
            let mut any = false;
            let all = of.iter().enumerate().filter(|(_, &f)| f == face).all(|(t, _)| {
                any = true;
                (0..3).all(|k| keep(at[t * 3 + k]))
            });
            any && all
        })
        .collect()
}

fn is(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-3
}

/// One part, step on step.
struct Doc {
    key: String,
    node: u32,
    now: Value,
}

impl Doc {
    fn open(key: &str) -> Option<Self> {
        let now = call(json!({ "call": "open", "key": key, "box": [40.0, 30.0, 20.0] }));
        if now.get("error").is_some() {
            assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {now}");
            return None;
        }
        Some(Self { key: key.into(), node: 0, now })
    }

    fn step(&mut self, op: Value) -> &Value {
        let made = call(json!({ "call": "apply", "key": self.key, "parent": self.node, "node": self.node + 1, "op": op }));
        assert!(made.get("error").is_none(), "{}: {op}: {}", self.key, made["error"]);
        self.node += 1;
        self.now = made;
        &self.now
    }

    /// The step on a node of its own, so the part can be asked again from where it stands.
    fn ask(&self, op: &Value) -> Value {
        static NEXT: AtomicU32 = AtomicU32::new(1000);
        call(json!({ "call": "apply", "key": self.key, "parent": self.node, "node": NEXT.fetch_add(1, Ordering::Relaxed), "op": op }))
    }

    /// The same part written to STEP and read back, as someone else's file.
    fn step_copy(&self) -> Self {
        let file = call(json!({ "call": "export", "key": self.key, "node": self.node, "format": "step" }));
        let key = format!("{}-step", self.key);
        let now = call(json!({ "call": "open", "key": key, "dataB64": file["bytesBase64"], "filename": "part.step" }));
        assert!(now.get("error").is_none(), "{now}");
        Self { key, node: 0, now }
    }

    fn volume(&self) -> f64 {
        self.now["volumeMm3"].as_f64().unwrap()
    }

    fn count(&self) -> usize {
        self.now["faces"].as_array().unwrap().len()
    }
}

fn boolean(op: &str, primitive: Value) -> Value {
    let mut out = json!({ "kind": "boolean", "op": op, "turn": [0.0, 0.0, 0.0], "merge": true });
    for (k, v) in primitive.as_object().unwrap() {
        out[k] = v.clone();
    }
    out
}

fn block(op: &str, origin: V3, size: V3) -> Value {
    boolean(op, json!({ "primitive": "box", "origin": origin, "size": size }))
}

fn rod(op: &str, origin: V3, radius: f64, height: f64) -> Value {
    boolean(op, json!({ "primitive": "cylinder", "origin": origin, "radius": radius, "height": height }))
}

fn blend(kind: &str, doc: &Doc, size: f64, keep: impl Fn(&[V3]) -> bool) -> Value {
    let found: Vec<usize> = edges(&doc.now).iter().enumerate().filter(|(_, e)| keep(e)).map(|(i, _)| i).collect();
    assert!(!found.is_empty());
    json!({ "kind": kind, "edges": found, "size": size })
}

fn delete(faces: &[usize]) -> Value {
    json!({ "kind": "deleteFaces", "faces": faces })
}

/// Deleting `faces` leaves `volume` with `left` faces, on the part and on its STEP copy, and `went` faces are named.
fn leaves(doc: &Doc, what: &str, find: &dyn Fn(&Value) -> Vec<usize>, volume: f64, left: usize, went: usize) {
    for mut part in [doc.step_copy(), Doc { key: doc.key.clone(), node: doc.node, now: doc.now.clone() }] {
        let picked = find(&part.now);
        assert!(!picked.is_empty(), "{what}: nothing to pick");
        let reply = part.ask(&delete(&picked[..1]));
        assert!(reply.get("error").is_none(), "{what} on {}: {}", part.key, reply["error"]);
        part.now = reply;
        assert!((part.volume() - volume).abs() < 1e-5 * volume, "{what} on {}: {} not {volume}", part.key, part.volume());
        assert_eq!(part.count(), left, "{what} on {}: faces left", part.key);
        assert_eq!(part.now["op"]["faces"].as_array().unwrap().len(), went, "{what} on {}: faces named", part.key);
    }
}

const BLOCK: f64 = 24_000.0;

#[test]
fn a_round_or_a_chamfer_gives_the_corner_back() {
    let Some(mut doc) = Doc::open("corner") else { return };
    let upright = |e: &[V3]| e.iter().all(|p| is(p[0], 40.0) && is(p[1], 0.0));
    let op = blend("fillet", &doc, 5.0, upright);
    doc.step(op);
    let bend = |reply: &Value| faces_where(reply, |p| p[0] > 34.9 && p[1] < 5.1 && ((p[0] - 35.0).hypot(p[1] - 5.0) - 5.0).abs() < 1e-3);
    leaves(&doc, "one round", &bend, BLOCK, 6, 1);

    let Some(mut doc) = Doc::open("bevel") else { return };
    let op = blend("chamfer", &doc, 4.0, upright);
    doc.step(op);
    leaves(&doc, "a chamfer", &|reply| faces_where(reply, |p| is(p[0] - p[1], 36.0)), BLOCK, 6, 1);

    // One round of a loop of four goes alone, and its corner is sharp again. The three left take off the corner of a
    // square along 40 + 30 + 40 mm, less what two of them both take off at each corner they share.
    let Some(mut doc) = Doc::open("loop") else { return };
    let op = blend("fillet", &doc, 2.0, |e| e.iter().all(|p| is(p[2], 20.0)));
    doc.step(op);
let side = |reply: &Value| faces_where(reply, |p| p[0] > 37.9 && p[2] > 17.9);
    let shared = 16.0 - 4.0 * PI - 8.0 / 3.0;
    leaves(&doc, "one round of a loop", &side, BLOCK - 4.0 * (1.0 - PI / 4.0) * 110.0 + 2.0 * shared, 9, 1);
    let mut all = doc.step_copy();
    let top = faces_where(&all.now, |p| is(p[2], 20.0));
    let mut rounds = faces_where(&all.now, |p| p[2] > 17.9);
    rounds.retain(|face| !top.contains(face));
    assert_eq!(rounds.len(), 4);
    all.step(delete(&rounds));
    assert!((all.volume() - BLOCK).abs() < 1e-3 && all.count() == 6, "{} with {}", all.volume(), all.count());
}

#[test]
fn a_hole_a_pocket_or_a_boss_goes_as_a_whole_from_any_of_its_faces() {
    let Some(mut doc) = Doc::open("hole") else { return };
    doc.step(rod("cut", [20.0, 15.0, 0.0], 4.0, 20.0));
    doc.step(rod("cut", [8.0, 8.0, 0.0], 2.0, 20.0));
    let other = PI * 4.0 * 20.0;
    let wall = |x: f64, y: f64, r: f64| move |reply: &Value| faces_where(reply, |p| ((p[0] - x).hypot(p[1] - y) - r).abs() < 1e-2);
    leaves(&doc, "a hole beside another", &wall(20.0, 15.0, 4.0), BLOCK - other, 7, 1);

    // Counterbored: the wide part takes the narrow one along, and the narrow one goes alone.
    let Some(mut doc) = Doc::open("bore") else { return };
    doc.step(rod("cut", [20.0, 15.0, 0.0], 3.0, 20.0));
    doc.step(rod("cut", [20.0, 15.0, 14.0], 6.0, 6.0));
    let wide = |reply: &Value| faces_where(reply, |p| ((p[0] - 20.0).hypot(p[1] - 15.0) - 6.0).abs() < 1e-2 && p[2] > 13.9).into_iter().filter(|&f| {
        let at = faces_where(reply, |p| is(p[2], 14.0));
        !at.contains(&f)
    }).collect::<Vec<_>>();
    leaves(&doc, "a counterbore", &wide, BLOCK, 6, 3);
    leaves(&doc, "the bore under it", &wall(20.0, 15.0, 3.0), BLOCK - PI * 36.0 * 6.0, 8, 1);

    let Some(mut doc) = Doc::open("pocket") else { return };
    doc.step(block("cut", [10.0, 8.0, 12.0], [20.0, 14.0, 8.0]));
    let op = blend("fillet", &doc, 3.0, |e| e.len() == 2 && is(e[0][0], e[1][0]) && is(e[0][1], e[1][1]) && e[0][0] > 9.0 && e[0][0] < 31.0);
    doc.step(op);
    let floor = |reply: &Value| faces_where(reply, |p| is(p[2], 12.0));
    leaves(&doc, "a pocket with round corners, by its floor", &floor, BLOCK, 6, 9);
    leaves(&doc, "and by a wall", &|reply| faces_where(reply, |p| is(p[0], 10.0)), BLOCK, 6, 9);

    // A blind hole's floor takes the hole along: without it the hole would come out at the other side.
    let Some(mut doc) = Doc::open("blind") else { return };
    doc.step(rod("cut", [20.0, 15.0, 8.0], 5.0, 12.0));
    leaves(&doc, "a blind hole by its floor", &|reply| faces_where(reply, |p| is(p[2], 8.0)), BLOCK, 6, 2);

    let Some(mut doc) = Doc::open("boss") else { return };
    doc.step(rod("fuse", [20.0, 15.0, 20.0], 6.0, 10.0));
    let op = blend("fillet", &doc, 1.5, |e| e.iter().all(|p| is(p[2], 20.0) && is((p[0] - 20.0).hypot(p[1] - 15.0), 6.0)));
    doc.step(op);
    leaves(&doc, "a boss with a round at its foot", &|reply| faces_where(reply, |p| is(p[2], 30.0)), BLOCK, 6, 3);
}

/// A slot, a notch and a step are open at a side: any face of one fills it.
#[test]
fn a_slot_a_notch_or_a_step_is_filled() {
    for (key, cut, floor, went) in [
        ("slot", block("cut", [15.0, -1.0, 12.0], [10.0, 32.0, 9.0]), 12.0, 3),
        ("notch", block("cut", [30.0, 10.0, 12.0], [11.0, 10.0, 9.0]), 12.0, 4),
        ("ledge", block("cut", [25.0, -1.0, 10.0], [16.0, 32.0, 11.0]), 10.0, 2),
    ] {
        let Some(mut doc) = Doc::open(key) else { return };
        doc.step(cut);
        leaves(&doc, key, &|reply| faces_where(reply, |p| is(p[2], floor)), BLOCK, 6, went);
    }
}

/// Letters on an imported part: one letter is a small boss, and a pick of several takes them all.
#[test]
fn raised_marks_come_off_one_by_one_or_together() {
    let Some(mut doc) = Doc::open("marks") else { return };
    for x in [8.0, 18.0, 28.0] {
        doc.step(block("fuse", [x, 10.0, 20.0], [4.0, 8.0, 1.0]));
        doc.step(block("fuse", [x + 4.0, 10.0, 20.0], [3.0, 2.0, 1.0]));
    }
    let one = 4.0 * 8.0 + 3.0 * 2.0;
    let mut part = doc.step_copy();
    let tops = faces_where(&part.now, |p| is(p[2], 21.0));
    assert_eq!(tops.len(), 3, "three marks");
    let single = part.ask(&delete(&tops[..1]));
    assert!((single["volumeMm3"].as_f64().unwrap() - (BLOCK + 2.0 * one)).abs() < 1e-3, "{}", single["volumeMm3"]);
    part.step(delete(&tops));
    assert!((part.volume() - BLOCK).abs() < 1e-3 && part.count() == 6, "{} with {}", part.volume(), part.count());
}

#[test]
fn what_cannot_go_says_why() {
    let Some(mut doc) = Doc::open("stay") else { return };
    let side = faces_where(&doc.now, |p| is(p[0], 40.0));
    let error = |reply: Value| reply["error"].as_str().unwrap_or_else(|| panic!("not refused: {reply}")).to_string();
    assert_eq!(error(doc.ask(&delete(&side))), "The faces around this one cannot meet to close the gap, so nothing was deleted.");
    assert_eq!(error(doc.ask(&delete(&[]))), "Pick a face to delete.");
    assert_eq!(error(doc.ask(&delete(&[99]))), "That face is not on this solid.");
    // A roof's slanted side can: the others run on to a new ridge line.
    doc.step(json!({ "kind": "split", "origin": [30.0, 0.0, 20.0], "normal": [1.0, 0.0, 1.0] }));
    let slant = faces_where(&doc.now, |p| is(p[0] + p[2], 50.0));
    doc.step(delete(&slant));
    assert!((doc.volume() - BLOCK).abs() < 1e-3, "{}", doc.volume());
}

/// The stored step names every face that went, so it rebuilds without looking for them again.
#[test]
fn a_saved_delete_rebuilds() {
    let Some(mut doc) = Doc::open("kept") else { return };
    doc.step(block("cut", [10.0, 8.0, 12.0], [20.0, 14.0, 8.0]));
    let pocket = doc.now.clone();
    let floor = faces_where(&doc.now, |p| is(p[2], 12.0));
    doc.step(delete(&floor));
    let gone = doc.now.clone();
    let saved = |id: u32, parent: u32, reply: &Value| json!({ "id": id, "parent": parent, "op": reply["op"], "fingerprint": reply["fingerprint"] });
    let again = call(json!({ "call": "open", "key": "kept-again", "box": [40.0, 30.0, 20.0], "current": 2, "nodes": [saved(1, 0, &pocket), saved(2, 1, &gone)] }));
    assert!(again.get("error").is_none() && again["broken"].is_null(), "{again}");
    assert!((again["volumeMm3"].as_f64().unwrap() - BLOCK).abs() < 1e-3);
}

/// A plate with a hundred holes: one of them goes without a wait.
#[test]
fn a_hole_of_a_heavy_plate() {
    let Some(mut doc) = Doc::open("many") else { return };
    for i in 0..60 {
        doc.step(rod("cut", [2.0 + 4.0 * f64::from(i % 10), 2.5 + 5.0 * f64::from(i / 10), 0.0], 1.0, 20.0));
    }
    let wall = faces_where(&doc.now, |p| ((p[0] - 18.0).hypot(p[1] - 12.5) - 1.0).abs() < 1e-2);
    let start = std::time::Instant::now();
    let gone = doc.ask(&delete(&wall));
    println!("one of 60 holes in {:.2?}", start.elapsed());
    assert!((gone["volumeMm3"].as_f64().unwrap() - (BLOCK - 59.0 * PI * 20.0)).abs() < 1e-2, "{}", gone["volumeMm3"]);
}
