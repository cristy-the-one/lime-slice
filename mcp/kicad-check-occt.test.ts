/**
 * The KiCad model check (docs/plan-kicad-parts.md, milestone 7) through the MCP server against real Open CASCADE.
 *
 * A synthetic four-lead SMD switch on the hand-made footprint mcp/fixtures/kicad/SW_Lime_4Lead.kicad_mod, whose pads
 * are asymmetric in y: a body 5 × 5 × 2 mm at a 0.1 mm standoff as the root, and a 1.2 × 0.8 × 0.3 mm foot under each
 * pad, every part coloured.
 * - Right as built: every check passes, and the verdict says so.
 * - Pads typed with y not negated (the reader's negation bypassed): (c) fails, which proves the negation is done.
 * - Moved 0.3 mm: (c) and (d) say 0.3 mm, and (d) names the model_place call that fixes it.
 * - Turned 90° about Z (the leads placed turned, the root not): (c) fails and (d) says turned 90° with turnZ:-90.
 *   With the root turned instead, the call puts the root back at turnZ 0.
 * - Lifted 0.1 mm: (b) says so. A part left on the palette fails (e). A tab 0.5 mm past the courtyard fails (f), with
 *   where. Without a footprint only (a), (b), (e) and the standoff are checked.
 * - The check moves nothing: the root's pose is the same after it. A footprint that cannot be read is refused.
 * - A recipe with //! kicad: smd and //! footprint: ends its run with the check (needs lust).
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { rejects } from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    console.error("kicad-check-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("kicad-check-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-kicad-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";
// Never join a window: the bridge file is one that does not exist.
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");
const footprint = join(root, "mcp", "fixtures", "kicad", "SW_Lime_4Lead.kicad_mod");
copyFileSync(footprint, join(workspace, "SW_Lime_4Lead.kicad_mod"));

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
// A cold compile can outlast the synchronous MCP reply window.
async function runRecipe(args: { source: string; name: string }) {
  let reply = await call("recipe_run", args);
  for (let poll = 0; poll < 10 && reply.status === "running" && typeof reply.job === "string"; poll++) {
    reply = await call("slice_wait", { job: reply.job, timeoutS: 30 });
  }
  return reply;
}
type Row = Record<string, unknown> & { ok?: unknown; text?: string };
type Reply = Record<string, unknown> & { seating: Row; pads: Row; origin: Row; colours: Row; courtyard: Row; modelEntry: Row };
const kicad = async (spec: Record<string, unknown> = { footprint }) => (await call("model_check", { object: "Body", kicad: spec })) as Reply;

await call("project_create", {});

// --- The switch. Each part stands on z = 0, centred in X and Y, in its own frame; leads are placed in the body's.
const FEET: [number, number][] = [[-3, 2], [3, 2], [3, -1.5], [-3, -1.5]];
const body = String((await call("solid_new", { primitive: "box", dx: 5, dy: 5, dz: 2, name: "Body", colour: "#1c1c1e" })).object);
const leads: string[] = [];
for (const [i, [x, y]] of FEET.entries()) {
  const lead = String((await call("solid_new", { primitive: "box", dx: 1.2, dy: 0.8, dz: 0.3, name: `Lead ${i + 1}`, colour: "#c0c0c0" })).object);
  leads.push(lead);
  const placed = await call("model_place", { object: lead, to: body, x, y, z: -0.1, ...(i === 0 ? { assembly: "Switch" } : {}) });
  if (placed.ok !== true) check(`Lead ${i + 1} is placed`, false, placed);
}
const seated = await call("model_place", { object: body, z: 0.1 });
check("the body stands 0.1 mm off the board, the leads on it", seated.ok === true, seated);

// --- Right as built.
const right = await kicad();
console.log(`right as built: ${JSON.stringify(right)}`);
check("right as built: every check passes", right.ok === true && right.passed === true, right);
check("(b) the leads stand on z = 0", right.seating.ok === true && (right.seating.leads as string[]).length === 4, right.seating);
check("(c) four feet on four pads", right.pads.ok === true && (right.pads.pads as unknown[]).length === 4, right.pads);
check("(d) the origin is the anchor", right.origin.ok === true, right.origin);
check("(e) every part coloured", right.colours.ok === true, right.colours);
check("(f) inside the courtyard by 0.5 mm", right.courtyard.ok === true && right.courtyard.insideByMm === 0.5, right.courtyard);
check("(g) the model entry is clean", right.modelEntry.ok === true, right.modelEntry);
check("the standoff is 0.1 mm", right.standoffMm === 0.1, right.standoffMm);
check("pins by name: Lead 1 to Lead 4 over pads 1 to 4", Array.isArray(right.pins) && (right.pins as Row[]).every((row) => row.ok === true), right.pins);
check("the verdict line", /^KiCad model \(SMD, footprint SW_Lime_4Lead\.kicad_mod\): seating plane at z = 0; 4 feet on 4 pads, largest overhang 0 mm/.test(String(right.verdict)), right.verdict);
check("the assembly is named and the check says it moved nothing", right.assembly === "Switch" && /nothing was moved/.test(String(right.note)), right.note);
// A footprint can still point at an earlier model with its own offset.
const other = join(workspace, "SW_Lime_other.kicad_mod");
const shifted = readFileSync(footprint, "utf8").replace("offset (xyz 0 0 0)", "offset (xyz -0.3 0 0)");
writeFileSync(other, shifted.replace("SW_Lime_4Lead.step", "Other.step"));
const unrelated = await kicad({ footprint: other });
check("a different STEP leaves the stored switch seated and exposes the bad placement",
  unrelated.passed === true && (unrelated.asPlaced as Row)?.passed === false
  && /Other\.step.*-0\.3.*Set offset/.test(String(unrelated.modelEntry.text)), unrelated);
const matched = await kicad({ footprint: other, stepName: "folder/Other.step" });
const requested = await kicad({ footprint: other, placement: "entry" });
check("matching a STEP basename or requesting entry placement makes that offset decisive",
  [matched, requested].every(row => row.passed === false && (row.asStored as Row)?.passed === true), { matched, requested });
check("entry placement requires a visible model", (await kicad({ placement: "entry" })).ok === false);
await rejects(kicad({ footprint: other, placement: "unknown" }), /kicad\.placement/);
check("only STEP filenames identify a model", (await kicad({ footprint: other, stepName: "Other.stl" })).ok === false);

// The seating plane is the export reply's own number.
const exported = await call("export", { scope: "assembly", format: "step", assembly: "Switch", name: "SW_Lime_4Lead.step" });
check("the export reply's seating plane is the check's", exported.minZMm === right.seating.minZMm && JSON.stringify(exported.onMinZ) === JSON.stringify(right.seating.onMinZ), { export: [exported.minZMm, exported.onMinZ], check: [right.seating.minZMm, right.seating.onMinZ] });

// --- Pads typed with y not negated: the footprint's numbers read as model numbers. (c) fails.
// The model numbers typed as if they were the footprint's: the check negates them, so they land on the wrong side.
const bypassed = await kicad({ kind: "smd", pads: FEET.map(([x, y], i) => ({ number: i + 1, x, y, w: 1.4, h: 1 })) });
check("with y not negated, (c) fails: the negation is done", bypassed.ok === true && bypassed.pads.ok === false && bypassed.passed === false, bypassed.pads);
const typed = await kicad({ kind: "smd", pads: FEET.map(([x, y], i) => ({ number: i + 1, x, y: -y, w: 1.4, h: 1 })) });
check("typed in the footprint's numbers, (c) passes", typed.pads.ok === true, typed.pads);

// --- Moved 0.3 mm.
await call("model_place", { object: body, x: 0.3 });
const boxOf = async () => JSON.stringify(((await call("plate_list", {})).objects as Row[] | undefined)?.find((row) => row.object === body)?.assembledMm);
const before = await boxOf();
const moved = await kicad();
check("moved 0.3 mm: (c) says 0.3 mm", moved.pads.ok === false && moved.pads.shiftMm === 0.3 && /0\.3 mm off its pad/.test(String(moved.pads.text)), moved.pads);
check("moved 0.3 mm: (d) says 0.3 mm and the call", moved.origin.ok === false && moved.origin.movedMm === 0.3 && moved.origin.call === 'model_place {object:"Body", x:0}' && /on the assembly's root fixes it/.test(String(moved.origin.text)), moved.origin);
const compensated = join(workspace, "SW_Lime_compensated.kicad_mod");
writeFileSync(compensated, shifted);
// The actual exported name is known now. A separate export of a single lead cannot change it.
const pinExport = await call("export", { scope: "part", format: "step", object: leads[0], name: "Pin_Lime_1.step" });
check("the pin was exported separately", pinExport.ok === true, pinExport);
const otherAfterExport = await kicad({ footprint: other });
check("a different filename cannot compensate the exported assembly", otherAfterExport.passed === false
  && (otherAfterExport.asPlaced as Row)?.passed === true, otherAfterExport);
const placed = await kicad({ footprint: compensated });
const saved = placed.asStored as Reply;
check("the offset seats the assembly and the stored check keeps the STEP correction", placed.passed === true && placed.origin.fix === undefined && saved?.passed === false && saved.origin.call === moved.origin.call, placed);
const afterBox = await boxOf();
check("the check moved nothing", before === afterBox && /-2\.2/.test(afterBox), { before, after: afterBox });
await call("model_place", { object: body, x: 0 });

// --- Turned 90° about Z: the leads placed turned, the root unturned. The fix is turnZ:-90.
for (const [i, [x, y]] of FEET.entries()) await call("model_place", { object: leads[i], to: body, x: -y, y: x, z: -0.1 });
const turned = await kicad();
console.log(`turned 90°: ${JSON.stringify({ pads: turned.pads, origin: turned.origin, verdict: turned.verdict })}`);
check("turned 90°: (c) fails", turned.pads.ok === false, turned.pads);
check("turned 90°: (d) says turned 90° with turnZ:-90", turned.origin.turnedDeg === 90 && /turned 90° about Z/.test(String(turned.origin.text)) && turned.origin.call === 'model_place {object:"Body", turnZ:-90}', turned.origin);
// Turning the root by that call puts the feet on the pads.
await call("model_place", { object: body, turnZ: -90 });
const fixed = await kicad();
check("the call (d) names fixes it", fixed.passed === true, { pads: fixed.pads, origin: fixed.origin });
// The root turned instead: the call puts it back at 0.
for (const [i, [x, y]] of FEET.entries()) await call("model_place", { object: leads[i], to: body, x, y, z: -0.1 });
await call("model_place", { object: body, turnZ: 90 });
const rootTurned = await kicad();
check("a root turned 90°: (d) says turnZ:0", rootTurned.origin.turnedDeg === 90 && rootTurned.origin.call === 'model_place {object:"Body", turnZ:0}', rootTurned.origin);
await call("model_place", { object: body, turnZ: 0 });

// --- Lifted 0.1 mm.
await call("model_place", { object: body, z: 0.2 });
const lifted = await kicad();
check("lifted 0.1 mm: (b) says so", lifted.seating.ok === false && /lifted by 0\.1 mm/.test(String(lifted.seating.text)) && /model_place \{object:"Body", z:0\.1\} sets it on the board/.test(String(lifted.seating.text)), lifted.seating);
await call("model_place", { object: body, z: 0.1 });

// --- A part on the palette.
await call("model_place", { object: leads[3], colour: null });
const palette = await kicad();
check("a part on the palette fails (e)", palette.colours.ok === false && JSON.stringify(palette.colours.palette) === JSON.stringify(["Lead 4"]), palette.colours);
await call("model_place", { object: leads[3], colour: "#c0c0c0" });

// --- Without a footprint.
const bare = await kicad({});
check("without a footprint only (a), (b), (e) and the standoff", bare.ok === true && JSON.stringify(bare.checked) === JSON.stringify(["a", "b", "e", "standoff"]) && bare.pads === undefined && /only \(a\) units/.test(String(bare.note)), bare);

// --- Refusals change nothing.
const notKicad = await call("model_check", { object: "Body", kicad: { footprint: join(root, "package.json") } });
check("a file that is not a .kicad_mod is refused", notKicad.ok === false && /\.kicad_mod/.test(String(notKicad.reason)), notKicad);
const bad = join(workspace, "back.kicad_mod");
writeFileSync(bad, '(footprint "B" (layer "B.Cu") (attr smd) (pad "1" smd rect (at 0 0) (size 1 1) (layers "B.Cu")))');
const back = await call("model_check", { object: "Body", kicad: { footprint: bad } });
check("a back footprint is refused with its sentence", back.ok === false && /on the back/.test(String(back.reason)), back);
const both = await call("model_check", { object: "Body", kicad: { footprint, pads: [] } });
check("footprint and pads together are refused", both.ok === false, both);

// --- A tab 0.5 mm past the courtyard (y 3.5 in the model, the courtyard ends at 3).
const tab = String((await call("solid_new", { primitive: "box", dx: 1, dy: 1, dz: 0.5, name: "Tab", colour: "#1c1c1e" })).object);
await call("model_place", { object: tab, to: body, x: 0, y: 3, z: 1 });
const past = await kicad();
check("a part 0.5 mm past the courtyard fails (f), with where", past.courtyard.ok === false && past.courtyard.outMm === 0.5 && past.courtyard.part === "Tab" && /Tab reaches 0\.5 mm past the F\.CrtYd courtyard, at \(/.test(String(past.courtyard.text)), past.courtyard);

// Import the written STEP as a new model. Its assembly name is irrelevant to file matching.
const imported = await call("mesh_import", { path: exported.path });
check("the synthetic switch STEP imports", imported.ok === true, imported);
if (imported.ok === true) {
  const recheck = await call("model_check", { object: imported.object, kicad: { footprint: compensated } });
  check("an imported STEP selects its matching entry", recheck.ok === true && !!recheck.asStored
    && recheck.asPlaced === undefined && /As placed by KiCad/.test(String(recheck.verdict)), recheck);
}

// --- A recipe's header.
const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") check("lust is required for the recipe header", false);
  else console.log("recipe header: skipped (set LIME_LUST)");
} else {
  const source = [
    "//! kicad: smd",
    "//! footprint: SW_Lime_4Lead.kicad_mod",
    "use lime_recipe::{ops, Json, Session};",
    "",
    "fn main() {",
    "    let mut s = Session::start();",
    "    let body = s.solid_new(ops::cuboid(5.0, 5.0, 2.0).set(\"name\", \"Case\").set(\"colour\", \"#1c1c1e\")).unwrap();",
    "    s.call(\"model_place\", Json::obj().set(\"object\", body.object.as_str()).set(\"z\", 0.1)).unwrap();",
    "    let feet = [[-3.0, 2.0], [3.0, 2.0], [3.0, -1.5], [-3.0, -1.5]];",
    "    for (i, f) in feet.iter().enumerate() {",
    "        let lead = s.solid_new(ops::cuboid(1.2, 0.8, 0.3).set(\"name\", format!(\"Pin {}\", i + 1).as_str()).set(\"colour\", \"#c0c0c0\")).unwrap();",
    "        s.attach(&lead, &body, [f[0], f[1], -0.1], [0.0, 0.0, 0.0]).unwrap();",
    "    }",
    "    s.done(&body);",
    "}",
    "",
  ].join("\n");
  copyFileSync(other, join(workspace, "SW_Lime_4Lead.kicad_mod"));
  const ran = await runRecipe({ source, name: "kicad_switch" });
  const report = (ran.kicad ?? {}) as Row;
  console.log(`recipe kicad: ${JSON.stringify(report.verdict ?? ran)}`);
  check("a recipe with //! kicad: ends with the check on what it built", ran.ok === true && report.passed === true && /KiCad model \(SMD, footprint SW_Lime_4Lead\.kicad_mod\)/.test(String(report.verdict)), ran.ok === true ? report : ran);
  check("recipe_run checks its new model as stored and warns about the other STEP",
    (report.asPlaced as Row)?.passed === false && /Other\.step.*-0\.3/.test(String((report.modelEntry as Row)?.text)), report);
  const badHeader = await runRecipe({ source: source.replace("//! kicad: smd", "//! kicad: bga"), name: "kicad_switch_bad" });
  check("a //! kicad: word that is not smd or tht is said, and the run stands", badHeader.ok === true && /takes smd or tht/.test(String((badHeader.kicad as Row | undefined)?.reason)), badHeader.kicad ?? badHeader);
}

if (failed) {
  console.error(`kicad-check-occt: ${failed} failed`);
  process.exit(1);
}
console.log("kicad-check-occt: all checks passed");
process.exit(0);
