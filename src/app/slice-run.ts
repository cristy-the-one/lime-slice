import { fx } from "./fx";
import { sheetPartNote } from "../model-sheet";
import { state, session, worker, cachedRecipes, type ParetoPoint, type SliceResponse } from "./state";
import { atOnceWait, autoSliceAllowed, autoSliceDeferred, meshKeyHex, partFrameKey, recipeKey, type SliceAction, sliceAction, sliceAtOnceDeferred, sliceBusyLabel, sliceErrorRetryable, storesReply, FORCE_LABEL } from "../slice-action";
import { currentPlacement, livePlate, meshBase64, meshBytes, fail, isTauri, objectBase64, objectFingerprint, objectPlacement, slicedKey, withMeshData } from "./files";
import { MeshRefs, sendWithMeshes, unknownMeshRef, type MeshFields, type SentMesh } from "../mesh-refs";
import { adoptPatch, dropEarly, paintStatus, previewBase, showEarly } from "./viewer";
import { blend, renderChrome, settingsHash, markBusy, paintBanner, busyText, markEngineDown, apiBase, stale, apiToken, touch } from "./settings";
import { editRequestFields } from "../support-edit-list";
import { replyOffset, type SlicedBed } from "../bed-offset";
import { emptyOverrides } from "../overrides";
import { sliceRequest } from "../slice-request";
import { meshSeat, nothingPrints, NOTHING_PRINTS, plateListed, printedObjects, prints, selectedObject, slicePlateFields, sourceFrame, type PlateObject, type PlateRequestObject } from "../plate";
import type { SliceHold } from "../model-transition";
import { readHoldPatches } from "../hold-patches";
import { normalInfillDensity, reinforcementRequestFields } from "../reinforcement";
import { seamRequestFields } from "../seam-paint";
import { paintRequestFields } from "../support-paint";
import { noteTally } from "./paint-actions";
import { activeHeat, loadMachineLibrary } from "./machine-library";
import { beltStamp } from "../ui/machine-library";
import { beltRunTooLong } from "../belt";
import { humanEngineError } from "../engine-wording";
import { currentRules } from "./rules";
import { orderFields, sequentialClearance, tallestLast } from "../settings-rules";
import { engineDownMessage, authHeaders } from "../ui/api-base";
import { topLayerIndex } from "../ui/preview-ux";
import { pushToast, type ToastAction } from "../ui/toasts";
import type { LayerParts } from "../slice-worker";
import { setBeltLength } from "./machine-actions";
import {
  beginSliceJob,
  browserJobEvents,
  cancelJob,
  errorText,
  followJobProgress,
  formatStageLine,
  getText,
  jobEventsUrl,
  parseJobSnapshot,
  postJson,
  type JobSnapshot,
  type JobStatus,
} from "../ui/slice-job";

/** The desktop shell's `slice-progress` event. `message` is `stageLabel(stage)`. */
type DesktopProgress = { progress: number; message: string; stage: string; done: number; total: number; status: JobStatus; early?: boolean };

export function meshFingerprint(): string {
  if (plateListed(state.plate)) return printedObjects(livePlate()).map(objectFingerprint).join(",");
  const source = state.sourcePos ?? state.mesh?.bytes ?? null;
  if (source && source === session.fingerSource && state.partScale === session.fingerScale) return session.finger;
  session.fingerSource = source;
  session.fingerScale = state.partScale;
  session.finger = source ? meshKeyHex(new Uint8Array(meshBytes())) : "";
  return session.finger;
}

export function currentRecipeKey(): string | null {
  if (!state.mesh) return null;
  return recipeKey(payload(), meshFingerprint());
}

export function currentSliceAction(force = false): SliceAction {
  const recipe = currentRecipeKey();
  return sliceAction({
    cached: recipe !== null && cachedRecipes.has(recipe),
    settingsChanged: session.shownRecipe !== null && recipe !== session.shownRecipe,
    force,
  });
}

export function setButtonLabel(button: HTMLButtonElement, label: string) {
  let slot = button.querySelector<HTMLElement>(".btn-label");
  if (!slot) {
    slot = document.createElement("span");
    slot.className = "btn-label";
    button.replaceChildren(slot);
  }
  slot.textContent = label;
}

