/**
 * E1 "nothing silent" (docs/plan-agent-ergonomics.md §4): one check per item.
 * Items 1–5 and 8 need lust. Items 6 and 7 run on the stand-in engine either way.
 * Skips the lust items without lust; LIME_RECIPE_REQUIRED=1 makes that a failure.
 */
import { type PluginParam } from "../src/plugin-file.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeEngine } from "./engine.ts";
import { findLust, lustFeatures } from "./recipe.ts";
import { bodyHash, readPlugin, writePlugin, type PluginHeader } from "./plugins.ts";
import { writePreset } from "./nuggets.ts";
import { Session } from "./session.ts";
import { type R } from "./test-kit.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-nothing-ws-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-nothing-lib-"));
process.env.LIME_PLUGIN_AUTHOR = "Test";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`);
}

const callOf = (session: Session) => (name: string, args: unknown = {}) => session.call(name, args) as Promise<R>;
function objectsOf(session: Session): string[] {
  return (session as unknown as { objects: { id: string }[] }).objects.map((obj) => obj.id);
}
function lineOf(source: string, needle: string): number {
  return source.split("\n").findIndex((line) => line.includes(needle)) + 1;
}

const USE = "use lime_recipe::{ops, Json, Session};\n\n";

// --- Item 6. Point replies name the frame the points are in. An assembly member is frame "part".
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const body = await call("solid_new", { primitive: "box", dx: 30, dy: 20, dz: 16 });
  const lid = await call("solid_new", { primitive: "box", dx: 12, dy: 10, dz: 8 });
  const placed = await call("model_place", { object: lid.object, to: body.object });
  const measured = await call("measure", { object: lid.object, faceA: 0, faceB: 1 });
  const cut = await call("section", { object: lid.object, planes: [{ origin: [0, 0, 4], normal: [0, 0, 1] }] });
  const ray = await call("surface_at", { object: lid.object, point: [0, 0, 40], direction: [0, 0, -1] });
  const described = await call("model_describe", { object: lid.object, limit: 1 });
  const guide = await call("guide", { topic: "recipes", full: true });
  const text = String(guide.text ?? "");
  const named = placed.ok === true
    && measured.ok === true && measured.frame === "part"
    && cut.ok === true && cut.frame === "part"
    && ray.ok === true && ray.frame === "part"
    && described.frame === "part";
  // The guide rule is the docs half of this item: assembly members answer in the part frame, as the code does.
  const rule = /assembly member/.test(text) && /answers in the part frame/.test(text) && !text.includes("model space for a part model_place moved or turned");
  check("item 6: point tools name the part frame, and the guide says an assembly member does", named && rule, { placed, measured, cut: { ok: cut.ok, frame: cut.frame, reason: cut.reason }, ray: { ok: ray.ok, frame: ray.frame }, described: described.frame, rule });
}

// --- Item 7. model_edit keeps the label it is given.
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const made = await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 20 });
  const hole = { kind: "hole", origin: [0, 0, 20], axis: [0, 0, -1], diameterMm: 4, depth: 8, label: "pin bore" };
  const applied = await call("model_apply", { object: made.object, probe: true, op: hole });
  const edited = await call("model_edit", { object: made.object, node: applied.node, probe: true, op: { ...hole, diameterMm: 6, label: "pin bore" } });
  const history = await call("model_history", { object: made.object });
  const labels = ((history.nodes ?? []) as { label?: string; current?: boolean }[]);
  const current = labels.find((row) => row.current);
  check("item 7: model_edit keeps the label it is given", edited.ok === true && current?.label === "pin bore", { edited, current, labels });
}

const lust = findLust();
if (!lust || !lustFeatures(lust).markUnread) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("nothing-silent: lust 0.3.0+ with --mark-unread is required (LIME_LUST)");
    process.exit(1);
  }
  console.log("nothing-silent: lust items skipped (set LIME_LUST to lust 0.3.0+)");
  if (failed) process.exit(1);
  process.exit(0);
}

const MISSED = `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(60.0, 20.0, 10.0)).unwrap();
    s.apply_later(&p, Json::obj().set("kind", "hole").set("origin", [0.0, 0.0, 10.0]).set("axis", [0.0, 0.0, -1.0]).set("diameterMm", 20.0).set("depth", 4.0)).unwrap();
    s.done(&p);
}
`;

/** The same recipe with a hole that fits: nothing is refused, so strict has nothing to fail on. */
const CLEAN = MISSED.replace("20.0).set(\"depth\"", "4.0).set(\"depth\"");

// --- Item 1. Strict is the default (7.4.0). No header rolls an unread refused step back.
// `//! strict: true` still rolls it back. `//! strict: false` is no longer an opt-out: the run is strict like the rest and
// carries one note saying so (it was removed after 7.5.1).
const REMOVED = "//! strict: false was removed after 7.5.1: this run is strict. Read or handle each queued step's result.";
const REFUSED = "A queued step was refused and the recipe never read it";
function notesOf(reply: R): string[] {
  return ((reply.notes ?? []) as string[]);
}
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const reply = await call("recipe_run", { source: MISSED, name: "missed", timeoutS: 120 });
  const buried = notesOf(reply).some((note) => note.includes("apply_later was refused"));
  const at = lineOf(MISSED, "apply_later");
  const rolledBack = reply.ok === false && !buried && objectsOf(session).length === 0 && String(reply.reason ?? "").includes(`${REFUSED}: line ${at} model_apply`);
  check("item 1: an unread refused step with no header rolls the run back", rolledBack, { reply: { ok: reply.ok, reason: reply.reason, warnings: reply.warnings, notes: reply.notes }, left: objectsOf(session) });
  const strict = new Session(fakeEngine());
  const strictCall = callOf(strict);
  const rolled = await strictCall("recipe_run", { source: `//! strict: true\n${MISSED}`, name: "missed-strict", timeoutS: 120 });
  const back = rolled.ok === false && objectsOf(strict).length === 0;
  check("item 1: //! strict: true rolls the run back", back, { rolled: { ok: rolled.ok, reason: rolled.reason, code: rolled.code }, left: objectsOf(strict) });
  const loose = new Session(fakeEngine());
  const looseCall = callOf(loose);
  const opted = `  //! strict: false  \n${MISSED}`;
  const warned = await looseCall("recipe_run", { source: opted, name: "missed-loose", timeoutS: 120 });
  const looseAt = lineOf(opted, "apply_later");
  const looseNotes = notesOf(warned);
  const failedLoose = warned.ok === false && objectsOf(loose).length === 0 && !looseNotes.some((note) => note.includes("apply_later was refused"))
    && String(warned.reason ?? "").includes(`${REFUSED}: line ${looseAt} model_apply`)
    && looseNotes.filter((note) => note === REMOVED).length === 1;
  check("item 1: //! strict: false no longer opts out: the run fails, rolls back, and notes the removal once", failedLoose, { warned: { ok: warned.ok, warnings: warned.warnings, notes: warned.notes, reason: warned.reason }, left: objectsOf(loose) });
  const clean = new Session(fakeEngine());
  const cleanReply = await callOf(clean)("recipe_run", { source: `//! strict: false\n${CLEAN}`, name: "clean-loose", timeoutS: 120 });
  check("item 1: //! strict: false with no unread refused step succeeds, with the removal note once", cleanReply.ok === true && objectsOf(clean).length > 0 && notesOf(cleanReply).filter((note) => note === REMOVED).length === 1, { cleanReply: { ok: cleanReply.ok, notes: cleanReply.notes, reason: cleanReply.reason }, left: objectsOf(clean) });
  check("item 1: no header and //! strict: true add no removal note", !notesOf(reply).includes(REMOVED) && !notesOf(rolled).includes(REMOVED), { bare: reply.notes, strict: rolled.notes });
  const again = cleanReply.ok === true ? await callOf(clean)("recipe_run", { object: cleanReply.object, timeoutS: 120 }) : { ok: false };
  check("item 1: a rerun follows the stored source header", again.ok === true && objectsOf(clean).length > 0 && notesOf(again).filter((note) => note === REMOVED).length === 1, { again: { ok: again.ok, warnings: again.warnings, notes: again.notes, reason: again.reason }, left: objectsOf(clean) });
}

