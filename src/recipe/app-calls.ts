/**
 * The app's answers to a recipe's calls (docs/plan-recipe-plugins.md D16, milestones 6 and the app's rebuild of every
 * plugin). A run in the window holds its own small plate: the part it was given, if any, and every part it makes. Each
 * call is answered against those parts' histories in the app's engine, through the code the MCP session answers it
 * with (`src/modeling/`: `bake.ts` turns a typed op into the stored op, `composite-apply.ts` expands and gathers a
 * composite, `model-calls.ts` and `part-reads.ts` word the replies, `placing.ts` moves a part), so the same values build
 * the same solids either way.
 *
 * Nothing reaches the plate while the run goes: the parts' trees are copies, and the engine holds the new steps and
 * trees. The caller keeps what the run left at `done` (`parts`), or drops it.
 *
 * A run assembles its own parts (model_place {to}, joints, turns, Couple gears, couplings) through the host-neutral
 * `../assembly-edit.ts`, as the MCP session does, and keeps the assemblies for the caller (docs/plan-plugin-recipes.md,
 * section 6). Refused in the app with a sentence, as the window has no place for them yet: a fit coupon (solid_new
 * {coupon}), model_place {until}, model_check {interference}, and the planners (model_probe {plan}).
 */
import { type QueueResult, runInOne, runList, runQueue, type StepsPort } from "../modeling/run-steps.ts";
import { AnchorError, hasAnchor, resolveAnchors, type Box } from "../modeling/anchors.ts";
import { usuallyBought } from "../bought-part.ts";
import { COLOUR_REFUSAL, GLOW_REFUSAL, isGlow, readPartColour } from "../part-colour.ts";
import { askedChoice, materialWord, withChoice, type PartLook } from "../looks.ts";
import { FILAMENT, type PartMaterial } from "../part-material.ts";
import { placementOthers, placementRefusal, type RunParts, withPartsNamed } from "./place-scope.ts";
import { bakeOp, bakeTransition, onFaceIndex, SET_ORIGIN_FITS, profilePlane as profilePlaneOf, type BakeContext, type Baked } from "../modeling/bake.ts";
import { bakeCells } from "../modeling/composite-apply.ts";
import { firstFeatureRefusal, firstOp, firstPrimitive, firstLabel } from "../modeling/first-feature.ts";
import { cleanOp, isComposite, primitiveFrom, type Piece } from "../modeling/compose.ts";
import { surfaceAt } from "../modeling/inspect.ts";
import { exactFrom } from "../model-reply.ts";
import { appliedReply, boundsOf, describeReply, disjointRefusal, edgesReply, engineToolOp, facesReply, withEngineToolMm, nodeHandle, parseNode, partExpandContext, probeEcho, probeVerdict, settledPlace, solidSections, solidView, stepGuard, stepRefusal, storedOp, typedPlaneOf, typedPointIn, type SolidView } from "../modeling/model-calls.ts";
import { clampPieces } from "../modeling/partition.ts";
import { checkReply, historyReply, keptSide, labelBox, measureReply, splitCheck, splitKeep, type StepGroup } from "../modeling/part-reads.ts";
import { assembledBox, frameWhere, placeOnPlate, placedBounds, type PlatePlace } from "../modeling/placing.ts";
import { placeEdit, placeManyEdit, type AssemblyEdit, type AssemblyRefusal, type AssemblyWorld } from "../assembly-edit.ts";
import { seatedSpringMesh } from "../pose-springs.ts";
import { freshAssemblyId, type Assembly } from "../assembly.ts";
import { typedView } from "../modeling/typed-view.ts";
import { cutPlanes, MAX_SECTION_POINTS, pointsIn } from "../modeling/sections.ts";
import { plainModelError } from "../modeling/model-error.ts";
import { dataMissingInApp } from "./plugin-data.ts";
import { FOOTPRINT_FILE_IN_APP, FOOTPRINT_NONE, embeddedFootprint, footprintSource, padsFootprint } from "./footprint.ts";
import { probeKey } from "../model-feasibility.ts";
import type { BeltSettings } from "../belt.ts";
import { isFeatureTool } from "../model-features.ts";
import { ID_MATRIX, type Mat3 } from "../mesh-place.ts";
import { askedCentre, askedTurn, gearOf, solidNewRoot, sphereTurnRefusal } from "../model-primitive.ts";
import { gearRefusal } from "../model-gear.ts";
import { applyRequest, gotoRequest, joinOp, newSolidRequest, openRequest, probeRequest } from "../model-request.ts";
import { applyPose, copyPose, IDENTITY_POSE, typedPoseOf, type Affine, type ObjectFrame } from "../model-space.ts";
import { dropped, featureObjectName, jumped, newTree, opLabel, pathTo, rechained, reserveId, withChild, withNode, type ModelOp, type ModelRoot, type ModelTree, type NodeId, type PartitionModelOp } from "../model-tree.ts";
import { runEndingAt } from "../plugin-step.ts";
import { copyWorkplane, GLOBAL_WORKPLANE, type Workplane } from "../workplane.ts";
import { planePrimitive } from "../model-solid-op.ts";
import { newOriginRefusal, ORIGIN_REFUSAL_RECIPE } from "../modeling/placement.ts";
import { roundedCornersAsLoops } from "../modeling/profile-corners.ts";
import type { RecipeCall, RecipeCallSite, RecipeReply } from "./host.ts";
import { answerPick, sketchOutline, type PickReads } from "./picks.ts";
import { answerTextOutline } from "./text-outline.ts";
import { liteSolid, queueableOp, RecipeQueue, typedFrameOf } from "./queue.ts";
import { roundTo } from "../values.ts";

type Body = Record<string, unknown>;

/** The part a run is given, as the app holds it at the step the run starts on. */
export interface AppRecipePart {
  /** The plate object's id: the name the recipe's `object` and every call's `object` use. */
  id: string;
  /** Its name on the plate. */
  name?: string;
  /** Its history: `current` is the step the run starts on. */
  tree: ModelTree;
  /** That step's solid, as the engine last answered it. */
  solid: SolidView;
  /** The typed pose: ops are typed in model space and stored in the solid's own frame. */
  pose: Affine;
  /** Its pose in model space, when it differs from the typed pose (a part typed in its own frame). */
  modelPose?: Affine;
  /** The part's workplane, in its own frame. */
  workplane: Workplane;
  /** The frame a reply names: "model". */
  frame: string;
  /** Its place on the plate: what model_check reads (turn and scale) and object_place changes. */
  place?: PlatePlace;
}

/** The app's engine, as a run asks it. */
export interface AppEngine {
  /** One request about tree `key` that needs step `node`. */
  tree(key: string, node: NodeId, request: Body): Promise<Body>;
  /** A request that opens a new tree (solid_new). */
  open(request: Body): Promise<Body>;
}

/** Recipe data a step's run kept (`data {name}`): the parsed value, by name. */
export type KeptData = Record<string, { value: unknown }>;

/** What a run reads of the window besides its parts. */
export interface AppRunEnv {
  assemblyNames?: readonly string[];
  chordMm: number;
  /** The step's kept data (a draft's run, from the project's `rustRecipes`): read first. */
  data?: KeptData;
  /** The data a kept plugin's file carries (`./plugin-data.ts`): read when the step kept none. Set for a kept plugin's run. */
  carried?: KeptData;
  /** The project's parameters, for numbers typed as expressions (model_place). */
  params?: Record<string, number>;
  /**
   * --- docs/plan-kicad-parts.md D8. Whether the run's code keeps a boolean placed by `origin`: a plugin of an
   * API before 1.24 does; false refuses one with a sentence. Absent keeps it.
   */
  keepOrigin?: boolean;
  /** The plate's printer: model_check, a print transition, object_place. */
  printer?: { id: string; name: string; bedMm: [number, number, number]; nozzleMm: number; belt: BeltSettings | null };
  /** The support angle of the settings: a print transition's least angle. */
  supportAngle?: number;
  /** A plate id and a tree key for a part the run makes. */
  newPart?(): { id: string; key: string };
  /** A tree key for a piece a split (`half`) or a split to print (its part number, or `pins`) cuts off `owner`. */
  pieceKey?(owner: string, node: NodeId, piece: number | "half" | "pins"): string;
  /** A split to print as stored, read from the window's printers and settings. Without it, one is refused. */
  partition?(spec: Record<string, unknown>, part: RunPart): Baked | { reason: string };
  /** Another part on the plate at its shown step, for a picked outline that names it (API 1.2). */
  otherPart?(id: string): Omit<AppRecipePart, "solid"> | null;
}

