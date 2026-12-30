import { addedParts } from "./plate-parts.ts";
import { encode3mf, ID_MATRIX, offBed, rotX, rotY, rotZ } from "./mesh-place.ts";
import type { Affine } from "./model-space.ts";
import { nextSplitAt } from "./split-at.ts";
import { workplaneIn } from "./workplane.ts";
import {
  addedCopy,
  assemblePlate,
  meshSeat,
  addedMesh,
  emptyPlate,
  addedSolid,
  addedSplit,
  objectMarks,
  ARRANGE_EDGE_MM,
  arrangeBoxes,
  arrangedObjects,
  boundsSize,
  boxesOverlapXY,
  laidFlat,
  meshToModel,
  oneObjectPlate,
  overlapLine,
  overlapPairs,
  placeObject,
  plateFileIsVersion2,
  plateListed,
  plateObjectPositions,
  platePlacedPositions,
  plateUnionBounds,
  readPlateSettings,
  revivePlate,
  setMeshSeat,
  slicePlateFields,
  snapPlate,
  withFrame,
  withModelPose,
  withWorkplane,
  type IncomingMesh,
  type PlateObject,
  type PlateState,
} from "./plate.ts";
import { check, done } from "./test-kit.ts";

function near(actual: number, expected: number, eps = 0.05): boolean {
  return Math.abs(actual - expected) <= eps;
}

function cube(size: number): Float32Array {
  return new Float32Array([
    0, 0, 0, size, 0, 0, 0, size, 0,
    0, 0, 0, size, 0, 0, 0, 0, size,
  ]);
}

function object(size: number, id: string, centered: boolean, offset = { x: 0, y: 0, z: 0 }): PlateObject {
  const bytes = new ArrayBuffer(8);
  return {
    id,
    name: id,
    fileName: `${id}.stl`,
    bytes,
    sourcePos: cube(size),
    orient: [...ID_MATRIX],
    partScale: 1,
    centered,
    offset,
    stepTolerance: 0.1,
    supportEdits: [],
    supportPaint: [],
    seamPaint: [],
    reinforcement: [],
    settings: {},
  };
}

const bed = 220;
const left = object(20, "part", true);
const right = object(20, "obj-2", true);
const same = placeObject(left, bed, bed).bounds;
const other = placeObject(right, bed, bed).bounds;
check("two centered copies overlap", boxesOverlapXY(same, other));
const line = (...pairs: string[]) => overlapLine(pairs.map((pair) => ({ a: pair[0]!, b: pair[1]! })), (id) => ({ a: "Base", b: "Foot 1", c: "Foot 2", d: "Jewel" })[id]!);
check("the overlap names both objects", JSON.stringify(overlapPairs([{ id: "a", bounds: same }, { id: "b", bounds: other }])) === '[{"a":"a","b":"b"}]');
check("one pair is named, none says nothing", line("ab") === "Base overlaps Foot 1" && line() === "");
check("one part under many is named, the many are counted", line("ab", "ac", "ad") === "Base overlaps 3 parts" && line("ac", "bc") === "Foot 2 overlaps 2 parts");
check("a tangle is one count", line("ab", "ac", "bd") === "4 parts overlap", line("ab", "ac", "bd"));

const touching = { min: [20, 0, 0] as [number, number, number], max: [40, 20, 20] as [number, number, number] };
const origin = { min: [0, 0, 0] as [number, number, number], max: [20, 20, 20] as [number, number, number] };
check("faces that only touch are not an overlap", !boxesOverlapXY(origin, touching));
const beside = { min: [30, 0, 0] as [number, number, number], max: [50, 20, 10] as [number, number, number] };
check("separated boxes are not an overlap", !boxesOverlapXY(origin, beside));

const plate = oneObjectPlate({
  name: "cube.stl",
  fileName: "cube.stl",
  bytes: left.bytes,
  sourcePos: left.sourcePos,
  orient: left.orient,
  partScale: 1,
  centered: true,
  offset: { x: 0, y: 0, z: 0 },
  stepTolerance: 0.1,
  supportEdits: [],
  supportPaint: [],
  seamPaint: [],
});
const copied = addedCopy(plate);
check("add selects the copy", copied?.selectedId !== "part" && copied?.objects.length === 2);
const arranged = arrangedObjects(copied!.objects, bed, bed);
const bounds = arranged.map((obj) => placeObject(obj, bed, bed).bounds);
check("arrange clears the overlap", !boxesOverlapXY(bounds[0]!, bounds[1]!));
const spaced = arrangedObjects(copied!.objects, bed, bed, 35).map((obj) => placeObject(obj, bed, bed).bounds);
check("arrange leaves the gap it is given", Math.abs(spaced[1]!.min[0] - spaced[0]!.max[0] - 35) < 0.01 || Math.abs(spaced[1]!.min[1] - spaced[0]!.max[1] - 35) < 0.01);
for (const box of bounds) {
  check("arranged boxes stay inside the bed", box.min[0] >= -0.05 && box.min[1] >= -0.05 && box.max[0] <= bed + 0.05 && box.max[1] <= bed + 0.05, JSON.stringify(box));
}
check("arrange does not rotate", arranged.every((obj) => obj.orient.every((value, index) => value === ID_MATRIX[index])));
check("the first box starts the edge margin in from the corner", near(bounds[0]!.min[0], ARRANGE_EDGE_MM) && near(bounds[0]!.min[1], ARRANGE_EDGE_MM));
check("the second box sits one gap to the right", near(bounds[1]!.min[0], ARRANGE_EDGE_MM + 22) && near(bounds[1]!.min[1], ARRANGE_EDGE_MM));

