/**
 * Plugins through the MCP (docs/plan-recipe-plugins.md milestones 1 and 2): keep a recipe, find it, run it by id,
 * versions, a name clash, a hand-edited file, remove, typed parameters and describe mode, the save checks (late
 * parameters, defaults that do not build), the API level, and own parts only for every recipe_run. Real lust, the
 * stand-in engine. Skips without lust; LIME_RECIPE_REQUIRED=1 makes that a failure.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bodyHash, listShipped, parsePlugin, writePlugin, type PluginHeader } from "./plugins.ts";
import { findLust } from "./recipe.ts";
import { splitPluginData } from "../src/recipe/plugin-data.ts";

const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("plugin: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("plugin: skipped (set LIME_LUST to a lust build)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-plugin-ws-"));
const library = mkdtempSync(join(tmpdir(), "lime-plugin-lib-"));
process.env.LIME_PLUGINS_DIR = library;

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`);
}

const { fakeEngine } = await import("./engine.ts");
const { Session } = await import("./session.ts");
const session = new Session(fakeEngine());
session.clientName = "plugin-test";
const call = (name: string, args: unknown = {}) => session.call(name, args);
const volume = async (object: string) => Number((await call("model_describe", { object })).volumeMm3);

const flange = (tweak = "") => [
  "use lime_recipe::{ops, Json, Session};",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let d = s.number("diameter", 80.0).range(20.0, 250.0).step(0.5).unit("mm").label("Outer diameter").get();',
  '    let holes = s.count("holes", 6).range(3, 24).label("Bolt holes").get();',
  '    let bore = s.toggle("bore", true).label("Centre bore").get();',
  '    let edge = s.choice("edge", &["fillet", "chamfer", "sharp"], "fillet").get();',
  `    let p = s.solid_new(ops::cuboid(d, 20.0, 4.0${tweak})).unwrap();`,
  "    for i in 0..holes {",
  "        let x = -d / 2.0 + d * (i as f64 + 0.5) / holes as f64;",
  `        s.apply(&p, ops::boolean_centre("fuse", ops::cylinder(1.5, 3.0), [x, 0.0, 4.0${tweak} + 0.5 * 3.0])).unwrap();`,
  "    }",
  "    if bore {",
  '        s.log("bore");',
  "    }",
  '    s.done_with(&p, Json::obj().set("holes", holes).set("edge", edge.as_str()));',
  "}",
  "",
].join("\n");

// --- Keep: a run that worked, kept with one field.
let checkPlateSize: number | undefined;
const originalRecipeRun = Session.prototype.recipeRun;
Session.prototype.recipeRun = function(input, meta) {
  if (input.name === "plugin_check") checkPlateSize = this.objects.length;
  return originalRecipeRun.call(this, input, meta);
};
const kept = await call("recipe_run", { source: flange(), name: "flange", keep: { title: "Bolt-circle flange", description: "A round flange with bolt holes on a circle and an optional centre bore." } });
check("a run kept with its own defaults is the check: the recipe is not built a second time", checkPlateSize === undefined, checkPlateSize);
{
  // The same recipe kept from a run with another value: the defaults were not run, so the check runs them.
  const lib = join(library, "bolt-circle-flange.rs");
  const proven = readFileSync(lib, "utf8");
  unlinkSync(lib);
  // The check builds the part a second time: the job says that it does, and how far it is.
  const stages: string[] = [], before = session.onProgress;
  session.onProgress = (_job, _share, stage) => { stages.push(stage); };
  const again = await call("recipe_run", { source: flange(), name: "flange_again", params: { holes: 7 }, keep: { title: "Bolt-circle flange", description: "A round flange with bolt holes on a circle and an optional centre bore." } });
  session.onProgress = before;
  check("a keep that builds again with the defaults says so while it runs", stages.some((stage) => /^checking the plugin with its defaults: recipe plugin_check: call \d+/.test(stage)), stages.slice(-4));
  check("a run kept with another value is checked with the defaults", again.ok === true && !!again.kept, again);
  check("the default check for a new-part plugin runs on an empty plate", checkPlateSize === 0, checkPlateSize);
  const strip = (text: string) => text.replace(/^\/\/! built: .*$/m, "//! built:");
  check("the plugin file is the same bytes either way, but for its built time", strip(readFileSync(lib, "utf8")) === strip(proven) && /^\/\/! built: [\d.]+ s, reference plate$/m.test(proven), { proven: proven.slice(0, 500), checked: readFileSync(lib, "utf8").slice(0, 500) });
}
Session.prototype.recipeRun = originalRecipeRun;
const keptRow = kept.kept as { id: string; version: number; sha256: string } | undefined;
check("keep saves the run as a plugin", kept.ok === true && keptRow?.id === "bolt-circle-flange" && keptRow.version === 1 && /^[0-9a-f]{64}$/.test(keptRow.sha256), kept);
const file = join(library, "bolt-circle-flange.rs");
const text = existsSync(file) ? readFileSync(file, "utf8") : "";
check("the file is the recipe after a //! header", text.startsWith("//! ---\n//! plugin: bolt-circle-flange\n") && text.endsWith(flange()) && text.includes("//! made-by: plugin-test") && /^\/\/! api: \d+\.\d+$/m.test(text) && text.includes("//! target: new"), text.slice(0, 900));
check("the header records the defaults run time", /^\/\/! built: [\d.]+ s, reference plate$/m.test(text), text.slice(0, 900));
{
  let timeout: unknown;
  Session.prototype.recipeRun = async function(input, meta) {
    if (input.name !== "plugin_check") return originalRecipeRun.call(this, input, meta);
    timeout = input.timeoutS;
    return { ok: false, reason: `The recipe ran past its ${timeout} s limit and was stopped.`, runMs: Number(timeout) * 1000 };
  };
  try {
    const advisory = await session.pluginCheck(flange(), undefined);
    check("an advisory timeout keeps the plugin with an unverified warning", !("reason" in advisory) && /not verified/.test(advisory.warning ?? "") && advisory.built === "over 30 s, reference plate", advisory);
    const enforced = await session.pluginCheck(`//! budget: 90s\n${flange()}`, undefined);
    check("an author's budget is enforced", "reason" in enforced && timeout === 90 && /90 s limit/.test(enforced.reason), enforced);
  } finally {
    Session.prototype.recipeRun = originalRecipeRun;
  }
}
check("the header caches the declared parameters", text.includes('"name":"diameter","kind":"number","default":80,"min":20,"max":250,"step":0.5,"unit":"mm","label":"Outer diameter"') && text.includes('"options":["fillet","chamfer","sharp"]'), text.slice(0, 900));

// --- Find it.
const listed = await call("plugin", { action: "list", query: "flange holes" });
const rows = (listed.plugins ?? []) as { id: string; v?: number; target?: string; params?: string; data?: { title?: string } }[];
const row = rows.find((r) => r.id === "bolt-circle-flange");
check("list finds it by a word of what it does", listed.ok === true && !!row && row.v === 1 && row.target === "new" && row.data?.title === "Bolt-circle flange", listed);
check("list shows the parameters with units and ranges", row?.params === 'diameter mm 80 [20-250], holes 6 [3-24], bore true, edge "fillet" (fillet|chamfer|sharp)', row?.params);
check("list shows this session's runs as drafts", rows.some((r) => r.id === "draft:flange"), rows.map((r) => r.id));
check("a query that matches nothing lists nothing of the library", ((await call("plugin", { action: "list", query: "gearbox" })).plugins as unknown[]).length === 0);
const got = await call("plugin", { action: "get", id: "bolt-circle-flange" });
check("get gives the header and parameters without the source", got.ok === true && got.version === 1 && (got.params as unknown[]).length === 4 && got.source === undefined && (got.data as { description?: string }).description?.startsWith("A round flange") === true, got);
const withSource = await call("plugin", { action: "get", id: "bolt-circle-flange", withSource: true });
check("withSource adds the recipe", withSource.source === flange(), String(withSource.source).slice(0, 200));

// --- Run it by id: the same part as the run that was kept.
const byId = await call("recipe_run", { plugin: "bolt-circle-flange" });
check("recipe_run {plugin} runs the saved recipe", byId.ok === true && (byId.plugin as { id: string; version: number }).version === 1 && (byId.metrics as { holes: number }).holes === 6, byId);
check("the same values give the same solid", Math.abs((await volume(String(byId.object))) - (await volume(String(kept.object)))) < 1e-6);
const eight = await call("recipe_run", { plugin: "bolt-circle-flange", params: { holes: 8, diameter: 999 } });
check("values out of range are held to it, with a note", eight.ok === true && (eight.metrics as { holes: number }).holes === 8 && JSON.stringify(eight.notes).includes("diameter 999 is above its maximum; the run used 250."), eight);
const none = await call("recipe_run", { plugin: "no-such-plugin" });
check("an unknown plugin names what there is", none.ok === false && String(none.reason).includes("bolt-circle-flange"), none);

// --- Versions: the same body keeps its version; a changed body under the plugin's name is the next one.
const again = await call("plugin", { action: "save", from: "flange", title: "Bolt-circle flange", description: "Same code, new words." });
check("saving the same body keeps the version", again.ok === true && again.id === "bolt-circle-flange" && again.version === 1 && !existsSync(join(library, "bolt-circle-flange.v1.rs")), again);
const edited = await call("recipe_run", { source: flange(" + 1.0"), name: "bolt-circle-flange", keep: { title: "Bolt-circle flange", description: "Thicker." } });
check("a changed body kept under the plugin's name is version 2", edited.ok === true && (edited.kept as { version: number } | undefined)?.version === 2 && existsSync(join(library, "bolt-circle-flange.v1.rs")), edited);

// --- A name clash: another recipe with the same title becomes <id>-2.
const other = await call("recipe_run", { source: flange(" + 2.0"), name: "other", keep: { title: "Bolt-circle flange", description: "Someone else's." } });
check("another recipe with the same title is kept beside it", other.ok === true && (other.kept as { id: string } | undefined)?.id === "bolt-circle-flange-2", other);

check("and the reply says why: the existing plugin, its id, and the name that versions it", (() => {
  const note = String((other.kept as { note?: string } | undefined)?.note);
  return note.includes('"bolt-circle-flange"') && note.includes('"bolt-circle-flange-2"') && note.includes('name: "bolt-circle-flange"') && !/[\r\n]/.test(note);
})(), (other.kept as { note?: string } | undefined)?.note ?? "no note");
check("a keep that makes a new version carries no note", (edited.kept as { note?: string } | undefined)?.note === undefined, edited.kept as object);

// --- A file edited by hand: the hash and parameters are worked out again, the version goes up, and it says so.
const path2 = join(library, "bolt-circle-flange-2.rs");
writeFileSync(path2, readFileSync(path2, "utf8").replace('s.count("holes", 6)', 's.count("holes", 5)'));
const reread = await call("plugin", { action: "get", id: "bolt-circle-flange-2" });
check("an edited file is read again as a new version", reread.ok === true && reread.version === 2 && String(reread.note).includes("changed outside") && JSON.stringify(reread.params).includes('"default":5'), reread);
check("and its header now matches", readFileSync(path2, "utf8").includes("//! version: 2"));

// --- Saving checks the plugin: parameters declared late, defaults that do not build, sandbox text caps.
const late = [
  "use lime_recipe::{ops, Session};",
  "fn main() {",
  "    let mut s = Session::start();",
  "    let p = s.solid_new(ops::cuboid(10.0, 10.0, 10.0)).unwrap();",
  '    let w = s.number("width", 4.0).get();',
  "    s.apply(&p, ops::hole_through([0.0, 0.0, 10.0], [0.0, 0.0, -1.0], w)).unwrap();",
  "    s.done(&p);",
  "}",
].join("\n");
const lateRun = await call("recipe_run", { source: late, name: "late", keep: { title: "Late", description: "x" } });
check("a parameter declared after the first call is refused at keep, with its line", lateRun.ok === true && String(lateRun.keepRefused).includes("Declare width before the first call (line 5)") && !existsSync(join(library, "late.rs")), lateRun);
const fragile = [
  "use lime_recipe::{ops, Session};",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let n = s.count("n", 0).range(0, 9).get();',
  '    if n == 0 { panic!("n must be at least 1"); }',
  "    let p = s.solid_new(ops::cuboid(10.0, 10.0, n as f64)).unwrap();",
  "    s.done(&p);",
  "}",
].join("\n");
const fragileRun = await call("recipe_run", { source: fragile, name: "fragile", params: { n: 3 }, keep: { title: "Fragile", description: "x" } });
check("a plugin whose defaults do not build is not kept", fragileRun.ok === true && String(fragileRun.keepRefused).startsWith("This plugin does not build with its own defaults") && !existsSync(join(library, "fragile.rs")), fragileRun);
const noTitle = await call("plugin", { action: "save", from: "flange", title: "  " });
check("a save needs a title", noTitle.ok === false && /title/.test(String(noTitle.reason)), noTitle);

// --- A plugin that changes a part: target object, run on the part given.
const studs = [
  "use lime_recipe::{ops, Session};",
  "fn main() {",
  "    let mut s = Session::start();",
  '    let n = s.count("studs", 3).range(1, 10).get();',
  "    let p = s.object().unwrap();",
  "    for i in 0..n {",
  "        s.apply(&p, ops::boolean_centre(\"fuse\", ops::cylinder(1.0, 3.0), [-6.0 + 4.0 * i as f64, 0.0, 11.5])).unwrap();",
  "    }",
  "    s.done(&p);",
  "}",
].join("\n");
const block = String((await call("solid_new", { primitive: "box", dx: 30, dy: 20, dz: 10 })).object);
const studRun = await call("recipe_run", { source: studs, name: "studs", object: block, keep: { title: "Studs on top", description: "A row of studs on a part." } });
const studFile = readFileSync(join(library, "studs-on-top.rs"), "utf8");
check("a plugin that needs a part is kept with target object", studRun.ok === true && (studRun.kept as { id: string } | undefined)?.id === "studs-on-top" && studFile.includes("//! target: object"), { studRun, head: studFile.slice(0, 600) });
// The kept run's steps are a plugin step now (milestone 3), so the undo names the plugin it was kept as.
check("the keep's check run on the part is taken back: one undo is the recipe", (await call("model_undo", { object: block })).group === "recipe studs-on-top");
const needsPart = await call("recipe_run", { plugin: "studs-on-top" });
check("running it without a part says it needs one", needsPart.ok === false && /needs a part/.test(String(needsPart.reason)), needsPart);

// --- Own parts only (O8): a recipe may touch the part it was given and the parts it made, nothing else.
const bystander = String((await call("solid_new", { primitive: "box", dx: 5, dy: 5, dz: 5 })).object);
const reach = [
  "use lime_recipe::{ops, Session};",
  "fn main() {",
  "    let mut s = Session::start();",
  "    let p = s.object().unwrap();",
  `    let other = lime_recipe::Part { object: "${bystander}".to_string() };`,
  "    let r = s.apply(&other, ops::hole_through([0.0, 0.0, 5.0], [0.0, 0.0, -1.0], 1.0));",
  '    if let Err(e) = r { s.log(&e.reason); }',
  "    s.done(&p);",
  "}",
].join("\n");
const before = await volume(bystander);
const reached = await call("recipe_run", { source: reach, name: "reach", object: block });
check("a call on another part is refused", reached.ok === true && JSON.stringify(reached.refused).includes("A recipe can change only the part it was given and the parts it made") && (await volume(bystander)) === before, reached);

// --- The API level: a plugin for a newer crate is refused without a build.
writeFileSync(join(library, "future.rs"), readFileSync(file, "utf8").replace("plugin: bolt-circle-flange", "plugin: future").replace(/api: \d+\.\d+/, "api: 9.0"));
const future = await call("recipe_run", { plugin: "future" });
check("a plugin for a newer API is refused before it builds", future.ok === false && String(future.reason).includes("needs recipe API 9.0") && future.diagnostics === undefined, future);

// --- The project keeps the drafts its parts use (#527's rustRecipes): made by them or changed by them, with the stamp.
await call("project_save", { name: "plugins.lime" });
const doc = JSON.parse(readFileSync(join(process.env.LIME_MCP_WORKSPACE!, "plugins.lime"), "utf8")) as { mcpModel?: { rustRecipes?: Record<string, { sha256?: string; changed?: string[]; plugin?: { id: string; version: number } }> } };
const kept2 = doc.mcpModel?.rustRecipes ?? {};
check("the project keeps a kept run with its plugin stamp and hash", kept2.flange?.plugin?.id === "bolt-circle-flange" && /^[0-9a-f]{64}$/.test(kept2.flange?.sha256 ?? ""), kept2.flange);
check("the project keeps a run that changed a part, naming the part", JSON.stringify(kept2.studs?.changed) === JSON.stringify([block]), kept2.studs);
const later = new Session(fakeEngine());
await later.call("project_open", { path: "plugins.lime" });
const laterList = (await later.call("plugin", { action: "list", query: "flange" })).plugins as { id: string; from?: string }[];
check("a later session on the project lists its drafts", laterList.some((r) => r.id === "draft:flange" && r.from === "bolt-circle-flange"), laterList);

// --- session_info counts the library; remove takes a plugin and its older versions.
const info = await call("session_info", {});
check("session_info counts the library", String(info.plugins).startsWith("Plugins: 4 in your library"), info.plugins);
const removed = await call("plugin", { action: "remove", id: "bolt-circle-flange" });
check("remove takes the plugin and its older versions", removed.ok === true && removed.files === 2 && !readdirSync(library).some((n) => n.startsWith("bolt-circle-flange.")), { removed, left: readdirSync(library) });
check("the part built with it stays", (await volume(String(byId.object))) > 0);

// --- Plugin data: a kept plugin carries the recipe data its run read, inside its one file, and runs from the library
// with the workspace's file gone. Synthetic data only.
{
  const ws = process.env.LIME_MCP_WORKSPACE!;
  mkdirSync(join(ws, "shapes"), { recursive: true });
  const outlineFile = join(ws, "shapes", "outline.json");
  writeFileSync(outlineFile, JSON.stringify({ width: 30, depth: 12 }));
  const plate = [
    "use lime_recipe::{ops, Session};",
    "fn main() {",
    "    let mut s = Session::start();",
    '    let t = s.number("thickness", 3.0).range(1.0, 10.0).unit("mm").get();',
    '    let d = s.data("shapes/outline").unwrap();',
    '    let w = d.get("width").and_then(|v| v.as_f64()).unwrap();',
    '    let h = d.get("depth").and_then(|v| v.as_f64()).unwrap();',
    "    let p = s.solid_new(ops::cuboid(w, h, t)).unwrap();",
    "    s.done(&p);",
    "}",
    "",
  ].join("\n");
  const keptData = await call("recipe_run", { source: plate, name: "outline_plate", keep: { title: "Outline plate", description: "A plate from a measured outline." } });
  const keptPlate = keptData.kept as { id: string; version: number; recipeData?: { name: string; bytes: number }[] } | undefined;
  check("data: keep carries the data the run read, with its size", keptData.ok === true && keptPlate?.id === "outline-plate" && JSON.stringify(keptPlate.recipeData) === JSON.stringify([{ name: "shapes/outline", bytes: readFileSync(outlineFile).byteLength }]), keptData);
  const plateText = readFileSync(join(library, "outline-plate.rs"), "utf8");
  check("data: it is inside the one file, after the code, and nothing beside it", plateText.includes('// data: shapes/outline sha256:') && plateText.includes('{"width":30,"depth":12}') && plateText.indexOf("fn main()") < plateText.indexOf("// data: ") && !readdirSync(library).some((n) => n.startsWith("outline-plate") && n !== "outline-plate.rs"), plateText.slice(-400));
  const got = await call("nugget", { action: "get", kind: "plugin", id: "outline-plate", withSource: true });
  check("data: get lists the data it carries, and its source is the code alone", JSON.stringify(got.recipeData) === JSON.stringify(keptPlate?.recipeData) && typeof got.source === "string" && !String(got.source).includes("// data: "), got);

  unlinkSync(outlineFile);
  const fromLibrary = await call("recipe_run", { plugin: "outline-plate", params: { thickness: 4 } });
  check("data: a run from the library works with the workspace's file gone", fromLibrary.ok === true && Math.abs((await volume(String(fromLibrary.object))) - 30 * 12 * 4) < 1e-6, fromLibrary);
  const rebuilt = await call("recipe_run", { plugin: "outline-plate", object: String(fromLibrary.object), params: { thickness: 5 } });
  check("data: its step rebuilds with the file gone", rebuilt.ok === true && Math.abs((await volume(String(fromLibrary.object))) - 30 * 12 * 5) < 1e-6, rebuilt);

  // A plugin kept before plugins carried data, as the owner's was: the code alone. The library run still reads the
  // workspace (MCP only); without the file it says what is missing; nugget save {id, data} carries it without a run.
  const bare = splitPluginData((parsePlugin(plateText) as { body: string }).body).code;
  const oldHeader = { ...(parsePlugin(plateText) as { header: PluginHeader }).header, plugin: "old-plate", title: "Old plate", version: 1, "source-sha256": bodyHash(bare) };
  writePlugin(oldHeader, bare, library);
  const missing = await call("recipe_run", { plugin: "old-plate" });
  check("data: an old plugin without its data and without the file names the data", missing.ok === false && /shapes\/outline/.test(JSON.stringify(missing)), missing);
  writeFileSync(outlineFile, JSON.stringify({ width: 20, depth: 10 }));
  const attached = await call("nugget", { action: "save", kind: "plugin", id: "old-plate", data: ["shapes/outline"] });
  check("data: save {id, data} carries the workspace file as the next version", attached.ok === true && attached.version === 2 && JSON.stringify(attached.recipeData) === JSON.stringify([{ name: "shapes/outline", bytes: readFileSync(outlineFile).byteLength }]) && existsSync(join(library, "old-plate.v1.rs")), attached);
  const again = await call("nugget", { action: "save", kind: "plugin", id: "old-plate", data: ["shapes/outline"] });
  check("data: the same data again changes nothing", again.ok === true && again.version === 2 && /nothing changed/.test(String(again.note)), again);
  unlinkSync(outlineFile);
  const oldRun = await call("recipe_run", { plugin: "old-plate", params: { thickness: 2 } });
  check("data: the old plugin now runs from its carried data", oldRun.ok === true && Math.abs((await volume(String(oldRun.object))) - 20 * 10 * 2) < 1e-6, oldRun);
  const edit = await call("recipe_run", { source: bare.replace("3.0).range", "2.5).range"), name: "old-plate" });
  check("data: an edit run under the plugin's id reads the data its library file carries", edit.ok === true && Math.abs((await volume(String(edit.object))) - 20 * 10 * 2.5) < 1e-6, edit);
  const noFile = await call("nugget", { action: "save", kind: "plugin", id: "old-plate", data: ["shapes/nothing"] });
  check("data: carrying a file the workspace lacks is refused with the names it has", noFile.ok === false && /No recipe data is named shapes\/nothing/.test(String(noFile.reason)), noFile);

  // Too large: a CSV under the 4 MB read limit whose rows are over 4 MB as kept JSON.
  const rows: string[] = [];
  for (let i = 0; i < 760_000; i += 1) rows.push(`${i % 10},${i % 7}`);
  writeFileSync(join(ws, "shapes", "dense.csv"), rows.join("\n"));
  const dense = [
    "use lime_recipe::{ops, Session};",
    "fn main() {",
    "    let mut s = Session::start();",
    '    let d = s.data("shapes/dense").unwrap();',
    '    let n = d.as_array().map(|r| r.len()).unwrap_or(0) as f64;',
    "    let p = s.solid_new(ops::cuboid(10.0, 10.0, 1.0 + n / 1.0e6)).unwrap();",
    "    s.done(&p);",
    "}",
    "",
  ].join("\n");
  const big = await call("recipe_run", { source: dense, name: "dense", keep: { title: "Dense plate", description: "Reads a large table." } });
  check("data: keeping a plugin whose data is too large is refused in one sentence", big.ok === true && typeof big.keepRefused === "string" && /^The recipe data shapes\/dense is [\d.]+ MB as kept, over the 4 MB a plugin carries per name;/.test(String(big.keepRefused)) && !existsSync(join(library, "dense-plate.rs")), { keepRefused: big.keepRefused, ok: big.ok, reason: big.reason });
}

// --- recipe_run {keep}: when the run just kept proves the plugin's defaults (mcp/session/run-proof.ts), and when the
// check still makes its dry run.
{
  let dryRuns = 0;
  const inner = Session.prototype.recipeRun;
  Session.prototype.recipeRun = function(input, meta) {
    if (input.name === "plugin_check") dryRuns += 1;
    return inner.call(this, input, meta);
  };
  const pegs = (extra = "", size = "8.0") => [
    "use lime_recipe::{ops, Session};",
    "fn main() {",
    "    let mut s = Session::start();",
    '    let n = s.count("pegs", 2).range(1, 6).get();',
    `    let h = s.number("height", ${size}).range(1.0, 20.0).get();`,
    "    let p = s.object().unwrap();",
    extra,
    "    for i in 0..n {",
    '        s.apply(&p, ops::boolean_centre("fuse", ops::cylinder(1.0, h), [-6.0 + 5.0 * i as f64, 0.0, 10.0 + 0.5 * h])).unwrap();',
    "    }",
    "    s.done(&p);",
    "}",
  ].join("\n");
  const keepOn = async (title: string, source: string, more: Record<string, unknown> = {}) => {
    const part = String((await call("solid_new", { primitive: "box", dx: 30, dy: 20, dz: 10 })).object);
    const before = dryRuns;
    const history = async () => JSON.stringify((((await call("model_history", { object: part })).nodes ?? []) as { id: unknown; label: unknown; current?: unknown }[]).map((row) => [row.id, row.label, row.current === true]));
    const reply = await call("recipe_run", { source, name: title.toLowerCase().replace(/ /g, "_"), object: part, ...more, keep: { title, description: "Pegs on a part." } });
    return { reply, dry: dryRuns - before, part, history: await history() };
  };
  const a = await keepOn("Pegs a", pegs());
  check("kept from a run with the defaults on a part: no second build", a.reply.ok === true && !!a.reply.kept && a.dry === 0, { reply: a.reply, dry: a.dry });
  check("its built time is the run's own, on the part", /^[\d.]+ s, test part$/.test(String((a.reply.kept as { built?: string }).built)) && Math.abs(Number(String((a.reply.kept as { built?: string }).built).split(" ")[0]) - Number(a.reply.runMs) / 1000) <= 0.1, a.reply.kept);
  const b = await keepOn("Pegs b", pegs("", "8.5"), { params: { pegs: 2, height: 8.5 } });
  check("values given that are the defaults: no second build", b.reply.ok === true && !!b.reply.kept && b.dry === 0, { reply: b.reply, dry: b.dry });
  const c = await keepOn("Pegs c", pegs("", "9.0"), { params: { pegs: 3 } });
  check("a value that is not the default: the defaults are checked", c.reply.ok === true && !!c.reply.kept && c.dry === 1, { reply: c.reply, dry: c.dry });
  {
    // The part after a proven keep stands as after the same run kept through the check (another value given, which the recipe never reads).
    const checked = await keepOn("Pegs a2", pegs("    // a2"), { params: { unused: 1 } });
    check("the part ends the same whether the keep was proven or checked: the same steps, the same one shown", checked.dry === 1 && a.history.length > 20 && a.history === checked.history, { proven: a.history, checked: checked.history, dry: checked.dry });
  }
  const d = await keepOn("Pegs d", pegs("", "9.5"), { meshAtEnd: true });
  check("a run asked to mesh at its end skips a guard, so the defaults are checked", d.reply.ok === true && !!d.reply.kept && d.dry === 1, { reply: d.reply, dry: d.dry });
  const e = await keepOn("Pegs e", pegs('    let _bed = s.context().get("bedMm").is_some();', "10.0"), { timeoutS: 40 });
  check("a recipe that reads its context, kept from a run with another time limit: checked", e.reply.ok === true && !!e.reply.kept && e.dry === 1, { reply: e.reply, dry: e.dry });
  const f = await keepOn("Pegs f", pegs("", "10.5"), { timeoutS: 40 });
  check("one that never reads its context: the time limit is nothing it can see", f.reply.ok === true && !!f.reply.kept && f.dry === 0, { reply: f.reply, dry: f.dry });
  const g = await keepOn("Pegs g", pegs('    let _bed = s.context().get("bedMm").is_some();', "11.0"));
  check("a recipe that reads its context, kept from a run the check's own context matches: no second build", g.reply.ok === true && !!g.reply.kept && g.dry === 0, { reply: g.reply, dry: g.dry });
  // A new-part recipe: an apply may checkpoint and a dry run may not, which only a recipe reading its context sees.
  const fresh = (extra = "", size = "12.0") => ["use lime_recipe::{ops, Session};", "fn main() {", "    let mut s = Session::start();", extra, `    let p = s.solid_new(ops::cuboid(${size}, 10.0, 4.0)).unwrap();`, "    s.done(&p);", "}"].join("\n");
  let before = dryRuns;
  const h = await call("recipe_run", { source: fresh(), name: "fresh_h", keep: { title: "Fresh h", description: "x" } });
  check("a new-part recipe kept beside other parts is checked: the check is also that it needs nothing on the plate", h.ok === true && !!h.kept && dryRuns === before + 1, { h, dry: dryRuns - before });
  before = dryRuns;
  const alone = new Session(fakeEngine());
  const h2 = await alone.call("recipe_run", { source: fresh("", "12.5"), name: "fresh_h2", keep: { title: "Fresh h2", description: "x" } });
  check("a new-part recipe kept with its defaults on an empty plate: no second build", h2.ok === true && !!h2.kept && dryRuns === before, { h2, dry: dryRuns - before });
  before = dryRuns;
  const i = await call("recipe_run", { source: fresh('    let _c = s.context().at("limits.canCheckpoint");', "13.0"), name: "fresh_i", keep: { title: "Fresh i", description: "x" } });
  check("a new-part recipe that reads its context is checked: an apply may checkpoint, a dry run may not", i.ok === true && !!i.kept && dryRuns === before + 1, { i, dry: dryRuns - before });
  before = dryRuns;
  const j = await call("recipe_run", { source: late.replace("10.0, 10.0, 10.0", "10.0, 10.0, 11.0"), name: "late_j", keep: { title: "Late j", description: "x" } });
  check("a late parameter is still refused at keep, by the check's own run", j.ok === true && String(j.keepRefused).includes("Declare width before the first call (line 5)") && dryRuns === before + 1, { j, dry: dryRuns - before });
  Session.prototype.recipeRun = inner;
}

// --- nugget save {source, id}: the id is the one named, and an existing id gets the next version, with the plate as it was.
{
  const plate = async () => JSON.stringify(((await call("plate_list", {})).objects as { object: string }[]).map((row) => row.object));
  const before = await plate();
  const first = await call("nugget", { action: "save", kind: "plugin", source: flange(" + 3.0"), id: "base-flange", title: "Base flange", description: "First." });
  check("nugget save {source, id} keeps the plugin under the id named", first.ok === true && first.id === "base-flange" && first.version === 1, first);
  const versioned = await call("nugget", { action: "save", kind: "plugin", source: flange(" + 3.5"), id: "base-flange", title: "Heavier flange", description: "Taller." });
  check("and the same id with other code is the next version, whatever the title", versioned.ok === true && versioned.id === "base-flange" && versioned.version === 2, versioned);
  check("and nothing was left on the plate", (await plate()) === before, await plate());
  check("the title of the new version is the title given", ((await call("plugin", { action: "get", id: "base-flange" })).data as { title?: string }).title === "Heavier flange");
  const named = await call("nugget", { action: "save", kind: "plugin", source: flange(" + 4.0"), id: "my-own-flange", title: "Bolt-circle flange", description: "Named." });
  check("an id that is new becomes the plugin's id, not the title's slug", named.ok === true && named.id === "my-own-flange" && named.version === 1, named);
  // The same from a run: `from` says where the code is, `id` which plugin it is.
  const run = await call("recipe_run", { source: flange(" + 3.75"), name: "flange-try" });
  check("a run to keep", run.ok === true, run);
  const fromRun = await call("nugget", { action: "save", kind: "plugin", from: "flange-try", id: "base-flange", title: "Base flange, from a run", description: "Between." });
  check("nugget save {from, id} is the next version of the id named, not a plugin beside it", fromRun.ok === true && fromRun.id === "base-flange" && fromRun.version === 3, fromRun);
  await call("model_undo", {});
  const shipped = listShipped()[0]!.header.plugin;
  const taken = await call("nugget", { action: "save", kind: "plugin", source: flange(" + 5.0"), id: shipped, title: "Anything", description: "x" });
  check("a shipped plugin's id cannot be taken, with a sentence", taken.ok === false && String(taken.reason).includes("ships with Lime Slice"), taken);
  check("and the plate is still as it was", (await plate()) === before);
}

if (failed > 0) {
  console.error(`plugin: ${failed} failed`);
  process.exit(1);
}
console.log("plugin: all passed");
