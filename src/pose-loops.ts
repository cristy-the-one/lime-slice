/**
 * Closed loops in Pose (docs/plan-pose-loops.md, L2). After the assembly tree is solved, each pin or line is brought
 * to its place by damped least squares on the joints the loop leaves free. This module is loaded with Pose, not with
 * the first chunk: it registers itself on the assembly reader and on reach.
 */
import { jointAt, memberPose, setClosureSettle, solveAssembly, withClosures, type Assembly, type Closure, type Joint, type Member, type PoseOf } from "./assembly.ts";
import { applyPose, thenPose, turnDir, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { setReachSettle, turnBall, turnInAssembly } from "./pose.ts";

const CLOSE_MM = 1e-4;
const FAIL_MM = 0.01;
const MAX_STEP = 12;
const BRANCH = 40;
const STEP_EPS = 1e-2;
const PIECE = 5;

export interface LoopDriver {
  poseOf?: PoseOf;
  names?: (id: string) => string;
  centreOf?: (id: string) => Vec3 | undefined;
  separate?: ReadonlySet<string>;
  followLoops?: boolean;
  /** Joints this move already set: the one the user turns, a keyed joint, a coupling it carries. */
  driven?: ReadonlySet<string>;
}

export interface LoopTurned {
  assembly: Assembly;
  angles: ({ object: string; angle: number } | { object: string; travel: number })[];
  clamped: boolean;
  slipped?: string[];
  stopped?: string;
}

interface Dof { id: string; kind: "hinge" | "slide" | "ball"; axis?: Vec3 }
interface Cause { closure?: Closure; limited?: string; gap: number }

type TurnRunner = (assembly: Assembly, object: string, delta: number, options: LoopDriver) => LoopTurned | { reason: string };
type TrainMover = (assembly: Assembly, id: string, delta: number) => Assembly | { reason: string };
let turnRunner: TurnRunner | null = null;
let trainMover: TrainMover | null = null;

/** A gear train's turn, used to walk a driver in small steps and to move a free loop joint's train. */
export function setLoopTurn(runner: TurnRunner | null, mover: TrainMover | null): void {
  turnRunner = runner;
  trainMover = mover;
}

const hypot = (v: readonly number[]): number => Math.hypot(...v);
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 | null => {
  const n = Math.hypot(...v);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};
const dofKey = (dof: Dof): string => dof.kind === "ball" ? `${dof.id}:${dof.axis?.join(",")}` : dof.id;
const memberOf = (assembly: Assembly, id: string) => assembly.members.find((row) => row.object === id);
const replace = (assembly: Assembly, member: Assembly["members"][number]): Assembly => ({ ...assembly, members: assembly.members.map((row) => row.object === member.object ? member : row) });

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

/** The joints on the two paths from a loop's ends up to the frame, those that carry the whole loop included. */
export function loopPathIds(assembly: Assembly, closure: Closure): string[] {
  return [...new Set([...chainUp(assembly, closure.a.member), ...chainUp(assembly, closure.b.member)])].filter((id) => memberOf(assembly, id)?.joint);
}

/**
 * Joints on the two paths up to the common ancestor: turning one of them moves only one side of the loop. The common
 * ancestor and what carries it (a base the whole machine turns on) take both sides along, so the loop says nothing of
 * them: they are free to turn, to key and to rest.
 */
export function loopJointIds(assembly: Assembly, closure: Closure): string[] {
  const upA = new Set(chainUp(assembly, closure.a.member));
  const upB = new Set(chainUp(assembly, closure.b.member));
  return loopPathIds(assembly, closure).filter((id) => !(upA.has(id) && upB.has(id)));
}

function depth(assembly: Assembly, id: string): number {
  return chainUp(assembly, id).length;
}

function ancestor(assembly: Assembly, id: string, of: string): boolean {
  return chainUp(assembly, of).slice(1).includes(id);
}

/** The joints a coupling carries with `seeds`, so a driven gear is not also a free unknown. */
function blocked(assembly: Assembly, seeds: ReadonlySet<string>): Set<string> {
  const out = new Set(seeds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of assembly.couplings ?? []) {
      if (row.kind === "clutch") continue;
      const ends = [row.driver, row.driven, ...(row.carrier ? [row.carrier.body] : []), ...(row.click ? [row.click.object] : [])];
      if (!ends.some((id) => out.has(id))) continue;
      for (const id of ends) if (!out.has(id)) { out.add(id); grew = true; }
    }
  }
  return out;
}

function coupled(assembly: Assembly, id: string): boolean {
  return (assembly.couplings ?? []).some((row) => row.kind !== "clutch" && (row.driver === id || row.driven === id || row.carrier?.body === id));
}

/**
 * Joints the loop sets once `driven` stays put. The same rank test a key uses, shallowest first: a joint stays when
 * the joints not yet kept can already make its motion, so a parallelogram's free joint is not an unknown. One
 * unknown per gear train, its lead.
 */
