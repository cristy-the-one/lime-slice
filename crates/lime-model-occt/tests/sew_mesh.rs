//! Open in Model (`docs/plan-skp-import.md`, milestone 5): `sewMesh` sews a mesh's flat faces as drawn, and the answer
//! opens as a Model root. A closed mesh is a solid of its flat faces; an open one a sheet with its free edges counted;
//! nothing is filled. The SketchUp parts file's own test is `crates/lime-model-load/tests/skp_open_in_model.rs`.

#![cfg(lime_occt)]

use base64::Engine;
use lime_model_occt::tree;
use serde_json::{json, Value};

fn call(req: Value) -> Value {
    serde_json::from_str(&tree(&req.to_string())).expect("valid json reply")
}

fn b64(positions: &[f32]) -> String {
    let bytes: Vec<u8> = positions.iter().flat_map(|v| v.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The twelve triangles of a box from `lo` to `hi`, outward, each side split along a diagonal; `skip` leaves sides out
/// (0 bottom, 1 top, 2 front, 3 back, 4 left, 5 right).
fn box_mesh(lo: [f32; 3], hi: [f32; 3], skip: &[usize]) -> Vec<f32> {
    let c = |i: usize| [if i & 1 == 0 { lo[0] } else { hi[0] }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }];
    let quads: [[usize; 4]; 6] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    let mut out = Vec::new();
    for (side, q) in quads.iter().enumerate() {
        if skip.contains(&side) {
            continue;
        }
        for t in [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] {
            for i in t {
                out.extend_from_slice(&c(i));
            }
        }
    }
    out
}

/// A flat 2D grid of `n` × `n` cells, each two triangles, in the plane z = 0 and facing up.
fn grid(n: usize, size: f32) -> Vec<f32> {
    let step = size / n as f32;
    let mut out = Vec::new();
    for i in 0..n {
        for j in 0..n {
            let (x0, y0, x1, y1) = (i as f32 * step, j as f32 * step, (i + 1) as f32 * step, (j + 1) as f32 * step);
            out.extend_from_slice(&[x0, y0, 0.0, x1, y0, 0.0, x1, y1, 0.0, x0, y0, 0.0, x1, y1, 0.0, x0, y1, 0.0]);
        }
    }
    out
}

#[test]
fn a_closed_cube_is_a_solid_of_six_faces_and_opens_as_a_root() {
    let sewn = call(json!({ "call": "sewMesh", "positionsB64": b64(&box_mesh([0.0; 3], [20.0; 3], &[])) }));
    assert!(sewn.get("error").is_none(), "{sewn}");
    assert_eq!(sewn["solid"], json!(true), "{sewn}");
    assert_eq!(sewn["faces"], json!(6));
    assert_eq!(sewn["freeEdges"], json!(0));
    assert_eq!(sewn["triangles"], json!(12));
    assert!((sewn["volumeMm3"].as_f64().unwrap() - 8000.0).abs() < 1e-6, "{sewn}");
    let opened = call(json!({
        "call": "open", "key": "sew-mesh-cube", "chordMm": 0.1,
        "filename": "Cube.step", "dataB64": sewn["brepB64"],
    }));
    assert!(opened.get("error").is_none(), "{opened}");
    assert_eq!(opened["solid"], json!(true), "{opened}");
    assert_eq!(opened["fingerprint"]["faces"], json!(6), "{opened}");
    assert!((opened["fingerprint"]["volumeMm3"].as_f64().unwrap() - 8000.0).abs() < 1e-6);
    // A solid made this way takes the edits any solid takes.
    let filleted = call(json!({
        "call": "apply", "key": "sew-mesh-cube", "parent": 0, "node": 1, "chordMm": 0.1,
        "op": { "kind": "fillet", "edges": [0], "size": 2.0 }
    }));
    assert!(filleted.get("error").is_none(), "{filleted}");
    call(json!({ "call": "close", "key": "sew-mesh-cube" }));
}

#[test]
fn an_open_box_is_a_sheet_with_its_four_free_edges_and_no_lid() {
    let sewn = call(json!({ "call": "sewMesh", "positionsB64": b64(&box_mesh([0.0; 3], [10.0; 3], &[1])) }));
    assert!(sewn.get("error").is_none(), "{sewn}");
    assert_eq!(sewn["solid"], json!(false), "{sewn}");
    assert_eq!(sewn["faces"], json!(5), "the open top is not filled: {sewn}");
    assert_eq!(sewn["freeEdges"], json!(4), "{sewn}");
    assert_eq!(sewn["freeLoops"], json!(1), "{sewn}");
    let opened = call(json!({
        "call": "open", "key": "sew-mesh-box", "chordMm": 0.1,
        "filename": "Box.step", "dataB64": sewn["brepB64"],
    }));
    assert!(opened.get("error").is_none(), "{opened}");
    assert_eq!(opened["solid"], json!(false), "{opened}");
    assert_eq!(opened["fingerprint"]["faces"], json!(5), "{opened}");
    call(json!({ "call": "close", "key": "sew-mesh-box" }));
}

#[test]
fn a_flat_grid_is_one_face_and_two_cubes_are_two_solids() {
    let sewn = call(json!({ "call": "sewMesh", "positionsB64": b64(&grid(20, 40.0)) }));
    assert_eq!(sewn["triangles"], json!(800), "{sewn}");
    assert_eq!(sewn["flatFaces"], json!(1), "800 triangles in one plane are one face: {sewn}");
    assert_eq!(sewn["solid"], json!(false));
    assert_eq!(sewn["freeEdges"], json!(80), "the grid's edge, 20 segments a side, stays as drawn: {sewn}");
    let mut two = box_mesh([0.0; 3], [10.0; 3], &[]);
    two.extend(box_mesh([20.0, 0.0, 0.0], [30.0, 10.0, 10.0], &[]));
    let sewn = call(json!({ "call": "sewMesh", "positionsB64": b64(&two) }));
    assert_eq!(sewn["solid"], json!(true), "{sewn}");
    assert_eq!(sewn["solids"], json!(2), "{sewn}");
    assert!((sewn["volumeMm3"].as_f64().unwrap() - 2000.0).abs() < 1e-6, "{sewn}");
}

#[test]
fn a_mesh_that_is_not_whole_triangles_or_too_large_is_refused() {
    let refused = call(json!({ "call": "sewMesh", "positionsB64": b64(&[0.0; 10]) }));
    assert!(refused["error"].as_str().unwrap().contains("whole triangles"), "{refused}");
    let empty = call(json!({ "call": "sewMesh", "positionsB64": "" }));
    assert!(empty.get("error").is_some(), "{empty}");
    // 100,001 triangles: refused before any work, with the count and the limit.
    let big = vec![0.0f32; 9 * 100_001];
    let refused = call(json!({ "call": "sewMesh", "positionsB64": b64(&big) }));
    assert_eq!(
        refused["error"].as_str().unwrap(),
        "This mesh has 100,001 triangles; Open in Model sews at most 100,000.",
        "{refused}"
    );
}
