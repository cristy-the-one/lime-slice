/**
 * The one list of commands. The palette, the shortcut sheet, button tooltips and the keyboard dispatcher
 * (`keys.ts`) all read it. A command runs by its case in `runCommand` (`palette.ts`), else by clicking `target`.
 */
export type KeyScope =
  | "always"
  | "help"
  | "prepare"
  | "objects"
  | "preview"
  | "running"
  | "searching"
  | "brush"
  | "find"
  | "model"
  | "sketch"
  | "sketch-feature"
  | "sketch-draw"
  | "sketch-loft"
  | "workspace"
  | "model-any"
  | "model-prepare";

export type StageName = "prepare" | "preview" | "gcode" | "model" | "pose";

/**
 * Which history Ctrl+Z and Ctrl+Shift+Z (and Ctrl+Y) read. One command each; this table is the routing.
 * An open sketch is not a stage: `sketch-undo` and `sketch-redo` keep the key there, as they do today.
 * Pose's design-space steps are plate steps, so Pose reads the same plate history Prepare, Preview and G-code do.
 */
export const STAGE_UNDO: Record<StageName, "model" | "plate"> = {
  model: "model",
  pose: "plate",
  prepare: "plate",
  preview: "plate",
  gcode: "plate",
};

/** The palette row: "Undo" alone, or "Undo Fillet" when the next step's name is known. */
export function undoCommandLabel(label: string, name: string | null | undefined): string {
  const trimmed = name?.replace(/\s+/g, " ").trim() ?? "";
  return trimmed ? `${label} ${trimmed}` : label;
}

export interface CommandSpec {
  id: string;
  label: string;
  group: string;
  /** Chords in the sheet's own spelling: "Ctrl+Shift+Z", "Shift+1", "Esc", "↑", "PgUp", "Del". The first is shown in tooltips and palette rows. */
  keys?: string[];
  /** A named scope, or the stages whose button is on screen. Default "always" (the shortcut sheet is closed). */
  when?: KeyScope | readonly StageName[];
  /** Layouts where a target is on screen. Default both. A key does not fire where every target is hidden. */
  layouts?: readonly ("desktop" | "compact")[];
  /** Fires while a text field has focus. */
  typing?: boolean;
  /** Fires on key auto-repeat. */
  repeat?: boolean;
  /** Selector of the button this command mirrors. A keyed command shows its first chord in that button's tooltip. */
  target?: string;
  /** Where the command is listed. Default "both". */
  show?: "both" | "help" | "none";
  keywords?: string;
}

