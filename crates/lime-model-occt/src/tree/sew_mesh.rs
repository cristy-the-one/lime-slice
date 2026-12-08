//! Open in Model (`docs/plan-skp-import.md`, milestone 5): the `sewMesh` call. A mesh part's triangles become the flat
//! faces they draw (`crate::mesh_faces`), and Open CASCADE sews those faces as drawn: a solid where every shell closes,
//! a sheet with its free edges counted where one does not. Nothing is filled. The answer is the engine's own binary
//! solid (`Shape::brep_bytes`), which a plate object keeps as its `brep` and Model opens as the part's root.

use std::os::raw::c_int;
use std::time::Instant;

use base64::Engine;
use serde_json::{json, Value};

use super::ffi::lime_tree_sew_flat_faces;
use super::shape::Shape;
use crate::mesh_faces::flat_faces;

/// The most triangles Open in Model sews. Sewing time grows faster than the count (`docs/plan-skp-import.md` section 15
/// has the measurements); past this a part takes minutes and holds the modeler the whole time.
pub(super) const SEW_MESH_MAX_TRIANGLES: usize = 100_000;

/// The refusal for a mesh over the limit. The window says the same before it asks (`src/model-open-mesh.ts`).
pub(super) fn too_many(triangles: usize) -> String {
    format!(
        "This mesh has {} triangles; Open in Model sews at most {}.",
        thousands(triangles),
        thousands(SEW_MESH_MAX_TRIANGLES)
    )
}

fn thousands(n: usize) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (k, c) in digits.chars().enumerate() {
        if k > 0 && (digits.len() - k) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// The `sewMesh` reply for `positions_b64`: little-endian `f32`, nine a triangle, in the solid's own frame (mm).
pub(super) fn sew_mesh_reply(positions_b64: &str, tolerance_mm: Option<f64>) -> Result<String, String> {
    let started = Instant::now();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(positions_b64.trim())
        .map_err(|err| err.to_string())?;
    if bytes.len() % 36 != 0 {
        return Err("The mesh is not whole triangles.".into());
    }
    let triangles = bytes.len() / 36;
    if triangles == 0 {
        return Err("The mesh has no triangles.".into());
    }
    if triangles > SEW_MESH_MAX_TRIANGLES {
        return Err(too_many(triangles));
    }
    let positions: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect();
    let (shape, report) = sew_positions(&positions, tolerance_mm)?;
    let writing = Instant::now();
    let brep = shape.brep_bytes()?;
    let write_ms = writing.elapsed().as_secs_f64() * 1e3;
    let mut reply = report;
    reply["brepB64"] = json!(base64::engine::general_purpose::STANDARD.encode(&brep));
    reply["ms"]["write"] = json!(write_ms);
    reply["ms"]["total"] = json!(started.elapsed().as_secs_f64() * 1e3);
    Ok(reply.to_string())
}

/// The sewn shape of `positions` and what it is: `solid`, the counts, and the time of each stage in `ms`.
pub(super) fn sew_positions(positions: &[f32], tolerance_mm: Option<f64>) -> Result<(Shape, Value), String> {
    let merging = Instant::now();
    let flat = flat_faces(positions)?;
    let merge_ms = merging.elapsed().as_secs_f64() * 1e3;
    if flat.faces.is_empty() {
        return Err("The mesh has no triangle with an area.".into());
    }
    let points: Vec<f64> = flat.points.iter().flatten().copied().collect();
    let mut loop_points: Vec<c_int> = Vec::new();
    let mut loop_sizes: Vec<c_int> = Vec::new();
    let mut face_loops: Vec<c_int> = Vec::with_capacity(flat.faces.len());
    let mut normals: Vec<f64> = Vec::with_capacity(3 * flat.faces.len());
    let int = |n: usize| c_int::try_from(n).map_err(|_| "The mesh is too large to sew.".to_string());
    for face in &flat.faces {
        face_loops.push(int(face.loops.len())?);
        normals.extend_from_slice(&face.normal);
        for ring in &face.loops {
            loop_sizes.push(int(ring.len())?);
            for &p in ring {
                loop_points.push(int(p as usize)?);
            }
        }
    }
    // The sewing tolerance: a micrometre, or the `f32` rounding of the part's largest coordinate where that is more.
    let tolerance = tolerance_mm.unwrap_or(flat.tolerance_mm.max(1e-3));
    if !tolerance.is_finite() || !(1e-6..=1.0).contains(&tolerance) {
        return Err("The sewing tolerance is from 0.000001 to 1 mm.".into());
    }
    let (point_count, loop_count, face_count) = (int(flat.points.len())?, int(loop_sizes.len())?, int(face_loops.len())?);
    let mut numbers = [0.0f64; 13];
    let shape = Shape::made(|error| unsafe {
        // SAFETY: every array lives until this returns and has the length passed beside it; `numbers` has 13 slots.
        lime_tree_sew_flat_faces(
            points.as_ptr(),
            point_count,
            loop_points.as_ptr(),
            loop_sizes.as_ptr(),
            loop_count,
            face_loops.as_ptr(),
            normals.as_ptr(),
            face_count,
            tolerance,
            numbers.as_mut_ptr(),
            error,
        )
    })?;
    let count = |k: usize| numbers[k] as i64;
    let solids = count(7);
    let report = json!({
        "solid": solids > 0,
        "solids": solids,
        "faces": count(2),
        "shells": count(3),
        "freeEdges": count(4),
        "freeLoops": count(5),
        "freeChains": count(6),
        "invalidSolid": count(8) != 0,
        "volumeMm3": numbers[9],
        "triangles": flat.triangles,
        "degenerate": flat.degenerate,
        "flatFaces": flat.faces.len(),
        "keptAsTriangles": flat.kept_as_triangles,
        "refusedFaces": count(1),
        "toleranceMm": tolerance,
        "ms": { "merge": merge_ms, "build": numbers[10], "sew": numbers[11], "close": numbers[12] },
    });
    Ok((shape, report))
}
