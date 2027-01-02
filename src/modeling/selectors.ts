/**
 * Face and edge filters. Centres and edge mids are in the part frame, millimetres.
 * A direction matches either way along the edge.
 */
import { pointTriangleDistance } from "./box-tree.ts";
import { faceGaps } from "./frames.ts";

import type { EdgeRow, FaceRow } from "./solid-geometry.ts";
import { cross, dot, scale, sub } from "../vec.ts";

type Vec3 = [number, number, number];

function readVec(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const xyz = value.slice(0, 3);
  if (!xyz.every((item) => typeof item === "number" && Number.isFinite(item))) return null;
  return [xyz[0] as number, xyz[1] as number, xyz[2] as number];
}

function unit(value: Vec3): Vec3 | null {
  const len = Math.hypot(value[0], value[1], value[2]);
  if (len < 1e-12) return null;
  return [value[0] / len, value[1] / len, value[2] / len];
}

/** Degrees between two directions. Faces use the signed angle; edges match either way. */
function directedDeg(a: Vec3, b: Vec3): number {
  const cos = Math.min(1, Math.max(-1, dot(a, b)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function undirectedDeg(a: Vec3, b: Vec3): number {
  const cos = Math.min(1, Math.max(-1, Math.abs(dot(a, b))));
  return (Math.acos(cos) * 180) / Math.PI;
}

function within(input: Record<string, unknown>, aimed: boolean): number | { reason: string } {
  if (!aimed && input.withinDeg === undefined) return 180;
  const value = input.withinDeg === undefined ? 5 : input.withinDeg;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 180) {
    return { reason: "withinDeg must be from 0 to 180." };
  }
  return value;
}

function onPlane(point: Vec3, face: FaceRow): boolean {
  if (!face.normal) return false;
  return Math.abs(dot(sub(point, face.centre), face.normal)) <= 0.05;
}

function inBox(point: Vec3, face: FaceRow): boolean {
  const slack = 0.05;
  return point.every((value, axis) => value >= face.bbox.min[axis] - slack && value <= face.bbox.max[axis] + slack);
}

/** `mesh` is for a curved face, whose edges no plane holds. */
export function edgeOnFace(edge: EdgeRow, face: FaceRow, mesh?: FaceMesh): boolean {
  if (face.kind !== "plane" && mesh) return onRim(edge, rimOf(mesh, face.index));
  return onPlane(edge.start, face) && onPlane(edge.end, face) && inBox(edge.start, face) && inBox(edge.end, face);
}

function boxDistance(point: Vec3, face: FaceRow): number {
  let sum = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const value = point[axis];
    const low = face.bbox.min[axis];
    const high = face.bbox.max[axis];
    const gap = value < low ? low - value : value > high ? value - high : 0;
    sum += gap * gap;
  }
  return Math.sqrt(sum);
}

type FaceMesh = { positions: ArrayLike<number>; triangles: ArrayLike<number> };

const trianglesOf = new WeakMap<object, Map<number, number[]>>();

/** The triangle indexes of each face, built once per mesh. */
function trianglesByFace(mesh: FaceMesh): Map<number, number[]> {
  const held = trianglesOf.get(mesh.triangles as object);
  if (held) return held;
  const byFace = new Map<number, number[]>();
  const count = Math.min(mesh.triangles.length, Math.floor(mesh.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    const face = mesh.triangles[tri]!;
    const list = byFace.get(face);
    if (list) list.push(tri);
    else byFace.set(face, [tri]);
  }
  trianglesOf.set(mesh.triangles as object, byFace);
  return byFace;
}

type Rim = readonly (readonly [Vec3, Vec3])[];
const rims = new WeakMap<object, Map<number, Rim>>();

/** The sides of a face's triangles that only one of them has: its rim. A seam has a triangle on both sides, so it is none. */
function rimOf(mesh: FaceMesh, face: number): Rim {
  const held = rims.get(mesh.positions as object) ?? new Map<number, Rim>();
  rims.set(mesh.positions as object, held);
  const kept = held.get(face);
  if (kept) return kept;
  const sides = new Map<string, readonly [Vec3, Vec3] | null>(), name = (p: Vec3) => p.map((v) => Math.round(v * 1e3)).join();
  for (const tri of trianglesByFace(mesh).get(face) ?? []) {
    const corner = (k: number): Vec3 => [0, 1, 2].map((axis) => mesh.positions[tri * 9 + k * 3 + axis]!) as Vec3;
    for (const k of [0, 1, 2]) {
      const side = [corner(k), corner((k + 1) % 3)] as const, [from, to] = side.map(name).sort();
      // At a sphere's pole a side has no length.
      if (from !== to) sides.set(`${from}|${to}`, sides.has(`${from}|${to}`) ? null : side);
    }
  }
  const rim = [...sides.values()].filter((side) => side !== null);
  held.set(face, rim);
  return rim;
}

/** Whether the edge runs along a rim: its ends are corners of it, and its middle is on it but for the meshes' chords. */
function onRim(edge: EdgeRow, rim: Rim): boolean {
  const near = (p: Vec3, mm: number) => rim.some(([a, b]) => pointTriangleDistance(p, a, b, b) <= mm);
  return near(edge.start, 0.02) && near(edge.end, 0.02) && near(edge.mid, 0.12);
}

/**
 * A point of `face` just inside it, beside the edge's middle: the centre of the face's triangle nearest to that
 * middle, since the face's own centre of area can lie on the far side of a reflex edge. The face's centre when no mesh
 * is given.
 */
function insidePoint(face: FaceRow, mid: Vec3, mesh?: FaceMesh): Vec3 {
  const list = mesh ? trianglesByFace(mesh).get(face.index) : undefined;
  if (!mesh || !list) return face.centre;
  let best: Vec3 = face.centre;
  let gap = Infinity;
  for (const tri of list) {
    const at = tri * 9;
    const p = mesh.positions;
    const a: Vec3 = [p[at]!, p[at + 1]!, p[at + 2]!];
    const b: Vec3 = [p[at + 3]!, p[at + 4]!, p[at + 5]!];
    const c: Vec3 = [p[at + 6]!, p[at + 7]!, p[at + 8]!];
    const d = pointTriangleDistance(mid, a, b, c);
    if (d < gap - 1e-9) {
      gap = d;
      best = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    }
  }
  return best;
}

type Facet = { corners: Vec3[]; normal: Vec3 };

/** The triangles of `face` with their normals, and the one beside the edge's middle. */
function facetBeside(mesh: FaceMesh, face: number, mid: Vec3): { facet: Facet; turn: number } | null {
  const facets = (trianglesByFace(mesh).get(face) ?? []).flatMap((tri): Facet[] => {
    const corners = [0, 1, 2].map((k) => [0, 1, 2].map((axis) => mesh.positions[tri * 9 + k * 3 + axis]!) as Vec3);
    const normal = unit(cross(sub(corners[1]!, corners[0]!), sub(corners[2]!, corners[0]!)));
    return normal ? [{ corners, normal }] : [];
  });
  // The one with a side along the edge: a triangle that only touches the middle with a corner is not beside it.
  const gap = (facet: Facet) => Math.min(...[0, 1, 2].map((k) => pointTriangleDistance(mid, facet.corners[k]!, facet.corners[(k + 1) % 3]!, facet.corners[(k + 1) % 3]!)));
  const facet = facets.reduce<[Facet, number] | null>((best, one) => { const mm = gap(one); return !best || mm < best[1] - 1e-9 ? [one, mm] : best; }, null)?.[0];
  if (!facet) return null;
  // A strip of a curved face is two flat triangles, so the next strip may only meet this one at a corner.
  const meets = (a: Facet) => a.corners.some((p) => facet.corners.some((q) => Math.hypot(...sub(p, q)) < 1e-3));
  return { facet, turn: Math.max(0, ...facets.filter(meets).map((one) => directedDeg(one.normal, facet.normal))) };
}

/**
 * `convexEdge` where a face is curved: the two faces' triangles beside the edge's middle. Facets meet at an angle on a
 * smooth seam too, about half of what each face turns from one facet to the next, so only a fold well over that is an edge.
 */
function foldAt(edge: EdgeRow, faces: readonly FaceRow[], mesh: FaceMesh): boolean | null {
  const touching = faces.filter((face) => edgeOnFace(edge, face, mesh) && onRim(edge, rimOf(mesh, face.index)));
  if (touching.length !== 2) return null;
  const [a, b] = touching.map((face) => facetBeside(mesh, face.index, edge.mid));
  if (!a || !b || directedDeg(a.facet.normal, b.facet.normal) < 2 + 0.7 * (a.turn + b.turn)) return null;
  const over = Math.max(...b.facet.corners.map((p) => dot(a.facet.normal, sub(p, a.facet.corners[0]!))));
  const under = Math.min(...b.facet.corners.map((p) => dot(a.facet.normal, sub(p, a.facet.corners[0]!))));
  return -under > over;
}

/**
 * Whether the edge is convex (true), concave (false), or neither (null: smooth, a seam between coplanar faces, one
 * face, or a curved face). It reads the two flat faces that meet at the edge: walking from the edge into the second
 * face, a convex edge falls behind the first face's plane and a concave one rises in front of it. Only those two
 * faces are read, so the rest of the part does not matter. Where a face is curved its mesh beside the edge is read (`foldAt`).
 */
function convexEdge(edge: EdgeRow, faces: readonly FaceRow[], mesh?: FaceMesh): boolean | null {
  const touching = faces.filter((face) => face.kind === "plane" && face.normal && edgeOnFace(edge, face));
  if (touching.length < 2) return mesh ? foldAt(edge, faces, mesh) : null;
  const along = unit(sub(edge.end, edge.start)) ?? (edge.dir ? unit(edge.dir) : null);
  if (!along) return null;
  let verdict: boolean | null = null;
  for (let i = 0; i < touching.length; i += 1) {
    for (let j = 0; j < touching.length; j += 1) {
      if (i === j) continue;
      const n1 = unit(touching[i]!.normal!);
      const n2 = unit(touching[j]!.normal!);
      if (!n1 || !n2) continue;
      const fold = cross(n1, n2);
      if (Math.hypot(fold[0], fold[1], fold[2]) < 1e-3) continue;
      const inward = sub(insidePoint(touching[j]!, edge.mid, mesh), edge.mid);
      const flat = sub(sub(inward, scale(along, dot(inward, along))), scale(n2, dot(inward, n2)));
      const into = unit(flat);
      if (!into) continue;
      const rise = dot(n1, into);
      if (Math.abs(rise) < 1e-6) continue;
      const convex = rise < 0;
      if (verdict === null) verdict = convex;
      else if (verdict !== convex) return null;
    }
  }
  return verdict;
}

/**
 * The faces that match `input`. --- 3.1 F13. With `nearPoint` every match is kept, nearest first by the distance from
 * the point to the face itself (`distanceMm`), larger faces first on a tie: a box around a curved or slanted face held
 * points nowhere near it, and a point a little off every face matched none. Without the mesh, the faces' boxes stand in.
 */
export function facesMatching(faces: readonly FaceRow[], input: Record<string, unknown>, mesh?: { positions: ArrayLike<number>; triangles: ArrayLike<number> }): (FaceRow & { distanceMm?: number })[] | { reason: string } {
  const aimed = input.normal !== undefined;
  const normal = aimed ? readVec(input.normal) : null;
  if (aimed && !normal) return { reason: "normal is three numbers." };
  const direction = normal ? unit(normal) : null;
  if (normal && !direction) return { reason: "normal needs a direction." };
  const span = within(input, aimed);
  if (typeof span !== "number") return span;
  if (input.kind !== undefined && !["plane", "cylinder", "cone", "sphere", "other"].includes(String(input.kind))) return { reason: "kind is plane, cylinder, cone, sphere, or other." };
  if (input.areaMinMm2 !== undefined && (typeof input.areaMinMm2 !== "number" || !(input.areaMinMm2 >= 0))) {
    return { reason: "areaMinMm2 must be a number of square millimetres." };
  }
  const near = input.nearPoint !== undefined ? readVec(input.nearPoint) : null;
  if (input.nearPoint !== undefined && !near) return { reason: "nearPoint is three numbers." };
  const matched = faces.filter((face) => {
    if (direction) {
      if (!face.normal) return false;
      const faceDir = unit(face.normal);
      if (!faceDir || directedDeg(faceDir, direction) > span) return false;
    }
    if (input.kind && face.kind !== input.kind) return false;
    if (typeof input.areaMinMm2 === "number" && face.areaMm2 < input.areaMinMm2) return false;
    return true;
  });
  if (!near) return matched;
  const gap = mesh ? faceGaps(near, mesh, new Set(matched.map((face) => face.index))) : null;
  const distance = (face: FaceRow) => gap?.get(face.index) ?? boxDistance(near, face);
  return matched
    .map((face) => ({ ...face, distanceMm: Math.round(distance(face) * 1000) / 1000 }))
    .sort((a, b) => a.distanceMm - b.distanceMm || b.areaMm2 - a.areaMm2);
}

export function edgesMatching(
  edges: readonly EdgeRow[],
  faces: readonly FaceRow[],
  input: Record<string, unknown>,
  mesh?: FaceMesh,
): EdgeRow[] | { reason: string } {
  const aimed = input.direction !== undefined;
  const raw = aimed ? readVec(input.direction) : null;
  if (aimed && !raw) return { reason: "direction is three numbers." };
  const direction = raw ? unit(raw) : null;
  if (raw && !direction) return { reason: "direction needs a direction." };
  const span = within(input, aimed);
  if (typeof span !== "number") return span;
  if (input.lengthMinMm !== undefined && (typeof input.lengthMinMm !== "number" || !(input.lengthMinMm >= 0))) {
    return { reason: "lengthMinMm must be a number of millimetres." };
  }
  if (input.convex !== undefined && typeof input.convex !== "boolean") return { reason: "convex must be true or false." };
  let on: FaceRow | undefined;
  if (input.onFace !== undefined) {
    if (typeof input.onFace !== "number" || !Number.isInteger(input.onFace)) return { reason: "onFace is a face index, or a flat face selector {normal, withinDeg, nearPoint}." };
    on = faces.find((face) => face.index === input.onFace);
    if (!on) return { reason: "That face is not on this solid." };
  }
  return edges.filter((edge) => {
    if (direction) {
      if (!edge.dir) return false;
      const edgeDir = unit(edge.dir);
      if (!edgeDir || undirectedDeg(edgeDir, direction) > span) return false;
    }
    if (typeof input.lengthMinMm === "number" && edge.lengthMm < input.lengthMinMm) return false;
    if (on && !edgeOnFace(edge, on, mesh)) return false;
    if (typeof input.convex === "boolean" && convexEdge(edge, faces, mesh) !== input.convex) return false;
    return true;
  });
}
