//! A capped pipe's wall is approximated with bounds (degree 3, 12 spans) so 8.0.2 does not rebuild it at degree 14.
//! Its ErrorOnSurface says how far that wall strays from the sweep. Over 1e-4 mm the wall is built again without the
//! bounds (cpp/kernel.cpp, `pipe_solid_from_wires`).
//!
//! Point caps make the volume exact: a point cap is a pyramid on the end face, 0.97 times the end's reach high, so two
//! of them on a 4 mm square add 2 x 16 x 0.97 x 2 sqrt(2) / 3 = 29.264791 mm³ to the swept wall.
//! `lime_model_occt_test_last_pipe_wall` is a debug-build hook: the bounded build's ErrorOnSurface, whether the unbounded
//! build replaced it, and the kept wall's degrees. `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

#![cfg(lime_occt_test_hooks)]

use serde_json::{json, Value};

extern "C" {
    fn lime_model_occt_test_last_pipe_wall(out: *mut f64);
}

struct Wall {
    bounded_error: f64,
    unbounded: bool,
    u_degree: f64,
    v_degree: f64,
}

fn last_wall() -> Wall {
    let mut out = [0.0f64; 4];
    unsafe { lime_model_occt_test_last_pipe_wall(out.as_mut_ptr()) };
    Wall {
        bounded_error: out[0],
        unbounded: out[1] == 1.0,
        u_degree: out[2],
        v_degree: out[3],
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

/// The solid's volume, and the wall the build kept when it was capped.
fn volume_of(key: &str, feature: Value) -> (f64, Wall) {
    let reply = call(json!({ "call": "open", "key": key, "feature": feature }));
    assert!(reply.get("error").is_none(), "{key} -> {reply}");
    let wall = last_wall();
    let closed = call(json!({ "call": "close", "key": key }));
    assert!(closed.get("error").is_none(), "{closed}");
    (reply["volumeMm3"].as_f64().expect("volume"), wall)
}

const SQUARE_AREA: f64 = 16.0;

/// Two point caps on the 4 mm square: pyramids 0.97 x 2 sqrt(2) high.
fn two_point_caps() -> f64 {
    2.0 * SQUARE_AREA * 0.97 * 2.0 * 2f64.sqrt() / 3.0
}

fn twist(degrees: f64, caps: Option<&str>) -> Value {
    let mut feature = json!({
        "kind": "sweep",
        "op": "fuse",
        "sections": [{
            "origin": [0.0, 0.0, 0.0],
            "turn": [0.0, 0.0, 0.0],
            "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
        }],
        "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [{ "kind": "line", "to": [0.0, 0.0, 40.0] }] },
        "twistDeg": degrees
    });
    if let Some(cap) = caps {
        feature["capStart"] = json!(cap);
        feature["capEnd"] = json!(cap);
    }
    feature
}

/// A full turn of twist on a 4 mm square along 40 mm, point caps. The bounded wall strays 0.66 mm from the sweep (its
/// ErrorOnSurface), and before this fix the solid measured 607.497 mm³: less than the 640 mm³ of the bare twisted pipe.
/// Built again without the bounds it is 640 + 29.264791 = 669.264791 mm³ (Cavalieri: every cut across the spine is the
/// square). The tolerance, 1e-5 of the volume, is 20 times the bare pipe's own miss on 8.0.2 (640.000307 mm³, 5e-7),
/// and the old result, 9 % short, is far outside it.
#[test]
fn a_bounded_wall_far_from_the_sweep_is_built_again_without_the_bounds() {
    if !has_occt() {
        return;
    }
    let (bare, _) = volume_of("wall-twist-bare", twist(360.0, None));
    let (capped, wall) = volume_of("wall-twist-point", twist(360.0, Some("point")));
    let want = 640.0 + two_point_caps();
    println!(
        "WALL twist 360 bare {bare:.6} mm³; point caps {capped:.6} mm³, want {want:.6}; bounded error {} mm, unbounded {}, \
         degree {}/{}",
        wall.bounded_error, wall.unbounded, wall.u_degree, wall.v_degree
    );
    assert!(
        wall.bounded_error > 1e-4,
        "the bounded wall of a full twist strays from the sweep: {} mm",
        wall.bounded_error
    );
    assert!(
        wall.unbounded,
        "a bounded wall {} mm off the sweep is built again without the bounds",
        wall.bounded_error
    );
    assert!(
        (capped - want).abs() <= 1e-5 * want,
        "a full twist with point caps: {capped} mm³, want {want:.6} (the bare pipe is {bare} mm³)"
    );
    // The round caps on the same wall build too, and add to the pipe (before this fix: 607.570 mm³, less than bare).
    let (round, round_wall) = volume_of("wall-twist-round", twist(360.0, Some("round")));
    println!(
        "WALL twist 360 round caps {round:.6} mm³, unbounded {}",
        round_wall.unbounded
    );
    assert!(
        round_wall.unbounded,
        "the round-capped twist takes the unbounded wall as well"
    );
    assert!(
        round > bare,
        "round caps add to the bare pipe: {round} mm³ against {bare} mm³"
    );
}

/// A 45 degree twist of the same square, point caps. Its bounded wall is within 1e-4 mm of the sweep (6.9e-7 mm on
/// 8.0.2) and is kept, degree 1 by 3. Expected volume as above: 640 + 29.264791 = 669.264791 mm³ (measured 669.264627).
#[test]
fn a_bounded_wall_inside_the_limit_is_kept() {
    if !has_occt() {
        return;
    }
    let (bare, _) = volume_of("wall-gentle-bare", twist(45.0, None));
    let (capped, wall) = volume_of("wall-gentle-point", twist(45.0, Some("point")));
    let want = 640.0 + two_point_caps();
    println!(
        "WALL twist 45 bare {bare:.6} mm³; point caps {capped:.6} mm³, want {want:.6}; bounded error {} mm, unbounded {}, degree {}/{}",
        wall.bounded_error, wall.unbounded, wall.u_degree, wall.v_degree
    );
    assert!(
        wall.bounded_error <= 1e-4,
        "a gentle twist's bounded wall: {} mm",
        wall.bounded_error
    );
    assert!(!wall.unbounded, "a bounded wall within 1e-4 mm is kept");
    assert!(
        wall.u_degree <= 5.0 && wall.v_degree <= 5.0,
        "degree {}/{}",
        wall.u_degree,
        wall.v_degree
    );
    assert!(
        (capped - want).abs() <= 1e-5 * want,
        "a 45 degree twist with point caps: {capped} mm³, want {want:.6} (the bare pipe is {bare} mm³)"
    );
}
