//! Shapes, and where they stand. A shape keeps its triangles and their tree in its own millimetres, wherever its parts
//! stand; a small tree on top holds the placed parts. So a part that moves costs its place, never its triangles.
//! `cuda/raytrace_cuda.cu` walks the same two trees: change both.
use std::sync::{Arc, Mutex, Weak};

use super::*;
use crate::cuda::ShapeHandle;

/// The way from one place to another: three rows of four.
pub(crate) type Way = [f32; 12];

const STILL: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

#[inline(always)]
fn carry(m: &Way, p: Vec3) -> Vec3 { turn(m, p).add(Vec3::new(m[3], m[7], m[11])) }
#[inline(always)]
fn turn(m: &Way, d: Vec3) -> Vec3 {
    let row = |i: usize| m[i] * d.x + m[i + 1] * d.y + m[i + 2] * d.z;
    Vec3::new(row(0), row(4), row(8))
}

/// First `b`, then `a`.
fn after(a: &[f64; 12], b: &[f64; 12]) -> [f64; 12] {
    std::array::from_fn(|i| {
        let (row, col) = (i / 4 * 4, i % 4);
        (0..3).map(|k| a[row + k] * b[k * 4 + col]).sum::<f64>() + if col == 3 { a[row + 3] } else { 0.0 }
    })
}

/// The way back, or None where a pose leaves nothing of a part's thickness.
pub(crate) fn inverse(m: &[f64; 12]) -> Option<[f64; 12]> {
    let c = |a: usize, b: usize, c: usize, d: usize| m[a] * m[b] - m[c] * m[d];
    let (x, y, z) = (c(5, 10, 6, 9), c(6, 8, 4, 10), c(4, 9, 5, 8));
    let whole = m[0] * x + m[1] * y + m[2] * z;
    let turned = [x, c(2, 9, 1, 10), c(1, 6, 2, 5), y, c(0, 10, 2, 8), c(2, 4, 0, 6), z, c(1, 8, 0, 9), c(0, 5, 1, 4)].map(|v| v / whole);
    let out = std::array::from_fn(|i| {
        let row = &turned[i / 4 * 3..i / 4 * 3 + 3];
        if i % 4 < 3 { row[i % 4] } else { -(row[0] * m[3] + row[1] * m[7] + row[2] * m[11]) }
    });
    (whole != 0.0 && out.iter().all(|v: &f64| v.is_finite())).then_some(out)
}

// ---------------- Binned-SAH trees ----------------

/// What the leaves of a tree hold.
pub(crate) trait Item: Copy + Send + Sync {
    /// The most one leaf holds.
    const LEAF: usize;
    /// How deep the best splits go. Together the two trees stay within `STACK`.
    const DEEP: usize;
    fn bounds(&self) -> Aabb;
    fn centre(&self) -> Vec3;
    /// Where no split is better than another: a leaf of more than one part could not be walked.
    fn halves(count: usize) -> Option<usize> { (Self::LEAF == 1).then_some(count / 2) }
}

impl Item for GpuTriangle {
    const LEAF: usize = 4;
    const DEEP: usize = 48;
    #[inline(always)]
    fn bounds(&self) -> Aabb { self.corners().into_iter().fold(Aabb::empty(), Aabb::grow_pt) }
    #[inline(always)]
    fn centre(&self) -> Vec3 {
        Vec3::new((self.v0x + self.v1x + self.v2x) * (1.0 / 3.0), (self.v0y + self.v1y + self.v2y) * (1.0 / 3.0), (self.v0z + self.v1z + self.v2z) * (1.0 / 3.0))
    }
}

/// A placed part, for the top tree.
#[derive(Clone, Copy)]
struct Spot {
    part: u32,
    bounds: Aabb,
}

impl Item for Spot {
    const LEAF: usize = 1;
    const DEEP: usize = 32;
    fn bounds(&self) -> Aabb { self.bounds }
    fn centre(&self) -> Vec3 { self.bounds.center() }
}

