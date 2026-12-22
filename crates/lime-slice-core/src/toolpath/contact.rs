//! What a support prints under a part: the rows it holds the part on, and
//! the sheets that carry those rows down to the floor.
//!
//! A layer's plastic is laid once. Rows crossed on one layer put two beads
//! at every crossing: the second ploughs through the first and leaves a lump
//! that closes the gap to the part, which welds to it, while the open squares
//! between hold nothing. So the rows of a layer all run one way, and the body
//! under them is sheets side by side that never cross.

use super::fill_lines::{rot, rotate_loops, scan_through};
use super::infill::clip_infill;
use super::middle::{middles, Narrow};
use super::open_order::chain_ends;
use super::outline::Outline;
use super::scarf::polyline_len;
use super::seams::dist2;
use super::void_fill::{closed_len, net_area};
use super::{extrusion, Extrusion, PathKind, SkinRows};
use crate::poly::{
    boolean_diff, boolean_intersect, boolean_union, clip_to_rect, drop_slivers, local_diff,
    loop_bounds, offset_loops, stroke, Loop,
};
use crate::strategy::{support_speed, ResolvedStrategy};
use crate::support::components;
use std::borrow::Cow;
use std::f64::consts::{FRAC_PI_2, PI};

type Line = Vec<[f64; 2]>;

/// What a layer of interface is laid among.
#[derive(Clone, Copy, Debug, Default)]
pub struct Contact<'a> {
    /// The part in the gap over the last layer, over this one, and over each
    /// layer above whose contact this one carries, and one more.
    pub over: &'a [Cow<'a, [Loop]>],
    /// Which layer this is.
    pub layer: usize,
    /// From the part's outline to the centreline of the row beside it, mm.
    pub clear: f64,
    /// The faces that come whole in one layer, each with its place in `over`.
    pub faces: &'a [(usize, &'a SkinRows)],
    /// The interface one layer down.
    pub under: &'a [Loop],
}

impl Contact<'_> {
    /// `over` near `comp`.
    fn near(&self, comp: &[Loop]) -> Vec<Vec<Loop>> {
        self.over
            .iter()
            .map(|part| part_near(comp, part, self.clear + STRIP_MM))
            .collect()
    }

    /// How many layers of contact this layer carries, its own among them.
    fn carried(&self) -> usize {
        self.over.len().saturating_sub(2)
    }

    /// The way rows across `comp` run, radians.
    ///
    /// The layer nearest a face runs across the face's own rows, so each of
    /// those lies on every row it meets. Run the same way, one in two would
    /// lie over the space between two rows, all its length. Under it each
    /// layer runs across the next, and the first across the body's sheets,
    /// which run along slice Y.
    fn across(&self, comp: &[Loop]) -> f64 {
        let first = !lies_on(comp, self.under);
        let shared = |face: &SkinRows| net_area(&boolean_intersect(comp, &face.region));
        let half = net_area(comp) * 0.5;
        let face = self.faces.iter().find(|(_, face)| shared(face) > half);
        match (first, face) {
            (false, Some((at, face))) => face.angle + FRAC_PI_2 * (at % 2 + 1) as f64,
            // The only layer: as far as it can be from the sheets' way and
            // from the face's.
            (true, Some((2, face))) => {
                let off_sheets = (face.angle - FRAC_PI_2).rem_euclid(PI);
                (if off_sheets > FRAC_PI_2 {
                    off_sheets - PI
                } else {
                    off_sheets
                }) * 0.5
            }
            (false, None) if self.layer % 2 == 1 => FRAC_PI_2,
            _ => 0.0,
        }
    }
}

/// Interface no wider than this anywhere is a strip, as a slope leaves a
/// layer, mm. Its rows run along it.
pub const STRIP_MM: f64 = 4.0;

/// Two rows of one layer lie at least this many beads apart.
const ROW_APART: f64 = 0.8;

