/**
 * The Check list, in Prepare, for the selected part. A row frames its box.
 * A bad row's button opens that finding's tool. The list itself changes nothing.
 * --- A4 Check in Prepare ---
 */
import { fx } from "../app/fx.ts";
import { loadMachineLibrary } from "../app/machine-library.ts";
import { state } from "../app/state.ts";
import { placeObject } from "../plate.ts";
import type { CheckRow, ModelCheckReport, MmBox } from "../model-check.ts";
import { selection } from "./machine-library.ts";
import { setInspectCheck } from "./model-inspect.ts";
import { fillPartPercent } from "../scale-fill.ts";

/**
 * The same pause as a typed Model number (`PROBE_WAIT_MS` in model-feasibility.ts).
 * That module is Model's, so the list does not import it.
 */
const THIN_WAIT_MS = 300;

/** Check's print frame and thin-wall pass. Loaded when the list opens, not with the app. */
function checkApi() {
  return import("../model-check.ts");
}

const NOTHING = "Nothing to check.";

let worker: Worker | null = null;
/** The check the worker is running. Closing Check or a new part stops it. */
let running = 0;
let serial = 0;
let timer = 0;
let rows: CheckRow[] = [];
let open = false;
let mounted = false;
let refreshKicad: (() => void) | undefined;

export function modelCheckNote(): string {
  return note;
}

let note = "";

export function prepareCheckOpen(): boolean {
  return open;
}

/** The check's worker, started on first use and again after it failed or was stopped. */
function checkWorker(): Worker {
  if (worker) return worker;
  const made = new Worker(new URL("../model-check-worker.ts", import.meta.url), { type: "module" });
  made.onmessage = (ev: MessageEvent<{ id: number; report: ModelCheckReport }>) => {
    if (ev.data.id === running) running = 0;
    if (ev.data.id !== serial) return;
    applyReport(ev.data.report);
  };
  const failed = (why: string) => {
    if (worker === made) worker = null;
    made.terminate();
    const shown = running === serial;
    running = 0;
    if (!shown) return;
    rows = [];
    render([]);
    setNote(`The check stopped: ${why}. Change the thin wall or the part to try again.`);
  };
  made.onerror = (ev) => {
    ev.preventDefault();
    failed(ev.message || "the check failed");
  };
  made.onmessageerror = () => failed("its answer could not be read");
  worker = made;
  return made;
}

function stopRunning() {
  if (!running || !worker) return;
  worker.terminate();
  worker = null;
  running = 0;
}

function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#prepareCheck");
}

/** Build the list once, on the Prepare view, and keep it there. */
export function mountPrepareCheck() {
  if (mounted) return;
  const host = document.querySelector("#prepareBody");
  if (!host) return;
  mounted = true;
  const root = document.createElement("div");
  root.id = "prepareCheck";
  root.className = "prepare-check";
  root.hidden = true;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Check");
  root.innerHTML = `
    <div class="prepare-check-head">
      <span>Check</span>
      <button class="btn" id="prepareCheckClose" type="button">Done</button>
    </div>
    <label class="prepare-check-thin"><span>Thin wall</span><input id="prepareThin" type="number" step="0.05" min="0.05" max="20" value="0.8" aria-label="Thin wall, mm"></label>
    <p class="prepare-check-note" id="prepareCheckNote" role="status"></p>
    <div class="model-check-list" id="prepareCheckList" role="list" aria-label="Check"></div>`;
  host.append(root);
  // docs/plan-kicad-parts.md section 8: the KiCad model section, loaded with the list, not with the app.
  void import("./kicad-section.ts").then(({ mountKicadSection, refreshKicadSection }) => {
    mountKicadSection(root);
    refreshKicad = refreshKicadSection;
  });
  root.querySelector("#prepareCheckClose")?.addEventListener("click", () => closeModelCheck());
  root.querySelector("#prepareThin")?.addEventListener("input", () => queueModelCheck(true));
  root.querySelector("#prepareThin")?.addEventListener("change", () => queueModelCheck(false));
  root.querySelector("#prepareCheckList")?.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    const fix = target?.closest<HTMLButtonElement>("[data-check-fix]");
    if (fix) {
      const index = Number(fix.dataset.checkFix);
      const row = rows[index];
      if (row) openFix(row);
      return;
    }
    const button = target?.closest<HTMLButtonElement>("[data-check-row]");
    const index = Number(button?.dataset.checkRow);
    const row = rows[index];
    if (!button || !row) return;
    frameRow(row);
    document.querySelectorAll<HTMLButtonElement>("#prepareCheckList [data-check-row]").forEach((item) => {
      item.setAttribute("aria-pressed", item === button ? "true" : "false");
    });
  });
}

