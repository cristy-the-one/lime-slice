/**
 * What a drag puts somewhere else (docs/plan-direct-edit.md): an edge that is moved or tilted, a face that turns, a hole,
 * a pocket or a boss. Its numbers say where, and the kernel says whether the part holds there. `src/app/placing.ts` runs
 * the drag, the box and the settling for all of them. Everything here is in the solid's own frame.
 */

import type { Vec3 } from "../model-drag.ts";
import type { ModelOp } from "../model-tree.ts";
import type { ModelPick } from "../model-view.ts";
import type { Ray } from "./drag-axis.ts";
import type { HudField } from "./hud.ts";

/** How the pose turns a direction, for the names of the numbers. */
export type Turned = (dir: Vec3) => Vec3;

export interface Placeable {
  /** Tells it from another thing that is pressed. */
  id: string;
  /** What is lit while it is held. */
  picks: ModelPick[];
  /** A point or a line that keeps its place, drawn while it is held. */
  pin: Vec3 | null;
  line: [Vec3, Vec3] | null;
  /** Where its box opens when it was not grabbed. */
  middle: Vec3;
  /** The ways it goes, to know how many millimetres a pixel is. */
  axes: readonly Vec3[];
  /** Its numbers where it is now. */
  rest: readonly number[];
  /** Less than this is a click. */
  least: number;
  amount(numbers: readonly number[]): number;
  grab(ray: Ray): Vec3;
  /** The numbers for the pointer, from where it was grabbed. Null when the view says nothing about them. */
  pointer(grab: Vec3, ray: Ray): number[] | null;
  /** `reach` is how near a level takes the number, in mm. */
  snap(numbers: readonly number[], reach: number, keys: { round: boolean; fine: boolean }): number[];
  fields(numbers: readonly number[], turn: Turned): HudField[];
  /** The numbers for what stands in the box: NaN where that is no number. */
  typed(values: readonly number[], turn: Turned): number[];
  /** What is drawn until the kernel has answered, as triangles. */
  ghost(numbers: readonly number[]): Float32Array;
  /** Lines drawn boldly with it, where the sketch alone would lie hidden in the part. */
  outline?(numbers: readonly number[]): Vec3[][];
  /** From where it settles to where the pointer asks for it. */
  gap(from: readonly number[], to: readonly number[]): [Vec3, Vec3] | null;
  op(numbers: readonly number[], settle: boolean): ModelOp;
  /** Where the kernel put it: the step to store, its numbers, and how far short that is. Null when it only left out what leads off its face. */
  settled(raw: unknown): { op: ModelOp; numbers: number[]; short: number | null } | null;
  /** Where it could go, when the kernel refuses a typed place. */
  nearest(raw: unknown): number[] | null;
  /** "3.2 mm", "5°". */
  measure(amount: number): string;
  /** While it is dragged, and once the step is there. */
  live(numbers: readonly number[]): string;
  done(numbers: readonly number[]): string;
  /** What the box asks for. */
  ask: string;
}

export const vec3 = (raw: unknown): Vec3 | null =>
  Array.isArray(raw) && raw.length === 3 && raw.every((value) => typeof value === "number" && Number.isFinite(value)) ? (raw as Vec3) : null;

/** What the numbers along `axes` are called, as `turn` sees them: a world axis where one runs along it, else up a slope or level. */
export function axisNames(axes: readonly Vec3[], turn: Turned): { labels: string[]; signs: number[] } {
  const signs = axes.map(() => 1);
  const labels = axes.map((axis, i) => {
    const seen = turn(axis);
    const world = seen.findIndex((value) => Math.abs(value) > 1 - 1e-6);
    if (world < 0) {
      if (Math.abs(seen[2]) < 1e-6) return "Level";
      signs[i] = Math.sign(seen[2]);
      return "Up";
    }
    signs[i] = Math.sign(seen[world]!);
    return "XYZ"[world]!;
  });
  return { labels, signs };
}

/** Whole steps with Shift; else a level within `reach` takes the number, unless `fine` asks for the pointer's own. */
export function snapOne(value: number, levels: readonly number[], reach: number, keys: { round?: boolean; fine?: boolean }): { value: number; on: boolean } {
  if (keys.round) return { value: Math.round(value) + 0, on: false };
  if (keys.fine) return { value: Math.round(value * 100) / 100 + 0, on: false };
  const near = levels.reduce((best, level) => (Math.abs(level - value) < Math.abs(best - value) ? level : best), Infinity);
  if (Math.abs(near - value) > reach) return { value: Math.round(value * 10) / 10 + 0, on: false };
  return { value: near + 0, on: true };
}

/** Under the box, once the kernel has said that it stops before the pointer. */
export const shortNote = (thing: Placeable, by: number): string => `The part would break there: it settles ${thing.measure(by)} short.`;

/** The live drag, and where it will settle once the kernel has said so. */
export function liveNote(thing: Placeable, numbers: readonly number[], by: number | null): string {
  return by == null ? thing.live(numbers) : `${thing.live(numbers)} ${shortNote(thing, by)}`;
}

/** After the step is applied. */
export function doneNote(thing: Placeable, numbers: readonly number[], by: number | null): string {
  const settled = by == null ? "" : ` · settled ${thing.measure(by)} short, where the part still holds`;
  return `${thing.done(numbers)}${settled} · Tab to edit`;
}
