/**
 * DE3 (docs/plan-direct-edit.md). Drag any face of a hole, a pocket or a boss and the whole of it goes over the part. The
 * kernel says what a face is part of and which ways that can go (`faceFeature`), builds the step (`moveFeature`), and
 * finds the nearest place where it fits. This module turns the pointer into the numbers and snaps them.
 */

import type { Vec3 } from "../model-drag.ts";
import { lineParam, normalize } from "../model-drag.ts";
import { formatMm } from "../model-plane.ts";
import { moveFeatureOp } from "../model-request.ts";
import { facesOnEdge } from "./edge-drag.ts";
import type { MoverSolid } from "./edge-move.ts";
import { acrossAxes, cornersOf } from "./edge-move.ts";
import { axisNames, type Placeable, snapOne, vec3 } from "./placeable.ts";
import { add, dot, scale, sub } from "../vec.ts";
import { roundTo } from "../values.ts";

/** What the kernel says a face is part of. `along` is one or two directions, square to each other. */
export interface FeatureRead {
  what: string;
  faces: number[];
  along: Vec3[];
}

/** The reply of a `faceFeature` call, or the reason it gives. */
export function readFeature(body: unknown): FeatureRead | { reason: string } {
  const row = body as { what?: unknown; faces?: unknown; along?: unknown; error?: unknown } | null;
  const along = Array.isArray(row?.along) ? row.along.map(vec3) : [];
  const faces = Array.isArray(row?.faces) ? row.faces.filter((face): face is number => Number.isInteger(face)) : [];
  if (typeof row?.what !== "string" || faces.length === 0 || along.length < 1 || along.length > 2 || along.some((dir) => !dir)) {
    return { reason: typeof row?.error === "string" ? row.error : "This face cannot be moved." };
  }
  return { what: row.what, faces, along: along as Vec3[] };
}

/** Its middle along `axes`: a round one's axis, else halfway between its ends. */
function middleOf(solid: MoverSolid, faces: readonly number[], axes: readonly Vec3[]): Vec3 {
  const corners = faces.flatMap((face) => cornersOf(solid, face));
  const round = solid.faces.find((row) => faces.includes(row.id) && row.surface === "cylinder" && row.axis && row.axisPoint && axes.every((axis) => Math.abs(dot(axis, normalize(row.axis!))) < 1e-6));
  const base = round?.axisPoint ?? corners[0] ?? [0, 0, 0];
  return axes.reduce((at, axis) => {
    if (round) return at;
    const spots = corners.map((p) => dot(sub(p, base), axis));
    return add(at, scale(axis, (Math.min(...spots) + Math.max(...spots)) / 2));
  }, [...base] as Vec3);
}

/** How far it goes until its middle is level with another round face's, or with the middle of the part. */
function levelsOf(solid: MoverSolid, faces: readonly number[], axes: readonly Vec3[], middle: Vec3): number[][] {
  const spots: Vec3[] = [];
  for (const row of solid.faces) {
    if (!faces.includes(row.id) && row.surface === "cylinder" && row.axisPoint && row.axis && axes.every((axis) => Math.abs(dot(axis, normalize(row.axis!))) < 1e-6)) spots.push(row.axisPoint);
  }
  return axes.map((axis) => {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i + 2 < solid.positions.length; i += 3) {
      const on = solid.positions[i]! * axis[0] + solid.positions[i + 1]! * axis[1] + solid.positions[i + 2]! * axis[2];
      low = Math.min(low, on);
      high = Math.max(high, on);
    }
    const levels = [0, roundTo((low + high) / 2 - dot(middle, axis), 4), ...spots.map((at) => roundTo(dot(sub(at, middle), axis), 4))];
    return [...new Set(levels)];
  });
}

