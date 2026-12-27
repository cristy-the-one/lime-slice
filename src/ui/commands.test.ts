import { readFileSync } from "node:fs";
import { COMMANDS, STAGE_UNDO, sheetGroups, contextOf, filterHelp, fires, fuzzyScore, groupsForStage, helpGroups, MOUSE_HINTS, paletteCommands, rankCommands, resolveKey, screensOf, shortcutOf, tipWithShortcut, undoCommandLabel, type KeyContext, type KeyEventLike } from "./commands.ts";

let failed = 0;

function check(name: string, cond: boolean, detail = ""): void {
  if (cond) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

function eq<T>(name: string, actual: T, expected: T): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, same, same ? "" : `got ${JSON.stringify(actual)}`);
}

eq("empty query keeps registry order", rankCommands(COMMANDS, "").map((command) => command.id), COMMANDS.map((command) => command.id));
eq("blank query keeps registry order", rankCommands(COMMANDS, "  ").map((command) => command.id), COMMANDS.map((command) => command.id));

const sliceFirst = rankCommands(COMMANDS, "slice").map((command) => command.id);
check("slice query ranks Slice first", sliceFirst[0] === "slice", sliceFirst.join(","));
check("slice query finds force re-slice", sliceFirst.includes("force-slice"));

const preview = rankCommands(COMMANDS, "prev").map((command) => command.label);
check("prev matches Preview", preview.includes("Preview"), preview.join(","));
eq("nonsense matches nothing", rankCommands(COMMANDS, "xyzqq").length, 0);
eq("case insensitive top", rankCommands(COMMANDS, "TOP")[0]?.label, "Top view");
const slRank = rankCommands(COMMANDS, "sl").map((command) => command.id);
check("sl prefers Slice over Samples", slRank.indexOf("slice") < slRank.indexOf("samples"), slRank.slice(0, 6).join(","));

eq("fuzzy miss", fuzzyScore("xyz", "Slice"), null);
check("fuzzy hit is positive", (fuzzyScore("sl", "Slice") ?? 0) > 0);
check("boundary bonus beats a buried match", (fuzzyScore("s", "Slice") ?? 0) > (fuzzyScore("s", "preset") ?? 0));

for (const word of ["roller", "needle", "NU", "HK"]) check(`model-new found by ${word}`, rankCommands(COMMANDS, word).some(command => command.id === "model-new"));
const ids = COMMANDS.map((command) => command.id);
eq("unique ids", new Set(ids).size, ids.length);
check("Prepare has no legacy IK command", !ids.includes("tool-ik"));

// Key events -------------------------------------------------------------------------------------------------

const BASE: KeyContext = {
  helpOpen: false,
  typing: false,
  stage: "prepare",
  hasResult: false,
  running: false,
  searching: false,
  brushOn: false,
  editingSupports: false,
  inGcode: false,
  sketchOpen: false,
  sketchFeature: false,
  sketchLoft: false,
  layout: "desktop",
};

const NAMED: Record<string, string> = { Esc: "Escape", "↑": "ArrowUp", "↓": "ArrowDown", PgUp: "PageUp", PgDn: "PageDown", Del: "Delete" };

/** The event a browser reports for `chord`, as a US keyboard sends it. */
function eventFor(chord: string, repeat = false): KeyEventLike {
  const parts = chord.split("+");
  const name = parts[parts.length - 1]!;
  const mods = parts.slice(0, -1);
  const key = NAMED[name] ?? name;
  const shifted = mods.includes("Shift");
  const code = /^[0-9]$/.test(key) ? `Digit${key}` : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key;
  const shownKey = shifted && /^[0-9]$/.test(key) ? ")!@#$%"[Number(key)]! : /^[a-z]$/i.test(key) && shifted ? key.toUpperCase() : /^[a-z]$/i.test(key) ? key.toLowerCase() : key;
  return { key: shownKey, code, ctrlKey: mods.includes("Ctrl"), metaKey: false, shiftKey: shifted, altKey: mods.includes("Alt"), repeat };
}

function press(chord: string, ctx: Partial<KeyContext> = {}, repeat = false): string | null {
  return resolveKey(eventFor(chord, repeat), { ...BASE, ...ctx })?.id ?? null;
}

// Every chord fires at most one command in any context.
const bools = [false, true];
const contexts: KeyContext[] = [];
for (const helpOpen of bools) for (const typing of bools) for (const hasResult of bools) for (const running of bools)
  for (const searching of bools) for (const brushOn of bools) for (const editingSupports of bools) for (const inGcode of bools)
    for (const stage of ["prepare", "preview", "gcode", "model", "pose"] as const)
      for (const layout of ["desktop", "compact"] as const)
        for (const [sketchOpen, sketchFeature, sketchLoft] of [[false, false, false], [true, false, false], [true, true, false], [true, true, true]] as const)
          contexts.push({ helpOpen, typing, stage, hasResult, running, searching, brushOn, editingSupports, inGcode, sketchOpen, sketchFeature, sketchLoft, layout });
const chords = [...new Set(COMMANDS.flatMap((command) => command.keys ?? []))];
for (const chord of chords) {
  for (const repeat of bools) {
    const ev = eventFor(chord, repeat);
    for (const ctx of contexts) {
      const hits = COMMANDS.filter((command) => fires(command, ev, ctx)).map((command) => command.id);
      if (hits.length > 1) {
        check(`${chord} fires one command`, false, `${hits.join(",")} in ${JSON.stringify(ctx)}`);
        break;
      }
    }
  }
}

const ctrlK = COMMANDS.filter((command) => command.keys?.includes("Ctrl+K"));
eq("exactly one Ctrl+K", ctrlK.map((command) => command.id), ["palette"]);

// AltGr is used to type characters on many Windows and Linux layouts.
for (const chord of ["Ctrl+Alt+P", "Ctrl+Alt+B"]) {
  const ev = { ...eventFor(chord), getModifierState: (name: string) => name === "AltGraph" };
  eq(`${chord} does not intercept AltGr`, resolveKey(ev, { ...BASE, stage: "model", typing: true }), null);
}
eq("Ctrl+Alt+P still opens Parameters", press("Ctrl+Alt+P", { stage: "model", typing: true }), "model-parameters");

// Bindings ---------------------------------------------------------------------------------------------------

