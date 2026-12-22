//! Where a support meets the part it holds, on a belt: the part comes out
//! firm, nothing is welded, and the rows between the two lie on something.
//! And what the shell on the other side of such a slope lies on, inside.
//! Read from every bead of the slice, as `slice_beads` gives them.

use crate::profile::{profile_stl, pulled_stl};
use base64::Engine;
use lime_slice_core::{
    slice_beads, Bead, Job, PathKind, SliceRequest, SliceResponse, SlicedBeads, Watch,
};
use serde_json::{json, Value};
use std::collections::HashMap;

const LAYER: f64 = 0.2;
const BEAD: f64 = 0.45;
const WIDTH: f64 = 12.0;

fn request(stl: &str, extra: Value) -> SliceRequest {
    let mut body = json!({
        "filename": "part.stl",
        "dataB64": base64::engine::general_purpose::STANDARD.encode(stl.as_bytes()),
        "layerHeight": LAYER,
        "lineWidth": BEAD,
        "baseline": false,
        "compare": false,
        "includePreview": false,
        "includeGcode": true,
        "supports": true,
        "belt": {
            "angleDeg": 45.0,
            "axis": "z",
            "direction": 1,
            "widthMm": 250.0,
            "copies": 1,
            "gapMm": 5.0,
            "floorSupports": true,
        },
    });
    for (key, value) in extra.as_object().unwrap() {
        body[key] = value.clone();
    }
    serde_json::from_value(body).unwrap()
}

fn sliced(stl: &str, extra: Value) -> SliceResponse {
    let response = slice_beads(&request(stl, extra), Job::default(), &Watch::idle()).unwrap();
    assert!(response.sanity.ok, "{:?}", response.sanity.notes);
    response
}

fn is_support(bead: &Bead) -> bool {
    matches!(bead.kind, PathKind::Support | PathKind::SupportInterface)
}

fn length(bead: &Bead) -> f64 {
    (bead.to[0] - bead.from[0]).hypot(bead.to[1] - bead.from[1])
}

/// Points every 0.1 mm along `bead`, each with the length it stands for.
fn walk(bead: &Bead) -> impl Iterator<Item = ([f64; 3], f64)> + '_ {
    let steps = (length(bead) / 0.1).ceil().max(1.0);
    (0..steps as usize).map(move |k| {
        let t = (k as f64 + 0.5) / steps;
        let at = |i: usize| bead.from[i] + (bead.to[i] - bead.from[i]) * t;
        ([at(0), at(1), at(2)], length(bead) / steps)
    })
}

/// Beads in squares, to look up what lies near a point.
#[derive(Default)]
struct Laid<'a> {
    squares: HashMap<[i64; 2], Vec<&'a Bead>>,
}

/// The square `v` falls in, 2 mm wide.
fn square(v: f64) -> i64 {
    (v / 2.0).floor() as i64
}

impl<'a> Laid<'a> {
    /// `nearest` sees a bead up to 0.7 mm away.
    fn lay(&mut self, bead: &'a Bead) {
        let squares = |k: usize| {
            let (a, b) = (bead.from[k], bead.to[k]);
            square(a.min(b) - 0.7)..=square(a.max(b) + 0.7)
        };
        for i in squares(0) {
            for j in squares(1) {
                self.squares.entry([i, j]).or_default().push(bead);
            }
        }
    }

    /// How far off `p` the nearest centreline of the beads `want` picks runs.
    fn nearest(&self, p: [f64; 3], want: impl Fn(&Bead) -> bool) -> f64 {
        let near = self.squares.get(&[square(p[0]), square(p[1])]);
        near.into_iter()
            .flatten()
            .filter(|b| want(b))
            .map(|b| {
                let (d, e) = (
                    [b.to[0] - b.from[0], b.to[1] - b.from[1]],
                    [p[0] - b.from[0], p[1] - b.from[1]],
                );
                let long = d[0] * d[0] + d[1] * d[1];
                let t = if long > 0.0 {
                    ((d[0] * e[0] + d[1] * e[1]) / long).clamp(0.0, 1.0)
                } else {
                    0.0
                };
                (e[0] - d[0] * t).hypot(e[1] - d[1] * t)
            })
            .fold(9.0, f64::min)
    }
}

