import { ArrowDownToLine, Copy, Crosshair, LayoutGrid, Plus, Printer, PrinterX, RotateCw, Weight, createElement, type IconNode } from "lucide";
import { SHEET_OBJECT_NOTE } from "../model-sheet";
import { materialName } from "../part-material.ts";
import { BOUGHT_NOT_PRINTED, BOUGHT_PRINTED, usuallyBoughtTree } from "../bought-part";
import { ROOT } from "../model-tree-path";
import { modelTrees } from "./model-trees";
import { fx } from "./fx";
import { assemblyView, liveAssemblies } from "./assemblies.ts";
import { modelExportReason } from "./export-availability.ts";
import { assemblyOf } from "../assembly.ts";
import { settleOn } from "../bed-rest-pref";
import { state, session, STEP_TOLERANCE_DEFAULT, type CardId, type SliceResponse } from "./state";
import { paintPrepareTurn } from "./command-reasons.ts";
import { currentApiTarget, authHeaders, engineDownMessage } from "../ui/api-base";
import { layerWeight, resolved, type ResolvedCard } from "../strategy";
import { paintSettingMarks, syncEmptyState } from "../ui/shell";
import { pushToast } from "../ui/toasts";
import { markProjectDirty } from "../project-dirty";
import { coverageWarning, inAirWarning } from "../slice-action";
import { meshRepairOf, meshWarningKey, meshWarningText } from "./mesh-warning";
import { supportModeOf, type SupportMode } from "../support-source";
import { applySliceProgress, currentSliceProgress } from "../ui/slice-progress";
import { filamentCost, filamentGrams, velocityCapWarning } from "../estimate";
import { durationTile, formatCount, formatDuration, formatLength, formatMass, formatMetres, formatMoney, formatMs } from "../format";
import { featureRows, featureTableMarkup } from "../ui/legend";
import { shellCount } from "../mesh-shells";
import { openEdgesOf } from "./hole-count";
import { separateBy, stepSolidHint } from "../step-solids";
import { formatDeg, offBed, orientEuler } from "../mesh-place";
import { boundsSize, meshTokenOf, nothingPrints, NOTHING_PRINTS, objectMarks, overlapPairs, placeObject, printedObjects, prints, selectedObject, setSelectedOverride, settingsEmpty, sourceFrame, withLivePose, type PlateObject } from "../plate";
import { componentIds } from "../chain.ts";
import { centreOf, usingCustomPivot } from "../pivot.ts";
import { hiddenCount, isHidden } from "../model-hidden";
import { type PresetSettings, DEFAULT_PRESET, presetKeys } from "../presets";
import { saveProfile } from "../profiles";
import { noteAdvance, noteFan, noteFirmware, noteFirmwareArcs, noteFlow, noteGcode, noteHeatLimits, noteRetract, noteTemps, setSupportMode } from "./machine-actions";
import { currentRules } from "./rules";
import { ADVANCE, LOCKED_ON, orderFields, type Rules } from "../settings-rules";
import { activeHeat, loadMachineLibrary } from "./machine-library";
import { beltStamp, fieldHeat, machineChipLabel, machinePickHtml, machineSectionHtml } from "../ui/machine-library";
import { prusaSummary, rememberPrusaForm, syncSendButtons } from "./prusa-actions";
import { noteEdit } from "./history";
import { clearSuggestedPartPercent, suggestedPartPercent } from "../scale-fill.ts";
import { alignHtml } from "./align-ui";
import { loadProfileLibrary } from "./profile-library";
import { settingMatches } from "../ui/settings-search";
import { displayId } from "../ui/settings-profiles";
import { OVERRIDES_TIP, overrideSectionHtml } from "../ui/overrides-panel";
import { fuzzyRequest } from "../fuzzy-skin";
import { ironingRequest, ironingSpacingMax } from "../ironing";
import { normalInfillDensity, reinforcementRequestFields } from "../reinforcement";
import { prefs } from "../prefs.ts";
import { levelSelectHtml, loadClosedGroups, loadSettingsLevel, saveClosedGroups, setSettingsLevel } from "../ui/settings-panel";
import {
  GROUPS,
  STRATEGY_ROWS,
  controlById,
  controlsOf,
  isStructural,
  keywordsOf,
  lockedReason,
  resolveMax,
  resolveOptions,
  shownAtLevel,
  strategyCard,
  type ControlSpec,
  type GroupSpec,
  type SchemaContext,
  type Tier,
} from "../ui/settings-schema";
import { chordGlyphs, COMMANDS, keyOf, shortcutOf, tipWithShortcut } from "../ui/commands";
import { escapeHtml, html, insertHtml, raw, setHtml, type Html } from "../ui/html";
import { profileOptionsHtml } from "../ui/name-lists";

export function apiBase() {
  return currentApiTarget().base;
}

export function apiToken() {
  return currentApiTarget().token;
}

export function card(): CardId {
  return strategyCard(state);
}

export function stale() {
  return !!state.result && state.slicedHash !== settingsHash();
}

/** The out-of-date chip: shown with the dimmed preview, and an Updating note while a slice replaces it. */
function paintStaleChip(isStale: boolean) {
  const chip = document.querySelector<HTMLElement>("#staleChip");
  if (!chip) return;
  const ordering = earlyOnScreen();
  const show = isStale || ordering;
  chip.hidden = !show;
  document.querySelector("#staleChipText")!.textContent = ordering ? "Ordering…" : state.busy ? "Updating…" : "Out of date";
  document.querySelector<HTMLElement>("#staleReslice")!.hidden = state.busy;
}

/** The gear's switch, and the bolt beside Slice that says it is on. */
export function paintSliceAtOnce() {
  const box = document.querySelector<HTMLInputElement>("#sliceAtOnce");
  if (box) box.checked = state.sliceAtOnce;
  const mark = document.querySelector<HTMLElement>("#sliceAtOnceMark");
  if (mark) mark.hidden = !state.sliceAtOnce;
}

/** The running slice's toolpaths are on screen while its tour orders them. */
export function earlyOnScreen() {
  return state.busy && session.earlyShown !== 0 && session.earlyShown === session.job;
}

/**
 * The plate's parts as the slice request reads them: the selected one with the live fields of the pose tools (`livePlate`
 * in files.ts), and its mesh as the window holds it.
 */
function hashedParts(): { obj: PlateObject; bytes: ArrayBuffer }[] {
  const objects = state.sourcePos && state.mesh
    ? withLivePose(state.plate, {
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
      })
    : state.plate.objects;
  return printedObjects(objects).map((obj) => ({ obj, bytes: obj.id === state.plate.selectedId && state.mesh ? state.mesh.bytes : obj.bytes }));
}

export function settingsHash() {
  const shift = state.offset;
  // The part the fields below belong to. With nothing selected, they are still the last selected part's.
  const held = state.plate.objects.find((obj) => obj.id === state.plate.selectedId) ?? state.plate.objects.find((obj) => obj.bytes === state.mesh?.bytes);
  const heldPrints = prints(held);
  // A plate of several parts sends each part with its own fields, so they are hashed part by part below, never as the
  // held part's: choosing another part changes nothing that prints, and the slice stays current.
  const onPlate = state.plate.objects.length > 1;
  const mesh = state.mesh && heldPrints && !onPlate ? `${state.mesh.name}:${meshTokenOf(state.mesh.bytes)}:${state.partScale}:${state.centered}:${shift.x.toFixed(3)},${shift.y.toFixed(3)},${shift.z.toFixed(3)}:${state.orient.join(",")}` : "";
  const { result: _r, slicedHash: _h, busy: _b, autoSlice: _auto, sliceAtOnce: _once, progress: _p, error: _e, notice: _n, engine: _g, hidden: _hid, layer: _l, rangeLow: _lo, viewMode: _v, query: _q, showTravel: _t, colorMode: _c, paBands: _pb, paGcode: _pg, flowBands: _fb, flowGcode: _fg, tempBands: _tb, tempGcode: _tg, retractBands: _rb, retractGcode: _rg, retractStart: _rs, retractEnd: _re, retractStep: _rp, retractOn: _ron, retractLength: _rl, retractSpeed: _rsp, printOrder: _printOrder, sequentialClearance: _sequentialClearance, sequentialGantry: _sequentialGantry, pricePerKg: _price, move: _mv, stage: _st, playing: _play, sourcePos: _sp, placed: _pl, pareto: _pa, help: _hp, splitCustom: _sc, poseHud: _ph, offset: _off, bedOpacity: _bo, sectionOn: _so, sectionNormal: _sn, sectionOffset: _sf, selectedVolumeId: _sel, modifierTool: _mt, plate: _plate, profile: _profile, ironing: _ironing, ironingFlow: _ironingFlow, ironingSpeed: _ironingSpeed, ironingSpacing: _ironingSpacing, fuzzySkin: _fuzzy, fuzzyThickness: _fuzzyThickness, fuzzyPointDistance: _fuzzyDistance, reinforcement: _reinforcement, ...rest } = state;
  // Price and density only weigh the estimate, which the UI computes from the reply.
  const { filamentDensityGCm3: _density, filamentCostPerKg: _cost, ...profile } = state.profile;
  // Only the parts that print are in the recipe. The fields above are the held part's, so a part set to Don't print
  // gives them up: moving it or painting it leaves the slice current.
  const printed = printedObjects(state.plate.objects);
  // On a plate the step tolerance stays: the request sends the held part's at its top.
  if (onPlate) Object.assign(rest, { mesh: null, orient: null, partScale: null, centered: null, supportEdits: [], supportPaint: [], seamPaint: [] });
  else if (!heldPrints) Object.assign(rest, { orient: null, partScale: null, centered: null, stepTolerance: null, supportEdits: [], supportPaint: [], seamPaint: [] });
  // Ironing counts as it is sent, so a number changed while it is off stales nothing.
  const ironing = ironingRequest({ on: state.ironing, flow: state.ironingFlow, speed: state.ironingSpeed, spacing: state.ironingSpacing });
  // Fuzzy skin counts as it is sent, so a number changed while it is off stales nothing.
  const fuzzy = fuzzyRequest({ on: state.fuzzySkin, thickness: state.fuzzyThickness, pointDistance: state.fuzzyPointDistance });
  // Reinforcement counts as it is sent, so regions at or below the normal density stale nothing.
  const reinforcement = state.sourcePos && heldPrints && !onPlate
    ? reinforcementRequestFields(
        state.reinforcement,
        sourceFrame(state.sourcePos, state.partScale),
        normalInfillDensity({
          blendKind: state.blendKind,
          strategy: state.strategy,
          toughness: state.toughness,
          objectInfill: selectedObject(state.plate)?.settings.infill,
        }),
      )
    : {};
  // A cartesian printer leaves this off, so its hash is the one it had before belt profiles.
  const library = loadMachineLibrary();
  const belt = beltStamp(library);
  // The engine only sees the temperatures the printer accepts, so a filament change above its limit stales nothing.
  const heat = activeHeat(library);
  profile.nozzleTemp = heat.nozzleC;
  profile.bedTemp = heat.bedC;
  // Hidden controls and the advance the firmware does not use are not part of the recipe.
  const rules = currentRules(library);
  const retract = state.retractOn ? { retractLength: state.retractLength, retractSpeed: state.retractSpeed } : {};
  const order = orderFieldsOf(rules);
  const objectSettings = printed
    .filter((obj) => !settingsEmpty(obj.settings))
    .map((obj) => `${obj.id}:${JSON.stringify(obj.settings)}`)
    .join("|");
  // The printer's firmware decides whether arcs are written, so turning it over stales a slice.
  const hashed = { mesh, profile: rules.coerce(profile), firmwareArcs: rules.firmwareArcs, rest: rules.coerce(rest), ...ironing, ...fuzzy, ...reinforcement, ...retract, ...order, ...(belt ? { belt } : {}), ...(objectSettings ? { objectSettings } : {}) };
  if (onPlate) {
    const parts = hashedParts();
    const objectReinforce = parts
      .map(({ obj }) => {
        if (!obj.reinforcement?.length) return "";
        const rf = reinforcementRequestFields(
          obj.reinforcement,
          sourceFrame(obj.sourcePos, obj.partScale),
          normalInfillDensity({
            blendKind: state.blendKind,
            strategy: state.strategy,
            toughness: state.toughness,
            objectInfill: obj.settings.infill,
          }),
        );
        return rf.reinforcement ? `${obj.id}:${JSON.stringify(rf.reinforcement)}` : "";
      })
      .filter(Boolean)
      .join("|");
    return JSON.stringify({
      ...hashed,
      plate: parts.map(({ obj, bytes }) => `${obj.id}:${obj.fileName}:${meshTokenOf(bytes)}:${obj.partScale}:${obj.centered}:${obj.offset.x.toFixed(3)},${obj.offset.y.toFixed(3)},${obj.offset.z.toFixed(3)}:${obj.orient.join(",")}`).join("|"),
      // Support edits and paint, part by part, as the held part's were above.
      marks: parts.map(({ obj }) => [obj.supportEdits, obj.supportPaint, obj.seamPaint]),
      ...(objectReinforce ? { objectReinforce } : {}),
    });
  }
  return JSON.stringify(hashed);
}


function orderFieldsOf(rules: Rules) {
  return orderFields(rules, { printOrder: state.printOrder, clearanceMm: state.sequentialClearance, gantryMm: state.sequentialGantry });
}

export function blend() {
  if (state.blendKind === "single") return { mode: "single", strategy: state.strategy };
  if (state.blendKind === "weight") return { mode: "weight", toughness: state.toughness };
  if (state.blendKind === "byLayer") return { mode: "byLayer", bottomMm: state.bottomMm, transitionMm: state.transitionMm };
  return { mode: "byRegion", axis: state.axis, atMm: state.atMm };
}

