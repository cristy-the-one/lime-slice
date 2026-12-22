//! Shortens the way through a layer that is already in print order.
//!
//! The tour prints an island kind by kind, and what hangs on it last. That
//! sends the nozzle round the island once for its outer walls, once for the
//! inner ones, again for the gaps between them, and again for the faces that
//! hang. But only beads that touch care which of them came first. So whole
//! stretches move here to where the way over to them and back is shortest,
//! and those that touch keep the order they had.

use super::bridges::point_seg_dist;
use super::layout::hop_seconds;
use super::nearest::dist_mm;
use super::polish::path_bounds;
use super::{Extrusion, OPEN_AIR_RETRACT_MIN_MM};

/// Hops up to this long keep a stretch together, mm.
const TOGETHER_MM: f64 = 2.0;

/// Beads touch up to this many widths from middle to middle, side by side or
/// end on.
const TOUCH: f64 = 1.5;

/// Travel a move must save, s.
const SAVE_S: f64 = 0.004;

/// What a hop costs on top of the way when the filament is pulled back for it
/// and pushed out again, s.
const RETRACT_S: f64 = 0.025;

/// Most stretches in a row that move together, and how often all are tried.
const ROW: usize = 6;
const ROUNDS: usize = 6;

/// A layer of more stretches than this is left as it is.
const MOST: usize = 256;

type Bounds = ([f64; 2], [f64; 2]);

/// Paths that print one after the other whatever moves.
struct Stretch {
    paths: std::ops::Range<usize>,
    island: usize,
    start: [f64; 2],
    end: [f64; 2],
    bounds: Bounds,
    width: f64,
}

/// `paths` with less travel between them. `islands` holds how many of them
/// there are up to the end of each island. Where the nozzle comes from and
/// goes to, when that is known, weighs in. When it is not, the first and the
/// last stretch stay: supports may print before the part's and after them.
pub(super) fn shorten(
    paths: Vec<Extrusion>,
    islands: &[usize],
    from: Option<[f64; 2]>,
    to: Option<[f64; 2]>,
) -> Vec<Extrusion> {
    let mut stretches = stretches(&paths, islands);
    let stand = |at: [f64; 2]| Stretch {
        paths: 0..0,
        island: 0,
        start: at,
        end: at,
        bounds: ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]),
        width: 0.0,
    };
    if let Some(from) = from {
        stretches.insert(0, stand(from));
    }
    if let Some(to) = to {
        stretches.push(stand(to));
    }
    let n = stretches.len();
    if !(4..=MOST).contains(&n) {
        return paths;
    }
    let mut way = Way {
        paths: &paths,
        touching: vec![None; n * n],
        stretches,
        order: (0..n).collect(),
    };
    for _ in 0..ROUNDS {
        let mut moved = false;
        for len in 1..=ROW.min(n - 3) {
            for at in 1..n - len {
                moved |= way.improve(at, len);
            }
        }
        if !moved {
            break;
        }
    }
    let order = way.order;
    let ranges: Vec<_> = way.stretches.into_iter().map(|s| s.paths).collect();
    if order.iter().enumerate().all(|(k, &s)| k == s) {
        return paths;
    }
    let mut slots: Vec<Option<Extrusion>> = paths.into_iter().map(Some).collect();
    order
        .into_iter()
        .flat_map(|s| ranges[s].clone())
        .filter_map(|k| slots[k].take())
        .collect()
}

fn stretches(paths: &[Extrusion], islands: &[usize]) -> Vec<Stretch> {
    let mut out: Vec<Stretch> = Vec::new();
    let mut island = 0;
    for (k, path) in paths.iter().enumerate() {
        while islands.get(island).is_some_and(|&end| end <= k) {
            island += 1;
        }
        let (Some(&start), Some(&end)) = (path.points.first(), path.points.last()) else {
            if let Some(last) = out.last_mut() {
                last.paths.end = k + 1;
            }
            continue;
        };
        let bounds = path_bounds(path);
        match out.last_mut() {
            Some(last) if last.island == island && dist_mm(last.end, start) <= TOGETHER_MM => {
                last.paths.end = k + 1;
                last.end = end;
                last.width = last.width.max(path.width);
                for d in 0..2 {
                    last.bounds.0[d] = last.bounds.0[d].min(bounds.0[d]);
                    last.bounds.1[d] = last.bounds.1[d].max(bounds.1[d]);
                }
            }
            _ => out.push(Stretch {
                paths: k..k + 1,
                island,
                start,
                end,
                bounds,
                width: path.width,
            }),
        }
    }
    out
}