export function paintSliceButton(button: HTMLButtonElement) {
  const action = currentSliceAction(false);
  // The slice on screen is this recipe: showing it again would change nothing, so Export leads.
  const upToDate = !state.busy && action.state === "cached" && !!state.result && !fx.stale?.();
  const label = state.busy ? sliceBusyLabel(session.busyRecompute) : upToDate ? "Slice" : action.label;
  setButtonLabel(button, label);
  button.dataset.tip = state.busy ? "" : upToDate ? "Up to date. Force re-slice is in the menu." : action.detail;
  button.removeAttribute("title");
  button.setAttribute("aria-label", label);
  button.dataset.sliceAction = state.busy ? "busy" : upToDate ? "current" : action.state;
  const showSaved = !state.busy && action.state === "cached" && !upToDate;
  button.classList.toggle("show-result", showSaved);
  button.classList.toggle("primary", !showSaved && !upToDate);
  button.classList.toggle("reslice", !state.busy && action.state === "changed");
}

export function paintForceButton(button: HTMLButtonElement) {
  const action = currentSliceAction(true);
  const ready = !state.busy && !!state.mesh && !nothingPrints(state.plate.objects) && action.state === "force";
  setButtonLabel(button, FORCE_LABEL);
  button.hidden = !ready;
  const more = document.querySelector<HTMLDetailsElement>("#sliceMore");
  if (more) {
    more.classList.toggle("is-off", !ready);
    if (!ready) more.open = false;
  }
  button.dataset.tip = action.detail;
  button.removeAttribute("title");
  button.setAttribute("aria-label", FORCE_LABEL);
}

// Keep only the intent. The request (including the latest meshes and placements) is built once, at idle.
const AUTO_IDLE_MS = 2_000;
/** Slicing at once, with a gizmo still in the hand or a project still opening: look again this soon. */
const AT_ONCE_RETRY_MS = 50;
let autoPending = false;
let autoJob: number | undefined;
let timer: number | undefined;
let idle: number | undefined;
const heldPointers = new Set<number>();
let lastTyped = -Infinity;

function clearAutoWait() {
  window.clearTimeout(timer);
  if (idle !== undefined) window.cancelIdleCallback(idle);
  timer = idle = undefined;
}

/** Some change is to slice by itself: after a pause, or at once. */
const slicesItself = () => state.autoSlice || state.sliceAtOnce;

function autoBlocked() {
  return !slicesItself() || (state.sliceAtOnce ? sliceAtOnceDeferred : autoSliceDeferred)(state.stage) || document.hidden || session.bridgeBusy;
}

/** An edit replaces the previous pending refresh, even if a slice is still in flight. */
export function scheduleAuto() {
  autoPending = slicesItself() && !!state.mesh;
  syncAuto();
}

/** Recheck both when activity changes and when the browser actually offers idle time. */
export function syncAuto() {
  clearAutoWait();
  if (autoBlocked()) {
    // Leaving Preview or resuming MCP work must never cancel an explicit slice or export.
    if (autoJob === session.job && state.busy) {
      cancelSlice();
      autoPending = slicesItself() && !!state.mesh;
    }
    return;
  }
  if (!autoPending) return;
  if (state.sliceAtOnce) {
    // Letting go of the pointer comes back here.
    if (!heldPointers.size) timer = window.setTimeout(sliceAtOnce, atOnceWait(performance.now() - lastTyped));
    return;
  }
  timer = window.setTimeout(() => {
    timer = undefined;
    if (typeof window.requestIdleCallback === "function") idle = window.requestIdleCallback(sliceWhenIdle);
    else sliceWhenIdle();
  }, AUTO_IDLE_MS);
}

/** A newer change starts the automatic slice over: its result would be out of date. A slice the user asked for lands first. */
function sliceAtOnce() {
  timer = undefined;
  if (!autoPending || autoBlocked() || heldPointers.size) return;
  if (state.poseHud || session.projectRestoring) {
    timer = window.setTimeout(sliceAtOnce, AT_ONCE_RETRY_MS);
    return;
  }
  if (state.busy && autoJob !== session.job) return;
  autoPending = false;
  if (!state.mesh || nothingPrints(state.plate.objects) || (state.result && !stale())) return;
  void runSlice(false, true);
}

function sliceWhenIdle() {
  idle = undefined;
  if (!autoPending || autoBlocked()) return;
  if (state.busy || state.poseHud || heldPointers.size || session.projectRestoring) {
    syncAuto();
    return;
  }
  autoPending = false;
  if (!state.mesh || nothingPrints(state.plate.objects) || (state.result && !stale())) return;
  if (!autoSliceAllowed({ lastSliceMs: state.result?.coreMs ?? null, triangles: Math.max(0, (state.mesh.bytes.byteLength - 84) / 50) })) return;
  void runSlice(false, true);
}

