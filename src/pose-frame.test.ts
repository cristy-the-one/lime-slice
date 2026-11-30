/**
 * One solve for every goal of a frame (docs/plan-rig.md, R2).
 * Run: node --experimental-strip-types --no-warnings src/pose-frame.test.ts
 *
 * The mechanisms are built in this file. Nothing is loaded from a project.
 */
import { cpus } from "node:os";
import { jointAt, memberFields, solveAssembly, type Assembly, type Closure, type Member } from "./assembly.ts";
import { declareCoupling } from "./gear-train.ts";
import { applyPose, IDENTITY_POSE, relativePose, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { closureGapMm, solveLoops } from "./pose-loops.ts";
import { solvePose, turnHinge } from "./pose.ts";
import { solvePlanted, type Plant } from "./pose-plant.ts";
import { sampleAnimation, type AnimationPart } from "./pose-anim.ts";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
}
const poseGround = (id: string): Affine | undefined => id === "ground" || id === "frame" || id === "base" || id === "Body" ? IDENTITY_POSE : undefined;

function world(assembly: Assembly, member: string, at: Vec3): Vec3 {
  const pose = solveAssembly(assembly, poseGround).poses.get(member);
  if (!pose) throw new Error(`no pose for ${member}`);
  return applyPose(pose, at);
}
function angleOf(assembly: Assembly, id: string): number {
  return jointAt(assembly.members.find((member) => member.object === id)?.joint);
}
function turned(member: Member, angle: number): Member {
  if (angle === 0) return member;
  const next = turnHinge(member, angle);
  if ("reason" in next) throw new Error(next.reason);
  return next;
}
function partsOf(assembly: Assembly): AnimationPart[] {
  return assembly.members.map((member) => ({ object: member.object, name: member.object }));
}
type Goal = { member: string; kind: string; leftover: number; name?: string };
function goalsOf(value: ReturnType<typeof sampleAnimation>, index = 0): Goal[] | undefined {
  if ("issues" in value) return undefined;
  return (value.keys[index] as { goals?: Goal[] } | undefined)?.goals;
}

