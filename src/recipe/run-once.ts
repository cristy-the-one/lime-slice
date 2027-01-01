/**
 * --- One run of a plugin in the app, as a fresh run (`./apply.ts`) and a rebuild (`./rebuild.ts`) both make it: build
 * the code, show the step it starts on, answer its calls, and build what is still queued when it is done.
 */
import { gotoRequest } from "../model-request.ts";
import type { ModelTree, NodeId, PluginPins, PluginValue } from "../model-tree.ts";
import { plainModelError } from "../modeling/model-error.ts";
import { solidView } from "../modeling/model-calls.ts";
import { keepsOrigin } from "../modeling/placement.ts";
import { AppRecipeCalls, type AppEngine, type AppRecipePart, type AppRunEnv, type RunPart } from "./app-calls.ts";
import { runNestedInApp, topNested, type AppPluginSources } from "./app-nested.ts";
import { DEFAULT_LIMITS, MAX_APP_RECIPE_PARTS, unreadKeys, type RecipeLimits, type RunOutcome } from "./host.ts";
import type { PluginCode } from "./nested.ts";
import { carriedEnv, splitPluginData } from "./plugin-data.ts";
import type { QueueReplay } from "./queue.ts";
import type { RecipeRunner } from "./rebuild.ts";
import { strictQueueFailure } from "./strict.ts";
import { partNamed } from "./place-scope.ts";

/** What every run reads, a fresh one or a rebuild. */
export interface RunInput {
  /** The code to run, and its ingredients built after it (`inlineIngredients`). */
  body: string;
  suffix?: string;
  /** The values the run is given. */
  params: Record<string, PluginValue>;
  /** What the run reads of the printer now. */
  context: { bedMm: [number, number, number]; nozzleMm: number };
  recipes: RecipeRunner;
  engine: AppEngine;
  /** The window the run reads: chord, recipe data, printer, settings, and ids for what it makes. */
  env: AppRunEnv;
  limits?: RecipeLimits;
  signal?: AbortSignal;
  onProgress?: (fraction: number, message: string) => void;
  /** A run id (eight hex characters, as the MCP writes them). */
  runId: string;
  /** --- API 1.16. Where a `plugin_run` finds the plugins it runs; without it the run cannot run other plugins. */
  plugins?: AppPluginSources;
}

/** What a run left in the engine, for the caller to take out: steps on the given part, and trees it opened. */
export interface RunTrace {
  /** The first step it added to the part, dropped with everything under it. */
  dropFrom?: NodeId;
  /** The tree's next free id, which the caller keeps so no id is handed out twice. */
  nextId?: number;
  close?: string[];
}

/** Which plugin runs, and on what. */
interface RunOf {
  id: string;
  version: number;
  api: string;
  /** The versions the plugins inside it run at. */
  pins?: PluginPins;
  /** The part it is given, its tree on the step the run starts from. Null runs with no part. */
  given: Omit<AppRecipePart, "solid"> | null;
  /** The step on screen: a run that fails shows it again. */
  shown: { key: string; node: NodeId } | null;
  /** What to say when the step it starts on cannot be shown. */
  unshown: string;
}

type Refused = { ok: false; reason: string; line?: number; notes: string[]; replay?: QueueReplay } & RunTrace;

export interface Ran {
  ok: true;
  calls: AppRecipeCalls;
  done: NonNullable<RunOutcome["done"]>;
  given: RunPart | null;
  /** The engine's reply for the step the run started on. */
  startReply: Record<string, unknown> | null;
  notes: string[];
  used: Map<string, PluginCode>;
  /** The run's trace, with `next` for the part's tree when it has grown since. */
  left(next?: ModelTree): RunTrace;
  back(): Promise<void>;
  refuse(reason: string, extra?: { line?: number }): Promise<Refused>;
}

