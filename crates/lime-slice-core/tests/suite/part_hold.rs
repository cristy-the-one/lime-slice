//! Part beads that stand on nothing, on synthetic belt and flat-bed parts.
//! Each part is a side-view profile in Y and Z, extruded across the belt.

use base64::Engine;
use lime_slice_core::{slice_request, Job, PartHold, SliceRequest};
use serde_json::{json, Value};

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
fn profile_stl(profile: &[[f64; 2]], width: f64) -> String {
    let p3 = |p: [f64; 2], x: f64| [x, p[0], p[1]];
    let mut faces: Vec<[[f64; 3]; 3]> = Vec::new();
    for [a, b, c] in triangulate(profile) {
        // The side view seen from +X is counter-clockwise, so +X is outward there.
        faces.push([
            p3(profile[a], width),
            p3(profile[b], width),
            p3(profile[c], width),
        ]);
        faces.push([
            p3(profile[a], 0.0),
            p3(profile[c], 0.0),
            p3(profile[b], 0.0),
        ]);
    }
    for i in 0..profile.len() {
        let (a, b) = (profile[i], profile[(i + 1) % profile.len()]);
        faces.push([p3(a, 0.0), p3(b, 0.0), p3(b, width)]);
        faces.push([p3(a, 0.0), p3(b, width), p3(a, width)]);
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

fn request(stl: &str, extra: Value) -> SliceRequest {
    let mut body = json!({
        "filename": "part.stl",
        "dataB64": base64::engine::general_purpose::STANDARD.encode(stl.as_bytes()),
        "layerHeight": 0.2,
        "lineWidth": 0.45,
        "baseline": false,
        "compare": false,
        "includePreview": false,
        "includeGcode": true,
    });
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    serde_json::from_value(body).unwrap()
}

fn ir3() -> Value {
    json!({ "angleDeg": 45.0, "axis": "z", "direction": 1, "widthMm": 250.0, "copies": 1, "gapMm": 5.0 })
}

fn hold(stl: &str, extra: Value) -> PartHold {
    let mut extra = extra;
    extra["partHold"] = json!(true);
    let response = slice_request(&request(stl, extra), Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    response.part_hold.expect("asked for partHold")
}

/// A wall at low Y with an arm toward +Y. Its underside rises at
/// `underside_deg` from the belt toward +Y: 45° lays it in one nozzle plane,
/// so the arm is born in the air; 0° is a flat roof at the support limit;
/// below 0° the underside is a wall to the slicer.
fn wall_and_arm(underside_deg: f64) -> String {
    let (root, reach) = (12.0, 10.0);
    let tip = root + reach * underside_deg.to_radians().tan();
    let top = root.max(tip) + 3.0;
    profile_stl(
        &[
            [0.0, 0.0],
            [4.0, 0.0],
            [4.0, root],
            [4.0 + reach, tip],
            [4.0 + reach, top],
            [0.0, top],
        ],
        20.0,
    )
}

/// A wall across the belt with a 25 mm ledge off its side, 25 mm up and flat
/// underneath. The nozzle planes are 0.2·√2 apart along the belt, so where the
/// ledge sits along it decides how much of the ledge the first plane cuts.
fn wall_and_side_ledge(from_front: f64) -> String {
    let edge = 60.0 - from_front;
    let boxes = [
        ([0.0, 0.0, 0.0], [8.0, 60.0, 30.0]),
        ([8.0, edge - 10.0, 25.0], [33.0, edge, 27.0]),
    ];
    let mut faces = Vec::new();
    for (lo, hi) in boxes {
        let v = |i: usize| {
            [
                if i & 1 == 0 { lo[0] } else { hi[0] },
                if i & 2 == 0 { lo[1] } else { hi[1] },
                if i & 4 == 0 { lo[2] } else { hi[2] },
            ]
        };
        for q in [
            [0, 2, 3, 1],
            [4, 5, 7, 6],
            [0, 1, 5, 4],
            [2, 6, 7, 3],
            [1, 3, 7, 5],
            [0, 4, 6, 2],
        ] {
            faces.push([v(q[0]), v(q[1]), v(q[2])]);
            faces.push([v(q[0]), v(q[2]), v(q[3])]);
        }
    }
    let mut out = String::from(
        "solid part
",
    );
    for face in faces {
        out.push_str(
            "facet normal 0 0 0
outer loop
",
        );
        for v in face {
            out.push_str(&format!(
                "vertex {} {} {}
",
                v[0], v[1], v[2]
            ));
        }
        out.push_str(
            "endloop
endfacet
",
        );
    }
    out.push_str(
        "endsolid part
",
    );
    out
}

/// The side ledge on the belt with supports of `style`, holding thin strips
/// when `hold_thin` is `Some`.
fn side_ledge_hold(from_front: f64, style: &str, hold_thin: Option<bool>) -> PartHold {
    let mut belt = ir3();
    belt["floorSupports"] = json!(true);
    let mut extra = json!({ "belt": belt, "supports": true, "supportStyle": style });
    if let Some(on) = hold_thin {
        extra["supportBeltHoldThin"] = json!(on);
    }
    hold(&wall_and_side_ledge(from_front), extra)
}

/// A first cut can be a hairline. The 24 mm ledge used to print over
/// air at 3 and 30 mm from the front while the 24 mm placement worked.
/// Check printed beads independently of whether extra thin edges are asked for.
#[test]
fn a_ledge_born_on_the_belt_is_held_wherever_it_sits() {
    for style in ["tree", "grid"] {
        for from_front in [3.0, 24.0, 30.0] {
            for thin in [None, Some(true)] {
                let part = side_ledge_hold(from_front, style, thin);
                assert!(
                    part.longest_span_mm < 6.0,
                    "{style} {from_front} mm from the front, thin {thin:?}: {part:?}"
                );
            }
        }
    }
}

#[test]
fn a_box_on_the_belt_stands_on_itself() {
    let part = hold(
        &profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [0.0, 10.0]], 20.0),
        json!({ "belt": ir3() }),
    );
    assert!(part.part_mm > 1000.0, "{part:?}");
    assert!(part.unheld_mm < 0.01 * part.part_mm, "{part:?}");
}

/// A plain box on a flat bed has nothing in the air. The Toughness blend
/// prints 3D gyroid, combined: every other layer twice as tall. The check read
/// those beads against the layer just under them, which has walls only, and
/// counted the combined infill as standing on nothing: 21 % of the part beads
/// of this box on main. What is left is top skin crossing the gaps of the
/// infill under it, which the check names as bridged. (Speed at these layers
/// combines nothing: its cap is three quarters of the nozzle.)
#[test]
fn a_box_on_a_bed_stands_on_itself() {
    let stl = profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], 20.0);
    let extra = json!({
        "blend": { "mode": "single", "strategy": "toughness" },
        "includePreview": true,
        "partHold": true,
    });
    let response = slice_request(&request(&stl, extra), Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    // The case this test is for: beads taller than their layer.
    let tall = response
        .layers
        .iter()
        .flat_map(|l| &l.paths)
        .filter(|p| p.kind == "sparse" && p.bead_height > 0.3)
        .count();
    assert!(tall > 20, "{tall} combined sparse paths");
    let part = response.part_hold.expect("asked for partHold");
    assert!(part.part_mm > 10000.0, "{part:?}");
    assert!(part.unheld_mm < 0.05 * part.part_mm, "{part:?}");
    assert!(
        part.unheld_mm - part.bridged_mm < 0.01 * part.part_mm,
        "{part:?}"
    );
    // Combined gyroid touches the gyroid two layers down only in places: what
    // is left of it between those places is short runs, each beside a bead
    // that is held. A run no longer than the bead is wide counts as held, and
    // nearly all of those were bridged, so of the rest a little less is.
    assert_eq!(part.dangling_mm, 0.0, "{part:?}");
    assert!(part.longest_span_mm < 1.5, "{part:?}");
    assert!(
        part.worst_layers
            .iter()
            .all(|l| l.kind != "sparse" || l.bridged_mm > 0.8 * l.mm),
        "{part:?}"
    );
}

