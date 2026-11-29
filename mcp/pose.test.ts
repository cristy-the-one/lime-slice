import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPose } from "../src/model-space.ts";
import { fakeEngine } from "./engine.ts";
import { KIND_GUIDES } from "./guides.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-pose-"));
const s = new Session(fakeEngine());
const call = (name: string, input: Record<string, unknown> = {}) => s.call(name, input);
const make = async () => String((await call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 2 })).object);
const root = await make(), leg = await make(), claw = await make();
assert.equal((await call("model_place", { object: leg, to: root, x: 10 })).ok, true);
assert.equal((await call("model_place", { object: claw, to: leg, x: 10 })).ok, true);
const hinge = { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 2], min: -90, max: 90 };
assert.equal(validateTool("model_place", { object: leg, joint: hinge }), null);
assert.equal(validateTool("model_place", { object: leg, joint: null }), null);
assert.equal(validateTool("model_place", { object: leg, reach: { at: [1, 0, 0], to: [10, 10, 0] } }), null);
assert.equal((await call("model_place", { object: leg, joint: hinge })).ok, true);
assert.equal((await call("model_place", { object: claw, joint: hinge })).ok, true);
const at = (id: string) => s.find(id)!.modelPose.t;
const before = structuredClone(s.assemblies);
const rootBefore = [...at(root)], layout = s.objects.map((o) => structuredClone(o.offset));
const bad = await call("model_place", { object: leg, joint: { ...hinge, axis: [0, 0, 0] }, angle: 20 });
assert.equal(bad.ok, false); assert.deepEqual(s.assemblies, before);
assert.equal((await call("model_place", { object: root, joint: { kind: "ball", pivot: [0, 0, 0] } })).ok, false);
// A root may take a hinge: it turns on the plate (docs/plan-gear-kinds.md). Undo puts the fixed root back.
assert.equal((await call("model_place", { object: root, joint: hinge })).ok, true);
assert.equal((await call("plate_undo")).ok, true);
assert.deepEqual(s.assemblies, before);
assert.equal((await call("model_place", { object: leg, angle: 5, reach: { at: [0, 0, 0], to: [0, 1, 0] } })).ok, false);
const turned = await call("model_place", { object: leg, angle: 120 });
assert.equal(turned.ok, true);
assert.equal(s.assemblies[0]!.members.find((m) => m.object === leg)!.joint!.kind, "hinge");
assert.ok(Math.abs(at(claw)[0] - 10) < 1e-6 && Math.abs(at(claw)[1] - 10) < 1e-6);
assert.equal((await call("plate_undo")).ok, true);
assert.deepEqual(s.assemblies, before);
assert.ok(Math.abs(at(claw)[0] - 20) < 1e-6 && Math.abs(at(claw)[1]) < 1e-6);
assert.equal((await call("plate_redo")).ok, true);
assert.ok(Math.abs(at(claw)[1] - 10) < 1e-6);
assert.equal((await call("plate_undo")).ok, true);
assert.equal((await call("model_place", { object: claw, reach: { at: { anchor: "bad" }, to: [1, 2, 3] } })).ok, false);
const unreachable = await call("model_place", { object: claw, reach: { at: [0, 0, 0], to: [100, 100, 0] } });
assert.equal(unreachable.ok, true); assert.equal(unreachable.reached, false); assert.ok(Number(unreachable.distanceMm) > 0.05);
assert.equal((await call("plate_undo")).ok, true);
const reached = await call("model_place", { object: claw, reach: { at: [0, 0, 0], to: [10, 10, 0] } });
assert.equal(reached.ok, true); assert.equal(reached.reached, true);
assert.ok(Number(reached.distanceMm) <= 0.05); assert.ok(Array.isArray(reached.angles));
assert.deepEqual(at(root), rootBefore); assert.deepEqual(s.objects.map((o) => o.offset), layout);
const list = await call("plate_list");
assert.ok((list.objects as { object: string; joint?: unknown }[]).find((row) => row.object === claw)?.joint);
const info = await call("session_info");
assert.ok(JSON.stringify(info.assemblies).includes('"joint"'));
assert.ok(String((await call("guide", { kind: "pose" })).text).includes("reach"));
assert.equal((await call("model_place", { object: claw, joint: null })).ok, true);
assert.equal((await call("model_place", { object: claw, angle: 10 })).ok, false);
assert.equal((await call("plate_undo")).ok, true);
assert.ok(s.assemblies[0]!.members.find((m) => m.object === claw)?.joint);
assert.equal((await call("model_place", { object: claw, joint: { kind: "ball", pivot: [0, 0, 0], cone: 40 } })).ok, true);
assert.equal((await call("model_place", { object: claw, angle: 3 })).ok, false);
const combined = await call("model_place", { object: claw, joint: hinge, angle: 20 });
assert.equal(combined.ok, true);
assert.equal((combined.joint as { angle: number }).angle, 20);
const saved = await call("project_save", { name: "posed.lime" });
assert.equal(saved.ok, true);
const reopened = new Session(fakeEngine());
assert.equal((await reopened.call("project_open", { path: String(saved.path) })).ok, true);
assert.ok(reopened.assemblies.some((assembly) => assembly.members.some((member) => member.joint?.kind === "hinge")));
// A joint's alignment removes its rest twist, even after it has turned.
const rig = new Session(fakeEngine());
const makeRig = async () => String((await rig.call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 2 })).object);
const base = await makeRig(), finger = await makeRig();
await rig.call("model_place", { object: finger, to: base, turnZ: 15 });
await rig.call("model_place", { object: finger, joint: hinge });
const rowOf = async () => ((await rig.call("plate_list", {})).objects as { object: string; aligned?: number }[]).find((row) => row.object === finger)!;
assert.ok(Math.abs((await rowOf()).aligned! + 15) < 1e-7);
const short = await rig.call("model_place", { object: finger, angle: 20, reply: "angles" });
assert.equal(short.ok, true);
assert.deepEqual(Object.keys(short).sort(), ["angles", "ok"]);
assert.ok(JSON.stringify(short).length < 5000);
assert.ok(Math.abs((await rowOf()).aligned! + 15) < 1e-7);
const shortReach = await rig.call("model_place", { object: finger, reach: { at: [1, 0, 0], to: [0, 1, 0] }, reply: "angles" });
assert.equal(shortReach.ok, true);
assert.ok("distanceMm" in shortReach && !Object.hasOwn(shortReach, "moved"));
assert.equal((await rig.call("model_place", { object: finger, x: 10, reply: "angles" })).ok, false);
assert.equal((await rig.call("model_place", { objects: [finger], to: base, reply: "angles" })).ok, false);

