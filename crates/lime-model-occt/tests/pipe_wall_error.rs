//! A capped pipe's wall is approximated at degree 3 with 12 spans, then 24, 48, 96 and 192, and the first wall whose
//! ErrorOnSurface is within 1e-4 mm of the sweep is kept; after those, Open CASCADE's own limits (cpp/kernel.cpp,
//! `pipe_solid_from_wires`). If none is, the step is refused with the closest error, and a deadline during the tiers
//! refuses it too. Without SetForceApproxC1, ErrorOnSurface is the approximation's own estimate of its error, not the
//! 1e-4 a degree-14 rebuild used to write over it.
//!
//! Point caps make the volume exact: a point cap is a pyramid on the end face, 0.97 times the end's reach high, so two
//! of them on a 4 mm square, square to the spine, add 2 x 16 x 0.97 x 2 sqrt(2) / 3 = 29.264793 mm³ to the swept wall.
//! The bare pipe (no caps) is built with Open CASCADE's defaults, within its own 1e-4 mm of the sweep. A 4 mm square has
//! as many millimetres of perimeter as square millimetres of area, so a wall within 1e-4 mm moves the volume by at most
//! 1e-4 of it; two such walls (the bare one and the capped one) give the tolerance 2e-4 of the volume used below.
//! `lime_model_occt_test_last_pipe_wall` is a debug-build hook: the kept wall's ErrorOnSurface, its span limit (0 for
//! Open CASCADE's own), its degrees, its largest crease, and how many builds it took. `LIME_REQUIRE_OCCT=1` makes a
//! missing kernel a failure.

#![cfg(lime_occt_test_hooks)]

use serde_json::{json, Value};
use std::f64::consts::PI;

extern "C" {
    fn lime_model_occt_test_last_pipe_wall(out: *mut f64);
}

struct Wall {
    error: f64,
    spans: f64,
    u_degree: f64,
    v_degree: f64,
    builds: f64,
}

fn last_wall() -> Wall {
    let mut out = [0.0f64; 6];
    unsafe { lime_model_occt_test_last_pipe_wall(out.as_mut_ptr()) };
    Wall {
        error: out[0],
        spans: out[1],
        u_degree: out[2],
        v_degree: out[3],
        builds: out[5],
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

/// The kept wall was measured (the hook fired), is within 1e-4 mm of the sweep, and is degree 5 or under: the bound
/// mcp/pipe-caps-occt.test.ts asks of the curved round-cap wall.
fn assert_wall_kept(name: &str, wall: &Wall) {
    assert!(
        wall.error >= 0.0 && wall.u_degree >= 1.0 && wall.builds >= 1.0,
        "{name}: the wall hook did not fire"
    );
    assert!(
        wall.error <= 1e-4,
        "{name}: the kept wall is {} mm off the sweep",
        wall.error
    );
    assert!(
        wall.u_degree <= 5.0 && wall.v_degree <= 5.0,
        "{name}: wall degree {}/{}",
        wall.u_degree,
        wall.v_degree
    );
}

fn capped(mut feature: Value, caps: Option<&str>, cap_length: Option<f64>) -> Value {
    if let Some(cap) = caps {
        feature["capStart"] = json!(cap);
        feature["capEnd"] = json!(cap);
    }
    if let Some(length) = cap_length {
        feature["capLength"] = json!(length);
    }
    feature
}

fn twist(degrees: f64, caps: Option<&str>) -> Value {
    capped(
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [0.0, 0.0, 0.0],
                "turn": [0.0, 0.0, 0.0],
                "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
            }],
            "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [{ "kind": "line", "to": [0.0, 0.0, 40.0] }] },
            "twistDeg": degrees
        }),
        caps,
        None,
    )
}

