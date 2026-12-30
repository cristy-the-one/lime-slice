/** Assembly tools: the common volume of two parts, STEP export of an assembly, and custom-chord tessellation. */
import { posedBounds, seatLift, thenPose, type Affine } from "../../model-space";
import { boxAndColoursSaid, exportFacts } from "../../export-facts.ts";
import { decodeSolid } from "../../model-reply";
import { type NodeId } from "../../model-tree";
import { gotoRequest, joinOp, newSolidRequest, probeRequest } from "../../model-request";
import { springRootAt, type SpringParams } from "../../model-spring";
import type { PrimitiveSpec } from "../../model-primitive";
import { meshSeat, meshTokenOf, modelPoseOf, type PlateObject } from "../../plate";
import { livePlate } from "../files";
import { modelTrees } from "../model-trees";
import { state } from "../state";
import { exportParts, stepAssembly, type Assembly } from "../../assembly";
import { exportStem, partStem } from "../../modeling/partition-export.ts";
import { ownColour } from "../../looks.ts";
import { partColourOf } from "../../part-colour.ts";
import { SPRING_EXPORT_LINE, springExportLines, springExportRows, type SpringExportRow } from "../../pose-export.ts";
import { solveSprings, springLaterSteps, springParamsOfTree } from "../../pose-springs.ts";
import { bearingParamsOfTree, turnedBearings, turnedBearingRoot, type TurnedBearing } from "../../pose-bearings.ts";
import type { FrameBearing } from "../../pose-anim.ts";
import { plainModelError } from "../../modeling/model-error";
import { post, restoreShared, treeCall } from "./engine";
import { stepNames } from "../step-names.ts";
import { exportSolid, saveStepFile } from "./export";
import { toolTreeOf } from "./join";
import { unopened, type Body } from "./shared";

/**
 * --- Assemblies M7. The common volume of two plate parts at their assembled poses, by the kernel: a dry run of a join
 * `common` on `a`'s step with `b` as its tool. Nothing is applied. A mesh part, or a refusal, is a sentence. `poses`:
 * the two parts' model poses to measure at instead of where they stand (Pose's exact contact, src/app/pose.ts).
 */
export async function commonVolume(aId: string, bId: string, poses?: [Affine, Affine], springs?: ReadonlyMap<string, SpringAt>): Promise<number | string> {
  const a = livePlate().find((obj) => obj.id === aId);
  const b = livePlate().find((obj) => obj.id === bId);
  if (!a || !b) return "That part is no longer on the plate.";
  // A seated spring is measured as the solid at its length there (docs/plan-spring.md §4): built for this call in a
  // history of its own, at the pose its seats give it, and closed after.
  const opened: string[] = [];
  try {
    const sideOf = async (obj: PlateObject, pose: Affine | undefined): Promise<{ key: string; node: NodeId; pose: Affine } | string> => {
      const spring = springs?.get(obj.id)?.spring;
      if (spring) {
        const built = await springSolidAt(spring.params, spring.length, state.stepTolerance);
        if (typeof built === "string") return built;
        opened.push(built.key);
        return { key: built.key, node: 0, pose: springs!.get(obj.id)!.pose };
      }
      const tree = await toolTreeOf(obj);
      return typeof tree === "string" ? tree : { key: tree.key, node: tree.node, pose: pose ?? modelPoseOf(obj) };
    };
    const at = await sideOf(a, poses?.[0]);
    if (typeof at === "string") return at;
    const tool = await sideOf(b, poses?.[1]);
    if (typeof tool === "string") return tool;
    const op = joinOp("common", { object: b.id, key: tool.key, node: tool.node, name: b.name }, at.pose, tool.pose, true);
    const request = probeRequest(at.key, at.node, op, state.stepTolerance);
    const body = opened.includes(at.key) ? await post(request) : await treeCall(at.key, at.node, request);
    if (body.ok !== true) {
      const said = typeof body.error === "string" ? body.error : "";
      // An empty common is the kernel saying the two share nothing.
      return !said || /overlap|empty|no (solid|shape)/i.test(said) ? 0 : said;
    }
    const shape = body.preview && typeof body.preview === "object" ? decodeSolid(body.preview as Body) : null;
    return shape && typeof shape !== "string" ? Math.abs(shape.volumeMm3) : 0;
  } finally {
    for (const key of opened) void post({ call: "close", key });
  }
}

