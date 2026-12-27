/**
 * The Model history: history, goto, undo and redo, edit, drop, commit, STEP export, and measure.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { writeFileSync } from "node:fs";
import { stepNames } from "./step-name.ts";
import { meshKeyHex } from "../../src/slice-action.ts";
import { plainModelError } from "../../src/modeling/model-error.ts";
import { settleBy } from "../../src/mesh-place.ts";
import { orientAfterOrigin, originTurnBetween } from "../../src/model-set-origin.ts";
import { probeFromBody, probeKey, probeNote, type ProbedTool } from "../../src/model-feasibility.ts";
import { builtBranch, crossEdit, editRefusal, forked, replayChain, type ForkStep, type ToolLink } from "../../src/model-edit.ts";
import { exportedCommit, exportsPieces } from "../partition.ts";
import { partStem } from "../../src/modeling/partition-export.ts";
import { dropRefusal } from "../../src/model-history.ts";
import { crossEditRequest, exportRequest, gotoRequest, isBrep, keepSketch, probeRequest, wholeTreeRequest } from "../../src/model-request.ts";
import { SPRING_EXPORT_LINE, springExportForce, springExportLines, type SpringExportRow } from "../../src/pose-export.ts";
import { springExportRowsOf, SpringSolids } from "./model.ts";
import { bearingParamsOfTree, solveBearings } from "../../src/pose-bearings.ts";
import type { BearingParams } from "../../src/model-bearing.ts";
import type { FrameBearing } from "../../src/pose-anim.ts";
import type { PrimitiveSpec } from "../../src/model-primitive.ts";
import { readBroken, readBuilt, nodeHandle, parseNode } from "../../src/modeling/model-calls.ts";
import { markSheet, showsSheet, solidView } from "./sheet.ts";
import { historyReply, measureReply } from "../../src/modeling/part-reads.ts";
import { IDENTITY_POSE, typedPoseOf } from "../../src/model-space.ts";
import { dropped, jumped, pathTo, redoTarget, reserveId, ROOT, rootLabel, undoTarget, type PartitionModelOp, type Fingerprint, type ModelOp, type ModelTree, type NodeId } from "../../src/model-tree.ts";
import { runEndingAt, runRedoFrom } from "../../src/plugin-step.ts";
import { meshRecord, type LimeProject } from "../../src/project.ts";
import { ProtocolError } from "../engine.ts";
import { stlBytes } from "../request.ts";
import { closeCracks, edgeReport } from "../../src/mesh-check.ts";
import { notClosedReason } from "../step-guard.ts";
import { withExprs } from "../../src/modeling/params.ts";
import { assemblyOf, exportParts } from "../../src/assembly.ts";
import { resolveWrite } from "../workspace.ts";
import { CHORD, ModelRunaway, type PlateObject, joined, modelSteps, numberNotes, numbered, shownName, stlFileName } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse, refusePartReason } from "../refusals.ts";
import { partColourOf, type ColourFrom } from "../../src/part-colour.ts";
import { exportFacts, flatTreeOf, stepTreeOf } from "../../src/export-facts.ts";
import { stepColourVerdict, stepLengthUnit, stepSolidStyles } from "../../src/step-text.ts";

/** The whole table, in order. The first bad row refuses the set and changes nothing. */
/** A history step from a handle (node_3), its label, or a composite edit's label (its last step). */
function nodeOf(this: Session, obj: PlateObject, value: unknown): number | null {
  const parsed = parseNode(value);
  if (parsed !== null || typeof value !== "string" || !obj.tree) return parsed;
  const wanted = value.trim().toLowerCase();
  const rows = [...obj.tree.nodes.values()].filter((node) => node.label.toLowerCase() === wanted);
  if (rows.length > 0) return rows[rows.length - 1]!.id;
  const group = [...this.stepGroups(obj)].reverse().find((row) => row.label.toLowerCase() === wanted && obj.tree!.nodes.has(row.end));
  return group ? group.end : null;
}

// --- end Split to print ---

async function history(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const opened = obj.tree ?? await this.opened(obj);
  if ("reason" in opened) return refuse("model-unavailable", opened.reason);
  return historyReply(opened, input);
}

async function gotoNode(this: Session, obj: PlateObject, node: number | null): Promise<Record<string, unknown>> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (node === null || !tree.nodes.has(node)) return refuse("step-not-found", "That step is not in the history.", undefined, NEXT.hist);
  // --- 3.1 F9. A goto replays from the nearest solid the engine still holds, which can be a whole group of hundreds
  // of booleans: it gets two seconds a step on the way, not one call's limit, and a modeler past even that is a reply.
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(gotoRequest(tree.key, node, CHORD), "edit", this.replayBudgetMs(this.stepsTo(tree, node)));
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) return refuse("kernel-refused", plainModelError(reply.error));
  obj.tree = jumped(tree, node);
  const solid = solidView(reply);
  if (solid) obj.solid = solid;
  const tools = await this.followJoins(obj);
  const pieces = this.followPieces(obj);
  return {
    ok: true,
    node: nodeHandle(node),
    ...(tools.back.length ? { toolsBack: tools.back } : {}),
    ...(tools.left.length ? { toolsLeftPlate: tools.left } : {}),
    ...(pieces.back.length ? { piecesBack: pieces.back } : {}),
    ...(pieces.left.length ? { piecesLeftPlate: pieces.left } : {}),
  };
}

