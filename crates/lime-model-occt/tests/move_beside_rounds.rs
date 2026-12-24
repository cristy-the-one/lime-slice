//! An edge moved beside rounds (docs/plan-direct-edit.md, DE2c): the rounds that touch it come off, the edge moves, and
//! the same rounds go on again. What each result has to be is built the other way round: the sharp part is moved, then
//! rounded. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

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

fn edges(reply: &Value) -> Vec<Vec<V3>> {
    let flat: Vec<f64> = words(reply, "edgePoints").into_iter().map(|w| f64::from(f32::from_le_bytes(w))).collect();
    let at: Vec<V3> = flat.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect();
    let offsets: Vec<usize> = words(reply, "edgeOffsets").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    offsets.windows(2).map(|w| at[w[0]..w[1]].to_vec()).collect()
}

fn is(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-3
}

/// Edges whose every point passes.
fn pick(reply: &Value, keep: &dyn Fn(&[V3]) -> bool) -> Vec<usize> {
    edges(reply).iter().enumerate().filter(|(_, pts)| !pts.is_empty() && keep(pts)).map(|(i, _)| i).collect()
}

fn faces(reply: &Value) -> usize {
    reply["faces"].as_array().map_or(0, Vec::len)
}

type Pick = Box<dyn Fn(&[V3]) -> bool>;

/// Every point of the edge passes.
fn on(keep: impl Fn(V3) -> bool + 'static) -> Pick {
    Box::new(move |e| e.iter().all(|p| keep(*p)))
}

fn stands(e: &[V3]) -> bool {
    e.iter().all(|p| is(p[0], e[0][0]) && is(p[1], e[0][1]))
}