// --- Keyed body (docs/plan-rig.md section 3): ground, keyed body hinge, four 3-hinge legs. ---
const ground: Member = { object: "ground", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
function hingeZ(object: string, parent: string, x: number, angle = 0): Member {
  return turned(
    { object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } },
    angle,
  );
}
const hips = [-30, -10, 10, 30];
const legIds = hips.map((_, i) => ({ hip: `hip${i}`, knee: `knee${i}`, ankle: `ankle${i}` }));
function figureMembers(bodyHinge: boolean): Member[] {
  const body: Member = bodyHinge ? hingeZ("body", "ground", 0, 0) : { object: "body", parent: "ground", offset: [0, 0, 0], turn: [0, 0, 0] };
  const members: Member[] = [ground, body];
  hips.forEach((x, i) => {
    const leg = legIds[i]!;
    members.push(hingeZ(leg.hip, "body", x, 20), hingeZ(leg.knee, leg.hip, 10, -40), hingeZ(leg.ankle, leg.knee, 10, 30));
  });
  return members;
}
// The keyed body is a hinge held by the key. The witness has no body joint, which is the same pose at angle 0,
// so the knee point it reaches is one the keyed body can hold.
const figure: Assembly = { id: "keyed-body", name: "Keyed body", members: figureMembers(true) };
const ankleAt: Vec3 = [10, 0, 0];
const kneeAt: Vec3 = [10, 0, 0];
const plants: Plant[] = legIds.map((leg) => ({ member: leg.ankle, at: ankleAt, world: world(figure, leg.ankle, ankleAt) }));
// A second pose of leg A (hip 26, knee -41, ankle aimed back at the same ankle point) keeps that plant and moves the knee.
const legPoint = (hip: number, knee: number, ankle: number): { knee: Vec3; ankle: Vec3 } => {
  const rad = (deg: number) => deg * Math.PI / 180;
  const hipX = -30;
  const joint: Vec3 = [hipX + 10 * Math.cos(rad(hip)) + 10 * Math.cos(rad(hip + knee)), 10 * Math.sin(rad(hip)) + 10 * Math.sin(rad(hip + knee)), 0];
  const foot: Vec3 = [joint[0] + 10 * Math.cos(rad(hip + knee + ankle)), joint[1] + 10 * Math.sin(rad(hip + knee + ankle)), 0];
  return { knee: joint, ankle: foot };
};
const home = legPoint(20, -40, 30);
const homeAnkle = plants[0]!.world;
const miss = (knee: number) => {
  const at = legPoint(26, knee, 0);
  return Math.hypot(homeAnkle[0] - at.knee[0], homeAnkle[1] - at.knee[1]) - 10;
};
let kneeLo = -50, kneeHi = -41;
for (let i = 0; i < 50; i += 1) {
  const mid = (kneeLo + kneeHi) / 2;
  if (miss(mid) > 0) kneeLo = mid;
  else kneeHi = mid;
}
const kneeAngle = (kneeLo + kneeHi) / 2;
const aimed = legPoint(26, kneeAngle, 0);
const ankleAim = Math.atan2(homeAnkle[1] - aimed.knee[1], homeAnkle[0] - aimed.knee[0]) * 180 / Math.PI - (26 + kneeAngle);
const second = legPoint(26, kneeAngle, ankleAim);
const kneeTarget = second.knee;
check(
  "the second pose keeps ankle A and moves the knee",
  Math.hypot(second.ankle[0] - plants[0]!.world[0], second.ankle[1] - plants[0]!.world[1]) < 1e-6 && Math.hypot(kneeTarget[0] - home.knee[0], kneeTarget[1] - home.knee[1]) > 1,
  `ankle ${Math.hypot(second.ankle[0] - plants[0]!.world[0], second.ankle[1] - plants[0]!.world[1])} knee ${Math.hypot(kneeTarget[0] - home.knee[0], kneeTarget[1] - home.knee[1])}`,
);

{
  const played = sampleAnimation(
    { fps: 4, keys: [{ t: 0, set: { body: 0, knee0: { reach: { at: kneeAt, to: kneeTarget } } } }] },
    figure, poseGround, partsOf(figure), { interference: false, plants },
  );
  if ("issues" in played) {
    check("the keyed-body frame samples", false, played.issues.map((issue) => issue.reason).join(" | "));
  } else {
    const frame = played.frames[0]!.assembly;
    const pose = played.frames[0]!.poses;
    const gaps = plants.map((plant) => {
      const at = applyPose(pose.get(plant.member)!, plant.at);
      return Math.hypot(at[0] - plant.world[0], at[1] - plant.world[1], at[2] - plant.world[2]);
    });
    const knee = applyPose(pose.get("knee0")!, kneeAt);
    const reach = Math.hypot(knee[0] - kneeTarget[0], knee[1] - kneeTarget[1], knee[2] - kneeTarget[2]);
    const goals = goalsOf(played) ?? [];
    console.log(`keyed-body goals: ${JSON.stringify(goals)}`);
    check("each plant stays within 1e-4 mm", gaps.every((gap) => gap <= 1e-4), gaps.map((gap) => gap.toExponential(3)).join(", "));
    check("the knee reach stays within 0.05 mm", reach <= 0.05, String(reach));
    check("the keyed body joint does not move", angleOf(frame, "body") === 0, String(angleOf(frame, "body")));
    check("goals names each plant and the reach", legIds.every((leg) => goals.some((goal) => goal.kind === "plant" && goal.member === leg.ankle)) && goals.some((goal) => goal.kind === "reach" && goal.member === "knee0"), JSON.stringify(goals));
    check("a met plant and the met reach carry no failure name", goals.filter((goal) => goal.kind === "plant" || goal.member === "knee0").every((goal) => goal.leftover <= (goal.kind === "reach" ? 0.05 : 1e-4) && goal.name === undefined), JSON.stringify(goals));
  }
}