// Split to print's lay out: the objects already on the plate stay; the new pieces go around them and each other.
const keptObj = object(40, "kept", false, { x: 90, y: 90, z: 0 });
const keptAt = placeObject(keptObj, bed, bed).bounds;
const pieces = [object(30, "p2", false, { x: 90, y: 90, z: 0 }), object(30, "p3", false, { x: 90, y: 90, z: 0 })];
const piecesLaid = arrangedObjects([keptObj, ...pieces], bed, bed, undefined, new Set(["kept"]));
const piecesAt = piecesLaid.map((obj) => placeObject(obj, bed, bed).bounds);
check("a kept object is the same object, untouched", piecesLaid[0] === keptObj);
check("and stays where it was", JSON.stringify(piecesAt[0]) === JSON.stringify(keptAt), JSON.stringify(piecesAt[0]));
check("the pieces clear it and each other", !boxesOverlapXY(piecesAt[0]!, piecesAt[1]!) && !boxesOverlapXY(piecesAt[0]!, piecesAt[2]!) && !boxesOverlapXY(piecesAt[1]!, piecesAt[2]!), JSON.stringify(piecesAt));
check("by the arrange gap or more", piecesAt.slice(1).every((box) => [piecesAt[0]!, ...piecesAt.slice(1).filter((other) => other !== box)].every((other) => box.min[0] >= other.max[0] + 2 - 1e-6 || other.min[0] >= box.max[0] + 2 - 1e-6 || box.min[1] >= other.max[1] + 2 - 1e-6 || other.min[1] >= box.max[1] + 2 - 1e-6)), JSON.stringify(piecesAt));
check("on the bed", piecesAt.every((box) => box.min[0] >= -0.05 && box.min[1] >= -0.05 && box.max[0] <= bed + 0.05 && box.max[1] <= bed + 0.05), JSON.stringify(piecesAt));
check("the first piece takes the first clear spot, the edge margin in from the bed's corner", near(piecesAt[1]!.min[0], ARRANGE_EDGE_MM) && near(piecesAt[1]!.min[1], ARRANGE_EDGE_MM), JSON.stringify(piecesAt[1]));
check("an empty keep is the whole-plate arrange", JSON.stringify(arrangedObjects([keptObj, ...pieces], bed, bed, undefined, new Set())) === JSON.stringify(arrangedObjects([keptObj, ...pieces], bed, bed)));

// --- Milestone 7 on a belt printer: the length is unbounded, so six 70 mm pieces on a 100 mm wide belt stack along Y
// instead of spilling over the bed's far edge, in the order they were given, none overlapping.
{
  const belt = [object(70, "b1", false, { x: 0, y: 0, z: 0 }), object(70, "b2", false, { x: 0, y: 0, z: 0 }), object(70, "b3", false, { x: 0, y: 0, z: 0 }), object(70, "b4", false, { x: 0, y: 0, z: 0 })];
  const laid = arrangedObjects(belt, 100, 1e6, undefined, new Set([belt[0]!.id])).map((obj) => placeObject(obj, 100, 1e6).bounds);
  check("belt: every piece stays within the belt's width", laid.every((box) => box.min[0] >= -0.05 && box.max[0] <= 100.05), JSON.stringify(laid));
  check("belt: they stack along the belt, each one gap past the last", laid.slice(1).every((box, at) => box.min[1] >= laid[at]!.max[1] + 2 - 1e-6), JSON.stringify(laid.map((box) => [box.min[1], box.max[1]])));
  check("belt: none overlaps another", laid.every((a, i) => laid.every((b, j) => i >= j || !boxesOverlapXY(a, b))));
  const bounded = arrangedObjects(belt, 100, 100, undefined, new Set([belt[0]!.id])).map((obj) => placeObject(obj, 100, 100).bounds);
  check("a bounded bed of the same width has no room along the belt for them and runs them off its side, which a belt must not", bounded.some((box) => box.max[0] > 100.05 || box.max[1] > 100.05), JSON.stringify(bounded));
}

const wide = arrangeBoxes([
  { id: "a", minX: 0, minY: 0, maxX: 100, maxY: 20 },
  { id: "b", minX: 0, minY: 0, maxX: 100, maxY: 20 },
  { id: "c", minX: 0, minY: 0, maxX: 100, maxY: 20 },
], 220);
check("a row wraps before it leaves the bed", wide[0]?.minX === 0 && wide[1]?.minX === 102 && wide[2]?.minX === 0 && wide[2]?.minY === 22);
const packed = wide.map((move) => {
  const width = 100;
  const height = 20;
  return move.minX >= -0.05 && move.minY >= -0.05 && move.minX + width <= 220.05 && move.minY + height <= 220.05;
});
check("wrapped boxes stay inside the bed", packed.every(Boolean));

const snap = snapPlate({ objects: arranged, selectedId: arranged[1]!.id });
const revived = revivePlate(snap);
check("undo can restore the arranged plate", revived?.objects.length === 2 && revived.selectedId === arranged[1]!.id);
check("the restored offset matches", near(revived!.objects[1]!.offset.x, arranged[1]!.offset.x));