export function currentWeight() {
  const layer = state.result?.layers[state.layer];
  if (state.blendKind === "single") return state.strategy === "toughness" ? 1 : 0;
  if (state.blendKind === "weight") return state.toughness;
  if (state.blendKind === "byLayer") return layerWeight(layer?.z ?? state.bottomMm, state.bottomMm, state.transitionMm);
  return 1;
}

/** Stores the typed text of the focused field now, ahead of its `change`, which then finds the value stored and does nothing. True when it stored one. */
export function commitTypedFields(typing = typedField()): boolean {
  if (!typing || !commitTypedField(typing)) return false;
  markProjectDirty();
  return true;
}

/**
 * Before something other than the person changes the plate (a Tandem snapshot): the focused field's text lands on the
 * part it was typed for, now, and counts as stored. Otherwise the next rebuild would store it again on whatever part is
 * selected then, or over the pose the snapshot just set: a part the person never touched would move or turn by itself.
 */
export function settleTypedField(): void {
  const focused = focusedTypedField();
  if (!focused) return;
  commitTypedFields(uncommittedTyped(focused));
  focused.defaultValue = focused.value;
}

function schemaContext(rules: Rules = currentRules()): SchemaContext {
  return { belt: rules.belt, lineWidth: fx.lineWidth?.() ?? state.profile.nozzleDiameter * 1.125 };
}

export function renderChrome() {
  const focused = focusedTypedField();
  // The change that would have queued the auto slice does nothing now, so it is queued here, as `touch` would.
  if (commitTypedFields(uncommittedTyped(focused))) fx.scheduleAuto();
  const result = state.result;
  const rules = currentRules();
  const ctx = schemaContext(rules);
  const find = document.querySelector<HTMLInputElement>("#find");
  const findFocused = find != null && document.activeElement === find;
  const selStart = find?.selectionStart ?? null;
  const selEnd = find?.selectionEnd ?? null;
  const openMenus = openMenuIds();
  document.querySelector("#leftBody")!.innerHTML = `
    <div class="panel-head">
      ${profileHeaderHtml()}
      <div class="find-row">
        <div class="find-box">
          <input id="find" type="search" placeholder="Search settings" aria-label="Search settings" value="${escapeHtml(state.query)}" />
          <kbd aria-hidden="true">/</kbd>
        </div>
        ${levelSelectHtml()}
      </div>
    </div>
    ${GROUPS.map((group) => groupCardHtml(group, rules, ctx)).join("")}
  `;
  restoreFindCaret(findFocused, selStart, selEnd);
  if (focused) document.querySelector<HTMLInputElement>(`#${focused.id}`)?.focus({ preventScroll: true });
  fitToolsSoon();
  applyFilter();
  syncFindStuck();
  paintPrepareTurn();

  const live = resolved(currentWeight(), state.layerHeight, undefined, undefined, state.profile.speeds);
  const section = (title: string, body: string, tier?: Tier, id?: string) => `<section class="res"${id ? ` id="${id}"` : ""}${tier ? ` data-level="${tier}"` : ""}><h4>${title}</h4>${body}</section>`;
  document.querySelector("#right")!.innerHTML = `
    ${result ? section("Estimate", `${meshWarningHtml()}<div id="estimate">${estimateHtml()}</div>`, undefined, "summaryCard") : ""}
    ${result ? section("Active layer", `<div id="layerReadout">${layerReadout()}</div>`) : ""}
    ${section("Compare blends", `<div id="pareto"${state.mesh ? "" : ' class="is-off"'}>${paretoHtml()}</div>`)}
    ${state.mesh ? section("Resolved parameters", `<div class="meta" id="resolved">${paramTable(live)}</div>`, "advanced") : ""}
    ${result ? section("Diagnostics", `${triangleMeta(result)}${stageHtml(result)}`, "expert") : ""}
  `;
  reopenMenus(openMenus);

  paintPrinterChip();
  paintCalibrate();
  const auto = document.querySelector<HTMLInputElement>("#autoslice");
  if (auto) auto.checked = state.autoSlice;
  paintSliceAtOnce();
  const isStale = stale();
  const sliceBtn = document.querySelector<HTMLButtonElement>("#slice")!;
  fx.paintSliceButton(sliceBtn);
  fx.paintForceButton(document.querySelector<HTMLButtonElement>("#force")!);
  sliceBtn.disabled = state.busy || !state.mesh || nothingPrints(state.plate.objects);
  document.querySelector<HTMLButtonElement>("#cancel")!.hidden = !state.busy;
  paintExport(document.querySelector("#export"), isStale);
  paintFitError(sliceBtn, document.querySelector("#export"));
  syncSendButtons();
  paintTiming();
  document.querySelector("#stage")!.classList.toggle("stale", isStale && !earlyOnScreen());
  paintStaleChip(isStale);
  paintBanner();
  fx.paintLegend();
  fx.paintSlider();
  fx.paintSpark();
  fx.paintPlayback();
  fx.paintGcode();
  paintEngineLink();
  paintSettingMarks(currentPreset());
  syncEmptyState(!!state.mesh);
  session.supportUi?.refresh();
  fx.syncPreviewPending?.();
  paintModelExport();
  scheduleOrient();
}

/** File → Export… stays visible. An empty plate greys it and says why. */
function paintModelExport() {
  const button = document.querySelector<HTMLButtonElement>("#exportModel");
  if (!button) return;
  const reason = modelExportReason("export-model");
  button.classList.toggle("is-disabled", reason !== null);
  if (reason) {
    button.setAttribute("aria-disabled", "true");
    button.dataset.tip = reason;
    button.title = reason;
  } else {
    button.setAttribute("aria-disabled", "false");
    delete button.dataset.tip;
    button.removeAttribute("title");
  }
}

/** The top bar readout. Mass and price are spans so the bar can drop them, price first, when it runs short of room. */
function paintTiming() {
  const timing = document.querySelector<HTMLElement>("#timing");
  if (!timing) return;
  const result = state.result;
  timing.dataset.tip = "Results panel";
  timing.removeAttribute("aria-label");
  if (state.busy) {
    timing.textContent = busyText();
    return;
  }
  if (!result) {
    timing.textContent = "";
    timing.setAttribute("aria-label", "Results panel");
    return;
  }
  const grams = shownGrams(result);
  setHtml(timing, html`<span>${formatDuration(result.estimate?.seconds ?? 0)}</span><span class="est-mass"> · ${formatMass(grams)}</span><span class="est-cost"> · ${formatMoney(filamentCost(grams, state.profile))}</span>`);
  timing.dataset.tip = `${timing.textContent} · Results panel`;
}

type Band = { index: number; z0: number; z1: number };

function bandLines<T extends Band>(bands: T[], value: (band: T) => string): string {
  if (bands.length === 0) return "";
  return `<div class="meta">${bands.map((b) => `band ${b.index}: ${value(b)} · Z ${b.z0.toFixed(2)}–${b.z1.toFixed(2)}`).join("<br>")}</div>`;
}

function plainRow(id: string, label: string, value: number, min: number, max: number, step: number) {
  return `<label class="row"><span class="row-label">${label}</span><input id="${id}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" /></label>`;
}

function calSection(title: string, help: string, fields: string[], generate: { id: string; label: string }, result: string) {
  return `<section class="cal">
    <h3>${title}</h3>
    <p class="cal-help">${escapeHtml(help)}</p>
    ${fields.map(fieldRow).join("")}
    <div class="row-tools"><button class="btn" id="${generate.id}" type="button">${generate.label}</button></div>
    ${result}
  </section>`;
}

function calibrateHtml() {
  const rules = currentRules();
  const chosenK = state[ADVANCE[rules.firmware].key];
  return [
    calSection("Pressure advance", "Each band prints at one K. Pick the band whose corners are sharpest, then save that K to the filament.", ["pastart", "paend", "pastep"], { id: "pacal", label: "Generate PA test" },
      state.paBands.length ? `${bandLines(state.paBands, (b) => `K ${b.k.toFixed(4)}`)}${plainRow("pachosen", "Chosen K", chosenK, 0, 2, 0.005)}<div class="row-tools"><button class="btn" id="paapply" type="button">Save K to profile</button><button class="btn" id="paexport" type="button">Export PA G-code</button></div>` : ""),
    calSection("Flow", "Each band is one hollow wall at one multiplier. Measure the wall; the band that matches the line width is the flow. 1 leaves a slice unchanged.", ["flowstart", "flowend", "flowstep"], { id: "flowcal", label: "Generate flow test" },
      state.flowBands.length ? `${bandLines(state.flowBands, (b) => `flow ${b.flow.toFixed(3)}`)}${plainRow("flowchosen", "Chosen flow", state.flow, 0.5, 1.5, 0.01)}<div class="row-tools"><button class="btn" id="flowapply" type="button">Save flow to filament</button><button class="btn" id="flowexport" type="button">Export flow G-code</button></div>` : ""),
    calSection("Temperature", "Each band is one hollow wall; the nozzle waits at that band's temperature before it starts. Saving writes the chosen °C onto the filament.", ["tempstart", "tempend", "tempstep"], { id: "tempcal", label: "Generate temperature test" },
      state.tempBands.length ? `${bandLines(state.tempBands, (b) => `${b.temp.toFixed(0)} °C`)}${plainRow("tempchosen", "Chosen °C", state.profile.nozzleTemp, 150, 320, 1)}<div class="row-tools"><button class="btn" id="tempapply" type="button">Save temperature to filament</button><button class="btn" id="tempexport" type="button">Export temperature G-code</button></div>` : ""),
    calSection("Retraction", "Each band is two posts; the travel between them retracts by that band's length. Saving writes the length onto the filament, and the speed when it is not 30 mm/s.", ["retractstart", "retractend", "retractstep"], { id: "retractcal", label: "Generate retraction test" },
      state.retractBands.length ? `${bandLines(state.retractBands, (b) => `${b.length.toFixed(3)} mm`)}${plainRow("retractchosen", "Chosen length mm", state.retractLength, 0, 5, 0.05)}<div class="row-tools"><button class="btn" id="retractapply" type="button">Save retraction to filament</button><button class="btn" id="retractexport" type="button">Export retraction G-code</button></div>` : ""),
  ].join("");
}

function paintCalibrate() {
  const body = document.querySelector("#calibrateBody");
  if (!body) return;
  const typing = document.activeElement instanceof HTMLInputElement && body.contains(document.activeElement) ? document.activeElement.id : "";
  body.innerHTML = calibrateHtml();
  if (typing) document.querySelector<HTMLInputElement>(`#${typing}`)?.focus({ preventScroll: true });
}

let calibrateOpener: HTMLElement | null = null;

export function setCalibrate(open: boolean) {
  const sheet = document.querySelector<HTMLElement>("#calibrate");
  if (!sheet) return;
  if (open && sheet.hidden) calibrateOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const wasOpen = !sheet.hidden;
  sheet.hidden = !open;
  if (open) {
    document.documentElement.dataset.overlay = "calibrate";
    sheet.querySelector<HTMLElement>("input, button")?.focus();
  } else {
    if (document.documentElement.dataset.overlay === "calibrate") delete document.documentElement.dataset.overlay;
    if (wasOpen && calibrateOpener?.isConnected) calibrateOpener.focus();
    calibrateOpener = null;
  }
}

function paintPrinterChip() {
  const library = loadMachineLibrary();
  const label = document.querySelector("#printerChipLabel");
  if (label) label.textContent = machineChipLabel(library);
  const pick = document.querySelector("#printerPick");
  if (pick) setHtml(pick, machinePickHtml(library, activeHeat(library)));
}