const SIZED = (header: string) => `${header}use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let d = s.number("diameter", 20.0).range(1.0, 40.0).get();
    let p = s.solid_new(ops::cuboid(60.0, 20.0, 10.0)).unwrap();
    s.apply_later(&p, Json::obj().set("kind", "hole").set("origin", [0.0, 0.0, 10.0]).set("axis", [0.0, 0.0, -1.0]).set("diameterMm", d).set("depth", 4.0)).unwrap();
    s.done(&p);
}
`;

/** SIZED with a default hole that fits, so the plugin builds with its own defaults. */
const SIZED_OK = (header: string) => SIZED(header).replace("s.number(\"diameter\", 20.0)", "s.number(\"diameter\", 4.0)");

{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const bare = await call("recipe_run", { source: SIZED(""), name: "sized", params: { diameter: 4 }, timeoutS: 120, keep: { title: "Sized hole", description: "A hole." } });
  const refused = bare.ok === true && String(bare.keepRefused ?? "").startsWith("This plugin does not build with its own defaults") && String(bare.keepRefused ?? "").includes(REFUSED) && !readPlugin("sized-hole", process.env.LIME_PLUGINS_DIR);
  check("item 1: a kept plugin with no header fails its defaults check under strict", refused, { bare: { ok: bare.ok, keepRefused: bare.keepRefused, kept: bare.kept, reason: bare.reason, notes: bare.notes } });
  const loose = await call("recipe_run", { source: SIZED("//! strict: false\n"), name: "sized-loose", params: { diameter: 4 }, timeoutS: 120, keep: { title: "Loose hole", description: "A hole." } });
  const file = readPlugin("loose-hole", process.env.LIME_PLUGINS_DIR);
  const strictLoose = loose.ok === true && String(loose.keepRefused ?? "").startsWith("This plugin does not build with its own defaults") && String(loose.keepRefused ?? "").includes(REFUSED) && !file && notesOf(loose).filter((note) => note === REMOVED).length === 1;
  check("item 1: a plugin with //! strict: false fails its defaults check under strict, with the note once", strictLoose, { loose: { ok: loose.ok, kept: loose.kept, keepRefused: loose.keepRefused, notes: loose.notes, reason: loose.reason }, file: !!file });
  const okLoose = await call("recipe_run", { source: SIZED_OK("//! strict: false\n"), name: "fits-loose", timeoutS: 120, keep: { title: "Fits hole", description: "A hole." } });
  const fitsFile = readPlugin("fits-hole", process.env.LIME_PLUGINS_DIR);
  const fitsBody = fitsFile && !("reason" in fitsFile) ? fitsFile.body : "";
  const keptLoose = okLoose.ok === true && (okLoose.kept as { id?: string } | undefined)?.id === "fits-hole" && notesOf(okLoose).filter((note) => note === REMOVED).length === 1 && fitsBody.includes("//! strict: false") && !fitsBody.includes("//! strict: true");
  check("item 1: a plugin with //! strict: false that builds with its defaults is kept, with the note once", keptLoose, { okLoose: { ok: okLoose.ok, kept: okLoose.kept, keepRefused: okLoose.keepRefused, notes: okLoose.notes, reason: okLoose.reason }, body: fitsBody.slice(0, 240) });
}

