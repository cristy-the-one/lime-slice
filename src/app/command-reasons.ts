/**
 * Why a palette command cannot run. The row stays listed, with this sentence in its tip (R5).
 * Null when it can run, and null for a command this module does not know.
 */
import { orientReasonFor } from "../orient-reason.ts";
import { nothingPrints, NOTHING_PRINTS } from "../plate.ts";
import { state } from "./state.ts";

export interface AnimationFacts {
  /** An animation plugin is in this project or the library. */
  plugins: boolean;
  /** An assembly is selected and an animation is chosen. */
  assembly: boolean;
  /** A frame animation is on screen, so Stop, Keep, Save and Keep in library can run. */
  ready: boolean;
  /** Those are build steps: they move no joint, so no frame is a pose to keep. */
  steps: boolean;
  preparing: boolean;
  /** The playing animation's file is already in the plugin library. */
  inLibrary: boolean;
}

const EMPTY_ANIMATION: AnimationFacts = {
  plugins: false,
  assembly: false,
  ready: false,
  steps: false,
  preparing: false,
  inLibrary: false,
};

let animationFacts: AnimationFacts = { ...EMPTY_ANIMATION };

/** Why Close loop cannot run, published by the Joint tool. `jointTool` is false until that tool is open. */
export interface LoopFacts {
  jointTool: boolean;
  reason: string | null;
}

const EMPTY_LOOP: LoopFacts = { jointTool: false, reason: null };
let loopFacts: LoopFacts = { ...EMPTY_LOOP };

/** Pose publishes this whenever the Joint tool's panel is rebuilt. */
export function setLoopFacts(next: LoopFacts): void {
  loopFacts = next;
}

/** Why Move edge cannot run on what is picked. Model hands this over once it is loaded. */
let moveEdgeWhy: () => string | null = () => "Pick an edge to move.";

export function setMoveEdgeReason(why: () => string | null): void {
  moveEdgeWhy = why;
}

/** Why Delete face cannot run on what is picked. Model hands this over once it is loaded. */
let deleteFaceWhy: () => string | null = () => "Pick a face to delete.";

export function setDeleteFaceReason(why: () => string | null): void {
  deleteFaceWhy = why;
}

/** Why no pair can be marked as meant to be tight. Pose hands this over once it is loaded. */
let fitWhy: () => string | null = () => "Check the collisions first: a pair is picked from their list.";

export function setFitReason(why: () => string | null): void {
  fitWhy = why;
}

/** Why Turn cannot run on the selected part, published by Pose. */
export interface TurnFacts {
  reason: string | null;
}

const EMPTY_TURN: TurnFacts = { reason: "Select a part." };
let turnFacts: TurnFacts = { ...EMPTY_TURN };

/** Pose publishes this whenever its panel is rebuilt. */
export function setTurnFacts(next: TurnFacts): void {
  turnFacts = next;
}

/** Why Seat spring cannot run, published by Pose. */
export interface SpringSeatFacts {
  reason: string | null;
}

const EMPTY_SPRING_SEAT: SpringSeatFacts = { reason: "Select a spring part." };
let springSeatFacts: SpringSeatFacts = { ...EMPTY_SPRING_SEAT };

/** Pose publishes this whenever selection or assemblies change in Pose. */
export function setSpringSeatFacts(next: SpringSeatFacts): void {
  springSeatFacts = next;
}

/** Why Seat bearing cannot run (docs/plan-bearings.md §6 Q4). Null when it can. */
export interface BearingSeatFacts {
  reason: string | null;
}

const EMPTY_BEARING_SEAT: BearingSeatFacts = { reason: "Select a bearing part." };
let bearingSeatFacts: BearingSeatFacts = { ...EMPTY_BEARING_SEAT };

/** Pose publishes this whenever selection or assemblies change in Pose. */
export function setBearingSeatFacts(next: BearingSeatFacts): void {
  bearingSeatFacts = next;
}

/** Why Spin cannot run (docs/plan-bearings.md §6 Q4). Null when it can. */
export interface SpinFacts {
  reason: string | null;
}

const EMPTY_SPIN: SpinFacts = { reason: "Spin turns a hinge: select a hinged part." };
let spinFacts: SpinFacts = { ...EMPTY_SPIN };

/** Pose publishes this whenever selection or assemblies change in Pose. */
export function setSpinFacts(next: SpinFacts): void {
  spinFacts = next;
}

/** Why Plant cannot run while Reach is the tool. Choosing the command while Reach is not the tool opens Reach. */
export interface PlantFacts {
  reachTool: boolean;
  reason: string | null;
}

const EMPTY_PLANT: PlantFacts = { reachTool: false, reason: null };
let plantFacts: PlantFacts = { ...EMPTY_PLANT };

/** Pose publishes this whenever the Reach panel is rebuilt. */
export function setPlantFacts(next: PlantFacts): void {
  plantFacts = next;
}

/** Why From contact cannot run. Null when a hinge or a slide can search at least one way. */
export interface FromContactFacts {
  reason: string | null;
}

