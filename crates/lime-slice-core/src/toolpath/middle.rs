//! The line down the middle of what is too narrow for beads side by side.
//!
//! A wall one bead wide used to print as the loop its outline shrinks to:
//! along the middle and back on the same line, with twice its plastic. Where
//! it closed on itself, or bent, straight rows were laid over it, and it came
//! out as dashes. Here the outline is cut into triangles. Each side they share
//! crosses the region from face to face, so the middles of those sides, from
//! triangle to triangle, are the line.

use super::scarf::{point_along, polyline_len};
use super::seams::dist2;
use crate::gyroid::simplify;
use crate::poly::Loop;
use smallvec::SmallVec;
use spade::{ConstrainedDelaunayTriangulation, Point2, Triangulation};
use std::ops::Range;

type Point = [f64; 2];

/// One bead down the middle of a stretch of a narrow region.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Middle {
    /// Closed where the last point is the first.
    pub line: Vec<Point>,
    /// The bead's width: the region's, within what was asked.
    pub width: f64,
}

/// How a narrow region takes its beads.
#[derive(Clone, Copy, Debug)]
pub(super) struct Narrow {
    /// The narrowest bead and the widest, mm.
    pub bead: [f64; 2],
    /// Where the region is narrower than this it gets none, mm.
    pub skip: f64,
    /// How far short of the region's ends the beads stop, in bead widths.
    pub short: f64,
    /// A bead shorter than this is a dot, and left out, mm.
    pub dot: f64,
}

/// Sides longer than this many of the narrowest bead are cut, so the line
/// follows an outline that is straight on one side and curved on the other.
const STEP_BEADS: f64 = 2.0;

/// A stretch whose width is off its bead's by more than this share takes a
/// bead of its own, once the stretch before is `RUN_BEADS` long.
const WIDTH_SHARE: f64 = 0.15;
const RUN_BEADS: f64 = 3.0;

/// The beads down the middle of `region`, outlines with their holes. At a
/// fork the two straightest arms are one line, and the third ends on it.
/// `None` where the outline crosses itself.
pub(super) fn middles(region: &[Loop], narrow: Narrow) -> Option<Vec<Middle>> {
    let mesh = Mesh::cut(region, narrow.bead[0] * STEP_BEADS)?;
    let mut web = Web::of(mesh);
    web.prune(narrow.bead[0]);
    web.pair_forks(narrow.bead[0]);
    let mut out = Vec::new();
    for line in web.lines() {
        line.beads(narrow, &mut out);
    }
    Some(out)
}

/// A side two triangles share.
struct Door {
    mid: Point,
    wide: f64,
    cells: [usize; 2],
}

/// The triangles inside a region.
struct Mesh {
    doors: Vec<Door>,
    /// Each triangle's corners, and its doors.
    cells: Vec<([Point; 3], SmallVec<[usize; 3]>)>,
}

