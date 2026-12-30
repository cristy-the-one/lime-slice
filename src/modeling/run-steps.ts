/**
 * A list of steps run on one part: model_apply_batch and model_build in the MCP session, the same calls from a recipe
 * in the app, and both of their queues of booleans. The order, what a refusal takes back, what counts as one undo step
 * and every word of the reply are here. What differs (how a step is probed and applied, how a tree goes back) comes
 * through a port, as for a single composite (composite-apply.ts).
 */
import { expand, featureCopies, isComposite, MAX_PIECES, TOUCH_TRIM, type ExpandContext } from "./compose.ts";
import { runCombined, runComposite, runsAsComposite, isCellArray, storeGroup, wantsCombine, type BakedStep, type CompositePort, type GroupPort } from "./composite-apply.ts";
import type { Box } from "./anchors.ts";
import { nodeHandle, parseNode, type SolidView } from "./model-calls.ts";
import { opLabel, type GroupOp, type ModelNode, type ModelOp, type NodeId } from "../model-tree.ts";
import { groupSkipsMesh, guardReadsBefore, lostTogether, queuedGuardAt } from "../recipe/queue.ts";

type Body = Record<string, unknown>;

export interface StepsPort extends Omit<CompositePort, "progress">, GroupPort {
  /** The step the part is at, and its solid there. */
  current(): NodeId;
  solid(): SolidView | null;
  /** An op's anchors (`{of, at}`) resolved to numbers on the part as it is now. */
  anchored(raw: Body): { op: Body } | { reason: string };
  /** A feature typed with a face selector, with the face it found. */
  withFaceIndex(raw: Body): Body;
  bake(raw: Body): BakedStep | { reason: string };
  /** An array of loops cells as its one extrude. */
  cells(raw: Body): Promise<BakedStep | { reason: string }>;
  /** A plain op, probed, then applied when it fits. `index` is its place in the call. */
  one(raw: Body, index: number): Promise<Body>;
  rename(node: NodeId, label: string): void;
  /** Back to `to`, whatever state the modeler is in, with `first` and what grew under it gone unless `keep`. */
  rewind(to: NodeId, first: NodeId | null, keep?: boolean): Promise<void>;
  /** The steps after `start` up to `end` are one undo step. */
  oneUndo(run: { start: NodeId; end: NodeId; label: string }): void;
  /** The links a composite's steps keep to the texts they were typed as, by their place in its expansion. */
  linker?(raw: Body, index: number, context: ExpandContext, expands: boolean): (step: ModelOp, piece: number) => ModelOp;
  /** A composite is stored as `node`: a repeated feature links its source's fields. */
  stored?(node: NodeId, raw: Body, index: number): void;
  progress?(index: number, step: number, steps: number, doing?: string): void;
}

export interface QueuePort extends Pick<StepsPort, "current" | "solid" | "probeApply" | "budgetMs"> {
  takeBack(to: NodeId, first: NodeId): Promise<void>;
  /** Whether `node`, just built, has no mesh yet. */
  unmeshed(node: NodeId): boolean;
  /** The solid at `bare` with its mesh, and the part then back at `node`; null when the modeler would not. */
  meshAt(bare: NodeId, node: NodeId): Promise<SolidView | null>;
  reserve(count: number): NodeId[];
  /** The engine stores `nodes` in place of the groups `from`..`last`. A refusal, or null. */
  unfold(from: NodeId, last: NodeId, nodes: { id: NodeId; op: ModelOp }[]): Promise<{ code: string; reason: string } | null>;
  rechain(from: NodeId, added: NodeId[], rows: Omit<ModelNode, "parent">[]): void;
}

export interface RunOptions {
  label?: string;
  onError?: unknown;
  /** Leaves the steps of a rolled-back run in the history, so a model_build can resume from them. */
  keep?: boolean;
  /** The number of the first op, for a resumed build. */
  offset?: number;
  /** Where the run began, when an earlier part of it is already in the history. */
  start?: NodeId;
}

