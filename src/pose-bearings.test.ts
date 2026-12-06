/**
 * Unit tests for seated ball bearings (docs/plan-bearings.md §8 M3, §3 B5, §6):
 *  1. Save/reopen round trip and drop rules in `readAssemblies` (written first).
 *  2. Inner angle from poses vs from a coaxial hinge (same housing, including reversed axis & multi-turn).
 *  3. Unwrap across ±180° over many turns (no jump, cage angle `(1−γ)/2·θ` continuous, ball spin from B4).
 *  4. Axis misalignment line thresholds: 0.9° vs 1.1°, and 0.04 mm vs 0.06 mm.
 *  5. Make-the-hinge assist when `inner` has no joint.
 *  6. §6 Q4 refusals word for word.
 */
import assert from "node:assert/strict";
import { readAssemblies, withBearings, type Assembly, type Member } from "./assembly.ts";
import { IDENTITY_POSE, type Affine } from "./model-space.ts";
import { eulerOrient } from "./mesh-place.ts";
import { newTree } from "./model-tree.ts";
import {
  BEARING_FRICTION_MU,
  bearingKinematics,
  defaultBearingFrictionMu,
  resolveBearing,
} from "./model-bearing.ts";
import { sampleAnimation } from "./pose-anim.ts";
import { PosePlayback } from "./pose-playback.ts";
import { buildSpinAnimation, spinBearingAnglesAt, spinBearingPeriods } from "./pose-spin.ts";
import {
  bearingAxisMisalignment,
  bearingParamsOfTree,
  makeBearingHingeOffer,
  relativeBearingAngleDeg,
  removeBearingSeat,
  seatBearing,
  solveBearings,
  solveBearingSeat,
  unwrapAngleDeg,
  type BearingUnwrapState,
  type SolvedBearing,
} from "./pose-bearings.ts";

function makeBearingTree(nominal = "608") {
  return newTree(
    `b-${nominal}`,
    {
      kind: "primitive",
      solid: {
        primitive: "part",
        partKind: "bearing",
        nominal,
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
      },
    },
    `Bearing ${nominal}`,
    null,
  );
}

function makeBoxTree() {
  return newTree(
    "box",
    {
      kind: "primitive",
      solid: {
        primitive: "box",
        origin: [0, 0, 0],
        size: [40, 40, 20],
        radius: 0,
        height: 0,
        turn: [0, 0, 0],
      },
    },
    "Box",
    null,
  );
}

function poseRotZ(deg: number, t: [number, number, number] = [0, 0, 0]): Affine {
  return { m: eulerOrient(0, 0, deg), t };
}

function poseEuler(rx: number, ry: number, rz: number, t: [number, number, number] = [0, 0, 0]): Affine {
  return { m: eulerOrient(rx, ry, rz), t };
}

function mulM3(a: Affine["m"], b: Affine["m"]): Affine["m"] {
  return [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => a[3 * r]! * b[c]! + a[3 * r + 1]! * b[3 + c]! + a[3 * r + 2]! * b[6 + c]!)) as unknown as Affine["m"];
}

const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);
const kin608 = bearingKinematics(p608);

