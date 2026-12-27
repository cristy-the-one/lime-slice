/**
 * Interference between two parts at their assembled poses, the cheap pass (docs/plan-assemblies.md, section 6).
 *
 * Boxes first: two parts whose posed boxes do not meet are `clear`. Then triangles: a tree of boxes over each part's
 * own triangles is built once per mesh and reused for every pose. One part's triangles are taken into the other's
 * frame by the relative pose and tested against the triangles of the tree they overlap. A pair crosses only when each
 * triangle straddles the other's plane by more than a tolerance, and the two cut lines overlap by more than it too: a
 * face resting on a face, or an edge resting on one, is a `touch`, which is what a hook sitting on a rim does.
 *
 * With no crossing triangle, one part may still sit wholly inside the other; a ray from one of its corners says so,
 * and the answer is a `touch` with `nested`. The exact pass (a common volume through Open CASCADE) settles both.
 *
 * This pass's `touch` means only that the boxes meet and nothing crosses: two parts whose boxes overlap may still be
 * far apart. Callers here act on crossings alone. `model_check {interference}` reports a touch to a person, so it also
 * measures the meshes' least distance (`meshDistance` in src/contact.ts) and calls a pair farther apart than its
 * tolerance clear (mcp/session/model.ts `meshInterference`).
 */
import { applyPose, boxUnder, inversePose, posedBounds, thenPose, type Affine } from "./model-space.ts";

export type Verdict = "clear" | "touch" | "crossing";

export interface PairResult {
  verdict: Verdict;
  /** One part lies wholly inside the other: they share volume, though no triangles cross. */
  nested?: boolean;
  /** A point on the first crossing found, in model space. */
  at?: [number, number, number];
}

/** Distances under this, in mm, count as contact, not as crossing: kernel meshes put coincident faces this close. */
export const CONTACT_MM = 1e-3;

/**
 * The kernel meshes every face to within 0.05 mm of its surface (`CHORD` in mcp/session/shared.ts). Two faces that
 * touch in the solids, an axle in a hole of its own radius, can overlap by that much in their meshes when the meshes
 * do not line up (an arbor turned part of a segment). Passed as `toleranceMm`, overlap up to this depth is contact.
 */
export const MESH_TOLERANCE_MM = 0.05;

/** How the mesh pass reads contact: overlap up to `toleranceMm` deep is a touch. Default `CONTACT_MM`. */
export interface InterferenceOptions {
  toleranceMm?: number;
  /** Only whether the surfaces cross: a part inside another, or a pin wider than its flush hole, is then a `touch`. */
  surfacesOnly?: boolean;
  /**
   * Asked of each two triangles that cross, `t` of the part with fewer and `u` of the other, both in that other part's
   * frame, and a point on their crossing: whether it counts. Without it every one does (`crossesDeep` in src/contact.ts).
   */
  counts?: (t: Triangle, u: Triangle, at: V) => boolean;
}

/**
 * D11. A common volume under 0.01 mm³, or under a millionth of the smaller part's volume, is a touch: the kernel can
 * report a sliver where two faces coincide.
 */
export const SLIVER_MM3 = 0.01;
export const SLIVER_SHARE = 1e-6;

/** The volume a closed triangle soup encloses, mm³, by the divergence theorem. */
export function meshVolume(positions: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const ax = positions[i]!, ay = positions[i + 1]!, az = positions[i + 2]!;
    const bx = positions[i + 3]!, by = positions[i + 4]!, bz = positions[i + 5]!;
    const cx = positions[i + 6]!, cy = positions[i + 7]!, cz = positions[i + 8]!;
    sum += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(sum) / 6;
}

/** The exact pass's answer for a common volume between parts of `volumes`. */
export function exactVerdict(commonMm3: number, volumes: [number, number]): "touch" | "crossing" {
  const smaller = Math.min(Math.abs(volumes[0]), Math.abs(volumes[1]));
  return commonMm3 < SLIVER_MM3 || commonMm3 < SLIVER_SHARE * smaller ? "touch" : "crossing";
}

interface Tree {
  positions: Float32Array;
  /** Per node: min x y z, max x y z. */
  boxes: Float64Array;
  /** Per node: its two children, or -1 for a leaf; a node's triangles are [start, end) in `order`. */
  left: Int32Array;
  right: Int32Array;
  start: Int32Array;
  end: Int32Array;
  order: Int32Array;
  nodes: number;
}

const LEAF = 4;
const trees = new WeakMap<Float32Array, Tree>();

