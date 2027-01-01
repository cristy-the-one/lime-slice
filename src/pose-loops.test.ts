/**
 * Closed loops in Pose (docs/plan-pose-loops.md, L2): a pin or a line solved after forward kinematics.
 * Run: node --experimental-strip-types --no-warnings src/pose-loops.test.ts
 */
import { cpus } from "node:os";
import { jointAt, readAssemblies, type Assembly, type Closure, type Member } from "./assembly.ts";
import { box } from "./box-mesh.ts";
import { applyPose, IDENTITY_POSE } from "./model-space.ts";
import { moveSlide, turnHinge } from "./pose.ts";
import { trainTurn } from "./gear-train.ts";
import { closureGapMm, closeLoop, loopFollowerIds, loopJointIds, loopKeyRefusals, loopPathIds, removeLoop } from "./pose-loops.ts";
import { sampleAnimation, type AnimationPart } from "./pose-anim.ts";
import { prepareMotion } from "./motion.ts";
import { solveAssembly } from "./assembly.ts";
import { check, done } from "./test-kit.ts";

const poseOf = () => IDENTITY_POSE;
const names = (id: string) => id;
function memberOf(assembly: Assembly, id: string): Member {
  const row = assembly.members.find((member) => member.object === id);
  if (!row) throw new Error(`missing ${id}`);
  return row;
}
function gap(assembly: Assembly): number {
  return closureGapMm(assembly, poseOf);
}
function turned(assembly: Assembly, id: string, delta: number): Assembly {
  const result = trainTurn(assembly, id, delta, { names });
  if ("reason" in result) throw new Error(result.reason);
  return result.assembly;
}

const RAD = Math.PI / 180;
const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };

/** A hinge about -Y, so angle θ puts a part-frame +X point at (r cos θ, 0, r sin θ). */
function hingeY(object: string, parent: string, angle: number, min = -360, max = 360): Member {
  const rest: Member = { object, parent, offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min, max } };
  const moved = turnHinge(rest, angle);
  if ("reason" in moved) throw new Error(moved.reason);
  return moved;
}

/**
 * Crank-slider: crank r, link L, ram on the line x = 0. θ is the crank angle.
 * zr(θ) = zp + r·sinθ − sqrt(L² − (r·cosθ)²).
 */
function crankSlider(theta: number, limits?: { link?: [number, number]; crank?: [number, number] }): Assembly {
  const r = 35, L = 110, zp = 0;
  const zr = zp + r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
  const crank = hingeY("crank", "frame", theta, limits?.crank?.[0] ?? -360, limits?.crank?.[1] ?? 360);
  const crankPose = solveAssembly({ id: "b", name: "b", members: [frame, crank] }, poseOf).poses.get("crank")!;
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
  const linkRest: Member = { object: "Link L", parent: "crank", offset: [r, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min: limits?.link?.[0] ?? -360, max: limits?.link?.[1] ?? 360 } };
  const linkTurn = turnHinge(linkRest, alpha);
  if ("reason" in linkTurn) throw new Error(linkTurn.reason);
  const ramRest: Member = { object: "Ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0, min: -200, max: 40 } };
  const ram = moveSlide(ramRest, zr);
  if ("reason" in ram) throw new Error(ram.reason);
  const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "Link L", at: [L, 0, 0] }, b: { member: "Ram", at: [0, 0, 0] } };
  void tip;
  return { id: "press", name: "Press", members: [frame, crank, linkTurn, ram], closures: [closure] };
}

function zrOf(theta: number): number {
  const r = 35, L = 110, zp = 0;
  return zp + r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
}

// The built pose is already closed, before any solve.
{
  const built = crankSlider(180);
  check("a crank-slider builds closed", gap(built) <= 1e-4, String(gap(built)));
}

// Driving the crank one degree at a time keeps every closure within 1e-4 mm, and the ram matches the formula.
{
  let assembly = crankSlider(100);
  let worst = gap(assembly);
  const rows: string[] = ["θ, solved travel, formula travel, error"];
  let maxErr = 0;
  for (let theta = 100; theta <= 250; theta += 1) {
    if (theta !== 100) assembly = turned(assembly, "crank", 1);
    const travel = jointAt(memberOf(assembly, "Ram").joint);
    const formula = zrOf(theta);
    const err = travel - formula;
    maxErr = Math.max(maxErr, Math.abs(err));
    worst = Math.max(worst, gap(assembly));
    rows.push(`${theta}, ${travel.toFixed(4)}, ${formula.toFixed(4)}, ${err.toFixed(4)}`);
  }
  console.log(rows.join("\n"));
  console.log(`crank-slider max |error| ${maxErr} mm over ${rows.length - 1} degrees; worst closure ${worst} mm`);
  check("crank-slider ram matches zr(θ) to 0.01 mm at every degree", maxErr <= 0.01, String(maxErr));
  check("crank-slider closures stay within 1e-4 mm", worst <= 1e-4, String(worst));
}

