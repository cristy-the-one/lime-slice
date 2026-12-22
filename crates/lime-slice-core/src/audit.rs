//! Geometry checks on a finished plan: did the contours keep the whole part, and
//! does every support region stand on something?

use std::time::Instant;

use rayon::prelude::*;
use serde::Serialize;

use crate::index::ZIndex;
use crate::mesh::Mesh;
use crate::poly::{
    boolean_diff, boolean_intersect, boolean_union, offset_loops, signed_area, Loop,
};
use crate::slice::{plan, SliceSettings};
use crate::strategy::BlendMode;
use crate::support::{CoverageGap, Disk, End, Forest, SupportLayer};
use crate::toolpath::{bead_cover, Extrusion, PathKind};

mod stability;
use stability::support_stability;
pub use stability::{
    Stand, SupportColumn, SupportOnlyLayer, SupportStability, SHORT_LAYER_S, SLENDER_LIMIT,
};

/// Reach a support region may have past what is under it: a bead half-width plus
/// one tree lean step. Anything farther out is printed in air.
const FLOAT_TOLERANCE_MM: f64 = 0.5;
/// A trunk disk at the 0.3 mm floor covers about 0.28 mm². The 0.3 mm² noise
/// filter used for other areas would hide that whole disk and report no
/// floating support while it still prints.
const FLOAT_SPECK_MM2: f64 = 0.05;
/// Support this close inside the part outline is rounding, not a collision.
const INSIDE_TOLERANCE_MM: f64 = 0.1;
/// Uncovered skin pieces smaller than this are bead-corner rounding, not an opening.
const OPEN_SKIN_SPECK_MM2: f64 = 0.05;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SliceAudit {
    pub layers: usize,
    pub plan_ms: f64,
    /// Signed volume of the mesh. Holes in the mesh make this approximate.
    pub mesh_volume_mm3: f64,
    /// Sum of contour area times layer height.
    pub sliced_volume_mm3: f64,
    /// Material the planner's contours lost against a fresh cut at the same Z.
    pub missing_mm3: f64,
    /// Layers where the cut had to close a chain across a mesh hole.
    pub repaired_layers: usize,
    /// Gap length closed across mesh holes, summed over layers. Coverage can
    /// read 100% while this many millimetres of wall were invented.
    pub bridged_mm: f64,
    /// Open chains that could not be closed, across all layers.
    pub dropped_chains: usize,
    pub support_mm3: f64,
    /// Support volume inside the mesh cross-section at mid-layer.
    pub support_inside_mm3: f64,
    /// Column, trunk, or interface volume with neither support nor part under it.
    /// An interface deck that reaches a tree tip, or the interface under it, is a
    /// bridge and is not counted. A patch with nothing under it is.
    pub support_floating_mm3: f64,
    pub floating_layers: usize,
    /// Top surface (area not covered by the next layer) that no solid bead covers.
    /// Sparse infill showing through a roof reads as a hole in the preview.
    pub unskinned_top_mm2: f64,
    /// Z of the layer with the most unskinned top area, and that area in mm².
    pub worst_unskinned: Option<(f64, f64)>,
    /// Z of the layer with the most floating support area, and that area in mm².
    pub worst_floating: Option<(f64, f64)>,
    /// Outline band half a bead deep that no part bead covers, summed over layers.
    /// A wall this thin prints nothing there, so the surface has a hole you can see through.
    pub open_skin_mm2: f64,
    /// Z of the layer with the most open skin, and that area in mm².
    pub worst_open_skin: Option<(f64, f64)>,
    /// Part bead footprint more than half a bead outside the layer's outline,
    /// summed over layers. Material printed where the model has a hole.
    pub stray_bead_mm2: f64,
    /// Z of the layer with the most stray bead area, and that area in mm².
    pub worst_stray: Option<(f64, f64)>,
    /// Tree disks grouped by how far under an interface they stand.
    pub tree_depths: Vec<TreeDepth>,
    /// Tree supports as the walk grew them, before disks settle on each other.
    pub trees: TreeCensus,
    /// Demanded interface the supports leave unheld, largest patch first.
    pub coverage: Vec<CoverageGap>,
    /// Part beads that stand on nothing.
    pub part_hold: PartHold,
    /// How each free-standing support stands: height against base width,
    /// thinnest section, and support beads that rest on nothing. The audit
    /// has no layer times, so short layers are listed by bead length only.
    pub support_stability: SupportStability,
}

/// Part beads that stand on nothing: wall, skin, infill, bridge and gap-fill
/// beads that no bead, support or belt holds. A slice whose supports all
/// stand can still print a roof row in the air; this is the measure for that.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartHold {
    /// Part bead length checked.
    pub part_mm: f64,
    /// Part beads with no part bead under them within half a bead. Supports
    /// or the stacking rule may still hold them.
    pub no_bead_under_mm: f64,
    /// Part beads nothing holds.
    pub unheld_mm: f64,
    /// Of those, the beads with no held bead beside them on their own layer
    /// either: they hang in the air rather than from a neighbour.
    pub dangling_mm: f64,
    /// Of those, the beads in a run that its own path holds at both ends no
    /// more than [`HOLD_BRIDGE_MM`] apart: top skin crossing the gaps of the
    /// sparse infill under it, sparse infill crossing the lines under it, a
    /// short bridge between walls. They print as short bridges; the rest of
    /// `unheld_mm` is what hangs.
    pub bridged_mm: f64,
    /// The longest stretch of one path that stands on nothing, nearly
    /// straight: how far a bead spans the air. A bridge between two walls
    /// spans the gap between them; a row laid along a hollow spans all of it.
    pub longest_span_mm: f64,
    /// Unheld beads in touching groups, counted.
    pub patches: usize,
    /// The largest groups first, at most [`HOLD_PATCHES_KEPT`].
    pub largest: Vec<HoldPatch>,
    /// The layers with the most unheld bead, most first, at most
    /// [`HOLD_LAYERS_KEPT`]: where the total comes from.
    pub worst_layers: Vec<HoldLayerSum>,
}

/// One layer's unheld part beads.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldLayerSum {
    /// The printed layer, counted from 0.
    pub layer: usize,
    /// Its first unheld bead in print order, in the plate frame as
    /// [`HoldPatch::at`]. On a flat bed Z is the layer's height.
    pub at: [f64; 3],
    pub mm: f64,
    /// As [`PartHold::bridged_mm`].
    pub bridged_mm: f64,
    /// The bead kind with the most unheld length on the layer: `sparse`,
    /// `top`, `solid`, `bridge`, `outer` and so on, as the G-code's types.
    pub kind: &'static str,
}

/// One group of unheld part beads on touching layers.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldPatch {
    pub mm: f64,
    pub dangling_mm: f64,
    /// As [`PartHold::bridged_mm`].
    pub bridged_mm: f64,
    /// Its longest span, as [`PartHold::longest_span_mm`].
    pub longest_span_mm: f64,
    /// First and last printed layer, counted from 0.
    pub layers: [usize; 2],
    /// Where its first layer starts, in the plate frame: X and Y on the bed
    /// or the belt, Z up from it.
    pub at: [f64; 3],
    /// Its first layer's unheld beads, at most [`HOLD_FIRST_POINTS`] of them
    /// spread along it, in the plate frame as `at`: where the patch was born,
    /// for matching it to the model edge it hangs from.
    pub first: Vec<[f64; 3]>,
}

pub const HOLD_PATCHES_KEPT: usize = 20;
/// Layers kept in [`PartHold::worst_layers`].
pub const HOLD_LAYERS_KEPT: usize = 5;
/// A run of unheld bead its own path holds at both ends bridges when it is
/// no longer than this, mm: the planner's own limit for a row over a hollow,
/// and longer than the gaps of sparse infill at its usual densities.
pub const HOLD_BRIDGE_MM: f64 = crate::toolpath::VOID_SPAN_MM;
/// Points kept of a patch's first layer.
pub const HOLD_FIRST_POINTS: usize = 12;
/// Part beads are sampled this often along their path.
const HOLD_STEP_MM: f64 = 0.2;
/// Row height of the sample index across the layer.
const HOLD_ROW_MM: f64 = 0.05;
/// A bead this close to the belt stands on it.
const HOLD_BELT_MM: f64 = 0.3;
/// How far back against gravity a bead may reach over what is under it.
const HOLD_UPHILL_MM: f64 = 0.3;
/// How far downhill it may lean onto what is under it: a belt bead sags
/// onto the row below.
const HOLD_DOWNHILL_MM: f64 = 0.5;
/// An unheld bead with a held bead this close on its own layer hangs from it.
const HOLD_NEIGHBOUR_MM: f64 = 0.5;
/// A span runs on along its path through a turn up to this sharp. A zigzag's
/// rows are spans of their own; a curve sampled in short steps is one.
const HOLD_SPAN_TURN_DEG: f64 = 30.0;

