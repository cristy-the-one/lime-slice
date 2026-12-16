//! Open in Model (`docs/plan-skp-import.md`, milestone 5): a mesh's triangles grouped into the flat faces they draw.
//!
//! A SketchUp face is a flat polygon with holes, and an imported part keeps only its triangles. Triangles that share an
//! edge, face the same way and lie in one plane are one face again: its boundary is the loops of the edges no other
//! triangle of the face shares, the outer loop turning counterclockwise about the face's normal and each hole clockwise.
//! Open CASCADE then sews those faces (`sewMesh`). Nothing here moves a point or adds one: a face is only ever the union
//! of triangles the mesh already had, and where its loops cannot be read plainly, its triangles stay faces of their own.
//!
//! None of this needs Open CASCADE, so it is tested without it.

use std::collections::HashMap;

use smallvec::SmallVec;

/// A mesh's flat faces over one list of welded corners.
#[derive(Clone, Debug, Default)]
pub struct FlatFaces {
    /// Every corner once, in millimetres: equal `f32` corners of the mesh are one point.
    pub points: Vec<[f64; 3]>,
    pub faces: Vec<FlatFace>,
    /// Triangles read, without the ones left out as `degenerate`.
    pub triangles: usize,
    /// Triangles with two equal corners or no area: they draw nothing, so no face has them.
    pub degenerate: usize,
    /// Faces whose loops did not add up to their triangles, so each of their triangles is a face of its own.
    pub kept_as_triangles: usize,
    /// How far, in millimetres, a corner may lie from its face's plane: the `f32` rounding of the largest coordinate.
    pub tolerance_mm: f64,
}

/// One flat face: its unit normal, and its loops as indices into `FlatFaces::points`. The first loop is the outside,
/// counterclockwise about `normal`; the others are holes, clockwise.
#[derive(Clone, Debug, PartialEq)]
pub struct FlatFace {
    pub normal: [f64; 3],
    pub loops: Vec<Vec<u32>>,
}

/// Two triangles are in one plane when their normals differ by less than this angle (radians)…
const MAX_TURN: f64 = 1e-4;
/// … and every corner of the second lies within the tolerance of the first one's plane.
const MIN_TOLERANCE_MM: f64 = 1e-4;

/// The flat faces of `positions`, nine `f32` a triangle as a binary STL holds them. Errors only for a length that is not
/// whole triangles or a corner that is not finite.
pub fn flat_faces(positions: &[f32]) -> Result<FlatFaces, String> {
    if positions.len() % 9 != 0 {
        return Err(format!("{} numbers are not whole triangles", positions.len()));
    }
    if positions.iter().any(|v| !v.is_finite()) {
        return Err("a corner is not a finite number".into());
    }
    let (points, corners) = weld(positions);
    let largest = points.iter().flatten().fold(0.0_f64, |m, v| m.max(v.abs()));
    let tolerance_mm = MIN_TOLERANCE_MM.max(8.0 * f64::from(f32::EPSILON) * largest);
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(corners.len());
    let mut normals: Vec<[f64; 3]> = Vec::with_capacity(corners.len());
    let mut areas: Vec<f64> = Vec::with_capacity(corners.len());
    let mut degenerate = 0;
    for t in corners {
        let [a, b, c] = t;
        if a == b || b == c || c == a {
            degenerate += 1;
            continue;
        }
        let n = cross(sub(points[b as usize], points[a as usize]), sub(points[c as usize], points[a as usize]));
        let twice = length(n);
        // A sliver no wider than the rounding of its own corners has no direction to group it by.
        let longest = [dist(points[a as usize], points[b as usize]), dist(points[b as usize], points[c as usize]), dist(points[c as usize], points[a as usize])]
            .into_iter()
            .fold(0.0, f64::max);
        if twice.is_nan() || twice <= 0.0 || twice <= longest * tolerance_mm * 1e-3 {
            degenerate += 1;
            continue;
        }
        tris.push(t);
        normals.push(scale(n, 1.0 / twice));
        areas.push(twice / 2.0);
    }
    let triangles = tris.len();
    let neighbours = neighbours(&tris);
    let mut region = vec![u32::MAX; triangles];
    let mut faces = Vec::new();
    let mut kept_as_triangles = 0;
    let mut members: Vec<usize> = Vec::new();
    let mut queue: Vec<usize> = Vec::new();
    for seed in 0..triangles {
        if region[seed] != u32::MAX {
            continue;
        }
        let id = seed as u32;
        region[seed] = id;
        members.clear();
        queue.clear();
        queue.push(seed);
        let normal = normals[seed];
        let at = points[tris[seed][0] as usize];
        let cos = MAX_TURN.cos();
        while let Some(t) = queue.pop() {
            members.push(t);
            for side in 0..3 {
                let Some(other) = neighbours[t][side] else { continue };
                let other = other as usize;
                if region[other] != u32::MAX || dot(normals[other], normal) < cos {
                    continue;
                }
                let flat = tris[other].iter().all(|&p| dot(sub(points[p as usize], at), normal).abs() <= tolerance_mm);
                if flat {
                    region[other] = id;
                    queue.push(other);
                }
            }
        }
        members.sort_unstable();
        match face_of(&points, &tris, &normals, &areas, &neighbours, &region, id, &members) {
            Some(face) => faces.extend(face),
            None => {
                kept_as_triangles += 1;
                for &t in &members {
                    faces.push(FlatFace { normal: normals[t], loops: vec![tris[t].to_vec()] });
                }
            }
        }
    }
    Ok(FlatFaces { points, faces, triangles, degenerate, kept_as_triangles, tolerance_mm })
}