eq("1 is Model", press("1"), "tab-model");
eq("2 is Pose", press("2"), "tab-pose");
eq("3 is Prepare", press("3"), "tab-prepare");
eq("4 is Preview", press("4"), "tab-preview");
eq("5 is G-code", press("5"), "tab-gcode");
eq(
  "stage tabs are design, then print, and still outside a sketch",
  COMMANDS.filter((command) => command.id.startsWith("tab-")).map((command) => [command.id, command.keys?.[0], contextOf(command)]),
  [
    ["tab-model", "1", "Outside a sketch"],
    ["tab-pose", "2", "Outside a sketch"],
    ["tab-prepare", "3", "Outside a sketch"],
    ["tab-preview", "4", "Outside a sketch"],
    ["tab-gcode", "5", "Outside a sketch"],
  ],
);
eq("V cycles the preview mode only in preview", [press("V"), press("V", { stage: "preview", hasResult: true })], [null, "view-cycle"]);
eq("Shift+1..5 pick strategies", ["Shift+1", "Shift+2", "Shift+3", "Shift+4", "Shift+5"].map((chord) => press(chord)), ["strategy-speed", "strategy-efficiency", "strategy-toughness", "strategy-layer", "strategy-region"]);
eq("A arranges in Prepare only", [press("A"), press("A", { stage: "preview" })], ["plate-arrange", null]);
eq("Ctrl+D duplicates in Prepare", press("Ctrl+D"), "plate-duplicate");
eq("F2 renames an object in Prepare and Pose, and is History's in Model", [press("F2"), press("F2", { stage: "pose" }), press("F2", { stage: "model" }), press("F2", { typing: true })], ["plate-rename", "plate-rename", null, null]);
eq("In Model they delete the picked face", [press("Del", { stage: "model" }), press("Backspace", { stage: "model" })], ["model-delete-face", "model-delete-face"]);
eq("Delete and Backspace remove an object", [press("Del"), press("Backspace")], ["plate-remove", "plate-remove"]);
eq("Delete leaves the object while a tool is on", [press("Del", { brushOn: true }), press("Del", { editingSupports: true })], [null, null]);
eq("Delete does not remove in Preview", press("Del", { stage: "preview", hasResult: true }), null);
eq("Esc cancels a running slice", press("Esc", { running: true }), "cancel-slice");
eq("Esc does nothing when idle", press("Esc"), null);
eq("Esc clears a Model selection", press("Esc", { stage: "model" }), "model-escape");
eq("Esc still cancels a running slice on Model", press("Esc", { stage: "model", running: true }), "cancel-slice");
eq("Shift+W matches edges in Model", [press("Shift+W"), press("Shift+W", { stage: "model" })], [null, "model-parallels"]);
eq("Q and W pick in Model", [press("Q"), press("Q", { stage: "model" }), press("W", { stage: "model" })], [null, "model-face", "model-edge"]);
eq("Shift+E edits a Model step, E edits supports in Preview", [press("Shift+E"), press("Shift+E", { stage: "model" }), press("E"), press("E", { stage: "preview", hasResult: true })], [null, "model-edit-step", null, "edit-supports"]);
eq("Shift+H is Model history, H stays Hole", [press("Shift+H"), press("Shift+H", { stage: "model" }), press("H", { stage: "model" })], [null, "model-history", "model-hole"]);
eq("Shift+U is the workplane, and only in Model", [press("Shift+U"), press("Shift+U", { stage: "model" }), press("U", { stage: "model" })], [null, "model-workplane", null]);
eq("Shift+K checks in Prepare and Model, and K stays Paint seam", [press("Shift+K"), press("Shift+K", { stage: "model" }), press("Shift+K", { stage: "preview" }), press("K")], ["model-check", "model-check", null, "paint-seam"]);
eq("Enter applies a model edit, not from Prepare", [press("Enter"), press("Enter", { stage: "model" })], [null, "model-apply"]);
// Organic surfaces: Alt+Z/C/I are commands. On macOS Option+Z types "Ω" (Option+C "ç", Option+I a dead key), so the physical key decides.
const option = (key: string, code: string): KeyEventLike => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: true, repeat: false });
eq("Alt+Z, Alt+C, Alt+I toggle Zebra, Curvature and the surface grid in Model", [press("Alt+Z", { stage: "model" }), press("Alt+C", { stage: "model" }), press("Alt+I", { stage: "model" })], ["model-zebra", "model-curvature", "model-isoparms"]);
eq("macOS Option+Z / Option+C / Option+I (Ω, ç, dead key) still toggle them", [resolveKey(option("Ω", "KeyZ"), { ...BASE, stage: "model" })?.id, resolveKey(option("ç", "KeyC"), { ...BASE, stage: "model" })?.id, resolveKey(option("Dead", "KeyI"), { ...BASE, stage: "model" })?.id], ["model-zebra", "model-curvature", "model-isoparms"]);
eq("Alt+Z does nothing outside Model", press("Alt+Z"), null);
check("the three are listed in help and the palette", ["model-zebra", "model-curvature", "model-isoparms"].every((id) => paletteCommands().some((c) => c.id === id) && helpGroups().some((g) => g.entries.some((e) => (e as { id?: string }).id === id || JSON.stringify(e).includes(id)))));
eq("a model letter does nothing in a field", press("Q", { stage: "model", typing: true }), null);
eq("Esc clears a search before it cancels", press("Esc", { running: true, searching: true }), "search-clear");
eq("Esc closes the sheet", press("Esc", { helpOpen: true, running: true }), "help-close");
eq("? opens, then closes, the sheet", [press("?"), press("?", { helpOpen: true })], ["help", "help-close-key"]);
eq("? typed in the sheet's search stays text", press("?", { helpOpen: true, typing: true }), null);
eq("Esc closes the sheet from its search box", press("Esc", { helpOpen: true, typing: true }), "help-close");
eq("nothing else fires under the sheet", [press("1", { helpOpen: true }), press("Ctrl+S", { helpOpen: true }), press("M", { helpOpen: true })], [null, null, null]);
eq("Ctrl+Enter slices", press("Ctrl+Enter"), "slice");
eq("Ctrl+Enter slices from a field", press("Ctrl+Enter", { typing: true }), "slice");
eq("Ctrl+Shift+Enter forces a re-slice", [press("Ctrl+Shift+Enter"), press("Ctrl+Shift+Enter", { typing: true })], ["force-slice", "force-slice"]);
eq("Ctrl+B and Ctrl+Alt+B fold the panels", [press("Ctrl+B"), press("Ctrl+Alt+B")], ["panel-left", "panel-right"]);
eq("Ctrl+. shows hidden controls", press("Ctrl+."), "restore-hidden");
eq("Ctrl+K opens the palette, even from a field", [press("Ctrl+K"), press("Ctrl+K", { typing: true })], ["palette", "palette"]);
eq("undo and redo work in a field", [press("Ctrl+Z", { typing: true }), press("Ctrl+Shift+Z", { typing: true })], ["undo", "redo"]);
eq("Ctrl+Y redoes and Y is still the front view", [press("Ctrl+Y"), press("Y"), press("Ctrl+Y", { typing: true })], ["redo", "view-front", "redo"]);
eq("Ctrl+O and Ctrl+S work in a field", [press("Ctrl+O", { typing: true }), press("Ctrl+S", { typing: true })], ["open", "save-project"]);
eq(
  "Ctrl+N is New project after a slice, in Model, and from a field",
  [
    press("Ctrl+N"),
    press("Ctrl+N", { typing: true }),
    press("Ctrl+N", { stage: "model" }),
    press("Ctrl+N", { stage: "preview", hasResult: true }),
    press("Ctrl+N", { running: true }),
  ],
  ["new-project", "new-project", "new-project", "new-project", "new-project"],
);
eq("/ and Ctrl+F search, but not from a field", [press("/"), press("Ctrl+F"), press("/", { typing: true }), press("Ctrl+F", { typing: true })], ["search", "search", null, null]);
eq("Ctrl+F stays the browser's in the G-code pane", press("Ctrl+F", { stage: "gcode", inGcode: true }), null);
eq("a letter does nothing in a field", ["M", "R", "S", "F", "C", "E", "B", "K", "T", "Y", "I", "A", "V", "1"].map((chord) => press(chord, { typing: true })), Array(14).fill(null));
eq("Prepare tools", ["M", "R", "S", "F", "C", "B", "K", "N"].map((chord) => press(chord)), ["tool-move", "tool-rotate", "tool-scale", "tool-layflat", "tool-section", "paint-supports", "paint-seam", "paint-reinforce"]);
eq("S in Model starts a sketch", press("S", { stage: "model" }), "model-sketch");
eq("camera presets", ["T", "Y", "I"].map((chord) => press(chord)), ["view-top", "view-front", "view-iso"]);
eq("Ctrl+E exports", press("Ctrl+E"), "export");
eq("a bare letter ignores Ctrl", press("Ctrl+M"), null);

