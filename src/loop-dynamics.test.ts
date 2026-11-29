/**
 * Loop dynamics, D-L1 (docs/plan-loop-dynamics.md): coordinate partitioning on the unit assemblies.
 * Run: node --experimental-strip-types --no-warnings src/loop-dynamics.test.ts
 */
import { cpus, platform, release } from "node:os";
import { jointAt, solveAssembly, type Assembly, type Closure, type Member } from "./assembly.ts";
import { box } from "./box-mesh.ts";
import { buildSystem, jointRate, runLoop, Stepper, type DynamicsInputs, type DynPart, type System } from "./dynamics.ts";
import { loopAnalyticColumns } from "./loop-dynamics.ts";
import { motionJob, prepareMotion, runMotion, type MotionReport, type MotionSpec } from "./motion.ts";
import { clockMeshes } from "./escapement-parts.ts";
import { escapeWheel, graham, restPose } from "./graham.ts";
import { sampleAnimation } from "./pose-anim.ts";
import { IDENTITY_POSE } from "./model-space.ts";
import { closureGapMm, loopNumericJacobian, solveLoops } from "./pose-loops.ts";
import { moveSlide, turnHinge, turnInAssembly } from "./pose.ts";

let failed = 0;
function check(name: string, cond: boolean, detail: unknown = ""): void {
  if (cond) { console.log(`ok   ${name}`); return; }
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const RAD = Math.PI / 180;
const DT = 5e-5;
const PLA = 1.24;
const frame: Member = { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] };
const inputs = (over: Partial<DynamicsInputs> = {}): DynamicsInputs => ({ densityGCm3: PLA, friction: 0, pinRadiusMm: 1.5, restitution: 0, viscous: 0, ...over });

function hingeY(object: string, parent: string, angle: number): Member {
  const rest: Member = { object, parent, offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0 } };
  const moved = turnHinge(rest, angle);
  if ("reason" in moved) throw new Error(moved.reason);
  return moved;
}

/** zr(θ) = r sinθ − sqrt(L² − (r cosθ)²), r = 35, L = 110. */
function zrOf(theta: number): number {
  const r = 35, L = 110;
  return r * Math.sin(theta * RAD) - Math.sqrt(Math.max(0, L * L - (r * Math.cos(theta * RAD)) ** 2));
}

function crankSlider(theta: number): Assembly {
  const r = 35, L = 110, zr = zrOf(theta);
  const crank = hingeY("crank", "frame", theta);
  const crankPose = solveAssembly({ id: "b", name: "b", members: [frame, crank] }, () => IDENTITY_POSE).poses.get("crank")!;
  const p = [-crankPose.t[0], -crankPose.t[1], zr - crankPose.t[2]];
  const m = crankPose.m;
  const inv = [m[0]! * p[0]! + m[3]! * p[1]! + m[6]! * p[2]!, m[1]! * p[0]! + m[4]! * p[1]! + m[7]! * p[2]!, m[2]! * p[0]! + m[5]! * p[1]! + m[8]! * p[2]!];
  const alpha = Math.atan2(inv[2]!, inv[0]! - r) * 180 / Math.PI;
  const link = turnHinge({ object: "Link L", parent: "crank", offset: [r, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0 } }, alpha);
  if ("reason" in link) throw new Error(link.reason);
  const ram = moveSlide({ object: "Ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0 } }, zr);
  if ("reason" in ram) throw new Error(ram.reason);
  const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "Link L", at: [L, 0, 0] }, b: { member: "Ram", at: [0, 0, 0] } };
  return close({ id: "press", name: "Press", members: [frame, crank, link, ram], closures: [closure] }, "crank");
}

function close(assembly: Assembly, driven: string): Assembly {
  const solved = solveLoops(assembly, { driven: new Set([driven]) });
  if (solved.gap > 1e-4) throw new Error(`${assembly.name} did not close: gap ${solved.gap} mm`);
  return solved.assembly;
}

function fourBar(): Assembly {
  const a = 40, b = 100, c = 70, d = 90, phi0 = 50;
  const crankTip = [a * Math.cos(phi0 * RAD), 0, a * Math.sin(phi0 * RAD)];
  let psi = 0, best = Infinity;
  for (let deg = -170; deg <= 170; deg += 0.05) {
    const tip = [d + c * Math.cos(deg * RAD), 0, c * Math.sin(deg * RAD)];
    const dist = Math.hypot(tip[0]! - crankTip[0]!, tip[2]! - crankTip[2]!);
    if (Math.abs(dist - b) < best) { best = Math.abs(dist - b); psi = deg; }
  }
  if (!(best < 0.05)) throw new Error(`four-bar did not close: ${best}`);
  const crank = hingeY("crank", "frame", phi0);
  const rocker = turnHinge({ object: "rocker", parent: "frame", offset: [d, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0 } }, psi);
  if ("reason" in rocker) throw new Error(rocker.reason);
  const rockerTip = [d + c * Math.cos(psi * RAD), 0, c * Math.sin(psi * RAD)];
  const alpha = Math.atan2(rockerTip[2]! - crankTip[2]!, rockerTip[0]! - crankTip[0]!) * 180 / Math.PI - phi0;
  const coupler = turnHinge({ object: "coupler", parent: "crank", offset: [a, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0 } }, alpha);
  if ("reason" in coupler) throw new Error(coupler.reason);
  const closure: Closure = { id: "loop_1", kind: "pin", a: { member: "coupler", at: [b, 0, 0] }, b: { member: "rocker", at: [c, 0, 0] } };
  return close({ id: "bar", name: "Four-bar", members: [frame, crank, coupler, rocker], closures: [closure] }, "crank");
}