/// Each `f32` corner once (`-0.0` is `0.0`), and each triangle's three corners as indices.
fn weld(positions: &[f32]) -> (Vec<[f64; 3]>, Vec<[u32; 3]>) {
    let mut index: HashMap<[u32; 3], u32> = HashMap::with_capacity(positions.len() / 6);
    let mut points = Vec::with_capacity(positions.len() / 6);
    let mut corners = Vec::with_capacity(positions.len() / 9);
    for tri in positions.chunks_exact(9) {
        let mut ids = [0u32; 3];
        for (k, id) in ids.iter_mut().enumerate() {
            let p = [tri[3 * k], tri[3 * k + 1], tri[3 * k + 2]];
            let key = p.map(|v| if v == 0.0 { 0 } else { v.to_bits() });
            *id = *index.entry(key).or_insert_with(|| {
                points.push(p.map(f64::from));
                (points.len() - 1) as u32
            });
        }
        corners.push(ids);
    }
    (points, corners)
}

/// For each triangle, the triangle across each side (a→b, b→c, c→a): the one triangle that runs that edge the other
/// way, when no other triangle runs it at all. An edge that three triangles meet, or that two run the same way, joins
/// nothing.
fn neighbours(tris: &[[u32; 3]]) -> Vec<[Option<u32>; 3]> {
    const NONE: u32 = u32::MAX - 1;
    const MANY: u32 = u32::MAX;
    // Keyed by undirected (min, max): (owner of min→max, owner of max→min).
    let mut edges: HashMap<(u32, u32), (u32, u32)> = HashMap::with_capacity(tris.len() * 3 / 2);
    for (t, tri) in tris.iter().enumerate() {
        let tid = t as u32;
        for side in 0..3 {
            let (a, b) = (tri[side], tri[(side + 1) % 3]);
            let (key, fwd) = if a < b { ((a, b), true) } else { ((b, a), false) };
            let entry = edges.entry(key).or_insert((NONE, NONE));
            let slot = if fwd { &mut entry.0 } else { &mut entry.1 };
            *slot = if *slot == NONE { tid } else { MANY };
        }
    }
    tris.iter()
        .enumerate()
        .map(|(t, tri)| {
            let tid = t as u32;
            let mut out = [None; 3];
            for (side, slot) in out.iter_mut().enumerate() {
                let (a, b) = (tri[side], tri[(side + 1) % 3]);
                let (key, fwd) = if a < b { ((a, b), true) } else { ((b, a), false) };
                if let Some(&(f, r)) = edges.get(&key) {
                    let (mine, other) = if fwd { (f, r) } else { (r, f) };
                    if mine == tid && other != NONE && other != MANY {
                        *slot = Some(other);
                    }
                }
            }
            out
        })
        .collect()
}