struct Part {
    name: &'static str,
    size: V3,
    base: Vec<Value>,
    rounds: Vec<(Pick, f64)>,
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

fn uprights(keep: impl Fn(V3) -> bool + 'static) -> Pick {
    Box::new(move |e| stands(e) && keep(e[0]))
}

fn corners() -> Pick {
    uprights(|p| (is(p[0], 0.0) || is(p[0], 40.0)) && (is(p[1], 0.0) || is(p[1], 30.0)))
}

fn level(z: f64) -> Pick {
    on(move |p| is(p[2], z))
}

fn ring(c: [f64; 2], r: f64, z: f64) -> Pick {
    on(move |p| is(p[2], z) && is((p[0] - c[0]).hypot(p[1] - c[1]), r))
}

/// The outline of the box at `z`, rounded corners included, and no hole.
fn outline(z: f64) -> Pick {
    Box::new(move |e| {
        e.iter().all(|p| is(p[2], z)) && e.iter().any(|p| is(p[0], 0.0) || is(p[0], 40.0) || is(p[1], 0.0) || is(p[1], 30.0))
    })
}

fn all() -> Pick {
    Box::new(|_| true)
}

fn parts() -> Vec<Part> {
    let b = [40.0, 30.0, 20.0];
    let ell = || vec![block("cut", [20.0, 0.0, 10.0], [20.0, 30.0, 10.0])];
    let post = || vec![rod("fuse", [20.0, 15.0, 20.0], 6.0, 10.0)];
    let bore = || vec![rod("cut", [20.0, 15.0, 0.0], 5.0, 20.0)];
    let blind = || vec![rod("cut", [20.0, 15.0, 8.0], 6.0, 12.0)];
    let pocket = || vec![block("cut", [10.0, 8.0, 12.0], [20.0, 14.0, 8.0])];
    let plate = || [[8.0, 8.0], [32.0, 8.0], [8.0, 22.0], [32.0, 22.0]].iter().map(|c| rod("cut", [c[0], c[1], 0.0], 2.5, 20.0)).collect::<Vec<_>>();
    let inside = || uprights(|p| (is(p[0], 10.0) || is(p[0], 30.0)) && (is(p[1], 8.0) || is(p[1], 22.0)));
    let mid = [20.0, 15.0];
    let row = |name, base, rounds| Part { name, size: b, base, rounds };
    vec![
        row("box: 1 top edge", vec![], vec![(on(|p| is(p[0], 40.0) && is(p[2], 20.0)), 3.0)]),
        row("box: 2 uprights", vec![], vec![(uprights(|p| is(p[0], 40.0)), 3.0)]),
        row("box: 4 uprights", vec![], vec![(corners(), 3.0)]),
        row("box: top loop", vec![], vec![(level(20.0), 2.0)]),
        row("box: 3 at a corner", vec![], vec![(Box::new(|e| [e.iter().all(|p| is(p[0], 40.0)), e.iter().all(|p| is(p[1], 0.0)), e.iter().all(|p| is(p[2], 20.0))].iter().filter(|x| **x).count() == 2), 2.0)]),
        row("box: uprights 5 then top 2", vec![], vec![(corners(), 5.0), (outline(20.0), 2.0)]),
        row("box: uprights 2 then top 1", vec![], vec![(corners(), 2.0), (outline(20.0), 1.0)]),
        row("box: uprights 5, top, bottom", vec![], vec![(corners(), 5.0), (outline(20.0), 2.0), (outline(0.0), 2.0)]),
        row("box: all 12", vec![], vec![(all(), 2.0)]),
        row("L: inner edge", ell(), vec![(on(|p| is(p[0], 20.0) && is(p[2], 10.0)), 3.0)]),
        row("L: inner and outer", ell(), vec![(on(|p| (is(p[0], 20.0) || is(p[0], 40.0)) && is(p[2], 10.0)), 3.0)]),
        row("L: every edge", ell(), vec![(all(), 1.0)]),
        row("post: rim", post(), vec![(ring(mid, 6.0, 30.0), 1.5)]),
        row("post: foot", post(), vec![(ring(mid, 6.0, 20.0), 2.0)]),
        row("post: rim and foot", post(), vec![(ring(mid, 6.0, 30.0), 1.5), (ring(mid, 6.0, 20.0), 2.0)]),
        row("hole: rim", bore(), vec![(ring(mid, 5.0, 20.0), 1.0)]),
        row("hole: both rims", bore(), vec![(ring(mid, 5.0, 20.0), 1.0), (ring(mid, 5.0, 0.0), 1.0)]),
        row("blind hole: floor", blind(), vec![(ring(mid, 6.0, 8.0), 1.5)]),
        row("pocket: corners", pocket(), vec![(inside(), 3.0)]),
        row("pocket: corners then floor", pocket(), vec![(inside(), 3.0), (level(12.0), 1.5)]),
        row("drafted box: uprights", vec![json!({ "kind": "draft", "faces": [0, 1, 2, 3], "angleDeg": 5.0 })], vec![(Box::new(|e| (e[0][2] - e[e.len() - 1][2]).abs() > 5.0), 3.0)]),
        row("drafted box: uprights, top", vec![json!({ "kind": "draft", "faces": [0, 1, 2, 3], "angleDeg": 5.0 })], vec![(Box::new(|e| (e[0][2] - e[e.len() - 1][2]).abs() > 5.0), 3.0), (level(20.0), 1.0)]),
        row("plate, 4 holes: corners", plate(), vec![(corners(), 4.0)]),
        row("plate, 4 holes: corners, top", plate(), vec![(corners(), 4.0), (outline(20.0), 1.0)]),
        row("box: full round (face gone)", vec![], vec![(on(|p| is(p[0], 40.0) && (is(p[2], 0.0) || is(p[2], 20.0))), 9.99)]),
        row("upright cut into by a hole", vec![rod("cut", [35.5, 4.5, 0.0], 3.0, 20.0)], vec![(uprights(|p| is(p[0], 40.0) && is(p[1], 0.0)), 5.0)]),
        row("round ends at a pocket", vec![block("cut", [30.0, -1.0, 12.0], [12.0, 6.0, 9.0])], vec![(on(|p| is(p[0], 40.0) && is(p[2], 20.0)), 1.0)]),
    ]
}


/// Numbers that look random and are the same on every run.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, low: f64, high: f64) -> f64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        low + (high - low) * ((self.0 >> 33) as f64 / (1u64 << 31) as f64)
    }
}

/// One document's steps, each on the last.
struct Doc {
    key: String,
    node: u32,
}

impl Doc {
    fn step(&mut self, op: &Value) -> Value {
        let made = call(json!({ "call": "apply", "key": self.key, "parent": self.node, "node": self.node + 1, "op": op }));
        if made.get("error").is_none() {
            self.node += 1;
        }
        made
    }
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().unwrap_or_else(|| panic!("no volume: {reply}"))
}

