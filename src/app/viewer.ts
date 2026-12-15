import { assemblyView, nudgeAssembled } from "./assemblies.ts";
import { fx } from "./fx";
import { geomWorker, worker, state, session, type PreviewLayer, type SliceResponse } from "./state";
import type { PrepareKeySlots, PrepareView } from "../prepare-view";
import { attachPrepare } from "./prepare-load.ts";
import { pushToast } from "../ui/toasts";
import { modelApi, withModel } from "./workspaces";
import { createSliceView, type SliceView3d } from "../view3d";
import { setPlateThumbnailCapture } from "./thumb-capture";
import { FEATURE_LABEL, colorForPath, colorForReading, readsStress } from "../colors";
import { cellPieces, onStressCells, STRESS_NEEDS_RESULT, stressCellsFor, type StressCells } from "../sim/stress-cells";
import { legendMarkup } from "../ui/legend";
import { html, setHtml } from "../ui/html";
import { formatDuration } from "../format";
import { syncLayerTip } from "../ui/layer-tip";
import { type LayerGcode, indexLayerGcode, type PlayPoint, layerMoves, matchGcodeLine, layerClasses } from "../playback";
import { replyOffset, shownBedOffset } from "../bed-offset";
import { applyPlace, fetchStoredGcode, livePlate, nudgePlacement, objectPlacement } from "./files";
import { movePivot } from "./plate-actions";
import { bedToSourcePoint, snapPivotPoint } from "../pivot.ts";
import { renderChrome, layerReadout, paramTable, currentWeight, markStale, touch, stale, previewFeatureRows, earlyOnScreen } from "./settings";
import { cycleLayerAction, layerMarkerText } from "../layer-actions";
import { beginEdit, beginModelVisit, cancelEdit, flushEdit, holdEdit, modelVisitChanged, noteEdit } from "./history";
import { currentRules } from "./rules";
import { beginModifierEdit, endModifierEdit, nudgeModifier, selectModifier } from "./override-actions";
import { bandFractions } from "../overrides";
import { type PreviewPath, decodePaths } from "../preview-wire";
import { patchGeometry, patchLayers, type PreviewPatch } from "../preview-patch";
import type { PreviewGeometry } from "../preview-geom";
import { themeColors } from "../theme";
import { resolved } from "../strategy";
import { syncEmptyState } from "../ui/shell";
import { paintRailStage, syncSection } from "../ui/chrome";
import { clampPartPercent } from "../gizmo-math";
import { freshPreviewMode, gizmoNudge, viewportPending } from "../ui/preview-ux";
import { FLAT_PAD_CSS, fitFlatView, frameFlatView, mapFlat, panFlat, unmapFlat, wheelKind, wheelZoomFactor, zoomFlat, type FlatView, type XyBounds } from "../ui/flat-view";
import { type AxisBounds, type SplitSync, splitOutside, nextSplitAt, roundSplit, clampSplit } from "../split-at";
import { NOTHING_PRINTS, nothingPrints, plateUnionBounds, printedObjects, prints, selectedObject } from "../plate";
import { matMul, rotX, rotY, rotZ } from "../mesh-place";
import { contactReadout, endTurn, heldOrient, turnTo } from "./bed-rest";
import { type Box, unionBox } from "../measure";
import { mountMeasureOverlay, type MeasureOverlay } from "../measure-overlay";
import { measureOn, onMeasureChange } from "../measure-pref";
import { type Vec3, sectionAxis, sectionReach, type SectionSpec, keepsPoint, clipPolyline, layerCut } from "../section-plane";

export function paintLegend() {
  const legend = document.querySelector("#legend");
  if (!legend) return;
  legend.innerHTML = legendMarkup(previewFeatureRows(), (state.result?.estimate?.scarfedLoops ?? 0) > 0) || `<p class="fly-note">Slice to list the features.</p>`;
}

export function paintSlider() {
  const n = state.result?.layers.length ?? 0;
  const max = Math.max(0, n - 1);
  const hi = document.querySelector<HTMLInputElement>("#rangeHigh")!;
  const lo = document.querySelector<HTMLInputElement>("#rangeLow")!;
  hi.max = lo.max = String(max);
  state.layer = Math.min(state.layer, max);
  state.rangeLow = Math.min(state.rangeLow, state.layer);
  hi.value = String(state.layer);
  lo.value = String(state.rangeLow);
  // The desktop groove paints accent up to the thumb. Touch and compact ignore --fill.
  const fill = (value: number) => (max === 0 ? "100%" : `${(value / max) * 100}%`);
  hi.style.setProperty("--fill", fill(state.layer));
  lo.style.setProperty("--fill", fill(state.rangeLow));
  const nextBtn = document.querySelector<HTMLButtonElement>("#layerNext");
  const prevBtn = document.querySelector<HTMLButtonElement>("#layerPrev");
  if (nextBtn) nextBtn.disabled = n === 0 || state.layer >= max;
  if (prevBtn) prevBtn.disabled = n === 0 || state.layer <= state.rangeLow;
  const layer = state.result?.layers[state.layer];
  document.querySelector("#readHigh")!.textContent = layer ? `Z ${layer.z.toFixed(2)}` : "";
  document.querySelector("#readLow")!.textContent = layer ? formatDuration(layer.seconds ?? 0) : "";
  const band = document.querySelector<HTMLElement>("#layerBand")!;
  const show = state.blendKind === "byLayer";
  band.hidden = !show;
  if (show && state.result && n > 1) {
    const z0 = state.result.layers[0].z;
    const z1 = state.result.layers[n - 1].z;
    const span = Math.max(0.2, z1 - z0);
    const top = 1 - Math.min(1, (state.bottomMm + state.transitionMm - z0) / span);
    const bot = 1 - Math.min(1, (state.bottomMm - z0) / span);
    band.style.top = `${top * 100}%`;
    band.style.height = `${Math.max(4, (bot - top) * 100)}%`;
  } else if (show) {
    band.style.top = "35%";
    band.style.height = "25%";
  }
  paintLayerActions(max);
  paintRangeBands();
  prepare?.setModifiers(state.overrides, state.selectedVolumeId, state.modifierTool);
  syncLayerTip();
  paintStatus();
}

/** The status line names where the stage is: the layer in Preview and G-code, the part and its size in Prepare. */
export function paintStatus() {
  const el = document.querySelector("#statusText");
  if (!el) return;
  const text = statusLine();
  if (el.textContent === text) return;
  // A layer step would read the line on top of the slider's own value, so layer lines stay quiet.
  const live = state.stage === "preview" || state.stage === "gcode" ? "off" : "polite";
  if (el.getAttribute("aria-live") !== live) el.setAttribute("aria-live", live);
  el.textContent = text;
}

function statusLine(): string {
  if (state.stage === "preview" || state.stage === "gcode") {
    const layers = state.result?.layers ?? [];
    const layer = layers[state.layer];
    return layer ? `Layer ${state.layer + 1} / ${layers.length} · Z ${layer.z.toFixed(2)} mm` : "";
  }
  if (state.stage === "prepare" && nothingPrints(state.plate.objects)) return NOTHING_PRINTS;
  if (state.stage === "prepare" && session.askSlice) return "Slice again to include your changes";
  if (state.stage === "prepare" && state.mesh && state.placed) {
    const { min, max } = state.placed.bounds;
    const size = [0, 1, 2].map((axis) => (max[axis] - min[axis]).toFixed(1)).join(" × ");
    return `${state.mesh.name} · ${size} mm`;
  }
  return "";
}

function paintLayerActions(max: number) {
  const button = document.querySelector<HTMLButtonElement>("#layerAction");
  const pins = document.querySelector<HTMLElement>("#layerPins");
  const layers = state.result?.layers ?? [];
  const current = layers[state.layer];
  const here = current ? state.layerActions.find((action) => Math.abs(action.zMm - current.z) <= 0.02) : undefined;
  if (button) {
    const show = layers.length > 0 && !!current;
    button.hidden = !show;
    if (show) {
      const frac = max === 0 ? 1 : 1 - state.layer / max;
      button.style.top = `${frac * 100}%`;
      button.classList.toggle("is-pause", here?.kind === "pause");
      button.classList.toggle("is-filament", here?.kind === "filamentChange");
      button.textContent = here ? (here.kind === "pause" ? "P" : here.kind === "filamentChange" ? "F" : "G") : "+";
      const label = layerMarkerText(here);
      button.setAttribute("aria-label", label);
      button.dataset.tip = here && currentRules().firmware === "klipper" ? `${label}. On Klipper, M600 needs a macro in printer.cfg.` : label;
    }
  }
  if (pins) {
    const z0 = layers[0]?.z ?? 0;
    const z1 = layers.length > 1 ? layers[layers.length - 1].z : z0 + 1;
    const span = Math.max(0.2, z1 - z0);
    setHtml(pins, html`${state.layerActions.map((action) => {
      const frac = 1 - Math.min(1, Math.max(0, (action.zMm - z0) / span));
      const kind = action.kind === "filamentChange" ? "is-filament" : "is-pause";
      return html`<i class="layer-pin ${kind}" style="top:${(frac * 100).toFixed(2)}%"></i>`;
    })}`);
  }
}


export function toggleLayerAction() {
  const layer = state.result?.layers[state.layer];
  if (!layer) return;
  state.layerActions = cycleLayerAction(state.layerActions, layer.z);
  touch();
}

