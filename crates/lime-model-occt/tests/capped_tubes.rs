//! Path sweeps with round and point ends, as the app and MCP send them (`cappedPathSweep` in `src/modeling/sweep.ts`;
//! `capped-tubes.json` holds its ops, and `src/modeling/tail-cap.test.ts` keeps the two together).
//!
//! Up to 8.11.0 such a sweep was a loft through its path's sections and four or one more, ever smaller, past each end.
//! One smooth surface through circles 40 mm and then 0.05 mm apart swings between them: a tube of radius 3 and 40 mm
//! came out as a valid solid of 1951 mm³ for 1241, and a crane's toe crossed itself 7816 times and took 32 s to fuse.
//! With three sections a span, square to their neighbours' chord, bent tubes with flat ends swung too, by up to 353 %.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use serde_json::{json, Value};
use std::f64::consts::PI;

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ops() -> Value {
    serde_json::from_str(include_str!("capped-tubes.json")).expect("capped tubes")
}

/// The solid a feature makes on its own. None without the kernel.
fn made(key: &str, feature: &Value) -> Option<Value> {
    let opened = call(json!({ "call": "open", "key": key, "feature": feature }));
    if opened["error"].as_str().is_some_and(|error| error.contains("not linked") || error.contains("not built")) {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "Open CASCADE is required but not linked: {opened}");
        return None;
    }
    assert!(opened.get("error").is_none(), "{key} was refused: {opened}");
    assert_eq!(opened["solid"], json!(true), "{key}: {opened}");
    assert_eq!(opened["nakedEdges"].as_array().map_or(0, Vec::len), 0, "{key} has open edges");
    Some(opened)
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().or_else(|| reply["fingerprint"]["volumeMm3"].as_f64()).expect("a volume")
}

fn near(what: &str, got: f64, want: f64, share: f64) {
    assert!((got - want).abs() <= share * want, "{what}: {got} mm³ for {want}");
}

/// Half an ellipsoid on a round end, and a cone, `reach` deep.
fn dome(radius: f64, reach: f64) -> f64 {
    2.0 / 3.0 * PI * radius * radius * reach
}
fn cone(radius: f64, reach: f64) -> f64 {
    dome(radius, reach) / 2.0
}

#[test]
fn a_straight_tube_has_the_volume_of_its_parts() {
    let ops = ops();
    let body = PI * 9.0 * 40.0;
    // Left out, a cap reaches 0.97 of the end's radius.
    let reach = 0.97 * 3.0;
    for (name, want, faces) in [
        ("tubeRound", body + 2.0 * dome(3.0, reach), 3),
        ("tubeDeep", body + 2.0 * dome(3.0, 6.0), 3),
        ("tubeStart", body + dome(3.0, reach), 3),
        ("tubePoint", body + 2.0 * cone(3.0, reach), 3),
        ("squarePoint", 16.0 * 40.0 + 2.0 * 16.0 / 3.0 * 0.97 * 8f64.sqrt(), 12),
    ] {
        let Some(reply) = made(name, &ops[name]) else { return };
        near(name, volume(&reply), want, 2e-4);
        assert_eq!(reply["faces"].as_array().map(Vec::len), Some(faces), "{name}: the wall and one face an end: {reply}");
    }
}

/// The volume between the sections of `op`, each way from one ellipse to the next a frustum.
fn between(op: &Value) -> f64 {
    let sections = op["sections"].as_array().expect("sections");
    let number = |row: &Value, key: &str| row[key].as_f64();
    let size = |row: &Value| (number(row, "radius").unwrap(), number(row, "radiusV").or(number(row, "radius")).unwrap());
    sections
        .windows(2)
        .map(|pair| {
            let far = (0..3).map(|k| (pair[0]["origin"][k].as_f64().unwrap() - pair[1]["origin"][k].as_f64().unwrap()).powi(2)).sum::<f64>().sqrt();
            let ((a, b), (c, d)) = (size(&pair[0]), size(&pair[1]));
            PI * far * (2.0 * a * b + a * d + c * b + 2.0 * c * d) / 6.0
        })
        .sum()
}