function lineSlot(): Assembly {
  const r = 40, L = 90, theta = 160;
  const zr = r * Math.sin(theta * RAD) - Math.sqrt(L * L - (r * Math.cos(theta * RAD)) ** 2);
  const crank = hingeY("crank", "frame", theta);
  const crankPose = solveAssembly({ id: "s", name: "s", members: [frame, crank] }, () => IDENTITY_POSE).poses.get("crank")!;
  const p = [-crankPose.t[0], -crankPose.t[1], zr - crankPose.t[2]];
  const m = crankPose.m;
  const inv = [m[0]! * p[0]! + m[3]! * p[1]! + m[6]! * p[2]!, m[1]! * p[0]! + m[4]! * p[1]! + m[7]! * p[2]!, m[2]! * p[0]! + m[5]! * p[1]! + m[8]! * p[2]!];
  const alpha = Math.atan2(inv[2]!, inv[0]! - r) * 180 / Math.PI;
  const link = turnHinge({ object: "link", parent: "crank", offset: [r, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, -1, 0], angle: 0 } }, alpha);
  if ("reason" in link) throw new Error(link.reason);
  const slot: Member = { object: "slot", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0] };
  const closure: Closure = { id: "loop_1", kind: "line", a: { member: "link", at: [L, 0, 0] }, b: { member: "slot", at: [0, 0, 0], along: [0, 0, 1] } };
  return close({ id: "slot", name: "Slot", members: [frame, crank, link, slot], closures: [closure] }, "crank");
}

function twinPress(theta: number): Assembly {
  const base = crankSlider(theta);
  const link = base.members.find((member) => member.object === "Link L")!;
  const y = 30;
  const twin: Member = { ...link, object: "Link R", offset: [link.offset[0], link.offset[1] + y, link.offset[2]], joint: link.joint ? { ...link.joint } : undefined };
  const pin = base.closures![0]!;
  return close({
    ...base,
    id: "twin",
    members: [...base.members, twin],
    closures: [pin, { id: "loop_2", kind: "pin", a: { member: "Link R", at: [pin.a.at[0], pin.a.at[1] - y, pin.a.at[2]] }, b: { member: "Ram", at: [0, 0, 0] } }],
  }, "crank");
}

function partsOf(assembly: Assembly): DynPart[] {
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  const length: Record<string, number> = { crank: assembly.id === "slot" ? 40 : assembly.id === "bar" ? 40 : 35, "Link L": 110, "Link R": 110, link: 90, coupler: 100, rocker: 70 };
  return assembly.members.map((member) => {
    const along = length[member.object] ?? 16;
    const positions = member.object === "Ram" ? box(16, 16, 12) : member.object === "frame" || member.object === "slot" ? box(30, 8, 30) : box(along, 4, 4, [along / 2, 0, 0]);
    return { object: member.object, name: member.object, positions, pose: poses.get(member.object)! };
  });
}

function built(assembly: Assembly, over: Partial<DynamicsInputs> = {}) {
  return buildSystem(assembly, partsOf(assembly), inputs(over), (id) => id);
}

function columnError(assembly: Assembly): { worst: number; joints: string } {
  const numeric = loopNumericJacobian(assembly);
  const analytic = loopAnalyticColumns(assembly);
  if ("reason" in analytic) throw new Error(analytic.reason);
  let worst = 0;
  numeric.columns.forEach((column, j) => {
    const other = analytic.columns[j] ?? [];
    for (let i = 0; i < column.length; i += 1) worst = Math.max(worst, Math.abs((column[i] ?? 0) - (other[i] ?? 0)));
  });
  return { worst, joints: numeric.ids.join(",") };
}

interface Ran {
  maxGap: number;
  checkedGap: number;
  maxRamErr: number;
  energyRatio: number;
  rawRatio: number;
  residualRatio: number;
  e0: number;
  eMin: number;
  eMax: number;
  projections: number;
  projectionWork: number;
  endCrank: number;
  endT: number;
  stopped: string | null;
  marks: Map<number, number>;
  coords: number;
  independent: string;
  series: number;
}

