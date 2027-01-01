/**
 * Unit tests for seated compression springs: solve, solid-height clamp, free gap,
 * twist-free tilt, keying refusal, and save/reopen via readAssemblies (docs/plan-spring.md M3).
 */
import assert from "node:assert/strict";
import { jointAt, readAssemblies, solveAssembly, type Assembly, type Member } from "./assembly.ts";
import { trainTurn } from "./gear-train.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { resolveSpring, springMesh, SPRING_CREASE_DEG, type SpringParams } from "./model-spring.ts";
import { newTree, type Vec3 } from "./model-tree.ts";
import { box } from "./box-mesh.ts";
import { moveSlide, turnHinge } from "./pose.ts";
import { closureGapMm } from "./pose-loops.ts";
import { sampleAnimation, type AnimationPart, type PoseAnimation } from "./pose-anim.ts";
import { interference, MESH_TOLERANCE_MM } from "./interference.ts";
import {
  clampSpringMove,
  followSpringsTurn,
  removeSpringSeats,
  seatSpring,
  seatTiltDeg,
  seatTiltWarning,
  solveSprings,
  springKeyRefusals,
  springKeySentence,
  springLeanLines,
  springMeshForLength,
  SpringMeshCache,
  springNote,
  springParamsOfTree,
  springReply,
  springSeatsStopLines,
  springStopLength,
  touchedSprings,
} from "./pose-springs.ts";
import { boundsOf } from "./mesh-place.ts";
import { sharpEdges } from "./mesh-edges.ts";

function mustSpring(input: Parameters<typeof resolveSpring>[0]): SpringParams {
  const res = resolveSpring(input);
  if ("reason" in res) throw new Error(res.reason);
  return res.params;
}

const valveSpring = mustSpring({
  wire: 1.8,
  diameter: 15,
  coils: 5,
  ends: "closed-ground",
  freeLength: 24,
});

const namesMap: Record<string, string> = {
  block: "Block",
  valve: "Valve",
  retainer: "Retainer",
  tappet: "Tappet",
  spring: "Valve spring",
  rocker: "Rocker",
};
const names = (id: string) => namesMap[id] ?? id;
const springOf = (id: string) => (id === "spring" ? valveSpring : null);

// Valve-train assembly: Block (fixed root), Valve on -Z slide (opening moves retainer toward block),
// Retainer fixed on Valve, Tappet on +Z slide coupled 1:1 to Valve.
// Block seat at z=10, Retainer seat at z=31 -> installed length = 21.00 mm (free 24, solid 9, min 9.54).
const baseAsm: Assembly = {
  id: "asm_1",
  name: "Valve train",
  members: [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    {
      object: "valve",
      parent: "block",
      offset: [0, 0, 29],
      turn: [0, 0, 0],
      joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 20 },
    },
    { object: "retainer", parent: "valve", offset: [0, 0, 0], turn: [0, 0, 0] },
    {
      object: "tappet",
      parent: "block",
      offset: [0, 0, 40],
      turn: [0, 0, 0],
      joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 20 },
    },
  ],
  couplings: [
    {
      driver: "tappet",
      driven: "valve",
      ratio: 1,
      kind: "ratio",
      names: ["Tappet", "Valve"],
      on: ["slide", "slide"],
    },
  ],
};

const poseOf = (): Affine => IDENTITY_POSE;

// 1. Refusals
{
  const notSpring = seatSpring([baseAsm], { spring: "valve", from: "block", fromAt: [0, 0, 10], to: "retainer", toAt: [0, 0, 2] }, springOf, names, poseOf);
  assert.ok("reason" in notSpring && notSpring.reason.includes("Valve is not a spring"));

  const sameSeat = seatSpring([baseAsm], { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "block", toAt: [0, 0, 31] }, springOf, names, poseOf);
  assert.ok("reason" in sameSeat && sameSeat.reason === "Both seats are on Block: a spring stands between two parts.");

  const selfSeat = seatSpring([baseAsm], { spring: "spring", from: "spring", fromAt: [0, 0, 0], to: "retainer", toAt: [0, 0, 2] }, springOf, names, poseOf);
  assert.ok("reason" in selfSeat && selfSeat.reason === "A seat is on another part, not on Valve spring.");

  const noAsm = seatSpring([baseAsm], { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "stranger", toAt: [0, 0, 0] }, springOf, names, poseOf);
  assert.ok("reason" in noAsm && noAsm.reason.includes("are in no one assembly"));

  const tooClose = seatSpring([baseAsm], { spring: "spring", from: "block", fromAt: [0, 0, 22.8], to: "retainer", toAt: [0, 0, 2] }, springOf, names, poseOf);
  assert.ok("reason" in tooClose && tooClose.reason === "Block and Retainer stand 8.20 mm apart here; Valve spring is solid at 9.00 mm.");
}

// 2. Seat at installed length 21.00 mm
const seated = seatSpring(
  [baseAsm],
  { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "retainer", toAt: [0, 0, 2] },
  springOf,
  names,
  poseOf,
);
assert.ok(!("reason" in seated), "reason" in seated ? seated.reason : "");
assert.equal(seated.seat.id, "spr_1");
assert.equal(seated.solved.length, 21);
assert.equal(seated.solved.solidHeight, 9);
assert.equal(Math.round(seated.solved.minLength * 100) / 100, 9.54);
assert.equal(Math.round(seated.solved.force * 10) / 10, 30.8);
assert.equal(seated.solved.freeGap, 0);
assert.equal(seated.solved.belowMin, false);

