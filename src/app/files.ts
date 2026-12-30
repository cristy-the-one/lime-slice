import { notePrintedScale } from "../printed-scale.ts";
import { decodePreviewMeshFrame } from "./preview-frame";
import { dropProjectFonts } from "./user-fonts-hook.ts";
import { sheetPartNote } from "../model-sheet";
import { fx } from "./fx";
import { warmHull } from "./bed-rest";
import { state, session, STEP_TOLERANCE_DEFAULT } from "./state";
import { centeringShift, eulerOrient, formatDeg, ID_MATRIX, orientEuler, readStl, settleBy, placeMesh, encodeStl, scaledCanonical, encode3mf, turnFields, gimbalAxes, wrapDeg, type PlacedPart, type Placement } from "../mesh-place";
import { meshKeyHex } from "../slice-action";
import { bytesToBase64 } from "../base64";
import { saveBytes } from "./save-bytes";
import { needsEngine, apiBase, apiToken, markEngineDown, isStepName, renderChrome, markStale, stale, card, shownGrams } from "./settings";
import { withFooterGrams } from "../estimate";
import { legacyStockEnd, legacyStockStart, spliceText } from "../machine-gcode";
import { withPrintMeta } from "../print-meta";
import { stampedPrinterGcode } from "../print-file";
import { activeHeat, loadMachineLibrary } from "./machine-library";
import { selection } from "../ui/machine-library";
import type { SliceResponse } from "./state";
import { authHeaders, engineDownMessage } from "../ui/api-base";
import { type SplitSync } from "../split-at";
import { confirmDiscard, markProjectDirty } from "../project-dirty";
import { modelApi } from "./workspaces.ts";
import { paintPrepareTurn } from "./command-reasons.ts";
import { setProjectTitle } from "./project-title";
import { pushToast } from "../ui/toasts";
import { clearEdits } from "../support-edit-list";
import { clearEditHistory, flushEdit, noteEdit } from "./history";
import type { ForeignRecipe } from "../foreign-3mf";
import { assemblyNotice, shellCount } from "../mesh-shells";
import { solidsOffer, stepSolidHint } from "../step-solids";
import { stepFileColour } from "./step-solids";
import { emptyOverrides } from "../overrides";
import { isLimeProject, isSkpName } from "../file-drop";
import { addedMesh, boundEntries, emptyPlate, meshTokenOf, nothingPrints, NOTHING_PRINTS, oneObjectPlate, placeObject, plateObjectPositions, printedObjects, resetHeldGeometry, setMeshSeat, setSelectedOverride, withColor, withLivePose, type PlateObject } from "../plate";
import { bedParts } from "../model-context";
import { plateColours } from "../looks";
import { liveAssemblies } from "./assemblies";
import { plateShading } from "../plate-shading";
import { isHidden, pruneHidden, visibleParts } from "../model-hidden";
import { syncAssemblyView } from "./assemblies.ts";
import { supportModeState } from "../support-source";
import { applySelectedToState, syncPlateFromState } from "./plate-sync";
import { heldPivotPose, pivotOrCentre, centreOf, sourceToBedPoint, usingCustomPivot } from "../pivot.ts";
import { refreshOwnLink, scaledDescendants, solveDescendants } from "../chain.ts";
import { make } from "../ui/dom.ts";

export async function loadNamed(name: string) {
  state.error = "";
  const res = await fetch(`/samples/${name}`);
  if (!res.ok) throw new Error(`could not load ${name}`);
  await adoptBytes(name, await res.arrayBuffer());
}

export async function adoptBytes(name: string, bytes: ArrayBuffer) {
  if (!session.projectRestoring && !(await confirmDiscard())) return;
  // A SketchUp file is read into parts by its own code, loaded with the first one opened. The plate stays until they land.
  if (isSkpName(name)) {
    const { openSkp } = await import("./skp-import");
    await openSkp(name, bytes);
    return;
  }
  session.meshEpoch += 1;
  clearForOpen(name);
  state.mesh = { name, bytes };
  const parsed = needsEngine(name) ? null : stlPositions(bytes);
  if (!needsEngine(name) && !parsed) {
    state.mesh = null;
    state.sourcePos = null;
    state.plate = emptyPlate();
    resetHeldGeometry();
    state.error = `Could not read ${name}.`;
    pushToast(state.error, "error", { label: "Retry", run: openMeshPicker });
    renderChrome();
    return;
  }
  const epoch = session.meshEpoch;
  const read = parsed ? null : await previewRemote(name, bytes);
  // A newer Open took over while the slicer read this file: that one owns the plate now.
  if (session.meshEpoch !== epoch) return;
  // --- docs/plan-kicad-parts.md section 16, item 7: the file's colour, as Add to plate and mesh_import take it.
  const fileColour = isStepName(name) && !session.projectRestoring ? await stepFileColour(bytes) : undefined;
  if (session.meshEpoch !== epoch) return;
  state.sourcePos = parsed ?? seatedPositions(bytes, read);
  if (!state.sourcePos) {
    state.plate = emptyPlate();
    resetHeldGeometry();
    if (!state.engine) pushToast(state.error || `Could not read ${name}.`, "error", { label: "Retry", run: openMeshPicker });
    renderChrome();
    return;
  }
  state.plate = oneObjectPlate({
    name,
    fileName: name,
    bytes,
    sourcePos: state.sourcePos,
    orient: state.orient,
    partScale: state.partScale,
    centered: state.centered,
    offset: state.offset,
    stepTolerance: state.stepTolerance,
    supportEdits: state.supportEdits,
    supportPaint: state.supportPaint,
    seamPaint: state.seamPaint,
    reinforcement: state.reinforcement,
  });
  if (fileColour && state.plate.selectedId) state.plate = withColor(state.plate, [state.plate.selectedId], fileColour);
  offerAssemblySplit(name, bytes, state.sourcePos, state.plate.selectedId);
  place("load");
  await offerForeignRecipe(name, bytes);
  // A mesh opens onto Prepare. A project restore that is already in Pose stays there: this used to
  // send it back while the file was still reading, and the parts that landed next never reached the panel.
  if (!(session.projectRestoring && state.stage === "pose")) fx.setStage("prepare");
  // An Add that started during this read was aimed at the plate it replaced.
  session.meshEpoch += 1;
}