async function step(this: Session, obj: PlateObject, direction: "undo" | "redo"): Promise<Record<string, unknown>> {
  // --- Plugin steps (D8). A part a plugin made, rebuilt as a new tree: one undo puts the old object back, one redo the new.
  const swap = direction === "undo" ? obj.rebuiltFrom : undefined;
  if (swap && obj.tree?.current === swap.tip) {
    this.objects.splice(this.objects.indexOf(obj), 1, swap.prior);
    swap.prior.rebuiltTo = obj;
    return { ok: true, object: obj.id, node: nodeHandle(swap.prior.tree?.current ?? 0), group: `rebuild ${swap.prior.rustRecipe?.split("@")[0] ?? "plugin"}` };
  }
  if (direction === "redo" && obj.rebuiltTo) {
    const next = obj.rebuiltTo;
    obj.rebuiltTo = undefined;
    this.objects.splice(this.objects.indexOf(obj), 1, next);
    return { ok: true, object: obj.id, node: nodeHandle(next.tree?.current ?? 0), group: `rebuild ${next.rustRecipe?.split("@")[0] ?? "plugin"}` };
  }
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  const group = direction === "undo"
    ? obj.groups?.find((row) => row.end === tree.current && tree.nodes.has(row.start))
    : obj.undoneGroup && obj.undoneGroup.start === tree.current && tree.nodes.has(obj.undoneGroup.end) ? obj.undoneGroup : undefined;
  if (group) {
    const moved = await this.gotoNode(obj, direction === "undo" ? group.start : group.end);
    obj.undoneGroup = direction === "undo" && moved.ok === true ? group : undefined;
    return moved.ok === true ? { ...moved, group: group.label } : moved;
  }
  // A stamped run is one undo step by its run id, so it stays one after the project is saved and opened again.
  const run = direction === "undo" ? runEndingAt(tree, tree.current) : runRedoFrom(tree);
  if (run && run.before !== null) {
    const moved = await this.gotoNode(obj, direction === "undo" ? run.before : run.last);
    obj.undoneGroup = undefined;
    return moved.ok === true ? { ...moved, group: `recipe ${run.stamp?.plugin ?? "run"}` } : moved;
  }
  const target = direction === "undo" ? undoTarget(tree) : redoTarget(tree);
  if (target === null) return refuse("history-start", direction === "undo" ? "This is the start of the history." : "There is nothing to redo.");
  obj.undoneGroup = undefined;
  return this.gotoNode(obj, target);
}

function givenLabel(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "";
  const label = (raw as { label?: unknown }).label;
  return typeof label === "string" ? label.trim() : "";
}

async function editRoot(this: Session, obj: PlateObject, tree: ModelTree, node: number, raw: unknown, exprs?: Record<string, string>, probe = false): Promise<Record<string, unknown>> {
  const refusal = editRefusal(tree, node);
  if (refusal) return refuse("step-kept", refusal);
  const baked = this.bake(obj, raw);
  if ("reason" in baked) return refusePartReason(baked.reason, "bad-op");
  // --- K2 feature root. Reopen from the baked extrude, revolve, or loft, or (S6) a NURBS surface or a sheet, with the
  // later steps replayed on it. A probe on the solid is not a preview of replacing it, so the engine's open is the check. ---
  if (tree.root.kind === "feature") {
    const op = baked.op;
    if (op.kind === "nurbsSurface" || op.kind === "sheet") {
      const root = { kind: "feature" as const, op };
      const reopened = await this.reopenRoot(obj, tree, node, root);
      if ("refusal" in reopened) return reopened.refusal;
      if (givenLabel(raw)) this.rename(obj, node, givenLabel(raw));
      return { ok: true, node: nodeHandle(node), ...this.rootShown(obj, reopened), stored: op, typed: baked.typed };
    }
    if (op.kind !== "extrude" && op.kind !== "revolve" && op.kind !== "loft" && op.kind !== "sweep") {
      return refuse("bad-op", "This part started from a sketch or a surface. Replace its first step with an extrude, a revolve, a loft, a sweep, a nurbsSurface or a sheet.");
    }
    if (op.op !== "fuse") {
      const noun = op.kind === "extrude" ? "extrude" : op.kind === "revolve" ? "revolve" : op.kind === "sweep" ? "sweep" : "loft";
      return refuse("bad-op", `A new solid is the ${noun} itself. Cut and intersect need a part that is already there.`);
    }
    const root = { kind: "feature" as const, op };
    const reopened = await this.reopenRoot(obj, tree, node, root);
    if ("refusal" in reopened) return reopened.refusal;
    if (givenLabel(raw)) this.rename(obj, node, givenLabel(raw));
    return { ok: true, node: nodeHandle(node), ...this.rootShown(obj, reopened), stored: op, typed: baked.typed };
  }
  if (baked.op.kind !== "root" || tree.root.kind !== "primitive") return refuse("bad-op", "The new solid's first step takes a root edit.");
  // A root's probe only says its sizes can be rebuilt from; the reopen below is the check, so probe: true stands for it.
  if (!probe && !obj.probes.has(probeKey(String(node), baked.op))) return refuse("not-probed", "Probe this edit first, or pass probe: true. It was not applied.", undefined, NEXT.probe);
  const { kind: _kind, exprs: _exprs, ...solid } = baked.op;
  // --- D25. The new sizes keep the expressions this call typed; typed numbers drop the old ones.
  const root = { kind: "primitive" as const, solid, ...(exprs ? { exprs } : {}) };
  const reopened = await this.reopenRoot(obj, tree, node, root);
  if ("refusal" in reopened) return reopened.refusal;
  if (givenLabel(raw)) this.rename(obj, node, givenLabel(raw));
  return { ok: true, node: nodeHandle(node), ...this.rootShown(obj, reopened), stored: baked.op, typed: baked.typed };
}

/**
 * What a root edit's reply says about the part after it: the step on screen (the one the history was on, rebuilt on
 * the new root), its volume, and, when a later step would not build on the new root, which one and why.
 */
function rootShown(this: Session, obj: PlateObject, shown: { shown: NodeId; replayRefused?: string }): Record<string, unknown> {
  return {
    current: nodeHandle(shown.shown),
    ...(obj.solid ? { volumeMm3: obj.solid.volumeMm3 } : {}),
    ...(shown.replayRefused ? { replayRefused: shown.replayRefused, note: `The new first step is shown: the steps after it did not build on it (${shown.replayRefused}).` } : {}),
  };
}

/**
 * A new root under the steps already there: the engine opens the whole tree again on it, on the step the history was on,
 * so the steps after the root are built again on the new one and the part on screen is that step's (a thicken over a
 * NURBS surface root shows the thickened wall, not the bare sheet). When a later step does not build on the new root,
 * the root itself is opened and shown, with the reason, so the edit is kept and the step can be fixed. Opening the
 * root alone left the engine without those steps, and a goto to one answered "unknown". Each step's solid changes with
 * the root, so no old fingerprint or plated solid is kept.
 */
