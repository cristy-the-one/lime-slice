/**
 * The recipe protocol v1 host (docs/plan-recipes.md, docs/plan-recipe-plugins.md D16), shared by the MCP server and
 * the app. It holds no process and no file: a build goes through a `RecipeCompile` (the MCP writes the slot and runs
 * lust; the app asks its Tauri runner), and a run through a `RecipeSpawn` (a Node child process, or the runner's
 * events). The rest is the same for both: lust's diagnostics and its `auto` fix rounds, the start line, one call per
 * line and one reply per line back, the limits, refusals, `done`, describe mode, notes and late parameters.
 *
 * Nothing here knows the plate. Rollback and commit belong to the caller, which sees every call.
 */

/**
 * The MCP tools a recipe may call (S4). Each goes to the function its tool uses. `log`, `data` (recipe data by name,
 * R-A) and `pick` (a face or outline parameter resolved on the part, API 1.2, `src/recipe/picks.ts`) are the host's own.
 */
export const RECIPE_TOOLS: ReadonlySet<string> = new Set([
  "solid_new", "model_describe", "faces_find", "edges_find", "surface_at", "model_probe", "model_apply", "model_apply_batch",
  "model_check", "model_history", "measure", "model_place", "object_place", "section", "log", "data", "pick", "text_outline", "checkpoint", "mesh_at_end", "native_geometry",
  // --- API 1.11 (docs/plan-native-recipes.md 7.1): build what is queued on a part now.
  "flush",
  // --- API 1.16 (docs/plan-plugin-recipes.md): run a kept plugin inside this run, its parts handed back.
  "plugin_run",
  // --- API 1.27 (docs/plan-kicad-parts.md section 8): the footprint the run is for, as model_check {kicad} reads it
  // (`./footprint.ts`). It reads; it changes nothing.
  "footprint",
]);

/**
 * Animation scripts may only describe a rig, read it, and request its animation, never edit the plate. Recipe API 1.15
 * adds the reads of the rig at a pose (`rig_contact`, `rig_clearance`, `rig_angle`): they change nothing.
 */
export const ANIMATION_TOOLS: ReadonlySet<string> = new Set(["rig", "animate", "log", "progress", "data", "rig_contact", "rig_clearance", "rig_angle"]);

export interface RecipeLimits {
  /** Wall time for the run, kernel time included (unless `callsFree`). */
  timeoutS: number;
  /** How many calls that build or read something a run may make (`buildsNothing` are not among them). */
  maxCalls: number;
  /** Longest line the recipe may write, in bytes. */
  maxLineBytes: number;
  /**
   * The time the host spends answering a call is not counted against `timeoutS`: the limit is then the script's own
   * time. For runs where the host's answer is the work, as sampling an animation's frames is.
   */
  callsFree?: boolean;
  /** Wall time for the process as a whole, when it differs from `timeoutS`. What the app's runner enforces. */
  wallS?: number;
  /**
   * --- API 1.16. The calls a tree of runs has made, shared by a recipe and the plugins it runs (`src/recipe/nested.ts`):
   * `maxCalls` then bounds them all together.
   */
  spent?: { calls: number };
}

/**
 * A call that only says something of a part or to the person: a colour, glow, material, fit or line of the log. It builds
 * nothing and moves nothing.
 */
export function onlySays(tool: string, args: Record<string, unknown>): boolean {
  if (tool === "log") return true;
  const said = Object.keys(args).filter((key) => key !== "object");
  const words = tool === "model_place" ? ["colour", "glow", "fit"] : tool === "object_place" ? ["material"] : [];
  return said.length > 0 && said.every((key) => words.includes(key));
}

const PLACES = ["to", "assembly", "x", "y", "z", "turnX", "turnY", "turnZ", "joint"];
/**
 * A call that builds nothing: one that only says something, or that puts a part somewhere, on another part, or gives it
 * its joint. A model of many parts spends a fifth of its calls so. Neither is counted against `maxCalls`, and the time
 * limit still holds. The runner crate counts by the same rule (`builds_nothing`).
 */
export function buildsNothing(tool: string, args: Record<string, unknown>): boolean {
  if (tool !== "model_place") return onlySays(tool, args);
  const said = Object.keys(args).filter((key) => key !== "object" && key !== "compact");
  return said.length > 0 && said.every((key) => PLACES.includes(key) || ["colour", "glow", "glass", "fit"].includes(key));
}

