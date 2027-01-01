/**
 * Recipes that use plugins (recipe API 1.16, docs/plan-plugin-recipes.md), over MCP on the stand-in engine with real
 * lust. Stage 1: a recipe runs a kept plugin with `s.run_plugin` and gets its parts back, with nothing open on the
 * plate; a refusal it handles leaves nothing of the nested run; one it does not handle takes the whole run back; a
 * plugin cannot run itself through another; one marked imported does not run hidden inside another; the version that
 * ran is pinned, so a rerun with new values runs it again after the library moved on (and says so) while a new run takes
 * the library's; the project keeps the plugin's code, so it rebuilds with the library gone. Stage 2 and 3: a recipe
 * runs "gear on arbor" three times, places the gears at their centre distances with mating phases, hinges and couples
 * them; a rerun with a new module rebuilds the train, still coupled, under the same handles, and it survives a save and
 * reopen. Skips without lust; LIME_RECIPE_REQUIRED=1 makes that a failure.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bodyHash, writePlugin, type PluginHeader } from "./plugins.ts";
import { findLust } from "./recipe.ts";
import { check, done } from "../src/test-kit.ts";
import { type Reply } from "./test-kit.ts";

const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("plugin-recipes: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("plugin-recipes: skipped (set LIME_LUST to a lust build)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-plugin-recipes-ws-"));
process.env.LIME_MCP_WORKSPACE = workspace;
const library = mkdtempSync(join(tmpdir(), "lime-plugin-recipes-lib-"));
process.env.LIME_PLUGINS_DIR = library;

const { fakeEngine } = await import("./engine.ts");
const { Session } = await import("./session.ts");
let session = new Session(fakeEngine());
session.clientName = "plugin-recipes-test";
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Reply;
const ids = () => session.objects.map((obj) => obj.id);

/** A plugin in the library, as a person keeps one: `version`, its body, and a header that matches it. */
function keep(id: string, body: string, version = 1, title = id): string {
  const header: PluginHeader = { plugin: id, title, version, description: `${title} for the plugin-recipes test.`, author: "test", api: "1.16", "source-sha256": bodyHash(body), created: "2026-11-15", target: "new", params: [] };
  return writePlugin(header, body, library);
}

/** "Gear on arbor": a spur gear on its own arbor, the clock's building block. `rev` says which version ran. */
const gearOnArbor = (rev: number) => [
  "use lime_recipe::{gears, ops, Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let teeth = s.count("teeth", 24).range(6, 200).label("Teeth").get();',
  '    let module = s.number("module", 1.0).range(0.3, 5.0).unit("mm").label("Module").get();',
  '    let thickness = s.number("thickness", 4.0).range(1.0, 20.0).unit("mm").get();',
  '    let phase = s.number("phase", 0.0).label("Phase").get();',
  '    let name = s.text("name", "wheel").get();',
  '    let gear = Json::obj().set("teeth", teeth).set("module", module).set("thickness", thickness).set("bore", 0.0).set("phaseDeg", phase);',
  '    let part = s.solid_new(Json::obj().set("gear", gear).set("name", name.as_str())).unwrap();',
  `    s.apply(&part, ops::boolean_centre("fuse", ops::cylinder(1.5, thickness + 6.0), [0.0, 0.0, 0.5 * thickness])).unwrap();`,
  `    s.done_with(&part, Json::obj().set("teeth", teeth).set("pitchRadius", gears::pitch_radius(teeth, module)).set("rev", ${rev}));`,
  "}",
  "",
].join("\n");
const gearPath = keep("gear-on-arbor", gearOnArbor(1), 1, "Gear on arbor");

// --- Stage 1. A recipe runs a kept plugin with nothing on the plate, and gets its part back.
const outer = [
  "use lime_recipe::{Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let teeth = s.count("teeth", 30).range(6, 200).get();',
  '    let run = s.run_plugin("gear-on-arbor", Json::obj().set("teeth", teeth).set("name", "centre wheel")).unwrap();',
  '    let rev = run.metrics.get("rev").and_then(Json::as_f64).unwrap_or(0.0);',
  '    s.done_with(&run.part, Json::obj().set("made", run.parts.len()).set("version", run.version).set("rev", rev).set("plugin", run.plugin.as_str()));',
  "}",
  "",
].join("\n");
check("the plate starts empty: the plugin needs no part open", session.objects.length === 0);
const first = await call("recipe_run", { source: outer, name: "one-wheel" });
check("a recipe runs a kept plugin and ends on the part it made", first.ok === true && typeof first.object === "string" && (first.metrics as Reply)?.made === 1 && (first.metrics as Reply)?.version === 1 && (first.metrics as Reply)?.plugin === "gear-on-arbor", first);
const wheel = String(first.object);
check("the part is on the plate, named by the plugin, and the run's own", ids().includes(wheel) && session.find(wheel)?.name === "centre wheel" && session.find(wheel)?.rustRecipe === "one-wheel", { ids: ids(), name: session.find(wheel)?.name });
const stampOf = (object: string) => {
  const tree = session.find(object)?.tree;
  return tree ? [...tree.nodes.values()].find((node) => node.plugin)?.plugin : undefined;
};
const gearSha = bodyHash(gearOnArbor(1));
check("the run's stamp pins the plugin it ran, by version and hash", JSON.stringify(stampOf(wheel)?.uses) === JSON.stringify({ "gear-on-arbor": { version: 1, sha256: gearSha } }), stampOf(wheel));
check("so does the run's record", JSON.stringify(session.rustRecipes.get("one-wheel")?.uses) === JSON.stringify({ "gear-on-arbor": { version: 1, sha256: gearSha } }), session.rustRecipes.get("one-wheel"));
check("and the project keeps the plugin's code by its hash", (session.projectPlugins.get(gearSha) ?? "").includes("plugin: gear-on-arbor"), [...session.projectPlugins.keys()]);