export function loopMovedIds(assembly: Assembly, driven: ReadonlySet<string>, poseOf: PoseOf): string[] {
  const insisted = blocked(assembly, driven);
  const movers: string[] = [];
  for (const group of closureGroups(assembly)) {
    const span = groupSpan(assembly, group, poseOf);
    const held = span.joints.filter((id) => insisted.has(id));
    const rest = span.joints.filter((id) => !insisted.has(id)).sort((a, b) => depth(assembly, a) - depth(assembly, b));
    for (const id of rest) {
      if (driverInSpan(span, held, id)) held.push(id);
      else if (!movers.includes(id)) movers.push(id);
    }
  }
  return oneLead(assembly, movers);
}

/** The shallowest joint of each gear train, in `ids`' depth order. A clutch does not tie its two sides. */
function oneLead(assembly: Assembly, ids: readonly string[]): string[] {
  const skip = new Set<string>();
  const out: string[] = [];
  for (const id of [...ids].sort((a, b) => depth(assembly, a) - depth(assembly, b))) {
    if (skip.has(id)) continue;
    out.push(id);
    for (const row of assembly.couplings ?? []) {
      if (row.kind === "clutch") continue;
      const ends = [row.driver, row.driven, ...(row.carrier ? [row.carrier.body] : [])];
      if (ends.includes(id)) for (const other of ends) if (other !== id) skip.add(other);
    }
  }
  return out;
}

/** Loop joints the caller is not driving, one per gear train (its lead moves the rest). */
function freeJoints(assembly: Assembly, driven: ReadonlySet<string>): string[] {
  const held = blocked(assembly, driven);
  const all: string[] = [];
  for (const closure of assembly.closures ?? []) for (const id of loopJointIds(assembly, closure)) if (!all.includes(id)) all.push(id);
  const free = all.filter((id) => !held.has(id) && memberOf(assembly, id)?.joint);
  return oneLead(assembly, free);
}

/**
 * The rank depends on who the members are and how they are parented, on each joint's kind, axis, pivot and limits,
 * and on the closures, the couplings and the driven set. A hinge's angle and a slide's travel are written into the
 * member's offset and turn, so those posed numbers are joint values and are not part of the key: a drag or an
 * animation reuses the rank. Editing a member, a joint, a closure, a coupling or the driven set is a new key, and
 * the previous rank is never read for that solve.
 */
interface LoopRank { moved: readonly string[]; free: readonly string[] }
const RANK_SLOTS = 8;
const rankCache = new Map<string, LoopRank>();
let rankBuilds = 0;

/** How many times the loop rank was built. The same structure and driven set does not add another. */
export function loopRankBuilds(): number {
  return rankBuilds;
}

function jointKey(joint: Joint | undefined): string {
  if (!joint) return "";
  const pivot = joint.pivot.join(",");
  if (joint.kind === "ball") return `b,${pivot},${joint.cone ?? ""}`;
  return `${joint.kind === "hinge" ? "h" : "s"},${pivot},${joint.axis.join(",")},${joint.min ?? ""},${joint.max ?? ""}`;
}

function rankKey(assembly: Assembly, driven: ReadonlySet<string>): string {
  const members = assembly.members.map((member) =>
    `${member.object},${member.parent ?? ""},${member.held ? 1 : 0},${jointKey(member.joint)}`).join(";");
  const closures = (assembly.closures ?? []).map((row) =>
    `${row.id},${row.kind},${row.a.member},${row.a.at.join(",")},${row.b.member},${row.b.at.join(",")},${row.b.along?.join(",") ?? ""}`).join(";");
  const couplings = (assembly.couplings ?? []).map((row) =>
    `${row.driver},${row.driven},${row.kind ?? ""},${row.carrier?.body ?? ""},${row.click?.object ?? ""}`).join(";");
  return `${members}|${closures}|${couplings}|${[...driven].sort().join(",")}`;
}

function loopRank(assembly: Assembly, driven: ReadonlySet<string>, poseOf: PoseOf): LoopRank {
  const key = rankKey(assembly, driven);
  const hit = rankCache.get(key);
  if (hit) return hit;
  rankBuilds += 1;
  const rank: LoopRank = { moved: loopMovedIds(assembly, driven, poseOf), free: freeJoints(assembly, driven) };
  rankCache.set(key, rank);
  if (rankCache.size > RANK_SLOTS) {
    const oldest = rankCache.keys().next().value;
    if (oldest !== undefined) rankCache.delete(oldest);
  }
  return rank;
}

function dofsOf(assembly: Assembly, id: string): Dof[] {
  const joint = memberOf(assembly, id)?.joint;
  if (joint?.kind === "hinge" || joint?.kind === "slide") return [{ id, kind: joint.kind }];
  if (joint?.kind === "ball") return [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => ({ id, kind: "ball" as const, axis: axis as Vec3 }));
  return [];
}