{
  const far: Vec3 = [kneeTarget[0], kneeTarget[1] + 80, kneeTarget[2]];
  const played = sampleAnimation(
    { fps: 4, keys: [{ t: 0, set: { body: 0, knee0: { reach: { at: kneeAt, to: far } } } }] },
    figure, poseGround, partsOf(figure), { interference: false, plants },
  );
  if ("issues" in played) {
    check("a target the plants cannot hold still samples", false, played.issues.map((issue) => issue.reason).join(" | "));
  } else {
    const pose = played.frames[0]!.poses;
    const gaps = plants.map((plant) => {
      const at = applyPose(pose.get(plant.member)!, plant.at);
      return { member: plant.member, leftover: Math.hypot(at[0] - plant.world[0], at[1] - plant.world[1], at[2] - plant.world[2]) };
    });
    const goals = goalsOf(played) ?? [];
    const worst = Math.max(...gaps.map((gap) => gap.leftover));
    console.log(`clamp goals: ${JSON.stringify(goals)}`);
    check("a target the plants cannot hold clamps within 0.01 mm", worst <= 0.01, String(worst));
    check("goals names the plant", gaps.every((gap) => goals.some((goal) => goal.kind === "plant" && goal.member === gap.member && (gap.leftover <= 1e-4 || goal.name === gap.member))), JSON.stringify(goals));
  }
}

{
  const link = (object: string, parent: string, x: number): Member => ({ object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } });
  const leg: Assembly = { id: "leg", name: "leg", members: [
    { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    link("hip", "body", 0), link("knee2", "hip", 10), link("ankle", "knee2", 10),
  ] };
  const legPose = (id: string) => id === "body" ? IDENTITY_POSE : undefined;
  const target: Vec3 = [17, 17, 0];
  const direct = solvePose(leg, legPose, "ankle", [10, 0, 0], target);
  const played = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { ankle: { reach: { at: [10, 0, 0], to: target } } } }] }, leg, legPose, partsOf(leg), { interference: false });
  if ("reason" in direct) {
    check("one reach and no plant matches solvePose", false, direct.reason);
  } else if ("issues" in played) {
    check("one reach and no plant matches solvePose", false, played.issues.map((issue) => issue.reason).join(" | "));
  } else {
    for (const id of ["hip", "knee2", "ankle"]) check(`one reach matches solvePose on ${id}`, angleOf(played.frames[0]!.assembly, id) === angleOf(direct.assembly, id), `${angleOf(played.frames[0]!.assembly, id)} vs ${angleOf(direct.assembly, id)}`);
    check("one reach does not use the frame solve", played.keys[0]?.frame !== true, String(played.keys[0]?.frame));
  }
}

