//! A face turned about a line in it, and a hole, a pocket or a boss moved over the part (docs/plan-direct-edit.md, DE3).
//! Every wanted volume is worked out here, without the kernel. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

mod direct;

use std::f64::consts::PI;

use direct::{blend, block, call, edges, faces_where, floats, is, rod, Doc, V3};
use serde_json::{json, Value};

const BLOCK: f64 = 24_000.0;

fn turn(face: usize, point: V3, axis: V3, deg: f64) -> Value {
    json!({ "kind": "turnFace", "face": face, "point": point, "axis": axis, "deg": deg })
}

fn shift(face: usize, offset: V3) -> Value {
    json!({ "kind": "moveFeature", "face": face, "offset": offset })
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().unwrap_or_else(|| panic!("refused: {reply}"))
}

fn error(reply: &Value) -> &str {
    reply["error"].as_str().unwrap_or_else(|| panic!("not refused: {reply}"))
}

/// A look ahead, which also says where it could go instead.
fn probe(doc: &Doc, op: &Value) -> Value {
    call(json!({ "call": "probe", "key": doc.key, "node": doc.node, "op": op }))
}

fn near(got: f64, want: f64, what: &str) {
    assert!((got - want).abs() < 1e-5 * want.abs().max(1.0), "{what}: {got}, not {want}");
}

/// The part and its STEP copy.
fn both(doc: &Doc) -> [Doc; 2] {
    [Doc { key: doc.key.clone(), node: doc.node, now: doc.now.clone() }, doc.step_copy()]
}

fn top(reply: &Value) -> usize {
    faces_where(reply, |p| is(p[2], 20.0))[0]
}

fn tan(deg: f64) -> f64 {
    deg.to_radians().tan()
}

#[test]
fn a_face_turns_about_a_line_in_it() {
    let Some(doc) = Doc::open("turn") else { return };
    for part in both(&doc) {
        let face = top(&part.now);
        // About its middle as much goes as comes. About a side it is a wedge: half of 30 by 30 tan, 40 long.
        near(volume(&part.ask(&turn(face, [20.0, 15.0, 20.0], [1.0, 0.0, 0.0], 10.0))), BLOCK, "about the middle");
        for deg in [10.0, 40.0, -10.0, -30.0] {
            let reply = part.ask(&turn(face, [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], deg));
            near(volume(&reply), BLOCK + 40.0 * 450.0 * tan(deg), &format!("{deg} about a side"));
            assert_eq!(reply["faces"].as_array().unwrap().len(), 6);
            // The far side is where the angle says: positive goes out.
            let high = floats(&reply, "positions").iter().map(|p| p[2]).fold(0.0, f64::max);
            near(high, 20.0 + 30.0 * tan(deg.max(0.0)), "its height");
        }
        // The other way round is the other way.
        near(volume(&part.ask(&turn(face, [0.0, 0.0, 20.0], [-1.0, 0.0, 0.0], -10.0))), BLOCK + 40.0 * 450.0 * tan(10.0), "the axis turned round");
        // About a slanted line through the middle of the face, half goes and half comes again.
        near(volume(&part.ask(&turn(face, [20.0, 15.0, 20.0], [1.0, 1.0, 0.0], 12.0))), BLOCK, "about a slanted line");
    }
}

/// Draft does the same with a pull direction and a plane to set up, so the two have to agree.
#[test]
fn a_turned_side_is_the_drafted_one() {
    let Some(mut doc) = Doc::open("drafted") else { return };
    doc.step(rod("cut", [0.0, 0.0, 0.0], 6.0, 20.0));
    doc.step(rod("cut", [20.0, 15.0, 0.0], 4.0, 20.0));
    let side = faces_where(&doc.now, |p| is(p[0], 40.0))[0];
    let drafted = doc.ask(&json!({ "kind": "draft", "faces": [side], "angleDeg": 8.0 }));
    // About its lower side. Seen from outside, a quarter turn on from -y is up.
    let turned = doc.ask(&turn(side, [40.0, 0.0, 0.0], [0.0, 1.0, 0.0], -8.0));
    near(volume(&turned), volume(&drafted), "against Draft");
    near(volume(&turned), BLOCK - 20.0 * PI * 25.0 - 30.0 * 200.0 * tan(8.0), "and by hand");
}

