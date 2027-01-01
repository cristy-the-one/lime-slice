/**
 * recipe_run: lust builds a recipe, each call it makes goes through the session as a plan step does, and the run is one transaction.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { lfOnly } from "../../src/values.ts";
import { isSlug, type PluginParam, type PluginTarget } from "../../src/plugin-file.ts";
import { randomUUID } from "node:crypto";
import { notClosedOf } from "../../src/modeling/step-guard.ts";
import { partNamed, placementOthers, placementRefusal, type RunParts, withPartsNamed } from "../../src/recipe/place-scope.ts";
import { plainModelError } from "../../src/modeling/model-error.ts";
import type { Mat3 } from "../../src/mesh-place.ts";
import { evaluateMember, type Fit, memberFields, memberPose, samePose } from "../../src/assembly.ts";
import { applyPose, copyPose, IDENTITY_POSE, posedBounds, relativePose, seatLift, thenPose } from "../../src/model-space.ts";
import { closeCracks, edgeReport } from "../../src/mesh-check.ts";
import { meshVolume } from "../../src/interference.ts";
import { formatMm } from "../../src/model-plane.ts";
import { editRequest } from "../../src/model-request.ts";
import { solidView } from "./sheet.ts";
import { childrenOf, dropped, pathTo, withNode, type ModelOp, type ModelTree, type NodeId, type PluginStamp } from "../../src/model-tree.ts";
import { nodeHandle } from "../../src/modeling/model-calls.ts";
import { replayedTree, replayOps } from "../../src/recipe/rebuild.ts";
import { markedRun, runEndingAt, runsOnPath, sameFingerprint, sameValues, stampValue, type StampedRun } from "../../src/plugin-step.ts";
import { partNames, runSiblings } from "../../src/plugin-parts.ts";
import { answerPick } from "../../src/recipe/picks.ts";
import { answerTextOutline } from "../../src/recipe/text-outline.ts";
import { fontById, isPenFont, isUserFont } from "../../src/modeling/text-fonts.ts";
import { apiLevel, bodyHash, olderVersions, parsePlugin, pluginsDir, readExtra, readPlugin, type PluginFile } from "../plugins.ts";
import { splitPluginData } from "../../src/recipe/plugin-data.ts";
import { apiVerdict, type ApiLevel, type ApiRefusalCode } from "../../src/recipe/api-level.ts";
import { declaredApi, keepsOrigin, newOriginRefusal, ORIGIN_REFUSAL_RECIPE, ORIGIN_RETIRED_AT } from "../../src/modeling/placement.ts";
import { fixedReply } from "../line-diff.ts";
import { lineMap, lineText, locate, resolveIngredients, type KeptIngredient } from "../ingredients.ts";
import { presetProblem, readPreset } from "../nuggets.ts";
import { queueSummary, RecipeQueue, replayNote, typedFrameOf, type QueuedOp, type QueueReplay } from "../../src/recipe/queue.ts";
import { anyProvenance, estimatedSentence, paramRows } from "../../src/recipe/provenance.ts";
import { hasStrictFalse, STRICT_FALSE_REMOVED_NOTE, unreadQueuedReason } from "../../src/recipe/strict.ts";
import type { Resolved } from "../../src/recipe/ingredients.ts";
import { builtText, onlySays, unreadKeys } from "../../src/recipe/host.ts";
import { budgetOf } from "./plugin.ts";
import { callsNear, DEFAULT_LIMITS, RecipeHost, recipeCrateDir, recipeDataFile, recipeDataMissing, recipeSourceFile, type RecipeCallSite, type RecipeData, type RecipeReply } from "../recipe.ts";
import type { RecipeLimits } from "../../src/recipe/host.ts";
import { CHORD, type CallMeta, type PlateObject, type PluginRebuild, type RustRecipe, shownName, type ToolHandler, UNKNOWN_OBJECT, looksOf, sameLook, type Looks } from "./shared.ts";
import type { Session } from "../session.ts";
import { nestedLimits, nestedRefusal, nestedResult, nestingRefusal, pickPluginCode, pinsOf, readPluginRun, type PluginCode } from "../../src/recipe/nested.ts";
import type { PluginPins } from "../../src/model-tree.ts";
import { namePackageAssembly } from "../../src/recipe/package-assembly.ts";
import { lostLoops, lostLoopsSentence, rerunAssemblies } from "../../src/recipe/rerun-assembly.ts";
import { SESSION_URL } from "../session-url.ts";
import { NEXT, refuse } from "../refusals.ts";
import { checkpointJson, checkpointSignature, CHECKPOINT_MAX_BYTES, type CheckpointEvent, type RecipeCheckpoint } from "../recipe-checkpoint.ts";
import { autosavePath } from "../autosave.ts";
import { readFile } from "node:fs/promises";
import { environmentOf, proofData, proofText, startContext, type RunProof } from "./run-proof.ts";
import { recipeFootprint, type RunFootprint } from "./kicad.ts";
import { optionalFootprint } from "../../src/plugins/kicad-parts.ts";
import { FOOTPRINT_NONE, footprintChanged, type FootprintsRead } from "../../src/recipe/footprint.ts";
import { addSink, ensureMeshes, kernelRow, newSink, newTap, skipsMesh, splitOf, type KernelSink, openedBy } from "./mesh-end.ts";
import { roundTo } from "../../src/values.ts";

/** Runs of recipes since this process began, whichever session started them: they share one kernel, which keeps the steps of the last ones. */
let recipeRuns = 0;

/**
 * recipe_run: lust builds the recipe in a warm slot (applying its safe fixes), then runs it with each call it makes
 * going through runCall as a plan step does. The run is one transaction: a refusal the recipe does not handle, a
 * panic, a limit, a cancel, or dry mode takes back every object it made and every step it added; an apply that
 * reaches done commits what it touched, and each part it changed gets its steps as one undo step.
 */
/**
 * recipe_run {query}: lust's answer about one position of the recipe (`lust query`, lust 0.3.0; `RecipeHost.query`).
 * `query` is `type <line>:<col>` or `def <line>:<col>`, a line and byte column of the recipe as the caller wrote it,
 * as diagnostics give them. The reply is small: `{type, of}` (the type, and the text lust took at the position), or
 * `{def: {of, line, col, text}}` (what is defined, where, and its line), with `ingredient` when it is in one and
 * `in: "lime-recipe"` when it is in the crate.
 */
async function recipeQuery(host: RecipeHost, name: string, source: string, resolved: Resolved, query: string, major: number | undefined): Promise<Record<string, unknown>> {
  const asked = /^(type|def)\s+(\d+):(\d+)$/.exec(query.trim());
  if (!asked) return refuse("bad-argument", 'query reads "type 12:9" or "def 12:9": the type of the expression, or where the name is defined, at that line and column of the recipe (1-based, a column as diagnostics give it).');
  const [line, col] = [Number(asked[2]), Number(asked[3])];
  const lines = (source.endsWith("\n") ? source.slice(0, -1) : source).split("\n").length;
  if (line < 1 || line > lines || col < 1) return refuse("recipe-query", `${line}:${col} is not a position in the recipe, which has ${lines} lines.`);
  const answer = await host.query(name, source, asked[1] as "type" | "def", line, col, resolved.suffix, major);
  if (!answer.ok) return refuse("recipe-query", answer.reason);
  if (answer.kind === "type") return { ok: true, type: answer.type, of: answer.of };
  if (answer.where === "crate") return { ok: true, def: { of: answer.of, in: "lime-recipe", line: answer.line, text: answer.text } };
  const at = locate(lineMap(source, resolved), answer.line);
  return { ok: true, def: { of: answer.of, ...(at.ingredient ? { ingredient: at.ingredient, line: at.line } : { line: at.line, col: answer.col }), text: answer.text } };
}

/** The longest rewrite a diagnostic shows as lines; a longer one is applied by autofix:"all" and read from the fixed text. */
const REWRITE_MAX_CHARS = 800;

/** --- docs/plan-native-recipes.md 7.1. Set on a run built again one by one after a queued boolean was refused late. */
const QUEUE_REPLAY = "__queueReplay";

/**
 * --- API 1.16 (docs/plan-plugin-recipes.md). Set on a plugin run from inside another recipe (`plugin_run`): the runs
 * around it, outermost first, the pins of the outermost run's record, the one deadline and call budget of the whole
 * tree, and the code picked to run. Such a run builds, runs and takes itself back on a failure as any run does, but
 * keeps nothing: its parts go back to the recipe that ran it, which commits or takes back the whole.
 */
const NESTED = "__nested";
interface NestedFrame {
  stack: string[];
  pins: PluginPins;
  deadline: number;
  spent: { calls: number };
  code: PluginCode;
}

interface HandEdit {
  object: string;
  name: string;
  kind: "step" | "branch";
  node: string;
  label: string;
}

/** Steps after a multi-part run, and branches off its shown path: a rerun that replaces the parts would drop them. */
function handEditsOn(obj: { id: string; name: string; tree?: ModelTree | null }, runId: string): HandEdit[] {
  const tree = obj.tree;
  if (!tree) return [];
  const run = runsOnPath(tree).find((row) => row.id === runId);
  if (!run) return [];
  const runIds = new Set(run.ids);
  const path = pathTo(tree, tree.current);
  const onPath = new Set(path);
  const out: HandEdit[] = [];
  const at = path.indexOf(run.last);
  if (at >= 0) {
    for (const id of path.slice(at + 1)) {
      if (runIds.has(id)) continue;
      const node = tree.nodes.get(id);
      if (!node) continue;
      out.push({ object: obj.id, name: obj.name, kind: "step", node: nodeHandle(id), label: node.label });
    }
  }
  for (const id of onPath) {
    for (const kid of childrenOf(tree, id)) {
      if (onPath.has(kid) || runIds.has(kid)) continue;
      const node = tree.nodes.get(kid);
      if (!node) continue;
      out.push({ object: obj.id, name: obj.name, kind: "branch", node: nodeHandle(kid), label: node.label });
    }
  }
  return out;
}

/** I22. Each new part with the old one whose handle it takes: the first of its name not yet taken. */
function pairedParts(made: readonly (PlateObject | null | undefined)[], old: readonly (PlateObject | null | undefined)[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const part of made) {
    const match = part && old.find((row) => row && !used.has(row.id) && row.name === part.name);
    if (!part || !match) continue;
    used.add(match.id);
    out.set(part.id, match.id);
  }
  return out;
}

/** Whether `made`, a part a run just made, has the steps run `runId` had made on `old`: the same root, ops and solids. */
function sameRun(old: ModelTree | null | undefined, runId: string, made: ModelTree | null | undefined): boolean {
  const run = old ? runsOnPath(old).find((row) => row.id === runId) : undefined;
  // A part read from a STEP file is not compared: it counts as another.
  if (!old || !made || !run || run.before !== null || old.root.kind === "step" || made.root.kind === "step") return false;
  const path = pathTo(made, made.current);
  const text = (tree: ModelTree, id: NodeId) => JSON.stringify([tree.nodes.get(id)?.op ?? null, id === 0 ? tree.root : null]);
  return path.length === run.ids.length && run.ids.every((id, i) => {
    const [before, now] = [old.nodes.get(id)?.fingerprint ?? null, made.nodes.get(path[i]!)?.fingerprint ?? null];
    return text(old, id) === text(made, path[i]!) && (before === null ? now === null : sameFingerprint(before, now));
  });
}

/** The line a queued refusal belongs on: the one refused tool when the replay names it, else the queue's guess. */
function refusedAt(guess: number, reason: string, refused: { line: number; reason: string }[]): number {
  const same = refused.filter((row) => row.reason === reason);
  if (same.length === 1) return same[0]!.line;
  if (same.some((row) => row.line === guess)) return guess;
  if (refused.length === 1) return refused[0]!.line;
  return guess;
}

/** A refusal that left a piece out of the part: a fuse standing apart from it, or only touching it. */
const PIECE_LEFT_OUT = /would add a (separate (body|piece)|body that only touches)/;

/**
 * The fuses refused earlier on part `id` for leaving a piece out (`PIECE_LEFT_OUT`), as the sentence that leads a failed
 * commit, or empty. Such a fuse is refused in its place; a run that does not read its reply goes on without the piece,
 * and the commit may then fail on faces that piece was to cover, its own sentence naming only those. The host cannot
 * tell a recipe that ignored the refusal from one that fell back on another step (lust marks `let _ =`, `.is_err()`
 * and a `match` alike as unread), so the lead names them as a possibility, never as the cause.
 */
export function skippedOn(refused: readonly { id: number; tool: string; line: number; reason: string }[], on: ReadonlyMap<number, string | null>, id: string, who = id): string {
  const rows = refused.filter((row) => (row.tool === "model_apply" || row.tool === "model_apply_batch") && on.get(row.id) === id && PIECE_LEFT_OUT.test(row.reason));
  if (!rows.length) return "";
  const listed = rows.slice(0, 3).map((row) => `line ${row.line} ${row.tool} (${row.reason.replace(/\.$/, "")})`).join("; ");
  const more = rows.length > 3 ? `, and ${rows.length - 3} more in refused` : "";
  return `${rows.length === 1 ? "This step was" : "These steps were"} refused earlier on ${who}, so ${rows.length === 1 ? "its piece is" : "their pieces are"} not in it: ${listed}${more}. Unless the recipe built ${rows.length === 1 ? "that piece" : "those pieces"} another way, a piece left out can leave the faces it was to cover open. `;
}

/**
 * A mesh part's box in model space, as it stands on its seat at its model pose, and the volume it encloses there (a
 * scaled pose scales it); null for no mesh. A mesh that does not close encloses no volume: `open` gives its open edges
 * instead, as model_check counts them.
 */
function meshBox(part: PlateObject): { bounds: { min: number[]; max: number[] }; volumeMm3?: number; open?: number } | null {
  if (part.source.length < 9) return null;
  const pose = thenPose(seatLift(part.seatMm), part.modelPose);
  const placed = new Float32Array(part.source.length);
  for (let i = 0; i + 2 < part.source.length; i += 3) placed.set(applyPose(pose, [part.source[i]!, part.source[i + 1]!, part.source[i + 2]!]), i);
  const box = posedBounds(placed, IDENTITY_POSE);
  if (!box) return null;
  const edges = edgeReport(closeCracks(placed), 0);
  const open = edges.open + edges.nonManifold;
  return { bounds: { min: box.min.map((v: number) => roundTo(v, 4)), max: box.max.map((v: number) => roundTo(v, 4)) }, ...(open > 0 ? { open } : { volumeMm3: roundTo(meshVolume(placed), 4) }) };
}