async function reopenRoot(this: Session, obj: PlateObject, tree: ModelTree, node: number, root: Exclude<ModelTree["root"], { kind: "piece" | "step" }>): Promise<{ refusal: Record<string, unknown> } | { shown: NodeId; replayRefused?: string }> {
  const nodes = new Map([...tree.nodes].map(([id, row]) => [id, { ...row, fingerprint: null as Fingerprint | null }]));
  const row = nodes.get(node);
  if (row && root.kind === "feature") nodes.set(node, { ...row, label: rootLabel(root, row.label) });
  // The step the user was on, when it is below the edited one (always, for the root); else the edited step.
  const was = tree.nodes.has(tree.current) && pathTo(tree, tree.current).includes(node) ? tree.current : node;
  const open = async (at: NodeId) => {
    const next = jumped({ ...tree, root, nodes }, at);
    const budget = Math.max(this.modelTimeoutMs(), modelSteps(next) * 2000);
    return { next, reply: await this.treeCall(wholeTreeRequest(next, root, at, obj.stepTolerance || CHORD), "root", budget) };
  };
  let shown: NodeId = was;
  let replayRefused: string | undefined;
  let { next, reply } = await open(was);
  if (typeof reply.error === "string" && reply.error && was !== node) {
    replayRefused = plainModelError(reply.error, "edit");
    shown = node;
    ({ next, reply } = await open(node));
  }
  if (typeof reply.error === "string" && reply.error) return { refusal: refuse("kernel-refused", plainModelError(reply.error, "create")) };
  const solid = solidView(reply);
  const rooted = nodes.get(shown);
  if (rooted && solid) nodes.set(shown, { ...rooted, fingerprint: solid.fingerprint });
  obj.tree = next;
  if (solid) obj.solid = solid;
  obj.platedNode = null;
  obj.probes.clear();
  return { shown, ...(replayRefused ? { replayRefused } : {}) };
}

function rename(this: Session, obj: PlateObject, node: number | null, label: string): Record<string, unknown> {
  const tree = obj.tree;
  if (!tree || node === null || !tree.nodes.has(node)) return refuse("step-not-found", "That step is not in the history.", undefined, NEXT.hist);
  const trimmed = label.trim();
  if (!trimmed) return refuse("bad-name", "The step needs a name.");
  const row = tree.nodes.get(node);
  if (!row) return refuse("step-not-found", "That step is not in the history.", undefined, NEXT.hist);
  row.label = trimmed.slice(0, 80);
  return { ok: true, node: nodeHandle(node), label: row.label };
}

/**
 * model_edit {op}: replace a step and replay the steps under it. The op needs a passed probe, or `probe: true` to
 * check it here first, on the solid the step is applied to (in the audited sessions six of nineteen edits were refused
 * with "Probe this edit first", which had no probe: true to offer, as model_apply has).
 */
async function edit(this: Session, obj: PlateObject, node: number | null, raw: unknown, probe = false): Promise<Record<string, unknown>> {
  const typedText = this.pendingTexts[0];
  this.pendingTexts = [];
  const toolReason = await this.openJoinTool(raw);
  if (toolReason) return refuse("needs-solid-tool", toolReason);
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  if (node === null || !tree.nodes.has(node)) return refuse("step-not-found", "That step is not in the history.", undefined, NEXT.hist);
  const parent = tree.nodes.get(node)?.parent;
  const typed = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  const first = typed ? this.bake(obj, structuredClone(typed)) : null;
  const exprs = typed && first && !("reason" in first) ? this.plainLinks(obj, typed, typedText, first.op) : undefined;
  if (parent === null || parent === undefined) return this.editRoot(obj, tree, node, raw, exprs, probe);
  // A split to print is planned on the solid it cuts, the parent's: a profile and connectors read its section there.
  let planned: ReturnType<Session["bake"]> = { reason: "The edit needs an op." };
  if ((raw as { kind?: unknown } | null)?.kind === "partition" && parent !== tree.current) {
    const read = await this.atStep(obj, tree, parent, async () => {
      planned = this.bake(obj, raw);
      return { ok: true };
    });
    if (read.ok !== true) return read;
  } else planned = this.bake(obj, raw);
  const baked = planned;
  if ("reason" in baked) return refusePartReason(baked.reason, "bad-op");
  let probed = [parent, node, tree.current].some((id) => obj.probes.has(probeKey(String(id), baked.op)));
  if (!probed && probe) {
    // The same check model_probe {node} makes, on the parent's solid; a refusal is the probe's own, and nothing changes.
    const checked = await this.probe(obj, structuredClone(raw), nodeHandle(parent));
    if (checked.ok !== true) return { ...checked, applied: false };
    probed = true;
  }
  if (!probed) return refuse("not-probed", "Probe this edit first, or pass probe: true. It was not applied.", undefined, NEXT.probe);
  if (baked.op.kind === "split") {
    const note = this.splitCheck(obj, baked.op);
    if (note.bad) return refuse("does-not-fit", note.text);
  } else if (baked.op.kind === "partition") {
    const checked = await this.treeCall(probeRequest(tree.key, parent, baked.op));
    if (checked.ok !== true) return refuse("kernel-refused", plainModelError(typeof checked.error === "string" ? checked.error : "This does not fit."));
  } else if (baked.op.kind !== "scale" && baked.op.kind !== "setOrigin") {
    const tool = (baked.op.kind === "join" ? "boolean" : baked.op.kind) as ProbedTool;
    const checked = await this.treeCall(probeRequest(tree.key, parent, baked.op));
    const view = probeFromBody(checked);
    const fit = probeNote(tool, view);
    if (!fit || fit.bad) return refuse("does-not-fit", fit?.text ?? "This does not fit.");
  }
  const replayIds = replayChain(tree, node, tree.current);
  const replayOps = replayIds.map((id) => tree.nodes.get(id)?.op).filter((op): op is ModelOp => op != null);
  // A split to print is always cut again: an earlier branch's pieces went to the edit that replaced it (D9).
  const twin = baked.op.kind === "partition" ? null : builtBranch(tree, parent, baked.op, replayOps);
  if (twin != null) return this.gotoNode(obj, twin);
  const joins = this.toolLinks(tree, [node, ...replayIds]);
  const levels = crossEdit(tree, joins, node, baked.op, replayIds, (key, need) => this.reserveOn(key, need));
  const own = levels[levels.length - 1];
  if (!own) return refuse("rebuild-refused", "That step could not be rebuilt.");
  // --- 3.1 F9. An edit replays every step after the one edited, and the tools its joins take: a budget for all of them.
  const replayed = levels.reduce((sum, level) => sum + 1 + level.replay.reduce((inner, step) => inner + 1 + (step.op.kind === "group" ? step.op.steps.length : 0), 0), 0);
  // --- Split to print (D9): the edited cut makes its pieces again in the same call.
  const pieceKeys = baked.op.kind === "partition" ? this.pieceKeys(obj, own.node, baked.op) : undefined;
  const pinsKey = baked.op.kind === "partition" ? this.pinsKey(obj, own.node, baked.op) : null;
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(crossEditRequest(levels, obj.stepTolerance || CHORD, pieceKeys, pinsKey), "edit", this.replayBudgetMs(replayed));
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) return refuse("kernel-refused", plainModelError(reply.error));
  const built = readBuilt(reply.built);
  const broken = readBroken(reply.broken);
  const ids = [own.node, ...own.replay.map((step) => step.id)];
  const steps: ForkStep[] = ids.map((id, index) => {
    const made = built?.get(id);
    // --- D25. The engine's echo has no sketch and no expressions: each step keeps its own, and the edited step the
    // expressions this call typed.
    const source = index === 0 ? withExprs(own.op, exprs) : own.replay[index - 1]!.op;
    // A split to print replayed under this edit keeps the parts its older cut made, as a split's piece stays.
    const older = index === 0 ? undefined : tree.nodes.get(replayIds[index - 1]!)?.pieces;
    return {
      id,
      op: made ? keepSketch(made.op, source) : source,
      fingerprint: made?.fingerprint ?? null,
      ...(broken?.id === id ? { broken: broken.error } : {}),
      ...(older ? { pieces: older } : {}),
    };
  });
  const rebuilt = pieceKeys ? await this.rebuildPieces(obj, tree.nodes.get(node)?.pieces ?? [], reply, own.node, exportsPieces(baked.op)) : null;
  // --- Milestone 5. The pins are made again with the pieces: the old object goes, the new one joins (D9).
  const pins = pieceKeys ? await this.rebuildPins(obj, tree.nodes.get(node)?.pins ?? null, reply, own.node, exportsPieces(baked.op)) : null;
  if (rebuilt) steps[0] = { ...steps[0]!, pieces: rebuilt.keys, ...(pins ? { pins: pins.key } : {}) };
  const tip = [...steps].reverse().find((step) => !step.broken)?.id ?? ids[0]!;
  const host = obj.tree ?? tree;
  obj.tree = forked(host, own.parent, steps, tip);
  if (givenLabel(raw)) this.rename(obj, steps[0]!.id, givenLabel(raw));
  this.forkTools(levels.slice(0, -1), reply.tools);
  const solid = solidView(reply);
  if (solid) obj.solid = solid;
  obj.probes.clear();
  const followed = this.followPieces(obj);
  if (followed.orient.turned.length > 0 && (baked.op as PartitionModelOp).arrange !== false) this.layOutPieces(followed.orient.turned.filter((id) => this.objects.some((row) => row.id === id && row.platedNode !== null)));
  const notes = rebuilt ? [...(baked.notes ?? []), ...numberNotes(reply), ...rebuilt.notes, ...followed.orient.notes] : [];
  const regrouped = rebuilt && !exportsPieces(baked.op) ? this.groupPieces(obj, [...rebuilt.objects, ...(pins ? [pins.id] : [])]) : null;
  const parts = rebuilt ? { parts: rebuilt.keys.length + 1, pieces: rebuilt.objects, ...(pins ? { pins: pins.id } : {}), ...(regrouped ? { assembly: regrouped } : {}), ...joined(reply, typedPoseOf(obj)), ...numbered(reply, typedPoseOf(obj)), ...(notes.length ? { notes } : {}) } : {};
  return { ok: true, node: nodeHandle(tip), built: broken == null, broken: broken != null, ...parts, ...this.takeNotLinked() };
}

