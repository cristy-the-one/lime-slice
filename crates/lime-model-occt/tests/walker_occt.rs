//! Walker-session geometry, against the real kernel.
//! A 1 mm lens cut from an r 0.8 sphere must come back closed, or be refused because the seed is outside the feature.
//! A 1 mm disc fused through that sphere must commit as one closed solid: the caps poke through both faces.
//! A 0.1 mm graze of a loft's side must report a removal no larger than the tool.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure.

use std::collections::HashMap;
use std::f64::consts::PI;

use base64::Engine;
use serde_json::{json, Value};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn kernel() -> bool {
    let probe = call(json!({ "call": "open", "key": "walker-kernel", "box": [1.0, 1.0, 1.0] }));
    if probe.get("error").is_some() {
        assert!(!require(), "OCCT was required: {probe}");
        return false;
    }
    true
}

fn volume(reply: &Value) -> f64 {
    reply["volumeMm3"].as_f64().unwrap_or(f64::NAN)
}

fn exact(key: &str, node: u32) -> f64 {
    let reply = call(json!({ "call": "exactVolume", "key": key, "node": node }));
    reply["exactVolumeMm3"].as_f64().unwrap_or(f64::NAN)
}

fn naked(reply: &Value) -> usize {
    reply.get("nakedEdges").and_then(Value::as_array).map(Vec::len).unwrap_or(0)
}

