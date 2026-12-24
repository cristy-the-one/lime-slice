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
import { solvePose } from "./pose.ts";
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

// Found 2026-12-24 on 8.11.0. A crank turned through its handle: a rod hinged on the shaft is pinned to a wing hinged
// on the frame, and the handle is fixed on the shaft. One reach past 30 to 40 degrees was refused as a dead point,
// where the same angle given to the shaft closed. In the window every moment of a drag is solved from where it began, so
// a push stopped there too. In an animation, a reach on the handle was refused for having no joint of its own.
{
  const fixed = (object: string, parent: string | null): Member => ({ object, parent, offset: [0, 0, 0], turn: [0, 0, 0] });
  const pinned = (object: string, parent: string, pivot: [number, number, number]): Member => ({ ...fixed(object, parent), joint: { kind: "hinge", pivot, axis: Y, angle: 0 } });
  /** Crank 10, rod `rod`, wing 30, the wing's pivot 60 from the shaft: with a rod of 60 the shaft turns all the way round. */
  const linkage = (rod: number): Assembly => {
    const t = (rod * rod - 30 * 30 + 50 * 50) / 100, h = Math.sqrt(rod * rod - t * t);
    const meet: [number, number, number] = [10 + t, 0, h];
    return {
      id: "crank", name: "Crank", members: [fixed("m0", null), pinned("m1", "m0", [0, 0, 0]), fixed("m2", "m1"), pinned("m3", "m1", [10, 0, 0]), pinned("m4", "m0", [60, 0, 0])],
      closures: [{ id: "loop_1", kind: "pin", a: { member: "m3", at: meet }, b: { member: "m4", at: meet } }],
    };
  };
  const named: Record<string, string> = { m0: "Frame", m1: "Shaft", m2: "Handle", m3: "Rod", m4: "Wing" };
  const grab: [number, number, number] = [0, -8, 25];
  const around = (deg: number): [number, number, number] => [25 * Math.sin(deg * Math.PI / 180), -8, 25 * Math.cos(deg * Math.PI / 180)];
  const place = (assembly: Assembly, id: string, input: Record<string, unknown>) => {
    const posed = worldOf(assembly);
    const parts = posed.parts.map((row) => ({ ...row, name: named[row.id]! }));
    return placeEdit({ assemblies: posed.assemblies, parts, params: {}, box: () => null, centre: () => undefined }, parts.find((row) => row.id === id)!, { object: id, ...input });
  };
  const turnOf = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  const crank = linkage(60);
  const missed: string[] = [];
  for (let deg = 10; deg < 360; deg += 10) {
    const reached = place(crank, "m2", { reach: { at: grab, to: around(deg) } });
    const turned = place(crank, "m1", { angle: deg });
    if (!reached.ok || !turned.ok) { missed.push(`${deg}: ${!reached.ok ? reached.reason : !turned.ok ? turned.reason : ""}`); continue; }
    const one = reached.assemblies![0]!, other = turned.assemblies![0]!;
    const same = turnOf(ang(one, "m1"), deg) < 0.2 && ["m3", "m4"].every((id) => turnOf(ang(one, id), ang(other, id)) < 0.2);
    if (reached.reply.reached !== true || closureGapMm(one, poseOf) > 1e-4 || !same) missed.push(`${deg}: gap ${closureGapMm(one, poseOf).toExponential(2)} shaft ${ang(one, "m1").toFixed(2)} wing ${ang(one, "m4").toFixed(2)} for ${ang(other, "m4").toFixed(2)}`);
  }
  check("one reach takes the handle anywhere round the turn, to the pose the shaft's own angle gives", missed.length === 0, missed.join(" | "));
  const drag = solvePose(crank, poseOf, "m2", grab, around(120));
  check("a drag in the window goes on past 40 degrees from where it began", !("reason" in drag) && drag.reached && closureGapMm(drag.assembly, poseOf) <= 1e-4, "reason" in drag ? drag.reason : String(drag.distance));

  // A rod too short to let the shaft round: past 55.8 degrees there is no pose, and the refusal says that, by name.
  const short = linkage(25);
  const near = place(short, "m2", { reach: { at: grab, to: around(50) } });
  check("a short rod lets the handle go as far as the linkage does", near.ok && near.reply.reached === true, near.ok ? "" : near.reason);
  const past = place(short, "m2", { reach: { at: grab, to: around(100) } });
  const said = past.ok ? "it was accepted" : past.reason;
  const stopAt = Number(/cannot close past (-?[\d.]+)°/.exec(said)?.[1]);
  check("a reach past a real dead point names the parts and where it is", !past.ok && /between Rod and Wing/.test(said) && Math.abs(stopAt - 55.8) < 0.3, said);

  // The same linkage behind a gear: the handle sits on a pinion that turns the shaft at -1:2, so both go together.
  const pinion: Assembly = { ...crank, members: [...crank.members.map((row) => row.object === "m2" ? { ...row, parent: "m5" } : row), { ...pinned("m5", "m0", [0, 0, 0]) }] };
  const geared = declareCoupling(pinion, solveAssembly(pinion, poseOf).poses, { driver: "m5", driven: "m1", kind: "ratio", ratio: -0.5 }, (id) => named[id] ?? id);
  check("the pinion couples to the shaft", !("reason" in geared), "reason" in geared ? geared.reason : "");
  if (!("reason" in geared)) {
    const wrong: string[] = [];
    for (const deg of [30, 90, 120, 170, -90, -170]) {
      const pulled = solvePose(geared, poseOf, "m2", grab, around(deg));
      if ("reason" in pulled) { wrong.push(`${deg}: ${pulled.reason}`); continue; }
      const shaft = ang(pulled.assembly, "m1");
      if (!pulled.reached || closureGapMm(pulled.assembly, poseOf) > 1e-4 || turnOf(ang(pulled.assembly, "m5"), deg) > 0.2 || Math.abs(shaft + deg / 2) > 0.2) wrong.push(`${deg}: pinion ${ang(pulled.assembly, "m5").toFixed(2)} shaft ${shaft.toFixed(2)}`);
    }
    check("one reach turns a geared shaft with a loop on it, and the gear keeps its ratio", wrong.length === 0, wrong.join(" | "));

    // Found 2026-12-24 on 8.11.0, on a crane whose handle is geared 36:16 to its crankshaft: half a turn from where the
    // push began the handle came to the same place from the other side, and the shaft, the wheels and the wings snapped.
    // A drag passes the pose it last showed, and the joints go on from there: two turns one way, back, and on past where
    // it began, with a hand that trembles about the half turn.
    const way = [...Array.from({ length: 72 }, (_, k) => (k + 1) * 10), 700, 600, 480, 360, 250, 185, 176, 184, 175, 186, 90, 0, -120, -175, -186, -178, -300, -400].flatMap((deg, k, all) => {
      const from = k ? all[k - 1]! : 0, n = Math.max(1, Math.ceil(Math.abs(deg - from) / 12));
      return Array.from({ length: n }, (_, i) => from + ((deg - from) * (i + 1)) / n);
    });
    let last: Assembly | undefined;
    const snapped: string[] = [];
    for (const deg of way) {
      const pushed = solvePose(geared, poseOf, "m2", grab, around(deg), undefined, undefined, undefined, last);
      if ("reason" in pushed) { snapped.push(`${deg.toFixed(0)}: ${pushed.reason}`); break; }
      const shaft = ang(pushed.assembly, "m1"), before = last ? ang(last, "m4") : 0;
      if (Math.abs(ang(pushed.assembly, "m5") - deg) > 0.2 || Math.abs(shaft + deg / 2) > 0.2 || Math.abs(ang(pushed.assembly, "m4") - before) > 6 || closureGapMm(pushed.assembly, poseOf) > 1e-4) snapped.push(`${deg.toFixed(0)}: pinion ${ang(pushed.assembly, "m5").toFixed(1)} shaft ${shaft.toFixed(1)} wing ${before.toFixed(1)} -> ${ang(pushed.assembly, "m4").toFixed(1)}`);
      last = pushed.assembly;
    }
    check("a push goes on past half a turn, round and round and back, and nothing snaps", snapped.length === 0, `${snapped.length} of ${way.length}: ${snapped.slice(0, 4).join(" | ")}`);
    const whole = solvePose(geared, poseOf, "m2", grab, around(190));
    check("one reach with no pose before it takes the shorter way, as before", !("reason" in whole) && Math.abs(ang(whole.assembly, "m5") + 170) < 0.2, "reason" in whole ? whole.reason : ang(whole.assembly, "m5").toFixed(2));
  }

  // A handle that may turn from 0 to 350 degrees stays at its stop when the hand goes past it.
  {
    const stopped: Assembly = { ...crank, closures: undefined, members: crank.members.map((row) => row.object === "m1" ? { ...row, joint: { ...row.joint!, min: 0, max: 350 } as Member["joint"] } : row) };
    let last: Assembly | undefined;
    for (let deg = 10; deg <= 370; deg += 10) { const pushed = solvePose(stopped, poseOf, "m2", grab, around(deg), undefined, undefined, undefined, last); if ("reason" in pushed) throw new Error(pushed.reason); last = pushed.assembly; }
    check("a push past a stop stays at the stop, not at the other end", Math.abs(ang(last!, "m1") - 350) < 0.01, ang(last!, "m1").toFixed(2));
  }

  // The handle dragged in an animation: once round in quarter turns, at a coarse and a usual frame rate.
  const parts: AnimationPart[] = crank.members.map((member) => ({ object: member.object, name: named[member.object]! }));
  for (const fps of [6, 24]) {
    const keys = [0, 45, 90, 135, 180, 225, 270, 315, 360].map((deg, k) => ({ t: k * 0.25, set: { Handle: { reach: { at: grab, to: around(deg) } } } }));
    const played = sampleAnimation({ fps, keys }, crank, poseOf, parts);
    if ("issues" in played) { check(`the handle turns the shaft in an animation at ${fps} fps`, false, played.issues.map((issue) => issue.reason).join(" | ")); continue; }
    const worst = Math.max(...played.frames.map((frame) => closureGapMm(frame.assembly, poseOf)));
    const half = played.frames.find((frame) => Math.abs(frame.time - 1) < 1e-9)?.assembly;
    check(`the handle turns the shaft in an animation at ${fps} fps`, worst <= 0.01 && half !== undefined && turnOf(ang(half, "m1"), 180) < 0.5 && played.keys.every((key) => key.reached !== false), `gap ${worst} shaft ${half ? ang(half, "m1").toFixed(2) : "no frame"} ${JSON.stringify(played.keys.map((key) => key.distanceMm))}`);
  }
  const still = sampleAnimation({ fps: 6, keys: [{ t: 0, set: { Frame: { reach: { at: [0, 0, 0], to: [5, 0, 0] } } } }] }, crank, poseOf, parts);
  check("a part no joint carries still cannot be reached with", "issues" in still && still.issues.length > 0);
  const angle = sampleAnimation({ fps: 6, keys: [{ t: 0, set: { Handle: 30 } }] }, crank, poseOf, parts);
  check("a fixed part still takes no angle", "issues" in angle && /no movable joint/.test(angle.issues[0]!.reason), "issues" in angle ? angle.issues[0]!.reason : "accepted");
}

