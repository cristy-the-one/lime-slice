/**
 * The Model dispatch: tool table by object, the modeler's budget and trees, solid_new, and the reads on a solid.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { materialWord, seeThrough } from "../../src/looks.ts";
import { base64ToBytes } from "../../src/base64.ts";
import { plainModelError } from "../../src/modeling/model-error.ts";
import { ID_MATRIX } from "../../src/mesh-place.ts";
import { disjointBoolean } from "../../src/model-feasibility.ts";
import { facePlane, formatMm } from "../../src/model-plane.ts";
import { askedTurn, gearOf, partSpec, solidNewRoot, sphereTurnRefusal, type PrimitiveSpec } from "../../src/model-primitive.ts";
import { resolveSpring, springReplyNote } from "../../src/model-spring.ts";
import { bearingAxialLine, bearingInput, bearingKinematics, resolveBearing } from "../../src/model-bearing.ts";
import { bearingRowText } from "../../src/model-part.ts";
import { shadowCheck } from "./shadow.ts";
import { forShow } from "../../src/part-material.ts";
import { droppedSpringLines, seatedSpringMesh, followSpringsTurn, solveSprings, springContactShape, springLaterSteps, springMeshForLength, springParamsOfTree, springReply, springSeatDepth, springSolidWords, touchedSprings, type SolvedSpring } from "../../src/pose-springs.ts";
import { springRootAt, type SpringParams } from "../../src/model-spring.ts";
import { SPRING_MESHES } from "../spring-meshes.ts";
import { springExportRoot, springExportRows, type SpringExportRow } from "../../src/pose-export.ts";
import { isBrep, joinOp, newSolidRequest, openRequest, probeRequest, wholeTreeRequest } from "../../src/model-request.ts";
import { decodeSurfaceInspect, exactFrom } from "../../src/model-reply.ts";
import { listedContinuity, organicFirstProblem, organicProblem } from "../organic-checks.ts";
import { setOriginPositions } from "../../src/model-set-origin.ts";
import { boundsOf, planeAxes, planeAxesEcho, probeVerdict, solidSections, describeReply, edgesReply, facesReply, nodeHandle, stepGuard } from "../../src/modeling/model-calls.ts";
import { solidView } from "./sheet.ts";
import { bakeOp, onFaceIndex } from "../../src/modeling/bake.ts";
import { checkReply } from "../../src/modeling/part-reads.ts";
import { exprLeaves } from "../../src/modeling/links.ts";
import { type Affine, applyPose, copyPose, IDENTITY_POSE, inversePose, isIdentity, posedBounds, seatLift, thenPose, turnDir, typedPoseOf } from "../../src/model-space.ts";
import { featureObjectName, isFeatureOp, newTree, pathTo, type ModelOp, type ModelTree, type NodeId } from "../../src/model-tree.ts";
import { OP_SCHEMA, validate } from "../schema.ts";
import { nurbsSurfaceProblem } from "../nurbs-surface-checks.ts";
import { sketchOutline, type PickReads } from "../../src/recipe/picks.ts";
import { transitionStaleBy } from "../../src/model-transition.ts";
import { CURVED_FACE, GLOBAL_WORKPLANE, workplaneOwn, isGlobalFrame, workplaneOnBed, workplaneOnFace, readNamedPlane } from "../../src/workplane.ts";
import { cutPlanes, MAX_SECTION_POINTS, meshSection, pointsIn } from "../sections.ts";
import { eulerOrient } from "../../src/mesh-place.ts";
import { EngineStopped, occtHint, ProtocolError } from "../engine.ts";
import { recipeDataFile, recipeDataMissing, writeRecipeData } from "../recipe.ts";
import { probeMetrics, solidMetrics, surfaceAt as surfaceAtSolid, toolMesh, type SolidMetrics } from "../inspect.ts";
import { primitiveFrom } from "../../src/modeling/compose.ts";
import { gearRefusal } from "../../src/model-gear.ts";
import { typedDir, typedPoint, typedView } from "../../src/modeling/typed-view.ts";
import { gearPairRows, gearsInTree } from "../../src/gear-pair.ts";
import { CONTACT_MM, exactVerdict, interference, MESH_TOLERANCE_MM, SLIVER_MM3 } from "../../src/interference.ts";
import { assemblyOf, drives, fitOf, jointAt, solveAssembly, type Assembly } from "../../src/assembly.ts";
import { fitPairs, leftOutSentence } from "../../src/fits.ts";
import { gapSentence } from "../../src/measure-gap.ts";
import { firstContactSteps, KERNEL_CALLS, kernelContact, meshDistance, meshDistanceWithin, pairClearance, type ContactPart, type KernelVerdict } from "../../src/contact.ts";
import { trainTurn } from "../../src/gear-train.ts";
import { featureSolidInModel } from "../../src/model-features.ts";
import { ensureMeshes, noteTreeCall } from "./mesh-end.ts";
import { eventLoopTurn } from "../animation-run.ts";
import { modelMass } from "./mass.ts";
import { openMesh } from "./open-mesh.ts";
import { usuallyBought } from "../../src/bought-part.ts";
import { COLOUR_REFUSAL, GLOW_REFUSAL, isGlow, readPartColour } from "../../src/part-colour.ts";
import { boughtReply, setDontPrint } from "./plate.ts";
import { assemblyCheck } from "./together.ts";
import { CHORD, type CallMeta, type Ghost, MESH_EDIT, ModelRunaway, type ObjectToolHandler, PLACE_KEYS, type PlateObject, posedPositions, resolvePartRef, STEP, type ToolHandler, UNKNOWN_OBJECT, modelSteps, shownName, stepFileName, noPaint } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse, refusePartReason, type Refusal } from "../refusals.ts";
import { readPoint, roundTo } from "../../src/values.ts";

const MODEL_TOOLS: Record<string, ObjectToolHandler> = {
  model_describe: (s, obj, input) => s.describe(obj, input),
  faces_find: (s, obj, input) => s.facesFind(obj, input),
  edges_find: (s, obj, input) => s.edgesFind(obj, input),
  workplane_set: (s, obj, input) => s.workplaneSet(obj, input),
  workplane_print_up: (s, obj) => s.printUp(obj),
  model_place: (s, obj, input) => {
    const compacted = (result: Record<string, unknown>) => {
      if (input.compact !== true || result.ok !== true) return result;
      const { note: _note, ...compact } = result;
      return compact;
    };
    // Contact in poses (docs/plan-contact-poses.md): drive the joint until it touches. It may ask the kernel, so it waits.
    const looks = input.glass !== undefined || input.colour !== undefined || input.glow !== undefined;
    if (input.until !== undefined) {
      if (looks) return refuse("conflicting-arguments", "Give until on its own: it drives the part's joint and sets nothing else.");
      return s.placeUntil(obj, input).then(compacted);
    }
    if (looks) return compacted(placeLooks(s, obj, input));
    return compacted(s.modelPlace(obj, input));
  },
  model_probe: (s, obj, input) => {
    const anchored = s.anchored(obj, input.op as Record<string, unknown>);
    if ("reason" in anchored) return refuse("bad-anchor", anchored.reason);
    // --- Split to print: plan runs the planner alone, with no kernel call.
    if (input.plan === true) return s.planTool(obj, anchored.op);
    return s.probeMeasured(obj, { ...input, op: anchored.op });
  },
  surface_at: (s, obj, input) => s.surfaceAt(obj, input),
  section: (s, obj, input) => s.sectionTool(obj, input),
  model_check: (s, obj, input) => s.modelCheck(obj, input),
  model_apply: (s, obj, input) => s.applyTool(obj, input),
  model_apply_batch: (s, obj, input) => s.applyBatch(obj, input),
  model_history: (s, obj, input) => s.history(obj, input),
  model_anchors: (s, obj, input) => s.anchorsTool(obj, input),
  model_goto: (s, obj, input) => s.gotoNode(obj, s.nodeOf(obj, input.node)),
  model_undo: (s, obj) => s.step(obj, "undo"),
  model_redo: (s, obj) => s.step(obj, "redo"),
  model_edit: (s, obj, input) => s.edit(obj, s.nodeOf(obj, input.node), input.op, input.probe === true),
  model_drop: (s, obj, input) => s.drop(obj, s.nodeOf(obj, input.node)),
  model_rename: (s, obj, input) => s.rename(obj, s.nodeOf(obj, input.node), String(input.label ?? "")),
  model_open_mesh: (s, obj) => openMesh(s, obj),
  model_commit: (s, obj) => s.commit(obj),
  model_export_step: (s, obj, input) => {
    if (input.pieces === true && input.assembly === true) return refuse("conflicting-arguments", "Export the pieces or the assembly, not both.");
    if (input.assembly === true) return s.exportAssemblyStep(obj, String(input.name), input.flat === true);
    return input.pieces === true ? s.exportPieceStep(obj, String(input.name)) : s.exportStep(obj, String(input.name));
  },
  measure: (s, obj, input) => (input.to !== undefined ? partGap(s, obj, input) : s.measure(obj, input)),
  model_mass: (s, obj, input) => modelMass(s, obj, input),
};

/**
 * Glass, colour and glow share one Undo step. When combined with a move, the move's step takes the looks back too.
 */
function placeLooks(s: Session, obj: PlateObject, input: Record<string, unknown>): Record<string, unknown> {
  if (input.glass !== undefined && typeof input.glass !== "boolean") return refuse("bad-argument", "glass is true or false.");
  const colour = input.colour === undefined ? undefined : input.colour === null ? null : readPartColour(input.colour);
  if (input.colour !== undefined && input.colour !== null && !colour) return refuse("bad-argument", COLOUR_REFUSAL);
  const { glass, glow, colour: _colour, ...rest } = input;
  if (glow !== undefined && !isGlow(glow)) return refuse("bad-argument", GLOW_REFUSAL);
  const others = Object.keys(rest).filter((key) => key !== "object" && key !== "reply" && key !== "compact" && rest[key] !== undefined);
  let reply: Record<string, unknown> = { ok: true, object: obj.id };
  const glassChanges = typeof glass === "boolean" && (obj.glass === true) !== glass;
  const colourChanges = colour !== undefined && (obj.color ?? null) !== colour;
  const glowChanges = glow !== undefined && (obj.glow ?? 0) !== glow;
  if (others.length > 0) {
    reply = s.modelPlace(obj, rest);
    if (reply.ok !== true) return reply;
  } else if (glassChanges || colourChanges || glowChanges) s.remember(colourChanges ? "Colour" : glassChanges ? "Glass" : "Glow");
  if (glass === true) obj.glass = true;
  else if (glass === false) delete obj.glass;
  // An explicit zero also clears a previous glow when a recipe takes over its old part.
  if (glow !== undefined) obj.glow = glow;
  if (colour) obj.color = colour;
  else if (colour === null) delete obj.color;
  s.autosaveDirty = true;
  const notes: string[] = [];
  if (typeof glass === "boolean") notes.push(glass ? "Drawn see-through in Pose and in renders." : seeThrough(obj) ? `Still see-through: it is made of ${materialWord(obj)}. object_place {material} changes that.` : "Drawn opaque.");
  if (glow !== undefined) notes.push(glow ? `Glow strength ${glow} in raytraced views.` : "Glow off.");
  if (colour !== undefined) notes.push(colour ? `Drawn ${colour} in Pose, renders and frames, and written so in every export.` : "No colour of its own: it takes the palette.");
  notes.push("Printing is not changed.");
  return { ...reply, ...(typeof glass === "boolean" ? { glass } : {}), ...(glow !== undefined ? { glow } : {}), ...(colour !== undefined ? { colour } : {}), ...(others.length === 0 ? { note: notes.join(" ") } : {}) };
}

/**
 * --- Assemblies M6. Every pair of parts in `obj`'s assembly, at their assembled poses: the mesh pass's answer, clear,
 * touch or crossing, and nested for a part wholly inside another. Pairs that are clear are counted, not listed.
 */
async function interferenceCheck(this: Session, obj: PlateObject, exact: boolean, crossingsOnly = false): Promise<Record<string, unknown>> {
  // The mesh pass at the meshes' own chord: faces that touch in the solids (an axle in a hole of its size) can overlap
  // that much in their meshes. pose_animate's check reads them the same way. The exact pass measures every pair the
  // mesh pass did not clear, touches included.
  const cheap = this.meshInterference(obj, MESH_TOLERANCE_MM);
  if (cheap.ok !== true) return cheap;
  if (!exact) return crossingsOnly ? { ...cheap, pairs: (cheap.pairs as Record<string, unknown>[]).filter((row) => row.verdict !== "touch" || row.nested) } : cheap;
  // --- Assemblies M7. Each pair the mesh pass did not clear is measured: the common volume of the two solids. A seated
  // spring is measured as the solid at its length where its seats stand, built once for the call and closed after.
  const rows = cheap.pairs as Record<string, unknown>[];
  const assembly = assemblyOf(this.liveAssemblies(), obj.id);
  const springs = new SpringSolids(this, springsAtLength(this, assembly));
  try {
    for (const row of rows) {
      const a = this.find(String(row.a));
      const b = this.find(String(row.b));
      if (!a || !b) continue;
      const measured = await this.commonVolume(a, b, springs);
      if ("reason" in measured) {
        Object.assign(row, { exact: false, note: measured.reason });
        continue;
      }
      const verdict = exactVerdict(measured.volumeMm3, [measured.volumes[0], measured.volumes[1]]);
      Object.assign(row, { exact: true, volumeMm3: Math.round(measured.volumeMm3 * 1000) / 1000, verdict, ...(measured.boxMm ? { overlapMm: measured.boxMm } : {}) });
      if (verdict === "touch") delete row.nested;
    }
  } finally {
    await springs.close();
  }
  const crossing = rows.filter((row) => row.verdict === "crossing" || row.nested).length;
  return {
    ...cheap,
    pass: "exact",
    ...(crossingsOnly ? { pairs: rows.filter((row) => row.verdict !== "touch" || row.nested || row.exact === false) } : {}),
    note: (crossing > 0
      ? `${crossing} pair${crossing === 1 ? "" : "s"} share volume. Nothing is blocked: a press fit is meant to cross, and model_place {fit} says so once.`
      : `No pair shares volume. A common volume under ${SLIVER_MM3} mm³, or a millionth of the smaller part, is a touch.`) + (typeof cheap.fitsLeftOut === "number" ? ` ${leftOutSentence(cheap.fitsLeftOut)}` : ""),
  };
}

/** A seated spring where its seats stand: its numbers, its solved length and model pose, and its mesh at that length. */
export interface SpringAtLength { params: SpringParams; solved: SolvedSpring; mesh: Float32Array | null }

/**
 * Each seated spring of `assembly` at the length its seats give it where the parts stand now (docs/plan-spring.md §4):
 * crossing checks, sweeps, contact searches and renders draw and test it at that length, not at its print length.
 */
