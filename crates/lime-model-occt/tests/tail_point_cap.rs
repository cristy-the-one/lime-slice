//! The chameleon tail: a sweep with `capEnd: "point"` on a tight curl, fused onto the sphere at its root.
//!
//! The path is seventeen pivots in the XZ plane. `tail_len(i) = 11 * 0.93^i`, `tail_r(i) = 6.6 * 0.915^i`,
//! `angle(i)` degrees is `4` minus the sum over `k < i` of `1 + 2.9 k`, and `dir` is `[cos angle, 0, sin angle]`.
//! `pivot(0)` is `[75, 0, 59]` and each next pivot steps `dir(i) * tail_len(i)`. The sweep fuses a loft of that
//! path with `radius` and `radiusV` of `0.88 * tail_r(min(i, 15))`, up `[0, 1, 0]`, and no start cap, onto a
//! sphere of radius `tail_r(0)` at the first pivot. The sections are what `sweepSections` builds for that sweep.
//! On this input a point cap is a closed solid of one shell, and a round cap is too.
//! `LIME_REQUIRE_OCCT=1` makes a missing kernel a failure. Cargo runs this on every OS the kernel is built for.

use base64::Engine;
use serde_json::{json, Value};

fn require() -> bool {
    std::env::var_os("LIME_REQUIRE_OCCT").is_some()
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn naked(reply: &Value) -> usize {
    reply["nakedEdges"].as_array().map(Vec::len).unwrap_or(0)
}

#[test]
fn point_cap_on_the_tail_is_one_closed_shell() {
    let sections: Value = serde_json::from_str(include_str!("tail-sections.json")).expect("tail sections");
    for cap in ["point", "round"] {
        let key = format!("tail-{cap}");
        let opened = call(json!({
            "call": "open",
            "key": &key,
            "primitive": { "primitive": "sphere", "origin": [75.0, 0.0, 59.0], "radius": 6.6 }
        }));
        if opened.get("error").is_some() {
            assert!(!require(), "OCCT was required: {opened}");
            return;
        }
        let op = json!({ "kind": "loft", "op": "fuse", "sections": sections[cap] });
        let probed = call(json!({ "call": "probe", "key": &key, "node": 0, "op": op }));
        assert!(
            probed.get("error").is_none() && probed["ok"] == json!(true),
            "{cap} was refused: {probed}"
        );
        assert_eq!(probed["solids"], json!(1), "{cap}: {probed}");
        assert_eq!(probed["shells"], json!(1), "{cap}: {probed}");
        let built = call(json!({ "call": "apply", "key": &key, "parent": 0, "node": 1, "op": op }));
        assert!(built.get("error").is_none(), "{cap} was refused: {built}");
        assert_eq!(built["solid"], json!(true), "{cap}: {built}");
        assert_eq!(naked(&built), 0, "{cap} left open edges: {built}");
        let volume = built["volumeMm3"].as_f64().unwrap_or(0.0);
        assert!(volume > 2_000.0, "{cap} did not fuse the tail onto the sphere: {built}");
    }
}

/// Open edges after the plate's crack mend (`closeCracks` in src/mesh-check.ts, tolerance 0.05 mm).
/// The point-cap cut used to leave 28.
fn mended_open_edges(bytes: &[u8]) -> usize {
    let mut coords = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        coords.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f64);
    }
    const WELD: f64 = 1e-3;
    let mut points: Vec<[f64; 3]> = Vec::new();
    let mut tris = {
        let mut cells: std::collections::HashMap<i32, Vec<usize>> = std::collections::HashMap::new();
        let key = |i: i32, j: i32, k: i32| i.wrapping_mul(73856093) ^ j.wrapping_mul(19349663) ^ k.wrapping_mul(83492791);
        let mut id_of = |x: f64, y: f64, z: f64| -> usize {
            let (i, j, k) = ((x / WELD).floor() as i32, (y / WELD).floor() as i32, (z / WELD).floor() as i32);
            for di in -1..=1 {
                for dj in -1..=1 {
                    for dk in -1..=1 {
                        if let Some(row) = cells.get(&key(i + di, j + dj, k + dk)) {
                            for &id in row {
                                let p = points[id];
                                if (p[0] - x).abs() <= WELD && (p[1] - y).abs() <= WELD && (p[2] - z).abs() <= WELD {
                                    return id;
                                }
                            }
                        }
                    }
                }
            }
            let id = points.len();
            points.push([x, y, z]);
            cells.entry(key(i, j, k)).or_default().push(id);
            id
        };
        let mut tris = Vec::new();
        let mut at = 0;
        while at + 8 < coords.len() {
            let a = id_of(coords[at], coords[at + 1], coords[at + 2]);
            let b = id_of(coords[at + 3], coords[at + 4], coords[at + 5]);
            let c = id_of(coords[at + 6], coords[at + 7], coords[at + 8]);
            at += 9;
            if a != b && b != c && a != c {
                tris.extend([a, b, c]);
            }
        }
        tris
    };
    let edge_key = |a: usize, b: usize| {
        let (lo, hi) = if a < b { (a, b) } else { (b, a) };
        ((lo as u64) << 32) | hi as u64
    };
    let edge_use = |corners: &[usize]| {
        let mut use_count = std::collections::HashMap::<u64, usize>::new();
        for tri in corners.chunks_exact(3) {
            for (u, v) in [(tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])] {
                *use_count.entry(edge_key(u, v)).or_default() += 1;
            }
        }
        use_count
    };
    // The same four passes as closeCracks: split an open edge at open corners that lie within 0.05 mm of it.
    const TOL: f64 = 0.05;
    let cell = (TOL * 4.0).max(0.5);
    for _ in 0..4 {
        let use_count = edge_use(&tris);
        let mut open_verts = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (key, count) in &use_count {
            if *count != 1 {
                continue;
            }
            let a = (key >> 32) as usize;
            let b = (key & 0xffff_ffff) as usize;
            if seen.insert(a) {
                open_verts.push(a);
            }
            if seen.insert(b) {
                open_verts.push(b);
            }
        }
        if open_verts.is_empty() {
            return 0;
        }
        let mut grid: std::collections::HashMap<(i32, i32, i32), Vec<usize>> = std::collections::HashMap::new();
        for v in open_verts {
            let p = points[v];
            grid.entry(((p[0] / cell).floor() as i32, (p[1] / cell).floor() as i32, (p[2] / cell).floor() as i32))
                .or_default()
                .push(v);
        }
        let mut next = Vec::with_capacity(tris.len());
        let mut split = false;
        for tri in tris.chunks_exact(3) {
            let mut done = false;
            for k in 0..3 {
                let (a, b, c) = (tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]);
                if use_count.get(&edge_key(a, b)) != Some(&1) {
                    continue;
                }
                let (ax, ay, az) = (points[a][0], points[a][1], points[a][2]);
                let (dx, dy, dz) = (points[b][0] - ax, points[b][1] - ay, points[b][2] - az);
                let len2 = dx * dx + dy * dy + dz * dz;
                if len2 < 1e-12 {
                    continue;
                }
                let mut between = Vec::new();
                let lo = [ax.min(ax + dx) - TOL, ay.min(ay + dy) - TOL, az.min(az + dz) - TOL];
                let hi = [ax.max(ax + dx) + TOL, ay.max(ay + dy) + TOL, az.max(az + dz) + TOL];
                let mut i = (lo[0] / cell).floor() as i32;
                while i <= (hi[0] / cell).floor() as i32 {
                    let mut j = (lo[1] / cell).floor() as i32;
                    while j <= (hi[1] / cell).floor() as i32 {
                        let mut k = (lo[2] / cell).floor() as i32;
                        while k <= (hi[2] / cell).floor() as i32 {
                            if let Some(row) = grid.get(&(i, j, k)) {
                                for &v in row {
                                    if v == a || v == b {
                                        continue;
                                    }
                                    let (px, py, pz) = (points[v][0] - ax, points[v][1] - ay, points[v][2] - az);
                                    let t = (px * dx + py * dy + pz * dz) / len2;
                                    if t <= 1e-6 || t >= 1.0 - 1e-6 {
                                        continue;
                                    }
                                    let (ex, ey, ez) = (px - t * dx, py - t * dy, pz - t * dz);
                                    if ex * ex + ey * ey + ez * ez <= TOL * TOL {
                                        between.push((t, v));
                                    }
                                }
                            }
                            k += 1;
                        }
                        j += 1;
                    }
                    i += 1;
                }
                if between.is_empty() {
                    continue;
                }
                between.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal));
                let mut chain = vec![a];
                chain.extend(between.iter().map(|pair| pair.1));
                chain.push(b);
                for pair in chain.windows(2) {
                    next.extend([pair[0], pair[1], c]);
                }
                done = true;
                split = true;
                break;
            }
            if !done {
                next.extend_from_slice(tri);
            }
        }
        tris = next;
        if !split {
            break;
        }
    }
    edge_use(&tris).values().filter(|count| **count == 1).count()
}