// --- A refusal the recipe handles: nothing of the nested run is left, and the recipe carries on.
keep("picky-gear", [
  "use lime_recipe::{ops, Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let teeth = s.count("teeth", 24).range(1, 500).get();',
  "    let part = s.solid_new(ops::cylinder(10.0, 3.0)).unwrap();",
  '    if teeth > 100 { s.refuse("More than 100 teeth is more than this plugin cuts."); }',
  "    s.done_with(&part, Json::obj().set(\"teeth\", teeth));",
  "}",
  "",
].join("\n"));
const handled = [
  "use lime_recipe::{ops, Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let said = match s.run_plugin("picky-gear", Json::obj().set("teeth", 140)) { Ok(_) => "ran".to_string(), Err(e) => e.reason };',
  '    let missing = match s.run_plugin("no-such-plugin", Json::obj()) { Ok(_) => "ran".to_string(), Err(e) => e.reason };',
  "    s.log(&said);",
  "    s.log(&missing);",
  "    let own = s.solid_new(ops::cuboid(5.0, 5.0, 5.0)).unwrap();",
  "    s.done(&own);",
  "}",
  "",
].join("\n");
const before = ids();
const carried = await call("recipe_run", { source: handled, name: "handled" });
const notes = (carried.notes ?? []) as string[];
check("a handled refusal: the recipe carries on and ends on its own part", carried.ok === true && ids().length === before.length + 1, { carried, ids: ids() });
check("the nested refusal reads as the plugin's title and its own sentence", notes.some((note) => note.includes("picky-gear: More than 100 teeth is more than this plugin cuts.")), notes);
check("a plugin that is not in the library is refused with a sentence", notes.some((note) => note.includes("No plugin is named no-such-plugin in your library")), notes);
check("the refused nested run left no part behind", carried.created !== undefined && (carried.created as string[]).length === 1, carried.created);

// --- One the recipe does not handle: the whole run is taken back, the parts an earlier nested run made too.
const unhandled = [
  "use lime_recipe::{Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let a = s.run_plugin("gear-on-arbor", Json::obj().set("teeth", 20)).unwrap();',
  '    s.run_plugin("picky-gear", Json::obj().set("teeth", 300)).unwrap();',
  "    s.done(&a.part);",
  "}",
  "",
].join("\n");
const plateBefore = ids();
const failedRun = await call("recipe_run", { source: unhandled, name: "unhandled" });
check("an unhandled nested refusal fails the run with the plugin's sentence", failedRun.ok === false && String(failedRun.reason).includes("picky-gear: More than 100 teeth"), failedRun);
check("and takes everything back, the first plugin's gear too", JSON.stringify(ids()) === JSON.stringify(plateBefore), { before: plateBefore, now: ids() });

// --- A plugin cannot run itself through another.
const runs = (other: string) => [
  "use lime_recipe::{Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  `    let r = s.run_plugin("${other}", Json::obj()).unwrap();`,
  "    s.done(&r.part);",
  "}",
  "",
].join("\n");
keep("loop-a", runs("loop-b"));
keep("loop-b", runs("loop-a"));
const looped = await call("recipe_run", { plugin: "loop-a" });
check("a cycle is refused with a sentence that names the loop", looped.ok === false && String(looped.reason).includes("loop-a runs loop-b runs loop-a: a plugin cannot run itself"), looped);
check("and nothing is left on the plate", JSON.stringify(ids()) === JSON.stringify(plateBefore), ids());

// --- Trust: a plugin marked imported, which no person has run yet, never runs from inside another.
const importedPath = keep("imported-gear", gearOnArbor(9), 1, "Imported gear");
const importedSha = bodyHash(gearOnArbor(9));
writeFileSync(join(library, "imported.json"), JSON.stringify({ "imported-gear": { sha256: importedSha, from: "file", at: "2026-11-15" } }));
const trusting = await call("recipe_run", { source: runs("imported-gear"), name: "trusting" });
check("an imported plugin nobody ran is refused from inside another", trusting.ok === false && String(trusting.reason).includes("was imported and no person has run it yet"), trusting);
rmSync(join(library, "imported.json"));
rmSync(importedPath);

