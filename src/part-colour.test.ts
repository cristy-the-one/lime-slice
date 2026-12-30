/**
 * Part colour (docs/plan-kicad-parts.md, milestone 1): the one palette, the order that picks a colour (D3), `partColours`
 * patterns, and the stored field: undo, Duplicate and Split keep it, a project saves and reopens it, a file from before
 * reads without it, and a slice request is byte-identical with and without one.
 */
import { strict as assert } from "node:assert";

import { ID_MATRIX, type RigidPose } from "./mesh-place.ts";
import { addedCopy, addedMesh, addedSplit, oneObjectPlate, plateFileIsVersion2, revivePlate, slicePlateFields, snapPlate, withColor, withGlow, type PlateState } from "./plate.ts";
import * as THREE from "three";
import {
  colourRgb,
  GLASS,
  glassRgb,
  isGlow,
  isPartColour,
  paletteColour,
  paletteWarning,
  PART_PALETTE,
  partColourOf,
  partsMatching,
  patternsFirst,
  readPartColour,
  rgbColour,
} from "./part-colour.ts";
import { DEFAULT_PRESET } from "./presets.ts";
import { defaultProfile } from "./profiles.ts";
import { meshRecord, type LimeProject } from "./project.ts";
import { decodeProject, encodeProject, plainDocument } from "./project-codec.ts";

// --- One palette, and the order of D3.
assert.equal(PART_PALETTE.length, 10);
assert.ok(PART_PALETTE.every(isPartColour), "every palette entry is a stored colour");
assert.equal(paletteColour(0), PART_PALETTE[0]);
assert.equal(paletteColour(10), PART_PALETTE[0], "an eleventh part takes the first again");
assert.equal(paletteColour(-1), PART_PALETTE[9]);
assert.deepEqual(colourRgb("#4e79a7"), [78, 121, 167], "the render's first palette colour, as it always was");
assert.equal(rgbColour(colourRgb("#1c1c1e")), "#1c1c1e");
assert.equal(readPartColour(" #1C1C1E "), "#1c1c1e");
assert.equal(readPartColour("1c1c1e"), null, "a colour needs its #");
assert.equal(readPartColour("#1c1c1"), null);
assert.equal(readPartColour(42), null);

assert.deepEqual(partColourOf({ call: "#ff0000", animation: "#00ff00", part: "#0000ff", index: 3 }), { colour: "#ff0000", from: "call" });
assert.deepEqual(partColourOf({ animation: "#00ff00", part: "#0000ff", index: 3 }), { colour: "#00ff00", from: "animation" });
assert.deepEqual(partColourOf({ part: "#0000FF", index: 3 }), { colour: "#0000ff", from: "part" });
assert.deepEqual(partColourOf({ index: 3 }), { colour: PART_PALETTE[3], from: "palette" });
assert.deepEqual(partColourOf({ call: "red", part: "#0000ff", index: 0 }), { colour: "#0000ff", from: "part" }, "a colour that is not a hex is passed over");

// --- Patterns: "Lead *" names every lead, as rig.group does; a name on its own goes after the patterns.
const rows = ["Base", "Lead 1", "Lead 2", "Lead 3", "Lead 4", "Leader"].map((name, at) => ({ id: `obj_${at}`, name }));
assert.deepEqual(partsMatching(rows, "Lead *").map((row) => row.name), ["Lead 1", "Lead 2", "Lead 3", "Lead 4"]);
assert.deepEqual(partsMatching(rows, "Lead*").map((row) => row.name), ["Lead 1", "Lead 2", "Lead 3", "Lead 4", "Leader"]);
assert.deepEqual(partsMatching(rows, "Pin *"), []);
assert.deepEqual(patternsFirst({ "Lead 2": "#000000", "Lead *": "#ffffff" }).map(([name]) => name), ["Lead *", "Lead 2"]);
assert.equal(paletteWarning([]), null);
assert.match(paletteWarning(["Lead 1", "Lead 2", "Lead 3"])!, /^3 parts have no colour and were written in palette colours: Lead 1, Lead 2, Lead 3\./);
assert.match(paletteWarning(["Cap"])!, /^1 part has no colour and was written in palette colours: Cap\./);

// --- The stored field.
const box = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 10, 10, 10, 10, 0, 10, 0, 10, 0, 10]);
const mesh = (name: string) => ({ name, fileName: `${name}.stl`, bytes: new ArrayBuffer(8), sourcePos: box.slice(), stepTolerance: 0.1 });
const one = oneObjectPlate({ ...mesh("a"), orient: [...ID_MATRIX], partScale: 1, centered: false, offset: { x: 50, y: 50, z: 0 }, supportEdits: [], supportPaint: [], seamPaint: [] });
const plate: PlateState = addedMesh(one, mesh("b"), 200, 200)!;
const [a, b] = plate.objects.map((obj) => obj.id) as [string, string];
const coloured = withColor(plate, [b], "#1c1c1e");
assert.equal(coloured.objects.find((obj) => obj.id === b)?.color, "#1c1c1e");
assert.equal(coloured.objects.find((obj) => obj.id === a)?.color, undefined);
assert.equal(withColor(coloured, [b], "#1c1c1e"), coloured, "the same colour again changes nothing");
assert.equal(JSON.stringify(snapPlate(withColor(coloured, [b], null))), JSON.stringify(snapPlate(plate)), "cleared, the plate is as it was: absent, not empty");
assert.ok(!JSON.stringify(snapPlate(plate)).includes("color"), "a plate with no colour saves no field");