// A grip that spins on its own pin on a crank, the crank fixed on a hinged shaft (the snail, 2026-12-25: a pull on it moved
// nothing). It goes with the crank. An arm on the same shaft is no grip, and neither is a geared part.
{
  const D = Math.PI / 180;
  const on = (object: string, parent: string | null, offset: [number, number, number], joint?: Member["joint"]): Member => ({ object, parent, offset, turn: [0, 0, 0], ...(joint ? { joint } : {}) });
  const spin = { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 0 };
  const poseOf = () => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number], t: [0, 0, 0] as [number, number, number] });
  const crank: Assembly = { id: "g", name: "g", members: [on("frame", null, [0, 0, 0]), on("shaft", "frame", [0, 0, 0], spin), on("crank", "shaft", [0, 0, 0]), on("grip", "crank", [22, 0, 0], spin), on("arm", "crank", [22, 0, 0], spin)] };
  const at = (deg: number, r = 22): [number, number, number] => [r * Math.cos(deg * D), r * Math.sin(deg * D), 0];
  const angle = (assembly: Assembly, id: string) => { const joint = assembly.members.find((row) => row.object === id)!.joint; return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN; };
  const middle = solvePose(crank, poseOf, "grip", [0, 0, 0], at(90));
  check("a pull on a grip's middle turns its crank", !("reason" in middle) && middle.reached && Math.abs(angle(middle.assembly, "shaft") - 90) < 0.2 && angle(middle.assembly, "grip") === 0, "reason" in middle ? middle.reason : `${angle(middle.assembly, "shaft")} ${middle.distance}`);
  // Where a hand takes it: on its outside, 5 mm from its pin.
  const edge = solvePose(crank, poseOf, "grip", [5, 0, 0], at(120, 27));
  check("and so does one on its outside", !("reason" in edge) && edge.reached && Math.abs(angle(edge.assembly, "shaft") - 120) < 0.2 && angle(edge.assembly, "grip") === 0, "reason" in edge ? edge.reason : `${angle(edge.assembly, "shaft")} ${angle(edge.assembly, "grip")}`);
  const tip = solvePose(crank, poseOf, "arm", [40, 0, 0], [22, 40, 0]);
  check("an arm on the same crank bends at its own hinge, and the crank stands", !("reason" in tip) && tip.reached && Math.abs(angle(tip.assembly, "arm") - 90) < 0.2 && angle(tip.assembly, "shaft") === 0, "reason" in tip ? tip.reason : `${angle(tip.assembly, "arm")} ${angle(tip.assembly, "shaft")}`);
  const short = solvePose({ ...crank, members: crank.members.map((row) => row.object === "grip" ? { ...row, joint: { ...spin, min: -45, max: 45 } } : row) }, poseOf, "grip", [5, 0, 0], [22 + 5 * Math.cos(30 * D), 2.5, 0]);
  check("a short toe with stops is an arm too", !("reason" in short) && short.reached && Math.abs(angle(short.assembly, "grip") - 30) < 0.5 && angle(short.assembly, "shaft") === 0, "reason" in short ? short.reason : `${angle(short.assembly, "grip")} ${angle(short.assembly, "shaft")}`);
  const kept = solvePose(crank, poseOf, "grip", [5, 0, 0], [22, 5, 0], undefined, { from: "grip" });
  check("a reach told where to stop is asked nothing else", "reason" in kept, "reason" in kept ? "" : "it moved");
  const parts = crank.members.map((row) => ({ id: row.object, name: row.object, modelPose: poseOf(), hasMesh: true })) as unknown as Parameters<typeof placeEdit>[0]["parts"];
  const placed = placeEdit({ assemblies: [crank], parts, params: {}, box: () => null, centre: () => undefined }, parts.find((row) => row.id === "grip")!, { object: "grip", reach: { at: [0, 0, 0], to: at(90) } });
  check("the reply names the shaft's angle", placed.ok && placed.reply.reached === true && JSON.stringify(placed.reply.angles).includes('"shaft"'), placed.ok ? JSON.stringify(placed.reply.angles) : placed.reason);
}

if (failed) {
  console.error(`${failed} pose-loop-path checks failed`);
  process.exit(1);
}
console.log("pose loop paths: keyed thigh, reach, couplings and the free shin ok");