// A glass part (drawn see-through in Pose): undo restores it, a copy keeps it, and an object without the field is not glass.
{
  const glassy: PlateState = { objects: arranged.map((obj, i) => (i === 1 ? { ...obj, glass: true as const } : obj)), selectedId: arranged[1]!.id };
  const back = revivePlate(snapPlate(glassy));
  check("undo restores a glass part", back?.objects[1]?.glass === true && back.objects[0]?.glass === undefined);
  check("a plate without the field reads as not glass", revivePlate(snapPlate({ objects: arranged, selectedId: arranged[1]!.id }))!.objects.every((obj) => obj.glass === undefined));
  check("a copy of a glass part is glass", addedCopy(glassy)!.objects.at(-1)!.glass === true);
  check("a lone glass object is saved as an object row, so the mark has a place", plateFileIsVersion2([{ name: "left", mesh: { name: "left" }, glass: true }]));
  check("a lone plain object is not", !plateFileIsVersion2([{ name: "left", mesh: { name: "left" } }]));
}

check("one object without settings sends today's body", !plateListed(plate));
check("two objects send objects", plateListed(copied!));
check("one object with its own settings sends objects", plateListed({ objects: [{ ...left, settings: { supports: false } }], selectedId: "part" }));
const shoved = object(20, "wide", false, { x: 250, y: 0, z: 0 });
check("a box past the bed warns in X", offBed(placeObject(shoved, bed, bed).bounds, bed, bed, 250).includes("outside the bed in X"));
check("on a belt a box past the bed in X, Y, and Z is not a bed warning, only a width over the belt is", offBed({ min: [0, -300, 0], max: [20, 900, 900] }, 200, 200, 250, true).length === 0 && offBed({ min: [0, 0, 0], max: [260, 10, 10] }, 200, 200, 250, true).join() === "wider than the belt");
const prune = { id: 1, edit: { kind: "prune", sites: [{ xy: [1, 2], z: 3 }] } } as unknown as PlateObject["supportEdits"][number];
const edited = arranged.map((obj, i) => (i === 0 ? { ...obj, supportEdits: [prune], settings: { supportAngle: 50 } } : obj));
const sent = slicePlateFields(edited, (obj) => placeObject(obj, bed, bed).pose, { supports: true, supportStyle: "tree" }).objects;
check("each object carries its id and its own pose", sent.map((o) => o.id).join() === "part,obj-1" && sent[0]!.pose.translation[0] !== sent[1]!.pose.translation[0], JSON.stringify(sent.map((o) => o.id)));
check("a mesh named step is sent as its tessellated STL", slicePlateFields([{ ...left, fileName: "cover.step" }], (obj) => placeObject(obj, bed, bed).pose, { supports: false, supportStyle: "tree" }).objects[0]!.filename === "cover.stl");
check("settings and edits go only with the object that has them", JSON.stringify(sent[0]!.settings) === '{"supportAngle":50}' && sent[0]!.supportEdits?.length === 1 && !("settings" in sent[1]!) && !("supportEdits" in sent[1]!));
const gridded = slicePlateFields(edited, (obj) => placeObject(obj, bed, bed).pose, { supports: true, supportStyle: "grid" }).objects;
check("edits stay home without tree supports", !("supportEdits" in gridded[0]!));
check("no mesh bytes ride in the request yet", sent.every((o) => !("dataB64" in o)));
check("one object with no settings stays version 1", !plateFileIsVersion2([{ settings: {} }]) && !plateFileIsVersion2([{}]));
check("two objects are version 2", plateFileIsVersion2([{ settings: {} }, { settings: {} }]));
check("one object with settings is version 2", plateFileIsVersion2([{ settings: { supports: true } }]));
check("a renamed object stays version 2", plateFileIsVersion2([{ name: "Bracket", mesh: { name: "bracket.stl" } }]) && !plateFileIsVersion2([{ name: "bracket.stl", mesh: { name: "bracket.stl" } }]));

// By region is one plane across the plate, so its extent is every object, not the selected one.
const apart = [object(20, "a", false, { x: 26.9, y: 10, z: 0 }), object(20, "b", false, { x: 51.4, y: 30, z: 0 })];
const union = plateUnionBounds(apart, bed, bed)!;
check("the union spans every object", near(union.min[0], 26.9) && near(union.max[0], 71.4) && near(union.min[1], 10) && near(union.max[1], 50), JSON.stringify(union));
check("one object's union is its own bounds", JSON.stringify(plateUnionBounds([apart[0]!], bed, bed)) === JSON.stringify(placeObject(apart[0]!, bed, bed).bounds));
check("no objects have no union", plateUnionBounds([], bed, bed) === null);
check("a custom split between two objects survives a move", nextSplitAt("transform", 56.8, union, "x", true) === 56.8);
check("one object's bounds would pull that split to its own midpoint", nextSplitAt("transform", 56.8, placeObject(apart[0]!, bed, bed).bounds, "x", true) === 36.9);