const several = (n: number, one: string, more: string) => (n === 1 ? one : more);
const typedLabel = (raw: Body): string | undefined => (typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : undefined);
/** One report as it is, several as a list. */
const reports = (key: string, rows: Body[]): Body => (rows.length ? { [key]: rows.length === 1 ? rows[0] : rows } : {});

/**
 * Several edits as one: each composite op expands to Boolean steps (one group node, --- A9), an array of loops cells is
 * one extrude (--- I20), and every step is probed, then applied, in order. On a refusal, `rollback` takes the solid back
 * to where it started, `stop` leaves it at the last op that applied, and `skip` leaves the refused op out and carries
 * on, reporting every refusal. A run of more than one step is one undo step. `checkpoints` has the node after each op,
 * or null for one left out: what a resumed build reuses.
 */
export async function runList(port: StepsPort, raws: Body[], options: RunOptions): Promise<Body> {
  const mode = options.onError === "stop" || options.onError === "skip" ? options.onError : "rollback";
  const start = options.start ?? port.current();
  const offset = options.offset ?? 0;
  const nodes: NodeId[] = [];
  const checkpoints: (NodeId | null)[] = [];
  const failures: Body[] = [];
  /** I20: what became of each loops array's cells, by op; and what each rib network added, shortened or left out. */
  const cellReports: Body[] = [];
  const ribReports: Body[] = [];
  let skipped = 0;
  let touching = 0;
  let touchingAt: string | undefined;
  let made = 0;
  const result = (body: Body) => ({ ...body, checkpoints });
  // A cancelled call, or one the client gave up on, takes the whole run back: the part is as it was before it.
  const cancelled = async (): Promise<Body> => {
    await port.rewind(start, nodes[0] ?? null);
    return result({ ok: false, code: "cancelled", reason: "The call was cancelled, so the whole run was taken back. The part and its history are as they were before it.", applied: 0, rolledBack: true, cancelled: true, node: nodeHandle(start) });
  };
  const fail = async (failed: Body): Promise<Body> => {
    if (mode === "rollback" && nodes.length > 0) {
      await port.rewind(start, nodes[0]!, options.keep);
      return result({ ok: false, code: "build-failed", applied: 0, rolledBack: true, failed, node: nodeHandle(start) });
    }
    return result({ ok: false, code: "build-failed", applied: nodes.length, failed, ...(nodes.length ? { node: nodeHandle(nodes[nodes.length - 1]!) } : {}) });
  };
  for (const [index, typed] of raws.entries()) {
    if (port.aborted?.()) return cancelled();
    port.progress?.(index, 0, 0);
    const label = typedLabel(typed);
    const before = port.current();
    const ownNodes: NodeId[] = [];
    // One op's refusal: the run ends, or with skip the op's own steps go and the run carries on.
    const refused = async (failed: Body): Promise<Body | null> => {
      const row = { index: index + offset, ...(label ? { label } : {}), ...failed };
      if (mode !== "skip") {
        const ended = await fail(row);
        // A kept run keeps only whole ops: a composite's partial steps go.
        if (mode === "rollback" && options.keep && ownNodes.length > 0) await port.rewind(start, ownNodes[0]!);
        return ended;
      }
      if (ownNodes.length > 0) {
        await port.rewind(before, ownNodes[0]!);
        nodes.splice(nodes.length - ownNodes.length, ownNodes.length);
      }
      failures.push(row);
      checkpoints.push(null);
      return null;
    };
    const tooMany = (count: number) => (made += count) > MAX_PIECES;
    const TOO_MANY = { index: index + offset, reason: `This makes more than ${MAX_PIECES} steps. Split it into smaller batches.` };
    const anchored = port.anchored(typed);
    if ("reason" in anchored) {
      const ended = await refused({ reason: anchored.reason });
      if (ended) return ended;
      continue;
    }
    const raw = port.withFaceIndex(anchored.op);
    if (!runsAsComposite(raw)) {
      if (tooMany(1)) return fail(TOO_MANY);
      const cells = isCellArray(raw);
      const baked = cells ? await port.cells(raw) : null;
      const done: Body = !baked ? await port.one(raw, index) : "reason" in baked ? baked : (await port.probeApply(baked)).done;
      if (done.ok !== true) {
        const ended = await refused({ reason: String(done.reason ?? (cells ? "This array did not apply." : "This edit did not apply.")), ...(done.where && !cells ? { where: done.where } : {}) });
        if (ended) return ended;
        continue;
      }
      const node = parseNode(done.node);
      if (node !== null) nodes.push(node);
      if (cells && label && node !== null) port.rename(node, label);
      if (cells && done.cells && typeof done.cells === "object") cellReports.push({ index: index + offset, ...(done.cells as Body) });
      checkpoints.push(port.current());
      continue;
    }
    // --- 3.1 F15. A pattern or mirror of an extrude or a revolve repeats that whole step on moved planes; other
    // composites expand to Boolean pieces (composite-apply.ts).
    const context = port.context();
    const copies = featureCopies(raw, context.plane, (spec) => port.profilePlane(spec));
    const expanded = copies === null ? expand(raw, context, (op) => port.pieceOf(op)) : copies;
    const expands = !("reason" in expanded);
    const count = "reason" in expanded ? 0 : expanded.length;
    const link = port.linker?.(raw, index, context, expands) ?? ((step: ModelOp) => step);
    if (tooMany(count)) return fail(TOO_MANY);
    const here: StepsPort = { ...port, context: () => context };
    // A pattern with combine: every copy in one boolean, one group, checked once.
    if (wantsCombine(raw)) {
      const combined = await runCombined(raw, {
        ...here,
        bakeCopy: (copy) => {
          const baked = port.bake(copy);
          return "reason" in baked ? baked : baked.op;
        },
        linked: (steps) => steps.map(link),
      }, label);
      if ("refused" in combined) {
        const ended = await refused(combined.refused);
        if (ended) return ended;
        continue;
      }
      nodes.push(combined.node);
      // A network reports its own runs that missed, by run and path.
      if (combined.report) ribReports.push({ index: index + offset, ...combined.report });
      else skipped += combined.skipped;
      checkpoints.push(port.current());
      continue;
    }
    const ran = await runComposite(raw, { ...here, progress: (step, steps) => port.progress?.(index, step, steps) });
    ownNodes.push(...ran.ownNodes);
    nodes.push(...ran.ownNodes);
    if ("aborted" in ran) return cancelled();
    skipped += ran.skipped;
    touching += ran.touching;
    if (ran.touchingAt !== undefined) touchingAt ??= ran.touchingAt;
    if ("refused" in ran) {
      const ended = await refused(ran.refused);
      if (ended) return ended;
      continue;
    }
    // --- A9. One group takes the place of the pieces. A composite that applied nothing stays as it was.
    if (ownNodes.length > 0) {
      port.progress?.(index, count - 1, count, `gathering its ${ownNodes.length} steps into one group`);
      const stored = await storeGroup(port, before, ownNodes[0]!, ran.steps.map((step, j) => link(step, ran.stepPieces[j]!)), label, raw);
      if (stored.ok !== true) {
        // The pieces are already gone. `refused` still drops them when they remain, and rolls the run back.
        const ended = await refused(stored.failed);
        if (ended) return ended;
        continue;
      }
      nodes.splice(nodes.length - ownNodes.length, ownNodes.length, stored.node);
      port.stored?.(stored.node, raw, index);
    }
    checkpoints.push(port.current());
  }
  // A cancel that came while the last step ran takes the run back too.
  if (port.aborted?.()) return cancelled();
  // --- A9. One group node is still one undo step, the same as a run of several pieces was.
  const end = nodes[nodes.length - 1];
  if (end !== undefined && (nodes.length > 1 || nodes.some((id) => port.nodeOp(id)?.kind === "group") || options.start !== undefined)) {
    const op = port.nodeOp(end);
    port.oneUndo({ start, end, label: options.label ?? (op?.kind === "group" ? op.label : `${nodes.length} steps`) });
  }
  const solid = port.solid();
  return result({
    ok: failures.length === 0,
    ...(failures.length ? { code: "build-failed" } : {}),
    applied: nodes.length,
    ...(failures.length ? { failures, note: `${failures.length} op${several(failures.length, " was", "s were")} refused and left out; the rest applied. Fix them and call model_build again: it reuses every op before the first one changed.` } : {}),
    ...(skipped ? { skipped, missedNote: `${skipped} step${several(skipped, "", "s")} missed the solid and were left out.` } : {}),
    ...(touching ? { leftOut: touching, leftOutNote: `${touching} step${several(touching, "", "s")} would have left pieces meeting only along an edge, even ${TOUCH_TRIM} mm shorter at each end, and ${several(touching, "was", "were")} left out. The first: ${touchingAt}` } : {}),
    ...(nodes.length ? { first: nodeHandle(nodes[0]!), node: nodeHandle(nodes[nodes.length - 1]!) } : {}),
    ...reports("cells", cellReports),
    ...reports("ribNet", ribReports),
    ...(options.label ? { label: options.label } : {}),
    fingerprint: solid?.fingerprint ?? null,
    bounds: solid?.bounds ?? null,
  });
}