// A part's unique name is an object, as an animation key already accepts one. An id still wins, and the id reply is unchanged.
{
  const names = new Session(fakeEngine());
  const made = async (dx: number, name: string) => String((await names.call("solid_new", { primitive: "box", dx, dy: dx, dz: dx, name })).object);
  const pinA = await made(4, "Pin");
  const pinB = await made(5, "Pin");
  const cap = await made(6, "Cap");
  assert.equal(pinA, "obj_1");
  assert.equal(pinB, "obj_2");
  assert.equal(cap, "obj_3");
  const byId = await names.call("model_place", { object: cap, x: 12 });
  assert.equal(JSON.stringify(byId), JSON.stringify({
    ok: true, pose: "assembled", x: 12, y: 0, z: 0, turnX: 0, turnY: 0, turnZ: 0, frame: "model",
    assembledMm: { min: [9, -3, 0], max: [15, 3, 6] },
    note: "Assembled pose set. The print layout is unchanged. Numbers in later model_probe, model_apply and model_edit calls are read in model space, so they move with the pose, and model_describe, faces_find, edges_find and surface_at answer there too; frame:\"part\" keeps both in the part's own frame.",
  }));
  const twin = new Session(fakeEngine());
  await twin.call("solid_new", { primitive: "box", dx: 4, dy: 4, dz: 4, name: "Pin" });
  await twin.call("solid_new", { primitive: "box", dx: 5, dy: 5, dz: 5, name: "Pin" });
  await twin.call("solid_new", { primitive: "box", dx: 6, dy: 6, dz: 6, name: "Cap" });
  const byName = await twin.call("model_place", { object: "Cap", x: 12 });
  assert.equal(byName.ok, true, JSON.stringify(byName));
  assert.equal(JSON.stringify(byName), JSON.stringify(byId));
  const ambiguous = await twin.call("model_place", { object: "Pin", x: 1 });
  assert.equal(ambiguous.ok, false, JSON.stringify(ambiguous));
  assert.equal(ambiguous.code, "bad-argument");
  assert.match(String(ambiguous.reason), /obj_1/);
  assert.match(String(ambiguous.reason), /obj_2/);
  const missing = await twin.call("model_place", { object: "Nope", x: 1 });
  assert.equal(missing.code, "no-object");
  await names.call("object_select", { object: pinA, name: "obj_3" });
  const idWins = await names.call("model_place", { object: "obj_3", x: 4 });
  assert.equal(idWins.ok, true, JSON.stringify(idWins));
  assert.equal(idWins.x, 4);
  assert.deepEqual(idWins.assembledMm, { min: [1, -3, 0], max: [7, 3, 6] });
  assert.ok(KIND_GUIDES.pose.includes("unique name"), "the pose guide names a unique part name");
}
console.log("MCP pose: joint, turn, reach, readback, refusals and undo ok");
// P3 (docs/plan-plant-move.md, sections 5 and 6): model_place {reach:{plant}} on the fake engine.
// The three-hinge chain is the arm in src/pose-plant.test.ts: fixed body, hinges 10 mm apart, axis +Z, limits ±170.
const arm = new Session(fakeEngine());
const part = async (name: string) => String((await arm.call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 2, name })).object);
const body = await part("Body"), hip = await part("Hip"), knee = await part("Knee"), ankle = await part("Ankle");
const hingeZ = { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], min: -170, max: 170 };
assert.equal((await arm.call("model_place", { object: hip, to: body, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await arm.call("model_place", { object: knee, to: hip, x: 10 })).ok, true);
assert.equal((await arm.call("model_place", { object: ankle, to: knee, x: 10 })).ok, true);
for (const id of [hip, knee, ankle]) assert.equal((await arm.call("model_place", { object: id, joint: hingeZ })).ok, true, id);
const worldOf = (id: string, at: [number, number, number]) => applyPose(arm.find(id)!.modelPose, at);
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const anglesNow = () => {
  const out: Record<string, number | null> = {};
  for (const assembly of arm.assemblies) for (const member of assembly.members) {
    const joint = member.joint;
    out[member.object] = joint && "angle" in joint && typeof joint.angle === "number" ? joint.angle : null;
  }
  return out;
};
const plateNow = () => JSON.stringify({ assemblies: arm.assemblies, poses: arm.objects.map((row) => [row.id, row.modelPose.t, row.modelPose.m]) });
let plantFailed = 0;
function expect(label: string, ok: boolean, detail = ""): void {
  if (ok) return;
  plantFailed += 1;
  console.error(`FAIL ${label}${detail ? `: ${detail}` : ""}`);
}
async function ask(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return await arm.call("model_place", input) as Record<string, unknown>;
  } catch (err) {
    return { ok: false, thrown: err instanceof Error ? err.message : String(err) };
  }
}
async function poseAt(hipA: number, kneeA: number, ankleA: number): Promise<void> {
  for (const [id, angle] of [[hip, hipA], [knee, kneeA], [ankle, ankleA]] as const) {
    const reply = await arm.call("model_place", { object: id, angle });
    if (reply.ok !== true) throw new Error(`angle ${id} ${angle}: ${JSON.stringify(reply)}`);
  }
}
const RAD = Math.PI / 180;
function ik2(px: number, py: number, sign: 1 | -1): { hip: number; knee: number } | null {
  const d2 = px * px + py * py;
  const cosB = (d2 - 200) / 200;
  if (cosB < -1 || cosB > 1) return null;
  const kneeA = sign * Math.acos(Math.max(-1, Math.min(1, cosB)));
  const hipA = Math.atan2(py, px) - Math.atan2(10 * Math.sin(kneeA), 10 + 10 * Math.cos(kneeA));
  return { hip: hipA * 180 / Math.PI, knee: kneeA * 180 / Math.PI };
}

const bodyAt = arm.find(body)!.modelPose.t;
expect("the body stands at the origin", bodyAt.every((value) => Math.abs(value) < 1e-9), bodyAt.join(","));
const straightTip = worldOf(ankle, [10, 0, 0]);
expect("the straight ankle point is 30 mm out", gap(straightTip, [30, 0, 0]) < 1e-6, straightTip.join(","));

const plainReach = { object: ankle, reach: { at: [0, 0, 0], to: [20, 8, 0] } };
const plain = await arm.call("model_place", plainReach) as Record<string, unknown>;
expect("a reach without plant is today's reply", plain.ok === true && "reached" in plain && "distanceMm" in plain && "point" in plain && "anchor" in plain && "sweeps" in plain && !("plants" in plain) && !("held" in plain) && !("stopped" in plain), JSON.stringify(plain));
const plainJson = JSON.stringify(plain);
assert.equal((await arm.call("plate_undo", {})).ok, true);
const emptyPlant = await ask({ object: ankle, reach: { at: [0, 0, 0], to: [20, 8, 0], plant: [] } });
expect("plant: [] matches the reach with plant omitted, byte for byte", JSON.stringify(emptyPlant) === plainJson, `omitted ${plainJson}\nempty ${JSON.stringify(emptyPlant)}`);
if (emptyPlant.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);
const plainAngles = await arm.call("model_place", { ...plainReach, reply: "angles" }) as Record<string, unknown>;
const plainAnglesJson = JSON.stringify(plainAngles);
assert.equal((await arm.call("plate_undo", {})).ok, true);
const emptyAngles = await ask({ object: ankle, reach: { at: [0, 0, 0], to: [20, 8, 0], plant: [] }, reply: "angles" });
expect("plant: [] with reply angles matches the omitted reach, byte for byte", JSON.stringify(emptyAngles) === plainAnglesJson, `omitted ${plainAnglesJson}\nempty ${JSON.stringify(emptyAngles)}`);
if (emptyAngles.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);

const plantShape = validateTool("model_place", { object: knee, reach: { at: [10, 0, 0], to: [1, 2, 3], plant: [{ object: ankle, at: [10, 0, 0] }] } });
expect("the schema accepts reach.plant", plantShape === null, plantShape ?? "");

await poseAt(20, -40, 30);
const foldAnkle = worldOf(ankle, [10, 0, 0]);
const heading = 25 * RAD;
const pivot: [number, number] = [foldAnkle[0] - 10 * Math.cos(heading), foldAnkle[1] - 10 * Math.sin(heading)];
const ik = ik2(pivot[0], pivot[1], -1);
if (!ik) throw new Error(`folded arm has no second pose at ${foldAnkle.join(",")}`);
const ankleAim = 25 - ik.hip - ik.knee;
await poseAt(ik.hip, ik.knee, ankleAim);
const otherAnkle = worldOf(ankle, [10, 0, 0]);
const kneeThere = worldOf(knee, [10, 0, 0]);
expect("the two poses share one ankle world point", gap(otherAnkle, foldAnkle) < 1e-4, `${gap(otherAnkle, foldAnkle)} mm`);
await poseAt(20, -40, 30);
expect("the fold is back", gap(worldOf(ankle, [10, 0, 0]), foldAnkle) < 1e-6, worldOf(ankle, [10, 0, 0]).join(","));
const foldAngles = anglesNow();
const beforePlant = arm.undoStack.length;
const planted = await ask({ object: knee, reach: { at: [10, 0, 0], to: [...kneeThere], plant: [{ object: ankle, at: [10, 0, 0] }] } });
const plantedPlants = planted.plants as { object?: string; distanceMm?: number }[] | undefined;
expect("a plant plus a reach is held and reached", planted.ok === true && planted.held === true && planted.reached === true, JSON.stringify(planted));
expect("the planted reply keeps the reach fields and the plant's distance", planted.ok === true && "distanceMm" in planted && "point" in planted && "anchor" in planted && "sweeps" in planted && plantedPlants?.length === 1 && plantedPlants[0]?.object === ankle && Number(plantedPlants[0]?.distanceMm) <= 0.01, JSON.stringify(planted));
expect("the reply lists the ankle angle the plant turned", (planted.angles as { object?: string }[] | undefined)?.some((row) => row.object === ankle) === true, JSON.stringify(planted.angles));
expect("the ankle point stayed and the knee reached", gap(worldOf(ankle, [10, 0, 0]), foldAnkle) <= 0.01 && gap(worldOf(knee, [10, 0, 0]), kneeThere) <= 0.05, `ankle ${gap(worldOf(ankle, [10, 0, 0]), foldAnkle)} knee ${gap(worldOf(knee, [10, 0, 0]), kneeThere)}`);
expect("one planted reach is one undo step", arm.undoStack.length === beforePlant + 1, String(arm.undoStack.length - beforePlant));
if (planted.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);
expect("undo restores the fold", JSON.stringify(anglesNow()) === JSON.stringify(foldAngles) && arm.undoStack.length === beforePlant, JSON.stringify(anglesNow()));

await poseAt(0, 0, 0);
const beforeClamp = plateNow();
const beforeClampUndo = arm.undoStack.length;
const clamped = await ask({ object: knee, reach: { at: [0, 0, 0], to: [10, 20, 0], plant: [{ object: ankle, at: [10, 0, 0] }] } });
const clampedPlants = clamped.plants as { distanceMm?: number }[] | undefined;
expect("a clamp is held at the clamped pose, not reached, and stopped says why", clamped.ok === true && clamped.held === true && clamped.reached === false && typeof clamped.stopped === "string" && clamped.stopped.length > 0, JSON.stringify({ held: clamped.held, reached: clamped.reached, stopped: clamped.stopped, thrown: clamped.thrown, plants: clamped.plants }));
expect("the clamped plant stays within 0.01 mm", Number(clampedPlants?.[0]?.distanceMm) <= 0.01, JSON.stringify(clamped.plants));
expect("the body stays put", gap(arm.find(body)!.modelPose.t, [0, 0, 0]) < 1e-6, arm.find(body)!.modelPose.t.join(","));
expect("the clamp is one undo step", arm.undoStack.length === beforeClampUndo + 1, String(arm.undoStack.length - beforeClampUndo));
if (clamped.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);
expect("undo of a clamp restores the straight chain", plateNow() === beforeClamp, "plate changed");

const frame = await part("Frame"), peg = await part("Peg");
assert.equal((await arm.call("model_place", { object: peg, to: frame, x: 5, assembly: "Other" })).ok, true);
const beforeRefusal = plateNow();
const beforeRefusalUndo = arm.undoStack.length;
const unknown = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: "obj_missing", at: [0, 0, 0] }] } });
const elsewhere = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: peg, at: [0, 0, 0] }] } });
const badPoint = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: ankle, at: [1, Number.NaN, 0] }] } });
const shortPoint = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: ankle, at: [1, 2] }] } });
const refused = (reply: Record<string, unknown>) => reply.ok === false && reply.code === "bad-placement" && reply.thrown === undefined;
expect("an unknown plant is bad-placement", refused(unknown), JSON.stringify(unknown));
expect("a plant in another assembly is bad-placement", refused(elsewhere), JSON.stringify(elsewhere));
expect("a plant point that is not three finite numbers is bad-placement", refused(badPoint) && refused(shortPoint), JSON.stringify({ badPoint, shortPoint }));
expect("a malformed plant moves nothing", plateNow() === beforeRefusal && arm.undoStack.length === beforeRefusalUndo);