export const COMMANDS: CommandSpec[] = [
  { id: "palette", label: "Command palette", group: "Window", keys: ["Ctrl+K"], typing: true, keywords: "search commands" },
  { id: "help", label: "Shortcut sheet", group: "Window", keys: ["?"], keywords: "help keys" },
  { id: "help-close", label: "Close shortcut sheet", group: "Window", keys: ["Esc"], when: "help", typing: true, show: "none" },
  // ? is a character the sheet's search box takes, so it closes the sheet only outside a field.
  { id: "help-close-key", label: "Close shortcut sheet", group: "Window", keys: ["?"], when: "help", show: "none" },
  { id: "panel-left", label: "Toggle settings panel", group: "Window", keys: ["Ctrl+B"], target: "#leftToggle", keywords: "left collapse dock model" },
  { id: "panel-right", label: "Toggle results panel", group: "Window", keys: ["Ctrl+Alt+B"], target: "#timing", layouts: ["desktop"], keywords: "right collapse estimate dock inspect" },
  { id: "restore-hidden", label: "Show hidden controls", group: "Window", keys: ["Ctrl+."], target: "#contextBarRestore, #compactChromeShow", keywords: "selection bar chrome phone show controls" },
  { id: "issues", label: "Show issues", group: "Window", target: "#issues > summary", keywords: "warnings errors problems supports overhang" },
  { id: "printer-pick", label: "Printer, filament and nozzle", group: "Printers", keywords: "machine chip change menu" },
  { id: "printer-edit", label: "Edit printer", group: "Printers", target: "#machineOpen", keywords: "printers and filaments machine library edit bed flow advance" },
  { id: "machine-settings", label: "Machine settings", group: "Printers", keywords: "printer details bed firmware gcode limits" },
  { id: "new-project", label: "New project", group: "File", keys: ["Ctrl+N"], typing: true, keywords: "untitled blank document" },
  { id: "open", label: "Open mesh or project", group: "File", keys: ["Ctrl+O"], typing: true, keywords: "lime file stl 3mf step skp sketchup" },
  { id: "add-to-plate", label: "Add to plate", group: "File", keys: ["Ctrl+Shift+O"], typing: true, keywords: "append import another object part stl 3mf step skp sketchup several multiple" },
  { id: "save-project", label: "Save project", group: "File", keys: ["Ctrl+S"], typing: true, keywords: "lime file" },
  { id: "samples", label: "Samples", group: "File", keywords: "cube hull example" },
  { id: "calibrate", label: "Calibrate", group: "Prepare", when: "prepare", target: '#toolRail [data-tool="calibrate"]', keywords: "pressure advance flow temperature retraction tower test" },
  { id: "export-model", label: "Export…", group: "File", keys: ["Ctrl+Shift+E"], typing: true, keywords: "save step stl 3mf obj gltf glb plate assembly part file" },
  { id: "export-part", label: "Export part…", group: "File", keywords: "save step stl 3mf obj gltf glb selected part" },
  { id: "export-assembly", label: "Export assembly…", group: "File", keywords: "save step pose assembly gltf" },
  { id: "export-plate", label: "Export plate…", group: "File", keywords: "save 3mf stl plate bed layout assembled print" },
  { id: "raytrace-render", label: "Raytrace…", group: "View", keys: ["Ctrl+Shift+R"], typing: true, layouts: ["desktop"], target: "#raytraceModel, #raytraceBtn", keywords: "cycles eevee raytrace path trace render gpu cuda rtx" },
  { id: "raytrace-live", label: "Live RT", group: "View", layouts: ["desktop"], target: "#liveRaytraceBtn", keywords: "pose raytrace viewport toggle live render" },
  { id: "slice", label: "Slice", group: "Slice", keys: ["Ctrl+Enter"], typing: true, target: "#slice", keywords: "plan show result re-slice" },
  { id: "force-slice", label: "Force re-slice", group: "Slice", keys: ["Ctrl+Shift+Enter"], typing: true, target: "#force", layouts: ["desktop"], keywords: "recompute cache" },
  { id: "cancel-slice", label: "Cancel slice", group: "Slice", keys: ["Esc"], when: "running", typing: true, target: "#cancel", keywords: "stop abort" },
  { id: "export", label: "Export G-code", group: "Slice", keys: ["Ctrl+E"], target: "#export", layouts: ["desktop"], keywords: "save download" },
  { id: "slice-at-once", label: "Slice at once after each change", group: "Slice", keys: ["Alt+Enter"], when: "workspace", typing: true, keywords: "auto-slice automatic fast quick eager live supports paint feedback" },
  { id: "send-printer", label: "Send to printer", group: "Slice", keywords: "prusa link upload gcode host" },
  { id: "tab-model", label: "Model", group: "View", keys: ["1"], when: "workspace", target: "#tabModel, #compactTabs [data-tab=model]", keywords: "tab solid face edge measure" },
  { id: "tab-pose", label: "Pose", group: "View", keys: ["2"], when: "workspace", target: "#tabPose", layouts: ["desktop"], keywords: "tab joints assembly posture" },
  { id: "tab-prepare", label: "Prepare", group: "View", keys: ["3"], when: "workspace", target: "#tabPrepare, #compactTabs [data-tab=prepare]", keywords: "tab mesh stage" },
  { id: "tab-preview", label: "Preview", group: "View", keys: ["4"], when: "workspace", target: "#tabPreview, #compactTabs [data-tab=preview]", keywords: "tab toolpath stage" },
  { id: "tab-gcode", label: "G-code", group: "View", keys: ["5"], when: "workspace", target: "#tabGcode", layouts: ["desktop"], keywords: "tab gcode stage" },
  { id: "view-cycle", label: "Cycle 2D, split, 3D", group: "View", keys: ["V"], when: "preview", keywords: "preview mode flat solid" },
  { id: "view-2d", label: "2D preview", group: "View", target: '[data-mode="flat"]', keywords: "flat" },
  { id: "view-split", label: "Split preview", group: "View", target: '[data-mode="split"]' },
  { id: "view-3d", label: "3D preview", group: "View", target: '[data-mode="solid"]', keywords: "solid" },
  { id: "preview-color-by", label: "Color by", group: "View", target: '[data-fly="flyColor"]', keywords: "colour feature weight speed stress" },
  { id: "preview-features", label: "Features shown", group: "View", target: '[data-fly="flyFeatures"]', keywords: "legend layers" },
  { id: "preview-as-printed", label: "As printed", group: "View", keys: ["P"], when: "preview", keywords: "every bead all layers full gcode g-code infill inside solid shade light toothpaste render" },
  { id: "preview-bed", label: "Bed opacity", group: "View", target: '[data-fly="flyBed"]', keywords: "plate bed" },
  { id: "model-view-top", label: "Top view", group: "View", keys: ["T"], when: "model", keywords: "camera model" },
  { id: "view-top", label: "Top view", group: "View", keys: ["T"], when: ["prepare"], target: "#viewPresets button:nth-child(1)", layouts: ["desktop"], keywords: "camera prepare" },
  { id: "model-view-front", label: "Front view", group: "View", keys: ["Y"], when: "model", keywords: "camera model" },
  { id: "view-front", label: "Front view", group: "View", keys: ["Y"], when: ["prepare"], target: "#viewPresets button:nth-child(2)", layouts: ["desktop"], keywords: "camera prepare" },
  { id: "model-view-iso", label: "Iso view", group: "View", keys: ["I"], when: "model", keywords: "camera model isometric" },
  { id: "view-iso", label: "Iso view", group: "View", keys: ["I"], when: ["prepare"], target: "#viewPresets button:nth-child(3), #compactIso", keywords: "camera prepare isometric" },
  { id: "pose-view-top", label: "Top view", group: "View", keys: ["T"], when: ["pose"], target: "#poseViewPresets button:nth-child(1)", layouts: ["desktop"], keywords: "camera pose" },
  { id: "pose-view-front", label: "Front view", group: "View", keys: ["Y"], when: ["pose"], target: "#poseViewPresets button:nth-child(2)", layouts: ["desktop"], keywords: "camera pose" },
  { id: "pose-view-iso", label: "Iso view", group: "View", keys: ["I"], when: ["pose"], target: "#poseViewPresets button:nth-child(3)", layouts: ["desktop"], keywords: "camera pose isometric" },
  { id: "model-measure", label: "Measure", group: "View", keys: ["Shift+M"], when: "model", target: "#modelToolMeasure", keywords: "ruler distance model" },
  { id: "measure", label: "Measure", group: "View", keys: ["Shift+M"], when: ["prepare", "preview", "gcode"], target: "#measureField", layouts: ["desktop"], keywords: "ruler size dimensions scale bar millimetres" },
  { id: "measure-points", label: "Measure between points", group: "View", when: ["prepare"], target: "#measurePoints", keywords: "distance two points snap" },
  { id: "model-open-mesh", label: "Open in Model", group: "Model", target: "#modelEmptyOpenMesh", keywords: "sew mesh stl sketchup skp solid sheet faces brep convert edit" },
  { id: "model-new", label: "New solid", group: "Model", keys: ["Shift+N"], when: "model", target: "#modelToolNew", keywords: "create primitive box cylinder sphere cone torus wedge polygon hexagon tube spring bearing 608 ball roller needle NU HK empty" },
  { id: "model-face", label: "Pick faces", group: "Model", keys: ["Q"], when: "model", target: "#modelPickFace", keywords: "select face" },
  { id: "model-edge", label: "Pick edges", group: "Model", keys: ["W"], when: "model", target: "#modelPickEdge", keywords: "select edge" },
  { id: "model-face-pull", label: "Face drag: Pull", group: "Model", when: "model", target: "#modelFacePull", keywords: "push pull face mode" },
  { id: "model-face-turn", label: "Face drag: Turn", group: "Model", when: "model", target: "#modelFaceTurn", keywords: "rotate tilt slope face angle mode" },
  { id: "model-face-move", label: "Face drag: Move", group: "Model", when: "model", target: "#modelFaceMove", keywords: "move hole pocket boss place mode" },
  { id: "model-edge-move", label: "Edge drag: Move", group: "Model", when: "model", target: "#modelEdgeMove", keywords: "pull edge tilt face mode" },
  { id: "model-edge-tilt", label: "Edge drag: Tilt", group: "Model", when: "model", target: "#modelEdgeTilt", keywords: "pull end of edge slope lean corner mode" },
  { id: "model-edge-fillet", label: "Edge drag: Fillet", group: "Model", when: "model", target: "#modelEdgeFillet", keywords: "pull edge round mode" },
  { id: "model-edge-chamfer", label: "Edge drag: Chamfer", group: "Model", when: "model", target: "#modelEdgeChamfer", keywords: "pull edge bevel mode" },
  { id: "model-boolean", label: "Boolean", group: "Model", keys: ["G"], when: "model", target: "#modelToolBoolean", keywords: "fuse cut intersect box cylinder sphere cone torus wedge polygon tube" },
  { id: "model-join", label: "Boolean with another object", group: "Model", keys: ["Shift+G"], when: "model", keywords: "fuse cut intersect join combine object part piece split import tool" },
  { id: "model-split", label: "Split with a plane", group: "Model", keys: ["D"], when: "model", target: "#modelToolSplit", keywords: "plane" },
  // --- P1: Push/Pull takes P, which Split had. Split is D. P is also the gesture when no model tool is open. ---
  { id: "model-pushpull", label: "Push/Pull", group: "Model", keys: ["P"], when: "model", target: "#modelToolPull", keywords: "push pull face extrude offset move faces" },
  // --- S2 sketch --- S in Model is Sketch. S in Prepare is still Scale. ---
  { id: "model-sketch", label: "Sketch", group: "Model", keys: ["S"], when: "model", target: "#modelToolSketch", keywords: "line rectangle circle arc polygon slot spline trim offset fillet construction use plane draw" },
  { id: "model-parallels", label: "Add matching parallels", group: "Model", keys: ["Shift+W"], when: "model", target: "#modelEdgesParallel", keywords: "fillet chamfer equal length straight edges" },
  { id: "model-fillet", label: "Fillet", group: "Model", keys: ["L"], when: "model", target: "#modelToolFillet", keywords: "round edge" },
  { id: "model-chamfer", label: "Chamfer", group: "Model", keys: ["Shift+L"], when: "model", target: "#modelToolChamfer", keywords: "bevel edge" },
  { id: "model-hole", label: "Hole", group: "Model", keys: ["H"], when: "model", target: "#modelToolHole", keywords: "drill" },
  { id: "model-features", label: "Features", group: "Model", when: "model", target: '#modelToolFeatures, #modelFeatureMenu [data-tool="pocket"]', keywords: "pocket boss texture array ribs text" },
  // --- A4 pattern and mirror. No shortcut: P is Push/Pull, H is Hole. Shift+P is free (design-space move is Pose's M). ---
  { id: "model-pattern", label: "Pattern", group: "Model", when: "model", target: "#modelToolPattern", keywords: "repeat linear polar path copy steps" },
  { id: "model-mirror", label: "Mirror", group: "Model", when: "model", target: "#modelToolMirror", keywords: "reflect flip plane" },
  // --- A2 shell ---
  { id: "model-shell", label: "Shell", group: "Model", when: "model", target: "#modelToolShell", keywords: "hollow wall thickness open face" },
  // --- Draft on picked faces. No key, as Shell: the free letters belong to no scheme a draft fits.
  { id: "model-draft", label: "Draft", group: "Model", when: "model", target: "#modelToolDraft", keywords: "taper tilt wall angle mould mold release pull" },
  // --- D2: Shift+S. Inside a sketch Shift+S stays Slot, and X is free in Model. Shift+P is free: design-space move is Pose's M. ---
  { id: "model-scale", label: "Scale solid", group: "Model", keys: ["Shift+S"], when: "model", target: "#modelToolScale", keywords: "factor" },
  { id: "model-workplane", label: "Workplane", group: "Model", keys: ["Shift+U"], when: "model", target: "#modelToolWorkplane", keywords: "uvw local frame datum face bed origin sketch plane xy xz yz flip" },
  // --- docs/plan-kicad-parts.md D7. No key: a rare act, and every letter near it is taken.
  { id: "model-set-origin", label: "Set origin", group: "Model", when: "model", target: "#modelToolOrigin", keywords: "origin frame zero datum move turn part frame kicad step export axes" },
  // Check's list is in Prepare. Shift+K opens it from Model and from Prepare. K in Prepare stays Paint seam.
  { id: "model-check", label: "Check", group: "Tools", keys: ["Shift+K"], when: "model-prepare", keywords: "overhang ceiling island thin wall fit printability kicad footprint pads" },
  { id: "model-view", label: "View", group: "Model", when: "model", target: "#modelLookOpen", keywords: "section colour color bed look" },
  { id: "model-reset-view", label: "Reset view", group: "Model", keys: ["Home"], when: "model", target: "#modelResetView", keywords: "frame zoom fit camera" },
  { id: "model-frame-all", label: "Frame every object", group: "Model", keys: ["Shift+Home"], when: "model", keywords: "reset view zoom fit camera all" },
  { id: "model-history", label: "Model history", group: "Model", keys: ["Shift+H"], when: "model", target: "#modelHistoryOpen, #modelHistoryToggle", keywords: "steps tree branch undo jump rename" },
  // --- Organic surfaces S1: surface inspection. Alt letters match the physical key (ev.code), so macOS Option+Z,
  // which types "Ω", works too. In a sketch as well: the chords belong to no sketch tool.
  { id: "model-zebra", label: "Zebra stripes", group: "Model", keys: ["Alt+Z"], when: "model-any", keywords: "reflection continuity g1 g2 smooth shading inspect" },
  { id: "model-curvature", label: "Curvature shading", group: "Model", keys: ["Alt+C"], when: "model-any", keywords: "heatmap bend radius surface shading inspect" },
  { id: "model-isoparms", label: "Surface grid (isoparms)", group: "Model", keys: ["Alt+I"], when: "model-any", keywords: "isoparametric uv lines nurbs surface inspect" },
  { id: "model-parameters", label: "Parameters", group: "Model", keys: ["Ctrl+Alt+P"], when: "model-any", typing: true, keywords: "expression variable wall height rebuild" },
  // --- Plugins (D13): the Features menu's card, and Ctrl+Alt+L.
  { id: "model-plugins", label: "Plugins", group: "Model", keys: ["Ctrl+Alt+L"], when: "model", keywords: "plugin recipe library preset run lust apply preview" },
  // --- Auto ribs: the Features menu card next to Stress. No key.
  { id: "model-auto-ribs", label: "Auto ribs", group: "Model", when: "model", keywords: "rib ribs stiffen reinforce wall floppy cover stiffness" },
  { id: "model-stress", label: "Stress", group: "Model", when: "model", keywords: "stress fem load fixture safety" },
  // --- Split to print (D10): the Features menu's card. No key, so the ? sheet leaves it out; the rail's Split keeps D.
  { id: "model-split-print", label: "Split to print", group: "Model", when: "model", keywords: "split cut connector peg dowel bed resin export" },
  { id: "model-boss", label: "Boss", group: "Model", when: "model", target: '#modelFeatureMenu [data-tool="boss"]', keywords: "feature extrude" },
  { id: "model-texture", label: "Texture", group: "Model", when: "model", target: '#modelFeatureMenu [data-tool="texture"]', keywords: "feature" },
  { id: "model-array", label: "Array", group: "Model", when: "model", target: '#modelFeatureMenu [data-tool="array"]', keywords: "feature" },
  { id: "model-ribs", label: "Ribs", group: "Model", when: "model", target: '#modelFeatureMenu [data-tool="ribs"]', keywords: "feature" },
  { id: "model-text", label: "Text", group: "Model", when: "model", target: '#modelFeatureMenu [data-tool="text"]', keywords: "feature lettering" },
  { id: "model-patch", label: "Patch", group: "Model", when: "model", target: '#modelToolPatch, #modelFeatureMenu [data-tool="patch"]', keywords: "fill opening sheet" },
  { id: "model-blend", label: "Blend", group: "Model", when: "model", target: '#modelToolBlend, #modelFeatureMenu [data-tool="blend"]', keywords: "bridge edges sheet" },
  { id: "model-nurbs", label: "NURBS", group: "Model", when: "model", target: '#modelToolNurbs, #modelFeatureMenu [data-tool="sculpt"]', keywords: "sculpt surface poles" },
  { id: "model-transition", label: "Print transition", group: "Model", when: "model", target: "#modelMenuTransition", keywords: "wedge gusset belt lip corner" },
  { id: "model-delete-face", label: "Delete face", group: "Model", keys: ["Del", "Backspace"], when: "model", keywords: "remove fill hole pocket boss round fillet chamfer slot defeature clean heal" },
  { id: "model-move-edge", label: "Move edge", group: "Model", when: "model", keywords: "drag tilt face slant taper corner direct" },
  { id: "model-edit-step", label: "Edit step", group: "Model", keys: ["Shift+E"], when: "model", keywords: "history change numbers parameters size radius update fork" },
  { id: "model-apply", label: "Apply model edit", group: "Model", keys: ["Enter"], when: "model", target: "#modelApply", keywords: "confirm" },
  { id: "model-escape", label: "Cancel model tool or clear selection", group: "Model", keys: ["Esc"], when: "model", typing: true, keywords: "clear deselect" },
  // --- R3-02. The sketch card's keys. Local code still does the work, through runSketchKey. ---
  { id: "sketch-line", label: "Line", group: "Sketch", keys: ["L"], when: "sketch", show: "help", target: '[data-sketch-tool="line"]' },
  { id: "sketch-rect", label: "Rectangle", group: "Sketch", keys: ["R"], when: "sketch-draw", show: "help", target: '[data-sketch-tool="rectangle"]' },
  { id: "sketch-circle", label: "Circle", group: "Sketch", keys: ["C"], when: "sketch", show: "help", target: '[data-sketch-tool="circle"]' },
  { id: "sketch-arc", label: "Arc", group: "Sketch", keys: ["A"], when: "sketch", show: "help", target: '[data-sketch-tool="arc"]' },
  { id: "sketch-tangent", label: "Tangent arc", group: "Sketch", keys: ["Shift+A"], when: "sketch", show: "help", target: '[data-sketch-tool="arc"]' },
  { id: "sketch-polygon", label: "Polygon", group: "Sketch", keys: ["N"], when: "sketch", show: "help", target: '[data-sketch-tool="polygon"]' },
  { id: "sketch-slot", label: "Slot", group: "Sketch", keys: ["Shift+S"], when: "sketch", show: "help", target: '[data-sketch-tool="slot"]' },
  { id: "sketch-spline", label: "Spline", group: "Sketch", keys: ["B"], when: "sketch", show: "help", target: '[data-sketch-tool="spline"]' },
  { id: "sketch-trim", label: "Trim", group: "Sketch", keys: ["T"], when: "sketch", show: "help", target: '[data-sketch-tool="trim"]' },
  { id: "sketch-offset", label: "Offset", group: "Sketch", keys: ["F"], when: "sketch", show: "help", target: '[data-sketch-tool="offset"]' },
  { id: "sketch-fillet", label: "Fillet corner", group: "Sketch", keys: ["G"], when: "sketch", show: "help", target: '[data-sketch-tool="fillet"]' },
  // --- Sketch for people C1 and U1: the labels say what the tools do; the ids, keys and tool values are unchanged.
  { id: "sketch-use", label: "Copy edge", group: "Sketch", keys: ["U"], when: "sketch", show: "help", target: '[data-sketch-tool="use"]', keywords: "use project reference edge outline face" },
  { id: "sketch-construction", label: "Helper line", group: "Sketch", keys: ["X"], when: "sketch", show: "help", target: '[data-sketch-tool="construction"]', keywords: "construction guide axis symmetry" },
  { id: "sketch-helper-line", label: "Draw helper lines", group: "Sketch", keys: ["Shift+X"], when: "sketch", show: "help", target: '[data-sketch-tool="construction"]', keywords: "construction line guide axis" },
  { id: "sketch-look", label: "Look around", group: "Sketch", keys: ["O"], when: "sketch", show: "help", target: "[data-sketch-look]" },
  { id: "sketch-extrude", label: "Extrude", group: "Sketch", keys: ["E"], when: "sketch", show: "help", target: "[data-sketch-extrude]" },
  { id: "sketch-revolve", label: "Revolve", group: "Sketch", keys: ["V"], when: "sketch", show: "help", target: "[data-sketch-revolve]" },
  { id: "sketch-loft", label: "Loft", group: "Sketch", keys: ["Shift+L"], when: "sketch", show: "help", target: "[data-sketch-loft]" },
  { id: "sketch-sweep", label: "Sweep", group: "Sketch", keys: ["W"], when: "sketch", show: "help", target: "[data-sketch-sweep]" },
  { id: "sketch-holes", label: "Holes", group: "Sketch", keys: ["H"], when: "sketch", show: "help", target: "[data-sketch-holes]" },
  { id: "sketch-mode", label: "Join, cut, or new object", group: "Sketch", keys: ["M"], when: "sketch-feature", show: "help" },
  { id: "sketch-smooth", label: "Smooth loft", group: "Sketch", keys: ["S"], when: "sketch-loft", show: "help", target: "[data-sketch-ruled]" },
  { id: "sketch-enter", label: "Apply", group: "Sketch", keys: ["Enter"], when: "sketch", show: "help" },
  { id: "sketch-escape", label: "Cancel", group: "Sketch", keys: ["Esc"], when: "sketch", show: "help" },
  { id: "sketch-tab", label: "Next extrude distance", group: "Sketch", keys: ["Tab"], when: "sketch-feature", show: "help" },
  { id: "sketch-delete", label: "Delete", group: "Sketch", keys: ["Del", "Backspace"], when: "sketch", show: "help" },
  { id: "sketch-undo", label: "Undo sketch", group: "Sketch", keys: ["Ctrl+Z"], when: "sketch", show: "help" },
  { id: "sketch-redo", label: "Redo sketch", group: "Sketch", keys: ["Ctrl+Y", "Ctrl+Shift+Z"], when: "sketch", show: "help" },
  { id: "sketch-size", label: "Type a size", group: "Sketch", keys: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "-", "("], when: "sketch", show: "help" },
  { id: "layer-up", label: "Layer up", group: "Layers", keys: ["↑", "]"], when: "preview", repeat: true, show: "help" },
  { id: "layer-down", label: "Layer down", group: "Layers", keys: ["↓", "["], when: "preview", repeat: true, show: "help" },
  { id: "layer-up-10", label: "Ten layers up", group: "Layers", keys: ["PgUp"], when: "preview", repeat: true, show: "help" },
  { id: "layer-down-10", label: "Ten layers down", group: "Layers", keys: ["PgDn"], when: "preview", repeat: true, show: "help" },
  { id: "layer-first", label: "First layer", group: "Layers", keys: ["Home"], when: "preview", show: "help" },
  { id: "layer-last", label: "Last layer", group: "Layers", keys: ["End"], when: "preview", show: "help" },
  { id: "strategy-speed", label: "Strategy: Speed", group: "Strategy", keys: ["Shift+1"], when: ["prepare", "preview"], target: '[data-card="speed"]', keywords: "blend" },
  { id: "strategy-efficiency", label: "Strategy: Efficiency", group: "Strategy", keys: ["Shift+2"], when: ["prepare", "preview"], target: '[data-card="efficiency"]', keywords: "blend" },
  { id: "strategy-toughness", label: "Strategy: Toughness", group: "Strategy", keys: ["Shift+3"], when: ["prepare", "preview"], target: '[data-card="toughness"]', keywords: "blend" },
  { id: "strategy-layer", label: "Strategy: By layer", group: "Strategy", keys: ["Shift+4"], when: ["prepare", "preview"], target: '[data-card="layer"]', keywords: "blend" },
  { id: "strategy-region", label: "Strategy: By region", group: "Strategy", keys: ["Shift+5"], when: ["prepare", "preview"], target: '[data-card="region"]', keywords: "blend split plane" },
  { id: "plate-arrange", label: "Arrange plate", group: "Plate", keys: ["A"], when: "prepare", target: "#plateArrange", keywords: "objects pack" },
  { id: "plate-duplicate", label: "Duplicate object", group: "Plate", keys: ["Ctrl+D"], when: "prepare", target: "#plateDuplicate", keywords: "copy" },
  { id: "plate-rename", label: "Rename object", group: "Plate", keys: ["F2"], when: ["prepare", "pose"], keywords: "name part title call" },
  { id: "plate-dont-print", label: "Don't print", group: "Plate", when: "prepare", keywords: "skip exclude leave out bought part not printed print again" },
  { id: "plate-remove", label: "Remove object", group: "Plate", keys: ["Del", "Backspace"], when: "objects", keywords: "delete" },
  { id: "add-height-range", label: "Add height range", group: "Plate", target: "#heightAdd", keywords: "modifier override z" },
  { id: "add-modifier-box", label: "Add box modifier", group: "Plate", target: "#volumeBox", keywords: "volume box" },
  { id: "add-modifier-cylinder", label: "Add cylinder modifier", group: "Plate", target: "#volumeCylinder", keywords: "volume cylinder" },
  { id: "add-modifier-sphere", label: "Add sphere modifier", group: "Plate", target: "#volumeSphere", keywords: "volume sphere" },
  { id: "object-settings", label: "Object settings", group: "Plate", target: "#objInfill", keywords: "infill walls speed per object override" },
  { id: "tool-move", label: "Move", group: "Tools", keys: ["M"], when: "prepare", target: '#toolRail [data-tool="move"]', keywords: "translate gizmo" },
  { id: "tool-rotate", label: "Turn", group: "Tools", keys: ["R"], when: "prepare", target: '#toolRail [data-tool="rotate"]', keywords: "rotate gizmo rings" },
  { id: "orient", label: "Orient", group: "Tools", when: "prepare", target: "#orientSection", keywords: "turn print face down overhang estimate" },
  { id: "tool-scale", label: "Scale", group: "Tools", keys: ["S"], when: "prepare", target: '#toolRail [data-tool="scale"]', keywords: "percent gizmo" },
  { id: "tool-pivot", label: "Pivot", group: "Tools", when: "prepare", target: '#toolRail [data-tool="pivot"]', keywords: "origin joint" },
  { id: "tool-layflat", label: "Lay flat", group: "Tools", keys: ["F"], when: "prepare", target: '#layflat, #toolRail [data-tool="layflat"]', keywords: "bed face" },
  { id: "pose-move", label: "Move", group: "Tools", keys: ["M"], when: ["pose"], target: '#toolRail [data-pose-tool="move"]', layouts: ["desktop"], keywords: "pose move design space place snap align" },
  { id: "pose-move-push", label: "Move drag: Push", group: "Tools", when: ["pose"], target: "[data-pose-move-by='push']", layouts: ["desktop"], keywords: "pose push crank handle joint turn slide" },
  { id: "pose-move-place", label: "Move drag: Place", group: "Tools", when: ["pose"], target: "[data-pose-move-by='place']", layouts: ["desktop"], keywords: "pose place put seat joint" },
  { id: "pose-select", label: "Select", group: "Tools", keys: ["V"], when: ["pose"], target: '#toolRail [data-pose-tool="select"]', layouts: ["desktop"], keywords: "pose pick orbit" },
  { id: "pose-deselect", label: "Deselect", group: "Tools", when: ["pose"], target: "[data-pose-deselect]", layouts: ["desktop"], keywords: "pose clear selection" },
  { id: "pose-find-part", label: "Find part", group: "Edit", keys: ["/", "Ctrl+F"], when: ["pose"], layouts: ["desktop"], keywords: "pose search locate name list tree assembly" },
  { id: "pose-turn", label: "Turn joint", group: "Tools", keys: ["R"], when: ["pose"], target: '#toolRail [data-pose-tool="turn"]', layouts: ["desktop"], keywords: "pose hinge ring forward kinematics angle" },
  { id: "pose-reach", label: "Reach", group: "Tools", keys: ["G"], when: ["pose"], target: '#toolRail [data-pose-tool="reach"]', layouts: ["desktop"], keywords: "pose ik inverse kinematics drag grab chain" },
  { id: "pose-plant", label: "Plant", group: "Tools", when: ["pose"], target: '[data-pose-action="plant"]', layouts: ["desktop"], keywords: "pose plant reach hold" },
  { id: "pose-joint", label: "Joint", group: "Tools", keys: ["J"], when: ["pose"], target: '#toolRail [data-pose-tool="joint"]', layouts: ["desktop"], keywords: "pose hinge ball pivot axis" },
  { id: "pose-from-contact", label: "From contact", group: "Tools", when: ["pose"], target: '[data-pose-action="from-contact"]', layouts: ["desktop"], keywords: "pose joint limit minimum maximum hinge slide" },
  { id: "pose-close-loop", label: "Close loop", group: "Tools", when: ["pose"], target: '[data-pose-action="close-loop"]', layouts: ["desktop"], keywords: "pose loop pin line closure joint" },
  { id: "pose-seat-spring", label: "Seat spring", group: "Tools", when: ["pose"], target: '[data-pose-action="seat-spring"]', layouts: ["desktop"], keywords: "pose spring seat compression joint" },
  { id: "pose-seat-bearing", label: "Seat bearing", group: "Tools", when: ["pose"], target: '[data-pose-action="seat-bearing"]', layouts: ["desktop"], keywords: "pose bearing seat shaft inner ball joint" },
  { id: "pose-spin", label: "Spin", group: "Tools", when: ["pose"], target: '[data-pose-action="spin"]', layouts: ["desktop"], keywords: "pose spin rpm hinge turn bearing shaft" },
  { id: "pose-link", label: "Link", group: "Tools", keys: ["L"], when: ["pose"], target: '#toolRail [data-pose-tool="link"]', layouts: ["desktop"], keywords: "pose parent child chain assembly" },
  { id: "part-material", label: "Material", group: "Pose", when: ["pose"], target: "[data-pose-material]", keywords: "steel brass copper gold wood oak stone marble plastic glass rubber density weight mass filament made of look" },
  { id: "material-designer", label: "Material designer…", group: "Pose", when: ["pose"], keywords: "nodes graph pattern texture make own material" },
  { id: "pose-glow", label: "Glow", group: "Pose", target: "[data-pose-glow]", keywords: "glow emit light emission raytrace lamp strength" },
  { id: "pose-colour", label: "Colour", group: "Pose", target: "[data-pose-colour]", keywords: "colour color paint tint swatch part look kicad step" },
  { id: "pose-collisions", label: "Collisions", group: "Pose", when: ["pose"], target: "[data-pose-collisions]", layouts: ["desktop"], keywords: "assembly check review interference overlap measure" },
  { id: "pose-fit", label: "Meant to be tight", group: "Pose", when: ["pose"], target: "[data-pose-fit]", layouts: ["desktop"], keywords: "assembly fit pressed press glued glue threaded thread snapped snap collision ignore interference overlap" },
  { id: "pose-can-assemble", label: "Can it go together?", group: "Pose", when: ["pose"], target: "[data-pose-together]", layouts: ["desktop"], keywords: "assembly assemble build order fit take apart disassemble locked check" },
  { id: "pose-build-steps", label: "Build steps", group: "Pose", when: ["pose"], target: "[data-pose-build]", layouts: ["desktop"], keywords: "assembly assemble instructions manual order put together parts list exploded" },
  { id: "ungroup-assembly", label: "Ungroup assembly", group: "Pose", keywords: "ungroup detach assembly pose" },
  { id: "edit-in-pose", label: "Edit in Pose", group: "Pose", keywords: "assembly pose link joints" },
  { id: "pose-animation-play", label: "Play", group: "Pose", target: '[data-pose-action="animation-play"]', keywords: "animation pause" },
  { id: "pose-animation-stop", label: "Stop", group: "Pose", target: '[data-pose-action="animation-stop"]', keywords: "animation" },
  { id: "pose-animation-keep", label: "Keep this frame", group: "Pose", target: '[data-pose-action="animation-keep"]', keywords: "animation frame" },
  { id: "pose-animation-save", label: "Save animation…", group: "Pose", target: '[data-pose-action="animation-save"]', keywords: "animation gif animated png apng" },
  { id: "pose-animation-library", label: "Keep in library…", group: "Pose", target: '[data-pose-action="animation-library"]', keywords: "animation plugin" },
  { id: "tool-section", label: "Section", group: "Tools", keys: ["C"], when: ["prepare", "preview", "gcode"], target: '#toolRail [data-tool="section"]', keywords: "clip cut" },
  { id: "edit-supports", label: "Edit supports", group: "Tools", keys: ["E"], when: ["preview", "gcode"], target: '#toolRail [data-tool="supports"]', keywords: "tree branch delete prune regrow grow" },
  { id: "paint-supports", label: "Paint supports", group: "Tools", keys: ["B"], when: ["prepare", "preview"], keywords: "brush enforce block erase" },
  { id: "paint-seam", label: "Paint seam", group: "Tools", keys: ["K"], when: "prepare", target: '#toolRail [data-tool="seam"]', keywords: "brush" },
  { id: "paint-reinforce", label: "Reinforce", group: "Tools", keys: ["N"], when: "prepare", target: '#toolRail [data-tool="reinforce"]', keywords: "brush infill solid density depth" },
  { id: "brush-smaller", label: "Smaller brush", group: "Tools", keys: ["["], when: "brush", repeat: true, show: "help" },
  { id: "brush-larger", label: "Larger brush", group: "Tools", keys: ["]"], when: "brush", repeat: true, show: "help" },
  // One command each. `STAGE_UNDO` picks the history at run time; the Model buttons stay as views of the part's history.
  { id: "undo", label: "Undo", group: "Edit", keys: ["Ctrl+Z"], when: "workspace", typing: true, target: "#modelUndo", keywords: "placement settings revert" },
  { id: "redo", label: "Redo", group: "Edit", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], when: "workspace", typing: true, target: "#modelRedo", keywords: "placement settings model again" },
  { id: "search", label: "Search settings", group: "Edit", keys: ["/", "Ctrl+F"], when: "find", keywords: "find filter" },
  { id: "search-clear", label: "Clear settings search", group: "Edit", keys: ["Esc"], when: "searching", typing: true, show: "none" },
  { id: "theme-system", label: "Theme: System", group: "Settings", keywords: "theme appearance" },
  { id: "theme-dark", label: "Theme: Dark", group: "Settings", keywords: "theme appearance" },
  { id: "theme-light", label: "Theme: Light", group: "Settings", keywords: "theme appearance" },
  { id: "level-simple", label: "Settings level: Simple", group: "Settings", keywords: "level" },
  { id: "level-advanced", label: "Settings level: Advanced", group: "Settings", keywords: "level" },
  { id: "level-expert", label: "Settings level: Expert", group: "Settings", keywords: "level" },
  { id: "profile-save", label: "Save settings profile", group: "Settings", keywords: "limeprofile name" },
  { id: "profile-rename", label: "Rename settings profile", group: "Settings", keywords: "limeprofile" },
  { id: "profile-duplicate", label: "Duplicate settings profile", group: "Settings", keywords: "limeprofile copy" },
  { id: "profile-delete", label: "Delete settings profile", group: "Settings", keywords: "limeprofile remove" },
  { id: "profile-export", label: "Export settings profile", group: "Settings", keywords: "limeprofile json download" },
  { id: "profile-import", label: "Import settings profile", group: "Settings", keywords: "limeprofile json open" },
];

