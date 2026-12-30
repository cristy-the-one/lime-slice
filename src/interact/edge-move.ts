/**
 * DE2b (docs/plan-direct-edit.md). Drag an edge to move it, parallel to itself. This module only reads the edge, turns
 * the pointer into two numbers across it, snaps them, and draws what the drag means; the kernel builds the step
 * (`moveEdges`) and says where the edge settles when the part would break. Everything here is in the solid's own frame.
 */

import type { Vec3 } from "../model-blend.ts";
import { formatMm } from "../model-plane.ts";
import { lineParam, normalize } from "../model-drag.ts";
import { facesOnEdge, smoothEdge, type SmoothSolid } from "./edge-drag.ts";
import type { Ray } from "./drag-axis.ts";
import type { HudField } from "./hud.ts";
import { moveEdgesOp } from "../model-request.ts";
import { type Placeable, snapOne, vec3 } from "./placeable.ts";
import { add, cross, dot, scale, sub } from "../vec.ts";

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

export interface MoverSolid extends SmoothSolid {
  edges: { id: number; points: ArrayLike<number>; lengthMm?: number }[];
  faces: MoverFace[];
  /** Edges that are only where a round face closes on itself. */
  seams?: number[];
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
  /** DE2d. Only one end goes. `at` and `middle` are then that end, and the numbers are how far it goes. */
  tilt?: Tilt;
}

/** The end of an edge that stays, and how each face beside the edge turns about it. */
export interface Tilt {
  stay: Vec3;
  /** From the end that stays to the one that goes, and how far that is. */
  along: Vec3;
  length: number;
  /** The normal of the flat face at the end that goes, which slides on it. */
  slides: Vec3 | null;
  /** Each face's normal, and the way in it square to the line it turns about, towards the end that goes. */
  turns: { face: number; out: Vec3; away: Vec3 }[];
}

/** Why an edge cannot be moved, in the words of the hover hint. */
export type MoverRefusal = { reason: string };

const NO_ENDS = "A round rim has no ends to tilt. Choose Move for it.";
const NOT_FLAT = "This edge cannot be moved: only an edge between flat faces can, or a round rim.";
const ROUNDS_END = "This edge is the end of a round. Change the round in its own step.";
const TILT_NOT_FLAT = "This edge cannot be tilted: only a straight edge between two flat faces can.";

const corner = (positions: ArrayLike<number>, at: number): Vec3 => [positions[at] ?? 0, positions[at + 1] ?? 0, positions[at + 2] ?? 0];

