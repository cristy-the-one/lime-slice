/**
 * One stdio connection is one plate. The engine is behind `Engine`.
 * Feasibility refusals are `{ok:false, reason}` and are decided before apply.
 */
import { materialWord } from "../src/looks.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { bytesToBase64 } from "../src/base64.ts";
import { BRIDGE_LIVE_FEATURE, BRIDGE_TOOLS_FEATURE, bridgeHasPlateUpdate, bridgePlateKey, joinedHistories, LIVE_PLATE_TOOLS, namesPieces, type BridgeLeftOut, type BridgeMessage, type BridgePlateRow, type BridgeTool } from "../src/bridge.ts";
import { readAssemblies } from "../src/assembly.ts";
import { closeCracks } from "../src/mesh-check.ts";
import type { ModelTree } from "../src/model-tree.ts";
import { placedMeshHash, settleBy } from "../src/mesh-place.ts";
import { fnv1aHex, meshKeyHex } from "../src/slice-action.ts";
import type { Mat3 } from "../src/mesh-place.ts";
import type { SolidView } from "../src/modeling/model-calls.ts";
import { expandOpsWithTexts, type PartDef } from "../src/modeling/macro.ts";
import { DEFAULT_PRESET, presetKeys, type PresetSettings } from "../src/presets.ts";
import type { LimeProject } from "../src/project.ts";
import { finishProject, prepareProject } from "../src/project-codec.ts";
import { emptyOverrides, type OverrideDocument } from "../src/overrides.ts";
import type { StressCells } from "../src/sim/stress-cells.ts";
import type { PrintOrder } from "../src/settings-rules.ts";
import type { LayerAction } from "../src/layer-actions.ts";
import { builtinLibrary, type MachineLibrary } from "../src/ui/machine-library.ts";
import { systemOpener, type AppOpener } from "./app-open.ts";
import { BridgePace } from "./bridge-pace.ts";
import { PlateKeep } from "./plate-keep.ts";
import { bridgeFeatures, bridgeTarget, learnBridgeFeatures, mirror, warmBridgeIdentity, type BridgeLink } from "./bridge-client.ts";
import { RECEIPT_WAIT_MS, tandemEarlier, tandemOutcome, type TandemParked } from "./tandem-receipts.ts";
import { ProtocolError, type Engine } from "./engine.ts";
import { imagesOf, withImages } from "./inline.ts";
import { leanReply } from "./lean.ts";
import { RecipeHost } from "./recipe.ts";
import { blendOf, stlBytes } from "./request.ts";
import { guideByUri } from "./guides.ts";
import { GROUP_NAMES, groupOf, SCHEMAS_REPLY_CAP, startingGroups } from "./groups.ts";
import { groupTools, nearestTools } from "./catalog.ts";
import { rewritePartRefs } from "./part-ref.ts";
import { annotationsFor, EXPRESSION_TOOLS, OP_WORDS, toolByName, validateTool } from "./schema.ts";
import { autosavePath, readIdentity, sameProject, shelveAutosave, takePreviousAutosave, writeAutosave, type AutosaveIdentity, type PlanRecovery, type PreviousAutosave } from "./autosave.ts";
import { withBoxAnchor, isComposite } from "../src/modeling/compose.ts";
import { newOriginRefusal } from "../src/modeling/placement.ts";
import { roundedCornersAsLoops } from "../src/modeling/profile-corners.ts";
import type { Provenance } from "../src/recipe/provenance.ts";
import { exportRequest } from "../src/model-request.ts";
import { type Solid, solidOf } from "../src/plate.ts";
import { workplaneThroughOrigin } from "../src/model-set-origin.ts";
import { expressionMentions, isPlainNumber } from "../src/modeling/params.ts";
import type { Assembly } from "../src/assembly.ts";
import type { BearingUnwrapState } from "../src/pose-bearings.ts";
import { ExprError, resolveNumbers, resolveTexts, substituteNames } from "../src/modeling/expr.ts";
import { textsNeedingFonts, UserFontShelf } from "../src/modeling/user-fonts.ts";
import { type CallMeta, DETACHABLE, type Job, LONG_CALLS, type PickRow, type PlateObject, type PlateSnap, type Recipe, type RustRecipe, type ToolHandler, UNKNOWN_OBJECT, WHILE_BUSY, type WorkJob, changedValues, changesPlate, domainRefusal, edgePicksAsTyped, shownName, startsAsJob, stlFileName, withPicks } from "./session/shared.ts";
import { workMethods } from "./session/work.ts";
import { recipeMethods, recipeHandlers } from "./session/recipe.ts";
import { pluginMethods, pluginHandlers } from "./session/plugin.ts";
import { nuggetMethods, nuggetHandlers } from "./session/nugget.ts";
import { fontsMethods } from "./session/fonts.ts";
import { infoMethods, infoHandlers } from "./session/info.ts";
import { plateMethods, plateHandlers } from "./session/plate.ts";
import { projectMethods, projectHandlers } from "./session/project.ts";
import { machineMethods, machineHandlers } from "./session/machine.ts";
import { settingsMethods, settingsHandlers } from "./session/settings.ts";
import { sliceMethods, sliceHandlers } from "./session/slice.ts";
import { layersMethods, layersHandlers } from "./session/layers.ts";
import { animationMethods, animationHandlers } from "./session/animation.ts";
import { poseExportMethods, poseExportHandlers } from "./session/pose-export.ts";
import { exportModelMethods, exportModelHandlers } from "./session/export-model.ts";
import { inspectMethods, inspectHandlers } from "./session/inspect.ts";
import { kicadMethods } from "./session/kicad.ts";
import { motionMethods, motionHandlers } from "./session/motion.ts";
import { modelMethods, modelHandlers } from "./session/model.ts";
import { placeMethods } from "./session/place.ts";
import { probeMethods } from "./session/probe.ts";
import { applyMethods } from "./session/apply.ts";
import { paramsMethods } from "./session/params.ts";
import { historyMethods } from "./session/history.ts";
import { splitMethods } from "./session/split.ts";
import { paintMethods, paintHandlers } from "./session/paint.ts";
import { calibrationMethods, calibrationHandlers } from "./session/calibration.ts";
import { stressMethods, stressHandlers } from "./session/stress.ts";
import { ribsMethods, ribsHandlers } from "./session/ribs.ts";
import { callersReason, NEXT, refuse, withCode } from "./refusals.ts";
import { patchStep, patchSteps } from "./edit-patch.ts";
import type { RecipeCheckpoint } from "./recipe-checkpoint.ts";
import { copyPose } from "../src/model-space.ts";

export { typedExprs, STALE_FACES, meshHash } from "./session/shared.ts";
export type { CallMeta, PlateObject, RustRecipe, Recipe } from "./session/shared.ts";

/** The tools whose `commit: true` runs model_commit after them, in the same call. model_build commits by default. */
const COMMIT_AFTER = new Set(["model_apply", "model_apply_batch"]);

/** A plan or script owns the plate until it answers or becomes a job. Includes checks on save and animated exports. */
function runsScript(tool: string, args: unknown): boolean {
  const fields = args as Record<string, unknown> | null;
  if (tool === "plugin" || tool === "nugget") return fields?.action === "save";
  if (tool === "pose_export" || tool === "export") return fields?.animation !== undefined || fields?.frame !== undefined;
  return tool === "plan_run" || tool === "recipe_run" || tool === "pose_animate";
}

const HANDLERS: Record<string, ToolHandler> = {
  ...recipeHandlers,
  ...pluginHandlers,
  ...nuggetHandlers,
  ...infoHandlers,
  ...plateHandlers,
  ...projectHandlers,
  ...machineHandlers,
  ...settingsHandlers,
  ...sliceHandlers,
  ...layersHandlers,
  ...animationHandlers,
  ...poseExportHandlers,
  ...exportModelHandlers,
  ...inspectHandlers,
  ...motionHandlers,
  ...modelHandlers,
  ...paintHandlers,
  ...calibrationHandlers,
  ...stressHandlers,
  ...ribsHandlers,
  tools_enable: (s, input) => s.toolsEnable(input),
};

/** Tools that put a new part on MCP's default spot when no place is given: its row says so (`placedByDefault`). */
const DEFAULT_PLACE_TOOLS: ReadonlySet<string> = new Set(["solid_new", "mesh_import", "model_build"]);