check("a plain solid has no mark line", objectMarks(left) === "");
check("support angle is not a mark", objectMarks({ ...left, settings: { supportAngle: 40 } }) === "");
const marked = {
  ...left,
  supportPaint: [{ kind: "block" as const, p: [0, 0, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], r: 3 }],
  seamPaint: [{ p: [1, 0, 0] as [number, number, number], n: [0, 1, 0] as [number, number, number], r: 2 }],
  settings: { supports: false, infill: 0.2, walls: 4, speed: 80 },
};
check(
  "marks name paint, seam, supports, infill, walls, and speed",
  objectMarks(marked) === "paint · seam · supports off · infill 20% · walls 4 · speed 80",
  objectMarks(marked),
);
const reinforcedMark = {
  ...left,
  reinforcement: [{ kind: "paint" as const, density: 1, depthMm: 5, disks: [{ p: [0, 0, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], r: 3 }] }],
};
check("marks include reinforce when non-empty", objectMarks(reinforcedMark) === "reinforce", objectMarks(reinforcedMark));
check("one object with reinforcement is version 2", plateFileIsVersion2([{ reinforcement: reinforcedMark.reinforcement }]));
check("supports on is not a mark", objectMarks({ ...left, settings: { supports: true, walls: 4 } }) === "walls 4");
check("a copy keeps the marks", objectMarks(addedCopy({ objects: [marked], selectedId: marked.id })!.objects[1]!) === objectMarks(marked));
check("clearing the facts clears the line", objectMarks({ ...marked, supportPaint: [], seamPaint: [], settings: {} }) === "");
check("a whole-millimeter size drops its decimal", boundsSize({ min: [0, 0, 0], max: [20, 20.04, 20] }) === "20 × 20 × 20", boundsSize({ min: [0, 0, 0], max: [20, 20.04, 20] }));
check("a fractional size keeps one decimal", boundsSize({ min: [1, 2, 0], max: [31.5, 12, 7.25] }) === "30.5 × 10 × 7.3", boundsSize({ min: [1, 2, 0], max: [31.5, 12, 7.25] }));

const firstMesh = object(20, "part", true);
firstMesh.fileName = "cube.stl";
firstMesh.name = "cube.stl";
const secondMesh = object(10, "ledge", false, { x: 40, y: 0, z: 0 });
secondMesh.fileName = "ledge.stl";
secondMesh.name = "ledge.stl";
secondMesh.partScale = 0.5;
secondMesh.settings = { walls: 3 };
const picked = addedCopy({ objects: [firstMesh, secondMesh], selectedId: "ledge" });
const solid = new ArrayBuffer(4);
new Uint8Array(solid).set([1, 2, 3, 4]);
firstMesh.brep = solid;
const copiedSolid = addedCopy({ objects: [firstMesh], selectedId: firstMesh.id });
check(
  "duplicate copies the solid and does not share its bytes",
  copiedSolid?.objects[1]?.brep?.byteLength === 4 && copiedSolid.objects[1].brep !== solid && new Uint8Array(copiedSolid.objects[1].brep!)[0] === 1,
);
check(
  "duplicate copies the selected mesh, not the first",
  picked?.objects[2]?.fileName === "ledge.stl" && picked.objects[2].sourcePos === secondMesh.sourcePos && picked.objects[2].partScale === 0.5 && picked.objects[2].settings.walls === 3,
);
check("duplicate leaves the other object", picked?.objects[0]?.fileName === "cube.stl" && picked.objects[0].sourcePos === firstMesh.sourcePos);
check("duplicate selects the copy", picked?.selectedId === picked?.objects[2]?.id);
check("nothing selected copies nothing", addedCopy({ objects: [firstMesh, secondMesh], selectedId: null }) === null);
const painted = {
  ...secondMesh,
  supportPaint: [{ kind: "block" as const, p: [0, 0, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], r: 1 }],
};
const copiedPaint = addedCopy({ objects: [painted], selectedId: painted.id })!;
copiedPaint.objects[1]!.supportPaint[0]!.r = 9;
check("a copy's paint is its own", painted.supportPaint[0]!.r === 1);

const incoming = (name: string, source: Float32Array, stepTolerance = 0.1): IncomingMesh => ({
  name,
  fileName: name,
  bytes: new ArrayBuffer(4),
  sourcePos: source,
  stepTolerance,
});
const atOrigin = object(20, "a", false, { x: 0, y: 0, z: 0 });
atOrigin.name = "cube.stl";
const parked = addedMesh({ objects: [atOrigin], selectedId: "a" }, incoming("cube.stl", cube(20), 0.05), bed, bed);
const parkedBounds = placeObject(parked!.objects[1]!, bed, bed).bounds;
check("a new part sits one gap to the right of a part at the origin, off the bed's front edge", near(parkedBounds.min[0], 22) && near(parkedBounds.min[1], ARRANGE_EDGE_MM) && near(parkedBounds.min[2], 0));
check("the part already on the bed stays put", parked!.objects[0] === atOrigin);
check("the new part is selected", parked!.selectedId === parked!.objects[1]!.id && parked!.selectedId !== "a");
check("a repeated file name is numbered, a new one is not, and the file name stays the file's", parked!.objects[1]!.name === "cube.stl 2" && addedMesh({ objects: [atOrigin], selectedId: "a" }, incoming("pin.stl", cube(20), 0.05), bed, bed)!.objects[1]!.name === "pin.stl" && parked!.objects[1]!.fileName === "cube.stl");
check("a new part is unscaled, unturned, and has no overrides", parked!.objects[1]!.partScale === 1 && parked!.objects[1]!.orient.every((value, index) => value === ID_MATRIX[index]) && Object.keys(parked!.objects[1]!.settings).length === 0);
check("the new part keeps the tolerance it was read with", parked!.objects[1]!.stepTolerance === 0.05);
check("the new part's mesh is not the one already there", parked!.objects[1]!.sourcePos !== atOrigin.sourcePos);
const revivedNew = revivePlate(snapPlate(parked!));
check("undo keeps the new part's own mesh", revivedNew?.objects[1]?.fileName === "cube.stl" && revivedNew.objects[1].sourcePos === parked!.objects[1]!.sourcePos);

