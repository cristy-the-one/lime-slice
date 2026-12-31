/**
 * Applying ops: model_apply, model_apply_batch, and model_build, with the links and expressions they carry.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { type QueueResult, runInOne, runQueue, type RunOptions, runList, type StepsPort } from "../../src/modeling/run-steps.ts";
import { plainModelError } from "../../src/modeling/model-error.ts";
import { probeKey } from "../../src/model-feasibility.ts";
import { rootSpec } from "../../src/model-primitive.ts";
import { applyRequest, gotoRequest } from "../../src/model-request.ts";
import { engineToolMm } from "./probe.ts";
import { appliedReply, partExpandContext, settledPlace, typedPlaneOf, typedPointIn, stepGuard, stepRefusal, storedOp, parseNode } from "../../src/modeling/model-calls.ts";
import { solidView } from "./sheet.ts";
import { profilePlane } from "../../src/modeling/bake.ts";
import { bakeCells } from "../../src/modeling/composite-apply.ts";
import { labelBox } from "../../src/modeling/part-reads.ts";
import { AnchorError, hasAnchor, resolveAnchors, type Box } from "../../src/modeling/anchors.ts";
import { exprLeaves, linkedExprs, withLeaf } from "../../src/modeling/links.ts";
import { applyPose, typedPoseOf } from "../../src/model-space.ts";
import { toSolidOp } from "../../src/model-solid-op.ts";
import { dropped, jumped, opLabel, pathTo, rechained, reserveId, withChild, withNode, type GroupOp, type ModelOp, type ModelTree, type ProfileLoop } from "../../src/model-tree.ts";
import { liteSolid, queueableOp } from "../../src/recipe/queue.ts";
import { runEndingAt } from "../../src/plugin-step.ts";
import { workplaneOwn, type Workplane } from "../../src/workplane.ts";
import { planePrimitive } from "../../src/model-solid-op.ts";
import { ProtocolError } from "../engine.ts";
import { expand, featureCopies, isComposite, primitiveFrom, type ExpandContext, type Piece } from "../../src/modeling/compose.ts";
import { stepOutOfDate, withExprs } from "../../src/modeling/params.ts";
import { isFeatureTool } from "../../src/model-features.ts";
import { boughtReply } from "./plate.ts";
import { CHORD, NAME_LIMIT, type PlateObject, UNKNOWN_OBJECT, firstAfter, stableKey, typedExprs } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse, refusePartReason } from "../refusals.ts";
import { ensureMeshes, lightSolid } from "./mesh-end.ts";

/**
 * model_apply. A plain op needs a passed probe, or `probe: true` to check it here first. A composite op (pattern,
 * mirror, pocket, boss, texture) always checks each step as it goes and is one undo step.
 */
async function applyTool(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const anchored = this.anchored(obj, input.op as Record<string, unknown>);
  if ("reason" in anchored) return refuse("bad-anchor", anchored.reason);
  const raw = anchored.op;
  const texts = this.pendingTexts;
  this.pendingTexts = [];
  if (isComposite(raw?.kind)) {
    const { checkpoints: _checkpoints, ...ran } = await this.applyMany(obj, [raw], { label: typeof raw.label === "string" ? raw.label : undefined, texts });
    return { ...ran, ...this.takeNotLinked() };
  }
  if (input.probe === true) {
    const probed = await this.probe(obj, raw);
    if (probed.ok !== true) return { ...probed, applied: false };
  }
  const baked = this.bake(obj, structuredClone(raw));
  const exprs = "reason" in baked ? undefined : this.plainLinks(obj, raw, texts[0], baked.op);
  const done = await this.apply(obj, raw);
  if (done.ok === true) this.keepExprs(obj, parseNode(done.node), exprs);
  return done.ok === true ? { ...done, ...this.takeNotLinked() } : done;
}

/** --- D25. An applied op's node keeps the expressions it was typed with. */
function keepExprs(this: Session, obj: PlateObject, id: number | null, exprs: Record<string, string> | undefined): void {
  const node = id === null ? undefined : obj.tree?.nodes.get(id);
  if (!exprs || !node?.op || !obj.tree || id === null) return;
  obj.tree = withNode(obj.tree, id, { op: withExprs(node.op, exprs) });
}

/**
 * --- Gaps A1–A3. The `exprs` of each op `make` stores from the typed op `raw`, linked to the expressions its twin
 * holds and to the workplane's: `make` is the same typed-to-stored path the call takes, run again with each typed
 * number moved (`linkedExprs`). `stored` is what was stored, by `make`'s index.
 */