/// What a slice says about the support's hold on the part.
#[derive(Debug, Default)]
struct Contact {
    /// Plastic in the 0.8 mm over the face, against what fills it.
    fill: f64,
    /// The share of bead by the face that went down with nothing of the part
    /// under it nor beside it.
    loose: f64,
    /// Where part and support touch, mm².
    welded: f64,
    /// The longest stretch of contact row over nothing, mm.
    span: f64,
}

/// A bead lies on another when a sixth of its width does.
const ON: f64 = BEAD * 5.0 / 6.0;

/// Where the middle of `bead` at `p` lies in the part's own frame.
fn in_part(sliced: &SlicedBeads, bead: &Bead, p: [f64; 3]) -> [f64; 3] {
    let p = [p[0], p[1], p[2] - bead.height * 0.5];
    [0, 1, 2].map(|r| {
        let row = &sliced.frame[r];
        (0..3).map(|c| row[c] * p[c]).sum::<f64>() + row[3]
    })
}

/// Reads the contact of a slice. `depth` tells how far a point of the part is
/// inside the face being looked at, mm, and `area` the size of that face.
fn contact(reply: &SliceResponse, depth: impl Fn([f64; 3]) -> Option<f64>, area: f64) -> Contact {
    const SHELL: f64 = 0.8;
    let sliced = reply.beads.as_ref().unwrap();
    let mut out = Contact::default();
    let (mut skin, mut loose) = (0.0, 0.0);
    let mut below = Laid::default();
    let mut top = f64::NEG_INFINITY;
    for layer in &sliced.layers {
        let beads = &sliced.beads[layer.bead_start..][..layer.bead_count];
        // The gap under a face born whole may be a layer with no bead at all.
        if layer.z_mm - layer.height_mm > top + 0.01 {
            below = Laid::default();
        }
        top = layer.z_mm;
        let mut now = Laid::default();
        let mut run = 0.0;
        for bead in beads {
            let support = is_support(bead);
            for (p, mm) in walk(bead) {
                let other = |b: &Bead| is_support(b) != support;
                for laid in [&below, &now] {
                    out.welded += mm * (BEAD - laid.nearest(p, other)).max(0.0);
                }
                let lab = in_part(sliced, bead, p);
                if bead.kind == PathKind::SupportInterface {
                    let lies = lab[2] < 0.35 || below.nearest(p, |_| true) < ON;
                    run = if lies { 0.0 } else { run + mm };
                    out.span = out.span.max(run);
                }
                if support {
                    continue;
                }
                let Some(deep) = depth(lab).filter(|d| (-0.4..SHELL).contains(d)) else {
                    continue;
                };
                out.fill += bead.volume_mm3() * mm / length(bead) / (area * SHELL);
                if deep < 0.36 {
                    skin += mm;
                    let own = |b: &Bead| !is_support(b);
                    let held = below.nearest(p, own) < ON || now.nearest(p, own) < BEAD * 1.3;
                    loose += if held { 0.0 } else { mm };
                }
            }
            now.lay(bead);
        }
        below = now;
    }
    out.loose = loose / f64::max(skin, 1e-9);
    out
}

/// A slab whose underside rises from the belt toward +Y at `deg` over 18 mm.
/// Its far end prints first, high over the belt.
fn slope(deg: f64) -> String {
    let (run, thick, foot) = (18.0, 4.0, 4.0);
    let (s, c) = deg.to_radians().sin_cos();
    let (low, high) = (
        [run * c, run * s],
        [run * c - thick * s, run * s + thick * c],
    );
    let back = high[1] - (foot + high[0]) * s / c;
    let mut profile = vec![[-foot, 0.0], [0.0, 0.0], low, high];
    if back < 3.0 {
        profile.push([high[0] + (3.0 - high[1]) * c / s, 3.0]);
        profile.push([-foot, 3.0]);
    } else {
        profile.push([-foot, back]);
    }
    profile_stl(&profile, WIDTH)
}