/**
 * What every Open does before its mesh lands: the project becomes the new file's, and nothing of the plate it replaces
 * (its recipe, pose, paint, history and Model trees) stays. The caller sets the mesh and the plate.
 */
export function clearForOpen(name: string) {
  session.chosenZ = null;
  if (!session.projectRestoring) {
    setProjectTitle(name);
    // --- A8. A mesh that replaces the plate is not the project whose recipe was showing. ---
    session.mcpModel = undefined;
    session.plugins = undefined;
    session.fonts = undefined;
    dropProjectFonts();
    session.parameters = {};
    session.parameterProvenance = {};
    session.assemblies = [];
    session.chainRoot = null;
    modelApi()?.noteParametersBuilt();
  }
  state.error = "";
  state.orient = ID_MATRIX;
  state.partScale = 1;
  state.stepTolerance = STEP_TOLERANCE_DEFAULT;
  state.centered = true;
  state.offset = { x: 0, y: 0, z: 0 };
  state.supportEdits = clearEdits();
  state.supportPaint = [];
  state.seamPaint = [];
  state.reinforcement = [];
  state.overrides = emptyOverrides();
  state.selectedVolumeId = null;
  state.layerActions = [];
  clearEditHistory();
  fx.forgetModelTrees?.();
  session.supportUi?.reset();
}

/** A mesh the slicer read: its vertices on Z = 0, and how far it lowered them when the engine says. */
export interface MeshRead {
  positions: Float32Array;
  seatMm?: number;
}

/** The vertices of `read`, with its seat given to `bytes`: call it once the read is known to still apply. */
export function seatedPositions(bytes: ArrayBuffer, read: MeshRead | null): Float32Array | null {
  if (!read) return null;
  if (read.seatMm !== undefined) setMeshSeat(bytes, read.seatMm);
  return read.positions;
}

export async function previewRemote(name: string, bytes: ArrayBuffer, stepToleranceMm = state.stepTolerance): Promise<MeshRead | null> {
  const payload = { filename: name, dataB64: bytesToBase64(new Uint8Array(bytes)), stepToleranceMm };
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  try {
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      const reply = await invoke<ArrayBuffer | Uint8Array | string>("preview_mesh", { payload: JSON.stringify(payload) });
      if (reply instanceof ArrayBuffer || reply instanceof Uint8Array) {
        const buf: ArrayBuffer = reply instanceof Uint8Array
          ? reply.slice().buffer
          : reply;
        const decoded = decodePreviewMeshFrame(buf);
        if (decoded.note) pushToast(decoded.note, "warn");
        return { positions: decoded.positions, ...(decoded.seatMm !== undefined ? { seatMm: decoded.seatMm } : {}) };
      }
      const body = JSON.parse(reply) as { positions?: number[]; seatMm?: number; note?: string; error?: string };
      if (!body.positions) throw new Error(body.error || "Could not preview this mesh.");
      if (body.note) pushToast(body.note, "warn");
      return { positions: new Float32Array(body.positions), ...(typeof body.seatMm === "number" && Number.isFinite(body.seatMm) ? { seatMm: body.seatMm } : {}) };
    }
    const res = await fetch(`${apiBase()}/api/mesh`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(payload) });
    const body = (await res.json()) as { positions?: number[]; seatMm?: number; note?: string; error?: string };
    if (!res.ok) throw new Error(body.error || "Could not preview this mesh.");
    if (!body.positions) throw new Error(body.error || "Could not preview this mesh.");
    // The engine read the file, but not as what its format promises (a STEP that is a mesh with open edges).
    if (body.note) pushToast(body.note, "warn");
    return { positions: new Float32Array(body.positions), ...(typeof body.seatMm === "number" && Number.isFinite(body.seatMm) ? { seatMm: body.seatMm } : {}) };
  } catch (err) {
    // The desktop engine refuses with a plain sentence, not an Error.
    const message = err instanceof Error ? err.message : typeof err === "string" && err ? err : "Could not preview this mesh.";
    state.error = message === "Failed to fetch"
      ? `STEP and 3MF need the slicer engine at ${apiBase()}. Start it with cargo run -p lime-slice --release -- serve.`
      : message;
    if (message === "Failed to fetch") markEngineDown(engineDownMessage(apiBase()));
    return null;
  }
}