/** Gestures the sheet lists beside the keys. The pointer code lives in the views. `stages` is where the sheet shows the row. */
export const MOUSE_HINTS: { gesture: string; label: string; stages: readonly string[] }[] = [
  { gesture: "Drag the view", label: "Turn it around the spot you press on. Beside the part, it turns around the last spot.", stages: ["Model", "Pose", "Prepare", "Preview"] },
  { gesture: "Middle-drag", label: "Turn the view, also over a face, a brush or a tool that takes the left button", stages: ["Model", "Pose", "Prepare", "Preview"] },
  { gesture: "Wheel", label: "Zoom at the pointer", stages: ["Model", "Pose", "Prepare", "Preview"] },
  { gesture: "Shift+click", label: "Model: add or remove a face or edge", stages: ["Model"] },
  // --- P1 ---
  { gesture: "Drag a face", label: "Push or pull. Alt adds or cuts on that face only.", stages: ["Model"] },
  { gesture: "Drag an edge", label: "With Edge chosen: move, tilt, fillet or chamfer it, whichever button beside Edge is lit.", stages: ["Model"] },
  { gesture: "Click empty", label: "Clear the Model selection", stages: ["Model"] },
  { gesture: "Ctrl+click", label: "Select the object under the pointer. The camera stays where it is.", stages: ["Model"] },
  { gesture: "Ctrl+double-click", label: "Select the object under the pointer and frame it (Home resets the view, Shift+Home frames every object)", stages: ["Model"] },
  { gesture: "Ctrl + drag", label: "Move the object on the bed. It snaps to the other objects; Alt turns that off. Ctrl+click on another object selects it.", stages: ["Prepare"] },
  { gesture: "Ctrl + right-drag", label: "Turn the object about Z. X, Y or Z while dragging picks the axis; Esc cancels.", stages: ["Prepare"] },
  { gesture: "Drag", label: "Move (M) drags a part in design space. It snaps to the other parts; Alt turns snap off. One that a joint holds is pushed: it turns or slides.", stages: ["Pose"] },
  { gesture: "Right-drag", label: "Move's right-drag turns the part in design space. X, Y or Z picks the axis; Esc cancels.", stages: ["Pose"] },
  { gesture: "Shift + drag", label: "Snap a move or a turn to the handle's step: 1 mm on a move arrow, 15° on a ring", stages: ["Prepare", "Pose", "Model"] },
  { gesture: "Type while dragging a ring", label: "Set the angle: Enter keeps it, Esc puts the part back", stages: ["Prepare", "Pose", "Model"] },
  { gesture: "Ctrl + drag a handle", label: "Fine control: the handle moves a tenth as far", stages: ["Model"] },
  { gesture: "Scroll a handle", label: "Nudge 0.1 mm, or 1° on a ring", stages: ["Prepare"] },
  { gesture: "Alt/Shift + wheel", label: "Resize the paint brush", stages: ["Prepare", "Preview"] },
  { gesture: "Shift+click", label: "Paint: a straight line from the last dab", stages: ["Prepare"] },
  { gesture: "Drag the plane", label: "Move the By region split", stages: ["Prepare", "Preview"] },
  { gesture: "2D: drag", label: "Pan the layer", stages: ["Preview"] },
  { gesture: "2D: wheel", label: "Zoom at the cursor", stages: ["Preview"] },
];