/// The chameleon session after the sweep. A sphere is fused at pivot 15, then a tube is cut: its bore is 0.05 mm
/// outside the spine and runs 0.6 mm past pivot 16 into the 0.5 mm tip. On 7.9.2 that merged solid is one closed
/// shell (no naked edge) but the plate mesh of the point cap, at half a radian, left 28 edges open along the bore,
/// the first at (123.57, 0.14, 35.44). A round cap, a point cap without that tip, and the point cap with no cut
/// all close. The sections are what `sweepSections` builds; the bore is the near-tangent one, not the apex alone
/// and not the 0.5 mm section alone.
fn run_tail(name: &str, sections: &Value, cut: bool) -> Value {
    let key = format!("tail-cut-{name}");
    let chord = json!(0.05);
    let opened = call(json!({
        "call": "open",
        "key": &key,
        "chordMm": chord,
        "primitive": { "primitive": "sphere", "origin": [75.0, 0.0, 59.0], "radius": 6.6 }
    }));
    if opened.get("error").is_some() {
        return opened;
    }
    let loft = json!({ "kind": "loft", "op": "fuse", "sections": sections });
    let swept = call(json!({ "call": "apply", "key": &key, "parent": 0, "node": 1, "chordMm": chord, "op": loft }));
    if swept.get("error").is_some() {
        return swept;
    }
    let bulb = json!({
        "kind": "boolean", "op": "fuse", "primitive": "sphere", "merge": true,
        "origin": [120.2708691866824, 0.0, 34.32618295017698], "radius": 3.4912468610884835
    });
    let fused = call(json!({ "call": "apply", "key": &key, "parent": 1, "node": 2, "chordMm": chord, "op": bulb }));
    if fused.get("error").is_some() || !cut {
        return fused;
    }
    let tube = json!({
        "kind": "boolean", "op": "cut", "primitive": "tube", "merge": true,
        "origin": [122.16230577199478, 0.0, 34.533037764636454],
        "turn": [45.500000000000014, 0.0, 90.0],
        "radius": 4.7412468610884835,
        "innerRadius": 1.5822972377578655,
        "height": 3.3037094825677586
    });
    call(json!({ "call": "apply", "key": &key, "parent": 2, "node": 3, "chordMm": chord, "op": tube }))
}

