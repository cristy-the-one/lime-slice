/**
 * DE2b (docs/plan-direct-edit.md). Drag an edge to move it, parallel to itself. This module only reads the edge, turns
 * the pointer into two numbers across it, snaps them, and draws what the drag means; the kernel builds the step
 * (`moveEdges`) and says where the edge settles when the part would break. Everything here is in the solid's own frame.
 */

import type { Vec3 } from "../model-blend.ts";
import { formatMm } from "../model-plane.ts";
import { add, cross, dot, edgeAnchor, lineParam, normalize, scale, sub } from "../model-drag.ts";
import { EDGE_FACE_MM, edgeIsSmooth, facesOnEdge } from "./edge-drag.ts";
import type { Ray } from "./drag-axis.ts";
import type { HudField } from "./hud.ts";

/** Below this the drag was a click, and nothing is applied. */
export const MOVE_MIN_MM = 0.05;

/** A face as the solid's reply names it. */
export interface MoverFace {
  id: number;
  normal?: Vec3;
  surface?: "cylinder" | "cone" | "sphere";
  axisPoint?: Vec3;
  axis?: Vec3;
}

export interface MoverSolid {
  positions: ArrayLike<number>;
  triangles: ArrayLike<number>;
  edges: { id: number; points: ArrayLike<number>; lengthMm?: number }[];
  faces: MoverFace[];
}

/** How the triangles of one face follow the edge: `share` of the move for the point `p`, 1 on the edge and 0 on what stays. */
interface Follows {
  face: number;
  share(p: Vec3): number;
}

/** An edge that can be moved: its two directions, and the faces that follow it. */
export interface EdgeMover {
  edge: number;
  kind: "straight" | "rim";
  /** The middle of the edge, or of the rim's circle. */
  at: Vec3;
  /** The edge's direction, or the rim's axis. */
  along: Vec3;
  /**
   * The two directions the numbers count along. A straight edge has one in each of its faces, away from the face; a rim
   * has outward at its middle, and out through its flat face.
   */
  axes: [Vec3, Vec3];
  follows: Follows[];
  /** The rim's middle point, where its outward direction is read. */
  middle: Vec3;
}

/** Why an edge cannot be moved, in the words of the hover hint. */
export type MoverRefusal = { reason: string };

const NOT_FLAT = "It cannot be moved: only an edge between flat faces, or a round rim.";
const BESIDE_ROUND = "It cannot be moved yet: a face beside it runs into a round.";

const corner = (positions: ArrayLike<number>, at: number): Vec3 => [positions[at] ?? 0, positions[at + 1] ?? 0, positions[at + 2] ?? 0];

/** Every corner of one face's triangles. */
function cornersOf(solid: MoverSolid, face: number): Vec3[] {
  const out: Vec3[] = [];
  const count = Math.min(solid.triangles.length, Math.floor(solid.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    if (solid.triangles[tri] === face) for (let i = 0; i < 9; i += 3) out.push(corner(solid.positions, tri * 9 + i));
  }
  return out;
}

const NEAR = 1e-3;

/** The face is flat: the kernel names no surface for a freeform one either, so its own mesh says it. */
function flat(row: MoverFace | undefined, corners: readonly Vec3[]): Vec3 | null {
  if (!row?.normal || row.surface || corners.length === 0) return null;
  const n = normalize(row.normal);
  const level = dot(n, corners[0]!);
  return corners.every((p) => Math.abs(dot(n, p) - level) < 0.01) ? n : null;
}

/** An edge on the outline of `face` where that face runs into the next one without a corner. */
function roundBeside(solid: MoverSolid, face: number, corners: readonly Vec3[], but: number): boolean {
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of corners) {
    for (let i = 0; i < 3; i += 1) {
      low[i] = Math.min(low[i]!, p[i]! - EDGE_FACE_MM);
      high[i] = Math.max(high[i]!, p[i]! + EDGE_FACE_MM);
    }
  }
  return solid.edges.some((edge) => {
    if (edge.id === but) return false;
    const mid = edgeAnchor(edge.points, [0, 0, 0])?.point;
    if (!mid || mid.some((value, i) => value < low[i]! || value > high[i]!)) return false;
    if (!edgeIsSmooth(solid.positions, solid.triangles, edge.points)) return false;
    const beside = facesOnEdge(solid.positions, solid.triangles, edge.points);
    // A cylinder's own seam has the one face on both sides.
    return beside.length === 2 && beside.includes(face);
  });
}