function plant(id: string, body: string, params: PluginParam[] = []): void {
  const header: PluginHeader = { plugin: id, title: id, version: 1, description: "A queued drop.", author: "Test", api: "1.16", "source-sha256": bodyHash(body), created: "2026-11-26", target: "new", params };
  writePlugin(header, body, process.env.LIME_PLUGINS_DIR);
}

{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  plant("bare-drop", MISSED);
  plant("loose-drop", `//! strict: false\n${MISSED}`);
  plant("loose-clean", `//! strict: false\n${CLEAN}`);
  const outer = `${USE}fn main() {
    let mut s = Session::start();
    let missed = match s.run_plugin("loose-drop", Json::obj()) { Ok(_) => "ran".to_string(), Err(e) => e.reason };
    s.log(&missed);
    let said = match s.run_plugin("bare-drop", Json::obj()) { Ok(_) => "ran".to_string(), Err(e) => e.reason };
    s.log(&said);
    let loose = s.run_plugin("loose-clean", Json::obj()).unwrap().part;
    s.done(&loose);
}
`;
  const ran = await call("recipe_run", { source: outer, name: "nested-own", timeoutS: 120 });
  const notes = notesOf(ran);
  const follows = ran.ok === true && notes.filter((note) => note === `loose-clean: ${REMOVED}`).length === 1 && notes.some((note) => note.includes(`loose-drop: ${REFUSED}`)) && notes.some((note) => note.includes(`bare-drop: ${REFUSED}`)) && !notes.some((note) => note === REMOVED) && objectsOf(session).length === 1;
  check("item 1: a nested run follows its own header: loose-drop fails like bare-drop, loose-clean runs with one prefixed note", follows, { ran: { ok: ran.ok, notes, warnings: ran.warnings, reason: ran.reason, created: ran.created }, left: objectsOf(session) });
  const optedOuter = `//! strict: false\n${USE}fn main() {
    let mut s = Session::start();
    let said = match s.run_plugin("bare-drop", Json::obj()) { Ok(_) => "ran".to_string(), Err(e) => e.reason };
    s.log(&said);
    let p = s.solid_new(ops::cuboid(2.0, 2.0, 2.0)).unwrap();
    s.done(&p);
}
`;
  const over = await call("recipe_run", { source: optedOuter, name: "nested-over", timeoutS: 120 });
  const overNotes = notesOf(over);
  check("item 1: a run that carries the line is strict itself and does not change a nested run", over.ok === true && overNotes.filter((note) => note === REMOVED).length === 1 && overNotes.some((note) => note.includes(`bare-drop: ${REFUSED}`)), { over: { ok: over.ok, notes: overNotes, reason: over.reason } });
  const looseRun = await call("recipe_run", { plugin: "loose-drop", timeoutS: 120 });
  check("item 1: a kept plugin with the line and an unread refused step rolls back, with the note once", looseRun.ok === false && String(looseRun.reason ?? "").includes(REFUSED) && notesOf(looseRun).filter((note) => note === REMOVED).length === 1, { looseRun: { ok: looseRun.ok, reason: looseRun.reason, notes: looseRun.notes } });
  const pluginRun = await call("recipe_run", { plugin: "loose-clean", timeoutS: 120 });
  check("item 1: a kept plugin run follows its stored source header", pluginRun.ok === true && notesOf(pluginRun).filter((note) => note === REMOVED).length === 1, { pluginRun: { ok: pluginRun.ok, warnings: pluginRun.warnings, notes: pluginRun.notes, reason: pluginRun.reason } });
  const bareRun = await call("recipe_run", { plugin: "bare-drop", timeoutS: 120 });
  check("item 1: a kept plugin with no header rolls back", bareRun.ok === false && String(bareRun.reason ?? "").includes(REFUSED), { bareRun: { ok: bareRun.ok, reason: bareRun.reason, notes: bareRun.notes } });
  writePreset({ plugin: "loose-drop", name: "plain", params: {}, created: "2026-11-26" });
  writePreset({ plugin: "loose-clean", name: "plain", params: {}, created: "2026-11-26" });
  writePreset({ plugin: "bare-drop", name: "plain", params: {}, created: "2026-11-26" });
  const preset = await call("recipe_run", { plugin: "loose-clean", preset: "plain", timeoutS: 120 });
  const presetLoose = await call("recipe_run", { plugin: "loose-drop", preset: "plain", timeoutS: 120 });
  const presetBare = await call("recipe_run", { plugin: "bare-drop", preset: "plain", timeoutS: 120 });
  check("item 1: a preset run follows the plugin source header", preset.ok === true && notesOf(preset).filter((note) => note === REMOVED).length === 1 && presetLoose.ok === false && String(presetLoose.reason ?? "").includes(REFUSED) && notesOf(presetLoose).filter((note) => note === REMOVED).length === 1 && presetBare.ok === false && String(presetBare.reason ?? "").includes(REFUSED), { preset: { ok: preset.ok, notes: preset.notes, reason: preset.reason }, presetBare: { ok: presetBare.ok, reason: presetBare.reason } });
  const made = String(pluginRun.object ?? "");
  const rebuilt = made ? await call("recipe_run", { object: made, timeoutS: 120 }) : { ok: false };
  check("item 1: a rebuild follows the stamped plugin source header", rebuilt.ok === true && notesOf(rebuilt).filter((note) => note === REMOVED).length === 1, { rebuilt: { ok: rebuilt.ok, notes: rebuilt.notes, warnings: rebuilt.warnings, reason: rebuilt.reason } });
}