/** Sort in place using one scratch array for the whole tree. Equal centres keep the previous
 * axis's order: contact and interference can report the first of several equally good hits. */
function sortCentres(order: Int32Array, scratch: Int32Array, centre: Float64Array, axis: number, from: number, to: number): void {
  if (to - from <= 16) {
    for (let i = from + 1; i < to; i++) {
      const t = order[i]!, key = centre[t * 3 + axis]!;
      let j = i;
      while (j > from && centre[order[j - 1]! * 3 + axis]! > key) {
        order[j] = order[j - 1]!;
        j--;
      }
      order[j] = t;
    }
    return;
  }
  const mid = (from + to) >> 1;
  sortCentres(order, scratch, centre, axis, from, mid);
  sortCentres(order, scratch, centre, axis, mid, to);
  if (centre[order[mid - 1]! * 3 + axis]! <= centre[order[mid]! * 3 + axis]!) return;
  // Only the left run needs a copy. The unread right run cannot be overwritten.
  for (let i = from; i < mid; i++) scratch[i] = order[i]!;
  let left = from, right = mid;
  for (let i = from; left < mid; i++) {
    order[i] = right < to && centre[order[right]! * 3 + axis]! < centre[scratch[left]! * 3 + axis]!
      ? order[right++]! : scratch[left++]!;
  }
}

/** The box tree over a triangle soup's own triangles, built once per array. */
export function treeOf(positions: Float32Array): Tree {
  const known = trees.get(positions);
  if (known) return known;
  const count = Math.floor(positions.length / 9);
  const order = new Int32Array(count);
  const centre = new Float64Array(count * 3);
  for (let t = 0; t < count; t += 1) {
    order[t] = t;
    for (let a = 0; a < 3; a += 1) centre[t * 3 + a] = (positions[t * 9 + a]! + positions[t * 9 + 3 + a]! + positions[t * 9 + 6 + a]!) / 3;
  }
  // Median splits give a full level of equal-sized runs (within one triangle). Only
  // the runs with LEAF + 1 or more triangles split once more. Each split adds two nodes.
  const runs = 2 ** Math.floor(Math.log2(Math.max(1, count / LEAF)));
  const extra = Math.min(runs, Math.max(0, count - runs * LEAF));
  const most = 2 * (runs + extra) - 1;
  const scratch = new Int32Array(count);
  const boxes = new Float64Array(most * 6);
  const left = new Int32Array(most).fill(-1);
  const right = new Int32Array(most).fill(-1);
  const start = new Int32Array(most);
  const end = new Int32Array(most);
  let nodes = 0;
  const build = (from: number, to: number): number => {
    const node = nodes;
    nodes += 1;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = from; i < to; i += 1) {
      const t = order[i]! * 9;
      for (let v = 0; v < 9; v += 3) {
        const x = positions[t + v]!, y = positions[t + v + 1]!, z = positions[t + v + 2]!;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (z < z0) z0 = z;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
        if (z > z1) z1 = z;
      }
    }
    const at = node * 6;
    boxes[at] = x0; boxes[at + 1] = y0; boxes[at + 2] = z0;
    boxes[at + 3] = x1; boxes[at + 4] = y1; boxes[at + 5] = z1;
    start[node] = from;
    end[node] = to;
    if (to - from <= LEAF) return node;
    const axis = x1 - x0 >= y1 - y0 && x1 - x0 >= z1 - z0 ? 0 : y1 - y0 >= z1 - z0 ? 1 : 2;
    sortCentres(order, scratch, centre, axis, from, to);
    const mid = (from + to) >> 1;
    left[node] = build(from, mid);
    right[node] = build(mid, to);
    return node;
  };
  if (count > 0) build(0, count);
  const tree = { positions, boxes, left, right, start, end, order, nodes };
  trees.set(positions, tree);
  return tree;
}

type V = [number, number, number];
export type Triangle = [V, V, V];

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Signed distances of `p`, `q`, `r` to the plane of `a`, `b`, `c`. Null for a degenerate triangle. */
function distances(a: V, b: V, c: V, p: V, q: V, r: V): [number, number, number] | null {
  const n = cross(sub(b, a), sub(c, a));
  const length = Math.hypot(n[0], n[1], n[2]);
  if (length < 1e-12) return null;
  const k = dot(n, a);
  return [(dot(n, p) - k) / length, (dot(n, q) - k) / length, (dot(n, r) - k) / length];
}