export class Session {
  readonly objects: PlateObject[] = [];
  selected = "";
  settings: PresetSettings = { ...DEFAULT_PRESET };
  actions: LayerAction[] = [];
  library: MachineLibrary = builtinLibrary();
  jobs: Job[] = [];
  running: Job | null = null;
  private sliceActivity?: string;
  latest: Job | null = null;
  /** Long calls that went on in the background, newest last; a few finished ones are kept for their wait. */
  workJobs: WorkJob[] = [];
  seq = 0;
  jobSeq = 0;
  readonly engine: Engine;
  /** Scratch checks share the engine but never mirror or autosave their temporary plate. */
  readonly isolated: boolean;
  sourceProject: LimeProject | null = null;
  sourceHash = "";
  sourcePath = "";
  profileTouched = false;
  private _lastBridge: Record<string, unknown> | null = null;
  private _pendingBridge: (() => Record<string, unknown>) | null = null;
  get lastBridge(): Record<string, unknown> | null {
    if (this._pendingBridge) {
      this._lastBridge = this._pendingBridge();
      this._pendingBridge = null;
    }
    return this._lastBridge;
  }
  set lastBridge(value: Record<string, unknown> | null) {
    this._pendingBridge = null;
    this._lastBridge = value;
  }
  /** The last sliced study's cells, for `layer_image`'s stress and safety colours. */
  stressCells: StressCells | null = null;
  /** The part sim_setup set up last, and what was selected then: the study sim_run without an object runs. */
  studied: { object: string; selected: string | null } | null = null;
  lastPreview: SolidView | null = null;
  /** The last kernel fuse's plain and retried volumes. Tests read it. It is not a tool reply. */
  lastFuseTrace: Record<string, unknown> | null = null;
  undoStack: PlateSnap[] = [];
  redoStack: PlateSnap[] = [];
  /** Keeps equal shapes of the steps once and packs the old ones (mcp/plate-keep.ts). */
  readonly plateKeep = new PlateKeep(() => this.objects, () => [...this.undoStack, ...this.redoStack]);
  bridgeSeq = 0;
  /** Latest plate snapshot generated for the desktop; a pull must not race its delivery. */
  bridgePlateSeq = 0;
  /** This process on the bridge. The desktop starts its sequence again when it changes. */
  readonly bridgeSession = randomUUID();
  readonly bridgeLink: BridgeLink = { known: new Set(), resync: () => this.resyncBridge() };
  /** The recipe run going on, as its snapshots name it to the window; null outside one. */
  bridgeRun: string | null = null;
  /** When a step of a run is shown in the window, and what the ones not shown left to say. */
  readonly bridgePace = new BridgePace(this.bridgeSession);
  /** Object ids included in a plate snapshot, independently of shared mesh hashes. */
  readonly bridgeObjectIds = new Set<string>();
  /** What the last model_commit put on the plate, for the desktop's undo step. */
  commitChange: { object: string; change: string | undefined } | null = null;
  /** Snapshots whose desktop outcome a reply could not give yet; the next call's reply gives it. Oldest first. */
  readonly tandemPending: { seq: number; at: number }[] = [];
  /** Parts a snapshot could not carry, by its sequence number (the last 32): its receipt then says `partial`. */
  readonly tandemLeftOut = new Map<number, BridgeLeftOut[]>();
  /** The plate place each part was sent with, by snapshot (the last 32, `bridgePlateKey`): a place the window parked a
   * new part at is taken only while the part still stands where that snapshot had it. */
  readonly tandemSentPlaces = new Map<number, Map<string, string>>();
  /** The mesh each part was last sent to the window with, so a part left out keeps the version the window has. */
  readonly bridgeRowHash = new Map<string, string>();
  /** Parts left out of the window, by the version of each that was named there once (`buildBridge`). */
  readonly bridgeLeft = new Map<string, string>();
  /** Every part the last plate snapshot left out, said or not: `session_info.tandem.notMirrored`. */
  tandemStanding: BridgeLeftOut[] = [];
  /** Parts left out by the steps of a recipe run, whose receipts no reply gives: the next receipt names them. */
  tandemUntold: BridgeLeftOut[] = [];
  /** The assemblies the window was last sent, as JSON: they ride again only when they change. */
  bridgeAssembliesSent: string | null = null;
  /** The project's animations the same way. */
  bridgeAnimationsSent: string | null = null;
  /** The mesh data one snapshot may carry (`BRIDGE_MESH_BUDGET`); a test lowers it to leave a part out. */
  bridgeMeshBudget = BRIDGE_MESH_BUDGET;
  /** The mesh a part with uncommitted edits shows in the window, by the kernel solid it is made from. */
  readonly liveMeshes = new WeakMap<object, ShownMesh>();
  /** The saved form of such a solid, null where the kernel has none. */
  readonly liveSolids = new WeakMap<object, Uint8Array | null>();
  readonly meshHashes = new WeakMap<Uint8Array, string>();
  readonly meshKeys = new WeakMap<ArrayBufferView, string>();
  readonly stlCache = new WeakMap<Float32Array, Map<string, Uint8Array>>();
  /** STEP solids from projects saved before version 3 that a commit already tried to write again in the binary format. */
  readonly legacySolids = new WeakSet<Uint8Array>();
  /** STEP roots a commit already tried to write as the engine's binary solid, so an engine that cannot is asked once. */
  readonly triedRoots = new WeakSet<ArrayBuffer>();
  generation = 0;
  lastProgressAt = 0;
  overrides: OverrideDocument = emptyOverrides();
  pareto: { label: string; toughness: number; seconds: number; grams: number; score: number }[] = [];
  printOrder: PrintOrder["printOrder"] = "all-at-once";
  clearanceMm = 0;
  gantryMm = 0;
  onProgress: ((job: string, fraction: number, stage: string, token?: string | number) => void) | null = null;
  /** The tool groups enabled, when the server lists groups (the default; LIME_MCP_TOOL_GROUPS=0 lists every tool). */
  toolGroups: Set<string> | null = startingGroups();
  /** Called when tools_enable changes the tool list, so the client is told. */
  onToolsChanged: (() => void) | null = null;
  /** Names model ops may use in place of numbers. Set with model_params; the evaluated values. */
  params: Record<string, number> = {};
  /**
   * --- A6. The same table as typed: a number, or an expression. Saved as the project's `parameters`.
   * `params` is this table evaluated, which is what ops and `model_params` return.
   */
  paramText: Record<string, string | number> = {};
  /** docs/plan-kicad-parts.md D12. Where each parameter's value came from, its tolerance, or that it was guessed. */
  paramAbout: Record<string, Provenance> = {};
  /** Plate objects held at poses relative to each other, as the project file keeps them (`src/assembly.ts`). */
  assemblies: Assembly[] = [];
  /** Session-local unwrap angles for seated bearings (seat id -> last inner angle deg). Never saved to file. */
  readonly bearingUnwrap: BearingUnwrapState = new Map();
  /** Active session-local Spin state (`pose_spin`), never saved to file. */
  activeSpin: { assembly: string; member: string; rpm: number; turnsWith: string[] } | null = null;
  /** Parts model_define stored, which an op list places with {kind: "use"}. */
  parts = new Map<string, PartDef>();
  /**
   * Tools a join took off the plate, as the desktop does: not printed, not listed, but their trees stay open, since
   * an edit that replays the join builds the tool again, and a save keeps them as the project's modelTools.
   */
  toolsOffPlate: PlateObject[] = [];
  /**
   * --- Split to print. Pieces of a split to print that is not on the way to its part's current step: model_undo above
   * it takes them off the plate, and a redo brings them back (D9). Not saved.
   */
  piecesOffPlate: PlateObject[] = [];
  /** recipe_run's builder and runner, made on its first call. */
  recipeHost: RecipeHost | null = null;
  /** recipe_run sources by name, with the parameters and objects of their last apply. Saved with the project. */
  rustRecipes = new Map<string, RustRecipe>();
  /** Animation source and parameters kept with the assembly: of a run that was given a name or wrote a file. */
  animations = new Map<string, { source: string; title?: string; plugin?: string; api?: string; params: Record<string, unknown>; assembly: string }>();
  /** Every pose_animate run of this session by its name, those that got none and wrote no file too: not saved. */
  animationRuns: Session["animations"] = new Map();
  /**
   * --- Plugin steps (D7). The project's own copy of each plugin its stamped steps name, by the body's SHA-256: the
   * whole file as the project carried it. Read on open, written on save with the copies the library still has.
   */
  projectPlugins = new Map<string, string>();
  /**
   * --- Text milestone 4. The fonts of the person's this project's texts use: added by a text's `fontFile`, or carried by the
   * project that was opened (`projectFonts`, as its file held them). A text names one by id, or by its name.
   */
  readonly fonts = new UserFontShelf(async (request) => JSON.parse(await this.ask(this.engine.modelTree(JSON.stringify(request)))) as Record<string, unknown>);
  projectFonts: LimeProject["fonts"];
  /** Recipes running now: their calls are recipe_run's, so the tool groups do not gate them. */
  recipeDepth = 0;
  /** The steps the last recipe asked the modeler for, new solids too, and those handed back as built before (`treeCall`). */
  recipeSteps = { asked: 0, reused: 0, run: 0 };
  /**
   * --- API 1.16. A plate step (a place, a joint, Couple gears) a recipe made while it ran: not a step of its own, since
   * the whole run is one (`recipeRun` keeps the plate as it stood before the run as that one step).
   */
  recipeRemembered = false;
  /** The model_build about to run stands for a model_edit {patch | patches}: its reply does not teach the patch form. */
  patchedBuild = false;
  /** session_info has said its fixed parts in this session, and the bridge state its Tandem sentences were said for. */
  infoSaid = false;
  infoBridgeSaid = "";
  /** recipe_run {profile}: each tree call of the run asks the kernel for its timing and adds it here (mcp/session/mesh-end.ts). */
  kernelTap: import("./session/mesh-end.ts").KernelTap | null = null;
  /** recipe_run {meshAtEnd}: parts whose newest step has no mesh yet, by object id, and the step. */
  readonly meshPending = new Map<string, number>();
  /** True while a recipe's plain model_apply may skip the mesh (the run asked for meshAtEnd and the op reads no faces). */
  meshDeferNow = false;
  /** The MCP client's name from initialize: a kept plugin's made-by. */
  clientName: string | undefined;
  /** Applies of recipe_run in this session, counted: a draft's `at`. */
  recipeSeq = 0;
  lustId: string | undefined;
  /** I21: each recipe name's call count on its last run, for "call N of about M". */
  readonly recipeCallCounts = new Map<string, number>();
  /** Last successful dry run's source hash, and the source itself, so a save keeps that run's code. */
  readonly recipePreviewHashes = new Map<string, string>();
  readonly recipePreviewSources = new Map<string, string>();
  /** Resumable runs belong to this session's autosave, never to an imported project. */
  readonly recipeCheckpoints = new Map<string, RecipeCheckpoint>();
  /** The recipe of the model_build being called, kept from before its ops were expanded. */
  pendingRecipe: Recipe | null = null;
  /**
   * --- D25, gaps A1–A3. The call's ops as typed, each a twin of its resolved op with every expression kept as text in
   * the project's names (`resolveTexts`), by op index after each and use expand; the base's for model_build. Set before
   * the numbers resolve, read by whatever applies the ops, so each stored step links to what it was typed with.
   */
  pendingTexts: unknown[] = [];
  pendingBaseText: unknown = undefined;
  /** Expressions of the call being run that no stored number could follow, and the op being linked. */
  notLinked: { op?: number; field: string; text: string }[] = [];
  linkingOp: number | undefined = undefined;
  /** --- Gaps A4. Call-level params a model_build gave for names the project already has: this call only. */
  pendingOneOff: string[] = [];