// --- SketchUp milestone 2: a file's parts land at once, side by side, named as the file names them.
{
  const parts = addedParts({ objects: [atOrigin], selectedId: "a" }, [
    { ...incoming("Chair", cube(20)), dontPrint: false },
    { ...incoming("cube.stl", cube(20)), dontPrint: false },
    { ...incoming("Rug", cube(20)), dontPrint: true },
  ], bed, bed)!;
  check("every part is added after the ones already there", parts.objects.length === 4 && parts.objects[0] === atOrigin);
  check("a part keeps its own name; one the plate has is numbered", parts.objects.slice(1).map((obj) => obj.name).join("|") === "Chair|cube.stl 2|Rug");
  check("the first part is selected", parts.selectedId === parts.objects[1]!.id);
  check("a part that encloses nothing starts as Don't print, the others print", parts.objects[3]!.dontPrint === true && parts.objects[1]!.dontPrint === undefined && parts.objects[2]!.dontPrint === undefined);
  const boxes = parts.objects.map((obj) => placeObject(obj, bed, bed).bounds);
  check("no two parts overlap", boxes.every((a, i) => boxes.every((b, j) => i === j || !boxesOverlapXY(a, b))));
  const open = addedParts(emptyPlate(), [incoming("Chair", cube(20)), incoming("Table", cube(20))], bed, bed, "part")!;
  check("Open's first part takes the primary id, the next a fresh one", open.objects[0]!.id === "part" && open.objects[1]!.id !== "part" && open.selectedId === "part");
  check("no parts, no plate", addedParts(emptyPlate(), [], bed, bed) === null);
}

const corner = addedMesh({ objects: [firstMesh], selectedId: "part" }, incoming("off.stl", cube(20)), bed, bed);
const cornerBounds = placeObject(corner!.objects[1]!, bed, bed).bounds;
check("a centered part leaves the corner free", near(cornerBounds.min[0], ARRANGE_EDGE_MM) && near(cornerBounds.min[1], ARRANGE_EDGE_MM));
check("the centered part is not moved", corner!.objects[0]!.centered && corner!.objects[0]!.offset.x === 0);
check("the new part clears the one already there", !boxesOverlapXY(placeObject(corner!.objects[0]!, bed, bed).bounds, cornerBounds));

const lifted = cube(10);
for (let i = 2; i < lifted.length; i += 3) lifted[i] += 5;
for (let i = 0; i < lifted.length; i += 3) lifted[i] -= 50;
const laid = addedMesh({ objects: [firstMesh], selectedId: "part" }, incoming("lifted.stl", lifted), bed, bed);
const laidBounds = placeObject(laid!.objects[1]!, bed, bed).bounds;
check("a mesh that loads off the bed is laid on it", near(laidBounds.min[0], ARRANGE_EDGE_MM) && near(laidBounds.min[2], 0), JSON.stringify(laidBounds));

const crowded = addedMesh({ objects: [atOrigin], selectedId: "a" }, incoming("wide.stl", cube(20)), 30, 30);
const crowdedBounds = placeObject(crowded!.objects[1]!, 30, 30).bounds;
check("a crowded bed still gets the part, past the edge", near(crowdedBounds.min[0], 22) && near(crowdedBounds.min[1], ARRANGE_EDGE_MM));
const row2 = object(20, "b", false, { x: 22, y: 0, z: 0 });
const wrapped = addedMesh({ objects: [atOrigin, row2], selectedId: "a" }, incoming("third.stl", cube(20)), 50, 50);
const wrappedBounds = placeObject(wrapped!.objects[2]!, 50, 50).bounds;
check("the next part wraps to a new row when the first row is full; a bed too small for the margin still keeps it on the bed", near(wrappedBounds.min[0], ARRANGE_EDGE_MM) && near(wrappedBounds.min[1], 22));
check("an empty plate cannot gain a part this way", addedMesh({ objects: [], selectedId: null }, incoming("nope.stl", cube(10)), bed, bed) === null);