// 1. Round trip & drop rules in `readAssemblies`.
{
  const housing: Member = { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const bearing: Member = { object: "b608", parent: "housing", offset: [0, 0, 5], turn: [0, 0, 0] };
  const shaft: Member = {
    object: "shaft",
    parent: "housing",
    offset: [0, 0, 0],
    turn: [0, 0, 0],
    joint: { kind: "hinge", pivot: [0, 0, 8.5], axis: [0, 0, 1], angle: 0 },
  };
  const wheel: Member = { object: "wheel", parent: "housing", offset: [20, 0, 0], turn: [0, 0, 0] };

  const objects = [
    { id: "housing", modelPose: IDENTITY_POSE, tree: makeBoxTree() },
    { id: "b608", modelPose: IDENTITY_POSE, tree: makeBearingTree("608") },
    { id: "shaft", modelPose: IDENTITY_POSE, tree: makeBoxTree() },
    { id: "wheel", modelPose: IDENTITY_POSE, tree: makeBoxTree() },
  ];

  const asm: Assembly = withBearings(
    { id: "asm_1", name: "Spindle", members: [housing, bearing, shaft, wheel] },
    [{ id: "brg_1", bearing: "b608", inner: "shaft" }],
  );

  // Round trip through JSON (save & reopen): keeps identical seat.
  const reopened = readAssemblies(JSON.parse(JSON.stringify([asm])), objects);
  assert.equal(reopened.length, 1);
  assert.deepEqual(reopened[0]!.bearings, [{ id: "brg_1", bearing: "b608", inner: "shaft" }]);

  // Dropped row: inner member gone -> dropped, and stays dropped after re-saving.
  const withoutShaft = readAssemblies(
    JSON.parse(JSON.stringify([asm])),
    objects.filter((o) => o.id !== "shaft"),
  );
  assert.equal(withoutShaft[0]!.bearings, undefined);
  const resaved = readAssemblies(JSON.parse(JSON.stringify(withoutShaft)), objects);
  assert.equal(resaved[0]!.bearings, undefined);

  // Dropped row: bearing member gone -> dropped.
  const withoutBearing = readAssemblies(
    JSON.parse(JSON.stringify([asm])),
    objects.filter((o) => o.id !== "b608"),
  );
  assert.equal(withoutBearing[0]!.bearings, undefined);

  // Dropped row: bearing is not partKind "bearing" (wheel is a box) -> dropped.
  const notBearingAsm = withBearings(
    { id: "asm_1", name: "Spindle", members: [housing, bearing, shaft, wheel] },
    [{ id: "brg_bad", bearing: "wheel", inner: "shaft" }],
  );
  assert.equal(readAssemblies(JSON.parse(JSON.stringify([notBearingAsm])), objects)[0]!.bearings, undefined);

  // Dropped row: bearing === inner -> dropped.
  const selfAsm = withBearings(
    { id: "asm_1", name: "Spindle", members: [housing, bearing, shaft] },
    [{ id: "brg_self", bearing: "b608", inner: "b608" }],
  );
  assert.equal(readAssemblies(JSON.parse(JSON.stringify([selfAsm])), objects)[0]!.bearings, undefined);

  // Dropped row: bearing has a joint -> dropped.
  const jointedBearing: Member = {
    ...bearing,
    joint: { kind: "hinge", pivot: [0, 0, 8.5], axis: [0, 0, 1], angle: 0 },
  };
  const jointedAsm = withBearings(
    { id: "asm_1", name: "Spindle", members: [housing, jointedBearing, shaft] },
    [{ id: "brg_j", bearing: "b608", inner: "shaft" }],
  );
  assert.equal(readAssemblies(JSON.parse(JSON.stringify([jointedAsm])), objects)[0]!.bearings, undefined);

  // frictionMu round-trip & drop rules in readAssemblies (valid [0, 0.05] kept; invalid dropped).
  for (const goodMu of [0, 0.004, 0.05]) {
    const muAsm = withBearings(
      { id: "asm_1", name: "Spindle", members: [housing, bearing, shaft] },
      [{ id: "brg_1", bearing: "b608", inner: "shaft", frictionMu: goodMu }],
    );
    const readMu = readAssemblies(JSON.parse(JSON.stringify([muAsm])), objects);
    assert.deepEqual(readMu[0]!.bearings, [{ id: "brg_1", bearing: "b608", inner: "shaft", frictionMu: goodMu }]);
  }
  for (const badMu of [-0.001, 0.051, NaN, Infinity, "0.002" as unknown as number]) {
    const rawAsm = {
      id: "asm_1",
      name: "Spindle",
      members: [housing, bearing, shaft],
      bearings: [{ id: "brg_1", bearing: "b608", inner: "shaft", frictionMu: badMu }],
    };
    const readBad = readAssemblies([rawAsm], objects);
    assert.deepEqual(readBad[0]!.bearings, [{ id: "brg_1", bearing: "b608", inner: "shaft" }]);
  }

  // Default μb table by rolling kind and cage (SKF constant-coefficient estimates).
  assert.equal(defaultBearingFrictionMu({ rolling: "ball", cage: true }), BEARING_FRICTION_MU.ball);
  assert.equal(defaultBearingFrictionMu({ rolling: "ball", cage: true }), 0.0015);
  assert.equal(defaultBearingFrictionMu({ rolling: "roller", cage: true }), 0.0011);
  assert.equal(defaultBearingFrictionMu({ rolling: "roller", cage: false }), 0.0020);
  assert.equal(defaultBearingFrictionMu({ rolling: "needle", cage: true }), 0.0025);
}

// 2. Inner angle from poses vs from a coaxial hinge.
{
  // Direct relative angle from poses (bearing rotated by 30° about Y, inner rotated by 45° about bearing +Z).
  const bearingPose = poseEuler(0, 30, 0, [10, 20, 5]);
  const innerPose = {
    m: (() => {
      // bearingPose.m * Rz(45°)
      const a = bearingPose.m;
      const b = eulerOrient(0, 0, 45);
      return [
        a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
        a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
        a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
        a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
        a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
        a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
        a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
        a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
        a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
      ] as Affine["m"];
    })(),
    t: [10, 20, 5] as [number, number, number],
  };
  assert.ok(Math.abs(relativeBearingAngleDeg(bearingPose, innerPose) - 45) < 1e-6);

  // Coaxial hinge on same housing: uses hinge's typed unwrapped angle (720° + 45° = 765°) directly, even without unwrap history!
  const asmCoaxial: Assembly = withBearings(
    {
      id: "asm_1",
      name: "Spindle",
      members: [
        { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "b608", parent: "housing", offset: [0, 0, 5], turn: [0, 0, 0] },
        {
          object: "shaft",
          parent: "housing",
          offset: [0, 0, 0],
          turn: [0, 0, 0],
          joint: { kind: "hinge", pivot: [0, 0, 8.5], axis: [0, 0, 1], angle: 765 },
        },
      ],
    },
    [{ id: "brg_1", bearing: "b608", inner: "shaft" }],
  );
  const solvedCoaxial = solveBearings(
    asmCoaxial,
    () => IDENTITY_POSE,
    (id) => (id === "b608" ? p608 : null),
    (id) => id,
  );
  assert.equal(solvedCoaxial.length, 1);
  assert.equal(solvedCoaxial[0]!.fromCoaxialHinge, true);
  assert.equal(solvedCoaxial[0]!.innerAngleDeg, 765);
  assert.ok(Math.abs(solvedCoaxial[0]!.cageAngleDeg - kin608.cageRatioInner * 765) < 1e-9);
  assert.ok(Math.abs(solvedCoaxial[0]!.ballSpinDeg - -kin608.ballSpinRatio * 765) < 1e-9);
  assert.equal(solvedCoaxial[0]!.axisLine, null);
  assert.equal(solvedCoaxial[0]!.makeHinge, null);

  // Reversed coaxial hinge axis [0, 0, -1]: sign flips relative to bearing +Z.
  const asmReversed: Assembly = {
    ...asmCoaxial,
    members: asmCoaxial.members.map((m) =>
      m.object === "shaft" ? { ...m, joint: { kind: "hinge", pivot: [0, 0, 8.5], axis: [0, 0, -1], angle: 90 } } : m,
    ),
  };
  const solvedReversed = solveBearings(
    asmReversed,
    () => IDENTITY_POSE,
    (id) => (id === "b608" ? p608 : null),
    (id) => id,
  );
  assert.equal(solvedReversed[0]!.fromCoaxialHinge, true);
  assert.equal(solvedReversed[0]!.innerAngleDeg, -90);

  // Non-coaxial (inner driven by parent carrier instead of own coaxial hinge): uses pose angle.
  const asmCarrier: Assembly = withBearings(
    {
      id: "asm_2",
      name: "Carrier",
      members: [
        { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "b608", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
        {
          object: "carrier",
          parent: "housing",
          offset: [0, 0, 0],
          turn: [0, 0, 60],
          joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 60 },
        },
        { object: "shaft", parent: "carrier", offset: [0, 0, 0], turn: [0, 0, 0] },
      ],
    },
    [{ id: "brg_1", bearing: "b608", inner: "shaft" }],
  );
  const solvedCarrier = solveBearings(
    asmCarrier,
    () => IDENTITY_POSE,
    (id) => (id === "b608" ? p608 : null),
    (id) => id,
  );
  assert.equal(solvedCarrier[0]!.fromCoaxialHinge, false);
  assert.ok(Math.abs(solvedCarrier[0]!.innerAngleDeg - 60) < 1e-6);
}

// 3. Unwrap across ±180° over many turns: no jump, cage angle continuous.
{
  const unwrap: BearingUnwrapState = new Map();
  const seat = { id: "brg_u", bearing: "b608", inner: "shaft" };
  const asm: Assembly = withBearings(
    {
      id: "asm_u",
      name: "Unwrap",
      members: [
        { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "b608", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "shaft", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
      ],
    },
    [seat],
  );

  // Step forward +20° for 5 full turns (0° -> 1800°), then backward -20° down to -720°.
  const step = 20;
  let prevInner: number | null = null;
  let prevCage: number | null = null;
  for (let deg = 0; deg <= 1800; deg += step) {
    const poses = new Map<string, Affine>([
      ["housing", IDENTITY_POSE],
      ["b608", IDENTITY_POSE],
      ["shaft", poseRotZ(deg)],
    ]);
    const solved = solveBearingSeat(asm, seat, poses, p608, (id) => id, unwrap);
    assert.equal(solved.fromCoaxialHinge, false);
    assert.ok(Math.abs(solved.innerAngleDeg - deg) < 1e-6, `at ${deg}°, got ${solved.innerAngleDeg}`);
    if (prevInner !== null && prevCage !== null) {
      assert.ok(Math.abs(solved.innerAngleDeg - prevInner - step) < 1e-6, "inner angle jumped");
      const expectedCageStep = kin608.cageRatioInner * step;
      assert.ok(Math.abs(solved.cageAngleDeg - prevCage - expectedCageStep) < 1e-6, "cage angle jumped");
    }
    prevInner = solved.innerAngleDeg;
    prevCage = solved.cageAngleDeg;
  }
  for (let deg = 1800 - step; deg >= -720; deg -= step) {
    const poses = new Map<string, Affine>([
      ["housing", IDENTITY_POSE],
      ["b608", IDENTITY_POSE],
      ["shaft", poseRotZ(deg)],
    ]);
    const solved = solveBearingSeat(asm, seat, poses, p608, (id) => id, unwrap);
    assert.ok(Math.abs(solved.innerAngleDeg - deg) < 1e-6, `reverse at ${deg}°, got ${solved.innerAngleDeg}`);
    assert.ok(Math.abs(solved.innerAngleDeg - prevInner! + step) < 1e-6, "reverse inner angle jumped");
    assert.ok(Math.abs(solved.cageAngleDeg - prevCage! + kin608.cageRatioInner * step) < 1e-6, "reverse cage angle jumped");
    prevInner = solved.innerAngleDeg;
    prevCage = solved.cageAngleDeg;
  }
  // Direct unwrapAngleDeg boundary check across +179° -> -179°.
  assert.ok(Math.abs(unwrapAngleDeg(-179, 179) - 181) < 1e-9);
  assert.ok(Math.abs(unwrapAngleDeg(179, -179) - -181) < 1e-9);
}

// 4. Axis misalignment line: 0.9° vs 1.1°, and 0.04 mm vs 0.06 mm.
{
  const bearingPose = IDENTITY_POSE;
  const innerPose = IDENTITY_POSE;
  const axisAtTilt = (deg: number): [number, number, number] => {
    const rad = (deg * Math.PI) / 180;
    return [Math.sin(rad), 0, Math.cos(rad)];
  };

  const tilt09 = bearingAxisMisalignment(
    bearingPose,
    p608.width,
    innerPose,
    { pivot: [0, 0, p608.width * 0.5], axis: axisAtTilt(0.9) },
    "Bearing 608",
    "Shaft",
  );
  assert.ok(Math.abs(tilt09.tiltDeg - 0.9) < 1e-6);
  assert.equal(tilt09.axisLine, null);

  const tilt11 = bearingAxisMisalignment(
    bearingPose,
    p608.width,
    innerPose,
    { pivot: [0, 0, p608.width * 0.5], axis: axisAtTilt(1.1) },
    "Bearing 608",
    "Shaft",
  );
  assert.ok(Math.abs(tilt11.tiltDeg - 1.1) < 1e-6);
  assert.equal(tilt11.axisLine, "Shaft turns 1.1° off Bearing 608's axis.");

  const tilt3 = bearingAxisMisalignment(
    bearingPose,
    p608.width,
    innerPose,
    { pivot: [0, 0, p608.width * 0.5], axis: axisAtTilt(3) },
    "Bearing 608",
    "The shaft",
  );
  assert.equal(tilt3.axisLine, "The shaft turns 3° off Bearing 608's axis.");

  const off04 = bearingAxisMisalignment(
    bearingPose,
    p608.width,
    innerPose,
    { pivot: [0.04, 0, p608.width * 0.5], axis: [0, 0, 1] },
    "Bearing 608",
    "Shaft",
  );
  assert.ok(Math.abs(off04.offsetMm - 0.04) < 1e-6);
  assert.equal(off04.axisLine, null);

  const off06 = bearingAxisMisalignment(
    bearingPose,
    p608.width,
    innerPose,
    { pivot: [0.06, 0, p608.width * 0.5], axis: [0, 0, 1] },
    "Bearing 608",
    "Shaft",
  );
  assert.ok(Math.abs(off06.offsetMm - 0.06) < 1e-6);
  assert.equal(off06.axisLine, "Shaft's hinge sits 0.06 mm off Bearing 608's axis.");
}

// 5. Make-the-hinge assist when `inner` has no joint.
{
  const bearingPose = poseEuler(0, 90, 0, [10, 5, 2]);
  const innerPose = poseEuler(0, 0, 0, [10, 5, 2]);
  const offer = makeBearingHingeOffer(bearingPose, p608.width, "shaft_1", innerPose);
  assert.equal(offer.tool, "model_place");
  assert.equal(offer.input.object, "shaft_1");
  assert.equal(offer.input.joint.kind, "hinge");
  // Bearing +Z rotated +90° around Y points along +X; centre is at bearing +Z * width/2 = (+3.5, 0, 0) from bearing origin.
  assert.ok(Math.abs(offer.input.joint.pivot[0] - 3.5) < 1e-4);
  assert.ok(Math.abs(offer.input.joint.pivot[1]) < 1e-4);
  assert.ok(Math.abs(offer.input.joint.pivot[2]) < 1e-4);
  assert.ok(Math.abs(offer.input.joint.axis[0] - 1) < 1e-6);
  assert.ok(Math.abs(offer.input.joint.axis[1]) < 1e-6);
  assert.ok(Math.abs(offer.input.joint.axis[2]) < 1e-6);
  // Checking that applying this hinge yields 0° tilt and 0 mm offset:
  const check = bearingAxisMisalignment(bearingPose, p608.width, innerPose, offer.input.joint, "Bearing 608", "Shaft");
  assert.ok(check.tiltDeg < 1e-4);
  assert.ok(check.offsetMm < 1e-4);
  assert.equal(check.axisLine, null);
}

// 6. §6 Q4 refusals word for word, and bearingParamsOfTree.
{
  assert.ok(bearingParamsOfTree(makeBearingTree("608")) !== null);
  assert.equal(bearingParamsOfTree(makeBoxTree()), null);

  const asm: Assembly = {
    id: "asm_1",
    name: "Spindle",
    members: [
      { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "b608", parent: "housing", offset: [0, 0, 5], turn: [0, 0, 0] },
      { object: "b608_hinged", parent: "housing", offset: [0, 0, 15], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } },
      { object: "shaft", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "wheel", parent: "housing", offset: [20, 0, 0], turn: [0, 0, 0] },
    ],
  };
  const bearingOf = (id: string) => (id === "b608" || id === "b608_hinged" || id === "b608_free" ? p608 : null);
  const names = (id: string) =>
    ({
      housing: "Housing",
      b608: "Bearing 608",
      b608_hinged: "Bearing 608",
      b608_free: "Bearing 608",
      shaft: "Shaft",
      wheel: "Wheel",
      stray: "Stray shaft",
    })[id] ?? id;

  const r1 = seatBearing([asm], { bearing: "wheel", inner: "shaft" }, bearingOf, names, () => IDENTITY_POSE);
  assert.ok("reason" in r1);
  assert.equal(r1.reason, "Wheel is not a bearing: make one with New solid → Part → Ball bearing.");

  const r2 = seatBearing([asm], { bearing: "b608_hinged", inner: "shaft" }, bearingOf, names, () => IDENTITY_POSE);
  assert.ok("reason" in r2);
  assert.equal(r2.reason, "Bearing 608 turns on a hinge: a seated bearing sits in its housing with no joint.");

  const r3 = seatBearing([asm], { bearing: "b608_free", inner: "shaft" }, bearingOf, names, () => IDENTITY_POSE);
  assert.ok("reason" in r3);
  assert.equal(r3.reason, "Link the bearing to its housing first.");

  const r4 = seatBearing([asm], { bearing: "b608", inner: "stray" }, bearingOf, names, () => IDENTITY_POSE);
  assert.ok("reason" in r4);
  assert.equal(r4.reason, "Stray shaft is not in Spindle: link it to the same assembly first.");

  // Seat & remove return new Assembly instances without mutating `asm`.
  const seated = seatBearing([asm], { bearing: "b608", inner: "shaft" }, bearingOf, names, () => IDENTITY_POSE);
  assert.ok(!("reason" in seated));
  assert.equal(asm.bearings, undefined);
  assert.equal(seated.assembly.bearings?.length, 1);
  assert.ok(seated.solved.makeHinge !== null);

  const removed = removeBearingSeat(seated.assembly, "b608", names);
  assert.ok(!("reason" in removed));
  assert.equal(removed.assembly.bearings, undefined);
  assert.equal(seated.assembly.bearings?.length, 1);
}

// 7. M4 Spin continuity across two loop restarts (spun shaft + seat on a gear coupled at -0.5):
//    every frame-to-frame cage step is within 1e-6 of the steady step (zero jump on wrap).
{
  const asm: Assembly = withBearings(
    {
      id: "asm_spin",
      name: "SpinTrain",
      members: [
        { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "b_shaft", parent: "housing", offset: [0, 0, 2], turn: [0, 0, 0] },
        { object: "b_gear", parent: "housing", offset: [25, 0, 2], turn: [0, 0, 0] },
        { object: "shaft", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 5.5], axis: [0, 0, 1], angle: 30 } },
        { object: "gear", parent: "housing", offset: [25, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 5.5], axis: [0, 0, 1], angle: 0 } },
      ],
      couplings: [{ driver: "shaft", driven: "gear", kind: "ratio", ratio: -0.5 }],
    },
    [
      { id: "brg_1", bearing: "b_shaft", inner: "shaft" },
      { id: "brg_2", bearing: "b_gear", inner: "gear" },
    ],
  );
  const bearingOf = (id: string) => (id === "b_shaft" || id === "b_gear" ? p608 : null);
  const parts = [
    { object: "housing", name: "Housing" },
    { object: "b_shaft", name: "Bearing shaft", bearing: p608 },
    { object: "b_gear", name: "Bearing gear", bearing: p608 },
    { object: "shaft", name: "Shaft" },
    { object: "gear", name: "Gear" },
  ];
  const spec = buildSpinAnimation(asm, "shaft", 60, parts);
  assert.ok(!("reason" in spec));
  const sampled = sampleAnimation(spec, asm, () => IDENTITY_POSE, parts, { interference: false });
  assert.ok(!("issues" in sampled));

  const periods = spinBearingPeriods(sampled);
  assert.ok(Math.abs((periods.get("b_shaft") ?? 0) - 360) < 1e-9);
  assert.ok(Math.abs((periods.get("b_gear") ?? 0) - -180) < 1e-9);

  const clock = new PosePlayback(sampled.frames.length, sampled.fps);
  clock.loop = true;
  clock.play(0);
  const periodFrames = sampled.frames.length - 1;
  const steadyShaftCageStep = kin608.cageRatioInner * (360 / periodFrames);
  const steadyGearCageStep = kin608.cageRatioInner * (-180 / periodFrames);

  let prevShaftCage: number | null = null;
  let prevGearCage: number | null = null;
  // Walk across 2.5 revolutions (crossing two loop restarts cleanly).
  const totalSteps = Math.floor(periodFrames * 2.5);
  for (let step = 0; step <= totalSteps; step++) {
    const tMs = (step * 1000) / sampled.fps + 0.001;
    const fIdx = clock.frame(tMs);
    const angles = spinBearingAnglesAt(sampled, fIdx, clock.cycles, bearingOf, periods);
    const sCage = angles.get("b_shaft")!.cageAngleDeg;
    const gCage = angles.get("b_gear")!.cageAngleDeg;
    if (prevShaftCage !== null && prevGearCage !== null) {
      assert.ok(Math.abs((sCage - prevShaftCage) - steadyShaftCageStep) < 1e-6, `shaft step ${step}: ${sCage - prevShaftCage} vs ${steadyShaftCageStep}`);
      assert.ok(Math.abs((gCage - prevGearCage) - steadyGearCageStep) < 1e-6, `gear step ${step}: ${gCage - prevGearCage} vs ${steadyGearCageStep}`);
    }
    prevShaftCage = sCage;
    prevGearCage = gCage;
  }
  assert.equal(clock.cycles, 2, "crossed two full loop restarts");
}