/// Bent tubes that taper unevenly, an ellipse that changes its proportions among them: with flat ends as a loft of the
/// same sections, and with domes on the same wall. Up to 8.11.0 one was 353 % too big, and one ran for 90 seconds.
#[test]
fn a_bent_tube_keeps_to_its_sections_flat_or_capped() {
    let ops = ops();
    for name in ["turning", "wavy", "pinched"] {
        let started = std::time::Instant::now();
        let want = between(&ops[name]);
        let loft = json!({ "kind": "loft", "op": "fuse", "sections": ops[name]["sections"] });
        let Some(bare) = made(&format!("{name}-loft"), &loft) else { return };
        // The straight ways between the sections are a little shorter than the curve through them.
        near(name, volume(&bare), want, 1e-2);
        let same = made(&format!("{name}-flat"), &flat(&ops[name])).expect("the kernel is linked");
        near("the same wall without caps", volume(&same), volume(&bare), 1e-6);
        let whole = made(name, &ops[name]).expect("the kernel is linked");
        assert_eq!(whole["faces"].as_array().map(Vec::len), Some(3), "{name}: the wall and one dome an end: {whole}");
        let ends = ops[name]["sections"].as_array().unwrap();
        let caps: f64 = [ends.first().unwrap(), ends.last().unwrap()]
            .iter()
            .map(|row| {
                let a = row["radius"].as_f64().unwrap();
                let b = row["radiusV"].as_f64().unwrap_or(a);
                2.0 / 3.0 * PI * a * b * 0.97 * a.max(b)
            })
            .sum();
        // A dome sets off along the wall, which leans where the tube tapers.
        near("the two domes", volume(&whole) - volume(&bare), caps, 0.2);
        println!("{name}: {:.1?}", started.elapsed());
    }
}

/// `op` with flat ends.
fn flat(op: &Value) -> Value {
    let mut bare = op.clone();
    let fields = bare.as_object_mut().expect("an op");
    fields.remove("capStart");
    fields.remove("capEnd");
    bare
}

/// The crane's toe: thin, tapering, a little bent. Its body is about two frustums, and the ends add half an ellipsoid or
/// a cone each, a little less where the wall already draws in.
#[test]
fn a_thin_tapering_toe_is_whole_and_fuses_onto_its_leg() {
    let ops = ops();
    let frustum = |a: f64, b: f64, length: f64| PI / 3.0 * length * (a * a + a * b + b * b);
    let body = frustum(1.1, 0.85, (1.6f64 * 1.6 + 6.3 * 6.3).sqrt()) + frustum(0.85, 0.55, (1.0f64 + 4.3 * 4.3).sqrt());
    let Some(bare) = made("toe-flat", &flat(&ops["toeRound"])) else { return };
    near("the flat toe", volume(&bare), body, 0.02);
    let round = made("toe", &ops["toeRound"]).expect("the kernel is linked");
    near("the two domes", volume(&round) - volume(&bare), dome(1.1, 0.97 * 1.1) + dome(0.55, 0.97 * 0.55), 0.03);
    let point = made("toe-point", &ops["toePoint"]).expect("the kernel is linked");
    near("the two tips", volume(&point) - volume(&bare), cone(1.1, 0.97 * 1.1) + cone(0.55, 0.97 * 0.55), 0.01);

    let leg = json!({ "primitive": "cylinder", "origin": [5.3, 24.2, 75.0], "radius": 1.6, "height": 12.0 });
    let opened = call(json!({ "call": "open", "key": "leg", "primitive": leg }));
    assert!(opened.get("error").is_none(), "{opened}");
    let fused = call(json!({ "call": "apply", "key": "leg", "parent": 0, "node": 1, "op": ops["toeRound"] }));
    assert!(fused.get("error").is_none(), "the toe was refused on its leg: {fused}");
    let (before, after) = (PI * 1.6 * 1.6 * 12.0, volume(&fused));
    assert!(after > before + 0.5 * body && after < before + volume(&round), "{after} mm³ on a leg of {before}");
    assert_eq!(fused["nakedEdges"].as_array().map_or(0, Vec::len), 0, "{fused}");
}

/// The chameleon's tail: seventeen pivots, a curl of 330 degrees, down to a quarter of its size.
#[test]
fn a_curled_tail_takes_both_caps_and_fuses_onto_its_root() {
    let ops = ops();
    let sphere = 4.0 / 3.0 * PI * 6.6f64.powi(3);
    let tip = 0.88 * 6.6 * 0.915f64.powi(15);
    let Some(bare) = made("tail-flat", &flat(&ops["tailPoint"])) else { return };
    for (name, cap) in [("tailPoint", cone(tip, 0.97 * tip)), ("tailRound", dome(tip, 0.97 * tip))] {
        let alone = made(name, &ops[name]).expect("the kernel is linked");
        // The curl's last section stands a little aslant to the path's end, so the cap leans.
        near(name, volume(&alone) - volume(&bare), cap, 0.1);
        let key = format!("{name}-root");
        let ball = json!({ "primitive": "sphere", "origin": [75.0, 0.0, 59.0], "radius": 6.6 });
        let opened = call(json!({ "call": "open", "key": &key, "primitive": ball }));
        assert!(opened.get("error").is_none(), "{opened}");
        let probed = call(json!({ "call": "probe", "key": &key, "node": 0, "op": ops[name] }));
        assert_eq!([&probed["solids"], &probed["shells"]], [&json!(1), &json!(1)], "{name}: {probed}");
        let fused = call(json!({ "call": "apply", "key": &key, "parent": 0, "node": 1, "op": ops[name] }));
        assert!(fused.get("error").is_none(), "{name} was refused: {fused}");
        assert!(volume(&fused) > volume(&alone) && volume(&fused) < volume(&alone) + sphere, "{name}: {}", volume(&fused));
    }
}