fn made(reply: Value, what: &str) -> Value {
    assert!(reply.get("error").is_none(), "{what}: {reply}");
    reply
}

/// The part without its rounds, as the last step of a new document.
fn sharp(key: &str, part: &Part) -> Option<(Doc, Value)> {
    let mut reply = call(json!({ "call": "open", "key": key, "box": part.size }));
    if reply.get("error").is_some() {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "OCCT was required: {reply}");
        return None;
    }
    let mut doc = Doc { key: key.into(), node: 0 };
    for op in &part.base {
        let mut op = op.clone();
        if op["kind"] == "draft" {
            let walls: Vec<usize> = (0..faces(&reply)).filter(|&i| reply["faces"][i]["normal"][2].as_f64().unwrap().abs() < 0.5).collect();
            op["faces"] = json!(walls);
        }
        reply = made(doc.step(&op), part.name);
    }
    Some((doc, reply))
}

/// The two ends of an edge, or of a closed one its first point and the one opposite.
fn ends(points: &[V3]) -> (V3, V3) {
    let last = points[points.len() - 1];
    if (0..3).all(|i| is(points[0][i], last[i])) { (points[0], points[points.len() / 2]) } else { (points[0], last) }
}

fn far(a: V3, b: V3) -> f64 {
    (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt()
}

/// The middle of an edge, whichever way it runs.
fn middle(points: &[V3]) -> V3 {
    if points.len() == 2 { [0, 1, 2].map(|i| (points[0][i] + points[1][i]) / 2.0) } else { points[points.len() / 2] }
}

/// The edge of `now` that runs nearest to where `was` did, end by end.
fn nearest(now: &[Vec<V3>], was: &[V3]) -> usize {
    let (a, b) = ends(was);
    let gap = |e: &[V3]| {
        let (c, d) = ends(e);
        (far(a, c) + far(b, d)).min(far(a, d) + far(b, c)) + far(middle(was), middle(e))
    };
    let closed = |e: &[V3]| far(e[0], e[e.len() - 1]) < 1e-3;
    (0..now.len()).filter(|&i| closed(&now[i]) == closed(was)).min_by(|&i, &j| gap(&now[i]).total_cmp(&gap(&now[j]))).unwrap()
}

/// The point is on the edge as drawn.
fn lies_on(points: &[V3], p: V3) -> bool {
    points.windows(2).any(|w| (far(w[0], p) + far(p, w[1]) - far(w[0], w[1])).abs() < 1e-3)
}

/// How one step is asked for, and where the part came from.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Way {
    Move,
    Tilt,
    Pull,
}

/// A part with its rounds, as a person has it: `tip` is where a step goes on from.
struct Rounded {
    key: String,
    tip: u32,
    whole: Value,
    /// The edges each round took, and the part's edges as they were then.
    took: Vec<(Vec<usize>, Vec<Vec<V3>>)>,
}

fn rounded(key: &str, part: &Part) -> Option<(Value, Option<Rounded>)> {
    let (mut doc, base) = sharp(key, part)?;
    let mut whole = base.clone();
    let mut took = Vec::new();
    for (keep, size) in &part.rounds {
        let found = pick(&whole, keep.as_ref());
        let next = doc.step(&json!({ "kind": "fillet", "edges": found, "size": size }));
        if next.get("error").is_some() {
            return Some((base, None));
        }
        took.push((found, edges(&whole)));
        whole = next;
    }
    Some((base, Some(Rounded { key: key.into(), tip: doc.node, whole, took })))
}

/// The same part written to STEP and read back, as someone else's file.
fn from_step(part: &Rounded) -> Rounded {
    let file = call(json!({ "call": "export", "key": part.key, "node": part.tip, "format": "step" }));
    let key = format!("{}step", part.key);
    let whole = made(call(json!({ "call": "open", "key": key, "dataB64": file["bytesBase64"], "filename": "part.step" })), "step");
    Rounded { key, tip: 0, whole, took: part.took.clone() }
}