// R2: needle forms preserve form and length through Model history; an HK shaft drives its cage.
for (const nominal of ["HK0810", "RNA4900", "NA4900"]) {
  const params=resolveBearing({rolling:"needle",nominal,elementLength: nominal==="HK0810"?8:10});
  assert.ok(!("reason" in params));
  const tree=makeBearingTree(nominal);
  assert.equal(tree.root.kind,"primitive");
  if(tree.root.kind!=="primitive") throw new Error("primitive");
  tree.root.solid.rolling="needle";tree.root.solid.form=params.form;tree.root.solid.elementLength=params.elementLength;
  const restored=bearingParamsOfTree(tree);
  assert.equal(restored?.form,params.form);assert.equal(restored?.elementLength,params.elementLength);
  for(const angle of [90,190,370,765]) {
    const asm: Assembly=withBearings({id:"needle",name:"Needle spindle",members:[
      {object:"housing",parent:null,offset:[0,0,0],turn:[0,0,0]},
      {object:"bearing",parent:"housing",offset:[0,0,0],turn:[0,0,0]},
      {object:"shaft",parent:"housing",offset:[0,0,0],turn:[0,0,0],joint:{kind:"hinge",pivot:[0,0,params.width/2],axis:[0,0,1],angle}}
    ]},[{id:"needle-seat",bearing:"bearing",inner:"shaft"}]);
    const solved=solveBearings(asm,()=>IDENTITY_POSE,id=>id==="bearing"?params:null,id=>id);
    assert.equal(solved.length,1);assert.equal(solved[0]!.innerAngleDeg,angle);
    assert.ok(Math.abs(solved[0]!.cageAngleDeg-(1-params.elementDiameter/bearingKinematics(params).pitchDiameter)/2*angle)<1e-9);
  }
}

