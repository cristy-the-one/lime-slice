/**
 * Opt-in live mirror. The desktop listens for `lime-bridge` only inside Tauri.
 * The headless MCP server does not import this file.
 */
import { readAssemblies } from "../assembly.ts";
import { bridgeDontPrint, bridgeDontPrintDiffers, bridgeFitChanges, bridgeGlow, bridgeMaterial, bridgeMaterialDiffers, bridgeDrifted, bridgeHasPlateUpdate, bridgeParkNew, bridgePlateKey, bridgeWithPlaces, type BridgeParked, bridgeHistories, bridgeHistoryKept, bridgeIsNew, bridgeHumanChanges, bridgeMerge, bridgeMergeAssemblies, bridgeModelPoseChanges, bridgeNextBaseline, bridgeOverrides, bridgeRest, bridgeSavedRoot, bridgeSettings, bridgeShapeChanges, bridgeSwapLabel, mirrorPlate, parkBridge, releaseBridge, type BridgeHistoryShape, type BridgeHold, type BridgeMessage, type BridgeReplaced, type BridgeSeen, type MirrorObject } from "../bridge.ts";
import type { Mat3 } from "../mesh-place.ts";
import { isIdentity } from "../model-space.ts";
import { placedMeshHash } from "../mesh-place.ts";
import { bridgedObject, emptyPlate, meshSeat, meshTokenOf, mirroredPlate, pinPlateMeshes, prints, setMeshSeat, snapPlate, withDontPrint, type PlateObject } from "../plate.ts";
import { materialWord, readWord, withChoice } from "../looks.ts";
import { isTauri } from "../platform.ts";
import { fnv1aHex } from "../slice-action.ts";
import { pushToast } from "../ui/toasts.ts";
import { applyPlace, place } from "./files.ts";
import { fx } from "./fx.ts";
import { captureEdit, newestEdits, onPlateTouched, pendingTouched, rebaseEdits, rebaseSplit, recordForeignStep, releaseMeshes, undoUserEdit } from "./history.ts";
import { mountBridgeLight } from "./bridge-light.ts";
import { loadModel, modelApi } from "./workspaces.ts";
import { applySelectedToState, syncPlateFromState } from "./plate-sync.ts";
import { markStale, renderChrome, settleTypedField } from "./settings.ts";
import { session, state, STEP_TOLERANCE_DEFAULT } from "./state.ts";
import { partNames } from "../plugin-parts.ts";

const waiting: BridgeMessage[] = [];
let seen: BridgeSeen = { session: "", seq: 0 };
let plateSeen: BridgeSeen = { session: "", seq: 0 };
/** Server objects on this plate. The mirror never removes an object outside this set. */
let owned = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let processing = false;
let lastMissing = "";
let baseline = new Map<string, MirrorObject<null>>();
/** MCP's assemblies as the window last took them, each as JSON by id: what `bridgeMergeAssemblies` compares with. */
let lastAssemblies = new Map<string, string>();
/** The glass flag MCP last sent per part: a window flag that differs from it is the person's. */
const lastGlass = new Map<string, boolean>();
/**
 * Mirrored parts a person changed here (an undo step changed them) since the version both sides last agreed on. Only
 * these count as the person's changes: a difference the window made by itself is put right by the next snapshot.
 */
const touched = new Set<string>();
/**
 * MCP's new parts the window put on free plate space, off the person's parts (`bridgeParkNew`): the plate place MCP sent
 * (`from`, a `bridgePlateKey`) and the offset the window chose. While MCP keeps sending `from` the window keeps its own
 * place; MCP takes it from the receipt (`parked`), and any other place MCP sends (an object_place) is MCP's and applies.
 */
const parked = new Map<string, { from: string; offset: BridgeParked }>();
/** Snapshots already reported as waiting, so the receipt says it once. */
const toldWaiting = new WeakSet<BridgeMessage>();
/** A mesh hash per buffer, so a big part is hashed once and not on every message. */
/** Each mesh's hash by its token, which a copy for undo keeps: the one MCP sent it under, else its own. */
const hashes = new Map<string, string>();
let refreshHumanContext: (() => void) | undefined;
const activity = new Map<string, { tool: string; object?: string; timer: ReturnType<typeof setTimeout> }>();

function syncBridgeBusy() {
  const busy = activity.size > 0 || processing || waiting.length > 0;
  if (busy === session.bridgeBusy) return;
  session.bridgeBusy = busy;
  fx.syncAuto();
}

function showActivity(): void {
  const element = document.querySelector<HTMLElement>("#tandemActivity");
  if (!element) return;
  const current = [...activity.values()].at(-1);
  element.hidden = !current;
  element.textContent = current ? `Assistant: ${current.tool.replaceAll("_", " ")}${current.object ? ` · ${current.object}` : ""}` : "";
}

function receiveActivity(value: NonNullable<BridgeMessage["activity"]>): void {
  if (typeof value.id !== "string" || value.id.length > 100) return;
  if (value.phase === "end") {
    const old = activity.get(value.id);
    if (old) clearTimeout(old.timer);
    activity.delete(value.id);
    syncBridgeBusy();
    showActivity();
  } else if (value.phase === "start" && typeof value.tool === "string" && !activity.has(value.id)) {
    if (activity.size >= 64) return;
    // Expire a lost end message. Names are text, never markup.
    const timer = setTimeout(() => { activity.delete(value.id); syncBridgeBusy(); showActivity(); }, 120_000);
    activity.set(value.id, { tool: value.tool.slice(0, 80), ...(typeof value.object === "string" ? { object: value.object.slice(0, 120) } : {}), timer });
    syncBridgeBusy();
    setTimeout(() => { if (activity.has(value.id)) showActivity(); }, 250);
  }
}

