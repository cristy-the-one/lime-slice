/**
 * Support paint: enforce and block disks the brush leaves on a part. Pure: no three.js, no DOM.
 *
 * The app keeps each disk in the object's source frame, the vertices as loaded, so paint
 * follows the part through moves, turns, and scale changes. The slice request sends the
 * disks in the mesh frame the engine is sent, the source scaled about its bounds centre,
 * before the pose (`docs/multi-object-and-support-painting.md`).
 */
import type { Mat3, RigidPose } from "./mesh-place.ts";
import { sub, dist, unit } from "./vec.ts";
import { clamp, isPoint, roundTo } from "./values.ts";

export type PaintKind = "enforce" | "block";

/** Erase is an editing operation, never a third kind in a saved project. */
export type SupportBrush = PaintKind | "erase";

export type Vec3 = [number, number, number];

/** One dab of the brush in the source frame. `n` is the outward unit normal there. */
export interface PaintDisk {
  kind: PaintKind;
  p: Vec3;
  n: Vec3;
  r: number;
}

/** The engine's cap per object. */
export const MAX_PAINT_DISKS = 20000;
/** Radii the engine takes, mm on the placed part. */
export const PAINT_R_MIN_MM = 0.2;
export const PAINT_R_MAX_MM = 40;
/** The brush slider's range and default, mm on the placed part. */
export const BRUSH_R_MIN_MM = 0.5;
export const BRUSH_R_MAX_MM = 20;
export const BRUSH_R_DEFAULT_MM = 3;
/** A drag leaves a new disk once the hit moves this many radii from the last one. */
export const STROKE_STEP_R = 0.5;

/** How the source frame maps onto the mesh the engine is sent: scaled by `scale` about `centre`. */
export interface SourceFrame {
  centre: Vec3;
  scale: number;
}

const transposeTimes = (m: Mat3, v: Vec3): Vec3 => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];

/** Where a brush touched a part, and how wide: what support, seam and reinforcement paint all keep. */
export type Disk = Omit<PaintDisk, "kind">;

/**
 * The disk a brush hit leaves. `point` and `normal` are in print millimetres on the bed,
 * `radius` is in millimetres on the placed part. Inverting `pose` gives the mesh frame,
 * and undoing the scale gives the source frame.
 */
export function diskAt(point: Vec3, normal: Vec3, radius: number, pose: RigidPose, frame: SourceFrame): Disk {
  const mesh = transposeTimes(pose.rotation, sub(point, pose.translation));
  const c = frame.centre;
  const p: Vec3 = [
    (mesh[0] + pose.pivot[0] - c[0]) / frame.scale + c[0],
    (mesh[1] + pose.pivot[1] - c[1]) / frame.scale + c[1],
    (mesh[2] + pose.pivot[2] - c[2]) / frame.scale + c[2],
  ];
  return { p, n: unit(transposeTimes(pose.rotation, normal)), r: radius / frame.scale };
}

export function diskFromHit(kind: PaintKind, point: Vec3, normal: Vec3, radius: number, pose: RigidPose, frame: SourceFrame): PaintDisk {
  return { kind, ...diskAt(point, normal, radius, pose, frame) };
}

/** True when a drag that last left `last` should leave `next`: the first dab, or far enough along. */
export function strokeTakes(last: Disk | undefined, next: Disk): boolean {
  return !last || dist(next.p, last.p) >= STROKE_STEP_R * Math.min(last.r, next.r);
}

/** `list` with `disk` appended, or `list` itself when the object already holds the cap. */
export function addDisk<D extends Disk>(list: readonly D[], disk: D): readonly D[] {
  return list.length >= MAX_PAINT_DISKS ? list : [...list, disk];
}

/** Remove entire dabs whose centres the brush passes over, on this side of the part.
 * Keep the original reference on a miss so an empty stroke never schedules a slice. */
