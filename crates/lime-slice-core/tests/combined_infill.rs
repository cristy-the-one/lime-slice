//! Combined sparse infill: a layer prints one bead that stands in for the
//! sparse infill of the layers under it, back to the infill that holds it.
//! The bead must fill exactly that gap: its height is the sum of the real
//! heights of the layers it spans, whatever those heights are (adaptive
//! layers), whatever each layer prints (height ranges, modifier volumes),
//! and on a belt too.

use base64::Engine;
use lime_slice_core::{slice_request, Job, PreviewLayer, SliceRequest};
use serde_json::{json, Value};

fn sample(name: &str) -> Vec<u8> {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../samples")
        .join(name);
    std::fs::read(path).unwrap()
}

fn request(mesh: &str, extra: Value) -> SliceRequest {
    let mut body = json!({
        "filename": mesh,
        "dataB64": base64::engine::general_purpose::STANDARD.encode(sample(mesh)),
        "layerHeight": 0.2,
        "lineWidth": 0.45,
        "baseline": false,
        "compare": false,
        "includePreview": true,
        "includeGcode": false,
    });
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    serde_json::from_value(body).unwrap()
}

/// What holds a bead from below: infill of any kind, gap fill included.
const INFILL: [&str; 6] = ["sparse", "solid", "top", "infill", "bridge", "gap-fill"];

/// One sparse or solid infill path: the height it is planned at and the
/// true gap under it.
#[derive(Clone, Copy, Debug)]
struct BeadGap {
    layer: usize,
    z: f64,
    /// The layer's own height.
    height: f64,
    /// The bead height the extrusion is computed from.
    planned: f64,
    /// The real thickness from the bead's top, its layer's top, down to the
    /// top of the highest layer under it that printed infill under this
    /// path (its box meets the path's box): the sum of the heights of the
    /// layers between. On a belt the preview's Z steps are along the tilted
    /// axis, so heights, not Z, measure it.
    gap: f64,
    /// A bead at its own layer's height over a gap taller than any bead may
    /// be: nothing under it printed infill for longer than a stack reaches.
    /// It bridges, which is not combining. Each case names how many it has.
    over_air: bool,
    /// The layer under it printed only void fill there, and the bead is
    /// taller than that gap: a layer the bead stands in for filled the cells
    /// too narrow for its own pattern. Each case names how many it has.
    over_void_fill: bool,
}

impl BeadGap {
    fn error(&self) -> f64 {
        self.planned / self.gap - 1.0
    }

    fn wrong(&self) -> bool {
        !self.over_air && !self.over_void_fill && self.error().abs() >= 1e-6
    }
}

/// How a case is measured.
#[derive(Clone, Copy)]
struct Rule {
    /// The tallest bead the slice may lay, mm.
    cap: f64,
    /// How near infill under a point must be to hold it, mm: more than the
    /// spacing of the sparse lines (about 1 mm at 48 % gyroid, 2 mm for
    /// lines at 23 %, whose lines lie at the same place on every layer), so
    /// a pattern that moves from layer to layer still finds its own lines.
    /// Lightning branches move further between layers: 4 mm there.
    near_mm: f64,
    /// A modifier footprint, `[x0, y0, x1, y1]`. Points within `near_mm` of
    /// its edge are left out: there the base zone's beads and the volume's
    /// meet edge to edge, and which zone's layer is under a point is a
    /// question of where the edge is, not of stacking.
    edge: Option<[f64; 4]>,
}

/// 3D gyroid stacks up to the nozzle (0.4 mm), other patterns to `0.75 ×`.
const GYROID: Rule = Rule {
    cap: 0.4,
    near_mm: 1.5,
    edge: None,
};
const LINES: Rule = Rule {
    cap: 0.3,
    near_mm: 1.5,
    edge: None,
};
const LIGHTNING: Rule = Rule {
    cap: 0.4,
    near_mm: 4.0,
    edge: None,
};

/// Points every half millimetre along `pts`.
fn samples(pts: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut out = Vec::new();
    for w in pts.windows(2) {
        let n = (((w[1][0] - w[0][0]).hypot(w[1][1] - w[0][1])) / 0.5)
            .ceil()
            .max(1.0) as usize;
        for k in 0..n {
            let t = k as f64 / n as f64;
            out.push([
                w[0][0] + (w[1][0] - w[0][0]) * t,
                w[0][1] + (w[1][1] - w[0][1]) * t,
            ]);
        }
    }
    if let Some(last) = pts.last() {
        out.push(*last);
    }
    out
}