/// The faces one region of triangles makes: one outer loop and its holes each, or None when its loops do not add up to
/// its triangles' area and its triangles have to stay faces of their own.
#[allow(clippy::too_many_arguments)]
fn face_of(
    points: &[[f64; 3]],
    tris: &[[u32; 3]],
    normals: &[[f64; 3]],
    areas: &[f64],
    neighbours: &[[Option<u32>; 3]],
    region: &[u32],
    id: u32,
    members: &[usize],
) -> Option<Vec<FlatFace>> {
    if members.len() == 1 {
        let t = members[0];
        return Some(vec![FlatFace { normal: normals[t], loops: vec![tris[t].to_vec()] }]);
    }
    let mut sum = [0.0; 3];
    let mut area = 0.0;
    for &t in members {
        sum = add(sum, scale(normals[t], areas[t]));
        area += areas[t];
    }
    let normal = scale(sum, 1.0 / length(sum));
    // The plane's own axes: u along the first edge of the first triangle, v = normal × u.
    let first = tris[members[0]];
    let u = {
        let e = sub(points[first[1] as usize], points[first[0] as usize]);
        let e = sub(e, scale(normal, dot(e, normal)));
        scale(e, 1.0 / length(e))
    };
    let v = cross(normal, u);
    let flat = |p: u32| {
        let q = points[p as usize];
        [dot(q, u), dot(q, v)]
    };
    // The region's edges that no other triangle of it shares, from each corner.
    let mut out: HashMap<u32, SmallVec<[u32; 2]>> = HashMap::new();
    let mut edges = 0usize;
    for &t in members {
        for side in 0..3 {
            let inside = neighbours[t][side].is_some_and(|other| region[other as usize] == id);
            if !inside {
                let (a, b) = (tris[t][side], tris[t][(side + 1) % 3]);
                out.entry(a).or_default().push(b);
                edges += 1;
            }
        }
    }
    let mut loops: Vec<Vec<u32>> = Vec::new();
    let mut starts: Vec<u32> = out.keys().copied().collect();
    starts.sort_unstable();
    for start in starts {
        while let Some(next) = out.get_mut(&start).and_then(SmallVec::pop) {
            let mut ring = vec![start];
            let (mut from, mut at) = (start, next);
            let mut steps = 0usize;
            while at != start {
                ring.push(at);
                steps += 1;
                let choices = out.get_mut(&at)?;
                let pick = match choices.len() {
                    0 => return None,
                    1 => 0,
                    // Where the region touches itself at one corner, its loop turns furthest left, so the face stays
                    // on the left of every loop and two loops meet at the corner without crossing.
                    _ => {
                        let (p, q) = (flat(from), flat(at));
                        let into = [q[0] - p[0], q[1] - p[1]];
                        let turn = |w: u32| {
                            let r = flat(w);
                            let away = [r[0] - q[0], r[1] - q[1]];
                            (into[0] * away[1] - into[1] * away[0]).atan2(into[0] * away[0] + into[1] * away[1])
                        };
                        (0..choices.len()).max_by(|&i, &j| turn(choices[i]).total_cmp(&turn(choices[j]))).unwrap_or(0)
                    }
                };
                let w = choices.swap_remove(pick);
                from = at;
                at = w;
                if steps > edges {
                    return None;
                }
            }
            if ring.len() >= 3 {
                loops.push(ring);
            }
        }
    }
    let signed = |ring: &[u32]| -> f64 {
        let pts: Vec<[f64; 2]> = ring.iter().map(|&p| flat(p)).collect();
        polygon_area(&pts)
    };
    let mut outers: Vec<(Vec<u32>, f64)> = Vec::new();
    let mut holes: Vec<(Vec<u32>, f64)> = Vec::new();
    let mut total = 0.0;
    for ring in loops {
        let a = signed(&ring);
        total += a;
        if a > 0.0 {
            outers.push((ring, a));
        } else if a < 0.0 {
            holes.push((ring, a));
        } else {
            return None;
        }
    }
    if outers.is_empty() || (total - area).abs() > 1e-6 * area.max(1e-9) + 1e-9 {
        return None;
    }
    let mut owned: Vec<Vec<Vec<u32>>> = outers.iter().map(|(ring, _)| vec![ring.clone()]).collect();
    for (hole, _) in holes {
        let owner = if outers.len() == 1 {
            Some(0)
        } else {
            // A point just inside the face beside the hole's first edge: the face is on the left of every loop.
            let (p, q) = (flat(hole[0]), flat(hole[1]));
            let d = [q[0] - p[0], q[1] - p[1]];
            let probe = [(p[0] + q[0]) / 2.0 - d[1] * 1e-6, (p[1] + q[1]) / 2.0 + d[0] * 1e-6];
            outers
                .iter()
                .enumerate()
                .filter(|(_, (ring, _))| inside(probe, &ring.iter().map(|&p| flat(p)).collect::<Vec<_>>()))
                .min_by(|a, b| a.1 .1.total_cmp(&b.1 .1))
                .map(|(k, _)| k)
        };
        owned[owner?].push(hole);
    }
    Some(owned.into_iter().map(|loops| FlatFace { normal, loops }).collect())
}

/// The area of a polygon in the plane, positive when it runs counterclockwise.
fn polygon_area(points: &[[f64; 2]]) -> f64 {
    let n = points.len();
    let origin = points[0];
    (0..n)
        .map(|k| {
            let (a, b) = (points[k], points[(k + 1) % n]);
            let (ax, ay, bx, by) = (a[0] - origin[0], a[1] - origin[1], b[0] - origin[0], b[1] - origin[1]);
            0.5 * (ax * by - bx * ay)
        })
        .sum()
}

