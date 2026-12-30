/**
 * Slicing and what it makes: slice_start, slice_wait, slice_cancel, the G-code summary and export, mesh stats, and the layer summary.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { bytesToBase64 } from "../../src/base64.ts";
import { coverageWarning, fnv1aHex, inAirWarning } from "../../src/slice-action.ts";
import { filamentGrams, groupFeatures, velocityCapWarning, type VelocityCap } from "../../src/estimate.ts";
import { humanEngineError } from "../../src/engine-wording.ts";
import { meshWarningText, type MeshRepair } from "../../src/app/mesh-warning.ts";
import { encode3mf, ID_MATRIX, scaledCanonical, type Mat3 } from "../../src/mesh-place.ts";
import { editRequestFields } from "../../src/support-edit-list.ts";
import { paintRequestFields } from "../../src/support-paint.ts";
import { seamRequestFields } from "../../src/seam-paint.ts";
import { normalInfillDensity, reinforcementRequestFields } from "../../src/reinforcement.ts";
import { nothingPrints, NOTHING_PRINTS, printedObjects, prints, sourceFrame, slicePlateFields, settingsEmpty, type PlateObject as SliceObject } from "../../src/plate.ts";
import { orderFields, sequentialClearance, settingsRules, tallestLast, type PrintOrder } from "../../src/settings-rules.ts";
import { heatFor } from "../../src/ui/machine-library.ts";
import { exportGcode, mass } from "../export-gcode.ts";
import { sessionSliceRequest, stlBytes } from "../request.ts";
import { reviewGcode } from "../review.ts";
import { resolveWrite } from "../workspace.ts";
import { openSheetRefusal } from "./sheet.ts";
import { type CallMeta, type Job, type PlateObject, SLICE_WAIT_DEFAULT_S, SLICE_WAIT_MAX_S, STALE_SLICE, type SliceSummary, type ToolHandler, UNKNOWN_OBJECT, shownName, standsOnNothing } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse } from "../refusals.ts";
import { orientCompare } from "./orient.ts";
import { roundTo } from "../../src/values.ts";

function selectedObject(this: Session): PlateObject | null {
  return this.find(this.selected) ?? this.objects[0] ?? null;
}

function order(this: Session): PrintOrder {
  return { printOrder: this.printOrder, clearanceMm: this.clearanceMm, gantryMm: this.gantryMm };
}

/** Cached binary STL encoding for an object's canonical scaled source mesh. */
function cachedStlBytes(session: Session, source: Float32Array, scale: number, name: string): Uint8Array {
  let bySpec = session.stlCache.get(source);
  if (!bySpec) {
    bySpec = new Map();
    session.stlCache.set(source, bySpec);
  }
  const key = `${scale}|${name}`;
  let mesh = bySpec.get(key);
  if (!mesh) {
    mesh = stlBytes(scaledCanonical(source, scale), name);
    if (bySpec.size >= 4) bySpec.clear();
    bySpec.set(key, mesh);
  }
  return mesh;
}

/** Why a slice of `scope` cannot start: the parts it would print are set to Don't print (docs/plan-dont-print.md D3, D6). */
function dontPrintRefusal(session: Session, obj: PlateObject, scope: unknown): Record<string, unknown> | null {
  if (nothingPrints(session.objects)) return refuse("not-printed", NOTHING_PRINTS, undefined, "Call object_place {object, dontPrint: false} for a part to print.");
  if (scope === "plate" || prints(obj)) return null;
  return refuse("not-printed", `${shownName(obj.name)} is set to Don't print.`, { object: obj.id }, `Call object_place {object: "${obj.id}", dontPrint: false} to print it, or slice_start {scope: "plate"} for the parts that print.`);
}

/** The parts of the plate a print leaves out, named for a reply. Empty when every part prints. */
export function notPrintedRows(session: Session): { object: string; name: string }[] {
  return session.objects.filter((obj) => !prints(obj)).map((obj) => ({ object: obj.id, name: shownName(obj.name) }));
}

/** The selected object's fields, or every printed object's when `scope` is `plate`. A missing scope is the selection. */
function sliceBody(this: Session, obj: PlateObject, scope?: unknown): { body: Record<string, unknown>; mesh: Uint8Array; plate: boolean } {
  const placed = this.placed(obj);
  const name = /\.(3mf|step|stp)$/i.test(obj.fileName) ? obj.fileName.replace(/\.(3mf|step|stp)$/i, ".stl") : obj.fileName;
  const mesh = cachedStlBytes(this, obj.source, obj.scale, name);
  const plateScope = scope === "plate";
  const oneObject = !plateScope && !settingsEmpty(obj.objectSettings);
  const listed = plateScope || oneObject;
  const rules = this.sliceRules(plateScope ? printedObjects(this.objects).length : 1);
  const oneExtra = listed ? {} : this.oneObjectFields(obj);
  const plate = plateScope ? this.plateFields() : oneObject ? this.plateFields([obj]) : {};
  const body = sessionSliceRequest({
    filename: name,
    bytes: mesh,
    pose: placed.pose,
    settings: this.settings,
    printer: this.printer(),
    filament: this.filament(),
    nozzleMm: this.library.nozzleMm,
    actions: this.actions,
    objects: plateScope ? printedObjects(this.objects).length : 1,
    bounds: placed.bounds,
    stepToleranceMm: obj.stepTolerance,
    overrides: this.overrides,
    order: { ...orderFields(rules, this.order()) },
    plate,
    oneExtra,
    encodeMesh: false,
  });
  return { body, mesh, plate: plateScope };
}