// A four-bar: driving the crank a full turn keeps the pin closed.
{
  const a = 30, b = 80, c = 55, d = 90, phi0 = 40;
  const crankTip = [a * Math.cos(phi0 * RAD), a * Math.sin(phi0 * RAD), 0];
  let psi = 0, best = Infinity;
  for (let deg = -170; deg <= 170; deg += 0.05) {
    const tip = [d + c * Math.cos(deg * RAD), c * Math.sin(deg * RAD), 0];
    const dist = Math.hypot(tip[0] - crankTip[0], tip[1] - crankTip[1]);
    if (Math.abs(dist - b) < best) { best = Math.abs(dist - b); psi = deg; }
  }
  check("four-bar has a closing rocker angle", best < 0.02, String(best));
  const axis = { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 0, min: -360, max: 360 };
  const crank0 = turnHinge({ object: "crank", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: axis }, phi0);
  const rocker0 = turnHinge({ object: "rocker", parent: "frame", offset: [d, 0, 0], turn: [0, 0, 0], joint: axis }, psi);
  if ("reason" in crank0 || "reason" in rocker0) throw new Error("four-bar hinge");
  const rockerTip = [d + c * Math.cos(psi * RAD), c * Math.sin(psi * RAD), 0];
  const alpha = Math.atan2(rockerTip[1] - crankTip[1], rockerTip[0] - crankTip[0]) * 180 / Math.PI - phi0;
  const coupler = turnHinge({ object: "coupler", parent: "crank", offset: [a, 0, 0], turn: [0, 0, 0], joint: axis }, alpha);
  if ("reason" in coupler) throw new Error(coupler.reason);
  const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "coupler", at: [b, 0, 0] }, b: { member: "rocker", at: [c, 0, 0] } };
  let bar: Assembly = { id: "bar", name: "Four-bar", members: [frame, crank0, coupler, rocker0], closures: [closure] };
  bar = turned(bar, "crank", 0);
  check("four-bar closes from its built pose", gap(bar) <= 1e-4, String(gap(bar)));
  let worst = 0;
  for (let step = 0; step < 360; step += 1) {
    bar = turned(bar, "crank", 1);
    worst = Math.max(worst, gap(bar));
  }
  console.log(`four-bar worst closure over 360°: ${worst} mm`);
  check("four-bar stays closed across a full crank turn", worst <= 1e-4, String(worst));
  const rocker = jointAt(memberOf(bar, "rocker").joint);
  const couplerAt = jointAt(memberOf(bar, "coupler").joint);
  check("four-bar crank turn moves the rocker and the coupler", Math.abs(rocker - psi) > 1 && Math.abs(couplerAt - alpha) > 1, `${rocker} ${couplerAt}`);
}

// A toggle driven past its dead point clamps, and stays on this branch.
{
  const start = crankSlider(140);
  const before = jointAt(memberOf(start, "crank").joint);
  const ask = trainTurn(start, "Ram", 0 - jointAt(memberOf(start, "Ram").joint), { names });
  if ("reason" in ask) check("toggle answers", false, ask.reason);
  else {
    const crank = jointAt(memberOf(ask.assembly, "crank").joint);
    console.log(`toggle clamped at crank ${crank}°: ${ask.stopped ?? "(no reason)"}`);
    check("toggle is clamped", ask.clamped === true && !!ask.stopped);
    check("toggle names the dead point", (ask.stopped ?? "").includes("dead point") && (ask.stopped ?? "").includes("Link L") && (ask.stopped ?? "").includes("Ram"));
    check("toggle does not flip to the other branch", crank > 80 && crank < 160, String(crank));
    check("toggle crank stayed near where it could still close", Math.abs(crank - before) > 5, String(crank));
  }
}

// A line: the link's end stays on a slot's line.
{
  const r = 40, L = 90;
  const theta = 160;
  const zr = r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
  const crank = hingeY("crank", "frame", theta);
  const crankPose = solveAssembly({ id: "s", name: "s", members: [frame, crank] }, poseOf).poses.get("crank")!;
  const ramPoint: [number, number, number] = [0, 0, zr];
  const inv = ((): [number, number, number] => {
    const p = [ramPoint[0] - crankPose.t[0], ramPoint[1] - crankPose.t[1], ramPoint[2] - crankPose.t[2]];
    const m = crankPose.m;
    return [m[0] * p[0] + m[3] * p[1] + m[6] * p[2], m[1] * p[0] + m[4] * p[1] + m[7] * p[2], m[2] * p[0] + m[5] * p[1] + m[8] * p[2]];
  })();
  const alpha = Math.atan2(inv[2], inv[0] - r) * 180 / Math.PI;
  const link = turnHinge({ object: "link", parent: "crank", offset: [r, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0, min: -360, max: 360 } }, alpha);
  if ("reason" in link) throw new Error(link.reason);
  const slot: Member = { object: "slot", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0] };
  const closure: Closure = { id: "loop_1", kind: "line", a: { member: "link", at: [L, 0, 0] }, b: { member: "slot", at: [0, 0, 0], along: [0, 0, 1] } };
  let slotAsm: Assembly = { id: "slot", name: "Slot", members: [frame, crank, link, slot], closures: [closure] };
  check("a line closure builds on the line", gap(slotAsm) <= 1e-3, String(gap(slotAsm)));
  let worst = 0;
  for (let step = 0; step < 40; step += 1) {
    slotAsm = turned(slotAsm, "crank", 1);
    worst = Math.max(worst, gap(slotAsm));
  }
  check("a pin in a slot stays on the line", worst <= 1e-4, String(worst));
}

