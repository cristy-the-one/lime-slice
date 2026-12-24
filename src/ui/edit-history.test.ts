import {
  beginGesture,
  canRedo,
  canUndo,
  cloneSnap,
  commitGesture,
  emptyHistory,
  foldSince,
  historyRefs,
  namePlateChange,
  pushStep,
  putBrepFor,
  redoSnap,
  sameSnap,
  undoSnap,
  type EditSnap,
} from "./edit-history.ts";
import type { PlateSnapObject } from "../plate.ts";

let failed = 0;

function check(name: string, cond: boolean, detail = ""): void {
  if (cond) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

function snap(scale: number, layer = 0.2, level: "simple" | "advanced" | "expert" = "expert"): EditSnap {
  return {
    placement: {
      orient: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      partScale: scale,
      centered: true,
      offset: { x: 0, y: 0, z: 0 },
      stepTolerance: 0.1,
    },
    settings: { layerHeight: layer, blendKind: "single" },
    splitCustom: false,
    profile: {
      nozzleDiameter: 0.4,
      bedX: 220,
      bedY: 220,
      bedZ: 250,
      maxVolumetricMm3S: 12,
      maxAccel: 10000,
      filamentDensityGCm3: 1.24,
      filamentCostPerKg: 20,
    },
    level,
  };
}

function plateRow(id: string): PlateSnapObject {
  return {
    id,
    name: id,
    fileName: `${id}.stl`,
    orient: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    partScale: 1,
    centered: true,
    offset: { x: 0, y: 0, z: 0 },
    stepTolerance: 0.1,
    supportEdits: [],
    supportPaint: [],
    seamPaint: [],
    settings: {},
  };
}

const before = snap(1, 0.2, "expert");
const after = snap(1.5, 0.28, "simple");
let history = beginGesture(emptyHistory(), before);
history = beginGesture(history, after);
check("a gesture keeps the first snapshot", sameSnap(history.pending!, before));
history = commitGesture(history, after);
check("one gesture is one undo step", history.undo.length === 1 && history.redo.length === 0 && history.pending == null);
check("undo is available", canUndo(history, after));
check("redo is empty", !canRedo(history, after));

const undone = undoSnap(history, after);
check("undo restores the scale", undone?.restore.placement.partScale === 1);
check("undo keeps the layer height", undone?.restore.settings.layerHeight === 0.2);
check("undo restores the settings level", undone?.restore.level === "expert");
history = undone!.history;
check("redo is available after undo", canRedo(history, undone!.restore) && history.redo.length === 1);

const redone = redoSnap(history, undone!.restore);
check("redo restores the edited scale", redone?.restore.placement.partScale === 1.5);
history = redone!.history;
check("redo spends the future", history.redo.length === 0 && history.undo.length === 1);

const open = beginGesture(history, redone!.restore);
const moved = snap(2, 0.28);
check("an open gesture can undo", canUndo(open, moved));
check("an open gesture hides redo", !canRedo(open, moved));
const cancelled = undoSnap(open, moved);
check("undo closes the open gesture", cancelled?.restore.placement.partScale === 1.5 && cancelled.history.pending == null);

const identical = commitGesture(beginGesture(emptyHistory(), before), before);
check("an unchanged gesture does not stack", identical.undo.length === 0 && identical.pending == null);

let visit = commitGesture(beginGesture(emptyHistory(), snap(1)), snap(2));
const earlier = new WeakSet(visit.undo);
for (const scale of [3, 4, 5]) visit = commitGesture(beginGesture(visit, snap(scale - 1)), snap(scale));
const visited = undoSnap(visit, snap(5))!.history;
const folded = foldSince(visited, earlier);
check(
  "a Model visit folds to its first step",
  folded.undo.length === 2 && folded.undo[0]!.placement.partScale === 1 && folded.undo[1]!.placement.partScale === 2,
  JSON.stringify(folded.undo.map((step) => step.placement.partScale)),
);
check("a folded visit has no redo", folded.redo.length === 0);
const untouched = foldSince(visit, new WeakSet([...visit.undo]));
check("a visit with no new step keeps every step", untouched.undo.length === visit.undo.length);

const pinned = (token: string): EditSnap => ({
  ...snap(1),
  plate: { selectedId: "a", objects: [{ ...plateRow("a"), brep: new ArrayBuffer(1) }, plateRow("b")] },
  meshPins: [{ id: "a", token }, { id: "b", token: "other" }],
});
const stale = { undo: [pinned("m7"), pinned("m8")], redo: [pinned("m7")], pending: null };
const kept = stale.undo[0]!;
const step = new ArrayBuffer(9);
putBrepFor(stale, "m7", step);
check("the STEP lands on every step with that mesh", stale.undo[0]!.plate!.objects[0]!.brep === step && stale.redo[0]!.plate!.objects[0]!.brep === step);
check("a step with another mesh keeps its STEP", stale.undo[1]!.plate!.objects[0]!.brep?.byteLength === 1);
check("another object keeps none", stale.undo[0]!.plate!.objects[1]!.brep === undefined);
check("a patched step is still the same step", stale.undo[0] === kept);
putBrepFor(stale, "m7", undefined);
check("an unwritable solid loses its STEP", !("brep" in stale.undo[0]!.plate!.objects[0]!));

const keyed: EditSnap = { ...pinned("m3"), plate: { selectedId: "a", objects: [{ ...plateRow("a"), modelTree: "a#1" }, plateRow("b")] } };
const refs = historyRefs({ undo: [pinned("m1")], redo: [pinned("m2")], pending: keyed });
const expected = [
  { id: "a", token: "m1" },
  { id: "b", token: "other" },
  { id: "a", token: "m2" },
  { id: "b", token: "other" },
  { id: "a", key: "a#1", token: "m3" },
  { id: "b", token: "other" },
];
check("each object of every step, the open gesture too, by id, tree key, and mesh", JSON.stringify(refs) === JSON.stringify(expected), JSON.stringify(refs));

const solid = pinned("m9");
const cloned = cloneSnap(solid);
check("a copied step shares the STEP buffer", cloned.plate!.objects[0]!.brep === solid.plate!.objects[0]!.brep);
check("an object without a STEP stays without one", !("brep" in cloned.plate!.objects[1]!));
check("the rest is a copy", cloned.plate!.objects[0] !== solid.plate!.objects[0] && cloned.meshPins !== solid.meshPins && sameSnap(cloned, solid));

// A Tandem swap: a named step lands like a gesture (redo goes) and Undo restores the state before the swap.
{
  const before = snap(1);
  const swapped = pushStep({ undo: [snap(0.5)], redo: [snap(3)], pending: null }, before, "Assistant: Fuse Ornament gear on Glasses frame");
  check("a named step lands on top and clears redo", swapped.undo.length === 2 && swapped.redo.length === 0 && swapped.undo.at(-1)?.label === "Assistant: Fuse Ornament gear on Glasses frame");
  check("the named step is a copy, not the caller's snap", swapped.undo.at(-1) !== before && before.label === undefined);
  const undone = undoSnap(swapped, snap(2));
  check("undo of the named step restores the state before the swap", undone?.restore.placement.partScale === 1 && undone.restore.label === "Assistant: Fuse Ornament gear on Glasses frame");
}

function plated(row: PlateSnapObject, placement = snap(1).placement): EditSnap {
  return { ...snap(1), placement, plate: { selectedId: row.id, objects: [row] } };
}

{
  const still = plated(plateRow("a"));
  const moved = plated({ ...plateRow("a"), modelPose: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [15, 0, 0] } });
  const shifted = plated(
    { ...plateRow("a"), centered: false, offset: { x: 12, y: 0, z: 0 } },
    { ...snap(1).placement, centered: false, offset: { x: 12, y: 0, z: 0 } },
  );
  const turned = plated(
    { ...plateRow("a"), orient: [0, -1, 0, 1, 0, 0, 0, 0, 1] },
    { ...snap(1).placement, orient: [0, -1, 0, 1, 0, 0, 0, 0, 1] },
  );
  const scaled = plated({ ...plateRow("a"), partScale: 1.5 }, { ...snap(1).placement, partScale: 1.5 });
  const both = plated(
    { ...plateRow("a"), modelPose: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [4, 0, 0] }, offset: { x: 4, y: 0, z: 0 } },
    { ...snap(1).placement, offset: { x: 4, y: 0, z: 0 } },
  );
  check("a design-space move is Move", namePlateChange(still, moved) === "Move");
  check("a print-layout move is Move", namePlateChange(still, shifted) === "Move");
  check("a turn is Turn", namePlateChange(still, turned) === "Turn");
  check("a scale is Scale", namePlateChange(still, scaled) === "Scale");
  check("a new name is Rename", namePlateChange(still, plated({ ...plateRow("a"), name: "Hook" })) === "Rename");
  const left = plated({ ...plateRow("a"), dontPrint: true });
  check("the switch is named by what it did", namePlateChange(still, left) === "Don't print" && namePlateChange(left, still) === "Print");
  check("what it is made of is Material", namePlateChange(still, plated({ ...plateRow("a"), material: "steel" })) === "Material");
  check("a new name and a turn together are not named", namePlateChange(still, plated({ ...plateRow("a"), name: "Hook", orient: [0, -1, 0, 1, 0, 0, 0, 0, 1] }, { ...snap(1).placement, orient: [0, -1, 0, 1, 0, 0, 0, 0, 1] })) === null);
  check("a move in both spaces is not named", namePlateChange(still, both) === null);
  check("an unchanged plate is not named", namePlateChange(still, still) === null);
  const linked = { ...still, assemblies: [{ id: "asm" }] };
  const ungrouped = { ...linked, assemblies: [] };
  check("making an assembly is Link", namePlateChange(still, linked) === "Link");
  check("dropping an assembly is Ungroup", namePlateChange(linked, ungrouped) === "Ungroup");
  check("a joint edit is not named", namePlateChange(linked, { ...linked, assemblies: [{ id: "asm", joint: "hinge" }] }) === null);
  check("a settings change is not named", namePlateChange(still, { ...still, settings: { layerHeight: 0.3 } }) === null);
}

if (failed) {
  console.error(`${failed} failed`);
  throw new Error(`${failed} failed`);
}
console.log("edit-history: gesture, undo, and redo ok");