impl GpuTriangle {
    #[inline(always)]
    pub(crate) fn corners(&self) -> [Vec3; 3] {
        [Vec3::new(self.v0x, self.v0y, self.v0z), Vec3::new(self.v1x, self.v1y, self.v1z), Vec3::new(self.v2x, self.v2y, self.v2z)]
    }
    #[inline(always)]
    pub(crate) fn face(&self) -> Vec3 { Vec3::new(self.gnx, self.gny, self.gnz) }
}

impl GpuBvhNode {
    /// A node over `count` items from `first` on, before it has a box.
    pub(crate) fn over(first: u32, count: u32) -> Self { Self { lo_x: 0.0, lo_y: 0.0, lo_z: 0.0, hi_x: 0.0, hi_y: 0.0, hi_z: 0.0, first, count } }
}

pub(crate) fn build_tree<T: Item>(items: &mut [T]) -> Vec<GpuBvhNode> {
    let n = items.len();
    if n == 0 { return Vec::new(); }
    let mut nodes = Vec::with_capacity(n * 2);
    nodes.push(GpuBvhNode::over(0, n as u32));
    update_node_bounds(&mut nodes, items, 0);
    let below = grow_tree(&mut nodes[0], items, 0, 0);
    hang(&mut nodes, 0, below);
    nodes
}

/// A node of more items than this has its two halves built at the same time.
const SPLIT_WORK: usize = 4096;

/// The nodes under `node`, whose items are `items`, from `first` on in the whole list: its two children, all that is
/// under the left one, then all under the right one, which is the order one walk pushes them in. Places among the nodes
/// are counted from the start of this list. The tree is the same however many threads build it.
fn grow_tree<T: Item>(node: &mut GpuBvhNode, items: &mut [T], first: usize, depth: usize) -> Vec<GpuBvhNode> {
    let mut whole = vec![*node];
    whole[0].first = 0;
    if items.len() <= SPLIT_WORK {
        subdivide(&mut whole, items, 0, depth);
        for n in &mut whole {
            // An inner node counts from this list, without the node itself; a leaf from the whole list of items.
            n.first = if n.count == 0 { n.first - 1 } else { n.first + first as u32 };
        }
        *node = whole[0];
        whole.remove(0);
        return whole;
    }
    let Some(left_len) = split_node(&whole[0], items, depth) else { return Vec::new() };
    (node.first, node.count) = (0, 0);
    let (left, right) = items.split_at_mut(left_len);
    let child = |items: &mut [T], first: usize| {
        let mut one = [GpuBvhNode::over(0, items.len() as u32)];
        update_node_bounds(&mut one, items, 0);
        one[0].first = first as u32;
        let below = grow_tree(&mut one[0], items, first, depth + 1);
        (one[0], below)
    };
    let ((l, under_left), (r, under_right)) = rayon::join(|| child(left, first), || child(right, first + left_len));
    let mut out = Vec::with_capacity(2 + under_left.len() + under_right.len());
    out.extend([l, r]);
    hang(&mut out, 0, under_left);
    hang(&mut out, 1, under_right);
    out
}

/// Puts the nodes under `nodes[idx]` at the end of the list, and counts their places from its start.
fn hang(nodes: &mut Vec<GpuBvhNode>, idx: usize, below: Vec<GpuBvhNode>) {
    let at = nodes.len() as u32;
    if nodes[idx].count == 0 { nodes[idx].first += at; }
    nodes.extend(below.into_iter().map(|mut n| {
        if n.count == 0 { n.first += at; }
        n
    }));
}

