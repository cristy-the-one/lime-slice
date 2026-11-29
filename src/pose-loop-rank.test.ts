/**
 * The loop rank (which joints a loop sets, and which stay free) is cached on the assembly structure and the driven
 * set. A hinge angle is posed into the member's offset and turn, and that does not rebuild the rank. A change to
 * members, joints, closures, couplings or the driven set does, and a stale rank is not used.
 * Run: node --experimental-strip-types --no-warnings src/pose-loop-rank.test.ts
 */
import { jointAt, memberFields, solveAssembly, type Assembly, type Closure, type Member } from "./assembly.ts";
import { IDENTITY_POSE, applyPose, relativePose, type Affine } from "./model-space.ts";
import { turnInAssembly } from "./pose.ts";
import { closureGapMm, loopRankBuilds, solveLoops } from "./pose-loops.ts";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
}
const poseOf = () => IDENTITY_POSE;
const RAD = Math.PI / 180;

function angle(assembly: Assembly, id: string): number {
  return jointAt(assembly.members.find((row) => row.object === id)?.joint);
}
function open(assembly: Assembly, id: string, delta: number): Assembly {
  const turned = turnInAssembly(assembly, id, delta);
  if ("reason" in turned) throw new Error(turned.reason);
  return turned;
}

// The level-foot leg from src/pose-loop-paths.test.ts. The rank leaves the shin free.
const L = 40, S = 40, H = 15;
const Y: [number, number, number] = [0, 1, 0];
const Z: [number, number, number] = [0, 0, 1];
function world(t: [number, number, number], mat?: Affine["m"]): Affine {
  return { m: mat ?? [1, 0, 0, 0, 1, 0, 0, 0, 1], t };
}
function ry(deg: number): Affine["m"] {
  const r = deg * RAD, c = Math.cos(r), s = Math.sin(r);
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
const leg: Assembly = {
  id: "leg", name: "Leg", members: Object.keys(parentOf).map(hinge),
  closures: [
    { id: "loop_a", kind: "pin", a: { member: "Rod A", at: [L, 0, 0] }, b: { member: "Rocker", at: [H, 0, 0] } },
    { id: "loop_b", kind: "pin", a: { member: "Rod B", at: [S, 0, 0] }, b: { member: "Foot", at: [0, 0, H] } },
  ],
};
const thigh = new Set(["Thigh"]);
check("the leg builds closed", closureGapMm(leg, poseOf) <= 1e-4, String(closureGapMm(leg, poseOf)));

const before = loopRankBuilds();
const leg20 = solveLoops(open(leg, "Thigh", -20), { driven: thigh, poseOf });
const leg10 = solveLoops(open(leg, "Thigh", -10), { driven: thigh, poseOf });
const afterPair = loopRankBuilds();
check("two solves with the same structure and driven set build the rank once", afterPair === before + 1, `before ${before} after ${afterPair}`);
check("that rank leaves the shin put and the loops closed", Math.abs(angle(leg20.assembly, "Shin")) < 0.05 && Math.abs(angle(leg10.assembly, "Shin")) < 0.05 && leg20.closed && leg10.closed, `shin ${angle(leg20.assembly, "Shin")} / ${angle(leg10.assembly, "Shin")} gaps ${leg20.gap} ${leg10.gap}`);

const opened = open(leg, "Thigh", -20);
const drivenBoth = solveLoops(opened, { driven: new Set(["Thigh", "Shin"]), poseOf });
check("a different driven set builds the rank again", loopRankBuilds() === afterPair + 1, `builds ${loopRankBuilds()}`);
check("the rebuilt rank still closes with the shin held", drivenBoth.closed && Math.abs(angle(drivenBoth.assembly, "Shin")) < 0.05, `shin ${angle(drivenBoth.assembly, "Shin")} gap ${drivenBoth.gap}`);

const withMember: Assembly = {
  ...opened,
  members: [...opened.members, { object: "extra", parent: "Body", offset: [0, 0, 0], turn: [0, 0, 0] }],
};
const memberBuilds = loopRankBuilds();
const memberSolved = solveLoops(withMember, { driven: thigh, poseOf });
check("a member change builds the rank again", loopRankBuilds() === memberBuilds + 1, `builds ${loopRankBuilds()}`);
check("the new member does not keep a stale rank from closing", memberSolved.closed && Math.abs(angle(memberSolved.assembly, "Shin")) < 0.05, `shin ${angle(memberSolved.assembly, "Shin")} gap ${memberSolved.gap}`);

const reparented: Assembly = {
  ...withMember,
  members: withMember.members.map((row) => row.object === "extra" ? { ...row, parent: "Coxa" } : row),
};
const parentBuilds = loopRankBuilds();
const parentSolved = solveLoops(reparented, { driven: thigh, poseOf });
check("reparenting a member builds the rank again", loopRankBuilds() === parentBuilds + 1, `builds ${loopRankBuilds()}`);
check("a reparented member does not keep a stale rank from closing", parentSolved.closed && Math.abs(angle(parentSolved.assembly, "Shin")) < 0.05, `shin ${angle(parentSolved.assembly, "Shin")} gap ${parentSolved.gap}`);

const movedJoint: Assembly = {
  ...opened,
  members: opened.members.map((row) => row.object === "Foot" && row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, max: 300 } } : row),
};
const jointBuilds = loopRankBuilds();
const jointSolved = solveLoops(movedJoint, { driven: thigh, poseOf });
check("a joint change builds the rank again", loopRankBuilds() === jointBuilds + 1, `builds ${loopRankBuilds()}`);
check("the new joint limits still close", jointSolved.closed && Math.abs(angle(jointSolved.assembly, "Shin")) < 0.05, `gap ${jointSolved.gap}`);