/** One part in a run: the one it was given, one it made, or a piece a split cut off. */
export interface RunPart {
  id: string;
  name: string;
  /** given: the run's object; made: solid_new; half: a split's other half; piece and pins: a split to print's. */
  origin: "given" | "made" | "half" | "piece" | "pins";
  tree: ModelTree;
  solid: SolidView | null;
  /** The engine's reply for the shown step (for a piece, the cut's entry): the solid to show. */
  body: Body | null;
  modelPose: Affine;
  frame?: ObjectFrame;
  workplane: Workplane;
  place: PlatePlace;
  /** The step the run found it on (a part it made: its root). */
  start: NodeId;
  /** The first step id the run took on this part, applied or not: what a caller drops when it takes the run back. */
  firstReserved: NodeId | null;
  /** Runs of steps one undo takes back, made in this run (a batch, a composite). */
  groups: StepGroup[];
  /** model_place moved it in model space. */
  posed: boolean;
  /** object_place moved it on the plate. */
  placed: boolean;
  /** A join took it into another part (keepTool false): it leaves the plate. */
  consumed: boolean;
  /** A made part starts with "Don't print" on: asked for, or usually bought (`src/bought-part.ts`), as `solid_new` over MCP. */
  dontPrint?: boolean;
  /** A made part's display colour, `#rrggbb` (`model_place {colour}`, `s.colour`); the window stores it on the plate object. */
  color?: string;
  /** Light emitted by this part in raytraced views (`s.glow`). */
  glow?: number;
  /** What a made part is of (`object_place {material}`, `s.material`); the window stores it on the plate object. */
  material?: PartMaterial;
  look?: PartLook;
  /** The part and step a split or a split to print cut it off at. */
  cut?: { key: string; node: NodeId; index?: number };
}

/** A part the app holds, as a run holds it from its shown step. */
function runPartOf(part: Omit<AppRecipePart, "solid"> & { solid: SolidView | null }, origin: RunPart["origin"]): RunPart {
  return {
    id: part.id,
    name: part.name ?? part.id,
    origin,
    tree: part.tree,
    solid: part.solid,
    body: null,
    modelPose: part.modelPose ?? part.pose,
    ...(part.modelPose && part.pose !== part.modelPose && isIdentityPose(part.pose) ? { frame: "part" as const } : {}),
    workplane: part.workplane,
    place: part.place ? { ...part.place, offset: { ...part.place.offset }, orient: [...part.place.orient] as Mat3 } : IDENTITY_PLACE(),
    start: part.tree.current,
    firstReserved: null,
    groups: [],
    posed: false,
    placed: false,
    consumed: false,
  };
}

const IDENTITY_PLACE = (): PlatePlace => ({ source: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), orient: [...ID_MATRIX] as Mat3, scale: 1, centered: true, offset: { x: 0, y: 0, z: 0 } });

const NAME_LIMIT = 120;

/** The steps a run added to a part, oldest first: those after its start on the way to its shown step (all of a made part's). */
export function runSteps(part: RunPart): NodeId[] {
  const path = pathTo(part.tree, part.tree.current);
  if (part.origin !== "given") return path;
  const at = path.indexOf(part.start);
  return at < 0 ? [] : path.slice(at + 1);
}

/** The app's answers for one run. */
export class AppRecipeCalls {
  /** The run's own notes (`log`), as the MCP keeps them: `line N: text`. */
  readonly notes: string[] = [];
  private readonly parts = new Map<string, RunPart>();
  private readonly order: string[] = [];
  private readonly givenId: string | null;
  private selected: string | null;
  private readonly engine: AppEngine;
  private readonly env: AppRunEnv;
  private seq = 0;
  /** Ops a model_probe found to fit, by part and step: what a model_apply without probe: true may apply. */
  private readonly probed = new Set<string>();

  constructor(part: AppRecipePart | null, engine: AppEngine, env: AppRunEnv) {
    this.engine = engine;
    this.env = env;
    this.givenId = part?.id ?? null;
    this.selected = this.givenId;
    if (part) this.add(runPartOf(part, "given"));
  }

  /** The values the run was given: what a `pick` resolves (API 1.2). */
  params: Record<string, unknown> = {};

  /** --- API 1.27. The code the run built, for its `//! footprint:` and `//! kicad:` lines (`footprint`). */
  source = "";
  footprintName?: string;

  /**
   * --- API 1.16. Runs a kept plugin inside this run (`./app-nested.ts`), set by the window's run; without it a recipe's
   * `plugin_run` is refused with a sentence.
   */
  onPluginRun: ((args: Body) => Promise<RecipeReply>) | null = null;

  /**
   * --- API 1.16. The parts a nested plugin run made (`child`), taken in as this run's own: placed, changed, kept or taken
   * back with the rest. Its notes come along, under the plugin's id.
   */
  adopt(child: AppRecipeCalls, id: string): void {
    for (const row of child.all) if (row.origin !== "given") this.add(row);
    for (const note of child.notes) if (this.notes.length < 200) this.notes.push(`${id}: ${note}`);
    // The assemblies it built come with its parts; an id this run already has is renewed.
    for (const row of child.assemblies) this.assemblies.push(this.assemblies.some((own) => own.id === row.id) ? { ...row, id: freshAssemblyId([...this.assemblies, ...child.assemblies]) } : row);
  }

  /**
   * --- docs/plan-plugin-recipes.md, section 6. The assemblies this run built of its own parts (`model_place {to}`,
   * joints, Couple gears, couplings): the caller keeps them with the parts, in the same undo step.
   */
  assemblies: Assembly[] = [];
  /** What each given face or outline resolved to, for the step's stamp in its place. */
  readonly picked: Record<string, unknown> = {};

  /** Every part of the run, in the order it was given or made. */
  get all(): RunPart[] {
    return this.order.map((id) => this.parts.get(id)!);
  }

  /** The part the run was given, as it stands now. */
  get given(): RunPart | null {
    return this.givenId ? this.parts.get(this.givenId) ?? null : null;
  }

  /** A part by id. */
  part(id: string): RunPart | undefined {
    return this.parts.get(id);
  }

  /** The handler the shared host calls (`runRecipe`): through the run's queue once `useQueue` set one. */
  readonly call: RecipeCall = async (site) => {
    const named = withPartsNamed(site.args, this.own);
    if ("reason" in named) return { ok: false, error: named.reason };
    if (named.args !== site.args) site = { ...site, args: named.args };
    const why = this.env.keepOrigin === false ? newOriginRefusal(site.tool, site.args, ORIGIN_REFUSAL_RECIPE) : null;
    if (why) return { ok: false, error: why };
    // docs/plan-kicad-parts.md section 9 (5.7): a profile point [u, v, r] rounds its corner, sent as loops.
    const rounded = roundedCornersAsLoops(site.tool, site.args);
    if ("reason" in rounded) return { ok: false, error: rounded.reason };
    if (rounded.made.length) site = { ...site, args: rounded.args as typeof site.args };
    return this.queue ? this.queue.call(site, (s) => this.answer(s)) : this.answer(site);
  };

  /** --- docs/plan-native-recipes.md 7.1. The run's queue of booleans, as the MCP session keeps one. */
  queue: RecipeQueue | null = null;
  private readonly bakedOps = new WeakMap<object, Baked>();