/** Open the Printer details group and scroll to it. Simple has no such group, so it steps up to Advanced. */
export function revealPrinterDetails() {
  if (loadSettingsLevel() === "simple") {
    setSettingsLevel("advanced");
    applyFilter();
  }
  if (closedGroups.has("printer")) noteGroupToggle("printer", true);
  const group = document.querySelector<HTMLDetailsElement>('#left .group[data-group="printer"]');
  if (!group) return;
  group.open = true;
  if (window.innerWidth <= 960) document.querySelector(".workspace")?.classList.add("show-left");
  group.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** The slice's filament in grams at the profile's density. */
export function shownGrams(result: SliceResponse) {
  return filamentGrams(result.estimate?.filamentMm ?? 0, state.profile);
}

/** Show grams and cost at the profile's density and price, without asking the engine. */
function paintEstimate() {
  const est = document.querySelector("#estimate");
  if (est) est.innerHTML = estimateHtml();
  paintTiming();
}

export function markEngineDown(message: string) {
  session.engineChecked = true;
  state.engine = message;
  if (session.announcedDown !== message) {
    session.announcedDown = message;
    pushToast(message, "error", {
      label: "Retry",
      run: () => {
        session.announcedDown = "";
        void probe();
      },
    });
  }
  paintEngineLink();
}

export function markEngineUp() {
  session.engineChecked = true;
  state.engine = "";
  session.announcedDown = "";
  paintEngineLink();
}

export function paintEngineLink() {
  const el = document.querySelector<HTMLElement>("#engineLink");
  if (!el) return;
  if (fx.isTauri()) {
    el.hidden = true;
    return;
  }
  const base = apiBase();
  el.hidden = false;
  el.removeAttribute("data-tip");
  el.title = base;
  if (!session.engineChecked) {
    el.dataset.state = "pending";
    el.textContent = "Engine …";
    return;
  }
  if (state.engine.includes("refused the token")) {
    el.dataset.state = "down";
    el.textContent = "Engine unauthorized";
    return;
  }
  if (state.engine) {
    el.dataset.state = "down";
    el.textContent = "Engine unreachable";
    return;
  }
  el.dataset.state = "ok";
  el.textContent = "Engine connected";
  el.removeAttribute("title");
  el.dataset.tip = "Engine connected";
}

export function markBusy(recompute: boolean) {
  state.busy = true;
  state.progress = 0;
  session.busySince = performance.now();
  session.busyRecompute = recompute;
  session.busyPhase = recompute ? "" : "Loading…";
  session.liveProgress = false;
  const mine = session.busySince;
  // Runs only while this job is busy, one frame at a time (so it pauses with a hidden window); the line and meter
  // refresh at most every 100 ms. Nothing is scheduled once the job ends.
  let last = 0;
  const frame = (now: number) => {
    if (!state.busy || session.busySince !== mine) return;
    if (now - last >= 100) {
      last = now;
      document.querySelector("#timing")!.textContent = busyText();
      applySliceProgress(sliceSample(), session.liveProgress ? session.busyPhase : "");
    }
    window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}

function sliceSample() {
  return currentSliceProgress(state.progress, Math.max(0, performance.now() - session.busySince), session.liveProgress);
}

export function busyText() {
  return `${session.busyPhase || "Slicing…"} ${((performance.now() - session.busySince) / 1000).toFixed(1)} s`;
}

/** `action` adds a button to the line; the click is read from `data-banner-action`. */
export function bannerLine(text: string, cls = "", alert = false, action?: { id: string; label: string }) {
  const kind = `${cls ? ` ${cls}` : ""}${action ? " has-action" : ""}`;
  const role = alert ? ` role="alert"` : "";
  const safe = escapeHtml(text);
  const button = action ? `<button class="btn banner-action" type="button" data-banner-action="${action.id}">${escapeHtml(action.label)}</button>` : "";
  return `<div class="banner${kind}"${role} title="${safe}"><span class="banner-text">${safe}</span>${button}</div>`;
}

export const TRANSIENT_ERRORS = new Set([
  "Load a mesh first.",
  "No G-code for this slice.",
  "Load a mesh before comparing blends.",
]);

export function toastTransient(message: string, tone: "warn" | "error") {
  const now = performance.now();
  if (message === session.lastToastText && now - session.lastToastAt < 500) return;
  session.lastToastText = message;
  session.lastToastAt = now;
  pushToast(message, tone);
}

/** Short-lived notices are toasts. What still stands in the way is an issue. */
export function takeTransient() {
  if (state.error && TRANSIENT_ERRORS.has(state.error)) {
    toastTransient(state.error, "error");
    state.error = "";
  }
}

/** The list the pill last showed, so a repaint that changes nothing leaves the open list and its focus alone. */
let shownIssues = "";

/** What is wrong now: the pill in the top bar counts it, and its list says it, with the button that fixes it. */
export function paintBanner() {
  takeTransient();
  const bits: string[] = [];
  if (state.engine) bits.push(bannerLine(state.engine));
  if (state.error) bits.push(bannerLine(state.error, "", true));
  if (state.notice) bits.push(bannerLine(state.notice, "warn"));
  if (state.result && !state.result.sanity.ok) bits.push(bannerLine(state.result.sanity.notes.join(" ") || "G-code checks failed"));
  const objects = state.result?.objects;
  const unheld = coverageWarning(objects ? objects.flatMap((o) => o.coverage) : (state.result?.coverage ?? []));
  if (unheld) bits.push(bannerLine(unheld, "warn"));
  const air = objects?.map((o) => o.inAir).filter((a) => !!a);
  const paintedOnly = supportModeOf(state) === "paint";
  const floating = inAirWarning(
    air?.length ? { islands: air.reduce((n, a) => n + a!.islands, 0), overhangs: air.reduce((n, a) => n + a!.overhangs, 0) } : state.result?.inAir,
    paintedOnly,
  );
  if (floating) bits.push(bannerLine(floating, "warn", false, paintedOnly ? { id: "paint", label: "Paint supports" } : { id: "supports", label: "Turn on supports" }));
  paintIssues(bits);
  paintSliceRail();
}

function paintIssues(lines: string[]) {
  const text = lines.join("");
  if (text === shownIssues) return;
  const pill = document.querySelector<HTMLDetailsElement>("#issues")!;
  // An error answers something the user just did, so its list opens by itself. A warning only lights the pill.
  const failed = !!state.error && !shownIssues.includes(bannerLine(state.error, "", true));
  shownIssues = text;
  document.querySelector("#banner")!.innerHTML = text;
  document.querySelector("#issuesCount")!.textContent = `${lines.length} issue${lines.length === 1 ? "" : "s"}`;
  pill.hidden = lines.length === 0;
  pill.dataset.tone = lines.some((line) => !line.includes("banner warn")) ? "error" : "warn";
  pill.open = failed || (pill.open && lines.length > 0);
}

/** A slice's progress: a line under the top bar, over the workspace. */
function paintSliceRail() {
  let bar = "";
  if (state.busy) {
    const sample = sliceSample();
    const indeterminate = !(sample.fraction > 0 && sample.fraction < 1);
    const pct = indeterminate ? 30 : Math.max(4, sample.fraction * 100);
    bar = `<div class="progress${indeterminate ? " indeterminate" : ""}" data-state="slicing" role="progressbar" aria-label="Slice progress" aria-valuemin="0" aria-valuemax="100"${indeterminate ? "" : ` aria-valuenow="${Math.round(sample.fraction * 100)}"`}><span style="width:${pct}%"></span></div>`;
  }
  document.querySelector("#sliceRail")!.innerHTML = bar;
  const meter = document.querySelector<HTMLElement>("#sliceMeter");
  if (!state.busy) meter?.setAttribute("hidden", "");
  else applySliceProgress(sliceSample(), session.liveProgress ? session.busyPhase : "");
}

// Group cards

/** Groups the user closed, kept across sessions. */
export const closedGroups = loadClosedGroups(GROUPS.filter((group) => group.closed).map((group) => group.id));

const SUB_KEY = "lime-slice-open-subgroups" as const;

/** Folded parts inside a card (the Objects card's rotation and alignment). Closed until the user opens one; the choice is kept. */
const openSubgroups: Set<string> = (() => {
  const stored = prefs.getJson(SUB_KEY);
  return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : []);
})();

export function subgroupOpen(id: string): boolean {
  return openSubgroups.has(id);
}

export function noteSubgroupToggle(id: string, open: boolean) {
  if (open) openSubgroups.add(id);
  else openSubgroups.delete(id);
  prefs.setJson(SUB_KEY, [...openSubgroups]);
}

/** What the folded header says: the turn, or that there is none. */
function poseSummary(euler: { rx: number; ry: number; rz: number }): string {
  const turns = (["rx", "ry", "rz"] as const).filter((axis) => Math.abs(euler[axis]) >= 0.05).map((axis) => `${axis.slice(1).toUpperCase()} ${formatDeg(euler[axis])}°`);
  return turns.length ? `Turn ${turns.join(", ")}` : "Turn, Align to…";
}

export function noteGroupToggle(id: string, open: boolean) {
  if (open) closedGroups.delete(id);
  else closedGroups.add(id);
  saveClosedGroups(closedGroups);
}

function groupCardHtml(group: GroupSpec, rules: Rules, ctx: SchemaContext): string {
  const body = controlsOf(group.id).map((spec) => controlHtml(spec, rules, ctx)).join("");
  const hidden = group.id === "objects" && !state.placed ? " hidden" : "";
  return `<details class="group" data-group="${group.id}" data-level="${group.tier}" style="--hue: var(${group.accent})"${closedGroups.has(group.id) ? "" : " open"}${hidden}>
    <summary class="group-head"><span class="group-tick" aria-hidden="true"></span><span class="group-title">${escapeHtml(group.title)}</span><span class="group-sum">${escapeHtml(groupSummaryText(group, ctx))}</span><span class="group-chev" aria-hidden="true"></span></summary>
    <div class="group-body">${body}</div>
  </details>`;
}

const PAINT_SUPPORTS = { id: "paintSupportsBtn", tool: "paint", label: "Paint", command: "paint-supports" };
const EDIT_TREES = { id: "editTreesBtn", tool: "supports", label: "Edit trees", command: "edit-supports" };

const CUSTOM: Record<string, () => string> = {
  strategyRows: strategyRowsHtml,
  objectTools: objectToolsHtml,
  objectList: () => String(objectListHtml()),
  objectPlace: objectPlaceHtml,
  objectOverrides: () => {
    const selected = selectedObject(state.plate);
    return selected ? objectOverrideFields(selected) : "";
  },
  printOrderFields: () => printOrderFields(currentRules()),
  modifiers: () => `<div class="subhead" data-tip="${escapeHtml(OVERRIDES_TIP)}">Modifiers</div>${overrideSectionHtml(state.overrides, state.selectedVolumeId, state.modifierTool)}`,
  seamTools: () => toolRow([{ id: "seamPaintBtn", tool: "seam", label: "Paint seam", command: "paint-seam" }]),
  reinforceTools: () => toolRow([{ id: "reinforcePaintBtn", tool: "reinforce", label: "Reinforce", command: "paint-reinforce" }]),
  // Painted only has nothing to edit until paint asks for it, so Paint leads, right under the choice.
  supportPaintTools: () => toolRow([{ ...PAINT_SUPPORTS, tip: "Supports grow only where you paint Enforce. Block stops them inside it." }]),
  supportTools: () => toolRow(supportModeOf(state) === "paint" ? [EDIT_TREES] : [PAINT_SUPPORTS, EDIT_TREES]),
  machine: machineHtml,
};

function controlHtml(spec: ControlSpec, rules: Rules, ctx: SchemaContext): string {
  if (spec.rule && rules.hidden.has(spec.rule)) return "";
  if (spec.when && !spec.when(state)) return "";
  if (spec.kind.type === "custom") {
    const body = CUSTOM[spec.id]?.() ?? "";
    return body ? `<div class="slot" data-slot="${spec.id}" data-level="${spec.tier}">${body}</div>` : "";
  }
  const value = controlValue(spec);
  // A locked control shows what the slice does, not the choice it keeps for a printer that allows it.
  const locked = lockedReason(spec, rules);
  const attrs = `data-level="${spec.tier}" data-label="${escapeHtml(spec.label.toLowerCase())}"${spec.keywords ? ` data-keywords="${escapeHtml(spec.keywords)}"` : ""}${tipAttr(locked ?? spec.tip)}`;
  const cls = `row setting${spec.parent ? " sub" : ""}${locked ? " is-disabled" : ""}`;
  const label = spec.scrub
    ? `<span class="row-label scrub-label" data-scrub="field">${escapeHtml(spec.label)}</span>`
    : `<span class="row-label">${escapeHtml(spec.label)}</span>`;
  if (spec.kind.type === "check") {
    // Still focusable, so the reason reaches the keyboard and a screen reader; a click on it is cancelled in wire.ts.
    if (locked) return `<label class="${cls}" ${attrs}>${label}<input id="${spec.id}" type="checkbox" class="switch" role="switch" ${LOCKED_ON.has(spec.rule!) ? "checked " : ""}aria-disabled="true" aria-description="${escapeHtml(locked)}"/></label>`;
    return `<label class="${cls}" ${attrs}>${label}<input id="${spec.id}" type="checkbox" class="switch" role="switch" ${value ? "checked" : ""}/></label>`;
  }
  if (spec.kind.type === "segmented") {
    const choices = spec.kind.options.map(([v, l]) => `<label class="seg-opt"><input id="${spec.id}-${v}" type="radio" name="${spec.id}" value="${v}"${v === value ? " checked" : ""}/><span>${escapeHtml(l)}</span></label>`).join("");
    return `<div class="${cls} seg-row" ${attrs}><div class="seg" id="${spec.id}" role="radiogroup" aria-label="${escapeHtml(spec.label)}" data-segmented="${spec.id}">${choices}</div></div>`;
  }
  if (spec.kind.type === "select") {
    const options = resolveOptions(spec.kind, ctx).map(([v, l]) => `<option value="${v}" ${v === value ? "selected" : ""}>${l}</option>`).join("");
    return `<label class="${cls}" ${attrs}>${label}<select id="${spec.id}">${options}</select></label>`;
  }
  const max = resolveMax(spec.kind, ctx);
  if (spec.kind.type === "range") {
    return `<label class="${cls} range" ${attrs} id="${spec.id}Label">${label}<output class="row-out" for="${spec.id}">${value}%</output><input id="${spec.id}" type="range" min="${spec.kind.min}" max="${max}" step="${spec.kind.step}" value="${value}" /></label>`;
  }
  const placeholder = spec.placeholder ? ` placeholder="${escapeHtml(spec.placeholder(state))}"` : "";
  const note = refusedNoteHtml(spec);
  const described = note ? ` aria-invalid="true" aria-describedby="${spec.id}Note"` : "";
  return `<label class="${cls}" ${attrs}>${label}<input id="${spec.id}" type="number" min="${spec.kind.min}" max="${max}" step="${spec.kind.step}" value="${value}"${placeholder}${described} />${note}</label>`;
}

function tipAttr(tip?: string) {
  return tip ? ` data-tip="${escapeHtml(tip)}"` : "";
}

/** A field row the calibration sheet and the gear panel render outside the group cards. */
export function fieldRow(id: string): string {
  const spec = controlById(id);
  if (!spec) return "";
  return controlHtml(spec, currentRules(), schemaContext());
}

function kbdHtml(command: string): string {
  const chord = keyOf(command);
  return chord ? `<kbd>${escapeHtml(chordGlyphs(chord))}</kbd>` : "";
}

function strategyRowsHtml(): string {
  const current = card();
  return `<div class="strat-list" role="group" aria-label="Strategy">${STRATEGY_ROWS.map((row) => `
    <button class="strat" type="button" data-card="${row.id}" aria-pressed="${current === row.id}" data-tip="${escapeHtml(row.tip)}">
      <i class="strat-swatch" data-swatch="${row.id}" aria-hidden="true"></i>
      <span class="strat-name">${row.name}</span>
      <small>${escapeHtml(row.copy)}</small>
      ${kbdHtml(row.command)}
    </button>`).join("")}</div>`;
}

function icon(node: IconNode): string {
  return createElement(node, { width: 16, height: 16, "aria-hidden": "true", class: "ico" }).outerHTML;
}

function toolRow(buttons: { id: string; tool: string; label: string; command: string; tip?: string }[]): string {
  return `<div class="row-tools">${buttons.map((b) => {
    const kbd = kbdHtml(b.command);
    return `<button class="btn" id="${b.id}" type="button" data-rail-tool="${b.tool}"${b.tip ? ` data-tip="${escapeHtml(b.tip)}"` : ""}>${escapeHtml(b.label)}${kbd ? ` ${kbd}` : ""}</button>`;
  }).join("")}</div>`;
}

/** The object tool's chord, so the hover tip can show it as a key cap. */
function objectShortcut(id: string): string | undefined {
  const command = COMMANDS.find((item) => item.target?.split(",").some((part) => part.trim() === `#${id}`));
  return command ? shortcutOf(command) : undefined;
}

/** The button's sentence plus its chord, when it has one. An empty slot is left off. */
function tipWithKey(id: string, tip: string): string {
  return tipWithShortcut(tip, objectShortcut(id));
}

function objectToolsHtml(): string {
  const many = printedObjects(state.plate.objects).length > 1;
  const tool = (id: string, node: IconNode, tip: string, extra = "", aria = tip) => {
    const said = tipWithKey(id, tip);
    const key = objectShortcut(id);
    const keys = key ? ` aria-keyshortcuts="${escapeHtml(key)}"` : "";
    return `<button class="tool-btn" id="${id}" type="button" data-tip="${escapeHtml(said)}" aria-label="${escapeHtml(aria)}"${keys}${extra}>${icon(node)}</button>`;
  };
  const spin = (axis: "X" | "Y" | "Z") =>
    `<button class="tool-btn" id="rot${axis}" type="button" data-tip="Turn 90° about ${axis}" aria-label="Turn 90 degrees about ${axis}">${icon(RotateCw)}<sub>${axis.toLowerCase()}</sub></button>`;
  return `<div class="obj-tools" id="objTools" role="toolbar" aria-label="Object tools">
    ${tool("plateAdd", Plus, "Add object from a file")}
    ${tool("plateDuplicate", Copy, "Duplicate")}
    ${tool("plateArrange", LayoutGrid, "Arrange", many ? "" : " disabled")}
    ${tool("center", Crosshair, "Center on bed")}
    ${tool("layflat", ArrowDownToLine, "Lay flat")}
    <span class="tool-sep" aria-hidden="true"></span>
    ${spin("X")}${spin("Y")}${spin("Z")}
    <details class="obj-more" hidden>
      <summary class="tool-btn" aria-label="More object tools" data-tip="More object tools">⋯</summary>
      <div class="obj-more-menu" role="menu"></div>
    </details>
  </div>`;
}

let dockObserved = false;
let fittingTools = false;

/** The dock's width changes without a window resize when a splitter or a test sets it. */
function watchSettingsDock() {
  if (dockObserved || typeof ResizeObserver === "undefined") return;
  const dock = document.querySelector("#left");
  if (!dock) return;
  dockObserved = true;
  new ResizeObserver(() => fitObjectTools()).observe(dock);
}

let fitAsked = false;
/**
 * The same with the next frame, before it is painted: measuring makes the browser lay the whole panel out at once, and a
 * change can draw the panel more than once.
 */
function fitToolsSoon() {
  if (fitAsked) return;
  fitAsked = true;
  requestAnimationFrame(() => {
    fitAsked = false;
    fitObjectTools();
  });
}

/** Keep the object tools on one line. What does not fit moves into the ⋯ menu. */
export function fitObjectTools() {
  if (fittingTools) return;
  fittingTools = true;
  try {
    watchSettingsDock();
    const row = document.querySelector<HTMLElement>("#objTools");
    const more = row?.querySelector<HTMLDetailsElement>(".obj-more");
    const menu = row?.querySelector<HTMLElement>(".obj-more-menu");
    if (!row || !more || !menu) return;
    while (menu.firstChild) row.insertBefore(menu.firstChild, more);
    more.hidden = true;
    const height = row.querySelector<HTMLElement>(".tool-btn")?.offsetHeight ?? 28;
    const overflows = () => row.scrollWidth > row.clientWidth + 1 || row.scrollHeight > height + 1;
    if (!overflows()) return;
    more.hidden = false;
    const movable = [...row.querySelectorAll<HTMLElement>(":scope > .tool-btn, :scope > .tool-sep")].filter((node) => node !== more.querySelector("summary"));
    while (overflows() && movable.length > 1) {
      const node = movable.pop();
      if (!node || node === more) continue;
      menu.prepend(node);
    }
    const first = menu.firstElementChild;
    if (first?.classList.contains("tool-sep")) first.remove();
  } finally {
    fittingTools = false;
  }
}

if (typeof window !== "undefined") window.addEventListener("resize", () => fitObjectTools());

/** The placement fields drawn again where they stand, when something they show was worked out after the draw. */
function refreshObjectPlace() {
  const slot = document.querySelector<HTMLElement>('[data-slot="objectPlace"]');
  // A field being typed in is left alone: the next draw of the panel shows the row.
  if (!slot || slot.contains(document.activeElement)) return;
  // The same markup the panel's own draw puts here, built by this module with its values escaped.
  setHtml(slot, raw(objectPlaceHtml()));
  scheduleOrient();
}

/** Orient's rows load with the scorer, after the panel is on screen, so the first chunk does not carry it. */
let orientTicket = 0;
function scheduleOrient(): void {
  if (!document.querySelector("#orientSection")) return;
  const mine = ++orientTicket;
  void import("./orient-ui.ts").then(({ paintOrient }) => {
    if (mine !== orientTicket) return;
    paintOrient();
  });
}

/** A row to close the holes of the selected mesh, once its open edges have been counted and there are some. */
function closeHolesHtml(): string {
  const open = state.sourcePos ? openEdgesOf(state.sourcePos, refreshObjectPlace) : 0;
  if (open === 0) return "";
  const tip = `${open} ${open === 1 ? "edge" : "edges"} of this mesh are open: holes the slicer has to guess across. This fills them. The object stays where it is and becomes a mesh.`;
  return `<div class="separate-row" data-tip="${escapeHtml(tip)}"><button class="btn" id="closeHoles" type="button" aria-label="Close holes">Close holes · ${open} open ${open === 1 ? "edge" : "edges"}</button></div>`;
}

function separateShellsHtml(): string {
  const mesh = state.mesh;
  const solids = mesh && isStepName(mesh.name) ? stepSolidHint(mesh.bytes) : 0;
  if (mesh && separateBy(mesh.name, solids) === "solids") {
    const label = `Separate into ${solids} objects`;
    const tip = `Make ${solids} objects from the solids of this STEP file. They stay where they are, each a solid Model can edit.`;
    return `<div class="separate-row" data-tip="${escapeHtml(tip)}"><button class="btn" id="separateShells" type="button" aria-label="${escapeHtml(label)}">${escapeHtml(label)}</button></div>`;
  }
  const shells = state.sourcePos ? shellCount(state.sourcePos) : 0;
  const ready = shells >= 2;
  const tip = ready
    ? `Make ${shells} objects from the separate shells. They stay where they are. Cut faces are not laid on the bed.`
    : "This object is one connected solid.";
  const label = ready ? `Separate into ${shells} objects` : "Separate into plate objects";
  return `<div class="separate-row" data-tip="${escapeHtml(tip)}"><button class="btn" id="separateShells" type="button"${ready ? "" : " disabled"} aria-label="${escapeHtml(label)}">${escapeHtml(label)}</button></div>`;
}

export function isStepName(name: string) {
  return /\.(step|stp)$/i.test(name);
}

export function needsEngine(name: string) {
  return /\.(3mf|step|stp)$/i.test(name);
}

function plateRows() {
  const bedX = state.profile.bedX;
  const bedY = state.profile.bedY;
  const bedZ = state.profile.bedZ;
  const library = loadMachineLibrary();
  const rules = currentRules(library);
  const beltWidth = beltStamp(library)?.widthMm ?? bedX;
  const limit = (bounds: Parameters<typeof offBed>[0]) => offBed(bounds, rules.belt ? beltWidth : bedX, bedY, bedZ, rules.belt);
  const rows = state.plate.objects.map((obj) => ({ obj, part: placeObject(obj, bedX, bedY) }));
  return { rows, limit };
}

/** E3. The plate's objects for Model's Inspect: name and size, as the object list says them. */
export function plateObjectSizes(): { id: string; name: string; size: string; description?: string }[] {
  return plateRows().rows.map(({ obj, part }) => {
    const root = modelTrees.get(obj.modelTree ?? "")?.nodes.get(ROOT);
    return { id: obj.id, name: obj.name, size: boundsSize(part.bounds), ...(root?.plugin && root.name ? { description: root.name } : {}) };
  });
}

/** Replace only the object list, so a study link can appear without rebuilding every field. */
export function refreshObjectList() {
  const slot = document.querySelector<HTMLElement>('[data-slot="objectList"]');
  if (!slot) return;
  setHtml(slot, html`${objectListHtml()}`);
}

const EYE_OPEN = raw(`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>`);
const EYE_SHUT = raw(`<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" opacity=".55"/><path d="M2.5 13.5l11-11" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`);

function objectListHtml(): Html | "" {
  if (!state.placed) return "";
  const { rows, limit } = plateRows();
  // --- Assemblies M5. In the assembly view the bed's XY overlap test does not apply: a lifted hook is not on the bed.
  const pairs = assemblyView.on ? [] : overlapPairs(rows.filter(({ obj }) => prints(obj)).map(({ obj, part }) => ({ id: obj.id, name: obj.name, bounds: part.bounds })));
  const many = rows.length > 1;
  const assemblies = liveAssemblies();
  const selectedName = rows.find(({ obj }) => obj.id === state.plate.selectedId)?.obj.name ?? "";
  // Object names come from files and MCP: every value below goes in through `html`, escaped.
  const row = ({ obj, part }: (typeof rows)[number]) => {
    const printing = prints(obj);
    const notes = printing ? limit(part.bounds) : [];
    const marks = objectMarks(obj);
    const splitNote: string | null = fx.exportSplitNote?.(obj.id) ?? null;
    const sheetNote = obj.sheet ? SHEET_OBJECT_NOTE : null;
    const boughtNote = usuallyBoughtTree(modelTrees.get(obj.modelTree ?? "")) ? (printing ? BOUGHT_PRINTED : BOUGHT_NOT_PRINTED) : null;
    // --- Print transitions (decision 5): steps made for another pose, with Re-aim and Keep.
    const stale: { text: string } | null = fx.transitionStaleNote?.(obj.id) ?? null;
    const selected = obj.id === state.plate.selectedId;
    const group = assemblyOf(assemblies, obj.id);
    const chainIds = componentIds(state.plate.objects, obj.id);
    const chainHead = chainIds.length > 1 && chainIds[0] === obj.id;
    const link = many && !selected
      ? html`<button class="btn obj-link" type="button" data-chain-link="${obj.id}" aria-label="Link ${obj.name} to ${selectedName}" data-tip="Link to ${selectedName}. The child follows through its pivot.">Link</button>`
      : "";
    const unlink = obj.chain
      ? html`<button class="btn obj-unlink" type="button" data-chain-unlink="${obj.id}" aria-label="Unlink ${obj.name}" data-tip="Unlink from its parent. It stays where it is.">Unlink</button>`
      : "";
    // The eye hides the part in the 3D view only: it is still sliced and printed. The selected part is always shown.
    const off = isHidden(obj.id) && !selected;
    const eye = !many ? ""
      : selected
        ? html`<button class="btn obj-eye" type="button" data-prep-eye="${obj.id}" aria-pressed="false" aria-label="Hide ${obj.name}" data-tip="Selected, always shown. Select another part to hide this one." disabled>${EYE_OPEN}</button>`
        : html`<button class="btn obj-eye" type="button" data-prep-eye="${obj.id}" aria-pressed="${off ? "true" : "false"}" aria-label="${off ? "Show" : "Hide"} ${obj.name}" data-tip="${off ? "Show" : "Hide"} ${obj.name} in the 3D view (Alt-click: only this one).${printing ? " It is still printed." : ""}">${off ? EYE_SHUT : EYE_OPEN}</button>`;
    // Present with one part too. A stale slice is the toggle's only effect outside this list and the faded part.
    const printToggle = html`<button class="btn obj-print" type="button" data-dont-print="${obj.id}" aria-pressed="${printing ? "false" : "true"}" aria-label="Don't print ${obj.name}" data-tip="${printing ? `Don't print: leave ${obj.name} out of the slice and the print layout. It stays in Model and Pose.` : `${obj.name} is not printed. Click to print it again.`}">${raw(icon(printing ? Printer : PrinterX))}</button>`;
    const made = obj.material === undefined ? null : materialName(obj.material);
    const materialButton = html`<button class="btn obj-material" type="button" data-part-material="${obj.id}" data-set="${made ? "true" : "false"}" aria-haspopup="menu" aria-expanded="false" aria-label="Material of ${obj.name}" data-tip="Material: ${made ?? "the filament"}. What ${obj.name} weighs in Pose and in a run. The slice does not change.">${raw(icon(Weight))}</button>`;
    const chainOpen = chainHead && session.chainRoot === obj.id;
    return html`
      ${chainHead ? html`<div class="obj-group" role="listitem" data-chain-head="${obj.id}" data-selected="${chainOpen ? "true" : "false"}">
        <button class="obj-select" type="button" data-chain-select="${obj.id}" aria-pressed="${chainOpen ? "true" : "false"}" data-tip="Select this chain. Move, rotate, scale, duplicate and delete then treat it as one part."><b>Chain</b><span>${chainIds.length} parts</span></button>
        <div class="obj-actions"><button class="btn obj-remove" type="button" data-chain-remove="${obj.id}" aria-label="Delete chain from ${obj.name}">Delete chain</button></div>
      </div>` : ""}
      <div class="obj obj-row${group ? " obj-member" : ""}" role="listitem" data-plate-id="${obj.id}" data-selected="${selected ? "true" : "false"}" data-hidden="${off ? "true" : "false"}" data-prints="${printing ? "true" : "false"}"${group ? html` data-assembly="${group.id}"` : ""}>
        <button class="obj-select" type="button" data-plate-select="${obj.id}" aria-pressed="${selected ? "true" : "false"}" data-tip="${obj.name} · ${triangleLine(obj.sourcePos.length / 9)}${off ? (printing ? " · Hidden in the view, still printed" : " · Hidden in the view") : ""} · Double-click to rename (F2)">
          <b>${obj.name}</b>
          <span>${boundsSize(part.bounds)} mm</span>
          ${printing ? "" : html`<span class="obj-not-printed">Not printed</span>`}
          ${made ? html`<span class="obj-made-of">${made}</span>` : ""}
          ${marks ? html`<span class="obj-marks">${marks}</span>` : ""}
          ${notes.length ? html`<em class="obj-note">${notes.join("; ")}</em>` : ""}        </button>
        <div class="obj-actions">
          ${materialButton}
          ${printToggle}
          ${eye}
          ${link}
          ${unlink}
          <!-- --- A7 model check --- -->
          ${obj.sim ? html`<button class="btn obj-stress" type="button" data-plate-stress="${obj.id}">Stress</button>` : ""}
          <button class="btn obj-check" type="button" data-plate-check="${obj.id}" aria-label="Check ${obj.name}">Check</button>
          <button class="btn obj-frame" type="button" data-plate-frame="${obj.id}" aria-label="Frame ${obj.name}">Frame</button>
          ${many ? html`<button class="btn obj-remove" type="button" data-plate-remove="${obj.id}" aria-label="Remove ${obj.name}">Remove</button>` : ""}
        </div>
        ${splitNote ? html`<p class="obj-split">${splitNote}</p>` : ""}
        ${sheetNote ? html`<p class="obj-split obj-sheet" data-sheet="true">${sheetNote}</p>` : ""}
        ${boughtNote ? html`<p class="obj-split obj-bought" data-bought="true">${boughtNote}</p>` : ""}
        ${stale ? html`<div class="obj-stale" role="status" data-transition-stale="${obj.id}"><p>${stale.text}</p><div class="obj-stale-actions"><button class="btn" type="button" data-transition-reaim="${obj.id}" data-tip="Open Model and rebuild these steps with the build direction of this pose">Re-aim</button><button class="btn" type="button" data-transition-keep="${obj.id}" data-tip="Keep them as they are, made for the other pose">Keep</button></div></div>` : ""}
      </div>`;
  };
  // Each assembly's members follow its header where the first of them stands, root first; other objects keep their place.
  const shown = new Set<string>();
  const list = rows.map((item) => {
    if (shown.has(item.obj.id)) return "";
    const group = assemblyOf(assemblies, item.obj.id);
    if (!group) return row(item);
    const members = group.members.flatMap((member) => rows.filter((other) => other.obj.id === member.object));
    for (const member of members) shown.add(member.obj.id);
    return html`
      <div class="obj-group" role="listitem" data-assembly-head="${group.id}">
        <div class="obj-group-name"><b>${group.name}</b><span>${members.length} parts</span></div>
        <div class="obj-actions">
          <button class="btn obj-layout" type="button" data-assembly-layout="${group.id}" aria-label="Lay out ${group.name}" data-tip="Lay out these parts on the bed for print, around the other objects. The assembly stays as it is.">Lay out</button>
          <button class="btn" type="button" data-edit-in-pose="${group.id}" aria-label="Edit ${group.name} in Pose" data-tip="Open Pose with this assembly selected.">Edit in Pose</button>
        </div>
      </div>${members.map(row)}`;
  });
  const overlap = pairs.map((pair) => pair.line).join("; ");
  return html`
    <div class="object-list" id="objectList"><div role="list">${rows.length ? list : html`<div class="obj" role="listitem"><b>${state.mesh?.name ?? "part"}</b><span>${boundsSize(state.placed.bounds)} mm</span></div>`}</div></div>
    ${many && hiddenCount() > 0 ? html`<div class="meta obj-hidden-note" id="plateHiddenNote"><span>${hiddenCount()} hidden in the 3D view. ${rows.some(({ obj }) => isHidden(obj.id) && prints(obj)) ? "Hidden parts are still sliced and printed." : ""}</span> <button class="btn" type="button" data-prep-showall>Show all</button></div>` : ""}
    ${overlap ? html`<div class="meta warn-text" id="plateOverlap">${overlap} <button class="btn" type="button" data-plate-arrange>Arrange</button></div>` : ""}`;
}

function pivotMm(n: number): string {
  const text = String(Math.round(n * 1000) / 1000);
  return text === "-0" ? "0" : text;
}

function pivotChainHtml(obj: ReturnType<typeof selectedObject>): string {
  if (!obj) return "";
  const centre = centreOf(obj.sourcePos);
  const custom = !!obj.pivot && usingCustomPivot(obj.pivot, centre);
  const value = (n: number | undefined) => (custom && n !== undefined ? pivotMm(n) : "");
  return `
    <details class="subgroup" id="pivotChainGroup" data-sub="pivot-chain"${subgroupOpen("pivot-chain") ? " open" : ""}>
      <summary><span>Pivot and chain</span><span class="subgroup-sum">${custom ? "Custom pivot" : "Centre"}</span></summary>
      <div class="subgroup-body">
        <div class="grid3">
          <label class="setting" data-label="pivot x" data-keywords="pivot origin joint">Pivot X<input id="pivotX" type="number" step="0.1" placeholder="${pivotMm(centre[0])}" value="${value(obj.pivot?.[0])}" aria-label="Pivot X" /></label>
          <label class="setting" data-label="pivot y" data-keywords="pivot origin joint">Pivot Y<input id="pivotY" type="number" step="0.1" placeholder="${pivotMm(centre[1])}" value="${value(obj.pivot?.[1])}" aria-label="Pivot Y" /></label>
          <label class="setting" data-label="pivot z" data-keywords="pivot origin joint">Pivot Z<input id="pivotZ" type="number" step="0.1" placeholder="${pivotMm(centre[2])}" value="${value(obj.pivot?.[2])}" aria-label="Pivot Z" /></label>
        </div>
        <button class="btn" id="pivotReset" type="button">Reset pivot</button>
        <p class="meta">Source millimetres. Empty is the centre the part already turns about. Turn and Scale keep a custom pivot still. Shift-click with the Pivot tool snaps to a corner, the centre, or a vertex.</p>
      </div>
    </details>`;
}

function objectPlaceHtml(): string {
  if (!state.placed) return "";
  const { limit } = plateRows();
  const selected = selectedObject(state.plate);
  const selectedPart = selected ? placeObject(selected, state.profile.bedX, state.profile.bedY) : state.placed;
  const b = selectedPart.bounds;
  const cx = ((b.min[0] + b.max[0]) / 2).toFixed(1);
  const cy = ((b.min[1] + b.max[1]) / 2).toFixed(1);
  const z0 = b.min[2].toFixed(1).replace(/^-0\.0$/, "0.0");
  const selectedNotes = limit(b);
  const euler = orientEuler(state.orient);
  const scaleShown = suggestedPartPercent() ?? Math.round(state.partScale * 100);
  return `
    ${selectedNotes.length ? `<div class="meta warn-text">${selectedNotes.join("; ")}</div>` : ""}
    <div class="grid3" id="placeXY" data-bed-z="${z0}">
      <label class="setting" data-label="position x" data-keywords="placement move bed offset"><span class="scrub-label" data-scrub="x">X mm</span><input id="placeX" type="number" step="0.1" value="${cx}" aria-label="Position X" /></label>
      <label class="setting" data-label="position y" data-keywords="placement move bed offset"><span class="scrub-label" data-scrub="y">Y mm</span><input id="placeY" type="number" step="0.1" value="${cy}" aria-label="Position Y" /></label>
      <label class="setting" data-label="scale %" data-keywords="placement size percent"><span class="scrub-label" data-scrub="scale">Scale %</span><input id="partScale" type="number" min="10" max="400" step="5" value="${scaleShown}" /></label>
    </div>
    <details class="subgroup" id="objPoseGroup" data-sub="object-pose"${subgroupOpen("object-pose") ? " open" : ""}>
      <summary><span>Turn and align</span><span class="subgroup-sum">${poseSummary(euler)}</span></summary>
      <div class="subgroup-body">
    <div class="grid3" id="placeRot">
      <label class="setting" data-label="turn x" data-keywords="rotation rotate angle degrees gizmo"><span class="scrub-label" data-scrub="rx">Turn X °</span><input id="placeRx" type="number" step="0.1" value="${formatDeg(euler.rx)}" aria-label="Turn X" /></label>
      <label class="setting" data-label="turn y" data-keywords="rotation rotate angle degrees gizmo"><span class="scrub-label" data-scrub="ry">Turn Y °</span><input id="placeRy" type="number" step="0.1" value="${formatDeg(euler.ry)}" aria-label="Turn Y" /></label>
      <label class="setting" data-label="turn z" data-keywords="rotation rotate angle degrees gizmo"><span class="scrub-label" data-scrub="rz">Turn Z °</span><input id="placeRz" type="number" step="0.1" value="${formatDeg(euler.rz)}" aria-label="Turn Z" /></label>
    </div>
    ${alignHtml(state.plate.objects.filter((obj) => obj.id !== state.plate.selectedId).map((obj) => ({ id: obj.id, name: obj.name })))}
    <div id="orientSection" class="orient" role="group" aria-label="Orient"></div>
      </div>
    </details>
    ${pivotChainHtml(selected)}
    <label class="row setting" data-label="settle on the bed" data-keywords="rest flat contact rotate snap collide" data-tip="While you turn the part with the rotate rings, snap it to the flat face that touches the bed most, near the angle you hold."><span class="row-label">Settle on the bed</span><input id="settleOn" type="checkbox" class="switch" role="switch" ${settleOn() ? "checked" : ""}/></label>
    ${separateShellsHtml()}
    ${closeHolesHtml()}
    ${isStepName(state.mesh?.name ?? "") ? `<label class="row setting" data-label="step chord mm" data-keywords="tessellation tolerance"><span class="row-label" data-tip="Largest gap between a curved STEP surface and its triangles, in mm">STEP chord</span><input id="stepTol" type="number" min="0.01" max="2" step="0.01" value="${state.stepTolerance}" /></label>` : ""}
  `;
}

const SEQUENTIAL = {
  seqclear: { key: "sequentialClearance", max: 100 },
  seqgantry: { key: "sequentialGantry", max: 500 },
} as const;
type SequentialId = keyof typeof SEQUENTIAL;

const TYPED_FIELDS = ["seqclear", "seqgantry", "placeX", "placeY", "placeRx", "placeRy", "placeRz", "objInfill", "objWalls", "objSpeed", "pivotX", "pivotY", "pivotZ"];

/** The typed field the user is in, including one whose text was already stored. A rebuild replaces the input, so focus has to be put back or the caret is gone. */
function focusedTypedField(): HTMLInputElement | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLInputElement) || !TYPED_FIELDS.includes(el.id)) return null;
  return el;
}