/// A helix of `turns` turns, `radius` and `pitch`, through 24 or 16 points a turn, with the 4 mm square standing square
/// to the helix at its start. The points are rounded to a micrometre so the request is the same bytes everywhere.
fn helix(turns: f64, radius: f64, pitch: f64, per_turn: usize, caps: Option<&str>) -> Value {
    let micron = |v: f64| (v * 1e6).round() / 1e6;
    let n = (turns * per_turn as f64).round() as usize;
    let through: Vec<[f64; 3]> = (0..=n)
        .map(|i| {
            let t = i as f64 / per_turn as f64;
            let a = 2.0 * PI * t;
            [
                micron(radius * a.cos()),
                micron(radius * a.sin()),
                micron(pitch * t),
            ]
        })
        .collect();
    let tilt = -(2.0 * PI * radius).atan2(pitch).to_degrees();
    capped(
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [radius, 0.0, 0.0],
                "turn": [micron(tilt), 0.0, 0.0],
                "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
            }],
            "spine": { "kind": "spline", "through": through }
        }),
        caps,
        None,
    )
}

/// A full turn of twist on a 4 mm square along 40 mm, point caps. The 12-span wall strays 0.66 mm from the sweep (its
/// ErrorOnSurface), and before part C the solid measured 607.497 mm³: less than the 640 mm³ of the bare twisted pipe.
/// A wall with more spans is kept: 640 + 29.264793 = 669.264793 mm³ (Cavalieri: every cut across the spine is the
/// square). The tolerance, 1e-5 of the volume, is 20 times the bare pipe's own miss on 8.0.2 (640.000307 mm³, 5e-7), and
/// the old result, 9 % short, is far outside it.
#[test]
fn a_wall_far_from_the_sweep_is_built_again_with_more_spans() {
    if !has_occt() {
        return;
    }
    let (bare, _) = volume_of("wall-twist-bare", twist(360.0, None));
    let (point, wall) = volume_of("wall-twist-point", twist(360.0, Some("point")));
    let want = 640.0 + two_point_caps();
    println!(
        "WALL twist 360 bare {bare:.6} mm³; point caps {point:.6} mm³, want {want:.6}; error {} mm, spans {}, builds {}, \
         degree {}/{}",
        wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
    );
    assert_wall_kept("twist 360", &wall);
    assert!(
        wall.spans != 12.0,
        "the 12-span wall of a full twist strays 0.66 mm and is not kept"
    );
    assert!(
        (point - want).abs() <= 1e-5 * want,
        "a full twist with point caps: {point} mm³, want {want:.6} (the bare pipe is {bare} mm³)"
    );
    // The round caps on the same wall build too, and add to the pipe (before part C: 607.570 mm³, less than bare).
    let (round, round_wall) = volume_of("wall-twist-round", twist(360.0, Some("round")));
    println!(
        "WALL twist 360 round caps {round:.6} mm³, spans {}",
        round_wall.spans
    );
    assert_wall_kept("twist 360 round", &round_wall);
    assert!(
        round > bare,
        "round caps add to the bare pipe: {round} mm³ against {bare} mm³"
    );
}

/// Four full turns of twist, point caps. Before the span tiers the 12-span build of this wall did not build at all and
/// the step was refused ("Open CASCADE could not sweep this profile along the path"); it is now kept within 1e-4 mm and
/// measures 669.265242 mm³ on 8.0.2 and 669.264609 on 7.9.2 against 669.264793. Tolerance as for the full twist.
#[test]
fn four_turns_of_twist_build_with_point_caps() {
    if !has_occt() {
        return;
    }
    let (point, wall) = volume_of("wall-twist-1440-point", twist(1440.0, Some("point")));
    let want = 640.0 + two_point_caps();
    println!(
        "WALL twist 1440 point caps {point:.6} mm³, want {want:.6}; error {} mm, spans {}, builds {}, degree {}/{}",
        wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
    );
    // None of the five span limits fits four turns; Open CASCADE's own limits do, at degree 1 by 7 (above the bound the
    // curved round-cap pipe is held to, which this pipe is not).
    assert!(
        wall.error >= 0.0 && wall.u_degree >= 1.0 && wall.builds >= 1.0,
        "twist 1440: the wall hook did not fire"
    );
    assert!(
        wall.error <= 1e-4,
        "twist 1440: the kept wall is {} mm off the sweep",
        wall.error
    );
    assert!(
        (point - want).abs() <= 1e-5 * want,
        "four turns of twist with point caps: {point} mm³, want {want:.6}"
    );
}