export async function refreshStepPreview() {
  if (!state.mesh || !isStepName(state.mesh.name)) return;
  const name = state.mesh.name;
  const bytes = state.mesh.bytes;
  const epoch = session.meshEpoch;
  const read = await previewRemote(name, bytes);
  if (!read) {
    renderChrome();
    return;
  }
  // Open, or Add selecting another file, moved on while this preview was in flight.
  if (session.meshEpoch !== epoch || state.mesh?.name !== name || state.mesh.bytes !== bytes) return;
  state.error = "";
  state.sourcePos = seatedPositions(bytes, read);
  place("transform");
}

export function place(sync: SplitSync = "transform") {
  applyPlace(true, sync);
}

export function applyPlace(rerender: boolean, sync: SplitSync = "transform") {
  const selected = state.plate.objects.find((obj) => obj.id === state.plate.selectedId);
  const bed = { x: state.profile.bedX, y: state.profile.bedY };
  let ratio = 1;
  if (selected) {
    const orientChanged = selected.orient.some((value, index) => value !== state.orient[index]);
    const scaleChanged = selected.partScale !== state.partScale;
    if (orientChanged || scaleChanged) {
      const held = heldPivotPose(selected.sourcePos, selected.pivot, selected, { orient: state.orient, partScale: state.partScale }, bed.x, bed.y);
      if (held) {
        state.centered = held.centered;
        state.offset = held.offset;
      }
      if (scaleChanged && selected.partScale !== 0) ratio = state.partScale / selected.partScale;
    }
  }
  syncPlateFromState();
  if (selected) {
    notePrintedScale(selected.id, state.partScale);
    let objects = state.plate.objects;
    if (ratio !== 1) objects = scaledDescendants(objects, selected.id, ratio);
    objects = refreshOwnLink(objects, selected.id, bed);
    objects = solveDescendants(objects, selected.id, bed);
    if (objects !== state.plate.objects) state.plate = { ...state.plate, objects };
  }
  state.placed = currentPlacement();
  if (!state.placed) {
    fx.prepare.setMesh(null);
    fx.prepare.setPlate?.([], []);
    publishPivots();
    paintPrepareTurn();
    syncAssemblyView();
    if (rerender) renderChrome();
    return;
  }
  fx.realignSplit(sync);
  warmHull(state.sourcePos);
  // The first part is framed. One added to others is shown with them (src/reveal-view.ts).
  fx.prepare.setMesh(state.placed, sync === "load" && state.plate.objects.length < 2);
  fx.prepare.setTurnFields({ x: turnFields(state.orient, "x"), y: turnFields(state.orient, "y"), z: turnFields(state.orient, "z") }, gimbalAxes(state.orient));
  publishPivots();
  paintPrepareTurn();
  fx.syncCut();
  fx.drawPaint?.();
  fx.prepare.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
  syncPlateView();
  syncAssemblyView();
  if (state.stage === "model") fx.refreshModelContext?.();
  paintPlaceFields();
  markProjectDirty();
  markStale();
  if (rerender) renderChrome();
}

/**
 * What the Prepare view draws of the plate. Hidden objects (a view choice, shared with Model) are left out, so nothing
 * draws, hovers, picks, grabs, measures or snaps to them; the plate itself, slicing and export never read it. The
 * selected object is always shown: selecting a hidden one shows it.
 */
/** The pivots the Prepare view draws, and the dataset a test reads. The centre is published too, marked not custom. */
function publishPivots() {
  const bedX = state.profile.bedX;
  const bedY = state.profile.bedY;
  const rows = state.plate.objects.map((obj) => {
    const centre = centreOf(obj.sourcePos);
    const at = sourceToBedPoint(obj.sourcePos, pivotOrCentre(obj.pivot, centre), obj.orient, obj.partScale, obj.centered, obj.offset, bedX, bedY);
    const chained = !!obj.chain || state.plate.objects.some((other) => other.chain?.parent === obj.id);
    return { id: obj.id, at, custom: usingCustomPivot(obj.pivot, centre), chained, parent: obj.chain?.parent };
  });
  fx.prepare.setPivots?.(rows, state.plate.selectedId);
}

export function syncPlateView() {
  const { bedX, bedY } = state.profile;
  forgetGone(placed);
  forgetGone(objectMeshes);
  pruneHidden(state.plate.objects.map((obj) => obj.id), state.plate.selectedId);
  const entries = boundEntries(state.plate, bedX, bedY).filter((entry) => !isHidden(entry.id));
  const colours = plateColours(state.plate.objects, liveAssemblies());
  fx.prepare.setPlate(entries, visibleParts(bedParts(state.plate.objects, state.plate.selectedId, bedX, bedY)).map((part) => ({ ...part, colour: colours.get(part.id) })));
  warmShadingLater();
}