const rep = springReply(seated.solved, names);
assert.equal(rep.length, 21);
assert.equal(rep.force, 30.8);
assert.equal(rep.travelLeft, 11.46);
assert.ok(springNote(seated.solved, names).includes("21.00 mm, 3.00 mm compressed (30.8 N in steel)"));

// Verify spring world pose places z=0 at Block [0,0,10] and z=21 at Retainer [0,0,31]
const seatedPoses = solveAssembly(seated.assembly, poseOf).poses;
const sprWorld = seatedPoses.get("spring")!;
assert.deepEqual(applyPose(sprWorld, [0, 0, 0]).map((v) => Math.round(v * 1000) / 1000), [0, 0, 10]);
assert.deepEqual(applyPose(sprWorld, [0, 0, 21]).map((v) => Math.round(v * 1000) / 1000), [0, 0, 31]);

// 3. Drive Tappet 7 mm (full lift -> 14.00 mm)
const liftTurn = trainTurn(seated.assembly, "tappet", 7, { poseOf, names });
assert.ok(!("reason" in liftTurn));
const atLift = followSpringsTurn(seated.assembly, liftTurn, "tappet", 7, { poseOf, names }, springOf);
assert.equal(atLift.clamped, false);
assert.equal(atLift.stopped, undefined);
assert.equal(atLift.springs.length, 1);
assert.equal(Math.round(atLift.springs[0]!.length * 100) / 100, 14);
assert.equal(Math.round(atLift.springs[0]!.force * 10) / 10, 102.8);

// 4. Drive Tappet past solid height (ask for 15 mm from 0 -> clamped at 12.00 mm, L = 9.00 mm)
const overTurn = trainTurn(seated.assembly, "tappet", 15, { poseOf, names });
assert.ok(!("reason" in overTurn));
const clamped = followSpringsTurn(seated.assembly, overTurn, "tappet", 15, { poseOf, names }, springOf);
assert.equal(clamped.clamped, true);
assert.equal(clamped.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
assert.ok(clamped.springs[0]!.seatDistance >= 9 - 1e-3 && clamped.springs[0]!.seatDistance <= 9.005);
assert.equal(clamped.springs[0]!.belowMin, true);

// 5. Move Tappet backward past free length (-5 mm -> seatDist 26 mm, spring stays at 24 mm, gap 2.00 mm)
const backTurn = trainTurn(seated.assembly, "tappet", -5, { poseOf, names });
assert.ok(!("reason" in backTurn));
const atFree = followSpringsTurn(seated.assembly, backTurn, "tappet", -5, { poseOf, names }, springOf);
assert.equal(atFree.clamped, false);
assert.equal(atFree.springs[0]!.length, 24);
assert.equal(Math.round(atFree.springs[0]!.freeGap * 100) / 100, 2);
assert.equal(atFree.springs[0]!.force, 0);
assert.equal(springNote(atFree.springs[0]!, names), "Valve spring is free: 2.00 mm off Retainer.");

// 6. Keying refusal names the coupled driver ("Tappet"), both directly and via sampleAnimation
const refusals = springKeyRefusals(seated.assembly, new Set(["spring"]), names);
assert.deepEqual(refusals, ["Valve spring follows its seats: key Tappet."]);
const animSample = sampleAnimation(
  {
    fps: 10,
    keys: [
      { t: 0, set: { "Valve spring": 0 } },
      { t: 1, set: { "Valve spring": 10 } },
    ],
  },
  seated.assembly,
  poseOf,
  ["block", "valve", "retainer", "tappet", "spring"].map((object) => ({ object, name: names(object) })),
);
assert.ok("issues" in animSample && animSample.issues.some((i) => i.reason === "Valve spring follows its seats: key Tappet. On 2 keys, the first at 0 s."), JSON.stringify(animSample));
// One helper, one sentence per context: a key or a turn keys the driver (the plan's words), a placement or a drag moves
// it, a link removes the seats first.
assert.equal(springKeySentence(seated.assembly, seated.seat, names, poseOf, "key"), "Valve spring follows its seats: key Tappet.");
// Turning or sliding it by hand (model_place {angle | travel}) is posing, not animating: the driver's own joint names
// the verb (decided 2026-12-02; it said "key Tappet" before).
assert.equal(springKeySentence(seated.assembly, seated.seat, names, poseOf, "drive"), "Valve spring follows its seats: slide Tappet.");
const onHinge = { ...seated.assembly, members: seated.assembly.members.map((member) => member.object === "tappet" ? { ...member, joint: { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number], angle: 0 } } : member) };
assert.equal(springKeySentence(onHinge, seated.seat, names, poseOf, "drive"), "Valve spring follows its seats: turn Tappet.");
assert.equal(springKeySentence(seated.assembly, seated.seat, names, poseOf, "move"), "Valve spring follows its seats: move Tappet, or remove its seats.");
assert.equal(springKeySentence(seated.assembly, seated.seat, names, poseOf, "link"), "Valve spring follows its seats: remove its seats before you link it.");

