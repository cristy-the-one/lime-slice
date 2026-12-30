/**
 * DE3 (docs/plan-direct-edit.md). Drag a flat face to turn it. It turns about one of its own sides: the one across from
 * where it is grabbed keeps its place, and the grabbed side goes. This module reads those lines off the mesh and turns
 * the pointer into an angle; the kernel builds the step (`turnFace`) and says where it has to stop.
 */

import type { Vec3 } from "../model-drag.ts";
import { lineParam, normalize } from "../model-drag.ts";
import { turnFaceOp } from "../model-request.ts";
import { facesOnEdge } from "./edge-drag.ts";
import type { MoverSolid } from "./edge-move.ts";
import { cornersOf, flat } from "./edge-move.ts";
import type { Placeable } from "./placeable.ts";
import { add, cross, dot, scale, sub } from "../vec.ts";

const NEAR = 1e-3;
/** The farthest a face turns, as in the kernel. */
export const TURN_MAX = 85;

/** A line a face can turn about: the whole face lies on one side of it. */
export interface TurnLine {
  /** Its ends, as drawn. */
  ends: [Vec3, Vec3];
  /** Its direction, such that `pull` comes out for a positive angle. */
  axis: Vec3;
  /** In the face, square to the line, into the face; and how far the face reaches that way. */
  pull: Vec3;
  width: number;
}

export interface FaceTurn {
  face: number;
  out: Vec3;
  corners: Vec3[];
  lines: TurnLine[];
}

export const NOT_FLAT_FACE = "This face cannot be turned: only a flat face can.";

const at = (points: ArrayLike<number>, i: number): Vec3 => [points[i]!, points[i + 1]!, points[i + 2]!];

/** The line through `on` with the face on the side of `pull`, as long as the face is along it. */
function lineAlong(corners: readonly Vec3[], out: Vec3, on: Vec3, pull: Vec3): TurnLine {
  const axis = normalize(cross(pull, out));
  const spots = corners.map((p) => dot(sub(p, on), axis));
  return {
    ends: [add(on, scale(axis, Math.min(...spots))), add(on, scale(axis, Math.max(...spots)))],
    axis,
    pull,
    width: Math.max(...corners.map((p) => dot(sub(p, on), pull))),
  };
}

/** The lines `face` can turn about, or why it cannot. */
export function readTurn(solid: MoverSolid, face: number): FaceTurn | { reason: string } {
  const corners = cornersOf(solid, face);
  const out = flat(solid.faces.find((row) => row.id === face), corners);
  if (!out) return { reason: NOT_FLAT_FACE };
  const lines: TurnLine[] = [];
  for (const edge of solid.edges) {
    const count = Math.floor(edge.points.length / 3);
    if (count < 2) continue;
    const first = at(edge.points, 0);
    const run = sub(at(edge.points, (count - 1) * 3), first);
    if (!(Math.hypot(...run) > NEAR) || Math.abs(dot(run, out)) > 0.01 || Math.abs(dot(sub(first, corners[0]!), out)) > 0.01) continue;
    const along = normalize(run);
    if (Array.from({ length: count }, (_, i) => at(edge.points, i * 3)).some((p) => Math.hypot(...cross(sub(p, first), along)) > 0.01)) continue;
    if (!facesOnEdge(solid.positions, solid.triangles, edge.points).includes(face)) continue;
    let pull = normalize(cross(out, along));
    const sides = corners.map((p) => dot(sub(p, first), pull));
    if (Math.max(...sides) < -Math.min(...sides)) pull = scale(pull, -1);
    // With some of the face behind it, as at an inner corner, a part would go the other way.
    if (corners.some((p) => dot(sub(p, first), pull) < -0.01)) continue;
    const line = lineAlong(corners, out, first, pull);
    // A side in two pieces is one line.
    if (line.width > NEAR && !lines.some((have) => dot(have.pull, pull) > 1 - 1e-6 && Math.abs(dot(sub(have.ends[0], first), pull)) < 0.01)) lines.push(line);
  }
  return { face, out, corners, lines };
}

/**
 * The line across from `grab`: of the face's straight sides the one that is farthest from it, measured against how wide
 * the face is that way. A face without any, as a round one, turns about its rim, at one of eight places.
 */