/** From this share of `maxCalls` on, a run says how many it has made: before it is one part too many, not after. */
export const CALLS_NEAR = 0.75;
/** What a run near its limit of calls says, or null: in its progress while it runs, and in its reply. */
export function callsNear(made: number, limits: RecipeLimits): string | null {
  return made >= limits.maxCalls * CALLS_NEAR && made <= limits.maxCalls ? `${made} of the ${limits.maxCalls} calls a run may make` : null;
}

export const DEFAULT_LIMITS: RecipeLimits = { timeoutS: 30, maxCalls: 2000, maxLineBytes: 32 << 20 };
/** A film's keys go in one call, so a long one meets this first. The runner crate says the same (`line_bytes_sentence`). */
const lineTooLong = (maxLineBytes: number): string => `The recipe sent more than ${maxLineBytes / 1048576} MB in one call. Split it: an animation into shots, other data into several calls.`;

/** Why a run was stopped for time, including how to give it longer. The runner crate says the same words. */
export function recipeTimeoutReason(timeoutS: number): string {
  return `The recipe ran past its ${timeoutS} s limit and was stopped. Raise it with timeoutS (at most 600) or a //! budget: line in the recipe.`;
}

/**
 * An animation script: 30 s of its own time, as any recipe, and the host's sampling on top of it. The script only
 * names keys; the host then poses every frame and checks it for parts that cross, which for a long animation of a
 * large assembly is most of the time. With one limit over both, such an animation was stopped at 30 s with "The
 * recipe ran past its 30 s limit" although the script itself had run for a moment. Half an hour of wall time stays
 * as the stop for a run that never ends.
 */
export const ANIMATION_LIMITS: RecipeLimits = { ...DEFAULT_LIMITS, callsFree: true, wallS: 1800 };

/**
 * The memory a recipe may hold (D11.2), in bytes: 1 GiB, the app's runner's cap (`Limits::memory_bytes`,
 * crates/lime-recipe-runner). Both hosts build recipes with it as lust's `--max-memory` (lust 0.3.0), which stops the
 * program at the allocation that passes it. One fixed value: a limit is its own session in lust's daemon.
 */
export const RECIPE_MEMORY_BYTES = 1 << 30;

/** What a recipe stopped for its memory reads, from the MCP server and the app alike (the runner's `memory_sentence`). */
export function memorySentence(bytes: number): string {
  return `The recipe used more than ${Math.floor(bytes / (1 << 20))} MB of memory and was stopped.`;
}

/** lust's line when a program built with `--max-memory` passes its limit (lust-lang docs/sandbox.md); exit code 101. */
const MEMORY_STOP = /error\[L0532\]: this program was built with --max-memory (\d+)/;

/** The Plugins window keeps at most this many parts from one fresh run. */
export const MAX_APP_RECIPE_PARTS = 100;

/** One lust diagnostic, as `lust build --json` writes it, with the span's line in the recipe. */
export interface RecipeDiagnostic {
  code: string;
  message: string;
  line: number;
  col: number;
  fix: string;
  /** Byte edits in the recipe source; `auto` ones are safe to apply without review. */
  edits: { start: number; end: number; replacement: string; auto: boolean }[];
  /** True when the diagnostic is in lime-recipe, not the recipe. */
  inCrate?: boolean;
  /**
   * The rewrite lust carries for this reject (edits that are not `auto`: valid Rust that lust refuses, turned into
   * Rust it accepts; lust 0.3.0), as the lines to put in place. Each changes something a program can observe, so it
   * is shown, and applied only when the caller asks (`autofix: "all"`).
   */
  rewrite?: RecipeRewrite;
}

/** Lines of the recipe as an edit leaves them: put `with` in place of the `lines` lines that start at `line`. */
export interface RecipeRewrite {
  line: number;
  lines: number;
  with: string[];
}

export interface BuildResult {
  ok: boolean;
  diagnostics: RecipeDiagnostic[];
  /** The source that was built: the input with every applied edit (`auto` ones; with `autofix: "all"`, rewrites too). */
  source: string;
  /** How many rounds of edits were applied. */
  fixRounds: number;
  /** The codes of the rejects whose rewrite was applied (`autofix: "all"`), in the order applied. */
  rewrote?: string[];
  exe?: string;
  ms: number;
  reason?: string;
  /** Which program the build left: lust's optimised one (`--opt`, zig cc) or tinycc's. Unset when the host does not say. */
  compiler?: "opt" | "tcc";
  /**
   * The `s.apply` calls of the built text whose reply the recipe never reads, as lust marked them (`--mark-unread`).
   * Unset when lust was not asked: a lust older than 0.3.0, which has no such flag.
   */
  unread?: UnreadCall[];
}

