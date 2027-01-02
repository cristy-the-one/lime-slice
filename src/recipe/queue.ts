/**
 * --- docs/plan-native-recipes.md 7.1. Queued booleans in a recipe run, shared by the MCP session and the app's runner.
 *
 * An `s.apply` whose reply the recipe does not read is answered `{ok, queued}` at once when its op is a plain fuse or
 * cut whose tool builds alone and whose box meets the part: anything else is built there and then, after what is
 * queued, so its refusal comes back at its own line. `s.apply_later` always queues. Which calls are unread is lust's
 * answer (`lust build --mark-unread lime_recipe::Session::apply`, `BuildResult.unread`): each by the line and column
 * the call reports, which is what its call line carries (`at`). With no marks (a lust older than 0.3.0) nothing queues
 * silently and every apply is built in its place.
 *
 * The queue of a part is built before any other call that names the part (a read, a probe, a place, an apply that does
 * not queue), at `s.flush`, a checkpoint, `done`, 200 ops, and near the run's time limit. The ops are grouped in the
 * order sent: an op joins the earliest group of its kind whose tools' boxes it misses, when it also misses every tool
 * of the groups after it (disjoint tools commute); otherwise it starts a group. Each group is one combined boolean, and
 * the ops are stored as the recipe sent them, one History step each (`QueuePort.build`).
 *
 * A group refused, or a tool it left out, cannot be told to a recipe that already moved past that line: the run is
 * taken back and run again with silent queuing off (`replay`), which is exact because a run is deterministic. An
 * explicit queue's refusals come back from `s.flush` instead, each built one by one to say which.
 */
import { buildsNothing, onlySays, recipeTimeoutReason } from "./host.ts";
import { hasAnchor, unionBox, type Box } from "../modeling/anchors.ts";
import { cutToolVolume, primitiveBox } from "../model-feasibility.ts";
import type { PrimitiveSpec } from "../model-primitive.ts";
import type { Assembly } from "../assembly.ts";
import { isIdentity, type Affine, type ObjectFrame } from "../model-space.ts";
import type { Fingerprint, ModelOp } from "../model-tree.ts";
import type { SolidView } from "../modeling/model-calls.ts";
import { lostVolume, newTouchingEdges, touchingEdges, touchingReason } from "../modeling/step-guard.ts";
import type { RecipeCallSite, RecipeReply } from "./host.ts";

export type QueueKind = "fuse" | "cut";

/** The most ops one part holds before they are built. */
export const QUEUE_MAX = 200;
/** Two boxes this far apart (mm) share nothing a boolean could join. */
const APART_MM = 1e-4;
/** The part of the run's time limit after which nothing more is queued silently. */
const LATE = 0.8;

/** A queued op's tool: its kind, its box, and whether it is a plain boolean that merges faces after it (`merge`). */
export interface QueueTool {
  kind: QueueKind;
  box: Box;
  merge?: boolean;
}

/** One queued op: the call that sent it, its tool's kind and box (null: built on its own, in its place). */
export interface QueuedOp {
  site: RecipeCallSite;
  /** The call's arguments without `queue`, as the op is applied. */
  args: Record<string, unknown>;
  op: Record<string, unknown>;
  tool: QueueTool | null;
  explicit: boolean;
  /** Its place among the part's `apply_later` ops since the recipe's last `flush` of it. */
  index: number;
}

/** What a host does for the queue. */
export interface QueuePort {
  /** A plain fuse or cut's tool kind and box, or null when the op is not one, or its tool does not build alone. */
  tool(object: string, op: Record<string, unknown>): Promise<QueueTool | null>;
  /** The part's box as it stands, in the frame `tool` answers in. */
  partBox(object: string): Box | null;
  /**
   * Builds `ops` (the queue, in the order sent) on the part as the combined `groups` (indexes into `ops`), each one
   * boolean, and stores each op as its own step in that order. On a refusal nothing changes, and `index` is the op the
   * engine named, when it named one.
   */
  build(object: string, ops: QueuedOp[], groups: number[][]): Promise<{ ok: true } | { ok: false; reason: string; index?: number; stopped?: true }>;
  /** One op on its own, as the recipe's call would have been answered. */
  applyOne(site: RecipeCallSite): Promise<RecipeReply>;
  /** What the part is called, for a refusal: a line alone can be a helper's that every part goes through. */
  nameOf?(object: string): string | undefined;
  /** The frame numbers for the part are typed in: its own, whatever moves; or free, a part in no assembly that stands at its own origin. */
  frameOf?(object: string): "own" | "free" | "model";
}

