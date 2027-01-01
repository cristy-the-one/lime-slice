/**
 * The Model calls a recipe makes, as the MCP session and the app both answer them (docs/plan-recipe-plugins.md D16):
 * a solid as the calls read it, paging, the replies of model_describe, faces_find and edges_find, and the echoes an
 * applied or probed op carries. The session (mcp/session.ts) and the app's recipe calls (src/recipe/app-calls.ts) use
 * these, so a recipe reads the same answers in both.
 */
import { decodeSolid, shownFingerprint, shownVolumeMm3 } from "../model-reply.ts";
import { isPrimitiveKind, type PrimitiveSpec } from "../model-primitive.ts";
import { boxGap, cutToolVolume, disjointBoolean, primitiveBox, probeFromBody, probeNote, turnedAxis, type ProbedTool } from "../model-feasibility.ts";
import { applyPose, IDENTITY_POSE, isIdentity, poseScale, turnDir, turnOffset, type Affine } from "../model-space.ts";
import { closeCracks } from "../mesh-check.ts";
import { eulerOrient } from "../mesh-place.ts";
import { posedContext } from "../model-features.ts";
import { axesOf, isGlobalFrame, workplaneIn, workplaneOwn, type Workplane } from "../workplane.ts";
import { standRegion } from "./plane-region.ts";
import type { Fingerprint, ModelOp } from "../model-tree.ts";
import { readFingerprint } from "../model-reply.ts";
import { lostVolume, meshGuard } from "./step-guard.ts";
import { frameNumbers, frameOf, type CutPlane } from "./sections.ts";
import { plainModelError } from "./model-error.ts";
import { addsPiece, cleanOp, cutsOffPiece, pieceReport, separateReason, splitReason, type ExpandContext } from "./compose.ts";
import { expandContextFromSolid, nearPick, ON_FACE_MM, pickSentence, type FrameFace } from "./frames.ts";
import { edgesMatching, facesMatching } from "./selectors.ts";
import { edgeGeometry, faceRows } from "./solid-geometry.ts";
import { typedView } from "./typed-view.ts";
import { neighboursStay } from "../push-pull.ts";
import { roundedBox, toolBox, toolBoxExact, toolMmOf, type ToolBox } from "./placement.ts";
import { roundTo } from "../values.ts";

/** A solid as the Model calls read it: its fingerprint, mesh, face and edge rows, edge polylines and box. */
export type SolidView = NonNullable<ReturnType<typeof solidView>>;

export function solidView(body: Record<string, unknown>) {
  const solid = decodeSolid(body);
  if (typeof solid === "string") return null;
  return {
    id: solid.id,
    volumeMm3: solid.volumeMm3,
    ...(solid.exactVolumeMm3 !== undefined ? { exactVolumeMm3: solid.exactVolumeMm3 } : {}),
    editable: solid.editable,
    fingerprint: solid.fingerprint,
    positions: Float32Array.from(solid.positions),
    ...(solid.normals ? { normals: Float32Array.from(solid.normals) } : {}),
    triangles: Uint32Array.from(solid.triangles),
    faces: faceRows(solid.positions, solid.triangles, solid.faces),
    edges: solid.edges.map((edge) => ({ index: edge.id, lengthMm: edge.lengthMm, ...edgeGeometry(edge.points, edge.lengthMm) })),
    /** --- Print transitions, step 6b. Each edge's polyline in the solid's frame, for the check against a slice. */
    lines: solid.edges.map((edge) => ({ edge: edge.id, points: Float32Array.from(edge.points) })),
    bounds: boundsOf(solid.positions),
    /** The step that made each face, when the kernel says (A10): a sliver note names it (docs/plan-kicad-parts.md 5.4). */
    ...(solid.stepFaces ? { stepFaces: solid.stepFaces } : {}),
  };
}

export function boundsOf(pos: ArrayLike<number>): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = pos[i + axis] ?? 0;
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

export function page<T>(items: T[], cursor: unknown, limit: unknown): { rows: T[]; nextCursor?: string } {
  const size = Math.min(100, Math.max(1, typeof limit === "number" ? limit : 20));
  const start = typeof cursor === "string" ? Number(cursor) : 0;
  const from = Number.isInteger(start) && start > 0 ? start : 0;
  const rows = items.slice(from, from + size);
  return from + size < items.length ? { rows, nextCursor: String(from + size) } : { rows };
}