/** A call the recipe made, as the caller sees it. */
export interface RecipeCallSite {
  id: number;
  tool: string;
  args: Record<string, unknown>;
  line: number;
  /** The call's column on that line, as `Location::caller()` reports it (lime-recipe sends it with every call). */
  col?: number;
}

/**
 * --- docs/plan-native-recipes.md 7.1, "What queues silently". The function whose unread results lust marks
 * (`lust build --json --mark-unread <fn>`): `s.apply`, the one call a host may hold back and build with others. lust
 * finds it by resolution, so a recipe's own `fn apply` is not it, and a call in lime-recipe itself (`lettering`'s) is
 * marked in the crate's file, which is not the recipe's.
 */
export const MARK_UNREAD_FN = "lime_recipe::Session::apply";

/** One unread call: where it reports its caller location, in the built text (1-based line and column). */
export interface UnreadCall {
  line: number;
  col: number;
}

/**
 * The caller's answer: the tool's result, or a refusal sentence (with any hint fields to pass on). `halt` ends the run
 * after this call without a failure (a partial dry run's step limit, I23): the recipe gets no reply and is stopped.
 */
export type RecipeReply = { ok: true; result: unknown; halt?: string } | { ok: false; error: string; extra?: Record<string, unknown>; fatal?: boolean };

export type RecipeCall = (call: RecipeCallSite) => Promise<RecipeReply>;

export interface RunOutcome {
  ok: boolean;
  /** `done` was reached: the object the recipe named and its metrics. */
  done?: { object: string; metrics: Record<string, unknown> };
  calls: number;
  /** The refused calls, with the recipe line of each. */
  refused: { id: number; tool: string; line: number; reason: string }[];
  /** Why the run failed, when it did. */
  reason?: string;
  /** The recipe line the failure points at: a panic's, or the last refused call's. */
  line?: number;
  /** The caller halted the run after a call (RecipeReply.halt): why, and that call's id and recipe line. */
  halted?: { reason: string; id: number; line: number };
  exitCode?: number | null;
  stderr: string;
  ms: number;
  /** The recipe's own notes that are not calls: a value held inside its range, say (lime-recipe 1.1). */
  notes?: string[];
  /** Parameters declared after the first call, with their lines: a form drawn before the run could not show them. */
  lateParams?: { name: string; line: number }[];
  /**
   * The number parameters the run read (recipe API 1.26), each once in the order first read: its declaration, its
   * provenance (`source`, `tolerance`, `estimated`) and the `value` used (docs/plan-kicad-parts.md D12).
   */
  readParams?: Record<string, unknown>[];
  /**
   * Describe mode (`start.describe`): the parameters in declared order, whether the recipe read its object, and the
   * line of the first call, where describe mode ended.
   */
  described?: { params: Record<string, unknown>[]; readObject: boolean; ended: boolean; line?: number };
}

/** How many rounds of lust's `auto` edits a build applies before it gives up. */
export const MAX_FIX_ROUNDS = 3;
/** How many rounds a build asked for the rewrites too (`autofix: "all"`) applies: one closure of a table a round. */
export const MAX_REWRITE_ROUNDS = 8;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The length of `text` in UTF-8 bytes. */
export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** A panic line, rustc's form: `thread 'main' (123) panicked at path:line:col:` then the message. */
export function panicOf(stderr: string): { line: number; message: string } | null {
  // Windows writes `src\\main.rs` and CRLF line ends.
  const m = /panicked at ([^\r\n]*?):(\d+):(\d+):\r?\n([^\r\n]*)/.exec(stderr);
  return m ? { line: Number(m[2]), message: m[4]! } : null;
}

/** One `lust build --sandbox --json` of the text in a slot: its exit code and output, and the file it built. */
export interface CompileResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The program, when the build made one. */
  exe?: string;
  /** The path of the slot's `main.rs`, which lust's diagnostics name. */
  main: string;
  /** Which program the build left (`BuildResult.compiler`). */
  compiler?: "opt" | "tcc";
  /** True when lust was asked to mark unread `s.apply` calls (`MARK_UNREAD_FN`): its stdout then lists them. */
  marked?: boolean;
}

/** The text lust builds: the recipe, then its ingredients (`suffix`) on lines of their own, as `buildRecipe` joins them. */
export function builtText(source: string, suffix = ""): string {
  if (!suffix) return source;
  return (source.endsWith("\n") ? source : `${source}\n`) + suffix;
}