function selectedObject() {
  return state.plate.objects.find((obj) => obj.id === state.plate.selectedId) ?? null;
}

/** The part as it prints, or null when it has no triangle. */
function printedPositions(printFrame: (positions: Float32Array, orient: readonly number[], scale: number) => { positions: Float32Array }): Float32Array | null {
  const obj = selectedObject();
  if (!obj || obj.sourcePos.length < 9) return null;
  return printFrame(obj.sourcePos, obj.orient, obj.partScale).positions;
}

/** The row's box where the part sits on the bed. The check's boxes are in the print frame, which does not include the bed move. */
function boxOnBed(box: MmBox): { min: [number, number, number]; max: [number, number, number] } {
  const obj = selectedObject();
  const fit = rows.find((row) => row.kind === "fit");
  if (!obj || !fit) return { min: [...box.min], max: [...box.max] };
  const placed = placeObject(obj, state.profile.bedX, state.profile.bedY).bounds;
  const shift = [0, 1, 2].map((axis) => placed.min[axis]! - fit.box.min[axis]!) as [number, number, number];
  return {
    min: [box.min[0]! + shift[0], box.min[1]! + shift[1], box.min[2]! + shift[2]],
    max: [box.max[0]! + shift[0], box.max[1]! + shift[1], box.max[2]! + shift[2]],
  };
}

function frameRow(row: CheckRow) {
  const box = boxOnBed(row.box);
  fx.prepare?.setCheckBox(box);
  fx.prepare?.frameBounds(box);
}

function framePart() {
  const obj = selectedObject();
  if (!obj) return;
  const bounds = placeObject(obj, state.profile.bedX, state.profile.bedY).bounds;
  fx.prepare?.setCheckBox(bounds);
  fx.prepare?.frameBounds(bounds);
}

function showTool(name: "paint" | "rotate" | "scale") {
  const button = document.querySelector<HTMLButtonElement>(`#toolRail button.tool[data-tool="${name}"]`);
  if (!button || button.getAttribute("aria-disabled") === "true") return;
  if (button.getAttribute("aria-pressed") !== "true") button.click();
}

/** The percent the Scale field shows for this multiplier, without rounding it onto the field's step. */
function percentFor(factor: number): number {
  return Math.round(state.partScale * factor * 100 * 1e6) / 1e6;
}

function openFix(row: CheckRow) {
  if (row.kind === "overhang" || row.kind === "ceiling") {
    frameRow(row);
    showTool("paint");
    return;
  }
  if (row.kind === "island") {
    framePart();
    showTool("rotate");
    return;
  }
  if (row.kind === "fit") {
    if (!row.bad || row.scale == null) return;
    framePart();
    fillPartPercent(percentFor(row.scale));
    showTool("scale");
    return;
  }
  if (row.kind === "thin") {
    const id = state.plate.selectedId;
    if (!id) return;
    void import("../app/model.ts").then(({ requestSplitPrint }) => requestSplitPrint(id));
  }
}

/** Open the one list for the selected part, or for `objectId` after selecting it. From Model, this is Prepare. */
export function openPrepareCheck(objectId?: string) {
  mountPrepareCheck();
  if (objectId && state.plate.objects.some((obj) => obj.id === objectId) && state.plate.selectedId !== objectId) {
    fx.selectPlateObject?.(objectId);
  }
  if (state.stage !== "prepare") document.querySelector<HTMLButtonElement>("#tabPrepare")?.click();
  const root = panel();
  // Bind an already mounted pads field to the current part before it can
  // be edited. Waiting for checkApi() lets the first refresh erase input.
  // If the section is still loading, its mount does the same refresh.
  refreshKicad?.();
  if (root) root.hidden = false;
  const first = !open;
  open = true;
  if (!first) {
    queueModelCheck(false);
    return;
  }
  void checkApi().then(({ defaultThinMm }) => {
    if (!open) return;
    const input = document.querySelector<HTMLInputElement>("#prepareThin");
    if (input) input.value = String(defaultThinMm(state.profile.nozzleDiameter));
    queueModelCheck(false);
  });
}