const straddles = (d: [number, number, number], tolerance: number) => Math.min(d[0], d[1], d[2]) < -tolerance && Math.max(d[0], d[1], d[2]) > tolerance;

/** Where triangle `t`, with distances `d` to the other plane, crosses that plane, as an interval along `dir`. */
function span(t: [V, V, V], d: [number, number, number], dir: V): [number, number] {
  const values: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    const di = d[i]!, dj = d[j]!;
    if ((di < 0 && dj > 0) || (di > 0 && dj < 0)) {
      const s = di / (di - dj);
      const p: V = [t[i]![0] + (t[j]![0] - t[i]![0]) * s, t[i]![1] + (t[j]![1] - t[i]![1]) * s, t[i]![2] + (t[j]![2] - t[i]![2]) * s];
      values.push(dot(p, dir));
    } else if (di === 0) values.push(dot(t[i]!, dir));
  }
  return [Math.min(...values), Math.max(...values)];
}

/**
 * Whether two triangles cross each other properly: each passes more than `tolerance` mm through the other's plane
 * (both ways), and the cut lines overlap. The point returned is on the line where the two planes cut, at the middle of
 * the overlap.
 */
export function trianglesCross(t: [V, V, V], u: [V, V, V], tolerance = CONTACT_MM): V | null {
  const du = distances(u[0], u[1], u[2], t[0], t[1], t[2]);
  if (!du || !straddles(du, tolerance)) return null;
  const dt = distances(t[0], t[1], t[2], u[0], u[1], u[2]);
  if (!dt || !straddles(dt, tolerance)) return null;
  const nt = cross(sub(t[1], t[0]), sub(t[2], t[0]));
  const nu = cross(sub(u[1], u[0]), sub(u[2], u[0]));
  const dir = cross(nt, nu);
  const length = Math.hypot(dir[0], dir[1], dir[2]);
  if (length < 1e-12) return null;
  const unit: V = [dir[0] / length, dir[1] / length, dir[2] / length];
  const a = span(t, du, unit);
  const b = span(u, dt, unit);
  const lo = Math.max(a[0], b[0]);
  const hi = Math.min(a[1], b[1]);
  if (hi - lo <= CONTACT_MM) return null;
  const mid = (lo + hi) / 2;
  // A point on both planes: (kt (nu × dir) + ku (dir × nt)) / |dir|², then slid along the line to the middle.
  const kt = dot(nt, t[0]), ku = dot(nu, u[0]), a2 = length * length;
  const left = cross(nu, dir), right = cross(dir, nt);
  const on: V = [(kt * left[0] + ku * right[0]) / a2, (kt * left[1] + ku * right[1]) / a2, (kt * left[2] + ku * right[2]) / a2];
  const slide = mid - dot(on, unit);
  return [on[0] + unit[0] * slide, on[1] + unit[1] * slide, on[2] + unit[2] * slide];
}

function triangle(positions: Float32Array, t: number, pose?: Affine): [V, V, V] {
  const o = t * 9;
  const v = (k: number): V => {
    const p: V = [positions[o + k]!, positions[o + k + 1]!, positions[o + k + 2]!];
    return pose ? applyPose(pose, p) : p;
  };
  return [v(0), v(3), v(6)];
}

const boxesMeet = (b: Float64Array, n: number, lo: V, hi: V) =>
  b[n * 6]! <= hi[0] + CONTACT_MM && b[n * 6 + 3]! >= lo[0] - CONTACT_MM && b[n * 6 + 1]! <= hi[1] + CONTACT_MM && b[n * 6 + 4]! >= lo[1] - CONTACT_MM && b[n * 6 + 2]! <= hi[2] + CONTACT_MM && b[n * 6 + 5]! >= lo[2] - CONTACT_MM;

/** Whether `point` (in the tree's frame) is inside the closed mesh, by the parity of a ray's hits. */
export function inside(tree: Tree, point: V): boolean {
  if (tree.nodes === 0 || !boxesMeet(tree.boxes, 0, point, point)) return false;
  // A slanted ray, so it does not run along the edges and faces of a part drawn on the axes.
  const dir: V = [0.5773, 0.5774, 0.5775];
  let hits = 0;
  const visit = (n: number) => {
    const b = tree.boxes;
    // Slab test of the ray against the node's box.
    let t0 = 0, t1 = Infinity;
    for (let a = 0; a < 3; a += 1) {
      const inv = 1 / dir[a]!;
      let near = (b[n * 6 + a]! - point[a]!) * inv;
      let far = (b[n * 6 + 3 + a]! - point[a]!) * inv;
      if (near > far) [near, far] = [far, near];
      t0 = Math.max(t0, near);
      t1 = Math.min(t1, far);
      if (t0 > t1) return;
    }
    if (tree.left[n]! >= 0) {
      visit(tree.left[n]!);
      visit(tree.right[n]!);
      return;
    }
    for (let i = tree.start[n]!; i < tree.end[n]!; i += 1) {
      const [p, q, r] = triangle(tree.positions, tree.order[i]!);
      const e1 = sub(q, p);
      const e2 = sub(r, p);
      const h = cross(dir, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-12) continue;
      const s = sub(point, p);
      const u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const qv = cross(s, e1);
      const v = dot(dir, qv) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot(e2, qv) / det > 1e-9) hits += 1;
    }
  };
  visit(0);
  return hits % 2 === 1;
}