  /** How app_open reaches the desktop app. Tests replace it. */
  appOpener: AppOpener = systemOpener;

  /** The autosave a previous server left in the workspace, offered until this session has a plate of its own. */
  previousAutosave: PreviousAutosave | null = null;
  startupChecked = false;
  /** The first call's autosave scan and bridge identity check. Later calls wait for the same one. */
  startupScan: Promise<void> | null = null;
  autosaveDirty = false;
  autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  autosaveWriting: Promise<void> = Promise.resolve();
  /** This session has successfully written its own snapshot, rather than another session's file at the same path. */
  autosaveSnapshot = false;
  /** The id this plate's autosaves carry (autosave.ts): minted at the first write, carried on by opening the previous plate. */
  autosaveProject = "";
  /** A new plate or another project was opened since the last write: that write first keeps a file of the old project. */
  autosaveShelf = false;
  inflight = 0;
  private foregroundScript = "";
  private foregroundCalls = 0;
  /** The progress token and cancel signal of the call each piece of work belongs to. */
  readonly callContext = new AsyncLocalStorage<CallMeta>();
  /** --- I8. The faces each call's selectors resolved to, for its reply and its refusal. */
  readonly pickLog = new AsyncLocalStorage<PickRow[]>();

  /** When this server started, for a reply about a job an earlier server ran. */
  readonly startedAt = new Date().toISOString();

  /** Each object Joint down turned, by id, and the orientation it had before: Keep, and a step above the cut, put it back. */
  keptOrients = new Map<string, Mat3>();

  jointed = new Set<string>();

  /** Auto ribs: the last plan of each object, with what ribs_apply and its verify need beside the reply. */
  readonly ribPlans = new Map<string, import("./session/ribs.ts").PlanRecord>();

  constructor(engine: Engine, options: { isolated?: boolean } = {}) {
    this.engine = engine;
    this.isolated = options.isolated === true;
  }

  /** A non-blocking slice_start can return long before slice_wait or slice_cancel finishes its job. */
  private finishActivity(tool: string, id: string | null): void {
    if (this.sliceActivity && !this.running) {
      void mirror({ activity: { id: this.sliceActivity, phase: "end" } });
      this.sliceActivity = undefined;
    }
    if (!id) return;
    if (tool === "slice_start" && this.running && !this.sliceActivity) {
      this.sliceActivity = id;
      return;
    }
    void mirror({ activity: { id, phase: "end" } });
  }

  async call(name: string, args: unknown, meta?: CallMeta): Promise<Record<string, unknown>> {
    if (!this.startupScan) {
      this.startupChecked = true;
      this.startupScan = Promise.all([takePreviousAutosave(), warmBridgeIdentity()]).then(([found]) => {
        this.previousAutosave = found;
      }).catch(() => {
        this.previousAutosave = null;
      });
    }
    await this.startupScan;
    // A wrapped call never opens a tool group. Both forms take the same guard, before a build or the first
    // plan step can yield. Once the call detaches busyRefusal takes over. Nested steps run under their caller.
    const wrapped = name === "call";
    const input = wrapped ? unwrapCall(args) : { tool: name, args };
    const { tool } = input;
    if (!toolByName(tool)) throw new ProtocolError(unknownTool(tool));
    const busy = this.busyRefusal(tool);
    if (busy) return busy;
    const guarded = !WHILE_BUSY.has(tool);
    const script = runsScript(tool, input.args);
    if (guarded && (this.foregroundScript || (script && this.foregroundCalls))) {
      return refuse("job-running", `${this.foregroundScript || "Another call"} is using this plate. Wait for it to finish or use session_open for parallel work.`);
    }
    if (guarded) this.foregroundCalls++;
    if (script) this.foregroundScript = tool;
    try {
      if (tool === "plan_run") return await this.planRun(input.args, meta);
      return await (wrapped ? this.runOpenCall(tool, input.args, meta, false) : this.runCall(tool, input.args, meta, false));
    } finally {
      if (guarded) this.foregroundCalls--;
      if (script) this.foregroundScript = "";
    }
  }

  /**
   * --- docs/plan-kicad-parts.md section 17. Each part whose history moved since its workplane was last read: the
   * workplane moves with the solid through the Set origin steps between (`workplaneThroughOrigin`), so a frame set on a
   * face stays on it, and Undo past the step takes it back. A workplane typed with expressions keeps its numbers and
   * drops the links, since the text was typed in the old frame.
   */
  followOrigins(): void {
    for (const obj of this.objects) {
      const tree = obj.tree;
      if (!tree) {
        delete obj.workplaneAt;
        continue;
      }
      const at = obj.workplaneAt;
      if (at !== undefined && at !== tree.current && tree.nodes.has(at)) {
        const moved = workplaneThroughOrigin(obj.workplane, tree, at, tree.current);
        if (moved !== obj.workplane) {
          obj.workplane = moved;
          delete obj.workplaneTyped;
        }
      }
      obj.workplaneAt = tree.current;
    }
  }

  /**
   * One tool call: numbers, validation, the autosave, the bridge mirror. A step of a plan runs here too, with inPlan:
   * it never detaches on its own (the plan does, as a whole) and is not refused for the plan's own background job.
   */
  runCall(name: string, args: unknown, meta: CallMeta | undefined, inPlan: boolean): Promise<Record<string, unknown>> {
    // A plan step may be a call {tool, args} too; it runs the tool it names, without opening a group.
    if (name === "call") {
      const inner = unwrapCall(args);
      return this.runOpenCall(inner.tool, inner.args, meta, inPlan);
    }
    const opened = this.openGroupFor(name);
    const done = this.runOpenCall(name, args, meta, inPlan);
    // The spread drops the non-enumerable inline images (layer_image, render_view), so carry them over.
    return opened ? done.then((value) => withImages({ ...value, groupOpened: opened }, imagesOf(value))) : done;
  }