/// A tall bead may stand on the layer whose top is nearest its bottom,
/// within this share of the layer height. The planner sizes a combined bead
/// as the sum of the real heights of the layers it stands in for, so its
/// bottom is a layer's top. Before #971 it took its own layer's height times
/// the layers it spans, and where heights differed its bottom missed the
/// true one by up to their difference; the slack is kept for plans sized
/// that way, which the tests below still describe.
const HOLD_Z_SHARE: f64 = 0.5;
/// Z slack when finding the highest layer at or under a tall bead's bottom.
const HOLD_Z_EPS_MM: f64 = 0.01;

/// How the check reads one slice: bead width, Z gap and the frame.
#[derive(Clone, Copy, Debug)]
pub(crate) struct HoldRule {
    pub half_bead: f64,
    /// Support this many layers under the gap still holds a bead.
    pub gap_layers: usize,
    /// The nominal layer height: a first layer's thickness, since its Z on
    /// a belt does not start from 0.
    pub layer_height: f64,
    /// The frame that laid the plate flat on a belt. Absent on a flat bed.
    pub belt: Option<crate::belt::Frame>,
    /// Slice Y plus this is the distance down the nozzle plane from where
    /// the gantry's coordinate starts, the same on every layer. The index
    /// rows start there, so they fall where they do in the G-code.
    origin: f64,
    /// The plate's place along the belt that laying flat settled away: a
    /// lone part keeps it out of the laid mesh. Added back to every point
    /// reported, so they land in the plate frame.
    along: f64,
}

impl HoldRule {
    pub(crate) fn new(
        line_width: f64,
        layer_height: f64,
        z_gap: f64,
        belt: Option<(crate::belt::Frame, f64, f64)>,
    ) -> Self {
        Self {
            half_bead: line_width * 0.5,
            gap_layers: (z_gap / layer_height.max(1e-6)).round().max(1.0) as usize,
            layer_height,
            belt: belt.map(|(frame, ..)| frame),
            origin: belt.map_or(0.0, |(f, start, _)| f.y_shift - f.z_drop - start),
            along: belt.map_or(0.0, |(.., along)| along),
        }
    }

    /// Across, uphill and downhill reach, and the neighbour's reach across.
    /// A belt's slice frame has gravity along +Y in every layer, so a bead may
    /// sag that way. A flat bed has no downhill side.
    fn reach(&self) -> (f64, f64, f64, f64) {
        match self.belt {
            Some(_) => (
                self.half_bead,
                HOLD_UPHILL_MM,
                HOLD_DOWNHILL_MM,
                self.half_bead,
            ),
            None => (
                HOLD_UPHILL_MM,
                HOLD_UPHILL_MM,
                HOLD_UPHILL_MM,
                HOLD_NEIGHBOUR_MM,
            ),
        }
    }

    /// How far gravity carries a point down `dz` of slice height, along +Y.
    fn drift(&self, dz: f64) -> f64 {
        self.belt.map_or(0.0, |f| dz * f.sin_a / f.cos_a)
    }

    fn plate(&self, x: f64, y: f64, z: f64) -> [f64; 3] {
        self.belt.map_or([x, y, z], |f| {
            let [x, y, z] = f.lab(x, y, z);
            [x, y + self.along, z]
        })
    }
}

/// One printed layer for the check: its index, slice Z, and its beads in bed
/// coordinates (the path's points plus the offset).
pub(crate) struct HoldLayer<'a> {
    pub index: usize,
    pub z: f64,
    /// The first layer of an object stack: the plate's first layer, and on a
    /// plate printed one object at a time, each object's first. On a flat
    /// bed it stands on the bed; on a belt it is the first nozzle plane to
    /// cut the part, whose beads lie on the belt. Nothing under it holds a
    /// bead of the layers above it.
    pub starts_stack: bool,
    pub beads: Vec<HoldBead<'a>>,
}

/// A path's kind, its points, the offset that puts them on the bed, and its
/// bead height: `0` for the layer height, more for combined sparse infill,
/// which stands on the layer that many layers down.
pub(crate) type HoldBead<'a> = (PathKind, &'a [[f64; 2]], [f64; 2], f64);

/// An unheld sample.
struct Unheld {
    /// Index into the checked layers.
    li: usize,
    x: f64,
    y: f64,
    mm: f64,
    /// No held bead beside it on its own layer either.
    dangling: bool,
    /// The length of the span it is in.
    span: f64,
    /// In a run its own path holds at both ends, no longer than
    /// [`HOLD_BRIDGE_MM`]: see [`bridged_runs`].
    bridged: bool,
    kind: PathKind,
}

fn holds_up_part(kind: PathKind) -> bool {
    matches!(
        kind,
        PathKind::Wall
            | PathKind::Outer
            | PathKind::Inner
            | PathKind::ThinWall
            | PathKind::GapFill
            | PathKind::Infill
            | PathKind::Sparse
            | PathKind::Solid
            | PathKind::Top
            | PathKind::Bridge
    )
}

/// Sample points of one layer: rows of `HOLD_ROW_MM` across Y, each with
/// its X values sorted. A window takes whole rows, so it reaches up to one
/// row further than asked. `origin` puts the row edges where the gantry's
/// own coordinate has them on a belt.
struct Rows {
    rows: std::collections::HashMap<i64, Vec<f64>>,
    origin: f64,
}

impl Rows {
    fn new(points: impl Iterator<Item = [f64; 2]>, origin: f64) -> Self {
        let mut rows: std::collections::HashMap<i64, Vec<f64>> = Default::default();
        for [x, y] in points {
            rows.entry(((y + origin) / HOLD_ROW_MM).floor() as i64)
                .or_default()
                .push(x);
        }
        for row in rows.values_mut() {
            row.sort_by(f64::total_cmp);
        }
        Self { rows, origin }
    }

    /// Any point in the rows from `lo` to `hi` within `across` of `x`.
    fn hit(&self, x: f64, lo: f64, hi: f64, across: f64) -> bool {
        let (a, b) = (
            ((lo + self.origin) / HOLD_ROW_MM).floor() as i64,
            ((hi + self.origin) / HOLD_ROW_MM).floor() as i64,
        );
        (a..=b).any(|r| {
            self.rows.get(&r).is_some_and(|row| {
                let j = row.partition_point(|&v| v < x - across);
                j < row.len() && row[j] <= x + across
            })
        })
    }
}

struct Sample {
    x: f64,
    y: f64,
    /// Which way its bead runs there, a unit vector.
    dir: [f64; 2],
    mm: f64,
    kind: PathKind,
    /// The first sample of its path.
    first: bool,
    /// Its path ends where it starts: a loop.
    closed: bool,
    /// The path's bead height, `0` for the layer's.
    bead_height: f64,
    /// A span through the sample before ends here: a new path, or a turn
    /// sharper than [`HOLD_SPAN_TURN_DEG`].
    turn: bool,
}

fn samples(layer: &HoldLayer, part: bool) -> Vec<Sample> {
    if part {
        picked_samples(layer, holds_up_part)
    } else {
        picked_samples(layer, |kind| {
            matches!(kind, PathKind::Support | PathKind::SupportInterface)
        })
    }
}

/// Samples of the beads whose kind `pick` keeps.
fn picked_samples(layer: &HoldLayer, pick: impl Fn(PathKind) -> bool) -> Vec<Sample> {
    let mut out = Vec::new();
    for &(kind, points, [dx, dy], bead_height) in &layer.beads {
        if !pick(kind) {
            continue;
        }
        let straight = HOLD_SPAN_TURN_DEG.to_radians().cos();
        let mut heading: Option<[f64; 2]> = None;
        let mut first = true;
        let closed = points.len() > 2 && {
            let (a, b) = (points[0], points[points.len() - 1]);
            (a[0] - b[0]).hypot(a[1] - b[1]) < 1e-6
        };
        for w in points.windows(2) {
            let ([x0, y0], [x1, y1]) = (w[0], w[1]);
            let len = (x1 - x0).hypot(y1 - y0);
            if len <= 0.0 {
                continue;
            }
            let dir = [(x1 - x0) / len, (y1 - y0) / len];
            let turn = heading.is_none_or(|h| h[0] * dir[0] + h[1] * dir[1] < straight);
            heading = Some(dir);
            let n = ((len / HOLD_STEP_MM) as usize).max(1);
            for i in 0..n {
                let f = (i as f64 + 0.5) / n as f64;
                out.push(Sample {
                    x: x0 + (x1 - x0) * f + dx,
                    y: y0 + (y1 - y0) * f + dy,
                    dir,
                    mm: len / n as f64,
                    kind,
                    first,
                    closed,
                    bead_height,
                    turn: turn && i == 0,
                });
                first = false;
            }
        }
    }
    out
}