/** The edge as something to move, or why it cannot be. */
export function readMover(solid: MoverSolid, id: number): EdgeMover | MoverRefusal {
  const edge = solid.edges.find((row) => row.id === id);
  const count = edge ? Math.floor(edge.points.length / 3) : 0;
  if (!edge || count < 2) return { reason: NOT_FLAT };
  const points = Array.from({ length: count }, (_, i) => corner(edge.points, i * 3));
  const beside = facesOnEdge(solid.positions, solid.triangles, edge.points);
  if (beside.length !== 2) return { reason: NOT_FLAT };
  const sides = beside.map((face) => {
    const corners = cornersOf(solid, face);
    const row = solid.faces.find((one) => one.id === face);
    return { face, corners, row, out: flat(row, corners) };
  });
  const first = points[0]!;
  const run = sub(points[count - 1]!, first);
  const straight = Math.hypot(...run) > NEAR && points.every((p) => Math.hypot(...cross(sub(p, first), normalize(run))) < 0.01);
  if (straight) {
    const along = normalize(run);
    const at = add(first, scale(run, 0.5));
    if (!sides[0]!.out || !sides[1]!.out) return { reason: NOT_FLAT };
    // The numbers read X, Y, Z: the face whose own direction runs along the earlier axis comes first.
    const lead = (out: Vec3) => {
      const across = cross(out, along).map(Math.abs);
      return across.indexOf(Math.max(...across));
    };
    if (lead(sides[0]!.out) > lead(sides[1]!.out)) sides.reverse();
    if (sides.some((side) => roundBeside(solid, side.face, side.corners, id))) return { reason: BESIDE_ROUND };
    const axes: Vec3[] = [];
    const follows: Follows[] = [];
    for (const { face, corners, out } of sides) {
      // Into the face, square to the edge: the way its farthest corner lies.
      let into = normalize(cross(out!, along));
      const reach = (dir: Vec3) => Math.max(...corners.map((p) => dot(sub(p, at), dir)));
      if (reach(scale(into, -1)) > reach(into)) into = scale(into, -1);
      const far = reach(into);
      if (!(far > NEAR)) return { reason: NOT_FLAT };
      axes.push(scale(into, -1));
      follows.push({ face, share: (p) => 1 - dot(sub(p, at), into) / far });
    }
    // Two faces in one plane, left apart by a boolean: there is no corner to move.
    if (Math.abs(dot(axes[0]!, axes[1]!)) > 1 - 1e-6) return { reason: NOT_FLAT };
    return { edge: id, kind: "straight", at, along, axes: axes as [Vec3, Vec3], follows, middle: at };
  }
  const plate = sides.find((side) => side.out);
  const wall = sides.find((side) => side.row?.surface === "cylinder" || side.row?.surface === "cone");
  if (!plate?.out || !wall?.row?.axis || !wall.row.axisPoint) return { reason: NOT_FLAT };
  const out = plate.out;
  if (Math.abs(dot(out, normalize(wall.row.axis))) < 1 - 1e-6) return { reason: NOT_FLAT };
  const centre = add(wall.row.axisPoint, scale(out, dot(sub(first, wall.row.axisPoint), out)));
  const radius = Math.hypot(...sub(first, centre));
  if (!(radius > NEAR) || points.some((p) => Math.abs(Math.hypot(...sub(p, centre)) - radius) > 0.01 || Math.abs(dot(sub(p, centre), out)) > 0.01)) return { reason: NOT_FLAT };
  if (roundBeside(solid, wall.face, wall.corners, id)) return { reason: BESIDE_ROUND };
  // The kernel reads the offset at the middle of the edge's own parameter: the middle point drawn, or halfway between two.
  const half = add(points[(count - 1) >> 1]!, points[count >> 1]!);
  const middle = add(centre, scale(normalize(sub(scale(half, 0.5), centre)), radius));
  const heights = wall.corners.map((p) => dot(sub(p, centre), out));
  const far = heights.reduce((most, h) => (Math.abs(h) > Math.abs(most) ? h : most), 0);
  if (!(Math.abs(far) > NEAR)) return { reason: NOT_FLAT };
  return {
    edge: id,
    kind: "rim",
    at: centre,
    along: out,
    axes: [normalize(sub(middle, centre)), out],
    follows: [
      { face: wall.face, share: (p) => 1 - dot(sub(p, centre), out) / far },
      { face: plate.face, share: (p) => (Math.abs(Math.hypot(...sub(p, centre)) - radius) < 0.02 ? 1 : 0) },
    ],
    middle,
  };
}

/** The offset the step takes for two numbers along the mover's directions. */
export function moverOffset(mover: EdgeMover, [a, b]: readonly [number, number]): Vec3 {
  return add(scale(mover.axes[0], a), scale(mover.axes[1], b));
}