/**
 * Drawing only: a part with a solid and no normals yet asks for them once, when the app is idle
 * (src/app/plate-shading-warm.ts). That code is loaded only then, never on the way to the first draw.
 */
export function warmShadingLater() {
  if (state.plate.objects.length) import("./plate-shading-warm").then((warm) => warm.warmShading(state.plate.objects), () => undefined);
}

/** Move the placed part on one axis. X/Y also slides the sliced preview. */
export function nudgePlacement(axis: "x" | "y" | "z", deltaMm: number) {
  if (!state.sourcePos || !Number.isFinite(deltaMm) || deltaMm === 0) return;
  if (state.centered) {
    state.offset = centeringShift(state.sourcePos, state.orient, state.partScale, state.profile.bedX, state.profile.bedY);
    state.centered = false;
  }
  state.offset = {
    x: state.offset.x + (axis === "x" ? deltaMm : 0),
    y: state.offset.y + (axis === "y" ? deltaMm : 0),
    z: state.offset.z + (axis === "z" ? deltaMm : 0),
  };
  applyPlace(false);
}

/** Put the part's bounds center on this bed X or Y. */
export function setPlaceCenter(axis: "x" | "y", mm: number) {
  const placed = state.placed;
  if (!placed || !Number.isFinite(mm)) return;
  const i = axis === "x" ? 0 : 1;
  const current = (placed.bounds.min[i] + placed.bounds.max[i]) / 2;
  nudgePlacement(axis, mm - current);
}

/** Replace one Euler angle and rebuild the pose the rotate rings compose. */
export function setOrientAngle(axis: "x" | "y" | "z", deg: number) {
  if (!state.sourcePos || !Number.isFinite(deg)) return;
  const euler = orientEuler(state.orient);
  const before = axis === "x" ? euler.rx : axis === "y" ? euler.ry : euler.rz;
  if (axis === "x") euler.rx = deg;
  else if (axis === "y") euler.ry = deg;
  else euler.rz = deg;
  state.orient = eulerOrient(euler.rx, euler.ry, euler.rz);
  applyPlace(false);
  // The change is drawn on the part: the field's ring and its wedge, for a moment.
  fx.prepare?.flashTurn(axis, wrapDeg(deg - before), true);
}

function paintPlaceFields() {
  const bounds = state.placed?.bounds;
  if (!bounds) return;
  const cx = ((bounds.min[0] + bounds.max[0]) / 2).toFixed(1);
  const cy = ((bounds.min[1] + bounds.max[1]) / 2).toFixed(1);
  const row = document.querySelector<HTMLElement>("#placeXY");
  if (row) row.dataset.bedZ = bounds.min[2].toFixed(1).replace(/^-0\.0$/, "0.0");
  for (const [id, value] of [["placeX", cx], ["placeY", cy]] as const) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input && document.activeElement !== input) input.value = value;
  }
  const euler = orientEuler(state.orient);
  for (const [id, value] of [["placeRx", euler.rx], ["placeRy", euler.ry], ["placeRz", euler.rz]] as const) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input && document.activeElement !== input) input.value = formatDeg(value);
  }
}

let placing: { source: Float32Array; key: string; placement: PlacedPart } | null = null;

/** Placement of the current mesh and pose. The slice request and both views share one build per change. */
export function currentPlacement(): PlacedPart | null {
  const source = state.sourcePos;
  if (!source) return null;
  const key = JSON.stringify([state.orient, state.partScale, state.profile.bedX, state.profile.bedY, state.centered, state.offset]);
  if (placing?.source !== source || placing.key !== key) {
    const placement = placeMesh(source, state.orient, state.partScale, state.profile.bedX, state.profile.bedY, state.centered, state.offset);
    placing = { source, key, placement: Object.assign(placement, { canonical: canonicalMesh(source) }) };
  }
  return placing.placement;
}

let canonical: { source: Float32Array; scale: number; positions: Float32Array } | null = null;

/** The scaled, unposed vertices: what the engine is sent and what both views draw under the pose matrix. */
function canonicalMesh(source: Float32Array) {
  if (canonical?.source !== source || canonical.scale !== state.partScale) {
    canonical = { source, scale: state.partScale, positions: scaledCanonical(source, state.partScale) };
    // A uniform scale about a point turns no normal: the view shades this copy as the plate mesh.
    plateShading.aliases.set(canonical.positions, source);
  }
  return canonical.positions;
}

/** The bytes `meshBytes` last built, and their Base64, for the mesh and scale they came from. */
let encoded: { source: ArrayBuffer | Float32Array | null; scale: number; name: string; bytes: ArrayBuffer; b64?: string } | null = null;

/** The mesh as the engine takes it. Encoded once per mesh and scale, not once per slice. */
export function meshBytes() {
  const source = state.sourcePos ?? state.mesh?.bytes ?? null;
  const name = state.mesh?.name ?? "part";
  if (encoded && encoded.source === source && encoded.scale === state.partScale && encoded.name === name) return encoded.bytes;
  const bytes = !state.sourcePos ? (state.mesh?.bytes ?? new ArrayBuffer(0)) : encodeStl(canonicalMesh(state.sourcePos), name);
  encoded = { source, scale: state.partScale, name, bytes };
  return bytes;
}

