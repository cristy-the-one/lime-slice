/**
 * Gear trains over MCP (docs/plan-gear-coupling.md): a pinion and a wheel placed at their centre distance with the
 * mating phase on one frame, each on a hinge about its axis. model_place {gears:"couple"} couples them from the mesh
 * check, a turn of the pinion turns the wheel by -z1/z2, model_check still calls the pair meshing at every sampled
 * angle, gears:"list" reads the coupling back, a pair that does not mesh is not coupled and says why, a fixed gear
 * locks its train, and the couplings survive project_save and project_open. The gears are tree roots, so the fake
 * engine is enough: no kernel call decides any of this.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-gear-train-"));
type Reply = Record<string, unknown>;
const s = new Session(fakeEngine());
const call = async (name: string, input: Record<string, unknown> = {}) => (await s.call(name, input)) as Reply;
const show = (value: unknown) => JSON.stringify(value);

// mate_phase(0, 12, 0, 24) = 180 - 0.5 * 360 / 24 = 172.5: the wheel's tooth 0 meets the pinion's gap along +X.
const WHEEL_PHASE = 172.5;
const solid = async (input: Reply) => {
  const made = await call("solid_new", input);
  assert.equal(made.ok, true, show(made));
  return String(made.object);
};
const frame = await solid({ primitive: "box", dx: 90, dy: 50, dz: 4 });
const pinion = await solid({ gear: { teeth: 12, module: 2, thickness: 6, bore: 5 }, name: "pinion" });
const wheel = await solid({ gear: { teeth: 24, module: 2, thickness: 6, bore: 5, phaseDeg: WHEEL_PHASE }, name: "wheel" });
for (const [object, x] of [[pinion, 0], [wheel, 36]] as const) {
  const placed = await call("model_place", { object, to: frame, x, y: 0, z: 4 });
  assert.equal(placed.ok, true, show(placed));
  const hinged = await call("model_place", { object, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1] } });
  assert.equal(hinged.ok, true, show(hinged));
}

assert.equal(validateTool("model_place", { object: pinion, gears: "couple" }), null);
assert.notEqual(validateTool("model_place", { object: pinion, gears: "mesh" }), null);
const refusedMix = await call("model_place", { object: pinion, gears: "couple", angle: 5 });
assert.equal(refusedMix.ok, false, "gears is given on its own");

const coupled = await call("model_place", { object: pinion, gears: "couple" });
assert.equal(coupled.ok, true, show(coupled));
type Row = { driver: string; driven: string; gears: string[]; ratio: number };
const rows = coupled.couplings as Row[];
assert.deepEqual(rows.map((row) => [row.driver, row.driven, row.ratio]), [[pinion, wheel, -0.5]], show(coupled));
assert.equal(coupled.meshes, 1, "and it is counted as a gear mesh");
assert.equal(coupled.notCoupled, undefined, show(coupled));
assert.equal(coupled.locked, undefined, show(coupled));
const checked = coupled.checked as { frames: number; pairs: number; bad: unknown[] };
assert.deepEqual([checked.frames, checked.pairs, checked.bad], [24, 1, []], "the validator turned the train 24 times and every frame meshed");
console.log("couple: one coupling at -0.5, the validator's 24 sampled frames all meshing");

const listed = await call("model_place", { object: wheel, gears: "list" });
assert.deepEqual(listed.couplings, coupled.couplings, "gears:list reads the coupling back from either gear");

// Turn the pinion: the wheel turns -z1/z2 of it, and the mesh check still calls the pair meshing at each angle.
const angleOf = (id: string) => {
  const joint = s.assemblies[0]!.members.find((row) => row.object === id)?.joint;
  return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN;
};
type GearRow = { a: string; b: string; verdict: string };
for (const angle of [7, 30, 55, 100, 233]) {
  const turned = await call("model_place", { object: pinion, angle, reply: "angles" });
  assert.equal(turned.ok, true, show(turned));
  assert.ok(Math.abs(angleOf(wheel) + angle / 2) < 1e-9, `pinion ${angle}: wheel at ${angleOf(wheel)}`);
  assert.ok((turned.angles as { object: string }[]).some((row) => row.object === wheel), "the reply names the wheel's hinge");
  const check = await call("model_check", { object: wheel });
  const row = (check.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(pinion));
  assert.equal(row?.verdict, "meshing", `pinion ${angle}: ${show(row)}`);
}
console.log("turn: the wheel follows at -0.5 and model_check says meshing at 7, 30, 55, 100 and 233 degrees");

// Turning the wheel drives the pinion back; Undo restores both.
const before = structuredClone(s.assemblies);
assert.equal((await call("model_place", { object: wheel, angle: 0 })).ok, true);
assert.ok(Math.abs(angleOf(pinion)) < 1e-9, `the wheel back to 0 brings the pinion to 0: ${angleOf(pinion)}`);
assert.equal((await call("plate_undo")).ok, true);
assert.deepEqual(s.assemblies, before, "one Undo restores the whole train");

// The project keeps the coupling; an older reader would see an assembly without it.
const saved = await call("project_save", { name: "train.lime" });
assert.equal(saved.ok, true, show(saved));
const reopened = new Session(fakeEngine());
assert.equal(((await reopened.call("project_open", { path: String(saved.path) })) as Reply).ok, true);
const again = (await reopened.call("model_place", { object: pinion, gears: "list" })) as Reply;
assert.deepEqual(again.couplings, coupled.couplings, "the coupling round-trips through the project");
console.log("save: the coupling is kept with the project");

// A third gear seated on the frame, at the mating phase along -X: mate_phase(0, 12, 180, 24) = 352.5. 1 mm too far
// first: not coupled, with the reason.
assert.equal((await call("model_place", { object: pinion, angle: 0 })).ok, true);
const far = await solid({ gear: { teeth: 24, module: 2, thickness: 6, phaseDeg: 352.5 }, name: "far" });
assert.equal((await call("model_place", { object: far, to: frame, x: -37, y: 0, z: 4 })).ok, true);
const recoupled = await call("model_place", { object: frame, gears: "couple" });
const notCoupled = recoupled.notCoupled as { gears: string[]; reason: string }[];
assert.deepEqual(notCoupled, [{ gears: ["pinion", "far"], reason: "pinion and far are not coupled: they are too far apart (centres 37 mm apart, they mesh at 36 mm)." }], show(recoupled));
assert.equal((recoupled.couplings as Row[]).length, 1, "the meshing pair is still coupled");
console.log(`not meshing: ${notCoupled[0]!.reason}`);

// At its centre distance the gear seated on the frame meshes. Couple gears gives it a hinge about its axis
// (docs/plan-gear-kinds.md, stage 1), and the train of three turns.
assert.equal((await call("model_place", { object: far, to: frame, x: -36, y: 0, z: 4 })).ok, true);
const given = await call("model_place", { object: pinion, gears: "couple" });
assert.deepEqual([given.hinged, (given.couplings as Row[]).length, given.locked], [["far"], 2, undefined], show(given));
assert.ok(String(given.note).startsWith("Gave far a hinge about its axis."), show(given));
console.log(`hinged: ${String(given.note).split(".")[0]}.`);

// Held on purpose (a ring fused to the frame): it loses its hinge, Couple gears leaves it so, the train locks, and a
// turn moves nothing.
const held = await call("model_place", { object: far, joint: { kind: "held" } });
assert.equal(held.ok, true, show(held));
const lockedReply = await call("model_place", { object: pinion, gears: "couple" });
assert.equal(lockedReply.hinged, undefined, "a held gear is never given a hinge");
const locked = lockedReply.locked as { gears: string[]; reason: string }[];
assert.deepEqual(locked, [{ gears: ["pinion", "wheel", "far"], reason: "pinion, wheel and far are locked: far cannot turn, and the train meshes with it." }], show(lockedReply));
const refused = await call("model_place", { object: wheel, angle: 10 });
assert.equal(refused.ok, false, "a locked train refuses the turn");
assert.equal(String(refused.reason), locked[0]!.reason);
assert.deepEqual([angleOf(pinion), angleOf(wheel)], [0, 0], "and nothing moved");
console.log(`locked: ${locked[0]!.reason}`);

const dropped = await call("model_place", { object: pinion, gears: "uncouple" });
assert.deepEqual(dropped.couplings, [], show(dropped));
console.log("MCP gear train: couple, turn, check, list, save, refusals and uncouple ok");

// --- Stage 1 (docs/plan-gear-kinds.md): three free gears at mesh, no frame, no hinges, no assembly.
{
  const t = new Session(fakeEngine());
  const go = async (name: string, input: Reply = {}) => (await t.call(name, input)) as Reply;
  const make = async (input: Reply) => {
    const made = await go("solid_new", input);
    assert.equal(made.ok, true, show(made));
    return String(made.object);
  };
  // mate_phase(172.5, 24, 0, 18) = 180: the third gear on from the wheel, 42 mm from it.
  const p = await make({ gear: { teeth: 12, module: 2, thickness: 6, bore: 5 }, name: "pinion" });
  const w = await make({ gear: { teeth: 24, module: 2, thickness: 6, bore: 5, phaseDeg: WHEEL_PHASE }, name: "wheel" });
  const th = await make({ gear: { teeth: 18, module: 2, thickness: 6, bore: 5, phaseDeg: 180 }, name: "third" });
  for (const [object, x] of [[w, 36], [th, 78]] as const) assert.equal((await go("model_place", { object, x, y: 0, z: 0 })).ok, true);
  assert.equal(t.assemblies.length, 0, "nothing is assembled yet");
  const made = await go("model_place", { object: p, gears: "couple" });
  assert.equal(made.ok, true, show(made));
  assert.deepEqual([made.hinged, made.madeAssembly, made.assembly], [["pinion", "wheel", "third"], "Gear train", "Gear train"], show(made));
  assert.deepEqual((made.couplings as Row[]).map((row) => [row.driver, row.driven, row.ratio]), [[p, w, -0.5], [w, th, -1.333333]], show(made));
  assert.deepEqual((made.checked as { bad: unknown[] }).bad, [], "the validator's sampled turn meshes everywhere");
  assert.ok(String(made.note).startsWith("Gave pinion, wheel and third a hinge about their axes. They stand in a new assembly, Gear train. pinion turns on the plate."), show(made));
  const centre = (id: string) => t.objects.find((obj) => obj.id === id)!.modelPose.t;
  const angle = (id: string) => { const joint = t.assemblies[0]!.members.find((row) => row.object === id)?.joint; return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN; };
  // The root turns on the plate; the others stay on their pins.
  const turned = await go("model_place", { object: p, angle: 30, reply: "angles" });
  assert.equal(turned.ok, true, show(turned));
  assert.deepEqual([angle(w), angle(th)].map((v) => Math.round(v * 1e9) / 1e9), [-15, 20], show(t.assemblies));
  assert.deepEqual([centre(w), centre(th)].map((v) => v.map((n) => Math.round(n * 1e9) / 1e9)), [[36, 0, 0], [78, 0, 0]], "the wheel and the third stayed on their pins");
  for (const id of [p, w]) {
    const check = await go("model_check", { object: id });
    const row = (check.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(w) && [one.a, one.b].includes(id === p ? p : th));
    assert.equal(row?.verdict, "meshing", show(check.gears));
  }
  // A member drives the root back.
  assert.equal((await go("model_place", { object: th, angle: 0 })).ok, true);
  assert.ok(Math.abs(angle(p)) < 1e-9 && Math.abs(angle(w)) < 1e-9, `the third back to 0 brings the train to 0: ${angle(p)}, ${angle(w)}`);
  // The project keeps it all, and the train turns after reopening.
  const kept = await go("project_save", { name: "free-train.lime" });
  assert.equal(kept.ok, true, show(kept));
  const u = new Session(fakeEngine());
  assert.equal(((await u.call("project_open", { path: String(kept.path) })) as Reply).ok, true);
  const listedAgain = (await u.call("model_place", { object: p, gears: "list" })) as Reply;
  assert.deepEqual(listedAgain.couplings, made.couplings, "the couplings round-trip");
  assert.equal(((await u.call("model_place", { object: p, angle: -40 })) as Reply).ok, true);
  const reopenedAngle = u.assemblies[0]!.members.find((row) => row.object === w)?.joint;
  assert.ok(reopenedAngle?.kind === "hinge" && Math.abs((reopenedAngle.angle ?? 0) - 20) < 1e-9, show(reopenedAngle));
  // One plate_undo takes back the whole Couple gears: no assembly, no hinge, every pose as before.
  const v = new Session(fakeEngine());
  const vgo = async (name: string, input: Reply = {}) => (await v.call(name, input)) as Reply;
  const vp = String((await vgo("solid_new", { gear: { teeth: 12, module: 2, thickness: 6 }, name: "pinion" })).object);
  const vw = String((await vgo("solid_new", { gear: { teeth: 24, module: 2, thickness: 6, phaseDeg: WHEEL_PHASE }, name: "wheel" })).object);
  assert.equal((await vgo("model_place", { object: vw, x: 36, y: 0, z: 0 })).ok, true);
  const frames = v.objects.map((obj) => obj.frame);
  assert.equal((await vgo("model_place", { object: vw, gears: "couple" })).ok, true);
  assert.equal(v.assemblies.length, 1);
  assert.equal((await vgo("plate_undo")).ok, true);
  assert.deepEqual([v.assemblies.length, v.objects.map((obj) => obj.frame)], [0, frames], "one Undo takes it all back");
  // A free gear that meshes with nothing says so.
  const lone = await vgo("model_place", { object: vp, gears: "couple" });
  assert.equal(lone.ok, true, "the pinion meshes with the wheel again");
  const alone = String((await vgo("solid_new", { gear: { teeth: 20, module: 2, thickness: 6 }, name: "alone" })).object);
  assert.equal((await vgo("model_place", { object: alone, x: 0, y: 90, z: 0 })).ok, true);
  const nothing = await vgo("model_place", { object: alone, gears: "couple" });
  assert.equal(nothing.ok, false, show(nothing));
  console.log("MCP free gears: couple makes the train, the root turns on the plate, save, reopen and one undo ok");
}

// --- Stage 2 (docs/plan-gear-kinds.md): a ring gear and a planetary stage over MCP. The ring (36, internal) is the root,
// the sun and a carrier sit on it, three planets on the carrier; nothing has a joint.
{
  const { matePhase, matePhaseInternal } = await import("../src/gear-pair.ts");
  const t = new Session(fakeEngine());
  const go = async (name: string, input: Reply = {}) => (await t.call(name, input)) as Reply;
  const make = async (input: Reply) => {
    const made = await go("solid_new", input);
    assert.equal(made.ok, true, show(made));
    return String(made.object);
  };
  const planetPhase = (deg: number) => matePhase(0, 12, deg, 12);
  const refusedRing = await go("solid_new", { gear: { teeth: 36, module: 1, thickness: 6, internal: true, profileShift: 0.2 } });
  assert.equal(refusedRing.ok, false, "a ring takes no profile shift");
  const ring = await make({ gear: { teeth: 36, module: 1, thickness: 6, internal: true, phaseDeg: matePhaseInternal(planetPhase(0), 12, 0, 36) }, name: "ring" });
  const sun = await make({ gear: { teeth: 12, module: 1, thickness: 6 }, name: "sun" });
  const carrier = await make({ primitive: "cylinder", radius: 15, height: 2, name: "carrier" });
  assert.equal((await go("model_place", { object: sun, to: ring, x: 0, y: 0, z: 0 })).ok, true);
  assert.equal((await go("model_place", { object: carrier, to: ring, x: 0, y: 0, z: 6 })).ok, true);
  const planets: string[] = [];
  for (const [i, deg] of [0, 120, 240].entries()) {
    const planet = await make({ gear: { teeth: 12, module: 1, thickness: 6, phaseDeg: planetPhase(deg) }, name: `planet ${i + 1}` });
    assert.equal((await go("model_place", { object: planet, to: carrier, x: 12 * Math.cos((deg * Math.PI) / 180), y: 12 * Math.sin((deg * Math.PI) / 180), z: -6 })).ok, true);
    planets.push(planet);
  }
  const check = await go("model_check", { object: planets[0]! });
  const ringRow = (check.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(ring));
  assert.equal(ringRow?.verdict, "meshing", `model_check calls the planet and the ring meshing: ${show(check.gears)}`);
  const coupledStage = await go("model_place", { object: sun, gears: "couple" });
  assert.equal(coupledStage.ok, true, show(coupledStage));
  assert.deepEqual(coupledStage.hinged, ["carrier", "sun", "planet 1", "planet 2", "planet 3"], show(coupledStage));
  const rows = coupledStage.couplings as (Row & { carrier?: string; carrierRatio?: number })[];
  assert.equal(rows.length, 6, show(rows));
  assert.ok(rows.every((row) => row.carrier === carrier), "every mesh goes through the carrier");
  assert.equal(coupledStage.locked, undefined, show(coupledStage));
  assert.deepEqual((coupledStage.checked as { bad: unknown[] }).bad, [], "the validator's sampled turn meshes everywhere");
  const angle = (id: string) => { const joint = t.assemblies[0]!.members.find((row) => row.object === id)?.joint; return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN; };
  assert.equal((await go("model_place", { object: sun, angle: 40 })).ok, true);
  assert.ok(Math.abs(angle(carrier) - 10) < 1e-9 && Math.abs(angle(planets[1]!) + 30) < 1e-9, `sun 40: carrier ${angle(carrier)}, planet ${angle(planets[1]!)}`);
  const after = await go("model_check", { object: planets[1]! });
  for (const other of [sun, ring]) {
    const row = (after.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(other));
    assert.equal(row?.verdict, "meshing", `turned, planet 2 still meshes with ${other}: ${show(after.gears)}`);
  }
  // All three free (the ring given a hinge by hand) is refused with its sentence, and nothing moves.
  assert.equal((await go("model_place", { object: ring, joint: { kind: "hinge", pivot: [0, 0, 3], axis: [0, 0, 1] } })).ok, true);
  const free = await go("model_place", { object: sun, gears: "couple" });
  assert.ok(String(show(free.locked)).includes("turn more than one way"), show(free));
  // Held again: the ring is the housing and the stage turns.
  assert.equal((await go("model_place", { object: ring, joint: { kind: "held" } })).ok, true);
  const again = await go("model_place", { object: sun, gears: "couple" });
  assert.equal(again.locked, undefined, show(again));
  console.log("MCP planetary: a ring, a sun, three planets on a carrier: couple, turn, model_check meshing, hold one ok");
}

// --- Stage 3 (docs/plan-gear-kinds.md): a rack and a pinion, free, at mesh. Couple gears gives the pinion a hinge and the
// rack a slide along its teeth; the pinion's angle moves the rack PI m z / 360 mm a degree, and the rack's travel turns it.
{
  const t = new Session(fakeEngine());
  const go = async (name: string, input: Reply = {}) => (await t.call(name, input)) as Reply;
  const make = async (input: Reply) => {
    const made = await go("solid_new", input);
    assert.equal(made.ok, true, show(made));
    return String(made.object);
  };
  const refusedRack = await go("solid_new", { gear: { teeth: 40, module: 1, thickness: 6, rack: true, bore: 3 } });
  assert.equal(refusedRack.ok, false, "a rack takes no bore");
  const pinion = await make({ gear: { teeth: 12, module: 1, thickness: 6, phaseDeg: -90 }, name: "pinion" });
  const rack = await make({ gear: { teeth: 40, module: 1, thickness: 6, rack: true }, name: "rack" });
  assert.equal((await go("model_place", { object: pinion, x: 10 * Math.PI, y: 6, z: 0 })).ok, true);
  assert.equal((await go("model_place", { object: rack, x: Math.PI / 2, y: 0, z: 0 })).ok, true);
  const check = await go("model_check", { object: rack });
  assert.equal((check.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(pinion))?.verdict, "meshing", show(check.gears));
  const made = await go("model_place", { object: pinion, gears: "couple" });
  assert.equal(made.ok, true, show(made));
  assert.deepEqual([made.hinged, made.madeAssembly], [["pinion"], "Gear train"], show(made));
  assert.ok(String(made.note).includes("Gave rack a slide along its teeth.") && show(made.slid) === show(["rack"]), show(made));
  assert.deepEqual((made.couplings as Row[]).map((row) => [row.driver, row.driven, row.ratio]), [[pinion, rack, Math.round((Math.PI / 30) * 1e6) / 1e6]], show(made));
  assert.deepEqual((made.checked as { bad: unknown[] }).bad, [], "the validator's sampled turn meshes everywhere");
  const travel = () => { const joint = t.assemblies[0]!.members.find((row) => row.object === rack)?.joint; return joint?.kind === "slide" ? joint.travel ?? 0 : NaN; };
  const turned = await go("model_place", { object: pinion, angle: 30, reply: "angles" });
  assert.equal(turned.ok, true, show(turned));
  assert.ok(Math.abs(travel() - Math.PI) < 1e-9, `pinion 30: the rack travels PI, not ${travel()}`);
  assert.ok((turned.angles as { object: string; travel?: number }[]).some((row) => row.object === rack && Math.abs((row.travel ?? 0) - Math.PI) < 1e-9), show(turned));
  const after = await go("model_check", { object: rack });
  assert.equal((after.gears as GearRow[] | undefined)?.find((one) => [one.a, one.b].includes(pinion))?.verdict, "meshing", `turned, they still mesh: ${show(after.gears)}`);
  assert.equal((await go("model_place", { object: rack, travel: 0 })).ok, true);
  const pinAngle = (t.assemblies[0]!.members.find((row) => row.object === pinion)!.joint as { angle?: number }).angle ?? NaN;
  assert.ok(Math.abs(pinAngle) < 1e-9, `the rack back to 0 brings the pinion to 0: ${pinAngle}`);
  assert.equal((await go("model_place", { object: rack, angle: 10 })).ok, false, "a slide takes travel, not angle");
  assert.equal((await go("model_place", { object: pinion, travel: 10 })).ok, false, "a hinge takes angle, not travel");
  console.log("MCP rack: couple gives a hinge and a slide, the pinion moves the rack PI m z / 360 mm a degree, and back");
}

// --- Stage 4 (docs/plan-gear-kinds.md): two gears whose axes cross say so, and nothing is made.
{
  const t = new Session(fakeEngine());
  const go = async (name: string, input: Reply = {}) => (await t.call(name, input)) as Reply;
  const flat = String((await go("solid_new", { gear: { teeth: 20, module: 1, thickness: 6 }, name: "flat" })).object);
  const standing = String((await go("solid_new", { gear: { teeth: 20, module: 1, thickness: 6 }, name: "standing" })).object);
  assert.equal((await go("model_place", { object: standing, x: 12, y: 0, z: 14, turnX: 90 })).ok, true);
  const crossed = await go("model_place", { object: flat, gears: "couple" });
  assert.equal(crossed.ok, false, show(crossed));
  assert.ok(String(crossed.reason ?? crossed.message).includes("flat and standing are not coupled: their axes cross at 90°, and bevel gears and worms are not covered."), show(crossed));
  assert.equal(t.assemblies.length, 0, "nothing was made");
  console.log("MCP crossed axes: bevel and worm pairs are refused with a sentence, and nothing is made");
}