// Model's New solid: its own id, tree, and model-space pose from the start.
const lone = addedSolid({ objects: [], selectedId: null }, incoming("Box 1.stl", cube(20)), "obj-9", "obj-9#k.1", { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, bed, bed);
check("a new solid on an empty plate is centred and selected", lone.objects.length === 1 && lone.objects[0]!.centered && lone.selectedId === "obj-9");
check("it carries its tree's key, and no pose for the origin", lone.objects[0]!.modelTree === "obj-9#k.1" && lone.objects[0]!.modelPose === undefined);
const created = addedSolid({ objects: [atOrigin], selectedId: "a" }, incoming("Cone 1.stl", cube(20)), "obj-10", "obj-10#k.2", { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [30, 0, 0] }, bed, bed);
const besideBounds = placeObject(created.objects[1]!, bed, bed).bounds;
check("beside another, it takes the first clear slot on the plate", near(besideBounds.min[0], 22) && !created.objects[1]!.centered);
check("and keeps its pose in model space", created.objects[1]!.modelPose?.t[0] === 30 && created.selectedId === "obj-10" && created.objects[1]!.name === "Cone 1.stl");
check("undo can bring it back", revivePlate(snapPlate(created))?.objects[1]?.modelTree === "obj-10#k.2");

// A 220 mm plate on a 250 mm belt, cut on the top face. Parking the 0.1 mm
// sliver created the plate is the ~440 mm span the belt width check reported.
const skadis = object(220, "part", true);
skadis.name = "Skadis_Raster";
skadis.fileName = "Skadis_Raster.stl";
skadis.sourcePos = new Float32Array([0, 0, 0, 220, 0, 0, 0, 220, 5]);
const sliver = incoming("Skadis_Raster split", new Float32Array([0.55, 0.55, 0, 219.45, 0.55, 0, 0.55, 219.45, 0.1]));
const belt = 250;
const skadisPlate = { objects: [skadis], selectedId: "part" };
const parkedSliver = addedMesh(skadisPlate, sliver, belt, belt)!;
const parkedWidth = plateUnionBounds(parkedSliver.objects, belt, belt)!;
check(
  "parking the sliver beside the plate spans about 440 mm",
  parkedWidth.max[0] - parkedWidth.min[0] > 400,
  String(parkedWidth.max[0] - parkedWidth.min[0]),
);
const splitPlate = addedSplit(skadisPlate, sliver)!;
const splitWidth = plateUnionBounds(splitPlate.objects, belt, belt)!;
check(
  "a split half stays on the plate instead of doubling the span",
  splitWidth.max[0] - splitWidth.min[0] < 250 && splitWidth.max[0] - splitWidth.min[0] > 200,
  String(splitWidth.max[0] - splitWidth.min[0]),
);
check("the split keeps its name when that name is free", splitPlate.objects[1]?.name === "Skadis_Raster split");
check("the kept piece stays selected", splitPlate.selectedId === "part");
check("the half uses the parent's centering", splitPlate.objects[1]?.centered === true);
check("nothing selected cannot gain a split half", addedSplit({ objects: [skadis], selectedId: null }, sliver) === null);

const joined = platePlacedPositions([atOrigin, object(10, "shift", false, { x: 40, y: 0, z: 0 })], bed, bed);
const model = new TextDecoder().decode(encode3mf(joined));
check("a plate 3mf has every part's triangles", (model.match(/<triangle /g) ?? []).length === joined.length / 9 && joined.length / 9 === 4);
check("a plate 3mf deduplicates shared vertices", (model.match(/<vertex /g) ?? []).length < (joined.length / 3));
check("a plate 3mf keeps the second part's place", model.includes('x="40"'));
const separate = plateObjectPositions([atOrigin, object(10, "shift", false, { x: 40, y: 0, z: 0 })], bed, bed);
const multiModel = new TextDecoder().decode(encode3mf(separate));
check("a multi-object 3mf stores one object and build item per part", (multiModel.match(/<object /g) ?? []).length === 2 && (multiModel.match(/<item /g) ?? []).length === 2);

check("an object may store painted-only supports", JSON.stringify(readPlateSettings({ supports: true, supportSource: "paint" })) === JSON.stringify({ supports: true, supportSource: "paint" }));
check("an object's support source must be auto or paint", readPlateSettings({ supportSource: "everywhere" }) === "This project file is incomplete.");

// Model space: a pose of its own, apart from the plate.
const turnedPose = { m: rotZ(90), t: [100, 0, 5] as [number, number, number] };
const posedParent = { ...object(20, "part", false, { x: 30, y: 40, z: 0 }), modelPose: turnedPose };
const posedSplit = addedSplit({ objects: [posedParent], selectedId: "part" }, incoming("part split", cube(10)))!;
check("a split piece inherits its parent's model pose", posedSplit.objects[1]?.modelPose === turnedPose);
check("a split piece of a part with no pose has none", addedSplit({ objects: [object(20, "part", false)], selectedId: "part" }, incoming("p", cube(10)))!.objects[1]?.modelPose === undefined);
const plainCopy = addedCopy({ objects: [object(20, "part", false)], selectedId: "part" })!.objects[1]!;
check("a copy sits its own width plus 10 mm along model X", JSON.stringify(plainCopy.modelPose) === JSON.stringify({ m: [...ID_MATRIX], t: [30, 0, 0] }));
const turnedCopy = addedCopy({ objects: [posedParent], selectedId: "part" })!.objects[1]!;
check("a copy of a turned part keeps the turn and steps along model X", JSON.stringify(turnedCopy.modelPose?.m) === JSON.stringify(turnedPose.m) && near(turnedCopy.modelPose!.t[0], 130, 1e-6) && turnedCopy.modelPose!.t[1] === 0);
check("a copy keeps its plate pose", JSON.stringify([turnedCopy.offset, turnedCopy.orient]) === JSON.stringify([posedParent.offset, posedParent.orient]));
const unmoved = object(20, "part", false);
const movedPlate = withModelPose({ objects: [unmoved], selectedId: "part" }, "part", { m: [...ID_MATRIX], t: [10, 0, 0] });
const movedObj = movedPlate.objects[0]!;
check("a model-space move leaves the plate pose and the mesh alone", movedObj.offset === unmoved.offset && movedObj.orient === unmoved.orient && movedObj.bytes === unmoved.bytes && movedObj.sourcePos === unmoved.sourcePos);
check("identity drops the key", !("modelPose" in withModelPose(movedPlate, "part", { m: [...ID_MATRIX], t: [0, 0, 0] }).objects[0]!));
const posedSnap = snapPlate({ objects: [posedParent], selectedId: "part" });
check("a Prepare step keeps the model pose", revivePlate(posedSnap)?.objects[0]?.modelPose === turnedPose);
check("one object with a model pose is a version 2 file", plateFileIsVersion2([{ modelPose: turnedPose }]) && !plateFileIsVersion2([{}]));
const bedFrame = { source: "bed" as const, origin: [10, 5, 0] as [number, number, number], turn: [0, 0, 0] as [number, number, number] };
const framed = withWorkplane({ objects: [object(20, "part", false)], selectedId: "part" }, "part", bedFrame);
check("a bed frame is kept, and the global frame is not stored", framed.objects[0]!.workplane?.source === "bed" && !("workplane" in withWorkplane(framed, "part", { source: "global", origin: [0, 0, 0], turn: [0, 0, 0] }).objects[0]!));
check("a Prepare step keeps the workplane", revivePlate(snapPlate(framed))?.objects[0]?.workplane?.origin[0] === 10);
check("one object with a workplane is a version 2 file", plateFileIsVersion2([{ workplane: bedFrame }]) && !plateFileIsVersion2([{}]));
const framedCopy = addedCopy(framed)!.objects[1]!;
// The frame is kept in the part's own frame: the copy keeps it as stored, and in model space it moves over with the copy.
check("a copy keeps the frame as stored", JSON.stringify(framedCopy.workplane) === JSON.stringify(bedFrame) && framedCopy.workplane !== framed.objects[0]!.workplane);
check("and in model space the frame moves over with the copy", workplaneIn(framedCopy.workplane, framedCopy.modelPose!).origin[0] === 10 + framedCopy.modelPose!.t[0] && framedCopy.modelPose!.t[0] > 0);
const framedSplit = addedSplit(framed, incoming("part split", cube(10)))!;
check("a split piece keeps the parent's frame", JSON.stringify(framedSplit.objects[1]?.workplane) === JSON.stringify(bedFrame));
const record = { name: "p.step", bytesBase64: "", byteLength: 0, hash: "" };
const fileRow = (bytes: ArrayBuffer, extra: object) => ({
  id: "part", name: "p", mesh: { ...record, name: "p.stl" }, supportEdits: [], bytes, sourcePos: cube(10),
  placement: { orient: [...ID_MATRIX] as typeof ID_MATRIX, scale: 1, centered: false, offset: { x: 0, y: 0, z: 0 }, stepTolerance: 0.1 }, ...extra,
});
const oldSolid = new ArrayBuffer(4);
setMeshSeat(oldSolid, 0);
assemblePlate([fileRow(oldSolid, { brep: record })]);
check("a solid's mesh from a file saved before seats has an unknown seat, for Model to learn", meshSeat(oldSolid) === undefined);
const newSolid = new ArrayBuffer(4);
setMeshSeat(newSolid, 0);
assemblePlate([fileRow(newSolid, { brep: record, meshSeatMm: 712.5 })]);
check("a saved seat is the seat", meshSeat(newSolid) === 712.5);
const oldStep = new ArrayBuffer(4);
setMeshSeat(oldStep, 712.5);
assemblePlate([{ ...fileRow(oldStep, { brep: record }), mesh: { ...record, name: "p.step" } }]);
check("a STEP mesh keeps the seat the slicer's reader gave it, even from an old file", meshSeat(oldStep) === 712.5);
const plainStl = new ArrayBuffer(4);
setMeshSeat(plainStl, -3);
assemblePlate([fileRow(plainStl, {})]);
check("a plain mesh keeps the seat it was read with", meshSeat(plainStl) === -3);
const raisedObj = object(20, "part", false);
setMeshSeat(raisedObj.bytes, 712);
check("an object's mesh goes up by its seat before its pose", JSON.stringify(meshToModel(raisedObj).t) === JSON.stringify([0, 0, 712]));

// Assemblies M1: the assembled pose and the typed-number frame are model-space data. Re-centring, Lay out and Arrange
// write only the bed fields, and a snapshot, a copy and a split's piece carry both.
{
  const pose: Affine = { m: [0, -1, 0, 1, 0, 0, 0, 0, 1], t: [200, -30, 12] };
  const hook: PlateObject = { ...object(20, "hook", true), modelPose: pose, frame: "part" };
  const body: PlateObject = { ...object(60, "body", true), modelPose: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [5, 0, 0] } };
  const before = JSON.stringify([hook.modelPose, hook.frame]);
  const laid = arrangedObjects([hook, body], bed, bed);
  check("Lay out moves the bed fields", laid.every((obj) => obj.centered === false));
  check("Lay out leaves modelPose and frame alone", JSON.stringify([laid[0]!.modelPose, laid[0]!.frame]) === before && JSON.stringify(laid[1]!.modelPose) === JSON.stringify(body.modelPose));
  const kept = arrangedObjects([hook, body], bed, bed, undefined, new Set(["body"]));
  check("Arrange around a kept part leaves modelPose and frame alone", JSON.stringify([kept[0]!.modelPose, kept[0]!.frame]) === before);
  const centred = placeObject(hook, bed, bed).bounds;
  check("a centred read puts the part mid-bed", near((centred.min[0] + centred.max[0]) / 2, bed / 2));
  check("and does not change the object", JSON.stringify([hook.modelPose, hook.frame]) === before);
  const revivedBoth = revivePlate(snapPlate({ objects: laid, selectedId: "hook" }));
  check("a snapshot and its revival keep both", JSON.stringify([revivedBoth?.objects[0]?.modelPose, revivedBoth?.objects[0]?.frame]) === before);
  const twin = addedCopy({ objects: [hook], selectedId: "hook" });
  check("a copy keeps the frame", twin?.objects.find((obj) => obj.id !== "hook")?.frame === "part");
  const plainSnap = revivePlate(snapPlate({ objects: [body], selectedId: "body" }));
  check("an object in the model frame carries no key", plainSnap != null && !("frame" in plainSnap.objects[0]!));
  // --- M11. The Place tool's switch writes the field as model_place {frame} does: "part" kept, "model" dropped.
  const switched = withFrame({ objects: [hook, body], selectedId: "hook" }, "hook", "model");
  check("Model frame drops the key", !("frame" in switched.objects[0]!) && JSON.stringify(switched.objects[0]!.modelPose) === JSON.stringify(pose));
  check("and leaves the other object and the bed alone", switched.objects[1] === body && switched.objects[0]!.offset === hook.offset);
  const back = withFrame(switched, "hook", "part");
  check("Part frame writes it again", back.objects[0]!.frame === "part" && JSON.stringify(back.objects[0]!.modelPose) === JSON.stringify(pose));
  check("the switch makes a new object, so an Undo snapshot keeps the old one", hook.frame === "part" && switched.objects[0] !== hook);
}