/** Everything that decides whether a chord fires, read once per key press. */
export interface KeyContext {
  helpOpen: boolean;
  typing: boolean;
  stage: StageName;
  hasResult: boolean;
  running: boolean;
  /** Focus is in the settings search, or a query is active and no other field has focus. */
  searching: boolean;
  /** A paint or seam brush is on. */
  brushOn: boolean;
  editingSupports: boolean;
  /** Focus is in the G-code pane, where Ctrl+F stays the browser's. */
  inGcode: boolean;
  /** A sketch is open on the Model stage (editing, or still choosing a plane). */
  sketchOpen: boolean;
  /** Extrude, revolve, loft, or sweep is the active sketch feature. */
  sketchFeature: boolean;
  /** Loft is the active feature, so S toggles smooth. */
  sketchLoft: boolean;
  /** Phone chrome hides the top tabs. A key fires only in layouts where one of its targets is shown. */
  layout: "desktop" | "compact";
}

/** A sketch owns the Model stage, and a running slice or an open search still wins Esc. */
function sketching(c: KeyContext): boolean {
  return !c.helpOpen && !c.running && !c.searching && c.stage === "model" && c.sketchOpen;
}

/** Scopes that share a chord must not overlap: Esc cancels a slice only when it is not clearing a search. */
const SCOPES: Record<KeyScope, (c: KeyContext) => boolean> = {
  always: (c) => !c.helpOpen,
  help: (c) => c.helpOpen,
  prepare: (c) => !c.helpOpen && c.stage === "prepare",
  objects: (c) => !c.helpOpen && c.stage === "prepare" && !c.brushOn && !c.editingSupports,
  preview: (c) => !c.helpOpen && c.stage === "preview" && c.hasResult,
  running: (c) => !c.helpOpen && c.running && !c.searching,
  searching: (c) => !c.helpOpen && c.searching,
  brush: (c) => !c.helpOpen && (c.stage === "prepare" || c.stage === "preview") && c.brushOn,
  // Pose has no settings on screen: the same keys find a part there.
  find: (c) => !c.helpOpen && !c.inGcode && c.stage !== "model" && c.stage !== "pose",
  model: (c) => !c.helpOpen && c.stage === "model" && !c.running && !c.searching && !c.sketchOpen,
  // Check's list is in Prepare. Shift+K opens it from Model and from Prepare, and a sketch keeps its own keys.
  "model-prepare": (c) => !c.helpOpen && !c.running && !c.searching && ((c.stage === "model" && !c.sketchOpen) || c.stage === "prepare"),
  // Parameters stay reachable while a sketch is open. The chord does not belong to the sketch.
  "model-any": (c) => !c.helpOpen && c.stage === "model" && !c.running && !c.searching,
  sketch: (c) => sketching(c),
  "sketch-feature": (c) => sketching(c) && c.sketchFeature,
  "sketch-draw": (c) => sketching(c) && !c.sketchLoft,
  "sketch-loft": (c) => sketching(c) && c.sketchLoft,
  workspace: (c) => !c.helpOpen && !c.sketchOpen,
};