// 6a. A parameter that moves a seat past the stop gives one line per assembly, the same in MCP and in the window.
{
  const lowered: Assembly = { ...seated.assembly, members: seated.assembly.members.map((m) => (m.object === "valve" ? { ...m, offset: [m.offset[0], m.offset[1], m.offset[2] - 15] as Vec3 } : m)) };
  assert.deepEqual(springSeatsStopLines([lowered], poseOf, springOf, names), ["Valve spring is solid at 9.00 mm: its seats now stand 6.00 mm apart."]);
  assert.deepEqual(springSeatsStopLines([seated.assembly], poseOf, springOf, names), []);
}

// 6b. Under its minimum working length a spring has no travel left: 0, never negative, in the solve and every reply.
{
  const short = seatSpring([baseAsm], { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "retainer", toAt: [0, 0, -9.7] }, springOf, names, poseOf);
  assert.ok(!("reason" in short), "reason" in short ? short.reason : "");
  assert.equal(Math.round(short.solved.length * 100) / 100, 9.3);
  assert.equal(short.solved.belowMin, true);
  assert.equal(short.solved.travelLeft, 0);
  assert.equal(springReply(short.solved, names).travelLeft, 0);
}

// 7. Save & reopen through readAssemblies preserves springs; missing seat member drops row
const roundTripped = readAssemblies(
  JSON.parse(JSON.stringify([seated.assembly])),
  ["block", "valve", "retainer", "tappet", "spring"].map((id) => ({ id, modelPose: IDENTITY_POSE })),
);
assert.equal(roundTripped.length, 1);
assert.equal(roundTripped[0]!.springs?.length, 1);
assert.equal(roundTripped[0]!.springs![0]!.id, "spr_1");

const droppedRetainer = readAssemblies(
  JSON.parse(JSON.stringify([seated.assembly])),
  ["block", "valve", "tappet", "spring"].map((id) => ({ id, modelPose: IDENTITY_POSE })),
);
assert.equal(droppedRetainer[0]!.springs, undefined);

// 8. Tilting seat (hinged rocker): spring points from `from` to `to` without spinning coils
{
  const rockerAsm: Assembly = {
    id: "asm_rocker",
    name: "Rocker",
    members: [
      { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      {
        object: "rocker",
        parent: "block",
        offset: [0, 0, 20],
        turn: [0, 0, 0],
        joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0, min: -45, max: 45 },
      },
    ],
  };
  const rSeat = seatSpring(
    [rockerAsm],
    { spring: "spring", from: "block", fromAt: [20, 0, 0], to: "rocker", toAt: [20, 0, 0] },
    springOf,
    names,
    poseOf,
  );
  assert.ok(!("reason" in rSeat));
  const x0 = [rSeat.solved.localPose.m[0], rSeat.solved.localPose.m[3], rSeat.solved.localPose.m[6]];
  const turned = trainTurn(rSeat.assembly, "rocker", 10, { poseOf, names });
  assert.ok(!("reason" in turned));
  const tilted = solveSprings(turned.assembly, poseOf, springOf);
  const s = tilted.springs[0]!;
  // Top of spring matches tilted rocker point
  const toWorld = applyPose(solveAssembly(tilted.assembly, poseOf).poses.get("rocker")!, [20, 0, 0]);
  const tipWorld = applyPose(s.worldPose, [0, 0, s.seatDistance]);
  assert.ok(Math.hypot(tipWorld[0] - toWorld[0], tipWorld[1] - toWorld[1], tipWorld[2] - toWorld[2]) < 1e-6);
  // X-axis barely rotated (no spin about Z axis)
  const x1 = [s.localPose.m[0], s.localPose.m[3], s.localPose.m[6]];
  const cosAngle = x0[0]! * x1[0]! + x0[1]! * x1[1]! + x0[2]! * x1[2]!;
  assert.ok(cosAngle > 0.95, `spring X axis spun unexpectedly: cos=${cosAngle}`);
}

// 9. Remove seats
const removed = removeSpringSeats(seated.assembly, "spring", names);
assert.ok(!("reason" in removed));
assert.equal(removed.assembly.springs, undefined);

// 10. Non-identity root pose (translated + 90° Z turn): part-frame handling
{
  const rootPose: Affine = { m: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [10, 20, 30] };
  const turnedPoseOf = (id: string): Affine => (id === "block" ? rootPose : IDENTITY_POSE);
  const sTurn = seatSpring(
    [baseAsm],
    { spring: "spring", from: "block", fromAt: [5, 0, 10], to: "retainer", toAt: [5, 0, 2] },
    springOf,
    names,
    turnedPoseOf,
  );
  assert.ok(!("reason" in sTurn));
  assert.equal(Math.round(sTurn.solved.length * 100) / 100, 21);
  // In world space, block's [5, 0, 10] rotated 90° Z + [10, 20, 30] = [10, 25, 40]
  const baseWorld = applyPose(sTurn.solved.worldPose, [0, 0, 0]);
  assert.deepEqual(baseWorld.map((v) => Math.round(v * 1000) / 1000), [10, 25, 40]);
}

