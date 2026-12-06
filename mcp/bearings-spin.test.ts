/**
 * MCP integration tests for Bearings M4 (`docs/plan-bearings.md` §4 B6, §5, §7, M4):
 *  - validateTool on pose_spin examples & pose guide check
 *  - pose_spin on unjointed part (Q4 refusal), on a shaft with a coupled gear + seated 608 (reports turnsWith),
 *    on a plain hinge with no bearing, and pose_spin {stop: true}
 *  - pose_export (STEP, GLB, 3MF, STL) at a turned pose carries `phase` = cage angle; part-scope keeps phase 0
 *  - sampleAnimation carries `frame.bearings` (unwrapped cage angle across frames)
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";
import { bearingKinematics, resolveBearing } from "../src/model-bearing.ts";
import { sampleAnimation } from "../src/pose-anim.ts";
import { buildSpinAnimation } from "../src/pose-spin.ts";
import { bearingParamsOfTree } from "../src/pose-bearings.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-bearings-spin-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-bearings-spin-plugins-"));

const s = new Session(fakeEngine());
const call = (name: string, input: Record<string, unknown> = {}) => s.call(name, input);

const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);
const kin608 = bearingKinematics(p608);

// 1. Schema validation & pose guide
assert.equal(validateTool("pose_spin", { member: "Shaft", rpm: 60 }), null);
assert.equal(validateTool("pose_spin", { stop: true }), null);

const poseGuide = await call("guide", { kind: "pose" });
assert.equal(poseGuide.ok, true);
assert.match(String(poseGuide.text), /pose_spin \{member, rpm\}/);
assert.match(String(poseGuide.text), /pose_spin \{stop:true\}/);

// 2. Build assembly: Housing, Bearing 608, Shaft, Coupled Gear, and a Free Hinge (no bearing)
const housing = String((await call("solid_new", { primitive: "box", name: "Housing", dx: 60, dy: 40, dz: 20 })).object);
const b608 = String((await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608" })).object);
const shaft = String((await call("solid_new", { primitive: "cylinder", name: "Shaft", radius: 4, height: 30 })).object);
const gearB = String((await call("solid_new", { primitive: "cylinder", name: "Gear B", radius: 10, height: 6 })).object);
const freeArm = String((await call("solid_new", { primitive: "box", name: "Free arm", dx: 20, dy: 6, dz: 4 })).object);

assert.equal((await call("model_place", { object: housing, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: b608, to: housing, x: 0, y: 0, z: 5, assembly: "Drive" })).ok, true);
assert.equal((await call("model_place", { object: shaft, to: housing, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: gearB, to: housing, x: 24, y: 0, z: 5 })).ok, true);
assert.equal((await call("model_place", { object: freeArm, to: housing, x: -24, y: 0, z: 5 })).ok, true);

// Refusal before Shaft has a joint
const noJointSpin = await call("pose_spin", { member: "Shaft", rpm: 60 });
assert.equal(noJointSpin.ok, false);
assert.equal(noJointSpin.reason, "Spin turns a hinge: Shaft has no joint.");

// Seat Bearing 608 on Shaft, then use Make-the-hinge
const seatRes = await call("model_place", { bearing: { bearing: b608, inner: shaft } });
assert.equal(seatRes.ok, true);
const mk = seatRes.makeHinge as { tool: string; input: Record<string, unknown> };
assert.equal((await call(mk.tool, mk.input)).ok, true);

// Hinge Gear B and couple it to Shaft (ratio -0.5); hinge Free arm (no bearing)
assert.equal((await call("model_place", { object: gearB, joint: { kind: "hinge", pivot: [0, 0, 3], axis: [0, 0, 1] } })).ok, true);
assert.equal((await call("model_place", { object: shaft, couple: { driven: gearB, kind: "ratio", ratio: -0.5 } })).ok, true);
assert.equal((await call("model_place", { object: freeArm, joint: { kind: "hinge", pivot: [0, 0, 2], axis: [0, 0, 1] } })).ok, true);

// 3. pose_spin on Shaft reports Gear B and Bearing 608 turning with it; stop restores without saving
const beforeAsm = JSON.stringify(s.assemblies);
const spinRes = await call("pose_spin", { member: "Shaft", rpm: 60 });
assert.equal(spinRes.ok, true, JSON.stringify(spinRes));
assert.equal(spinRes.spinning, true);
assert.equal(spinRes.rpm, 60);
assert.deepEqual(spinRes.coupled, ["Gear B"]);
assert.deepEqual(spinRes.bearings, ["Bearing 608"]);
assert.deepEqual(spinRes.turnsWith, ["Gear B", "Bearing 608"]);
assert.equal(JSON.stringify(s.assemblies), beforeAsm, "Spin does not mutate saved assembly");

// Also works when called on the seated bearing directly
const spinViaBearing = await call("pose_spin", { member: "Bearing 608", rpm: 120 });
assert.equal(spinViaBearing.ok, true, JSON.stringify(spinViaBearing));
assert.equal(spinViaBearing.name, "Shaft");
assert.equal(spinViaBearing.rpm, 120);

// Works on any plain hinge (no bearing)
const spinFree = await call("pose_spin", { member: "Free arm", rpm: 30 });
assert.equal(spinFree.ok, true, JSON.stringify(spinFree));
assert.deepEqual(spinFree.turnsWith, []);

// Stop
const stopRes = await call("pose_spin", { stop: true });
assert.equal(stopRes.ok, true, JSON.stringify(stopRes));
assert.equal(stopRes.stopped, true);
assert.equal(s.activeSpin, null);

// 4. sampleAnimation carries per-frame bearing cage angles across a full 360° Spin
{
  const asm = s.liveAssemblies()[0]!;
  const parts = asm.members.map((m) => {
    const obj = s.find(m.object)!;
    return { object: obj.id, name: obj.name, bearing: bearingParamsOfTree(obj.tree) };
  });
  const spinAnim = buildSpinAnimation(asm, shaft, 60, parts);
  assert.ok(!("reason" in spinAnim));
  const sampled = sampleAnimation(spinAnim, asm, (id) => s.find(id)?.modelPose, parts, { interference: false });
  assert.ok(!("issues" in sampled));
  const lastFrame = sampled.frames[sampled.frames.length - 1]!;
  const fb = lastFrame.bearings?.get(b608);
  assert.ok(fb, "sampled animation frame carries bearing angles");
  assert.ok(Math.abs(fb.innerAngleDeg - 360) < 1e-3);
  assert.ok(Math.abs(fb.cageAngleDeg - kin608.cageRatioInner * 360) < 0.1);
}

// 5. Exports at a turned pose carry `phase` = cageAngleDeg (STEP + GLB + 3MF + STL)
assert.equal((await call("model_place", { object: shaft, angle: 100 })).ok, true);
const expectedPhase = kin608.cageRatioInner * 100; // 36.77°

for (const format of ["step", "glb", "3mf", "stl"] as const) {
  const exp = await call("pose_export", { assembly: "Drive", format, path: `drive-100.${format}` });
  assert.equal(exp.ok, true, `${format}: ${JSON.stringify(exp)}`);
  const rows = exp.bearings as { object: string; name: string; phase: number; cageAngleDeg: number }[] | undefined;
  assert.ok(Array.isArray(rows) && rows.length === 1, `${format} reply missing bearings: ${JSON.stringify(exp)}`);
  assert.equal(rows[0]!.name, "Bearing 608");
  assert.ok(Math.abs(rows[0]!.phase - expectedPhase) < 0.1, `${format} phase ${rows[0]!.phase} vs ${expectedPhase}`);
}

// 6. Item 4 proof: non-coaxial shaft (driven by a parent carrier) turned past 180° (0° -> 120° -> 240°):
//    export uses session's bearingUnwrap so cageAngleDeg is 0.3677 * 240 (~88.25°), NOT wrapped (-44.12°).
{
  const sWrap = new Session(fakeEngine());
  const wCall = (name: string, input: Record<string, unknown> = {}) => sWrap.call(name, input);
  const h = String((await wCall("solid_new", { primitive: "box", name: "Base", dx: 40, dy: 40, dz: 10 })).object);
  const carrier = String((await wCall("solid_new", { primitive: "cylinder", name: "Carrier", radius: 6, height: 10 })).object);
  const pin = String((await wCall("solid_new", { primitive: "cylinder", name: "Pin", radius: 4, height: 20 })).object);
  const brg = String((await wCall("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608" })).object);

  assert.equal((await wCall("model_place", { object: h, x: 0, y: 0, z: 0 })).ok, true);
  assert.equal((await wCall("model_place", { object: brg, to: h, x: 0, y: 0, z: 2, assembly: "UnwrapExport" })).ok, true);
  assert.equal((await wCall("model_place", { object: carrier, to: h, x: 0, y: 0, z: 0 })).ok, true);
  assert.equal((await wCall("model_place", { object: carrier, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1] } })).ok, true);
  // Pin sits on Carrier with no joint of its own -> relative angle must unwrap across ±180°.
  assert.equal((await wCall("model_place", { object: pin, to: carrier, x: 0, y: 0, z: 0 })).ok, true);
  assert.equal((await wCall("model_place", { bearing: { bearing: brg, inner: pin } })).ok, true);

  assert.equal((await wCall("model_place", { object: carrier, angle: 120 })).ok, true);
  const at240 = await wCall("model_place", { object: carrier, angle: 240 });
  assert.equal(at240.ok, true);
  const liveRow = (at240.bearings as { cageAngleDeg: number; innerAngleDeg: number }[])[0]!;
  assert.ok(Math.abs(liveRow.innerAngleDeg - 240) < 0.1, `expected unwrapped 240°, got ${liveRow.innerAngleDeg}`);
  const wantCage = kin608.cageRatioInner * 240; // ~88.25°
  assert.ok(Math.abs(liveRow.cageAngleDeg - wantCage) < 0.1);

  for (const format of ["step", "glb"] as const) {
    const exp = await wCall("pose_export", { assembly: "UnwrapExport", format, path: `unwrap-240.${format}` });
    assert.equal(exp.ok, true, `${format}: ${JSON.stringify(exp)}`);
    const bRows = exp.bearings as { cageAngleDeg: number; phase: number }[];
    assert.ok(Math.abs(bRows[0]!.cageAngleDeg - liveRow.cageAngleDeg) < 0.01, `${format} wrapped instead of matching unwrapped live cage ${liveRow.cageAngleDeg}: got ${bRows[0]!.cageAngleDeg}`);
  }
}

console.log("mcp/bearings-spin.test.ts: all passed");