/// Where the part steps no more than this many beads from layer to layer,
/// each of its beads still lies on the last, and every second one gets a
/// row. With a row under each, a flat face and its support were one wall
/// against another, and had to be cut apart.
const SELF_HELD: f64 = 0.7;

/// The furthest a line of support steps along from the last layer's and
/// still stands on it, in beads.
const TIE_STEP: f64 = 0.55;

/// A line shorter than this is not worth its start, mm.
const STUB_MM: f64 = 0.4;

/// Rows on a region's edge are clipped to the region this much wider, so the
/// edge itself does not cut them, mm.
const EDGE_MM: f64 = 0.03;

/// Centreline to centreline, the rows that cover as much of a layer as two
/// families crossed at `density` each did.
fn row_pitch(line_width: f64, density: f64) -> f64 {
    let open = 1.0 - density.clamp(0.0, 1.0);
    line_width / (1.0 - open * open).clamp(0.3, 0.9)
}

/// The rows of one layer of support interface over `region`. Their
/// centrelines keep to it, or to the `column` it stands on.
///
/// On a slope the region is a strip along the part's outline, and the rows
/// follow that outline (`rows_on_steps`). Rows run across the slope were
/// stubs.
///
/// Under a wide face the rows are straight, and each layer crosses the last
/// (`Contact::across`), so no row spans more than the gap between two sheets.
pub fn plan_interface(
    region: &[Loop],
    column: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    contact: Contact<'_>,
) -> Vec<Extrusion> {
    if region.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let pitch = row_pitch(line_width, density);
    let mut lines = Vec::new();
    for comp in components(region) {
        let near = contact.near(&comp);
        let mut held = offset_loops(&comp, EDGE_MM);
        let along = if offset_loops(&comp, -STRIP_MM * 0.5).is_empty() || steps(&comp, &near) {
            // The rows the next layers stand on may lie past the strip, in
            // the column behind it.
            let wide = offset_loops(&comp, line_width * 0.5);
            held = boolean_union(&held, &boolean_intersect(column, &wide));
            Some(
                rows_on_steps(&comp, &held, line_width, &near, contact)
                    .unwrap_or_else(|| rows_inside(&comp, pitch, line_width)),
            )
        } else {
            None
        };
        let rows = along.unwrap_or_else(|| {
            let part = near.get(1).map_or(&[][..], Vec::as_slice);
            rows_across(&comp, &held, pitch, part, contact)
        });
        lines.extend(chain_ends(rows, pitch * 1.6, Some(&held)));
    }
    support_lines(lines, strategy, line_width, true)
}

/// Everything within `beads` line widths of the centrelines of `rows`.
pub fn beside_rows(rows: &[Extrusion], line_width: f64, beads: f64) -> Vec<Loop> {
    let lines: Vec<Line> = rows.iter().map(|r| r.points.clone()).collect();
    stroke(&lines, line_width * beads)
}

fn support_lines(
    lines: Vec<Line>,
    strategy: &ResolvedStrategy,
    line_width: f64,
    interface: bool,
) -> Vec<Extrusion> {
    let kind = if interface {
        PathKind::SupportInterface
    } else {
        PathKind::Support
    };
    let speed = support_speed(strategy, interface);
    lines
        .into_iter()
        .filter(|line| line.len() >= 2 && polyline_len(line) > STUB_MM)
        .map(|line| {
            let mut path = extrusion(kind, strategy, line, line_width);
            path.speed = speed;
            path
        })
        .collect()
}

/// `part` near `comp`: what a row within `reach` of it can follow.
fn part_near(comp: &[Loop], part: &[Loop], reach: f64) -> Vec<Loop> {
    match loop_bounds(comp) {
        Some((min, max)) if !part.is_empty() => clip_to_rect(
            part,
            [min[0] - reach, min[1] - reach],
            [max[0] + reach, max[1] + reach],
        ),
        _ => Vec::new(),
    }
}

/// The line `away` from the outline of `part`, where it lies in `held`.
fn line_off(part: &[Loop], away: f64, held: &[Loop]) -> Vec<Line> {
    let rings = offset_loops(part, away).into_iter().map(closed).collect();
    clip_infill(rings, held)
}