export { budgetOf } from "./plugin.ts";

/** The run's seconds: an explicit timeoutS, else a valid `//! budget:` line, else 30. */
export function timeoutSOf(source: string, asked: unknown): number {
  if (typeof asked === "number") return asked;
  const budget = budgetOf(source);
  if (budget && "seconds" in budget) return budget.seconds;
  return DEFAULT_LIMITS.timeoutS;
}

async function recipeRun(this: Session, input: Record<string, unknown>, meta?: CallMeta): Promise<Record<string, unknown>> {
  const nested = input[NESTED] as NestedFrame | undefined;
  const requested = typeof input.name === "string" ? input.name.replace(/[^A-Za-z0-9_-]/g, "_") : typeof input.plugin === "string" ? input.plugin : "";
  const saved = requested && !nested && this.objects.length === 0 ? this.previousAutosave?.checkpoints?.[requested] : undefined;
  // --- A question to lust about one position (`query`): nothing is built, run or restored for it.
  const asking = input.query !== undefined;
  if (asking && (input.mode === "apply" || input.mode === "dry")) return refuse("conflicting-arguments", "query asks lust about a position of the recipe and runs nothing; leave mode out.");
  if (saved && input.mode !== "check" && input.mode !== "dry" && !asking) {
    const restored = await this.projectOpen(this.previousAutosave!.path);
    if (restored.ok !== true) return refuse("recipe-failed", `The checkpoint's autosave could not be opened: ${String(restored.reason ?? "unknown error")}`);
  }
  const pending = requested && !nested ? this.recipeCheckpoints.get(requested) : undefined;
  if (pending && input.source === undefined && input.path === undefined && input.plugin === undefined && input.object === undefined) input = { ...input, source: pending.source };
  if (!this.recipeHost) this.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  const host = this.recipeHost;
  const ready = host.available();
  if (!ready.ok) return refuse("recipe-unavailable", ready.reason);
  const mode = asking ? "check" : input.mode === "check" || input.mode === "dry" ? input.mode : "apply";
  let handEdits: HandEdit[] = [];
  let reusedWarning: string | undefined;
  // --- I23. A partial run stops after this many applied ops; it is always taken back.
  const maxSteps = typeof input.maxSteps === "number" ? input.maxSteps : undefined;
  if (maxSteps !== undefined && mode !== "dry") return refuse("conflicting-arguments", "maxSteps is for mode:\"dry\": a run stopped part way is always taken back.");
  // --- R-A. The source from a .rs file in the workspace, so an edit and rerun sends only the path.
  if (typeof input.path === "string" && typeof input.source === "string") return refuse("conflicting-arguments", "Pass source or path, not both.");
  // --- Plugins (D14): a library plugin by id, built against this API level, under its id as the recipe name.
  let plugin: { id: string; version: number; sha256: string; title: string; target: PluginTarget; api: string; note?: string } | null = null;
  let pluginBody: string | null = null;
  let presetParams: Record<string, unknown> = {};
  if (typeof input.plugin === "string" && (typeof input.source === "string" || typeof input.path === "string")) return refuse("conflicting-arguments", "Pass plugin, source, or path: one of them.");
  // --- Plugin steps (D8). recipe_run {plugin, object} on a part whose history holds a stamped run of that plugin, or
  // {object} alone on a part a kept run changed, rebuilds that run with the code the stamp names (D9: the project's
  // copy, else the library's file of that hash, else the draft): from the step before it, the given values over the
  // stamped ones, the steps after it replayed, as one undo step. A run that made the part (stamped on the root) makes
  // it again as a new tree for the same object.
  const stepTarget = typeof input.object === "string" && typeof input.source !== "string" && typeof input.path !== "string" ? this.find(input.object) : undefined;
  let rebuild: PluginRebuild | null = null;
  const stepNotes: string[] = [];
  if (stepTarget?.tree && mode !== "check") {
    const wanted = typeof input.plugin === "string" ? input.plugin : undefined;
    const runs = runsOnPath(stepTarget.tree).filter((row) => row.stamp);
    const pick = wanted !== undefined
      ? [...runs].reverse().find((row) => row.stamp!.plugin === wanted)
      : stepTarget.rustRecipe ? runs.find((row) => row.before === null) : runs.at(-1);
    if (pick?.stamp) {
      const stamp = pick.stamp;
      if (input.preset !== undefined) return refuse("conflicting-arguments", "A preset starts a new run. To change this plugin step, pass params; its other values stay as stamped.");
      // A part a draft made reruns from its own entry even when the stamp's code is missing (#527's rerun).
      const looked = this.stampSource(stamp);
      if ("reason" in looked && (wanted !== undefined || pick.before !== null)) return refuse(looked.code ?? "recipe-source", looked.reason);
      const found = "reason" in looked ? { body: "", notes: [] as string[], title: undefined, target: undefined, api: undefined, ingredients: undefined } : looked;
      stepNotes.push(...found.notes);
      const tree = stepTarget.tree;
      const shown = pathTo(tree, tree.current);
      rebuild = { obj: stepTarget, run: pick, stamp, from: tree.current, later: shown.slice(shown.indexOf(pick.last) + 1) };
      if (stamp.version > 0) {
        plugin = { id: stamp.plugin, version: stamp.version, sha256: stamp.sha256, title: found.title ?? stamp.plugin, target: found.target ?? "either", api: found.api ?? stamp.api };
        pluginBody = found.body;
      } else if (pick.before !== null) pluginBody = found.body;
      if (found.ingredients) rebuild.ingredients = found.ingredients;
      const printer = this.printer();
      const bed: [number, number, number] = [printer.bedX, printer.bedY, printer.bedZ];
      if (stamp.context.nozzleMm !== this.library.nozzleMm) stepNotes.push(`Built for a ${formatMm(stamp.context.nozzleMm)} mm nozzle; this rebuild uses ${formatMm(this.library.nozzleMm)} mm.`);
      if (stamp.context.bedMm.some((v, i) => v !== bed[i])) stepNotes.push(`Built for a ${stamp.context.bedMm.map(formatMm).join(" × ")} mm bed; this rebuild uses ${bed.map(formatMm).join(" × ")} mm.`);
      // --- One run, several parts (O4 as built): they change together, by the rerun of the entry that made them all,
      // which replaces each in turn. A set the entry does not hold (the window made it, or the run changed a given
      // part too), or one with steps after the run, which that rerun would drop, is refused with the way round.
      const siblings = runSiblings(this.objects.map((obj) => ({ id: obj.id, tree: obj.tree ?? undefined })), pick.id, stepTarget.id);
      if (siblings.length > 0) {
        const entry = stepTarget.rustRecipe ? this.rustRecipes.get(stepTarget.rustRecipe) : undefined;
        const together = pick.before === null && !!entry && siblings.every((id) => entry.objects.includes(id));
        const names = partNames(siblings.map((id) => this.find(id)?.name ?? id));
        if (!together) return refuse("rebuild-refused", `${stamp.plugin} made this part in one run with ${names}, and only a set this session made can change its values together, so nothing changed. Run the plugin again (recipe_run {plugin, params}) to make a new set, then remove the old parts with object_remove.`);
        // A part the run builds as it was keeps them; whether one is lost is known once the run has built its parts.
        handEdits = [stepTarget, ...siblings.map((id) => this.find(id))].flatMap((obj) => (obj?.tree ? handEditsOn(obj, pick.id) : []));
      }
      if (pick.before !== null && rebuild.later.some((id) => tree.nodes.get(id)?.op?.kind === "partition")) {
        return refuse("rebuild-refused", "A split to print follows this plugin step, and a rebuild cannot cut its pieces again. Undo to before the split, rebuild, then split again.");
      }
    }
  }
  if (typeof input.plugin === "string" && !rebuild) {
    if (input.plugin.startsWith("draft:")) return refuse("conflicting-arguments", `A draft runs again from its object (recipe_run {object, params}), or keep it first: nugget {action:"save", kind:"plugin", from:"${input.plugin.slice(6)}", title, description}.`);
    // A nested run runs the code its caller picked (`pickPluginCode`): the pinned version, or the library's.
    const got = nested ? fileOf(nested.code.text) : await this.pluginFile(input.plugin);
    if ("reason" in got) return refuse("recipe-source", got.reason);
    const h = got.file.header;
    if (h.kind === "animation") return refuse("bad-argument", `"${h.plugin}" is an animation. Use pose_animate with an assembly member.`);
    // --- D12. A plugin of a newer API than this app's crate of its major, or of a major it no longer ships, is refused
    // before anything is built: a lust error about a missing function would read like the plugin's fault.
    const verdict = apiVerdict(h.api, this.crateLevels());
    if (!verdict.ok) return refuse(verdict.code, verdict.reason);
    if (h.target === "object" && typeof input.object !== "string") return refuse("missing-argument", `${h.title} needs a part: pass object, the part to run it on.`);
    plugin = { id: h.plugin, version: h.version, sha256: got.file.sha256, title: h.title, target: h.target, api: h.api, ...(got.note ? { note: got.note } : {}) };
    pluginBody = got.file.body;
    // --- I14. A preset's values under the given params, checked against the plugin's ranges again at use.
    if (typeof input.preset === "string") {
      const name = input.preset.includes("/") ? input.preset.split("/")[1]! : input.preset;
      const row = readPreset(h.plugin, name);
      if (!row) return refuse("preset-not-found", `No preset ${h.plugin}/${name}.${this.presetNames(h.plugin)}`);
      const problem = presetProblem(h.plugin, row.params, h.params);
      if (problem) return refuse("preset-invalid", `The preset ${h.plugin}/${name} no longer fits this version of the plugin: ${problem}`);
      presetParams = row.params;
    }
  } else if (input.preset !== undefined && !rebuild) return refuse("conflicting-arguments", "A preset runs with its plugin: recipe_run {plugin, preset}.");
  if (input.keep !== undefined && mode !== "apply") return refuse("conflicting-arguments", "keep keeps an apply that reached done; a check or dry run is never kept.");
  if (input.keep !== undefined && rebuild) return refuse("conflicting-arguments", "keep keeps a new run; a rebuild of a plugin step runs the code the step already names.");
  const file = typeof input.path === "string" ? recipeSourceFile(input.path) : null;
  if (file && "reason" in file) return refuse("recipe-source", file.reason);
  const framed = pluginBody ?? (file ? file.text : typeof input.source === "string" ? input.source : null);
  // --- Plugin data. A kept plugin's body carries the recipe data its run read after its code: the host builds the
  // code, and the data answers `data {name}` after the step's own kept data and before the workspace's files.
  const split = framed === null ? null : splitPluginData(framed);
  if (split?.problem) return refuse("plugin-invalid", split.problem);
  const typed = split ? split.code : null;
  const carried: Record<string, RecipeData> = { ...(input.discardCheckpoint === true ? {} : pending?.carried ?? {}), ...(split?.data ?? {}) };
  // --- A rerun: no source, and an object a recipe_run made. Its stored source runs again with the stored
  // parameters under the new ones.
  let rerun: { name: string; stored: RustRecipe } | null = null;
  if (typed === null) {
    const key = typeof input.object === "string" ? this.find(input.object)?.rustRecipe : undefined;
    const stored = key ? this.rustRecipes.get(key) : undefined;
    if (!key || !stored) return refuse("missing-argument", "Pass source or path, or the object of an earlier recipe_run to run its recipe again.");
    rerun = { name: key, stored };
  }
  const given = plugin ? plugin.id : rebuild ? rebuild.stamp.plugin : typeof input.name === "string" ? input.name : file ? file.stem : "recipe";
  const name = rerun ? rerun.name : given.replace(/[^A-Za-z0-9_-]/g, "_");
  // --- I22. New source for an object an earlier run of this name made: the run makes the part again and replaces
  // that run's objects, as a rerun does. Any other object is a part for the recipe to work on.
  const branchRebuild = rebuild !== null && rebuild.run.before !== null;
  const madeBy = typeof input.object === "string" && !rerun && !branchRebuild ? this.find(input.object)?.rustRecipe : undefined;
  // An earlier part kept under `<name>@<object>` (a run of the same name without object) is that name's too.
  const sameName = madeBy !== undefined && (madeBy === name || madeBy.startsWith(`${name}@`)) && this.rustRecipes.has(madeBy);
  // A rebuild of the run that made the part replaces that part, whatever name the plugin now has.
  const madeKey = rebuild && !branchRebuild ? rebuild.obj.rustRecipe : undefined;
  const rootRebuild = madeKey !== undefined && this.rustRecipes.has(madeKey) ? { name: madeKey, stored: this.rustRecipes.get(madeKey)! } : null;
  const replacing = rerun ?? rootRebuild ?? (sameName ? { name: madeBy!, stored: this.rustRecipes.get(madeBy!)! } : null);
  /** The entry the run is kept under: the one it replaces, else its name. */
  const key = replacing?.name ?? name;
  const source = rerun ? rerun.stored.source : lfOnly(typed!);
  // Strict is the default from 7.4.0 (docs/plan-agent-ergonomics.md decision 1). A refused queued step the recipe never
  // reads fails the run. `//! strict: false` was removed after 7.5.1: the run is strict and carries one note.
  const strictFalse = hasStrictFalse(source);
  const params = { ...(replacing?.stored.params ?? {}), ...(rebuild?.stamp.params ?? {}), ...presetParams, ...(input.params && typeof input.params === "object" ? (input.params as Record<string, unknown>) : {}) };
  if (typeof input.object === "string" && input.params === undefined) {
    const fromRun = { ...(replacing?.stored.params ?? {}), ...(rebuild?.stamp.params ?? {}) };
    const names = Object.keys(fromRun);
    if (names.length) reusedWarning = `Reused ${names.join(", ")} from run ${replacing?.name ?? rebuild?.stamp.plugin ?? "the last run"}.`;
  }
  if (mode === "apply" && input.discardCheckpoint === true && this.recipeCheckpoints.has(name)) {
    const discarded = this.recipeCheckpoints.get(name)!;
    this.recipeCheckpoints.delete(name);
    this.autosaveDirty = true;
    this.flushAutosave(undefined, true);
    await this.autosaveSettled();
    let removed = false;
    try {
      const wire = JSON.parse(await readFile(autosavePath()!, "utf8")) as { mcpRecipeCheckpoints?: Record<string, unknown> };
      removed = !wire.mcpRecipeCheckpoints?.[name];
    } catch { /* A failed autosave cannot make discarding durable. */ }
    if (!removed) {
      this.recipeCheckpoints.set(name, discarded);
      return refuse("recipe-failed", "The checkpoint could not be discarded from the autosave. Check that the workspace is writable and try again.");
    }
    if (this.previousAutosave?.checkpoints) delete this.previousAutosave.checkpoints[name];
  }
  const checkpoint = mode === "apply" && !nested ? this.recipeCheckpoints.get(name) : undefined;
  // --- I10. The ingredients the source imports, from the library (a rerun: the copies its last apply built), built
  // after the recipe as inline modules, the same text under lust and rustc.
  const resolved = resolveIngredients(source, { kept: checkpoint?.ingredients ?? replacing?.stored.ingredients ?? rebuild?.ingredients, preferKept: !!checkpoint || !!rerun || !!rebuild });
  if ("reason" in resolved) return refuse("recipe-source", resolved.reason);
  const usedIngredients = Object.values(resolved.used);
  // --- D12. A plugin builds against the crate of the API major it records, in that major's slots; anything else (a
  // draft, a source, a path) against the current crate.
  const major = plugin ? (apiLevel(plugin.api)?.[0] ?? undefined) : undefined;
  if (asking) return recipeQuery(host, name, source, resolved, String(input.query), major);
  this.noteStage(`building recipe ${name}`, 0);
  // autofix: true (the default) applies lust's safe edits; "all" also the rewrites it carries for rejects, each of
  // which changes something a program can observe, so the reply names them (`rewrote`) beside the fixed text.
  const built = await host.build(name, source, input.autofix === "all" ? "all" : input.autofix !== false, resolved.suffix, undefined, major);
  if (meta?.signal?.aborted) return refuse("cancelled", "The recipe was cancelled while building; nothing changed.");
  const map = lineMap(built.source, resolved);
  const fixed = built.source !== source ? { ...fixedReply(source, built.source, built.fixRounds, input.full === true), ...(built.rewrote?.length ? { rewrote: built.rewrote } : {}) } : {};
  // A reject that carries a rewrite shows the lines it would become, when they are short enough to read in a reply.
  const diagnostics = built.diagnostics.map((d) => ({ code: d.code, ...locate(map, d.line), col: d.col, message: d.message, ...(d.fix ? { fix: d.fix } : {}), ...(d.inCrate ? { inCrate: true } : {}), ...(d.rewrite && d.rewrite.with.join("").length <= REWRITE_MAX_CHARS ? { rewrite: d.rewrite } : {}) }));
  if (!built.ok || !built.exe) {
    const rewrites = built.diagnostics.some((d) => d.rewrite) ? ' Where a diagnostic has rewrite, put its with in place of that many lines from its line, or pass autofix:"all" to have lust\'s rewrites applied.' : "";
    return { ok: false, code: "recipe-compile", reason: built.reason ?? `The recipe did not build. Fix the diagnostics and call recipe_run again.${rewrites}`, diagnostics, ...fixed, buildMs: built.ms, next: NEXT.fix };
  }
  const buildHash = bodyHash(`${built.source}\n${resolved.suffix}`);
  const environmentHash = environmentOf(this);
  // The parts on the plate beside the one the run is given, when it begins (run-proof.ts).
  const plateOthers = this.objects.filter((row) => row.id !== input.object).length;
  if (checkpoint) {
    if (checkpoint.buildHash !== buildHash || checkpointJson(checkpoint.params) !== checkpointJson(params) || input.object !== undefined || replacing || rebuild) return refuse("recipe-failed", "The saved checkpoint belongs to different source, ingredients, parameters, or a different target. Use the original run's values, or pass discardCheckpoint:true to start a new run and leave the saved parts on the plate.");
    if (checkpoint.environmentHash !== environmentHash) return refuse("recipe-failed", "The printer, settings, or project parameters changed since the checkpoint. Restore them, or pass discardCheckpoint:true to start a new run.");
    const changed = checkpoint.objects.find((row) => { const obj = this.find(row.id); return !obj || checkpointSignature(obj) !== row.signature; });
    if (changed || checkpointJson(this.liveAssemblies()) !== checkpointJson(checkpoint.assemblies)) return refuse("recipe-failed", `The checkpoint's ${changed ? `part ${changed.id}` : "assembly"} changed after it was saved. Restore it, or pass discardCheckpoint:true to start a new run.`);
  }
  if (mode === "check") return { ok: true, built: true, ...(diagnostics.length ? { diagnostics } : {}), ...fixed, buildMs: built.ms };

  // A rerun's or replace's object names the recipe, not a part for it to change.
  const objectArg = typeof input.object === "string" && !replacing ? input.object : undefined;
  if (objectArg !== undefined && !this.find(objectArg)) return refuse("no-object", UNKNOWN_OBJECT, undefined, NEXT.plate);
  // --- API 1.2. A face index names a face of the part as shown now, as faces_find lists it; a rebuild starts from an
  // earlier step whose faces are numbered otherwise, so the pick reads the index on this solid.
  const shownSolid = objectArg !== undefined ? this.find(objectArg)?.solid ?? null : null;
  // --- Plugin steps (D8). A rebuild runs on the part as it stood before the run: a new branch from there.
  if (rebuild && branchRebuild) {
    const back = await this.gotoNode(rebuild.obj, rebuild.run.before!);
    if (back.ok === false) return refuse("build-failed", `The step before the plugin's run could not be shown: ${String(back.reason ?? "the engine refused it.")}`);
  }
  const created: string[] = checkpoint ? checkpoint.objects.map((row) => row.id) : [];
  /** Print and assembly poses are independent; a replace preserves each unless the run set it. */
  const placed = new Set<string>(checkpoint?.placed ?? []);
  const modelPlaced = new Set<string>(checkpoint?.modelPlaced ?? []);
  /** Parts that were on the plate before the run, with the step each stood at. */
  const touched = new Map<string, number | null>();
  const notes: string[] = [...(checkpoint?.notes ?? [])];
  // One note for the run, not one per dropped step. A resumed run already carried it in the checkpoint.
  if (strictFalse && !notes.includes(STRICT_FALSE_REMOVED_NOTE)) notes.push(STRICT_FALSE_REMOVED_NOTE);
  const warnings: (string | { line: number; tool: string; reason: string })[] = [];
  if (reusedWarning) warnings.push(reusedWarning);
  /** --- R-A. Recipe data the run read, by name: kept with the recipe so a rerun builds the same elsewhere. */
  const dataUsed = new Map<string, RecipeData>(Object.entries(checkpoint?.data ?? {}) as [string, RecipeData][]);
  /**
   * New source run under a library plugin's id (an edit of that plugin, to keep as its next version): the data the
   * library's file carries, when the workspace lacks the file. Read once, on the first miss.
   */
  let libraryCarried: Record<string, RecipeData> | null = null;
  const libraryData = (wanted: string): RecipeData | undefined => {
    if (plugin || rebuild || rerun || !isSlug(given)) return undefined;
    if (libraryCarried === null) {
      const found = readPlugin(given, pluginsDir());
      libraryCarried = found && !("reason" in found) ? splitPluginData(found.body).data : {};
    }
    return libraryCarried[wanted];
  };
  /**
   * --- API 1.27. The footprint files the run read, by the path it named (`footprint`), with their hash and size: listed
   * in the reply and kept with the run and its stamp. A rerun or a rebuild warns when one changed since it was kept.
   * The first footprint the run read is the one its `//! kicad:` check checks.
   */
  const footprintsUsed: FootprintsRead = {};
  const footprintsKept: FootprintsRead | undefined = replacing?.stored.footprints ?? rebuild?.stamp.footprints;
  let ranFootprint: RunFootprint | undefined;
  /** The arguments of each refused call, by call id: what a harvested lesson is about (I13). */
  const refusedArgs = new Map<number, Record<string, unknown>>();
  /** The part each refused call named, by call id: a commit that fails names the steps the run went past on it. */
  const refusedOn = new Map<number, string | null>();
  let applied = 0;
  /** The first step id each touched part's tree would give the run: what a rollback drops. */
  const firstNew = new Map<string, number>();
  const touch = (id: string) => {
    if (id === "" || created.includes(id) || touched.has(id)) return;
    const obj = this.find(id);
    if (obj) touched.set(id, obj.tree?.current ?? null);
    if (obj?.tree) firstNew.set(id, obj.tree.nextId);
  };
  /** The line each step of this run came from, by part and step (`1:obj_4`). A queue's steps stand last, in its order. */
  const stepLines = new Map<string, number>();
  const noteSteps = (id: string, first: number, sites: readonly RecipeCallSite[]) => {
    const next = this.find(id)?.tree?.nextId ?? 0;
    for (let node = first; node < next; node += 1) stepLines.set(`${node}:${id}`, sites[Math.max(0, sites.length - (next - node))]!.line);
  };
  /**
   * Why a part of the run stays off the plate, by its name: a mesh that does not close is told with the step it has
   * been open since, and that step's line.
   */
  const notKept = async (id: string, why: string): Promise<{ who: string; why: string; line?: number }> => {
    const obj = this.find(id);
    const who = obj ? `${shownName(obj.name)} (${id})` : id;
    const open = obj && notClosedOf(why);
    const step = open ? await openedBy(this, obj) : null;
    if (!open || !step) return { who, why };
    const line = stepLines.get(`${step.id}:${id}`);
    return { who, why: `${open} It has been open since ${step.parent === null ? "its first step" : step.name ?? step.label}${line !== undefined ? `, ${lineText(map, line)}` : ""}.`, ...(line !== undefined ? { line: locate(map, line).line } : {}) };
  };
  if (objectArg) touch(objectArg);
  if (checkpoint?.selected && this.find(checkpoint.selected)) this.selected = checkpoint.selected;
  const ctx: CallMeta = { progressToken: meta?.progressToken, signal: meta?.signal };
  /** --- API 1.2. What each given face or outline resolved to, kept in the step's stamp in its place. */
  const picked: Record<string, unknown> = {};
  /** Mesh once at the end: set by recipe_run {meshAtEnd} or the recipe's s.mesh_at_end() (mesh-end.ts). */
  let meshAtEnd = input.meshAtEnd === true;
  /** Why a part left without a mesh has none to give. */
  let unmeshable: string | null = null;
  const meshOwed = async (): Promise<string | null> => (unmeshable = (await ensureMeshes(this)) ?? unmeshable);
  // --- API 1.16. The plugins this run ran from inside it, by id, with the code that ran: pinned with the run's parts,
  // and copied into the project. A rerun or a rebuild runs the pinned code again (`pickPluginCode`).
  const usedPlugins = new Map<string, PluginCode>();
  const pins: PluginPins = nested?.pins ?? { ...(replacing?.stored.uses ?? {}), ...(rebuild?.stamp.uses ?? {}) };
  const selfId = plugin?.id ?? (rebuild ? rebuild.stamp.plugin : name);
  /** When the whole tree of runs must end: the outermost run's limit, handed down. Set as the run starts. */
  let deadline = nested?.deadline ?? 0;
  const call = async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "mesh_at_end") {
      meshAtEnd = !replaying?.mesh;
      return { ok: true, result: { ok: true } };
    }
    // --- API 1.16. A kept plugin run inside this one: the parts it made become this run's, to place and keep or take back.
    if (site.tool === "plugin_run") {
      const ran = await this.pluginRunNested(site.args, { stack: [...(nested?.stack ?? []), selfId], pins, deadline, limits, meta });
      for (const id of ran.made) if (!created.includes(id)) { created.push(id); noteSteps(id, 0, [site]); }
      for (const [id, code] of ran.used) if (!usedPlugins.has(id)) usedPlugins.set(id, code);
      for (const note of ran.notes) if (notes.length < 200) notes.push(note);
      return ran.reply;
    }
    // A call that reads a part meshes it first; a plain model_apply carries on without (mesh-end.ts).
    const deferring = meshAtEnd && skipsMesh(site.tool, site.args);
    // surface_at on a solid reads the B-rep. Meshing it first is the flush an agent pays for on every ray.
    const exactRay = site.tool === "surface_at";
    if (meshAtEnd && !deferring && !exactRay && this.meshPending.size > 0 && site.tool !== "native_geometry" && site.tool !== "log" && site.tool !== "data" && site.tool !== "footprint" && site.tool !== "text_outline") {
      const why = await meshOwed();
      if (why) return { ok: false, error: why };
    }
    if (site.tool === "native_geometry") {
      const result = JSON.parse(await this.ask(this.engine.modelTree(JSON.stringify({ call: "nativeGeometry", args: site.args })))) as unknown;
      return Array.isArray(result) ? { ok: true, result } : { ok: false, error: "Native geometry is unavailable." };
    }
    if (site.tool === "pick") {
      const on = typeof site.args.object === "string" ? site.args.object : undefined;
      if (site.args.kind === "face" && on !== undefined && on !== objectArg && !created.includes(on)) {
        return { ok: false, error: `A recipe can change only the part it was given and the parts it made; ${on} is neither. Pass it as object to run on it.` };
      }
      return answerPick(site.args, params, { ...this.pickReads(ctx), shownFaces: (id) => (id === objectArg ? shownSolid : null) }, picked);
    }
    // --- API 1.3. The letters of a text as a flat outline, laid out by the engine. A font of the project is named as the texts name it.
    if (site.tool === "text_outline") {
      const args = { ...site.args };
      if (typeof args.font === "string" && !isPenFont(args.font) && !fontById(args.font) && !isUserFont(args.font)) {
        const found = this.fonts.find(args.font);
        if (!found) return { ok: false, error: `There is no font called ‘${args.font}’. The fonts are stroke, line, hershey-simplex, hershey-duplex, hershey-complex, hershey-script, hershey-gothic, sans, mono, serif, stencil, and the project's own: ${this.fonts.list().map((font) => font.name).join(", ") || "none yet (fontFile adds one)"}.` };
        args.font = found.id;
      }
      return answerTextOutline(args, async (request) => JSON.parse(await this.ask(this.engine.modelTree(JSON.stringify(request)))) as Record<string, unknown>);
    }
    if (site.tool === "log") {
      if (notes.length < 200) notes.push(`line ${site.line}: ${String(site.args.message ?? site.args.text ?? "").slice(0, 400)}`);
      return { ok: true, result: { ok: true } };
    }
    if (site.tool === "data") {
      const wanted = typeof site.args.name === "string" ? site.args.name : "";
      const held = dataUsed.get(wanted);
      if (held) return { ok: true, result: held.value };
      // A rerun or a rebuild reads what its last apply kept; a kept plugin, the data it carries; a run with source
      // reads the workspace's file, so an edited file counts, and falls back on what the run it replaces kept.
      const kept = replacing?.stored.data?.[wanted];
      const stepKept = rerun || rebuild ? kept : undefined;
      const inWorkspace = stepKept || carried[wanted] ? null : recipeDataFile(wanted);
      const refused = inWorkspace && "reason" in inWorkspace ? inWorkspace.reason : null;
      const found: RecipeData | undefined = stepKept ?? carried[wanted] ?? (inWorkspace && !refused ? (inWorkspace as RecipeData) : kept ?? libraryData(wanted));
      if (!found) return { ok: false, error: refused ?? recipeDataMissing(wanted) };
      dataUsed.set(wanted, found);
      return { ok: true, result: found.value };
    }
    // --- API 1.27. The footprint the run is for: the reader model_check {kicad} uses, in the order of src/recipe/footprint.ts.
    if (site.tool === "footprint") {
      const read = await recipeFootprint(built.source, params, site.args.path);
      if ("reason" in read) return { ok: false, error: read.reason };
      ranFootprint ??= read;
      if ("pads" in read) return { ok: true, result: read.pads };
      const before = footprintsKept?.[read.path];
      if (before && before.sha256 !== read.reply.sha256 && !footprintsUsed[read.path]) warnings.push(footprintChanged(read.reply.file, before.sha256, read.reply.sha256));
      footprintsUsed[read.path] = { sha256: read.reply.sha256, bytes: read.reply.bytes };
      return { ok: true, result: read.reply };
    }
    // Placing changes no history step, so a run could not take it back on a part it did not make.
    if (site.tool === "model_place" || site.tool === "object_place") {
      const targets = site.tool === "model_place" && Array.isArray(site.args.objects) ? site.args.objects : [typeof site.args.object === "string" ? site.args.object : this.selected];
      const why = placementRefusal(site.tool, [...targets, ...placementOthers(site.args)], (id) => created.includes(id));
      if (why) return { ok: false, error: why };
    }
    // --- O8 (D11.1). A recipe touches only the part it was given and the parts it made, so a plugin from someone
    // else cannot reach the user's other parts.
    if (site.tool !== "solid_new") {
      const target = typeof site.args.object === "string" ? site.args.object : this.selected;
      if (target && target !== objectArg && !created.includes(target)) {
        return { ok: false, error: `A recipe can change only the part it was given and the parts it made; ${target} is neither. Pass it as object to run on it.` };
      }
      // A read of a second part (measure {to}) reaches no further than a change does.
      if (site.tool === "measure" && typeof site.args.to === "string") {
        if (site.args.to !== objectArg && !created.includes(site.args.to)) {
          return { ok: false, error: `A recipe can read only the part it was given and the parts it made; ${site.args.to} is neither. Pass it as object to run on it.` };
        }
      }
    }
    if (site.tool !== "solid_new") touch(typeof site.args.object === "string" ? site.args.object : this.selected);
    // --- 7.9.1. `s.bounds` of a mesh part (an STL given as object): a mesh has no Model history to describe, but it
    // has a box. The reply is that box in model space, as the part stands, and its volume; faces and edges need a solid.
    if (site.tool === "model_describe") {
      const target = this.find(typeof site.args.object === "string" ? site.args.object : this.selected ?? "");
      const box = target && this.meshBlock(target) ? meshBox(target) : null;
      if (box) return { ok: true, result: { ok: true, mesh: true, ...box, frame: "model", note: `A mesh: its box${box.open ? `, and no volume: it does not close (${box.open} open edges)` : " and volume"}. Faces, edges and Model edits need a solid (a STEP file or solid_new).` } };
    }
    // --- I21. How far along: the call count of the last run of this name stands in for the total.
    const about = this.recipeCallCounts.get(name);
    const near = callsNear(limits.spent?.calls ?? 0, limits);
    this.noteStage(`recipe ${name}: call ${site.id}${about !== undefined ? ` of about ${Math.max(about, site.id)}` : ""}, ${lineText(map, site.line)} (${site.tool})${near ? `; ${near}` : ""}`);
    let value: Record<string, unknown>;
    const first = this.find(typeof site.args.object === "string" ? site.args.object : this.selected ?? "")?.tree?.nextId ?? 0;
    this.meshDeferNow = deferring;
    try {
      value = await this.runCall(site.tool, site.args, ctx, true);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      this.meshDeferNow = false;
    }
    if (site.tool === "solid_new" && typeof value.object === "string" && value.ok !== false) {
      created.push(value.object);
      noteSteps(value.object, 0, [site]);
    }
    if (value.ok === false) {
      const { ok: _ok, reason, ...extra } = value;
      if (refusedArgs.size < 50) refusedArgs.set(site.id, site.args);
      if (site.tool !== "solid_new") refusedOn.set(site.id, typeof site.args.object === "string" ? site.args.object : this.selected);
      // A composite op (a text, a pocket) that fails answers with the failed step's sentence, not a reason of its own.
      const failedStep = (extra as { failed?: { reason?: unknown } }).failed?.reason;
      return { ok: false, error: typeof reason === "string" ? reason : typeof failedStep === "string" ? failedStep : `${site.tool} was refused.`, extra };
    }
    const target = typeof site.args.object === "string" ? site.args.object : this.selected;
    if (target && site.tool !== "solid_new") noteSteps(target, first, [site]);
    // A rerun that sets a material, colour or glow leaves the part where the person placed it.
    if (site.tool === "object_place" && !onlySays(site.tool, site.args)) placed.add(target);
    if (site.tool === "model_place" && !onlySays(site.tool, site.args)) {
      if (Array.isArray(site.args.objects)) {
        for (const id of site.args.objects) if (typeof id === "string") modelPlaced.add(id);
      } else modelPlaced.add(target);
    }
    if (site.tool === "model_apply") applied += 1;
    if (site.tool === "model_apply_batch") applied += Array.isArray(site.args.ops) ? site.args.ops.length : 1;
    if (maxSteps !== undefined && applied >= maxSteps) return { ok: true, result: value, halt: `The run stopped after ${applied} applied op${applied === 1 ? "" : "s"} (maxSteps ${maxSteps}), at line ${site.line}.` };
    return { ok: true, result: value };
  };
  let journal: CheckpointEvent[] = checkpoint ? structuredClone(checkpoint.events) : [];
  const mayCheckpoint = !!checkpoint || built.source.includes("checkpoint") || resolved.suffix.includes("checkpoint");
  let journalBytes = Buffer.byteLength(JSON.stringify(journal));
  let overflow = journalBytes > CHECKPOINT_MAX_BYTES;
  let replay = 0;
  let preserved = new Set(checkpoint?.objects.map((row) => row.id) ?? []);
  let baselineNodes = new Map<string, number | null>();
  let baselineFirst = new Map<string, number>();
  let baselinePoses = new Map<string, { modelPose: PlateObject["modelPose"]; frame: PlateObject["frame"]; orient: Mat3; scale: number; centered: boolean; offset: PlateObject["offset"] }>();
  let baselineAssemblies = structuredClone(this.assemblies);
  let baselineSelected = this.selected;
  const captureBaseline = () => {
    baselineNodes = new Map();
    baselineFirst = new Map();
    baselinePoses = new Map();
    for (const id of preserved) {
      const part = this.find(id);
      if (!part) continue;
      baselineNodes.set(id, part.tree?.current ?? null);
      if (part.tree) baselineFirst.set(id, part.tree.nextId);
      baselinePoses.set(id, { modelPose: structuredClone(part.modelPose), frame: part.frame, orient: [...part.orient] as Mat3, scale: part.scale, centered: part.centered, offset: { ...part.offset } });
    }
    baselineAssemblies = structuredClone(this.assemblies);
    baselineSelected = this.selected;
  };
  if (checkpoint) captureBaseline();
  const journalCall = async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (checkpoint && replay < checkpoint.events.length) {
      const entry = checkpoint.events[replay++]!;
      if (site.tool !== entry.site.tool || site.line !== entry.site.line || checkpointJson(site.args) !== checkpointJson(entry.site.args)) return { ok: false, error: `The recipe diverged before its checkpoint at line ${site.line}. The saved parts were kept; use the original run or discardCheckpoint:true.`, fatal: true };
      if (entry.site.tool === "mesh_at_end") meshAtEnd = !replaying?.mesh;
      return structuredClone(entry.reply);
    }
    if (site.tool === "checkpoint" && nested) return { ok: false, error: "A plugin run from inside another recipe cannot checkpoint: the recipe that ran it keeps or takes back the whole." };
    if (site.tool === "checkpoint") {
      // --- docs/plan-native-recipes.md 7.1: what is queued is built before the parts are kept.
      const flushed = await queue.flushAll(site);
      if (flushed) return flushed;
      if (meshAtEnd) {
        const why = await meshOwed();
        if (why) return { ok: false, error: why };
      }
      if (mode === "dry") return { ok: true, result: { ok: true } };
      if (!mayCheckpoint) return { ok: false, error: "Use s.checkpoint() directly so the run can be recorded from its start." };
      if (objectArg || replacing || rebuild) return { ok: false, error: "A checkpoint currently supports a new-part recipe without object or rebuild. Run it as a new recipe first." };
      if (overflow) return { ok: false, error: "The checkpoint journal exceeds 8 MB. Start a new recipe run after saving these parts." };
      if (!autosavePath()) return { ok: false, error: "A checkpoint needs LIME_MCP_WORKSPACE for its autosave." };
      if (created.some((id) => !this.find(id))) return { ok: false, error: "A checkpoint cannot keep a run that consumed one of its created parts." };
      for (const id of created) {
        const part = this.find(id)!;
        const reason = await this.commitObject(part);
        if (reason) {
          const kept = await notKept(id, reason);
          return { ok: false, error: `The checkpoint could not commit ${kept.who}: ${kept.why}` };
        }
      }
      const reply: RecipeReply = { ok: true, result: { ok: true } };
      const nextEvents = [...journal, { site: structuredClone(site), reply }];
      const next: RecipeCheckpoint = {
        source, buildHash, environmentHash, params: structuredClone(params), events: nextEvents,
        objects: created.map((id) => ({ id, signature: checkpointSignature(this.find(id)!) })),
        placed: [...placed], modelPlaced: [...modelPlaced], selected: this.selected,
        assemblies: structuredClone(this.liveAssemblies()), notes: [...notes], data: Object.fromEntries(dataUsed), carried, ingredients: resolved.used,
      };
      if (Buffer.byteLength(JSON.stringify(next)) > CHECKPOINT_MAX_BYTES) return { ok: false, error: "The checkpoint journal exceeds 8 MB. Start a new recipe run after saving these parts." };
      const prior = this.recipeCheckpoints.get(name);
      this.recipeCheckpoints.set(name, next);
      this.autosaveDirty = true;
      this.flushAutosave();
      await this.autosaveSettled();
      let saved = false;
      try {
        const wire = JSON.parse(await readFile(autosavePath()!, "utf8")) as { mcpRecipeCheckpoints?: Record<string, unknown> };
        saved = checkpointJson(wire.mcpRecipeCheckpoints?.[name]) === checkpointJson(next);
      } catch { /* The checkpoint is not durable if the autosave could not be read. */ }
      if (!saved) {
        if (prior) this.recipeCheckpoints.set(name, prior); else this.recipeCheckpoints.delete(name);
        return { ok: false, error: "The checkpoint could not be saved. The run will be taken back to its last saved checkpoint." };
      }
      journal = nextEvents;
      journalBytes = Buffer.byteLength(JSON.stringify(journal));
      preserved = new Set(created);
      captureBaseline();
      return reply;
    }
    if (mode !== "apply" || !mayCheckpoint) return queued(site);
    const recordedSite = structuredClone(site);
    const reply = await queued(site);
    if (mode === "apply" && !overflow) {
      const entry = { site: recordedSite, reply: structuredClone(reply) };
      journalBytes += Buffer.byteLength(JSON.stringify(entry));
      if (journalBytes > CHECKPOINT_MAX_BYTES) { overflow = true; journal = []; }
      else journal.push(entry);
    }
    return reply;
  };
  const printer = this.printer();
  // --- API 1.16. One budget of calls for a recipe and the plugins it runs (`src/recipe/nested.ts`).
  const limits: RecipeLimits = { ...DEFAULT_LIMITS, timeoutS: timeoutSOf(built.source, input.timeoutS), spent: nested?.spent ?? { calls: 0 } };
  // --- docs/plan-native-recipes.md 7.1. Queued booleans: lines whose apply reply the recipe does not read are held and
  // built together; `replay` (set by an earlier attempt) runs the recipe one by one, as it was before queuing.
  const replaying = input[QUEUE_REPLAY] as QueueReplay | undefined;
  const bakedOps = new WeakMap<object, { op: ModelOp; typed: Record<string, unknown> }>();
  const queue = new RecipeQueue({
    tool: async (object, op) => {
      const obj = this.find(object);
      if (!obj || (object !== objectArg && !created.includes(object))) return null;
      const found = await this.queueTool(obj, op);
      if (found) bakedOps.set(op, found.baked);
      return found ? { kind: found.kind, box: found.box, merge: found.merge } : null;
    },
    partBox: (object) => this.find(object)?.solid?.bounds ?? null,
    build: async (object, ops: QueuedOp[], groups) => {
      const obj = this.find(object);
      if (!obj) return { ok: false, code: "no-object", reason: UNKNOWN_OBJECT };
      touch(object);
      const lastSite = ops[ops.length - 1]!.site;
      this.noteStage(`recipe ${name}: call ${lastSite.id}, building ${ops.length} queued applies as ${groups.length} boolean${groups.length === 1 ? "" : "s"}, ${lineText(map, lastSite.line)}`);
      const rows = ops.map((q) => ({ op: bakedOps.get(q.op)!.op, ...(typeof q.op.label === "string" ? { label: q.op.label } : {}), ...(q.tool ? { box: q.tool.box } : {}) }));
      const first = obj.tree?.nextId ?? 0;
      const done = await this.applyQueued(obj, rows, groups, () => queue.stopped());
      if (done.ok) {
        applied += ops.length;
        noteSteps(object, first, ops.map((q) => q.site));
      }
      return done;
    },
    applyOne: (site) => call(site),
    nameOf: (object) => { const obj = this.find(object); return obj ? shownName(obj.name) : undefined; },
    frameOf: (object) => typedFrameOf(this.find(object) ?? undefined, this.assemblies),
  }, unreadKeys(built.unread), { source: built.source, silent: !replaying && maxSteps === undefined && process.env.LIME_RECIPE_QUEUE !== "0", timeLimitS: limits.timeoutS, selected: () => this.selected, signal: meta?.signal });
  // --- docs/plan-kicad-parts.md D8. A boolean placed by origin keeps that meaning in a recipe of an API before
  // 1.24 (a kept plugin, a stamped run, a saved run's source): such a run is never refused it. A recipe of 1.24 or
  // later, or a new one that declares no API, gives centre or corner (ops::boolean_centre, ops::boolean_corner).
  const keepOrigin = keepsOrigin(plugin?.api ?? rebuild?.stamp.api ?? declaredApi(source) ?? (rerun ? `${ORIGIN_RETIRED_AT[0]}.${ORIGIN_RETIRED_AT[1] - 1}` : null));
  /** The parts a call of this run may name, by id or by name: the one it was given and those it made. */
  const own: RunParts = {
    has: (id) => id === objectArg || created.includes(id),
    all: () => [objectArg, ...created].flatMap((id) => (id === undefined ? [] : this.find(id) ?? [])),
  };
  const queued = (site: RecipeCallSite): Promise<RecipeReply> => {
    const named = withPartsNamed(site.args, own);
    if ("reason" in named) return Promise.resolve({ ok: false, error: named.reason });
    const why = keepOrigin ? null : newOriginRefusal(site.tool, named.args, ORIGIN_REFUSAL_RECIPE);
    return why ? Promise.resolve({ ok: false, error: why }) : queue.call(named.args === site.args ? site : { ...site, args: named.args }, call);
  };
  const timings = new Map<string, { line: number; tool: string; calls: number; ms: number; sink: KernelSink }>();
  /** The kernel's timing for this run's tree calls (mesh-end.ts); the calls that follow the recipe's end are kept apart. */
  const tap = input.profile === true ? newTap() : null;
  const profiledCall = async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "queue") return journalCall(site);
    const started = performance.now();
    const sink = newSink();
    if (tap) tap.current = sink;
    try { return await journalCall(site); }
    finally {
      if (tap) tap.current = null;
      const key = `${site.line}:${site.tool}`;
      const row = timings.get(key) ?? { line: site.line, tool: site.tool, calls: 0, ms: 0, sink: newSink() };
      row.calls += 1;
      row.ms += performance.now() - started;
      addSink(row.sink, sink);
      timings.set(key, row);
    }
  };
  const start = {
    params,
    context: startContext(this, { canCheckpoint: mode === "apply" && !objectArg && !replacing && !rebuild && !nested, timeLimitS: limits.timeoutS }, objectArg),
  };
  /** Takes the run back; a rebuild also shows the old branch again, where the part stood before it. */
  const rollback = async () => {
    const undone = await this.recipeRollback(created.filter((id) => !preserved.has(id)), new Map([...touched, ...baselineNodes]), new Map([...firstNew, ...baselineFirst]));
    for (const [id, node] of baselineNodes) {
      const part = this.find(id);
      if (part && node !== null && part.platedNode !== node) await this.commitObject(part).catch(() => null);
    }
    for (const [id, pose] of baselinePoses) {
      const part = this.find(id);
      if (!part) continue;
      part.modelPose = structuredClone(pose.modelPose);
      if (pose.frame === undefined) delete part.frame; else part.frame = pose.frame;
      part.orient = [...pose.orient] as Mat3; part.scale = pose.scale; part.centered = pose.centered; part.offset = { ...pose.offset };
    }
    if (preserved.size) { this.assemblies = structuredClone(baselineAssemblies); this.selected = baselineSelected; }
    if (rebuild && branchRebuild && rebuild.obj.tree?.current !== rebuild.from) await this.gotoNode(rebuild.obj, rebuild.from).catch(() => ({ ok: false }));
    return undone;
  };
  // --- API 1.16. The plate as it stood: one plate undo step for a run that placed or assembled parts (`remember`).
  const plateBefore = nested ? null : this.capture(`Recipe ${name}`);
  if (!nested) this.recipeRemembered = false;
  this.recipeDepth += 1;
  // One undo step in the window, a run started over one by one included.
  if (!nested) this.bridgeRun ??= randomUUID();
  if (!nested) {
    this.kernelTap = tap;
    // A run started over one by one goes on counting: it is handed what its first pass built.
    if (!replaying) this.recipeSteps = { asked: 0, reused: 0, run: (recipeRuns += 1) };
  }
  if (!nested) deadline = Date.now() + limits.timeoutS * 1000;
  let out;
  try {
    out = await host.run(built.exe, start, input.profile === true ? profiledCall : journalCall, limits, meta?.signal, (fraction, message) => this.noteStage(message || `recipe ${name}`, fraction));
    if (out.done) out.done.object = partNamed(out.done.object, own);
    // --- docs/plan-native-recipes.md 7.1: `done` builds what is still queued, before the parts are kept.
    if (out.ok && out.done && queue.holding) {
      // The recipe's program has ended, so its clock (`out.ms`) has stopped: this build is timed here and added to
      // the run, and to the profile as the row `done`, so runMs, the split and a kept plugin's `built:` hold it.
      const began = performance.now();
      const sink = newSink();
      if (tap) tap.current = sink;
      let flushed: RecipeReply | null;
      try { flushed = await queue.flushAll(); }
      finally { if (tap) tap.current = null; }
      const took = performance.now() - began;
      out.ms += Math.round(took);
      if (tap) timings.set("done", { line: 0, tool: "done", calls: 1, ms: took, sink });
      // A cancel or the time limit that came while it built takes the whole run back, as during the run.
      const stop = flushed && !flushed.ok ? flushed.error : queue.stopped();
      if (stop) {
        out.ok = false;
        out.reason = stop;
      }
    }
  } finally {
    this.recipeDepth -= 1;
    if (!nested) this.kernelTap = null;
    this.meshDeferNow = false;
  }
  // --- Mesh at the end: the parts the run left without a mesh get it now, once, before they are kept (mesh-end.ts).
  let finish: { ms: number; sink: KernelSink } | null = null;
  if (meshAtEnd && this.meshPending.size > 0) {
    const closing = tap ? newTap() : null;
    this.kernelTap = closing;
    const started = performance.now();
    let why: string | null = null;
    if (out.ok) why = await meshOwed();
    else this.meshPending.clear();
    this.kernelTap = null;
    if (closing) finish = { ms: performance.now() - started, sink: closing.all };
    if (why) { out.ok = false; out.reason = why; }
  }
  // A queued boolean refused after the recipe moved on: the run is taken back and built again one by one, so the
  // recipe sees the refusal at its own line. A run is deterministic, so this is the run it would have been. So is a part
  // that the mesh at the end failed on: with a mesh after each step, the step that spoils it is refused by name.
  const again = queue.replay ?? (unmeshable ? { line: 0, reason: unmeshable, mesh: true as const } : null);
  if (again && !replaying && !meta?.signal?.aborted) {
    await rollback();
    return this.recipeRun({ ...input, ...("mesh" in again ? { meshAtEnd: false } : {}), [QUEUE_REPLAY]: again }, meta);
  }
  const replayedAt = replaying ? locate(map, refusedAt(replaying.line, replaying.reason, out.refused)).line : undefined;
  if (replaying) notes.push(replayNote(replaying, replayedAt));
  const dropped = queue.unreported().map((row) => ({ line: locate(map, row.line).line, tool: row.tool, reason: row.reason }));
  for (const row of dropped) warnings.push(row);
  if (dropped.length) {
    out.ok = false;
    out.reason = unreadQueuedReason(dropped[0]!);
  }
  if (out.ok && out.done && created.includes(out.done.object)) {
    const footprint = ranFootprint && "reply" in ranFootprint ? ranFootprint.reply.name : undefined;
    this.assemblies = namePackageAssembly(this.assemblies, out.done, source, footprint);
  }
  // --- API 1.16. A nested run keeps nothing itself: a failure takes its own parts back at once, so the recipe that ran
  // it can carry on; a run that reached done hands its parts, its notes and the plugins it ran in turn to that recipe.
  if (nested) {
    for (const note of out.notes ?? []) if (notes.length < 200) notes.push(note);
    if (plugin?.note) notes.unshift(plugin.note);
    if (!out.ok || !out.done) {
      await rollback();
      const at = out.line !== undefined ? locate(map, out.line).line : undefined;
      const where = at !== undefined && !/line \d+/.test(out.reason ?? "") ? ` (its line ${at})` : "";
      return { ok: false, code: "recipe-failed", reason: `${out.reason ?? "The plugin failed."}${where}`, ...(warnings.length ? { warnings } : {}), notes };
    }
    const made = created.filter((id) => this.find(id));
    return { ok: true, ...nestedResult(selfId, plugin?.version ?? 0, out, made), ...(warnings.length ? { warnings } : {}), notes, [NESTED]: [...usedPlugins] };
  }
  // A lust older than 0.3.0 does not say which applies are unread (`--mark-unread`), so none queued silently.
  if (!built.unread && applied >= 4 && queue.report.queued === 0 && !replaying && process.env.LIME_RECIPE_QUEUE !== "0") notes.push("This lust does not mark unread applies (it is older than 0.3.0), so each apply was built in its place; s.apply_later still queues.");
  if (checkpoint && replay < checkpoint.events.length && out.ok) {
    out.ok = false;
    out.reason = "The recipe ended before reaching its saved checkpoint. The saved parts were kept; use the original run or discardCheckpoint:true.";
  }
  if (out.calls > 0) this.recipeCallCounts.set(name, out.calls);
  for (const note of out.notes ?? []) if (notes.length < 200) notes.push(note);
  if (plugin?.note) notes.unshift(plugin.note);
  // A line in an ingredient is reported as that ingredient's line, not the built file's.
  if (map && out.line !== undefined && out.line > map.recipeLines) {
    if (out.reason) out.reason = out.reason.replace(`at line ${out.line}`, `at ${lineText(map, out.line)}`);
    out.line = locate(map, out.line).line;
  }
  // An optional family handles the missing-input reply itself. Omit only that probe from
  // both the user report and lesson harvesting. Bad files and required reads still count.
  const family = plugin ?? rerun?.stored.plugin;
  const optional = family && optionalFootprint(family.id, family.sha256);
  const refused = out.refused
    .filter(row => !(optional && row.tool === "footprint" && row.reason === FOOTPRINT_NONE))
    .map((row) => ({ ...row, ...locate(map, row.line) }));
  const totalCallsMs = [...timings.values()].reduce((sum, row) => sum + row.ms, 0);
  // What the modeler keeps of the steps recipes built, and where a step built again was not the same (LIME_KEPT_STEPS=verify).
  const kept = input.profile === true && tap && !nested ? await this.ask(this.engine.modelTree(JSON.stringify({ call: "keptSteps" }))).then((text) => JSON.parse(text) as Record<string, unknown>, () => null) : null;
  const profile = input.profile === true && tap ? {
    // The program that ran: lust's optimised build (zig cc, mcp/recipe-opt.ts) or tinycc's.
    ...(built.compiler ? { build: built.compiler } : {}),
    callsMs: Math.round(totalCallsMs),
    outsideCallsMs: Math.max(0, Math.round(out.ms - totalCallsMs)),
    // Where the run's time went, in parts that add up to runMs, and the kernel's own counters (mesh-end.ts).
    split: splitOf(out.ms, totalCallsMs, tap.all),
    ...(kernelRow(tap.all) ? { kernel: kernelRow(tap.all) } : {}),
    ...(kept && kept.error === undefined ? { kept } : {}),
    ...(finish ? { meshAtEnd: { ms: Math.round(finish.ms * 10) / 10, ...(kernelRow(finish.sink) ?? {}) } } : {}),
    lines: [...timings.values()].sort((a, b) => b.ms - a.ms).map(({ sink, ...row }) => {
      const kernel = kernelRow(sink);
      return { ...row, ...locate(map, row.line), ms: Math.round(row.ms), ...(kernel && kernel.kernelMs !== undefined ? { kernelMs: kernel.kernelMs, booleanMs: kernel.booleanMs, meshMs: Math.round(((kernel.meshMs ?? 0) + (kernel.readoutMs ?? 0)) * 10) / 10 } : {}) };
    }),
  } : undefined;
  const savedCheckpoint = this.recipeCheckpoints.get(name);
  // --- docs/plan-build-wins.md, W1. Each new part takes the handle of the old one of its name (I22). One built just as
  // it was goes on with its own history, so what was made on it by hand stays; on any other it would be lost.
  const taking = out.ok && out.done && replacing ? pairedParts(created.map((id) => this.find(id)), replacing.stored.objects.filter((id) => !created.includes(id)).map((id) => this.find(id))) : new Map<string, string>();
  const asItWas = new Map<string, string>();
  if (handEdits.length && rebuild) {
    const edited = new Set(handEdits.map((row) => row.object));
    for (const [newId, oldId] of taking) {
      if (edited.has(oldId) && sameRun(this.find(oldId)?.tree, rebuild.run.id, this.find(newId)?.tree)) asItWas.set(newId, oldId);
    }
    const keeps = new Set(asItWas.values());
    handEdits = out.ok && out.done ? handEdits.filter((row) => !keeps.has(row.object)) : [];
    if (handEdits.length > 0 && mode !== "dry" && input.replaceHandEdits !== true) {
      const undone = await rollback();
      const shown = handEdits.slice(0, 6).map((row) => `${row.name} ${row.kind} ${row.label} (${row.node})`).join("; ");
      const more = handEdits.length > 6 ? `; and ${handEdits.length - 6} more` : "";
      return refuse("rebuild-refused", `This rerun would drop hand-made steps or branches (${shown}${more}). Pass replaceHandEdits: true to replace them.`, { rolledBack: undone });
    }
    if (keeps.size) notes.push(`${partNames([...keeps].map((id) => this.find(id)?.name ?? id))} came out as before and ${mode === "dry" ? "would keep" : keeps.size === 1 ? "keeps" : "keep"} the steps made by hand.`);
  }
  if (mode === "dry" && handEdits.length) warnings.push(`Would drop ${handEdits.length} hand-made ${handEdits.length === 1 ? "step or branch" : "steps or branches"}.`);
  // --- docs/plan-kicad-parts.md D12 (API 1.26). When any number param says where it came from, its tolerance or that
  // it was guessed, the reply lists every number param with its value and provenance, and counts the estimated ones.
  const paramList = paramRows(out.readParams);
  const sourced = anyProvenance(paramList);
  const guessed = sourced ? estimatedSentence(paramList) : null;
  if (guessed) notes.push(guessed);
  const { reused, asked } = this.recipeSteps;
  const report = { calls: out.calls, ...(reused > 0 ? { reused: { steps: reused, of: asked } } : {}), ...(sourced ? { params: paramList } : {}), ...queueSummary(queue.report, (line) => locate(map, line).line, out.ms), ...(replayedAt !== undefined ? { replayed: { line: replayedAt } } : {}), ...(checkpoint ? { resumed: true, replayedCalls: replay } : {}), ...(!out.ok && savedCheckpoint ? { checkpoint: { name, objects: savedCheckpoint.objects.map((row) => row.id), resume: { name } } } : {}), ...(profile ? { profile } : {}), ...(refused.length ? { refused } : {}), ...(usedIngredients.length ? { ingredients: usedIngredients.map((row) => `${row.id} v${row.version}`) } : {}), ...(notes.length ? { notes } : {}), ...(warnings.length ? { warnings } : {}), ...(mode === "dry" && handEdits.length ? { handEdits } : {}), ...(out.lateParams?.length ? { lateParams: out.lateParams } : {}), ...(diagnostics.length ? { diagnostics } : {}), ...fixed, buildMs: built.ms, runMs: out.ms, ...(plugin ? { plugin: { id: plugin.id, version: plugin.version } } : {}) };
  // --- I23. What the parts measured when a partial run stopped, before it is taken back.
  if (out.halted) {
    const sofar = Object.fromEntries([...created, ...touched.keys()].flatMap((id) => {
      const solid = this.find(id)?.solid;
      if (!solid) return [];
      const size = solid.bounds.max.map((value, axis) => Math.round((value - solid.bounds.min[axis]!) * 100) / 100);
      return [[id, { volumeMm3: Math.round(solid.volumeMm3 * 100) / 100, sizeMm: size }]];
    }));
    const undone = await rollback();
    return { ok: true, dry: true, partial: true, stopped: out.halted.reason, line: out.halted.line, applied, metrics: sofar, ...report, rolledBack: undone };
  }
  if (!out.ok || mode === "dry") {
    const undone = await rollback();
    if (!out.ok) return { ok: false, code: "recipe-failed", reason: out.reason ?? "The recipe failed.", ...(out.line !== undefined ? { line: out.line } : {}), ...report, rolledBack: undone };
    if (name !== "plugin_check") {
      this.recipePreviewHashes.set(name, bodyHash(built.source));
      this.recipePreviewSources.set(name, built.source);
    }
    return { ok: true, dry: true, object: out.done!.object, metrics: out.done!.metrics, ...report, rolledBack: undone };
  }
  // --- Plugin steps (D8). A run that made or changed one part is stamped on it: its first node names what ran and with
  // what, every node carries the run's id, and that run is one undo step, in the project too. A run over several
  // parts stamps each of them with the same run id and values, each with its own fingerprint, as the desktop app's
  // Plugins panel does (O4 as built, 2026-11-06). A part the run made and then joined into another (a tool, keepTool
  // false) left the plate: it is no part of its own.
  const label = `recipe ${name}`;
  // --- API 1.16. The plugins the run ran from inside it: pinned in its stamp and its record, their code in the project.
  const usedPins = pinsOf(usedPlugins);
  for (const code of usedPlugins.values()) this.projectPlugins.set(code.sha256, code.text);
  const parts = [...created.filter((id) => this.find(id)), ...[...touched].filter(([id, before]) => (this.find(id)?.tree?.current ?? null) !== before).map(([id]) => id)];
  const api = this.crateApi();
  const stampFields: Omit<PluginStamp, "fingerprint"> = {
    plugin: plugin?.id ?? name.split("@")[0]!,
    version: plugin?.version ?? 0,
    sha256: plugin?.sha256 ?? bodyHash(built.source),
    api: plugin?.api ?? `${api[0]}.${api[1]}`,
    params: Object.fromEntries(Object.entries({ ...params, ...picked }).filter(([, v]) => stampValue(v))) as PluginStamp["params"],
    context: { bedMm: [printer.bedX, printer.bedY, printer.bedZ], nozzleMm: this.library.nozzleMm },
    ...(usedPins ? { uses: usedPins } : {}),
    ...(Object.keys(footprintsUsed).length ? { footprints: { ...footprintsUsed } } : {}),
  };
  const only = parts.length === 1 && name !== "plugin_check" ? this.find(parts[0]!) : undefined;
  const stamped = only ? this.stampRun(only, touched.get(only.id) ?? null, created.includes(only.id), stampFields) : null;
  /** The parts a run of several stamped, all with one run id. */
  const stampedSet = new Set<string>();
  if (parts.length > 1 && name !== "plugin_check") {
    const runId = randomUUID().slice(0, 8);
    for (const id of parts) {
      const obj = this.find(id);
      if (obj && this.stampRun(obj, touched.get(id) ?? null, created.includes(id), stampFields, runId)) stampedSet.add(id);
    }
    notes.push(`${plugin?.title ?? name} made or changed ${parts.length} parts in one run; each carries the run's stamp. recipe_run {object} on one of the parts it made makes them all again together.`);
  }
  // --- A rebuild: the steps that followed the old run, built again on the new one. With the same values the solid
  // should be the stamp's; the reply says when it is not.
  let rebuilt: { replayed: number; broken?: string; sameSolid?: boolean } | undefined;
  if (rebuild && stamped && only) {
    const oldTree = rebuild.obj.tree!;
    const renamed = new Map(rebuild.run.ids.length === stamped.ids.length ? rebuild.run.ids.map((id, i) => [id, stamped.ids[i]!] as const) : []);
    const sameSolid = sameValues(rebuild.stamp.params, stampFields.params) ? sameFingerprint(stamped.stamp?.fingerprint ?? null, rebuild.stamp.fingerprint) : undefined;
    if (sameSolid === false) notes.push("This plugin built a different solid from the same values; the plugin or the app changed since.");
    const replay = await this.replaySteps(only, oldTree, rebuild.later, renamed);
    if ("reason" in replay) {
      const undone = await rollback();
      return { ok: false, code: "recipe-failed", reason: `The plugin ran, but the steps after it could not be built again: ${replay.reason} The rebuild was taken back.`, ...report, rolledBack: undone };
    }
    rebuilt = { replayed: replay.replayed, ...(replay.broken ? { broken: replay.broken } : {}), ...(sameSolid !== undefined ? { sameSolid } : {}) };
  }
  if (stepNotes.length) notes.unshift(...stepNotes);
  // --- The apply: each changed part is committed to the plate. A commit the plate refuses (a mesh that does not close,
  // say) takes the whole run back, the parts committed before it too: those are committed again at the step they went
  // back to.
  const commitOne = (id: string) => this.runCall("model_commit", { object: id }, ctx, true).catch((err: unknown) => ({ ok: false, reason: err instanceof Error ? err.message : String(err) }));
  const committedTouched: string[] = [];
  for (const id of [...created, ...touched.keys()]) {
    const obj = this.find(id);
    if (!obj) continue;
    const before = touched.get(id);
    if (before !== undefined && (obj.tree?.current ?? null) === before) continue;
    // A replayed step that no longer builds leaves the part on the last step that did, uncommitted, as an edit does.
    if (rebuilt?.broken && obj === only) continue;
    const committed = await commitOne(id);
    if (committed.ok === false) {
      const kept = await notKept(id, String(committed.reason ?? "The commit was refused."));
      const undone = await rollback();
      for (const back of committedTouched) await commitOne(back);
      return { ok: false, code: "recipe-commit", reason: `${skippedOn(refused, refusedOn, id, kept.who)}The recipe ran, but ${kept.who} could not be committed to the plate: ${kept.why} The run was taken back.`, ...(kept.line !== undefined ? { line: kept.line } : {}), object: id, metrics: out.done!.metrics, ...report, rolledBack: undone };
    }
    if (before !== undefined) committedTouched.push(id);
  }
  for (const [id, before] of touched) {
    const obj = this.find(id);
    const end = obj?.tree?.current ?? null;
    if (!obj || before === null || end === null || end === before) continue;
    // A rebuild is one undo step back to the old branch as it was shown; a stamped run is one by its run id.
    if (rebuild && branchRebuild && obj === rebuild.obj) obj.groups = [...(obj.groups ?? []), { start: rebuild.from, end, label }];
    else if ((!stamped || obj !== only) && !stampedSet.has(obj.id)) obj.groups = [...(obj.groups ?? []), { start: before, end, label }];
  }
  // --- I22. A rerun or a replace matches each new part to an old one of the same name. The match keeps the old
  // handle, place, and name, with a new history. A new name is a new object. An old name with no new part leaves
  // the plate, and the reply names it.
  let object = out.done!.object;
  const replaced: string[] = [];
  const removed: string[] = [];
  const removedNames: string[] = [];
  const repositioned = new Set<string>();
  /** --- API 1.16. Each new part's id and the old handle it took: what the assemblies the run built name. */
  const handed = new Map<string, string>();
  /** What this run said of its parts, before they take what a person had set. */
  const looks: Record<string, Looks> = Object.fromEntries(created.flatMap((id) => { const part = this.find(id); return part ? [[id, looksOf(part)]] : []; }));
  const fits = this.assemblies.flatMap((row) => (row.fits ?? []).filter((fit) => created.includes(fit.a) && created.includes(fit.b)));
  // The loops as they stood, before a part that is taken off the plate takes its own along, and what their parts are
  // called. The new run's own, still under its new ids, are not among them.
  const loopsBefore = replacing ? this.liveAssemblies().flatMap((row) => row.closures ?? []).filter((row) => !created.includes(row.a.member) && !created.includes(row.b.member)) : [];
  const namesBefore = new Map(loopsBefore.flatMap((row) => [row.a.member, row.b.member]).map((id) => [id, this.find(id)?.name ?? id]));
  if (replacing) {
    const old = replacing.stored.objects.filter((id) => !created.includes(id) && this.find(id));
    const used = new Set<string>();
    const next: string[] = [];
    for (const newId of created) {
      const oldId = taking.get(newId);
      if (oldId === undefined || !this.find(oldId)) {
        next.push(newId);
        continue;
      }
      used.add(oldId);
      looks[oldId] = looks[newId] ?? {};
      const said = replacing.stored.looks?.[oldId];
      if (asItWas.has(newId)) await this.keepOwn(oldId, newId, placed.has(newId), modelPlaced.has(newId), rebuild!.run.id, said);
      else await this.takeOver(oldId, newId, !placed.has(newId), !modelPlaced.has(newId), rebuild?.run.before === null && rebuild.obj.id === oldId, said);
      handed.set(newId, oldId);
      if (modelPlaced.has(newId)) repositioned.add(oldId);
      if (object === newId) object = oldId;
      replaced.push(oldId);
      next.push(oldId);
    }
    for (const oldId of old) {
      if (used.has(oldId)) continue;
      const gone = this.find(oldId)?.name ?? oldId;
      if ((await this.objectRemove(oldId).catch(() => ({ ok: false }))).ok !== false) {
        removed.push(oldId);
        removedNames.push(gone);
      }
    }
    // The old parts' tools, kept while the parts were replaced one by one.
    await this.sweepTools();
    created.splice(0, created.length, ...next);
  }
  // --- API 1.16. The assemblies the new run built take the place of the old run's, under the old handles, with their
  // joints and couplings (src/recipe/rerun-assembly.ts).
  if (handed.size) this.assemblies = rerunAssemblies(this.assemblies, handed, replacing?.stored.fits);
  const lost = lostLoopsSentence(lostLoops(loopsBefore, this.liveAssemblies(), new Set(replacing?.stored.objects)), (id) => namesBefore.get(id) ?? id);
  const loopWarnings = lost ? [`${lost} Close ${/ \d+ loops /.test(lost) ? "them" : "it"} in the recipe (s.close_loop), or again with model_place {loop}.`] : [];
  // A replaced part can have a new assembled pose. Refresh its stored parent offset (and its children's offsets)
  // after all replacements, so a later solve does not put it back at the previous recipe's pose.
  if (repositioned.size) {
    this.assemblies = this.assemblies.map((assembly) => ({ ...assembly, members: assembly.members.map((member) => {
      if (member.parent === null || (!repositioned.has(member.object) && !repositioned.has(member.parent))) return member;
      const part = this.find(member.object);
      const parent = this.find(member.parent);
      if (!part || !parent) return member;
      const actual = relativePose(parent.modelPose, part.modelPose);
      const evaluated = evaluateMember(member, this.params).member;
      if (samePose(memberPose(evaluated), actual)) return member;
      const fields = memberFields(actual);
      const keep = (old: number[], now: number[], texts: (string | null)[] | undefined): [string | null, string | null, string | null] | undefined => {
        if (!texts) return undefined;
        const result = texts.map((text, i) => Math.abs(old[i]! - now[i]!) < 1e-6 ? text : null) as [string | null, string | null, string | null];
        return result.some((text) => text !== null) ? result : undefined;
      };
      const offset = keep(evaluated.offset, fields.offset, member.exprs?.offset);
      const turn = keep(evaluated.turn, fields.turn, member.exprs?.turn);
      return { ...member, ...fields, exprs: offset || turn ? { ...(offset ? { offset } : {}), ...(turn ? { turn } : {}) } : undefined };
    }) }));
  }
  const fresh = created.filter((id) => !replaced.includes(id));
  // --- Kept with the project when the run made objects: the source as it built, these parameters, its data, and
  // what it made. A run of the same name without object leaves an earlier run's parts as they were, under their own
  // entry, and says how to replace them.
  let earlier: string | undefined;
  if (created.length && !replacing) {
    const prior = this.rustRecipes.get(name);
    const left = prior?.objects.filter((id) => this.find(id)?.rustRecipe === name) ?? [];
    if (prior && left.length) {
      const key = `${name}@${left[0]}`;
      this.rustRecipes.set(key, { ...prior, objects: left });
      for (const id of left) this.find(id)!.rustRecipe = key;
      earlier = `${left.join(", ")} from an earlier run of ${name} ${left.length === 1 ? "is" : "are"} still on the plate. To replace ${left.length === 1 ? "it" : "them"} instead, pass object:"${left[0]}" with the source.`;
    }
  }
  const data = dataUsed.size ? Object.fromEntries(dataUsed) : undefined;
  const footprints = Object.keys(footprintsUsed).length ? footprintsUsed : undefined;
  // --- D1. Every apply that reached done is a draft: kept under its name with its source's hash and order, and the
  // parts it changed. One that made parts is the entry those parts name; one that only changed parts is kept beside
  // an entry whose parts are still on the plate, as `<name>@<part>`.
  const sha256 = bodyHash(built.source);
  const changed = [...touched].filter(([id, before]) => (this.find(id)?.tree?.current ?? null) !== before).map(([id]) => id);
  const entry: RustRecipe = { source: built.source, params, objects: [...created], ...(data ? { data } : {}), ...(footprints ? { footprints } : {}), ...(file ? { path: file.path } : {}), sha256, at: (this.recipeSeq += 1), ...(changed.length ? { changed } : {}), ...(plugin ? { plugin: { id: plugin.id, version: plugin.version, sha256: plugin.sha256 } } : {}), ...(usedIngredients.length ? { ingredients: resolved.used } : {}), ...(usedPins ? { uses: usedPins } : {}), ...saidOf(created, looks, fits, handed) };
  this.recipePreviewHashes.delete(name);
  this.recipePreviewSources.delete(name);
  let entryKey: string | null = null;
  if (created.length) entryKey = key;
  else if (changed.length) {
    const live = this.rustRecipes.get(key)?.objects.some((id) => this.find(id)?.rustRecipe === key);
    entryKey = live ? `${key}@${changed[0]}` : key;
  }
  if (entryKey && name !== "plugin_check") this.rustRecipes.set(entryKey, entry);
  // Only what the run made names it: a rerun replaces those. A part it changed keeps the steps as one undo step.
  for (const id of created) {
    const obj = this.find(id);
    if (obj) obj.rustRecipe = key;
  }
  if (this.recipeCheckpoints.delete(name)) {
    if (this.previousAutosave?.checkpoints) delete this.previousAutosave.checkpoints[name];
    this.autosaveDirty = true;
    this.flushAutosave();
    await this.autosaveSettled();
  }
  // --- recipe_run {keep}: what this apply proves about the plugin it is kept as (run-proof.ts). A run that could
  // checkpoint, one asked to mesh at its end (its steps skip a guard), one with a late parameter (the check refuses
  // it), a resumed run and a rebuild prove nothing the check could use: the check then makes its dry run.
  const givenPart = objectArg !== undefined ? this.find(objectArg) : undefined;
  const proof: RunProof | undefined = input.keep !== undefined && !checkpoint && !mayCheckpoint && !rebuild && input.meshAtEnd !== true && !out.lateParams?.length
    ? {
        text: proofText(builtText(built.source, resolved.suffix)),
        params: structuredClone(params),
        data: Object.fromEntries([...dataUsed].map(([key, row]) => [key, proofData(row.value)])),
        ...(objectArg !== undefined ? { object: objectArg } : {}),
        ...(givenPart?.tree ? { treeKey: givenPart.tree.key } : {}),
        from: objectArg !== undefined ? touched.get(objectArg) ?? null : null,
        environment: environmentHash,
        plateOthers,
        context: JSON.stringify(start.context),
        runMs: out.ms,
      }
    : undefined;
  if (plateBefore && this.recipeRemembered) {
    this.undoStack.push(plateBefore);
    if (this.undoStack.length > 32) this.undoStack.shift();
    this.plateKeep.soon();
    this.redoStack = [];
  }
  this.recipeRemembered = false;
  // docs/plan-kicad-parts.md section 8: `//! kicad: smd|tht` ends the run with the KiCad model check on what it built.
  const kicad = await this.recipeKicad(built.source, object, created, { ...params, ...picked }, ranFootprint);
  const nuggets = rerun || rebuild ? [] : this.harvest(key, built.source, refused, refusedArgs, plugin, input.params && typeof input.params === "object" ? (input.params as Record<string, unknown>) : undefined, typeof input.preset === "string" ? input.preset : undefined);
  return {
    ok: true,
    object,
    metrics: out.done!.metrics,
    ...(fresh.length ? { created: fresh } : {}),
    ...(replaced.length ? { replaced } : {}),
    ...(removed.length ? { removed } : {}),
    ...(removedNames.length ? { removedNames } : {}),
    ...(data ? { data: Object.fromEntries([...dataUsed].map(([key, row]) => [key, { sha256: row.sha256, bytes: row.bytes }])) } : {}),
    ...(footprints ? { footprints } : {}),
    recipe: key,
    ...(stamped ? { step: { run: stamped.id, steps: stamped.ids.length } } : {}),
    ...(rebuilt ? { rebuilt } : {}),
    ...report,
    ...(removedNames.length ? { notes: [...(report.notes ?? []), removedNames.length === 1 ? `${removedNames[0]} is no longer in the recipe.` : `${removedNames.join(", ")} are no longer in the recipe.`] } : {}),
    // docs/plan-kicad-parts.md section 9 (5.3): the earlier run's parts left on the plate lead the warnings, where a
    // client looks, not a field of the reply's body.
    ...(earlier || loopWarnings.length ? { warnings: [...(earlier ? [earlier] : []), ...(report.warnings ?? []), ...loopWarnings] } : {}),
    ...(nuggets.length && input.keep === undefined ? { nuggets } : {}),
    ...(kicad ? { kicad } : {}),
    ...(await this.keepRun(input.keep, entryKey, built.source, name, objectArg, resolved.used, objectArg !== undefined ? touched.get(objectArg) ?? null : null, data, proof)),
  };
}