function hashOf(bytes: ArrayBuffer): string {
  const token = meshTokenOf(bytes);
  let hash = hashes.get(token);
  if (!hash) {
    hash = placedMeshHash(fnv1aHex(new Uint8Array(bytes)), meshSeat(bytes));
    hashes.set(token, hash);
  }
  return hash;
}

/**
 * A number field a person typed into and has not committed yet. A snapshot waits for it, as it waits for a drag: re-rendering
 * the panel under it would commit the typed value to whatever part the snapshot selected (found 2026-11-09, where a
 * duplicate MCP had just selected took the person's half-typed X).
 */
let typing: HTMLElement | null = null;

/** Why a snapshot waits now: a gesture, or a typed value not yet committed. Empty when it can apply. */
function busyHere(): string {
  if (typing && !typing.isConnected) typing = null;
  return state.poseHud || (typing ? "typing" : "");
}

/**
 * Why the queued snapshots wait, as a receipt names it (`gesture`, `typing`, `model-edit`), or empty when they can apply.
 * A Model edit in progress holds back only a snapshot that changes that part's shape: a tool open on it, a step running.
 */
function waitReason(): "" | "gesture" | "typing" | "model-edit" {
  const busy = busyHere();
  if (busy) return busy === "typing" ? "typing" : "gesture";
  const editing = modelApi()?.modelEditingPart();
  if (!editing || waiting.length === 0) return "";
  const current = desktopRows();
  return waiting.some((message) => bridgeShapeChanges(current, message, seen, owned).includes(editing)) ? "model-edit" : "";
}

function watchTyping(): void {
  document.addEventListener("input", (ev) => {
    const target = ev.target;
    // Number fields set poses, sizes and settings; a search box left focused must not hold the mirror up.
    if (ev.isTrusted && target instanceof HTMLInputElement && target.type === "number") typing = target;
  }, true);
  const done = (ev: Event) => {
    if (ev.target !== typing) return;
    typing = null;
    // After the change lands on the part it was typed for: the app's own handlers run first.
    if (waiting.length) setTimeout(() => void flush(), 0);
  };
  document.addEventListener("change", done, true);
  document.addEventListener("focusout", done, true);
}

/**
 * The recipe run of MCP's whose snapshots come now: the parts that stood here before it, and its undo step once it has
 * one. A run is one step, however many snapshots it takes: a step for each filled the undo list (40 steps) with its own
 * and pushed the person's out (found 2026-12-25). A part the run made is not in that step: there is no earlier version of it.
 */
let run: { id: string; had: ReadonlySet<string>; step: unknown } | null = null;

/** Set while the window rests after a snapshot (`bridgeRest`): it takes no other until then, and clicks get their turn. */
let resting: ReturnType<typeof setTimeout> | undefined;

/**
 * Show a message at once when the window is free. Those that come while it rests are folded into one, so a click made
 * meanwhile is answered between two snapshots, not after all of them.
 */
function applyMessage(message: BridgeMessage): void {
  waiting.splice(0, waiting.length, ...parkBridge(waiting, message));
  void flush();
}

type Outcome = "applied" | "diverged" | "conflict" | "missing" | "failed" | "stale" | "waiting";

/**
 * What the window did with a snapshot. `replaced` names the parts where MCP's version replaced the window's own (kept as
 * one undo step); `waiting` says it waits for the person (`reason`), and its outcome follows under the same number.
 */
function receipt(message: BridgeMessage, outcome: Outcome, extra: { held?: readonly BridgeHold[]; replaced?: readonly BridgeReplaced[]; reason?: string; parked?: readonly { object: string; name: string; offset: BridgeParked }[] } = {}): void {
  if (!message.session || typeof message.seq !== "number" || !bridgeHasPlateUpdate(message)) return;
  const held = (extra.held ?? []).slice(0, 20).map((row) => ({ object: row.object, name: row.name, kind: row.kind }));
  const replaced = (extra.replaced ?? []).slice(0, 20).map((row) => ({ object: row.object, name: row.name, kind: row.kind }));
  const parkedRows = (extra.parked ?? []).slice(0, 20).map((row) => ({ object: row.object, name: row.name, offset: { ...row.offset } }));
  // The snapshots folded into this one are answered with it. The server waits for each by its number.
  for (const seq of message.folded ?? []) receipt({ ...message, seq, folded: undefined }, outcome, extra);
  const args = { session: message.session, seq: message.seq, outcome, ...(held.length ? { held } : {}), ...(replaced.length ? { replaced } : {}), ...(extra.reason ? { reason: extra.reason } : {}), ...(parkedRows.length ? { parked: parkedRows } : {}) };
  void import("@tauri-apps/api/core").then(({ invoke }) => invoke("bridge_receipt", args)).catch(() => {});
}