fn closed(mut ring: Loop) -> Line {
    if let Some(&first) = ring.first() {
        ring.push(first);
    }
    ring
}

/// Whether the face over `comp` steps across it from layer to layer, and is
/// not born whole over it.
fn steps(comp: &[Loop], near: &[Vec<Loop>]) -> bool {
    let all = net_area(comp);
    near.len() > 3
        && near[1..]
            .windows(2)
            .map(|pair| net_area(&boolean_diff(&boolean_intersect(comp, &pair[1]), &pair[0])))
            .all(|born| born < 0.7 * all)
        && near[1..]
            .iter()
            .any(|part| net_area(&boolean_intersect(comp, part)) > 0.15 * all)
}

/// Rows under a face that steps from layer to layer, along its outline.
///
/// The row that carries a layer of the part lies `clear` off the part in the
/// gap over that row, the same distance all along it. Every layer under it
/// lays the same row, as far down as the interface goes. So a row stands on
/// itself, and only the lowest spans the sheets of the body. At a pitch of
/// their own, rows on a 20 degree slope fell between the last layer's.
///
/// `near` is the part as in `Contact::over`. `None` where the strip only
/// meets the part, or lies away from it.
fn rows_on_steps(
    comp: &[Loop],
    held: &[Loop],
    line_width: f64,
    near: &[Vec<Loop>],
    contact: Contact<'_>,
) -> Option<Vec<Line>> {
    let carried = contact.carried();
    let apart = line_width * ROW_APART;
    let even = |k: &usize| (contact.layer + k) % 2 == 0;
    // This layer's own contact first. Of the others, the ones that lie under
    // every flat face go before those that may be left out there.
    let own = std::iter::once(0).filter(|_| carried > 0);
    let order = own
        .chain((1..carried).filter(even))
        .chain((1..carried).filter(|k| !even(k)));
    let mut rows: Vec<Line> = Vec::new();
    for k in order {
        let part = &near[k + 1];
        if part.is_empty() {
            continue;
        }
        let mut free = Cow::Borrowed(held);
        if !even(&k) && !near[k].is_empty() {
            let held_by_part = offset_loops(&near[k], contact.clear + line_width * SELF_HELD);
            free = Cow::Owned(boolean_diff(&free, &held_by_part));
        }
        if !rows.is_empty() {
            free = Cow::Owned(boolean_diff(&free, &stroke(&rows, apart - EDGE_MM)));
        }
        let mut lines = line_off(part, contact.clear, &free);
        lines.retain(|l| polyline_len(l) > STUB_MM);
        rows.extend(lines);
    }
    let along: f64 = rows.iter().map(|r| polyline_len(r)).sum();
    let half: f64 = comp.iter().map(closed_len).sum::<f64>() * 0.5;
    if along < 0.4 * half {
        return None;
    }
    // Under the first beads of a face, and on a step too wide for one row.
    let bare = boolean_diff(comp, &stroke(&rows, line_width));
    for piece in components(&drop_slivers(bare, 0.05)) {
        rows.extend(rows_inside(&piece, line_width * 1.1, line_width));
    }
    Some(rows)
}

/// Rows round `comp` from its edge in, and one down the middle where two do
/// not fit side by side.
fn rows_inside(comp: &[Loop], pitch: f64, line_width: f64) -> Vec<Line> {
    if offset_loops(comp, -line_width * 0.5).is_empty() {
        return middle(comp, line_width);
    }
    let mut rows: Vec<Line> = comp.iter().cloned().map(closed).collect();
    for inner in components(&offset_loops(comp, -pitch)) {
        rows.extend(rows_inside(&inner, pitch, line_width));
    }
    rows
}

/// The line down the length of a strip.
fn middle(comp: &[Loop], line_width: f64) -> Vec<Line> {
    let narrow = Narrow {
        bead: [line_width; 2],
        skip: 0.0,
        short: 0.0,
    };
    let lines = middles(comp, narrow).unwrap_or_default();
    lines.into_iter().map(|m| m.line).collect()
}

