/**
 * The feature a Measure point lands on near a ray hit, for any mesh a view draws: Model's open solid and its grey
 * neighbours, and every object in Prepare. The features of one mesh are built once and held with it.
 */
import * as THREE from "three";
import { circlesOf, faceCentre, featuresOf, nearestFeature, rememberedFaceArea, type FeatureSet, type MeasureKind, type Vec3 } from "./measure-snap.ts";
import type { Affine } from "./model-space.ts";
import type { ParsedSolid } from "./model-reply.ts";
import { cylinderJoint } from "./pose-cylinder.ts";
import { cylinderKind, oppositeGap } from "./pose-loop-pick.ts";

/** A Measure point snaps to a feature this close to the pointer on screen. */
export const MEASURE_SNAP_PX = 10;

interface Held {
  set: FeatureSet;
  faces: Map<number, Vec3 | null>;
}

const held = new WeakMap<Float32Array, Held>();

function heldFor(positions: Float32Array, curves: readonly ArrayLike<number>[] | undefined): Held {
  let entry = held.get(positions);
  if (!entry) {
    entry = { set: featuresOf(positions, curves), faces: new Map() };
    held.set(positions, entry);
  }
  return entry;
}

/** Build the features of a mesh ahead of the first hover on it: on a large part that pass is a visible hitch. */
export function warmFeatures(positions: Float32Array, curves?: readonly ArrayLike<number>[]): void {
  heldFor(positions, curves);
}

export interface FeatureAt {
  /** In the world of the mesh's parent: where the feature is. */
  at: THREE.Vector3;
  kind: MeasureKind;
}

/**
 * The corner, edge middle, face middle, box point or circle centre nearest the pointer, where `hit` struck `mesh`, or
 * null when nothing is within `MEASURE_SNAP_PX` of the pointer on screen. `curves` are the B-rep edges of the mesh's
 * solid, when it has them. The mesh's world matrix must be current.
 */
export function featureAtHit(hit: THREE.Intersection, mesh: THREE.Mesh, camera: THREE.PerspectiveCamera, canvas: HTMLElement, curves?: readonly ArrayLike<number>[]): FeatureAt | null {
  const positions = mesh.geometry.getAttribute("position").array as Float32Array;
  const entry = heldFor(positions, curves);
  const height = Math.max(1, canvas.clientHeight);
  const perPx = (2 * camera.position.distanceTo(hit.point) * Math.tan((camera.fov * Math.PI) / 360)) / height;
  const local = mesh.worldToLocal(hit.point.clone());
  let face: Vec3 | null = null;
  if (hit.faceIndex != null) {
    if (!entry.faces.has(hit.faceIndex)) faceCentre(positions, hit.faceIndex, entry.faces);
    face = entry.faces.get(hit.faceIndex) ?? null;
  }
  const rect = canvas.getBoundingClientRect();
  const pointer = hit.point.clone().project(camera);
  const probe = new THREE.Vector3();
  const fromPointer = (at: Vec3) => {
    probe.set(at[0], at[1], at[2]).applyMatrix4(mesh.matrixWorld).project(camera);
    return Math.hypot(((probe.x - pointer.x) / 2) * rect.width, ((probe.y - pointer.y) / 2) * rect.height);
  };
  // Space is searched four pixels' worth wide, so a face seen at a slant still finds what is near the pointer on screen.
  const found = nearestFeature(entry.set, [local.x, local.y, local.z], MEASURE_SNAP_PX * perPx * 4, face, { px: MEASURE_SNAP_PX, from: fromPointer });
  if (!found) return null;
  return { at: mesh.localToWorld(new THREE.Vector3(found.at[0], found.at[1], found.at[2])), kind: found.kind };
}

/**
 * What a click reads. The pointer-move snap above never calls these: a move stays `nearestFeature`, and a click may
 * cast one ray or ask for one distance.
 */
export interface ClickRead {
  text: string;
  normal?: Vec3;
  face?: number;
  noDiameter?: boolean;
}

export interface PartMesh {
  positions: Float32Array;
  pose: Affine;
}

/** The far face of a wall must turn back within this angle. The same limit as `WALL_FACING_DEG` in thin.ts. */
const WALL_FACING = -Math.cos((45 * Math.PI) / 180);