const COMBINES = new Set(["boolean", "extrude", "revolve", "loft"]);

/**
 * I19: a batch with `combine`. Every op is a tool of that one boolean: each is built alone, and all of them meet the
 * part in one kernel boolean, one history step that counts once. An op that is not a plain boolean, extrude, revolve,
 * or loft of that kind, or whose tool does not build, is reported by its index; the rest still apply.
 */
export async function runInOne(port: StepsPort, raws: Body[], combine: "cut" | "fuse", label: string | undefined): Promise<Body> {
  const failures: Body[] = [];
  const steps: ModelOp[] = [];
  const indexOf: number[] = [];
  const toolOf = (raw: Body): ModelOp | { reason: string } => {
    const anchored = port.anchored(raw);
    if ("reason" in anchored) return anchored;
    const kind = anchored.op.kind;
    if (isComposite(kind) || !COMBINES.has(String(kind))) return { reason: `A combined batch takes boolean, extrude, revolve, and loft ops; ${String(kind)} is not one. Apply it on its own.` };
    const baked = port.bake(structuredClone(anchored.op));
    if ("reason" in baked) return baked;
    const op = (baked.op as { op?: unknown }).op;
    return op === combine ? baked.op : { reason: `This batch combines ${combine}s; this op is a ${String(op)}.` };
  };
  for (const [index, raw] of raws.entries()) {
    const tool = toolOf(raw);
    if ("reason" in tool) failures.push({ index, reason: tool.reason });
    else {
      steps.push(tool);
      indexOf.push(index);
    }
  }
  if (steps.length === 0) return { ok: false, code: "bad-argument", reason: "No op of the batch can be combined.", applied: 0, failures };
  const name = label?.trim() || `${steps.length} ${combine}s in one boolean`;
  const source = { kind: "batch", combine, ops: raws.length };
  const group: GroupOp = { kind: "group", label: name.slice(0, 80), source, steps, combine };
  const before = port.current();
  const prior = port.solid();
  const { done } = await port.probeApply({ op: group, typed: source }, Math.max(port.budgetMs, steps.length * 250));
  if (done.ok !== true) return { ...done, applied: 0, ...(failures.length ? { failures } : {}) };
  const node = parseNode(done.node);
  // One step's guard, for them all: Open CASCADE may drop the part and keep the tools, and say it is done.
  const now = port.solid();
  const lost = prior && now && node !== null ? lostTogether(steps, prior, now) : null;
  if (lost) return { ok: false, code: "step-guard", reason: (await port.back(before, node!)) ?? lost.reason, applied: 0, ...(failures.length ? { failures } : {}) };
  if (label?.trim() && node !== null) port.rename(node, label);
  const failed = (done.combined as { failed?: { index: number; reason: string }[] } | undefined)?.failed ?? [];
  for (const row of failed) failures.push({ index: indexOf[row.index] ?? row.index, reason: row.reason });
  failures.sort((a, b) => Number(a.index) - Number(b.index));
  const { combined: _combined, ...rest } = done;
  return {
    ...rest,
    applied: steps.length - failed.length,
    combined: steps.length,
    ...(failures.length ? { failures, note: `${failures.length} op${several(failures.length, " was", "s were")} left out; the rest applied in one step.` } : {}),
    fingerprint: now?.fingerprint ?? null,
    bounds: now?.bounds ?? null,
  };
}

