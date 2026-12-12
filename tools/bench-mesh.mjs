// Run from the repository root with node --experimental-strip-types tools/bench-mesh.mjs.
// To compare revisions, use the same script and Node version on both checkouts.
// This measures mesh operations, excluding file I/O, STL decoding and input copies.
import { readFileSync } from "node:fs";
import { closeCracks, edgeReport, weld } from "../src/mesh-check.ts";
import { shellGroups } from "../src/mesh-shells.ts";
import { closeHoles } from "../src/mesh-holes.ts";

function readBinarySTL(path) {
  const bytes = readFileSync(path);
  const triangles = bytes.readUInt32LE(80);
  if (bytes.length !== 84 + 50 * triangles) throw new Error("Expected a binary STL");
  const positions = new Float32Array(9 * triangles);
  for (let t = 0; t < triangles; t++) {
    const start = 84 + 50 * t + 12; // omit the facet normal
    for (let i = 0; i < 9; i++) positions[9 * t + i] = bytes.readFloatLE(start + 4 * i);
  }
  return positions;
}

function medianMs(operation, positions) {
  const times = [];
  for (let i = 0; i < 11; i++) {
    const fresh = positions.slice(); // force cold shell analysis rather than a WeakMap hit
    const start = performance.now();
    operation(fresh);
    const elapsed = performance.now() - start;
    if (i >= 2) times.push(elapsed);
  }
  return times.sort((a, b) => a - b)[4];
}

for (const path of ["samples/dragon_2_5.stl", "samples/bearing-coupon/ball-0.15.stl", "samples/lime_hull.stl"]) {
  const positions = readBinarySTL(path);
  console.log(path, positions.length / 9, "triangles");
  for (const operation of [shellGroups, weld, edgeReport, closeCracks, closeHoles]) {
    console.log(" ", operation.name, medianMs(operation, positions).toFixed(3), "ms");
  }
}
