//! Open in Model (`docs/plan-skp-import.md`, milestone 5), the plan's kernel test: a SketchUp part, read as the window
//! reads it, is sewn by the bridge's `sewMesh` as drawn. The parts file's cubes become 6-face solids and its open box a
//! sheet with four free edges.
//!
//! Run with LIME_REQUIRE_OCCT=1 and LIME_OCCT_BRIDGE pointing at the built bridge. The timing test is ignored: it reads
//! a SketchUp file named by LIME_SKP_SEW_FILE, which is not ours to commit (section 9), and prints each part's numbers.

use base64::Engine;
use lime_slice_core::{load_skp, SkpOptions};
use serde_json::{json, Value};

/// The bridge's answer to `sewMesh`, or None when no bridge with Open CASCADE is here and none is required.
fn sew(positions: &[f32]) -> Option<Value> {
    let bytes: Vec<u8> = positions.iter().flat_map(|v| v.to_le_bytes()).collect();
    let request = json!({ "call": "sewMesh", "positionsB64": base64::engine::general_purpose::STANDARD.encode(bytes) });
    let reply = lime_model_load::tree(&request.to_string());
    let missing = |why: &str| {
        assert!(std::env::var_os("LIME_REQUIRE_OCCT").is_none(), "the OCCT bridge is required: {why}");
        eprintln!("skipping Open in Model: {why}");
        None
    };
    match reply {
        Err(err) => missing(&err),
        Ok(text) if text.contains("OCCT_ROOT is not set") => missing(&text),
        Ok(text) => Some(serde_json::from_str(&text).expect("json reply")),
    }
}

/// The corners of a binary STL, nine a triangle.
fn positions(stl: &[u8]) -> Vec<f32> {
    let count = u32::from_le_bytes(stl[80..84].try_into().unwrap()) as usize;
    assert_eq!(stl.len(), 84 + 50 * count);
    (0..count)
        .flat_map(|t| {
            let at = 84 + 50 * t + 12;
            (0..9).map(move |k| f32::from_le_bytes(stl[at + 4 * k..at + 4 * k + 4].try_into().unwrap()))
        })
        .collect()
}

fn fixture(name: &str) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../lime-slice-core/tests/fixtures/skp").join(name);
    std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn the_parts_files_cubes_become_solids_and_the_open_box_a_sheet() {
    for file in ["parts_classic.skp", "parts_vff.skp"] {
        let import = load_skp(file, &fixture(file), &SkpOptions::default()).expect("parts file");
        for part in &import.parts {
            let Some(sewn) = sew(&positions(&part.stl)) else { return };
            assert!(sewn.get("error").is_none(), "{file}: {}: {sewn}", part.name);
            if part.name == "Open box" {
                assert_eq!(sewn["solid"], json!(false), "{file}: the open box is a sheet: {sewn}");
                assert_eq!(sewn["faces"], json!(5), "{file}: its open side is not filled: {sewn}");
                assert_eq!(sewn["freeEdges"], json!(4), "{file}: {sewn}");
                assert_eq!(sewn["freeLoops"], json!(1), "{file}: {sewn}");
            } else {
                assert_eq!(sewn["solid"], json!(true), "{file}: {} is a solid: {sewn}", part.name);
                assert_eq!(sewn["faces"], json!(6), "{file}: {} has six faces: {sewn}", part.name);
                assert_eq!(sewn["freeEdges"], json!(0), "{file}: {sewn}");
                let volume = sewn["volumeMm3"].as_f64().unwrap();
                assert!((volume - 8000.0).abs() < 1e-3, "{file}: {} volume {volume}", part.name);
            }
            // What the window keeps opens in Model as the part's root.
            let key = format!("skp-m5-{file}-{}", part.name);
            let opened: Value = serde_json::from_str(
                &lime_model_load::tree(
                    &json!({
                        "call": "open", "key": key, "chordMm": 0.1,
                        "filename": format!("{}.step", part.name), "dataB64": sewn["brepB64"],
                    })
                    .to_string(),
                )
                .unwrap(),
            )
            .unwrap();
            assert!(opened.get("error").is_none(), "{file}: {}: {opened}", part.name);
            assert_eq!(opened["solid"], sewn["solid"], "{file}: {}", part.name);
            lime_model_load::tree(&json!({ "call": "close", "key": key }).to_string()).unwrap();
        }
    }
}

#[test]
fn a_flat_plan_is_a_sheet_of_one_face() {
    let import = load_skp("flat_plan.skp", &fixture("flat_plan.skp"), &SkpOptions::default()).expect("flat plan");
    let part = &import.parts[0];
    let Some(sewn) = sew(&positions(&part.stl)) else { return };
    assert_eq!(sewn["solid"], json!(false), "{sewn}");
    assert_eq!(sewn["faces"], json!(1), "a floor plan drawn as one face is one face again: {sewn}");
}

/// `LIME_SKP_SEW_FILE=…/coedge_orientation_regression.skp cargo test --release -p lime-model-load --test
/// skp_open_in_model -- --ignored --nocapture`, with the bridge built in release.
#[test]
#[ignore = "reads a SketchUp file from outside the repository and prints its sewing times"]
fn sewing_time_of_a_large_sketchup_file() {
    let Some(path) = std::env::var_os("LIME_SKP_SEW_FILE") else { return };
    let bytes = std::fs::read(&path).unwrap();
    let import = load_skp("timing.skp", &bytes, &SkpOptions::default()).expect("read");
    for part in &import.parts {
        let started = std::time::Instant::now();
        let Some(sewn) = sew(&positions(&part.stl)) else { return };
        let wall = started.elapsed().as_secs_f64();
        if let Some(error) = sewn.get("error") {
            println!("{:<28} {:>8} triangles  refused: {error}", part.name, part.triangles);
            continue;
        }
        println!(
            "{:<28} {:>8} triangles {:>7} flat faces {:>7} faces  solid {:<5} free edges {:>6} loops {:>4} chains {:>4} kept {:>4} refused {:>4}  merge {:>7.0} build {:>7.0} sew {:>8.0} close {:>6.0} write {:>6.0} ms  wall {:>6.2} s  brep {:>6.1} MB",
            part.name,
            part.triangles,
            sewn["flatFaces"],
            sewn["faces"],
            sewn["solid"],
            sewn["freeEdges"],
            sewn["freeLoops"],
            sewn["freeChains"],
            sewn["keptAsTriangles"],
            sewn["refusedFaces"],
            sewn["ms"]["merge"].as_f64().unwrap(),
            sewn["ms"]["build"].as_f64().unwrap(),
            sewn["ms"]["sew"].as_f64().unwrap(),
            sewn["ms"]["close"].as_f64().unwrap(),
            sewn["ms"]["write"].as_f64().unwrap(),
            wall,
            sewn["brepB64"].as_str().map_or(0, str::len) as f64 * 0.75 / 1e6,
        );
    }
}