function linksOf(this: Session, obj: PlateObject, raw: Record<string, unknown>, twin: unknown, make: (op: Record<string, unknown>) => readonly ModelOp[] | null, stored: readonly (ModelOp | null)[]): (Record<string, string> | undefined)[] {
  const own = twin === undefined ? [] : exprLeaves(raw, twin, this.followsParameters);
  const typed = obj.workplaneTyped;
  const plane = typed ? exprLeaves({ origin: typed.origin, turn: typed.turn }, typed.text, this.followsParameters) : [];
  const leaves = [...own, ...plane];
  if (leaves.length === 0) return stored.map(() => undefined);
  const saved = obj.workplane;
  const links = linkedExprs(leaves, (values) => {
    let op: unknown = raw;
    own.forEach((leaf, i) => {
      op = withLeaf(op, leaf.path, values[i]!);
    });
    if (typed && plane.length > 0) {
      let moved: unknown = { origin: typed.origin, turn: typed.turn };
      plane.forEach((leaf, j) => {
        moved = withLeaf(moved, leaf.path, values[own.length + j]!);
      });
      const { origin, turn } = moved as { origin: [number, number, number]; turn: [number, number, number] };
      obj.workplane = workplaneOwn({ source: typed.source, origin, turn }, obj.modelPose);
    }
    try {
      return make(structuredClone(op) as Record<string, unknown>);
    } finally {
      obj.workplane = saved;
    }
  }, stored);
  for (const leaf of links.unlinked) {
    if (this.notLinked.length >= 20) break;
    const field = `${leaves.indexOf(leaf) >= own.length ? "workplane." : ""}${leaf.path.join(".")}`;
    this.notLinked.push({ ...(this.linkingOp !== undefined ? { op: this.linkingOp } : {}), field, text: leaf.text });
  }
  return links.exprs;
}

/** --- Gaps A3. The expressions this call typed that no stored number follows, for its reply. */
function takeNotLinked(this: Session): Record<string, unknown> {
  const rows = this.notLinked;
  this.notLinked = [];
  this.linkingOp = undefined;
  if (rows.length === 0) return {};
  return { notLinked: rows, notLinkedNote: "These expressions set the numbers once but do not follow a parameter change (a count, or a turn off a tilted plane, moves more than a fixed sum). Rerun the recipe after changing them." };
}

/**
 * `op` with the links of `exprs` its stored numbers match at the current parameters. A piece stored other than as
 * planned (shortened so it does not only touch) drops the links it no longer matches, so it is never out of date at once.
 */
function inDateExprs(this: Session, op: ModelOp, exprs: Record<string, string> | undefined): ModelOp {
  if (!exprs) return op;
  const kept = Object.fromEntries(Object.entries(exprs).filter(([key, text]) => !stepOutOfDate({ ...op, exprs: { [key]: text } } as ModelOp, this.params)));
  return Object.keys(kept).length > 0 ? withExprs(op, kept) : op;
}

/** The links of one plain op, as `bake` stores it. Partitions and joins keep none. */
function plainLinks(this: Session, obj: PlateObject, raw: Record<string, unknown>, twin: unknown, stored: ModelOp | null): Record<string, string> | undefined {
  if (!stored || raw.kind === "partition" || raw.kind === "join") return undefined;
  return this.linksOf(obj, raw, twin, (op) => {
    const baked = this.bake(obj, op);
    return "reason" in baked ? null : [baked.op];
  }, [stored])[0];
}

async function apply(this: Session, obj: PlateObject, raw: unknown): Promise<Record<string, unknown>> {
  const toolReason = await this.openJoinTool(raw);
  if (toolReason) return refuse("needs-solid-tool", toolReason);
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  const baked = this.bake(obj, raw);
  if ("reason" in baked) return refusePartReason(baked.reason, "bad-op");
  const done = await engineToolMm(this, await this.applyBaked(obj, tree, baked, raw), baked.typed);
  const label = raw && typeof raw === "object" ? (raw as { label?: unknown }).label : undefined;
  if (done.ok === true && typeof label === "string" && label.trim()) {
    const node = parseNode(done.node);
    if (node !== null) this.rename(obj, node, label);
    return { ...done, label: label.trim().slice(0, 80) };
  }
  return done;
}