/** A plugin file's text as `pluginFile` answers it: the parsed file, or why it cannot be read. */
function fileOf(text: string): { file: PluginFile; note?: string } | { reason: string } {
  const file = parsePlugin(text);
  return "reason" in file ? file : { file };
}

/** What the recipe that runs a plugin hands its nested run (API 1.16). */
interface NestedCaller {
  /** The runs around the new one, outermost first, the caller last. */
  stack: string[];
  pins: PluginPins;
  deadline: number;
  limits: RecipeLimits;
  meta?: CallMeta;
}

/**
 * --- Recipe API 1.16 (docs/plan-plugin-recipes.md). A recipe's `plugin_run`: the kept plugin `args.plugin` runs inside
 * the recipe's run, as a run of its own (its build, its parameters, its own parts only), within the time and calls the
 * outer run has left. The code is the pinned version, an asked one, or the library's current (`pickPluginCode`); a
 * plugin marked imported, which no person has run yet, or one from a read-only library never runs from inside another.
 * A refusal comes back to the recipe as its `Err` with nothing of the nested run left; the parts of one that reached
 * done are the recipe's from then on.
 */
async function pluginRunNested(this: Session, args: Record<string, unknown>, caller: NestedCaller): Promise<{ reply: RecipeReply; made: string[]; used: Map<string, PluginCode>; notes: string[] }> {
  const no = (error: string): { reply: RecipeReply; made: string[]; used: Map<string, PluginCode>; notes: string[] } => ({ reply: { ok: false, error: error }, made: [], used: new Map(), notes: [] });
  const ask = readPluginRun(args);
  if ("reason" in ask) return no(ask.reason);
  const loop = nestingRefusal(caller.stack, ask.id);
  if (loop) return no(loop);
  const dir = pluginsDir();
  const codeOf = (file: PluginFile): PluginCode => ({ version: file.header.version, sha256: file.sha256, text: file.text });
  const picked = pickPluginCode(ask, caller.pins[ask.id], {
    project: (sha256) => {
      const text = this.projectPlugins.get(sha256);
      const file = text === undefined ? null : parsePlugin(text);
      return file && !("reason" in file) && file.header.plugin === ask.id && file.sha256 === sha256 ? codeOf(file) : null;
    },
    library: (version) => {
      const file = readPlugin(ask.id, dir, version);
      return file && !("reason" in file) && file.matches ? codeOf(file) : null;
    },
    olderVersions: () => olderVersions(ask.id, dir),
  });
  if ("reason" in picked) {
    const edited = readPlugin(ask.id, dir);
    if (edited && !("reason" in edited) && !edited.matches) return no(`${ask.id}.rs was changed outside the app. Run it once on its own (recipe_run {plugin:"${ask.id}"}) so it is kept as a new version, then run this recipe again.`);
    if (readExtra(ask.id)) return no(`${ask.id} is in a read-only library, and a recipe runs only plugins of your own library. Import it (nugget {action:"import"}) and run it once in the app's Plugins panel, then run this recipe again.`);
    return no(picked.reason);
  }
  const file = parsePlugin(picked.code.text);
  if ("reason" in file) return no(file.reason);
  const h = file.header;
  if (h.kind === "animation") return no(`${h.title} is an animation; a recipe runs plugins that make parts.`);
  if (h.target === "object") return no(`${h.title} changes a part it is given, and a plugin run from a recipe makes its own parts, so it did not run.`);
  const verdict = apiVerdict(h.api, this.crateLevels());
  if (!verdict.ok) return no(verdict.reason);
  // --- Trust (D11.6). A plugin from someone else is shown to a person before its first run, in the app. One that is
  // still marked imported never runs hidden inside another, over MCP or in the app.
  const mark = this.importMarks()[ask.id];
  const current = mark ? readPlugin(ask.id, dir) : null;
  if (mark && (mark.sha256 === file.sha256 || (current && !("reason" in current) && current.sha256 === file.sha256))) {
    return no(`${h.title} was imported and no person has run it yet, so it does not run from inside another plugin. Run it once from the app's Plugins panel, where its code is shown, then run this recipe again.`);
  }
  const limits = nestedLimits(caller.limits, caller.deadline);
  if ("reason" in limits) return no(limits.reason);
  let out: Record<string, unknown>;
  try {
    const frame: NestedFrame = { stack: caller.stack, pins: caller.pins, deadline: caller.deadline, spent: limits.spent!, code: picked.code };
    out = await this.recipeRun({ plugin: ask.id, params: ask.params, timeoutS: limits.timeoutS, [NESTED]: frame }, caller.meta);
  } catch (err) {
    return no(nestedRefusal(h.title, err instanceof Error ? err.message : String(err)));
  }
  const notes = ((out.notes ?? []) as string[]).map((note) => `${ask.id}: ${note}`);
  if (picked.note) notes.unshift(picked.note);
  if (out.ok !== true) return { ...no(nestedRefusal(h.title, String(out.reason ?? "The plugin failed."))), notes };
  const used = new Map<string, PluginCode>([[ask.id, picked.code], ...((out[NESTED] ?? []) as [string, PluginCode][])]);
  const { [NESTED]: _inner, notes: _notes, ...result } = out;
  return { reply: { ok: true, result }, made: (out.objects ?? []) as string[], used, notes };
}