fn slope_contact(deg: f64, style: &str) -> Contact {
    let reply = sliced(&slope(deg), json!({ "supportStyle": style }));
    let (s, c) = deg.to_radians().sin_cos();
    let (inset, from, to) = (1.5, 3.0, 16.0);
    let depth = |[x, y, z]: [f64; 3]| {
        let along = y * c + z * s;
        let on = (inset..WIDTH - inset).contains(&x) && (from..to).contains(&along);
        on.then_some(z * c - y * s)
    };
    contact(&reply, depth, (to - from) * (WIDTH - 2.0 * inset))
}

/// The face a slope shows the belt is firm, and comes off its support. It used
/// to be laid at the flow of a flat layer over a gap twice as deep, its outer
/// wall first and on nothing: from 20 to 70 degrees less than half of its
/// shell was plastic, and where a support row did reach it, it was welded.
///
/// Two walls cut at 10 or 80 degrees reach less deep than at the others, with
/// sparse infill behind them.
#[test]
fn a_slope_down_to_the_belt_prints_firm_and_lets_go() {
    let slopes = [
        (10.0, "tree", 0.75),
        (20.0, "tree", 0.9),
        (30.0, "grid", 0.95),
        (30.0, "tree", 0.95),
        (45.0, "tree", 1.0),
        (60.0, "tree", 0.95),
        (70.0, "grid", 0.9),
        (80.0, "tree", 0.78),
    ];
    std::thread::scope(|scope| {
        for (deg, style, least) in slopes {
            scope.spawn(move || {
                let c = slope_contact(deg, style);
                assert!(c.fill > least && c.fill < 1.25, "{deg} {style}: {c:?}");
                assert!(c.loose < 0.03, "{deg} {style}: {c:?}");
                assert!(c.welded < 0.1, "{deg} {style}: {c:?}");
                assert!(c.span < 6.0, "{deg} {style}: {c:?}");
            });
        }
    });
}

/// The longest stretch of the part's bead with nothing under it, over the
/// points that are `inside`, mm.
fn hung(reply: &SliceResponse, inside: impl Fn([f64; 3]) -> bool) -> f64 {
    let sliced = reply.beads.as_ref().unwrap();
    let mut longest = 0.0;
    let mut below = Laid::default();
    for layer in &sliced.layers {
        let beads = &sliced.beads[layer.bead_start..][..layer.bead_count];
        let mut now = Laid::default();
        let mut run = 0.0;
        for bead in beads.iter().filter(|b| !is_support(b)) {
            for (p, mm) in walk(bead) {
                let over = inside(in_part(sliced, bead, p)) && below.nearest(p, |_| true) > ON;
                run = if over { run + mm } else { 0.0 };
                longest = f64::max(longest, run);
            }
            now.lay(bead);
        }
        below = now;
    }
    longest
}

/// The shell over a slope's hollow lies on ribs a few beads apart. Each layer
/// of it recedes, so its innermost row lies past the layer below, and the
/// infill asked nothing for strips so narrow: from wall to wall that row hung
/// by its neighbour, uphill, and gravity pulled it off.
#[test]
fn the_shell_over_a_descending_slope_lies_on_ribs() {
    // The last face lies along the layers and comes whole in one: its rows run
    // slantwise over the ribs.
    for (deg, most) in [(15.0, 4.0), (20.0, 4.0), (30.0, 4.0), (45.0, 4.8)] {
        let reply = sliced(&slope(deg), json!({ "supportStyle": "tree" }));
        let (s, c) = deg.to_radians().sin_cos();
        let span = hung(&reply, |[_, y, z]| {
            let (along, deep) = (y * c + z * s, z * c - y * s);
            (3.0..16.0).contains(&along) && (1.5..4.5).contains(&deep)
        });
        assert!(span < most, "{deg}: {span:.1} mm over nothing");
    }
}