// --- Versions: the run is pinned to v1. The library moves on to v2: a rerun with new values runs v1 and says so; a new
// run takes v2.
copyFileSync(gearPath, join(library, "gear-on-arbor.v1.rs"));
keep("gear-on-arbor", gearOnArbor(2), 2, "Gear on arbor");
const rerun = await call("recipe_run", { object: wheel, params: { teeth: 36 } });
check("a rerun with new values runs the pinned v1", rerun.ok === true && (rerun.metrics as Reply)?.rev === 1 && (rerun.metrics as Reply)?.version === 1, rerun);
check("under the same handle", rerun.object === wheel && JSON.stringify(rerun.replaced) === JSON.stringify([wheel]), rerun);
check("and says the library has a newer version", ((rerun.notes ?? []) as string[]).some((note) => note.includes("v2 of gear-on-arbor is in your library; this run used v1")), rerun.notes);
const fresh = await call("recipe_run", { source: outer, name: "one-wheel-new" });
check("a new run takes the library's v2", fresh.ok === true && (fresh.metrics as Reply)?.rev === 2 && (fresh.metrics as Reply)?.version === 2, fresh);
await call("object_remove", { object: String(fresh.object) });
const asked = await call("recipe_run", { source: outer.replace('s.run_plugin("gear-on-arbor", ', 's.run_plugin_version("gear-on-arbor", 1, '), name: "asked-v1" });
check("run_plugin_version runs the version asked for", asked.ok === true && (asked.metrics as Reply)?.rev === 1, asked);
await call("object_remove", { object: String(asked.object) });

// --- The project keeps the pinned code: saved, the library emptied, reopened, the rerun still builds v1.
await call("project_save", { name: "uses.lime" });
const doc = JSON.parse(readFileSync(join(workspace, "uses.lime"), "utf8")) as { project?: { plugins?: Record<string, string> }; plugins?: Record<string, string> };
const savedPlugins = doc.project?.plugins ?? doc.plugins ?? {};
check("the saved project carries gear-on-arbor v1's code", (savedPlugins[gearSha] ?? "").includes("plugin: gear-on-arbor"), Object.keys(savedPlugins));
for (const name of ["gear-on-arbor.rs", "gear-on-arbor.v1.rs"]) rmSync(join(library, name));
session = new Session(fakeEngine());
session.clientName = "plugin-recipes-test";
const opened = await call("project_open", { path: "uses.lime" });
check("the project opens", opened.ok === true, opened);
const offline = await call("recipe_run", { object: wheel, params: { teeth: 40 } });
check("with the library gone, the rerun builds the pinned v1 from the project's copy", offline.ok === true && (offline.metrics as Reply)?.rev === 1 && offline.object === wheel, offline);

// --- Stages 2 and 3. "Gear train": runs gear-on-arbor three times with tooth counts from horology::count_train, puts
// the gears on a plate it makes at their centre distances with mating phases, hinges and couples them. One parameter.
keep("gear-on-arbor", gearOnArbor(1), 1, "Gear on arbor");
const gearTrain = [
  "use lime_recipe::{gears, horology::{count_train, TrainLimits}, ops, Json, Part, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let module = s.number("module", 1.0).range(0.5, 3.0).unit("mm").label("Module").get();',
  '    let train = match count_train(0.75, 30, 3, &TrainLimits::new(40, 64, 8, 10)) { Ok(t) => t, Err(e) => s.refuse(&e) };',
  "    let teeth = [train.stages[0].0, train.stages[0].1, train.stages[1].0];",
  '    let names = ["centre wheel", "third pinion", "third wheel"];',
  "    // Along +X: each gear at its centre distance from the one before, at the phase that meets its gap.",
  "    let mut x = [0.0, 0.0, 0.0];",
  "    let mut phase = [0.0, 0.0, 0.0];",
  "    for i in 1..3 {",
  "        x[i] = x[i - 1] + gears::pitch_radius(teeth[i - 1], module) + gears::pitch_radius(teeth[i], module);",
  "        phase[i] = gears::mate_phase(phase[i - 1], teeth[i - 1], 0.0, teeth[i]);",
  "    }",
  "    let tip = gears::pitch_radius(teeth[0], module) + module;",
  "    let length = x[2] + gears::pitch_radius(teeth[2], module) + module + tip + 4.0;",
  '    let plate = s.solid_new(ops::cuboid(length, 2.0 * tip + 4.0, 3.0).set("name", "plate")).unwrap();',
  "    let mut parts: Vec<Part> = Vec::new();",
  "    for i in 0..3 {",
  '        let run = s.run_plugin("gear-on-arbor", Json::obj().set("teeth", teeth[i]).set("module", module).set("phase", phase[i]).set("name", names[i])).unwrap();',
  "        let gear = run.part;",
  "        s.attach(&gear, &plate, [x[i] - length / 2.0 + tip + 2.0, 0.0, 6.0], [0.0, 0.0, 0.0]).unwrap();",
  "        s.hinge(&gear, [0.0, 0.0, 0.0], [0.0, 0.0, 1.0]).unwrap();",
  "        parts.push(gear);",
  "    }",
  "    let coupled = s.couple_gears(&parts[0]).unwrap();",
  '    let couplings = coupled.get("couplings").and_then(Json::as_array).map(|c| c.len()).unwrap_or(0);',
  '    s.done_with(&plate, Json::obj().set("couplings", couplings).set("teeth", Json::Arr(vec![Json::from(teeth[0]), Json::from(teeth[1]), Json::from(teeth[2])])).set("centres", Json::Arr(vec![Json::from(x[1]), Json::from(x[2])])));',
  "}",
  "",
].join("\n");
keep("gear-train", gearTrain, 1, "Gear train");
const before3 = ids().length;
const built = await call("recipe_run", { plugin: "gear-train" });
check("one call builds a coupled train: three gears from a nested plugin on a plate", built.ok === true && (built.metrics as Reply)?.couplings === 2 && (built.created as string[] | undefined)?.length === 4 && ids().length === before3 + 4, built);
const trainOf = () => session.assemblies.find((row) => row.members.some((m) => m.object === String(built.object)));
const couplingsOf = () => (trainOf()?.couplings ?? []).map((row) => [row.driver, row.driven, Math.round(row.ratio * 1e6) / 1e6]);
const teeth = ((built.metrics as Reply)?.teeth ?? []) as number[];
console.log(`     train: ${JSON.stringify(teeth)} teeth, centres ${JSON.stringify((built.metrics as Reply)?.centres)}, couplings ${JSON.stringify(couplingsOf())}`);
const gearIds = ((built.created ?? []) as string[]).filter((id) => id !== built.object);
check("the plate is the root and each gear sits on it on a hinge", trainOf()?.members.length === 4 && gearIds.every((id) => { const m = trainOf()?.members.find((row) => row.object === id); return m?.parent === built.object && m?.joint?.kind === "hinge"; }), trainOf());
check("the couplings run centre wheel to pinion to wheel at the tooth ratios", couplingsOf().length === 2 && Math.abs(Math.abs(Number(couplingsOf()[0]![2])) - teeth[0]! / teeth[1]!) < 1e-6 || Math.abs(Math.abs(Number(couplingsOf()[0]![2])) - teeth[1]! / teeth[0]!) < 1e-6, couplingsOf());
const angleOf = (id: string) => {
  const joint = trainOf()?.members.find((row) => row.object === id)?.joint;
  return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN;
};
const turned = await call("model_place", { object: gearIds[0], angle: 30 });
check("turning the centre wheel turns the train", turned.ok === true && Math.abs(angleOf(gearIds[1]!) + 30 * teeth[0]! / teeth[1]!) < 1e-6 && Math.abs(angleOf(gearIds[2]!) - 30 * teeth[0]! / teeth[2]!) < 1e-6, { a: angleOf(gearIds[1]!), b: angleOf(gearIds[2]!) });
const meshing = await call("model_check", { object: gearIds[1] });
check("and the mesh check calls both pairs meshing after the turn", ((meshing.gears ?? []) as { verdict: string }[]).filter((row) => row.verdict === "meshing").length === 2, meshing.gears);
await call("model_place", { object: gearIds[0], angle: 0 });