{
  const session = new Session(fakeEngine());
  const guide = await callOf(session)("guide", { topic: "recipes", full: true });
  const text = String(guide.text ?? "");
  check("item 1: the recipes guide says strict is the default from 7.4.0", text.includes("Strict is the default from 7.4.0") && text.includes("a refused queued step the recipe never reads fails the run") && text.includes("`//! strict: false` was removed after 7.5.1"), text.slice(0, 200));
}

const TWO = `${USE}fn main() {
    let mut s = Session::start();
    let w = s.number("width", 20.0).get();
    let a = s.solid_new(ops::cuboid(w, 10.0, 8.0)).unwrap();
    let b = s.solid_new(ops::cuboid(w, 12.0, 6.0)).unwrap();
    s.done(&a);
}
`;

// --- Item 2. A multi-part rerun that would drop a hand edit: dry lists it, apply refuses, replaceHandEdits allows it.
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const made = await call("recipe_run", { source: TWO, name: "pair", params: { width: 20 }, timeoutS: 120 });
  const created = (made.created ?? []) as string[];
  const object = String(made.object ?? "");
  const other = created.find((id) => id !== object) ?? "";
  const hole = await call("model_apply", { object: other, probe: true, op: { kind: "hole", origin: [0, 0, 6], axis: [0, 0, -1], diameterMm: 3, depth: 4, label: "hand hole" } });
  const history = await call("model_history", { object: other });
  const node = ((history.nodes ?? []) as { id?: string; label?: string }[]).find((row) => row.label === "hand hole");
  const edited = node ? await call("model_edit", { object: other, node: node.id, probe: true, op: { kind: "hole", origin: [1, 0, 6], axis: [0, 0, -1], diameterMm: 3, depth: 4, label: "hand hole" } }) : { ok: false };
  // With the values it had, both parts come out as before: nothing would be lost, so nothing is asked and it stays.
  const calm = await call("recipe_run", { object, mode: "dry", timeoutS: 120 });
  const same = await call("recipe_run", { object, timeoutS: 120 });
  const still = ((await call("model_history", { object: other })).nodes ?? []) as { label?: string }[];
  const run = session.find(object)?.tree?.nodes.get(0)?.run?.id;
  check("item 2: a part that comes out as before keeps the steps made on it by hand", calm.ok === true && calm.handEdits === undefined && same.ok === true && (same.replaced as string[] | undefined)?.includes(other) === true && still.filter((row) => row.label === "hand hole").length === 2 && notesOf(same).some((note) => note.includes("keeps the steps made by hand")), { calm: { ok: calm.ok, handEdits: calm.handEdits }, same: { ok: same.ok, replaced: same.replaced, notes: same.notes, reason: same.reason }, still });
  check("item 2: and belongs to the new run with the other part", run !== undefined && session.find(other)?.tree?.nodes.get(0)?.run?.id === run && session.objects.length === 2, { run, other: session.find(other)?.tree?.nodes.get(0)?.run });
  const dry = await call("recipe_run", { object, params: { width: 22 }, mode: "dry", timeoutS: 120 });
  const listed = (dry.handEdits ?? []) as { object?: string; kind?: string; label?: string }[];
  const lists = dry.ok === true && dry.dry === true && listed.some((row) => row.object === other && row.kind === "step") && listed.some((row) => row.object === other && row.kind === "branch");
  const refused = await call("recipe_run", { object, params: { width: 22 }, timeoutS: 120 });
  const refuses = refused.ok === false && String(refused.reason ?? "").includes("replaceHandEdits");
  const intact = ((await call("model_history", { object: other })).nodes as { label?: string }[]).some((row) => row.label === "hand hole");
  const replaced = refuses && intact ? await call("recipe_run", { object, params: { width: 22 }, replaceHandEdits: true, timeoutS: 120 }) : { ok: false };
  const after = await call("model_history", { object: other });
  const labels = ((after.nodes ?? []) as { label?: string }[]).map((row) => row.label);
  const gone = replaced.ok === true && !labels.includes("hand hole");
  check("item 2: a multi-part rerun lists hand edits when dry and refuses unless replaceHandEdits", made.ok === true && hole.ok === true && edited.ok === true && lists && refuses && gone, { made: { ok: made.ok, object, created, reason: made.reason }, hole, edited, dry: { ok: dry.ok, handEdits: dry.handEdits, warnings: dry.warnings, reason: dry.reason }, refused: { ok: refused.ok, reason: refused.reason }, replaced: { ok: replaced.ok, reason: replaced.reason }, labels });
}

