/**
 * Loops and couplings on every solve path. The walker files are not on this machine, so the fixture is built here:
 * a fixed body, coxa (hinge Z), thigh (hinge Y), shin (hinge Y at the knee), foot (hinge Y at the ankle). Rod A is
 * hinged on the coxa and pinned to a rocker hinged on the thigh at the knee; Rod B is hinged on the rocker and pinned
 * to the foot. The two parallelograms keep the foot level. The shin is the joint the loop leaves free.
 * Run: node --experimental-strip-types --no-warnings src/pose-loop-paths.test.ts
 */
import { jointAt, memberFields, solveAssembly, type Assembly, type Closure, type Member } from "./assembly.ts";
import { IDENTITY_POSE, relativePose, type Affine } from "./model-space.ts";
import { placeEdit, type AssemblyPart } from "./assembly-edit.ts";
import { declareCoupling } from "./gear-train.ts";
import { closureGapMm } from "./pose-loops.ts";
import { sampleAnimation, type AnimationPart } from "./pose-anim.ts";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
}
const poseOf = () => IDENTITY_POSE;
const names = (id: string) => id;
const L = 40, S = 40, H = 15;
const Y: [number, number, number] = [0, 1, 0];
const Z: [number, number, number] = [0, 0, 1];

function world(t: [number, number, number], m?: Affine["m"]): Affine {
  return { m: m ?? [1, 0, 0, 0, 1, 0, 0, 0, 1], t };
}
/** Ry, row-major, the layout applyPose reads. */
function ry(deg: number): Affine["m"] {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

const worlds: Record<string, Affine> = {
  Body: world([0, 0, 0]),
  Coxa: world([0, 0, 0]),
  Thigh: world([0, 0, 0]),
  Shin: world([L, 0, 0]),
  Foot: world([L + S, 0, 0]),
  Rocker: { m: ry(-90), t: [L, 0, 0] },
  "Rod A": world([0, 0, H]),
  "Rod B": world([L, 0, H]),
};
const parentOf: Record<string, string | null> = {
  Body: null, Coxa: "Body", Thigh: "Coxa", Shin: "Thigh", Foot: "Shin", Rocker: "Thigh", "Rod A": "Coxa", "Rod B": "Rocker",
};
const axisOf: Record<string, [number, number, number] | null> = {
  Body: null, Coxa: Z, Thigh: Y, Shin: Y, Foot: Y, Rocker: Y, "Rod A": Y, "Rod B": Y,
};

function hinge(id: string): Member {
  const parent = parentOf[id] ?? null;
  const rel = parent ? relativePose(worlds[parent]!, worlds[id]!) : { m: worlds[id]!.m, t: [0, 0, 0] as [number, number, number] };
  const fields = memberFields(rel);
  const axis = axisOf[id];
  return {
    object: id, parent, offset: fields.offset, turn: fields.turn,
    ...(axis ? { joint: { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis, angle: 0, min: -360, max: 360 } } : {}),
  };
}
const members = Object.keys(parentOf).map(hinge);
const closures: Closure[] = [
  { id: "loop_a", kind: "pin", a: { member: "Rod A", at: [L, 0, 0] }, b: { member: "Rocker", at: [H, 0, 0] } },
  { id: "loop_b", kind: "pin", a: { member: "Rod B", at: [S, 0, 0] }, b: { member: "Foot", at: [0, 0, H] } },
];
const leg: Assembly = { id: "leg", name: "Leg", members, closures };
const animParts: AnimationPart[] = members.map((member) => ({ object: member.object, name: member.object }));
const JOINTS = ["Coxa", "Thigh", "Shin", "Foot", "Rocker", "Rod A", "Rod B"];

function ang(assembly: Assembly, id: string): number {
  return jointAt(assembly.members.find((row) => row.object === id)?.joint);
}
function movedLine(before: Assembly, after: Assembly): string {
  return JOINTS.filter((id) => Math.abs(ang(after, id) - ang(before, id)) > 1e-3)
    .map((id) => `${id} ${ang(before, id).toFixed(3)} -> ${ang(after, id).toFixed(3)}`)
    .join(", ") || "(none)";
}
function worldOf(assembly: Assembly): { assemblies: Assembly[]; parts: AssemblyPart[] } {
  const poses = solveAssembly(assembly, poseOf).poses;
  const parts: AssemblyPart[] = assembly.members.map((member) => ({ id: member.object, name: member.object, modelPose: poses.get(member.object) ?? IDENTITY_POSE }));
  return { assemblies: [assembly], parts };
}

check("the fixture builds closed", closureGapMm(leg, poseOf) <= 1e-9, closureGapMm(leg, poseOf).toExponential(3));

// Bug 1. Keying the thigh is a real pose of this parallelogram. The animation must accept it, and the shin, which the
// loop leaves free, stays where it was. Keying the shin or the coxa is the same solve and stays accepted.
{
  const play = (label: string, set: Record<string, number>) => {
    const played = sampleAnimation({ fps: 10, keys: [{ t: 0, set: { Thigh: 0, ...set } }, { t: 0.5, set }] }, leg, poseOf, animParts);
    if ("issues" in played) {
      console.log(`${label}: REFUSED ${played.issues.map((issue) => issue.reason).join(" | ")}`);
      return played;
    }
    const last = played.frames.at(-1)!.assembly;
    console.log(`${label}: gap ${closureGapMm(last, poseOf).toExponential(3)} solver moved ${movedLine(leg, last)}`);
    return played;
  };
  const thigh = play("bug 1 key thigh -20", { Thigh: -20 });
  const thighOk = !("issues" in thigh) ? thigh.frames.at(-1)!.assembly : null;
  check("keying the thigh to -20 is accepted, not a dead point", thighOk !== null && !("issues" in thigh), "issues" in thigh ? thigh.issues.map((issue) => issue.reason).join(" | ") : "");
  check("keying the thigh leaves the free shin where it was", thighOk !== null && Math.abs(ang(thighOk, "Shin")) < 0.05 && Math.abs(ang(thighOk, "Thigh") + 20) < 0.05 && closureGapMm(thighOk, poseOf) <= 1e-4, thighOk ? `shin ${ang(thighOk, "Shin").toFixed(3)} gap ${closureGapMm(thighOk, poseOf).toExponential(3)}` : "refused");
  const withShin = play("bug 1 key thigh -20 shin 0", { Thigh: -20, Shin: 0 });
  const withShinOk = !("issues" in withShin) ? withShin.frames.at(-1)!.assembly : null;
  check("keying the thigh and the shin is accepted, and the shin stays at its key", withShinOk !== null && Math.abs(ang(withShinOk, "Shin")) < 0.05 && Math.abs(ang(withShinOk, "Thigh") + 20) < 0.05 && closureGapMm(withShinOk, poseOf) <= 1e-4, "issues" in withShin ? withShin.issues.map((issue) => issue.reason).join(" | ") : "");
  const far = play("bug 1 key thigh -150", { Thigh: -150 });
  const farOk = !("issues" in far) ? far.frames.at(-1)!.assembly : null;
  check("a large keyed thigh still leaves the free shin", farOk !== null && Math.abs(ang(farOk, "Shin")) < 0.05 && closureGapMm(farOk, poseOf) <= 1e-4, farOk ? `shin ${ang(farOk, "Shin").toFixed(3)}` : "issues" in far ? far.issues.map((issue) => issue.reason).join(" | ") : "");
  const shin = play("bug 1 key shin -20", { Shin: -20 });
  const coxa = play("bug 1 key coxa -20", { Coxa: -20 });
  check("keying the shin is accepted and closes", !("issues" in shin) && closureGapMm(shin.frames.at(-1)!.assembly, poseOf) <= 1e-4, "issues" in shin ? shin.issues.map((issue) => issue.reason).join(" | ") : "");
  check("keying the coxa is accepted and closes", !("issues" in coxa) && closureGapMm(coxa.frames.at(-1)!.assembly, poseOf) <= 1e-4 && Math.abs(ang(coxa.frames.at(-1)!.assembly, "Coxa") + 20) < 0.05, "issues" in coxa ? coxa.issues.map((issue) => issue.reason).join(" | ") : "");
}

// Bug 2. model_place reach must close every loop the chain touches. A reach on the shin already moves the chain; the
// rods, the rocker and the foot have to move with it, and the reply has to name those angles. A reach on the foot
// holds the foot, which the loop sets: that is the dead-point sentence at 0.0°, and the loop can still close.
{
  const posed = worldOf(leg);
  const plate = { assemblies: posed.assemblies, parts: posed.parts, params: {}, box: () => null, centre: () => undefined };
  const part = (id: string) => posed.parts.find((row) => row.id === id)!;
  const shinPose = solveAssembly(leg, poseOf).poses.get("Shin")!;
  const ankle: [number, number, number] = [shinPose.t[0] + S, shinPose.t[1], shinPose.t[2]];
  const shinReach = placeEdit(plate, part("Shin"), { object: "Shin", reach: { at: [S, 0, 0], to: [ankle[0] - 5, ankle[1], ankle[2] - 10] } });
  if (!shinReach.ok) console.log(`bug 2 shin reach: REFUSED ${shinReach.reason}`);
  else {
    const asm = shinReach.assemblies![0]!;
    const listed = ((shinReach.reply.angles ?? []) as { object: string }[]).map((row) => row.object);
    console.log(`bug 2 shin reach: gap ${closureGapMm(asm, poseOf).toExponential(3)} solver moved ${movedLine(leg, asm)} angles [${listed.join(", ")}]`);
    check("a reach on the shin closes both loops", closureGapMm(asm, poseOf) <= 1e-4, closureGapMm(asm, poseOf).toExponential(3));
    check("the shin reach reply names the rods, the rocker and the foot", ["Rod A", "Rocker", "Rod B", "Foot"].every((id) => listed.includes(id)), listed.join(", ") || "(none)");
  }
  if (!shinReach.ok) check("a reach on the shin closes both loops", false, shinReach.reason);
  const footPose = solveAssembly(leg, poseOf).poses.get("Foot")!;
  const footTo: [number, number, number] = [footPose.t[0] - 8, footPose.t[1], footPose.t[2] - 12];
  const footReach = placeEdit(plate, part("Foot"), { object: "Foot", reach: { at: [0, 0, 0], to: footTo } });
  if (!footReach.ok) console.log(`bug 2 foot reach: REFUSED ${footReach.reason}`);
  else console.log(`bug 2 foot reach: gap ${closureGapMm(footReach.assemblies![0]!, poseOf).toExponential(3)} solver moved ${movedLine(leg, footReach.assemblies![0]!)}`);
  check("a reach on the foot closes the loops instead of a dead point at 0°", footReach.ok && closureGapMm(footReach.assemblies![0]!, poseOf) <= 1e-4, footReach.ok ? closureGapMm(footReach.assemblies![0]!, poseOf).toExponential(3) : footReach.reason);
  const footAnim = sampleAnimation({ fps: 8, keys: [
    { t: 0, set: { Foot: { reach: { at: [0, 0, 0], to: [...footPose.t] as [number, number, number] } } } },
    { t: 0.5, set: { Foot: { reach: { at: [0, 0, 0], to: footTo } } } },
  ] }, leg, poseOf, animParts);
  if ("issues" in footAnim) console.log(`bug 2 foot reach in pose_animate: REFUSED ${footAnim.issues.map((issue) => issue.reason).join(" | ")}`);
  else console.log(`bug 2 foot reach in pose_animate: gap ${closureGapMm(footAnim.frames.at(-1)!.assembly, poseOf).toExponential(3)} solver moved ${movedLine(leg, footAnim.frames.at(-1)!.assembly)}`);
  check("a foot reach inside pose_animate closes the loops instead of a dead point", !("issues" in footAnim) && closureGapMm(footAnim.frames.at(-1)!.assembly, poseOf) <= 1e-4, "issues" in footAnim ? footAnim.issues.map((issue) => issue.reason).join(" | ") : "");
}

// Bug 3. A base of 48 teeth, a pinion of 12 at ratio -4, and a needle at ratio 1. Reaching through an arm on the base
// turns the base; the pinion and the needle have to follow, as they do when the base is keyed.
{
  const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
  const zHinge = (object: string, offset: [number, number, number]): Member => ({
    object, parent: "frame", offset, turn: [0, 0, 0],
    joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, min: -3600, max: 3600 },
  });
  let train: Assembly = { id: "train", name: "Train", members: [frame, zHinge("Base", [0, 0, 0]), zHinge("Pinion", [30, 0, 0]), zHinge("Needle", [0, 30, 0]), zHinge("Arm", [20, 0, 0])] };
  train = { ...train, members: train.members.map((row) => row.object === "Arm" ? { ...row, parent: "Base", offset: [20, 0, 0] } : row) };
  const withPinion = declareCoupling(train, solveAssembly(train, poseOf).poses, { driver: "Base", driven: "Pinion", kind: "ratio", ratio: -4 }, names);
  const coupled = "reason" in withPinion ? withPinion : declareCoupling(withPinion, solveAssembly(withPinion, poseOf).poses, { driver: "Base", driven: "Needle", kind: "ratio", ratio: 1 }, names);
  check("the base, the pinion and the needle couple", !("reason" in coupled), "reason" in coupled ? coupled.reason : "");
  if (!("reason" in coupled)) {
    const rig = coupled.members.map((member) => ({ object: member.object, name: member.object }));
    const keyed = sampleAnimation({ fps: 8, keys: [{ t: 0, set: { Base: 0 } }, { t: 0.5, set: { Base: 30 } }] }, coupled, poseOf, rig);
    if ("issues" in keyed) console.log(`bug 3 key base: REFUSED ${keyed.issues.map((issue) => issue.reason).join(" | ")}`);
    else console.log(`bug 3 key base: Base ${ang(keyed.frames.at(-1)!.assembly, "Base").toFixed(3)} Pinion ${ang(keyed.frames.at(-1)!.assembly, "Pinion").toFixed(3)} Needle ${ang(keyed.frames.at(-1)!.assembly, "Needle").toFixed(3)}`);
    check("keying the base carries the pinion and the needle", !("issues" in keyed) && Math.abs(ang(keyed.frames.at(-1)!.assembly, "Pinion") + 120) < 0.05 && Math.abs(ang(keyed.frames.at(-1)!.assembly, "Needle") - 30) < 0.05, "issues" in keyed ? keyed.issues.map((issue) => issue.reason).join(" | ") : "");
    const armPose = solveAssembly(coupled, poseOf).poses.get("Arm")!;
    const reached = sampleAnimation({ fps: 8, keys: [
      { t: 0, set: { Arm: { reach: { at: [10, 0, 0], to: [armPose.t[0] + 10, armPose.t[1], armPose.t[2]] } } } },
      { t: 0.5, set: { Arm: { reach: { at: [10, 0, 0], to: [armPose.t[0] + 10, armPose.t[1] + 15, armPose.t[2]] } } } },
    ] }, coupled, poseOf, rig);
    if ("issues" in reached) console.log(`bug 3 reach base: REFUSED ${reached.issues.map((issue) => issue.reason).join(" | ")}`);
    else {
      const last = reached.frames.at(-1)!.assembly;
      console.log(`bug 3 reach base: Base ${ang(last, "Base").toFixed(3)} Pinion ${ang(last, "Pinion").toFixed(3)} Needle ${ang(last, "Needle").toFixed(3)} Arm ${ang(last, "Arm").toFixed(3)}`);
      const base = ang(last, "Base"), pinion = ang(last, "Pinion"), needle = ang(last, "Needle");
      check("a reach that turns the base carries the pinion at -4 and the needle at 1", Math.abs(base) > 1 && Math.abs(pinion - (-4 * base)) < 0.05 && Math.abs(needle - base) < 0.05, `base ${base.toFixed(3)} pinion ${pinion.toFixed(3)} needle ${needle.toFixed(3)}`);
    }
    if ("issues" in reached) check("a reach that turns the base carries the pinion at -4 and the needle at 1", false, reached.issues.map((issue) => issue.reason).join(" | "));
  }
}

