//! Sweeps along an auxiliary spine, checked by value: the user's curvilinear choice on a straight spine, and a curved
//! spine whose frame comes from Open CASCADE's `GeomFill_GuideTrihedronAC::D2`.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use serde_json::{json, Value};
use std::f64::consts::PI;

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

fn open(key: &str, feature: Value) -> Value {
    let reply = call(json!({ "call": "open", "key": key, "feature": feature }));
    assert!(reply.get("error").is_none(), "{key} -> {reply}");
    reply
}

fn close(key: &str) {
    let reply = call(json!({ "call": "close", "key": key }));
    assert!(reply.get("error").is_none(), "{reply}");
}

/// The area of the solid's cut by the plane z = `z`.
fn area_at(key: &str, z: f64) -> f64 {
    let section = call(json!({
        "call": "section", "key": key, "node": 0, "origin": [0.0, 0.0, z], "normal": [0.0, 0.0, 1.0],
        "frame": [0.0, 0.0, z, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
    }));
    assert!(
        section.get("error").is_none(),
        "{key} at z = {z}: {section}"
    );
    section["areaMm2"]
        .as_f64()
        .unwrap_or_else(|| panic!("areaMm2 in {section}"))
}

const R: f64 = 10.0;
const LENGTH: f64 = 40.0;
const SIDE: f64 = 6.0;

/// The guide's angle at height z: half a turn over the 40 mm, slow at the bottom and fast at the top, so its pitch
/// changes along the length.
fn guide_angle(z: f64) -> f64 {
    PI * (z / LENGTH).powi(2)
}

/// Rounded to a micrometre, so the request is the same bytes whatever the platform's cos and sin round to (the kernel A/B
/// pairs requests by a hash of them).
fn micron(value: f64) -> f64 {
    (value * 1e6).round() / 1e6
}

fn guide_point(z: f64) -> [f64; 3] {
    let a = guide_angle(z);
    [micron(R * a.cos()), micron(R * a.sin()), z]
}

/// The guide's arc length from z = 0 to z = `to`, by Simpson's rule.
fn guide_arc(to: f64) -> f64 {
    let speed = |z: f64| (1.0 + (R * 2.0 * PI * z / (LENGTH * LENGTH)).powi(2)).sqrt();
    let n = 2000;
    let h = to / n as f64;
    let mut sum = speed(0.0) + speed(to);
    for i in 1..n {
        sum += speed(i as f64 * h) * if i % 2 == 1 { 4.0 } else { 2.0 };
    }
    sum * h / 3.0
}

/// The height where the guide has run `fraction` of its own length.
fn guide_height_at_fraction(fraction: f64) -> f64 {
    let want = fraction * guide_arc(LENGTH);
    let (mut lo, mut hi) = (0.0, LENGTH);
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if guide_arc(mid) < want {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

/// The curvilinear frame's tilt at spine height z: its normal runs from (0, 0, z) to the guide point at the same
/// fraction of the guide's length, R across and z* - z up.
fn curvilinear_tilt(z: f64) -> f64 {
    ((guide_height_at_fraction(z / LENGTH) - z) / R).atan()
}

fn straight_with_guide(curvilinear: Option<bool>) -> Value {
    let through: Vec<[f64; 3]> = (0..=40).map(|i| guide_point(i as f64)).collect();
    let mut mode = json!({
        "kind": "auxSpine",
        "spine": { "kind": "spline", "through": through }
    });
    if let Some(flag) = curvilinear {
        mode["curvilinear"] = json!(flag);
    }
    json!({
        "kind": "sweep",
        "op": "fuse",
        "sections": [{
            "origin": [0.0, 0.0, 0.0],
            "turn": [0.0, 0.0, 0.0],
            "profile": [[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]]
        }],
        "spine": { "kind": "segments", "start": [0.0, 0.0, 0.0], "segments": [{ "kind": "line", "to": [0.0, 0.0, LENGTH] }] },
        "mode": mode
    })
}

/// A user's auxiliary spine with curvilinear equivalence keeps it on a straight spine.
///
/// The spine is the z axis, 40 mm; the section a 6 mm square; the guide winds half a turn at radius 10 mm with an
/// uneven pitch (angle pi (z/40)^2). The two guide laws put a different guide point in each section's frame:
/// - planar (curvilinear false): the guide point in the section's own plane. The frame's normal is horizontal, every
///   horizontal cut is the 6 mm square turned: 36 mm² at z = 20 and 36 x 40 = 1440 mm³ (measured 36.000000 and
///   1440.000011 on 8.0.2).
/// - curvilinear (the default, and what this request asks for): the guide point at the same fraction of the guide's own
///   length. Half the spine is z = 20; half the guide's length is at z = 23.48, because the guide runs longer near the
///   top. The frame's normal points 3.48 mm up over 10 mm, so the section plane tilts by 19.18 degrees while the section
///   still moves along z. The horizontal cut is the section's shadow, 36 cos(19.18°) = 34.00 mm² (measured 34.011 on
///   8.0.2), and the solid is the integral of 36 cos(tilt) over the 40 mm (measured 1397.47 mm³ on 8.0.2).
///
/// Before this fix, 8.0.2 swapped any curvilinear guide on a straight spine for the planar law, and this request
/// measured 1440.000011 mm³ and 36.000000 mm²: the planar values.
#[test]
fn a_user_guide_on_a_straight_spine_keeps_curvilinear_equivalence() {
    if !has_occt() {
        return;
    }
    let planar = open("aux-uneven-planar", straight_with_guide(Some(false)));
    let planar_volume = planar["volumeMm3"].as_f64().expect("volume");
    let planar_area = area_at("aux-uneven-planar", 20.0);
    close("aux-uneven-planar");

    let curvilinear = open("aux-uneven-curvilinear", straight_with_guide(None));
    let curvilinear_volume = curvilinear["volumeMm3"].as_f64().expect("volume");
    let curvilinear_area = area_at("aux-uneven-curvilinear", 20.0);
    close("aux-uneven-curvilinear");

    let tilt = curvilinear_tilt(20.0);
    let predicted_area = SIDE * SIDE * tilt.cos();
    // Simpson's rule over the 40 mm, 80 panels.
    let panels = 80;
    let h = LENGTH / panels as f64;
    let mut sum = 0.0;
    for i in 0..=panels {
        let weight = if i == 0 || i == panels {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        sum += weight * SIDE * SIDE * curvilinear_tilt(i as f64 * h).cos();
    }
    let predicted_volume = sum * h / 3.0;
    println!(
        "AUX planar {planar_volume:.6} mm³, {planar_area:.6} mm²; curvilinear {curvilinear_volume:.6} mm³, {curvilinear_area:.6} mm² (tilt at z = 20 {:.3}°, predicted {predicted_area:.4} mm², {predicted_volume:.4} mm³)",
        tilt.to_degrees()
    );

    // Planar: Cavalieri, every horizontal cut is the square.
    assert!(
        (planar_volume - 1440.0).abs() <= 1e-3,
        "planar guide law: {planar_volume} mm³, want 1440"
    );
    assert!(
        (planar_area - 36.0).abs() <= 1e-3,
        "planar guide law at z = 20: {planar_area} mm², want 36"
    );
    // Curvilinear: the tilted section, as the guide's own length predicts (1397.4662 mm³, 34.0019 mm²). The cut is a
    // shadow of the section only while the frame turns slowly, so the area gets 0.02 mm²; the volume 1e-4 of itself. Both
    // are far inside the gap to the planar values (2 mm², 42.5 mm³).
    assert!(
        (curvilinear_area - predicted_area).abs() <= 0.02,
        "curvilinear guide law at z = 20: {curvilinear_area} mm², want {predicted_area:.4} (planar gives {planar_area})"
    );
    assert!(
        (curvilinear_volume - predicted_volume).abs() <= 1e-4 * predicted_volume,
        "curvilinear guide law: {curvilinear_volume} mm³, want {predicted_volume:.4} (planar gives {planar_volume})"
    );
}

/// A curved spine with a curved auxiliary spine, curvilinear and without contact: the frame comes from
/// `GeomFill_GuideTrihedronAC`, and the sweep's approximation asks it for second derivatives (D2).
///
/// Why this reaches D2: `BRepFill_PipeShell::Set(guide, curvilinear = true, BRepFill_NoContact)` builds a
/// `GeomFill_LocationGuide` over `GeomFill_GuideTrihedronAC`, without rotation. `BRepFill_Sweep` asks for C2 unless a
/// spine edge is less smooth (`CorrectApproxParameters`); an arc of a circle is CN, so C2 stays. `GeomFill_Sweep::BuildAll`
/// then runs `Approx_SweepApproximation::Perform` at C2, which calls `GeomFill_SweepFunction::D2` and evaluates order 2,
/// and that calls `GeomFill_LocationGuide::D2`, which calls `GeomFill_GuideTrihedronAC::D2`. 7.9.2's D2 answers false, so
/// it approximates at C1; 8.0.2's answers true (OCCT #1182), so the approximation trusts it.
///
/// What the patch changes here: unpatched 8.0.2 uses TN.SquareMagnitude() (always 1, TN is a unit vector) where the
/// binormal's second derivative needs DTN.SquareMagnitude(). Between two concentric arcs the binormal stays vertical, so
/// DTN is 0 and the unpatched D2 adds a whole -TN to D2BiNormal. tools/occt/install.py records what that did to the same
/// kind of sweep on a straight spine: 1421.6 mm³ instead of 1440. Run against an unpatched 8.0.2 (TKGeomAlgo relinked
/// with that one line reverted, in a scratch copy), this quarter turn measured 1696.452390 mm³ (-4.5e-6), inside the
/// tolerance below: the path is reached, but a quarter turn barely shows the wrong derivative. The three-quarter turn
/// below does, and the uneven guide of the straight-spine test above fails outright on that kernel (31.47 mm² against
/// 34.00).
///
/// By value: the spine is a quarter circle of radius 30 mm and the guide the concentric quarter circle of radius 40 mm. At
/// the same fraction of their lengths both are at the same angle, so the normal is radial and the 6 mm square stands
/// square to the spine all the way round. Pappus: 36 x (pi / 2) x 30 = 1696.460033 mm³.
#[test]
fn a_curved_guide_sweep_through_guide_trihedron_ac_d2_keeps_its_volume() {
    if !has_occt() {
        return;
    }
    let arc = |r: f64| {
        let h = r / 2f64.sqrt();
        json!({
            "kind": "segments",
            "start": [r, 0.0, 0.0],
            "segments": [{ "kind": "arc", "through": [h, h, 0.0], "to": [0.0, r, 0.0] }]
        })
    };
    let reply = open(
        "aux-arc-ac",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [30.0, 0.0, 0.0],
                "turn": [90.0, 0.0, 0.0],
                "profile": [[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]]
            }],
            "spine": arc(30.0),
            "mode": { "kind": "auxSpine", "spine": arc(40.0), "curvilinear": true, "keepContact": false }
        }),
    );
    let volume = reply["volumeMm3"].as_f64().expect("volume");
    let want = SIDE * SIDE * (PI / 2.0) * 30.0;
    let area = |z: f64| {
        let section = call(json!({
            "call": "section", "key": "aux-arc-ac", "node": 0, "origin": [0.0, 0.0, z], "normal": [0.0, 0.0, 1.0],
            "frame": [0.0, 0.0, z, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0]
        }));
        assert!(section.get("error").is_none(), "{section}");
        section["areaMm2"].as_f64().expect("areaMm2")
    };
    // The cut at mid-height is the quarter annulus 27 to 33 mm: (pi / 4) (33² - 27²) = 282.743339 mm².
    let mid = area(0.0);
    close("aux-arc-ac");
    println!("AUX-ARC {volume:.6} mm³ (Pappus {want:.6}), mid cut {mid:.6} mm²");
    assert!(
        (volume - want).abs() <= 1e-4 * want,
        "a square swept a quarter turn between concentric arcs: {volume} mm³, want {want:.6} (Pappus)"
    );
    let annulus = PI / 4.0 * (33.0f64.powi(2) - 27.0f64.powi(2));
    assert!(
        (mid - annulus).abs() <= 1e-3 * annulus,
        "mid cut {mid} mm², want {annulus:.6}"
    );
}