// 8. The angle is the turn about the bearing's own axis since it was seated, however the two parts were modelled.
{
  const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 1e-6, `${what}: got ${got}, want ${want}`);
  const bearingOf = (id: string) => (id === "b608" ? p608 : null);
  const name = (id: string) => id;
  const poseOf = () => IDENTITY_POSE;

  // Flipped axis: the turn about the bearing's +Z reads with its own sign, on any start angle.
  const flipped = (deg: number): Affine => ({ m: mulM3(eulerOrient(0, 0, deg), eulerOrient(180, 0, 0)), t: [0, 0, 0] });
  for (const deg of [0, 30, 90, -120]) near(relativeBearingAngleDeg(IDENTITY_POSE, flipped(deg)), deg, `flipped shaft at ${deg}°`);

  // Different parents: the bearing sits in the housing, the shaft on a carrier that turns on the bearing's axis. The
  // shaft is modelled along, against and across the bearing's axis, and turned some way when the bearing is seated.
  for (const turn of [[0, 0, 0], [0, 0, 70], [180, 0, 0], [180, 0, 40], [0, 180, 0], [0, 90, 0], [90, 0, 25]] as [number, number, number][]) {
    const at = (angle: number, bearings?: Assembly["bearings"]): Assembly => withBearings({
      id: "asm_p",
      name: "Parents",
      members: [
        { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "b608", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
        { object: "carrier", parent: "housing", offset: [0, 0, 0], turn: [0, 0, angle], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle } },
        { object: "shaft", parent: "carrier", offset: [0, 0, 0], turn },
      ],
    }, bearings);
    const unwrap: BearingUnwrapState = new Map();
    const seated = seatBearing([at(0)], { bearing: "b608", inner: "shaft" }, bearingOf, name, poseOf, unwrap);
    assert.ok(!("reason" in seated));
    near(seated.solved.innerAngleDeg, 0, `seated at rest, shaft turned ${turn}`);
    for (let deg = 15; deg <= 720; deg += 15) {
      const solved: SolvedBearing = solveBearings(at(deg, seated.assembly.bearings), poseOf, bearingOf, name, unwrap)[0]!;
      assert.equal(solved.fromCoaxialHinge, false);
      near(solved.innerAngleDeg, deg, `shaft turned ${turn}, carrier at ${deg}°`);
      near(solved.cageAngleDeg, kin608.cageRatioInner * deg, `cage, shaft turned ${turn}, carrier at ${deg}°`);
    }

    // The rest angle is saved with the seat, so a reopened project reads the same angle.
    const objects = ["housing", "b608", "carrier", "shaft"].map((id) => ({ id, modelPose: IDENTITY_POSE, tree: id === "b608" ? makeBearingTree("608") : makeBoxTree() }));
    const reopened = readAssemblies(JSON.parse(JSON.stringify([at(90, seated.assembly.bearings)])), objects);
    near(solveBearings(reopened[0]!, poseOf, bearingOf, name)[0]!.innerAngleDeg, 90, `reopened, shaft turned ${turn}`);

    // Seating again on the same shaft (a new friction value) keeps the angle: the balls do not jump.
    const again = seatBearing([at(90, seated.assembly.bearings)], { bearing: "b608", inner: "shaft", frictionMu: 0.004 }, bearingOf, name, poseOf);
    assert.ok(!("reason" in again));
    near(again.solved.innerAngleDeg, 90, `friction changed, shaft turned ${turn}`);
  }

  // Seated on another shaft, the bearing starts again at 0, whatever it had counted on the first.
  const two: Assembly = {
    id: "asm_two",
    name: "Two",
    members: [
      { object: "housing", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "b608", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "shaft", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "other", parent: "housing", offset: [0, 0, 0], turn: [0, 0, 50] },
    ],
  };
  const unwrap: BearingUnwrapState = new Map();
  const first = seatBearing([two], { bearing: "b608", inner: "shaft" }, bearingOf, name, poseOf, unwrap);
  assert.ok(!("reason" in first));
  unwrap.set(first.seat.id, 720);
  const moved = seatBearing([first.assembly], { bearing: "b608", inner: "other" }, bearingOf, name, poseOf, unwrap);
  assert.ok(!("reason" in moved));
  near(moved.solved.innerAngleDeg, 0, "seated on another shaft");

  // A damaged rest angle in a file is left out; the seat stays.
  const bad = readAssemblies([{ ...two, bearings: [{ id: "brg_1", bearing: "b608", inner: "shaft", restDeg: "40" }] }], ["housing", "b608", "shaft", "other"].map((id) => ({ id, modelPose: IDENTITY_POSE, tree: id === "b608" ? makeBearingTree("608") : makeBoxTree() })));
  assert.deepEqual(bad[0]!.bearings, [{ id: "brg_1", bearing: "b608", inner: "shaft" }]);
}

console.log("pose-bearings.test.ts: all passed");