/** A seated spring's numbers and length where it stands, and its model pose there (src/app/assemblies.ts `MeshOverride`). */
export interface SpringAt {
  pose: Affine;
  spring?: { params: SpringParams; length: number };
}
let springSerial = 0;

/**
 * A seated spring's solid at `length` (kept just above its stop, `springRootAt`), built from its numbers in a history
 * of its own: the one build every length uses, for Measure and for assembly exports (docs/plan-spring.md S4, S5). The
 * caller closes the key (`closeSpringSolids`). A refusal is a sentence. The MCP server builds the same solid in
 * `SpringSolids.exported` (mcp/session/model.ts) with the same request; each host keeps its own history handling, so a
 * change to how a spring is built for export goes in both.
 */
export async function springSolidAt(params: SpringParams, length: number, chordMm: number): Promise<{ key: string; positions: Float32Array } | string> {
  const key = `pose-spring-at-${++springSerial}`;
  let reply: Body;
  try {
    reply = await post(newSolidRequest(key, springRootAt(params, length) as unknown as PrimitiveSpec, chordMm));
  } catch (err) {
    // A call that threw may still have opened the history: close it here, since the caller never hears its key.
    closeSpringSolids([key]);
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) {
    closeSpringSolids([key]);
    return plainModelError(reply.error);
  }
  const solid = decodeSolid(reply);
  if (typeof solid === "string" || solid.positions.length < 9) {
    closeSpringSolids([key]);
    return typeof solid === "string" ? solid : "Open CASCADE built no solid.";
  }
  return { key, positions: solid.positions };
}

export function closeSpringSolids(keys: Iterable<string>): void {
  for (const key of keys) void post({ call: "close", key });
}

/**
 * The kernel mesh of each seated spring an assembly export writes, by export key, at `chordMm` (plan section 5: "the
 * mesh formats use the kernel mesh of that build"). Each history is closed once its mesh is read. A spring that does
 * not build stops the export with a sentence that names it.
 */
export async function springExportMeshes(rows: Iterable<SpringExportRow>, chordMm: number, names: (id: string) => string): Promise<Map<string, Float32Array> | string> {
  const meshes = new Map<string, Float32Array>();
  for (const row of rows) {
    if (meshes.has(row.key)) continue;
    const built = await springSolidAt(row.params, row.length, chordMm);
    if (typeof built === "string") return `${names(row.solved.spring)} at ${row.length.toFixed(2)} mm did not build (${built}), so nothing was saved.`;
    closeSpringSolids([built.key]);
    meshes.set(row.key, built.positions);
  }
  return meshes;
}


export interface AssemblyStepOptions {
  /** True writes the 7.0 flat STEP (one named solid per member); default false writes an AP242 assembly tree. */
  flat?: boolean;
  sampled?: boolean;
  /** Poses to write at instead of the plate's kept `modelPose` (e.g. a stopped animation frame). */
  poses?: ReadonlyMap<string, Affine>;
  /** Per-member `#rrggbb` colours; absent falls back to the Pose palette. */
  colors?: ReadonlyMap<string, string>;
  /** Output file name; default `<assembly>.step`. */
  fileName?: string;
  /** Save through the app's save path (default true). False returns the bytes only. */
  save?: boolean;
  /** Unwrapped bearing angles from a sampled animation frame, when exporting at a frame. */
  bearings?: ReadonlyMap<string, FrameBearing>;
  /** Session-local unwrap map for still poses when a bearing's shaft has no coaxial hinge. */
  bearingUnwrap?: ReadonlyMap<string, number>;
}

export interface AssemblyStepResult {
  ok: boolean;
  message: string;
  bytes?: ArrayBuffer;
  fileName?: string;
  members?: number;
  parts?: number;
}

/**
 * --- Assemblies M9 / Pose export E1. One STEP file of `assembly`: by default an AP242 assembly tree (one product per
 * distinct part, nested sub-assemblies following the joint tree, member names, placements and colours); with `flat: true`,
 * the 7.0 flat file of named solids. A tree Model never opened is opened first. Says what was saved, or why not.
 */
