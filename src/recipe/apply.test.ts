/**
 * The window's plugin run (src/recipe/apply.ts) follows the same strict rule as the MCP (7.4.0).
 * A refused queued step the recipe never reads fails the run. `//! strict: false` no longer opts
 * out: a source that carries it runs strict and gets one removal note. A nested run reads its own
 * file. A scripted runner, no lust.
 */
import { encodeSolid } from "../model-reply.ts";
import type { AppEngine, AppRunEnv } from "./app-calls.ts";
import type { AppPluginSources } from "./app-nested.ts";
import { runPluginFresh } from "./apply.ts";
import type { RecipeCall, RunOutcome } from "./host.ts";
import type { RecipeRunner } from "./rebuild.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2500)}`);
}

const REMOVED = "//! strict: false was removed after 7.5.1: this run is strict. Read or handle each queued step's result.";
const REFUSED = "A queued step was refused and the recipe never read it";
const MISSED = "The tool does not touch the part.";

const CODE = `use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(60.0, 20.0, 10.0)).unwrap();
    s.apply_later(&p, Json::obj().set("kind", "boolean").set("op", "cut")).unwrap();
    s.done(&p);
}
`;

function lineOf(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

const solid = {
  id: 1,
  ...encodeSolid({
    volumeMm3: 12000,
    positions: [0, 0, 0, 60, 0, 0, 0, 20, 0, 0, 0, 10, 60, 0, 10, 0, 20, 10],
    triangles: [0, 0],
    faces: [{ areaMm2: 1200 }, { areaMm2: 200 }],
    edges: [{ lengthMm: 60, points: [0, 0, 0, 60, 0, 0] }],
  }),
  fingerprint: { volumeMm3: 12000, faces: 2, edges: 1 },
};

let partN = 0;
const engine: AppEngine = {
  tree: async () => solid,
  open: async (request) => (request.call === "close" || request.call === "toolBox" ? {} : solid),
};
const env: AppRunEnv = {
  chordMm: 0.05,
  newPart: () => {
    partN += 1;
    return { id: `bar_${partN}`, key: `bar-tree-${partN}` };
  },
};

function stop(reason: string, calls: number): RunOutcome {
  return { ok: false, calls, refused: [], stderr: "", ms: 1, reason };
}

/** A recipe that makes a bar, queues a cut that misses it, and ends without reading the refusal. */
async function playMissed(source: string, call: RecipeCall, miss = true): Promise<RunOutcome> {
  const made = await call({ id: 1, tool: "solid_new", line: lineOf(source, "solid_new"), col: 5, args: { primitive: "box", dx: 60, dy: 20, dz: 10, name: "bar" } });
  if (!made.ok) return stop(made.error, 1);
  const object = String((made.result as { object?: string }).object ?? "");
  if (!miss) return { ok: true, done: { object, metrics: {} }, calls: 1, refused: [], stderr: "", ms: 1 };
  const cut = await call({
    id: 2,
    tool: "model_apply",
    line: lineOf(source, "apply_later"),
    col: 5,
    args: { object, queue: "later", probe: true, op: { kind: "boolean", op: "cut", primitive: "box", dx: 2, dy: 2, dz: 2, origin: [1000, 0, 0] } },
  });
  if (!cut.ok) return stop(cut.error, 2);
  return { ok: true, done: { object, metrics: {} }, calls: 2, refused: [], stderr: "", ms: 1 };
}

function runnerFor(play: (name: string, call: RecipeCall) => Promise<RunOutcome>): RecipeRunner {
  return {
    build: async (name) => ({ ok: true, diagnostics: [], source: name, fixRounds: 0, exe: name, ms: 1, unread: [] }),
    run: async (exe, _start, call) => play(exe, call),
  };
}

async function fresh(id: string, body: string, plugins?: AppPluginSources) {
  return runPluginFresh({
    part: null,
    plugin: { id, version: 1, sha256: "ab", api: "1.16" },
    body,
    params: {},
    context: { bedMm: [250, 210, 220], nozzleMm: 0.4 },
    recipes: runnerFor(async (name, call) => (name === "outer" ? playOuter(call) : playMissed(nestedFiles.get(name)?.body ?? body, call, name !== "loose-clean"))),
    engine,
    env,
    runId: "a1b2c3d4",
    ...(plugins ? { plugins } : {}),
  });
}

const pluginFile = (id: string, title: string, body: string) => [
  "//! ---",
  `//! plugin: ${id}`,
  `//! title: ${title}`,
  "//! version: 1",
  "//! description: A queued drop.",
  "//! author: Test",
  "//! api: 1.16",
  "//! target: new",
  "//! params: []",
  "//! ---",
  body,
].join("\n");

const nestedFiles = new Map<string, { title: string; body: string }>([
  ["bare-drop", { title: "Bare drop", body: CODE }],
  ["loose-drop", { title: "Loose drop", body: `//! strict: false\n${CODE}` }],
  ["loose-clean", { title: "Loose clean", body: "//! strict: false\nfn main() {}\n" }],
]);

function pluginSources(): AppPluginSources {
  return {
    sources: (id) => ({
      project: () => null,
      library: (version) => {
        const file = nestedFiles.get(id);
        if (!file || (version !== undefined && version !== 1)) return null;
        return { version: 1, sha256: `${id}${"ab".repeat(32)}`.slice(0, 64), text: pluginFile(id, file.title, file.body) };
      },
      olderVersions: () => [],
    }),
    untrusted: () => null,
  };
}

/** The outer recipe runs the two plugins that miss (both fail, strict), then the loose one that does not, and keeps that part. */
async function playOuter(call: RecipeCall): Promise<RunOutcome> {
  const loose = await call({ id: 1, tool: "plugin_run", line: 4, col: 5, args: { plugin: "loose-drop" } });
  const bare = await call({ id: 2, tool: "plugin_run", line: 6, col: 5, args: { plugin: "bare-drop" } });
  const clean = await call({ id: 3, tool: "plugin_run", line: 8, col: 5, args: { plugin: "loose-clean" } });
  if (!loose.ok) await call({ id: 4, tool: "log", line: 9, col: 5, args: { text: loose.error } });
  if (!bare.ok) await call({ id: 5, tool: "log", line: 10, col: 5, args: { text: bare.error } });
  if (!clean.ok) return stop(clean.error, 5);
  const object = String((clean.result as { object?: string }).object ?? "");
  return { ok: true, done: { object, metrics: {} }, calls: 5, refused: [], stderr: "", ms: 1 };
}

function reasonOf(outcome: { ok: boolean; reason?: string }): string {
  return outcome.ok ? "" : outcome.reason ?? "";
}

{
  const bare = await fresh("missed", CODE);
  const at = lineOf(CODE, "apply_later");
  const reason = reasonOf(bare);
  const buried = bare.notes.some((note) => note.includes("apply_later was refused"));
  check(
    "no header: an unread refused step fails the run, and nothing is kept",
    bare.ok === false && !buried && reason.includes(`${REFUSED}: line ${at} model_apply`) && reason.includes(MISSED) && !("kept" in bare),
    { ok: bare.ok, reason, notes: bare.notes },
  );
  const strictSource = `//! strict: true\n${CODE}`;
  const strict = await fresh("missed-strict", strictSource);
  const strictAt = lineOf(strictSource, "apply_later");
  check(
    "//! strict: true fails the run",
    strict.ok === false && reasonOf(strict).includes(`${REFUSED}: line ${strictAt} model_apply`) && !("kept" in strict),
    { ok: strict.ok, reason: reasonOf(strict), notes: strict.notes },
  );
  const opted = `  //! strict: false  \n${CODE}`;
  const loose = await fresh("missed-loose", opted);
  const looseAt = lineOf(opted, "apply_later");
  const notes = loose.notes;
  const failedLoose = loose.ok === false && !("kept" in loose)
    && reasonOf(loose).includes(`${REFUSED}: line ${looseAt} model_apply`) && reasonOf(loose).includes(MISSED)
    && notes.filter((note) => note === REMOVED).length === 1
    && !notes.some((note) => note.includes("apply_later was refused"));
  check("//! strict: false no longer opts out: the run fails, rolls back, and carries one removal note", failedLoose, { ok: loose.ok, reason: reasonOf(loose), notes });
  const clean = await fresh("loose-clean", "//! strict: false\nfn main() {}\n");
  check("//! strict: false with no unread refused step succeeds, with one removal note", clean.ok === true && "kept" in clean && clean.kept.length === 1 && clean.notes.filter((note) => note === REMOVED).length === 1, { ok: clean.ok, reason: reasonOf(clean), notes: clean.notes });
  check("//! strict: true adds no removal note", !strict.notes.some((note) => note === REMOVED) && !bare.notes.some((note) => note === REMOVED), { strict: strict.notes, bare: bare.notes });
}

{
  const outer = await fresh("outer", "fn main() {}\n", pluginSources());
  const notes = outer.notes;
  const follows = outer.ok === true && "kept" in outer && outer.kept.length === 1
    && notes.filter((note) => note === `loose-clean: ${REMOVED}`).length === 1
    && notes.some((note) => note.includes(`Loose drop: ${REFUSED}`))
    && notes.some((note) => note.includes(`Bare drop: ${REFUSED}`))
    && !notes.some((note) => note === REMOVED);
  check("a nested run follows its own header: loose-drop now fails like bare-drop, loose-clean succeeds with one prefixed note", follows, { ok: outer.ok, reason: reasonOf(outer), notes, kept: "kept" in outer ? outer.kept.length : 0 });
  const optedOuter = await fresh("outer", "//! strict: false\nfn main() {}\n", pluginSources());
  const optedNotes = optedOuter.notes;
  check(
    "a run that carries the line is strict itself and does not change a nested run",
    optedOuter.ok === true && optedNotes.filter((note) => note === REMOVED).length === 1 && optedNotes.filter((note) => note === `loose-clean: ${REMOVED}`).length === 1 && optedNotes.some((note) => note.includes(`Loose drop: ${REFUSED}`)) && optedNotes.some((note) => note.includes(`Bare drop: ${REFUSED}`)),
    { ok: optedOuter.ok, reason: reasonOf(optedOuter), notes: optedNotes },
  );
}

// The window receives a package's size at done, after the recipe has already joined its parts.
for (const [family, size, expected] of [
  ["diode_smd", "SOD-523", "SOD-523 assembly 2"], ["qfp", "lqfp-64", "LQFP-64 assembly"],
  ["chip_rc", "0603", "R_Lime_0603 assembly"], ["sot23", "sot-23-3", "SOT-23-3 assembly"],
  ["qfn_dfn", "tqfn-56", "TQFN-56 assembly"], ["soic_tsop", "hvssop-8", "HVSSOP-8 assembly"],
] as const) {
  const footprint = family === "chip_rc" ? 'kicad_mod:\n(footprint "R_Lime_0603" (attr smd) (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu")))' : "";
  const result = await runPluginFresh({
    part: null, plugin: { id: "kicad-" + family, version: 1, sha256: "ab", api: "1.27" },
    body: "//! kicad: smd\nfn main() {}", params: { footprint }, runId: "test",
    context: { bedMm: [250, 210, 220], nozzleMm: 0.4 }, engine, env: { ...env, assemblyNames: ["SOD-523 assembly"] },
    recipes: runnerFor(async (_id, call) => {
      if (footprint) {
        const read = await call({ id: 1, tool: "footprint", args: {}, line: 1, col: 1 });
        if (!read.ok) return stop(read.error, 1);
      }
      const make = async (id: number, name: string) => call({ id, tool: "solid_new", line: 2, col: 1, args: { name, primitive: "box", dx: 1, dy: 1, dz: 1 } });
      const root = await make(2, "Body"), pin = await make(3, "Pin 1");
      if (!root.ok || !pin.ok) return stop("Could not make the package", 3);
      const object = (root.result as { object: string }).object;
      const link = await call({ id: 4, tool: "model_place", line: 2, col: 1, args: { to: object, object: (pin.result as { object: string }).object } });
      if (!link.ok) return stop(link.error, 4);
      return { ok: true, done: { object, metrics: { family, size } }, calls: 4, refused: [], stderr: "", ms: 1 };
    }),
  });
  check(expected, result.ok && result.assemblies[0]?.name === expected && result.made?.name === "Body", result.ok ? result.assemblies : result.reason);
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("apply strict: all passed");
