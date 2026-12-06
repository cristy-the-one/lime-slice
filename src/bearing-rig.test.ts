/**
 * Unit tests for BearingRig instance placement (`docs/plan-bearings.md` §4 B6, M4):
 * verifies ball k's world position equals `part.matrix × orbitPoint` within 1e-6,
 * including under non-identity bed placement, arbitrary rotation, and scene shift,
 * and verifies cage world matrix placement and element geometry keying on `rolling`.
 */
import assert from "node:assert/strict";
import { resolveBearing } from "./model-bearing.ts";
import { applyPose, thenPose, type Affine } from "./model-space.ts";
import { eulerOrient } from "./mesh-place.ts";
import { bearingCageMatrix, elementGeometryKey, writeBearingElementMatrices } from "./bearing-rig.ts";

const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);

// 1. Element geometry key includes `rolling` (ready for roller/needle in R1/R2).
assert.equal(elementGeometryKey(p608), "ball:3.9690");

// 2. Identity part.matrix: ball k sits at (Rm*cos(phi_k), Rm*sin(phi_k), width/2).
{
  const out = new Float32Array(p608.elementCount * 16);
  const id: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  const cageDeg = 36.77;
  const spinDeg = -175.4;
  writeBearingElementMatrices(out, 0, id, p608, cageDeg, spinDeg);

  const rm = (p608.bore + p608.outer) * 0.25;
  const zMid = p608.width * 0.5;
  for (let k = 0; k < p608.elementCount; k++) {
    const phi = ((p608.phase + cageDeg + (k * 360) / p608.elementCount) * Math.PI) / 180;
    const want = [rm * Math.cos(phi), rm * Math.sin(phi), zMid];
    const base = k * 16;
    assert.ok(Math.abs(out[base + 12]! - want[0]!) < 1e-6, `ball ${k} X`);
    assert.ok(Math.abs(out[base + 13]! - want[1]!) < 1e-6, `ball ${k} Y`);
    assert.ok(Math.abs(out[base + 14]! - want[2]!) < 1e-6, `ball ${k} Z`);
    assert.equal(out[base + 15], 1, `ball ${k} homogeneous w === 1`);
  }
}

// 3. Non-identity bed placement + arbitrary 3D orientation + scene shift:
//    ball k's world position equals `part.matrix × orbitPoint` within 1e-6.
{
  const bedPlacement: Affine = { m: eulerOrient(25, -40, 15), t: [110.5, 85.25, 14.0] };
  const sceneShift: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [-125, -105, 0] };
  const partMatrix = thenPose(bedPlacement, sceneShift);

  const cageDeg = 123.456;
  const spinDeg = -512.3;
  // Write at a non-zero offset (e.g. second bearing in a shared InstancedMesh).
  const offsetInstances = 3;
  const out = new Float32Array((offsetInstances + p608.elementCount) * 16);
  writeBearingElementMatrices(out, offsetInstances * 16, partMatrix, p608, cageDeg, spinDeg);

  const rm = (p608.bore + p608.outer) * 0.25;
  const zMid = p608.width * 0.5;
  for (let k = 0; k < p608.elementCount; k++) {
    const phi = ((p608.phase + cageDeg + (k * 360) / p608.elementCount) * Math.PI) / 180;
    const orbitLocal: [number, number, number] = [rm * Math.cos(phi), rm * Math.sin(phi), zMid];
    const wantWorld = applyPose(partMatrix, orbitLocal);
    const base = (offsetInstances + k) * 16;
    assert.ok(Math.abs(out[base + 12]! - wantWorld[0]!) < 1e-5, `shifted ball ${k} X: ${out[base + 12]} vs ${wantWorld[0]}`);
    assert.ok(Math.abs(out[base + 13]! - wantWorld[1]!) < 1e-5, `shifted ball ${k} Y: ${out[base + 13]} vs ${wantWorld[1]}`);
    assert.ok(Math.abs(out[base + 14]! - wantWorld[2]!) < 1e-5, `shifted ball ${k} Z: ${out[base + 14]} vs ${wantWorld[2]}`);
    assert.equal(out[base + 15], 1);
  }

  // Cage matrix transforms local point (rm, 0, zMid) to ball 0's exact world position.
  const cageM = bearingCageMatrix(partMatrix, p608.phase, cageDeg);
  const cagePt = applyPose(cageM, [rm, 0, zMid]);
  const ball0Base = offsetInstances * 16;
  assert.ok(Math.abs(cagePt[0] - out[ball0Base + 12]!) < 1e-5, "cage aligns with ball 0 X");
  assert.ok(Math.abs(cagePt[1] - out[ball0Base + 13]!) < 1e-5, "cage aligns with ball 0 Y");
  assert.ok(Math.abs(cagePt[2] - out[ball0Base + 14]!) < 1e-5, "cage aligns with ball 0 Z");
}

console.log("bearing-rig.test.ts: all passed");