// --- A lay out keeps the bed's sides free: a part flush with the side leaves its supports no bed (on a belt they
// were planned at X below 0).
{
  const ten = Array.from({ length: 10 }, (_, i) => object(20, `m${i}`, false, { x: i * 3, y: 0, z: 0 }));
  const rows = arrangedObjects(ten, 100, 100).map((obj) => placeObject(obj, 100, 100).bounds);
  check("every arranged part stays the margin off both sides and off the front", rows.every((box) => box.min[0] >= ARRANGE_EDGE_MM - 0.01 && box.max[0] <= 100 - ARRANGE_EDGE_MM + 0.01 && box.min[1] >= ARRANGE_EDGE_MM - 0.01), JSON.stringify(rows.map((box) => [box.min[0], box.max[0], box.min[1]])));
  check("a row ends before the far margin and the next starts at the near one", near(rows[2]!.min[0], ARRANGE_EDGE_MM + 44) && near(rows[3]!.min[0], ARRANGE_EDGE_MM) && near(rows[3]!.min[1], ARRANGE_EDGE_MM + 22), JSON.stringify(rows[3]));
  const flush = arrangedObjects(ten, 100, 100, undefined, undefined, 0).map((obj) => placeObject(obj, 100, 100).bounds);
  check("with no margin asked the rows start at the corner, as they did", near(flush[0]!.min[0], 0) && near(flush[0]!.min[1], 0));
  const around = arrangedObjects([object(20, "kept", false, { x: 0, y: 0, z: 0 }), ...ten.slice(0, 6)], 100, 100, undefined, new Set(["kept"])).slice(1).map((obj) => placeObject(obj, 100, 100).bounds);
  check("parts laid out around a kept one keep the margin too, though the kept one stands at the side", around.every((box) => box.min[0] >= ARRANGE_EDGE_MM - 0.01 && box.max[0] <= 100 - ARRANGE_EDGE_MM + 0.01 && box.min[1] >= ARRANGE_EDGE_MM - 0.01), JSON.stringify(around.map((box) => [box.min[0], box.max[0], box.min[1]])));
}