// A follower at its limit stops the driver, and the reason names the joint.
{
  const open = crankSlider(180);
  const link = memberOf(open, "Link L");
  const at = jointAt(link.joint);
  const limited: Assembly = { ...open, members: open.members.map((row) => row.object === "Link L" && row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, min: at - 2, max: at + 2 } } : row) };
  const ask = trainTurn(limited, "crank", -40, { names });
  if ("reason" in ask) check("a limited loop answers", false, ask.reason);
  else {
    console.log(`limit: ${ask.stopped}`);
    check("a joint limit stops the loop", ask.clamped === true && (ask.stopped ?? "").includes("Link L is at its limit"));
    check("the crank did not take the whole step", Math.abs(jointAt(memberOf(ask.assembly, "crank").joint) - 180) < 39);
  }
}

// A parent is a joint, not a loop.
{
  const child = hingeY("crank", "frame", 0);
  const assembly: Assembly = { id: "p", name: "p", members: [frame, child] };
  const refused = closeLoop(assembly, { member: "crank", at: [1, 0, 0], to: "frame", toAt: [0, 0, 0] }, names);
  check("a parent is refused", "reason" in refused && refused.reason === "frame is already crank's parent: that is a joint, not a loop", "reason" in refused ? refused.reason : "");
}

// Save and reload keeps a closure; a closure whose member is gone is dropped. A hand-opened loop closes on read.
{
  const assembly = crankSlider(180);
  const objects = assembly.members.map((member) => ({ id: member.object, modelPose: IDENTITY_POSE }));
  const back = readAssemblies(JSON.parse(JSON.stringify([assembly])), objects);
  check("save and reload keeps the closure", back.length === 1 && back[0]!.closures?.length === 1 && back[0]!.closures![0]!.id === "loop_1");
  const opened: Assembly = JSON.parse(JSON.stringify(assembly));
  const ram = opened.members.find((member) => member.object === "Ram");
  if (ram?.joint?.kind === "slide") ram.joint.travel = (ram.joint.travel ?? 0) + 2;
  if (ram) ram.offset = [ram.offset[0], ram.offset[1], ram.offset[2] + 2];
  const closed = readAssemblies([opened], objects);
  check("readAssemblies closes a loop a hand edit left open", closed.length === 1 && closureGapMm(closed[0]!, poseOf) <= 1e-4, closed.length ? String(closureGapMm(closed[0]!, poseOf)) : "none");
  const dropped = readAssemblies(JSON.parse(JSON.stringify([assembly])), objects.filter((object) => object.id !== "Ram"));
  check("a closure with a removed member is dropped", dropped.length === 1 && !dropped[0]!.closures?.length);
  const removed = removeLoop(assembly, "Link L", "Ram");
  check("unloop removes the closure", !("reason" in removed) && !removed.assembly.closures?.length);
}