/// Straight rows over a wide patch, edge to edge, and one along the `part`
/// where the patch meets it.
fn rows_across(
    comp: &[Loop],
    held: &[Loop],
    pitch: f64,
    part: &[Loop],
    contact: Contact<'_>,
) -> Vec<Line> {
    let mut rows = Vec::new();
    let mut rest = comp.to_vec();
    if !part.is_empty() {
        rows = line_off(part, contact.clear, held);
        rows.retain(|r| polyline_len(r) > pitch * 2.0);
        if !rows.is_empty() {
            rest = boolean_diff(&rest, &offset_loops(part, contact.clear + pitch - EDGE_MM));
        }
    }
    let angle = contact.across(comp);
    for piece in components(&rest) {
        let Some((lo, hi)) = loop_bounds(&rotate_loops(&piece, -angle)) else {
            continue;
        };
        // The outer rows lie on the patch's edges, under the part's wall.
        let inset = EDGE_MM * 2.0;
        let run = (hi[1] - lo[1] - 2.0 * inset).max(1e-3);
        let count = (run / pitch).round().max(1.0);
        let through = rot([lo[0], lo[1] + inset], angle);
        let grown = offset_loops(&piece, EDGE_MM);
        rows.extend(scan_through(&grown, run / count, angle, Some(through)));
    }
    rows
}

/// At least half of `comp` lies on `under`.
fn lies_on(comp: &[Loop], under: &[Loop]) -> bool {
    if under.is_empty() {
        return false;
    }
    let on = boolean_intersect(comp, &offset_loops(under, EDGE_MM * 4.0));
    net_area(&on) >= net_area(comp) * 0.5
}

/// One support body on a layer: where it lies there, and how far it reaches
/// over all its layers. What it is built of goes by the reach, so each
/// layer's walls and sheets stand on the last one's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Body {
    pub at: ([f64; 2], [f64; 2]),
    /// From where to where across slice X, over all its layers.
    pub across: [f64; 2],
    /// The longest any of its layers is along slice Y, mm.
    pub along: f64,
}

/// A body that never reaches further across than this is one tube from its
/// foot to its top, mm. A wider one is sheets side by side.
const TUBE_MM: f64 = 14.0;

/// A tube wider than the first, or longer than the second, has a line folded
/// from wall to wall inside it, mm.
const BRACED_MM: [f64; 2] = [4.8, 13.0];

/// A line that keeps this close to straight is flat, mm.
const FLAT_MM: f64 = 0.5;

/// Between a flat line and the second wall that holds it up, mm.
const SIDE_MM: f64 = 1.8;

/// How far a sheet swings to either side of its own line, mm. A flat sheet
/// one bead thick bends away from the head; folded, it stands.
const FOLD_MM: f64 = 1.8;

/// From one crease to the next along slice Y, mm. A sheet runs 29 degrees
/// off straight, which costs a seventh more bead than a flat one and overhangs
/// a quarter of a bead a layer where a belt's gravity carries the folds along.
const CREASE_MM: f64 = 6.5;

/// A body no wider than this prints as one line down its middle, mm.
const LEDGE_MM: f64 = 0.7;

/// The gap between two sheets of a body at `density`, mm.
pub fn sheet_gap(line_width: f64, density: f64) -> f64 {
    (1.8 * line_width / density).clamp(line_width * 2.0, 9.0)
}

/// Where the sheets of a layer stand.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stand<'a> {
    /// The bodies on the layer.
    pub bodies: &'a [Body],
    /// The slice Y the folds are fixed at. It falls with gravity on a belt,
    /// so the creases stand plumb there.
    pub phase: f64,
    /// The body one layer down, and what else it may stand on there. `None`
    /// on the first layer.
    pub under: Option<&'a [Loop]>,
    /// The interface's rows on this layer. The sheets end against them, and
    /// they tie the ends.
    pub rows: &'a [Extrusion],
    /// The slice Y where the layer meets the belt, and whether two sheets
    /// that stand on it are tied together there on this layer.
    pub belt: Option<(f64, bool)>,
}