#[test]
fn point_cap_cut_by_a_near_tangent_bore_stays_closed() {
    // The plate-mesh retry prints its time on stderr. The engine reads this in-process.
    unsafe { std::env::set_var("LIME_PLATE_RETRY_TRACE", "1") };
    let fixture: Value = serde_json::from_str(include_str!("tail-cut.json")).expect("tail cut");
    let tube = json!({
        "kind": "boolean", "op": "cut", "primitive": "tube", "merge": true,
        "origin": [122.16230577199478, 0.0, 34.533037764636454],
        "turn": [45.500000000000014, 0.0, 90.0],
        "radius": 4.7412468610884835,
        "innerRadius": 1.5822972377578655,
        "height": 3.3037094825677586
    });
    // The combination that left 28 open edges, then the three that already closed.
    for (name, sections, cut) in [
        ("point-tip-cut", &fixture["pointTip"], true),
        ("round-tip-cut", &fixture["roundTip"], true),
        ("point-plain-cut", &fixture["pointPlain"], true),
        ("point-tip", &fixture["pointTip"], false),
    ] {
        let reply = run_tail(name, sections, cut);
        if reply.get("error").is_some() {
            let message = reply["error"].as_str().unwrap_or("");
            if !require() && message.contains("OCCT_ROOT") {
                return;
            }
            assert!(
                message.contains("cut") && message.contains("round"),
                "{name} was refused without naming the cut and capEnd round: {message}"
            );
            continue;
        }
        assert_eq!(reply["solid"], json!(true), "{name} is not a solid");
        assert_eq!(naked(&reply), 0, "{name} left a naked edge");
        let volume = reply["volumeMm3"].as_f64().unwrap_or(0.0);
        assert!(volume > 5_000.0, "{name} lost the tail: {volume}");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(reply["positions"].as_str().unwrap_or(""))
            .expect("positions");
        let open = mended_open_edges(&bytes);
        assert_eq!(open, 0, "{name} left {open} open edges after the plate mend");
        if name == "point-tip-cut" {
            let key = format!("tail-cut-{name}");
            let probed = call(json!({ "call": "probe", "key": &key, "node": 2, "op": tube }));
            assert_eq!(probed["solids"], json!(1), "{probed}");
            assert_eq!(probed["shells"], json!(1), "{probed}");
            assert!(probed.get("error").is_none(), "{probed}");
        }
    }
}

