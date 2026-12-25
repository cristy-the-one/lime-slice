//! A step asked for again after the same history is handed back, not built again (docs/plan-build-wins.md, W1).

#![cfg(lime_occt)]

use lime_model_occt::{set_kept_limit, set_kept_mode, KeptMode};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

/// The store is one for the process, and these tests count what it builds: one at a time, each from an empty store.
fn alone(mode: KeptMode) -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    let held = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    set_kept_mode(mode);
    set_kept_limit(None);
    ok(json!({ "call": "forgetSteps" }));
    held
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

fn builds() -> i64 {
    let stats: Value = serde_json::from_str(&lime_model_occt::stats()).expect("stats");
    stats["builds"].as_i64().expect("builds")
}

/// A call as a recipe's run sends it.
fn recipe(mut request: Value) -> Value {
    request["reuse"] = json!(true);
    ok(request)
}

fn open(key: &str) -> Value {
    recipe(json!({ "call": "open", "key": key, "primitive": { "primitive": "box", "origin": [0, 0, 0], "size": [40, 30, 10] } }))
}

fn apply(key: &str, parent: u64, node: u64, op: Value) -> Value {
    recipe(json!({ "call": "apply", "key": key, "parent": parent, "node": node, "op": op }))
}

fn hole(x: f64) -> Value {
    json!({ "kind": "boolean", "op": "cut", "primitive": "cylinder", "origin": [x, 10, -1], "radius": 2, "height": 12 })
}

fn rounded() -> Value {
    json!({ "kind": "fillet", "edges": [{ "fromNode": 1 }], "size": 0.5 })
}

/// What a step answers, but for how it came about.
fn answer(mut reply: Value) -> Value {
    for field in ["reused", "replayed", "held"] {
        reply.as_object_mut().expect("an object").remove(field);
    }
    reply
}

fn reused(reply: &Value) -> bool {
    reply["reused"] == json!(true)
}

#[test]
fn the_same_steps_are_handed_back() {
    let _alone = alone(KeptMode::On);
    let first = [open("a"), apply("a", 0, 1, hole(10.0)), apply("a", 1, 2, rounded()), apply("a", 2, 3, hole(25.0))];
    assert!(first.iter().all(|reply| !reused(reply)));
    let before = builds();
    let again = [open("b"), apply("b", 0, 1, hole(10.0)), apply("b", 1, 2, rounded()), apply("b", 2, 3, hole(25.0))];
    assert_eq!(builds(), before, "nothing was built");
    for (first, again) in first.into_iter().zip(again) {
        assert!(reused(&again), "{again}");
        assert_eq!(answer(first), answer(again), "the same answer, its mesh and its faces' steps too");
    }
    // The solid is shared, so one part's going leaves the other whole, and it builds on as any part.
    ok(json!({ "call": "close", "key": "a" }));
    let on = apply("b", 3, 4, hole(32.0));
    assert!(!reused(&on));
    assert!(on["volumeMm3"].as_f64() < ok(json!({ "call": "goto", "key": "b", "node": 3 }))["volumeMm3"].as_f64());
}

#[test]
fn a_change_builds_from_there_on() {
    let _alone = alone(KeptMode::On);
    open("a");
    for (node, x) in [(1, 8.0), (2, 16.0), (3, 24.0), (4, 32.0)] {
        apply("a", node - 1, node, hole(x));
    }
    open("b");
    let run: Vec<Value> = [(1, 8.0), (2, 16.0), (3, 25.0), (4, 32.0)].map(|(node, x)| apply("b", node - 1, node, hole(x))).to_vec();
    assert_eq!(run.iter().map(reused).collect::<Vec<_>>(), [true, true, false, false]);
    // The last step is the same op, but on another solid.
    let fresh = {
        ok(json!({ "call": "open", "key": "c", "primitive": { "primitive": "box", "origin": [0, 0, 0], "size": [40, 30, 10] } }));
        let mut last = Value::Null;
        for (node, x) in [(1, 8.0), (2, 16.0), (3, 25.0), (4, 32.0)] {
            last = ok(json!({ "call": "apply", "key": "c", "parent": node - 1, "node": node, "op": hole(x) }));
        }
        last
    };
    assert_eq!(answer(run[3].clone()), answer(fresh), "as a part built without any reuse");
}

#[test]
fn only_a_recipe_takes_and_keeps_steps() {
    let _alone = alone(KeptMode::On);
    let by_hand = |key: &str| {
        ok(json!({ "call": "open", "key": key, "primitive": { "primitive": "box", "origin": [0, 0, 0], "size": [40, 30, 10] } }));
        ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "op": hole(10.0) }))
    };
    by_hand("a");
    assert!(!reused(&by_hand("b")));
    assert_eq!(ok(json!({ "call": "keptSteps" }))["steps"], 0);
    open("c");
    assert!(!reused(&apply("c", 0, 1, hole(10.0))), "the steps made by hand were not kept");
    assert!(!reused(&by_hand("d")), "and a step made by hand is built");
    // A recipe that goes on from a part made by hand builds, and so does the next one: what led to that part is not known.
    apply("d", 1, 2, hole(20.0));
    by_hand("e");
    assert!(!reused(&apply("e", 1, 2, hole(20.0))));
}