/// Rounds at its sides come off and go on again.
#[test]
fn a_face_between_rounds_turns() {
    let Some(mut doc) = Doc::open("rounded") else { return };
    let op = blend("fillet", &doc, 3.0, |e| e.len() == 2 && is(e[0][0], e[1][0]) && is(e[0][1], e[1][1]));
    doc.step(op);
    let corner = |half: f64| 9.0 * (1.0 / half.tan() - (PI / 2.0 - half));
    for part in both(&doc) {
        // The top: the same upright rounds, cut off slanted. The middle of the outline stays at 15 mm.
        let area = 1200.0 - 4.0 * corner(PI / 4.0);
        let reply = part.ask(&turn(top(&part.now), [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], 10.0));
        near(volume(&reply), area * 20.0 + area * 15.0 * tan(10.0), "the top between four rounds");
        // A side about its lower line: two of the rounds lean with it, on an edge as long as the slanted side.
        let side = faces_where(&part.now, |p| is(p[0], 40.0))[0];
        let reply = part.ask(&turn(side, [40.0, 0.0, 0.0], [0.0, 1.0, 0.0], -10.0));
        let long = 20.0 / 10f64.to_radians().cos();
        let sharp = BLOCK - 30.0 * 200.0 * tan(10.0);
        near(volume(&reply), sharp - 2.0 * corner(PI / 4.0) * 20.0 - 2.0 * corner(PI / 4.0) * long, "a side between two rounds");
        assert_eq!(reply["faces"].as_array().unwrap().len(), 10);
    }
}

#[test]
fn a_face_turned_too_far_stops_where_it_can() {
    let Some(doc) = Doc::open("far") else { return };
    let face = top(&doc.now);
    // Its far side meets the floor at atan(20 / 30).
    let limit = (20.0f64 / 30.0).atan().to_degrees();
    let mut op = turn(face, [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], -50.0);
    let refused = probe(&doc, &op);
    assert_eq!(error(&refused), "This face cannot turn that far: the part would break or cross itself.");
    let nearest = refused["nearest"].as_f64().unwrap_or_else(|| panic!("no nearest: {refused}"));
    assert!(nearest > -limit && nearest < -limit + 0.1, "{nearest} of {limit}");
    op["settle"] = json!(true);
    let settled = doc.ask(&op);
    let deg = settled["op"]["deg"].as_f64().unwrap();
    assert!((deg - nearest).abs() < 1e-9 && settled["op"].get("settle").is_none(), "{}", settled["op"]);
    near(volume(&settled), BLOCK + 40.0 * 450.0 * tan(deg), "where it stopped");
    assert!((settled["settled"]["shortDeg"].as_f64().unwrap() - (50.0 + deg)).abs() < 1e-6, "{}", settled["settled"]);

    assert_eq!(error(&doc.ask(&turn(face, [0.0, 0.0, 20.0], [0.0, 0.0, 1.0], 5.0))), "The line a face turns about has to lie in the face.");
    assert_eq!(error(&doc.ask(&turn(face, [0.0, 0.0, 10.0], [1.0, 0.0, 0.0], 5.0))), "The line a face turns about has to lie in the face.");
    assert_eq!(error(&doc.ask(&turn(face, [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], 0.0))), "A face turns by an angle up to 85 degrees, and not 0.");
}

fn wall(x: f64, y: f64, r: f64) -> impl Fn(&Value) -> Vec<usize> {
    move |reply| faces_where(reply, |p| ((p[0] - x).hypot(p[1] - y) - r).abs() < 1e-2)
}

/// Moving the feature with the face `find` picks takes it from `from` to `from + by`, and nothing else changes.
fn goes(doc: &Doc, name: &str, find: &dyn Fn(&Value, V3) -> Vec<usize>, by: V3) {
    for part in both(doc) {
        let picked = find(&part.now, [0.0; 3]);
        assert!(!picked.is_empty(), "{name}: nothing to pick on {}", part.key);
        let reply = part.ask(&shift(picked[0], by));
        near(volume(&reply), part.volume(), name);
        assert_eq!(reply["faces"].as_array().unwrap().len(), part.count(), "{name} on {}: faces", part.key);
        assert_eq!(find(&reply, by).len(), picked.len(), "{name} on {}: it is there now", part.key);
        assert!(find(&reply, [0.0; 3]).is_empty(), "{name} on {}: and no longer here", part.key);
        assert_eq!(edges(&reply).len(), edges(&part.now).len(), "{name} on {}: edges", part.key);
        assert_eq!(reply["op"]["what"], name.split(':').next().unwrap(), "{name} on {}", part.key);
    }
}