/// The body of a support over `region`: folded sheets along slice Y, side by
/// side, joined at alternate ends into one line. They never cross, so no bead
/// is laid through another, the head stays on the line, and the body folds
/// like an accordion when it is pulled off.
pub fn plan_sheets(
    region: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    stand: Stand<'_>,
) -> Vec<Extrusion> {
    if region.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let gap = sheet_gap(line_width, density);
    let mut lines = Vec::new();
    // Where the body's edge moved on by more than a bead can step, a tie
    // along it would hang between its two sheets, layer after layer.
    let mut untied = beside_rows(stand.rows, line_width, 1.0);
    if let Some(under) = stand.under {
        let step = line_width * TIE_STEP * 0.5;
        let moved = |from: &[Loop], to: &[Loop]| {
            offset_loops(&offset_loops(&boolean_diff(from, to), -step), step + EDGE_MM)
        };
        untied = boolean_union(&untied, &moved(region, under));
        untied = boolean_union(&untied, &moved(under, region));
    }
    let untied = Outline::owned(untied);
    // A sheet that ran on through a row put two beads in one place, and the
    // lump met the part.
    let beside = beside_rows(stand.rows, line_width, 0.5);
    for comp in components(&local_diff(region, &beside)) {
        let Some((min, max)) = loop_bounds(&comp) else {
            continue;
        };
        if offset_loops(&comp, -LEDGE_MM * 0.5).is_empty() {
            lines.extend(middle(&comp, line_width));
            continue;
        }
        let body = body_of((min, max), stand.bodies);
        let sheets: Vec<Vec<Line>> = if body.across[1] - body.across[0] > TUBE_MM {
            folded(body.across, [min[1], max[1]], gap, stand.phase)
                .into_iter()
                .map(|sheet| {
                    let mut cut = clip_infill(vec![sheet], &comp);
                    cut.retain(|l| polyline_len(l) > STUB_MM);
                    cut
                })
                .collect()
        } else {
            Vec::new()
        };
        if sheets.iter().filter(|s| !s.is_empty()).count() < 2 {
            lines.extend(tube(&comp, (min, max), body, line_width, stand.phase));
            continue;
        }
        let held = Outline::owned(offset_loops(&comp, EDGE_MM));
        // A tie prints on the last layer's, or on the belt.
        let may = |a: [f64; 2], b: [f64; 2]| {
            let belt = stand.belt.filter(|(y, _)| {
                (a[1] - y).abs() < EDGE_MM && (b[1] - y).abs() < EDGE_MM
            });
            let stands = match belt {
                Some((_, tie)) => tie,
                None => !untied.crosses(a, b) && !untied.contains(a),
            };
            stands && held.link_stays(a, b)
        };
        let mut stood = propped(tied(sheets, gap * 1.4, may), gap * 1.4, may);
        // A sheet at its foot is short because the belt cuts it: it folds a
        // few layers on.
        let foot = |y: f64| max[1] > y - FOLD_MM;
        if !stand.belt.is_some_and(|(y, _)| foot(y)) {
            for line in stood.iter_mut().filter(|l| flat(l)) {
                if let Some(side) = second_side(line, &comp, &held) {
                    line.extend(side);
                    line.push(line[0]);
                }
            }
        }
        lines.extend(stood);
    }
    support_lines(lines, strategy, line_width, false)
}