/**
 * Gaps 13. For a chamfer by two sizes, the face each edge's `size` runs along, as the engine chose it (each edge's upper
 * face, or its lower with flip), with that face's outward normal turned into the part's pose. Null for any other probe.
 */
export function chamferSides(raw: unknown, pose: Affine): { text: string; rows: { edge: number; face: number; normal: number[] }[] } | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rows = raw.flatMap((row) => {
    const { edge, face, normal } = (row ?? {}) as { edge?: unknown; face?: unknown; normal?: unknown };
    if (typeof edge !== "number" || typeof face !== "number" || !Array.isArray(normal) || normal.length !== 3) return [];
    const turned = turnDir(pose, normal as [number, number, number]).map((value) => Math.round(value * 1000) / 1000 + 0);
    return [{ edge, face, normal: turned }];
  });
  if (rows.length === 0) return null;
  const faces = [...new Set(rows.map((row) => row.face))];
  const text = rows.length === 1
    ? `size runs along face ${rows[0]!.face} (normal ${rows[0]!.normal.join(", ")}); flip: true puts it on the other face.`
    : `size runs along face${faces.length === 1 ? "" : "s"} ${faces.join(", ")}, one for each edge; flip: true puts it on the other faces.`;
  return { text, rows };
}

/**
 * --- 3.1 F8. Where a turned round tool's axis lies, beside its echo, and a sentence when its base left `origin`: a
 * turn is about the middle of the axis, and 198 holes once went h/2 off because a caller took origin for the pivot.
 */
export function turnEcho(typed: Record<string, unknown>): Record<string, unknown> {
  if (typed.kind !== "boolean" || !isPrimitiveKind(typed.primitive) || !Array.isArray(typed.turn) || !Array.isArray(typed.origin)) return {};
  if ((typed.turn as number[]).every((value) => value === 0)) return {};
  const axis = turnedAxis(typed as unknown as PrimitiveSpec);
  if (!axis) return {};
  const at = (p: readonly number[]) => p.map((value) => Math.round(value * 1000) / 1000 + 0);
  const base = at(axis.base);
  const origin = typed.origin as number[];
  const moved = typed.centre === undefined && typed.corner === undefined && Math.hypot(base[0]! - origin[0]!, base[1]! - origin[1]!, base[2]! - origin[2]!) > 1e-3;
  return {
    axis: { base, top: at(axis.top) },
    ...(moved ? { turnNote: `It turns about the middle of its axis, so its base centre is at [${base.join(", ")}], not at origin. Give centre to place a turned shape by its middle.` } : {}),
  };
}

/**
 * --- docs/plan-kicad-parts.md D8. A boolean's placed tool, as its world box after the turn (`toolMm`), in the frame the
 * op was typed in, as the reply's other numbers are. Exact for every kind but a gear and a part, whose box a host reads
 * from the engine (`engineToolOp`, `withEngineToolMm`).
 */
export function toolEcho(typed: Record<string, unknown>): { toolMm?: ToolBox } {
  if (typed.kind !== "boolean" || !isPrimitiveKind(typed.primitive) || !Array.isArray(typed.origin) || !Array.isArray(typed.turn)) return {};
  return { toolMm: toolMmOf(typed as unknown as PrimitiveSpec) };
}

/** The op to ask the engine's `toolBox` with, for a boolean whose box is not exact here (a gear, a part), else null. */
export function engineToolOp(typed: Record<string, unknown>): Record<string, unknown> | null {
  if (typed.kind !== "boolean" || !isPrimitiveKind(typed.primitive) || !Array.isArray(typed.origin) || !Array.isArray(typed.turn)) return null;
  if (toolBoxExact(typed as unknown as PrimitiveSpec)) return null;
  // The engine builds the tool of a fuse or a cut alone; its place and shape are the same for any op.
  return { ...cleanOp(typed), op: typed.op === "fuse" ? "fuse" : "cut" };
}

/** `reply` with its `toolMm` from the engine's own box of the tool, when the engine answered one. */
export function withEngineToolMm<T extends Record<string, unknown>>(reply: T, box: unknown): T {
  const b = box as { min?: unknown; max?: unknown } | null;
  if (!("toolMm" in reply) || !b || !Array.isArray(b.min) || !Array.isArray(b.max) || b.min.length !== 3 || b.max.length !== 3) return reply;
  return { ...reply, toolMm: roundedBox({ min: b.min as number[], max: b.max as number[] }) };
}