  runOpenCall(name: string, args: unknown, meta: CallMeta | undefined, inPlan: boolean, nested = false): Promise<Record<string, unknown>> {
    if (name === "session_open" || name === "session_close") throw new ProtocolError(`${name} must be a separate MCP call outside a plan or recipe.`);
    // --- docs/plan-kicad-parts.md D8. A boolean typed new is placed by centre or corner; origin, which means a box's
    // corner but a sphere's centre, is refused here and kept wherever it is stored (a build's own ops, a patch, a recipe
    // run, which judges its own by the API it declares).
    if (this.recipeDepth === 0 && !nested) {
      const why = newOriginRefusal(name, args);
      if (why) return Promise.resolve(refuse("bad-argument", why));
    }
    // model_edit {node: label, patch}: the step's fields change in the build's own ops and the build runs again from there.
    // patches does the same for several steps, with insert and remove, in one rebuild.
    const patching = name === "model_edit" && args && typeof args === "object";
    if (patching && ((args as Record<string, unknown>).patch !== undefined || (args as Record<string, unknown>).patches !== undefined)) {
      const shape = validateTool(name, args);
      if (shape) throw new ProtocolError(shape);
      const rewritten = this.patchToBuild(args as Record<string, unknown>);
      if ("refusal" in rewritten) return Promise.resolve(rewritten.refusal);
      this.patchedBuild = true;
      name = "model_build";
      args = rewritten.args;
    }
    const numbered = this.withNumbers(name, args);
    if ("reason" in numbered) return Promise.resolve(refuse("bad-argument", numbered.reason));
    const picked = edgePicksAsTyped(numbered.args);
    if ("reason" in picked) return Promise.resolve(refuse("bad-argument", picked.reason));
    args = picked.args;
    // docs/plan-kicad-parts.md section 9 (5.7): a profile point [u, v, r] rounds its corner; it is sent as loops.
    const rounded = roundedCornersAsLoops(name, args);
    if ("reason" in rounded) return Promise.resolve(refuse("bad-argument", rounded.reason));
    args = rounded.args;
    const problem = validateTool(name, args ?? {});
    if (problem) throw new ProtocolError(problem);
    const named = rewritePartRefs(name, args ?? {}, this.objects);
    if ("refusal" in named) return Promise.resolve(named.refusal);
    args = named.args;
    const input = (args ?? {}) as Record<string, unknown>;
    // model_params changes the plate when it sets names (an assembly that reads them moves) or rebuilds; a bare read does not.
    const changes = !annotationsFor(name).readOnlyHint && (changesPlate(name) || (name === "model_params" && (input.rebuild === true || input.set !== undefined || input.about !== undefined || input.clear === true)));
    // Let Preview stand down while MCP runs or waits for a requested slice, in any desktop view.
    // These messages are fire-and-forget and independent of autosave and plate receipts.
    // A step of a run or of a plan is part of a call that has said so already.
    const step = inPlan || this.recipeDepth > 0;
    const runBefore = this.bridgeRun;
    const activity = !this.isolated && !step && (changes || name === "slice_start" || name === "slice_wait") ? crypto.randomUUID() : null;
    if (activity) void mirror({ activity: { id: activity, phase: "start", tool: name, ...(typeof input.object === "string" ? { object: input.object } : {}) } });
    // The plate as it stood before a call that can run long is on disk before it starts; others rely on the save after.
    const long = LONG_CALLS.has(name) || (name === "model_apply" && isComposite((input.op as { kind?: unknown } | undefined)?.kind));
    if (changes && this.inflight === 0 && long) this.flushAutosave();
    this.inflight += 1;
    // A detachable call's work stops only for slice_cancel: the request's own cancel, which a client also sends when it
    // gives up waiting, hands the work to a background job instead of throwing it away.
    const detachable = !inPlan && !nested && (DETACHABLE.has(name) || (name === "render_view" && input.raytrace !== undefined));
    const stop = new AbortController();
    const ctx: CallMeta = detachable ? { progressToken: meta?.progressToken, signal: stop.signal } : (meta ?? {});
    let result: ReturnType<Session["dispatch"]>;
    const picks: PickRow[] = [];
    try {
      // A workplane set before a Set origin step stays on its faces as the history moves (docs/plan-kicad-parts.md 17).
      this.followOrigins();
      result = this.callContext.run(ctx, () => this.pickLog.run(picks, () => this.dispatch(name, input, ctx)));
    } catch (err) {
      this.inflight -= 1;
      this.finishActivity(name, activity);
      throw err;
    }
    const work = Promise.resolve(result).then(async (value) => {
      this.followOrigins();
      let receipt: Record<string, unknown> | undefined;
      let earlier: Record<string, unknown>[] = [];
      // A recipe defers meshing between cuts. Mirroring this private step would
      // report a temporary no-shape gap (or send a stale committed mesh). The
      // next read or the run's final commit flushes the pending meshes.
      if (!this.isolated && !(this.meshDeferNow && this.meshPending.size > 0)) {
        if (bridgeTarget() && step && !this.showStep(name, input, value)) {
          // Owed: the next snapshot of the run, or the one at its end, has it.
        } else if (bridgeTarget()) {
          await learnBridgeFeatures();
          const began = performance.now();
          const { payload, carriedAll } = this.bridgePayload(name, input, value, !(step && this.recipeDepth > 0));
          this.lastBridge = payload;
          const sent = mirror(payload, this.bridgeLink, carriedAll);
          if (step) void this.bridgePace.sent(this.bridgeSeq, sent, performance.now() - began);
          else if (this.inflight === 1) this.settleSteps(payload as BridgeMessage);
          if (changes && !(step && this.recipeDepth > 0) && bridgeHasPlateUpdate(payload as BridgeMessage)) {
            // Wait briefly for the window's own answer, so the reply says whether the change is in the app (section 2).
            // A step of a plan does not wait; its outcome comes with the next reply.
            receipt = await tandemOutcome(this, this.bridgeSeq, sent, inPlan ? 0 : RECEIPT_WAIT_MS, LIVE_PLATE_TOOLS.has(String(payload.tool)) ? { needs: BRIDGE_LIVE_FEATURE } : {});
          }
          earlier = await tandemEarlier(this, receipt ? Number(receipt.seq) : null);
        } else {
          this.recordLazyBridge(name, input, value);
        }
      }
      const answer = withPicks(withCode(this.withAutosaveHint(value)), picks);
      if (typeof answer.reason === "string") answer.reason = callersReason(answer.reason);
      if (rounded.made.length && answer.roundedProfile === undefined) answer.roundedProfile = rounded.made;
      if (receipt) answer.tandemReceipt = receipt;
      if (earlier.length) answer.tandemEarlier = earlier;
      return answer;
    }).catch((err: unknown) => {
      if (err instanceof ProtocolError) {
        const refusal = domainRefusal(err.message);
        if (refusal) return withPicks(refusal, picks);
      }
      throw err;
    }).finally(() => {
      this.inflight -= 1;
      // The call that started a recipe run has shown its end.
      if (!runBefore) this.bridgeRun = null;
      this.finishActivity(name, activity);
      if (changes && !this.isolated) {
        this.autosaveDirty = true;
        this.scheduleAutosave();
      }
    });
    // commit: true on model_apply and model_apply_batch: when the edit applied, model_commit runs as a call of its own
    // through this same path (its mirror, receipt and autosave), and its answer rides in the reply. A recipe's parts
    // are committed when the run ends, so inside one it is left alone.
    const chained = COMMIT_AFTER.has(name) && input.commit === true && this.recipeDepth === 0
      ? work.then(async (answer) => {
          if (answer.ok !== true) return answer;
          const object = typeof input.object === "string" && input.object !== "" ? input.object : this.selected;
          const { ok, ...commit } = await this.runOpenCall("model_commit", { object }, ctx, inPlan, true);
          return { ...answer, committed: ok === true, commit: ok === true ? commit : { ok, ...commit } };
        })
      : work;
    // A call from the chat reads the lean form (mcp/lean.ts); a step of a recipe or a plan reads the reply whole.
    const said = inPlan || this.recipeDepth > 0 ? chained : chained.then((value) => leanReply(name, input, value));
    if (!detachable) return said;
    // A rib plan (and an apply that verifies) answers with its job at once: a panel reads its progress from the start.
    if (startsAsJob(name, input)) return Promise.resolve(this.workReply(this.startWorkJob(name, input, said, ctx, stop)));
    return this.detachable(name, input, said, ctx, stop, meta?.signal);
  }


  /**
   * With groups on, a call to a tool of a group not enabled opens the group and runs. A client that never re-reads the
   * tool list after list_changed can still reach the tool through plan_run, and one that does sees the tool from now on.
   * Returns the group opened, or null.
   */
  openGroupFor(name: string): string | null {
    const group = this.toolGroups && this.recipeDepth === 0 ? groupOf(name) : null;
    if (group === null || this.toolGroups!.has(group)) return null;
    this.toolGroups!.add(group);
    this.onToolsChanged?.();
    return group;
  }

  /** tools_enable: adds groups to the list and tells the client it changed. With groups off, every tool is already listed. */
  toolsEnable(input: Record<string, unknown>): Record<string, unknown> {
    const names = ["core", ...GROUP_NAMES];
    const asked = (input.groups as string[]).filter((group) => names.includes(group));
    if (!this.toolGroups) return { ok: true, enabled: names, note: "Every tool is already listed." };
    const added = asked.filter((group) => !this.toolGroups!.has(group));
    for (const group of added) this.toolGroups.add(group);
    if (added.length > 0) this.onToolsChanged?.();
    const addedTools = asked.flatMap((group) => groupTools(group));
    // The note comes first: a client that sets a long reply aside still reads its start.
    const reply: Record<string, unknown> = {
      ok: true,
      note: "The tool list has changed. If these tools do not appear in yours, run them with call {tool, args}; guide {tool} gives one tool's fields and an example.",
      enabled: names.filter((group) => this.toolGroups!.has(group)),
      added: added.flatMap((group) => groupTools(group)),
    };
    if (input.schemas === true) {
      const wanted = Array.isArray(input.tools) ? new Set(input.tools as string[]) : null;
      const rows = addedTools.filter((tool) => !wanted || wanted.has(tool));
      const schemas = rows.map((tool) => { const spec = toolByName(tool); return spec ? { name: tool, description: spec.description, inputSchema: spec.inputSchema } : { name: tool }; });
      // A whole group's schemas run to tens of kilobytes, more than a client shows. Past the cap, the reply names the
      // tools and asks for the few that are needed.
      if (JSON.stringify(schemas).length > SCHEMAS_REPLY_CAP) {
        reply.schemas = [];
        reply.schemasNote = `${rows.length} schemas are too long for one reply. Ask for the ones you need: tools_enable {groups, schemas:true, tools:["model_apply"]}.`;
      } else reply.schemas = schemas;
    }
    return reply;
  }

  /** An unknown handle right after a restart: the reply says where the last session's plate is. */
  withAutosaveHint(value: Record<string, unknown>): Record<string, unknown> {
    if (value.ok !== false || value.reason !== UNKNOWN_OBJECT || !this.previousAutosave || this.objects.length > 0) return value;
    return { ...value, reason: `${UNKNOWN_OBJECT} ${this.previousAutosave.note}`, autosave: this.previousAutosave.path };
  }