// 11. Rigid seats: keying refusal says it cannot move, not a non-keyable part
{
  const rigidAsm: Assembly = {
    id: "asm_rigid",
    name: "Rigid",
    members: [
      { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "retainer", parent: "block", offset: [0, 0, 29], turn: [0, 0, 0] },
    ],
  };
  const rigidSeated = seatSpring(
    [rigidAsm],
    { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "retainer", toAt: [0, 0, 2] },
    springOf,
    names,
    poseOf,
  );
  assert.ok(!("reason" in rigidSeated));
  assert.deepEqual(
    springKeyRefusals(rigidSeated.assembly, new Set(["spring"]), names, poseOf),
    ["Valve spring follows its rigid seats and cannot move."],
  );
  assert.equal(springKeySentence(rigidSeated.assembly, rigidSeated.seat, names, poseOf, "move"), "Valve spring follows its rigid seats: remove its seats to move it.");
}

// 12. Seating a second spring on a seated spring is refused; two independent springs work
{
  const spring2Of = (id: string) => (id === "spring" || id === "spring2" ? valveSpring : null);
  const onSpring = seatSpring(
    [seated.assembly],
    { spring: "spring2", from: "spring", fromAt: [0, 0, 0], to: "retainer", toAt: [0, 0, 2] },
    spring2Of,
    names,
    poseOf,
  );
  assert.ok("reason" in onSpring && onSpring.reason.includes("cannot seat on another spring"));

  const two = seatSpring(
    [seated.assembly],
    { spring: "spring2", from: "block", fromAt: [25, 0, 10], to: "retainer", toAt: [25, 0, 2] },
    spring2Of,
    names,
    poseOf,
  );
  assert.ok(!("reason" in two));
  assert.equal(two.assembly.springs?.length, 2);
}

// 13. Editing a spring's root into a non-spring clears springParamsOfTree and drops its seat row
{
  const tree = newTree(
    "spr",
    {
      kind: "primitive",
      solid: {
        primitive: "part",
        partKind: "spring",
        wire: 1.8,
        diameter: 15,
        coils: 5,
        ends: "closed-ground",
        freeLength: 24,
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
      },
    },
    "Valve spring",
    null,
  );
  assert.ok(springParamsOfTree(tree) !== null);
  const editedNodes = new Map(tree.nodes);
  editedNodes.set(1, {
    id: 1,
    parent: 0,
    label: "Box",
    op: { kind: "root", primitive: "box", origin: [0, 0, 0], size: [10, 10, 10], radius: 0, height: 0, turn: [0, 0, 0] },
    fingerprint: null,
  });
  assert.equal(springParamsOfTree({ ...tree, nodes: editedNodes, current: 1 }), null);
  const dropped = solveSprings(seated.assembly, poseOf, () => null);
  assert.deepEqual(dropped.dropped, ["spring"]);
  assert.equal(dropped.assembly.springs, undefined);
}

// 14. readAssemblies deduplicates spring rows and drops rows where spring is root
{
  const dup = {
    ...seated.assembly,
    springs: [seated.seat, { ...seated.seat, id: "spr_2" }],
  };
  const readDup = readAssemblies(
    JSON.parse(JSON.stringify([dup])),
    ["block", "valve", "retainer", "tappet", "spring"].map((id) => ({ id, modelPose: IDENTITY_POSE })),
  );
  assert.equal(readDup[0]!.springs?.length, 1);
}

// 15. A spring part edited into another part is dropped on the next turn, and the turn says so (no silent skip)
{
  const lift = trainTurn(seated.assembly, "tappet", 3, { poseOf, names });
  assert.ok(!("reason" in lift));
  const moved = followSpringsTurn(seated.assembly, lift, "tappet", 3, { poseOf, names }, () => null);
  assert.deepEqual(moved.dropped, ["spring"]);
  assert.equal(moved.assembly.springs, undefined);
  assert.equal(moved.springs.length, 0);
}

// 16. A spring already closed below its solid height before a turn (a joint set in the same call) is reported, not
// clamped to a pose that is still below it
{
  const squeezed = trainTurn(seated.assembly, "tappet", 13, { poseOf, names, separate: new Set(["tappet"]) });
  assert.ok(!("reason" in squeezed));
  const below = { ...squeezed.assembly, springs: seated.assembly.springs };
  const again = trainTurn(below, "tappet", 1, { poseOf, names });
  assert.ok(!("reason" in again));
  const fromBelow = followSpringsTurn(below, again, "tappet", 1, { poseOf, names }, springOf);
  assert.ok(fromBelow.blockedAtStart, JSON.stringify(fromBelow.stopped));
  assert.ok(fromBelow.blockedAtStart!.seatDistance < 9);
}