  /**
   * Queues booleans for this run: `unread` are the built text's `s.apply` calls whose reply the recipe does not read,
   * as lust marked them (`unreadKeys(built.unread)`; null when it gave none); `silent` is off for a run built again
   * one by one.
   */
  useQueue(unread: ReadonlySet<string> | null, silent: boolean, timeLimitS: number, signal?: AbortSignal): RecipeQueue {
    this.queue = new RecipeQueue({
      tool: async (object, op) => {
        const p = this.addressable(object);
        if (!p || !p.solid || !queueableOp(op)) return null;
        const baked = this.bake(p, structuredClone(op));
        if ("reason" in baked) return null;
        const kind = (baked.op as { op?: unknown }).op;
        if (kind !== "fuse" && kind !== "cut") return null;
        // Stateless, as native geometry is: it names no tree, so an engine without it answers an error and the op is
        // built in its place.
        let reply: Body;
        try {
          reply = await this.engine.open({ call: "toolBox", op: baked.op });
        } catch {
          return null;
        }
        const min = reply.min as Box["min"] | undefined;
        const max = reply.max as Box["max"] | undefined;
        if (!Array.isArray(min) || !Array.isArray(max)) return null;
        this.bakedOps.set(op, baked);
        return { kind, box: { min, max }, merge: (baked.op as { merge?: unknown }).merge === true };
      },
      partBox: (object) => this.parts.get(object)?.solid?.bounds ?? null,
      build: async (object, ops, groups) => {
        const p = this.addressable(object);
        if (!p) return { ok: false, reason: `${object} is not a part of this run.` };
        return this.applyQueued(p, () => this.queue?.stopped() ?? null, ops.map((q) => ({ op: this.bakedOps.get(q.op)!.op, label: typeof q.op.label === "string" ? q.op.label : undefined, ...(q.tool ? { box: q.tool.box } : {}) })), groups);
      },
      applyOne: (site) => this.answer(site),
      nameOf: (object) => this.parts.get(object)?.name,
      frameOf: (object) => typedFrameOf(this.parts.get(object), this.assemblies),
    }, unread, { source: this.source, silent, timeLimitS, selected: () => this.selected, signal });
    return this.queue;
  }

  /** The run's queue of booleans, built and stored by the runner the MCP session's queue uses. */
  private applyQueued(p: RunPart, stopped: () => string | null, ops: { op: ModelOp; label?: string; box?: Box }[], groups: number[][]): Promise<QueueResult> {
    const { key } = p.tree;
    const show = async (node: NodeId) => {
      const reply = await this.engine.tree(key, node, gotoRequest(key, node, this.env.chordMm));
      return typeof reply.error === "string" && reply.error ? null : reply;
    };
    return runQueue({
      ...this.stepsPort(p),
      takeBack: async (to, first) => void (await this.back(p, to, first)),
      unmeshed: () => p.solid?.positions.length === 0,
      meshAt: async (bare, node) => {
        const shown = await show(bare);
        return (await show(node)) && shown ? solidView(shown) : null;
      },
      reserve: (count) => Array.from({ length: count }, () => this.reserve(p)),
      unfold: async (from, last, nodes) => {
        const reply = await this.engine.tree(key, p.tree.current, { call: "unfold", key, from, last, nodes });
        return typeof reply.error === "string" && reply.error ? { code: "kernel-refused", reason: plainModelError(reply.error) } : null;
      },
      rechain: (from, added, rows) => {
        const tip = rows[rows.length - 1]!;
        tip.fingerprint = p.solid?.fingerprint ?? null;
        p.tree = rechained(p.tree, from, added, rows);
        if (p.solid) p.solid = { ...p.solid, id: tip.id };
        if (p.body) p.body = { ...p.body, id: tip.id };
      },
    }, ops, groups, stopped);
  }

  private add(part: RunPart): RunPart {
    this.parts.set(part.id, part);
    if (!this.order.includes(part.id)) this.order.push(part.id);
    return part;
  }

  /** The parts a call may name, by id or by name. */
  readonly own: RunParts = {
    has: (id) => this.addressable(id) !== null,
    all: () => this.all.filter((part) => this.addressable(part.id)),
  };

  /** A part a call may name: the one given, or one the run made (D11.1). Halves and pieces are the MCP's too. */
  private addressable(id: string): RunPart | null {
    const part = this.parts.get(id);
    return part && (part.origin === "given" || part.origin === "made") && !part.consumed ? part : null;
  }

  private async answer(site: RecipeCallSite): Promise<RecipeReply> {
    const args = site.args;
    if (site.tool === "native_geometry") {
      const result = await this.engine.open({ call: "nativeGeometry", args });
      return Array.isArray(result) ? { ok: true, result } : { ok: false, error: "Native geometry is unavailable." };
    }
    if (site.tool === "checkpoint") return { ok: false, error: "Resumable checkpoints are available over MCP. Run this recipe over MCP to keep completed work." };
    if (site.tool === "plugin_run") return this.onPluginRun ? this.onPluginRun(args) : { ok: false, error: "This run cannot run other plugins. Run it from the Plugins panel, or over MCP." };
    // Meshing once at the end is a speed choice over MCP; the window meshes each step as it always did, and the part is the same.
    if (site.tool === "mesh_at_end") return { ok: true, result: { ok: true } };
    if (site.tool === "log") {
      if (this.notes.length < 200) this.notes.push(`line ${site.line}: ${String(args.message ?? args.text ?? "").slice(0, 400)}`);
      return { ok: true, result: { ok: true } };
    }
    if (site.tool === "pick") {
      const on = typeof args.object === "string" ? args.object : undefined;
      if (args.kind === "face" && on !== undefined && !this.addressable(on)) return { ok: false, error: `A recipe can change only the part it was given and the parts it made; ${on} is neither. Pass it as object to run on it.` };
      return answerPick(args, this.params, this.pickReads(), this.picked);
    }
    // --- API 1.3: the letters of a text as a flat outline. The engine's stateless layout is asked as any request is.
    if (site.tool === "text_outline") return answerTextOutline(args, (request) => this.engine.open(request));
    if (site.tool === "data") {
      const name = typeof args.name === "string" ? args.name : "";
      // The step's kept data, then the data the plugin carries; the workspace's files are the MCP's alone.
      const kept = this.env.data?.[name] ?? this.env.carried?.[name];
      if (!kept) return { ok: false, error: this.env.carried ? dataMissingInApp(name) : `No recipe data named ${name || "(no name)"} is kept with this step. Rebuild it over MCP (recipe_run {object, params}), where the workspace's file is read.` };
      return { ok: true, result: kept.value };
    }
    // --- API 1.27. The footprint the run is for, in the order MCP follows (`./footprint.ts`). The window reads no
    // workspace file, so a named file is refused with a sentence; typed pads (a pads param) are answered here.
    if (site.tool === "footprint") {
      const from = footprintSource(this.source, this.params, args.path);
      if (from.from === "none") return { ok: false, error: FOOTPRINT_NONE };
      if (from.from !== "pads" && from.from !== "embedded") return { ok: false, error: FOOTPRINT_FILE_IN_APP };
      const pads = from.from === "embedded" ? await embeddedFootprint(from.text) : padsFootprint(from.pads, from.kind);
      if ("reason" in pads) return { ok: false, error: pads.reason };
      this.footprintName ??= pads.name;
      return { ok: true, result: pads };
    }
    let value: Body;
    if (site.tool === "solid_new") value = await this.solidNew(args);
    else {
      const target = typeof args.object === "string" ? args.object : this.selected ?? "";
      // Placing changes no history step, so a run places only the parts it made, relative to each other or the bed; and
      // assembles, joints and couples only those (docs/plan-plugin-recipes.md, section 6), as over MCP.
      const many = site.tool === "model_place" && Array.isArray(args.objects);
      if (site.tool === "model_place" || site.tool === "object_place") {
        const why = placementRefusal(site.tool, [...(many ? (args.objects as unknown[]) : [target]), ...placementOthers(args)], (id) => this.parts.get(id)?.origin === "made");
        if (why) return { ok: false, error: why };
      }
      if (many) value = this.written(placeManyEdit(this.assemblyWorld(), args));
      else {
        // --- O8 (D11.1). A recipe touches only the part it was given and the parts it made.
        const part = this.addressable(target);
        if (!part) return { ok: false, error: `A recipe can change only the part it was given and the parts it made; ${target || "(no part)"} is neither. Pass it as object to run on it.` };
        value = await this.partCall(part, site.tool, args);
      }
    }
    if (value.ok === false) {
      const { ok: _ok, reason, ...extra } = value;
      const failedStep = (extra as { failed?: { reason?: unknown } }).failed?.reason;
      return { ok: false, error: typeof reason === "string" ? reason : typeof failedStep === "string" ? failedStep : `${site.tool} was refused.`, extra };
    }
    return { ok: true, result: value };
  }