  /** Write the autosave a second after the last change, when no call is running. */
  scheduleAutosave(): void {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      if (this.inflight > 0) this.scheduleAutosave();
      else this.flushAutosave();
    }, 1000);
    this.autosaveTimer.unref?.();
  }

  /** The plate and its histories to this server's autosave in the workspace, without committing anything. Never throws. */
  flushAutosave(plan?: PlanRecovery, forceEmpty = false): void {
    if (!this.autosaveDirty && !plan) return;
    const dirty = this.autosaveDirty;
    this.autosaveDirty = false;
    if (this.objects.length === 0 && !plan && this.recipeCheckpoints.size === 0 && !forceEmpty) return;
    try {
      const path = autosavePath();
      if (!path) return;
      // A read-only step changes only the recovery marker; reuse the packed snapshot instead of recompressing meshes.
      if (!dirty && plan && this.autosaveSnapshot && existsSync(path)) {
        const snapshot = structuredClone(plan);
        this.autosaveWriting = this.autosaveWriting.then(async () => {
          const wire = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
          wire.mcpPlanRecovery = snapshot;
          await writeAutosave(path, JSON.stringify(wire));
        }).catch(() => undefined);
        return;
      }
      // A solid never committed has no plate mesh yet: its kernel mesh stands in, so the file opens.
      const doc = this.withKernelMeshes(this.saveDocument());
      this.attachPreview(doc, false);
      // One write at a time, off the call's path; a failed write is not worth failing a call for. The binary records are
      // compressed in that chain too, so the call does not wait for them.
      // The document is taken now (a copy), so a write queued behind another still saves the plate as it is at this call.
      const prepared = prepareProject(doc);
      if (plan) prepared.wire.mcpPlanRecovery = structuredClone(plan);
      if (this.recipeCheckpoints.size) prepared.wire.mcpRecipeCheckpoints = structuredClone(Object.fromEntries(this.recipeCheckpoints));
      if (!this.autosaveProject) this.autosaveProject = randomUUID().replace(/-/g, "").slice(0, 12);
      const identity: AutosaveIdentity = { project: this.autosaveProject, writtenAt: Date.now(), ...(this.sourcePath && !/^autosave-/.test(basename(this.sourcePath)) ? { source: this.sourcePath } : {}) };
      prepared.wire.mcpAutosave = identity;
      const shelve = this.autosaveShelf;
      this.autosaveShelf = false;
      this.autosaveWriting = this.autosaveWriting.then(async () => {
        // This file is the last plate's: a new project does not replace it.
        if (shelve && existsSync(path) && !sameProject(readIdentity(path), identity)) shelveAutosave(path);
        await writeAutosave(path, await finishProject(prepared));
        this.autosaveSnapshot = true;
      }).catch(() => undefined);
    } catch {
      // An autosave that cannot be built is not worth failing a call for either.
    }
  }

  /** The autosave being written, for a test or a shutdown that wants it on disk. */
  autosaveSettled(): Promise<void> {
    return this.autosaveWriting;
  }

  /**
   * Model tools take text such as "wallH / 2" where a number goes. Each one becomes its number before the schema
   * check, from the session's parameters and the call's own `params`.
   */
  withNumbers(name: string, args: unknown): { args: unknown } | { reason: string } {
    this.pendingTexts = [];
    this.pendingBaseText = undefined;
    this.pendingOneOff = [];
    this.notLinked = [];
    this.linkingOp = undefined;
    if (!EXPRESSION_TOOLS.has(name) || !args || typeof args !== "object") return { args };
    const input = { ...(args as Record<string, unknown>) };
    if (name === "workplane_set") return this.workplaneNumbers(input);
    // Ops typed in this call get the box anchor written in; a recipe rerun keeps what its ops were saved with.
    if (input.op !== undefined) input.op = withBoxAnchor(input.op);
    if (Array.isArray(input.ops)) input.ops = input.ops.map((op) => withBoxAnchor(op));
    if (name === "model_define") return { args: input };
    const given = input.params && typeof input.params === "object" && !Array.isArray(input.params) ? input.params as Record<string, unknown> : {};
    // model_build {object, params} with no ops reruns the recipe that object was built from, with those parameters. The
    // recipe's own names come first; a project parameter of the same name, set since, wins over them.
    if (name === "model_build" && typeof input.object === "string" && input.ops === undefined && input.base === undefined) {
      const recipe = this.find(input.object)?.recipe;
      if (!recipe) return { reason: "That object has no recipe to rerun. Pass base and ops." };
      input.base = structuredClone(recipe.base);
      input.ops = structuredClone(recipe.ops);
      const kept = Object.fromEntries(Object.entries(recipe.params ?? {}).filter(([key]) => !Object.hasOwn(this.paramText, key)));
      input.params = { ...kept, ...given };
      if (input.name === undefined && recipe.name) input.name = recipe.name;
    }
    const callParams = input.params && typeof input.params === "object" && !Array.isArray(input.params) ? input.params as Record<string, unknown> : {};
    if (name === "model_build") {
      // --- Gaps A4. A call-level value for a project parameter is for this call only: the recipe keeps the names the
      // project does not have, which a rerun needs, so a later model_params set is never hidden behind it.
      const local = Object.fromEntries(Object.entries(callParams).filter(([key]) => !Object.hasOwn(this.paramText, key)));
      this.pendingOneOff = Object.keys(callParams).filter((key) => Object.hasOwn(this.paramText, key));
      this.pendingRecipe = { base: structuredClone(input.base), ops: structuredClone(input.ops ?? []), params: structuredClone(local), name: typeof input.name === "string" ? input.name : undefined };
    }
    let params = this.params;
    if (Object.keys(callParams).length > 0) {
      const merged = this.mergeParams(callParams);
      if ("reason" in merged && typeof merged.reason === "string") return { reason: merged.reason };
      params = merged as Record<string, number>;
    }
    const scope = this.nameScope(callParams);
    try {
      if (input.op !== undefined) this.pendingTexts = [resolveTexts(input.op, scope, OP_WORDS)];
      if (input.base !== undefined) this.pendingBaseText = resolveTexts(input.base, scope, OP_WORDS);
      for (const key of ["op", "base"]) {
        if (input[key] !== undefined) input[key] = resolveNumbers(input[key], params, key, OP_WORDS);
      }
      if (Array.isArray(input.ops)) {
        const expanded = expandOpsWithTexts(input.ops, params, scope, this.parts, OP_WORDS);
        input.ops = expanded.map((row) => row.op);
        this.pendingTexts = expanded.map((row) => row.text);
      }
    } catch (err) {
      if (err instanceof ExprError) return { reason: err.message };
      throw err;
    }
    return { args: input };
  }

  /**
   * model_edit with patch, as the model_build it stands for: the object's typed ops with the one step's fields changed.
   * The build's resume then reuses every step before it. Only an object model_build made has ops to patch.
   */
  patchToBuild(input: Record<string, unknown>): { args: Record<string, unknown> } | { refusal: Record<string, unknown> } {
    if (input.op !== undefined || (input.patch !== undefined && input.patches !== undefined)) return { refusal: refuse("conflicting-arguments", "model_edit takes one of op, patch, or patches.") };
    const obj = this.find(typeof input.object === "string" && input.object !== "" ? input.object : this.selected);
    if (!obj) return { refusal: refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate) };
    const recipe = obj.recipe;
    if (!recipe || !obj.buildLog) return { refusal: refuse("rebuild-refused", "A patch changes a step of an object model_build made. This one was not; pass op to replace a history step.") };
    const kept = Object.fromEntries(Object.entries(recipe.params ?? {}).filter(([key]) => !Object.hasOwn(this.paramText, key)));
    const check = (op: Record<string, unknown>): string | null => {
      const n = this.withNumbers("model_apply", { op, params: kept });
      if ("reason" in n) return n.reason;
      const { params: _params, ...rest } = n.args as Record<string, unknown>;
      return validateTool("model_apply", rest);
    };
    // patches: several steps changed, removed or inserted, and one rebuild from the first of them.
    const patched = input.patches !== undefined
      ? patchSteps(recipe.ops as Record<string, unknown>[], input.patches, check)
      : patchStep(recipe.ops as Record<string, unknown>[], input.node, input.patch, check);
    if ("reason" in patched) return { refusal: refuse(patched.code, patched.reason, { object: obj.id }) };
    return { args: { object: obj.id, base: structuredClone(recipe.base), ops: patched.ops, params: kept, ...(recipe.name ? { name: recipe.name } : {}) } };
  }

  /**
   * --- Gaps A2. The names an op of this call may use, each as text in the project's names: a project parameter stands for
   * itself, and a call-level one for the text it was given, so a step typed `w` under call params {w: 50} is the number 50.
   */
  nameScope(callParams: Record<string, unknown>): Record<string, string> {
    const scope: Record<string, string> = {};
    for (const key of Object.keys(this.params)) scope[key] = key;
    for (const [key, value] of Object.entries(callParams)) scope[key] = typeof value === "number" ? String(value) : substituteNames(String(value).trim(), scope);
    return scope;
  }

  /** Expression text that names a project parameter: what a stored number may follow. */
  readonly followsParameters = (text: string): boolean => !isPlainNumber(text) && Object.keys(this.params).some((key) => expressionMentions(text, key));

  /** --- Gaps A3. workplane_set's origin and turn may be expressions: resolved here, their text kept for the object. */
  workplaneNumbers(input: Record<string, unknown>): { args: unknown } | { reason: string } {
    const scope = this.nameScope({});
    const text: Record<string, unknown> = {};
    try {
      for (const key of ["origin", "turn"]) {
        if (!Array.isArray(input[key])) continue;
        text[key] = resolveTexts(input[key], scope, OP_WORDS);
        input[key] = resolveNumbers(input[key], this.params, key, OP_WORDS);
      }
    } catch (err) {
      if (err instanceof ExprError) return { reason: err.message };
      throw err;
    }
    this.pendingTexts = [text];
    return { args: input };
  }

  /** The last mirror sent to the desktop, including a place or settings result. */
  bridgeSnapshot(): Record<string, unknown> | null {
    return this.lastBridge;
  }

  async ask<T>(value: T | Promise<T>): Promise<T> {
    return await value;
  }

  pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(finish, ms);
      const stop = () => finish();
      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        resolve();
      }
      signal?.addEventListener("abort", stop, { once: true });
    });
  }

  /**
   * The mesh the window draws for `obj`: its plate mesh, or, while it has Model edits not committed (a new solid, an
   * apply, an undo of one), the kernel's mesh of its current step, made as model_commit makes the plate mesh (cracks
   * closed, seated on Z = 0, written as STL), so a later commit of that step sends nothing new. Null: no shape at all.
   * The plate mesh itself (`obj.bytes`, what a slice reads) is still written only by a commit; a slice commits first.
   */
  shownMesh(obj: PlateObject): ShownMesh | null {
    const solid = obj.solid;
    const uncommitted = !!obj.tree && !!solid && solid.positions.length >= 9 && (obj.bytes.byteLength === 0 || obj.platedNode !== obj.tree.current);
    if (!uncommitted) return obj.bytes.byteLength > 0 ? { fileName: obj.fileName, bytes: obj.bytes, source: obj.source, seatMm: obj.seatMm, live: false } : null;
    const fileName = stlFileName(obj.fileName);
    let made = this.liveMeshes.get(solid!);
    if (!made || made.fileName !== fileName) {
      const source = closeCracks(solid!.positions);
      const seatMm = settleBy(source);
      made = { fileName, bytes: stlBytes(source, fileName), source, seatMm, live: true };
      this.liveMeshes.set(solid!, made);
    }
    return made;
  }

  /** The solid each of `rows` shows, for its exact normals. One with Model edits not committed has it from the kernel, asked once a step. */
  async shownSolids(rows: readonly PlateObject[]): Promise<(Solid | undefined)[]> {
    const solids: (Solid | undefined)[] = [];
    for (const row of rows) {
      const { tree, solid } = row;
      if (!tree || !solid || solid.positions.length < 9 || (row.brep && row.platedNode === tree.current)) { solids.push(solidOf(row)); continue; }
      if (!this.liveSolids.has(solid)) this.liveSolids.set(solid, this.stepBytes(await this.treeCall(exportRequest(tree.key, tree.current, "brep"), "export").catch(() => ({}))));
      solids.push(solidOf({ ...row, brep: this.liveSolids.get(solid) ?? undefined, fileName: "" }));
    }
    return solids;
  }

  /** Whether the window on the bridge takes Model and assembly snapshots (`LIVE_PLATE_TOOLS`); false while unknown. */
  windowTakesLive(): boolean {
    return bridgeFeatures()?.has(BRIDGE_LIVE_FEATURE) === true;
  }

  /**
   * Whether the window gets `row`'s steps with its shape. A split's do not travel, since its pieces are parts of their
   * own; a join's do with its tool's, to a window that reads them (`linked`). Else Model there calls the part a mesh.
   */
  historyTravels(row: PlateObject, linked: boolean): boolean {
    if (!row.tree || (row.tree.root.kind === "piece" && row.tree.nodes.size === 1)) return true;
    const seen = new Set<ModelTree>();
    for (const queue = [row.tree]; queue.length > 0; ) {
      const tree = queue.pop()!;
      if (seen.has(tree)) continue;
      seen.add(tree);
      if (tree.root.kind === "piece" || namesPieces({ nodes: tree.nodes.values() })) return false;
      for (const node of tree.nodes.values()) {
        if (node.op?.kind !== "join") continue;
        const tool = linked ? this.byTreeKey(node.op.tool.key)?.tree : null;
        if (!tool) return false;
        queue.push(tool);
      }
    }
    return true;
  }

  /**
   * The plate after `name`, for the desktop: every part as the window should draw it (`shownMesh`), uncommitted Model
   * work included, with its history when its shape is new to the window, and the assemblies when they changed. A mesh the
   * desktop has not been sent rides along once, within `BRIDGE_MESH_BUDGET`; a part over it, or with no shape, is named in
   * `leftOut` and keeps the version the window has. Pure: `ctx` is the bookkeeping before the call, and the result says
   * what to keep after it.
   */
  buildBridge(name: string, input: Record<string, unknown>, value: Record<string, unknown>, seq: number, ctx: BridgeBook): { payload: Record<string, unknown>; plateSnapshot: boolean; leftOut: BridgeLeftOut[]; standing: BridgeLeftOut[]; next: BridgeBook | null } {
    const objectId = typeof input.object === "string" ? input.object : "";
    const obj = objectId ? this.find(objectId) : null;
    const settings = (name === "settings_apply" || name === "settings_set") && value.ok === true && value.dryRun !== true
      ? {
          layerHeight: this.settings.layerHeight,
          supports: this.settings.supports,
          blendKind: this.settings.blendKind,
          strategy: this.settings.strategy,
          toughness: this.settings.toughness,
          ...(name === "settings_set" && Array.isArray(value.changed) ? { values: changedValues(value.changed) } : {}),
        }
      : undefined;
    const bridgeTool = name === "plate_state" || (name === "object_select" && typeof input.name === "string") ? "plate_sync" : name;
    // A window older than the live mirror ignores a Model or assembly snapshot: nothing it carries counts as sent.
    const plateSnapshot = bridgeHasPlateUpdate({ tool: bridgeTool, ok: value.ok === true, plate: [] }) && (!LIVE_PLATE_TOOLS.has(bridgeTool) || ctx.live);
    const meshes: Record<string, unknown> = {};
    const modelHistories: NonNullable<BridgeMessage["modelHistories"]> = {};
    const modelTools = new Map<string, BridgeTool>();
    const read = new Map<string, BridgeTool | null>();
    const toolOf = (id: string): BridgeTool | null => {
      const known = read.get(id);
      if (known !== undefined) return known;
      const row = [...this.objects, ...this.toolsOffPlate].find((item) => item.id === id);
      const modelTree = row && this.savedModelTree(row);
      const tool = row && modelTree ? { id, name: shownName(row.name), modelTree } : null;
      read.set(id, tool);
      return tool;
    };
    const leftOut: BridgeLeftOut[] = [];
    // Parts whose shape is in this snapshot and whose steps the window cannot have. Only the reply says so.
    const meshOnly: BridgeLeftOut[] = [];
    const meshOnlyNow: BridgeLeftOut[] = [];
    const plate: Record<string, unknown>[] = [];
    const next: BridgeBook = { known: new Set(), objectIds: new Set(), rowHash: new Map(), assemblies: ctx.assemblies, animations: ctx.animations, live: ctx.live, linked: ctx.linked, left: new Map() };
    // Each part left out is named once per version of it (its mesh, or "no-shape"): the snapshot that left it out says
    // so, later ones do not, until that part changes again or arrives (review of #981: every receipt was partial).
    const leave = (row: PlateObject, why: BridgeLeftOut["why"], version: string) => {
      const entry = { object: row.id, name: shownName(row.name), why };
      leftOut.push(entry);
      next.left.set(row.id, version);
      if (ctx.left.get(row.id) !== version) said.push(entry);
    };
    const said: BridgeLeftOut[] = [];
    let budget = this.bridgeMeshBudget;
    // The part this call made on MCP's default spot (the bed's centre, no place given): the only kind the window may
    // move off the person's parts (`placedByDefault`). A part from a saved project, a resend, a duplicate, a split or a
    // redo keeps the place MCP sends, and so does any part on a plate link.
    const made = DEFAULT_PLACE_TOOLS.has(name) && value.ok === true && typeof value.object === "string" ? value.object : null;
    const owed = this.bridgePace;
    const byDefault = (row: PlateObject) => (row.id === made || owed.made.has(row.id)) && !ctx.objectIds.has(row.id) && row.centered && row.scale === 1
      && row.offset.x === 0 && row.offset.y === 0 && row.offset.z === 0 && row.orient.every((value, at) => value === (at % 4 === 0 ? 1 : 0))
      && !row.chain && !this.objects.some((other) => other.chain?.parent === row.id);
    for (const row of this.objects) {
      const shown = this.shownMesh(row);
      const sentBefore = ctx.rowHash.get(row.id);
      // The version the window has of a part this snapshot cannot carry: it keeps that one.
      const kept = sentBefore && ctx.known.has(sentBefore) && ctx.objectIds.has(row.id) ? sentBefore : null;
      const pose = {
        object: row.id,
        name: shownName(row.name),
        scalePercent: row.scale * 100,
        centered: row.centered,
        offset: { ...row.offset },
        orient: [...row.orient],
        // The part's place in Model's shared space, for every part: the window takes it with a new part, a new shape,
        // and when MCP changed it (src/bridge.ts `BridgePlateRow.modelPose`, `bridgeModelPoseChanges`).
        modelPose: copyPose(row.modelPose),
        ...(row.frame === "part" ? { frame: row.frame } : {}),
        glass: row.glass === true,
        glow: row.glow ?? 0,
        color: row.color ?? "",
        dontPrint: row.dontPrint === true,
        material: materialWord(row),
        ...(row.sim ? { sim: structuredClone(row.sim) } : {}),
        ...(byDefault(row) ? { placedByDefault: true } : {}),
      };
      if (!shown) {
        if (plateSnapshot) leave(row, "no-shape", "no-shape");
        if (kept) {
          plate.push({ ...pose, meshHash: kept });
          next.known.add(kept);
          next.objectIds.add(row.id);
          next.rowHash.set(row.id, kept);
        }
        continue;
      }
      const hash = this.placedHashOf(shown);
      // The window retains a mesh per object, not a global cache by hash.
      // Pin 2 may now take Pin 1's shape even though it previously had another.
      const newShape = kept !== hash;
      // Shape and history travel together, so the window takes both (a commit, a new part, an uncommitted edit).
      const history = plateSnapshot && (name === "plate_sync" || (name === "model_commit" && row.id === obj?.id) || owed.histories.has(row.id) || newShape) ? this.bridgeHistoryOf(row, shown.live) : null;
      const needsMesh = newShape && !(hash in meshes);
      const joined = history && ctx.linked ? joinedHistories(history.saved.tree, (id) => toolOf(id)?.modelTree) : null;
      const tools = joined ? [...joined.keys()].filter((id) => !modelTools.has(id)).map((id) => toolOf(id)!) : [];
      const cost = (needsMesh ? meshCost(shown) : 0) + (history ? history.cost : 0) + tools.reduce((sum, tool) => sum + JSON.stringify(tool).length, 0);
      if (plateSnapshot && cost > budget) {
        leave(row, "too-large", hash);
        if (kept) {
          plate.push({ ...pose, meshHash: kept });
          next.known.add(kept);
          next.objectIds.add(row.id);
          next.rowHash.set(row.id, kept);
        }
        continue;
      }
      budget -= cost;
      if (needsMesh) {
        meshes[hash] = {
          fileName: shown.fileName,
          bytesB64: bytesToBase64(shown.bytes),
          positionsB64: bytesToBase64(new Uint8Array(shown.source.buffer, shown.source.byteOffset, shown.source.byteLength)),
          seatMm: shown.seatMm,
        };
      }
      if (history) modelHistories[row.id] = history.saved;
      for (const tool of tools) modelTools.set(tool.id, tool);
      if (plateSnapshot && !this.historyTravels(row, ctx.linked)) {
        const entry: BridgeLeftOut = { object: row.id, name: shownName(row.name), why: "no-history" };
        meshOnly.push(entry);
        if (newShape || history) meshOnlyNow.push(entry);
      }
      plate.push({ ...pose, meshHash: hash });
      next.known.add(hash);
      next.objectIds.add(row.id);
      next.rowHash.set(row.id, hash);
    }
    const assemblies = plateSnapshot ? JSON.stringify(readAssemblies(this.assemblies, this.objects)) : null;
    // An empty list goes only to take back assemblies this window was sent: it never reads as "drop yours" (review of #981:
    // a fresh server's [] wiped the person's own assemblies in the window).
    const hadSome = ctx.assemblies !== null && ctx.assemblies !== "[]";
    const sendAssemblies = assemblies !== null && (assemblies !== ctx.assemblies || name === "plate_sync") && (assemblies !== "[]" || hadSome);
    if (assemblies !== null) next.assemblies = assemblies;
    const animations = this.animations.size ? JSON.stringify(Object.fromEntries(this.animations)) : null;
    const commit = name === "model_commit" && value.ok === true && obj && obj.bytes.byteLength > 0
      ? { object: obj.id, meshHash: this.placedHashOf(obj) }
      : null;
    const change = commit && this.commitChange?.object === obj?.id ? this.commitChange?.change : undefined;
    // A tool whose own history rides in this message is read there.
    const sentTools = [...modelTools.values()].filter((tool) => !(tool.id in modelHistories));
    const payload = {
      tool: bridgeTool,
      session: this.bridgeSession,
      seq,
      plate,
      // Only a snapshot the window takes carries meshes and histories: one it ignores would leave them unsent.
      ...(plateSnapshot && Object.keys(meshes).length > 0 ? { meshes } : {}),
      ...(obj ? { objectId: obj.id, objectName: obj.name } : {}),
      ok: value.ok === true,
      ...(this.bridgeRun ? { run: this.bridgeRun } : {}),
      ...(settings ? { settings } : {}),
      ...(commit ? { commit } : {}),
      ...(Object.keys(modelHistories).length ? { modelHistories } : {}),
      ...(sentTools.length ? { modelTools: sentTools } : {}),
      ...(change ? { change } : {}),
      ...(sendAssemblies ? { assemblies: JSON.parse(assemblies!) as unknown[] } : {}),
      ...(animations !== null && (animations !== ctx.animations || name === "plate_sync") ? { animations: JSON.parse(animations) as Record<string, unknown> } : {}),
      ...(said.length ? { leftOut: said.slice(0, 20) } : {}),
    };
    return { payload, plateSnapshot, leftOut: [...said, ...meshOnlyNow], standing: [...leftOut, ...meshOnly], next: plateSnapshot ? next : null };
  }

  /** A part's editable history for the window: at its plate step, or for uncommitted work at its current step, with no
   * stale solid. Its size in the message, `cost`, counts against the mesh bound. */
  bridgeHistoryOf(row: PlateObject, live: boolean): { saved: NonNullable<BridgeMessage["modelHistories"]>[string]; cost: number } | null {
    const tree = this.savedModelTree(row, live ? row.tree?.current : undefined);
    if (!tree) return null;
    const brep = !live && row.brep ? bytesToBase64(row.brep) : undefined;
    const saved = { tree, ...(brep ? { brepB64: brep } : {}) };
    return { saved, cost: JSON.stringify(tree).length + (brep?.length ?? 0) };
  }

  /** The bookkeeping `buildBridge` starts from: what the window was sent so far. */
  bridgeBook(): BridgeBook {
    return { known: this.bridgeLink.known, objectIds: this.bridgeObjectIds, rowHash: this.bridgeRowHash, assemblies: this.bridgeAssembliesSent, animations: this.bridgeAnimationsSent, live: this.windowTakesLive(), linked: bridgeFeatures()?.has(BRIDGE_TOOLS_FEATURE) === true, left: this.bridgeLeft };
  }

  /** Keep what a snapshot sent, and the parts it left out for its receipt: `told` when a reply gives that receipt. */
  keepBridge(seq: number, built: { plateSnapshot: boolean; leftOut: BridgeLeftOut[]; standing: BridgeLeftOut[]; next: BridgeBook | null }, told: boolean): void {
    if (built.plateSnapshot) this.bridgePlateSeq = seq;
    if (built.next) {
      const { known } = this.bridgeLink;
      known.clear();
      for (const hash of built.next.known) known.add(hash);
      this.bridgeObjectIds.clear();
      for (const id of built.next.objectIds) this.bridgeObjectIds.add(id);
      this.bridgeRowHash.clear();
      for (const [id, hash] of built.next.rowHash) this.bridgeRowHash.set(id, hash);
      this.bridgeAssembliesSent = built.next.assemblies;
      this.bridgeLeft.clear();
      for (const [id, version] of built.next.left) this.bridgeLeft.set(id, version);
      this.tandemStanding = built.standing.slice(0, 20);
    }
    // What a run's steps left out is still to say when the run ends, unless the part has arrived or gone since.
    const standing = new Map(built.standing.map((row) => [`${row.object} ${row.why}`, row]));
    const untold = new Map([...this.tandemUntold.filter((row) => !built.next || standing.has(`${row.object} ${row.why}`)), ...built.leftOut].map((row) => [row.object, row]));
    this.tandemUntold = told && built.next ? [] : [...untold.values()];
    if (told && built.next && untold.size) {
      this.tandemLeftOut.set(seq, [...untold.values()]);
      for (const old of this.tandemLeftOut.keys()) if (this.tandemLeftOut.size > 32) this.tandemLeftOut.delete(old);
    }
  }

  /**
   * The plate after `name`, for the desktop, and the bookkeeping kept: what the window was sent, what was left out.
   * `carriedAll` says the message holds every mesh, so a new window needs nothing more from it.
   */
  bridgePayload(name: string, input: Record<string, unknown>, value: Record<string, unknown>, told = true): { payload: Record<string, unknown>; carriedAll: boolean } {
    const carriedAll = this.bridgeLink.known.size === 0;
    this.bridgeSeq += 1;
    const built = this.buildBridge(name, input, value, this.bridgeSeq, this.bridgeBook());
    this.keepBridge(this.bridgeSeq, built, told);
    if (built.payload.animations) this.bridgeAnimationsSent = JSON.stringify(built.payload.animations);
    if (built.plateSnapshot) this.bridgePace.paid();
    if (built.plateSnapshot) {
      const rows = (built.payload.plate ?? []) as BridgePlateRow[];
      this.tandemSentPlaces.set(this.bridgeSeq, new Map(rows.map((row) => [row.object, bridgePlateKey(row)])));
      for (const old of this.tandemSentPlaces.keys()) if (this.tandemSentPlaces.size > 32) this.tandemSentPlaces.delete(old);
    }
    return { payload: built.payload, carriedAll };
  }

  /**
   * The window put these new parts of snapshot `seq` on free plate space, off the person's parts (its receipt's
   * `parked`): take each place, so plate_list, a slice and the next snapshot agree with the window. Only a part still
   * where that snapshot had it: one MCP moved since (object_place) keeps MCP's place, and the window takes that one.
   * Not a plate step of MCP's: the window chose it, as it lays out its own Add. The ids taken.
   */
  tandemParked(seq: number, rows: readonly TandemParked[]): string[] {
    const sent = this.tandemSentPlaces.get(seq);
    if (!sent) return [];
    const taken: string[] = [];
    for (const row of rows) {
      const obj = this.find(row.object);
      if (!obj || sent.get(obj.id) !== bridgePlateKey({ centered: obj.centered, offset: obj.offset, orient: obj.orient, scalePercent: obj.scale * 100 })) continue;
      obj.centered = false;
      obj.offset = { x: row.offset.x, y: row.offset.y, z: row.offset.z };
      taken.push(obj.id);
    }
    if (taken.length) {
      this.relink();
      this.autosaveDirty = true;
      this.scheduleAutosave();
    }
    return taken;
  }

  /**
   * Headless fast path when no desktop bridge is active: the sequence moves, and the snapshot is built only if
   * `bridgeSnapshot()` is read (no mesh is encoded, no uncommitted part meshed, no tree serialised otherwise). What it
   * would have sent counts as sent, as before: a window that appears later gets a full resend anyway.
   */
  recordLazyBridge(name: string, input: Record<string, unknown>, value: Record<string, unknown>): void {
    this.bridgeSeq += 1;
    const seq = this.bridgeSeq;
    const before: BridgeBook = { known: new Set(this.bridgeLink.known), objectIds: new Set(this.bridgeObjectIds), rowHash: new Map(this.bridgeRowHash), assemblies: this.bridgeAssembliesSent, animations: this.bridgeAnimationsSent, live: true, linked: true, left: new Map(this.bridgeLeft) };
    const bridgeTool = name === "object_select" && typeof input.name === "string" ? "plate_sync" : name;
    if (bridgeHasPlateUpdate({ tool: bridgeTool, ok: value.ok === true, plate: [] })) {
      this.bridgePlateSeq = seq;
      // Committed meshes only: an uncommitted part is meshed when a snapshot is read or a window is there.
      const { known } = this.bridgeLink;
      known.clear();
      this.bridgeObjectIds.clear();
      this.bridgeRowHash.clear();
      for (const row of this.objects) {
        if (row.bytes.byteLength === 0) continue;
        const hash = this.placedHashOf(row);
        known.add(hash);
        this.bridgeObjectIds.add(row.id);
        this.bridgeRowHash.set(row.id, hash);
      }
    }
    this._lastBridge = null;
    this._pendingBridge = () => this.buildBridge(name, input, value, seq, before).payload;
  }

  /**
   * Whether this step of a run goes to the window by itself. Settings always do: they are changes, not a state. A step
   * that changes nothing there never does. The rest go when the window has shown the last one, else they are owed.
   */
  showStep(name: string, input: Record<string, unknown>, value: Record<string, unknown>): boolean {
    if ((name === "settings_apply" || name === "settings_set") && value.ok === true && value.dryRun !== true) return true;
    const tool = name === "object_select" && typeof input.name === "string" ? "plate_sync" : name;
    if (!bridgeHasPlateUpdate({ tool, ok: value.ok === true, plate: [] })) return false;
    const object = typeof input.object === "string" ? this.find(input.object)?.id ?? null : null;
    const made = DEFAULT_PLACE_TOOLS.has(name) && typeof value.object === "string";
    this.bridgePace.owe(name, made ? String(value.object) : object, made);
    return this.bridgePace.ready();
  }

  /**
   * A run or a plan ended: the window is told how the plate stands when a step was not shown there, or when the run
   * failed after some were (it was taken back). `own` is the ending call's own snapshot, which says it already when it
   * is one of the plate.
   */
  settleSteps(own: BridgeMessage | null): void {
    const { stale, unsent } = this.bridgePace;
    this.bridgePace.stale = false;
    if (this.isolated || !bridgeTarget() || (own ? !stale || bridgeHasPlateUpdate(own) : !unsent)) return;
    const { payload, carriedAll } = this.bridgePayload("plate_state", {}, { ok: true });
    this.lastBridge = payload;
    void mirror(payload, this.bridgeLink, carriedAll);
    this.tandemPending.push({ seq: this.bridgeSeq, at: Date.now() });
    if (this.tandemPending.length > 16) this.tandemPending.shift();
  }

  /** A new desktop answered: send it the whole plate with every mesh. */
  resyncBridge(): void {
    this.bridgeLink.known.clear();
    // A new window has been told nothing: what is still left out is said to it again.
    this.bridgeLeft.clear();
    const { payload } = this.bridgePayload("plate_sync", {}, { ok: true });
    void mirror(payload, this.bridgeLink, true);
  }

  /** A part's mesh as it lies in its own frame: what an export shares between parts, and what the window is told it has. */
  placedHashOf(mesh: { bytes: Uint8Array; seatMm: number }): string {
    return placedMeshHash(this.meshHashOf(mesh.bytes), mesh.seatMm);
  }

  /** The bytes alone: the shape, whatever its height (`placedHashOf`). */
  meshHashOf(bytes: Uint8Array): string {
    let hash = this.meshHashes.get(bytes);
    if (!hash) {
      hash = fnv1aHex(bytes);
      this.meshHashes.set(bytes, hash);
    }
    return hash;
  }

  meshKeyOf(view: ArrayBufferView): string {
    let hash = this.meshKeys.get(view);
    if (!hash) {
      const bytes = view instanceof Uint8Array ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
      hash = meshKeyHex(bytes);
      this.meshKeys.set(view, hash);
    }
    return hash;
  }

  /**
   * --- Text milestone 4. A text op with `fontFile` has the file read and added to the project, and one whose `font` is a name
   * is matched to a font already in the project; the op then names the font by id. Calls with no such text take the
   * synchronous path they always did.
   */
  dispatch(name: string, input: Record<string, unknown>, meta?: CallMeta): Record<string, unknown> | Promise<Record<string, unknown>> {
    const texts = textsNeedingFonts(input);
    if (texts.length === 0) return this.dispatchNow(name, input, meta);
    const copy = structuredClone(input);
    return (async () => {
      const refused = await this.resolveTextFonts(textsNeedingFonts(copy));
      return refused ? refuse("refused", refused) : this.dispatchNow(name, copy, meta);
    })();
  }

  dispatchNow(name: string, input: Record<string, unknown>, meta?: CallMeta): Record<string, unknown> | Promise<Record<string, unknown>> {
    const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
    return handler ? handler(this, input, meta) : this.model(name, input);
  }

  resource(uri: string): Record<string, unknown> | Promise<Record<string, unknown>> {
    const guide = guideByUri(uri);
    if (guide) return { name: guide.name, tools: guide.tools, text: guide.text };
    if (uri === "lime://session") {
      return { workspace: process.env.LIME_MCP_WORKSPACE ?? "", selected: this.selected, objects: this.objects.map((obj) => obj.id), printer: this.library.printerId, filament: this.library.filamentId, running: this.running?.handle ?? null };
    }
    if (uri === "lime://machines") {
      return { printers: this.library.printers.map((row) => ({ id: row.id, name: row.name, bedMm: [row.bedX, row.bedY, row.bedZ] })), filaments: this.library.filaments.map((row) => ({ id: row.id, name: row.name, material: row.material })) };
    }
    if (uri === "lime://project") {
      const changed = presetKeys().filter((key) => this.settings[key] !== DEFAULT_PRESET[key]);
      return { objects: this.objects.map((obj) => ({ object: obj.id, name: shownName(obj.name) })), changed };
    }
    if (uri === "lime://slice/latest") {
      if (!this.latest?.wire) return { ready: false };
      const stale = this.staleReason(this.latest);
      const summary = this.summarize(this.latest);
      if (stale) return { ready: true, stale: true, reason: stale, seconds: summary.seconds, grams: summary.grams, warnings: summary.warnings };
      return { seconds: summary.seconds, grams: summary.grams, warnings: summary.warnings, stale: false };
    }
    if (uri === "lime://gcode/latest/summary") return this.gcodeSummary();
    const history = /^lime:\/\/object\/([^/]+)\/history$/.exec(uri);
    if (history) return this.model("model_history", { object: history[1]! });
    throw new ProtocolError("That resource is not on this server.");
  }










}

