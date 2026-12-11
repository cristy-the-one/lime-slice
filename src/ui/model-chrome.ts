/**
 * Model mode's toolbar, the tool that is open, and the ghost that follows its numbers.
 * Apply still lives in `app/model.ts`. This file only decides what is on screen.
 */
import { Axis3d, Box, Boxes, ChevronRight, CircleDot, Cog, Cone, Copy, Cylinder, Disc, Download, Egg, Eye, FlipHorizontal2, Focus, Globe, Grid2x2, Grid3x3, Hash, Hexagon, Layers, ListChecks, LocateFixed, Move3d, MoveVertical, Plus, Radius, Redo2, Rows3, Ruler, Scaling, SquareArrowUp, SquareSplitHorizontal, SquareSquare, SquaresUnite, Torus, Triangle, TriangleRight, Type, Undo2, createElement, type IconNode } from "lucide";
import type { HandleDrag, ModelGhost, ModelGrabHooks, ModelSolid } from "../model-view";
import type { ContextPart } from "../model-context";
import { edgeAnchor, fieldText, handlesFor, measureNote, type DragContext, type DragHandle, type ModelTool, type Vec3 } from "../model-drag";
import type { Affine, ObjectFrame, PlaceFields } from "../model-space";
import { setSettleOn, settleOn } from "../bed-rest-pref";
import { isAlignRelation, type AlignRelation } from "../place-snap";
import { alignHowHtml, modelAlignPick, modelAlignToHtml } from "../app/align-ui";
import { setHtml } from "./html";
import { paintGrabHint } from "../app/grab-hint";
import { showLessonsFor } from "./lessons-note";
import { endsText, type PickedPoint } from "../measure-points";
import { gapSentence, pairSentence, readMeshClick, readPartGap, readSolidClick } from "../measure-feature.ts";
import type { ParsedSolid } from "../model-reply.ts";
import { isProbed, probeAllowsApply, probeNote, toolAvailable, toolBlockedTip, type ProbeView } from "../model-feasibility";
import { pushToast } from "./toasts";
import type { ChamferChoice, EditPanel, FilletChoice } from "../model-edit";
import { clampTilt, splitNote, type PlaneMode, type SplitPlan, type SplitState } from "../model-plane";
import { CURVED_FACE, GLOBAL_WORKPLANE, isGlobalFrame, isIdentityFrame, isPlaneName, localPoint, namedPlaneTurn, planeNameOf, planePoint, workplaneNote, workplaneOnBed, type PlaneName, type Workplane, type WorkplaneSource } from "../workplane";
import { planePrimitive } from "../model-solid-op";
import { lastFace, selectedEdges, selectedFaces } from "../model-blend";
import { edgeOfText, isEdgeFilter, type EdgeSource } from "../model-edge-step";
import type { EdgeFilter } from "../model-tree";
import { SCREWS, screwOf } from "../model-hole";
import { holePointsSentence, refusedHole } from "../sketch/holes.ts";
import { GEAR_DEFAULTS, gearRefusal, isBoreShape, type BoreShape, type GearFields } from "../model-gear";
import { bearingInput, bearingSizeNames, bearingFormsFor, bearingNameForForm, bearingRowText, heatRow, ISO_273, isPartKind, partProblem, partRowText, springRowText, vRow, type PartKind, type PartSpec } from "../model-part";
import { isSpringEnds, springDefaultFreeLength } from "../model-spring";
import { bearingRow, defaultBearingSeatFit, bearingAxialLine, resolveBearing, type BearingRolling, type BearingForm } from "../model-bearing";
import { gearAt, nearestVerdict, verdictSentence, type WorldGear } from "../gear-pair";
import { gearOf, isPrimitiveKind, primitiveBounds, primitiveMesh, primitiveSpec, type PrimitiveKind, type PrimitiveSpec } from "../model-primitive";
import { FEATURE_CHOICE_DEFAULTS, featureName, isFeatureTool, panelChoices, type FeatureChoices, type FeatureTool } from "../model-features";
import { dropPathPoint, isRepeatTool, panelRepeatChoices, pathPointCount, pushPathPoint, repeatModeNow, repeatSourceIds, resetRepeatDraft, setLastPathPoint, setRepeatDraft, unlockMirrorFace, type RepeatChoices } from "../model-repeat";
import { paintRepeatSources } from "./model-history";
import type { Piece, RoundSurface } from "../modeling/compose";
import { centreOf, cornerOf, originFromCentre, originFromCorner } from "../modeling/placement";
import { defaultPenGap, fontById, isHersheyFont, isOutlineFont, isUserFont, styleHasFile, styleOf, styleRefusal, userFontView } from "../modeling/text-fonts";
import { missingFontSentence, restrictedNote, userStyleRefusal } from "../modeling/user-fonts";
import { addFontFile, ensureLibrary, listedFonts, onUserFontsChange, removeUserFont } from "../app/user-fonts";
import type { LetteringOp } from "../model-tree";
import { curvedLettersGhost, curvedThinNoteOf, lettersGhost, thinNoteOf } from "./text-preview";
import { lastEdge, modelApplyReady, shellFacesLabel, type ModelPickRef } from "../model-select";
import { scrubIntent, scrubTarget, type ScrubIntent } from "./scrub";
import { snapStep } from "../gizmo-math";
import { fx } from "../app/fx";
import { MODEL_BUILDING, modelActionsShownBusy } from "../app/model/actions";
import { state } from "../app/state";
import { actionReason } from "../app/command-reasons.ts";
import { closeModelCheck, modelCheckNote, openPrepareCheck, queueModelCheck, refreshModelCheck as rerunModelCheck } from "./model-check-panel.ts";
import { evaluate, type Params } from "../modeling/expr.ts";
import { appParamMessage, isPlainNumber, PATH_KEY } from "../modeling/params.ts";
import { revealParameters } from "./parameters.ts";
import { revealStress } from "./stress.ts";
import { COMMANDS, shortcutOf, shortcutShadowed, tipWithShortcut } from "./commands.ts";
import { revealDock } from "./dock-reveal.ts";
import { diameterExpr, radiusExpr } from "./diameter-expr.ts";
import "./model-dock.css";
import { prefs } from "../prefs.ts";
import { SET_ORIGIN_MEMBER } from "../model-set-origin.ts";

export type { ModelTool } from "../model-drag";

export interface SolidBox {
  min: Vec3;
  max: Vec3;
}

interface ModelChromeHooks {
  clearSelection(): void;
  /** The split plane the panel describes, in model space, or why there is none. */
  split(): SplitState;
  /** Whether the open solid can be split square to some axis. */
  splitLegal(): boolean;
  /** A tool opened, the selection changed, or a number changed. `typed` while a number is still being typed or dragged. */
  paramsChanged(typed?: boolean): void;
  /** --- Text milestone 4. The ids of the fonts of the person's that texts in the open project's histories use. */
  usedFontIds(): Set<string>;
  /** --- A6. The project's parameters, evaluated, for every number field. */
  parameters(): Params;
  /** A typed or dragged number settled: ask the kernel now instead of after the typing wait. */
  probeNow(): void;
  /** Bounds of the open solid in model space. */
  solidBox(): SolidBox | null;
  /** Polyline points of one edge of the open solid, in model space. */
  edgePoints(edge: number): ArrayLike<number> | null;
  /** Unit direction a hole drills, in model space. Straight down when no face is picked. */
  holeAxis(): Vec3;
  /** How long a through hole from `origin` along `dir`, both in model space, runs: as the kernel works it out, from the solid's own box. */
  throughLength(origin: Vec3, dir: Vec3): number | null;
  /** Where the open object sits in model space, as the Place fields show it. Null with nothing open. */
  placeFields(): PlaceFields | null;
  /** A Place field changed: the object moves, or turns, in model space. */
  placeMoved(field: keyof PlaceFields, value: number, phase: PlacePhase): void;
  /** --- Assemblies M10. Model space into the view while the open part stands in its own frame, else null. */
  placeAxes(): Affine | null;
  /** --- Assemblies M11. The open part's frame for the Place tool's switch; null for a part in no assembly, which has none. */
  placeFrame(): ObjectFrame | null;
  /** The switch was pressed: the part's frame becomes `frame`, as one Place step. */
  setPlaceFrame(frame: ObjectFrame): void;
  /** --- Ctrl-drag in the viewport. `grabStart` opens Place and begins the one step the whole grab makes. --- */
  grabReady(): boolean;
  grabStart(): boolean;
  grabMove(pose: Affine): void;
  grabEnd(): void;
  /** Esc: the pose goes back and no step lands. */
  grabCancel(): void;
  /** Ctrl-click on a grey object: it becomes the open one, and the camera stays. */
  openObject(id: string): void;
  /** Ctrl+double-click: frame that object (opened first when it is another), or with null the open one. */
  frameObject(id: string | null): void;
  /** The other objects Align to... can line the open one up with. */
  alignChoices(): JoinChoice[];
  /** Line the open object up with another, as one Place step. False when nothing moved. */
  alignTo(id: string, relation: AlignRelation): boolean;
  /** What object `id` is called; the open one when none. */
  objectName(id?: string): string;
  /** The open object's workplane in model space. The global frame when it has none. */
  workplane(): Workplane;
  /** The workplane changed, in model space. One drag, or a typed number once it rests, is one step. */
  workplaneMoved(plane: Workplane, phase: PlacePhase): void;
  /** Global, Bed, or a face set the whole frame at once: a step of its own. */
  workplaneSet(plane: Workplane): void;
  /** A step is being edited, from before its panel opens, so the frame is not drawn over its own numbers. */
  editing(): boolean;
  /** The frame on the last picked face, in model space, or why that face cannot take one. */
  faceWorkplane(): Workplane | "curved" | null;
  /** Whether the plate already prints the part with W up, so Print with W up would change nothing. */
  printsWUp(): boolean;
  /** Print with W up: the part turns on the plate, one undoable step. */
  printWUp(): void;
  /** `spec` where New solid would put it in model space: its root, moved to the origin or beside the other objects. */
  newSolidAt(spec: PrimitiveSpec): PrimitiveSpec;
  /**
   * Other gears in the view, for the mesh line on the gear card. `onOpenSolid` is whether the card's gear is fused
   * onto the open solid: that solid's own gears are then left out, as they are when one of its steps is edited.
   */
  gearMates(onOpenSolid: boolean): WorldGear[];
  /** Current seated length in Pose of the open spring part, or null when not seated. */
  seatedSpringLength?(): number | null;
  /** New solid opened with no solid open, or its ghost outgrew the view: the view looks at where the new one lands. */
  frameNewSolid(spec: PrimitiveSpec): void;
  /** The plate objects a Boolean with an object can take as its tool: the other solids, never a mesh or surfaces. */
  joinChoices(): JoinChoice[];
  /** Object `id`'s plate mesh where it sits in model space, for its ghost. */
  joinGhost(id: string): ContextPart | null;
  /** A grey object was clicked that cannot be the tool: say why. */
  notATool(id: string): void;
  /** An edited step's panel closed without Update: Cancel, Esc, or another tool. The view goes back. */
  editClosed(): void;
  /** While a join is edited: its tool where the join placed it, for its ghost. */
  editJoinGhost(): ContextPart | null;
  /** While a step is edited: the panel still says the step as it is, so Update would change nothing. */
  parallelReason(): string | null;
  editUnchanged(): boolean;
  // --- A3 composite features ---
  /**
   * --- Text on a curved face: one is picked, so the card shows Direction and Flip and hides U and V. `round` is a cylinder or a
   * cone (Around or Along), `skin` a sphere, a torus or a freeform face (U or V, Wrap or Project).
   */
  pickedCurved(): "round" | "skin" | null;
  /** --- Text on a cylinder or a cone: forget the clicked anchor, so the text sits in the middle of the face again. */
  centreText(): void;
  /** The open feature, expanded on the solid on screen. Null pieces until one flat face is picked and the spec fits. */
  featureView(): {
    note: string | null;
    pieces: Piece[] | null;
    frame: Workplane | null;
    outward: [number, number, number] | null;
    letters: LetteringOp | null;
    /** --- Text on a cylinder or a cone: the surface, and which solid and node the engine reads its anchor on. */
    round: { surface: RoundSurface; key: string; node: number } | null;
  };
  // --- end A3 ---
  // --- A4. The open pattern or mirror. `repeating` names the history steps. A note is why it cannot build yet. ---
  repeatView(): { note: string | null; pieces: Piece[] | null; repeating: string };
  /** Pattern or Mirror just opened: the step on screen is the one it repeats, unless that step is the root. */
  seedRepeat(): void;
  /** --- A5. The step on screen: a blend of a step's edges starts there. --- */
  shownNode(): number | null;
  /** Steps this blend can take edges from, the one on screen and the steps above it, root first. */
  edgeSteps(): { id: number; label: string }[];
  // --- A7 model check ---
  /** The mesh Check measures, and the pose that puts its boxes into model space. */
  checkSource(): { positions: Float32Array; toModel: Affine } | null;
  // --- A2 shell: the first picked face, in model space, for the thickness knob. Null with none. ---
  shellSeat(): { point: Vec3; inward: Vec3 } | null;
  /** --- F4. One cylinder per sketch point, in model space. Null when that layout is not open. --- */
  sketchHoleView(): { marks: { origin: Vec3; axis: Vec3; radius: number; depth: number; bore?: { radius: number; depth: number } }[] } | null;
  /** The solid on screen, for a Measure click. Null when a mesh is open. */
  openSolid(): ParsedSolid | null;
  /** The mesh a Measure point landed on, in the view: the open solid when `id` is absent, else that grey object. */
  measurePart(id?: string): { positions: Float32Array; pose: Affine } | null;
  /** Kernel distance between two faces of the open solid, mm. Null when the kernel has no answer. */
  faceDistance(a: number, b: number): Promise<number | null>;
}

interface JoinChoice {
  id: string;
  name: string;
}

/** A typed or scrubbed number ends its step once it rests; a drag holds its step open until the pointer lets go. */
export type PlacePhase = "typed" | "drag" | "end";

const TOOLS: { id: ModelTool; icon: IconNode; label: string }[] = [
  { id: "create", icon: Plus, label: "New" },
  { id: "boolean", icon: SquaresUnite, label: "Boolean" },
  // --- A4. Their own rail buttons since E3. ---
  { id: "pattern", icon: Copy, label: "Pattern" },
  { id: "mirror", icon: FlipHorizontal2, label: "Mirror" },
  { id: "split", icon: SquareSplitHorizontal, label: "Split" },
  { id: "fillet", icon: Radius, label: "Fillet" },
  { id: "chamfer", icon: Triangle, label: "Chamfer" },
  { id: "hole", icon: CircleDot, label: "Hole" },
  // --- A2 shell ---
  { id: "shell", icon: Layers, label: "Shell" },
  { id: "scale", icon: Scaling, label: "Scale" },
  { id: "measure", icon: Ruler, label: "Measure" },
  { id: "place", icon: Move3d, label: "Place" },
  { id: "workplane", icon: Axis3d, label: "Workplane" },
  // --- docs/plan-kicad-parts.md D7. The id is modelToolOrigin, from this label; the button reads Set origin.
  { id: "origin", icon: LocateFixed, label: "Origin" },
  // --- A7 model check ---
  { id: "check", icon: ListChecks, label: "Check" },
  // --- P1: the button reads Push/Pull; the id is modelToolPull, from this label. ---
  { id: "pushpull", icon: MoveVertical, label: "Pull" },
];

/** E3. The open tool's name, at the head of its card in the Model dock. */
const TOOL_TITLES: Partial<Record<ModelTool, string>> = {
  create: "New solid",
  pushpull: "Push/Pull",
  boolean: "Boolean",
  split: "Split",
  fillet: "Fillet",
  chamfer: "Chamfer",
  hole: "Hole",
  shell: "Shell",
  scale: "Scale",
  measure: "Measure",
  place: "Place",
  workplane: "Workplane",
  origin: "Set origin",
  check: "Check",
  pattern: "Pattern",
  mirror: "Mirror",
  draft: "Draft",
  patch: "Patch",
  blend: "Blend",
  sculpt: "NURBS",
};

function toolTitle(next: ModelTool): string {
  return isFeatureTool(next) ? featureName(next) : TOOL_TITLES[next] ?? next;
}

/** E3. A feature's icon on the Features button, so the rail shows which one it opens. */
const FEATURE_ICONS: Record<FeatureTool, IconNode> = {
  pocket: SquareSquare,
  boss: SquareArrowUp,
  texture: Hash,
  array: Grid2x2,
  ribs: Rows3,
  text: Type,
};

/**
 * B24. Diameter fields over a radius the op stores: CAD names a hole by its diameter, as History does. The field shows
 * twice the number every reader and writer here works in, so the conversion happens at the field and nowhere else.
 */
const DIAMETER_FIELDS: ReadonlySet<string> = new Set(["modelHoleR", "modelBoreR"]);

function shownScale(id: string): number {
  return DIAMETER_FIELDS.has(id) ? 2 : 1;
}

/** An expression typed in a diameter field, as the radius the op keeps, and back. Older radius expressions stay radii. */
function storedExpr(id: string, text: string): string {
  return DIAMETER_FIELDS.has(id) ? radiusExpr(text) : text;
}

function shownExpr(id: string, text: string): string {
  return DIAMETER_FIELDS.has(id) ? diameterExpr(text) : text;
}

/** The left dock opened for the open tool. It closes again with the tool, unless the user opened or closed it since. */
let releaseDock: (() => void) | null = null;

/**
 * The open tool on the view's overlay and on the dock (for styles and observers), its card's title, and the dock it needs.
 * A card that is not a tool (`openModelCard`) passes its own id and title.
 */
