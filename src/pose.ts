/** Joint operations for assembled model-space poses. They never change the print layout. */
import { assemblyOf, attached, jointAt, memberFields, memberPose, readJoint, quaternionRotation, reparentJoint, rotationQuaternion, samePose, slideZero, solveAssembly, type Assembly, type Member, type PoseOf } from "./assembly.ts";
import { matMul, rotAbout, wrapDeg, type Mat3 } from "./mesh-place.ts";
import { applyPose, inversePose, relativePose, thenPose, turnDir, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";

export type PoseResult = Member | { reason: string };
const radians = (degrees: number): number => degrees * (Math.PI / 180);
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v: Vec3): Vec3 | null => {
  const n = Math.hypot(...v);
  return Number.isFinite(n) && n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};
const direction = (m: Mat3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

/** Replace a pose's rotation while leaving the member-local pivot in the same place. */
function aroundPivot(pose: Affine, pivot: Vec3, rotation: Mat3): Affine {
  const fixed = applyPose(pose, pivot);
  const moved = direction(rotation, pivot);
  return { m: rotation, t: [fixed[0] - moved[0], fixed[1] - moved[1], fixed[2] - moved[2]] };
}

/** The member's rest pose in its parent's frame. */
export function restOf(member: Member): Affine {
  const pose = memberPose(member), joint = member.joint;
  if (!joint) return pose;
  if (joint.kind === "slide") return slideZero(pose, joint);
  const rotation = joint.kind === "hinge"
    ? matMul(pose.m, rotAbout(joint.axis, -radians(joint.angle ?? 0)))
    : joint.rest ? quaternionRotation(joint.rest) : pose.m;
  return aroundPivot(pose, joint.pivot, rotation);
}

/**
 * Where a ball's part would point at rest, in the member's own frame as it stands now: the cone is drawn about it
 * (docs/plan-rotation-gizmo.md, section 5). `arm` is the pivot-to-part direction in that frame. Null for a joint that
 * is not a ball, or an arm of no length.
 */
export function ballRestArm(member: Member, arm: Vec3): Vec3 | null {
  const joint = readJoint(member.joint);
  const local = unit(arm);
  if (!joint || joint.kind !== "ball" || !local) return null;
  const now = memberPose(member).m;
  const atRest = direction(restOf(member).m, local);
  // The transpose of a rotation undoes it: the parent-frame rest direction, back in the member's frame.
  return unit([now[0] * atRest[0] + now[3] * atRest[1] + now[6] * atRest[2], now[1] * atRest[0] + now[4] * atRest[1] + now[7] * atRest[2], now[2] * atRest[0] + now[5] * atRest[1] + now[8] * atRest[2]]);
}

/**
 * A member-local direction square to a hinge's axis that turns with the part: towards the part from its pivot, or any
 * square direction when the part sits on the axis. The hinge's stops are drawn from it.
 */
export function hingeArm(axis: Vec3, pivot: Vec3, centre: Vec3): Vec3 | null {
  const a = unit(axis);
  if (!a) return null;
  const v: Vec3 = [centre[0] - pivot[0], centre[1] - pivot[1], centre[2] - pivot[2]];
  const along = dot(v, a);
  const square = unit([v[0] - a[0] * along, v[1] - a[1] * along, v[2] - a[2] * along]);
  return square ?? unit(cross(a, Math.abs(a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
}

/** Angle that removes the member's twist about its hinge axis, relative to its parent. */
export function alignedHinge(member: Member): number | null {
  const joint = readJoint(member.joint);
  if (!joint || joint.kind !== "hinge" || member.parent === null) return null;
  const q = rotationQuaternion(memberPose(member).m);
  const axial = q[0] * joint.axis[0] + q[1] * joint.axis[1] + q[2] * joint.axis[2];
  if (Math.hypot(axial, q[3]) < 1e-10) return null;
  const twist = 2 * Math.atan2(axial, q[3]) * 180 / Math.PI;
  const aligned = wrapDeg((joint.angle ?? 0) - twist);
  return Math.abs(aligned) < 1e-9 ? 0 : aligned;
}

/** Turn by delta degrees about the hinge's own axis, clamping the accumulated angle. */
export function turnHinge(member: Member, delta: number): PoseResult {
  const joint = readJoint(member.joint);
  // A root turns only on a hinge of its own, on the plate (docs/plan-gear-kinds.md); its offset and turn are its model pose.
  if (member.parent === null && joint?.kind !== "hinge") return { reason: "The assembly root is fixed." };
  if (!joint || joint.kind !== "hinge") return { reason: "This member has no valid hinge." };
  if (!Number.isFinite(delta) || !unit(joint.axis)) return { reason: "A hinge needs a finite turn and a nonzero axis." };
  const before = joint.angle ?? 0;
  if (!Number.isFinite(before + delta)) return { reason: "The hinge angle is too large." };
  const angle = Math.max(joint.min ?? -Infinity, Math.min(joint.max ?? Infinity, before + delta));
  const pose = memberPose(member);
  const rotation = matMul(pose.m, rotAbout(joint.axis, radians(angle - before)));
  const { exprs: _exprs, ...plain } = member;
  return { ...plain, ...memberFields(aroundPivot(pose, joint.pivot, rotation)), joint: { ...joint, angle } };
}

/** Move a slide by `delta` mm along its own axis, clamping the travel to its limits. */
export function moveSlide(member: Member, delta: number): PoseResult {
  const joint = readJoint(member.joint);
  if (member.parent === null) return { reason: "The assembly root is fixed." };
  if (!joint || joint.kind !== "slide") return { reason: "This member has no valid slide." };
  if (!Number.isFinite(delta)) return { reason: "A slide needs a finite move." };
  const before = joint.travel ?? 0;
  const travel = Math.max(joint.min ?? -Infinity, Math.min(joint.max ?? Infinity, before + delta));
  const pose = memberPose(member);
  const d = turnDir(pose, joint.axis);
  const { exprs: _exprs, ...plain } = member;
  const step = travel - before;
  return { ...plain, ...memberFields({ m: pose.m, t: [pose.t[0] + d[0] * step, pose.t[1] + d[1] * step, pose.t[2] + d[2] * step] }), joint: { ...joint, travel } };
}

/**
 * Turn `object`'s hinge by `delta` degrees within `assembly`. A hinged root turns on the plate, and the parts hinged on it
 * stay where they are: their offsets are turned back by the root's turn, and a ball's rest with them, so a turning root
 * never carries another pin round. A part seated on it without a joint turns with it.
 */
export function turnInAssembly(assembly: Assembly, object: string, delta: number): Assembly | { reason: string } {
  const member = assembly.members.find((row) => row.object === object);
  if (!member) return { reason: "This part is not in the assembly." };
  // A slide moves `delta` mm (docs/plan-gear-kinds.md, stage 3).
  const turned = member.joint?.kind === "slide" ? moveSlide(member, delta) : turnHinge(member, delta);
  if ("reason" in turned) return turned;
  if (member.parent !== null) return { ...assembly, members: assembly.members.map((row) => (row === member ? turned : row)) };
  const before = memberPose(member), after = memberPose(turned);
  return {
    ...assembly,
    members: assembly.members.map((row) => {
      if (row === member) return turned;
      if (row.parent !== object || !row.joint) return row;
      const { exprs: _exprs, ...plain } = row;
      const joint = reparentJoint(row.joint, before, after);
      return { ...plain, ...memberFields(relativePose(after, thenPose(memberPose(row), before))), ...(joint ? { joint } : {}) };
    }),
  };
}

/**
 * Turn a ball about a member-local axis. `centre` is the part's centre in that same frame: its direction from the
 * pivot defines the cone, while twist about that direction remains free.
 */
export function turnBall(member: Member, axis: Vec3, delta: number, centre: Vec3): PoseResult {
  const joint = readJoint(member.joint);
  if (member.parent === null) return { reason: "The assembly root is fixed." };
  if (!joint || joint.kind !== "ball") return { reason: "This member has no valid ball joint." };
  if (!Number.isFinite(delta) || !unit(axis) || !centre.every(Number.isFinite)) return { reason: "A ball joint needs a finite turn, a nonzero axis and a finite part centre." };
  const pose = memberPose(member);
  const rest = joint.rest ?? rotationQuaternion(pose.m);
  let rotation = matMul(pose.m, rotAbout(axis, radians(delta)));
  if (joint.cone !== undefined) {
    const local = unit([centre[0] - joint.pivot[0], centre[1] - joint.pivot[1], centre[2] - joint.pivot[2]]);
    if (!local) return { reason: "A cone limit needs a part centre away from its pivot." };
    const restDir = unit(direction(quaternionRotation(rest), local))!;
    const desired = unit(direction(rotation, local))!;
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(restDir, desired))));
    const limit = radians(joint.cone);
    if (angle > limit + 1e-12) {
      let axisBack = unit(cross(desired, restDir));
      if (!axisBack) {
        const basis: Vec3 = Math.abs(desired[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
        axisBack = unit(cross(desired, basis))!;
      }
      rotation = matMul(rotAbout(axisBack, angle - limit), rotation);
    }
  }
  const { exprs: _exprs, ...plain } = member;
  return { ...plain, ...memberFields(aroundPivot(pose, joint.pivot, rotation)), joint: { ...joint, rest } };
}

/** The joints a reach would turn, from the selected part toward (but not including) its fixed anchor. */
export function poseChain(assemblies: readonly Assembly[], selected: string | null): Set<string> {
  if (!selected) return new Set();
  const assembly = assemblyOf(assemblies, selected);
  if (!assembly) return new Set();
  const result = new Set<string>();
  const seen = new Set<string>();
  // A seated spring follows its seats: no joint carries it.
  if (assembly.springs?.some((row) => row.spring === selected)) return result;
  let current: string | null = selected;
  while (current && !seen.has(current)) {
    seen.add(current);
    const member = assembly.members.find((row) => row.object === current);
    if (!member || member.parent === null) break;
    if (member.joint) result.add(current);
    // A part fixed on a jointed one rides on it, as a handle on its crank: the chain begins at the joint that carries it.
    else if (result.size) break;
    current = member.parent;
  }
  return result;
}

/** A grip's own pin is this much nearer to the hand than the hinge that carries it, or this near to the hand in mm. */
const GRIP_SHARE = 0.25;
const GRIP_MM = 0.5;

/**
 * The joints a pull on `object` at `at` (in its own frame) moves: `poseChain`, but for a grip. A knob that turns freely on its
 * own pin on a crank goes with the crank when it is pulled: its pin is close under the hand, so turning on it takes the
 * hand next to nowhere, and the hinge that carries the crank is what the hand is after. A joint with stops short of a full
 * turn is an arm's, and one that is geared or in a loop does more than spin in place: neither is taken for a grip's.
 */
export function pullChain(assembly: Assembly, object: string, at: Vec3, poseOf: PoseOf): Set<string> {
  const own = poseChain([assembly], object);
  if (own.size !== 1) return own;
  const [id] = own, member = assembly.members.find((row) => row.object === id);
  if (member?.joint?.kind !== "hinge" || !member.parent) return own;
  if ((member.joint.max ?? Infinity) - (member.joint.min ?? -Infinity) < 360) return own;
  if (assembly.couplings?.some((row) => row.driver === id || row.driven === id) || assembly.closures?.some((row) => row.a.member === id || row.b.member === id)) return own;
  const further = poseChain([assembly], member.parent);
  const [next] = further, carrier = assembly.members.find((row) => row.object === next);
  if (!carrier?.joint) return own;
  const { poses } = solveAssembly(assembly, poseOf), pose = poses.get(object);
  if (!pose) return own;
  const hand = applyPose(pose, at);
  const fromAxis = (row: Member): number => {
    const joint = row.joint, stands = poses.get(row.object);
    if (joint?.kind !== "hinge" || !stands) return Infinity;
    const away = minus(hand, applyPose(stands, joint.pivot)), axis = turnDir(stands, joint.axis);
    return length(cross(away, axis));
  };
  const near = fromAxis(member), far = fromAxis(carrier);
  return near <= GRIP_MM || (Number.isFinite(far) && near <= GRIP_SHARE * far) ? further : own;
}

/** The members from `object` down to the first joint that carries it, that joint left out: they ride as one with it. */
function riders(assembly: Assembly, object: string, first: string | undefined): string[] {
  const out: string[] = [];
  for (let at: string | null = object; at && at !== first && !out.includes(at); at = assembly.members.find((row) => row.object === at)?.parent ?? null) out.push(at);
  return first === undefined ? [] : out;
}

/** Re-parent two existing members of one assembly without moving either or their children. */
export function linked(assembly: Assembly, child: string, parent: string, poseOf: PoseOf): Assembly | { reason: string } {
  if (!assembly.members.some((m) => m.object === child) || !assembly.members.some((m) => m.object === parent)) return { reason: "Both parts must be in the same assembly." };
  if (!poseOf(child) || !poseOf(parent)) return { reason: "Both parts need a model pose before they can be linked." };
  const result = attached([assembly], child, parent, poseOf, assembly.name);
  return Array.isArray(result) ? result[0]! : result;
}


export interface ReachResult {
  assembly: Assembly;
  poses: Map<string, Affine>;
  /** The first fixed member, which never moves. */
  anchor: string;
  /** Final position of the grabbed point and its distance from the target, in model space. */
  point: Vec3;
  distance: number;
  sweeps: number;
  reached: boolean;
}

/** A turned member that is as it was. A whole turn leaves the part in its place, but not what is geared to it. */
const stands = (was: Member, now: Member): boolean => samePose(memberPose(was), memberPose(now)) && Math.abs(jointAt(was.joint) - jointAt(now.joint)) < 1e-6;
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3): number => Math.hypot(...v);

/**
 * Pose's loop solver after a reach that started at `from`, registered when that chunk loads. Absent, a reach is unchanged.
 * `near`: `from` is the pose a drag showed just before, so the way from there is the one to go.
 */
type ReachSettle = (assembly: Assembly, poseOf: PoseOf, driven: ReadonlySet<string>, centreOf: (id: string) => Vec3 | undefined, from: Assembly, names: (id: string) => string, near: boolean) => Assembly | { reason: string };
let reachSettle: ReachSettle | null = null;
export function setReachSettle(fn: ReachSettle | null): void {
  reachSettle = fn;
}

/**
 * A coupled joint's turn during a reach, registered with the gear train. Null means this joint is not coupled, and
 * the reach turns it on its own. The train is not asked to close loops: the reach settles those once, afterwards.
 */
type ReachTrain = (assembly: Assembly, id: string, delta: number) => Assembly | { reason: string } | null;
let reachTrain: ReachTrain | null = null;
export function setReachTrain(fn: ReachTrain | null): void {
  reachTrain = fn;
}

/** The coupled turn, or null when this joint has no train (or the train chunk has not loaded). */
function carryTrain(assembly: Assembly, id: string, delta: number): Assembly | { reason: string } | null {
  return reachTrain ? reachTrain(assembly, id, delta) : null;
}

/**
 * Cyclic coordinate descent from the grabbed member toward its first fixed ancestor; a grip pulls what it sits on (`pullChain`). The point `at` is in the
 * grabbed member's part frame; `target` is in model space. Inputs are never mutated, so a drag can solve from its
 * starting pose for every pointer event. Ball cone limits need each ball member's centre in its own part frame.
 * `stop` is omitted for today's climb. `stop.from` is the anchor and does not turn. `stop.locked` stays as it stands.
 * `names` gives the parts their names in a refusal.
 *
 * `last` is the pose a drag showed just before. A point says where the hand is, not how many turns it took to get there,
 * and a hinge that is geared to another part is not in the same place a turn later: each hinge goes to the turn nearest
 * to where `last` has it, and the loops close from there. Without it a hinge takes the shorter way from `original`.
 */
export function solvePose(
  original: Assembly, poseOf: PoseOf, object: string, at: Vec3, target: Vec3,
  centreOf: (id: string) => Vec3 | undefined = () => undefined,
  stop?: { from?: string; locked?: ReadonlySet<string> },
  names: (id: string) => string = (id) => id,
  last?: Assembly,
): ReachResult | { reason: string } {
  if (!at.every(Number.isFinite) || !target.every(Number.isFinite)) return { reason: "Reach needs finite points." };
  const root = original.members.find((member) => member.parent === null);
  if (!root || !poseOf(root.object)) return { reason: "The assembly needs a fixed root pose." };
  let chain = [...(stop?.from ? poseChain([original], object) : pullChain(original, object, at, poseOf))];
  /** Every member between the grabbed part and the anchor, the grabbed one first: their poses are carried through a turn. */
  const path = [...riders(original, object, chain[0]), ...chain];
  let anchor = chain.length ? original.members.find((member) => member.object === chain[chain.length - 1])?.parent : undefined;
  // Omitted, or a lock that is not on this chain: the same chain and the same anchor as before.
  const cut = stop;
  if (cut && (cut.from || (cut.locked?.size && chain.some((id) => cut.locked!.has(id))))) {
    if (cut.from) {
      const atFrom = chain.indexOf(cut.from);
      if (atFrom < 0) return { reason: "Reach stops at a part of this chain." };
      chain = chain.slice(0, atFrom);
      anchor = cut.from;
    }
    if (cut.locked?.size) chain = chain.filter((id) => !cut.locked!.has(id));
    if (!cut.from) anchor = chain.length ? original.members.find((member) => member.object === chain[chain.length - 1])?.parent : undefined;
  }
  if (!chain.length) return { reason: "This part has no jointed chain to reach with." };
  if (!anchor) return { reason: "The jointed chain needs a fixed anchor." };
  let assembly = original;
  let poses = solveAssembly(assembly, poseOf).poses;
  if (!poses.has(object)) return { reason: "The selected part is not reachable from the assembly root." };
  // Only poses along the grabbed path are read during a sweep. A joint changes
  // its own pose and those below it, including locked links. Recompose them in
  // the same parent-first order as solveAssembly to preserve rounding. Coupled
  // turns still use a full solve because they can move ancestors too.
  const local: Affine[] = [];
  let sweeps = 0;
  for (; sweeps < 32; sweeps++) {
    // The point being there already does not say the turns are: a drag that is back where it began has gone round.
    if ((sweeps > 0 || !last) && length(minus(applyPose(poses.get(object)!, at), target)) <= 0.05) break;
    let changed = false;
    for (const id of chain) {
      const member = assembly.members.find((row) => row.object === id)!;
      const joint = member.joint!;
      const jointPose = poses.get(id);
      if (!jointPose) continue;
      const pivot = applyPose(jointPose, joint.pivot);
      const toEnd = minus(applyPose(poses.get(object)!, at), pivot);
      const toTarget = minus(target, pivot);
      let updated: PoseResult;
      // A slide steps by the error along its axis, in mm, and stops at its limits (docs/plan-pose-loops.md, L1).
      if (joint.kind === "slide") {
        const axis = turnDir(jointPose, joint.axis);
        const error = minus(target, applyPose(poses.get(object)!, at));
        const delta = dot(error, axis);
        if (Math.abs(delta) < 1e-9) continue;
        const carried = carryTrain(assembly, id, delta);
        if (carried) {
          if ("reason" in carried) return carried;
          if (stands(member, carried.members.find((row) => row.object === id)!)) continue;
          changed = true;
          assembly = carried;
          local.length = 0;
          poses = solveAssembly(assembly, poseOf).poses;
          continue;
        }
        updated = moveSlide(member, delta);
      } else if (joint.kind === "hinge") {
        const axis = turnDir(jointPose, joint.axis);
        const a = minus(toEnd, [axis[0] * dot(toEnd, axis), axis[1] * dot(toEnd, axis), axis[2] * dot(toEnd, axis)]);
        const b = minus(toTarget, [axis[0] * dot(toTarget, axis), axis[1] * dot(toTarget, axis), axis[2] * dot(toTarget, axis)]);
        if (length(a) < 1e-9 || length(b) < 1e-9) continue;
        const shorter = Math.atan2(dot(axis, cross(a, b)), dot(a, b)) * 180 / Math.PI;
        const shown = last?.members.find((row) => row.object === id)?.joint;
        const delta = shown?.kind === "hinge" ? shorter + 360 * Math.round(((shown.angle ?? 0) - (joint.angle ?? 0) - shorter) / 360) : shorter;
        const carried = carryTrain(assembly, id, delta);
        if (carried) {
          if ("reason" in carried) return carried;
          if (stands(member, carried.members.find((row) => row.object === id)!)) continue;
          changed = true;
          assembly = carried;
          local.length = 0;
          poses = solveAssembly(assembly, poseOf).poses;
          continue;
        }
        updated = turnHinge(member, delta);
      } else {
        const a = unit(toEnd), b = unit(toTarget);
        if (!a || !b) continue;
        const cosine = Math.max(-1, Math.min(1, dot(a, b)));
        let worldAxis = unit(cross(a, b));
        if (!worldAxis) {
          if (cosine > 0) continue;
          worldAxis = unit(cross(a, Math.abs(a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
        }
        if (!worldAxis) continue;
        const localAxis = turnDir(inversePose(jointPose), worldAxis);
        const centre = joint.cone !== undefined ? centreOf(id) : undefined;
        if (joint.cone !== undefined && !centre) return { reason: `The ball joint on ${names(id)} needs the part centre for its cone limit.` };
        updated = turnBall(member, localAxis, Math.min(90, Math.acos(cosine) * 180 / Math.PI), centre ?? joint.pivot);
      }
      if ("reason" in updated) return updated;
      const index = path.indexOf(id);
      const next = memberPose(updated);
      if (samePose(local[index] ?? memberPose(member), next) && Math.abs(jointAt(updated.joint) - jointAt(joint)) < 1e-6) continue;
      local[index] = next;
      changed = true;
      assembly = { ...assembly, members: assembly.members.map((row) => row.object === id ? updated : row) };
      let parent = poses.get(updated.parent!)!;
      for (let i = index; i >= 0; i--) {
        const link = path[i]!;
        local[i] ??= memberPose(assembly.members.find((row) => row.object === link)!);
        parent = thenPose(local[i]!, parent);
        poses.set(link, parent);
      }
    }
    if (!changed) { sweeps++; break; }
  }
  if (original.closures?.length && reachSettle) {
    const settled = reachSettle(assembly, poseOf, new Set(chain), centreOf, last ?? original, names, !!last);
    if ("reason" in settled) return settled;
    assembly = settled;
  }
  // Bring side branches and descendants of the grabbed part up to date once.
  if (assembly !== original) poses = solveAssembly(assembly, poseOf).poses;
  const point = applyPose(poses.get(object)!, at);
  const distance = length(minus(point, target));
  return { assembly, poses, anchor, point, distance, sweeps, reached: distance <= 0.05 };
}
