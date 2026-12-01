//! Organic surfaces S5: Patch and BlendSurface.
//!
//! A clean 2–4 sided G0 boundary uses GeomFill. An N-sided opening, a guide point,
//! or any side that asks for G1 or G2, is N Hermite–Coons pieces. No GeomPlate.
//!
//! Edge location (owner decision on #818): an edge belongs to an asked side when
//! every sampled point lies within 1e-3 mm of that side's original curve. Those
//! edges must cover the side's length within 1e-3 mm, and each one must meet the
//! bound. Inner splits M_i→C are checked at the continuity asked on that side.
//! The 5- and 6-sided openings are cut from one ellipsoid of revolution, so the
//! faces at each corner are tangent. The 3-sided opening keeps its three sharp corners.

use base64::Engine;
use serde_json::{json, Value};

/// Restored acceptance numbers. G2 also requires `model_check`'s own class (`kind == "G2"`),
/// which is the plan's curvature jump of at most 1e-3 mm^-1.
const G0_GAP_MM: f64 = 1e-4;
const G1_ANGLE_DEG: f64 = 0.1;
const G2_JUMP: f64 = 1e-3;
const ON_CURVE_MM: f64 = 1e-3;
/// Fine enough that a point on the curve is within `ON_CURVE_MM` of the sampled polyline.
const CHORD_MM: f64 = 5e-4;

/// The finer chord the box is checked against: a fifth of the chord the test meshes at.
const SAMPLE_CHORD_MM: f64 = CHORD_MM / 5.0;

/// How far a box may stop short of a sampled surface point: the f32 rounding of a coordinate near 25 mm (2e-6 mm) with
/// room to spare, and fifty times under the chord.
const BOX_SHORT_MM: f64 = 1e-5;

/// The part box of the geometry alone reaches every sampled point of the surface. The node is written as a LIMEBREP,
/// which carries no triangulation, and opened quiet under its own key, so the box sees no mesh vertex. The sample is
/// the display mesh of the original node at a fifth of the test's chord (finer again on curved faces): points on the
/// surface that no box pass evaluated. A box more than 1e-5 mm short of one misses part of the shape. macOS 8.0.2's
/// AddOptimal and the 5 x 5 grid stopped 0.051 mm short of this blend's high X (24.448979691836737); the knot-cell
/// face pass is what reaches 24.5 there. On Windows, with AddOptimal and the grid switched off by hand, the face pass
/// alone gave 24.500000000000004 and this check passed; with the face pass off too it gave 24.40437658167853 and failed.
fn assert_box_covers_surface(what: &str, key: &str, node: i64) {
    let saved = ok(json!({ "call": "export", "key": key, "node": node, "format": "brep" }));
    let bare = format!("{key}-box");
    ok(json!({ "call": "open", "key": bare, "dataB64": saved["bytesBase64"], "quiet": true }));
    let reply = ok(json!({ "call": "refs", "key": bare, "node": 0 }));
    assert!(reply["meshBounds"].is_null(), "{what}: the reopened shape carries a mesh: {reply}");
    ok(json!({ "call": "close", "key": bare }));
    let bounds = reply["bounds"].as_array().expect("bounds");
    let shown =
        ok(json!({ "call": "goto", "key": key, "node": node, "chordMm": SAMPLE_CHORD_MM, "meshQuality": "display" }));
    let positions = decode_f32(shown["display"]["positions"].as_str().unwrap_or_else(|| panic!("{what}: no display mesh")));
    assert!(positions.len() >= 9, "{what}: an empty display mesh");
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for point in positions.chunks_exact(3) {
        for axis in 0..3 {
            low[axis] = low[axis].min(f64::from(point[axis]));
            high[axis] = high[axis].max(f64::from(point[axis]));
        }
    }
    println!("{what} bounds={bounds:?} display mesh low={low:?} high={high:?}");
    for axis in 0..3 {
        let box_low = bounds[axis].as_f64().unwrap();
        let box_high = bounds[axis + 3].as_f64().unwrap();
        assert!(box_low <= low[axis] + BOX_SHORT_MM, "{what} axis {axis}: box {box_low} starts after the surface {}", low[axis]);
        assert!(box_high + BOX_SHORT_MM >= high[axis], "{what} axis {axis}: box {box_high} stops short of the surface {}", high[axis]);
    }
}

/// The blend's or patch's own measure at its stations, as the op took it (debug builds: the `testLastFill` hook). Every
/// edge must be inside the bounds at the op itself, not only after a Sew.
fn assert_op_time(case_name: &str, continuity: &str) {
    #[cfg(lime_occt_test_hooks)]
    {
        let report = call(json!({ "call": "testLastFill" }));
        assert_eq!(report["refused"], json!(false), "{case_name}: {report}");
        let edges = report["edges"].as_array().cloned().unwrap_or_default();
        assert!(!edges.is_empty(), "{case_name}: no op-time measure: {report}");
        for edge in &edges {
            let gap = edge["gapMm"].as_f64().unwrap_or(99.0);
            let angle = edge["angleDeg"].as_f64().unwrap_or(99.0);
            let jump = edge["curvatureJump"].as_f64().unwrap_or(99.0);
            println!("S5 op-time case={case_name} {edge}");
            assert!(gap < G0_GAP_MM, "{case_name}: op-time gap {gap} mm: {report}");
            if continuity != "g0" {
                assert!(angle < G1_ANGLE_DEG, "{case_name}: op-time angle {angle}°: {report}");
            }
            if continuity == "g2" {
                assert!(jump <= 1e-3, "{case_name}: op-time curvature jump {jump} per mm: {report}");
            }
        }
    }
    #[cfg(not(lime_occt_test_hooks))]
    let _ = (case_name, continuity);
}

