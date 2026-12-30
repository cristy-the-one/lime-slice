/**
 * --- The Plugins panel's run (docs/plan-recipe-plugins.md D13, milestone 7). A plugin from the library or the project
 * runs fresh: on the part on screen from its shown step, or with no part when it makes its own, its calls answered by
 * the app (`./app-calls.ts`) as a rebuild's are. At `done` the run is stamped (D8) so the step can change later: on the
 * part's new branch, and on the root of every part it made, one run id shared by them all (as the MCP stamps them).
 * Preview shows those solids and takes the run back; Apply keeps them as one History row on the given part and one new
 * object per made part, all one undo step.
 */
import { readAssemblies, type Assembly } from "../assembly.ts";
import type { ModelTree, NodeId, PluginPins, PluginStamp } from "../model-tree.ts";
import { pinsOf, type PluginCode } from "./nested.ts";
import { type SolidView } from "../modeling/model-calls.ts";
import { markedRun, stampValue } from "../plugin-step.ts";
import { runSteps, type AppRecipePart, type RunPart } from "./app-calls.ts";
import { MAX_APP_RECIPE_PARTS } from "./host.ts";
import { namePackageAssembly } from "./package-assembly.ts";
import { replayNote, type QueueReplay } from "./queue.ts";
import { type RunInput, type RunTrace, takeOut, runOnce } from "./run-once.ts";

export interface PluginRunInput extends RunInput {
  /** The part on screen, when the run is given one: it starts on `tree.current`. Null runs with no part. */
  part: Omit<AppRecipePart, "solid"> | null;
  /** What the stamp names: the plugin, its version, its body's hash and recipe API level. */
  plugin: { id: string; version: number; sha256: string; api: string };
  /** --- API 1.16. The pins of the run this one repeats: the versions it ran from inside it before. */
  pins?: PluginPins;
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
  const { part } = input;
  await takeOut(input.engine, part?.tree ?? null, first);
  const nextId = first.nextId ?? part?.tree.nextId;
  const again = await runFreshOnce({ ...input, part: part && nextId !== undefined ? { ...part, tree: { ...part.tree, nextId: Math.max(nextId, part.tree.nextId) } } : part }, false);
  again.notes.unshift(replayNote(first.replay));
  return again;
}

async function runFreshOnce(input: PluginRunInput, silent: boolean): Promise<PluginRunOutcome & { replay?: QueueReplay }> {
  const { part } = input;
  const run = await runOnce(input, { ...input.plugin, pins: input.pins, given: part, shown: part && { key: part.tree.key, node: part.tree.current }, unshown: "The part could not be shown" }, silent);
  if (!run.ok) return run;
  const { calls, done, given, notes, used, refuse } = run;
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
  const target = parts.find((row) => row.id === done.object);
  if (!target) return refuse(`The plugin ended on ${done.object || "no part"}, not on ${parts.length === 1 ? parts[0]!.name : "a part it made or changed"}, so nothing was kept. Run it on the part it makes or changes.`);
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
  const builtAssemblies = namePackageAssembly(calls.assemblies, done, calls.source, calls.footprintName, input.env.assemblyNames);
  const assemblies = readAssemblies(builtAssemblies, made.map((row) => ({ id: row.id, modelPose: row.modelPose })));
  for (const row of made) if (assemblies.some((assembly) => assembly.members.some((member) => member.object === row.id))) row.posed = true;
  return { ok: true, tree: shown.tree, body: shown.body, solid: shown.solid, stamp: shown.stamp, ids: shown.ids, made: target.origin === "made" ? target : null, kept, others, notes, used: [...used.values()], assemblies, ...run.left() };
}
