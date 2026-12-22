//! What a support prints under a part: the rows it holds the part on, and
//! the body that carries those rows down to the floor.
//!
//! A layer's plastic is laid once. Rows crossed on one layer put two beads
//! at every crossing: the second ploughs through the first and leaves a lump
//! that closes the gap to the part, which welds to it, while the open squares
//! between hold nothing. So the rows of a layer all run one way, and the body
//! under them is a wall round lines that never cross.

use super::fill_lines::{rot, rotate_loops, scan_through};
use super::infill::clip_infill;
use super::middle::{middles, Narrow};
use super::open_order::chain_ends;
use super::scarf::polyline_len;
use super::seams::dist2;
use super::void_fill::{closed_len, net_area};
use super::{extrusion, Extrusion, PathKind, SkinRows};
use crate::poly::{
    boolean_diff, boolean_intersect, boolean_union, clip_to_rect, components, drop_slivers,
    holds_circle, local_diff, loop_bounds, offset_loops, resolve_nonzero, stroke, union_closed,
    Loop,
};
use crate::strategy::{support_speed, ResolvedStrategy};
use crate::support::clip_half;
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
    /// layer runs across the next, and the first across the body's lines,
    /// which run along slice Y.
    fn across(&self, comp: &[Loop]) -> f64 {
        let first = !lies_on(comp, self.under);
        let shared = |face: &SkinRows| net_area(&boolean_intersect(comp, &face.region));
        let half = net_area(comp) * 0.5;
        let face = self.faces.iter().find(|(_, face)| shared(face) > half);
        match (first, face) {
            (false, Some((at, face))) => face.angle + FRAC_PI_2 * (at % 2 + 1) as f64,
            // The only layer: as far as it can be from the lines' way and
            // from the face's.
            (true, Some((2, face))) => {
                let off_lines = (face.angle - FRAC_PI_2).rem_euclid(PI);
                (if off_lines > FRAC_PI_2 {
                    off_lines - PI
                } else {
                    off_lines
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

/// The furthest a bead steps along from the last layer's and still stands on
/// it, in beads. Where the part steps no further, every second of its layers
/// gets a row. With a row under each, a flat face and its support were one
/// wall against another, and had to be cut apart.
const STANDS: f64 = 0.55;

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
/// (`Contact::across`), so no row spans more than the gap between two lines.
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
        let along = if !holds_circle(&comp, STRIP_MM * 0.5) || steps(&comp, &near) {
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
            rows_across(&comp, &held, line_width, pitch, part, contact)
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
        // The part in the gap over the row, and the layer the row carries.
        let (part, borne) = (&near[k + 1], &near[k + 2]);
        if part.is_empty() {
            continue;
        }
        let mut free = Cow::Borrowed(held);
        if !even(&k) {
            let far = offset_loops(borne, contact.clear - line_width * STANDS);
            free = Cow::Owned(boolean_intersect(&free, &far));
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
/// not fit side by side, or where they leave room for most of a third.
fn rows_inside(comp: &[Loop], pitch: f64, line_width: f64) -> Vec<Line> {
    if !holds_circle(comp, line_width * 0.5) {
        return middle(comp, line_width);
    }
    let mut rows: Vec<Line> = comp.iter().cloned().map(closed).collect();
    let next = offset_loops(comp, -pitch);
    let third = offset_loops(comp, -pitch * ROW_APART);
    let third = boolean_diff(&third, &offset_loops(&next, pitch * ROW_APART));
    for core in components(&drop_slivers(third, 0.05)) {
        rows.extend(middle(&core, line_width));
    }
    for inner in components(&next) {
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
        dot: line_width * 0.5,
    };
    let lines = middles(comp, narrow).unwrap_or_default();
    lines.into_iter().map(|m| m.line).collect()
}

/// Straight rows over a wide patch, edge to edge, and one along the `part`
/// where the patch meets it.
fn rows_across(
    comp: &[Loop],
    held: &[Loop],
    line_width: f64,
    pitch: f64,
    part: &[Loop],
    contact: Contact<'_>,
) -> Vec<Line> {
    let mut rows = Vec::new();
    let mut rest = comp.to_vec();
    if !part.is_empty() {
        // The patch ends about as far off the part as the row lies, so the
        // row may hang out of it by a quarter bead.
        let held = offset_loops(held, line_width * 0.25);
        rows = line_off(part, contact.clear, &held);
        rows.retain(|r| polyline_len(r) > pitch * 2.0);
        if !rows.is_empty() {
            rest = boolean_diff(&rest, &stroke(&rows, pitch - EDGE_MM));
        }
    }
    let angle = contact.across(comp);
    // The outer rows lie on the patch's edges, under the part's wall, and
    // those of the lowest layer on the wall of the body.
    let inset = if lies_on(comp, contact.under) {
        EDGE_MM * 2.0
    } else {
        line_width * 0.5
    };
    for piece in components(&rest) {
        let Some((lo, hi)) = loop_bounds(&rotate_loops(&piece, -angle)) else {
            continue;
        };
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

/// A body no wider than the first and no longer than the second is a wall
/// with nothing inside, mm.
const HOLLOW_MM: [f64; 2] = [4.8, 13.0];

/// A body wider than this gets its wall along the belt on some layers only,
/// mm. A narrower one is held there by nothing else.
const WIDE_MM: f64 = 14.0;

/// From one crease of a line to the next along slice Y, in gaps between two
/// lines. That runs them 30 degrees off straight, which overhangs a quarter
/// of a bead a layer where a belt's gravity carries the folds along.
const CREASE: f64 = 1.73;

/// A body no wider than this prints as one line down its middle, mm.
const LEDGE_MM: f64 = 0.7;

/// The widest gap between two lines inside a body, in line widths. A row of
/// interface bridges it: 5.4 mm for a 0.45 mm bead.
const SPAN_WIDTHS: f64 = 12.0;

/// The gap between two lines inside a body at `density`, mm.
fn line_gap(line_width: f64, density: f64) -> f64 {
    line_width * (1.8 / density).clamp(2.0, SPAN_WIDTHS)
}

/// Where a layer meets the belt.
#[derive(Clone, Copy, Debug)]
pub struct BeltLine {
    /// The slice Y the centreline of a bead on the belt has.
    pub y: f64,
    /// How far that line moved since the last layer, mm.
    pub rise: f64,
    /// How far gravity carries a column along slice Y, a layer down, mm.
    pub fall: f64,
    /// Whether a wide body has a wall along the belt on this layer.
    pub wall: bool,
}

/// What the body of a layer stands among.
#[derive(Clone, Copy, Debug, Default)]
pub struct Stand<'a> {
    /// The interface beside the columns.
    pub interface: &'a [Loop],
    /// Its rows. The body ends against them, and they are its wall there.
    pub rows: &'a [Extrusion],
    /// The slice Y the folds are fixed at. It falls with gravity on a belt,
    /// so the creases stand plumb there.
    pub phase: f64,
    /// The supports one layer down. `None` on the first layer.
    pub under: Option<&'a [Loop]>,
    pub belt: Option<BeltLine>,
}

/// The body of a support over the `columns` of a layer: a wall round it, and
/// lines folded to and fro inside.
///
/// The lines are cut from one pattern that stands still over the whole plate.
/// As a column narrows on the way up a line may end, but none starts over
/// nothing. They run side by side and never cross, and each meets the wall
/// again and again, which keeps a long wall from bending. A row of interface
/// spans the gap between two of them and no more.
pub fn plan_body(
    columns: &[Loop],
    strategy: &ResolvedStrategy,
    line_width: f64,
    density: f64,
    stand: Stand<'_>,
) -> Vec<Extrusion> {
    if columns.is_empty() || density <= 0.01 {
        return Vec::new();
    }
    let gap = line_gap(line_width, density);
    // The body goes on past the belt, where `open` cuts it: a line ends on the
    // belt itself, and a wall is laid along it only where it is asked for.
    let columns = match stand.belt {
        Some(belt) => past_belt(columns, belt, line_width),
        None => columns.to_vec(),
    };
    let on_belt = |mut l: Line| {
        if let Some(belt) = stand.belt {
            for p in &mut l {
                p[1] = p[1].min(belt.y);
            }
        }
        l
    };
    // The wall goes round the columns and the interface as one, and round what
    // lies between them: the hairline the part's gap may leave, and on a belt
    // what a column falls over the layers of that gap.
    let fall = stand.belt.map_or(0.0, |belt| belt.fall);
    let whole = union_closed(&columns, stand.interface, line_width.max(fall * 2.0));
    // Up to the rows themselves: a line that stops short of the last one
    // leaves the next layer's without a bed.
    let mut taken = beside_rows(stand.rows, line_width, 0.5);
    taken.extend(stand.interface.iter().cloned());
    let mut open = local_diff(&whole, &taken);
    if let Some(belt) = stand.belt {
        // A line past the belt line by less than half a bead lies on the belt
        // all the same: `on_belt` sets it there.
        open = clip_half(&open, belt.y + line_width * 0.5 - EDGE_MM);
    }
    let mut walled = local_diff(&open, &unwalled(&whole, line_width, stand));
    let long = |l: &Line| polyline_len(l) > 2.0 * line_width;
    let mut lines = Vec::new();
    // Where the rows leave less of a column than a fold needs, as over the
    // belt at the end of a slope, it is solid. A line no longer than the gap
    // between two folds would lie on neither.
    let lies = |l: &Line| polyline_len(l) > gap;
    for strip in slim_parts(&open, stand.rows, line_width) {
        let solid = match offset_loops(&strip, -line_width * 0.5) {
            hair if hair.is_empty() => middle(&strip, line_width),
            inner => rows_inside(&inner, line_width, line_width),
        };
        lines.extend(solid.iter().flat_map(over_folds).map(on_belt).filter(lies));
    }
    if !lines.is_empty() {
        let taken = stroke(&lines, line_width - EDGE_MM);
        walled = local_diff(&walled, &taken);
        open = local_diff(&open, &taken);
    }
    for comp in components(&whole) {
        let Some((min, max)) = loop_bounds(&comp) else {
            continue;
        };
        let to_belt = match stand.belt {
            Some(belt) => Cow::Owned(clip_half(&comp, belt.y + line_width * 0.5)),
            None => Cow::Borrowed(&comp),
        };
        if !holds_circle(&to_belt, LEDGE_MM * 0.5) {
            let line = clip_infill(middle(&to_belt, line_width), &open);
            lines.extend(line.into_iter().map(on_belt));
            continue;
        }
        let size = [max[0] - min[0], max[1] - min[1]];
        let outline = match stand.belt {
            Some(belt) if !belt.wall && size[0] > WIDE_MM => &comp,
            _ => &*to_belt,
        };
        for wall in offset_loops(outline, -line_width * 0.5) {
            let wall = cut_ring(closed(wall), &walled);
            lines.extend(wall.into_iter().map(on_belt).filter(long));
        }
        if size[0] <= HOLLOW_MM[0] && size[1] <= HOLLOW_MM[1] {
            continue;
        }
        let inside = boolean_intersect(&offset_loops(&comp, -line_width), &open);
        let folds = clip_infill(folds((min, max), gap, stand.phase), &inside);
        lines.extend(folds.into_iter().map(on_belt).filter(long));
    }
    support_lines(lines, strategy, line_width, false)
}

/// The parts of `open` beside `rows` that are too narrow for a fold: those
/// under three beads wide.
fn slim_parts(open: &[Loop], rows: &[Extrusion], line_width: f64) -> Vec<Vec<Loop>> {
    if rows.is_empty() || open.is_empty() {
        return Vec::new();
    }
    let near = beside_rows(rows, line_width, 1.0);
    let reach = line_width * 4.0;
    let round: Vec<Loop> = components(&near)
        .iter()
        .filter_map(|rows| loop_bounds(rows))
        .map(|(a, b)| {
            let ([x0, y0], [x1, y1]) = (a.map(|v| v - reach), b.map(|v| v + reach));
            vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
        })
        .collect();
    let open = boolean_intersect(open, &round);
    let opened = |by: f64| offset_loops(&offset_loops(&open, -by), by + EDGE_MM);
    let slim = local_diff(&opened(line_width * 0.3), &opened(line_width * 1.5));
    let mut strips = components(&slim);
    strips.retain(|strip| !boolean_intersect(strip, &near).is_empty());
    strips
}

/// The stretches of `line` that run across the folds of the layer below more
/// than along them. The others would cross none for the length of a leg.
fn over_folds(line: &Line) -> Vec<Line> {
    let mut runs: Vec<Line> = Vec::new();
    let mut on = false;
    for pair in line.windows(2) {
        let across = (pair[1][0] - pair[0][0]).abs() >= (pair[1][1] - pair[0][1]).abs();
        match runs.last_mut() {
            Some(run) if across && on => run.push(pair[1]),
            _ if across => runs.push(pair.to_vec()),
            _ => {}
        }
        on = across;
    }
    runs
}

/// How near the belt the outline of a body that the belt cut may end, mm.
const CUT_MM: f64 = 0.004;

/// `region` carried on past the belt wherever it stands there: `open` cuts it
/// at the belt, and what was cut there is no outline of the body.
fn past_belt(region: &[Loop], belt: BeltLine, line_width: f64) -> Vec<Loop> {
    let half = line_width * 0.5;
    let edge = belt.y + half;
    let step = belt.fall + belt.rise + CUT_MM;
    let Some((min, max)) = loop_bounds(region).filter(|(_, max)| max[1] > edge - step) else {
        return region.to_vec();
    };
    let bottom = max[1].max(edge);
    let feet = |from: f64, to: f64| -> Vec<Loop> {
        components(&clip_to_rect(region, [min[0], from], [max[0], bottom]))
            .iter()
            .filter_map(|foot| loop_bounds(foot))
            .filter(|(_, b)| b[1] < to)
            .map(|(a, b)| vec![[a[0], from], [b[0], from], [b[0], to], [a[0], to]])
            .collect()
    };
    // A foot that ends just over the belt has its wall on the belt.
    let mut past = feet(edge - step, edge);
    past.extend(feet(edge - CUT_MM, edge + half));
    boolean_union(&clip_half(region, edge + half), &past)
}

/// Where a body goes without its wall: beside a row, and where its outline
/// moved on by more than a bead can step since the last layer. There the wall
/// would hang between two lines, layer after layer. On the belt it never does,
/// nor does one that only follows gravity, however thick the layers.
fn unwalled(whole: &[Loop], line_width: f64, stand: Stand<'_>) -> Vec<Loop> {
    let mut off = beside_rows(stand.rows, line_width, 1.0);
    if let Some(under) = stand.under {
        let fall = stand.belt.map_or(0.0, |belt| belt.fall);
        let step = (line_width * STANDS).max(fall + EDGE_MM);
        // The strip of belt that came under the nozzle since is no step.
        let above = match stand.belt {
            Some(belt) => Cow::Owned(clip_half(whole, belt.y + line_width * 0.5 - belt.rise)),
            None => Cow::Borrowed(whole),
        };
        let mut settled = offset_loops(whole, step);
        if fall > 0.0 {
            // A wall that steps in on the belt's side settles by its fall.
            let down = |l: &Loop| l.iter().map(|p| [p[0], p[1] + fall]).collect();
            let fallen: Vec<Loop> = settled.iter().map(down).collect();
            settled.extend(fallen);
        }
        for (from, reach) in [(&*above, offset_loops(under, step)), (under, settled)] {
            let moved = boolean_diff(from, &reach);
            off.extend(offset_loops(&moved, step + line_width * 0.5 + EDGE_MM));
        }
        off = resolve_nonzero(off);
    }
    match stand.belt {
        Some(belt) => clip_half(&off, belt.y - EDGE_MM),
        None => off,
    }
}

/// What `held` leaves of a closed line, joined again where the line began.
fn cut_ring(ring: Line, held: &[Loop]) -> Vec<Line> {
    let seam = ring[0];
    let mut pieces = clip_infill(vec![ring], held);
    if pieces.len() > 1 && dist2(pieces[0][0], seam) < 1e-9 {
        if let Some(mut last) = pieces.pop_if(|l| dist2(l[l.len() - 1], seam) < 1e-9) {
            last.extend(pieces[0].iter().skip(1));
            pieces[0] = last;
        }
    }
    pieces
}

/// The pattern of a body's lines over the box from `min` to `max`: each swings
/// across one gap, all to the same side at once.
fn folds((min, max): ([f64; 2], [f64; 2]), gap: f64, phase: f64) -> Vec<Line> {
    let pitch = gap * CREASE;
    let creases = |x: f64| -> Line {
        let first = ((min[1] - phase) / pitch).floor() as i64;
        let last = ((max[1] - phase) / pitch).ceil() as i64;
        (first..=last)
            .map(|m| {
                let side = if m.rem_euclid(2) == 0 { gap } else { 0.0 };
                [x + side, phase + pitch * m as f64]
            })
            .collect()
    };
    let first = (min[0] / gap).floor() as i64 - 1;
    let last = (max[0] / gap).ceil() as i64;
    (first..=last).map(|k| creases(gap * k as f64)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::poly::{distance_to_outline, in_solid};
    use crate::strategy::{pure, StrategyId};

    const BEAD: f64 = 0.45;
    const CLEAR: f64 = 0.375;

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Loop {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    }

    fn segments(paths: &[Extrusion]) -> Vec<[[f64; 2]; 2]> {
        let pairs = paths.iter().flat_map(|p| p.points.windows(2));
        pairs.map(|w| [w[0], w[1]]).collect()
    }

    /// The slice Y of every line along X, low to high.
    fn lines_along_x(paths: &[Extrusion], least: f64) -> Vec<f64> {
        let mut at: Vec<f64> = segments(paths)
            .iter()
            .filter(|[a, b]| (b[0] - a[0]).abs() > least && (b[1] - a[1]).abs() < 0.02)
            .map(|[a, _]| a[1])
            .collect();
        at.sort_by(f64::total_cmp);
        at
    }

    /// What `lines` leave of `region` beyond `reach` of their centrelines, mm².
    fn bare(region: &[Loop], lines: &[Extrusion], reach: f64) -> f64 {
        let covered = beside_rows(lines, 1.0, reach);
        net_area(&boolean_diff(region, &covered))
    }

    /// The outline of a part over layer `n` whose lower edge moves out by
    /// `step` a layer, toward low Y.
    fn edge(step: f64, n: usize) -> f64 {
        20.0 - step * n as f64
    }

    /// Where the rows of `layer` lie under such a part.
    fn rows_on_slope(step: f64, layer: usize) -> Vec<f64> {
        let over: Vec<Cow<'_, [Loop]>> = (0..5)
            .map(|k| Cow::Owned(vec![rect(0.0, edge(step, layer + k), 40.0, 60.0)]))
            .collect();
        let near = |k: usize| edge(step, layer + k) - CLEAR;
        let strip = [rect(0.0, near(3) - 0.2, 40.0, near(1) + 0.2)];
        let contact = Contact {
            over: &over,
            layer,
            clear: CLEAR,
            ..Contact::default()
        };
        let speed = pure(StrategyId::Speed);
        lines_along_x(
            &plan_interface(&strip, &[], &speed, BEAD, 0.5, contact),
            30.0,
        )
    }

    /// Each row but the newest lies on one of the layer below, and the one
    /// that carries the next layer is as far off the part as it should be.
    #[test]
    fn rows_under_a_slope_stand_on_the_last_layers_rows() {
        for step in [0.4, 0.6, 1.0] {
            for layer in 6..9 {
                let (low, high) = (rows_on_slope(step, layer), rows_on_slope(step, layer + 1));
                // Two rows a step apart may have more between them.
                assert_eq!(high.len(), if step < 0.9 { 3 } else { 5 }, "{step} {high:?}");
                for y in high.iter().filter(|&&y| y > low[0] - 0.02) {
                    let off = low.iter().map(|l| (l - y).abs()).fold(9.0, f64::min);
                    assert!(off < 0.02, "{step}: {y} over {low:?}");
                }
                let own = edge(step, layer + 2) - CLEAR;
                let last = high[high.len() - 1];
                assert!((last - own).abs() < 0.02, "{step}: {high:?}, not {own}");
            }
        }
    }

    /// A face that steps out by less than half a bead a layer stands on the
    /// layer below it: every second layer gets a row, so support and part are
    /// not one wall against another. One that steps further gets a row under
    /// every layer.
    #[test]
    fn a_flat_face_gets_every_second_row_and_a_steep_step_every_one() {
        let carried = |step: f64| {
            (6..12)
                .filter(|&layer| {
                    let own = edge(step, layer + 1) - CLEAR;
                    rows_on_slope(step, layer)
                        .iter()
                        .any(|y| (y - own).abs() < 0.02)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(carried(0.1), [6, 8, 10]);
        assert_eq!(carried(0.2), [6, 8, 10]);
        assert_eq!(carried(0.3), [6, 7, 8, 9, 10, 11]);
        assert_eq!(carried(0.8), [6, 7, 8, 9, 10, 11]);
    }

    /// Under a face that comes whole in one layer the last rows cross those
    /// of its skin, and each layer of rows crosses the one below.
    #[test]
    fn rows_under_a_face_born_whole_cross_its_skin_and_each_other() {
        let patch = vec![rect(0.0, 0.0, 30.0, 20.0)];
        let skin = SkinRows {
            region: patch.clone(),
            angle: 0.6,
            pitch: 1.0,
        };
        for at in [2usize, 3, 4] {
            let over: Vec<Cow<'_, [Loop]>> = (0..5)
                .map(|k| Cow::Owned(if k < at { Vec::new() } else { patch.clone() }))
                .collect();
            let contact = Contact {
                over: &over,
                layer: 7,
                clear: CLEAR,
                faces: &[(at, &skin)],
                under: &patch,
            };
            let rows = plan_interface(&patch, &[], &pure(StrategyId::Speed), BEAD, 0.5, contact);
            let across = 0.6 + if at % 2 == 0 { FRAC_PI_2 } else { 0.0 };
            let long: Vec<_> = segments(&rows)
                .into_iter()
                .filter(|[a, b]| dist2(*a, *b) > 9.0)
                .collect();
            assert!(long.len() > 15, "{at}: {}", long.len());
            for [a, b] in long {
                let off = ((b[1] - a[1]).atan2(b[0] - a[0]) - across).sin();
                assert!(off.abs() < 1e-3, "{at}: {a:?} {b:?}");
            }
        }
    }

    /// Straight rows reach the part's side, or a row along it does, however
    /// far off the part the patch ends. The row used to come and go with
    /// 0.03 mm, and the others stayed clear of where it was not.
    #[test]
    fn rows_cover_a_patch_up_to_the_part_beside_it() {
        for off in [-0.2, -0.1, -0.03, -0.026, 0.0, 0.1, 0.3] {
            let top = 12.0 - CLEAR + off;
            let patch = [rect(0.0, 0.0, 30.0, top)];
            let part = vec![rect(0.0, 12.0, 30.0, 20.0)];
            let whole = vec![rect(0.0, 0.0, 30.0, 20.0)];
            let over = [&part, &part, &part, &whole, &whole].map(|p| Cow::Borrowed(&p[..]));
            let contact = Contact {
                over: &over,
                layer: 4,
                clear: CLEAR,
                faces: &[],
                under: &patch,
            };
            let rows = plan_interface(&patch, &[], &pure(StrategyId::Speed), BEAD, 0.5, contact);
            let left = bare(&patch, &rows, row_pitch(BEAD, 0.5) * 0.5 + 0.05);
            assert!(left < 0.5, "{off}: {left:.2} mm² without a row");
            let near = segments(&rows)
                .iter()
                .flatten()
                .map(|p| 12.0 - p[1])
                .fold(9.0, f64::min);
            assert!(near > CLEAR - 0.02, "{off}: a row {near:.3} off the part");
        }
    }

    fn body(columns: &[Loop], stand: Stand<'_>) -> Vec<Extrusion> {
        plan_body(columns, &pure(StrategyId::Speed), BEAD, 0.1, stand)
    }

    fn cross([a, b]: [[f64; 2]; 2], [c, d]: [[f64; 2]; 2]) -> bool {
        let side = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| {
            (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
        };
        side(a, b, c) * side(a, b, d) < -1e-9 && side(c, d, a) * side(c, d, b) < -1e-9
    }

    /// Two lines that cross on one layer leave a lump the nozzle hits, and a
    /// gap wider than a row can bridge lets it sag.
    #[test]
    fn the_lines_of_a_body_never_cross_nor_part_by_more_than_a_gap() {
        let column = [rect(0.0, 0.0, 41.0, 33.0), {
            let mut hole = rect(12.0, 9.0, 20.0, 17.0);
            hole.reverse();
            hole
        }];
        let lines = body(&column, Stand::default());
        for (i, a) in lines.iter().enumerate() {
            for b in &lines[i + 1..] {
                for s in segments(std::slice::from_ref(a)) {
                    for t in segments(std::slice::from_ref(b)) {
                        assert!(!cross(s, t), "{s:?} crosses {t:?}");
                    }
                }
            }
        }
        // The last fold may end beside the wall, half a bead short of it.
        let gap = line_gap(BEAD, 0.1) + BEAD * 0.5;
        let inside = offset_loops(&column, -BEAD);
        for k in 1..60 {
            let y = 33.0 * k as f64 / 60.0;
            let mut at: Vec<f64> = segments(&lines)
                .iter()
                .filter(|[a, b]| (a[1] - y) * (b[1] - y) < 0.0)
                .map(|[a, b]| a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]))
                .collect();
            at.sort_by(f64::total_cmp);
            assert!(at[0] < 0.3 && at[at.len() - 1] > 40.7, "{y}: {at:?}");
            for pair in at.windows(2) {
                let mid = [(pair[0] + pair[1]) * 0.5, y];
                let open = in_solid(&inside, mid[0], mid[1]);
                assert!(!open || pair[1] - pair[0] < gap + 0.01, "{y}: {pair:?}");
            }
        }
    }

    /// One contact row across a column 40 mm wide, at `y`.
    fn row_at(y: f64) -> Vec<Extrusion> {
        let speed = pure(StrategyId::Speed);
        support_lines(vec![vec![[0.0, y], [40.0, y]]], &speed, BEAD, true)
    }

    fn on_belt(y: f64, wall: bool) -> Option<BeltLine> {
        Some(BeltLine {
            y,
            rise: 0.2,
            fall: 0.2,
            wall,
        })
    }

    /// The next layer's row lies just past this layer's last, so the lines
    /// under it run right up to that one. They used to stop at the edge of
    /// the interface, a hairline and half a bead short of it.
    #[test]
    fn a_body_reaches_the_rows_it_ends_against() {
        let interface = [rect(0.0, 19.6, 40.0, 20.4)];
        let column = [rect(0.0, 20.8, 40.0, 40.0)];
        let rows = row_at(20.0);
        let stand = Stand {
            interface: &interface,
            rows: &rows,
            ..Stand::default()
        };
        let lines = body(&column, stand);
        let ends = lines
            .iter()
            .flat_map(|l| [l.points[0], l.points[l.points.len() - 1]]);
        let near = ends.filter(|p| p[0] > 1.0 && p[0] < 39.0 && p[1] < 21.0);
        let near: Vec<[f64; 2]> = near.collect();
        assert!(near.len() >= 6, "{near:?}");
        for p in near {
            assert!((p[1] - 20.4).abs() < 0.05, "{p:?} is not at the interface");
        }
    }

    /// Where a slope comes down to the belt, less and less of the column is
    /// left between its last row and the belt. Folds that short were dropped
    /// and the next row hung over the gap. It is solid now.
    #[test]
    fn the_wedge_between_the_last_row_and_the_belt_is_solid() {
        for left in [0.4, 0.6, 0.8, 0.9, 1.0, 1.2] {
            let rows = row_at(20.0);
            let interface = [rect(0.0, 19.6, 40.0, 20.2)];
            let column = [rect(0.0, 20.2, 40.0, 30.0)];
            // `left` from the row's edge to that of a bead on the belt.
            let belt_y = 20.0 + left;
            let stand = Stand {
                interface: &interface,
                rows: &rows,
                belt: on_belt(belt_y, false),
                ..Stand::default()
            };
            let lines = body(&column, stand);
            let wedge = [rect(1.0, 20.3, 39.0, belt_y)];
            let open = bare(&wedge, &lines, BEAD * 0.8);
            assert!(open < 0.1, "{left}: {open:.2} mm² open");
            let past = segments(&lines).into_iter().flatten();
            assert!(past.clone().all(|p| p[1] <= belt_y + 1e-9), "{left}");
        }
    }

    /// The strips a slope leaves along slice Y are left open: the folds below
    /// run that way too, and a line there would cross none of them.
    #[test]
    fn a_strip_along_the_folds_is_left_open() {
        let line = vec![[0.0, 0.0], [6.0, 0.5], [7.0, 6.0], [7.2, 12.0], [15.0, 14.0]];
        let runs = over_folds(&line);
        assert_eq!(runs, [line[..2].to_vec(), line[3..].to_vec()]);
    }

    /// A wide body has a wall along the belt on some layers only, and none of
    /// its beads goes past the belt.
    #[test]
    fn a_wide_body_walls_the_belt_only_when_told() {
        let column = [rect(0.0, 0.0, 40.0, 50.0)];
        for wall in [false, true] {
            let lines = body(
                &column,
                Stand {
                    belt: on_belt(30.0, wall),
                    ..Stand::default()
                },
            );
            let along: f64 = segments(&lines)
                .iter()
                .filter(|[a, b]| a[1] > 29.9 && b[1] > 29.9)
                .map(|[a, b]| (b[0] - a[0]).abs())
                .sum();
            assert_eq!(along > 38.0, wall, "{along:.1} mm along the belt");
            assert!(wall || along < 2.0, "{along:.1} mm along the belt");
            let ends = segments(&lines).into_iter().flatten();
            assert!(ends.clone().all(|p| p[1] <= 30.0 + 1e-9));
        }
    }

    /// Where a body's outline has moved in by more than a bead can step since
    /// the last layer, a wall would hang between two lines. It is left out
    /// there and nowhere else.
    #[test]
    fn a_wall_is_left_out_where_the_last_layer_does_not_carry_it() {
        let column = [rect(0.0, 0.0, 30.0, 30.0)];
        for (moved, walled) in [(0.0, true), (0.2, true), (0.5, false)] {
            // The layer below ended `moved` short of this one on the right.
            let under = [rect(0.0, 0.0, 30.0 - moved, 30.0)];
            let lines = body(
                &column,
                Stand {
                    under: Some(&under),
                    ..Stand::default()
                },
            );
            let side = |x: f64| -> f64 {
                segments(&lines)
                    .iter()
                    .filter(|[a, b]| (a[0] - x).abs() < 0.02 && (b[0] - x).abs() < 0.02)
                    .map(|[a, b]| (b[1] - a[1]).abs())
                    .sum()
            };
            assert!(side(0.225) > 29.0, "{moved}: {:.1}", side(0.225));
            assert_eq!(side(29.775) > 29.0, walled, "{moved}: {:.1}", side(29.775));
            assert!(walled || side(29.775) < 1.0, "{moved}: {:.1}", side(29.775));
        }
    }

    /// On a belt a plumb column moves up the layer by its fall, the more the
    /// thicker the layers, and starts two of them past its interface. From
    /// 0.25 mm on it lost its wall there, and its lines stopped short of the
    /// rows, the next of which hung over the gap.
    #[test]
    fn a_plumb_body_keeps_its_wall_and_reaches_its_rows_at_any_layer_height() {
        for fall in [0.1, 0.2, 0.28, 0.32] {
            let belt = Some(BeltLine {
                y: 60.0,
                rise: fall,
                fall,
                wall: false,
            });
            let column = [rect(0.0, 20.0, 40.0, 45.0)];
            let under = [rect(0.0, 20.0 + fall, 40.0, 45.0 + fall)];
            let stand = Stand {
                under: Some(&under),
                belt,
                ..Stand::default()
            };
            let walls: f64 = segments(&body(&column, stand))
                .iter()
                .filter(|[a, b]| a[1].max(b[1]) < 20.25)
                .map(|[a, b]| (b[0] - a[0]).abs())
                .sum();
            assert!(walls > 38.0, "{fall}: {walls:.1} mm of wall");

            let rows = row_at(20.0);
            let interface = [rect(0.0, 19.6, 40.0, 20.2)];
            let column = [rect(0.0, 20.2 + 2.0 * fall, 40.0, 45.0)];
            let stand = Stand {
                interface: &interface,
                rows: &rows,
                belt,
                ..Stand::default()
            };
            let ends = segments(&body(&column, stand)).into_iter().flatten();
            let near = ends
                .filter(|p| p[0] > 1.0 && p[0] < 39.0 && p[1] < 20.3)
                .count();
            assert!(near >= 6, "{fall}: {near} lines reach the row");
        }
    }

    /// A column narrower than two beads prints as one line down its middle.
    #[test]
    fn a_column_thinner_than_a_wall_is_one_line() {
        let ledge = [rect(0.0, 0.0, 20.0, 0.6)];
        let lines = body(&ledge, Stand::default());
        assert_eq!(lines.len(), 1, "{lines:?}");
        let off = |p: &[f64; 2]| (distance_to_outline(&ledge, *p) - 0.3).abs();
        let inside = lines[0].points.iter().filter(|p| p[0] > 0.5 && p[0] < 19.5);
        assert!(inside.clone().all(|p| off(p) < 0.02), "{lines:?}");
    }
}