/** `meshBytes` in Base64, kept with them. */
export function meshBase64() {
  const bytes = meshBytes();
  encoded!.b64 ??= bytesToBase64(new Uint8Array(bytes));
  return encoded!.b64;
}

/** The plate's objects, the selected one as the pose tools hold it now. */
export function livePlate(): PlateObject[] {
  if (!state.sourcePos || !state.mesh) return state.plate.objects;
  return withLivePose(state.plate, {
    fileName: state.mesh.name,
    sourcePos: state.sourcePos,
    orient: state.orient,
    partScale: state.partScale,
    centered: state.centered,
    offset: state.offset,
    stepTolerance: state.stepTolerance,
    supportEdits: state.supportEdits,
    supportPaint: state.supportPaint,
    seamPaint: state.seamPaint,
    reinforcement: state.reinforcement,
  });
}

/** Drop what is kept for objects that are gone: a run of MCP's makes hundreds and takes them away again. */
function forgetGone(kept: Map<string, unknown>): void {
  if (kept.size <= state.plate.objects.length) return;
  const ids = new Set(state.plate.objects.map((obj) => obj.id));
  for (const id of kept.keys()) if (!ids.has(id)) kept.delete(id);
}

/** One object's placement on the bed, kept until its pose or mesh changes. */
const placed = new Map<string, { source: Float32Array; key: string; placement: Placement }>();
export function objectPlacement(obj: PlateObject): Placement {
  const key = JSON.stringify([obj.orient, obj.partScale, state.profile.bedX, state.profile.bedY, obj.centered, obj.offset]);
  const held = placed.get(obj.id);
  if (held?.source === obj.sourcePos && held.key === key) return held.placement;
  const placement = placeObject(obj, state.profile.bedX, state.profile.bedY);
  placed.set(obj.id, { source: obj.sourcePos, key, placement });
  return placement;
}

/** An object's mesh, turn, place and scale: what a slice's check was made for. */
export function slicedKey(obj: PlateObject): string {
  const pose = objectPlacement(obj).pose;
  return `${JSON.stringify([pose.rotation, pose.pivot, pose.translation, obj.partScale])}:${meshTokenOf(obj.bytes)}`;
}

/** One object's scaled, unposed mesh as the engine is sent it, with its Base64 and fingerprint once asked. */
interface ObjectMesh {
  source: Float32Array;
  scale: number;
  bytes: ArrayBuffer;
  b64?: string;
  finger?: string;
}
const objectMeshes = new Map<string, ObjectMesh>();
function objectMesh(obj: PlateObject): ObjectMesh {
  const held = objectMeshes.get(obj.id);
  if (held?.source === obj.sourcePos && held.scale === obj.partScale) return held;
  const mesh = { source: obj.sourcePos, scale: obj.partScale, bytes: encodeStl(scaledCanonical(obj.sourcePos, obj.partScale), obj.fileName) };
  objectMeshes.set(obj.id, mesh);
  return mesh;
}

export function objectBase64(obj: PlateObject): string {
  const mesh = objectMesh(obj);
  return (mesh.b64 ??= bytesToBase64(new Uint8Array(mesh.bytes)));
}

export function objectFingerprint(obj: PlateObject): string {
  const mesh = objectMesh(obj);
  return (mesh.finger ??= meshKeyHex(new Uint8Array(mesh.bytes)));
}

/** A slice request with its mesh bytes on: each object's own for a plate, else the one mesh's. */
export function withMeshData(req: Record<string, unknown>): Record<string, unknown> {
  const objects = req.objects as { id: string }[] | undefined;
  if (!objects) return { ...req, dataB64: meshBase64() };
  const live = new Map(livePlate().map((obj) => [obj.id, obj]));
  return { ...req, objects: objects.map((o) => ({ ...o, dataB64: objectBase64(live.get(o.id)!) })) };
}

const APP_VERSION: string = __APP_VERSION__;

export function isTauri() {
  return !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

export async function saveText(text: string, name: string, extension: string) {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_text_file", { text, defaultName: name, extension });
    return;
  }
  const picker = (window as unknown as { showSaveFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: name, types: [{ description: extension, accept: { "application/octet-stream": [`.${extension}`] } }] });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  download(text, name);
}

export async function fetchStoredGcode(token: string) {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<string>("gcode_text", { token });
  }
  const res = await fetch(`${apiBase()}/api/gcode/${token}`, { headers: authHeaders(apiToken()) });
  if (!res.ok) throw new Error(GCODE_GONE);
  return res.text();
}

/** The G-code to print: the engine's, with the footer's grams at the profile's density, then progress and estimates, then the printer's start and end text. */
export async function printableGcode(result: SliceResponse) {
  const text = await fx.loadGcode(result);
  if (!text) return text;
  return stampGcode(text, result);
}

