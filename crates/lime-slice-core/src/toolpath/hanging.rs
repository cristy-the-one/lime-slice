//! The order an island prints in where part of it hangs past the layer below.
//!
//! A bead that hangs has nothing under it but a gap, over support or over
//! air. Printed before the bead beside it, as an outer wall is, it has nothing
//! to hold on to at all: on a face 15 to 30 degrees off the layers the whole
//! outer wall was laid loose. So the beads the layer below holds print first,
//! in their usual order, and then the hanging ones, from the held side out.
//! Each then welds to the side of one already there.

use super::infill_order::{runs_of, Run};
use super::nearest::dist_mm;
use super::tour::islands;
use super::Extrusion;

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
    let mut slots: Vec<Option<Extrusion>> = hung.into_iter().map(Some).collect();
    let paths: Vec<Extrusion> = slots.iter().flatten().cloned().collect();
    for mut group in islands(&paths) {
        group.sort_by(|&a, &b| {
            paths[a]
                .hang_mm
                .total_cmp(&paths[b].hang_mm)
                .then(a.cmp(&b))
        });
        for k in group {
            runs.extend(
                slots[k]
                    .take()
                    .map(|p| runs_of(vec![p]))
                    .into_iter()
                    .flatten(),
            );
        }
    }
    runs
}

/// Which of `block`'s paths wait for the held ones. A hanging stretch of wall
/// does. A hanging stretch of fill does unless it runs on from held fill at
/// both its ends: a row that crosses the edge and comes back is held by both.
fn loose(block: &[Extrusion]) -> Vec<bool> {
    let n = block.len();
    let joined = |a: usize, b: usize| {
        block[a].kind == block[b].kind
            && block[a]
                .points
                .last()
                .zip(block[b].points.first())
                .is_some_and(|(p, q)| dist_mm(*p, *q) < 1e-6)
    };
    let mut loose: Vec<bool> = block.iter().map(|p| p.hang_mm > 0.0).collect();
    let mut at = 0;
    while at < n {
        let mut end = at + 1;
        while end < n && joined(end - 1, end) {
            end += 1;
        }
        if block[at].kind.is_wall() {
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