const inPreview = { stage: "preview", hasResult: true } as const;
eq("layer keys", ["↑", "]", "↓", "[", "PgUp", "PgDn", "Home", "End"].map((chord) => press(chord, inPreview)), ["layer-up", "layer-up", "layer-down", "layer-down", "layer-up-10", "layer-down-10", "layer-first", "layer-last"]);
eq("layer keys need a result", press("↑", { stage: "preview", hasResult: false }), null);
eq("layer keys stay out of Prepare", press("↑"), null);
eq("[ and ] size the brush while it is on", [press("[", { brushOn: true }), press("]", { brushOn: true }), press("[")], ["brush-smaller", "brush-larger", null]);
eq("only layer and brush keys repeat", COMMANDS.filter((command) => command.repeat).map((command) => command.id), ["layer-up", "layer-down", "layer-up-10", "layer-down-10", "brush-smaller", "brush-larger"]);
eq("a held M does not repeat", press("M", {}, true), null);
eq("a held ↑ repeats", press("↑", inPreview, true), "layer-up");

// Help and palette -------------------------------------------------------------------------------------------

const keyed = COMMANDS.filter((command) => command.keys && command.show !== "none");
const listed = helpGroups().flatMap((group) => group.entries);
const SHEET_STAGES = ["App", "Model", "Sketch", "Pose", "Prepare", "Preview", "G-code"];
eq("the shortcut sheet is grouped by stage", helpGroups().map((group) => group.group), SHEET_STAGES);

/** A stage lists a command only when one of its keys runs there. App holds a key that runs in every stage, or only while slicing. */
function firesIn(id: string, contexts: Partial<KeyContext>[]): boolean {
  const keys = COMMANDS.find((command) => command.id === id)?.keys ?? [];
  return keys.some((chord) => contexts.some((ctx) => press(chord, ctx) === id));
}
const STAGE_CONTEXTS: Record<string, Partial<KeyContext>[]> = {
  Model: [{ stage: "model" }],
  Sketch: [
    { stage: "model", sketchOpen: true },
    { stage: "model", sketchOpen: true, sketchFeature: true },
    { stage: "model", sketchOpen: true, sketchLoft: true },
    { stage: "model", sketchOpen: true, sketchFeature: true, sketchLoft: true },
  ],
  Pose: [{ stage: "pose" }],
  Prepare: [{ stage: "prepare" }, { stage: "prepare", brushOn: true }],
  Preview: [{ stage: "preview", hasResult: true }, { stage: "preview", hasResult: true, brushOn: true }],
  "G-code": [{ stage: "gcode" }, { stage: "gcode", hasResult: true }],
};
function stagesWhere(id: string): string[] {
  const hit = SHEET_STAGES.filter((stage) => stage !== "App" && firesIn(id, STAGE_CONTEXTS[stage]!));
  const across = (["Model", "Pose", "Prepare", "Preview", "G-code"] as const).every((stage) => hit.includes(stage));
  if (across || hit.length === 0) return ["App"];
  return hit;
}
const listedStages = new Map<string, string[]>();
for (const group of helpGroups()) {
  for (const entry of group.entries) {
    const stages = listedStages.get(entry.id) ?? [];
    if (!stages.includes(group.group)) stages.push(group.group);
    listedStages.set(entry.id, stages);
  }
}
const misplaced: string[] = [];
for (const command of keyed) {
  const got = listedStages.get(command.id) ?? [];
  const want = stagesWhere(command.id);
  if (JSON.stringify(got) !== JSON.stringify(want)) misplaced.push(`${command.id}: ${got.join("+") || "missing"} vs ${want.join("+")}`);
}
check("each keyed command is listed only where that key works", misplaced.length === 0, misplaced.slice(0, 8).join("; "));
function rowsIn(stage: string) {
  return helpGroups().find((group) => group.group === stage)?.entries ?? [];
}
eq(
  "Model lists Scale solid on Shift+S",
  rowsIn("Model").filter((entry) => entry.id === "model-scale").map((entry) => ({ label: entry.label, keys: entry.keys })),
  [{ label: "Scale solid", keys: ["Shift+S"] }],
);
eq(
  "Sketch lists Slot on Shift+S",
  rowsIn("Sketch").filter((entry) => entry.id === "sketch-slot").map((entry) => ({ label: entry.label, keys: entry.keys })),
  [{ label: "Slot", keys: ["Shift+S"] }],
);
check("Model does not list Slot", !rowsIn("Model").some((entry) => entry.id === "sketch-slot"));
check("Sketch does not list Scale solid", !rowsIn("Sketch").some((entry) => entry.id === "model-scale"));
eq(
  "Pose lists Move on M",
  rowsIn("Pose").filter((entry) => entry.id === "pose-move").map((entry) => ({ label: entry.label, keys: entry.keys })),
  [{ label: "Move", keys: ["M"] }],
);
check("Model does not list Place", !rowsIn("Model").some((entry) => entry.id === "model-place" || entry.keys?.includes("Shift+P")));
eq("the sheet shows all of a command's chords", listed.find((entry) => entry.label === "Remove object")?.keys, ["Del", "Backspace"]);
eq("the sheet spells the keys the old prose left out", ["Search settings", "Smaller brush", "Paint seam", "Layer up", "Toggle results panel"].map((label) => listed.find((entry) => entry.label === label)?.keys), [["/", "Ctrl+F"], ["["], ["K"], ["↑", "]"], ["Ctrl+Alt+B"]]);
eq("groups appear once each", helpGroups().map((group) => group.group), [...new Set(helpGroups().map((group) => group.group))]);
check("the palette hides sheet-only commands", paletteCommands().every((command) => command.show !== "help" && command.show !== "none"));
check("the palette lists the shortcut of a keyed command", shortcutOf(COMMANDS.find((command) => command.id === "slice")!) === "Ctrl+Enter");
for (const command of COMMANDS) {
  if (command.keys?.length) continue;
  const tip = tipWithShortcut(command.label, undefined);
  check(`${command.id} tip has no empty shortcut`, tip === command.label && !tip.includes("()") && !/[·•|–—-]\s*$/.test(tip), tip);
}
eq("a keyed tip names the shortcut once", tipWithShortcut("Fillet", "L"), "Fillet (L)");
eq("an empty slot is dropped", tipWithShortcut("Add ()", undefined), "Add");
eq("a real shortcut is kept", tipWithShortcut("Arrange (A)", "A"), "Arrange (A)");

// R3-01. A Prepare key is null wherever its button is not on screen, and the same command where it is.
const STAGE_KEYS: Record<string, Partial<Record<"prepare" | "preview" | "gcode" | "model" | "pose", string>>> = {
  M: { prepare: "tool-move", pose: "pose-move" },
  R: { prepare: "tool-rotate", pose: "pose-turn" },
  V: { preview: "view-cycle", pose: "pose-select" },
  G: { model: "model-boolean", pose: "pose-reach" },
  J: { pose: "pose-joint" },
  L: { model: "model-fillet", pose: "pose-link" },
  F: { prepare: "tool-layflat" },
  B: { prepare: "paint-supports", preview: "paint-supports" },
  K: { prepare: "paint-seam" },
  N: { prepare: "paint-reinforce" },
  E: { preview: "edit-supports", gcode: "edit-supports" },
  C: { prepare: "tool-section", preview: "tool-section", gcode: "tool-section" },
  T: { prepare: "view-top", model: "model-view-top", pose: "pose-view-top" },
  Y: { prepare: "view-front", model: "model-view-front", pose: "pose-view-front" },
  I: { prepare: "view-iso", model: "model-view-iso", pose: "pose-view-iso" },
  "/": { prepare: "search", preview: "search", gcode: "search", pose: "pose-find-part" },
  "Ctrl+F": { prepare: "search", preview: "search", gcode: "search", pose: "pose-find-part" },
  "Shift+1": { prepare: "strategy-speed", preview: "strategy-speed" },
  "Shift+M": { prepare: "measure", preview: "measure", gcode: "measure", model: "model-measure" },
};
for (const [chord, where] of Object.entries(STAGE_KEYS)) {
  for (const stage of ["prepare", "preview", "gcode", "model", "pose"] as const) {
    eq(`${chord} in ${stage}`, press(chord, { stage, hasResult: stage === "preview" }), where[stage] ?? null);
  }
}