// 17. A spring on a loop: a crank-slider (crank r 35, link 110, ram on x = 0) with a spring from the frame to the ram.
// Turning the crank moves the ram through the loop; the spring follows, and stops the crank at its solid height with
// the loop still closed.
{
  const RAD = Math.PI / 180;
  const r = 35, L = 110;
  const zr = (theta: number) => r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
  const hinge = (object: string, parent: string, offset: Vec3, angle: number): Member => {
    const rest: Member = { object, parent, offset, turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min: -360, max: 360 } };
    const moved = turnHinge(rest, angle);
    if ("reason" in moved) throw new Error(moved.reason);
    return moved;
  };
  const theta0 = 180;
  const crank = hinge("crank", "frame", [0, 0, 0], theta0);
  // The link's own angle that puts its far end on the ram's line at x = 0.
  const tip: Vec3 = [r * Math.cos(theta0 * RAD), 0, r * Math.sin(theta0 * RAD)];
  const linkWorld = Math.atan2(zr(theta0) - tip[2], 0 - tip[0]) / RAD;
  const link = hinge("link", "crank", [r, 0, 0], linkWorld - theta0);
  const ramRest: Member = { object: "ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0, min: -200, max: 40 } };
  const ram = moveSlide(ramRest, zr(theta0));
  if ("reason" in ram) throw new Error(ram.reason);
  const press: Assembly = {
    id: "press",
    name: "Press",
    members: [{ object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, crank, link, ram],
    closures: [{ id: "loop_1", kind: "pin", a: { member: "link", at: [L, 0, 0] }, b: { member: "ram", at: [0, 0, 0] } }],
  };
  assert.ok(closureGapMm(press, poseOf) < 1e-4, `the press builds closed: ${closureGapMm(press, poseOf)}`);
  const pressSpring = mustSpring({ wire: 2, diameter: 20, coils: 12, ends: "closed-ground", freeLength: 60 });
  const pressSpringOf = (id: string) => (id === "spring" ? pressSpring : null);
  const onRam = seatSpring([press], { spring: "spring", from: "frame", fromAt: [0, 0, -160], to: "ram", toAt: [0, 0, 0] }, pressSpringOf, names, poseOf);
  assert.ok(!("reason" in onRam), "reason" in onRam ? onRam.reason : "");
  assert.ok(Math.abs(onRam.solved.seatDistance - (zr(theta0) + 160)) < 1e-3, String(onRam.solved.seatDistance));
  // 30 degrees: the ram comes down through the loop and the spring follows it.
  const part = trainTurn(onRam.assembly, "crank", 30, { poseOf, names });
  assert.ok(!("reason" in part));
  const followed = followSpringsTurn(onRam.assembly, part, "crank", 30, { poseOf, names }, pressSpringOf);
  assert.equal(followed.clamped, false);
  assert.ok(Math.abs(followed.springs[0]!.seatDistance - (zr(theta0 + 30) + 160)) < 0.01, `${followed.springs[0]!.seatDistance} vs ${zr(theta0 + 30) + 160}`);
  // 90 degrees would put the ram 15 mm over the seat, under the 24 mm solid height: the crank stops where it is solid.
  const far = trainTurn(onRam.assembly, "crank", 90, { poseOf, names });
  assert.ok(!("reason" in far));
  const stopped = followSpringsTurn(onRam.assembly, far, "crank", 90, { poseOf, names }, pressSpringOf);
  assert.equal(stopped.clamped, true);
  assert.equal(stopped.stoppedBy, "spring");
  // The stop is where the tilted coils touch, 24.01 mm for this 12-coil spring, a hundredth above its 24 mm solid
  // height (docs/plan-spring.md section 3).
  const pressStop = springStopLength(pressSpring);
  assert.ok(Math.abs(pressStop - 24.0101) < 1e-3, String(pressStop));
  assert.ok(Math.abs(stopped.springs[0]!.seatDistance - pressStop) < 0.01, String(stopped.springs[0]!.seatDistance));
  assert.ok(closureGapMm(stopped.assembly, poseOf) < 1e-3, `the loop stays closed at the stop: ${closureGapMm(stopped.assembly, poseOf)}`);
  const crankAt = jointAt(stopped.assembly.members.find((m) => m.object === "crank")!.joint);
  assert.ok(crankAt > theta0 + 30 && crankAt < theta0 + 90, String(crankAt));
  assert.match(String(stopped.stopped), /^Valve spring's coils touch at 24\.01 mm, before its solid height 24\.00 mm: crank stops at /);
  assert.equal(springReply(stopped.springs[0]!, names).stopMm, 24.01);
}

// 18. Crossings at the spring's length (milestone 4 replaces the "left out" stopgap of milestone 3): a spring seated
// between a block's top face and a retainer's underside reports no clash at rest or while the tappet moves, and a pin
// through its coils is still found.
const meshParts: AnimationPart[] = [
  { object: "block", name: "Block", positions: box(30, 30, 10, [0, 0, 5]) },
  { object: "valve", name: "Valve", positions: box(6, 6, 30, [0, 0, 15]) },
  // The retainer's underside is its seat, at z = 2 in its own frame.
  { object: "retainer", name: "Retainer", positions: box(18, 18, 4, [0, 0, 4]) },
  { object: "tappet", name: "Tappet", positions: box(12, 12, 10, [0, 0, 5]) },
  { object: "spring", name: "Valve spring", positions: springMeshForLength(valveSpring, 24)!, spring: valveSpring },
];
{
  const played = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 1, set: { Tappet: 5 } }] }, seated.assembly, poseOf, meshParts);
  assert.ok(!("issues" in played), JSON.stringify("issues" in played ? played.issues : ""));
  assert.ok(!played.warnings.some((row) => row.pair?.includes("Valve spring")), JSON.stringify(played.warnings));
  assert.ok(!played.warnings.some((row) => /left out/.test(row.reason)), JSON.stringify(played.warnings));
  // The mesh pass itself, at rest: the spring's ground ends rest on its seats, a touch, not a crossing.
  const rest = solveAssembly(seated.assembly, poseOf).poses;
  const springAt21 = springMeshForLength(valveSpring, 21)!;
  for (const seat of ["block", "retainer"]) {
    const part = meshParts.find((row) => row.object === seat)!;
    const read = interference({ positions: springAt21, pose: rest.get("spring")! }, { positions: part.positions!, pose: rest.get(seat)! }, { toleranceMm: MESH_TOLERANCE_MM });
    assert.notEqual(read.verdict, "crossing", `${seat}: ${JSON.stringify(read)}`);
  }
  // A pin on the block through the coils at mid height is a real clash, and still found.
  const pinned: Assembly = { ...seated.assembly, members: [...seated.assembly.members, { object: "pin", parent: "block", offset: [7.5, 0, 18], turn: [0, 0, 0] }] };
  const withPin = [...meshParts, { object: "pin", name: "Pin", positions: box(4, 4, 4, [0, 0, 0]) }];
  const clashed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 1, set: { Tappet: 5 } }] }, pinned, poseOf, withPin);
  assert.ok(!("issues" in clashed), JSON.stringify("issues" in clashed ? clashed.issues : ""));
  assert.ok(clashed.warnings.some((row) => row.pair?.includes("Valve spring") && row.pair.includes("Pin")), JSON.stringify(clashed.warnings));
}

