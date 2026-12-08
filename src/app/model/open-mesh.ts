/**
 * Open in Model (docs/plan-skp-import.md, milestone 5). A mesh part, an STL or a SketchUp part or any other, has no solid
 * for Model to edit. This sews its flat faces as drawn (the engine's `sewMesh`): a closed part becomes a solid of those
 * faces, an open one a sheet whose free edges stay open. Nothing is filled. The answer is kept as the part's solid
 * (`brep`, as a STEP part keeps its own), and Model opens it as the root of the part's history.
 *
 * The plate mesh does not change, so Prepare has no step for it: Model's Undo takes it back, while the history is still
 * at that root, and Redo puts it back.
 */
import { base64ToBytes, bytesToBase64 } from "../../base64";
import { OPEN_MESH_LABEL, openMeshSizeReason, sewnNote, sewPositions, type SewnMesh } from "../../model-open-mesh";
import { meshSeat, meshTokenOf, type PlateObject } from "../../plate";
import { bindOpenMeshReason } from "../command-reasons";
import { state } from "../state";
import { treeOf } from "./edges";
import { post } from "./engine";
import { putStep } from "./export";
import { showModel } from "./lifecycle";
import { readout } from "./pick";
import { forgetTree } from "./save";
import { MODEL_BUILDING } from "./actions";
import { S, surfacesOnly } from "./shared";
import { rootSource, treeFor, undoNode } from "./tree";
import { syncUndo } from "./undo";

/** The part being sewn, while the engine works. */
let sewing: { id: string; name: string } | null = null;

/** The last part opened this way, for Model's Undo and Redo: its mesh and the solid sewn from it. */
let back: { id: string; token: string; brep: ArrayBuffer; undone: boolean } | null = null;

/** A sentence to say once the part opens, after the solid's own. */
let opened: { id: string; note: string } | null = null;

const selected = (): PlateObject | undefined => state.plate.objects.find((obj) => obj.id === state.plate.selectedId);

/** Whether Model shows `obj` as a mesh: no tree holds its mesh and nothing it carries opens as a solid. */
export function isMeshPart(obj: PlateObject): boolean {
  if (treeFor(obj.id, obj.modelTree, meshTokenOf(obj.bytes)) != null) return false;
  return rootSource({ fileName: obj.fileName, bytes: obj.bytes, sourcePos: obj.sourcePos, ...(obj.brep ? { brep: obj.brep } : {}) }) == null;
}

/** Why Open in Model cannot run on the selected part now, or null when it can (R5: the button and the palette say it). */
export function openMeshReason(): string | null {
  if (sewing) return `${OPEN_MESH_LABEL} is sewing ${sewing.name}.`;
  const obj = selected();
  if (!obj) return "Select a mesh part to open in Model.";
  if (!isMeshPart(obj)) return `${obj.name} already opens in Model.`;
  if (obj.sourcePos.length < 9) return `${obj.name} has no triangles.`;
  const big = openMeshSizeReason(obj.name, obj.sourcePos.length / 9);
  if (big) return big;
  if (state.stage === "model" && (S.busy || S.jumping || S.editing)) return MODEL_BUILDING;
  return null;
}

bindOpenMeshReason(openMeshReason);

/** The sentence to add once part `id` opens, taken once. */
export function takeOpenedNote(id: string): string | null {
  if (opened?.id !== id) return null;
  const note = opened.note;
  opened = null;
  return note;
}

/** The mesh card's Open in Model button: enabled when the selected part can be sewn, else disabled with the reason. */
export function syncOpenMeshButton() {
  const button = document.querySelector<HTMLButtonElement>("#modelEmptyOpenMesh");
  if (!button) return;
  const reason = openMeshReason();
  button.disabled = reason != null;
  button.dataset.tip = reason ?? "Sew this mesh's flat faces as drawn: a solid where it closes, a sheet where it is open. Nothing is filled.";
}

/** Sew the selected mesh part and open it in Model. The command `model-open-mesh` and the mesh card's button run this. */
export async function openMeshInModel(): Promise<void> {
  const reason = openMeshReason();
  if (reason) {
    readout(reason);
    return;
  }
  const obj = selected()!;
  const { id, name } = obj;
  const token = meshTokenOf(obj.bytes);
  const era = S.plateEra;
  const triangles = obj.sourcePos.length / 9;
  const positions = sewPositions(obj.sourcePos, meshSeat(obj.bytes) ?? 0);
  sewing = { id, name };
  S.busy = true;
  syncUndo();
  syncOpenMeshButton();
  readout(`Sewing the ${triangles.toLocaleString("en-US")} triangles of ${name}…`);
  let body: Record<string, unknown>;
  try {
    body = await post({ call: "sewMesh", positionsB64: bytesToBase64(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength)) });
  } finally {
    sewing = null;
    S.busy = false;
    syncUndo();
    syncOpenMeshButton();
  }
  const still = state.plate.objects.find((item) => item.id === id);
  // A new file, another part, or a changed mesh meanwhile: the answer is for a part no longer shown.
  if (era !== S.plateEra || !still || meshTokenOf(still.bytes) !== token || state.stage !== "model") return;
  if (typeof body.error === "string") {
    if (state.plate.selectedId === id) readout(`${name} could not be opened in Model: ${body.error}`);
    return;
  }
  const bytes = typeof body.brepB64 === "string" ? base64ToBytes(body.brepB64) : null;
  if (!bytes) {
    readout(`${name} could not be opened in Model: the engine answered without a solid.`);
    return;
  }
  const brep = bytes.slice().buffer;
  putStep(token, brep);
  back = { id, token, brep, undone: false };
  opened = { id, note: sewnNote(name, body as unknown as SewnMesh) };
  if (state.plate.selectedId === id) showModel();
}

/** Whether Model's Undo (or Redo) is taking back (or putting back) the last Open in Model. */
export function canOpenMeshBack(way: "undo" | "redo"): boolean {
  if (!back || S.busy || S.jumping || S.editing) return false;
  const obj = state.plate.objects.find((item) => item.id === back!.id);
  if (!obj || meshTokenOf(obj.bytes) !== back.token || state.plate.selectedId !== back.id) return false;
  if (way === "undo") {
    const tree = treeOf(S.open);
    return !back.undone && obj.brep === back.brep && S.open?.objectId === back.id && !!tree && undoNode(tree) == null;
  }
  return back.undone && !obj.brep && !S.open;
}

/** Model's Undo or Redo of Open in Model: the part is a mesh again, or the sewn solid again. False when it is not that step. */
export function openMeshStep(way: "undo" | "redo"): boolean {
  if (!canOpenMeshBack(way)) return false;
  const step = back!;
  if (way === "undo") {
    const key = S.open!.key;
    S.open = null;
    state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (obj.modelTree === key ? withoutTree(obj) : obj)) };
    forgetTree(key);
    putStep(step.token, undefined);
    surfacesOnly.delete(step.token);
  } else {
    putStep(step.token, step.brep);
  }
  back = { ...step, undone: way === "undo" };
  showModel();
  if (way === "undo") readout(`${OPEN_MESH_LABEL} undone: ${selected()?.name ?? "the part"} is a mesh again.`);
  return true;
}

function withoutTree(obj: PlateObject): PlateObject {
  const { modelTree: _, ...rest } = obj;
  return rest;
}

/** The step Undo or Redo would take, named for the palette. */
export function openMeshStepName(way: "undo" | "redo"): string | null {
  return canOpenMeshBack(way) ? OPEN_MESH_LABEL : null;
}