export function watchAutoSlice() {
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) heldPointers.clear();
    syncAuto();
  });
  // A long drag, typing and scrubbing should not leave a timer running between edits.
  const active = () => { if (autoPending) syncAuto(); };
  document.addEventListener("pointerdown", (event) => { heldPointers.add(event.pointerId); active(); }, true);
  const release = (event: PointerEvent) => { heldPointers.delete(event.pointerId); active(); };
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", () => { heldPointers.clear(); active(); });
  document.addEventListener("input", (event) => {
    if ((event as InputEvent).inputType) lastTyped = performance.now();
  }, { capture: true, passive: true });
  for (const event of ["keydown", "input", "wheel"]) {
    document.addEventListener(event, active, { capture: true, passive: true });
  }
}

export function payload() {
  // One object with no settings of its own sends today's body; any other plate sends `objects`.
  const library = loadMachineLibrary();
  const rules = currentRules(library);
  const order = { printOrder: state.printOrder, clearanceMm: state.sequentialClearance, gantryMm: state.sequentialGantry };
  const listed = plateListed(state.plate);
  // One object at a time prints the tallest last: the gantry only clears the objects before it.
  const objects = !listed ? [] : sequentialClearance(rules, order) === null ? printedObjects(livePlate()) : tallestLast(printedObjects(livePlate()), objectHeight);
  const one = listed
    ? {}
    : {
        ...ownMesh(),
        ...editRequestFields(state.supportEdits, treeSupports()),
        ...(state.sourcePos ? paintRequestFields(state.supportPaint, sourceFrame(state.sourcePos, state.partScale)) : {}),
        ...(state.sourcePos ? seamRequestFields(state.seamPaint, sourceFrame(state.sourcePos, state.partScale)) : {}),
        ...(state.sourcePos
          ? reinforcementRequestFields(
              state.reinforcement,
              sourceFrame(state.sourcePos, state.partScale),
              normalInfillDensity({
                blendKind: state.blendKind,
                strategy: state.strategy,
                toughness: state.toughness,
              }),
            )
          : {}),
      };
  const plate = listed
    ? {
        ...slicePlateFields(objects, (obj) => objectPlacement(obj).pose, {
          supports: state.supports,
          supportStyle: state.supportStyle,
          blendKind: state.blendKind,
          strategy: state.strategy,
          toughness: state.toughness,
        }),
        ...(objects.some((obj) => objectTree(obj)) ? { includeSkeleton: true } : {}),
      }
    : {};
  const request = rules.coerce(sliceRequest({
    one,
    plate,
    order: orderFields(rules, order),
    settings: state,
    stepToleranceMm: state.stepTolerance,
    lineWidth: lineWidth(),
    blend: blend(),
    printer: printer(),
    onBelt: beltStamp(library) !== null,
    belt: beltStamp(library),
    layerActions: state.layerActions,
    overrides: state.overrides ?? emptyOverrides(),
    includePreview: true,
  }));
  // --- Print transitions, step 6b: the part beads on nothing, for Find's check, once Find has been used.
  if (session.partHold) request.partHold = true;
  return request;
}

/** What Find needs of a slice's part-bead check: its patches, and each object as it was placed for it. */
function sliceHoldOf(body: SliceResponse, objects: readonly PlateObject[]): SliceHold | null {
  const raw = (body as { partHold?: unknown }).partHold;
  if (!raw) return null;
  return {
    patches: readHoldPatches(raw),
    objects: objects.map((obj) => ({ id: obj.id, pose: objectPlacement(obj).pose, scale: obj.partScale, seatMm: meshSeat(obj.bytes) ?? 0, key: slicedKey(obj) })),
  };
}

/** The loaded mesh as a request names it on its own: the object the pose tools hold, which is the selected one on a plate. */
function ownMesh() {
  const name = state.mesh!.name || "part";
  return { filename: state.sourcePos ? name.replace(/\.(3mf|step|stp)$/i, ".stl") : name, pose: currentPlacement()?.pose };
}

/** How tall an object stands once placed, which is what the engine's gantry rule reads. */
function objectHeight(obj: PlateObject): number {
  const { min, max } = objectPlacement(obj).bounds;
  return max[2] - min[2];
}

export function lineWidth() {
  return Math.min(1.2, Math.max(0.2, state.profile.nozzleDiameter * 1.125));
}

/** The selected object prints tree supports, so its support edits travel with the slice. */
export function treeSupports() {
  const obj = plateListed(state.plate) ? state.plate.objects.find((o) => o.id === state.plate.selectedId) : undefined;
  return obj ? objectTree(obj) : state.supports && state.supportStyle === "tree";
}

function objectTree(obj: PlateObject): boolean {
  return (obj.settings.supports ?? state.supports) && (obj.settings.supportStyle ?? state.supportStyle) === "tree";
}

