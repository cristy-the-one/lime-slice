/**
 * --- The Plugins panel's run (docs/plan-recipe-plugins.md D13, milestone 7). A plugin from the library or the project
 * runs fresh: on the part on screen from its shown step, or with no part when it makes its own, its calls answered by
 * the app (`./app-calls.ts`) as a rebuild's are. At `done` the run is stamped (D8) so the step can change later: on the
 * part's new branch, and on the root of every part it made, one run id shared by them all (as the MCP stamps them).
 * Preview shows those solids and takes the run back; Apply keeps them as one History row on the given part and one new
 * object per made part, all one undo step.
 */
import { gotoRequest } from "../model-request.ts";
import { readAssemblies, type Assembly } from "../assembly.ts";
import type { ModelTree, NodeId, PluginPins, PluginStamp, PluginValue } from "../model-tree.ts";
import { runNestedInApp, topNested, type AppPluginSources } from "./app-nested.ts";
import { pinsOf, type PluginCode } from "./nested.ts";
import { plainModelError } from "../modeling/model-error.ts";
import { solidView, type SolidView } from "../modeling/model-calls.ts";
import { markedRun, stampValue } from "../plugin-step.ts";
import { AppRecipeCalls, runSteps, type AppEngine, type AppRecipePart, type AppRunEnv, type RunPart } from "./app-calls.ts";
import { DEFAULT_LIMITS, MAX_APP_RECIPE_PARTS, unreadKeys, type RecipeLimits } from "./host.ts";
import { carriedEnv, splitPluginData } from "./plugin-data.ts";
import { keepsOrigin } from "../modeling/placement.ts";
import type { RecipeRunner } from "./rebuild.ts";
import { namePackageAssembly } from "./package-assembly.ts";
import { strictQueueFailure } from "./strict.ts";

export interface PluginRunInput {
  /** The part on screen, when the run is given one: it starts on `tree.current`. Null runs with no part. */
  part: Omit<AppRecipePart, "solid"> | null;
  /** What the stamp names: the plugin, its version, its body's hash and recipe API level. */
  plugin: { id: string; version: number; sha256: string; api: string };
  body: string;
  /** Its ingredients, built after it (`inlineIngredients`). */
  suffix?: string;
  /** The values the run is given (the form's, where they differ from the defaults). */
  params: Record<string, PluginValue>;
  context: { bedMm: [number, number, number]; nozzleMm: number };
  recipes: RecipeRunner;
  engine: AppEngine;
  env: AppRunEnv;
  limits?: RecipeLimits;
  signal?: AbortSignal;
  onProgress?: (fraction: number, message: string) => void;
  runId: string;
  /** --- API 1.16. Where a `plugin_run` finds the plugins it runs; without it the run cannot run other plugins. */
  plugins?: AppPluginSources;
  /** --- API 1.16. The pins of the run this one repeats: the versions it ran from inside it before. */
  pins?: PluginPins;
}

/** What a run left in the engine, for the caller to take out: steps on the given part, and trees it opened. */
export interface RunTrace {
  dropFrom?: NodeId;
  nextId?: number;
  close?: string[];
}

/** At most this many parts one run keeps (made, and the given part): more is a count gone wrong, not a plate. */
export const MAX_RUN_PARTS = MAX_APP_RECIPE_PARTS;

/** One part a run kept: its tree with the run stamped, the engine's reply for its shown step, and its solid. */
export interface KeptPart {
  part: RunPart;
  tree: ModelTree;
  body: Record<string, unknown>;
  solid: SolidView;
  stamp: PluginStamp;
  /** The run's steps on it: a made part's whole path, the given part's steps after where it stood. */
  ids: NodeId[];
}

export type PluginRunOutcome =
  | ({
      ok: true;
      /** The part the run ended on (`done`): its tree with the run stamped, showing its last step. */
      tree: ModelTree;
      /** The engine's reply for that step: the solid to show. */
      body: Record<string, unknown>;
      solid: SolidView;
      stamp: PluginStamp;
      ids: NodeId[];
      /** The part the run ended on, when the run made it. */
      made: RunPart | null;
      /** Every part the run kept: the given part first when the run changed it, then each part it made, in order. */
      kept: KeptPart[];
      /** Other trees the kept steps name: a split's half, a split to print's pieces, a joined tool. */
      others: RunPart[];
      notes: string[];
      /** --- API 1.16. The plugins the run ran from inside it, with their code: the project keeps a copy of each. */
      used: PluginCode[];
      /**
       * --- Section 6 of docs/plan-plugin-recipes.md. The assemblies the run built of the parts it made, naming their ids:
       * the caller adds them with the parts, in the same undo step.
       */
      assemblies: Assembly[];
    } & RunTrace)
  | ({ ok: false; reason: string; line?: number; notes: string[] } & RunTrace);