export function springsAtLength(s: Session, assembly: Assembly | undefined, poseOf: (id: string) => Affine | undefined = (id) => s.find(id)?.modelPose): Map<string, SpringAtLength> {
  const out = new Map<string, SpringAtLength>();
  if (!assembly?.springs?.length) return out;
  const springOf = (id: string) => springParamsOfTree(s.find(id)?.tree);
  for (const solved of solveSprings(assembly, poseOf, springOf).springs) {
    const params = springOf(solved.spring);
    if (params) out.set(solved.spring, { params, solved, mesh: springMeshForLength(params, solved.length, SPRING_MESHES) });
  }
  return out;
}

/**
 * Each seated spring of `assembly` as an assembly export writes it where `poseOf` puts the parts (docs/plan-spring.md
 * S5): its length there, its export key, and whether it is blocked or has later Model steps the export leaves out.
 */
export function springExportRowsOf(s: Session, assembly: Assembly | undefined, poseOf: (id: string) => Affine | undefined): Map<string, SpringExportRow> {
  if (!assembly?.springs?.length) return new Map();
  const springOf = (id: string) => springParamsOfTree(s.find(id)?.tree);
  return springExportRows(solveSprings(assembly, poseOf, springOf).springs, springOf, (id) => springLaterSteps(s.find(id)?.tree));
}

/** A seated spring's mesh at `length`, for its box (`assembledBox`), from the server's cache; null when `tree` is no spring. */
export function seatedSpringMeshAt(tree: ModelTree | null | undefined, length: number): Float32Array | null {
  return seatedSpringMesh(tree, length, SPRING_MESHES);
}

/**
 * The kernel solids of seated springs at their lengths for one call (plan section 4: "the spring is built once at that
 * length and cached for the call"). Each is a temporary history opened on first use and closed by `close`, which the
 * caller runs in a `finally`.
 */
/** Numbers each `SpringSolids`, so two calls' temporary histories never share a key (one never closes the other's). */
let springSolidsSerial = 0;

export class SpringSolids {
  /** Per spring: the length its open history is at, and that history (or why it did not build). */
  private readonly opened = new Map<string, { tag: string; kept: { key: string; volume: number } | { reason: string } }>();
  private serial = 0;
  /** This instance's number, in every key it opens. */
  private readonly id = ++springSolidsSerial;
  private readonly s: Session;
  lengths: Map<string, SpringAtLength>;
  constructor(s: Session, lengths: Map<string, SpringAtLength>) {
    this.s = s;
    this.lengths = lengths;
  }
  /** A temporary history: opened under `key`, and closed at once if the call throws, since nothing else holds the key. */
  private async openKey(key: string, request: Parameters<Session["treeCall"]>[0]): Promise<Record<string, unknown>> {
    try {
      return await this.s.treeCall(request);
    } catch (err) {
      await this.closeOne({ key, volume: 0 });
      throw err;
    }
  }
  has(id: string): boolean {
    return this.lengths.has(id);
  }
  /**
   * The temporary history of spring `id` at its length now, opened once per length. A spring at a new length (a sweep's
   * next angle) closes the history of its last one first, so a call holds one history a spring.
   */
  async solid(id: string): Promise<{ key: string; volume: number; pose: Affine } | { reason: string } | null> {
    const at = this.lengths.get(id);
    if (!at) return null;
    const length = Math.round(at.solved.length * 1e4) / 1e4;
    const tag = `${length}`;
    let row = this.opened.get(id);
    if (row && row.tag !== tag) {
      await this.closeOne(row.kept);
      row = undefined;
    }
    if (!row) {
      this.serial += 1;
      const key = `mcp-spring-at-${id}-${this.id}-${this.serial}`;
      const reply = await this.openKey(key, newSolidRequest(key, springRootAt(at.params, length) as unknown as PrimitiveSpec, CHORD));
      const error = typeof reply.error === "string" ? reply.error : "";
      const solid = error ? null : solidView(reply);
      row = { tag, kept: solid ? { key, volume: solid.volumeMm3 } : { reason: `Not measured: the spring at ${length.toFixed(2)} mm did not build${error ? ` (${plainModelError(error)})` : ""}.` } };
      this.opened.set(id, row);
    }
    return "reason" in row.kept ? row.kept : { ...row.kept, pose: at.solved.worldPose };
  }
  private async closeOne(kept: { key: string; volume: number } | { reason: string }): Promise<void> {
    if ("reason" in kept) return;
    try {
      await this.s.treeCall({ call: "close", key: kept.key });
    } catch {
      // A modeler that stopped closed every history in it.
    }
  }
  /** Export builds (plan section 5), one temporary history per export key and chord. */
  private readonly built = new Map<string, { key: string; positions: Float32Array } | { reason: string; key?: string }>();
  /**
   * The solid an assembly export writes for a seated spring: built from its numbers at its export length, the same way
   * at every length, print length included, and kept for the call. A refusal is a sentence that names the spring.
   * The window builds the same solid in `springSolidAt` (src/app/model/assembly.ts): the same request
   * (`newSolidRequest` of the spring's root at that length), sent through the window's engine and read by its
   * `decodeSolid`. The two are kept apart because each host opens, caches and closes kernel histories its own way; a
   * change to how a spring is built for export goes in both (mcp/spring.test.ts checks the window's request).
   */
  async exported(row: SpringExportRow, chordMm: number, name: string): Promise<{ key: string; positions: Float32Array } | { reason: string }> {
    const tag = `${row.key}@${chordMm}`;
    let kept = this.built.get(tag);
    if (!kept) {
      this.serial += 1;
      const key = `mcp-spring-export-${this.id}-${this.serial}`;
      const reply = await this.openKey(key, newSolidRequest(key, springExportRoot(row.params, row.length), chordMm));
      const error = typeof reply.error === "string" ? reply.error : "";
      const solid = error ? null : solidView(reply);
      kept = solid && solid.positions.length >= 9
        ? { key, positions: solid.positions }
        : { reason: `${name} at ${row.length.toFixed(2)} mm did not build${error ? ` (${plainModelError(error)})` : ""}, so nothing was written.`, ...(error ? {} : { key }) };
      this.built.set(tag, kept);
    }
    return "reason" in kept ? { reason: kept.reason } : kept;
  }
  async close(): Promise<void> {
    for (const row of this.opened.values()) await this.closeOne(row.kept);
    this.opened.clear();
    for (const kept of this.built.values()) {
      if (kept.key) await this.closeOne({ key: kept.key, volume: 0 });
    }
    this.built.clear();
  }
}

/**
 * The common volume of two parts at their assembled poses, by Open CASCADE: a join `common` with `b` as its tool,
 * probed on `a`'s current step with a preview, so `a`'s history does not change. An empty common is 0. A seated spring
 * in `springs` is the solid at its length there, not its print-length solid.
 */
async function commonVolume(this: Session, a: PlateObject, b: PlateObject, springs?: SpringSolids, turned = false): Promise<{ volumeMm3: number; volumes: [number, number]; boxMm?: { min: number[]; max: number[] } } | { reason: string }> {
  if (springs && (springs.has(a.id) || springs.has(b.id))) return springCommonVolume(this, a, b, springs);
  for (const part of [a, b]) {
    if (this.meshBlock(part)) return { reason: "Mesh crossing, not measured: a mesh has no solid to intersect." };
    const opened = await this.opened(part);
    if ("reason" in opened) return { reason: opened.reason };
    if (!part.solid || !part.solid.editable) return { reason: "Mesh crossing, not measured: this part has no solid." };
  }
  const volumes: [number, number] = [a.solid!.volumeMm3, b.solid!.volumeMm3];
  this.lastPreview = null;
  const probed = await this.probe(a, { kind: "join", op: "common", toolObject: b.id, keepTool: true }, undefined, true);
  const preview = this.lastPreview as { positions: Float32Array; volumeMm3: number } | null;
  // Where `a` cut its seat in `b`, `b`'s history has `a` in it and cannot be `a`'s tool. The other way round it can.
  if (probed.ok !== true && !turned && /history already uses this part/i.test(String(probed.reason))) {
    const other = await this.commonVolume(b, a, springs, true);
    return "reason" in other ? other : { ...other, volumes };
  }
  // An empty common is refused as "The solids do not overlap.": the parts share no volume. Any other refusal is not
  // an answer about volume, and says so.
  if (probed.ok !== true) return /do not overlap/i.test(String(probed.reason)) ? { volumeMm3: 0, volumes } : { reason: `Not measured: ${String(probed.reason)}` };
  if (!preview || preview.positions.length < 9) return { volumeMm3: 0, volumes };
  const box = posedBounds(preview.positions, a.modelPose);
  return { volumeMm3: Math.abs(preview.volumeMm3), volumes, ...(box ? { boxMm: { min: box.min.map((v: number) => roundTo(v, 2)), max: box.max.map((v: number) => roundTo(v, 2)) } } : {}) };
}

/** `commonVolume` for a pair with a seated spring: the join is probed on the histories themselves, at their poses. */
async function springCommonVolume(s: Session, a: PlateObject, b: PlateObject, springs: SpringSolids): Promise<{ volumeMm3: number; volumes: [number, number]; boxMm?: { min: number[]; max: number[] } } | { reason: string }> {
  const side = async (part: PlateObject): Promise<{ key: string; node: NodeId; pose: Affine; volume: number } | { reason: string }> => {
    const spring = await springs.solid(part.id);
    if (spring) return "reason" in spring ? spring : { key: spring.key, node: 0, pose: spring.pose, volume: spring.volume };
    if (s.meshBlock(part)) return { reason: "Mesh crossing, not measured: a mesh has no solid to intersect." };
    const opened = await s.opened(part);
    if ("reason" in opened) return { reason: opened.reason };
    if (!part.solid || !part.solid.editable) return { reason: "Mesh crossing, not measured: this part has no solid." };
    return { key: opened.key, node: opened.current, pose: part.modelPose, volume: part.solid.volumeMm3 };
  };
  const target = await side(a);
  if ("reason" in target) return target;
  const tool = await side(b);
  if ("reason" in tool) return tool;
  const volumes: [number, number] = [target.volume, tool.volume];
  const op = joinOp("common", { object: b.id, key: tool.key, node: tool.node, name: b.name }, target.pose, tool.pose, true);
  let reply: Record<string, unknown>;
  try {
    reply = await s.treeCall(probeRequest(target.key, target.node, op, CHORD), "join");
  } catch (err) {
    const lost = s.lostReply(err);
    if (lost) return { reason: String(lost.reason) };
    throw err;
  }
  const verdict = probeVerdict(op, reply, target.pose);
  if (verdict.ok === false) {
    const said = String(verdict.body.reason ?? "");
    return /do not overlap/i.test(said) ? { volumeMm3: 0, volumes } : { reason: `Not measured: ${said}` };
  }
  const preview = reply.preview && typeof reply.preview === "object" ? solidView(reply.preview as Record<string, unknown>) : null;
  if (!preview || preview.positions.length < 9) return { volumeMm3: 0, volumes };
  const box = posedBounds(preview.positions, target.pose);
  return { volumeMm3: Math.abs(preview.volumeMm3), volumes, ...(box ? { boxMm: { min: box.min.map((v: number) => roundTo(v, 2)), max: box.max.map((v: number) => roundTo(v, 2)) } } : {}) };
}

/** Bisection stops when the crossing is pinned to this many degrees, unless the call gives its own tolerance. */
const SWEEP_REFINE_DEG = 0.5;
/** Most angles one sweep tries before it refines, so a call stays bounded. */
const SWEEP_MAX_STEPS = 1000;
/** The finest step a sweep takes, degrees. */
const SWEEP_MIN_STEP = 0.01;
/** A sweep or an until search gives the event loop a turn after this much work, ms. */
const SWEEP_SLICE_MS = 20;

/** `assembly` with no joint limits, so a sweep can find them. */
function unlimited(assembly: Assembly): Assembly {
  return { ...assembly, members: assembly.members.map((row) => {
    if (!drives(row.joint)) return row;
    const { min: _min, max: _max, ...open } = row.joint;
    return { ...row, joint: open };
  }) };
}

/** The members whose solved pose differs between two solves. */
function movedMembers(before: Map<string, Affine>, after: Map<string, Affine>, ids: readonly string[]): string[] {
  const same = (p: Affine | undefined, q: Affine | undefined) => !!p && !!q && p.m.every((v, k) => Math.abs(v - q.m[k]!) <= 1e-9) && p.t.every((v, k) => Math.abs(v - q.t[k]!) <= 1e-9);
  return ids.filter((id) => !same(before.get(id), after.get(id)));
}

/**
 * `model_check {sweep:{from, to, step, tolerance, ignore}}`: turn the part's hinge through the range, as model_place
 * {angle} would, its gear train with it (docs/plan-contact-poses.md: a coupled train follows; limits left out: this is
 * for finding them), and stop at the first angle where it or anything that moves with it shares volume with a part that
 * does not move. Only those pairs, a moving part with a still one, are compared. The mesh pass finds candidates; the
 * kernel measures them, as model_check {interference, exact} does. Pairs that already cross where the hinge stands (a
 * press or friction fit) are left out, as model_place {until} leaves them, and so are the fits and the pairs `ignore` names. The
 * crossing is then bisected to `tolerance` degrees. The sweep gives the event loop a turn every SWEEP_SLICE_MS, so a
 * long one sends progress, goes on as a job, and stops on cancel. Poses are put back as they were on every way out, and
 * nothing is undoable.
 */