// R3-05. Every chord, in every combination of stage and mode, fires at most one command,
// and a targeted command fires only where that target is on screen.
const TARGET_STAGES: Record<string, readonly ("prepare" | "preview" | "gcode" | "model" | "pose")[]> = {
  "#leftToggle": ["prepare", "preview", "gcode", "model", "pose"],
  "#timing": ["prepare", "preview", "gcode", "model", "pose"],
  "#raytraceBtn": ["prepare", "preview", "gcode", "model", "pose"],
  "#liveRaytraceBtn": ["prepare", "preview", "gcode", "model", "pose"],
  "#contextBarRestore": ["model"],
  "#compactChromeShow": ["prepare", "preview", "gcode", "model", "pose"],
  "#slice": ["prepare", "preview", "gcode", "model", "pose"],
  "#force": ["prepare", "preview", "gcode", "model", "pose"],
  "#cancel": ["prepare", "preview", "gcode", "model", "pose"],
  "#export": ["prepare", "preview", "gcode", "model", "pose"],
  "#tabPrepare": ["prepare", "preview", "gcode", "model", "pose"],
  "#tabPreview": ["prepare", "preview", "gcode", "model", "pose"],
  "#tabGcode": ["prepare", "preview", "gcode", "model", "pose"],
  "#tabModel": ["prepare", "preview", "gcode", "model", "pose"],
  "#tabPose": ["prepare", "preview", "gcode", "model", "pose"],
  "#compactTabs [data-tab=prepare]": ["prepare", "preview", "gcode", "model", "pose"],
  "#compactTabs [data-tab=preview]": ["prepare", "preview", "gcode", "model", "pose"],
  "#compactTabs [data-tab=model]": ["prepare", "preview", "gcode", "model", "pose"],
  "#compactIso": ["prepare"],
  "#modelHistoryToggle": ["model"],
  '[data-mode="flat"]': ["preview"],
  '[data-mode="split"]': ["preview"],
  '[data-mode="solid"]': ["preview"],
  "#viewPresets button:nth-child(1)": ["prepare"],
  "#viewPresets button:nth-child(2)": ["prepare"],
  "#viewPresets button:nth-child(3)": ["prepare"],
  "#poseViewPresets button:nth-child(1)": ["pose"],
  "#poseViewPresets button:nth-child(2)": ["pose"],
  "#poseViewPresets button:nth-child(3)": ["pose"],
  "[data-pose-move-by='push']": ["pose"],
  "[data-pose-move-by='place']": ["pose"],
  '#toolRail [data-pose-tool="move"]': ["pose"],
  '#toolRail [data-pose-tool="select"]': ["pose"],
  '#toolRail [data-pose-tool="turn"]': ["pose"],
  '#toolRail [data-pose-tool="reach"]': ["pose"],
  '#toolRail [data-pose-tool="joint"]': ["pose"],
  '#toolRail [data-pose-tool="link"]': ["pose"],
  "#measureField": ["prepare", "preview", "gcode"],
  "#modelToolMeasure": ["model"],
  "#modelToolNew": ["model"],
  // Open in Model: the mesh card's first button, shown while Model has no solid open.
  "#modelEmptyOpenMesh": ["model"],
  "#modelPickFace": ["model"],
  "#modelPickEdge": ["model"],
  "#modelFacePull": ["model"],
  "#modelFaceTurn": ["model"],
  "#modelFaceMove": ["model"],
  "#modelEdgeMove": ["model"],
  "#modelEdgeTilt": ["model"],
  "#modelEdgeFillet": ["model"],
  "#modelEdgeChamfer": ["model"],
  "#modelToolBoolean": ["model"],
  "#modelToolSplit": ["model"],
  "#modelToolPull": ["model"],
  "#modelToolSketch": ["model"],
  "#modelEdgesParallel": ["model"],
  "#modelToolFillet": ["model"],
  "#modelToolChamfer": ["model"],
  "#modelToolHole": ["model"],
  "#modelToolFeatures": ["model"],
  '#modelFeatureMenu [data-tool="pocket"]': ["model"],
  '#modelFeatureMenu [data-tool="boss"]': ["model"],
  '#modelFeatureMenu [data-tool="texture"]': ["model"],
  '#modelFeatureMenu [data-tool="array"]': ["model"],
  '#modelFeatureMenu [data-tool="ribs"]': ["model"],
  '#modelFeatureMenu [data-tool="text"]': ["model"],
  '#modelFeatureMenu [data-tool="patch"]': ["model"],
  '#modelFeatureMenu [data-tool="blend"]': ["model"],
  '#modelFeatureMenu [data-tool="sculpt"]': ["model"],
  "#modelToolPatch": ["model"],
  "#modelToolBlend": ["model"],
  "#modelToolNurbs": ["model"],
  "#modelMenuTransition": ["model"],
  "#modelLookOpen": ["model"],
  "#measurePoints": ["prepare"],
  '[data-fly="flyColor"]': ["preview"],
  '[data-fly="flyFeatures"]': ["preview"],
  '[data-fly="flyBed"]': ["prepare", "preview"],
  '[data-pose-action="plant"]': ["pose"],
  '[data-pose-action="from-contact"]': ["pose"],
  '[data-pose-action="close-loop"]': ["pose"],
  '[data-pose-action="seat-spring"]': ["pose"],
  '[data-pose-action="seat-bearing"]': ["pose"],
  '[data-pose-action="spin"]': ["pose"],
  '[data-pose-action="animation-play"]': ["pose"],
  '[data-pose-action="animation-stop"]': ["pose"],
  '[data-pose-action="animation-keep"]': ["pose"],
  '[data-pose-action="animation-save"]': ["pose"],
  '[data-pose-action="animation-library"]': ["pose"],
  "[data-pose-glass]": ["pose"],
  "[data-pose-glow]": ["pose"],
  "[data-pose-deselect]": ["pose"],
  "[data-pose-collisions]": ["pose"],
  "[data-pose-together]": ["pose"],
  "[data-pose-build]": ["pose"],
  "[data-pose-fit]": ["pose"],
  "[data-pose-colour]": ["pose"],
  "#heightAdd": ["prepare", "preview", "gcode"],
  "#volumeBox": ["prepare", "preview", "gcode"],
  "#volumeCylinder": ["prepare", "preview", "gcode"],
  "#volumeSphere": ["prepare", "preview", "gcode"],
  "#objInfill": ["prepare", "preview", "gcode"],
  "#modelToolPattern": ["model"],
  "#modelToolMirror": ["model"],
  "#modelToolShell": ["model"],
  "#modelToolDraft": ["model"],
  "#modelToolScale": ["model"],
  "#modelToolWorkplane": ["model"],
  "#modelToolOrigin": ["model"],
  "#modelToolCheck": ["model"],
  "#modelResetView": ["model"],
  "#modelHistoryOpen": ["model"],
  "#modelApply": ["model"],
  '[data-card="speed"]': ["prepare", "preview"],
  '[data-card="efficiency"]': ["prepare", "preview"],
  '[data-card="toughness"]': ["prepare", "preview"],
  '[data-card="layer"]': ["prepare", "preview"],
  '[data-card="region"]': ["prepare", "preview"],
  "#plateArrange": ["prepare"],
  "#plateDuplicate": ["prepare"],
  '#toolRail [data-tool="move"]': ["prepare"],
  '#toolRail [data-tool="rotate"]': ["prepare"],
  '#toolRail [data-tool="scale"]': ["prepare"],
  '#toolRail [data-tool="pivot"]': ["prepare"],
  "#layflat": ["prepare"],
  "#orientSection": ["prepare"],
  '#toolRail [data-tool="layflat"]': ["prepare"],
  '#toolRail [data-tool="section"]': ["prepare", "preview", "gcode"],
  '#toolRail [data-tool="supports"]': ["preview", "gcode"],
  '#toolRail [data-tool="paint"]': ["preview"],
  '#toolRail [data-tool="calibrate"]': ["prepare"],
  "#machineOpen": ["prepare", "preview", "gcode", "model", "pose"],
  "#machineSettings": ["prepare", "preview", "gcode", "model", "pose"],
  '#toolRail [data-tool="seam"]': ["prepare"],
  '#toolRail [data-tool="reinforce"]': ["prepare"],
  // Undo and Redo run in every stage. The Model buttons are the tooltip targets, and the handler clicks them only in Model.
  "#modelUndo": ["prepare", "preview", "gcode", "model", "pose"],
  "#modelRedo": ["prepare", "preview", "gcode", "model", "pose"],
  '[data-sketch-tool="line"]': ["model"],
  '[data-sketch-tool="rectangle"]': ["model"],
  '[data-sketch-tool="circle"]': ["model"],
  '[data-sketch-tool="arc"]': ["model"],
  '[data-sketch-tool="polygon"]': ["model"],
  '[data-sketch-tool="slot"]': ["model"],
  '[data-sketch-tool="spline"]': ["model"],
  '[data-sketch-tool="trim"]': ["model"],
  '[data-sketch-tool="offset"]': ["model"],
  '[data-sketch-tool="fillet"]': ["model"],
  '[data-sketch-tool="use"]': ["model"],
  '[data-sketch-tool="construction"]': ["model"],
  "[data-sketch-look]": ["model"],
  "[data-sketch-extrude]": ["model"],
  "[data-sketch-revolve]": ["model"],
  "[data-sketch-loft]": ["model"],
  "[data-sketch-sweep]": ["model"],
  "[data-sketch-holes]": ["model"],
  "[data-sketch-ruled]": ["model"],
};
const TARGET_LAYOUTS: Record<string, readonly ("desktop" | "compact")[]> = {
  "#tabPrepare": ["desktop"],
  "#tabPreview": ["desktop"],
  "#tabGcode": ["desktop"],
  "#tabModel": ["desktop"],
  "#tabPose": ["desktop"],
  "#poseViewPresets button:nth-child(1)": ["desktop"],
  "#poseViewPresets button:nth-child(2)": ["desktop"],
  "#poseViewPresets button:nth-child(3)": ["desktop"],
  "[data-pose-move-by='push']": ["desktop"],
  "[data-pose-move-by='place']": ["desktop"],
  '#toolRail [data-pose-tool="select"]': ["desktop"],
  "[data-pose-deselect]": ["desktop"],
  "[data-pose-collisions]": ["desktop"],
  "[data-pose-together]": ["desktop"],
  "[data-pose-build]": ["desktop"],
  "[data-pose-fit]": ["desktop"],
  '#toolRail [data-pose-tool="turn"]': ["desktop"],
  '#toolRail [data-pose-tool="reach"]': ["desktop"],
  '#toolRail [data-pose-tool="joint"]': ["desktop"],
  '#toolRail [data-pose-tool="link"]': ["desktop"],
  "#compactTabs [data-tab=prepare]": ["compact"],
  "#compactTabs [data-tab=preview]": ["compact"],
  "#compactTabs [data-tab=model]": ["compact"],
  "#viewPresets button:nth-child(1)": ["desktop"],
  "#viewPresets button:nth-child(2)": ["desktop"],
  "#viewPresets button:nth-child(3)": ["desktop"],
  "#compactIso": ["compact"],
  "#measureField": ["desktop"],
  "#timing": ["desktop"],
  "#raytraceBtn": ["desktop"],
  "#liveRaytraceBtn": ["desktop"],
  "#export": ["desktop"],
  "#force": ["desktop"],
  "#machineOpen": ["desktop"],
  "#machineSettings": ["desktop"],
  "#modelHistoryOpen": ["compact"],
  "#compactChromeShow": ["compact"],
};
for (const selector of Object.keys(TARGET_STAGES)) {
  if (!(selector in TARGET_LAYOUTS)) TARGET_LAYOUTS[selector] = ["desktop", "compact"];
}
for (const command of COMMANDS) {
  if (!command.target) continue;
  for (const selector of command.target.split(",").map((part) => part.trim())) {
    check(`target ${selector} is in the stage map`, selector in TARGET_STAGES, command.id);
    check(`target ${selector} is in the layout map`, selector in TARGET_LAYOUTS, command.id);
  }
}
const honestChords = [...new Set(COMMANDS.flatMap((command) => command.keys ?? []))];
for (const layout of ["desktop", "compact"] as const) {
  for (const stage of ["prepare", "preview", "gcode", "model", "pose"] as const) {
    for (const sketchOpen of bools) for (const sketchFeature of bools) for (const sketchLoft of bools) for (const brushOn of bools)
      for (const helpOpen of bools) for (const running of bools) for (const typing of bools) {
        const ctx: KeyContext = {
          ...BASE,
          layout,
          stage,
          hasResult: stage === "preview",
          sketchOpen,
          sketchFeature,
          sketchLoft,
          brushOn,
          helpOpen,
          running,
          typing,
        };
        for (const chord of honestChords) {
          const hits = COMMANDS.filter((command) => fires(command, eventFor(chord), ctx));
          if (hits.length > 1) check(`${chord} fires one command`, false, hits.map((command) => command.id).join(",") + ` in ${layout} ${stage}`);
          const hit = hits[0];
          if (!hit?.target) continue;
          const parts = hit.target.split(",").map((part) => part.trim());
          const stages = new Set(parts.flatMap((part) => TARGET_STAGES[part] ?? []));
          check(`${hit.id} stays on screen in ${stage}`, stages.has(stage), chord);
          const shown = parts.some((part) => (TARGET_LAYOUTS[part] ?? []).includes(layout));
          check(`${hit.id} stays on screen in ${layout}`, shown, `${chord} in ${stage}`);
        }
      }
  }
}