type Installed = typeof animationMethods & typeof poseExportMethods & typeof exportModelMethods & typeof inspectMethods & typeof kicadMethods & typeof motionMethods & typeof workMethods & typeof recipeMethods & typeof pluginMethods & typeof nuggetMethods & typeof fontsMethods & typeof infoMethods & typeof plateMethods & typeof projectMethods & typeof machineMethods & typeof settingsMethods & typeof sliceMethods & typeof layersMethods & typeof modelMethods & typeof placeMethods & typeof probeMethods & typeof applyMethods & typeof paramsMethods & typeof historyMethods & typeof splitMethods & typeof paintMethods & typeof calibrationMethods & typeof stressMethods & typeof ribsMethods;

/** The tool modules' methods run with this: Session; they are installed here, and typed through this merge. */
export interface Session extends Installed {}
Object.assign(Session.prototype, animationMethods, poseExportMethods, exportModelMethods, inspectMethods, kicadMethods, motionMethods, workMethods, recipeMethods, pluginMethods, nuggetMethods, fontsMethods, infoMethods, plateMethods, projectMethods, machineMethods, settingsMethods, sliceMethods, layersMethods, modelMethods, placeMethods, probeMethods, applyMethods, paramsMethods, historyMethods, splitMethods, paintMethods, calibrationMethods, stressMethods, ribsMethods);