export async function exportAssemblyStep(assembly: Assembly, options: AssemblyStepOptions = {}): Promise<AssemblyStepResult> {
  const byId = new Map(livePlate().map((obj) => [obj.id, obj]));
  const springRows = springExportRowsAt(assembly, (id) => {
    const obj = byId.get(id);
    return options.poses?.get(id) ?? (obj ? modelPoseOf(obj) : undefined);
  });
  const springKeys = new Map<string, string>();
  const bearingTempKeys: string[] = [];
  const bearingMap = turnedBearings(
    assembly,
    (id) => (options.poses ? options.poses.get(id) : (byId.get(id) ? modelPoseOf(byId.get(id)!) : undefined)),
    (id) => {
      const obj = byId.get(id);
      return obj?.modelTree ? bearingParamsOfTree(modelTrees.get(obj.modelTree)) : null;
    },
    (id) => byId.get(id)?.name ?? id,
    options.bearingUnwrap,
    options.bearings,
  );
  try {
    return await writeAssemblyStep(assembly, options, springRows, springKeys, bearingMap, bearingTempKeys);
  } finally {
    closeSpringSolids(springKeys.values());
    closeSpringSolids(bearingTempKeys);
  }
}

/**
 * Each seated spring of `assembly` as an assembly export writes it where `poseOf` puts the parts (docs/plan-spring.md
 * S5): its length there, its export key, and whether it is blocked or has later Model steps the export leaves out.
 */
export function springExportRowsAt(assembly: Assembly, poseOf: (id: string) => Affine | undefined): Map<string, SpringExportRow> {
  if (!assembly.springs?.length) return new Map();
  const treeOf = (id: string) => {
    const obj = livePlate().find((row) => row.id === id);
    return obj?.modelTree ? modelTrees.get(obj.modelTree) : undefined;
  };
  const springOf = (id: string) => springParamsOfTree(treeOf(id));
  return springExportRows(solveSprings(assembly, poseOf, springOf).springs, springOf, (id) => springLaterSteps(treeOf(id)));
}

