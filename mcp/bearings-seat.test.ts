/**
 * MCP integration tests for seated ball bearings (docs/plan-bearings.md §8 M3):
 * schema validation & pose guide, Q4 refusals, Make-the-hinge assist, cage angle
 * readout when turning the shaft, axis-off warning, two bearings on one shaft,
 * remove + plate_undo, and project save/reopen — using the fake engine.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";
import { bearingKinematics, resolveBearing } from "../src/model-bearing.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-bearings-seat-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-bearings-seat-plugins-"));

const s = new Session(fakeEngine());
const call = (name: string, input: Record<string, unknown> = {}) => s.call(name, input);

const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);
const kin608 = bearingKinematics(p608);

// 1. Schema validation on the guide's example & pose guide check
assert.equal(
  validateTool("model_place", { bearing: { bearing: "Bearing 608", inner: "Shaft" } }),
  null,
);
assert.equal(
  validateTool("model_place", { bearing: { bearing: "Bearing 608", remove: true } }),
  null,
);

const poseGuide = await call("guide", { kind: "pose" });
assert.equal(poseGuide.ok, true);
assert.match(String(poseGuide.text), /Bearings:/);
assert.match(String(poseGuide.text), /model_place \{bearing: \{bearing, inner\}\}/);

// 2. Build parts: Housing, Bearing 608, Bearing 608 B, Shaft, Wheel, Stray
const housing = String((await call("solid_new", { primitive: "box", name: "Housing", dx: 40, dy: 40, dz: 30 })).object);
const b1 = String((await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608" })).object);
const b2 = String((await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing 608 B" })).object);
const shaft = String((await call("solid_new", { primitive: "cylinder", name: "Shaft", radius: 4, height: 40 })).object);
const wheel = String((await call("solid_new", { primitive: "cylinder", name: "Wheel", radius: 12, height: 6 })).object);
const stray = String((await call("solid_new", { primitive: "cylinder", name: "Stray", radius: 4, height: 20 })).object);

// 3. Refusal: bearing not in an assembly
const refNotInAsm = await call("model_place", { bearing: { bearing: b1, inner: shaft } });
assert.equal(refNotInAsm.ok, false);
assert.equal(refNotInAsm.reason, "Link the bearing to its housing first.");

// Link Housing (root), Bearing 608, Bearing 608 B, Shaft, Wheel into assembly "Spindle"
assert.equal((await call("model_place", { object: housing, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: b1, to: housing, x: 0, y: 0, z: 5, assembly: "Spindle" })).ok, true);
assert.equal((await call("model_place", { object: b2, to: housing, x: 0, y: 0, z: 20 })).ok, true);
assert.equal((await call("model_place", { object: shaft, to: housing, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: wheel, to: housing, x: 25, y: 0, z: 0 })).ok, true);

// 4. Refusal: not a bearing
const refNotBearing = await call("model_place", { bearing: { bearing: wheel, inner: shaft } });
assert.equal(refNotBearing.ok, false);
assert.equal(refNotBearing.reason, "Wheel is not a bearing: make one with New solid → Part → Ball bearing.");

// 5. Refusal: inner not in bearing's assembly
const refInnerOutside = await call("model_place", { bearing: { bearing: b1, inner: stray } });
assert.equal(refInnerOutside.ok, false);
assert.equal(refInnerOutside.reason, "Stray is not in Spindle: link it to the same assembly first.");

// 6. Refusal: bearing has a joint
assert.equal(
  (await call("model_place", { object: b1, joint: { kind: "hinge", pivot: [0, 0, 3.5], axis: [0, 0, 1] } })).ok,
  true,
);
const refHasJoint = await call("model_place", { bearing: { bearing: b1, inner: shaft } });
assert.equal(refHasJoint.ok, false);
assert.equal(refHasJoint.reason, "Bearing 608 turns on a hinge: a seated bearing sits in its housing with no joint.");
// Remove the temporary joint from b1 so we can seat it cleanly.
assert.equal((await call("model_place", { object: b1, joint: null })).ok, true);

// 7. Seat Bearing 608 on unjointed Shaft -> gets B4 readouts & Make-the-hinge call
const seat1 = await call("model_place", { bearing: { bearing: b1, inner: shaft } });
assert.equal(seat1.ok, true, JSON.stringify(seat1));
const brg1 = seat1.bearing as Record<string, unknown>;
assert.equal(brg1.id, "brg_1");
assert.equal(brg1.size, "608");
assert.equal(brg1.elementCount, 7);
assert.equal(brg1.pitchDiameter, 15);
assert.ok(Math.abs(Number(brg1.cageRatio) - kin608.cageRatioInner) < 0.001);
assert.equal(brg1.innerAngleDeg, 0);
assert.equal(brg1.cageAngleDeg, 0);
assert.equal(seat1.axisLine, undefined);

const makeHinge = seat1.makeHinge as { tool: string; input: Record<string, unknown> };
assert.ok(makeHinge, "expected makeHinge offer when inner has no joint");
assert.equal(makeHinge.tool, "model_place");
assert.equal(makeHinge.input.object, shaft);

// 8. Send the Make-the-hinge call directly -> adds coaxial hinge on Shaft
const hinged = await call(makeHinge.tool, makeHinge.input);
assert.equal(hinged.ok, true, JSON.stringify(hinged));
const hingedBearings = hinged.bearings as Record<string, unknown>[];
assert.equal(hingedBearings.length, 1);
assert.equal(hingedBearings[0]!.axisLine, undefined);
assert.equal(hingedBearings[0]!.makeHinge, undefined);

// 9. Turn the shaft -> read cage angle (0.3677x shaft for 608, within 0.1°)
const turned100 = await call("model_place", { object: shaft, angle: 100 });
assert.equal(turned100.ok, true, JSON.stringify(turned100));
const tb100 = (turned100.bearings as Record<string, unknown>[])[0]!;
assert.equal(tb100.innerAngleDeg, 100);
assert.ok(
  Math.abs(Number(tb100.cageAngleDeg) - kin608.cageRatioInner * 100) < 0.1,
  `expected cage ~${(kin608.cageRatioInner * 100).toFixed(2)}°, got ${tb100.cageAngleDeg}`,
);
assert.ok(
  Math.abs(Number(tb100.ballSpinDeg) - -kin608.ballSpinRatio * 100) < 0.1,
  `expected ballSpin ~${(-kin608.ballSpinRatio * 100).toFixed(2)}°, got ${tb100.ballSpinDeg}`,
);

// Turn past 360° (450°): coaxial hinge angle stays unwrapped
const turned450 = await call("model_place", { object: shaft, angle: 450 });
assert.equal(turned450.ok, true);
const tb450 = (turned450.bearings as Record<string, unknown>[])[0]!;
assert.equal(tb450.innerAngleDeg, 450);
assert.ok(Math.abs(Number(tb450.cageAngleDeg) - kin608.cageRatioInner * 450) < 0.1);

// 10. Axis warning if Shaft's hinge is tilted 3° off Bearing 608's axis, then restore coaxial hinge
const rad3 = (3 * Math.PI) / 180;
const tilted = await call("model_place", {
  object: shaft,
  joint: { kind: "hinge", pivot: [0, 0, 8.5], axis: [Math.sin(rad3), 0, Math.cos(rad3)], zero: "here" },
});
assert.equal(tilted.ok, true);
assert.equal((tilted.bearings as Record<string, unknown>[])[0]!.axisLine, "Shaft turns 3° off Bearing 608's axis.");
assert.equal((await call(makeHinge.tool, { ...makeHinge.input, joint: { ...(makeHinge.input.joint as Record<string, unknown>), zero: "here" } })).ok, true);

// 11. Two bearings on one shaft
const seat2 = await call("model_place", { bearing: { bearing: b2, inner: shaft } });
assert.equal(seat2.ok, true, JSON.stringify(seat2));
assert.equal((seat2.bearing as Record<string, unknown>).id, "brg_2");
assert.equal(seat2.makeHinge, undefined);
assert.equal(s.assemblies[0]!.bearings?.length, 2);

const turnedBoth = await call("model_place", { object: shaft, angle: 200 });
assert.equal(turnedBoth.ok, true);
const bothRows = turnedBoth.bearings as Record<string, unknown>[];
assert.equal(bothRows.length, 2);
for (const row of bothRows) {
  assert.equal(row.innerAngleDeg, 200);
  assert.ok(Math.abs(Number(row.cageAngleDeg) - kin608.cageRatioInner * 200) < 0.1);
}

// 12. Remove one bearing seat, then plate_undo brings it back
const removed = await call("model_place", { bearing: { bearing: b2, remove: true } });
assert.equal(removed.ok, true, JSON.stringify(removed));
assert.equal(removed.removed, b2);
assert.equal(s.assemblies[0]!.bearings?.length, 1);

const undone = await call("plate_undo");
assert.equal(undone.ok, true, JSON.stringify(undone));
assert.equal(s.assemblies[0]!.bearings?.length, 2);
assert.deepEqual(
  s.assemblies[0]!.bearings!.map((row) => row.bearing),
  [b1, b2],
);

// 13. Save and reopen in a fresh Session keeps both seats
const saved = await call("project_save", { name: "spindle" });
assert.equal(saved.ok, true, JSON.stringify(saved));

const s2 = new Session(fakeEngine());
const opened = await s2.call("project_open", { path: String(saved.path) });
assert.equal(opened.ok, true, JSON.stringify(opened));
assert.equal(s2.assemblies.length, 1);
assert.equal(s2.assemblies[0]!.bearings?.length, 2);
assert.deepEqual(
  s2.assemblies[0]!.bearings!.map((row) => ({ bearing: row.bearing, inner: row.inner })),
  [
    { bearing: b1, inner: shaft },
    { bearing: b2, inner: shaft },
  ],
);

// Turning the shaft in the reopened session still solves both bearings
const reopenedTurn = await s2.call("model_place", { object: shaft, angle: 360 });
assert.equal(reopenedTurn.ok, true, JSON.stringify(reopenedTurn));
const reopenedRows = reopenedTurn.bearings as Record<string, unknown>[];
assert.equal(reopenedRows.length, 2);
for (const row of reopenedRows) {
  assert.equal(row.innerAngleDeg, 360);
  assert.ok(Math.abs(Number(row.cageAngleDeg) - kin608.cageRatioInner * 360) < 0.1);
}

// 14. M5: frictionMu override through model_place, plate_undo restores it, save/reopen keeps it, bad value refused
const setMu = await call("model_place", { bearing: { bearing: b1, inner: shaft, frictionMu: 0.004 } });
assert.equal(setMu.ok, true, JSON.stringify(setMu));
assert.equal((setMu.bearing as Record<string, unknown>).frictionMu, 0.004);
assert.equal((setMu.bearing as Record<string, unknown>).frictionSource, "override");
assert.equal(s.assemblies[0]!.bearings!.find((r) => r.bearing === b1)?.frictionMu, 0.004);

// plate_undo restores previous default frictionMu
const undoMu = await call("plate_undo");
assert.equal(undoMu.ok, true, JSON.stringify(undoMu));
assert.equal(s.assemblies[0]!.bearings!.find((r) => r.bearing === b1)?.frictionMu, undefined);

// Re-apply frictionMu, save, and reopen in a fresh Session
const setMu2 = await call("model_place", { bearing: { bearing: b1, inner: shaft, frictionMu: 0.004 } });
assert.equal(setMu2.ok, true, JSON.stringify(setMu2));
const savedMu = await call("project_save", { name: "spindle-mu" });
assert.equal(savedMu.ok, true, JSON.stringify(savedMu));
const s3 = new Session(fakeEngine());
const openedMu = await s3.call("project_open", { path: String(savedMu.path) });
assert.equal(openedMu.ok, true, JSON.stringify(openedMu));
assert.equal(s3.assemblies[0]!.bearings!.find((r) => r.bearing === b1)?.frictionMu, 0.004);
assert.equal(s3.assemblies[0]!.bearings!.find((r) => r.bearing === b2)?.frictionMu, undefined);

// Bad frictionMu values are refused with a sentence
for (const badVal of [-0.01, 0.06, "fast"]) {
  const refused = await call("model_place", { bearing: { bearing: b1, inner: shaft, frictionMu: badVal } });
  assert.equal(refused.ok, false, `bad frictionMu=${String(badVal)} must be refused`);
  assert.ok(typeof refused.reason === "string" && refused.reason.length > 0, JSON.stringify(refused));
}

// R2: needle seats turn through MCP and preserve their form through project save/reopen.
for (const nominal of ["HK0810", "RNA4900", "NA4900"]) {
  const session = new Session(fakeEngine());
  const call = (name: string, input: Record<string,unknown>) => session.call(name,input);
  const housing = String((await call("solid_new",{primitive:"box",name:"Housing",dx:40,dy:40,dz:30})).object);
  const made = await call("solid_new",{primitive:"part",partKind:"bearing",rolling:"needle",nominal});
  assert.equal(made.ok,true,JSON.stringify(made));
  const bearing = String(made.object);
  const shaft = String((await call("solid_new",{primitive:"cylinder",name:"Shaft",radius:4,height:40})).object);
  assert.equal((await call("model_place",{object:bearing,to:housing,x:0,y:0,z:0,assembly:"Needle spindle"})).ok,true);
  assert.equal((await call("model_place",{object:shaft,to:housing,x:0,y:0,z:0})).ok,true);
  const hinged = await call("model_place",{object:shaft,joint:{kind:"hinge",pivot:[0,0,0],axis:[0,0,1]}});
  assert.equal(hinged.ok,true,JSON.stringify(hinged));
  assert.equal((await call("model_place",{bearing:{bearing,inner:shaft}})).ok,true);
  const turned = await call("model_place",{object:shaft,angle:765});
  const p = resolveBearing({rolling:"needle",nominal}); assert.ok(!("reason" in p));
  const rows = turned.bearings as Record<string,unknown>[];
  assert.equal(rows.length,1); assert.ok(Math.abs(Number(rows[0]!.cageAngleDeg)-bearingKinematics(p).cageRatioInner*765)<0.1);
  const saved = await call("project_save",{name:`${nominal}.lime`});assert.equal(saved.ok,true);
  const reopened = new Session(fakeEngine());assert.equal((await reopened.call("project_open",{path:String(saved.path)})).ok,true);
  const turn = await reopened.call("model_place",{object:shaft,angle:90}); assert.equal(turn.ok,true);
  const again=turn.bearings as Record<string,unknown>[];
  assert.equal(again.length,1);assert.ok(Math.abs(Number(again[0]!.cageAngleDeg)-bearingKinematics(p).cageRatioInner*90)<0.1);
  console.log(`needle ${nominal}: MCP seat, multi-turn cage ratio and save/reopen passed`);
}

console.log("mcp/bearings-seat.test.ts: all passed");