// Keying the lever drives the ram. Keying a follower is refused. A frame that cannot close is refused. motion_run accepts a loop it can hold.
{
  const assembly = crankSlider(180);
  const parts: AnimationPart[] = [
    { object: "frame", name: "Frame" },
    { object: "crank", name: "the lever" },
    { object: "Link L", name: "Link L" },
    { object: "Ram", name: "Ram" },
  ];
  const played = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { "the lever": 180 } }, { t: 1, set: { "the lever": 200 } }] }, assembly, poseOf, parts);
  if ("issues" in played) check("keying the lever samples", false, JSON.stringify(played.issues));
  else {
    let worst = 0;
    for (const frame of played.frames) {
      const theta = jointAt(frame.assembly.members.find((member) => member.object === "crank")!.joint);
      const travel = jointAt(frame.assembly.members.find((member) => member.object === "Ram")!.joint);
      worst = Math.max(worst, Math.abs(travel - zrOf(theta)), closureGapMm(frame.assembly, poseOf));
    }
    console.log(`keyed lever: ${played.frames.length} frames, worst ram error ${worst} mm`);
    check("keying the lever gives the ram's travel on every frame", worst <= 0.01, String(worst));
  }
  const follower = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { "the lever": 180, "Link L": 10 } }] }, assembly, poseOf, parts);
  const followerReason = "issues" in follower ? follower.issues.map((issue) => issue.reason).join(" ") : "";
  check("keying a follower is refused", followerReason.includes("Link L follows the loop through Ram: key the lever."), followerReason);
  // Two parallel links meeting one ram pin, the can press. Keying the lever drives both.
  const link = memberOf(assembly, "Link L");
  const y = 30;
  const twinLink: Member = { ...link, object: "Link R", offset: [link.offset[0], link.offset[1] + y, link.offset[2]], joint: link.joint ? { ...link.joint } : undefined };
  const pin = assembly.closures![0]!;
  const press: Assembly = {
    ...assembly,
    members: [...assembly.members, twinLink],
    closures: [pin, { id: "loop_2", kind: "pin", a: { member: "Link R", at: [pin.a.at[0], pin.a.at[1] - y, pin.a.at[2]] }, b: { member: "Ram", at: [0, 0, 0] } }],
  };
  check("the parallel press builds closed", closureGapMm(press, poseOf) <= 1e-4, String(closureGapMm(press, poseOf)));
  const pressParts: AnimationPart[] = [...parts, { object: "Link R", name: "Link R" }];
  const pressPlayed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { "the lever": 180 } }, { t: 1, set: { "the lever": 200 } }] }, press, poseOf, pressParts);
  const pressReason = "issues" in pressPlayed ? pressPlayed.issues.map((issue) => issue.reason).join(" ") : "";
  let pressWorst = Infinity;
  if (!("issues" in pressPlayed)) {
    pressWorst = 0;
    for (const frame of pressPlayed.frames) pressWorst = Math.max(pressWorst, closureGapMm(frame.assembly, poseOf));
  }
  console.log(`can-press parallel: ${"issues" in pressPlayed ? `REFUSED ${pressReason}` : `ACCEPTED worstGapMm=${pressWorst}`}`);
  check("a parallel press keyed on the lever is accepted", !("issues" in pressPlayed), pressReason);
  check("a parallel press keyed on the lever closes to 0.01 mm", pressWorst <= 0.01, String(pressWorst));
  const pressFollower = loopKeyRefusals(press, new Set(["crank", "Link L"]), names, poseOf).join(" ");
  check("a parallel press still refuses keying the link", pressFollower.includes("Link L follows the loop through Ram"), pressFollower);
  // Three links pinned into a triangle. Nothing can drive.
  const side = 40;
  const base: Member = { object: "Link C", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const hingeZ = (object: string, angle: number, offset: [number, number, number]): Member => {
    const rest: Member = { object, parent: "Link C", offset, turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -360, max: 360 } };
    const moved = turnHinge(rest, angle);
    if ("reason" in moved) throw new Error(moved.reason);
    return moved;
  };
  const triangle: Assembly = {
    id: "tri", name: "Triangle",
    members: [base, hingeZ("Link A", 60, [0, 0, 0]), hingeZ("Link B", 120, [side, 0, 0])],
    closures: [{ id: "loop_1", kind: "pin", a: { member: "Link A", at: [side, 0, 0] }, b: { member: "Link B", at: [side, 0, 0] } }],
  };
  const triParts: AnimationPart[] = [
    { object: "Link C", name: "Link C" },
    { object: "Link A", name: "Link A" },
    { object: "Link B", name: "Link B" },
  ];
  check("the locked triangle builds closed", closureGapMm(triangle, poseOf) <= 1e-4, String(closureGapMm(triangle, poseOf)));
  const triPlayed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { "Link A": 60 } }, { t: 1, set: { "Link A": 70 } }] }, triangle, poseOf, triParts);
  const triReason = "issues" in triPlayed ? triPlayed.issues.map((issue) => issue.reason).join(" ") : "";
  console.log(`locked triangle: ${triReason || "ACCEPTED"}`);
  check("a locked triangle keyed on one hinge is refused", triReason.includes("Link A follows the loop"), triReason);
  const atLink = jointAt(memberOf(assembly, "Link L").joint);
  const limited: Assembly = { ...assembly, members: assembly.members.map((row) => row.object === "Link L" && row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, min: atLink - 1, max: atLink + 1 } } : row) };
  const stuck = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { "the lever": 180 } }, { t: 1, set: { "the lever": 140 } }] }, limited, poseOf, parts);
  const stuckReason = "issues" in stuck ? stuck.issues.map((issue) => issue.reason).join(" ") : "";
  check("a loop that cannot close is refused with the frame", /frame \d+/.test(stuckReason) && stuckReason.includes("Link L"), stuckReason);
  const poses = solveAssembly(assembly, poseOf).poses;
  const weighed = assembly.members.map((member) => {
    const along = member.object === "crank" ? 35 : member.object === "Link L" ? 110 : 16;
    const positions = member.object === "Ram" ? box(16, 16, 12) : member.object === "frame" ? box(30, 8, 30) : box(along, 4, 4, [along / 2, 0, 0]);
    return { object: member.object, name: names(member.object), positions, pose: poses.get(member.object)! };
  });
  const motion = prepareMotion(assembly, weighed, { densityGCm3: 1.24, friction: 0, viscous: 0 }, names);
  check("motion_run accepts a crank-slider loop", !("reason" in motion), "reason" in motion ? motion.reason : "");
}

