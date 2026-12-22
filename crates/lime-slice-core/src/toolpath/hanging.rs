//! The order an island prints in where part of it hangs past the layer below.
//!
//! A bead that hangs has nothing under it but a gap, over support or over
//! air. Printed before the bead beside it, as an outer wall is, it has nothing
//! to hold on to at all: on a face 15 to 30 degrees off the layers the whole
//! outer wall was laid loose. So the beads the layer below holds print first,
//! in their usual order, and then the hanging ones, from the held side out.
//! Each then welds to the side of one already there.

use super::bridges::point_seg_dist;
use super::infill_order::{runs_of, Run};
use super::nearest::dist_mm;
use super::tour::islands;
use super::{Extrusion, PathKind};

/// Less hanging bead than this on an island leaves its order alone, mm.
const HANGING_MM: f64 = 1.0;

/// A stretch of wall shorter than this prints with the stretch it runs on
/// from, whichever of the two hangs: a stop and a start cost it more, mm.
const SHORT_WALL_MM: f64 = 1.5;

/// An island's paths as runs in print order, with the hanging ones last. An
/// island nothing holds, born whole on its supports, keeps the usual order.
pub(super) fn hanging_last(block: Vec<Extrusion>) -> Vec<Run> {
    let hanging: f64 = block.iter().filter(|p| p.hang_mm > 0.0).map(length).sum();
    if hanging < HANGING_MM {
        return runs_of(block);
    }
    let last = loose(&block);
    if last.iter().all(|&l| l) || !last.contains(&true) {
        return runs_of(block);
    }
    let mut marks = last.into_iter();
    let (hung, held): (Vec<Extrusion>, Vec<Extrusion>) =
        block.into_iter().partition(|_| marks.next() == Some(true));
    let mut runs = runs_of(held);
    let hung = take_in(hung);
    let order: Vec<usize> = islands(&hung)
        .into_iter()
        .flat_map(|group| outward(&hung, group))
        .collect();
    let mut slots: Vec<Option<Extrusion>> = hung.into_iter().map(Some).collect();
    for k in order {
        runs.extend(slots[k].take().into_iter().flat_map(|p| runs_of(vec![p])));
    }
    runs
}

/// Makes a held stretch that waits with the hanging ones, too short to print
/// alone, part of the one it runs on from.
fn take_in(hung: Vec<Extrusion>) -> Vec<Extrusion> {
    let mut out: Vec<Extrusion> = Vec::with_capacity(hung.len());
    for mut path in hung {
        match out.last_mut() {
            Some(last) if path.hang_mm == 0.0 && runs_on(last, &path) => {
                last.points.extend_from_slice(&path.points[1..]);
            }
            Some(last) if last.hang_mm == 0.0 && runs_on(last, &path) => {
                path.points.splice(..1, last.points.drain(..));
                *last = path;
            }
            _ => out.push(path),
        }
    }
    out
}

/// True where `next` starts at the end of `path`, cut from the same stroke. A
/// stretch that bridges is a kind of its own, but runs on from the rest.
fn runs_on(path: &Extrusion, next: &Extrusion) -> bool {
    (path.kind == next.kind || [path.kind, next.kind].contains(&PathKind::Bridge))
        && path
            .points
            .last()
            .zip(next.points.first())
            .is_some_and(|(p, q)| dist_mm(*p, *q) < 1e-6)
}

/// `group` of `paths` from the held side out. Each waits for the one it lies
/// nearest to on that side; of those that may print, the nearest is next. So
/// a face held on two sides prints from one of them to the middle, then from
/// the other, and not row by row from side to side.
fn outward(paths: &[Extrusion], mut group: Vec<usize>) -> Vec<usize> {
    let hang = |k: usize| paths[k].hang_mm;
    group.sort_by(|&a, &b| hang(a).total_cmp(&hang(b)).then(a.cmp(&b)));
    let middles: Vec<[f64; 2]> = group.iter().map(|&k| middle(&paths[k].points)).collect();
    let mut after: Vec<Vec<usize>> = vec![Vec::new(); group.len()];
    let mut open = Vec::new();
    for (i, &k) in group.iter().enumerate() {
        // Nearer than the held edge itself, which is as far off as it hangs.
        let mut nearest = (hang(k), None);
        for (j, &other) in group[..i].iter().enumerate() {
            let off = distance(middles[i], &paths[other].points, nearest.0);
            if off < nearest.0 {
                nearest = (off, Some(j));
            }
        }
        match nearest.1 {
            Some(j) => after[j].push(i),
            None => open.push(i),
        }
    }
    let mut out = Vec::with_capacity(group.len());
    let mut at = None;
    while !open.is_empty() {
        let off = |i: usize| at.map_or(0.0, |p| dist_mm(p, middles[i]));
        let next = (0..open.len())
            .min_by(|&a, &b| off(open[a]).total_cmp(&off(open[b])).then(a.cmp(&b)))
            .unwrap_or(0);
        let i = open.remove(next);
        open.extend(&after[i]);
        at = Some(middles[i]);
        out.push(group[i]);
    }
    out
}