function mm(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function sentence(parts: string[]): string {
  return parts.length === 0 ? "" : `${parts.join(". ")}.`;
}

function unit(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : null;
}

function triNormal(pos: ArrayLike<number>, tri: number): Vec3 | null {
  const o = tri * 9;
  const ax = pos[o]!, ay = pos[o + 1]!, az = pos[o + 2]!;
  const bx = pos[o + 3]!, by = pos[o + 4]!, bz = pos[o + 5]!;
  const cx = pos[o + 6]!, cy = pos[o + 7]!, cz = pos[o + 8]!;
  return unit([(by - ay) * (cz - az) - (bz - az) * (cy - ay), (bz - az) * (cx - ax) - (bx - ax) * (cz - az), (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)]);
}

function pointOnFace(solid: ParsedSolid, face: number): Vec3 | null {
  for (let i = 0; i < solid.triangles.length; i += 1) {
    if (solid.triangles[i] !== face) continue;
    const o = i * 9;
    return [solid.positions[o]!, solid.positions[o + 1]!, solid.positions[o + 2]!];
  }
  return null;
}

function faceNormalOf(solid: ParsedSolid, face: number): Vec3 | null {
  const given = solid.faces[face]?.normal;
  if (given) {
    const n = unit(given);
    if (n) return n;
  }
  for (let i = 0; i < solid.triangles.length; i += 1) {
    if (solid.triangles[i] !== face) continue;
    const n = triNormal(solid.positions, i);
    if (n) return n;
  }
  return null;
}

/** One inward ray from the triangle's centre. The distance is to the first face that turns back toward this one. */
function rayThickness(pos: Float32Array, tri: number, inward: Vec3): number | null {
  const o = tri * 9;
  const origin = [
    (pos[o]! + pos[o + 3]! + pos[o + 6]!) / 3 + inward[0] * 1e-4,
    (pos[o + 1]! + pos[o + 4]! + pos[o + 7]!) / 3 + inward[1] * 1e-4,
    (pos[o + 2]! + pos[o + 5]! + pos[o + 8]!) / 3 + inward[2] * 1e-4,
  ];
  const count = Math.floor(pos.length / 9);
  let best: number | null = null;
  for (let other = 0; other < count; other += 1) {
    if (other === tri) continue;
    const hit = rayTri(origin, inward, pos, other);
    if (hit == null) continue;
    const far = triNormal(pos, other);
    if (!far) continue;
    const back = far[0] * inward[0] + far[1] * inward[1] + far[2] * inward[2];
    if (-back > WALL_FACING) continue;
    if (best == null || hit < best) best = hit;
  }
  return best == null ? null : best + 1e-4;
}

/** Möller–Trumbore. `t` along `dir` from `orig`, or null when the ray misses the triangle. */
function rayTri(orig: number[], dir: Vec3, pos: ArrayLike<number>, tri: number): number | null {
  const o = tri * 9;
  const ax = pos[o]!, ay = pos[o + 1]!, az = pos[o + 2]!;
  const e1x = pos[o + 3]! - ax, e1y = pos[o + 4]! - ay, e1z = pos[o + 5]! - az;
  const e2x = pos[o + 6]! - ax, e2y = pos[o + 7]! - ay, e2z = pos[o + 8]! - az;
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const tx = orig[0]! - ax, ty = orig[1]! - ay, tz = orig[2]! - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-4 ? t : null;
}

/** A B-rep face: a cylinder's diameter and axial length, or a flat face's area and the wall behind it. */
export function readSolidClick(solid: ParsedSolid, face: number): ClickRead {
  const row = solid.faces[face];
  const normal = faceNormalOf(solid, face) ?? undefined;
  if (!row) return { text: "", face, normal };
  if (row.surface === "cylinder" && row.radiusMm) {
    const joint = cylinderJoint(solid, face);
    if (joint) {
      const kind = cylinderKind(solid, face, joint.pivot, joint.axis);
      const along = kind === "hole" ? "depth" : "along the axis";
      const word = kind === "hole" ? "Hole" : "Pin";
      return { text: `${word} Ø${mm(row.radiusMm * 2)}, ${mm(joint.span)} mm ${along}.`, normal, face };
    }
  }
  const parts: string[] = [];
  if (!row.surface && row.areaMm2 > 0) parts.push(`Face ${mm(row.areaMm2)} mm²`);
  if (!row.surface && normal) {
    const at = pointOnFace(solid, face);
    const gap = at ? oppositeGap(solid, { normal: [normal[0], normal[1], normal[2]], point: [at[0], at[1], at[2]] }) : null;
    if (gap != null) parts.push(`${mm(gap)} mm to the opposite face`);
  }
  return { text: sentence(parts), normal, face };
}

/** A triangle of a mesh with no B-rep: the flat region's area, one inward ray, and no diameter. */
export function readMeshClick(positions: Float32Array, tri: number): ClickRead {
  let area = rememberedFaceArea(positions, tri);
  if (area == null) {
    faceCentre(positions, tri);
    area = rememberedFaceArea(positions, tri) ?? 0;
  }
  const outward = triNormal(positions, tri);
  const parts: string[] = [];
  if (area > 0) parts.push(`Flat region ${mm(area)} mm²`);
  if (outward) {
    const thick = rayThickness(positions, tri, [-outward[0], -outward[1], -outward[2]]);
    if (thick != null) parts.push(`${mm(thick)} mm to the opposite face`);
  }
  const body = sentence(parts);
  return { text: body ? `${body} No diameter.` : "No diameter.", normal: outward ?? undefined, noDiameter: true };
}

export interface FaceAim {
  normal: Vec3;
}

/** Two faces. Parallel faces lead with the distance. A mesh has the angle and no kernel distance. */
export function pairSentence(a: FaceAim, b: FaceAim, opts: { distanceMm?: number }): string {
  const an = unit(a.normal);
  const bn = unit(b.normal);
  if (!an || !bn) return opts.distanceMm != null ? `${mm(opts.distanceMm)} mm apart.` : "";
  const dot = an[0] * bn[0] + an[1] * bn[1] + an[2] * bn[2];
  const angle = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
  const parallel = angle <= 1 || angle >= 179;
  if (opts.distanceMm == null) return `Angle ${mm(angle)}°. No kernel distance.`;
  const apart = `${mm(opts.distanceMm)} mm apart`;
  return parallel ? `${apart}, angle ${mm(angle)}°.` : `Angle ${mm(angle)}°, ${apart}.`;
}

/** The nearest gap between two parts. `chordMm` is said when a solid's curved face was meshed. */
export function gapSentence(mmGap: number, chordMm?: number): string {
  const line = `Nearest gap ${mm(mmGap)} mm.`;
  return chordMm == null ? line : `${line} Curved faces are meshed to within ${mm(chordMm)} mm.`;
}

/** The nearest gap, loaded only when a click asks. The pointer path does not import the contact solve. */
export async function readPartGap(a: PartMesh, b: PartMesh): Promise<number> {
  const { meshDistance } = await import("./contact.ts");
  return meshDistance(a, b);
}

/** A fitted circle counts as a hole's rim when its centre is this close to that hole's axis, in millimetres. */
const RIM_AXIS_MM = 0.05;
/** Same slack as `commonDiameter`: a circle and a face of one hole. */
const RIM_DIAMETER_MM = 0.02;

/**
 * One entry per fitted circle that is a rim of a hole. Two rims of one hole are the same diameter twice, so the
 * callout shows that size once. A pin is left out. No fitted circle means no diameters, even when a face names a radius.
 */
export function holeDiameters(solid: ParsedSolid): number[] {
  const circles = circlesOf(solid.edges.map((edge) => edge.points));
  if (circles.length === 0) return [];
  const out: number[] = [];
  for (let face = 0; face < solid.faces.length; face += 1) {
    const row = solid.faces[face];
    if (!row || row.surface !== "cylinder" || !row.radiusMm || !row.axis || !row.axisPoint) continue;
    const joint = cylinderJoint(solid, face);
    if (!joint || cylinderKind(solid, face, joint.pivot, joint.axis) !== "hole") continue;
    const diameter = row.radiusMm * 2;
    for (const circle of circles) {
      if (Math.abs(circle.radius * 2 - diameter) > RIM_DIAMETER_MM) continue;
      const along =
        joint.axis[0] * (circle.centre[0] - joint.pivot[0]) +
        joint.axis[1] * (circle.centre[1] - joint.pivot[1]) +
        joint.axis[2] * (circle.centre[2] - joint.pivot[2]);
      const dx = circle.centre[0] - joint.pivot[0] - joint.axis[0] * along;
      const dy = circle.centre[1] - joint.pivot[1] - joint.axis[1] * along;
      const dz = circle.centre[2] - joint.pivot[2] - joint.axis[2] * along;
      if (Math.hypot(dx, dy, dz) > RIM_AXIS_MM) continue;
      out.push(diameter);
    }
  }
  return out;
}

const holesByPart = new Map<string, readonly number[]>();
const printedScale = new Map<string, number>();
let shownDiameters: readonly number[] = [];

/** Remember this part's hole diameters, and show them on the open solid. */
export function notePartHoles(objectId: string, solid: ParsedSolid): void {
  const diameters = holeDiameters(solid);
  holesByPart.set(objectId, diameters);
  shownDiameters = diameters;
}

/** The open solid's holes, without replacing the plate part's remembered diameters. A peeked step uses this. */
export function showSolidHoles(solid: ParsedSolid): void {
  shownDiameters = holeDiameters(solid);
}

/** The plate scale applied to a part's remembered diameters. Model's own callouts stay in model millimetres. */
export function notePrintedScale(objectId: string, factor: number): void {
  if (Number.isFinite(factor) && factor > 0) printedScale.set(objectId, factor);
}

/** Hole diameters for the selected plate part, in printed millimetres. Empty when that part has no noted holes. */
export function holeDiametersOf(objectId: string | null): readonly number[] {
  if (!objectId) return [];
  const raw = holesByPart.get(objectId);
  if (!raw) return [];
  const factor = printedScale.get(objectId) ?? 1;
  return factor === 1 ? raw : raw.map((diameter) => diameter * factor);
}

/** Hole diameters of the solid Model is showing, in that solid's own millimetres. */
export function shownHoleDiameters(): readonly number[] {
  return shownDiameters;
}

/** Model is showing no solid. The plate part's remembered diameters stay. */
export function forgetShownHoles(): void {
  shownDiameters = [];
}