pub(crate) fn update_node_bounds<T: Item>(nodes: &mut [GpuBvhNode], items: &[T], idx: usize) {
    let first = nodes[idx].first as usize;
    let count = nodes[idx].count as usize;
    let b = items[first..first + count].iter().fold(Aabb::empty(), |b, item| b.grow_box(item.bounds()));
    nodes[idx].lo_x = b.lo.x; nodes[idx].lo_y = b.lo.y; nodes[idx].lo_z = b.lo.z;
    nodes[idx].hi_x = b.hi.x; nodes[idx].hi_y = b.hi.y; nodes[idx].hi_z = b.hi.z;
}

/// Where a node's items are parted, and the parting done: how many are on the left. None for a leaf.
fn split_node<T: Item>(node: &GpuBvhNode, items: &mut [T], depth: usize) -> Option<usize> {
    let count = items.len();
    if count <= T::LEAF { return None; }
    if depth >= T::DEEP { return T::halves(count); }

    let mut cb = Aabb::empty();
    for item in items.iter() {
        cb = cb.grow_pt(item.centre());
    }

    const BINS: usize = 12;
    let parent_box = Aabb {
        lo: Vec3::new(node.lo_x, node.lo_y, node.lo_z),
        hi: Vec3::new(node.hi_x, node.hi_y, node.hi_z),
    };
    let parent_cost = parent_box.area() * count as f32;
    let mut best_cost = parent_cost;
    let mut best_axis = 0usize;
    let mut best_pos = 0.0f32;

    for axis in 0..3 {
        let lo = cb.lo.axis(axis);
        let hi = cb.hi.axis(axis);
        let span = hi - lo;
        if span <= 1e-6 { continue; }
        let mut bin_bounds = [Aabb::empty(); BINS];
        let mut bin_counts = [0u32; BINS];
        let inv = BINS as f32 / span;

        for item in items.iter() {
            let c = item.centre().axis(axis);
            let bi = (((c - lo) * inv) as usize).min(BINS - 1);
            bin_counts[bi] += 1;
            bin_bounds[bi] = bin_bounds[bi].grow_box(item.bounds());
        }

        let mut left_area = [0.0f32; BINS - 1];
        let mut left_count = [0u32; BINS - 1];
        let mut lb = Aabb::empty();
        let mut lc = 0u32;
        for i in 0..(BINS - 1) {
            lc += bin_counts[i];
            lb = lb.grow_box(bin_bounds[i]);
            left_count[i] = lc;
            left_area[i] = lb.area();
        }
        let mut rb = Aabb::empty();
        let mut rc = 0u32;
        for i in (1..BINS).rev() {
            rc += bin_counts[i];
            rb = rb.grow_box(bin_bounds[i]);
            let ln = left_count[i - 1];
            if ln > 0 && rc > 0 {
                let cost = left_area[i - 1] * ln as f32 + rb.area() * rc as f32;
                if cost < best_cost {
                    best_cost = cost;
                    best_axis = axis;
                    best_pos = lo + (i as f32) * (span / BINS as f32);
                }
            }
        }
    }

    if best_cost >= parent_cost {
        let ext = cb.extent();
        best_axis = if ext.x >= ext.y && ext.x >= ext.z { 0 } else if ext.y >= ext.z { 1 } else { 2 };
        if cb.hi.axis(best_axis) - cb.lo.axis(best_axis) <= 1e-6 { return T::halves(count); }
        best_pos = cb.center().axis(best_axis);
    }

    let mut i = 0;
    let mut j = count;
    while i < j {
        if items[i].centre().axis(best_axis) < best_pos {
            i += 1;
        } else {
            j -= 1;
            items.swap(i, j);
        }
    }

    Some(if i == 0 || i == count { count / 2 } else { i })
}