  /** A part a pick reads: one of the run's, or another on the plate the person named (read only). */
  private readable(id: string): RunPart | null {
    const own = this.parts.get(id);
    if (own) return own;
    let other = this.others.get(id);
    if (!other) {
      const found = this.env.otherPart?.(id);
      if (!found) return null;
      other = runPartOf({ ...found, solid: null }, "half");
      this.others.set(id, other);
    }
    return other;
  }

  /** Parts a pick read that are not the run's, at their shown steps. */
  private readonly others = new Map<string, RunPart>();

  /** A part's shown solid for a pick: another part's is read from the engine once. */
  private async solidFor(p: RunPart): Promise<SolidView | null> {
    if (p.solid) return p.solid;
    const reply = await this.engine.tree(p.tree.key, p.tree.current, gotoRequest(p.tree.key, p.tree.current, this.env.chordMm));
    p.solid = typeof reply.error === "string" && reply.error ? null : solidView(reply);
    return p.solid;
  }

  /** --- API 1.2. What a pick reads, through this run's own answers. */
  private pickReads(): PickReads {
    return {
      faces: async (id) => {
        const p = this.readable(id);
        if (!p) return { reason: `${id} is not a part on the plate.` };
        return (await this.solidFor(p)) ?? { reason: "This solid could not be read." };
      },
      section: async (id, args) => {
        const p = this.readable(id);
        if (p) await this.solidFor(p);
        return p?.solid ? this.section(p, args) : { ok: false, reason: `${id} is not a part on the plate.` };
      },
      pose: (id) => {
        const p = this.readable(id);
        return p ? this.typed(p) : IDENTITY_POSE;
      },
      sketch: (id, step) => {
        const p = this.readable(id);
        return p ? sketchOutline(p.tree, step, this.typed(p)) : { reason: `${id} is not a part on the plate.` };
      },
      data: async (name) => {
        const kept = this.env.data?.[name];
        return kept ? { value: kept.value } : { reason: `No recipe data named ${name} is kept with this step. Pick a sketch or a face's outline instead.` };
      },
    };
  }

  private async partCall(p: RunPart, tool: string, args: Body): Promise<Body> {
    switch (tool) {
      // --- API 1.4. Reads answer in the frame ops are typed in, as the MCP session's do: a point read is where a cut at it lands.
      case "model_describe": {
        const solid = this.need(p);
        const exact = await this.exactOf(p);
        return describeReply(exact === undefined ? solid : { ...solid, exactVolumeMm3: exact }, args, p.frame ?? "model", {}, this.typed(p));
      }
      case "faces_find": return facesReply(this.need(p), args, this.expand(p), this.typed(p), p.frame ?? "model");
      case "edges_find": return edgesReply(this.need(p), args, (filter) => onFaceIndex(filter, this.bakeContext(p)), this.typed(p), p.frame ?? "model");
      case "surface_at": return { ...surfaceAt(typedView(this.need(p), this.typed(p)), args), frame: p.frame ?? "model" };
      case "section": return this.section(p, args);
      case "model_probe": return this.probeTool(p, args);
      case "model_apply": return this.applyTool(p, args);
      case "model_apply_batch": return this.applyBatch(p, args);
      case "model_check": return this.check(p, args);
      case "measure": return this.measure(p, args);
      case "model_history": return historyReply(p.tree, args);
      case "model_place": return this.modelPlace(p, args);
      case "object_place": return this.objectPlace(p, args);
      default: return { ok: false, reason: `${tool} is not a recipe call.` };
    }
  }

  /** The shown solid; every part of a run has one once it opened. */
  private need(p: RunPart): SolidView {
    return p.solid as SolidView;
  }

  // --- New parts and where they stand. ---

  private async solidNew(args: Body): Promise<Body> {
    if (args.coupon !== undefined) return { ok: false, reason: "A fit coupon makes its plate and pins as parts of their own, which a plugin run in the app cannot place yet. Run it over MCP." };
    if (args.colour !== undefined && !readPartColour(args.colour)) return { ok: false, reason: COLOUR_REFUSAL };
    if (args.feature && typeof args.feature === "object") {
      const { feature, ...rest } = args as Body & { feature: Body };
      const refused = firstFeatureRefusal(args);
      if (refused) return { ok: false, reason: refused.reason };
      const first = firstPrimitive(feature);
      if (first) return "reason" in first ? { ok: false, reason: first.reason } : this.solidNew({ ...rest, ...first, label: feature.label });
      const baked = firstOp(feature);
      if ("reason" in baked) return { ok: false, reason: baked.reason };
      return this.firstPart(args, { kind: "feature", op: baked.op }, baked.op.kind, featureObjectName(this.all.map((row) => row.name), baked.op.kind), false);
    }
    // A gear: the gear op's fields, its base on Z = 0, centred on its axis, as the MCP session makes one. Before 6.8.0
    // the window read the gear's fields as a box's.
    const gear = args.gear && typeof args.gear === "object" ? (args.gear as Body) : null;
    if (gear && args.primitive !== undefined) return { ok: false, reason: "Give a primitive or a gear, not both." };
    const refusedTurn = sphereTurnRefusal(gear ? "gear" : args.primitive, args.turn);
    if (refusedTurn) return { ok: false, reason: refusedTurn };
    const turn = askedTurn(args.turn) ?? [0, 0, 0];
    const { centre: _centre, ...sizes } = args, centre = askedCentre(args.centre);
    const typed = gear ? primitiveFrom({ ...gear, primitive: "gear", origin: [0, 0, 0], turn }, "gear") : primitiveFrom(sizes);
    if ("reason" in typed) return { ok: false, reason: typed.reason };
    const gearWhy = gear ? gearRefusal(gearOf(typed)!, typed.height) : null;
    if (gearWhy) return { ok: false, reason: gearWhy };
    return this.firstPart(args, { kind: "primitive", solid: solidNewRoot(typed, centre) }, typed.primitive, typed.primitive, usuallyBought(typed));
  }

  /** The part a run starts with `root`, opened in the engine. */
  private async firstPart(args: Body, root: Extract<ModelRoot, { kind: "primitive" | "feature" }>, kind: string, plainName: string, bought: boolean): Promise<Body> {
    this.seq += 1;
    const named = this.env.newPart?.() ?? { id: `run_${this.seq}`, key: `run-${Date.now().toString(36)}-${this.seq}` };
    const reply = await this.engine.open(root.kind === "feature" ? openRequest(named.key, root, this.env.chordMm) : { ...newSolidRequest(named.key, root.solid, this.env.chordMm), primitive: root.solid });
    const error = typeof reply.error === "string" ? reply.error : "";
    if (error) return { ok: false, reason: plainModelError(error, "create") };
    const solid = solidView(reply);
    const name = typeof args.name === "string" && args.name.trim() ? args.name.trim().slice(0, NAME_LIMIT) : plainName;
    this.add({
      id: named.id,
      name,
      origin: "made",
      tree: newTree(named.key, root, firstLabel(args.feature ?? args, root.kind === "feature" ? name : kind), null, args.description),
      solid,
      body: reply,
      modelPose: IDENTITY_POSE,
      workplane: GLOBAL_WORKPLANE,
      place: IDENTITY_PLACE(),
      start: 0,
      firstReserved: null,
      groups: [],
      posed: false,
      placed: false,
      consumed: false,
      dontPrint: typeof args.dontPrint === "boolean" ? args.dontPrint : bought,
      ...(readPartColour(args.colour) ? { color: readPartColour(args.colour)! } : {}),
    });
    this.selected = named.id;
    return { ok: true, object: named.id, fingerprint: solid?.fingerprint ?? null, bounds: solid?.bounds ?? null, frame: "part" };
  }