export type KeyEventLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "repeat"> & Partial<Pick<KeyboardEvent, "getModifierState">>;

const KEY_NAMES: Record<string, string> = {
  Esc: "Escape",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
  PgUp: "PageUp",
  PgDn: "PageDown",
  Del: "Delete",
};

/** Does `chord` ("Ctrl+Shift+Z", "Shift+1", "]") describe this key press? Ctrl also stands for Cmd. */
export function chordMatches(chord: string, ev: KeyEventLike): boolean {
  // On Windows and Linux AltGr can report Ctrl+Alt while entering text.
  if (ev.getModifierState?.("AltGraph")) return false;
  const parts = chord.split("+");
  const name = parts[parts.length - 1] ?? "";
  const mods = parts.slice(0, -1);
  const key = KEY_NAMES[name] ?? name;
  if (mods.includes("Ctrl") !== (ev.ctrlKey || ev.metaKey)) return false;
  if (mods.includes("Alt") !== ev.altKey) return false;
  const punctuation = key.length === 1 && !/[a-z0-9]/i.test(key);
  if (!punctuation && mods.includes("Shift") !== ev.shiftKey) return false;
  // A shifted digit or an Alt letter reports another `key`, so those chords match the physical key.
  if (/^[0-9]$/.test(key) && mods.includes("Shift")) return ev.code === `Digit${key}`;
  if (/^[a-z]$/i.test(key) && mods.includes("Alt")) return ev.code === `Key${key.toUpperCase()}`;
  return ev.key.toLowerCase() === key.toLowerCase();
}