/** Its edges, without the seams of its round faces. */
function rimsOf(solid: MoverSolid, faces: readonly number[]): Vec3[][] {
  return solid.edges
    .filter((edge) => !solid.seams?.includes(edge.id) && facesOnEdge(solid.positions, solid.triangles, edge.points).some((face) => faces.includes(face)))
    .map((edge) => Array.from({ length: Math.floor(edge.points.length / 3) }, (_, i) => [edge.points[i * 3]!, edge.points[i * 3 + 1]!, edge.points[i * 3 + 2]!] as Vec3));
}

/** The hole, pocket or boss as a drag moves it. `face` is the one that was grabbed. */
export function placeFeature(solid: MoverSolid, face: number, read: FeatureRead): Placeable {
  const { what, faces, along: axes } = read;
  const middle = middleOf(solid, faces, axes);
  const levels = levelsOf(solid, faces, axes, middle);
  let rims: Vec3[][] | null = null;
  const offsetOf = (numbers: readonly number[]) => axes.reduce((sum, axis, i) => add(sum, scale(axis, numbers[i] ?? 0)), [0, 0, 0] as Vec3);
  const numbersOf = (offset: Vec3) => axes.map((axis) => dot(offset, axis) + 0);
  const far = (numbers: readonly number[]) => Math.hypot(...offsetOf(numbers));
  return {
    id: `move ${[...faces].sort((a, b) => a - b).join(" ")}`,
    picks: faces.map((index) => ({ kind: "face", index })),
    pin: null,
    line: null,
    middle,
    axes,
    rest: axes.map(() => 0),
    least: 0.05,
    amount: far,
    grab: () => middle,
    pointer(grab, ray) {
      if (axes.length === 2) return acrossAxes([axes[0]!, axes[1]!], grab, ray);
      const along = lineParam(grab, axes[0]!, ray.origin, normalize(ray.direction));
      return along == null || !Number.isFinite(along) ? null : [along];
    },
    snap: (numbers, reach, keys) => numbers.map((value, i) => snapOne(value, levels[i]!, reach, keys).value),
    fields(numbers, turn) {
      const { labels, signs } = axisNames(axes, turn);
      return axes.map((_, i) => ({ id: `moveFeature${i}`, label: labels[i]!, mark: labels[i]!, unit: "mm", value: (numbers[i] ?? 0) * signs[i]! + 0, places: 2 }));
    },
    typed(values, turn) {
      const { signs } = axisNames(axes, turn);
      return signs.map((sign, i) => (values[i] ?? Number.NaN) * sign + 0);
    },
    ghost(numbers) {
      const offset = offsetOf(numbers);
      return new Float32Array(faces.flatMap((index) => cornersOf(solid, index).flatMap((p) => add(p, offset))));
    },
    outline(numbers) {
      const offset = offsetOf(numbers);
      return (rims ??= rimsOf(solid, faces)).map((rim) => rim.map((p) => add(p, offset)));
    },
    gap: (from, to) => [add(middle, offsetOf(from)), add(middle, offsetOf(to))],
    op: (numbers, settle) => moveFeatureOp(face, offsetOf(numbers), settle),
    settled(raw) {
      const row = raw as { offset?: unknown; shortMm?: unknown } | null;
      const offset = vec3(row?.offset);
      return offset && typeof row?.shortMm === "number" ? { op: moveFeatureOp(face, offset), numbers: numbersOf(offset), short: row.shortMm } : null;
    },
    nearest(raw) {
      const offset = vec3(raw);
      return offset ? numbersOf(offset) : null;
    },
    measure: (amount) => `${formatMm(amount)} mm`,
    live: (numbers) => `Move ${what} ${formatMm(far(numbers))} mm.`,
    done: (numbers) => `Moved ${what} ${formatMm(far(numbers))} mm`,
    ask: `Type how far the ${what} goes.`,
  };
}

/** The numbers of a step that is already there. */
export const featureNumbers = (read: FeatureRead, offset: Vec3): number[] => read.along.map((axis) => dot(offset, axis) + 0);