async function jointSweep(this: Session, host: PlateObject, spec: Record<string, unknown>): Promise<Record<string, unknown>> {
  const part = typeof spec.object === "string" ? this.find(spec.object) : host;
  if (!part) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
  const assemblies = this.liveAssemblies();
  const base = assemblyOf(assemblies, part.id);
  const poseOf = (id: string) => this.find(id)?.modelPose;
  const solved = base ? solveAssembly(base, poseOf, this.params).assembly : undefined;
  const member = solved?.members.find((row) => row.object === part.id);
  if (!base || !solved || !member || member.joint?.kind !== "hinge") return refuse("bad-placement", "A sweep needs a part with a hinge in an assembly: model_place {joint} makes one.", undefined, NEXT.assembly);
  const hinge = member.joint;
  const { from, to } = spec as { from?: unknown; to?: unknown };
  const step = spec.step === undefined ? 5 : spec.step;
  const refine = spec.tolerance === undefined ? SWEEP_REFINE_DEG : spec.tolerance;
  if (typeof from !== "number" || typeof to !== "number" || !Number.isFinite(from) || !Number.isFinite(to) || typeof step !== "number" || !(step > 0) || !Number.isFinite(step)) return refuse("bad-argument", "A sweep needs finite from and to angles in degrees, and a positive step.");
  if (step < SWEEP_MIN_STEP) return refuse("bad-argument", `The finest sweep step is ${SWEEP_MIN_STEP} degrees; give tolerance to pin the crossing finer.`);
  if (typeof refine !== "number" || !Number.isFinite(refine) || refine < 0.001 || refine > 45) return refuse("bad-argument", "tolerance is degrees, from 0.001 to 45: the bisection pins the crossing to it.");
  const count = Math.floor(Math.abs(to - from) / step + 1e-9) + 1;
  if (count > SWEEP_MAX_STEPS) return refuse("bad-argument", `That is ${count} steps; a sweep tries at most ${SWEEP_MAX_STEPS}. Give a larger step.`);
  // sweep.ignore: pairs of parts of this assembly the sweep leaves out, in either order.
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const named = new Map<string, [string, string]>();
  if (spec.ignore !== undefined) {
    const shape = "sweep.ignore is a list of pairs of parts: [[a, b], ...].";
    if (!Array.isArray(spec.ignore)) return refuse("bad-argument", shape);
    for (const row of spec.ignore as unknown[]) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || typeof row[1] !== "string") return refuse("bad-argument", shape);
      const stranger = (row as string[]).find((id) => !base.members.some((m) => m.object === id));
      if (stranger !== undefined) return refuse("bad-argument", `sweep.ignore names ${stranger}, which is not a part of this assembly.`);
      if (row[0] === row[1]) return refuse("bad-argument", `sweep.ignore pairs ${row[0]} with itself: name two different parts.`);
      named.set(pairKey(row[0], row[1]), [row[0], row[1]]);
    }
  }
  const direction = to >= from ? 1 : -1;
  const angles = Array.from({ length: count }, (_, i) => from + direction * step * i);
  if (Math.abs(angles[angles.length - 1]! - to) > 1e-9) angles.push(to);
  const was = hinge.angle ?? 0;
  // The hinge turns its train (trainTurn), limits left out. A locked train is refused with its own sentence.
  const open = unlimited(solved);
  // Seated springs follow their seats at each angle (docs/plan-spring.md §3 and §4): solved after the train, and a spring
  // that would close below its stop ends the sweep there, as a crossing would.
  const springOf = (id: string) => springParamsOfTree(this.find(id)?.tree);
  const turnTo = (angle: number): ({ assembly: Assembly; angles: { object: string }[]; blocked?: SolvedSpring }) | { reason: string } => {
    const turned = trainTurn(open, part.id, angle - was);
    if ("reason" in turned || !open.springs?.length) return turned;
    const sprung = solveSprings(turned.assembly, poseOf, springOf);
    return { ...turned, assembly: sprung.assembly, ...(sprung.blocked ? { blocked: sprung.blocked } : {}) };
  };
  const ids = solved.members.map((row) => row.object);
  const start = solveAssembly(solved, poseOf).poses;
  // The parts that move are those whose pose changes, as trainTurn makes it: what rides on the part, and its train.
  const moving = new Set<string>([part.id]);
  let followers: string[] = [];
  for (const delta of [1, 37]) {
    const turned = turnTo(was + delta);
    if ("reason" in turned) return refuse("bad-placement", turned.reason);
    for (const id of movedMembers(start, solveAssembly(turned.assembly, poseOf).poses, ids)) moving.add(id);
    followers = turned.angles.filter((row) => row.object !== part.id).map((row) => row.object);
  }
  // The pairs compared, in the assembly's order as model_check {interference} lists them: one part that moves, one that
  // does not. A pair of two still parts cannot change along the sweep, and two that move together keep their fit. A
  // spring changes shape as it moves, so that rule does not hold for it: every pair with a seated spring is compared.
  const sweepAssembly = assemblyOf(this.liveAssemblies(), part.id) ?? base;
  const springIds = new Set((sweepAssembly.springs ?? []).map((row) => row.spring));
  const meshes = sweepAssembly.members.flatMap((row) => {
    const obj = this.find(row.object);
    if (!obj) return [];
    const solid = !!obj.solid && obj.solid.positions.length >= 9;
    const positions = solid ? obj.solid!.positions : obj.source;
    return positions.length >= 9 ? [{ obj, solid, positions: positions instanceof Float32Array ? positions : new Float32Array(positions) }] : [];
  });
  type Mesh = (typeof meshes)[number];
  const checked: [Mesh, Mesh][] = [];
  for (let i = 0; i < meshes.length; i += 1) {
    for (let j = i + 1; j < meshes.length; j += 1) {
      const a = meshes[i]!.obj.id, b = meshes[j]!.obj.id;
      if (moving.has(a) !== moving.has(b) || springIds.has(a) || springIds.has(b)) checked.push([meshes[i]!, meshes[j]!]);
    }
  }
  // Each angle's seated springs at their lengths, read after the angle's poses are written.
  let springsHere = new Map<string, SpringAtLength>();
  const springSolids = new SpringSolids(this, springsHere);
  const placedMesh = (row: Mesh) => {
    const spring = springsHere.get(row.obj.id);
    // A spring whose mesh at this length did not build is not judged at its print length: it is left out.
    if (spring) return { positions: spring.mesh ?? new Float32Array(0), pose: spring.solved.worldPose };
    return { positions: row.positions, pose: row.solid ? row.obj.modelPose : thenPose(seatLift(row.obj.seatMm), row.obj.modelPose) };
  };
  const saved = new Map(solved.members.flatMap((row) => { const obj = this.find(row.object); return obj ? [[obj.id, copyPose(obj.modelPose)] as const] : []; }));
  // A turn of the event loop every SWEEP_SLICE_MS: progress goes out, the reply timer can hand the call to a job, and
  // slice_cancel (or the plan's cancel) is heard.
  const signal = this.callContext.getStore()?.signal;
  let stage = "sweep: starting";
  let fraction = 0;
  let last = Date.now();
  const cancelled = { cancelled: true } as const;
  const breathe = async (): Promise<boolean> => {
    if (Date.now() - last <= SWEEP_SLICE_MS) return false;
    this.noteStage(stage, fraction);
    await eventLoopTurn();
    last = Date.now();
    return signal?.aborted === true;
  };
  // The pairs meant to be tight are left out without being named.
  const meant = fitPairs(sweepAssembly).filter(([a, b]) => !named.has(pairKey(a, b)));
  const skipped = new Set<string>([...named.keys(), ...meant.map(([a, b]) => pairKey(a, b))]);
  let evaluations = 0;
  const crossing = async (angle: number): Promise<{ pairs: Record<string, unknown>[]; solid?: SolvedSpring } | { reason: string } | typeof cancelled> => {
    if (await breathe()) return cancelled;
    evaluations += 1;
    const turned = turnTo(angle);
    if ("reason" in turned) return { reason: turned.reason };
    if (turned.blocked) return { pairs: [], solid: turned.blocked };
    this.writeSolved(turned.assembly, "", false);
    springsHere = springsAtLength(this, turned.assembly);
    springSolids.lengths = springsHere;
    const hits: Record<string, unknown>[] = [];
    for (const [ma, mb] of checked) {
      if (await breathe()) return cancelled;
      if (skipped.has(pairKey(ma.obj.id, mb.obj.id))) continue;
      // A spring and a part its seats are on touch by construction: that pair crosses only deeper than springSeatDepth.
      const cheap = interference(placedMesh(ma), placedMesh(mb), { toleranceMm: springSeatDepth(sweepAssembly.springs ?? [], ma.obj.id, mb.obj.id, springOf) ?? CONTACT_MM });
      if (cheap.verdict !== "crossing" && !cheap.nested) continue;
      const row = { a: ma.obj.id, b: mb.obj.id, names: [shownName(ma.obj.name), shownName(mb.obj.name)] };
      const measured = await this.commonVolume(ma.obj, mb.obj, springSolids);
      if ("reason" in measured) {
        hits.push({ ...row, exact: false, note: measured.reason });
        continue;
      }
      const verdict = exactVerdict(measured.volumeMm3, [measured.volumes[0], measured.volumes[1]]);
      if (verdict === "crossing") hits.push({ ...row, exact: true, volumeMm3: Math.round(measured.volumeMm3 * 1000) / 1000, ...(measured.boxMm ? { overlapMm: measured.boxMm } : {}) });
    }
    return { pairs: hits };
  };
  const decimals = refine < 0.01 ? 1e4 : 100;
  const round = (value: number) => Math.round(value * decimals) / decimals + 0;
  const total = angles.length;
  const stopped = (where: string) => refuse("cancelled", `The sweep was cancelled ${where}; the poses are as they were and nothing changed.`);
  try {
    // Where the hinge stands: a pair that already crosses here is a fit meant to cross (a press or friction fit), and is
    // left out of the sweep. When the sweep starts here, this pose is its first angle, now clear.
    stage = "sweep: the pose where the hinge stands";
    const atStart = await crossing(was);
    if ("cancelled" in atStart) return stopped("at the pose where the hinge stands");
    if ("reason" in atStart) return refuse("bad-placement", atStart.reason);
    if (atStart.solid) return refuse("bad-placement", `${springSolidWords(atStart.solid, (id) => shownName(this.find(id)?.name ?? id))}, and its seats stand ${atStart.solid.seatDistance.toFixed(2)} mm apart where the hinge stands. Nothing moved.`);
    const fits = atStart.pairs.filter((row) => !skipped.has(pairKey(String(row.a), String(row.b))));
    for (const row of fits) skipped.add(pairKey(String(row.a), String(row.b)));
    const startsHere = Math.abs(angles[0]! - was) <= 1e-9;
    let clear: number | null = startsHere ? angles[0]! : null;
    let hit: { angle: number; pairs: Record<string, unknown>[]; solid?: SolvedSpring } | null = null;
    for (let k = startsHere ? 1 : 0; k < total; k += 1) {
      const angle = angles[k]!;
      stage = `sweep: angle ${k + 1} of ${total} (${round(angle)} degrees)`;
      fraction = (0.9 * k) / total;
      const here = await crossing(angle);
      if ("cancelled" in here) return stopped(`at angle ${k + 1} of ${total} (${round(angle)} degrees)`);
      if ("reason" in here) return refuse("bad-placement", here.reason);
      if (here.pairs.length > 0 || here.solid) { hit = { angle, ...here }; break; }
      clear = angle;
    }
    if (hit && clear !== null) {
      let lo: number = clear;
      // Pin the first crossing, or the angle where a seated spring goes solid, between the last clear angle and the
      // first one that is not.
      while (Math.abs(hit.angle - lo) > refine) {
        const mid: number = (hit.angle + lo) / 2;
        stage = `sweep: pinning the crossing between ${round(lo)} and ${round(hit.angle)} degrees`;
        fraction = 0.9;
        const here = await crossing(mid);
        if ("cancelled" in here) return stopped(`while it pinned the crossing between ${round(lo)} and ${round(hit.angle)} degrees`);
        if ("reason" in here) return refuse("bad-placement", here.reason);
        if (here.pairs.length > 0 || here.solid) hit = { angle: mid, ...here };
        else lo = mid;
      }
      clear = lo;
    }
    // How close the crossing was pinned: the bracket between the last clear angle and the first crossing one, which is
    // the step itself when the step was already within tolerance and no bisection ran.
    const pinned = hit && clear !== null ? roundTo(Math.abs(hit.angle - clear), 6) : null;
    const limits = { ...(hinge.min !== undefined ? { min: hinge.min } : {}), ...(hinge.max !== undefined ? { max: hinge.max } : {}) };
    const trainNote = followers.length ? ` Its gear train turned with it (${followers.map((id) => shownName(this.find(id)?.name ?? id)).join(", ")}).` : "";
    const nameOf = (id: string) => shownName(this.find(id)?.name ?? id);
    const ignored = [
      ...fits.map((row) => ({ a: row.a, b: row.b, names: row.names, why: "crosses where the hinge stands" })),
      ...[...named.values()].map(([a, b]) => ({ a, b, names: [nameOf(a), nameOf(b)], why: "named in sweep.ignore" })),
      ...meant.map(([a, b]) => ({ a, b, names: [nameOf(a), nameOf(b)], why: "meant to be tight" })),
    ];
    const ignoredNote = ignored.length
      ? ` Left out: ${ignored.map((row) => `${(row.names as string[]).join(" with ")} (${row.why})`).join("; ")}.${fits.length ? " A pair that already crosses where the hinge stands is taken as a fit meant to cross." : ""}`
      : "";
    const springNote = springIds.size ? " Seated springs were checked at the length their seats give them at each angle." : "";
    // A seated spring that goes solid is a stop, like a joint limit: the sweep ends there and says where.
    const solidStop = hit?.solid && hit.pairs.length === 0 ? hit.solid : undefined;
    const stopSentence = solidStop && clear !== null ? `${springSolidWords(solidStop, nameOf)}: ${nameOf(part.id)} stops at ${round(clear)}°.` : undefined;
    return {
      ok: true,
      object: part.id,
      assembly: base.name,
      sweep: { from, to, step, tolerance: pinned ?? refine },
      ...(followers.length ? { train: followers } : {}),
      ...(hit && !solidStop ? { firstCollisionDeg: round(hit.angle), collidesWith: hit.pairs.map((row) => ({ ...row, other: moving.has(String(row.a)) ? row.b : row.a })) } : { collision: null }),
      ...(solidStop && clear !== null ? { springStop: { object: solidStop.spring, name: nameOf(solidStop.spring), deg: round(clear), stopLengthMm: Math.round(solidStop.stopLength * 100) / 100 }, stopped: stopSentence } : {}),
      clearRange: clear === null ? null : { fromDeg: from, toDeg: round(clear) },
      ...(ignored.length ? { ignored } : {}),
      ...(Object.keys(limits).length ? { limits } : {}),
      evaluations,
      note: hit
        ? clear === null
          ? (startsHere
            ? `The part already crosses at the first angle, ${from}: start the sweep from a clear pose, or name the pair in sweep.ignore.${ignoredNote}${springNote}`
            : `The part crosses at the sweep's first angle, ${from}, which is not where the hinge stands (${round(was)}): start the sweep where it is clear, or name the pair in sweep.ignore.${ignoredNote}${springNote}`)
          : solidStop
            ? `Clear from ${from} to ${round(clear)}; there ${stopSentence} (pinned to ${pinned} degrees). Parts that ride on this one are swept with it.${trainNote}${ignoredNote}${springNote} Poses are as they were.`
            : `Clear from ${from} to ${round(clear)}; it first crosses a fixed part by ${round(hit.angle)} (pinned to ${pinned} degrees). Parts that ride on this one are swept with it.${trainNote}${ignoredNote}${springNote} Poses are as they were.`
        : `Clear over the whole sweep, ${from} to ${to}.${trainNote}${ignoredNote}${springNote} Joint limits were not applied. Poses are as they were.`,
    };
  } finally {
    for (const [id, pose] of saved) { const obj = this.find(id); if (obj) obj.modelPose = pose as typeof obj.modelPose; }
    await springSolids.close();
  }
}

/** Each member's triangles in its own part frame: a solid's kernel mesh, or a mesh part with its seat lift. */
function contactParts(this: Session, assembly: Assembly): ContactPart[] {
  return assembly.members.flatMap((row) => {
    const part = this.find(row.object);
    if (!part) return [];
    const solid = !!part.solid && part.solid.positions.length >= 9;
    const positions = solid ? part.solid!.positions : posedPositions(part.source, seatLift(part.seatMm));
    // A solid's mesh is the kernel's, at the session's chord (or a STEP's own tolerance): its curved facets lie within
    // that of the true face. A mesh part is its own triangles.
    const chord = solid ? { chordMm: Math.max(CHORD, part.stepTolerance || CHORD) } : {};
    return positions.length >= 9 ? [{ object: part.id, positions: positions instanceof Float32Array ? positions : new Float32Array(positions), ...chord }] : [];
  });
}