// A rerun with a new module: the same handles, the gears bigger, the assembly rebuilt with its joints and couplings.
const plateId = String(built.object);
const plateCount = ids().length;
const rebuilt = await call("recipe_run", { object: plateId, params: { module: 1.5 } });
check("a rerun with module 1.5 rebuilds the train under the same handles", rebuilt.ok === true && rebuilt.object === plateId && JSON.stringify([...((rebuilt.replaced ?? []) as string[])].sort()) === JSON.stringify([plateId, ...gearIds].sort()) && rebuilt.created === undefined, rebuilt);
const centres = ((rebuilt.metrics as Reply)?.centres ?? []) as number[];
check("the centres grew with the module", Math.abs(centres[0]! - 1.5 * (teeth[0]! + teeth[1]!) / 2) < 1e-9, centres);
check("one assembly holds the plate and the three gears, still hinged", session.assemblies.filter((row) => row.members.some((m) => [plateId, ...gearIds].includes(m.object))).length === 1 && trainOf()?.members.length === 4 && gearIds.every((id) => trainOf()?.members.find((row) => row.object === id)?.joint?.kind === "hinge"), session.assemblies);
check("and still coupled, between the same handles", couplingsOf().length === 2 && couplingsOf().every(([a, b]) => gearIds.includes(String(a)) && gearIds.includes(String(b))), couplingsOf());
const turnedAgain = await call("model_place", { object: gearIds[0], angle: 45 });
check("the rebuilt train turns as one", turnedAgain.ok === true && Math.abs(angleOf(gearIds[2]!) - 45 * teeth[0]! / teeth[2]!) < 1e-6, angleOf(gearIds[2]!));
const meshingAgain = await call("model_check", { object: gearIds[1] });
check("and meshes at the new module", ((meshingAgain.gears ?? []) as { verdict: string }[]).filter((row) => row.verdict === "meshing").length === 2, meshingAgain.gears);
await call("model_place", { object: gearIds[0], angle: 0 });
// Undo takes the rerun back in one step: the module 1 train, its assembly as it was.
// The turns since are undo steps of their own ("Pose"); the rerun is the one before them.
const labels: string[] = [];
let undone: Reply = {};
for (let i = 0; i < 4; i += 1) {
  undone = await call("plate_undo");
  labels.push(String(undone.label));
  if (undone.ok !== true || !/^Pose/.test(String(undone.label))) break;
}
console.log(`     undo: ${labels.join(", ")}`);
const spacing = () => Math.abs((session.find(gearIds[1]!)?.modelPose.t[0] ?? 0) - (session.find(gearIds[0]!)?.modelPose.t[0] ?? 0));
check("one undo takes the rerun back to the module 1 train, still coupled", undone.ok === true && /^Recipe gear-train/.test(String(undone.label)) && Math.abs(spacing() - 29.5) < 1e-6 && couplingsOf().length === 2 && ids().length === plateCount, { undone, spacing: spacing(), couplings: couplingsOf(), ids: ids() });
let redone: Reply = {};
for (let i = 0; i < labels.length; i += 1) redone = await call("plate_redo");
check("and redo brings the module 1.5 train back", redone.ok === true && Math.abs(spacing() - 44.25) < 1e-6 && couplingsOf().length === 2 && ids().length === plateCount, { redone, spacing: spacing(), ids: ids() });