function paintRangeBands() {
  const layers = state.result?.layers;
  const z0 = layers && layers.length > 0 ? layers[0].z : 0;
  const z1 = layers && layers.length > 1 ? layers[layers.length - 1].z : Math.max(state.profile.bedZ, z0 + 1);
  const bands = html`${state.overrides.ranges.map((range) => {
    const box = bandFractions(range.zFrom, range.zTo, z0, z1);
    return html`<div class="range-band" style="top:${(box.top * 100).toFixed(2)}%;height:${(box.height * 100).toFixed(2)}%"></div>`;
  })}`;
  const slider = document.querySelector("#rangeBands");
  const viewport = document.querySelector("#viewportBands");
  if (slider) setHtml(slider, bands);
  if (viewport) {
    setHtml(viewport, bands);
    viewport.toggleAttribute("hidden", state.overrides.ranges.length === 0);
  }
}

export const gcodeLoads = new WeakMap<SliceResponse, Promise<string>>();

export const gcodeIndex = new WeakMap<SliceResponse, LayerGcode>();

/** The engine parks the G-code body; fetch it on first use, once per result. */
export function loadGcode(result: SliceResponse): Promise<string> {
  let load = gcodeLoads.get(result);
  if (!load) {
    load = result.gcode || !result.gcodeToken ? Promise.resolve(result.gcode ?? "") : fetchStoredGcode(result.gcodeToken);
    gcodeLoads.set(result, load);
    load.then((text) => {
      gcodeIndex.set(result, indexLayerGcode(text));
      if (state.result !== result) return;
      paintPlayback();
      paintGcode();
    }, (err) => {
      if (state.result !== result) return;
      state.error = err instanceof Error ? err.message : String(err);
      renderChrome();
    });
  }
  return load;
}

/** Per-layer G-code once loaded. With load, starts fetching it if needed. */
export function layerGcode(load = false): LayerGcode | null {
  const result = state.result;
  if (!result) return null;
  if (load) void loadGcode(result);
  return gcodeIndex.get(result) ?? null;
}

export const decoded = new WeakMap<PreviewLayer, PreviewPath[]>();
const onPlate = new WeakMap<PreviewLayer, { key: string; paths: PreviewPath[] }>();

/**
 * One layer's paths as objects. Decoded on first use, only for layers that are drawn.
 * A plate's paths are each in their object's part frame, so they come back moved by
 * each object's shown offset: on the bed, where the 2D view and playback read them.
 */
export function pathsOf(layer: PreviewLayer): PreviewPath[] {
  let paths = decoded.get(layer);
  if (!paths) {
    paths = decodePaths(layer.paths, layer.z);
    decoded.set(layer, paths);
  }
  if (!state.result?.objects) return paths;
  const offsets = objectShownOffsets();
  const key = offsets.join(";");
  const held = onPlate.get(layer);
  if (held?.key === key) return held.paths;
  const moved = paths.map((path) => {
    const [dx, dy] = offsets[path.object ?? 0] ?? [0, 0];
    return dx || dy ? { ...path, pts: path.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) } : path;
  });
  onPlate.set(layer, { key, paths: moved });
  return moved;
}

/**
 * Where each object of a plate result is drawn: its reply offset plus any X/Y move of
 * that object since the slice. One object at the origin when the result is not a plate.
 */
/**
 * The stress cells for the plate object at `index` of the preview, when the
 * last sliced study was of that object.
 */
export function previewStressCells(index: number): StressCells | null {
  const objects = state.result?.objects;
  if (!objects) return stressCellsFor();
  const id = objects[index]?.id;
  return id ? stressCellsFor(id) : null;
}

let stressShown: StressCells | null | undefined;

/** A new sliced study repaints the Preview in its colours. */
onStressCells(() => draw());

/**
 * Keeps the 3D lookup, the colour menu and its note in step with the last
 * sliced study. Stress and safety are offered only while there is one.
 */
export function syncStressColour() {
  const cells = stressCellsFor();
  if (cells !== stressShown) {
    stressShown = cells;
    fx.view3d.setStressField(cells, (object: number) => previewStressCells(object) !== null);
  }
  for (const value of ["stress", "safety"]) {
    const option = document.querySelector<HTMLOptionElement>(`#colorBy option[value="${value}"]`);
    if (!option) continue;
    option.disabled = !cells;
    option.title = cells ? "" : STRESS_NEEDS_RESULT;
  }
  const note = document.querySelector<HTMLElement>("#colorStressNote");
  if (!note) return;
  const on = readsStress(state.colorMode);
  note.hidden = !on && !!cells;
  if (!cells) {
    note.textContent = STRESS_NEEDS_RESULT;
    return;
  }
  const scale = state.colorMode === "safety"
    ? "Safety factor: red at 1 or under, green at 3 or over."
    : `Stress in the beads, 0 to ${cells.peakMpa.toFixed(cells.peakMpa < 10 ? 2 : 1)} MPa.`;
  note.textContent = scale;
}

export function objectShownOffsets(): [number, number][] {
  const objects = state.result?.objects;
  if (!objects) return [[0, 0]];
  const live = new Map(livePlate().map((obj) => [obj.id, obj]));
  return objects.map((view) => {
    const sliced = session.slicedObjects?.find((s) => s.id === view.id)?.bed ?? null;
    const obj = live.get(view.id);
    if (!sliced || !obj) return replyOffset(view.offset);
    const t = objectPlacement(obj).pose.translation;
    return shownBedOffset(sliced, { translation: [t[0], t[1]], orientKey: obj.orient.join(","), scale: obj.partScale, meshEpoch: session.meshEpoch });
  });
}

export function movesNow(): PlayPoint[] {
  const layer = state.result?.layers[state.layer];
  if (!layer) return [];
  return layerMoves(pathsOf(layer), layer.z, layer.height);
}

/** A preview point where the reply's G-code prints it: the G-code is in bed coordinates. */
function onBed(point: PlayPoint | undefined): PlayPoint | undefined {
  const [dx, dy] = replyOffset(state.result?.offset);
  return point && (dx || dy) ? { ...point, x: point.x + dx, y: point.y + dy } : point;
}

export function paintPlayback() {
  const moves = movesNow();
  const max = Math.max(0, moves.length - 1);
  state.move = Math.max(0, Math.min(max, state.move));
  const slider = document.querySelector<HTMLInputElement>("#move");
  const readout = document.querySelector("#playReadout");
  const play = document.querySelector<HTMLButtonElement>("#play");
  if (slider) {
    const maxStr = String(max);
    const valueStr = String(moves.length ? state.move : 0);
    if (slider.max !== maxStr) slider.max = maxStr;
    if (slider.value !== valueStr) slider.value = valueStr;
    slider.disabled = moves.length === 0;
  }
  if (play) {
    play.textContent = state.playing ? "Pause" : "Play";
    play.disabled = moves.length === 0;
  }
  const point = moves[state.move];
  if (!readout) return;
  if (!point) {
    readout.textContent = "";
    return;
  }
  const gcode = layerGcode()?.layer(state.result?.layers[state.layer]?.index ?? state.layer) ?? [];
  const hit = matchGcodeLine(gcode, onBed(point));
  const line = hit >= 0 ? gcode[hit] : undefined;
  const feed = line?.feed ?? point.feed;
  const e = line?.e ?? point.e;
  const label = FEATURE_LABEL[point.kind] ?? point.kind;
  readout.textContent = `${label} · ${feed.toFixed(0)} mm/s · E ${e.toFixed(3)}`;
}

export function paintGcode() {
  const pane = document.querySelector("#gcodePane");
  const stage = document.querySelector("#stage");
  if (!pane || !stage) return;
  const on = state.stage === "gcode";
  pane.toggleAttribute("hidden", !on);
  stage.classList.toggle("tab-gcode", on);
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((el) => {
    const pressed = el.dataset.tab === state.stage;
    el.setAttribute("aria-pressed", pressed ? "true" : "false");
    el.setAttribute("aria-selected", pressed ? "true" : "false");
    el.classList.toggle("on", pressed);
  });
  if (!on) return;
  const layer = state.result?.layers[state.layer];
  const doc = layerGcode(true);
  const lines = layer ? doc?.layer(layer.index) ?? [] : [];
  if (!state.result || !doc) {
    pane.innerHTML = "";
    return;
  }
  if (lines.length === 0) {
    pane.innerHTML = `<div class="meta">No ;LAYER block in this G-code.</div>`;
    return;
  }
  const point = movesNow()[state.move];
  const active = matchGcodeLine(lines, onBed(point));
  // One text block and one bar: a div per line cost 50-90 ms of layout per layer step on a 5k-line layer.
  setHtml(pane, html`<div class="gcode-mark" hidden></div><pre class="gcode-text">${lines.map((line) => line.text).join("\n")}</pre>`);
  markGcodeLine(pane as HTMLElement, active, "center");
}

export function syncGcodeHighlight() {
  const pane = document.querySelector<HTMLElement>("#gcodePane");
  if (!pane || state.stage !== "gcode" || !pane.querySelector(".gcode-text")) return;
  const layer = state.result?.layers[state.layer];
  const parsed = layer ? layerGcode()?.layer(layer.index) ?? [] : [];
  markGcodeLine(pane, matchGcodeLine(parsed, onBed(movesNow()[state.move])), "nearest");
}