// The whole press on a base that turns on a foot: every loop is above the base, so the base is free to turn, to key and to
// rest. The pin stands 0.00005 mm off, as a solve leaves it, and the base's turn swings that remainder to where no joint of
// the press reaches: it was read as a joint the loop sets ("Base follows the loop", found 2026-12-26 on a model of 56 loops).
{
  const press = crankSlider(180);
  const foot: Member = { object: "foot", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const base: Member = { object: "base", parent: "foot", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } };
  const pin = press.closures![0]!;
  const onFoot: Assembly = {
    ...press,
    members: [foot, base, ...press.members.map((row): Member => row.object === "frame" ? { ...row, parent: "base" } : row)],
    closures: [{ ...pin, b: { ...pin.b, at: [5e-5, 0, 0] } }],
  };
  const off = closureGapMm(onFoot, poseOf);
  check("the press on a foot stands a little off its pin", off > 1e-5 && off <= 1e-4, String(off));
  check("the base is no joint of the loop it carries", !loopJointIds(onFoot, onFoot.closures![0]!).includes("base") && loopPathIds(onFoot, onFoot.closures![0]!).includes("base"));
  check("a base that carries every loop can be keyed", loopKeyRefusals(onFoot, new Set(["base", "crank"]), names, poseOf).length === 0, loopKeyRefusals(onFoot, new Set(["base", "crank"]), names, poseOf).join(" "));
  check("a rest key brings the base back too", !loopFollowerIds(onFoot, poseOf).has("base"), [...loopFollowerIds(onFoot, poseOf)].join(", "));
  const parts: AnimationPart[] = onFoot.members.map((row) => ({ object: row.object, name: row.object }));
  const played = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { base: 0, crank: 180 } }, { t: 1, set: { base: 90, crank: 200 } }] }, onFoot, poseOf, parts);
  if ("issues" in played) check("the base and the lever play together", false, JSON.stringify(played.issues));
  else {
    const last = played.frames.at(-1)!.assembly;
    check("the base and the lever play together", Math.abs(jointAt(memberOf(last, "base").joint) - 90) < 1e-9 && Math.abs(jointAt(memberOf(last, "Ram").joint) - zrOf(200)) < 0.01 && closureGapMm(last, poseOf) <= 1e-4, `${jointAt(memberOf(last, "base").joint)}, ${jointAt(memberOf(last, "Ram").joint)}`);
  }
}

// Six free joints, median of 100 solves under 1 ms. The chain starts bent, so the pin's jacobian has rank and the solve is the damped step, not a dead point.
{
  const axis = { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 0, min: -120, max: 120 };
  const members: Member[] = [frame];
  let parent = "frame";
  for (let i = 1; i <= 7; i += 1) {
    const rest: Member = { object: `j${i}`, parent, offset: [i === 1 ? 0 : 15, 0, 0], turn: [0, 0, 0], joint: { ...axis } };
    const posed = i === 2 || i === 4 || i === 6 ? turnHinge(rest, i === 4 ? -12 : 8) : rest;
    if ("reason" in posed) throw new Error(posed.reason);
    members.push(posed);
    parent = `j${i}`;
  }
  const tip = applyPose(solveAssembly({ id: "long", name: "Long", members }, poseOf).poses.get("j7")!, [15, 0, 0]);
  members.push({ object: "anchor", parent: "frame", offset: tip, turn: [0, 0, 0] });
  const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "j7", at: [15, 0, 0] }, b: { member: "anchor", at: [0, 0, 0] } };
  const base: Assembly = { id: "long", name: "Long", members, closures: [closure] };
  const bent = turned(base, "j1", 1);
  // The limit is about solves during a drag, when the code is warm: 20 solves warm it before the 100 that are timed.
  for (let n = 0; n < 20; n += 1) {
    const warm = trainTurn(bent, "j1", -1, { names });
    if ("reason" in warm) throw new Error(warm.reason);
  }
  const samples: number[] = [];
  for (let n = 0; n < 100; n += 1) {
    const t0 = performance.now();
    const back = trainTurn(bent, "j1", -1, { names });
    samples.push(performance.now() - t0);
    if ("reason" in back) throw new Error(back.reason);
    if (n === 0) check("a 6-free-joint loop closes", closureGapMm(back.assembly, poseOf) <= 1e-4, String(closureGapMm(back.assembly, poseOf)));
  }
  samples.sort((a, b) => a - b);
  const median = samples[50]!;
  console.log(`6-free-joint median ${median.toFixed(3)} ms (100 solves; min ${samples[0]!.toFixed(3)}, max ${samples[99]!.toFixed(3)}; ${cpus()[0]?.model ?? "unknown"})`);
  check("a 6-free-joint loop solves in under 1 ms", median < 1, String(median));
}

