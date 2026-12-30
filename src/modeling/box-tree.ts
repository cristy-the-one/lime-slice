// The closest point of a triangle, and a box tree over many of them, for the ribs, the frames and the picks.

import { add, dist, dot, scale, sub, type Point3 } from "../vec.ts";

type V3 = [number, number, number];

/**
 * The closest point of triangle a, b, c to p, with its barycentric weights (Ericson, Real-Time Collision Detection 5.1.5).
 * NaN when a and b are one point: a nearest search passes such a triangle over.
 */
export function closestOnTriangle<P extends Point3>(p: Point3, a: P, b: P, c: P): { q: P | V3; w: V3 } {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return { q: a, w: [1, 0, 0] };
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return { q: b, w: [0, 1, 0] };
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { q: add(a, scale(ab, v)), w: [1 - v, v, 0] };
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return { q: c, w: [0, 0, 1] };
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { q: add(a, scale(ac, w)), w: [1 - w, 0, w] };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return { q: add(b, scale(sub(c, b), w)), w: [0, 1 - w, w] };
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den;
  const w = vc * den;
  return { q: add(a, add(scale(ab, v), scale(ac, w))), w: [1 - v - w, v, w] };
}

/** The distance from `p` to the triangle a, b, c: to its closest point, inside or on an edge or a corner. */
export const pointTriangleDistance = (p: Point3, a: Point3, b: Point3, c: Point3): number => dist(p, closestOnTriangle(p, a, b, c).q);

/** Squared distance from (px, py, pz) to triangle stored at `pos[off..off+9]`, zero allocations. */
export function triDistSq(px: number, py: number, pz: number, pos: ArrayLike<number>, off: number): number {
  const ax = pos[off]!, ay = pos[off + 1]!, az = pos[off + 2]!;
  const bx = pos[off + 3]!, by = pos[off + 4]!, bz = pos[off + 5]!;
  const cx = pos[off + 6]!, cy = pos[off + 7]!, cz = pos[off + 8]!;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = ax + abx * v - px, dy = ay + aby * v - py, dz = az + abz * v - pz;
    return dx * dx + dy * dy + dz * dz;
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = ax + acx * w - px, dy = ay + acy * w - py, dz = az + acz * w - pz;
    return dx * dx + dy * dy + dz * dz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = bx + (cx - bx) * w - px, dy = by + (cy - by) * w - py, dz = bz + (cz - bz) * w - pz;
    return dx * dx + dy * dy + dz * dz;
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den;
  const w = vc * den;
  const dx = (ax + (abx * v + acx * w)) - px;
  const dy = (ay + (aby * v + acy * w)) - py;
  const dz = (az + (abz * v + acz * w)) - pz;
  return dx * dx + dy * dy + dz * dz;
}

/** In-place median partition of `order[from..to)` around `target` by `(centre[id * 3 + axis], id)`. */
function nthElement(order: Int32Array, centre: Float64Array, from: number, to: number, target: number, axis: number) {
  let lo = from;
  let hi = to - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // Median-of-three pivot selection.
    const a = order[lo]!, b = order[mid]!, c = order[hi]!;
    const ca = centre[a * 3 + axis]!, cb = centre[b * 3 + axis]!, cc = centre[c * 3 + axis]!;
    const ab = ca < cb || (ca === cb && a < b);
    const bc = cb < cc || (cb === cc && b < c);
    const ac = ca < cc || (ca === cc && a < c);
    const pivIdx = ab ? (bc ? mid : ac ? hi : lo) : (ac ? lo : bc ? hi : mid);
    const piv = order[pivIdx]!;
    const cpiv = centre[piv * 3 + axis]!;
    order[pivIdx] = order[hi]!;
    order[hi] = piv;
    let store = lo;
    for (let i = lo; i < hi; i += 1) {
      const x = order[i]!;
      const cx = centre[x * 3 + axis]!;
      if (cx < cpiv || (cx === cpiv && x < piv)) {
        order[i] = order[store]!;
        order[store] = x;
        store += 1;
      }
    }
    order[hi] = order[store]!;
    order[store] = piv;
    if (store === target) return;
    if (store < target) lo = store + 1;
    else hi = store - 1;
  }
}

