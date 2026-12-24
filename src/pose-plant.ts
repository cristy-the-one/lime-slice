/**
 * Planted reach (docs/plan-plant-move.md, section 3). A plant is a part-frame point plus the world
 * position it had when it was planted. Its residual is three numbers, that world position minus the
 * point's world position now, the same shape as a pin's closure error. It is not a Closure: nothing
 * here writes it onto `assembly.closures`.
 *
 * With at least one plant the coordinate descent is skipped. One damped solve, in the style of
 * `solveClamped`, takes each plant and each real closure unweighted, then the drag residual times
 * `DRAG_WEIGHT`. A step whose plant gap or closure gap is over 1e-4 mm is refused, even when the
 * weighted residual fell. With no plant, `solvePose` runs and this path does not.
 */
import { jointAt, memberPose, rotationQuaternion, solveAssembly, type Assembly, type Closure, type Joint, type PoseOf } from "./assembly.ts";
import { trainTurn } from "./gear-train.ts";
import { applyPose, thenPose, turnDir, type Affine } from "./model-space.ts";
import { matMul, rotAbout, type Mat3 } from "./mesh-place.ts";
import type { Vec3 } from "./model-tree.ts";
import { DRIVE_SPAN, loopJointIds, loopMovedIds, relativeResidual } from "./pose-loops.ts";
import { moveSlide, poseChain, solvePose, turnBall, turnHinge, turnInAssembly, type ReachResult } from "./pose.ts";

const CLOSE_MM = 1e-4;
const FAIL_MM = 0.01;
const REACHED_MM = 0.05;
const MAX_STEP = 12;
const BRANCH = 40;
const STEP_EPS = 1e-2;
/**
 * Drag rows are multiplied by this. A plant gap of 0.01 mm contributes 0.01 to the residual.
 * A drag miss of D mm contributes DRAG_WEIGHT * D. At 1e-4, 0.01 mm outranks every drag miss
 * under 100 mm, which is the "many millimetres" the plan asks the weight to lose to.
 * The diagonal damping is λ * DRAG_WEIGHT² with λ on solveClamped's schedule (start 1e-3,
 * shrink on a kept step, grow on a refused one). The DRAG_WEIGHT² cancels in the drag's
 * null-space step, so that step matches the unweighted damped step, while a plant row still
 * dominates the normal equations by about 1/DRAG_WEIGHT².
 */
const DRAG_WEIGHT = 1e-4;
/**
 * Rest rows are `(joint − its value in the assembly as built) × REST_WEIGHT`, one per free degree
 * (a ball's three axes included). It sits below DRAG_WEIGHT so it only breaks a tie. On a 10 mm
 * hinge the drag gradient is DRAG_WEIGHT² × (10 × π/180) × (miss in mm), and the rest gradient is
 * REST_WEIGHT² × (degrees off rest). At 1e-7 those balance near 0.001 mm for a joint 170° off its
 * rest, inside the 0.05 mm reach bar. A plant or a loop is an unweighted row, and a kept step still
 * requires every hard row within 1e-4 mm, so the rest row cannot buy a reach by loosening one.
 */
const REST_WEIGHT = 1e-7;
const DEG = Math.PI / 180;
const EMPTY_REACHES: readonly FrameReach[] = [];
const ZERO: Vec3 = [0, 0, 0];

export interface Plant {
  /** Member the point is on. */
  member: string;
  /** Point in that member's part frame. */
  at: Vec3;
  /** World position at the moment of planting. */
  world: Vec3;
}

export interface PlantedReach extends ReachResult {
  /** Why the pointer was pulled back, in the shape of `loopSentence`. */
  stopped?: string;
  /** Set only by the frame solve. The one-drag plant and `solvePose` leave it unset. */
  frame?: true;
}

/** One reach in a frame solve. `from` is the anchor and does not turn. `to` is the world target. */
export interface FrameReach {
  member: string;
  at: Vec3;
  to: Vec3;
  from?: string;
}

/**
 * A frame with more than one goal. Reaches are drag rows. `locked` joints (the frame's keys) are
 * removed from the free set. `rest` is each joint's value in the assembly as built: hinge degrees,
 * slide millimetres, or a ball's quaternion.
 */
export interface FrameOptions {
  reaches?: readonly FrameReach[];
  locked?: ReadonlySet<string>;
  rest?: ReadonlyMap<string, number | readonly [number, number, number, number]>;
}

/** One goal of a frame. `name` is set only when the goal was not met. */
export interface FrameGoal {
  member: string;
  kind: "reach" | "plant" | "loop";
  leftover: number;
  name?: string;
}

interface Dof { id: string; kind: "hinge" | "slide" | "ball"; axis?: Vec3 }
interface Reading {
  errors: number[];
  plantGap: number;
  closureGap: number;
  /** Worst reach, in mm. The one-drag path's only reach. */
  distance: number;
  /** Sum of the reach distances. The frame solve keeps a step when this falls. */
  cost: number;
  point: Vec3;
  poses: ReadonlyMap<string, Affine>;
  worstPlant?: Plant;
  worstClosure?: Closure;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const hypot = (v: readonly number[]): number => Math.hypot(...v);
const unit = (v: Vec3): Vec3 | null => {
  const n = Math.hypot(...v);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};
const dofKey = (dof: Dof): string => dof.kind === "ball" ? `${dof.id}:${dof.axis?.join(",")}` : dof.id;
const memberOf = (assembly: Assembly, id: string) => assembly.members.find((row) => row.object === id);
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function chainUp(assembly: Assembly, id: string): string[] {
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

function depth(assembly: Assembly, id: string): number {
  return chainUp(assembly, id).length;
}

function childIds(assembly: Assembly): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const member of assembly.members) {
    if (member.parent === null) continue;
    const list = out.get(member.parent);
    if (list) list.push(member.object);
    else out.set(member.parent, [member.object]);
  }
  return out;
}

/** Members on `chain`, plus every descendant, so a closure hung under the drag is part of the solve. */
function sittingOn(assembly: Assembly, chain: ReadonlySet<string>): Set<string> {
  const on = new Set(chain);
  const children = childIds(assembly);
  const stack = [...chain];
  while (stack.length) {
    const id = stack.pop()!;
    for (const child of children.get(id) ?? []) if (!on.has(child)) { on.add(child); stack.push(child); }
  }
  return on;
}

/**
 * Joints a planted drag may turn: `poseChain` of the dragged member, `poseChain` of each planted
 * member, and the loop joints of any real closure whose members sit on those chains. A coupling
 * keeps one unknown per train; the lead carries the rest.
 */
export function plantedFreeJoints(assembly: Assembly, dragged: string, plants: readonly Plant[]): string[] {
  const chain = new Set<string>();
  for (const id of poseChain([assembly], dragged)) chain.add(id);
  for (const plant of plants) for (const id of poseChain([assembly], plant.member)) chain.add(id);
  const on = sittingOn(assembly, chain);
  for (const closure of assembly.closures ?? []) {
    if (!on.has(closure.a.member) && !on.has(closure.b.member)) continue;
    for (const id of loopJointIds(assembly, closure)) chain.add(id);
  }
  const ids = [...chain].filter((id) => {
    const kind = memberOf(assembly, id)?.joint?.kind;
    return kind === "hinge" || kind === "slide" || kind === "ball";
  }).sort((a, b) => depth(assembly, a) - depth(assembly, b) || (a < b ? -1 : 1));
  const skip = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (skip.has(id)) continue;
    out.push(id);
    for (const row of assembly.couplings ?? []) {
      if (row.kind === "clutch") continue;
      const ends = [row.driver, row.driven, ...(row.carrier ? [row.carrier.body] : [])];
      if (!ends.includes(id)) continue;
      for (const other of ends) if (other !== id) skip.add(other);
    }
  }
  return out;
}