/** Unstored text only. A field that already matches what it shows must not be committed again. */
function uncommittedTyped(el: HTMLInputElement | null): HTMLInputElement | null {
  if (!el || el.value === el.defaultValue) return null;
  return el;
}

/** These commit on `change`, so a re-render while one holds typed text must commit it first and give focus back. */
function typedField(): HTMLInputElement | null {
  return uncommittedTyped(focusedTypedField());
}

function fieldValue(id: string): string {
  return document.querySelector<HTMLInputElement>(`#${id}`)?.value ?? "";
}

function pivotFieldValues(): [string, string, string] {
  return [fieldValue("pivotX"), fieldValue("pivotY"), fieldValue("pivotZ")];
}

/** Commits a typed field the way its change handler does. False when nothing was stored. */
function commitTypedField(el: HTMLInputElement): boolean {
  switch (el.id) {
    case "seqclear":
    case "seqgantry":
      return noteSequential(el.id, el.value);
    case "placeX":
    case "placeY": {
      const mm = Number(el.value);
      if (!Number.isFinite(mm)) return false;
      noteEdit();
      fx.setPlaceCenter(el.id === "placeX" ? "x" : "y", mm);
      refreshObjectList();
      return true;
    }
    case "placeRx":
    case "placeRy":
    case "placeRz": {
      const deg = Number(el.value);
      if (!Number.isFinite(deg)) return false;
      noteEdit();
      fx.setOrientAngle(el.id === "placeRx" ? "x" : el.id === "placeRy" ? "y" : "z", deg);
      refreshObjectList();
      return true;
    }
    case "objInfill":
    case "objWalls":
    case "objSpeed":
      return noteObjectOverride(el.id, el.value);
    case "pivotX":
    case "pivotY":
    case "pivotZ":
      return fx.notePivotTriple?.(pivotFieldValues()) ?? false;
    default:
      return false;
  }
}

