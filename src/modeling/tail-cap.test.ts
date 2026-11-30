/**
 * The chameleon tail's sweep, as `sweepSections` turns it into a loft. The kernel test
 * `tail_point_cap` fuses these sections, so a change here has to update that fixture too.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sweepSections } from "./sweep.ts";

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
const base = { path: pivots, radius, radiusV: [...radius], up: [0, 1, 0] as [number, number, number] };
const point = sweepSections({ ...base, capEnd: "point" });
const round = sweepSections({ ...base, capEnd: "round" });
if ("reason" in point || "reason" in round) {
  console.error(point, round);
  process.exit(1);
}

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL("../../crates/lime-model-occt/tests/tail-sections.json", import.meta.url)), "utf8")) as { point: unknown; round: unknown };
if (JSON.stringify(fixture) !== JSON.stringify({ point, round })) {
  console.error("tail sections drifted from sweepSections; update crates/lime-model-occt/tests/tail-sections.json");
  process.exit(1);
}
if (point.length !== 50 || round.length !== 53) {
  console.error(`expected 50 point sections and 53 round, got ${point.length} and ${round.length}`);
  process.exit(1);
}
console.log("tail cap sections: ok");
