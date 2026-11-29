/**
 * Planted reach (docs/plan-plant-move.md, section 6, row P1).
 * Run: node --experimental-strip-types --no-warnings src/pose-plant.test.ts
 *
 * The mechanisms are built in this file. Nothing is loaded from a project.
 */
import { cpus } from "node:os";
import { jointAt, solveAssembly, type Assembly, type Closure, type Member } from "./assembly.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";
import type { Vec3 } from "./model-tree.ts";
import { closureGapMm } from "./pose-loops.ts";
import { moveSlide, solvePose, turnHinge } from "./pose.ts";
import { plantedFreeJoints, solvePlanted, type Plant, type PlantedReach } from "./pose-plant.ts";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
}
function near(a: readonly number[], b: readonly number[], tol = 1e-6): boolean {
  return a.length === b.length && a.every((value, i) => Math.abs(value - b[i]!) <= tol);
}
const RAD = Math.PI / 180;
const poseBody = (id: string): Affine | undefined => id === "body" ? IDENTITY_POSE : undefined;
const poseGround = (id: string): Affine | undefined => id === "ground" ? IDENTITY_POSE : undefined;
const poseFrame = (): Affine => IDENTITY_POSE;

function world(assembly: Assembly, poseOf: (id: string) => Affine | undefined, member: string, at: Vec3): Vec3 {
  const poses = solveAssembly(assembly, poseOf).poses;
  const pose = poses.get(member);
  if (!pose) throw new Error(`no pose for ${member}`);
  return applyPose(pose, at);
}
function gapOf(assembly: Assembly, poseOf: (id: string) => Affine | undefined, plant: Plant): number {
  const at = world(assembly, poseOf, plant.member, plant.at);
  return Math.hypot(at[0] - plant.world[0], at[1] - plant.world[1], at[2] - plant.world[2]);
}
function solved(value: PlantedReach | { reason: string }, label: string): PlantedReach {
  if ("reason" in value) throw new Error(`${label}: ${value.reason}`);
  return value;
}

// --- Arm: the three-hinge chain of src/pose.test.ts, fixed body, 10 mm links, axis +Z, limits ±170. ---
const body: Member = { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
function hingeZ(object: string, parent: string, x: number, min = -170, max = 170): Member {
  return { object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min, max } };
}
function armPose(hip: number, knee: number, ankle: number): Assembly {
  const bend = (object: string, parent: string, x: number, angle: number): Member => {
    const turned = turnHinge(hingeZ(object, parent, x), angle);
    if ("reason" in turned) throw new Error(turned.reason);
    return turned;
  };
  return { id: "leg", name: "leg", members: [body, bend("hip", "body", 0, hip), bend("knee2", "hip", 10, knee), bend("ankle", "knee2", 10, ankle)] };
}
/** Two-link IK for links of 10 mm. `sign` picks the elbow. */
function ik2(px: number, py: number, sign: 1 | -1): { hip: number; knee: number } | null {
  const d2 = px * px + py * py;
  const cosB = (d2 - 200) / 200;
  if (cosB < -1 || cosB > 1) return null;
  const knee = sign * Math.acos(Math.max(-1, Math.min(1, cosB)));
  const hip = Math.atan2(py, px) - Math.atan2(10 * Math.sin(knee), 10 + 10 * Math.cos(knee));
  return { hip: hip * 180 / Math.PI, knee: knee * 180 / Math.PI };
}