const EMPTY_FROM_CONTACT: FromContactFacts = { reason: "From contact is a hinge or a slide." };
let fromContactFacts: FromContactFacts = { ...EMPTY_FROM_CONTACT };

/** Pose publishes this whenever the Joint panel is rebuilt. */
export function setFromContactFacts(next: FromContactFacts): void {
  fromContactFacts = next;
}

/** Pose publishes this whenever the animation panel is rebuilt, including before that panel is on screen. */
export function setAnimationFacts(next: AnimationFacts): void {
  animationFacts = next;
}

/** Model binds the same "a solid is open" read the Print transition card uses. Until then, none is. */
let printTransitionSolid = (): boolean => false;

export function bindPrintTransitionSolid(read: () => boolean): void {
  printTransitionSolid = read;
}

function settingsLevel(): "simple" | "advanced" | "expert" {
  if (typeof document === "undefined") return "simple";
  const level = document.documentElement.dataset.settingsLevel;
  if (level === "advanced" || level === "expert") return level;
  return "simple";
}

/** The settings dock, where height ranges, modifiers and object settings are drawn. */
function settingsOnScreen(): boolean {
  return state.stage === "prepare" || state.stage === "preview" || state.stage === "gcode";
}

function hasPart(): boolean {
  return state.plate.objects.length > 0 || state.placed !== null;
}

/** Feature-menu tools. The label is the sentence's subject. */
const MODEL_TOOLS: Record<string, string> = {
  "model-boss": "Boss",
  "model-texture": "Texture",
  "model-array": "Array",
  "model-ribs": "Ribs",
  "model-text": "Text",
  "model-patch": "Patch",
  "model-blend": "Blend",
  "model-nurbs": "NURBS",
};

function plateModifierReason(offStage: string, simple: string): string | null {
  if (!settingsOnScreen()) return offStage;
  if (settingsLevel() === "simple") return simple;
  if (!hasPart()) return "Add a part to the plate first.";
  return null;
}

/**
 * Why Open in Model cannot run on the selected part. Model registers the whole rule (`src/app/model/open-mesh.ts`); until
 * it loads, only an empty selection is a reason, and the command loads Model and asks again.
 */
let openMeshReason = (): string | null => (state.plate.selectedId ? null : "Select a mesh part to open in Model.");

export function bindOpenMeshReason(read: () => string | null): void {
  openMeshReason = read;
}

/** Model registers this. Until then a build is not a reason, and the modeler stays out of the first chunk. */
let modelBuildingReason: (id: string) => string | null = () => null;

export function bindModelActionReason(read: (id: string) => string | null): void {
  modelBuildingReason = read;
}

/** Why Prepare's Turn cannot run: it turns the selected part. */
export function prepareTurnReason(): string | null {
  return state.plate.selectedId && state.plate.objects.length ? null : "Select a part.";
}

/**
 * Prepare's Turn on the rail, disabled with its reason in the tip while there is no part to turn (R5). Run by each plate
 * draw and by `renderChrome`, which New project and a file that did not open run without one.
 */
export function paintPrepareTurn(): void {
  const button = typeof document === "undefined" ? null : document.querySelector<HTMLButtonElement>('#toolRail [data-tool="rotate"]');
  if (!button) return;
  const reason = prepareTurnReason();
  button.classList.toggle("is-disabled", !!reason);
  button.setAttribute("aria-disabled", reason ? "true" : "false");
  button.dataset.tip = reason ? `Turn.\n${reason}` : "Turn (R)";
}