/// `lines`, each flat one tied from its nearer end to the line beside it,
/// wherever `may` allows that.
fn propped(
    mut lines: Vec<Line>,
    reach: f64,
    may: impl Fn([f64; 2], [f64; 2]) -> bool,
) -> Vec<Line> {
    for k in 0..lines.len() {
        if !flat(&lines[k]) {
            continue;
        }
        let ends = [lines[k][0], *lines[k].last().unwrap()];
        let tie = lines
            .iter()
            .enumerate()
            .filter(|&(other, _)| other != k)
            .flat_map(|(_, l)| l.windows(2))
            .flat_map(|w| [0, 1].map(|end| (end, nearest_on(ends[end], w[0], w[1]))))
            .map(|(end, p)| (dist2(ends[end], p), end, p))
            .filter(|&(d, end, p)| d <= reach * reach && may(ends[end], p))
            .min_by(|a, b| a.0.total_cmp(&b.0));
        match tie {
            Some((_, 0, p)) => lines[k].insert(0, p),
            Some((_, _, p)) => lines[k].push(p),
            None => {}
        }
    }
    lines
}

/// Whether `line` runs straight from end to end, or nearly: a wall one bead
/// thick with nothing to keep it from bending over.
fn flat(line: &Line) -> bool {
    let (a, b) = (line[0], line[line.len() - 1]);
    line.iter()
        .all(|&p| dist2(p, nearest_on(p, a, b)) < FLAT_MM * FLAT_MM)
}

/// A second wall beside a flat `line`, from beside its end back to beside its
/// start, on the side of it with more room in `comp`.
fn second_side(line: &Line, comp: &[Loop], held: &Outline) -> Option<Line> {
    let (a, b) = (line[0], line[line.len() - 1]);
    let along = dist2(a, b).sqrt();
    if along < STUB_MM {
        return None;
    }
    let beside = |by: f64| {
        let (x, y) = ((a[1] - b[1]) / along * by, (b[0] - a[0]) / along * by);
        let side: Line = line.iter().map(|p| [p[0] + x, p[1] + y]).collect();
        clip_infill(vec![side], comp)
            .into_iter()
            .filter(|s| held.link_stays(a, s[0]) && held.link_stays(b, s[s.len() - 1]))
            .max_by(|p, q| polyline_len(p).total_cmp(&polyline_len(q)))
    };
    let length = |side: &Option<Line>| side.as_ref().map_or(0.0, |s| polyline_len(s));
    let (left, right) = (beside(SIDE_MM), beside(-SIDE_MM));
    // The same side on every layer, unless it has far less room there.
    let mut side = if length(&left) > 0.7 * length(&right) {
        left?
    } else {
        right?
    };
    side.reverse();
    Some(side)
}

/// The point of `a..b` nearest to `p`.
fn nearest_on(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    let d = [b[0] - a[0], b[1] - a[1]];
    let along = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1];
    let t = (along / (d[0] * d[0] + d[1] * d[1]).max(1e-12)).clamp(0.0, 1.0);
    [a[0] + d[0] * t, a[1] + d[1] * t]
}

/// Sheets joined into lines: each to the next where both begin, that one to
/// the one after where both end, and so on, wherever `may` allows the tie. A
/// tie between the same two sheets is always at the same end, so it stands on
/// the last layer's.
fn tied(sheets: Vec<Vec<Line>>, reach: f64, may: impl Fn([f64; 2], [f64; 2]) -> bool) -> Vec<Line> {
    let mut lines: Vec<Line> = Vec::new();
    let mut of: Vec<std::ops::Range<usize>> = Vec::new();
    for sheet in sheets {
        let start = lines.len();
        lines.extend(sheet);
        of.push(start..lines.len());
    }
    // `mate[k]` is what line `k` is tied to where it begins and where it ends.
    let mut mate: Vec<[Option<usize>; 2]> = vec![[None; 2]; lines.len()];
    let end = |lines: &[Line], k: usize, side: usize| match side {
        0 => lines[k][0],
        _ => *lines[k].last().unwrap(),
    };
    for (s, pair) in of.windows(2).enumerate() {
        let side = s % 2;
        for a in pair[0].clone() {
            let from = end(&lines, a, side);
            let near = pair[1]
                .clone()
                .filter(|&b| mate[b][side].is_none())
                .map(|b| (dist2(from, end(&lines, b, side)), b))
                .filter(|&(d, _)| d <= reach * reach)
                .min_by(|x, y| x.0.total_cmp(&y.0));
            if let Some((_, b)) = near.filter(|&(_, b)| may(from, end(&lines, b, side))) {
                mate[a][side] = Some(b);
                mate[b][side] = Some(a);
            }
        }
    }
    let mut out = Vec::new();
    let mut slots: Vec<Option<Line>> = lines.into_iter().map(Some).collect();
    for first in 0..slots.len() {
        // A line starts at a free end; ties run from sheet to sheet, so none
        // closes on itself.
        let Some(free) = (0..2).find(|&side| mate[first][side].is_none()) else {
            continue;
        };
        let (mut at, mut from) = (first, free);
        let mut line: Line = Vec::new();
        while let Some(mut next) = slots[at].take() {
            if from == 1 {
                next.reverse();
            }
            line.extend(next);
            match mate[at][1 - from] {
                Some(b) => (at, from) = (b, 1 - from),
                None => break,
            }
        }
        if !line.is_empty() {
            out.push(line);
        }
    }
    out
}