{
  const straight = armPose(0, 0, 0);
  const ankleAt: Vec3 = [10, 0, 0];
  const plantedAt = world(straight, poseBody, "ankle", ankleAt);
  check("the straight ankle point is 30 mm out", near(plantedAt, [30, 0, 0], 1e-6), plantedAt.join(","));
  const plant: Plant = { member: "ankle", at: ankleAt, world: plantedAt };
  const free = plantedFreeJoints(straight, "knee2", [plant]);
  check("the arm's free joints are the hip, the knee and the ankle", free.length === 3 && ["hip", "knee2", "ankle"].every((id) => free.includes(id)), free.join(","));
  const startBody = world(straight, poseBody, "body", [0, 0, 0]);
  const clamped = solved(solvePlanted(straight, poseBody, "knee2", [0, 0, 0], [10, 20, 0], [plant]), "arm clamp");
  const held = gapOf(clamped.assembly, poseBody, plant);
  check("a knee target off the straight plant clamps within 0.01 mm", held <= 0.01, String(held));
  check("the clamp leaves the body at its start pose", near(world(clamped.assembly, poseBody, "body", [0, 0, 0]), startBody));
  check("a straight chain with no joint at a limit says it is fully stretched", !!clamped.stopped && /cannot stay past/.test(clamped.stopped) && clamped.stopped.endsWith("the chain is fully stretched.") && !/at its limit|dead point/.test(clamped.stopped), clamped.stopped ?? "");
  check("the straight chain was not mutated", straight.members.every((member) => member.joint?.kind !== "hinge" || member.joint.angle === 0));
  check("the plant is not written onto the assembly", clamped.assembly.closures === undefined);

  // The straight chain is 30 mm of link and the planted tip sits at full reach, so the only pose
  // that keeps that world point is the straight pose. A knee target off it is the clamp above.
  // The reachable case is a fold: two poses built with turnHinge that share one ankle world
  // point, and the knee's world point in the second pose is the target.
  const folded = armPose(20, -40, 30);
  const foldWorld = world(folded, poseBody, "ankle", ankleAt);
  const heading = 25 * RAD;
  const pivot: [number, number] = [foldWorld[0] - 10 * Math.cos(heading), foldWorld[1] - 10 * Math.sin(heading)];
  const ik = ik2(pivot[0], pivot[1], -1);
  if (!ik) throw new Error("folded arm has no second pose");
  const ankle = 25 - ik.hip - ik.knee;
  const other = armPose(ik.hip, ik.knee, ankle);
  const otherWorld = world(other, poseBody, "ankle", ankleAt);
  check("the folded poses keep one ankle world point", Math.hypot(otherWorld[0] - foldWorld[0], otherWorld[1] - foldWorld[1], otherWorld[2] - foldWorld[2]) < 1e-6);
  const kneeThere = world(other, poseBody, "knee2", [10, 0, 0]);
  const kneeHere = world(folded, poseBody, "knee2", [10, 0, 0]);
  check("the folded knee target is not the start", Math.hypot(kneeThere[0] - kneeHere[0], kneeThere[1] - kneeHere[1]) > 1);
  for (const [id, delta] of [["hip", ik.hip - 20], ["knee2", ik.knee - (-40)], ["ankle", ankle - 30]] as const) {
    check(`${id} stays inside the branch guard`, Math.abs(delta) < 35, String(delta));
  }
  const foldPlant: Plant = { member: "ankle", at: ankleAt, world: foldWorld };
  const reached = solved(solvePlanted(folded, poseBody, "knee2", [10, 0, 0], kneeThere, [foldPlant]), "arm reach");
  const plantLeft = gapOf(reached.assembly, poseBody, foldPlant);
  check("a folded knee the plant allows is within 0.05 mm", reached.reached && reached.distance <= 0.05, String(reached.distance));
  check("the folded plant stays within 1e-4 mm", plantLeft <= 1e-4, String(plantLeft));
  check("the folded reach never moves the body", near(world(reached.assembly, poseBody, "body", [0, 0, 0]), [0, 0, 0]));
}