/// The middle of the longest stretch of `points`, where `hang_mm` is read.
pub(super) fn middle(points: &[[f64; 2]]) -> [f64; 2] {
    points
        .windows(2)
        .max_by(|a, b| dist_mm(a[0], a[1]).total_cmp(&dist_mm(b[0], b[1])))
        .map_or(points[0], |w| {
            [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5]
        })
}

/// How far `p` lies off `line`, or `most` once that is no nearer.
fn distance(p: [f64; 2], line: &[[f64; 2]], most: f64) -> f64 {
    let past = (0..2).any(|k| {
        let lo = line.iter().map(|q| q[k]).fold(f64::MAX, f64::min);
        let hi = line.iter().map(|q| q[k]).fold(f64::MIN, f64::max);
        p[k] < lo - most || p[k] > hi + most
    });
    if past {
        return most;
    }
    line.windows(2)
        .map(|w| point_seg_dist(p, w[0], w[1]))
        .fold(most, f64::min)
}

/// Which of `block`'s paths wait for the held ones. A hanging stretch of wall
/// does. A hanging stretch of fill does unless it runs on from held fill at
/// both its ends: a row that crosses the edge and comes back is held by both.
fn loose(block: &[Extrusion]) -> Vec<bool> {
    let n = block.len();
    let mut loose: Vec<bool> = block.iter().map(|p| p.hang_mm > 0.0).collect();
    let mut at = 0;
    while at < n {
        let mut end = at + 1;
        while end < n && runs_on(&block[end - 1], &block[end]) {
            end += 1;
        }
        if block[at..end].iter().any(|p| p.kind.is_wall()) {
            merge_short(&block[at..end], &mut loose[at..end]);
        } else {
            let hung: Vec<bool> = loose[at..end].to_vec();
            for k in 1..hung.len().saturating_sub(1) {
                loose[at + k] = hung[k] && (hung[k - 1] || hung[k + 1]);
            }
        }
        at = end;
    }
    loose
}

/// Gives each stretch of one wall under `SHORT_WALL_MM` the mark of the
/// longer stretch beside it.
fn merge_short(chain: &[Extrusion], loose: &mut [bool]) {
    let mut spans: Vec<(std::ops::Range<usize>, f64)> = Vec::new();
    for (k, path) in chain.iter().enumerate() {
        match spans.last_mut() {
            Some((span, len)) if loose[span.start] == loose[k] => {
                span.end = k + 1;
                *len += length(path);
            }
            _ => spans.push((k..k + 1, length(path))),
        }
    }
    let marks: Vec<bool> = spans.iter().map(|(span, _)| loose[span.start]).collect();
    for (k, (span, len)) in spans.iter().enumerate() {
        if *len >= SHORT_WALL_MM {
            continue;
        }
        let beside = [k.checked_sub(1), (k + 1 < spans.len()).then_some(k + 1)]
            .into_iter()
            .flatten()
            .filter(|&j| spans[j].1 >= SHORT_WALL_MM)
            .max_by(|&a, &b| spans[a].1.total_cmp(&spans[b].1));
        if let Some(j) = beside {
            loose[span.clone()].fill(marks[j]);
        }
    }
}