function sliceRules(this: Session, objects: number) {
  const printer = this.printer();
  return settingsRules({
    kind: printer.kind,
    belt: { raftLayers: printer.belt.raftLayers, maxLengthMm: printer.belt.maxLengthMm },
    firmware: printer.firmware,
    firmwareArcs: printer.firmwareArcs,
    objects,
    supportMode: this.settings.supportSource === "paint" ? "paint" : "auto",
  });
}

function oneObjectFields(this: Session, obj: PlateObject): Record<string, unknown> {
  const frame = sourceFrame(obj.source, obj.scale);
  const tree = (obj.objectSettings.supports ?? this.settings.supports) && (obj.objectSettings.supportStyle ?? this.settings.supportStyle) === "tree";
  return {
    ...editRequestFields(obj.supportEdits, tree),
    ...paintRequestFields(obj.supportPaint, frame),
    ...seamRequestFields(obj.seamPaint, frame),
    ...reinforcementRequestFields(obj.reinforcement, frame, normalInfillDensity({
      blendKind: this.settings.blendKind as "single" | "weight" | "byLayer" | "byRegion",
      strategy: this.settings.strategy === "toughness" ? "toughness" : "speed",
      toughness: this.settings.toughness,
      objectInfill: obj.objectSettings.infill,
    })),
  };
}

function plateFields(this: Session, rows: PlateObject[] = printedObjects(this.objects)): Record<string, unknown> {
  const specs = rows.map((obj) => {
    const placed = this.placed(obj);
    return {
      id: obj.id,
      fileName: /\.(3mf|step|stp)$/i.test(obj.fileName) ? obj.fileName.replace(/\.(3mf|step|stp)$/i, ".stl") : obj.fileName,
      sourcePos: obj.source,
      partScale: obj.scale,
      stepTolerance: obj.stepTolerance,
      supportEdits: obj.supportEdits,
      supportPaint: obj.supportPaint,
      seamPaint: obj.seamPaint,
      reinforcement: obj.reinforcement,
      settings: obj.objectSettings,
      pose: placed.pose,
      height: placed.bounds.max[2] - placed.bounds.min[2],
    };
  });
  const ordered = sequentialClearance(this.sliceRules(specs.length), this.order()) === null ? specs : tallestLast(specs, (row) => row.height);
  const plateObjects: SliceObject[] = ordered.map((row) => ({
    id: row.id,
    name: row.fileName,
    fileName: row.fileName,
    bytes: new ArrayBuffer(0),
    sourcePos: row.sourcePos,
    orient: [...ID_MATRIX] as Mat3,
    partScale: row.partScale,
    centered: true,
    offset: { x: 0, y: 0, z: 0 },
    stepTolerance: row.stepTolerance,
    supportEdits: row.supportEdits,
    supportPaint: row.supportPaint,
    seamPaint: row.seamPaint,
    reinforcement: row.reinforcement,
    settings: row.settings,
  }));
  const poseOf = new Map(specs.map((row) => [row.id, row.pose]));
  const fields = slicePlateFields(plateObjects, (row) => poseOf.get(row.id) ?? specs[0]!.pose, {
    supports: this.settings.supports,
    supportStyle: this.settings.supportStyle,
    blendKind: this.settings.blendKind as "single" | "weight" | "byLayer" | "byRegion",
    strategy: this.settings.strategy === "toughness" ? "toughness" : "speed",
    toughness: this.settings.toughness,
  });
  const trees = specs.some((row) => (row.settings.supports ?? this.settings.supports) && (row.settings.supportStyle ?? this.settings.supportStyle) === "tree");
  const objects = fields.objects.map((row) => {
    const spec = specs.find((item) => item.id === row.id);
    if (!spec) return row;
    const mesh = cachedStlBytes(this, spec.sourcePos, spec.partScale, spec.fileName);
    return { ...row, dataB64: bytesToBase64(mesh) };
  });
  return { ...fields, objects, ...(trees ? { includeSkeleton: true } : {}) };
}