// --- Figure: fixed ground, hip on two slides and a hinge, two legs of two hinges. ---
{
  const ground: Member = { object: "ground", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const slide = (object: string, parent: string, axis: Vec3, max: number): Member => ({
    object, parent, offset: [0, 0, 0], turn: [0, 0, 0],
    joint: { kind: "slide", pivot: [0, 0, 0], axis, travel: 0, min: -40, max },
  });
  function ikLeg(base: [number, number], foot: [number, number], sign: 1 | -1): { thigh: number; shin: number } {
    const px = foot[0] - base[0], py = foot[1] - base[1];
    const cosK = (px * px + py * py - 200) / 200;
    if (cosK < -1 || cosK > 1) throw new Error(`leg cannot reach ${foot}`);
    const knee = sign * Math.acos(Math.max(-1, Math.min(1, cosK)));
    const thigh = Math.atan2(py, px) - Math.atan2(10 * Math.sin(knee), 10 + 10 * Math.cos(knee));
    return { thigh: thigh * 180 / Math.PI, shin: knee * 180 / Math.PI };
  }
  const feet: { side: "L" | "R"; at: [number, number]; sign: 1 | -1; hip: number }[] = [
    { side: "L", at: [-6, -16], sign: -1, hip: -6 },
    { side: "R", at: [6, -16], sign: 1, hip: 6 },
  ];
  function figure(swayTravel: number, liftTravel: number, liftMax: number): Assembly {
    const sway = moveSlide(slide("sway", "ground", [1, 0, 0], 40), swayTravel);
    const lift = moveSlide(slide("lift", "sway", [0, 1, 0], liftMax), liftTravel);
    if ("reason" in sway || "reason" in lift) throw new Error("slide");
    const hip = hingeZ("hip", "lift", 0);
    const legs = feet.flatMap((foot) => {
      const angles = ikLeg([swayTravel + foot.hip, liftTravel], foot.at, foot.sign);
      const thigh = turnHinge({ ...hingeZ(`thigh${foot.side}`, "hip", foot.hip), offset: [foot.hip, 0, 0] }, angles.thigh);
      const shin = turnHinge(hingeZ(`shin${foot.side}`, `thigh${foot.side}`, 10), angles.shin);
      if ("reason" in thigh || "reason" in shin) throw new Error("leg");
      return [thigh, shin];
    });
    return { id: "figure", name: "Figure", members: [ground, sway, lift, hip, ...legs] };
  }
  const stance = figure(0, 0, 40);
  const plants: Plant[] = feet.map((foot) => ({ member: `shin${foot.side}`, at: [10, 0, 0] as Vec3, world: world(stance, poseGround, `shin${foot.side}`, [10, 0, 0]) }));
  for (const [plant, foot] of plants.map((plant, i) => [plant, feet[i]!] as const)) {
    check(`the ${foot.side} foot is where the stance put it`, near(plant.world, [foot.at[0], foot.at[1], 0], 1e-4), plant.world.join(","));
  }
  const goal = figure(4, 0, 40);
  for (const plant of plants) {
    const left = gapOf(goal, poseGround, plant);
    check(`joint moves to sway 4 mm keep the ${plant.member} foot`, left <= 1e-6, String(left));
  }
  const hipAt = world(goal, poseGround, "hip", [0, 0, 0]);
  const free = plantedFreeJoints(stance, "hip", plants);
  check("the figure's free joints are the slides, the hip and both legs", free.length === 7 && ["sway", "lift", "hip", "thighL", "shinL", "thighR", "shinR"].every((id) => free.includes(id)), free.join(","));
  const moved = solved(solvePlanted(stance, poseGround, "hip", [0, 0, 0], hipAt, plants), "figure reach");
  const worstFoot = Math.max(...plants.map((plant) => gapOf(moved.assembly, poseGround, plant)));
  check("both feet stay within 1e-4 mm", worstFoot <= 1e-4, String(worstFoot));
  check("the hip point is within 0.05 mm", moved.reached && moved.distance <= 0.05, String(moved.distance));
  check("the ground has no slide", stance.members.find((member) => member.object === "ground")?.joint === undefined);

  const limited = figure(0, 0, 2);
  const stop = solved(solvePlanted(limited, poseGround, "hip", [0, 0, 0], [0, 14, 0], plants), "figure clamp");
  const stoppedFeet = Math.max(...plants.map((plant) => gapOf(stop.assembly, poseGround, plant)));
  const lift = stop.assembly.members.find((member) => member.object === "lift");
  check("a hip target past the lift clamps the feet within 0.01 mm", stoppedFeet <= 0.01, String(stoppedFeet));
  check("the clamp sentence names the lift at its limit", !!stop.stopped && stop.stopped.includes("lift") && stop.stopped.includes("at its limit"), stop.stopped ?? "");
  check("the lift is the joint that stopped", lift?.joint?.kind === "slide" && Math.abs(jointAt(lift.joint) - 2) < 1e-3, lift?.joint ? String(jointAt(lift.joint)) : "none");
}

// --- Loop: the crank-slider of src/pose-loops.test.ts, a plant on the frame. ---
{
  const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  function hingeY(object: string, parent: string, angle: number, min = -360, max = 360): Member {
    const rest: Member = { object, parent, offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min, max } };
    const moved = turnHinge(rest, angle);
    if ("reason" in moved) throw new Error(moved.reason);
    return moved;
  }
  /** Crank-slider, copied from src/pose-loops.test.ts so this file builds the same mechanism. */
  function crankSlider(theta: number): Assembly {
    const r = 35, L = 110, zp = 0;
    const zr = zp + r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
    const crank = hingeY("crank", "frame", theta);
    const crankPose = solveAssembly({ id: "b", name: "b", members: [frame, crank] }, poseFrame).poses.get("crank")!;
    const tip = applyPose(crankPose, [r, 0, 0]);
    const ramPoint: [number, number, number] = [0, 0, zr];
    const local = applyPose({ m: crankPose.m.map((v, i) => { const row = Math.floor(i / 3), col = i % 3; return crankPose.m[col + row * 3] === undefined ? v : 0; }) as typeof crankPose.m, t: [0, 0, 0] }, [0, 0, 0]);
    void local;
    const inv = ((): [number, number, number] => {
      const p = [ramPoint[0] - crankPose.t[0], ramPoint[1] - crankPose.t[1], ramPoint[2] - crankPose.t[2]];
      const m = crankPose.m;
      return [m[0] * p[0] + m[3] * p[1] + m[6] * p[2], m[1] * p[0] + m[4] * p[1] + m[7] * p[2], m[2] * p[0] + m[5] * p[1] + m[8] * p[2]];
    })();
    const fromTip = [inv[0] - r, inv[1], inv[2]];
    const alpha = Math.atan2(fromTip[2], fromTip[0]) * 180 / Math.PI;
    const linkRest: Member = { object: "Link L", parent: "crank", offset: [r, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min: -360, max: 360 } };
    const linkTurn = turnHinge(linkRest, alpha);
    if ("reason" in linkTurn) throw new Error(linkTurn.reason);
    const ramRest: Member = { object: "Ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0, min: -200, max: 40 } };
    const ram = moveSlide(ramRest, zr);
    if ("reason" in ram) throw new Error(ram.reason);
    const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "Link L", at: [L, 0, 0] }, b: { member: "Ram", at: [0, 0, 0] } };
    void tip;
    return { id: "press", name: "Press", members: [frame, crank, linkTurn, ram], closures: [closure] };
  }
  const start = crankSlider(180);
  const plant: Plant = { member: "frame", at: [0, 0, 0], world: world(start, poseFrame, "frame", [0, 0, 0]) };
  const free = plantedFreeJoints(start, "crank", [plant]);
  check("the crank's free joints are the crank, the link and the ram", free.length === 3 && ["crank", "Link L", "Ram"].every((id) => free.includes(id)), free.join(","));
  const goal = crankSlider(150);
  const crankAt: Vec3 = [35, 0, 0];
  const there = world(goal, poseFrame, "crank", crankAt);
  const along = solved(solvePlanted(start, poseFrame, "crank", crankAt, there, [plant]), "loop reach");
  const pin = closureGapMm(along.assembly, poseFrame);
  const planted = gapOf(along.assembly, poseFrame, plant);
  check("dragging the crank to another legal angle keeps the pin within 1e-4 mm", pin <= 1e-4, String(pin));
  check("the frame plant stays within 1e-4 mm", planted <= 1e-4, String(planted));
  check("the crank point is within 0.05 mm of that angle", along.reached && along.distance <= 0.05, String(along.distance));
  check("the plant was not added to the closures", along.assembly.closures?.length === 1);

  const off = solved(solvePlanted(start, poseFrame, "crank", crankAt, [0, 60, 0], [plant]), "loop clamp");
  const offPin = closureGapMm(off.assembly, poseFrame);
  const offPlant = gapOf(off.assembly, poseFrame, plant);
  check("a crank target off the circle keeps the pin within 0.01 mm", offPin <= 0.01, String(offPin));
  check("a crank target off the circle keeps the plant", offPlant <= 0.01, String(offPlant));
  check("the off-circle result carries the clamp sentence", !!off.stopped && /cannot (stay|close) past/.test(off.stopped) && /(at its limit|dead point)/.test(off.stopped), off.stopped ?? "");
}