  /**
   * model_place, answered by the host-neutral assembly edit (`../assembly-edit.ts`) over this run's own parts: a pose
   * in model space, or a place in an assembly, a joint, a turn with its train, Couple gears, a declared coupling. The
   * run keeps the assemblies; the window adds them with the parts, in the same undo step.
   */
  private modelPlace(p: RunPart, input: Body): Body {
    if (input.until !== undefined) return { ok: false, reason: "until asks the kernel where parts touch, which a plugin run in the app does not do yet. Give the angle or travel, or run the plugin over MCP." };
    // Apply appearance only once any move in the same call has succeeded.
    const { colour, glow, ...rest } = input;
    const color = colour === undefined ? undefined : readPartColour(colour);
    if (color === null && colour !== null) return { ok: false, reason: COLOUR_REFUSAL };
    if (glow !== undefined && !isGlow(glow)) return { ok: false, reason: GLOW_REFUSAL };
    const move = Object.keys(rest).some((key) => key !== "object" && key !== "reply" && key !== "compact" && rest[key] !== undefined);
    const reply = move || (colour === undefined && glow === undefined)
      ? this.written(placeEdit(this.assemblyWorld(), { id: p.id, name: p.name, modelPose: p.modelPose, ...(p.frame ? { frame: p.frame } : {}), tree: p.tree }, rest))
      : { ok: true, object: p.id };
    if (reply.ok === false) return reply;
    if (color) p.color = color;
    else if (color === null) delete p.color;
    if (glow) p.glow = glow;
    else if (glow === 0) delete p.glow;
    return { ...reply, ...(color !== undefined ? { colour: color } : {}), ...(glow !== undefined ? { glow } : {}) };
  }

  /** What an assembly edit reads of this run: its made parts, as they stand now, and the run's assemblies. */
  private assemblyWorld(): AssemblyWorld {
    const parts = this.all.filter((row) => row.origin === "made" && !row.consumed);
    return {
      assemblies: this.assemblies,
      parts: parts.map((row) => ({ id: row.id, name: row.name, modelPose: row.modelPose, ...(row.frame ? { frame: row.frame } : {}), tree: row.tree })),
      params: this.env.params ?? {},
      // A seated spring's box is its mesh at the length it stands at (src/pose-springs.ts seatedSpringLength), as MCP's.
      box: (id, pose, springLength) => {
        const part = this.parts.get(id);
        const mesh = springLength !== null ? seatedSpringMesh(part?.tree, springLength) : null;
        return assembledBox(mesh ?? part?.solid?.positions, pose);
      },
      centre: (id) => {
        const positions = this.parts.get(id)?.solid?.positions;
        if (!positions || positions.length < 3) return undefined;
        const box = boundsOf(positions);
        return [(box.min[0]! + box.max[0]!) / 2, (box.min[1]! + box.max[1]!) / 2, (box.min[2]! + box.max[2]!) / 2];
      },
    };
  }

  /** An assembly edit written to the run: its assemblies, and each part's pose and frame. Its reply, or its refusal. */
  private written(edit: AssemblyEdit | AssemblyRefusal): Body {
    if (!edit.ok) return { ok: false, reason: edit.reason };
    if (edit.assemblies) this.assemblies = edit.assemblies;
    for (const [id, frame] of edit.frames) {
      const part = this.parts.get(id);
      if (!part) continue;
      if (frame === "part") part.frame = "part";
      else delete part.frame;
    }
    for (const [id, pose] of edit.poses) {
      const part = this.parts.get(id);
      if (!part) continue;
      part.modelPose = pose;
      part.posed = true;
    }
    return edit.reply;
  }

  private objectPlace(p: RunPart, input: Body): Body {
    // What it is made of, as MCP's object_place {material} sets it. Alone it moves nothing.
    if (input.material !== undefined) {
      const asked = askedChoice(input.material);
      if ("reason" in asked) return { ok: false, reason: asked.reason };
      delete p.material;
      delete p.look;
      Object.assign(p, withChoice({}, asked.choice));
      const { object: _object, material: _material, ...others } = input;
      const said = { material: materialWord(p) || FILAMENT };
      if (Object.keys(others).length === 0) return { ok: true, object: p.id, ...said };
      const placed = this.objectPlace(p, { object: input.object, ...others });
      return placed.ok === false ? placed : { ...placed, ...said };
    }
    const printer = this.env.printer;
    if (!printer) return { ok: false, reason: "object_place needs the plate's printer." };
    p.placed = true;
    return placeOnPlate(p.place, input, {
      bedMm: printer.bedMm,
      ...(p.solid ? { faces: p.solid.faces } : {}),
      boundsOf: (id) => {
        const other = this.parts.get(id);
        return other && other !== p ? placedBounds(other.place, printer.bedMm) : null;
      },
    });
  }

  // --- Reading a part. ---

  /** The exact volume, read only when a reply quotes it as a number. */
  private async exactOf(p: RunPart): Promise<number | undefined> {
    const body = await this.engine.tree(p.tree.key, p.tree.current, { call: "exactVolume", key: p.tree.key, node: p.tree.current });
    return exactFrom(body);
  }

  private async check(p: RunPart, input: Body): Promise<Body> {
    if (input.interference === true) return { ok: false, reason: "An interference check reads every part on the plate, which a plugin run in the app does not see. Run it over MCP." };
    const printer = this.env.printer;
    if (!printer) return { ok: false, reason: "model_check needs the plate's printer." };
    if (!p.solid || p.solid.positions.length < 9) return { ok: false, reason: "This solid could not be read." };
    const checked = checkReply(p.solid.positions, p.place.orient, p.place.scale, { name: printer.name, bedMm: printer.bedMm, nozzleMm: printer.nozzleMm, belt: printer.belt }, input, p.solid.triangles);
    const exact = await this.exactOf(p);
    return typeof exact === "number" ? { ...checked, volumeMm3: exact } : checked;
  }

  private measure(p: RunPart, input: Body): Promise<Body> {
    return measureReply(p.solid, this.typedPlane(p), input, (faceA, faceB) => this.engine.tree(p.tree.key, p.tree.current, { call: "distance", key: p.tree.key, node: p.tree.current, aKind: "face", aIndex: faceA, bKind: "face", bIndex: faceB }), p.frame === "part" ? "part" : "model");
  }

  private async section(p: RunPart, args: Body): Promise<Body> {
    if (typeof args.saveAs === "string") return { ok: false, reason: "A recipe reads section's answer directly; saveAs is for a call from the chat." };
    const cuts = args.face === undefined ? cutPlanes(args) : null;
    if (cuts && "reason" in cuts) return { ok: false, reason: cuts.reason };
    if (args.face !== undefined && ["planes", "fan", "levels"].some((key) => args[key] !== undefined)) return { ok: false, reason: "Give a face or planes, not both." };
    const chordMm = typeof args.chordMm === "number" ? args.chordMm : 0.05;
    const node = p.tree.current;
    const cut = await solidSections(args, chordMm, cuts, this.typed(p), this.expand(p), (request) => this.engine.tree(p.tree.key, node, { ...request, key: p.tree.key, node }));
    if ("reason" in cut) return { ok: false, reason: cut.reason };
    const points = cut.sections.reduce((sum, section) => sum + pointsIn(section), 0);
    if (points > MAX_SECTION_POINTS) return { ok: false, reason: `This answer would hold ${points} points, over ${MAX_SECTION_POINTS}. Cut fewer planes, pass resample, or a larger chordMm.` };
    return { ok: true, object: p.id, frame: p.frame === "part" ? "part" : "model", ...cut.extra, sections: cut.sections };
  }

  // --- Frames and baking. ---

  private typed(p: RunPart): Affine {
    return typedPoseOf(p);
  }

  private typedPlane(p: RunPart): Workplane {
    return typedPlaneOf(p.workplane, this.typed(p));
  }

  private expand(p: RunPart) {
    return partExpandContext(p.solid, this.typed(p), p.workplane);
  }