// Undo, Duplicate, a split and a lone part's file row keep it.
assert.equal(revivePlate(snapPlate(coloured))?.objects.find((obj) => obj.id === b)?.color, "#1c1c1e", "undo restores it");
assert.equal(addedCopy({ ...coloured, selectedId: b })!.objects.at(-1)?.color, "#1c1c1e", "a copy is the same colour");
assert.equal(addedSplit({ ...coloured, selectedId: b }, mesh("half"))!.objects.at(-1)?.color, "#1c1c1e", "so is a piece split off it");
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" } }]), false);
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" }, color: "#1c1c1e" }]), true, "a lone coloured part needs a row to keep it");

// A slice request is byte-identical with and without a colour: the slicer never reads it.
const tree = { supports: true, supportStyle: "tree" };
const pose = (): RigidPose => ({ rotation: [...ID_MATRIX] as RigidPose["rotation"], pivot: [0, 0, 0], translation: [0, 0, 0] });
const sent = (state: PlateState) => JSON.stringify(slicePlateFields(state.objects, pose, tree));
assert.equal(sent(coloured), sent(plate), "a colour changes no byte of the slice request");

// Glow has the same lifetime. Fractional strengths survive and switching it off removes the field.
const lit = withGlow(coloured, b, 3.5);
assert.equal(withGlow(lit, b, 3.5), lit);
assert.equal(withGlow(lit, b, 10_001), lit);
assert.deepEqual(snapPlate(withGlow(lit, b, 0)), snapPlate(coloured));
assert.ok([0, 0.1, 10_000].every(isGlow));
assert.ok(![-1, 10_000.1, NaN, Infinity, "3", null].some(isGlow));
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" }, glow: 3.5 }]), true);
assert.equal(plateFileIsVersion2([{ name: "a", mesh: { name: "a" }, glow: 0 }]), false);
assert.equal(revivePlate(snapPlate(lit))?.objects.find((obj) => obj.id === b)?.glow, 3.5);
assert.equal(addedCopy({ ...lit, selectedId: b })!.objects.at(-1)?.glow, 3.5);
assert.equal(addedSplit({ ...lit, selectedId: b }, mesh("half"))!.objects.at(-1)?.glow, 3.5);
assert.equal(sent(lit), sent(plate), "a light changes no byte of the slice request");

// --- A project saves and reopens it; a file from before, or one with a damaged colour, reads without it.
const stl = new Uint8Array(84);
const placement = { orient: [1, 0, 0, 0, 1, 0, 0, 0, 1] as LimeProject["placement"]["orient"], scale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, stepTolerance: 0.05 };
const object = (id: string, color?: string) => ({ id, name: `${id}.stl`, mesh: meshRecord(`${id}.stl`, stl), placement, supportEdits: [], ...(color ? { color } : {}) });
const project: LimeProject = {
  version: 2,
  mesh: meshRecord("a.stl", stl),
  placement,
  settings: { ...DEFAULT_PRESET },
  preset: null,
  profile: defaultProfile(),
  level: "simple",
  supportEdits: [],
  objects: [object("a"), { ...object("b", "#1c1c1e"), glow: 3.5, material: "nothing", glass: true }],
};
const text = await encodeProject(project);
const reopened = await decodeProject(text);
assert.ok(reopened.ok);
const light = reopened.project.objects?.[1];
assert.deepEqual([light?.glow, light?.material, light?.glass], [3.5, "nothing", true]);
assert.deepEqual(reopened.project.objects?.map((row) => row.color), [undefined, "#1c1c1e"], "saved and reopened, each part keeps its own");
const doc = await plainDocument(text);
const docRows = doc.objects as Record<string, unknown>[];
assert.equal(docRows[1]!.color, "#1c1c1e", "the file's key is color, the value #rrggbb");
assert.equal("color" in docRows[0]!, false);
assert.equal("glow" in docRows[0]!, false);
assert.equal(docRows[1]!.glow, 3.5);
const version = doc.version;
delete docRows[1]!.color;
delete docRows[1]!.glow;
const older = await decodeProject(JSON.stringify(doc));
assert.ok(older.ok, "a file from before part colours opens");
assert.ok(older.project.objects?.every((row) => row.color === undefined), "and has no colour");
docRows[1]!.color = "black";
docRows[1]!.glow = 10_001;
assert.equal(older.project.objects?.[1]?.glow, undefined, "a legacy glass ball made of nothing is unlit");
const damaged = await decodeProject(JSON.stringify(doc));
assert.ok(damaged.ok, "a damaged colour does not stop the file");
assert.equal(damaged.project.objects?.[1]?.color, undefined, "and is left out");
assert.equal(damaged.project.objects?.[1]?.glow, undefined);
assert.equal((await plainDocument(await encodeProject(reopened.project))).version, version, "the project version stays");

// Glass: the renders' colour is the one three.js mixes for Pose (`paintGlass` in src/pose-view.ts).
for (const hex of ["#000000", "#ffffff", "#4e79a7", "#f28e2b", "#0a0208"]) {
  const pose = new THREE.Color(hex).lerp(new THREE.Color(GLASS.tint), GLASS.mix).getHexString();
  assert.equal(rgbColour(glassRgb(colourRgb(hex))), `#${pose}`, `${hex} as glass`);
}

console.log("part-colour: ok");
