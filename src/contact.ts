/**
 * Contact in poses (docs/plan-contact-poses.md): drive one joint from where it stands until a part it moves first
 * touches another, as a pose solve. Shared by the window (animation reads) and the MCP server; no DOM, no kernel.
 *
 * Contact is the mesh pass's (`interference`, src/interference.ts) on the triangles each part holds in its own frame.
 * The search is conservative advancement: each pose moves no point of the moving parts farther than the least distance
 * between them and the parts they may touch (`meshDistance`), with a floor of FLOOR_MM of travel, so it cannot step over
 * a part and has no step to choose. The first pose that crosses is bisected against the last that did not, to the
 * tolerance in mm of travel. Every pose is made from the assembly as given, so the same question gives the same answer.
 */
import { bodyOf, jointAt, solveAssembly, type Assembly, type PoseOf } from "./assembly.ts";
import { trainTurn, type Turned } from "./gear-train.ts";
import { inside, interference, treeOf, type Triangle } from "./interference.ts";
import { boundsOf } from "./mesh-place.ts";
import { applyPose, inversePose, poseScale, thenPose, type Affine } from "./model-space.ts";

type V = [number, number, number];

/** The clearance a contact answer leaves at most, by default, mm. */
export const CONTACT_TOLERANCE_MM = 0.01;
/** Tighter than this the mesh pass's own 0.001 mm contact band decides, not the search. */
export const MIN_TOLERANCE_MM = 0.002;
export const MAX_TOLERANCE_MM = 1;
/** The least travel of one search step, mm: only a feature thinner than this across its motion can be stepped over. */
export const FLOOR_MM = 0.05;
/** A search that needs more poses than this is refused. */
export const MAX_EVALUATIONS = 5000;
/** The point speed is measured at the start of each step; a motion whose speed changes along the turn (a planet) gets this margin. */
const SPEED_MARGIN = 1.1;
/** Default range: degrees for a hinge. A slide's default is its limit. */
export const DEFAULT_MAX_DEG = 360;
export const MAX_RANGE_DEG = 3600;
export const MAX_RANGE_MM = 10000;

/**
 * A part's triangles in its own part frame, as the animation export takes them. `chordMm`: the chord tolerance the
 * kernel meshed a solid at, so each facet of a curved face lies within that of the true face (inside a convex face,
 * outside a concave one). Absent or 0: the mesh is the part itself (an STL), and no margin is kept.
 */
export interface ContactPart { object: string; positions: Float32Array; chordMm?: number }
export interface Placed { positions: Float32Array; pose: Affine }

// --- Curved faces in a kernel mesh (docs/plan-contact-poses.md section 6).

/**
 * Two facets that share an edge lie on one curved face when the far corner of one stands off the other's plane by more
 * than this, mm (float noise on a flat face is far under it), and their normals differ by less than CURVED_MAX_RAD.
 */
export const CURVED_MIN_MM = 1e-3;
/** The kernel meshes with half a radian between neighbouring facets on a curved face; a sharper fold is a real edge. */
export const CURVED_MAX_RAD = 0.6;
const curvedKept = new WeakMap<Float32Array, Uint8Array>();

/**
 * Per triangle, 1 where the true face may differ from the facet: a facet of a curved face (it and an edge neighbour
 * fold by a little), or a facet that shares a corner with one (a flat cap whose rim is a chord of the true circle).
 * Flat faces meeting at real edges are 0, so a box is all 0. Kept per array.
 */
export function curvedTriangles(positions: Float32Array): Uint8Array {
  const kept = curvedKept.get(positions);
  if (kept) return kept;
  const count = Math.floor(positions.length / 9);
  const flags = new Uint8Array(count);
  const ids = new Map<string, number>();
  const vertex = new Int32Array(count * 3);
  for (let t = 0; t < count; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const o = t * 9 + k * 3;
      const key = `${positions[o]},${positions[o + 1]},${positions[o + 2]}`;
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      vertex[t * 3 + k] = id;
    }
  }
  const point = (t: number, k: number): V => { const o = t * 9 + k * 3; return [positions[o]!, positions[o + 1]!, positions[o + 2]!]; };
  const normals = new Float64Array(count * 3);
  for (let t = 0; t < count; t += 1) {
    const a = point(t, 0), n = cross(sub(point(t, 1), a), sub(point(t, 2), a)), l = Math.hypot(n[0], n[1], n[2]);
    if (l > 1e-12) normals.set([n[0] / l, n[1] / l, n[2] / l], t * 3);
  }
  const edges = new Map<number, number[]>();
  const vertices = ids.size;
  for (let t = 0; t < count; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const p = vertex[t * 3 + k]!, q = vertex[t * 3 + ((k + 1) % 3)]!;
      if (p === q) continue;
      const key = Math.min(p, q) * vertices + Math.max(p, q);
      const list = edges.get(key);
      if (list) list.push(t * 3 + ((k + 2) % 3)); else edges.set(key, [t * 3 + ((k + 2) % 3)]);
    }
  }
  const cosMax = Math.cos(CURVED_MAX_RAD);
  const curved = new Uint8Array(count);
  for (const list of edges.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const t = Math.floor(list[i]! / 3), u = Math.floor(list[j]! / 3);
        const nt: V = [normals[t * 3]!, normals[t * 3 + 1]!, normals[t * 3 + 2]!], nu: V = [normals[u * 3]!, normals[u * 3 + 1]!, normals[u * 3 + 2]!];
        if (dot(nt, nt) === 0 || dot(nu, nu) === 0 || dot(nt, nu) < cosMax) continue;
        // The far corner of each, off the other's plane.
        const off = Math.max(Math.abs(dot(nt, sub(point(u, list[j]! % 3), point(t, 0)))), Math.abs(dot(nu, sub(point(t, list[i]! % 3), point(u, 0)))));
        if (off > CURVED_MIN_MM) { curved[t] = 1; curved[u] = 1; }
      }
    }
  }
  const near = new Uint8Array(vertices);
  for (let t = 0; t < count; t += 1) if (curved[t]) for (let k = 0; k < 3; k += 1) near[vertex[t * 3 + k]!] = 1;
  for (let t = 0; t < count; t += 1) if (near[vertex[t * 3]!] || near[vertex[t * 3 + 1]!] || near[vertex[t * 3 + 2]!]) flags[t] = 1;
  curvedKept.set(positions, flags);
  return flags;
}