// A free loop joint in a gear train moves its train.
{
  const marker = hingeY("marker", "frame", 0, -360, 360);
  const press = crankSlider(140);
  const withMarker: Assembly = {
    ...press,
    members: [...press.members, marker],
    couplings: [{ driver: "Link L", driven: "marker", ratio: 2, kind: "ratio", names: ["Link L", "marker"], on: ["hinge", "hinge"] }],
  };
  const moved = trainTurn(withMarker, "crank", 5, { names });
  if ("reason" in moved) check("a coupled loop turns", false, moved.reason);
  else {
    const linkDelta = jointAt(memberOf(moved.assembly, "Link L").joint) - jointAt(memberOf(withMarker, "Link L").joint);
    const markerDelta = jointAt(memberOf(moved.assembly, "marker").joint) - jointAt(memberOf(withMarker, "marker").joint);
    check("a free loop joint moves its gear train", Math.abs(linkDelta) > 0.1 && Math.abs(markerDelta - 2 * linkDelta) < 1e-4, `link ${linkDelta} marker ${markerDelta}`);
  }
}

// The can press (mcp/fixtures/can-press): a lever, two links hinged on it, a slide ram on the frame, each link pinned to the
// ram pin. The ram needs 66.87 of its 68.87 mm at 150°, near the toggle. A coarse frame rate must reach it, on the same branch
// as a fine one, and a loop that truly cannot close is still refused with its reason.
{
  const zp = 280, throwMm = 35, linkMm = 110, th0 = 100;
  const ramZ = (deg: number) => { const t = deg * RAD; return zp + throwMm * Math.sin(t) - Math.sqrt(linkMm ** 2 - (throwMm * Math.cos(t)) ** 2); };
  const zr0 = ramZ(th0);
  const c0: [number, number, number] = [throwMm * Math.cos(th0 * RAD), 0, zp + throwMm * Math.sin(th0 * RAD)];
  const axis: [number, number, number] = [0, -1, 0];
  const canPress = (limits: { ramMax?: number; linkMin?: number } = {}): Assembly => {
    const link = (object: string): Member => ({ object, parent: "Lever", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: c0, axis, angle: 0, min: limits.linkMin ?? -180, max: 180 } });
    return {
      id: "press", name: "Press",
      members: [
        frame,
        { object: "Lever", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, zp], axis, angle: 0, min: -5, max: 155 } },
        link("Link L"), link("Link R"),
        { object: "Ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, zr0], axis: [0, 0, -1], travel: 0, min: -1, max: limits.ramMax ?? 68.87 } },
      ],
      closures: ["Link L", "Link R"].map((object, i) => ({ id: `loop_${i + 1}`, kind: "pin" as const, a: { member: object, at: [0, 0, zr0] as [number, number, number] }, b: { member: "Ram", at: [0, 0, zr0] as [number, number, number] } })),
    };
  };
  const parts: AnimationPart[] = ["frame", "Lever", "Link L", "Link R", "Ram"].map((object) => ({ object, name: object }));
  const press = canPress();
  check("the can press builds closed", gap(press) <= 1e-4, String(gap(press)));
  const want = ramZ(th0) - ramZ(th0 + 150);
  const stroke = (fps: number, press: Assembly, end = 150) => sampleAnimation({ fps, keys: [{ t: 0, set: { Lever: 0 } }, { t: 1.6, set: { Lever: end }, ease: "inOut", hold: 0.4 }] }, press, poseOf, parts);
  const ends = new Map<number, { ram: number; link: number; gap: number }>();
  for (const fps of [24, 12, 6, 4]) {
    const played = stroke(fps, press);
    if ("issues" in played) { check(`the can press stroke at ${fps} fps`, false, played.issues.map((issue) => issue.reason).join(" ")); continue; }
    let worst = 0, ramOut = false;
    for (const row of played.frames) {
      worst = Math.max(worst, gap(row.assembly));
      const ram = jointAt(memberOf(row.assembly, "Ram").joint);
      if (ram < -1 || ram > 68.87) ramOut = true;
    }
    const last = played.frames[played.frames.length - 1]!.assembly;
    ends.set(fps, { ram: jointAt(memberOf(last, "Ram").joint), link: jointAt(memberOf(last, "Link L").joint), gap: worst });
    check(`the can press stroke at ${fps} fps closes every frame to 1e-4 mm`, worst <= 1e-4, String(worst));
    check(`the can press stroke at ${fps} fps keeps the ram within its limits`, !ramOut);
    check(`the can press stroke at ${fps} fps ends at 150° with the ram at ${want.toFixed(3)} mm`, Math.abs(ends.get(fps)!.ram - want) <= 1e-3, String(ends.get(fps)!.ram));
  }
  const fine = ends.get(24);
  for (const fps of [12, 6, 4]) {
    const row = ends.get(fps);
    check(`the ${fps} fps stroke keeps the 24 fps branch`, !!fine && !!row && Math.abs(row.link - fine.link) <= 1e-2 && Math.abs(row.ram - fine.ram) <= 1e-3, JSON.stringify([fine, row]));
  }
  // A key straight to the end, 0° to 150° in one frame, is walked there on the same branch.
  const jump = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Lever: 0 } }, { t: 0.25, set: { Lever: 150 } }] }, press, poseOf, parts);
  if ("issues" in jump) check("a one-frame 0° to 150° key closes", false, jump.issues.map((issue) => issue.reason).join(" "));
  else {
    const last = jump.frames[jump.frames.length - 1]!.assembly;
    check("a one-frame 0° to 150° key closes to 1e-4 mm", gap(last) <= 1e-4, String(gap(last)));
    check("a one-frame 0° to 150° key keeps the branch", !!fine && Math.abs(jointAt(memberOf(last, "Link L").joint) - fine.link) <= 1e-2, String(jointAt(memberOf(last, "Link L").joint)));
  }
  // The drag does the same in one turn.
  const dragged = trainTurn(press, "Lever", 150, { names });
  if ("reason" in dragged) check("a 150° lever turn closes", false, dragged.reason);
  else check("a 150° lever turn closes to 1e-4 mm", gap(dragged.assembly) <= 1e-4 && !dragged.stopped, String(gap(dragged.assembly)));
  // Genuine refusals keep their reasons, at any frame rate.
  for (const fps of [24, 6]) {
    const low = stroke(fps, canPress({ ramMax: 60 }));
    const lowReason = "issues" in low ? low.issues.map((issue) => issue.reason).join(" ") : "";
    check(`a ram that stops short is refused at ${fps} fps, with the frame and the limit`, /^frame \d+: The loop between Link [LR] and Ram cannot close past \d+\.\d°: Ram is at its limit\.$/.test(lowReason), lowReason);
    const tight = stroke(fps, canPress({ linkMin: -120 }));
    const tightReason = "issues" in tight ? tight.issues.map((issue) => issue.reason).join(" ") : "";
    check(`a link at its limit is refused at ${fps} fps, naming the link`, /^frame \d+: The loop between Link [LR] and Ram cannot close past \d+\.\d°: Link [LR] is at its limit\.$/.test(tightReason), tightReason);
  }
}