/**
 * Build the plugin and run it. On a failure the engine shows the given part's step again. A queued boolean refused
 * after the plugin moved past it (docs/plan-native-recipes.md 7.1) takes that run out of the engine and runs it again
 * one by one, so the plugin sees the refusal at its own line.
 */
export async function runPluginFresh(input: PluginRunInput): Promise<PluginRunOutcome> {
  const first = await runFreshOnce(input, true);
  if (first.ok || !first.replay) return first;
  const { engine, part } = input;
  if (part && first.dropFrom !== undefined) await engine.tree(part.tree.key, part.tree.current, { call: "drop", key: part.tree.key, node: first.dropFrom });
  for (const key of first.close ?? []) await engine.open({ call: "close", key });
  const nextId = first.nextId ?? part?.tree.nextId;
  const again = await runFreshOnce({ ...input, part: part && nextId !== undefined ? { ...part, tree: { ...part.tree, nextId: Math.max(nextId, part.tree.nextId) } } : part }, false);
  again.notes.unshift(`Built one by one: the tool at line ${first.replay.line} was refused inside a queued boolean (${first.replay.reason}).`);
  return again;
}

async function runFreshOnce(input: PluginRunInput, silent: boolean): Promise<PluginRunOutcome & { replay?: { line: number; reason: string } }> {
  const { part, engine } = input;
  const chordMm = input.env.chordMm;
  // The host builds the code; the data a kept plugin carries answers `data {name}` after the step's own.
  const split = splitPluginData(input.body);
  if (split.problem) return { ok: false, reason: split.problem, notes: [] };
  const env = { ...carriedEnv(input.env, input.plugin.version, split.data), keepOrigin: keepsOrigin(input.plugin.api) };
  const built = await input.recipes.build(input.plugin.id, split.code, false, input.suffix ?? "");
  if (!built.ok || !built.exe) {
    const first = built.diagnostics[0];
    return { ok: false, reason: built.reason ?? (first ? `The plugin did not build: line ${first.line}: ${first.message}` : "The plugin did not build."), ...(first ? { line: first.line } : {}), notes: [] };
  }
  const from = part?.tree.current ?? null;
  const back = async () => {
    if (part && from !== null) await engine.tree(part.tree.key, from, gotoRequest(part.tree.key, from, chordMm));
  };
  let calls: AppRecipeCalls;
  if (part) {
    const startReply = await engine.tree(part.tree.key, from!, gotoRequest(part.tree.key, from!, chordMm));
    const startSolid = typeof startReply.error === "string" && startReply.error ? null : solidView(startReply);
    if (!startSolid) return { ok: false, reason: `The part could not be shown: ${typeof startReply.error === "string" ? plainModelError(startReply.error) : "the engine did not answer."}`, notes: [] };
    calls = new AppRecipeCalls({ ...part, solid: startSolid }, engine, env);
  } else calls = new AppRecipeCalls(null, engine, env);
  calls.params = input.params;
  calls.source = split.code;
  const queue = calls.useQueue(unreadKeys(built.unread), silent, (input.limits ?? DEFAULT_LIMITS).timeoutS, input.signal);
  const start = { params: input.params, context: { units: "mm", host: "app", nativeGeometry: true, limits: { maxParts: MAX_APP_RECIPE_PARTS, canAssemble: true, canCheckpoint: false, timeLimitS: (input.limits ?? DEFAULT_LIMITS).timeoutS }, ...(part ? { object: part.id } : {}), bedMm: input.context.bedMm, nozzleMm: input.context.nozzleMm } };
  // --- API 1.16. Plugins run from inside this one: one deadline and one budget of calls for them all.
  const top = topNested(input.limits);
  const used = new Map<string, PluginCode>();
  if (input.plugins) {
    const plugins = input.plugins;
    calls.onPluginRun = (args) => runNestedInApp(args, calls, { recipes: input.recipes, engine, env, plugins, context: input.context, stack: [input.plugin.id], pins: input.pins ?? {}, limits: top.limits, deadline: top.deadline, ...(input.signal ? { signal: input.signal } : {}), used });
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
  const trace: RunTrace = {
    ...(given?.firstReserved != null ? { dropFrom: given.firstReserved, nextId: given.tree.nextId } : {}),
    ...(opened.length ? { close: opened } : {}),
  };
  const refuse = async (reason: string, extra: { line?: number } = {}) => {
    await back();
    return { ok: false as const, reason, ...extra, notes, ...trace, ...(queue.replay ? { replay: queue.replay } : {}) };
  };
  // Strict is the default (7.4.0): a refused queued step this recipe never reads fails the run and
  // nothing is kept. `//! strict: false` in the stored source no longer opts out: the run is strict and
  // carries one note. A replay is built again one by one first; that run is judged on its own header.
  const queued = queue.replay ? null : strictQueueFailure(input.body, queue.unreported(), notes);
  if (queued) return refuse(queued);
  if (!out.ok || !out.done) return refuse(out.reason ?? "The plugin failed.", out.line !== undefined ? { line: out.line } : {});
  // --- Several parts (O4 as built in the window): every part the run made is kept, and the given part when the run
  // changed it, each stamped with the same run id and values and its own fingerprint, as the MCP stamps them.
  const made = calls.all.filter((row) => row.origin === "made" && !row.consumed);
  const changedGiven = !!given && runSteps(given).length > 0;
  const parts = [...(changedGiven ? [given!] : []), ...made];
  if (parts.length === 0) {
    if (given) return refuse(`The plugin changed nothing on ${given.name}. Check that ${given.name} is the kind of part this plugin works on (its description says what it needs), or change a value and run it again.`);
    return refuse("The plugin made no part. Change a value, then run it again.");
  }
  if (parts.length > MAX_RUN_PARTS) return refuse(`With these values the plugin makes ${parts.length} parts, more than the ${MAX_RUN_PARTS} one run may keep. Lower the count it makes, then run it again.`);
  const target = parts.find((row) => row.id === out.done!.object);
  if (!target) return refuse(`The plugin ended on ${out.done.object || "no part"}, not on ${parts.length === 1 ? parts[0]!.name : "a part it made or changed"}, so nothing was kept. Run it on the part it makes or changes.`);
  const unread = parts.find((row) => !row.solid);
  if (unread) return refuse(`The solid the plugin built for ${unread.name} could not be read. Run it again.`);
  const params = Object.fromEntries(Object.entries({ ...input.params, ...calls.picked }).filter(([, v]) => stampValue(v))) as PluginStamp["params"];
  const uses = pinsOf(used);
  const fields: Omit<PluginStamp, "fingerprint"> = { plugin: input.plugin.id, version: input.plugin.version, sha256: input.plugin.sha256, api: input.plugin.api, params, context: { bedMm: [...input.context.bedMm], nozzleMm: input.context.nozzleMm }, ...(uses ? { uses } : {}) };
  const kept: KeptPart[] = parts.map((row) => {
    const ids = runSteps(row);
    const stamp: PluginStamp = { ...fields, fingerprint: row.solid!.fingerprint ?? null };
    return { part: row, tree: markedRun(row.tree, ids, input.runId, stamp), body: row.body ?? {}, solid: row.solid!, stamp, ids };
  });
  const shown = kept[parts.indexOf(target)]!;
  const others = calls.all.filter((row) => !parts.includes(row) && row.origin !== "given" && (row.origin !== "made" || row.consumed));
  // --- Section 6. The assemblies the run built, against the parts it keeps (a part a join took leaves them), and every
  // member keeps the model pose the run gave it: the train stands as built.
  const builtAssemblies = namePackageAssembly(calls.assemblies, out.done, calls.source, calls.footprintName, env.assemblyNames);
  const assemblies = readAssemblies(builtAssemblies, made.map((row) => ({ id: row.id, modelPose: row.modelPose })));
  for (const row of made) if (assemblies.some((assembly) => assembly.members.some((member) => member.object === row.id))) row.posed = true;
  return { ok: true, tree: shown.tree, body: shown.body, solid: shown.solid, stamp: shown.stamp, ids: shown.ids, made: target.origin === "made" ? target : null, kept, others, notes, used: [...used.values()], assemblies, ...trace };
}
