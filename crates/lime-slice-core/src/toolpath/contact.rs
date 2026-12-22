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
    boolean_diff, boolean_intersect, boolean_union, clip_to_rect, drop_slivers, local_diff,
    loop_bounds, offset_loops, stroke, Loop,
};
use crate::strategy::{support_speed, ResolvedStrategy};
use crate::support::{clip_half, components};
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

/// Where the part steps no more than this many beads from layer to layer,
/// each of its beads still lies on the last, and every second one gets a
/// row. With a row under each, a flat face and its support were one wall
/// against another, and had to be cut apart.
const SELF_HELD: f64 = 0.7;

/// The furthest a wall of support steps along from the last layer's and still
/// stands on it, in beads.
const WALL_STEP: f64 = 0.55;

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
    /// All there is to stand on one layer down. `None` on the first layer.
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
    let mut open = local_diff(&columns, &beside_rows(stand.rows, line_width, 0.5));
    if let Some(belt) = stand.belt {
        // A line past the belt line by less than half a bead lies on the belt
        // all the same: `on_belt` sets it there.
        open = clip_half(&open, belt.y + line_width * 0.5 - EDGE_MM);
    }
    let on_belt = |mut l: Line| {
        if let Some(belt) = stand.belt {
            for p in &mut l {
                p[1] = p[1].min(belt.y);
            }
        }
        l
    };
    // The wall goes round the columns and the interface as one, and round the
    // hairline the part's gap may leave between them.
    let seam = line_width * 0.5;
    let whole = match stand.interface {
        [] => columns,
        interface => offset_loops(
            &offset_loops(&boolean_union(&columns, interface), seam),
            -seam,
        ),
    };
    let walled = local_diff(&open, &unwalled(&whole, line_width, stand));
    let mut lines = Vec::new();
    for comp in components(&whole) {
        let Some((min, max)) = loop_bounds(&comp) else {
            continue;
        };
        let to_belt = match stand.belt {
            Some(belt) => Cow::Owned(clip_half(&comp, belt.y + line_width * 0.5)),
            None => Cow::Borrowed(&comp),
        };
        if offset_loops(&to_belt, -LEDGE_MM * 0.5).is_empty() {
            let line = clip_infill(middle(&to_belt, line_width), &open);
            lines.extend(line.into_iter().map(on_belt));
            continue;
        }
        let size = [max[0] - min[0], max[1] - min[1]];
        let outline = match stand.belt {
            Some(belt) if !belt.wall && size[0] > WIDE_MM => &comp,
            _ => &*to_belt,
        };
        let long = |l: &Line| polyline_len(l) > 2.0 * line_width;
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

/// How near the belt the outline of a body that the belt cut may end, mm.
const CUT_MM: f64 = 0.004;

/// `region` carried on past the belt wherever it stands there.
///
/// Where its foot is a plumb face that leaves the belt before the next layer,
/// it goes no further than its wall on the belt: the face's next wall is laid
/// on that one, and so no more than a step and its fall further in.
fn past_belt(region: &[Loop], belt: BeltLine, line_width: f64) -> Vec<Loop> {
    let half = line_width * 0.5;
    let edge = belt.y + half;
    let step = belt.fall + belt.rise + CUT_MM;
    let above = edge - 2.0 * step;
    let Some((min, max)) = loop_bounds(region).filter(|(_, max)| max[1] > above) else {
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
    let mut past = feet(above, edge - step - belt.fall);
    past.extend(feet(edge - step, edge));
    past.extend(feet(edge - CUT_MM, edge + half));
    boolean_union(&clip_half(region, edge + half), &past)
}

/// Where a body goes without its wall: beside a row, and where its outline
/// moved on by more than a bead can step since the last layer. There the wall
/// would hang between two lines, layer after layer. On the belt it never does.
fn unwalled(whole: &[Loop], line_width: f64, stand: Stand<'_>) -> Vec<Loop> {
    let mut off = beside_rows(stand.rows, line_width, 1.0);
    if let Some(under) = stand.under {
        let step = line_width * WALL_STEP * 0.5;
        // A wall that steps in on the belt's side settles by its fall.
        let settled = match stand.belt {
            Some(belt) => {
                let mut fallen = whole.to_vec();
                for p in fallen.iter_mut().flatten() {
                    p[1] += belt.fall;
                }
                Cow::Owned(boolean_union(whole, &fallen))
            }
            None => Cow::Borrowed(whole),
        };
        for (from, to) in [(whole, under), (under, &*settled)] {
            let moved = offset_loops(&boolean_diff(from, to), -step);
            let near = offset_loops(&moved, step + line_width * 0.5 + EDGE_MM);
            off = boolean_union(&off, &near);
        }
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