export async function runOnce(input: RunInput, of: RunOf, silent: boolean): Promise<Ran | Refused> {
  const { engine } = input;
  const show = (key: string, node: NodeId) => engine.tree(key, node, gotoRequest(key, node, input.env.chordMm));
  const back = async () => {
    if (of.shown) await show(of.shown.key, of.shown.node);
  };
  // The host builds the code; the data a kept plugin carries answers `data {name}` after the step's own.
  const split = splitPluginData(input.body);
  if (split.problem) return { ok: false, reason: split.problem, notes: [] };
  const env = { ...carriedEnv(input.env, of.version, split.data), keepOrigin: keepsOrigin(of.api) };
  const built = await input.recipes.build(of.id, split.code, false, input.suffix ?? "");
  if (!built.ok || !built.exe) {
    const first = built.diagnostics[0];
    return { ok: false, reason: built.reason ?? (first ? `The plugin did not build: line ${first.line}: ${first.message}` : "The plugin did not build."), ...(first ? { line: first.line } : {}), notes: [] };
  }
  let startReply: Record<string, unknown> | null = null;
  let part: AppRecipePart | null = null;
  if (of.given) {
    const at = of.given.tree.current;
    startReply = await show(of.given.tree.key, at);
    const solid = typeof startReply.error === "string" && startReply.error ? null : solidView(startReply);
    if (!solid) {
      if (of.shown?.node !== at) await back();
      return { ok: false, reason: `${of.unshown}: ${typeof startReply.error === "string" ? plainModelError(startReply.error) : "the engine did not answer."}`, notes: [] };
    }
    part = { ...of.given, solid };
  }
  const calls = new AppRecipeCalls(part, engine, env);
  calls.params = input.params;
  calls.source = split.code;
  const { timeoutS } = input.limits ?? DEFAULT_LIMITS;
  const queue = calls.useQueue(unreadKeys(built.unread), silent, timeoutS, input.signal);
  const start = { params: input.params, context: { units: "mm", host: "app", nativeGeometry: true, limits: { maxParts: MAX_APP_RECIPE_PARTS, canAssemble: true, canCheckpoint: false, timeLimitS: timeoutS }, ...(part ? { object: part.id } : {}), bedMm: input.context.bedMm, nozzleMm: input.context.nozzleMm } };
  // --- API 1.16. Plugins run from inside this one: one deadline and one budget of calls for them all.
  const top = topNested(input.limits);
  const used = new Map<string, PluginCode>();
  if (input.plugins) {
    const plugins = input.plugins;
    calls.onPluginRun = (args) => runNestedInApp(args, calls, { recipes: input.recipes, engine, env, plugins, context: input.context, stack: [of.id], pins: of.pins ?? {}, limits: top.limits, deadline: top.deadline, ...(input.signal ? { signal: input.signal } : {}), used });
  }
  const out = await input.recipes.run(built.exe, start, calls.call, top.limits, input.signal, input.onProgress);
  // `done` builds what is still queued.
  if (out.ok && out.done && queue.holding) {
    const flushed = await queue.flushAll();
    const stop = flushed && !flushed.ok ? flushed.error : queue.stopped();
    if (stop) {
      out.ok = false;
      out.reason = stop;
    }
  }
  const notes = [...calls.notes, ...(out.notes ?? [])];
  const given = calls.given;
  const opened = calls.all.filter((row) => row.origin !== "given").map((row) => row.tree.key);
  const left = (next?: ModelTree): RunTrace => ({
    ...(given?.firstReserved != null ? { dropFrom: given.firstReserved, nextId: (next ?? given.tree).nextId } : {}),
    ...(opened.length ? { close: opened } : {}),
  });
  const refuse = async (reason: string, extra: { line?: number } = {}): Promise<Refused> => {
    await back();
    return { ok: false, reason, ...extra, notes, ...left(), ...(queue.replay ? { replay: queue.replay } : {}) };
  };
  // Strict is the default (7.4.0): a refused queued step this recipe never reads fails the run and
  // nothing is kept. `//! strict: false` in the stored source no longer opts out: the run is strict and
  // carries one note. A replay is built again one by one first; that run is judged on its own header.
  const queued = queue.replay ? null : strictQueueFailure(input.body, queue.unreported(), notes);
  if (queued) return refuse(queued);
  if (!out.ok || !out.done) return refuse(out.reason ?? "The plugin failed.", out.line !== undefined ? { line: out.line } : {});
  return { ok: true, calls, done: { ...out.done, object: partNamed(out.done.object, calls.own) }, given, startReply, notes, used, left, back, refuse };
}

/** Take an attempt out of the engine: the steps it added to `tree`, and the trees it opened. */
export async function takeOut(engine: AppEngine, tree: ModelTree | null, trace: RunTrace): Promise<void> {
  if (tree && trace.dropFrom !== undefined) await engine.tree(tree.key, tree.current, { call: "drop", key: tree.key, node: trace.dropFrom });
  for (const key of trace.close ?? []) await engine.open({ call: "close", key });
}