/// A 45 degree twist of the same square, point caps. Its 12-span wall is within 1e-4 mm of the sweep (6.9e-7 mm on
/// 8.0.2) and is kept from the first build, degree 1 by 3. Expected volume as above: 669.264793 mm³ (measured
/// 669.264627).
#[test]
fn a_wall_inside_the_limit_is_kept_from_the_first_build() {
    if !has_occt() {
        return;
    }
    let (bare, _) = volume_of("wall-gentle-bare", twist(45.0, None));
    let (point, wall) = volume_of("wall-gentle-point", twist(45.0, Some("point")));
    let want = 640.0 + two_point_caps();
    println!(
        "WALL twist 45 bare {bare:.6} mm³; point caps {point:.6} mm³, want {want:.6}; error {} mm, spans {}, builds {}, \
         degree {}/{}",
        wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
    );
    assert_wall_kept("twist 45", &wall);
    assert!(
        wall.spans == 12.0 && wall.builds == 1.0,
        "the first wall is kept"
    );
    assert!(
        (point - want).abs() <= 1e-5 * want,
        "a 45 degree twist with point caps: {point} mm³, want {want:.6} (the bare pipe is {bare} mm³)"
    );
}

/// Helices with point caps: the bare helix plus the two pyramids, within 2e-4 of the volume (the module comment says
/// why). Before this, every capped helix went through Open CASCADE's degree-14 rebuild of a 12-span first wall, which
/// ErrorOnSurface reported as exactly 1e-4:
/// - one turn, radius 15, pitch 40, 24 points a turn: 1639.840586 mm³ against 1667.419754 (1.7 % short; 7.9.2 the same);
/// - two turns, radius 8, pitch 6, 16 points a turn: 1324.832930 mm³ against 1648.837557 (20 % short).
///
/// Now 1667.400516 and 1648.832783 mm³ on 8.0.2, with walls of 48 and 96 spans, 3.4e-7 and 3.8e-7 mm off.
#[test]
fn a_capped_helix_keeps_its_volume() {
    if !has_occt() {
        return;
    }
    for (name, turns, radius, pitch, per_turn) in [
        ("helix one turn", 1.0, 15.0, 40.0, 24),
        ("helix two tight turns", 2.0, 8.0, 6.0, 16),
    ] {
        let key = name.replace(' ', "-");
        let (bare, _) = volume_of(
            &format!("{key}-bare"),
            helix(turns, radius, pitch, per_turn, None),
        );
        let (point, wall) = volume_of(
            &format!("{key}-point"),
            helix(turns, radius, pitch, per_turn, Some("point")),
        );
        let want = bare + two_point_caps();
        println!(
            "WALL {name} bare {bare:.6} mm³; point caps {point:.6} mm³, want {want:.6}; error {} mm, spans {}, builds {}, \
             degree {}/{}",
            wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
        );
        assert_wall_kept(name, &wall);
        assert!(
            (point - want).abs() <= 2e-4 * want,
            "{name} with point caps: {point} mm³, want {want:.6} (the bare helix {bare} mm³ and two pyramids)"
        );
    }
}

