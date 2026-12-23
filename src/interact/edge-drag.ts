/**
 * P2. In Edge mode a drag of an edge does the one thing chosen beside Edge: move it (./edge-move.ts), fillet it, or
 * chamfer it. This file has the fillet and the chamfer: the size is how far it is pulled across the edge. Several picked
 * edges are rounded together when the one dragged is among them. The kernel's `maxMm` clamps the size.
 */

import { boxCandidates, type RayTree } from "../model-view/ray-tree.ts";
import type { Ray } from "./drag-axis.ts";
import type { Vec3 } from "../model-blend.ts";
import type { BlendSide } from "./ghosts.ts";
import { edgeAnchor, normalize, scale } from "../model-drag.ts";
import { faceBoundarySegments } from "../model-select.ts";
import { formatMm } from "../model-plane.ts";

export type { Ray, Vec3 };

/** Below this the drag was a click, and nothing is applied. The fillet handle uses the same floor. */
export const EDGE_MIN_MM = 0.05;
/** Shift snaps the radius to this, as the fillet handle does. */
export const EDGE_STEP_MM = 0.5;
/** A face boundary this close to the edge's midpoint, in millimetres, is one of the edge's faces. */
export const EDGE_FACE_MM = 0.05;
/** Tab reopens the drag on the step just made, for this long. */
export const EDGE_EDIT_MS = 3000;
/** Faces meeting at an edge closer than this to flat (cos 3°) are tangent: there is no corner to round. */
export const EDGE_SMOOTH_COS = Math.cos((3 * Math.PI) / 180);

export type BlendKind = "fillet" | "chamfer";

/** What a drag of an edge does, as chosen beside Edge. */
export type EdgeAction = "move" | "tilt" | BlendKind;
export const EDGE_ACTIONS: readonly EdgeAction[] = ["move", "tilt", "fillet", "chamfer"];

/** Move and Tilt take the edge somewhere else; the other two round it or bevel it. */
export const goesSomewhere = (action: EdgeAction): action is "move" | "tilt" => action === "move" || action === "tilt";

/**
 * The edges a drag moves. The hovered edge alone, unless it is already selected: then every
 * selected edge, in the order they were picked.
 */
export function edgeDragEdges(hover: number, selected: readonly number[]): number[] {
  const edges: number[] = [];
  for (const id of selected) if (!edges.includes(id)) edges.push(id);
  return edges.includes(hover) ? edges : [hover];
}

/**
 * Up to two faces whose outline passes through the edge's midpoint. A corner brings several faces
 * within reach of an endpoint, so the midpoint is what picks out the edge's own faces.
 */
export function facesOnEdge(positions: ArrayLike<number>, triangles: ArrayLike<number>, points: ArrayLike<number>): number[] {
  const mid = edgeAnchor(points, [0, 0, 0])?.point;
  if (!mid) return [];
  const boundary = boundaryOf(positions, triangles);
  const hits: { face: number; dist: number }[] = [];
  for (const [face, flat] of boundary) {
    let dist = Infinity;
    for (let i = 0; i + 5 < flat.length; i += 6) {
      const a: Vec3 = [flat[i]!, flat[i + 1]!, flat[i + 2]!];
      const b: Vec3 = [flat[i + 3]!, flat[i + 4]!, flat[i + 5]!];
      dist = Math.min(dist, segmentDistance(mid, a, b));
    }
    if (dist <= EDGE_FACE_MM) hits.push({ face, dist });
  }
  hits.sort((a, b) => a.dist - b.dist || a.face - b.face);
  return hits.slice(0, 2).map((hit) => hit.face);
}

/**
 * Whether the edge is smooth: every triangle that touches its midpoint along a side faces the same way, as on a
 * fillet's own edges or a cylinder's seam. A fillet or a chamfer there has no corner to work on. `exact` is the
 * kernel's own normals, nine a triangle, where the mesh has them; without them the facets are compared.
 */
