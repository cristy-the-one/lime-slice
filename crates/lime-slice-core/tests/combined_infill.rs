//! Combined sparse infill: a layer prints one bead that stands in for the
//! sparse infill of the layers under it, back to the infill that holds it.
//! The bead must fill exactly that gap: its height is the sum of the real
//! heights of the layers it spans, whatever those heights are (adaptive
//! layers), whatever each layer prints (height ranges), and on a belt too.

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

/// One layer's sparse or solid infill on one side of a region split: the
/// height its beads are planned at and the true gap under them.
#[derive(Clone, Copy, Debug)]
struct BeadGap {
    layer: usize,
    z: f64,
    /// The layer's own height.
    height: f64,
    /// The bead height the extrusion is computed from.
    planned: f64,
    /// The real thickness from the bead's top, its layer's top, down to the
    /// top of the highest layer under it that printed infill there: the sum
    /// of the heights of the layers between. On a belt the preview's Z steps
    /// are along the tilted axis, so heights, not Z, measure it.
    gap: f64,
    /// A bead at its own layer's height over a gap taller than any bead may
    /// be: nothing under it printed infill for longer than a stack reaches,
    /// as under the lowest branch of a lightning tree. It bridges, which is
    /// not combining.
    over_air: bool,
    /// The layer under it printed only void fill there: a layer the bead
    /// stands in for fills the cells too narrow for its own sparse pattern,
    /// and the bead over them is laid as tall as the whole stack. Counted,
    /// not asserted: an overlap of areas, which no stacking of whole layers
    /// decides.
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

type Rect = [f64; 4];

fn bounds(pts: &[[f64; 2]]) -> Rect {
    pts.iter().fold(
        [f64::MAX, f64::MAX, f64::MIN, f64::MIN],
        |[x0, y0, x1, y1], p| [x0.min(p[0]), y0.min(p[1]), x1.max(p[0]), y1.max(p[1])],
    )
}

fn join(a: Rect, b: Rect) -> Rect {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

fn overlap(a: Rect, b: Rect) -> bool {
    a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

/// Every layer's sparse and solid infill, per side (`by_side` keys a path by
/// its strategy, as a region split prints toughness on one side and speed on
/// the other), with the bead height it was planned at and the gap it fills.
/// `cap` is the tallest bead the slice may lay.
fn bead_gaps(layers: &[PreviewLayer], by_side: bool, cap: f64) -> Vec<BeadGap> {
    let side = |strategy: &str| {
        if by_side {
            strategy.to_string()
        } else {
            String::new()
        }
    };
    // Each layer's infill boxes, per side.
    let held: Vec<Vec<(String, Rect, bool)>> = layers
        .iter()
        .map(|l| {
            l.paths
                .iter()
                .filter(|p| INFILL.contains(&p.kind.as_str()) && !p.pts.is_empty())
                .map(|p| (side(&p.strategy), bounds(&p.pts), p.kind == "gap-fill"))
                .collect()
        })
        .collect();
    let mut out = Vec::new();
    for (i, layer) in layers.iter().enumerate() {
        let mut groups: Vec<((String, &str), f64, Rect)> = Vec::new();
        let measured = |kind: &str| kind == "sparse" || kind == "solid";
        for p in layer
            .paths
            .iter()
            .filter(|p| measured(&p.kind) && p.pts.len() >= 2)
        {
            let key = (side(&p.strategy), p.kind.as_str());
            let planned = if p.bead_height > 1e-6 {
                p.bead_height
            } else {
                layer.height
            };
            match groups.iter_mut().find(|s| s.0 == key) {
                Some(s) => {
                    assert!(
                        (s.1 - planned).abs() < 1e-9,
                        "layer {i} prints {} beads of two heights on one side",
                        key.1
                    );
                    s.2 = join(s.2, bounds(&p.pts));
                }
                None => groups.push((key, planned, bounds(&p.pts))),
            }
        }
        for ((key, _), planned, area) in groups {
            let holds = |j: usize, void: bool| {
                held[j]
                    .iter()
                    .any(|(k, r, v)| *k == key && *v == void && overlap(*r, area))
            };
            let under = (0..i).rev().find(|&j| holds(j, false) || holds(j, true));
            let Some(j) = under else { continue };
            let gap: f64 = layers[j + 1..=i].iter().map(|l| l.height).sum();
            let only_void = !holds(j, false);
            out.push(BeadGap {
                layer: i,
                z: layer.z,
                height: layer.height,
                planned,
                gap,
                over_air: (planned - layer.height).abs() < 1e-9 && gap > cap + 1e-9,
                over_void_fill: only_void && planned > gap + 1e-9,
            });
        }
    }
    out
}

/// The distribution as a table row: layers measured, combined ones, exact,
/// short, over, the worst of each sign, and own beads over air.
fn summary(name: &str, gaps: &[BeadGap]) -> String {
    let combined = gaps
        .iter()
        .filter(|g| !g.over_air && (g.planned > g.height + 1e-9 || g.gap > g.height + 1e-9))
        .count();
    let air = gaps.iter().filter(|g| g.over_air).count();
    let void = gaps.iter().filter(|g| g.over_void_fill).count();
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
        "{name}: {} infill layers, {combined} combined, {exact} exact, {} short (worst {:.1} %), {} over (worst +{:.1} %), {air} own beads over air, {void} over void fill of a stacked layer",
        gaps.len(),
        short.len(),
        worst(&short, true),
        over.len(),
        worst(&over, false),
    )
}

fn slice_gaps(mesh: &str, extra: Value, by_side: bool, cap: f64) -> Vec<BeadGap> {
    let response = slice_request(&request(mesh, extra), Job::default()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    bead_gaps(&response.layers, by_side, cap)
}

/// Every bead fills exactly its gap, and some do combine.
fn assert_exact(name: &str, gaps: &[BeadGap]) {
    eprintln!("{}", summary(name, gaps));
    let wrong: Vec<String> = gaps
        .iter()
        .filter(|g| g.wrong())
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
}

/// The tallest bead: the nozzle for 3D gyroid, `0.75 ×` it otherwise.
const GYROID_CAP: f64 = 0.4;
const SPEED_CAP: f64 = 0.3;

fn toughness() -> Value {
    json!({"mode": "single", "strategy": "toughness"})
}

fn adaptive(blend: Value) -> Value {
    json!({"blend": blend, "adaptive": true, "adaptiveMin": 0.08, "adaptiveMax": 0.2})
}

/// Adaptive slope_ramp on Toughness: the ramp thins the layers over its
/// slope, so a bead spans layers of different heights. Layer 39 at Z 7.88 is
/// 0.08 mm and its bead stood in for a 0.2 mm layer as well, a 0.28 mm gap,
/// but was sized 0.16 mm.
#[test]
fn adaptive_toughness_beads_fill_their_gap() {
    let gaps = slice_gaps("slope_ramp.stl", adaptive(toughness()), false, GYROID_CAP);
    assert_exact("adaptive toughness", &gaps);
}

/// The toughness side of a region split combines; the speed side may too
/// at fine layers. Each side's beads fill their own gap.
#[test]
fn adaptive_region_beads_fill_their_gap() {
    let gaps = slice_gaps(
        "slope_ramp.stl",
        adaptive(json!({"mode": "byRegion", "axis": "x", "atMm": 20.0})),
        true,
        GYROID_CAP,
    );
    assert_exact("adaptive region", &gaps);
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
        SPEED_CAP,
    );
    assert_exact("adaptive lines", &gaps);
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
        GYROID_CAP,
    );
    assert_exact("toughness, solid range", &gaps);
}

/// The golden adaptive row: toughness at the bottom into speed above, so
/// the stack's limits change from layer to layer as well as the heights.
#[test]
fn adaptive_layer_blend_beads_fill_their_gap() {
    let gaps = slice_gaps(
        "lime_hull.stl",
        adaptive(json!({"mode": "byLayer", "bottomMm": 2.0, "transitionMm": 2.0})),
        false,
        GYROID_CAP,
    );
    assert_exact("adaptive layer blend", &gaps);
    // The golden adaptive row's blend: gyroid stacks of two up to 5.5 mm,
    // then grid, which does not combine, in the same interior run.
    let golden = slice_gaps(
        "calibration_cube_20mm.stl",
        adaptive(json!({"mode": "byLayer", "bottomMm": 4.0, "transitionMm": 6.0})),
        false,
        GYROID_CAP,
    );
    assert_exact("adaptive layer blend, cube", &golden);
}

/// On a belt the layers are planes at 45°; combined beads stand in for
/// whole planes the same way, and a solid height range ends the stack there
/// as it does on a flat bed.
#[test]
fn belt_beads_fill_their_gap() {
    let belt = json!({ "angleDeg": 45.0, "axis": "z", "direction": 1, "widthMm": 250.0, "copies": 1, "gapMm": 5.0 });
    let flat = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({"blend": toughness(), "belt": belt}),
        false,
        GYROID_CAP,
    );
    assert_exact("belt toughness", &flat);
    let ranged = slice_gaps(
        "calibration_cube_20mm.stl",
        json!({"blend": toughness(), "belt": belt, "heightRanges": [{"z": [8.1, 9.9], "infill": 1.0}]}),
        false,
        GYROID_CAP,
    );
    assert_exact("belt toughness, solid range", &ranged);
    let fine = slice_gaps(
        "slope_ramp.stl",
        json!({"blend": toughness(), "belt": belt, "adaptive": true, "adaptiveMin": 0.08, "adaptiveMax": 0.2}),
        false,
        GYROID_CAP,
    );
    assert_exact("belt adaptive toughness", &fine);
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
        let gaps = slice_gaps(mesh, extra, by_side, GYROID_CAP);
        assert_exact(name, &gaps);
    }
}
