//! Lightning for a belt: ribs at fixed places in place of trees.
//!
//! A top face that is not level with the layers moves on by a strip each
//! layer, and the innermost row of its shell lies past the layer before, over
//! the hollow. On a flat bed that row holds on to its neighbour. On a belt
//! gravity runs along the layer too, and under a face that falls toward the
//! belt it pulls the row off that neighbour: the shell comes out as a sponge.
//!
//! So each strip gets ribs across it. They run on lines fixed in the part,
//! so each lies along the one of the layer before, and reach from the shell
//! to just past the row they carry. Going down a rib gets shorter by what its
//! end can hang over, down to nothing at the wall it grew from.

use rayon::prelude::*;
use std::sync::Arc;

use super::{hollow_below, hollows, interior, BranchLines, Lightning};
use crate::adaptive::LayerBand;
use crate::poly::{boolean_intersect, offset_loops, Loop};
use crate::toolpath::Skin;

/// A row this far past the solid of the layer before lies on it well enough,
/// in beads.
const HELD: f64 = 0.45;
/// The same where that solid is downhill, toward the belt: gravity rests the
/// row on its neighbour.
const HELD_DOWNHILL: f64 = 1.05;
/// How far past the strip it carries a rib runs, in beads: so much of it lies
/// on the layer before, and its end is not the part that carries.
const PAST: f64 = 2.0;
/// How far the end of a rib may hang past the rib before it, for each
/// millimetre of layer. Never over a bead.
const LEAN: f64 = 2.25;

/// An open stretch of a scan line on one layer. A rib from its low end runs
/// up to `up` and one from its high end down to `down`; there is none where
/// they are the ends themselves.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Stretch {
    low: f64,
    high: f64,
    up: f64,
    down: f64,
}

/// Pieces of a scan line, low end first.
type Pieces = Vec<[f64; 2]>;

/// What one layer's scan lines cross, by direction and then by line.
struct Scan {
    /// The first line, by its number at the pitch.
    first: i64,
    open: Vec<Pieces>,
    /// The strips of the layer above to carry.
    asked: Vec<Pieces>,
}

/// The ribs of every layer, for the walls, line width and pitch a strategy
/// prints lightning with. `contours` and `skins` are as [`super::grow`] takes
/// them.
pub(crate) fn ribs(
    bands: &[LayerBand],
    contours: &[Vec<Loop>],
    skins: &[Arc<Skin>],
    walls: u32,
    line_width: f64,
    pitch: f64,
) -> Lightning {
    let n = bands.len();
    let inset = walls.max(1) as f64 * line_width;
    let interiors: Vec<Vec<Loop>> = (0..n)
        .into_par_iter()
        .map(|i| interior(&contours[i], &skins[i], inset))
        .collect();
    let open = hollows(&interiors, line_width);
    let layers = [0, 1].map(|along| {
        let scans: Vec<Scan> = (0..n)
            .into_par_iter()
            .map(|i| {
                let over = skins.get(i + 1).map_or(&[][..], |s| s.top.as_slice());
                scan(&open[i], over, along, line_width, pitch)
            })
            .collect();
        let lean = |i: usize| {
            let above = bands.get(i + 1).unwrap_or(&bands[i]);
            (above.height * LEAN).min(line_width)
        };
        // Slice +Y is downhill.
        let rests = if along == 1 { HELD_DOWNHILL } else { HELD };
        reach(&scans, lean, line_width * PAST, line_width * rests)
            .iter()
            .zip(&scans)
            .map(|(lines, scan)| {
                let mut out = Vec::new();
                for (k, line) in (scan.first..).zip(lines) {
                    let at = (k as f64 + 0.5) * pitch;
                    let mut lay = |a: f64, b: f64| {
                        out.push([a, b].map(|v| if along == 0 { [v, at] } else { [at, v] }));
                    };
                    // The ends in the shell run on into it: what fills the
                    // interior is clipped to it there.
                    for s in line {
                        if s.up >= s.down {
                            lay(s.low - line_width, s.high + line_width);
                            continue;
                        }
                        if s.up > s.low {
                            lay(s.low - line_width, s.up);
                        }
                        if s.down < s.high {
                            lay(s.down, s.high + line_width);
                        }
                    }
                }
                out
            })
            .collect::<Vec<_>>()
    });
    let [across, along] = layers;
    let layers = across
        .into_iter()
        .zip(along)
        .map(|(mut segments, more)| {
            segments.extend(more);
            Arc::new(BranchLines {
                segments,
                join: 0.0,
            })
        })
        .collect();
    Lightning {
        walls,
        pitch,
        layers,
        hollow_below: hollow_below(open),
    }
}

