/**
 * Capped path sweeps as `cappedPathSweep` hands them to the kernel: the chameleon's tail, the crane's toe and leg, a
 * plain tube. The kernel test `capped_tubes` builds these very ops and measures them, so a change here has to update
 * that fixture too. (`tail-sections.json` beside it is the tail as it was made up to 8.11.0, a loft through its caps:
 * saved parts still hold that step, and `tail_point_cap` builds it.)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cappedPathSweep, pipeCapOptions, sweepSections, type SweepSpec } from "./sweep.ts";

const tailLen = (i: number) => 11 * 0.93 ** i;
const tailR = (i: number) => 6.6 * 0.915 ** i;
function angleDeg(i: number): number {
  let sum = 0;
  for (let k = 0; k < i; k += 1) sum += 1 + 2.9 * k;
  return 4 - sum;
}

const pivots: [number, number, number][] = [[75, 0, 59]];
for (let i = 0; i < 16; i += 1) {
  const rad = (angleDeg(i) * Math.PI) / 180;
  const dir = [Math.cos(rad), 0, Math.sin(rad)];
  const prev = pivots[i]!;
  pivots.push([prev[0] + dir[0]! * tailLen(i), 0, prev[2] + dir[2]! * tailLen(i)]);
}
const radius = pivots.map((_, i) => 0.88 * tailR(Math.min(i, 15)));
const tail = { path: pivots, radius, radiusV: [...radius], up: [0, 1, 0] as [number, number, number] };
const toe: SweepSpec = { path: [[5.3, 24.2, 77], [5.3, 25.8, 70.7], [5.3, 26.8, 66.4]], radius: [1.1, 0.85, 0.55], up: [1, 0, 0] };
const tube: SweepSpec = { path: [[0, 0, 0], [0, 0, 40]], radius: 3 };
// Bent and tapering tubes that came out wrong up to 8.11.0, flat ends too: the first is wide where it starts and tall
// where it ends, the second ran into the 90 second limit, the third took 69 seconds.
const turning: SweepSpec = { path: [[0, 0, 0], [-11.394, 18.977, 32.819], [-27.813, 28.211, 60.893]], radius: [12, 8.518, 7.299], radiusV: [16.341, 4.922, 3.784] };
const wavy: SweepSpec = {
  path: [[0, 0, 0], [1.787, -2.464, 6.644], [3.406, -2.923, 14.506], [3.066, -1.971, 19.374], [2.367, -1.175, 22.605], [-1.794, 0.632, 32.009]],
  radius: [1.2, 1.11, 1.047, 1.006, 0.5, 0.798], radiusV: [0.682, 1.365, 0.439, 1.303, 0.382, 1.002],
};
const pinched: SweepSpec = {
  path: [[0, 0, 0], [-31.75, 25.751, 65.902], [-65.059, 57.73, 109.176], [-83.883, 79.009, 136.465], [-92.164, 114.48, 170.594], [-103.138, 187.744, 234.677]],
  radius: [12, 11.324, 10.875, 10.867, 5.051, 11.87],
};
const square: SweepSpec = { path: [[0, 0, 0], [0, 0, 40]], profile: [[-2, -2], [2, -2], [2, 2], [-2, 2]] };

function op(spec: SweepSpec): Record<string, unknown> {
  const piped = cappedPathSweep(spec), caps = pipeCapOptions(spec);
  if ("reason" in piped) throw new Error(piped.reason);
  if ("reason" in caps) throw new Error(caps.reason);
  return { kind: "sweep", op: "fuse", ...piped, mode: { kind: "through" }, ...caps };
}
const made = {
  tubeRound: op({ ...tube, caps: "round" }), tubePoint: op({ ...tube, caps: "point" }), tubeDeep: op({ ...tube, caps: "round", capLength: 6 }), tubeStart: op({ ...tube, capStart: "round" }),
  squarePoint: op({ ...square, caps: "point" }), toeRound: op({ ...toe, caps: "round" }), toePoint: op({ ...toe, caps: "point" }),
  tailPoint: op({ ...tail, capEnd: "point" }), tailRound: op({ ...tail, capEnd: "round" }),
  turning: op({ ...turning, caps: "round" }), wavy: op({ ...wavy, caps: "round" }), pinched: op({ ...pinched, caps: "round" }),
};
const at = fileURLToPath(new URL("../../crates/lime-model-occt/tests/capped-tubes.json", import.meta.url));
if (process.env.LIME_UPDATE_FIXTURES) writeFileSync(at, `${JSON.stringify(made)}\n`);
if (JSON.stringify(JSON.parse(readFileSync(at, "utf8"))) !== JSON.stringify(made)) {
  console.error("capped sweeps drifted from cappedPathSweep; run this test once with LIME_UPDATE_FIXTURES=1 and check what changed");
  process.exit(1);
}
const count = (row: { sections?: unknown }) => (row.sections as unknown[]).length;
if (count(made.tailPoint) !== 97 || count(made.toeRound) !== 13 || count(made.tubeRound) !== 2) {
  console.error(`the caps add no sections: expected 97, 13 and 2, got ${count(made.tailPoint)}, ${count(made.toeRound)} and ${count(made.tubeRound)}`);
  process.exit(1);
}
// A capped tube has the sections of a flat one. A long path gets as many a span as fit in 200.
const long = { path: Array.from({ length: 30 }, (_, i) => [i * 4, Math.sin(i / 3) * 6, 0] as [number, number, number]), radius: Array.from({ length: 30 }, (_, i) => 1 + i / 20) };
const all = sweepSections({ ...long, path: [...long.path, ...long.path.map(([x, y, z]) => [x + 120, y, z] as [number, number, number])], radius: 1 }), capped = cappedPathSweep({ ...long, caps: "round" });
if ("reason" in all || "reason" in capped || all.length !== 178 || capped.sections.length !== 175 || JSON.stringify(capped.sections) !== JSON.stringify(sweepSections(long)) || capped.spine.through.length !== 30) {
  console.error("a long sweep has as many sections as fit, capped or not", "reason" in all ? all.reason : all.length, "reason" in capped ? capped.reason : capped.sections.length);
  process.exit(1);
}
console.log("capped sweeps: ok");