impl Mesh {
    fn cut(region: &[Loop], step: f64) -> Option<Self> {
        let mut points: Vec<Point2<f64>> = Vec::new();
        let mut sides: Vec<[usize; 2]> = Vec::new();
        for ring in region {
            let first = points.len();
            for (k, a) in ring.iter().enumerate() {
                let b = ring[(k + 1) % ring.len()];
                let along = dist2(*a, b).sqrt();
                if along < 1e-6 {
                    continue;
                }
                let n = (along / step).ceil().max(1.0);
                points.extend((0..n as usize).map(|j| {
                    let t = j as f64 / n;
                    Point2::new(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                }));
            }
            let n = points.len() - first;
            if n < 3 {
                points.truncate(first);
                continue;
            }
            sides.extend((0..n).map(|k| [first + k, first + (k + 1) % n]));
        }
        if points.is_empty() {
            return None;
        }
        let mut crossed = false;
        let cut = ConstrainedDelaunayTriangulation::<_>::try_bulk_load_cdt(points, sides, |_| {
            crossed = true;
        })
        .ok()?;
        if crossed {
            return None;
        }
        // Out past the hull is outside, and each side of an outline crossed
        // from there turns that over.
        let mut inside: Vec<Option<bool>> = vec![None; cut.num_all_faces()];
        let mut open = Vec::new();
        for hull in cut.convex_hull() {
            for side in [hull, hull.rev()] {
                if let Some(face) = side.face().as_inner() {
                    let at = &mut inside[face.index()];
                    if at.is_none() {
                        *at = Some(side.is_constraint_edge());
                        open.push(face.fix());
                    }
                }
            }
        }
        while let Some(face) = open.pop() {
            let own = inside[face.index()] == Some(true);
            for side in cut.face(face).adjacent_edges() {
                if let Some(next) = side.rev().face().as_inner() {
                    let at = &mut inside[next.index()];
                    if at.is_none() {
                        *at = Some(own != side.is_constraint_edge());
                        open.push(next.fix());
                    }
                }
            }
        }
        let mut place = vec![usize::MAX; inside.len()];
        let mut cells = Vec::new();
        for face in cut.inner_faces() {
            if inside[face.index()] == Some(true) {
                place[face.index()] = cells.len();
                let corners = face.positions().map(|p| [p.x, p.y]);
                cells.push((corners, SmallVec::new()));
            }
        }
        let mut doors = Vec::new();
        for side in cut.undirected_edges() {
            if side.is_constraint_edge() {
                continue;
            }
            let side = side.as_directed();
            let cell = |s: spade::handles::DirectedEdgeHandle<'_, _, _, _, _>| {
                s.face().as_inner().map(|f| place[f.index()])
            };
            let (Some(a), Some(b)) = (cell(side), cell(side.rev())) else {
                continue;
            };
            if a == usize::MAX || b == usize::MAX {
                continue;
            }
            let (p, q) = (side.from().position(), side.to().position());
            for cell in [a, b] {
                cells[cell].1.push(doors.len());
            }
            doors.push(Door {
                mid: [(p.x + q.x) * 0.5, (p.y + q.y) * 0.5],
                wide: (p.x - q.x).hypot(p.y - q.y),
                cells: [a, b],
            });
        }
        Some(Self { doors, cells })
    }
}

/// The way from a fork through one of its doors.
struct Arm {
    doors: Vec<usize>,
    along: f64,
    area: f64,
    /// Whether it came to an end of the region.
    tip: bool,
}

/// The doors as a web of lines through the triangles.
struct Web {
    mesh: Mesh,
    /// Doors no line goes through any more.
    shut: Vec<bool>,
    /// At a fork, the door that ends there.
    ends: Vec<Option<usize>>,
}

impl Web {
    fn of(mesh: Mesh) -> Self {
        Self {
            shut: vec![false; mesh.doors.len()],
            ends: vec![None; mesh.cells.len()],
            mesh,
        }
    }