function cup(width: number): string {
  return `${USE}fn main() {
    let mut s = Session::start();
    let w = s.number("width", ${width}.0).get();
    let p = s.solid_new(ops::cuboid(w, 8.0, 4.0)).unwrap();
    s.done(&p);
}
`;
}

// --- Item 3. nugget save {from} keeps the dry run's newer code, never the old code silently.
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const applied = await call("recipe_run", { source: cup(10), name: "cup", timeoutS: 120 });
  const first = await call("nugget", { action: "save", kind: "plugin", from: "cup", title: "Cup", description: "A cup." });
  const dry = await call("recipe_run", { source: cup(30), name: "cup", mode: "dry", timeoutS: 120 });
  const again = await call("nugget", { action: "save", kind: "plugin", from: "cup", title: "Cup", description: "A cup." });
  const got = await call("nugget", { action: "get", kind: "plugin", id: "cup", withSource: true });
  const source = String(got.source ?? "");
  const kept = again.ok === true && again.version === 2 && source.includes("30.0") && !source.includes("10.0");
  check("item 3: nugget save {from} keeps the dry run's code", applied.ok === true && first.ok === true && dry.ok === true && kept, { applied: applied.ok, first, dry: { ok: dry.ok, reason: dry.reason }, again, source: source.slice(0, 400) });
}