// A platform on six legs, each a pair of crossed hinges and a slide: the loops go through space. The platform sits on the
// first leg by a ball, and five loops hold it to the others.
{
  const on = (r: number, deg: number, z: number): [number, number, number] => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180), z];
  const legs = [0, 1, 2, 3, 4, 5], feet = legs.map((i) => on(100, 60 * i + (i % 2 ? -15 : 15), 0)), tops = legs.map((i) => on(60, 60 * i + (i % 2 ? 15 : -15), 120));
  const minus = (a: readonly number[], b: readonly number[]) => a.map((v, k) => v - b[k]!) as [number, number, number], still = [0, 0, 0] as [number, number, number];
  const members: Member[] = [{ object: "base", parent: null, offset: still, turn: still }];
  for (const i of legs) {
    const leg = minus(tops[i]!, feet[i]!), axis = leg.map((v) => v / Math.hypot(...leg)) as [number, number, number];
    members.push({ object: `fork${i}`, parent: "base", offset: feet[i]!, turn: still, joint: { kind: "hinge", pivot: still, axis: [1, 0, 0], angle: 0 } }, { object: `lower${i}`, parent: `fork${i}`, offset: still, turn: still, joint: { kind: "hinge", pivot: still, axis: [0, 1, 0], angle: 0 } }, { object: `rod${i}`, parent: `lower${i}`, offset: still, turn: still, joint: { kind: "slide", pivot: still, axis, travel: 0, min: -40, max: 60 } });
  }
  members.push({ object: "plate", parent: "rod0", offset: minus(tops[0]!, feet[0]!), turn: still, joint: { kind: "ball", pivot: still, rest: [0, 0, 0, 1] } });
  let six: Assembly = { id: "six", name: "Platform", members };
  const poseOf = (id: string) => (id === "base" ? IDENTITY_POSE : undefined);
  for (const i of legs.slice(1)) {
    const closed = closeLoop(six, { member: `rod${i}`, at: minus(tops[i]!, feet[i]!), to: "plate", toAt: minus(tops[i]!, tops[0]!) }, undefined, poseOf);
    if ("reason" in closed) throw new Error(closed.reason);
    six = closed.assembly;
  }
  const parts: AnimationPart[] = six.members.map((row) => ({ object: row.object, name: row.object }));
  const all = (travel: number) => Object.fromEntries(legs.map((i) => [`rod${i}`, travel]));
  const film = sampleAnimation({ fps: 12, keys: [{ t: 0, rest: true }, { t: 1, set: all(10) }, { t: 2, set: { ...all(10), rod0: 18, rod3: 2 } }] }, six, poseOf, parts, { interference: false });
  if ("issues" in film) throw new Error(JSON.stringify(film.issues));
  const plate = film.frames.map((frame) => frame.poses.get("plate")!), gap = Math.max(...film.frames.map((frame) => closureGapMm(frame.assembly, poseOf)));
  check("a film drives all six legs of a platform, and every loop stays closed", film.frames.length === 25 && gap < 0.01, gap);
  check("six legs as much longer lift it level", plate[12]!.t[2] > 128 && Math.abs(plate[12]!.m[8] - 1) < 1e-6, plate[12]);
  check("two of them changed tilt it", plate[24]!.m[8] < 0.9999, plate[24]);
  // A limit that holds a joint takes no freedom from the count: the ball's cone, a rod that stands at its stop.
  const limited = (change: (row: Member) => Member): string => {
    const rig = { ...six, members: six.members.map(change) }, ask = { fps: 12, keys: [{ t: 0, rest: true as const }, { t: 1, set: all(-4) }] };
    const played = sampleAnimation(ask, rig, poseOf, parts.map((part) => ({ ...part, centre: [0, 0, 6] as [number, number, number] })), { interference: false });
    return "issues" in played ? played.issues.map((issue) => issue.reason).join(" ") : `${played.frames.length} frames`;
  };
  const cone = (row: Member): Member => (row.object === "plate" ? { ...row, joint: { kind: "ball", pivot: still, rest: [0, 0, 0, 1], cone: 60 } } : row);
  const stops = (ids: string[]) => (row: Member): Member => (row.joint?.kind === "slide" && ids.includes(row.object) ? { ...row, joint: { ...row.joint, min: -30, max: row.joint.travel ?? 0 } } : row);
  const forks = (row: Member): Member => (row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, min: -40, max: row.joint.angle ?? 0 } } : row);
  for (const [name, change] of [["a ball with a cone", cone], ["every rod at its stop", stops(legs.map((i) => `rod${i}`))], ["three rods at their stops", stops(["rod0", "rod2", "rod4"])]] as const) check(`a film drives the six legs with ${name}`, limited(change) === "13 frames", limited(change));
  // Hinges that may not turn that way at all: the count lets it through, and the solve says which one stops it.
  check("a hinge at its limit is named as such", /is at its limit/.test(limited(forks)) && !/follows the loop/.test(limited(forks)), limited(forks));
}