/** Fresh ids on the tree `key` names. An edit spends them even when the engine keeps only some. */
function reserveOn(this: Session, key: string, need: number): NodeId[] {
  const host = this.byTreeKey(key);
  if (!host?.tree) return [];
  let reserved = host.tree;
  const ids: NodeId[] = [];
  while (ids.length < need) {
    const [next, id] = reserveId(reserved);
    reserved = next;
    ids.push(id);
  }
  host.tree = reserved;
  return ids;
}

function toolLinks(this: Session, tree: ModelTree, ids: readonly NodeId[]): ToolLink[] {
  const links: ToolLink[] = [];
  for (const id of ids) {
    const op = tree.nodes.get(id)?.op;
    if (op?.kind !== "join") continue;
    const tool = this.byTreeKey(op.tool.key);
    if (!tool?.tree) continue;
    links.push({ tree: tool.tree, id: op.tool.node, op });
  }
  return links;
}

/** A join's tool trees take the branches the edit reply kept. */
function forkTools(this: Session, levels: { key: string; parent: NodeId; node: NodeId; op: ModelOp; replay: { id: NodeId; op: ModelOp }[] }[], tools: unknown): void {
  const parts = Array.isArray(tools) ? tools as { built?: unknown; broken?: unknown }[] : [];
  levels.forEach((level, index) => {
    const host = this.byTreeKey(level.key);
    if (!host?.tree) return;
    const made = readBuilt(parts[index]?.built);
    const broken = readBroken(parts[index]?.broken);
    const ids = [level.node, ...level.replay.map((step) => step.id)];
    const steps = ids.map((id, step) => {
      const source = step === 0 ? level.op : level.replay[step - 1]!.op;
      const echo = made?.get(id)?.op;
      return {
      id,
      op: echo ? keepSketch(echo, source) : source,
      fingerprint: made?.get(id)?.fingerprint ?? null,
      ...(broken?.id === id ? { broken: broken.error } : {}),
      };
    });
    const tip = [...steps].reverse().find((step) => !step.broken)?.id ?? ids[0]!;
    host.tree = forked(host.tree, level.parent, steps, tip, false);
  });
}

function drop(this: Session, obj: PlateObject, node: number | null): Record<string, unknown> {
  const tree = obj.tree;
  if (!tree || node === null) return refuse("step-not-found", "That step is not in the history.", undefined, NEXT.hist);
  const reason = dropRefusal(tree, node);
  if (reason) return refuse("step-kept", reason);
  const next = dropped(tree, node);
  if (!next) return refuse("step-kept", "That step stays.");
  obj.tree = next;
  return { ok: true };
}

async function commit(this: Session, obj: PlateObject): Promise<Record<string, unknown>> {
  const blocked = this.meshBlock(obj);
  if (blocked) return refuse("step-kept", blocked);
  const from = obj.platedNode;
  const reason = await this.commitObject(obj);
  if (reason) return refuse("step-kept", reason);
  // What this commit put on the plate, in a few words, for the desktop's undo step ("Fuse Ornament gear").
  this.commitChange = { object: obj.id, change: commitChange(obj.tree, from, obj.platedNode) };
  const pieces = await this.commitPieces(obj);
  return {
    ok: true,
    scalePercent: obj.scale * 100,
    triangles: obj.triangles,
    ...(obj.commitWarning ? { warning: obj.commitWarning } : {}),
    ...(pieces.committed.length ? { pieces: pieces.committed } : {}),
    ...(pieces.refused.length ? { piecesRefused: pieces.refused } : {}),
    ...(pieces.arranged ? { arranged: true } : {}),
  };
}