/** Per triangle, how far the true face may lie from it, mm: the part's chord on curved facets, else 0. Null when all 0. */
export function chordOffsets(part: ContactPart): Float64Array | null {
  const chord = part.chordMm ?? 0;
  if (!(chord > 0)) return null;
  const flags = curvedTriangles(part.positions);
  if (!flags.some((flag) => flag === 1)) return null;
  return Float64Array.from(flags, (flag) => flag * chord);
}

// --- Distances between triangles (after Ericson, Real-Time Collision Detection, 5.1).

const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (a: V, d: V, s: number): V => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Squared distance between segments p1q1 and p2q2. */
export function segmentDistance2(p1: V, q1: V, p2: V, q2: V): number {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s: number, t: number;
  if (a <= 1e-24 && e <= 1e-24) return dot(r, r);
  if (a <= 1e-24) { s = 0; t = clamp01(f / e); } else {
    const c = dot(d1, r);
    if (e <= 1e-24) { t = 0; s = clamp01(-c / a); } else {
      const b = dot(d1, d2), denom = a * e - b * b;
      s = denom > 1e-24 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  const w = sub(along(p1, d1, s), along(p2, d2, t));
  return dot(w, w);
}

/** The point of triangle abc nearest p. */
export function closestOnTriangle(p: V, a: V, b: V, c: V): V {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return along(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return along(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return along(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const sum = va + vb + vc;
  if (!(Math.abs(sum) > 1e-30)) {
    // A degenerate triangle: its nearest edge point.
    const edges: [V, V][] = [[a, b], [b, c], [c, a]];
    let best = a, bestD = Infinity;
    for (const [u, w] of edges) {
      const d = sub(w, u), l = dot(d, d);
      const q = l > 0 ? along(u, d, clamp01(dot(sub(p, u), d) / l)) : u;
      const e = sub(p, q), dd = dot(e, e);
      if (dd < bestD) { bestD = dd; best = q; }
    }
    return best;
  }
  const v = vb / sum, w = vc / sum;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

/** Whether segment pq passes through triangle abc. */
function segmentHits(p: V, q: V, a: V, b: V, c: V): boolean {
  const dir = sub(q, p), e1 = sub(b, a), e2 = sub(c, a);
  const h = cross(dir, e2), det = dot(e1, h);
  if (Math.abs(det) < 1e-18) return false;
  const s = sub(p, a), u = dot(s, h) / det;
  if (u < 0 || u > 1) return false;
  const qv = cross(s, e1), v = dot(dir, qv) / det;
  if (v < 0 || u + v > 1) return false;
  const t = dot(e2, qv) / det;
  return t >= 0 && t <= 1;
}

/** The least distance between two triangles: 0 when they meet. */
export function triangleDistance(t: [V, V, V], u: [V, V, V]): number {
  for (let i = 0; i < 3; i += 1) {
    if (segmentHits(t[i]!, t[(i + 1) % 3]!, u[0], u[1], u[2])) return 0;
    if (segmentHits(u[i]!, u[(i + 1) % 3]!, t[0], t[1], t[2])) return 0;
  }
  let best = Infinity;
  for (let i = 0; i < 3; i += 1) {
    const p = t[i]!, onU = sub(p, closestOnTriangle(p, u[0], u[1], u[2]));
    best = Math.min(best, dot(onU, onU));
    const q = u[i]!, onT = sub(q, closestOnTriangle(q, t[0], t[1], t[2]));
    best = Math.min(best, dot(onT, onT));
    for (let j = 0; j < 3; j += 1) best = Math.min(best, segmentDistance2(t[i]!, t[(i + 1) % 3]!, u[j]!, u[(j + 1) % 3]!));
  }
  return Math.sqrt(best);
}

/**
 * The least distance between two triangle meshes at their poses, mm. A box tree over each (the tree `interference`
 * builds and keeps) is searched pair by pair, with the best distance so far as the bound. Poses are rigid, or carry one
 * uniform scale.
 */
export function meshDistance(a: Placed, b: Placed): number {
  return meshGap(a, b, null, null).mm;
}

/**
 * `meshDistance` when it is at most `limitMm`, else null. The search starts with `limitMm` as its bound, so pairs farther
 * apart than that are pruned at the top of the trees, and only the triangles of `b` it reaches are moved into `a`'s
 * frame. Within the limit the answer is `meshDistance`'s, number for number: the least of the same triangle distances.
 * With `enoughMm` the search ends at the first distance no larger than that: with the limit itself, it only says whether.
 */
export function meshDistanceWithin(a: Placed, b: Placed, limitMm: number, enoughMm = 0): number | null {
  const ta = treeOf(a.positions), tb = treeOf(b.positions);
  if (ta.nodes === 0 || tb.nodes === 0 || !(limitMm >= 0)) return null;
  const rel = thenPose(b.pose, inversePose(a.pose));
  const scale = poseScale(a.pose);
  // Distances are taken in a's own frame; the limit is in model mm.
  const limit = limitMm / scale, enough = enoughMm / scale;
  const boxes = new Map<number, number[]>();
  const moved = new Map<number, [V, V, V]>();
  const boxOf = (n: number): number[] => {
    let box = boxes.get(n);
    if (box) return box;
    const o = n * 6;
    box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 8; k += 1) {
      const p = applyPose(rel, [tb.boxes[o + (k & 1 ? 3 : 0)]!, tb.boxes[o + 1 + (k & 2 ? 3 : 0)]!, tb.boxes[o + 2 + (k & 4 ? 3 : 0)]!]);
      for (let i = 0; i < 3; i += 1) { box[i] = Math.min(box[i]!, p[i]!); box[3 + i] = Math.max(box[3 + i]!, p[i]!); }
    }
    boxes.set(n, box);
    return box;
  };
  const triA = (t: number): [V, V, V] => {
    const o = t * 9, p = ta.positions;
    return [[p[o]!, p[o + 1]!, p[o + 2]!], [p[o + 3]!, p[o + 4]!, p[o + 5]!], [p[o + 6]!, p[o + 7]!, p[o + 8]!]];
  };
  const triB = (t: number): [V, V, V] => {
    let tri = moved.get(t);
    if (tri) return tri;
    const o = t * 9, p = tb.positions;
    tri = [applyPose(rel, [p[o]!, p[o + 1]!, p[o + 2]!]), applyPose(rel, [p[o + 3]!, p[o + 4]!, p[o + 5]!]), applyPose(rel, [p[o + 6]!, p[o + 7]!, p[o + 8]!])];
    moved.set(t, tri);
    return tri;
  };
  const gap = (na: number, nb: number): number => {
    const oa = na * 6, bb = boxOf(nb);
    let sum = 0;
    for (let k = 0; k < 3; k += 1) {
      const d = Math.max(0, ta.boxes[oa + k]! - bb[3 + k]!, bb[k]! - ta.boxes[oa + 3 + k]!);
      sum += d * d;
    }
    return Math.sqrt(sum);
  };
  const extentA = (n: number) => { const o = n * 6; return Math.max(ta.boxes[o + 3]! - ta.boxes[o]!, ta.boxes[o + 4]! - ta.boxes[o + 1]!, ta.boxes[o + 5]! - ta.boxes[o + 2]!); };
  const extentB = (n: number) => { const b = boxOf(n); return Math.max(b[3]! - b[0]!, b[4]! - b[1]!, b[5]! - b[2]!); };
  // Strictly above the limit, so a distance exactly at it is still found.
  let best = limit + Math.max(1e-12, limit * 1e-12);
  const visit = (na: number, nb: number, bound: number): void => {
    if (best <= enough || bound >= best) return;
    const leafA = ta.left[na]! < 0, leafB = tb.left[nb]! < 0;
    if (leafA && leafB) {
      for (let i = ta.start[na]!; i < ta.end[na]!; i += 1) {
        const t = triA(ta.order[i]!);
        for (let j = tb.start[nb]!; j < tb.end[nb]!; j += 1) {
          const d = triangleDistance(t, triB(tb.order[j]!));
          if (d < best) best = d;
          if (best <= enough) return;
        }
      }
      return;
    }
    if (!leafA && (leafB || extentA(na) >= extentB(nb))) {
      const l = ta.left[na]!, r = ta.right[na]!, dl = gap(l, nb), dr = gap(r, nb);
      if (dl <= dr) { visit(l, nb, dl); visit(r, nb, dr); } else { visit(r, nb, dr); visit(l, nb, dl); }
    } else {
      const l = tb.left[nb]!, r = tb.right[nb]!, dl = gap(na, l), dr = gap(na, r);
      if (dl <= dr) { visit(na, l, dl); visit(na, r, dr); } else { visit(na, r, dr); visit(na, l, dl); }
    }
  };
  visit(0, 0, gap(0, 0));
  return best <= limit ? best * scale : null;
}

/**
 * Two meshes at their poses, with how far each triangle's true face may lie from it (`chordOffsets`, part mm, or null):
 * `mm` the least distance between the meshes, `boundMm` the two offsets at the closest triangles, and `marginMm` the
 * least of distance less both offsets over every triangle pair. The true faces are at least `marginMm` apart (they
 * cannot overlap while it is not negative). With no offsets `mm` is `meshDistance`'s, by the same steps.
 */
export function meshGap(a: Placed, b: Placed, offA: Float64Array | null, offB: Float64Array | null): { mm: number; boundMm: number; marginMm: number } {
  const ta = treeOf(a.positions), tb = treeOf(b.positions);
  if (ta.nodes === 0 || tb.nodes === 0) return { mm: Infinity, boundMm: 0, marginMm: Infinity };
  const scale = poseScale(a.pose);
  // b's offsets in a's frame, where the distances are taken.
  const bInA = offB ? poseScale(b.pose) / scale : 0;
  let maxA = 0, maxB = 0;
  if (offA) for (const o of offA) maxA = Math.max(maxA, o);
  if (offB) for (const o of offB) maxB = Math.max(maxB, o * bInA);
  const maxOff = maxA + maxB;
  // b's triangles come into a's own frame.
  const rel = thenPose(b.pose, inversePose(a.pose));
  const boxB = new Float64Array(tb.nodes * 6);
  const boxReady = new Uint8Array(tb.nodes);
  const countB = Math.floor(tb.positions.length / 9);
  const moved = new Float64Array(countB * 9);
  const movedReady = new Uint8Array(countB);
  const boxOf = (n: number): number => {
    const o = n * 6;
    if (boxReady[n]) return o;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = 0; k < 8; k += 1) {
      const p = applyPose(rel, [tb.boxes[o + (k & 1 ? 3 : 0)]!, tb.boxes[o + 1 + (k & 2 ? 3 : 0)]!, tb.boxes[o + 2 + (k & 4 ? 3 : 0)]!]);
      if (p[0] < x0) x0 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[2] < z0) z0 = p[2];
      if (p[0] > x1) x1 = p[0];
      if (p[1] > y1) y1 = p[1];
      if (p[2] > z1) z1 = p[2];
    }
    boxB.set([x0, y0, z0, x1, y1, z1], o);
    boxReady[n] = 1;
    return o;
  };
  const triA = (t: number): [V, V, V] => {
    const o = t * 9, p = ta.positions;
    return [[p[o]!, p[o + 1]!, p[o + 2]!], [p[o + 3]!, p[o + 4]!, p[o + 5]!], [p[o + 6]!, p[o + 7]!, p[o + 8]!]];
  };
  const triB = (t: number): [V, V, V] => {
    const o = t * 9;
    if (!movedReady[t]) {
      const p = tb.positions;
      for (let v = 0; v < 9; v += 3) moved.set(applyPose(rel, [p[o + v]!, p[o + v + 1]!, p[o + v + 2]!]), o + v);
      movedReady[t] = 1;
    }
    return [[moved[o]!, moved[o + 1]!, moved[o + 2]!], [moved[o + 3]!, moved[o + 4]!, moved[o + 5]!], [moved[o + 6]!, moved[o + 7]!, moved[o + 8]!]];
  };
  const gap = (na: number, nb: number): number => {
    const oa = na * 6, ob = boxOf(nb);
    let sum = 0;
    for (let k = 0; k < 3; k += 1) {
      const d = Math.max(0, ta.boxes[oa + k]! - boxB[ob + 3 + k]!, boxB[ob + k]! - ta.boxes[oa + 3 + k]!);
      sum += d * d;
    }
    return Math.sqrt(sum);
  };
  const extentA = (n: number) => { const o = n * 6; return Math.max(ta.boxes[o + 3]! - ta.boxes[o]!, ta.boxes[o + 4]! - ta.boxes[o + 1]!, ta.boxes[o + 5]! - ta.boxes[o + 2]!); };
  const extentB = (n: number) => { const o = boxOf(n); return Math.max(boxB[o + 3]! - boxB[o]!, boxB[o + 4]! - boxB[o + 1]!, boxB[o + 5]! - boxB[o + 2]!); };
  let best = Infinity, bestOff = 0, margin = Infinity;
  const visit = (na: number, nb: number, bound: number): void => {
    if (best <= 0 || (bound >= best && bound - maxOff >= margin)) return;
    const leafA = ta.left[na]! < 0, leafB = tb.left[nb]! < 0;
    if (leafA && leafB) {
      for (let i = ta.start[na]!; i < ta.end[na]!; i += 1) {
        const ia = ta.order[i]!, t = triA(ia), oa = offA ? offA[ia]! : 0;
        for (let j = tb.start[nb]!; j < tb.end[nb]!; j += 1) {
          const ib = tb.order[j]!, d = triangleDistance(t, triB(ib)), o = oa + (offB ? offB[ib]! * bInA : 0);
          if (d < best) { best = d; bestOff = o; }
          if (d - o < margin) margin = d - o;
          if (best <= 0) return;
        }
      }
      return;
    }
    if (!leafA && (leafB || extentA(na) >= extentB(nb))) {
      const l = ta.left[na]!, r = ta.right[na]!, dl = gap(l, nb), dr = gap(r, nb);
      if (dl <= dr) { visit(l, nb, dl); visit(r, nb, dr); } else { visit(r, nb, dr); visit(l, nb, dl); }
    } else {
      const l = tb.left[nb]!, r = tb.right[nb]!, dl = gap(na, l), dr = gap(na, r);
      if (dl <= dr) { visit(na, l, dl); visit(na, r, dr); } else { visit(na, r, dr); visit(na, l, dl); }
    }
  };
  visit(0, 0, gap(0, 0));
  // Meshes that meet: the true faces may overlap by up to the offsets there.
  if (best <= 0 && margin > -bestOff) margin = -bestOff;
  return { mm: best * scale, boundMm: bestOff * scale, marginMm: margin * scale };
}

/** The distance from `p` to a mesh's surface, both in the mesh's frame; or the first one found that is no more than `enough`. */
function surfaceDistance(positions: Float32Array, p: V, enough: number): number {
  const tree = treeOf(positions), { boxes } = tree;
  let best = Infinity;
  const gap2 = (n: number) => {
    let sum = 0;
    for (let k = 0; k < 3; k += 1) sum += Math.max(boxes[n * 6 + k]! - p[k]!, 0, p[k]! - boxes[n * 6 + 3 + k]!) ** 2;
    return sum;
  };
  const visit = (n: number): void => {
    if (best <= enough * enough || gap2(n) >= best) return;
    const l = tree.left[n]!, r = tree.right[n]!;
    if (l >= 0) {
      const near = gap2(l) <= gap2(r);
      visit(near ? l : r);
      visit(near ? r : l);
      return;
    }
    for (let i = tree.start[n]!; i < tree.end[n]!; i += 1) {
      const o = tree.order[i]! * 9, q = positions;
      const off = sub(p, closestOnTriangle(p, [q[o]!, q[o + 1]!, q[o + 2]!], [q[o + 3]!, q[o + 4]!, q[o + 5]!], [q[o + 6]!, q[o + 7]!, q[o + 8]!]));
      best = Math.min(best, dot(off, off));
    }
  };
  if (tree.nodes) visit(0);
  return Math.sqrt(best);
}

/**
 * How deep two closed meshes stand in each other at their poses, mm: of the corners and middles of the faces of either
 * that lie in the other, how far the deepest is from its surface. 0 when none does.
 */
export function overlapDepth(a: Placed, b: Placed): number {
  let deepest = 0;
  for (const [part, host] of [[a, b], [b, a]] as const) {
    const tree = treeOf(host.positions), into = thenPose(part.pose, inversePose(host.pose)), scale = poseScale(host.pose), q = part.positions;
    for (let t = 0; t + 8 < q.length; t += 9) {
      const corners = [0, 3, 6].map((k) => applyPose(into, [q[t + k]!, q[t + k + 1]!, q[t + k + 2]!]) as V);
      const middle = [0, 1, 2].map((k) => (corners[0]![k]! + corners[1]![k]! + corners[2]![k]!) / 3) as V;
      for (const p of [corners[0]!, middle]) if (inside(tree, p)) deepest = Math.max(deepest, surfaceDistance(host.positions, p, deepest / scale) * scale);
    }
  }
  return deepest;
}

/**
 * Where the surfaces of two meshes at their poses pass through each other and the one really stands deeper than
 * `toleranceMm` in the other, in model space; null when nowhere. `interference` asks only how far two faces reach past
 * each other's plane. Two flush walls that slide along each other do that at once, by as much as they have slid, though they
 * overlap by no more than their meshes differ.
 */
export function crossesDeep(a: Placed, b: Placed, toleranceMm: number): V | null {
  // As `interference` takes them: the one with more triangles gives the frame.
  const [small, large] = a.positions.length <= b.positions.length ? [a, b] : [b, a], scale = poseScale(large.pose);
  const back = thenPose(large.pose, inversePose(small.pose)), toSmall = poseScale(large.pose) / poseScale(small.pose);
  /** Along `t` from the crossing `at`, to a point behind the plane of `u`: whether that is as deep in the mesh `u` is of. */
  const deep = (t: Triangle, u: Triangle, at: V, into: (p: V) => V, positions: Float32Array, toHost: number) => {
    const n = cross(sub(u[1], u[0]), sub(u[2], u[0])), size = Math.hypot(n[0], n[1], n[2]), tolerance = toleranceMm / scale;
    return t.some((corner) => {
      const off = Math.abs(dot(n, sub(corner, u[0]))) / size;
      if (!(off > tolerance)) return false;
      const p = into(along(at, sub(corner, at), Math.min(1, (1.5 * tolerance) / off)));
      return inside(treeOf(positions), p) && surfaceDistance(positions, p, 0.9 * tolerance * toHost) > 0.9 * tolerance * toHost;
    });
  };
  const met = interference(a, b, { toleranceMm, surfacesOnly: true, counts: (t, u, at) => deep(t, u, at, (p) => p, large.positions, 1) || deep(u, t, at, (p) => applyPose(back, p) as V, small.positions, toSmall) });
  return met.verdict === "crossing" ? met.at! : null;
}

/** Two parts at their poses: crossing by the mesh pass (distance then 0, its depth unmeasured), or their least distance. */
export function pairState(a: Placed, b: Placed): { crossing: boolean; mm: number } {
  const result = interference(a, b);
  if (result.verdict === "crossing" || result.nested) return { crossing: true, mm: 0 };
  return { crossing: false, mm: meshDistance(a, b) };
}

// --- The solve.

export interface ContactAsk {
  /** The part to drive: its body's joint moves (a hinge or a slide), with its train. */
  object: string;
  /** +1 or -1: the joint's own sense. */
  dir: number;
  /** A member that does not move with the joint, or "any". */
  against: string;
  /** Degrees for a hinge, mm for a slide. Default 360 degrees, or a slide's limit that way. */
  max?: number;
  toleranceMm?: number;
  /** Names for the sentences; the id when absent. */
  nameOf?: (object: string) => string;
  /**
   * Seated springs (docs/plan-spring.md §4): each pose solves them after the train, and a spring is its mesh at that
   * pose's length, not its print-length mesh. A spring and a part its seats are on touch by construction: `seatDepth`
   * gives the depth that pair may overlap and still touch (half the wire and the mesh tolerance).
   */
  shaped?: { solve: (assembly: Assembly) => { assembly: Assembly; meshes: ReadonlyMap<string, Float32Array> }; seatDepth: (a: string, b: string) => number | undefined };
}

export interface ContactPair { moving: string; other: string }

export interface ContactAnswer {
  /** The member whose joint was driven, and its kind. */
  body: string;
  kind: "hinge" | "slide";
  /** The joint where it stood. */
  from: number;
  contact: boolean;
  /** The joint at contact, or at the end of the range when there is none. */
  value: number;
  /** The first value found crossing, within tolerance of travel past `value`. */
  past?: number;
  pair?: ContactPair;
  /** The least distance between the pair's meshes at `value`, mm. */
  clearanceMm?: number;
  /**
   * How far the true faces may lie from the facets where the pair is closest at `value`, mm: the sum of the two parts'
   * chords on curved faces, 0 where both faces are flat or a mesh is the part itself. The true clearance is between
   * `clearanceMm - boundMm` and `clearanceMm + boundMm`.
   */
  boundMm?: number;
  /**
   * The mesh pass's own first contact, when the answer stops short of it so that curved faces, meshed within their
   * chord, cannot overlap: the joint there, the first value found crossing, and the meshes' clearance. Absent when the
   * answer is the mesh pass's.
   */
  mesh?: { value: number; past: number; clearanceMm: number; pair: ContactPair };
  /** False when the parts already stood within their chords where the joint stood: the answer is then the mesh pass's. */
  marginKept?: boolean;
  /** How far, mm, a point of the moving parts travels per unit of the joint near the answer (with the margin): mm of travel per degree or mm. */
  mmPerUnit?: number;
  searched: { from: number; to: number; limit: boolean };
  toleranceMm: number;
  evaluations: number;
  /** Pairs left out because they already crossed where the joint stood. */
  ignored: ContactPair[];
  /** The assembly posed at `value`, and the train's joints there. */
  assembly: Assembly;
  angles: Turned["angles"];
}

const sameAffine = (p: Affine | undefined, q: Affine | undefined) => !!p && !!q && p.m.every((v, k) => Math.abs(v - q.m[k]!) <= 1e-9) && p.t.every((v, k) => Math.abs(v - q.t[k]!) <= 1e-9);

/**
 * Drive `ask.object`'s joint from where it stands, in `ask.dir`, until a part it moves first touches `ask.against` (or
 * any member that stays), to `ask.toleranceMm`. Nothing is changed: the answer holds the posed assembly for a caller
 * that applies it. A question that has no answer is refused with one sentence.
 */
export function firstContact(assembly: Assembly, poseOf: PoseOf, parts: readonly ContactPart[], ask: ContactAsk): ContactAnswer | { reason: string } {
  const steps = firstContactSteps(assembly, poseOf, parts, ask);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * `firstContact` a pose at a time: it yields the number of poses tried so far after each one, so a caller on an event
 * loop (the MCP server) can answer other requests, report progress and stop between poses. Driven to the end, it
 * returns exactly what `firstContact` does.
 */
export function* firstContactSteps(assembly: Assembly, poseOf: PoseOf, parts: readonly ContactPart[], ask: ContactAsk): Generator<number, ContactAnswer | { reason: string }, void> {
  const name = ask.nameOf ?? ((id: string) => id);
  if (ask.dir !== 1 && ask.dir !== -1) return { reason: "dir is 1 or -1: the joint's own sense, or against it." };
  const tolerance = ask.toleranceMm ?? CONTACT_TOLERANCE_MM;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance < MIN_TOLERANCE_MM || tolerance > MAX_TOLERANCE_MM) return { reason: `tolerance is mm, from ${MIN_TOLERANCE_MM} to ${MAX_TOLERANCE_MM}.` };
  if (!assembly.members.some((row) => row.object === ask.object)) return { reason: "This part is not in the assembly." };
  const body = bodyOf(assembly, ask.object);
  if (!body) return { reason: "This part is not in the assembly." };
  if ("reason" in body) return { reason: `${name(ask.object)} turns on a ball joint: only a hinge or a slide can be driven to contact.` };
  if (body.fixed) return { reason: `${name(ask.object)} does not move: it is the fixed root, or seated without a joint on a part that is.` };
  const member = assembly.members.find((row) => row.object === body.body)!;
  const joint = member.joint;
  if (joint?.kind !== "hinge" && joint?.kind !== "slide") return { reason: `${name(ask.object)} has no hinge or slide to drive.` };
  const kind = joint.kind;
  const from = jointAt(joint);
  let max = ask.max;
  if (max === undefined) {
    if (kind === "hinge") max = DEFAULT_MAX_DEG;
    else {
      const limit = ask.dir > 0 ? joint.max : joint.min;
      if (limit === undefined) return { reason: "Give max: this slide has no limit that way, so the search has no end." };
      max = Math.abs(limit - from);
    }
  }
  if (typeof max !== "number" || !Number.isFinite(max) || max < 0 || max > (kind === "hinge" ? MAX_RANGE_DEG : MAX_RANGE_MM)) return { reason: kind === "hinge" ? `max is degrees, from 0 to ${MAX_RANGE_DEG}.` : `max is mm, from 0 to ${MAX_RANGE_MM}.` };

  // A pose's own meshes for the parts whose shape follows it (seated springs), found by that pose's map.
  const shapedMeshes = new WeakMap<Map<string, Affine>, ReadonlyMap<string, Float32Array>>();
  const at = (value: number): { turned: Turned; poses: Map<string, Affine> } | { reason: string } => {
    let turned = trainTurn(assembly, body.body, value - from, { poseOf, names: name });
    if ("reason" in turned) return { reason: turned.reason };
    const shaped = ask.shaped?.solve(turned.assembly);
    if (shaped) turned = { ...turned, assembly: shaped.assembly };
    const poses = solveAssembly(turned.assembly, poseOf).poses;
    if (shaped) shapedMeshes.set(poses, shaped.meshes);
    return { turned, poses };
  };
  const valueOf = (turned: Turned) => jointAt(turned.assembly.members.find((row) => row.object === body.body)!.joint);
  const ending = at(from + ask.dir * max);
  if ("reason" in ending) return ending;
  const end = valueOf(ending.turned);
  const limit = ending.turned.clamped;
  const start = at(from);
  if ("reason" in start) return start;
  const answer = (value: number, posed: { turned: Turned }, extra: Partial<ContactAnswer>, evaluations: number, ignored: ContactPair[]): ContactAnswer => ({
    body: body.body, kind, from, contact: false, value, searched: { from, to: end, limit }, toleranceMm: tolerance, evaluations, ignored,
    assembly: posed.turned.assembly, angles: posed.turned.angles, ...extra,
  });
  if (Math.abs(end - from) <= 1e-12) return answer(from, start, {}, 0, []);

  // The parts that move: those whose pose changes when the joint turns, as trainTurn makes it.
  const moving = new Set<string>();
  for (const fraction of [0.0123, 0.37, 1]) {
    const there = fraction === 1 ? ending : at(from + (end - from) * fraction);
    if ("reason" in there) return there;
    for (const row of assembly.members) if (!sameAffine(start.poses.get(row.object), there.poses.get(row.object))) moving.add(row.object);
  }
  if (moving.size === 0) return { reason: `Nothing moves when ${name(body.body)}'s joint turns.` };
  const meshOf = new Map(parts.filter((part) => part.positions.length >= 9).map((part) => [part.object, part.positions]));
  const movers = [...moving].filter((id) => meshOf.has(id));
  if (movers.length === 0) return { reason: "The parts this joint moves have no mesh to touch with." };
  let watched: string[];
  if (ask.against === "any") {
    watched = assembly.members.map((row) => row.object).filter((id) => !moving.has(id) && meshOf.has(id));
    if (watched.length === 0) return { reason: "No part of the assembly stays still for the moving parts to touch." };
  } else {
    if (!assembly.members.some((row) => row.object === ask.against)) return { reason: `${name(ask.against)} is not in this assembly.` };
    if (moving.has(ask.against)) return { reason: `${name(ask.against)} moves with ${name(body.body)}'s joint, so the joint cannot bring them together.` };
    if (!meshOf.has(ask.against)) return { reason: `${name(ask.against)} has no mesh to touch.` };
    watched = [ask.against];
  }
  const placed = (id: string, poses: Map<string, Affine>): Placed => ({ positions: shapedMeshes.get(poses)?.get(id) ?? meshOf.get(id)!, pose: poses.get(id)! });
  const ignored: ContactPair[] = [];
  const pairs: ContactPair[] = [];
  // A seated spring and a part its seats are on: a contact only deeper than its depth, and never what sets the step.
  const seatPairs: (ContactPair & { depth: number })[] = [];
  for (const m of movers) {
    for (const o of watched) {
      if (!start.poses.get(m) || !start.poses.get(o)) continue;
      const depth = ask.shaped?.seatDepth(m, o);
      if (depth !== undefined) {
        const deep = interference(placed(m, start.poses), placed(o, start.poses), { toleranceMm: depth });
        if (deep.verdict === "crossing" || deep.nested) ignored.push({ moving: m, other: o });
        else seatPairs.push({ moving: m, other: o, depth });
        continue;
      }
      const result = interference(placed(m, start.poses), placed(o, start.poses));
      if (result.verdict === "crossing" || result.nested) ignored.push({ moving: m, other: o });
      else pairs.push({ moving: m, other: o });
    }
  }
  if (ask.against !== "any" && ignored.length > 0) return { reason: `${name(ignored[0]!.moving)} already crosses ${name(ask.against)} where it stands: start from a clear pose.` };
  if (pairs.length === 0 && seatPairs.length === 0) return { reason: "Every part this joint could touch already crosses a moving part where it stands: start from a clear pose." };

  // Each moving part's box corners bound how far any of its points travels.
  const corners = new Map<string, V[]>();
  for (const m of new Set([...pairs, ...seatPairs].map((pair) => pair.moving))) {
    const box = boundsOf(meshOf.get(m)!);
    corners.set(m, Array.from({ length: 8 }, (_, k) => [box.min[0] + (k & 1 ? box.max[0] - box.min[0] : 0), box.min[1] + (k & 2 ? box.max[1] - box.min[1] : 0), box.min[2] + (k & 4 ? box.max[2] - box.min[2] : 0)] as V));
  }
  const lo = Math.min(from, end), hi = Math.max(from, end);
  const inRange = (value: number) => Math.max(lo, Math.min(hi, value));
  let evaluations = 0;
  type State = { crossing: ContactPair | null; d: number; poses: Map<string, Affine>; posed: { turned: Turned } };
  const evaluate = (value: number): State | { reason: string } => {
    evaluations += 1;
    const posed = at(value);
    if ("reason" in posed) return posed;
    for (const pair of pairs) {
      const result = interference(placed(pair.moving, posed.poses), placed(pair.other, posed.poses));
      if (result.verdict === "crossing" || result.nested) return { crossing: pair, d: 0, poses: posed.poses, posed };
    }
    for (const pair of seatPairs) {
      const result = interference(placed(pair.moving, posed.poses), placed(pair.other, posed.poses), { toleranceMm: pair.depth });
      if (result.verdict === "crossing" || result.nested) return { crossing: { moving: pair.moving, other: pair.other }, d: 0, poses: posed.poses, posed };
    }
    // A seat pair always touches: it bounds the step by its depth, not by its distance.
    let d = seatPairs.length ? Math.min(...seatPairs.map((pair) => pair.depth)) : Infinity;
    for (const pair of pairs) d = Math.min(d, meshDistance(placed(pair.moving, posed.poses), placed(pair.other, posed.poses)));
    return { crossing: null, d, poses: posed.poses, posed };
  };
  /** How far, mm, a point of a watched moving part goes per unit of the joint near `value`, with the margin. */
  const speed = (value: number, poses: Map<string, Affine>): number | { reason: string } => {
    const h = kind === "hinge" ? 1e-3 : 1e-3;
    const step = inRange(value + ask.dir * h) !== value ? value + ask.dir * h : value - ask.dir * h;
    const there = at(step);
    if ("reason" in there) return there;
    let v = 0;
    for (const [m, points] of corners) {
      const p = poses.get(m), q = there.poses.get(m);
      if (!p || !q) continue;
      for (const c of points) {
        const a = applyPose(p, c), b = applyPose(q, c);
        v = Math.max(v, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      }
    }
    return (v / Math.abs(step - value)) * SPEED_MARGIN;
  };
  const tooLong = { reason: `The search stopped after ${MAX_EVALUATIONS} poses short of contact: give a larger tolerance or a smaller max.` };

  let clear = evaluate(from);
  yield evaluations;
  if ("reason" in clear) return clear;
  if (clear.crossing) return { reason: "The parts cross where the joint stands." };
  let clearAt = from;
  let hit: State | null = null;
  let hitAt = from;
  let v = 0;
  while (clearAt !== end) {
    const measured = speed(clearAt, clear.poses);
    if (typeof measured !== "number") return measured;
    v = measured;
    if (!(v > 1e-12)) return { reason: `The parts ${name(body.body)}'s joint moves do not move: nothing can touch.` };
    const next = inRange(clearAt + (ask.dir * Math.max(clear.d, FLOOR_MM)) / v);
    const state = evaluate(next);
    yield evaluations;
    if ("reason" in state) return state;
    if (state.crossing) { hit = state; hitAt = next; break; }
    clear = state;
    clearAt = next;
    if (evaluations > MAX_EVALUATIONS) return tooLong;
  }
  if (!hit) return answer(end, clear.posed, {}, evaluations, ignored);
  // Bisect the bracket until no point of the moving parts travels more than the tolerance across it.
  while (Math.abs(hitAt - clearAt) * v > tolerance && Math.abs(hitAt - clearAt) > 1e-12 * Math.max(1, Math.abs(clearAt))) {
    const mid = (clearAt + hitAt) / 2;
    const state = evaluate(mid);
    yield evaluations;
    if ("reason" in state) return state;
    if (state.crossing) { hit = state; hitAt = mid; } else { clear = state; clearAt = mid; }
    if (evaluations > MAX_EVALUATIONS) return tooLong;
  }
  const pair = hit.crossing!;
  const clearance = meshDistance(placed(pair.moving, clear.poses), placed(pair.other, clear.poses));
  const offsets = new Map<string, Float64Array | null>();
  for (const id of new Set(pairs.flatMap((row) => [row.moving, row.other]))) offsets.set(id, chordOffsets(parts.find((part) => part.object === id && part.positions.length >= 9)!));
  const margined = pairs.filter((row) => offsets.get(row.moving) || offsets.get(row.other));
  if (margined.length === 0) return answer(clearAt, clear.posed, { contact: true, past: hitAt, pair, clearanceMm: clearance, boundMm: 0, mmPerUnit: v }, evaluations, ignored);

  // Curved faces (section 6): a facet lies within its part's chord of the true face, so the true faces of a pair cannot
  // overlap while the meshes keep the two chords apart there. The same search again, from where the joint stands to
  // the mesh pass's answer, stopping where any pair's margin (distance less the chords) first goes below 0.
  const gapOf = (row: ContactPair, poses: Map<string, Affine>) => meshGap(placed(row.moving, poses), placed(row.other, poses), offsets.get(row.moving) ?? null, offsets.get(row.other) ?? null);
  const meshAnswer = { value: clearAt, past: hitAt, clearanceMm: clearance, pair };
  type Kept = { blocked: ContactPair | null; margin: number; posed: { turned: Turned }; poses: Map<string, Affine> };
  const keep = (value: number): Kept | { reason: string } => {
    const state = evaluate(value);
    if ("reason" in state) return state;
    if (state.crossing) return { blocked: state.crossing, margin: 0, posed: state.posed, poses: state.poses };
    let margin = state.d, worst: ContactPair | null = null;
    for (const row of margined) {
      const g = gapOf(row, state.poses);
      if (g.marginMm < margin) { margin = g.marginMm; worst = row; }
    }
    return { blocked: margin < 0 ? worst : null, margin, posed: state.posed, poses: state.poses };
  };
  const fallback = (kept: boolean) => {
    const g = gapOf(pair, clear.poses);
    return answer(clearAt, clear.posed, { contact: true, past: hitAt, pair, clearanceMm: clearance, boundMm: g.boundMm, mmPerUnit: v, ...(kept ? {} : { marginKept: false }) }, evaluations, ignored);
  };
  const stopAt = clearAt;
  const toward = (value: number) => (ask.dir > 0 ? Math.min(value, stopAt) : Math.max(value, stopAt));
  let safe = keep(from);
  yield evaluations;
  if ("reason" in safe) return safe;
  if (safe.blocked) return fallback(false);
  let safeAt = from;
  let over: Kept | null = null;
  let overAt = from;
  let w = v;
  while (safeAt !== stopAt) {
    const measured = speed(safeAt, safe.poses);
    if (typeof measured !== "number") return measured;
    w = measured;
    const next = toward(safeAt + (ask.dir * Math.max(safe.margin, FLOOR_MM)) / w);
    const state = keep(next);
    yield evaluations;
    if ("reason" in state) return state;
    if (state.blocked) { over = state; overAt = next; break; }
    safe = state;
    safeAt = next;
    if (evaluations > MAX_EVALUATIONS) return tooLong;
  }
  // The meshes keep their chords apart all the way: the mesh pass's answer stands.
  if (!over) return fallback(true);
  while (Math.abs(overAt - safeAt) * w > tolerance && Math.abs(overAt - safeAt) > 1e-12 * Math.max(1, Math.abs(safeAt))) {
    const mid = (safeAt + overAt) / 2;
    const state = keep(mid);
    yield evaluations;
    if ("reason" in state) return state;
    if (state.blocked) { over = state; overAt = mid; } else { safe = state; safeAt = mid; }
    if (evaluations > MAX_EVALUATIONS) return tooLong;
  }
  const near = over.blocked!;
  const g = gapOf(near, safe.poses);
  return answer(safeAt, safe.posed, { contact: true, past: overAt, pair: near, clearanceMm: g.mm, boundMm: g.boundMm, mesh: meshAnswer, mmPerUnit: w }, evaluations, ignored);
}

// --- The kernel's word (section 6): over MCP and in the desktop app, where the exact check can be asked.

/** The most kernel checks one contact answer may take. Each is a common-volume boolean on the two solids. */
export const KERNEL_CALLS = 12;

/** The kernel's verdict on the pair at one pose: its common volume and what that makes it (`exactVerdict`). */
export interface KernelVerdict { verdict: "clear" | "touch" | "crossing"; volumeMm3: number }

export interface KernelContact {
  /** The joint where the kernel calls the pair clear or a touch, nearest the mesh pass's answer within the tolerance. */
  value: number;
  /** The kernel at `value`. */
  at: KernelVerdict;
  /** The kernel at the mesh pass's own answer. */
  meshAnswer: KernelVerdict;
  /** The mesh pass's answer, and how far `value` is short of it: joint units, and mm of travel of the farthest point. */
  meshValue: number;
  backedOff: number;
  backedOffMm: number;
  /** True when `value` is a pose the kernel calls clear or a touch. False: the budget ran out first (`value` is then the solve's own answer). */
  reached: boolean;
  /** The first value the kernel was found to call crossing, when one was. */
  crossingAt?: number;
  calls: number;
}

/**
 * The kernel's contact, from the shared solve's answer. `measure(value)` asks the kernel for the pair's common volume
 * with the joint (and its train) at `value`. The mesh pass's answer is measured first: when the kernel calls it clear or
 * a touch, it is the answer (flat faces end here, unchanged). When it calls it crossing (the facets of a convex face are
 * inside the true face), the joint backs off: to the solve's own answer when it stopped short by the chords, else in
 * steps that double from the chords' travel, until the kernel calls a pose clear or a touch; then the two are bisected to
 * the tolerance of travel. At most `budget` checks; the answer never goes past the mesh pass's.
 */
export async function kernelContact(answer: ContactAnswer, measure: (value: number) => Promise<KernelVerdict | { reason: string }>, budget = KERNEL_CALLS): Promise<KernelContact | { reason: string }> {
  if (!answer.contact) return { reason: "There is no contact to check." };
  const meshValue = answer.mesh?.value ?? answer.value;
  const from = answer.from, dir = Math.sign(answer.searched.to - answer.searched.from) || 1;
  const perUnit = answer.mmPerUnit && answer.mmPerUnit > 0 ? answer.mmPerUnit : 1;
  const ok = (row: KernelVerdict) => row.verdict !== "crossing";
  let calls = 0;
  const said = new Map<number, KernelVerdict>();
  const ask = async (value: number) => {
    calls += 1;
    const here = await measure(value);
    if (!("reason" in here)) said.set(value, here);
    return here;
  };
  const done = (value: number, at: KernelVerdict, meshAnswer: KernelVerdict, reached: boolean, crossingAt?: number): KernelContact => ({
    value, at, meshAnswer, meshValue, backedOff: Math.abs(meshValue - value), backedOffMm: Math.abs(meshValue - value) * perUnit, reached, ...(crossingAt !== undefined ? { crossingAt } : {}), calls,
  });
  const first = await ask(meshValue);
  if ("reason" in first) return first;
  if (ok(first)) return done(meshValue, first, first, true);
  let hi = meshValue;
  let lo = meshValue, low: KernelVerdict | null = null;
  // A pose the kernel calls clear: the solve's own answer when it stopped short, else a step back that doubles.
  let step = Math.max(answer.boundMm ?? 0, answer.toleranceMm) / perUnit;
  let next = answer.value !== meshValue ? answer.value : meshValue - dir * step;
  while (calls < budget) {
    const clamped = dir > 0 ? Math.max(next, from) : Math.min(next, from);
    const here = await ask(clamped);
    if ("reason" in here) return here;
    if (ok(here)) { lo = clamped; low = here; break; }
    hi = clamped;
    if (clamped === from) break;
    step = Math.max(step * 2, Math.abs(meshValue - clamped) * 2);
    next = meshValue - dir * step;
  }
  if (!low) {
    // No pose the kernel calls clear within the budget: the solve's answer stands, and the reply says so.
    return done(answer.value, said.get(answer.value) ?? first, first, false, hi);
  }
  while (calls < budget && Math.abs(hi - lo) * perUnit > answer.toleranceMm) {
    const mid = (lo + hi) / 2;
    const here = await ask(mid);
    if ("reason" in here) return here;
    if (ok(here)) { lo = mid; low = here; } else hi = mid;
  }
  return done(lo, low, first, true, hi);
}

/** Two members at the assembly's present pose: whether they cross by the mesh pass, and their least distance. */
export function pairClearance(assembly: Assembly, poseOf: PoseOf, parts: readonly ContactPart[], a: string, b: string): { crossing: boolean; mm: number; boundMm?: number } | { reason: string } {
  const poses = solveAssembly(assembly, poseOf).poses;
  const partA = parts.find((part) => part.object === a), partB = parts.find((part) => part.object === b);
  const meshA = partA?.positions, meshB = partB?.positions;
  const pa = poses.get(a), pb = poses.get(b);
  if (!meshA || meshA.length < 9 || !meshB || meshB.length < 9 || !pa || !pb) return { reason: "Both parts need a mesh and a pose in the assembly." };
  const state = pairState({ positions: meshA, pose: pa }, { positions: meshB, pose: pb });
  const offA = chordOffsets(partA!), offB = chordOffsets(partB!);
  if (!offA && !offB) return state;
  // How far the true faces may lie from the facets where the meshes are closest (section 6).
  return { ...state, boundMm: meshGap({ positions: meshA, pose: pa }, { positions: meshB, pose: pb }, offA, offB).boundMm };
}
