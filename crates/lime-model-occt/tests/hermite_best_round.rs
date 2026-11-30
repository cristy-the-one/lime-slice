//! A Hermite fill keeps the best round it reached when a later round fails.
//!
//! `lime_model_occt_test_fail_hermite_from_round` is a debug-build hook: every chase round from the given one on counts
//! as failed, as if an edge had missed its continuity. A round cap is a Hermite fill (`round_cap` calls
//! `fill_hermite_patch`). On the pipe below its first rounds miss G1 on their own (8.0.2: 47°, 25°, 9.0°, 0.33°), round 4
//! is G1 at 0.044°, and the chase goes on toward 0.01° and keeps round 6 at 0.0027°. Failing every round from 5 on
//! leaves round 4 as the best G1 round. Before this fix the fill dropped it and refused the cap: "The
//! fill cannot reach the continuity you asked for." `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure. Debug builds
//! only: the hook is not in a release.

#![cfg(lime_occt_test_hooks)]

use serde_json::{json, Value};
use std::os::raw::c_int;

extern "C" {
    fn lime_model_occt_test_fail_hermite_from_round(round: c_int);
}

/// Fails every round from `round` on, on this thread, until dropped.
struct FailFrom;

impl FailFrom {
    fn round(round: i64) -> Self {
        unsafe { lime_model_occt_test_fail_hermite_from_round(round as c_int) }
        Self
    }
}

impl Drop for FailFrom {
    fn drop(&mut self) {
        unsafe { lime_model_occt_test_fail_hermite_from_round(-1) }
    }
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn has_occt() -> bool {
    let caps = call(json!({ "call": "capabilities" }));
    if caps["stepMeshing"].as_bool() == Some(true) {
        return true;
    }
    assert!(
        std::env::var_os("LIME_REQUIRE_OCCT").is_none(),
        "Open CASCADE is required but not linked: {caps}"
    );
    false
}

/// A quadrilateral, one corner pulled in (not a square, so the cap's seams are not all alike), along 40 mm of the z
/// axis, with a round cap at the start only: one Hermite fill, so the last fill's report is that cap's. The walls are
/// planes, so both Open CASCADE versions give the same pipe to the cap.
fn capped() -> Value {
    json!({
        "kind": "sweep",
        "op": "fuse",
        "sections": [{
            "origin": [0.0, 0.0, 0.0],
            "turn": [0.0, 0.0, 0.0],
            "profile": [[-3.0, -3.0], [3.0, -2.0], [3.0, 3.0], [-3.0, 3.0]]
        }],
        "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [{ "kind": "line", "to": [0.0, 0.0, 40.0] }] },
        "capStart": "round"
    })
}

fn build(key: &str) -> (Value, Value) {
    let reply = call(json!({ "call": "open", "key": key, "feature": capped() }));
    let fill = call(json!({ "call": "testLastFill" }));
    if reply.get("error").is_none() {
        let closed = call(json!({ "call": "close", "key": key }));
        assert!(closed.get("error").is_none(), "{closed}");
    }
    (reply, fill)
}

fn worst_angle(fill: &Value) -> f64 {
    fill["edges"]
        .as_array()
        .unwrap_or_else(|| panic!("edges in {fill}"))
        .iter()
        .map(|edge| edge["angleDeg"].as_f64().unwrap_or(f64::INFINITY))
        .fold(0.0, f64::max)
}

#[test]
fn a_failed_later_round_keeps_the_best_round_before_it() {
    if !has_occt() {
        return;
    }
    // Left alone, the cap keeps a round after its first G1 round.
    let (free, free_fill) = build("hermite-best-free");
    assert!(free.get("error").is_none(), "the round cap builds: {free}");
    let free_volume = free["volumeMm3"].as_f64().expect("volume");
    let free_round = free_fill["refinements"].as_i64().expect("refinements");
    println!(
        "HERMITE free: kept round {free_round}, {:.6}°, {free_volume:.6} mm³",
        worst_angle(&free_fill)
    );

    // Fail every round from `from` on, from 1 up to the round the free fill kept. Once `from` is past the first G1 round,
    // the fill must keep its best round before `from`. The kernel's own numbering decides which `from` that is, so the
    // loop finds it rather than naming it.
    let mut kept = None;
    for from in 1..=free_round {
        let (forced, forced_fill) = {
            let _hook = FailFrom::round(from);
            build(&format!("hermite-best-from-{from}"))
        };
        println!(
            "HERMITE fail from round {from}: {}, kept round {}, refused {}",
            forced
                .get("error")
                .map_or_else(|| format!("{} mm³", forced["volumeMm3"]), |e| e.to_string()),
            forced_fill["refinements"],
            forced_fill["refused"]
        );
        if forced.get("error").is_none() {
            kept = Some((from, forced, forced_fill));
            break;
        }
    }
    let Some((from, forced, forced_fill)) = kept else {
        panic!(
            "every later round failing must leave the best G1 round before it, but each forced build up to round \
             {free_round} was refused"
        );
    };
    assert_eq!(forced_fill["refused"], json!(false), "{forced_fill}");
    assert_eq!(
        forced_fill["refinements"],
        json!(from - 1),
        "the fill keeps the last round before {from}: {forced_fill}"
    );
    let angle = worst_angle(&forced_fill);
    assert!(
        angle < 0.1,
        "the kept round is G1, inside 0.1°: {angle}° in {forced_fill}"
    );
    assert!(
        angle >= worst_angle(&free_fill),
        "the chase only improves on the kept round: {angle}° against {}°",
        worst_angle(&free_fill)
    );
    // The two rounds are the same cap with fewer knots: on 8.0.2 and 7.9.2, 1374.122969 mm³ against 1371.526462
    // (0.19 %). Half a percent holds that and still tells a cap from none (the pipe alone is 33 x 40 = 1320 mm³).
    let forced_volume = forced["volumeMm3"].as_f64().expect("volume");
    assert!(
        (forced_volume - free_volume).abs() <= 5e-3 * free_volume,
        "the earlier round's cap {forced_volume} mm³ against the chased cap {free_volume} mm³"
    );
}