/// The curved round-cap pipe of mcp/pipe-caps-occt.test.ts and tests/sweep_volume.rs, with point caps. Its section is
/// the one `bendingPathSweep` writes, square to the chord to the second point, not to the spline's own start
/// tangent, so each pyramid stands at an angle theta to its end face and adds 16 x length x cos(theta) / 3. Two cap
/// lengths separate the two parts of the volume: V(l) = wall + 2 x 16 x cos(theta) x l / 3. The wall is the same in
/// both builds, so 2 V(1) - V(2) is the capped build's wall alone, and it must match the bare pipe within 2e-4 of the
/// volume. Before this the capped wall was the 12-span one, rebuilt at degree 14 unmeasured: 2 V(1) - V(2) came out
/// about 5 mm³ under the bare pipe (with the default cap, 986.878427 mm³ where an accurate wall gives 991.569642).
#[test]
fn the_curved_round_cap_pipe_keeps_its_wall() {
    if !has_occt() {
        return;
    }
    let curved = |caps: Option<&str>, cap_length: Option<f64>| {
        capped(
            json!({
                "kind": "sweep",
                "op": "fuse",
                "sections": [{
                    "origin": [0.0, 0.0, 0.0],
                    "turn": [90.0, 0.0, 93.814075],
                    "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
                }],
                "spine": {
                    "kind": "spline",
                    "through": [[0.0, 0.0, 0.0], [15.0, 1.0, 0.0], [30.0, 4.0, 1.0], [45.0, 6.0, 1.0], [60.0, 4.0, 0.0]]
                },
                "mode": { "kind": "correctedFrenet" }
            }),
            caps,
            cap_length,
        )
    };
    let (bare, _) = volume_of("wall-curved-bare", curved(None, None));
    let (one, wall_one) = volume_of("wall-curved-point-1", curved(Some("point"), Some(1.0)));
    let (two, wall_two) = volume_of("wall-curved-point-2", curved(Some("point"), Some(2.0)));
    let (round, wall_round) = volume_of("wall-curved-round", curved(Some("round"), None));
    let wall_alone = 2.0 * one - two;
    let cos_theta = (two - one) * 3.0 / (2.0 * SQUARE_AREA);
    println!(
        "WALL curved bare {bare:.6} mm³; point caps 1 mm {one:.6}, 2 mm {two:.6}: wall {wall_alone:.6}, cos theta \
         {cos_theta:.6}; round caps {round:.6} mm³; error {} mm, spans {}, builds {}, degree {}/{}",
        wall_one.error, wall_one.spans, wall_one.builds, wall_one.u_degree, wall_one.v_degree
    );
    assert_wall_kept("curved, point caps 1 mm", &wall_one);
    assert_wall_kept("curved, point caps 2 mm", &wall_two);
    assert_wall_kept("curved, round caps", &wall_round);
    assert!(
        (wall_alone - bare).abs() <= 2e-4 * bare,
        "the curved pipe's capped wall: {wall_alone} mm³, want the bare pipe's {bare} mm³"
    );
    assert!(
        cos_theta > 0.95 && cos_theta <= 1.0,
        "the pyramids stand on their end faces: cos theta {cos_theta}"
    );
}

/// A helix of twelve turns, 24 points a turn, with point caps. BRepFill_Sweep raises any span limit below the spine's
/// 288 pieces to 288 (one span a piece), and that wall is 0.0325 mm off the sweep. Main e18d00c2 kept such a wall,
/// rebuilt at degree 14, and measured 11620.32 mm³; the tiers at two spans a piece (576) fit within 9e-7 mm:
/// 18270.27 mm³ against the bare helix plus two pyramids. Before the spine-relative tiers this pipe was refused.
#[test]
fn a_long_helix_takes_more_spans_than_its_spine_has_pieces() {
    if !has_occt() {
        return;
    }
    let (bare, _) = volume_of("wall-helix-12-bare", helix(12.0, 15.0, 12.0, 24, None));
    let (point, wall) = volume_of(
        "wall-helix-12-point",
        helix(12.0, 15.0, 12.0, 24, Some("point")),
    );
    let want = bare + two_point_caps();
    println!(
        "WALL helix 12 turns bare {bare:.6} mm³; point caps {point:.6} mm³, want {want:.6}; error {} mm, spans {}, builds {}, degree {}/{}",
        wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
    );
    assert_wall_kept("helix 12 turns", &wall);
    assert!(
        wall.spans > 288.0,
        "the kept wall has more spans than the spine has pieces: {}",
        wall.spans
    );
    assert!(
        (point - want).abs() <= 2e-4 * want,
        "a twelve-turn helix with point caps: {point} mm³, want {want:.6}"
    );
}