const BODY = (span: number) => `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(${span}.0, 10.0, 8.0)).unwrap();
    s.done(&p);
}
`;

// --- Item 4. keep of a name that differs only by punctuation from a kept id.
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const first = await call("recipe_run", { source: BODY(20), name: "tour", timeoutS: 120, keep: { title: "T-26 Touring Body", description: "A body." } });
  const second = await call("recipe_run", { source: BODY(22), name: "tour2", timeoutS: 120, keep: { title: "T26 Touring Body", description: "A body." } });
  const clash = readPlugin("t26-touring-body-2", process.env.LIME_PLUGINS_DIR);
  const meant = String(second.keepRefused ?? second.reason ?? "");
  const twin = readPlugin("t26-touring-body", process.env.LIME_PLUGINS_DIR);
  check("item 4: keep refuses a punctuation-only twin with did you mean", first.ok === true && first.kept !== undefined && meant.includes("did you mean t-26-touring-body?") && !clash && !twin, { first: { ok: first.ok, kept: first.kept, reason: first.reason }, second: { ok: second.ok, keepRefused: second.keepRefused, reason: second.reason, kept: second.kept }, clash: !!clash, twin: !!twin });
}

// --- Item 5. A rerun with object and no params names the reused params and their run.
{
  const session = new Session(fakeEngine());
  const call = callOf(session);
  const made = await call("recipe_run", { source: cup(10), name: "flange", params: { width: 12 }, timeoutS: 120 });
  const again = await call("recipe_run", { object: made.object, timeoutS: 120 });
  const text = JSON.stringify(again.warnings ?? "");
  const named = again.ok === true && text.includes("width") && text.includes("flange");
  const given = await call("recipe_run", { object: made.object, params: { width: 8 }, timeoutS: 120 });
  const quiet = !JSON.stringify(given.warnings ?? "").includes("Reused");
  check("item 5: a rerun with no params warns which params it reused", made.ok === true && named && given.ok === true && quiet, { made: { ok: made.ok, reason: made.reason }, again: { ok: again.ok, warnings: again.warnings, reason: again.reason }, given: { ok: given.ok, warnings: given.warnings, reason: given.reason } });
}