/** A box tree over primitives given by their boxes; nearest-by-distance and box-overlap queries. */
export class BoxTree {
  private readonly order: Int32Array;
  private readonly box: Float64Array;
  private readonly kids: Int32Array;
  private readonly range: Int32Array;
  private readonly nodes: number;
  private readonly stack = new Int32Array(128);

  constructor(lo: ArrayLike<number>, hi: ArrayLike<number>, n: number) {
    this.order = new Int32Array(n);
    for (let i = 0; i < n; i += 1) this.order[i] = i;
    const cap = Math.max(1, n * 2);
    const box = new Float64Array(cap * 6);
    const kids = new Int32Array(cap * 2);
    const range = new Int32Array(cap * 2);
    let nodes = 0;
    const centre = new Float64Array(n * 3);
    for (let i = 0; i < n * 3; i += 1) centre[i] = (lo[i]! + hi[i]!) * 0.5;
    const order = this.order;
    const build = (from: number, to: number): number => {
      const id = nodes;
      nodes += 1;
      range[id * 2] = from;
      range[id * 2 + 1] = to;
      kids[id * 2] = -1;
      kids[id * 2 + 1] = -1;
      let lx = Infinity, ly = Infinity, lz = Infinity;
      let hx = -Infinity, hy = -Infinity, hz = -Infinity;
      for (let i = from; i < to; i += 1) {
        const p3 = order[i]! * 3;
        const x0 = lo[p3]!, y0 = lo[p3 + 1]!, z0 = lo[p3 + 2]!;
        const x1 = hi[p3]!, y1 = hi[p3 + 1]!, z1 = hi[p3 + 2]!;
        if (x0 < lx) lx = x0;
        if (y0 < ly) ly = y0;
        if (z0 < lz) lz = z0;
        if (x1 > hx) hx = x1;
        if (y1 > hy) hy = y1;
        if (z1 > hz) hz = z1;
      }
      const b6 = id * 6;
      box[b6] = lx; box[b6 + 1] = ly; box[b6 + 2] = lz;
      box[b6 + 3] = hx; box[b6 + 4] = hy; box[b6 + 5] = hz;
      if (to - from <= 4) return id;
      const sx = hx - lx, sy = hy - ly, sz = hz - lz;
      const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
      const mid = (from + to) >> 1;
      nthElement(order, centre, from, to, mid, axis);
      const left = build(from, mid);
      const right = build(mid, to);
      kids[id * 2] = left;
      kids[id * 2 + 1] = right;
      return id;
    };
    if (n > 0) build(0, n);
    this.nodes = nodes;
    this.box = box.subarray(0, nodes * 6);
    this.kids = kids.subarray(0, nodes * 2);
    this.range = range.subarray(0, nodes * 2);
  }

  private gapSq(node: number, px: number, py: number, pz: number): number {
    const b = node * 6;
    const box = this.box;
    const lx = box[b]!, ly = box[b + 1]!, lz = box[b + 2]!;
    const hx = box[b + 3]!, hy = box[b + 4]!, hz = box[b + 5]!;
    const dx = px < lx ? lx - px : px > hx ? px - hx : 0;
    const dy = py < ly ? ly - py : py > hy ? py - hy : 0;
    const dz = pz < lz ? lz - pz : pz > hz ? pz - hz : 0;
    return dx * dx + dy * dy + dz * dz;
  }