async function applyBaked(this: Session, obj: PlateObject, tree: ModelTree, baked: { op: ModelOp; typed: Record<string, unknown> }, raw: unknown, budgetMs?: number, unmeshed?: readonly Box[]): Promise<Record<string, unknown>> {
  if (baked.op.kind === "partition") return this.applyPartition(obj, tree, baked.op, baked.typed, budgetMs);
  if (baked.op.kind === "split") {
    const note = this.splitCheck(obj, baked.op);
    if (note.bad) return refuse("does-not-fit", note.text);
  }
  const key = probeKey(String(tree.current), baked.op);
  if (!obj.probes.has(key)) return refuse("not-probed", "Probe this edit first, or pass probe: true. It was not applied.", undefined, NEXT.probe);
  const [reserved, node] = reserveId(tree);
  obj.tree = reserved;
  const keep = baked.op.kind === "split" ? this.splitKeep(raw) : baked.op.kind === "trimSplit" ? (baked.op.keep ?? "above") : "both";
  const otherKey = (baked.op.kind === "split" || baked.op.kind === "trimSplit") && keep === "both" ? `mcp-split-${obj.id}-${node}` : undefined;
  let reply: Record<string, unknown>;
  // A recipe that meshes once at its end asks for no mesh after a plain step (mesh-end.ts).
  // So does a queued group that is not the last of its flush (`unmeshed`: the boxes of its fuse tools, `applyQueued`).
  const noMesh = ((this.meshDeferNow && (baked.op.kind === "boolean" || baked.op.kind === "extrude")) || unmeshed !== undefined) && otherKey === undefined;
  try {
    reply = await this.treeCall({ ...applyRequest(tree.key, tree.current, node, baked.op, CHORD, otherKey), ...(noMesh ? { mesh: false } : {}) }, baked.op.kind, budgetMs);
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) {
    // --- A9. The kernel's failedStep is the piece inside a group, counting from 1. ---
    const failedStep = Number.isInteger(reply.failedStep) ? { failedStep: reply.failedStep as number } : {};
    return { ok: false, code: "kernel-refused", reason: stepRefusal(reply.error, baked.op.kind), ...failedStep };
  }
  const stored = storedOp(baked.op, reply);
  obj.tree = withChild(obj.tree, tree.current, { id: node, op: stored, label: opLabel(stored), fingerprint: null });
  const prior = obj.solid;
  const lite = noMesh && reply.format === "lime-solid-lite";
  const solid = lite ? (unmeshed ? liteSolid(reply, prior, unmeshed) : lightSolid(reply, prior, baked.op)) : solidView(reply);
  if (solid) obj.solid = solid;
  obj.probes.clear();
  // --- A9. Each piece of a group was already guarded. A group of cuts may remove more than half on purpose. ---
  const guarded = baked.op.kind === "group" ? null : stepGuard(baked.op, prior, obj.solid, typedPoseOf(obj));
  if (guarded) {
    await this.takeBack(obj, tree.current, node);
    return { ok: false, code: "step-guard", ...guarded };
  }
  // The step has no mesh yet: the run asks for it when a call reads the part, and at its end. An engine that sent no box has it now.
  if (lite) {
    this.meshPending.set(obj.id, node);
    if (!solid) {
      const why = await ensureMeshes(this);
      if (why) return { ok: false, code: "kernel-refused", reason: why };
    }
  }
  const leftPlate = baked.op.kind === "join" && !baked.op.keepTool ? baked.op.tool.object : undefined;
  if (leftPlate) await this.followJoins(obj);
  const other = otherKey ? this.keepOtherHalf(obj, otherKey, reply.other, node) : undefined;
  const kept = baked.op.kind === "split" ? (keep === "both" ? "both" : this.keptSide(obj, baked.op)) : undefined;
  const settled = settledPlace(reply, typedPoseOf(obj));
  return appliedReply(node, baked, reply, { ...(settled ? { settled } : {}), ...(other ? { other } : {}), ...(kept ? { kept } : {}), ...(leftPlate ? { toolLeftPlate: leftPlate } : {}) });
}

/** Back to `to`, and `node` out of the history: a step the guard refused leaves no trace. */
async function takeBack(this: Session, obj: PlateObject, to: number, node: number): Promise<void> {
  await this.gotoNode(obj, to);
  if (obj.tree?.nodes.has(node)) this.drop(obj, node);
}

/**
 * What composite ops need to expand: the object's workplane, and any flat face's frame and U, V extent.
 * The builder is shared with the app's feature tools (`src/modeling/frames.ts`).
 */
function expandContext(this: Session, obj: PlateObject): ExpandContext {
  const ctx = this.expandContextOf(obj);
  const log = this.pickLog.getStore();
  const detail = ctx.faceByDetail;
  if (!log || !detail) return ctx;
  // --- I8. Each face a selector resolves to is kept for the call's reply.
  return {
    ...ctx,
    faceBy: (selector) => {
      const pick = detail(selector);
      if ("reason" in pick) return pick;
      const near = Array.isArray(selector.nearPoint) ? (selector.nearPoint as number[]).slice(0, 3) : undefined;
      if (!log.some((row) => row.index === pick.index && JSON.stringify(row.nearPoint) === JSON.stringify(near)) && log.length < 16) log.push({ ...pick, ...(near ? { nearPoint: near } : {}) });
      return pick.index;
    },
  };
}

function expandContextOf(this: Session, obj: PlateObject): ExpandContext {
  return partExpandContext(obj.solid, typedPoseOf(obj), obj.workplane);
}

/**
 * --- D28. A feature typed with a face selector is stored with the face it found, as the app stores its pick, so an
 * edit in the app and a replay re-expand on that face. A selector that finds none is left for expand to refuse.
 */
function withFaceIndex(this: Session, obj: PlateObject, raw: Record<string, unknown>): Record<string, unknown> {
  if (!isFeatureTool(raw.kind) || raw.face === undefined || raw.faceIndex !== undefined || !raw.face || typeof raw.face !== "object") return raw;
  const index = this.expandContext(obj).faceBy(raw.face as Record<string, unknown>);
  if (typeof index !== "number") return raw;
  const { face: _face, ...rest } = raw;
  return { ...rest, faceIndex: index };
}