/** Features still left out of the slice body. Empty once each one is sent the way the app sends it. */
function notSliced(this: Session): string[] {
  return [];
}

/** The most colliding pairs a whole-plate slice reply lists. */
const COLLISION_CAP = 20;

async function sliceStart(
  this: Session,
  cancelRunning: boolean,
  scope?: unknown,
  wait?: boolean,
  waitS?: number,
  meta?: CallMeta,
): Promise<Record<string, unknown>> {
  // Before a running slice is cancelled for this one.
  const wanted = this.selectedObject();
  const off = wanted && dontPrintRefusal(this, wanted, scope);
  if (off) return off;
  if (this.running && this.running.status === "running") {
    if (!cancelRunning) {
      return refuse("slice-running", `A slice is already running (${this.running.handle}). Cancel it or pass cancelRunning.`, undefined, NEXT.slicewait);
    }
    await this.ask(this.engine.sliceCancel(String(this.running.engineId)));
    this.running.status = "cancelled";
    this.running = null;
  }
  // A plate slice is named after a part that prints, so it is the same slice whichever part is selected.
  const obj = scope === "plate" && wanted && !prints(wanted) ? printedObjects(this.objects)[0] : wanted;
  if (!obj) return refuse("no-mesh", "Load a mesh first.", undefined, NEXT.mesh);
  const committed = await this.commitObject(obj);
  if (committed) return refuse("commit-failed", committed);
  const skipped = this.notSliced();
  const built = this.sliceBody(obj, scope);
  const sheet = openSheetRefusal(built.plate ? printedObjects(this.objects) : [obj], "sliced");
  if (sheet) return sheet;
  built.body.partHold = true;
  // Replies stay lean: a one-object slice lists the pairs that name that object, a plate slice at most COLLISION_CAP
  // of them, the most overlapped first, with the count of the rest.
  const allPairs = this.plateCollisions(true);
  const collisions = built.plate ? allPairs.slice(0, COLLISION_CAP) : allPairs.filter((pair) => pair.a === obj.id || pair.b === obj.id);
  const collisionsMore = built.plate ? allPairs.length - collisions.length : 0;
  const plateBody = Array.isArray(built.body.objects);
  const started = JSON.parse(await this.ask(this.engine.sliceStart(JSON.stringify(built.body), plateBody ? undefined : built.mesh))) as { id?: number; error?: string };
  if (typeof started.id !== "number") return refuse("slice-failed", humanEngineError(started.error ?? "The slice did not start."));
  this.jobSeq += 1;
  const job: Job = {
    handle: `job_${this.jobSeq}`,
    engineId: started.id,
    objectId: obj.id,
    plateScope: built.plate,
    slicedIds: built.plate ? printedObjects(this.objects).map((row) => row.id) : [obj.id],
    notPrinted: built.plate ? notPrintedRows(this) : [],
    others: printedObjects(this.objects).length > 1,
    scopeOmitted: scope === undefined,
    stamp: this.sliceStamp(),
    status: "running",
  };
  this.running = job;
  this.retainJobs(job);
  const identity = this.sliceIdentity(job);
  if (skipped.length) {
    const skip = `This project has ${skipped.join(", ")} that this server does not slice yet. The G-code will differ from the app's.`;
    identity.notSliced = skipped;
    identity.note = identity.note ? `${String(identity.note)} ${skip}` : skip;
  }
  if (wait === true || typeof waitS === "number") {
    const waited = await this.sliceWait(job.handle, meta, waitS);
    const warnings = waited.status === "done" && job.wire ? this.warnings(job.wire) : [];
    return {
      ...waited,
      ...(warnings.length ? { warnings } : {}),
      ...(skipped.length ? { notSliced: skipped } : {}),
      collisions,
      ...(collisionsMore > 0 ? { collisionsMore } : {}),
      objects: this.objects.map((row) => row.id),
    };
  }
  return {
    ok: true,
    job: job.handle,
    status: "running",
    ...identity,
    collisions,
    ...(collisionsMore > 0 ? { collisionsMore } : {}),
    objects: this.objects.map((row) => row.id),
  };
}

/** Names the meshes this job sliced. A plate job says so, and never claims it was only the selection. */
function sliceIdentity(this: Session, job: Job): Record<string, unknown> {
  if (job.plateScope) {
    if (job.notPrinted.length === 0) return { scope: "plate", sliced: job.slicedIds, note: "Sliced the whole plate." };
    return { scope: "plate", sliced: job.slicedIds, notPrinted: job.notPrinted.map((row) => row.name), note: "Sliced the plate without the parts set to Don't print." };
  }
  const named = this.find(job.objectId);
  const one = named ? { object: named.id, name: shownName(named.name) } : { object: job.objectId };
  // The ids name what was sliced. The sentence stays short: the finished summary is kept under 300 bytes.
  if (job.scopeOmitted && job.others) return { ...one, scope: "object", sliced: job.slicedIds, note: 'scope:"plate" slices them all.' };
  if (job.others) return { ...one, scope: "object", sliced: job.slicedIds };
  return one;
}