/** `frameOf` of a part, from what both hosts keep of it. */
export function typedFrameOf(part: { id: string; frame?: ObjectFrame; modelPose: Affine } | undefined, assemblies: readonly Assembly[]): "own" | "free" | "model" {
  if (part?.frame === "part") return "own";
  return part && isIdentity(part.modelPose) && !assemblies.some((row) => row.members.some((member) => member.object === part.id)) ? "free" : "model";
}

/** Why a run is built again one by one: the refused tool's line, and the part it was for. `mesh`: a part that `mesh_at_end` left for later had no mesh to give. */
export interface QueueReplay {
  line: number;
  reason: string;
  part?: string;
  mesh?: true;
}

/** What the reply says of a run built again one by one; `line` is the recipe's own. */
export function replayNote(replay: QueueReplay, line = replay.line): string {
  if (replay.mesh) return `Built one by one, with a mesh after each step: meshing at the end failed (${replay.reason}).`;
  return `Built one by one: the tool at line ${line} was refused inside a queued boolean${replay.part ? ` on ${replay.part}` : ""} (${replay.reason}).`;
}

/** The op kinds a queue builds as tools of one boolean. */
const TOOL_KINDS = new Set(["boolean", "extrude", "revolve", "loft"]);
/** Fields that read the part's faces or edges as it stands: such an op is built in its place, never queued. */
const READS_PART = new Set(["face", "faceIndex", "faces", "upTo", "onFace", "nearPoint", "edges", "fromNode", "select", "anchor"]);

/** Whether a call looks at parts beside those it names: a check of the assembly, a contact sought, gears that mesh. */
export function readsAssembly(tool: string, args: Record<string, unknown>): boolean {
  const asks = tool === "model_check" ? ["interference", "sweep", "assembly"] : tool === "model_place" ? ["until", "gears"] : [];
  return asks.some((key) => args[key] !== undefined && args[key] !== false);
}