// Rest-pose bias. A plant on the fixed base makes the frame multi-goal; it does not move the arm.
{
  const hinge = (object: string, parent: string, angle: number): Member => turned(
    { object, parent, offset: object === "j1" ? [0, 0, 0] : [10, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } },
    angle,
  );
  const restAngles = [15, -40, 25, -15, 10, -8];
  const armOf = (angles: number[]): Assembly => ({
    id: "arm", name: "Arm",
    members: [
      { object: "base", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      ...angles.map((angle, i) => hinge(`j${i + 1}`, i === 0 ? "base" : `j${i}`, angle)),
    ],
  });
  const arm = armOf(restAngles);
  const tipAt: Vec3 = [10, 0, 0];
  const tip = world(arm, "j6", tipAt);
  const near: Vec3 = [tip[0] - 4, tip[1] + 4, tip[2]];
  const basePlant: Plant = { member: "base", at: [0, 0, 0], world: [0, 0, 0] };
  const nearPlay = sampleAnimation(
    { fps: 4, keys: [{ t: 0, set: { j6: { reach: { at: tipAt, to: near } } } }] },
    arm, poseGround, partsOf(arm), { interference: false, plants: [basePlant] },
  );
  if ("issues" in nearPlay) check("the rest-side target samples", false, nearPlay.issues.map((issue) => issue.reason).join(" | "));
  else {
    const elbow = angleOf(nearPlay.frames[0]!.assembly, "j2");
    const at = applyPose(nearPlay.frames[0]!.poses.get("j6")!, tipAt);
    const distance = Math.hypot(at[0] - near[0], at[1] - near[1], at[2] - near[2]);
    check("a two-way reach stays on the rest side of the elbow", elbow < 0 && Math.abs(elbow - restAngles[1]!) < Math.abs(elbow - 40), `elbow ${elbow} distance ${distance}`);
    check("the rest-side target is reached within 0.05 mm", distance <= 0.05, String(distance));
    check("the rest-side elbow goes through the frame solve", nearPlay.keys[0]?.frame === true, String(nearPlay.keys[0]?.frame));
  }
  const flipped = armOf([15, 55, -30, 20, -12, 8]);
  const offTip = world(flipped, "j6", tipAt);
  const offPlay = sampleAnimation(
    { fps: 4, keys: [{ t: 0, set: { j6: { reach: { at: tipAt, to: offTip } } } }] },
    arm, poseGround, partsOf(arm), { interference: false, plants: [basePlant] },
  );
  if ("issues" in offPlay) check("a target off the rest posture samples", false, offPlay.issues.map((issue) => issue.reason).join(" | "));
  else {
    const at = applyPose(offPlay.frames[0]!.poses.get("j6")!, tipAt);
    const distance = Math.hypot(at[0] - offTip[0], at[1] - offTip[1], at[2] - offTip[2]);
    check("a target reachable only off the rest posture is still within 0.05 mm", distance <= 0.05, String(distance));
  }
}

// Two stacked parallelograms. A plant on the body makes the frame multi-goal. The shin is rank-free.
{
  const L = 40, S = 40, H = 15;
  const Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];
  const worlds: Record<string, Affine> = {
    Body: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] },
    Coxa: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] },
    Thigh: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] },
    Shin: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [L, 0, 0] },
    Foot: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [L + S, 0, 0] },
    Rocker: { m: [0, 0, -1, 0, 1, 0, 1, 0, 0], t: [L, 0, 0] },
    "Rod A": { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, H] },
    "Rod B": { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [L, 0, H] },
  };
  const parentOf: Record<string, string | null> = {
    Body: null, Coxa: "Body", Thigh: "Coxa", Shin: "Thigh", Foot: "Shin", Rocker: "Thigh", "Rod A": "Coxa", "Rod B": "Rocker",
  };
  const axisOf: Record<string, Vec3 | null> = { Body: null, Coxa: Z, Thigh: Y, Shin: Y, Foot: Y, Rocker: Y, "Rod A": Y, "Rod B": Y };
  const members = Object.keys(parentOf).map((id): Member => {
    const parent = parentOf[id] ?? null;
    const rel = parent ? relativePose(worlds[parent]!, worlds[id]!) : { m: worlds[id]!.m, t: [0, 0, 0] as Vec3 };
    const fields = memberFields(rel);
    const axis = axisOf[id];
    return { object: id, parent, offset: fields.offset, turn: fields.turn, ...(axis ? { joint: { kind: "hinge" as const, pivot: [0, 0, 0] as Vec3, axis, angle: 0, min: -360, max: 360 } } : {}) };
  });
  const closures: Closure[] = [
    { id: "loop_a", kind: "pin", a: { member: "Rod A", at: [L, 0, 0] }, b: { member: "Rocker", at: [H, 0, 0] } },
    { id: "loop_b", kind: "pin", a: { member: "Rod B", at: [S, 0, 0] }, b: { member: "Foot", at: [0, 0, H] } },
  ];
  const leg: Assembly = { id: "leg", name: "Leg", members, closures };
  const foot = world(leg, "Foot", [0, 0, 0]);
  const footTo: Vec3 = [foot[0] - 8, foot[1], foot[2] - 12];
  const bodyPlant: Plant = { member: "Body", at: [0, 0, 0], world: [0, 0, 0] };
  const played = sampleAnimation(
    { fps: 4, keys: [{ t: 0, set: { Foot: { reach: { at: [0, 0, 0], to: footTo } } } }] },
    leg, poseGround, partsOf(leg), { interference: false, plants: [bodyPlant] },
  );
  if ("issues" in played) check("the looped leg samples", false, played.issues.map((issue) => issue.reason).join(" | "));
  else {
    const asm = played.frames[0]!.assembly;
    const goals = goalsOf(played) ?? [];
    check("the looped leg stays closed", closureGapMm(asm, poseGround) <= 1e-4, closureGapMm(asm, poseGround).toExponential(3));
    check("the rank-free shin does not move", Math.abs(angleOf(asm, "Shin")) < 0.05, String(angleOf(asm, "Shin")));
    check("goals names both loops", goals.filter((goal) => goal.kind === "loop").length === 2, JSON.stringify(goals));
  }
  // The coxa is keyed and the reach is a shin point a thigh turn cannot place (its distance from the thigh pivot changes only when the shin turns).
  const shinAt: Vec3 = [10, 0, 10];
  const shinMember = leg.members.find((member) => member.object === "Shin");
  const bentShin = shinMember ? turnHinge(shinMember, 25) : { reason: "no shin" };
  if (!shinMember || "reason" in bentShin) check("the shin can bend for the swapped reach", false, "reason" in bentShin ? bentShin.reason : "no shin");
  else {
    const bent: Assembly = { ...leg, members: leg.members.map((member) => member.object === "Shin" ? bentShin : member) };
    const closed = solveLoops(bent, { poseOf: poseGround, driven: new Set(["Shin"]) });
    const shinPose = solveAssembly(closed.assembly, poseGround).poses.get("Shin");
    const shinTo = shinPose ? applyPose(shinPose, shinAt) : shinAt;
    const swapped = sampleAnimation(
      { fps: 4, keys: [{ t: 0, set: { Coxa: 0, Shin: { reach: { at: shinAt, to: shinTo } } } }] },
      leg, poseGround, partsOf(leg), { interference: false, plants: [bodyPlant] },
    );
    if ("issues" in swapped) check("a reach that needs the shin samples", false, swapped.issues.map((issue) => issue.reason).join(" | "));
    else {
      const asm = swapped.frames[0]!.assembly;
      const at = applyPose(swapped.frames[0]!.poses.get("Shin")!, shinAt);
      const distance = Math.hypot(at[0] - shinTo[0], at[1] - shinTo[1], at[2] - shinTo[2]);
      check("the keyed coxa stays put while the shin turns", Math.abs(angleOf(asm, "Coxa")) < 1e-6 && Math.abs(angleOf(asm, "Shin")) > 1, `coxa ${angleOf(asm, "Coxa")} shin ${angleOf(asm, "Shin")} distance ${distance}`);
      check("the swapped reach is within 0.05 mm and the loops stay closed", distance <= 0.05 && closureGapMm(asm, poseGround) <= 1e-4, `distance ${distance} gap ${closureGapMm(asm, poseGround).toExponential(3)}`);
      check("the swapped frame uses the frame solve", swapped.keys[0]?.frame === true, String(swapped.keys[0]?.frame));
    }
  }
}

