import { type ColorMode } from "../colors";
import { matMul, rotX, rotY, rotZ } from "../mesh-place";
import { layFlatMatrix } from "../bed-rest";
import { setSettleOn } from "../bed-rest-pref";
import { openMaterialMenu } from "./part-material-menu.ts";
import { alignSelectedTo, arrangePlate, clearPlateSelection, duplicatePlateObject, editAssemblyInPose, framePlateObject, layOutAssembly, linkPlateObject, notePivotTriple, removePlateObject, selectChain, selectPlateObject, setObjectPivot, showAllPlateObjects, toggleDontPrint, togglePlateHidden, unlinkPlateObject } from "./plate-actions";
import { fx } from "./fx";
import { alignHowHtml, alignPick } from "./align-ui";
import { setHtml } from "../ui/html";
import { isAlignRelation } from "../place-snap";
import { closeObjectHoles, separateShells } from "./shell-actions";
import { applyTheme, type ThemeChoice } from "../theme";
import { axisNormal, clampOffset, flipSection } from "../section-plane";
import { wheelNotch } from "../gizmo-math";
import { prefs } from "../prefs";
import { session, state, type CardId } from "./state";
import { commitSplit, draw, layerGcode, paintPlayback, paintSectionChrome, prepare, scrub, sectionLimit, setHelp, setStage, stepGizmo, stopPlay, syncGcodeHighlight, toggleLayerAction, togglePlay, view3d } from "./viewer";
import { applyPareto, cancelSlice, runFlowCal, runPaCal, runPareto, runRetractCal, runSlice, runTempCal, watchAutoSlice } from "./slice-run";
import { planFileDrop } from "../file-drop";
import { addDroppedFiles, adoptBytes, exportGcode, fail, loadNamed, pickAddedMesh, place, plateHasMesh, saveText, setOrientAngle, setPlaceCenter, withPrinterGcode } from "./files";
import { mountProjectFiles, saveCurrentProject } from "./project-files";
import { newProject } from "./new-project";
import { pickModelFile } from "../platform";
import { dismissMeshWarning, noteGroupToggle, noteSubgroupToggle, noteObjectOverride, noteSequential, onSettings, pickStrategy, refreshObjectList, revealPrinterDetails, setCalibrate, settleAutoField, syncFindStuck, touch } from "./settings";
import { noteEdit } from "./history";
import { bindPlaceScrub } from "./place-scrub";
import { bindFieldScrub } from "../ui/field-scrub";
import {
  applyNamedProfile,
  askProfileName,
  migrateLegacyPresets,
  deleteSettingsProfile,
  duplicateSettingsProfile,
  exportSettingsProfile,
  importSettingsProfileFile,
  openProfileMore,
  overwriteSettingsProfile,
  renameSettingsProfile,
  saveSettingsProfile,
  selectedProfileId,
  typedProfileName,
} from "./profile-actions";
import {
  addHeightRange,
  addModifier,
  commitOverrideInput,
  editOverrideInput,
  removeOverrideCard,
  selectModifier,
  setModifierTool,
} from "./override-actions";
import { setModifierOpen } from "../ui/overrides-panel";
import { toggleDock } from "../ui/splitters";
import { pushToast } from "../ui/toasts";
import { isPluginFileName } from "../plugins/file-name";
import { loadModel, withModel } from "./workspaces";
import { mountPrepareCheck, openPrepareCheck } from "../ui/model-check-panel.ts";
import { currentRules } from "./rules";
import { turnOnSupports } from "./support-actions";
import {
  bootMachines,
  noteAdvance,
  noteBeltForm,
  noteFlow,
  noteHeatLimits,
  noteNozzleTemp,
  snapTempField,
  noteRetract,
  chooseMachine,
  deleteMachine,
  duplicateMachine,
  newMachinePrinter,
  machineExportFile,
  importMachineFile,
  saveMachine,
  typedMachineName,
} from "./machine-actions";
import { importMoonrakerConfig, refreshPrusaJob, rememberPrusaForm, testPrusaLink, uploadToPrusaLink } from "./prusa-actions";