// A plant's object takes a part's unique name, as model_place's object does. An id still wins.
{
  const reach = { at: [0, 0, 0] as [number, number, number], to: [10, 8, 0] as [number, number, number] };
  const byId = await ask({ object: knee, reach: { ...reach, plant: [{ object: ankle, at: [10, 0, 0] }] } });
  expect("a plant by id is held", byId.ok === true && (byId.plants as { object?: string }[] | undefined)?.[0]?.object === ankle, JSON.stringify(byId));
  if (byId.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);
  const byName = await ask({ object: knee, reach: { ...reach, plant: [{ object: "Ankle", at: [10, 0, 0] }] } });
  expect("a plant name resolves to that part", byName.ok === true && (byName.plants as { object?: string }[] | undefined)?.[0]?.object === ankle, JSON.stringify(byName));
  expect("a plant by name matches the plant by id", JSON.stringify(byName) === JSON.stringify(byId), `id ${JSON.stringify(byId)}\nname ${JSON.stringify(byName)}`);
  if (byName.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);

  const twinA = await part("Twin");
  const twinB = await part("Twin");
  const beforeAmbiguous = plateNow();
  const beforeAmbiguousUndo = arm.undoStack.length;
  const ambiguous = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: "Twin", at: [0, 0, 0] }] } });
  expect("an ambiguous plant name is refused with the ids", ambiguous.ok === false && ambiguous.code === "bad-argument" && ambiguous.reason === `Part name "Twin" is ambiguous; it matches ${twinA}, ${twinB}.`, JSON.stringify(ambiguous));
  expect("an ambiguous plant name moves nothing", plateNow() === beforeAmbiguous && arm.undoStack.length === beforeAmbiguousUndo);

  const unknownName = await ask({ object: knee, reach: { at: [0, 0, 0], to: [1, 0, 0], plant: [{ object: "Foot FR", at: [0, 0, 0] }] } });
  expect("an unknown plant name keeps today's sentence", unknownName.ok === false && unknownName.code === "bad-placement" && unknownName.reason === "A plant names Foot FR, which is not on the plate.", JSON.stringify(unknownName));
  expect("an unknown plant name moves nothing", plateNow() === beforeAmbiguous && arm.undoStack.length === beforeAmbiguousUndo);

  const decoy = await part("Decoy");
  assert.equal((await arm.call("object_select", { object: decoy, name: ankle })).ok, true);
  const idWins = await ask({ object: knee, reach: { ...reach, plant: [{ object: ankle, at: [10, 0, 0] }] } });
  expect("a plant id still wins over a part of that name", idWins.ok === true && (idWins.plants as { object?: string }[] | undefined)?.[0]?.object === ankle && JSON.stringify(idWins) === JSON.stringify(byId), JSON.stringify(idWins));
  if (idWins.ok === true) assert.equal((await arm.call("plate_undo", {})).ok, true);
}

const poseGuide = String((await arm.call("guide", { kind: "pose" })).text);
expect("guide {kind:pose} says how a reach plants", poseGuide.includes("plant:[{object:") && poseGuide.includes("held") && poseGuide.includes("stopped"));

if (plantFailed) {
  console.error(`${plantFailed} plant checks failed`);
  process.exit(1);
}
console.log("MCP pose: joint, turn, reach, readback, refusals, undo and plant ok");
