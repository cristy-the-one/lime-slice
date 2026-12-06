/**
 * Bearings M5 proofs (`docs/plan-bearings.md` §4 B7, §13 B13 "Friction", M5):
 *  1. Coast-down fixture: a 100 mm steel-density (7.85 g/cm³) disc on a shaft carried by two seated 608s,
 *     against the same disc on the same shaft on a plain printed pin hinge (default friction 0.3, pinRadius 1.5 mm).
 *     Both start at 300 RPM and run `motion_run` up to 600 s.
 *     Bearings must coast at least 20× longer than the pin, and the reply names both 608s, their μb, and start torque.
 *  2. Byte-identical check: an existing `motion_run` fixture without bearings gives byte-identical results with no
 *     `bearings` key and no bearing-friction sentence.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { bearingFrictionArmMm, resolveBearing } from "../src/model-bearing.ts";
import { G_MM_S2 } from "../src/mass.ts";
import { N_MM } from "../src/dynamics.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-bearings-friction-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-bearings-friction-plugins-"));

const idOf = (reply: Record<string, unknown>) => String(reply.object ?? "");

async function buildDiscSpindle(withBearings: boolean) {
  const s = new Session(fakeEngine());
  const call = (tool: string, input: Record<string, unknown> = {}) => s.call(tool, input);

  // Housing (fixed frame)
  const housing = idOf(await call("solid_new", { primitive: "box", dx: 40, dy: 40, dz: 12, name: "Housing" }));
  // 100 mm diameter × 10 mm thick steel flywheel disc on the shaft (radius 50 mm)
  const disc = idOf(await call("solid_new", { primitive: "cylinder", radius: 50, height: 10, name: "Flywheel" }));
  // 8 mm shaft
  const shaft = idOf(await call("solid_new", { primitive: "cylinder", radius: 3.9, height: 40, name: "Shaft" }));

  // Link shaft to housing with a coaxial Z hinge, and rigidly attach the 100 mm disc to the shaft
  assert.equal((await call("model_place", { object: shaft, to: housing, x: 0, y: 0, z: 0, assembly: "FlywheelRig" })).ok, true);
  assert.equal((await call("model_place", { object: shaft, joint: { kind: "hinge", pivot: [0, 0, 20], axis: [0, 0, 1] } })).ok, true);
  assert.equal((await call("model_place", { object: disc, to: shaft, x: 0, y: 0, z: 15 })).ok, true);

  let b1 = "";
  let b2 = "";
  if (withBearings) {
    b1 = idOf(await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608 A" }));
    b2 = idOf(await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608 B" }));
    assert.equal((await call("model_place", { object: b1, to: housing, x: 0, y: 0, z: 2 })).ok, true);
    assert.equal((await call("model_place", { object: b2, to: housing, x: 0, y: 0, z: 30 })).ok, true);
    assert.equal((await call("model_place", { bearing: { bearing: b1, inner: shaft } })).ok, true);
    assert.equal((await call("model_place", { bearing: { bearing: b2, inner: shaft } })).ok, true);
  }

  return { s, call, housing, shaft, disc, b1, b2 };
}

// 1. Coast-down: 100 mm steel disc (7.85 g/cm³) from 300 RPM on two 608s vs plain printed pin hinge
const STEEL_DENSITY = 7.85;
const START_RPM = 300;

const pinRig = await buildDiscSpindle(false);
const pinRun = await pinRig.call("motion_run", {
  object: pinRig.shaft,
  density: STEEL_DENSITY,
  seconds: 600,
  dt: 0.002,
  sweep: false,
  initialSpeed: { member: pinRig.shaft, rpm: START_RPM },
});
assert.equal(pinRun.ok, true, JSON.stringify(pinRun));
const pinCoast = pinRun.coastDown as { member: string; startRpm: number; endRpm: number; stoppedAtS: number | null };
assert.ok(pinCoast && pinCoast.stoppedAtS !== null && pinCoast.stoppedAtS > 0, `pin should stop quickly: ${JSON.stringify(pinRun)}`);
assert.equal(pinRun.bearings, undefined, "plain pin run has no bearings field");

const brgRig = await buildDiscSpindle(true);
const brgRun = await brgRig.call("motion_run", {
  object: brgRig.shaft,
  density: STEEL_DENSITY,
  seconds: 600,
  dt: 0.002,
  sweep: false,
  initialSpeed: { member: brgRig.shaft, rpm: START_RPM },
});
assert.equal(brgRun.ok, true, JSON.stringify(brgRun));
const brgCoast = brgRun.coastDown as { member: string; startRpm: number; endRpm: number; stoppedAtS: number | null };
const brgTimeS = brgCoast.stoppedAtS ?? 600;
const ratio = brgTimeS / pinCoast.stoppedAtS!;

console.log(
  `COAST_DOWN 100mm steel disc from ${START_RPM} RPM: pin=${pinCoast.stoppedAtS!.toFixed(3)} s, two 608s=${brgCoast.stoppedAtS !== null ? `${brgCoast.stoppedAtS.toFixed(3)} s` : `>600 s (${brgCoast.endRpm.toFixed(2)} RPM left)`}, ratio=${ratio.toFixed(2)}x`,
);
assert.ok(ratio >= 20, `bearings must coast at least 20x longer than plain pin (got ${ratio.toFixed(2)}x)`);

// Reply names both 608s, their μb (default), and start torque
const brgRows = brgRun.bearings as {
  seatId: string;
  bearing: string;
  name: string;
  size: string;
  armMm: number;
  frictionMu: number;
  frictionSource: string;
  loadG: number;
  startTorqueNmm: number;
}[];
assert.equal(brgRows.length, 2, JSON.stringify(brgRun));
const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);
for (const row of brgRows) {
  assert.equal(row.size, "608");
  assert.equal(row.armMm, 8);
  assert.equal(row.frictionMu, 0.0015);
  assert.equal(row.frictionSource, "default");
  const expectedNmm = (0.0015 * row.loadG * G_MM_S2 * (bearingFrictionArmMm(p608) * 0.5)) / N_MM;
  assert.ok(Math.abs(row.startTorqueNmm - expectedNmm) < 1e-5, `startTorqueNmm ${row.startTorqueNmm} vs ${expectedNmm}`);
}
const sentences = brgRun.sentences as string[];
assert.ok(
  sentences.some((line) => line.includes("Bearing 608 A") && line.includes("Bearing 608 B") && line.includes("0.0015") && line.includes("default")),
  `sentences should name both 608s and friction: ${JSON.stringify(sentences)}`,
);

// 2. Byte-identical check: existing motion_run fixture without bearings
async function runPlainPendulum(): Promise<string> {
  const s = new Session(fakeEngine());
  const frame = idOf(await s.call("solid_new", { primitive: "box", dx: 40, dy: 20, dz: 10, name: "Frame" }));
  const arm = idOf(await s.call("solid_new", { primitive: "box", dx: 6, dy: 6, dz: 60, name: "Pendulum" }));
  assert.equal((await s.call("model_place", { object: arm, to: frame, x: 0, y: 0, z: -30, assembly: "PendulumAsm" })).ok, true);
  assert.equal((await s.call("model_place", { object: arm, joint: { kind: "hinge", pivot: [3, 3, 60], axis: [0, 1, 0] } })).ok, true);
  const res = await s.call("motion_run", {
    object: arm,
    pendulum: arm,
    density: 1.24,
    seconds: 1,
    dt: 0.0005,
    friction: 0.2,
    push: 5,
    sweep: false,
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.bearings, undefined);
  assert.equal(res.coastDown, undefined);
  assert.ok(!(res.sentences as string[]).some((line) => line.includes("Bearing friction")));
  return JSON.stringify(res);
}

const runA = await runPlainPendulum();
const runB = await runPlainPendulum();
assert.equal(runA, runB, "motion_run without bearings must be byte-identical");

console.log("mcp/bearings-friction.test.ts: all passed");