pub(crate) fn subdivide<T: Item>(nodes: &mut Vec<GpuBvhNode>, items: &mut [T], idx: usize, depth: usize) {
    let first = nodes[idx].first as usize;
    let count = nodes[idx].count as usize;
    let node = nodes[idx];
    let Some(left_len) = split_node(&node, &mut items[first..first + count], depth) else { return };

    let left_idx = nodes.len();
    nodes.push(GpuBvhNode::over(first as u32, left_len as u32));
    nodes.push(GpuBvhNode::over((first + left_len) as u32, (count - left_len) as u32));
    nodes[idx].first = left_idx as u32;
    nodes[idx].count = 0;

    update_node_bounds(nodes, items, left_idx);
    update_node_bounds(nodes, items, left_idx + 1);
    subdivide(nodes, items, left_idx, depth + 1);
    subdivide(nodes, items, left_idx + 1, depth + 1);
}

// ---------------- Shapes and placed parts ----------------

/// A mesh in its own millimetres, with its tree.
pub(crate) struct Shape {
    pub(crate) nodes: Vec<GpuBvhNode>,
    pub(crate) tris: Vec<GpuTriangle>,
    /// The same on the card, for as long as a scene there needs it.
    pub(crate) on_card: Mutex<Weak<ShapeHandle>>,
}

impl Shape {
    pub(crate) fn new(mut tris: Vec<GpuTriangle>) -> Self { Self { nodes: build_tree(&mut tris), tris, on_card: Mutex::default() } }

    /// How far the shape reaches along `way`, by its corners: the box of a turned box would be too large.
    fn reach(&self, way: Vec3) -> f32 {
        let most = |n: &GpuBvhNode| {
            let side = |w: f32, lo: f32, hi: f32| w * if w > 0.0 { hi } else { lo };
            side(way.x, n.lo_x, n.hi_x) + side(way.y, n.lo_y, n.hi_y) + side(way.z, n.lo_z, n.hi_z)
        };
        let mut best = f32::NEG_INFINITY;
        let mut open = vec![(most(&self.nodes[0]), 0)];
        while let Some((limit, at)) = open.pop() {
            if limit <= best { continue; }
            let (node, from) = (&self.nodes[at], self.nodes[at].first as usize);
            if node.count > 0 {
                best = self.tris[from..from + node.count as usize].iter().flat_map(GpuTriangle::corners).fold(best, |best, c| best.max(c.dot(way)));
            } else {
                let mut two = [from, from + 1].map(|i| (most(&self.nodes[i]), i));
                if two[0].0 > two[1].0 { two.swap(0, 1); }
                open.extend(two);
            }
        }
        best
    }
}

/// A part of the scene: a shape, where it stands, and its box there.
pub(crate) struct Placed {
    pub(crate) shape: Arc<Shape>,
    /// From the shape's millimetres to the scene's, and back.
    pub(crate) out: Way,
    pub(crate) back: Way,
    /// A floor is not there from below.
    pub(crate) one_sided: bool,
    pub(crate) bounds: Aabb,
}

impl Placed {
    /// A part without a pose stands where its shape was drawn.
    pub(crate) fn new(shape: Arc<Shape>, pose: Option<&[f64; 12]>, one_sided: bool) -> Result<Self, String> {
        let out = pose.unwrap_or(&STILL);
        let back = inverse(out).ok_or("A part's pose is damaged.")?;
        let (out, back) = (out.map(|v| v as f32), back.map(|v| v as f32));
        let mut bounds = Aabb::empty();
        if !shape.nodes.is_empty() {
            let edge = |sign: f32| {
                let at = |row: usize| shape.reach(Vec3::new(out[row], out[row + 1], out[row + 2]).scale(sign)) * sign + out[row + 3];
                Vec3::new(at(0), at(4), at(8))
            };
            bounds = Aabb { lo: edge(-1.0), hi: edge(1.0) };
        }
        Ok(Self { shape, out, back, one_sided, bounds })
    }

    /// The way a pattern reads a place of the scene: `frame` leads from the shape's millimetres into the pattern's.
    pub(crate) fn pattern_frame(&self, frame: &Way, pose: Option<&[f64; 12]>) -> Way {
        pose.and_then(inverse).map_or(*frame, |back| after(&frame.map(f64::from), &back).map(|v| v as f32))
    }