{
  const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const zHinge = (object: string, offset: Vec3, parent = "frame"): Member => ({
    object, parent, offset, turn: [0, 0, 0],
    joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -3600, max: 3600 },
  });
  let train: Assembly = { id: "train", name: "Train", members: [frame, zHinge("Base", [0, 0, 0]), zHinge("Pinion", [30, 0, 0]), zHinge("Needle", [0, 30, 0]), zHinge("Arm", [20, 0, 0], "Base")] };
  const names = (id: string) => id;
  const withPinion = declareCoupling(train, solveAssembly(train, poseGround).poses, { driver: "Base", driven: "Pinion", kind: "ratio", ratio: -4 }, names);
  const coupled = "reason" in withPinion ? withPinion : declareCoupling(withPinion, solveAssembly(withPinion, poseGround).poses, { driver: "Base", driven: "Needle", kind: "ratio", ratio: 1 }, names);
  if ("reason" in coupled) check("the base, the pinion and the needle couple", false, coupled.reason);
  else {
    const armPose = solveAssembly(coupled, poseGround).poses.get("Arm")!;
    const to: Vec3 = [armPose.t[0] + 10, armPose.t[1] + 15, armPose.t[2]];
    const hold: Plant = { member: "frame", at: [0, 0, 0], world: [0, 0, 0] };
    const played = sampleAnimation(
      { fps: 4, keys: [{ t: 0, set: { Arm: { reach: { at: [10, 0, 0], to } } } }] },
      coupled, poseGround, partsOf(coupled), { interference: false, plants: [hold] },
    );
    if ("issues" in played) check("a coupled base in a multi-goal frame samples", false, played.issues.map((issue) => issue.reason).join(" | "));
    else {
      const asm = played.frames[0]!.assembly;
      const base = angleOf(asm, "Base"), pinion = angleOf(asm, "Pinion"), needle = angleOf(asm, "Needle");
      const goals = goalsOf(played) ?? [];
      check("a coupled base carries its pinion at -4 and its needle at 1", Math.abs(base) > 1 && Math.abs(pinion - (-4 * base)) < 0.05 && Math.abs(needle - base) < 0.05, `base ${base} pinion ${pinion} needle ${needle}`);
      check("goals names the reach and the plant on the coupled frame", goals.some((goal) => goal.kind === "reach" && goal.member === "Arm") && goals.some((goal) => goal.kind === "plant" && goal.member === "frame"), JSON.stringify(goals));
      check("the coupling ratios go through the frame solve", played.keys[0]?.frame === true, String(played.keys[0]?.frame));
    }
  }
}

