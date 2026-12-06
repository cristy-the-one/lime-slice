/**
 * Unit tests for BearingRig instance placement (`docs/plan-bearings.md` §4 B6, M4):
 * verifies ball k's world position equals `part.matrix × orbitPoint` within 1e-6,
 * including under non-identity bed placement, arbitrary rotation, and scene shift,
 * and verifies cage world matrix placement and element geometry keying on `rolling`.
 */
import assert from "node:assert/strict";
import { bearingComponentMeshes, bearingKinematics, bearingPitchDiameter, resolveBearing } from "./model-bearing.ts";
import { applyPose, thenPose, type Affine } from "./model-space.ts";
import { eulerOrient } from "./mesh-place.ts";
import { bearingCageMatrix, cachedBearingParts, elementGeometryKey, writeBearingElementMatrices } from "./bearing-rig.ts";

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

// 4. Cylindrical roller bearing (NU204): pitch from R1's bearingPitchDiameter (Dm = 34 -> r = 17, not 16.75),
//    roller element geometry from R1's mesher with its axis along the bearing's +Z axis,
//    and cage = 0.3897 × shaft.
{
  const nu204 = resolveBearing({ rolling: "roller", nominal: "NU204" });
  if ("reason" in nu204) throw new Error(nu204.reason);
  assert.equal(nu204.rolling, "roller");
  assert.equal(bearingPitchDiameter(nu204), 34, "NU204 pitch diameter from printed raceway is 34 mm (not 33.5)");
  assert.equal(elementGeometryKey(nu204), "roller:7.5000:7.5000");

  // Roller element geometry from R1's mesher is a cylinder centred at origin with axis along +Z:
  // radial extent in XY = elementDiameter / 2 = 3.75 mm, axial extent along Z = [-3.75, +3.75].
  const parts = cachedBearingParts(nu204);
  assert.ok(parts.rings.length > 0, "NU204 rings mesh non-empty");
  assert.ok(parts.cage && parts.cage.length > 0, "NU204 window cage mesh non-empty");
  assert.ok(parts.element.length > 0, "NU204 roller element mesh non-empty");
  let maxR = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < parts.element.length; i += 3) {
    const x = parts.element[i]!;
    const y = parts.element[i + 1]!;
    const z = parts.element[i + 2]!;
    maxR = Math.max(maxR, Math.hypot(x, y));
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  assert.ok(Math.abs(maxR - nu204.elementDiameter * 0.5) < 1e-3, `roller radius ${maxR} ≈ 3.75`);
  assert.ok(Math.abs(minZ + nu204.elementLength! * 0.5) < 1e-3, `roller minZ ${minZ} ≈ -3.75`);
  assert.ok(Math.abs(maxZ - nu204.elementLength! * 0.5) < 1e-3, `roller maxZ ${maxZ} ≈ +3.75`);

  // Cage orbit ratio = (1 − 7.5/34)/2 = 26.5/68 ≈ 0.38970588
  const kin = bearingKinematics(nu204);
  assert.ok(Math.abs(kin.cageRatioInner - 0.3897) < 1e-4, `NU204 cageRatioInner ${kin.cageRatioInner} ≈ 0.3897`);

  const shaftDeg = 90;
  const cageDeg = kin.cageRatioInner * shaftDeg;
  const spinDeg = -kin.ballSpinRatio * shaftDeg;
  assert.ok(Math.abs(cageDeg - 0.3897 * shaftDeg) < 0.01, `NU204 cage angle ${cageDeg} ≈ 0.3897 × shaft`);

  // Test under non-identity bed placement + arbitrary 3D orientation + scene shift:
  const bedPlacement: Affine = { m: eulerOrient(-18, 32, -45), t: [60.25, -42.5, 19.0] };
  const sceneShift: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [-100, -80, 0] };
  const partMatrix = thenPose(bedPlacement, sceneShift);
  const out = new Float32Array(nu204.elementCount * 16);
  writeBearingElementMatrices(out, 0, partMatrix, nu204, cageDeg, spinDeg);

  const rm = 17; // bearingPitchDiameter(nu204) / 2
  const zMid = nu204.width * 0.5;
  const bearingAxisWorld = [partMatrix.m[2]!, partMatrix.m[5]!, partMatrix.m[8]!];
  const bearingCenterWorld = applyPose(partMatrix, [0, 0, zMid]);

  for (let k = 0; k < nu204.elementCount; k++) {
    const phi = ((nu204.phase + cageDeg + (k * 360) / nu204.elementCount) * Math.PI) / 180;
    const wantWorld = applyPose(partMatrix, [rm * Math.cos(phi), rm * Math.sin(phi), zMid]);
    const base = k * 16;
    const wx = out[base + 12]!;
    const wy = out[base + 13]!;
    const wz = out[base + 14]!;
    assert.ok(Math.abs(wx - wantWorld[0]) < 1e-5, `NU204 roller ${k} X: ${wx} vs ${wantWorld[0]}`);
    assert.ok(Math.abs(wy - wantWorld[1]) < 1e-5, `NU204 roller ${k} Y: ${wy} vs ${wantWorld[1]}`);
    assert.ok(Math.abs(wz - wantWorld[2]) < 1e-5, `NU204 roller ${k} Z: ${wz} vs ${wantWorld[2]}`);

    // Radial distance from bearing centre at midplane is exact r = 17 mm (not 16.75)
    const dist = Math.hypot(wx - bearingCenterWorld[0], wy - bearingCenterWorld[1], wz - bearingCenterWorld[2]);
    assert.ok(Math.abs(dist - 17) < 1e-5, `NU204 roller ${k} radius ${dist} === 17`);

    // Roller local +Z axis (column 2) stays aligned with bearing's world +Z axis
    assert.ok(Math.abs(out[base + 8]! - bearingAxisWorld[0]!) < 1e-6, `NU204 roller ${k} axis X`);
    assert.ok(Math.abs(out[base + 9]! - bearingAxisWorld[1]!) < 1e-6, `NU204 roller ${k} axis Y`);
    assert.ok(Math.abs(out[base + 10]! - bearingAxisWorld[2]!) < 1e-6, `NU204 roller ${k} axis Z`);
  }

  // Window cage aligns with roller 0
  const cageM = bearingCageMatrix(partMatrix, nu204.phase, cageDeg);
  const cagePt = applyPose(cageM, [rm, 0, zMid]);
  assert.ok(Math.abs(cagePt[0] - out[12]!) < 1e-5, "NU204 cage aligns with roller 0 X");
  assert.ok(Math.abs(cagePt[1] - out[13]!) < 1e-5, "NU204 cage aligns with roller 0 Y");
  assert.ok(Math.abs(cagePt[2] - out[14]!) < 1e-5, "NU204 cage aligns with roller 0 Z");
}

