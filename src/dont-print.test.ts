/** "Don't print" (docs/plan-dont-print.md, P1): the flag, the one filter, and how the live link merges the switch. */
import { strict as assert } from "node:assert";

import { bridgeDontPrint, bridgeHumanChanges, bridgeServerBaseline, bridgeTouched, type BridgeMessage, type MirrorObject } from "./bridge.ts";
import { ID_MATRIX } from "./mesh-place.ts";
import { addedCopy, addedMesh, addedSplit, arrangedObjects, boundEntries, nothingPrints, oneObjectPlate, plateFileIsVersion2, plateListed, printedObjects, prints, revivePlate, snapPlate, withDontPrint, type PlateState } from "./plate.ts";

/** A 10 mm box's corners are enough: every check here reads bounds. */
const box = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 10, 10, 10, 10, 0, 10, 0, 10, 0, 10]);
const mesh = (name: string) => ({ name, fileName: `${name}.stl`, bytes: new ArrayBuffer(8), sourcePos: box.slice(), stepTolerance: 0.1 });
const one = oneObjectPlate({ ...mesh("a"), orient: [...ID_MATRIX], partScale: 1, centered: false, offset: { x: 50, y: 50, z: 0 }, supportEdits: [], supportPaint: [], seamPaint: [] });
const plate: PlateState = addedMesh(addedMesh(one, mesh("b"), 200, 200)!, mesh("c"), 200, 200)!;
const [a, b, c] = plate.objects.map((obj) => obj.id) as [string, string, string];
const switched = (state: PlateState, id: string, on = true): PlateState => ({ ...state, objects: state.objects.map((obj) => (obj.id === id ? withDontPrint(obj, on) : obj)) });

// The flag is absent, not false, when the part prints: a project without it saves the same bytes as before.
const before = JSON.stringify(snapPlate(plate));
assert.equal(JSON.stringify(snapPlate(switched(switched(plate, b), b, false))), before, "on and off again is the plate as it was");
assert.ok(!before.includes("dontPrint"));

const off = switched(plate, b);
assert.deepEqual(printedObjects(off.objects).map((obj) => obj.id), [a, c]);
assert.equal(nothingPrints(off.objects), false);
assert.equal(nothingPrints([]), false, "an empty plate has its own reason");
assert.equal(nothingPrints(off.objects.map((obj) => withDontPrint(obj, true))), true);

// One part left to print out of several is still sent by name, never as "the selected part".
const last = switched(off, c);
assert.equal(printedObjects(last.objects).length, 1);
assert.equal(plateListed(last), true);

// Undo, Duplicate, a split and a lone part's file row keep it.
const revived = revivePlate(snapPlate(off));
assert.equal(prints(revived?.objects.find((obj) => obj.id === b)), false);
const copied = addedCopy({ ...off, selectedId: b })!;
assert.equal(prints(copied.objects.at(-1)), false, "a copy of a part that is not printed is not printed");
const split = addedSplit({ ...off, selectedId: b }, mesh("half"))!;
assert.equal(prints(split.objects.at(-1)), false, "nor is its other half");
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" } }]), false);
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" }, dontPrint: true }]), true, "a lone part with the switch needs a row to keep it");

// Arrange leaves it where it is and gives it no room.
const stacked: PlateState = { ...off, objects: off.objects.map((obj) => ({ ...obj, centered: false, offset: { x: 40, y: 40, z: 0 } })) };
const laid = arrangedObjects(stacked.objects, 200, 200);
assert.equal(laid.find((obj) => obj.id === b), stacked.objects.find((obj) => obj.id === b), "not moved");
const withoutB = arrangedObjects(stacked.objects.filter((obj) => obj.id !== b), 200, 200);
assert.deepEqual(laid.filter((obj) => obj.id !== b), withoutB, "the others land as if it were not there");
const around = arrangedObjects(stacked.objects, 200, 200, undefined, new Set([a, b]));
assert.deepEqual(around.filter((obj) => obj.id !== b), arrangedObjects(stacked.objects.filter((obj) => obj.id !== b), 200, 200, undefined, new Set([a])), "and when only some are laid out");

// Overlap colouring leaves it out, and the drawing is told to fade it.
const onlyAOverB = switched(stacked, c);
assert.ok(boundEntries(onlyAOverB, 200, 200).every((entry) => !entry.overlap));
assert.deepEqual(boundEntries(stacked, 200, 200).filter((entry) => entry.faded).map((entry) => entry.id), [b]);
assert.deepEqual(boundEntries(stacked, 200, 200).filter((entry) => entry.overlap).map((entry) => entry.id), [a, c]);

// --- The live link. MCP's word is taken where MCP changed it; a switch only the person set survives any later call.
const row = (object: string, dontPrint?: boolean) => ({ object, name: object, scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX], meshHash: "h", ...(dontPrint === undefined ? {} : { dontPrint }) });
const message = (...rows: ReturnType<typeof row>[]) => ({ tool: "object_place", ok: true, plate: rows }) as unknown as BridgeMessage;
const here = (id: string, dontPrint: boolean): MirrorObject<null> => ({ id, name: id, scalePercent: 100, centered: true, offset: { x: 0, y: 0, z: 0 }, orient: [...ID_MATRIX], meshHash: "h", dontPrint, extra: null });
const sentOn = bridgeServerBaseline(message(row("p", false)));
assert.deepEqual([...bridgeDontPrint(message(row("p", true)), [here("p", false)], sentOn)], [["p", true]], "MCP switches it off");
assert.deepEqual([...bridgeDontPrint(message(row("p", false)), [here("p", true)], sentOn)], [], "the person's switch stays over an unrelated call");
assert.deepEqual([...bridgeDontPrint(message(row("p", false)), [here("p", true)], bridgeServerBaseline(message(row("p", true))))], [["p", false]], "MCP switches it on again");
assert.deepEqual([...bridgeDontPrint(message(row("new", true)), [], sentOn)], [["new", true]], "a new part brings its own");
assert.deepEqual([...bridgeDontPrint(message(row("p")), [here("p", true)], sentOn)], [], "an older server sends none");

// The person's switch is a change of theirs, which tandem_pull brings over.
const touch = (dontPrint: boolean) => ({ id: "p", name: "p", orient: [...ID_MATRIX], partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, dontPrint });
assert.deepEqual(bridgeTouched([touch(false)], [touch(true)]), ["p"]);
const [change] = bridgeHumanChanges([here("p", true)], sentOn, new Set(["p"]));
assert.equal(change?.dontPrint, true);
assert.equal((change?.base as { dontPrint?: boolean }).dontPrint, false);
assert.deepEqual(bridgeHumanChanges([here("p", true)], sentOn, new Set()), [], "not when no step of theirs changed it");

console.log("dont-print: ok");