/**
 * The printer as a slice request sends it. Filament density and price are left
 * out: they change no toolpath, and the UI turns the reply's filament length
 * into grams and cost itself, so editing them never makes a slice stale.
 */
export function printer() {
  const { filamentDensityGCm3: _density, filamentCostPerKg: _cost, ...profile } = state.profile;
  const heat = activeHeat();
  const rules = currentRules();
  return {
    ...profile,
    nozzleTemp: heat.nozzleC,
    bedTemp: heat.bedC,
    pressureAdvance: state.pressureAdvance,
    linearAdvance: state.linearAdvance,
    // A Marlin printer's rules drop this and the limits beside it.
    firmware: rules.firmware,
    // Always sent, so the header says whether arcs were on. Off, the engine writes no G2/G3 whatever `arcFit` asks.
    firmwareArcs: rules.firmwareArcs,
  };
}

/** The meshes this engine session holds, so a slice names them instead of sending them. */
const meshRefs = new MeshRefs();

/** `req` with its meshes on: named by `meshRef` where `named` holds them, else sent as `dataB64`. */
function attachMeshes(req: Record<string, unknown>, named: MeshRefs | null): { body: Record<string, unknown>; sent: SentMesh[] } {
  const fields = (fingerprint: string, base64: () => string): MeshFields => (named ? named.fields(fingerprint, base64) : { dataB64: base64() });
  const objects = req.objects as { id: string }[] | undefined;
  if (!objects) {
    const fingerprint = meshFingerprint();
    return { body: { ...req, ...fields(fingerprint, meshBase64) }, sent: [{ fingerprint }] };
  }
  const live = new Map(livePlate().map((obj) => [obj.id, obj]));
  const sent: SentMesh[] = [];
  const listed = objects.map((o) => {
    const obj = live.get(o.id)!;
    const fingerprint = objectFingerprint(obj);
    sent.push({ object: o.id, fingerprint });
    return { ...o, ...fields(fingerprint, () => objectBase64(obj)) };
  });
  return { body: { ...req, objects: listed }, sent };
}