    #[inline(always)]
    pub(crate) fn at(&self, p: Vec3) -> Vec3 { carry(&self.out, p) }

    /// Which way a side faces in the scene, also on a stretched or mirrored part.
    #[inline(always)]
    pub(crate) fn facing(&self, n: Vec3) -> Vec3 {
        let m = &self.back;
        Vec3::new(m[0] * n.x + m[4] * n.y + m[8] * n.z, m[1] * n.x + m[5] * n.y + m[9] * n.z, m[2] * n.x + m[6] * n.y + m[10] * n.z).norm()
    }

    /// The same ray in the shape's millimetres. Its direction keeps the length the pose gives it, so a distance along the
    /// ray is the same number in every part.
    #[inline(always)]
    fn into(&self, r: &Ray) -> Ray { Ray::along(carry(&self.back, r.orig), turn(&self.back, r.dir)) }
}

// ---------------- Rays ----------------

#[derive(Clone, Copy)]
pub(crate) struct Ray {
    pub(crate) orig: Vec3,
    pub(crate) dir: Vec3,
    inv: Vec3,
    axes: [usize; 3],
    slant: [f32; 2],
}

impl Ray {
    #[inline(always)]
    pub(crate) fn new(orig: Vec3, dir: Vec3) -> Self { Self::along(orig, dir.norm()) }

    #[inline(always)]
    fn along(orig: Vec3, d: Vec3) -> Self {
        let inv = Vec3::new(
            if d.x.abs() > 1e-8 { 1.0 / d.x } else { 1e8 },
            if d.y.abs() > 1e-8 { 1.0 / d.y } else { 1e8 },
            if d.z.abs() > 1e-8 { 1.0 / d.z } else { 1e8 },
        );
        // The axis it runs along most, and how far it slants aside: `touch` looks at a triangle along the ray.
        let far = if d.x.abs() > d.y.abs() { if d.x.abs() > d.z.abs() { 0 } else { 2 } } else if d.y.abs() > d.z.abs() { 1 } else { 2 };
        let (aside, up) = ((far + 1) % 3, (far + 2) % 3);
        Self { orig, dir: d, inv, axes: [aside, up, far], slant: [d.axis(aside) / d.axis(far), d.axis(up) / d.axis(far)] }
    }
}

/// What a box is grown by along the ray, so that rounding never cuts off a hit that lies on its wall (PBRT's 2 γ(3)).
const GROW: f32 = 1.000_000_4;
/// A box the ray does not enter.
const MISSED: f32 = f32::INFINITY;

/// How far along the ray a box begins.
#[inline(always)]
fn enters(n: &GpuBvhNode, r: &Ray, t_min: f32, t_max: f32) -> f32 {
    let (x0, x1) = ((n.lo_x - r.orig.x) * r.inv.x, (n.hi_x - r.orig.x) * r.inv.x);
    let (y0, y1) = ((n.lo_y - r.orig.y) * r.inv.y, (n.hi_y - r.orig.y) * r.inv.y);
    let (z0, z1) = ((n.lo_z - r.orig.z) * r.inv.z, (n.hi_z - r.orig.z) * r.inv.z);
    let near = t_min.max(x0.min(x1)).max(y0.min(y1)).max(z0.min(z1));
    let far = t_max.min(x0.max(x1) * GROW).min(y0.max(y1) * GROW).min(z0.max(z1) * GROW);
    if far >= near { near } else { MISSED }
}

#[derive(Clone, Copy)]
pub(crate) struct Hit {
    pub(crate) t: f32,
    pub(crate) point: Vec3,
    pub(crate) normal: Vec3,
    pub(crate) geo_normal: Vec3,
    pub(crate) front_face: bool,
    /// The part, which is also the place of its material.
    pub(crate) part: u32,
}