struct Way<'a> {
    paths: &'a [Extrusion],
    stretches: Vec<Stretch>,
    /// Whether two stretches touch, once that has been asked.
    touching: Vec<Option<bool>>,
    order: Vec<usize>,
}

impl Way<'_> {
    /// Moves the `len` stretches from position `at` on to where they cost the
    /// least travel, when that saves enough. Returns whether they moved.
    fn improve(&mut self, at: usize, len: usize) -> bool {
        let n = self.order.len();
        let (first, last) = (self.order[at], self.order[at + len - 1]);
        let detour = |before: usize, after: usize| {
            self.link(before, first) + self.link(last, after) - self.link(before, after)
        };
        let saved = detour(self.order[at - 1], self.order[at + len]);
        if saved <= SAVE_S {
            return false;
        }
        // Positions in the order without them, cheapest first.
        let rest = |k: usize| self.order[if k < at { k } else { k + len }];
        let mut places: Vec<(f64, usize)> = (1..n - len)
            .filter(|&to| to != at)
            .map(|to| (detour(rest(to - 1), rest(to)), to))
            .filter(|(cost, _)| cost + SAVE_S < saved)
            .collect();
        places.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (_, to) in places {
            let passed = if to < at { to..at } else { at + len..to + len };
            let free = passed
                .into_iter()
                .all(|k| (at..at + len).all(|m| !self.touch(self.order[k], self.order[m])));
            if free {
                if to < at {
                    self.order[to..at + len].rotate_right(len);
                } else {
                    self.order[at..to + len].rotate_left(len);
                }
                return true;
            }
        }
        false
    }

    /// What the way from the end of `a` to the start of `b` takes, s. To
    /// another island it leaves the part, which takes a retract, as a long way
    /// through the air does.
    fn link(&self, a: usize, b: usize) -> f64 {
        let (a, b) = (&self.stretches[a], &self.stretches[b]);
        let d = dist_mm(a.end, b.start);
        let retracts = a.island != b.island || d > OPEN_AIR_RETRACT_MIN_MM;
        hop_seconds(d) + if retracts { RETRACT_S } else { 0.0 }
    }

    fn touch(&mut self, a: usize, b: usize) -> bool {
        let (a, b) = (a.min(b), a.max(b));
        let at = a * self.stretches.len() + b;
        if let Some(known) = self.touching[at] {
            return known;
        }
        let (one, other) = (&self.stretches[a], &self.stretches[b]);
        let reach = TOUCH * one.width.max(other.width);
        let found = near(one.bounds, other.bounds, reach)
            && self.paths[one.paths.clone()].iter().any(|p| {
                let own = path_bounds(p);
                near(own, other.bounds, reach)
                    && self.paths[other.paths.clone()].iter().any(|q| {
                        let reach = TOUCH * p.width.max(q.width);
                        near(own, path_bounds(q), reach) && beside(&p.points, &q.points, own, reach)
                    })
            });
        self.touching[at] = Some(found);
        found
    }
}

/// The boxes `a` and `b` come within `reach` of each other.
fn near(a: Bounds, b: Bounds, reach: f64) -> bool {
    (0..2).all(|k| a.0[k] - b.1[k] <= reach && b.0[k] - a.1[k] <= reach)
}

/// The line `b` comes within `reach` of the line `a`, whose box is `around`,
/// or crosses it.
fn beside(a: &[[f64; 2]], b: &[[f64; 2]], around: Bounds, reach: f64) -> bool {
    let span = |w: &[[f64; 2]]| {
        let lo = [w[0][0].min(w[1][0]), w[0][1].min(w[1][1])];
        (lo, [w[0][0].max(w[1][0]), w[0][1].max(w[1][1])])
    };
    b.windows(2).any(|v| {
        let own = span(v);
        near(own, around, reach)
            && a.windows(2).any(|w| {
                near(own, span(w), reach)
                    && (point_seg_dist(v[0], w[0], w[1]) <= reach
                        || point_seg_dist(v[1], w[0], w[1]) <= reach
                        || point_seg_dist(w[0], v[0], v[1]) <= reach
                        || point_seg_dist(w[1], v[0], v[1]) <= reach
                        || cross(v, w))
            })
    })
}