const hinged: Assembly = {
  ...opened,
  members: [...opened.members, { object: "spare", parent: "Body", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0, min: -360, max: 360 } }],
};
const spareBuilds = loopRankBuilds();
const spareSolved = solveLoops(hinged, { driven: thigh, poseOf });
const tilted: Assembly = {
  ...hinged,
  members: hinged.members.map((row) => row.object === "spare" && row.joint?.kind === "hinge" ? { ...row, joint: { ...row.joint, axis: [0, 0, 1] } } : row),
};
const axisBuilds = loopRankBuilds();
const axisSolved = solveLoops(tilted, { driven: thigh, poseOf });
check("adding a joint builds the rank again", axisBuilds === spareBuilds + 1, `builds ${axisBuilds}`);
check("a joint axis change builds the rank again", loopRankBuilds() === axisBuilds + 1, `builds ${loopRankBuilds()}`);
check("an axis change off the loop still closes", spareSolved.closed && axisSolved.closed && Math.abs(angle(axisSolved.assembly, "Shin")) < 0.05, `gaps ${spareSolved.gap} ${axisSolved.gap}`);

const coupled: Assembly = { ...opened, couplings: [{ driver: "Rod A", driven: "Rod B", ratio: 1, kind: "ratio" }] };
const couplingBuilds = loopRankBuilds();
solveLoops(coupled, { driven: thigh, poseOf });
check("a coupling change builds the rank again", loopRankBuilds() === couplingBuilds + 1, `builds ${loopRankBuilds()}`);

// The parallelogram rank leaves the shin free. A pin that only the shin can reach must build a new rank and move it.
const bent = open(open(leg, "Thigh", -20), "Shin", 25);
const tip = applyPose(solveAssembly(bent, poseOf).poses.get("Shin")!, [S, 0, 0]);
const shinPin: Closure = { id: "loop_shin", kind: "pin", a: { member: "Shin", at: [S, 0, 0] }, b: { member: "Body", at: [tip[0], tip[1], tip[2]] } };
const serial = { ...opened, closures: [shinPin] };
const serialBuilds = loopRankBuilds();
const serialSolved = solveLoops(serial, { driven: new Set(["Thigh", "Coxa"]), poseOf });
const shin = angle(serialSolved.assembly, "Shin");
check("a closure change builds the rank again", loopRankBuilds() === serialBuilds + 1, `builds ${loopRankBuilds()}`);
check("the new rank moves the shin onto the pin", serialSolved.closed && Math.abs(shin - 25) < 0.05 && Math.abs(angle(serialSolved.assembly, "Thigh") + 20) < 0.05, `shin ${shin} thigh ${angle(serialSolved.assembly, "Thigh")} gap ${serialSolved.gap}`);

if (failed) {
  console.error(`${failed} pose-loop rank checks failed`);
  process.exit(1);
}
console.log("pose loop rank: cached across joint values, dropped when the structure or the driven set changes");