/** --- D1. recipe_run {keep}: the apply that just reached done, saved as a plugin. A failed check is a sentence. */
async function keepRun(this: Session, keep: unknown, entryKey: string | null, source: string, name: string, objectArg: string | undefined, ingredients: Record<string, KeptIngredient>, objectFrom: number | null, data?: Record<string, RecipeData>, proof?: RunProof): Promise<Record<string, unknown>> {
  if (keep === undefined) return {};
  const k = (keep && typeof keep === "object" ? keep : {}) as { title?: unknown; description?: unknown };
  const saved = await this.pluginSave({ source, title: k.title, description: k.description, name, objectHint: objectArg, objectFrom, ingredients, ...(data ? { data } : {}), ...(proof ? { proof } : {}) });
  if ("reason" in saved) return { keepRefused: saved.reason };
  const row = entryKey ? this.rustRecipes.get(entryKey) : undefined;
  if (row) row.plugin = { id: saved.id, version: saved.version, sha256: saved.sha256 };
  if (row) this.promoteStamps(row, name, saved);
  return { kept: saved };
}

/**
 * --- Plugin steps (D8). A draft kept as a plugin: the steps it stamped on the parts it made or changed now name the
 * plugin, so a rebuild finds it. Another draft with the same code keeps its own name.
 */