// --- For print, a part that is clearly flat lies on its wide face; any other keeps the orientation it has.
{
  const slab = (x: number, y: number, z: number): Float32Array => {
    const v = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
    const faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
    return Float32Array.from(faces.flatMap((f) => f.flatMap((i) => v[i]!)));
  };
  const part = (source: Float32Array, orient = [...ID_MATRIX]): PlateObject => ({ ...object(10, "flat", false), sourcePos: source, orient: orient as PlateObject["orient"] });
  const height = (obj: PlateObject) => { const b = placeObject(obj, 200, 200).bounds; return b.max[2] - b.min[2]; };
  const gear = part(slab(40, 40, 4), rotX(90));
  const lying = laidFlat(gear, 200, 200);
  check("a plate standing on its edge is laid on its wide face", near(height(gear), 40) && near(height(lying), 4), `${height(gear)} -> ${height(lying)}`);
  check("only its orientation turns", lying.sourcePos === gear.sourcePos && lying.offset === gear.offset && lying.partScale === gear.partScale);
  check("a plate already lying is the same object", laidFlat(lying, 200, 200) === lying);
  const tilted = part(slab(40, 40, 4), rotX(55));
  check("a plate leaning in the assembly is laid flat too", near(height(laidFlat(tilted, 200, 200)), 4), String(height(laidFlat(tilted, 200, 200))));
  const block = part(slab(20, 30, 18), rotX(90));
  check("a block keeps the orientation it has", laidFlat(block, 200, 200) === block);
  const rod = part(slab(60, 6, 6), rotY(90));
  check("a rod standing up is not a flat part and is left as it is", laidFlat(rod, 200, 200) === rod);
  const thick = part(slab(40, 40, 24), rotX(90));
  check("a part more than half as thick as it is wide is not flat and is left standing", laidFlat(thick, 200, 200) === thick);
}
done("plate: overlap, arrange, undo snap, and slice adapter ok");