const UNTIL_KEYS = ["contact", "dir", "max", "tolerance", "exact"];

/**
 * `model_place {object, until:{contact, dir, max?, tolerance?, exact?}}` (docs/plan-contact-poses.md section 2): drive
 * the part's joint, with its train, until a part it moves first touches `contact` (or any part that stays), by the
 * shared solve (src/contact.ts), and move it there as one Undo step. With `exact` (default), the kernel's common volume
 * of the touching pair is taken at the answer and just past it, and a disagreement with the mesh pass is reported.
 */
async function placeUntil(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const others = ["to", "assembly", "frame", "joint", "angle", "travel", "reach", "gears", "root", "reply", "spring", "loop", "unloop", "couple", ...PLACE_KEYS];
  if (others.some((key) => input[key] !== undefined)) return refuse("conflicting-arguments", "Give until on its own: it drives the part's joint and sets nothing else.");
  const until = input.until as Record<string, unknown>;
  if (!until || typeof until !== "object" || Array.isArray(until)) return refuse("bad-argument", "until is {contact, dir, max, tolerance, exact}.");
  const extra = Object.keys(until).filter((key) => !UNTIL_KEYS.includes(key));
  if (extra.length) return refuse("bad-argument", `until takes contact, dir, max, tolerance and exact, not ${extra.join(", ")}.`);
  if (typeof until.contact !== "string" || until.contact === "") return refuse("missing-argument", "until needs contact: the part to touch, or any.");
  if (until.dir !== 1 && until.dir !== -1) return refuse("bad-argument", "until needs dir: 1 or -1, the joint's own sense or against it.");
  if (until.max !== undefined && (typeof until.max !== "number" || !Number.isFinite(until.max))) return refuse("bad-argument", "max is a number: degrees for a hinge, mm for a slide.");
  if (until.tolerance !== undefined && (typeof until.tolerance !== "number" || !Number.isFinite(until.tolerance))) return refuse("bad-argument", "tolerance is a number of mm.");
  if (until.exact !== undefined && typeof until.exact !== "boolean") return refuse("bad-argument", "exact is true or false.");
  const assemblies = this.liveAssemblies();
  const base = assemblyOf(assemblies, obj.id);
  if (!base) return refuse("no-assembly", "This part is in no assembly. model_place {to} puts it in one, and {joint} gives it a hinge or a slide.", undefined, NEXT.assembly);
  let against = "any";
  if (until.contact !== "any") {
    const other = this.find(until.contact);
    if (!other) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
    against = other.id;
  }
  const poseOf = (id: string) => this.find(id)?.modelPose;
  const solved = solveAssembly(base, poseOf, this.params).assembly;
  const name = (id: string) => shownName(this.find(id)?.name ?? id);
  const parts = contactParts.call(this, solved);
  // A seated spring is its mesh at each pose's length (docs/plan-spring.md §4). It and the parts its seats are on touch
  // by construction, so that pair is never a contact.
  const springOf = (id: string) => springParamsOfTree(this.find(id)?.tree);
  const shaped = springContactShape(solved, poseOf, springOf, SPRING_MESHES);
  // The shared solve a pose at a time, with a turn of the event loop every SWEEP_SLICE_MS: progress goes out, the reply
  // timer can hand the call to a job, and slice_cancel is heard. Nothing has moved yet, so a cancel changes nothing.
  const steps = firstContactSteps(solved, poseOf, parts, {
    object: obj.id, dir: until.dir, against, nameOf: name,
    ...(typeof until.max === "number" ? { max: until.max } : {}),
    ...(typeof until.tolerance === "number" ? { toleranceMm: until.tolerance } : {}),
    ...(shaped ? { shaped } : {}),
  });
  const signal = this.callContext.getStore()?.signal;
  const cancelled = (where: string) => refuse("cancelled", `model_place {until} was cancelled ${where}; nothing moved.`);
  let found: Exclude<ReturnType<typeof steps.next>["value"], number>;
  let last = Date.now();
  for (;;) {
    const step = steps.next();
    if (step.done) { found = step.value; break; }
    if (Date.now() - last > SWEEP_SLICE_MS) {
      this.noteStage(`until: ${step.value} poses tried`);
      await eventLoopTurn();
      last = Date.now();
      if (signal?.aborted) return cancelled(`after ${step.value} poses`);
    }
  }
  if ("reason" in found) return refuse("bad-placement", found.reason);
  const unit = found.kind === "hinge" ? "degrees" : "mm";
  const key = found.kind === "hinge" ? "angle" : "travel";
  const searched = { from: roundTo(found.searched.from, 6), to: roundTo(found.searched.to, 6), ...(found.searched.limit ? { limit: true } : {}) };
  const ignored = found.ignored.length ? { ignored: found.ignored.map((row) => ({ moving: row.moving, other: row.other, names: [name(row.moving), name(row.other)] })) } : {};
  if (!found.contact) {
    const stop = found.searched.limit ? ", where a joint limit stops it" : "";
    return refuse("no-contact", `Nothing is touched turning ${name(found.body)} from ${searched.from} to ${searched.to} ${unit}${stop}. Nothing moved.`, { searched, evaluations: found.evaluations, ...ignored });
  }
  const pair = found.pair!;
  const meshAnswer = found.mesh ?? { value: found.value, past: found.past!, clearanceMm: found.clearanceMm!, pair };
  // The answer to place: the shared solve's (the mesh pass, short of it by the chords on curved faces), or the kernel's.
  let placed = { value: found.value, assembly: found.assembly, angles: found.angles, past: found.past!, pair, clearanceMm: found.clearanceMm!, boundMm: found.boundMm ?? 0, check: "mesh" as "mesh" | "kernel" };
  // The kernel's word on the pair (section 6): at the mesh pass's answer, then backed off until it calls the pair clear
  // or a touch when it finds them crossing, within KERNEL_CALLS checks. Poses are put back after.
  let exact: Record<string, unknown> | undefined;
  if (until.exact !== false) {
    const a = this.find(pair.moving), b = this.find(pair.other);
    const saved = new Map(solved.members.flatMap((row) => { const one = this.find(row.object); return one ? [[one.id, copyPose(one.modelPose)] as const] : []; }));
    const turnedTo = (value: number) => {
      if (value === found.value) return { assembly: found.assembly, angles: found.angles };
      const turned = trainTurn(solved, found.body, value - found.from);
      return "reason" in turned || !shaped ? turned : { ...turned, assembly: shaped.solve(turned.assembly).assembly };
    };
    const springSolids = new SpringSolids(this, new Map());
    const measure = async (value: number): Promise<KernelVerdict | { reason: string }> => {
      const turned = turnedTo(value);
      if ("reason" in turned) return { reason: turned.reason };
      this.writeSolved(turned.assembly, "", false);
      springSolids.lengths = springsAtLength(this, turned.assembly);
      const measured = a && b ? await this.commonVolume(a, b, springSolids) : { reason: "Part gone." };
      if ("reason" in measured) return { reason: measured.reason };
      const volumeMm3 = Math.round(measured.volumeMm3 * 1000) / 1000;
      return { verdict: measured.volumeMm3 === 0 ? "clear" : exactVerdict(measured.volumeMm3, [measured.volumes[0], measured.volumes[1]]), volumeMm3 };
    };
    const started = Date.now();
    try {
      const kernel = await kernelContact(found, measure);
      if ("reason" in kernel) exact = { atContact: { measured: false, note: kernel.reason } };
      else {
        const past = await measure(meshAnswer.past);
        const backedOff = roundTo(kernel.backedOff, 6);
        exact = {
          atContact: kernel.at,
          meshAnswer: kernel.meshAnswer,
          past: "reason" in past ? { measured: false, note: past.reason } : past,
          agrees: kernel.meshAnswer.verdict !== "crossing",
          // The kernel placed it when it moved the joint, or confirmed a pose the margin chose; on flat faces it agrees.
          placed: kernel.reached && (found.mesh || kernel.meshAnswer.verdict === "crossing") ? "kernel" : "mesh",
          backedOff: { [unit]: backedOff, travelMm: Math.round(kernel.backedOffMm * 1e4) / 1e4 + 0 },
          kernelCalls: kernel.calls + 1,
          budget: KERNEL_CALLS,
          kernelMs: Date.now() - started,
        };
        if (exact.placed === "kernel" && kernel.value !== found.value) {
          const turned = turnedTo(kernel.value);
          if (!("reason" in turned)) {
            const meshes = shaped?.solve(turned.assembly).meshes;
            const partsThere = meshes ? parts.map((one) => { const mesh = meshes.get(one.object); return mesh ? { ...one, positions: mesh } : one; }) : parts;
            const gap = pairClearance(turned.assembly, poseOf, partsThere, pair.moving, pair.other);
            placed = { value: kernel.value, assembly: turned.assembly, angles: turned.angles, past: kernel.crossingAt ?? meshAnswer.past, pair, clearanceMm: "reason" in gap ? 0 : gap.mm, boundMm: "reason" in gap ? 0 : gap.boundMm ?? 0, check: "kernel" };
          }
        } else if (exact.placed === "kernel") placed = { ...placed, check: "kernel" };
      }
    } finally {
      for (const [id, pose] of saved) { const one = this.find(id); if (one) one.modelPose = pose as typeof one.modelPose; }
      await springSolids.close();
    }
  }
  if (signal?.aborted) return cancelled("after the kernel's check");
  let untilSprings: Record<string, unknown>[] = [];
  let untilSpringStopped: string | undefined;
  let untilDropped = "";
  // A seated spring that goes solid before the contact stops the joint there, as it stops a turn: the reply then says
  // where the joint stopped and that the contact was not reached.
  let springStopValue: number | undefined;
  if (placed.assembly.springs?.length) {
    const turned: Parameters<typeof followSpringsTurn>[1] = { assembly: placed.assembly, angles: placed.angles, clamped: false };
    const afterSprings = followSpringsTurn(solved, turned, found.body, placed.value - found.from, { poseOf, names: name }, springOf);
    if (afterSprings.blockedAtStart) return refuse("bad-placement", `${springSolidWords(afterSprings.blockedAtStart, name)} where ${name(found.body)} stands now. Nothing moved.`);
    placed = { ...placed, assembly: afterSprings.assembly, angles: afterSprings.angles };
    untilSprings = touchedSprings(solved, afterSprings.springs, poseOf, springOf, afterSprings.stoppedBy).map((row) => springReply(row, name));
    untilSpringStopped = afterSprings.stopped;
    for (const line of droppedSpringLines(afterSprings.dropped, name)) untilDropped += ` ${line}`;
    if (afterSprings.stoppedBy) {
      const joint = afterSprings.assembly.members.find((row) => row.object === found.body)?.joint;
      springStopValue = joint ? jointAt(joint) : found.from;
    }
  }
  this.remember("Pose");
  this.assemblies = assemblies.map((row) => (row.id === base.id ? placed.assembly : row));
  const moved = this.writeSolved(placed.assembly, "", true);
  this.autosaveDirty = true;
  const clearance = roundTo(placed.clearanceMm, 5);
  const value = roundTo(springStopValue ?? placed.value, 6);
  const bound = roundTo(placed.boundMm, 5);
  const meshPlaced = roundTo(meshAnswer.value, 6);
  const shortOf = found.mesh ? roundTo(Math.abs(meshAnswer.value - found.value), 6) : 0;
  // What the mesh pass alone can say on curved faces: how the pose stands to the facets' own contact.
  const marginNote = placed.check === "kernel" ? ""
    : found.mesh ? ` Curved faces there are meshed to within ${bound} mm of the true faces, so it stopped ${shortOf} ${unit} short of the facets' contact (${meshPlaced}): the true parts cannot overlap, and stand at most ${roundTo(clearance + bound, 5)} mm apart.`
    : found.marginKept === false ? ` Curved faces there are meshed to within ${bound} mm of the true faces and the parts already stood that close where it started, so this is the facets' contact: the true parts may overlap by up to ${roundTo(Math.max(0, bound - clearance), 5)} mm.`
    : "";
  const verdictOf = (row: unknown) => row as { verdict?: string; volumeMm3?: number; note?: string };
  let exactNote: string;
  if (!exact) exactNote = " The kernel was not asked (exact: false).";
  else if (exact.agrees === undefined) exactNote = ` The kernel could not measure the pair: ${String(verdictOf(exact.atContact).note ?? "")}`;
  else {
    const atMesh = verdictOf(exact.meshAnswer), here = verdictOf(exact.atContact), cost = `${String(exact.kernelCalls)} kernel checks, ${(Number(exact.kernelMs) / 1000).toFixed(1)} s`;
    if (exact.placed === "mesh") exactNote = ` The kernel finds ${String(atMesh.volumeMm3)} mm³ shared at the facets' contact (${meshPlaced}) and found no pose it calls clear within ${KERNEL_CALLS} checks: the pose is the mesh pass's, where the kernel finds ${String(here.volumeMm3)} mm³ (${String(here.verdict)}). ${cost}.`;
    else if (exact.agrees === false) exactNote = ` At the facets' contact (${meshPlaced}) the kernel finds ${String(atMesh.volumeMm3)} mm³ shared (the facets lie inside the true round face), so the joint backed off ${roundTo(Math.abs(meshAnswer.value - placed.value), 6)} ${unit} (at most ${String((exact.backedOff as { travelMm: number }).travelMm)} mm of travel) to where the kernel finds ${here.verdict === "clear" ? "no shared volume" : `${String(here.volumeMm3)} mm³, a touch`}. The pose is the kernel's, to ${found.toleranceMm} mm of travel; ${cost}.`;
    else if (found.mesh) exactNote = ` The kernel finds ${atMesh.verdict === "clear" ? "no shared volume" : `${String(atMesh.volumeMm3)} mm³, a touch,`} at the facets' contact, so the joint stands there rather than short of it. ${cost}.`;
    else if (verdictOf(exact.past).verdict === "clear") exactNote = " The kernel finds no shared volume at this pose, nor just past it: the facets meet a little before the true surfaces do, within the kernel's chord tolerance.";
    else exactNote = " The kernel finds no shared volume at this pose, and shared volume just past it.";
  }
  const rows = placed.angles.filter((row) => row.object !== found.body);
  const placedPair = placed.pair;
  return {
    ok: true,
    assembly: placed.assembly.name,
    object: obj.id,
    joint: found.body,
    [key]: value,
    contact: { moving: placedPair.moving, other: placedPair.other, names: [name(placedPair.moving), name(placedPair.other)], clearanceMm: clearance, boundMm: bound, toleranceMm: found.toleranceMm, past: roundTo(placed.past, 6), check: placed.check },
    ...(placed.value !== meshAnswer.value ? { mesh: { [key]: meshPlaced, past: roundTo(meshAnswer.past, 6), clearanceMm: roundTo(meshAnswer.clearanceMm, 5) } } : {}),
    searched,
    evaluations: found.evaluations,
    ...ignored,
    ...(rows.length ? { angles: rows } : {}),
    ...moved,
    ...(untilSprings.length ? { springs: untilSprings } : {}),
    ...(untilSpringStopped ? { stopped: untilSpringStopped } : {}),
    ...(exact ? { exact } : {}),
    ...(springStopValue !== undefined ? { reachedContact: false } : {}),
    note: springStopValue !== undefined
      ? `${untilSpringStopped} ${name(placedPair.moving)} would touch ${name(placedPair.other)} at ${roundTo(placed.value, 6)} ${unit}, past that stop.${untilDropped} One Undo puts it back.`
      : `${name(found.body)} turned to ${value} ${unit}, where ${name(placedPair.moving)} touches ${name(placedPair.other)} with ${clearance} mm left between the meshes (${placed.check === "kernel" ? "placed by the kernel" : `the mesh pass, to ${found.toleranceMm} mm`}).${marginNote}${exactNote}${untilDropped} One Undo puts it back.`,
  };
}