const roundAxis = (v: readonly number[]) => v.map((value) => Math.round(value * 1e6) / 1e6 + 0) as [number, number, number];

type Axis3 = [number, number, number];

/** U, V and W of a plane turn, in the frame the turn was typed in (model space for a reply). W is the plane's normal, the way a depth runs. */
export function planeAxes(origin: readonly number[] | undefined, turn: unknown): { u: Axis3; v: Axis3; w: Axis3 } | null {
  if (!Array.isArray(turn) || turn.length < 3 || !turn.slice(0, 3).every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const at: [number, number, number] = Array.isArray(origin) && origin.length >= 3 && origin.slice(0, 3).every((value) => typeof value === "number" && Number.isFinite(value))
    ? [Number(origin[0]), Number(origin[1]), Number(origin[2])]
    : [0, 0, 0];
  const plane: Workplane = { source: "face", origin: at, turn: [Number(turn[0]), Number(turn[1]), Number(turn[2])] };
  const [u, v, w] = axesOf(plane);
  return { u: roundAxis(u), v: roundAxis(v), w: roundAxis(w) };
}

/**
 * The U, V and W axes of every plane turn an op carries, in model space. One plane is `u`, `v` and `w`. Several
 * sections are `planes`, in section order, and only the sections that named a turn.
 */
export function planeAxesEcho(typed: Record<string, unknown>): Record<string, unknown> {
  const planes: { u: Axis3; v: Axis3; w: Axis3 }[] = [];
  if (typed.kind === "extrude" || typed.kind === "revolve") {
    const row = planeAxes(typed.origin as number[] | undefined, typed.turn);
    if (row) planes.push(row);
  }
  if (Array.isArray(typed.sections)) {
    for (const section of typed.sections) {
      if (!section || typeof section !== "object" || Array.isArray(section)) continue;
      const row = planeAxes((section as Record<string, unknown>).origin as number[] | undefined, (section as Record<string, unknown>).turn);
      if (row) planes.push(row);
    }
  }
  if (planes.length === 0 && typed.kind === "sweep") {
    const row = planeAxes(typed.origin as number[] | undefined, typed.turn);
    if (row) planes.push(row);
  }
  if (planes.length === 0) return {};
  if (planes.length === 1) return { u: planes[0]!.u, v: planes[0]!.v, w: planes[0]!.w };
  return { planes };
}

/** Past this many loops or steps, an applied op's echo counts them instead of listing them. */
const ECHO_ITEMS = 32;

/** I18–I20: an op as a reply echoes it, with a lattice's loops, its region, and a combined group's steps counted, not listed. */
export function compactEcho(op: Record<string, unknown>): Record<string, unknown> {
  const count = (value: unknown, noun: string) => (Array.isArray(value) ? `${value.length} ${noun}${value.length === 1 ? "" : "s"}` : value);
  const long = (value: unknown) => Array.isArray(value) && value.length > ECHO_ITEMS;
  return {
    ...op,
    ...(long(op.loops) || op.clip !== undefined ? { loops: count(op.loops, "loop") } : {}),
    ...(op.clip !== undefined ? { clip: count(op.clip, "loop") } : {}),
    ...(long(op.steps) || op.combine !== undefined ? { steps: count(op.steps, "step") } : {}),
  };
}

/**
 * model_describe's reply: the solid's volume and fingerprint, then its faces and edges, a page of each. Every point and
 * direction is in the frame ops are typed in (`pose`, the part's typed pose; `frame` names it), so a box or a face centre
 * read here is where a cut at it lands.
 */
export function describeReply(own: SolidView, input: Record<string, unknown>, frame: string, extra: Record<string, unknown> = {}, pose: Affine = IDENTITY_POSE): Record<string, unknown> {
  const solid = typedView(own, pose);
  const faces = page(solid.faces.map((face) => ({
    index: face.index,
    areaMm2: face.areaMm2,
    ...(face.normal ? { normal: face.normal } : {}),
    centre: face.centre,
    bbox: face.bbox,
    kind: face.kind,
    ...(face.radiusMm !== undefined ? { radiusMm: face.radiusMm, axis: face.axis, ...(face.axisPoint ? { axisPoint: face.axisPoint } : {}) } : {}),
  })), input.facesCursor ?? input.cursor, input.limit);
  const edges = page(solid.edges.map((edge) => ({
    index: edge.index,
    mid: edge.mid,
    start: edge.start,
    end: edge.end,
    lengthMm: edge.lengthMm,
    ...(edge.dir ? { dir: edge.dir } : {}),
  })), input.edgesCursor, input.limit);
  // limit: 0 asks how much there is, with no rows: the volume, the box and the two counts.
  const counts = input.limit === 0;
  return {
    ok: true,
    ...extra,
    volumeMm3: shownVolumeMm3(solid),
    solid: solid.editable,
    fingerprint: shownFingerprint(solid),
    bounds: solid.bounds,
    frame,
    faces: counts ? [] : faces.rows,
    edges: counts ? [] : edges.rows,
    ...(counts ? { faceCount: solid.faces.length, edgeCount: solid.edges.length } : {}),
    ...(!counts && faces.nextCursor ? { facesNextCursor: faces.nextCursor, nextCursor: faces.nextCursor } : {}),
    ...(!counts && edges.nextCursor ? { edgesNextCursor: edges.nextCursor } : {}),
  };
}

/**
 * faces_find's reply: the faces a filter matches, a page of them, each flat one with the frame that draws on it. The
 * filter's normal and nearPoint, and every row, are in the frame ops are typed in (`pose`; `frame` names it), as the
 * face frames from `ctx` are.
 */
export function facesReply(own: SolidView, input: Record<string, unknown>, ctx: ExpandContext, pose: Affine = IDENTITY_POSE, frame = "model"): Record<string, unknown> {
  const solid = typedView(own, pose);
  const matched = facesMatching(solid.faces, input, solid);
  if ("reason" in matched) return { ok: false, reason: matched.reason };
  const listed = page(matched, input.cursor, input.limit);
  // --- I8. A nearPoint on no face is said so, with the face level with it that has material.
  const near = Array.isArray(input.nearPoint) ? (input.nearPoint as number[]) : null;
  const first = matched[0];
  let note: string | undefined;
  if (near && first && typeof first.distanceMm === "number" && first.distanceMm > ON_FACE_MM) {
    const gap = new Map(matched.map((row) => [row.index, row.distanceMm ?? Infinity] as const));
    note = pickSentence(nearPick(solid.faces as FrameFace[], first.index, near, gap), near).replace("The face selector picked", "The nearest face is");
  }
  // --- I7. A flat face's frame, as extrude {face}, array, and section use it: origin, U, V, W and the turn that draws in it.
  const rows = listed.rows.map((row) => {
    if (!row.normal) return row;
    const framed = ctx.face(row.index);
    if ("reason" in framed) return row;
    return { ...row, frame: { ...frameOf(framed.plane), turn: framed.plane.turn.map((n) => Math.round(n * 1e6) / 1e6) } };
  });
  return { ok: true, total: matched.length, frame, faces: rows, ...(listed.nextCursor ? { nextCursor: listed.nextCursor } : {}), ...(note ? { note } : {}) };
}

/** edges_find's reply, in the frame ops are typed in (`pose`; `frame` names it). `onFace` turns an onFace selector into its face's index. */
export function edgesReply(own: SolidView, input: Record<string, unknown>, onFace: (filter: Record<string, unknown>) => Record<string, unknown> | string, pose: Affine = IDENTITY_POSE, frame = "model"): Record<string, unknown> {
  const solid = typedView(own, pose);
  const filter = onFace(input);
  if (typeof filter === "string") return { ok: false, reason: filter };
  const matched = edgesMatching(solid.edges, solid.faces, filter, solid);
  if ("reason" in matched) return { ok: false, reason: matched.reason };
  const listed = page(matched, input.cursor, input.limit);
  return { ok: true, total: matched.length, frame, edges: listed.rows, ...(listed.nextCursor ? { nextCursor: listed.nextCursor } : {}) };
}

/** A step's handle in replies, `node_4`, and back. */
export function nodeHandle(id: number): string {
  return `node_${id}`;
}

export function parseNode(handle: unknown): number | null {
  if (typeof handle !== "string") return null;
  const match = /^node_(\d+)$/.exec(handle);
  return match ? Number(match[1]) : null;
}

/** A probe's reply: the body, then the edges a blend picked, and the op as stored and as typed. */
export function probeEcho(baked: { op: ModelOp; typed: Record<string, unknown> }, body: Record<string, unknown>): Record<string, unknown> {
  const picked = baked.op.kind === "fillet" || baked.op.kind === "chamfer" || baked.op.kind === "transition" ? { edges: baked.typed.edges } : {};
  return { ...body, ...picked, stored: cleanOp(baked.op as unknown as Record<string, unknown>), typed: cleanOp(baked.typed), ...turnEcho(baked.typed), ...toolEcho(baked.typed), ...planeAxesEcho(baked.typed) };
}

/** A step the kernel refused, in plain words. A shape that would stand apart also hears how it may. */
export const stepRefusal = (error: string, kind?: string): string => orSeparate(plainModelError(error, kind));
const orSeparate = (reason: string): string => (reason.startsWith("This would add a separate") ? `${reason} Or give separate: true, and it stays a piece of its own in the same part.` : reason);

/** A Boolean whose tool misses the part, found from the boxes before the kernel is asked, with the gap in mm. */
export function disjointRefusal(bounds: { min: [number, number, number]; max: [number, number, number] }, op: ModelOp, pose: Affine = IDENTITY_POSE): { reason: string; gapMm: number; note: string } | null {
  if (op.kind !== "boolean" || op.separate) return null;
  const missed = disjointBoolean(bounds, op, op.op);
  if (!missed) return null;
  // In the solid's frame both boxes; the gap is a lower bound on how far the tool must move.
  const gap = Math.round(boxGap(bounds, primitiveBox(op)) * 100) / 100;
  // --- docs/plan-kicad-parts.md D8. Both boxes, in the frame the op was typed in, before the kernel is asked.
  const shown = (box: { min: readonly number[]; max: readonly number[] }) => {
    const placed = posedBox(box, pose);
    const at = (p: readonly number[]) => `[${p.map((v) => Math.round(v * 100) / 100 + 0).join(", ")}]`;
    return `${at(placed.min)} to ${at(placed.max)}`;
  };
  const note = `The tool's box (${shown(toolBox(op))}) does not reach the part (${shown(bounds)}).`;
  return { reason: orSeparate(op.op === "fuse" && gap > 0 ? `${missed} It is at least ${gap} mm clear of the part's bounding box.` : missed), gapMm: gap, note };
}

/** A box's eight corners through `pose`, and the box round them. */
function posedBox(box: { min: readonly number[]; max: readonly number[] }, pose: Affine): { min: number[]; max: number[] } {
  if (isIdentity(pose)) return { min: [...box.min], max: [...box.max] };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const x of [box.min[0]!, box.max[0]!]) for (const y of [box.min[1]!, box.max[1]!]) for (const z of [box.min[2]!, box.max[2]!]) {
    const p = applyPose(pose, [x, y, z]);
    for (let i = 0; i < 3; i += 1) { min[i] = Math.min(min[i]!, p[i]!); max[i] = Math.max(max[i]!, p[i]!); }
  }
  return { min, max };
}