function dofsOf(assembly: Assembly, id: string): Dof[] {
  const joint = memberOf(assembly, id)?.joint;
  if (joint?.kind === "hinge" || joint?.kind === "slide") return [{ id, kind: joint.kind }];
  if (joint?.kind === "ball") return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => ({ id, kind: "ball" as const, axis: axis as Vec3 }));
  return [];
}

function closureError(closure: Closure, poses: ReadonlyMap<string, Affine>): number[] {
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

function coupled(assembly: Assembly, id: string): boolean {
  return (assembly.couplings ?? []).some((row) => row.kind !== "clutch" && (row.driver === id || row.driven === id || row.carrier?.body === id));
}

function room(assembly: Assembly, dof: Dof, dir: number): number {
  const joint = memberOf(assembly, dof.id)?.joint;
  if (!joint || joint.kind === "ball" || dof.kind === "ball") return Infinity;
  const at = jointAt(joint);
  const lo = joint.min ?? -Infinity, hi = joint.max ?? Infinity;
  return dir >= 0 ? hi - at : at - lo;
}

function applyDof(assembly: Assembly, dof: Dof, delta: number, centreOf: (id: string) => Vec3 | undefined): Assembly | null {
  if (Math.abs(delta) < 1e-15) return assembly;
  if (dof.kind === "ball" && dof.axis) {
    const member = memberOf(assembly, dof.id);
    if (!member) return null;
    const turned = turnBall(member, dof.axis, delta, centreOf(dof.id) ?? member.joint?.pivot ?? [0, 0, 0]);
    return "reason" in turned ? null : { ...assembly, members: assembly.members.map((row) => row.object === member.object ? turned : row) };
  }
  if (coupled(assembly, dof.id)) {
    const moved = trainTurn(assembly, dof.id, delta, { followLoops: false });
    return "reason" in moved ? null : moved.assembly;
  }
  const turned = turnInAssembly(assembly, dof.id, delta);
  return "reason" in turned ? null : turned;
}

/** Gauss-Jordan with partial pivoting, the same elimination `solveClamped` uses. Null when a pivot vanishes. */
function solveLinear(M: Float64Array, n: number): Float64Array | null {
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

function atLimit(joint: Joint | undefined): boolean {
  if (!joint || (joint.kind !== "hinge" && joint.kind !== "slide")) return false;
  const at = jointAt(joint);
  return (joint.min !== undefined && at <= joint.min + 1e-4) || (joint.max !== undefined && at >= joint.max - 1e-4);
}

function drifted(assembly: Assembly, starts: ReadonlyMap<string, number>): boolean {
  for (const [id, was] of starts) if (Math.abs(jointAt(memberOf(assembly, id)?.joint) - was) > BRANCH) return true;
  return false;
}

interface Task {
  assembly: Assembly;
  poseOf: PoseOf;
  dragged: string;
  at: Vec3;
  plants: readonly Plant[];
  free: readonly string[];
  centreOf: (id: string) => Vec3 | undefined;
  childIds: Map<string, string[]>;
  local: boolean;
  /** Set by the frame solve. Absent, `readOf` is the one-drag reading. */
  reaches?: readonly FrameReach[];
  rest?: ReadonlyMap<string, number | readonly [number, number, number, number]>;
}

function quatMul(a: readonly number[], b: readonly number[]): [number, number, number, number] {
  return [
    a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
    a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
    a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
    a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
  ];
}

/** Rotation vector, in degrees, that takes `rest` onto `now`. The short arc. */
function ballDegrees(now: readonly number[], rest: readonly number[]): Vec3 {
  let q = quatMul(now, [-rest[0]!, -rest[1]!, -rest[2]!, rest[3]!]);
  if (q[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
  const half = Math.acos(Math.max(-1, Math.min(1, q[3])));
  const sinHalf = Math.sin(half);
  if (sinHalf < 1e-12) return [0, 0, 0];
  const scale = (2 * half) * 180 / Math.PI / sinHalf;
  return [q[0] * scale, q[1] * scale, q[2] * scale];
}

/** Rest residual for one free joint, in the same order as `dofsOf`. Missing rest is a zero row. */
function biasOf(assembly: Assembly, id: string, saved: number | readonly [number, number, number, number] | undefined, angles?: ReadonlyMap<string, number>): number[] {
  const joint = memberOf(assembly, id)?.joint;
  if (typeof saved === "number") return [((angles?.get(id) ?? jointAt(joint)) - saved) * REST_WEIGHT];
  if (!saved) return joint?.kind === "ball" ? [0, 0, 0] : [0];
  const member = memberOf(assembly, id);
  if (!member) return [0, 0, 0];
  return ballDegrees(rotationQuaternion(memberPose(member).m), saved).map((value) => value * REST_WEIGHT);
}

function readOf(task: Task, assembly: Assembly, target: Vec3, hard: boolean, known?: ReadonlyMap<string, Affine>, angles?: ReadonlyMap<string, number>): Reading {
  const poses = known ?? solveAssembly(assembly, task.poseOf).poses;
  const errors: number[] = [];
  let plantGap = 0;
  let worstPlant: Plant | undefined;
  for (const plant of task.plants) {
    const pose = poses.get(plant.member);
    const delta = pose ? sub(plant.world, applyPose(pose, plant.at)) : [1e6, 1e6, 1e6] as Vec3;
    errors.push(delta[0], delta[1], delta[2]);
    const gap = Math.hypot(delta[0], delta[1], delta[2]);
    if (gap >= plantGap) { plantGap = gap; worstPlant = plant; }
  }
  let closureGap = 0;
  let worstClosure: Closure | undefined;
  for (const closure of assembly.closures ?? []) {
    const row = closureError(closure, poses);
    for (const value of row) errors.push(value);
    const gap = hypot(row);
    if (gap >= closureGap) { closureGap = gap; worstClosure = closure; }
  }
  const dragPose = poses.get(task.dragged);
  const drag = dragPose ? sub(target, applyPose(dragPose, task.at)) : [1e6, 1e6, 1e6] as Vec3;
  let distance = Math.hypot(drag[0], drag[1], drag[2]);
  let cost = distance;
  let point = dragPose ? applyPose(dragPose, task.at) : [0, 0, 0] as Vec3;
  if (task.reaches) {
    distance = 0;
    cost = 0;
    for (const reach of task.reaches) {
      const pose = poses.get(reach.member);
      const at = pose ? applyPose(pose, reach.at) : [0, 0, 0] as Vec3;
      const row = pose ? sub(reach.to, at) : [1e6, 1e6, 1e6] as Vec3;
      const gap = Math.hypot(row[0], row[1], row[2]);
      cost += gap;
      if (gap >= distance) { distance = gap; point = at; }
      if (!hard) for (const value of row) errors.push(value * DRAG_WEIGHT);
    }
  } else if (!hard) {
    for (const value of drag) errors.push(value * DRAG_WEIGHT);
  }
  if (!hard && task.rest) for (const id of task.free) for (const value of biasOf(assembly, id, task.rest.get(id), angles)) errors.push(value);
  return { errors, plantGap, closureGap, distance, cost, point, poses, ...(worstPlant ? { worstPlant } : {}), ...(worstClosure ? { worstClosure } : {}) };
}

/** World poses with `id` and its descendants placed again. Null when the parent pose is missing. */
function posesBelow(assembly: Assembly, base: ReadonlyMap<string, Affine>, id: string, children: Map<string, string[]>): Map<string, Affine> | null {
  const byId = new Map(assembly.members.map((row) => [row.object, row]));
  const moved = byId.get(id);
  const above = moved?.parent ? base.get(moved.parent) : undefined;
  if (!moved || !above) return null;
  const poses = new Map(base);
  poses.set(id, thenPose(memberPose(moved), above));
  const queue = [id];
  for (let head = 0; head < queue.length; head += 1) {
    const parent = queue[head]!;
    const at = poses.get(parent)!;
    for (const child of children.get(parent) ?? []) {
      const member = byId.get(child);
      if (!member || queue.includes(child)) continue;
      poses.set(child, thenPose(memberPose(member), at));
      queue.push(child);
    }
  }
  return poses;
}

function jacobian(task: Task, assembly: Assembly, dofs: readonly Dof[], reading: Reading, target: Vec3, hard: boolean): number[][] {
  const base = reading.errors;
  return dofs.map((dof) => {
    const nudged = applyDof(assembly, dof, STEP_EPS, task.centreOf);
    if (!nudged) return base.map(() => 0);
    const below = task.local && dof.kind !== "ball" ? posesBelow(nudged, reading.poses, dof.id, task.childIds) : null;
    const next = (below ? readOf(task, nudged, target, hard, below) : readOf(task, nudged, target, hard)).errors;
    const col = new Array<number>(base.length);
    for (let i = 0; i < base.length; i += 1) col[i] = ((next[i] ?? 0) - (base[i] ?? 0)) / STEP_EPS;
    return col;
  });
}

function lmStep(dofs: readonly Dof[], cols: number[][], base: readonly number[], lambda: number, dampScale: number): Float64Array | null {
  const n = dofs.length;
  const m = base.length;
  const w = n + 1;
  const aug = new Float64Array(n * w);
  const damp = lambda * dampScale;
  for (let j = 0; j < n; j += 1) {
    const cj = cols[j]!;
    for (let k = 0; k < n; k += 1) {
      const ck = cols[k]!;
      let sum = j === k ? damp : 0;
      for (let i = 0; i < m; i += 1) sum += (cj[i] ?? 0) * (ck[i] ?? 0);
      aug[j * w + k] = sum;
    }
    let sum = 0;
    for (let i = 0; i < m; i += 1) sum += (cj[i] ?? 0) * (base[i] ?? 0);
    aug[j * w + n] = -sum;
  }
  return solveLinear(aug, n);
}

function applySteps(task: Task, assembly: Assembly, dofs: readonly Dof[], dx: Float64Array, alpha: number): { assembly: Assembly; clamped: Set<string> } | null {
  if (task.reaches) return applyFrameSteps(task, assembly, dofs, dx, alpha);
  let trial = assembly;
  const clamped = new Set<string>();
  let moved = false;
  for (let j = 0; j < dofs.length; j += 1) {
    let step = (dx[j] ?? 0) * alpha;
    if (!Number.isFinite(step)) continue;
    const allowed = Math.min(MAX_STEP, Math.max(0, room(trial, dofs[j]!, step)));
    if (Math.abs(step) > allowed + 1e-9) {
      step = Math.sign(step) * allowed;
      if (allowed < MAX_STEP - 1e-6) clamped.add(dofKey(dofs[j]!));
    }
    if (Math.abs(step) < 1e-12) continue;
    const next = applyDof(trial, dofs[j]!, step, task.centreOf);
    if (!next) { clamped.add(dofKey(dofs[j]!)); continue; }
    trial = next;
    moved = true;
  }
  return moved ? { assembly: trial, clamped } : null;
}

/** One members array for a whole frame step. A non-root hinge or slide is replaced in place; a coupling or a root goes through `applyDof`. */
function applyFrameSteps(task: Task, assembly: Assembly, dofs: readonly Dof[], dx: Float64Array, alpha: number): { assembly: Assembly; clamped: Set<string> } | null {
  let members = assembly.members.slice();
  const atOf = new Map(members.map((row, index) => [row.object, index]));
  const clamped = new Set<string>();
  let moved = false;
  for (let j = 0; j < dofs.length; j += 1) {
    let step = (dx[j] ?? 0) * alpha;
    if (!Number.isFinite(step)) continue;
    const dof = dofs[j]!;
    const index = atOf.get(dof.id);
    if (index === undefined) continue;
    const member = members[index]!;
    const joint = member.joint;
    const at = jointAt(joint);
    const lo = joint && joint.kind !== "ball" ? joint.min ?? -Infinity : -Infinity;
    const hi = joint && joint.kind !== "ball" ? joint.max ?? Infinity : Infinity;
    const allowed = Math.min(MAX_STEP, Math.max(0, step >= 0 ? hi - at : at - lo));
    if (Math.abs(step) > allowed + 1e-9) {
      step = Math.sign(step) * allowed;
      if (allowed < MAX_STEP - 1e-6) clamped.add(dofKey(dof));
    }
    if (Math.abs(step) < 1e-12) continue;
    if (dof.kind === "ball" || member.parent === null || coupled(assembly, dof.id)) {
      const next = applyDof({ ...assembly, members }, dof, step, task.centreOf);
      if (!next) { clamped.add(dofKey(dof)); continue; }
      members = next.members.slice();
      atOf.clear();
      for (let i = 0; i < members.length; i += 1) atOf.set(members[i]!.object, i);
    } else {
      const turned = joint?.kind === "slide" ? moveSlide(member, step) : turnHinge(member, step);
      if ("reason" in turned) { clamped.add(dofKey(dof)); continue; }
      members[index] = turned;
    }
    moved = true;
  }
  return moved ? { assembly: { ...assembly, members }, clamped } : null;
}

/**
 * Pull plants and real closures back under 1e-4 mm after a finite drag step opened them.
 * Internal tries may sit above that; the pose is returned only once they are inside it.
 * Null when they cannot be, or the branch guard would trip.
 */
function snapHard(task: Task, assembly: Assembly, target: Vec3, starts: ReadonlyMap<string, number>): { assembly: Assembly; reading: Reading } | null {
  let current = assembly;
  let lambda = 1e-3;
  let reading = readOf(task, current, target, true);
  if (reading.plantGap <= CLOSE_MM && reading.closureGap <= CLOSE_MM) return { assembly: current, reading };
  const dofs = task.free.flatMap((id) => dofsOf(current, id));
  if (!dofs.length) return null;
  let cols: number[][] | null = null;
  for (let iter = 0; iter < 16 && (reading.plantGap > CLOSE_MM || reading.closureGap > CLOSE_MM); iter += 1) {
    if (!cols || !task.reaches) cols = frameColumns(task, current, dofs, reading, target, true);
    const dx = lmStep(dofs, cols, reading.errors, lambda, 1);
    if (!dx) { cols = null; lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
    let kept = false;
    for (let halve = 0, alpha = 1; halve < 8; halve += 1, alpha *= 0.5) {
      const stepped = applySteps(task, current, dofs, dx, alpha);
      if (!stepped || drifted(stepped.assembly, starts)) continue;
      const next = readOf(task, stepped.assembly, target, true);
      const gap = Math.max(next.plantGap, next.closureGap);
      if (gap < Math.max(reading.plantGap, reading.closureGap) - 1e-15) {
        current = stepped.assembly;
        reading = next;
        kept = true;
        break;
      }
    }
    if (kept) { lambda = Math.max(lambda * 0.3, 1e-8); if (!task.reaches) cols = null; }
    else { cols = null; lambda = Math.min(lambda * 8, 1e12); if (lambda >= 1e12) break; }
  }
  if (reading.plantGap > CLOSE_MM || reading.closureGap > CLOSE_MM || drifted(current, starts)) return null;
  return { assembly: current, reading: readOf(task, current, target, false) };
}

interface SolvedStep { assembly: Assembly; reading: Reading; sweeps: number; limited?: string }

/** One damped solve toward `target`. Kept poses hold every plant and real closure within 1e-4 mm. */
function damped(task: Task, target: Vec3, starts: ReadonlyMap<string, number>): SolvedStep {
  let current = task.assembly;
  let lambda = 1e-3;
  let skip = new Set<string>();
  let reading = readOf(task, current, target, false);
  let best = current;
  let bestReading = reading;
  let sweeps = 0;
  const remember = (assembly: Assembly, next: Reading): void => {
    if (next.plantGap <= CLOSE_MM && next.closureGap <= CLOSE_MM && next.distance < bestReading.distance) {
      best = assembly;
      bestReading = next;
    }
  };
  remember(current, reading);
  for (let iter = 0; iter < 64 && reading.distance > REACHED_MM; iter += 1) {
    sweeps += 1;
    let dofs = task.free.flatMap((id) => dofsOf(current, id)).filter((dof) => !skip.has(dofKey(dof)));
    if (!dofs.length) { skip = new Set(); dofs = task.free.flatMap((id) => dofsOf(current, id)); }
    if (!dofs.length) break;
    const dx = lmStep(dofs, jacobian(task, current, dofs, reading, target, false), reading.errors, lambda, DRAG_WEIGHT * DRAG_WEIGHT);
    if (!dx) { lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
    let kept = false;
    let clamped = new Set<string>();
    for (let halve = 0, alpha = 1; halve < 10; halve += 1, alpha *= 0.5) {
      const stepped = applySteps(task, current, dofs, dx, alpha);
      if (!stepped || drifted(stepped.assembly, starts)) continue;
      clamped = stepped.clamped;
      let trial = stepped.assembly;
      let next = readOf(task, trial, target, false);
      if (next.plantGap > CLOSE_MM || next.closureGap > CLOSE_MM) {
        if (Math.max(next.plantGap, next.closureGap) > 20) continue;
        const snapped = snapHard(task, trial, target, starts);
        if (!snapped) continue;
        trial = snapped.assembly;
        next = snapped.reading;
        if (next.plantGap > CLOSE_MM || next.closureGap > CLOSE_MM) continue;
      }
      if (next.distance < reading.distance - 1e-9) {
        current = trial;
        reading = next;
        kept = true;
        remember(current, reading);
        break;
      }
    }
    if (kept) {
      lambda = Math.max(lambda * 0.3, 1e-8);
      skip = clamped;
      if (reading.distance <= REACHED_MM) break;
    } else {
      lambda = Math.min(lambda * 8, 1e12);
      skip = clamped.size ? clamped : skip;
      if (lambda >= 1e12) break;
    }
  }
  const limited = task.free.find((id) => atLimit(memberOf(best, id)?.joint));
  return { assembly: best, reading: bestReading, sweeps, ...(limited ? { limited } : {}) };
}

function shown(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}

/**
 * The clamp sentence, in the shape of `loopSentence`. A joint at a stop keeps "<name> is at its limit."
 * A real loop with nothing at a stop is still a dead point. A plain chain in that case is stretched
 * straight: there is no toggle to be dead, so the words say that once, here.
 */
function plantSentence(assembly: Assembly, dragged: string, names: (id: string) => string, reading: Reading, limited?: string): string {
  const loop = (assembly.closures ?? []).length > 0;
  const why = limited ? `${names(limited)} is at its limit.` : loop ? "the links are at their dead point." : "the chain is fully stretched.";
  const joint = memberOf(assembly, limited ?? dragged)?.joint;
  const value = jointAt(joint);
  const unitText = joint?.kind === "slide" ? " mm" : "°";
  const where = `${shown(value)}${unitText}`;
  if (reading.worstClosure && reading.closureGap >= reading.plantGap) {
    const closure = reading.worstClosure;
    return `The loop between ${names(closure.a.member)} and ${names(closure.b.member)} cannot close past ${where}: ${why}`;
  }
  return `The plant on ${names(reading.worstPlant?.member ?? dragged)} cannot stay past ${where}: ${why}`;
}

function partners(assembly: Assembly, id: string): string[] {
  const out: string[] = [];
  for (const row of assembly.couplings ?? []) {
    if (row.kind === "clutch") continue;
    const ends = [row.driver, row.driven, ...(row.carrier ? [row.carrier.body] : [])];
    if (!ends.includes(id)) continue;
    for (const other of ends) if (other !== id && !out.includes(other)) out.push(other);
  }
  return out;
}

function columnNorm(columns: readonly number[][]): number {
  let sum = 0;
  for (const column of columns) for (const value of column) sum += value * value;
  return Math.sqrt(sum);
}

/** True when every plant and every reach already lies in the other joints' span, each on its own rows. */
function goalsSpanned(free: number[][], column: number[], blocks: readonly [number, number][]): boolean {
  if (!column.length) return true;
  if (!blocks.length) return relativeResidual(free, column) <= DRIVE_SPAN;
  return blocks.every(([start, end]) => relativeResidual(free.map((other) => other.slice(start, end)), column.slice(start, end)) <= DRIVE_SPAN);
}

/**
 * How the plants and the reaches move when each joint turns. One block per goal, so a reach and a
 * plant are not required to share a coefficient. Closure rows are not in here: `loopMovedIds`
 * already decided those.
 */
function pointColumns(assembly: Assembly, poseOf: PoseOf, joints: readonly string[], reaches: readonly FrameReach[], plants: readonly Plant[]): { columns: Map<string, number[][]>; blocks: [number, number][] } {
  const measure = (current: Assembly): { rows: number[]; blocks: [number, number][] } => {
    const poses = solveAssembly(current, poseOf).poses;
    const rows: number[] = [];
    const blocks: [number, number][] = [];
    const push = (member: string, at: Vec3): void => {
      const start = rows.length;
      const pose = poses.get(member);
      const point = pose ? applyPose(pose, at) : ZERO;
      rows.push(point[0], point[1], point[2]);
      blocks.push([start, rows.length]);
    };
    for (const plant of plants) push(plant.member, plant.at);
    for (const reach of reaches) push(reach.member, reach.at);
    return { rows, blocks };
  };
  const base = measure(assembly);
  const columns = new Map<string, number[][]>();
  for (const id of joints) {
    const cols: number[][] = [];
    for (const dof of dofsOf(assembly, id)) {
      const nudged = applyDof(assembly, dof, STEP_EPS, () => undefined);
      if (!nudged) { cols.push(base.rows.map(() => 0)); continue; }
      const next = measure(nudged).rows;
      cols.push(next.map((value, index) => (value - base.rows[index]!) / STEP_EPS));
    }
    columns.set(id, cols);
  }
  return { columns, blocks: base.blocks };
}

/**
 * Joints one frame may turn. Each reach and each plant contributes the joints on its chain, cut
 * at `from`. A key, and a joint `from` held, is removed and counts as driven. A loop joint on
 * that chain stays put when its motion of every plant and every reach already lies in the span
 * of the other joints on the chain (`relativeResidual` ≤ `DRIVE_SPAN` on that goal's rows
 * alone). A joint that does not move those points is left for the loop rank. The smaller motion
 * is tested first, so the joint that moves the goal more is the one kept when two columns
 * repeat each other. The loops then add the joints `loopMovedIds` would move with the kept
 * chain as the input, the same rank the loop solver uses. A joint the goals' rows did not need
 * is not added back. Nothing here reads a joint's name or its kind. A gear train then keeps its
 * lead.
 */
function frameFreeJoints(assembly: Assembly, reaches: readonly FrameReach[], plants: readonly Plant[], locked: ReadonlySet<string>, poseOf: PoseOf): string[] {
  const driven = new Set(locked);
  const chain = new Set<string>();
  const take = (id: string, from?: string) => {
    const full = [...poseChain([assembly], id)];
    const cut = from ? full.indexOf(from) : -1;
    const kept = cut >= 0 ? full.slice(0, cut) : full;
    if (cut >= 0) for (const held of full.slice(cut)) driven.add(held);
    for (const joint of kept) if (!driven.has(joint)) chain.add(joint);
  };
  for (const reach of reaches) take(reach.member, reach.from);
  for (const plant of plants) take(plant.member);
  if (assembly.closures?.length) {
    const inLoop = new Set<string>();
    for (const closure of assembly.closures) for (const id of loopJointIds(assembly, closure)) inLoop.add(id);
    const dropped = new Set<string>();
    const loopOnChain = [...chain].filter((id) => inLoop.has(id));
    if (loopOnChain.length && (reaches.length || plants.length)) {
      const measured = pointColumns(assembly, poseOf, loopOnChain, reaches, plants);
      const aside = new Set<string>();
      const ranked = [...loopOnChain].sort((a, b) => columnNorm(measured.columns.get(a) ?? []) - columnNorm(measured.columns.get(b) ?? []));
      for (const id of ranked) {
        const free: number[][] = [];
        for (const other of loopOnChain) {
          if (other === id || aside.has(other)) continue;
          for (const column of measured.columns.get(other) ?? []) free.push(column);
        }
        const mine = measured.columns.get(id) ?? [];
        // A zero column does not move this goal, so it is not a repeat of another joint. The loop rank decides it.
        const covered = mine.length > 0 && mine.every((column) => columnNorm([column]) > 1e-15 && goalsSpanned(free, column, measured.blocks));
        if (!covered) continue;
        aside.add(id);
        dropped.add(id);
        chain.delete(id);
      }
    }
    const input = new Set<string>(driven);
    for (const id of chain) input.add(id);
    for (const id of loopMovedIds(assembly, input, poseOf)) if (!driven.has(id) && !dropped.has(id)) chain.add(id);
  }
  const skip = new Set<string>();
  for (const id of driven) for (const other of partners(assembly, id)) skip.add(other);
  const ids = [...chain].filter((id) => {
    if (skip.has(id) || driven.has(id)) return false;
    const kind = memberOf(assembly, id)?.joint?.kind;
    return kind === "hinge" || kind === "slide" || kind === "ball";
  }).sort((a, b) => depth(assembly, a) - depth(assembly, b) || (a < b ? -1 : 1));
  const out: string[] = [];
  for (const id of ids) {
    if (skip.has(id)) continue;
    out.push(id);
    for (const other of partners(assembly, id)) skip.add(other);
  }
  return out;
}

function jointWorld(assembly: Assembly, poses: ReadonlyMap<string, Affine>, id: string): { kind: "hinge" | "slide"; axis: Vec3; pivot: Vec3 } | null {
  const member = memberOf(assembly, id);
  const joint = member?.joint;
  const pose = poses.get(id);
  if (!member || !pose || (joint?.kind !== "hinge" && joint?.kind !== "slide")) return null;
  const raw = turnDir(pose, joint.axis);
  if (joint.kind === "slide") return { kind: "slide", axis: raw, pivot: applyPose(pose, joint.pivot) };
  const n = Math.hypot(raw[0], raw[1], raw[2]) || 1;
  return { kind: "hinge", axis: [raw[0] / n, raw[1] / n, raw[2] / n], pivot: applyPose(pose, joint.pivot) };
}

/**
 * Jacobian columns for hinges and slides. A finite difference here was one placed assembly per degree per
 * iteration; the chain rule is the same column. Couplings, balls and line closures keep the difference.
 */
function analyticColumns(task: Task, assembly: Assembly, dofs: readonly Dof[], reading: Reading, hard: boolean): number[][] {
  const poses = reading.poses;
  const closures = assembly.closures ?? [];
  const reaches = hard ? EMPTY_REACHES : task.reaches ?? EMPTY_REACHES;
  const bias = !hard && task.rest ? dofs.length : 0;
  const rows = task.plants.length * 3 + closures.length * 3 + reaches.length * 3 + bias;
  const n = dofs.length;
  const ax = new Float64Array(n * 3);
  const pv = new Float64Array(n * 3);
  const slide = new Uint8Array(n);
  for (let j = 0; j < n; j += 1) {
    const world = jointWorld(assembly, poses, dofs[j]!.id);
    if (!world) continue;
    ax[j * 3] = world.axis[0]; ax[j * 3 + 1] = world.axis[1]; ax[j * 3 + 2] = world.axis[2];
    pv[j * 3] = world.pivot[0]; pv[j * 3 + 1] = world.pivot[1]; pv[j * 3 + 2] = world.pivot[2];
    slide[j] = world.kind === "slide" ? 1 : 0;
  }
  const chains = new Map<string, Set<string>>();
  const chainOf = (member: string): Set<string> => {
    const had = chains.get(member);
    if (had) return had;
    const set = new Set<string>();
    let cur: string | null = member;
    while (cur) { set.add(cur); cur = memberOf(assembly, cur)?.parent ?? null; }
    chains.set(member, set);
    return set;
  };
  const cols = new Array<number[]>(n);
  for (let j = 0; j < n; j += 1) {
    const col = new Array<number>(rows);
    const id = dofs[j]!.id;
    const sx = ax[j * 3]!, sy = ax[j * 3 + 1]!, sz = ax[j * 3 + 2]!;
    const px = pv[j * 3]!, py = pv[j * 3 + 1]!, pz = pv[j * 3 + 2]!;
    const isSlide = slide[j] === 1;
    let r = 0;
    const write = (member: string, local: Vec3, scale: number): void => {
      if (!chainOf(member).has(id)) { col[r++] = 0; col[r++] = 0; col[r++] = 0; return; }
      const pose = poses.get(member);
      if (!pose) { col[r++] = 0; col[r++] = 0; col[r++] = 0; return; }
      const p = applyPose(pose, local);
      if (isSlide) { col[r++] = sx * scale; col[r++] = sy * scale; col[r++] = sz * scale; return; }
      const vx = p[0] - px, vy = p[1] - py, vz = p[2] - pz;
      const k = DEG * scale;
      col[r++] = (sy * vz - sz * vy) * k;
      col[r++] = (sz * vx - sx * vz) * k;
      col[r++] = (sx * vy - sy * vx) * k;
    };
    for (const plant of task.plants) write(plant.member, plant.at, -1);
    for (const closure of closures) {
      const chainA = chainOf(closure.a.member);
      const chainB = chainOf(closure.b.member);
      const poseA = poses.get(closure.a.member), poseB = poses.get(closure.b.member);
      const onA = chainA.has(id) && poseA, onB = chainB.has(id) && poseB;
      if (!onA && !onB) { col[r++] = 0; col[r++] = 0; col[r++] = 0; continue; }
      const rate = (pose: Affine, local: Vec3): Vec3 => {
        const p = applyPose(pose, local);
        if (isSlide) return [sx, sy, sz];
        const vx = p[0] - px, vy = p[1] - py, vz = p[2] - pz;
        return [(sy * vz - sz * vy) * DEG, (sz * vx - sx * vz) * DEG, (sx * vy - sy * vx) * DEG];
      };
      const a = onA ? rate(poseA!, closure.a.at) : ZERO;
      const b = onB ? rate(poseB!, closure.b.at) : ZERO;
      col[r++] = a[0] - b[0]; col[r++] = a[1] - b[1]; col[r++] = a[2] - b[2];
    }
    for (const reach of reaches) write(reach.member, reach.at, -DRAG_WEIGHT);
    for (let i = 0; i < bias; i += 1) col[r++] = i === j ? REST_WEIGHT : 0;
    cols[j] = col;
  }
  return cols;
}

function frameColumns(task: Task, assembly: Assembly, dofs: readonly Dof[], reading: Reading, target: Vec3, hard: boolean): number[][] {
  const lines = (assembly.closures ?? []).some((closure) => closure.kind === "line");
  const balls = dofs.some((dof) => dof.kind === "ball");
  if (task.reaches && task.local && !lines && !balls) return analyticColumns(task, assembly, dofs, reading, hard);
  return jacobian(task, assembly, dofs, reading, target, hard);
}

function hardOpen(reading: Reading): boolean {
  return reading.plantGap > CLOSE_MM || reading.closureGap > CLOSE_MM;
}

/** The frame's stop: every hard row within 1e-4 mm and every reach within 0.05 mm. */
function frameDone(reading: Reading): boolean {
  return reading.distance <= REACHED_MM && !hardOpen(reading);
}

const mulVec = (m: Mat3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

interface PoseState { poses: Map<string, Affine>; angles: Map<string, number> }

/** Hinges and slides, no couplings, balls, line closures or a free root: the frame can step the placed poses. */
function poseFast(task: Task): boolean {
  if (!task.reaches || !task.local) return false;
  if ((task.assembly.closures ?? []).some((closure) => closure.kind === "line")) return false;
  for (const id of task.free) {
    const member = memberOf(task.assembly, id);
    const kind = member?.joint?.kind;
    if (!member || member.parent === null || (kind !== "hinge" && kind !== "slide")) return false;
  }
  return true;
}

function poseState(task: Task): PoseState {
  return {
    poses: new Map(solveAssembly(task.assembly, task.poseOf).poses),
    angles: new Map(task.free.map((id) => [id, jointAt(memberOf(task.assembly, id)?.joint)])),
  };
}

function copyState(state: PoseState): PoseState {
  return { poses: new Map(state.poses), angles: new Map(state.angles) };
}

function restoreState(state: PoseState, saved: PoseState): void {
  state.poses.clear();
  for (const [id, pose] of saved.poses) state.poses.set(id, pose);
  state.angles.clear();
  for (const [id, angle] of saved.angles) state.angles.set(id, angle);
}

function spinPose(pose: Affine, rot: Mat3, pivot: Vec3): Affine {
  const shifted: Vec3 = [pose.t[0] - pivot[0], pose.t[1] - pivot[1], pose.t[2] - pivot[2]];
  const turned = mulVec(rot, shifted);
  return { m: matMul(rot, pose.m), t: [pivot[0] + turned[0], pivot[1] + turned[1], pivot[2] + turned[2]] };
}

/** Turn one hinge or slide in the placed poses. Descendants ride with it. Returns whether a limit cut the step. */
function nudgeJoint(task: Task, state: PoseState, id: string, step: number): boolean {
  const member = memberOf(task.assembly, id);
  const joint = member?.joint;
  const pose = state.poses.get(id);
  if (!member || !joint || !pose || (joint.kind !== "hinge" && joint.kind !== "slide")) return false;
  const at = state.angles.get(id) ?? jointAt(joint);
  const room = step >= 0 ? (joint.max ?? Infinity) - at : at - (joint.min ?? -Infinity);
  let applied = step;
  let cut = false;
  if (Math.abs(applied) > MAX_STEP) applied = Math.sign(applied) * MAX_STEP;
  if (Math.abs(applied) > room + 1e-9) { applied = Math.sign(applied) * Math.max(0, room); cut = true; }
  if (Math.abs(applied) < 1e-12) return cut;
  state.angles.set(id, at + applied);
  const ids = [id];
  for (let head = 0; head < ids.length; head += 1) for (const child of task.childIds.get(ids[head]!) ?? []) ids.push(child);
  if (joint.kind === "slide") {
    const dir = turnDir(pose, joint.axis);
    const shift: Vec3 = [dir[0] * applied, dir[1] * applied, dir[2] * applied];
    for (const body of ids) {
      const atPose = state.poses.get(body);
      if (!atPose) continue;
      state.poses.set(body, { m: atPose.m, t: [atPose.t[0] + shift[0], atPose.t[1] + shift[1], atPose.t[2] + shift[2]] });
    }
    return cut;
  }
  const rot = rotAbout(turnDir(pose, joint.axis), applied * DEG);
  const pivot = applyPose(pose, joint.pivot);
  for (const body of ids) {
    const atPose = state.poses.get(body);
    if (atPose) state.poses.set(body, spinPose(atPose, rot, pivot));
  }
  return cut;
}

function nudgeDofs(task: Task, state: PoseState, dofs: readonly Dof[], dx: Float64Array, alpha: number): Set<string> {
  const clamped = new Set<string>();
  for (let j = 0; j < dofs.length; j += 1) {
    const step = (dx[j] ?? 0) * alpha;
    if (!Number.isFinite(step) || Math.abs(step) < 1e-12) continue;
    if (nudgeJoint(task, state, dofs[j]!.id, step)) clamped.add(dofKey(dofs[j]!));
  }
  return clamped;
}

function poseReading(task: Task, state: PoseState, target: Vec3, hard: boolean): Reading {
  return readOf(task, task.assembly, target, hard, state.poses, state.angles);
}

/** Pull plants and closures back, in pose space. False restores `state` when they will not come back inside 1e-4 mm. */
function settlePoses(task: Task, state: PoseState, target: Vec3): boolean {
  const saved = copyState(state);
  let reading = poseReading(task, state, target, true);
  if (!hardOpen(reading)) return true;
  const dofs = task.free.flatMap((id) => dofsOf(task.assembly, id));
  if (!dofs.length) { restoreState(state, saved); return false; }
  let lambda = 1e-3;
  let cols: number[][] | null = null;
  for (let iter = 0; iter < 16 && hardOpen(reading); iter += 1) {
    if (!cols) cols = analyticColumns(task, task.assembly, dofs, reading, true);
    const dx = lmStep(dofs, cols, reading.errors, lambda, 1);
    if (!dx) { cols = null; lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
    const before = copyState(state);
    let kept = false;
    for (let halve = 0, alpha = 1; halve < 8; halve += 1, alpha *= 0.5) {
      restoreState(state, before);
      nudgeDofs(task, state, dofs, dx, alpha);
      const next = poseReading(task, state, target, true);
      if (Math.max(next.plantGap, next.closureGap) < Math.max(reading.plantGap, reading.closureGap) - 1e-15) {
        reading = next;
        kept = true;
        break;
      }
    }
    if (kept) lambda = Math.max(lambda * 0.3, 1e-8);
    else { restoreState(state, before); cols = null; lambda = Math.min(lambda * 8, 1e12); if (lambda >= 1e12) break; }
  }
  if (hardOpen(reading)) { restoreState(state, saved); return false; }
  return true;
}

function materialize(task: Task, state: PoseState): Assembly {
  let assembly = task.assembly;
  const ids = [...state.angles.keys()].sort((a, b) => depth(assembly, a) - depth(assembly, b));
  for (const id of ids) {
    const delta = (state.angles.get(id) ?? 0) - jointAt(memberOf(assembly, id)?.joint);
    if (Math.abs(delta) < 1e-12) continue;
    const turned = turnInAssembly(assembly, id, delta);
    if ("reason" in turned) continue;
    assembly = turned;
  }
  return assembly;
}

function dampedPoses(task: Task): SolvedStep {
  const state = poseState(task);
  const target = task.reaches?.[0]?.to ?? [0, 0, 0] as Vec3;
  let lambda = 1e-3;
  let skip = new Set<string>();
  let reading = poseReading(task, state, target, false);
  let best = copyState(state);
  let bestReading = reading;
  let haveBest = !hardOpen(reading);
  let sweeps = 0;
  const remember = (): void => {
    if (hardOpen(reading)) return;
    if (!haveBest || reading.distance < bestReading.distance) { best = copyState(state); bestReading = reading; haveBest = true; }
  };
  for (let iter = 0; iter < 64 && !frameDone(reading); iter += 1) {
    sweeps += 1;
    let dofs = task.free.flatMap((id) => dofsOf(task.assembly, id)).filter((dof) => !skip.has(dofKey(dof)));
    if (!dofs.length) { skip = new Set(); dofs = task.free.flatMap((id) => dofsOf(task.assembly, id)); }
    if (!dofs.length) break;
    const dx = lmStep(dofs, analyticColumns(task, task.assembly, dofs, reading, false), reading.errors, lambda, DRAG_WEIGHT * DRAG_WEIGHT);
    if (!dx) { lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
    const saved = copyState(state);
    let kept = false;
    let clamped = new Set<string>();
    for (let halve = 0, alpha = 1; halve < 10; halve += 1, alpha *= 0.5) {
      restoreState(state, saved);
      clamped = nudgeDofs(task, state, dofs, dx, alpha);
      let next = poseReading(task, state, target, false);
      if (hardOpen(next)) {
        if (Math.max(next.plantGap, next.closureGap) > 20) continue;
        if (!settlePoses(task, state, target)) continue;
        next = poseReading(task, state, target, false);
        if (hardOpen(next)) continue;
      }
      if (hardOpen(reading) || next.cost < reading.cost - 1e-9) {
        reading = next;
        kept = true;
        remember();
        break;
      }
    }
    if (!kept) restoreState(state, saved);
    if (kept) {
      lambda = Math.max(lambda * 0.3, 1e-8);
      skip = clamped;
      if (frameDone(reading)) break;
    } else {
      lambda = Math.min(lambda * 8, 1e12);
      skip = clamped.size ? clamped : skip;
      if (lambda >= 1e12) break;
    }
  }
  const assembly = materialize(task, best);
  const readingOut = readOf(task, assembly, target, false);
  const limited = task.free.find((id) => atLimit(memberOf(assembly, id)?.joint));
  return { assembly, reading: readingOut, sweeps, ...(limited ? { limited } : {}) };
}

function dampedFrame(task: Task): SolvedStep {
  if (poseFast(task)) return dampedPoses(task);
  let current = task.assembly;
  let lambda = 1e-3;
  let skip = new Set<string>();
  const target = task.reaches?.[0]?.to ?? [0, 0, 0] as Vec3;
  let reading = readOf(task, current, target, false);
  let best = current;
  let bestReading = reading;
  let haveBest = !hardOpen(reading);
  let sweeps = 0;
  const remember = (assembly: Assembly, next: Reading): void => {
    if (hardOpen(next)) return;
    if (!haveBest || next.distance < bestReading.distance) { best = assembly; bestReading = next; haveBest = true; }
  };
  remember(current, reading);
  for (let iter = 0; iter < 64 && !frameDone(reading); iter += 1) {
    sweeps += 1;
    let dofs = task.free.flatMap((id) => dofsOf(current, id)).filter((dof) => !skip.has(dofKey(dof)));
    if (!dofs.length) { skip = new Set(); dofs = task.free.flatMap((id) => dofsOf(current, id)); }
    if (!dofs.length) break;
    const dx = lmStep(dofs, frameColumns(task, current, dofs, reading, target, false), reading.errors, lambda, DRAG_WEIGHT * DRAG_WEIGHT);
    if (!dx) { lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
    let kept = false;
    let clamped = new Set<string>();
    for (let halve = 0, alpha = 1; halve < 10; halve += 1, alpha *= 0.5) {
      const stepped = applySteps(task, current, dofs, dx, alpha);
      if (!stepped) continue;
      clamped = stepped.clamped;
      let trial = stepped.assembly;
      let next = readOf(task, trial, target, false);
      if (hardOpen(next)) {
        if (Math.max(next.plantGap, next.closureGap) > 20) continue;
        // The branch guard is the gesture's. A frame may leave the built pose by more than that, so the snap
        // is measured from the pose this step started at.
        const here = new Map(task.free.map((id) => [id, jointAt(memberOf(trial, id)?.joint)]));
        const snapped = snapHard(task, trial, target, here);
        if (!snapped) continue;
        trial = snapped.assembly;
        next = readOf(task, trial, target, false);
        if (hardOpen(next)) continue;
      }
      const progress = hardOpen(reading) || next.cost < reading.cost - 1e-9;
      if (progress) {
        current = trial;
        reading = next;
        kept = true;
        remember(current, reading);
        break;
      }
    }
    if (kept) {
      lambda = Math.max(lambda * 0.3, 1e-8);
      skip = clamped;
      if (frameDone(reading)) break;
    } else {
      lambda = Math.min(lambda * 8, 1e12);
      skip = clamped.size ? clamped : skip;
      if (lambda >= 1e12) break;
    }
  }
  const limited = task.free.find((id) => atLimit(memberOf(best, id)?.joint));
  return { assembly: best, reading: bestReading, sweeps, ...(limited ? { limited } : {}) };
}

/** Leftover of each reach, plant and loop. A goal that was not met carries its name. */
export function frameGoals(assembly: Assembly, poses: ReadonlyMap<string, Affine>, reaches: readonly { member: string; at: Vec3; to: Vec3 }[], plants: readonly Plant[], names: (id: string) => string): FrameGoal[] {
  const goals: FrameGoal[] = [];
  for (const reach of reaches) {
    const pose = poses.get(reach.member);
    const at = pose ? applyPose(pose, reach.at) : [0, 0, 0] as Vec3;
    const leftover = pose ? Math.hypot(reach.to[0] - at[0], reach.to[1] - at[1], reach.to[2] - at[2]) : 1e6;
    const member = names(reach.member);
    goals.push({ member, kind: "reach", leftover, ...(leftover > REACHED_MM ? { name: member } : {}) });
  }
  for (const plant of plants) {
    const pose = poses.get(plant.member);
    const at = pose ? applyPose(pose, plant.at) : [0, 0, 0] as Vec3;
    const leftover = pose ? Math.hypot(plant.world[0] - at[0], plant.world[1] - at[1], plant.world[2] - at[2]) : 1e6;
    const member = names(plant.member);
    goals.push({ member, kind: "plant", leftover, ...(leftover > CLOSE_MM ? { name: member } : {}) });
  }
  for (const closure of assembly.closures ?? []) {
    const leftover = hypot(closureError(closure, poses));
    const member = names(closure.a.member);
    goals.push({ member, kind: "loop", leftover, ...(leftover > CLOSE_MM ? { name: member } : {}) });
  }
  return goals;
}

function solveFrame(
  original: Assembly,
  poseOf: PoseOf,
  object: string,
  at: Vec3,
  target: Vec3,
  plants: readonly Plant[],
  centreOf: (id: string) => Vec3 | undefined,
  names: (id: string) => string,
  frame: FrameOptions,
): PlantedReach | { reason: string } {
  const reaches: FrameReach[] = frame.reaches?.length
    ? frame.reaches.map((reach) => ({ ...reach, at: [...reach.at] as Vec3, to: [...reach.to] as Vec3 }))
    : [{ member: object, at, to: target }];
  if (reaches.some((reach) => !reach.at.every(Number.isFinite) || !reach.to.every(Number.isFinite)) || plants.some((plant) => !plant.at.every(Number.isFinite) || !plant.world.every(Number.isFinite))) return { reason: "Reach needs finite points." };
  if (reaches.some((reach) => !memberOf(original, reach.member)) || plants.some((plant) => !memberOf(original, plant.member))) return { reason: "A plant is in the same assembly as the drag." };
  const root = original.members.find((member) => member.parent === null);
  if (!root || !poseOf(root.object)) return { reason: "The assembly needs a fixed root pose." };
  for (const reach of reaches) if (reach.from && !poseChain([original], reach.member).has(reach.from)) return { reason: "Reach stops at a part of this chain." };
  const locked = frame.locked ?? new Set<string>();
  const free = frameFreeJoints(original, reaches, plants, locked, poseOf);
  if (!free.length) return { reason: "This part has no jointed chain to reach with." };
  const chain = [...poseChain([original], reaches[0]!.member)];
  const anchor = (chain.length ? memberOf(original, chain[chain.length - 1]!)?.parent : undefined) ?? root.object;
  const task: Task = {
    assembly: original, poseOf, dragged: reaches[0]!.member, at: reaches[0]!.at, plants, free, centreOf,
    childIds: childIds(original), local: !original.couplings?.length, reaches, ...(frame.rest ? { rest: frame.rest } : {}),
  };
  const pack = (assembly: Assembly, reading: Reading, sweeps: number, stopped?: string): PlantedReach => ({
    assembly, poses: new Map(reading.poses), anchor, point: reading.point, distance: reading.distance, sweeps,
    reached: reading.distance <= REACHED_MM, frame: true, ...(stopped ? { stopped } : {}),
  });
  const scoreOf = (assembly: Assembly): Reading => readOf({ ...task, reaches }, assembly, reaches[0]!.to, false);
  const full = dampedFrame(task);
  if (frameDone(full.reading)) return pack(full.assembly, full.reading, full.sweeps);
  const startPoses = solveAssembly(original, poseOf).poses;
  const origins = reaches.map((reach) => {
    const pose = startPoses.get(reach.member);
    return pose ? applyPose(pose, reach.at) : [0, 0, 0] as Vec3;
  });
  let lo = 0;
  let hi = 1;
  let bestAssembly = full.reading.plantGap <= FAIL_MM && full.reading.closureGap <= FAIL_MM ? full.assembly : original;
  let bestReading = scoreOf(bestAssembly);
  let sweeps = full.sweeps;
  const span = Math.max(0, ...reaches.map((reach, index) => Math.hypot(reach.to[0] - origins[index]![0], reach.to[1] - origins[index]![1], reach.to[2] - origins[index]![2])));
  for (let i = 0; i < 18 && (hi - lo) * span > 0.02; i += 1) {
    const mid = lo + (hi - lo) / 2;
    const lerped = reaches.map((reach, index) => ({ ...reach, to: lerp(origins[index]!, reach.to, mid) }));
    const trial = dampedFrame({ ...task, assembly: original, reaches: lerped });
    sweeps += trial.sweeps;
    if (trial.reading.distance <= REACHED_MM && trial.reading.plantGap <= FAIL_MM && trial.reading.closureGap <= FAIL_MM) {
      lo = mid;
      const scored = scoreOf(trial.assembly);
      if (scored.distance < bestReading.distance) { bestAssembly = trial.assembly; bestReading = scored; }
    } else hi = mid;
  }
  if (bestReading.closureGap > FAIL_MM) {
    const limited = free.find((id) => atLimit(memberOf(bestAssembly, id)?.joint));
    return { reason: plantSentence(bestAssembly, reaches[0]!.member, names, bestReading, limited) };
  }
  const missed = bestReading.distance > REACHED_MM || bestReading.plantGap > CLOSE_MM || bestReading.closureGap > CLOSE_MM;
  const limited = missed ? free.find((id) => atLimit(memberOf(bestAssembly, id)?.joint)) : undefined;
  return pack(bestAssembly, bestReading, sweeps, missed ? plantSentence(bestAssembly, reaches[0]!.member, names, bestReading, limited) : undefined);
}

/**
 * Reach `target` while every plant stays where it was put down. No plants, and no frame, calls
 * `solvePose` and does not enter this solve. A target the plants and the real closures cannot
 * follow is bisected back toward the pose the call started from; the result is the last pose
 * whose gaps are within 0.01 mm, with the reason on `stopped`. `frame` solves every reach of one
 * animation frame in this same call. The one-drag loop above is not that solve.
 */
export function solvePlanted(
  original: Assembly,
  poseOf: PoseOf,
  object: string,
  at: Vec3,
  target: Vec3,
  plants: readonly Plant[] = [],
  centreOf: (id: string) => Vec3 | undefined = () => undefined,
  names: (id: string) => string = (id) => id,
  frame?: FrameOptions,
): PlantedReach | ReachResult | { reason: string } {
  if (frame) return solveFrame(original, poseOf, object, at, target, plants, centreOf, names, frame);
  if (plants.length === 0) return solvePose(original, poseOf, object, at, target, centreOf, undefined, names);
  if (!at.every(Number.isFinite) || !target.every(Number.isFinite) || plants.some((plant) => !plant.at.every(Number.isFinite) || !plant.world.every(Number.isFinite))) return { reason: "Reach needs finite points." };
  if (plants.some((plant) => !memberOf(original, plant.member)) || !memberOf(original, object)) return { reason: "A plant is in the same assembly as the drag." };
  const root = original.members.find((member) => member.parent === null);
  if (!root || !poseOf(root.object)) return { reason: "The assembly needs a fixed root pose." };
  const free = plantedFreeJoints(original, object, plants);
  if (!free.length) return { reason: "This part has no jointed chain to reach with." };
  const chain = [...poseChain([original], object)];
  const anchor = (chain.length ? memberOf(original, chain[chain.length - 1]!)?.parent : undefined) ?? root.object;
  const task: Task = { assembly: original, poseOf, dragged: object, at, plants, free, centreOf, childIds: childIds(original), local: !original.couplings?.length };
  const starts = new Map(free.map((id) => [id, jointAt(memberOf(original, id)?.joint)]));
  const pack = (solved: SolvedStep, stopped?: string): PlantedReach => ({
    assembly: solved.assembly,
    poses: new Map(solved.reading.poses),
    anchor,
    point: solved.reading.point,
    distance: solved.reading.distance,
    sweeps: solved.sweeps,
    reached: solved.reading.distance <= REACHED_MM,
    ...(stopped ? { stopped } : {}),
  });
  const atPointer = (solved: SolvedStep): SolvedStep => {
    const point = solved.reading.point;
    const distance = Math.hypot(point[0] - target[0], point[1] - target[1], point[2] - target[2]);
    return { ...solved, reading: { ...solved.reading, distance } };
  };
  const full = atPointer(damped(task, target, starts));
  if (full.reading.distance <= REACHED_MM && full.reading.plantGap <= CLOSE_MM && full.reading.closureGap <= CLOSE_MM) return pack(full);
  const origin = readOf(task, original, target, false).point;
  let lo = 0;
  let hi = 1;
  let best = full.reading.plantGap <= FAIL_MM && full.reading.closureGap <= FAIL_MM ? full : atPointer({ assembly: original, reading: readOf(task, original, target, false), sweeps: full.sweeps });
  let causeReading = full.reading;
  let causeLimited = full.limited;
  const span = Math.hypot(target[0] - origin[0], target[1] - origin[1], target[2] - origin[2]);
  for (let i = 0; i < 18 && (hi - lo) * span > 0.02; i += 1) {
    const mid = lo + (hi - lo) / 2;
    const trial = damped({ ...task, assembly: original }, lerp(origin, target, mid), starts);
    const aimed = atPointer(trial);
    if (trial.reading.distance <= REACHED_MM && trial.reading.plantGap <= FAIL_MM && trial.reading.closureGap <= FAIL_MM) {
      lo = mid;
      if (aimed.reading.distance < best.reading.distance) best = aimed;
    } else {
      hi = mid;
      causeReading = trial.reading;
      causeLimited = trial.limited ?? aimed.limited ?? best.limited;
    }
  }
  const limited = causeLimited ?? best.limited ?? free.find((id) => atLimit(memberOf(best.assembly, id)?.joint));
  const sentence = plantSentence(best.assembly, object, names, causeReading.closureGap >= causeReading.plantGap ? causeReading : best.reading, limited);
  return pack(best, sentence);
}