/// The segments `v` and `w` cross, each with an end on both sides of the other.
fn cross(v: &[[f64; 2]], w: &[[f64; 2]]) -> bool {
    let apart = |s: &[[f64; 2]], t: &[[f64; 2]]| {
        let side = |p: [f64; 2]| {
            (s[1][0] - s[0][0]) * (p[1] - s[0][1]) - (s[1][1] - s[0][1]) * (p[0] - s[0][0])
        };
        side(t[0]) * side(t[1]) < 0.0
    };
    apart(v, w) && apart(w, v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strategy::{pure, StrategyId};
    use crate::toolpath::{extrusion, PathKind};

    fn bead(kind: PathKind, a: [f64; 2], b: [f64; 2]) -> Extrusion {
        extrusion(kind, &pure(StrategyId::Speed), vec![a, b], 0.45)
    }

    /// Where each bead starts, in print order.
    fn starts(paths: &[Extrusion]) -> Vec<[f64; 2]> {
        paths.iter().map(|p| p.points[0]).collect()
    }

    fn travel(paths: &[Extrusion]) -> f64 {
        let ends = paths.windows(2);
        ends.map(|w| dist_mm(w[0].points[1], w[1].points[0])).sum()
    }

    /// Walls at `x` as an outer, an inner and a gap bead side by side.
    fn walls(x: f64) -> [Extrusion; 3] {
        use PathKind::{GapFill, Inner, Outer};
        [
            bead(Outer, [x, 0.0], [x + 10.0, 0.0]),
            bead(Inner, [x + 10.0, 0.45], [x, 0.45]),
            bead(GapFill, [x, 0.9], [x + 10.0, 0.9]),
        ]
    }

    #[test]
    fn walls_far_apart_print_whole_one_after_the_other() {
        let ([a, b, c], [d, e, f]) = (walls(0.0), walls(60.0));
        let kinds = vec![
            a.clone(),
            d.clone(),
            b.clone(),
            e.clone(),
            c.clone(),
            f.clone(),
        ];
        let done = shorten(kinds.clone(), &[6], None, None);
        assert_eq!(done, [a, b, c, d, e, f]);
        assert!(travel(&done) < 0.3 * travel(&kinds));
    }

    /// The bead at 30 lies nearest the first one, but across the end of the
    /// long bead that prints before it: it goes no further up than behind that.
    #[test]
    fn a_bead_waits_for_the_one_it_touches() {
        use PathKind::{Outer, Solid};
        let paths = |long: [f64; 2]| {
            vec![
                bead(Outer, [0.0, 0.0], [20.0, 0.0]),
                bead(Outer, [80.0, 0.0], long),
                bead(Solid, [80.0, 30.0], [90.0, 30.0]),
                bead(Solid, [30.0, 0.0], [30.0, 5.0]),
                bead(Solid, [95.0, 30.0], [99.0, 30.0]),
            ]
        };
        let free = shorten(paths([80.0, 25.0]), &[5], None, None);
        assert_eq!(starts(&free)[1], [30.0, 0.0]);
        let held = shorten(paths([30.5, 3.0]), &[5], None, None);
        let at = |x: f64| starts(&held).iter().position(|p| p[0] == x);
        assert!(at(30.0) > Some(1), "{:?}", starts(&held));
    }

    #[test]
    fn beads_that_cross_touch() {
        let across = [[-10.0, 0.0], [10.0, 0.0]];
        let box_of = |l: &[[f64; 2]; 2]| (l[0], l[1]);
        assert!(beside(
            &across,
            &[[0.0, -9.0], [0.0, 9.0]],
            box_of(&across),
            0.7
        ));
        assert!(!beside(
            &across,
            &[[0.0, 0.8], [0.0, 9.0]],
            box_of(&across),
            0.7
        ));
    }

    /// Only the tour knows what the nozzle comes from, so without that the
    /// layer starts and ends where it did.
    #[test]
    fn the_ends_stay_unless_the_way_there_is_known() {
        let post = |x: f64| bead(PathKind::Support, [x, 0.0], [x + 1.0, 0.0]);
        let paths: Vec<_> = [40.0, 10.0, 30.0, 20.0].map(post).into();
        let xs = |p: Vec<Extrusion>| starts(&p).iter().map(|s| s[0]).collect::<Vec<_>>();
        let kept = xs(shorten(paths.clone(), &[], None, None));
        assert_eq!((kept[0], kept[3]), (40.0, 20.0));
        let known = shorten(paths, &[], Some([0.0, 0.0]), Some([50.0, 0.0]));
        assert_eq!(xs(known), [10.0, 20.0, 30.0, 40.0]);
    }
}