export function lineFor(turn: FaceTurn, grab: Vec3): TurnLine {
  let best: TurnLine | null = null;
  let most = -Infinity;
  for (const line of turn.lines) {
    const part = dot(sub(grab, line.ends[0]), line.pull) / line.width;
    if (part > most + 1e-6) [best, most] = [line, part];
  }
  if (best) return best;
  const { corners, out } = turn;
  const [low, high] = [0, 1, 2].map((i) => [Math.min(...corners.map((p) => p[i]!)), Math.max(...corners.map((p) => p[i]!))]).reduce<[Vec3, Vec3]>(
    (both, [a, b], i) => {
      both[0][i] = a!;
      both[1][i] = b!;
      return both;
    },
    [[0, 0, 0], [0, 0, 0]],
  );
  const middle = scale(add(low, high), 0.5);
  // Eight ways, counted from the world axis that lies best in the face.
  const world = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).sort((a, b) => Math.abs(dot(a, out)) - Math.abs(dot(b, out)))[0]!;
  const u = normalize(sub(world, scale(out, dot(world, out))));
  const v = cross(out, u);
  const arm = sub(grab, middle);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dot(arm, v), dot(arm, u)) / step) * step;
  const pull = normalize(add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle))));
  const far = corners.reduce((a, b) => (dot(b, pull) < dot(a, pull) ? b : a));
  // At the middle of the rim there, not at whichever corner of the mesh is lowest.
  const foot = add(middle, scale(pull, dot(sub(far, middle), pull)));
  return lineAlong(corners, out, foot, pull);
}

/** The line of a step that is already there. */
export function lineOf(turn: FaceTurn, point: Vec3, axis: Vec3): TurnLine {
  return lineAlong(turn.corners, turn.out, point, normalize(cross(turn.out, axis)));
}

const degrees = (value: number) => (value * 180) / Math.PI;
const round = (value: number, step: number) => Math.round(value / step) * step + 0;
const text = (value: number) => `${Math.round(Math.abs(value) * 100) / 100}°`;

/** The face as a drag turns it. */
export function placeTurn(turn: FaceTurn, line: TurnLine, solid: MoverSolid): Placeable {
  const { face, out } = turn;
  const foot = scale(add(line.ends[0], line.ends[1]), 0.5);
  const op = (deg: number, settle: boolean) => turnFaceOp(face, foot, line.axis, deg, settle);
  return {
    id: `turn ${face} ${line.pull.map((value) => Math.round(value * 1000)).join(" ")}`,
    picks: [{ kind: "face", index: face }],
    pin: null,
    line: line.ends,
    middle: add(foot, scale(line.pull, line.width / 2)),
    axes: [out],
    rest: [0],
    least: 0.05,
    amount: ([deg]) => Math.abs(deg!),
    grab(ray) {
      const dir = normalize(ray.direction);
      const facing = dot(dir, out);
      return Math.abs(facing) > 1e-6 ? add(ray.origin, scale(dir, dot(sub(foot, ray.origin), out) / facing)) : add(foot, scale(line.pull, line.width));
    },
    pointer(grab, ray) {
      // The grabbed point follows the pointer straight out of the face: that height over its distance is the angle.
      const high = lineParam(grab, out, ray.origin, normalize(ray.direction));
      const arm = Math.max(line.width * 0.1, dot(sub(grab, foot), line.pull));
      return high == null || !Number.isFinite(high) ? null : [degrees(Math.atan2(high, arm))];
    },
    snap([deg], _reach, keys) {
      const most = Math.max(-TURN_MAX, Math.min(TURN_MAX, deg!));
      return [round(most, keys.round ? 5 : keys.fine ? 0.01 : 0.5)];
    },
    fields: ([deg]) => [{ id: "turnFace", label: "Angle", unit: "°", value: deg! + 0, places: 2 }],
    typed: ([deg]) => [deg ?? Number.NaN],
    ghost([deg]) {
      const slope = Math.tan((Math.max(-TURN_MAX, Math.min(TURN_MAX, deg!)) * Math.PI) / 180);
      const soup: number[] = [];
      for (const p of cornersOf(solid, face)) soup.push(...add(p, scale(out, slope * dot(sub(p, foot), line.pull))));
      return new Float32Array(soup);
    },
    gap: () => null,
    op: ([deg], settle) => op(deg!, settle),
    settled(raw) {
      const row = raw as { deg?: unknown; shortDeg?: unknown } | null;
      return typeof row?.deg === "number" && typeof row.shortDeg === "number" ? { op: op(row.deg, false), numbers: [row.deg], short: row.shortDeg } : null;
    },
    nearest: (raw) => (typeof raw === "number" ? [raw] : null),
    measure: text,
    live: ([deg]) => `Turn face ${text(deg!)}.`,
    done: ([deg]) => `Turned face ${text(deg!)}`,
    ask: "Type the angle: positive comes out, negative goes in. The marked line stays.",
  };
}