/** Empty is 0, the engine's default. A value outside `0..max` is ignored. */
function sequentialMm(raw: string, max: number): number | undefined {
  const text = raw.trim();
  if (text === "") return 0;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || n > max) return undefined;
  return Math.round(n * 1000) / 1000;
}

/** Stores a typed clearance or gantry height. False when it is unreadable or already stored. */
export function noteSequential(id: SequentialId, raw: string): boolean {
  const { key, max } = SEQUENTIAL[id];
  const value = sequentialMm(raw, max);
  if (value === undefined || value === state[key]) return false;
  noteEdit();
  state[key] = value;
  return true;
}

/** Stores an object's infill, walls or speed override. False when it is unreadable or already stored. */
export function noteObjectOverride(id: "objInfill" | "objWalls" | "objSpeed", raw: string): boolean {
  const text = raw.trim();
  let value: number | undefined;
  if (text !== "") {
    const n = Number(text);
    if (!Number.isFinite(n)) return false;
    if (id === "objInfill") {
      if (n < 0 || n > 100) return false;
      value = Math.round(n) / 100;
    } else if (id === "objWalls") {
      const walls = Math.round(n);
      if (walls < 1 || walls > 12) return false;
      value = walls;
    } else if (n <= 0 || n > 1000) {
      return false;
    } else {
      value = n;
    }
  }
  const key = id === "objInfill" ? "infill" : id === "objWalls" ? "walls" : "speed";
  if (!state.plate.selectedId || selectedObject(state.plate)?.settings[key] === value) return false;
  noteEdit();
  state.plate = setSelectedOverride(state.plate, key, value);
  return true;
}