// --- Item 8. A refusal inside a queued run is reported at that tool's line, not an earlier one's.
{
  const engine = fakeEngine();
  const inner = engine.modelTree.bind(engine);
  engine.modelTree = (body: string) => {
    const req = JSON.parse(body) as { call?: string; op?: { kind?: string; source?: { kind?: string } } };
    const op = req.op;
    if (req.call === "apply" && op?.kind === "group" && op.source?.kind === "queue") return JSON.stringify({ error: "The cut does not change the part." });
    const text = JSON.stringify(op ?? {});
    if (op?.kind === "boolean" && text.includes("[12,") && (req.call === "probe" || req.call === "apply")) return JSON.stringify({ ok: false, error: "The cut does not change the part." });
    return inner(body);
  };
  const source = `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(60.0, 20.0, 10.0)).unwrap();
    let _ = s.apply(&p, ops::boolean_corner("cut", ops::cuboid(4.0, 4.0, 20.0), [-12.0, 0.0, -5.0]));
    let _ = s.apply(&p, ops::boolean_corner("cut", ops::cuboid(4.0, 4.0, 20.0), [12.0, 0.0, -5.0]));
    s.done(&p);
}
`;
  const session = new Session(engine);
  const reply = await callOf(session)("recipe_run", { source, name: "queued-fuse", timeoutS: 120 });
  const at = lineOf(source, "[12.0");
  const replayed = (reply.replayed as { line?: number } | undefined)?.line;
  check("item 8: a queued refusal is reported at the refused tool's line", reply.ok === true && replayed === at, { at, replayed, ok: reply.ok, reason: reply.reason, notes: reply.notes, refused: reply.refused });
}

// --- Item 9 (7.9.1). A fuse that stands apart from the part is refused, and a run that does not read its reply goes on
// without it. When the commit at the end then fails (here a mesh that does not close), its reason leads with that
// refused fuse, its line and how far it stood off, not only with open edges somewhere else on the part.
{
  const source = `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(20.0, 20.0, 10.0)).unwrap();
    let _ = s.apply(&p, ops::boolean_centre("fuse", ops::cylinder(3.0, 10.0), [0.0, 0.0, 65.0]));
    let _ = s.apply(&p, ops::boolean_corner("fuse", ops::cuboid(4.0, 4.0, 4.0), [8.0, 8.0, 8.0]));
    s.done_with(&p, Json::obj());
}
`;
  const session = new Session(fakeEngine());
  process.env.LIME_MCP_FAKE_OPEN = "1";
  const reply = await callOf(session)("recipe_run", { source, name: "apart-fuse", timeoutS: 120 }).finally(() => { delete process.env.LIME_MCP_FAKE_OPEN; });
  const at = lineOf(source, "[0.0, 0.0, 65.0]");
  const reason = String(reply.reason ?? "");
  const named = reply.ok === false && reply.code === "recipe-commit"
    && reason.startsWith(`This step was refused earlier on box (${String(reply.object)}), so its piece is not in it: line ${at} model_apply (This would add a separate body`)
    && !reason.includes("Fix that step first")
    && /\d+(\.\d+)? mm/.test(reason.slice(0, reason.indexOf(") ")))
    && reason.includes("could not be committed to the plate: The solid's mesh does not close")
    && objectsOf(session).length === 0;
  check("item 9: a commit that fails after a refused fuse lists that fuse, its line and its gap first, as a possible cause", named, { ok: reply.ok, code: reply.code, reason: reply.reason, refused: reply.refused, left: objectsOf(session) });
}