/**
 * The plane a profile is drawn on: origin and turn as given, else a face (face or faceIndex, with from: corner putting
 * U, V = 0 at the face's min corner), else the object's workplane.
 */
function profilePlaneMethod(this: Session, obj: PlateObject, spec: Record<string, unknown>): { origin: [number, number, number]; turn: [number, number, number] } | { reason: string } {
  return profilePlane(spec, this.bakeContext(obj));
}

/** A plain Boolean op typed in the object's workplane, as a part-frame piece. */
function pieceOf(this: Session, obj: PlateObject, raw: Record<string, unknown>): Piece | { reason: string } {
  const local = primitiveFrom(raw, "box");
  if ("reason" in local) return local;
  const op = raw.op === "fuse" || raw.op === "common" ? raw.op : "cut";
  if (op !== "cut" && local.seat) return { reason: "A bearing seat is a cut: use Boolean → Cut." };
  return { op, spec: planePrimitive(local, this.typedPlane(obj)), merge: true };
}

/** What running steps on `obj` needs of the session (src/modeling/run-steps.ts). `at` is the step it opened at. */
function stepsPort(session: Session, obj: PlateObject, at: number, call: { offset?: number; count?: number; texts?: readonly unknown[] } = {}): StepsPort {
  const offset = call.offset ?? 0;
  const count = call.count ?? 1;
  const meta = session.callContext.getStore();
  const takeBack = async (to: number, first: number, otherwise: string) => {
    const back = await session.gotoNode(obj, to);
    if (back.ok !== true) return String(back.reason ?? otherwise);
    if (obj.tree?.nodes.has(first)) session.drop(obj, first);
    return null;
  };
  const probeApply: StepsPort["probeApply"] = async (baked, budgetMs, unmeshed) => {
    const opened = await session.opened(obj);
    if ("reason" in opened) {
      const missed = refuse("bad-anchor", opened.reason);
      return { probed: missed, done: missed };
    }
    const probed = await session.probeBaked(obj, opened, opened.current, baked, false, false, budgetMs);
    return { probed, done: probed.ok === true ? await session.applyBaked(obj, opened, baked, {}, budgetMs, unmeshed) : probed };
  };
  const applyCopy = async (raw: Record<string, unknown>) => {
    const probed = await session.probe(obj, raw);
    return probed.ok === true ? session.apply(obj, raw) : probed;
  };
  return {
    current: () => obj.tree?.current ?? at,
    solid: () => obj.solid,
    pose: () => typedPoseOf(obj),
    context: () => session.expandContext(obj),
    profilePlane: (spec) => session.profilePlane(obj, spec),
    pieceOf: (op) => session.pieceOf(obj, op),
    nodeOp: (node) => obj.tree?.nodes.get(node)?.op ?? undefined,
    anchored: (raw) => session.anchored(obj, raw),
    withFaceIndex: (raw) => session.withFaceIndex(obj, raw),
    bake: (raw) => session.bake(obj, raw),
    cells: (raw) => session.bakeCells(obj, raw),
    async one(raw, index) {
      const twin = call.texts?.[index];
      session.linkingOp = index + offset;
      const baked = twin === undefined ? null : session.bake(obj, structuredClone(raw));
      const exprs = baked && !("reason" in baked) ? session.plainLinks(obj, raw, twin, baked.op) : undefined;
      const done = await applyCopy(raw);
      if (done.ok === true) session.keepExprs(obj, parseNode(done.node), exprs);
      return done;
    },
    applyCopy,
    async applyPiece(baked) {
      const opened = await session.opened(obj);
      if ("reason" in opened) {
        const missed = refuse("bad-anchor", opened.reason);
        return { probed: missed, done: missed };
      }
      const probed = await session.probeBaked(obj, opened, opened.current, baked, false, true);
      return { probed, done: probed.ok === true ? await session.applyBaked(obj, opened, baked, {}) : probed };
    },
    probeApply,
    budgetMs: session.modelTimeoutMs(),
    fold: (from, first, group) => session.foldGroup(obj, from, first, group),
    back: (to, first) => takeBack(to, first, "The steps could not be taken back."),
    rename: (node, label) => void session.rename(obj, node, label),
    async rewind(to, first, keep) {
      if (obj.treeStale && obj.tree?.nodes.has(to)) obj.tree = jumped(obj.tree, to);
      if (first === null) return;
      if (obj.treeStale || obj.tree?.current !== to) await session.gotoNode(obj, to);
      if (!keep && obj.tree?.nodes.has(first)) session.drop(obj, first);
    },
    oneUndo: (run) => void (obj.groups = [...(obj.groups ?? []), run]),
    // --- Gaps A3. A pattern's or mirror's steps link one by one, read now on the solid they expanded on. A feature
    // re-expands from its source in the app, so it links its source's fields instead (`stored`).
    linker(raw, index, context, expands) {
      const twin = call.texts?.[index];
      session.linkingOp = index + offset;
      if (twin === undefined || !expands || isFeatureTool(raw.kind)) return (step) => step;
      const make = (op: Record<string, unknown>): ModelOp[] | null => {
        const ctx = { ...context, plane: session.typedPlane(obj) };
        const copies = featureCopies(op, ctx.plane, (spec) => session.profilePlane(obj, spec));
        if (copies === null) {
          const parts = expand(op, ctx, (piece) => session.pieceOf(obj, piece));
          return "reason" in parts ? null : parts.map((piece) => toSolidOp(piece.step ? (piece.step as unknown as ModelOp) : { kind: "boolean", op: piece.op, ...piece.spec }, obj.modelPose));
        }
        if ("reason" in copies) return null;
        const baked = copies.map((copy) => session.bake(obj, copy));
        return baked.every((step) => !("reason" in step)) ? baked.map((step) => (step as { op: ModelOp }).op) : null;
      };
      const planned = make(structuredClone(raw));
      const links = planned ? session.linksOf(obj, raw, twin, make, planned) : [];
      return (step, piece) => session.inDateExprs(step, links[piece]);
    },
    stored(node, raw, index) {
      const twin = call.texts?.[index];
      if (twin !== undefined && isFeatureTool(raw.kind)) session.keepExprs(obj, node, typedExprs(twin));
    },
    aborted: () => meta?.signal?.aborted === true,
    // Progress per step, so a client that resets its timeout on progress keeps waiting for a long batch.
    progress(index, step, steps, doing) {
      const fraction = Math.min(0.999, (index + (steps > 0 ? step / steps : 0)) / Math.max(1, count));
      const stage = `op ${index + 1 + offset} of ${count + offset}${doing ? `, ${doing}` : steps > 1 ? `, step ${step + 1} of ${steps}` : ""}`;
      if (meta) {
        meta.fraction = fraction;
        meta.stage = stage;
      }
      const top = meta?.plan ?? meta;
      session.onProgress?.("model", top?.fraction ?? fraction, top?.stage ?? stage, meta?.progressToken);
    },
  };
}