/// Every extruding move of a given type, as its layer and length.
fn extrusion_moves(gcode: &str, role: &str) -> Vec<(usize, f64)> {
    let (mut layer, mut selected) = (0, false);
    let (mut x, mut y) = (0.0, 0.0);
    let mut out = Vec::new();
    for line in gcode.lines() {
        if let Some(rest) = line.strip_prefix(";LAYER:") {
            layer = rest.split_whitespace().next().unwrap().parse().unwrap();
        } else if let Some(kind) = line.strip_prefix("; TYPE:") {
            selected = kind.trim() == role;
        } else if line.starts_with("G1 ") || line.starts_with("G0 ") {
            let word = |c: char| {
                line.split_whitespace()
                    .find_map(|w| w.strip_prefix(c).and_then(|v| v.parse::<f64>().ok()))
            };
            let (nx, ny) = (word('X').unwrap_or(x), word('Y').unwrap_or(y));
            if selected && word('E').is_some_and(|e| e > 0.0) {
                out.push((layer, (nx - x).hypot(ny - y)));
            }
            (x, y) = (nx, ny);
        }
    }
    out
}

/// The part's hold and the bridge moves in its G-code.
fn hold_and_bridges(stl: &str, extra: Value) -> (PartHold, Vec<(usize, f64)>) {
    let mut extra = extra;
    extra["partHold"] = json!(true);
    let response = slice_request(&request(stl, extra), Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    (
        response.part_hold.expect("asked for partHold"),
        extrusion_moves(&response.gcode, "BRIDGE"),
    )
}

/// Where a part closes over lightning, its interior narrows past six beads in
/// a strip. Void fill used to lay its first rows along the strip from wall to
/// wall over the hollow cell below, 38 mm here. They bridge across it now: no
/// row longer than the strip is wide, and those rows are all that stands on
/// nothing.
fn assert_bridged_across(part: &PartHold, bridges: &[(usize, f64)]) {
    assert!(!bridges.is_empty(), "{part:?}");
    let longest = bridges.iter().map(|b| b.1).fold(0.0, f64::max);
    assert!(longest < 3.0, "longest bridge row {longest:.2} mm");
    assert!(part.longest_span_mm < 3.0, "{part:?}");
    assert!(part.largest[0].longest_span_mm < 3.0, "{part:?}");
    let layer = bridges[0].0;
    assert!(bridges.iter().all(|b| b.0 == layer), "{bridges:?}");
    assert_eq!(part.patches, 1, "{part:?}");
    assert_eq!(part.largest[0].layers[0], layer, "{part:?}");
}

#[test]
fn a_closing_corner_on_the_belt_bridges_across_its_strip() {
    // The belt plane cuts the box's last corner in a strip that narrows by
    // two layer steps every layer.
    let (part, bridges) = hold_and_bridges(
        &profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 10.0], [0.0, 10.0]], 40.0),
        json!({ "belt": ir3() }),
    );
    assert_bridged_across(&part, &bridges);
}