/** The sentence for `id`, or null when this command can run (or is not one of these). */
export function actionReason(id: string): string | null {
  const building = modelBuildingReason(id);
  if (building) return building;
  const modelTool = MODEL_TOOLS[id];
  if (modelTool) return state.stage === "model" ? null : `${modelTool} is in Model.`;
  switch (id) {
    case "issues":
      return document.querySelector<HTMLElement>("#issues")?.hidden === false ? null : "Nothing needs a look.";
    case "pose-move":
    case "pose-move-push":
    case "pose-move-place":
      return state.stage === "pose" ? null : "Move is in Pose.";
    case "pose-turn":
      if (state.stage !== "pose") return "Turn joint is in Pose.";
      return turnFacts.reason;
    case "tool-rotate":
      if (state.stage !== "prepare") return "Turn is in Prepare.";
      return prepareTurnReason();
    case "model-transition":
      if (state.stage !== "model") return "Print transition is in Model.";
      if (!printTransitionSolid()) return "Open a solid to add a print transition.";
      return null;
    case "model-move-edge":
      return state.stage === "model" ? moveEdgeWhy() : "Move edge is in Model.";
    case "model-delete-face":
      return state.stage === "model" ? deleteFaceWhy() : "Delete face is in Model.";
    case "model-view":
      return state.stage === "model" ? null : "View is in Model.";
    case "model-open-mesh":
      return openMeshReason();
    case "calibrate":
      return state.stage === "prepare" ? null : "Calibrate is in Prepare.";
    case "model-check": {
      if (state.stage !== "model" && state.stage !== "prepare") return "Check is in Prepare.";
      const part = state.plate.objects.find((obj) => obj.id === state.plate.selectedId);
      if (!part) return "Select a part to check.";
      if (part.sourcePos.length < 9) return "Nothing to check.";
      return null;
    }
    case "model-measure":
      return state.stage === "model" ? null : "Measure is in Model.";
    case "measure-points":
      return state.stage === "prepare" ? null : "Measure between points is in Prepare.";
    case "plate-rename":
      if (state.stage !== "prepare" && state.stage !== "pose") return "Rename object is in Prepare and Pose.";
      return state.plate.selectedId ? null : "Select a part first.";
    case "plate-dont-print":
      if (state.stage !== "prepare") return "Don't print is in Prepare.";
      return state.plate.selectedId ? null : "Select a part first.";
    case "part-material":
      if (state.stage !== "prepare") return "Material is in Prepare.";
      return state.plate.selectedId ? null : "Select a part first.";
    case "slice":
    case "force-slice":
    case "export":
      return nothingPrints(state.plate.objects) ? NOTHING_PRINTS : null;
    case "pose-glass":
      if (state.stage !== "pose") return "Glass is in Pose.";
      if (!state.plate.selectedId) return "Select a part.";
      return null;
    case "pose-glow":
      if (state.stage !== "pose") return "Glow is in Pose.";
      if (!state.plate.selectedId) return "Select a part.";
      return null;
    case "pose-colour":
      if (state.stage !== "pose") return "Colour is in Pose.";
      if (!state.plate.selectedId) return "Select a part.";
      return null;
    case "pose-fit":
      return state.stage === "pose" ? fitWhy() : "Pairs that are meant to be tight are marked in Pose.";
    case "pose-plant":
      if (state.stage !== "pose") return "Plant is in Pose.";
      if (!plantFacts.reachTool) return null;
      return plantFacts.reason;
    case "pose-from-contact":
      if (state.stage !== "pose") return "From contact is in Pose.";
      return fromContactFacts.reason;
    case "pose-close-loop":
      if (state.stage !== "pose") return "Close loop is in Pose.";
      if (!loopFacts.jointTool) return "Close loop is in the Joint tool.";
      return loopFacts.reason;
    case "pose-seat-spring":
      if (state.stage !== "pose") return "Seat spring is in Pose.";
      return springSeatFacts.reason;
    case "pose-seat-bearing":
      if (state.stage !== "pose") return "Seat bearing is in Pose.";
      return bearingSeatFacts.reason;
    case "pose-spin":
      if (state.stage !== "pose") return "Spin is in Pose.";
      return spinFacts.reason;
    case "pose-animation-play":
      if (state.stage !== "pose") return "Play is in Pose.";
      if (animationFacts.preparing) return "An animation is already being prepared.";
      if (!animationFacts.plugins) return "No animation plugins in this project or library.";
      if (!animationFacts.assembly) return "Select an assembly and an animation.";
      return null;
    case "pose-animation-stop":
      if (state.stage !== "pose") return "Stop is in Pose.";
      if (!animationFacts.ready) return "Play an animation first.";
      return null;
    case "pose-animation-keep":
      if (state.stage !== "pose") return "Keep this frame is in Pose.";
      if (!animationFacts.ready) return "Play an animation first.";
      if (animationFacts.steps) return "Build steps move no joint, so there is no pose to keep.";
      return null;
    case "pose-animation-save":
      if (state.stage !== "pose") return "Save animation is in Pose.";
      if (!animationFacts.ready) return "Play an animation first.";
      return null;
    case "pose-animation-library":
      if (state.stage !== "pose") return "Keep in library is in Pose.";
      if (!animationFacts.ready) return "Play an animation first.";
      if (animationFacts.inLibrary) return "This animation is already in your plugin library.";
      return null;
    case "add-height-range":
      return plateModifierReason("Height ranges are in Prepare, Preview and G-code.", "Height ranges show at Advanced.");
    case "add-modifier-box":
    case "add-modifier-cylinder":
    case "add-modifier-sphere":
      return plateModifierReason("Modifiers are in Prepare, Preview and G-code.", "Modifiers show at Advanced.");
    case "object-settings":
      if (!settingsOnScreen()) return "Object settings are in Prepare, Preview and G-code.";
      if (settingsLevel() === "simple") return "Object settings show at Advanced.";
      if (!state.plate.selectedId) return "Select a part.";
      return null;
    case "preview-color-by":
      return state.stage === "preview" ? null : "Color by is in Preview.";
    case "preview-features":
      if (state.stage !== "preview") return "Features shown are in Preview.";
      if (!state.result) return "Slice to choose the features shown.";
      return null;
    case "preview-as-printed":
      return state.stage === "preview" ? null : "As printed is in Preview.";
    case "preview-bed":
      return state.stage === "prepare" || state.stage === "preview" ? null : "Bed opacity is in Prepare and Preview.";
    case "orient":
      return orientReasonFor({ stage: state.stage, selected: !!state.plate.selectedId && !!state.sourcePos });
    default:
      return null;
  }
}
