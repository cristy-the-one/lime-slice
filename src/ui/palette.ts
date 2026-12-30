import { fx } from "../app/fx";
import { nextPlateStepName, redoUserEdit, undoUserEdit } from "../app/history";
import { runSketchKey } from "../app/sketch-keys";
import { modelApi, withModel } from "../app/workspaces";
// Model's styles stay in the first stylesheet, in the place they always had (its code loads on first use): the empty
// Model frame hides Settings and Results before Model arrives, and no rule changes rank against another.
import "./model-dock.css";
import {
  askProfileName,
  deleteSettingsProfile,
  duplicateSettingsProfile,
  exportSettingsProfile,
  openProfileFile,
  overwriteSettingsProfile,
  renameSettingsProfile,
  saveSettingsProfile,
  selectedProfileId,
} from "../app/profile-actions";
import { openMaterialMenu } from "../app/part-material-menu.ts";
import { assemblyCommandReason, removePlateObject, runEditInPose, runUngroupAssembly, toggleDontPrint } from "../app/plate-actions";
import { pickAddedMesh } from "../app/files";
import { newProject } from "../app/new-project";
import { saveCurrentProject } from "../app/project-files";
import { clearSettingsSearch, commitTypedFields, focusSettingsSearch, revealPrinterDetails } from "../app/settings";
import { modelExportReason } from "../app/export-availability.ts";
import { actionReason } from "../app/command-reasons.ts";
import { addHeightRange, addModifier } from "../app/override-actions.ts";
import { state } from "../app/state";
import { measureOn, setMeasureOn } from "../measure-pref";
import { scrub, setStage, setView } from "../app/viewer";
import { applyViewPreset } from "./viewport";
import { pickModelFile } from "../platform";
import { nudgeBrushRadius } from "./brush-radius";
import { chordMatches, COMMANDS, filterHelp, groupsForStage, paletteCommands, rankCommands, shortcutOf, sheetGroups, STAGE_UNDO, undoCommandLabel, type CommandSpec, type HelpGroup } from "./commands";
import { loadRecent, pushRecent, withRecents } from "./palette-recent";
import { toggleDock } from "./splitters";
import { pushToast } from "./toasts";
import "./phase2.css";
import { make } from "./dom.ts";

const MAX_ROWS = 12;
const PALETTE_CHORD = shortcutOf(COMMANDS.find((command) => command.id === "palette")!)!;

/** Undo and Redo, with the next step's name when the stage's history has one. */
function namedUndo(command: CommandSpec): CommandSpec {
  if (command.id !== "undo" && command.id !== "redo") return command;
  const way = command.id === "undo" ? "undo" : "redo";
  const name = STAGE_UNDO[state.stage] === "model" ? modelApi()?.modelHistoryName(way) ?? null : nextPlateStepName(way);
  const label = undoCommandLabel(command.label, name);
  return label === command.label ? command : { ...command, label };
}

export function mountStageTabs() {
  const list = document.querySelector<HTMLElement>('[role="tablist"][aria-label="Workspace"]');
  list?.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" && ev.key !== "Home" && ev.key !== "End") return;
    const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const next = ev.key === "ArrowRight" ? tabs[(index + 1) % tabs.length]
      : ev.key === "ArrowLeft" ? tabs[(index - 1 + tabs.length) % tabs.length]
      : ev.key === "Home" ? tabs[0]
      : tabs[tabs.length - 1];
    next?.focus();
    next?.click();
  });
}

