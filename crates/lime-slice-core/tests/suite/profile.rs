//! Test parts drawn as a flat profile and pulled straight, as ASCII STL.

/// Ear clipping of a simple counter-clockwise polygon.
fn triangulate(poly: &[[f64; 2]]) -> Vec<[usize; 3]> {
    let cross = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| {
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    };
    let mut left: Vec<usize> = (0..poly.len()).collect();
    let mut out = Vec::new();
    while left.len() > 3 {
        let n = left.len();
        let ear = (0..n)
            .find(|&i| {
                let (a, b, c) = (left[(i + n - 1) % n], left[i], left[(i + 1) % n]);
                cross(poly[a], poly[b], poly[c]) > 1e-12
                    && left.iter().all(|&p| {
                        p == a
                            || p == b
                            || p == c
                            || !(cross(poly[a], poly[b], poly[p]) >= 0.0
                                && cross(poly[b], poly[c], poly[p]) >= 0.0
                                && cross(poly[c], poly[a], poly[p]) >= 0.0)
                    })
            })
            .expect("a simple polygon has an ear");
        out.push([left[(ear + n - 1) % n], left[ear], left[(ear + 1) % n]]);
        left.remove(ear);
    }
    out.push([left[0], left[1], left[2]]);
    out
}

/// A counter-clockwise side view (Y, Z) extruded from X 0 to `width`.
pub fn profile_stl(profile: &[[f64; 2]], width: f64) -> String {
    pulled_stl(profile, width, |[y, z], x| [x, y, z])
}

/// A counter-clockwise profile pulled over `length`. `place` puts a point of
/// it, and how far it was pulled, on the plate; from the far end the profile
/// must look counter-clockwise there.
pub fn pulled_stl(
    profile: &[[f64; 2]],
    length: f64,
    place: impl Fn([f64; 2], f64) -> [f64; 3],
) -> String {
    let mut faces: Vec<[[f64; 3]; 3]> = Vec::new();
    for [a, b, c] in triangulate(profile) {
        let end = |k: usize, at: f64| place(profile[k], at);
        faces.push([end(a, length), end(b, length), end(c, length)]);
        faces.push([end(a, 0.0), end(c, 0.0), end(b, 0.0)]);
    }
    for i in 0..profile.len() {
        let (a, b) = (profile[i], profile[(i + 1) % profile.len()]);
        faces.push([place(a, 0.0), place(b, 0.0), place(b, length)]);
        faces.push([place(a, 0.0), place(b, length), place(a, length)]);
    }
    let mut out = String::from("solid part\n");
    for face in faces {
        out.push_str("facet normal 0 0 0\nouter loop\n");
        for v in face {
            out.push_str(&format!("vertex {} {} {}\n", v[0], v[1], v[2]));
        }
        out.push_str("endloop\nendfacet\n");
    }
    out.push_str("endsolid part\n");
    out
}