  private bakeContext(p: RunPart): BakeContext {
    const printer = this.env.printer;
    return {
      pose: this.typed(p),
      solid: p.solid,
      plane: this.typedPlane(p),
      expand: () => this.expand(p),
      nodeOf: (value) => this.nodeOf(p, value),
      hasNode: (id) => p.tree.nodes.has(id),
      // --- docs/plan-kicad-parts.md D7. Set origin is refused on a part this run has put in an assembly, as over MCP.
      member: this.assemblies.some((row) => row.members.some((member) => member.object === p.id)),
      join: (spec) => {
        const id = String(spec.toolObject ?? "");
        const tool = this.addressable(id);
        if (!tool || tool === p) return { reason: `A recipe joins only parts it made; ${id || "(no part)"} is not one.` };
        const op = joinOp(spec.op === "fuse" || spec.op === "common" ? spec.op : "cut", { object: tool.id, key: tool.tree.key, node: tool.tree.current, name: tool.name }, p.modelPose, tool.modelPose, spec.keepTool === true);
        return { op, typed: { kind: "join", toolObject: tool.id, keepTool: spec.keepTool === true } };
      },
      ...(this.env.partition ? { partition: (spec: Record<string, unknown>) => this.env.partition!(spec, p) } : {}),
      ...(printer ? { transition: (spec: Record<string, unknown>) => bakeTransition(spec, this.bakeContext(p), { supportAngle: this.env.supportAngle ?? 45, nozzleMm: printer.nozzleMm, printer: { id: printer.id, belt: printer.belt }, orient: p.place.orient }) } : {}),
    };
  }

  /** A step by its handle (`node_4`) or its label, as the session reads one. */
  private nodeOf(p: RunPart, value: unknown): number | null {
    const parsed = parseNode(value);
    if (parsed !== null || typeof value !== "string") return parsed;
    const wanted = value.trim().toLowerCase();
    const rows = [...p.tree.nodes.values()].filter((node) => node.label.toLowerCase() === wanted);
    return rows.length > 0 ? rows[rows.length - 1]!.id : null;
  }

  /** The runs one undo takes back, by label: the run's own groups, and each stamped plugin run as `recipe <name>`. */
  private stepGroups(p: RunPart): StepGroup[] {
    const runs = [...p.tree.nodes.values()].flatMap((node) => {
      const run = node.run && node.run.k === node.run.n ? runEndingAt(p.tree, node.id) : null;
      return run && run.before !== null ? [{ start: run.before, end: run.last, label: `recipe ${run.stamp?.plugin ?? "run"}` }] : [];
    });
    return [...p.groups, ...runs];
  }

  /** Anchors resolved on the part as the session resolves them: `part` is its box, a label the box of its steps' tools. */
  private anchored(p: RunPart, raw: Body): { op: Body } | { reason: string } {
    if (!hasAnchor(raw)) return { op: raw };
    const plane = this.typedPlane(p);
    const pose = this.typed(p);
    try {
      return { op: resolveAnchors(raw, (label) => labelBox(p.tree, (p.solid?.bounds as Box | undefined) ?? null, label, this.stepGroups(p), (q) => typedPointIn(plane, applyPose(pose, q)))) as Body };
    } catch (err) {
      if (err instanceof AnchorError) return { reason: err.message };
      throw err;
    }
  }

  /** --- D28. A feature typed with a face selector is stored with the face it found, as the session stores it. */
  private withFaceIndex(p: RunPart, raw: Body): Body {
    if (!isFeatureTool(raw.kind) || raw.face === undefined || raw.faceIndex !== undefined || !raw.face || typeof raw.face !== "object") return raw;
    const index = this.expand(p).faceBy(raw.face as Body);
    if (typeof index !== "number") return raw;
    const { face: _face, ...rest } = raw;
    return { ...rest, faceIndex: index };
  }

  private bake(p: RunPart, raw: unknown): Baked | { reason: string } {
    return bakeOp(raw, this.bakeContext(p));
  }

  // --- Probing and applying. ---

  /** The kernel's check of a baked op on the shown step, worded as model_probe words it. */
  private async probeBaked(p: RunPart, baked: Baked, measure: boolean, composite = false): Promise<Body> {
    const answer = (body: Body) => probeEcho(baked, body);
    const op = baked.op;
    if (op.kind === "scale") return answer({ ok: true, reason: "This scale fits." });
    if (op.kind === "setOrigin") return answer({ ok: true, reason: SET_ORIGIN_FITS });
    if (op.kind === "root") return answer({ ok: true, reason: "This solid can be rebuilt from these sizes." });
    if (op.kind === "split") {
      const note = splitCheck(p.solid, op);
      return answer(note.bad ? { ok: false, reason: note.text } : { ok: true, reason: note.text });
    }
    if (op.kind === "partition") return answer(await this.probePartition(p, op, baked.notes ?? []));
    const missed = p.solid ? disjointRefusal(p.solid.bounds, op, this.typed(p)) : null;
    if (missed) return answer({ ok: false, reason: `${missed.reason}${frameWhere(p.modelPose, p.frame)}`, note: missed.note, missed: true, frame: p.frame ?? "model", ...(missed.gapMm > 0 ? { gapMm: missed.gapMm } : {}) });
    const blend = (op.kind === "fillet" || op.kind === "chamfer" || op.kind === "transition") && op.edges.length > 1;
    const preview = measure || blend ? this.env.chordMm : undefined;
    const reply = await this.engine.tree(p.tree.key, p.tree.current, probeRequest(p.tree.key, p.tree.current, op, preview));
    if (typeof reply.error === "string" && reply.error) return answer({ ok: false, reason: stepRefusal(reply.error, op.kind) });
    const verdict = probeVerdict(op, reply, this.typed(p), composite);
    if (verdict.ok === false) return answer(verdict.body);
    return answer({ ok: true, reason: verdict.text, ...(verdict.firstFaces ? { firstFaces: verdict.firstFaces } : {}), ...(verdict.settled ? { settled: verdict.settled } : {}) });
  }