/// Where along the ray a triangle lies, and its three corners' shares of that place.
#[inline(always)]
fn touch(tri: &GpuTriangle, one_sided: bool, r: &Ray, t_min: f32, t_max: f32) -> Option<(f32, [f32; 3])> {
    let gn = tri.face();
    let dir_dot_gn = r.dir.dot(gn);
    if one_sided && dir_dot_gn >= 0.0 { return None; }
    // Along the ray, each side is one product less another. Two triangles that share a side work out the same two products,
    // so one of them has the ray, or both: none falls through between them (Woop, Benthin and Wald, 2013).
    let flat = |x: f32, y: f32, z: f32| {
        let to = [x - r.orig.x, y - r.orig.y, z - r.orig.z];
        let deep = to[r.axes[2]];
        (to[r.axes[0]] - r.slant[0] * deep, to[r.axes[1]] - r.slant[1] * deep)
    };
    let (a, b, c) = (flat(tri.v0x, tri.v0y, tri.v0z), flat(tri.v1x, tri.v1y, tri.v1z), flat(tri.v2x, tri.v2y, tri.v2z));
    let side = |p: (f32, f32), q: (f32, f32)| p.0 * q.1 - p.1 * q.0;
    let (wa, wb, wc) = (side(c, b), side(a, c), side(b, a));
    if (wa < 0.0 || wb < 0.0 || wc < 0.0) && (wa > 0.0 || wb > 0.0 || wc > 0.0) { return None; }
    let whole = wa + wb + wc;
    if whole == 0.0 { return None; }
    // From the plane, not from the sides: in a needle a metre long and a tenth of a millimetre wide the sides put the
    // hit up to 0.02 mm under the surface, and it then lies in its own shadow.
    let t = Vec3::new(tri.v0x, tri.v0y, tri.v0z).sub(r.orig).dot(gn) / dir_dot_gn;
    (t >= t_min && t <= t_max).then(|| (t, [wa / whole, wb / whole, wc / whole]))
}

/// The deepest both trees go together: `Item::DEEP`, and 16 halvings of the parts below it.
const STACK: usize = 96;

/// The placed parts and the tree over them.
pub(crate) struct World {
    pub(crate) top: Vec<GpuBvhNode>,
    pub(crate) parts: Vec<Placed>,
}

impl World {
    pub(crate) fn new(parts: Vec<Placed>) -> Self {
        let mut spots: Vec<Spot> = parts.iter().enumerate().filter(|(_, p)| !p.shape.nodes.is_empty()).map(|(i, p)| {
            // Carried there and back a corner is a few roundings off.
            let Aabb { lo, hi } = p.bounds;
            let slack = Vec3::splat(1e-6 * lo.neg().max_elem(lo).max_elem(hi.neg().max_elem(hi)).max_comp());
            Spot { part: i as u32, bounds: Aabb { lo: lo.sub(slack), hi: hi.add(slack) } }
        }).collect();
        let mut top = build_tree(&mut spots);
        for leaf in top.iter_mut().filter(|n| n.count > 0) { leaf.first = spots[leaf.first as usize].part; }
        Self { top, parts }
    }