#[test]
fn a_hole_goes_over_the_plate_with_its_size() {
    let Some(mut doc) = Doc::open("hole") else { return };
    doc.step(rod("cut", [14.0, 12.0, 0.0], 4.0, 20.0));
    doc.step(rod("cut", [33.0, 24.0, 0.0], 2.0, 20.0));
    goes(&doc, "hole", &|reply, by| wall(14.0 + by[0], 12.0 + by[1], 4.0)(reply), [6.5, 3.0, 0.0]);

    let Some(mut doc) = Doc::open("bore") else { return };
    doc.step(rod("cut", [15.0, 15.0, 0.0], 3.0, 20.0));
    doc.step(rod("cut", [15.0, 15.0, 14.0], 6.0, 6.0));
    let bore = wall(15.0, 15.0, 3.0)(&doc.now);
    // The narrow part stands on the floor of the wide one, so it goes over that alone; the wide one takes it along.
    let reply = doc.ask(&shift(bore[0], [2.0, 0.0, 0.0]));
    near(volume(&reply), doc.volume(), "the narrow part");
    assert!(!wall(17.0, 15.0, 3.0)(&reply).is_empty() && !wall(15.0, 15.0, 6.0)(&reply).is_empty());
    let wide = |reply: &Value, by: V3| {
        faces_where(reply, |p| ((p[0] - 15.0 - by[0]).hypot(p[1] - 15.0 - by[1]) - 6.0).abs() < 1e-2 && p[2] > 13.9)
            .into_iter()
            .filter(|face| !faces_where(reply, |p| is(p[2], 14.0)).contains(face))
            .collect()
    };
    goes(&doc, "hole: a counterbore", &wide, [8.0, -4.0, 0.0]);

    let Some(mut doc) = Doc::open("blind") else { return };
    doc.step(rod("cut", [15.0, 12.0, 8.0], 5.0, 12.0));
    goes(&doc, "hole: a blind one", &|reply, by| wall(15.0 + by[0], 12.0 + by[1], 5.0)(reply).into_iter().take(1).collect(), [9.0, 5.0, 0.0]);
}

#[test]
fn a_pocket_and_a_boss_go_with_their_rounds() {
    let Some(mut doc) = Doc::open("pocket") else { return };
    doc.step(block("cut", [5.0, 6.0, 12.0], [18.0, 14.0, 8.0]));
    let op = blend("fillet", &doc, 3.0, |e| {
        e.len() == 2 && is(e[0][0], e[1][0]) && is(e[0][1], e[1][1]) && e[0][0] > 4.0 && e[0][0] < 24.0 && e[0][1] > 5.0 && e[0][1] < 21.0
    });
    doc.step(op);
    goes(&doc, "pocket", &|reply, by| faces_where(reply, |p| is(p[0], 5.0 + by[0])), [12.0, 4.0, 0.0]);

    let Some(mut doc) = Doc::open("boss") else { return };
    doc.step(rod("fuse", [12.0, 12.0, 20.0], 6.0, 10.0));
    doc.step(rod("cut", [12.0, 12.0, 0.0], 2.5, 30.0));
    let op = blend("fillet", &doc, 1.5, |e| e.iter().all(|p| is(p[2], 20.0) && is((p[0] - 12.0).hypot(p[1] - 12.0), 6.0)));
    doc.step(op);
    // Its hole goes along; the hole alone does not take the boss.
    let outside = |reply: &Value, by: V3| faces_where(reply, |p| ((p[0] - 12.0 - by[0]).hypot(p[1] - 12.0 - by[1]) - 6.0).abs() < 1e-2);
    goes(&doc, "boss", &outside, [14.0, 5.0, 0.0]);
    let read = call(json!({ "call": "faceFeature", "key": doc.key, "node": doc.node, "face": outside(&doc.now, [0.0; 3])[0] }));
    assert_eq!((read["what"].as_str(), read["faces"].as_array().map(Vec::len)), (Some("boss"), Some(4)), "{read}");
    assert_eq!(read["along"], json!([[1, 0, 0], [0, 1, 0]]), "{read}");
}