/**
 * What the kernel's probe of `op` says: it fits (with the sentence, and the faces a two-size chamfer runs along), or
 * it does not (the reply body). A shell too thick says so in `tooThick`, for a caller that looks for the wall that fits.
 * `composite` refuses a cut that splits a piece off, as a pattern's step must not.
 */
export function probeVerdict(op: ModelOp, reply: Record<string, unknown>, pose: Affine, composite = false): { ok: true; text: string; firstFaces?: { edge: number; face: number; normal: number[] }[]; settled?: Settled } | { ok: false; body: Record<string, unknown>; tooThick?: string } {
  const tool = (op.kind === "join" ? "boolean" : op.kind) as ProbedTool;
  const view = probeFromBody(reply, op.kind === "group" ? op.steps.length : undefined);
  const note = probeNote(tool, view);
  // --- A9. A group probe names the step that failed, counting from 1. ---
  const failedStep = view?.phase === "done" && view.ok === false && view.failedStep != null ? { failedStep: view.failedStep } : {};
  if (!note || note.bad) {
    const tooThick = op.kind === "shell" && note?.bad && /too thick/.test(note.text) ? { tooThick: note.text } : {};
    const angle = typeof reply.nearest === "number" ? reply.nearest : null;
    const nearest = angle ?? offsetIn(reply.nearest, pose);
    const place = Array.isArray(nearest)
      ? ` The nearest offset that works is [${nearest.join(", ")}]; settle: true goes there.`
      : nearest != null ? ` The largest angle that works is ${nearest} degrees; settle: true stops there.` : op.kind === "moveFaces" && !op.settle && neighboursStay(typeof reply.error === "string" ? reply.error : null) ? " settle: true goes as far as they can follow." : "";
    return { ok: false, body: { ok: false, reason: orSeparate(`${note?.text ?? "This does not fit."}${place}`), ...(typeof reply.maxMm === "number" ? { maxMm: reply.maxMm } : {}), ...(nearest != null ? { nearest } : {}), ...failedStep }, ...tooThick };
  }
  // A pattern in one boolean is judged as that boolean: what it adds must join the part, and what it cuts must not
  // sever a piece, as each copy of a pattern is judged.
  const one = op.kind === "group" && op.combine && (op.source as { kind?: unknown } | undefined)?.kind === "pattern" ? { kind: "boolean", op: op.combine, separate: op.steps.every((step) => step.separate) } : null;
  const adds = (one ?? op) as { kind: string; op?: string; separate?: boolean };
  if (view?.phase === "done" && addsPiece(adds, view.measure)) {
    const found = pieceReport(reply, (p) => applyPose(pose, p));
    // A piece that was asked for may stand apart. A hollow the step sealed is refused either way.
    const where = adds.separate && found ? { ...found, pieces: [] } : found;
    if (!adds.separate || where?.voids.length) return { ok: false, body: { ok: false, reason: orSeparate(separateReason(where)), ...(where ? { where } : {}) } };
  }
  if (one && view?.phase === "done" && cutsOffPiece(one, view.measure)) {
    const where = pieceReport(reply, (p) => applyPose(pose, p));
    return { ok: false, body: { ok: false, reason: splitReason(where), ...(where ? { where } : {}) } };
  }
  if (composite && view?.phase === "done" && cutsOffPiece(op as { kind: string; op?: string }, view.measure)) {
    const where = pieceReport(reply, (p) => applyPose(pose, p));
    return { ok: false, body: { ok: false, reason: splitReason(where), ...(where ? { where } : {}) } };
  }
  const settled = settledPlace(reply, pose);
  if (settled) {
    if ("along" in settled && settled.along) {
      const rest = settled.shortMm > 1e-3 ? ` The bevel does not fit farther: that is ${settled.shortMm} mm short.` : "";
      return { ok: true, text: `This edge only goes along its face, and takes the bevel along all the way round: by [${settled.offset.join(", ")}].${rest}`, settled };
    }
    const what = op.kind === "moveEdges" ? "the edge" : op.kind === "turnFace" || (op.kind === "moveFaces" && op.faces.length === 1) ? "the face" : op.kind === "moveFaces" ? "the farthest face" : "it";
    return { ok: true, text: `The part would break there, so ${what} settles ${"deg" in settled ? `${settled.shortDeg} degrees` : `${settled.shortMm} mm`} short.`, settled };
  }
  const sides = chamferSides(reply.firstFaces, pose);
  if (sides) return { ok: true, text: `${note.text} ${sides.text}`, firstFaces: sides.rows };
  return { ok: true, text: note.text };
}