/// The same sweep three quarters of the way round, which shows the wrong second derivative of an unpatched 8.0.2
/// (see the quarter-turn test above for the path to `GeomFill_GuideTrihedronAC::D2`). Pappus: 36 x (3 pi / 2) x 30 =
/// 5089.380099 mm³. Measured on Windows: patched 8.0.2 5089.378182 (-3.8e-7); unpatched 8.0.2, TKGeomAlgo relinked with
/// the one line of tools/occt/install.py's patch reverted, 5089.275347 (-2.06e-5). The tolerance, 2e-6 of the volume,
/// passes the first by five times its miss and fails the second by ten.
#[test]
fn a_three_quarter_guide_sweep_tells_the_patched_d2_from_the_unpatched() {
    if !has_occt() {
        return;
    }
    // Start, middle (135 degrees) and end (270 degrees) of an arc of radius r about the z axis.
    let arc = |r: f64| {
        let middle = 135f64.to_radians();
        json!({
            "kind": "segments",
            "start": [r, 0.0, 0.0],
            "segments": [{
                "kind": "arc",
                "through": [micron(r * middle.cos()), micron(r * middle.sin()), 0.0],
                "to": [0.0, -r, 0.0]
            }]
        })
    };
    let reply = open(
        "aux-arc-ac-270",
        json!({
            "kind": "sweep",
            "op": "fuse",
            "sections": [{
                "origin": [30.0, 0.0, 0.0],
                "turn": [90.0, 0.0, 0.0],
                "profile": [[-3.0, -3.0], [3.0, -3.0], [3.0, 3.0], [-3.0, 3.0]]
            }],
            "spine": arc(30.0),
            "mode": { "kind": "auxSpine", "spine": arc(40.0), "curvilinear": true, "keepContact": false }
        }),
    );
    let volume = reply["volumeMm3"].as_f64().expect("volume");
    close("aux-arc-ac-270");
    let want = SIDE * SIDE * (1.5 * PI) * 30.0;
    println!(
        "AUX-ARC-270 {volume:.6} mm³ (Pappus {want:.6}, {:+.3e})",
        (volume - want) / want
    );
    assert!(
        (volume - want).abs() <= 2e-6 * want,
        "a square swept three quarters round between concentric arcs: {volume} mm³, want {want:.6} (Pappus)"
    );
}