/// Whether `p` is inside the polygon `ring` (even-odd).
fn inside(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut yes = false;
    let n = ring.len();
    for k in 0..n {
        let (a, b) = (ring[k], ring[(k + 1) % n]);
        if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]) {
            yes = !yes;
        }
    }
    yes
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn scale(a: [f64; 3], k: f64) -> [f64; 3] {
    [a[0] * k, a[1] * k, a[2] * k]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn length(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

fn dist(a: [f64; 3], b: [f64; 3]) -> f64 {
    length(sub(a, b))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The twelve triangles of an axis-aligned box from `lo` to `hi`, each face split along a diagonal, outward.
    fn cube(lo: [f32; 3], hi: [f32; 3]) -> Vec<f32> {
        let c = |i: usize| [if i & 1 == 0 { lo[0] } else { hi[0] }, if i & 2 == 0 { lo[1] } else { hi[1] }, if i & 4 == 0 { lo[2] } else { hi[2] }];
        let quads: [[usize; 4]; 6] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
        let mut out = Vec::new();
        for q in quads {
            for t in [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] {
                for i in t {
                    out.extend_from_slice(&c(i));
                }
            }
        }
        out
    }

    #[test]
    fn a_cube_is_six_square_faces() {
        let faces = flat_faces(&cube([0.0; 3], [20.0; 3])).unwrap();
        assert_eq!(faces.triangles, 12);
        assert_eq!(faces.points.len(), 8);
        assert_eq!(faces.faces.len(), 6);
        for face in &faces.faces {
            assert_eq!(face.loops.len(), 1);
            assert_eq!(face.loops[0].len(), 4);
        }
        assert_eq!(faces.kept_as_triangles, 0);
    }

    #[test]
    fn an_open_box_keeps_its_open_side_open() {
        let mut box_ = cube([0.0; 3], [10.0; 3]);
        // Drop the top (+Z): the second quad in `cube`'s order, two triangles of nine numbers.
        box_.drain(18..36);
        let faces = flat_faces(&box_).unwrap();
        assert_eq!(faces.faces.len(), 5);
        assert!(faces.faces.iter().all(|f| f.loops.len() == 1 && f.loops[0].len() == 4));
    }

    #[test]
    fn a_square_with_a_square_hole_is_one_face_with_a_hole() {
        // An 8-point frame: outer 0..4 (0,0)-(30,30), inner 4..8 (10,10)-(20,20), triangulated by hand.
        let o = [[0.0, 0.0], [30.0, 0.0], [30.0, 30.0], [0.0, 30.0]];
        let i = [[10.0, 10.0], [20.0, 10.0], [20.0, 20.0], [10.0, 20.0]];
        let mut out = Vec::new();
        for k in 0..4 {
            let (a, b, c, d) = (o[k], o[(k + 1) % 4], i[(k + 1) % 4], i[k]);
            for t in [[a, b, c], [a, c, d]] {
                for p in t {
                    out.extend_from_slice(&[p[0], p[1], 5.0]);
                }
            }
        }
        let faces = flat_faces(&out).unwrap();
        assert_eq!(faces.faces.len(), 1);
        let face = &faces.faces[0];
        assert_eq!(face.loops.len(), 2);
        assert!((face.normal[2] - 1.0).abs() < 1e-12);
        assert_eq!(face.loops[0].len(), 4);
        assert_eq!(face.loops[1].len(), 4);
    }

    #[test]
    fn a_bend_is_two_faces_and_a_degenerate_triangle_none() {
        let mut out = vec![0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 10.0, 10.0, 0.0];
        // The same edge folded up by 0.14 degrees: two faces.
        out.extend_from_slice(&[0.0, 0.0, 0.0, 10.0, 10.0, 0.0, 0.0, 10.0, 0.0175]);
        out.extend_from_slice(&[1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0]);
        let faces = flat_faces(&out).unwrap();
        assert_eq!(faces.degenerate, 1);
        assert_eq!(faces.triangles, 2);
        assert_eq!(faces.faces.len(), 2);
    }

    #[test]
    fn a_face_turned_the_other_way_is_not_merged_with_its_neighbour() {
        let mut out = vec![0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 10.0, 10.0, 0.0];
        // Same plane, but drawn clockwise: its normal points down.
        out.extend_from_slice(&[0.0, 0.0, 0.0, 0.0, 10.0, 0.0, 10.0, 10.0, 0.0]);
        let faces = flat_faces(&out).unwrap();
        assert_eq!(faces.faces.len(), 2);
    }

    #[test]
    fn not_whole_triangles_is_an_error() {
        assert!(flat_faces(&[0.0; 10]).is_err());
        assert!(flat_faces(&[f32::NAN; 9]).is_err());
    }
}