/// The support under an arm that stands on the part's own foot starts a gap
/// above it. It used to be laid right on it, and tore at both.
#[test]
fn a_support_on_the_part_lands_a_gap_above_it() {
    let shelf = profile_stl(
        &[
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 4.0],
            [4.0, 4.0],
            [4.0, 14.0],
            [20.0, 14.0],
            [20.0, 17.0],
            [0.0, 17.0],
        ],
        WIDTH,
    );
    for style in ["tree", "grid"] {
        let reply = sliced(&shelf, json!({ "supportStyle": style }));
        let sliced = reply.beads.as_ref().unwrap();
        let held: f64 = sliced
            .beads
            .iter()
            .filter(|b| is_support(b))
            .map(length)
            .sum();
        assert!(held > 500.0, "{style}: {held:.0} mm of support");
        let c = contact(&reply, |_| None, 1.0);
        assert!(c.welded < 0.1, "{style}: {c:?}");
    }
}

/// A hood one bead thick and `high` that leans along the layers: its roof
/// comes whole in the last ones, and its sides curve in to meet it, faster
/// each layer.
fn hood(high: f64) -> String {
    let (half, round, wall) = (15.0, 4.0, 0.4);
    let arch = |inset: f64| {
        let r = round - inset;
        let corner = |side: f64, from: f64| {
            (0..=8).map(move |k| {
                let a = (from + 90.0 * f64::from(k) / 8.0).to_radians();
                [
                    side * (half - round) + r * a.cos(),
                    high - round + r * a.sin(),
                ]
            })
        };
        let mut line = vec![[half - inset, 0.0]];
        line.extend(corner(1.0, 0.0));
        line.extend(corner(-1.0, 90.0));
        line.push([inset - half, 0.0]);
        line
    };
    let mut profile = arch(0.0);
    profile.extend(arch(wall).into_iter().rev());
    // Pulled along the layers, up toward +Y; the profile stands on them.
    let d = std::f64::consts::FRAC_1_SQRT_2;
    pulled_stl(&profile, 16.0, |[x, up], along| {
        [x, (along - up) * d, (along + up) * d]
    })
}

/// Walls one bead thick print as long beads. They used to be dashes, 36 of
/// them under 3 mm. And a support that ends just under the last layer is no
/// trouble: the slicer failed there once.
///
/// The height decides how the roof's first rows run. At 8.22 mm they cross
/// from wall to wall, and each turn between them was a dot of its own once.
#[test]
fn a_thin_hood_prints_in_long_beads_on_its_support() {
    for (style, high) in [
        ("tree", 8.02),
        ("tree", 8.22),
        ("grid", 8.02),
        ("grid", 8.22),
    ] {
        let reply = sliced(&hood(high), json!({ "supportStyle": style }));
        let style = format!("{style}, {high}");
        let sliced = reply.beads.as_ref().unwrap();
        let mut strokes: Vec<f64> = Vec::new();
        let mut end = [f64::NAN; 3];
        for bead in sliced.beads.iter().filter(|b| !is_support(b)) {
            let joined = (0..3).all(|k| (bead.from[k] - end[k]).abs() < 1e-3);
            match strokes.last_mut() {
                Some(stroke) if joined => *stroke += length(bead),
                _ => strokes.push(length(bead)),
            }
            end = bead.to;
        }
        let part: f64 = strokes.iter().sum();
        assert!(part > 2500.0, "{style}: {part:.0} mm of part");
        let dashes = strokes.iter().filter(|&&mm| mm < 3.0).count();
        assert_eq!(dashes, 0, "{style}: {strokes:.1?}");
        let c = contact(&reply, |_| None, 1.0);
        assert!(c.welded < 0.1, "{style}: {c:?}");
    }
}