/// One layer's infill points by 1 mm cell: side, point, void fill or not.
type Grid = std::collections::HashMap<(i64, i64), Vec<(String, [f64; 2], bool)>>;

fn cell(p: [f64; 2]) -> (i64, i64) {
    (p[0].floor() as i64, p[1].floor() as i64)
}

/// Whether `grid` has infill of `side` within `near_mm` of `p`: `Some(true)`
/// when only void fill, `Some(false)` when other infill, `None` when none.
fn near(grid: &Grid, side: &str, p: [f64; 2], near_mm: f64) -> Option<bool> {
    let (cx, cy) = cell(p);
    let reach = near_mm.ceil() as i64;
    let mut void = None;
    for x in cx - reach..=cx + reach {
        for y in cy - reach..=cy + reach {
            for (s, q, v) in grid.get(&(x, y)).into_iter().flatten() {
                if s == side && (q[0] - p[0]).hypot(q[1] - p[1]) <= near_mm {
                    if !v {
                        return Some(false);
                    }
                    void = Some(true);
                }
            }
        }
    }
    void
}

/// Every sparse and solid infill path, with the bead height it was planned
/// at and the gap it fills. Each point along the path finds the highest
/// layer below with infill within `rule.near_mm`; the path's gap is the one most
/// of its points find (the median), so a bead along the edge of another
/// zone is measured on its own side. `by_side` keys a path by its strategy,
/// as a region split prints toughness on one side and speed on the other.
fn bead_gaps(layers: &[PreviewLayer], by_side: bool, rule: Rule) -> Vec<BeadGap> {
    let cap = rule.cap;
    let at_edge = |q: [f64; 2]| {
        rule.edge.is_some_and(|[x0, y0, x1, y1]| {
            let inside = q[0] > x0 - rule.near_mm
                && q[0] < x1 + rule.near_mm
                && q[1] > y0 - rule.near_mm
                && q[1] < y1 + rule.near_mm;
            let deep = q[0] > x0 + rule.near_mm
                && q[0] < x1 - rule.near_mm
                && q[1] > y0 + rule.near_mm
                && q[1] < y1 - rule.near_mm;
            inside && !deep
        })
    };
    let side = |strategy: &str| {
        if by_side {
            strategy.to_string()
        } else {
            String::new()
        }
    };
    let grids: Vec<Grid> = layers
        .iter()
        .map(|l| {
            let mut grid = Grid::new();
            for p in l
                .paths
                .iter()
                .filter(|p| INFILL.contains(&p.kind.as_str()) && !p.pts.is_empty())
            {
                for q in samples(&p.pts) {
                    grid.entry(cell(q)).or_default().push((
                        side(&p.strategy),
                        q,
                        p.kind == "gap-fill",
                    ));
                }
            }
            grid
        })
        .collect();
    let mut out = Vec::new();
    for (i, layer) in layers.iter().enumerate() {
        let measured = |kind: &str| kind == "sparse" || kind == "solid";
        for p in layer
            .paths
            .iter()
            .filter(|p| measured(&p.kind) && p.pts.len() >= 2)
        {
            let key = side(&p.strategy);
            let planned = if p.bead_height > 1e-6 {
                p.bead_height
            } else {
                layer.height
            };
            // Each point's holder: the layer and whether it is void fill.
            let mut found: Vec<(usize, bool)> = samples(&p.pts)
                .into_iter()
                .filter(|&q| !at_edge(q))
                .filter_map(|q| {
                    (0..i)
                        .rev()
                        .find_map(|j| near(&grids[j], &key, q, rule.near_mm).map(|void| (j, void)))
                })
                .collect();
            if found.is_empty() {
                continue;
            }
            found.sort_unstable();
            let (j, void) = found[found.len() / 2];
            let gap: f64 = layers[j + 1..=i].iter().map(|l| l.height).sum();
            out.push(BeadGap {
                layer: i,
                z: layer.z,
                height: layer.height,
                planned,
                gap,
                over_air: (planned - layer.height).abs() < 1e-9 && gap > cap + 1e-9,
                over_void_fill: void && planned > gap + 1e-9,
            });
        }
    }
    out
}