/**
 * The mesh pass over `obj`'s assembly. `toleranceMm` is how deep two meshes may overlap and still touch: model_check
 * {interference} gives the kernel's chord; the joint sweep keeps CONTACT_MM, since the exact pass measures what it finds.
 */
/** A part's mesh at its model pose, as Pose and the interference check see it: a solid's kernel mesh, else the plate mesh on its seat. */
function modelPlaced(part: PlateObject): { positions: Float32Array; pose: Affine } | null {
  const solid = !!part.solid && part.solid.positions.length >= 9;
  const positions = solid ? part.solid!.positions : part.source;
  if (positions.length < 9) return null;
  return { positions: positions instanceof Float32Array ? positions : new Float32Array(positions), pose: solid ? part.modelPose : thenPose(seatLift(part.seatMm), part.modelPose) };
}

/**
 * `measure {object, to}`: the nearest gap between two parts at their model poses, in mm, by the same computation as the
 * app's Measure between two parts in Model ("Nearest gap", `meshDistance` over the two meshes), and saying what it says:
 * meshes that meet or cross are 0 apart, and a part wholly inside another without touching it has its gap to that
 * part's inner faces.
 */
function partGap(s: Session, obj: PlateObject, input: Record<string, unknown>): Record<string, unknown> {
  const extra = ["a", "b", "faceA", "faceB", "frame"].filter((key) => input[key] !== undefined);
  if (extra.length) return refuse("conflicting-arguments", `to measures the nearest gap to another part; give ${extra.join(", ")} without to, for points or faces of one part.`);
  if (typeof input.to !== "string" || input.to === "") return refuse("bad-argument", "to is another part: its handle (obj_N) or its unique name.");
  const resolved = resolvePartRef(s.objects, input.to);
  if ("refusal" in resolved) return resolved.refusal;
  const other = s.find(resolved.id);
  if (!other) return refuse("no-object", `No part ${input.to} on the plate.`, undefined, NEXT.plate);
  if (other.id === obj.id) return refuse("bad-argument", "to names the same part; measure {object, a, b} or {faceA, faceB} measures within one part.");
  const a = modelPlaced(obj), b = modelPlaced(other);
  if (!a || !b) return refuse("bad-argument", `${shownName((a ? other : obj).name)} has no mesh to measure.`);
  const names = [shownName(obj.name), shownName(other.name)];
  const gap = meshDistance(a, b);
  // As the app says it: a solid with a curved face is meshed to within the chord.
  const curved = [obj, other].some((part) => !!part.solid?.faces.some((face) => face.kind !== "plane"));
  return { ok: true, object: obj.id, to: other.id, names, gapMm: Math.round(gap * 1e4) / 1e4, frame: "model", text: gapSentence(gap, curved ? MESH_TOLERANCE_MM : undefined), ...(gap === 0 ? { note: "The meshes meet or cross. model_check {interference, exact} says whether they share volume." } : {}) };
}

/** The parts of `assembly` as its checks read them: each mesh and where it stands, a seated spring at its length there. */
export function assembledMembers(s: Session, assembly: Assembly): { members: { part: PlateObject; positions: Float32Array; pose: Affine }[]; springs: Map<string, SpringAtLength> } {
  // A seated spring is its mesh at the length its seats give it (docs/plan-spring.md §4).
  const springs = springsAtLength(s, assembly);
  const members = assembly.members.flatMap((row) => {
    const part = s.find(row.object);
    if (!part) return [];
    const spring = springs.get(row.object);
    // A spring whose mesh at its length did not build is left out (and said), never read at its print length.
    if (spring && !spring.mesh) return [];
    const placed = spring?.mesh ? { positions: spring.mesh, pose: spring.solved.worldPose } : modelPlaced(part);
    return placed ? [{ part, ...placed }] : [];
  });
  return { members, springs };
}

function meshInterference(this: Session, obj: PlateObject, toleranceMm = CONTACT_MM): Record<string, unknown> {
  const assembly = assemblyOf(this.liveAssemblies(), obj.id);
  if (!assembly) return refuse("no-assembly", "This part is in no assembly. model_place {to} puts it in one.", undefined, NEXT.assembly);
  const { members: all, springs } = assembledMembers(this, assembly);
  const members = all.filter(({ part }) => !forShow(part));
  const pairs: Record<string, unknown>[] = [];
  let clear = 0;
  let fitted = 0;
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i]!;
      const b = members[j]!;
      if (fitOf(assembly, a.part.id, b.part.id)) {
        fitted += 1;
        continue;
      }
      const result = interference(a, b, { toleranceMm });
      // The mesh pass answers touch for any pair whose boxes meet and whose triangles do not cross. A touch here is
      // contact: the meshes come within toleranceMm of each other. Two parts whose boxes meet but whose meshes stay
      // farther apart (a pin in a corner of an L, a part across a gap) are clear.
      // A search bounded by the tolerance: a pair farther apart is clear whatever its distance, so none is paid for.
      const gapMm = result.verdict === "touch" && !result.nested ? meshDistanceWithin(a, b, toleranceMm) : 0;
      if (result.verdict === "clear" || gapMm === null) {
        clear += 1;
        continue;
      }
      pairs.push({
        a: a.part.id,
        b: b.part.id,
        names: [shownName(a.part.name), shownName(b.part.name)],
        verdict: result.verdict,
        ...(result.nested ? { nested: true } : {}),
        ...(result.verdict === "touch" && !result.nested ? { gapMm: Math.round(gapMm * 1e4) / 1e4 } : {}),
        ...(result.at ? { atMm: result.at.map((v) => Math.round(v * 100) / 100) } : {}),
      });
    }
  }
  const crossing = pairs.filter((row) => row.verdict === "crossing" || row.nested).length;
  return {
    ok: true,
    assembly: assembly.name,
    pass: "mesh",
    toleranceMm,
    pairs,
    clearPairs: clear,
    ...(fitted ? { fitsLeftOut: fitted } : {}),
    ...(springs.size ? { springs: [...springs.values()].map((row) => ({ object: row.solved.spring, name: shownName(this.find(row.solved.spring)?.name ?? row.solved.spring), lengthMm: Math.round(row.solved.length * 100) / 100 })) } : {}),
    note: (crossing > 0
      ? `${crossing} pair${crossing === 1 ? "" : "s"} share volume by the mesh: the meshes overlap deeper than ${toleranceMm} mm. Nothing is blocked: a press fit is meant to cross, and model_place {fit} says so once.`
      : `No pair shares volume by the mesh. A touch is two parts whose meshes come within ${toleranceMm} mm of each other (gapMm) or overlap no deeper than that: faces or edges resting on each other. Parts farther apart are clear.`) + (fitted ? ` ${leftOutSentence(fitted)}` : "") + (springs.size ? " Seated springs are checked at the length their seats give them here." : "") + [...springs.values()].filter((row) => !row.mesh).map((row) => ` ${shownName(this.find(row.solved.spring)?.name ?? row.solved.spring)} is drawn at its print length: its mesh at ${row.solved.length.toFixed(2)} mm did not build, so it was not checked.`).join(""),
  };
}

/** The tool shape of a boolean op, for a preview: it is drawn, never applied. */
async function ghostMesh(this: Session, obj: PlateObject, raw: unknown): Promise<Ghost | { reason: string }> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return { reason: tree.reason };
  if (!obj.solid) return { reason: "This solid could not be read." };
  const baked = this.bake(obj, raw);
  if ("reason" in baked) return { reason: baked.reason };
  if (baked.op.kind !== "boolean") return { reason: "A preview needs a boolean op." };
  const spec = baked.op as unknown as PrimitiveSpec;
  const mesh = toolMesh(spec);
  if (mesh.length < 9) return { reason: "That tool shape has no size." };
  return { mesh, touches: disjointBoolean(obj.solid.bounds, spec, baked.op.op) === null };
}

/**
 * `rays: [{point, direction} | {x, y}]` asks many rays of one solid in one call (in the audited sessions surface_at
 * was called 224 times, 194 of them right after another): `hits` has one row per ray, in order, each what a single
 * call answers without `ok` and `frame`; a ray that misses or is not a ray is {hit: false, reason}.
 */
function manyRays(solid: Parameters<typeof surfaceAtSolid>[0], input: Record<string, unknown>, frame: string): Record<string, unknown> | null {
  if (!Array.isArray(input.rays)) return null;
  if (input.point !== undefined || input.direction !== undefined || input.x !== undefined || input.y !== undefined) return refuse("conflicting-arguments", "surface_at takes rays, or one ray as point and direction or x and y, not both.");
  const hits = input.rays.map((ray) => {
    const { ok, ...rest } = surfaceAtSolid(solid, ray && typeof ray === "object" && !Array.isArray(ray) ? ray as Record<string, unknown> : {});
    return ok === false ? { hit: false, ...rest } : rest;
  });
  return { ok: true, frame, hits };
}

type RayIn = { origin: [number, number, number]; aim: [number, number, number] } | { reason: string };

/** One ray in the typed frame, or why it is not a ray. The same sentences as the mesh raycast. */
function rayIn(input: Record<string, unknown>, bounds: { min: number[]; max: number[] }): RayIn {
  const point = input.point === undefined ? null : readPoint(input.point);
  const direction = input.direction === undefined ? null : readPoint(input.direction);
  if (input.direction !== undefined && (!direction || !(Math.hypot(direction[0], direction[1], direction[2]) > 0))) return { reason: "The direction needs three numbers that are not all zero." };
  if (point) {
    if (!direction) return { reason: "A point needs a direction." };
    return { origin: point, aim: direction };
  }
  if (typeof input.x === "number" && typeof input.y === "number") return { origin: [input.x, input.y, bounds.max[2]! + 1], aim: direction ?? [0, 0, -1] };
  return { reason: "Give a point and a direction, or x and y." };
}

/** A kernel hit, in the solid's frame, written back into the typed frame. Distance is along the typed ray. */
function exactHit(pose: Affine, modelOrigin: [number, number, number], modelAim: [number, number, number], hit: Record<string, unknown>): Record<string, unknown> {
  if (hit.hit !== true || !Array.isArray(hit.point) || !Array.isArray(hit.normal)) return hit;
  const point = typedPoint(pose, hit.point as number[]).map((v: number) => roundTo(v, 6));
  const normal = typedDir(pose, hit.normal as number[]).map((v: number) => roundTo(v, 6));
  const len = Math.hypot(modelAim[0], modelAim[1], modelAim[2]);
  const unit = [modelAim[0] / len, modelAim[1] / len, modelAim[2] / len];
  const distanceMm = roundTo((point[0]! - modelOrigin[0]) * unit[0]! + (point[1]! - modelOrigin[1]) * unit[1]! + (point[2]! - modelOrigin[2]) * unit[2]!, 6);
  return { ...hit, point, normal, distanceMm, exact: true };
}

function typedBounds(solid: { positions: ArrayLike<number>; bounds: { min: number[]; max: number[] } }, pose: Affine): { min: number[]; max: number[] } {
  if (solid.positions.length >= 9) return typedView(solid as Parameters<typeof typedView>[0], pose).bounds;
  if (isIdentity(pose)) return solid.bounds;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const [x0, y0, z0] = solid.bounds.min;
  const [x1, y1, z1] = solid.bounds.max;
  for (const corner of [[x0, y0, z0], [x1, y0, z0], [x0, y1, z0], [x1, y1, z0], [x0, y0, z1], [x1, y0, z1], [x0, y1, z1], [x1, y1, z1]]) {
    const at = applyPose(pose, corner as [number, number, number]);
    for (let axis = 0; axis < 3; axis += 1) {
      if (at[axis]! < min[axis]!) min[axis] = at[axis]!;
      if (at[axis]! > max[axis]!) max[axis] = at[axis]!;
    }
  }
  return { min, max };
}

/**
 * Rays on the solid the tree already holds, through the kernel's curve-face intersector. Null when this engine has
 * no such answer (the stand-in), so the caller falls back to the mesh. A miss is an answer, not null.
 */
async function exactSurface(this: Session, obj: PlateObject, input: Record<string, unknown>, frame: string): Promise<Record<string, unknown> | null> {
  if (!obj.tree || !obj.solid) return null;
  const many = Array.isArray(input.rays);
  if (many && (input.point !== undefined || input.direction !== undefined || input.x !== undefined || input.y !== undefined)) {
    return refuse("conflicting-arguments", "surface_at takes rays, or one ray as point and direction or x and y, not both.");
  }
  const pose = typedPoseOf(obj);
  const bounds = typedBounds(obj.solid, pose);
  const source: unknown[] = many ? (input.rays as unknown[]) : [input];
  const rows: RayIn[] = source.map((ray) => rayIn(ray && typeof ray === "object" && !Array.isArray(ray) ? ray as Record<string, unknown> : {}, bounds));
  if (!many && "reason" in rows[0]!) return refuse("bad-argument", rows[0].reason);
  const inv = inversePose(pose);
  const payload: number[][] = [];
  const at: number[] = [];
  rows.forEach((row, index) => {
    if ("reason" in row) return;
    const origin = applyPose(inv, row.origin);
    const aim = turnDir(inv, row.aim);
    payload.push([origin[0], origin[1], origin[2], aim[0], aim[1], aim[2]]);
    at.push(index);
  });
  if (payload.length === 0) return { ok: true, frame, hits: rows.map((row) => ({ hit: false, reason: (row as { reason: string }).reason })) };
  let raw: Record<string, unknown>;
  try {
    raw = await this.treeCall({ call: "surfaceAt", key: obj.tree.key, node: obj.tree.current, rays: payload }, "read");
  } catch {
    return null;
  }
  const hits = raw.hits;
  if (!Array.isArray(hits) || hits.length !== payload.length) return null;
  const out: Record<string, unknown>[] = rows.map((row) => ("reason" in row ? { hit: false, reason: row.reason } : { hit: false, reason: "The ray misses the solid." }));
  hits.forEach((hit, index) => {
    const row = rows[at[index]!]!;
    if ("reason" in row || !hit || typeof hit !== "object") return;
    out[at[index]!] = exactHit(pose, row.origin, row.aim, hit as Record<string, unknown>);
  });
  if (many) return { ok: true, frame, exact: true, hits: out };
  return { ok: true, frame, exact: true, ...out[0]! };
}