// Saved and reopened: the assembly, its hinges and couplings, and the pins come back; a rerun still couples.
await call("project_save", { name: "train.lime" });
session = new Session(fakeEngine());
session.clientName = "plugin-recipes-test";
await call("project_open", { path: "train.lime" });
check("after reopening, the train is one assembly, coupled", couplingsOf().length === 2 && trainOf()?.members.length === 4, session.assemblies);
const again = await call("recipe_run", { object: plateId, params: { module: 2 } });
check("and a rerun there rebuilds it at module 2, still coupled", again.ok === true && couplingsOf().length === 2 && trainOf()?.members.length === 4, { again, couplings: couplingsOf() });

// --- lust and rustc: the gear train built by both sends the same calls (run_plugin, attach, hinge, couple_gears) with
// the same numbers, against the same scripted answers.
{
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const { RecipeHost } = await import("./recipe.ts");
  type Site = import("./recipe.ts").RecipeCallSite;
  type Answer = import("./recipe.ts").RecipeReply;
  const crateDir = join(fileURLToPath(new URL("..", import.meta.url)), "crates", "lime-recipe");
  const dir = mkdtempSync(join(tmpdir(), "lime-plugin-recipes-rustc-"));
  const host = new RecipeHost({ crateDir, root: join(dir, "host"), lust });
  const answer = (log: string[]) => {
    let n = 0;
    return async (site: Site): Promise<Answer> => {
      let result: Record<string, unknown> = { ok: true };
      if (site.tool === "solid_new") result = { ok: true, object: "plate" };
      if (site.tool === "plugin_run") {
        n += 1;
        result = { ok: true, object: `gear_${n}`, objects: [`gear_${n}`], metrics: { rev: 1 }, plugin: { id: "gear-on-arbor", version: 1 } };
      }
      if (site.tool === "model_place" && site.args.gears === "couple") result = { ok: true, couplings: [{}, {}] };
      log.push(JSON.stringify({ tool: site.tool, args: site.args, result }));
      return { ok: true, result };
    };
  };
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const built = await host.build("gear-train-parity", gearTrain, false);
  check("lust builds the gear train", built.ok, built.diagnostics);
  const rlib = join(dir, "liblime_recipe.rlib");
  const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
  check("rustc builds lime_recipe", lib.status === 0, lib.stderr);
  const src = join(dir, "gear_train.rs");
  writeFileSync(src, gearTrain);
  const exe = join(dir, `gear_train${process.platform === "win32" ? ".exe" : ""}`);
  const r = lib.status === 0 ? spawnSync("rustc", ["--edition", "2024", "-O", src, "--extern", `lime_recipe=${rlib}`, "-o", exe], { encoding: "utf8" }) : { status: 1, stderr: "no rlib" };
  check("rustc builds the gear train", r.status === 0, r.stderr);
  if (built.ok && built.exe && r.status === 0) {
    const start = { params: { module: 1.25 }, context: { units: "mm", host: "mcp", limits: { canAssemble: true } } };
    const a = await host.run(built.exe, start, answer(viaLust));
    const b = await host.run(exe, start, answer(viaRustc));
    const differ = viaLust.findIndex((line, i) => line !== viaRustc[i]);
    check(`lust and rustc send the same ${viaLust.length} calls`, a.ok && b.ok && viaLust.length === 11 && viaLust.length === viaRustc.length && differ < 0, differ >= 0 ? { lust: viaLust[differ], rustc: viaRustc[differ] } : { a: a.reason, b: b.reason, n: viaLust.length });
  }
}