/** Writes `text` as the slot's `main.rs` and builds it. */
export type RecipeCompile = (text: string) => Promise<CompileResult>;

/**
 * Builds `source` through `compile`. With `autofix`, applies lust's `auto` edits and builds again, up to three rounds.
 * With `autofix: "all"` it also applies the rewrites lust carries for rejects (edits that are not `auto`), up to
 * eight rounds (a table of closures takes one round a closure), and names their codes in `rewrote`; without it, a
 * reject that carries a rewrite comes back with the lines it would become (`RecipeDiagnostic.rewrite`).
 * `suffix` (the recipe's ingredients, I10) is built after the source on lines of its own; lust's edits never reach
 * it, and `source` in the result is the recipe without it. `source` is expected LF-only (lust's edits are byte offsets
 * in LF text).
 */
export async function buildRecipe(compile: RecipeCompile, source: string, autofix: boolean | "all", suffix = ""): Promise<BuildResult> {
  const started = Date.now();
  let current = source;
  const rewrote: string[] = [];
  const told = () => (rewrote.length ? { rewrote } : {});
  for (let round = 0; ; round += 1) {
    const own = current.endsWith("\n") || !suffix ? current : `${current}\n`;
    const ownLines = own.split("\n").length - 1;
    const ownBytes = utf8Bytes(own);
    const r = await compile(suffix ? own + suffix : current);
    const diagnostics = parseDiagnostics(r.stdout, r.main).map((d) => (suffix && (d.line > ownLines || d.edits.some((e) => e.end > ownBytes)) ? { ...d, edits: [] } : d));
    if (r.code === 0) {
      return { ok: true, diagnostics, source: current, fixRounds: round, ...told(), ...(r.exe ? { exe: r.exe } : {}), ...(r.compiler ? { compiler: r.compiler } : {}), ...(r.marked ? { unread: parseUnread(r.stdout, r.main, suffix ? own + suffix : current) } : {}), ms: Date.now() - started };
    }
    if (diagnostics.length === 0) {
      return { ok: false, diagnostics, source: current, fixRounds: round, ...told(), ms: Date.now() - started, reason: `lust failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}` };
    }
    const all = autofix === "all" && round < MAX_REWRITE_ROUNDS ? applyAllEdits(current, diagnostics) : null;
    const fixed = all ? all.source : autofix && round < MAX_FIX_ROUNDS ? applyAutoEdits(current, diagnostics) : null;
    if (fixed === null || fixed === current) {
      // What is left carries its rewrite as lines, for a caller that would rather make the change itself.
      const shown = diagnostics.map((d) => {
        const rewrite = d.edits.some((e) => !e.auto) ? rewriteOf(current, d.edits) : null;
        return rewrite ? { ...d, rewrite } : d;
      });
      return { ok: false, diagnostics: shown, source: current, fixRounds: round, ...told(), ms: Date.now() - started };
    }
    if (all) rewrote.push(...all.rewrote);
    current = fixed;
  }
}

/** What a running recipe process reports to the host. */
export interface RecipeProcessEvents {
  /** Text the recipe wrote to stdout, in chunks of any size. */
  stdout(chunk: string): void;
  /** Text the recipe wrote to stderr. */
  stderr(chunk: string): void;
  /**
   * The process ended and its output was read. `reason` is set when the process's own runner stopped it (a memory cap
   * or a limit the runner enforces); it becomes the run's reason.
   */
  exit(code: number | null, reason?: string): void;
  /** The process could not start, or broke. */
  error(message: string): void;
}

/** A started recipe process, as the host drives it. */
export interface RecipeProcess {
  /** Writes one line (the newline is added). */
  write(line: string): void;
  /** Closes the recipe's stdin. */
  closeInput(): void;
  kill(): void;
}

/** Starts the built recipe, with an empty environment, reporting through `events`. */
export type RecipeSpawn = (events: RecipeProcessEvents) => RecipeProcess;

/**
 * Runs a built recipe: the start line, then each call through `call`, until `done`, an exit, or a limit.
 */