#[test]
fn a_ridge_on_a_bed_bridges_across_its_strip() {
    // A gable on a flat bed closes its ridge the same way.
    let (part, bridges) = hold_and_bridges(
        &profile_stl(&[[0.0, 0.0], [40.0, 0.0], [20.0, 20.0]], 40.0),
        json!({}),
    );
    assert_bridged_across(&part, &bridges);
}

/// A tray on the bed: a floor `floor` mm thick, `size` across, with a rim
/// `rim` wide up to `height`, open on top.
fn tray_stl(size: [f64; 2], floor: f64, height: f64, rim: f64) -> String {
    let [l, w] = size;
    let mut faces: Vec<[[f64; 3]; 3]> = Vec::new();
    let mut quad = |a: [f64; 3], b: [f64; 3], c: [f64; 3], d: [f64; 3]| {
        faces.push([a, b, c]);
        faces.push([a, c, d]);
    };
    let outer = [[0.0, 0.0], [l, 0.0], [l, w], [0.0, w]];
    let inner = [
        [rim, rim],
        [l - rim, rim],
        [l - rim, w - rim],
        [rim, w - rim],
    ];
    let at = |p: [f64; 2], z: f64| [p[0], p[1], z];
    quad(
        at(outer[0], 0.0),
        at(outer[3], 0.0),
        at(outer[2], 0.0),
        at(outer[1], 0.0),
    );
    for k in 0..4 {
        let (a, b) = (outer[k], outer[(k + 1) % 4]);
        quad(at(a, 0.0), at(b, 0.0), at(b, height), at(a, height));
        let (c, d) = (inner[(k + 1) % 4], inner[k]);
        quad(at(a, height), at(b, height), at(c, height), at(d, height));
        quad(at(c, floor), at(d, floor), at(d, height), at(c, height));
    }
    quad(
        at(inner[0], floor),
        at(inner[1], floor),
        at(inner[2], floor),
        at(inner[3], floor),
    );
    let mut out = String::from("solid tray\n");
    for face in faces {
        out.push_str("facet normal 0 0 0\nouter loop\n");
        for v in face {
            out.push_str(&format!("vertex {} {} {}\n", v[0], v[1], v[2]));
        }
        out.push_str("endloop\nendfacet\n");
    }
    out.push_str("endsolid tray\n");
    out
}