async function flush(): Promise<void> {
  if (processing || resting !== undefined) return;
  processing = true;
  // Reads such as plate_list also interrupt the quiet period. They leave any running slice alone.
  if (waiting.some(bridgeHasPlateUpdate)) syncBridgeBusy();
  else fx.syncAuto();
  try {
  // Load before taking messages out of the queue: the document or a gesture can change while loading.
  if (waiting.some((message) => message.modelHistories && bridgeHasPlateUpdate(message))) await loadModel();
  const reason = waitReason();
  const released = releaseBridge(waiting, reason);
  waiting.splice(0, waiting.length, ...released.waiting);
  // Tell MCP once that its change waits for the person, so its reply can say so rather than "pending".
  for (const message of waiting) {
    if (toldWaiting.has(message) || !reason) continue;
    toldWaiting.add(message);
    receipt(message, "waiting", { reason });
  }
  const began = performance.now();
  for (const message of released.ready) {
    try {
      apply(message);
    } catch (err) {
      receipt(message, "failed");
      // A mirror never stops the window. Say what went wrong, so it is not a silent empty plate.
      pushToast(`The MCP mirror could not be shown: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  }
  const rest = released.ready.length ? bridgeRest(performance.now() - began) : 0;
  if (rest > 0) {
    resting = setTimeout(() => {
      resting = undefined;
      if (waiting.length) void flush();
    }, rest);
  }
  if (waiting.length > 0 && timer === undefined) {
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, 200);
  }
  } catch (err) {
    for (const message of waiting.splice(0)) receipt(message, "failed");
    pushToast(`The MCP mirror could not load Model: ${err instanceof Error ? err.message : String(err)}`, "error");
  } finally {
    processing = false;
    syncBridgeBusy();
    if (waiting.length && !waitReason() && timer === undefined) void flush();
  }
}

/** The desktop plate as the mirror compares it. */
function desktopRows(): MirrorObject<PlateObject>[] {
  return state.plate.objects.map((obj) => ({
    id: obj.id,
    name: obj.name,
    scalePercent: obj.partScale * 100,
    centered: obj.centered,
    offset: { ...obj.offset },
    orient: [...obj.orient] as Mat3,
    meshHash: hashOf(obj.bytes),
    dontPrint: !prints(obj),
    material: materialWord(obj),
    glow: obj.glow ?? 0,
    extra: obj,
  }));
}

/** Parts a person changed: the recorded steps and the gesture still open. */
function humanTouched(): Set<string> {
  const ids = new Set(touched);
  for (const id of pendingTouched()) ids.add(id);
  return ids;
}

/** The Model history MCP last sent for each part and the window took: what the window holds until a person edits it. */
const sentHistories = new Map<string, BridgeHistoryShape>();

function sentHistory(message: BridgeMessage, id: string): BridgeHistoryShape | null {
  const saved = message.modelHistories?.[id]?.tree;
  return saved ? { root: bridgeSavedRoot(saved), nodes: saved.nodes, committed: saved.committed } : null;
}

/**
 * Whether MCP's incoming history for `id` loses nothing of the window's (`bridgeHistoryKept`). Null when either is
 * unknown, as when MCP sent no history for the part.
 */
function historyBehind(message: BridgeMessage, id: string): boolean | null {
  return bridgeHistoryKept(modelApi()?.bridgeHistoryOf(id) ?? null, sentHistory(message, id), sentHistories.get(id) ?? null);
}

/** What the person sees after a swap: what MCP did, what of theirs it replaced, and Undo right there. */
function sayReplaced(label: string, replaced: readonly BridgeReplaced[]): void {
  const step = newestEdits().undo;
  const mine = replaced.filter((row) => row.kind !== "model-history").map((row) => row.name);
  const history = replaced.filter((row) => row.kind === "model-history").map((row) => row.name);
  const said = [
    mine.length ? `It replaced your changes to ${partNames(mine)}.` : "",
    history.length ? `It replaced the window's own Model history of ${partNames(history)}.` : "",
  ].filter(Boolean).join(" ");
  pushToast(`${label}.${said ? ` ${said}` : ""} Undo puts the window's version back.`, "info", {
    label: "Undo",
    run: () => {
      // Only while that step is still the newest: an Undo button must never take back a later edit of the person's.
      if (newestEdits().undo !== step) return;
      undoUserEdit();
      modelApi()?.followSelection();
    },
  });
}

/** MCP's animations join the project's own, by name: Pose lists them, and a save keeps them. The ones kept here stay. */
function takeAnimations(message: BridgeMessage): void {
  const sent = message.animations;
  if (!sent || typeof sent !== "object" || Array.isArray(sent)) return;
  const prior = session.mcpModel?.animations, next = { ...(prior && typeof prior === "object" ? prior : {}), ...sent };
  if (JSON.stringify(next) === JSON.stringify(prior ?? {})) return;
  // In place: another record would read as another project, and Pose would forget the values typed for its animations.
  session.mcpModel = Object.assign(session.mcpModel ?? {}, { animations: next });
  fx.syncPose?.();
}

/** Forget a person's change once the desktop and the shared version agree on that part again. */
function pruneTouched(current: readonly MirrorObject<PlateObject>[]): void {
  const here = new Map(current.map((row) => [row.id, row]));
  for (const id of touched) {
    const before = baseline.get(id);
    const now = here.get(id);
    if (!before || (now && samePose(now, { ...before, extra: now.extra }) && now.meshHash === before.meshHash && !bridgeDontPrintDiffers(now, before) && !bridgeMaterialDiffers(now, before))) touched.delete(id);
  }
}

/**
 * Apply one snapshot to the window's data, where the person is: their stage, selection, open tool and panel, camera and
 * any edit in progress stay as they are, and the view they are in redraws in place (Pose: the assembly and poses;
 * Model: the open part when it is the one that changed; Prepare: the plate; Preview and G-code: the slice is stale).
 * Found 2026-12-02 on 7.10.1: each mirrored solid_new or model_place took a person posing in Pose to Prepare and
 * selected MCP's part (the window's own Add does both: that is navigation, not data).
 */
function apply(raw: BridgeMessage): void {
  const settings = bridgeSettings(raw);
  // The window's own places for MCP's new parts it parked, while MCP still sends the place they were parked from.
  const sameSession = (raw.session ?? "") === seen.session;
  const keepParked = new Map<string, BridgeParked>();
  if (sameSession && bridgeHasPlateUpdate(raw)) {
    for (const row of raw.plate ?? []) {
      const entry = parked.get(row.object);
      if (entry && bridgePlateKey(row) === entry.from) keepParked.set(row.object, entry.offset);
    }
  }
  let message = bridgeWithPlaces(raw, keepParked);
  if (settings) assignSettings(settings);
  takeAnimations(raw);
  // A focused Place field's text is the person's, for the part selected now: it lands there before the snapshot, and is
  // not stored again by the rebuild after it, on the part the snapshot selects or over the pose it sets (bug A, 2026-11-09).
  if (bridgeHasPlateUpdate(message) && bridgeIsNew(seen, message)) settleTypedField();
  // The selected object's live pose is the plate's before the mirror compares against it.
  syncPlateFromState();
  // MCP's changes are not the person's unsaved work: MCP holds them (and saves them before it asks this window to open
  // its file), so a snapshot leaves the unsaved-changes flag as it was. Only the person's own edits ask to discard.
  const dirty = session.projectDirty;
  const current = desktopRows();
  const human = humanTouched();
  // MCP's version of every part applies (wave 8: live, every time, never held back). What it overwrites here, a Model
  // history or the person's own edits, becomes one named undo step, and the receipt names what was the person's.
  const { swaps: overwritten, replaced: overridden } = bridgeOverrides(current, message, seen, baseline, owned, { hasModel: (row) => !!row.extra?.modelTree, touched: human, historyBehind: (id) => historyBehind(message, id) });
  if (bridgeHasPlateUpdate(raw)) run = !raw.run ? null : run?.id === raw.run ? run : { id: raw.run, had: new Set(current.map((row) => row.id)), step: null };
  const swaps = run ? overwritten.filter((id) => run!.had.has(id)) : overwritten;
  const merged = bridgeMerge(current, message, seen, baseline, [], human);
  const result = mirrorPlate(current, merged.message, seen, owned);
  // MCP placed its new parts as if its plate were the window's: one dropped on the person's parts goes to free plate
  // space, as the window's own Add places a part, and the receipt tells MCP where (`parked`).
  const newlyParked = result.applied && bridgeHasPlateUpdate(raw) ? parkNew(result.plate, result.owned, raw) : new Map<string, BridgeParked>();
  if (newlyParked.size) {
    result.plate = result.plate.map((row) => {
      const offset = newlyParked.get(row.id);
      return offset ? { ...row, centered: false, offset: { ...offset } } : row;
    });
    message = bridgeWithPlaces(message, newlyParked);
  }
  // An assembly edit from MCP (model_place, model_params, assembly_link): the places it changed in Model's shared space,
  // and its assemblies when they are not the window's. MCP's version applies, as every other change of MCP's does.
  const fresh = result.applied && bridgeHasPlateUpdate(message);
  const posed = new Set(fresh ? bridgeModelPoseChanges(message, baseline).filter((id) => movesHere(result.plate.find((row) => row.id === id))) : []);
  const nameOf = (id: string) => result.plate.find((row) => row.id === id)?.name ?? id;
  // A place the person changed here since MCP's last (a Pose drag) that MCP now changes: MCP's applies, theirs is the undo
  // step and the receipt names it, as for a pose on the plate both changed.
  const posedSwaps = [...posed].filter((id) => placeChangedHere(result.plate.find((row) => row.id === id), baseline.get(id)));
  // Read as a project file's assemblies are: a member that is not on the plate is dropped, a bad row refused. Merged by
  // assembly (`bridgeMergeAssemblies`): the person's own assemblies are kept, MCP's changed ones applied.
  const parts = result.plate.map((row) => ({ id: row.id, modelPose: row.model?.pose ?? row.extra?.modelPose }));
  const incoming = fresh && Array.isArray(message.assemblies) ? readAssemblies(message.assemblies, parts) : null;
  // A new server process (its own numbering) has sent the window nothing yet: what an old one sent is the desktop's now.
  const sameServer = (message.session ?? "") === seen.session;
  if (!sameServer) {
    lastAssemblies = new Map();
    lastGlass.clear();
    parked.clear();
  }
  const previousAssemblies = lastAssemblies;
  const assemblyMerge = incoming ? bridgeMergeAssemblies(readAssemblies(session.assemblies, parts), incoming, lastAssemblies, result.owned) : null;
  const assembliesChanged = !!assemblyMerge?.changed;
  const assembliesSwapped = (assemblyMerge?.replaced.length ?? 0) > 0;
  const leftOut = fresh ? (message.leftOut ?? []).filter((row) => row && typeof row.name === "string").slice(0, 20) : [];
  // See-through in Pose (model_place {glass}): MCP's word when it sends one; an older server sends none.
  const glassOf = new Map(fresh ? (message.plate ?? []).filter((row) => typeof row.glass === "boolean").map((row) => [row.object, row.glass === true]) : []);
  const glassMoved = result.plate.filter((row) => row.extra && glassOf.has(row.id) && (row.extra.glass === true) !== glassOf.get(row.id)).map((row) => row.id);
  const glassChanged = glassMoved.length > 0 || result.plate.some((row) => !row.extra && glassOf.get(row.id) === true);
  // A glass flag the person set here, which MCP's now changes: the same, one undo step and named.
  const glassSwaps = glassMoved.filter((id) => lastGlass.has(id) && lastGlass.get(id) !== (result.plate.find((row) => row.id === id)?.extra?.glass === true));
  // A part's colour (model_place {colour}): MCP's word when it sends one, as glass is; "" is none.
  const colorOf = new Map(fresh ? (message.plate ?? []).filter((row) => typeof row.color === "string").map((row) => [row.object, row.color || null]) : []);
  const colorMoved = result.plate.filter((row) => row.extra && colorOf.has(row.id) && (row.extra.color ?? null) !== colorOf.get(row.id)).map((row) => row.id);
  const colorChanged = colorMoved.length > 0 || result.plate.some((row) => !row.extra && !!colorOf.get(row.id));
  // Don't print (object_place {dontPrint}): taken where MCP changed it, so there is never a person's choice to replace.
  const dontPrintOf = fresh ? bridgeDontPrint(message, current, sameServer ? baseline : null) : new Map<string, boolean>();
  // What a part is made of (object_place {material}): the same.
  const materialOf = fresh ? bridgeMaterial(message, current, sameServer ? baseline : null) : new Map<string, string | number>();
  const glowOf = fresh ? bridgeGlow(message, current, sameServer ? baseline : null) : new Map<string, number>();
  const placeSwaps = [...new Set([...posedSwaps, ...glassSwaps])];
  const replaced: BridgeReplaced[] = [
    ...overridden,
    ...placeSwaps.filter((id) => !overridden.some((row) => row.object === id)).map((id) => ({ object: id, name: nameOf(id), kind: "human-edits" as const })),
    ...(assemblyMerge?.replaced ?? []),
  ];
  if (result.missing) {
    // Say it once per gap. Telling the listener this window is new makes the server send every mesh again.
    if (lastMissing !== `${message.session}:${message.seq}`) pushToast(result.missing, "info");
    lastMissing = `${message.session}:${message.seq}`;
    void announce();
    receipt(message, "missing");
    return;
  }
  if (leftOut.length) {
    // MCP changed parts this snapshot could not carry: the window keeps its last version of each, and says so once.
    const names = leftOut.map((row) => row.name.slice(0, 80));
    pushToast(`Tandem: ${names.length === 1 ? names[0] : `${names.length} parts`} from MCP did not arrive (${leftOut.some((row) => row.why === "too-large") ? "too large to send live" : "no shape yet"}); the window shows ${names.length === 1 ? "its" : "their"} last version. The slice is stale.`, "info");
  }
  const accept = () => {
    if (result.applied && (message.session ?? "") !== seen.session) {
      // A new server process numbers its objects again: nothing it sends is a part a person changed.
      touched.clear();
    }
    seen = result.seen;
    owned = result.owned;
    if (result.applied && bridgeHasPlateUpdate(message)) {
      baseline = bridgeNextBaseline(message, baseline, []);
      for (const [id, glass] of glassOf) lastGlass.set(id, glass);
      // A parked part MCP now sends at another place (it took the window's, or moved it itself) is MCP's again.
      for (const id of [...parked.keys()]) if (!keepParked.has(id)) parked.delete(id);
      for (const [id, offset] of newlyParked) {
        const sent = raw.plate?.find((row) => row.object === id);
        if (sent) parked.set(id, { from: bridgePlateKey(sent), offset });
      }
      if (incoming) lastAssemblies = new Map(incoming.map((row) => [row.id, JSON.stringify(row)]));
      plateSeen = result.seen;
      // A swapped part is MCP's now; the person's change to it lives on as the undo step.
      for (const id of [...swaps, ...placeSwaps]) touched.delete(id);
      pruneTouched(desktopRows());
    }
    if (result.applied) refreshHumanContext?.();
    const parkedRows = [...newlyParked].map(([id, offset]) => ({ object: id, name: nameOf(id), offset }));
    receipt(message, !result.applied ? "stale" : merged.diverged ? "diverged" : "applied", { replaced: result.applied ? replaced : [], parked: result.applied ? parkedRows : [] });
  };
  // The window as it stands, for the undo step a swap makes: taken before anything below changes it.
  const newest = newestEdits(), inRun = !!run?.step && newest.undo === run.step && !newest.pending;
  const before = result.applied && !inRun && (swaps.length || placeSwaps.length || assembliesSwapped) ? captureEdit() : null;
  const plateChanged = result.plate.length !== current.length || posed.size > 0 || assembliesChanged || glassChanged || colorChanged || glowOf.size > 0 || dontPrintOf.size > 0 || materialOf.size > 0 || result.plate.some((obj, at) => obj.mesh || obj.extra !== current[at]?.extra || !samePose(obj, current[at]));
  if (!plateChanged) {
    if (settings || leftOut.length) {
      markStale();
      renderChrome();
    }
    accept();
    return;
  }
  const objects = result.plate.map((row) => {
    const taken = toPlateObject(row, posed);
    const off = dontPrintOf.get(row.id);
    const switched = off === undefined ? taken : withDontPrint(taken, off);
    const object = materialOf.has(row.id) ? withChoice(switched, readWord(materialOf.get(row.id) || "") ?? null) : switched;
    const glass = glassOf.get(row.id);
    const color = colorOf.get(row.id);
    const glassSame = glass === undefined || (object.glass === true) === glass;
    const colorSame = color === undefined || (object.color ?? null) === color;
    const glow = glowOf.get(row.id);
    if (glassSame && colorSame && glow === undefined) return object;
    const next = { ...object };
    if (glow) next.glow = glow;
    else if (glow === 0) delete next.glow;
    if (!glassSame) {
      if (glass) next.glass = true;
      else delete next.glass;
    }
    if (!colorSame) {
      if (color) next.color = color;
      else delete next.color;
    }
    return next;
  });
  // A history comes with a new part and with every new shape of a part: MCP's shape and MCP's history together, over the
  // window's own (kept by the undo step below). A pose-only change keeps the window's history.
  const had = new Set(current.map((row) => row.id));
  const reshaped = new Set(result.plate.filter((row) => row.mesh || !had.has(row.id)).map((row) => row.id));
  const { trees: incomingTrees, tools: incomingTools, refused } = bridgeHistories(message, reshaped);
  for (const object of objects) {
    const taken = incomingTrees.get(object.id);
    if (!taken) continue;
    sentHistories.set(object.id, sentHistory(message, object.id)!);
    if (taken.brep) object.brep = taken.brep;
  }
  if (refused.length) {
    const names = refused.map(nameOf);
    pushToast(`Tandem showed ${names.length === 1 ? `${names[0]} as a mesh; its` : `${names.length} parts as meshes (${partNames(names)}); their`} split or unreadable Model history was not imported.`, "info");
  }
  if (objects.length === 0) {
    state.plate = emptyPlate();
    state.mesh = null;
    state.sourcePos = null;
  } else {
    // The person's selection stays, none included; only when it is gone (MCP removed that part, or the window was
    // empty) does the window pick one, as it does after any removal.
    const kept = state.plate.selectedId;
    state.plate = mirroredPlate(objects, kept);
    if (kept === null && current.length > 0) state.plate = { ...state.plate, selectedId: null };
    if (incomingTrees.size && modelApi()) modelApi()!.adoptBridgeTrees(new Map([...incomingTrees].map(([id, { tree }]) => [id, tree])), incomingTools);
    applySelectedToState(state.plate);
  }
  if (assemblyMerge?.changed) session.assemblies = assemblyMerge.assemblies;
  let label = "";
  if (before) {
    // One named step, before the trees are released, so the window's own trees stay reachable from it.
    const names = [...new Set([...swaps, ...placeSwaps])].map((id) => result.plate.find((row) => row.id === id)?.name ?? current.find((row) => row.id === id)?.name ?? id);
    label = bridgeSwapLabel(message, [...names, ...(assemblyMerge?.replaced ?? []).map((row) => row.name)]);
    recordForeignStep(before, label);
    if (run) run.step = newestEdits().undo;
    // In Model on a swapped part, Model's Undo takes this step too, back to the window's tree.
    const open = state.plate.selectedId;
    if (open && swaps.includes(open) && state.plate.objects.some((obj) => obj.id === open && obj.modelTree)) modelApi()?.noteBridgeSwap(open);
  }
  modelApi()?.releaseModelTrees();
  // Redraw where the person is: "transform", not "load", which frames the camera on the selection and resets a split
  // plane, as opening a file does. A window that had no parts has no view to keep: its first parts are framed. The panel
  // is drawn once, at the end.
  const split = state.atMm;
  applyPlace(false, current.length === 0 ? "load" : "transform");
  rebaseSplit(split, state.atMm);
  markStale();
  // The stage is the person's. The one exception is a window with nothing on it, on a stage that shows a slice: there
  // is no slice and no work to leave, so the first parts show on the plate, as an opened file's do.
  if (current.length === 0 && objects.length > 0 && (state.stage === "preview" || state.stage === "gcode")) fx.setStage("prepare");
  modelApi()?.followSelection();
  keepWrittenPoses(result.plate, result.owned);
  session.projectDirty = dirty;
  // MCP's places, glass, Don't print, materials and assemblies are no step of the person's: every kept step takes them, as it takes MCP's parts
  // and moves. What a snapshot replaced of the person's is the exception: its undo step brings that back, so neither it
  // nor, when assemblies were replaced, any place MCP changed is written into the steps.
  const kept = new Set([...swaps, ...placeSwaps, ...(assembliesSwapped ? posed : [])]);
  const stepAssemblies = incoming && assembliesChanged && !assembliesSwapped
    ? (old: unknown[]) => bridgeMergeAssemblies(readAssemblies(old, parts), incoming, previousAssemblies, result.owned).assemblies
    : undefined;
  rebaseOnto(current, kept, new Set([...posed, ...glassMoved, ...colorMoved].filter((id) => !kept.has(id))), stepAssemblies, new Set(dontPrintOf.keys()), new Set(materialOf.keys()), new Set(glowOf.keys()));
  // Every step has what it needs of MCP's change now: the shapes it replaced for good can go.
  releaseMeshes();
  renderChrome();
  accept();
  if (label) sayReplaced(label, replaced);
}

/**
 * The window's places for the parts of a snapshot new to it that MCP made on its default spot (`placedByDefault`) and
 * dropped on the person's parts (`bridgeParkNew`), on the window's own bed.
 */
function parkNew(rows: readonly MirrorObject<PlateObject>[], mine: ReadonlySet<string>, message: BridgeMessage): Map<string, BridgeParked> {
  // Only a part MCP just made on its default spot: a saved layout, a resend, a duplicate or a redo keeps MCP's place.
  const byDefault = new Set((message.plate ?? []).filter((row) => row.placedByDefault === true).map((row) => row.object));
  const fresh = new Set(rows.filter((row) => !row.extra && row.mesh && mine.has(row.id) && byDefault.has(row.id)).map((row) => row.id));
  const theirs = new Set(rows.filter((row) => !mine.has(row.id)).map((row) => row.id));
  if (fresh.size === 0 || theirs.size === 0) return new Map();
  const parts = rows.flatMap((row) => {
    const sourcePos = row.mesh?.source ?? row.extra?.sourcePos;
    return sourcePos ? [{ id: row.id, sourcePos, orient: row.orient, partScale: row.scalePercent / 100, centered: row.centered, offset: row.offset }] : [];
  });
  return bridgeParkNew(parts, fresh, theirs, state.profile.bedX, state.profile.bedY);
}

/** Whether the window's place for this part is not the one MCP last sent: the person moved it here since. */
function placeChangedHere(row: MirrorObject<PlateObject> | undefined, before: MirrorObject<null> | undefined): boolean {
  const was = before?.model;
  if (!row?.extra || !was) return false;
  const here = row.extra.modelPose;
  if ((row.extra.frame === "part") !== (was.frame === "part")) return true;
  if (!here) return !isIdentity(was.pose);
  return here.m.some((value, at) => value !== was.pose.m[at]) || here.t.some((value, at) => value !== was.pose.t[at]);
}

/** Whether MCP's place for this row is not the one the window draws it at now. */
function movesHere(row: MirrorObject<PlateObject> | undefined): boolean {
  if (!row?.model || !row.extra) return false;
  const here = row.extra.modelPose;
  const want = row.model.pose;
  if ((row.extra.frame === "part") !== (row.model.frame === "part")) return true;
  if (!here) return !isIdentity(want);
  return here.m.some((value, at) => value !== want.m[at]) || here.t.some((value, at) => value !== want.t[at]);
}

/**
 * What this snapshot changed in the window is MCP's, not a step of the person's: their Undo history takes it as given, so
 * Undo takes back only their own edits and never MCP's parts or moves. The parts in `swapped` are the exception: the
 * snapshot's own undo step puts the window's version of them back, so no step takes MCP's version of them as given.
 */
function rebaseOnto(before: readonly MirrorObject<PlateObject>[], swapped: ReadonlySet<string> = new Set(), posed: ReadonlySet<string> = new Set(), assemblies?: (old: unknown[]) => unknown[], switched: ReadonlySet<string> = new Set(), weighed: ReadonlySet<string> = new Set(), lit: ReadonlySet<string> = new Set()): void {
  const was = new Map(before.map((row) => [row.id, row]));
  const now = desktopRows();
  const ids = new Set(now.filter((row) => {
    const old = was.get(row.id);
    return !swapped.has(row.id) && (!old || old.meshHash !== row.meshHash || !samePose(row, old) || posed.has(row.id) || switched.has(row.id) || weighed.has(row.id) || lit.has(row.id));
  }).map((row) => row.id));
  const removed = new Set(before.filter((row) => !swapped.has(row.id) && !now.some((item) => item.id === row.id)).map((row) => row.id));
  if (ids.size === 0 && removed.size === 0 && !assemblies) return;
  const plate = { ...state.plate, objects: state.plate.objects.filter((obj) => ids.has(obj.id)) };
  const pins = new Map(pinPlateMeshes(plate).map((pin) => [pin.id, pin]));
  rebaseEdits(new Map(snapPlate(plate).objects.map((row) => [row.id, { row, pin: pins.get(row.id)! }])), removed, { posed, switched, weighed, lit, ...(assemblies ? { assemblies } : {}) });
}

/**
 * The mirror wrote these poses; nothing the window runs after it may turn or move a mirrored part by itself. A part that
 * moved anyway is put back, so the person never sees a pose neither side chose and it is never reported as theirs.
 */
function keepWrittenPoses(written: readonly MirrorObject<PlateObject>[], mirrored: ReadonlySet<string>): void {
  syncPlateFromState();
  const drifted = new Set(bridgeDrifted(written, desktopRows(), mirrored));
  if (drifted.size === 0) return;
  const wanted = new Map(written.map((row) => [row.id, row]));
  console.warn(`Tandem: the window moved ${[...drifted].join(", ")} while showing an MCP snapshot; the snapshot's pose was put back.`);
  state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => {
    const row = drifted.has(obj.id) ? wanted.get(obj.id) : undefined;
    return row ? { ...obj, name: row.name, orient: [...row.orient] as Mat3, partScale: row.scalePercent / 100, centered: row.centered, offset: { ...row.offset } } : obj;
  }) };
  applySelectedToState(state.plate);
  place("load");
}

function samePose(next: MirrorObject<PlateObject>, before: MirrorObject<PlateObject> | undefined): boolean {
  if (!before || before.id !== next.id || before.name !== next.name) return false;
  if (before.scalePercent !== next.scalePercent || before.centered !== next.centered) return false;
  if (before.offset.x !== next.offset.x || before.offset.y !== next.offset.y || before.offset.z !== next.offset.z) return false;
  return before.orient.every((value, at) => value === next.orient[at]);
}

/** A mirrored row as the desktop's plate object. A new mesh drops the desktop's own solid and Model history for it. */
function toPlateObject(row: MirrorObject<PlateObject>, posed: ReadonlySet<string> = new Set()): PlateObject {
  const pose = {
    name: row.name,
    orient: [...row.orient] as Mat3,
    partScale: row.scalePercent / 100,
    centered: row.centered,
    offset: { ...row.offset },
  };
  // `mirrorPlate` sends a mesh with every row the desktop did not have, so a row without one has `extra`. Its place in
  // Model's shared space is MCP's when MCP changed it (an assembly edit), else the window's.
  if (!row.mesh) return posed.has(row.id) ? withModelPlace({ ...row.extra!, ...pose }, row) : { ...row.extra!, ...pose };
  const bytes = row.mesh.bytes.buffer.slice(row.mesh.bytes.byteOffset, row.mesh.bytes.byteOffset + row.mesh.bytes.byteLength) as ArrayBuffer;
  hashes.set(meshTokenOf(bytes), row.meshHash);
  if (row.mesh.seatMm !== undefined) setMeshSeat(bytes, row.mesh.seatMm);
  const incoming = {
    name: row.name,
    fileName: row.mesh.fileName,
    bytes,
    sourcePos: row.mesh.source,
    stepTolerance: row.extra?.stepTolerance ?? STEP_TOLERANCE_DEFAULT,
  };
  if (!row.extra) return withModelPlace({ ...bridgedObject(row.id, row.name, incoming), ...pose }, row);
  const next: PlateObject = { ...row.extra, ...pose, fileName: incoming.fileName, bytes, sourcePos: incoming.sourcePos };
  delete next.brep;
  delete next.modelTree;
  delete next.workplane;
  return withModelPlace(next, row);
}

/**
 * Where a part with a new mesh stands in Model's shared space: the server's place for it when the server sent one,
 * else the place the window has. A new shape of a part is the same part in the same assembly, so its place is never
 * dropped: without it the part reads as standing at the origin (`modelPoseOf`), and in Pose and the assembled view an
 * edited part fell out of its assembly while the others stayed. The plate does not read this pose.
 */
function withModelPlace(object: PlateObject, row: MirrorObject<PlateObject>): PlateObject {
  if (!row.model) return object;
  const next = { ...object };
  if (isIdentity(row.model.pose)) delete next.modelPose;
  else next.modelPose = row.model.pose;
  if (row.model.frame === "part") next.frame = "part";
  else delete next.frame;
  return next;
}

function assignSettings(settings: NonNullable<ReturnType<typeof bridgeSettings>>): void {
  if (typeof settings.layerHeight === "number") state.layerHeight = settings.layerHeight;
  if (typeof settings.supports === "boolean") state.supports = settings.supports;
  if (settings.blendKind === "single" || settings.blendKind === "weight" || settings.blendKind === "byLayer" || settings.blendKind === "byRegion") state.blendKind = settings.blendKind;
  if (settings.strategy === "speed" || settings.strategy === "toughness") state.strategy = settings.strategy;
  if (typeof settings.toughness === "number") state.toughness = settings.toughness;
}

/** Tell the listener this page is new, so the server's next message carries every mesh. */
async function announce(): Promise<void> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("bridge_ready");
    refreshHumanContext?.();
  } catch {
    // The bridge is off, or this build has no listener: nothing to announce.
  }
}