/** `text`, the engine's file or its skeleton, stamped as Export and Send write it. */
function stampGcode(text: string, result: SliceResponse) {
  const seconds = result.layers.map((layer) => layer.seconds);
  const known = seconds.length > 0 && seconds.every((s): s is number => s !== undefined);
  return withPrinterGcode(withFooterGrams(text, shownGrams(result)), { layerSeconds: known ? seconds : [], layerHeight: state.layerHeight });
}

const GCODE_GONE = "G-code is no longer available. Slice again.";

/** The engine's words for a failed G-code call, with an expired file said plainly. */
function gcodeError(message: string) {
  return /expired/.test(message) ? GCODE_GONE : message;
}

/**
 * Save a parked file of any length. The page stamps the engine's skeleton of it (`gcode_skeleton.rs`), and the engine
 * writes the stamped skeleton with every elided run put back: the desktop app straight to the file, `serve` as the
 * response, which the page pipes to the file. The whole file is never a string here.
 */
async function saveEngineGcode(token: string, result: SliceResponse, name: string) {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      const stamped = stampGcode(await invoke<string>("gcode_skeleton", { token }), result);
      await invoke("save_gcode", { token, stamped, defaultName: name });
    } catch (err) {
      throw new Error(gcodeError(String(err)));
    }
    return;
  }
  const path = `${apiBase()}/api/gcode/${encodeURIComponent(token)}`;
  const skeleton = await fetch(`${path}/skeleton`, { headers: authHeaders(apiToken()) });
  if (!skeleton.ok) throw new Error(GCODE_GONE);
  const stamped = stampGcode(await skeleton.text(), result);
  const picker = (window as unknown as { showSaveFilePicker?: (opts: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
  let handle: FileSystemFileHandle | null = null;
  if (picker) {
    try {
      handle = await picker({ suggestedName: name, types: [{ description: "gcode", accept: { "application/octet-stream": [".gcode"] } }] });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    }
  }
  const file = await fetch(`${path}/file`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "text/plain" }), body: stamped });
  if (!file.ok || !file.body) {
    const reply = (await file.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(gcodeError(typeof reply.error === "string" ? reply.error : `export failed (${file.status})`));
  }
  if (handle) await file.body.pipeTo(await handle.createWritable());
  else download(await file.blob(), name);
}

/** What a slice knows that a calibration file does not: its layer times and height. */
interface RunMeta {
  layerSeconds: readonly number[];
  layerHeight: number;
}

/** `gcode` with the print metadata printers read and the selected printer's start and end text, as Export and Send write it. */
export function withPrinterGcode(gcode: string, run?: RunMeta) {
  const library = loadMachineLibrary();
  const picked = selection(library);
  const meta = {
    now: new Date(),
    version: APP_VERSION,
    layerSeconds: run?.layerSeconds ?? [],
    layerHeight: run?.layerHeight,
    nozzleDiameter: picked ? library.nozzleMm : undefined,
    filamentType: picked && picked.filament.material !== "Saved" ? picked.filament.material : undefined,
  };
  if (!picked) return withPrintMeta(gcode, meta);
  // The engine was sent the capped temperatures, so the file already carries them.
  const heat = activeHeat(library);
  return stampedPrinterGcode({
    gcode,
    ...meta,
    startGcode: spliceText(picked.printer.startGcode, legacyStockStart(picked.printer.name)),
    endGcode: spliceText(picked.printer.endGcode, legacyStockEnd(picked.printer.name)),
    startOwnsHoming: picked.printer.startOwnsHoming,
    heat,
    filamentDiameter: picked.filament.diameterMm,
  });
}

/** Save the G-code. A missing or stale slice is made first, so Export needs only a mesh. */
export async function exportGcode() {
  fx.commitModel?.();
  if (!state.mesh || state.busy) return;
  if (nothingPrints(state.plate.objects)) {
    state.error = NOTHING_PRINTS;
    renderChrome();
    return;
  }
  if (!state.result || stale()) await fx.runSlice(false);
  const result = state.result;
  // The slice failed or the settings moved while it ran: the user sees why and presses Export again.
  if (!result || stale()) return;
  const minutes = Math.max(1, Math.round((result.estimate?.seconds ?? 0) / 60));
  const grams = shownGrams(result).toFixed(0);
  const base = (state.mesh?.name ?? "part").replace(/\.(stl|3mf|step|stp)$/i, "");
  const name = `${base}_${card()}_${minutes}m_${grams}g.gcode`;
  if (!result.gcode && result.gcodeToken) {
    try {
      await saveEngineGcode(result.gcodeToken, result, name);
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err);
      renderChrome();
    }
    return;
  }
  let text: string;
  try {
    text = await printableGcode(result);
  } catch {
    return;
  }
  if (!text) {
    state.error = "No G-code for this slice.";
    renderChrome();
    return;
  }
  await saveText(text, name, "gcode");
}

export function printFileStem(): string {
  return (state.mesh?.name ?? "part").replace(/\.(stl|3mf|step|stp)$/i, "") || "part";
}