/**
 * The steps a commit put on the plate, named as the history names them: the steps from the plate's step before the
 * commit (`from`) to the one now (`to`), "Fuse Ornament gear" or "Fuse Ornament gear and 2 more steps". Undefined when
 * the plate's step did not move (or moved back up the history: an undo, which the tool name says better).
 */
export function commitChange(tree: ModelTree | null | undefined, from: NodeId | null, to: NodeId | null): string | undefined {
  if (!tree || to === null || to === from) return undefined;
  const labels: string[] = [];
  let at: NodeId | null = to;
  for (let guard = 0; at !== null && at !== from && guard <= tree.nodes.size; guard += 1) {
    const node = tree.nodes.get(at);
    if (!node) return undefined;
    if (node.parent !== null || from === null) labels.push(node.name?.trim() || node.label);
    at = node.parent;
  }
  if (from !== null && at !== from) return undefined;
  const first = labels.at(-1);
  if (!first) return undefined;
  return labels.length === 1 ? first : `${first} and ${labels.length - 1} more step${labels.length === 2 ? "" : "s"}`;
}

/** The plate mesh becomes the solid on screen. A second commit of the same node does not export again. */
async function commitObject(this: Session, obj: PlateObject): Promise<string | null> {
  if (!obj.tree) return null;
  // --- Split to print (D12). A part cut for an export target is exported, and the plate keeps what it had.
  const exported = this.exportCut(obj);
  if (exported) return exportedCommit(shownName(obj.name), this.targetName(exported));
  // A history the modeler lost in a restart is built again before its export.
  let tree: ModelTree;
  try {
    const opened = await this.opened(obj);
    if ("reason" in opened) return opened.reason;
    tree = opened;
  } catch (err) {
    if (err instanceof ProtocolError || err instanceof ModelRunaway) return err.message;
    throw err;
  }
  if (!obj.solid || obj.solid.positions.length < 9) return null;
  await this.brepRoot(obj, tree);
  // --- Organic surfaces S4. An open sheet goes on the plate as a sheet, marked, as the app keeps one (mcp/session/sheet.ts):
  // its open borders are what it is, not a mesh to mend, and Slice and the exports stop on the mark.
  const sheet = showsSheet(obj);
  if (obj.platedNode === tree.current && obj.bytes.byteLength > 0) {
    markSheet(obj, sheet);
    // A project saved before version 3 keeps the plate's step as STEP: the step is written again as the engine's own
    // solid, which the next open builds from at once. A step that will not write keeps its STEP.
    // Once per solid: an engine that cannot write the binary format keeps the STEP, and is not asked again.
    if (obj.brep && !isBrep(obj.brep) && !this.legacySolids.has(obj.brep)) {
      this.legacySolids.add(obj.brep);
      const reply = await this.treeCall(exportRequest(tree.key, tree.current, "brep"), "export").catch(() => ({}));
      const solid = this.stepBytes(reply);
      if (solid && isBrep(solid)) obj.brep = solid;
    }
    return null;
  }
  // The plate mesh should close: cracks where two faces sample a shared edge apart are mended. What stays open is
  // refused when the edits opened it (the plate's mesh before them closed); a part that came in open, such as a STEP
  // whose kernel mesh never closed but sliced, still commits, with a warning.
  const mended = closeCracks(obj.solid.positions);
  const closed = edgeReport(mended, 1);
  obj.commitWarning = undefined;
  if (!sheet && (closed.open > 0 || closed.nonManifold > 0)) {
    const why = notClosedReason(closed);
    const before = obj.bytes.byteLength > 0 && obj.source.length >= 9 ? edgeReport(closeCracks(obj.source), 0) : null;
    const cameOpen = before !== null && (before.open > 0 || before.nonManifold > 0);
    if (!cameOpen) return why;
    obj.commitWarning = `${why.replace(" It was not put on the plate, because the slicer would have to guess at the gaps.", "")} The part's mesh was open before these edits too, so it was committed as it is.`;
  }
  const from = obj.platedNode;
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(exportRequest(tree.key, tree.current, "brep"), "export");
  } catch (err) {
    if (err instanceof ModelRunaway) return err.message;
    throw err;
  }
  const step = this.stepBytes(reply);
  if (!step) return typeof reply.error === "string" ? plainModelError(reply.error) : "The solid was not exported.";
  const copy = mended;
  obj.seatMm = settleBy(copy);
  obj.source = copy;
  obj.triangles = copy.length / 9;
  obj.fileName = stlFileName(obj.fileName);
  obj.bytes = stlBytes(copy, obj.fileName);
  obj.brep = step;
  if (this.scaleSince(tree, from, tree.current)) obj.scale = 1;
  // --- docs/plan-kicad-parts.md D7. A Set origin turns the part's own frame, not the print: the orient takes the turn back.
  obj.orient = orientAfterOrigin(obj.orient, originTurnBetween(tree, from ?? ROOT, tree.current));
  obj.platedNode = tree.current;
  obj.tree = { ...obj.tree!, committed: tree.current };
  markSheet(obj, sheet);
  // A copy edited by hand is its own part from now on; copies linked to this one follow it.
  delete obj.linkedTo;
  await this.syncLinked(obj);
  return null;
}

/**
 * Each copy linked to `obj` (`object_duplicate {linked:true}`) takes its committed shape, history, recipe and build log.
 * Its pose, name, assembly seat and joint stay. Its own history is closed: the modeler builds the new one on first use.
 */
async function syncLinked(this: Session, obj: PlateObject): Promise<void> {
  for (const copy of this.objects) {
    if (copy.linkedTo !== obj.id || copy === obj) continue;
    await this.closeTree(copy);
    copy.tree = obj.tree ? { ...obj.tree, key: `mcp-${copy.id}` } : null;
    copy.treeStale = obj.tree ? true : undefined;
    copy.solid = obj.solid;
    copy.platedNode = obj.platedNode;
    copy.bytes = obj.bytes;
    copy.source = obj.source;
    copy.triangles = obj.triangles;
    copy.fileName = obj.fileName;
    copy.seatMm = obj.seatMm;
    copy.scale = obj.scale;
    copy.stepTolerance = obj.stepTolerance;
    copy.commitWarning = obj.commitWarning;
    if (obj.sheet) copy.sheet = true;
    else delete copy.sheet;
    if (obj.glass) copy.glass = true;
    else delete copy.glass;
    if (obj.glow) copy.glow = obj.glow;
    else delete copy.glow;
    if (obj.color) copy.color = obj.color;
    else delete copy.color;
    if (obj.dontPrint) copy.dontPrint = true;
    else delete copy.dontPrint;
    if (obj.material !== undefined) copy.material = obj.material;
    else delete copy.material;
    if (obj.brep) copy.brep = obj.brep;
    else delete copy.brep;
    if (obj.buildLog) copy.buildLog = structuredClone(obj.buildLog);
    else delete copy.buildLog;
    if (obj.recipe) copy.recipe = structuredClone(obj.recipe);
    else delete copy.recipe;
  }
}