export function runRecipe(spawn: RecipeSpawn, start: Record<string, unknown>, call: RecipeCall, limits: RecipeLimits = DEFAULT_LIMITS, signal?: AbortSignal, onProgress?: (fraction: number, message: string) => void): Promise<RunOutcome> {
  const started = Date.now();
  const refused: RunOutcome["refused"] = [];
  let calls = 0;
  /** The calls that count against the limit: this run's, and those of the tree of runs it is part of (`spent`). */
  let counted = 0;
  const spent = limits.spent ?? { calls: 0 };
  /** The run a person started, not a plugin inside it: the one whose reply is read. */
  const outermost = spent.calls === 0 && start.kind !== "animation";
  let stderr = "";
  let buffer = "";
  let failure: { reason: string; line?: number } | null = null;
  let halted: RunOutcome["halted"];
  let done: RunOutcome["done"];
  const notes: string[] = [];
  const lateParams: { name: string; line: number }[] = [];
  const readParams = new Map<string, Record<string, unknown>>();
  const described: NonNullable<RunOutcome["described"]> | undefined = start.describe === true ? { params: [], readObject: false, ended: false } : undefined;
  let queue: Promise<void> = Promise.resolve();
  let child: RecipeProcess | null = null;
  let settled = false;
  return new Promise((resolve) => {
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const panic = panicOf(stderr);
      const lastRefused = refused[refused.length - 1];
      let reason = failure?.reason ?? halted?.reason;
      let line = failure?.line ?? halted?.line;
      const near = outermost ? callsNear(spent.calls, limits) : null;
      if (near) notes.push(`This run made ${near}. One more part can be too many, and a run past the limit is taken back whole: s.apply_many makes several cuts in one call, and what only says something of a part or puts it in its place is not counted.`);
      const extra = { ...(notes.length ? { notes } : {}), ...(lateParams.length ? { lateParams } : {}), ...(readParams.size ? { readParams: [...readParams.values()] } : {}), ...(described ? { described } : {}) };
      // Describe mode ends at the first call or at done; a panic after the recipe read its object means it needs one.
      if (described && !failure && (described.ended || (described.readObject && panic))) {
        resolve({ ok: true, calls, refused, exitCode: code, stderr: stderr.slice(-4000), ms: Date.now() - started, ...extra });
        return;
      }
      if (!reason && !done) {
        if (panic && lastRefused?.tool === "pick" && lastRefused.line === panic.line) {
          // --- API 1.2. A pick the recipe unwrapped: the pick's own sentence is the reason, not the panic around it.
          reason = lastRefused.reason;
          line = panic.line;
        } else if (panic) {
          reason = `The recipe panicked at line ${panic.line}: ${panic.message}`;
          line = panic.line;
        } else if (code === 101 && MEMORY_STOP.test(stderr)) {
          // The limit lust built into the program (`--max-memory`): the sentence the app's runner says for its cap.
          reason = memorySentence(Number(MEMORY_STOP.exec(stderr)![1]));
        } else if (/error\[L0532\]/.test(stderr)) {
          reason = stderr.trim().split("\n").find((l) => l.includes("L0532")) ?? "The sandbox stopped the recipe.";
        } else {
          reason = `The recipe ended without done (exit ${code}).`;
        }
        if (line === undefined && lastRefused) line = lastRefused.line;
      }
      resolve({ ok: !reason && !!done, ...(done ? { done } : {}), calls, refused, ...(reason ? { reason } : {}), ...(line !== undefined ? { line } : {}), ...(halted && !failure ? { halted } : {}), exitCode: code, stderr: stderr.slice(-4000), ms: Date.now() - started, ...extra });
    };
    const kill = () => child?.kill();
    const stop = (reason: string, line?: number) => {
      if (!failure) failure = { reason, ...(line !== undefined ? { line } : {}) };
      kill();
    };
    // The limit as a budget, so it can stand still while the host answers a call (`callsFree`).
    let leftMs = limits.timeoutS * 1000, armedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (settled) return;
      armedAt = Date.now();
      timer = setTimeout(() => stop(recipeTimeoutReason(limits.timeoutS)), Math.max(0, leftMs));
    };
    const hold = () => {
      clearTimeout(timer);
      leftMs -= Date.now() - armedAt;
    };
    arm();
    const onAbort = () => stop("The recipe was cancelled.");
    signal?.addEventListener("abort", onAbort, { once: true });
    const reply = (text: string) => child?.write(text);
    const handle = async (line: string): Promise<void> => {
      if (failure || halted || done || line.trim() === "") return;
      if (utf8Bytes(line) > limits.maxLineBytes) return stop(lineTooLong(limits.maxLineBytes));
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return stop(`The recipe wrote a line that is not JSON: ${line.slice(0, 120)}`);
      }
      // Lines that are not calls take no reply (lime-recipe 1.1): describe mode, notes, late parameters.
      if (msg.describe && typeof msg.describe === "object") {
        const d = msg.describe as Record<string, unknown>;
        if (!described) return stop("The recipe wrote a describe line outside describe mode.");
        if (d.param && typeof d.param === "object") described.params.push({ ...(d.param as Record<string, unknown>), ...(typeof d.line === "number" ? { line: d.line } : {}) });
        if (d.object === true) described.readObject = true;
        if (d.end === true) {
          described.ended = true;
          if (typeof d.line === "number") described.line = d.line;
          kill();
        }
        return;
      }
      if (msg.progress && typeof msg.progress === "object") {
        const progress = msg.progress as Record<string, unknown>;
        if (typeof progress.fraction === "number" && Number.isFinite(progress.fraction)) {
          onProgress?.(Math.max(0, Math.min(1, progress.fraction)), String(progress.message ?? "").slice(0, 400));
        }
        return;
      }
      // --- API 1.2. `s.refuse(sentence)`: the recipe ends the run with its own plain reason, taken back like a refusal.
      if (msg.refuse && typeof msg.refuse === "object") {
        const r = msg.refuse as { reason?: unknown; line?: unknown };
        const text = String(r.reason ?? "").trim().slice(0, 400) || "The recipe refused.";
        return stop(text, typeof r.line === "number" ? r.line : undefined);
      }
      if (typeof msg.note === "string") {
        if (notes.length < 200) notes.push(msg.note.slice(0, 400));
        return;
      }
      // --- API 1.26. A number param as the run read it, with its provenance; a line that takes no reply.
      if (msg.param && typeof msg.param === "object" && !Array.isArray(msg.param)) {
        const row = msg.param as Record<string, unknown>;
        const name = typeof row.name === "string" ? row.name : "";
        if (name && (readParams.has(name) || readParams.size < 200)) readParams.set(name, row);
        return;
      }
      if (msg.late_param && typeof msg.late_param === "object") {
        const late = msg.late_param as { name?: unknown; line?: unknown };
        if (lateParams.length < 50) lateParams.push({ name: String(late.name ?? ""), line: typeof late.line === "number" ? late.line : 0 });
        return;
      }
      // --- API 1.11. `s.queue(on)`: silent queuing on or off for the rest of the run. Told to the caller as a call of
      // its own (`queue`), in order with the calls; it takes no reply and does not count.
      if (msg.queue && typeof msg.queue === "object") {
        const q = msg.queue as { silent?: unknown; line?: unknown };
        try {
          await call({ id: 0, tool: "queue", args: { silent: q.silent !== false }, line: typeof q.line === "number" ? q.line : 0 });
        } catch { /* A caller without a queue has nothing to turn off. */ }
        return;
      }
      if (msg.done && typeof msg.done === "object") {
        const d = msg.done as Record<string, unknown>;
        done = { object: typeof d.object === "string" ? d.object : "", metrics: (d.metrics && typeof d.metrics === "object" ? d.metrics : {}) as Record<string, unknown> };
        child?.closeInput();
        return;
      }
      const id = typeof msg.id === "number" ? msg.id : -1;
      const tool = typeof msg.call === "string" ? msg.call : "";
      const at = (msg.at && typeof msg.at === "object" ? msg.at : {}) as { line?: unknown; col?: unknown };
      const site: RecipeCallSite = { id, tool, args: (msg.args && typeof msg.args === "object" ? msg.args : {}) as Record<string, unknown>, line: typeof at.line === "number" ? at.line : 0, ...(typeof at.col === "number" ? { col: at.col } : {}) };
      calls += 1;
      if (!buildsNothing(tool, site.args)) { counted += 1; spent.calls += 1; }
      if (spent.calls > limits.maxCalls) return stop(spent.calls > counted ? `The recipe and the plugins it ran made more than ${limits.maxCalls} calls and were stopped.` : `The recipe made more than ${limits.maxCalls} calls and was stopped.`, site.line);
      let answer: RecipeReply;
      if (start.kind === "animation" && !ANIMATION_TOOLS.has(tool)) {
        answer = { ok: false, error: "An animation can only pose the assembly it was given." };
      } else if (start.kind !== "animation" && !RECIPE_TOOLS.has(tool)) {
        answer = { ok: false, error: `${tool || "(no call)"} is not a recipe call. A recipe may call: ${[...RECIPE_TOOLS].join(", ")}.` };
      } else {
        if (limits.callsFree) hold();
        try {
          answer = await call(site);
        } catch (err) {
          answer = { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        if (limits.callsFree) arm();
      }
      if (failure) return;
      if (!answer.ok && answer.fatal) return stop(answer.error, site.line);
      if (answer.ok && answer.halt) {
        halted = { reason: answer.halt, id, line: site.line };
        kill();
        return;
      }
      if (answer.ok) {
        reply(JSON.stringify({ id, ok: true, result: answer.result ?? null }));
      } else {
        // Native geometry is an optional acceleration; its recipe-side fallback handles a missing host.
        if (tool !== "native_geometry") refused.push({ id, tool, line: site.line, reason: answer.error });
        reply(JSON.stringify({ ...(answer.extra ?? {}), id, ok: false, error: answer.error }));
      }
    };
    child = spawn({
      stdout: (chunk) => {
        // Only the new piece is searched: a film's keys are one line of many megabytes.
        let from = 0, nl: number;
        while ((nl = chunk.indexOf("\n", from)) >= 0) {
          const line = buffer + chunk.slice(from, nl);
          buffer = "";
          from = nl + 1;
          queue = queue.then(() => handle(line));
        }
        buffer += chunk.slice(from);
        if (buffer.length > limits.maxLineBytes) stop(lineTooLong(limits.maxLineBytes));
      },
      stderr: (chunk) => {
        if (stderr.length < 64_000) stderr += chunk;
      },
      exit: (code, reason) => {
        if (reason && !failure) failure = { reason };
        void queue.then(() => finish(code));
      },
      error: (message) => stop(`The recipe could not start: ${message}`),
    });
    if (signal?.aborted) onAbort();
    else reply(JSON.stringify({ v: 1, ...start }));
  });
}