/** Where a move went when the place asked for would break the part, in the frame the offset was typed in; how far a face turned; or how far each face moved. `along`: the edge only goes along one face, and `shortMm` is what is missing there. */
export type Settled = { offset: number[]; shortMm: number; along?: true } | { deg: number; shortDeg: number } | { distances: number[]; shortMm: number };

/** An offset the engine answers in the solid's frame, in the frame ops are typed in. */
function offsetIn(offset: unknown, pose: Affine): number[] | null {
  return Array.isArray(offset) ? turnOffset(pose, offset as number[]).map((v: number) => roundTo(v, 4)) : null;
}

export function settledPlace(reply: Record<string, unknown>, pose: Affine): Settled | null {
  const { offset, shortMm, along, deg, shortDeg, distances } = (reply.settled ?? {}) as { offset?: unknown; shortMm?: unknown; along?: unknown; deg?: unknown; shortDeg?: unknown; distances?: unknown };
  if (Array.isArray(distances) && typeof shortMm === "number") return { distances: (distances as number[]).map((v: number) => roundTo(v, 4)), shortMm: roundTo(shortMm, 4) };
  if (typeof deg === "number" && typeof shortDeg === "number") return { deg: roundTo(deg, 4), shortDeg: roundTo(shortDeg, 4) };
  const place = offsetIn(offset, pose);
  return place && typeof shortMm === "number" ? { offset: place, shortMm: roundTo(shortMm * poseScale(pose), 4), ...(along === true ? { along: true as const } : {}) } : null;
}