/** How far inside its own face a sample point sits, in mm: past contact, short of any wall a print could hold. */
const SAMPLE_DEPTH_MM = 0.01;
const SAMPLES = 96;

/** Whether a box meets a leaf of the tree: the parts of a mesh, not only the room it takes up. */
function meetsLeaf(tree: Tree, lo: V, hi: V): boolean {
  const stack = [0];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (!boxesMeet(tree.boxes, n, lo, hi)) continue;
    if (tree.left[n]! < 0) return true;
    stack.push(tree.left[n]!, tree.right[n]!);
  }
  return false;
}

/**
 * The triangles of `small` that can meet one of `large`'s, in mesh order: those whose boxes, taken into `large`'s frame
 * by `into`, meet a leaf of its tree. Found from the top of `small`'s own tree, so a part that only stands near another,
 * or one far larger than what it touches, is not read triangle by triangle.
 */
function reaching(small: Tree, into: Affine, large: Tree): number[] {
  const out: number[] = [];
  const stack = small.nodes > 0 ? [0] : [];
  while (stack.length > 0) {
    const n = stack.pop()!, at = n * 6, b = small.boxes;
    const box = boxUnder({ min: [b[at]!, b[at + 1]!, b[at + 2]!], max: [b[at + 3]!, b[at + 4]!, b[at + 5]!] }, into);
    if (!meetsLeaf(large, box.min, box.max)) continue;
    if (small.left[n]! >= 0) stack.push(small.left[n]!, small.right[n]!);
    else for (let i = small.start[n]!; i < small.end[n]!; i += 1) out.push(small.order[i]!);
  }
  return out.sort((a, b) => a - b);
}

const samples = new WeakMap<Float32Array, Map<number, V[]>>();

/**
 * Up to 96 points of a mesh, each `depthMm` inside one of its faces. A face whose two sides both test outside its own
 * part (an open mesh) gives no point. They stay the same wherever the part stands, so they are found once a mesh.
 */
function samplePoints(positions: Float32Array, depthMm: number): V[] {
  let byDepth = samples.get(positions);
  if (!byDepth) samples.set(positions, byDepth = new Map());
  const known = byDepth.get(depthMm);
  if (known) return known;
  const own = treeOf(positions);
  const triangles = Math.floor(positions.length / 9);
  const step = Math.max(1, Math.floor(triangles / SAMPLES));
  const out: V[] = [];
  for (let t = 0; t < triangles; t += step) {
    const [p, q, r] = triangle(positions, t);
    const n = cross(sub(q, p), sub(r, p));
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length < 1e-12) continue;
    const c: V = [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3];
    const k = depthMm / length;
    const back: V = [c[0] - n[0] * k, c[1] - n[1] * k, c[2] - n[2] * k];
    const front: V = [c[0] + n[0] * k, c[1] + n[1] * k, c[2] + n[2] * k];
    const within = inside(own, back) ? back : inside(own, front) ? front : null;
    if (within) out.push(within);
  }
  byDepth.set(depthMm, out);
  return out;
}

/** How many of `part`'s sample points lie inside `host`, with the first such point in model space. */
function sharedPoints(part: { positions: Float32Array; pose: Affine }, host: { positions: Float32Array; pose: Affine }, depthMm = SAMPLE_DEPTH_MM): { tested: number; hits: number; at?: V } {
  const other = treeOf(host.positions);
  const toHost = thenPose(part.pose, inversePose(host.pose));
  const points = samplePoints(part.positions, depthMm);
  let hits = 0;
  let at: V | undefined;
  for (const point of points) {
    const there = applyPose(toHost, point);
    if (!inside(other, there)) continue;
    hits += 1;
    at ??= applyPose(host.pose, there);
  }
  return { tested: points.length, hits, ...(at ? { at } : {}) };
}

