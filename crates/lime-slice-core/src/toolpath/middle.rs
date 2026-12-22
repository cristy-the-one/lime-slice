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
use super::solid_fill::thin_polyline;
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

/// The triangles inside a region. A door is a side two of them share.
struct Mesh {
    /// Each door's middle, and the two triangles it joins.
    doors: Vec<(Point, [usize; 2])>,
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
            doors.push(([(p.x + q.x) * 0.5, (p.y + q.y) * 0.5], [a, b]));
        }
        Some(Self { doors, cells })
    }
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
        let [a, b] = self.mesh.doors[door].1;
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
        self.mesh.doors[door].0
    }

    /// The doors from `door` on, away from `cell`, until `reach` is passed or
    /// the line ends, and how far that is. The last triangle's own length
    /// counts where the line ends in it.
    fn arm(&self, door: usize, cell: usize, reach: f64) -> (Vec<usize>, f64, bool) {
        let (mut doors, mut along) = (vec![door], 0.0);
        let (mut at, mut into) = (door, self.past(door, cell));
        while along <= reach {
            let Some(next) = self.next(at, into) else {
                let tip = self.open(into).count() == 1;
                if tip {
                    along += dist2(self.at(at), self.tip(at, into, None)).sqrt();
                }
                return (doors, along, tip);
            };
            along += dist2(self.at(at), self.at(next)).sqrt();
            doors.push(next);
            if doors.len() > self.mesh.doors.len() {
                break;
            }
            (at, into) = (next, self.past(next, into));
        }
        (doors, along, false)
    }

    /// Shut the short arms at the forks: those that reach into a corner of
    /// the outline the line beside them covers.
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
                let reach = 2.0 * self.area(cell) / side.max(1e-9) + bead * 0.1;
                let least = self
                    .open(cell)
                    .map(|door| self.arm(door, cell, reach))
                    .filter(|(_, along, tip)| *tip && *along <= reach)
                    .min_by(|a, b| a.1.total_cmp(&b.1));
                if let Some((arm, _, _)) = least {
                    for door in arm {
                        self.shut[door] = true;
                    }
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
                let (arm, _, _) = self.arm(door, cell, bead * 2.0);
                let (from, to) = (self.at(door), self.at(arm[arm.len() - 1]));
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
                let [a, b] = self.mesh.doors[door].1;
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
            if line.len() >= 2 && polyline_len(&line) >= least * 0.5 {
                let line = thin_polyline(&line, 0.02);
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