/** The two numbers for an offset: the part along the edge does not count. */
export function moverNumbers(mover: EdgeMover, offset: Vec3): [number, number] {
  const [p, q] = mover.axes;
  const across = sub(offset, scale(mover.along, mover.kind === "straight" ? dot(offset, mover.along) : 0));
  const pq = dot(p, q);
  const det = 1 - pq * pq;
  const x = dot(across, p);
  const y = dot(across, q);
  return [(x - y * pq) / det, (y - x * pq) / det];
}

/** Seen flatter than this against the pointer's plane, the drag follows one of the two directions instead. */
const EDGE_ON = 0.2;

/** Where the edge is grabbed: the point of it nearest the pointer. A rim is grabbed on its circle. */
export function grabPoint(mover: EdgeMover, ray: Ray): Vec3 {
  const dir = normalize(ray.direction);
  if (mover.kind === "straight") return add(mover.at, scale(mover.along, lineParam(mover.at, mover.along, ray.origin, dir) ?? 0));
  const facing = dot(dir, mover.along);
  const radius = Math.hypot(...sub(mover.middle, mover.at));
  const hit = Math.abs(facing) > 1e-6 ? add(ray.origin, scale(dir, dot(sub(mover.at, ray.origin), mover.along) / facing)) : mover.middle;
  const arm = sub(hit, mover.at);
  return Math.hypot(...arm) > 1e-6 ? add(mover.at, scale(normalize(arm), radius)) : mover.middle;
}

/** The two numbers for the pointer now, from an edge grabbed at `grab`. Null when the view says nothing about them. */
export function pointerNumbers(mover: EdgeMover, grab: Vec3, ray: Ray): [number, number] | null {
  const dir = normalize(ray.direction);
  // A rim moves in the plane of its axis and the grabbed point; what is outward there is outward all round.
  const here: [Vec3, Vec3] = mover.kind === "rim" ? [normalize(sub(grab, mover.at)), mover.axes[1]] : mover.axes;
  const normal = normalize(cross(here[0], here[1]));
  const facing = dot(dir, normal);
  if (Math.abs(facing) >= EDGE_ON) {
    const offset = sub(add(ray.origin, scale(dir, dot(sub(grab, ray.origin), normal) / facing)), grab);
    return moverNumbers({ ...mover, axes: here, along: normal, kind: "rim" }, offset);
  }
  // That plane is seen on its edge: the pointer moves along the direction that is seen better.
  const seen = here.map((axis) => Math.hypot(...cross(axis, dir)));
  const best = seen[0]! >= seen[1]! ? 0 : 1;
  const far = lineParam(grab, here[best]!, ray.origin, dir);
  if (far == null || !Number.isFinite(far)) return null;
  return best === 0 ? [far, 0] : [0, far];
}

/** The numbers at which the edge lines up with another corner of the part, or stays on one of its own faces. */
export function moverLevels(mover: EdgeMover, solid: MoverSolid): [number[], number[]] {
  const levels: [Set<number>, Set<number>] = [new Set([0]), new Set([0])];
  for (const edge of solid.edges) {
    if (edge.id === mover.edge || edge.points.length < 6) continue;
    for (const at of [0, edge.points.length - 3]) {
      const p = corner(edge.points, at);
      if (mover.kind === "rim") {
        // Another corner says how high; its distance from the axis is no level of this rim.
        levels[1].add(Math.round(dot(sub(p, mover.at), mover.along) * 1e4) / 1e4);
        continue;
      }
      const [a, b] = moverNumbers(mover, sub(p, mover.at));
      levels[0].add(Math.round(a * 1e4) / 1e4);
      levels[1].add(Math.round(b * 1e4) / 1e4);
    }
  }
  return [[...levels[0]], [...levels[1]]];
}

export interface Snapped {
  numbers: [number, number];
  /** Which of the two landed on a level. */
  on: [boolean, boolean];
}

/** Whole millimetres with Shift; else a level within `reach` mm takes the number, unless `fine` asks for the pointer's own. */
export function snapNumbers(numbers: readonly [number, number], levels: readonly [readonly number[], readonly number[]], reach: number, opts: { round?: boolean; fine?: boolean } = {}): Snapped {
  const on: [boolean, boolean] = [false, false];
  const out = numbers.map((value, i) => {
    if (opts.round) return Math.round(value) + 0;
    if (opts.fine) return Math.round(value * 100) / 100 + 0;
    const near = levels[i]!.reduce((best, level) => (Math.abs(level - value) < Math.abs(best - value) ? level : best), Infinity);
    if (Math.abs(near - value) > reach) return Math.round(value * 10) / 10 + 0;
    on[i] = true;
    return near + 0;
  }) as [number, number];
  return { numbers: out, on };
}