/// The layers that have any of `pick`, as `index (z)`.
fn layers_of(gaps: &[BeadGap], pick: impl Fn(&BeadGap) -> bool) -> Vec<String> {
    let mut out: Vec<String> = gaps
        .iter()
        .filter(|g| pick(g))
        .map(|g| format!("{} ({:.3})", g.layer, g.z))
        .collect();
    out.dedup();
    out
}

/// The distribution as a table row: paths measured, combined ones, exact,
/// short, over, the worst of each sign, and the two named exceptions.
fn summary(name: &str, gaps: &[BeadGap]) -> String {
    let combined = gaps
        .iter()
        .filter(|g| !g.over_air && (g.planned > g.height + 1e-9 || g.gap > g.height + 1e-9))
        .count();
    let exact = gaps
        .iter()
        .filter(|g| !g.over_air && !g.over_void_fill && !g.wrong())
        .count();
    let short: Vec<&BeadGap> = gaps
        .iter()
        .filter(|g| g.wrong() && g.error() < 0.0)
        .collect();
    let over: Vec<&BeadGap> = gaps
        .iter()
        .filter(|g| g.wrong() && g.error() > 0.0)
        .collect();
    let worst = |v: &[&BeadGap], low: bool| {
        v.iter()
            .map(|g| g.error())
            .fold(0.0f64, |a, e| if low { a.min(e) } else { a.max(e) })
            * 100.0
    };
    format!(
        "{name}: {} infill paths, {combined} combined, {exact} exact, {} short (worst {:.1} %) on layers {:?}, {} over (worst +{:.1} %) on layers {:?}, over air on layers {:?}, over void fill on layers {:?}",
        gaps.len(),
        short.len(),
        worst(&short, true),
        layers_of(gaps, |g| g.wrong() && g.error() < 0.0),
        over.len(),
        worst(&over, false),
        layers_of(gaps, |g| g.wrong() && g.error() > 0.0),
        layers_of(gaps, |g| g.over_air),
        layers_of(gaps, |g| g.over_void_fill),
    )
}