/** Whether a typed op could be a queued tool: a boolean, extrude, revolve or loft that names no face, edge or anchor. */
export function queueableOp(raw: Record<string, unknown>): boolean {
  // One boolean of many tools could not say which of them may stand apart.
  if (!TOOL_KINDS.has(String(raw.kind)) || hasAnchor(raw) || raw.separate === true) return false;
  const reads = (value: unknown, depth: number): boolean => {
    if (depth > 8 || !value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some((v) => reads(v, depth + 1));
    return Object.entries(value).some(([key, v]) => READS_PART.has(key) || reads(v, depth + 1));
  };
  return !reads(raw, 0);
}

/** A solid as the guards read it. */
interface Guarded {
  volumeMm3: number;
  positions: ArrayLike<number>;
}

/** What ops built in one boolean may not do to the volume: a fuse that lost some, cuts that removed more than their tools hold. */
export function lostTogether(ops: readonly ModelOp[], before: Pick<Guarded, "volumeMm3">, after: Pick<Guarded, "volumeMm3">): { reason: string; index?: number } | null {
  const fuses = ops.flatMap((op, index) => ((op as { op?: string }).op === "fuse" ? [index] : []));
  if (fuses.length) {
    const lost = lostVolume({ kind: "boolean", op: "fuse" }, before.volumeMm3, after.volumeMm3, null);
    if (lost) return { reason: lost, ...(fuses.length === 1 ? { index: fuses[0] } : {}) };
  }
  if (ops.every((op) => op.kind === "boolean" && op.op === "cut" && primitiveBox(op as unknown as PrimitiveSpec))) {
    const most = ops.reduce((sum, op) => sum + cutToolVolume(op as unknown as PrimitiveSpec), 0);
    const slack = Math.max(before.volumeMm3 * 1e-4, 0.01);
    const gone = before.volumeMm3 - after.volumeMm3;
    if (gone > most * 1.02 + slack) return { reason: `The cuts removed more than their tools hold: ${Math.round(gone)} mm³, and the tools are ${Math.round(most)} mm³ at most.` };
  }
  return null;
}

/**
 * The step guards (`src/modeling/step-guard.ts`) of queued ops built together, from the solid before them and after:
 * what `lostTogether` says, and a box primitive that leaves pieces meeting only along an edge. Null when none fires; a
 * sentence otherwise, and the queue gives up on building them together.
 */
export function queuedGuardAt(ops: readonly ModelOp[], before: Guarded | null, after: Guarded | null): { reason: string; index?: number } | null {
  if (!before || !after) return null;
  const lost = lostTogether(ops, before, after);
  if (lost) return lost;
  const boxes = ops.map((op) => (op.kind === "boolean" ? primitiveBox(op as unknown as PrimitiveSpec) : null));
  for (let index = 0; index < boxes.length; index += 1) {
    const box = boxes[index];
    if (!box) continue;
    const now = newTouchingEdges(before.positions, after.positions, box);
    if (now.count > 0) return { reason: touchingReason(now.at), index };
  }
  return null;
}

/** The step guards' sentence, or null. `queuedGuardAt` also names the op when one op is the cause. */
export function queuedGuard(ops: readonly ModelOp[], before: Guarded | null, after: Guarded | null): string | null {
  return queuedGuardAt(ops, before, after)?.reason ?? null;
}

/**
 * Whether group `g` of a flush may be built without a mesh. Only the last group's solid is shown; a group before it
 * is read by the guards alone, and those read a mesh only around a primitive boolean (`queuedGuard`'s edge check), so
 * a group that holds none is built unmeshed (`apply {mesh: false}`). The solid is the same, and so is the last
 * group's mesh.
 */
export function groupSkipsMesh(groups: readonly (readonly ModelOp[])[], g: number): boolean {
  return g < groups.length - 1 && !groups[g]!.some((op) => op.kind === "boolean");
}

/**
 * Whether `queuedGuard` of `ops` reads the mesh of the solid before them: only when the solid after them has pieces
 * meeting along an edge at one of their primitives, since the guard then asks how many there were before. With none
 * after, it passes whatever the count before was. A host whose solid before has no mesh (`groupSkipsMesh`) asks this
 * first, and meshes that step only when it is true.
 */
export function guardReadsBefore(ops: readonly ModelOp[], after: Guarded | null): boolean {
  if (!after) return false;
  return ops.some((op) => {
    const box = op.kind === "boolean" ? primitiveBox(op as unknown as PrimitiveSpec) : null;
    return !!box && touchingEdges(after.positions, box).count > 0;
  });
}

/**
 * The solid of a group built without a mesh (the engine's `lime-solid-lite` reply): its step, volume and fingerprint,
 * no faces, and the box the part had grown by the group's fuse tools (`grow`), which is never smaller than the part.
 * Null when the reply is not the light one or there is no solid to grow from: the host then meshes the step.
 */
export function liteSolid(reply: Record<string, unknown>, prior: SolidView | null, grow: readonly Box[]): SolidView | null {
  const fingerprint = reply.fingerprint as Fingerprint | null | undefined;
  if (reply.format !== "lime-solid-lite" || !fingerprint || typeof fingerprint.volumeMm3 !== "number" || !prior) return null;
  let bounds: Box = { min: [...prior.bounds.min], max: [...prior.bounds.max] };
  for (const box of grow) bounds = unionBox(bounds, box) ?? bounds;
  return {
    id: typeof reply.id === "number" ? reply.id : 0,
    volumeMm3: fingerprint.volumeMm3,
    editable: prior.editable,
    fingerprint,
    positions: new Float32Array(0),
    triangles: new Uint32Array(0),
    faces: [],
    edges: [],
    lines: [],
    bounds: { min: [...bounds.min] as [number, number, number], max: [...bounds.max] as [number, number, number] },
  };
}

export function boxesApart(a: Box, b: Box): boolean {
  return [0, 1, 2].some((i) => a.max[i]! < b.min[i]! - APART_MM || b.max[i]! < a.min[i]! - APART_MM);
}

function boxesMeet(a: Box, b: Box): boolean {
  return [0, 1, 2].every((i) => a.max[i]! >= b.min[i]! - APART_MM && b.max[i]! >= a.min[i]! - APART_MM);
}

/**
 * The groups for a run of plain ops, as indexes in the order sent: each op joins the earliest group of its kind it can
 * reach going back past groups whose every tool its box misses, and whose own tools it misses too; else a new group.
 */
export function planGroups(tools: QueueTool[]): number[][] {
  const groups: { kind: QueueKind; merge: boolean; members: number[] }[] = [];
  tools.forEach((tool, index) => {
    const merge = tool.merge === true;
    let target = -1;
    for (let g = groups.length - 1; g >= 0; g -= 1) {
      const group = groups[g]!;
      if (!group.members.every((m) => boxesApart(tools[m]!.box, tool.box))) break;
      // A plain boolean merges the faces left on one surface after it, so it groups only with plain booleans, whose
      // group merges once at its end.
      if (group.kind === tool.kind && group.merge === merge) target = g;
    }
    if (target >= 0) groups[target]!.members.push(index);
    else groups.push({ kind: tool.kind, merge, members: [index] });
  });
  return groups.map((group) => group.members);
}

/** What the run's queue did, for the reply's hints. */
export interface QueueReport {
  /** Ops built through the queue, and the booleans they took. */
  queued: number;
  booleans: number;
  /** A call that built a part's queue while silent ops were in it: its line and tool, how often, and how many ops. */
  flushedBy: Map<string, { line: number; tool: string; times: number; ops: number }>;
  /** A line whose apply reply the recipe reads, so its applies were built one by one: how many. */
  readLines: Map<number, number>;
}

/** A run quicker than this gets no queue hints: the time they could save is not worth the words (docs/plan-kicad-parts.md section 9, 5.5). */
export const QUEUE_HINT_MS = 2000;

/**
 * What a run's reply says of its queue: how many applies were built through it in how many booleans, and up to three
 * hints from its own numbers (a read that kept building the queue, a line whose reply is read in a loop). `at` maps a
 * built line to the recipe's own. The hints come only when the run took more than `QUEUE_HINT_MS` (`runMs`).
 */
export function queueSummary(report: QueueReport, at: (line: number) => number = (line) => line, runMs = Infinity): { queued?: { applies: number; booleans: number }; queueHints?: string[] } {
  const hints: string[] = [];
  if (!(runMs > QUEUE_HINT_MS)) return report.queued > 0 ? { queued: { applies: report.queued, booleans: report.booleans } } : {};
  for (const row of [...report.flushedBy.values()].filter((r) => r.times >= 2).sort((a, b) => b.times - a.times).slice(0, 2)) {
    hints.push(`${row.tool} at line ${at(row.line)} built the queue ${row.times} times (${row.ops} applies); read before the loop of applies so they build together.`);
  }
  for (const [line, count] of [...report.readLines].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 3 - hints.length)) {
    hints.push(`line ${at(line)} reads its apply's reply, so its ${count} applies were built one by one; drop the read, or use s.apply_later, to build them together.`);
  }
  return {
    ...(report.queued > 0 ? { queued: { applies: report.queued, booleans: report.booleans } } : {}),
    ...(hints.length ? { queueHints: hints.slice(0, 3) } : {}),
  };
}