export function edgeIsSmooth(positions: ArrayLike<number>, triangles: ArrayLike<number>, points: ArrayLike<number>, exact?: ArrayLike<number>): boolean {
  let mid = edgeAnchor(points, [0, 0, 0])?.point;
  if (!mid) return false;
  // On a curved edge the middle of a chord is off the curve; the drawn point nearest to it is on it, in any mesh.
  if (exact && points.length > 6) {
    const middle = mid;
    let best = Infinity;
    for (let i = 0; i + 2 < points.length; i += 3) {
      const gap = Math.hypot(points[i]! - middle[0], points[i + 1]! - middle[1], points[i + 2]! - middle[2]);
      if (gap < best) {
        best = gap;
        mid = [points[i]!, points[i + 1]!, points[i + 2]!];
      }
    }
  }
  const normals: Vec3[] = [];
  const count = Math.min(triangles.length, Math.floor(positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    const base = tri * 9;
    // Most triangles are nowhere near the midpoint: a box test leaves the few that may touch it.
    let far = false;
    for (let axis = 0; axis < 3 && !far; axis += 1) {
      const p0 = positions[base + axis] ?? 0;
      const p1 = positions[base + 3 + axis] ?? 0;
      const p2 = positions[base + 6 + axis] ?? 0;
      far = mid[axis]! < Math.min(p0, p1, p2) - EDGE_FACE_MM || mid[axis]! > Math.max(p0, p1, p2) + EDGE_FACE_MM;
    }
    if (far) continue;
    const corner = (i: number): Vec3 => [positions[base + i * 3] ?? 0, positions[base + i * 3 + 1] ?? 0, positions[base + i * 3 + 2] ?? 0];
    const a = corner(0);
    const b = corner(1);
    const c = corner(2);
    const touches = segmentDistance(mid, a, b) <= EDGE_FACE_MM || segmentDistance(mid, b, c) <= EDGE_FACE_MM || segmentDistance(mid, c, a) <= EDGE_FACE_MM;
    if (!touches) continue;
    if (exact) {
      // The surface's own direction where this triangle meets the edge. A facet's leans by half the angle it spans, which
      // on a small round is far more than the 3° told apart here.
      const ends = [[a, 0, b, 3], [b, 3, c, 6], [c, 6, a, 0]] as const;
      const [p, i, q, j] = ends.find(([from, , to]) => segmentDistance(mid!, from, to) <= EDGE_FACE_MM)!;
      const near = Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]);
      const other = Math.hypot(q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]);
      // Equally near, as on a straight edge: every triangle takes the same end.
      const first = Math.abs(near - other) > 1e-4 ? near < other : p[0] - q[0] || p[1] - q[1] || p[2] - q[2];
      const at = base + (first === true || (typeof first === "number" && first < 0) ? i : j);
      normals.push([exact[at]!, exact[at + 1]!, exact[at + 2]!]);
      continue;
    }
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length > 1e-12) normals.push([n[0] / length, n[1] / length, n[2] / length]);
  }
  if (normals.length < 2) return false;
  for (let i = 0; i < normals.length; i += 1) {
    for (let j = i + 1; j < normals.length; j += 1) {
      const p = normals[i]!;
      const q = normals[j]!;
      if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] < EDGE_SMOOTH_COS) return false;
    }
  }
  return true;
}

/**
 * The edge's points with the two faces at each, read from the mesh triangles that touch the point along a side. A
 * point where the faces meet flat is left out: the blend has no corner there. Read once per edge, when its ghost is
 * first drawn, so the drag only rebuilds the strip.
 */