export function mountPalette() {
  const root = make("div", { id: "palette", className: "palette", hidden: true, role: "dialog", "aria-modal": "true", "aria-labelledby": "paletteLabel" });
  root.innerHTML = `
    <div class="palette-card">
      <div class="palette-head">
        <label id="paletteLabel" for="paletteInput">Commands</label>
        <button class="btn" type="button" id="paletteClose">Close</button>
      </div>
      <input id="paletteInput" type="search" role="combobox" aria-expanded="true" aria-controls="paletteList" aria-autocomplete="list" placeholder="Search actions" autocomplete="off" />
      <ul id="paletteList" role="listbox" aria-label="Matching commands"></ul>
    </div>
  `;
  document.body.append(root);

  const input = root.querySelector<HTMLInputElement>("#paletteInput")!;
  const list = root.querySelector<HTMLUListElement>("#paletteList")!;
  const closeBtn = root.querySelector<HTMLButtonElement>("#paletteClose")!;
  let active = 0;
  let shown: CommandSpec[] = [];
  let recentShown = 0;
  let restore: HTMLElement | null = null;

  function open() {
    if (!root.hidden) return;
    const help = document.querySelector<HTMLElement>("#help");
    if (help && !help.hidden) document.querySelector<HTMLButtonElement>("#helpClose")?.click();
    restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    root.hidden = false;
    document.documentElement.dataset.overlay = "palette";
    input.value = "";
    render("");
    input.focus();
  }

  function close() {
    if (root.hidden) return;
    root.hidden = true;
    if (document.documentElement.dataset.overlay === "palette") delete document.documentElement.dataset.overlay;
    list.innerHTML = "";
    restore?.focus();
    restore = null;
  }

  function render(query: string) {
    // The palette's own row is not offered while it is open. With nothing typed, the last five commands lead.
    // Undo and Redo name the step they will take, when that step's name is known ("Undo Move", "Undo Fillet").
    const offered = paletteCommands().filter((command) => command.id !== "palette").map(namedUndo);
    if (query.trim()) {
      shown = rankCommands(offered, query).slice(0, MAX_ROWS);
      recentShown = 0;
    } else {
      const { top, rest } = withRecents(offered, loadRecent());
      shown = [...top, ...rest].slice(0, MAX_ROWS);
      recentShown = top.length;
    }
    active = 0;
    if (shown.length === 0) {
      list.innerHTML = `<li class="palette-empty" role="presentation">No matching commands</li>`;
      input.removeAttribute("aria-activedescendant");
      return;
    }
    list.innerHTML = shown.map((command, index) => {
      const key = shortcutOf(command);
      const hint = key ? `<kbd>${escapeHtml(key)}</kbd>` : "";
      const reason = modelExportReason(command.id) ?? assemblyCommandReason(command.id) ?? actionReason(command.id);
      const note = reason ?? `${index < recentShown ? "Recent, " : ""}${command.group}`;
      const blocked = reason ? ` aria-disabled="true" title="${escapeHtml(reason)}"` : "";
      return `<li id="paletteOpt${index}" role="option" aria-selected="${index === 0 ? "true" : "false"}" data-id="${command.id}"${blocked}><span>${escapeHtml(command.label)}<small>${escapeHtml(note)}</small></span>${hint}</li>`;
    }).join("");
    input.setAttribute("aria-activedescendant", "paletteOpt0");
  }

  function move(delta: number) {
    if (!shown.length) return;
    active = (active + delta + shown.length) % shown.length;
    list.querySelectorAll<HTMLElement>("[role=option]").forEach((el, index) => {
      el.setAttribute("aria-selected", index === active ? "true" : "false");
    });
    input.setAttribute("aria-activedescendant", `paletteOpt${active}`);
    list.querySelector(`#paletteOpt${active}`)?.scrollIntoView({ block: "nearest" });
  }

  function runActive() {
    const command = shown[active];
    if (!command || modelExportReason(command.id) || assemblyCommandReason(command.id) || actionReason(command.id)) return;
    close();
    pushRecent(command.id);
    runCommand(command.id);
  }

  input.addEventListener("input", () => render(input.value));
  closeBtn.addEventListener("click", () => close());
  root.addEventListener("mousedown", (ev) => {
    if (ev.target === root) close();
  });
  list.addEventListener("mousemove", (ev) => {
    const option = (ev.target as Element | null)?.closest<HTMLElement>("[role=option]");
    if (!option) return;
    const index = Number(option.id.replace("paletteOpt", ""));
    if (!Number.isFinite(index) || index === active) return;
    active = index;
    list.querySelectorAll<HTMLElement>("[role=option]").forEach((el, i) => {
      el.setAttribute("aria-selected", i === active ? "true" : "false");
    });
    input.setAttribute("aria-activedescendant", option.id);
  });
  list.addEventListener("mousedown", (ev) => {
    const option = (ev.target as Element | null)?.closest<HTMLElement>("[role=option]");
    if (!option) return;
    ev.preventDefault();
    active = Number(option.id.replace("paletteOpt", ""));
    runActive();
  });

  document.addEventListener("lime-open-palette", open);

  // While open the palette owns every key. Opening is the `palette` command's, through `keys.ts`.
  window.addEventListener("keydown", (ev) => {
    if (root.hidden) return;
    const chord = chordMatches(PALETTE_CHORD, ev);
    if (chord || ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      close();
      return;
    }
    // Keep the input's native editing keys, including AltGr on Windows/Linux.
    if (document.activeElement === input && (ev.getModifierState("AltGraph") ||
        ((ev.ctrlKey || ev.metaKey) && /^[acvxyz]$/i.test(ev.key)))) return;
    // A focused Close button must receive its native Enter/Space activation.
    if (document.activeElement === closeBtn && (ev.key === "Enter" || ev.key === " ")) return;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      ev.stopPropagation();
      move(1);
      return;
    }
    if (ev.key === "ArrowUp") {
      ev.preventDefault();
      ev.stopPropagation();
      move(-1);
      return;
    }
    if (ev.key === "Home") {
      ev.preventDefault();
      ev.stopPropagation();
      active = 1;
      move(-1);
      return;
    }
    if (ev.key === "End") {
      ev.preventDefault();
      ev.stopPropagation();
      active = shown.length - 2;
      move(1);
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      ev.stopPropagation();
      runActive();
      return;
    }
    if (ev.key === "Tab") {
      ev.preventDefault();
      ev.stopPropagation();
      const order = ev.shiftKey ? [closeBtn, input] : [input, closeBtn];
      const next = document.activeElement === order[0] ? order[1] : order[0];
      next.focus();
      return;
    }
    if (ev.metaKey || ev.ctrlKey) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
}

/**
 * The shortcut sheet, from the registry and the mouse gestures. A group is a folded section; only this workspace's
 * groups start open. The search box filters rows with the palette's matching and opens every group that has a hit.
 */
export function fillHelpShortcuts(host: HTMLElement) {
  const search = document.querySelector<HTMLInputElement>("#helpSearch");
  const everything: HelpGroup[] = sheetGroups();
  const open = new Set<string>();

  const section = (group: HelpGroup, isOpen: boolean) => {
    const rows = group.entries.map((entry) => {
      const context = entry.context && entry.context !== group.group ? ` <small class="help-ctx">${escapeHtml(entry.context)}</small>` : "";
      return `<li><span class="help-keys">${entry.keys.map((key) => `<kbd>${escapeHtml(key)}</kbd>`).join(" ")}</span><span class="help-what"><span class="help-label">${escapeHtml(entry.label)}</span>${context}</span></li>`;
    });
    return `<details class="help-group" data-group="${escapeHtml(group.group)}"${isOpen ? " open" : ""}><summary><h3>${escapeHtml(group.group)}</h3><span class="help-count">${group.entries.length}</span></summary><ul>${rows.join("")}</ul></details>`;
  };

  const paint = () => {
    const query = search?.value ?? "";
    const searching = query.trim() !== "";
    const groups = filterHelp(everything, query);
    host.innerHTML = groups.length
      ? groups.map((group) => section(group, searching || open.has(group.group))).join("")
      : `<p class="help-empty">No shortcut matches "${escapeHtml(query.trim())}".</p>`;
  };

  host.addEventListener("click", (ev) => {
    const summary = (ev.target as Element | null)?.closest("summary");
    const group = summary?.parentElement;
    if (!(group instanceof HTMLDetailsElement) || !group.dataset.group || (search?.value.trim() ?? "") !== "") return;
    // The browser flips `open` after this handler, so the old value says which way it is going.
    if (group.open) open.delete(group.dataset.group);
    else open.add(group.dataset.group);
  });
  search?.addEventListener("input", paint);
  document.addEventListener("lime-help-opened", () => {
    if (search) search.value = "";
    open.clear();
    const sketchPhase = document.querySelector("#model")?.getAttribute("data-sketch");
    for (const name of groupsForStage(state.stage, state.stage === "model" && (sketchPhase === "editing" || sketchPhase === "choosing"))) open.add(name);
    paint();
    search?.focus();
  });
  // The rows (every workspace's, some 700 elements) are written as the sheet opens, which paints them afresh anyway.
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function click(selector: string) {
  for (const part of selector.split(",")) {
    const el = document.querySelector<HTMLElement>(part.trim());
    if (!el?.isConnected || el.closest("[hidden]") || el.getClientRects().length === 0) continue;
    el.click();
    return;
  }
}

function setTheme(value: string) {
  const select = document.querySelector<HTMLSelectElement>("#theme");
  if (!select) return;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function setLevel(level: string) {
  document.querySelector<HTMLButtonElement>(`[data-level-choice="${level}"]`)?.click();
}

const VIEW_CYCLE = ["flat", "split", "solid"] as const;

function stepBrush(by: number) {
  nudgeBrushRadius(by);
}

/** Slice from a key: a field still holding typed text stores it first, as clicking Slice would. */
function sliceFromKey(selector: string) {
  commitTypedFields();
  click(selector);
}

/**
 * A command that works on Model's parts: the Model and sketch commands, and Undo and Redo while Model is on screen
 * (they press its buttons). Before Model has loaded such a command waits for it, so a key pressed on its empty frame
 * still lands.
 */
function needsModel(id: string): boolean {
  return id.startsWith("model-") || id.startsWith("sketch-") || ((id === "undo" || id === "redo") && state.stage === "model");
}

/** Feature-menu tools the rail button does not already run. NURBS is the sculpt tool. */
const NAMED_MODEL_TOOL: Record<string, string> = {
  "model-boss": "boss",
  "model-texture": "texture",
  "model-array": "array",
  "model-ribs": "ribs",
  "model-text": "text",
  "model-patch": "patch",
  "model-blend": "blend",
  "model-nurbs": "sculpt",
};

/** Height ranges, modifiers and object settings live in the Objects group, which may be folded. */
function showObjectsGroup(): void {
  const group = document.querySelector<HTMLDetailsElement>('[data-group="objects"]');
  if (group) group.open = true;
}

/** Runs the command's own case, else clicks its `target`. */
export function runCommand(id: string) {
  // Check's list is in Prepare and does not need Model loaded.
  if (id === "model-check") {
    const blocked = actionReason(id);
    if (blocked) {
      pushToast(blocked, "error");
      return;
    }
    void import("./model-check-panel.ts").then(({ openPrepareCheck }) => openPrepareCheck());
    return;
  }
  if (needsModel(id) && !modelApi()) {
    withModel(() => runCommand(id));
    return;
  }
  if (id.startsWith("sketch-")) {
    runSketchKey(id);
    return;
  }
  const blocked = actionReason(id);
  if (blocked) {
    pushToast(blocked, "error");
    return;
  }
  const namedTool = NAMED_MODEL_TOOL[id];
  if (namedTool) {
    withModel((model) => model.openNamedModelTool(namedTool));
    return;
  }
  switch (id) {
    case "palette":
      document.dispatchEvent(new CustomEvent("lime-open-palette"));
      return;
    case "help":
      document.dispatchEvent(new CustomEvent("lime-open-help"));
      return;
    case "help-close":
    case "help-close-key":
      click("#helpClose");
      return;
    case "new-project":
      void newProject();
      return;
    case "open":
      pickModelFile();
      return;
    case "add-to-plate":
      pickAddedMesh();
      return;
    case "save-project":
      void saveCurrentProject();
      return;
    case "export-model":
    case "export-part":
    case "export-assembly":
    case "export-plate": {
      const reason = modelExportReason(id);
      if (reason) {
        pushToast(reason, "error");
        return;
      }
      void import("../app/export-dialog.ts").then(({ openExportCommand }) => openExportCommand(id));
      return;
    }
    case "raytrace-render":
      void import("../app/raytrace-dialog.ts").then(({ openRaytraceDialog }) => openRaytraceDialog());
      return;
    // Off Pose this opens Pose first; its button is only there.
    case "raytrace-live":
      void import("../app/raytrace-live.ts").then(({ toggleLiveRaytrace }) => toggleLiveRaytrace());
      return;
    case "samples": {
      const file = document.querySelector<HTMLDetailsElement>("#fileMenu");
      const menu = document.querySelector<HTMLDetailsElement>("#samples");
      if (file) file.open = true;
      if (menu) menu.open = true;
      return;
    }
    case "printer-pick": {
      const menu = document.querySelector<HTMLDetailsElement>("#printerChip");
      if (menu) menu.open = true;
      document.querySelector<HTMLSelectElement>("#machinePrinter")?.focus();
      return;
    }
    case "printer-edit":
    case "machine-settings":
      revealPrinterDetails();
      return;
    case "calibrate":
      document.dispatchEvent(new CustomEvent("lime-open-calibrate"));
      return;
    case "slice": {
      const button = document.querySelector<HTMLButtonElement>("#slice");
      if (!button) return;
      if (button.disabled) return;
      sliceFromKey("#slice");
      return;
    }
    case "force-slice":
      sliceFromKey("#force");
      return;
    case "send-printer": {
      const button = document.querySelector<HTMLButtonElement>("#sendPrinter");
      if (!button) return;
      if (button.disabled || button.hidden) return;
      button.click();
      return;
    }
    case "view-cycle":
      setView(VIEW_CYCLE[(VIEW_CYCLE.indexOf(state.viewMode) + 1) % VIEW_CYCLE.length]!, "user");
      return;
    case "layer-up":
      scrub(state.layer + 1);
      return;
    case "layer-down":
      scrub(state.layer - 1);
      return;
    case "layer-up-10":
      scrub(state.layer + 10);
      return;
    case "layer-down-10":
      scrub(state.layer - 10);
      return;
    case "layer-first":
      scrub(0);
      return;
    case "layer-last":
      scrub((state.result?.layers.length ?? 1) - 1);
      return;
    case "plate-rename":
      void import("../app/rename-object.ts").then(({ startRenameObject }) => startRenameObject());
      return;
    case "plate-dont-print":
      toggleDontPrint(state.plate.selectedId);
      return;
    case "part-material":
      openMaterialMenu();
      return;
    case "material-designer":
      void import("../app/material-designer.ts").then(({ openMaterialDesigner }) => openMaterialDesigner());
      return;
    case "plate-remove":
      if (state.plate.selectedId) removePlateObject(state.plate.selectedId);
      return;
    case "paint-supports":
      document.querySelector<HTMLButtonElement>('#toolRail [data-tool="paint"]')?.click();
      return;
    case "brush-smaller":
      stepBrush(-0.5);
      return;
    case "brush-larger":
      stepBrush(0.5);
      return;
    case "undo":
      // Model steps the open part (the rail button), including a sketch while one is open. Every other stage steps the plate.
      if (STAGE_UNDO[state.stage] === "model") {
        const button = document.querySelector<HTMLButtonElement>("#modelUndo");
        if (button && !button.disabled) button.click();
        return;
      }
      undoUserEdit();
      return;
    case "model-escape":
      withModel((model) => model.escapeModel());
      return;
    case "model-view-top":
      fx.model?.setCameraPreset("top");
      return;
    case "model-view-front":
      fx.model?.setCameraPreset("front");
      return;
    case "model-view-iso":
      fx.model?.setCameraPreset("iso");
      return;
    case "model-join":
      withModel((model) => model.openJoinTool());
      return;
    case "model-reset-view":
      // The button sits in the View menu, which is hidden until it opens. Clicking it does nothing.
      withModel((model) => model.frameModel(false));
      return;
    case "model-frame-all":
      withModel((model) => model.frameModel(true));
      return;
    case "model-history":
      withModel((model) => model.toggleModelHistoryFocus());
      return;
    case "model-edit-step":
      withModel((model) => model.editModelStep());
      return;
    case "model-parameters":
      withModel((model) => model.toggleParameters());
      return;
    case "model-zebra":
      withModel((model) => model.toggleZebra());
      return;
    case "model-curvature":
      withModel((model) => model.toggleCurvature());
      return;
    case "model-isoparms":
      withModel((model) => model.toggleIsoparms());
      return;
    case "model-stress":
      withModel((model) => model.revealStress());
      return;
    case "model-plugins":
      withModel((model) => model.togglePluginsPanel());
      return;
    case "model-split-print":
      withModel((model) => model.openSplitPrint());
      return;
    case "model-open-mesh":
      // From any stage: Model shows the part, then sews it.
      if (state.stage !== "model") setStage("model");
      withModel((model) => void model.openMeshInModel());
      return;
    case "model-transition":
      withModel((model) => model.openTransitionCard());
      return;
    case "model-delete-face":
      withModel((model) => void model.deletePickedFaces());
      return;
    case "model-move-edge":
      withModel((model) => model.openMoveEdge());
      return;
    // The buttons are beside Face or Edge, and out of sight with the other chosen: the command turns its own on too.
    case "model-face-pull":
      withModel((model) => model.chooseFaceDrag("pull"));
      return;
    case "model-face-turn":
      withModel((model) => model.chooseFaceDrag("turn"));
      return;
    case "model-face-move":
      withModel((model) => model.chooseFaceDrag("move"));
      return;
    case "model-edge-move":
      withModel((model) => model.chooseEdgeDrag("move"));
      return;
    case "model-edge-tilt":
      withModel((model) => model.chooseEdgeDrag("tilt"));
      return;
    case "model-edge-fillet":
      withModel((model) => model.chooseEdgeDrag("fillet"));
      return;
    case "model-edge-chamfer":
      withModel((model) => model.chooseEdgeDrag("chamfer"));
      return;
    case "add-height-range":
      addHeightRange();
      showObjectsGroup();
      document.querySelector("[data-range]")?.scrollIntoView({ block: "nearest" });
      return;
    case "add-modifier-box":
      addModifier("box");
      showObjectsGroup();
      document.querySelector("[data-volume]")?.scrollIntoView({ block: "nearest" });
      return;
    case "add-modifier-cylinder":
      addModifier("cylinder");
      showObjectsGroup();
      document.querySelector("[data-volume]")?.scrollIntoView({ block: "nearest" });
      return;
    case "add-modifier-sphere":
      addModifier("sphere");
      showObjectsGroup();
      document.querySelector("[data-volume]")?.scrollIntoView({ block: "nearest" });
      return;
    case "object-settings":
      showObjectsGroup();
      document.querySelector<HTMLElement>("#objInfill")?.focus();
      document.querySelector("#objInfill")?.scrollIntoView({ block: "nearest" });
      return;
    case "model-auto-ribs":
      withModel((model) => model.openAutoRibsCard());
      return;
    case "redo":
      if (STAGE_UNDO[state.stage] === "model") {
        const button = document.querySelector<HTMLButtonElement>("#modelRedo");
        if (button && !button.disabled) button.click();
        return;
      }
      redoUserEdit();
      return;
    case "search":
      focusSettingsSearch();
      return;
    case "pose-find-part":
      fx.findPosePart?.();
      return;
    case "search-clear":
      clearSettingsSearch();
      return;
    case "theme-system":
      setTheme("system");
      return;
    case "theme-dark":
      setTheme("dark");
      return;
    case "theme-light":
      setTheme("light");
      return;
    case "level-simple":
      setLevel("simple");
      return;
    case "level-advanced":
      setLevel("advanced");
      return;
    case "level-expert":
      setLevel("expert");
      return;
    case "profile-save": {
      const typed = document.querySelector<HTMLInputElement>("#profileName")?.value.trim() ?? "";
      if (typed) saveSettingsProfile(typed);
      else if (selectedProfileId()) overwriteSettingsProfile(selectedProfileId());
      else {
        void askProfileName("").then((name) => {
          if (name) saveSettingsProfile(name);
        });
      }
      return;
    }
    case "profile-rename": {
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
    case "profile-duplicate": {
      const id = selectedProfileId();
      if (!id) pushToast("Choose a profile first.", "info");
      else duplicateSettingsProfile(id);
      return;
    }
    case "profile-delete": {
      const id = selectedProfileId();
      if (!id) pushToast("Choose a profile first.", "info");
      else deleteSettingsProfile(id);
      return;
    }
    case "profile-export":
      exportSettingsProfile(selectedProfileId());
      return;
    case "profile-import":
      openProfileFile();
      return;
    case "panel-left":
      toggleDock("left");
      return;
    case "panel-right":
      toggleDock("right");
      return;
    case "tab-prepare":
      setStage("prepare");
      return;
    case "tab-preview":
      setStage("preview");
      return;
    case "tab-gcode":
      setStage("gcode");
      return;
    case "tab-model":
      setStage("model");
      return;
    case "tab-pose":
      setStage("pose");
      return;
    case "ungroup-assembly": {
      const reason = runUngroupAssembly();
      if (reason) pushToast(reason, "error");
      return;
    }
    case "edit-in-pose": {
      const reason = runEditInPose();
      if (reason) pushToast(reason, "error");
      return;
    }
    case "view-top":
      applyViewPreset("top");
      return;
    case "view-front":
      applyViewPreset("front");
      return;
    case "view-iso":
      applyViewPreset("iso");
      return;
    case "measure":
      setMeasureOn(!measureOn());
      return;
    case "slice-at-once":
      // The gear's switch, which is out of sight while the gear is closed. Its own event saves it and slices.
      document.querySelector<HTMLInputElement>("#sliceAtOnce")?.click();
      return;
    case "preview-as-printed":
      // Its box is in the Show panel, which is closed most of the time.
      document.querySelector<HTMLInputElement>("#showAsPrinted")?.click();
      return;
    case "restore-hidden": {
      const root = document.documentElement;
      if (root.classList.contains("layout-compact") && root.classList.contains("chrome-hidden")) {
        document.querySelector<HTMLButtonElement>("#compactChromeShow")?.click();
        return;
      }
      document.querySelector<HTMLButtonElement>("#contextBarRestore")?.click();
      return;
    }
    // Chosen on the Move card, which shows them for a part a joint holds: the command opens Move too.
    case "pose-move-push":
      void import("../app/pose.ts").then(({ runPoseMoveBy }) => runPoseMoveBy("push"));
      return;
    case "pose-move-place":
      void import("../app/pose.ts").then(({ runPoseMoveBy }) => runPoseMoveBy("place"));
      return;
    case "pose-plant":
      void import("../app/pose.ts").then(({ runPosePlant }) => runPosePlant());
      return;
    case "pose-from-contact":
      void import("../app/pose.ts").then(({ runPoseFromContact }) => runPoseFromContact());
      return;
    case "pose-seat-spring":
      void import("../app/pose.ts").then(({ runPoseSeatSpring }) => runPoseSeatSpring());
      return;
    case "pose-seat-bearing":
      void import("../app/pose.ts").then(({ runPoseSeatBearing }) => runPoseSeatBearing());
      return;
    case "pose-fit":
      void import("../app/pose.ts").then(({ pickFit }) => pickFit());
      return;
    case "pose-spin":
      void import("../app/pose.ts").then(({ runPoseSpin }) => runPoseSpin());
      return;
    case "pose-glow": {
      const input = document.querySelector<HTMLInputElement>("[data-pose-glow]");
      input?.focus();
      input?.select();
      return;
    }
    case "orient":
      void import("../app/orient-ui.ts").then(({ openOrient }) => openOrient());
      return;
    default: {
      const target = COMMANDS.find((command) => command.id === id)?.target;
      if (target) click(target);
    }
  }
}