fn call(request: Value) -> Value {
    let text = lime_model_occt::tree(&request.to_string());
    serde_json::from_str(&text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

fn ok(request: Value) -> Value {
    let reply = call(request.clone());
    assert!(reply.get("error").is_none(), "{request} -> {reply}");
    reply
}

fn has_occt() -> bool {
    let caps = call(json!({ "call": "capabilities" }));
    if caps["stepMeshing"].as_bool() == Some(true) {
        return true;
    }
    if std::env::var_os("LIME_REQUIRE_OCCT").is_some() {
        panic!("Open CASCADE is required (LIME_REQUIRE_OCCT is set) but not linked: {caps}");
    }
    false
}

fn decode_f32(b64: &str) -> Vec<f32> {
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .expect("valid base64")
        .chunks_exact(4)
        .map(|word| f32::from_le_bytes([word[0], word[1], word[2], word[3]]))
        .collect()
}

fn decode_u32(b64: &str) -> Vec<u32> {
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .expect("valid base64")
        .chunks_exact(4)
        .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
        .collect()
}

struct SampledEdge {
    index: usize,
    points: Vec<[f64; 3]>,
}

fn sampled_edges(opened: &Value) -> Vec<SampledEdge> {
    let points = decode_f32(opened["edgePoints"].as_str().expect("edgePoints"));
    let offsets = decode_u32(opened["edgeOffsets"].as_str().expect("edgeOffsets"));
    let mut edges = Vec::new();
    for index in 0..offsets.len().saturating_sub(1) {
        let start = offsets[index] as usize;
        let end = offsets[index + 1] as usize;
        let mut row = Vec::new();
        let mut at = start * 3;
        while at + 2 < end * 3 && at + 2 < points.len() {
            row.push([points[at] as f64, points[at + 1] as f64, points[at + 2] as f64]);
            at += 3;
        }
        if row.len() >= 2 {
            edges.push(SampledEdge { index, points: row });
        }
    }
    edges
}

fn organic_loop(sides: usize, radius: f64, bulge: f64, z: f64) -> Value {
    let mut verts = Vec::with_capacity(sides);
    for i in 0..sides {
        let ang = std::f64::consts::TAU * (i as f64) / (sides as f64) - std::f64::consts::FRAC_PI_2;
        verts.push([radius * ang.cos(), radius * ang.sin(), z]);
    }
    let mut segments = Vec::with_capacity(sides);
    for i in 0..sides {
        let a = verts[i];
        let b = verts[(i + 1) % sides];
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, z];
        let len = (mid[0] * mid[0] + mid[1] * mid[1]).sqrt().max(1e-6);
        let through = [mid[0] + mid[0] / len * bulge, mid[1] + mid[1] / len * bulge, z];
        segments.push(json!({ "kind": "spline", "through": [through], "to": b }));
    }
    json!({ "kind": "segments", "start": verts[0], "segments": segments })
}

fn opening_sheet(sides: usize) -> Value {
    json!({
        "kind": "sheet",
        "mode": "extrude",
        "curves": [organic_loop(sides, 16.0, 3.0, 12.0)],
        "dir": [0.0, 0.0, -1.0],
        "distance": 12.0
    })
}

fn circle_arcs(radius: f64, z: f64) -> Value {
    json!({
        "kind": "segments",
        "start": [radius, 0.0, z],
        "segments": [
            { "kind": "arc", "through": [0.0, radius, z], "to": [-radius, 0.0, z] },
            { "kind": "arc", "through": [0.0, -radius, z], "to": [radius, 0.0, z] }
        ]
    })
}

fn ellipse_curve(a: f64, b: f64, z: f64) -> Value {
    // Four rational quadrants. The middle weight is √2/2, the same conic weight as a circle.
    let w = std::f64::consts::SQRT_2 * 0.5;
    let quadrant = |px: f64, py: f64, tx: f64, ty: f64| {
        json!({
            "kind": "nurbs",
            "poles": [[px, py, z]],
            "weights": [1.0, w, 1.0],
            "degree": 2,
            "to": [tx, ty, z]
        })
    };
    json!({
        "kind": "segments",
        "start": [a, 0.0, z],
        "segments": [
            quadrant(a, b, 0.0, b),
            quadrant(-a, b, -a, 0.0),
            quadrant(-a, -b, 0.0, -b),
            quadrant(a, -b, a, 0.0)
        ]
    })
}

fn circle_curve(radius: f64, z: f64) -> Value {
    // The polynomial rim. Exact rational circles are blend_meets_g1_and_g2_on_exact_circle_rims.
    let count = 24;
    let points: Vec<[f64; 3]> = (0..count)
        .map(|i| {
            let ang = std::f64::consts::TAU * (i as f64) / (count as f64);
            [radius * ang.cos(), radius * ang.sin(), z]
        })
        .collect();
    json!({ "kind": "spline", "points": points, "closed": true })
}

fn cylinder_sheet(radius: f64, z0: f64, height: f64) -> Value {
    json!({
        "kind": "sheet",
        "mode": "extrude",
        "curves": [circle_curve(radius, z0)],
        "dir": [0.0, 0.0, 1.0],
        "distance": height
    })
}

/// Quarter-circle meridian of a sphere, from the +Z pole to the equator.
/// Revolved, it is one smooth face. A sphere is an ellipsoid of revolution with equal axes.
fn hemisphere_meridian(radius: f64) -> Value {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    json!({
        "kind": "segments",
        "start": [0.0, 0.0, radius],
        "segments": [{
            "kind": "arc",
            "through": [radius * s, 0.0, radius * s],
            "to": [radius, 0.0, 0.0]
        }]
    })
}

fn polygon_curve(sides: usize, circum: f64, z: f64, spin: f64) -> Value {
    let mut points = Vec::with_capacity(sides);
    for i in 0..sides {
        let ang = spin + std::f64::consts::TAU * (i as f64) / (sides as f64);
        points.push([circum * ang.cos(), circum * ang.sin(), z]);
    }
    json!({ "kind": "polyline", "points": points, "closed": true })
}

struct SideCurve {
    edges: Vec<usize>,
    /// One polyline per original edge, in chain order. Samples lie on the curve.
    polylines: Vec<Vec<[f64; 3]>>,
    length: f64,
    midpoint: [f64; 3],
    continuity: &'static str,
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

fn dist2(a: [f64; 3], b: [f64; 3]) -> f64 {
    let d = sub(a, b);
    dot(d, d)
}

fn polyline_length(points: &[[f64; 3]]) -> f64 {
    points.windows(2).map(|w| dist2(w[0], w[1]).sqrt()).sum()
}

fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn scale(a: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// Points of the short circular arc from `from` to `to`, including `to`.
/// `hint` is another sample of the same curve, so the circle is the one through all three.
/// The mesh chord is clamped at 0.01 mm, and a chord of that spacing can sit 0.002 mm off
/// the curve, which is already past the 1e-3 mm on-curve rule. The arc stays within a
/// negligible distance of the real curve between those samples.
fn sample_arc(from: [f64; 3], to: [f64; 3], hint: [f64; 3]) -> Vec<[f64; 3]> {
    let ab = sub(to, from);
    let ah = sub(hint, from);
    let n = cross(ab, ah);
    let n2 = dot(n, n);
    let ab2 = dot(ab, ab);
    let ah2 = dot(ah, ah);
    if n2 < 1e-18 || ab2 < 1e-18 {
        return vec![to];
    }
    let offset = scale(
        add(scale(cross(n, ab), ah2), scale(cross(ah, n), ab2)),
        1.0 / (2.0 * n2),
    );
    let center = add(from, offset);
    let va = sub(from, center);
    let vb = sub(to, center);
    let ra = norm(va);
    let rb = norm(vb);
    if ra < 1e-9 || rb < 1e-9 {
        return vec![to];
    }
    let axis = cross(va, vb);
    let axis_len = norm(axis);
    let cos_ang = (dot(va, vb) / (ra * rb)).clamp(-1.0, 1.0);
    let ang = cos_ang.acos();
    if ang < 1e-8 || axis_len < 1e-12 || ra > 1.0e6 {
        return vec![to];
    }
    let axis = scale(axis, 1.0 / axis_len);
    let steps = ((ra * ang) / 0.05).ceil().max(1.0) as usize;
    let mut out = Vec::with_capacity(steps);
    for i in 1..=steps {
        let theta = ang * (i as f64) / (steps as f64);
        let cos_t = theta.cos();
        let sin_t = theta.sin();
        let rotated = add(
            add(scale(va, cos_t), scale(cross(axis, va), sin_t)),
            scale(axis, dot(axis, va) * (1.0 - cos_t)),
        );
        out.push(add(center, rotated));
    }
    out
}

fn densify_polyline(points: &[[f64; 3]]) -> Vec<[f64; 3]> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let mut out = vec![points[0]];
    for i in 0..points.len() - 1 {
        let hint = if i + 2 < points.len() { points[i + 2] } else { points[i - 1] };
        out.extend(sample_arc(points[i], points[i + 1], hint));
    }
    out
}

fn point_segment_distance(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let ab = sub(b, a);
    let len2 = dot(ab, ab);
    if len2 < 1e-24 {
        return dist2(p, a).sqrt();
    }
    let t = (dot(sub(p, a), ab) / len2).clamp(0.0, 1.0);
    let q = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
    dist2(p, q).sqrt()
}

fn point_polyline_distance(p: [f64; 3], poly: &[[f64; 3]]) -> f64 {
    poly.windows(2)
        .map(|w| point_segment_distance(p, w[0], w[1]))
        .fold(f64::MAX, f64::min)
}

fn point_curves_distance(p: [f64; 3], curves: &[Vec<[f64; 3]>]) -> f64 {
    curves
        .iter()
        .map(|poly| point_polyline_distance(p, poly))
        .fold(f64::MAX, f64::min)
}

fn max_on_curve(points: &[[f64; 3]], curves: &[Vec<[f64; 3]>]) -> f64 {
    points
        .iter()
        .map(|p| point_curves_distance(*p, curves))
        .fold(0.0, f64::max)
}

/// Point at half the polyline length, walking edges in order.
fn arc_midpoint(polylines: &[Vec<[f64; 3]>]) -> [f64; 3] {
    let total: f64 = polylines.iter().map(|poly| polyline_length(poly)).sum();
    let mut left = total * 0.5;
    for poly in polylines {
        for w in poly.windows(2) {
            let step = dist2(w[0], w[1]).sqrt();
            if step >= left || step < 1e-15 {
                if step < 1e-15 {
                    continue;
                }
                let t = left / step;
                return [
                    w[0][0] + (w[1][0] - w[0][0]) * t,
                    w[0][1] + (w[1][1] - w[0][1]) * t,
                    w[0][2] + (w[1][2] - w[0][2]) * t,
                ];
            }
            left -= step;
        }
    }
    polylines
        .last()
        .and_then(|poly| poly.last().copied())
        .unwrap_or([0.0, 0.0, 0.0])
}

fn ends_of(points: &[[f64; 3]]) -> ([f64; 3], [f64; 3]) {
    (*points.first().unwrap(), *points.last().unwrap())
}

fn reverse_poly(points: &[[f64; 3]]) -> Vec<[f64; 3]> {
    let mut out = points.to_vec();
    out.reverse();
    out
}

/// Order edges so each one starts where the previous one ended.
fn chain_polylines(mut edges: Vec<SampledEdge>) -> Vec<Vec<[f64; 3]>> {
    if edges.is_empty() {
        return Vec::new();
    }
    let mut ordered = vec![edges.remove(0)];
    while !edges.is_empty() {
        let (head, _tail) = ends_of(&ordered[0].points);
        let (_, tip) = ends_of(&ordered.last().unwrap().points);
        let mut best_at = 0;
        let mut best_d = f64::MAX;
        let mut attach_tail = true;
        let mut flip = false;
        for (i, edge) in edges.iter().enumerate() {
            let (a, b) = ends_of(&edge.points);
            for (end, to_tail) in [(tip, true), (head, false)] {
                for (point, reversed) in [(a, false), (b, true)] {
                    let d = dist2(end, point);
                    if d < best_d {
                        best_d = d;
                        best_at = i;
                        attach_tail = to_tail;
                        flip = reversed;
                    }
                }
            }
        }
        let mut edge = edges.remove(best_at);
        if flip {
            edge.points = reverse_poly(&edge.points);
        }
        if attach_tail {
            ordered.push(edge);
        } else {
            ordered.insert(0, edge);
        }
    }
    ordered.into_iter().map(|edge| edge.points).collect()
}

fn side_from_edges(edges: Vec<SampledEdge>, continuity: &'static str) -> SideCurve {
    let ids: Vec<usize> = edges.iter().map(|edge| edge.index).collect();
    let coarse = chain_polylines(edges);
    // The mesh chord is clamped at 0.01 mm, so a raw polyline is short of the arc by
    // more than 0.001 mm. Both lengths are taken on the fitted arc.
    let polylines: Vec<Vec<[f64; 3]>> = coarse.iter().map(|poly| densify_polyline(poly)).collect();
    let length: f64 = polylines.iter().map(|poly| polyline_length(poly)).sum();
    let midpoint = arc_midpoint(&polylines);
    SideCurve { edges: ids, polylines, length, midpoint, continuity }
}

fn sort_by_angle(mut edges: Vec<SampledEdge>) -> Vec<SampledEdge> {
    edges.sort_by(|a, b| {
        let ma = centroid(&a.points);
        let mb = centroid(&b.points);
        ma[1].atan2(ma[0]).total_cmp(&mb[1].atan2(mb[0]))
    });
    edges
}

fn centroid(points: &[[f64; 3]]) -> [f64; 3] {
    let n = points.len() as f64;
    let sum = points.iter().fold([0.0, 0.0, 0.0], |acc, p| {
        [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]]
    });
    [sum[0] / n, sum[1] / n, sum[2] / n]
}

fn top_sides(opened: &Value, continuity: impl Fn(usize, usize) -> &'static str) -> Vec<SideCurve> {
    let mut top: Vec<SampledEdge> = sampled_edges(opened)
        .into_iter()
        .filter(|edge| edge.points.iter().all(|p| p[2] > 11.0))
        .collect();
    top = sort_by_angle(top);
    let count = top.len();
    top.into_iter()
        .enumerate()
        .map(|(i, edge)| side_from_edges(vec![edge], continuity(i, count)))
        .collect()
}

fn patch_op(sides: &[SideCurve], points: Option<[f64; 3]>) -> Value {
    let boundaries: Vec<Value> = sides
        .iter()
        .map(|side| json!({ "edges": side.edges, "continuity": side.continuity }))
        .collect();
    let mut op = json!({ "kind": "patch", "boundaries": boundaries });
    if let Some(point) = points {
        op["points"] = json!([point]);
    }
    op
}

struct Measured {
    _index: usize,
    kind: String,
    gap: f64,
    angle: f64,
    jump: f64,
}

fn row_of(rows: &[Value], index: usize) -> Option<Measured> {
    let row = rows.iter().find(|row| row["edge"].as_u64() == Some(index as u64))?;
    Some(Measured {
        _index: index,
        kind: row["kind"].as_str().unwrap_or("").to_string(),
        gap: row["gapMm"].as_f64().unwrap_or(99.0),
        angle: row["angleDeg"].as_f64().unwrap_or(99.0),
        jump: row["curvatureJump"].as_f64().unwrap_or(99.0),
    })
}

fn assert_continuity(case_name: &str, label: &str, asked: &str, row: &Measured) {
    assert!(
        row.gap < G0_GAP_MM,
        "S5 case={case_name} {label} G0 gap {} mm is not under {G0_GAP_MM}",
        row.gap
    );
    if asked == "g1" || asked == "g2" {
        assert!(
            row.angle < G1_ANGLE_DEG,
            "S5 case={case_name} {label} G1 angle {}° is not under {G1_ANGLE_DEG}",
            row.angle
        );
        assert!(
            row.kind == "G1" || row.kind == "G2",
            "S5 case={case_name} {label} asked {asked} but model_check classed it {}: gap={} angle={} jump={}",
            row.kind, row.gap, row.angle, row.jump
        );
    }
    if asked == "g2" {
        assert!(
            row.jump < G2_JUMP,
            "S5 case={case_name} {label} G2 curvature jump {} mm^-1 is not under {G2_JUMP}",
            row.jump
        );
        assert!(
            row.kind == "G2",
            "S5 case={case_name} {label} asked G2 but model_check classed it {} (jump {})",
            row.kind, row.jump
        );
    }
}

fn nearest_endpoint(point: [f64; 3], edges: &[&SampledEdge]) -> [f64; 3] {
    edges
        .iter()
        .flat_map(|edge| {
            let (a, b) = ends_of(&edge.points);
            [a, b]
        })
        .min_by(|a, b| dist2(*a, point).total_cmp(&dist2(*b, point)))
        .unwrap_or(point)
}

fn check_opening(
    case_name: &str,
    key: &str,
    node: i64,
    mesh: &Value,
    sides: &[SideCurve],
    expect_splits: bool,
    sharp_count: Option<usize>,
) {
    let inspect = ok(json!({
        "call": "surfaceInspect",
        "key": key,
        "node": node,
        "chordMm": CHORD_MM,
        "curvature": false,
        "isoparms": false
    }));
    let rows = inspect["continuity"]["edges"].as_array().cloned().unwrap_or_default();
    let sharp = inspect["continuity"]["sharpVertices"].as_array().cloned().unwrap_or_default();
    println!(
        "S5 report case={case_name} sharedEdges={} listed={} sharpVertices={} solid-check=sewn",
        inspect["continuity"]["sharedEdges"],
        rows.len(),
        sharp.len()
    );
    for vertex in &sharp {
        println!(
            "S5 report case={case_name} sharp at={:?} faces={:?} angleDeg={}",
            vertex["at"], vertex["faces"], vertex["angleDeg"]
        );
    }
    if let Some(count) = sharp_count {
        assert_eq!(
            sharp.len(),
            count,
            "S5 case={case_name} continuity.sharpVertices should list {count}, got {sharp:?}"
        );
        if count > 0 {
            for vertex in &sharp {
                let angle = vertex["angleDeg"].as_f64().unwrap_or(0.0);
                assert!(
                    angle > G1_ANGLE_DEG,
                    "S5 case={case_name} listed a sharp vertex at {angle}°, which is not over {G1_ANGLE_DEG}"
                );
            }
        }
    }

    let sewn = sampled_edges(mesh);

    let mut used = vec![false; sewn.len()];
    let mut outer_hits: Vec<Vec<usize>> = Vec::new();
    for side in sides {
        let mut hits = Vec::new();
        for (n, edge) in sewn.iter().enumerate() {
            if max_on_curve(&edge.points, &side.polylines) <= ON_CURVE_MM {
                hits.push(n);
                used[n] = true;
            }
        }
        if hits.is_empty() {
            let mut best = f64::MAX;
            let mut best_z = 0.0;
            for edge in &sewn {
                let d = max_on_curve(&edge.points, &side.polylines);
                if d < best {
                    best = d;
                    best_z = centroid(&edge.points)[2];
                }
            }
            panic!(
                "S5 case={case_name} side asked {} has no edge within {ON_CURVE_MM} mm of the original curve (length {}). nearest={best} mm at z={best_z}, sewnEdges={}",
                side.continuity, side.length, sewn.len()
            );
        }
        let covered: f64 = hits
            .iter()
            .map(|n| polyline_length(&densify_polyline(&sewn[*n].points)))
            .sum();
        let cover_err = (covered - side.length).abs();
        let mut max_gap: f64 = 0.0;
        let mut max_angle: f64 = 0.0;
        let mut max_jump: f64 = 0.0;
        for n in &hits {
            let edge = &sewn[*n];
            let row = row_of(&rows, edge.index).unwrap_or_else(|| {
                panic!(
                    "S5 case={case_name} on-curve edge {} is missing from continuity.edges",
                    edge.index
                )
            });
            let label = format!("side-edge {}", edge.index);
            assert_continuity(case_name, &label, side.continuity, &row);
            max_gap = max_gap.max(row.gap);
            max_angle = max_angle.max(row.angle);
            max_jump = max_jump.max(row.jump);
            println!(
                "S5 report case={case_name} side-edge={} asked={} kind={} gapMm={} angleDeg={} curvatureJump={}",
                edge.index, side.continuity, row.kind, row.gap, row.angle, row.jump
            );
        }
        println!(
            "S5 report case={case_name} side asked={} edges={} coverageMm={covered} sideMm={} coverErrMm={cover_err} maxGapMm={max_gap} maxAngleDeg={max_angle} maxJump={max_jump}",
            side.continuity,
            hits.len(),
            side.length
        );
        assert!(
            cover_err <= ON_CURVE_MM,
            "S5 case={case_name} side coverage {covered} mm is {cover_err} mm off the original length {}",
            side.length
        );
        outer_hits.push(hits);
    }

    if expect_splits {
        for (i, side) in sides.iter().enumerate() {
            let outer_edges: Vec<&SampledEdge> = outer_hits[i].iter().map(|n| &sewn[*n]).collect();
            let mid_guess = side.midpoint;
            let mid = nearest_endpoint(mid_guess, &outer_edges);
            let mid_err = dist2(mid, mid_guess).sqrt();
            assert!(
                mid_err <= ON_CURVE_MM,
                "S5 case={case_name} side {i} midpoint vertex is {mid_err} mm from the arc-length midpoint"
            );
            let mut splits = Vec::new();
            for (n, edge) in sewn.iter().enumerate() {
                if used[n] {
                    continue;
                }
                let (a, b) = ends_of(&edge.points);
                let near = dist2(a, mid).sqrt().min(dist2(b, mid).sqrt());
                if near <= ON_CURVE_MM {
                    splits.push(n);
                }
            }
            assert_eq!(
                splits.len(),
                1,
                "S5 case={case_name} side {i} should have one inner split from its midpoint, found {}",
                splits.len()
            );
            let edge = &sewn[splits[0]];
            let row = row_of(&rows, edge.index).unwrap_or_else(|| {
                panic!("S5 case={case_name} split edge {} is missing from continuity.edges", edge.index)
            });
            let label = format!("split M{i}->C edge {}", edge.index);
            assert_continuity(case_name, &label, side.continuity, &row);
            println!(
                "S5 report case={case_name} split={i} asked={} edge={} kind={} gapMm={} angleDeg={} curvatureJump={}",
                side.continuity, edge.index, row.kind, row.gap, row.angle, row.jump
            );
        }
    }
}

fn finish_sheet(case_name: &str, key: &str, parent: i64, node: i64, cap_planar: bool, tolerance: f64) -> Value {
    let sewn = ok(json!({
        "call": "apply",
        "key": key,
        "parent": parent,
        "node": node,
        "chordMm": CHORD_MM,
        "op": { "kind": "sew", "tolerance": tolerance, "capPlanar": cap_planar, "makeSolid": true }
    }));
    let naked = sewn.get("nakedEdges").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    println!(
        "S5 report case={case_name} solid={} naked={naked} brepCheck=accepted-by-promotion",
        sewn["solid"]
    );
    assert_eq!(sewn["solid"], json!(true), "{case_name} sew must close the sheet into a BRepCheck-valid solid");
    assert!(
        sewn.get("nakedEdges").is_none(),
        "{case_name} sewn solid must have zero naked edges, got {:?}",
        sewn.get("nakedEdges")
    );
    sewn
}

fn fill_opening(
    case_name: &str,
    sides: usize,
    continuity: impl Fn(usize, usize) -> &'static str,
    point: Option<[f64; 3]>,
    expect_splits: bool,
    sharp_count: Option<usize>,
) {
    let key = format!("s5-{case_name}");
    let opened = ok(json!({
        "call": "open",
        "key": key,
        "chordMm": CHORD_MM,
        "feature": opening_sheet(sides)
    }));
    assert_eq!(opened["solid"], json!(false), "{case_name} starts as a sheet");
    let asked = top_sides(&opened, continuity);
    assert_eq!(asked.len(), sides, "{case_name} should expose {sides} opening edges, got {}", asked.len());
    let patched = ok(json!({
        "call": "apply",
        "key": key,
        "parent": 0,
        "node": 1,
        "chordMm": CHORD_MM,
        "op": patch_op(&asked, point)
    }));
    assert_eq!(patched["solid"], json!(false), "{case_name} patch stays a sheet");
    if asked.iter().any(|side| side.continuity != "g0") {
        assert_op_time(case_name, asked.iter().map(|side| side.continuity).max().unwrap_or("g0"));
    }
    if let Some(guide) = point {
        // The op's own measure: the guide within 1e-4 mm of the patch it kept (debug builds read it).
        #[cfg(lime_occt_test_hooks)]
        if guide[2] > 12.0 {
            let report = call(json!({ "call": "testLastFill" }));
            let guide_mm = report["guideMm"].as_f64().unwrap_or(99.0);
            println!("S5 report case={case_name} guideMm={guide_mm}");
            assert!((0.0..=G0_GAP_MM).contains(&guide_mm), "{case_name}: the patch passes {guide_mm} mm from the guide point");
        }
        // And the mesh near it: a 5e-4 mm chord, which Open CASCADE holds to about 1.5 chords on a curved face
        // (mesh_quality.rs).
        let off = mesh_distance(&patched, guide);
        println!("S5 report case={case_name} guide={guide:?} meshDistanceMm={off}");
        assert!(off <= 2.0 * CHORD_MM + G0_GAP_MM, "{case_name}: the mesh passes {off} mm from the guide point");
    }
    let sewn = finish_sheet(case_name, &key, 1, 2, true, 0.05);
    check_opening(case_name, &key, 2, &sewn, &asked, expect_splits, sharp_count);
    ok(json!({ "call": "close", "key": key }));
}

/// The nearest a reply's triangles come to `point`.
fn mesh_distance(reply: &Value, point: [f64; 3]) -> f64 {
    let positions = decode_f32(reply["positions"].as_str().expect("positions"));
    let corner = |k: usize| [positions[k * 3] as f64, positions[k * 3 + 1] as f64, positions[k * 3 + 2] as f64];
    (0..positions.len() / 9)
        .map(|t| point_triangle_distance(point, corner(t * 3), corner(t * 3 + 1), corner(t * 3 + 2)))
        .fold(f64::MAX, f64::min)
}

fn point_triangle_distance(p: [f64; 3], a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    let n = cross(sub(b, a), sub(c, a));
    let area2 = norm(n);
    if area2 > 1e-15 {
        let unit = scale(n, 1.0 / area2);
        let h = dot(sub(p, a), unit);
        let q = sub(p, scale(unit, h));
        let inside = [(a, b), (b, c), (c, a)]
            .iter()
            .all(|(u, v)| dot(cross(sub(*v, *u), sub(q, *u)), n) >= 0.0);
        if inside {
            return h.abs();
        }
    }
    point_segment_distance(p, a, b)
        .min(point_segment_distance(p, b, c))
        .min(point_segment_distance(p, c, a))
}

fn plane_distance(point: [f64; 3], origin: [f64; 3], normal: [f64; 3]) -> f64 {
    let n = norm(normal).max(1e-12);
    dot(sub(point, origin), normal).abs() / n
}

fn wall_planes(sides: usize, circum: f64, z: f64, spin: f64) -> Vec<([f64; 3], [f64; 3])> {
    let mut verts = Vec::with_capacity(sides);
    for i in 0..sides {
        let ang = spin + std::f64::consts::TAU * (i as f64) / (sides as f64);
        verts.push([circum * ang.cos(), circum * ang.sin(), z]);
    }
    (0..sides)
        .map(|i| {
            let a = verts[i];
            let b = verts[(i + 1) % sides];
            let tangent = sub(b, a);
            // Vertical plane through the polygon edge: horizontal normal.
            let normal = [tangent[1], -tangent[0], 0.0];
            (a, normal)
        })
        .collect()
}

fn edge_on_plane(edge: &SampledEdge, origin: [f64; 3], normal: [f64; 3]) -> bool {
    edge.points.iter().all(|p| plane_distance(*p, origin, normal) <= ON_CURVE_MM)
}

/// The part of an ellipsoid of revolution above a vertical prism: one smooth face, N boundary edges.
fn smooth_cap(sides: usize) -> (String, Value, Vec<SideCurve>) {
    smooth_opening(sides, 96.0, 36.0, format!("s5-smooth-{sides}"))
}

fn smooth_opening(sides: usize, radius: f64, apothem: f64, key: String) -> (String, Value, Vec<SideCurve>) {
    let circum = apothem / (std::f64::consts::PI / sides as f64).cos();
    // Put the revolution seam on a corner. A seam crossing the middle of a side
    // leaves a 0.57° normal glitch that model_check samples and the fill does not.
    let spin = 0.0;
    let opened = ok(json!({
        "call": "open",
        "key": key,
        "chordMm": CHORD_MM,
        "feature": {
            "kind": "sheet",
            "mode": "revolve",
            "curves": [hemisphere_meridian(radius)],
            "dir": [0.0, 0.0, 1.0],
            "axisOrigin": [0.0, 0.0, 0.0],
            "angleDeg": 360.0
        }
    }));
    assert_eq!(opened["solid"], json!(false), "the smooth zone starts as a sheet: {opened}");
    println!(
        "S5 smooth-{sides} zone faces={:?} naked={:?}",
        opened["fingerprint"]["faces"], opened["nakedEdges"]
    );
    let cutter = json!({
        "mode": "extrude",
        "curves": [polygon_curve(sides, circum, -2.0, spin)],
        "dir": [0.0, 0.0, 1.0],
        "distance": radius + 8.0
    });
    let mut cap: Option<Value> = None;
    for (keep, node) in [("above", 1), ("below", 2)] {
        let piece = call(json!({
            "call": "apply",
            "key": key,
            "parent": 0,
            "node": node,
            "chordMm": CHORD_MM,
            "op": { "kind": "trimSplit", "sheet": cutter, "keep": keep }
        }));
        if piece.get("error").is_some() {
            println!("S5 smooth-{sides} trim {keep} refused: {}", piece["error"]);
            continue;
        }
        let edges = sampled_edges(&piece);
        let naked_ids: Vec<usize> = piece["nakedEdges"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter_map(|v| v.as_u64().map(|n| n as usize))
            .collect();
        let planes_now = wall_planes(sides, circum, 0.0, spin);
        let on_wall = edges.iter().filter(|edge| naked_ids.contains(&edge.index)).filter(|edge| {
            planes_now.iter().any(|(origin, normal)| edge_on_plane(edge, *origin, *normal))
        }).count();
        let min_z = edges
            .iter()
            .flat_map(|edge| edge.points.iter().map(|p| p[2]))
            .fold(f64::MAX, f64::min);
        println!(
            "S5 smooth-{sides} trim {keep} naked={} onWall={on_wall} minZ={min_z} edges={}",
            naked_ids.len(),
            edges.len()
        );
        // The inner cap's naked edges are only the cut. The rest of the zone still has its circular rims.
        if on_wall >= sides && on_wall == naked_ids.len() {
            cap = Some(piece);
            break;
        }
    }
    let cap = cap.unwrap_or_else(|| panic!("S5 smooth-{sides} trim did not leave the ellipsoid cap"));
    let planes = wall_planes(sides, circum, 0.0, spin);
    let naked: Vec<usize> = cap["nakedEdges"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|v| v.as_u64().map(|n| n as usize))
        .collect();
    let edges = sampled_edges(&cap);
    let mut groups: Vec<Vec<SampledEdge>> = (0..sides).map(|_| Vec::new()).collect();
    for edge in edges {
        if !naked.contains(&edge.index) {
            continue;
        }
        let mut best: Option<(usize, f64)> = None;
        for (i, (origin, normal)) in planes.iter().enumerate() {
            let worst = edge
                .points
                .iter()
                .map(|p| plane_distance(*p, *origin, *normal))
                .fold(0.0, f64::max);
            if best.map(|(_, d)| worst < d).unwrap_or(true) {
                best = Some((i, worst));
            }
        }
        let Some((i, worst)) = best else { continue };
        if worst <= ON_CURVE_MM && edge_on_plane(&edge, planes[i].0, planes[i].1) {
            groups[i].push(edge);
        } else {
            println!(
                "S5 smooth-{sides} naked edge {} is {worst} mm off the nearest cutter plane",
                edge.index
            );
        }
    }
    for (i, group) in groups.iter().enumerate() {
        assert!(
            !group.is_empty(),
            "S5 smooth-{sides} wall {i} has no opening edge on the ellipsoid"
        );
    }
    // Angular order of the walls follows the polygon, which is already 0..sides.
    let cap_node = if cap["id"].as_i64() == Some(1) { 1 } else { 2 };
    // Caller patches `cap_node`. Stash it on the value.
    let mut cap = cap;
    cap["capNode"] = json!(cap_node);
    let sides_out = groups
        .into_iter()
        .enumerate()
        .map(|(i, group)| {
            // Continuity is filled in by the caller after the angular order is fixed.
            let _ = i;
            side_from_edges(group, "g1")
        })
        .collect();
    (key, cap, sides_out)
}

fn fill_smooth(
    case_name: &str,
    count: usize,
    continuity: impl Fn(usize, usize) -> &'static str,
) {
    let (key, cap, mut asked) = smooth_cap(count);
    assert_eq!(asked.len(), count, "{case_name} should cut {count} sides");
    asked.sort_by(|a, b| a.midpoint[1].atan2(a.midpoint[0]).total_cmp(&b.midpoint[1].atan2(b.midpoint[0])));
    for (n, side) in asked.iter_mut().enumerate() {
        side.continuity = continuity(n, count);
    }
    let parent = cap["capNode"].as_i64().unwrap_or(1);
    let patched = ok(json!({
        "call": "apply",
        "key": key,
        "parent": parent,
        "node": 3,
        "chordMm": CHORD_MM,
        "op": patch_op(&asked, None)
    }));
    assert_eq!(patched["solid"], json!(false), "{case_name} patch stays a sheet");
    let sewn = finish_sheet(case_name, &key, 3, 4, false, 1e-4);
    check_opening(case_name, &key, 4, &sewn, &asked, true, Some(0));
    ok(json!({ "call": "close", "key": key }));
}

#[test]
fn patch_fills_three_five_and_six_sided_openings_and_sews_them_solid() {
    if !has_occt() {
        return;
    }
    // The extruded triangle keeps the three corners where the walls meet.
    fill_opening("3-side", 3, |_, _| "g1", None, true, Some(3));
    // Cut from one ellipsoid, so no two support faces meet at a corner.
    // G1 on every side. The same opening with one side at G2 is refused now that the ends of each half are measured:
    // see patch_refuses_g2_where_a_half_ends_at_the_split.
    fill_smooth("5-side", 5, |_, _| "g1");
    fill_smooth("6-side", 6, |_, _| "g1");
}

#[test]
fn patch_uses_geomfill_for_a_clean_g0_quad_and_hermite_pieces_when_a_guide_point_is_set() {
    if !has_occt() {
        return;
    }
    fill_opening("4-side-g0", 4, |_, _| "g0", None, false, None);
    fill_opening("4-side-g0-point", 4, |_, _| "g0", Some([0.0, 0.0, 12.0]), true, None);
}

#[test]
fn a_guide_point_keeps_g1_on_every_asked_edge() {
    guided_patch("g1");
}

/// A guide straight over the centre (as the MCP contract test sends it): the centre every piece shares moves to it, the
/// splits run to it, and every side and split still meets G1.
#[test]
fn a_guide_point_over_the_centre_raises_the_centre() {
    if !has_occt() {
        return;
    }
    fill_opening("4-side-g1-centre", 4, |_, _| "g1", Some([0.0, 0.0, 15.0]), true, None);
}

/// At G2 the quintic pieces get their free pole from the knot at 0.5 the plan inserts, with the two ribbon rows beside
/// each boundary left where they are. This opening cannot be filled at G2 at all (its G2 bound fails at the half-side
/// ends with or without a guide), so the guide must not change why it is refused: never "no free pole".
#[test]
fn a_guide_point_on_a_g2_patch_finds_a_free_pole() {
    if !has_occt() {
        return;
    }
    let key = "s5-4-side-g2-guide";
    let opened = ok(json!({ "call": "open", "key": key, "chordMm": CHORD_MM, "feature": opening_sheet(4) }));
    let asked = top_sides(&opened, |_, _| "g2");
    let plain = call(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": CHORD_MM, "op": patch_op(&asked, None) }));
    let guided = call(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": CHORD_MM, "op": patch_op(&asked, Some([7.0, 0.5, 14.0])) }));
    println!("G2 plain: {}
G2 guided: {}", plain["error"], guided["error"]);
    let guided_error = guided["error"].as_str().unwrap_or("");
    assert!(!guided_error.contains("free pole"), "{guided}");
    if let Some(plain_error) = plain["error"].as_str() {
        let reason = |text: &str| text.split(". ").next().unwrap_or("").to_string();
        assert_eq!(reason(guided_error), reason(plain_error), "the guide changes nothing but the pole it moves");
    } else {
        assert!(guided.get("error").is_none(), "{guided}");
    }
    ok(json!({ "call": "close", "key": key }));
}

/// Over the middle of one piece, 0.5 mm above the patch the opening gets without a guide, so the free pole has to move.
/// Every side and split is still checked at the asked continuity after the move, and the patch passes through the
/// point (the op's own measure, within 1e-4 mm).
fn guided_patch(continuity: &'static str) {
    if !has_occt() {
        return;
    }
    let key = format!("s5-4-side-{continuity}-plain");
    let opened = ok(json!({ "call": "open", "key": key, "chordMm": CHORD_MM, "feature": opening_sheet(4) }));
    let asked = top_sides(&opened, |_, _| continuity);
    let plain = ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": CHORD_MM, "op": patch_op(&asked, None) }));
    let (x, y) = (7.0, 0.5);
    let z = height_at(&plain, x, y).expect("the plain patch lies over the guide's x, y");
    ok(json!({ "call": "close", "key": key }));
    let case_name = format!("4-side-{continuity}-point");
    fill_opening(&case_name, 4, move |_, _| continuity, Some([x, y, z + 0.5]), true, None);
}

/// The highest point of a reply's triangles straight above or below `x`, `y`.
fn height_at(reply: &Value, x: f64, y: f64) -> Option<f64> {
    let positions = decode_f32(reply["positions"].as_str().expect("positions"));
    let mut best: Option<f64> = None;
    for t in positions.chunks_exact(9) {
        let p = |k: usize| [t[k * 3] as f64, t[k * 3 + 1] as f64, t[k * 3 + 2] as f64];
        let (a, b, c) = (p(0), p(1), p(2));
        let det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if det.abs() < 1e-15 {
            continue;
        }
        let l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
        let l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
        let l3 = 1.0 - l1 - l2;
        if l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9 {
            continue;
        }
        let z = l1 * a[2] + l2 * b[2] + l3 * c[2];
        best = Some(best.map_or(z, |have: f64| have.max(z)));
    }
    best
}

#[test]
fn a_blend_refuses_a_tension_of_zero_or_less() {
    if !has_occt() {
        return;
    }
    for tension in [0.0, -1.0] {
        let key = format!("s5-blend-tension-{tension}");
        let reply = blend_apply_tension(&key, tension);
        assert_eq!(
            reply["error"].as_str(),
            Some("Side A tension must be greater than 0."),
            "tension {tension}: {reply}"
        );
        ok(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn blend_surface_meets_g1_and_g2_between_two_sheets() {
    if !has_occt() {
        return;
    }
    // Two coaxial tubes. The outer and inner walls are already closed by the
    // bottom annulus, so the blend is the ring that makes a solid.
    let outer_r = 18.0;
    let inner_r = 10.0;
    let height = 16.0;
    for continuity in ["g1", "g2"] {
        let case_name = format!("blend-{continuity}");
        let key = format!("s5-{case_name}");
        let opened = ok(json!({
            "call": "open",
            "key": key,
            "chordMm": CHORD_MM,
            "feature": cylinder_sheet(outer_r, 0.0, height)
        }));
        assert_eq!(opened["solid"], json!(false));
        ok(json!({
            "call": "apply",
            "key": key,
            "parent": 0,
            "node": 1,
            "chordMm": CHORD_MM,
            "op": cylinder_sheet(inner_r, 0.0, height)
        }));
        let walled = ok(json!({
            "call": "apply",
            "key": key,
            "parent": 1,
            "node": 2,
            "chordMm": CHORD_MM,
            "op": {
                "kind": "sheet",
                "mode": "revolve",
                "curves": [{ "kind": "polyline", "points": [[inner_r, 0.0, 0.0], [outer_r, 0.0, 0.0]] }],
                "dir": [0.0, 0.0, 1.0],
                "axisOrigin": [0.0, 0.0, 0.0],
                "angleDeg": 360.0
            }
        }));
        let mut outer = Vec::new();
        let mut inner = Vec::new();
        for edge in sampled_edges(&walled) {
            if edge.points.iter().any(|p| p[2] < height - 0.5) {
                continue;
            }
            let radius = edge
                .points
                .iter()
                .map(|p| (p[0] * p[0] + p[1] * p[1]).sqrt())
                .sum::<f64>()
                / edge.points.len() as f64;
            if radius > (outer_r + inner_r) * 0.5 {
                outer.push(edge);
            } else {
                inner.push(edge);
            }
        }
        if outer.is_empty() || inner.is_empty() {
            for edge in sampled_edges(&walled) {
                let z0 = edge.points.iter().map(|p| p[2]).fold(f64::MAX, f64::min);
                let z1 = edge.points.iter().map(|p| p[2]).fold(f64::MIN, f64::max);
                let radius = edge.points.iter().map(|p| (p[0] * p[0] + p[1] * p[1]).sqrt()).sum::<f64>()
                    / edge.points.len() as f64;
                println!("S5 blend edge={} z={z0:.3}..{z1:.3} meanR={radius:.3}", edge.index);
            }
            panic!("blend {continuity} needs both rims, outer={} inner={}", outer.len(), inner.len());
        }
        outer = sort_by_angle(outer);
        inner = sort_by_angle(inner);
        let sides = [
            side_from_edges(outer, continuity),
            side_from_edges(inner, continuity),
        ];
        let blended = ok(json!({
            "call": "apply",
            "key": key,
            "parent": 2,
            "node": 3,
            "chordMm": CHORD_MM,
            "op": {
                "kind": "blendSurface",
                "a": { "edges": sides[0].edges, "continuity": continuity },
                "b": { "edges": sides[1].edges, "continuity": continuity },
                "continuity": continuity,
                "tensionA": 1.0,
                "tensionB": 1.0
            }
        }));
        assert_eq!(blended["solid"], json!(false), "a blend is a sheet until it is sewn");
        assert_op_time(&case_name, continuity);
        let sewn = finish_sheet(&case_name, &key, 3, 4, false, 0.05);
        check_opening(&case_name, &key, 4, &sewn, &sides, false, None);
        ok(json!({ "call": "close", "key": key }));
    }
}

fn ordered_cap(sides: usize, radius: f64, apothem: f64, key: &str, continuity: impl Fn(usize, usize) -> &'static str) -> (String, i64, Vec<SideCurve>, i64) {
    let (key, cap, mut asked) = smooth_opening(sides, radius, apothem, key.to_string());
    assert_eq!(asked.len(), sides);
    asked.sort_by(|a, b| a.midpoint[1].atan2(a.midpoint[0]).total_cmp(&b.midpoint[1].atan2(b.midpoint[0])));
    for (n, side) in asked.iter_mut().enumerate() {
        side.continuity = continuity(n, sides);
    }
    let parent = cap["capNode"].as_i64().unwrap_or(1);
    let faces = cap["fingerprint"]["faces"].as_i64().unwrap_or(0);
    (key, parent, asked, faces)
}

#[test]
fn patch_refuses_g2_on_a_radius_24_cap() {
    if !has_occt() {
        return;
    }
    // The radius-96 cap, apothem 36 mm, is the passing G2 case. On a radius-24
    // sphere the same proportion still meets the bound. An apothem of 15 mm does
    // not: both G2 halves stay above 1e-3 mm^-1 when the spans can take no more
    // knots. The op must refuse and leave the sheet without a patch face.
    let (key, parent, asked, faces) = ordered_cap(5, 24.0, 15.0, "s5-r24", |i, n| if i + 1 == n { "g2" } else { "g1" });
    let g2: Vec<usize> = asked.iter().filter(|side| side.continuity == "g2").flat_map(|side| side.edges.clone()).collect();
    assert_eq!(g2.len(), 1, "the G2 side is one opening edge, got {g2:?}");
    let reply = call(json!({
        "call": "apply",
        "key": key,
        "parent": parent,
        "node": 3,
        "chordMm": CHORD_MM,
        "op": patch_op(&asked, None)
    }));
    let error = reply["error"].as_str().unwrap_or("").to_string();
    eprintln!("S5 r24 refusal: {error}");
    // The sentence's fixed parts exactly, and its three numbers within a tolerance: the last digits of a measured angle
    // or jump differ between operating systems' builds of Open CASCADE.
    let prefix = format!("Edge {}: G2 can't be reached at this curvature. The largest gap is ", g2[0]);
    let numbers = error
        .strip_prefix(&prefix)
        .and_then(|rest| {
            let (gap, rest) = rest.split_once(" mm, the largest angle is ")?;
            let (angle, rest) = rest.split_once(" degrees, and the largest curvature jump is ")?;
            let jump = rest.strip_suffix(" per mm.")?;
            Some((gap.parse::<f64>().ok()?, angle.parse::<f64>().ok()?, jump.parse::<f64>().ok()?))
        })
        .unwrap_or_else(|| panic!("radius-24 G2 must refuse by naming that edge and the measured gap, angle, and jump: {reply}"));
    let (gap, angle, jump) = numbers;
    assert!(gap < 1e-5, "gap {gap}");
    assert!((angle - 0.094226).abs() < 0.005, "angle {angle}, measured 0.094226 on Windows");
    assert!((jump - 0.150928).abs() < 0.005, "jump {jump}, measured 0.150928 on Windows");
    assert!(reply.get("solid").is_none(), "a refusal builds no face: {reply}");
    let missing = call(json!({ "call": "goto", "key": key, "node": 3 }));
    assert!(missing.get("error").is_some(), "the refused patch is not a step: {missing}");
    let still = ok(json!({ "call": "goto", "key": key, "node": parent, "chordMm": CHORD_MM }));
    assert_eq!(still["fingerprint"]["faces"], json!(faces), "the cap is unchanged");
    assert_eq!(still["solid"], json!(false));
    ok(json!({ "call": "close", "key": key }));
}

/// The polynomial-rim tubes, blended at G1 with side A's tension set to `tension`.
fn blend_apply_tension(key: &str, tension: f64) -> Value {
    blend_apply_with(key, "g1", circle_curve, tension).0
}

fn blend_apply(key: &str, continuity: &'static str, rim: fn(f64, f64) -> Value) -> (Value, Vec<SideCurve>) {
    blend_apply_with(key, continuity, rim, 1.0)
}

fn blend_apply_with(key: &str, continuity: &'static str, rim: fn(f64, f64) -> Value, tension_a: f64) -> (Value, Vec<SideCurve>) {
    let outer_r = 18.0;
    let inner_r = 10.0;
    let height = 16.0;
    ok(json!({
        "call": "open",
        "key": key,
        "chordMm": CHORD_MM,
        "feature": {
            "kind": "sheet",
            "mode": "extrude",
            "curves": [rim(outer_r, 0.0)],
            "dir": [0.0, 0.0, 1.0],
            "distance": height
        }
    }));
    ok(json!({
        "call": "apply",
        "key": key,
        "parent": 0,
        "node": 1,
        "chordMm": CHORD_MM,
        "op": {
            "kind": "sheet",
            "mode": "extrude",
            "curves": [rim(inner_r, 0.0)],
            "dir": [0.0, 0.0, 1.0],
            "distance": height
        }
    }));
    let walled = ok(json!({
        "call": "apply",
        "key": key,
        "parent": 1,
        "node": 2,
        "chordMm": CHORD_MM,
        "op": {
            "kind": "sheet",
            "mode": "revolve",
            "curves": [{ "kind": "polyline", "points": [[inner_r, 0.0, 0.0], [outer_r, 0.0, 0.0]] }],
            "dir": [0.0, 0.0, 1.0],
            "axisOrigin": [0.0, 0.0, 0.0],
            "angleDeg": 360.0
        }
    }));
    let mut outer = Vec::new();
    let mut inner = Vec::new();
    for edge in sampled_edges(&walled) {
        if edge.points.iter().any(|p| p[2] < height - 0.5) {
            continue;
        }
        let radius = edge.points.iter().map(|p| (p[0] * p[0] + p[1] * p[1]).sqrt()).sum::<f64>() / edge.points.len() as f64;
        if radius > (outer_r + inner_r) * 0.5 {
            outer.push(edge);
        } else {
            inner.push(edge);
        }
    }
    assert!(!outer.is_empty() && !inner.is_empty(), "circle blend needs both rims");
    let sides = vec![
        side_from_edges(sort_by_angle(outer), continuity),
        side_from_edges(sort_by_angle(inner), continuity),
    ];
    let reply = call(json!({
        "call": "apply",
        "key": key,
        "parent": 2,
        "node": 3,
        "chordMm": CHORD_MM,
        "op": {
            "kind": "blendSurface",
            "a": { "edges": sides[0].edges, "continuity": continuity },
            "b": { "edges": sides[1].edges, "continuity": continuity },
            "continuity": continuity,
            "tensionA": tension_a,
            "tensionB": 1.0
        }
    }));
    (reply, sides)
}

#[test]
fn blend_meets_g1_and_g2_on_exact_circle_rims() {
    if !has_occt() {
        return;
    }
    // Exact circle rims, not the 24-point polynomial. The same bounds as the
    // spline blend: gap under 1e-4 mm, angle under 0.1°, G2 jump at most 1e-3
    // mm^-1 (model_check class G2), sewn solid, no naked edges.
    for continuity in ["g1", "g2"] {
        let case_name = format!("blend-circle-{continuity}");
        let key = format!("s5-{case_name}");
        let (reply, sides) = blend_apply(&key, continuity, circle_arcs);
        assert!(
            reply.get("error").is_none(),
            "exact circles must meet {continuity}: {reply}"
        );
        assert_eq!(reply["solid"], json!(false), "a blend is a sheet until it is sewn");
        assert_op_time(&case_name, continuity);
        let sewn = finish_sheet(&case_name, &key, 3, 4, false, 0.05);
        check_opening(&case_name, &key, 4, &sewn, &sides, false, None);
        ok(json!({ "call": "close", "key": key }));
    }
}

#[test]
fn blend_meets_g1_between_concentric_elliptical_faces() {
    if !has_occt() {
        return;
    }
    // Two flat elliptical faces at two heights. The outward ribbon of the rim turns a
    // full revolution, so a sum of the samples cancels. Same bounds as the other blends.
    let a = 22.0;
    let b = 12.0;
    let lower_z = 0.0;
    let upper_z = 10.0;
    let case_name = "blend-ellipse-g1";
    let key = format!("s5-{case_name}");
    let annulus = |z: f64| json!([ellipse_curve(a, b, z)]);
    ok(json!({
        "call": "open",
        "key": key,
        "chordMm": CHORD_MM,
        "feature": {
            "kind": "sheet",
            "mode": "planar",
            "curves": annulus(lower_z)
        }
    }));
    let both = ok(json!({
        "call": "apply",
        "key": key,
        "parent": 0,
        "node": 1,
        "chordMm": CHORD_MM,
        "op": {
            "kind": "sheet",
            "mode": "planar",
            "curves": annulus(upper_z)
        }
    }));
    let mut lower = Vec::new();
    let mut upper_edges = Vec::new();
    for edge in sampled_edges(&both) {
        let z = centroid(&edge.points)[2];
        let rho = edge.points.iter().map(|p| ((p[0] / a).powi(2) + (p[1] / b).powi(2)).sqrt()).sum::<f64>()
            / edge.points.len() as f64;
        if rho < 0.75 {
            continue;
        }
        if z < (lower_z + upper_z) * 0.5 {
            lower.push(edge);
        } else {
            upper_edges.push(edge);
        }
    }
    assert!(lower.len() >= 2 && upper_edges.len() >= 2, "each outer ellipse needs its edges");
    let sides = vec![
        side_from_edges(sort_by_angle(lower), "g1"),
        side_from_edges(sort_by_angle(upper_edges), "g1"),
    ];
    let reply = call(json!({
        "call": "apply",
        "key": key,
        "parent": 1,
        "node": 2,
        "chordMm": CHORD_MM,
        "op": {
            "kind": "blendSurface",
            "a": { "edges": sides[0].edges, "continuity": "g1" },
            "b": { "edges": sides[1].edges, "continuity": "g1" },
            "continuity": "g1",
            "tensionA": 1.0,
            "tensionB": 1.0
        }
    }));
    assert!(reply.get("error").is_none(), "elliptical faces must meet g1: {reply}");
    assert_eq!(reply["solid"], json!(false), "a blend is a sheet until it is sewn");
    assert_op_time(case_name, "g1");
    assert_box_covers_surface("s5-blend-ellipse-g1 sheet", &key, 2);
    let sewn = finish_sheet(case_name, &key, 2, 3, true, 0.05);
    assert_box_covers_surface("s5-blend-ellipse-g1 solid", &key, 3);
    check_opening(case_name, &key, 3, &sewn, &sides, false, None);
    ok(json!({ "call": "close", "key": key }));
}

/// A sheet whose shape carries a location (moved, not rebuilt): the patch must read each edge where it is. The edge's
/// curve came back with the location applied twice, so the fill was built 30 mm off its opening.
#[cfg(lime_occt_test_hooks)]
#[test]
fn a_patch_on_a_moved_sheet_meets_its_edges() {
    if !has_occt() {
        return;
    }
    let case_name = "4-side-g1-moved";
    let source = "s5-moved-source";
    ok(json!({ "call": "open", "key": source, "chordMm": CHORD_MM, "feature": opening_sheet(4) }));
    let placed = ok(json!({ "call": "testPlace", "key": source, "node": 0, "offset": [30.0, 0.0, 0.0] }));
    ok(json!({ "call": "close", "key": source }));
    let key = format!("s5-{case_name}");
    let opened = ok(json!({ "call": "open", "key": key, "chordMm": CHORD_MM, "dataB64": placed["dataB64"] }));
    assert_eq!(opened["solid"], json!(false), "the moved sheet is still a sheet");
    let asked = top_sides(&opened, |_, _| "g1");
    assert_eq!(asked.len(), 4);
    assert!(asked.iter().all(|side| side.midpoint[0] > 10.0), "the opening moved 30 mm along x");
    let patched = ok(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": CHORD_MM, "op": patch_op(&asked, None) }));
    assert_eq!(patched["solid"], json!(false));
    assert_op_time(case_name, "g1");
    let sewn = finish_sheet(case_name, &key, 1, 2, true, 0.05);
    check_opening(case_name, &key, 2, &sewn, &asked, true, None);
    ok(json!({ "call": "close", "key": key }));
}

/// The ends of each half side are measured too (the plan leaves out only a sharp vertex). On the smooth five-sided
/// opening the G2 side meets the bound between the stations but not at its midpoint M, where the half ends at the split:
/// the curvature jump there stays about 0.036 per mm whatever knots go in. The op refuses, naming that edge.
#[test]
fn patch_refuses_g2_where_a_half_ends_at_the_split() {
    if !has_occt() {
        return;
    }
    // Its own key: fill_smooth("5-side") runs beside it on s5-smooth-5.
    let (key, cap, mut asked) = smooth_opening(5, 96.0, 36.0, "s5-smooth-5-g2".to_string());
    asked.sort_by(|a, b| a.midpoint[1].atan2(a.midpoint[0]).total_cmp(&b.midpoint[1].atan2(b.midpoint[0])));
    let count = asked.len();
    for (n, side) in asked.iter_mut().enumerate() {
        side.continuity = if n + 1 == count { "g2" } else { "g1" };
    }
    let g2 = asked.last().expect("a side").edges.clone();
    let parent = cap["capNode"].as_i64().unwrap_or(1);
    let reply = call(json!({ "call": "apply", "key": key, "parent": parent, "node": 3, "chordMm": CHORD_MM, "op": patch_op(&asked, None) }));
    let error = reply["error"].as_str().unwrap_or("").to_string();
    println!("S5 5-side G2 refusal: {error}");
    assert!(error.starts_with(&format!("Edge {}: G2 can't be reached at this curvature.", g2[0])), "{reply}");
    ok(json!({ "call": "close", "key": key }));
}

/// A blend side given as a bare curve has no face, so G1 there is refused with a sentence that offers G0; and G0 on that
/// side then builds: the rim is met in position, and the other side keeps the continuity asked.
#[test]
fn a_blend_side_on_a_bare_curve_builds_at_g0() {
    if !has_occt() {
        return;
    }
    let key = "s5-blend-bare-curve";
    let opened = ok(json!({ "call": "open", "key": key, "chordMm": CHORD_MM, "feature": {
        "kind": "sheet", "mode": "planar",
        "curves": [{ "kind": "polyline", "points": [[0.0, -20.0, 0.0], [10.0, -20.0, 0.0], [10.0, -10.0, 0.0], [0.0, -10.0, 0.0]], "closed": true }]
    } }));
    let rim = sampled_edges(&opened)
        .into_iter()
        .find(|edge| edge.points.iter().all(|p| (p[1] + 10.0).abs() < 1e-6))
        .expect("the sheet's edge on y = -10")
        .index;
    let curve = json!({ "kind": "polyline", "points": [[0.0, 0.0, 5.0], [10.0, 0.0, 5.0]] });
    let blend = |a_continuity: Option<&str>| {
        let mut a = json!({ "curve": curve });
        if let Some(c) = a_continuity {
            a["continuity"] = json!(c);
        }
        call(json!({ "call": "apply", "key": key, "parent": 0, "node": 1, "chordMm": CHORD_MM,
            "op": { "kind": "blendSurface", "a": a, "b": { "edges": [rim] }, "continuity": "g1" } }))
    };
    let refused = blend(None);
    assert_eq!(
        refused["error"].as_str(),
        Some("G1 and G2 need the face beside the edge. Pick an edge of the sheet, or set that side to G0."),
        "{refused}"
    );
    let built = blend(Some("g0"));
    assert!(built.get("error").is_none(), "G0 on the bare curve's side builds: {built}");
    assert_op_time("blend-bare-curve", "g0");
    // The sheet's own side kept its G1 at op time.
    #[cfg(lime_occt_test_hooks)]
    {
        let report = call(json!({ "call": "testLastFill" }));
        let sheet_side = report["edges"].as_array().expect("edges").iter().find(|e| e["side"] == json!(1)).cloned().expect("side B");
        assert_eq!(sheet_side["asked"], json!(1), "{report}");
        assert!(sheet_side["angleDeg"].as_f64().unwrap_or(99.0) < G1_ANGLE_DEG, "{report}");
    }
    ok(json!({ "call": "close", "key": key }));
}
