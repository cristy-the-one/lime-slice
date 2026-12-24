import { memberPose, movedTo, readJoint, rotationQuaternion, solveAssembly, withoutMember, type Assembly, type Member } from "./assembly.ts";
import { eulerOrient } from "./mesh-place.ts";
import { applyPose, IDENTITY_POSE, thenPose, turnDir, type Affine } from "./model-space.ts";
import { alignedHinge, ballRestArm, hingeArm, linked, poseChain, restOf, solvePose, turnBall, turnHinge } from "./pose.ts";

let failed = 0;
function check(label: string, ok: boolean): void { if (!ok) { failed++; console.error(`FAIL ${label}`); } }
function near(a: readonly number[], b: readonly number[], tol = 1e-8): boolean { return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= tol); }
function member(value: ReturnType<typeof turnHinge>): Member { if ("reason" in value) throw new Error(value.reason); return value; }
const root: Member = { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
const knee: Member = { object: "knee", parent: "body", offset: [5, 2, 0], turn: [180, 0, 0], joint: { kind: "hinge", pivot: [1, 0, 0], axis: [0, 0, 1], angle: 0, min: -20, max: 40 } };
const foot: Member = { object: "foot", parent: "knee", offset: [3, 0, 0], turn: [0, 0, 0] };
const assembly: Assembly = { id: "a", name: "leg", members: [root, knee, foot] };
const bodyPose: Affine = { m: eulerOrient(10, 20, 30), t: [10, 20, 30] };
const original = solveAssembly(assembly, (id) => id === "body" ? bodyPose : undefined).poses;
const pivot = applyPose(original.get("knee")!, [1, 0, 0]);
const axis = turnDir(original.get("knee")!, [0, 0, 1]);
const turned = member(turnHinge(knee, 90));
check("hinge clamps angle on a flipped member", turned.joint?.kind === "hinge" && turned.joint.angle === 40);
const changed: Assembly = { ...assembly, members: [root, turned, foot] };
const poses = solveAssembly(changed, (id) => id === "body" ? bodyPose : undefined).poses;
check("hinge pivot stays fixed", near(applyPose(poses.get("knee")!, [1, 0, 0]), pivot));
check("hinge axis stays fixed", near(turnDir(poses.get("knee")!, [0, 0, 1]), axis));
check("children follow the turned hinge", !near(poses.get("foot")!.t, original.get("foot")!.t));
check("hinge rest recovers its original pose", near(restOf(turned).m, memberPose(knee).m) && near(restOf(turned).t, memberPose(knee).t));
const negative = member(turnHinge(turned, -100));
check("hinge clamps the other limit", negative.joint?.kind === "hinge" && negative.joint.angle === -20);
const back = member(turnHinge(turned, -40));
check("hinge returns to rest", near(memberPose(back).m, memberPose(knee).m) && near(memberPose(back).t, memberPose(knee).t));
check("turn clears stale driving expressions", !member(turnHinge({ ...knee, exprs: { turn: ["x", null, null] } }, 10)).exprs);

const bentHinge: Member = { ...knee, turn: [0, 0, 15] };
check("aligned removes the hinge's rest twist", Math.abs(alignedHinge(bentHinge)! + 15) < 1e-8);
check("aligned is invariant as the hinge turns", Math.abs(alignedHinge(member(turnHinge(bentHinge, 20)))! + 15) < 1e-8);
check("an upside-down perpendicular joint has no unique alignment", alignedHinge({ ...bentHinge, turn: [180, 0, 0] }) === null);
check("the fixed root has no hinge alignment", alignedHinge(root) === null);
const ball: Member = { object: "ball", parent: "body", offset: [2, 3, 4], turn: [10, 20, 30], joint: { kind: "ball", pivot: [0, 0, 0], cone: 30 } };
const ballTurn = member(turnBall(ball, [0, 1, 0], 90, [1, 0, 0]));
const restDirection = turnDir(restOf(ballTurn), [1, 0, 0]);
const nowDirection = turnDir(memberPose(ballTurn), [1, 0, 0]);
check("ball clamps its direction to its cone", Math.abs(Math.acos(restDirection.reduce((sum, x, i) => sum + x * nowDirection[i]!, 0)) * 180 / Math.PI - 30) < 1e-6);
check("ball pivot stays in place", near(applyPose(memberPose(ballTurn), [0, 0, 0]), [2, 3, 4]));
const zeroCone = { ...ball, joint: { kind: "ball", pivot: [0, 0, 0], cone: 0 } } as Member;
const twisted = member(turnBall(zeroCone, [1, 0, 0], 45, [1, 0, 0]));
check("cone still permits twist about the rest direction", near(turnDir(memberPose(twisted), [1, 0, 0]), turnDir(memberPose(zeroCone), [1, 0, 0])) && !near(memberPose(twisted).m, memberPose(zeroCone).m));
check("cone refuses an undefined centre direction", "reason" in turnBall(ball, [0, 1, 0], 10, [0, 0, 0]));
check("zero turn axis is refused", "reason" in turnBall(ball, [0, 0, 0], 10, [1, 0, 0]));

const flat: Assembly = { ...assembly, members: [root, knee, { ...foot, parent: "body", offset: [9, 4, 1] }] };
const flatPoses = solveAssembly(flat, (id) => id === "body" ? bodyPose : undefined).poses;
const reparented = linked(flat, "foot", "knee", (id) => flatPoses.get(id));
check("link accepts two assembly members", !("reason" in reparented));
if (!("reason" in reparented)) {
  const after = solveAssembly(reparented, (id) => flatPoses.get(id)).poses;
  check("link keeps the child's world pose", near(after.get("foot")!.m, flatPoses.get("foot")!.m) && near(after.get("foot")!.t, flatPoses.get("foot")!.t));
  check("link refuses a loop", "reason" in linked(reparented, "knee", "foot", (id) => after.get(id)));
}
const carrier: Member = { object: "carrier", parent: "body", offset: [-3, 5, 1], turn: [0, 20, 0] };
const withCarrier: Assembly = { ...assembly, members: [...assembly.members, carrier] };
const carrierPoses = solveAssembly(withCarrier, (id) => id === "body" ? bodyPose : undefined).poses;
const movedBranch = linked(withCarrier, "knee", "carrier", (id) => carrierPoses.get(id));
if ("reason" in movedBranch) throw new Error(movedBranch.reason);
const movedBranchPoses = solveAssembly(movedBranch, (id) => carrierPoses.get(id)).poses;
check("link keeps a moved member and its descendants in place", near(movedBranchPoses.get("knee")!.t, carrierPoses.get("knee")!.t) && near(movedBranchPoses.get("foot")!.t, carrierPoses.get("foot")!.t));
const ballChild: Member = { ...ballTurn, object: "ball", parent: "body" };
const ballAssembly: Assembly = { ...assembly, members: [root, knee, ballChild] };
const ballPoses = solveAssembly(ballAssembly, (id) => id === "body" ? bodyPose : undefined).poses;
const oldRest = thenPose(restOf(ballChild), ballPoses.get("body")!);
const linkedBall = linked(ballAssembly, "ball", "knee", (id) => ballPoses.get(id));
if ("reason" in linkedBall) throw new Error(linkedBall.reason);
const newBall = linkedBall.members.find((m) => m.object === "ball")!;
const newRest = thenPose(restOf(newBall), ballPoses.get("knee")!);
check("reparenting preserves a ball joint's world rest orientation", near(oldRest.m, newRest.m) && near(oldRest.t, newRest.t));
const removedKnee = withoutMember(linkedBall, "knee", (id) => ballPoses.get(id))!;
const restoredBall = removedKnee.members.find((m) => m.object === "ball")!;
const restoredRest = thenPose(restOf(restoredBall), ballPoses.get("body")!);
check("removing a parent preserves the child's joint and world rest", restoredBall.joint?.kind === "ball" && near(oldRest.m, restoredRest.m) && near(oldRest.t, restoredRest.t));
const handMoved = movedTo(ballAssembly, "ball", ballPoses.get("ball")!, (id) => ballPoses.get(id));
check("ordinary member movement retains its joint", handMoved.assembly.members.find((m) => m.object === "ball")?.joint?.kind === "ball");
const offCentre: Member = { ...ball, joint: { kind: "ball", pivot: [1, 2, 3], cone: 50 } };
const offTurn = member(turnBall(offCentre, [0, 0, 1], 150, [2, 2, 3]));
check("a ball turns about an off-origin pivot", near(applyPose(memberPose(offTurn), [1, 2, 3]), applyPose(memberPose(offCentre), [1, 2, 3])));
const opposite = member(turnBall({ ...ball, turn: [0, 0, 0] }, [0, 0, 1], 180, [1, 0, 0]));
check("an antipodal ball turn clamps without losing its axis", Math.abs(Math.acos(Math.max(-1, Math.min(1, turnDir(memberPose(opposite), [1, 0, 0])[0]))) * 180 / Math.PI - 30) < 1e-6);
const jointedFoot: Member = { ...foot, joint: { kind: "ball", pivot: [0, 0, 0] } };
const tintAssembly: Assembly = { ...assembly, members: [root, knee, jointedFoot] };
check("chain tint stops before the fixed anchor", JSON.stringify([...poseChain([tintAssembly], "foot")]) === JSON.stringify(["foot", "knee"]));
check("a part fixed on a jointed one moves by that one's chain", JSON.stringify([...poseChain([assembly], "foot")]) === JSON.stringify(["knee"]));
check("a part fixed on the root has no movable chain", poseChain([withCarrier], "carrier").size === 0);
{
  // The foot is grabbed, and it rides on the knee: the knee turns until the grabbed point is nearest to the hand.
  const stood = solveAssembly(assembly, (id) => id === "body" ? bodyPose : undefined).poses;
  const kneeRow = assembly.members.find((row) => row.object === "knee")!;
  const at: [number, number, number] = [3, 1, 2];
  const turned = turnHinge(kneeRow, 12);
  if ("reason" in turned) throw Error(turned.reason);
  const there = { ...assembly, members: assembly.members.map((row) => (row.object === "knee" ? turned : row)) };
  const target = applyPose(solveAssembly(there, (id) => stood.get(id)).poses.get("foot")!, at);
  const pushed = solvePose(assembly, (id) => stood.get(id), "foot", at, target);
  if ("reason" in pushed) throw Error(pushed.reason);
  check("a push on a riding part turns the joint under it", pushed.reached && near(pushed.point, target) && near(pushed.poses.get("foot")!.t, solveAssembly(there, (id) => stood.get(id)).poses.get("foot")!.t));
  check("and leaves it fixed where it was on that part", JSON.stringify(pushed.assembly.members.find((row) => row.object === "foot")) === JSON.stringify(assembly.members.find((row) => row.object === "foot")));
}
check("an unknown selection has no chain", poseChain([assembly], "missing").size === 0);
check("link refuses a member outside the assembly", "reason" in linked(flat, "missing", "knee", (id) => flatPoses.get(id)));
check("invalid hinge axis is dropped", readJoint({ kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 0] }) === undefined);
check("invalid hinge limits are dropped", readJoint({ kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], min: 2, max: 1 }) === undefined);
check("invalid ball quaternion is dropped", readJoint({ kind: "ball", pivot: [0, 0, 0], rest: [0, 0, 0, 0] }) === undefined);
check("nonfinite joint data is dropped", readJoint({ kind: "ball", pivot: [0, NaN, 0] }) === undefined);
check("quaternion captures flipped orientation", near(restOf({ ...ball, turn: [180, 0, 0], joint: { kind: "ball", pivot: [0, 0, 0], rest: rotationQuaternion(eulerOrient(180, 0, 0)) } }).m, eulerOrient(180, 0, 0)));
check("identity stays identity", near(IDENTITY_POSE.m, [1, 0, 0, 0, 1, 0, 0, 0, 1]));
// M4: a grabbed point, not the last pivot, follows a three-hinge chain in model space.
const hinge = (object: string, parent: string, x: number): Member => ({ object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } });
const leg: Assembly = { id: "leg", name: "leg", members: [root, hinge("hip", "body", 0), hinge("knee2", "hip", 10), hinge("ankle", "knee2", 10)] };
const solveLeg = (target: [number, number, number]) => solvePose(leg, (id) => id === "body" ? IDENTITY_POSE : undefined, "ankle", [10, 0, 0], target);
const reached = solveLeg([17, 17, 0]);
if ("reason" in reached) throw new Error(reached.reason);
check("three hinges reach the grabbed point within tolerance", reached.reached && reached.distance <= 0.05 && reached.anchor === "body");
check("reach leaves the original assembly unchanged", leg.members.every((m) => m.joint?.kind !== "hinge" || m.joint.angle === 0));
check("reach never moves the fixed anchor", near(reached.poses.get("body")!.m, IDENTITY_POSE.m) && near(reached.poses.get("body")!.t, IDENTITY_POSE.t));
for (const before of leg.members.filter((row) => row.joint?.kind === "hinge")) {
  const after = reached.assembly.members.find((row) => row.object === before.object)!;
  const joint = before.joint!;
  if (joint.kind !== "hinge" || after.joint?.kind !== "hinge") throw new Error("missing hinge");
  check(`${before.object} keeps its pin in its parent frame`, near(applyPose(memberPose(before), joint.pivot), applyPose(memberPose(after), joint.pivot), 1e-6));
  check(`${before.object} keeps its axis in its parent frame`, near(turnDir(memberPose(before), joint.axis), turnDir(memberPose(after), joint.axis), 1e-6));
  check(`${before.object} respects limits`, after.joint.angle! >= -170 && after.joint.angle! <= 170);
}
const far = solveLeg([100, 0, 0]);
if ("reason" in far) throw new Error(far.reason);
check("an unreachable target leaves the fully extended leg pointing toward it", !far.reached && near(far.point, [30, 0, 0], 1e-6));
const bent: Assembly = { ...leg, members: leg.members.map((row) => row.joint?.kind === "hinge" ? member(turnHinge(row, row.object === "knee2" ? -60 : 30)) : row) };
const stretched = solvePose(bent, (id) => id === "body" ? IDENTITY_POSE : undefined, "ankle", [10, 0, 0], [100, 0, 0]);
check("an unreachable target straightens a bent leg towards it", !("reason" in stretched) && stretched.point[0] > 29.8 && Math.abs(stretched.point[1]) < 0.1);
const largeLeg: Assembly = { ...leg, members: [...leg.members, ...Array.from({ length: 82 }, (_, i): Member => ({ object: `other-${i}`, parent: "body", offset: [0, i, 0], turn: [0, 0, 0] }))] };
const many = solvePose(largeLeg, (id) => id === "body" ? IDENTITY_POSE : undefined, "ankle", [10, 0, 0], [17, 17, 0]);
check("an 86-part assembly reaches without moving unrelated parts", !("reason" in many) && many.reached && near(many.poses.get("other-40")!.t, [0, 40, 0]));
// A locked middle link is carried by the hip. The solver must return the final
// world poses of both its side branch and the child below the grabbed part.
const branched: Assembly = { ...leg, members: [...leg.members,
  { object: "guard", parent: "knee2", offset: [0, 4, 0], turn: [0, 0, 0] },
  { object: "toe", parent: "ankle", offset: [11, 0, 0], turn: [0, 0, 0] },
] };
const held = solvePose(branched, () => IDENTITY_POSE, "ankle", [10, 0, 0], [10, 20, 0], undefined, { locked: new Set(["knee2"]) });
if ("reason" in held) throw new Error(held.reason);
const rebuilt = solveAssembly(held.assembly, () => IDENTITY_POSE).poses;
check("reach carries the locked middle link without changing it", held.reached && held.assembly.members[2] === leg.members[2] && !near(held.poses.get("knee2")!.t, [10, 0, 0]));
check("reach returns all branches at their final poses", [...rebuilt].every(([id, pose]) => near(held.poses.get(id)!.m, pose.m) && near(held.poses.get(id)!.t, pose.t)));
const offPlane = solveLeg([17, 17, 8]);
if ("reason" in offPlane) throw new Error(offPlane.reason);
check("hinges stay in their plane for an off-plane target", Math.abs(offPlane.point[2]) < 1e-6 && offPlane.distance >= 8);
const stopped: Assembly = { ...leg, members: leg.members.map((row) => row.object === "knee2" ? { ...row, joint: undefined } : row) };
const anchored = solvePose(stopped, (id) => id === "body" ? IDENTITY_POSE : undefined, "ankle", [10, 0, 0], [25, 4, 0]);
check("reach stops at the first fixed member", !("reason" in anchored) && anchored.anchor === "knee2" && near(anchored.poses.get("hip")!.t, [0, 0, 0]));
const constrained: Assembly = { ...leg, members: leg.members.map((row) => row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, min: 0, max: 0 } } : row) };
const locked = solvePose(constrained, (id) => id === "body" ? IDENTITY_POSE : undefined, "ankle", [10, 0, 0], [10, 20, 0]);
check("locked joints remain locked", !("reason" in locked) && near(locked.point, [30, 0, 0], 1e-6));
const ballLeg: Assembly = { id: "ball-leg", name: "ball", members: [root, { object: "ball", parent: "body", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "ball", pivot: [0, 0, 0], cone: 30, rest: [0, 0, 0, 1] } }] };
const ballReach = solvePose(ballLeg, (id) => id === "body" ? IDENTITY_POSE : undefined, "ball", [10, 0, 0], [0, 10, 0], () => [1, 0, 0]);
check("ball reach obeys its cone", !("reason" in ballReach) && Math.abs(Math.atan2(ballReach.point[1], ballReach.point[0]) * 180 / Math.PI - 30) < 1e-6);
check("reach refuses a missing ball centre", "reason" in solvePose(ballLeg, (id) => id === "body" ? IDENTITY_POSE : undefined, "ball", [10, 0, 0], [0, 10, 0]));
check("reach refuses a fixed part", "reason" in solvePose(leg, (id) => id === "body" ? IDENTITY_POSE : undefined, "body", [0, 0, 0], [1, 1, 1]));
// A hinge of length 10 can put the grabbed point on a circle of radius 10. [24, 0, 0] is past that circle; only the slide reaches it.
const slideLeg: Assembly = { id: "ram", name: "ram", members: [
  root,
  { object: "arm", parent: "body", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } },
  { object: "ram", parent: "arm", offset: [10, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [1, 0, 0], travel: 0, min: 0, max: 30 } },
] };
const poseBody = (id: string) => id === "body" ? IDENTITY_POSE : undefined;
const slideReach = solvePose(slideLeg, poseBody, "ram", [0, 0, 0], [24, 0, 0]);
if ("reason" in slideReach) check("a hinge and a slide reach a point the hinge cannot", false);
else {
  const ram = slideReach.assembly.members.find((row) => row.object === "ram")!.joint;
  const arm = slideReach.assembly.members.find((row) => row.object === "arm")!.joint;
  check("a hinge and a slide reach a point the hinge cannot", slideReach.reached && slideReach.distance <= 0.05 && ram?.kind === "slide" && Math.abs((ram.travel ?? 0) - 14) < 0.05 && arm?.kind === "hinge" && Math.abs(arm.angle ?? 0) < 1);
}
const lockedSlide: Assembly = { ...slideLeg, members: slideLeg.members.map((row) => row.object === "ram" && row.joint?.kind === "slide" ? { ...row, joint: { ...row.joint, min: 0, max: 0 } } : row) };
const stuck = solvePose(lockedSlide, poseBody, "ram", [0, 0, 0], [24, 0, 0]);
check("a slide held at its limit cannot reach past the hinge", !("reason" in stuck) && !stuck.reached && Math.hypot(...stuck.point) < 10.05);
const capped = solvePose(slideLeg, poseBody, "ram", [0, 0, 0], [50, 0, 0]);
const cappedTravel = !("reason" in capped) ? capped.assembly.members.find((row) => row.object === "ram")!.joint : undefined;
check("reach stops a slide at its travel limit", !("reason" in capped) && !capped.reached && cappedTravel?.kind === "slide" && cappedTravel.travel === 30 && near(capped.point, [40, 0, 0], 1e-4));
// The rotation gizmo's hinge arm and ball cone (docs/plan-rotation-gizmo.md, section 5).
check("a hinge arm points at the part, square to the axis", near(hingeArm([0, 0, 2], [1, 0, 0], [4, 0, 5])!, [1, 0, 0]));
const onAxis = hingeArm([0, 0, 1], [0, 0, 0], [0, 0, 9]);
check("a part on its hinge axis still gets a square arm", !!onAxis && Math.abs(onAxis[2]) < 1e-12 && Math.abs(Math.hypot(...onAxis) - 1) < 1e-12);
check("a hinge arm needs an axis", hingeArm([0, 0, 0], [0, 0, 0], [1, 0, 0]) === null);
const ballRest: Member = { object: "ball", parent: "body", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "ball", pivot: [0, 0, 0], rest: rotationQuaternion(memberPose({ offset: [0, 0, 0], turn: [0, 0, 0] }).m), cone: 30 } };
check("a ball at rest rests where its arm points", near(ballRestArm(ballRest, [0, 0, 4])!, [0, 0, 1]));
const swung = member(turnBall(ballRest, [1, 0, 0], 20, [0, 0, 4]));
const restArm = ballRestArm(swung, [0, 0, 4])!;
check("a swung ball's rest is 20 degrees from its arm", Math.abs(Math.acos(restArm[2]) * 180 / Math.PI - 20) < 1e-6);
check("a hinge has no ball rest", ballRestArm(knee, [1, 0, 0]) === null);
if (failed) throw new Error(`${failed} pose checks failed`);
console.log("pose: joints, limits, children, links and rest ok");
