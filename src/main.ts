import { applyTheme, loadTheme, onSchemeChange } from "./theme";
import { mountChrome } from "./ui/chrome";
import { mountLayerTip } from "./ui/layer-tip";
import { mountKeys } from "./ui/keys";
import { fillHelpShortcuts, mountPalette, mountStageTabs } from "./ui/palette";
import { applyStoredLevel, mountShell, syncEmptyState } from "./ui/shell";
import { startStage } from "./ui/first-run";
import { storedSettingsLevel } from "./ui/settings-panel";
import { mountCompact } from "./ui/compact/mount";
import { mountConnection } from "./ui/connection";
import { mountPlatform } from "./platform";
import { isTauri } from "./app/files";
import { mountOpenFile } from "./app/open-file";
import { mountToasts } from "./ui/toasts";
import { session, state } from "./app/state";
import { activeSection, draw, fitNarrow, mountViews, paintGizmoReadout, prepare, previewCenter, resize, selectedObjectIndex, setHelp, setStage, setView, view3d } from "./app/viewer";
import { probe, renderChrome } from "./app/settings";
import { runSlice, treeSupports } from "./app/slice-run";
import { turnOnSupports } from "./app/support-actions";
import { mountSupportEdits } from "./ui/support-edit-ui";
import { clearSeam, drawSeam, seamStroke } from "./app/seam-actions";
import { mountSeamPaint } from "./ui/seam-paint-ui";
import { mountSupportPaint } from "./ui/support-paint-ui";
import { clearPaint, drawPaint, paintStroke, tallyOf } from "./app/paint-actions";
import {
  addNewPaintRegion,
  addReinforceStrip,
  addReinforceVolume,
  beginReinforceVolumeEdit,
  clearReinforce,
  currentNormalDensity,
  currentReinforceIndex,
  currentReinforceTool,
  drawReinforce,
  dropEmptyReinforceOnDone,
  endReinforceVolumeEdit,
  nudgeReinforceVolume,
  reinforceStroke,
  removeReinforceRegion,
  selectReinforceRegion,
  setReinforceDensity,
  setReinforceDepth,
  setReinforceFillThrough,
  setReinforceVolumeTool,
} from "./app/reinforce-actions";
import { mountReinforcePaint } from "./ui/reinforce-ui";
import { fx } from "./app/fx";
import { plateListed } from "./plate";
import { mountMarkup } from "./app/markup";
import { wireApp } from "./app/wire";
import { prefetchWorkspaces } from "./app/workspaces";

mountMarkup(document.querySelector("#app")!);
mountViews();
wireApp();