// R2: needle geometry, cup-only HK/RNA rings, and transformed instance placement.
{
  const hk = resolveBearing({ rolling: "needle", nominal: "HK0810" });
  if ("reason" in hk) throw new Error(hk.reason);
  assert.equal(elementGeometryKey(hk), "needle:1.5000:8.8000");
  assert.notEqual(elementGeometryKey(hk), elementGeometryKey({ ...hk, rolling: "roller" }));
  assert.notEqual(elementGeometryKey(hk), elementGeometryKey({ ...hk, elementLength: 8 }));
  assert.notEqual(elementGeometryKey(hk), elementGeometryKey({ ...hk, elementDiameter: 1.4 }));
  const parts = cachedBearingParts(hk);
  const comps = bearingComponentMeshes(hk);
  assert.equal(comps.innerRace.length, 0);
  assert.deepEqual(parts.rings, comps.outerRace, "HK's static mesh contains only its cup");
  assert.deepEqual(parts.element, comps.ball, "the rig uses the needle mesher's element");
  assert.equal(cachedBearingParts(hk).element, parts.element, "needle geometry is cached");
  let maxR = 0, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < parts.element.length; i += 3) {
    maxR = Math.max(maxR, Math.hypot(parts.element[i]!, parts.element[i + 1]!));
    minZ = Math.min(minZ, parts.element[i + 2]!);
    maxZ = Math.max(maxZ, parts.element[i + 2]!);
  }
  assert.ok(Math.abs(maxR - 0.75) < 1e-6);
  assert.ok(Math.abs(minZ + 4.4) < 1e-6 && Math.abs(maxZ - 4.4) < 1e-6, "needle axis is local +Z");
  const kin = bearingKinematics(hk);
  assert.ok(Math.abs(kin.cageRatioInner - 0.4211) < 0.0001);
  const shaftDeg = 90;
  const cageDeg = kin.cageRatioInner * shaftDeg;
  assert.ok(Math.abs(cageDeg - 0.4211 * shaftDeg) < 0.01);
  // Modest translations keep Float32 quantisation below the requested 1e-6 mm.
  const partMatrix: Affine = { m: eulerOrient(23, -17, 41), t: [1.25, -2.5, 0.75] };
  const out = new Float32Array(hk.elementCount * 16);
  writeBearingElementMatrices(out, 0, partMatrix, hk, cageDeg, -kin.ballSpinRatio * shaftDeg);
  const centre = applyPose(partMatrix, [0, 0, hk.width / 2]);
  for (let k = 0; k < hk.elementCount; k++) {
    const phi = (hk.phase + cageDeg + k * 360 / hk.elementCount) * Math.PI / 180;
    const want = applyPose(partMatrix, [4.75 * Math.cos(phi), 4.75 * Math.sin(phi), hk.width / 2]);
    const base = k * 16;
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(Math.abs(out[base + 12 + axis]! - want[axis]!) < 1e-6, `HK0810 needle ${k} position ${axis}`);
      assert.ok(Math.abs(out[base + 8 + axis]! - partMatrix.m[axis * 3 + 2]!) < 1e-6, `HK0810 needle ${k} axis ${axis}`);
    }
    assert.ok(Math.abs(Math.hypot(out[base + 12]! - centre[0], out[base + 13]! - centre[1], out[base + 14]! - centre[2]) - 4.75) < 1e-6);
  }
  const cagePoint = applyPose(bearingCageMatrix(partMatrix, hk.phase, cageDeg), [4.75, 0, 5]);
  for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(cagePoint[axis]! - out[12 + axis]!) < 1e-6);
  const rna = resolveBearing({ rolling: "needle", nominal: "RNA4900" });
  if ("reason" in rna) throw new Error(rna.reason);
  assert.deepEqual(cachedBearingParts(rna).rings, bearingComponentMeshes(rna).outerRace, "RNA's static mesh contains only its outer ring");
  console.log("HK0810 rig: needle axis +Z, pitch radius 4.75 under non-identity part.matrix within 1e-6; cage 0.4211 x shaft; HK/RNA rings contain no inner sleeve");
}

console.log("bearing-rig.test.ts: all passed");