/** The print layout's meshes, of the parts that print: one buffer, or one per object when several share the bed. Null when export must stop. */
export function printLayoutPositions(): Float32Array | readonly Float32Array[] | null {
  fx.commitModel?.();
  if (nothingPrints(state.plate.objects)) {
    state.error = NOTHING_PRINTS;
    renderChrome();
    return null;
  }
  const exported: string | null = fx.exportedPart?.() ?? null;
  if (exported) {
    state.error = exported;
    renderChrome();
    return null;
  }
  // --- Organic surfaces S4: an open sheet is on the plate but is no solid: Slice and Export stop with the prompt.
  const sheet = sheetPartNote(printedObjects(state.plate.objects));
  if (sheet) {
    state.error = sheet;
    renderChrome();
    return null;
  }
  if (!state.placed) return null;
  syncPlateFromState();
  // Counted before the filter: with one part left to print, the placed mesh may be another part's.
  const objects = livePlate();
  return objects.length > 1
    ? plateObjectPositions(printedObjects(objects), state.profile.bedX, state.profile.bedY)
    : state.placed.positions;
}

export async function export3mf(fileName?: string): Promise<boolean> {
  const positions = printLayoutPositions();
  if (!positions) return false;
  const bytes = encode3mf(positions);
  const name = fileName ?? `${printFileStem()}.3mf`;
  await saveBytes(bytes, name, "3mf", "model/3mf");
  return true;
}

/** Print-layout STL through the same encoder as a single mesh, one file or a ZIP of one STL per object. */
export async function exportPrintLayoutStl(fileName: string, mode: "one" | "each"): Promise<boolean> {
  const positions = printLayoutPositions();
  if (!positions) return false;
  const parts = Array.isArray(positions) ? [...positions] : [positions];
  const objects = printedObjects(livePlate());
  if (mode === "each" && parts.length > 1) {
    const files: Record<string, Uint8Array> = {};
    parts.forEach((part, index) => {
      const stem = (objects[index]?.name ?? `part-${index + 1}`).replace(/\.(stl|3mf|step|stp)$/i, "") || `part-${index + 1}`;
      let name = `${stem}.stl`;
      let n = 2;
      while (files[name]) name = `${stem}-${n++}.stl`;
      files[name] = new Uint8Array(encodeStl(part, stem));
    });
    const { zipSync } = await import("fflate");
    await saveBytes(zipSync(files, { level: 6 }), fileName, "zip", "application/zip");
    return true;
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const combined = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    combined.set(part, at);
    at += part.length;
  }
  await saveBytes(encodeStl(combined, printFileStem()), fileName, "stl", "model/stl");
  return true;
}

