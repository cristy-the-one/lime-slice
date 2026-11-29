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
import { jointAt, memberPose, solveAssembly, type Assembly, type Closure, type Joint, type PoseOf } from "./assembly.ts";
import { trainTurn } from "./gear-train.ts";
import { applyPose, thenPose, turnDir, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { loopJointIds } from "./pose-loops.ts";
import { poseChain, solvePose, turnBall, turnInAssembly, type ReachResult } from "./pose.ts";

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
}

interface Dof { id: string; kind: "hinge" | "slide" | "ball"; axis?: Vec3 }
interface Reading {
  errors: number[];
  plantGap: number;
  closureGap: number;
  distance: number;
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
}

function readOf(task: Task, assembly: Assembly, target: Vec3, hard: boolean, known?: ReadonlyMap<string, Affine>): Reading {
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
  const distance = Math.hypot(drag[0], drag[1], drag[2]);
  const point = dragPose ? applyPose(dragPose, task.at) : [0, 0, 0] as Vec3;
  if (!hard) for (const value of drag) errors.push(value * DRAG_WEIGHT);
  return { errors, plantGap, closureGap, distance, point, poses, ...(worstPlant ? { worstPlant } : {}), ...(worstClosure ? { worstClosure } : {}) };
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
  for (let iter = 0; iter < 16 && (reading.plantGap > CLOSE_MM || reading.closureGap > CLOSE_MM); iter += 1) {
    const dx = lmStep(dofs, jacobian(task, current, dofs, reading, target, true), reading.errors, lambda, 1);
    if (!dx) { lambda = Math.min(lambda * 10, 1e12); if (lambda >= 1e12) break; continue; }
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
    if (kept) lambda = Math.max(lambda * 0.3, 1e-8);
    else { lambda = Math.min(lambda * 8, 1e12); if (lambda >= 1e12) break; }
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

/**
 * Reach `target` while every plant stays where it was put down. No plants calls `solvePose` and
 * does not enter this solve. A target the plants and the real closures cannot follow is bisected
 * back toward the pose the call started from; the result is the last pose whose gaps are within
 * 0.01 mm, with the reason on `stopped`.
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
): PlantedReach | ReachResult | { reason: string } {
  if (plants.length === 0) return solvePose(original, poseOf, object, at, target, centreOf);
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
