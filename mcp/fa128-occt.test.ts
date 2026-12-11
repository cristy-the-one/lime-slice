/**
 * Epson FA-128 against real Open CASCADE, beside kicad-blocks-occt.test.ts.
 *
 * One recipe, mcp/fixtures/fa-128.rs, built from the blocks on typed pads (FA-128_E_Ver2.1 page 6: 0.95 × 0.85 at
 * (±0.725, ±0.575)). The datasheet's order wins over the grid's top-left default: pin 1 is bottom-left. The KiCad
 * check must pass with 4 feet, overhang 0, a standoff, and a box within 0.1 mm of 2.0 × 1.6 × 0.50. The MCP calls
 * that make and read the part are counted. No family plugin.
 *
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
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
    console.error("fa128-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("fa128-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
if (!findLust()) {
  if (ci || process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("fa128-occt: lust is required");
    process.exit(1);
  }
  console.log("fa128-occt: skipped (set LIME_LUST)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-fa128-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");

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
const mcpCalls: string[] = [];
const call = async (name: string, args: unknown = {}) => {
  mcpCalls.push(name);
  return (await session.call(name, args)) as Record<string, unknown>;
};
type Row = Record<string, unknown> & { passed?: unknown; verdict?: unknown; reason?: unknown };
type Box = { min: number[]; max: number[] };

/** Typed pads, footprint numbers. Pin 1 bottom-left, then counter-clockwise, as FA-128_E_Ver2.1 page 6. */
const PADS = [
  { number: "1", x: -0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "2", x: 0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "3", x: 0.725, y: -0.575, w: 0.95, h: 0.85 },
  { number: "4", x: -0.725, y: -0.575, w: 0.95, h: 0.85 },
];

const source = readFileSync(join(root, "mcp", "fixtures", "fa-128.rs"), "utf8");
const recipeLines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);

function extent(box: Box | undefined): number[] | null {
  if (!box?.min || !box?.max || box.min.length < 3 || box.max.length < 3) return null;
  return [0, 1, 2].map((i) => box.max[i]! - box.min[i]!);
}
function within(got: number[] | null, want: number[], tol = 0.1) {
  return !!got && got.length === want.length && got.every((v, i) => Math.abs(v - want[i]!) <= tol);
}
function centre(box: Box | undefined): number[] | null {
  if (!box?.min || !box?.max || box.min.length < 3) return null;
  return [0, 1, 2].map((i) => (box.min[i]! + box.max[i]!) / 2);
}

await call("project_create", {});
const ran = await call("recipe_run", { source, name: "fa128", params: { pads: PADS } });
const kicad = (ran.kicad ?? {}) as Row;
const pads = (kicad.pads ?? {}) as Row;
const padRows = (pads.pads ?? []) as Row[];
const seating = (kicad.seating ?? {}) as Row;
const leads = (seating.leads ?? []) as string[];
const pinRows = (kicad.pins ?? []) as Row[];
console.log(`FA-128: ${JSON.stringify(ran.ok === true ? kicad.verdict : ran.reason ?? ran)}`);
console.log(`FA-128 recipe session calls ${String(ran.calls)} buildMs ${String(ran.buildMs)} runMs ${String(ran.runMs)}`);
const params = (ran.params ?? []) as Row[];
const cited = params.filter((row) => typeof row.source === "string").map((row) => row.name);
const estimated = params.filter((row) => row.estimated === true).map((row) => row.name);
console.log(`FA-128 provenance: sourced ${cited.join(", ")}; estimated ${estimated.join(", ")}`);
check("the FA-128 recipe passes the KiCad check", ran.ok === true && kicad.passed === true, ran.ok === true ? kicad : ran);
check("4 feet on 4 pads, overhang 0", padRows.length === 4 && padRows.every((row) => row.lead !== null && row.overhangMm === 0) && /4 feet on 4 pads, largest overhang 0 mm/.test(String(kicad.verdict)), pads);
check("the four feet are the four pins", leads.length === 4 && leads.every((name) => /^Pin [1-4]$/.test(name)), leads);
check("each pin lies on its own pad", pinRows.length === 4 && pinRows.every((row) => row.ok === true), pinRows);
const standoff = kicad.standoffMm;
check("the standoff is the estimated 0.02 mm (the sheet gives none; a flush body would cover the lands)", typeof standoff === "number" && Math.abs(standoff - 0.02) <= 0.01, standoff);

const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: "FA-128.step" });
const box = extent(exported.bboxMm as Box | undefined);
check("the box is 2.0 × 1.6 × 0.50 within 0.1 mm", exported.ok === true && within(box, [2.0, 1.6, 0.5]), { box: exported.bboxMm, size: box });
const parts = (exported.parts ?? []) as { name?: string; bboxMm?: Box; colour?: string }[];
const pin1 = centre(parts.find((row) => row.name === "Pin 1")?.bboxMm);
console.log(`FA-128 pin 1 centre ${JSON.stringify(pin1)} (datasheet order: bottom-left; the grid default would put pin 1 at the top)`);
check("pin 1 is the bottom-left terminal, not the grid's top-left default", !!pin1 && pin1[0]! < -0.5 && pin1[1]! < -0.4, pin1);
const colours = new Set(parts.map((row) => row.colour));
check("the ceramic, the gold terminals and the nickel cover each have their colour", colours.has("#f0efe8") && colours.has("#d4af37") && colours.has("#a8a9ad"), [...colours]);

const inspected = await call("file_inspect", { path: String(exported.path) });
check("file_inspect reads the STEP, one colour a solid", inspected.ok === true && inspected.format === "step" && inspected.colours === "per solid", inspected);

const made = mcpCalls.filter((name) => name !== "project_create");
console.log(`FA-128 MCP calls ${made.length} (under 10): ${made.join(", ")}; recipe lines ${recipeLines}`);
check("a new part takes under 10 MCP calls", made.length < 10 && made.length === 3 && made.join(",") === "recipe_run,export,file_inspect", mcpCalls);

if (failed) {
  console.error(`fa128-occt: ${failed} failed`);
  process.exit(1);
}
console.log("fa128-occt: all checks passed");
process.exit(0);