function promoteStamps(this: Session, row: RustRecipe, name: string, saved: { id: string; version: number; sha256: string }): void {
  const recipe = name.split("@")[0]!;
  for (const id of new Set([...row.objects, ...(row.changed ?? [])])) {
    const obj = this.find(id);
    const tree = obj?.tree;
    if (!obj || !tree) continue;
    for (const node of tree.nodes.values()) {
      if (node.plugin?.version !== 0 || node.plugin.sha256 !== row.sha256 || node.plugin.plugin !== recipe) continue;
      obj.tree = withNode(obj.tree!, node.id, { plugin: { ...node.plugin, plugin: saved.id, version: saved.version, sha256: saved.sha256 } });
    }
  }
}

/**
 * --- Plugins (docs/plan-recipe-plugins.md D12). This host's crate API: the current crate's level, read from the crate
 * the recipes build against (1.1 when it cannot be read; the crate's absence is recipe_run's sentence).
 */
function crateApi(this: Session): [number, number] {
  if (!this.recipeHost) this.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  const level = this.recipeHost.api();
  return [level[0], level[1]];
}

/** --- D12. The level of each major's crate this host builds against: the current one, and older majors shipped beside it. */
function crateLevels(this: Session): ApiLevel[] {
  if (!this.recipeHost) this.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  return this.recipeHost.levels();
}