/// Which samples of one path lie in a bridged run: unheld, at most `most`
/// long, with a held stretch of at least `anchor` on each side, so one
/// grazing sample does not anchor it. A loop's runs join across its seam and
/// are judged whole.
fn bridged_runs(mm: &[f64], held: &[bool], closed: bool, anchor: f64, most: f64) -> Vec<bool> {
    let n = held.len();
    let mut out = vec![false; n];
    // (held, first sample, samples, length)
    let mut runs: Vec<(bool, usize, usize, f64)> = Vec::new();
    for i in 0..n {
        match runs.last_mut() {
            Some(r) if r.0 == held[i] => {
                r.2 += 1;
                r.3 += mm[i];
            }
            _ => runs.push((held[i], i, 1, mm[i])),
        }
    }
    if closed && runs.len() > 1 && runs[0].0 == runs[runs.len() - 1].0 {
        let last = runs.pop().unwrap();
        runs[0] = (last.0, last.1, last.2 + runs[0].2, last.3 + runs[0].3);
    }
    let m = runs.len();
    let holds_on = |r: Option<&(bool, usize, usize, f64)>| r.is_some_and(|r| r.0 && r.3 >= anchor);
    for (i, r) in runs.iter().enumerate() {
        if r.0 || r.3 > most || m < 2 {
            continue;
        }
        let (before, after) = if closed {
            (runs.get((i + m - 1) % m), runs.get((i + 1) % m))
        } else {
            (i.checked_sub(1).and_then(|p| runs.get(p)), runs.get(i + 1))
        };
        if holds_on(before) && holds_on(after) {
            for k in 0..r.2 {
                out[(r.1 + k) % n] = true;
            }
        }
    }
    out
}

/// The layers with the most unheld bead, most first.
fn worst_layers(bad: &[Unheld], layers: &[HoldLayer], rule: &HoldRule) -> Vec<HoldLayerSum> {
    // Samples arrive in layer order. Only the five reported layers need
    // a breakdown by bead kind and a position in the plate frame.
    type Row<'a> = (f64, usize, &'a [Unheld]);
    let mut rows: Vec<Row> = bad
        .chunk_by(|a, b| a.li == b.li)
        .map(|row| {
            let mm = row.iter().map(|b| b.mm).sum::<f64>();
            (mm, layers[row[0].li].index, row)
        })
        .collect();
    let rank = |a: &Row, b: &Row| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1));
    if rows.len() > HOLD_LAYERS_KEPT {
        rows.select_nth_unstable_by(HOLD_LAYERS_KEPT, rank);
        rows.truncate(HOLD_LAYERS_KEPT);
    }
    rows.sort_unstable_by(rank);
    let mut kinds: Vec<(PathKind, f64)> = Vec::new();
    rows.into_iter()
        .map(|(mm, layer, row)| {
            let first = &row[0];
            let mut bridged_mm = 0.0;
            kinds.clear();
            for b in row {
                if b.bridged {
                    bridged_mm += b.mm;
                }
                match kinds.iter_mut().find(|k| k.0 == b.kind) {
                    Some(k) => k.1 += b.mm,
                    None => kinds.push((b.kind, b.mm)),
                }
            }
            HoldLayerSum {
                layer,
                at: rule.plate(first.x, first.y, layers[first.li].z),
                mm,
                bridged_mm,
                kind: kinds
                    .iter()
                    .max_by(|a, b| a.1.total_cmp(&b.1))
                    .map_or("", |k| k.0.as_str()),
            }
        })
        .collect()
}

/// The check on a plate's emitted layers. Later belt copies repeat the
/// first one's layers and are left out.
pub(crate) fn plate_hold(
    layers: &[crate::gcode::PlateLayer],
    offsets: &[[f64; 2]],
    rule: &HoldRule,
) -> PartHold {
    part_hold(&plate_hold_layers(layers, offsets), rule)
}

/// The support stability report on a plate's emitted layers, read as
/// [`plate_hold`] reads them. Layer times come later, through
/// [`SupportStability::finish`].
pub(crate) fn plate_stability(
    layers: &[crate::gcode::PlateLayer],
    offsets: &[[f64; 2]],
    rule: &HoldRule,
) -> SupportStability {
    support_stability(&plate_hold_layers(layers, offsets), rule)
}

/// A plate's emitted layers as the checks read them: the first belt copy
/// only, every path with its object's offset.
fn plate_hold_layers<'a>(
    layers: &'a [crate::gcode::PlateLayer],
    offsets: &[[f64; 2]],
) -> Vec<HoldLayer<'a>> {
    layers
        .iter()
        .filter(|l| l.belt_shift == 0.0 && !l.is_empty())
        .map(|l| HoldLayer {
            index: l.index,
            z: l.z,
            starts_stack: l.own == 0,
            beads: l
                .paths()
                .map(|(object, p)| {
                    let offset = offsets.get(object as usize).copied().unwrap_or([0.0, 0.0]);
                    (p.kind, p.points.as_slice(), offset, p.bead_height)
                })
                .collect(),
        })
        .collect()
}