function runAssembly(assembly: Assembly, seconds: number, dt: number, over: Partial<DynamicsInputs> = {}, crank = "crank"): Ran {
  const sys = built(assembly, over);
  if ("reason" in sys) throw new Error(sys.reason);
  const marks = new Map<number, number>();
  let maxGap = 0, checkedGap = 0, maxRamErr = 0, eMin = Infinity, eMax = -Infinity, rawMin = Infinity, rawMax = -Infinity, e0 = 0, steps = 0;
  const run = runLoop(sys, {
    seconds, dt, keepEvery: 1_000_000,
    onStep: (sample, stepper) => {
      const raw = stepper.kinetic() + stepper.potential(false);
      const e = raw + (stepper.ledger.out.projection ?? 0);
      if (sample.t === 0) e0 = e;
      eMin = Math.min(eMin, e);
      eMax = Math.max(eMax, e);
      rawMin = Math.min(rawMin, raw);
      rawMax = Math.max(rawMax, raw);
      maxGap = Math.max(maxGap, sample.gap);
      if (steps % 200 === 0) checkedGap = Math.max(checkedGap, closureGapMm(sys.loop!.assembly, () => IDENTITY_POSE));
      steps += 1;
      if (sample.joints.Ram !== undefined && sample.joints[crank] !== undefined) maxRamErr = Math.max(maxRamErr, Math.abs(sample.joints.Ram! - zrOf(sample.joints[crank]!)));
      for (const t of [0.5, 1, 1.5, 2]) if (!marks.has(t) && sample.t + 1e-9 >= t) marks.set(t, sample.joints[crank] ?? 0);
    },
  });
  if ("reason" in run) throw new Error(run.reason);
  checkedGap = Math.max(checkedGap, closureGapMm(run.assembly, () => IDENTITY_POSE));
  return {
    maxGap, checkedGap, maxRamErr, energyRatio: (eMax - eMin) / Math.abs(e0), rawRatio: (rawMax - rawMin) / Math.abs(e0),
    residualRatio: run.stepper.residual() / Math.abs(e0), e0, eMin, eMax,
    projections: run.projections, projectionWork: run.stepper.ledger.out.projection ?? 0,
    endCrank: jointAt(run.assembly.members.find((member) => member.object === crank)?.joint),
    endT: run.endedAtS, stopped: run.stopped, marks, coords: sys.coords.length, independent: run.independent, series: run.series.length,
  };
}

function report(label: string, row: Ran): void {
  console.log(`${label}: maxGap ${row.maxGap.toExponential(3)} mm (closureGapMm ${row.checkedGap.toExponential(3)}), projections ${row.projections}, projection work ${row.projectionWork.toExponential(3)}, (max E − min E)/|E(0)| ${row.rawRatio.toExponential(3)} (with the projection ledger ${row.energyRatio.toExponential(3)}, residual/|E0| ${row.residualRatio.toExponential(3)}, E0 ${row.e0.toExponential(3)}), end crank ${row.endCrank.toFixed(4)}° at ${row.endT.toFixed(4)} s, independent ${row.independent}, coords ${row.coords}${row.stopped ? `, stopped: ${row.stopped}` : ""}`);
}

const refused = built({ id: "r", name: "R", members: [frame, { object: "x", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } }, { object: "y", parent: "x", offset: [30, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } }] });
check("a moving joint with no closure is still refused", "reason" in refused && refused.reason.includes("is hinged on x, which moves"), "reason" in refused ? refused.reason : "built");

const slider = crankSlider(100);
const motion = prepareMotion(slider, partsOf(slider), { densityGCm3: PLA, friction: 0, viscous: 0 }, (id) => id);
check("prepareMotion accepts a crank-slider loop", !("reason" in motion), "reason" in motion ? motion.reason : "ran");

function finishJob(prepared: ReturnType<typeof prepareMotion>): MotionReport | { reason: string } {
  if ("reason" in prepared) return prepared;
  const job = motionJob(prepared, (id) => id);
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
}

{
  const prepared = prepareMotion(slider, partsOf(slider), { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.15, sweep: false, fps: 20, drive: { member: "crank", torqueNmm: 1 } }, (id) => id);
  const report = finishJob(prepared);
  check("a crank-slider run plays back", !("reason" in report) && !!report.animation, "reason" in report ? report.reason : "no keys");
  if (!("reason" in report) && report.animation) {
    const keyed = new Set(report.animation.keys.flatMap((key) => Object.keys(key.set ?? {})));
    check("playback keys the crank, and the ram and the link follow", keyed.has("crank") && !keyed.has("Ram") && !keyed.has("Link L"), [...keyed].join(","));
    const played = sampleAnimation(report.animation, slider, () => IDENTITY_POSE, partsOf(slider).map((part) => ({ object: part.object, name: part.name, positions: part.positions as Float32Array })), { interference: false });
    if ("issues" in played) check("playback samples the crank-slider", false, JSON.stringify(played.issues));
    else {
      const startRam = jointAt(slider.members.find((member) => member.object === "Ram")?.joint);
      const startLink = jointAt(slider.members.find((member) => member.object === "Link L")?.joint);
      let worst = 0, ramMoved = 0, linkMoved = 0;
      for (const frame of played.frames) {
        const theta = jointAt(frame.assembly.members.find((member) => member.object === "crank")?.joint);
        const travel = jointAt(frame.assembly.members.find((member) => member.object === "Ram")?.joint);
        const link = jointAt(frame.assembly.members.find((member) => member.object === "Link L")?.joint);
        worst = Math.max(worst, Math.abs(travel - zrOf(theta)), closureGapMm(frame.assembly, () => IDENTITY_POSE));
        ramMoved = Math.max(ramMoved, Math.abs(travel - startRam));
        linkMoved = Math.max(linkMoved, Math.abs(link - startLink));
      }
      console.log(`playback: ${played.frames.length} frames, ram moved ${ramMoved.toFixed(3)} mm, link moved ${linkMoved.toFixed(3)}°, worst pin or ram error ${worst.toExponential(3)} mm`);
      check("playback moves the ram and the link and holds the pin", ramMoved > 0.5 && linkMoved > 0.5 && worst <= 0.01, `ram ${ramMoved} link ${linkMoved} worst ${worst}`);
    }
    check("a loop run says the pins are frictionless and the links are rigid", report.leftOut.includes("closure pins are frictionless") && report.leftOut.includes("the links are rigid"), report.leftOut.join(" | "));
  }
}