export function eraseDisks(list: readonly PaintDisk[], brush: Pick<PaintDisk, "p" | "n" | "r">): readonly PaintDisk[] {
  const { p, n, r } = brush;
  const kept = list.filter((d) => {
    const dx = d.p[0] - p[0], dy = d.p[1] - p[1], dz = d.p[2] - p[2];
    return dx * dx + dy * dy + dz * dz > r * r || d.n[0] * n[0] + d.n[1] * n[1] + d.n[2] * n[2] < 0;
  });
  return kept.length === list.length ? list : kept;
}

/** A disk as the slice request sends it, in the engine's mesh frame. */
export interface WireDisk {
  kind: PaintKind;
  p: Vec3;
  n: Vec3;
  r: number;
}

/** `d` in the mesh frame the engine is sent and the prepare view poses. */
export function inMeshFrame<D extends Disk>(d: D, frame: SourceFrame): D {
  const c = frame.centre;
  return {
    ...d,
    p: [(d.p[0] - c[0]) * frame.scale + c[0], (d.p[1] - c[1]) * frame.scale + c[1], (d.p[2] - c[2]) * frame.scale + c[2]],
    r: d.r * frame.scale,
  };
}

/** `source` as the slice request sends it: in the mesh frame, rounded, its radius within what the engine takes. */
export function wireDisk(source: Disk, frame: SourceFrame): Disk {
  const d = inMeshFrame(source, frame);
  return {
    p: d.p.map((v) => roundTo(v, 4)) as Vec3,
    n: d.n.map((v) => roundTo(v, 5)) as Vec3,
    r: roundTo(clamp(d.r, PAINT_R_MIN_MM, PAINT_R_MAX_MM), 4),
  };
}

/**
 * `supportPaint` for the slice request, in the mesh frame. `{}` when there is no paint,
 * so the recipe key is untouched. Radii are clamped to what the engine takes.
 */
export function paintRequestFields(list: readonly PaintDisk[], frame: SourceFrame): { supportPaint?: WireDisk[] } {
  if (list.length === 0) return {};
  return {
    supportPaint: list.slice(0, MAX_PAINT_DISKS).map((source) => ({ kind: source.kind, ...wireDisk(source, frame) })),
  };
}

/** How the engine says the paint landed. */
export interface PaintTally {
  enforce: number;
  block: number;
  enforceUnhit: number;
  blockUnhit: number;
  supportsOff?: true;
}

export function paintCounts(list: readonly PaintDisk[]): { enforce: number; block: number } {
  let enforce = 0;
  for (const d of list) if (d.kind === "enforce") enforce += 1;
  return { enforce, block: list.length - enforce };
}

const disks = (n: number, kind = "") => `${n} ${kind}${kind ? " " : ""}disk${n === 1 ? "" : "s"}`;

/** One line for after a slice: what the paint did, and a warning when it cannot print or missed. */
export function tallyText(tally: PaintTally): { text: string; warn: boolean } {
  const missed = tally.enforceUnhit + tally.blockUnhit;
  const landed = `Paint: ${disks(tally.enforce, "enforce")}, ${disks(tally.block, "block")}.`;
  if (tally.supportsOff) return { text: `${landed} Supports are off, so the paint is kept but nothing prints.`, warn: true };
  if (missed > 0) return { text: `${landed} ${disks(missed)} missed the part and changed nothing there.`, warn: true };
  return { text: landed, warn: false };
}

/** The disk a saved row holds, or null when it is damaged. */
export function readDisk(value: unknown): Disk | null {
  const row = value as Partial<Disk> | null;
  return row && isPoint(row.p) && isPoint(row.n) && typeof row.r === "number" && row.r > 0 ? { p: [...row.p], n: [...row.n], r: row.r } : null;
}

/** Parse paint from a project file. `[]` when absent; a damaged entry fails the open. */
export function readPaint(value: unknown): PaintDisk[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PAINT_DISKS) return "The support paint in this project is damaged.";
  const out: PaintDisk[] = [];
  for (const item of value) {
    const disk = readDisk(item);
    const kind = (item as Partial<PaintDisk> | null)?.kind;
    if (!disk || (kind !== "enforce" && kind !== "block")) return "The support paint in this project is damaged.";
    out.push({ kind, ...disk });
  }
  return out;
}