/** lust's `--json` lines, the diagnostics of the recipe file first. */
export function parseDiagnostics(stdout: string, mainPath: string): RecipeDiagnostic[] {
  const out: RecipeDiagnostic[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (d.kind !== "diagnostic" || d.severity !== "error") continue;
    const span = (d.span ?? {}) as Record<string, number>;
    const inCrate = typeof d.file === "string" && d.file !== mainPath && !d.file.endsWith("main.rs");
    out.push({
      code: String(d.code ?? ""),
      message: String(d.message ?? ""),
      line: span.line ?? 0,
      col: span.col ?? 0,
      fix: String(d.fix ?? ""),
      edits: inCrate ? [] : ((d.edits ?? []) as RecipeDiagnostic["edits"]),
      ...(inCrate ? { inCrate: true } : {}),
    });
  }
  return out.sort((a, b) => Number(!!a.inCrate) - Number(!!b.inCrate));
}

/**
 * lust's `unread_result` lines for `MARK_UNREAD_FN` in the recipe's file (`--mark-unread`, on a passing build): one
 * per call whose result the program never reads, at the place the call reports through `Location::caller()`.
 *
 * lust's span names the line and the byte column; a call reports the line and the column as rustc counts it for
 * `Location` (the display column: a tab is four wide, a wide character two). `text` is what was built, so each mark is
 * turned into the column its call will report: one per character before it on the line, four per tab. A mark with
 * anything else before it on its line (a character outside ASCII, a control character) is left out, since its width
 * is not known for sure here: that call is then built in its place, which is always right.
 */