// --- No plant: the three-hinge chain matches solvePose. ---
{
  const leg = armPose(0, 0, 0);
  const at: Vec3 = [10, 0, 0];
  const compare = (target: Vec3, label: string): void => {
    const direct = solvePose(leg, poseBody, "ankle", at, target);
    const via = solvePlanted(leg, poseBody, "ankle", at, target, []);
    if ("reason" in direct || "reason" in via) {
      check(label, "reason" in direct && "reason" in via && direct.reason === via.reason, "reason" in via ? via.reason : "");
      return;
    }
    check(`${label} reached flag`, direct.reached === via.reached);
    check(`${label} distance`, Math.abs(direct.distance - via.distance) <= 1e-6, `${direct.distance} vs ${via.distance}`);
    check(`${label} point`, near(direct.point, via.point, 1e-6));
    check(`${label} anchor`, direct.anchor === via.anchor);
    for (const member of leg.members) {
      if (member.joint?.kind !== "hinge") continue;
      const a = direct.assembly.members.find((row) => row.object === member.object)?.joint;
      const b = via.assembly.members.find((row) => row.object === member.object)?.joint;
      check(`${label} ${member.object} angle`, a?.kind === "hinge" && b?.kind === "hinge" && Math.abs((a.angle ?? 0) - (b.angle ?? 0)) <= 1e-6);
    }
  };
  compare([17, 17, 0], "no plant, reachable");
  const directFar = solvePose(leg, poseBody, "ankle", at, [100, 0, 0]);
  const viaFar = solvePlanted(leg, poseBody, "ankle", at, [100, 0, 0], []);
  check("no plant, unreachable, matches the extended point", !("reason" in directFar) && !("reason" in viaFar) && near(directFar.point, [30, 0, 0], 1e-6) && near(viaFar.point, [30, 0, 0], 1e-6));
  compare([100, 0, 0], "no plant, unreachable");
}