    /// Shows `see` the triangles a ray may meet up to `far`, near boxes first. It says how far to look from then on; None
    /// ends the walk.
    #[inline(always)]
    fn walk<'a>(&'a self, world: &Ray, t_min: f32, mut far: f32, mut see: impl FnMut(u32, &'a Placed, u32, &Ray, f32) -> Option<f32>) {
        let (mut nodes, mut ray, mut at) = (&self.top[..], *world, 0);
        if nodes.is_empty() || enters(&nodes[0], &ray, t_min, far) == MISSED { return; }
        // The part the walk is in, and how high the stack was when it went in.
        let mut inside: Option<(u32, &Placed)> = None;
        let mut before = 0;
        let mut stack = [(0u32, 0.0f32); STACK];
        let mut sp = 0;
        loop {
            let GpuBvhNode { first, count, .. } = nodes[at as usize];
            let next = if count == 0 {
                let on = |i: u32| (i, enters(&nodes[i as usize], &ray, t_min, far));
                let (mut near, mut away) = (on(first), on(first + 1));
                if away.1 < near.1 { (near, away) = (away, near); }
                if away.1 < MISSED && sp < STACK { stack[sp] = away; sp += 1; }
                (near.1 < MISSED).then_some(near.0)
            } else if let Some((part, placed)) = inside {
                for i in first..first + count {
                    let Some(now) = see(part, placed, i, &ray, far) else { return };
                    far = now;
                }
                None
            } else {
                let placed = &self.parts[first as usize];
                let own = placed.into(world);
                (enters(&placed.shape.nodes[0], &own, t_min, far) < MISSED).then(|| {
                    (inside, before, nodes, ray) = (Some((first, placed)), sp, &placed.shape.nodes, own);
                    0
                })
            };
            at = match next {
                Some(at) => at,
                None => loop {
                    if inside.is_some() && sp == before { (inside, nodes, ray) = (None, &self.top, *world); }
                    if sp == 0 { return; }
                    sp -= 1;
                    if stack[sp].1 <= far { break stack[sp].0; }
                },
            };
        }
    }

    /// The first surface a ray meets.
    pub(crate) fn hit(&self, r: &Ray, t_min: f32, t_max: f32) -> Option<Hit> {
        let mut best = None;
        self.walk(r, t_min, t_max, |part, placed, i, ray, far| {
            let Some((t, shares)) = touch(&placed.shape.tris[i as usize], placed.one_sided, ray, t_min, far) else { return Some(far) };
            best = Some((part, i, t, shares));
            Some(t)
        });
        best.map(|(part, i, t, shares)| self.met(r, part, i, t, shares))
    }

    pub(crate) fn blocked(&self, r: &Ray, t_min: f32, t_max: f32) -> bool {
        let mut met = false;
        self.walk(r, t_min, t_max, |_, placed, i, ray, far| {
            met = touch(&placed.shape.tris[i as usize], placed.one_sided, ray, t_min, far).is_some();
            (!met).then_some(far)
        });
        met
    }

    /// Every surface on the way, in no order, until `each` has seen enough.
    pub(crate) fn crossed(&self, r: &Ray, t_min: f32, t_max: f32, mut each: impl FnMut(&Hit) -> bool) {
        self.walk(r, t_min, t_max, |part, placed, i, ray, far| match touch(&placed.shape.tris[i as usize], placed.one_sided, ray, t_min, far) {
            Some((t, shares)) => each(&self.met(r, part, i, t, shares)).then_some(far),
            None => Some(far),
        });
    }

    fn met(&self, world: &Ray, part: u32, i: u32, t: f32, [w, u, v]: [f32; 3]) -> Hit {
        let placed = &self.parts[part as usize];
        let (tri, r) = (&placed.shape.tris[i as usize], placed.into(world));
        let gn = tri.face();
        // On the triangle's plane: along the ray alone the place is off by more the further the ray came.
        let along = r.orig.add(r.dir.scale(t));
        let point = placed.at(along.sub(gn.scale(along.sub(Vec3::new(tri.v0x, tri.v0y, tri.v0z)).dot(gn))));
        let front_face = r.dir.dot(gn) < 0.0;
        let out = placed.facing(gn);
        let geo_normal = if front_face { out } else { out.neg() };
        let smooth = placed.facing(Vec3::new(
            tri.n0x * w + tri.n1x * u + tri.n2x * v,
            tri.n0y * w + tri.n1y * u + tri.n2y * v,
            tri.n0z * w + tri.n1z * u + tri.n2z * v,
        ));
        let normal = if smooth.dot(geo_normal) < 0.0 { smooth.neg() } else { smooth };
        Hit { t, point, normal, geo_normal, front_face, part }
    }
}