function printOrderFields(rules: Rules): string {
  if (rules.hidden.has("printOrder")) return "";
  const clearance = state.sequentialClearance > 0 ? String(state.sequentialClearance) : "";
  const gantry = state.sequentialGantry > 0 ? String(state.sequentialGantry) : "";
  return `
    <label class="row setting" data-label="print order" data-keywords="sequential one at a time" data-tip="One at a time: one object finishes, including its supports, before the next starts, and the nozzle climbs above the printed ones before it moves on. Clearance is how far your toolhead reaches around the nozzle, 35 mm when empty. Gantry height is from the nozzle tip to the gantry, 20 mm when empty; only the last object may be taller. Too close or too tall is an error and no G-code."><span class="row-label">Print order</span><select id="printOrder"><option value="all-at-once"${state.printOrder === "all-at-once" ? " selected" : ""}>All at once</option><option value="sequential"${state.printOrder === "sequential" ? " selected" : ""}>One at a time</option></select></label>
    ${state.printOrder === "sequential" ? `<label class="row setting sub" data-label="sequential clearance" data-keywords="one at a time gap nozzle toolhead"><span class="row-label">Toolhead clearance mm</span><input id="seqclear" type="number" min="0" max="100" step="0.1" placeholder="35" value="${clearance}" aria-label="Sequential clearance" /></label><label class="row setting sub" data-label="sequential gantry height" data-keywords="one at a time gantry height"><span class="row-label">Gantry height mm</span><input id="seqgantry" type="number" min="0" max="500" step="0.1" placeholder="20" value="${gantry}" aria-label="Sequential gantry height" /></label>` : ""}`;
}

function objectOverrideFields(obj: NonNullable<ReturnType<typeof selectedObject>>): string {
  const infill = obj.settings.infill;
  const walls = obj.settings.walls;
  const speed = obj.settings.speed;
  const shown = (value: number | undefined) => (value === undefined ? "" : String(value));
  return `
    <div class="grid3" data-tip="Empty keeps the strategy. A height range or a modifier still wins on a field it sets.">
      <label class="setting" data-label="object infill" data-keywords="per object density percent">Infill %
        <input id="objInfill" type="number" min="0" max="100" step="5" placeholder="auto" value="${infill === undefined ? "" : String(Math.round(infill * 100))}" aria-label="Object infill percent" />
      </label>
      <label class="setting" data-label="object walls" data-keywords="per object perimeters">Walls
        <input id="objWalls" type="number" min="1" max="12" step="1" placeholder="auto" value="${shown(walls)}" aria-label="Object walls" />
      </label>
      <label class="setting" data-label="object speed" data-keywords="per object speed cap" data-tip="Speed cap in mm/s">Speed
        <input id="objSpeed" type="number" min="1" max="1000" step="5" placeholder="auto" value="${shown(speed)}" aria-label="Object speed cap" />
      </label>
    </div>`;
}

function machineHtml() {
  const library = loadMachineLibrary();
  const rules = currentRules(library);
  const heat = activeHeat(library);
  return machineSectionHtml(library, { advance: state[ADVANCE[rules.firmware].key], nozzleTemp: heat.nozzleAskC, bedTemp: heat.bedAskC, flow: state.flow }, rules, prusaSummary());
}

/** The Temperature header shows what is sent, the same numbers as the fields. */
function groupSummaryText(group: GroupSpec, ctx: SchemaContext): string {
  if (group.id === "temperature") {
    const shown = fieldHeat(activeHeat());
    return `${shown.nozzleC}° / ${shown.bedC}°`;
  }
  return group.summary(state, ctx);
}

/** Nozzle and bed boxes show the sent temperature. Every other field shows what it stores. */
function controlValue(spec: ControlSpec): number | boolean | string {
  if (spec.id === "nozzlec" || spec.id === "bedc") {
    const shown = fieldHeat(activeHeat());
    return spec.id === "bedc" ? shown.bedC : shown.nozzleC;
  }
  return spec.get!(state);
}

export function paramLine(card: ResolvedCard) {
  const row = (name: string, feed: number, eff: number) => `<tr><td>${name}</td><td>${feed.toFixed(0)}</td><td>${eff.toFixed(0)}</td></tr>`;
  const gyroid = card.pattern === "gyroid" && state.gyroid3d !== "off"
    ? row("3D gyroid", card.gyroidSpeed, card.effectiveGyroid)
    : "";
  return `<div class="param-head"><b>${card.name}</b> · ${card.walls} walls · ${card.pattern} · ${(card.density * 100).toFixed(0)}%</div>
    <table class="params"><thead><tr><th></th><th>mm/s</th><th>effective</th></tr></thead><tbody>${row("outer", card.outer, card.effectiveOuter)}${row("inner", card.inner, card.effectiveInner)}${row("sparse", card.sparse, card.effectiveSparse)}${gyroid}${row("top", card.top, card.effectiveTop)}</tbody></table>`;
}

export function paramTable(card: ResolvedCard) {
  if (state.blendKind === "byRegion") {
    return `<div class="param-head">Split ${state.axis.toUpperCase()} = ${state.atMm.toFixed(1)} mm</div><div class="param-side">Low side</div>${paramLine(resolved(1, state.layerHeight, undefined, undefined, state.profile.speeds))}<div class="param-side">High side</div>${paramLine(resolved(0, state.layerHeight, undefined, undefined, state.profile.speeds))}`;
  }
  return paramLine(card);
}

/** Label and value rows. The values are the panel's own numbers; `value` is HTML. */
function kvHtml(rows: [string, string][]): string {
  return `<dl class="kv">${rows.map(([key, value]) => `<dt>${key}</dt> <dd>${value}</dd>`).join(" ")}</dl>`;
}

/** Counts as a two-column grid of `label  value` cells. */
function statGridHtml(cells: [string, string][]): string {
  return `<div class="stats">${cells.map(([key, value]) => `<div><span>${key}</span> <b>${value}</b></div>`).join(" ")}</div>`;
}

export function layerReadout() {
  const layer = state.result?.layers[state.layer];
  if (!layer) return "";
  const below = (state.result?.layers ?? []).slice(0, state.layer).reduce((s, l) => s + (l.seconds ?? 0), 0);
  return `${kvHtml([
    ["Layer", `${layer.index + 1} / ${state.result?.layers.length}`],
    ["Z", `${layer.z.toFixed(2)} mm`],
    ["Height", `${layer.height.toFixed(3)} mm`],
    ["Layer time", formatDuration(layer.seconds ?? 0)],
    // Its own short row, so the readout fits a narrow results panel.
    ...(layer.slow !== undefined && layer.slow < 1 ? [["Cooling", `slowed ×${layer.slow.toFixed(2)}`] as [string, string]] : []),
    ["Cumulative", formatDuration(below + (layer.seconds ?? 0))],
  ])}${layer.note ? `<p class="layer-note" data-level="advanced">${escapeHtml(layer.note)}</p>` : ""}`;
}

export function triangleLine(src: number) {
  return `${src} triangles`;
}

export function triangleMeta(result: SliceResponse | null) {
  if (!result) return "";
  const tol = result.mesh.outlineToleranceMm ?? 0;
  // An older reply has no counts, which is unknown, not zero.
  const count = (n: number | undefined) => (typeof n === "number" ? formatCount(n) : "—");
  const repaired = count(result.mesh.repairedLayers);
  const dropped = count(result.mesh.droppedChains);
  return kvHtml([
    ["Triangles", formatCount(result.mesh.triangles)],
    ...(tol > 0 ? [["Outline", `${tol.toFixed(3)} mm`] as [string, string]] : []),
    ["Repaired layers", repaired],
    ["Dropped chains", dropped],
  ]);
}

export function stageHtml(result: SliceResponse | null) {
  const stages = result?.stages;
  if (!result || !stages) return "";
  const named = stages.contourMs + stages.supportMs + stages.toolpathMs + stages.orderMs + stages.combMs + stages.emitMs + (stages.roofMs ?? 0) + (stages.indexMs ?? 0);
  const other = Math.max(0, result.coreMs - named);
  const rows: [string, string, boolean][] = [
    ["index", formatMs(stages.indexMs ?? 0), false],
    ["contours", formatMs(stages.contourMs), false],
    ["roofs", formatMs(stages.roofMs ?? 0), false],
    ["supports", formatMs(stages.supportMs), false],
    ["toolpaths", formatMs(stages.toolpathMs), false],
    ["order", formatMs(stages.orderMs), false],
    ["combing", formatMs(stages.combMs), false],
    ["emit", formatMs(stages.emitMs), false],
  ];
  if ((stages.cutCpuMs ?? 0) + (stages.simplifyCpuMs ?? 0) >= 1) {
    rows.splice(2, 0, ["cut cpu", formatMs(stages.cutCpuMs ?? 0), false], ["simplify cpu", formatMs(stages.simplifyCpuMs ?? 0), false]);
  }
  if ((stages.wallCpuMs ?? 0) + (stages.infillCpuMs ?? 0) >= 1) {
    const at = rows.findIndex((row) => row[0] === "order");
    rows.splice(at, 0, ["walls cpu", formatMs(stages.wallCpuMs ?? 0), false], ["infill cpu", formatMs(stages.infillCpuMs ?? 0), false]);
  }
  if (other >= 1) rows.push(["other", formatMs(other), false]);
  rows.push(["core", formatMs(result.coreMs), true]);
  const title: Record<string, string> = {
    contours: "Cut every layer and simplify its outline",
    order: "Serial travel order: island tour, seams, and scarf",
    combing: "Travel routing inside each island and z-hop, in parallel",
    other: "Untimed remainder of core: layer bands and roofs",
    core: "Plan and G-code emit"
  };
  const body = rows
    .map(([name, value, total]) => {
      const tip = title[name] ? ` title="${title[name]}"` : "";
      const cls = [total ? "total" : "", name === "travel" ? "sub" : ""].filter(Boolean).join(" ");
      return `<tr${cls ? ` class="${cls}"` : ""}><td${tip}>${name}</td><td>${value}</td></tr>`;
    })
    .join("");
  return `<div class="stages"><h4 class="sub">Slice stages</h4><table class="stages">${body}</table></div>`;
}

/** Dismissed repair pill. A later slice with different counts shows a new one. */
let dismissedMeshWarning: string | null = null;

function meshWarningHtml() {
  const counts = meshRepairOf(state.result);
  if (!counts) return "";
  const key = meshWarningKey(counts);
  if (key === dismissedMeshWarning) return "";
  return `<p class="mesh-warn" id="meshWarn" role="status"><span>${escapeHtml(meshWarningText(counts))}</span><button class="mesh-warn-dismiss" id="dismissMeshWarn" type="button" aria-label="Dismiss mesh warning">Dismiss</button></p>`;
}

/** Hide the current repair pill until the counts change. */
export function dismissMeshWarning() {
  const counts = meshRepairOf(state.result);
  dismissedMeshWarning = counts ? meshWarningKey(counts) : dismissedMeshWarning;
}