  /** The primitive nearest (px, py, pz) by squared distance `measureSq`, within `farSq`; ties go to the lower index. */
  nearestSq(px: number, py: number, pz: number, farSq: number, measureSq: (i: number) => number): { i: number; dSq: number } | null {
    if (this.nodes === 0) return null;
    let bestSq = farSq;
    let bi = -1;
    const stack = this.stack;
    let sp = 1;
    stack[0] = 0;
    const kids = this.kids;
    const range = this.range;
    const order = this.order;
    while (sp > 0) {
      const node = stack[--sp]!;
      if (this.gapSq(node, px, py, pz) > bestSq) continue;
      const left = kids[node * 2]!;
      if (left >= 0) {
        const right = kids[node * 2 + 1]!;
        const gl = this.gapSq(left, px, py, pz);
        const gr = this.gapSq(right, px, py, pz);
        if (gl <= gr) {
          if (gr <= bestSq) stack[sp++] = right;
          if (gl <= bestSq) stack[sp++] = left;
        } else {
          if (gl <= bestSq) stack[sp++] = left;
          if (gr <= bestSq) stack[sp++] = right;
        }
        continue;
      }
      const from = range[node * 2]!;
      const to = range[node * 2 + 1]!;
      for (let i = from; i < to; i += 1) {
        const prim = order[i]!;
        const dSq = measureSq(prim);
        if (dSq < bestSq || (dSq === bestSq && bi >= 0 && prim < bi) || (dSq <= bestSq && bi < 0 && Number.isFinite(dSq))) {
          bestSq = dSq;
          bi = prim;
        }
      }
    }
    return bi >= 0 ? { i: bi, dSq: bestSq } : null;
  }

  /** The primitive nearest p by `measure` (Infinity skips one), within `far`; ties go to the lower index. */
  nearest(p: V3, far: number, measure: (i: number) => number): { i: number; d: number } | null {
    const farSq = Number.isFinite(far) ? far * far : Infinity;
    const hit = this.nearestSq(p[0], p[1], p[2], farSq, (i) => {
      const d = measure(i);
      return Number.isFinite(d) ? d * d : Infinity;
    });
    return hit ? { i: hit.i, d: Math.sqrt(hit.dSq) } : null;
  }

  /** Every primitive whose box meets [lo, hi]. */
  overlap(lo: V3, hi: V3, visit: (i: number) => void) {
    const lx = lo[0], ly = lo[1], lz = lo[2];
    const hx = hi[0], hy = hi[1], hz = hi[2];
    const box = this.box;
    this.walk((node) => {
      const b = node * 6;
      return !(box[b]! > hx || box[b + 3]! < lx || box[b + 1]! > hy || box[b + 4]! < ly || box[b + 2]! > hz || box[b + 5]! < lz);
    }, visit);
  }

  /** Every primitive in a leaf whose box comes within `radius` of p. */
  within(p: V3, radius: number, visit: (i: number) => void) {
    const farSq = radius * radius;
    this.walk((node) => !(this.gapSq(node, p[0], p[1], p[2]) > farSq), visit);
  }

  private walk(enters: (node: number) => boolean, visit: (i: number) => void) {
    if (this.nodes === 0) return;
    const { kids, range, order } = this;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (!enters(node)) continue;
      const left = kids[node * 2]!;
      if (left >= 0) {
        stack.push(kids[node * 2 + 1]!, left);
        continue;
      }
      const to = range[node * 2 + 1]!;
      for (let i = range[node * 2]!; i < to; i += 1) visit(order[i]!);
    }
  }
}

/** A box tree over what `pos` lists: `points` corners to each, three numbers to a corner. */
export function boxTreeOf(pos: ArrayLike<number>, points: number): BoxTree {
  const n = Math.floor(pos.length / (points * 3));
  const lo = new Float64Array(n * 3).fill(Infinity);
  const hi = new Float64Array(n * 3).fill(-Infinity);
  for (let i = 0, at = 0; i < n * 3; i += 3) {
    for (let corner = 0; corner < points; corner += 1) {
      for (let k = i; k < i + 3; k += 1, at += 1) {
        const v = pos[at]!;
        if (v < lo[k]!) lo[k] = v;
        if (v > hi[k]!) hi[k] = v;
      }
    }
  }
  return new BoxTree(lo, hi, n);
}