function paintOpenTool(next: string | null, cardTitle?: string) {
  for (const id of ["#modelBar", "#modelDock"]) {
    const node = document.querySelector<HTMLElement>(id);
    if (!node) continue;
    if (next) node.dataset.tool = next;
    else delete node.dataset.tool;
  }
  const title = document.querySelector("#modelPanelTitle");
  if (title) title.textContent = next ? cardTitle ?? toolTitle(next as ModelTool) : "";
  // A tool's card shows the lessons about its kind of step; a card that is not a tool shows none.
  showLessonsFor(next && cardTitle === undefined ? next : null);
  if (next) {
    releaseDock ??= revealDock("left");
    // On the phone's strip the open tool scrolls into sight.
    if (document.documentElement.classList.contains("layout-compact")) document.querySelector(`#railModel .model-tool[data-tool="${next}"]:not([role=menuitem])`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  } else {
    releaseDock?.();
    releaseDock = null;
  }
}

const PLACE_FIELDS = ["modelPlaceX", "modelPlaceY", "modelPlaceZ", "modelPlaceRx", "modelPlaceRy", "modelPlaceRz"] as const;
const PLACE_KEYS = ["x", "y", "z", "rx", "ry", "rz"] as const satisfies readonly (keyof PlaceFields)[];
const BED_KEY = "lime-slice-model-bed";
/** Tools that leave the open solid as it is, so they run on surfaces with no closed solid too. */
const KEEPS_SOLID: ReadonlySet<string> = new Set(["create", "measure", "place", "workplane", "check"]);
/** Patch and blend run on an open sheet, which is not an editable solid. */
const SHEET_TOOLS: ReadonlySet<string> = new Set(["patch", "blend", "sculpt"]);
let sheetMode = false;
const WP_FIELDS = ["modelWpX", "modelWpY", "modelWpZ", "modelWpRx", "modelWpRy", "modelWpRz"] as const;

// --- A5. Fillet and chamfer: picked edges, or every edge one history step made. ---
let edgeSource: EdgeSource = "picked";
let edgeFilter: EdgeFilter = "all";
/** Indexes on the solid on screen, from the engine, so the highlight and the size handle sit on them. */
let stepEdgeIndexes: number[] = [];
let edgeStepRows: { id: number; label: string }[] = [];

const PRIMITIVE_ICONS: Record<PrimitiveKind, IconNode> = {
  box: Box,
  cylinder: Cylinder,
  sphere: Globe,
  ellipsoid: Egg,
  cone: Cone,
  torus: Torus,
  wedge: TriangleRight,
  polygon: Hexagon,
  tube: Disc,
  gear: Cog,
  part: CircleDot,
};

/** What the Radius field means on each primitive that has one. */
const RADIUS_LABELS: Partial<Record<PrimitiveKind, string>> = { cone: "Bottom radius", torus: "Ring radius", tube: "Outer radius" };

let hooks: ModelChromeHooks | null = null;
let tool: ModelTool | null = null;
/** --- F4. How many sketch points the open Hole panel drills. Null for a single hole. --- */
let holePointCount: number | null = null;
/** The primitive picked last, for Boolean and New solid alike, and whether Boolean is on another object instead. */
let primKind: PrimitiveKind = "box";
let withObject = false;
/** The plate object a Boolean with an object takes as its tool, once one is picked. */
let joinTool: string | null = null;
let picks: ModelPickRef[] = [];
let probe: ProbeView = null;
/** False for surfaces with no closed solid: only Measure runs on them. */
let editable = true;
/** Why every tool but New solid waits, while a tool's step is looked at in History; null otherwise. */
let locked: string | null = null;
/** The latest dry-run's shape, drawn in place of the solid while the tool is open. */
let preview: ModelSolid | null = null;
/** An edit or a jump is on its way: Apply waits for it. */
let waiting = false;
/**
 * The step being edited, while its tool's panel is open: what it opened with, its header, and what Boolean, New solid
 * and Hole's boxes had before, which they get back when the edit closes.
 */
let edit: { panel: EditPanel; head: string; before: { primKind: PrimitiveKind; withObject: boolean; joinTool: string | null; hole: { through: boolean; counterbore: boolean }; feature: FeatureChoices; repeat: RepeatChoices; shellClosed: boolean } } | null = null;
const VIEW_ONLY_TIP = "This STEP file has surfaces but no closed solid, so it can be measured but not edited.";

type Scrub = {
  id: number;
  input: HTMLInputElement;
  startX: number;
  startY: number;
  origin: number;
  step: number;
  snap: number;
  mode: ScrubIntent;
};

let scrub: Scrub | null = null;
/** What the Workplane note says instead of the frame: a face still to pick, or why one was not taken. */
let wpProblem: { text: string; bad: boolean } | null = null;
/** Face is chosen and waits for a flat face, so the Face button stays on while the frame is still the old one. */
let wpAwaitsFace = false;
/** The face the workplane was last put on, so only a new pick moves it. */
let seatedWpFace: number | null = null;
/**
 * The frame as the panel last wrote or read it, exact: a field's change starts from these numbers, not from ones worked
 * out again through the part's pose, which can name the same turn by other angles.
 */
let wpExact: Workplane = GLOBAL_WORKPLANE;
/** Where the origin was when an arrow was grabbed: the arrow moves it by how far it slid, not to the rounded fields. */
let wpGrab: readonly number[] | null = null;

/** Put each tool's shortcut in its tip. A tool with no shortcut keeps the name and no empty key slot. */
export function refreshModelRailTips() {
  for (const button of document.querySelectorAll<HTMLElement>("#railModel button, #railModelFoot button")) {
    const command = COMMANDS.find((item) => item.keys && ((item.target && button.matches(item.target)) || button.dataset.command === item.id));
    const owned = command ? shortcutOf(command) : undefined;
    const key = owned && !shortcutShadowed(owned) ? owned : undefined;
    if (key) button.setAttribute("aria-keyshortcuts", key);
    else button.removeAttribute("aria-keyshortcuts");
    const raw = button.dataset.tip ?? button.getAttribute("aria-label") ?? "";
    const mark = owned ? ` (${owned})` : "";
    const base = mark && raw.endsWith(mark) ? raw.slice(0, -mark.length) : raw;
    // The hover tip adds the key cap. The stored sentence stays the tool's own words.
    if (base) button.dataset.tip = tipWithShortcut(base, undefined);
  }
}

function svgIcon(node: IconNode) {
  return createElement(node, { width: 14, height: 14, "aria-hidden": "true", class: "ico" });
}

function iconize(id: string, node: IconNode) {
  const button = document.querySelector<HTMLButtonElement>(id);
  if (!button || button.querySelector(":scope > .ico")) return;
  labelWithIcon(button, node, button.textContent?.trim() ?? "");
}

/** An icon and its name: the rail shows the icon and names the button by the text, which a tip and the phone strip show. */
function labelWithIcon(button: HTMLElement, node: IconNode, label: string) {
  button.replaceChildren(svgIcon(node));
  const text = document.createElement("span");
  text.className = "model-tool-label";
  text.textContent = label;
  button.append(text);
  // The painted caption is a ::before. An aria-label keeps that from joining this name.
  button.setAttribute("aria-label", label);
}

export function mountModelChrome(next: ModelChromeHooks) {
  hooks = next;
  for (const entry of TOOLS) iconize(`#modelTool${entry.label}`, entry.icon);
  document.querySelectorAll<HTMLButtonElement>("#modelPrim [data-kind]").forEach((button) => {
    const kind = button.dataset.kind;
    if (button.querySelector(".ico") || !(isPrimitiveKind(kind) || kind === "object")) return;
    // The name is the button's label and tip; the row shows the icons.
    button.replaceChildren(createElement(kind === "object" ? Boxes : PRIMITIVE_ICONS[kind], { width: 18, height: 18, "aria-hidden": "true", class: "ico" }));
  });
  primKind = primitiveFromRow();
  iconize("#modelStep", Download);
  iconize("#modelUndo", Undo2);
  iconize("#modelRedo", Redo2);
  iconize("#modelLookOpen", Eye);
  iconize("#modelBedToggle", Grid3x3);
  document.querySelector("#modelFeatureMore")?.replaceChildren(createElement(ChevronRight, { width: 10, height: 10, "aria-hidden": "true", class: "ico" }));
  iconize("#modelResetView", Focus);
  refreshModelRailTips();
  setBed(readBedPref());
  document.querySelector("#modelBedToggle")?.addEventListener("click", () => {
    const on = document.querySelector("#modelBedToggle")?.getAttribute("aria-pressed") !== "true";
    setBed(on);
    try {
      prefs.setBool(BED_KEY, on);
    } catch {
      // A blocked store only means the choice is not remembered.
    }
  });

  mountUserFontInputs();
  // E3. The tools sit in the rail, their panel in the Model dock and the pick filter over the view: one listener for all.
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target?.closest("[data-model-ui], #modelBar")) return;
    if (target.closest("#modelAlignGo")) {
      alignNow();
      return;
    }
    // --- Text milestone 4: Add font file…, and taking an added font out of the list.
    if (target?.closest("#modelTextAddFont")) {
      document.querySelector<HTMLInputElement>("#modelTextFontFile")?.click();
      return;
    }
    const removeFont = target?.closest<HTMLElement>("[data-remove-font]");
    if (removeFont?.dataset.removeFont) {
      void removeAddedFont(removeFont.dataset.removeFont);
      return;
    }
    // --- Text on a cylinder or a cone: back to the middle of the face.
    if (target.closest("#modelTextCentre")) {
      hooks?.centreText();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    // --- A3 composite features ---
    if (target?.closest("#modelFeatureMore")) {
      toggleFeatureMenu();
      return;
    }
    if (target?.closest("#modelMenuParameters")) {
      closeFeatureMenu();
      revealParameters();
      return;
    }
    if (target?.closest("#modelMenuStress")) {
      closeFeatureMenu();
      revealStress();
      return;
    }
    const featureItem = target?.closest<HTMLButtonElement>("#modelFeatureMenu [data-tool]");
    if (featureItem?.dataset.tool === "sculpt") {
      closeFeatureMenu();
      toggleTool("sculpt");
      return;
    }
    if (featureItem?.dataset.tool && isFeatureTool(featureItem.dataset.tool)) {
      if (featureItem.getAttribute("aria-disabled") === "true") {
        const why = featureItem.dataset.tip || featureItem.title;
        if (why) pushToast(why, "info");
        return;
      }
      chooseFeature(featureItem.dataset.tool);
      return;
    }
    // --- A4 pattern and mirror ---
    const patMode = target?.closest<HTMLButtonElement>("#modelPatMode [data-pat], #modelPatAxis [data-axis], #modelMirPlane [data-plane]");
    if (patMode) {
      paintModeGroup(patMode);
      // --- D15. An Edge axis is picked as an edge, and a mirror face as a face: the pick mode follows the choice.
      const wants = patMode.dataset.axis === "pick" ? "#modelPickEdge" : patMode.dataset.plane === "face" ? "#modelPickFace" : null;
      if (wants && document.querySelector(wants)?.getAttribute("aria-pressed") !== "true") document.querySelector<HTMLButtonElement>(wants)?.click();
      syncFields();
      refreshGhost();
      refreshNote();
      hooks?.paramsChanged();
      return;
    }
    if (target?.closest("#modelPathAdd")) {
      pushPathPoint([num("#modelPatPx"), num("#modelPatPy"), num("#modelPatPz")]);
      paintPathList();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    if (target?.closest("#modelPathDrop")) {
      const last = dropPathPoint();
      if (last) writeFields(["modelPatPx", "modelPatPy", "modelPatPz"], last);
      paintPathList();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    // --- end A4 ---
    // --- docs/plan-kicad-parts.md D8. Corner or Centre: X, Y, Z change to the new point, so the tool stays where it is.
    const placeMode = target?.closest<HTMLButtonElement>("#modelPlaceBy [data-place-by]");
    if (placeMode) {
      if (placeMode.getAttribute("aria-pressed") === "true") return;
      const origin = fieldPrimitive().origin;
      paintModeGroup(placeMode);
      writePlaceFrom(origin);
      syncFields();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    const featureMode = target?.closest<HTMLButtonElement>("#modelFeatShape [data-shape], #modelFeatFrom [data-from], #modelTexPattern [data-pattern], #modelArrCell [data-cell], #modelArrFit [data-fit], #modelRibAlong [data-along], #modelFeatOp [data-op], #modelTextAlign [data-align], #modelTextWay [data-way], #modelTextDir [data-dir], #modelTextWrap [data-wrap], #modelTextOp [data-op], #modelTextFont [data-font], #modelTextStyle [data-style], #modelChamferForm [data-chamfer-form], #modelFilletProfile [data-fillet-profile], #modelBlendContinuity [data-blend-continuity]");
    if (featureMode) {
      // --- Text with real fonts: a style the font cannot make says why, and changes nothing.
      if (featureMode.getAttribute("aria-disabled") === "true") {
        const why = featureMode.dataset.tip || featureMode.title;
        if (why) pushToast(why, "info");
        return;
      }
      paintModeGroup(featureMode);
      // A new font changes which styles it allows and what the sample shows.
      if (featureMode.closest("#modelTextFont")) {
        // A Hershey font spaces itself: moving to or from Stroke and Line moves the Spacing field only if it still holds the other's default.
        const spaceField = document.querySelector<HTMLInputElement>("#modelTextSpace");
        const heightNow = Number(document.querySelector<HTMLInputElement>("#modelTextHeight")?.value) || 6;
        const fontNow = featureMode.dataset.font;
        if (spaceField && !isOutlineFont(fontNow) && !isUserFont(fontNow)) {
          const other = defaultPenGap(isHersheyFont(fontNow) ? "stroke" : "hershey-simplex", heightNow);
          if (Math.abs(Number(spaceField.value) - other) < 0.051) spaceField.value = String(Math.round(defaultPenGap(fontNow, heightNow) * 10) / 10);
        }
        // A style the new font cannot make (a bold the stencil lacks) goes back to Regular, not to a refusal.
        const chosen = fontById(featureMode.dataset.font);
        const user = userFontView(featureMode.dataset.font);
        const style = panelChoices("text").style;
        if (chosen && styleRefusal(chosen, style)) paintNamed("modelTextStyle", "style", "regular");
        // --- Text milestone 4: a font of the person's has the styles its file has; a variable font takes its weight from the field.
        if (user && (userStyleRefusal(user, style) || (user.weight && (style === "bold" || style === "bold-italic")))) paintNamed("modelTextStyle", "style", user.weight && style === "bold-italic" ? "italic" : "regular");
        if (user?.weight) {
          const field = document.querySelector<HTMLInputElement>("#modelTextWeight");
          if (field && !(Number(field.value) >= user.weight.min && Number(field.value) <= user.weight.max)) field.value = String(user.weight.default);
        }

        paintTextFont();
      }
      syncFields();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    // --- end A3 ---
    const toolButton = target?.closest<HTMLButtonElement>(".model-tool[data-tool]");
    if (toolButton?.dataset.tool) {
      if (toolButton.getAttribute("aria-disabled") === "true") {
        const why = toolButton.dataset.tip || toolButton.title;
        if (why) pushToast(why, "info");
        return;
      }
      // Check's list is in Prepare. This button opens that list.
      if (toolButton.dataset.tool === "check") {
        openPrepareCheck();
        return;
      }
      toggleTool(toolButton.dataset.tool as ModelTool);
      return;
    }
    const op = target?.closest<HTMLButtonElement>("#modelFuse, #modelCut, #modelCommon");
    if (op) setBoolOp(op.id);
    const object = target?.closest<HTMLButtonElement>("#modelObjects [data-object]")?.dataset.object;
    if (object) pickJoinTool(object);
    const kind = target?.closest<HTMLButtonElement>("#modelPrim [data-kind]")?.dataset.kind;
    if (isPrimitiveKind(kind)) setPrimitive(kind, false);
    if (kind === "object") setWithObject(true);
    const across = target?.closest<HTMLButtonElement>("#modelCorners, #modelFlats");
    if (across) setAcross(across.id === "modelFlats");
    const plane = target?.closest<HTMLButtonElement>("#modelPlaneModes [data-plane]");
    if (plane) setPlaneMode(plane.dataset.plane as PlaneMode);
    const wp = target?.closest<HTMLButtonElement>("#modelWpModes [data-wp]")?.dataset.wp;
    if (wp === "global" || wp === "bed" || wp === "face") setWpSource(wp);
    // --- docs/plan-kicad-parts.md D9. A named plane, or Flip, through the frame's origin.
    const named = target?.closest<HTMLButtonElement>("#modelWpPlanes [data-wp-plane]")?.dataset.wpPlane;
    if (isPlaneName(named)) setWpPlane(named, document.querySelector("#modelWpFlip")?.getAttribute("aria-pressed") === "true");
    if (target?.closest("#modelWpFlip")) flipWpPlane();
    const frame = target?.closest<HTMLButtonElement>("#modelPlaceFrame [data-place-frame]")?.dataset.placeFrame;
    if (frame === "part" || frame === "model") {
      hooks?.setPlaceFrame(frame);
      syncPlaceFields(true);
    }
    // --- A5. ---
    const edgeMode = target?.closest<HTMLButtonElement>("#modelEdgeModes [data-edge-mode]")?.dataset.edgeMode;
    if (edgeMode === "picked" || edgeMode === "step") setEdgeSource(edgeMode);
    const edgeWhich = target?.closest<HTMLButtonElement>("#modelEdgeFilter [data-edge-filter]")?.dataset.edgeFilter;
    if (isEdgeFilter(edgeWhich)) setEdgeFilter(edgeWhich);
    if (target?.closest("#modelWpPrint")) {
      hooks?.printWUp();
      refreshWpPrint();
    }
  });
  document.querySelector("#modelCancel")?.addEventListener("click", () => closeTool());
  // Check's list lives in Prepare. Model's button opens it.
  document.querySelector("#modelPanel")?.addEventListener("change", (ev) => {
    // An open card hears its own fields.
    if (card) return;
    if (ev.target instanceof HTMLSelectElement && ev.target.closest("#modelAlign")) {
      alignPicked(ev.target);
      return;
    }
    // Settle on the bed is Prepare's preference: one switch in two places.
    if (ev.target instanceof HTMLInputElement && ev.target.id === "modelSettleOn") {
      setSettleOn(ev.target.checked);
      const prepare = document.querySelector<HTMLInputElement>("#settleOn");
      if (prepare) prepare.checked = ev.target.checked;
      return;
    }
    // --- A5. The step list and the step number are the same step. ---
    if (ev.target instanceof HTMLSelectElement && ev.target.id === "modelEdgeStep") {
      const id = Number(ev.target.value);
      if (Number.isInteger(id) && id >= 0) writeEdgeStep(id);
      return;
    }
    if (ev.target instanceof HTMLElement && HOLE_CHOICES.has(ev.target.id)) {
      holeChoiceChanged(ev.target.id);
      return;
    }
    // --- A2 shell: the closed box ignores picks. It changes the op at once, as a hole's boxes do. ---
    if (ev.target instanceof HTMLElement && ev.target.id === "modelShellClosed") {
      refreshNote();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    // A gear's bore shape shows or hides the D bore's Flat, and changes the ghost at once.
    if (ev.target instanceof HTMLElement && (ev.target.id === "modelGearBoreShape" || ev.target.id === "modelGearKind")) {
      syncFields();
      refreshGhost();
      keepNewSolidInView();
      refreshApply();
      refreshNote();
      hooks?.paramsChanged();
      return;
    }
    // A part's kind, nominal, fit, article, section, hollow, spring, or bearing selects change the row, the fields and the ghost at once.
    if (ev.target instanceof HTMLElement && (ev.target.id === "modelPartKind" || ev.target.id === "modelPartNominal" || ev.target.id === "modelShaftFit" || ev.target.id === "modelPartArticle" || ev.target.id === "modelPartHollow" || ev.target.id === "modelPartHoleFor" || ev.target.id === "modelPartSection" || ev.target.id === "modelPartEnds" || ev.target.id === "modelPartHand" || ev.target.id === "modelPartPrintMode" || ev.target.id === "modelPartBearingType" || ev.target.id === "modelPartBearingForm" || ev.target.id === "modelPartVariant" || ev.target.id === "modelPartBearingSize" || ev.target.id === "modelPartShields" || ev.target.id === "modelPartCage" || ev.target.id === "modelPartSeat" || ev.target.id === "modelPartSeatFit")) {
      if (ev.target.id === "modelPartKind") onPartKind();
      if (ev.target.id === "modelPartArticle") onHeatArticle();
      if (ev.target.id === "modelPartHoleFor") onHoleFor();
      if (ev.target.id === "modelPartSection") onVSection();
      if (ev.target.id === "modelPartEnds") syncSpringDefaultFree();
      if (ev.target.id === "modelPartPrintMode") onSpringPrintMode();
      if (ev.target.id === "modelPartBearingType") onBearingType();
      if (ev.target.id === "modelPartBearingForm") onBearingForm();
      if (ev.target.id === "modelPartBearingSize" || ev.target.id === "modelPartCage") onBearingSize();
      if (ev.target.id === "modelPartSeatFit") ev.target.dataset.picked = "1";
      if (ev.target.id === "modelPartShields") onBearingShields();
      syncFields();
      refreshGhost();
      keepNewSolidInView();
      refreshApply();
      refreshNote();
      hooks?.paramsChanged();
      return;
    }
    if (ev.target instanceof HTMLElement && ev.target.id === "modelChamferFlip") {
      paintChamferSide();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    if (ev.target instanceof HTMLElement && ev.target.id === "modelFilletVariable") {
      syncFields();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    // --- A4. Align to the path changes the group at once. ---
    if (ev.target instanceof HTMLElement && (ev.target.id === "modelPatAlign" || ev.target.id === "modelPatCombine")) {
      refreshNote();
      refreshGhost();
      hooks?.paramsChanged();
      return;
    }
    keepNewSolidInView();
    // A typed tilt past the limit shows the limit the plane already uses.
    const input = ev.target instanceof HTMLInputElement && (ev.target.id === "modelTiltA" || ev.target.id === "modelTiltB") ? ev.target : null;
    if (input && clampTilt(Number(input.value)) !== Number(input.value)) {
      input.value = String(clampTilt(Number(input.value)));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    // A number settled (Tab, or leaving the field): its check goes now, not after the pause kept for typing.
    hooks?.probeNow();
    // --- A7 model check ---
    if (tool === "check") queueModelCheck(false);
  });
  document.querySelector("#modelPanel")?.addEventListener("input", (ev) => {
    if (card) return;
    if (ev.target instanceof Element && ev.target.closest("#modelAlign")) return;
    const typed = ev.target instanceof HTMLElement ? ev.target.id : "";
    if (typed === "modelAx" || typed === "modelAy" || typed === "modelAz") {
      measureEnds.A = null;
      clearMeasureHit("A");
    }
    if (typed === "modelBx" || typed === "modelBy" || typed === "modelBz") {
      measureEnds.B = null;
      clearMeasureHit("B");
    }
    if (tool === "measure" && (typed === "modelAx" || typed === "modelAy" || typed === "modelAz" || typed === "modelBx" || typed === "modelBy" || typed === "modelBz")) refreshNote();
    // A box or the screw list changes on `change`, all at once.
    if (ev.target instanceof HTMLElement && (HOLE_CHOICES.has(ev.target.id) || ev.target.id === "modelShellClosed" || ev.target.id === "modelChamferFlip" || ev.target.id === "modelFilletVariable" || ev.target.id === "modelGearBoreShape" || ev.target.id === "modelGearKind" || ev.target.id === "modelPartKind" || ev.target.id === "modelPartNominal" || ev.target.id === "modelShaftFit" || ev.target.id === "modelPartArticle" || ev.target.id === "modelPartHollow" || ev.target.id === "modelPartHoleFor" || ev.target.id === "modelPartSection" || ev.target.id === "modelPartEnds" || ev.target.id === "modelPartHand" || ev.target.id === "modelPartPrintMode" || ev.target.id === "modelPartBearingType" || ev.target.id === "modelPartBearingForm" || ev.target.id === "modelPartVariant" || ev.target.id === "modelPartBearingSize" || ev.target.id === "modelPartShields" || ev.target.id === "modelPartCage" || ev.target.id === "modelPartSeat" || ev.target.id === "modelPartSeatFit")) return;
    if (ev.target instanceof HTMLInputElement && partKindNow() === "bearing" && ["modelPartBore", "modelPartDiameter", "modelPartBearingWidth", "modelPartElements", "modelPartElementDiameter", "modelPartElementLength"].includes(ev.target.id)) {
      if (partFields().nominal === "custom") {
        const size = document.querySelector<HTMLSelectElement>("#modelPartBearingSize");
        if (size) size.value = "custom";
        paintBearingForms("custom", bearingFormNow());
      }
    }
    if (ev.target instanceof HTMLInputElement && (ev.target.id === "modelPartLength" || ev.target.id === "modelPartDiameter" || ev.target.id === "modelPartBore" || ev.target.id === "modelPartFreeLength" || ev.target.id === "modelPartPrintLength")) ev.target.dataset.touched = "1";
    if (ev.target instanceof HTMLInputElement && (ev.target.id === "modelPartWire" || ev.target.id === "modelPartDiameter" || ev.target.id === "modelPartCoils")) syncSpringDefaultFree();
    if (tool === "place") {
      placeChanged(ev.target instanceof HTMLElement ? ev.target.id : "", "typed");
      return;
    }
    if (tool === "workplane") {
      const id = ev.target instanceof HTMLElement ? ev.target.id : "";
      if ((WP_FIELDS as readonly string[]).includes(id)) workplaneChanged([id], [num(`#${id}`)], "typed");
      return;
    }
    if (tool === "split") syncSplitField();
    if (tool === "hole") paintScrew();
    // --- Text with real fonts: the sample line under the picker follows the typing.
    if (tool === "text" && (typed === "modelFeatText" || typed === "modelTextWeight")) paintTextFont();
    // --- A5. A typed step number follows the list, and the line names that row. ---
    if (ev.target instanceof HTMLElement && ev.target.id === "modelEdgeNode") syncEdgeSelect();
    // --- A4. The path fields edit the last point. ---
    if (tool === "pattern" && ev.target instanceof HTMLElement && (ev.target.id === "modelPatPx" || ev.target.id === "modelPatPy" || ev.target.id === "modelPatPz")) {
      if (pathPointCount() > 0) setLastPathPoint([num("#modelPatPx"), num("#modelPatPy"), num("#modelPatPz")]);
      paintPathList();
    }
    refreshGhost();
    // A gear's or part's numbers are checked here as they are typed: the note says what is wrong and Apply waits.
    if ((primitiveKind() === "gear" || primitiveKind() === "part") && (tool === "create" || tool === "boolean")) {
      if (primitiveKind() === "part") paintPartNote();
      refreshApply();
      refreshNote();
    }
    hooks?.paramsChanged(true);
    // --- A7 model check ---
    if (tool === "check") queueModelCheck(true);
  });
  document.querySelector("#modelPrim")?.addEventListener("keydown", (ev) => onPrimKey(ev as KeyboardEvent));
  document.querySelector("#modelFeatureMenu")?.addEventListener("keydown", (ev) => onFeatureMenuKey(ev as KeyboardEvent));
  document.querySelector("#modelObjects")?.addEventListener("keydown", (ev) => onObjectKey(ev as KeyboardEvent));
  bindScrub();
  bindExpressions();
  fx.model?.onHandleDrag(onHandleDrag);
  const grab: ModelGrabHooks = {
    ready: () => tool === "place" && !card && !edit && !!hooks?.grabReady(),
    select: (id) => hooks?.openObject(id),
    frame: (id) => hooks?.frameObject(id),
    start: () => !!hooks?.grabStart(),
    move: (pose) => hooks?.grabMove(pose),
    end: () => hooks?.grabEnd(),
    cancel: () => hooks?.grabCancel(),
    hint: (over) => paintGrabHint(over),
  };
  fx.model?.onGrab(grab);
  const alignRow = document.querySelector<HTMLElement>("#modelAlign");
  alignRow?.addEventListener("focusin", () => fx.model?.markAlignTarget(modelAlignPick.to || null));
  alignRow?.addEventListener("focusout", (ev) => {
    if (!(ev.relatedTarget instanceof Node && alignRow.contains(ev.relatedTarget))) fx.model?.markAlignTarget(null);
  });
  fx.model?.onObjectPick((id: string) => {
    if (!pickJoinTool(id)) hooks?.notATool(id);
  });
  window.addEventListener("keydown", onEnter, true);
  // --- A3 composite features ---
  showFeatureButton(rememberedFeature());
  document.addEventListener("pointerdown", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (target?.closest("#modelFeature")) return;
    closeFeatureMenu();
  });
  // --- end A3 ---
  document.querySelector("#modelPartUseCurrentLength")?.addEventListener("click", () => {
    const btn = document.querySelector<HTMLButtonElement>("#modelPartUseCurrentLength");
    if (!btn || btn.getAttribute("aria-disabled") === "true") return;
    const len = hooks?.seatedSpringLength?.();
    if (!(len && Number.isFinite(len) && len > 0)) return;
    const mode = document.querySelector<HTMLSelectElement>("#modelPartPrintMode");
    const printLen = document.querySelector<HTMLInputElement>("#modelPartPrintLength");
    if (mode) mode.value = "typed";
    if (printLen) {
      printLen.value = String(Math.round(len * 100) / 100);
      printLen.dataset.touched = "1";
    }
    syncFields();
    refreshGhost();
    paintPartNote();
    refreshApply();
    refreshNote();
    hooks?.paramsChanged(true);
  });
  syncFields();
  refreshTools();
}

/**
 * --- Split to print (D10). A card opened from the Features menu that is not a rail tool: while it is open it owns the
 * tool pane, the ghost and the handles, as a tool does, and Esc, Cancel, or another tool close it.
 */
export interface ModelCard {
  id: string;
  title: string;
  ghost(): ModelGhost | null;
  handles(): DragHandle[];
  drag(drag: HandleDrag): void;
  /** The card left the pane: Esc, Cancel, another tool, or a solid that can no longer be edited. */
  closed(): void;
  /** Esc, before it closes the card: true when the card took it (a running job stopped, a pick ended). */
  escape?(): boolean;
}

let card: ModelCard | null = null;

export function openModelCard(next: ModelCard) {
  if (card && card !== next) closeModelCard();
  if (tool) closeTool();
  card = next;
  closeFeatureMenu();
  paintOpenTool(next.id, next.title);
  const panel = document.querySelector<HTMLElement>("#modelPanel");
  if (panel) {
    panel.dataset.card = next.id;
    panel.hidden = false;
  }
  const cancel = document.querySelector("#modelCancel");
  if (cancel) cancel.textContent = "Cancel";
  refreshGhost();
  hooks?.paramsChanged();
}

export function closeModelCard() {
  const was = card;
  if (!was) return;
  card = null;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("#modelPanel")) active.blur();
  const panel = document.querySelector<HTMLElement>("#modelPanel");
  if (panel) {
    delete panel.dataset.card;
    if (!tool) panel.hidden = true;
  }
  if (!tool) paintOpenTool(null);
  fx.model?.setGhost(null);
  fx.model?.setHandles([]);
  if (!tool) fx.model?.setPreview(null);
  was.closed();
  refreshGhost();
  hooks?.paramsChanged();
}

/**
 * --- Plugins (D13). The open card's preview: a shape drawn in place of the solid while the card is open, as a tool's
 * dry-run is. Null, or the card closing, draws the solid again.
 */
export function setModelCardPreview(next: ModelSolid | null) {
  if (!card && next) return;
  fx.model?.setPreview(next);
}

/** The open card's id, or null. */
export function modelCardOpen(): string | null {
  return card?.id ?? null;
}

/** The card's numbers changed: its ghost and handles follow. */
export function refreshModelCard() {
  if (card) refreshGhost();
}

/** Esc cancels the open tool first, and clears the selection when no tool is open. */
export function escapeModel() {
  // --- A3 composite features: the menu closes before the tool does. ---
  if (featureMenuOpen()) {
    closeFeatureMenu();
    return;
  }
  // --- end A3 ---
  if (card) {
    // A card may take Esc for itself first: Auto ribs stops a running plan, or ends a pick, before it closes.
    if (card.escape?.()) return;
    closeModelCard();
    return;
  }
  if (tool) {
    closeTool();
    return;
  }
  hooks?.clearSelection();
}

export function closeModelTool() {
  closeTool();
}

export function syncModelChrome(next: readonly ModelPickRef[]) {
  picks = next.map((pick) => ({ kind: pick.kind, index: pick.index }));
  // A new face to cut from: the plane starts in the middle of the part behind it.
  if (tool === "split" && splitMode() === "face" && lastFace(picks) !== seatedFace) applySplitDefaults();
  if (tool === "workplane" && wpMode() === "face" && lastFace(picks) !== seatedWpFace) applyWpFace();
  // --- Text on a cylinder or a cone: Direction, Flip and the anchor show for a round face, U and V for a flat one.
  if (tool === "text") syncFields();
  refreshTools();
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
  // --- P3 context bar --- the selection the bar reads. A number change does not come through here.
  contextSelection?.();
}

/** --- P3 context bar --- The picks on screen changed. */
let contextSelection: (() => void) | null = null;
export function onModelSelection(cb: () => void) {
  contextSelection = cb;
}

export function refreshModelGhost() {
  refreshGhost();
}

/** --- A7 model check --- The open solid changed while Check stays open. */
export function refreshModelCheck() {
  rerunModelCheck();
}

/** The open solid changed. A split plane goes back to the new middle, untilted. */
export function syncModelSolid() {
  if (tool === "split") {
    writeFields(["modelTiltA", "modelTiltB"], [0, 0]);
    applySplitDefaults();
  }
  // --- D19. Undo, Redo or a jump changed the steps a blend can take its edges from.
  if (tool === "fillet" || tool === "chamfer") fillEdgeStepList();
  refreshTools();
  refreshApply();
  refreshNote();
}

export function openModelTool(): ModelTool | null {
  return tool;
}

/** S6. Open the NURBS tool on the open part, for History Edit of a NURBS step. */
export function openSculptTool() {
  if (tool !== "sculpt") toggleTool("sculpt");
}

/** Whether the open shape can be edited. Surfaces only can be measured and placed, so the edit tools turn off. */
/** An open sheet keeps Patch and Blend available. A closed solid does not use this. */
export function setSheetMode(next: boolean) {
  sheetMode = next;
  // On a solid these two stay in the Features menu, so the rail keeps the height the layout specs measure.
  for (const id of ["#modelToolPatch", "#modelToolBlend", "#modelToolNurbs"]) {
    document.querySelector<HTMLElement>(id)?.toggleAttribute("hidden", !next);
  }
  refreshTools();
}

export function setModelEditable(next: boolean) {
  editable = next;
  if (!editable && card) closeModelCard();
  if (!editable && tool && !KEEPS_SOLID.has(tool) && !(sheetMode && SHEET_TOOLS.has(tool))) closeTool();
  refreshTools();
}

/** A tool's step is looked at in History (`why` says so in each tool's tip): every tool but New solid waits. Null lets them go. */
export function setModelLocked(why: string | null) {
  if (locked === why) return;
  locked = why;
  if (why && card) closeModelCard();
  if (why && tool && tool !== "create") closeTool();
  refreshTools();
}

/**
 * The shape the latest dry-run built, as Apply would commit it, drawn in place of the solid while the tool is open, as
 * Scale draws its result; null draws the solid as it is, as after a failed check. While a fresh shape is up, the hole's
 * and the blend's own stand-ins give way to it; a boolean keeps its tool's outline, and the handles stay.
 */
export function setModelPreview(next: ModelSolid | null) {
  const was = previewFresh();
  // The view draws a shape it already shows once, and draws it again after a new solid cleared it.
  // P1: a face drag previews with no tool panel open.
  preview = tool || allowPullPreview ? next : null;
  fx.model?.setPreview(preview);
  if (previewFresh() !== was) refreshGhost();
}

/** The modeler is busy with an edit or a jump: Apply is off until it is done. */
export function setModelWaiting(next: boolean) {
  // Always repaint. The disabled look waits out a short build, so waiting can stay true while the look changes.
  waiting = next;
  refreshApply();
}

/** The latest kernel dry-run for the open tool. Null clears it. */
export function setModelProbe(next: ProbeView) {
  const was = previewFresh();
  // --- A3 composite features: a failed step of a group recolours that piece, even when no preview was showing. ---
  const failed = probe?.phase === "done" ? probe.failedStep : undefined;
  probe = next;
  const failedNow = probe?.phase === "done" ? probe.failedStep : undefined;
  refreshApply();
  refreshNote();
  // A stand-in the checked shape hid comes back while new numbers are checked.
  if (previewFresh() !== was || failed !== failedNow) refreshGhost();
  // --- end A3 ---
}

/** The last depth of a texture and of the other features, and which of them the Depth field holds now. */
const featureDepths: Record<"texture" | "other", { value: number; expr?: string }> = { texture: { value: 0.6 }, other: { value: 2 } };
let depthGroup: keyof typeof featureDepths = "other";

/** Open `next`, or close it when it is open. Opening another tool ends an edit, which takes the view back. */
function toggleTool(next: ModelTool, editing = false) {
  if (card) closeModelCard();
  // --- F4. Leaving Hole drops the one-hole-per-point layout. Opening Hole keeps a count set just before. ---
  if (next !== "hole") clearSketchHoles();
  if (tool === next && !editing) {
    closeTool();
    return;
  }
  // --- A4. Leaving Pattern or Mirror clears the history marks. Opening the other one seeds them again below. ---
  if (isRepeatTool(tool) && tool !== next) {
    resetRepeatDraft();
    paintRepeatSources([]);
  }
  // --- A7 model check --- switching tools does not go through closeTool, so the outline has to go here.
  if (tool === "check") closeModelCheck();
  if (edit && !editing) closeTool();
  tool = next;
  // --- D29. History stops picking steps to repeat once another tool is open.
  if (!isRepeatTool(next)) paintRepeatSources([]);
  // --- A3 composite features: the button shows the feature just opened, and a click picks a face. ---
  // --- A4. Pattern and Mirror share that button. A click picks a face, for a path point or a mirror face. ---
  // --- D38. A texture's groove depth is its own (0.6 by default, as the MCP's): the shared Depth field swaps between
  // the texture's and the other features' last depth when the tool changes between them.
  if (isFeatureTool(next)) {
    const group = next === "texture" ? "texture" : "other";
    if (group !== depthGroup && !editing) {
      const field = document.querySelector<HTMLInputElement>("#modelFeatDepth");
      featureDepths[depthGroup] = { value: num("#modelFeatDepth"), expr: field?.dataset.expr };
      const next = featureDepths[group];
      writeFields(["modelFeatDepth"], [next.value]);
      if (next.expr) restoreFieldExprs({ modelFeatDepth: next.expr });
    }
    depthGroup = group;
  }
  if (isFeatureTool(next) || isRepeatTool(next)) {
    // E3. Pattern and Mirror have their own rail buttons; the Features button keeps to the features.
    if (isFeatureTool(next)) {
      showFeatureButton(next);
      rememberFeature(next);
    }
    if (document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  if (isRepeatTool(next) && !editing) {
    resetRepeatDraft();
    paintPathList();
    const box = hooks?.solidBox();
    if (box) {
      const centre: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      writeFields(["modelPatCx", "modelPatCy", "modelPatCz", "modelMirX", "modelMirY", "modelMirZ"], [...centre, ...centre]);
    }
    hooks?.seedRepeat();
  }
  // --- end A3 ---
  paintOpenTool(next);
  document.querySelectorAll<HTMLButtonElement>(".model-tool[data-tool]:not([role=menuitem])").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.tool === next ? "true" : "false");
  });
  document.querySelector("#modelPanel")?.toggleAttribute("hidden", false);
  if ((next === "fillet" || next === "chamfer") && document.querySelector("#modelPickEdge")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector<HTMLButtonElement>("#modelPickEdge")?.click();
  }
  if (next === "split") {
    // A tilt is about the part it was set on, so the tool opens square to its base.
    writeFields(["modelTiltA", "modelTiltB"], [0, 0]);
    applySplitDefaults();
  }
  if (next === "hole") {
    applyHoleDefaults();
    // The hole drills into the face clicked last, so a click picks faces.
    if (document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  // --- D26. Closed inside is asked per shell, as Keep the tool object is: it opens off. An edit fills its own.
  if (next === "shell" && !editing) setShellClosed(false);
  // --- A2 shell: open faces are face picks. ---
  if (next === "shell" && document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  if (next === "draft" && document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  // Keep the tool object is asked per op: it opens off.
  if (next === "boolean") resetKeepTool();
  if (next === "measure") applyMeasureDefaults();
  if (next === "workplane") {
    wpProblem = null;
    wpAwaitsFace = false;
    // Only a face picked from here on moves the frame.
    seatedWpFace = lastFace(picks);
    syncWorkplaneFields(true);
  }
  // Place, the workplane, and Check change nothing on Apply, so the button only closes the tool. NURBS commits each
  // drag on release, so there is nothing left to apply or to cancel either: its one button is Done, and Undo takes a
  // drag back.
  const cancel = document.querySelector("#modelCancel");
  if (cancel) cancel.textContent = next === "place" || next === "workplane" || next === "check" || next === "sculpt" ? "Done" : "Cancel";
  const apply = document.querySelector("#modelApply");
  if (apply) apply.textContent = editing ? "Update" : next === "create" ? "Create" : "Apply";
  // --- A5. A fillet opened fresh starts on picked edges. An edit fills its own mode next. ---
  if ((next === "fillet" || next === "chamfer") && !editing) resetEdgeSource();
  // The edit's own numbers go in before anything reads the fields.
  if (editing) fillEdit();
  paintPrimRow();
  syncFields();
  renderJoinChoices();
  fx.model?.setObjectPicking(picksObject());
  syncPlaceFields();
  refreshTools();
  refreshApply();
  refreshNote();
  refreshGhost();
  // With nothing open, the view goes to where the new solid lands.
  if (next === "create" && !hooks?.solidBox()) hooks?.frameNewSolid(fieldPrimitive());
  hooks?.paramsChanged();
  document.dispatchEvent(new CustomEvent("lime-nurbs"));
}

/**
 * Edit a step: its tool opens with the numbers it was applied with, under a header naming it, and Apply reads Update.
 * A join keeps its tool object, so only its op and Keep the tool object can change.
 */
export function openEditTool(panel: EditPanel, head: string) {
  if (tool) closeTool();
  edit = { panel, head, before: { primKind, withObject, joinTool, hole: holeBoxes(), feature: panelChoices(isFeatureTool(tool) ? tool : undefined), repeat: panelRepeatChoices(), shellClosed: shellClosed() } };
  if (panel.primitive) primKind = panel.primitive;
  withObject = !!panel.join;
  joinTool = null;
  toggleTool(panel.tool, true);
}

/** The edited step's numbers into the panel: its op's buttons, then its fields, over the defaults the tool opened with. */
function fillEdit() {
  const panel = edit?.panel;
  if (!panel) return;
  if (panel.boolOp) paintBoolOp(`model${{ fuse: "Fuse", cut: "Cut", common: "Common" }[panel.boolOp]}`);
  if (panel.flats !== undefined) paintAcross(panel.flats);
  if (panel.primitive === "gear") {
    const shape = document.querySelector<HTMLSelectElement>("#modelGearBoreShape");
    if (shape) shape.value = panel.boreShape ?? "round";
    const kind = document.querySelector<HTMLSelectElement>("#modelGearKind");
    if (kind) kind.value = panel.rack ? "rack" : panel.ring ? "ring" : "external";
  }
  if (panel.primitive === "part") {
    const kind = document.querySelector<HTMLSelectElement>("#modelPartKind");
    if (kind && panel.partKind) kind.value = panel.partKind;
    const nominal = document.querySelector<HTMLSelectElement>("#modelPartNominal");
    if (nominal && panel.nominal) nominal.value = panel.nominal;
    const article = document.querySelector<HTMLSelectElement>("#modelPartArticle");
    if (article && panel.article) article.value = panel.article;
    const fit = document.querySelector<HTMLSelectElement>("#modelShaftFit");
    if (fit && panel.fit) fit.value = panel.fit;
    const section = document.querySelector<HTMLSelectElement>("#modelPartSection");
    if (section && panel.section) section.value = panel.section;
    const ends = document.querySelector<HTMLSelectElement>("#modelPartEnds");
    if (ends && panel.ends) ends.value = panel.ends;
    const hand = document.querySelector<HTMLSelectElement>("#modelPartHand");
    if (hand && panel.hand) hand.value = panel.hand;
    const printMode = document.querySelector<HTMLSelectElement>("#modelPartPrintMode");
    if (printMode && panel.partKind === "spring") printMode.value = panel.printTyped ? "typed" : "free";
    if (panel.partKind === "bearing") {
      const bType = document.querySelector<HTMLSelectElement>("#modelPartBearingType");
      if (bType) bType.value = panel.rolling ?? "ball";
      paintBearingForms(panel.nominal ?? "608", panel.form);
      paintBearingSizes(panel.nominal ?? "608");
      const variant = document.querySelector<HTMLSelectElement>("#modelPartVariant");
      if (variant) variant.value = panel.variant ?? "reference";
      const bShields = document.querySelector<HTMLSelectElement>("#modelPartShields");
      if (bShields) bShields.value = panel.shields || "none";
      const bCage = document.querySelector<HTMLInputElement>("#modelPartCage");
      if (bCage) bCage.checked = panel.cage !== false;
      const bSeat = document.querySelector<HTMLInputElement>("#modelPartSeat");
      if (bSeat) bSeat.checked = !!panel.seat;
      const bSeatFit = document.querySelector<HTMLSelectElement>("#modelPartSeatFit");
      if (bSeatFit) {
        delete bSeatFit.dataset.picked;
        if (panel.seat) { bSeatFit.value = panel.seat; bSeatFit.dataset.picked = "1"; }
        else syncBearingDefaultFit();
      }
    }
    const holeFor = document.querySelector<HTMLSelectElement>("#modelPartHoleFor");
    if (holeFor && panel.holeFor) {
      holeFor.value = panel.holeFor;
      if (panel.holeFor !== "free") holeFor.dataset.screw = panel.holeFor;
    }
    const hollow = document.querySelector<HTMLInputElement>("#modelPartHollow");
    if (hollow && panel.hollow !== undefined) hollow.checked = panel.hollow;
    const length = document.querySelector<HTMLInputElement>("#modelPartLength");
    const diameter = document.querySelector<HTMLInputElement>("#modelPartDiameter");
    if (panel.partKind === "heat-set") {
      const row = heatRow(panel.article);
      const storedL = panel.fields.modelPartLength;
      const storedD = panel.fields.modelPartDiameter;
      if (length && row && storedL !== undefined && Math.abs(storedL - row.l) > 1e-6) length.dataset.touched = "1";
      if (diameter && row && storedD !== undefined && Math.abs(storedD - (row.d1 + 2 * row.w)) > 1e-6) diameter.dataset.touched = "1";
    } else if (panel.partKind === "v") {
      const row = vRow(panel.section);
      const storedD = panel.fields.modelPartDiameter;
      if (diameter && row && storedD !== undefined && Math.abs(storedD - row.ddDefault) > 1e-6) diameter.dataset.touched = "1";
    } else if (panel.partKind === "spring") {
      const freeLen = document.querySelector<HTMLInputElement>("#modelPartFreeLength");
      const printLen = document.querySelector<HTMLInputElement>("#modelPartPrintLength");
      if (freeLen) {
        if (panel.freeDefault) delete freeLen.dataset.touched;
        else freeLen.dataset.touched = "1";
      }
      if (printLen) {
        if (panel.printTyped) printLen.dataset.touched = "1";
        else delete printLen.dataset.touched;
      }
    } else if (length) length.dataset.touched = "1";
  }
  if (panel.plane) paintPlaneMode(panel.plane.mode);
  if (panel.hole) setHoleBoxes(panel.hole.through, panel.hole.counterbore);
  // --- A5. A stored step pick opens on that step; picked edges stay picked. ---
  if (panel.step) {
    setEdgeFilter(panel.step.filter, true);
    setEdgeSource("step", { step: panel.step.fromNode, quiet: true });
  } else if (panel.tool === "fillet" || panel.tool === "chamfer") {
    setEdgeSource("picked", { quiet: true });
  }
  if (panel.tool === "chamfer") paintChamfer(panel.chamfer ?? { form: "equal", flip: false });
  if (panel.tool === "fillet") paintFillet(panel.fillet ?? { continuity: "g1", variable: false });
  // --- A2 shell ---
  if (panel.shellClosed !== undefined) setShellClosed(panel.shellClosed);
  if (panel.join) {
    const keep = document.querySelector<HTMLInputElement>("#modelKeepTool");
    if (keep) keep.checked = panel.join.keepTool;
  }
  // --- A3 composite features ---
  if (panel.feature) paintFeature(panel.feature);
  // --- end A3 ---
  // --- A4 pattern and mirror ---
  if (panel.repeat) paintRepeat(panel.repeat);
  // --- end A4 ---
  writeFields(Object.keys(panel.fields), Object.values(panel.fields));
  restoreFieldExprs(panel.exprs);
  for (const [id, value] of Object.entries(panel.fields)) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input) exact.set(id, { text: input.value, value });
  }
  // --- docs/plan-kicad-parts.md D8. A Boolean step opens with its stored origin shown as the panel's corner or centre.
  if (panel.tool === "boolean" && panel.fields.modelX !== undefined && panel.fields.modelY !== undefined && panel.fields.modelZ !== undefined) {
    const mode = document.querySelector<HTMLButtonElement>(`#modelPlaceBy [data-place-by="${editPlaceBy(panel.primitive, panel.exprs)}"]`);
    if (mode) paintModeGroup(mode);
    writePlaceFrom([panel.fields.modelX, panel.fields.modelY, panel.fields.modelZ]);
  }
  syncSplitField();
  const head = document.querySelector<HTMLElement>("#modelEditHead");
  if (head) {
    head.textContent = edit!.head;
    // A long label ellipsizes: the tip has it whole.
    head.dataset.tip = edit!.head;
    head.hidden = false;
    document.querySelector("#modelPanel")?.setAttribute("aria-labelledby", head.id);
  }
}

/** The step being edited, while its panel is open. */
export function editedPanel(): EditPanel | null {
  return edit?.panel ?? null;
}

/** Whether a click on a grey object picks Boolean's tool: never while a join is edited, since its tool stays. */
function picksObject(): boolean {
  return joinOpen() && !edit;
}

function closeTool() {
  if (card) closeModelCard();
  // --- F4. A closed Hole is a single hole again. ---
  clearSketchHoles();
  // --- A3 composite features ---
  closeFeatureMenu();
  // --- end A3 ---
  // --- A7 model check ---
  if (tool === "check") closeModelCheck();
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest("#modelPanel")) active.blur();
  const ended = edit;
  edit = null;
  exact.clear();
  // --- A5. The next fillet starts on picked edges. ---
  resetEdgeSource();
  if (ended) {
    ({ primKind, withObject, joinTool } = ended.before);
    setHoleBoxes(ended.before.hole.through, ended.before.hole.counterbore);
    // --- A3 composite features ---
    paintFeature(ended.before.feature);
    // --- end A3 ---
    // --- A4. The choices from before the edit, without marking history while the tool is closed. ---
    setRepeatDraft(ended.before.repeat);
    setShellClosed(ended.before.shellClosed);
    document.querySelector<HTMLElement>("#modelEditHead")?.toggleAttribute("hidden", true);
    // E3. The card is named by its title again.
    document.querySelector("#modelPanel")?.setAttribute("aria-labelledby", "modelPanelTitle");
    paintPrimRow();
  }
  if (!ended) resetRepeatDraft();
  tool = null;
  // --- A4. A closed tool repeats nothing. --- D29: painted once closed, so History shows the step on screen again.
  paintRepeatSources([]);
  paintOpenTool(null);
  document.querySelectorAll<HTMLButtonElement>(".model-tool[data-tool]:not([role=menuitem])").forEach((button) => {
    button.setAttribute("aria-pressed", "false");
  });
  document.querySelector("#modelPanel")?.toggleAttribute("hidden", true);
  probe = null;
  preview = null;
  fx.model?.setPreview(null);
  fx.model?.setRemovedFaces(false);
  fx.model?.markAlignTarget(null);
  refreshNote();
  fx.model?.setObjectPicking(false);
  fx.model?.setGhost(null);
  fx.model?.setHandles([]);
  if (ended) hooks?.editClosed();
  refreshDatum();
  hooks?.paramsChanged();
  document.dispatchEvent(new CustomEvent("lime-nurbs"));
}

/** Boolean is open on another object rather than a primitive. */
export function joinOpen(): boolean {
  return tool === "boolean" && withObject;
}

/** The object Boolean takes as its tool, while it is open on an object and one is picked. An edited join keeps its own. */
export function joinPick(): string | null {
  return picksObject() ? joinTool : null;
}

/** The History panel's Position row: Place opens, or stays open. */
export function openPlaceTool() {
  if (tool !== "place") document.querySelector<HTMLButtonElement>("#modelToolPlace:not(:disabled)")?.click();
}

/** Shift+G: Boolean, on another object. */
export function openJoinTool() {
  if (edit) closeTool();
  if (tool !== "boolean") document.querySelector<HTMLButtonElement>("#modelToolBoolean:not(:disabled)")?.click();
  if (tool === "boolean") setWithObject(true);
}

/**
 * The primitive row's choice: a primitive, or Object, last in the row and Boolean's only, so the panel gains no row. An
 * edited boolean stays a boolean with a primitive, and an edited join keeps its object, so the other choices hide.
 */
function paintPrimRow() {
  const object = joinOpen();
  document.querySelector("#modelPrim")?.setAttribute("aria-label", tool === "boolean" ? "Combine with" : "Primitive");
  document.querySelectorAll<HTMLButtonElement>("#modelPrim [data-kind]").forEach((button) => {
    const on = button.dataset.kind === "object" ? object : !object && button.dataset.kind === primKind;
    button.setAttribute("aria-checked", on ? "true" : "false");
    button.tabIndex = on ? 0 : -1;
    if (button.dataset.kind !== "object") button.hidden = !!edit?.panel.join;
  });
}

/** What Boolean combines the solid with: another object, or the primitive picked last. The other's fields hide. */
function setWithObject(on: boolean) {
  withObject = on;
  paintPrimRow();
  syncFields();
  renderJoinChoices();
  fx.model?.setObjectPicking(joinOpen());
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
}

/** Keep the tool object goes back off. */
export function resetKeepTool() {
  const keep = document.querySelector<HTMLInputElement>("#modelKeepTool");
  if (keep) keep.checked = false;
}

/** Take object `id` as the tool: from the list, or a click on it in the view. False when it is not on offer. */
function pickJoinTool(id: string): boolean {
  if (!picksObject() || !hooks?.joinChoices().some((choice) => choice.id === id)) return false;
  joinTool = id;
  renderJoinChoices();
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
  return true;
}

/** The plate changed: the list follows it, and a tool no longer on offer is no longer picked. */
export function refreshJoinChoices() {
  if (!joinOpen()) return;
  const before = joinTool;
  renderJoinChoices();
  if (before === joinTool) return;
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
}

function renderJoinChoices() {
  const list = document.querySelector<HTMLElement>("#modelObjects");
  if (!list || !joinOpen()) return;
  const fixed = edit?.panel.join;
  if (fixed) {
    list.removeAttribute("role");
    const note = document.createElement("p");
    note.className = "model-objects-empty";
    note.textContent = `The tool stays ${fixed.name}. To use another, delete this step and join again.`;
    list.replaceChildren(note);
    return;
  }
  const choices = hooks?.joinChoices() ?? [];
  if (joinTool && !choices.some((choice) => choice.id === joinTool)) joinTool = null;
  // An empty list is a sentence, not a group of choices.
  if (choices.length > 0) list.setAttribute("role", "radiogroup");
  else list.removeAttribute("role");
  if (choices.length === 0) {
    const empty = document.createElement("p");
    empty.className = "model-objects-empty";
    empty.textContent = "No other solid on the plate.";
    list.replaceChildren(empty);
    return;
  }
  const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.object : undefined;
  const first = joinTool ?? choices[0]!.id;
  list.replaceChildren(
    ...choices.map((choice) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "model-object";
      button.setAttribute("role", "radio");
      button.dataset.object = choice.id;
      button.dataset.tip = choice.name;
      button.setAttribute("aria-checked", choice.id === joinTool ? "true" : "false");
      button.tabIndex = choice.id === first ? 0 : -1;
      button.textContent = choice.name;
      return button;
    }),
  );
  if (focused) list.querySelector<HTMLElement>(`[data-object="${CSS.escape(focused)}"]`)?.focus();
}

/** Arrow keys move along the list and pick, as in any radio group. */
function onObjectKey(ev: KeyboardEvent) {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("#modelObjects [data-object]")];
  const at = buttons.findIndex((button) => button === document.activeElement);
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -at, End: buttons.length - 1 - at }[ev.key];
  if (step === undefined || at < 0) return;
  ev.preventDefault();
  const next = buttons[(at + step + buttons.length) % buttons.length];
  const id = next?.dataset.object;
  if (!id) return;
  pickJoinTool(id);
  document.querySelector<HTMLElement>(`#modelObjects [data-object="${CSS.escape(id)}"]`)?.focus();
}

function setBoolOp(id: string) {
  paintBoolOp(id);
  syncFields();
  refreshGhost();
  refreshApply();
  refreshNote();
  hooks?.paramsChanged();
}

function paintBoolOp(id: string) {
  for (const opId of ["modelFuse", "modelCut", "modelCommon"]) {
    const button = document.querySelector<HTMLButtonElement>(`#${opId}`);
    const on = opId === id;
    button?.setAttribute("aria-pressed", on ? "true" : "false");
    button?.classList.toggle("on", on);
  }
}

function syncFields() {
  const kind = primitiveKind();
  const withMode = withObject ? "object" : "primitive";
  syncBearingSeat();
  syncBearingControls();
  document.querySelectorAll<HTMLElement>("#modelPanel [data-bearing-kind]:not([data-for])").forEach((node) => node.toggleAttribute("hidden", !node.dataset.bearingKind!.split(" ").includes(bearingTypeNow())));
  // --- A5. `[data-when]` is the step-edge fields, shown with Fillet and Chamfer in that mode. ---
  // A field under a gear's More that only one kind of gear takes (Shift: an external gear's).
  document.querySelectorAll<HTMLElement>("#modelPanel [data-gear-kind]:not([data-for])").forEach((node) => node.toggleAttribute("hidden", !node.dataset.gearKind!.split(" ").includes(gearKind())));
  document.querySelectorAll<HTMLElement>("#modelPanel [data-part-kind]:not([data-for])").forEach((node) => node.toggleAttribute("hidden", !node.dataset.partKind!.split(" ").includes(partKindNow())));
  document.querySelectorAll<HTMLElement>("#modelPanel [data-for], #modelPanel [data-when], #modelPanel [data-fontkind]").forEach((node) => {
    const forOk = !node.dataset.for || (!!tool && node.dataset.for.split(" ").includes(tool));
    const primOk = !node.dataset.prim || node.dataset.prim.split(" ").includes(kind);
    // Only Boolean asks what it combines with: New solid and Hole show their fields whatever Boolean has picked.
    const withOk = !node.dataset.with || tool !== "boolean" || node.dataset.with === withMode;
    // An edited boolean cannot become a join, which takes another object's history.
    const editOk = !edit || node.id !== "modelWithObject" || !!edit.panel.join;
    // A counterbore's fields show while its box is ticked.
    const boreOk = node.dataset.bore === undefined || holeBoxes().counterbore;
    // --- A3 composite features: a shape or a cell shows only its own sizes. ---
    const shapeOk = !node.dataset.shape || node.dataset.shape.split(" ").includes(panelChoices().shape);
    // --- Text with real fonts: the stroke font keeps its Stroke and Spacing; an outline font has its style, letter and line spacing.
    const fontOk = !node.dataset.fontkind || tool !== "text" || fontKindsNow().includes(node.dataset.fontkind);
    const cellOk = !node.dataset.cell || node.dataset.cell.split(" ").includes(panelChoices().cell);
    // --- Text on a curved face: Direction, Flip and the anchor's line show for one; the flat face's U and V do not. Around and Along are
    // for a cylinder or a cone, U, V, Wrap and Project for a sphere, a torus or a freeform face.
    const curvedNow = tool === "text" ? hooks?.pickedCurved() ?? null : null;
    const roundOk = (node.dataset.round === undefined || curvedNow !== null) && (node.dataset.curved === undefined || node.dataset.curved === curvedNow);
    const flatOk = node.dataset.flat === undefined || tool !== "text" || curvedNow === null;
    // --- end A3 ---
    const chamferOk = !node.dataset.chamfer || node.dataset.chamfer.split(" ").includes(chamferChoice().form);
    const filletNow = filletChoice();
    const filletProfileOk = !node.dataset.filletProfile || node.dataset.filletProfile.split(" ").includes(filletNow.continuity);
    const filletVarOk = node.dataset.filletVar === undefined || filletNow.variable;
    // --- A5. `[data-when]` is the step-edge fields, shown with Fillet and Chamfer in that mode. ---
    const whenOk = !node.dataset.when || (node.dataset.when === edgeSource && (tool === "fillet" || tool === "chamfer"));
    // --- A4. A pattern mode shows only its own fields. Count stays for every mode. ---
    const modeOk = !node.dataset.mode || node.dataset.mode === (tool === "pattern" ? repeatModeNow() : "");
    // --- F4. One hole per point hides the origin and shows the points line. A single hole does the opposite. ---
    const pointsHoles = document.querySelector<HTMLElement>("#modelPanel")?.dataset.holes === "points";
    const holeOk = !node.dataset.hole || (node.dataset.hole === "points" ? pointsHoles : !pointsHoles);
    // --- Assemblies M11. The frame switch is for a member of an assembly.
    const memberOk = node.dataset.member === undefined || hooks?.placeFrame() != null;
    // --- A gear's Flat is for a D bore.
    const gearBoreOk = (!node.dataset.gearBore || (node.dataset.gearBore === gearBoreShape() && gearKind() === "external")) && (!node.dataset.gearKind || node.dataset.gearKind.split(" ").includes(gearKind()));
    const partOk = !node.dataset.partKind || node.dataset.partKind.split(" ").includes(partKindNow());
    const springPrintOk = !node.dataset.springPrint || node.dataset.springPrint === springPrintModeNow();
    const bearingKindOk = !node.dataset.bearingKind || node.dataset.bearingKind.split(" ").includes(bearingTypeNow());
    const bearingSeatOk = (!node.dataset.bearingSeat || (node.dataset.bearingSeat === "on" && bearingSeatOnNow()))
      && !(partKindNow() === "bearing" && node.querySelector("#modelPartAllowance") && !bearingSeatOnNow());
    node.toggleAttribute("hidden", !(forOk && primOk && withOk && editOk && boreOk && shapeOk && cellOk && chamferOk && filletProfileOk && filletVarOk && whenOk && modeOk && holeOk && memberOk && fontOk && roundOk && flatOk && gearBoreOk && partOk && springPrintOk && bearingKindOk && bearingSeatOk));
  });
  // --- A3 composite features ---
  // --- Text with real fonts: what the font picked allows, and the sample line, whenever the card shows.
  if (tool === "text") {
    // --- Text milestone 4: the person's fonts (the library, and this project's) list under the bundled ones.
    void ensureLibrary();
    paintUserFonts();
    paintTextFont();
  }
  if (isFeatureTool(tool)) {
    const depthAria: Record<FeatureTool, string> = {
      pocket: "Into the face",
      boss: "Out of the face",
      texture: "Groove depth, default 0.6",
      array: "Out of the face, or into it",
      ribs: "Out of the face, or into it",
      text: "Out of the face, or into it",
    };
    document.querySelector("#modelFeatDepth")?.setAttribute("aria-label", depthAria[tool]);
    const depthMax = tool === "texture" ? "50" : tool === "pocket" || tool === "boss" ? "1000" : "100";
    document.querySelector<HTMLInputElement>("#modelFeatDepth")?.setAttribute("max", depthMax);
  }
  // --- end A3 ---
  if (tool === "fillet" || tool === "chamfer") fillEdgeStepList();
  // Through all cuts to wherever the part ends: there is no depth to type.
  const depth = document.querySelector<HTMLInputElement>("#modelHoleD");
  if (depth) depth.disabled = holeBoxes().through;
  paintScrew();
  retitleAxes();
  const radius = RADIUS_LABELS[kind] ?? "Radius";
  setLabel("#modelRadiusLabel", "#modelRadius", radius);
  setLabel("#modelHeightLabel", "#modelHeight", kind === "gear" ? "Thickness" : "Height");
  const thick = document.querySelector<HTMLElement>("#modelPartThick")?.closest("label")?.querySelector("span");
  if (thick) thick.textContent = partKindNow() === "hex" ? "Head height" : "Thickness";
  const partKind = partKindNow();
  setLabel("#modelPartLengthLabel", "#modelPartLength", partKind === "collar" ? "Width" : partKind === "heat-set" ? "Height" : partKind === "gt2" ? "Belt width" : "Length", partKind === "collar" ? "Collar width, mm" : partKind === "heat-set" ? "Boss height, mm" : partKind === "gt2" ? "Belt width, mm" : "Length, mm");
  setLabel("#modelPartDiameterLabel", "#modelPartDiameter", partKind === "shaft" ? "Nominal ⌀" : partKind === "heat-set" ? "Boss ⌀" : partKind === "v" ? "Datum ⌀" : partKind === "spring" ? "Mean ⌀" : "Outside ⌀", partKind === "v" ? "Datum diameter, mm" : partKind === "spring" ? "Mean coil diameter, mm" : undefined);
  setLabel("#modelPartBoreLabel", "#modelPartBore", partKind === "collar" || partKind === "gt2" || partKind === "v" || partKind === "bearing" ? "Bore ⌀" : "Hole ⌀");
  const partDiameter = document.querySelector<HTMLInputElement>("#modelPartDiameter");
  if (partDiameter) {
    partDiameter.step = partKind === "v" ? "0.5" : "0.1";
    if (partKind === "v") partDiameter.max = "400";
    else partDiameter.removeAttribute("max");
  }
  const partLength = document.querySelector<HTMLInputElement>("#modelPartLength");
  if (partLength) {
    partLength.min = partKind === "gt2" ? "4" : "0";
    partLength.max = partKind === "shaft" ? "300" : partKind === "collar" ? "15" : partKind === "heat-set" ? "40" : partKind === "gt2" ? "15" : "200";
    partLength.step = partKind === "socket" || partKind === "hex" || partKind === "gt2" ? "0.5" : "0.1";
  }
  const partBore = document.querySelector<HTMLInputElement>("#modelPartBore");
  if (partBore) {
    if (partKind === "gt2") {
      partBore.min = "3";
      partBore.max = "20";
    } else if (partKind === "v") {
      partBore.min = "3";
      partBore.removeAttribute("max");
    } else {
      partBore.min = "0";
      partBore.removeAttribute("max");
    }
  }
  const partAllowance = document.querySelector<HTMLInputElement>("#modelPartAllowance");
  if (partAllowance) partAllowance.max = partKind === "shaft" ? "0.5" : "1";
  const bracket = partKind === "plate" || partKind === "bracket";
  const free = holeForNow() === "free";
  if (bracket) {
    document.querySelector("#modelPartBore")?.closest("label")?.toggleAttribute("hidden", !free);
    document.querySelector("#modelPartAllowance")?.closest("label")?.toggleAttribute("hidden", free);
  }
  setLabel("#modelPartWidthLabel", "#modelPartWidth", partKind === "bracket" ? "Leg" : "Width", partKind === "bracket" ? "Leg, mm" : "Width, mm");
  setLabel("#modelPartDepthLabel", "#modelPartDepth", partKind === "bracket" ? "Width" : "Depth", partKind === "bracket" ? "Width, mm" : "Depth, mm");
  setLabel("#modelPartHolesLabel", "#modelPartHoles", partKind === "bracket" ? "Holes per leg" : "Holes");
  if (bracket && free) setLabel("#modelPartBoreLabel", "#modelPartBore", "Free ⌀", "Free diameter, mm");
  paintPartNote();
  const flats = acrossFlats();
  setLabel("#modelAcrossLabel", "#modelAcross", flats ? "Across flats" : "Across corners", flats ? "Width across flats" : "Width across corners");
}

function setLabel(labelId: string, inputId: string, text: string, aria = text) {
  const label = document.querySelector(labelId);
  if (label && label.textContent !== text) label.textContent = text;
  document.querySelector(inputId)?.setAttribute("aria-label", aria);
}

// --- A5. Edges a step made. ---

/** Picked edges, or the edges of one history step. */
export function edgeMode(): EdgeSource {
  return edgeSource;
}

/** All of the step's sharp edges, or only the convex or the concave ones. */
export function edgeFilterChoice(): EdgeFilter {
  return edgeFilter;
}

/** The step number in the field, or null while it is not a whole number. */
export function edgeStepId(): number | null {
  const value = Number(document.querySelector<HTMLInputElement>("#modelEdgeNode")?.value);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Whether that step is the one on screen or a step above it. */
export function edgeStepKnown(): boolean {
  const id = edgeStepId();
  return id != null && edgeStepRows.some((step) => step.id === id);
}

/** Indexes the engine named, so the view can outline them. */
export function stepEdgesOnSolid(): readonly number[] {
  return stepEdgeIndexes;
}

/** The engine's answer: which edges of the step are still on the solid on screen. */
export function setStepEdgeIndexes(indexes: readonly number[]) {
  stepEdgeIndexes = indexes.filter((index) => Number.isInteger(index) && index >= 0);
  if (edgeSource === "step") refreshGhost();
}

/** A history row was clicked, or a step was typed: both fields show it. */
export function setEdgeStep(id: number) {
  writeEdgeStep(id);
}

function writeEdgeStep(id: number) {
  const input = document.querySelector<HTMLInputElement>("#modelEdgeNode");
  if (input) input.value = String(id);
  syncEdgeSelect();
  paintEdgeOf();
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
}

function syncEdgeSelect() {
  const select = document.querySelector<HTMLSelectElement>("#modelEdgeStep");
  const id = edgeStepId();
  // --- D32. A number that names no step on the list leaves the list on none, not on the step before.
  if (select) {
    if (id != null && edgeStepRows.some((step) => step.id === id)) select.value = String(id);
    else select.selectedIndex = -1;
  }
  paintEdgeOf();
}

function setEdgeSource(next: EdgeSource, opts?: { step?: number; quiet?: boolean }) {
  const was = edgeSource;
  edgeSource = next;
  paintEdgeSource();
  if (next === "step") {
    // Clicking A step again keeps the step already chosen. Opening the mode starts at the step on screen.
    const kept = was === "step" ? edgeStepId() : null;
    const id = opts?.step ?? kept ?? hooks?.shownNode();
    if (id != null) {
      const input = document.querySelector<HTMLInputElement>("#modelEdgeNode");
      if (input) input.value = String(id);
    }
  } else {
    stepEdgeIndexes = [];
  }
  syncFields();
  paintEdgeOf();
  refreshApply();
  refreshNote();
  refreshGhost();
  if (!opts?.quiet) hooks?.paramsChanged();
}

function setEdgeFilter(next: EdgeFilter, quiet = false) {
  edgeFilter = next;
  paintEdgeFilter();
  paintEdgeOf();
  refreshApply();
  refreshNote();
  if (!quiet) hooks?.paramsChanged();
}

function paintEdgeSource() {
  document.querySelectorAll<HTMLButtonElement>("#modelEdgeModes [data-edge-mode]").forEach((button) => {
    const on = button.dataset.edgeMode === edgeSource;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

function paintEdgeFilter() {
  document.querySelectorAll<HTMLButtonElement>("#modelEdgeFilter [data-edge-filter]").forEach((button) => {
    const on = button.dataset.edgeFilter === edgeFilter;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

function fillEdgeStepList() {
  const steps = hooks?.edgeSteps() ?? [];
  edgeStepRows = steps;
  const select = document.querySelector<HTMLSelectElement>("#modelEdgeStep");
  if (!select) return;
  const sig = steps.map((step) => `${step.id}\t${step.label}`).join("\n");
  if (select.dataset.sig !== sig) {
    select.dataset.sig = sig;
    select.replaceChildren(
      ...steps.map((step) => {
        const option = document.createElement("option");
        option.value = String(step.id);
        option.textContent = step.label;
        return option;
      }),
    );
  }
  const id = edgeStepId();
  if (id != null && steps.some((step) => step.id === id)) select.value = String(id);
  else select.selectedIndex = -1;
  paintEdgeOf();
}

function paintEdgeOf() {
  const line = document.querySelector("#modelEdgeOf");
  if (!line) return;
  const id = edgeStepId();
  const step = edgeStepRows.find((row) => row.id === id);
  let text = "";
  let bad = false;
  if (id == null) {
    text = "Type a step number, or click a history row.";
    bad = true;
  } else if (!step) {
    text = `Step ${id} is not on this solid. Pick this step or one above it.`;
    bad = true;
  } else {
    text = edgeOfText(step.label, edgeFilter);
  }
  line.textContent = text;
  line.classList.toggle("is-bad", bad);
}

function resetEdgeSource() {
  edgeSource = "picked";
  edgeFilter = "all";
  stepEdgeIndexes = [];
  edgeStepRows = [];
  paintEdgeSource();
  paintEdgeFilter();
}

/** The primitive picked last, for Boolean and New solid alike. */
function primitiveKind(): PrimitiveKind {
  return primKind;
}

/** The primitive the row starts with checked. */
function primitiveFromRow(): PrimitiveKind {
  const kind = document.querySelector<HTMLElement>('#modelPrim [aria-checked="true"]')?.dataset.kind;
  return isPrimitiveKind(kind) ? kind : "box";
}

function acrossFlats(): boolean {
  return document.querySelector("#modelFlats")?.getAttribute("aria-pressed") === "true";
}

/**
 * --- docs/plan-kicad-parts.md D8. What Boolean's X, Y, Z name: the min corner of the tool's box before its turn
 * (`corner`, the default) or the point it turns about (`centre`). The stored op keeps its origin either way.
 */
export function placeBy(): "corner" | "centre" {
  return document.querySelector<HTMLButtonElement>('#modelPlaceBy [aria-pressed="true"]')?.dataset.placeBy === "centre" ? "centre" : "corner";
}

/**
 * X, Y, Z for a tool whose stored origin is `origin`, in the Place by the panel shows. An axis whose field already
 * holds that number keeps its field as it is (an expression stays linked); the others are written, exactly.
 */
function writePlaceFrom(origin: [number, number, number]): void {
  const spec = { ...fieldPrimitive(), origin };
  const at = placeBy() === "centre" ? centreOf(spec) : cornerOf(spec);
  (["modelX", "modelY", "modelZ"] as const).forEach((id, i) => {
    if (at[i] === num(`#${id}`)) return;
    writeFields([id], [at[i]!]);
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input) exact.set(id, { text: input.value, value: at[i]! });
  });
}

/**
 * The Place by a stored Boolean step opens in: the one that reads its origin unchanged where there is one (a box's
 * corner, a sphere's centre), else for a kind on an axis Centre (X and Y unchanged), or Corner when only Z is linked
 * to an expression (Z unchanged), so a linked number stays linked.
 */
function editPlaceBy(kind: PrimitiveKind | undefined, exprs: Record<string, string> | undefined): "corner" | "centre" {
  if (kind === "box" || kind === "wedge" || kind === undefined) return "corner";
  if (kind === "sphere" || kind === "ellipsoid" || kind === "torus") return "centre";
  return exprs?.modelZ && !exprs.modelX && !exprs.modelY ? "corner" : "centre";
}

/** The primitive the panel describes, in model space: its kind, its sizes, and Boolean's place (corner or centre) and turn. */
export function fieldPrimitive(): PrimitiveSpec {
  const spec = fieldPrimitiveAt();
  const typed: [number, number, number] = [num("#modelX"), num("#modelY"), num("#modelZ")];
  return { ...spec, origin: placeBy() === "centre" ? originFromCentre(spec, typed) : originFromCorner(spec, typed) };
}

/** The panel's primitive with its origin at 0, 0, 0. */
function fieldPrimitiveAt(): PrimitiveSpec {
  return primitiveSpec(
    primitiveKind(),
    {
      size: [num("#modelDx"), num("#modelDy"), num("#modelDz")],
      radius: num("#modelRadius"),
      height: num("#modelHeight"),
      topRadius: num("#modelTopR"),
      tubeRadius: num("#modelTube"),
      innerRadius: num("#modelInnerR"),
      topX: num("#modelTopX"),
      sides: num("#modelSides"),
      across: num("#modelAcross"),
      flats: acrossFlats(),
      ...(primitiveKind() === "gear" ? { gear: gearFields() } : {}),
      ...(primitiveKind() === "part" ? { part: partFields() } : {}),
    },
    [0, 0, 0],
    [num("#modelRx"), num("#modelRy"), num("#modelRz")],
  );
}

/** The bore shape picked for a gear. */
/** The gear card's kind: an external gear, a ring (stage 2) or a rack (stage 3) of docs/plan-gear-kinds.md. */
function gearKind(): "external" | "ring" | "rack" {
  const value = document.querySelector<HTMLSelectElement>("#modelGearKind")?.value;
  return value === "ring" || value === "rack" ? value : "external";
}
function gearRing(): boolean {
  return gearKind() === "ring";
}

function gearBoreShape(): BoreShape {
  const value = document.querySelector<HTMLSelectElement>("#modelGearBoreShape")?.value;
  return isBoreShape(value) ? value : "round";
}

/**
 * The gear's numbers from the panel. A field left at what the engine assumes is not sent: the tooth form at its
 * defaults, no bore at 0, a D bore's flat at 0 (0.9 x the bore), and a hub unless both its sizes are above 0.
 */
function gearFields(): GearFields {
  const out: GearFields = { teeth: num("#modelGearTeeth"), module: num("#modelGearModule") };
  if (gearKind() === "rack") {
    // A rack: no shift, phase, bore, hub or rim; its back, or 1.5 modules.
    out.rack = true;
    const back = num("#modelGearBack");
    if (back > 0) out.back = back;
    const pressure = num("#modelGearPressure");
    if (pressure !== GEAR_DEFAULTS.pressureDeg) out.pressureDeg = pressure;
    const backlash = num("#modelGearBacklash");
    if (backlash !== GEAR_DEFAULTS.backlash) out.backlash = backlash;
    return out;
  }
  if (gearRing()) {
    // A ring: no shift, bore or hub; its rim, or the least one.
    out.internal = true;
    const rim = num("#modelGearRim");
    if (rim > 0) out.rim = rim;
    const pressure = num("#modelGearPressure");
    if (pressure !== GEAR_DEFAULTS.pressureDeg) out.pressureDeg = pressure;
    const backlash = num("#modelGearBacklash");
    if (backlash !== GEAR_DEFAULTS.backlash) out.backlash = backlash;
    const phase = num("#modelGearPhase");
    if (phase !== GEAR_DEFAULTS.phaseDeg) out.phaseDeg = phase;
    return out;
  }
  const pressure = num("#modelGearPressure");
  if (pressure !== GEAR_DEFAULTS.pressureDeg) out.pressureDeg = pressure;
  const backlash = num("#modelGearBacklash");
  if (backlash !== GEAR_DEFAULTS.backlash) out.backlash = backlash;
  const shift = num("#modelGearShift");
  if (shift !== GEAR_DEFAULTS.profileShift) out.profileShift = shift;
  const phase = num("#modelGearPhase");
  if (phase !== GEAR_DEFAULTS.phaseDeg) out.phaseDeg = phase;
  const bore = num("#modelGearBore");
  if (bore > 0) {
    const shape = gearBoreShape();
    out.bore = bore;
    out.boreShape = shape;
    const flat = num("#modelGearBoreFlat");
    if (shape === "d" && flat > 0) out.boreFlat = flat;
  }
  const hub = num("#modelGearHub");
  const hubHeight = num("#modelGearHubH");
  if (hub > 0 && hubHeight > 0) {
    out.hubDiameter = hub;
    out.hubHeight = hubHeight;
  }
  return out;
}

/** The fastener kind on the card. */
function partKindNow(): PartKind {
  const value = document.querySelector<HTMLSelectElement>("#modelPartKind")?.value;
  return isPartKind(value) ? value : "nut";
}

/** Each kind opens on its own defaults. A number the person has typed keeps its value until the kind changes. */
function holeForNow(): string {
  return document.querySelector<HTMLSelectElement>("#modelPartHoleFor")?.value || "M4";
}

/** Switching to Free leaves the diameter at the screw hole that was showing, unless that field was typed. */
function onHoleFor() {
  const select = document.querySelector<HTMLSelectElement>("#modelPartHoleFor");
  if (!select) return;
  const next = select.value;
  const previous = select.dataset.screw || "M4";
  if (next === "free") {
    const bore = document.querySelector<HTMLInputElement>("#modelPartBore");
    if (bore && !bore.dataset.touched) {
      const clearance = ISO_273.find((row) => row.nominal === previous)?.hole ?? 4.5;
      const drilled = Math.round((clearance + num("#modelPartAllowance")) * 10) / 10;
      bore.value = String(drilled);
    }
  } else {
    select.dataset.screw = next;
  }
}

function springEndsNow(): "open" | "closed" | "closed-ground" {
  const raw = document.querySelector<HTMLSelectElement>("#modelPartEnds")?.value;
  return isSpringEnds(raw) ? raw : "closed-ground";
}

function springPrintModeNow(): "free" | "typed" {
  return document.querySelector<HTMLSelectElement>("#modelPartPrintMode")?.value === "typed" ? "typed" : "free";
}

function syncSpringDefaultFree() {
  if (partKindNow() !== "spring") return;
  const freeLen = document.querySelector<HTMLInputElement>("#modelPartFreeLength");
  if (!freeLen || freeLen.dataset.touched) return;
  const wire = num("#modelPartWire");
  const diameter = num("#modelPartDiameter");
  const coils = num("#modelPartCoils");
  const ends = springEndsNow();
  if (!(wire > 0 && diameter > 0 && coils > 0)) return;
  const def = springDefaultFreeLength(wire, diameter, coils, ends);
  if (!Number.isFinite(def) || def <= 0) return;
  freeLen.value = String(Math.round(def * 100) / 100);
  const printLen = document.querySelector<HTMLInputElement>("#modelPartPrintLength");
  if (printLen && !printLen.dataset.touched) printLen.value = freeLen.value;
}

function onSpringPrintMode() {
  if (springPrintModeNow() !== "typed") return;
  const printLen = document.querySelector<HTMLInputElement>("#modelPartPrintLength");
  const freeLen = document.querySelector<HTMLInputElement>("#modelPartFreeLength");
  if (printLen && freeLen && !printLen.dataset.touched) printLen.value = freeLen.value;
}

function onPartKind() {
  for (const id of ["#modelPartLength", "#modelPartDiameter", "#modelPartBore", "#modelPartAllowance", "#modelPartTaper", "#modelPartScrew", "#modelPartTeeth", "#modelPartGrooves", "#modelPartWidth", "#modelPartDepth", "#modelPartGauge", "#modelPartHoles", "#modelPartPitch", "#modelPartWire", "#modelPartCoils", "#modelPartFreeLength", "#modelPartPrintLength", "#modelPartRate"]) {
    const field = document.querySelector<HTMLInputElement>(id);
    if (field) delete field.dataset.touched;
  }
  const kind = partKindNow();
  const length = document.querySelector<HTMLInputElement>("#modelPartLength");
  const diameter = document.querySelector<HTMLInputElement>("#modelPartDiameter");
  const bore = document.querySelector<HTMLInputElement>("#modelPartBore");
  const allowance = document.querySelector<HTMLInputElement>("#modelPartAllowance");
  const screw = document.querySelector<HTMLInputElement>("#modelPartScrew");
  const taper = document.querySelector<HTMLInputElement>("#modelPartTaper");
  const teeth = document.querySelector<HTMLInputElement>("#modelPartTeeth");
  const grooves = document.querySelector<HTMLInputElement>("#modelPartGrooves");
  const section = document.querySelector<HTMLSelectElement>("#modelPartSection");
  const hollow = document.querySelector<HTMLInputElement>("#modelPartHollow");
  const fit = document.querySelector<HTMLSelectElement>("#modelShaftFit");
  if (kind === "hex" && length) length.value = "20";
  else if (kind === "socket" && length) length.value = "25";
  else if (kind === "spacer") {
    if (diameter) diameter.value = "10";
    if (bore) bore.value = "4.2";
    if (length) length.value = "12";
    if (hollow) hollow.checked = true;
  } else if (kind === "shaft") {
    if (diameter) diameter.value = "8";
    if (length) length.value = "40";
    if (allowance) allowance.value = "0.1";
    if (fit) fit.value = "sliding";
  } else if (kind === "collar") {
    if (bore) bore.value = "8";
    if (diameter) diameter.value = "14";
    if (length) length.value = "6";
    if (screw) screw.value = "3";
  } else if (kind === "gt2") {
    if (teeth) teeth.value = "20";
    if (length) length.value = "6";
    if (bore) bore.value = "5";
  } else if (kind === "v") {
    if (section) section.value = "SPZ";
    if (grooves) grooves.value = "1";
    if (bore) bore.value = "8";
    onVSection();
  } else if (kind === "spring") {
    const wire = document.querySelector<HTMLInputElement>("#modelPartWire");
    const coils = document.querySelector<HTMLInputElement>("#modelPartCoils");
    const ends = document.querySelector<HTMLSelectElement>("#modelPartEnds");
    const hand = document.querySelector<HTMLSelectElement>("#modelPartHand");
    const printMode = document.querySelector<HTMLSelectElement>("#modelPartPrintMode");
    const rate = document.querySelector<HTMLInputElement>("#modelPartRate");
    if (wire) wire.value = "1";
    if (diameter) diameter.value = "10";
    if (coils) coils.value = "6";
    if (ends) ends.value = "closed-ground";
    if (hand) hand.value = "right";
    if (printMode) printMode.value = "free";
    if (rate) rate.value = "0";
    syncSpringDefaultFree();
  } else if (kind === "bearing") {
    const bType = document.querySelector<HTMLSelectElement>("#modelPartBearingType");
    const bShields = document.querySelector<HTMLSelectElement>("#modelPartShields");
    const bCage = document.querySelector<HTMLInputElement>("#modelPartCage");
    const bSeat = document.querySelector<HTMLInputElement>("#modelPartSeat");
    const bSeatFit = document.querySelector<HTMLSelectElement>("#modelPartSeatFit");
    const variant = document.querySelector<HTMLSelectElement>("#modelPartVariant");
    if (bType) bType.value = "ball";
    if (bShields) bShields.value = "none";
    if (bCage) bCage.checked = true;
    if (bSeat) bSeat.checked = false;
    if (bSeatFit) { bSeatFit.value = "sliding"; delete bSeatFit.dataset.picked; }
    if (variant) variant.value = "reference";
    if (allowance) allowance.value = "0.1";
    onBearingType();
  } else if (kind === "heat-set") {
    if (taper) taper.value = "0";
    if (allowance) allowance.value = "0";
    onHeatArticle();
  } else if (kind === "plate" || kind === "bracket") {
    const width = document.querySelector<HTMLInputElement>("#modelPartWidth");
    const depth = document.querySelector<HTMLInputElement>("#modelPartDepth");
    const gauge = document.querySelector<HTMLInputElement>("#modelPartGauge");
    const holes = document.querySelector<HTMLInputElement>("#modelPartHoles");
    const pitch = document.querySelector<HTMLInputElement>("#modelPartPitch");
    const holeFor = document.querySelector<HTMLSelectElement>("#modelPartHoleFor");
    if (kind === "plate") {
      if (width) width.value = "80";
      if (depth) depth.value = "60";
      if (gauge) gauge.value = "4";
      if (holes) holes.value = "4";
      if (pitch) pitch.value = "0";
    } else {
      if (width) width.value = "40";
      if (depth) depth.value = "30";
      if (gauge) gauge.value = "3";
      if (holes) holes.value = "2";
    }
    if (allowance) allowance.value = "0.2";
    if (holeFor) {
      holeFor.value = "M4";
      holeFor.dataset.screw = "M4";
    }
  }
}

function bearingTypeNow(): BearingRolling {
  return (document.querySelector<HTMLSelectElement>("#modelPartBearingType")?.value || "ball") as BearingRolling;
}
function bearingFormNow(): BearingForm | undefined {
  return bearingTypeNow() === "ball" ? undefined : (document.querySelector<HTMLSelectElement>("#modelPartBearingForm")?.value || (bearingTypeNow() === "roller" ? "nu" : "hk")) as BearingForm;
}
function paintBearingForms(nominal: string, preferred?: BearingForm) {
  const select = document.querySelector<HTMLSelectElement>("#modelPartBearingForm");
  if (!select) return;
  const forms = bearingFormsFor(bearingTypeNow(), nominal);
  select.replaceChildren(...forms.map(form => new Option(form.toUpperCase(), form)));
  select.value = preferred && forms.includes(preferred) ? preferred : forms[0] ?? "";
}
function paintBearingSizes(preferred?: string) {
  const select = document.querySelector<HTMLSelectElement>("#modelPartBearingSize");
  if (!select) return;
  const names = bearingSizeNames(bearingTypeNow(), bearingFormNow());
  select.replaceChildren(...names.map(name => new Option(name, name)), new Option("Custom", "custom"));
  select.value = preferred === "custom" || names.includes(preferred ?? "") ? preferred! : names[0] ?? "custom";
}
function onBearingType() {
  paintBearingForms("custom", bearingTypeNow() === "roller" ? "nu" : "hk");
  paintBearingSizes();
  onBearingSize();
}
function onBearingForm() {
  const size = document.querySelector<HTMLSelectElement>("#modelPartBearingSize")?.value ?? "custom";
  const form = bearingFormNow();
  paintBearingSizes(form ? bearingNameForForm(size, form) : size);
  onBearingSize();
}
function syncBearingDefaultFit() {
  const fit = document.querySelector<HTMLSelectElement>("#modelPartSeatFit");
  if (!fit || fit.dataset.picked) return;
  fit.value = defaultBearingSeatFit({ rolling: bearingTypeNow(), form: bearingFormNow() });
}

/** Fill element and boundary dimensions from the selected type's resolved catalogue row. */
function onBearingSize() {
  const size = document.querySelector<HTMLSelectElement>("#modelPartBearingSize")?.value ?? "custom";
  if (size === "custom") {
    paintBearingForms(size, bearingFormNow());
    syncBearingDefaultFit();
    return;
  }
  const res = resolveBearing({ rolling: bearingTypeNow(), nominal: size,
    shields: bearingTypeNow() === "ball" ? document.querySelector<HTMLSelectElement>("#modelPartShields")?.value : "none",
    cage: document.querySelector<HTMLInputElement>("#modelPartCage")?.checked ?? true });
  if ("reason" in res) return;
  paintBearingForms(size, res.form);
  const values = { modelPartBore: res.bore, modelPartDiameter: res.outer, modelPartBearingWidth: res.width,
    modelPartElements: res.elementCount, modelPartElementDiameter: res.elementDiameter, modelPartElementLength: res.elementLength ?? 0 };
  for (const [id, value] of Object.entries(values)) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (input) input.value = String(value);
  }
  syncBearingDefaultFit();
}

/** Rule 4: unsupported choices stay visible and say why they cannot run. */
function syncBearingControls() {
  const type = bearingTypeNow();
  const word = type === "ball" ? "Ball" : type === "roller" ? "Roller" : "Needle";
  const label = document.querySelector("#modelPartElementsLabel");
  const diameterLabel = document.querySelector("#modelPartElementDiameterLabel");
  if (label) label.textContent = `${word}s`;
  if (diameterLabel) diameterLabel.textContent = `${word} ⌀`;
  for (const [id, aria, tip] of [["modelPartElements", `${word} count`, `Number of rolling ${word.toLowerCase()}s.`], ["modelPartElementDiameter", `${word} diameter, mm`, `${word} diameter, mm.`]]) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    input?.setAttribute("aria-label", aria!);
    const wrap = input?.closest<HTMLElement>("label");
    if (wrap) wrap.dataset.tip = tip!;
  }
  const shields = document.querySelector<HTMLSelectElement>("#modelPartShields");
  if (shields) {
    shields.disabled = type !== "ball";
    if (shields.disabled) shields.value = "none";
    const tip = type === "ball" ? "" : "Roller and needle bearings have no shields here.";
    shields.dataset.tip = tip;
    const wrap = shields.closest<HTMLElement>("label");
    if (wrap) { wrap.dataset.tip = tip; wrap.classList.toggle("is-disabled", shields.disabled); }
  }
  const variant = document.querySelector<HTMLSelectElement>("#modelPartVariant");
  const print = variant?.querySelector<HTMLOptionElement>('option[value="print"]');
  const printTip = type === "needle" ? "A printed needle is too thin to turn: use a cylindrical roller."
    : type === "roller" ? "Printed roller bearings come with the fit coupon (milestone 6)." : "Print-in-place bearings are not available yet.";
  if (print) { print.disabled = true; print.dataset.tip = printTip; print.title = printTip; }
  if (variant) { variant.dataset.tip = printTip; const wrap = variant.closest<HTMLElement>("label"); if (wrap) wrap.dataset.tip = printTip; }
}

/** Switching Shields None ↔ Both updates Width between openWidth and ZZ width for a standard row. */
function onBearingShields() {
  const size = document.querySelector<HTMLSelectElement>("#modelPartBearingSize")?.value || "608";
  const row = bearingRow(size);
  if (!row) return;
  const wEl = document.querySelector<HTMLInputElement>("#modelPartBearingWidth");
  if (!wEl) return;
  const cur = Number(wEl.value);
  const openW = row.openWidth ?? row.width;
  if (Math.abs(cur - row.width) <= 1e-6 || Math.abs(cur - openW) <= 1e-6) {
    const shields = document.querySelector<HTMLSelectElement>("#modelPartShields")?.value || "none";
    wEl.value = String(shields === "both" ? row.width : openW);
  }
}

/** Whether Seat can run right now: Cut mode on a selected body. */
function bearingCanSeat(): boolean {
  if (!hooks?.solidBox()) return false;
  if (tool !== "boolean" || withObject) return false;
  return document.querySelector<HTMLButtonElement>("#modelCut")?.getAttribute("aria-pressed") === "true";
}

function syncBearingSeat() {
  const seat = document.querySelector<HTMLInputElement>("#modelPartSeat");
  const wrap = document.querySelector<HTMLElement>("#modelPartSeatWrap");
  if (!seat || !wrap) return;
  const ok = bearingCanSeat();
  seat.disabled = !ok;
  if (!ok) seat.checked = false;
  wrap.classList.toggle("is-disabled", !ok);
  const tip = ok
    ? "Cut a stepped bearing housing (ISO 286 pocket + inner-ring through bore) instead of the bearing."
    : !hooks?.solidBox()
      ? "Select the body to cut the seat into."
      : "Switch to Boolean → Cut to cut a bearing seat.";
  wrap.dataset.tip = tip;
  seat.dataset.tip = tip;
}

function bearingSeatOnNow(): boolean {
  const seat = document.querySelector<HTMLInputElement>("#modelPartSeat");
  return !!seat && !seat.disabled && seat.checked;
}

/** The article's boss and height, while those fields are still the row's. */
function onHeatArticle() {
  const row = heatRow(document.querySelector<HTMLSelectElement>("#modelPartArticle")?.value);
  if (!row) return;
  const diameter = document.querySelector<HTMLInputElement>("#modelPartDiameter");
  const length = document.querySelector<HTMLInputElement>("#modelPartLength");
  if (diameter && !diameter.dataset.touched) diameter.value = String(row.d1 + 2 * row.w);
  if (length && !length.dataset.touched) length.value = String(row.l);
}

/** The section's default datum diameter, while that field is still the row's. */
function onVSection() {
  const row = vRow(document.querySelector<HTMLSelectElement>("#modelPartSection")?.value);
  if (!row) return;
  const diameter = document.querySelector<HTMLInputElement>("#modelPartDiameter");
  if (diameter && !diameter.dataset.touched) diameter.value = String(row.ddDefault);
}

function partFields(): PartSpec {
  const kind = partKindNow();
  const spec: PartSpec = { partKind: kind, height: 0 };
  if (kind === "nut" || kind === "socket" || kind === "hex" || kind === "washer") {
    spec.nominal = document.querySelector<HTMLSelectElement>("#modelPartNominal")?.value || "M6";
  }
  if (kind === "nut" || kind === "washer") {
    spec.allowance = num("#modelPartAllowance");
    spec.height = num("#modelPartThick");
  }
  if (kind === "socket" || kind === "hex") spec.length = num("#modelPartLength");
  if (kind === "hex") spec.height = num("#modelPartThick");
  if (kind === "socket") {
    const head = num("#modelPartHeadH");
    spec.headDiameter = num("#modelPartHeadD");
    spec.headHeight = head;
    spec.socketDepth = num("#modelPartSocket");
    spec.height = head;
  }
  if (kind === "spacer") {
    spec.diameter = num("#modelPartDiameter");
    spec.bore = num("#modelPartBore");
    spec.height = num("#modelPartLength");
    if (!document.querySelector<HTMLInputElement>("#modelPartHollow")?.checked) spec.hollow = false;
  }
  if (kind === "shaft") {
    spec.diameter = num("#modelPartDiameter");
    spec.height = num("#modelPartLength");
    spec.allowance = num("#modelPartAllowance");
    spec.fit = document.querySelector<HTMLSelectElement>("#modelShaftFit")?.value || "sliding";
  }
  if (kind === "collar") {
    spec.diameter = num("#modelPartDiameter");
    spec.bore = num("#modelPartBore");
    spec.height = num("#modelPartLength");
    spec.setScrew = num("#modelPartScrew");
  }
  if (kind === "gt2") {
    spec.teeth = num("#modelPartTeeth");
    spec.height = num("#modelPartLength");
    spec.bore = num("#modelPartBore");
  }
  if (kind === "v") {
    spec.section = document.querySelector<HTMLSelectElement>("#modelPartSection")?.value || "SPZ";
    spec.diameter = num("#modelPartDiameter");
    spec.grooves = num("#modelPartGrooves");
    spec.bore = num("#modelPartBore");
  }
  if (kind === "spring") {
    spec.wire = num("#modelPartWire");
    spec.diameter = num("#modelPartDiameter");
    spec.coils = num("#modelPartCoils");
    spec.ends = springEndsNow();
    spec.hand = document.querySelector<HTMLSelectElement>("#modelPartHand")?.value || "right";
    const freeLenEl = document.querySelector<HTMLInputElement>("#modelPartFreeLength");
    if (freeLenEl?.dataset.touched) {
      spec.freeLength = num("#modelPartFreeLength");
    }
    if (springPrintModeNow() === "typed") {
      spec.printLength = num("#modelPartPrintLength");
    }
    const rate = num("#modelPartRate");
    if (rate !== 0) spec.rate = rate;
  }
  if (kind === "bearing") {
    const rolling = bearingTypeNow();
    const form = bearingFormNow();
    const size = document.querySelector<HTMLSelectElement>("#modelPartBearingSize")?.value || "608";
    const shields = rolling === "ball" ? document.querySelector<HTMLSelectElement>("#modelPartShields")?.value || "none" : "none";
    const cage = document.querySelector<HTMLInputElement>("#modelPartCage")?.checked ?? true;
    const bore = num("#modelPartBore"), outer = num("#modelPartDiameter"), width = num("#modelPartBearingWidth");
    const elementCount = num("#modelPartElements"), elementDiameter = num("#modelPartElementDiameter"), elementLength = num("#modelPartElementLength");
    const row = size === "custom" ? null : resolveBearing({ rolling, form, nominal: size, shields, cage });
    const matchesRow = row && !("reason" in row) && Math.abs(bore-row.bore)<1e-6 && Math.abs(outer-row.outer)<1e-6
      && Math.abs(width-row.width)<1e-6 && elementCount===row.elementCount && Math.abs(elementDiameter-row.elementDiameter)<1e-6
      && (rolling === "ball" || Math.abs(elementLength-row.elementLength!)<1e-6);
    spec.rolling = rolling;
    if (form) spec.form = form;
    if (rolling !== "ball") spec.elementLength = elementLength;
    spec.nominal = matchesRow ? size : "custom";
    if (!matchesRow) {
      spec.bore = bore; spec.diameter = outer; spec.height = width;
      spec.elementCount = elementCount; spec.elementDiameter = elementDiameter;
    }
    spec.variant = document.querySelector<HTMLSelectElement>("#modelPartVariant")?.value || "reference";
    spec.shields = shields;
    spec.cage = cage;
    if (bearingSeatOnNow()) {
      spec.seat = document.querySelector<HTMLSelectElement>("#modelPartSeatFit")?.value || "sliding";
      spec.allowance = num("#modelPartAllowance");
    }
  }
  if (kind === "heat-set") {
    spec.article = document.querySelector<HTMLSelectElement>("#modelPartArticle")?.value || "RX-M3x5,7";
    spec.diameter = num("#modelPartDiameter");
    spec.height = num("#modelPartLength");
    const taper = num("#modelPartTaper");
    if (taper !== 0) spec.taper = taper;
    const allowance = num("#modelPartAllowance");
    if (allowance !== 0) spec.allowance = allowance;
  }
  if (kind === "plate" || kind === "bracket") {
    spec.size = [num("#modelPartWidth"), num("#modelPartDepth"), num("#modelPartGauge")];
    spec.holeFor = holeForNow();
    spec.holes = num("#modelPartHoles");
    if (kind === "plate") {
      const pitch = num("#modelPartPitch");
      if (pitch !== 0) spec.pitchCircle = pitch;
    }
    if (holeForNow() === "free") spec.bore = num("#modelPartBore");
    else spec.allowance = num("#modelPartAllowance");
  }
  return spec;
}

function syncSpringCurrentLengthButton() {
  const btn = document.querySelector<HTMLButtonElement>("#modelPartUseCurrentLength");
  if (!btn) return;
  const len = hooks?.editing?.() && partKindNow() === "spring" ? hooks?.seatedSpringLength?.() : null;
  if (len && Number.isFinite(len) && len > 0) {
    btn.removeAttribute("aria-disabled");
    btn.classList.remove("is-disabled");
    btn.dataset.tip = `Copy seated length (${len.toFixed(2)} mm) into Typed length.`;
  } else {
    btn.setAttribute("aria-disabled", "true");
    btn.classList.add("is-disabled");
    btn.dataset.tip = "Seat this spring in Pose to copy its current length.";
  }
}

function paintPartNote() {
  const row = document.querySelector("#modelPartRow");
  if (!row || primitiveKind() !== "part") return;
  const fields = partFields();
  row.textContent = fields.partKind === "spring"
    ? springRowText(fields)
    : fields.partKind === "bearing"
      ? bearingRowText(fields)
      : partRowText(fields.partKind ?? "", fields.nominal ?? "M6", fields.article, fields.holeFor, fields.section, fields.diameter, fields.grooves);
  const axial = document.querySelector("#modelPartBearingAxial");
  if (axial) {
    const res = fields.partKind === "bearing" ? resolveBearing(bearingInput(fields)) : null;
    axial.textContent = res && !("reason" in res) ? bearingAxialLine(res) ?? "" : "";
  }
  if (fields.partKind === "spring") syncSpringCurrentLengthButton();
}

/** The sentence a fastener is refused with before anything is sent; null for any other primitive, or a fine part. */
function partRefused(): string | null {
  if (primitiveKind() !== "part" || joinOpen() || (tool !== "create" && tool !== "boolean")) return null;
  return partProblem(partFields());
}

/** The sentence a gear's numbers are refused with before anything is sent; null for any other primitive, or a fine gear. */
function gearRefused(): string | null {
  if (primitiveKind() !== "gear" || joinOpen() || (tool !== "create" && tool !== "boolean")) return null;
  const spec = fieldPrimitive();
  const gear = gearOf(spec);
  return gear ? gearRefusal(gear, spec.height) : null;
}

/** Pick a primitive, which is also what Boolean combines with from then on. From the keyboard, focus follows, as in any radio group. */
function setPrimitive(kind: PrimitiveKind, focus: boolean) {
  const wasObject = joinOpen();
  primKind = kind;
  withObject = false;
  // A gear starts 6 mm thick while Height is still as the panel opened.
  const height = document.querySelector<HTMLInputElement>("#modelHeight");
  if (kind === "gear" && !edit && height && height.value === height.defaultValue && !height.dataset.expr) writeFields(["modelHeight"], [GEAR_DEFAULTS.thickness]);
  paintPrimRow();
  if (focus) document.querySelector<HTMLElement>(`#modelPrim [data-kind="${kind}"]`)?.focus();
  if (wasObject) {
    renderJoinChoices();
    fx.model?.setObjectPicking(false);
    refreshApply();
    refreshNote();
  }
  syncFields();
  refreshGhost();
  keepNewSolidInView();
  paintGearMesh();
  hooks?.paramsChanged();
}

function onPrimKey(ev: KeyboardEvent) {
  const kinds = [...document.querySelectorAll<HTMLElement>("#modelPrim [data-kind]:not([hidden])")].map((button) => button.dataset.kind);
  const at = kinds.indexOf(joinOpen() ? "object" : primitiveKind());
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -at, End: kinds.length - 1 - at }[ev.key];
  if (step === undefined) return;
  const next = kinds[(at + step + kinds.length) % kinds.length];
  if (next !== "object" && !isPrimitiveKind(next)) return;
  ev.preventDefault();
  if (isPrimitiveKind(next)) {
    setPrimitive(next, true);
    return;
  }
  setWithObject(true);
  document.querySelector<HTMLElement>("#modelWithObject")?.focus();
}

function setAcross(flats: boolean) {
  paintAcross(flats);
  syncFields();
  refreshGhost();
  keepNewSolidInView();
  hooks?.paramsChanged();
}

function paintAcross(flats: boolean) {
  for (const [id, on] of [["#modelCorners", !flats], ["#modelFlats", flats]] as const) {
    const button = document.querySelector(id);
    button?.setAttribute("aria-pressed", on ? "true" : "false");
    button?.classList.toggle("on", on);
  }
}

/** --- F4. The Hole panel is placing one hole at each sketch point. --- */
export function sketchHolesArmed(): boolean {
  return holePointCount != null && tool === "hole";
}

/** How many, while that layout is open. */
export function sketchHoleCount(): number | null {
  return sketchHolesArmed() ? holePointCount : null;
}

/** Open the Hole panel for `count` points. Already-open Hole stays open, so H does not toggle it shut. */
export function openSketchHolePanel(count: number) {
  holePointCount = count;
  const panel = document.querySelector<HTMLElement>("#modelPanel");
  if (panel) panel.dataset.holes = "points";
  const note = document.querySelector("#modelHolePoints");
  if (note) note.textContent = holePointsSentence(count);
  if (tool === "hole") {
    syncFields();
    refreshApply();
    refreshNote();
    refreshGhost();
    hooks?.paramsChanged();
    return;
  }
  toggleTool("hole");
}

function clearSketchHoles() {
  holePointCount = null;
  const panel = document.querySelector<HTMLElement>("#modelPanel");
  if (panel) delete panel.dataset.holes;
  const note = document.querySelector("#modelHolePoints");
  if (note) note.textContent = "";
}

/** A hole that would miss the solid starts on the middle of its top. */
function applyHoleDefaults() {
  const box = hooks?.solidBox();
  if (!box) return;
  const frame = toolFrame();
  const typed: Vec3 = [num("#modelX"), num("#modelY"), num("#modelZ")];
  if (!isIdentityFrame(frame)) {
    // On a workplane a hole starts at its origin and drills along −W, unless the typed point is over the part, inside its
    // box along U and V and with some of it below along −W. With nothing behind the plane, as on Bed, it starts where the
    // part ends along W instead, as Hole starts on the top.
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => localPoint(frame, [c & 1 ? box.max[0] : box.min[0], c & 2 ? box.max[1] : box.min[1], c & 4 ? box.max[2] : box.min[2]]));
    const low = [0, 1, 2].map((i) => Math.min(...corners.map((p) => p[i]!)));
    const high = [0, 1, 2].map((i) => Math.max(...corners.map((p) => p[i]!)));
    const over = typed[0] > low[0]! && typed[0] < high[0]! && typed[1] > low[1]! && typed[1] < high[1]! && typed[2] > low[2]! + 1e-6 && typed[2] <= high[2]! + 1e-6;
    if (!over) writeFields(["modelX", "modelY", "modelZ"], [0, 0, low[2]! < -1e-6 ? 0 : Math.max(0, high[2]!)]);
    return;
  }
  const inside = typed[0] > box.min[0] && typed[0] < box.max[0] && typed[1] > box.min[1] && typed[1] < box.max[1];
  if (inside && typed[2] > box.min[2]) return;
  writeFields(["modelX", "modelY", "modelZ"], [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]]);
}

/** The hole's Through all and Counterbore boxes, and the screw list that ticks both. */
const HOLE_CHOICES: ReadonlySet<string> = new Set(["modelThrough", "modelCounterbore", "modelScrew"]);

/** The hole's Through all and Counterbore boxes, as ticked. */
/** S3 (U5). Fillet profile (G1 circular, G2 smooth, conic) and variable-radius toggle. */
/** S5. The blend's seam, G1 unless G2 is pressed. */
export function blendChoice(): "g1" | "g2" {
  const on = document.querySelector<HTMLButtonElement>('#modelBlendContinuity [aria-pressed="true"]')?.dataset.blendContinuity;
  return on === "g2" ? "g2" : "g1";
}

export function filletChoice(): FilletChoice {
  const on = document.querySelector<HTMLButtonElement>('#modelFilletProfile [aria-pressed="true"]')?.dataset.filletProfile;
  const continuity = on === "g2" || on === "conic" ? on : "g1";
  return { continuity, variable: document.querySelector<HTMLInputElement>("#modelFilletVariable")?.checked ?? false };
}

function paintFillet(choice: FilletChoice) {
  document.querySelectorAll<HTMLButtonElement>("#modelFilletProfile [data-fillet-profile]").forEach((button) => {
    const on = button.dataset.filletProfile === choice.continuity;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
  const box = document.querySelector<HTMLInputElement>("#modelFilletVariable");
  if (box) box.checked = choice.variable;
  syncFields();
}

/** A chamfer's sides: equal, two sizes, or a size and an angle, and whether Size runs along the lower face. */
export function chamferChoice(): ChamferChoice {
  const on = document.querySelector<HTMLButtonElement>('#modelChamferForm [aria-pressed="true"]')?.dataset.chamferForm;
  const form = on === "two" || on === "angle" ? on : "equal";
  return { form, flip: document.querySelector<HTMLInputElement>("#modelChamferFlip")?.checked ?? false };
}

function paintChamfer(choice: ChamferChoice) {
  document.querySelectorAll<HTMLButtonElement>("#modelChamferForm [data-chamfer-form]").forEach((button) => {
    const on = button.dataset.chamferForm === choice.form;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
  const box = document.querySelector<HTMLInputElement>("#modelChamferFlip");
  if (box) box.checked = choice.flip;
  paintChamferSide();
  syncFields();
}

function paintChamferSide() {
  const note = document.querySelector("#modelChamferSide");
  if (note) note.textContent = chamferChoice().flip ? "Size runs along each edge's lower face." : "Size runs along each edge's upper face.";
}

export function holeBoxes(): { through: boolean; counterbore: boolean } {
  return {
    through: document.querySelector<HTMLInputElement>("#modelThrough")?.checked ?? false,
    counterbore: document.querySelector<HTMLInputElement>("#modelCounterbore")?.checked ?? false,
  };
}

function setHoleBoxes(through: boolean, counterbore: boolean) {
  const boxes = [["#modelThrough", through], ["#modelCounterbore", counterbore]] as const;
  for (const [id, on] of boxes) {
    const box = document.querySelector<HTMLInputElement>(id);
    if (box) box.checked = on;
  }
}

// --- A2 shell ---
/** The Shell panel's closed box: on, the picks are ignored and the void stays inside. */
export function shellClosed(): boolean {
  return document.querySelector<HTMLInputElement>("#modelShellClosed")?.checked ?? false;
}

function setShellClosed(closed: boolean) {
  const box = document.querySelector<HTMLInputElement>("#modelShellClosed");
  if (box) box.checked = closed;
}

/** "2 faces open", or that the shell stays closed. */
function refreshShellFaces() {
  const note = document.querySelector("#modelShellFaces");
  if (!note) return;
  note.textContent = shellFacesLabel(selectedFaces(picks).length, shellClosed());
}

/** A box ticked or a screw picked: a screw fills the hole, through, with its counterbore. The fields follow at once. */
function holeChoiceChanged(id: string) {
  if (id === "modelScrew") {
    const name = document.querySelector<HTMLSelectElement>("#modelScrew")?.value;
    const screw = SCREWS.find((entry) => entry.name === name);
    if (screw) {
      setHoleBoxes(true, true);
      writeFields(["modelHoleR", "modelBoreR", "modelBoreD"], [screw.hole / 2, screw.bore / 2, screw.boreDepth]);
    }
  }
  syncFields();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
}

/** The screw list shows the screw the numbers are, else Custom. */
function paintScrew() {
  const list = document.querySelector<HTMLSelectElement>("#modelScrew");
  if (!list || tool !== "hole") return;
  const { through, counterbore } = holeBoxes();
  const screw = screwOf({ radius: num("#modelHoleR"), through, counterbore, boreRadius: num("#modelBoreR"), boreDepth: num("#modelBoreD") });
  list.value = screw?.name ?? "";
}

/** Where the hole drills, so the face pick is found: into the face clicked last, else as an edited step drilled, else down. */
function holeLead(): string {
  // --- F4. The points line is its own note. This one is the group's dry-run. ---
  if (holePointCount != null) return "";
  if (lastFace(picks) != null) return "Into the picked face.";
  const axis = hooks?.holeAxis() ?? [0, 0, -1];
  const down = Math.abs(axis[0]) < 1e-6 && Math.abs(axis[1]) < 1e-6 && axis[2] < -0.9;
  if (down) return "Straight down; click a face to drill into it.";
  if (!edit) return "Along −W; click a face to drill into it.";
  return "As the step drilled; click a face to drill into another.";
}

/** Two points that are still on top of each other start on opposite corners of the solid. */
/** What each Measure point was last put on, by a drag. A typed number clears its end: the number is no longer a pick. */
const measureEnds: { A: PickedPoint | null; B: PickedPoint | null } = { A: null, B: null };

/** A pick as a labelled point. Names are said only when another object is on screen to tell it from. */
function endOf(snap: NonNullable<HandleDrag["snap"]>): PickedPoint {
  const crowded = (hooks?.alignChoices().length ?? 0) > 0;
  return { at: [0, 0, 0], kind: snap.kind, ...(crowded ? { object: hooks?.objectName(snap.object) || undefined } : {}) };
}

/** The feature under each Measure point, filled in when the drag ends. The point distance stays the first sentence. */
interface MeasureHit {
  text: string;
  normal?: Vec3;
  face?: number;
  /** Set when the point is on a grey object. Absent on the open solid. */
  part?: string;
  positions?: Float32Array;
  pose?: Affine;
}
const measureHit: { A: MeasureHit | null; B: MeasureHit | null; pair: string } = { A: null, B: null, pair: "" };
let measureGen = 0;

function clearMeasureHit(which?: "A" | "B") {
  measureGen += 1;
  if (!which || which === "A") measureHit.A = null;
  if (!which || which === "B") measureHit.B = null;
  measureHit.pair = "";
}

function hitOf(snap: HandleDrag["snap"]): MeasureHit | null {
  if (!snap) return null;
  if (snap.face != null && !snap.object) {
    const solid = hooks?.openSolid() ?? null;
    if (!solid) return null;
    const read = readSolidClick(solid, snap.face);
    const placed = hooks?.measurePart();
    return { text: read.text, normal: read.normal && [read.normal[0], read.normal[1], read.normal[2]], face: snap.face, positions: placed?.positions, pose: placed?.pose };
  }
  if (snap.tri == null) return null;
  const placed = hooks?.measurePart(snap.object);
  if (!placed) return null;
  const read = readMeshClick(placed.positions, snap.tri);
  return { text: read.text, normal: read.normal && [read.normal[0], read.normal[1], read.normal[2]], part: snap.object, positions: placed.positions, pose: placed.pose };
}

/** Distance and angle for two faces of one part, or the nearest gap between two parts. A newer click wins. */
async function settleMeasurePair() {
  const gen = ++measureGen;
  const a = measureHit.A;
  const b = measureHit.B;
  measureHit.pair = "";
  if (!a?.text || !b?.text) {
    refreshNote();
    return;
  }
  const same = (a.part ?? "") === (b.part ?? "");
  if (same && a.face != null && b.face != null && !a.part && a.normal && b.normal) {
    const distance = await hooks?.faceDistance(a.face, b.face);
    if (gen !== measureGen) return;
    measureHit.pair = pairSentence({ normal: a.normal }, { normal: b.normal }, distance != null ? { distanceMm: distance } : {});
  } else if (same && a.normal && b.normal) {
    measureHit.pair = pairSentence({ normal: a.normal }, { normal: b.normal }, {});
  } else if (!same && a.positions && a.pose && b.positions && b.pose) {
    const gap = await readPartGap({ positions: a.positions, pose: a.pose }, { positions: b.positions, pose: b.pose });
    if (gen !== measureGen || !Number.isFinite(gap)) return;
    const curved = (!a.part || !b.part) && !!hooks?.openSolid()?.faces.some((face) => face.surface);
    let chord: number | undefined;
    if (curved) {
      const { MESH_TOLERANCE_MM } = await import("../interference.ts");
      if (gen !== measureGen) return;
      chord = MESH_TOLERANCE_MM;
    }
    measureHit.pair = gapSentence(gap, chord);
  }
  if (gen === measureGen) refreshNote();
}

function applyMeasureDefaults() {
  measureEnds.A = null;
  measureEnds.B = null;
  clearMeasureHit();
  const box = hooks?.solidBox();
  if (!box) return;
  const same = ["x", "y", "z"].every((axis) => num(`#modelA${axis}`) === num(`#modelB${axis}`));
  if (!same) return;
  writeFields(["modelAx", "modelAy", "modelAz", "modelBx", "modelBy", "modelBz"], [...box.min, ...box.max]);
}

function writeFields(fields: readonly string[], values: readonly number[]) {
  fields.forEach((field, i) => {
    const input = document.querySelector<HTMLInputElement>(`#${field}`);
    if (!input) return;
    clearExpression(input);
    input.value = fieldText((values[i] ?? 0) * shownScale(field));
  });
}

/** The Split panel's base: X, Y, Z, or Face. */
export function splitMode(): PlaneMode {
  const mode = document.querySelector<HTMLElement>('#modelPlaneModes [aria-pressed="true"]')?.dataset.plane;
  return mode === "x" || mode === "y" || mode === "face" ? mode : "z";
}

/** X, Y, Z, or Face. The plane goes to the middle of the part along the new base; the tilts stay. */
function setPlaneMode(mode: PlaneMode) {
  paintPlaneMode(mode);
  applySplitDefaults();
  refreshApply();
  refreshNote();
  refreshGhost();
  hooks?.paramsChanged();
}

function paintPlaneMode(mode: PlaneMode) {
  document.querySelectorAll<HTMLButtonElement>("#modelPlaneModes [data-plane]").forEach((button) => {
    const on = button.dataset.plane === mode;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

function splitPlan(): SplitPlan | null {
  const split = hooks?.split();
  return split && "plan" in split ? split.plan : null;
}

/** The face the split's number was last put in the middle for. */
let seatedFace: number | null = null;

/** The plane's number goes to the middle of the part, and its label and limits follow the mode. Face picks faces. */
function applySplitDefaults() {
  if (splitMode() === "face" && document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  seatedFace = lastFace(picks);
  const range = splitPlan()?.range;
  if (range) writeFields(["modelPlane"], [range.mid]);
  syncSplitField();
}

/** "Plane X" or "Offset into the part", and the limits a scrub stops at, which a tilt moves. */
function syncSplitField() {
  const mode = splitMode();
  const label = document.querySelector("#modelPlaneLabel");
  const input = document.querySelector<HTMLInputElement>("#modelPlane");
  const text = mode === "face" ? "Offset into the part" : `Plane ${axisNames()["xyz".indexOf(mode)]}`;
  if (label) label.textContent = text;
  if (!input) return;
  input.setAttribute("aria-label", `${text}, mm`);
  const range = splitPlan()?.range;
  if (!range) {
    input.removeAttribute("min");
    input.removeAttribute("max");
    return;
  }
  // Rounded inward, so the limits are values the field can show and a plane on them still cuts.
  input.min = String(Math.ceil(range.min * 100) / 100);
  input.max = String(Math.floor(range.max * 100) / 100);
}

/** --- docs/plan-kicad-parts.md D7. Set origin's six numbers: the new origin, then the turn about it. */
const ORIGIN_FIELDS = ["modelOriginX", "modelOriginY", "modelOriginZ", "modelOriginRx", "modelOriginRy", "modelOriginRz"] as const;

/** Why Set origin cannot run on the open part, or "": a member of an assembly is turned by its assembly in Pose. */
function originBlocked(): string {
  return hooks?.placeFrame() != null ? SET_ORIGIN_MEMBER : "";
}

function refreshTools() {
  const legal = hooks?.splitLegal() ?? false;
  document.querySelectorAll<HTMLButtonElement>(".model-tool[data-tool]").forEach((button) => {
    const id = button.dataset.tool ?? "";
    if (id === "check") {
      button.dataset.tipIdle ??= button.dataset.tip ?? "";
      const reason = actionReason("model-check");
      button.disabled = false;
      button.setAttribute("aria-disabled", reason ? "true" : "false");
      button.classList.toggle("is-disabled", !!reason);
      const idle = button.dataset.tipIdle.split("\n")[0] ?? button.dataset.tipIdle;
      button.dataset.tip = reason ? `${idle}\n${reason}` : idle;
      if (reason) button.title = reason;
      else button.removeAttribute("title");
      return;
    }
    button.dataset.tipIdle ??= button.dataset.tip ?? "";
    const held = locked != null && id !== "create" && id !== "check";
    const viewOnly = !editable && !KEEPS_SOLID.has(id) && !(sheetMode && SHEET_TOOLS.has(id));
    // --- docs/plan-kicad-parts.md D7. Set origin is off on a member of an assembly, with the reason in its tip.
    const member = id === "origin" ? originBlocked() : "";
    const blocked = held ? locked : viewOnly ? VIEW_ONLY_TIP : member || toolBlockedTip(id, picks, legal);
    const off = held || viewOnly || member !== "" || !toolAvailable(id, picks, legal);
    // aria-disabled stays in the tab order, so a keyboard user can land on the button and read why.
    button.disabled = false;
    button.setAttribute("aria-disabled", off ? "true" : "false");
    button.classList.toggle("is-disabled", off);
    button.dataset.tip = blocked || button.dataset.tipIdle;
    if (off && blocked) button.title = blocked;
    else button.removeAttribute("title");
  });
  refreshSketchTool();
}

/** Sketch is not a `data-tool` button, so the rail pass above never reaches it. */
function refreshSketchTool() {
  const button = document.querySelector<HTMLButtonElement>("#modelToolSketch");
  if (!button) return;
  button.dataset.tipIdle ??= button.dataset.tip ?? "Sketch";
  const blocked = locked != null ? locked : !editable ? VIEW_ONLY_TIP : "";
  const busy = button.getAttribute("aria-pressed") === "true";
  button.setAttribute("aria-disabled", blocked ? "true" : "false");
  button.classList.toggle("is-disabled", blocked !== "");
  button.dataset.tip = blocked || (busy ? "Finish the sketch on the card, or press Esc." : button.dataset.tipIdle);
  if (blocked) button.title = blocked;
  else button.removeAttribute("title");
}

function paintApplyBuilding(button: HTMLButtonElement) {
  const show = waiting && modelActionsShownBusy();
  if (show) {
    if (!button.dataset.tipIdle && button.dataset.tip && button.dataset.tip !== MODEL_BUILDING) button.dataset.tipIdle = button.dataset.tip;
    button.title = MODEL_BUILDING;
    button.dataset.tip = MODEL_BUILDING;
    return;
  }
  if (button.title === MODEL_BUILDING) button.removeAttribute("title");
  if (button.dataset.tip === MODEL_BUILDING && button.dataset.tipIdle) button.dataset.tip = button.dataset.tipIdle;
}

function refreshApply() {
  const button = document.querySelector<HTMLButtonElement>("#modelApply");
  // An open card says when its Apply is ready.
  if (!button || card) return;
  const busyLook = waiting && modelActionsShownBusy();
  // --- P1: Apply moves the selected faces once the distance is a real change and the dry-run agrees. ---
  if (tool === "pushpull") {
    const distance = num("#modelPull");
    const face = picks.some((pick) => pick.kind === "face");
    const probeOk = !!probe && probe.phase === "done" && probe.ok;
    button.disabled = busyLook || !face || distance === 0 || !probeOk || (!!edit && !!hooks?.editUnchanged());
    paintApplyBuilding(button);
    return;
  }
  // --- docs/plan-kicad-parts.md D7. Set origin is ready once it names a new origin or a turn, on a part in no assembly.
  if (tool === "origin") {
    const moves = ORIGIN_FIELDS.some((id) => num(`#${id}`) !== 0);
    button.disabled = busyLook || !moves || originBlocked() !== "" || (!!edit && !!hooks?.editUnchanged());
    paintApplyBuilding(button);
    return;
  }
  if (tool === "draft") {
    const angle = num("#modelDraft");
    const face = picks.some((pick) => pick.kind === "face");
    const probeOk = !!probe && probe.phase === "done" && probe.ok;
    button.disabled = busyLook || !face || angle === 0 || angle < -30 || angle > 30 || !probeOk || (!!edit && !!hooks?.editUnchanged());
    paintApplyBuilding(button);
    return;
  }
  // --- A5. A step's edges need no pick: Apply waits on that step and the dry-run. ---
  const current = tool;
  const parallel = document.querySelector<HTMLButtonElement>("#modelEdgesParallel");
  if (parallel) {
    const reason = hooks?.parallelReason() ?? null;
    parallel.dataset.tipIdle ??= parallel.dataset.tip ?? "";
    parallel.disabled = !!reason;
    parallel.dataset.tip = parallel.dataset.tipIdle + (reason ? "\n" + reason : "");
  }
  const stepBlend = (current === "fillet" || current === "chamfer") && edgeSource === "step";
  const ready = !current
    ? false
    : stepBlend
      ? edgeStepKnown() && probeAllowsApply(current, probe)
      : modelApplyReady(current, picks, num("#modelFactor"), current === "split" && !!splitPlan()?.inside, probeAllowsApply(current, probe));
  button.disabled = busyLook || !current || (picksObject() && !joinTool) || (!!edit && !!hooks?.editUnchanged()) || !ready || gearRefused() !== null || partRefused() !== null;
  paintApplyBuilding(button);
}

function refreshNote() {
  const note = document.querySelector("#modelNote");
  if (!note) return;
  let text = "";
  let bad = false;
  const gearNo = gearRefused();
  const partNo = partRefused();
  if (gearNo) {
    text = gearNo;
    bad = true;
  } else if (partNo) {
    text = partNo;
    bad = true;
  } else if (edit && hooks?.editUnchanged()) {
    text = tool === "fillet" || tool === "chamfer" ? "Change the size or the edges to update this step." : tool === "shell" ? "Change the thickness or the open faces to update this step." : "Change a number to update this step.";
  } else if (edit && tool === "create") {
    text = "The steps after it are built again on the new solid.";
  } else if (tool === "origin") {
    // --- docs/plan-kicad-parts.md D7.
    const why = originBlocked();
    text = why || "This point becomes 0, 0, 0 of the part's own frame, then the part turns about it. Its shape stays. Workplane sets where you type numbers; Set origin moves the solid.";
    bad = why !== "";
  } else if (tool === "split") {
    const split = hooks?.split();
    if (split) ({ text, bad } = splitNote(split));
  } else if ((tool === "fillet" || tool === "chamfer") && edgeSource === "step") {
    // --- D32. A step that is not on this solid is said once, on the line under its field.
    if (!edgeStepKnown()) {
      text = "";
    } else if (isProbed(tool)) {
      const status = probeNote(tool, probe);
      text = status?.text ?? "";
      bad = status?.bad ?? false;
    }
  } else if ((tool === "fillet" || tool === "chamfer") && selectedEdges(picks).length === 0) {
    text = "Pick an edge.";
  } else if (tool === "patch" && selectedEdges(picks).length < 2) {
    text = "Pick the edges around the opening.";
  } else if (tool === "blend" && selectedEdges(picks).length < 2) {
    text = "Pick an open edge on each side.";
  } else if (tool === "sculpt") {
    text = "Drag a pole, a row, or a column. Release commits the surface.";
  } else if (tool === "scale") {
    text = "About the centre. Placement scale becomes 100%.";
  } else if (tool === "measure") {
    text = [measureNote(point("A"), point("B")), endsText(measureEnds.A, measureEnds.B), measureHit.A?.text, measureHit.B?.text, measureHit.pair].filter(Boolean).join(" ");
  } else if (tool === "place") {
    text = "From where it started, turning about its centre. The plate does not move.";
  } else if (tool === "workplane") {
    ({ text, bad } = wpProblem ?? { text: workplaneNote(openPlane()), bad: false });
  } else if (tool === "create") {
    text = state.plate.objects.length === 0 ? "Lands at the origin, on Z 0." : "Lands beside the other objects, as a new object.";
  // --- P1: the panel's note. The hover sentence lives in the readout. ---
  } else if (tool === "pushpull") {
    if (!picks.some((pick) => pick.kind === "face")) text = "Pick a face.";
    else if (num("#modelPull") === 0) text = "Type a distance, or drag the face. Alt adds or cuts material on that face only.";
    else {
      const status = probeNote("moveFaces", probe);
      text = status?.text ?? "";
      bad = status?.bad ?? false;
    }
  } else if (tool === "check") {
    // --- A7 model check ---
    text = modelCheckNote();
  } else if (picksObject() && !joinTool) {
    text = (hooks?.joinChoices().length ?? 0) > 0 ? "Pick the tool: click a grey object, or one in the list." : "";
  } else if (isFeatureTool(tool)) {
    // --- A3 composite features ---
    const refused = hooks?.featureView().note;
    if (refused) {
      text = refused;
      bad = true;
    } else {
      const status = probeNote(tool, probe);
      text = status?.text ?? "";
      bad = status?.bad ?? false;
    }
    // --- end A3 ---
  } else if (isRepeatTool(tool)) {
    // --- A4 pattern and mirror ---
    const view = hooks?.repeatView();
    const line = document.querySelector("#modelRepeatOf");
    if (line) line.textContent = view?.repeating ?? "";
    if (view?.note) {
      text = view.note;
      bad = true;
    } else {
      const status = probeNote(tool, probe);
      text = status?.text ?? "";
      bad = status?.bad ?? false;
    }
    // --- end A4 ---
  } else if (tool === "draft") {
    if (!picks.some((pick) => pick.kind === "face")) text = "Pick a wall.";
    else if (num("#modelDraft") === 0) text = "Type an angle. Positive opens the walls toward the pull, so the part releases.";
    else {
      const status = probeNote("draft", probe);
      text = status?.text ?? "";
      bad = status?.bad ?? false;
    }
  } else if (tool === "hole" && holePointCount != null) {
    // --- F4. The group is what the kernel checks, so the note is the group's. ---
    const status = probeNote("group", probe);
    text = `${holeLead()} ${status?.text ?? ""}`.trim();
    bad = status?.bad ?? false;
  } else if (isProbed(tool)) {
    const lead = tool === "hole" ? `${holeLead()} ` : "";
    const status = probeNote(tool, probe);
    text = `${lead}${status?.text ?? ""}`.trim();
    bad = status?.bad ?? false;
  }
  note.textContent = text;
  note.classList.toggle("is-bad", bad);
  note.classList.toggle("is-prompt", /^(Pick|Select|Switch|Choose) /.test(text));
  note.toggleAttribute("hidden", text.length === 0);
  paintGearMesh();
  refreshShellFaces();
}

/**
 * The gear card's mesh line: how this gear sits against the one it meshes with, or the nearest gear it reaches. A
 * gear that reaches no other says nothing: a new solid lands clear of the others, and "clear" is not news.
 */
function paintGearMesh() {
  const line = document.querySelector<HTMLElement>("#modelGearMesh");
  if (!line) return;
  const open = (tool === "create" || tool === "boolean") && primitiveKind() === "gear" && !joinOpen() && gearRefused() === null;
  const spec = open ? (tool === "create" ? hooks?.newSolidAt(fieldPrimitive()) ?? fieldPrimitive() : planePrimitive(fieldPrimitive(), toolFrame())) : null;
  const self = spec ? gearAt(spec) : null;
  const nearest = self ? nearestVerdict(self, hooks?.gearMates(tool === "boolean") ?? []) : null;
  if (!nearest || nearest.report.verdict === "apart") {
    line.textContent = "";
    line.classList.remove("is-bad");
    line.hidden = true;
    return;
  }
  const bad = nearest.report.verdict !== "meshing";
  line.textContent = verdictSentence(nearest.other.label, nearest.report.verdict, nearest.report.reason, nearest.report.distanceMm, nearest.report.workingMm);
  line.classList.toggle("is-bad", bad);
  line.hidden = false;
}

/**
 * P1. While this returns true, Push/Pull owns the arrow and the ghost, including when no tool is open.
 * It returns false when another tool should draw, and that path is unchanged.
 */
let pullLive: (() => boolean) | null = null;

export function setPullLive(next: (() => boolean) | null) {
  pullLive = next;
}

/** P1. A kernel preview may stand in for the solid while Push/Pull drags, even though no tool panel is open. */
let allowPullPreview = false;

export function setAllowPullPreview(on: boolean) {
  allowPullPreview = on;
}

/** P1. Whether the dry-run's shape is the one on screen. */
export function modelPreviewFresh(): boolean {
  return previewFresh();
}

function refreshGhost() {
  const view = fx.model;
  if (!view) return;
  if (card && state.stage === "model") {
    view.setGhost(card.ghost());
    view.setHandles(card.handles());
    view.setRemovedFaces(false);
    refreshDatum();
    return;
  }
  // --- P1 ---
  if (pullLive?.()) {
    view.setRemovedFaces(false);
    refreshDatum();
    return;
  }
  if (state.stage !== "model" || !tool) {
    view.setGhost(null);
    view.setHandles([]);
    view.setRemovedFaces(false);
    refreshDatum();
    return;
  }
  view.setGhost(ghostFor(tool));
  // The tool object is moved by Place, on its own; nothing here drags it.
  view.setHandles(joinOpen() ? [] : handlesFor(tool, dragContext()));
  // --- A2 shell: picked faces that will open are drawn as removed. A closed shell ignores them. ---
  view.setRemovedFaces(tool === "shell" && !shellClosed() && selectedFaces(picks).length > 0);
  refreshDatum();
}

function dragContext(): DragContext {
  const box = hooks?.solidBox() ?? null;
  const center: Vec3 = box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] : [0, 0, 0];
  const extent = box ? Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2], 1) : 1;
  // --- A5. The size handle sits on a step edge when the blend takes its edges from a step. ---
  const edge = (tool === "fillet" || tool === "chamfer") && edgeSource === "step" ? (stepEdgeIndexes[0] ?? null) : lastEdge(picks);
  const points = edge == null ? null : hooks?.edgePoints(edge) ?? null;
  return {
    read: (field) => num(`#${field}`),
    primitive: primitiveKind(),
    ring: gearRing(),
    rack: gearKind() === "rack",
    partKind: primitiveKind() === "part" ? partKindNow() : undefined,
    holeFree: primitiveKind() === "part" && (partKindNow() === "plate" || partKindNow() === "bracket") && holeForNow() === "free",
    springPrintTyped: primitiveKind() === "part" && partKindNow() === "spring" && springPrintModeNow() === "typed",
    springEnds: primitiveKind() === "part" && partKindNow() === "spring" ? springEndsNow() : undefined,
    center,
    extent,
    split: tool === "split" ? splitPlan() : null,
    edge: points ? edgeAnchor(points, center) : null,
    holeAxis: hooks?.holeAxis() ?? [0, 0, -1],
    hole: holeBoxes(),
    // --- F4 ---
    sketchHoles: holePointCount != null,
    sketchHoleMarks: holePointCount != null ? (hooks?.sketchHoleView()?.marks ?? []).map((mark) => ({ at: mark.origin })) : undefined,
    // --- A2 shell ---
    shell: hooks?.shellSeat() ?? null,
    frame: tool === "workplane" ? openPlane() : toolFrame(),
    // --- A3 composite features ---
    ...(isFeatureTool(tool) ? { feature: featureDrag(tool) } : {}),
    // --- end A3 ---
    // --- A4. Linear until the panel says polar or path. ---
    ...(tool === "pattern" ? { repeat: { mode: repeatModeNow() } } : {}),
    ...(tool === "chamfer" ? { chamfer: chamferChoice().form } : {}),
    ...(tool === "fillet" ? { fillet: filletChoice() } : {}),
    ...(tool === "place" && hooks?.placeAxes() ? { placeAxes: hooks.placeAxes()! } : {}),
  };
}

/** A viewport handle moved. Its fields change as if typed, so the ghost, the dry-run, and Apply follow. */
function onHandleDrag(drag: HandleDrag) {
  if (card) {
    card.drag(drag);
    return;
  }
  if (!tool) return;
  writeFields(drag.handle.fields, drag.values);
  if (tool === "place") {
    placeChanged(drag.handle.fields[0]!, drag.phase === "end" ? "end" : "drag");
    return;
  }
  if (tool === "workplane") {
    const slide = drag.handle.fields.length === 3;
    if (slide && !wpGrab) wpGrab = [...wpExact.origin];
    const values = slide ? drag.values.map((value, i) => wpGrab![i]! + value - drag.handle.values[i]!) : drag.values;
    if (drag.phase === "end") wpGrab = null;
    workplaneChanged(drag.handle.fields, values, drag.phase === "end" ? "end" : "drag");
    return;
  }
  if (tool === "measure" && (drag.handle.id === "measure-a" || drag.handle.id === "measure-b")) {
    const which = drag.handle.id === "measure-a" ? "A" : "B";
    measureEnds[which] = drag.snap ? endOf(drag.snap) : null;
    if (drag.phase === "end") {
      measureHit[which] = hitOf(drag.snap);
      void settleMeasurePair();
    } else clearMeasureHit(which);
  }
  // --- A4. Dragging the plane point leaves the picked face; dragging the path point edits the last one. ---
  if (tool === "mirror" && drag.handle.fields.includes("modelMirX")) unlockMirrorFace();
  if (tool === "pattern" && drag.handle.fields.includes("modelPatPx") && pathPointCount() > 0) {
    setLastPathPoint([drag.values[0] ?? 0, drag.values[1] ?? 0, drag.values[2] ?? 0]);
    paintPathList();
  }
  // A spring's length knob writes its field as a person typing it would: the length is then theirs, not the default.
  // A drag of wire, mean diameter or coils re-derives an untouched free length, as typing those does.
  for (const field of drag.handle.fields) {
    if (field === "modelPartFreeLength" || field === "modelPartPrintLength") {
      const el = document.querySelector<HTMLInputElement>(`#${field}`);
      if (el) el.dataset.touched = "1";
    }
    if (field === "modelPartWire" || field === "modelPartDiameter" || field === "modelPartCoils") syncSpringDefaultFree();
    if (partKindNow() === "bearing" && (field === "modelPartDiameter" || field === "modelPartBearingWidth")) {
      const bSize = document.querySelector<HTMLSelectElement>("#modelPartBearingSize");
      if (bSize) bSize.value = "custom";
    }
  }
  document.querySelector("#modelPanel")?.dispatchEvent(new Event("input", { bubbles: true }));
  if (tool === "measure") refreshNote();
  if (drag.phase === "end") {
    hooks?.probeNow();
    keepNewSolidInView();
    // --- A7 model check --- a drag's last value runs now, not after the typing wait.
    if (tool === "check") queueModelCheck(false);
  }
}

/**
 * With no solid open, a new solid that a settled number or a picked primitive grew out of the view is framed again.
 * While a number is still being typed or dragged the view stays put, and a ghost still on screen never moves it.
 */
function keepNewSolidInView() {
  if (tool !== "create" || hooks?.solidBox()) return;
  const spec = fieldPrimitive();
  const placed = hooks?.newSolidAt(spec);
  if (placed && fx.model && !fx.model.inView(primitiveBounds(placed))) hooks?.frameNewSolid(spec);
}

/** A Place field changed by typing, a scrub, or a drag. Only that field moves the object. */
function placeChanged(id: string, phase: PlacePhase) {
  const field = PLACE_KEYS[PLACE_FIELDS.indexOf(id as (typeof PLACE_FIELDS)[number])];
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  // A field cleared, or half typed ("-"), is no number yet: the part stays where it is. A ring's 81.6° is off the
  // field's 1° step and is still a number: the part turns to it, so the field never shows a turn the part lacks.
  if (!field || !input || input.value.trim() === "" || input.validity.badInput) return;
  hooks?.placeMoved(field, num(`#${id}`), phase);
  refreshGhost();
}

let alignPainted = "";

/**
 * The Align to... row lists the other objects and the ways to line up. It is painted again only when that changes, so a
 * drag that moves the part leaves a select under the hand alone.
 */
function paintAlignRow() {
  const to = document.querySelector<HTMLSelectElement>("#modelAlignTo");
  const how = document.querySelector<HTMLSelectElement>("#modelAlignHow");
  const go = document.querySelector<HTMLButtonElement>("#modelAlignGo");
  if (!to || !how || !go) return;
  const others = hooks?.alignChoices() ?? [];
  const targets = modelAlignToHtml(others);
  const ways = alignHowHtml(modelAlignPick);
  const key = `${targets}|${ways}`;
  if (key !== alignPainted) {
    alignPainted = key;
    setHtml(to, targets);
    setHtml(how, ways);
  }
  const none = others.length === 0;
  to.disabled = none;
  how.disabled = none;
  go.disabled = none;
  document.querySelector("#modelAlign")?.setAttribute("data-empty", none ? "1" : "0");
}

function alignPicked(select: HTMLSelectElement) {
  if (select.id === "modelAlignTo") {
    modelAlignPick.to = select.value;
    fx.model?.markAlignTarget(select.value || null);
  } else if (isAlignRelation(select.value)) {
    modelAlignPick.how = select.value;
  }
}

function alignNow() {
  const to = modelAlignPick.to;
  const how: AlignRelation = modelAlignPick.how;
  if (!to) return;
  const moved = hooks?.alignTo(to, how) ?? false;
  fx.model?.markAlignTarget(null);
  if (!moved) pushToast("Already lined up that way.", "info");
}

/**
 * The Place fields follow the open object's pose: on opening the tool, and after another object opens. The field
 * being typed in keeps its text, unless `all`: an undo or redo moves every field, the focused one too.
 */
export function syncPlaceFields(all = false) {
  if (tool !== "place") return;
  paintAlignRow();
  paintPlaceFrame();
  const settle = document.querySelector<HTMLInputElement>("#modelSettleOn");
  if (settle) settle.checked = settleOn();
  const fields = hooks?.placeFields();
  if (!fields) return;
  const active = document.activeElement;
  PLACE_FIELDS.forEach((field, i) => {
    const input = document.querySelector<HTMLInputElement>(`#${field}`);
    if (input && (all || input !== active)) input.value = fieldText(fields[PLACE_KEYS[i]!]);
  });
  refreshGhost();
}

/** --- Assemblies M11. The Part frame | Model frame switch: shown for a member of an assembly, pressed on its frame. */
function paintPlaceFrame() {
  const frame = hooks?.placeFrame() ?? null;
  const row = document.querySelector<HTMLElement>("#modelPlaceFrame");
  if (!row) return;
  row.hidden = frame === null;
  row.querySelectorAll<HTMLButtonElement>("[data-place-frame]").forEach((button) => {
    const on = button.dataset.placeFrame === frame;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

function openPlane(): Workplane {
  return hooks?.workplane() ?? GLOBAL_WORKPLANE;
}

/**
 * The frame Boolean's and Hole's origin fields and Split's axes are in: the open object's workplane, or model space
 * while a step is edited, whose fields are its op's own numbers, so an untouched panel sends the stored op exactly.
 */
export function toolFrame(): Workplane {
  return edit ? GLOBAL_WORKPLANE : openPlane();
}

/** X, Y, Z in model space, or U, V, W on a workplane. */
function axisNames(): string {
  return isIdentityFrame(toolFrame()) ? "XYZ" : "UVW";
}

function wpMode(): WorkplaneSource {
  const mode = document.querySelector<HTMLElement>('#modelWpModes [aria-pressed="true"]')?.dataset.wp;
  return mode === "bed" || mode === "face" ? mode : "global";
}

function paintWpMode(source: WorkplaneSource) {
  document.querySelectorAll<HTMLButtonElement>("#modelWpModes [data-wp]").forEach((button) => {
    const on = button.dataset.wp === source;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

/** Origin and turn fields, and Split's axis buttons, name the frame's axes. */
function retitleAxes() {
  const names = axisNames();
  for (const [i, id] of ["modelX", "modelY", "modelZ"].entries()) retitle(id, names[i]!, `Origin ${names[i]!.toLowerCase()}`);
  for (const [i, id] of ["modelRx", "modelRy", "modelRz"].entries()) retitle(id, `Turn ${names[i]}`, `Turn about ${names[i]!.toLowerCase()}, degrees`);
  for (const [i, id] of ["modelSplitX", "modelSplitY", "modelSplitZ"].entries()) {
    const button = document.querySelector<HTMLElement>(`#${id}`);
    if (!button || button.textContent === names[i]) continue;
    button.textContent = names[i]!;
    button.dataset.tip = `Cut square to ${names[i]}`;
  }
}

function retitle(id: string, text: string, aria: string) {
  const input = document.querySelector(`#${id}`);
  const span = input?.parentElement?.querySelector(".scrub-label");
  if (span && span.textContent !== text) span.textContent = text;
  if (input && input.getAttribute("aria-label") !== aria) input.setAttribute("aria-label", aria);
}

/** The datum shows while the Workplane tool is open and whenever the part has a frame, except while a step is edited. */
function refreshDatum() {
  const plane = openPlane();
  const show = state.stage === "model" && !edit && !hooks?.editing() && (tool === "workplane" || !isGlobalFrame(plane));
  fx.model?.setWorkplane(show ? plane : null);
  fx.model?.setDatumPick(tool === "workplane");
}

function setWpSource(source: WorkplaneSource) {
  wpProblem = null;
  wpAwaitsFace = false;
  if (source === "global") {
    putPlane(GLOBAL_WORKPLANE);
    return;
  }
  if (source === "bed") {
    const box = hooks?.solidBox();
    if (box) putPlane(workplaneOnBed(box));
    return;
  }
  if (document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") {
    document.querySelector<HTMLButtonElement>("#modelPickFace")?.click();
  }
  applyWpFace();
}

/** Face is chosen: the frame goes on the last picked face, or waits for one. */
function applyWpFace() {
  seatedWpFace = lastFace(picks);
  const face = hooks?.faceWorkplane() ?? null;
  if (face && face !== "curved") {
    wpProblem = null;
    wpAwaitsFace = false;
    putPlane(face);
    return;
  }
  wpAwaitsFace = true;
  wpProblem = face === "curved" ? { text: CURVED_FACE, bad: true } : { text: "Click a flat face to put the frame on it.", bad: false };
  paintWpMode("face");
  refreshNote();
}

function putPlane(plane: Workplane) {
  hooks?.workplaneSet(plane);
  syncWorkplaneFields(true);
}

/**
 * Workplane fields changed by typing, a scrub, or a drag: those fields take their new numbers and the others keep the
 * frame's exact ones, not the rounded ones shown, so a move never nudges the turn. A field cleared or half typed moves nothing.
 */
function workplaneChanged(fields: readonly string[], values: readonly number[], phase: PlacePhase) {
  const pending = fields.some((id) => {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    return !input || input.value.trim() === "" || !input.validity.valid;
  });
  if (pending) return;
  const next: Workplane = { source: wpExact.source, origin: [...wpExact.origin], turn: [...wpExact.turn] };
  fields.forEach((id, i) => {
    const at = WP_FIELDS.indexOf(id as (typeof WP_FIELDS)[number]);
    if (at < 0) return;
    if (at < 3) next.origin[at] = values[i]!;
    else next.turn[at - 3] = values[i]!;
  });
  wpProblem = null;
  wpAwaitsFace = false;
  wpExact = next;
  hooks?.workplaneMoved(next, phase);
  paintWpMode(next.source);
  paintWpPlanes(next);
  refreshNote();
  refreshGhost();
  refreshWpPrint();
}

/**
 * The workplane fields follow the open object: on opening the tool, after another object opens, and after an undo.
 * The field being typed keeps its text, unless `all`.
 */
export function syncWorkplaneFields(all = false) {
  retitleAxes();
  refreshDatum();
  if (tool !== "workplane") return;
  const plane = openPlane();
  wpExact = plane;
  const active = document.activeElement;
  WP_FIELDS.forEach((field, i) => {
    const input = document.querySelector<HTMLInputElement>(`#${field}`);
    const value = i < 3 ? plane.origin[i]! : plane.turn[i - 3]!;
    if (input && (all || input !== active)) input.value = fieldText(value);
  });
  if (all) {
    wpAwaitsFace = false;
    wpProblem = null;
  }
  paintWpMode(wpAwaitsFace ? "face" : plane.source);
  paintWpPlanes(plane);
  refreshWpPrint();
  refreshNote();
  refreshGhost();
}

/** --- docs/plan-kicad-parts.md D9. The frame goes on a named plane through its own origin, flipped or not: one step. */
function setWpPlane(name: PlaneName, flip: boolean) {
  wpProblem = null;
  wpAwaitsFace = false;
  const origin = openPlane().origin;
  putPlane({ source: "global", origin: [origin[0], origin[1], origin[2]], turn: namedPlaneTurn(name, flip) });
}

/** Flip turns a named plane over; on any other frame it only says how the next named plane is put. */
function flipWpPlane() {
  const named = planeNameOf(openPlane().turn);
  if (named) {
    setWpPlane(named.plane, !named.flip);
    return;
  }
  const button = document.querySelector<HTMLButtonElement>("#modelWpFlip");
  const on = button?.getAttribute("aria-pressed") !== "true";
  button?.setAttribute("aria-pressed", on ? "true" : "false");
  button?.classList.toggle("on", on);
}

/** XY, XZ or YZ is pressed when the frame is that plane; Flip when it is flipped. Another frame presses none. */
function paintWpPlanes(plane: Workplane) {
  const named = planeNameOf(plane.turn);
  document.querySelectorAll<HTMLButtonElement>("#modelWpPlanes [data-wp-plane]").forEach((button) => {
    const on = named?.plane === button.dataset.wpPlane;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
  const flip = document.querySelector<HTMLButtonElement>("#modelWpFlip");
  if (flip && named) {
    flip.setAttribute("aria-pressed", named.flip ? "true" : "false");
    flip.classList.toggle("on", named.flip);
  }
}

function refreshWpPrint() {
  const button = document.querySelector<HTMLButtonElement>("#modelWpPrint");
  if (button) button.disabled = tool !== "workplane" || (hooks?.printsWUp() ?? true);
}

function readBedPref(): boolean {
  try {
    return prefs.getBool(BED_KEY);
  } catch {
    return true;
  }
}

function setBed(on: boolean) {
  const button = document.querySelector("#modelBedToggle");
  button?.setAttribute("aria-pressed", on ? "true" : "false");
  button?.setAttribute("data-tip", on ? "Hide the bed and build volume" : "Show the bed and build volume for size");
  fx.model?.setBedVisible(on);
}

function point(which: "A" | "B"): Vec3 {
  return [num(`#model${which}x`), num(`#model${which}y`), num(`#model${which}z`)];
}

/** The last ghost mesh built, by the sizes it was built from: a move or a turn builds nothing. */
let ghostMesh: { key: string; mesh: Float32Array } | null = null;

function meshFor(spec: PrimitiveSpec): Float32Array {
  const key = JSON.stringify({ ...spec, origin: null, turn: null });
  if (ghostMesh?.key !== key) ghostMesh = { key, mesh: primitiveMesh(spec, { preview: true }) };
  return ghostMesh.mesh;
}

function ghostFor(current: ModelTool): ModelGhost | null {
  if (joinOpen()) {
    const part = edit ? hooks?.editJoinGhost() : joinTool ? hooks?.joinGhost(joinTool) : null;
    return part ? { kind: "object", ...part } : null;
  }
  if (current === "boolean" || current === "create") {
    const typed = fieldPrimitive();
    const spec = current === "create" ? hooks?.newSolidAt(typed) ?? typed : planePrimitive(typed, toolFrame());
    return { kind: "primitive", spec, mesh: meshFor(spec) };
  }
  if (current === "measure") return { kind: "measure", a: point("A"), b: point("B") };
  if (current === "split") {
    const plan = splitPlan();
    return plan ? { kind: "plane", origin: plan.origin, normal: plan.normal } : null;
  }
  // --- F4. One cylinder per point. A refusal paints that hole red. A checked shape replaces them. ---
  if (current === "hole" && holePointCount != null) {
    const view = hooks?.sketchHoleView() ?? null;
    if (!view?.marks.length || previewFresh()) return null;
    const failed = probe?.phase === "done" && !probe.ok ? refusedHole(probe.failedStep, view.marks.length) : undefined;
    return {
      kind: "holes",
      holes: view.marks.map((mark) => ({
        x: mark.origin[0],
        y: mark.origin[1],
        z: mark.origin[2],
        radius: mark.radius,
        depth: mark.depth,
        dir: mark.axis,
        ...(mark.bore ? { bore: mark.bore } : {}),
      })),
      ...(failed != null ? { failed } : {}),
    };
  }
  // The checked shape shows the hole or the blend itself; a stand-in drawn over it would only hide it.
  if ((current === "hole" || current === "fillet" || current === "chamfer") && previewFresh()) return null;
  if (current === "hole") {
    const at = planePoint(toolFrame(), [num("#modelX"), num("#modelY"), num("#modelZ")]);
    const dir = hooks?.holeAxis() ?? [0, 0, -1];
    const { through, counterbore } = holeBoxes();
    return {
      kind: "hole",
      x: at[0],
      y: at[1],
      z: at[2],
      radius: num("#modelHoleR"),
      depth: (through ? hooks?.throughLength(at, dir) : null) ?? num("#modelHoleD"),
      dir,
      ...(counterbore ? { bore: { radius: num("#modelBoreR"), depth: num("#modelBoreD") } } : {}),
    };
  }
  if (current === "scale") return { kind: "scale", factor: num("#modelFactor") };
  // --- A2 shell / A7 model check / P1: no stand-in. The dry-run's shape is the hollow, and the open faces are outlined as removed. The push/pull prism is drawn by the gesture. ---
  if (current === "place" || current === "workplane" || current === "check" || current === "shell" || current === "pushpull") return null;
  // --- A3 composite features: every piece, shaded (expansion stops at 400, so no ghost needs outlines only). A failed step is named for the view. ---
  if (isFeatureTool(current)) {
    const view = hooks?.featureView();
    // --- Text with real fonts: the letters' outlines, raised or cut by the depth, in place of the boxes of a piece.
    const letters = current === "text" ? view?.letters ?? null : null;
    paintTextThin(letters, view?.round ?? null);
    if (letters && view?.round) return curvedLettersGhost(letters, view.round, nozzleMm(), refreshGhost);
    if (letters) return lettersGhost(letters, nozzleMm(), refreshGhost);
    if (!view?.pieces?.length) return null;
    const failed = probe?.phase === "done" && !probe.ok ? probe.failedStep : undefined;
    return {
      kind: "pieces",
      outlines: false,
      ...(failed != null ? { failed } : {}),
      parts: view.pieces.map((piece) => ({ spec: piece.spec, mesh: featureMesh(piece.spec) })),
    };
  }
  // --- end A3 ---
  // --- A4 pattern and mirror: the same piece ghost as a feature. ---
  if (isRepeatTool(current)) {
    const view = hooks?.repeatView();
    if (!view?.pieces?.length) return null;
    const failed = probe?.phase === "done" && !probe.ok ? probe.failedStep : undefined;
    return {
      kind: "pieces",
      outlines: false,
      ...(failed != null ? { failed } : {}),
      parts: view.pieces.map((piece) => ({ spec: piece.spec, mesh: featureMesh(piece.spec) })),
    };
  }
  // --- end A4 ---
  // --- A5. A step's edges stand in for the picks until the dry-run's shape replaces them. ---
  const edges = edgeSource === "step" ? stepEdgeIndexes : selectedEdges(picks);
  if (edges.length === 0) return null;
  return { kind: "blend", edges, radius: num("#modelBlend") };
}

function num(id: string) {
  return fieldNumber(id.slice(1));
}

/** A checked shape is up for the numbers in the panel now, not one from before a number moved. */
function previewFresh(): boolean {
  return !!preview && probe?.phase === "done" && probe.ok;
}

/**
 * An edited step's numbers as stored, by field id, while the field still shows the text they were written as: a field
 * left alone sends its number exactly, though it shows it to the hundredth.
 */
const exact = new Map<string, { text: string; value: number }>();

/** The number in field `id` (no `#`): as typed, an expression, or an edited step's own while that field is untouched. */
export function fieldNumber(id: string): number {
  const input = document.querySelector<HTMLInputElement>(`#${id}`);
  const kept = exact.get(id);
  if (kept && input?.value === kept.text && !input.dataset.expr) return kept.value;
  const live = expressionValue(input);
  if (live != null) return live / shownScale(id);
  const value = Number(input?.value);
  return Number.isFinite(value) ? value / shownScale(id) : 0;
}

/** Expressions on the open panel, for the op that Apply stores. Hidden fields stay out. */
export function panelExprs(): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  document.querySelectorAll<HTMLInputElement>("#modelPanel input[data-expr]").forEach((input) => {
    const label = input.closest("label");
    if (!input.id || !input.dataset.expr || label?.hasAttribute("hidden")) return;
    out[input.id] = storedExpr(input.id, input.dataset.expr);
  });
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Put a stored step's expressions back into the fields that show its numbers. */
export function restoreFieldExprs(exprs: Record<string, string> | undefined) {
  if (!exprs) return;
  for (const [id, stored] of Object.entries(exprs)) {
    if (id.startsWith(PATH_KEY)) continue;
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (!input || !stored.trim()) continue;
    const text = shownExpr(id, stored);
    const value = evaluateText(text);
    if (value == null) continue;
    input.dataset.expr = text;
    input.type = "number";
    input.value = fieldText(value);
    input.title = text;
    input.classList.remove("is-bad");
    showExprMark(input, true);
  }
}

/**
 * --- D17. The table changed while a tool is open: every field written as an expression shows its new value, and the
 * panel reacts as it does to a typed number (its ghost, its dry-run). A field being typed in is left alone; a name the
 * table no longer has marks the field bad, as typing it would.
 */
export function followParameters() {
  if (!tool) return;
  for (const input of document.querySelectorAll<HTMLInputElement>("#modelPanel input[data-expr]")) {
    const text = input.dataset.expr;
    if (!text || document.activeElement === input) continue;
    let value: number;
    try {
      value = evaluate(text, fieldParams());
      if (!Number.isFinite(value)) throw new Error(`"${text}" is not a finite number.`);
    } catch (err) {
      input.classList.add("is-bad");
      input.setAttribute("aria-invalid", "true");
      input.title = appParamMessage(err instanceof Error ? err.message : String(err));
      showExprMark(input, false);
      continue;
    }
    input.classList.remove("is-bad");
    input.removeAttribute("aria-invalid");
    input.title = text;
    showExprMark(input, true);
    const shown = fieldText(value);
    if (input.value === shown) continue;
    input.value = shown;
    // As a typed number: the dry-run waits out the typing pause, so each keystroke in Parameters is not a probe.
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function fieldParams(): Params {
  return hooks?.parameters() ?? {};
}

function evaluateText(text: string): number | null {
  try {
    const value = evaluate(text, fieldParams());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function expressionValue(input: HTMLInputElement | null): number | null {
  if (!input) return null;
  const focused = document.activeElement === input;
  const text = focused ? input.value : input.dataset.expr;
  if (!text || isPlainNumber(text)) return null;
  return evaluateText(text);
}

function showExprMark(input: HTMLInputElement, on: boolean) {
  let mark = input.parentElement?.querySelector<HTMLElement>(":scope > .expr-mark");
  if (!mark && input.parentElement) {
    mark = document.createElement("span");
    mark.className = "expr-mark";
    mark.textContent = "ƒ";
    mark.setAttribute("aria-hidden", "true");
    input.insertAdjacentElement("afterend", mark);
  }
  if (mark) mark.hidden = !on;
}

function clearExpression(input: HTMLInputElement) {
  delete input.dataset.expr;
  input.classList.remove("is-bad");
  if (input.dataset.exprField) input.type = "number";
  if (input.title && input.dataset.exprField) input.title = "";
  showExprMark(input, false);
}

function bindExpressions() {
  const roots = [document.querySelector("#modelPanel"), document.querySelector("#sectionOffset")?.parentElement].filter((node): node is HTMLElement => !!node);
  const onFocus = (ev: Event) => {
    const input = ev.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "number" && input.dataset.exprField !== "1") return;
    if (input.type !== "number" && input.type !== "text") return;
    input.dataset.exprField = "1";
    const expr = input.dataset.expr;
    if (input.type === "number") input.type = "text";
    if (expr) input.value = expr;
    showExprMark(input, false);
    // The caret would otherwise sit in front of the old number, so a typed 90 became 900.
    input.select();
  };
  const onBlur = (ev: Event) => {
    const input = ev.target;
    if (!(input instanceof HTMLInputElement) || input.dataset.exprField !== "1") return;
    settleExpression(input);
  };
  for (const root of roots) {
    root.addEventListener("focusin", onFocus);
    root.addEventListener("focusout", onBlur);
  }
}

/** A bad expression's marks go. `aria-invalid` another check set (Check's thin wall) is that check's to clear. */
function clearExprBad(input: HTMLInputElement) {
  if (!input.classList.contains("is-bad")) return;
  input.classList.remove("is-bad");
  input.removeAttribute("aria-invalid");
}

function settleExpression(input: HTMLInputElement) {
  const text = input.value.trim();
  if (!text || isPlainNumber(text)) {
    delete input.dataset.expr;
    clearExprBad(input);
    if (input.title) input.title = "";
    input.type = "number";
    showExprMark(input, false);
    return;
  }
  try {
    const value = evaluate(text, fieldParams());
    if (!Number.isFinite(value)) throw new Error(`"${text}" is not a finite number.`);
    input.dataset.expr = text;
    clearExprBad(input);
    input.title = text;
    input.type = "number";
    input.value = fieldText(value);
    showExprMark(input, true);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  } catch (err) {
    input.classList.add("is-bad");
    input.setAttribute("aria-invalid", "true");
    input.title = appParamMessage(err instanceof Error ? err.message : String(err));
    input.type = "text";
    showExprMark(input, false);
  }
}

function onEnter(ev: KeyboardEvent) {
  if (ev.key !== "Enter" || ev.repeat || ev.altKey) return;
  // --- Text with real fonts: in the text box Enter starts a new line and Ctrl+Enter applies; everywhere else Enter applies.
  const typing = ev.target instanceof HTMLTextAreaElement && ev.target.id === "modelFeatText";
  if (typing ? !(ev.ctrlKey || ev.metaKey) : ev.ctrlKey || ev.metaKey) return;
  if (state.stage !== "model" || (!tool && !card)) return;
  const target = ev.target instanceof Element ? ev.target : null;
  // A button in the panel (a primitive, Corners or Flats, Fuse) takes Enter as its own click.
  if (!target?.closest("#modelPanel") || target.closest("button")) return;
  // A field that takes Enter itself (the Plugins panel's search opens the first match).
  if (target.closest("[data-own-enter]")) return;
  ev.preventDefault();
  ev.stopPropagation();
  document.querySelector<HTMLButtonElement>("#modelApply")?.click();
}

function bindScrub() {
  const root = document.querySelector<HTMLElement>("#modelPanel");
  if (!root) return;
  root.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || scrub) return;
    const handle = (ev.target as Element | null)?.closest<HTMLElement>("[data-scrub]");
    const input = handle?.parentElement?.querySelector<HTMLInputElement>("input");
    if (!handle || !input || input.disabled) return;
    const origin = Number(input.value);
    if (!Number.isFinite(origin)) return;
    if (ev.pointerType !== "touch") ev.preventDefault();
    const step = Number(input.step) > 0 ? Number(input.step) : 0.1;
    const snap = Number(handle.parentElement?.dataset.snap) > 0 ? Number(handle.parentElement?.dataset.snap) : step * 10;
    scrub = { id: ev.pointerId, input, startX: ev.clientX, startY: ev.clientY, origin, step, snap, mode: "pending" };
    window.addEventListener("pointermove", onScrubMove, { passive: false });
    window.addEventListener("pointerup", onScrubUp);
    window.addEventListener("pointercancel", onScrubUp);
  });
}

function onScrubMove(ev: PointerEvent) {
  const current = scrub;
  if (!current || ev.pointerId !== current.id) return;
  const dx = ev.clientX - current.startX;
  const dy = ev.clientY - current.startY;
  if (current.mode === "pending") {
    current.mode = scrubIntent(dx, dy);
    if (current.mode !== "scrub") return;
    clearExpression(current.input);
    if (current.input.dataset.exprField) current.input.type = "number";
  }
  if (current.mode !== "scrub") return;
  ev.preventDefault();
  // Shift is fine, a tenth of a step. Ctrl (Cmd) snaps to the field's increment.
  const fine = ev.shiftKey;
  const quantum = fine ? current.step / 10 : current.step;
  const total = scrubTarget(dx, false, quantum, quantum);
  let next = current.origin + total;
  if (ev.ctrlKey || ev.metaKey) next = snapStep(next, true, current.snap);
  if (current.input.dataset.whole !== undefined) next = Math.round(next);
  if (current.input.min !== "") {
    const min = Number(current.input.min);
    if (Number.isFinite(min)) next = Math.max(min, next);
  }
  if (current.input.max !== "") {
    const max = Number(current.input.max);
    if (Number.isFinite(max)) next = Math.min(max, next);
  }
  const places = current.input.dataset.whole !== undefined ? 0 : (quantum.toString().split(".")[1] ?? "").length;
  // A scrub back to nothing reads 0, not -0.0.
  const text = places > 0 ? next.toFixed(places).replace(/^-(0\.0+)$/, "$1") : String(Math.round(next) || 0);
  if (current.input.value === text) return;
  current.input.value = text;
  current.input.dispatchEvent(new Event("input", { bubbles: true }));
}

function onScrubUp(ev: PointerEvent) {
  if (!scrub || ev.pointerId !== scrub.id) return;
  const moved = scrub.mode === "scrub";
  scrub = null;
  window.removeEventListener("pointermove", onScrubMove);
  window.removeEventListener("pointerup", onScrubUp);
  window.removeEventListener("pointercancel", onScrubUp);
  if (moved) hooks?.probeNow();
}

// --- A3 composite features ---
const FEATURE_KEY = "lime-slice-model-feature";
/** E3. Only the features: Pattern and Mirror have had their own rail buttons since E3, so an older saved choice of them reads Pocket. */
type MenuTool = FeatureTool;
const FEATURE_TIPS: Record<MenuTool, string> = {
  pocket: "Pocket: cut a rect, circle, or arch into the picked face",
  boss: "Boss: raise a rect, circle, or arch from the picked face",
  texture: "Texture: cut a line, grid, brick, or shingle groove over the picked face",
  array: "Array: repeat a cell over the picked face, raised or cut",
  ribs: "Ribs: raise or cut ribs along the picked face",
  text: "Text: raise or engrave text on the picked face",
};

function rememberedFeature(): MenuTool {
  try {
    const saved = prefs.get(FEATURE_KEY);
    if (isFeatureTool(saved)) return saved;
  } catch {
    // A blocked store only means the last feature is not remembered.
  }
  return "pocket";
}

function rememberFeature(next: MenuTool) {
  try {
    prefs.set(FEATURE_KEY, next);
  } catch {
    // The button still shows it for this session.
  }
}

function showFeatureButton(next: MenuTool) {
  const button = document.querySelector<HTMLButtonElement>("#modelToolFeatures");
  if (!button) return;
  button.dataset.tool = next;
  labelWithIcon(button, FEATURE_ICONS[next], featureName(next));
  button.dataset.cap = featureName(next);
  button.dataset.tip = FEATURE_TIPS[next];
  button.dataset.tipIdle = FEATURE_TIPS[next];
}

function chooseFeature(next: MenuTool) {
  closeFeatureMenu();
  showFeatureButton(next);
  rememberFeature(next);
  if (tool === next) return;
  toggleTool(next);
}

/** A Features menu entry, including the ones that stay off the rail. Pocket stays on the Features button. */
export function openNamedModelTool(next: string): void {
  if (isFeatureTool(next)) {
    chooseFeature(next);
    return;
  }
  if (next === "patch" || next === "blend" || next === "sculpt") {
    closeFeatureMenu();
    toggleTool(next);
  }
}

function featureMenuOpen(): boolean {
  const menu = document.querySelector<HTMLElement>("#modelFeatureMenu");
  return !!menu && !menu.hidden;
}

function closeFeatureMenu() {
  const menu = document.querySelector<HTMLElement>("#modelFeatureMenu");
  const more = document.querySelector<HTMLButtonElement>("#modelFeatureMore");
  if (menu) menu.hidden = true;
  more?.setAttribute("aria-expanded", "false");
}

function toggleFeatureMenu() {
  if (featureMenuOpen()) {
    closeFeatureMenu();
    return;
  }
  const menu = document.querySelector<HTMLElement>("#modelFeatureMenu");
  const more = document.querySelector<HTMLButtonElement>("#modelFeatureMore");
  if (!menu || !more) return;
  const rect = more.getBoundingClientRect();
  menu.hidden = false;
  // E3. Beside the rail, level with the button and kept on screen; under the button on the phone's strip.
  const rail = more.closest("#toolRail")?.getBoundingClientRect();
  if (rail && rail.height > rail.width) {
    menu.style.left = `${rail.right + 6}px`;
    menu.style.top = `${Math.max(8, Math.min(rect.top - 4, window.innerHeight - menu.offsetHeight - 8))}px`;
  } else {
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  }
  more.setAttribute("aria-expanded", "true");
  // --- D33. The menu takes the keys a menu does: focus goes to its first item.
  menuItems()[0]?.focus();
}

function menuItems(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>("#modelFeatureMenu [role=menuitem]")].filter((item) => !item.disabled && !item.hidden);
}

/** --- D33. Up and Down move round the items, Home and End go to the ends, Escape and Tab close it. */
function onFeatureMenuKey(ev: KeyboardEvent) {
  const items = menuItems();
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const go = (index: number) => {
    ev.preventDefault();
    items[(index + items.length) % items.length]?.focus();
  };
  if (ev.key === "ArrowDown") go(at + 1);
  else if (ev.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
  else if (ev.key === "Home") go(0);
  else if (ev.key === "End") go(-1);
  else if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    closeFeatureMenu();
    document.querySelector<HTMLButtonElement>("#modelFeatureMore")?.focus();
  } else if (ev.key === "Tab") closeFeatureMenu();
}

function paintModeGroup(button: HTMLButtonElement) {
  // The font picker's buttons of the person's sit one level in, each with its remove button: the group is the picker.
  const group = button.closest<HTMLElement>("#modelTextFont") ?? button.parentElement;
  group?.querySelectorAll<HTMLButtonElement>("button:not(.font-remove)").forEach((item) => {
    const on = item === button;
    item.setAttribute("aria-pressed", on ? "true" : "false");
    item.classList.toggle("on", on);
  });
}

function paintNamed(id: string, attr: string, value: string) {
  document.querySelectorAll<HTMLButtonElement>(`#${id} [data-${attr}]`).forEach((button) => {
    const on = button.dataset[attr] === value;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.classList.toggle("on", on);
  });
}

function paintFeature(choices: FeatureChoices) {
  paintNamed("modelFeatShape", "shape", choices.shape);
  paintNamed("modelFeatFrom", "from", choices.from);
  paintNamed("modelTexPattern", "pattern", choices.pattern);
  paintNamed("modelArrCell", "cell", choices.cell);
  paintNamed("modelArrFit", "fit", choices.fit);
  paintNamed("modelRibAlong", "along", choices.along);
  paintNamed("modelFeatOp", "op", choices.op);
  paintNamed("modelTextAlign", "align", choices.align);
  paintNamed("modelTextOp", "op", choices.op);
  paintUserFonts(choices.font);
  paintNamed("modelTextFont", "font", choices.font);
  paintNamed("modelTextStyle", "style", choices.style);
  paintNamed("modelTextWay", "way", choices.way);
  paintNamed("modelTextDir", "dir", choices.dir ?? "u");
  paintNamed("modelTextWrap", "wrap", choices.project === true ? "project" : "wrap");
  const flip = document.querySelector<HTMLInputElement>("#modelTextFlip");
  if (flip) flip.checked = choices.flip;
  const stagger = document.querySelector<HTMLInputElement>("#modelArrStagger");
  if (stagger) stagger.checked = choices.stagger;
  const text = document.querySelector<HTMLInputElement | HTMLTextAreaElement>("#modelFeatText");
  if (text) text.value = choices.text;
  paintTextFont();
}

/**
 * --- Text with real fonts. What the font picked allows, and the sample line: a font with no bold greys Bold and Bold italic
 * (a style it would refuse), one with no italic of its own says its Italic is slanted, and the line under the list is the
 * person's own first line in the font, style and weight chosen. Hidden for the stroke font, which has one style.
 */
/** The nozzle the thin letters are judged against: the plate's machine, 0.4 mm without one. */
function nozzleMm(): number {
  const nozzle = state.profile?.nozzleDiameter;
  return typeof nozzle === "number" && nozzle > 0 ? nozzle : 0.4;
}

/** The sentence under Apply that names the letters too thin for the nozzle: "e, m and 2 are thinner than your 0.4 mm line." */
function paintTextThin(letters: LetteringOp | null, round: { key: string; node: number } | null = null) {
  const note = document.querySelector<HTMLElement>("#modelTextThin");
  if (!note) return;
  const said = letters ? (round ? curvedThinNoteOf(letters, round, nozzleMm(), refreshGhost) : thinNoteOf(letters, nozzleMm(), refreshGhost)) : null;
  note.textContent = said ?? "";
  note.hidden = !said;
}

function paintTextFont() {
  const choices = panelChoices("text");
  const font = fontById(choices.font);
  const user = userFontView(choices.font);
  document.querySelectorAll<HTMLButtonElement>("#modelTextStyle [data-style]").forEach((button) => {
    const style = styleOf(button.dataset.style);
    const bold = style === "bold" || style === "bold-italic";
    const italic = style === "italic" || style === "bold-italic";
    let refused = font ? styleRefusal(font, style) : null;
    let slanted = !!font && !refused && !styleHasFile(font, style);
    if (user) {
      // A font of the person's: its file decides. A variable font's bold is its Weight field.
      refused = user.weight && bold ? "A variable font takes its weight from the Weight field." : userStyleRefusal(user, style);
      slanted = !refused && italic && !user.italic;
    }
    if (refused) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
    const name = font?.name ?? user?.name ?? "";
    button.dataset.tip = refused ?? (slanted ? `${name} has no italic of its own: the letters are slanted 12°.` : "");
  });
  const sample = document.querySelector<HTMLElement>("#modelTextSample");
  if (sample && (font || user)) {
    const first = choices.text.split("\n").find((line) => line.trim()) ?? "Lime Slice 2026";
    sample.textContent = first;
    const weight = Number(document.querySelector<HTMLInputElement>("#modelTextWeight")?.value) || 400;
    sample.style.fontFamily = font ? `'${font.family}', sans-serif` : user?.cssFamily ? `'${user.cssFamily}', sans-serif` : "";
    sample.style.fontWeight = user?.weight ? String(weight) : choices.style === "bold" || choices.style === "bold-italic" ? "700" : "400";
    sample.style.fontStyle = choices.style === "italic" || choices.style === "bold-italic" ? "italic" : "normal";
  }
  // The weight slider's range is the font's own axis.
  const weightField = document.querySelector<HTMLInputElement>("#modelTextWeight");
  if (weightField && user?.weight) {
    weightField.min = String(user.weight.min);
    weightField.max = String(user.weight.max);
  }
  // --- D5: the one sentence about a font whose licence does not allow embedding it, or one saved as letters only.
  const licence = document.querySelector<HTMLElement>("#modelTextLicence");
  if (licence) {
    const said = !user ? null : user.pack ? `‘${user.name}’ is saved in this project with only the letters it was used for. Add the font file again to type others.` : restrictedNote(user);
    licence.textContent = said ?? "";
    licence.hidden = !said;
  }
}

/** Which kinds of field the Text card shows now: `stroke`, or `outline`, and `variable` too for a variable font. */
function fontKindsNow(): string[] {
  const font = panelChoices("text").font;
  if (!isOutlineFont(font)) return ["stroke", "lines"];
  return userFontView(font)?.weight ? ["outline", "lines", "variable"] : ["outline", "lines"];
}

/**
 * --- Text milestone 4. The person's own fonts under the bundled ones, each named in itself and with a way to take it out. A font
 * a saved step names that this computer lacks is a disabled entry that says so.
 */
function paintUserFonts(select?: string) {
  const host = document.querySelector<HTMLElement>("#modelTextUserFonts");
  if (!host) return;
  const pressed = select ?? document.querySelector<HTMLElement>("#modelTextFont [aria-pressed='true']")?.dataset.font;
  const listed = listedFonts();
  // The list is rebuilt only when it changed: this runs with every repaint of the card, and a button replaced under the pointer
  // would lose the click.
  const missing = isUserFont(pressed) && !listed.some((font) => font.id === pressed) ? pressed : "";
  const signature = `${listed.map((font) => `${font.id}|${font.cssFamily ?? ""}|${font.pack}|${font.restricted}|${font.name}`).join(";")}#${missing}`;
  if (host.dataset.signature === signature) {
    if (pressed) paintNamed("modelTextFont", "font", pressed);
    return;
  }
  host.dataset.signature = signature;
  host.replaceChildren();
  for (const font of listed) {
    const wrap = document.createElement("div");
    wrap.className = "font-user";
    const pick = document.createElement("button");
    pick.className = "btn mode font-pick";
    pick.type = "button";
    pick.dataset.font = font.id;
    pick.setAttribute("aria-pressed", "false");
    pick.textContent = font.name;
    if (font.cssFamily) pick.style.fontFamily = `'${font.cssFamily}', sans-serif`;
    pick.dataset.tip = font.pack ? `${font.name}: only the letters this project used.` : font.restricted ? (restrictedNote(font) ?? font.name) : font.name;
    const remove = document.createElement("button");
    remove.className = "font-remove";
    remove.type = "button";
    remove.dataset.removeFont = font.id;
    remove.setAttribute("aria-label", `Remove ${font.name} from your fonts`);
    remove.dataset.tip = `Remove ${font.name} from your fonts. A project that uses it keeps its copy.`;
    remove.textContent = "×";
    wrap.append(pick, remove);
    host.append(wrap);
  }
  if (isUserFont(pressed) && !listed.some((font) => font.id === pressed)) {
    const gone = document.createElement("button");
    gone.className = "btn mode font-pick";
    gone.type = "button";
    gone.dataset.font = pressed;
    gone.setAttribute("aria-pressed", "false");
    gone.setAttribute("aria-disabled", "true");
    gone.textContent = "Missing font";
    gone.dataset.tip = missingFontSentence(pressed);
    host.append(gone);
  }
  if (pressed) paintNamed("modelTextFont", "font", pressed);
}

async function removeAddedFont(id: string) {
  const wasChosen = panelChoices("text").font === id;
  await removeUserFont(id, hooks?.usedFontIds().has(id) ?? false);
  if (wasChosen && !listedFonts().some((font) => font.id === id)) paintNamed("modelTextFont", "font", FEATURE_CHOICE_DEFAULTS.font);
  paintUserFonts();
  syncFields();
  refreshGhost();
  hooks?.paramsChanged();
}

/** A file the person picked on Add font file…: read by the engine, kept, and chosen in the card. */
async function takeFontFile(file: File, face?: number) {
  const faces = document.querySelector<HTMLSelectElement>("#modelTextFace");
  const result = await addFontFile(file, face);
  if (!result.ok) {
    if ("collection" in result && faces) {
      // A collection: the person picks which font of it.
      faces.replaceChildren(...[{ index: -1, name: "Which font of this file?" }, ...result.collection].map((row) => {
        const option = document.createElement("option");
        option.value = String(row.index);
        option.textContent = row.name;
        return option;
      }));
      faces.hidden = false;
      pendingFontFile = file;
      return;
    }
    pushToast(result.reason, "error");
    return;
  }
  if (faces) faces.hidden = true;
  pendingFontFile = null;
  const user = userFontView(result.font.id);
  paintUserFonts(result.font.id);
  // A style the new font cannot make goes back to Regular.
  const style = panelChoices("text").style;
  if (user && (userStyleRefusal(user, style) || (user.weight && (style === "bold" || style === "bold-italic")))) paintNamed("modelTextStyle", "style", user.weight && style === "bold-italic" ? "italic" : "regular");
  if (user?.weight) {
    const field = document.querySelector<HTMLInputElement>("#modelTextWeight");
    if (field) field.value = String(user.weight.default);
  }
  syncFields();
  refreshGhost();
  hooks?.paramsChanged();
}

let pendingFontFile: File | null = null;

/** Wire the card's file input and the collection picker. */
function mountUserFontInputs() {
  document.querySelector<HTMLInputElement>("#modelTextFontFile")?.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void takeFontFile(file);
  });
  document.querySelector<HTMLSelectElement>("#modelTextFace")?.addEventListener("change", (ev) => {
    const index = Number((ev.target as HTMLSelectElement).value);
    if (pendingFontFile && index >= 0) void takeFontFile(pendingFontFile, index);
  });
  onUserFontsChange(() => {
    if (document.querySelector("#modelTextUserFonts")) {
      paintUserFonts();
      paintTextFont();
    }
  });
}

function featureDrag(current: FeatureTool): NonNullable<DragContext["feature"]> {
  const choices = panelChoices(current);
  const view = hooks?.featureView();
  return {
    shape: choices.shape,
    cell: choices.cell,
    along: choices.along,
    ...(view?.frame ? { frame: view.frame } : {}),
    ...(view?.outward ? { outward: view.outward } : {}),
    ...(view?.round ? { round: true } : {}),
  };
}

/** One ghost mesh per size. A move only changes where the view puts it. */
const featureMeshes = new Map<string, Float32Array>();

// --- A4 pattern and mirror ---
function paintRepeat(choices: RepeatChoices) {
  setRepeatDraft(choices);
  paintNamed("modelPatMode", "pat", choices.mode);
  paintNamed("modelPatAxis", "axis", choices.axis);
  paintNamed("modelMirPlane", "plane", choices.plane);
  const align = document.querySelector<HTMLInputElement>("#modelPatAlign");
  if (align) align.checked = choices.align;
  const combine = document.querySelector<HTMLInputElement>("#modelPatCombine");
  if (combine) combine.checked = choices.combine === true;
  paintPathList();
  paintRepeatSources(repeatSourceIds());
}

function paintPathList() {
  const note = document.querySelector("#modelPathList");
  if (!note) return;
  const points = panelRepeatChoices().points;
  note.textContent = points.length === 0 ? "No points yet. Click the solid, or type a point and add it." : points.map((point, index) => `${index + 1}. ${point.map((value) => value.toFixed(1)).join(", ")}`).join(" · ");
}

/** The centre a polar pattern turns about, written when the tool opens or a round face is picked. */
export function setPatternCentre(point: Vec3) {
  writeFields(["modelPatCx", "modelPatCy", "modelPatCz"], point);
}

/** The mirror plane's point, written when a flat face is picked. */
export function setMirrorOrigin(point: Vec3) {
  writeFields(["modelMirX", "modelMirY", "modelMirZ"], point);
}

/** A click on the solid appends this path point and shows it in the fields. */
export function showPathPoint(point: Vec3) {
  writeFields(["modelPatPx", "modelPatPy", "modelPatPz"], point);
  paintPathList();
}
// --- end A4 ---

function featureMesh(spec: PrimitiveSpec): Float32Array {
  const key = JSON.stringify({ ...spec, origin: null, turn: null });
  const held = featureMeshes.get(key);
  if (held) return held;
  if (featureMeshes.size > 48) {
    const oldest = featureMeshes.keys().next().value;
    if (oldest !== undefined) featureMeshes.delete(oldest);
  }
  const mesh = primitiveMesh(spec);
  featureMeshes.set(key, mesh);
  return mesh;
}
// --- end A3 ---