export function estimateHtml() {
  const est = state.result?.estimate;
  if (!est) return "";
  // The legend's rows, so a feature is timed, weighed and shown or hidden in one place.
  const rows = featureTableMarkup(previewFeatureRows(), (mm) => filamentGrams(mm, state.profile));
  const grams = filamentGrams(est.filamentMm, state.profile);
  const tile = durationTile(est.seconds);
  const capped = velocityCapWarning(est.velocityCap);
  return `
    ${capped ? `<p class="mesh-warn" id="velocityCapWarn" role="status"><span>${escapeHtml(capped)}</span></p>` : ""}
    <div class="big" data-tip="Filament ${formatMoney(state.profile.filamentCostPerKg)} / kg from the filament.">
      <div><b>${tile.value}</b><small>${tile.unit}</small></div>
      <div><b id="estGrams">${formatMass(grams)}</b><small><span id="estCost">${formatMoney(filamentCost(grams, state.profile))}</span> · ${formatMetres(est.filamentMm)}</small></div>
    </div>
    <h4 class="sub">Time by feature</h4>
    <div class="est">${rows}</div>
    <div class="chips">${chips()}</div>
    ${statGridHtml([["Arcs", formatCount(est.arcMoves)], ["Retracts", formatCount(est.retracts ?? 0)], ["Travel", formatLength(est.travelMm ?? 0)], ["Scarfed loops", formatCount(est.scarfedLoops ?? 0)]])}
  `;
}

const drawnKinds = new WeakMap<object, Set<string>>();

/** The features the slice drew and timed, with what the preview shows. The drawn kinds are read once per reply. */
export function previewFeatureRows() {
  const result = state.result;
  let kinds = result ? drawnKinds.get(result) : undefined;
  if (result && !kinds) {
    kinds = new Set<string>();
    for (const layer of result.layers) for (const kind of layer.paths.kinds) kinds.add(kind);
    drawnKinds.set(result, kinds);
  }
  return featureRows({ kinds: kinds ?? [], estimate: result?.estimate, hidden: state.hidden, showTravel: state.showTravel });
}

export function paretoHtml() {
  if (state.pareto.length === 0) {
    return `<button class="btn" id="paretoBtn" type="button" data-tip="Plots print time against grams. Bubble size is the toughness score.">Compare speed, mixes, toughness</button>`;
  }
  const pts = state.pareto;
  const minT = Math.min(...pts.map((p) => p.seconds));
  const maxT = Math.max(...pts.map((p) => p.seconds));
  const minG = Math.min(...pts.map((p) => p.filamentG));
  const maxG = Math.max(...pts.map((p) => p.filamentG));
  const maxS = Math.max(...pts.map((p) => p.score), 0.01);
  const xOf = (s: number) => 28 + ((s - minT) / Math.max(1, maxT - minT)) * 200;
  const yOf = (g: number) => 150 - ((g - minG) / Math.max(0.01, maxG - minG)) * 120;
  const dots = pts.map((p, i) => {
    const r = 6 + (p.score / maxS) * 10;
    return `<circle class="pareto-dot" data-pareto="${i}" cx="${xOf(p.seconds).toFixed(1)}" cy="${yOf(p.filamentG).toFixed(1)}" r="${r.toFixed(1)}" tabindex="0" role="button" aria-label="${p.label}, ${formatDuration(p.seconds)}, ${formatMass(p.filamentG)}"><title>${p.label}: ${formatDuration(p.seconds)}, ${formatMass(p.filamentG)}, toughness ${p.score.toFixed(2)}</title></circle>`;
  }).join("");
  const tough = pts[pts.length - 1];
  const speed = pts[0];
  const saveSeconds = tough.seconds - speed.seconds;
  const saveG = tough.filamentG - speed.filamentG;
  return `
    <svg class="pareto" viewBox="0 0 250 180" role="img" aria-label="Time versus filament">
      <text x="28" y="14">grams</text>
      <text x="150" y="174">time</text>
      ${dots}
    </svg>
    <div class="meta">Speed saves <b>${formatDuration(saveSeconds)}</b> and <b>${formatMass(saveG)}</b> versus toughness.</div>
    <button class="btn" id="paretoBtn" type="button">Recompare</button>
  `;
}

export function chips() {
  const est = state.result?.estimate;
  const compare = state.result?.compare ?? [];
  if (!est || compare.length === 0) return "";
  return compare.map((row) => {
    const dt = pct(est.seconds, row.seconds);
    const dg = pct(est.filamentG, row.filamentG);
    const bad = dt > 0 && dg > 0;
    return `<span class="chip ${bad ? "bad" : ""}">vs ${row.label} <span>${signed(dt)} time</span> · <span>${signed(dg)} g</span></span>`;
  }).join("");
}

export function pct(value: number, base: number) {
  if (base <= 1e-6) return 0;
  return ((value - base) / base) * 100;
}

export function signed(n: number) {
  const v = Math.round(n);
  return v > 0 ? `+${v}%` : `${v}%`;
}

function profileHeaderHtml() {
  const library = loadProfileLibrary();
  const selected = displayId(library, currentPreset(), loadSettingsLevel());
  const options = profileOptionsHtml(library.profiles, selected);
  return `
    <div class="profile-row">
      <select id="profilePick" aria-label="Settings profile">
        <option value="">Current</option>
        ${options}
      </select>
      <button class="btn" id="profileSave" type="button" aria-label="Save settings profile" data-tip="Save these slicing settings as a settings profile. This is not the printer; the printer has its own Save printer lower down.">Save</button>
      <details class="profile-more menu" id="profileMore">
        <summary class="btn" aria-label="Settings profile actions" data-tip="Rename, duplicate, delete, export or import a settings profile (not a printer)">Profile…</summary>
        <div class="profile-actions">
          <input id="profileName" type="text" aria-label="Settings profile name" placeholder="Profile name" />
          <button class="btn" id="profileRename" type="button">Rename</button>
          <button class="btn" id="profileDuplicate" type="button">Duplicate</button>
          <button class="btn" id="profileDelete" type="button">Delete</button>
          <button class="btn" id="settingsProfileExport" type="button">Export</button>
          <label class="btn file">Import<input id="profileFile" type="file" accept=".limeprofile.json,application/json" /></label>
        </div>
      </details>
    </div>`;
}

export function currentPreset(): PresetSettings {
  const out = { ...DEFAULT_PRESET };
  for (const key of presetKeys()) {
    (out as unknown as Record<string, unknown>)[key] = (state as unknown as Record<string, unknown>)[key];
  }
  return out;
}

export function applyPreset(next: PresetSettings) {
  noteEdit();
  for (const key of presetKeys()) {
    (state as unknown as Record<string, unknown>)[key] = next[key];
  }
  state.splitCustom = true;
  if (state.blendKind === "byRegion") fx.realignSplit("open");
  touch();
}

/** Menus open in the panels, by id. A re-render (a slice landing, an auto slice) must not close what the user opened. */
function openMenuIds(): string[] {
  return [...document.querySelectorAll<HTMLDetailsElement>("#leftBody details[open][id], #right details[open][id]")].map((menu) => menu.id);
}

function reopenMenus(ids: string[]) {
  for (const id of ids) {
    const menu = document.getElementById(id);
    if (menu instanceof HTMLDetailsElement) menu.open = true;
  }
}

function restoreFindCaret(focused: boolean, selStart: number | null, selEnd: number | null) {
  if (!focused) return;
  const next = document.querySelector<HTMLInputElement>("#find");
  if (!next) return;
  next.focus({ preventScroll: true });
  const max = next.value.length;
  const start = Math.min(selStart ?? max, max);
  const end = Math.min(selEnd ?? max, max);
  next.setSelectionRange(start, end);
}

/** The panel that actually scrolls: `#left` on the desktop, the phone sheet body in compact. */
export function settingsScroller(): HTMLElement | null {
  const head = document.querySelector(".panel-head");
  let node = head?.parentElement ?? null;
  while (node) {
    const oy = getComputedStyle(node).overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") return node;
    node = node.parentElement;
  }
  return document.querySelector("#left");
}

export function syncFindStuck() {
  const head = document.querySelector(".panel-head");
  const scroller = settingsScroller();
  if (!head || !scroller) return;
  const style = getComputedStyle(scroller);
  const fromTop = head.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const stickyLine = (parseFloat(style.paddingTop) || 0) + 2;
  const stuck = scroller.scrollTop > 2 && fromTop <= stickyLine;
  head.classList.toggle("is-stuck", stuck);
}

export function scrollSettingsToQuery() {
  const scroller = settingsScroller();
  if (!scroller) return;
  const q = state.query.trim();
  const match = q ? document.querySelector<HTMLElement>("#left .setting:not(.hidden)") : null;
  if (!match) {
    scroller.scrollTop = 0;
  } else {
    const head = document.querySelector(".panel-head");
    const gap = (head?.getBoundingClientRect().height ?? 0) + 4;
    const delta = match.getBoundingClientRect().top - scroller.getBoundingClientRect().top - gap;
    scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
  }
  syncFindStuck();
}

export function focusSettingsSearch() {
  const find = document.querySelector<HTMLInputElement>("#find");
  if (!find) return;
  find.focus({ preventScroll: true });
  find.select();
}

export function clearSettingsSearch() {
  const find = document.querySelector<HTMLInputElement>("#find");
  state.query = "";
  if (find) find.value = "";
  applyFilter();
  scrollSettingsToQuery();
}

/** A matching parent row keeps the indented rows under it, even when their own labels miss. */
function revealChildRows(group: HTMLElement) {
  let open = false;
  for (const row of group.querySelectorAll<HTMLElement>(":scope .setting")) {
    if (!row.classList.contains("sub")) open = !row.classList.contains("hidden");
    else if (open) {
      row.classList.remove("hidden");
      row.classList.add("is-match");
    }
  }
}

function rowTier(el: HTMLElement): Tier {
  const tier = el.dataset.level;
  return tier === "advanced" || tier === "expert" ? tier : "simple";
}

/**
 * Search rows across every tier, and in a tier hide the groups and slots with nothing left to
 * show. A search opens the groups it matches in; clearing it puts the remembered collapse back.
 */
export function applyFilter() {
  const q = state.query.trim();
  const level = loadSettingsLevel();
  const left = document.querySelector("#left");
  left?.classList.toggle("is-searching", !!q);
  const shows = (el: HTMLElement) => !el.classList.contains("hidden") && (!!q || shownAtLevel(rowTier(el), level));
  document.querySelectorAll<HTMLElement>("#left .setting").forEach((el) => {
    const control = el.querySelector("input, select, textarea");
    const id = control instanceof HTMLElement ? control.id : "";
    const keywords = `${el.dataset.keywords ?? ""} ${keywordsOf(id)}`;
    const match = settingMatches(q, el.dataset.label ?? "", keywords);
    el.classList.toggle("hidden", !match);
    el.classList.toggle("is-match", !!q && match);
  });
  const titleMatched = new Set<HTMLElement>();
  if (q) {
    document.querySelectorAll<HTMLElement>("#left .group").forEach((group) => {
      const title = group.querySelector(".group-title")?.textContent ?? "";
      if (settingMatches(q, title)) {
        titleMatched.add(group);
        group.querySelectorAll<HTMLElement>(":scope .setting").forEach((el) => {
          el.classList.remove("hidden");
          el.classList.add("is-match");
        });
      }
      revealChildRows(group);
    });
  }
  document.querySelectorAll<HTMLElement>("#left .slot").forEach((slot) => {
    const settings = [...slot.querySelectorAll<HTMLElement>(".setting")];
    const group = slot.closest<HTMLElement>(".group");
    const keep = !!group && titleMatched.has(group);
    slot.classList.toggle("hidden", !!q && !keep && !settings.some((el) => !el.classList.contains("hidden")));
  });
  document.querySelectorAll<HTMLDetailsElement>("#left .group").forEach((group) => {
    const rows = [...group.querySelectorAll<HTMLElement>(".setting, .slot")];
    const any = q ? rows.some((el) => el.classList.contains("setting") && shows(el)) : shownAtLevel(rowTier(group), level) && rows.some(shows);
    group.classList.toggle("hidden", !any);
    if (q && any) group.open = true;
    else if (!q) group.open = !closedGroups.has(group.dataset.group ?? "");
  });
  // A folded part of a card opens for a search that matches inside it, and goes back to the remembered state after.
  document.querySelectorAll<HTMLDetailsElement>("#left .subgroup").forEach((sub) => {
    if (q && sub.querySelector(".setting.is-match")) sub.open = true;
    else if (!q) sub.open = subgroupOpen(sub.dataset.sub ?? "");
  });
}

export function onBlend(ev: Event) {
  noteEdit();
  markProjectDirty();
  const t = ev.target as HTMLInputElement;
  if (t.id === "weight") {
    state.toughness = Number(t.value) / 100;
    const out = document.querySelector("#weightLabel .row-out");
    if (out) out.textContent = `${(state.toughness * 100).toFixed(0)}%`;
    const node = document.querySelector("#resolved");
    if (node) node.innerHTML = paramTable(resolved(state.toughness, state.layerHeight, undefined, undefined, state.profile.speeds));
    markStale();
    return;
  }
  if (t.id === "bottom") state.bottomMm = Number(t.value) || 0;
  if (t.id === "trans") state.transitionMm = Number(t.value) || 0;
  if (t.id === "axis") {
    state.axis = t.value as "x" | "y";
    state.splitCustom = false;
    fx.realignSplit("axis");
    fx.syncSplitField(true);
  }
  if (t.id === "at") {
    const next = Number(t.value);
    state.atMm = Number.isFinite(next) ? next : 0;
    state.splitCustom = true;
  }
  markStale();
  fx.paintSlider();
  fx.draw();
  const node = document.querySelector("#resolved");
  if (node) node.innerHTML = paramTable(resolved(currentWeight(), state.layerHeight, undefined, undefined, state.profile.speeds));
}

/** Picks the strategy a row stands for. */
export function pickStrategy(id: CardId) {
  noteEdit();
  if (id === "speed") { state.blendKind = "single"; state.strategy = "speed"; }
  else if (id === "toughness") { state.blendKind = "single"; state.strategy = "toughness"; }
  else if (id === "efficiency") { state.blendKind = "weight"; state.toughness = 0.5; }
  else if (id === "layer") state.blendKind = "byLayer";
  else {
    state.blendKind = "byRegion";
    fx.realignSplit("open");
  }
  touch();
}