/** Steps the kernel settles or names more of: what it did is what is stored and answered. */
const ECHOED = new Set<ModelOp["kind"]>(["moveFaces", "moveEdges", "turnFace", "moveFeature", "deleteFaces"]);

/**
 * The op an applied step stores: a blend as the kernel echoes it (each picked edge as a reference with its signature,
 * so a replay after an edit above, or a variable that moves the part, finds the same edge rather than whatever has
 * its old index), an edge, a face or a hole where it settled, a delete with every face that went, and a transition the kernel found all lips as one.
 */
export function storedOp(op: ModelOp, reply: Record<string, unknown>): ModelOp {
  const echo = reply.op && typeof reply.op === "object" ? reply.op as ModelOp : null;
  const blended = (op.kind === "fillet" || op.kind === "chamfer" || ECHOED.has(op.kind)) && echo?.kind === op.kind ? { ...echo, ...(op.exprs ? { exprs: op.exprs } : {}) } : op;
  // --- Print transitions, step 4: a step the kernel found all lips is stored as one, as the app stores the echo.
  return op.kind === "transition" && echo?.kind === "transition" && echo.case && !op.case ? { ...op, case: echo.case } : blended;
}

/**
 * A step the kernel applied but that is not what it meant: a fuse that lost the part, a cut that took more than its
 * tool, a step that lost most of the volume, or a Boolean that left pieces meeting along an edge.
 */