function closureError(closure: Closure, poses: Pick<ReadonlyMap<string, Affine>, "get">): number[] {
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

/** `rows` holds the errors loop by loop, `errors` the same in one list. */
interface Reading { errors: number[]; rows: number[][]; gap: number; poses: ReadonlyMap<string, Affine> }

/** The closure errors and the greatest closure distance from one solve of the assembly. */
function readingOf(assembly: Assembly, poseOf: PoseOf): Reading {
  const poses = solveAssembly(assembly, poseOf).poses;
  const rows = (assembly.closures ?? []).map((closure) => closureError(closure, poses));
  return { errors: rows.flat(), rows, gap: Math.max(0, ...rows.map(hypot)), poses };
}

/** The parts on each part, in the assembly's own order. */
function childrenOf(assembly: Assembly): Map<string, Member[]> {
  const out = new Map<string, Member[]>();
  for (const member of assembly.members) {
    if (member.parent === null) continue;
    const row = out.get(member.parent);
    if (row) row.push(member);
    else out.set(member.parent, [member]);
  }
  return out;
}

/** Closure errors with only `id` and the parts below it placed again; every other pose, and every loop between those, is the base solve's. */
function errorsBelow(assembly: Assembly, base: Reading, id: string, children: ReadonlyMap<string, readonly Member[]>): number[] | null {
  const moved = memberOf(assembly, id);
  const above = moved?.parent ? base.poses.get(moved.parent) : undefined;
  if (!moved || !above) return null;
  const placed = new Map([[id, thenPose(memberPose(moved), above)]]);
  for (const [parent, at] of placed) for (const child of children.get(parent) ?? []) {
    if (!placed.has(child.object)) placed.set(child.object, thenPose(memberPose(child), at));
  }
  const poses = { get: (one: string) => placed.get(one) ?? base.poses.get(one) };
  return (assembly.closures ?? []).flatMap((closure, i) => placed.has(closure.a.member) || placed.has(closure.b.member) ? closureError(closure, poses) : base.rows[i]!);
}

function errorsOf(assembly: Assembly, poseOf: PoseOf): number[] {
  return readingOf(assembly, poseOf).errors;
}

function distances(assembly: Assembly, poseOf: PoseOf): number[] {
  const poses = solveAssembly(assembly, poseOf).poses;
  return (assembly.closures ?? []).map((closure) => hypot(closureError(closure, poses)));
}

/** The greatest closure error, in mm. A pin is the distance between its points; a line is the distance to the line. */
export function closureGapMm(assembly: Assembly, poseOf: PoseOf): number {
  const rows = distances(assembly, poseOf);
  return rows.length ? Math.max(...rows) : 0;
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
    return "reason" in turned ? null : replace(assembly, turned);
  }
  if (coupled(assembly, dof.id) && trainMover) {
    const moved = trainMover(assembly, dof.id, delta);
    return "reason" in moved ? null : moved;
  }
  const turned = turnInAssembly(assembly, dof.id, delta);
  return "reason" in turned ? null : turned;
}

/** Gauss-Jordan with partial pivoting on `M`, an n by n+1 augmented matrix in one flat array. Null when a pivot vanishes. */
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

