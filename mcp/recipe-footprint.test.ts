/**
 * Recipe API 1.27: `s.footprint()` and `s.footprint_file(path)` over MCP on the stand-in engine (the KiCad building
 * blocks plan's host change, docs/plan-kicad-parts.md section 8). Only the synthetic footprints in mcp/fixtures/kicad.
 *
 * 1. SW_Lime_4Lead.kicad_mod read by path: pad 1 at (-3, 2) in the model's frame and (-3, -2) in the footprint's (R8
 *    once), the paste-only pad left out, the courtyard the ±4.2 × ±3 box with y negated, the model entry's path, and
 *    the file's sha256 and bytes as Node reads them; the run's reply lists the file under footprints.
 * 2. THT_Lime_2Pin.kicad_mod: THT, pad 2's oval drill read as 0.8, the NPTH hole present, no reader warnings; the
 *    model entry's offset, rotation and .wrl are the end-of-run check's warnings, not the reader's.
 * 3. The order: footprint_file's path, then a text param footprint (an empty one is passed over), then //! footprint:,
 *    then a pads param; none of them gives the plan's sentence. The window's host answers pads and refuses a file.
 * 4. The //! kicad: check checks the footprint the run read: a footprint_file path or a footprint param over the header.
 * 5. A rerun after the footprint file changed stands, with a warning naming both hashes.
 * Needs lust (LIME_LUST); skipped without it, a failure with LIME_RECIPE_REQUIRED=1.
 */
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { fakeEngine } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";
import { KICAD_SOURCES } from "../src/plugins/kicad-parts.ts";
import { recipeFootprint } from "./session/kicad.ts";
import { EMBEDDED_FOOTPRINT, FOOTPRINT_FILE_IN_APP, FOOTPRINT_NONE, footprintSource, padsFootprint } from "../src/recipe/footprint.ts";
import { RECIPE_TOOLS } from "../src/recipe/host.ts";
import { AppRecipeCalls } from "../src/recipe/app-calls.ts";
import { type R } from "./test-kit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-footprint-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-mcp-footprint-lib-"));
process.env.LIME_MCP_FAKE = "1";
for (const name of ["SW_Lime_4Lead.kicad_mod", "THT_Lime_2Pin.kicad_mod"]) copyFileSync(join(root, "mcp", "fixtures", "kicad", name), join(workspace, name));
const sha = (name: string) => createHash("sha256").update(readFileSync(join(workspace, name))).digest("hex");

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`);
}

// --- No lust needed: the call is a recipe call, and the shared order and the window's answers.
check("footprint is a recipe call", RECIPE_TOOLS.has("footprint"));
check("the order: a path first", JSON.stringify(footprintSource("//! footprint: a.kicad_mod", { footprint: "b.kicad_mod", pads: [] }, "c.kicad_mod")) === '{"from":"call","path":"c.kicad_mod"}');
check("then a text param footprint", JSON.stringify(footprintSource("//! footprint: a.kicad_mod", { footprint: "b.kicad_mod", pads: [] })) === '{"from":"param","path":"b.kicad_mod"}');
check("an empty footprint param is passed over for the header", JSON.stringify(footprintSource("//! footprint: a.kicad_mod", { footprint: " ", pads: [] })) === '{"from":"header","path":"a.kicad_mod"}');
check("then the pads param, with the //! kicad: kind", JSON.stringify(footprintSource("//! kicad: tht", { pads: [] })) === '{"from":"pads","pads":[],"kind":"tht"}');
check("and none of them is none", footprintSource("", {}).from === "none");
const typed = padsFootprint('[{"number":1,"x":-3,"y":-2,"w":1.4,"h":1}]', "smd");
check("typed pads (a JSON text param) answer with R8 applied, no file and no courtyard", !("reason" in typed) && JSON.stringify(typed.pads[0]!.at) === "[-3,2]" && JSON.stringify(typed.pads[0]!.fp) === "[-3,-2]" && typed.file === "" && typed.sha256 === "" && typed.bytes === 0 && typed.courtyard === null && typed.models.length === 0, typed);

// The window's host (the Plugins panel): typed pads are answered, a named file is refused with a sentence, none is the
// plan's sentence. It reads no workspace file.
{
  const noEngine = { tree: async () => ({}), open: async () => ({}) };
  const ask = async (source: string, params: R, args: R = {}) => {
    const app = new AppRecipeCalls(null, noEngine, { chordMm: 0.05 });
    app.source = source;
    app.params = params;
    return app.call({ id: 1, tool: "footprint", args, line: 1 });
  };
  const text = readFileSync(join(workspace, "SW_Lime_4Lead.kicad_mod"), "utf8").replace(/\r\n?/g, "\n");
  const saved = JSON.parse(JSON.stringify({ footprint: EMBEDDED_FOOTPRINT + text })) as R;
  for (const { id, body } of KICAD_SOURCES) {
    const app = await ask(body, saved);
    const mcp = await recipeFootprint(body, saved);
    check(id + " reads the saved footprint in both hosts", app.ok === true && "pads" in mcp &&
      mcp.pads.pads.length === 4 && mcp.pads.courtyard !== null && JSON.stringify(mcp.pads) === JSON.stringify(app.result), app);
  }
  const bad = await ask("", { footprint: EMBEDDED_FOOTPRINT + "invalid" });
  check("invalid embedded footprint refused", bad.ok === false);
  const explicit = await ask("", saved, { path: "other.kicad_mod" });
  check("explicit path still takes priority", explicit.ok === false && explicit.error === FOOTPRINT_FILE_IN_APP);
  const appPads = await ask("//! kicad: smd", { pads: [{ number: 1, x: -3, y: -2, w: 1.4, h: 1 }] });
  check("the Plugins panel answers typed pads", appPads.ok === true && JSON.stringify(((appPads.result as R).pads as R[])[0]!.at) === "[-3,2]", appPads);
  const appFile = await ask("//! footprint: SW_Lime_4Lead.kicad_mod", { pads: [{ number: 1, x: -3, y: -2, w: 1.4, h: 1 }] });
  check("the Plugins panel refuses a footprint file (the header) with a sentence", appFile.ok === false && appFile.error === FOOTPRINT_FILE_IN_APP, appFile);
  const appPath = await ask("", {}, { path: "SW_Lime_4Lead.kicad_mod" });
  check("and footprint_file's path the same way", appPath.ok === false && appPath.error === FOOTPRINT_FILE_IN_APP, appPath);
  const appNone = await ask("", {});
  check("and none with the plan's sentence", appNone.ok === false && appNone.error === FOOTPRINT_NONE, appNone);
}

const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") check("lust is required here (LIME_LUST)", false);
  else console.log("recipe-footprint: the recipe runs skipped (set LIME_LUST to a lust build)");
  finish();
}

const session = new Session(fakeEngine());
session.clientName = "recipe-footprint-test";
const call = async (tool: string, args: R): Promise<R> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, thrown: err instanceof Error ? err.message : String(err) };
  }
};

/** A recipe that reads a footprint with `read` and ends with what it read as its metrics. */
function recipe(read: string, header: string[] = []): string {
  return [
    ...header,
    "use lime_recipe::{kicad, ops, Json, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    `    let read = ${read};`,
    "    let body = s.solid_new(ops::cuboid(5.0, 5.0, 2.0)).unwrap();",
    "    match read {",
    "        Ok(fp) => {",
    "            let kind = if fp.kind == kicad::Kind::Tht { \"tht\" } else { \"smd\" };",
    "            let mut m = Json::obj().set(\"name\", fp.name.as_str()).set(\"file\", fp.file.as_str()).set(\"sha256\", fp.sha256.as_str()).set(\"bytes\", fp.bytes).set(\"kind\", kind).set(\"pads\", fp.pads.len()).set(\"warnings\", fp.warnings.len());",
    "            for p in fp.pads.iter() {",
    "                let t = match p.pad_type { kicad::PadType::Smd => \"smd\", kicad::PadType::ThruHole => \"thru_hole\", kicad::PadType::NpThruHole => \"np_thru_hole\" };",
    "                m = m.set(format!(\"pad {}\", p.number).as_str(), Json::obj().set(\"at\", p.at).set(\"fp\", p.fp).set(\"type\", t).set(\"drill\", p.drill.unwrap_or(-1.0)));",
    "            }",
    "            if let Some(c) = fp.courtyard { m = m.set(\"courtyard\", c); }",
    "            if !fp.models.is_empty() { m = m.set(\"model\", fp.models[0].path.as_str()); }",
    "            s.done_with(&body, m);",
    "        }",
    "        Err(e) => s.done_with(&body, Json::obj().set(\"refused\", e.reason.as_str())),",
    "    }",
    "}",
    "",
  ].join("\n");
}
const metrics = (out: R) => (out.metrics ?? {}) as R;
const pad = (out: R, n: string) => (metrics(out)[`pad ${n}`] ?? {}) as R;

// --- 1. The switch footprint by path.
const sw = await call("recipe_run", { source: recipe('s.footprint_file("SW_Lime_4Lead.kicad_mod")'), name: "fp_sw" });
console.log(`  SW: ${JSON.stringify(sw.metrics ?? sw)}`);
check("footprint_file reads the switch footprint", sw.ok === true && metrics(sw).name === "SW_Lime_4Lead" && metrics(sw).file === "SW_Lime_4Lead.kicad_mod" && metrics(sw).kind === "smd", sw);
check("pad 1 is at (-3, 2) in the model's frame and (-3, -2) in the footprint's: R8, once", JSON.stringify(pad(sw, "1").at) === "[-3,2]" && JSON.stringify(pad(sw, "1").fp) === "[-3,-2]", pad(sw, "1"));
check("the paste-only pad at 0, 0 is left out", metrics(sw).pads === 4 && metrics(sw)["pad "] === undefined, metrics(sw));
const court = (metrics(sw).courtyard ?? []) as number[][];
check("the courtyard is the ±4.2 × ±3 box, y negated", court.length === 4 && JSON.stringify(court[0]) === "[-4.2,3]" && Math.max(...court.map((p) => p[0]!)) === 4.2 && Math.min(...court.map((p) => p[1]!)) === -3, court);
check("the model entry's path ends in SW_Lime_4Lead.step", String(metrics(sw).model).endsWith("SW_Lime_4Lead.step"), metrics(sw).model);
const swBytes = readFileSync(join(workspace, "SW_Lime_4Lead.kicad_mod")).length;
check("sha256 and bytes are the file's, as Node reads it", metrics(sw).sha256 === sha("SW_Lime_4Lead.kicad_mod") && metrics(sw).bytes === swBytes, { got: [metrics(sw).sha256, metrics(sw).bytes], want: [sha("SW_Lime_4Lead.kicad_mod"), swBytes] });
check("the run's reply lists the file under footprints", JSON.stringify(sw.footprints) === JSON.stringify({ "SW_Lime_4Lead.kicad_mod": { sha256: sha("SW_Lime_4Lead.kicad_mod"), bytes: swBytes } }), sw.footprints);

// --- 2. The THT footprint, with the end-of-run check on it.
const tht = await call("recipe_run", { source: recipe('s.footprint_file("THT_Lime_2Pin.kicad_mod")', ["//! kicad: tht"]), name: "fp_tht" });
console.log(`  THT: ${JSON.stringify(tht.metrics ?? tht)}`);
check("the THT footprint reads as THT", tht.ok === true && metrics(tht).kind === "tht", tht);
check("pad 2's oval drill is read as its smaller width, 0.8", pad(tht, "2").drill === 0.8 && pad(tht, "2").type === "thru_hole", pad(tht, "2"));
check("the NPTH hole is there as NpThruHole", pad(tht, "").type === "np_thru_hole" && metrics(tht).pads === 3, metrics(tht));
check("the reader gives no warnings", metrics(tht).warnings === 0, metrics(tht));
const thtEntry = ((tht.kicad as R | undefined)?.modelEntry ?? {}) as R;
console.log(`  THT check model entry: ${JSON.stringify(thtEntry.text ?? tht.kicad)}`);
check("the check warns about the model entry's offset, rotation and .wrl", /model offset is \(0, 0, 0\.5\)/.test(String(thtEntry.text)) && /model rotation is \(0, 0, 90\)/.test(String(thtEntry.text)) && /THT_Lime_2Pin\.wrl/.test(String(thtEntry.text)), tht.kicad);

// --- 3. The order.
const header = ["//! footprint: SW_Lime_4Lead.kicad_mod"];
const byParam = await call("recipe_run", { source: recipe("s.footprint()", header), name: "fp_param", params: { footprint: "THT_Lime_2Pin.kicad_mod" } });
check("a text param footprint comes before //! footprint:", byParam.ok === true && metrics(byParam).name === "THT_Lime_2Pin", byParam.metrics ?? byParam);
const emptyParam = await call("recipe_run", { source: recipe("s.footprint()", header), name: "fp_empty", params: { footprint: "" } });
check("an empty footprint param is passed over: the header's file", emptyParam.ok === true && metrics(emptyParam).name === "SW_Lime_4Lead", emptyParam.metrics ?? emptyParam);
const pads = [{ number: 1, x: -3, y: -2, w: 1.4, h: 1 }, { number: 2, x: 3, y: -2, w: 1.4, h: 1 }];
const overPads = await call("recipe_run", { source: recipe("s.footprint()", header), name: "fp_header", params: { pads } });
check("//! footprint: comes before a pads param", overPads.ok === true && metrics(overPads).name === "SW_Lime_4Lead" && metrics(overPads).pads === 4, overPads.metrics ?? overPads);
const byPads = await call("recipe_run", { source: recipe("s.footprint()"), name: "fp_pads", params: { pads } });
check("a pads param alone gives typed pads: no file, R8 applied", byPads.ok === true && metrics(byPads).file === "" && metrics(byPads).pads === 2 && JSON.stringify(pad(byPads, "1").at) === "[-3,2]" && byPads.footprints === undefined, byPads.metrics ?? byPads);
const none = await call("recipe_run", { source: recipe("s.footprint()"), name: "fp_none" });
check("none of them gives the plan's sentence", none.ok === true && metrics(none).refused === FOOTPRINT_NONE, none.metrics ?? none);
const missing = await call("recipe_run", { source: recipe('s.footprint_file("Nope.kicad_mod")'), name: "fp_missing" });
check("a file that is not there is refused with the reader's sentence", missing.ok === true && /^That file was not found: /.test(String(metrics(missing).refused)), missing.metrics ?? missing);
// The window's host: pads are answered, a file is refused with a sentence (src/recipe/app-calls.ts).
check("the Plugins panel's sentence for a file names MCP and the pads param", FOOTPRINT_FILE_IN_APP.includes("recipe_run") && FOOTPRINT_FILE_IN_APP.includes("pads param"));

// --- 4. The //! kicad: check checks the footprint the run read.
const entryPath = (out: R) => String((((out.kicad as R | undefined)?.modelEntry as R | undefined)?.model as R | undefined)?.path ?? "");
const verdict = (out: R) => String((out.kicad as R | undefined)?.verdict ?? "");
const readByPath = await call("recipe_run", { source: recipe('s.footprint_file("THT_Lime_2Pin.kicad_mod")', ["//! kicad: smd", ...header]), name: "fp_check_path" });
console.log(`  check after footprint_file: ${verdict(readByPath)}`);
check("after footprint_file, the check reads that file, not the header's", readByPath.ok === true && entryPath(readByPath).endsWith("THT_Lime_2Pin.wrl") && /footprint THT_Lime_2Pin\.kicad_mod/.test(verdict(readByPath)), readByPath.kicad ?? readByPath);
const readByParam = await call("recipe_run", { source: recipe("s.footprint()", ["//! kicad: smd", ...header]), name: "fp_check_param", params: { footprint: "THT_Lime_2Pin.kicad_mod" } });
check("a footprint param: the run and the check read the same file", readByParam.ok === true && metrics(readByParam).name === "THT_Lime_2Pin" && entryPath(readByParam).endsWith("THT_Lime_2Pin.wrl"), readByParam.kicad ?? readByParam);
const noCall = await call("recipe_run", { source: recipe("Err::<kicad::Footprint, lime_recipe::Refusal>(lime_recipe::Refusal { reason: String::from(\"not read\"), line: 0 })", ["//! kicad: smd", ...header]), name: "fp_check_nocall", params: { footprint: "THT_Lime_2Pin.kicad_mod" } });
check("a run that reads none: the check follows the same order (the param over the header)", noCall.ok === true && entryPath(noCall).endsWith("THT_Lime_2Pin.wrl"), noCall.kicad ?? noCall);

// --- 5. A rerun after the file changed: a warning with both hashes, and the run stands.
const before = sha("SW_Lime_4Lead.kicad_mod");
writeFileSync(join(workspace, "SW_Lime_4Lead.kicad_mod"), `${readFileSync(join(workspace, "SW_Lime_4Lead.kicad_mod"), "utf8")}\n`);
const after = sha("SW_Lime_4Lead.kicad_mod");
const rerun = await call("recipe_run", { object: String(sw.object), params: {} });
const warning = ((rerun.warnings ?? []) as unknown[]).map(String).find((w) => w.startsWith("SW_Lime_4Lead.kicad_mod changed since this part was made"));
console.log(`  rerun warning: ${warning}`);
check("a rerun after the footprint changed stands", rerun.ok === true && metrics(rerun).sha256 === after, rerun);
check("with a warning that names both hashes", !!warning && warning.includes(before.slice(0, 12)) && warning.includes(after.slice(0, 12)) && warning.endsWith("the leads follow the new pads."), rerun.warnings);
const again = await call("recipe_run", { object: String(rerun.object ?? sw.object), params: {} });
check("a rerun of the same file again gives no warning", again.ok === true && !((again.warnings ?? []) as unknown[]).map(String).some((w) => w.includes("changed since this part was made")), again.warnings);

finish();

function finish(): never {
  if (failed) {
    console.error(`recipe-footprint: ${failed} failed`);
    process.exit(1);
  }
  console.log("recipe-footprint: all passed");
  process.exit(0);
}