/**
 * --- D4. Describe mode: the recipe built and run with `describe: true`. Each typed parameter is declared and gets its
 * default; the run ends at its first call, so nothing reaches the engine. A recipe that read its object and then
 * stopped (an unwrap of None) needs a part.
 */
async function recipeDescribe(this: Session, body: string, limitMs?: number): Promise<{ params: PluginParam[]; target: PluginTarget } | { reason: string }> {
  if (!this.recipeHost) this.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  const host = this.recipeHost;
  const ready = host.available();
  if (!ready.ok) return { reason: ready.reason };
  // The code alone: the data a plugin carries is never built.
  const code = splitPluginData(body).code;
  const resolved = resolveIngredients(code);
  if ("reason" in resolved) return resolved;
  const began = Date.now();
  const built = await host.build("plugin_check", code, true, resolved.suffix, limitMs);
  if (limitMs !== undefined && !built.ok && Date.now() - began >= limitMs) return { reason: `It took over ${limitMs / 1000} s to build, so the build was stopped: an imported plugin builds within ${limitMs / 1000} s.` };
  if (!built.ok || !built.exe) {
    const first = built.diagnostics[0];
    return { reason: built.reason ?? (first ? `line ${first.line}: ${first.message}` : "The recipe did not build.") };
  }
  const printer = this.printer();
  const start = { describe: true, params: {}, context: { units: "mm", host: "mcp", nativeGeometry: true, limits: { canAssemble: true, canCheckpoint: true, timeLimitS: 15 }, bedMm: [printer.bedX, printer.bedY, printer.bedZ], nozzleMm: this.library.nozzleMm } };
  const out = await host.run(built.exe, start, async () => ({ ok: false, error: "Describe mode makes no calls." }), { ...DEFAULT_LIMITS, timeoutS: 15 });
  if (!out.ok || !out.described) return { reason: out.reason ?? "The recipe did not describe its parameters." };
  const params = out.described.params.map((row) => {
    const { line: _line, ...param } = row;
    return param as unknown as PluginParam;
  });
  const target: PluginTarget = !out.described.readObject ? "new" : out.described.ended ? "either" : "object";
  return { params, target };
}