/// The part-bead check on printed layers in print order. A part bead is held
/// by any of:
/// 1. a part bead on the layer below within half a bead;
/// 2. a part, support or interface bead on the layer below that it can lean
///    on: within `across`, and from `uphill` back to `downhill` along gravity;
/// 3. support or interface within the Z gap below it, out to where gravity
///    carries it on that layer;
/// 4. the belt, or the first layer.
///
/// A bead that something of those holds under each half of it is held as
/// well: a wall that steps in lies with one edge on the last layer's and with
/// the other on a row of support. So is one that crosses a gap no wider than
/// itself, as skin does across the rows of a support.
///
/// Unheld beads are grouped over 1 mm cells on the same or the next layer.
pub(crate) fn part_hold(layers: &[HoldLayer], rule: &HoldRule) -> PartHold {
    let origin = rule.origin;
    let parts: Vec<Vec<Sample>> = layers.par_iter().map(|l| samples(l, true)).collect();
    let part_rows: Vec<Rows> = parts
        .par_iter()
        .map(|s| Rows::new(s.iter().map(|s| [s.x, s.y]), origin))
        .collect();
    let support_rows: Vec<Rows> = layers
        .par_iter()
        .map(|l| Rows::new(samples(l, false).into_iter().map(|s| [s.x, s.y]), origin))
        .collect();
    let (across, uphill, downhill, neighbour) = rule.reach();
    let half = rule.half_bead;
    // The first layer of each layer's object stack. Everything that can hold
    // a bead lies in its own stack: on a plate printed one object at a time,
    // the layer printed before an object's first is another object's top.
    let base: Vec<usize> = layers
        .iter()
        .enumerate()
        .scan(0, |start, (i, l)| {
            if i == 0 || l.starts_stack {
                *start = i;
            }
            Some(*start)
        })
        .collect();
    // A bridged run's ends hold on a bead width of path, less one sample
    // step, since samples fall where they fall.
    let anchor = 2.0 * half - HOLD_STEP_MM;
    // The layers a bead on layer `li` (not the first) may stand on: the one
    // under it, and for a bead taller than its layer, the one whose top is
    // nearest its bottom and the highest one at or under its bottom. The
    // planner sizes a combined bead as the sum of its layers' heights, so
    // the two agree; a plan sized the old way (its own height times the
    // layers) can put them apart, and either can be the true one. `None`
    // when that bottom is the bed.
    let tolerance = HOLD_Z_SHARE * rule.layer_height;
    let rests_on = |li: usize, bead_height: f64| -> Option<[usize; 2]> {
        let bottom = layers[li].z - bead_height;
        if bead_height <= 0.0 {
            return Some([li - 1, li - 1]);
        }
        let first = base[li];
        if bottom < layers[first].z - tolerance {
            return None;
        }
        let gap = |j: usize| (layers[j].z - bottom).abs();
        let near = (first..li)
            .rev()
            .take_while(|&j| layers[j].z >= bottom - tolerance)
            .filter(|&j| gap(j) <= tolerance)
            .min_by(|&a, &b| gap(a).total_cmp(&gap(b)))
            .unwrap_or(li - 1);
        let deep = (first..li)
            .rev()
            .find(|&j| layers[j].z <= bottom + HOLD_Z_EPS_MM)
            .unwrap_or(first);
        Some([near, deep])
    };
    // Whether anything holds sample `s` on layer `li`; adds it to `strict`
    // when no part bead is right under it.
    let holds = |li: usize, z: f64, s: &Sample, strict: &mut f64| -> bool {
        let on_belt = rule
            .belt
            .is_some_and(|f| f.lab(s.x, s.y, z)[2] <= HOLD_BELT_MM);
        if li == base[li] || on_belt {
            return true;
        }
        // A bead taller than its layer stands on the layer under its
        // bottom: combined sparse infill skips the layers between.
        let Some([near, below]) = rests_on(li, s.bead_height) else {
            return true;
        };
        let under = |rows: &[Rows], x: f64, lo: f64, hi: f64, across: f64| {
            rows[li - 1].hit(x, lo, hi, across)
                || (near != li - 1 && rows[near].hit(x, lo, hi, across))
                || (below != li - 1 && below != near && rows[below].hit(x, lo, hi, across))
        };
        if under(&part_rows, s.x, s.y - half, s.y + half, half) {
            return true;
        }
        *strict += s.mm;
        // What holds the point `off` the bead's middle, across the bead.
        let rests = |off: f64, uphill: f64, downhill: f64, across: f64| {
            let (x, y) = (s.x - s.dir[1] * off, s.y + s.dir[0] * off);
            let (lo, hi) = (y - uphill, y + downhill);
            under(&part_rows, x, lo, hi, across)
                || under(&support_rows, x, lo, hi, across)
                || (1..=(rule.gap_layers + 1).min(below + 1 - base[li])).any(|k| {
                    let drift = rule.drift(z - layers[below + 1 - k].z);
                    support_rows[below + 1 - k].hit(x, y - uphill, y + drift + uphill, across)
                })
        };
        let side = half * 0.5;
        rests(0.0, uphill, downhill, across)
            || [-side, side].iter().all(|&off| rests(off, half, half, half))
    };
    // The unheld beads of each layer, and the strict sum per layer.
    let checked: Vec<(Vec<Unheld>, f64)> = (0..layers.len())
        .into_par_iter()
        .map(|li| {
            let z = layers[li].z;
            let mut held = Vec::new();
            let mut unheld: Vec<Unheld> = Vec::new();
            let mut strict = 0.0;
            // Each run of unheld samples along a path, and the run the last
            // sample was in, if it was unheld.
            let mut spans: Vec<f64> = Vec::new();
            let mut open = false;
            let samples = &parts[li];
            let mut from = 0;
            while from < samples.len() {
                let to = (from + 1..samples.len())
                    .find(|&k| samples[k].first)
                    .unwrap_or(samples.len());
                let path = &samples[from..to];
                from = to;
                let mut holding: Vec<bool> =
                    path.iter().map(|s| holds(li, z, s, &mut strict)).collect();
                let lengths: Vec<f64> = path.iter().map(|s| s.mm).collect();
                let closed = path[0].closed;
                let crossed = bridged_runs(&lengths, &holding, closed, 0.0, 2.0 * half);
                for (held, crossed) in holding.iter_mut().zip(crossed) {
                    *held |= crossed;
                }
                let bridged = bridged_runs(&lengths, &holding, closed, anchor, HOLD_BRIDGE_MM);
                for ((s, &held_here), &bridged) in path.iter().zip(&holding).zip(&bridged) {
                    if s.turn {
                        open = false;
                    }
                    if held_here {
                        held.push([s.x, s.y]);
                        open = false;
                        continue;
                    }
                    if !open {
                        spans.push(0.0);
                        open = true;
                    }
                    *spans.last_mut().unwrap() += s.mm;
                    unheld.push(Unheld {
                        li,
                        x: s.x,
                        y: s.y,
                        mm: s.mm,
                        dangling: false,
                        span: (spans.len() - 1) as f64,
                        bridged,
                        kind: s.kind,
                    });
                }
            }
            let beside = Rows::new(held.into_iter(), origin);
            for u in &mut unheld {
                u.dangling = !beside.hit(
                    u.x,
                    u.y - HOLD_NEIGHBOUR_MM,
                    u.y + HOLD_NEIGHBOUR_MM,
                    neighbour,
                );
                u.span = spans[u.span as usize];
            }
            (unheld, strict)
        })
        .collect();
    let mut out = PartHold {
        part_mm: parts.iter().flatten().map(|s| s.mm).sum(),
        ..PartHold::default()
    };
    let bad: Vec<Unheld> = checked
        .into_iter()
        .flat_map(|(unheld, strict)| {
            out.no_bead_under_mm += strict;
            unheld
        })
        .collect();
    for b in &bad {
        out.unheld_mm += b.mm;
        if b.dangling {
            out.dangling_mm += b.mm;
        }
        if b.bridged {
            out.bridged_mm += b.mm;
        }
        out.longest_span_mm = out.longest_span_mm.max(b.span);
    }
    out.worst_layers = worst_layers(&bad, layers, rule);
    // Patches: 1 mm cells in X and Y, joined to their neighbours on the same
    // layer and the next.
    let mut cells: std::collections::HashMap<(usize, i64, i64), Vec<usize>> = Default::default();
    for (k, b) in bad.iter().enumerate() {
        cells
            .entry((b.li, b.x.floor() as i64, b.y.floor() as i64))
            .or_default()
            .push(k);
    }
    let keys: Vec<(usize, i64, i64)> = cells.keys().copied().collect();
    let slot: std::collections::HashMap<(usize, i64, i64), usize> =
        keys.iter().enumerate().map(|(i, &c)| (c, i)).collect();
    let mut parent: Vec<usize> = (0..keys.len()).collect();
    fn find(parent: &mut [usize], mut c: usize) -> usize {
        while parent[c] != c {
            parent[c] = parent[parent[c]];
            c = parent[c];
        }
        c
    }
    for (i, &(li, cx, cy)) in keys.iter().enumerate() {
        for dl in 0..=1 {
            for dx in -1..=1 {
                for dy in -1..=1 {
                    // A patch does not climb from one object's top into
                    // the next object's first layer.
                    if dl == 1 && base.get(li + 1) != Some(&base[li]) {
                        continue;
                    }
                    if let Some(&j) = slot.get(&(li + dl, cx + dx, cy + dy)) {
                        let (a, b) = (find(&mut parent, i), find(&mut parent, j));
                        if a != b {
                            parent[a] = b;
                        }
                    }
                }
            }
        }
    }
    let mut groups: std::collections::HashMap<usize, Vec<usize>> = Default::default();
    for (i, key) in keys.iter().enumerate() {
        let root = find(&mut parent, i);
        groups.entry(root).or_default().extend(&cells[key]);
    }
    let mut patches: Vec<HoldPatch> = groups
        .into_values()
        .map(|members| {
            let first = members
                .iter()
                .copied()
                .min_by(|&a, &b| {
                    (bad[a].li, bad[a].x, bad[a].y)
                        .partial_cmp(&(bad[b].li, bad[b].x, bad[b].y))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .expect("a patch has a bead");
            let (li, x, y) = (bad[first].li, bad[first].x, bad[first].y);
            // The first layer's samples in the order `at` was picked by, and an even spread of them.
            let mut born: Vec<(f64, f64)> = members
                .iter()
                .filter(|&&k| bad[k].li == li)
                .map(|&k| (bad[k].x, bad[k].y))
                .collect();
            born.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let keep = born.len().min(HOLD_FIRST_POINTS);
            let first = (0..keep)
                .map(|i| {
                    let at = if keep > 1 {
                        i * (born.len() - 1) / (keep - 1)
                    } else {
                        0
                    };
                    let (px, py) = born[at];
                    rule.plate(px, py, layers[li].z)
                })
                .collect();
            HoldPatch {
                mm: members.iter().map(|&k| bad[k].mm).sum(),
                dangling_mm: members
                    .iter()
                    .filter(|&&k| bad[k].dangling)
                    .map(|&k| bad[k].mm)
                    .sum(),
                bridged_mm: members
                    .iter()
                    .filter(|&&k| bad[k].bridged)
                    .map(|&k| bad[k].mm)
                    .sum(),
                longest_span_mm: members.iter().map(|&k| bad[k].span).fold(0.0, f64::max),
                layers: [
                    layers[li].index,
                    layers[members.iter().map(|&k| bad[k].li).max().unwrap_or(li)].index,
                ],
                at: rule.plate(x, y, layers[li].z),
                first,
            }
        })
        .collect();
    patches.sort_by(|a, b| b.mm.total_cmp(&a.mm).then(a.layers.cmp(&b.layers)));
    out.patches = patches.len();
    patches.truncate(HOLD_PATCHES_KEPT);
    out.largest = patches;
    out
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeCensus {
    /// Tips the walk started, packed and seeded alike. Each one is a limb.
    pub tips: usize,
    /// Limbs that never merged into another.
    pub trees: usize,
    /// Tips carried by the largest tree.
    pub largest_tips: usize,
    /// From the highest tip of a tree down to the foot of its trunk.
    pub tallest_mm: f64,
    /// Limbs that ended standing on the part, pushed into it, or on the bed.
    pub on_part: usize,
    pub pinched: usize,
    pub on_bed: usize,
}

/// Tree trunk disks with interface `from_mm..to_mm` above their footprint.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeDepth {
    pub from_mm: f64,
    pub to_mm: f64,
    /// Disk slices counted on every layer, so a 1 mm tall branch at 0.2 mm counts 5.
    pub disks: usize,
    pub mean_radius_mm: f64,
    pub p90_radius_mm: f64,
    /// Trunk disk volume in this band.
    pub volume_mm3: f64,
}

const TREE_DEPTH_EDGES_MM: [f64; 6] = [0.0, 2.0, 5.0, 10.0, 20.0, f64::INFINITY];

pub fn audit_slice(
    mesh: &Mesh,
    blend: &BlendMode,
    settings: &SliceSettings,
    nozzle_diameter: f64,
) -> Result<SliceAudit, String> {
    let started = Instant::now();
    let planned = plan(mesh, blend, settings, nozzle_diameter)?;
    let plan_ms = started.elapsed().as_secs_f64() * 1000.0;
    let index = ZIndex::build(mesh);
    let bands = &planned.cut.bands;
    let supports = &planned.supports.layers;
    let regions: Vec<Vec<Loop>> = supports.par_iter().map(support_region).collect();
    let columns: Vec<Vec<Loop>> = supports.par_iter().map(column_region).collect();
    let rows: Vec<LayerRow> = (0..bands.len())
        .into_par_iter()
        .map(|i| {
            let band = bands[i];
            let (fresh, stats) = index.slice_with_stats(band.cut_z());
            let mid = &fresh;
            let piece = &planned.cut.contours[i];
            let region = &regions[i];
            let column_floating = if i == 0 || columns[i].is_empty() {
                0.0
            } else {
                let below = boolean_union(&regions[i - 1], &planned.cut.contours[i - 1]);
                area_min(
                    &boolean_diff(&columns[i], &offset_loops(&below, FLOAT_TOLERANCE_MM)),
                    FLOAT_SPECK_MM2,
                )
            };
            // Interface used to be ignored here, so a lavender island with no
            // trunk read as zero floating support.
            let iface_floating = if i == 0 {
                0.0
            } else {
                crate::support::orphan_interface_area(
                    &supports[i].interface,
                    &supports[i - 1],
                    &planned.cut.contours[i - 1],
                )
            };
            let floating = column_floating + iface_floating;
            let exposed = match planned.cut.contours.get(i + 1) {
                Some(above) => boolean_diff(piece, above),
                None => piece.clone(),
            };
            let unskinned = if exposed.is_empty() {
                0.0
            } else {
                let skin = skin_cover(&planned.layers[i].paths);
                area(&boolean_diff(&exposed, &skin))
            };
            let printed: Vec<Extrusion> = planned.layers[i]
                .paths
                .iter()
                .filter(|p| {
                    !matches!(
                        p.kind,
                        PathKind::Support | PathKind::SupportInterface | PathKind::Skirt
                    )
                })
                .cloned()
                .collect();
            let cover = bead_cover(&printed);
            let specks = |loops: Vec<Loop>| uncovered_area(&loops);
            let skin_band = boolean_diff(piece, &offset_loops(piece, -settings.line_width * 0.5));
            let open_skin = if skin_band.is_empty() {
                0.0
            } else {
                specks(boolean_diff(&skin_band, &cover))
            };
            let stray = specks(boolean_diff(
                &cover,
                &offset_loops(piece, settings.line_width * 0.5),
            ));
            LayerRow {
                z: band.z,
                unskinned,
                open_skin,
                stray,
                h: band.height,
                sliced: area(piece),
                missing: area(&boolean_diff(&fresh, piece)),
                stats,
                support: area(region),
                inside: area(&boolean_intersect(
                    region,
                    &offset_loops(mid, -INSIDE_TOLERANCE_MM),
                )),
                floating,
            }
        })
        .collect();
    let mut out = SliceAudit {
        layers: bands.len(),
        plan_ms,
        mesh_volume_mm3: mesh_volume(mesh),
        ..SliceAudit::default()
    };
    for row in &rows {
        out.sliced_volume_mm3 += row.sliced * row.h;
        out.missing_mm3 += row.missing * row.h;
        out.repaired_layers += usize::from(row.stats.bridged > 0);
        out.bridged_mm += row.stats.bridged_mm;
        out.dropped_chains += row.stats.dropped;
        out.support_mm3 += row.support * row.h;
        out.support_inside_mm3 += row.inside * row.h;
        out.support_floating_mm3 += row.floating * row.h;
        out.unskinned_top_mm2 += row.unskinned;
        out.open_skin_mm2 += row.open_skin;
        out.stray_bead_mm2 += row.stray;
        if row.stray > 0.0 && out.worst_stray.is_none_or(|(_, a)| row.stray > a) {
            out.worst_stray = Some((row.z, row.stray));
        }
        if row.open_skin > 0.0 && out.worst_open_skin.is_none_or(|(_, a)| row.open_skin > a) {
            out.worst_open_skin = Some((row.z, row.open_skin));
        }
        if row.unskinned > 0.0 && out.worst_unskinned.is_none_or(|(_, a)| row.unskinned > a) {
            out.worst_unskinned = Some((row.z, row.unskinned));
        }
        if row.floating > 0.0 {
            out.floating_layers += 1;
            if out.worst_floating.is_none_or(|(_, a)| row.floating > a) {
                out.worst_floating = Some((row.z, row.floating));
            }
        }
    }
    out.tree_depths = tree_depths(supports, bands);
    out.trees = tree_census(&planned.supports.forest, bands);
    out.coverage = planned.coverage;
    let hold_layers: Vec<HoldLayer> = planned
        .layers
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.paths.is_empty())
        .map(|(i, l)| HoldLayer {
            index: i,
            z: l.z,
            starts_stack: i == 0,
            beads: l
                .paths
                .iter()
                .map(|p| (p.kind, p.points.as_slice(), [0.0, 0.0], p.bead_height))
                .collect(),
        })
        .collect();
    let z_gap = settings
        .support_z_gap_mm
        .unwrap_or_else(|| settings.layer_height.max(0.12));
    let rule = HoldRule::new(settings.line_width, settings.layer_height, z_gap, None);
    out.part_hold = part_hold(&hold_layers, &rule);
    out.support_stability = support_stability(&hold_layers, &rule).finish(None);
    Ok(out)
}

/// Each limb joins the tree of the host it merged into. Hosts always have
/// the smaller id, so one pass in id order finds every root.
fn tree_census(forest: &Forest, bands: &[crate::adaptive::LayerBand]) -> TreeCensus {
    let n = forest.limbs.len();
    let mut census = TreeCensus {
        tips: n,
        ..TreeCensus::default()
    };
    let mut root = Vec::with_capacity(n);
    let mut tips = vec![0usize; n];
    let mut highest = vec![0usize; n];
    for (k, limb) in forest.limbs.iter().enumerate() {
        let r = match limb.end {
            End::Merged { into } => root[into.0 as usize - 1],
            End::Landed => {
                census.on_part += 1;
                k
            }
            End::Pinched => {
                census.pinched += 1;
                k
            }
            End::Bed => {
                census.on_bed += 1;
                k
            }
        };
        root.push(r);
        tips[r] += 1;
        highest[r] = highest[r].max(limb.top);
    }
    for (k, limb) in forest.limbs.iter().enumerate() {
        if root[k] != k {
            continue;
        }
        census.trees += 1;
        census.largest_tips = census.largest_tips.max(tips[k]);
        let foot = &bands[limb.top + 1 - limb.knots.len()];
        let tall = bands[highest[k]].z - (foot.z - foot.height);
        census.tallest_mm = census.tallest_mm.max(tall);
    }
    census
}

/// Vertical distance from each trunk disk up to the nearest interface over its
/// footprint, then radius statistics per depth band. A tree that thickens only
/// where it carries many tips keeps the shallow bands thin.
fn tree_depths(supports: &[SupportLayer], bands: &[crate::adaptive::LayerBand]) -> Vec<TreeDepth> {
    let bounds: Vec<Option<([f64; 2], [f64; 2])>> = supports
        .iter()
        .map(|s| crate::poly::loop_bounds(&s.interface))
        .collect();
    let samples: Vec<(f64, f64, f64)> = (0..supports.len())
        .into_par_iter()
        .flat_map_iter(|i| {
            let layer = &supports[i];
            let bounds = &bounds;
            layer.disks.iter().map(move |&Disk { xy: c, r, .. }| {
                let mut depth = f64::INFINITY;
                for j in i + 1..supports.len() {
                    let dz = bands[j].z - bands[i].z;
                    if dz > 60.0 {
                        break;
                    }
                    let Some((min, max)) = bounds[j] else {
                        continue;
                    };
                    if c[0] < min[0] - r
                        || c[0] > max[0] + r
                        || c[1] < min[1] - r
                        || c[1] > max[1] + r
                    {
                        continue;
                    }
                    let iface = &supports[j].interface;
                    if crate::poly::in_solid(iface, c[0], c[1])
                        || crate::poly::distance_to_outline(iface, c) <= r
                    {
                        depth = dz;
                        break;
                    }
                }
                (depth, r, bands[i].height)
            })
        })
        .collect();
    TREE_DEPTH_EDGES_MM
        .windows(2)
        .map(|w| {
            let mut radii: Vec<f64> = Vec::new();
            let mut volume = 0.0;
            for (d, r, h) in &samples {
                if *d >= w[0] && *d < w[1] {
                    radii.push(*r);
                    volume += std::f64::consts::PI * r * r * h;
                }
            }
            radii.sort_by(f64::total_cmp);
            let n = radii.len();
            TreeDepth {
                from_mm: w[0],
                to_mm: w[1],
                disks: n,
                mean_radius_mm: if n == 0 {
                    0.0
                } else {
                    radii.iter().sum::<f64>() / n as f64
                },
                p90_radius_mm: if n == 0 {
                    0.0
                } else {
                    radii[(n * 9 / 10).min(n - 1)]
                },
                volume_mm3: volume,
            }
        })
        .collect()
}

struct LayerRow {
    z: f64,
    h: f64,
    sliced: f64,
    missing: f64,
    stats: crate::index::CutStats,
    support: f64,
    inside: f64,
    floating: f64,
    unskinned: f64,
    open_skin: f64,
    stray: f64,
}

/// Area of `loops` without the specks, counted per outline with its holes.
/// A hairline ring between an outline and a bead that reaches it is an
/// outline and a hole of almost the same size. Adding their areas unsigned
/// counted twice the layer as open skin.
fn uncovered_area(loops: &[Loop]) -> f64 {
    crate::toolpath::island_loops(loops)
        .iter()
        .map(|island| island.iter().map(|l| signed_area(l)).sum::<f64>())
        .filter(|a| *a >= OPEN_SKIN_SPECK_MM2)
        .sum()
}

/// Footprint of the beads that close a surface: walls, gap fill, and solid skins.
fn skin_cover(paths: &[Extrusion]) -> Vec<Loop> {
    let solid: Vec<Extrusion> = paths
        .iter()
        .filter(|p| {
            matches!(
                p.kind,
                PathKind::Outer
                    | PathKind::Inner
                    | PathKind::Wall
                    | PathKind::ThinWall
                    | PathKind::GapFill
                    | PathKind::Solid
                    | PathKind::Top
                    | PathKind::Bridge
            )
        })
        .cloned()
        .collect();
    bead_cover(&solid)
}

/// Where this layer prints support: the sparse and interface regions, or the tree disks.
fn support_region(layer: &SupportLayer) -> Vec<Loop> {
    boolean_union(&column_region(layer), &layer.interface)
}

/// The load-bearing part of the support: grid columns or tree trunk disks.
fn column_region(layer: &SupportLayer) -> Vec<Loop> {
    let mut region = layer.sparse.clone();
    let disks: Vec<Loop> = layer
        .disks
        .iter()
        .map(|&Disk { xy: c, r, .. }| {
            (0..24)
                .map(|k| {
                    let a = k as f64 * std::f64::consts::TAU / 24.0;
                    [c[0] + r * a.cos(), c[1] + r * a.sin()]
                })
                .collect()
        })
        .collect();
    if !disks.is_empty() {
        region = boolean_union(&region, &crate::poly::resolve_nonzero(disks));
    }
    region
}

/// Area kept by a small union: specks under 0.3 mm² are clipping noise.
fn area(loops: &[Loop]) -> f64 {
    area_min(loops, 0.3)
}

fn area_min(loops: &[Loop], min: f64) -> f64 {
    loops
        .iter()
        .map(|l| signed_area(l))
        .filter(|a| a.abs() >= min)
        .sum::<f64>()
        .max(0.0)
}

fn mesh_volume(mesh: &Mesh) -> f64 {
    mesh.triangles
        .iter()
        .map(|[a, b, c]| {
            (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum::<f64>()
        .abs()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x0: f64, y0: f64, side: f64) -> Loop {
        vec![
            [x0, y0],
            [x0 + side, y0],
            [x0 + side, y0 + side],
            [x0, y0 + side],
        ]
    }

    #[test]
    fn a_hairline_ring_counts_as_its_own_area() {
        let mut hole = square(0.05, 0.05, 9.9);
        hole.reverse();
        let ring = vec![square(0.0, 0.0, 10.0), hole];
        let area = uncovered_area(&ring);
        assert!((area - 1.99).abs() < 1e-6, "{area}");
    }

    /// A 45° belt frame that puts slice Z straight into lab height, so the
    /// belt never holds a bead in these tests above the first layer.
    fn belt_45() -> crate::belt::Frame {
        let s = std::f64::consts::FRAC_1_SQRT_2;
        crate::belt::Frame {
            sin_a: s,
            cos_a: s,
            z_drop: 0.0,
            y_shift: -1000.0,
        }
    }

    fn line(y: f64) -> Vec<[f64; 2]> {
        vec![[0.0, y], [10.0, y]]
    }

    type Stack = [Vec<(PathKind, Vec<[f64; 2]>)>];

    fn rows(stack: &Stack) -> Vec<HoldLayer<'_>> {
        stack
            .iter()
            .enumerate()
            .map(|(i, beads)| HoldLayer {
                index: i,
                z: 0.2 * (i + 1) as f64,
                starts_stack: i == 0,
                beads: beads
                    .iter()
                    .map(|(k, p)| (*k, p.as_slice(), [0.0, 0.0], 0.0))
                    .collect(),
            })
            .collect()
    }

    fn check(stack: &Stack, belt: bool) -> PartHold {
        let rule = HoldRule::new(0.45, 0.2, 0.2, belt.then(|| (belt_45(), 0.0, 0.0)));
        part_hold(&rows(stack), &rule)
    }

    #[test]
    fn a_bead_over_a_bead_is_held() {
        let stack = vec![
            vec![(PathKind::Outer, line(0.0))],
            vec![(PathKind::Outer, line(0.2))],
        ];
        let hold = check(&stack, true);
        assert!((hold.part_mm - 20.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
        assert_eq!(hold.no_bead_under_mm, 0.0, "{hold:?}");
    }

    #[test]
    fn a_bead_with_something_under_each_half_is_held() {
        // Down the belt at `x`, 10 mm long: a side wall that steps in.
        let wall = |x: f64| vec![[x, 0.0], [x, 10.0]];
        let over = |below: &[(PathKind, f64)]| {
            let below = below.iter().map(|&(kind, x)| (kind, wall(x))).collect();
            check(&[below, vec![(PathKind::ThinWall, wall(0.33))]], true)
        };
        let both = over(&[
            (PathKind::ThinWall, 0.0),
            (PathKind::SupportInterface, 0.66),
        ]);
        assert!((both.no_bead_under_mm - 10.0).abs() < 1e-9, "{both:?}");
        assert_eq!(both.unheld_mm, 0.0, "{both:?}");
        // With one edge on the last wall and nothing under the other it hangs.
        let one = over(&[(PathKind::ThinWall, 0.0)]);
        assert!((one.unheld_mm - 10.0).abs() < 1e-9, "{one:?}");
    }

    #[test]
    fn a_patch_keeps_a_spread_of_its_first_layer() {
        // A 10 mm row 5 mm off the one under it, then a row on top of it:
        // the patch is born on layer 1, along the whole row.
        let hold = check(
            &[
                vec![(PathKind::Outer, line(0.0))],
                vec![(PathKind::Outer, line(5.0))],
                vec![(PathKind::Outer, line(5.0))],
            ],
            false,
        );
        let patch = &hold.largest[0];
        assert_eq!(patch.layers, [1, 1], "{hold:?}");
        assert_eq!(patch.first.len(), HOLD_FIRST_POINTS, "{patch:?}");
        assert_eq!(patch.first[0], patch.at, "{patch:?}");
        let xs: Vec<f64> = patch.first.iter().map(|p| p[0]).collect();
        assert!(xs.windows(2).all(|w| w[0] <= w[1]), "{xs:?}");
        assert!(xs[0] < 0.5 && *xs.last().unwrap() > 9.5, "{xs:?}");
        assert!(
            patch
                .first
                .iter()
                .all(|p| (p[1] - 5.0).abs() < 1e-9 && (p[2] - 0.4).abs() < 1e-9),
            "{patch:?}"
        );
    }

    #[test]
    fn a_belt_bead_leans_downhill_further_than_uphill() {
        // Gravity runs along +Y in the slice frame. 0.4 mm downhill is
        // inside the 0.5 mm sag; 0.4 mm uphill is past the 0.3 mm reach.
        let down = check(
            &[
                vec![(PathKind::Outer, line(0.0))],
                vec![(PathKind::Outer, line(-0.4))],
            ],
            true,
        );
        assert!((down.no_bead_under_mm - 10.0).abs() < 1e-9, "{down:?}");
        assert_eq!(down.unheld_mm, 0.0, "{down:?}");
        let up = check(
            &[
                vec![(PathKind::Outer, line(0.0))],
                vec![(PathKind::Outer, line(0.4))],
            ],
            true,
        );
        assert!((up.unheld_mm - 10.0).abs() < 1e-9, "{up:?}");
        assert!((up.dangling_mm - 10.0).abs() < 1e-9, "{up:?}");
        assert_eq!(up.patches, 1);
        assert_eq!(up.largest[0].layers, [1, 1]);
        // A flat bed has no downhill side.
        let flat = check(
            &[
                vec![(PathKind::Outer, line(0.0))],
                vec![(PathKind::Outer, line(-0.4))],
            ],
            false,
        );
        assert!((flat.unheld_mm - 10.0).abs() < 1e-9, "{flat:?}");
    }

    #[test]
    fn support_under_the_gap_holds_where_gravity_carries_the_bead() {
        // Interface two layers down, 0.5 mm downhill: the bead falls 0.4 mm
        // along +Y over those two layers, plus the 0.3 mm reach.
        let stack = vec![
            vec![(PathKind::SupportInterface, line(0.5))],
            vec![],
            vec![(PathKind::Bridge, line(0.0))],
        ];
        let hold = check(&stack, true);
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
        let flat = check(&stack, false);
        assert!((flat.unheld_mm - 10.0).abs() < 1e-9, "{flat:?}");
    }

    #[test]
    fn a_bead_beside_a_held_bead_hangs_and_one_alone_dangles() {
        let stack = vec![
            vec![(PathKind::Outer, line(0.0))],
            vec![
                (PathKind::Outer, line(0.0)),
                (PathKind::Inner, line(0.4)),
                (PathKind::Solid, line(-3.0)),
            ],
        ];
        let hold = check(&stack, true);
        assert!((hold.unheld_mm - 20.0).abs() < 1e-9, "{hold:?}");
        assert!((hold.dangling_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.patches, 2, "{hold:?}");
    }

    #[test]
    fn a_span_runs_along_a_path_until_it_lands_or_turns() {
        // Over a floor from X 0 to 3: a row along X spans the 6.8 mm past it
        // and its reach, and a zigzag's rows across Y are spans of 2 mm each.
        let floor: Vec<_> = (0..20)
            .map(|k| {
                (
                    PathKind::Solid,
                    vec![[0.0, k as f64 * 0.4 - 4.0], [3.0, k as f64 * 0.4 - 4.0]],
                )
            })
            .collect();
        let along = check(
            &[floor.clone(), vec![(PathKind::GapFill, line(0.0))]],
            false,
        );
        assert!((along.longest_span_mm - 6.8).abs() < 0.11, "{along:?}");
        assert_eq!(along.largest[0].longest_span_mm, along.longest_span_mm);
        let zigzag = vec![
            [5.0, 0.0],
            [5.0, 2.0],
            [5.4, 2.0],
            [5.4, 0.0],
            [5.8, 0.0],
            [5.8, 2.0],
        ];
        let across = check(&[floor, vec![(PathKind::Bridge, zigzag)]], false);
        assert!((across.unheld_mm - 6.8).abs() < 0.11, "{across:?}");
        assert!((across.longest_span_mm - 2.0).abs() < 0.11, "{across:?}");
    }

    type TallStack = [(f64, Vec<(PathKind, Vec<[f64; 2]>, f64)>)];

    /// Layers at their own Z, each bead with its bead height.
    fn tall_check(stack: &TallStack) -> PartHold {
        let layers: Vec<HoldLayer> = stack
            .iter()
            .enumerate()
            .map(|(i, (z, beads))| HoldLayer {
                index: i,
                z: *z,
                starts_stack: i == 0 || *z < stack[i - 1].0,
                beads: beads
                    .iter()
                    .map(|(k, p, h)| (*k, p.as_slice(), [0.0, 0.0], *h))
                    .collect(),
            })
            .collect();
        part_hold(&layers, &HoldRule::new(0.45, 0.2, 0.2, None))
    }

    fn walls() -> (PathKind, Vec<[f64; 2]>, f64) {
        (PathKind::Outer, vec![[0.0, -5.0], [10.0, -5.0]], 0.0)
    }

    fn sparse(bead_height: f64) -> (PathKind, Vec<[f64; 2]>, f64) {
        (PathKind::Sparse, line(0.0), bead_height)
    }

    /// Combined sparse infill prints every other layer twice as tall: the
    /// layer under it has walls only, and it stands on the sparse infill two
    /// layers down. The check read it against the layer under it, and counted
    /// every combined layer's infill as standing on nothing.
    #[test]
    fn combined_sparse_infill_stands_on_the_infill_under_its_bottom() {
        let hold = tall_check(&[
            (0.2, vec![walls(), sparse(0.0)]),
            (0.4, vec![walls()]),
            (0.6, vec![walls(), sparse(0.4)]),
            (0.8, vec![walls()]),
            // A bead of the layer height over the walls-only layer still
            // stands on nothing.
            (1.0, vec![walls(), sparse(0.0)]),
        ]);
        assert!((hold.unheld_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.largest[0].layers, [4, 4], "{hold:?}");
    }

    /// Before #971 the planner sized a combined bead as its own layer's
    /// height times the layers it spans. Over a thinner layer, a 0.2 mm layer's bead of two is
    /// 0.4 mm, so its bottom (0.35) lies under the true one (0.40). The
    /// highest layer at or under 0.35 is the walls-only one at 0.2; the
    /// nearest top is the infill at 0.4.
    #[test]
    fn a_tall_bead_over_layers_of_other_heights_stands_on_the_nearest_top() {
        let hold = tall_check(&[
            (0.2, vec![walls()]),
            (0.4, vec![walls(), sparse(0.0)]),
            (0.55, vec![walls()]),
            (0.75, vec![walls(), sparse(0.4)]),
        ]);
        // Only the infill at 0.4, over walls alone, stands on nothing.
        assert!((hold.unheld_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(
            (hold.patches, hold.largest[0].layers),
            (1, [1, 1]),
            "{hold:?}"
        );
        // Thicker under thinner: 0.15 x 2 = 0.3 puts the bottom at 0.45,
        // over the true 0.4.
        let hold = tall_check(&[
            (0.2, vec![walls(), sparse(0.0)]),
            (0.4, vec![walls(), sparse(0.0)]),
            (0.6, vec![walls()]),
            (0.75, vec![walls(), sparse(0.3)]),
        ]);
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
    }

    /// Adaptive slope_ramp, layer 39, as sliced before #971: a 0.08 mm
    /// layer's bead of two was 0.16 mm, over a 0.2 mm layer with no infill. The nearest top to its
    /// bottom (7.72) is that layer's (7.80); the infill it stands on is the
    /// next one down (7.60), the highest at or under its bottom.
    #[test]
    fn a_tall_bead_over_a_thicker_layer_stands_on_the_infill_under_its_bottom() {
        let hold = tall_check(&[
            (0.2, vec![walls(), sparse(0.0)]),
            (0.4, vec![walls()]),
            (0.48, vec![walls(), sparse(0.16)]),
        ]);
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
    }

    /// Two object stacks, one printed after the other: the second starts
    /// back at the bed, under the first one's top. Its first layer stands on
    /// the bed, its second on its first, and its tall bead on its own infill
    /// three layers down, never on the first object's.
    #[test]
    fn a_second_object_stack_stands_on_the_bed_and_on_itself() {
        let far = |kind: PathKind, h: f64| (kind, vec![[50.0, 0.0], [60.0, 0.0]], h);
        let hold = tall_check(&[
            (0.2, vec![walls(), sparse(0.0)]),
            (0.4, vec![walls(), sparse(0.0)]),
            (0.6, vec![walls(), sparse(0.0)]),
            (
                0.2,
                vec![far(PathKind::Outer, 0.0), far(PathKind::Sparse, 0.0)],
            ),
            (0.4, vec![far(PathKind::Outer, 0.0)]),
            (
                0.6,
                vec![far(PathKind::Outer, 0.0), far(PathKind::Sparse, 0.4)],
            ),
        ]);
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
        // The same second stack with no infill under its tall bead: that bead
        // stands on nothing, though the first stack has infill at that height.
        let hold = tall_check(&[
            (0.2, vec![(PathKind::Outer, line(0.0), 0.0), sparse(0.0)]),
            (0.4, vec![(PathKind::Outer, line(0.0), 0.0), sparse(0.0)]),
            (0.2, vec![walls()]),
            (0.4, vec![walls()]),
            (0.6, vec![walls(), sparse(0.4)]),
        ]);
        assert!((hold.unheld_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.largest[0].layers, [4, 4], "{hold:?}");
    }

    /// A tall bead low in the second stack looks back no further than its
    /// own first layer. The first stack has infill at Z 0.15, exactly at the
    /// bead's bottom; its own first layer (0.2, walls only) is 0.05 off. A
    /// look-back over the whole plate takes the nearer top, the first
    /// object's, and calls the bead held.
    #[test]
    fn a_tall_bead_looks_back_no_further_than_its_stack() {
        let hold = tall_check(&[
            (0.15, vec![walls(), sparse(0.0)]),
            (0.35, vec![walls(), sparse(0.0)]),
            (0.55, vec![walls(), sparse(0.0)]),
            (0.2, vec![walls()]),
            (0.4, vec![walls()]),
            (0.6, vec![walls(), sparse(0.45)]),
        ]);
        assert!((hold.unheld_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.largest[0].layers, [5, 5], "{hold:?}");
    }

    #[test]
    fn a_bead_three_layers_tall_stands_three_layers_down() {
        let hold = tall_check(&[
            (0.2, vec![walls(), sparse(0.0)]),
            (0.4, vec![walls()]),
            (0.6, vec![walls()]),
            (0.8, vec![walls(), sparse(0.6)]),
        ]);
        assert_eq!(hold.unheld_mm, 0.0, "{hold:?}");
        // Nothing three layers down: it stands on nothing.
        let hold = tall_check(&[
            (0.2, vec![walls()]),
            (0.4, vec![walls()]),
            (0.6, vec![walls()]),
            (0.8, vec![walls(), sparse(0.6)]),
        ]);
        assert!((hold.unheld_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.largest[0].layers, [3, 3], "{hold:?}");
    }

    /// Samples of 0.2 mm, held where `pattern` has `#`.
    fn runs_of(pattern: &str, closed: bool) -> String {
        let held: Vec<bool> = pattern.chars().map(|c| c == '#').collect();
        let mm = vec![0.2; held.len()];
        let anchor = 0.45 - HOLD_STEP_MM;
        bridged_runs(&mm, &held, closed, anchor, HOLD_BRIDGE_MM)
            .iter()
            .zip(&held)
            .map(|(&b, &h)| {
                if h {
                    '#'
                } else if b {
                    'b'
                } else {
                    '.'
                }
            })
            .collect()
    }

    #[test]
    fn a_bridged_run_holds_on_a_bead_width_at_each_end() {
        // Two held samples at each end: bridged.
        assert_eq!(runs_of("##....##", false), "##bbbb##");
        // One grazing sample between two runs: neither is anchored there.
        let one = format!("##{}#{}##", ".".repeat(24), ".".repeat(24));
        assert_eq!(runs_of(&one, false), one);
        // A run at an open path's end lands on nothing.
        assert_eq!(runs_of("##....", false), "##....");
        // Longer than the bridge limit: 26 samples, 5.2 mm.
        let long = format!("##{}##", ".".repeat(26));
        assert_eq!(runs_of(&long, false), long);
    }

    #[test]
    fn a_loop_judges_the_run_across_its_seam_whole() {
        // 1 mm unheld either side of the seam: one 2 mm run, bridged.
        assert_eq!(runs_of(".....######.....", true), "bbbbb######bbbbb");
        // The same samples on an open path: each end lands on nothing.
        assert_eq!(runs_of(".....######.....", false), ".....######.....");
        // 3 mm either side: one 6 mm run, past the limit, although each half
        // alone is under it.
        let wrap = format!("{}######{}", ".".repeat(15), ".".repeat(15));
        assert_eq!(runs_of(&wrap, true), wrap);
    }

    /// Lines `pitch` apart along X across a row at Y 0, as top skin crosses
    /// the sparse infill under it. The row ends on the fourth line.
    fn skin_over(pitch: f64) -> PartHold {
        let floor: Vec<_> = (0..4)
            .map(|k| {
                let x = k as f64 * pitch;
                (PathKind::Sparse, vec![[x, -3.0], [x, 3.0]])
            })
            .collect();
        let row = vec![[0.0, 0.0], [3.0 * pitch, 0.0]];
        check(&[floor, vec![(PathKind::Top, row)]], false)
    }

    #[test]
    fn skin_crossing_sparse_gaps_is_bridged_and_a_wider_gap_is_not() {
        let narrow = skin_over(3.0);
        assert!(narrow.unheld_mm > 6.0, "{narrow:?}");
        assert!(
            (narrow.bridged_mm - narrow.unheld_mm).abs() < 1e-9,
            "{narrow:?}"
        );
        assert!(
            (narrow.largest[0].bridged_mm - narrow.largest[0].mm).abs() < 1e-9,
            "{narrow:?}"
        );
        let wide = skin_over(6.5);
        assert!(wide.unheld_mm > 15.0, "{wide:?}");
        assert_eq!(wide.bridged_mm, 0.0, "{wide:?}");
    }

    #[test]
    fn a_row_held_at_one_end_only_is_not_bridged() {
        // Off a 1 mm floor into the air, 3 mm: short, but it lands on nothing.
        let floor = vec![(PathKind::Solid, vec![[0.0, 0.0], [1.0, 0.0]])];
        let hold = check(
            &[floor, vec![(PathKind::Outer, vec![[0.0, 0.0], [4.0, 0.0]])]],
            false,
        );
        assert!(hold.unheld_mm > 2.0, "{hold:?}");
        assert_eq!(hold.bridged_mm, 0.0, "{hold:?}");
    }

    #[test]
    fn equally_unheld_layers_keep_the_earliest_five() {
        let stack: Vec<_> = (0..12)
            .map(|i| vec![(PathKind::Outer, line(5.0 * i as f64))])
            .collect();
        let hold = check(&stack, false);
        let ids: Vec<_> = hold.worst_layers.iter().map(|row| row.layer).collect();
        assert_eq!(ids, [1, 2, 3, 4, 5]);
    }

    #[test]
    fn worst_layers_name_the_layer_and_its_kind() {
        let hold = check(
            &[
                vec![(PathKind::Outer, line(0.0))],
                vec![(PathKind::Outer, line(0.0)), (PathKind::Solid, line(5.0))],
                vec![(PathKind::Outer, line(0.0))],
                vec![
                    (PathKind::Outer, line(0.0)),
                    (PathKind::Top, line(-5.0)),
                    (PathKind::Top, line(-8.0)),
                    (PathKind::Bridge, vec![[0.0, 9.0], [2.0, 9.0]]),
                ],
            ],
            false,
        );
        let worst: Vec<_> = hold
            .worst_layers
            .iter()
            .map(|l| (l.layer, l.kind, l.mm.round()))
            .collect();
        assert_eq!(worst, [(3, "top", 22.0), (1, "solid", 10.0)], "{hold:?}");
        assert_eq!(hold.worst_layers[0].at, [0.1, -5.0, 0.8], "{hold:?}");
    }

    #[test]
    fn skirt_and_ironing_are_not_part_beads() {
        let stack = vec![
            vec![(PathKind::Outer, line(0.0))],
            vec![
                (PathKind::Skirt, line(5.0)),
                (PathKind::Ironing, line(-5.0)),
            ],
        ];
        let hold = check(&stack, true);
        assert!((hold.part_mm - 10.0).abs() < 1e-9, "{hold:?}");
        assert_eq!(hold.unheld_mm, 0.0);
    }

    #[test]
    fn specks_under_the_floor_are_dropped() {
        let loops = vec![square(0.0, 0.0, 0.2), square(5.0, 5.0, 1.0)];
        assert!((uncovered_area(&loops) - 1.0).abs() < 1e-9);
    }
}