new ResizeObserver(() => resize()).observe(document.querySelector("#stage")!);
applyStoredLevel();
applyTheme(loadTheme());
(document.querySelector("#theme") as HTMLSelectElement).value = loadTheme();
onSchemeChange(() => {
  view3d.setTheme();
  prepare.setTheme();
  fx.model?.setTheme();
  draw();
});
renderChrome();
fitNarrow();
resize();
view3d.setTheme();
prepare.setTheme();
mountChrome({
  stage: () => state.stage,
  viewMode: () => state.viewMode,
  setViewMode: (mode) => setView(mode, "user"),
  setGizmoTool: (tool) => prepare.setGizmoTool(tool),
  onToolReadout: () => paintGizmoReadout(),
});
mountShell({ setViewPreset: (preset) => prepare.setViewPreset(preset) });
session.supportUi = mountSupportEdits(view3d, {
  view() {
    const layers = state.result?.layers ?? [];
    const low = layers[state.rangeLow];
    const high = layers[state.layer];
    const spec = activeSection();
    const center = previewCenter();
    // On a plate the editor works on the selected object, in that object's part frame.
    const objects = state.result?.objects;
    const at = selectedObjectIndex();
    const result = at < 0 ? null : objects ? (objects[at] ?? null) : state.result;
    // A belt reply's layer z is the belt position, not a height, and its knots are cut by that z.
    const belt = !!result?.skeleton?.ls;
    return {
      result,
      sent: session.slicedEdits,
      edits: state.supportEdits,
      busy: state.busy,
      treeSupports: treeSupports(),
      copies: state.result?.beltCopies,
      visible: {
        zLow: low ? (belt ? low.z : low.z - low.height) : -1e6,
        zHigh: high ? high.z : 1e6,
        section: spec && center ? { center, spec } : null,
      },
      supportShown: !state.hidden.has("support"),
    };
  },
  apply(next) {
    state.supportEdits = next;
    void runSlice(false);
  },
  reveal() {
    session.paintUi?.stop();
    if (state.stage !== "preview") setStage("preview");
    if (state.viewMode !== "solid") setView("solid");
  },
  prepareTree() {
    if (!state.mesh) return false;
    turnOnSupports({ tree: true });
    return true;
  },
});
session.paintUi = mountSupportPaint(view3d, {
  yieldBrush() {
    session.seamUi?.stop();
    session.reinforceUi?.stop();
  },
  view() {
    const listed = plateListed(state.plate);
    const obj = listed ? state.plate.objects.find((o) => o.id === state.plate.selectedId) : undefined;
    const fresh = session.slicedPaint === state.supportPaint;
    return {
      disks: state.supportPaint,
      supportsOn: obj?.settings.supports ?? state.supports,
      tally: fresh ? tallyOf(state.result, selectedObjectIndex()) : null,
      hasMesh: !!state.placed,
    };
  },
  stroke: paintStroke,
  clear: clearPaint,
  reveal() {
    session.supportUi?.reset();
    if (state.stage !== "preview") setStage("preview");
    if (state.viewMode !== "solid") setView("solid");
    drawPaint();
  },
});
session.seamUi = mountSeamPaint(prepare, {
  view() {
    return { disks: state.seamPaint, hasMesh: !!state.placed };
  },
  stroke: seamStroke,
  clear: clearSeam,
  reveal() {
    if (state.stage !== "prepare") setStage("prepare");
  },
  yieldBrush() {
    session.paintUi?.stop();
    session.reinforceUi?.stop();
  },
  restoreBrush() { prepare.onBrush(null); },
});
session.reinforceUi = mountReinforcePaint(prepare, {
  view() {
    return {
      regions: state.reinforcement,
      activeIndex: currentReinforceIndex(),
      volumeTool: currentReinforceTool(),
      normalDensity: currentNormalDensity(),
      hasMesh: !!state.placed,
    };
  },
  stroke: reinforceStroke,
  strip: addReinforceStrip,
  selectRegion: selectReinforceRegion,
  newRegion: addNewPaintRegion,
  addVolume: addReinforceVolume,
  setVolumeTool: setReinforceVolumeTool,
  setDepth: setReinforceDepth,
  setFillThrough: setReinforceFillThrough,
  setDensity: setReinforceDensity,
  deleteRegion: removeReinforceRegion,
  clear: clearReinforce,
  onDone: dropEmptyReinforceOnDone,
  reveal() {
    if (state.stage !== "prepare") setStage("prepare");
  },
  yieldBrush() {
    session.paintUi?.stop();
    session.seamUi?.stop();
  },
  restoreBrush() { prepare.onBrush(null); },
});
prepare.onReinforceVolumeSelect((idx) => selectReinforceRegion(idx));
prepare.onReinforceVolumeEditStart(() => beginReinforceVolumeEdit());
prepare.onReinforceVolumeEdit((idx, kind, axis, deltaMm) => nudgeReinforceVolume(idx, kind, axis, deltaMm));
prepare.onReinforceVolumeEditEnd(() => endReinforceVolumeEdit());
fx.drawPaint = () => {
  drawPaint();
  drawSeam();
  drawReinforce();
};
drawPaint();
drawSeam();
drawReinforce();
mountConnection(() => {
  void probe();
});
mountPlatform();
if (isTauri()) void import("./app/bridge-mount").then((m) => m.mountBridge());
mountOpenFile();
mountCompact();
mountToasts();
mountPalette();
mountKeys();
mountStageTabs();
fillHelpShortcuts(document.querySelector("#helpShortcuts")!);
mountLayerTip();
document.addEventListener("lime-open-help", () => setHelp(true));
// A first run (no saved settings level) with nothing on the plate opens Prepare, where a model is added. The markup
// starts on Preview, which is what a returning launch keeps.
if (startStage(storedSettingsLevel(), !!state.mesh) === "prepare") setStage("prepare");
syncEmptyState(!!state.mesh);
resize();
void probe();
// Model, Sketch, Stress, Split to print and Plugins load once the window is idle after this first paint, or on first use.
prefetchWorkspaces();