async function surfaceAt(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  // --- R-B. A mesh has no solid: the ray meets its triangles where the plate holds them.
  if (this.meshBlock(obj)) {
    const placed = this.placed(obj);
    const mesh = { positions: placed.positions, triangles: new Uint32Array(0), bounds: { min: [...placed.bounds.min], max: [...placed.bounds.max] } } as Parameters<typeof surfaceAtSolid>[0];
    const many = manyRays(mesh, input, "plate");
    if (many) return many;
    const hit = surfaceAtSolid(mesh, input);
    return hit.ok === false ? hit : { ...hit, frame: "plate" };
  }
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (!obj.solid) return refuse("solid-unreadable", "This solid could not be read.");
  const frame = obj.frame ?? "model";
  // A solid's ray is the exact B-rep. The stand-in engine has no intersector, and then the mesh answers as before.
  const exact = await exactSurface.call(this, obj, input, frame);
  if (exact) return exact;
  if (this.meshPending.has(obj.id)) {
    const why = await ensureMeshes(this);
    if (why) return refuse("model-unavailable", why);
  }
  if (!obj.solid) return refuse("solid-unreadable", "This solid could not be read.");
  const view = typedView(obj.solid, typedPoseOf(obj));
  return manyRays(view, input, frame) ?? { ...surfaceAtSolid(view, input), frame };
}

/** Gear pairs that include `obj`, from each solid's own gear and its fused gear steps. The volume check is unchanged. */
function gearPairs(objects: readonly PlateObject[], objectId: string) {
  const gears = objects.flatMap((part) => (part.tree ? gearsInTree(part.tree, part.modelPose, part.id, shownName(part.name)) : []));
  return gearPairRows(gears, objectId);
}

async function modelCheck(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const reply = await modelCheckBody.call(this, obj, input);
  // A sweep answers about its hinge; the gear pairs ride only on the other checks' replies.
  if (reply.ok !== true || input.sweep !== undefined || input.kicad !== undefined || input.shadow !== undefined || input.assembly === true) return reply;
  const gears = gearPairs(this.objects, obj.id);
  return gears.length > 0 ? { ...reply, gears } : reply;
}

async function modelCheckBody(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (input.sweep !== undefined) {
    if (input.interference === true) return refuse("conflicting-arguments", "Sweep a joint or check interference, not both.");
    if (input.kicad !== undefined) return refuse("conflicting-arguments", "Sweep a joint or check against KiCad, not both.");
    const spec = input.sweep as Record<string, unknown>;
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) return refuse("bad-argument", "sweep is {from, to, step}, angles in degrees.");
    return this.jointSweep(obj, spec);
  }
  if (input.kicad !== undefined) {
    if (input.interference === true) return refuse("conflicting-arguments", "Check against KiCad or check interference, not both.");
    // docs/plan-kicad-parts.md section 8: the KiCad model check replaces the print checks; it reads design space.
    return this.kicadModelCheck(obj, input.kicad);
  }
  if (input.shadow !== undefined) return shadowCheck(this, obj, input.shadow);
  if (input.assembly === true) {
    if (input.interference === true) return refuse("conflicting-arguments", "Check whether the assembly can go together or check interference, not both.");
    return assemblyCheck(this, obj);
  }
  if (input.interference === true) return this.interferenceCheck(obj, input.exact === true, input.crossingsOnly === true);
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (!obj.solid || obj.solid.positions.length < 9) return refuse("solid-unreadable", "This solid could not be read.");
  const printer = this.printer();
  const checked = checkReply(obj.solid.positions, obj.orient, obj.scale, { name: printer.name, bedMm: [printer.bedX, printer.bedY, printer.bedZ], nozzleMm: this.library.nozzleMm, belt: printer.kind === "belt" ? printer.belt : null }, input, obj.solid.triangles);
  const exact = await this.readExact(obj);
  const base = typeof exact === "number" ? { ...checked, volumeMm3: exact } : checked;
  if (input.surfaces !== true || base.ok !== true) return base;
  // surfaces was asked: when it cannot be given, the reply says why instead of answering as a plain check.
  const notInspected = (why: string) => ({ ...base, surfaces: `Not inspected: ${why}` });
  if (!obj.tree) return notInspected("this part has no solid history, only a mesh, so there are no surfaces to read.");
  const raw = await this.treeCall({
    call: "surfaceInspect",
    key: obj.tree.key,
    node: obj.tree.current,
    chordMm: CHORD,
    curvature: false,
    isoparms: false,
  }, "check");
  const decoded = decodeSurfaceInspect(raw);
  if (typeof decoded === "string") return notInspected(`the modeler could not read this part's surfaces (${decoded}).`);
  const warnings = Array.isArray(base.warnings) ? [...(base.warnings as string[])] : [];
  if (decoded.continuity.gaps > 0) {
    warnings.push(`${decoded.continuity.gaps} shared edge${decoded.continuity.gaps === 1 ? "" : "s"} have a surface gap (max ${decoded.continuity.maxGapMm.toFixed(3)} mm).`);
  }
  const minWall = typeof input.minWallMm === "number" && input.minWallMm > 0 ? input.minWallMm : this.library.nozzleMm * 2;
  if (decoded.surfaceHealth.minRadiusMm !== undefined && decoded.surfaceHealth.minRadiusMm < minWall) {
    warnings.push(`Tightest surface bend radius is ${decoded.surfaceHealth.minRadiusMm.toFixed(2)} mm (face ${decoded.surfaceHealth.tightestFace ?? "?"}), tighter than ${minWall.toFixed(2)} mm: Shell or thick offsets may self-intersect.`);
  }
  return {
    ...base,
    continuity: listedContinuity(decoded.continuity, input.detail === true),
    surfaceHealth: decoded.surfaceHealth,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** A probe, and what the edit would do to the solid when the modeler sent the result back. */
async function probeMeasured(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  this.lastPreview = null;
  const out = await this.probe(obj, input.op, input.node, true);
  if (out.ok !== true || !obj.solid) return out;
  const op = out.stored as ModelOp | undefined;
  const before = solidMetrics(obj.solid);
  const lastPreview = this.lastPreview;
  let after: SolidMetrics | null = null;
  if (op?.kind === "scale") {
    const f = op.factor;
    const box = obj.solid.bounds;
    after = { volumeMm3: before.volumeMm3 * f ** 3, bbox: { min: box.min.map((v) => v * f) as [number, number, number], max: box.max.map((v) => v * f) as [number, number, number] }, shellCount: before.shellCount };
  } else if (op?.kind === "setOrigin") {
    // --- docs/plan-kicad-parts.md D7. The same shape, moved and turned: its mesh through the step gives the new box.
    const moved = boundsOf(setOriginPositions(obj.solid.positions, op.point, op.turn));
    after = { volumeMm3: before.volumeMm3, bbox: { min: moved.min, max: moved.max }, shellCount: before.shellCount };
  } else if (lastPreview) {
    after = solidMetrics(lastPreview);
  }
  if (input.node !== undefined && this.nodeOf(obj, input.node) !== obj.tree?.current) return out;
  // model_apply judges the built step with the step guard; the probe has the same result in hand, so it says the same.
  const guarded = op && lastPreview && op.kind !== "group" ? stepGuard(op, obj.solid, lastPreview, typedPoseOf(obj)) : null;
  if (guarded) return { ...out, ok: false, code: "step-guard", ...guarded };
  const measured = probeMetrics(before, after);
  return { ...out, ...(measured.warning ? { reason: `${String(out.reason)} ${measured.warning}`, warning: measured.warning } : {}), metrics: measured.metrics };
}

function model(this: Session, name: string, input: Record<string, unknown>): Record<string, unknown> | Promise<Record<string, unknown>> {
  if (name === "model_place" && Array.isArray(input.objects)) return this.modelPlaceMany(input);
  let requested = typeof input.object === "string" ? input.object : "";
  if (name === "model_place" && requested === "" && input.bearing && typeof input.bearing === "object" && !Array.isArray(input.bearing)) {
    const bRef = (input.bearing as Record<string, unknown>).bearing;
    if (typeof bRef === "string" && bRef !== "") requested = bRef;
  }
  if (name === "model_place" && requested !== "") {
    const resolved = resolvePartRef(this.objects, requested);
    if ("refusal" in resolved) return resolved.refusal;
    if (resolved.id !== requested) {
      requested = resolved.id;
      input = { ...input, object: requested };
    }
  }
  // --- Split to print (D12). An export target's piece is off the plate and still a part to model.
  const obj = this.find(requested !== "" ? requested : this.selected) ?? this.piecesOffPlate.find((row) => row.id === requested && this.exportCut(row) !== null) ?? null;
  if (!obj) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
  const tool = Object.hasOwn(MODEL_TOOLS, name) ? MODEL_TOOLS[name] : undefined;
  if (!tool) throw new ProtocolError(`There is no tool named ${name}.`);
  return tool(this, obj, input);
}

/** The most one section call may take, whatever the modeler's timeout: about 5 s a plane on a 680 mm imported part. */
const SECTION_BUDGET_MS = 30_000;

/**
 * How long one modeler call may run before the server kills the modeler, which closes every open tree. --- 3.1 F9.
 * It is longer than the engine's own 60 s limit on a new step, which stops a slow boolean or blend cleanly with a
 * refusal: at 30 s the server killed first, and a 3,000-face join came back as treeLost instead of a sentence.
 */
function modelTimeoutMs(this: Session): number {
  const raw = Number(process.env.LIME_MCP_MODEL_TIMEOUT_S);
  const seconds = Number.isFinite(raw) && raw > 0 ? raw : 90;
  return seconds * 1000;
}

/** The steps from the root to `node`, a group's counted one by one: what a goto there may replay. */
function stepsTo(this: Session, tree: ModelTree, node: number): number {
  return pathTo(tree, node).reduce((sum, id) => {
    const op = tree.nodes.get(id)?.op;
    return sum + (op ? 1 : 0) + (op?.kind === "group" ? op.steps.length : 0);
  }, 0);
}

/** A call that replays `steps` steps (a group's count as many): two seconds each, at least the one-call limit. */
function replayBudgetMs(this: Session, steps: number): number {
  return Math.max(this.modelTimeoutMs(), steps * 2000);
}

function runawayMessage(this: Session, kind: string, budgetMs: number): string {
  const seconds = Math.max(1, Math.round(budgetMs / 1000));
  if (kind === "preview") return `This mesh did not finish opening in ${seconds} s. Nothing changed.`;
  if (kind === "section") return `This section did not finish in ${seconds} s, so it was stopped. A plane cut is quick on a sound solid, so this one is likely damaged: model_check lists edges where pieces meet only along a line and walls too thin to print. Undo the step that made them.`;
  const name = kind === "fillet" || kind === "chamfer" ? kind : "edit";
  return `This ${name} did not finish in ${seconds} s. Nothing changed. Try a smaller size or fewer edges.`;
}

/** --- R-C. The sentence for a call whose kernel process ended under it. */
function crashMessage(this: Session, kind: string, why: string): string {
  if (kind === "preview") return `This mesh stopped the kernel while opening (${why}). Nothing changed.`;
  if (kind === "loft") return `The loft stopped the kernel (${why}). Nothing changed. Make it in shorter pieces: at most 4 sections each, each piece starting at the section the last one ended on.`;
  if (kind === "shell") return `The shell stopped the kernel (${why}). Nothing changed. To hollow a loft, cut an inner loft instead.`;
  const name = kind === "open" ? "history" : kind;
  return `This ${name} stopped the kernel (${why}). Nothing changed. Try a smaller size or fewer pieces.`;
}

/**
 * A native call on a worker. The timer runs on this thread, so a blocked call can be cut off.
 * `onRunaway` replaces the stuck worker; by default that is the modeler, which drops the open trees.
 */
async function withBudget<T>(this: Session, kind: string, work: () => T | Promise<T>, onRunaway: () => Promise<void> = () => this.loseTrees(), budgetMs?: number): Promise<T> {
  const budget = budgetMs ?? this.modelTimeoutMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rss: ReturnType<typeof setInterval> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new ModelRunaway(this.runawayMessage(kind, budget))), budget);
      const cap = Number(process.env.LIME_MCP_MODEL_RSS_MB);
      if (Number.isFinite(cap) && cap > 0) {
        rss = setInterval(() => {
          if (process.memoryUsage().rss / (1024 * 1024) > cap) reject(new ModelRunaway(this.runawayMessage(kind, budget)));
        }, 1000);
      }
      Promise.resolve(work()).then(
        resolve,
        (err: unknown) => reject(err instanceof Error ? err : new ProtocolError("The modeler did not answer.")),
      );
    });
  } catch (err) {
    if (err instanceof ModelRunaway) {
      await onRunaway();
      throw err;
    }
    // --- R-C. The process under the call ended (a kernel crash, a stack overflow, its memory cap). It is a refusal,
    // as a runaway is: the open trees are dropped and built again on next use, and the step never happened.
    if (err instanceof EngineStopped) {
      await onRunaway();
      throw new ModelRunaway(this.crashMessage(kind, err.why), true);
    }
    throw new ProtocolError(err instanceof Error ? err.message : "The modeler did not answer.");
  } finally {
    if (timer) clearTimeout(timer);
    if (rss) clearInterval(rss);
  }
}

/** A timed-out mesh preview is replaced. The modeler and its open trees are left alone. */
async function resetPreview(this: Session): Promise<void> {
  try {
    await this.ask(this.engine.resetPreview?.());
  } catch {
    // The next preview starts a fresh worker either way.
  }
}

/** A timed-out modeler is replaced. Open trees are dropped; the last committed bytes stay. */
async function loseTrees(this: Session): Promise<void> {
  try {
    await this.ask(this.engine.resetModeler());
  } catch {
    // The next model call starts a fresh modeler either way.
  }
  // Each history stays; its tree is built again from the root and ops when it is next used. A piece's tree, which
  // starts from another tree's split, reopens from its plate bytes as before.
  for (const obj of [...this.objects, ...this.toolsOffPlate, ...this.piecesOffPlate]) {
    obj.probes = new Map();
    if (obj.tree && obj.tree.root.kind !== "piece") obj.treeStale = true;
    else {
      obj.tree = null;
      obj.solid = null;
    }
  }
}

function lostReply(this: Session, err: unknown): Record<string, unknown> | null {
  if (!(err instanceof ModelRunaway)) return null;
  return refuse("model-runaway", err.message, { treeLost: true, treeNote: `${err.crashed ? "The modeler stopped" : "The modeler did not answer, so it was restarted"}, which closed every open history in it. Nothing applied is lost: each history is built again from its first solid and its steps on its next use, which takes a while on a long one.` });
}

