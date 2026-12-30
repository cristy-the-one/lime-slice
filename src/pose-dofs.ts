// The joints a pose solver may turn or slide: what each allows, how a step moves it, and how far apart a loop's ends are.
// The loops and the planted reaches both solve with these.

import { jointAt, type Assembly, type Closure, type Joint } from "./assembly.ts";
import { applyPose, turnDir, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { turnBall, turnInAssembly } from "./pose.ts";
import { cross, direction, dot, sub } from "./vec.ts";

export const CLOSE_MM = 1e-4;
export const FAIL_MM = 0.01;
export const MAX_STEP = 12;
export const BRANCH = 40;
export const STEP_EPS = 1e-2;

export interface Dof { id: string; kind: "hinge" | "slide" | "ball"; axis?: Vec3 }

export type TrainMover = (assembly: Assembly, id: string, delta: number) => Assembly | { reason: string };

let trainMover: TrainMover | null = null;
/** The gear trains hand their mover over when they load, so this file does not import them. */
export function setTrainMover(mover: TrainMover | null): void {
  trainMover = mover;
}
/** A joint moved by `delta`, with its whole gear train when it is in one. */
export const moveJoint: TrainMover = (assembly, id, delta) =>
  coupled(assembly, id) && trainMover ? trainMover(assembly, id, delta) : turnInAssembly(assembly, id, delta);

export const hypot = (v: readonly number[]): number => Math.hypot(...v);
export const unit = (v: Vec3): Vec3 | null => direction(v, 1e-12);
export const dofKey = (dof: Dof): string => dof.kind === "ball" ? `${dof.id}:${dof.axis?.join(",")}` : dof.id;
export const memberOf = (assembly: Assembly, id: string) => assembly.members.find((row) => row.object === id);
export const replace = (assembly: Assembly, member: Assembly["members"][number]): Assembly => ({ ...assembly, members: assembly.members.map((row) => row.object === member.object ? member : row) });

export function chainUp(assembly: Assembly, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = memberOf(assembly, cur)?.parent ?? null;
  }
  return out;
}

export function depth(assembly: Assembly, id: string): number {
  return chainUp(assembly, id).length;
}

export function dofsOf(assembly: Assembly, id: string): Dof[] {
  const joint = memberOf(assembly, id)?.joint;
  if (joint?.kind === "hinge" || joint?.kind === "slide") return [{ id, kind: joint.kind }];
  if (joint?.kind === "ball") return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => ({ id, kind: "ball" as const, axis: axis as Vec3 }));
  return [];
}

export function closureError(closure: Closure, poses: Pick<ReadonlyMap<string, Affine>, "get">): number[] {
  const poseA = poses.get(closure.a.member), poseB = poses.get(closure.b.member);
  if (!poseA || !poseB) return closure.kind === "line" ? [1e6, 1e6] : [1e6, 1e6, 1e6];
  const delta = sub(applyPose(poseA, closure.a.at), applyPose(poseB, closure.b.at));
  if (closure.kind !== "line" || !closure.b.along) return [delta[0], delta[1], delta[2]];
  const along = unit(turnDir(poseB, closure.b.along));
  if (!along) return [delta[0], delta[1]];
  const rest = sub(delta, [along[0] * dot(delta, along), along[1] * dot(delta, along), along[2] * dot(delta, along)]);
  const tmp: Vec3 = Math.abs(along[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(along, tmp))!;
  const v = cross(along, u);
  return [dot(rest, u), dot(rest, v)];
}

export function coupled(assembly: Assembly, id: string): boolean {
  return (assembly.couplings ?? []).some((row) => row.kind !== "clutch" && (row.driver === id || row.driven === id || row.carrier?.body === id));
}

export function room(assembly: Assembly, dof: Dof, dir: number): number {
  const joint = memberOf(assembly, dof.id)?.joint;
  if (!joint || joint.kind === "ball" || dof.kind === "ball") return Infinity;
  const at = jointAt(joint);
  const lo = joint.min ?? -Infinity, hi = joint.max ?? Infinity;
  return dir >= 0 ? hi - at : at - lo;
}

export function applyDof(assembly: Assembly, dof: Dof, delta: number, centreOf: (id: string) => Vec3 | undefined): Assembly | null {
  if (Math.abs(delta) < 1e-15) return assembly;
  if (dof.kind === "ball" && dof.axis) {
    const member = memberOf(assembly, dof.id);
    if (!member) return null;
    const turned = turnBall(member, dof.axis, delta, centreOf(dof.id) ?? member.joint?.pivot ?? [0, 0, 0]);
    return "reason" in turned ? null : replace(assembly, turned);
  }
  const turned = moveJoint(assembly, dof.id, delta);
  return "reason" in turned ? null : turned;
}

/** Gauss-Jordan with partial pivoting on `M`, an n by n+1 augmented matrix in one flat array. Null when a pivot vanishes. */
export function solveLinear(M: Float64Array, n: number): Float64Array | null {
  const w = n + 1;
  for (let col = 0; col < n; col += 1) {
    let best = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(M[r * w + col]!) > Math.abs(M[best * w + col]!)) best = r;
    const lead = M[best * w + col]!;
    if (Math.abs(lead) < 1e-14) return null;
    if (best !== col) for (let c = 0; c < w; c += 1) { const t = M[col * w + c]!; M[col * w + c] = M[best * w + c]!; M[best * w + c] = t; }
    for (let c = col; c <= n; c += 1) M[col * w + c]! /= lead;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = M[r * w + col]!;
      if (f === 0) continue;
      for (let c = col; c <= n; c += 1) M[r * w + c]! -= f * M[col * w + c]!;
    }
  }
  const out = new Float64Array(n);
  for (let r = 0; r < n; r += 1) out[r] = M[r * w + n]!;
  return out;
}

export function atLimit(joint: Joint | undefined): boolean {
  if (!joint || (joint.kind !== "hinge" && joint.kind !== "slide")) return false;
  const at = jointAt(joint);
  return (joint.min !== undefined && at <= joint.min + 1e-4) || (joint.max !== undefined && at >= joint.max - 1e-4);
}

export function drifted(assembly: Assembly, starts: ReadonlyMap<string, number>): boolean {
  for (const [id, was] of starts) if (Math.abs(jointAt(memberOf(assembly, id)?.joint) - was) > BRANCH) return true;
  return false;
}

export function shown(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}