{
  const limited = {
    ...slider,
    members: slider.members.map((member) => member.object === "crank" && member.joint?.kind === "hinge" ? { ...member, joint: { ...member.joint, min: 90, max: 110 } } : member),
  };
  const stopped = finishJob(prepareMotion(limited, partsOf(limited), { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.2, sweep: false, fps: 20, drive: { member: "crank", torqueNmm: 5 } }, (id) => id));
  check("a joint stop still returns keys", !("reason" in stopped) && !!stopped.animation, "reason" in stopped ? stopped.reason : "no keys");
  if (!("reason" in stopped) && stopped.animation) {
    const angles = stopped.animation.keys.map((key) => key.set?.crank).filter((value): value is number => typeof value === "number");
    const played = sampleAnimation(stopped.animation, limited, () => IDENTITY_POSE, partsOf(limited).map((part) => ({ object: part.object, name: part.name, positions: part.positions as Float32Array })), { interference: false });
    console.log(`stop keys: ${angles.map((angle) => angle.toFixed(4)).join(", ")}`);
    check("a key held on a joint stop stays inside the limits and samples", angles.every((angle) => angle >= 90 && angle <= 110) && angles.some((angle) => angle === 110) && !("issues" in played), "issues" in played ? JSON.stringify(played.issues) : angles);
  }
}

for (const [label, assembly] of [["crank-slider", slider], ["four-bar", fourBar()], ["line slot", lineSlot()], ["twin-pin", twinPress(120)]] as const) {
  const err = columnError(assembly);
  console.log(`${label} analytic against numeric jacobian: max |Δ| ${err.worst.toExponential(3)} mm per degree or mm (${err.joints})`);
  check(`${label} analytic jacobian matches the numeric one`, err.worst < 5e-4, String(err.worst));
  check(`${label} builds closed`, closureGapMm(assembly, () => IDENTITY_POSE) <= 1e-4, String(closureGapMm(assembly, () => IDENTITY_POSE)));
}

const sys0 = built(slider);
check("a crank-slider pin is a system", !("reason" in sys0) && sys0.coords.length === 1, "reason" in sys0 ? sys0.reason : `coords ${sys0.coords.length}`);

const full: { name: string; assembly: Assembly; ram: boolean }[] = [
  { name: "four-bar", assembly: fourBar(), ram: false },
  { name: "crank-slider", assembly: slider, ram: true },
  { name: "line slot", assembly: lineSlot(), ram: false },
  { name: "twin-pin press", assembly: twinPress(120), ram: true },
];

const atDt = new Map<string, Ran>();
const atHalf = new Map<string, Ran>();
for (const row of full) {
  const run = runAssembly(row.assembly, 2, DT);
  const half = runAssembly(row.assembly, 2, DT / 2);
  atDt.set(row.name, run);
  atHalf.set(row.name, half);
  report(`${row.name} dt`, run);
  report(`${row.name} dt/2`, half);
  check(`${row.name} one independent coordinate`, run.coords === 1, String(run.coords));
  check(`${row.name} pin gap ≤ 0.01 mm at dt`, run.maxGap <= 0.01 && run.checkedGap <= 0.01, String(run.maxGap));
  check(`${row.name} pin gap ≤ 0.01 mm at dt/2`, half.maxGap <= 0.01 && half.checkedGap <= 0.01, String(half.maxGap));
  check(`${row.name} did not stop`, run.stopped === null && half.stopped === null, run.stopped ?? half.stopped ?? "");
  if (row.ram) {
    check(`${row.name} ram matches zr(θ) to 0.01 mm`, run.maxRamErr <= 0.01, String(run.maxRamErr));
    console.log(`${row.name} max |ram − zr(θ)| ${run.maxRamErr.toExponential(3)} mm`);
  }
  const crankDt = run.endCrank, crankHalf = half.endCrank;
  console.log(`${row.name} lever at 2 s: dt ${crankDt.toFixed(6)}°, dt/2 ${crankHalf.toFixed(6)}°`);
  check(`${row.name} dt and dt/2 agree (not converged otherwise)`, Math.abs(crankDt - crankHalf) < 0.001, `not converged: ${crankDt} and ${crankHalf}`);
  check(`${row.name} frictionless energy gate`, run.rawRatio <= 1e-4, String(run.rawRatio));
}

// Reference: the same reduced step at dt/16, crank-slider, both end angles printed.
{
  const fine = runAssembly(slider, 2, DT / 16);
  const coarse = atDt.get("crank-slider")!;
  console.log(`crank-slider reference dt ${coarse.endCrank.toFixed(8)}° against dt/16 ${fine.endCrank.toFixed(8)}° at 2 s (projections fine ${fine.projections}, maxGap ${fine.maxGap.toExponential(3)} mm)`);
  for (const t of [0.5, 1, 1.5, 2]) console.log(`  t=${t}: dt ${coarse.marks.get(t)?.toFixed(6) ?? "—"}°, dt/16 ${fine.marks.get(t)?.toFixed(6) ?? "—"}°`);
  check("crank-slider reference stays within 0.002° of dt/16", Math.abs(coarse.endCrank - fine.endCrank) < 0.002 && fine.maxGap <= 0.01, `${coarse.endCrank} vs ${fine.endCrank}`);
}