async function treeCall(this: Session, body: Record<string, unknown>, label = "edit", budgetMs?: number): Promise<Record<string, unknown>> {
  const op = body.op && typeof body.op === "object" ? body.op as { kind?: unknown } : null;
  const kind = typeof op?.kind === "string" ? op.kind : label;
  // A profiled recipe run asks the bridge for its own kernel timing (mesh-end.ts); any other call is sent as it was.
  const tap = this.kernelTap;
  // A recipe's step that was built before with the same history is handed back (docs/plan-build-wins.md, W1).
  const asked = this.recipeDepth > 0 ? { reuse: true, run: this.recipeSteps.run, ...body } : body;
  const sent = tap ? JSON.stringify({ timing: true, ...asked }) : JSON.stringify(asked);
  const started = tap ? performance.now() : 0;
  const text = await this.withBudget(kind, () => this.engine.modelTree(sent), undefined, budgetMs);
  const waited = tap ? performance.now() - started : 0;
  let reply: Record<string, unknown>;
  try {
    reply = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ProtocolError("The modeler returned a damaged reply.");
  }
  if (tap) noteTreeCall(tap, waited, reply);
  if (this.recipeDepth > 0 && (body.call === "apply" || body.call === "open") && reply.error === undefined) {
    this.recipeSteps.asked += 1;
    if (reply.reused === true) this.recipeSteps.reused += 1;
  }
  delete reply.reused;
  const error = typeof reply.error === "string" ? reply.error : "";
  if (error.includes("was not found") || error.includes("Could not load the Open CASCADE bridge")) {
    throw new ProtocolError(occtHint(error));
  }
  return reply;
}

/**
 * The plate's step's saved solid, for a whole tree to build from instead of replaying every step above it: only one in
 * the binary format, which is that step exactly. The engine refuses one that is not the step, and replays instead.
 */
function seedOf(this: Session, obj: PlateObject, tree: ModelTree): { node: NodeId; bytes: Uint8Array } | null {
  const node = obj.platedNode;
  if (!obj.brep || !isBrep(obj.brep) || node === null || node === 0 || !tree.nodes.has(node)) return null;
  return { node, bytes: obj.brep };
}

/** STEP bytes the bridge returns. A missing `bytesBase64` is a failed export. */
function stepBytes(this: Session, reply: Record<string, unknown>): Uint8Array | null {
  if (typeof reply.bytesBase64 !== "string" || reply.bytesBase64 === "") return null;
  const bytes = base64ToBytes(reply.bytesBase64);
  if (!bytes || bytes.byteLength === 0) return null;
  if (typeof reply.byteLength === "number" && reply.byteLength !== bytes.byteLength) return null;
  return bytes;
}

async function ensureTree(this: Session, obj: PlateObject, depth = 0): Promise<ModelTree> {
  if (obj.tree && obj.treeStale) {
    const rebuilt = await this.rebuildStale(obj, depth);
    if (rebuilt) return rebuilt;
    // A history that will not build again falls back to what it did before a restart kept histories: the plate's
    // STEP or mesh, opened as a new root.
    obj.tree = null;
    obj.solid = null;
    obj.treeStale = false;
    if (obj.bytes.byteLength === 0 && !obj.brep) throw new ProtocolError("The modeler was restarted and this solid's history did not build again. It was never committed, so nothing is left to open.");
  }
  if (obj.tree) return obj.tree;
  const key = `mcp-${obj.id}`;
  const source = obj.brep ?? obj.bytes;
  const bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer;
  const root = { kind: "step" as const, name: obj.brep ? stepFileName(obj.fileName) : obj.fileName, bytes };
  const reply = await this.treeCall(openRequest(key, root, CHORD));
  const error = typeof reply.error === "string" ? reply.error : "";
  if (error) throw new ProtocolError(plainModelError(error));
  obj.tree = newTree(key, root, obj.name, null);
  obj.solid = solidView(reply);
  return obj.tree;
}

/**
 * A history the restarted modeler lost, built again at its current step: the tools its joins name first, then the
 * whole tree, with a budget for every step in it. Null when it does not build.
 */
async function rebuildStale(this: Session, obj: PlateObject, depth: number): Promise<ModelTree | null> {
  const tree = obj.tree;
  if (!tree || tree.root.kind === "piece" || depth > 8) return null;
  for (const node of tree.nodes.values()) {
    if (node.op?.kind !== "join") continue;
    const tool = this.byTreeKey(node.op.tool.key);
    if (tool && tool !== obj && tool.treeStale) {
      try {
        await this.ensureTree(tool, depth + 1);
      } catch {
        return null;
      }
    }
  }
  // --- A9. The same step count as an open: groups are one node but many kernel steps. ---
  const budget = Math.max(this.modelTimeoutMs(), modelSteps(tree) * 2000);
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(wholeTreeRequest(tree, tree.root, tree.current, obj.stepTolerance || CHORD, { seed: this.seedOf(obj, tree) }), "open", budget);
  } catch (err) {
    if (err instanceof ModelRunaway) return null;
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) return null;
  obj.treeStale = false;
  const solid = solidView(reply);
  if (solid) obj.solid = solid;
  return tree;
}

/** solid_new's centre, once the schema has accepted it: the bounding-box centre the root is shifted to. */
function askedCentre(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== "number" || !Number.isFinite(n))) return undefined;
  return [value[0] as number, value[1] as number, value[2] as number];
}