// --- A coupling keeps one unknown per train: the lead's turn carries the follower. ---
{
  const root: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const hinge = (object: string): Member => ({ object, parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -170, max: 170 } });
  const coupled: Assembly = {
    id: "train", name: "Train",
    members: [root, hinge("driver"), hinge("follower")],
    couplings: [{ driver: "driver", driven: "follower", ratio: 2, kind: "ratio", names: ["driver", "follower"], on: ["hinge", "hinge"] }],
  };
  const plant: Plant = { member: "frame", at: [0, 0, 0], world: [0, 0, 0] };
  const free = plantedFreeJoints(coupled, "driver", [plant]);
  check("a coupled pair is one unknown", free.length === 1 && free[0] === "driver", free.join(","));
  const goal = turnHinge(hinge("driver"), 15);
  if ("reason" in goal) throw new Error(goal.reason);
  const target = applyPose(solveAssembly({ ...coupled, members: [root, goal, hinge("follower")] }, poseFrame).poses.get("driver")!, [10, 0, 0]);
  const turned = solved(solvePlanted(coupled, poseFrame, "driver", [10, 0, 0], target, [plant]), "coupling");
  const driver = jointAt(turned.assembly.members.find((member) => member.object === "driver")?.joint);
  const follower = jointAt(turned.assembly.members.find((member) => member.object === "follower")?.joint);
  check("the lead reaches and carries the train at its ratio", turned.reached && Math.abs(driver - 15) < 0.05 && Math.abs(follower - 2 * driver) < 1e-3, `driver ${driver} follower ${follower}`);
}