function sliceStamp(this: Session): string {
  return JSON.stringify({
    printerId: this.library.printerId,
    filamentId: this.library.filamentId,
    nozzleMm: this.library.nozzleMm,
    settings: this.settings,
    actions: fnv1aHex(new TextEncoder().encode(JSON.stringify(this.actions))),
    generation: this.generation,
    overrides: this.overrides,
    printOrder: this.printOrder,
    clearanceMm: this.clearanceMm,
    gantryMm: this.gantryMm,
    // A part that is not printed may move or change without making the slice stale.
    objects: printedObjects(this.objects).map((row) => ({
      id: row.id,
      orient: row.orient,
      scale: row.scale,
      centered: row.centered,
      offset: row.offset,
      modelPose: row.modelPose,
      mesh: this.meshKeyOf(row.bytes),
      source: this.meshKeyOf(row.source),
      treeCurrent: row.tree?.current ?? null,
      treeCommitted: row.tree?.committed ?? null,
      objectSettings: row.objectSettings,
      supportPaint: row.supportPaint.length,
      seamPaint: row.seamPaint.length,
      reinforcement: row.reinforcement.length,
      supportEdits: row.supportEdits.length,
    })),
  });
}

function staleReason(this: Session, job: Job): string | null {
  if (!this.find(job.objectId) || !job.stamp || this.sliceStamp() !== job.stamp) return STALE_SLICE;
  return null;
}

function jobOf(this: Session, handle: string): Job | null {
  return this.jobs.find((job) => job.handle === handle) ?? null;
}