fn slice_gaps(mesh: &str, extra: Value, by_side: bool, rule: Rule) -> Vec<BeadGap> {
    let response = slice_request(&request(mesh, extra), Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    bead_gaps(&response.layers, by_side, rule)
}

/// Every bead fills exactly its gap, some do combine, and the exceptions
/// are as many layers as named: `air` layers with own-height beads over
/// air, `void` layers with a bead over the void fill of a stacked layer, and
/// `sliver` layers with a bead short of its gap for the reason the case
/// names: the top layer of the stack under it printed no infill there (an
/// interior too thin for the pattern, which a whole-layer plan cannot see),
/// or a lightning branch with no branch near it on the layer below. No bead
/// is ever over its gap.
fn assert_exact(name: &str, gaps: &[BeadGap], air: usize, void: usize, sliver: usize) {
    let report = summary(name, gaps);
    eprintln!("{report}");
    let short = layers_of(gaps, |g| g.wrong() && g.error() < 0.0);
    assert_eq!(short.len(), sliver, "{report}");
    let wrong: Vec<String> = gaps
        .iter()
        .filter(|g| g.wrong() && (sliver == 0 || g.error() > 0.0))
        .map(|g| {
            format!(
                "layer {} z {:.3} ({:.3} thick): bead {:.3} over a {:.3} gap",
                g.layer, g.z, g.height, g.planned, g.gap
            )
        })
        .collect();
    assert!(wrong.is_empty(), "{name}: {}", wrong.join("; "));
    assert!(
        gaps.iter().any(|g| !g.over_air && g.gap > g.height + 1e-6),
        "{name}: no layer combined"
    );
    assert_eq!(layers_of(gaps, |g| g.over_air).len(), air, "{report}");
    assert_eq!(
        layers_of(gaps, |g| g.over_void_fill).len(),
        void,
        "{report}"
    );
}

fn toughness() -> Value {
    json!({"mode": "single", "strategy": "toughness"})
}

fn adaptive(blend: Value) -> Value {
    json!({"blend": blend, "adaptive": true, "adaptiveMin": 0.08, "adaptiveMax": 0.2})
}

fn ir3() -> Value {
    json!({ "angleDeg": 45.0, "axis": "z", "direction": 1, "widthMm": 250.0, "copies": 1, "gapMm": 5.0 })
}

/// Adaptive slope_ramp on Toughness: the ramp thins the layers over its
/// slope, so a bead spans layers of different heights. Layer 39 at Z 7.88 is
/// 0.08 mm and its bead stood in for a 0.2 mm layer as well, a 0.28 mm gap,
/// but was sized 0.16 mm.
#[test]
fn adaptive_toughness_beads_fill_their_gap() {
    let gaps = slice_gaps("slope_ramp.stl", adaptive(toughness()), false, GYROID);
    assert_exact("adaptive toughness", &gaps, 0, 0, 0);
}

/// The toughness side of a region split combines; the speed side may too
/// at fine layers. Each side's beads fill their own gap.
#[test]
fn adaptive_region_beads_fill_their_gap() {
    let gaps = slice_gaps(
        "slope_ramp.stl",
        adaptive(json!({"mode": "byRegion", "axis": "x", "atMm": 20.0})),
        true,
        GYROID,
    );
    assert_exact("adaptive region", &gaps, 0, 0, 0);
}

/// A weight of 0.3 prints lines that combine two layers under `0.75 ×` the
/// nozzle: at fine adaptive layers a pair may not fit, and a stack of two
/// is whatever its two heights add up to.
#[test]
fn adaptive_lines_beads_fill_their_gap() {
    let gaps = slice_gaps(
        "slope_ramp.stl",
        json!({
            "blend": {"mode": "weight", "toughness": 0.3},
            "adaptive": true, "adaptiveMin": 0.08, "adaptiveMax": 0.2,
        }),
        false,
        LINES,
    );
    // Layer 183 at Z 19.40, near the ramp's top: the stack under it ends on
    // layer 181, whose interior there is too thin for any line, so the
    // bead stands 0.32 mm over the infill of layer 179 and is sized 0.16.
    assert_exact("adaptive lines", &gaps, 0, 0, 1);
}

/// A height range that prints solid infill breaks the sparse stack: the
/// layer under it keeps its own sparse bead, and the bead over it does not
/// reach down into the solid range.
#[test]
fn a_solid_height_range_ends_the_stack_on_both_sides() {
    let gaps = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({"blend": toughness(), "heightRanges": [{"z": [8.1, 9.9], "infill": 1.0}]}),
        false,
        GYROID,
    );
    assert_exact("toughness, solid range", &gaps, 0, 0, 0);
}

/// A modifier volume that prints solid infill from Z 5.1 to 7.1 in the
/// middle of a gyroid cube. On main the layer under it (Z 5.0) was left to
/// a bead of the layer over it, which in the box's footprint is the box's
/// own solid layer at 0.2 mm (-50 %), and the first sparse bead over it
/// (Z 7.2) was laid two layers tall over the box's last solid layer
/// (+100 %). Where its footprint starts and ends, every stack of
/// the layer ends: no layer under the box is left to a bead the box does not
/// lay, and the first bead over it does not reach down into the box's last
/// solid layer. Between, the gyroid around the box stacks on its own.
#[test]
fn a_solid_modifier_volume_ends_the_stack_on_both_sides() {
    let gaps = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({
            "blend": toughness(),
            "modifierVolumes": [{"kind": "box", "center": [10, 10, 6.1], "size": [8, 8, 2], "infill": 1.0}],
        }),
        false,
        Rule {
            edge: Some([6.0, 6.0, 14.0, 14.0]),
            ..GYROID
        },
    );
    assert_exact("toughness, solid box", &gaps, 0, 0, 0);
}