/// A wall round `comp` one bead thick, and inside it, in a body with room, a
/// line folded from wall to wall that keeps the long sides from bending.
fn tube(
    comp: &[Loop],
    (min, max): ([f64; 2], [f64; 2]),
    body: Body,
    line_width: f64,
    phase: f64,
) -> Vec<Line> {
    let mut walls = offset_loops(comp, -line_width * 0.5);
    walls.retain(|l| closed_len(l) > 4.0 * line_width);
    if walls.is_empty() {
        return middle(comp, line_width);
    }
    let mut lines: Vec<Line> = walls.into_iter().map(closed).collect();
    let reach = body.across[1] - body.across[0];
    if reach > BRACED_MM[0] || body.along > BRACED_MM[1] {
        let brace = creased([min[0], max[0]], [min[1], max[1]], phase);
        let mut braces = clip_infill(vec![brace], &offset_loops(comp, -line_width));
        braces.retain(|b| polyline_len(b) > line_width);
        lines.extend(braces);
    }
    lines
}

/// The body a piece bounded by `at` belongs to, or one of its own.
fn body_of(at: ([f64; 2], [f64; 2]), bodies: &[Body]) -> Body {
    let shared = |b: &Body| {
        let side = |d: usize| (at.1[d].min(b.at.1[d]) - at.0[d].max(b.at.0[d])).max(0.0);
        side(0) * side(1)
    };
    bodies
        .iter()
        .max_by(|a, b| shared(a).total_cmp(&shared(b)))
        .filter(|b| shared(b) > 0.0)
        .copied()
        .unwrap_or(Body {
            at,
            across: [at.0[0], at.1[0]],
            along: at.1[1] - at.0[1],
        })
}

/// Sheets across `across`, no more than `gap` apart, over `along`.
fn folded(across: [f64; 2], along: [f64; 2], gap: f64, phase: f64) -> Vec<Line> {
    // A crease on the region's very edge would be cut at it.
    let first = across[0] + EDGE_MM + FOLD_MM;
    let inner = (across[1] - EDGE_MM - FOLD_MM - first).max(0.0);
    let gaps = (inner / gap - 0.15).ceil().max(1.0);
    (0..=gaps as usize)
        .map(|k| {
            let x = first + inner / gaps * k as f64;
            creased([x - FOLD_MM, x + FOLD_MM], along, phase)
        })
        .collect()
}

/// A line over `along` that swings between the two ends of `across`.
fn creased(across: [f64; 2], along: [f64; 2], phase: f64) -> Line {
    let from = ((along[0] - phase) / CREASE_MM).floor() as i64 - 1;
    let to = ((along[1] - phase) / CREASE_MM).ceil() as i64 + 1;
    (from..=to)
        .map(|m| {
            let side = across[usize::from(m.rem_euclid(2) == 0)];
            [side, phase + CREASE_MM * m as f64]
        })
        .collect()
}