export class RecipeQueue {
  /** Silent queuing: off for a replay, after `s.queue(false)`, or when the host has no marks (`unread` null). */
  silent: boolean;
  /** Set when a late refusal of a silent op means the run must be built again one by one. */
  replay: QueueReplay | null = null;
  readonly report: QueueReport = { queued: 0, booleans: 0, flushedBy: new Map(), readLines: new Map() };
  private readonly queues = new Map<string, QueuedOp[]>();
  /** Explicit ops' refusals not yet given to the recipe by its `flush`, by part. */
  private readonly pending = new Map<string, { index: number; reason: string; line: number; tool: string }[]>();
  private readonly counts = new Map<string, number>();
  private readonly started = Date.now();

  private readonly port: QueuePort;
  /** The built text's `s.apply` calls whose reply the recipe does not read, as `line:col` (`unreadKeys`); null: no marks. */
  private readonly unread: ReadonlySet<string> | null;
  /** Whether `s.queue(true)` may turn silent queuing back on: not in a replay. */
  private readonly allowed: boolean;

  constructor(port: QueuePort, unread: ReadonlySet<string> | null, opts: { silent: boolean; timeLimitS: number; selected?: () => string | null; signal?: AbortSignal; source?: string }) {
    this.boxRead = opts.source?.includes("assembledMm") ?? true;
    this.signal = opts.signal;
    this.port = port;
    this.unread = unread;
    this.silent = opts.silent && unread !== null;
    this.allowed = this.silent;
    this.timeLimitMs = opts.timeLimitS * 1000;
    this.selected = opts.selected ?? (() => null);
  }