/// A spline through 250 points (x = 8 sin(z / 15), y = 6 sin(z / 11), z = 0 to 249 mm), section in the plane z = 0, so it
/// stands 37 degrees off the spine at the start; point caps. Every span limit up to 192 fails to build on these 249
/// pieces; 498 fits within 1e-6 mm. The section is tilted, so the pyramids are not exact: as for the curved pipe, two cap
/// lengths separate the wall (2 V(1) - V(2)), which must match the bare pipe within 2e-4 of its volume. Main e18d00c2
/// built it at degree 14, unmeasured (3776.01 mm³ with the default caps, against 3623.30 here).
#[test]
fn a_spline_through_250_points_keeps_its_wall() {
    if !has_occt() {
        return;
    }
    let pipe = spline_250_pipe;
    let (bare, _) = volume_of("wall-spline250-bare", pipe(None, None));
    let (one, wall) = volume_of("wall-spline250-point-1", pipe(Some("point"), Some(1.0)));
    let (two, _) = volume_of("wall-spline250-point-2", pipe(Some("point"), Some(2.0)));
    let wall_alone = 2.0 * one - two;
    println!(
        "WALL spline 250 bare {bare:.6} mm³; point caps 1 mm {one:.6}, 2 mm {two:.6}: wall {wall_alone:.6}; error {} mm, spans {}, builds {}, degree {}/{}",
        wall.error, wall.spans, wall.builds, wall.u_degree, wall.v_degree
    );
    assert_wall_kept("spline 250", &wall);
    assert!(
        (wall_alone - bare).abs() <= 2e-4 * bare,
        "the 250-point spline's capped wall: {wall_alone} mm³, want the bare pipe's {bare} mm³"
    );
}

/// The 4 mm square swept along the spline through 250 points of `a_spline_through_250_points_keeps_its_wall`.
fn spline_250_pipe(caps: Option<&str>, cap_length: Option<f64>) -> Value {
    let through: Vec<[f64; 3]> = (0..250)
        .map(|i| {
            let z = i as f64;
            let micron = |v: f64| (v * 1e6).round() / 1e6;
            [micron(8.0 * (z / 15.0).sin()), micron(6.0 * (z / 11.0).sin()), z]
        })
        .collect();
    capped(
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [0.0, 0.0, 0.0],
                "turn": [0.0, 0.0, 0.0],
                "profile": [[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]
            }],
            "spine": { "kind": "spline", "through": through }
        }),
        caps,
        cap_length,
    )
}

/// The part box finds an extreme inside one knot span of a long face. The bare pipe's wall dips to z = -0.181495863 at
/// the section corner (2, -2), v = 0.0036 of 283.27, inside the first of the wall's knot spans along the spine (0 to
/// 0.01): the sweep leaves the flat start face there (on 7.9.2 and 8.0.2 alike). 7.9.2's AddOptimal found it
/// (-0.18149596); on 8.0.2 AddOptimal and a 5 x 5 grid of Newton starts over the whole face found -0.0031146. The dip is
/// on the corner edge the two wall faces share, and the edge-span pass finds it: with that pass off the face pass alone
/// reaches -0.16388 (Newton on each face stops at the face's border), and this test fails. Opened quiet, so the shape
/// carries no mesh and the box is the geometry's alone.
#[test]
fn the_box_finds_the_dip_inside_the_first_knot_span() {
    if !has_occt() {
        return;
    }
    let key = "box-spline250-bare";
    let opened = call(json!({ "call": "open", "key": key, "feature": spline_250_pipe(None, None), "quiet": true }));
    assert!(opened.get("error").is_none(), "{opened}");
    let refs = call(json!({ "call": "refs", "key": key, "node": 0 }));
    assert!(refs.get("error").is_none(), "{refs}");
    let low_z = refs["bounds"][2].as_f64().expect("bounds");
    println!("BOX spline 250 bare: low z {low_z:.9} (the wall's dip is -0.181495863)");
    assert!(low_z <= -0.181495863 + 1e-6, "the box stops at z = {low_z}, short of the wall's dip at -0.181495863");
    assert!(low_z >= -0.181495863 - 1e-4, "the box reaches z = {low_z}, below anything on the pipe");
    call(json!({ "call": "close", "key": key }));
}