/** Every corner of one face's triangles. */
export function cornersOf(solid: MoverSolid, face: number): Vec3[] {
  const out: Vec3[] = [];
  const count = Math.min(solid.triangles.length, Math.floor(solid.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    if (solid.triangles[tri] === face) for (let i = 0; i < 9; i += 3) out.push(corner(solid.positions, tri * 9 + i));
  }
  return out;
}

const NEAR = 1e-3;

/** The face is flat: the kernel names no surface for a freeform one either, so its own mesh says it. */
export function flat(row: MoverFace | undefined, corners: readonly Vec3[]): Vec3 | null {
  if (!row?.normal || row.surface || corners.length === 0) return null;
  const n = normalize(row.normal);
  const level = dot(n, corners[0]!);
  return corners.every((p) => Math.abs(dot(n, p) - level) < 0.01) ? n : null;
}

/** A round wall that runs into a flat face without a corner is itself a round, and no wall of a hole or a post. */
function isRound(solid: MoverSolid, wall: number): boolean {
  return solid.edges.some((edge) => {
    const beside = facesOnEdge(solid.positions, solid.triangles, edge.points);
    const other = beside.find((face) => face !== wall);
    if (!beside.includes(wall) || other == null || !flat(solid.faces.find((row) => row.id === other), cornersOf(solid, other))) return false;
    return smoothEdge(solid, edge.points);
  });
}

/**
 * The edge as something to move, or why it cannot be. Rounds beside it are no hindrance: the kernel takes them off, moves
 * the edge and rounds again (DE2c), and says so where it cannot.
 */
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
  if (isRound(solid, wall.face)) return { reason: ROUNDS_END };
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

/** Below this sine, a face's side at the end that stays runs too nearly along the edge to turn on. As in the kernel. */
const LEAST_SIDE = 0.2;

/** The ends of a straight edge, as drawn. */
export function moverEnds(solid: MoverSolid, id: number): [Vec3, Vec3] | null {
  const edge = solid.edges.find((row) => row.id === id);
  return edge && edge.points.length >= 6 ? [corner(edge.points, 0), corner(edge.points, edge.points.length - 3)] : null;
}

/** The edge as something to tilt about its end nearest `stay`: the other end goes, and the faces stay flat. */
export function tiltMover(solid: MoverSolid, id: number, stay: Vec3): EdgeMover | MoverRefusal {
  const mover = readMover(solid, id);
  if ("reason" in mover) return { reason: mover.reason === ROUNDS_END ? ROUNDS_END : TILT_NOT_FLAT };
  const ends = moverEnds(solid, id);
  if (mover.kind !== "straight" || !ends) return { reason: NO_ENDS };
  const far = (p: Vec3) => Math.hypot(...sub(p, stay));
  const [fixed, goes] = far(ends[0]) <= far(ends[1]) ? ends : [ends[1], ends[0]];
  const along = normalize(sub(goes, fixed));
  const touches = (points: ArrayLike<number>, at: Vec3) => [0, points.length - 3].some((i) => Math.hypot(...sub(corner(points, i), at)) < 0.01);
  const turns = mover.follows.map(({ face }) => {
    const out = normalize(solid.faces.find((row) => row.id === face)!.normal!);
    // The face's own side at the end that stays, when it is straight and leads away from the edge.
    let away = along;
    for (const edge of solid.edges) {
      if (edge.id === id || !touches(edge.points, fixed) || !facesOnEdge(solid.positions, solid.triangles, edge.points).includes(face)) continue;
      const [a, b] = moverEnds(solid, edge.id)!;
      const run = normalize(sub(b, a));
      const straight = Array.from({ length: Math.floor(edge.points.length / 3) }, (_, i) => corner(edge.points, i * 3)).every((p) => Math.hypot(...cross(sub(p, a), run)) < 0.01);
      let square = normalize(cross(out, run));
      if (dot(square, along) < 0) square = scale(square, -1);
      if (straight && dot(square, along) > LEAST_SIDE) away = square;
    }
    return { face, out, away };
  });
  // The one other face at the end that goes keeps its place when it is flat: the end slides on it.
  const beside = new Set(turns.map((row) => row.face));
  const others = new Set<number>();
  const count = Math.min(solid.triangles.length, Math.floor(solid.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    if (beside.has(solid.triangles[tri]!)) continue;
    for (let i = 0; i < 9; i += 3) if (Math.hypot(...sub(corner(solid.positions, tri * 9 + i), goes)) < 0.01) others.add(solid.triangles[tri]!);
  }
  const end = others.size === 1 ? solid.faces.find((row) => others.has(row.id)) : undefined;
  const normal = end?.normal && !end.surface ? normalize(end.normal) : null;
  const slides = normal && Math.abs(dot(normal, along)) > LEAST_SIDE ? normal : null;
  return { ...mover, at: goes, middle: goes, tilt: { stay: fixed, along, length: Math.hypot(...sub(goes, fixed)), slides, turns } };
}

/** Where the end that goes lands. */
function landed(tilt: Tilt, goes: Vec3, offset: Vec3): Vec3 {
  const slide = tilt.slides ? -dot(offset, tilt.slides) / dot(tilt.along, tilt.slides) : 0;
  return add(add(goes, offset), scale(tilt.along, slide));
}

/** The offset the step takes for two numbers along the mover's directions. */
export function moverOffset(mover: EdgeMover, [a, b]: readonly [number, number]): Vec3 {
  return add(scale(mover.axes[0], a), scale(mover.axes[1], b));
}

/** The two numbers for an offset: the part along the edge does not count. */
export function moverNumbers(mover: EdgeMover, offset: Vec3): [number, number] {
  return inAxes(mover.axes, sub(offset, scale(mover.along, mover.kind === "straight" ? dot(offset, mover.along) : 0)));
}

/** `across`, which lies in their plane, as steps along two directions that need not be square to each other. */
function inAxes([p, q]: readonly [Vec3, Vec3], across: Vec3): [number, number] {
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
  const moved = acrossNumbers(mover, grab, ray);
  if (!moved || !mover.tilt) return moved;
  // Between its ends a tilted edge goes only a part of the way, so its end goes farther than the pointer that holds it.
  const part = Math.max(0.5, Math.min(1, dot(sub(grab, mover.tilt.stay), mover.tilt.along) / mover.tilt.length));
  return [moved[0] / part, moved[1] / part];
}

function acrossNumbers(mover: EdgeMover, grab: Vec3, ray: Ray): [number, number] | null {
  // A rim moves in the plane of its axis and the grabbed point; what is outward there is outward all round.
  return acrossAxes(mover.kind === "rim" ? [normalize(sub(grab, mover.at)), mover.axes[1]] : mover.axes, grab, ray);
}

/** How far the pointer went along two directions, in their plane through `grab`. */
export function acrossAxes(here: readonly [Vec3, Vec3], grab: Vec3, ray: Ray): [number, number] | null {
  const dir = normalize(ray.direction);
  const normal = normalize(cross(here[0], here[1]));
  const facing = dot(dir, normal);
  if (Math.abs(facing) >= EDGE_ON) {
    const offset = sub(add(ray.origin, scale(dir, dot(sub(grab, ray.origin), normal) / facing)), grab);
    return inAxes(here, offset);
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

/** The faces beside the edge as they will be, as triangles: each point follows the edge by its share. */
export function moverGhost(mover: EdgeMover, solid: MoverSolid, numbers: readonly [number, number]): Float32Array {
  const offset = moverOffset(mover, numbers);
  if (mover.tilt) return tiltGhost(mover, mover.tilt, solid, offset);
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

/** Each face beside a tilted edge on its new plane, with the edge itself where it goes. */
function tiltGhost(mover: EdgeMover, tilt: Tilt, solid: MoverSolid, offset: Vec3): Float32Array {
  const to = sub(landed(tilt, mover.at, offset), tilt.stay);
  const out: number[] = [];
  const count = Math.min(solid.triangles.length, Math.floor(solid.positions.length / 9));
  for (let tri = 0; tri < count; tri += 1) {
    const turn = tilt.turns.find((row) => row.face === solid.triangles[tri]);
    if (!turn) continue;
    const slope = dot(to, turn.out) / Math.max(1e-6, dot(to, turn.away));
    for (let i = 0; i < 9; i += 3) {
      const p = corner(solid.positions, tri * 9 + i);
      const arm = sub(p, tilt.stay);
      const on = dot(arm, tilt.along);
      if (Math.hypot(...sub(arm, scale(tilt.along, on))) < 0.01) out.push(...add(tilt.stay, scale(to, on / tilt.length)));
      else out.push(...add(p, scale(turn.out, slope * dot(arm, turn.away))));
    }
  }
  return new Float32Array(out);
}

/** The edge at its new place: a line for a straight one, the circle for a rim. */
export function moverLine(mover: EdgeMover, solid: MoverSolid, numbers: readonly [number, number]): Vec3[] {
  const edge = solid.edges.find((row) => row.id === mover.edge);
  if (!edge) return [];
  const offset = moverOffset(mover, numbers);
  if (mover.tilt) return [mover.tilt.stay, landed(mover.tilt, mover.at, offset)];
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

const far = (mover: EdgeMover, numbers: readonly [number, number]) => formatMm(Math.hypot(...moverOffset(mover, numbers)));

/** The edge as a drag moves or tilts it. */
export function placeEdge(mover: EdgeMover, solid: MoverSolid): Placeable {
  const levels = moverLevels(mover, solid);
  const pair = (numbers: readonly number[]) => [numbers[0] ?? 0, numbers[1] ?? 0] as [number, number];
  const step = (offset: Vec3, settle: boolean) => moveEdgesOp([mover.edge], offset, settle, mover.tilt?.stay);
  const middle = (numbers: readonly number[]): Vec3 => {
    const line = moverLine(mover, solid, pair(numbers));
    if (mover.tilt) return line[1]!;
    return mover.kind === "straight" ? ([0, 1, 2].map((i) => (line[0]![i]! + line[line.length - 1]![i]!) / 2) as Vec3) : (line[line.length >> 1] ?? mover.middle);
  };
  return {
    id: String(mover.edge),
    picks: [{ kind: "edge", index: mover.edge }],
    pin: mover.tilt?.stay ?? null,
    line: null,
    middle: mover.middle,
    axes: mover.axes,
    rest: [0, 0],
    least: MOVE_MIN_MM,
    amount: (numbers) => Math.hypot(...moverOffset(mover, pair(numbers))),
    grab: (ray) => grabPoint(mover, ray),
    pointer: (grab, ray) => pointerNumbers(mover, grab, ray),
    snap: (numbers, reach, keys) => numbers.map((value, i) => snapOne(value, levels[i]!, reach, keys).value),
    fields: (numbers, turn) => moverFields(pair(numbers), moverLabels(mover, turn)),
    typed(values, turn) {
      const { signs } = moverLabels(mover, turn);
      return signs.map((sign, i) => (values[i] ?? Number.NaN) * sign + 0);
    },
    ghost: (numbers) => moverGhost(mover, solid, pair(numbers)),
    gap: (from, to) => [middle(from), middle(to)],
    op: (numbers, settle) => step(moverOffset(mover, pair(numbers)), settle),
    settled(raw) {
      const row = raw as { offset?: unknown; shortMm?: unknown } | null;
      const offset = vec3(row?.offset);
      return offset && typeof row?.shortMm === "number" ? { op: step(offset, false), numbers: moverNumbers(mover, offset), short: row.shortMm > 1e-3 ? row.shortMm : null } : null;
    },
    nearest(raw) {
      const offset = vec3(raw);
      return offset ? moverNumbers(mover, offset) : null;
    },
    measure: (amount) => `${formatMm(amount)} mm`,
    live: (numbers) => `${mover.tilt ? "Tilt" : "Move"} edge ${far(mover, pair(numbers))} mm.`,
    done: (numbers) => `${mover.tilt ? "Tilted" : "Moved"} edge ${far(mover, pair(numbers))} mm`,
    ask: mover.tilt ? "Type how far this end goes. The end with the dot stays." : "Type how far the edge moves.",
  };
}