async function writeAssemblyStep(
  assembly: Assembly,
  options: AssemblyStepOptions,
  springRows: ReadonlyMap<string, SpringExportRow>,
  springKeys: Map<string, string>,
  bearingMap: ReadonlyMap<string, TurnedBearing>,
  bearingTempKeys: string[],
): Promise<AssemblyStepResult> {
  const objects = livePlate();
  const byId = new Map(objects.map((obj) => [obj.id, obj]));
  const parts = exportParts(assembly, (id) => partStem(byId.get(id)?.name ?? ""));
  const held: { object: string; key: string; node: NodeId; name: string; pose: Affine; partKey: string; color: string }[] = [];
  // docs/plan-kicad-parts.md D3: the caller's colour (an exported frame's), else the part's own, else the palette by the
  // member's place in the assembly, as a render draws it.
  const memberAt = new Map(assembly.members.map((member, at) => [member.object, at]));
  const colourOf = (id: string) => options.colors?.get(id) ?? partColourOf({ part: ownColour(byId.get(id)), index: memberAt.get(id) ?? 0 }).colour;
  for (const row of parts) {
    const obj = byId.get(row.object);
    if (!obj) continue;
    // A seated spring is the solid at its length here, built from its numbers the same way at every length.
    const spring = springRows.get(row.object);
    if (spring) {
      let key = springKeys.get(spring.key);
      if (!key) {
        const built = await springSolidAt(spring.params, spring.length, obj.stepTolerance || state.stepTolerance);
        if (typeof built === "string") return { ok: false, message: `${obj.name} at ${spring.length.toFixed(2)} mm did not build (${built}), so nothing was saved.` };
        key = built.key;
        springKeys.set(spring.key, key);
      }
      held.push({ object: row.object, key, node: 0, name: row.name, pose: spring.solved.worldPose, partKey: spring.key, color: colourOf(row.object) });
      continue;
    }
    const brg = bearingMap.get(row.object);
    if (brg && Math.abs(brg.cageAngleDeg) > 1e-6) {
      const tempKey = `brg-step-${row.object}-${Date.now()}-${bearingTempKeys.length}`;
      const reply = await post({ call: "open", key: tempKey, primitive: turnedBearingRoot(brg), chordMm: obj.stepTolerance || state.stepTolerance });
      if (reply.error) return { ok: false, message: `${obj.name} at phase ${brg.phase.toFixed(1)}° did not build (${plainModelError(String(reply.error))}), so nothing was saved.` };
      bearingTempKeys.push(tempKey);
      held.push({
        object: row.object,
        key: tempKey,
        node: 0,
        name: row.name,
        pose: options.poses?.get(row.object) ?? modelPoseOf(obj),
        partKey: `bearing:${row.object}:${brg.phase.toFixed(3)}`,
        color: colourOf(row.object),
      });
      continue;
    }
    const at = await toolTreeOf(obj);
    if (typeof at === "string") return { ok: false, message: `${obj.name} has no closed solid, and a STEP assembly holds solids only.` };
    const token = obj.bytes.byteLength > 0 ? meshTokenOf(obj.bytes) : "";
    const partKey = token || `${at.key}:${at.node}`;
    held.push({
      object: row.object,
      key: at.key,
      node: at.node,
      name: row.name,
      pose: options.poses?.get(row.object) ?? modelPoseOf(obj),
      partKey,
      color: colourOf(row.object),
    });
  }
  const [first, ...rest] = held;
  if (!first) return { ok: false, message: "This assembly has no part on the plate." };
  // Parts from a project that Model has not opened since the app started: open each one now, rather than one round trip
  // per part while the export asks for it (v6.0.1: the 86-part spider ran out of rounds).
  for (const row of held) {
    if (!unopened.has(row.key)) continue;
    const problem = await restoreShared(row.key, row.node);
    if (problem) return { ok: false, message: `${row.name}: ${problem}` };
  }
  const assemblySpec = options.flat ? undefined : stepAssembly(assembly, held);
  const distinctParts = assemblySpec?.partNames.length ?? held.length;
  const bytes = await exportSolid(
    first.key,
    first.node,
    "step",
    rest,
    held.map((row) => row.name),
    held.map((row) => row.pose),
    assemblySpec,
    // The flat file carries the same colours, one a solid.
    options.flat ? held.map((row) => row.color) : undefined,
  );
  if (typeof bytes === "string") return { ok: false, message: bytes };
  let file = options.fileName || `${exportStem(assembly.name)}.step`;
  if (options.save !== false) {
    const saved = await saveStepFile(bytes, file);
    if (saved === null) return { ok: false, message: "Export cancelled." };
    if (saved && !options.sampled) stepNames.remember(held.map(row => byId.get(row.object)!), saved);
    file = saved ?? file;
  }
  const kindText = options.flat
    ? `${held.length} parts at their assembled poses, each a solid named after its part.`
    : `${held.length} members (${distinctParts} ${distinctParts === 1 ? "part" : "parts"}) as a STEP AP242 assembly.`;
  const names = (id: string) => byId.get(id)?.name ?? id;
  const springText = springRows.size
    ? [` ${SPRING_EXPORT_LINE}`, ...springExportLines(springRows.values(), names).map((line) => ` ${line}`)].join("")
    : "";
  // The done line says what the file holds (docs/plan-kicad-parts.md, section 4): its parts, colours and box in the
  // file's own coordinates, from the plate meshes at the poses written. A seated spring's plate mesh is its print
  // length, not the length written, so it is left out of the box.
  const facts = exportFacts(held.map((row) => {
    const obj = byId.get(row.object);
    const box = obj && !springRows.has(row.object) ? posedBounds(obj.sourcePos, thenPose(seatLift(meshSeat(obj.bytes) ?? 0), row.pose)) : null;
    return { object: row.object, name: row.name, colour: row.color, bboxMm: box };
  }), "mm");
  const said = boxAndColoursSaid(facts);
  return { ok: true, message: `Saved ${file}: ${kindText}${said ? ` ${said}` : ""}${springText}`, bytes, fileName: file, members: held.length, parts: distinctParts };
}

/**
 * --- Pose export D4. Tessellate a solid plate object at `chordMm` for mesh export without altering the plate's own mesh.
 * Returns null for a mesh-only (STL) part, which keeps its own triangles.
 */
export async function tessellateSolidAtChord(obj: PlateObject, chordMm: number): Promise<Float32Array | null> {
  const at = await toolTreeOf(obj);
  if (typeof at === "string") return null;
  if (unopened.has(at.key)) {
    const problem = await restoreShared(at.key, at.node);
    if (problem) return null;
  }
  const body = await treeCall(at.key, at.node, gotoRequest(at.key, at.node, chordMm));
  const solid = decodeSolid(body);
  return typeof solid === "string" ? null : solid.positions;
}