/// Where a tray's floor closes over lightning, its top skin covers the pocket
/// and leaves a ring of interior under the rim, too narrow for a cell. Void
/// fill used to lay that ring's first rows along it, all the way round, over
/// the hollow cell below: a 33 mm span on this tray. The ring is no straight
/// strip, so it bridges across in short tiles now.
#[test]
fn a_ring_closing_a_tray_floor_bridges_across() {
    let (part, bridges) = hold_and_bridges(&tray_stl([100.0, 10.0], 6.0, 11.0, 2.6), json!({}));
    assert!(bridges.len() > 100, "{part:?}");
    let longest = bridges.iter().map(|b| b.1).fold(0.0, f64::max);
    assert!(longest < 3.0, "longest bridge row {longest:.2} mm");
    let layer = bridges[0].0;
    assert!(bridges.iter().all(|b| b.0 == layer), "{bridges:?}");
    assert!(part.longest_span_mm < 10.0, "{part:?}");
}

#[test]
fn an_arm_born_in_one_nozzle_plane_stands_on_nothing() {
    let part = hold(&wall_and_arm(45.0), json!({ "belt": ir3() }));
    let lip = &part.largest[0];
    // The arm is 20 mm across and reaches 14 mm along its first plane.
    assert!(lip.mm > 100.0, "{part:?}");
    assert!(lip.layers[1] - lip.layers[0] <= 3, "{part:?}");
    assert!(lip.at[2] > 11.0 && lip.at[2] < 23.0, "{part:?}");
    assert!(part.dangling_mm > 0.5 * lip.mm, "{part:?}");
    // Its rows run across the 20 mm arm with nothing under them.
    assert!(lip.longest_span_mm > 15.0, "{part:?}");
    assert_eq!(part.longest_span_mm, lip.longest_span_mm, "{part:?}");
}

/// `stl` placed on the plate at its own X and Y plus `shift`, standing on Z 0,
/// as the app poses a part.
fn placed(stl: &str, shift: [f64; 2], extra: Value) -> PartHold {
    let mesh = lime_slice_core::load_slice_mesh_tol("part.stl", stl.as_bytes(), true, 0.0).unwrap();
    let (min, max) = mesh.bounds().unwrap();
    let pivot = [
        (min[0] + max[0]) * 0.5,
        (min[1] + max[1]) * 0.5,
        (min[2] + max[2]) * 0.5,
    ];
    let mut extra = extra;
    extra["pose"] = json!({
        "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1],
        "pivot": pivot,
        "translation": [pivot[0] + shift[0], pivot[1] + shift[1], pivot[2] - min[2]],
    });
    hold(stl, extra)
}

#[test]
fn a_patch_on_the_belt_is_reported_where_the_plate_has_it() {
    // The arm's underside runs from the wall's top at Y 4, Z 12 to Y 14, Z 22
    // in the part, and the plate moves the part by `shift`. Laying a lone
    // part flat settles its place along the belt away, and the audit used to
    // report the settled place: Y off by the plate's Y.
    for shift in [[0.0, 0.0], [31.0, 57.0], [-12.0, -40.0]] {
        let part = placed(&wall_and_arm(45.0), shift, json!({ "belt": ir3() }));
        let lip = &part.largest[0];
        for p in std::iter::once(&lip.at).chain(&lip.first) {
            let (x, y, z) = (p[0] - shift[0], p[1] - shift[1], p[2]);
            assert!((-0.5..=20.5).contains(&x), "{shift:?}: {p:?} in {lip:?}");
            assert!((3.5..=14.5).contains(&y), "{shift:?}: {p:?} in {lip:?}");
            // On the underside, up to a bead and a layer inside it.
            let over = z - (12.0 + (y - 4.0));
            assert!(
                (-0.3..=1.2).contains(&over),
                "{shift:?}: {p:?} {over:.2} mm over the underside"
            );
        }
    }
}