/// On a slope the numbers are along the level way and up it, and the hole stays square to where it was drilled.
#[test]
fn a_hole_goes_up_a_slope() {
    let Some(mut doc) = Doc::open("slope") else { return };
    doc.step(turn(top(&doc.now), [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], 20.0));
    doc.step(rod("cut", [14.0, 10.0, 0.0], 4.0, 60.0));
    let face = wall(14.0, 10.0, 4.0)(&doc.now)[0];
    let read = call(json!({ "call": "faceFeature", "key": doc.key, "node": doc.node, "face": face }));
    // Through a slope and the level floor it goes only where both let it: level.
    assert_eq!(read["along"].as_array().map(Vec::len), Some(1), "{read}");
    assert!(is(read["along"][0][0].as_f64().unwrap().abs(), 1.0), "{read}");

    let Some(mut doc) = Doc::open("blind-slope") else { return };
    doc.step(turn(top(&doc.now), [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], 20.0));
    doc.step(rod("cut", [14.0, 10.0, 12.0], 4.0, 40.0));
    let face = wall(14.0, 10.0, 4.0)(&doc.now)[0];
    let read = call(json!({ "call": "faceFeature", "key": doc.key, "node": doc.node, "face": face }));
    let (level, up) = (&read["along"][0], &read["along"][1]);
    assert!(is(level[0].as_f64().unwrap(), 1.0) && is(up[1].as_f64().unwrap(), 20f64.to_radians().cos()) && is(up[2].as_f64().unwrap(), 20f64.to_radians().sin()), "{read}");
    let by = [3.0, 6.0 * 20f64.to_radians().cos(), 6.0 * 20f64.to_radians().sin()];
    let reply = doc.ask(&shift(face, by));
    near(volume(&reply), doc.volume(), "up the slope");
    assert!(!wall(17.0, 10.0 + by[1], 4.0)(&reply).is_empty(), "it is there");
}

/// What stands on a round face goes along its axis only, wherever that face has its seam.
#[test]
fn a_cross_hole_goes_along_the_rod() {
    let Some(mut doc) = Doc::open("rod") else { return };
    // A rod of 10 along x, out of the block's side. A tool turns about its middle.
    doc.step(json!({ "kind": "boolean", "op": "fuse", "primitive": "cylinder", "origin": [59.0, 15.0, -11.0], "turn": [0.0, 90.0, 0.0], "radius": 5.0, "height": 42.0, "merge": true }));
    // Down through it, and across.
    let down = |reply: &Value, by: V3| faces_where(reply, |p| p[0] > 45.0 && ((p[0] - 55.0 - by[0]).hypot(p[1] - 15.0) - 1.5).abs() < 1e-2);
    let across = |reply: &Value, by: V3| faces_where(reply, |p| p[0] > 45.0 && ((p[0] - 55.0 - by[0]).hypot(p[2] - 10.0) - 1.5).abs() < 1e-2);
    for (turn, origin, at) in [
        ([0.0, 0.0, 0.0], [55.0, 15.0, 0.0], &down as &dyn Fn(&Value, V3) -> Vec<usize>),
        ([90.0, 0.0, 0.0], [55.0, 15.0, 0.0], &across),
    ] {
        let made = doc.ask(&json!({ "kind": "boolean", "op": "cut", "primitive": "cylinder", "origin": origin, "turn": turn, "radius": 1.5, "height": 20.0, "merge": true }));
        let part = Doc { key: doc.key.clone(), node: made["id"].as_u64().unwrap() as u32, now: made };
        goes(&part, "hole", at, [12.0, 0.0, 0.0]);
        let face = at(&part.now, [0.0; 3])[0];
        let read = call(json!({ "call": "faceFeature", "key": part.key, "node": part.node, "face": face }));
        assert_eq!(read["along"].as_array().unwrap().len(), 1, "{read}");
        assert_eq!(error(&part.ask(&shift(face, [0.0, 3.0, 0.0]))), "A hole moves along the face it stands on: the offset needs a part along that.");
        // Gone, the rod is whole again.
        near(volume(&part.ask(&json!({ "kind": "deleteFaces", "faces": [face] }))), doc.volume(), "the rod without it");
    }
}