/**
 * Two parts, each a triangle soup in its own frame and a pose into model space. Clear, touch (nested or not), or
 * crossing, with a point on the first crossing. `options.toleranceMm` (default `CONTACT_MM`) is how deep the meshes may
 * overlap and still touch: two triangles must each pass more than it through the other, and the points that test for
 * one part inside the other sit that much deeper than `SAMPLE_DEPTH_MM` inside their own faces.
 */
export function interference(a: { positions: Float32Array; pose: Affine }, b: { positions: Float32Array; pose: Affine }, options: InterferenceOptions = {}): PairResult {
  const tolerance = options.toleranceMm !== undefined && Number.isFinite(options.toleranceMm) && options.toleranceMm > CONTACT_MM ? options.toleranceMm : CONTACT_MM;
  const depth = tolerance > CONTACT_MM ? tolerance + SAMPLE_DEPTH_MM : SAMPLE_DEPTH_MM;
  const boxA = posedBounds(a.positions, a.pose);
  const boxB = posedBounds(b.positions, b.pose);
  if (!boxA || !boxB) return { verdict: "clear" };
  for (let k = 0; k < 3; k += 1) {
    if (boxA.min[k]! > boxB.max[k]! + CONTACT_MM || boxB.min[k]! > boxA.max[k]! + CONTACT_MM) return { verdict: "clear" };
  }
  // The tree is over the part with more triangles; the other's triangles come into its frame.
  const [small, large] = a.positions.length <= b.positions.length ? [a, b] : [b, a];
  const tree = treeOf(large.positions);
  const into = thenPose(small.pose, inversePose(large.pose));
  for (const s of reaching(treeOf(small.positions), into, tree)) {
    const t = triangle(small.positions, s, into);
    const lo: V = [Math.min(t[0][0], t[1][0], t[2][0]), Math.min(t[0][1], t[1][1], t[2][1]), Math.min(t[0][2], t[1][2], t[2][2])];
    const hi: V = [Math.max(t[0][0], t[1][0], t[2][0]), Math.max(t[0][1], t[1][1], t[2][1]), Math.max(t[0][2], t[1][2], t[2][2])];
    // The plane of `t`, for the triangles that lie to one side of it: nearly all of them, and they need no more than this.
    const normal = cross(sub(t[1], t[0]), sub(t[2], t[0])), level = dot(normal, t[0]);
    const past = tolerance * Math.hypot(normal[0], normal[1], normal[2]) * (1 - 1e-9);
    const oneSide = (o: number): boolean => {
      const p = tree.positions;
      const a = normal[0] * p[o]! + normal[1] * p[o + 1]! + normal[2] * p[o + 2]! - level;
      const b = normal[0] * p[o + 3]! + normal[1] * p[o + 4]! + normal[2] * p[o + 5]! - level;
      const c = normal[0] * p[o + 6]! + normal[1] * p[o + 7]! + normal[2] * p[o + 8]! - level;
      return Math.min(a, b, c) >= -past || Math.max(a, b, c) <= past;
    };
    const stack = [0];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (!boxesMeet(tree.boxes, n, lo, hi)) continue;
      if (tree.left[n]! >= 0) {
        stack.push(tree.left[n]!, tree.right[n]!);
        continue;
      }
      for (let i = tree.start[n]!; i < tree.end[n]!; i += 1) {
        if (oneSide(tree.order[i]! * 9)) continue;
        const u = triangle(tree.positions, tree.order[i]!), hit = trianglesCross(t, u, tolerance);
        if (hit && (!options.counts || options.counts(t, u, hit))) return { verdict: "crossing", at: applyPose(large.pose, hit) };
      }
    }
  }
  if (options.surfacesOnly) return { verdict: "touch" };
  // No surface crosses another, yet the parts may still share volume: one wholly inside the other, or a pin wider than
  // its hole whose ends sit flush with the faces around it. Points just inside each part, beside its own faces, say so.
  const smallIn = sharedPoints(small, large, depth);
  if (smallIn.tested > 0 && smallIn.hits === smallIn.tested) return { verdict: "touch", nested: true };
  const largeIn = sharedPoints(large, small, depth);
  if (largeIn.tested > 0 && largeIn.hits === largeIn.tested) return { verdict: "touch", nested: true };
  const at = smallIn.at ?? largeIn.at;
  return at ? { verdict: "crossing", at } : { verdict: "touch" };
}