/**
 * An imported STEP root, written once as the engine's own solid of it, as the app saves it: a reopen that needs the root
 * reads that in a fraction of the STEP's time. A root that is still the plate's file stays STEP, kept once for both.
 */
async function brepRoot(this: Session, obj: PlateObject, tree: ModelTree): Promise<void> {
  const root = tree.root;
  if (root.kind !== "step" || isBrep(root.bytes) || this.triedRoots.has(root.bytes)) return;
  const bytes = new Uint8Array(root.bytes);
  if (this.objects.some((other) => other.bytes.byteLength === bytes.byteLength && meshKeyHex(other.bytes) === meshKeyHex(bytes))) return;
  this.triedRoots.add(root.bytes);
  const reply = await this.treeCall(exportRequest(tree.key, 0, "brep"), "export").catch(() => ({}));
  const solid = this.stepBytes(reply);
  if (!solid || !isBrep(solid) || obj.tree !== tree) return;
  obj.tree = { ...tree, root: { ...root, bytes: solid.buffer.slice(solid.byteOffset, solid.byteOffset + solid.byteLength) as ArrayBuffer } };
}

/** True when a scale step sits strictly after `from` on the way to `to`. */
function scaleSince(this: Session, tree: ModelTree, from: number | null, to: number): boolean {
  for (let at: number | null = to; at !== null && at !== from; at = tree.nodes.get(at)?.parent ?? null) {
    if (tree.nodes.get(at)?.op?.kind === "scale") return true;
  }
  return false;
}

/** Every object's current step onto the plate. One that will not commit is named with its reason; the rest still commit. */
async function commitAll(this: Session): Promise<{ object: string; name: string; reason: string }[]> {
  const refused: { object: string; name: string; reason: string }[] = [];
  for (const obj of this.objects) {
    const reason = await this.commitObject(obj);
    if (reason) refused.push({ object: obj.id, name: shownName(obj.name), reason });
  }
  return refused;
}

/**
 * A plate object with no plate mesh yet, a solid never committed, carries its kernel mesh in a saved file, so the file
 * opens: an autosave commits nothing, and a save keeps an object whose mesh would not close as it stands.
 */
function withKernelMeshes(this: Session, doc: LimeProject): LimeProject {
  const unplated = new Map(this.objects.filter((obj) => obj.bytes.byteLength === 0 && obj.solid && obj.solid.positions.length >= 9).map((obj) => [obj.id, obj]));
  if (unplated.size > 0 && doc.objects) {
    doc.objects = doc.objects.map((row) => {
      const obj = row.id ? unplated.get(row.id) : undefined;
      if (!obj?.solid) return row;
      const name = stlFileName(obj.fileName);
      return { ...row, mesh: meshRecord(name, stlBytes(Float32Array.from(obj.solid.positions), name)) };
    });
  }
  return doc;
}

/**
 * --- Assemblies M9 / Pose export E1. model_export_step with assembly: true. One STEP file of the part's assembly:
 * by default an AP242 assembly tree (one product per distinct part, nested sub-assemblies following the joint tree,
 * placements, names and colours); with `flat: true`, the 7.0 flat file of named solids. The print layout is not read.
 */
async function exportAssemblyStep(
  this: Session,
  obj: PlateObject,
  name: string,
  flat = false,
  overrides?: {
    assembly?: import("../../src/assembly.ts").Assembly;
    poses?: ReadonlyMap<string, import("../../src/model-space.ts").Affine>;
    colors?: ReadonlyMap<string, string>;
    colourFrom?: ReadonlyMap<string, ColourFrom>;
    bearings?: ReadonlyMap<string, FrameBearing>;
    sampled?: boolean;
  },
): Promise<Record<string, unknown>> {
  const assembly = overrides?.assembly ?? assemblyOf(this.liveAssemblies(), obj.id);
  if (!assembly) return refuse("no-assembly", "This part is in no assembly. model_place {to} puts it in one.", undefined, NEXT.assembly);
  // A seated spring is the solid at its length where the parts stand (docs/plan-spring.md S5): built from its numbers in
  // a history of its own for this call, the same way at every length, and closed after.
  const springRows = springExportRowsOf(this, assembly, (id) => overrides?.poses?.get(id) ?? this.find(id)?.modelPose ?? IDENTITY_POSE);
  const springs = new SpringSolids(this, new Map());
  const bearingTempKeys: string[] = [];
  const bearingOf = (id: string) => bearingParamsOfTree(this.find(id)?.tree);
  const names = (id: string) => shownName(this.find(id)?.name ?? id);
  const bearingMap = new Map<string, { params: BearingParams; phase: number; cageAngleDeg: number }>();
  if (assembly.bearings?.length) {
    if (overrides?.bearings?.size) {
      for (const seat of assembly.bearings) {
        const fb = overrides.bearings.get(seat.bearing);
        const params = bearingOf(seat.bearing);
        if (fb && params) bearingMap.set(seat.bearing, { params, phase: params.phase + fb.cageAngleDeg, cageAngleDeg: fb.cageAngleDeg });
      }
    } else {
      const solvedB = solveBearings(
        assembly,
        (id) => (overrides?.poses ? overrides.poses.get(id) : this.find(id)?.modelPose ?? IDENTITY_POSE),
        bearingOf,
        names,
        new Map(this.bearingUnwrap),
      );
      for (const sb of solvedB) {
        bearingMap.set(sb.bearing, { params: sb.params, phase: sb.params.phase + sb.cageAngleDeg, cageAngleDeg: sb.cageAngleDeg });
      }
    }
  }
  try {
    return await writeAssemblyStep.call(this, assembly, name, flat, overrides, springRows, springs, bearingMap, bearingTempKeys);
  } finally {
    await springs.close();
    for (const key of bearingTempKeys) {
      try { await this.treeCall({ call: "close", key }, "close"); } catch { /* ignore */ }
    }
  }
}