/** Several edits as one (`runList`). `texts` are the ops as they were typed, for the steps to keep their links. */
async function applyMany(this: Session, obj: PlateObject, raws: Record<string, unknown>[], options: RunOptions & { texts?: readonly unknown[] }): Promise<Record<string, unknown>> {
  const opened = await this.opened(obj);
  if ("reason" in opened) return refuse("model-unavailable", opened.reason);
  return runList(stepsPort(this, obj, opened.current, { offset: options.offset, count: raws.length, texts: options.texts }), raws, options);
}

/**
 * The run of pieces from `firstPiece` to the current step, folded by the engine into `group` under `before`: the group
 * node's id, null when the engine would not fold it (the caller then builds the group), or the failure when the
 * modeler had to be restarted.
 */
async function foldGroup(this: Session, obj: PlateObject, before: number, firstPiece: number, group: GroupOp): Promise<number | Record<string, unknown> | null> {
  const tree = obj.tree;
  if (!tree || obj.treeStale || !pathTo(tree, tree.current).includes(firstPiece)) return null;
  const [reserved, node] = reserveId(tree);
  const without = dropped(jumped(reserved, before), firstPiece);
  if (!without) return null;
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall({ call: "fold", key: tree.key, parent: before, node, op: group, last: tree.current, chordMm: CHORD }, "group");
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    if (err instanceof ProtocolError) return null;
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) return null;
  obj.tree = withChild(without, before, { id: node, op: group, label: opLabel(group), fingerprint: null });
  const solid = solidView(reply);
  if (solid) obj.solid = solid;
  obj.probes.clear();
  return node;
}

/**
 * --- docs/plan-native-recipes.md 7.1. A recipe's op as a queued tool: its stored op, and its tool's kind and box from
 * the engine (the tool built alone). Null when it is not a plain fuse or cut, names a face, or its tool does not build.
 */
async function queueTool(this: Session, obj: PlateObject, raw: Record<string, unknown>): Promise<{ kind: "fuse" | "cut"; box: Box; merge: boolean; baked: { op: ModelOp; typed: Record<string, unknown> } } | null> {
  if (!queueableOp(raw)) return null;
  const tree = await this.opened(obj);
  if ("reason" in tree) return null;
  const baked = this.bake(obj, structuredClone(raw));
  if ("reason" in baked) return null;
  const kind = (baked.op as { op?: unknown }).op;
  if (kind !== "fuse" && kind !== "cut") return null;
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall({ call: "toolBox", op: baked.op }, "boolean");
  } catch {
    return null;
  }
  const min = reply.min as Box["min"] | undefined;
  const max = reply.max as Box["max"] | undefined;
  if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3) return null;
  return { kind, box: { min, max }, merge: (baked.op as { merge?: unknown }).merge === true, baked };
}