/** Drop the mirrored plate so a new document does not keep the previous MCP session. */
export function resetBridgeMirror(): void {
  waiting.splice(0, waiting.length);
  seen = { session: "", seq: 0 };
  plateSeen = { session: "", seq: 0 };
  owned = new Set();
  lastMissing = "";
  baseline.clear();
  lastAssemblies = new Map();
  lastGlass.clear();
  parked.clear();
  touched.clear();
  for (const item of activity.values()) clearTimeout(item.timer);
  activity.clear();
  syncBridgeBusy();
  showActivity();
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  if (resting !== undefined) clearTimeout(resting);
  resting = undefined;
  run = null;
  void announce();
}

export function mountBridge(): void {
  if (!isTauri()) return;
  fx.resetBridgeMirror = resetBridgeMirror;
  let contextTimer: ReturnType<typeof setTimeout> | undefined;
  let lastContext = "";
  const publishContext = () => {
    if (contextTimer !== undefined) clearTimeout(contextTimer);
    contextTimer = setTimeout(() => {
      syncPlateFromState();
      const selected = state.plate.objects.find((item) => item.id === state.plate.selectedId);
      const focused = document.activeElement;
      const rows = desktopRows().filter((row) => baseline.has(row.id));
      const human = humanTouched();
      // Only a person's changes are theirs to report; a pose the window drifted to by itself is not.
      const changes = bridgeHumanChanges(rows, baseline, human);
      // Nothing is held back any more: MCP's version always applies, and the window's is an undo step (wave 8).
      const context = { stage: state.stage, selected: selected?.name ?? null, gesture: !!state.poseHud, editing: focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement || (focused instanceof HTMLElement && focused.isContentEditable), conflict: null, conflicts: [], mirrorSession: plateSeen.session || null, mirrorSeq: plateSeen.session ? plateSeen.seq : null, humanChanges: changes.slice(0, 20), humanChangesTruncated: changes.length > 20, fitChanges: bridgeFitChanges(session.assemblies, lastAssemblies) };
      const encoded = JSON.stringify(context);
      if (encoded === lastContext) return;
      lastContext = encoded;
      void import("@tauri-apps/api/core").then(({ invoke }) => invoke("bridge_human_context", { context })).catch(() => { lastContext = ""; });
    }, 50);
  };
  refreshHumanContext = () => { lastContext = ""; publishContext(); };
  onPlateTouched((ids) => {
    for (const id of ids) touched.add(id);
    publishContext();
  });
  for (const event of ["pointerdown", "pointerup", "click", "focusin", "focusout", "change"]) document.addEventListener(event, publishContext);
  watchTyping();
  publishContext();
  mountBridgeLight();
  void import("@tauri-apps/api/event").then(({ listen }) => {
    void listen<BridgeMessage>("lime-bridge", (event) => {
      if (event.payload.activity) { receiveActivity(event.payload.activity); return; }
      applyMessage(event.payload);
    });
  });
  void announce();
}