export function stepGuard(op: ModelOp, prior: SolidView | null, after: SolidView | null, pose: Affine): { reason: string; touching?: true; damaged?: true } | null {
  if (!prior || !after) return null;
  const box = op.kind === "boolean" ? primitiveBox(op) : null;
  const lost = lostVolume(op as { kind: string; op?: string }, prior.volumeMm3, after.volumeMm3, op.kind === "boolean" ? cutToolVolume(op) : null);
  if (lost) return { reason: lost };
  // Every kind is judged by what it changed: an extrude-cut whose result Open CASCADE built wrong is refused as a
  // Boolean's is, and edges the part already had (an imported part may bring some) never refuse a sound step.
  const place = (at: [number, number, number]) => applyPose(pose, at).map((v) => Math.round(v * 100) / 100) as [number, number, number];
  return meshGuard(op as { kind: string; op?: string }, prior, after, box, place);
}

/** An applied step's reply: its handle, the op as stored and as typed, and what a combined group or cells counted. */
export function appliedReply(node: number, baked: { op: ModelOp; typed: Record<string, unknown> }, reply: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  // --- I19–I20: what a combined group or an extrude of cells did, as the kernel counted it.
  const counted = { ...(reply.cells ? { cells: reply.cells } : {}), ...(reply.combined ? { combined: reply.combined } : {}) };
  return { ok: true, node: nodeHandle(node), ...extra, stored: compactEcho(cleanOp((ECHOED.has(baked.op.kind) ? storedOp(baked.op, reply) : baked.op) as unknown as Record<string, unknown>)), typed: compactEcho(cleanOp(baked.typed)), ...turnEcho(baked.typed), ...toolEcho(baked.typed), ...planeAxesEcho(baked.typed), ...counted };
}

/**
 * --- D24. The workplane in model space, where ops are typed. It is stored in the part's own frame, as the app and the
 * file keep it, so it moves with the part when it is placed. Global is model space itself, on any pose.
 */
export function typedPlaneOf(own: Workplane, pose: Affine): Workplane {
  if (isIdentity(pose) || isGlobalFrame(own)) return own;
  return workplaneIn(own, pose);
}

/**
 * What composite ops and face selectors read of a part: its faces' frames and the typed workplane. A moved part is read
 * in model space, as the app reads it, since every op goes through toSolidOp once; the posed mesh and its face frames
 * are kept per solid and pose (posedContext), so a batch reads them once.
 */
export function partExpandContext(solid: SolidView | null, pose: Affine, own: Workplane): ExpandContext {
  if (solid && !isIdentity(pose)) return { ...posedContext(solid, pose), plane: typedPlaneOf(own, pose) };
  // --- A3 composite features: one context builder for the session and the panel. ---
  return expandContextFromSolid(
    solid ? { positions: solid.positions, triangles: solid.triangles, faces: solid.faces as FrameFace[] } : null,
    own,
    {
      matchFaces: (faces, input) => facesMatching(faces as Parameters<typeof facesMatching>[0], input),
      stand: (positions, frame, depth, overlap) => standRegion(positions as Float32Array, frame, depth, overlap),
      closeCracks,
    },
  );
}