async function applyQueued(this: Session, obj: PlateObject, ops: { op: ModelOp; label?: string; box?: Box }[], groups: number[][], stopped?: () => string | null): Promise<QueueResult> {
  const opened = await this.opened(obj);
  if ("reason" in opened) return { ok: false, code: "model-unavailable", reason: opened.reason };
  const show = async (node: number) => {
    const reply = await this.treeCall(gotoRequest(obj.tree!.key, node, CHORD), "edit");
    return typeof reply.error === "string" && reply.error ? null : reply;
  };
  return runQueue({
    ...stepsPort(this, obj, opened.current),
    takeBack: (to, first) => this.takeBack(obj, to, first).catch(() => undefined),
    // The queue keeps track of its own unmeshed step: the next group builds on it, and the last one is meshed.
    unmeshed: (node) => this.meshPending.get(obj.id) === node && this.meshPending.delete(obj.id),
    meshAt: async (bare, node) => {
      try {
        const shown = await show(bare);
        return (await show(node)) && shown ? solidView(shown) : null;
      } catch {
        return null;
      }
    },
    reserve: (count) => Array.from({ length: count }, () => {
      const [tree, id] = reserveId(obj.tree!);
      obj.tree = tree;
      return id;
    }),
    unfold: async (from, last, nodes) => {
      try {
        const reply = await this.treeCall({ call: "unfold", key: obj.tree!.key, from, last, nodes }, "group");
        return typeof reply.error === "string" && reply.error ? { code: "kernel-refused", reason: plainModelError(reply.error) } : null;
      } catch (err) {
        if (this.lostReply(err)) return { code: "model-runaway", reason: "The modeler stopped while the queued steps were stored." };
        return { code: "kernel-refused", reason: err instanceof Error ? err.message : String(err) };
      }
    },
    rechain: (from, added, rows) => {
      obj.tree = rechained(obj.tree!, from, added, rows);
      if (obj.solid) obj.solid = { ...obj.solid, id: rows[rows.length - 1]!.id };
      obj.probes.clear();
    },
  }, ops, groups, stopped);
}

/**
 * I20: an array whose cell is loops, as one extrude of cells on the face. The lattice is laid out as any array's; the
 * kernel clips every cell to the face's outline less the margin (read from the solid, so curved edges count), leaves
 * out slivers under minArea, rounds the corners, and builds every cell in one boolean.
 */
async function bakeCellsMethod(this: Session, obj: PlateObject, raw: Record<string, unknown>): Promise<{ op: ModelOp; typed: Record<string, unknown> } | { reason: string }> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return { reason: tree.reason };
  return bakeCells(raw, this.expandContext(obj), typedPoseOf(obj), async (face, insetMm, frame) => {
    const outline = await this.treeCall({ call: "faceOutline", key: tree.key, node: tree.current, face, insetMm, chordMm: 0.05, frame }, "array");
    if (typeof outline.error === "string" && outline.error) return { reason: plainModelError(outline.error) };
    return Array.isArray(outline.loops) ? (outline.loops as ProfileLoop[]) : [];
  });
}

async function applyBatch(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ops = Array.isArray(input.ops) ? input.ops as Record<string, unknown>[] : [];
  if (ops.length === 0) return refuse("bad-argument", "The batch needs at least one op.");
  if (input.combine === "cut" || input.combine === "fuse") {
    const opened = await this.opened(obj);
    if ("reason" in opened) return refuse("model-unavailable", opened.reason);
    return runInOne(stepsPort(this, obj, opened.current), ops, input.combine, typeof input.label === "string" ? input.label : undefined);
  }
  const texts = this.pendingTexts;
  this.pendingTexts = [];
  const { checkpoints: _checkpoints, ...ran } = await this.applyMany(obj, ops, { label: typeof input.label === "string" ? input.label : undefined, onError: input.onError, texts });
  return { ...ran, ...this.takeNotLinked() };
}

/**
 * A new solid, a batch of edits on it, and a commit, in one call. A build that was refused keeps its steps: called
 * again with the same base, it reuses every op before the first one that changed, and runs only the rest. `object`
 * names an earlier build to rebuild in place the same way, refused or not.
 */