#[test]
fn an_underside_that_is_a_wall_to_the_slicer_holds_its_rows() {
    let born = hold(&wall_and_arm(45.0), json!({ "belt": ir3() }));
    let steep = hold(&wall_and_arm(-30.0), json!({ "belt": ir3() }));
    // What is left on the steep one is top skin bridging over sparse infill,
    // if anything.
    let largest = |part: &PartHold| part.largest.first().map_or(0.0, |p| p.mm);
    assert!(
        largest(&steep) < 0.2 * largest(&born) && steep.unheld_mm < 0.35 * born.unheld_mm,
        "born {born:?}\nsteep {steep:?}"
    );
}

#[test]
fn a_flat_overhang_on_a_bed_stands_on_nothing() {
    // A T in the side view on a flat bed: a 10 mm shelf at Z 10.
    let t = profile_stl(
        &[
            [8.0, 0.0],
            [12.0, 0.0],
            [12.0, 10.0],
            [20.0, 10.0],
            [20.0, 12.0],
            [0.0, 12.0],
            [0.0, 10.0],
            [8.0, 10.0],
        ],
        20.0,
    );
    let part = hold(&t, json!({}));
    // The shelf's first layer on both sides of the stem. Skin over sparse
    // infill above it bridges between infill lines and counts too.
    let shelf: Vec<_> = part
        .largest
        .iter()
        .filter(|p| p.layers[0] == 50 && (p.at[2] - 10.2).abs() < 0.05)
        .collect();
    assert_eq!(shelf.len(), 2, "{part:?}");
    assert!(shelf.iter().all(|p| p.mm > 300.0), "{part:?}");
}

/// A T in the side view: a 4 mm stem and a 20 mm wide shelf at Z 10 to 12,
/// 20 mm across.
fn shelf_t() -> String {
    profile_stl(
        &[
            [8.0, 0.0],
            [12.0, 0.0],
            [12.0, 10.0],
            [20.0, 10.0],
            [20.0, 12.0],
            [0.0, 12.0],
            [0.0, 10.0],
            [8.0, 10.0],
        ],
        20.0,
    )
}

/// The check on a plate of `stls`, 90 mm apart along X, printed in `order`,
/// and the G-code.
fn plate_hold(stls: &[String], order: &str) -> (PartHold, String) {
    let (hold, gcode) = plate_slice(stls, order, true);
    (hold.expect("asked for partHold"), gcode)
}

/// The plate sliced with the check when `check`, and its G-code.
fn plate_slice(stls: &[String], order: &str, check: bool) -> (Option<PartHold>, String) {
    let response = plate_response(stls, order, json!({ "partHold": check }));
    (response.part_hold, response.gcode)
}