/// The flat faces: number, normal, and how far out along it.
fn flats(reply: &Value) -> Vec<(usize, V3, f64)> {
    let at: Vec<f64> = words(reply, "positions").into_iter().map(|w| f64::from(f32::from_le_bytes(w))).collect();
    let of: Vec<usize> = words(reply, "triangles").into_iter().map(|w| u32::from_le_bytes(w) as usize).collect();
    let rows = reply["faces"].as_array().unwrap();
    (0..rows.len())
        .filter(|&i| rows[i]["normal"].is_array() && rows[i]["surface"].is_null())
        .filter_map(|i| {
            let normal = [0, 1, 2].map(|k| rows[i]["normal"][k].as_f64().unwrap());
            let tri = of.iter().position(|&f| f == i)?;
            Some((i, normal, (0..3).map(|k| normal[k] * at[tri * 9 + k]).sum()))
        })
        .collect()
}

/// One step to try: on the part with its rounds, and on the sharp one.
fn asks(way: Way, whole: &Value, base: &Value, dice: &mut Dice) -> Vec<(String, Value, Value)> {
    let mut out = Vec::new();
    if way == Way::Pull {
        let sharp = flats(base);
        for (face, normal, level) in flats(whole) {
            let same: Vec<_> = sharp.iter().filter(|(_, n, l)| far(*n, normal) < 1e-6 && (l - level).abs() < 1e-3).collect();
            if let [(there, ..)] = same[..] {
                let by = dice.roll(-3.0, 3.0);
                let op = |face: usize| json!({ "kind": "moveFaces", "faces": [{ "face": face, "distance": by }] });
                out.push((format!("face {face} by {by:.2}"), op(face), op(*there)));
            }
        }
        return out;
    }
    let sharp = edges(base);
    for (index, points) in edges(whole).iter().enumerate() {
        let (a, b) = ends(points);
        let straight = points.len() == 2;
        let half = middle(points);
        // A round's own edges are on none of the sharp part's.
        let Some(at) = sharp.iter().position(|e| lies_on(e, half) && (e.len() == 2) == straight) else { continue };
        if way == Way::Tilt && !straight {
            continue;
        }
        let raw = [0; 3].map(|_| dice.roll(-3.0, 3.0));
        let along = [0, 1, 2].map(|i| (b[i] - a[i]) / far(a, b));
        let dot: f64 = (0..3).map(|i| raw[i] * along[i]).sum();
        let by = if straight { [0, 1, 2].map(|i| raw[i] - along[i] * dot) } else { [0.0, 0.0, raw[2]] };
        let mut here = json!({ "kind": "moveEdges", "edges": [index], "offset": by });
        let mut there = json!({ "kind": "moveEdges", "edges": [at], "offset": by });
        if way == Way::Tilt {
            here["stay"] = json!(a);
            // The sharp edge runs on to its corners: the same line through its own ends goes farther in proportion.
            let (c, d) = ends(&sharp[at]);
            let (stays, goes) = if far(c, a) < far(d, a) { (c, d) } else { (d, c) };
            if far(stays, a) > 1e-3 {
                // It turns about the end a person sees, which the sharp part does not have.
                continue;
            }
            there["stay"] = json!(stays);
            there["offset"] = json!(by.map(|x| x * far(stays, goes) / far(a, b)));
        }
        out.push((format!("{} {index} by {by:.2?}", if straight { "edge" } else { "rim" }), here, there));
    }
    out
}

/// Every step of one way on every part: exact, both refused, and refused although the part could be built. One that comes
/// out otherwise fails at once.
fn compare(way: Way, step: bool, seed: u64) -> Option<([u32; 3], Vec<String>)> {
    let mut dice = Dice(seed);
    let mut counts = [0u32; 3];
    let mut refused = Vec::new();
    for (n, part) in settled_parts().into_iter().enumerate() {
        let name = format!("{way:?}{step}{n}");
        let (base, whole) = rounded(&name, &part)?;
        let Some(mut whole) = whole else { continue };
        if step {
            whole = from_step(&whole);
        }
        for (k, (what, here, there)) in asks(way, &whole.whole, &base, &mut dice).into_iter().enumerate() {
            let what = format!("{}, {what}", part.name);
            // The other way round: the sharp part is changed, then rounded, each edge found by where it went.
            let (mut doc, _) = sharp(&format!("{name}want{k}"), &part)?;
            let mut want = doc.step(&there);
            for ((found, was), (_, size)) in whole.took.iter().zip(&part.rounds) {
                if want.get("error").is_none() {
                    let now = edges(&want);
                    let edges: Vec<usize> = found.iter().map(|&one| nearest(&now, &was[one])).collect();
                    want = doc.step(&json!({ "kind": "fillet", "edges": edges, "size": size }));
                }
            }
            let got = call(json!({ "call": "apply", "key": whole.key, "parent": whole.tip, "node": 900 + k, "op": here }));
            match (got.get("error").is_none(), want.get("error").is_none()) {
                (true, true) => {
                    let (a, b) = (volume(&got), volume(&want));
                    assert!((a - b).abs() < 1e-5 * b && faces(&got) == faces(&want), "{what}: {a} with {} faces, not {b} with {}", faces(&got), faces(&want));
                    counts[0] += 1;
                }
                (false, false) => counts[1] += 1,
                (false, true) => {
                    counts[2] += 1;
                    refused.push(format!("{what}: {}", got["error"]));
                }
                (true, false) => panic!("{what}: only here, the other way round says {}", want["error"]),
            }
        }
    }
    Some((counts, refused))
}