// A constant torque, short of the energy gate: the pin still holds.
{
  const driven = runAssembly(slider, 0.4, DT, { drive: { member: "crank", torqueNmm: 1 } });
  report("crank-slider torque 1 N·mm", driven);
  check("a driven crank-slider holds the pin", driven.maxGap <= 0.01 && driven.stopped === null, String(driven.maxGap));
}

// Dead point: the ram is the drive, so it is the independent coordinate, and it falls into the toggle.
{
  const sys = built(crankSlider(140), { drive: { member: "Ram", weightG: 400 } });
  if ("reason" in sys) check("dead point builds", false, sys.reason);
  else {
    const run = runLoop(sys, { seconds: 3, dt: DT, keepEvery: 1 });
    if ("reason" in run) check("dead point runs", false, run.reason);
    else {
      const crank = jointAt(run.assembly.members.find((member) => member.object === "crank")?.joint);
      const ram = jointAt(run.assembly.members.find((member) => member.object === "Ram")?.joint);
      console.log(`dead point: ${run.stopped ?? "(no sentence)"} endedAtS ${run.endedAtS} series ${run.series.length} crank ${crank.toFixed(3)}° ram ${ram.toFixed(4)} mm maxGap ${run.maxGap.toExponential(3)} independent ${run.independent}`);
      check("dead point stops with the dead-point sentence", (run.stopped ?? "").includes("dead point"), run.stopped ?? "");
      check("dead point sentence carries the time", (run.stopped ?? "").includes("s") && run.endedAtS > 0, String(run.endedAtS));
      check("dead point keeps the series up to the last held step", run.series.length >= 2 && Math.abs((run.series.at(-1)?.t ?? -1) - run.endedAtS) < 1e-9, String(run.series.length));
      check("dead point keeps the crank on its branch", crank > 140 && crank < 280, String(crank));
      check("dead point held the pin up to the stop", run.maxGap <= 0.01, String(run.maxGap));
    }
  }
  const dead = crankSlider(140);
  const reported = finishJob(prepareMotion(dead, partsOf(dead), { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 1, sweep: false, fps: 10, drive: { member: "Ram", weightG: 400 } }, (id) => id));
  if ("reason" in reported) check("dead point motion_run", false, reported.reason);
  else {
    const said = reported.sentences.join(" ");
    const keyed = new Set((reported.animation?.keys ?? []).flatMap((key) => Object.keys(key.set ?? {})));
    console.log(`dead-point motion: ${said}`);
    console.log(`dead-point keys: ${[...keyed].join(",")}`);
    check("motion_run stops a dead point with its sentence", said.includes("dead point"), said);
    check("playback keys the ram when the ram is the coordinate", keyed.has("Ram"), [...keyed].join(","));
  }
}