// A body on a rail and a ball, one leg of three hinges under it, its foot pinned to a second rail. A film may start far
// from the parked pose: the first frame is walked there, the ball with the rest (a car on legs, found 2027-01-01).
{
  const o = [0, 0, 0] as [number, number, number], hinge = (axis: [number, number, number]) => ({ kind: "hinge" as const, pivot: o, axis, angle: 0 });
  const rail = { kind: "slide" as const, pivot: o, axis: [1, 0, 0] as [number, number, number], travel: 0 }, reach = Math.sqrt(80 ** 2 - 50 ** 2);
  const bare: Assembly = { id: "leg", name: "Leg", members: [
    { object: "ground", parent: null, offset: o, turn: o }, { object: "carriage", parent: "ground", offset: [0, 0, 100], turn: o, joint: rail }, { object: "foot", parent: "ground", offset: o, turn: o, joint: rail },
    { object: "body", parent: "carriage", offset: o, turn: o, joint: { kind: "ball", pivot: o, rest: [0, 0, 0, 1] } }, { object: "abductor", parent: "body", offset: [0, 30, 0], turn: o, joint: hinge([1, 0, 0]) },
    { object: "thigh", parent: "abductor", offset: o, turn: o, joint: hinge([0, 1, 0]) }, { object: "shank", parent: "thigh", offset: [reach, 0, -50], turn: o, joint: hinge([0, 1, 0]) },
  ] };
  const poseOf = (id: string) => (id === "ground" ? IDENTITY_POSE : undefined), closed = closeLoop(bare, { member: "shank", at: [-reach, 0, -50], to: "foot", toAt: [0, 30, 0] }, undefined, poseOf);
  if ("reason" in closed) throw new Error(closed.reason);
  const leg = closed.assembly, parts: AnimationPart[] = leg.members.map((row) => ({ object: row.object, name: row.object }));
  const turned = (deg: number): { rotation: [number, number, number, number] } => ({ rotation: [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)] });
  for (const deg of [10, 40, 70, 100]) {
    const start = sampleAnimation({ fps: 12, keys: [{ t: 0, set: { carriage: 340, foot: 260, body: turned(deg) } }, { t: 0.5, set: { carriage: 345, foot: 265, body: turned(deg) } }] }, leg, poseOf, parts, { interference: false });
    check(`a film starts 340 mm away with the body turned ${deg}°`, !("issues" in start) && closureGapMm(start.frames[0]!.assembly, poseOf) < 0.001 && Math.abs(start.frames[0]!.poses.get("body")!.m[0] - Math.cos((deg * Math.PI) / 180)) < 1e-9, "issues" in start ? start.issues[0]!.reason : start.frames[0]!.poses.get("body"));
  }
}

done("pose loops: four-bar, crank-slider, toggle, line, limits, timing, save and animation ok");
