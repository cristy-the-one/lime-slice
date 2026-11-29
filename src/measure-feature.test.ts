/**
 * A1: a click in Measure reads the feature under it. The point-to-point sentence is unchanged, and the pointer-move
 * lookup stays nearestFeature.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { meshDistance } from "./contact.ts";
import { featureAtHit, gapSentence, pairSentence, readMeshClick, readPartGap, readSolidClick } from "./measure-feature.ts";
import { featuresOf, nearestFeature, type Vec3 } from "./measure-snap.ts";
import { IDENTITY_POSE, type Affine } from "./model-space.ts";
import type { ParsedSolid } from "./model-reply.ts";
import { midThickness, oppositeGap } from "./pose-loop-pick.ts";

function solid(positions: number[], triangles: number[], faces: ParsedSolid["faces"]): ParsedSolid {
  return { id: 0, volumeMm3: 1, positions: new Float32Array(positions), triangles: new Uint32Array(triangles), faces, edges: [], fingerprint: null, editable: true };
}

function tri(a: Vec3, b: Vec3, c: Vec3): number[] {
  return [...a, ...b, ...c];
}

const hole = solid(
  tri([2, -0.2, 0], [2, 0, 10], [2, 0.2, 0]),
  [0],
  [{ id: 0, areaMm2: 4, surface: "cylinder", radiusMm: 2, axis: [0, 0, 1], axisPoint: [0, 0, 0] }],
);
assert.equal(readSolidClick(hole, 0).text, "Hole Ø4, 10 mm depth.");

const pin = solid(
  tri([2, -0.2, 0], [2, 0.2, 0], [2, 0, 10]),
  [0],
  [{ id: 0, areaMm2: 4, surface: "cylinder", radiusMm: 2, axis: [0, 0, 1], axisPoint: [0, 0, 0] }],
);
assert.equal(readSolidClick(pin, 0).text, "Pin Ø4, 10 mm along the axis.");

const top: Vec3[] = [[0, 0, 8], [10, 0, 8], [10, 10, 8], [0, 10, 8]];
const bottom: Vec3[] = [[0, 0, 0], [10, 10, 0], [10, 0, 0], [0, 10, 0]];
const slab = solid(
  [...tri(top[0]!, top[1]!, top[2]!), ...tri(top[0]!, top[2]!, top[3]!), ...tri(bottom[0]!, bottom[1]!, bottom[2]!), ...tri(bottom[0]!, bottom[2]!, bottom[3]!)],
  [0, 0, 1, 1],
  [
    { id: 0, areaMm2: 123.4, normal: [0, 0, 1] },
    { id: 1, areaMm2: 100, normal: [0, 0, -1] },
  ],
);
const flat = readSolidClick(slab, 0);
assert.equal(flat.text, "Face 123.4 mm². 8 mm to the opposite face.");
assert.equal(flat.text.includes("100"), false);
const plane = { normal: [0, 0, 1] as [number, number, number], point: [0, 0, 8] as [number, number, number] };
const mid = midThickness(slab, plane, [5, 5, 8]);
const moved = Math.hypot(mid[0] - 5, mid[1] - 5, mid[2] - 8);
assert.equal(oppositeGap(slab, plane), 8);
assert.equal(Math.round(moved * 2 * 1e6) / 1e6, 8);

/** A closed box, two triangles a face, wound outward. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Float32Array {
  const c = (x: number, y: number, z: number): Vec3 => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
  const quads: Vec3[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const out: number[] = [];
  for (const q of quads) for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i]!);
  return new Float32Array(out);
}

const sheet = new Float32Array([...tri([0, 0, 0], [10, 0, 0], [10, 10, 0]), ...tri([0, 0, 0], [10, 10, 0], [0, 10, 0])]);
const sheetRead = readMeshClick(sheet, 0);
assert.equal(sheetRead.text, "Flat region 100 mm². No diameter.");
assert.equal(sheetRead.noDiameter, true);
assert.equal(sheetRead.text.includes("Ø"), false);

const thick = box(0, 0, 0, 10, 10, 4);
const thickRead = readMeshClick(thick, 2);
assert.equal(thickRead.text.includes("Flat region 100 mm²"), true, thickRead.text);
assert.equal(thickRead.text.includes("4 mm to the opposite face"), true, thickRead.text);
assert.equal(thickRead.text.includes("No diameter."), true, thickRead.text);
assert.equal(thickRead.text.includes("Ø"), false);

const cube = box(0, 0, 0, 10, 10, 10);
const posed = { positions: cube, pose: { m: IDENTITY_POSE.m, t: [15, 0, 0] } as Affine };
const here = { positions: cube, pose: IDENTITY_POSE };
const gap = await readPartGap(here, posed);
assert.equal(gap, meshDistance(here, posed));
assert.equal(gap, 5);
assert.equal(gapSentence(5), "Nearest gap 5 mm.");
assert.equal(gapSentence(5, 0.05), "Nearest gap 5 mm. Curved faces are meshed to within 0.05 mm.");

assert.equal(pairSentence({ normal: [0, 0, 1] }, { normal: [0, 0, -1] }, { distanceMm: 8 }), "8 mm apart, angle 180°.");
assert.equal(pairSentence({ normal: [0, 0, 1] }, { normal: [1, 0, 0] }, { distanceMm: 3 }), "Angle 90°, 3 mm apart.");
assert.equal(pairSentence({ normal: [0, 0, 1] }, { normal: [1, 0, 0] }, {}), "Angle 90°. No kernel distance.");

const lookup = featureAtHit.toString();
assert.equal(lookup.includes("readSolidClick") || lookup.includes("readMeshClick") || lookup.includes("meshDistance") || lookup.includes("thinWalls"), false);

const n = 291;
const grid: number[] = [];
for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) {
  const quad: Vec3[] = [[x, y, 0], [x + 1, y, 0], [x + 1, y + 1, 0], [x, y + 1, 0]];
  grid.push(...tri(quad[0]!, quad[1]!, quad[2]!), ...tri(quad[0]!, quad[2]!, quad[3]!));
}
const mesh = new Float32Array(grid);
const triangles = mesh.length / 9;
const set = featuresOf(mesh);
const cpu = readFileSync("/proc/cpuinfo", "utf8").match(/model name\s*:\s*(.*)/)?.[1] ?? "unknown";
const samples: number[] = [];
const probe: Vec3 = [n / 2, n / 2, 0];
for (let i = 0; i < 120; i += 1) {
  const t0 = performance.now();
  nearestFeature(set, probe, 2, null);
  const dt = performance.now() - t0;
  if (i >= 20) samples.push(dt);
}
samples.sort((a, b) => a - b);
const median = samples[50]!;
const min = samples[0]!;
const max = samples[samples.length - 1]!;
console.log(`pointer-move lookup nearestFeature: command 'node --experimental-strip-types src/measure-feature.test.ts'; machine '${cpu}'; triangles ${triangles}; samples ${samples.length} after 20 warm-up; min ${min} ms; median ${median} ms; max ${max} ms`);
assert.ok(median < 1, `nearestFeature median ${median} ms`);

console.log("measure-feature ok");