  private readonly signal: AbortSignal | undefined;
  /** The recipe names a placement's box somewhere, so a placement builds the part first. */
  private readonly boxRead: boolean;

  /**
   * Why building must stop now, or null: the run was cancelled, or it passed its time limit (a queue built after the
   * recipe reached `done` still counts against it). Checked before each boolean; the run is then taken back whole.
   */
  stopped(): string | null {
    if (this.signal?.aborted) return "The recipe was cancelled.";
    if (Date.now() - this.started > this.timeLimitMs) return recipeTimeoutReason(this.timeLimitMs / 1000);
    return null;
  }

  /** A reply that ends the run for a stop, never a replay. */
  private stop(reason: string): RecipeReply {
    return { ok: false, error: reason, fatal: true };
  }

  private readonly timeLimitMs: number;
  private readonly selected: () => string | null;

  /** True while a part holds queued ops. */
  get holding(): boolean {
    return [...this.queues.values()].some((q) => q.length > 0);
  }

  /** Answers one call, queuing or building first as it needs. `inner` answers a call as the host always has. */
  async call(site: RecipeCallSite, inner: (site: RecipeCallSite) => Promise<RecipeReply>): Promise<RecipeReply> {
    if (site.tool === "queue") {
      this.silent = site.args.silent !== false && this.allowed;
      return { ok: true, result: { ok: true } };
    }
    if (site.tool === "flush") {
      const object = typeof site.args.object === "string" ? site.args.object : this.selected() ?? "";
      const built = await this.flush(object, site);
      if (built) return built;
      const failures = (this.pending.get(object) ?? []).map(({ index, reason, line }) => ({ index, reason, line }));
      this.pending.delete(object);
      const applied = this.counts.get(object) ?? 0;
      this.counts.delete(object);
      return { ok: true, result: { ok: true, applied: applied - failures.length, failures } };
    }
    if (site.tool === "model_apply") return this.apply(site, inner);
    if (site.tool === "checkpoint") {
      const built = await this.flushAll(site);
      return built ?? inner(site);
    }
    // Every queued part the call names; a call that names no part reads the selected one, or, when the host cannot say
    // which that is, any of them.
    const own = ["solid_new", "log", "data", "footprint", "native_geometry", "text_outline", "mesh_at_end"].includes(site.tool);
    const named = this.named(site.args, !own);
    const addressed = typeof site.args.object === "string" || Array.isArray(site.args.objects) || this.selected() !== null;
    // A check of the assembly reads its other parts too, which the call does not name.
    const parts = readsAssembly(site.tool, site.args) ? [...this.queues.keys()] : named.length > 0 || addressed ? named : own ? [] : [...this.queues.keys()];
    if (parts.length > 0 && this.asideOf(site, parts)) {
      // The part's box in the reply would be that of the part without what is queued, so it is left out.
      const reply = await inner(site);
      if (reply.ok && reply.result && typeof reply.result === "object") delete (reply.result as Record<string, unknown>).assembledMm;
      return reply;
    }
    for (const object of parts) {
      const built = await this.flush(object, site);
      if (built) return built;
    }
    return inner(site);
  }