#[test]
fn a_probe_made_before_is_not_built_again() {
    let _alone = alone(KeptMode::On);
    let probe = |key: &str, preview: bool| recipe(json!({ "call": "probe", "key": key, "node": 0, "op": hole(10.0), "preview": preview }));
    open("a");
    let first = probe("a", true);
    let made = apply("a", 0, 1, hole(10.0));
    let before = builds();
    open("b");
    assert_eq!(probe("b", true), first);
    assert_eq!(answer(apply("b", 0, 1, hole(10.0))), answer(made.clone()));
    // The solid of a probe serves an apply that was never made, under a number of its own.
    open("c");
    probe("c", true);
    let other = apply("c", 0, 7, hole(10.0));
    assert!(!reused(&other));
    assert_eq!(other["volumeMm3"], made["volumeMm3"]);
    assert_eq!(builds(), before);
    // With a mesh or without one is another question.
    assert!(probe("b", false).get("preview").is_none());
}

#[test]
fn a_join_takes_the_same_tool_under_another_name() {
    let _alone = alone(KeptMode::On);
    let pin = |key: &str, radius: f64| {
        recipe(json!({ "call": "open", "key": key, "primitive": { "primitive": "cylinder", "origin": [20, 15, 5], "radius": radius, "height": 20 } }))
    };
    let join = |key: &str| {
        json!({ "kind": "join", "op": "fuse", "tool": { "key": key, "node": 0, "object": key, "name": key },
            "relative": { "m": [1, 0, 0, 0, 1, 0, 0, 0, 1], "t": [0, 0, 0] } })
    };
    open("a");
    pin("pin-a", 3.0);
    let first = apply("a", 0, 1, join("pin-a"));
    open("b");
    pin("pin-b", 3.0);
    let again = apply("b", 0, 1, join("pin-b"));
    assert!(reused(&again));
    assert_eq!(again["op"]["tool"]["key"], "pin-b", "the step names this run's part");
    assert_eq!((&first["volumeMm3"], &first["positions"]), (&again["volumeMm3"], &again["positions"]));
    open("c");
    pin("pin-c", 4.0);
    assert!(!reused(&apply("c", 0, 1, join("pin-c"))), "another pin");
}

#[test]
fn queued_steps_are_reused_after_they_are_unfolded() {
    let _alone = alone(KeptMode::On);
    let run = |key: &str, last: f64| {
        open(key);
        let steps = [hole(8.0), hole(20.0)];
        let group = apply(key, 0, 1, json!({ "kind": "group", "label": "2 queued cuts", "source": { "kind": "queue", "ops": 2 }, "steps": steps, "combine": "cut" }));
        recipe(json!({ "call": "unfold", "key": key, "from": 0, "last": 1, "nodes": [{ "id": 2, "op": steps[0] }, { "id": 3, "op": steps[1] }] }));
        let shown = recipe(json!({ "call": "goto", "key": key, "node": 3 }));
        (group, shown, apply(key, 3, 4, hole(last)))
    };
    let first = run("a", 32.0);
    let before = builds();
    let again = run("b", 32.0);
    assert_eq!(builds(), before);
    assert_eq!([reused(&again.0), reused(&again.2)], [true, true]);
    assert_eq!(answer(first.1), answer(again.1));
    assert_eq!(answer(first.2), answer(again.2));
    // The two cuts one by one lead to the same shape, but not by the same way: nothing is mixed up.
    open("c");
    assert!(!reused(&apply("c", 0, 2, hole(8.0))));
    apply("c", 2, 3, hole(20.0));
    assert!(!reused(&apply("c", 3, 4, hole(32.0))));
}

#[test]
fn a_step_built_again_after_its_solid_was_let_go_keeps_its_place() {
    let _alone = alone(KeptMode::On);
    open("a");
    for node in 1..=3 {
        apply("a", node - 1, node, hole(6.0 + 8.0 * node as f64));
    }
    // A seeded tree: its last solid came from a file, so nothing on it is handed back.
    let saved = ok(json!({ "call": "export", "key": "a", "node": 3, "format": "brep" }));
    let nodes: Vec<Value> = (1..=3).map(|node| json!({ "id": node, "parent": node - 1, "op": hole(6.0 + 8.0 * node as f64) })).collect();
    let data = saved["bytesBase64"].as_str().expect("the solid's bytes");
    recipe(json!({ "call": "open", "key": "b", "primitive": { "primitive": "box", "origin": [0, 0, 0], "size": [40, 30, 10] },
        "nodes": nodes, "current": 3, "seed": { "node": 3, "dataB64": data } }));
    apply("a", 3, 4, hole(35.0));
    assert!(!reused(&apply("b", 3, 4, hole(35.0))));
}