/** The faces beside the edge as they will be, as triangles: each point follows the edge by its share. */
export function moverGhost(mover: EdgeMover, solid: MoverSolid, numbers: readonly [number, number]): Float32Array {
  const offset = moverOffset(mover, numbers);
  const share = new Map(mover.follows.map((row) => [row.face, row.share]));
  const plate = mover.kind === "rim" ? mover.follows[1]!.face : -1;
  const out: number[] = [];
  const count = Math.min(solid.triangles.length, Math.floor(solid.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    const face = solid.triangles[tri]!;
    const part = share.get(face);
    if (!part) continue;
    for (let i = 0; i < 9; i += 3) {
      const p = corner(solid.positions, tri * 9 + i);
      const by = part(p);
      if (mover.kind === "straight") {
        out.push(...add(p, scale(offset, by)));
        continue;
      }
      const arm = sub(p, mover.at);
      const flatArm = sub(arm, scale(mover.along, dot(arm, mover.along)));
      const outward = Math.hypot(...flatArm) > 1e-6 ? normalize(flatArm) : ([0, 0, 0] as Vec3);
      // The flat face goes up as a whole; only its rim goes outward with the wall.
      out.push(...add(add(p, scale(outward, numbers[0] * by)), scale(mover.along, numbers[1] * (face === plate ? 1 : by))));
    }
  }
  return new Float32Array(out);
}

/** The edge at its new place: a line for a straight one, the circle for a rim. */
export function moverLine(mover: EdgeMover, solid: MoverSolid, numbers: readonly [number, number]): Vec3[] {
  const edge = solid.edges.find((row) => row.id === mover.edge);
  if (!edge) return [];
  const offset = moverOffset(mover, numbers);
  return Array.from({ length: Math.floor(edge.points.length / 3) }, (_, i) => {
    const p = corner(edge.points, i * 3);
    if (mover.kind === "straight") return add(p, offset);
    return add(add(p, scale(normalize(sub(p, mover.at)), numbers[0])), scale(mover.along, numbers[1]));
  });
}

/** What the two numbers are called: a world axis where a direction runs along one, as `turn` sees it, else the face it lies in. */
export function moverLabels(mover: EdgeMover, turn: (dir: Vec3) => Vec3): { labels: [string, string]; signs: [number, number] } {
  const signs: [number, number] = [1, 1];
  const labels = mover.axes.map((axis, i) => {
    if (mover.kind === "rim" && i === 0) return "Out";
    const seen = turn(axis);
    const world = seen.findIndex((value) => Math.abs(value) > 1 - 1e-6);
    if (world < 0) return mover.kind === "rim" ? "Up" : `Side ${i + 1}`;
    signs[i] = Math.sign(seen[world]!);
    return "XYZ"[world]!;
  }) as [string, string];
  return { labels, signs };
}

export function moverFields(numbers: readonly [number, number], named: { labels: [string, string]; signs: [number, number] }): HudField[] {
  return [0, 1].map((i) => ({ id: `edgeMove${i}`, label: named.labels[i]!, mark: named.labels[i]!, unit: "mm" as const, value: numbers[i]! * named.signs[i]! + 0, places: 2 }));
}

/** While the pointer is on an edge that can be moved, or why it cannot. */
export function moveHint(blend: string, mover: EdgeMover | MoverRefusal): string {
  return "reason" in mover ? `${blend}. ${mover.reason}` : `Drag the edge to move it · On its knob: ${blend}`;
}

const far = (mover: EdgeMover, numbers: readonly [number, number]) => formatMm(Math.hypot(...moverOffset(mover, numbers)));

/** The live move, and where it will settle once the kernel has said so. */
export function moveNote(mover: EdgeMover, numbers: readonly [number, number], shortMm: number | null): string {
  const line = `Move edge ${far(mover, numbers)} mm.`;
  return shortMm == null ? line : `${line} The part would break there: it settles ${formatMm(shortMm)} mm short.`;
}

/** After the step is applied. */
export function movedNote(mover: EdgeMover, numbers: readonly [number, number], shortMm: number | null): string {
  const settled = shortMm == null ? "" : ` · settled ${formatMm(shortMm)} mm short, where the part still holds`;
  return `Moved edge ${far(mover, numbers)} mm${settled} · Tab to edit`;
}
