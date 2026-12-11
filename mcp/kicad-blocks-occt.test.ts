/**
 * KiCad building blocks (L2) against real Open CASCADE, beside kicad-check-occt.test.ts.
 *
 * Three recipes, kept small (the size sweep is the nightly job):
 * - a 0603 chip resistor on R_Lime_0603, which must pass the KiCad check;
 * - a 16-pin QFN with an exposed pad on QFN_Lime_16_3x3_EP, which must pass, and whose call count and build time
 *   are printed for the PR (QFN-16 calls … buildMs … runMs …);
 * - one refusal, the chip body whose bands leave no body.
 *
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset. Family plugins are not in this file.
 */
import { copyFileSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("kicad-blocks-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("kicad-blocks-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
if (!findLust()) {
  if (ci || process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("kicad-blocks-occt: lust is required");
    process.exit(1);
  }
  console.log("kicad-blocks-occt: skipped (set LIME_LUST)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-kicad-blocks-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");
for (const name of ["R_Lime_0603.kicad_mod", "QFN_Lime_16_3x3_EP.kicad_mod"]) {
  copyFileSync(join(root, "mcp", "fixtures", "kicad", name), join(workspace, name));
}

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const engine = loadEngineWorker(root);
const session = new Session(engine);
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;
type Row = Record<string, unknown> & { passed?: unknown; verdict?: unknown; reason?: unknown };

await call("project_create", {});

const CHIP = [
  "//! kicad: smd",
  "//! footprint: R_Lime_0603.kicad_mod",
  "//! api: 1.28",
  "use lime_recipe::kicad::{self, BodyBox, ChipBody, EndCap, Lead, Package, Role};",
  "use lime_recipe::Session;",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  "    s.mesh_at_end();",
  "    let fp = s.footprint().unwrap();",
  "    let dims = match kicad::chip_size(\"0603\", \"resistor\") {",
  "        Some(v) => v,",
  "        None => s.refuse(\"0603 is not a chip size.\"),",
  "    };",
  "    let (body, _coat) = kicad::chip_body(&mut s, &ChipBody {",
  "        l: dims.l, w: dims.w, t: dims.t, band: dims.band, inset: 0.025, top_coat: 0.02, role: Role::AluminaWhite,",
  "    }).unwrap();",
  "    let cap = EndCap { band: dims.band, w: dims.w, t: dims.t, role: Role::LeadTin };",
  "    let sites = kicad::dual(1, dims.l, 0.80);",
  "    let package = Package {",
  "        body: BodyBox { dx: dims.l, dy: dims.w },",
  "        span: [dims.l, dims.w],",
  "        a1: 0.0,",
  "        a2: 0.0,",
  "        pitch: dims.l,",
  "    };",
  "    kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &Lead::EndCap(cap), None).unwrap();",
  "    s.done(&body.part);",
  "}",
  "",
].join("\n");

const QFN = [
  "//! kicad: smd",
  "//! footprint: QFN_Lime_16_3x3_EP.kicad_mod",
  "//! api: 1.28",
  "use lime_recipe::kicad::{self, BodyBox, ExposedPad, Lead, MouldedBody, NoLeadPad, Package, Pin1Mark, Role};",
  "use lime_recipe::Session;",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  "    s.mesh_at_end();",
  "    let fp = s.footprint().unwrap();",
  "    let d = 3.0;",
  "    let e = 3.0;",
  "    let a = 0.90;",
  "    let a1 = 0.02;",
  "    let a2 = a - a1;",
  "    let h = a1 + 0.20;",
  "    let pitch = 0.50;",
  "    let l = 0.40;",
  "    let b = 0.25;",
  "    let terminal = NoLeadPad { b, l, h, pullback: 0.0, overhang: 0.0, role: Role::LeadTin };",
  "    let lead = Lead::NoLead(terminal.clone());",
  "    let ep = ExposedPad { d2: 1.70, e2: 1.70, h, at: [0.0, 0.0], number: \"17\".to_string(), role: Role::LeadTin };",
  "    let body_box = BodyBox { dx: e, dy: d };",
  "    let sites = kicad::quad(4, 4, pitch, pitch, 1.425, 1.425);",
  "    if let Err(why) = kicad::check_row(4, pitch, b, d, 0.1, \"terminals\") { s.refuse(&why); }",
  "    if let Err(why) = kicad::check_exposed_pad(1.70, 1.70, d, e, 0.5 * e - l, 0.5 * d - l, 0.15) { s.refuse(&why); }",
  "    if let Err(why) = kicad::check_heights(a, a1, a2) { s.refuse(&why); }",
  "    let mut pockets = match kicad::terminal_pockets(&fp, &sites, pitch, &lead, &body_box, a1, Some(&ep)) {",
  "        Ok(p) => p,",
  "        Err(why) => s.refuse(&why),",
  "    };",
  "    match kicad::pin1_pocket(&Pin1Mark::new(), d, e, a1 + a2) {",
  "        Ok(Some(pocket)) => pockets.push(pocket),",
  "        Ok(None) => {}",
  "        Err(why) => s.refuse(&why),",
  "    }",
  "    let body = kicad::moulded_body(&mut s, &MouldedBody {",
  "        d, e1: e, a1, a2, a, pockets, role: Role::EpoxyBlack,",
  "    }).unwrap();",
  "    let package = Package { body: body_box, span: [e, d], a1, a2, pitch };",
  "    kicad::fit_to_footprint(&mut s, &fp, &body, &sites, &package, &lead, Some(&ep)).unwrap();",
  "    match kicad::pin1_mark(&mut s, &Pin1Mark::new(), d, e, a1 + a2).unwrap() {",
  "        Some((mark, at)) => { kicad::attach(&mut s, &mark, \"centre\", &body.part, &at).unwrap(); }",
  "        None => {}",
  "    }",
  "    s.done(&body.part);",
  "}",
  "",
].join("\n");

const REFUSAL = [
  "//! api: 1.28",
  "use lime_recipe::kicad::{self, ChipBody, Role};",
  "use lime_recipe::Session;",
  "",
  "fn main() {",
  "    let mut s = Session::start();",
  "    let _body = kicad::chip_body(&mut s, &ChipBody {",
  "        l: 1.6, w: 0.8, t: 0.45, band: 0.8, inset: 0.025, top_coat: 0.0, role: Role::MlccTan,",
  "    }).unwrap();",
  "    s.refuse(\"the bands should have been refused\");",
  "}",
  "",
].join("\n");

const BANDS = "The two terminal bands (2 × 0.8 mm) leave less than 0.1 mm of body in a 1.6 mm chip.";

type Box = { min: number[]; max: number[] };
function extent(box: Box | undefined): number[] | null {
  if (!box?.min || !box?.max || box.min.length < 3 || box.max.length < 3) return null;
  return [0, 1, 2].map((i) => box.max[i]! - box.min[i]!);
}
function within(got: number[] | null, want: number[], tol = 0.1) {
  return !!got && got.length === want.length && got.every((v, i) => Math.abs(v - want[i]!) <= tol);
}

const refused = await call("recipe_run", { source: REFUSAL, name: "kicad_bands" });
const plate = await call("plate_list", {});
const left = Array.isArray(plate.objects) ? plate.objects.length : -1;
check(
  "bands that leave no body are refused with that sentence, and the plate stays empty",
  refused.ok === false && String(refused.reason).includes(BANDS) && left === 0,
  { reason: refused.reason, parts: left },
);

const chip = await call("recipe_run", { source: CHIP, name: "kicad_0603" });
const chipKicad = (chip.kicad ?? {}) as Row;
console.log(`0603: ${JSON.stringify(chip.ok === true ? chipKicad.verdict : chip.reason ?? chip)}`);
check("a 0603 chip on R_Lime_0603 passes the KiCad check", chip.ok === true && chipKicad.passed === true, chip.ok === true ? chipKicad : chip);
const chipExport = await call("export", { scope: "assembly", format: "step", assembly: chip.object, name: "R_Lime_0603.step" });
const chipBox = extent(chipExport.bboxMm as Box | undefined);
check("the 0603 box is L × W × T within 0.1 mm", within(chipBox, [1.6, 0.8, 0.45]), { box: chipExport.bboxMm, size: chipBox });
const chipStand = chipKicad.standoffMm;
check(
  "the 0603 standoff is the datasheet's 0 within 0.1 mm, and the body is off the seating plane",
  typeof chipStand === "number" && chipStand > 0.01 && Math.abs(chipStand - 0) <= 0.1,
  chipStand,
);

const qfn = await call("recipe_run", { source: QFN, name: "kicad_qfn16" });
const qfnKicad = (qfn.kicad ?? {}) as Row;
const calls = qfn.calls;
const buildMs = qfn.buildMs;
const runMs = qfn.runMs;
console.log(`QFN-16 calls ${calls} buildMs ${buildMs} runMs ${runMs}`);
console.log(`QFN-16: ${JSON.stringify(qfn.ok === true ? qfnKicad.verdict : qfn.reason ?? qfn)}`);
check("a QFN-16 on QFN_Lime_16_3x3_EP passes the KiCad check", qfn.ok === true && qfnKicad.passed === true, qfn.ok === true ? qfnKicad : qfn);
check("the QFN-16 run reports its call count and its build time", typeof calls === "number" && calls > 0 && typeof runMs === "number", { calls, buildMs, runMs });
const qfnExport = await call("export", { scope: "assembly", format: "step", assembly: qfn.object, name: "QFN_Lime_16.step" });
const qfnBox = extent(qfnExport.bboxMm as Box | undefined);
check("the QFN-16 box is 3 × 3 × A within 0.1 mm", within(qfnBox, [3, 3, 0.9]), { box: qfnExport.bboxMm, size: qfnBox });
const qfnTop = (qfnExport.bboxMm as Box | undefined)?.max?.[2];
const qfnBottom = (qfnExport.bboxMm as Box | undefined)?.min?.[2];
check(
  "the QFN-16 top is A exactly, not A plus the pin-1 dot",
  typeof qfnTop === "number" && typeof qfnBottom === "number" && Math.abs(qfnTop - 0.9) <= 1e-4 && Math.abs(qfnBottom) <= 1e-4 && Math.abs(qfnTop - qfnBottom - 0.9) <= 1e-4,
  { box: qfnExport.bboxMm },
);
check("the QFN-16 standoff is 0.02 mm", qfnKicad.standoffMm === 0.02, qfnKicad.standoffMm);

if (failed) {
  console.error(`kicad-blocks-occt: ${failed} failed`);
  process.exit(1);
}
console.log("kicad-blocks-occt: all checks passed");
process.exit(0);