/// How far the ribs of every layer reach, from the last layer down: `past`
/// the strips the next layer asks to carry, and under the ribs of that layer.
/// A strip this near the high end `rests` on what is there.
fn reach(
    scans: &[Scan],
    lean: impl Fn(usize) -> f64,
    past: f64,
    rests: f64,
) -> Vec<Vec<Vec<Stretch>>> {
    let mut out: Vec<Vec<Vec<Stretch>>> = Vec::with_capacity(scans.len());
    for (i, scan) in scans.iter().enumerate().rev() {
        let lean = lean(i);
        let above = |line: usize| -> &[Stretch] {
            let (Some(lines), Some(next)) = (out.last(), scans.get(i + 1)) else {
                return &[];
            };
            usize::try_from(scan.first + line as i64 - next.first)
                .ok()
                .and_then(|k| lines.get(k))
                .map_or(&[], Vec::as_slice)
        };
        let lines = (scan.open.iter().zip(&scan.asked).enumerate())
            .map(|(line, (open, asked))| {
                (open.iter())
                    .map(|&piece| stretch(piece, asked, above(line), lean, past, rests))
                    .collect()
            })
            .collect();
        out.push(lines);
    }
    out.reverse();
    out
}

/// The ribs of one open piece of a line, under what the next layer `asked`
/// for there and the ribs it has `above`.
fn stretch(
    [low, high]: [f64; 2],
    asked: &[[f64; 2]],
    above: &[Stretch],
    lean: f64,
    past: f64,
    rests: f64,
) -> Stretch {
    let (mut up, mut down) = (low, high);
    for &[a, b] in asked.iter().filter(|p| p[0] < high - rests && p[1] > low) {
        let (from_low, from_high) = (b.min(high) - low, high - a.max(low));
        let middle = (low + high) * 0.5;
        // Two ribs that meet need half the growing one needs, but the line
        // whole. That pays where the strip fills most of it.
        if high - low < from_low.min(from_high) * std::f64::consts::SQRT_2 {
            (up, down) = (up.max(middle), down.min(middle));
        } else if from_low <= from_high {
            up = up.max(b + past);
        } else {
            down = down.min(a - past);
        }
    }
    for s in above.iter().filter(|s| s.low < high && s.high > low) {
        if s.up > s.low {
            up = up.max(s.up - lean);
        }
        if s.down < s.high {
            down = down.min(s.down + lean);
        }
    }
    if up >= down {
        // They meet, and carry each other's end.
        let middle = ((up + down) * 0.5).clamp(low, high);
        (up, down) = (middle, middle);
    }
    Stretch {
        low,
        high,
        up,
        down,
    }
}

/// What the lines `along` an axis cross of a layer's `hollow`, and of the
/// strips the top skin `over` it lays past the solid.
fn scan(hollow: &[Loop], over: &[Loop], along: usize, line_width: f64, pitch: f64) -> Scan {
    let (first, open) = cross(hollow, along, pitch);
    let mut asked = vec![Pieces::new(); open.len()];
    if !over.is_empty() && !open.is_empty() {
        let strips = boolean_intersect(over, &offset_loops(hollow, -line_width * HELD));
        let (from, found) = cross(&strips, along, pitch);
        for (k, pieces) in (from..).zip(found) {
            let Some(line) = usize::try_from(k - first)
                .ok()
                .and_then(|k| asked.get_mut(k))
            else {
                continue;
            };
            // The lines the other way cross a strip that is longer this way,
            // and hold its rows at closer steps.
            let at = (k as f64 + 0.5) * pitch;
            line.extend(pieces.into_iter().filter(|&[a, b]| {
                let middle = (a + b) * 0.5;
                b - a <= width_at(&strips, 1 - along, middle, at) + 1e-6
            }));
        }
    }
    Scan { first, open, asked }
}

