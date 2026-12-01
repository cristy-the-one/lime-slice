/**
 * Unit tests for seated compression springs: solve, solid-height clamp, free gap,
 * twist-free tilt, keying refusal, and save/reopen via readAssemblies (docs/plan-spring.md M3).
 */
import assert from "node:assert/strict";
import { readAssemblies, solveAssembly, type Assembly } from "./assembly.ts";
import { trainTurn } from "./gear-train.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { resolveSpring, type SpringParams } from "./model-spring.ts";
import { newTree } from "./model-tree.ts";
import { sampleAnimation, type AnimationPart, type PoseAnimation } from "./pose-anim.ts";
import {
  followSpringsTurn,
  removeSpringSeats,
  seatSpring,
  seatTiltDeg,
  seatTiltWarning,
  solveSprings,
  springKeyRefusals,
  springMeshForLength,
  springNote,
  springParamsOfTree,
  springReply,
} from "./pose-springs.ts";
import { boundsOf } from "./mesh-place.ts";

function boxMesh(dx: number, dy: number, dz: number, z0 = 0): Float32Array {
  const hx = dx / 2, hy = dy / 2;
  const v = [
    [-hx, -hy, z0], [hx, -hy, z0], [hx, hy, z0], [-hx, hy, z0],
    [-hx, -hy, z0 + dz], [hx, -hy, z0 + dz], [hx, hy, z0 + dz], [-hx, hy, z0 + dz],
  ] as const;
  const tris = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
    [1, 2, 6], [1, 6, 5], [3, 0, 4], [3, 4, 7],
  ] as const;
  const out = new Float32Array(tris.length * 9);
  let o = 0;
  for (const [a, b, c] of tris) {
    out.set(v[a], o); o += 3;
    out.set(v[b], o); o += 3;
    out.set(v[c], o); o += 3;
  }
  return out;
}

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
assert.ok("issues" in animSample && animSample.issues.some((i) => i.reason === "Valve spring follows its seats: key Tappet."), JSON.stringify(animSample));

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

// 15. M4: seatTiltDeg & seatTiltWarning (> 3° warns, <= 3° is quiet)
{
  assert.ok(seatTiltDeg([0, 0, 1], [0, 0, 1]) < 1e-6);
  assert.ok(seatTiltDeg([0, 0, 1], [0, 0, -1]) < 1e-6);
  assert.equal(seatTiltWarning("Valve spring", "Block", [0, 0, 1], [0, Math.sin((2 * Math.PI) / 180), Math.cos((2 * Math.PI) / 180)]), null);
  const tilted = seatTiltWarning("Valve spring", "Block", [0, 0, 1], [0, Math.sin((5 * Math.PI) / 180), Math.cos((5 * Math.PI) / 180)]);
  assert.ok(tilted && tilted.includes("Valve spring leans 5.0° on Block: a real spring bows."), `got ${tilted}`);
}

// 16. M4: springMeshForLength caches by 0.01 mm length and builds exact height
{
  const cache = new Map<string, Float32Array>();
  const m1 = springMeshForLength(valveSpring, 21.0, cache);
  const m2 = springMeshForLength(valveSpring, 21.003, cache);
  assert.equal(m1, m2, "0.01 mm rounded lengths reuse the same Float32Array");
  const b = boundsOf(m1);
  assert.ok(Math.abs((b.max[2] - b.min[2]) - 21.0) < 0.05, `expected height ~21, got ${b.max[2] - b.min[2]}`);
}

// 17. M4: sampleAnimation with seated spring solves per frame, updates mesh & crossing checks, warns below min, refuses solid
{
  const blockMesh = boxMesh(40, 40, 10, 0); // z = 0..10 (seat at z=10)
  const retainerMesh = boxMesh(30, 30, 4, 2); // z = 2..6 (bottom seat face at z=2 -> world z=31 at travel=0)
  const springFreeMesh = springMeshForLength(valveSpring, 24);
  const animParts: AnimationPart[] = [
    { object: "block", name: "Block", positions: blockMesh },
    { object: "valve", name: "Valve", positions: boxMesh(6, 6, 4) },
    { object: "retainer", name: "Retainer", positions: retainerMesh },
    { object: "tappet", name: "Tappet", positions: boxMesh(6, 6, 4) },
    { object: "spring", name: "Valve spring", positions: springFreeMesh, spring: valveSpring },
  ];
  // Key tappet from 0 -> 11.7 mm (spring goes from 21.00 mm down to 9.30 mm, below minLength 9.54 mm, above solidHeight 9.00 mm)
  const anim: PoseAnimation = {
    fps: 10,
    keys: [
      { t: 0, set: { Tappet: 0 } },
      { t: 0.5, set: { Tappet: 11.7 } },
    ],
  };
  const sampled = sampleAnimation(anim, seated.assembly, poseOf, animParts);
  assert.ok(!("issues" in sampled), JSON.stringify(sampled));
  if (!("issues" in sampled)) {
    assert.equal(sampled.frames.length, 6);
    const first = sampled.frames[0]!.springs?.get("spring");
    const last = sampled.frames[5]!.springs?.get("spring");
    assert.ok(first && Math.abs(first.length - 21.0) < 0.02);
    assert.ok(last && Math.abs(last.length - 9.3) < 0.02);
    const lastBox = boundsOf(last!.mesh);
    assert.ok(Math.abs((lastBox.max[2] - lastBox.min[2]) - 9.3) < 0.1, `expected compressed mesh height ~9.3, got ${lastBox.max[2] - lastBox.min[2]}`);
    assert.ok(sampled.springs?.length === 1);
    assert.equal(sampled.springs![0]!.shortestFrame, 6);
    assert.ok(
      sampled.warnings.some((w) => w.reason === "Valve spring closes to 9.30 mm at frame 6, under its minimum working length 9.54 mm."),
      `missing below-min warning: ${JSON.stringify(sampled.warnings)}`,
    );
    // Compressed spring stays clear of Retainer (no false crossing from 24 mm free mesh)
    assert.equal(
      sampled.warnings.some((w) => w.pair?.includes("Valve spring") && w.pair?.includes("Retainer")),
      false,
      `unexpected crossing: ${JSON.stringify(sampled.warnings)}`,
    );
  }

  // Compressing past solid height (travel=13 -> seatDist=8 < 9.00 mm) is refused cleanly
  const tooFar: PoseAnimation = {
    fps: 10,
    keys: [
      { t: 0, set: { Tappet: 0 } },
      { t: 0.2, set: { Tappet: 13 } },
    ],
  };
  const refused = sampleAnimation(tooFar, seated.assembly, poseOf, animParts);
  assert.ok("issues" in refused, JSON.stringify(refused));
  if ("issues" in refused) {
    assert.ok(refused.issues.some((i) => i.reason.includes("Valve spring is solid at 9.00 mm")));
  }
}

console.log("all pose-springs unit tests passed");