function scopeAllows(command: CommandSpec, ctx: KeyContext): boolean {
  const when = command.when ?? "always";
  if (typeof when !== "string") return !ctx.helpOpen && when.includes(ctx.stage);
  return SCOPES[when](ctx);
}

export function fires(command: CommandSpec, ev: KeyEventLike, ctx: KeyContext): boolean {
  if (!command.keys) return false;
  if (command.layouts && !command.layouts.includes(ctx.layout)) return false;
  if (!scopeAllows(command, ctx)) return false;
  // Brackets resize the brush in Preview. Arrow keys still step through layers.
  if (ctx.brushOn && command.when === "preview" && (ev.key === "[" || ev.key === "]")) return false;
  if (ctx.typing && !command.typing) return false;
  if (ev.repeat && !command.repeat) return false;
  return command.keys.some((chord) => chordMatches(chord, ev));
}

/** The command a key press runs, or null. The tests keep a key press from firing two commands in one context. */
export function resolveKey(ev: KeyEventLike, ctx: KeyContext, commands: CommandSpec[] = COMMANDS): CommandSpec | null {
  return commands.find((command) => fires(command, ev, ctx)) ?? null;
}

/** First chord: the one tooltips and palette rows show. */
export function shortcutOf(command: CommandSpec): string | undefined {
  return command.keys?.[0];
}