export function download(data: string | Blob, name: string) {
  const a = make("a", { href: URL.createObjectURL(typeof data === "string" ? new Blob([data], { type: "text/plain" }) : data), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
}

export function openMeshPicker() {
  document.querySelector<HTMLInputElement>("#file")?.click();
}

/**
 * The Add object picker, also File > Add to plate. Cancel leaves the plate alone: the change handler returns when no file
 * was chosen. On an empty plate it works like Open: the first file becomes the plate and the rest are added.
 */
export function pickAddedMesh() {
  const input = document.querySelector<HTMLInputElement>("#plateAddFile");
  if (!input) return;
  input.value = "";
  input.click();
}

let meshAdds: Promise<void> = Promise.resolve();

/** True when Add can park another part: a mesh is already on the plate. */
export function plateHasMesh(): boolean {
  return state.mesh != null && state.sourcePos != null && state.plate.objects.length > 0;
}

/**
 * Read `bytes` the way Open does, then add that part. One undo step once the mesh is in hand. `quiet` leaves the selection
 * where it was, so a tool open on the selected part (a card with cuts not yet applied) stays open.
 */
export function addMeshBytes(name: string, bytes: ArrayBuffer, quiet = false): Promise<void> {
  const run = meshAdds.then(() => addMeshNow(name, bytes, quiet));
  meshAdds = run.then(() => undefined, () => undefined);
  return run;
}

/** Shift+drop. Each file goes through Add, in drop order. One undo step per mesh that lands. */
export async function addDroppedFiles(files: readonly File[]): Promise<void> {
  for (const file of files) {
    const bytes = await file.arrayBuffer();
    await addMeshBytes(file.name, bytes);
  }
}

/** An STL's vertices on Z = 0, and how far they went down, so model space puts them back where the file has them. */
function stlRead(bytes: ArrayBuffer): MeshRead | null {
  const positions = readStl(bytes);
  return positions && { positions, seatMm: settleBy(positions) };
}

export function stlPositions(bytes: ArrayBuffer): Float32Array | null {
  return seatedPositions(bytes, stlRead(bytes));
}

async function meshRead(name: string, bytes: ArrayBuffer, stepTolerance: number): Promise<MeshRead | null> {
  return needsEngine(name) ? previewRemote(name, bytes, stepTolerance) : stlRead(bytes);
}

async function addMeshNow(name: string, bytes: ArrayBuffer, quiet: boolean) {
  if (!plateHasMesh()) return;
  if (isLimeProject(name)) {
    pushToast("Open a project from the File menu.", "info");
    return;
  }
  // A SketchUp file adds one object per part, all in one undo step.
  if (isSkpName(name)) {
    const { addSkp } = await import("./skp-import");
    await addSkp(name, bytes, quiet);
    return;
  }
  const stepTolerance = state.stepTolerance;
  const epoch = session.meshEpoch;
  const read = await meshRead(name, bytes, stepTolerance);
  if (session.meshEpoch !== epoch || !state.mesh || state.plate.objects.length === 0) return;
  const sourcePos = seatedPositions(bytes, read);
  if (!sourcePos || sourcePos.length < 9) {
    if (!needsEngine(name) || !state.error) state.error = `Could not read ${name}.`;
    pushToast(state.error, "error", { label: "Retry", run: pickAddedMesh });
    renderChrome();
    return;
  }
  // --- docs/plan-kicad-parts.md section 16, item 7. A STEP file's colour fills the part's, as mesh_import does: read
  // before the edit starts, so the part and its colour are one undo step.
  const fileColour = isStepName(name) && !session.projectRestoring ? await stepFileColour(bytes) : undefined;
  if (session.meshEpoch !== epoch || !state.mesh || state.plate.objects.length === 0) return;
  // Close anything still open so this add is its own undo step.
  fx.commitModel?.();
  flushEdit();
  noteEdit();
  syncPlateFromState();
  const kept = state.plate.selectedId;
  const next = addedMesh(state.plate, { name, fileName: name, bytes, sourcePos, stepTolerance }, state.profile.bedX, state.profile.bedY);
  if (!next) {
    flushEdit();
    return;
  }
  state.error = "";
  const coloured = fileColour ? withColor(next, [next.selectedId!], fileColour) : next;
  state.plate = quiet && kept ? { ...coloured, selectedId: kept } : coloured;
  applySelectedToState(state.plate);
  offerAssemblySplit(name, bytes, sourcePos, quiet ? null : state.plate.selectedId);
  place();
  flushEdit();
  if (!quiet) fx.followSelection?.();
  await offerForeignRecipe(name, bytes);
}

async function offerForeignRecipe(name: string, bytes: ArrayBuffer) {
  if (!/\.3mf$/i.test(name)) return;
  // The reader loads with the first 3MF opened; the mesh is already on the plate.
  const { extractForeign3mfRecipe, foreign3mfMessage, foreignRecipeOffer, foreignSlicer3mf } = await import("../foreign-3mf");
  const raw = new Uint8Array(bytes);
  const vendor = foreignSlicer3mf(raw);
  if (!vendor) return;
  const epoch = session.meshEpoch;
  const recipe = session.projectRestoring ? null : await extractForeign3mfRecipe(raw).catch(() => null);
  if (session.meshEpoch !== epoch) return;
  const offer = recipe ? foreignRecipeOffer(recipe) : null;
  if (!offer || !recipe) {
    pushToast(foreign3mfMessage(vendor), "info");
    return;
  }
  pushToast(offer, "info", [
    { label: "Apply to Recipe", run: () => applyForeignRecipe(recipe) },
    { label: "Keep Current", run: () => {} },
  ]);
}

function applyForeignRecipe(recipe: ForeignRecipe) {
  noteEdit();
  if (recipe.layerHeightMm !== undefined) state.layerHeight = recipe.layerHeightMm;
  if (recipe.supports !== undefined) Object.assign(state, supportModeState(recipe.supports ? "auto" : "off"));
  if (recipe.walls !== undefined) state.plate = setSelectedOverride(state.plate, "walls", recipe.walls);
  if (recipe.infill !== undefined) state.plate = setSelectedOverride(state.plate, "infill", recipe.infill);
  markProjectDirty();
  renderChrome();
  markStale();
  flushEdit();
}

/** A STEP file of several solids offers to open as its pieces; one of several shells offers to split. */
function offerAssemblySplit(name: string, bytes: ArrayBuffer, positions: Float32Array | null, id: string | null) {
  if (session.projectRestoring || !positions || !id) return;
  const offer = isStepName(name) ? solidsOffer(stepSolidHint(bytes)) : null;
  if (offer) {
    pushToast(offer.message, "info", [
      // Pieces opened from the file take each solid's own colour, as mesh_import {pieces} does (section 16, item 7).
      { label: offer.pieces, run: () => { fx.separateShells?.(id, true); } },
      { label: offer.whole, run: () => {} },
    ]);
    return;
  }
  const notice = assemblyNotice(name, shellCount(positions));
  if (!notice) return;
  pushToast(notice.message, "info", { label: notice.label, run: () => { fx.separateShells?.(id); } });
}

export function fail(err: unknown) {
  state.error = err instanceof Error ? err.message : String(err);
  state.busy = false;
  renderChrome();
}
Object.assign(fx, { printableGcode, loadNamed, adoptBytes, refreshStepPreview, place, applyPlace, nudgePlacement, setPlaceCenter, setOrientAngle, meshBytes, isTauri, saveText, fetchStoredGcode, exportGcode, export3mf, download, fail });