/// The golden adaptive row: toughness at the bottom into speed above, so
/// the stack's limits change from layer to layer as well as the heights.
#[test]
fn adaptive_layer_blend_beads_fill_their_gap() {
    let gaps = slice_gaps(
        "lime_hull.stl",
        adaptive(json!({"mode": "byLayer", "bottomMm": 2.0, "transitionMm": 2.0})),
        false,
        LIGHTNING,
    );
    // Layer 119 at Z 24.0 is the lowest layer of grown lightning; the five
    // layers under it have no branches. It bridges at its own height. On
    // layer 125 (Z 25.2) a branch has no branch within 4 mm on the layer
    // under it: speed's lightning does not stack at 0.2 mm (two layers are
    // over 0.75 × the nozzle), so that is the tree's shape, not a stack.
    assert_exact("adaptive layer blend", &gaps, 1, 0, 1);
    // The golden adaptive row's blend: gyroid stacks of two up to 5.5 mm,
    // then grid, which does not combine, in the same interior run.
    let golden = slice_gaps(
        "calibration_cube_20mm.stl",
        adaptive(json!({"mode": "byLayer", "bottomMm": 4.0, "transitionMm": 6.0})),
        false,
        LIGHTNING,
    );
    // Layer 79 at Z 16.0 is the lowest the speed end's lightning prints: it
    // is pruned deeper than its range under the roof, so nothing under it
    // since the grid ends. It and a branch on layer 80 bridge at their own
    // height; a branch on layer 86 has none within 4 mm on the layer under
    // it. Speed's lightning does not stack at 0.2 mm, so these are the
    // pattern's shape, not stacks.
    assert_exact("adaptive layer blend, cube", &golden, 2, 0, 1);
    // Speed at 0.1 mm stacks three layers; a box that turns its lightning
    // into 30 % grid stacks on its own walk inside its footprint. Five
    // layers (Z 9.5, 12.5, 14.0, 16.7, 18.2) carry the lowest piece of a
    // lightning branch: the layers under it have branches, which the clip to
    // the interior drops, so nothing prints there. Main has five such layers
    // too (Z 9.3, 12.3, 13.8, 16.8, 18.3).
    let boxed = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({
            "blend": {"mode": "single", "strategy": "speed"},
            "layerHeight": 0.1,
            "modifierVolumes": [{"kind": "box", "center": [10, 10, 10], "size": [10, 10, 30], "infill": 0.3}],
        }),
        false,
        Rule {
            cap: 0.3,
            edge: Some([5.0, 5.0, 15.0, 15.0]),
            ..LIGHTNING
        },
    );
    assert_exact("speed 0.1, grid box", &boxed, 0, 0, 5);
}

/// On a belt the layers are planes at 45°; combined beads stand in for
/// whole planes the same way, and a solid height range ends the stack there
/// as it does on a flat bed.
#[test]
fn belt_beads_fill_their_gap() {
    let flat = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({"blend": toughness(), "belt": ir3()}),
        false,
        GYROID,
    );
    // Layer 13 is in the wedge where the first belt planes cut the cube:
    // the stack under it ends on layer 11, which prints no infill there.
    // Layers 7, 9 and 133 lay their bead over void fill that the layer
    // under them printed in a strip too narrow for the gyroid.
    assert_exact("belt toughness", &flat, 0, 3, 1);
    let ranged = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({"blend": toughness(), "belt": ir3(), "heightRanges": [{"z": [8.1, 9.9], "infill": 1.0}]}),
        false,
        GYROID,
    );
    // The same wedge (layer 13) and void fill (layers 7 and 9); the range's
    // solid layers end the stacks around it.
    assert_exact("belt toughness, solid range", &ranged, 0, 2, 1);
    let fine = slice_gaps(
        "slope_ramp.stl",
        json!({"blend": toughness(), "belt": ir3(), "adaptive": true, "adaptiveMin": 0.08, "adaptiveMax": 0.2}),
        false,
        GYROID,
    );
    // The ramp's wedge on the first belt planes: layer 20's stack under it
    // ends on a layer with no infill there, and layer 12 lays its bead over
    // the void fill of the layer under it.
    assert_exact("belt adaptive toughness", &fine, 0, 1, 1);
}

/// Equal layers: every stack is a whole number of layers.
#[test]
fn uniform_beads_fill_their_gap() {
    for (name, mesh, extra, by_side) in [
        (
            "uniform toughness",
            "slope_ramp.stl",
            json!({"blend": toughness()}),
            false,
        ),
        (
            "uniform lines 0.1",
            "calibration_cube_20mm.stl",
            json!({"blend": {"mode": "weight", "toughness": 0.3}, "layerHeight": 0.1}),
            false,
        ),
        (
            "uniform region",
            "slope_ramp.stl",
            json!({"blend": {"mode": "byRegion", "axis": "x", "atMm": 20.0}}),
            true,
        ),
        (
            "uniform weight 0.8",
            "lime_hull.stl",
            json!({"blend": {"mode": "weight", "toughness": 0.8}}),
            false,
        ),
    ] {
        let gaps = slice_gaps(mesh, extra, by_side, GYROID);
        assert_exact(name, &gaps, 0, 0, 0);
    }
}