/**
 * section on a solid (I5-I7, R-B): a flat face's outline inset by insetMm, or the part cut by `cuts`, each read exactly
 * by the kernel through `call` (which adds the tree's key and the shown step), in each plane's frame with the extrude
 * origin and turn that draw in it. The kernel reads the solid in its own frame; the answer names the frame the part's
 * numbers are typed in.
 */
export async function solidSections(input: Record<string, unknown>, chordMm: number, cuts: CutPlane[] | null, pose: Affine, ctx: ExpandContext, call: (request: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<{ sections: Record<string, unknown>[]; extra: Record<string, unknown> } | { reason: string }> {
  const restate = (reply: Record<string, unknown>, plane: Workplane, cut?: CutPlane): Record<string, unknown> => {
    const { id: _id, face: _face, frame: _frame, origin: _origin, turn: _turn, ...rest } = reply;
    return {
      ...(cut ? { plane: { origin: cut.origin, normal: cut.normal } } : {}),
      frame: frameOf(plane),
      origin: frameOf(plane).origin,
      turn: plane.turn.map((n) => Math.round(n * 1e6) / 1e6),
      ...rest,
    };
  };
  if (!cuts) {
    const index = typeof input.face === "number" ? input.face : input.face && typeof input.face === "object" ? ctx.faceBy(input.face as Record<string, unknown>) : { reason: "face is an index or {normal, nearPoint}." };
    if (typeof index !== "number") return { reason: index.reason };
    const framed = ctx.face(index);
    if ("reason" in framed) return { reason: framed.reason };
    const own = workplaneOwn(framed.plane, pose);
    const reply = await call({ call: "faceOutline", face: index, insetMm: typeof input.insetMm === "number" ? input.insetMm : 0, chordMm, frame: frameNumbers(own) });
    if (typeof reply.error === "string" && reply.error) return { reason: plainModelError(reply.error) };
    return { sections: [restate(reply, framed.plane)], extra: { face: index } };
  }
  const sections: Record<string, unknown>[] = [];
  for (const [index, cut] of cuts.entries()) {
    const own = workplaneOwn(cut.plane, pose);
    const normal = axesOf(own)[2];
    const reply = await call({ call: "section", origin: own.origin, normal, frame: frameNumbers(own), chordMm });
    if (typeof reply.error === "string" && reply.error) return { reason: `Plane ${index + 1}: ${plainModelError(reply.error)}` };
    sections.push(restate(reply, cut.plane, cut));
  }
  return { sections, extra: {} };
}

/** A model-space point in the workplane's frame, the frame a part's ops are typed in. */
export function typedPointIn(plane: Workplane, p: [number, number, number]): [number, number, number] {
  if (isGlobalFrame(plane)) return p;
  const m = eulerOrient(plane.turn[0], plane.turn[1], plane.turn[2]);
  const d = [p[0] - plane.origin[0], p[1] - plane.origin[1], p[2] - plane.origin[2]];
  return [0, 1, 2].map((c) => m[c]! * d[0]! + m[3 + c]! * d[1]! + m[6 + c]! * d[2]!) as [number, number, number];
}

/** An edit's built steps: each step's op as the kernel stored it and its fingerprint, by id. */
export function readBuilt(value: unknown): Map<number, { op: ModelOp; fingerprint: Fingerprint | null }> | null {
  if (!Array.isArray(value)) return null;
  const out = new Map<number, { op: ModelOp; fingerprint: Fingerprint | null }>();
  for (const step of value) {
    if (!step || typeof step !== "object") return null;
    const row = step as { id?: unknown; op?: unknown; fingerprint?: unknown };
    const kind = row.op && typeof row.op === "object" ? (row.op as { kind?: unknown }).kind : undefined;
    if (typeof row.id !== "number" || typeof kind !== "string") return null;
    out.set(row.id, { op: row.op as ModelOp, fingerprint: readFingerprint(row.fingerprint) });
  }
  return out;
}

/** The step an edit could not build, and why. */
export function readBroken(value: unknown): { id: number; error: string } | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { id?: unknown; error?: unknown };
  return typeof row.id === "number" && typeof row.error === "string" ? { id: row.id, error: row.error } : null;
}