const sketchCtx = { stage: "model" as const, sketchOpen: true };
for (const letter of "abcdefghijklmnopqrstuvwxyz") {
  for (const sketchFeature of bools) for (const sketchLoft of bools) {
    const id = press(letter, { ...sketchCtx, sketchFeature, sketchLoft });
    const group = COMMANDS.find((command) => command.id === id)?.group;
    check(`${letter} in a sketch is a sketch command or nothing`, group === undefined || group === "Sketch", id ?? "null");
  }
}
eq("W in a sketch sweeps", press("W", sketchCtx), "sketch-sweep");
eq("Shift+L in a sketch lofts", press("Shift+L", sketchCtx), "sketch-loft");
eq("T in a sketch trims", press("T", sketchCtx), "sketch-trim");
eq("L in a sketch is the line", press("L", sketchCtx), "sketch-line");
eq("R in a sketch is the rectangle", press("R", sketchCtx), "sketch-rect");
eq("S in a loft is smooth", press("S", { ...sketchCtx, sketchFeature: true, sketchLoft: true }), "sketch-smooth");
eq("M cycles the feature", press("M", { ...sketchCtx, sketchFeature: true }), "sketch-mode");
eq("M does nothing with no feature", press("M", sketchCtx), null);
eq("Ctrl+Z undoes the sketch", press("Ctrl+Z", sketchCtx), "sketch-undo");
eq("Ctrl+Z in a sketch field stays in the field", press("Ctrl+Z", { ...sketchCtx, typing: true }), null);
eq("Esc cancels the sketch", press("Esc", sketchCtx), "sketch-escape");
eq("Esc still cancels a running slice while sketching", press("Esc", { ...sketchCtx, running: true }), "cancel-slice");
eq("2 types a size while sketching", press("2", sketchCtx), "sketch-size");
eq("2 in a sketch field stays text", press("2", { ...sketchCtx, typing: true }), null);
eq("4 still opens Preview outside a sketch", press("4"), "tab-preview");
eq("a sketch digit does not switch stage", press("1", sketchCtx), "sketch-size");
eq("Shift+M measures in Model", press("Shift+M", { stage: "model" }), "model-measure");
eq("T, Y and I move the Model camera", ["T", "Y", "I"].map((chord) => press(chord, { stage: "model" })), ["model-view-top", "model-view-front", "model-view-iso"]);
eq("T in a sketch still trims", press("T", sketchCtx), "sketch-trim");
eq("Model scale is labelled Scale solid", COMMANDS.find((command) => command.id === "model-scale")?.label, "Scale solid");
eq("Shift+S in Model scales the solid", press("Shift+S", { stage: "model" }), "model-scale");
eq("X in Model does nothing", press("X", { stage: "model" }), null);
eq("Shift+S in a sketch stays Slot", press("Shift+S", sketchCtx), "sketch-slot");
eq("X in a sketch is the helper line", press("X", sketchCtx), "sketch-construction");
eq("S in Prepare stays Scale", press("S"), "tool-scale");
eq("Shift+P does nothing in Model", press("Shift+P", { stage: "model" }), null);
check("Place is not a Model command", !COMMANDS.some((command) => command.id === "model-place"));
eq("M in Pose is Move", press("M", { stage: "pose" }), "pose-move");
eq("export is labelled Export G-code", COMMANDS.find((command) => command.id === "export")?.label, "Export G-code");
eq(
  "Shift+click names Model and Paint",
  MOUSE_HINTS.filter((hint) => hint.gesture === "Shift+click").map((hint) => hint.label),
  ["Model: add or remove a face or edge", "Paint: a straight line from the last dab"],
);

