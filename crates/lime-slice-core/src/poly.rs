use clipper2::{EndType, FillRule, JoinType, Milli, Paths};

/// Closed loop in the XY plane, millimeters.
pub type Loop = Vec<[f64; 2]>;

pub fn signed_area(loop_: &[[f64; 2]]) -> f64 {
    let mut a = 0.0;
    for i in 0..loop_.len() {
        let p = loop_[i];
        let q = loop_[(i + 1) % loop_.len()];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a * 0.5
}

pub fn point_in_loop(loop_: &[[f64; 2]], x: f64, y: f64) -> bool {
    let mut inside = false;
    let n = loop_.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        if ray_crosses(x, y, loop_[i], loop_[j]) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Whether the ray from `(x, y)` toward +x crosses the edge from `pj` to `pi`,
/// counted the way `point_in_loop` counts it.
#[inline]
pub(crate) fn ray_crosses(x: f64, y: f64, pi: [f64; 2], pj: [f64; 2]) -> bool {
    let (xi, yi) = (pi[0], pi[1]);
    let (xj, yj) = (pj[0], pj[1]);
    ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)
}

pub fn in_solid(loops: &[Loop], x: f64, y: f64) -> bool {
    loops.iter().filter(|l| point_in_loop(l, x, y)).count() % 2 == 1
}

/// Loops with their bounding boxes, for many point queries against one set.
/// Answers match `in_solid` and `distance_to_outline`; loops a box rules out
/// are skipped.
pub struct LoopIndex<'a> {
    loops: &'a [Loop],
    boxes: Vec<([f64; 2], [f64; 2])>,
    edges: std::sync::OnceLock<EdgeGrid>,
}

impl<'a> LoopIndex<'a> {
    pub fn new(loops: &'a [Loop]) -> Self {
        let boxes = loops
            .iter()
            .map(|l| loop_bounds(std::slice::from_ref(l)).unwrap_or(([0.0; 2], [0.0; 2])))
            .collect();
        Self {
            loops,
            boxes,
            edges: std::sync::OnceLock::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.loops.is_empty()
    }

    pub fn contains(&self, p: [f64; 2]) -> bool {
        self.loops
            .iter()
            .zip(&self.boxes)
            .filter(|(l, (mn, mx))| {
                p[0] >= mn[0]
                    && p[0] <= mx[0]
                    && p[1] >= mn[1]
                    && p[1] <= mx[1]
                    && point_in_loop(l, p[0], p[1])
            })
            .count()
            % 2
            == 1
    }

    /// `distance_to_outline(loops, p) < reach`, testing only the edges whose
    /// cells meet the square around `p`. An edge closer than `reach` lies in
    /// one of them.
    pub fn within(&self, p: [f64; 2], reach: f64) -> bool {
        let grid = self.edges.get_or_init(|| EdgeGrid::new(self.loops));
        grid.any_within(self.loops, p, reach)
    }
}

/// Loop edges bucketed by the cells their bounding boxes cover.
struct EdgeGrid {
    buckets: std::collections::HashMap<(i64, i64), Vec<(u32, u32)>>,
}

const EDGE_CELL_MM: f64 = 2.0;

fn edge_cell(v: f64) -> i64 {
    (v / EDGE_CELL_MM).floor() as i64
}

impl EdgeGrid {
    fn new(loops: &[Loop]) -> Self {
        let mut buckets: std::collections::HashMap<(i64, i64), Vec<(u32, u32)>> =
            std::collections::HashMap::new();
        for (li, l) in loops.iter().enumerate() {
            let n = l.len();
            for i in 0..n {
                let (a, b) = (l[i], l[(i + 1) % n]);
                for cx in edge_cell(a[0].min(b[0]))..=edge_cell(a[0].max(b[0])) {
                    for cy in edge_cell(a[1].min(b[1]))..=edge_cell(a[1].max(b[1])) {
                        buckets
                            .entry((cx, cy))
                            .or_default()
                            .push((li as u32, i as u32));
                    }
                }
            }
        }
        Self { buckets }
    }