export function parseUnread(stdout: string, mainPath: string, text: string): UnreadCall[] {
  const out: UnreadCall[] = [];
  let lines: string[] | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{") || !line.includes('"unread_result"')) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (d.kind !== "unread_result" || d.fn !== MARK_UNREAD_FN) continue;
    if (typeof d.file !== "string" || (d.file !== mainPath && !d.file.endsWith("main.rs"))) continue;
    const span = (d.span ?? {}) as Record<string, unknown>;
    if (typeof span.line !== "number" || typeof span.col !== "number") continue;
    lines ??= text.split("\n");
    const col = reportedColumn(lines[span.line - 1] ?? "", span.col);
    if (col !== null) out.push({ line: span.line, col });
  }
  return out;
}

/**
 * The column a call at byte column `byteCol` (1-based) of `line` reports as its caller location, or null when the
 * text before it holds a character whose width is not one or a tab's four.
 */
export function reportedColumn(line: string, byteCol: number): number | null {
  let col = 1;
  // Before the first character outside ASCII, a byte is a UTF-16 unit, so the byte column indexes the string.
  for (let i = 0; i < byteCol - 1; i += 1) {
    const c = line.charCodeAt(i);
    if (c === 9) col += 4;
    else if (c >= 0x20 && c < 0x7f) col += 1;
    else return null;
  }
  return col;
}

/**
 * The marks as the queue reads them (`src/recipe/queue.ts`): `line:col` of each unread call, or null when lust gave
 * none (`BuildResult.unread` unset), which turns silent queuing off.
 */