fn length(path: &Extrusion) -> f64 {
    path.points.windows(2).map(|w| dist_mm(w[0], w[1])).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strategy::{pure, StrategyId};
    use crate::toolpath::extrusion;

    /// A bead along `points` that hangs `hang` past the layer below.
    fn bead(kind: PathKind, points: &[[f64; 2]], hang: f64) -> Extrusion {
        let mut path = extrusion(kind, &pure(StrategyId::Speed), points.to_vec(), 0.45);
        path.hang_mm = hang;
        path
    }

    /// A row along X from 0 to 10 at `y`.
    fn row(kind: PathKind, y: f64, hang: f64) -> Extrusion {
        bead(kind, &[[0.0, y], [10.0, y]], hang)
    }

    /// Where each path starts and what it is, in print order.
    fn printed(block: Vec<Extrusion>) -> Vec<(PathKind, f64)> {
        hanging_last(block)
            .iter()
            .flat_map(|run| &run.paths)
            .map(|p| (p.kind, p.points[0][1]))
            .collect()
    }

    /// The outer wall is planned first and hangs the farthest: it prints last,
    /// against the rows that lie between it and the held side.
    #[test]
    fn hanging_beads_print_after_the_held_ones_from_the_held_side_out() {
        use PathKind::{Inner, Outer, Solid};
        let block = vec![
            row(Outer, 3.0, 1.8),
            row(Inner, 2.55, 1.35),
            row(Solid, 2.1, 0.9),
            row(Solid, 0.75, 0.0),
            row(Solid, 1.2, 0.0),
            row(Solid, 1.65, 0.45),
        ];
        assert_eq!(
            printed(block),
            [
                (Solid, 0.75),
                (Solid, 1.2),
                (Solid, 1.65),
                (Solid, 2.1),
                (Inner, 2.55),
                (Outer, 3.0)
            ]
        );
    }

    /// Rows between two held sides hang alike in pairs. Taken by how far they
    /// hang alone, the nozzle would cross from side to side after each.
    #[test]
    fn a_face_held_on_two_sides_prints_from_one_and_then_from_the_other() {
        let held = row(PathKind::Inner, -0.45, 0.0);
        let rows = (0..9).map(|k| {
            let hang = 0.45 * f64::from(1 + k.min(8 - k));
            row(PathKind::Solid, 0.45 * f64::from(k), hang)
        });
        let order: Vec<i32> = printed(std::iter::once(held).chain(rows).collect())[1..]
            .iter()
            .map(|(_, y)| (y / 0.45).round() as i32)
            .collect();
        assert_eq!(order, [0, 1, 2, 3, 4, 8, 7, 6, 5]);
    }

    /// A wall's seam can leave a held stretch of no length to speak of before a
    /// hanging one. It prints in one stroke with it, not alone.
    #[test]
    fn a_short_held_stretch_of_wall_joins_the_hanging_one() {
        use PathKind::{Inner, Outer};
        let block = vec![
            bead(Outer, &[[0.0, 0.0], [0.4, 0.0]], 0.0),
            bead(Outer, &[[0.4, 0.0], [10.0, 0.0]], 0.9),
            bead(Outer, &[[10.0, 0.0], [10.0, 5.0]], 0.0),
            row(Inner, 0.45, 0.45),
        ];
        let runs = hanging_last(block);
        let strokes: Vec<Vec<[f64; 2]>> = runs
            .iter()
            .flat_map(|run| run.paths.iter().map(|p| p.points.clone()))
            .collect();
        assert_eq!(strokes.len(), 3, "{strokes:?}");
        assert_eq!(strokes[2], [[0.0, 0.0], [0.4, 0.0], [10.0, 0.0]]);
    }

    /// Rows that bridge from wall to wall and the turns between them are one
    /// stroke. The turns hang a little; sorted apart, each printed as a dot.
    #[test]
    fn the_turns_between_bridged_rows_stay_in_their_stroke() {
        use PathKind::{Bridge, Outer, Solid};
        let turn = |x: f64, y: f64| bead(Solid, &[[x, y], [x, y + 0.45]], 0.2);
        let block = vec![
            row(Outer, -0.45, 0.4),
            row(Bridge, 0.0, 0.0),
            turn(10.0, 0.0),
            bead(Bridge, &[[10.0, 0.45], [0.0, 0.45]], 0.0),
            turn(0.0, 0.45),
            row(Bridge, 0.9, 0.0),
        ];
        assert_eq!(
            printed(block),
            [
                (Bridge, 0.0),
                (Solid, 0.0),
                (Bridge, 0.45),
                (Solid, 0.45),
                (Bridge, 0.9),
                (Outer, -0.45)
            ]
        );
    }
}