function jacobian(assembly: Assembly, dofs: Dof[], poseOf: PoseOf, centreOf: (id: string) => Vec3 | undefined, known?: Reading): number[][] {
  const reading = known ?? readingOf(assembly, poseOf);
  const base = reading.errors;
  // With no couplings a hinge or slide nudge moves one member, so only the parts below it need placing again.
  const children = assembly.couplings?.length ? null : childrenOf(assembly);
  return dofs.map((dof) => {
    const nudged = applyDof(assembly, dof, STEP_EPS, centreOf);
    if (!nudged) return base.map(() => 0);
    const next = (children && dof.kind !== "ball" ? errorsBelow(nudged, reading, dof.id, children) : null) ?? errorsOf(nudged, poseOf);
    return next.map((value, i) => (value - (base[i] ?? 0)) / STEP_EPS);
  });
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

export interface LoopSolve { assembly: Assembly; closed: boolean; gap: number; cause: Cause }

/**
 * Move the free joints so every closure is within 1e-4 mm, starting from the pose the assembly already has.
 * A joint that a step clamps to its limit is left out of the next step. A step that would throw a joint onto the
 * other branch of a toggle is refused, so the warm pose keeps its branch.
 *
 * Limits are judged on the pose the solve ends on, not on the steps it takes: a solve that cannot close with the
 * limits holding runs again with the free joints' limits lifted, and its closed pose counts only if every free joint
 * ends inside its own. (A long step near a toggle can throw one iterate past a limit that the closed pose respects.)
 */
export function solveLoops(assembly: Assembly, options: LoopDriver = {}): LoopSolve {
  const first = solveClamped(assembly, options);
  if (first.closed || !assembly.closures?.length) return first;
  const free = loopRank(assembly, options.driven ?? new Set<string>(), options.poseOf ?? (() => undefined)).moved;
  const limits = new Map<string, { min?: number; max?: number }>();
  for (const id of free) {
    const joint = memberOf(assembly, id)?.joint;
    if ((joint?.kind === "hinge" || joint?.kind === "slide") && (joint.min !== undefined || joint.max !== undefined)) limits.set(id, { min: joint.min, max: joint.max });
  }
  if (!limits.size) return first;
  const lifted: Assembly = { ...assembly, members: assembly.members.map((row) => {
    const joint = row.joint;
    if (!limits.has(row.object) || (joint?.kind !== "hinge" && joint?.kind !== "slide")) return row;
    const { min: _min, max: _max, ...rest } = joint;
    return { ...row, joint: rest as typeof joint };
  }) };
  const second = solveClamped(lifted, options);
  if (!second.closed) return first;
  let inside = true;
  const members = second.assembly.members.map((row) => {
    const keep = limits.get(row.object);
    const joint = row.joint;
    if (!keep || (joint?.kind !== "hinge" && joint?.kind !== "slide")) return row;
    const at = jointAt(joint);
    if ((keep.min !== undefined && at < keep.min - 1e-6) || (keep.max !== undefined && at > keep.max + 1e-6)) inside = false;
    return { ...row, joint: { ...joint, ...(keep.min !== undefined ? { min: keep.min } : {}), ...(keep.max !== undefined ? { max: keep.max } : {}) } };
  });
  return inside ? { ...second, assembly: { ...second.assembly, members } } : first;
}

/** The smallest share of a driver step `walkLoops` tries before it says the loop cannot close. */
const WALK_FLOOR = 1 / 1024;
/** How far a reach walks its joints in one share, degrees or mm: well inside what a loop joint may move in one solve. */
const STRIDE = 20;

/**
 * Close the loops after a driver step that the plain solve could not take at once (a frame of a coarse animation, a
 * lever keyed straight to the end). Starts from `from`, a closed pose, and moves each driver by its share of `drivers`
 * (`move` turns one joint and what a coupling carries with it), solving from the last closed pose each time. A share
 * that does not close is halved, down to `WALK_FLOOR`; the joints keep to the branch they were on, as in a drag. The
 * result is the pose at the full step when every share closed, else the failing solve just past the last closed pose.
 * `first` is the share it begins with.
 */
export function walkLoops(from: Assembly, drivers: readonly { id: string; delta: number }[], move: (assembly: Assembly, id: string, delta: number) => Assembly | { reason: string }, options: LoopDriver, first = 0.5): LoopSolve {
  let current = from;
  let done = 0;
  let share = first;
  let last: LoopSolve = { assembly: from, closed: false, gap: Infinity, cause: { gap: Infinity } };
  while (done < 1 - 1e-12) {
    const next = Math.min(1, done + share);
    let trial: Assembly | { reason: string } = current;
    for (const { id, delta } of drivers) {
      if (typeof trial !== "object" || "reason" in trial) break;
      trial = move(trial, id, delta * (next - done));
    }
    const solved = "reason" in trial ? null : solveLoops(trial, options);
    if (solved?.closed) {
      current = solved.assembly;
      done = next;
      last = solved;
      continue;
    }
    if (solved) last = solved;
    share /= 2;
    if (share < WALK_FLOOR) return solved ?? last;
  }
  return last;
}

function solveClamped(assembly: Assembly, options: LoopDriver): LoopSolve {
  const poseOf = options.poseOf ?? (() => undefined);
  const centreOf = options.centreOf ?? (() => undefined);
  const driven = options.driven ?? new Set<string>();
  if (!assembly.closures?.length) return { assembly, closed: true, gap: 0, cause: { gap: 0 } };
  const opened = readingOf(assembly, poseOf);
  if (opened.gap <= CLOSE_MM) return { assembly, closed: true, gap: opened.gap, cause: { gap: opened.gap } };
  // The rank test drops a joint the loop leaves free (the shin). A chain whose extra joints are only a faster way
  // to the same pin (six hinges, one pin) still closes with every free joint, or the damped steps would bisect.
  // The all-joints solve runs only when the ranked solve did not close.
  const rank = loopRank(assembly, driven, poseOf);
  const ranked = rank.moved;
  const all = rank.free;
  const run = (free: readonly string[], cap: number): LoopSolve => {
    let current = assembly;
    let lambda = 1e-3;
    let skip = new Set<string>();
    let reading = opened;
    let gap = opened.gap;
    const starts = new Map(free.map((id) => [id, jointAt(memberOf(current, id)?.joint)]));
    /**
     * The columns read at `current`, each with the rows it has something in: a joint moves its own loop or two, and the
     * rest of its column is zero. A step that is turned down leaves `current` where it is, and they still hold.
     */
    const slopes = new Map<string, { column: number[]; rows: number[] }>();
    for (let iter = 0; iter < cap && gap > CLOSE_MM; iter += 1) {
      let dofs = free.flatMap((id) => dofsOf(current, id)).filter((dof) => !skip.has(dofKey(dof)));
      if (!dofs.length) { skip = new Set(); dofs = free.flatMap((id) => dofsOf(current, id)); }
      if (!dofs.length) break;
      const base = reading.errors;
      const unread = dofs.filter((dof) => !slopes.has(dofKey(dof)));
      jacobian(current, unread, poseOf, centreOf, reading).forEach((column, j) => slopes.set(dofKey(unread[j]!), { column, rows: column.flatMap((value, i) => value === 0 ? [] : [i]) }));
      const cols = dofs.map((dof) => slopes.get(dofKey(dof))!);
      const n = dofs.length;
      const w = n + 1;
      const aug = new Float64Array(n * w);
      for (let j = 0; j < n; j += 1) {
        const { column: cj, rows } = cols[j]!;
        for (let k = j; k < n; k += 1) {
          const ck = cols[k]!.column;
          let sum = j === k ? lambda : 0;
          for (const i of rows) sum += cj[i]! * ck[i]!;
          aug[j * w + k] = sum;
          aug[k * w + j] = sum;
        }
        let sum = 0;
        for (const i of rows) sum += cj[i]! * base[i]!;
        aug[j * w + n] = -sum;
      }
      const dx = solveLinear(aug, n);
      if (!dx) { lambda = Math.min(lambda * 10, 1e12); continue; }
      const clamped = new Set<string>();
      let trial = current;
      let moved = false;
      for (let j = 0; j < n; j += 1) {
        let step = dx[j] ?? 0;
        if (!Number.isFinite(step)) continue;
        const allowed = Math.min(MAX_STEP, Math.max(0, room(trial, dofs[j]!, step)));
        if (Math.abs(step) > allowed + 1e-9) {
          step = Math.sign(step) * allowed;
          if (allowed < MAX_STEP - 1e-6) clamped.add(dofKey(dofs[j]!));
        }
        if (Math.abs(step) < 1e-12) continue;
        const next = applyDof(trial, dofs[j]!, step, centreOf);
        if (!next) { clamped.add(dofKey(dofs[j]!)); continue; }
        trial = next;
        moved = true;
      }
      const next = moved ? readingOf(trial, poseOf) : reading;
      const nextGap = moved ? next.gap : Infinity;
      if (moved && nextGap < gap - 1e-15 && !drifted(trial, starts)) {
        current = trial;
        reading = next;
        slopes.clear();
        gap = nextGap;
        lambda = Math.max(lambda * 0.3, 1e-8);
        skip = clamped;
      } else {
        lambda = Math.min(lambda * 8, 1e12);
        skip = clamped.size ? clamped : skip;
        if (lambda >= 1e12) break;
      }
    }
    const worst = worstClosure(current, poseOf);
    const limited = free.find((id) => id && atLimit(memberOf(current, id)?.joint));
    return { assembly: current, closed: gap <= CLOSE_MM, gap, cause: { closure: worst, ...(limited ? { limited } : {}), gap } };
  };
  const first = run(ranked, ranked.length === all.length ? 48 : 8);
  if (first.closed || ranked.length === all.length) return first;
  return run(all, 48);
}

function worstClosure(assembly: Assembly, poseOf: PoseOf): Closure | undefined {
  const poses = solveAssembly(assembly, poseOf).poses;
  let worst: Closure | undefined, gap = -1;
  for (const closure of assembly.closures ?? []) {
    const distance = hypot(closureError(closure, poses));
    if (distance > gap) { gap = distance; worst = closure; }
  }
  return worst;
}

function shown(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}

/** The sentence a move that cannot close carries, naming the loop and the joint or the dead point. */
export function loopSentence(assembly: Assembly, driver: string, names: (id: string) => string, cause: Cause, failed?: Assembly): string {
  const closure = cause.closure ?? assembly.closures?.[0];
  const a = names(closure?.a.member ?? "");
  const b = names(closure?.b.member ?? "");
  const joint = memberOf(assembly, driver)?.joint;
  const value = jointAt(joint);
  const unitText = joint?.kind === "slide" ? " mm" : "°";
  const who = cause.limited ?? (failed ? freeJoints(failed, new Set([driver])).find((id) => atLimit(memberOf(failed, id)?.joint)) : undefined);
  const why = who ? `${names(who)} is at its limit.` : "the links are at their dead point.";
  return `The loop between ${a} and ${b} cannot close past ${shown(value)}${unitText}: ${why}`;
}

function anglesBetween(before: Assembly, after: Assembly, first: string): LoopTurned["angles"] {
  const angles: LoopTurned["angles"] = [];
  const order = [first, ...after.members.map((row) => row.object).filter((id) => id !== first)];
  for (const id of order) {
    const was = memberOf(before, id)?.joint, now = memberOf(after, id)?.joint;
    if (!now || (now.kind !== "hinge" && now.kind !== "slide")) continue;
    if (id !== first && jointAt(now) === jointAt(was)) continue;
    angles.push(now.kind === "slide" ? { object: id, travel: jointAt(now) } : { object: id, angle: jointAt(now) });
  }
  return angles;
}

/**
 * The turn `trainTurn` already took, then the loops. A loop that cannot close to 0.01 mm clamps the driver back to
 * the last value that did, by bisection, and says why.
 */
export function followTurn(base: Assembly, turned: LoopTurned, object: string, delta: number, options: LoopDriver): LoopTurned {
  const names = options.names ?? ((id: string) => id);
  const poseOf = options.poseOf ?? (() => undefined);
  const driven = blocked(base, new Set([object, ...turned.angles.map((row) => row.object)]));
  const opts: LoopDriver = { ...options, poseOf, names, driven };
  const run = (from: Assembly, step: number): LoopSolve | { reason: string } => {
    if (!turnRunner) return solveLoops(from, opts);
    const trial = turnRunner(from, object, step, options);
    if ("reason" in trial) return trial;
    return solveLoops(trial.assembly, opts);
  };
  const accept = (solved: LoopSolve): boolean => solved.closed || solved.gap <= CLOSE_MM;
  if (Math.abs(delta) <= 1e-12) {
    const solved = solveLoops(base, opts);
    return accept(solved) ? { ...turned, assembly: solved.assembly } : { ...turned, stopped: loopSentence(base, object, names, solved.cause, solved.assembly), clamped: true };
  }
  let asm = base;
  let walked = 0;
  let cause: Cause = { gap: Infinity };
  let failed: Assembly | undefined;
  const sign = Math.sign(delta);
  let refused: string | undefined;
  while (Math.abs(delta - walked) > 1e-9) {
    const remain = delta - walked;
    const piece = Math.abs(remain) > PIECE ? PIECE * sign : remain;
    const one = run(asm, piece);
    if ("reason" in one) { refused = one.reason; break; }
    if (accept(one)) { asm = one.assembly; walked += piece; continue; }
    let lo = 0, hi = piece;
    let best = asm;
    cause = one.cause;
    failed = one.assembly;
    for (let i = 0; i < 28 && Math.abs(hi - lo) > 1e-4; i += 1) {
      const mid = lo + (hi - lo) / 2;
      const trial = run(asm, mid);
      if ("reason" in trial || !accept(trial)) {
        hi = mid;
        if (!("reason" in trial)) { cause = trial.cause; failed = trial.assembly; }
      } else { lo = mid; best = trial.assembly; }
    }
    asm = best;
    walked += lo;
    break;
  }
  const finished = !refused && Math.abs((delta - walked)) <= 1e-3 && closureGapMm(asm, poseOf) <= FAIL_MM;
  if (finished && closureGapMm(asm, poseOf) <= CLOSE_MM) {
    return { assembly: asm, angles: anglesBetween(base, asm, object), clamped: turned.clamped && Math.abs(walked - delta) <= 1e-3, ...(turned.slipped ? { slipped: turned.slipped } : {}), ...(turned.stopped ? { stopped: turned.stopped } : {}) };
  }
  const sentence = refused ?? loopSentence(asm, object, names, cause.gap < Infinity ? cause : { gap: closureGapMm(failed ?? asm, poseOf), closure: worstClosure(failed ?? asm, poseOf), limited: cause.limited }, failed);
  return { assembly: asm, angles: anglesBetween(base, asm, object), clamped: true, ...(turned.slipped && Math.abs(walked) > 1e-6 ? { slipped: turned.slipped } : {}), stopped: sentence };
}

function freshId(assembly: Assembly): string {
  const used = new Set((assembly.closures ?? []).map((row) => row.id));
  let n = (assembly.closures?.length ?? 0) + 1;
  while (used.has(`loop_${n}`)) n += 1;
  return `loop_${n}`;
}

export interface LoopEnds { member: string; at: Vec3; to: string; toAt: Vec3; along?: Vec3 }

/** Add a pin, or a line when `along` is set. A part and its own parent are a joint, and are refused. */
export function closeLoop(assembly: Assembly, ends: LoopEnds, names: (id: string) => string = (id) => id, poseOf: PoseOf = () => undefined): { assembly: Assembly; closure: Closure } | { reason: string } {
  if (!memberOf(assembly, ends.member) || !memberOf(assembly, ends.to)) return { reason: "Both parts of a loop are in one assembly." };
  if (ends.member === ends.to) return { reason: "A loop joins two parts." };
  if (![...ends.at, ...ends.toAt, ...(ends.along ?? [])].every((n) => Number.isFinite(n))) return { reason: "A loop needs finite points." };
  if (ancestor(assembly, ends.member, ends.to)) return { reason: `${names(ends.member)} is already ${names(ends.to)}'s parent: that is a joint, not a loop` };
  if (ancestor(assembly, ends.to, ends.member)) return { reason: `${names(ends.to)} is already ${names(ends.member)}'s parent: that is a joint, not a loop` };
  if (ends.along && Math.hypot(...ends.along) < 1e-12) return { reason: "A line needs a direction." };
  const closure: Closure = {
    id: freshId(assembly),
    kind: ends.along ? "line" : "pin",
    a: { member: ends.member, at: [...ends.at] },
    b: { member: ends.to, at: [...ends.toAt], ...(ends.along ? { along: [...ends.along] } : {}) },
  };
  const next = withClosures(assembly, [...(assembly.closures ?? []), closure]);
  const solved = solveLoops(next, { poseOf, driven: new Set(), names });
  if (solved.gap > FAIL_MM) return { reason: loopSentence(assembly, ends.member, names, solved.cause, solved.assembly) };
  return { assembly: solved.assembly, closure: solved.assembly.closures?.find((row) => row.id === closure.id) ?? closure };
}

/** Drop the loop with this id, or the loop that names this member. */
export function removeLoop(assembly: Assembly, which: string, other?: string): { assembly: Assembly } | { reason: string } {
  const rows = assembly.closures ?? [];
  const hit = rows.find((row) => row.id === which || (other !== undefined && ((row.a.member === which && row.b.member === other) || (row.b.member === which && row.a.member === other))) || (other === undefined && (row.a.member === which || row.b.member === which)));
  if (!hit) return { reason: "There is no loop there." };
  return { assembly: withClosures(assembly, rows.filter((row) => row !== hit)) };
}

/** Columns of ∂Φ/∂q for every loop joint, the forward differences the rank test and the damped solve use. A hinge column is per degree, a slide column per mm. */
export function loopNumericJacobian(assembly: Assembly, poseOf: PoseOf = () => undefined): { ids: string[]; columns: number[][] } {
  const ids: string[] = [];
  for (const closure of assembly.closures ?? []) for (const id of loopJointIds(assembly, closure)) if (!ids.includes(id)) ids.push(id);
  const dofs = ids.flatMap((id) => dofsOf(assembly, id));
  return { ids: dofs.map((dof) => dof.id), columns: jacobian(assembly, dofs, poseOf, () => undefined) };
}

/** Relative residual below which a driven column counts as lying in the free columns' span. */
export const DRIVE_SPAN = 1e-6;

/** Closures that share a loop joint. Both pins of the can press are one group: they share the ram. */
function closureGroups(assembly: Assembly): Closure[][] {
  const rows = assembly.closures ?? [];
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => {
    let at = i;
    while (parent[at] !== at) at = parent[at]!;
    parent[i] = at;
    return at;
  };
  const joints = rows.map((row) => loopJointIds(assembly, row));
  for (let i = 0; i < rows.length; i += 1) for (let k = i + 1; k < rows.length; k += 1) {
    if (joints[i]!.some((id) => joints[k]!.includes(id))) parent[find(i)] = find(k);
  }
  const buckets = new Map<number, Closure[]>();
  rows.forEach((row, i) => {
    const key = find(i);
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  });
  return [...buckets.values()];
}

interface GroupSpan { joints: string[]; dofs: Dof[]; columns: number[][] }

/** J over this group's closures. The same forward-difference columns the damped solve builds, on these rows only. */
function groupSpan(assembly: Assembly, group: Closure[], poseOf: PoseOf): GroupSpan {
  const joints: string[] = [];
  for (const closure of group) for (const id of loopJointIds(assembly, closure)) if (!joints.includes(id)) joints.push(id);
  const dofs = joints.flatMap((id) => dofsOf(assembly, id));
  const columns = jacobian({ ...assembly, closures: group }, dofs, poseOf, () => undefined);
  // A loop is closed to `CLOSE_MM`, not to nothing: a joint that carries one of these loops whole swings that remainder
  // round, and the rank test would read it as a motion no other joint can make. Such a joint leaves the loop alone.
  const own = group.map((closure) => new Set(loopJointIds(assembly, closure)));
  dofs.forEach((dof, j) => {
    const moves = carriedWith(assembly, dof.id);
    let row = 0;
    group.forEach((closure, i) => {
      const rows = closure.kind === "line" && closure.b.along ? 2 : 3;
      if (![...moves].some((id) => own[i]!.has(id))) columns[j]!.fill(0, row, row + rows);
      row += rows;
    });
  });
  return { joints, dofs, columns };
}

/** `id` and every joint a coupling can carry with it, a clutch's other side included. */
function carriedWith(assembly: Assembly, id: string): ReadonlySet<string> {
  const out = new Set([id]);
  for (const at of out) for (const row of assembly.couplings ?? []) {
    const ends = [row.driver, row.driven, ...(row.carrier ? [row.carrier.body] : []), ...(row.click ? [row.click.object] : [])];
    if (ends.includes(at)) for (const end of ends) out.add(end);
  }
  return out;
}

function normOf(column: number[]): number {
  let sum = 0;
  for (const value of column) sum += value * value;
  return Math.sqrt(sum);
}

/** ||J x + column|| / |column|. Zero when the column is already in the column space, or is itself zero. */
export function relativeResidual(free: number[][], column: number[]): number {
  const scale = normOf(column);
  if (!(scale > 1e-15)) return 0;
  const resid = column.slice();
  if (free.length) {
    const basis: number[][] = [];
    let biggest = scale;
    for (const col of free) biggest = Math.max(biggest, normOf(col));
    const drop = biggest * 1e-8;
    for (const source of free) {
      const v = source.slice();
      for (const q of basis) {
        let dot = 0;
        for (let i = 0; i < v.length; i += 1) dot += v[i]! * q[i]!;
        for (let i = 0; i < v.length; i += 1) v[i]! -= dot * q[i]!;
      }
      const vn = normOf(v);
      if (vn < drop) continue;
      for (let i = 0; i < v.length; i += 1) v[i]! /= vn;
      basis.push(v);
    }
    for (const q of basis) {
      let dot = 0;
      for (let i = 0; i < resid.length; i += 1) dot += resid[i]! * q[i]!;
      for (let i = 0; i < resid.length; i += 1) resid[i]! -= dot * q[i]!;
    }
  }
  return normOf(resid) / scale;
}

function columnsOf(span: GroupSpan, ids: ReadonlySet<string>): number[][] {
  const out: number[][] = [];
  span.dofs.forEach((dof, i) => { if (ids.has(dof.id)) out.push(span.columns[i]!); });
  return out;
}

/**
 * The driven joint can move when each of its columns lies in the span of the joints that are still free.
 * Joints already accepted as drivers are not free: the lever is tested against the links and the ram,
 * and a link tested afterwards is not.
 */
function driverInSpan(span: GroupSpan, held: readonly string[], id: string): boolean {
  const blocked = new Set<string>(held);
  blocked.add(id);
  const free = columnsOf(span, new Set(span.joints.filter((joint) => !blocked.has(joint))));
  const driver = columnsOf(span, new Set([id]));
  if (!driver.length) return false;
  return driver.every((column) => relativeResidual(free, column) <= DRIVE_SPAN);
}

function otherEnd(group: Closure[], id: string): string {
  const closure = group.find((row) => row.a.member === id || row.b.member === id) ?? group[0];
  if (!closure) return id;
  return id === closure.a.member ? closure.b.member : closure.a.member;
}

/**
 * Keying a joint the loop already sets. Closures that share a joint are one group, so two pins on one ram
 * are tested together. The shallowest keyed joint that can still move is the driver; the rest follow.
 * Failing here means the pose is locked. A toggle's dead point can fail the same test while a move is
 * in progress: that stays the solve's "cannot close past" clamp, and is not decided here.
 */
export function loopKeyRefusals(assembly: Assembly, keyed: ReadonlySet<string>, names: (id: string) => string, poseOf: PoseOf = () => undefined): string[] {
  const issues: string[] = [];
  for (const group of closureGroups(assembly)) {
    const span = groupSpan(assembly, group, poseOf);
    const keyedHere = span.joints.filter((id) => keyed.has(id)).sort((a, b) => depth(assembly, a) - depth(assembly, b));
    const held: string[] = [];
    for (const id of keyedHere) {
      if (driverInSpan(span, held, id)) { held.push(id); continue; }
      const driver = held[0] ?? span.joints.find((other) => other !== id) ?? id;
      issues.push(`${names(id)} follows the loop through ${names(otherEnd(group, id))}: key ${names(driver)}.`);
    }
  }
  return issues;
}

/** Joints a rest key should leave alone: the loop sets them from the joints it keeps. */
export function loopFollowerIds(assembly: Assembly, poseOf: PoseOf = () => undefined): Set<string> {
  const out = new Set<string>();
  for (const group of closureGroups(assembly)) {
    const span = groupSpan(assembly, group, poseOf);
    const held: string[] = [];
    for (const id of [...span.joints].sort((a, b) => depth(assembly, a) - depth(assembly, b))) {
      if (driverInSpan(span, held, id)) held.push(id);
      else out.add(id);
    }
  }
  return out;
}

function settleOnRead(assembly: Assembly, poseOf: PoseOf): Assembly {
  if (closureGapMm(assembly, poseOf) <= CLOSE_MM) return assembly;
  const solved = solveLoops(assembly, { poseOf, driven: new Set() });
  return solved.closed ? solved.assembly : assembly;
}

/**
 * The joints `held` taken from where they stand in `from` to where a reach left them in `to`, a stride at a time, with
 * the loops closed at each. Null when there is nothing to walk: none of them moved, or a ball did.
 */
function walkReach(from: Assembly, to: Assembly, held: ReadonlySet<string>, options: LoopDriver): LoopSolve | null {
  const drivers: { id: string; delta: number }[] = [];
  for (const id of oneLead(to, [...held])) {
    const was = memberOf(from, id)?.joint, now = memberOf(to, id)?.joint;
    if (now?.kind === "ball" || was?.kind !== now?.kind) return null;
    const delta = jointAt(now) - jointAt(was);
    if (Math.abs(delta) > 1e-9) drivers.push({ id, delta });
  }
  if (!drivers.length) return null;
  const move = (at: Assembly, id: string, delta: number) => (coupled(at, id) && trainMover ? trainMover(at, id, delta) : turnInAssembly(at, id, delta));
  return walkLoops(from, drivers, move, { ...options, driven: held }, Math.min(0.5, STRIDE / Math.max(...drivers.map((row) => Math.abs(row.delta)))));
}

setClosureSettle(settleOnRead);
setReachSettle((assembly, poseOf, driven, centreOf, from, names, near) => {
  const chain = new Set(driven);
  // A drag goes on from the pose on screen: a short step, and the links stay folded the way they are seen.
  if (near) {
    const stepped = walkReach(from, assembly, chain, { poseOf, centreOf });
    if (stepped?.closed) return stepped.assembly;
  }
  const why = (solved: LoopSolve, who: ReadonlySet<string>) => ({ reason: loopSentence(solved.assembly, [...who][0] ?? assembly.closures?.[0]?.a.member ?? "", names, solved.cause, solved.assembly) });
  const first = solveLoops(assembly, { poseOf, driven: chain, centreOf });
  if (first.closed || first.gap <= FAIL_MM) return first.assembly;
  // The chain held a joint the loop sets (the foot, still at 0) and the links could not close. Release those joints
  // one at a time, the grabbed part first, and keep a chain joint when releasing it is not what lets the links close.
  const blocked = [...chain].filter((id) => {
    const rest = new Set([...chain].filter((other) => other !== id));
    return loopRank(assembly, rest, poseOf).moved.includes(id);
  });
  let failed = first;
  let who: ReadonlySet<string> = chain;
  const without = (id: string) => new Set([...chain].filter((other) => other !== id));
  for (const id of blocked) {
    const insisted = without(id);
    const solved = solveLoops(assembly, { poseOf, driven: insisted, centreOf });
    if (solved.closed || solved.gap <= FAIL_MM) return solved.assembly;
    failed = solved;
    who = insisted;
  }
  // One solve does not find a pose far from where it starts. A drag is solved from where it began and a reach is one
  // call however long, so the way there is walked, as a turn is, before the links are said to be at their dead point.
  for (const held of [chain, ...blocked.map(without)]) {
    const walked = walkReach(from, assembly, held, { poseOf, centreOf });
    if (!walked) continue;
    if (walked.closed) return walked.assembly;
    if (held === chain) { failed = walked; who = chain; }
  }
  return why(failed, who);
});