async function build(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const recipe = this.pendingRecipe;
  this.pendingRecipe = null;
  const texts = this.pendingTexts;
  const baseText = this.pendingBaseText;
  const oneOff = this.pendingOneOff;
  this.pendingTexts = [];
  this.pendingBaseText = undefined;
  this.pendingOneOff = [];
  if (input.base === undefined) return refuse("missing-argument", "model_build needs a base, or an object whose recipe to rerun.");
  const base = (input.base ?? {}) as Record<string, unknown>;
  const ops = Array.isArray(input.ops) ? input.ops as Record<string, unknown>[] : [];
  const baseKey = stableKey(base);
  const keys = ops.map(stableKey);
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, NAME_LIMIT) : undefined;
  let obj: PlateObject | null | undefined;
  /** --- Gaps A4. The base as typed is the recipe's, but its numbers moved with a parameter: a new root step starts the run. */
  let newBase = false;
  if (input.object !== undefined) {
    obj = this.find(String(input.object));
    if (!obj) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
    if (!obj.buildLog) return refuse("rebuild-refused", "That object was not made by model_build. Rebuild only works on one that was.");
    if (obj.buildLog.base !== baseKey) {
      const typedSame = !!recipe && !!obj.recipe && stableKey(recipe.base) === stableKey(obj.recipe.base);
      if (!typedSame) return refuse("rebuild-refused", "The base differs from that object's build. Rebuild keeps the base; start a new model_build for another.");
      newBase = true;
    }
  } else if (input.resume !== false) {
    obj = [...this.objects].reverse().find((row) => row.buildLog?.refused && row.buildLog.base === baseKey && (!name || row.name === name));
  }
  let reused = 0;
  let from: number | null = null;
  if (obj?.buildLog && obj.tree) {
    const log = obj.buildLog;
    // resume: false on an object rebuilds every op; a new base rebuilds them on the new root.
    if (input.resume !== false && !newBase) {
      while (reused < keys.length && reused < log.steps.length && log.steps[reused]!.key === keys[reused] && log.steps[reused]!.node !== null && obj.tree.nodes.has(log.steps[reused]!.node!)) reused += 1;
    }
    from = reused > 0 ? log.steps[reused - 1]!.node : newBase ? (obj.tree.nodes.get(log.start)?.parent ?? log.start) : log.start;
    const moved = await this.gotoNode(obj, from);
    if (moved.ok !== true) {
      obj = undefined;
      reused = 0;
      newBase = false;
    } else if (newBase) {
      // The earlier root step, or the first op on the object's own root, and all under it go.
      const head = log.start !== from ? log.start : log.steps.find((step) => step.first !== null && obj!.tree!.nodes.has(step.first))?.first;
      if (head != null && obj.tree?.nodes.has(head)) this.drop(obj, head);
    } else {
      // The old run past the reused ops is replaced: drop it, so the history holds one path.
      const stale = log.steps.slice(reused).find((step) => step.first !== null && obj!.tree!.nodes.has(step.first));
      if (stale?.first != null) this.drop(obj, stale.first);
    }
  }
  if (obj && newBase) {
    const rooted = await this.applyMany(obj, [{ kind: "root", ...base }], { label: "Base", texts: [baseText] });
    if (rooted.ok !== true) {
      const failed = rooted.failed as { reason?: unknown } | undefined;
      return refuse("build-failed", String(failed?.reason ?? rooted.reason ?? "The new base did not build."), { object: obj.id });
    }
    obj.buildLog = { base: baseKey, start: obj.tree!.current, steps: [], refused: false };
  }
  const firstMade = !obj;
  if (!obj) {
    const made = await this.solidNew(base);
    if (made.ok !== true) return made;
    obj = this.find(String(made.object));
    if (!obj) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
    const tree = await this.opened(obj);
    if ("reason" in tree) return refuse("model-unavailable", tree.reason, { object: obj.id });
    obj.buildLog = { base: baseKey, start: tree.current, steps: [], refused: false };
    this.linkRoot(obj, base, baseText);
    from = null;
  }
  if (name) obj.name = name;
  if (recipe) obj.recipe = recipe;
  const log = obj.buildLog!;
  const firsts = log.steps.slice(0, reused);
  const rest = ops.slice(reused);
  const beforeRest = obj.tree?.current ?? log.start;
  const ran = rest.length
    ? await this.applyMany(obj, rest, { label: typeof input.label === "string" ? input.label : obj.name, onError: input.onError, keep: true, offset: reused, texts: texts.slice(reused), ...(reused > 0 || newBase ? { start: log.start } : {}) })
    : { ok: true, applied: 0, checkpoints: [] };
  // The log: each op's key, the node after it (null when left out), and its first node, for a later resume to drop.
  const points = (ran.checkpoints ?? []) as (number | null)[];
  let previous = beforeRest;
  const fresh = points.map((node, i) => {
    const first = node === null || !obj!.tree ? null : firstAfter(obj!.tree, previous, node);
    if (node !== null) previous = node;
    return { key: keys[reused + i]!, node, first };
  });
  log.steps = [...firsts, ...fresh];
  log.refused = ran.ok !== true;
  const { checkpoints: _checkpoints, ...body } = ran as Record<string, unknown>;
  const resumed = from !== null ? { resumed: { reusedOps: reused, ranOps: rest.length, ...(newBase ? { newBase: true } : {}), note: reused > 0 ? `Reused the first ${reused} ops from the earlier build; ran ${rest.length}.` : newBase ? "The base's numbers changed: a new root step, and every op built again on it." : "Rebuilt on the earlier build's object." } } : {};
  const once = oneOff.length > 0 ? { oneOff, oneOffNote: `${oneOff.join(", ")} ${oneOff.length === 1 ? "was" : "were"} set for this call only. The project's value stays, and a rerun uses it; model_params sets it for good.` } : {};
  if (ran.ok !== true) {
    const note = input.onError === "skip"
      ? "The solid has every op but the refused ones, uncommitted. Fix those ops and call model_build again with the same base: it reuses every op before the first one changed."
      : "The solid is on the plate without the batch. Fix the op and call model_build again with the same base and ops: it reuses every op before the refused one.";
    return { ...body, ...resumed, ...once, ...this.takeNotLinked(), applied: reused + Number(body.applied ?? 0), object: obj.id, note };
  }
  if (input.commit !== false) {
    const reason = await this.commitObject(obj);
    if (reason) return refuse("build-failed", reason, { object: obj.id });
  }
  // One line on how to change it next, for a caller that sent the ops (not for model_edit's own rebuild, nor a recipe).
  const viaPatch = this.patchedBuild;
  this.patchedBuild = false;
  const next = !viaPatch && this.recipeDepth === 0 && ops.length > 1 ? { edit: `To change steps, model_edit {object:"${obj.id}", patches:[{node: label or op number, patch:{field: value}}]} rebuilds from there without the ops sent again.` } : {};
  return { ...body, ...resumed, ...once, ...this.takeNotLinked(), applied: reused + Number(body.applied ?? 0), object: obj.id, committed: input.commit !== false, bounds: obj.solid?.bounds ?? null, ...next, ...(firstMade ? boughtReply(obj, body.note) : {}) };
}