export function closeModelCheck() {
  serial += 1;
  stopRunning();
  window.clearTimeout(timer);
  open = false;
  note = "";
  rows = [];
  const root = panel();
  if (root) root.hidden = true;
  render([]);
  fx.prepare?.setCheckBox(null);
  const status = document.querySelector("#prepareCheckNote");
  if (status) status.textContent = "";
}

/** The part on screen changed while Check stays open. The threshold is left as it is. */
export function refreshModelCheck() {
  if (!open) return;
  queueModelCheck(false);
}

/** `typed` waits out a keystroke. Opening, leaving the field, and the end of a drag run at once. */
export function queueModelCheck(typed: boolean) {
  window.clearTimeout(timer);
  if (typed) timer = window.setTimeout(() => runCheck(), THIN_WAIT_MS);
  else runCheck();
}

/** The typed thin wall, or why it cannot be used: empty, 0, negative, or past 20 mm is said, not clamped. */
export function thinWallMm(text: string): number | string {
  const value = text.trim() === "" ? NaN : Number(text);
  if (!Number.isFinite(value)) return "Type a thin wall in millimetres.";
  if (value < THIN_MIN) return `Thin wall is at least ${THIN_MIN} mm.`;
  if (value > THIN_MAX) return `Thin wall is at most ${THIN_MAX} mm.`;
  return value;
}

const THIN_MIN = 0.05;
const THIN_MAX = 20;

function runCheck() {
  if (!open) return;
  void import("./kicad-section.ts").then(({ kicadSelectionChanged }) => kicadSelectionChanged());
  const id = ++serial;
  fx.prepare?.setCheckBox(null);
  const input = document.querySelector<HTMLInputElement>("#prepareThin");
  const typed = input?.value ?? "";
  void checkApi().then(({ defaultThinMm, printFrame }) => {
    if (id !== serial || !open) return;
    const thin = thinWallMm(input ? typed : String(defaultThinMm(state.profile.nozzleDiameter)));
    if (typeof thin === "string") input?.setAttribute("aria-invalid", "true");
    else input?.removeAttribute("aria-invalid");
    if (typeof thin === "string") {
      stopRunning();
      rows = [];
      render([]);
      setNote(thin);
      return;
    }
    const positions = printedPositions(printFrame);
    if (!positions) {
      rows = [];
      render([]);
      setNote(selectedObject() ? NOTHING : "Select a part to check.");
      return;
    }
    setNote("Checking this part…");
    const copy = new Float32Array(positions);
    const printer = selection(loadMachineLibrary())?.printer;
    const belt = printer?.kind === "belt" ? { angleDeg: printer.belt.angleDeg, widthMm: printer.belt.widthMm, maxLengthMm: printer.belt.maxLengthMm } : null;
    stopRunning();
    running = id;
    checkWorker().postMessage({ id, positions: copy, minWallMm: thin, nozzleMm: state.profile.nozzleDiameter || 0.4, buildMm: [state.profile.bedX, state.profile.bedY, state.profile.bedZ], belt }, [copy.buffer]);
  });
}

function applyReport(report: ModelCheckReport) {
  rows = report.rows;
  render(rows);
  setNote(report.note);
  setInspectCheck(report.note);
}

function setNote(next: string) {
  note = next;
  const status = document.querySelector("#prepareCheckNote");
  if (status) status.textContent = next;
}

const FIX: Record<CheckRow["kind"], { command: string; label: string } | null> = {
  overhang: { command: "paint-supports", label: "Paint supports" },
  ceiling: { command: "paint-supports", label: "Paint supports" },
  island: { command: "tool-rotate", label: "Rotate" },
  fit: { command: "tool-scale", label: "Scale" },
  thin: { command: "model-split-print", label: "Split to print" },
};

function render(list: readonly CheckRow[]) {
  const root = document.querySelector("#prepareCheckList");
  if (!root) return;
  root.replaceChildren(
    ...list.map((row, index) => {
      const item = document.createElement("div");
      item.setAttribute("role", "listitem");
      const button = document.createElement("button");
      button.type = "button";
      button.className = row.bad ? "model-check-row is-bad" : "model-check-row";
      button.dataset.checkRow = String(index);
      button.setAttribute("aria-pressed", "false");
      button.textContent = row.text;
      item.append(button);
      const fix = row.bad ? FIX[row.kind] : null;
      if (fix && (row.kind !== "fit" || row.scale != null)) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "btn model-check-fix";
        action.dataset.checkFix = String(index);
        action.dataset.checkCommand = fix.command;
        action.textContent = fix.label;
        item.append(action);
      }
      return item;
    }),
  );
}