    fn any_within(&self, loops: &[Loop], p: [f64; 2], reach: f64) -> bool {
        for cx in edge_cell(p[0] - reach)..=edge_cell(p[0] + reach) {
            for cy in edge_cell(p[1] - reach)..=edge_cell(p[1] + reach) {
                let Some(edges) = self.buckets.get(&(cx, cy)) else {
                    continue;
                };
                for &(li, i) in edges {
                    let l = &loops[li as usize];
                    let i = i as usize;
                    if segment_distance(p, l[i], l[(i + 1) % l.len()]) < reach {
                        return true;
                    }
                }
            }
        }
        false
    }
}

fn interior_point(loop_: &[[f64; 2]]) -> [f64; 2] {
    let c = polygon_centroid(loop_);
    if point_in_loop(loop_, c[0], c[1]) {
        return c;
    }
    for i in 0..loop_.len() {
        let a = loop_[i];
        let b = loop_[(i + 1) % loop_.len()];
        let mx = (a[0] + b[0]) * 0.5;
        let my = (a[1] + b[1]) * 0.5;
        let dx = a[1] - b[1];
        let dy = b[0] - a[0];
        let len = (dx * dx + dy * dy).sqrt().max(1e-9);
        for s in [-0.25_f64, 0.25, -0.08, 0.08] {
            let p = [mx + dx / len * s, my + dy / len * s];
            if point_in_loop(loop_, p[0], p[1]) {
                return p;
            }
        }
    }
    c
}

fn drop_collinear(input: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if input.len() < 3 {
        return input.to_vec();
    }
    // Merge near-coincident neighbours first. Dropping every point next to a
    // tiny edge would take both of its ends, and with them a real corner.
    let mut pts: Vec<[f64; 2]> = Vec::with_capacity(input.len());
    for &p in input {
        if pts.last().is_none_or(|q| {
            let (dx, dy) = (p[0] - q[0], p[1] - q[1]);
            dx * dx + dy * dy >= 1e-10
        }) {
            pts.push(p);
        }
    }
    while pts.len() > 3 && {
        let (a, b) = (pts[0], pts[pts.len() - 1]);
        let (dx, dy) = (a[0] - b[0], a[1] - b[1]);
        dx * dx + dy * dy < 1e-10
    } {
        pts.pop();
    }
    let mut changed = true;
    while changed && pts.len() >= 3 {
        changed = false;
        let n = pts.len();
        let mut keep = Vec::with_capacity(n);
        for i in 0..n {
            let a = pts[(i + n - 1) % n];
            let b = pts[i];
            let c = pts[(i + 1) % n];
            let abx = b[0] - a[0];
            let aby = b[1] - a[1];
            let bcx = c[0] - b[0];
            let bcy = c[1] - b[1];
            let ab2 = abx * abx + aby * aby;
            let bc2 = bcx * bcx + bcy * bcy;
            let cross = abx * bcy - aby * bcx;
            if ab2 < 1e-10 || bc2 < 1e-10 || cross * cross <= 1e-8 * ab2 * bc2 {
                changed = true;
                continue;
            }
            keep.push(b);
        }
        if keep.len() >= 3 {
            pts = keep;
        } else {
            break;
        }
    }
    pts
}

fn polygon_centroid(loop_: &[[f64; 2]]) -> [f64; 2] {
    let mut a = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    for i in 0..loop_.len() {
        let p = loop_[i];
        let q = loop_[(i + 1) % loop_.len()];
        let cross = p[0] * q[1] - q[0] * p[1];
        a += cross;
        cx += (p[0] + q[0]) * cross;
        cy += (p[1] + q[1]) * cross;
    }
    if a.abs() < 1e-12 {
        let n = loop_.len().max(1) as f64;
        let sx: f64 = loop_.iter().map(|p| p[0]).sum();
        let sy: f64 = loop_.iter().map(|p| p[1]).sum();
        return [sx / n, sy / n];
    }
    [cx / (3.0 * a), cy / (3.0 * a)]
}

/// Centroid and major-axis angle of the area. Both are area integrals, so they
/// ignore the start vertex and move continuously when a vertex does.
pub fn principal_axis(loop_: &[[f64; 2]]) -> Option<([f64; 2], f64)> {
    let o = loop_
        .iter()
        .fold([f64::MAX; 2], |m, p| [m[0].min(p[0]), m[1].min(p[1])]);
    let (mut a, mut sx, mut sy, mut sxx, mut syy, mut sxy) = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
    for i in 0..loop_.len() {
        let (x0, y0) = (loop_[i][0] - o[0], loop_[i][1] - o[1]);
        let q = loop_[(i + 1) % loop_.len()];
        let (x1, y1) = (q[0] - o[0], q[1] - o[1]);
        let cross = x0 * y1 - x1 * y0;
        a += cross;
        sx += (x0 + x1) * cross;
        sy += (y0 + y1) * cross;
        sxx += (x0 * x0 + x0 * x1 + x1 * x1) * cross;
        syy += (y0 * y0 + y0 * y1 + y1 * y1) * cross;
        sxy += (x0 * y1 + 2.0 * x0 * y0 + 2.0 * x1 * y1 + x1 * y0) * cross;
    }
    if a.abs() < 1e-12 {
        return None;
    }
    let (cx, cy) = (sx / (3.0 * a), sy / (3.0 * a));
    let vxx = sxx / (6.0 * a) - cx * cx;
    let vyy = syy / (6.0 * a) - cy * cy;
    let vxy = sxy / (12.0 * a) - cx * cy;
    let angle = 0.5 * (2.0 * vxy).atan2(vxx - vyy);
    Some(([cx + o[0], cy + o[1]], angle))
}

/// Outers are CCW, holes are CW. Tiny loops are dropped.
pub fn orient_loops(mut loops: Vec<Loop>) -> Vec<Loop> {
    let mut kept = Vec::with_capacity(loops.len());
    let mut areas = Vec::with_capacity(loops.len());
    let mut boxes = Vec::with_capacity(loops.len());
    for loop_ in loops.drain(..) {
        let cleaned = drop_collinear(&loop_);
        if cleaned.len() < 3 {
            continue;
        }
        let area = signed_area(&cleaned);
        if area.abs() <= 0.02 {
            continue;
        }
        let mut mn = cleaned[0];
        let mut mx = cleaned[0];
        for &p in &cleaned[1..] {
            mn[0] = mn[0].min(p[0]);
            mn[1] = mn[1].min(p[1]);
            mx[0] = mx[0].max(p[0]);
            mx[1] = mx[1].max(p[1]);
        }
        kept.push(cleaned);
        areas.push(area);
        boxes.push((mn, mx));
    }
    let centers: Vec<[f64; 2]> = kept.iter().map(|l| interior_point(l)).collect();
    let mut depth = vec![0usize; kept.len()];
    for i in 0..kept.len() {
        let [cx, cy] = centers[i];
        let area_i = areas[i].abs() + 1e-6;
        for j in 0..kept.len() {
            if i == j || areas[j].abs() <= area_i {
                continue;
            }
            let (mn, mx) = boxes[j];
            if cx < mn[0] || cx > mx[0] || cy < mn[1] || cy > mx[1] {
                continue;
            }
            if point_in_loop(&kept[j], cx, cy) {
                depth[i] += 1;
            }
        }
    }
    for i in 0..kept.len() {
        let want_ccw = depth[i].is_multiple_of(2);
        let is_ccw = areas[i] > 0.0;
        if want_ccw != is_ccw {
            kept[i].reverse();
        }
    }
    kept
}

/// Distance from `p` to the nearest edge of any loop.
pub fn distance_to_outline(loops: &[Loop], p: [f64; 2]) -> f64 {
    let mut best2 = f64::MAX;
    for l in loops {
        let n = l.len();
        for i in 0..n {
            best2 = best2.min(segment_distance_sq(p, l[i], l[(i + 1) % n]));
        }
    }
    if best2 == f64::MAX { f64::MAX } else { best2.sqrt() }
}

fn segment_distance_sq(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    let (abx, aby) = (b[0] - a[0], b[1] - a[1]);
    let len2 = abx * abx + aby * aby;
    let t = if len2 < 1e-12 {
        0.0
    } else {
        (((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2).clamp(0.0, 1.0)
    };
    let dx = p[0] - a[0] - abx * t;
    let dy = p[1] - a[1] - aby * t;
    dx * dx + dy * dy
}

fn segment_distance(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> f64 {
    segment_distance_sq(p, a, b).sqrt()
}

pub fn loop_bounds(loops: &[Loop]) -> Option<([f64; 2], [f64; 2])> {
    let mut iter = loops.iter().flat_map(|l| l.iter());
    let first = *iter.next()?;
    let mut min = first;
    let mut max = first;
    for p in iter {
        min[0] = min[0].min(p[0]);
        min[1] = min[1].min(p[1]);
        max[0] = max[0].max(p[0]);
        max[1] = max[1].max(p[1]);
    }
    Some((min, max))
}

pub(crate) fn paths_from_loops(loops: &[Loop]) -> Paths<Milli> {
    let raw: Vec<Vec<(f64, f64)>> = loops
        .iter()
        .map(|l| l.iter().map(|p| (p[0], p[1])).collect())
        .collect();
    raw.into()
}

pub(crate) fn loops_from_paths(paths: Paths<Milli>) -> Vec<Loop> {
    let raw: Vec<Vec<(f64, f64)>> = paths.into();
    orient_loops(
        raw.into_iter()
            .map(|l| l.into_iter().map(|(x, y)| [x, y]).collect())
            .collect(),
    )
}

pub(crate) fn offset_paths(paths: &Paths<Milli>, delta: f64) -> Paths<Milli> {
    if paths.is_empty() {
        return Paths::default();
    }
    paths
        .inflate(delta, JoinType::Square, EndType::Polygon, 2.0)
        .simplify(0.02, false)
}

/// Drop outline vertices closer than `tolerance` to the line through their
/// neighbors, then re-resolve so a removal cannot leave a crossing.
pub fn simplify_loops(loops: Vec<Loop>, tolerance: f64) -> Vec<Loop> {
    if loops.is_empty() || tolerance <= 0.0 {
        return loops;
    }
    resolve_nonzero(loops_from_paths(
        paths_from_loops(&loops).simplify(tolerance, false),
    ))
}

pub fn clip_to_rect(loops: &[Loop], min: [f64; 2], max: [f64; 2]) -> Vec<Loop> {
    if loops.is_empty() {
        return Vec::new();
    }
    let subject = paths_from_loops(loops);
    let clip: Paths<Milli> = vec![vec![
        (min[0], min[1]),
        (max[0], min[1]),
        (max[0], max[1]),
        (min[0], max[1]),
    ]]
    .into();
    match subject
        .to_clipper_subject()
        .add_clip(clip)
        .intersect(FillRule::NonZero)
    {
        Ok(paths) => loops_from_paths(paths),
        Err(_) => Vec::new(),
    }
}

pub fn offset_loops(loops: &[Loop], delta: f64) -> Vec<Loop> {
    if loops.is_empty() || delta.abs() < 1e-9 {
        return loops.to_vec();
    }
    loops_from_paths(offset_paths(&paths_from_loops(loops), delta))
}

/// `loops` with every gap up to `gap` wide between two of them filled.
pub(crate) fn closed_gaps(loops: &[Loop], gap: f64) -> Vec<Loop> {
    let r = gap * 0.5 + 0.05;
    offset_loops(&offset_loops(loops, r), -r)
}

/// `a ∪ b`, with the gaps up to `gap` wide round `b` filled.
pub(crate) fn union_closed(a: &[Loop], b: &[Loop], gap: f64) -> Vec<Loop> {
    let mut out = a.to_vec();
    for piece in components(b) {
        let Some((min, max)) = loop_bounds(&piece) else {
            continue;
        };
        let reach = gap + 0.5;
        let mut near = clip_to_rect(&out, min.map(|v| v - reach), max.map(|v| v + reach));
        near.extend(piece);
        out = local_union(&out, &closed_gaps(&near, gap));
    }
    out
}

/// The pieces of `loops`, each an outline and the holes in it.
pub(crate) fn components(loops: &[Loop]) -> Vec<Vec<Loop>> {
    let mut comps: Vec<Vec<Loop>> = Vec::new();
    let mut outer_area = Vec::new();
    for loop_ in loops {
        let area = signed_area(loop_);
        if area > 0.02 {
            comps.push(vec![loop_.clone()]);
            outer_area.push(area);
        }
    }
    for loop_ in loops {
        if signed_area(loop_) >= 0.0 {
            continue;
        }
        // A point on the hole itself lies in its own outline and in no island
        // standing inside the hole. The hole's centroid can land on such an
        // island: a tray's cavity centred on a plate went to the plate, and
        // the tray outline became one solid overhang.
        let c = loop_[0];
        let mut host: Option<usize> = None;
        let mut host_area = f64::MAX;
        for (i, outer) in comps.iter().enumerate() {
            if point_in_loop(&outer[0], c[0], c[1]) && outer_area[i] < host_area {
                host = Some(i);
                host_area = outer_area[i];
            }
        }
        if let Some(i) = host {
            comps[i].push(loop_.clone());
        }
    }
    comps
}

/// Whether a circle of radius `r` fits in `region`.
pub(crate) fn holds_circle(region: &[Loop], r: f64) -> bool {
    has_core(region, r, 0.0)
}

/// Whether `region` has more than `least` mm² further than `r` from its
/// outline.
pub(crate) fn has_core(region: &[Loop], r: f64, least: f64) -> bool {
    let Some((min, max)) = loop_bounds(region) else {
        return false;
    };
    let around = |l: &Loop| -> f64 {
        l.iter()
            .zip(l.iter().cycle().skip(1))
            .map(|(p, q)| (p[0] - q[0]).hypot(p[1] - q[1]))
            .sum()
    };
    let round = std::f64::consts::PI * r * r;
    let (mut area, mut edge) = (0.0, 0.0);
    for l in region {
        let own = signed_area(l);
        area += own;
        edge += around(l) * r + if own < 0.0 { round } else { 0.0 };
    }
    // What lies within `r` of an outline covers at most its length times `r`,
    // and a circle more round a hole. Most regions are far over or under what
    // that leaves, and need no trying.
    if area - edge > least {
        return true;
    }
    if area <= least + round || (0..2).any(|d| max[d] - min[d] <= 2.0 * r) {
        return false;
    }
    let core = offset_loops(region, -r);
    !core.is_empty() && core.iter().map(|l| signed_area(l)).sum::<f64>() > least
}

/// Everything within `radius` of the open `lines`, squared off past their
/// ends.
pub(crate) fn stroke(lines: &[Vec<[f64; 2]>], radius: f64) -> Vec<Loop> {
    if lines.is_empty() || radius <= 0.0 {
        return Vec::new();
    }
    loops_from_paths(
        paths_from_loops(lines)
            .inflate(radius, JoinType::Square, EndType::Square, 2.0)
            .simplify(0.02, false),
    )
}

pub fn boolean_union(a: &[Loop], b: &[Loop]) -> Vec<Loop> {
    if a.is_empty() {
        return b.to_vec();
    }
    if b.is_empty() {
        return a.to_vec();
    }
    match paths_from_loops(a)
        .to_clipper_subject()
        .add_clip(paths_from_loops(b))
        .union(FillRule::NonZero)
    {
        Ok(paths) => loops_from_paths(paths),
        Err(_) => {
            let mut both = a.to_vec();
            both.extend(b.iter().cloned());
            both
        }
    }
}

pub fn boolean_diff(subject: &[Loop], clip: &[Loop]) -> Vec<Loop> {
    if subject.is_empty() || clip.is_empty() {
        return subject.to_vec();
    }
    match paths_from_loops(subject)
        .to_clipper_subject()
        .add_clip(paths_from_loops(clip))
        .difference(FillRule::NonZero)
    {
        Ok(paths) => loops_from_paths(paths),
        Err(_) => Vec::new(),
    }
}

/// Union of loops that may overlap or self-intersect. Any region wound at
/// least once is solid, so a clockwise hole only cancels the outline around it.
pub fn resolve_nonzero(loops: Vec<Loop>) -> Vec<Loop> {
    if loops.is_empty() {
        return loops;
    }
    let empty: Paths<Milli> = Paths::default();
    match paths_from_loops(&loops)
        .to_clipper_subject()
        .add_clip(empty)
        .union(FillRule::NonZero)
    {
        Ok(paths) => loops_from_paths(paths),
        Err(_) => orient_loops(loops),
    }
}

pub fn boolean_intersect(a: &[Loop], b: &[Loop]) -> Vec<Loop> {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    match paths_from_loops(a)
        .to_clipper_subject()
        .add_clip(paths_from_loops(b))
        .intersect(FillRule::NonZero)
    {
        Ok(paths) => loops_from_paths(paths),
        Err(_) => Vec::new(),
    }
}

/// `subject − clip` that sends only the loops of each near the other through
/// Clipper. A loop whose box misses the clip's box is unchanged, and a hole left
/// out stays inside its outline, so the region is the same as `boolean_diff`.
/// Worth it when a large, slowly changing region meets a small local one.
pub fn local_diff(subject: &[Loop], clip: &[Loop]) -> Vec<Loop> {
    let (near, mut far) = split_near(subject, clip);
    if near.is_empty() {
        return far;
    }
    let (clip, _) = split_near(clip, &near);
    let mut out = boolean_diff(&near, &clip);
    out.append(&mut far);
    out
}

/// `a ∪ b` that sends only the loops of `a` near `b` through Clipper.
pub fn local_union(a: &[Loop], b: &[Loop]) -> Vec<Loop> {
    let (near, far) = split_near(a, b);
    let mut out = boolean_union(&near, b);
    out.extend(far);
    out
}

/// The loops whose box meets that of `other`, and the rest.
fn split_near(loops: &[Loop], other: &[Loop]) -> (Vec<Loop>, Vec<Loop>) {
    let Some((lo, hi)) = loop_bounds(other) else {
        return (Vec::new(), loops.to_vec());
    };
    loops
        .iter()
        .cloned()
        .partition(|l| match loop_bounds(std::slice::from_ref(l)) {
            Some((a, b)) => a[0] <= hi[0] && lo[0] <= b[0] && a[1] <= hi[1] && lo[1] <= b[1],
            None => false,
        })
}

pub fn drop_slivers(loops: Vec<Loop>, min_area: f64) -> Vec<Loop> {
    loops
        .into_iter()
        .filter(|l| signed_area(l).abs() >= min_area)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::orient_loops;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> super::Loop {
        vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    }

    fn area(loops: &[super::Loop]) -> f64 {
        loops.iter().map(|l| super::signed_area(l)).sum()
    }

    #[test]
    fn a_circle_fits_where_a_strip_is_wide_enough() {
        let askew = |w: f64, l: f64| -> Vec<super::Loop> {
            let turn = |[x, y]: [f64; 2]| [0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y];
            vec![rect(0.0, 0.0, l, w).into_iter().map(turn).collect()]
        };
        for l in [3.0, 6.0, 30.0] {
            assert!(!super::holds_circle(&askew(2.7, l), 1.4), "{l}");
            assert!(super::holds_circle(&askew(2.9, l), 1.4), "{l}");
        }
        // A frame is as thin as its sides, however much area it has.
        let mut hole = rect(2.0, 2.0, 40.0, 40.0);
        hole.reverse();
        let frame = [rect(0.0, 0.0, 44.0, 44.0), hole];
        assert!(!super::holds_circle(&frame, 1.4));
        assert!(super::holds_circle(&frame, 0.9));
    }

    /// Both quick answers and the slow one agree about how much core is left.
    #[test]
    fn a_core_is_what_is_left_inside_the_walls() {
        // 1 mm off every side of a 4 mm wide strip leaves 2 mm of it.
        for l in [4.0, 5.0, 12.0, 80.0] {
            let core = 2.0 * (l - 2.0);
            let strip = [rect(0.0, 0.0, l, 4.0)];
            assert!(super::has_core(&strip, 1.0, core - 0.05), "{l}");
            assert!(!super::has_core(&strip, 1.0, core + 0.05), "{l}");
        }
    }

    /// Only the gaps round what is joined on are filled.
    #[test]
    fn joining_fills_the_gaps_beside_the_new_piece_alone() {
        let body = [rect(0.0, 0.0, 10.0, 10.0), rect(10.4, 0.0, 10.0, 10.0)];
        let near = super::union_closed(&body, &[rect(0.0, 10.4, 5.0, 2.0)], 0.6);
        assert_eq!(super::components(&near).len(), 2, "{near:?}");
        assert!((area(&near) - (200.0 + 10.0 + 0.4 * 5.0)).abs() < 0.1);
        let off = super::union_closed(&body, &[rect(0.0, 10.8, 5.0, 2.0)], 0.6);
        assert_eq!(super::components(&off).len(), 3, "{off:?}");
        assert!((area(&off) - 210.0).abs() < 0.1);
    }

    #[test]
    fn local_booleans_match_the_full_ones() {
        let sq =
            |x0: f64, y0: f64, s: f64| vec![[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]];
        let hole = |x0: f64, y0: f64, s: f64| {
            let mut l = sq(x0, y0, s);
            l.reverse();
            l
        };
        // A frame far from the clip, a frame next to it, and a lone column.
        let region = vec![
            sq(0.0, 0.0, 10.0),
            hole(3.0, 3.0, 4.0),
            sq(20.0, 0.0, 10.0),
            hole(21.0, 1.0, 2.0),
            sq(40.0, 40.0, 3.0),
        ];
        let clip = vec![sq(25.0, 5.0, 8.0)];
        let area = |ls: &[super::Loop]| ls.iter().map(|l| super::signed_area(l)).sum::<f64>();
        let full = super::boolean_diff(&region, &clip);
        let local = super::local_diff(&region, &clip);
        assert!(
            (area(&full) - area(&local)).abs() < 1e-6,
            "{} vs {}",
            area(&full),
            area(&local)
        );
        assert!((area(&local) - (84.0 + 96.0 - 25.0 + 9.0)).abs() < 1e-6);
        let full = super::boolean_union(&region, &clip);
        let local = super::local_union(&region, &clip);
        assert!(
            (area(&full) - area(&local)).abs() < 1e-6,
            "{} vs {}",
            area(&full),
            area(&local)
        );
    }

    #[test]
    fn a_doubled_corner_stays_a_corner() {
        let square = vec![
            [40.0, 0.0],
            [40.0, 16.0],
            [1e-14, 16.0],
            [1e-14, 5e-15],
            [1e-14, 0.0],
            [16.0, 0.0],
        ];
        let loops = orient_loops(vec![square]);
        assert_eq!(
            loops,
            vec![vec![
                [40.0, 0.0],
                [40.0, 16.0],
                [1e-14, 16.0],
                [1e-14, 5e-15]
            ]]
        );
    }
}
