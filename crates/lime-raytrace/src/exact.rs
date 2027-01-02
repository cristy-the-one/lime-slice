//! Exact normals. A part made in Model comes with its solid, and the kernel knows which way that surface faces at every corner of
//! its mesh. So a curve is smooth however it was cut into triangles, and an edge is an edge at any angle.
use super::*;

/// Two corners this near are one place, millimetres: the part's mesh is the kernel's, set down on the bed.
const SAME_PLACE: f32 = 5e-5;
/// A triangle of the kernel's that faces this much the same way is the triangle itself, or the one it was cut from.
const SAME_FACE: f32 = 0.9999;

/// The mesh the kernel makes of `solid` to `chord`, nine numbers a triangle, and the normals at its corners.
fn meshed(solid: &[u8], chord: f64) -> Option<(Vec<f32>, Vec<f32>)> {
    let ask = serde_json::json!({ "call": "meshStep", "dataB64": base64::engine::general_purpose::STANDARD.encode(solid), "chordMm": chord, "meshQuality": "display" });
    let reply = lime_model_load::tree_bin(&ask.to_string()).ok()?;
    // "LMB1", how long the JSON is, four bytes of nothing, the JSON up to a whole four, and the arrays it names.
    let long = u32::from_le_bytes(reply.strip_prefix(b"LMB1")?.get(..4)?.try_into().ok()?) as usize;
    let (json, arrays) = (reply.get(12..12 + long)?, reply.get(12 + long.next_multiple_of(4)..)?);
    let head: serde_json::Value = serde_json::from_slice(json).ok()?;
    let numbers = |at: &serde_json::Value| -> Option<Vec<f32>> {
        let (from, bytes) = (at["$bin"][0].as_u64()? as usize, at["$bin"][1].as_u64()? as usize);
        Some(arrays.get(from..from + bytes)?.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect())
    };
    let (mesh, normals) = (numbers(&head["positions"])?, numbers(&head["display"]["plateNormals"])?);
    (mesh.len() == normals.len() && mesh.len() >= 9).then_some((mesh, normals))
}

/// Gives the corners of `tris` the normals of `solid`. A corner that the kernel's mesh does not have keeps its own: where a
/// crack between two faces was closed, and where the solid has changed since.
pub(crate) fn sharpen(tris: &mut [GpuTriangle], solid: &[u8], chord: f64) {
    if let Some((mesh, normals)) = meshed(solid, chord) { lay(tris, &mesh, &normals); }
}

pub(crate) fn lay(tris: &mut [GpuTriangle], mesh: &[f32], normals: &[f32]) {
    let at = |list: &[f32], corner: usize| Vec3::new(list[corner * 3], list[corner * 3 + 1], list[corner * 3 + 2]);
    let low = |points: &mut dyn Iterator<Item = Vec3>| points.fold(Vec3::splat(f32::INFINITY), |low, p| Vec3::new(low.x.min(p.x), low.y.min(p.y), low.z.min(p.z)));
    let settled = low(&mut tris.iter().flat_map(|t| t.corners())).sub(low(&mut (0..mesh.len() / 3).map(|c| at(mesh, c))));
    let corner = |c: usize| at(mesh, c).add(settled);
    let faces: Vec<Vec3> = (0..mesh.len() / 9).map(|t| { let [a, b, c] = [0, 1, 2].map(|k| corner(t * 3 + k)); b.sub(a).cross(c.sub(a)).norm() }).collect();
    let mut places: Vec<_> = (0..mesh.len() / 3).map(|c| { let p = corner(c); (quantize_key(p.x, p.y, p.z), c as u32) }).collect();
    places.par_sort_unstable();
    let found: Vec<[Option<Vec3>; 3]> = tris.par_iter().map(|t| {
        let own = Vec3::new(t.gnx, t.gny, t.gnz);
        t.corners().map(|p| {
            // A place on the border of two cells is looked for in both.
            let (low, high) = (quantize_key(p.x - SAME_PLACE, p.y - SAME_PLACE, p.z - SAME_PLACE), quantize_key(p.x + SAME_PLACE, p.y + SAME_PLACE, p.z + SAME_PLACE));
            let mut best = (SAME_FACE, None);
            for x in low.0..=high.0 { for y in low.1..=high.1 { for z in low.2..=high.2 {
                let first = places.partition_point(|place| place.0 < (x, y, z));
                for &(_, c) in places[first..].iter().take_while(|place| place.0 == (x, y, z)) {
                    let alike = faces[c as usize / 3].dot(own);
                    if alike > best.0 { best = (alike, Some(at(normals, c as usize))); }
                }
            } } }
            // At the pole of a sphere Open CASCADE turns the normal over.
            best.1.filter(|n| n.dot(own) > 0.0)
        })
    }).collect();
    for (t, [a, b, c]) in tris.iter_mut().zip(found) {
        if let Some(n) = a { (t.n0x, t.n0y, t.n0z) = (n.x, n.y, n.z); }
        if let Some(n) = b { (t.n1x, t.n1y, t.n1z) = (n.x, n.y, n.z); }
        if let Some(n) = c { (t.n2x, t.n2y, t.n2z) = (n.x, n.y, n.z); }
    }
}