/// One more run of a recipe that makes `parts` parts of one shape each, `from` on: a plate with eight holes, one a step. How
/// many of its steps were handed back.
fn row_of_plates(from: u64, parts: u64) -> usize {
    static RUNS: AtomicU64 = AtomicU64::new(1);
    let run = RUNS.fetch_add(1, Ordering::Relaxed);
    let mut handed = 0;
    for part in from..from + parts {
        let key = format!("run-{run}-{part}");
        let size = 40.0 + part as f64;
        let call = |mut request: Value| {
            request["run"] = json!(run);
            recipe(request)
        };
        let root = call(json!({ "call": "open", "key": key, "primitive": { "primitive": "box", "origin": [0, 0, 0], "size": [size, 30, 10] } }));
        handed += usize::from(reused(&root));
        for step in 0..8_u64 {
            handed += usize::from(reused(&call(json!({ "call": "apply", "key": key, "parent": step, "node": step + 1, "op": hole(3.0 + 4.0 * step as f64) }))));
        }
        ok(json!({ "call": "close", "key": key }));
    }
    handed
}

/// A project that wants a little more than the store holds: found with 700 MB for 384, where every step had been let go just
/// before the rerun asked for it, and not one was handed back.
#[test]
fn a_project_larger_than_the_store_is_still_handed_most_of_it() {
    let _alone = alone(KeptMode::On);
    row_of_plates(0, 24);
    let all = ok(json!({ "call": "keptSteps" }));
    let (steps, bytes) = (all["steps"].as_u64().expect("steps") as usize, all["bytes"].as_u64().expect("bytes") as usize);
    ok(json!({ "call": "forgetSteps" }));
    set_kept_limit(Some(bytes * 7 / 10));
    assert_eq!(row_of_plates(0, 24), 0);
    for run in 1..4 {
        let handed = row_of_plates(0, 24);
        assert!(handed * 3 > steps, "rerun {run}: {handed} of {steps} steps handed back from a store that holds seven tenths");
    }
    let now = ok(json!({ "call": "keptSteps" }));
    assert!(now["bytes"].as_u64() <= now["limit"].as_u64(), "{now}");
    set_kept_limit(None);
}

/// What an older version of the recipe left does not stand in the way of the one worked on now.
#[test]
fn steps_no_recent_run_used_go_first() {
    let _alone = alone(KeptMode::On);
    row_of_plates(0, 24);
    let bytes = ok(json!({ "call": "keptSteps" }))["bytes"].as_u64().expect("bytes") as usize;
    set_kept_limit(Some(bytes * 13 / 10));
    row_of_plates(100, 24);
    row_of_plates(100, 24);
    assert_eq!(row_of_plates(100, 24), 24 * 9, "the whole recipe fits, so the third run of it builds nothing");
    set_kept_limit(None);
}

#[test]
fn forgetting_lets_go_of_everything() {
    let _alone = alone(KeptMode::On);
    open("a");
    apply("a", 0, 1, hole(10.0));
    let kept = ok(json!({ "call": "keptSteps" }));
    assert_eq!((&kept["steps"], &kept["built"]), (&json!(2), &json!(2)));
    assert!(kept["bytes"].as_u64().expect("bytes") > 1000);
    ok(json!({ "call": "forgetSteps" }));
    open("b");
    assert!(!reused(&apply("b", 0, 1, hole(10.0))));
    // The part itself was never touched.
    assert_eq!(ok(json!({ "call": "goto", "key": "a", "node": 1 }))["faces"].as_array().map(Vec::len), Some(7));
}

/// Every kind of step above and a few more, built again and compared: the solid's bytes, the steps its faces belong to, the
/// op as stored and the answer with its mesh.
#[test]
fn a_step_built_again_is_the_one_kept() {
    let _alone = alone(KeptMode::Verify);
    for key in ["a", "b"] {
        open(key);
        let steps = [
            hole(10.0),
            rounded(),
            json!({ "kind": "extrude", "op": "fuse", "origin": [30, 20, 10], "turn": [0, 0, 0], "profile": [[0, 0], [6, 0], [6, 5], [0, 5]], "depth": 4 }),
            json!({ "kind": "chamfer", "edges": [{ "fromNode": 3, "filter": "convex" }], "size": 0.4 }),
            json!({ "kind": "revolve", "op": "cut", "origin": [20, 15, 10], "turn": [90, 0, 0], "profile": [[0, -2], [3, 0], [0, 2]], "angleDeg": 360 }),
            json!({ "kind": "shell", "thickness": 1.2, "openFaces": [] }),
        ];
        for (at, op) in steps.into_iter().enumerate() {
            let (parent, node) = (at as u64, at as u64 + 1);
            let reply = call(json!({ "call": "apply", "key": key, "parent": parent, "node": node, "op": op, "reuse": true }));
            if let Some(why) = reply.get("error") {
                assert_eq!(node, 6, "step {node}: {why}");
                break;
            }
            assert!(!reused(&reply), "verify builds");
        }
        recipe(json!({ "call": "probe", "key": key, "node": 5, "op": hole(35.0), "preview": true }));
    }
    let kept = ok(json!({ "call": "keptSteps" }));
    assert_eq!(kept["differs"], json!([]), "{kept}");
    assert!(kept["built"].as_u64() >= Some(12));
}