// 19. Seat tilt: more than 3 degrees off the axis warns; 3 or less is quiet. The picked face's normal is kept with the
// seat (saved and read back), so the panel line keeps saying it.
{
  assert.ok(seatTiltDeg([0, 0, 1], [0, 0, 1]) < 1e-6);
  assert.ok(seatTiltDeg([0, 0, 1], [0, 0, -1]) < 1e-6);
  assert.equal(seatTiltWarning("Valve spring", "Block", [0, 0, 1], [0, Math.sin((2 * Math.PI) / 180), Math.cos((2 * Math.PI) / 180)]), null);
  const tilted = seatTiltWarning("Valve spring", "Block", [0, 0, 1], [0, Math.sin((5 * Math.PI) / 180), Math.cos((5 * Math.PI) / 180)]);
  assert.equal(tilted, "Valve spring leans 5.0° on Block: a real spring bows.");
  const leaning = seatSpring([baseAsm], { spring: "spring", from: "block", fromAt: [0, 0, 10], fromNormal: [0, Math.sin((5 * Math.PI) / 180), Math.cos((5 * Math.PI) / 180)], to: "retainer", toAt: [0, 0, 2], toNormal: [0, 0, -1] }, springOf, names, poseOf);
  assert.ok(!("reason" in leaning));
  assert.deepEqual(springLeanLines(leaning.seat, leaning.solved, poseOf, names), ["Valve spring leans 5.0° on Block: a real spring bows."]);
  const reread = readAssemblies(JSON.parse(JSON.stringify([leaning.assembly])), ["block", "valve", "retainer", "tappet", "spring"].map((id) => ({ id, modelPose: IDENTITY_POSE })));
  const kept = reread[0]!.springs![0]!;
  assert.ok(kept.from.normal && Math.abs(kept.from.normal[1] - Math.sin((5 * Math.PI) / 180)) < 1e-9, JSON.stringify(kept));
  assert.deepEqual(springLeanLines(kept, leaning.solved, poseOf, names), ["Valve spring leans 5.0° on Block: a real spring bows."]);
}

// 20. The per-length mesh: one array per 0.01 mm, the exact height, kept above the coil-overlap length, and a cache
// that never holds more bytes than its cap however many lengths pass through it.
{
  const cache = new SpringMeshCache(2 * 1024 * 1024);
  const m1 = springMeshForLength(valveSpring, 21.0, cache)!;
  const m2 = springMeshForLength(valveSpring, 21.003, cache)!;
  assert.equal(m1, m2, "lengths that round to the same 0.01 mm share one array");
  const tall = boundsOf(m1);
  assert.ok(Math.abs(tall.max[2] - tall.min[2] - 21) < 0.01, String(tall.max[2] - tall.min[2]));
  const stop = springStopLength(valveSpring);
  assert.ok(stop > valveSpring.wire * valveSpring.coils && stop - 9 < 0.005, String(stop));
  const atStop = boundsOf(springMeshForLength(valveSpring, 9, cache)!);
  assert.ok(atStop.max[2] - atStop.min[2] <= stop + 1e-3, "a spring shorter than its stop is never drawn taller than its stop");
  for (let length = 9.1; length < 24; length += 0.05) springMeshForLength(valveSpring, length, cache);
  assert.ok(cache.bytes <= 2 * 1024 * 1024, String(cache.bytes));
  assert.ok(cache.size >= 2, String(cache.size));
  const coarse = springMeshForLength(valveSpring, 21, cache, true)!;
  assert.ok(coarse.length < m1.length / 2, `the drag mesh is cheaper: ${coarse.length} vs ${m1.length}`);
}