// Bug 4. model_place of the thigh to -20°. The loop sets the rods, the rocker and the foot. The shin is free, so it
// stays. The line below is the joints the solver moved.
{
  const posed = worldOf(leg);
  const plate = { assemblies: posed.assemblies, parts: posed.parts, params: {}, box: () => null, centre: () => undefined };
  const thigh = posed.parts.find((row) => row.id === "Thigh")!;
  const placed = placeEdit(plate, thigh, { object: "Thigh", angle: -20 });
  if (!placed.ok) console.log(`bug 4 model_place thigh -20: REFUSED ${placed.reason}`);
  else {
    const asm = placed.assemblies![0]!;
    console.log(`bug 4 joints the solver moved: ${movedLine(leg, asm)}`);
    console.log(`bug 4 gap ${closureGapMm(asm, poseOf).toExponential(3)} shin ${ang(asm, "Shin").toFixed(3)} coxa ${ang(asm, "Coxa").toFixed(3)}`);
    check("model_place of the thigh closes the loops", closureGapMm(asm, poseOf) <= 1e-4 && Math.abs(ang(asm, "Thigh") + 20) < 0.01, closureGapMm(asm, poseOf).toExponential(3));
    check("the free shin stays when the thigh is placed", Math.abs(ang(asm, "Shin")) < 0.05 && Math.abs(ang(asm, "Coxa")) < 0.05, `shin ${ang(asm, "Shin").toFixed(3)} coxa ${ang(asm, "Coxa").toFixed(3)}`);
    check("the loop moves Rod A, the rocker, Rod B and the foot", Math.abs(ang(asm, "Rod A")) > 5 && Math.abs(ang(asm, "Rocker")) > 5 && Math.abs(ang(asm, "Rod B")) > 1 && Math.abs(ang(asm, "Foot")) > 1, movedLine(leg, asm));
  }
  if (!placed.ok) {
    check("model_place of the thigh closes the loops", false, placed.reason);
    check("the free shin stays when the thigh is placed", false, placed.reason);
  }
}

if (failed) {
  console.error(`${failed} pose-loop-path checks failed`);
  process.exit(1);
}
console.log("pose loop paths: keyed thigh, reach, couplings and the free shin ok");