    fn open(&self, cell: usize) -> impl Iterator<Item = usize> + '_ {
        let doors = &self.mesh.cells[cell].1;
        doors.iter().copied().filter(|&d| !self.shut[d])
    }

    /// The cell on the other side of `door` from `cell`.
    fn past(&self, door: usize, cell: usize) -> usize {
        let [a, b] = self.mesh.doors[door].cells;
        if a == cell {
            b
        } else {
            a
        }
    }

    /// The door a line that enters `cell` by `door` leaves it by. None at an
    /// end, and at a fork where another two go on.
    fn next(&self, door: usize, cell: usize) -> Option<usize> {
        if self.ends[cell] == Some(door) {
            return None;
        }
        let mut others = self
            .open(cell)
            .filter(|&d| d != door && self.ends[cell] != Some(d));
        match (others.next(), others.next()) {
            (Some(only), None) => Some(only),
            _ => None,
        }
    }

    fn at(&self, door: usize) -> Point {
        self.mesh.doors[door].mid
    }

    fn wide(&self, door: usize) -> f64 {
        self.mesh.doors[door].wide
    }

    /// The way on from `door`, away from `cell`, for as long as `on` says of
    /// how far it is and what area lies along it.
    fn arm(&self, door: usize, cell: usize, on: impl Fn(f64, f64) -> bool) -> Arm {
        let mut arm = Arm {
            doors: vec![door],
            along: 0.0,
            area: 0.0,
            tip: false,
        };
        let (mut at, mut into) = (door, self.past(door, cell));
        while arm.doors.len() <= self.mesh.doors.len() {
            arm.area += self.area(into);
            if !on(arm.along, arm.area) {
                break;
            }
            let Some(next) = self.next(at, into) else {
                arm.tip = self.open(into).count() == 1;
                if arm.tip {
                    arm.along += dist2(self.at(at), self.tip(at, into, None)).sqrt();
                }
                break;
            };
            arm.along += dist2(self.at(at), self.at(next)).sqrt();
            arm.doors.push(next);
            (at, into) = (next, self.past(next, into));
        }
        arm
    }

    /// Shut the small arms at the forks: the corners of the outline, which
    /// the line beside them covers but for the point.
    fn prune(&mut self, bead: f64) {
        for _ in 0..8 {
            let mut shut = false;
            for cell in 0..self.mesh.cells.len() {
                if self.open(cell).count() < 3 {
                    continue;
                }
                // About as wide as the region is here.
                let [a, b, c] = self.mesh.cells[cell].0;
                let side = dist2(a, b).max(dist2(b, c)).max(dist2(c, a)).sqrt();
                let across = 2.0 * self.area(cell) / side.max(1e-9) + bead * 0.1;
                // A corner comes to a point, however long. A nub does not.
                let corner = across * across * 4.0;
                let small = |arm: &Arm| {
                    let pointed = arm.area < 0.6 * arm.along * self.wide(arm.doors[0]);
                    arm.tip && arm.area <= if pointed { corner } else { corner * 0.3 }
                };
                let least = self
                    .open(cell)
                    .map(|door| self.arm(door, cell, |_, area| area <= corner))
                    .filter(small)
                    .min_by(|a, b| a.area.total_cmp(&b.area));
                for door in least.into_iter().flat_map(|arm| arm.doors) {
                    self.shut[door] = true;
                    shut = true;
                }
            }
            if !shut {
                break;
            }
        }
    }

    /// At each fork, let the two arms that make the straightest line go on.
    fn pair_forks(&mut self, bead: f64) {
        for cell in 0..self.mesh.cells.len() {
            let doors: Vec<usize> = self.open(cell).collect();
            let &[a, b, c] = doors.as_slice() else {
                continue;
            };
            let way = |door: usize| -> Point {
                let arm = self.arm(door, cell, |along, _| along <= bead * 2.0);
                let (from, to) = (self.at(door), self.at(arm.doors[arm.doors.len() - 1]));
                let long = dist2(from, to).sqrt().max(1e-9);
                [(to[0] - from[0]) / long, (to[1] - from[1]) / long]
            };
            let ways = [way(a), way(b), way(c)];
            let turn = |i: usize, j: usize| ways[i][0] * ways[j][0] + ways[i][1] * ways[j][1];
            let third = [(turn(1, 2), a), (turn(0, 2), b), (turn(0, 1), c)]
                .into_iter()
                .min_by(|x, y| x.0.total_cmp(&y.0));
            self.ends[cell] = third.map(|(_, door)| door);
        }
    }

    /// Where a line through `door` ends in the triangle `cell` past it: on
    /// the outline straight on from `before`.
    fn tip(&self, door: usize, cell: usize, before: Option<Point>) -> Point {
        let corners = self.mesh.cells[cell].0;
        let mid = self.at(door);
        // The corner the door is not on: the middle of the side across from
        // it is the door's.
        let off = |k: usize| {
            let (p, q) = (corners[(k + 1) % 3], corners[(k + 2) % 3]);
            dist2([(p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5], mid)
        };
        let far = (1..3).fold(0, |far, k| if off(k) < off(far) { k } else { far });
        let c = corners[far];
        let Some(before) = before else {
            return c;
        };
        let way = [mid[0] - before[0], mid[1] - before[1]];
        for end in [corners[(far + 1) % 3], corners[(far + 2) % 3]] {
            let side = [end[0] - c[0], end[1] - c[1]];
            let turn = way[0] * side[1] - way[1] * side[0];
            if turn.abs() < 1e-12 {
                continue;
            }
            let off = [c[0] - mid[0], c[1] - mid[1]];
            let on = (off[0] * side[1] - off[1] * side[0]) / turn;
            let down = (off[0] * way[1] - off[1] * way[0]) / turn;
            if on > 0.0 && (0.0..=1.0).contains(&down) {
                return [mid[0] + way[0] * on, mid[1] + way[1] * on];
            }
        }
        c
    }

    fn area(&self, cell: usize) -> f64 {
        let [a, b, c] = self.mesh.cells[cell].0;
        ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() * 0.5
    }

    /// Every line of the web once: first those with an end, then the closed.
    fn lines(&self) -> Vec<Line> {
        let mut done = self.shut.clone();
        let mut out = Vec::new();
        for closed in [false, true] {
            for door in 0..self.mesh.doors.len() {
                if done[door] {
                    continue;
                }
                let [a, b] = self.mesh.doors[door].cells;
                let start = if closed {
                    Some(b)
                } else if self.next(door, a).is_none() {
                    Some(b)
                } else if self.next(door, b).is_none() {
                    Some(a)
                } else {
                    None
                };
                if let Some(into) = start {
                    out.push(self.line(door, into, closed, &mut done));
                }
            }
        }
        out
    }

    /// The line from `door` on into `cell`.
    fn line(&self, door: usize, cell: usize, closed: bool, done: &mut [bool]) -> Line {
        let mut line = Line {
            points: vec![self.at(door)],
            areas: Vec::new(),
            ends: [false; 2],
        };
        done[door] = true;
        let (mut at, mut into) = (door, cell);
        while let Some(next) = self.next(at, into) {
            line.points.push(self.at(next));
            line.areas.push(self.area(into));
            if done[next] {
                break;
            }
            done[next] = true;
            (at, into) = (next, self.past(next, into));
        }
        if closed {
            return line;
        }
        let behind = self.past(door, cell);
        let tip = |cell: usize| self.open(cell).count() == 1;
        if tip(into) {
            let n = line.points.len();
            let before = match n {
                1 => tip(behind).then(|| self.tip(door, behind, None)),
                _ => Some(line.points[n - 2]),
            };
            line.points.push(self.tip(at, into, before));
            line.areas.push(self.area(into));
            line.ends[1] = true;
        }
        if tip(behind) {
            let before = line.points.get(1).copied();
            line.points.insert(0, self.tip(door, behind, before));
            line.areas.insert(0, self.area(behind));
            line.ends[0] = true;
        }
        line
    }
}

