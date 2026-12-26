//! Sheets of many waves on Open CASCADE (found 2026-12-26 on a theatre of 181 parts): the volume a step answers with is the
//! exact one, from cut to cut, and a wall that would fold over itself is refused at once.
//!
//! A program of its own. The exact volume takes seconds on these, and every test of a program waits for one modeler: beside
//! the others in `nurbs_surface.rs` they held up a commit that has a cap on its time.

#![cfg(lime_occt)]

use std::sync::{Mutex, MutexGuard, PoisonError};

use lime_model_occt::tree;
use serde_json::{json, Value};

/// One test at a time, so that a clock started in one runs on its own work and not on its wait for the modeler.
fn in_turn() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

fn call(req: Value) -> Value {
    let raw = tree(&req.to_string());
    let out: Value = serde_json::from_str(&raw).expect("valid json reply");
    assert!(out.get("error").is_none(), "{req} -> {out}");
    out
}

fn call_raw(req: Value) -> Value {
    serde_json::from_str(&tree(&req.to_string())).expect("valid json reply")
}

fn feature(poles: Vec<Vec<[f64; 3]>>, extra: Value) -> Value {
    let mut body = json!({
        "kind": "nurbsSurface",
        "poles": poles,
        "degreeU": 3,
        "degreeV": 3
    });
    if let (Some(map), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            map.insert(key.clone(), value.clone());
        }
    }
    body
}

/// A sheet 147 mm long and 24 wide that goes up and down in ribs across its length, 61 poles along it.
fn ribs(height: f64, pitch: f64) -> Vec<Vec<[f64; 3]>> {
    (0..9)
        .map(|i| {
            (0..61)
                .map(|j| {
                    let x = -73.5 + 147.0 * f64::from(j) / 60.0;
                    [
                        x,
                        -12.0 + 3.0 * f64::from(i),
                        height * (2.0 * std::f64::consts::PI * x / pitch).sin(),
                    ]
                })
                .collect()
        })
        .collect()
}

fn number(reply: &Value, key: &str) -> f64 {
    reply[key]
        .as_f64()
        .unwrap_or_else(|| panic!("no {key} in {reply}"))
}

/// Found 2026-12-26 on a theatre with waves of 58 spans: the volume a step answers with was taken at 9 points across such
/// a face. One wall read 1,333 mm³ where there are 4,870; with a corner cut off it read less than nothing, and the cut was
/// refused as one that removed the solid. Guards that compare two volumes then refused good cuts elsewhere. The number a
/// step answers with is the exact one now, within half a percent, and a cut takes off what its tool meets.
#[test]
fn a_ribbed_wall_reads_its_volume_and_takes_a_cut() {
    let _turn = in_turn();
    for (at, (height, pitch, direction)) in [(1.2, 8.0, "both"), (3.0, 12.3, "normal")]
        .into_iter()
        .enumerate()
    {
        let key = format!("s6-ribs-{at}");
        call(
            json!({ "call": "open", "key": key, "chordMm": 0.1, "feature": feature(ribs(height, pitch), json!({})) }),
        );
        let wall = call(
            json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.1,
            "op": { "kind": "thicken", "thickness": 1.3, "direction": direction } }),
        );
        let exact = |node: i32| {
            number(
                &call(json!({ "call": "exactVolume", "key": key, "node": node })),
                "exactVolumeMm3",
            )
        };
        let (whole, truth) = (number(&wall, "volumeMm3"), exact(1));
        println!("ribs {height}/{pitch} {direction}: {whole} mm³, exact {truth}");
        assert!(
            (whole - truth).abs() <= 0.005 * truth,
            "ribs {height}/{pitch} {direction}: {whole} is not {truth}"
        );
        // A corner of the plan: the fixed rule went below zero here.
        let cut = call(
            json!({ "call": "apply", "key": key, "parent": 1, "node": 2, "chordMm": 0.1, "op": {
            "kind": "boolean", "op": "cut", "primitive": "box", "origin": [-61.5, -3.0, -10.0], "size": [3.0, 6.0, 20.0], "turn": [0.0, 0.0, 0.0] } }),
        );
        let (gone, meant) = (whole - number(&cut, "volumeMm3"), truth - exact(2));
        println!("  the cut takes {gone} mm³, exact {meant}");
        assert!(
            (gone - meant).abs() <= 0.05 * meant && meant > 20.0 && meant < 60.0,
            "the cut takes {gone}, not {meant}"
        );
        call(json!({ "call": "close", "key": key }));
    }
}