function medianOf(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function timeSteps(assembly: Assembly, steps: number, warmup: number, trials: number, nudge: string | null, nudgeBy = 0.02): { medianMs: number; perUs: number; projected: number } {
  const sys = built(assembly);
  if ("reason" in sys || !sys.loop) throw new Error("reason" in sys ? sys.reason : "no loop");
  const loop = sys.loop;
  const stepper = new Stepper(sys, DT);
  for (let i = 0; i < warmup; i += 1) stepper.step();
  const samples: number[] = [];
  let projected = 0;
  for (let trial = 0; trial < trials; trial += 1) {
    const before = loop.projections;
    const t0 = performance.now();
    for (let i = 0; i < steps; i += 1) {
      if (nudge) {
        const moved = turnInAssembly(loop.assembly, nudge, nudgeBy);
        if (!("reason" in moved)) loop.assembly = moved;
      }
      stepper.step();
    }
    samples.push(performance.now() - t0);
    projected += loop.projections - before;
  }
  const medianMs = medianOf(samples);
  return { medianMs, perUs: (medianMs / steps) * 1000, projected };
}

const machine = `${platform()} ${release()}, Node ${process.version}, ${cpus().length} cores, ${cpus()[0]?.model ?? "unknown"}`;
const command = "node --experimental-strip-types --no-warnings src/loop-dynamics.test.ts";
console.log(`per-step cost: ${command}`);
console.log(`machine: ${machine}`);
console.log("warmup 2000 steps, then 20000 steps, median of 5 trials");
for (const row of full) {
  const reduced = timeSteps(row.assembly, 20000, 2000, 5, null);
  console.log(`${row.name} reduced step: median ${reduced.medianMs.toFixed(3)} ms / 20000 = ${reduced.perUs.toFixed(3)} µs/step (projections during the timed steps ${reduced.projected})`);
}
{
  const projecting = timeSteps(slider, 2000, 500, 5, "Link L", 2);
  console.log(`crank-slider step that also projects (link opened 2° before each step, so solveLoops runs): median ${projecting.medianMs.toFixed(3)} ms / 2000 = ${projecting.perUs.toFixed(3)} µs/step, projections ${projecting.projected} / ${5 * 2000}`);
  check("opening the pin by 2° is closed by solveLoops", projecting.projected === 5 * 2000, String(projecting.projected));
}

// D-L3: a ram limit under a lever torque stops the run. The sentence is the kinematic one, with the time.
{
  const open = crankSlider(100);
  const startRam = jointAt(open.members.find((member) => member.object === "Ram")?.joint);
  const band = 4;
  const limited = {
    ...open,
    members: open.members.map((member) => member.object === "Ram" && member.joint?.kind === "slide"
      ? { ...member, joint: { ...member.joint, min: startRam - band, max: startRam + band } }
      : member),
  };
  const sys = built(limited, { drive: { member: "crank", torqueNmm: 8 } });
  if ("reason" in sys) check("a ram limit builds", false, sys.reason);
  else {
    const run = runLoop(sys, { seconds: 0.25, dt: DT, keepEvery: 1 });
    if ("reason" in run) check("a ram limit runs", false, run.reason);
    else {
      const endRam = jointAt(run.assembly.members.find((member) => member.object === "Ram")?.joint);
      let worst = 0, ramOut = false;
      for (const sample of run.series) {
        worst = Math.max(worst, sample.gap);
        const travel = sample.joints.Ram ?? 0;
        if (travel < startRam - band - 1e-4 || travel > startRam + band + 1e-4) ramOut = true;
      }
      console.log(`ram limit: ${run.stopped ?? "(no sentence)"} endedAtS ${run.endedAtS} series ${run.series.length} ram ${endRam.toFixed(4)} mm (start ${startRam.toFixed(4)}, band ±${band}) maxGap ${worst.toExponential(3)}`);
      check("a ram limit stops with the limit sentence and the time", (run.stopped ?? "").includes("Ram is at its limit") && (run.stopped ?? "").includes("at ") && (run.stopped ?? "").includes(" s"), run.stopped ?? "");
      check("a ram limit keeps endedAtS and the series up to the stop", !!run.stopped && run.endedAtS > 0 && run.endedAtS < 0.2 && run.series.length >= 2 && Math.abs((run.series.at(-1)?.t ?? -1) - run.endedAtS) < 1e-9, String(run.endedAtS));
      check("every pin stays ≤ 0.01 mm up to the ram limit", worst <= 0.01 && !ramOut, `gap ${worst} ramOut ${ramOut}`);
    }
  }
  const prepared = prepareMotion(limited, partsOf(limited), { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.25, sweep: false, fps: 20, drive: { member: "crank", torqueNmm: 8 } }, (id) => id);
  const report = finishJob(prepared);
  if ("reason" in report) check("a ram limit motion_run", false, report.reason);
  else {
    const said = report.sentences.join(" ");
    const ended = report.endedAtS;
    console.log(`ram-limit motion: ${said} endedAtS ${ended}`);
    check("Pose's Run and motion_run share the ram-limit sentence", said.includes("Ram is at its limit") && said.includes(" s"), said);
    check("the motion report uses endedAtS", typeof ended === "number" && ended > 0 && ended < 0.2, String(ended));
    const keys = report.animation?.keys ?? [];
    check("frames are kept up to the stop", keys.length >= 1 && keys.every((key) => key.t <= (ended ?? 0) + 1e-9), keys.map((key) => key.t).join(","));
    if (report.animation) {
      const played = sampleAnimation(report.animation, limited, () => IDENTITY_POSE, partsOf(limited).map((part) => ({ object: part.object, name: part.name, positions: part.positions as Float32Array })), { interference: false });
      if ("issues" in played) check("ram-limit frames sample", false, JSON.stringify(played.issues));
      else {
        let frameGap = 0, frameOut = false;
        for (const frame of played.frames) {
          frameGap = Math.max(frameGap, closureGapMm(frame.assembly, () => IDENTITY_POSE));
          const travel = jointAt(frame.assembly.members.find((member) => member.object === "Ram")?.joint);
          if (travel < startRam - band - 0.05 || travel > startRam + band + 0.05) frameOut = true;
        }
        check("sampled frames hold the pin and the ram limit", frameGap <= 0.01 && !frameOut, `gap ${frameGap} out ${frameOut}`);
      }
    }
  }
}

// D-L3: a ratio coupling on a loop joint's train follows. The kinematic version is pose-loops.test.ts (the marker on Link L).
{
  const base = crankSlider(110);
  const link0 = jointAt(base.members.find((member) => member.object === "Link L")?.joint);
  const marker0 = 12;
  const marker = hingeY("marker", "frame", marker0);
  const coupled: Assembly = {
    ...base,
    members: [...base.members, marker],
    couplings: [{ driver: "Link L", driven: "marker", ratio: 2, kind: "ratio", names: ["Link L", "marker"], on: ["hinge", "hinge"] }],
  };
  const sys = built(coupled, { drive: { member: "crank", torqueNmm: 2 } });
  if ("reason" in sys) check("a coupled loop builds", false, sys.reason);
  else {
    const run = runLoop(sys, { seconds: 0.12, dt: DT, keepEvery: 1 });
    if ("reason" in run) check("a coupled loop runs", false, run.reason);
    else {
      const link1 = jointAt(run.assembly.members.find((member) => member.object === "Link L")?.joint);
      const marker1 = jointAt(run.assembly.members.find((member) => member.object === "marker")?.joint);
      const linkDelta = link1 - link0;
      const markerDelta = marker1 - marker0;
      const projected = closureGapMm(run.assembly, () => IDENTITY_POSE);
      let worst = 0;
      for (const sample of run.series) worst = Math.max(worst, sample.gap);
      console.log(`coupling: link Δ ${linkDelta.toFixed(6)}° marker Δ ${markerDelta.toFixed(6)}° (ratio ${linkDelta === 0 ? "—" : (markerDelta / linkDelta).toFixed(6)}) maxGap ${worst.toExponential(3)} projected ${projected.toExponential(3)} coords ${sys.coords.length}`);
      check("the coupled follower stays within the ratio", Math.abs(linkDelta) > 0.5 && Math.abs(markerDelta - 2 * linkDelta) <= 1e-4, `link ${linkDelta} marker ${markerDelta}`);
      check("the coupled loop's pin stays ≤ 1e-4 mm projected and ≤ 0.01 mm always", worst <= 0.01 && projected <= 1e-4, `worst ${worst} projected ${projected}`);
    }
  }
}

function jointDegrees(system: System, id: string, q: ArrayLike<number>): number {
  const body = system.bodies.find((row) => row.object === id);
  if (!body || body.coord < 0) return NaN;
  return body.start + q[body.coord]! * jointRate(body);
}

/** A frame hinge with a stop, alone and beside a loop that does not include it. */
function gated(loop: boolean, limit = 12): { assembly: Assembly; parts: DynPart[] } {
  const gate = hingeY("gate", "frame", 0);
  if (gate.joint?.kind === "hinge") gate.joint = { ...gate.joint, min: -40, max: limit };
  const slider = crankSlider(100);
  const members = loop
    ? [frame, gate, ...slider.members.filter((member) => member.object !== "frame")]
    : [frame, gate];
  const assembly: Assembly = { id: loop ? "gated-loop" : "gated", name: "Gated", members, ...(loop ? { closures: slider.closures } : {}) };
  const sliderParts = partsOf(slider).filter((part) => part.object !== "frame");
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  const parts: DynPart[] = [
    { object: "frame", name: "frame", positions: box(30, 8, 30), pose: poses.get("frame")! },
    { object: "gate", name: "gate", positions: box(40, 8, 8, [20, 0, 0]), pose: poses.get("gate")! },
    ...(loop ? sliderParts.map((part) => ({ ...part, pose: poses.get(part.object) ?? part.pose })) : []),
  ];
  return { assembly, parts };
}

// D-L3: a frame-mounted limit outside the loop is the same stop as the assembly without the loop.
{
  const alone = gated(false);
  const beside = gated(true);
  const spec: MotionSpec = { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.08, sweep: false, drive: { member: "gate", torqueNmm: 30 } };
  const a = prepareMotion(alone.assembly, alone.parts, spec, (id) => id);
  const b = prepareMotion(beside.assembly, beside.parts, spec, (id) => id);
  if ("reason" in a || "reason" in b) check("a frame limit beside a loop prepares", false, "reason" in a ? a.reason : "reason" in b ? b.reason : "");
  else {
    const stepBoth = (p: typeof a, n: number) => {
      if ("reason" in p) return [] as number[];
      const stepper = new Stepper(p.system, DT);
      const out: number[] = [];
      for (let i = 0; i < n; i += 1) {
        stepper.step();
        if (i % 200 === 199) out.push(jointDegrees(p.system, "gate", stepper.q));
      }
      return out;
    };
    const left = stepBoth(a, 1600);
    const right = stepBoth(b, 1600);
    const worst = left.reduce((m, value, i) => Math.max(m, Math.abs(value - (right[i] ?? NaN))), 0);
    const pin = closureGapMm(b.system.loop?.assembly ?? beside.assembly, () => IDENTITY_POSE);
    console.log(`frame limit: alone [${left.map((v) => v.toFixed(5)).join(", ")}] beside [${right.map((v) => v.toFixed(5)).join(", ")}] |Δ| ${worst.toExponential(3)}° pin ${pin.toExponential(3)} mm`);
    check("a frame-mounted limit matches the assembly without the loop", left.length === right.length && left.every((value) => Number.isFinite(value)) && worst < 1e-4, String(worst));
    check("the loop beside the frame limit keeps its pin", pin <= 0.01, String(pin));
  }
}

// D-L3: a frame-mounted escapement outside the loop matches the same clock without the loop.
{
  const g = graham(escapeWheel(30, 22.5, 17.5, 12), 7.5);
  const meshes = clockMeshes(g, (restPose(g) as [number, number])[0] - 0.3);
  if ("reason" in meshes) check("escapement meshes", false, meshes.reason);
  else {
    const d = meshes.pivotDistance;
    const hinge = (pivot: [number, number, number]) => ({ kind: "hinge" as const, pivot, axis: [0, 1, 0] as [number, number, number] });
    const clockMembers: Member[] = [
      { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "wheel", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: hinge([0, 0, 0]) },
      { object: "anchor", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: hinge([0, 0, d]) },
      { object: "rod", parent: "anchor", offset: [0, 12, d - 70], turn: [0, 0, 0] },
      { object: "bob", parent: "anchor", offset: [0, 12, d - 140], turn: [0, 0, 0] },
    ];
    const slider = crankSlider(100);
    const loopMembers = slider.members.filter((member) => member.object !== "frame").map((member) => member.parent === "frame" ? { ...member, parent: "frame" } : member);
    const clock: Assembly = { id: "clock", name: "Clock", members: clockMembers };
    const both: Assembly = { id: "clock-loop", name: "Clock", members: [...clockMembers, ...loopMembers], closures: slider.closures };
    const posesOf = (assembly: Assembly) => solveAssembly(assembly, () => IDENTITY_POSE).poses;
    const partsFor = (assembly: Assembly): DynPart[] => {
      const poses = posesOf(assembly);
      const mesh: Record<string, Float32Array> = { frame: box(120, 4, 200, [0, -10, 40]), wheel: meshes.wheel, anchor: meshes.anchor, rod: box(3, 3, 140), bob: box(30, 6, 30) };
      for (const part of partsOf(slider)) if (part.object !== "frame") mesh[part.object] = part.positions as Float32Array;
      return assembly.members.map((member) => ({ object: member.object, name: member.object, positions: mesh[member.object]!, pose: poses.get(member.object)! }));
    };
    const escapement = { wheel: "wheel", anchor: "anchor", teeth: 30, tip: 22.5, root: 17.5, lean: 12, span: 7.5 };
    const spec: MotionSpec = { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.04, sweep: false, escapement, drive: { member: "wheel", torqueNmm: 0.25 } };
    const plain = prepareMotion(clock, partsFor(clock), spec, (id) => id);
    const mixed = prepareMotion(both, partsFor(both), spec, (id) => id);
    if ("reason" in plain || "reason" in mixed) check("an escapement beside a loop prepares", false, "reason" in plain ? plain.reason : "reason" in mixed ? mixed.reason : "");
    else {
      const take = (p: typeof plain) => {
        if ("reason" in p) return { wheel: [] as number[], anchor: [] as number[], gap: NaN, stop: "" };
        const run = runMotion(p, { dt: DT, seconds: 0.04, friction: 0, push: 0 });
        let end = run.next();
        while (!end.done) end = run.next();
        if ("reason" in end.value) return { wheel: [NaN], anchor: [NaN], gap: NaN, stop: end.value.reason };
        return {
          wheel: [jointDegrees(p.system, "wheel", end.value.endQ)],
          anchor: [jointDegrees(p.system, "anchor", end.value.endQ)],
          gap: end.value.worstGapMm ?? NaN,
          stop: end.value.loopStop ?? "",
        };
      };
      const left = take(plain);
      const right = take(mixed);
      const wheelDelta = Math.abs((left.wheel[0] ?? NaN) - (right.wheel[0] ?? NaN));
      const anchorDelta = Math.abs((left.anchor[0] ?? NaN) - (right.anchor[0] ?? NaN));
      console.log(`escapement beside a loop: wheel |Δ| ${wheelDelta.toExponential(3)}° anchor |Δ| ${anchorDelta.toExponential(3)}° (alone wheel ${left.wheel[0]?.toFixed(5)} anchor ${left.anchor[0]?.toFixed(5)}) pin ${right.gap.toExponential(3)} mm${right.stop ? ` stop ${right.stop}` : ""}`);
      check("a frame-mounted escapement matches the clock without the loop", Number.isFinite(wheelDelta) && Number.isFinite(anchorDelta) && wheelDelta < 1e-4 && anchorDelta < 1e-4, `wheel ${wheelDelta} anchor ${anchorDelta}`);
      check("the loop beside the escapement keeps its pin", right.gap <= 0.01 && right.stop === "", `gap ${right.gap} ${right.stop}`);
    }
  }
}

// A contact on a joint the loop sets is refused before the first step. Routing it through G is left for later.
// The joint's own travel limit stays the kinematic stop (the ram-limit block above), which is not a skipped contact.
{
  const refuse = (role: "anchor" | "wheel") => {
    const slider = crankSlider(100);
    const otherId = role === "anchor" ? "wheel" : "anchor";
    const other = hingeY(otherId, "frame", 0);
    const assembly: Assembly = { id: "loop-contact", name: "Loop contact", members: [...slider.members, other], closures: slider.closures };
    const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
    const parts: DynPart[] = [
      ...partsOf(slider).map((part) => ({ ...part, pose: poses.get(part.object) ?? part.pose })),
      { object: otherId, name: otherId, positions: box(20, 4, 20), pose: poses.get(otherId)! },
    ];
    const escapement = { wheel: role === "wheel" ? "Link L" : "wheel", anchor: role === "anchor" ? "Link L" : "anchor", teeth: 30, tip: 22.5, root: 17.5, lean: 12, span: 7.5 };
    const spec: MotionSpec = { densityGCm3: PLA, friction: 0, viscous: 0, seconds: 0.02, sweep: false, escapement, drive: { member: "crank", torqueNmm: 1 } };
    const prepared = prepareMotion(assembly, parts, spec, (id) => id);
    const reason = "reason" in prepared ? prepared.reason : "";
    console.log(`dependent contact (${role}): ${reason || "(prepared, no refusal)"}`);
    check(`an escapement whose ${role} the loop sets is refused before a step`, reason.includes("Link L") && reason.includes("contact") && reason.includes("joint the loop sets"), reason || "prepared a run");
  };
  refuse("anchor");
  refuse("wheel");
}

if (failed) { console.error(`loop-dynamics: ${failed} failed`); process.exit(1); }
console.log("loop-dynamics: all passed");