/// Where the lines `along` an axis run inside `loops`: the first line's
/// number, and the pieces of each from there on.
fn cross(loops: &[Loop], along: usize, pitch: f64) -> (i64, Vec<Pieces>) {
    let across = 1 - along;
    let line = |v: f64| (v / pitch - 0.5).ceil() as i64;
    let mut hits: Vec<(i64, f64)> = Vec::new();
    for ring in loops {
        for (k, &a) in ring.iter().enumerate() {
            let b = ring[(k + 1) % ring.len()];
            let (from, to) = (a[across].min(b[across]), a[across].max(b[across]));
            for k in line(from)..line(to) {
                let f = ((k as f64 + 0.5) * pitch - a[across]) / (b[across] - a[across]);
                hits.push((k, a[along] + (b[along] - a[along]) * f));
            }
        }
    }
    hits.sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let (Some(first), Some(last)) = (hits.first(), hits.last()) else {
        return (0, Vec::new());
    };
    let first = first.0;
    let mut lines = vec![Pieces::new(); (last.0 - first + 1) as usize];
    for pair in hits.chunks_exact(2) {
        if pair[1].1 - pair[0].1 > 1e-3 {
            lines[(pair[0].0 - first) as usize].push([pair[0].1, pair[1].1]);
        }
    }
    (first, lines)
}