export function edgeSides(positions: ArrayLike<number>, triangles: ArrayLike<number>, points: ArrayLike<number>, tree?: RayTree): BlendSide[] {
  const samples: Vec3[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const point: Vec3 = [points[i]!, points[i + 1]!, points[i + 2]!];
    const prev = samples[samples.length - 1];
    if (!prev || Math.hypot(point[0] - prev[0], point[1] - prev[1], point[2] - prev[2]) > 1e-6) samples.push(point);
  }
  if (samples.length < 2) return [];
  // An end of the edge is a corner that a third face touches too, so its faces are read half way along its segment.
  const last = samples.length - 1;
  const half = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const probes = samples.map((sample, index) => (index === 0 ? half(sample, samples[1]!) : index === last ? half(samples[last - 1]!, sample) : sample));
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const sample of samples) {
    for (let axis = 0; axis < 3; axis += 1) {
      lo[axis] = Math.min(lo[axis]!, sample[axis]! - EDGE_FACE_MM);
      hi[axis] = Math.max(hi[axis]!, sample[axis]! + EDGE_FACE_MM);
    }
  }
  const touching: { normal: Vec3; centre: Vec3 }[][] = samples.map(() => []);
  const count = Math.min(triangles.length, Math.floor(positions.length / 9));
  const candidates = tree ? boxCandidates(tree, lo, hi) : null;
  const limit = candidates?.length ?? count;
  for (let i = 0; i < limit; i++) {
    const tri = candidates ? candidates[i]! : i;
    if (tri >= count) break;
    const base = tri * 9;
    const a: Vec3 = [positions[base]!, positions[base + 1]!, positions[base + 2]!];
    const b: Vec3 = [positions[base + 3]!, positions[base + 4]!, positions[base + 5]!];
    const c: Vec3 = [positions[base + 6]!, positions[base + 7]!, positions[base + 8]!];
    let away = false;
    for (let axis = 0; axis < 3 && !away; axis += 1) away = Math.max(a[axis]!, b[axis]!, c[axis]!) < lo[axis]! || Math.min(a[axis]!, b[axis]!, c[axis]!) > hi[axis]!;
    if (away) continue;
    let normal: Vec3 | null = null;
    probes.forEach((sample, index) => {
      for (let axis = 0; axis < 3; axis += 1) {
        if (sample[axis]! < Math.min(a[axis]!, b[axis]!, c[axis]!) - EDGE_FACE_MM || sample[axis]! > Math.max(a[axis]!, b[axis]!, c[axis]!) + EDGE_FACE_MM) return;
      }
      if (segmentDistance(sample, a, b) > EDGE_FACE_MM && segmentDistance(sample, b, c) > EDGE_FACE_MM && segmentDistance(sample, c, a) > EDGE_FACE_MM) return;
      if (!normal) {
        const n: Vec3 = [
          (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
          (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
          (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
        ];
        const length = Math.hypot(n[0], n[1], n[2]);
        if (!(length > 1e-12)) return;
        normal = [n[0] / length, n[1] / length, n[2] / length];
      }
      touching[index]!.push({ normal, centre: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3] });
    });
  }
  const out: BlendSide[] = [];
  samples.forEach((at, index) => {
    const near = touching[index]!;
    const first = near[0];
    if (!first) return;
    let other = first;
    for (const item of near) if (dot3(item.normal, first.normal) < dot3(other.normal, first.normal)) other = item;
    if (dot3(other.normal, first.normal) >= EDGE_SMOOTH_COS) return;
    const prev = samples[Math.max(0, index - 1)]!;
    const next = samples[Math.min(samples.length - 1, index + 1)]!;
    const along = normalize([next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]]);
    const into = (centre: Vec3, normal: Vec3): Vec3 => {
      let v: Vec3 = [centre[0] - at[0], centre[1] - at[1], centre[2] - at[2]];
      v = sub3(v, scale(along, dot3(v, along)));
      v = sub3(v, scale(normal, dot3(v, normal)));
      return normalize(v);
    };
    out.push({
      at,
      n1: first.normal,
      n2: other.normal,
      w1: into(first.centre, first.normal),
      w2: into(other.centre, other.normal),
      // Convex when the second face runs below the first face's plane.
      convex: dot3(first.normal, sub3(other.centre, at)) < 0,
      step: index,
    });
  });
  return out;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** A typed size a fillet or a chamfer can be: a refusal sentence for 0, a negative number, or a size too small. */
export function edgeSizeRefusal(kind: BlendKind, size: number): string | null {
  if (Number.isFinite(size) && size >= EDGE_MIN_MM) return null;
  return kind === "fillet" ? `A fillet needs a radius of at least ${EDGE_MIN_MM} mm.` : `A chamfer needs a distance of at least ${EDGE_MIN_MM} mm.`;
}

const boundaries = new WeakMap<object, { triangles: ArrayLike<number>; segments: Map<number, number[]> }>();

/** Each face's outline, read once per mesh: every hovered edge asks for it. */
function boundaryOf(positions: ArrayLike<number>, triangles: ArrayLike<number>): Map<number, number[]> {
  const key = positions as unknown as object;
  const kept = boundaries.get(key);
  if (kept && kept.triangles === triangles) return kept.segments;
  const segments = faceBoundarySegments(positions, triangles);
  boundaries.set(key, { triangles, segments });
  return segments;
}

/**
 * The size for a pull of this many millimetres across the edge: half millimetres with Shift, the pointer's own hundredths
 * with Ctrl, else tenths, and never past the largest that fits.
 */
export function blendSize(mm: number, input: { round?: boolean; fine?: boolean; max?: number | null } = {}): number {
  const step = input.round ? EDGE_STEP_MM : input.fine ? 0.01 : 0.1;
  const size = Math.max(0, Math.round(mm / step) * step);
  const most = input.max != null && input.max > 0 ? input.max : Infinity;
  return Math.round(Math.min(size, most) * 1e4) / 1e4;
}

export function edgeDragOp(kind: BlendKind, edges: readonly number[], size: number): { kind: BlendKind; edges: number[]; size: number } {
  return { kind, edges: [...edges], size };
}

/** A smooth edge has no corner to work on, whatever is chosen. */
export const SMOOTH_EDGE = "This edge is smooth: there is no corner here to move or round.";

/** While the pointer is on an edge and no drag has started: the one thing a drag does. */
export function edgeHoverHint(action: EdgeAction, count: number): string {
  if (action === "tilt") return "Drag to tilt this edge: this end goes, the end with the dot stays. Or type how far";
  const what = count > 1 ? `these ${count} edges` : "this edge";
  return `Drag to ${action} ${what}, or type ${action === "move" ? "how far" : "a size"}`;
}

/** The live size, and why it stopped growing when the probe named a largest size. */
export function edgeDragNote(kind: BlendKind, size: number, maxMm: number | null): string {
  const line = `${kind === "fillet" ? "Fillet" : "Chamfer"} ${formatMm(size)} mm.`;
  if (maxMm != null && maxMm > 0 && size >= maxMm - 1e-6) return `${line} The largest that fits is ${formatMm(maxMm)} mm.`;
  return line;
}

/** A probe that refused, in the same words the panel uses, including the largest size when it named one. */
export function edgeDragRefusal(error: string, maxMm: number | null): string {
  const sentence = error.endsWith(".") ? error : `${error}.`;
  const max = maxMm != null && maxMm > 0 ? ` The largest that fits is ${formatMm(maxMm)} mm.` : "";
  return `${sentence}${max}`;
}

/** After the step is applied. Tab, for a few seconds, reopens the drag on it. */
export function edgeAppliedNote(kind: BlendKind, size: number): string {
  return `${kind === "fillet" ? "Fillet" : "Chamfer"} ${formatMm(size)} mm · Tab to edit`;
}

/** Whether Tab still reopens the step made at `started`. */
export function tabStillOpen(started: number, now: number, windowMs = EDGE_EDIT_MS): boolean {
  return now >= started && now - started <= windowMs;
}

function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const length2 = abx * abx + aby * aby + abz * abz;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / length2));
  return Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t), p[2] - (a[2] + abz * t));
}

/** A solid's meshes: the one everything reads, and the finer one the view draws, which has the kernel's own normals. */
export interface SmoothSolid {
  positions: ArrayLike<number>;
  triangles: ArrayLike<number>;
  normals?: ArrayLike<number>;
  display?: { positions: ArrayLike<number>; normals?: ArrayLike<number>; triangles: ArrayLike<number> };
}

/** `edgeIsSmooth` on the best mesh the solid has. */
export function smoothEdge(solid: SmoothSolid, points: ArrayLike<number>): boolean {
  const mesh = solid.display?.normals ? solid.display : solid;
  return edgeIsSmooth(mesh.positions, mesh.triangles, points, mesh.normals);
}