  /** The kernel cuts a copy: every piece's volume and box in model space. The solid does not change. */
  private async probePartition(p: RunPart, op: PartitionModelOp, planned: readonly string[]): Promise<Body> {
    const reply = await this.engine.tree(p.tree.key, p.tree.current, probeRequest(p.tree.key, p.tree.current, op));
    if (reply.ok !== true) return { ok: false, reason: plainModelError(typeof reply.error === "string" ? reply.error : "This does not fit.") };
    const parts = Array.isArray(reply.parts) ? (reply.parts as { volumeMm3?: unknown; min?: unknown; max?: unknown }[]) : [];
    const pose = this.typed(p);
    const pieces = parts.map((part, index) => {
      const corners = Array.isArray(part.min) && Array.isArray(part.max) ? [part.min as number[], part.max as number[]] : null;
      const placed = corners ? boundsOf([0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) => applyPose(pose, [corners[k & 1]![0]!, corners[(k >> 1) & 1]![1]!, corners[(k >> 2) & 1]![2]!]))) : null;
      return { part: index + 1, volumeMm3: roundTo(Number(part.volumeMm3), 2), ...(placed ? { min: placed.min.map((v: number) => roundTo(v, 2)), max: placed.max.map((v: number) => roundTo(v, 2)) } : {}) };
    });
    return { ok: true, reason: `This cut makes ${parts.length} pieces.`, parts: parts.length, pieces, ...(planned.length ? { notes: [...planned] } : {}) };
  }

  /** model_probe: a plain op, checked on the shown step with what it would change. */
  private async probeTool(p: RunPart, args: Body): Promise<Body> {
    if (args.plan === true) return { ok: false, reason: "The planners (plan: true) read the plate's printer library, which a plugin run in the app does not. Give the cut or the edges, or run the plugin over MCP." };
    const anchored = this.anchored(p, (args.op ?? {}) as Body);
    if ("reason" in anchored) return { ok: false, reason: anchored.reason };
    const probed = await this.probe(p, anchored.op, true);
    // A probe that fits lets a later model_apply of the same op go without probe: true, as the session's does.
    const baked = probed.ok === true ? this.bake(p, anchored.op) : null;
    if (baked && !("reason" in baked)) this.probed.add(`${p.id}#${probeKey(String(p.tree.current), baked.op)}`);
    return probed;
  }

  private async probe(p: RunPart, raw: Body, measure = false): Promise<Body> {
    if (isComposite(raw.kind)) return { ok: false, reason: "model_probe checks one step. Apply a pattern, mirror, pocket, boss, or texture with model_apply; it checks each step as it goes." };
    const baked = this.bake(p, raw);
    if ("reason" in baked) return { ok: false, reason: baked.reason };
    return this.engineToolMm(await this.probeBaked(p, baked, measure), baked.typed);
  }

  /** --- docs/plan-kicad-parts.md D8. A gear's or a part's `toolMm` from the engine's own box of the tool, as the session's. */
  private async engineToolMm(reply: Body, typed: Body): Promise<Body> {
    const op = "toolMm" in reply ? engineToolOp(typed) : null;
    if (!op) return reply;
    try {
      return withEngineToolMm(reply, await this.engine.open({ call: "toolBox", op }));
    } catch {
      return reply;
    }
  }

  /** A new step id on `p`, the first one the run took noted. */
  private reserve(p: RunPart): NodeId {
    const [reserved, node] = reserveId(p.tree);
    p.tree = reserved;
    p.firstReserved ??= node;
    return node;
  }

  /** The baked op applied on the shown step, a new step at the end of the part's branch, as the session applies one. */
  private async applyBaked(p: RunPart, baked: Baked, raw: unknown, unmeshed?: readonly Box[]): Promise<Body> {
    if (baked.op.kind === "partition") return this.applyPartition(p, baked.op, baked.typed);
    if (baked.op.kind === "split") {
      const note = splitCheck(p.solid, baked.op);
      if (note.bad) return { ok: false, reason: note.text };
    }
    const parent = p.tree.current;
    const node = this.reserve(p);
    const keep = baked.op.kind === "split" ? splitKeep(raw) : "both";
    const otherKey = baked.op.kind === "split" && keep === "both" ? this.pieceKey(p, node, "half") : undefined;
    // A queued group that is not the last of its flush asks for no mesh (`unmeshed`: its fuse tools' boxes, `applyQueued`).
    let reply = await this.engine.tree(p.tree.key, parent, { ...applyRequest(p.tree.key, parent, node, baked.op, this.env.chordMm, otherKey), ...(unmeshed ? { mesh: false } : {}) });
    if (typeof reply.error === "string" && reply.error) {
      // --- A9. The kernel's failedStep is the piece inside a group, counting from 1. ---
      const failedStep = Number.isInteger(reply.failedStep) ? { failedStep: reply.failedStep as number } : {};
      return { ok: false, reason: stepRefusal(reply.error, baked.op.kind), ...failedStep };
    }
    const stored = storedOp(baked.op, reply);
    const applied = reply;
    let lite: SolidView | null = null;
    if (unmeshed && reply.format === "lime-solid-lite") {
      lite = liteSolid(reply, p.solid, unmeshed);
      // No solid to grow a box from: the step is meshed after all (a goto of it), and read as any step is.
      if (!lite) reply = await this.engine.tree(p.tree.key, node, gotoRequest(p.tree.key, node, this.env.chordMm));
    }
    const after = lite ?? solidView(reply);
    p.tree = withChild(p.tree, parent, { id: node, op: stored, label: opLabel(stored), fingerprint: after?.fingerprint ?? null, ...(otherKey ? { piece: otherKey } : {}) });
    const prior = p.solid;
    const guarded = baked.op.kind === "group" ? null : stepGuard(baked.op, prior, after, this.typed(p));
    if (guarded || !after) {
      await this.back(p, parent, node);
      return { ok: false, ...(guarded ?? { reason: "The solid this step built could not be read." }) };
    }
    p.solid = after;
    // An unmeshed group shows nothing: the body stays the last meshed one until the flush's last group answers.
    if (!lite) p.body = reply;
    let toolLeftPlate: string | undefined;
    if (stored.kind === "join" && !stored.keepTool) {
      const tool = this.parts.get(stored.tool.object);
      if (tool) {
        tool.consumed = true;
        toolLeftPlate = tool.id;
      }
    }
    const other = otherKey ? this.keepOtherHalf(p, otherKey, applied.other, node) : undefined;
    const kept = baked.op.kind === "split" ? (keep === "both" ? "both" : keptSide(prior?.bounds, baked.op)) : undefined;
    const settled = settledPlace(applied, this.typed(p));
    return appliedReply(node, baked, applied, { ...(settled ? { settled } : {}), ...(other ? { other } : {}), ...(kept ? { kept } : {}), ...(toolLeftPlate ? { toolLeftPlate } : {}) });
  }

  private pieceKey(p: RunPart, node: NodeId, piece: number | "half" | "pins"): string {
    return this.env.pieceKey?.(p.id, node, piece) ?? `${p.tree.key}-${piece === "half" ? "split" : piece === "pins" ? "pins" : `part-${piece}`}-${node}`;
  }

  /** A split's other half: a part of its own, rooted at the split, in the part's place. */
  private keepOtherHalf(p: RunPart, key: string, other: unknown, node: NodeId): string | undefined {
    if (!other || typeof other !== "object") return undefined;
    const solid = solidView(other as Body);
    if (!solid) return undefined;
    this.seq += 1;
    const id = this.env.newPart?.().id ?? `run_${this.seq}`;
    this.add({
      ...this.copyPlace(p, solid),
      id,
      name: `${p.name} split`,
      origin: "half",
      tree: newTree(key, { kind: "piece", tree: p.tree.key, node }, "Split", solid.fingerprint),
      solid,
      body: other as Body,
      cut: { key: p.tree.key, node },
    });
    return id;
  }

  /** What a piece cut off `p` takes of it: its poses, workplane and place, with its own mesh to place from. */
  private copyPlace(p: RunPart, solid: SolidView): Pick<RunPart, "modelPose" | "frame" | "workplane" | "place" | "start" | "firstReserved" | "groups" | "posed" | "placed" | "consumed"> {
    return {
      modelPose: copyPose(p.modelPose),
      ...(p.frame ? { frame: p.frame } : {}),
      workplane: copyWorkplane(p.workplane),
      place: { source: Float32Array.from(solid.positions), orient: [...p.place.orient] as Mat3, scale: p.place.scale, centered: p.place.centered, offset: { ...p.place.offset } },
      start: 0,
      firstReserved: null,
      groups: [],
      posed: false,
      placed: false,
      consumed: false,
    };
  }

  /** A split to print: the part keeps its tree; every other piece (and the pins of its dowels) is a tree of its own. */
  private async applyPartition(p: RunPart, op: PartitionModelOp, typed: Body): Promise<Body> {
    const parent = p.tree.current;
    const node = this.reserve(p);
    const keys = Array.from({ length: clampPieces(op.maxPieces ?? 12) - 1 }, (_, at) => this.pieceKey(p, node, at + 2));
    const dowels = op.cuts.some((cut) => cut.connectors?.on && (cut.connectors.placed ?? []).some((row) => row.type === "dowel"));
    const pinsKey = dowels ? this.pieceKey(p, node, "pins") : null;
    const reply = await this.engine.tree(p.tree.key, parent, applyRequest(p.tree.key, parent, node, op, this.env.chordMm, null, keys, pinsKey));
    if (typeof reply.error === "string" && reply.error) return { ok: false, reason: plainModelError(reply.error) };
    const made: (string | null)[] = [];
    const ids: string[] = [];
    const listed = Array.isArray(reply.pieces) ? (reply.pieces as unknown[]) : [];
    listed.forEach((entry, at) => {
      const id = entry && typeof entry === "object" ? this.cutPiece(p, entry as Body, node, at + 2, "piece") : null;
      made.push(id ? String((entry as { key?: unknown }).key) : null);
      if (id) ids.push(id);
    });
    const pins = reply.pins && typeof reply.pins === "object" ? this.cutPiece(p, reply.pins as Body, node, 0, "pins") : null;
    const stored = reply.op && typeof reply.op === "object" && (reply.op as ModelOp).kind === "partition" ? (reply.op as PartitionModelOp) : op;
    const after = solidView(reply);
    p.tree = withChild(p.tree, parent, { id: node, op: stored, label: opLabel(stored, made.length + 1), fingerprint: after?.fingerprint ?? null, pieces: made, ...(pins ? { pins: this.parts.get(pins)!.tree.key } : {}) });
    if (after) {
      p.solid = after;
      p.body = reply;
    }
    return { ok: true, node: nodeHandle(node), parts: made.length + 1, pieces: ids, ...(pins ? { pins } : {}), stored: cleanOp(stored as unknown as Body), typed };
  }

  private cutPiece(p: RunPart, entry: Body, node: NodeId, index: number, origin: "piece" | "pins"): string | null {
    const solid = solidView(entry);
    const key = typeof entry.key === "string" ? entry.key : "";
    if (!solid || !key) return null;
    this.seq += 1;
    const id = this.env.newPart?.().id ?? `run_${this.seq}`;
    const root = origin === "pins" ? { kind: "piece" as const, tree: p.tree.key, node, pins: true as const } : { kind: "piece" as const, tree: p.tree.key, node, index };
    this.add({
      ...this.copyPlace(p, solid),
      id,
      name: origin === "pins" ? `${p.name} pins` : `${p.name} part ${index}`,
      origin,
      tree: newTree(key, root, origin === "pins" ? "Pins" : `Part ${index}`, solid.fingerprint),
      solid,
      body: entry,
      cut: { key: p.tree.key, node, ...(origin === "piece" ? { index } : {}) },
    });
    return id;
  }

  /** Back to `to` in the engine and the tree, with `node` and what grew under it gone. */
  private async back(p: RunPart, to: NodeId, node: NodeId): Promise<string | null> {
    const reply = await this.engine.tree(p.tree.key, to, gotoRequest(p.tree.key, to, this.env.chordMm));
    const view = solidView(reply);
    if (view) {
      p.solid = view;
      p.body = reply;
    }
    const without = p.tree.nodes.has(node) ? dropped(jumped(p.tree, to), node) : null;
    p.tree = without ?? jumped(p.tree, to);
    return typeof reply.error === "string" && reply.error ? plainModelError(reply.error) : null;
  }

  /** A plain op: baked, applied, and named by its label. */
  private async apply(p: RunPart, raw: Body): Promise<Body> {
    const baked = this.bake(p, raw);
    if ("reason" in baked) return { ok: false, reason: baked.reason };
    const done = await this.engineToolMm(await this.applyBaked(p, baked, raw), baked.typed);
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (done.ok === true && label) {
      const node = parseNode(done.node);
      if (node !== null && p.tree.nodes.has(node)) p.tree = withNode(p.tree, node, { label: label.slice(0, 80) });
      return { ...done, label: label.slice(0, 80) };
    }
    return done;
  }

  /** model_apply: a plain op needs `probe: true` (a run probes as it goes); a composite checks each step as it goes. */
  private async applyTool(p: RunPart, args: Body): Promise<Body> {
    const anchored = this.anchored(p, (args.op ?? {}) as Body);
    if ("reason" in anchored) return { ok: false, reason: anchored.reason };
    const raw = anchored.op;
    if (isComposite(raw.kind)) {
      const { checkpoints: _checkpoints, ...ran } = await runList(this.stepsPort(p), [raw], { label: typeof raw.label === "string" ? raw.label : undefined });
      return ran;
    }
    if (args.probe !== true) {
      const baked = this.bake(p, structuredClone(raw));
      if ("reason" in baked) return { ok: false, reason: baked.reason };
      if (!this.probed.has(`${p.id}#${probeKey(String(p.tree.current), baked.op)}`)) return { ok: false, reason: "Probe this edit first, or pass probe: true. It was not applied." };
      return this.apply(p, structuredClone(raw));
    }
    const probed = await this.probe(p, raw);
    if (probed.ok !== true) return { ...probed, applied: false };
    return this.apply(p, structuredClone(raw));
  }

  private async applyBatch(p: RunPart, args: Body): Promise<Body> {
    const ops = Array.isArray(args.ops) ? (args.ops as Body[]) : [];
    if (ops.length === 0) return { ok: false, reason: "The batch needs at least one op." };
    if (args.combine === "cut" || args.combine === "fuse") return runInOne(this.stepsPort(p), ops, args.combine, typeof args.label === "string" ? args.label : undefined);
    const { checkpoints: _checkpoints, ...ran } = await runList(this.stepsPort(p), ops, { label: typeof args.label === "string" ? args.label : undefined, onError: args.onError });
    return ran;
  }

  /** What running steps on `p` needs of this run (src/modeling/run-steps.ts): the same runner the MCP session uses. */
  private stepsPort(p: RunPart): StepsPort {
    const applied = async (baked: Baked, composite: boolean, unmeshed?: readonly Box[]) => {
      const probed = await this.probeBaked(p, baked, false, composite);
      return { probed, done: probed.ok === true ? await this.applyBaked(p, baked, {}, unmeshed) : probed };
    };
    const applyCopy = async (raw: Body) => {
      const probed = await this.probe(p, raw);
      return probed.ok === true ? this.apply(p, raw) : probed;
    };
    return {
      current: () => p.tree.current,
      solid: () => p.solid,
      pose: () => this.typed(p),
      context: () => this.expand(p),
      profilePlane: (spec) => profilePlaneOf(spec, this.bakeContext(p)),
      pieceOf: (raw) => pieceOf(raw, this.typedPlane(p)),
      nodeOp: (node) => p.tree.nodes.get(node)?.op ?? undefined,
      anchored: (raw) => this.anchored(p, raw),
      withFaceIndex: (raw) => this.withFaceIndex(p, raw),
      bake: (raw) => this.bake(p, raw),
      cells: (raw) => bakeCells(raw, this.expand(p), this.typed(p), async (face, insetMm, frame) => {
        const { key, current } = p.tree;
        const outline = await this.engine.tree(key, current, { call: "faceOutline", key, node: current, face, insetMm, chordMm: 0.05, frame });
        if (typeof outline.error === "string" && outline.error) return { reason: plainModelError(outline.error) };
        return Array.isArray(outline.loops) ? (outline.loops as never) : [];
      }),
      one: applyCopy,
      applyCopy,
      applyPiece: (baked) => applied(baked, true),
      probeApply: (baked, _budgetMs, unmeshed) => applied(baked, false, unmeshed),
      budgetMs: 0,
      fold: async (before, firstPiece, group) => {
        const tree = p.tree;
        if (!pathTo(tree, tree.current).includes(firstPiece)) return null;
        const [reserved, node] = reserveId(tree);
        const without = dropped(jumped(reserved, before), firstPiece);
        if (!without) return null;
        const reply = await this.engine.tree(tree.key, tree.current, { call: "fold", key: tree.key, parent: before, node, op: group, last: tree.current, chordMm: this.env.chordMm });
        if (typeof reply.error === "string" && reply.error) return null;
        p.tree = withChild(without, before, { id: node, op: group, label: opLabel(group), fingerprint: null });
        const solid = solidView(reply);
        if (solid) {
          p.solid = solid;
          p.body = reply;
        }
        return node;
      },
      back: (to, first) => this.back(p, to, first),
      rename: (node, label) => void (p.tree = withNode(p.tree, node, { label: label.trim().slice(0, 80) })),
      rewind: async (to, first) => void (first !== null && (await this.back(p, to, first))),
      oneUndo: (run) => void p.groups.push(run),
    };
  }

}

/** A plain Boolean op typed in the part's workplane (`plane`, in model space), as a part-frame piece. */
function pieceOf(raw: Body, plane: Workplane): Piece | { reason: string } {
  const local = primitiveFrom(raw, "box");
  if ("reason" in local) return local;
  const op = raw.op === "fuse" || raw.op === "common" ? raw.op : "cut";
  return { op, spec: planePrimitive(local, plane), merge: true };
}

function isIdentityPose(pose: Affine): boolean {
  const m = pose.m;
  return pose.t.every((v) => v === 0) && m.every((v, i) => v === (i % 4 === 0 ? 1 : 0));
}