export type QueueResult = { ok: true } | { ok: false; code: string; reason: string; index?: number; stopped?: true };

/**
 * Queued booleans built as combined groups, then stored as sent, one step each. Any refusal takes the part back to
 * where it was, and `index` names the op it came from when the engine told.
 */
export async function runQueue(port: QueuePort, ops: { op: ModelOp; label?: string; box?: Box }[], groups: number[][], stopped: () => string | null = () => null): Promise<QueueResult> {
  const from = port.current();
  const added: NodeId[] = [];
  const no = async (code: string, reason: string, index?: number): Promise<QueueResult> => {
    if (added.length > 0) await port.takeBack(from, added[0]!);
    return { ok: false, code, reason, ...(index !== undefined ? { index } : {}), ...(code === "cancelled" ? { stopped: true } : {}) };
  };
  const stepsOf = groups.map((members) => members.map((i) => ops[i]!.op));
  /** The group before the one at hand, when it was built without a mesh (`groupSkipsMesh`). */
  let bare: NodeId | null = null;
  for (const [g, members] of groups.entries()) {
    // A cancel or the run's time limit stops the build between booleans; what was built is taken back.
    const why = stopped();
    if (why) return no("cancelled", why);
    const steps = stepsOf[g]!;
    const combine = (steps[0] as { op?: "fuse" | "cut" }).op!;
    const source = { kind: "queue", ops: steps.length };
    const group: GroupOp = { kind: "group", label: `${steps.length} queued ${combine}s`, source, steps, combine };
    let before = port.solid();
    // Only the last group's solid is shown: a group before it that the guards read no mesh of is built without one.
    // Its box is the part's, grown by its fuse tools.
    const unmeshed = groupSkipsMesh(stepsOf, g) ? members.flatMap((i) => (combine === "fuse" && ops[i]!.box ? [ops[i]!.box!] : [])) : undefined;
    const { done } = await port.probeApply({ op: group, typed: source }, Math.max(port.budgetMs, steps.length * 250), unmeshed);
    const node = parseNode(done.node);
    if (done.ok === true && node !== null) added.push(node);
    const lite = node !== null && port.unmeshed(node);
    if (done.ok !== true) return no("kernel-refused", String(done.reason ?? "The queued boolean was refused."), typeof done.failedStep === "number" ? members[done.failedStep - 1] : undefined);
    const report = (done.combined ?? {}) as { failed?: { index: number; reason: string }[]; missed?: number[] };
    const left = report.failed?.[0];
    const missed = report.missed?.[0];
    if (left || missed !== undefined) return no("kernel-refused", left ? left.reason : `The ${combine} does not change the part.`, members[left ? left.index : missed!]);
    // The guard counts the edges where pieces meet before and after. The solid before has no mesh when its group
    // skipped it: it is meshed now in the one case the guard reads it.
    if (bare !== null && node !== null && guardReadsBefore(steps, port.solid())) {
      before = await port.meshAt(bare, node);
      if (!before) return no("kernel-refused", "The step before a queued boolean could not be meshed for its check.");
    }
    const guard = queuedGuardAt(steps, before, port.solid());
    if (guard) return no("step-guard", guard.reason, guard.index);
    bare = lite ? node : null;
  }
  const ids = port.reserve(ops.length);
  const missed = await port.unfold(from, added[added.length - 1]!, ids.map((id, i) => ({ id, op: ops[i]!.op })));
  if (missed) return missed.code === "model-runaway" ? { ok: false, ...missed } : no(missed.code, missed.reason);
  port.rechain(from, added, ops.map(({ op, label }, i) => ({ id: ids[i]!, op, label: label?.trim() ? label.trim().slice(0, 80) : opLabel(op), fingerprint: null, builtWith: ids[0]! })));
  return { ok: true };
}