/** `force` plans again even when this recipe is already cached. */
export async function runSlice(force = false, automatic = false) {
  // A slice asked for inside Model slices the solid on screen.
  fx.commitModel?.();
  clearAutoWait();
  autoPending = false;
  if (nothingPrints(state.plate.objects)) {
    state.error = NOTHING_PRINTS;
    renderChrome();
    return;
  }
  // A part cut for a printer this app does not slice for is exported, never sliced (split to print, D12).
  const exported: string | null = fx.exportedPart?.() ?? null;
  if (exported) {
    state.error = exported;
    renderChrome();
    return;
  }
  // --- Organic surfaces S4: an open sheet is on the plate but is no solid: Slice and Export stop with the prompt.
  const sheet = sheetPartNote(printedObjects(state.plate.objects));
  if (sheet) {
    state.error = sheet;
    renderChrome();
    return;
  }
  if (!state.mesh) {
    state.error = "Load a mesh first.";
    renderChrome();
    return;
  }
  const id = ++session.job;
  autoJob = automatic ? id : undefined;
  const hash = settingsHash();
  const sentPose = currentPlacement()?.pose;
  const sentSource = state.sourcePos;
  const slicedBed: SlicedBed = {
    translation: [sentPose?.translation[0] ?? 0, sentPose?.translation[1] ?? 0],
    offset: [0, 0],
    orientKey: state.orient.join(","),
    scale: state.partScale,
    meshEpoch: session.meshEpoch,
  };
  const recipe = currentRecipeKey();
  const action = sliceAction({
    cached: recipe !== null && cachedRecipes.has(recipe),
    settingsChanged: session.shownRecipe !== null && recipe !== session.shownRecipe,
    force,
  });
  const frame = `${session.meshEpoch}:${state.partScale}`;
  const request: Record<string, unknown> = { ...payload(), reslice: action.reslice };
  const partFrame = partFrameKey(request, meshFingerprint());
  // Loading a cached reply should never start a second plan outside the idle scheduler.
  request.warmCache = false;
  const base = previewBase();
  if (base) request.previewBase = base.token;
  // With a preview on screen, the engine draws this slice's toolpaths before ordering them.
  if (state.result) request.earlyPreview = true;
  // A long part's reply runs past what one string holds: its layers come in parts.
  request.replyParts = true;
  const listed = request.objects as PlateRequestObject[] | undefined;
  const selected = listed?.find((o) => o.id === state.plate.selectedId);
  // --- Print transitions, step 6b: the objects this slice's part-bead check covers, as they are placed now.
  const live = livePlate();
  const holdObjects = request.partHold ? (listed ? listed.flatMap((o) => live.filter((p) => p.id === o.id)) : live.filter((p) => p.id === (state.plate.selectedId ?? live[0]?.id)).slice(0, 1)) : [];
  const edits = (listed ? selected?.supportEdits : request.supportEdits) ? state.supportEdits : [];
  const paint = state.supportPaint;
  // A selected part that is not printed is not in the reply: its paint has no tally, rather than the first part's.
  const paintedAt = listed ? listed.findIndex((o) => o.id === state.plate.selectedId) : 0;
  const paintedIndex = prints(selectedObject(state.plate)) ? Math.max(0, paintedAt) : -1;
  const slicedObjects = listed?.map((o) => {
    const obj = live.find((p) => p.id === o.id)!;
    return {
      id: o.id,
      bed: {
        translation: [o.pose.translation[0], o.pose.translation[1]] as [number, number],
        offset: [0, 0] as [number, number],
        orientKey: obj.orient.join(","),
        scale: obj.partScale,
        meshEpoch: session.meshEpoch,
      },
    };
  });
  const bytes = meshBytes();
  markBusy(action.recompute);
  state.error = "";
  state.notice = "";
  renderChrome();
  let unlisten: (() => void) | undefined;
  let landed = false;
  try {
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let send: (req: Record<string, unknown>) => Promise<SliceResponse>;
    session.liveProgress = true;
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<DesktopProgress>("slice-progress", ({ payload: p }) => {
        noteJob(id, { id: "", stage: p.stage, done: p.done, total: p.total, fraction: p.progress, status: p.status });
        if (p.early) void showEarly(id, () => invoke<string | null>("early_preview"));
      });
      const invokeSlice = async (body: Record<string, unknown>) => {
        let text: string;
        try {
          text = await invoke<string>("slice_model", { payload: JSON.stringify(body) });
        } catch (err) {
          throw (typeof err === "string" && unknownMeshRef(err)) || err;
        }
        return parseInWorker(id, text, (token, index) => invoke<ArrayBuffer>("slice_reply_part", { token, index }));
      };
      send = (req) => sendWithMeshes(meshRefs, (named) => attachMeshes(req, named), invokeSlice);
    } else {
      send = (req) => sendWithMeshes(meshRefs, (named) => attachMeshes(req, named), (body) => runHttpSlice(id, bytes, req, body, meshFingerprint()));
    }
    if (id !== session.job) return;
    let body = await send(request);
    if (id !== session.job) return;
    if (body.error) throw new Error(body.error);
    if (body.previewPatch && !adoptPatch(id, body, base)) {
      // The engine patched a preview this view no longer holds: ask for the whole one.
      delete request.previewBase;
      body = await send(request);
      if (id !== session.job) return;
      if (body.error) throw new Error(body.error);
    }
    if (id !== session.job) return;
    if (body.error) throw new Error(body.error);
    state.result = body;
    session.askSlice = false;
    paintStatus();
    session.resultJob = id;
    session.resultFrame = frame;
    slicedBed.offset = replyOffset(body.offset);
    session.slicedBed = slicedBed;
    // Keep the sent geometry in reply order, even when selection or placement changes mid-job.
    session.slicedSolids = body.objects ? body.objects.map((view) => {
      const obj = live.find((part) => part.id === view.id);
      const sent = listed?.find((part) => part.id === view.id);
      return obj && sent ? { source: obj.sourcePos, scale: obj.partScale, pose: sent.pose, offset: replyOffset(view.offset) } : null;
    }) : sentSource && sentPose ? [{ source: sentSource, scale: slicedBed.scale, pose: sentPose, offset: slicedBed.offset }] : [];
    session.slicedObjects =
      slicedObjects?.map((o) => ({ ...o, bed: { ...o.bed, offset: replyOffset(body.objects?.find((v) => v.id === o.id)?.offset) } })) ?? null;
    session.sliceHold = request.partHold ? sliceHoldOf(body, holdObjects) : null;
    const prev = session.slicedFrame !== null && session.shownRecipe !== null ? { frame: session.slicedFrame, recipe: session.shownRecipe } : null;
    session.slicedFrame = partFrame;
    state.slicedHash = hash;
    session.slicedEdits = edits;
    const paintBefore = session.slicedPaint;
    session.slicedPaint = paint;
    noteTally(body, paintedIndex, paint, paintBefore);
    if (recipe) {
      if (storesReply(prev, { frame: partFrame, recipe })) cachedRecipes.add(recipe);
      session.shownRecipe = recipe;
    }
    state.layer = layerNear(body, session.chosenZ?.high, topLayerIndex(body.layers.length));
    state.rangeLow = layerNear(body, session.chosenZ?.low, state.rangeLow);
    landed = true;
  } catch (err) {
    if (id !== session.job) return;
    const message = err instanceof Error ? err.message : String(err);
    if (message === "cancelled") return;
    if (message === "Failed to fetch") markEngineDown(engineDownMessage(apiBase()));
    else {
      const shown = humanEngineError(message);
      state.error = shown;
      pushToast(shown, "error", sliceErrorActions(message));
    }
  } finally {
    unlisten?.();
    if (!landed) dropEarly(id);
    else if (session.earlyShown === id) session.earlyShown = 0;
    if (id === session.job) {
      autoJob = undefined;
      state.busy = false;
      state.progress = 0;
      renderChrome();
      fx.draw();
      session.supportUi?.landed(landed);
      if (landed && stale()) scheduleAuto();
    }
  }
}