// 21. An animation past the stop is clamped, like a joint limit, and recorded (docs/plan-spring.md §3, §8): each frame
// holds only the length, the frames stop at the stop, the key it held back says so, one warning names the frame, the
// line and where the tappet stops, and the shortest-length warning is given.
{
  const tooFar: PoseAnimation = { fps: 10, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 0.5, line: 7, set: { Tappet: 15 } }, { t: 1, line: 8, set: { Tappet: 0 } }] };
  const played = sampleAnimation(tooFar, seated.assembly, poseOf, meshParts);
  assert.ok(!("issues" in played), JSON.stringify("issues" in played ? played.issues : ""));
  const stop = springStopLength(valveSpring);
  const lengths = played.frames.map((frame) => frame.springs!.get("spring")!.length);
  assert.ok(lengths.every((length) => length >= stop - 1e-3), JSON.stringify(lengths));
  assert.ok(Math.abs(Math.min(...lengths) - stop) < 0.01, JSON.stringify(lengths));
  // Each frame keeps numbers only: no mesh is held per frame.
  assert.deepEqual(Object.keys(played.frames[3]!.springs!.get("spring")!).sort(), ["belowMin", "force", "freeGap", "length", "minLength", "solidHeight"]);
  assert.deepEqual(played.keys[1]!.clamped, ["Valve spring"]);
  assert.equal(played.keys[0]!.clamped, undefined);
  const stops = played.warnings.filter((row) => row.reason.startsWith("Valve spring is solid at 9.00 mm from frame"));
  assert.equal(stops.length, 1, JSON.stringify(played.warnings));
  // The tappet would reach 12 mm a little before t = 0.4 s (15 mm at 0.5 s): frame 5 is the first held back.
  assert.equal(stops[0]!.reason, "Valve spring is solid at 9.00 mm from frame 5: Tappet stops at 12.00 mm.");
  assert.equal(stops[0]!.line, 7);
  assert.equal(stops[0]!.firstFrame, 5);
  assert.ok(played.warnings.some((row) => row.reason === `Valve spring closes to ${Math.min(...lengths).toFixed(2)} mm at frame ${lengths.indexOf(Math.min(...lengths)) + 1}, under its minimum working length 9.54 mm.`), JSON.stringify(played.warnings));
  assert.equal(played.springs?.[0]?.shortestMm, Math.round(Math.min(...lengths) * 100) / 100);
  // On the way back the tappet follows its keys again: the last frame is at rest, 21 mm.
  assert.ok(Math.abs(lengths.at(-1)! - 21) < 1e-6, JSON.stringify(lengths));
  // A key between frames is reported on the frame after it, not on frame 1.
  const between = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 0.3, line: 3, set: { Tappet: 14 } }] }, seated.assembly, poseOf, meshParts);
  assert.ok(!("issues" in between));
  const held = between.warnings.find((row) => row.reason.startsWith("Valve spring is solid at"));
  assert.ok(held && held.firstFrame === 3 && held.timeS === 0.3 && held.line === 3, JSON.stringify(between.warnings));
  // Seats already closer than the stop where the animation starts: there is nothing to clamp back to, so it is refused.
  const squeezed: Assembly = { ...seated.assembly, members: seated.assembly.members.map((row) => (row.object === "valve" && row.joint?.kind === "slide" ? { ...row, joint: { ...row.joint, travel: 13 }, offset: [0, 0, 16] } : row)) };
  const refused = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 13 } }, { t: 1, set: { Tappet: 0 } }] }, squeezed, poseOf, meshParts);
  assert.ok("issues" in refused && refused.issues.some((row) => /^Valve spring is solid at 9\.00 mm, and its seats stand .* mm apart where the animation starts\.$/.test(row.reason)), JSON.stringify(refused));
}

// 22. The shared bisection for a move that is not one joint's turn (a ball drag, the Move tool, Reach, an animation
// frame): the share of the move kept is the last one every spring allows.
{
  const moveAt = (t: number) => { const moved = trainTurn(seated.assembly, "tappet", 15 * t, { poseOf, names }); return "reason" in moved ? null : moved.assembly; };
  const clampedMove = clampSpringMove(seated.assembly, moveAt, poseOf, springOf);
  assert.ok("fraction" in clampedMove, JSON.stringify(clampedMove));
  const stop = springStopLength(valveSpring);
  assert.ok(Math.abs(clampedMove.fraction - (21 - stop) / 15) < 1e-4, String(clampedMove.fraction));
  assert.equal(clampedMove.stoppedBy?.spring, "spring");
  assert.ok(Math.abs(clampedMove.springs[0]!.seatDistance - stop) < 1e-3);
  // A move the spring allows is kept whole; a move from a pose already past the stop is refused, not clamped.
  const whole = clampSpringMove(seated.assembly, (t) => moveAt(t * 0.4), poseOf, springOf);
  assert.ok("fraction" in whole && whole.fraction === 1 && !whole.stoppedBy);
  const fromBelow = trainTurn(seated.assembly, "tappet", 13, { poseOf, names, separate: new Set(["tappet"]) });
  assert.ok(!("reason" in fromBelow));
  const below = { ...fromBelow.assembly, springs: seated.assembly.springs };
  assert.ok("blockedAtStart" in clampSpringMove(below, (t) => (t === 0 ? below : moveAt(1)), poseOf, springOf));
  // Only the springs a move touched are reported: a spring whose seats stood still is left out.
  assert.deepEqual(touchedSprings(seated.assembly, solveSprings(seated.assembly, poseOf, springOf).springs, poseOf, springOf), []);
  assert.equal(touchedSprings(seated.assembly, clampedMove.springs, poseOf, springOf).length, 1);
}