// --- In the app (src/recipe/apply.ts and app-nested.ts): the same plugins through the window's run, as the Plugins
// panel runs them with nothing open, the calls answered by AppRecipeCalls against the engine's trees.
{
  const { RecipeHost, recipeCrateDir } = await import("./recipe.ts");
  const { runPluginFresh } = await import("../src/recipe/apply.ts");
  const { readPluginFile } = await import("../src/plugin-file.ts");
  type AppEngine = import("../src/recipe/app-calls.ts").AppEngine;
  type AppPluginSources = import("../src/recipe/app-nested.ts").AppPluginSources;
  type PluginCode = import("../src/recipe/nested.ts").PluginCode;
  const host = new RecipeHost({ crateDir: recipeCrateDir(new URL("./recipe.ts", import.meta.url).href), root: mkdtempSync(join(tmpdir(), "lime-plugin-recipes-app-")), lust });
  const engine = fakeEngine();
  const appEngine: AppEngine = {
    tree: async (_key, _node, request) => JSON.parse(await engine.modelTree(JSON.stringify(request))) as Reply,
    open: async (request) => JSON.parse(await engine.modelTree(JSON.stringify(request))) as Reply,
  };
  let n = 0;
  const env = { chordMm: 0.05, params: {}, newPart: () => ({ id: `app_${++n}`, key: `app-tree-${n}` }) };
  /** The library the window read: id to the file's text. */
  const libraryOf = (files: Record<string, string>, approved = true): AppPluginSources => ({
    sources: (id) => ({
      project: () => null,
      library: (version) => {
        const text = files[id];
        const file = text ? readPluginFile(text) : null;
        return file && (version === undefined || version === file.version) ? ({ version: file.version, sha256: bodyHash(file.body), text } satisfies PluginCode) : null;
      },
      olderVersions: () => [],
    }),
    untrusted: (file) => (approved ? null : `${file.title} has not been run here yet, so it does not run from inside another plugin.`),
  });
  const textOf = (id: string, body: string, title = id) => `//! ---\n//! plugin: ${id}\n//! title: ${title}\n//! version: 1\n//! description: test\n//! author: test\n//! api: 1.16\n//! source-sha256: ${bodyHash(body)}\n//! created: 2026-11-15\n//! target: new\n//! params: []\n//! ---\n${body}`;
  const gears = { "gear-on-arbor": textOf("gear-on-arbor", gearOnArbor(1), "Gear on arbor") };
  const pairBody = [
    "use lime_recipe::{Json, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    '    let a = s.run_plugin("gear-on-arbor", Json::obj().set("teeth", 12).set("name", "pinion")).unwrap();',
    '    let b = s.run_plugin("gear-on-arbor", Json::obj().set("teeth", 24).set("name", "wheel")).unwrap();',
    "    s.done_with(&b.part, Json::obj().set(\"parts\", a.parts.len() + b.parts.len()));",
    "}",
    "",
  ].join("\n");
  const context = { bedMm: [220, 220, 250] as [number, number, number], nozzleMm: 0.4 };
  const run = (body: string, plugins: AppPluginSources) => runPluginFresh({ part: null, plugin: { id: "wheel-pair", version: 1, sha256: bodyHash(body), api: "1.16" }, body, params: {}, context, recipes: host, engine: appEngine, env, runId: "a1b2c3d4", plugins });
  const pair = await run(pairBody, libraryOf(gears));
  check("in the app, a plugin runs another twice with nothing open and keeps both parts", pair.ok === true && pair.kept.length === 2 && pair.kept.map((row) => row.part.name).join(",") === "pinion,wheel", pair.ok ? pair.kept.map((row) => row.part.name) : pair);
  if (pair.ok) {
    check("each part is stamped by the outer run, with the plugin it ran pinned", pair.kept.every((row) => row.stamp.plugin === "wheel-pair" && JSON.stringify(row.stamp.uses) === JSON.stringify({ "gear-on-arbor": { version: 1, sha256: bodyHash(gearOnArbor(1)) } })), pair.kept.map((row) => row.stamp));
    check("and the run hands back the code it ran, for the project's copy", pair.used.length === 1 && pair.used[0]!.text === gears["gear-on-arbor"], pair.used.map((row) => row.sha256));
  }
  const untrusted = await run(pairBody, libraryOf(gears, false));
  check("in the app, a plugin nobody approved does not run from inside another", untrusted.ok === false && untrusted.reason.includes("has not been run here yet"), untrusted);
  const selfish = await run(runs("wheel-pair"), libraryOf({ "wheel-pair": textOf("wheel-pair", runs("wheel-pair")) }));
  check("in the app, a plugin that runs itself is refused with the loop", selfish.ok === false && selfish.reason.includes("wheel-pair runs wheel-pair: a plugin cannot run itself"), selfish);
  const none = await runPluginFresh({ part: null, plugin: { id: "wheel-pair", version: 1, sha256: bodyHash(pairBody), api: "1.16" }, body: pairBody, params: {}, context, recipes: host, engine: appEngine, env, runId: "a1b2c3d5" });
  check("a run given no plugin sources says it cannot run other plugins", none.ok === false && none.reason.includes("cannot run other plugins"), none);

  // --- Section 6 of docs/plan-plugin-recipes.md: the app's host assembles. "Gear train" through the window's run, as
  // the Plugins panel runs it with nothing open: four parts, one assembly, hinged and coupled at the tooth ratios.
  const { placeEdit, partsAfter } = await import("../src/assembly-edit.ts");
  const { rerunSet } = await import("../src/recipe/rerun-assembly.ts");
  const { readAssemblies } = await import("../src/assembly.ts");
  const { assembledBox } = await import("../src/modeling/placing.ts");
  type Kept = import("../src/recipe/apply.ts").KeptPart;
  const library = libraryOf({ ...gears, "gear-train": textOf("gear-train", gearTrain, "Gear train") });
  const runTrain = (module: number, body = gearTrain, id = "gear-train") => runPluginFresh({ part: null, plugin: { id, version: 1, sha256: bodyHash(body), api: "1.16" }, body, params: { module }, context, recipes: host, engine: appEngine, env, runId: "c0ffee01", plugins: library, pins: {} });
  const appTrain = await runTrain(1);
  check("in the app, Gear train runs with nothing open and keeps four parts", appTrain.ok === true && appTrain.kept.map((row) => row.part.name).join(",") === "plate,centre wheel,third pinion,third wheel", appTrain.ok ? appTrain.kept.map((row) => row.part.name) : appTrain);
  if (appTrain.ok) {
    const parts = appTrain.kept.map((row) => row.part);
    const [plateApp, ...gearsApp] = parts.map((row) => row.id) as [string, ...string[]];
    const asm = appTrain.assemblies;
    // count_train gives the same teeth as the MCP run above.
    const appTeeth = teeth;
    check("one assembly: the plate the root, each gear on it on a hinge", asm.length === 1 && asm[0]!.members.length === 4 && asm[0]!.members.find((m) => m.parent === null)?.object === plateApp && gearsApp.every((id) => { const m = asm[0]!.members.find((row) => row.object === id); return m?.parent === plateApp && m?.joint?.kind === "hinge"; }), asm);
    const appCouplings = (asm[0]?.couplings ?? []).map((row) => [row.driver, row.driven, Math.round(row.ratio * 1e6) / 1e6]);
    check("coupled centre wheel to pinion to wheel at the tooth ratios, as over MCP", appCouplings.length === 2 && Math.abs(Math.abs(Number(appCouplings[0]![2])) - appTeeth[0]! / appTeeth[1]!) < 1e-6 && Math.abs(Math.abs(Number(appCouplings[1]![2])) - appTeeth[1]! / appTeeth[2]!) < 1e-6, appCouplings);
    check("every member keeps the pose the run gave it (posed), the gears 6 mm over the plate", parts.every((row) => row.posed) && gearsApp.every((id) => Math.abs((parts.find((row) => row.id === id)!.modelPose.t[2]) - 6) < 1e-9), parts.map((row) => [row.id, row.posed, row.modelPose.t]));
    check("the gears read their numbers in their own frame, as Attach sets them", gearsApp.every((id) => parts.find((row) => row.id === id)!.frame === "part"), parts.map((row) => row.frame));
    // The window turns the centre wheel through the same code: the train follows at the tooth ratios.
    let plate = parts.map((row) => ({ id: row.id, name: row.name, modelPose: row.modelPose, ...(row.frame ? { frame: row.frame } : {}), tree: row.tree, solid: row.solid }));
    let live = asm;
    const world = () => ({ assemblies: live, parts: plate, params: {}, box: (id: string, pose: import("../src/model-space.ts").Affine) => assembledBox(plate.find((row) => row.id === id)?.solid?.positions, pose), centre: () => undefined });
    const turnApp = (angle: number) => {
      const edit = placeEdit(world(), plate.find((row) => row.id === gearsApp[0])!, { object: gearsApp[0], angle });
      if (edit.ok) { if (edit.assemblies) live = edit.assemblies; plate = partsAfter(plate, edit); }
      return edit;
    };
    const hingeOf = (id: string) => { const joint = live[0]?.members.find((row) => row.object === id)?.joint; return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN; };
    const appTurn = turnApp(30);
    check("turning the centre wheel turns the others at the tooth ratios", appTurn.ok === true && Math.abs(hingeOf(gearsApp[1]!) + 30 * appTeeth[0]! / appTeeth[1]!) < 1e-6 && Math.abs(hingeOf(gearsApp[2]!) - 30 * appTeeth[0]! / appTeeth[2]!) < 1e-6, { a: hingeOf(gearsApp[1]!), b: hingeOf(gearsApp[2]!) });
    turnApp(0);

    // A rerun at module 1.5 (the History card's Rebuild of the set): new parts, matched one for one to the old handles,
    // and the new run's assembly in the old one's place, still hinged and coupled.
    const again = await runTrain(1.5);
    check("in the app, the train runs again at module 1.5", again.ok === true && again.kept.length === 4, again.ok ? again.kept.length : again);
    if (again.ok) {
      const madeIds = again.kept.map((row: Kept) => row.part.id);
      const set = rerunSet(parts.map((row) => row.id), madeIds, live, again.assemblies);
      check("the rebuilt set takes the old handles, one for one", "renamed" in set && [...set.renamed.values()].join(",") === parts.map((row) => row.id).join(","), set);
      if ("renamed" in set) {
        const one = set.assemblies.filter((row) => row.members.some((m) => parts.some((p) => p.id === m.object)));
        check("one assembly, the old one's id, its members the old handles", set.assemblies.length === 1 && one.length === 1 && one[0]!.id === live[0]!.id && one[0]!.members.map((m) => m.object).sort().join() === parts.map((row) => row.id).sort().join(), set.assemblies);
        check("still hinged and coupled between the old handles", (one[0]?.couplings ?? []).length === 2 && (one[0]?.couplings ?? []).every((row) => gearsApp.includes(row.driver) && gearsApp.includes(row.driven)) && gearsApp.every((id) => one[0]!.members.find((m) => m.object === id)?.joint?.kind === "hinge"), one[0]?.couplings);
        const spread = Math.abs(again.kept[2]!.part.modelPose.t[0] - again.kept[1]!.part.modelPose.t[0]);
        check("at the new module: the pinion's centre distance grew to 1.5 times", Math.abs(spread - 1.5 * (appTeeth[0]! + appTeeth[1]!) / 2) < 1e-9, spread);
        // Saved and read back (the project's JSON, against the parts at their poses): still coupled.
        plate = again.kept.map((row: Kept, i: number) => ({ id: parts[i]!.id, name: row.part.name, modelPose: row.part.modelPose, ...(row.part.frame ? { frame: row.part.frame } : {}), tree: row.part.tree, solid: row.part.solid }));
        live = readAssemblies(JSON.parse(JSON.stringify(set.assemblies)), plate);
        check("read back from the saved JSON, the train is coupled", (live[0]?.couplings ?? []).length === 2, live);
        const turnedAgain = turnApp(45);
        check("and turns as one at the new module", turnedAgain.ok === true && Math.abs(hingeOf(gearsApp[2]!) - 45 * appTeeth[0]! / appTeeth[2]!) < 1e-6, hingeOf(gearsApp[2]!));
      }
      const fewer = rerunSet(parts.map((row) => row.id), madeIds.slice(0, 3), live, again.assemblies);
      check("a rebuild that makes a different number of parts is refused with both counts", "had" in fewer && fewer.made === 3 && fewer.had === 4, fewer);
    }
  }

  // A plugin that runs Gear train from inside it: the nested run's assembly comes with its parts (`adopt`).
  const boxBody = [
    "use lime_recipe::{Json, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    '    let train = s.run_plugin("gear-train", Json::obj().set("module", 1.0)).unwrap();',
    "    s.done(&train.part);",
    "}",
    "",
  ].join("\n");
  const boxed = await runTrain(1, boxBody, "train-box");
  check("in the app, a nested run's assembly comes back with its parts", boxed.ok === true && boxed.kept.length === 4 && boxed.assemblies.length === 1 && (boxed.assemblies[0]!.couplings ?? []).length === 2, boxed.ok ? boxed.assemblies : boxed);

  // The rule over MCP holds in the app: a run places, joints and couples only the parts it made.
  const reaching = [
    "use lime_recipe::{ops, Json, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    "    let a = s.solid_new(ops::cuboid(5.0, 5.0, 5.0)).unwrap();",
    '    let said = match s.call("model_place", Json::obj().set("object", a.object.as_str()).set("to", "someone-else")) { Ok(_) => "placed".to_string(), Err(e) => e.reason };',
    '    let coupled = match s.call("model_place", Json::obj().set("object", a.object.as_str()).set("couple", Json::obj().set("driven", "someone-else"))) { Ok(_) => "coupled".to_string(), Err(e) => e.reason };',
    '    let touching = match s.call("model_place", Json::obj().set("object", a.object.as_str()).set("until", Json::obj().set("dir", 1.0))) { Ok(_) => "moved".to_string(), Err(e) => e.reason };',
    "    s.log(&said);",
    "    s.log(&coupled);",
    "    s.log(&touching);",
    "    s.done(&a);",
    "}",
    "",
  ].join("\n");
  const reached = await runPluginFresh({ part: null, plugin: { id: "reaching", version: 1, sha256: bodyHash(reaching), api: "1.16" }, body: reaching, params: {}, context, recipes: host, engine: appEngine, env, runId: "c0ffee02", plugins: library });
  const reachNotes = reached.ok ? reached.notes : [];
  check("in the app, attaching to a part the run did not make is refused with MCP's sentence", reachNotes.filter((note) => note.includes("model_place in a recipe places only the objects this run made (solid_new)")).length === 2, reached.ok ? reachNotes : reached);
  check("and until (contact) is refused with a sentence", reachNotes.some((note) => note.includes("until asks the kernel where parts touch")), reachNotes);

  // --- The bloodwork findings, 4. In a recipe a part may be named as well as handed over, in the app and over MCP.
  const naming = [
    "use lime_recipe::{ops, Json, Part, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    '    s.solid_new(ops::cuboid(5.0, 5.0, 5.0).set("name", "Base")).unwrap();',
    '    s.solid_new(ops::cuboid(5.0, 5.0, 5.0).set("name", "Lid")).unwrap();',
    '    s.call("model_place", Json::obj().set("object", "Lid").set("to", "Base").set("z", 5.0)).unwrap();',
    '    let lid = Part { object: "Lid".to_string() };',
    '    s.apply(&lid, ops::boolean_centre("cut", ops::cylinder(1.0, 9.0), [0.0, 0.0, 0.0])).unwrap();',
    '    let none = match s.call("model_place", Json::obj().set("object", "Lad").set("z", 5.0)) { Ok(_) => "placed".to_string(), Err(e) => e.reason };',
    "    s.log(&none);",
    "    s.done(&lid);",
    "}",
    "",
  ].join("\n");
  const inApp = await runPluginFresh({ part: null, plugin: { id: "naming", version: 1, sha256: bodyHash(naming), api: "1.16" }, body: naming, params: {}, context, recipes: host, engine: appEngine, env, runId: "c0ffee03", plugins: library });
  check("in the app, a recipe names its parts", inApp.ok === true && inApp.assemblies.length === 1 && inApp.notes.some((note) => note.endsWith("relative to each other or the bed. Lad is none of them.")), inApp);
  const overMcp = await new Session(fakeEngine()).call("recipe_run", { source: naming, name: "naming", timeoutS: 120 }) as Record<string, unknown>;
  check("over MCP, a recipe names its parts, and ends on one", overMcp.ok === true && typeof overMcp.object === "string" && (overMcp.notes as string[]).some((note) => note.endsWith("relative to each other or the bed. Lad is none of them.")), overMcp);
}
done("plugin-recipes: all passed");
process.exit(0);