async function sliceWait(this: Session, handle: string, meta?: CallMeta, timeoutS?: number): Promise<Record<string, unknown>> {
  const work = this.workJobs.find((row) => row.handle === handle);
  if (work) return this.workWait(work, meta, timeoutS);
  const job = this.jobOf(handle);
  if (!job) return this.lostJob(handle);
  const limitS = typeof timeoutS === "number" && Number.isFinite(timeoutS)
    ? Math.min(SLICE_WAIT_MAX_S, Math.max(0.05, timeoutS))
    : SLICE_WAIT_DEFAULT_S;
  const deadline = Date.now() + limitS * 1000;
  let fraction = 0;
  let stage = "";
  let pollPauseMs = 2;
  const pollCall = (id: string) => (this.engine.slicePollWire ? this.engine.slicePollWire(id) : this.engine.slicePoll(id));
  while (job.status === "running" && Date.now() < deadline) {
    if (meta?.signal?.aborted) return refuse("cancelled", "The wait was cancelled.", { job: job.handle, status: "cancelled" });
    // The poll is asked of the slicer's process, which answers in turn: behind a calibration, a blend or a stress
    // study it waits for that call, and a finished slice crosses over whole. Neither may hold this wait past its limit,
    // so the poll races the deadline. A poll still out when the wait ends stays on the job, and the next wait takes its
    // answer: a finished result is asked for once and never dropped.
    const asked = (job.polling ??= Promise.resolve()
      .then(() => this.ask(pollCall(String(job.engineId))))
      .then((text) => ({ text }), (thrown: unknown) => ({ thrown })));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([
      asked,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
        meta?.signal?.addEventListener("abort", () => resolve(null), { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (answered === null) break;
    // Another wait on this job may have taken the same answer already; the job then is no longer running.
    if (job.polling === asked) job.polling = undefined;
    else if (job.status !== "running") break;
    if ("thrown" in answered) throw answered.thrown;
    const poll = JSON.parse(answered.text) as { status?: string; stage?: string; fraction?: number; wire?: Record<string, unknown>; result?: string; hasParkedGcode?: boolean; error?: string };
    if (typeof poll.fraction === "number") {
      fraction = poll.fraction;
      stage = poll.stage ?? "";
      const now = Date.now();
      if (fraction >= 1 || now - this.lastProgressAt >= 250) {
        this.lastProgressAt = now;
        this.onProgress?.(job.handle, fraction, stage, meta?.progressToken);
      }
    }
    if (poll.status === "done" && (poll.wire || poll.result)) {
      job.status = "done";
      job.wire = poll.wire ?? (JSON.parse(poll.result!) as Record<string, unknown>);
      job.gcode = typeof job.wire.gcode === "string" ? job.wire.gcode : undefined;
      job.hasParkedGcode = poll.hasParkedGcode === true;
      this.keepLatestWire(job);
    } else if (poll.status === "cancelled") {
      job.status = "cancelled";
    } else if (poll.status === "error" || poll.error) {
      job.status = "error";
      job.error = typeof poll.error === "string" ? poll.error : JSON.stringify(poll.error ?? "The slice failed.");
    } else {
      await this.pause(pollPauseMs, meta?.signal);
      pollPauseMs = Math.min(20, pollPauseMs * 2);
    }
  }
  if (meta?.signal?.aborted && job.status === "running") {
    return refuse("cancelled", "The wait was cancelled.", { job: job.handle, status: "cancelled" });
  }
  if (job.status === "running") {
    return { ok: true, job: job.handle, status: "running", fraction, stage, ...this.sliceIdentity(job) };
  }
  if (this.running?.handle === job.handle && job.status !== "running") this.running = null;
  if (job.status === "done") this.latest = job;
  if (job.status === "cancelled") return refuse("cancelled", "The slice was cancelled.", { job: job.handle, status: "cancelled" });
  if (job.status !== "done" || !job.wire) {
    const reason = job.error ? humanEngineError(this.errorText(job.error)) : "The slice did not finish.";
    return refuse("slice-failed", reason, { job: job.handle, status: "error" });
  }
  const summary = this.summarize(job);
  const hold = standsOnNothing(job.wire.partHold).standsOnNothing as { unheldMm?: number } | undefined;
  return {
    ok: true,
    job: job.handle,
    status: "done",
    ...this.sliceIdentity(job),
    printer: this.printer().name,
    filament: this.filament().name,
    layerHeight: this.settings.layerHeight,
    seconds: Math.round(summary.seconds),
    grams: roundTo(summary.grams, 2),
    cost: roundTo(summary.cost, 2),
    ...(summary.warnings.length ? { warningCount: summary.warnings.length } : {}),
    ...(hold && typeof hold.unheldMm === "number" && hold.unheldMm > 0 ? { unheldMm: hold.unheldMm } : {}),
  };
}

function errorText(this: Session, error: string): string {
  try {
    const parsed = JSON.parse(error) as { error?: string };
    if (typeof parsed.error === "string") return parsed.error;
  } catch {
    // The engine sometimes returns the sentence itself.
  }
  return error;
}

/**
 * --- R-C. A job this session never had. When the plate is empty and a server that has ended left an autosave, the
 * job was that server's: its plate is opened again here, and the reply says so.
 */
async function lostJob(this: Session, handle: string): Promise<Record<string, unknown>> {
  const reason = "That slice job is not in this session.";
  const previous = this.previousAutosave;
  if (!previous || this.objects.length > 0 || this.jobs.length > 0 || this.workJobs.length > 0) return refuse("slice-lost", reason, { job: handle });
  const opened = await this.projectOpen(previous.path).catch((err: unknown) => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }));
  if (opened.ok === false) return refuse("slice-lost", `${reason} ${previous.note}`, { job: handle });
  const plan = previous.plan?.job === handle ? previous.plan : undefined;
  const checkpoints = [...this.recipeCheckpoints.keys()];
  const progress = plan
    ? plan.completed.length === plan.total
      ? ` All ${plan.total} plan steps finished in the saved plate; their replies are unavailable.`
      : ` The saved plan completed ${plan.completed.length} of ${plan.total} steps; the unfinished work was lost. Run the remaining work again.`
    : checkpoints.length ? ` The saved plate includes resumable recipes: ${checkpoints.join(", ")}. Run recipe_run with the same name to continue.` : " The plate was saved before the interrupted call. Run the call again.";
  return refuse("slice-lost", `${reason} The server restarted at ${this.startedAt}, so the job is gone; the plate was restored from the autosave of ${previous.savedAt} (${previous.path}).${progress}`, { job: handle, status: "lost", restored: previous.path, objects: this.objects.map((obj) => obj.id), ...(plan ? { plan: { completed: plan.completed, total: plan.total } } : {}), ...(checkpoints.length ? { recipeCheckpoints: checkpoints } : {}) });
}

async function sliceCancel(this: Session, handle: string): Promise<Record<string, unknown>> {
  const work = this.workJobs.find((row) => row.handle === handle);
  if (work) return this.workCancel(work);
  const job = this.jobOf(handle);
  if (!job) return refuse("slice-lost", "That slice job is not in this session.");
  await this.ask(this.engine.sliceCancel(String(job.engineId)));
  if (job.status === "running") job.status = "cancelled";
  if (this.running?.handle === job.handle) this.running = null;
  return { ok: true, status: job.status === "done" ? "done" : "cancelled" };
}

function summarize(this: Session, job: Job): SliceSummary {
  const wire = job.wire ?? {};
  const estimate = (wire.estimate ?? {}) as { seconds?: number; filamentMm?: number; byFeature?: { kind: string; seconds: number; filamentMm: number }[] };
  const filament = this.filament();
  const spec = { filamentDiameter: filament.diameterMm, filamentDensityGCm3: filament.densityGCm3, filamentCostPerKg: filament.costPerKg };
  const filamentMm = estimate.filamentMm ?? 0;
  const grams = filamentGrams(filamentMm, spec);
  const features = groupFeatures(estimate.byFeature ?? [], spec);
  const raw = Array.isArray(wire.layers) ? wire.layers as { z?: number; seconds?: number }[] : [];
  const layers = raw.filter((layer) => typeof layer.z === "number").map((layer) => ({ z: layer.z as number, seconds: layer.seconds }));
  const known = layers.length > 0 && layers.every((layer) => typeof layer.seconds === "number");
  return {
    seconds: estimate.seconds ?? 0,
    grams,
    filamentMm,
    cost: mass(filamentMm, spec).cost,
    warnings: this.warnings(wire),
    features,
    layerSeconds: known ? layers.map((layer) => layer.seconds as number) : [],
    layers: layers.map((layer) => ({ z: layer.z, ...(typeof layer.seconds === "number" ? { seconds: layer.seconds } : {}) })),
  };
}

function warnings(this: Session, wire: Record<string, unknown>): string[] {
  const out: string[] = [];
  const rows = Array.isArray(wire.warnings) ? wire.warnings : [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const warning = row as { code?: string; repairedLayers?: number; bridgedMm?: number; droppedChains?: number; message?: string };
    if (warning.code === "mesh-repair") {
      const counts: MeshRepair = {
        repairedLayers: warning.repairedLayers ?? 0,
        bridgedMm: warning.bridgedMm ?? 0,
        droppedChains: warning.droppedChains ?? 0,
      };
      const text = meshWarningText(counts);
      if (text) out.push(text);
    } else if (warning.message) out.push(humanEngineError(warning.message));
  }
  const air = inAirWarning(wire.inAir as { islands: number; overhangs: number } | undefined, this.settings.supportSource === "paint");
  if (air) out.push(air);
  const cover = coverageWarning((wire.coverage as { areaMm2: number }[] | undefined) ?? []);
  if (cover) out.push(cover);
  const capped = velocityCapWarning((wire.estimate as { velocityCap?: VelocityCap } | undefined)?.velocityCap);
  if (capped) out.push(capped);
  return out;
}

function finished(this: Session, handle?: string): Job | null {
  if (handle) return this.jobOf(handle);
  return this.latest;
}

/** Materialize parked lazy G-code on demand the first time a G-code read, summary, or export asks for it. */
async function ensureGcode(this: Session, job: Job): Promise<{ gcode: string } | { refusal: Record<string, unknown> }> {
  if (typeof job.gcode === "string") return { gcode: job.gcode };
  if (!job.hasParkedGcode || !this.engine.sliceGcode) {
    return { refusal: refuse("not-sliced", "Slice first.", undefined, NEXT.slice) };
  }
  try {
    const reply = JSON.parse(await this.ask(this.engine.sliceGcode(String(job.engineId)))) as { ok?: boolean; gcode?: string };
    if (reply.ok === true && typeof reply.gcode === "string") {
      job.gcode = reply.gcode;
      return { gcode: job.gcode };
    }
  } catch {
    // The slice worker restarted or errored while fetching parked G-code.
  }
  return {
    refusal: refuse(
      "slice-lost",
      "The slicer restarted and this slice's G-code went with it. Slice again.",
      { job: job.handle },
      NEXT.slice,
    ),
  };
}

/**
 * standsOnNothing with the sliced object named on each patch. One sliced object is that object. Several: the one
 * whose plate box holds the patch's start. A patch in none or in more than one is left unnamed.
 */
function namedHold(session: Session, job: Job): { standsOnNothing?: Record<string, unknown> } {
  const hold = standsOnNothing(job.wire?.partHold);
  const body = hold.standsOnNothing;
  if (!body || !Array.isArray(body.largest)) return hold;
  const sliced = job.slicedIds.flatMap((id) => {
    const obj = session.find(id);
    return obj ? [{ id: obj.id, name: shownName(obj.name), bounds: session.placed(obj).bounds }] : [];
  });
  const owner = (at: unknown): { object: string; name: string } | undefined => {
    if (sliced.length === 1) return { object: sliced[0]!.id, name: sliced[0]!.name };
    if (!Array.isArray(at) || at.length < 3 || at.some((n) => typeof n !== "number" || !Number.isFinite(n))) return undefined;
    const [x, y, z] = at as number[];
    const pad = 0.05;
    const hit = sliced.filter((row) => x! >= row.bounds.min[0] - pad && x! <= row.bounds.max[0] + pad && y! >= row.bounds.min[1] - pad && y! <= row.bounds.max[1] + pad && z! >= row.bounds.min[2] - pad && z! <= row.bounds.max[2] + pad);
    return hit.length === 1 ? { object: hit[0]!.id, name: hit[0]!.name } : undefined;
  };
  return {
    standsOnNothing: {
      ...body,
      largest: body.largest.map((row) => {
        if (!row || typeof row !== "object") return row;
        const entry = row as Record<string, unknown>;
        const who = owner(entry.at);
        return who ? { ...entry, object: who.object, name: who.name } : entry;
      }),
    },
  };
}

/**
 * gcode_summary. The first and last 30 G-code lines were 60% of the reply and are rarely what the caller asked for
 * (gcode_read reads any lines), and the numbers came unrounded. So: seconds whole, grams and cost to 0.01, and no head
 * or tail. `lines: true` gives the reply as it was, lines and raw numbers.
 */
async function gcodeSummary(this: Session, handle?: string, lines = false): Promise<Record<string, unknown>> {
  const job = this.finished(handle);
  if (!job?.wire) return refuse("not-sliced", "Slice first.", undefined, NEXT.slice);
  const gcode = await this.ensureGcode(job);
  if ("refusal" in gcode) return gcode.refusal;
  const stale = this.staleReason(job);
  if (stale) return refuse("stale-slice", stale, undefined, NEXT.slice);
  const summary = this.summarize(job);
  const review = reviewGcode(this.fileText(job, new Date(Date.UTC(2020, 0, 2, 3, 4, 5))), {
    custom: this.customBlocks(),
    maxNozzleC: this.printer().maxNozzleC,
  });
  if (!lines && process.env.LIME_MCP_LEAN !== "0") {
    return {
      ok: true,
      seconds: Math.round(summary.seconds),
      grams: roundTo(summary.grams, 2),
      cost: roundTo(summary.cost, 2),
      features: summary.features.map((row) => ({ label: row.label, seconds: Math.round(row.seconds), grams: roundTo(row.grams, 2) })),
      warnings: summary.warnings,
      ...namedHold(this, job),
      review: review.review,
      custom: review.custom,
    };
  }
  return {
    ok: true,
    seconds: summary.seconds,
    grams: summary.grams,
    cost: summary.cost,
    features: summary.features,
    warnings: summary.warnings,
    ...namedHold(this, job),
    head: review.head,
    tail: review.tail,
    review: review.review,
    custom: review.custom,
  };
}

/** Lines a person wrote: machine start and end, and custom layer actions. */
function customBlocks(this: Session): string[] {
  const printer = this.printer();
  const actions = this.actions
    .filter((action) => action.kind === "customGcode" && action.gcode)
    .map((action) => action.gcode as string);
  return [printer.startGcode, printer.endGcode, ...actions];
}

async function gcodeExport(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const job = this.finished(typeof input.job === "string" ? input.job : undefined);
  if (!job?.wire) return refuse("not-sliced", "Slice first.", undefined, NEXT.slice);
  const sheet = openSheetRefusal(this.objects.filter((row) => job.slicedIds.includes(row.id)), "exported as G-code");
  if (sheet) return sheet;
  const gcode = await this.ensureGcode(job);
  if ("refusal" in gcode) return gcode.refusal;
  const stale = this.staleReason(job);
  if (stale) return refuse("stale-slice", stale, undefined, NEXT.slice);
  const now = typeof input.now === "string" ? new Date(input.now) : new Date();
  if (Number.isNaN(now.getTime())) return refuse("bad-clock", "That clock is not a time.");
  const text = this.fileText(job, now);
  const path = resolveWrite(String(input.name), ".gcode");
  writeFileSync(path, text);
  return { ok: true, path, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
}

/** The plate as a 3MF, or with `objectId` only that object, posed as it stands on the plate. The reply names the objects written. */
async function export3mf(this: Session, name: string, objectId?: string): Promise<Record<string, unknown>> {
  if (this.objects.length === 0) return refuse("plate-empty", "The plate is empty.", undefined, NEXT.empty);
  const only = objectId !== undefined && objectId !== "" ? this.find(objectId) : null;
  if (objectId !== undefined && objectId !== "" && !only) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
  let refused: { object: string; name: string; reason: string } | undefined;
  if (only) {
    const reason = await this.commitObject(only);
    if (reason) refused = { object: only.id, name: shownName(only.name), reason };
  } else {
    if (nothingPrints(this.objects)) return refuse("not-printed", NOTHING_PRINTS, undefined, "Call object_place {object, dontPrint: false}, or name one object to write it.");
    refused = (await this.commitAll()).find((row) => prints(this.find(row.object)));
  }
  if (refused) return refuse("commit-failed", `${refused.name} (${refused.object}): ${refused.reason}`, { object: refused.object });
  const written = only ? [only] : printedObjects(this.objects);
  const sheet = openSheetRefusal(written, "exported to 3MF");
  if (sheet) return sheet;
  const bytes = encode3mf(written.map((obj) => this.placed(obj).positions));
  const path = resolveWrite(name, ".3mf");
  writeFileSync(path, bytes);
  const objects = written.map((obj) => ({ object: obj.id, name: shownName(obj.name) }));
  const left = this.objects.length - written.length;
  const off = only ? [] : notPrintedRows(this);
  const note = only
    ? `Wrote only ${objects[0]!.name} (${only.id}) as it stands on the plate; ${left === 0 ? "no other object is on the plate" : `${left} other object${left === 1 ? " is" : "s are"} not in the file`}.`
    : `Wrote ${objects.length} object${objects.length === 1 ? "" : "s"}: ${objects.map((row) => `${row.name} (${row.object})`).join(", ")}.${off.length ? ` Left out, set to Don't print: ${off.map((row) => row.name).join(", ")}.` : ""}`;
  return { ok: true, path, bytes: bytes.byteLength, written: objects, ...(off.length ? { notPrinted: off.map((row) => row.name) } : {}), note };
}

function meshStats(this: Session, id: string): Record<string, unknown> {
  const obj = this.find(id);
  if (!obj) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
  const placed = this.placed(obj);
  const size = [
    placed.bounds.max[0] - placed.bounds.min[0],
    placed.bounds.max[1] - placed.bounds.min[1],
    placed.bounds.max[2] - placed.bounds.min[2],
  ];
  return {
    ok: true,
    object: obj.id,
    triangles: obj.triangles,
    bboxMm: { min: placed.bounds.min, max: placed.bounds.max },
    sizeMm: size,
    notes: this.plateNotes(obj, placed.bounds),
  };
}

function layerSummary(this: Session, handle?: string): Record<string, unknown> {
  const job = this.finished(handle);
  if (!job?.wire) return refuse("not-sliced", "Slice first.", undefined, NEXT.slice);
  const stale = this.staleReason(job);
  if (stale) return refuse("stale-slice", stale, undefined, NEXT.slice);
  const summary = this.summarize(job);
  const first = summary.layers[0];
  const last = summary.layers[summary.layers.length - 1];
  return {
    ok: true,
    layers: summary.layers.length,
    firstZ: first?.z ?? 0,
    lastZ: last?.z ?? 0,
  };
}

function fileText(this: Session, job: Job, now: Date): string {
  const summary = this.summarize(job);
  const printer = this.printer();
  const filament = this.filament();
  const heat = heatFor(printer, filament.nozzleTemp, filament.bedTemp);
  return exportGcode({
    gcode: job.gcode ?? "",
    grams: summary.grams,
    now,
    layerSeconds: summary.layerSeconds,
    layerHeight: this.settings.layerHeight,
    nozzleDiameter: this.library.nozzleMm,
    filamentType: filament.material === "Saved" ? undefined : filament.material,
    printerName: printer.name,
    startGcode: printer.startGcode,
    endGcode: printer.endGcode,
    startOwnsHoming: printer.startOwnsHoming,
    heat,
    filamentDiameter: filament.diameterMm,
  });
}

/** The methods this module adds to Session. */
export const sliceMethods = {
  selectedObject,
  order,
  sliceBody,
  sliceRules,
  oneObjectFields,
  plateFields,
  notSliced,
  sliceStart,
  sliceIdentity,
  sliceStamp,
  staleReason,
  jobOf,
  sliceWait,
  errorText,
  lostJob,
  sliceCancel,
  summarize,
  warnings,
  finished,
  ensureGcode,
  gcodeSummary,
  customBlocks,
  gcodeExport,
  export3mf,
  meshStats,
  layerSummary,
  fileText,
};

export const sliceHandlers: Record<string, ToolHandler> = {
  slice_start: (s, input, meta) => s.sliceStart(
    input.cancelRunning === true,
    input.scope,
    input.wait === true,
    typeof input.waitS === "number" ? input.waitS : undefined,
    meta,
  ),
  slice_wait: (s, input, meta) => s.sliceWait(String(input.job), meta, typeof input.timeoutS === "number" ? input.timeoutS : undefined),
  slice_cancel: (s, input) => s.sliceCancel(String(input.job)),
  gcode_summary: (s, input) => s.gcodeSummary(typeof input.job === "string" ? input.job : undefined, input.lines === true),
  gcode_export: (s, input) => s.gcodeExport(input),
  export_3mf: (s, input) => input.pieces === true ? s.exportPieceMeshes(input) : s.export3mf(String(input.name), typeof input.object === "string" ? input.object : undefined),
  mesh_stats: (s, input) => s.meshStats(String(input.object)),
  layer_summary: (s, input) => s.layerSummary(typeof input.job === "string" ? input.job : undefined),
  orient_compare: (s, input) => orientCompare(s, input),
};
