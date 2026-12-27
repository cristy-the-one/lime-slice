/** What a part is made of (docs/plan-build-wins.md, W3): the words, the plate's copies, the files and the live link. */
import { strict as assert } from "node:assert";

import { bridgeGlow, bridgeHumanChanges, bridgeMaterial, bridgeServerBaseline, bridgeTouched, type BridgeMessage, type MirrorObject } from "./bridge.ts";
import { ID_MATRIX } from "./mesh-place.ts";
import { askedMaterial, densityOf, forShow, MATERIALS, materialName, materialPhrase, movingDensityOf, readPartMaterial, withMaterial, type PartMaterial } from "./part-material.ts";
import { AppRecipeCalls, type AppEngine, type AppRunEnv } from "./recipe/app-calls.ts";
import { addedCopy, addedMesh, addedSplit, oneObjectPlate, plateFileIsVersion2, revivePlate, snapPlate, type PlateState } from "./plate.ts";

// --- The words and the densities.
assert.equal(densityOf({}, 1.24), 1.24, "a part with none is of the filament");
assert.equal(densityOf({ material: "steel" }, 1.24), 7.85);
assert.equal(densityOf({ material: 7.2 }, 1.24), 7.2);
for (const name of Object.keys(MATERIALS)) assert.equal(readPartMaterial(name), name);
for (const bad of ["Steel", "filament", "toString", "", 0, -1, 26, Number.NaN, Infinity, null, undefined, {}, ["steel"]]) assert.equal(readPartMaterial(bad), null, String(bad));
assert.equal(askedMaterial("filament"), null);
assert.match((askedMaterial("unobtainium") as { reason: string }).reason, /^material is filament, steel, stainless steel, brass, aluminium, glass, wood, rubber, nothing, or a density in g\/cm³ from 0\.01 to 25\.$/);
assert.deepEqual([materialName("stainless steel"), materialName(7.2)], ["Stainless steel", "Density 7.2"]);
// A part for show is made of nothing: no weight, but a body a joint swings has that of air.
assert.deepEqual([densityOf({ material: "nothing" }, 1.24), forShow({ material: "nothing" }), forShow({ material: "steel" }), forShow({}), forShow(null)], [0, true, false, false, false]);
assert.ok(movingDensityOf({ material: "nothing" }, 1.24) > 0 && movingDensityOf({ material: "nothing" }, 1.24) < 0.01 && movingDensityOf({}, 1.24) === 1.24);
const pla = { name: "PLA", densityGCm3: 1.24 };
assert.equal(materialPhrase([{ name: "Rod", material: "steel" }], pla), "steel (7.85 g/cm³)");
assert.equal(materialPhrase([{ name: "Rod" }], pla), "the filament PLA (1.24 g/cm³)");
assert.equal(materialPhrase([{ name: "Rod" }, { name: "Beam", material: "nothing" }], pla), "Beam of nothing, for show; the rest of the filament PLA (1.24 g/cm³)");
assert.equal(materialPhrase([{ name: "Rod", material: "steel" }, { name: "Pin", material: "steel" }, { name: "Arm" }, { name: "Bob", material: 11.3 }], pla),
  "Rod, Pin of steel (7.85 g/cm³); Bob of 11.3 g/cm³ as typed; the rest of the filament PLA (1.24 g/cm³)");

// --- The plate: absent for the filament, kept by Undo, Duplicate, a split and a lone part's file row.
const box = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 10, 10, 10, 10, 0, 10, 0, 10, 0, 10]);
const mesh = (name: string) => ({ name, fileName: `${name}.stl`, bytes: new ArrayBuffer(8), sourcePos: box.slice(), stepTolerance: 0.1 });
const one = oneObjectPlate({ ...mesh("a"), orient: [...ID_MATRIX], partScale: 1, centered: false, offset: { x: 50, y: 50, z: 0 }, supportEdits: [], supportPaint: [], seamPaint: [] });
const plate: PlateState = addedMesh(one, mesh("b"), 200, 200)!;
const b = plate.objects[1]!.id;
const made = (state: PlateState, material: PartMaterial | null): PlateState => ({ ...state, objects: state.objects.map((obj) => (obj.id === b ? withMaterial(obj, material) : obj)) });
const before = JSON.stringify(snapPlate(plate));
assert.ok(!before.includes("material"), "a project without one saves as before");
assert.equal(JSON.stringify(snapPlate(made(made(plate, "steel"), null))), before, "steel and back is the plate as it was");
const steel = made(plate, "steel");
assert.equal(revivePlate(snapPlate(steel))?.objects.find((obj) => obj.id === b)?.material, "steel");
assert.equal(addedCopy({ ...steel, selectedId: b })!.objects.at(-1)!.material, "steel", "a copy is of the same");
assert.equal(addedSplit({ ...steel, selectedId: b }, mesh("half"))!.objects.at(-1)!.material, "steel", "and so is the other half of a cut");
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" }, material: 7.2 }]), true, "a lone part needs a row to keep it");