/// The same measurement on cases this change does not settle, printed for
/// the record: run with `--ignored --nocapture`.
#[test]
#[ignore]
fn report_unsettled_cases() {
    let belt = |mesh: &str| {
        slice_gaps(
            mesh,
            json!({"blend": toughness(), "belt": ir3(), "adaptive": true, "adaptiveMin": 0.05, "adaptiveMax": 0.3}),
            false,
            GYROID,
        )
    };
    eprintln!(
        "{}",
        summary("belt adaptive lime_hull", &belt("lime_hull.stl"))
    );
    eprintln!(
        "{}",
        summary("belt adaptive arc_post", &belt("arc_post.stl"))
    );
    for h in [0.1, 0.12, 0.15] {
        let gaps = slice_gaps(
            "calibration_cube_20mm.stl",
            json!({"blend": {"mode": "single", "strategy": "speed"}, "layerHeight": h}),
            false,
            Rule {
                cap: 0.3,
                ..LIGHTNING
            },
        );
        eprintln!("{}", summary(&format!("speed cube {h}"), &gaps));
    }
}

/// Print time and filament of the cases this change moves on equal layers,
/// for the record: run with `--ignored --nocapture`.
#[test]
#[ignore]
fn report_costs() {
    let speed = json!({"mode": "single", "strategy": "speed"});
    let grid_box =
        json!([{"kind": "box", "center": [10, 10, 10], "size": [10, 10, 30], "infill": 0.3}]);
    let solid_box =
        json!([{"kind": "box", "center": [10, 10, 6.1], "size": [8, 8, 2], "infill": 1.0}]);
    let cases = [
        (
            "speed cube 0.10",
            "calibration_cube_20mm.stl",
            json!({"blend": speed, "layerHeight": 0.1}),
        ),
        (
            "speed cube 0.12",
            "calibration_cube_20mm.stl",
            json!({"blend": speed, "layerHeight": 0.12}),
        ),
        (
            "speed cube 0.15",
            "calibration_cube_20mm.stl",
            json!({"blend": speed, "layerHeight": 0.15}),
        ),
        (
            "speed lime_hull 0.10",
            "lime_hull.stl",
            json!({"blend": speed, "layerHeight": 0.1}),
        ),
        (
            "speed lime_hull 0.12",
            "lime_hull.stl",
            json!({"blend": speed, "layerHeight": 0.12}),
        ),
        (
            "speed overhang_ledge 0.10",
            "overhang_ledge.stl",
            json!({"blend": speed, "layerHeight": 0.1}),
        ),
        (
            "speed cube 0.10, grid box",
            "calibration_cube_20mm.stl",
            json!({"blend": speed, "layerHeight": 0.1, "modifierVolumes": grid_box}),
        ),
        (
            "toughness cube, solid box",
            "calibration_cube_20mm.stl",
            json!({"blend": toughness(), "modifierVolumes": solid_box}),
        ),
        (
            "toughness lime_hull, sparse box",
            "lime_hull.stl",
            json!({"blend": toughness(), "modifierVolumes": [{"kind": "box", "center": [0, 0, 14], "size": [20, 10, 10], "infill": 0.3}]}),
        ),
        (
            "toughness lime_hull, solid cylinder",
            "lime_hull.stl",
            json!({"blend": toughness(), "modifierVolumes": [{"kind": "cylinder", "center": [0, 0, 14], "size": [8, 8, 6], "infill": 1.0}]}),
        ),
    ];
    for (name, mesh, extra) in cases {
        let mut extra = extra;
        extra["includeGcode"] = json!(true);
        let r = slice_request(&request(mesh, extra), Job::default()).unwrap();
        let hash = r.gcode.bytes().fold(0xcbf29ce484222325u64, |h, b| {
            (h ^ b as u64).wrapping_mul(0x100000001b3)
        });
        eprintln!(
            "COST {name}: {:.1} s, {:.3} g, gcode {hash:016x}",
            r.estimate.seconds, r.estimate.filament_g
        );
    }
}