// A chord that two commands share must belong to screens a person tells apart, and the sheet must say which. ------

const byChord = new Map<string, typeof COMMANDS>();
for (const command of COMMANDS) for (const chord of new Set(command.keys ?? [])) byChord.set(chord, [...(byChord.get(chord) ?? []), command]);
for (const [chord, users] of byChord) {
  for (let a = 0; a < users.length; a++) for (let b = a + 1; b < users.length; b++) {
    const left = users[a]!;
    const right = users[b]!;
    const clash = screensOf(left).filter((screen) => screensOf(right).includes(screen));
    check(`${chord}: ${left.id} and ${right.id} share no screen`, clash.length === 0, clash.join(","));
  }
}

const sheetRows = helpGroups().flatMap((group) => group.entries);
for (const [chord, users] of byChord) {
  const shown = users.filter((command) => command.keys && command.show !== "none");
  if (shown.length < 2) continue;
  const contexts = shown.map((command) => sheetRows.find((row) => row.id === command.id)?.context ?? "");
  check(`${chord}: every row on the sheet names its context`, contexts.every((context) => context !== ""), contexts.join(" | "));
  check(`${chord}: the contexts on the sheet differ`, new Set(contexts).size === contexts.length, contexts.join(" | "));
}
eq("a chord used once has no context", sheetRows.find((row) => row.id === "slice")?.context, undefined);
eq("Smooth loft has its own key", COMMANDS.find((command) => command.id === "sketch-smooth")?.keys, ["S"]);
eq("R in a loft is nothing: Rectangle is a drawing tool", press("R", { ...sketchCtx, sketchFeature: true, sketchLoft: true }), null);
eq("Rectangle is the only R in a sketch", COMMANDS.filter((command) => command.group === "Sketch" && command.keys?.includes("R")).map((command) => command.id), ["sketch-rect"]);
eq("Redo carries its label and a context", sheetRows.find((row) => row.id === "redo"), { id: "redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], label: "Redo", context: "Outside a sketch", keywords: "Ctrl+Shift+Z Ctrl+Y placement settings model again" });
eq("Loft says Sketch beside Shift+L", [sheetRows.find((row) => row.id === "sketch-loft")?.context, sheetRows.find((row) => row.id === "model-chamfer")?.context], ["Sketch", "Model"]);
eq("a stage list names its stages", contextOf({ id: "x", label: "x", group: "x", when: ["prepare", "preview"] }), "Prepare or Preview");
eq("undo works outside a sketch only", [press("Ctrl+Z"), press("Ctrl+Z", sketchCtx)], ["undo", "sketch-undo"]);

// R6: one undo command and one redo command. The stage table says which history each reads. A sketch is not a stage.
eq(
  "undo and redo are one command each",
  [COMMANDS.filter((command) => command.id === "undo").length, COMMANDS.filter((command) => command.id === "redo").length],
  [1, 1],
);
eq(
  "Ctrl+Z and Ctrl+Shift+Z and Ctrl+Y are those two commands",
  [
    COMMANDS.filter((command) => command.keys?.includes("Ctrl+Z")).map((command) => command.id),
    COMMANDS.filter((command) => command.keys?.includes("Ctrl+Shift+Z") || command.keys?.includes("Ctrl+Y")).map((command) => command.id),
  ],
  [
    ["sketch-undo", "undo"],
    ["sketch-redo", "redo"],
  ],
);
eq("stage undo routes Model to the part and every print stage, and Pose, to the plate", STAGE_UNDO, {
  model: "model",
  pose: "plate",
  prepare: "plate",
  preview: "plate",
  gcode: "plate",
});
for (const stage of ["model", "pose", "prepare", "preview", "gcode"] as const) {
  eq(`Ctrl+Z in ${stage} is the one undo command`, press("Ctrl+Z", { stage }), "undo");
  eq(`Ctrl+Shift+Z in ${stage} is the one redo command`, press("Ctrl+Shift+Z", { stage }), "redo");
  eq(`Ctrl+Y in ${stage} is the one redo command`, press("Ctrl+Y", { stage }), "redo");
}
eq("the palette names a known step and leaves an unknown one plain", [undoCommandLabel("Undo", "Fillet"), undoCommandLabel("Redo", "Move"), undoCommandLabel("Undo", null), undoCommandLabel("Undo", "  ")], ["Undo Fillet", "Redo Move", "Undo", "Undo"]);

// The sheet's search and its folded groups. --------------------------------------------------------------------

const groups = helpGroups();
eq("a blank search keeps every group", filterHelp(groups, "  ").length, groups.length);
const lofted = filterHelp(groups, "smooth loft");
check("searching finds Smooth loft first", lofted[0]?.entries[0]?.id === "sketch-smooth", JSON.stringify(lofted.map((group) => group.entries.map((entry) => entry.id))));
check("searching drops groups with no hit", lofted.every((group) => group.entries.length > 0) && lofted.length < groups.length);
eq("searching by chord finds the row", filterHelp(groups, "Ctrl+Shift+Z").flatMap((group) => group.entries.map((entry) => entry.id)).includes("redo"), true);
const previewRows = groups.find((group) => group.group === "Preview")?.entries.length ?? 0;
check("Preview lists keys", previewRows > 0);
eq("searching by group name finds all its rows", filterHelp(groups, "Preview").find((group) => group.group === "Preview")?.entries.length, previewRows);
eq("nonsense finds nothing", filterHelp(groups, "xyzqq"), []);
// Every row on the sheet, help-only commands and mouse gestures included, is found by a word of its label.
const sheet = sheetGroups();
const helpOnly = COMMANDS.filter((command) => command.show === "help" && command.keys);
check("there are help-only commands to find", helpOnly.length > 0);
for (const group of sheet) {
  for (const entry of group.entries) {
    const word = entry.label.split(/[^A-Za-z0-9]+/).filter((w) => w.length >= 3).sort((a, b) => b.length - a.length)[0] ?? entry.label;
    const found = filterHelp(sheet, word).some((g) => g.entries.some((e) => e.id === entry.id));
    check(`sheet search finds "${entry.label}" by "${word}"`, found);
  }
}
check("every mouse hint is listed in a stage group", MOUSE_HINTS.every((hint) => sheet.some((group) => (SHEET_STAGES as readonly string[]).includes(group.group) && group.entries.some((entry) => entry.label === hint.label && entry.keys[0] === hint.gesture))));
check("the sheet has no Mouse heading", sheet.every((group) => group.group !== "Mouse"));
eq("the sheet's groups are the stages", sheet.map((group) => group.group), SHEET_STAGES);
check("help-only commands are not in the palette", helpOnly.every((command) => !paletteCommands().includes(command)));
eq("Prepare opens App and Prepare", groupsForStage("prepare"), ["App", "Prepare"]);
eq("Preview opens App and Preview", groupsForStage("preview"), ["App", "Preview"]);
eq("G-code opens App and G-code", groupsForStage("gcode"), ["App", "G-code"]);
eq("Pose opens App and Pose", groupsForStage("pose"), ["App", "Pose"]);
eq("Model opens App and Model, and App and Sketch inside a sketch", [groupsForStage("model"), groupsForStage("model", true)], [["App", "Model"], ["App", "Sketch"]]);
for (const stage of ["prepare", "preview", "gcode", "model", "pose"] as const) {
  for (const name of groupsForStage(stage, stage === "model")) check(`${stage} opens a real group (${name})`, groups.some((group) => group.group === name));
}

// R3 and R4 (docs/plan-interaction-model.md). I3 owns key changes; I5 and X1 own moves. -----------------------

/** One idea, one key, where that idea already has the same key in each stage. Pose's Move shares Prepare's M (I5). Scale is the only exception. */
const SHARED_IDEAS: { idea: string; key: string; ids: string[] }[] = [
  { idea: "move", key: "M", ids: ["tool-move", "pose-move"] },
  { idea: "rotate", key: "R", ids: ["tool-rotate", "pose-turn"] },
  { idea: "measure", key: "Shift+M", ids: ["measure", "model-measure"] },
  { idea: "top view", key: "T", ids: ["view-top", "model-view-top", "pose-view-top"] },
  { idea: "front view", key: "Y", ids: ["view-front", "model-view-front", "pose-view-front"] },
  { idea: "iso view", key: "I", ids: ["view-iso", "model-view-iso", "pose-view-iso"] },
  { idea: "section", key: "C", ids: ["tool-section"] },
];
for (const row of SHARED_IDEAS) {
  const keys = row.ids.map((id) => COMMANDS.find((command) => command.id === id)?.keys?.[0] ?? "");
  check(`R4 ${row.idea} is ${row.key} in every listed command`, keys.every((key) => key === row.key) && new Set(keys).size === 1, keys.join(","));
}

/** The only approved R4 exception. Any other shared idea still has to be one key, and the screen-clash loop above still fails a real clash. */
const R4_EXCEPTIONS: { note: string; keys: Record<string, string> }[] = [
  { note: "Scale: S in Prepare, Shift+S in Model (D2)", keys: { "tool-scale": "S", "model-scale": "Shift+S" } },
];
eq("the only approved R4 exception", R4_EXCEPTIONS.map((row) => row.note), ["Scale: S in Prepare, Shift+S in Model (D2)"]);
for (const row of R4_EXCEPTIONS) {
  const actual = Object.keys(row.keys).map((id) => [id, COMMANDS.find((command) => command.id === id)?.keys?.[0] ?? ""] as const);
  for (const [id, key] of actual) eq(`R4 ${row.note}: ${id}`, key, row.keys[id]);
  check(`R4 ${row.note} records two keys`, new Set(Object.values(row.keys)).size > 1);
}

/**
 * Actions I2 adds to the palette. No key: I3 owns keys. Each one is listed (show defaults to both).
 * Animation, height ranges, modifiers and object settings are not rail buttons; the markup scan still
 * requires a command target for the buttons that do exist.
 */
const I2_COMMANDS = [
  "model-transition",
  "pose-animation-play",
  "pose-animation-stop",
  "pose-animation-keep",
  "pose-animation-save",
  "pose-animation-library",
  "add-height-range",
  "add-modifier-box",
  "add-modifier-cylinder",
  "add-modifier-sphere",
  "object-settings",
  "preview-color-by",
  "preview-features",
  "preview-bed",
];
for (const id of I2_COMMANDS) {
  const command = COMMANDS.find((row) => row.id === id);
  check(`I2 ${id} is a palette command`, !!command && paletteCommands().includes(command));
  check(`I2 ${id} has no key`, !!command && !command.keys?.length);
}

interface Control {
  where: string;
  id: string;
  tool: string;
  pose: string;
  mode: string;
  fly: string;
  file: string;
  label: string;
}

function attr(tag: string, name: string): string {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match?.[1] ?? "";
}

/** A command target names this control: its id, or the data attribute the rail sets. */
function targetCovers(control: Control): boolean {
  return COMMANDS.some((command) => (command.target ?? "").split(",").some((part) => {
    const selector = part.trim();
    if (control.id && new RegExp(`#${control.id}(?![\\w-])`).test(selector)) return true;
    if (control.tool && selector.includes(`[data-tool="${control.tool}"]`)) return true;
    if (control.pose && selector.includes(`[data-pose-tool="${control.pose}"]`)) return true;
    if (control.mode && selector.includes(`[data-mode="${control.mode}"]`)) return true;
    if (control.fly && selector.includes(`[data-fly="${control.fly}"]`)) return true;
    return false;
  }));
}

/** Commands reached by a runCommand case rather than a target click. */
const BY_ID: Record<string, string> = {
  exportModel: "export-model",
  calibrateOpen: "calibrate",
  machineOpen: "printer-edit",
  machineSettings: "machine-settings",
  force: "force-slice",
  modelMenuParameters: "model-parameters",
  modelMenuPlugins: "model-plugins",
  modelMenuAutoRibs: "model-auto-ribs",
  modelMenuStress: "model-stress",
  modelMenuSplitPrint: "model-split-print",
  modelToolCheck: "model-check",
};
const BY_FILE: Record<string, string> = {
  new: "new-project",
  open: "open",
  add: "add-to-plate",
  save: "save-project",
};

/**
 * Not an I2 gap. The STEP button is a second home for Export (X1). The Features caret only opens that menu.
 * Sample files are choices of the Samples command. Tandem is the bridge menu, outside this milestone.
 */
const LATER = new Set(["modelStep", "modelFeatureMore"]);

function covered(control: Control): boolean {
  if (LATER.has(control.id)) return true;
  const linked = BY_ID[control.id] || BY_FILE[control.file];
  if (linked && COMMANDS.some((command) => command.id === linked)) return true;
  return targetCovers(control);
}

function buttonTag(tag: string, label: string, where: string): Control {
  return {
    where,
    id: attr(tag, "id"),
    tool: attr(tag, "data-tool"),
    pose: attr(tag, "data-pose-tool"),
    mode: attr(tag, "data-mode"),
    fly: attr(tag, "data-fly"),
    file: attr(tag, "data-file-action"),
    label: label.trim(),
  };
}

const modelMarkup = readFileSync(new URL("../app/model/markup.ts", import.meta.url), "utf8");
const appMarkup = readFileSync(new URL("../app/markup.ts", import.meta.url), "utf8");
const chromeSource = readFileSync(new URL("./chrome.ts", import.meta.url), "utf8");
const poseSource = readFileSync(new URL("../app/pose.ts", import.meta.url), "utf8");
const overridesSource = readFileSync(new URL("./overrides-panel.ts", import.meta.url), "utf8");

const controls: Control[] = [];
for (const match of modelMarkup.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
  const tag = match[1] ?? "";
  const control = buttonTag(tag, match[2] ?? "", "model rail");
  const rail = /\bclass="[^"]*\bmodel-tool\b/.test(tag) || control.id === "modelLookOpen" || /\brole="menuitem"/.test(tag);
  if (rail) controls.push(control);
}
for (const match of appMarkup.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
  const tag = match[1] ?? "";
  if (/\bdata-sample=/.test(tag)) continue;
  const id = attr(tag, "id");
  const printers = id === "machineOpen" || id === "machineSettings";
  const control = buttonTag(tag, match[2] ?? "", printers ? "printers menu" : "file menu");
  if (control.file || control.id === "exportModel" || printers || control.id === "force") controls.push(control);
}
for (const match of chromeSource.matchAll(/toolButton\(\s*"([^"]+)"/g)) {
  const tool = match[1]!;
  const id = tool === "rulers" ? "measureField" : tool === "measure-points" ? "measurePoints" : tool === "dock" ? "leftToggle" : "";
  controls.push({ where: "prepare rail", id, tool, pose: "", mode: "", fly: "", file: "", label: tool });
}
for (const match of chromeSource.matchAll(/flyButton\(\s*"([^"]+)"/g)) {
  const fly = match[1]!;
  controls.push({ where: "preview flyout", id: "", tool: `fly-${fly}`, pose: "", mode: "", fly, file: "", label: fly });
}
check("the preview rail still builds 2D, split and 3D", /\["flat", "split", "solid"\] as const/.test(chromeSource));
for (const mode of ["flat", "split", "solid"]) {
  controls.push({ where: "preview rail", id: "", tool: `view-${mode}`, pose: "", mode, fly: "", file: "", label: mode });
}
check("the pose rail still builds its six tools", /\["move", Move3d/.test(chromeSource) && /\["link", Waypoints/.test(chromeSource));
for (const pose of ["move", "select", "turn", "reach", "joint", "link"]) {
  controls.push({ where: "pose rail", id: "", tool: `pose-${pose}`, pose, mode: "", fly: "", file: "", label: pose });
}

const missing = controls.filter((control) => !covered(control));
check(
  "R3 every rail tool and menu entry has a command",
  missing.length === 0,
  missing.map((control) => `${control.where} ${control.label || control.tool || control.id}`).join("; "),
);

const closeLoop = COMMANDS.find((command) => command.id === "pose-close-loop");
check("pose-close-loop is Close loop, in Tools, in Pose, with no key", !!closeLoop && closeLoop.label === "Close loop" && closeLoop.group === "Tools" && JSON.stringify(closeLoop.when) === JSON.stringify(["pose"]) && !closeLoop.keys?.length);
check("pose-close-loop targets the Joint tool's Close loop button", closeLoop?.target === '[data-pose-action="close-loop"]');

const seatSpringCmd = COMMANDS.find((command) => command.id === "pose-seat-spring");
check("pose-seat-spring is Seat spring, in Tools, in Pose, with no key", !!seatSpringCmd && seatSpringCmd.label === "Seat spring" && seatSpringCmd.group === "Tools" && JSON.stringify(seatSpringCmd.when) === JSON.stringify(["pose"]) && !seatSpringCmd.keys?.length);
check("pose-seat-spring targets the Seat spring button", seatSpringCmd?.target === '[data-pose-action="seat-spring"]');
check("pose still builds seat-spring", poseSource.includes(`"seat-spring"`));

const seatBearingCmd = COMMANDS.find((command) => command.id === "pose-seat-bearing");
check("pose-seat-bearing is Seat bearing, in Tools, in Pose, with no key", !!seatBearingCmd && seatBearingCmd.label === "Seat bearing" && seatBearingCmd.group === "Tools" && JSON.stringify(seatBearingCmd.when) === JSON.stringify(["pose"]) && !seatBearingCmd.keys?.length);
check("pose-seat-bearing targets the Seat bearing button", seatBearingCmd?.target === '[data-pose-action="seat-bearing"]');
check("pose still builds seat-bearing", poseSource.includes(`"seat-bearing"`));

const spinCmd = COMMANDS.find((command) => command.id === "pose-spin");
check("pose-spin is Spin, in Tools, in Pose, with no key", !!spinCmd && spinCmd.label === "Spin" && spinCmd.group === "Tools" && JSON.stringify(spinCmd.when) === JSON.stringify(["pose"]) && !spinCmd.keys?.length);
check("pose-spin targets the Spin button", spinCmd?.target === '[data-pose-action="spin"]');
check("pose still builds spin", poseSource.includes(`"spin"`));

const plantCommand = COMMANDS.find((command) => command.id === "pose-plant");
check("pose-plant is Plant, in Tools, in Pose, with no key", !!plantCommand && plantCommand.label === "Plant" && plantCommand.group === "Tools" && JSON.stringify(plantCommand.when) === JSON.stringify(["pose"]) && !plantCommand.keys?.length);
check("pose-plant targets the Reach panel's Plant button", plantCommand?.target === '[data-pose-action="plant"]');

const fromContact = COMMANDS.find((command) => command.id === "pose-from-contact");
check("pose-from-contact is From contact, in Tools, in Pose, with no key", !!fromContact && fromContact.label === "From contact" && fromContact.group === "Tools" && JSON.stringify(fromContact.when) === JSON.stringify(["pose"]) && !fromContact.keys?.length);
check("pose-from-contact targets the Joint panel's From contact button", fromContact?.target === '[data-pose-action="from-contact"]');
check("pose still builds from-contact", poseSource.includes(`"from-contact"`));

const animationActions = ["animation-play", "animation-stop", "animation-keep", "animation-save", "animation-library"];
check("pose still builds close-loop", poseSource.includes(`"close-loop"`));
for (const action of animationActions) {
  check(`pose still builds ${action}`, poseSource.includes(`"${action}"`));
  check(`R3 ${action} has a command`, targetCovers({ where: "pose", id: "", tool: "", pose: "", mode: "", fly: "", file: "", label: action }) || COMMANDS.some((command) => (command.target ?? "").includes(`[data-pose-action="${action}"]`)));
}
for (const id of ["heightAdd", "volumeBox", "volumeCylinder", "volumeSphere"]) {
  check(`overrides still build #${id}`, overridesSource.includes(`"${id}"`));
  check(`R3 #${id} has a command`, COMMANDS.some((command) => (command.target ?? "").split(",").some((part) => new RegExp(`#${id}(?![\\w-])`).test(part))));
}
check("Samples is one command for the sample files", COMMANDS.some((command) => command.id === "samples"));

const calibrate = COMMANDS.find((command) => command.id === "calibrate");
check("I6 calibrate is a Prepare command", calibrate?.when === "prepare" && calibrate.group === "Prepare");
check("I6 calibrate has no key", !calibrate?.keys?.length);
check("I6 calibrate targets the Prepare rail", (calibrate?.target ?? "").includes('[data-tool="calibrate"]'));
check("I6 Calibrate is on the Prepare rail in the markup check", controls.some((control) => control.tool === "calibrate"));
check("I6 Printers menu entries are in the markup check", ["machineOpen", "machineSettings"].every((id) => controls.some((control) => control.id === id && control.where === "printers menu")));
check("I6 File menu no longer holds Calibrate or Printers", !appMarkup.includes("calibrateOpen") && appMarkup.indexOf('id="fileMenu"') < appMarkup.indexOf('id="printersMenu"') && appMarkup.indexOf('id="printersMenu"') < appMarkup.indexOf('id="printerChip"'));

if (failed) {
  console.error(`${failed} failed`);
  throw new Error(`${failed} failed`);
}
console.log("commands: registry, key map, fuzzy, R3 and R4 ok");