/** The number a field holds, or the factory value when the text is not one. */
function readNumber(spec: ControlSpec, raw: string): number {
  const n = Number(raw);
  const min = spec.kind.type === "number" || spec.kind.type === "range" ? spec.kind.min : 0;
  if (Number.isFinite(n) && raw.trim() !== "" && !(n === 0 && min > 0)) return n;
  const fallback = spec.preset ? DEFAULT_PRESET[spec.preset] : spec.get?.(state);
  return typeof fallback === "number" ? fallback : 0;
}

/** The range an Auto box takes, or null for a box that is not one. */
function autoRange(spec: ControlSpec): { min: number; max: number } | null {
  if (!spec.placeholder || spec.kind.type !== "number") return null;
  return { min: spec.kind.min, max: resolveMax(spec.kind, schemaContext()) ?? Infinity };
}

/** Typed text an Auto box refuses: a number outside its range. Empty is Auto, not a refusal. */
function outOfRange(spec: ControlSpec, raw: string): boolean {
  const range = autoRange(spec);
  if (!range || raw.trim() === "") return false;
  const n = Number(raw);
  return !Number.isFinite(n) || n < range.min || n > range.max;
}

/**
 * The note under an Auto box that refused a typed number, by control id. It stays while the setting holds the value
 * it went back to, so a re-render keeps it and a loaded profile that changes the setting drops it.
 */
const refusedNotes = new Map<string, { text: string; kept: number | boolean | string }>();

function refusedNoteHtml(spec: ControlSpec): Html | "" {
  const note = refusedNotes.get(spec.id);
  if (!note || !spec.get || spec.get(state) !== note.kept) return "";
  return html`<span class="row-note" id="${spec.id}Note" role="status">${note.text}</span>`;
}

function showRefusedNote(t: HTMLInputElement, spec: ControlSpec) {
  const row = t.closest(".row");
  if (!row) return;
  row.querySelector(".row-note")?.remove();
  const note = refusedNoteHtml(spec);
  if (note) {
    insertHtml(row, "beforeend", note);
    t.setAttribute("aria-invalid", "true");
    t.setAttribute("aria-describedby", `${spec.id}Note`);
  } else {
    t.removeAttribute("aria-invalid");
    t.removeAttribute("aria-describedby");
  }
}

/**
 * An Auto-capable box shows the value the setting kept, so a typed 0 that the engine cannot print shows as the 1 it prints.
 * A number outside the box's range was never kept: the box goes back to what is, and a note under it says why.
 */
export function settleAutoField(t: HTMLInputElement) {
  const spec = controlById(t.id);
  if (!spec?.placeholder || !spec.get) return;
  const kept = spec.get(state);
  const range = autoRange(spec);
  if (range && outOfRange(spec, t.value)) {
    refusedNotes.set(spec.id, { text: `Takes ${range.min}–${range.max}. ${t.value} was not used.`, kept });
    t.value = String(kept);
    showRefusedNote(t, spec);
    return;
  }
  if (typeof kept === "number" && Number(t.value) !== kept) t.value = String(kept);
}

/** What follows a stored value besides a stale mark: printer profile writes, the retract store, and estimate repaints. */
function afterSet(spec: ControlSpec, value: number | boolean | string): "stale" | "done" {
  switch (spec.id) {
    case "supportMode":
      setSupportMode(value as SupportMode);
      return "stale";
    case "retractset":
      if (value) noteRetract(state.retractLength, Math.abs(state.retractSpeed - 30) < 1e-6 ? null : state.retractSpeed);
      else noteRetract(null, null);
      return "stale";
    case "retractlen":
      noteRetract(state.retractLength, state.retractSpeed);
      return "stale";
    case "retractspd":
      noteRetract(state.retractLength, state.retractSpeed);
      return "stale";
    case "fanpct": {
      const support = document.querySelector<HTMLInputElement>("#supfanpct");
      if (support) support.placeholder = controlById("supfanpct")!.placeholder!(state);
      noteFan("fanPercent");
      return "stale";
    }
    case "ovfanpct":
      noteFan("overhangFanPercent");
      return "stale";
    case "supfanpct":
      noteFan("supportFanPercent");
      return "stale";
    case "fanoff":
      noteFan("fanOffLayers");
      return "stale";
    case "nozzlec":
    case "bedc":
      noteTemps();
      return "stale";
    case "bedx":
    case "bedy":
    case "bedz":
      saveProfileFromState();
      fx.prepare.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
      fx.model?.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
      fx.view3d.setBed(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
      fx.applyPlace(false);
      return "done";
    case "density":
    case "cost":
      saveProfileFromState();
      paintEstimate();
      return "done";
    case "vol":
    case "accel":
      saveProfileFromState();
      return "stale";
    default:
      return spec.group === "calibrate" ? "done" : "stale";
  }
}

function saveProfileFromState() {
  state.profile.pressureAdvance = state.pressureAdvance;
  state.profile.linearAdvance = state.linearAdvance;
  saveProfile(state.profile);
}

export function onSettings(ev: Event) {
  const t = ev.target as HTMLInputElement;
  if (!t?.id || TYPED_FIELDS.includes(t.id)) return;
  // A control the printer locks keeps the user's choice for a printer that allows it.
  if (t.getAttribute("aria-disabled") === "true") return;
  if (t.id === "find") {
    state.query = t.value;
    applyFilter();
    scrollSettingsToQuery();
    return;
  }
  if (t.id === "levelPick") {
    const level = t.value;
    if (level === "simple" || level === "advanced" || level === "expert") setSettingsLevel(level);
    markProjectDirty();
    applyFilter();
    return;
  }
  if (t.id === "profileName" || t.id === "profilePick" || t.id === "machineName") return;
  if (t.id === "machineStart" || t.id === "machineEnd") {
    const start = document.querySelector<HTMLTextAreaElement>("#machineStart")?.value ?? "";
    const end = document.querySelector<HTMLTextAreaElement>("#machineEnd")?.value ?? "";
    noteGcode(start, end);
    return;
  }
  // The limits are numbers typed over several keystrokes, so they commit on `change`; the checkbox commits at once.
  if (t.id === "machineMaxBed" || t.id === "machineMaxNozzle") return;
  if (t.id === "machineOwnsHoming") {
    noteHeatLimits();
    return;
  }
  if (t.id === "machineHost" || t.id === "machineKey" || t.id === "machineStartPrint" || t.id === "machineHostType") {
    rememberPrusaForm();
    return;
  }
  if (t.id === "machineAdvance") {
    const value = Number(t.value) || 0;
    const key = ADVANCE[currentRules().firmware].key;
    noteAdvance(key === "pressureAdvance" ? value : state.pressureAdvance, key === "linearAdvance" ? value : state.linearAdvance);
    markProjectDirty();
    markStale();
    return;
  }
  if (t.id === "machineFirmware") {
    noteFirmware(t.value);
    markProjectDirty();
    return;
  }
  if (t.id === "machineArcs" && t instanceof HTMLInputElement) {
    noteFirmwareArcs(t.checked);
    markProjectDirty();
    return;
  }
  if (t.id === "machineFlow") {
    noteFlow(Number(t.value));
    markProjectDirty();
    markStale();
    return;
  }
  if (t.closest("[data-override-card]")) return;
  if (t.id === "partScale") {
    clearSuggestedPartPercent();
    noteEdit();
    markProjectDirty();
    state.partScale = (Number(t.value) || 100) / 100;
    fx.applyPlace(false);
    return;
  }
  if (t.id === "stepTol") {
    noteEdit();
    markProjectDirty();
    const value = Number(t.value);
    state.stepTolerance = Number.isFinite(value) ? value : STEP_TOLERANCE_DEFAULT;
    window.clearTimeout(session.stepTimer);
    session.stepTimer = window.setTimeout(() => { void fx.refreshStepPreview(); }, 250);
    return;
  }
  if (t.id === "printOrder") {
    noteEdit();
    markProjectDirty();
    state.printOrder = t.value === "sequential" ? "sequential" : "all-at-once";
    renderChrome();
    markStale();
    return;
  }
  const spec = controlById(t.id) ?? controlById(t.closest<HTMLElement>("[data-segmented]")?.dataset.segmented ?? "");
  if (!spec?.set) return;
  if (spec.group === "strategy") {
    onBlend(ev);
    return;
  }
  // A gear preference is the app's, not the print's: no undo step, no unsaved project, no stale slice.
  if (spec.group === "gear") {
    spec.set(state, spec.kind.type === "check" ? t.checked : t.value);
    paintSliceAtOnce();
    fx.scheduleAuto();
    return;
  }
  // A number outside an Auto box's range is not kept. Leaving the box puts back the kept value with a note.
  if (outOfRange(spec, t.value)) return;
  if (refusedNotes.delete(spec.id)) showRefusedNote(t, spec);
  noteEdit();
  markProjectDirty();
  const value = spec.kind.type === "check" ? t.checked : spec.kind.type === "select" || spec.kind.type === "segmented" ? t.value : spec.placeholder && t.value.trim() === "" ? "" : readNumber(spec, t.value);
  spec.set(state, value);
  if (t.id === "ironspace") state.ironingSpacing = Math.min(state.ironingSpacing, ironingSpacingMax(fx.lineWidth()));
  const next = afterSet(spec, value);
  if (next === "done") return;
  if (isStructural(spec.id)) renderChrome();
  markStale();
}

export function touch() {
  markProjectDirty();
  state.notice = "";
  renderChrome();
  fx.draw();
  fx.scheduleAuto();
}

/** The plate sticks out of the bed. Empty when it fits, or when nothing is loaded. */
function overBedReason(): string {
  if (!state.mesh) return "";
  const { rows, limit } = plateRows();
  const notes = [...new Set(rows.filter(({ obj }) => prints(obj)).flatMap(({ part }) => limit(part.bounds)))];
  if (notes.length === 0) return "";
  return `The part is larger than the bed (${notes.join("; ")}).`;
}

/** Every part set to Don't print turns both buttons off with that reason. The stripe stays only for the bed error. "Nothing loaded" stays a quiet disabled button. */
function paintFitError(...buttons: (HTMLButtonElement | null)[]) {
  const nothing = nothingPrints(state.plate.objects);
  const reason = nothing ? "" : overBedReason();
  for (const button of buttons) {
    if (!button) continue;
    const error = reason !== "";
    button.classList.toggle("is-error", error);
    if (nothing) {
      button.disabled = true;
      button.dataset.tip = NOTHING_PRINTS;
      button.title = NOTHING_PRINTS;
    }
    if (!error) continue;
    button.dataset.tip = reason;
    button.title = reason;
  }
}

/** Export is on whenever a mesh is loaded. Without a current slice it slices first, then saves. */
function paintExport(button: HTMLButtonElement | null, isStale: boolean) {
  if (!button) return;
  const current = !!state.result && !isStale;
  button.disabled = !state.mesh || state.busy;
  button.removeAttribute("title");
  button.dataset.slice = current ? "current" : "first";
  button.dataset.tip = current ? "Export G-code" : "Slice, then save G-code";
  button.classList.toggle("primary", current && !state.busy);
}

export function markStale() {
  const sliceBtn = document.querySelector<HTMLButtonElement>("#slice");
  const forceBtn = document.querySelector<HTMLButtonElement>("#force");
  const exp = document.querySelector<HTMLButtonElement>("#export");
  const isStale = stale();
  if (sliceBtn) {
    fx.paintSliceButton(sliceBtn);
    sliceBtn.disabled = state.busy || !state.mesh;
  }
  if (forceBtn) fx.paintForceButton(forceBtn);
  paintExport(exp, isStale);
  paintFitError(sliceBtn ?? null, exp);
  syncSendButtons();
  document.querySelector("#stage")?.classList.toggle("stale", isStale && !earlyOnScreen());
  paintStaleChip(isStale);
  paintBanner();
  paintGroupSummaries();
  paintSettingMarks(currentPreset());
  fx.scheduleAuto();
  fx.draw();
}

/** Header summaries follow a value change without a rebuild. */
function paintGroupSummaries() {
  const ctx = schemaContext();
  for (const group of GROUPS) {
    const node = document.querySelector(`#left .group[data-group="${group.id}"] .group-sum`);
    if (node) node.textContent = groupSummaryText(group, ctx);
  }
}

/** Text safe in markup; the one escaper, in src/ui/html.ts. */
export { escapeHtml };

export async function probe() {
  if (fx.isTauri()) {
    paintEngineLink();
    return;
  }
  const base = apiBase();
  try {
    const res = await fetch(`${base}/api/health`, { headers: authHeaders(apiToken()) });
    if (res.status === 401) markEngineDown(`Slicer engine at ${base} refused the token.`);
    else if (!res.ok) markEngineDown(engineDownMessage(base));
    else markEngineUp();
  } catch {
    markEngineDown(engineDownMessage(base));
  }
  paintBanner();
}

Object.assign(fx, { apiBase, apiToken, card, stale, settingsHash, blend, currentWeight, renderChrome, markEngineDown, markEngineUp, paintEngineLink, markBusy, busyText, bannerLine, toastTransient, takeTransient, paintBanner, paramLine, paramTable, layerReadout, triangleLine, triangleMeta, stageHtml, estimateHtml, isStepName, needsEngine, paretoHtml, chips, pct, signed, currentPreset, applyPreset, applyFilter, onBlend, onSettings, pickStrategy, touch, markStale, escapeHtml, probe, fieldRow, revealPrinterDetails, setCalibrate });