export function wireApp() {
  watchAutoSlice();
  mountPrepareCheck();
  bootMachines();
  bindPlaceScrub(document.querySelector("#left")!);
  bindFieldScrub(document.body);
  migrateLegacyPresets();
  // A locked switch stays focusable for its reason, but a click or Space must not flip it.
  document.querySelector("#left")!.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).matches?.('input[aria-disabled="true"]')) ev.preventDefault();
  });
  document.querySelector("#left")!.addEventListener("input", (ev) => {
    const target = ev.target as HTMLInputElement;
    if (isBeltField(target)) {
      noteBeltForm(target.id);
      return;
    }
    if (target.closest?.("[data-override-card]")) {
      editOverrideInput(target);
      return;
    }
    onSettings(ev);
  });
  const alignRow = (el: EventTarget | null) => el instanceof Element && el.closest("#placeAlign") !== null;
  document.querySelector("#left")!.addEventListener("focusin", (ev) => {
    if (alignRow(ev.target) && alignPick.to !== "bed") fx.prepare.markAlignTarget(alignPick.to);
  });
  document.querySelector("#left")!.addEventListener("focusout", (ev) => {
    if (alignRow(ev.target) && !alignRow((ev as FocusEvent).relatedTarget)) fx.prepare.markAlignTarget(null);
  });
  document.querySelector("#left")!.addEventListener("change", (ev) => {
    const target = ev.target as HTMLElement;
    if (isBeltField(target)) {
      noteBeltForm(target.id);
      return;
    }
    if (target instanceof HTMLInputElement && target.type === "number") settleAutoField(target);
    if (target.id === "machineMaxBed" || target.id === "machineMaxNozzle") {
      noteHeatLimits();
      return;
    }
    if (target.id === "nozzlec" || target.id === "bedc") {
      snapTempField(target.id, true);
      return;
    }
    if (target.id === "alignTo" || target.id === "alignHow") {
      const value = (target as HTMLSelectElement).value;
      if (target.id === "alignTo") {
        alignPick.to = value;
        (target as HTMLSelectElement).title = (target as HTMLSelectElement).selectedOptions[0]?.title || "Bed";
        const how = document.querySelector<HTMLSelectElement>("#alignHow");
        if (how) setHtml(how, alignHowHtml());
        if (how && isAlignRelation(how.value)) alignPick.how = how.value;
        fx.prepare.markAlignTarget(value === "bed" ? null : value);
      } else if (isAlignRelation(value)) {
        alignPick.how = value;
      }
      return;
    }
    if (target.id === "placeX" || target.id === "placeY") {
      const mm = Number((target as HTMLInputElement).value);
      if (!Number.isFinite(mm)) return;
      noteEdit();
      setPlaceCenter(target.id === "placeX" ? "x" : "y", mm);
      refreshObjectList();
      return;
    }
    if (target.id === "settleOn") {
      setSettleOn((target as HTMLInputElement).checked);
      return;
    }
    if (target.id === "pivotX" || target.id === "pivotY" || target.id === "pivotZ") {
      const read = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)?.value ?? "";
      notePivotTriple([read("pivotX"), read("pivotY"), read("pivotZ")]);
      return;
    }
    if (target.id === "placeRx" || target.id === "placeRy" || target.id === "placeRz") {
      const deg = Number((target as HTMLInputElement).value);
      if (!Number.isFinite(deg)) return;
      noteEdit();
      setOrientAngle(target.id === "placeRx" ? "x" : target.id === "placeRy" ? "y" : "z", deg);
      refreshObjectList();
      return;
    }
    if (target.id === "objInfill" || target.id === "objWalls" || target.id === "objSpeed") {
      if (noteObjectOverride(target.id, (target as HTMLInputElement).value)) touch();
      return;
    }
    if (target.id === "seqclear" || target.id === "seqgantry") {
      if (noteSequential(target.id, (target as HTMLInputElement).value)) touch();
      return;
    }
    if (target.id === "at") {
      const value = Number((target as HTMLInputElement).value);
      if (Number.isFinite(value)) commitSplit(value);
      return;
    }
    if (target.id === "profilePick") {
      const id = (target as HTMLSelectElement).value;
      if (id) applyNamedProfile(id);
      return;
    }
    if (target.id === "machineHost" || target.id === "machineKey" || target.id === "machineStartPrint" || target.id === "machineHostType") {
      rememberPrusaForm();
      return;
    }
    if (target.id === "profileFile") {
      const input = target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = "";
      if (file) void importSettingsProfileFile(file);
      return;
    }
    if (target.id === "machineFile") {
      const input = target as HTMLInputElement;
      const file = input.files?.[0];
      input.value = "";
      if (file) void importMachineFile(file);
    }
    if (target instanceof HTMLInputElement && target.closest("[data-override-card]")) commitOverrideInput(target);
  });
  // A search opens groups on its own; only a toggle outside one is the user's choice to keep.
  document.querySelector("#left")!.addEventListener("toggle", (ev) => {
    const details = ev.target as HTMLDetailsElement;
    if (details.dataset.mod) setModifierOpen(details.dataset.mod, details.open);
    if (details.dataset.sub && !state.query.trim()) noteSubgroupToggle(details.dataset.sub, details.open);
    const id = details.dataset.group;
    if (!id || state.query.trim()) return;
    noteGroupToggle(id, details.open);
  }, true);
  document.querySelector("#left")!.addEventListener("click", (ev) => {
    const raw = ev.target as HTMLElement;
    // An icon button is hit on its svg; the button is what the ids below name.
    const t = raw.closest<HTMLElement>("button") ?? raw;
    const orientRow = t.closest<HTMLButtonElement>("[data-orient-row]");
    if (orientRow) {
      if (orientRow.getAttribute("aria-disabled") === "true") return;
      const rotX = Number(orientRow.dataset.rotX);
      const rotY = Number(orientRow.dataset.rotY);
      const rotZ = Number(orientRow.dataset.rotZ);
      if (!Number.isFinite(rotX) || !Number.isFinite(rotY) || !Number.isFinite(rotZ)) return;
      void import("./orient-ui.ts").then(({ applyOrientTurn }) => applyOrientTurn({ rotX, rotY, rotZ }));
      return;
    }
    const railTool = t.closest<HTMLElement>("[data-rail-tool]")?.dataset.railTool;
    if (railTool) {
      document.querySelector<HTMLButtonElement>(`#toolRail [data-tool="${railTool}"]`)?.click();
      return;
    }
    const cardEl = t.closest<HTMLElement>("[data-card]");
    if (cardEl) {
      pickStrategy(cardEl.dataset.card as CardId);
      return;
    }
    if (t.id === "profileSave") {
      const typed = typedProfileName();
      if (typed) saveSettingsProfile(typed);
      else if (selectedProfileId()) overwriteSettingsProfile(selectedProfileId());
      else {
        openProfileMore();
        pushToast("Name the profile first.", "info");
      }
      return;
    }
    if (t.id === "profileRename") {
      const id = selectedProfileId();
      if (!id) {
        pushToast("Choose a profile first.", "info");
        return;
      }
      const current = document.querySelector<HTMLSelectElement>("#profilePick")?.selectedOptions[0]?.textContent ?? "";
      void askProfileName(current === "Current" ? "" : current, id).then((name) => {
        if (name) renameSettingsProfile(id, name);
      });
      return;
    }
    if (t.id === "profileDuplicate") {
      const id = selectedProfileId();
      if (!id) pushToast("Choose a profile first.", "info");
      else duplicateSettingsProfile(id);
      return;
    }
    if (t.id === "profileDelete") {
      const id = selectedProfileId();
      if (!id) pushToast("Choose a profile first.", "info");
      else deleteSettingsProfile(id);
      return;
    }
    if (t.id === "settingsProfileExport") {
      exportSettingsProfile(selectedProfileId());
      return;
    }
    if (t.id === "plateAdd") {
      pickAddedMesh();
      return;
    }
    if (t.id === "plateDuplicate") {
      duplicatePlateObject();
      return;
    }
    if (t.id === "alignGo") {
      alignSelectedTo(alignPick.to, alignPick.how);
      fx.prepare.markAlignTarget(null);
      return;
    }
    if (t.id === "plateArrange" || t.closest("[data-plate-arrange]")) {
      arrangePlate();
      return;
    }
    // --- A7 model check ---
    const plateStress = t.closest<HTMLElement>("[data-plate-stress]")?.dataset.plateStress;
    if (plateStress) {
      selectPlateObject(plateStress);
      setStage("model");
      withModel((model) => model.revealStress());
      return;
    }
    // --- Print transitions: the object list's stale-pose note.
    const reaim = t.closest<HTMLElement>("[data-transition-reaim]")?.dataset.transitionReaim;
    if (reaim) {
      fx.requestReaim?.(reaim);
      return;
    }
    const keep = t.closest<HTMLElement>("[data-transition-keep]")?.dataset.transitionKeep;
    if (keep) {
      fx.keepStale?.(keep);
      return;
    }
    const plateCheck = t.closest<HTMLElement>("[data-plate-check]")?.dataset.plateCheck;
    if (plateCheck) {
      openPrepareCheck(plateCheck);
      return;
    }
    const materialFor = t.closest<HTMLElement>("[data-part-material]")?.dataset.partMaterial;
    if (materialFor) {
      openMaterialMenu(materialFor);
      return;
    }
    const dontPrint = t.closest<HTMLElement>("[data-dont-print]")?.dataset.dontPrint;
    if (dontPrint) {
      toggleDontPrint(dontPrint);
      return;
    }
    const plateEye = t.closest<HTMLElement>("[data-prep-eye]")?.dataset.prepEye;
    if (plateEye) {
      togglePlateHidden(plateEye, (ev as MouseEvent).altKey || (ev as MouseEvent).ctrlKey || (ev as MouseEvent).metaKey);
      return;
    }
    if (t.closest("[data-prep-showall]")) {
      showAllPlateObjects();
      return;
    }
    const plateFrame = t.closest<HTMLElement>("[data-plate-frame]")?.dataset.plateFrame;
    if (plateFrame) {
      framePlateObject(plateFrame);
      return;
    }
    const chainRemove = t.closest<HTMLElement>("[data-chain-remove]")?.dataset.chainRemove;
    if (chainRemove) {
      session.chainRoot = chainRemove;
      removePlateObject(chainRemove);
      return;
    }
    const chainSelect = t.closest<HTMLElement>("[data-chain-select]")?.dataset.chainSelect;
    if (chainSelect) {
      selectChain(chainSelect);
      return;
    }
    const chainLink = t.closest<HTMLElement>("[data-chain-link]")?.dataset.chainLink;
    if (chainLink) {
      const reason = linkPlateObject(chainLink);
      if (reason) pushToast(reason, "error");
      return;
    }
    const chainUnlink = t.closest<HTMLElement>("[data-chain-unlink]")?.dataset.chainUnlink;
    if (chainUnlink) {
      unlinkPlateObject(chainUnlink);
      return;
    }
    if (t.id === "pivotReset" && state.plate.selectedId) {
      setObjectPivot(state.plate.selectedId, null);
      return;
    }
    if (t.id === "objectList") {
      clearPlateSelection();
      return;
    }
    const plateSelect = t.closest<HTMLElement>("[data-plate-select]")?.dataset.plateSelect;
    if (plateSelect) {
      selectPlateObject(plateSelect);
      return;
    }
    const assemblyLayout = t.closest<HTMLElement>("[data-assembly-layout]")?.dataset.assemblyLayout;
    if (assemblyLayout) {
      layOutAssembly(assemblyLayout);
      return;
    }
    const editInPose = t.closest<HTMLElement>("[data-edit-in-pose]")?.dataset.editInPose;
    if (editInPose) {
      editAssemblyInPose(editInPose);
      return;
    }
    const plateRemove = t.closest<HTMLElement>("[data-plate-remove]")?.dataset.plateRemove;
    if (plateRemove) {
      removePlateObject(plateRemove);
      return;
    }
    if (t.id === "center") { noteEdit(); state.centered = true; state.offset = { x: 0, y: 0, z: 0 }; place(); }
    if (t.id === "separateShells") { separateShells(); return; }
    if (t.id === "closeHoles") { void closeObjectHoles(); return; }
    if (t.id === "layflat" && state.sourcePos) { noteEdit(); state.orient = layFlatMatrix(state.sourcePos, state.orient, state.partScale); place(); }
    // A 90° turn is drawn on the rings showing, as a wedge that fades.
    if (t.id === "rotX") { noteEdit(); state.orient = matMul(rotX(90), state.orient); place(); fx.prepare.flashTurn("x", 90); }
    if (t.id === "rotY") { noteEdit(); state.orient = matMul(rotY(90), state.orient); place(); fx.prepare.flashTurn("y", 90); }
    if (t.id === "rotZ") { noteEdit(); state.orient = matMul(rotZ(90), state.orient); place(); fx.prepare.flashTurn("z", 90); }
    if (t.id === "heightAdd") {
      addHeightRange();
      return;
    }
    if (t.id === "volumeBox" || t.id === "volumeCylinder" || t.id === "volumeSphere") {
      addModifier(t.id === "volumeBox" ? "box" : t.id === "volumeCylinder" ? "cylinder" : "sphere");
      return;
    }
    if (t.id === "modToolMove" || t.id === "modToolScale") {
      setModifierTool(t.id === "modToolScale" ? "scale" : "move");
      return;
    }
    if (t.dataset.overrideRemove) {
      const card = t.closest<HTMLElement>("[data-override-card]");
      if (card) removeOverrideCard(card);
      return;
    }
    // Selecting a volume opens it. A click on the selected one is left to the summary, which closes it.
    const selectId = t.closest<HTMLElement>("[data-override-select]")?.dataset.overrideSelect;
    if (selectId && selectId !== state.selectedVolumeId) {
      selectModifier(selectId);
      return;
    }
    if (t.id === "machineSave") {
      saveMachine(typedMachineName());
      return;
    }
    if (t.id === "machineDuplicate") {
      duplicateMachine();
      return;
    }
    if (t.id === "machineDelete") {
      deleteMachine();
      return;
    }
    if (t.id === "machineExport") {
      const file = machineExportFile();
      if (file) void saveText(file.text, file.name, "json");
      return;
    }
    if (t.id === "prusaTest") {
      testPrusaLink();
      return;
    }
    if (t.id === "prusaJob") {
      refreshPrusaJob();
      return;
    }
    if (t.id === "moonrakerImport") {
      void importMoonrakerConfig();
      return;
    }
  });
  document.querySelector("#left")!.addEventListener("dblclick", (ev) => {
    const id = (ev.target as HTMLElement).closest<HTMLElement>("#objectList [data-plate-select]")?.dataset.plateSelect;
    if (id) void import("./rename-object.ts").then(({ startRenameObject }) => startRenameObject(id));
  });
  document.querySelector("#right")!.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).closest("#dismissMeshWarn")) {
      dismissMeshWarning();
      document.querySelector("#meshWarn")?.remove();
      return;
    }
    const dot = (ev.target as HTMLElement).closest<SVGElement>("[data-pareto]");
    if (dot) {
      applyPareto(Number(dot.dataset.pareto));
      return;
    }
    if ((ev.target as HTMLElement).id === "paretoBtn") {
      void runPareto();
      return;
    }
  });
  document.querySelector("#banner")!.addEventListener("click", (ev) => {
    const action = (ev.target as HTMLElement).closest<HTMLElement>("[data-banner-action]")?.dataset.bannerAction;
    if (action === "supports") turnOnSupports();
    else if (action === "paint") {
      const tool = document.querySelector<HTMLButtonElement>('#toolRail [data-tool="paint"]');
      if (tool?.getAttribute("aria-pressed") !== "true") tool?.click();
    }
  });

  const fileMenu = document.querySelector<HTMLDetailsElement>("#fileMenu")!;
  const closeFileMenu = () => {
    fileMenu.open = false;
    (document.querySelector("#samples") as HTMLDetailsElement).open = false;
  };
  fileMenu.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button) return;
    closeFileMenu();
    const action = button.dataset.fileAction;
    if (action === "new") void newProject();
    else if (action === "open") pickModelFile();
    else if (action === "add") pickAddedMesh();
    else if (action === "save") void saveCurrentProject();
    else if (button.dataset.sample) void loadNamed(button.dataset.sample).catch(fail);
    else if (button.id === "exportModel") {
      if (button.getAttribute("aria-disabled") === "true") return;
      void import("./export-dialog.ts").then(({ openExportCommand }) => openExportCommand("export-model"));
    } else if (button.id === "raytraceModel") {
      void import("./raytrace-dialog.ts").then(({ openRaytraceDialog }) => openRaytraceDialog());
    }
  });
  document.querySelector("#raytraceBtn")?.addEventListener("click", () => {
    void import("./raytrace-dialog.ts").then(({ openRaytraceDialog }) => openRaytraceDialog());
  });
  document.querySelector("#liveRaytraceBtn")?.addEventListener("click", () => {
    void import("./raytrace-live.ts").then(({ toggleLiveRaytrace }) => toggleLiveRaytrace());
  });
  // The chip and the Printers menu are one menu: opening either opens both, and a click in either keeps both open.
  let printerMenuSync = false;
  const syncPrinterMenu = (open: boolean) => {
    if (printerMenuSync) return;
    printerMenuSync = true;
    const menu = document.querySelector<HTMLDetailsElement>("#printersMenu");
    const chip = document.querySelector<HTMLDetailsElement>("#printerChip");
    if (menu && menu.open !== open) menu.open = open;
    if (chip && chip.open !== open) chip.open = open;
    printerMenuSync = false;
  };
  document.querySelector("#printersMenu")?.addEventListener("toggle", (ev) => {
    syncPrinterMenu((ev.currentTarget as HTMLDetailsElement).open);
  });
  document.querySelector("#printerChip")?.addEventListener("toggle", (ev) => {
    syncPrinterMenu((ev.currentTarget as HTMLDetailsElement).open);
  });
  document.querySelector("#printersMenu")?.addEventListener("click", (ev) => {
    const button = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button || (button.id !== "machineOpen" && button.id !== "machineSettings")) return;
    syncPrinterMenu(false);
    revealPrinterDetails();
  });
  mountProjectFiles();
  // Both pickers take several files: Open replaces the plate with one and adds the rest, Add adds them all.
  const picked = (files: File[], mode: "open" | "add") => {
    if (files.length > 0) import("./pick-files").then((pick) => pick.openPickedFiles(files, mode)).catch(fail);
  };
  document.querySelector("#file")!.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    picked(files, "open");
  });
  document.querySelector("#plateAddFile")!.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    picked(files, "add");
  });
  // The printer chip's pickers also serve the compact Device page, so the listener sits on the document.
  document.addEventListener("change", (ev) => {
    const target = ev.target as HTMLElement;
    if (target.id !== "machinePrinter" && target.id !== "machineFilament" && target.id !== "machineNozzle") return;
    const printerId = document.querySelector<HTMLSelectElement>("#machinePrinter")?.value ?? "";
    const filamentId = document.querySelector<HTMLSelectElement>("#machineFilament")?.value ?? "";
    const nozzleMm = Number(document.querySelector<HTMLSelectElement>("#machineNozzle")?.value);
    chooseMachine(printerId, filamentId, nozzleMm);
  });
  const createPrinter = () => {
    const input = document.querySelector<HTMLInputElement>("#newPrinterName");
    if (!newMachinePrinter(input?.value ?? "")) {
      input?.focus();
      return;
    }
    const chip = document.querySelector<HTMLDetailsElement>("#printerChip");
    if (chip) chip.open = false;
    revealPrinterDetails();
  };
  document.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest("#newPrinter")) {
      const row = document.querySelector<HTMLElement>("#newPrinterRow");
      if (!row) return;
      row.hidden = !row.hidden;
      document.querySelector("#newPrinter")?.setAttribute("aria-expanded", String(!row.hidden));
      if (!row.hidden) document.querySelector<HTMLInputElement>("#newPrinterName")?.focus();
      return;
    }
    if (target.closest("#newPrinterCreate")) {
      createPrinter();
      return;
    }
    if (!target.closest("#editPrinter")) return;
    const chip = document.querySelector<HTMLDetailsElement>("#printerChip");
    if (chip) chip.open = false;
    revealPrinterDetails();
  });
  document.querySelector("#timing")!.addEventListener("click", () => toggleDock("right"));
  // A menu stays open until a click lands outside it, as its own summary toggles it.
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.target as HTMLElement).id === "newPrinterName") {
      ev.preventDefault();
      createPrinter();
    }
  });
  document.addEventListener("pointerdown", (ev) => {
    const target = ev.target as Element | null;
    const inPrinters = !!target?.closest("#printersMenu, #printerChip");
    document.querySelectorAll<HTMLDetailsElement>("details.menu[open]").forEach((menu) => {
      if (inPrinters && (menu.id === "printersMenu" || menu.id === "printerChip")) return;
      if (!target || !menu.contains(target)) menu.open = false;
    });
  });
  document.addEventListener("lime-open-calibrate", () => setCalibrate(true));
  document.querySelector("#calibrateClose")!.addEventListener("click", () => setCalibrate(false));
  document.querySelector("#calibrate")!.addEventListener("mousedown", (ev) => {
    if (ev.target === ev.currentTarget) setCalibrate(false);
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && document.documentElement.dataset.overlay === "calibrate") {
      ev.preventDefault();
      ev.stopPropagation();
      setCalibrate(false);
    }
  }, true);
  document.querySelector("#calibrate")!.addEventListener("input", onSettings);
  document.querySelector("#calibrate")!.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!t) return;
    if (t.id === "pacal") void runPaCal();
    if (t.id === "flowcal") void runFlowCal();
    if (t.id === "tempcal") void runTempCal();
    if (t.id === "retractcal") void runRetractCal();
    if (t.id === "paapply") {
      const chosen = Number((document.querySelector("#pachosen") as HTMLInputElement).value);
      const marlin = currentRules().firmware === "marlin";
      noteAdvance(marlin ? state.pressureAdvance : chosen, marlin ? chosen : state.linearAdvance);
      touch();
    }
    if (t.id === "paexport" && state.paGcode) void saveText(withPrinterGcode(state.paGcode), "pa-calibration.gcode", "gcode");
    if (t.id === "flowapply") {
      noteEdit();
      noteFlow(Number((document.querySelector("#flowchosen") as HTMLInputElement).value));
      touch();
    }
    if (t.id === "flowexport" && state.flowGcode) void saveText(withPrinterGcode(state.flowGcode), "flow-calibration.gcode", "gcode");
    if (t.id === "tempapply") {
      noteEdit();
      noteNozzleTemp(Number((document.querySelector("#tempchosen") as HTMLInputElement).value));
      touch();
    }
    if (t.id === "tempexport" && state.tempGcode) void saveText(withPrinterGcode(state.tempGcode), "temperature-calibration.gcode", "gcode");
    if (t.id === "retractapply") {
      noteEdit();
      const length = Number((document.querySelector("#retractchosen") as HTMLInputElement).value);
      const speed = state.retractOn && Math.abs(state.retractSpeed - 30) > 1e-6 ? state.retractSpeed : null;
      noteRetract(length, speed);
      touch();
    }
    if (t.id === "retractexport" && state.retractGcode) void saveText(withPrinterGcode(state.retractGcode), "retraction-calibration.gcode", "gcode");
  });
  document.querySelector(".top")!.addEventListener("input", onSettings);
  document.querySelector("#theme")!.addEventListener("change", (ev) => {
    applyTheme((ev.target as HTMLSelectElement).value as ThemeChoice);
    view3d.setTheme();
    prepare.setTheme();
    fx.model?.setTheme();
    if (state.stage === "pose") void import("./pose").then(({ setPoseTheme }) => setPoseTheme());
    draw();
  });
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((button) => {
    button.addEventListener("click", () => {
      const tab = button.dataset.tab;
      setStage(tab === "prepare" || tab === "gcode" || tab === "model" || tab === "pose" ? tab : "preview");
    });
  });
  // Pose's code is fetched when its tab first opens. Its tool rail and view buttons are on screen before that, so their
  // presses are heard here and handed over once the code has arrived: a press (or its key) in that gap is not lost.
  // Heard on the document, since the rail is built (mountChrome) after this runs. Once the code is here a press acts
  // at once, in the click itself, as it did when Pose listened for it.
  let pose: typeof import("./pose") | undefined;
  const withPose = (run: (loaded: typeof import("./pose")) => void) => {
    if (pose) run(pose);
    else void import("./pose").then((loaded) => { pose = loaded; run(loaded); });
  };
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    const tool = target?.closest<HTMLElement>("#toolRail [data-pose-tool]")?.dataset.poseTool;
    const preset = target?.closest<HTMLElement>("#poseViewPresets [data-pose-view]")?.dataset.poseView;
    if (tool) withPose(({ pickPoseTool }) => pickPoseTool(tool));
    if (preset) withPose(({ pickPoseView }) => pickPoseView(preset));
  });
  document.querySelector("#play")!.addEventListener("click", () => togglePlay());
  document.querySelector("#move")!.addEventListener("input", (ev) => {
    const next = Number((ev.target as HTMLInputElement).value);
    if (next === state.move) return;
    stopPlay();
    layerGcode(true);
    state.move = next;
    paintPlayback();
    syncGcodeHighlight();
    draw();
  });
  document.querySelector("#spark")!.addEventListener("click", (ev) => {
    const layers = state.result?.layers.length ?? 0;
    if (layers === 0) return;
    const rect = (ev.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const t = ((ev as MouseEvent).clientX - rect.left) / Math.max(1, rect.width);
    const index = Math.max(0, Math.min(layers - 1, Math.floor(t * layers)));
    if (index < state.rangeLow) state.rangeLow = index;
    scrub(index);
  });
  document.querySelector("#colorBy")!.addEventListener("change", (ev) => {
    state.colorMode = (ev.target as HTMLSelectElement).value as ColorMode;
    draw();
  });
  document.querySelector("#bedOpacity")!.addEventListener("input", (ev) => {
    state.bedOpacity = Math.min(1, Math.max(0, Number((ev.target as HTMLInputElement).value) / 100));
    prepare.setBedOpacity(state.bedOpacity);
    view3d.setBedOpacity(state.bedOpacity);
  });
  document.querySelector("#sectionOn")!.addEventListener("change", (ev) => {
    state.sectionOn = (ev.target as HTMLInputElement).checked;
    paintSectionChrome();
    draw();
  });
  document.querySelector("#sectionOffset")!.addEventListener("input", (ev) => {
    state.sectionOffset = clampOffset(Number((ev.target as HTMLInputElement).value), sectionLimit());
    paintSectionChrome();
    draw();
  });
  document.querySelector("#sectionAxis")!.addEventListener("change", (ev) => {
    const value = (ev.target as HTMLSelectElement).value;
    if (value !== "x" && value !== "y" && value !== "z") return;
    state.sectionNormal = axisNormal(value, state.sectionNormal);
    paintSectionChrome();
    draw();
  });
  document.querySelector("#sectionFlip")!.addEventListener("click", () => {
    const next = flipSection({ normal: state.sectionNormal, offset: state.sectionOffset });
    state.sectionNormal = next.normal;
    state.sectionOffset = next.offset;
    paintSectionChrome();
    draw();
  });
  document.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const kind = input.dataset.kind;
    if (!kind || !input.closest("#legend, #right")) return;
    document.querySelectorAll<HTMLInputElement>(`#legend input[data-kind="${CSS.escape(kind)}"], #right input[data-kind="${CSS.escape(kind)}"]`).forEach((box) => {
      box.checked = input.checked;
    });
    if (input.checked) state.hidden.delete(kind);
    else state.hidden.add(kind);
    if (kind === "travel") state.showTravel = input.checked;
    view3d.setShowTravel(state.showTravel && !state.hidden.has("travel"));
    draw();
  });
  const asPrinted = document.querySelector<HTMLInputElement>("#showAsPrinted")!;
  const modelEdges = document.querySelector<HTMLInputElement>("#showContours")!;
  const showAsPrinted = () => {
    view3d.setAsPrinted(asPrinted.checked);
    modelEdges.disabled = asPrinted.checked;
    modelEdges.closest<HTMLElement>("label")!.dataset.tip = asPrinted.checked ? "A print has no drawn edges: turn As printed off to see them." : "Outline the sliced model over its beads.";
  };
  asPrinted.checked = prefs.getBool("lime-slice-as-printed");
  showAsPrinted();
  asPrinted.addEventListener("change", () => {
    prefs.setBool("lime-slice-as-printed", asPrinted.checked);
    showAsPrinted();
  });
  modelEdges.addEventListener("change", (ev) => {
    view3d.setContours((ev.target as HTMLInputElement).checked);
  });
  document.querySelector("#layerNext")!.addEventListener("click", () => scrub(state.layer + 1));
  document.querySelector("#layerAction")!.addEventListener("click", () => toggleLayerAction());
  document.querySelector("#layerPrev")!.addEventListener("click", () => scrub(state.layer - 1));
  let layerWheel = 0;
  document.querySelector<HTMLElement>("#vslider")!.addEventListener("wheel", (ev) => {
    if (!state.result) return;
    ev.preventDefault();
    const turned = wheelNotch(ev.deltaY, ev.deltaMode, layerWheel);
    layerWheel = turned.accum;
    if (turned.notches !== 0) scrub(state.layer + turned.notches);
  }, { passive: false });
  document.addEventListener("click", (ev) => {
    const button = (ev.target as Element | null)?.closest<HTMLButtonElement>("#gizmoNudge button");
    if (!button) return;
    const axis = button.dataset.axis;
    const sign = Number(button.dataset.sign);
    if ((axis !== "x" && axis !== "y" && axis !== "z") || !Number.isFinite(sign) || sign === 0) return;
    stepGizmo(axis, sign);
  });
  document.querySelector("#rangeHigh")!.addEventListener("input", (ev) => {
    const value = Number((ev.target as HTMLInputElement).value);
    if (value < state.rangeLow) state.rangeLow = value;
    scrub(value);
  });
  document.querySelector("#rangeLow")!.addEventListener("input", (ev) => {
    state.rangeLow = Math.min(state.layer, Number((ev.target as HTMLInputElement).value));
    scrub(state.layer);
  });
  document.querySelector("#toggleLeft")!.addEventListener("click", () => {
    // The same as Ctrl+B there, so a dock a Model tool stacked becomes the user's.
    toggleDock("left");
  });
  document.querySelector("#toggleRight")!.addEventListener("click", () => {
    toggleDock("right");
  });
  document.querySelector("#slice")!.addEventListener("click", () => void runSlice(false));
  document.querySelector("#staleReslice")!.addEventListener("click", () => void runSlice(false));
  document.querySelector("#force")!.addEventListener("click", () => void runSlice(true));
  document.querySelector("#cancel")!.addEventListener("click", () => cancelSlice());
  document.querySelector("#export")!.addEventListener("click", () => void exportGcode());
  document.querySelector("#sendPrinter")!.addEventListener("click", () => void uploadToPrusaLink());
  document.querySelector("#helpClose")!.addEventListener("click", () => setHelp(false));

  document.addEventListener("scroll", (ev) => {
    const scrolling = ev.target;
    if (!(scrolling instanceof HTMLElement)) return;
    if (scrolling.id === "left" || scrolling.id === "compactSheetBody") syncFindStuck();
  }, true);

  document.querySelector(".app")!.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    document.querySelector(".app")!.classList.add("dropping");
  });
  document.querySelector(".app")!.addEventListener("dragleave", () => {
    document.querySelector(".app")!.classList.remove("dropping");
  });
  document.querySelector(".app")!.addEventListener("drop", (ev) => {
    const drop = ev as DragEvent;
    drop.preventDefault();
    document.querySelector(".app")!.classList.remove("dropping");
    const files = [...(drop.dataTransfer?.files ?? [])];
    // --- Plugin milestone 8: a plugin file dropped anywhere is an import (its code is shown before it is added).
    const plugins = files.filter((file) => isPluginFileName(file.name));
    if (plugins.length) {
      void loadModel().then((model) => model.importPluginFiles(plugins)).then((text) => {
        if (!text) return;
        const bad = /not imported|could not|not a plugin|is an ingredient|larger than|read by the desktop app/.test(text);
        pushToast(text, bad ? "error" : "info", bad ? undefined : { label: "Open Plugins", run: () => { setStage("model"); withModel((model) => model.openPluginsPanel()); } });
      });
      return;
    }
    // Plain drop replaces. Shift adds through Add when a mesh is already on the plate. docs/plate-distinct-objects.md
    const plan = planFileDrop(drop.shiftKey, plateHasMesh(), files.map((file) => file.name));
    if (!plan) return;
    if (plan.kind === "replace") {
      const file = files[plan.index];
      if (!file) return;
      void file.arrayBuffer().then((bytes) => adoptBytes(file.name, bytes)).catch(fail);
      return;
    }
    const adding: File[] = [];
    for (const index of plan.indexes) {
      const file = files[index];
      if (file) adding.push(file);
    }
    void addDroppedFiles(adding).catch(fail);
  });
}

function isBeltField(target: HTMLElement): boolean {
  return target.id === "machineKind" || target.id.startsWith("belt");
}