/** `solid_new` says `kind` for a fastener. Stored JSON and a boolean say `partKind`, because `kind` is the op tag. */
function fastenerArgs(input: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | Refusal {
  if (input.primitive !== "part") return { ok: true, args: input };
  const named = input.kind;
  const stored = input.partKind;
  if (typeof named === "string" && typeof stored === "string" && named !== stored) return refuse("conflicting-arguments", "Give kind or partKind, not two different ones.");
  const next = { ...input };
  if (typeof named === "string" && stored === undefined) next.partKind = named;
  delete next.kind;
  return { ok: true, args: next };
}

/**
 * --- Organic surfaces S6. A part whose root is a surface: `solid_new {feature}` with a nurbsSurface or a sheet op, as
 * the app's NURBS tool makes one (src/app/model/create.ts createFeatureSolid: an `open` of a feature root). A model_apply
 * of either kind needs a part that is not a closed solid, and a sheet op on a solid keeps the solid's faces, so this is
 * the way to start from a surface. The feature is baked as model_apply bakes it, in the part's own frame.
 */
const FEATURE_ROOTS = new Set(["extrude", "revolve", "loft", "sweep", "nurbsSurface", "sheet"]);

async function featureSolidNew(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (input.primitive !== undefined || input.gear !== undefined || input.coupon !== undefined || input.kind !== undefined) {
    return refuse("conflicting-arguments", "Give a feature or a primitive, gear, part or coupon, not both.");
  }
  if (input.centre !== undefined) return refuse("bad-argument", "solid_new's centre places a primitive; a feature starts in its own frame.");
  const feature = input.feature as Record<string, unknown>;
  // A gear or a primitive said as model_apply says it, with nothing there yet to join: the same as solid_new {gear} or {primitive}.
  if (feature.kind === "gear" || feature.kind === "boolean") {
    const { kind, op, label: _label, centre, turn, ...own } = feature;
    if (op !== undefined && op !== "fuse") return refuse("bad-op", "A part starts with something added. Leave op out, or give fuse.");
    if (own.origin !== undefined) return refuse("bad-op", "Place a first gear or primitive with centre, not origin.");
    return this.solidNew({ ...(input.name !== undefined ? { name: input.name } : {}), ...(centre !== undefined ? { centre } : {}), ...(turn !== undefined ? { turn } : {}), ...(kind === "gear" ? { gear: own } : own) });
  }
  if (typeof feature.kind !== "string" || !FEATURE_ROOTS.has(feature.kind)) {
    return refuse("bad-op", "solid_new's feature is an extrude, a revolve, a loft, a sweep, a gear, a boolean fuse of a primitive, a nurbsSurface or a sheet.");
  }
  const problem = organicFirstProblem(feature, "feature") ?? validate(OP_SCHEMA, feature, "feature") ?? organicProblem(feature, "feature") ?? nurbsSurfaceProblem(feature, "feature");
  if (problem) return refuse("bad-op", problem);
  const ctx = { pose: IDENTITY_POSE, solid: null, plane: GLOBAL_WORKPLANE, expand: () => ({ faces: [], faceBy: () => ({ reason: "A part that starts from a surface has no faces to pick yet." }) }) as never, nodeOf: () => null, hasNode: () => false };
  const baked = bakeOp(feature, ctx);
  if ("reason" in baked) return refusePartReason(baked.reason, "bad-op");
  if (!isFeatureOp(baked.op)) return refuse("bad-op", "solid_new's feature is an extrude, a revolve, a loft, a sweep, a gear, a boolean fuse of a primitive, a nurbsSurface or a sheet.");
  this.seq += 1;
  const id = `obj_${this.seq}`;
  const key = `mcp-${id}`;
  const root = { kind: "feature" as const, op: baked.op };
  const reply = await this.treeCall(openRequest(key, root, CHORD));
  const error = typeof reply.error === "string" ? reply.error : "";
  if (error) return refuse("kernel-refused", plainModelError(error, "create"));
  const name = this.givenName(input.name) ?? featureObjectName(this.objects.map((row) => row.name), baked.op.kind);
  const obj: PlateObject = {
    id,
    name,
    fileName: `${baked.op.kind}.step`,
    bytes: new Uint8Array(),
    source: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    triangles: 1,
    orient: [...ID_MATRIX],
    scale: 1,
    centered: true,
    offset: { x: 0, y: 0, z: 0 },
    seatMm: 0,
    stepTolerance: STEP,
    modelPose: IDENTITY_POSE,
    workplane: GLOBAL_WORKPLANE,
    tree: newTree(key, root, name, null),
    solid: solidView(reply),
    probes: new Map(),
    ...noPaint(),
    objectSettings: {},
    platedNode: null,
  };
  this.objects.push(obj);
  this.selected = obj.id;
  const open = Array.isArray(reply.nakedEdges) ? reply.nakedEdges.length : 0;
  return {
    ok: true,
    object: obj.id,
    fingerprint: obj.solid?.fingerprint ?? null,
    bounds: obj.solid?.bounds ?? null,
    frame: "part",
    root: baked.op.kind,
    ...(open > 0 ? { openEdges: open, note: "An open sheet: thicken it or sew it shut before it can be printed." } : {}),
    ...planeAxesEcho(baked.typed as unknown as Record<string, unknown>),
  };
}

async function solidNew(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (input.feature !== undefined) return this.featureSolidNew(input);
  // A gear: the gear op's fields (guide {kind:"gear"}), its base on Z = 0, centred on its axis.
  const gear = input.gear && typeof input.gear === "object" ? (input.gear as Record<string, unknown>) : null;
  if (gear && input.primitive !== undefined) return refuse("bad-argument", "Give a primitive or a gear, not both.");
  const prepared = fastenerArgs(input);
  if (!prepared.ok) return prepared;
  const centre = askedCentre(input.centre);
  const args = { ...prepared.args };
  delete args.centre;
  const refusedTurn = sphereTurnRefusal(gear ? "gear" : input.primitive, input.turn);
  if (refusedTurn) return refuse("bad-argument", refusedTurn);
  const turn = askedTurn(input.turn) ?? [0, 0, 0];
  const typed = gear ? primitiveFrom({ ...gear, primitive: "gear", origin: [0, 0, 0], turn }, "gear") : primitiveFrom(args);
  if ("reason" in typed) return refusePartReason(typed.reason, "bad-argument");
  if (typed.seat) return refuse("bad-argument", "A bearing seat is a cut: use Boolean → Cut.");
  const gearWhy = gear ? gearRefusal(gearOf(typed)!, typed.height) : null;
  if (gearWhy) return refuse("bad-argument", gearWhy);
  const kind = typed.primitive;
  const spec = solidNewRoot(typed, centre);
  this.seq += 1;
  let resolvedBearing: ReturnType<typeof resolveBearing> | null = null;
  if (kind === "part" && typed.partKind === "bearing") {
    resolvedBearing = resolveBearing(bearingInput(typed));
    if ("reason" in resolvedBearing) {
      return refuse("refused", resolvedBearing.reason);
    }
  }
  const id = `obj_${this.seq}`;
  const key = `mcp-${id}`;
  // A part's model_describe box is the mesh box. 0.01 mm keeps that box within 0.02 mm of the analytic solid.
  const chord = kind === "part" ? 0.01 : CHORD;
  const reply = await this.treeCall({ ...newSolidRequest(key, typed, chord, centre), primitive: spec });
  const error = typeof reply.error === "string" ? reply.error : "";
  if (error) return refuse("kernel-refused", plainModelError(error, "create"));
  const obj: PlateObject = {
    id,
    name: this.givenName(input.name) ?? kind,
    fileName: `${kind}.step`,
    bytes: new Uint8Array(),
    source: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    triangles: 1,
    orient: [...ID_MATRIX],
    scale: 1,
    centered: true,
    offset: { x: 0, y: 0, z: 0 },
    seatMm: 0,
    stepTolerance: kind === "part" ? 0.01 : STEP,
    modelPose: IDENTITY_POSE,
    workplane: GLOBAL_WORKPLANE,
    tree: newTree(key, { kind: "primitive", solid: spec }, kind, null, input.description),
    solid: solidView(reply),
    probes: new Map(),
    ...noPaint(),
    objectSettings: {},
    platedNode: null,
    // The switch's start value, here only: no later edit changes it (docs/plan-dont-print.md, D4).
    ...(usuallyBought(typed) ? { dontPrint: true as const } : {}),
  };
  this.objects.push(obj);
  this.selected = obj.id;
  if (kind === "part" && typed.partKind === "spring") {
    const resolved = resolveSpring(typed);
    if (!("reason" in resolved)) {
      const { params, sizing } = resolved;
      return {
        ok: true,
        object: obj.id,
        name: obj.name,
        fingerprint: obj.solid?.fingerprint ?? null,
        bounds: obj.solid?.bounds ?? null,
        frame: "part",
        spring: {
          active: sizing.active,
          solidHeight: sizing.solidHeight,
          minLength: sizing.minLength,
          pitch: sizing.pitch,
          helixDeg: sizing.helixDeg,
          outside: sizing.outside,
          inside: sizing.inside,
          index: sizing.index,
          rate: sizing.rate,
          rateFrom: sizing.rateFrom,
          printLength: sizing.printLength,
        },
        note: springReplyNote(obj.name, params, sizing),
      };
    }
  }
  if (resolvedBearing && !("reason" in resolvedBearing)) {
    const resolved = resolvedBearing;
    const kin = bearingKinematics(resolved);
    return {
      ok: true,
      object: obj.id,
      name: obj.name,
      fingerprint: obj.solid?.fingerprint ?? null,
      bounds: obj.solid?.bounds ?? null,
      frame: "part",
      bearing: {
        name: resolved.name,
        rolling: resolved.rolling,
        bore: resolved.bore,
        outer: resolved.outer,
        width: resolved.width,
        variant: resolved.variant,
        ...(resolved.clearance !== undefined ? { clearance: resolved.clearance } : {}),
        shields: resolved.shields,
        cage: resolved.cage,
        elementCount: resolved.elementCount,
        elementDiameter: resolved.elementDiameter,
        ...(resolved.rolling !== "ball" ? { form: resolved.form, elementLength: resolved.elementLength, axial: bearingAxialLine(resolved) } : {}),
        pitchDiameter: kin.pitchDiameter,
        gamma: kin.gamma,
        cageRatioInner: kin.cageRatioInner,
        cageRatioOuter: kin.cageRatioOuter,
        ballSpinRatio: kin.ballSpinRatio,
        ftfOrder: kin.ftfOrder,
        bpfoOrder: kin.bpfoOrder,
        bpfiOrder: kin.bpfiOrder,
        bsfOrder: kin.bsfOrder,
        source: resolved.source,
        text: bearingRowText(partSpec(typed)),
      },
    };
  }
  return { ok: true, object: obj.id, fingerprint: obj.solid?.fingerprint ?? null, bounds: obj.solid?.bounds ?? null, frame: "part" };
}

/** A mesh has no solid to edit. A STEP file and a new solid do. */
function meshBlock(this: Session, obj: PlateObject): string | null {
  if (obj.tree || obj.brep) return null;
  const name = obj.fileName.toLowerCase();
  if (name.endsWith(".step") || name.endsWith(".stp")) return null;
  return MESH_EDIT;
}

async function opened(this: Session, obj: PlateObject): Promise<ModelTree | { reason: string }> {
  const blocked = this.meshBlock(obj);
  if (blocked) return { reason: blocked };
  return this.ensureTree(obj);
}

/** The exact volume of this part's solid, read only when a reply quotes it as a number. */
async function readExact(this: Session, obj: PlateObject): Promise<number | undefined> {
  if (!obj.tree) return undefined;
  const raw = await this.treeCall({ call: "exactVolume", key: obj.tree.key, node: obj.tree.current }, "describe");
  return exactFrom(raw);
}

async function describe(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  const solid = obj.solid;
  if (!solid) return refuse("solid-unreadable", "This solid could not be read.");
  const exact = await this.readExact(obj);
  const shown = exact === undefined ? solid : { ...solid, exactVolumeMm3: exact };
  const stale = this.staleTransitions(obj, tree);
  return describeReply(shown, input, obj.frame ?? "model", stale.length > 0 ? { notes: stale.map((row) => row.note), staleTransitions: stale.map(({ note: _note, ...row }) => row) } : {}, typedPoseOf(obj));
}

/**
 * --- Print transitions (plan section 3, decision 5). The steps on the shown branch made for another pose: their stored
 * build direction is more than 1° from the one this pose on the plate's printer gives. The solid keeps them as built.
 */
function staleTransitions(this: Session, obj: PlateObject, tree: ModelTree): { node: string; label: string; offDeg: number; note: string }[] {
  const printer = this.printer();
  const pose = { orient: obj.orient, belt: printer.kind === "belt" ? printer.belt : null };
  return pathTo(tree, tree.current).flatMap((id) => {
    const step = tree.nodes.get(id);
    if (step?.op?.kind !== "transition") return [];
    const off = transitionStaleBy(step.op, pose);
    if (off == null) return [];
    const label = step.name ?? step.label;
    const node = nodeHandle(id);
    const turn = pose.belt ? " On the belt, even a turn about the plate's Z changes the layers." : "";
    return [{ node, label, offDeg: Math.round(off * 10) / 10, note: `${node}, "${label}", was made for another pose: its build direction is ${formatMm(Math.round(off * 10) / 10)}° from this pose's on the ${printer.name}.${turn} The solid keeps it as built. To re-aim it, model_probe and model_edit its op with build:null at ${node}; to keep it, leave it.` }];
  });
}

async function facesFind(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (!obj.solid) return refuse("solid-unreadable", "This solid could not be read.");
  return facesReply(obj.solid, input, this.expandContext(obj), typedPoseOf(obj), obj.frame ?? "model");
}

/**
 * section (I5–I7, R-B): a flat face's outline inset by insetMm, or the part cut by planes, as loops in each plane's
 * frame with the extrude origin and turn that draw in it. A solid is read exactly from the kernel; a mesh is cut by its
 * triangles where the plate holds them.
 */
async function sectionTool(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chordMm = typeof input.chordMm === "number" ? input.chordMm : 0.05;
  // --- saveAs: the answer goes to the workspace as recipe data (data {name}), and the reply only counts it, so a
  // mesh's measured sections never pass through the model. A recipe reads section's answer directly instead.
  const saveAs = typeof input.saveAs === "string" ? input.saveAs : undefined;
  if (saveAs !== undefined && this.recipeDepth > 0) return refuse("conflicting-arguments", "A recipe reads section's answer directly; saveAs is for a call from the chat.");
  const answer = (sections: Record<string, unknown>[], extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const points = sections.reduce((sum, section) => sum + pointsIn(section), 0);
    if (saveAs !== undefined) {
      const saved = writeRecipeData(saveAs, { object: obj.id, ...extra, sections });
      if ("reason" in saved) return refuse("bad-argument", saved.reason);
      const areas = sections.map((section) => section.areaMm2);
      return { ok: true, object: obj.id, ...extra, saved: saveAs, ...saved, sections: sections.length, points, ...(areas.length <= 50 ? { areasMm2: areas } : {}) };
    }
    if (points > MAX_SECTION_POINTS) return refuse("out-of-range", `This answer would hold ${points} points, over ${MAX_SECTION_POINTS}. Cut fewer planes, pass resample, or a larger chordMm, or pass saveAs to keep it as recipe data.`);
    return { ok: true, object: obj.id, ...extra, sections };
  };
  const cuts = input.face === undefined ? cutPlanes(input) : null;
  if (cuts && "reason" in cuts) return refuse("bad-argument", cuts.reason);
  if (input.face !== undefined && ["planes", "fan", "levels"].some((key) => input[key] !== undefined)) return refuse("conflicting-arguments", "Give a face or planes, not both.");
  if (this.meshBlock(obj)) {
    if (!cuts) return refuse("mesh-not-solid", "A mesh has no faces to outline. Cut it with planes, fan, or levels.");
    const positions = this.placed(obj).positions;
    const options = { ...(typeof input.resample === "number" ? { resample: input.resample } : {}), ...(typeof input.startAngleDeg === "number" ? { startAngleDeg: input.startAngleDeg } : {}) };
    return answer(cuts.map((cut) => meshSection(positions, cut, options)), { frame: "plate" });
  }
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (!obj.solid) return refuse("solid-unreadable", "This solid could not be read.");
  // A plane cut of a damaged solid has kept Open CASCADE busy for more than 25 minutes, inside a build that never
  // looks at the kernel's own 20 s deadline. Whatever the modeler's timeout, a section gets SECTION_BUDGET_MS.
  const budget = Math.min(this.modelTimeoutMs(), SECTION_BUDGET_MS);
  let cut: Awaited<ReturnType<typeof solidSections>>;
  try {
    cut = await solidSections(input, chordMm, cuts, typedPoseOf(obj), this.expandContext(obj), (request) => this.treeCall({ ...request, key: tree.key, node: tree.current }, "section", budget));
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  if ("reason" in cut) return refuse("bad-argument", cut.reason);
  return answer(cut.sections, { frame: obj.frame === "part" ? "part" : "model", ...cut.extra });
}

/** --- API 1.2. What a recipe's pick reads: any part's faces, sections and sketches (the person named them), and recipe data. */
function pickReads(this: Session, ctx: CallMeta): PickReads {
  return {
    faces: async (id) => {
      const obj = this.find(id);
      if (!obj) return { reason: UNKNOWN_OBJECT };
      if (this.meshBlock(obj)) return { reason: "a mesh has no faces to pick." };
      const tree = await this.opened(obj);
      if ("reason" in tree) return tree;
      return obj.solid ?? { reason: "This solid could not be read." };
    },
    section: (id, args) => this.runCall("section", { ...args, object: id }, ctx, true),
    pose: (id) => {
      const obj = this.find(id);
      return obj ? typedPoseOf(obj) : IDENTITY_POSE;
    },
    sketch: (id, step) => {
      const obj = this.find(id);
      if (!obj?.tree) return { reason: `${id} is not a part with a history.` };
      return sketchOutline(obj.tree, step, typedPoseOf(obj));
    },
    data: async (name) => {
      const found = recipeDataFile(name);
      if (!found) return { reason: recipeDataMissing(name) };
      return found;
    },
  };
}

async function edgesFind(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (!obj.solid) return refuse("solid-unreadable", "This solid could not be read.");
  return edgesReply(obj.solid, input, (filter) => this.onFaceIndex(obj, filter), typedPoseOf(obj), obj.frame ?? "model");
}

/** An edge filter whose onFace is a face selector {normal, withinDeg, nearPoint}, with that face's index in its place. */
function onFaceIndexMethod(this: Session, obj: PlateObject, filter: Record<string, unknown>): Record<string, unknown> | string {
  return onFaceIndex(filter, this.bakeContext(obj));
}

/**
 * --- D24. A frame is typed and answered in model space, and kept in the part's own frame, as the app and the file keep
 * it, so it moves with the part when model_place moves the part.
 */
async function workplaneSet(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const source = input.source === "global" || input.source === "bed" || input.source === "face" ? input.source : input.plane !== undefined ? "global" : "face";
  // --- docs/plan-kicad-parts.md D9. A named plane is its turn, through origin or 0, 0, 0.
  const named = readNamedPlane(input);
  if (named && "reason" in named) return refuse("bad-argument", named.reason);
  if (named && input.faceIndex !== undefined) return refuse("bad-argument", "Give plane or faceIndex, not both.");
  const origin = Array.isArray(input.origin) && input.origin.length >= 3 ? input.origin.slice(0, 3) as [number, number, number] : named ? [0, 0, 0] as [number, number, number] : null;
  const turn = named ? named.turn : Array.isArray(input.turn) && input.turn.length >= 3 ? input.turn.slice(0, 3) as [number, number, number] : null;
  const answer = () => {
    const plane = this.typedPlane(obj);
    const axes = planeAxes(plane.origin, plane.turn);
    return { ok: true, source: plane.source, origin: plane.origin, turn: plane.turn, ...(axes ?? {}) };
  };
  const typed = this.pendingTexts[0] as { origin?: unknown; turn?: unknown } | undefined;
  this.pendingTexts = [];
  delete obj.workplaneTyped;
  if (origin && turn && origin.every((value) => typeof value === "number") && turn.every((value) => typeof value === "number")) {
    obj.workplane = workplaneOwn({ source, origin, turn }, typedPoseOf(obj));
    const text = { origin: typed?.origin, turn: typed?.turn };
    if (exprLeaves({ origin, turn }, text, this.followsParameters).length > 0) obj.workplaneTyped = { source, origin: [...origin], turn: [...turn], text };
    return answer();
  }
  if (source === "global") {
    obj.workplane = { ...GLOBAL_WORKPLANE };
    return answer();
  }
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (source === "bed") {
    // Under the middle of the part as it stands, W up in model space.
    const box = obj.solid ? (isIdentity(typedPoseOf(obj)) ? obj.solid.bounds : boundsOf(featureSolidInModel(obj.solid, typedPoseOf(obj)).positions)) : { min: [0, 0, 0], max: [0, 0, 0] };
    obj.workplane = workplaneOwn(workplaneOnBed(box), typedPoseOf(obj));
    return answer();
  }
  const faceIndex = Number(input.faceIndex);
  const face = obj.solid?.faces[faceIndex];
  if (!face) return refuse("face-not-found", "That face is not on this solid.", undefined, NEXT.faces);
  if (!face.normal || !obj.solid) return refuse("curved-face", CURVED_FACE);
  const plane = facePlane(obj.solid.positions, obj.solid.triangles, faceIndex, face.normal);
  if (!plane) return refuse("curved-face", CURVED_FACE);
  obj.workplane = workplaneOnFace(plane);
  return answer();
}

function printUp(this: Session, obj: PlateObject): Record<string, unknown> {
  if (isGlobalFrame(obj.workplane)) return refuse("bad-frame", "Pick a face before pointing it up.");
  this.remember("Point up");
  const frame = eulerOrient(obj.workplane.turn[0], obj.workplane.turn[1], obj.workplane.turn[2]);
  obj.orient = [frame[0], frame[3], frame[6], frame[1], frame[4], frame[7], frame[2], frame[5], frame[8]];
  this.relink();
  return { ok: true, reslice: true, label: "Point up" };
}

/** The methods this module adds to Session. */
export const modelMethods = {
  interferenceCheck,
  jointSweep,
  placeUntil,
  commonVolume,
  meshInterference,
  ghostMesh,
  surfaceAt,
  modelCheck,
  probeMeasured,
  model,
  modelTimeoutMs,
  stepsTo,
  replayBudgetMs,
  runawayMessage,
  crashMessage,
  withBudget,
  resetPreview,
  loseTrees,
  lostReply,
  treeCall,
  readExact,
  seedOf,
  stepBytes,
  ensureTree,
  rebuildStale,
  solidNew,
  featureSolidNew,
  meshBlock,
  opened,
  describe,
  staleTransitions,
  facesFind,
  sectionTool,
  pickReads,
  edgesFind,
  onFaceIndex: onFaceIndexMethod,
  workplaneSet,
  printUp,
};

export const modelHandlers: Record<string, ToolHandler> = {
  assembly_link: (s, input) => s.assemblyLink(input),
  assembly_merge: (s, input) => s.assemblyMerge(input),
  solid_new: async (s, { dontPrint, colour, ...input }) => {
    // A part's colour at birth (docs/plan-kicad-parts.md D1), refused before anything is made.
    const color = colour === undefined ? null : readPartColour(colour);
    if (colour !== undefined && !color) return refuse("bad-argument", COLOUR_REFUSAL);
    if (input.coupon !== undefined && input.feature === undefined) {
      if (input.centre !== undefined) return refuse("bad-argument", "solid_new's centre places a primitive; a coupon has its own place.");
      if (dontPrint !== undefined) return refuse("bad-argument", "A fit coupon is made to be printed: leave dontPrint out.");
      if (colour !== undefined) return refuse("bad-argument", "A fit coupon makes two parts: colour each with model_place {object, colour}.");
      return s.fitCouponNew(input);
    }
    const made = await s.solidNew(input);
    const obj = made.ok === true ? s.find(String(made.object)) : null;
    if (!obj) return made;
    if (color) {
      obj.color = color;
      made.colour = color;
    }
    if (typeof dontPrint !== "boolean") return { ...made, ...boughtReply(obj, made.note) };
    const { note, ...set } = setDontPrint(obj, dontPrint);
    // A new part that prints is the ordinary case: nothing to explain.
    if (!dontPrint) return made;
    return { ...made, ...set, note: made.note ? `${String(made.note)} ${String(note)}` : note };
  },
  model_build: (s, input) => s.build(input),
  model_params: (s, input) => input.rebuild === true ? s.paramsRebuild(input) : s.paramsTool(input),
  model_define: (s, input) => s.defineTool(input),
};