/** Put the bar under line `active` and scroll it into view, from line height alone. */
function markGcodeLine(pane: HTMLElement, active: number, block: "center" | "nearest") {
  const mark = pane.querySelector<HTMLElement>(".gcode-mark");
  if (!mark) return;
  mark.hidden = active < 0;
  if (active < 0) return;
  mark.style.setProperty("--gline", String(active));
  const style = getComputedStyle(pane);
  const pad = parseFloat(style.paddingTop);
  const lh = parseFloat(style.lineHeight);
  const top = pad + active * lh;
  if (block === "center") pane.scrollTop = top - (pane.clientHeight - lh) / 2;
  else if (top < pane.scrollTop) pane.scrollTop = top - pad;
  else if (top + lh > pane.scrollTop + pane.clientHeight) pane.scrollTop = top + lh + pad - pane.clientHeight;
}

/** The histogram bars for one result, size, and palette. A slider step only repaints the current-layer marker over them. */
let spark: ReturnType<typeof sparkBars> | null = null;

function sparkBars(layers: PreviewLayer[], width: number, height: number, dpr: number, colors: ReturnType<typeof themeColors>, palette: string) {
  const seconds = layers.map((layer) => layer.seconds ?? 0);
  const kinds = layerClasses(seconds);
  const bars = document.createElement("canvas");
  bars.width = width;
  bars.height = height;
  const g = bars.getContext("2d")!;
  const max = seconds.reduce((m, s) => Math.max(m, s), 0.001);
  const gap = seconds.length > 80 ? 0 : 1 * dpr;
  const barW = width / Math.max(1, seconds.length);
  const heights = seconds.map((value, i) => {
    const kind = kinds[i];
    g.fillStyle = kind === "slow" ? colors.slow : kind === "fast" ? colors.fast : colors.spark;
    const h = Math.max(dpr, (value / max) * (height - 3 * dpr));
    g.fillRect(i * barW, height - h, Math.max(dpr, barW - gap), h);
    return h;
  });
  return { layers, width, height, palette, bars, heights, barW, gap };
}

export function paintSpark() {
  const canvasEl = document.querySelector<HTMLCanvasElement>("#spark");
  if (!canvasEl) return;
  const layers = state.result?.layers ?? [];
  const rect = canvasEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  // Prepare hides the chart, so the box is 0×0. A 1×1 bitmap then stretches into a solid bar when Preview shows it.
  const width = Math.floor(rect.width * dpr);
  const height = Math.floor(rect.height * dpr);
  if (width < 1 || height < 1) return;
  if (canvasEl.width !== width) canvasEl.width = width;
  if (canvasEl.height !== height) canvasEl.height = height;
  const colors = themeColors();
  const palette = `${colors.slow} ${colors.fast} ${colors.spark}`;
  if (spark?.layers !== layers || spark.width !== width || spark.height !== height || spark.palette !== palette) {
    spark = sparkBars(layers, width, height, dpr, colors, palette);
  }
  const here = layers[state.layer];
  const g = canvasEl.getContext("2d");
  if (!g) return;
  g.clearRect(0, 0, width, height);
  if (layers.length === 0) return;
  g.drawImage(spark.bars, 0, 0);
  if (!here) return;
  const h = spark.heights[state.layer];
  g.strokeStyle = colors.teal;
  g.lineWidth = Math.max(1, dpr);
  g.strokeRect(state.layer * spark.barW + 0.5, height - h, Math.max(dpr, spark.barW - spark.gap) - 1, h - 1);
}

export function stopPlay() {
  state.playing = false;
  window.cancelAnimationFrame(session.playTimer);
  const play = document.querySelector<HTMLButtonElement>("#play");
  if (play) {
    play.textContent = "Play";
    play.disabled = movesNow().length === 0;
  }
}

export function togglePlay() {
  if (state.playing) {
    stopPlay();
    return;
  }
  const moves = movesNow();
  if (moves.length === 0) return;
  layerGcode(true);
  if (state.move >= moves.length - 1) state.move = 0;
  state.playing = true;
  paintPlayback();
  // One move per 40 ms as before, driven by animation frames so it stops while the window is hidden.
  let last = performance.now();
  let owed = 0;
  const frame = (now: number) => {
    if (!state.playing) return;
    owed = Math.min(owed + (now - last), 200);
    last = now;
    const steps = Math.floor(owed / 40);
    if (steps > 0) {
      owed -= steps * 40;
      const n = movesNow().length;
      if (state.move >= n - 1) {
        stopPlay();
        paintPlayback();
        return;
      }
      state.move = Math.min(n - 1, state.move + steps);
      paintPlayback();
      syncGcodeHighlight();
      draw();
    }
    session.playTimer = window.requestAnimationFrame(frame);
  };
  session.playTimer = window.requestAnimationFrame(frame);
}

export function scrub(next: number) {
  const max = Math.max(0, (state.result?.layers.length ?? 1) - 1);
  const prev = state.layer;
  state.layer = Math.max(state.rangeLow, Math.min(max, next));
  const layers = state.result?.layers;
  if (layers?.length) session.chosenZ = { high: layers[state.layer].z, low: layers[state.rangeLow].z };
  if (state.layer !== prev) {
    state.move = 0;
    stopPlay();
  }
  const readout = document.querySelector("#layerReadout");
  if (readout) readout.innerHTML = layerReadout();
  const resolvedNode = document.querySelector("#resolved");
  if (resolvedNode && state.blendKind === "byLayer") resolvedNode.innerHTML = paramTable(resolved(currentWeight(), state.layerHeight, undefined, undefined, state.profile.speeds));
  paintSlider();
  paintSpark();
  paintPlayback();
  paintGcode();
  draw();
}

export function setView(mode: typeof state.viewMode, source: "user" | "auto" = "auto") {
  if (source === "user") session.previewViewChosen = mode;
  if (mode === "flat") session.paintUi?.stop();
  state.viewMode = mode;
  const stage = document.querySelector("#stage")!;
  stage.classList.remove("mode-flat", "mode-split", "mode-solid");
  stage.classList.add(`mode-${mode}`);
  document.querySelectorAll<HTMLButtonElement>("#toolRail [data-mode]").forEach((el) => {
    el.setAttribute("aria-pressed", el.dataset.mode === mode ? "true" : "false");
  });
  resize();
}

export function setStage(stage: "prepare" | "preview" | "gcode" | "model" | "pose") {
  const leavingModel = state.stage === "model" && stage !== "model";
  const enteringModel = state.stage !== "model" && stage === "model";
  if (leavingModel) {
    flushEdit();
    modelApi()?.leaveModel();
  }
  if (enteringModel) {
    flushEdit();
    beginModelVisit();
  }
  // Leaving Pose lands its last edit as one step, as leaving Model does. Pose never moves the print layout.
  if (state.stage === "pose" && stage !== "pose") flushEdit();
  state.stage = stage;
  const settingsPanel = document.querySelector<HTMLElement>("#left");
  const posePanel = document.querySelector<HTMLElement>("#posePanel");
  if (settingsPanel) settingsPanel.hidden = stage === "pose";
  if (posePanel) posePanel.hidden = stage !== "pose";
  paintRailStage(stage);
  document.querySelector<HTMLElement>("#prepareBody")!.hidden = stage !== "prepare";
  document.querySelector<HTMLElement>("#modelBody")!.hidden = stage !== "model";
  document.querySelector<HTMLElement>("#previewBody")!.hidden = stage !== "preview";
  const poseBody = document.querySelector<HTMLElement>("#poseBody");
  if (poseBody) poseBody.hidden = stage !== "pose";
  document.querySelector(".stage-tools")?.toggleAttribute("hidden", stage === "prepare" || stage === "model" || stage === "pose");
  if (stage === "pose") void import("./pose").then(({ showPose }) => { if (state.stage === "pose") showPose(); });
  if (stage !== "preview") session.paintUi?.stop();
  if (stage !== "prepare") {
    session.seamUi?.stop();
    session.reinforceUi?.stop();
  }
  if (stage === "preview" && session.previewViewChosen == null) {
    const mode = freshPreviewMode(session.previewViewChosen);
    if (state.viewMode !== mode) setView(mode);
  }
  syncEmptyState(!!state.mesh);
  paintSectionChrome();
  paintGcode();
  paintStatus();
  resize();
  paintSpark();
  // Model shows its solid once it has loaded: at once when it is there, else as its module mounts (an empty frame till then).
  if (stage === "model") {
    if (modelApi()) modelApi()!.showModel();
    else withModel(() => undefined);
  }
  if (enteringModel) showModelPause(!!state.result);
  else if (leavingModel) {
    if (stage === "prepare" && modelVisitChanged()) session.askSlice = true;
    showModelPause(false);
    paintStatus();
  }
  if (leavingModel) resumeAuto();
}

/** How long the "Slicing paused" line stays before it becomes the dot beside Slice. */
const MODEL_PAUSE_MS = 4000;
let modelPauseTimer = 0;

/** A slice already on screen waits while Model is open. The line shows for four seconds, then a dot by Slice. */
function showModelPause(on: boolean) {
  const chip = document.querySelector<HTMLElement>("#modelPaused");
  const dot = document.querySelector<HTMLElement>("#slicePauseDot");
  window.clearTimeout(modelPauseTimer);
  modelPauseTimer = 0;
  if (!on) {
    chip?.setAttribute("hidden", "");
    dot?.setAttribute("hidden", "");
    return;
  }
  chip?.removeAttribute("hidden");
  dot?.setAttribute("hidden", "");
  modelPauseTimer = window.setTimeout(() => {
    chip?.setAttribute("hidden", "");
    if (state.stage === "model") dot?.removeAttribute("hidden");
  }, MODEL_PAUSE_MS);
}