/** What a run said of its parts, under the handles they have now, for its record. */
function saidOf(parts: readonly string[], looks: Record<string, Looks>, fits: readonly Fit[], handed: ReadonlyMap<string, string>): Pick<RustRecipe, "looks" | "fits"> {
  const to = (id: string) => handed.get(id) ?? id;
  const said = Object.fromEntries(parts.flatMap((id) => (Object.keys(looks[id] ?? {}).length ? [[id, looks[id]!]] : [])));
  return { ...(Object.keys(said).length ? { looks: said } : {}), ...(fits.length ? { fits: fits.map((fit) => ({ ...fit, a: to(fit.a), b: to(fit.b) })) } : {}) };
}

/**
 * --- I22. The object `newId` takes the handle `oldId`: the old one leaves the plate, and the new one takes its handle,
 * its place in the list, its name and, unless the run placed it, its place on the plate and in the model.
 */
async function takeOver(this: Session, oldId: string, newId: string, keepPlace: boolean, keepModelPlace: boolean, keepOld = false, said: Looks = {}): Promise<void> {
  const old = this.find(oldId);
  const made = this.find(newId);
  if (!old || !made) return;
  // A rebuilt plugin part keeps the old object, its tree open, for one model_undo.
  if (keepOld && made.tree) {
    made.rebuiltFrom = { prior: old, tip: made.tree.current };
    // As many rebuilds back as there are plate steps, not every one since the session began.
    let back: PlateObject | undefined = made;
    for (let n = 0; back && n < 32; n += 1) back = back.rebuiltFrom?.prior;
    if (back?.rebuiltFrom) {
      const { prior } = back.rebuiltFrom;
      delete back.rebuiltFrom;
      await this.letGo(prior);
    }
  }
  const at = this.objects.indexOf(old);
  this.objects.splice(this.objects.indexOf(made), 1);
  this.objects.splice(at, 1, made);
  made.id = oldId;
  if (made.rebuiltFrom?.prior !== old) await this.letGo(old);
  made.name = old.name;
  // "Don't print" is the person's after the part is first made: a rerun never sets it again.
  if (old.dontPrint) made.dontPrint = true;
  else delete made.dontPrint;
  // A colour, glow or material the run set is the recipe's and stands. One it does not set is kept when a person set it
  // (docs/plan-kicad-parts.md, section 3), and goes when it is what the run before had said.
  for (const [key, value] of Object.entries(looksOf(old))) if (!(key in looksOf(made)) && !(key === "material" && made.look !== undefined) && !(key === "look" && made.material !== undefined) && !sameLook(value, said[key as keyof Looks])) Object.assign(made, { [key]: value });
  if (keepPlace) {
    made.orient = [...old.orient] as Mat3;
    made.scale = old.scale;
    made.centered = old.centered;
    made.offset = { ...old.offset };
  }
  if (keepModelPlace) {
    made.modelPose = copyPose(old.modelPose);
    if (old.frame !== undefined) made.frame = old.frame;
  }
  if (this.selected === newId) this.selected = oldId;
}