/**
 * What the user can do about a slice error. A belt too short for the run gets
 * the length that fits. Any other error the request causes is refused the same
 * way every time, so it gets no Retry.
 */
function sliceErrorActions(message: string): ToastAction[] {
  const run = beltRunTooLong(message);
  if (run !== null) {
    const mm = Math.floor(run) + 1;
    return [
      { label: `Set max length to ${mm} mm`, run: () => setBeltLength(mm) },
      { label: "Unlimited", run: () => setBeltLength(null) },
    ];
  }
  return sliceErrorRetryable(message) ? [{ label: "Retry", run: () => { void runSlice(false); } }] : [];
}

/**
 * The layer of `result` nearest `z`, so the sliders cut where the user left them
 * whatever layer height comes back. Without a height, `index` is only clamped.
 */
export function layerNear(result: SliceResponse, z: number | undefined, index: number) {
  if (z == null) return Math.min(index, Math.max(0, result.layers.length - 1));
  let best = 0;
  result.layers.forEach((layer, i) => {
    if (Math.abs(layer.z - z) < Math.abs(result.layers[best].z - z)) best = i;
  });
  return best;
}

/** Mesh the slice worker holds in Base64, so it is sent and encoded once per mesh. */
let workerMesh = "";

let activeHttp: { uiId: number; jobId: string; stop: () => void } | null = null;

function noteJob(uiId: number, snap: JobSnapshot) {
  if (uiId !== session.job) return;
  state.progress = snap.fraction;
  session.busyPhase = formatStageLine(snap);
  paintBanner();
  const timing = document.querySelector("#timing");
  if (timing) timing.textContent = busyText();
}

/**
 * Jobs when `POST /api/jobs` exists, sending `body`, which is `req` with its meshes on.
 * A 404 or a dead connection posts `req` to `POST /api/slice` with every mesh's bytes.
 */
async function runHttpSlice(uiId: number, bytes: ArrayBuffer, req: Record<string, unknown>, body: Record<string, unknown>, meshKey: string): Promise<SliceResponse> {
  const base = apiBase();
  const token = apiToken();
  const started = await beginSliceJob((text) => postJson(base, token, "/api/jobs", text), body);
  // Esc (or a newer slice) can land before this POST returns. Cancel the job it started, or the engine keeps slicing after the button is gone.
  if (uiId !== session.job) {
    if (!("unsupported" in started)) void cancelJob(base, token, started.id).catch(() => undefined);
    throw new Error("cancelled");
  }
  if ("unsupported" in started) return req.objects ? postSlice(uiId, new ArrayBuffer(0), withMeshData(req), "") : postSlice(uiId, bytes, req, meshKey);
  let stopped = false;
  activeHttp = { uiId, jobId: started.id, stop: () => { stopped = true; } };
  try {
    const terminal = await followJobProgress({
      eventsUrl: jobEventsUrl(base, started.id, token),
      openEvents: typeof EventSource === "undefined" ? null : browserJobEvents,
      poll: async () => {
        const res = await getText(base, token, `/api/jobs/${encodeURIComponent(started.id)}`);
        const snap = parseJobSnapshot(res.text);
        if (!snap) throw new Error(errorText(res.text, res.status));
        return snap;
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      shouldStop: () => stopped || uiId !== session.job,
      onUpdate: (snap) => {
        noteJob(uiId, snap);
        if (snap.early) {
          void showEarly(uiId, async () => {
            const res = await getText(base, token, `/api/jobs/${encodeURIComponent(started.id)}/early`);
            return res.status === 200 ? res.text : null;
          });
        }
      },
    });
    if (stopped || uiId !== session.job || terminal.status === "cancelled") throw new Error("cancelled");
    const result = await getText(base, token, `/api/jobs/${encodeURIComponent(started.id)}/result`);
    if (result.status !== 200) throw unknownMeshRef(result.text) ?? new Error(errorText(result.text, result.status));
    return parseInWorker(uiId, result.text, async (part, index) => {
      const res = await fetch(`${base}/api/reply/${encodeURIComponent(part)}/${index}`, { headers: authHeaders(token) });
      if (!res.ok) throw new Error(`slice reply part ${index} failed (${res.status})`);
      return res.arrayBuffer();
    });
  } finally {
    if (activeHttp?.jobId === started.id) activeHttp = null;
  }
}

export function postSlice(id: number, bytes: ArrayBuffer, body: unknown, meshKey: string) {
  return new Promise<SliceResponse>((resolve, reject) => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data.id !== id) return;
      worker.removeEventListener("message", onMsg);
      if (ev.data.cancelled) reject(new Error("cancelled"));
      else if (!ev.data.ok) reject(new Error(ev.data.error || "slice failed"));
      else resolve(ev.data.body as SliceResponse);
    };
    worker.addEventListener("message", onMsg);
    const send = meshKey !== workerMesh;
    workerMesh = meshKey;
    worker.postMessage({ id, bytes: send ? bytes : undefined, meshKey, payload: body, api: apiBase(), token: apiToken() });
  });
}