// --- Timing: 12 free joints, 4 point plants. 20 warm-up solves, then sample [50] of 100 under 1 ms. ---
{
  const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const hinge = (object: string, parent: string, x: number, angle = 0): Member => {
    const rest: Member = { object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -120, max: 120 } };
    if (angle === 0) return rest;
    const turned = turnHinge(rest, angle);
    if ("reason" in turned) throw new Error(turned.reason);
    return turned;
  };
  const members: Member[] = [frame];
  for (let i = 1; i <= 4; i += 1) members.push(hinge(`p${i}`, "frame", 0));
  let parent = "frame";
  for (let i = 1; i <= 8; i += 1) {
    const angle = i === 2 || i === 6 ? 8 : i === 4 ? -12 : 0;
    members.push(hinge(`j${i}`, parent, i === 1 ? 0 : 15, angle));
    parent = `j${i}`;
  }
  const base: Assembly = { id: "timed", name: "Timed", members };
  const plants: Plant[] = [1, 2, 3, 4].map((i) => ({ member: `p${i}`, at: [10, 0, 0] as Vec3, world: world(base, poseFrame, `p${i}`, [10, 0, 0]) }));
  const bent = { ...base, members: base.members.map((member) => member.object === "j1" ? hinge("j1", "frame", 0, 1) : member) };
  // j1's rest offset is 0, and the bent chain's j2 parent is j1, so rebuild j1 in place.
  const j1 = bent.members.find((member) => member.object === "j1");
  if (!j1 || j1.offset[0] !== 0) throw new Error("timing chain");
  const target = world(bent, poseFrame, "j8", [15, 0, 0]);
  const free = plantedFreeJoints(base, "j8", plants);
  check("the timing fixture has 12 free joints and 4 plants", free.length === 12 && plants.length === 4, `${free.length} joints, ${plants.length} plants`);
  const once = solved(solvePlanted(base, poseFrame, "j8", [15, 0, 0], target, plants), "timing");
  const timingGap = Math.max(...plants.map((plant) => gapOf(once.assembly, poseFrame, plant)));
  check("the timed solve keeps the plants and reaches", once.reached && timingGap <= 1e-4, `reached ${once.reached} gap ${timingGap} distance ${once.distance}`);
  for (let n = 0; n < 20; n += 1) {
    const warm = solvePlanted(base, poseFrame, "j8", [15, 0, 0], target, plants);
    if ("reason" in warm) throw new Error(warm.reason);
  }
  const samples: number[] = [];
  for (let n = 0; n < 100; n += 1) {
    const t0 = performance.now();
    const back = solvePlanted(base, poseFrame, "j8", [15, 0, 0], target, plants);
    samples.push(performance.now() - t0);
    if ("reason" in back) throw new Error(back.reason);
  }
  samples.sort((a, b) => a - b);
  const median = samples[50]!;
  const cpu = cpus()[0]?.model ?? "unknown";
  console.log(`plant timing median ${median.toFixed(3)} ms (100 solves; min ${samples[0]!.toFixed(3)}, max ${samples[99]!.toFixed(3)})`);
  console.log("command: node --experimental-strip-types --no-warnings src/pose-plant.test.ts");
  console.log(`machine: ${cpu}`);
  check("12 free joints and 4 plants solve in under 1 ms", median < 1, String(median));
}

if (failed) throw new Error(`${failed} planted-solve checks failed`);
console.log("pose plant: arm, figure, loop, no-plant, coupling and timing ok");