/// A plate of `stls`, 90 mm apart along X, printed in `order`, with the
/// request fields of `extra`.
fn plate_response(stls: &[String], order: &str, extra: Value) -> lime_slice_core::SliceResponse {
    let objects: Vec<Value> = stls
        .iter()
        .enumerate()
        .map(|(i, stl)| {
            let mesh = lime_slice_core::load_slice_mesh_tol("part.stl", stl.as_bytes(), true, 0.0)
                .unwrap();
            let (min, max) = mesh.bounds().unwrap();
            let pivot = [
                (min[0] + max[0]) * 0.5,
                (min[1] + max[1]) * 0.5,
                (min[2] + max[2]) * 0.5,
            ];
            json!({
                "id": format!("o{i}"),
                "filename": "part.stl",
                "dataB64": base64::engine::general_purpose::STANDARD.encode(stl.as_bytes()),
                "pose": {
                    "rotation": [1, 0, 0, 0, 1, 0, 0, 0, 1],
                    "pivot": pivot,
                    "translation": [40.0 + 90.0 * i as f64, 110.0, pivot[2] - min[2]],
                },
            })
        })
        .collect();
    let mut body = json!({
        "blend": { "mode": "single", "strategy": "speed" },
        "layerHeight": 0.2,
        "lineWidth": 0.45,
        "baseline": false,
        "compare": false,
        "includePreview": false,
        "includeGcode": true,
        "objects": objects,
        "printOrder": order,
    });
    if order == "sequential" {
        body["sequentialGantryMm"] = json!(30.0);
        body["sequentialClearanceMm"] = json!(30.0);
    }
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    let request: SliceRequest = serde_json::from_value(body).unwrap();
    let response = slice_request(&request, Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    response
}

/// On a plate printed one object at a time, the layer printed before the
/// second object's first is the first object's top. The check read it as the
/// layer under that first layer, and counted it all as standing on nothing:
/// two 20 mm boxes gave 1.7 times the unheld bead of the same plate printed
/// all at once. Each object's layers stand on their own stack now. Both
/// orders put the boxes at the same bed positions and print the same beads,
/// so the totals agree: 1339.56 mm each, 4e-13 mm apart from summing in
/// another order.
#[test]
fn objects_printed_one_at_a_time_stand_on_their_own_stacks() {
    let boxes = vec![profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], 20.0); 2];
    let (together, _) = plate_hold(&boxes, "all-at-once");
    let (apart, gcode) = plate_hold(&boxes, "sequential");
    assert!(gcode.contains(";OBJECT:"), "a plate of two objects");
    // A measure: the plate prints the same without it.
    assert_eq!(gcode, plate_slice(&boxes, "sequential", false).1);
    assert!(together.unheld_mm > 0.0, "{together:?}");
    assert!(
        (apart.unheld_mm - together.unheld_mm).abs() <= 1e-9 * together.unheld_mm,
        "all at once {:.1} mm, one at a time {:.1} mm\n{apart:?}",
        together.unheld_mm,
        apart.unheld_mm
    );
    assert!(
        apart.worst_layers.iter().all(|l| l.at[2] > 1.0),
        "a first layer stands on the bed: {apart:?}"
    );
}

/// The second object's real overhang still counts, one object at a time:
/// the T's shelf at Z 10, both sides of the stem, and nothing on its first
/// layer.
#[test]
fn an_overhang_on_the_second_object_still_stands_on_nothing() {
    let box_20 = profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], 20.0);
    let (part, _) = plate_hold(&[box_20, shelf_t()], "sequential");
    let shelf: Vec<_> = part
        .largest
        .iter()
        .filter(|p| (p.at[2] - 10.2).abs() < 0.05 && p.at[0] > 100.0)
        .collect();
    assert_eq!(shelf.len(), 2, "{part:?}");
    assert!(shelf.iter().all(|p| p.mm > 300.0), "{part:?}");
    assert!(
        part.largest.iter().all(|p| p.at[2] > 1.0),
        "a first layer stands on the bed: {part:?}"
    );
}

#[test]
fn the_check_leaves_the_gcode_alone() {
    let stl = wall_and_arm(45.0);
    let plain = slice_request(&request(&stl, json!({ "belt": ir3() })), Job::default()).unwrap();
    let checked = slice_request(
        &request(&stl, json!({ "belt": ir3(), "partHold": true })),
        Job::default(),
    )
    .unwrap();
    assert!(plain.part_hold.is_none());
    assert!(checked.part_hold.is_some());
    assert_eq!(plain.gcode, checked.gcode);
    let wire = serde_json::to_value(&plain).unwrap();
    assert!(wire.get("partHold").is_none());
}

/// The support stability report on a plate printed one object at a time:
/// the T's supports stand on the bed at its first layer, not on the box
/// printed before it. The report read the box's top as the layer under
/// them and called them unrested; both orders now report the same.
#[test]
fn supports_of_the_second_object_stand_on_the_bed() {
    let box_20 = profile_stl(&[[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]], 20.0);
    let plate = [box_20, shelf_t()];
    let report = |order: &str| {
        plate_response(
            &plate,
            order,
            json!({ "supports": true, "supportStability": true }),
        )
        .support_stability
        .expect("asked for supportStability")
    };
    let together = report("all-at-once");
    let apart = report("sequential");
    assert!(together.support_mm > 0.0, "{together:?}");
    assert_eq!(apart.unrested_layers, together.unrested_layers, "{apart:?}");
    assert!(
        (apart.unrested_mm - together.unrested_mm).abs() < 1e-6,
        "all at once {:.2} mm, one at a time {:.2} mm",
        together.unrested_mm,
        apart.unrested_mm
    );
}