// --- The live link: MCP's word where MCP changed it; one only the person set survives any later call.
const row = (object: string, material?: string | number) => ({ object, name: object, scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX], meshHash: "h", ...(material === undefined ? {} : { material }) });
const message = (...rows: ReturnType<typeof row>[]) => ({ tool: "object_place", ok: true, plate: rows }) as unknown as BridgeMessage;
const here = (id: string, material: string | number): MirrorObject<null> => ({ id, name: id, scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX], meshHash: "h", material, extra: null });
const sent = bridgeServerBaseline(message(row("p", "")));
assert.deepEqual([...bridgeMaterial(message(row("p", "steel")), [here("p", "")], sent)], [["p", "steel"]], "MCP makes it steel");
assert.deepEqual([...bridgeMaterial(message(row("p", "")), [here("p", "brass")], sent)], [], "the person's brass stays over an unrelated call");
assert.deepEqual([...bridgeMaterial(message(row("p", "")), [here("p", "brass")], bridgeServerBaseline(message(row("p", "brass"))))], [["p", ""]], "MCP takes it back");
assert.deepEqual([...bridgeMaterial(message(row("new", 7.2)), [], sent)], [["new", 7.2]], "a new part brings its own");
assert.deepEqual([...bridgeMaterial(message(row("p")), [here("p", "brass")], sent)], [], "an older server sends none");

const light = (glow: number) => message(Object.assign(row("p", "nothing"), { glow }));
const unlit = bridgeServerBaseline(light(0));
const glowing = [{ ...here("p", "nothing"), glow: 3.5 }];
assert.deepEqual([...bridgeGlow(light(3.5), [], null)], [["p", 3.5]], "a new part can emit light");
assert.deepEqual([...bridgeGlow(light(0), glowing, unlit)], [], "a local change survives unrelated MCP edits");
assert.deepEqual([...bridgeGlow(light(0), glowing, bridgeServerBaseline(light(3.5)))], [["p", 0]], "MCP can turn it off");
assert.deepEqual([...bridgeGlow(message(row("p")), glowing, unlit)], [], "older servers leave lights unchanged");

// The person's choice is a change of theirs, which tandem_pull brings over.
const touch = (material?: PartMaterial) => ({ id: "p", name: "p", orient: [...ID_MATRIX], partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, ...(material === undefined ? {} : { material }) });
assert.deepEqual(bridgeTouched([touch()], [touch("steel")]), ["p"]);
const [change] = bridgeHumanChanges([here("p", "steel")], sent, new Set(["p"]));
assert.deepEqual([change?.material, (change?.base as { material?: string }).material], ["steel", ""]);
assert.equal("dontPrint" in change!, false, "and says nothing of the switch");
assert.deepEqual(bridgeHumanChanges([here("p", "steel")], sent, new Set()), [], "not when no step of theirs changed it");

// --- A recipe the window runs itself (s.material): the part it made keeps the material, and nothing else is placed by it.
{
  const engine = { open: async () => ({}), tree: async () => ({}) } as unknown as AppEngine;
  const run = new AppRecipeCalls(null, engine, { chordMm: 0.05 } as unknown as AppRunEnv);
  const call = async (tool: string, args: Record<string, unknown>) => await run.call({ id: 1, tool, args, line: 1 });
  const rod = await call("solid_new", { primitive: "cylinder", radius: 1.5, height: 85, name: "Rod" });
  const object = (rod as { result?: { object?: string } }).result?.object;
  assert.ok(object, JSON.stringify(rod));
  const steelRod = await call("object_place", { object, material: "steel" });
  assert.equal((steelRod as { result?: { material?: unknown } }).result?.material, "steel", JSON.stringify(steelRod));
  assert.deepEqual([run.all[0]!.material, run.all[0]!.placed], ["steel", false]);
  const refused = await call("object_place", { object, material: "unobtainium" });
  assert.match(JSON.stringify(refused), /material is filament, steel/);
  assert.equal(run.all[0]!.material, "steel", "a refusal changes nothing");
  await call("object_place", { object, material: "filament" });
  assert.equal(run.all[0]!.material, undefined);
  await call("object_place", { object, material: "nothing" });
  const lamp = await call("model_place", { object, colour: "#ffe9a6", glow: 3.5 });
  assert.equal((lamp as { result?: { glow?: number } }).result?.glow, 3.5, JSON.stringify(lamp));
  assert.deepEqual([run.all[0]!.material, run.all[0]!.color, run.all[0]!.glow, run.all[0]!.placed], ["nothing", "#ffe9a6", 3.5, false]);
  const invalidGlow = await call("model_place", { object, colour: "#000000", glow: -1 });
  assert.equal(invalidGlow.ok, false);
  assert.deepEqual([run.all[0]!.color, run.all[0]!.glow], ["#ffe9a6", 3.5], "a refused glow leaves the colour alone too");
  await call("model_place", { object, glow: 0 });
  assert.equal(run.all[0]!.glow, undefined);
}

console.log("part-material: ok");