fn bounds(reply: &Value) -> ([f64; 3], [f64; 3]) {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("positions"))
        .expect("base64");
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for corner in bytes.chunks_exact(12) {
        for axis in 0..3 {
            let value = f64::from(f32::from_le_bytes(corner[axis * 4..axis * 4 + 4].try_into().unwrap()));
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    (min, max)
}

/// Two spheres of radius 0.8 whose centres are 0.6 mm apart meet in a lens 1 mm thick.
/// The seed is wider than that lens (diameter 1.6 mm).
#[test]
fn a_seed_sphere_wider_than_a_1mm_lens_is_not_an_open_solid() {
    if !kernel() {
        return;
    }
    let opened = call(json!({
        "call": "open", "key": "lens",
        "primitive": { "primitive": "sphere", "origin": [0.0, 0.0, 0.0], "radius": 0.8 }
    }));
    assert!(opened.get("error").is_none(), "the seed sphere did not open: {opened}");
    let lens = call(json!({
        "call": "apply", "key": "lens", "parent": 0, "node": 1,
        "op": { "kind": "boolean", "op": "common", "primitive": "sphere", "origin": [0.0, 0.0, 0.6], "radius": 0.8 }
    }));
    let solid = lens["solid"].as_bool().unwrap_or(false);
    let open = naked(&lens);
    eprintln!(
        "lens seed r=0.8 common with r=0.8 at z=0.6 (1 mm lens): solid={solid} naked={open} volume={:.4} error={}",
        volume(&lens),
        lens.get("error").map(|err| err.to_string()).unwrap_or_else(|| "none".into())
    );
    if let Some(err) = lens["error"].as_str() {
        assert!(
            err.to_lowercase().contains("seed") && err.to_lowercase().contains("outside"),
            "a refusal must say the seed is outside the feature: {lens}"
        );
        return;
    }
    assert!(!(solid && open > 0), "the lens returned open edges as a solid: {lens}");
    assert!(solid && open == 0, "the lens is not a closed solid: {lens}");
}

fn section(x: f64, w: f64, h: f64) -> Value {
    let mut profile = Vec::with_capacity(16);
    for i in 0..16 {
        let a = (i as f64 / 16.0) * PI * 2.0;
        let c = a.cos();
        let s = a.sin();
        let sign = |n: f64| if n > 0.0 { 1.0 } else if n < 0.0 { -1.0 } else { 0.0 };
        let u = -((h / 2.0) * sign(s) * s.abs().powf(0.6) + h / 2.0);
        let v = w * sign(c) * c.abs().powf(0.6);
        profile.push(json!([u, v]));
    }
    json!({ "origin": [x, 0.0, 0.0], "turn": [0.0, 90.0, 0.0], "profile": profile, "smooth": true })
}

/// A thin box 0.1 mm into the loft's +Y skin. The tool's box is what the volume guard compares against.
#[test]
fn a_thin_cut_grazing_a_loft_removes_no_more_than_its_tool() {
    if !kernel() {
        return;
    }
    const STATIONS: [f64; 7] = [-88.0, -86.0, -83.0, -76.0, -40.0, -5.0, 6.0];
    const HALF_WIDTH: [f64; 7] = [14.0, 20.0, 25.0, 29.0, 30.0, 27.0, 22.0];
    const HEIGHT: [f64; 7] = [30.0, 36.0, 40.0, 44.0, 46.0, 44.0, 38.0];
    let sections: Vec<Value> = STATIONS.iter().zip(HALF_WIDTH).zip(HEIGHT).map(|((x, w), h)| section(*x, w, h)).collect();
    let opened = call(json!({ "call": "open", "key": "graze", "feature": { "kind": "loft", "op": "fuse", "sections": sections } }));
    assert!(opened.get("error").is_none(), "the loft did not open: {opened}");
    let before = volume(&opened);
    let before_exact = exact("graze", 0);
    let (min, max) = bounds(&opened);
    eprintln!("loft mesh bounds min={min:?} max={max:?}");
    // The station at x = -40 is 30 mm off Y. 0.1 mm into that skin, the rest of the tool outside.
    // 10 × 2.1 × 1.05 mm, so the tool's box is 22.05 mm³.
    let origin = [-45.0, 29.9, 18.0];
    let size = [10.0, 2.1, 1.05];
    let tool = size[0] * size[1] * size[2];
    let cut = call(json!({
        "call": "apply", "key": "graze", "parent": 0, "node": 1,
        "op": { "kind": "boolean", "op": "cut", "primitive": "box", "origin": origin, "size": size }
    }));
    let after = volume(&cut);
    let after_exact = if cut.get("error").is_none() { exact("graze", 1) } else { f64::NAN };
    let removed = before - after;
    let removed_exact = before_exact - after_exact;
    eprintln!(
        "graze tool={tool:.3} mm3 quick before={before:.3} after={after:.3} removed={removed:.3} exact before={before_exact:.3} after={after_exact:.3} removed={removed_exact:.3} solid={} naked={} error={}",
        cut["solid"].as_bool().unwrap_or(false),
        naked(&cut),
        cut.get("error").map(|err| err.to_string()).unwrap_or_else(|| "none".into())
    );
    assert!(cut.get("error").is_none(), "the graze was refused: {cut}");
    let slack = (before * 1.0e-4).max(0.01);
    assert!(
        removed <= tool * 1.02 + slack,
        "quick volume removed {removed:.3} mm3 with a tool of {tool:.3} mm3"
    );
    assert!(
        removed_exact <= tool * 1.02 + slack && removed_exact > 0.0,
        "exact volume removed {removed_exact:.3} mm3 with a tool of {tool:.3} mm3"
    );
}

/// The plate's weld (`src/mesh-check.ts` `WELD_MM`): corners closer than this are one point.
const WELD_MM: f64 = 1e-3;

struct Welded {
    points: Vec<f64>,
    tris: Vec<usize>,
    degenerate: usize,
}

/// `Math.imul` then xor, as `cellKey` in mesh-check.ts. The low 32 bits are the map key.
fn cell_key(i: i32, j: i32, k: i32) -> i32 {
    i.wrapping_mul(73_856_093) ^ j.wrapping_mul(19_349_663) ^ k.wrapping_mul(83_492_791)
}

/// `weld` in mesh-check.ts. A point is the same as one already kept when each axis is within `tol`.
fn weld(positions: &[f64], tol: f64) -> Welded {
    let mut cells: HashMap<i32, Vec<usize>> = HashMap::new();
    let mut points = Vec::new();
    let mut tris = Vec::new();
    let mut degenerate = 0usize;
    let near = |points: &[f64], id: usize, x: f64, y: f64, z: f64| {
        (points[id * 3] - x).abs() <= tol && (points[id * 3 + 1] - y).abs() <= tol && (points[id * 3 + 2] - z).abs() <= tol
    };
    let id_of = |points: &mut Vec<f64>, cells: &mut HashMap<i32, Vec<usize>>, x: f64, y: f64, z: f64| -> usize {
        let i = (x / tol).floor() as i32;
        let j = (y / tol).floor() as i32;
        let k = (z / tol).floor() as i32;
        let own_key = cell_key(i, j, k);
        if let Some(own) = cells.get(&own_key) {
            for &id in own {
                if near(points, id, x, y, z) {
                    return id;
                }
            }
        }
        for di in -1..=1 {
            for dj in -1..=1 {
                for dk in -1..=1 {
                    if di == 0 && dj == 0 && dk == 0 {
                        continue;
                    }
                    let Some(row) = cells.get(&cell_key(i + di, j + dj, k + dk)) else { continue };
                    for &id in row {
                        if near(points, id, x, y, z) {
                            return id;
                        }
                    }
                }
            }
        }
        let id = points.len() / 3;
        points.extend_from_slice(&[x, y, z]);
        cells.entry(own_key).or_default().push(id);
        id
    };
    let mut index = 0;
    while index + 8 < positions.len() {
        let a = id_of(&mut points, &mut cells, positions[index], positions[index + 1], positions[index + 2]);
        let b = id_of(&mut points, &mut cells, positions[index + 3], positions[index + 4], positions[index + 5]);
        let c = id_of(&mut points, &mut cells, positions[index + 6], positions[index + 7], positions[index + 8]);
        index += 9;
        if a == b || b == c || a == c {
            degenerate += 1;
            continue;
        }
        tris.extend_from_slice(&[a, b, c]);
    }
    Welded { points, tris, degenerate }
}

fn edge_key(a: usize, b: usize) -> u64 {
    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
    (lo as u64) * 0x400_0000 + hi as u64
}

fn edge_use(tris: &[usize]) -> HashMap<u64, u32> {
    let mut use_count = HashMap::new();
    for triangle in tris.chunks_exact(3) {
        for k in 0..3 {
            let key = edge_key(triangle[k], triangle[(k + 1) % 3]);
            *use_count.entry(key).or_insert(0) += 1;
        }
    }
    use_count
}

struct EdgeReport {
    open: usize,
    non_manifold: usize,
    open_at: Vec<[f64; 3]>,
}

/// `edgeReport` in mesh-check.ts. `open_at` is each open edge's middle, rounded to 0.01 mm, as the commit sentence prints it.
fn edge_report(positions: &[f64], limit: usize) -> EdgeReport {
    let welded = weld(positions, WELD_MM);
    let use_count = edge_use(&welded.tris);
    let mut report = EdgeReport { open: 0, non_manifold: 0, open_at: Vec::new() };
    for (key, count) in use_count {
        if count == 1 {
            report.open += 1;
            if report.open_at.len() < limit {
                let a = (key / 0x400_0000) as usize;
                let b = (key % 0x400_0000) as usize;
                let p = &welded.points;
                let at = [0, 1, 2].map(|axis| ((p[a * 3 + axis] + p[b * 3 + axis]) / 2.0 * 100.0).round() / 100.0);
                report.open_at.push(at);
            }
        } else if count > 2 {
            report.non_manifold += 1;
        }
    }
    report
}

/// `closeCracks` in mesh-check.ts, at the commit's 0.05 mm. A mesh that already closes is returned unchanged.
fn close_cracks(positions: &[f64]) -> Vec<f64> {
    let tol = 0.05;
    let welded = weld(positions, WELD_MM);
    let points = welded.points;
    let mut tris = welded.tris;
    let closed = welded.degenerate == 0 && edge_use(&tris).values().all(|count| *count != 1);
    if closed {
        return positions.to_vec();
    }
    for _ in 0..4 {
        let use_count = edge_use(&tris);
        let mut open_verts = std::collections::HashSet::new();
        for (&key, &count) in &use_count {
            if count != 1 {
                continue;
            }
            open_verts.insert((key / 0x400_0000) as usize);
            open_verts.insert((key % 0x400_0000) as usize);
        }
        if open_verts.is_empty() {
            break;
        }
        let cell = (tol * 4.0_f64).max(0.5);
        let mut grid: HashMap<(i32, i32, i32), Vec<usize>> = HashMap::new();
        for v in &open_verts {
            let key = ((points[v * 3] / cell).floor() as i32, (points[v * 3 + 1] / cell).floor() as i32, (points[v * 3 + 2] / cell).floor() as i32);
            grid.entry(key).or_default().push(*v);
        }
        let on_edge = |a: usize, b: usize| -> Vec<usize> {
            let (ax, ay, az) = (points[a * 3], points[a * 3 + 1], points[a * 3 + 2]);
            let (dx, dy, dz) = (points[b * 3] - ax, points[b * 3 + 1] - ay, points[b * 3 + 2] - az);
            let len2 = dx * dx + dy * dy + dz * dz;
            if len2 < 1e-12 {
                return Vec::new();
            }
            let lo = [ax.min(ax + dx) - tol, ay.min(ay + dy) - tol, az.min(az + dz) - tol];
            let hi = [ax.max(ax + dx) + tol, ay.max(ay + dy) + tol, az.max(az + dz) + tol];
            let mut found = Vec::new();
            let mut i = (lo[0] / cell).floor() as i32;
            let i_hi = (hi[0] / cell).floor() as i32;
            while i <= i_hi {
                let mut j = (lo[1] / cell).floor() as i32;
                let j_hi = (hi[1] / cell).floor() as i32;
                while j <= j_hi {
                    let mut k = (lo[2] / cell).floor() as i32;
                    let k_hi = (hi[2] / cell).floor() as i32;
                    while k <= k_hi {
                        if let Some(row) = grid.get(&(i, j, k)) {
                            for &v in row {
                                if v == a || v == b {
                                    continue;
                                }
                                let (px, py, pz) = (points[v * 3] - ax, points[v * 3 + 1] - ay, points[v * 3 + 2] - az);
                                let t = (px * dx + py * dy + pz * dz) / len2;
                                if t <= 1e-6 || t >= 1.0 - 1e-6 {
                                    continue;
                                }
                                let (ex, ey, ez) = (px - t * dx, py - t * dy, pz - t * dz);
                                if ex * ex + ey * ey + ez * ez <= tol * tol {
                                    found.push((t, v));
                                }
                            }
                        }
                        k += 1;
                    }
                    j += 1;
                }
                i += 1;
            }
            found.sort_by(|left, right| left.0.partial_cmp(&right.0).unwrap_or(std::cmp::Ordering::Equal));
            found.into_iter().map(|(_, v)| v).collect()
        };
        let mut next = Vec::new();
        let mut split = false;
        let mut t = 0;
        while t + 2 < tris.len() {
            let corner = [tris[t], tris[t + 1], tris[t + 2]];
            t += 3;
            let mut done = false;
            for k in 0..3 {
                let (a, b, c) = (corner[k], corner[(k + 1) % 3], corner[(k + 2) % 3]);
                if use_count.get(&edge_key(a, b)) != Some(&1) {
                    continue;
                }
                let between = on_edge(a, b);
                if between.is_empty() {
                    continue;
                }
                let mut chain = vec![a];
                chain.extend(between);
                chain.push(b);
                for i in 0..chain.len() - 1 {
                    next.extend_from_slice(&[chain[i], chain[i + 1], c]);
                }
                done = true;
                split = true;
                break;
            }
            if !done {
                next.extend_from_slice(&corner);
            }
        }
        tris = next;
        if !split {
            break;
        }
    }
    let mut out = Vec::with_capacity(tris.len() * 3);
    for id in tris {
        out.extend_from_slice(&points[id * 3..id * 3 + 3]);
    }
    out
}

struct CommitMesh {
    before_open: usize,
    before_touching: usize,
    open: usize,
    touching: usize,
    open_at: Vec<[f64; 3]>,
    triangles: usize,
}

/// The plate's commit check (`mcp/session/history.ts`): `closeCracks` then `edgeReport`.
fn commit_mesh(reply: &Value) -> CommitMesh {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(reply["positions"].as_str().expect("the apply returned a mesh"))
        .expect("base64");
    let positions: Vec<f64> = bytes.chunks_exact(4).map(|word| f64::from(f32::from_le_bytes(word.try_into().unwrap()))).collect();
    let before = edge_report(&positions, 1);
    let mended = close_cracks(&positions);
    let after = edge_report(&mended, 4);
    // Where Node can import the plate's own check, the copy above has to agree with it.
    if let Some(from_plate) = plate_commit_js(&positions) {
        assert_eq!(before.open, from_plate.0, "edgeReport drifted from src/mesh-check.ts");
        assert_eq!(after.open, from_plate.1, "closeCracks drifted from src/mesh-check.ts");
        assert_eq!(after.non_manifold, from_plate.2, "edgeReport drifted from src/mesh-check.ts");
    }
    CommitMesh {
        before_open: before.open,
        before_touching: before.non_manifold,
        open: after.open,
        touching: after.non_manifold,
        open_at: after.open_at,
        triangles: positions.len() / 9,
    }
}

/// The plate's own `closeCracks` and `edgeReport`, when `node` can import `src/mesh-check.ts`. None when it cannot:
/// the Rust copy above is the check the kernel jobs run.
fn plate_commit_js(positions: &[f64]) -> Option<(usize, usize, usize)> {
    let mut bytes = Vec::with_capacity(positions.len() * 4);
    for value in positions {
        bytes.extend_from_slice(&(*value as f32).to_le_bytes());
    }
    let mesh_path = std::env::temp_dir().join("lime-lens8-mesh.b64");
    let script_path = std::env::temp_dir().join("lime-lens8-mesh.mjs");
    std::fs::write(&mesh_path, base64::engine::general_purpose::STANDARD.encode(&bytes)).ok()?;
    let check = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/mesh-check.ts");
    let check = check.canonicalize().ok()?;
    let text = check.to_string_lossy().replace('\\', "/");
    let url = if text.starts_with('/') { format!("file://{text}") } else { format!("file:///{text}") };
    let script = format!(
        r#"import {{ readFileSync }} from "node:fs";
import {{ closeCracks, edgeReport }} from "{url}";
const bytes = Buffer.from(readFileSync(process.argv[2], "utf8"), "base64");
const positions = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
const raw = edgeReport(positions, 1);
const closed = edgeReport(closeCracks(positions), 4);
console.log(JSON.stringify({{ before: raw.open, after: closed.open, touching: closed.nonManifold }}));
"#
    );
    std::fs::write(&script_path, script).ok()?;
    let output = std::process::Command::new("node").arg("--experimental-strip-types").arg(&script_path).arg(&mesh_path).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let line = text.lines().rev().find(|line| line.starts_with('{'))?;
    let parsed: Value = serde_json::from_str(line).ok()?;
    Some((parsed["before"].as_u64()? as usize, parsed["after"].as_u64()? as usize, parsed["touching"].as_u64()? as usize))
}

/// L8: a 1 mm disc fused through an r 0.8 sphere, with the session's `merge`. Two 0.2 mm caps poke
/// through the disc's faces. The apply must come back as one closed solid whose mesh the plate
/// commit accepts: chord 0.05 mm, half a radian, then the 1 µm weld and the 0.05 mm crack mend.
#[test]
fn a_1mm_disc_fused_through_an_r08_sphere_commits_closed() {
    if !kernel() {
        return;
    }
    // solid_new centre is the sphere's bounding-box centre, which is its own centre.
    let opened = call(json!({
        "call": "open", "key": "lens8", "chordMm": 0.05,
        "primitive": { "primitive": "sphere", "origin": [-83.0, 33.0, 165.0], "radius": 0.8 }
    }));
    assert!(opened.get("error").is_none(), "the seed sphere did not open: {opened}");
    // centre [-83.1, 33, 165] is the mid-axis. The base, before the Y turn, sits half the height under it.
    let fused = call(json!({
        "call": "apply", "key": "lens8", "parent": 0, "node": 1, "chordMm": 0.05,
        "op": {
            "kind": "boolean", "op": "fuse", "primitive": "cylinder", "merge": true,
            "origin": [-83.1, 33.0, 164.5], "radius": 5.0, "height": 1.0, "turn": [0.0, 90.0, 0.0]
        }
    }));
    let check = call(json!({ "call": "testCheck", "key": "lens8", "node": 1 }));
    eprintln!(
        "lens8 fuse solid={} naked={} volume={:.4} error={} brep={}",
        fused["solid"].as_bool().unwrap_or(false),
        naked(&fused),
        volume(&fused),
        fused.get("error").map(|err| err.to_string()).unwrap_or_else(|| "none".into()),
        check
    );
    assert!(fused.get("error").is_none(), "the fuse was refused: {fused}");
    let (min, max) = bounds(&fused);
    eprintln!("lens8 mesh bounds min={min:?} max={max:?}");
    let mesh = commit_mesh(&fused);
    eprintln!(
        "lens8 commit mesh before open={} touching={} after open={} touching={} triangles={} first={:?}",
        mesh.before_open, mesh.before_touching, mesh.open, mesh.touching, mesh.triangles, mesh.open_at.first()
    );
    // The disc's flat faces are at x = -83.6 and x = -82.6. The sphere reaches past both, so the caps are in the mesh.
    assert!(min[0] < -83.6 && max[0] > -82.6, "the caps do not poke through the disc: min={min:?} max={max:?}");
    assert!(
        mesh.open == 0 && mesh.touching == 0,
        "commit refuses this solid: {} open edges, the first at {:?}",
        mesh.open,
        mesh.open_at.first()
    );
    assert_eq!(mesh.before_open, 0, "the mesh was open before the commit mend: {} edges", mesh.before_open);
    assert_eq!(check["valid"], json!(true), "BRepCheck refused the fuse: {check}");
    assert_eq!(check["brepClosed"], json!(true), "an edge is not shared by two faces: {check}");
    assert_eq!(check["solids"], json!(1), "the fuse is not one solid: {check}");
    assert_eq!(check["shells"], json!(1), "the fuse is not one shell: {check}");
    let seams = &check["seams"];
    assert_eq!(seams["sameParameter"], seams["edges"], "an edge is not one curve on both faces: {check}");
    let gap = seams["maxPcurveGapMm"].as_f64().unwrap_or(1.0);
    assert!(gap < 1.0e-4, "a pcurve leaves its edge by {gap} mm, past the commit weld: {check}");
}