  /**
   * Whether the call leaves what is queued on `parts` as it is: it says something of a part, or puts one somewhere, which
   * reads no shape. The queued numbers were typed in a frame, so that must stay the part's own; and a queue the recipe
   * asked for (`apply_later`) is built where it always was.
   */
  private asideOf(site: RecipeCallSite, parts: readonly string[]): boolean {
    if (this.boxRead || !buildsNothing(site.tool, site.args) || parts.some((id) => this.queues.get(id)!.some((q) => q.explicit))) return false;
    if (onlySays(site.tool, site.args)) return true;
    return parts.every((id) => { const frame = this.port.frameOf?.(id); return frame === "own" || (frame === "free" && site.args.to !== undefined); });
  }

  /** Builds every part's queue: `done`, a checkpoint. A late refusal sets `replay` and answers it. */
  async flushAll(site?: RecipeCallSite): Promise<RecipeReply | null> {
    for (const object of [...this.queues.keys()]) {
      const built = await this.flush(object, site);
      if (built) return built;
    }
    return null;
  }

  /** The explicit queue's refusals the recipe never asked `flush` for. */
  unreported(): { index: number; reason: string; line: number; tool: string }[] {
    return [...this.pending.values()].flat();
  }

  private named(args: Record<string, unknown>, selectedToo: boolean): string[] {
    const found = new Set<string>();
    const walk = (value: unknown, depth: number) => {
      if (depth > 6) return;
      if (typeof value === "string") {
        if (this.queues.get(value)?.length) found.add(value);
      } else if (Array.isArray(value)) value.forEach((v) => walk(v, depth + 1));
      else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v, depth + 1);
    };
    walk(args, 0);
    if (args.object === undefined && selectedToo) {
      const selected = this.selected();
      if (selected && this.queues.get(selected)?.length) found.add(selected);
    }
    return [...found];
  }

  private async apply(site: RecipeCallSite, inner: (site: RecipeCallSite) => Promise<RecipeReply>): Promise<RecipeReply> {
    const { queue: mode, ...args } = site.args;
    const plain: RecipeCallSite = { ...site, args };
    const object = typeof args.object === "string" ? args.object : this.selected() ?? "";
    const explicit = mode === "later";
    const late = Date.now() - this.started > this.timeLimitMs * LATE;
    const unread = this.unread?.has(`${site.line}:${site.col ?? 0}`) === true;
    const silent = this.silent && mode === undefined && args.probe === true && unread && !late;
    if (!explicit && !silent) {
      // With no marks at all nothing is known of the reads, so no line is blamed for one.
      if (mode === undefined && this.unread && !unread) this.report.readLines.set(site.line, (this.report.readLines.get(site.line) ?? 0) + 1);
      const built = await this.flush(object, site);
      return built ?? inner(plain);
    }
    const op = args.op && typeof args.op === "object" ? (args.op as Record<string, unknown>) : null;
    let tool = op && object ? await this.port.tool(object, op) : null;
    if (tool) {
      // The box must meet the part as it will stand: its box and every fuse queued before.
      const queue = this.queues.get(object) ?? [];
      const part = this.port.partBox(object);
      const grown = queue.filter((q) => q.tool?.kind === "fuse").map((q) => q.tool!.box);
      if (!part || ![part, ...grown].some((b) => boxesMeet(b, tool!.box))) tool = null;
    }
    if (!tool && !explicit) {
      // Not a plain fuse or cut on this part: built now, so its answer, or its refusal, is the recipe's own.
      const built = await this.flush(object, site);
      return built ?? inner(plain);
    }
    const queue = this.queues.get(object) ?? [];
    if (queue.length >= QUEUE_MAX) {
      const built = await this.flush(object, site);
      if (built) return built;
    }
    const index = explicit ? (this.counts.get(object) ?? 0) : -1;
    if (explicit) this.counts.set(object, index + 1);
    const list = this.queues.get(object) ?? [];
    list.push({ site: plain, args, op: op ?? {}, tool, explicit, index });
    this.queues.set(object, list);
    return { ok: true, result: { ok: true, queued: true } };
  }

  /**
   * Builds the part's queue. Null when it built (or was empty); a fatal reply when a silent op was refused, which
   * ends the run for its replay. `by` is the call that asked, for the hints.
   */
  private async flush(object: string, by?: RecipeCallSite): Promise<RecipeReply | null> {
    const queue = this.queues.get(object);
    if (!queue || queue.length === 0) return null;
    this.queues.set(object, []);
    if (by && by.tool !== "flush" && by.tool !== "model_apply" && queue.some((q) => !q.explicit)) {
      const key = `${by.line}:${by.tool}`;
      const row = this.report.flushedBy.get(key) ?? { line: by.line, tool: by.tool, times: 0, ops: 0 };
      row.times += 1;
      row.ops += queue.length;
      this.report.flushedBy.set(key, row);
    }
    // Runs of plain ops between ops built on their own, in order.
    let run: QueuedOp[] = [];
    const segments: (QueuedOp[] | QueuedOp)[] = [];
    for (const q of queue) {
      if (q.tool) run.push(q);
      else {
        if (run.length) segments.push(run);
        run = [];
        segments.push(q);
      }
    }
    if (run.length) segments.push(run);
    for (const segment of segments) {
      const why = this.stopped();
      if (why) return this.stop(why);
      const failed = Array.isArray(segment) ? await this.buildRun(object, segment) : await this.buildOne(object, segment);
      if (failed) return failed;
    }
    return null;
  }

  /** A queued op built on its own: an explicit op's refusal waits for `flush`; a silent one's means a replay. */
  private async buildOne(object: string, q: QueuedOp): Promise<RecipeReply | null> {
    const why = this.stopped();
    if (why) return this.stop(why);
    const reply = await this.port.applyOne(q.site);
    if (reply.ok) return null;
    if (q.explicit) {
      this.refused(object, q, reply.error);
      return null;
    }
    return this.late(object, q.site.line, reply.error);
  }

  private async buildRun(object: string, run: QueuedOp[]): Promise<RecipeReply | null> {
    if (run.length === 1) {
      const one = await this.buildOne(object, run[0]!);
      if (!one) {
        this.report.queued += 1;
        this.report.booleans += 1;
      }
      return one;
    }
    const groups = planGroups(run.map((q) => q.tool!));
    const built = await this.port.build(object, run, groups);
    if (!built.ok && built.stopped) return this.stop(built.reason);
    if (built.ok) {
      this.report.queued += run.length;
      this.report.booleans += groups.length;
      return null;
    }
    // Refused together. With a silent op in it, the recipe already moved on: build the run again one by one.
    const silentOne = run.find((q) => !q.explicit);
    if (silentOne) {
      const named = built.index !== undefined ? run[built.index] : undefined;
      return this.late(object, (named ?? silentOne).site.line, built.reason);
    }
    for (const q of run) {
      const failed = await this.buildOne(object, q);
      if (failed) return failed;
    }
    return null;
  }

  private refused(object: string, q: QueuedOp, reason: string) {
    const list = this.pending.get(object) ?? [];
    list.push({ index: q.index, reason, line: q.site.line, tool: q.site.tool });
    this.pending.set(object, list);
  }

  private late(object: string, line: number, reason: string): RecipeReply {
    const part = this.port.nameOf?.(object);
    this.replay = { line, reason, ...(part ? { part } : {}) };
    return { ok: false, error: `The tool at line ${line} was refused inside a queued boolean (${reason}); the run is built again one by one.`, fatal: true };
  }
}