/// The theatre's own wave: a closed ring of 12 poles, 49 along, twisted, and capped. Read 11, 2 and 7 mm³ short in turn as
/// it was worked on, it made the guard on queued cuts refuse them ("removed more than their tools hold").
#[test]
fn a_twisted_wave_keeps_its_volume_true_from_cut_to_cut() {
    let _turn = in_turn();
    let key = "s6-wave";
    let radii = [13.7, 8.6, 6.9, 6.4, 6.9, 8.6];
    let poles: Vec<Vec<[f64; 3]>> = (0..49)
        .map(|i| {
            let x = -76.0 + 152.0 * f64::from(i) / 48.0;
            (0..12)
                .map(|j| {
                    let angle = (360.0 / 104.0 * x + 30.0 * j as f64).to_radians();
                    [x, radii[j % 6] * angle.cos(), radii[j % 6] * angle.sin()]
                })
                .collect()
        })
        .collect();
    call(
        json!({ "call": "open", "key": key, "chordMm": 0.1, "feature": feature(poles, json!({ "periodicV": true })) }),
    );
    let mut volumes = vec![number(
        &call(
            json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.1, "op": { "kind": "sew", "capPlanar": true } }),
        ),
        "volumeMm3",
    )];
    for (at, x) in [-60.0, -20.0, 20.0].into_iter().enumerate() {
        let cut = call(
            json!({ "call": "apply", "key": key, "parent": at + 1, "node": at + 2, "chordMm": 0.1, "op": {
            "kind": "boolean", "op": "cut", "primitive": "cylinder", "origin": [x, 0.0, -30.0], "size": [1.0, 1.0, 1.0], "radius": 2.0, "height": 60.0, "turn": [0.0, 0.0, 0.0] } }),
        );
        volumes.push(number(&cut, "volumeMm3"));
    }
    for (at, volume) in volumes.iter().enumerate() {
        let exact = number(
            &call(json!({ "call": "exactVolume", "key": key, "node": at + 1 })),
            "exactVolumeMm3",
        );
        println!("wave, step {}: {volume} mm³, exact {exact}", at + 1);
        assert!(
            (volume - exact).abs() <= 1e-4 * exact,
            "step {}: {volume} is not {exact}",
            at + 1
        );
    }
    call(json!({ "call": "close", "key": key }));
}

/// A sheet that bends tighter than its wall is thick folds over itself. Open CASCADE builds that without a word, takes
/// minutes over the mesh, and the result never closes for a print. It is refused at once, with the place.
#[test]
fn a_wall_thicker_than_the_bend_is_refused_with_the_place() {
    let _turn = in_turn();
    let key = "s6-fold";
    call(
        json!({ "call": "open", "key": key, "chordMm": 0.1, "feature": feature(ribs(3.0, 6.0), json!({})) }),
    );
    let started = std::time::Instant::now();
    let refused = call_raw(
        json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.1, "op": { "kind": "thicken", "thickness": 1.3 } }),
    );
    let error = refused["error"]
        .as_str()
        .unwrap_or_else(|| panic!("a folded wall was built: {refused}"));
    println!("{error} ({} ms)", started.elapsed().as_millis());
    assert!(
        error.starts_with("This sheet bends tighter than the wall is thick: at a radius of 0.")
            && error.contains("the wall stands 1.30 mm off it"),
        "{error}"
    );
    assert!(
        started.elapsed().as_secs() < 10,
        "it is refused before anything is built"
    );
    // Thin enough for the same bend, it builds, and the next step goes on from the sheet.
    let thin = call(
        json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": 0.1, "op": { "kind": "thicken", "thickness": 0.3 } }),
    );
    assert_eq!(thin["solid"], json!(true), "{thin}");
    call(json!({ "call": "close", "key": key }));
}