/// One line of a web.
struct Line {
    points: Vec<Point>,
    /// The area of the region round each step of it.
    areas: Vec<f64>,
    /// Whether it starts, and stops, at an end of the region.
    ends: [bool; 2],
}

impl Line {
    /// The beads along it.
    fn beads(&self, narrow: Narrow, out: &mut Vec<Middle>) {
        let [least, most] = narrow.bead;
        let long: Vec<f64> = self
            .points
            .windows(2)
            .map(|w| dist2(w[0], w[1]).sqrt())
            .collect();
        // Steps, as ranges, that take one bead each.
        let mut runs: Vec<(Range<usize>, f64)> = Vec::new();
        let (mut from, mut area, mut along) = (0, 0.0, 0.0);
        let bead = |area: f64, along: f64| (area / f64::max(along, 1e-9)).clamp(least, most);
        for (k, (&a, &l)) in self.areas.iter().zip(&long).enumerate() {
            if l < 1e-9 {
                area += a;
                continue;
            }
            if a / l < narrow.skip {
                if along > 0.0 {
                    runs.push((from..k, bead(area, along)));
                }
                (from, area, along) = (k + 1, 0.0, 0.0);
                continue;
            }
            let own = bead(area, along);
            if along > RUN_BEADS * least && (bead(a, l) - own).abs() > WIDTH_SHARE * own {
                runs.push((from..k, own));
                (from, area, along) = (k, 0.0, 0.0);
            }
            area += a;
            along += l;
        }
        if along > 0.0 {
            runs.push((from..self.areas.len(), bead(area, along)));
        }
        for (steps, width) in runs {
            let mut line = self.points[steps.start..=steps.end].to_vec();
            let back = width * narrow.short;
            let cut = [
                if steps.start == 0 && self.ends[0] { back } else { 0.0 },
                if steps.end == self.areas.len() && self.ends[1] { back } else { 0.0 },
            ];
            if cut[0] + cut[1] > 0.0 {
                line = trimmed(&line, cut);
            }
            if line.len() >= 2 && polyline_len(&line) >= narrow.dot {
                let line = simplify(&line, 0.02);
                out.push(Middle { line, width });
            }
        }
    }
}