/** --- Gaps A1. A new solid's root keeps the expressions its base was typed with, as the app's New solid does. */
function linkRoot(this: Session, obj: PlateObject, base: Record<string, unknown>, baseText: unknown): void {
  const tree = obj.tree;
  if (!tree || tree.root.kind !== "primitive" || baseText === undefined) return;
  const stored: ModelOp = { kind: "root", ...tree.root.solid };
  const exprs = this.linksOf(obj, base, baseText, (op) => {
    const local = primitiveFrom(op);
    return "reason" in local ? null : [{ kind: "root", ...rootSpec(local) }];
  }, [stored])[0];
  if (exprs) obj.tree = { ...tree, root: { ...tree.root, exprs } };
}

/** The op with every anchor replaced by the point it names on this object, as the solid stands now. */
function anchored(this: Session, obj: PlateObject, raw: Record<string, unknown>): { op: Record<string, unknown> } | { reason: string } {
  if (!hasAnchor(raw)) return { op: raw };
  try {
    return { op: resolveAnchors(raw, (label) => this.labelBox(obj, label)) as Record<string, unknown> };
  } catch (err) {
    if (err instanceof AnchorError) return { reason: err.message };
    throw err;
  }
}

/**
 * The box, in the frame ops are typed in, of the tools the steps a label names applied: a step's own label, every
 * step named under it ("label body" of a placed part, or an older file's "label k/n"), a group's own label, or a
 * batch's label, on the path to the current step. "part" is the solid.
 */
function labelBoxMethod(this: Session, obj: PlateObject, label: string, solidFrame = false): Box | null {
  const tree = obj.tree;
  if (!tree) return null;
  const toTyped = solidFrame ? (p: [number, number, number]) => p : (p: [number, number, number]) => this.typedPoint(obj, applyPose(typedPoseOf(obj), p));
  return labelBox(tree, (obj.solid?.bounds as Box | undefined) ?? null, label, this.stepGroups(obj), toTyped);
}

/**
 * --- D24. The workplane in model space, where ops are typed. It is stored in the part's own frame, as the app and
 * the file keep it, so it moves with the part when model_place moves the part.
 */
function typedPlane(this: Session, obj: PlateObject): Workplane {
  return typedPlaneOf(obj.workplane, typedPoseOf(obj));
}

/** A part-frame point in the object's workplane, the frame its ops are typed in. */
function typedPointMethod(this: Session, obj: PlateObject, p: [number, number, number]): [number, number, number] {
  return typedPointIn(this.typedPlane(obj), p);
}

/** The runs one undo takes back, by label: the session's groups, and each stamped recipe run as `recipe <name>`. */
function stepGroups(this: Session, obj: PlateObject): { start: number; end: number; label: string }[] {
  const runs = obj.tree ? [...obj.tree.nodes.values()].flatMap((node) => {
    const run = node.run && node.run.k === node.run.n ? runEndingAt(obj.tree!, node.id) : null;
    return run && run.before !== null ? [{ start: run.before, end: run.last, label: `recipe ${run.stamp?.plugin ?? "run"}` }] : [];
  }) : [];
  return [...(obj.groups ?? []), ...runs];
}

/** The methods this module adds to Session. */
export const applyMethods = {
  applyTool,
  keepExprs,
  linksOf,
  takeNotLinked,
  inDateExprs,
  plainLinks,
  apply,
  applyBaked,
  takeBack,
  expandContext,
  expandContextOf,
  withFaceIndex,
  profilePlane: profilePlaneMethod,
  pieceOf,
  applyMany,
  foldGroup,
  queueTool,
  applyQueued,
  bakeCells: bakeCellsMethod,
  applyBatch,
  build,
  linkRoot,
  anchored,
  labelBox: labelBoxMethod,
  typedPlane,
  typedPoint: typedPointMethod,
  stepGroups,
};