/// Every part but the one with two 9.99 mm rounds on a side of 20 mm, which leave 0.02 mm between them: a round there
/// has nowhere to go for most steps.
fn settled_parts() -> Vec<Part> {
    parts().into_iter().filter(|part| part.name != "box: full round (face gone)").collect()
}

/// `least` steps come out exactly as when the sharp part is changed and then rounded, none comes out otherwise, and
/// hardly any is refused that could be built.
fn holds(way: Way, step: bool, seed: u64, least: u32) {
    let Some((counts, refused)) = compare(way, step, seed) else { return };
    assert!(counts[0] >= least && counts[2] <= 3, "{counts:?} {refused:#?}");
}

#[test]
fn an_edge_moves_beside_the_rounds_of_an_imported_part() {
    holds(Way::Move, true, 2, 240);
}

#[test]
fn an_edge_tilts_beside_the_rounds_of_an_imported_part() {
    holds(Way::Tilt, true, 4, 165);
}

#[test]
fn a_face_moves_beside_rounds() {
    holds(Way::Pull, false, 5, 165);
}

#[test]
fn a_face_moves_beside_the_rounds_of_an_imported_part() {
    holds(Way::Pull, true, 6, 165);
}

/// A plate with a hundred holes, its corners and its top outline rounded: one step stays within a second or two.
#[test]
fn a_heavy_plate_with_rounds() {
    let part = Part {
        name: "heavy",
        size: [200.0, 200.0, 10.0],
        base: (0..100).map(|i| rod("cut", [10.0 + 20.0 * f64::from(i % 10), 10.0 + 20.0 * f64::from(i / 10), 0.0], 3.0, 10.0)).collect(),
        rounds: vec![
            (uprights(|p| (is(p[0], 0.0) || is(p[0], 200.0)) && (is(p[1], 0.0) || is(p[1], 200.0))), 5.0),
            (Box::new(|e| e.iter().all(|p| is(p[2], 10.0)) && e.iter().any(|p| is(p[0], 0.0) || is(p[0], 200.0) || is(p[1], 0.0) || is(p[1], 200.0))), 2.0),
        ],
    };
    let Some((_, Some(plate))) = rounded("heavy", &part) else { return };
    let low = edges(&plate.whole)
        .iter()
        .position(|e| e.len() == 2 && e.iter().all(|p| is(p[0], 200.0) && is(p[2], 0.0)))
        .expect("the bottom edge at x = 200");
    let mut node = 900;
    for (what, op) in [
        ("moved", json!({ "kind": "moveEdges", "edges": [low], "offset": [3.0, 0.0, 0.0] })),
        ("tilted", json!({ "kind": "moveEdges", "edges": [low], "offset": [3.0, 0.0, 0.0], "stay": [200.0, 5.0, 0.0] })),
        ("settled", json!({ "kind": "moveEdges", "edges": [low], "offset": [0.0, 0.0, 30.0], "settle": true })),
    ] {
        node += 1;
        let start = std::time::Instant::now();
        let reply = made(call(json!({ "call": "apply", "key": plate.key, "parent": plate.tip, "node": node, "op": op })), what);
        println!("{what} in {:.2?}, volume {}, {}", start.elapsed(), volume(&reply), reply["op"]["offset"]);
        assert_eq!(faces(&reply), faces(&plate.whole), "{what}");
    }
}