#[test]
fn it_stops_before_the_side() {
    let Some(mut doc) = Doc::open("stop") else { return };
    doc.step(rod("cut", [14.0, 12.0, 0.0], 4.0, 20.0));
    let face = wall(14.0, 12.0, 4.0)(&doc.now)[0];
    let refused = probe(&doc, &shift(face, [40.0, 0.0, 0.0]));
    assert_eq!(error(&refused), "This hole cannot go there: it would run out of the face it stands on, or into something.");
    let nearest = refused["nearest"][0].as_f64().unwrap();
    assert!(nearest > 21.9 && nearest < 22.0, "{refused}");
    let mut op = shift(face, [40.0, 0.0, 0.0]);
    op["settle"] = json!(true);
    let settled = doc.ask(&op);
    near(volume(&settled), doc.volume(), "at the side");
    assert!((settled["op"]["offset"][0].as_f64().unwrap() - nearest).abs() < 0.06, "{}", settled["op"]);
    assert!((settled["settled"]["shortMm"].as_f64().unwrap() - (40.0 - nearest)).abs() < 0.06, "{}", settled["settled"]);

    // A slot is open at both ends, and a side of the block is no feature at all.
    doc.step(block("cut", [25.0, -1.0, 12.0], [6.0, 32.0, 9.0]));
    let why = "This face is not part of a hole, a pocket or a boss that stands clear of the part's sides.";
    for face in [faces_where(&doc.now, |p| is(p[2], 12.0))[0], faces_where(&doc.now, |p| is(p[0], 0.0))[0]] {
        assert_eq!(error(&doc.ask(&shift(face, [1.0, 0.0, 0.0]))), why);
        assert_eq!(error(&call(json!({ "call": "faceFeature", "key": doc.key, "node": doc.node, "face": face }))), why);
    }
}

#[test]
fn both_rebuild_from_the_saved_steps() {
    let Some(mut doc) = Doc::open("kept") else { return };
    let mut nodes = Vec::new();
    let mut save = |doc: &Doc| nodes.push(json!({ "id": doc.node, "parent": doc.node - 1, "op": doc.now["op"], "fingerprint": doc.now["fingerprint"] }));
    doc.step(rod("cut", [14.0, 12.0, 0.0], 4.0, 20.0));
    save(&doc);
    let op = shift(wall(14.0, 12.0, 4.0)(&doc.now)[0], [8.0, 2.0, 0.0]);
    doc.step(op.clone());
    save(&doc);
    // A retry is the same step.
    let retry = call(json!({ "call": "apply", "key": doc.key, "parent": 1, "node": 2, "op": op }));
    near(volume(&retry), doc.volume(), "a retry");
    let op = turn(top(&doc.now), [0.0, 0.0, 20.0], [1.0, 0.0, 0.0], 7.5);
    doc.step(op);
    save(&doc);
    let again = call(json!({ "call": "open", "key": "kept-again", "box": [40.0, 30.0, 20.0], "current": 3, "nodes": nodes }));
    assert!(again.get("error").is_none() && again["broken"].is_null(), "{again}");
    near(volume(&again), doc.volume(), "rebuilt");
}

/// A plate with sixty holes: one goes without a long wait.
#[test]
fn a_hole_of_a_heavy_plate() {
    let Some(mut doc) = Doc::open("many") else { return };
    for i in 0..60 {
        doc.step(rod("cut", [2.0 + 4.0 * f64::from(i % 10), 2.5 + 5.0 * f64::from(i / 10), 0.0], 1.0, 20.0));
    }
    let face = wall(18.0, 12.5, 1.0)(&doc.now)[0];
    let start = std::time::Instant::now();
    let moved = doc.ask(&shift(face, [1.0, 1.0, 0.0]));
    println!("one of 60 holes moved in {:.2?}", start.elapsed());
    near(volume(&moved), BLOCK - 60.0 * PI * 20.0, "sixty holes");
    let start = std::time::Instant::now();
    let turned = doc.ask(&turn(top(&doc.now), [20.0, 15.0, 20.0], [1.0, 0.0, 0.0], 5.0));
    println!("their top turned in {:.2?}", start.elapsed());
    near(volume(&turned), BLOCK - 60.0 * PI * 20.0, "a turned top");
}