export { blendOf };

/** What the window draws for a part (`Session.shownMesh`). `live`: uncommitted Model work, from the kernel's mesh. */
export interface ShownMesh {
  fileName: string;
  bytes: Uint8Array;
  source: Float32Array;
  seatMm: number;
  live: boolean;
}

/** What the window was sent so far: mesh hashes, parts, each part's mesh, the assemblies; whether it takes live tools (`live`) and the histories a join needs (`linked`). */
export interface BridgeBook {
  known: Set<string>;
  objectIds: Set<string>;
  rowHash: Map<string, string>;
  assemblies: string | null;
  /** The project's animations, as JSON: they ride again only when they change. */
  animations: string | null;
  live: boolean;
  linked: boolean;
  /** Parts left out, by the version of each already named to the window. */
  left: Map<string, string>;
}

/**
 * The mesh data one snapshot may carry, as sent (Base64 of the STL and of the triangles, plus histories): 192 MiB, under
 * the app's 256 MiB message bound (`MAX_BODY`, src-tauri/src/bridge.rs) with room for the rest. About 1.7 million
 * triangles. A part over it is left out of that snapshot (`leftOut`) and tried again with the next one.
 */
export const BRIDGE_MESH_BUDGET = 192 * 1024 * 1024;

/** A mesh's size in a message: its STL and its triangles, each as Base64. */
function meshCost(mesh: ShownMesh): number {
  return 4 * Math.ceil(mesh.bytes.byteLength / 3) + 4 * Math.ceil(mesh.source.byteLength / 3);
}

/** The tool and arguments of a call {tool, args}, or a ProtocolError a client reads as one short refusal. */
function unwrapCall(args: unknown): { tool: string; args: Record<string, unknown> } {
  const problem = validateTool("call", args ?? {});
  if (problem) throw new ProtocolError(problem.replace(/^input\./, "call: "));
  if (Object.hasOwn(args as object, "session")) throw new ProtocolError("Pass session on the outer MCP call, never on a plan step or recipe call.");
  const { tool, args: inner } = args as { tool: string; args?: Record<string, unknown> };
  if (tool === "call") throw new ProtocolError("call runs another tool; name that tool in tool.");
  if (!toolByName(tool)) throw new ProtocolError(unknownTool(tool));
  return { tool, args: inner ?? {} };
}

/** A tool name that is not a tool, with the nearest ones and the way to find the right one. */
function unknownTool(name: string): string {
  const near = nearestTools(name);
  return `There is no tool named ${name}.${near.length ? ` Close: ${near.join(", ")}.` : ""} guide {query} finds tools by task.`;
}