/**
 * The reply `text` parsed off the main thread. A reply that names `layerParts` gets them from `readPart`, one at a
 * time, handed to the worker as bytes: no part of it is ever one string here.
 */
export function parseInWorker(id: number, text: string, readPart?: (token: string, index: number) => Promise<ArrayBuffer>) {
  return new Promise<SliceResponse>((resolve, reject) => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.data.id !== id) return;
      if (ev.data.needParts) {
        void sendParts(id, ev.data.needParts as LayerParts, readPart).catch((err: unknown) => {
          worker.removeEventListener("message", onMsg);
          worker.postMessage({ id, cancel: true });
          reject(err instanceof Error ? err : new Error(String(err)));
        });
        return;
      }
      worker.removeEventListener("message", onMsg);
      if (!ev.data.ok) reject(new Error(ev.data.error));
      else resolve(ev.data.body as SliceResponse);
    };
    worker.addEventListener("message", onMsg);
    worker.postMessage({ id, parseOnly: text });
  });
}

async function sendParts(id: number, parts: LayerParts, readPart?: (token: string, index: number) => Promise<ArrayBuffer>) {
  if (!readPart) throw new Error("The engine sent the slice in parts this view cannot read.");
  for (let index = 0; index < parts.count; index++) {
    const part = await readPart(parts.token, index);
    worker.postMessage({ id, part }, [part]);
  }
}

/** Forget the mesh the slice worker kept from the previous project. */
export function dropWorkerMesh() {
  workerMesh = "";
  worker.postMessage({ id: 0, dropMesh: true });
}

export function cancelSlice() {
  clearAutoWait();
  autoPending = false;
  autoJob = undefined;
  const http = activeHttp && activeHttp.uiId === session.job ? activeHttp : null;
  http?.stop();
  worker.postMessage({ id: session.job, cancel: true });
  session.job += 1;
  state.busy = false;
  state.progress = 0;
  session.liveProgress = false;
  const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  if (http) void cancelJob(apiBase(), apiToken(), http.jobId).catch(() => undefined);
  else if (tauri) void import("@tauri-apps/api/core").then(({ invoke }) => invoke("cancel_slice"));
  else void fetch(`${apiBase()}/api/cancel`, { method: "POST", headers: authHeaders(apiToken()) }).catch(() => undefined);
  renderChrome();
  session.supportUi?.landed(false);
}

export async function runPaCal() {
  markBusy(true);
  state.error = "";
  renderChrome();
  try {
    const body = {
      firmware: currentRules().firmware,
      start: state.paStart,
      end: state.paEnd,
      step: state.paStep,
      layerHeight: state.layerHeight,
      bandHeight: 2,
      slowMmS: 40,
      fastMmS: 200,
      accel: 3000,
      printer: printer(),
    };
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let result: { gcode: string; bands: typeof state.paBands; error?: string };
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      result = JSON.parse(await invoke<string>("calibrate_pa", { payload: JSON.stringify(body) }));
    } else {
      const res = await fetch(`${apiBase()}/api/calibrate/pa`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(body) });
      result = await res.json();
      if (!res.ok) throw new Error(result.error || `calibration failed (${res.status})`);
    }
    state.paBands = result.bands;
    state.paGcode = result.gcode;
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    renderChrome();
  }
}