async function writeAssemblyStep(
  this: Session,
  assembly: import("../../src/assembly.ts").Assembly,
  name: string,
  flat: boolean,
  overrides: { sampled?: boolean; poses?: ReadonlyMap<string, import("../../src/model-space.ts").Affine>; colors?: ReadonlyMap<string, string>; colourFrom?: ReadonlyMap<string, ColourFrom> } | undefined,
  springRows: ReadonlyMap<string, SpringExportRow>,
  springs: SpringSolids,
  bearingMap: ReadonlyMap<string, { params: BearingParams; phase: number; cageAngleDeg: number }>,
  bearingTempKeys: string[],
): Promise<Record<string, unknown>> {
  const parts = exportParts(assembly, (id) => partStem(this.find(id)?.name ?? ""));
  const memberById = new Map(assembly.members.map((m) => [m.object, m]));
  const held: { part: PlateObject; name: string; key: string; node: NodeId; partKey: string; spring?: SpringExportRow; bearingPhase?: number }[] = [];
  for (const row of parts) {
    const part = this.find(row.object);
    if (!part) continue;
    const spring = springRows.get(part.id);
    if (spring) {
      const built = await springs.exported(spring, part.stepTolerance || CHORD, shownName(part.name));
      if ("reason" in built) return refuse("kernel-refused", built.reason);
      held.push({ part, name: row.name, key: built.key, node: 0, partKey: spring.key, spring });
      continue;
    }
    const brg = bearingMap.get(part.id);
    if (brg && Math.abs(brg.cageAngleDeg) > 1e-6) {
      const tempKey = `brg-step-${part.id}-${Date.now()}-${bearingTempKeys.length}`;
      const p = brg.params;
      const isCatalogueRoller = p.rolling === "roller" && p.name !== "custom";
      const primitive: PrimitiveSpec = {
        primitive: "part",
        partKind: "bearing",
        rolling: p.rolling,
        ...(p.form ? { form: p.form } : {}),
        nominal: p.name,
        height: isCatalogueRoller ? 0 : p.width,
        ...(isCatalogueRoller
          ? {}
          : {
              bore: p.bore,
              diameter: p.outer,
              elementCount: p.elementCount,
              elementDiameter: p.elementDiameter,
              ...(p.elementLength !== undefined ? { elementLength: p.elementLength } : {}),
            }),
        variant: p.variant,
        ...(p.rolling === "ball" ? { shields: p.shields } : {}),
        cage: p.cage,
        phase: brg.phase,
        origin: [0, 0, 0],
        size: [0, 0, 0],
        radius: 0,
        turn: [0, 0, 0],
      };
      const opened = await this.treeCall({ call: "open", key: tempKey, primitive, chordMm: part.stepTolerance || CHORD }, "open");
      if (typeof opened.error === "string") return refuse("kernel-refused", plainModelError(opened.error));
      bearingTempKeys.push(tempKey);
      held.push({ part, name: row.name, key: tempKey, node: 0, partKey: `bearing:${part.id}:${brg.phase.toFixed(3)}`, bearingPhase: brg.phase });
      continue;
    }
    const tree = await this.opened(part);
    if ("reason" in tree) return refuse("model-unavailable", `${shownName(part.name)}: ${tree.reason} A STEP assembly holds solids only.`);
    const partKey = part.bytes.byteLength > 0
      ? this.placedHashOf(part)
      : part.solid && part.solid.positions.length >= 9
        ? this.meshKeyOf(part.solid.positions)
        : `${tree.key}:${tree.current}`;
    held.push({ part, name: row.name, key: tree.key, node: tree.current, partKey });
  }
  const [first, ...rest] = held;
  if (!first) return refuse("no-assembly", "This assembly has no part on the plate.", undefined, NEXT.assembly);
  const poses = held.map((row) => row.spring?.solved.worldPose ?? overrides?.poses?.get(row.part.id) ?? row.part.modelPose ?? IDENTITY_POSE);
  // docs/plan-kicad-parts.md D3: the caller's colour (an exported frame's, already in that order), else the part's own,
  // else the palette by the member's place in the assembly, as a render draws it. Tree and flat files both carry them.
  const memberAt = new Map(assembly.members.map((member, at) => [member.object, at]));
  const colours = held.map((row) => {
    const given = overrides?.colors?.get(row.part.id);
    if (given) return { colour: given, from: overrides?.colourFrom?.get(row.part.id) ?? ("call" as ColourFrom) };
    return partColourOf({ part: row.part.color, index: memberAt.get(row.part.id) ?? 0 });
  });
  let assemblySpec: import("../../src/model-request.ts").StepAssemblyExport | undefined;
  let distinctParts = held.length;
  const indexByObject = new Map(held.map((row, idx) => [row.part.id, idx]));
  const parents = held.map((row) => {
    const parentId = memberById.get(row.part.id)?.parent ?? null;
    return parentId !== null ? (indexByObject.get(parentId) ?? -1) : -1;
  });
  if (!flat) {
    const partIdByKey = new Map<string, number>();
    const partNames: string[] = [];
    const partIds: number[] = [];
    for (const row of held) {
      let pid = partIdByKey.get(row.partKey);
      if (pid === undefined) {
        pid = partNames.length;
        partIdByKey.set(row.partKey, pid);
        partNames.push(row.name);
      }
      partIds.push(pid);
    }
    distinctParts = partNames.length;
    assemblySpec = {
      name: assembly.name,
      parents,
      partIds,
      partNames,
      colors: colours.map((row) => row.colour),
    };
  }
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(
      exportRequest(first.key, first.node, "step", rest, held.map((row) => row.name), poses, assemblySpec, flat ? colours.map((row) => row.colour) : undefined),
      "export",
    );
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  const step = this.stepBytes(reply);
  if (!step) return refuse("kernel-refused", typeof reply.error === "string" ? plainModelError(reply.error) : "The assembly was not exported.");
  const path = resolveWrite(name, ".step");
  writeFileSync(path, step);
  if (!overrides?.sampled) stepNames.remember(held.map(row => row.part), path);
  // What the file holds (docs/plan-kicad-parts.md, section 4): each part's box at the pose it was written at, its
  // solids and its colour; the tree as written; the units and the colour verdict from the file's own text.
  const pieceSolids = Array.isArray(reply.pieceSolids) ? (reply.pieceSolids as unknown[]) : [];
  const facts = exportFacts(held.map((row, at) => ({
    object: row.part.id,
    name: row.name,
    colour: colours[at]!.colour,
    colourFrom: colours[at]!.from,
    ...(typeof pieceSolids[at] === "number" ? { solids: pieceSolids[at] as number } : {}),
    bboxMm: this.assembledBox(row.part, poses[at]!, row.spring ? row.spring.length : null),
  })), "mm");
  const text = new TextDecoder("latin1").decode(step);
  const styles = stepSolidStyles(text);
  return {
    ok: true,
    path,
    bytes: step.byteLength,
    assembly: assembly.name,
    solids: held.length,
    distinctParts,
    step: flat ? "flat" : "tree",
    units: stepLengthUnit(text) ?? facts.units,
    bboxMm: facts.bboxMm,
    minZMm: facts.minZMm,
    onMinZ: facts.onMinZ,
    parts: facts.parts.map((row, at) => {
      const own = held[at]!;
      // A seated spring is written at its length here, not as its print-length solid: its length, not that solid's numbers.
      if (own.spring) return { ...row, lengthMm: Math.round(own.spring.length * 100) / 100 };
      const box = this.assembledBox(own.part);
      return { ...row, ...(own.part.solid ? { volumeMm3: own.part.solid.volumeMm3 } : {}), ...(box ? { assembledMm: box } : {}) };
    }),
    tree: flat ? flatTreeOf(held) : stepTreeOf(assembly.name, held.map((row, at) => ({ name: row.name, parentIndex: parents[at]! }))),
    colours: stepColourVerdict(styles),
    ...(styles.styled < styles.solids ? { uncolouredSolids: styles.solids - styles.styled } : {}),
    ...(styles.overriding ? { overridingStyles: styles.overriding } : {}),
    ...(facts.warnings.length ? { warnings: facts.warnings } : {}),
    ...springExportReply(this, springRows),
    ...(bearingMap.size ? { bearings: [...bearingMap].map(([object, b]) => ({ object, name: shownName(this.find(object)?.name ?? object), phase: Math.round(b.phase * 1000) / 1000, cageAngleDeg: Math.round(b.cageAngleDeg * 1000) / 1000 })) } : {}),
    note: (flat
      ? "Each part is a named solid at its assembled pose, the root first. The print layout is unchanged."
      : `STEP AP242 assembly tree (${held.length} members, ${distinctParts} distinct ${distinctParts === 1 ? "part" : "parts"}), root first. The print layout is unchanged.`) + springExportNote(this, springRows),
  };
}