{
  const rest = new Map<string, number>(figure.members.flatMap((member) => member.joint?.kind === "hinge" ? [[member.object, member.joint.angle ?? 0] as [string, number]] : []));
  const once = solvePlanted(figure, poseGround, "knee0", kneeAt, kneeTarget, plants, () => undefined, (id) => id, {
    reaches: [{ member: "knee0", at: kneeAt, to: kneeTarget }],
    locked: new Set(["body"]),
    rest,
  });
  if ("reason" in once) check("the timed frame solve runs", false, once.reason);
  else check("the timed frame solve leaves the keyed body", angleOf(once.assembly, "body") === 0, String(angleOf(once.assembly, "body")));
  for (let n = 0; n < 20; n += 1) {
    const warm = solvePlanted(figure, poseGround, "knee0", kneeAt, kneeTarget, plants, () => undefined, (id) => id, { reaches: [{ member: "knee0", at: kneeAt, to: kneeTarget }], locked: new Set(["body"]), rest });
    if ("reason" in warm) throw new Error(warm.reason);
  }
  const samples: number[] = [];
  for (let n = 0; n < 100; n += 1) {
    const t0 = performance.now();
    const back = solvePlanted(figure, poseGround, "knee0", kneeAt, kneeTarget, plants, () => undefined, (id) => id, { reaches: [{ member: "knee0", at: kneeAt, to: kneeTarget }], locked: new Set(["body"]), rest });
    samples.push(performance.now() - t0);
    if ("reason" in back) throw new Error(back.reason);
  }
  samples.sort((a, b) => a - b);
  const median = samples[50]!;
  console.log(`keyed-body timing median ${median.toFixed(3)} ms (100 solves; min ${samples[0]!.toFixed(3)}, max ${samples[99]!.toFixed(3)})`);
  console.log("command: node --experimental-strip-types --no-warnings src/pose-frame.test.ts");
  console.log(`machine: ${cpus()[0]?.model ?? "unknown"}`);
  check("the keyed-body frame solves in under 1 ms", median < 1, String(median));
}

if (failed) {
  console.error(`${failed} frame-solve checks failed`);
  process.exit(1);
}
console.log("pose frame: keyed body, clamp, one reach, rest bias, loop, swapped shin, coupling and timing ok");