// --- Item 9, a refusal the recipe handled: a cut that misses is refused, the recipe falls back on another step, and the
// commit then fails. Only fuses refused for standing apart are listed, so this commit's reason leads with no step.
{
  const source = `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(20.0, 20.0, 10.0)).unwrap();
    match s.apply(&p, ops::boolean_corner("cut", ops::cuboid(3.0, 3.0, 3.0), [0.0, 0.0, 60.0])) {
        Ok(_) => {}
        Err(_) => { s.apply(&p, ops::boolean_corner("cut", ops::cuboid(3.0, 3.0, 3.0), [0.0, 0.0, 9.0])).unwrap(); }
    }
    s.done_with(&p, Json::obj());
}
`;
  const session = new Session(fakeEngine());
  process.env.LIME_MCP_FAKE_OPEN = "1";
  const reply = await callOf(session)("recipe_run", { source, name: "handled-cut", timeoutS: 120 }).finally(() => { delete process.env.LIME_MCP_FAKE_OPEN; });
  const reason = String(reply.reason ?? "");
  const refusedRows = (reply.refused ?? []) as unknown[];
  check("item 9: a handled refusal is not blamed when the commit fails", reply.ok === false && reply.code === "recipe-commit" && refusedRows.length === 1 && reason.startsWith(`The recipe ran, but box (${String(reply.object)}) could not be committed`), { ok: reply.ok, code: reply.code, reason: reply.reason, refused: reply.refused });
}

// --- The bloodwork findings, 2. A mesh that does not close is told by the part's name, the step it has been open since,
// and that step's line: of steps built one by one, and of a queue (the stand-in engine shows each of its steps as its end).
{
  const run = async (body: string, openAt: number, queue: "0" | "1") => {
    process.env.LIME_RECIPE_QUEUE = queue;
    const source = `${USE}fn main() {
    let mut s = Session::start();
    let p = s.solid_new(ops::cuboid(20.0, 20.0, 10.0).set("name", "Flask")).unwrap();
${body}    s.done(&p);
}
`;
    const engine = fakeEngine();
    const session = new Session(engine);
    const real = engine.modelTree.bind(engine);
    // The step whose tool stands at x = openAt leaves a loose triangle, which the steps after it keep.
    engine.modelTree = (body: string) => {
      const request = JSON.parse(body) as { call?: string; op?: { origin?: number[]; steps?: { origin?: number[] }[] } };
      if (request.call === "apply" && [request.op, ...(request.op?.steps ?? [])].some((op) => op?.origin?.[0] === openAt)) process.env.LIME_MCP_FAKE_OPEN = "1";
      try { return real(body); } finally { delete process.env.LIME_MCP_FAKE_OPEN; }
    };
    const reply = await callOf(session)("recipe_run", { source, name: "flask", timeoutS: 120 }).finally(() => { delete process.env.LIME_RECIPE_QUEUE; });
    return { reply, line: (text: string) => lineOf(source, text) };
  };
  const cuts = ["-6.0", "-3.0", "2.0", "5.0"].map((x) => `    s.apply(&p, ops::boolean_corner("cut", ops::cuboid(1.0, 1.0, 20.0), [${x}, 0.0, -5.0])).unwrap();\n`).join("");
  const placed = await run(cuts, 2, "0");
  const at = placed.line("[2.0,");
  check("a mesh that stays open is told by the part's name and the step's line", placed.reply.ok === false && placed.reply.code === "recipe-commit" && placed.reply.line === at && String(placed.reply.reason).includes(`but Flask (${String(placed.reply.object)}) could not be committed`) && String(placed.reply.reason).includes(`, line ${at}. The run was taken back.`) && !String(placed.reply.reason).includes("model_check lists"), placed.reply);
  const queued = await run(cuts, 2, "1");
  check("and so is a queue's", queued.reply.ok === false && queued.reply.line === queued.line("[-6.0,") && (queued.reply.queued as { booleans?: number } | undefined)?.booleans === 1, { line: queued.reply.line, reason: queued.reply.reason, queued: queued.reply.queued });
}

if (failed) {
  console.error(`nothing-silent: ${failed} failed`);
  process.exit(1);
}
console.log("nothing-silent: all checks passed");