// 23. A slide typed past the stop and out the other side (limits wide enough, Travel 45: the retainer's seat would end
// 24 mm on the far side of the block's) is stopped at the stop, though the end of the move is clear of it; and so is an
// animation key that does it in one frame step.
{
  const wide: Assembly = { ...seated.assembly, members: seated.assembly.members.map((row) => (row.joint?.kind === "slide" ? { ...row, joint: { ...row.joint, min: -10, max: 60 } } : row)) };
  const typed = trainTurn(wide, "tappet", 45, { poseOf, names });
  assert.ok(!("reason" in typed));
  assert.ok(!solveSprings(typed.assembly, poseOf, springOf).blocked, "the end of the move is clear of the stop");
  const stopped = followSpringsTurn(wide, typed, "tappet", 45, { poseOf, names }, springOf);
  assert.equal(stopped.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
  assert.ok(Math.abs(stopped.springs[0]!.seatDistance - springStopLength(valveSpring)) < 1e-3);
  const fast = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 0.25, line: 4, set: { Tappet: 45 } }] }, wide, poseOf, meshParts);
  assert.ok(!("issues" in fast), JSON.stringify("issues" in fast ? fast.issues : ""));
  const lengths = fast.frames.map((frame) => frame.springs!.get("spring")!.length);
  assert.ok(Math.abs(lengths.at(-1)! - springStopLength(valveSpring)) < 1e-3, JSON.stringify(lengths));
  assert.deepEqual(fast.keys[1]!.clamped, ["Valve spring"]);
  assert.ok(fast.warnings.some((row) => row.reason === "Valve spring is solid at 9.00 mm from frame 2: Tappet stops at 12.00 mm." && row.line === 4), JSON.stringify(fast.warnings));
}

// 24. Two keyed joints, only one of which moves the spring's seats: the valve's tappet is held at the stop, the fan
// beside it takes its whole step, its key is not marked, and the warning names only the tappet.
{
  const withFan: Assembly = { ...seated.assembly, members: [...seated.assembly.members, { object: "fan", parent: "block", offset: [40, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -360, max: 360 } }] };
  const fanParts = [...meshParts, { object: "fan", name: "Fan", positions: box(10, 2, 2, [5, 0, 1]) }];
  const played = sampleAnimation({ fps: 10, keys: [{ t: 0, set: { Tappet: 0, Fan: 0 } }, { t: 1, line: 6, set: { Tappet: 15, Fan: 90 } }] }, withFan, poseOf, fanParts);
  assert.ok(!("issues" in played), JSON.stringify("issues" in played ? played.issues : ""));
  const fanAt = played.frames.map((frame) => jointAt(frame.assembly.members.find((row) => row.object === "fan")!.joint));
  assert.ok(fanAt.every((angle, i) => Math.abs(angle - 9 * i) < 1e-6), JSON.stringify(fanAt));
  const tappetAt = played.frames.map((frame) => jointAt(frame.assembly.members.find((row) => row.object === "tappet")!.joint));
  assert.ok(Math.abs(tappetAt.at(-1)! - (21 - springStopLength(valveSpring))) < 1e-3, JSON.stringify(tappetAt));
  assert.deepEqual(played.keys[1]!.clamped, ["Valve spring"]);
  const stop = played.warnings.find((row) => row.reason.startsWith("Valve spring is solid at 9.00 mm from frame"));
  assert.ok(stop && /: Tappet stops at 12\.00 mm\.$/.test(stop.reason) && !stop.reason.includes("Fan"), JSON.stringify(played.warnings));
}

// 25. A seat part is not exempt as a whole: a retainer whose body reaches down through the spring's top coils (deeper
// than half the wire) is a crossing, while its seat face resting on the ground end is not.
{
  const deep = meshParts.map((part) => (part.object === "retainer" ? { ...part, positions: box(18, 18, 14, [0, 0, -3]) } : part));
  const played = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 1, set: { Tappet: 5 } }] }, seated.assembly, poseOf, deep);
  assert.ok(!("issues" in played));
  assert.ok(played.warnings.some((row) => row.pair?.includes("Valve spring") && row.pair.includes("Retainer")), JSON.stringify(played.warnings));
}

console.log("all pose-springs unit tests passed");

// The edge lines a seated spring is drawn with (Pose view, SPRING_CREASE_DEG): only its real edges, the ground ends'
// rims on the two end planes and the wire's end faces, never the facets along its wire, which a part's 30 degree angle
// drew as stripes (the fine mesh turns 30 degrees around the wire, the drag mesh 45).
{
  const params = mustSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 });
  for (const [what, options, around] of [["fine", {}, 12], ["drag", { perTurn: 24, aroundWire: 8 }, 8]] as const) {
    const tube = springMesh(params, 21, options);
    const lines = sharpEdges(tube, SPRING_CREASE_DEG);
    let rim = 0, other = 0;
    const onEnd = (z: number) => Math.abs(z) < 1e-3 || Math.abs(z - 21) < 1e-3;
    for (let i = 0; i < lines.length; i += 6) if (onEnd(lines[i + 2]!) && onEnd(lines[i + 5]!)) rim += 1; else other += 1;
    assert.ok(rim > 0 && other <= 2 * around, `${what}: ${rim} rim segments, ${other} others`);
    assert.ok(sharpEdges(tube, 30).length / 6 > 10 * (rim + other), `${what}: a part's angle stripes the wire`);
  }
}