export async function runFlowCal() {
  markBusy(true);
  state.error = "";
  renderChrome();
  try {
    const body = {
      start: state.flowStart,
      end: state.flowEnd,
      step: state.flowStep,
      layerHeight: state.layerHeight,
      bandHeight: 5,
      speedMmS: 40,
      printer: printer(),
    };
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let result: { gcode: string; bands: typeof state.flowBands; error?: string };
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      result = JSON.parse(await invoke<string>("calibrate_flow", { payload: JSON.stringify(body) }));
    } else {
      const res = await fetch(`${apiBase()}/api/calibrate/flow`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(body) });
      result = await res.json();
      if (!res.ok) throw new Error(result.error || `calibration failed (${res.status})`);
    }
    state.flowBands = result.bands;
    state.flowGcode = result.gcode;
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    renderChrome();
  }
}

export function applyPareto(index: number) {
  const point = state.pareto[index];
  if (!point) return;
  if (point.toughness <= 0.001) {
    state.blendKind = "single";
    state.strategy = "speed";
  } else if (point.toughness >= 0.999) {
    state.blendKind = "single";
    state.strategy = "toughness";
  } else {
    state.blendKind = "weight";
    state.toughness = point.toughness;
  }
  touch();
}

export async function runPareto() {
  fx.commitModel?.();
  if (!state.mesh) {
    state.error = "Load a mesh before comparing blends.";
    renderChrome();
    return;
  }
  const compared = selectedObject(state.plate);
  if (compared && !prints(compared)) {
    state.error = `${compared.name} is set to Don't print. Select a part that prints to compare blends.`;
    renderChrome();
    return;
  }
  markBusy(true);
  renderChrome();
  try {
    // The engine estimates one object: on a plate, the selected one, alone and in the plate's settings.
    const { objects: _objects, includeSkeleton: _skeleton, printOrder: _order, sequentialClearanceMm: _clearance, sequentialGantryMm: _gantry, partHold: _hold, ...single } = payload() as Record<string, unknown>;
    const body = { ...single, ...ownMesh(), printer: { ...(single.printer as object), filamentDensityGCm3: state.profile.filamentDensityGCm3 }, dataB64: meshBase64() };
    let points: ParetoPoint[];
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      points = JSON.parse(await invoke<string>("pareto_model", { payload: JSON.stringify(body) }));
    } else {
      const res = await fetch(`${apiBase()}/api/pareto`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(body) });
      points = await res.json();
      if (!res.ok) throw new Error((points as { error?: string }).error || "compare failed");
    }
    state.pareto = points;
    state.notice = "";
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    renderChrome();
  }
}
export async function runTempCal() {
  markBusy(true);
  state.error = "";
  renderChrome();
  try {
    const body = {
      start: state.tempStart,
      end: state.tempEnd,
      step: state.tempStep,
      layerHeight: state.layerHeight,
      bandHeight: 5,
      speedMmS: 40,
      printer: printer(),
    };
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let result: { gcode: string; bands: typeof state.tempBands; error?: string };
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      result = JSON.parse(await invoke<string>("calibrate_temp", { payload: JSON.stringify(body) }));
    } else {
      const res = await fetch(`${apiBase()}/api/calibrate/temp`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(body) });
      result = await res.json();
      if (!res.ok) throw new Error(result.error || `calibration failed (${res.status})`);
    }
    state.tempBands = result.bands;
    state.tempGcode = result.gcode;
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    renderChrome();
  }
}

export async function runRetractCal() {
  markBusy(true);
  state.error = "";
  renderChrome();
  try {
    const body = {
      start: state.retractStart,
      end: state.retractEnd,
      step: state.retractStep,
      layerHeight: state.layerHeight,
      bandHeight: 5,
      speedMmS: state.retractOn ? state.retractSpeed : 30,
      printer: printer(),
    };
    const tauri = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let result: { gcode: string; bands: typeof state.retractBands; error?: string };
    if (tauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      result = JSON.parse(await invoke<string>("calibrate_retract", { payload: JSON.stringify(body) }));
    } else {
      const res = await fetch(`${apiBase()}/api/calibrate/retract`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body: JSON.stringify(body) });
      result = await res.json();
      if (!res.ok) throw new Error(result.error || `calibration failed (${res.status})`);
    }
    state.retractBands = result.bands;
    state.retractGcode = result.gcode;
  } catch (err) {
    fail(err);
  } finally {
    state.busy = false;
    renderChrome();
  }
}

Object.assign(fx, { lineWidth, meshFingerprint, currentRecipeKey, currentSliceAction, setButtonLabel, paintSliceButton, paintForceButton, syncAuto, scheduleAuto, payload, printer, runSlice, layerNear, postSlice, parseInWorker, cancelSlice, runPaCal, runFlowCal, runTempCal, runRetractCal, applyPareto, runPareto });