/** `springs` for an assembly export's reply: each seated spring and the length it was written at. */
export function springExportReply(s: Session, rows: ReadonlyMap<string, SpringExportRow>): { springs?: Record<string, unknown>[] } {
  if (!rows.size) return {};
  return {
    springs: [...rows.values()].map((row) => ({
      object: row.solved.spring,
      name: shownName(s.find(row.solved.spring)?.name ?? row.solved.spring),
      lengthMm: Math.round(row.length * 100) / 100,
      stopMm: Math.round(row.solved.stopLength * 100) / 100,
      forceN: Math.round(springExportForce(row) * 10) / 10,
      ...(row.blocked ? { blocked: true } : {}),
    })),
  };
}

/** The sentences an assembly export adds for its seated springs: where they are written, and any written differently. */
export function springExportNote(s: Session, rows: ReadonlyMap<string, SpringExportRow>): string {
  if (!rows.size) return "";
  const names = (id: string) => shownName(s.find(id)?.name ?? id);
  return [` ${SPRING_EXPORT_LINE}`, ...springExportLines(rows.values(), names).map((line) => ` ${line}`)].join("");
}

async function exportStep(this: Session, obj: PlateObject, name: string): Promise<Record<string, unknown>> {
  const tree = await this.opened(obj);
  if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  let reply: Record<string, unknown>;
  try {
    // A coloured part is written with its colour on its solid (docs/plan-kicad-parts.md, section 3); one with none as before.
    reply = await this.treeCall(obj.color ? exportRequest(tree.key, tree.current, "step", [], [partStem(obj.name) || "Part"], [], undefined, [obj.color]) : exportRequest(tree.key, tree.current, "step"), "export");
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return lost;
    throw err;
  }
  const step = this.stepBytes(reply);
  if (!step) return refuse("kernel-refused", typeof reply.error === "string" ? plainModelError(reply.error) : "The solid was not exported.");
  const path = resolveWrite(name, ".step");
  writeFileSync(path, step);
  stepNames.remember([obj], path);
  // The part in its own frame, as written (docs/plan-kicad-parts.md, section 4).
  const pieceSolids = Array.isArray(reply.pieceSolids) ? (reply.pieceSolids as unknown[]) : [];
  const facts = exportFacts([{
    object: obj.id,
    name: partStem(obj.name) || "Part",
    ...(obj.color ? { colour: obj.color, colourFrom: "part" as const } : {}),
    ...(typeof pieceSolids[0] === "number" ? { solids: pieceSolids[0] as number } : {}),
    bboxMm: this.assembledBox(obj, IDENTITY_POSE),
  }], "mm");
  const text = new TextDecoder("latin1").decode(step);
  const styles = stepSolidStyles(text);
  return {
    ok: true,
    path,
    bytes: step.byteLength,
    ...(obj.color ? { colour: obj.color, colourFrom: "part" } : {}),
    units: stepLengthUnit(text) ?? facts.units,
    bboxMm: facts.bboxMm,
    minZMm: facts.minZMm,
    onMinZ: facts.onMinZ,
    parts: facts.parts,
    colours: stepColourVerdict(styles),
    ...(styles.styled < styles.solids ? { uncolouredSolids: styles.solids - styles.styled } : {}),
    ...(facts.warnings.length ? { warnings: facts.warnings } : {}),
  };
}

async function measure(this: Session, obj: PlateObject, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const faces = typeof input.faceA === "number" || typeof input.faceB === "number";
  if (faces && typeof input.faceA === "number" && typeof input.faceB === "number") {
    const tree = await this.opened(obj);
    if ("reason" in tree) return refuse("model-unavailable", tree.reason);
  }
  return measureReply(obj.solid, this.typedPlane(obj), input, async (faceA, faceB) => {
    const tree = obj.tree!;
    try {
      return await this.treeCall({ call: "distance", key: tree.key, node: tree.current, aKind: "face", aIndex: faceA, bKind: "face", bIndex: faceB }, "measure");
    } catch (err) {
      const lost = this.lostReply(err);
      if (lost) return lost;
      throw err;
    }
  }, obj.frame === "part" ? "part" : "model");
}

/** The methods this module adds to Session. */
export const historyMethods = {
  nodeOf,
  history,
  gotoNode,
  step,
  editRoot,
  reopenRoot,
  rootShown,
  rename,
  edit,
  reserveOn,
  toolLinks,
  forkTools,
  drop,
  commit,
  commitObject,
  syncLinked,
  brepRoot,
  scaleSince,
  commitAll,
  withKernelMeshes,
  exportAssemblyStep,
  exportStep,
  measure,
};