export function unreadKeys(unread: readonly UnreadCall[] | undefined): ReadonlySet<string> | null {
  return unread ? new Set(unread.map((u) => `${u.line}:${u.col}`)) : null;
}

type Edit = RecipeDiagnostic["edits"][number];

/** `bytes` with `edits` applied; they are in order, in bounds, and do not overlap. */
function spliced(bytes: Uint8Array, edits: readonly Edit[], from = 0, to = bytes.length): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = from;
  for (const e of edits) {
    parts.push(bytes.subarray(at, e.start), encoder.encode(e.replacement));
    at = e.end;
  }
  parts.push(bytes.subarray(at, to));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let n = 0;
  for (const p of parts) {
    out.set(p, n);
    n += p.length;
  }
  return out;
}

/** `edits` in order, or null when one is out of bounds or two overlap (two insertions at one place overlap too). */
function ordered(edits: readonly Edit[], length: number): Edit[] | null {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let before: Edit | null = null;
  for (const e of sorted) {
    if (e.start < 0 || e.end < e.start || e.end > length) return null;
    if (before && (e.start < before.end || (e.start === before.start && e.end === e.start && before.end === before.start))) return null;
    before = e;
  }
  return sorted;
}

/**
 * The whole lines of `source` that one diagnostic's `edits` change, and what they become: the edits of a diagnostic
 * go together. Null when it carries none, or they do not fit the text.
 */
export function rewriteOf(source: string, edits: readonly Edit[]): RecipeRewrite | null {
  const bytes = encoder.encode(source);
  const sorted = edits.length ? ordered(edits, bytes.length) : null;
  if (!sorted) return null;
  const first = sorted[0]!.start;
  const last = sorted[sorted.length - 1]!.end;
  let from = first;
  while (from > 0 && bytes[from - 1] !== 10) from -= 1;
  // To the end of the line that holds the last byte changed, its newline included.
  let to = last > first ? last - 1 : last;
  while (to < bytes.length && bytes[to] !== 10) to += 1;
  if (to < bytes.length) to += 1;
  const linesOf = (text: string) => (text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n"));
  let line = 1;
  for (let i = 0; i < from; i += 1) if (bytes[i] === 10) line += 1;
  return { line, lines: linesOf(decoder.decode(bytes.subarray(from, to))).length, with: linesOf(decoder.decode(spliced(bytes, sorted, from, to))) };
}

/**
 * `source` with the edits of every diagnostic applied, the rewrites that are not `auto` too (`autofix: "all"`): the
 * edits of one diagnostic together or not at all, and a diagnostic whose edits meet ones already taken left for the
 * next round. `rewrote` has the codes of the diagnostics taken that carried a rewrite. Null when there are none.
 */
export function applyAllEdits(source: string, diagnostics: RecipeDiagnostic[]): { source: string; rewrote: string[] } | null {
  const bytes = encoder.encode(source);
  let taken: Edit[] = [];
  const rewrote: string[] = [];
  const seen = new Set<string>();
  for (const d of diagnostics) {
    if (d.edits.length === 0) continue;
    const key = JSON.stringify(d.edits.map((e) => [e.start, e.end, e.replacement]));
    if (seen.has(key)) continue;
    seen.add(key);
    const next = ordered([...taken, ...d.edits], bytes.length);
    if (!next) continue;
    taken = next;
    if (d.edits.some((e) => !e.auto)) rewrote.push(d.code);
  }
  if (taken.length === 0) return null;
  return { source: decoder.decode(spliced(bytes, taken)), rewrote };
}

/** `source` with every `auto` edit applied (byte offsets, last first, each span once). Null when there are none. */
export function applyAutoEdits(source: string, diagnostics: RecipeDiagnostic[]): string | null {
  const edits = diagnostics.flatMap((d) => d.edits.filter((e) => e.auto));
  if (edits.length === 0) return null;
  const seen = new Set<string>();
  const unique = edits.filter((e) => {
    const key = `${e.start}:${e.end}:${e.replacement}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => b.start - a.start || b.end - a.end);
  let bytes = encoder.encode(source);
  for (const e of unique) {
    if (e.start < 0 || e.end > bytes.length || e.start > e.end) return null;
    const replacement = encoder.encode(e.replacement);
    const next = new Uint8Array(e.start + replacement.length + (bytes.length - e.end));
    next.set(bytes.subarray(0, e.start), 0);
    next.set(replacement, e.start);
    next.set(bytes.subarray(e.end), e.start + replacement.length);
    bytes = next;
  }
  return decoder.decode(bytes);
}
