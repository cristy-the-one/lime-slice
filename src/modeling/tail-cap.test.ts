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
const square: SweepSpec = { path: [[0, 0, 0], [0, 0, 40]], profile: [[-2, -2], [2, -2], [2, 2], [-2, 2]] };

function op(spec: SweepSpec): Record<string, unknown> {
  const piped = cappedPathSweep(spec), caps = pipeCapOptions(spec);
  if ("reason" in piped) throw new Error(piped.reason);
  if ("reason" in caps) throw new Error(caps.reason);
  return { kind: "sweep", op: "fuse", ...piped, mode: { kind: "correctedFrenet" }, ...caps };
}
const made = {
  tubeRound: op({ ...tube, caps: "round" }), tubePoint: op({ ...tube, caps: "point" }), tubeDeep: op({ ...tube, caps: "round", capLength: 6 }), tubeStart: op({ ...tube, capStart: "round" }),
  squarePoint: op({ ...square, caps: "point" }), toeRound: op({ ...toe, caps: "round" }), toePoint: op({ ...toe, caps: "point" }),
  tailPoint: op({ ...tail, capEnd: "point" }), tailRound: op({ ...tail, capEnd: "round" }),
};
const at = fileURLToPath(new URL("../../crates/lime-model-occt/tests/capped-tubes.json", import.meta.url));
if (process.env.LIME_UPDATE_FIXTURES) writeFileSync(at, `${JSON.stringify(made)}\n`);
if (JSON.stringify(JSON.parse(readFileSync(at, "utf8"))) !== JSON.stringify(made)) {
  console.error("capped sweeps drifted from cappedPathSweep; run this test once with LIME_UPDATE_FIXTURES=1 and check what changed");
  process.exit(1);
}
const count = (row: { sections?: unknown }) => (row.sections as unknown[]).length;
if (count(made.tailPoint) !== 49 || count(made.toeRound) !== 7 || count(made.tubeRound) !== 1) {
  console.error(`the caps add no sections: expected 49, 7 and 1, got ${count(made.tailPoint)}, ${count(made.toeRound)} and ${count(made.tubeRound)}`);
  process.exit(1);
}
// More sections than a sweep takes are thinned, the first and the last kept.
const long = { path: Array.from({ length: 30 }, (_, i) => [i * 4, Math.sin(i / 3) * 6, 0] as [number, number, number]), radius: Array.from({ length: 30 }, (_, i) => 1 + i / 20) };
const all = sweepSections(long), thinned = cappedPathSweep({ ...long, caps: "round" });
if ("reason" in all || "reason" in thinned || all.length !== 88 || thinned.sections.length !== 64 || thinned.sections[0] !== undefined && JSON.stringify([thinned.sections[0], thinned.sections[63]]) !== JSON.stringify([all[0], all[87]]) || thinned.spine.through.length !== 88) {
  console.error("a long capped sweep keeps 64 sections, its ends and its whole path");
  process.exit(1);
}
console.log("capped sweeps: ok");