/// `line` without `cut` of its start and of its end. At least a third of it
/// stays, about its middle.
fn trimmed(line: &[Point], cut: [f64; 2]) -> Vec<Point> {
    let all = polyline_len(line);
    let share = (all * 2.0 / 3.0 / (cut[0] + cut[1])).min(1.0);
    let (from, to) = (cut[0] * share, all - cut[1] * share);
    let mut out = vec![point_along(line, from)];
    let mut along = 0.0;
    for w in line.windows(2) {
        along += dist2(w[0], w[1]).sqrt();
        if along > from + 1e-6 && along < to - 1e-6 {
            out.push(w[1]);
        }
    }
    out.push(point_along(line, to));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::poly::{distance_to_outline, point_in_loop};

    const WHOLE: Narrow = Narrow {
        bead: [0.2, 0.6],
        skip: 0.0,
        short: 0.0,
        dot: 0.1,
    };

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Loop {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    }

    fn turned(mut ring: Loop) -> Loop {
        ring.reverse();
        ring
    }

    /// Every point of every bead is within `off` of the middle of the region:
    /// half its width from the outline.
    fn on_the_middle(region: &[Loop], beads: &[Middle], width: f64, off: f64) {
        for p in beads.iter().flat_map(|b| &b.line) {
            let far = distance_to_outline(region, *p);
            assert!((far - width * 0.5).abs() < off, "{p:?} is {far} from it");
        }
    }

    #[test]
    fn a_fin_takes_one_bead_as_wide_as_it_is_from_end_to_end() {
        let fin = [rect(0.0, 0.0, 30.0, 0.4)];
        let beads = middles(&fin, WHOLE).unwrap();
        assert_eq!(beads.len(), 1, "{beads:?}");
        let Middle { line, width } = &beads[0];
        assert!((width - 0.4).abs() < 0.02, "{width}");
        assert!((polyline_len(line) - 30.0).abs() < 0.1, "{line:?}");
        assert!(line.iter().all(|p| (p[1] - 0.2).abs() < 0.021), "{line:?}");
    }

    /// A long strip that bows by less than a bead: the line keeps to it.
    #[test]
    fn a_long_gentle_curve_is_not_straightened() {
        let bow = |x: f64| 0.3 * (x / 100.0 * std::f64::consts::PI).sin();
        let along: Vec<f64> = (0..=200).map(|k| f64::from(k) * 0.5).collect();
        let mut strip: Loop = along.iter().map(|&x| [x, bow(x)]).collect();
        strip.extend(along.iter().rev().map(|&x| [x, bow(x) + 0.3]));
        let region = [strip];
        let beads = middles(&region, WHOLE).unwrap();
        assert_eq!(beads.len(), 1, "{beads:?}");
        for w in beads[0].line.windows(2) {
            for t in [0.0, 0.25, 0.5, 0.75] {
                let [x, y] = [0, 1].map(|c| w[0][c] + (w[1][c] - w[0][c]) * t);
                assert!((y - bow(x) - 0.15).abs() < 0.03, "{x}, {y}");
            }
        }
    }

    #[test]
    fn a_ring_takes_one_closed_bead_and_no_rows() {
        let ring = [
            rect(0.0, 0.0, 40.0, 25.0),
            turned(rect(0.3, 0.3, 39.7, 24.7)),
        ];
        let beads = middles(&ring, WHOLE).unwrap();
        assert_eq!(beads.len(), 1, "{beads:?}");
        let Middle { line, width } = &beads[0];
        assert_eq!(line.first(), line.last());
        assert!((width - 0.3).abs() < 0.03, "{width}");
        assert!((polyline_len(line) - 128.8).abs() < 1.0);
        on_the_middle(&ring, &beads, 0.3, 0.08);
    }

    #[test]
    fn at_a_fork_the_straight_arms_are_one_line() {
        let tee = [vec![
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 0.4],
            [10.2, 0.4],
            [10.2, 8.0],
            [9.8, 8.0],
            [9.8, 0.4],
            [0.0, 0.4],
        ]];
        let mut long: Vec<f64> = middles(&tee, WHOLE)
            .unwrap()
            .iter()
            .map(|b| polyline_len(&b.line))
            .collect();
        long.sort_by(f64::total_cmp);
        assert_eq!(long.len(), 2, "{long:?}");
        assert!((7.0..8.0).contains(&long[0]), "{long:?}");
        assert!((19.8..20.3).contains(&long[1]), "{long:?}");
    }

    #[test]
    fn a_stretch_too_narrow_is_left_and_a_wide_one_is_a_bead_of_its_own() {
        // 0.1 mm across, then 0.5.
        let step = [vec![
            [0.0, 0.0],
            [20.0, 0.0],
            [20.0, 0.5],
            [10.0, 0.5],
            [10.0, 0.1],
            [0.0, 0.1],
        ]];
        let skip = Narrow { skip: 0.2, ..WHOLE };
        let beads = middles(&step, skip).unwrap();
        for Middle { line, .. } in &beads {
            assert!(line.iter().all(|p| p[0] > 9.0), "{line:?}");
        }
        assert!(beads.iter().any(|b| (b.width - 0.5).abs() < 0.03));
        let widths: Vec<f64> = middles(&step, WHOLE)
            .unwrap()
            .iter()
            .map(|b| b.width)
            .collect();
        assert!(widths.iter().any(|w| *w < 0.21) && widths.iter().any(|w| *w > 0.4));
    }

    #[test]
    fn an_outline_that_crosses_itself_has_no_middle() {
        let bow = [vec![[0.0, 0.0], [4.0, 1.0], [4.0, 0.0], [0.0, 1.0]]];
        assert!(middles(&bow, WHOLE).is_none());
    }

    /// The two tips of this V are nearer each other across the open end than
    /// either is to its point. The line still goes round by the point.
    #[test]
    fn a_bent_sliver_runs_tip_to_tip_inside_it() {
        let ring = vec![
            [-1.0, 0.0],
            [-0.85, 0.0],
            [0.0, -2.5],
            [0.85, 0.0],
            [1.0, 0.0],
            [0.0, -3.0],
        ];
        let region = [ring.clone()];
        let beads = middles(&region, WHOLE).unwrap();
        assert_eq!(beads.len(), 1, "{beads:?}");
        let line = &beads[0].line;
        let ends = [line[0], line[line.len() - 1]];
        for tip in [[-0.925, 0.0], [0.925, 0.0]] {
            assert!(
                ends.iter().any(|e| dist2(*e, tip).sqrt() < 0.2),
                "no end near {tip:?}: {ends:?}"
            );
        }
        for p in line {
            assert!(
                point_in_loop(&ring, p[0], p[1]) || distance_to_outline(&region, *p) < 0.05,
                "{p:?} leaves the sliver"
            );
        }
    }
}