/// How wide `loops` are along an axis at the point `along`, `across`.
fn width_at(loops: &[Loop], axis: usize, across: f64, along: f64) -> f64 {
    let (mut below, mut above) = (f64::NEG_INFINITY, f64::INFINITY);
    for ring in loops {
        for (k, &a) in ring.iter().enumerate() {
            let b = ring[(k + 1) % ring.len()];
            if (a[1 - axis] <= across) == (b[1 - axis] <= across) {
                continue;
            }
            let f = (across - a[1 - axis]) / (b[1 - axis] - a[1 - axis]);
            let hit = a[axis] + (b[axis] - a[axis]) * f;
            if hit <= along {
                below = below.max(hit);
            } else {
                above = above.min(hit);
            }
        }
    }
    above - below
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINE: f64 = 0.45;
    const PITCH: f64 = 3.75;

    /// The ribs of one open line from 0 to 20 under what is `asked`.
    fn rib(asked: &[[f64; 2]], above: &[Stretch]) -> [f64; 2] {
        let s = stretch([0.0, 20.0], asked, above, 0.45, 0.9, 0.2);
        [s.up, s.down]
    }

    #[test]
    fn a_rib_grows_from_the_nearer_wall_past_the_strip_it_carries() {
        assert_eq!(rib(&[], &[]), [0.0, 20.0]);
        assert_eq!(rib(&[[0.0, 1.0]], &[]), [1.9, 20.0]);
        assert_eq!(rib(&[[19.0, 20.0]], &[]), [0.0, 18.1]);
        assert_eq!(rib(&[[0.0, 1.0], [19.0, 20.0]], &[]), [1.9, 18.1]);
        // This one rests on what is past the high end.
        assert_eq!(rib(&[[19.9, 20.0]], &[]), [0.0, 20.0]);
    }

    #[test]
    fn two_ribs_meet_under_a_strip_that_fills_the_line() {
        assert_eq!(rib(&[[0.5, 19.0]], &[]), [10.0, 10.0]);
        // From either wall a single one would be nearly as long as the line.
        assert_eq!(rib(&[[2.0, 17.0]], &[]), [10.0, 10.0]);
        assert_eq!(rib(&[[2.0, 9.0]], &[]), [9.9, 20.0]);
    }

    #[test]
    fn going_down_a_rib_gets_shorter_by_its_lean_until_it_is_gone() {
        let scan = |asked: Pieces| Scan {
            first: 3,
            open: vec![vec![[0.0, 20.0]]],
            asked: vec![asked],
        };
        let mut scans: Vec<Scan> = (0..7).map(|_| scan(Vec::new())).collect();
        scans.push(scan(vec![[0.0, 1.0]]));
        let ribs = reach(&scans, |_| 0.45, 0.9, 0.2);
        for (down, lines) in ribs.iter().rev().enumerate() {
            let want = f64::max(1.9 - 0.45 * down as f64, 0.0);
            assert!((lines[0][0].up - want).abs() < 1e-9, "{down}: {lines:?}");
            assert_eq!(lines[0][0].down, 20.0);
        }
    }

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Loop {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    }

    #[test]
    fn scan_lines_stay_where_they_are_and_stop_at_a_hole() {
        let mut hole = rect(4.0, 4.0, 8.0, 8.0);
        hole.reverse();
        let ring = [rect(0.0, 0.0, 12.0, 12.0), hole];
        let (first, lines) = cross(&ring, 0, 3.0);
        assert_eq!(first, 0);
        let whole = vec![[0.0, 12.0]];
        let cut = vec![[0.0, 4.0], [8.0, 12.0]];
        assert_eq!(lines, [whole.clone(), cut.clone(), cut, whole]);
        // The same lines, by number, wherever the outline is.
        let (first, lines) = cross(&[rect(0.0, 7.0, 12.0, 12.0)], 0, 3.0);
        assert_eq!((first, lines.len()), (2, 2));
    }

    /// A block 40 mm wide whose lower edge moves toward high Y by `step` a
    /// layer, or the upper toward low Y, and the ribs in it.
    fn ramp(step: f64, low_side: bool) -> (Vec<Vec<Loop>>, Lightning) {
        let n = 30;
        let bands: Vec<LayerBand> = (0..n)
            .map(|index| LayerBand {
                index,
                z: 0.2 * (index + 1) as f64,
                height: 0.2,
            })
            .collect();
        let edge = |i: usize| step * i as f64;
        let part = |i: usize| match low_side {
            true => rect(0.0, edge(i), 40.0, 60.0),
            false => rect(0.0, 0.0, 40.0, 60.0 - edge(i)),
        };
        let contours: Vec<Vec<Loop>> = (0..n).map(|i| vec![part(i)]).collect();
        // Two walls, and the strip the next four layers leave open.
        let skins: Vec<Arc<Skin>> = (0..n)
            .map(|i| {
                let inside = offset_loops(&contours[i], -2.0 * LINE);
                let top = match contours.get(i + 4) {
                    Some(above) => crate::poly::boolean_diff(&inside, above),
                    None => inside,
                };
                Arc::new(Skin {
                    top,
                    ..Skin::default()
                })
            })
            .collect();
        let ribs = ribs(&bands, &contours, &skins, 2, LINE, PITCH);
        (contours, ribs)
    }

    /// Under a face that recedes uphill each layer has a rib every pitch, each
    /// no further past the one below than it can lean. A flat bed's trees ask
    /// for none there, and on a belt those rows hung.
    #[test]
    fn a_face_that_recedes_uphill_has_ribs_that_stand_on_each_other() {
        let (contours, ribs) = ramp(0.6, true);
        let tips = |i: usize| -> Vec<[f64; 2]> {
            let along_y = ribs.layers[i].segments.iter().filter(|s| s[0][0] == s[1][0]);
            along_y.map(|s| [s[0][0], s[0][1].max(s[1][1])]).collect()
        };
        for i in 2..24 {
            let (now, next) = (tips(i), tips(i + 1));
            assert_eq!(now.len(), 10, "{i}: {now:?}");
            let inner = contours[i + 1][0][0][1] + 4.0 * 0.6 + 2.0 * LINE;
            for (tip, above) in now.iter().zip(&next) {
                assert_eq!(tip[0], above[0]);
                assert!(tip[1] > inner, "{i}: {tip:?} stops short of {inner}");
                assert!(above[1] - tip[1] < 0.601, "{i}: {tip:?} under {above:?}");
            }
        }
    }

    /// Where the solid is downhill the row rests on it, and no rib grows until
    /// the strip is wider than that holds.
    #[test]
    fn a_row_with_the_solid_downhill_needs_no_rib() {
        let along_y = |ribs: &Lightning| -> usize {
            let lines = ribs.layers[2..24].iter().flat_map(|l| &l.segments);
            lines.filter(|s| s[0][0] == s[1][0]).count()
        };
        assert_eq!(along_y(&ramp(0.4, false).1), 0);
        assert!(along_y(&ramp(0.4, true).1) >= 200);
        assert!(along_y(&ramp(0.9, false).1) >= 200);
    }
}