/**
 * The new part `newId` was built just as `oldId` had been, and `oldId` has steps or branches made by hand: it stays, on the
 * step it shows, under the new run's stamp, and where the new run set a place or a colour it takes that.
 */
async function keepOwn(this: Session, oldId: string, newId: string, place: boolean, modelPlace: boolean, runId: string, said: Looks = {}): Promise<void> {
  const old = this.find(oldId);
  const made = this.find(newId);
  const ran = old?.tree ? runsOnPath(old.tree).find((row) => row.id === runId) : undefined;
  const now = made?.tree ? runsOnPath(made.tree).at(-1) : undefined;
  if (!old?.tree || !made || !ran || !now) return;
  old.tree = markedRun(old.tree, ran.ids, now.id, now.stamp ?? null);
  for (const key of ["color", "glow", "material", "look"] as const) if (said[key] !== undefined && sameLook(old[key], said[key])) delete old[key];
  Object.assign(old, looksOf(made));
  if (place) {
    old.orient = [...made.orient] as Mat3;
    old.scale = made.scale;
    old.centered = made.centered;
    old.offset = { ...made.offset };
  }
  if (modelPlace) {
    old.modelPose = structuredClone(made.modelPose);
    if (made.frame !== undefined) old.frame = made.frame;
  }
  this.objects.splice(this.objects.indexOf(made), 1);
  await this.letGo(made);
  if (this.selected === newId) this.selected = oldId;
}

/**
 * --- Plugin steps (D8). Marks a run's nodes on the one part it made or changed: the whole path when it made the part
 * (the stamp on the root), else the steps after `before`. Returns the run, or null when the path does not hold it.
 */
function stampRun(this: Session, obj: PlateObject, before: number | null, made: boolean, stamp: Omit<PluginStamp, "fingerprint">, runId = randomUUID().slice(0, 8)): StampedRun | null {
  const tree = obj.tree;
  if (!tree) return null;
  const path = pathTo(tree, tree.current);
  const at = before === null ? -1 : path.indexOf(before);
  const ids = made ? path : at >= 0 ? path.slice(at + 1) : [];
  if (ids.length === 0) return null;
  const fingerprint = tree.nodes.get(tree.current)?.fingerprint ?? obj.solid?.fingerprint ?? null;
  obj.tree = markedRun(tree, ids, runId, { ...stamp, fingerprint });
  return runEndingAt(obj.tree, tree.current);
}

/**
 * --- Plugin steps (D9). The code a stamp names, by its hash: the project's own copy, else the library's file of that
 * hash (the current version or an older `<plugin>.vN.rs`), else a draft's kept source. A sentence when none is there,
 * when the project's copy was edited, or when the code needs a newer recipe API.
 */
function stampSource(this: Session, stamp: PluginStamp): { body: string; notes: string[]; title?: string; target?: PluginTarget; api?: string; ingredients?: Record<string, KeptIngredient> } | { reason: string; code?: ApiRefusalCode } {
  const notes: string[] = [];
  const current = stamp.version > 0 && isSlug(stamp.plugin) ? readPlugin(stamp.plugin) : null;
  const library = current && !("reason" in current) ? current : null;
  if (library && library.sha256 !== stamp.sha256 && library.header.version > stamp.version) {
    notes.push(`v${library.header.version} of ${stamp.plugin} is in your library; this rebuild runs v${stamp.version}, the code the step was built with.`);
  }
  let file: PluginFile | null = null;
  const copy = this.projectPlugins.get(stamp.sha256);
  if (copy !== undefined) {
    const parsed = parsePlugin(copy);
    if ("reason" in parsed || parsed.sha256 !== stamp.sha256) return { reason: "This project's copy of the plugin was changed outside the app. The part is kept as built; its values cannot change until the plugin is run again." };
    file = parsed;
  }
  if (!file && library?.sha256 === stamp.sha256) file = library;
  if (!file && stamp.version > 0 && isSlug(stamp.plugin)) {
    for (const version of olderVersions(stamp.plugin)) {
      const old = readPlugin(stamp.plugin, pluginsDir(), version);
      if (old && !("reason" in old) && old.sha256 === stamp.sha256) {
        file = old;
        break;
      }
    }
  }
  if (file) {
    const verdict = apiVerdict(file.header.api, this.crateLevels());
    if (!verdict.ok) return { reason: verdict.reason, code: verdict.code };
    return { body: file.body, notes, title: file.header.title, target: file.header.target, api: file.header.api };
  }
  const draft = [...this.rustRecipes.values()].filter((row) => row.sha256 === stamp.sha256).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  if (draft) return { body: draft.source, notes, ...(draft.ingredients ? { ingredients: draft.ingredients } : {}) };
  return { reason: "The plugin source is not in this project or your library. The part is kept as built; its values cannot change." };
}

/**
 * --- Plugin steps (D8). The steps `ids` of `from` built again, in order, on `obj`'s shown step, as an edit replays the
 * steps after the one it changed: one engine call, and a step that no longer builds is kept broken with the ones
 * under it. `renamed` maps the old steps the ops name (an edge of a step) to the new ones. Each keeps its name, and a
 * later plugin step its stamp.
 */
async function replaySteps(this: Session, obj: PlateObject, from: ModelTree, ids: readonly NodeId[], renamed: ReadonlyMap<NodeId, NodeId>): Promise<{ replayed: number; broken?: string } | { reason: string }> {
  const tree = obj.tree;
  if (!tree || ids.length === 0) return { replayed: 0 };
  const parent = tree.current;
  const fresh = this.reserveOn(tree.key, ids.length);
  const ops = replayOps(from, ids, fresh, renamed);
  let reply: Record<string, unknown>;
  try {
    reply = await this.treeCall(editRequest(tree.key, parent, fresh[0]!, ops[0]!, fresh.slice(1).map((id, i) => ({ id, op: ops[i + 1]! })), obj.stepTolerance || CHORD), "edit", this.replayBudgetMs(ids.length));
  } catch (err) {
    const lost = this.lostReply(err);
    if (lost) return { reason: String(lost.reason ?? "The engine stopped.") };
    throw err;
  }
  if (typeof reply.error === "string" && reply.error) return { reason: plainModelError(reply.error) };
  const { tree: next, broken } = replayedTree(obj.tree ?? tree, parent, fresh, ops, reply, from, ids);
  obj.tree = next;
  const solid = solidView(reply);
  if (solid) obj.solid = solid;
  obj.probes.clear();
  return { replayed: ids.length, ...(broken ? { broken: broken.error } : {}) };
}

/** Takes a recipe run back: objects it made leave the plate, parts it changed go back to the step they stood at. */
async function recipeRollback(this: Session, created: string[], touched: Map<string, number | null>, firstNew?: ReadonlyMap<string, number>): Promise<{ removed: string[]; restored: string[] }> {
  const removed: string[] = [];
  const restored: string[] = [];
  for (const id of [...created].reverse()) {
    if (!this.find(id)) continue;
    const value = await this.objectRemove(id).catch(() => ({ ok: false }));
    if (value.ok !== false) removed.push(id);
  }
  for (const [id, node] of touched) {
    const obj = this.find(id);
    if (!obj || node === null || (obj.tree?.current ?? null) === node) continue;
    const value = await this.gotoNode(obj, node).catch(() => ({ ok: false }));
    if (value.ok !== false) restored.push(id);
    // The steps the run added go too, so Redo does not walk into a run that was taken back.
    const from = firstNew?.get(id);
    if (value.ok === false || from === undefined || !obj.tree) continue;
    for (const child of [...obj.tree.nodes.values()].filter((row) => row.parent === node && row.id >= from)) obj.tree = dropped(obj.tree, child.id) ?? obj.tree;
  }
  return { removed, restored };
}

/** The methods this module adds to Session. */
export const recipeMethods = {
  recipeRun,
  pluginRunNested,
  keepRun,
  promoteStamps,
  crateApi,
  crateLevels,
  recipeDescribe,
  takeOver,
  keepOwn,
  stampRun,
  stampSource,
  replaySteps,
  recipeRollback,
};

export const recipeHandlers: Record<string, ToolHandler> = {
  recipe_run: (s, input, meta) => s.recipeRun(input, meta),
};