/** Leaving the Model tab: the change made there slices once, as if it had just happened. */
function resumeAuto() {
  if (!session.autoDeferred) return;
  session.autoDeferred = false;
  if (stale() || !state.result) fx.scheduleAuto();
}

export function setHelp(open: boolean) {
  state.help = open;
  const sheet = document.querySelector<HTMLElement>("#help")!;
  sheet.hidden = !open;
  // The sheet resets to this workspace's groups and puts the cursor in its search box.
  if (open) document.dispatchEvent(new CustomEvent("lime-help-opened"));
  // A hidden search box must not keep the keyboard, or the next ? would be typed into it.
  else if (sheet.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
}

/** By region is one plane across the plate: every printed object's box together, or the placed part's alone. */
export function placedAxisBounds(): AxisBounds | null {
  const placed = state.placed?.bounds ?? null;
  if (!placed || state.plate.objects.length < 2) return placed;
  return plateUnionBounds(printedObjects(livePlate()), state.profile.bedX, state.profile.bedY) ?? placed;
}

export function realignSplit(reason: SplitSync) {
  const bounds = placedAxisBounds();
  const before = state.atMm;
  const outside = !!bounds && splitOutside(before, bounds, state.axis);
  state.atMm = nextSplitAt(reason, before, bounds, state.axis, state.splitCustom);
  if (reason === "load" || reason === "axis" || outside) state.splitCustom = false;
}

/** A split the user typed or dragged lands on the mesh: the plane is clamped to the bounds, not refused. */
export function commitSplit(at: number) {
  noteEdit();
  const bounds = placedAxisBounds();
  state.atMm = bounds ? roundSplit(clampSplit(at, bounds, state.axis)) : roundSplit(at);
  state.splitCustom = true;
  syncSplitField(true);
  const node = document.querySelector("#resolved");
  if (node && state.blendKind === "byRegion") node.innerHTML = paramTable(resolved(currentWeight(), state.layerHeight, undefined, undefined, state.profile.speeds));
  markStale();
}

export function syncSplitField(force = false) {
  const input = document.querySelector<HTMLInputElement>("#at");
  if (!input) return;
  if (!force && document.activeElement === input) return;
  if (Math.abs(Number(input.value) - state.atMm) < 0.049) return;
  input.value = state.atMm.toFixed(1);
}

/** The move readout without its snap note, and what the drag is snapped to, for the readout. */
let moveHud = "";
let snapNote = "";

/** The text a turn holds in `state.poseHud`: the gesture holds snapshots back, and its readout is at the grip, not here. */
let turnHud = "";

/** Mark a turn under way (a ring, a grab, a Turn field's scrub). The readout is drawn at the ring's grip (decision D4). */
export function holdTurn(text: string) {
  state.poseHud = text;
  turnHud = text;
  paintGizmoReadout();
}

export function paintGizmoReadout() {
  const tool = document.querySelector<HTMLElement>("#toolRail")?.dataset.tool;
  const rotate = tool === "rotate";
  const scale = tool === "scale";
  paintGizmoNudge(rotate, scale, tool === "move" || rotate || scale);
  const el = document.querySelector<HTMLElement>("#gizmoReadout");
  if (!el) return;
  // A move or a scale reads out here; a turn reads out at its grip.
  const hud = state.stage === "prepare" && state.placed && state.poseHud !== turnHud ? state.poseHud : "";
  el.hidden = !hud;
  el.textContent = hud;
}

/** The fine nudge row belongs to Move, Rotate, and Scale; with none of them on, the rail stays icons only. */
function paintGizmoNudge(rotate: boolean, scale: boolean, toolOn: boolean) {
  const nudgeEl = document.querySelector<HTMLElement>("#gizmoNudge");
  if (!nudgeEl) return;
  const poseMove = state.stage === "pose" && document.querySelector<HTMLButtonElement>('#toolRail [data-pose-tool="move"]')?.getAttribute("aria-pressed") === "true" && !!state.plate.selectedId;
  const show = poseMove || (state.stage === "prepare" && !!state.placed && toolOn);
  nudgeEl.hidden = !show;
  const unit = scale ? "1%" : rotate ? "1°" : "0.1 mm";
  for (const button of nudgeEl.querySelectorAll<HTMLButtonElement>("button")) {
    const axis = (button.dataset.axis ?? "").toUpperCase();
    const dir = button.dataset.sign === "-1" ? "−" : "+";
    const what = scale ? "scale" : axis;
    button.dataset.tip = `Nudge ${what} ${dir}${unit}`;
    button.setAttribute("aria-label", `Nudge ${what} ${dir}${unit}`);
  }
}

/** Write one step of the uniform part scale and return how many percent actually landed. */
function applyScaleDelta(deltaPercent: number): number {
  const before = Math.round(state.partScale * 100);
  const next = clampPartPercent(before + deltaPercent);
  const accepted = next - before;
  if (accepted !== 0) {
    state.partScale = next / 100;
    const input = document.querySelector<HTMLInputElement>("#partScale");
    if (input && document.activeElement !== input) input.value = String(next);
    applyPlace(false);
  }
  state.poseHud = `Scale ${next}%`;
  paintGizmoReadout();
  return accepted;
}

/** A 0.1 mm design-space nudge from the rail, one undo step. Here, not in pose-move.ts, so Pose's Move card loads with Pose. */
function nudgePose(axis: "x" | "y" | "z", sign: number): void {
  if (!state.plate.selectedId || sign === 0) return;
  beginEdit();
  const moved = nudgeAssembled(axis, sign * 0.1);
  if (!moved) cancelEdit();
  else flushEdit();
}

/** One fine gizmo step. Move is 0.1 mm; Rotate is 1°. Hit targets stay as they are. */
export function stepGizmo(axis: "x" | "y" | "z", sign: number) {
  if (state.stage === "pose") {
    nudgePose(axis, sign);
    return;
  }
  if (!state.sourcePos || !state.placed) return;
  const tool = document.querySelector<HTMLElement>("#toolRail")?.dataset.tool;
  const nudge = gizmoNudge(tool, sign);
  if (nudge.amount === 0) return;
  // --- Assemblies M5. The assembly view moves the part where it sits in the assembly, with what sits on it.
  if (assemblyView.on) {
    if (nudge.kind !== "move") return;
    beginEdit();
    nudgeAssembled(axis, nudge.amount);
    flushEdit();
    return;
  }
  if (nudge.kind === "scale") {
    const before = Math.round(state.partScale * 100);
    if (clampPartPercent(before + nudge.amount) === before) return;
  }
  beginEdit();
  if (nudge.kind === "rotate") {
    const spin = axis === "x" ? rotX : axis === "y" ? rotY : rotZ;
    turnTo(matMul(spin(nudge.amount), heldOrient()));
    endTurn();
    prepare.flashTurn(axis, nudge.amount);
  } else if (nudge.kind === "scale") {
    applyScaleDelta(nudge.amount);
    state.poseHud = "";
  } else {
    nudgePlacement(axis, nudge.amount);
  }
  flushEdit();
  state.poseHud = "";
  paintGizmoReadout();
  renderChrome();
}

export function syncPreviewPending() {
  // An early preview is the new slice's own toolpaths, so it is drawn sharp.
  document.querySelector("#pane3d")?.classList.toggle("is-pending", viewportPending(state.busy && !earlyOnScreen(), !!state.result));
}

/** The Prepare cut and its boxes: all of the plate, so a move or turn of any object may resize them. */
export function syncCut() {
  const placed = placedAxisBounds();
  fx.prepare.setSplit(state.blendKind === "byRegion" && placed ? { axis: state.axis, at: state.atMm, bounds: placed } : null);
}

export function syncPlanes() {
  const show = state.blendKind === "byRegion";
  const placed = placedAxisBounds();
  syncCut();
  const model = state.result
    ? { min: state.result.mesh.min, max: state.result.mesh.max }
    : placed
      ? { min: [...placed.min], max: [...placed.max] }
      : null;
  if (model) fx.view3d.setModel(model.min, model.max);
  fx.view3d.setGhost(state.result ? null : state.placed);
  fx.view3d.setPlane(show && model ? { axis: state.axis, at: splitInReply() } : null);
  syncSplitField();
  paintGizmoReadout();
}

export function paintRegionOverlay(
  mesh: { min: number[]; max: number[] },
  map: (x: number, y: number) => [number, number],
  dpr: number,
) {
  const colors = themeColors();
  const at = splitInReply();
  const x0 = mesh.min[0];
  const x1 = mesh.max[0];
  const y0 = mesh.min[1];
  const y1 = mesh.max[1];
  const fill = (xa: number, ya: number, xb: number, yb: number, color: string) => {
    const [px, py] = map(xa, ya);
    const [qx, qy] = map(xb, yb);
    fx.ctx.save();
    fx.ctx.globalAlpha = 0.18;
    fx.ctx.fillStyle = color;
    fx.ctx.fillRect(Math.min(px, qx), Math.min(py, qy), Math.abs(qx - px), Math.abs(qy - py));
    fx.ctx.restore();
  };
  const text = (x: number, y: number, label: string, color: string) => {
    const [px, py] = map(x, y);
    fx.ctx.fillStyle = color;
    fx.ctx.font = `600 ${Math.round(12 * dpr)}px IBM Plex Sans, sans-serif`;
    fx.ctx.textAlign = "center";
    fx.ctx.textBaseline = "middle";
    fx.ctx.fillText(label, px, py);
  };
  fx.ctx.lineWidth = Math.max(2, 2 * dpr);
  fx.ctx.strokeStyle = colors.text;
  fx.ctx.beginPath();
  if (state.axis === "x") {
    if (at > x0 + 0.4) fill(x0, y0, Math.min(at, x1), y1, colors.amber);
    if (at < x1 - 0.4) fill(Math.max(at, x0), y0, x1, y1, colors.teal);
    const [lx, ly1] = map(at, y0);
    const [, ly2] = map(at, y1);
    fx.ctx.moveTo(lx, ly1);
    fx.ctx.lineTo(lx, ly2);
    fx.ctx.stroke();
    if (at > x0 + 1) text((x0 + Math.min(at, x1)) / 2, (y0 + y1) / 2, "toughness", colors.amber);
    if (at < x1 - 1) text((Math.max(at, x0) + x1) / 2, (y0 + y1) / 2, "speed", colors.teal);
    return;
  }
  if (at > y0 + 0.4) fill(x0, y0, x1, Math.min(at, y1), colors.amber);
  if (at < y1 - 0.4) fill(x0, Math.max(at, y0), x1, y1, colors.teal);
  const [lx, ly] = map(x0, at);
  const [lx2] = map(x1, at);
  fx.ctx.moveTo(lx, ly);
  fx.ctx.lineTo(lx2, ly);
  fx.ctx.stroke();
  if (at > y0 + 1) text((x0 + x1) / 2, (y0 + Math.min(at, y1)) / 2, "toughness", colors.amber);
  if (at < y1 - 1) text((x0 + x1) / 2, (Math.max(at, y0) + y1) / 2, "speed", colors.teal);
}

/** The 2D camera. `fit` frames the current layer; `user` is a pan or zoom. */
interface FlatCamera {
  result: SliceResponse;
  layer: number;
  mode: "fit" | "user";
  view: FlatView;
  w: number;
  h: number;
  /** Fit was asked for, so the next draw frames this layer even if the zoom was close. */
  force: boolean;
}

let flatCamera: FlatCamera | null = null;
let flatPan: { id: number; x: number; y: number } | null = null;
const flatPointers = new Map<number, { x: number; y: number }>();
let flatPinch: { dist: number; midX: number; midY: number } | null = null;

/** Bounds of the strokes on this layer, in the coordinates `map` draws. */
function drawnLayerBounds(dx: number, dy: number): XyBounds | null {
  const layer = state.result?.layers[state.layer];
  if (!layer) return null;
  let bounds: XyBounds | null = null;
  for (const path of pathsOf(layer)) {
    if (state.hidden.has(path.kind)) continue;
    if (path.kind === "travel" && !state.showTravel) continue;
    for (const [x, y] of path.pts) {
      const wx = x + dx;
      const wy = y + dy;
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue;
      if (!bounds) bounds = { minX: wx, minY: wy, maxX: wx, maxY: wy };
      else {
        if (wx < bounds.minX) bounds.minX = wx;
        if (wy < bounds.minY) bounds.minY = wy;
        if (wx > bounds.maxX) bounds.maxX = wx;
        if (wy > bounds.maxY) bounds.maxY = wy;
      }
    }
  }
  return bounds;
}

function flatPad(): number {
  return FLAT_PAD_CSS * (window.devicePixelRatio || 1);
}

function syncFlatTools() {
  const on = !!state.result?.layers[state.layer];
  for (const id of ["#flatFit", "#flatZoomIn", "#flatZoomOut"]) {
    document.querySelector<HTMLButtonElement>(id)?.toggleAttribute("disabled", !on);
  }
}

/** Frame the layer that is about to be drawn. A user pan or zoom is kept until the layer would leave the canvas. */
function syncFlatCamera(bounds: XyBounds): FlatView {
  const w = fx.canvas.width;
  const h = fx.canvas.height;
  const pad = flatPad();
  const result = state.result!;
  if (!flatCamera || flatCamera.result !== result || flatCamera.force) {
    flatCamera = { result, layer: state.layer, mode: "fit", view: fitFlatView(bounds, w, h, pad), w, h, force: false };
    return flatCamera.view;
  }
  const sizeChanged = flatCamera.w !== w || flatCamera.h !== h;
  const layerChanged = flatCamera.layer !== state.layer;
  if (flatCamera.mode === "fit") {
    flatCamera.view = sizeChanged ? fitFlatView(bounds, w, h, pad) : frameFlatView(flatCamera.view, bounds, w, h, pad, "fit");
  } else if (layerChanged) {
    flatCamera.view = frameFlatView(flatCamera.view, bounds, w, h, pad, "user");
  }
  flatCamera.layer = state.layer;
  flatCamera.w = w;
  flatCamera.h = h;
  return flatCamera.view;
}

function userFlatView(): FlatView | null {
  if (!flatCamera || !state.result) return null;
  flatCamera.mode = "user";
  return flatCamera.view;
}

export function fitFlatLayer() {
  if (!flatCamera || !state.result) return;
  flatCamera.mode = "fit";
  flatCamera.force = true;
  draw();
}

function zoomFlatStep(factor: number) {
  const view = userFlatView();
  if (!view || !flatCamera) return;
  const w = fx.canvas.width;
  const h = fx.canvas.height;
  flatCamera.view = zoomFlat(view, w, h, w / 2, h / 2, factor);
  draw();
}

export function previewMap(mesh: { min: number[]; max: number[] }) {
  const w = fx.canvas.width;
  const h = fx.canvas.height;
  const dpr = window.devicePixelRatio || 1;
  const [dx, dy] = shownOffset();
  const bounds = drawnLayerBounds(dx, dy) ?? {
    minX: mesh.min[0] + dx,
    minY: mesh.min[1] + dy,
    maxX: mesh.max[0] + dx,
    maxY: mesh.max[1] + dy,
  };
  const view = state.result ? syncFlatCamera(bounds) : fitFlatView(bounds, w, h, flatPad());
  syncFlatTools();
  fx.canvas.dataset.flatMode = flatCamera?.mode ?? "fit";
  fx.canvas.dataset.flatScale = view.scale.toFixed(4);
  const map = (x: number, y: number): [number, number] => mapFlat(view, w, h, x + dx, y + dy);
  const unmap = (px: number, py: number): [number, number] => {
    const [x, y] = unmapFlat(view, w, h, px, py);
    return [x - dx, y - dy];
  };
  return { map, unmap, dpr, scale: view.scale };
}

/**
 * Reply offset plus any X/Y move since that slice. Rotation and scale wait for a new reply.
 * A plate's reply frame is the bed: each object moves by its own offset instead.
 */
function shownOffset(): [number, number] {
  if (state.result?.objects) return [0, 0];
  const pose = state.placed?.pose;
  return shownBedOffset(session.slicedBed, {
    translation: [pose?.translation[0] ?? 0, pose?.translation[1] ?? 0],
    orientKey: state.orient.join(","),
    scale: state.partScale,
    meshEpoch: session.meshEpoch,
  });
}

/**
 * The printed part's box in bed millimetres: the reply's mesh where it is drawn, or every plate object's
 * box at its own shown offset. Supports and the skirt are not in the mesh, so they are not in the size.
 */
export function printedBox(): Box | null {
  const result = state.result;
  if (!result) return null;
  const parts = result.objects ?? [result.mesh];
  const offsets = result.objects ? objectShownOffsets() : [shownOffset()];
  return unionBox(parts.map((part, i) => {
    const [dx, dy] = offsets[i] ?? [0, 0];
    return { min: [part.min[0] + dx, part.min[1] + dy, part.min[2]], max: [part.max[0] + dx, part.max[1] + dy, part.max[2]] };
  }));
}

/** `state.atMm` is a bed coordinate. The preview draws the reply frame, where the plane sits at minus the shown offset. */
function splitInReply(): number {
  const [dx, dy] = shownOffset();
  return state.atMm - (state.axis === "x" ? dx : dy);
}

function splitOnBed(at: number): number {
  const [dx, dy] = shownOffset();
  return at + (state.axis === "x" ? dx : dy);
}

export function canvasPx(ev: { clientX: number; clientY: number }) {
  const rect = fx.canvas.getBoundingClientRect();
  return {
    x: (ev.clientX - rect.left) * (fx.canvas.width / Math.max(1, rect.width)),
    y: (ev.clientY - rect.top) * (fx.canvas.height / Math.max(1, rect.height)),
  };
}

export const endRegionDrag = () => { session.drag2d = false; };

export function resize() {
  const rect = fx.canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (rect.width >= 1 && rect.height >= 1) {
    fx.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    fx.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  }
  fx.view3d.resize();
  fx.prepare.resize();
  fx.model?.resize();
  if (window.innerWidth < 1200 && state.viewMode === "split") setView("solid");
  draw();
}

export function previewCenter(): Vec3 | null {
  const mesh = state.result?.mesh;
  if (mesh) {
    return [
      (mesh.min[0] + mesh.max[0]) / 2,
      (mesh.min[1] + mesh.max[1]) / 2,
      (mesh.min[2] + mesh.max[2]) / 2,
    ];
  }
  if (!state.placed) return null;
  const { bounds } = state.placed;
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
}

export function sectionLimit() {
  const mesh = state.result?.mesh;
  if (mesh) return sectionReach(mesh.min, mesh.max);
  if (state.placed) {
    const { bounds } = state.placed;
    return sectionReach(bounds.min, bounds.max);
  }
  return 100;
}

export function activeSection(): SectionSpec | null {
  if (!state.sectionOn) return null;
  return { normal: state.sectionNormal, offset: state.sectionOffset };
}

export function sectionKeeps(x: number, y: number, z: number) {
  const spec = activeSection();
  const center = previewCenter();
  if (!spec || !center) return true;
  return keepsPoint([x, y, z], center, spec);
}

export function paintSectionChrome() {
  const preview = state.stage === "preview";
  const on = state.sectionOn;
  document.querySelector<HTMLElement>("#sectionChip")!.hidden = !(preview && on);
  document.querySelector<HTMLInputElement>("#sectionOn")!.checked = on;
  syncSection();
  const axis = document.querySelector<HTMLSelectElement>("#sectionAxis")!;
  if (document.activeElement !== axis) axis.value = sectionAxis(state.sectionNormal);
  const slider = document.querySelector<HTMLInputElement>("#sectionOffset")!;
  const reach = sectionLimit();
  slider.min = (-reach).toFixed(2);
  slider.max = reach.toFixed(2);
  if (document.activeElement !== slider) slider.value = String(state.sectionOffset);
  const readout = document.querySelector<HTMLElement>("#sectionReadout")!;
  const hud = preview && on ? state.sectionHud : "";
  readout.hidden = !hud;
  readout.textContent = hud;
}

/** A bead is drawn at this share of its width, so the dark stage shows between neighbours. */
const BEAD_GAP_SHARE = 0.88;
/** Narrowest bead in CSS pixels, so a part zoomed far out still shows its lines. */
const MIN_BEAD_PX = 1.5;
/** Opacity of the part of a layer the playhead has not reached. */
const AHEAD_ALPHA = 0.3;

export function draw() {
  syncPreviewPending();
  const w = fx.canvas.width;
  const h = fx.canvas.height;
  fx.ctx.setTransform(1, 0, 0, 1, 0, 0);
  const colors = themeColors();
  fx.ctx.fillStyle = colors.stage;
  fx.ctx.fillRect(0, 0, w, h);
  const layer = state.result?.layers[state.layer];
  const mesh = state.result?.mesh;
  if (!layer || !mesh) {
    flatMeasure?.render(null);
    sync3d();
    return;
  }
  const { map, scale, dpr } = previewMap(mesh);
  const played = movesNow()[state.move];
  // The playhead dims what is still ahead of it. At rest on the layer's start nothing has been played, so the layer stays at full strength.
  const dimsAhead = state.playing || state.move > 0;
  const section = activeSection();
  const center = previewCenter();
  const layerZ = layer.z;
  const layerH = layer.height;
  const stressOn = readsStress(state.colorMode);
  const shownOffsets = stressOn ? objectShownOffsets() : [];
  pathsOf(layer).forEach((path, pathIndex) => {
    if (state.hidden.has(path.kind)) return;
    if (path.kind === "travel" && !state.showTravel) return;
    const cut = !played || !dimsAhead ? path.pts.length : pathIndex < played.path ? path.pts.length : pathIndex > played.path ? 1 : played.seg + 1;
    strokePts(path, 0, cut, 1);
    if (cut < path.pts.length) strokePts(path, Math.max(0, cut - 1), path.pts.length, AHEAD_ALPHA);
  });
  fx.ctx.setLineDash([]);
  function strokePts(path: PreviewPath, from: number, to: number, alpha: number) {
    if (to - from < 1) return;
    fx.ctx.globalAlpha = alpha;
    fx.ctx.strokeStyle = colorForPath(path.kind, state.colorMode, path.toughness ?? 0, path.effectiveSpeed ?? path.speed ?? 0);
    fx.ctx.lineWidth = path.kind === "travel" ? 1 : Math.max(MIN_BEAD_PX * dpr, (path.width || 0.45) * scale * BEAD_GAP_SHARE);
    fx.ctx.lineCap = "round";
    fx.ctx.lineJoin = "round";
    fx.ctx.setLineDash(path.kind === "travel" ? [4, 4] : []);
    const runs = section && center
      ? clipPolyline(path.pts, path.zs, layerZ, from, to, center, section)
      : null;
    const cells = stressOn && path.kind !== "travel" ? previewStressCells(path.object ?? 0) : null;
    if (cells && !runs) {
      // Each bead is cut where it crosses a cell line, and each piece takes its own cell,
      // so a long bead changes colour exactly where its cells do.
      const [ox, oy] = shownOffsets[path.object ?? 0] ?? [0, 0];
      const half = (path.beadHeight || layerH || 0.2) / 2;
      for (let i = from; i + 1 < to; i++) {
        const a = path.pts[i];
        const b = path.pts[i + 1];
        const z = (path.zs?.[i] ?? layerZ) - half;
        for (const { t0, t1, reading } of cellPieces(cells, [a[0] - ox, a[1] - oy], [b[0] - ox, b[1] - oy], z)) {
          fx.ctx.strokeStyle = colorForReading(state.colorMode, reading, cells.peakMpa);
          const [x0, y0] = map(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0);
          const [x1, y1] = map(a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1);
          fx.ctx.beginPath();
          fx.ctx.moveTo(x0, y0);
          fx.ctx.lineTo(x1, y1);
          fx.ctx.stroke();
        }
      }
    } else if (!runs) {
      fx.ctx.beginPath();
      for (let i = from; i < to; i++) {
        const [x, y] = map(path.pts[i][0], path.pts[i][1]);
        if (i === from) fx.ctx.moveTo(x, y);
        else fx.ctx.lineTo(x, y);
      }
      fx.ctx.stroke();
    } else {
      for (const run of runs) {
        fx.ctx.beginPath();
        run.forEach(([x, y], i) => {
          const [px, py] = map(x, y);
          if (i === 0) fx.ctx.moveTo(px, py);
          else fx.ctx.lineTo(px, py);
        });
        fx.ctx.stroke();
      }
    }
    fx.ctx.globalAlpha = 1;
  }
  if (section && center) {
    const seam = layerCut(layer.z, {
      minX: mesh.min[0],
      minY: mesh.min[1],
      maxX: mesh.max[0],
      maxY: mesh.max[1],
    }, center, section);
    if (seam) {
      const [ax, ay] = map(seam[0][0], seam[0][1]);
      const [bx, by] = map(seam[1][0], seam[1][1]);
      fx.ctx.setLineDash([6 * (window.devicePixelRatio || 1), 4 * (window.devicePixelRatio || 1)]);
      fx.ctx.strokeStyle = colors.amber;
      fx.ctx.lineWidth = 1.5 * (window.devicePixelRatio || 1);
      fx.ctx.beginPath();
      fx.ctx.moveTo(ax, ay);
      fx.ctx.lineTo(bx, by);
      fx.ctx.stroke();
      fx.ctx.setLineDash([]);
    }
  }
  if (played && sectionKeeps(played.x, played.y, played.z)) {
    const [x, y] = map(played.x, played.y);
    fx.ctx.fillStyle = colors.amber;
    fx.ctx.beginPath();
    fx.ctx.arc(x, y, 5 * (window.devicePixelRatio || 1), 0, Math.PI * 2);
    fx.ctx.fill();
  }
  if (state.blendKind === "byRegion") paintRegionOverlay(mesh, map, window.devicePixelRatio || 1);
  paintFlatMeasure(map, scale);
  sync3d();
}

let flatMeasure: MeasureOverlay | null = null;
let flatPane: HTMLElement | null = null;

/**
 * The 2D view's size callouts and scale bar: straight down, so one pixel is exactly `1 / scale` canvas pixels of
 * millimetres. The overlay is the pane, which is taller than the canvas by the band the scale bar sits in.
 */
function paintFlatMeasure(map: (x: number, y: number) => [number, number], scale: number) {
  const [dx, dy] = shownOffset();
  const w = fx.canvas.clientWidth;
  const h = flatPane?.clientHeight ?? fx.canvas.clientHeight;
  const css = w / Math.max(1, fx.canvas.width);
  flatMeasure?.render({
    w,
    h,
    box: printedBox(),
    cam: null,
    project: (p) => {
      const [x, y] = map(p[0] - dx, p[1] - dy);
      return [x * css, y * css];
    },
    mmPerPx: 1 / (scale * css),
    bed: null,
  });
}

export function segmentStart(paths: PreviewPath[], point: PlayPoint): [number, number] {
  const prev = paths[point.path]?.pts[point.seg - 1];
  return prev ?? [point.x, point.y];
}

/** The preview on screen: the reply's token, its layers, and the buffers drawn from them. */
interface ShownPreview {
  token: string;
  layers: PreviewLayer[];
  geom: PreviewGeometry;
}
let shownPreview: ShownPreview | null = null;
/** Partial replies waiting for the geometry worker to build their changed layers. */
const patching = new Map<number, { patch: PreviewPatch; base: ShownPreview }>();

/** What the next request can name as `previewBase`: the preview on screen, if the shown result drew it. */
export function previewBase(): ShownPreview | null {
  return shownPreview && state.result?.previewToken === shownPreview.token && state.result.layers === shownPreview.layers ? shownPreview : null;
}

/**
 * Turn a partial reply into a whole one: its layers rebuilt from `base`, and
 * the changed ones sent to the geometry worker, whose buffers `applyGeom` then
 * splices into the ones on screen. False when `base` is not what the patch
 * was made against, so the caller asks for the whole preview.
 */
export function adoptPatch(id: number, body: SliceResponse, base: ShownPreview | null): boolean {
  const patch = body.previewPatch;
  const layers = patch && base && patch.base === base.token ? patchLayers(base.layers, patch) : null;
  if (!patch || !base || !layers) return false;
  body.layers = layers;
  patching.set(id, { patch, base });
  const changed = new Set(patch.changed.map((l) => l.index));
  geomWorker.postMessage({ id, layers: layers.filter((l) => changed.has(l.index)), min: body.mesh.min, max: body.mesh.max, kinds: base.geom.kinds, objects: body.objects?.length ?? 1 });
  return true;
}

/** The plate object the support editor works on: the selected one. 0 when the result is not a plate; -1 when the part is not printed, which has no toolpaths. */
export function selectedObjectIndex(): number {
  if (!prints(selectedObject(state.plate))) return -1;
  const at = state.result?.objects?.findIndex((o) => o.id === state.plate.selectedId) ?? -1;
  return Math.max(0, at);
}

/** Drop the preview layers and the gizmo buffers from the previous slice. */
export function dropShownPreview() {
  shownPreview = null;
  session.shown = null;
  session.geomReady = null;
  document.querySelector<HTMLCanvasElement>("#view3d")?.removeAttribute("data-preview-token");
  fx.view3d?.setBuffers(null);
  fx.view3d?.setSection(null);
}

/** `geom` placed the way `result`'s preview is. */
function placedBuffers(geom: PreviewGeometry, result: SliceResponse) {
  const mesh = result.mesh;
  return {
    ...geom,
    span: Math.max(mesh.max[0] - mesh.min[0], mesh.max[1] - mesh.min[1], mesh.max[2] - mesh.min[2], 1),
    midZ: (mesh.min[2] + mesh.max[2]) / 2,
    centerX: (mesh.min[0] + mesh.max[0]) / 2,
    centerY: (mesh.min[1] + mesh.max[1]) / 2,
    frame: session.resultFrame,
    solids: session.slicedSolids,
  };
}

/** The buffers `applyGeom` last showed, so an early preview can be taken down again. */
let onScreen: PreviewGeometry | null = null;

/** Early previews asked for, by slice job. */
const earlyAsked = new Set<number>();

/**
 * Draw slice `id`'s toolpaths before its tour finishes, in place of the shown preview. `read` fetches the
 * engine's early preview. Only while that slice still runs and a result is on screen to place it by.
 */
export async function showEarly(id: number, read: () => Promise<string | null>) {
  if (earlyAsked.has(id)) return;
  earlyAsked.add(id);
  const result = state.result;
  if (!result || id !== session.job) return;
  let text: string | null = null;
  try {
    text = await read();
  } catch {
    return;
  }
  if (!text || id !== session.job || !state.busy || state.result !== result) return;
  worker.postMessage({ id: -id, early: text, min: result.mesh.min, max: result.mesh.max, objects: result.objects?.length ?? 1 });
}

function drawEarly(id: number, geom: PreviewGeometry) {
  const result = state.result;
  if (!result || id !== session.job || !state.busy) return;
  fx.view3d.setBuffers({ ...placedBuffers(geom, result), solids: [] });
  fx.view3d.setRange(state.rangeLow, state.layer);
  session.earlyShown = id;
  renderChrome();
}

/** Put the shown result's preview back after an early one whose slice never landed. */
export function dropEarly(id: number) {
  if (session.earlyShown !== id) return;
  session.earlyShown = 0;
  earlyAsked.delete(id);
  if (onScreen && state.result) fx.view3d.setBuffers(placedBuffers(onScreen, state.result));
}

/** Shows the worker's buffers once they and the result they belong to have both arrived. */
export function applyGeom() {
  const result = state.result;
  if (!result) {
    fx.view3d.setBuffers(null);
    return;
  }
  if (session.geomReady?.id !== session.resultJob) return;
  fx.view3d.setBuffers(placedBuffers(session.geomReady.geom, result));
  onScreen = session.geomReady.geom;
  shownPreview = result.previewToken ? { token: result.previewToken, layers: result.layers, geom: session.geomReady.geom } : null;
  document.querySelector<HTMLCanvasElement>("#view3d")?.setAttribute("data-preview-token", shownPreview?.token ?? "");
  session.geomReady = null;
  fx.view3d.setRange(state.rangeLow, state.layer);
}

export function sync3d() {
  if (state.result !== session.shown) {
    session.shown = state.result;
    applyGeom();
  }
  const [bedX, bedY] = shownOffset();
  fx.view3d.setBedOffset(bedX, bedY);
  fx.view3d.setObjectOffsets(objectShownOffsets(), selectedObjectIndex());
  fx.view3d.setHidden(state.hidden);
  fx.view3d.setColorMode(state.colorMode);
  syncStressColour();
  fx.view3d.setShowTravel(state.showTravel && !state.hidden.has("travel"));
  fx.view3d.setRange(state.rangeLow, state.layer);
  fx.view3d.setMeasureBox(printedBox());
  fx.view3d.setSection(state.sectionOn ? { normal: state.sectionNormal, offset: state.sectionOffset } : null);
  const moves = movesNow();
  const point = moves[state.move];
  const shownLayer = state.result?.layers[state.layer];
  const prev = point && shownLayer ? segmentStart(pathsOf(shownLayer), point) : null;
  const headOn = point && prev && sectionKeeps(point.x, point.y, point.z);
  fx.view3d.setPlayhead(headOn ? { x0: prev[0], y0: prev[1], z0: point.z, x1: point.x, y1: point.y, z1: point.z } : null);
  syncPlanes();
  paintSectionChrome();
  session.supportUi?.refresh();
  fx.view3d.resize();
}

export function fitNarrow() {
  if (window.innerWidth <= 1200) setView("solid");
}

export let view3d: SliceView3d;
export let prepare: PrepareView;

/**
 * `attachPrepare` answers every key with a function. That is sound only while every `PrepareView` member is a function
 * returning void. `pointMeasureOn` and `cancelStrip` are the exceptions, and `prepareValueBeforeReady` says what each
 * returns before the view exists. A new getter or data property fails this assignment.
 */
type PrepareQuery = "pointMeasureOn" | "cancelStrip";
type IsVoidFunction<T> = T extends (...args: never[]) => infer R ? ([R] extends [void] ? true : false) : false;
type PrepareMembersAreVoid = {
  [K in Exclude<keyof PrepareView, PrepareQuery>]: IsVoidFunction<PrepareView[K]> extends true ? true : K;
}[Exclude<keyof PrepareView, PrepareQuery>] extends true ? true : never;
const prepareMembersAreVoid: PrepareMembersAreVoid = true;
void prepareMembersAreVoid;

function prepareError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * What a call returns before Prepare's view exists, and after it failed to load.
 * `pointMeasureOn` is false: Measure is off until the view turns it on.
 * `cancelStrip` is false: no strip has been started, so the reinforce tool's Esc (`!cancelStrip()`) turns the tool off.
 */
function prepareValueBeforeReady(prop: string): unknown {
  if (prop === "pointMeasureOn" || prop === "cancelStrip") return false;
  return undefined;
}

/**
 * Prepare's 3D view loads on its own chunk, started while the app mounts, so it is not part of the first chunk and a
 * click on Prepare does not wait. Calls made before the chunk arrives are kept, in order, and run once the view exists.
 */
function mountPrepareView(canvas: HTMLCanvasElement): PrepareView {
  // Measure's Escape, then the Ctrl-grab key. Registered here, while the views mount and before `wireApp` and the
  // other window listeners, which is where they sat when the view was created synchronously. The handlers arrive
  // with the chunk. Grab's Escape calls stopImmediatePropagation, so it still runs only after Measure's listener.
  let measureKey: ((ev: KeyboardEvent) => void) | null = null;
  let grabKey: ((ev: KeyboardEvent) => void) | null = null;
  window.addEventListener("keydown", (ev) => measureKey?.(ev), true);
  window.addEventListener("keydown", (ev) => grabKey?.(ev), true);
  const keys: PrepareKeySlots = {
    measureKey(handler) { measureKey = handler; },
    grabKey(handler) { grabKey = handler; },
  };
  return attachPrepare<PrepareView>({
    load: () => import("../prepare-view"),
    create: (loaded) => (loaded as typeof import("../prepare-view")).createPrepareView(canvas, keys),
    reportLoad: (err) => pushToast(`Prepare could not load: ${prepareError(err)}`, "error"),
    reportCall: (err) => pushToast(`Prepare could not apply a change: ${prepareError(err)}`, "error"),
    finish: (view) => {
      if (state.stage === "prepare") view.resize();
    },
    valueBeforeReady: prepareValueBeforeReady,
  });
}

export function mountViews() {
  const canvas = document.querySelector<HTMLCanvasElement>("#view")!;
  const ctx = canvas.getContext("2d")!;
  view3d = createSliceView(document.querySelector<HTMLCanvasElement>("#view3d")!);
  setPlateThumbnailCapture(() => view3d.captureThumbnail());
  prepare = mountPrepareView(document.querySelector<HTMLCanvasElement>("#prepare")!);
  flatPane = document.querySelector<HTMLElement>("#pane2d")!;
  flatMeasure = mountMeasureOverlay(flatPane);
  // The scale bar has a band under the layer, so a layer fitted to the canvas never reaches it.
  flatPane.classList.toggle("has-measure", measureOn());
  onMeasureChange(() => {
    flatPane!.classList.toggle("has-measure", measureOn());
    resize();
  });
  const sparkCanvas = document.querySelector<HTMLCanvasElement>("#spark");
  if (sparkCanvas) new ResizeObserver(() => paintSpark()).observe(sparkCanvas);
  prepare.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
  view3d.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
  prepare.setBedOpacity(state.bedOpacity);
  view3d.setBedOpacity(state.bedOpacity);
  fx.prepare = prepare;
  fx.view3d = view3d;
  fx.canvas = canvas;
  fx.ctx = ctx;
  view3d.onSection((spec, hud) => {
    state.sectionNormal = spec.normal;
    state.sectionOffset = spec.offset;
    state.sectionHud = hud;
    paintSectionChrome();
    draw();
  });
  const endFlatPointer = (ev: PointerEvent) => {
    flatPointers.delete(ev.pointerId);
    if (flatPan?.id === ev.pointerId) flatPan = null;
    if (flatPointers.size < 2) flatPinch = null;
    if (!flatPan && !session.drag2d) canvas.classList.remove("is-panning");
    endRegionDrag();
  };
  canvas.addEventListener("pointerdown", (ev) => {
    if (!state.result || (ev.button !== 0 && ev.button !== 1)) return;
    const px = canvasPx(ev);
    flatPointers.set(ev.pointerId, px);
    canvas.setPointerCapture(ev.pointerId);
    if (flatPointers.size >= 2) {
      flatPan = null;
      session.drag2d = false;
      const pts = [...flatPointers.values()];
      flatPinch = { dist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)), midX: (pts[0].x + pts[1].x) / 2, midY: (pts[0].y + pts[1].y) / 2 };
      return;
    }
    if (ev.button === 0 && state.blendKind === "byRegion") {
      const mesh = state.result.mesh;
      const { map, dpr } = previewMap(mesh);
      const at = splitInReply();
      const line = state.axis === "x" ? map(at, mesh.min[1])[0] : map(mesh.min[0], at)[1];
      const dist = state.axis === "x" ? Math.abs(px.x - line) : Math.abs(px.y - line);
      if (dist <= 16 * dpr) {
        session.drag2d = true;
        canvas.setPointerCapture(ev.pointerId);
        ev.preventDefault();
        return;
      }
    }
    flatPan = { id: ev.pointerId, x: px.x, y: px.y };
    canvas.setPointerCapture(ev.pointerId);
    if (ev.button === 1) ev.preventDefault();
  });
  canvas.addEventListener("pointermove", (ev) => {
    const px = canvasPx(ev);
    if (flatPointers.has(ev.pointerId)) flatPointers.set(ev.pointerId, px);
    if (flatPinch && flatPointers.size >= 2 && flatCamera) {
      const pts = [...flatPointers.values()];
      const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const view = userFlatView();
      if (!view) return;
      flatCamera.view = zoomFlat(panFlat(view, midX - flatPinch.midX, midY - flatPinch.midY), fx.canvas.width, fx.canvas.height, midX, midY, dist / flatPinch.dist);
      flatPinch = { dist, midX, midY };
      draw();
      return;
    }
    if (session.drag2d && state.result) {
      const { unmap } = previewMap(state.result.mesh);
      const [x, y] = unmap(px.x, px.y);
      commitSplit(splitOnBed(state.axis === "x" ? x : y));
      return;
    }
    if (!flatPan || ev.pointerId !== flatPan.id || !flatCamera) return;
    const dsx = px.x - flatPan.x;
    const dsy = px.y - flatPan.y;
    if (dsx === 0 && dsy === 0) return;
    flatPan = { id: flatPan.id, x: px.x, y: px.y };
    canvas.classList.add("is-panning");
    flatCamera.mode = "user";
    flatCamera.view = panFlat(flatCamera.view, dsx, dsy);
    draw();
  });
  canvas.addEventListener("pointerup", endFlatPointer);
  canvas.addEventListener("pointercancel", endFlatPointer);
  canvas.addEventListener("wheel", (ev) => {
    if (!state.result || !flatCamera) return;
    ev.preventDefault();
    const px = canvasPx(ev);
    const kind = wheelKind(ev.deltaX, ev.deltaY, ev.deltaMode, ev.ctrlKey, ev.metaKey);
    flatCamera.mode = "user";
    if (kind === "pan") flatCamera.view = panFlat(flatCamera.view, -ev.deltaX, -ev.deltaY);
    else flatCamera.view = zoomFlat(flatCamera.view, fx.canvas.width, fx.canvas.height, px.x, px.y, wheelZoomFactor(ev.deltaY, ev.deltaMode));
    draw();
  }, { passive: false });
  document.querySelector("#flatFit")?.addEventListener("click", () => fitFlatLayer());
  document.querySelector("#flatZoomIn")?.addEventListener("click", () => zoomFlatStep(1.25));
  document.querySelector("#flatZoomOut")?.addEventListener("click", () => zoomFlatStep(1 / 1.25));
  geomWorker.onmessage = (ev) => {
    if (ev.data.id < 0) {
      drawEarly(-ev.data.id, ev.data.geom);
      return;
    }
    const pending = patching.get(ev.data.id);
    patching.delete(ev.data.id);
    const fresh: PreviewGeometry = ev.data.geom;
    session.geomReady = { id: ev.data.id, geom: pending ? patchGeometry(pending.base.geom, pending.patch, fresh) : fresh };
    if (session.shown === state.result) applyGeom();
  };
  prepare.onSplit((at) => commitSplit(at));
  prepare.onRotate((axis, deltaDeg, totalDeg) => {
    beginEdit();
    const spin = axis === "x" ? rotX : axis === "y" ? rotY : rotZ;
    turnTo(matMul(spin(deltaDeg), heldOrient()));
    // The contact the turn makes with the bed sits under the readout at the grip.
    prepare.setTurnNote(contactReadout() || null);
    holdTurn(`${axis.toUpperCase()} ${totalDeg >= 0 ? "+" : ""}${totalDeg.toFixed(0)}°`);
  });
  const turnOver = () => {
    endTurn();
    prepare.setTurnNote(null);
    state.poseHud = "";
    paintGizmoReadout();
    renderChrome();
  };
  prepare.onRotateEnd(() => {
    flushEdit();
    turnOver();
  });
  prepare.onRotateCancel(() => {
    cancelEdit();
    turnOver();
  });
  prepare.onMove((axis, deltaMm, totalMm) => {
    if (!state.sourcePos) return;
    beginEdit();
    moveHud = `${axis.toUpperCase()} ${totalMm >= 0 ? "+" : ""}${totalMm.toFixed(1)} mm`;
    state.poseHud = snapNote ? `${moveHud} · ${snapNote}` : moveHud;
    nudgePlacement(axis, deltaMm);
  });
  prepare.onSnap((label) => {
    snapNote = label ?? "";
    if (state.poseHud) {
      state.poseHud = snapNote ? `${moveHud} · ${snapNote}` : moveHud;
      paintGizmoReadout();
    }
  });
  prepare.onMoveEnd(() => {
    flushEdit();
    state.poseHud = "";
    paintGizmoReadout();
    renderChrome();
    fx.scheduleAuto();
  });
  prepare.onGrab({
    select: (id) => fx.selectPlateObject?.(id),
    start: () => holdEdit(),
    cancel: () => {
      cancelEdit();
      turnOver();
    },
  });
  prepare.onScale((deltaPercent) => {
    if (!state.sourcePos) return 0;
    beginEdit();
    return applyScaleDelta(deltaPercent);
  });
  prepare.onScaleEnd(() => {
    flushEdit();
    state.poseHud = "";
    paintGizmoReadout();
    renderChrome();
    fx.scheduleAuto();
  });
  prepare.onPivot((point, snap) => {
    const id = state.plate.selectedId;
    const obj = state.plate.objects.find((row) => row.id === id);
    if (!id || !obj) return;
    beginEdit();
    const source = bedToSourcePoint(obj.sourcePos, point, obj.orient, obj.partScale, obj.centered, obj.offset, state.profile.bedX, state.profile.bedY);
    movePivot(id, snap ? snapPivotPoint(obj.sourcePos, source, 8, obj.pivot ? [obj.pivot] : []) : source);
  });
  prepare.onPivotEnd(() => {
    flushEdit();
    renderChrome();
  });
  prepare.onModifierSelect((id) => selectModifier(id));
  prepare.onModifierEditStart(() => beginModifierEdit());
  prepare.onModifierEdit((id, kind, axis, deltaMm) => nudgeModifier(id, kind, axis, deltaMm));
  prepare.onModifierEditEnd(() => endModifierEdit());
  view3d.onPlane((at) => commitSplit(splitOnBed(at)));
}

Object.assign(fx, { paintLegend, paintSlider, loadGcode, layerGcode, pathsOf, movesNow, paintPlayback, paintGcode, syncGcodeHighlight, paintSpark, stopPlay, togglePlay, scrub, setView, setStage, setHelp, placedAxisBounds, realignSplit, syncCut, commitSplit, syncSplitField, paintGizmoReadout, holdTurn, syncPlanes, paintRegionOverlay, previewMap, canvasPx, resize, previewCenter, sectionLimit, activeSection, sectionKeeps, paintSectionChrome, draw, segmentStart, applyGeom, dropShownPreview, sync3d, fitNarrow, stepGizmo, syncPreviewPending });