#[test]
fn belt_needle_contacts() {
    for style in ["tree", "grid"] {
        let mut belt = ir3();
        belt["floorSupports"] = json!(true);
        let stl = wall_and_side_ledge(3.0);
        for on in [false, true] {
            let extra = json!({
                "belt": belt, "supports": true, "supportStyle": style,
                "supportBeltHoldThin": !on, "supportBeltAnchorMm": 10.0,
                "supportZGapMm": 0.0, "supportInterfaceLayers": 3,
                "supportBeltNeedles": on, "partHold": true, "includePreview": true
            });
            let response = slice_request(&request(&stl, extra), Job::default()).unwrap();
            assert!(response.sanity.ok, "{:?}", response.sanity.notes);
            if style == "tree" {
                let first = response
                    .layers
                    .iter()
                    .position(|l| {
                        l.paths.iter().any(|p| {
                            p.kind == "support-interface"
                                && (p.pts[0][0] - p.pts[1][0]).abs() > 20.0
                        })
                    })
                    .unwrap();
                // Measure the actual branch loops just below the first long interface.
                let mut centers: Vec<_> = response.layers[first - 1]
                    .paths
                    .iter()
                    .filter(|p| {
                        p.kind == "support" && p.pts.len() > 2 && p.pts.first() == p.pts.last()
                    })
                    .map(|p| {
                        let (lo, hi) = p
                            .pts
                            .iter()
                            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), pt| {
                                (lo.min(pt[0]), hi.max(pt[0]))
                            });
                        (lo + hi) * 0.5
                    })
                    .collect();
                centers.sort_by(f64::total_cmp);
                assert!(
                    centers.len() >= 6 && centers.windows(2).all(|w| w[1] - w[0] <= 4.6),
                    "{centers:?}"
                );
                assert!(
                    centers[0] < 9.8 && centers[centers.len() - 1] > 31.8,
                    "{centers:?}"
                );
            }
            let span = response.part_hold.unwrap().longest_span_mm;
            let lines: Vec<_> = response
                .layers
                .iter()
                .flat_map(|l| &l.paths)
                .filter(|p| p.kind == "support-interface")
                .map(|p| (p.pts[0][0] - p.pts[1][0]).abs())
                .collect();
            let moves = extrusion_moves(&response.gcode, "SUPPORT-INTERFACE");
            let tips = moves
                .iter()
                .filter(|(_, mm)| (mm - 0.45).abs() < 0.002)
                .count();
            eprintln!(
                "{style} {on} span={span} s={} tips={tips}",
                response.estimate.seconds
            );
            assert_eq!(tips, if on { 13 } else { 0 }, "{moves:?}");
            assert!(span < 6.0);
            assert_eq!(
                lines.iter().filter(|&&x| x > 20.0).count(),
                if on { 2 } else { 3 }
            );
            assert_eq!(
                lines.iter().filter(|&&x| (x - 0.45).abs() < 0.001).count(),
                if on { 13 } else { 0 }
            );
        }
    }
}

#[test]
fn belt_needles_require_a_backed_zero_gap_belt_interface() {
    let mut belt = ir3();
    belt["floorSupports"] = json!(true);
    let stl = wall_and_side_ledge(3.0);
    let base = json!({"belt":belt,"supports":true,"supportZGapMm":0.0,"supportBeltNeedles":true});
    for patch in [
        json!({"classic":true}),
        json!({"belt":null}),
        json!({"belt":ir3()}),
        json!({"supportZGapMm":null}),
        json!({"supportZGapMm":0.1}),
        json!({"supportInterfaceLayers":1}),
    ] {
        let mut extra = base.clone();
        extra
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let settings = lime_slice_core::SliceSettings::from_request(&request(&stl, extra));
        assert!(
            !settings.support_needle_contacts && !settings.support_hold_thin,
            "{patch}"
        );
    }
}