/** A sketch command is using this chord, so a Model button hides it until the sketch closes. */
export function shortcutShadowed(shortcut: string): boolean {
  if (!shortcut || typeof document === "undefined") return false;
  const phase = document.querySelector("#model")?.getAttribute("data-sketch");
  if (phase !== "editing" && phase !== "choosing") return false;
  return COMMANDS.some((command) => command.group === "Sketch" && command.keys?.includes(shortcut));
}

const EMPTY_SHORTCUT_SLOT = /(?:\s*[·•|–—]\s*|\s+-\s*|\s*\(\s*\))\s*$/;

/**
 * A tooltip names the action. A real shortcut is appended once. An empty slot — `()`, a middot,
 * a bullet, a pipe, or a dash with nothing after it — is left off.
 */
export function tipWithShortcut(text: string, shortcut: string | undefined): string {
  const tip = text.trim().replace(EMPTY_SHORTCUT_SLOT, "").trim();
  const key = shortcut?.trim();
  if (!key) return tip;
  const mark = `(${key})`;
  if (tip.includes(mark)) return tip;
  return tip ? `${tip} ${mark}` : mark;
}

/** The first chord of the command with this id. */
export function keyOf(id: string, commands: CommandSpec[] = COMMANDS): string | undefined {
  const command = commands.find((c) => c.id === id);
  return command ? shortcutOf(command) : undefined;
}

/** A chord as a label prints it beside its text: ⇧1, Ctrl ↵, Ctrl E. Tooltips and the sheet keep the registry spelling. */
export function chordGlyphs(chord: string): string {
  return chord.replace("Shift+", "⇧").replace("Ctrl+", "Ctrl ").replace("Alt+", "Alt ").replace("Enter", "↵");
}

export function paletteCommands(commands: CommandSpec[] = COMMANDS): CommandSpec[] {
  return commands.filter((command) => (command.show ?? "both") === "both");
}

export interface HelpEntry {
  id: string;
  keys: string[];
  label: string;
  /** Where the chord works, printed beside it when another sheet row uses the same chord elsewhere. */
  context?: string;
  /** What the sheet's search also matches: the chords and the command's keywords. */
  keywords: string;
}

export interface HelpGroup {
  group: string;
  entries: HelpEntry[];
}

const STAGE_LABEL: Record<StageName, string> = { prepare: "Prepare", preview: "Preview", gcode: "G-code", model: "Model", pose: "Pose" };

/** Where a command's chord works, in the words a person uses. Empty when it works everywhere. */
const SCOPE_CONTEXT: Record<KeyScope, string> = {
  always: "",
  help: "In this sheet",
  prepare: "Prepare",
  objects: "Prepare",
  preview: "Preview",
  running: "While slicing",
  searching: "While searching settings",
  brush: "While painting",
  find: "Prepare, Preview or G-code",
  model: "Model",
  "model-prepare": "Model and Prepare",
  "model-any": "Model",
  sketch: "Sketch",
  "sketch-feature": "Sketch, with a feature open",
  "sketch-draw": "Sketch",
  "sketch-loft": "Sketch, in a loft",
  workspace: "Outside a sketch",
};

