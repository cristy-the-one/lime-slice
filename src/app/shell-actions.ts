/** Turn one object into plate objects: a STEP file's solids, or a mesh's disconnected shells. They keep the bed position they already have. */
import { placeObject, replaceWithShells, replaceWithSolids, withMendedMesh, type PlateObject, type SolidPiece } from "../plate.ts";
import { shellGroups, takeGroups } from "../mesh-shells.ts";
import { pieceFileName, separateBy, solidNames, stepSolidHint } from "../step-solids.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { place, previewRemote } from "./files.ts";
import { flushEdit, noteEdit } from "./history.ts";
import { applySelectedToState, syncPlateFromState } from "./plate-sync.ts";
import { state, session } from "./state.ts";
import { stepSolidFiles } from "./step-solids.ts";
import { groupAsBuilt } from "./assemblies.ts";

/** Split `id`, or the selection. False when that object is one solid. A STEP file of several solids splits by them. */
/**
 * Separate `id`, or the selection. `fileColours`: the pieces of a STEP file take each solid's colour from the file, as
 * when they are opened from an import's offer; Separate itself keeps the part's own colour.
 */
export function separateShells(id?: string | null, fileColours = false): boolean {
  fx.commitModel?.();
  const target = id ?? state.plate.selectedId;
  const found = state.plate.objects.find((item) => item.id === target);
  if (found && separateBy(found.fileName, stepSolidHint(found.bytes)) === "solids") {
    void separateSolids(found, fileColours);
    return true;
  }
  return separateByShells(target);
}

function separateByShells(target: string | null): boolean {
  noteEdit();
  syncPlateFromState();
  const obj = state.plate.objects.find((item) => item.id === target);
  const groups = obj ? shellGroups(obj.sourcePos) : null;
  if (!obj || !groups) {
    flushEdit();
    return false;
  }
  const world = placeObject(obj, state.profile.bedX, state.profile.bedY).positions;
  const next = replaceWithShells(state.plate, obj.id, takeGroups(world, groups.groups), state.profile.bedX, state.profile.bedY);
  if (!next) {
    flushEdit();
    return false;
  }
  land(next, obj);
  return true;
}

/** One object per solid of `obj`'s STEP file, each read as a STEP file of its own, named from the file. */
async function separateSolids(obj: PlateObject, fileColours: boolean) {
  if (reading.has(obj.bytes)) return;
  reading.add(obj.bytes);
  try {
    await readAndSeparate(obj, fileColours);
  } finally {
    reading.delete(obj.bytes);
  }
}

const reading = new WeakSet<ArrayBuffer>();

async function readAndSeparate(obj: PlateObject, fileColours: boolean) {
  const epoch = session.meshEpoch;
  pushToast(`Reading the ${stepSolidHint(obj.bytes)} solids of ${obj.name}…`, "info");
  const files = await stepSolidFiles(obj.bytes);
  if (typeof files === "string") {
    pushToast(files, "error");
    return;
  }
  if (session.meshEpoch !== epoch) return;
  if (files.length < 2) {
    if (!separateByShells(obj.id)) pushToast(`${obj.name} is one solid.`, "info");
    return;
  }
  const names = solidNames(obj.fileName, files);
  const pieces: SolidPiece[] = [];
  for (const [index, { bytes, colour }] of files.entries()) {
    const fileName = pieceFileName(names[index]!);
    const read = await previewRemote(fileName, bytes, obj.stepTolerance);
    if (!read) {
      pushToast(state.error || `Could not read ${fileName}.`, "error");
      return;
    }
    pieces.push({ name: names[index]!, fileName, bytes, sourcePos: read.positions, seatMm: read.seatMm ?? 0, ...(fileColours && colour ? { color: colour } : {}) });
  }
  if (session.meshEpoch !== epoch || !state.plate.objects.some((item) => item.id === obj.id && item.bytes === obj.bytes)) return;
  fx.commitModel?.();
  noteEdit();
  syncPlateFromState();
  const now = state.plate.objects.find((item) => item.id === obj.id)!;
  const next = replaceWithSolids(state.plate, now.id, pieces, state.profile.bedX, state.profile.bedY);
  if (!next) {
    flushEdit();
    return;
  }
  // --- Assemblies M8. The solids of one STEP file are one assembly, the first its root, each where the file put it.
  const others = new Set(state.plate.objects.filter((item) => item.id !== now.id).map((item) => item.id));
  const made = next.objects.filter((item) => !others.has(item.id)).map((item) => item.id);
  land(next, now, () => groupAsBuilt(made[0]!, made, now.fileName.replace(/\.(step|stp)$/i, "")));
}

function land(next: typeof state.plate, from: PlateObject, group?: () => void) {
  const painted = from.supportPaint.length + from.seamPaint.length + (from.reinforcement?.length ?? 0) + from.supportEdits.length > 0;
  state.plate = next;
  group?.();
  applySelectedToState(state.plate);
  place();
  flushEdit();
  fx.followSelection?.();
  if (painted) pushToast("Paint on this object was cleared.", "info");
}

/**
 * Close the holes of `id`'s mesh, or the selection's: one undo step. The object stays where it is; it becomes a mesh,
 * so a STEP's solid and the paint on it go. False when there was nothing to close.
 */
export async function closeObjectHoles(id?: string | null): Promise<boolean> {
  // The filling code is loaded on first use: it stays out of what every start of the window reads.
  const { closeHoles } = await import("../mesh-holes.ts");
  fx.commitModel?.();
  noteEdit();
  syncPlateFromState();
  const obj = state.plate.objects.find((item) => item.id === (id ?? state.plate.selectedId));
  if (!obj) {
    flushEdit();
    return false;
  }
  const { positions, report } = closeHoles(obj.sourcePos);
  const still = report.openAfter > 0 ? ` ${report.openAfter} ${report.openAfter === 1 ? "edge is" : "edges are"} still open.` : "";
  const next = report.holes > 0 || report.removed > 0 ? withMendedMesh(state.plate, obj.id, positions, report.openAfter > 0) : null;
  if (!next) {
    flushEdit();
    pushToast(report.openBefore === 0 ? `${obj.name} has no open edges.` : `No hole of ${obj.name} could be closed.${still}`, "info");
    return false;
  }
  land(next, obj);
  const took = report.removed > 0 ? ` ${report.removed} doubled or loose triangles were taken out.` : "";
  pushToast(`Closed ${report.holes} ${report.holes === 1 ? "hole" : "holes"} in ${obj.name} with ${report.added} ${report.added === 1 ? "triangle" : "triangles"}.${took}${still}`, report.openAfter > 0 ? "warn" : "info");
  return true;
}

Object.assign(fx, { separateShells });