export function contextOf(command: CommandSpec): string {
  const when = command.when ?? "always";
  return typeof when === "string" ? SCOPE_CONTEXT[when] : when.map((stage) => STAGE_LABEL[stage]).join(" or ");
}

/**
 * The screens a command's chord can fire on, as a person tells them apart. A sketch is one screen however many of its
 * scopes there are, so two sketch commands on one chord are a clash even when their scopes never overlap.
 */
const SCOPE_SCREENS: Record<KeyScope, readonly string[]> = {
  always: ["prepare", "preview", "gcode", "model", "sketch"],
  help: ["help"],
  prepare: ["prepare"],
  objects: ["prepare"],
  preview: ["preview"],
  running: ["running"],
  searching: ["searching"],
  brush: ["brush"],
  find: ["prepare", "preview", "gcode"],
  model: ["model"],
  "model-prepare": ["model", "prepare"],
  "model-any": ["model", "sketch"],
  sketch: ["sketch"],
  "sketch-feature": ["sketch"],
  "sketch-draw": ["sketch"],
  "sketch-loft": ["sketch"],
  workspace: ["prepare", "preview", "gcode", "model", "pose"],
};

export function screensOf(command: CommandSpec): readonly string[] {
  const when = command.when ?? "always";
  return typeof when === "string" ? SCOPE_SCREENS[when] : when;
}

/** Sheet sections, in the order the overlay prints them. A command is listed in each stage where its key works. */
export const SHEET_STAGES = ["App", "Model", "Sketch", "Pose", "Prepare", "Preview", "G-code"] as const;

/** Stages whose keys a scope belongs on. App is a key that works in every stage, or only while a slice is running. */
const SCOPE_SHEET: Record<KeyScope, readonly string[]> = {
  always: ["App"],
  help: ["App"],
  running: ["App"],
  workspace: ["App"],
  searching: ["App"],
  model: ["Model"],
  "model-prepare": ["Model", "Prepare"],
  "model-any": ["Model", "Sketch"],
  sketch: ["Sketch"],
  "sketch-feature": ["Sketch"],
  "sketch-draw": ["Sketch"],
  "sketch-loft": ["Sketch"],
  prepare: ["Prepare"],
  objects: ["Prepare"],
  brush: ["Prepare", "Preview"],
  preview: ["Preview"],
  find: ["Prepare", "Preview", "G-code"],
};

function sheetStagesOf(command: CommandSpec): readonly string[] {
  const when = command.when ?? "always";
  if (typeof when !== "string") return when.map((stage) => STAGE_LABEL[stage]);
  return SCOPE_SHEET[when];
}

/** Keyed commands for the sheet, one section per stage. A chord that another command shares carries its context. */
export function helpGroups(commands: CommandSpec[] = COMMANDS): HelpGroup[] {
  const shown = commands.filter((command) => command.keys && command.show !== "none");
  const users = new Map<string, number>();
  for (const command of shown) for (const chord of new Set(command.keys)) users.set(chord, (users.get(chord) ?? 0) + 1);
  const groups: HelpGroup[] = SHEET_STAGES.map((group) => ({ group, entries: [] }));
  for (const command of shown) {
    const keys = command.keys!;
    const shared = keys.some((chord) => (users.get(chord) ?? 0) > 1);
    const entry: HelpEntry = {
      id: command.id,
      keys,
      label: command.label,
      ...(shared ? { context: contextOf(command) } : {}),
      keywords: `${keys.join(" ")} ${command.keywords ?? ""}`.trim(),
    };
    for (const name of sheetStagesOf(command)) groups.find((group) => group.group === name)?.entries.push(entry);
  }
  return groups;
}

/** Every group on the sheet: the keyed commands, and the mouse gestures in the stages they belong to. */
export function sheetGroups(commands: CommandSpec[] = COMMANDS): HelpGroup[] {
  const groups = helpGroups(commands);
  MOUSE_HINTS.forEach((hint, index) => {
    for (const name of hint.stages) {
      groups.find((group) => group.group === name)?.entries.push({
        id: `mouse-${index}-${name}`,
        keys: [hint.gesture],
        label: hint.label,
        keywords: `${hint.gesture} mouse`,
      });
    }
  });
  return groups;
}

/** The sheet groups that hold this workspace's keys: App, and the stage on screen. A sketch opens Sketch. */
export function groupsForStage(stage: StageName, sketchOpen = false): string[] {
  return ["App", sketchOpen ? "Sketch" : STAGE_LABEL[stage]];
}

/** The sheet's search: the palette's matching over each row's label, chords and group. A blank query keeps every group. */
export function filterHelp(groups: HelpGroup[], query: string): HelpGroup[] {
  if (!query.trim()) return groups;
  const words = query.trim().toLowerCase().split(/\s+/);
  const out: HelpGroup[] = [];
  for (const group of groups) {
    // The palette ranks; a row also has to hold every typed word whole, so a long mouse hint is not a scattered match.
    const rows = rankCommands(group.entries.map((entry) => ({ ...entry, group: group.group })), query).filter((row) => {
      const text = `${row.label} ${row.keywords} ${group.group}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    if (rows.length) out.push({ group: group.group, entries: rows.map((row) => ({ id: row.id, keys: row.keys, label: row.label, context: row.context, keywords: row.keywords })) });
  }
  return out;
}

/** The keyed command a button stands for, found through `target`. */
export function commandForElement(el: Element, commands: CommandSpec[] = COMMANDS): CommandSpec | undefined {
  return commands.find((command) => command.keys && command.target && el.matches(command.target));
}

/** Every keyed `target` as one selector, for code that must notice those buttons. */
export function targetSelector(commands: CommandSpec[] = COMMANDS): string {
  return commands.flatMap((command) => (command.keys && command.target ? [command.target] : [])).join(", ");
}

/**
 * Subsequence score. `null` when `query` is not a subsequence of `text`.
 * Empty query scores 0 so callers can keep the registry order.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let qi = 0;
  let score = 0;
  let streak = 0;
  let prev = -2;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] !== q[qi]) {
      streak = 0;
      continue;
    }
    const boundary = i === 0 || /[^a-z0-9]/.test(t[i - 1]!);
    score += 8;
    if (boundary) score += 10;
    if (i === prev + 1) {
      streak += 1;
      score += 6 + streak;
    } else {
      streak = 0;
    }
    prev = i;
    qi += 1;
  }
  if (qi < q.length) return null;
  if (t.startsWith(q)) score += 50;
  for (const word of t.split(/[^a-z0-9]+/)) {
    if (word.startsWith(q)) score += 30;
  }
  score -= Math.max(0, t.length - q.length) * 0.05;
  return score;
}

export function rankCommands<T extends { label: string; keywords?: string; group?: string }>(items: T[], query: string): T[] {
  const q = query.trim();
  if (!q) return items.slice();
  const ranked: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const labelScore = fuzzyScore(q, item.label);
    const hay = `${item.label} ${item.keywords ?? ""} ${item.group ?? ""}`;
    const extra = fuzzyScore(q, hay);
    const score = labelScore == null ? extra : labelScore + 20;
    if (score == null) return;
    ranked.push({ item, score, index });
  });
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.map((row) => row.item);
}
