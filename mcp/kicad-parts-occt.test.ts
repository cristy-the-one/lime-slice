/**
 * The shipped chip family on real Open CASCADE.
 *
 * Pull requests run the representative set: a 0603 resistor on R_Lime_0603, a 1206 capacitor on C_Lime_1206,
 * an 0805 inductor on a hand-made land of the same fillet rules as the fixtures, and one refusal (no MLCC at 2010).
 * LIME_KICAD_SWEEP=1 also builds every EIA size. That sweep is not what pull requests run; the nightly Platforms
 * job runs the lust sweep in mcp/kicad-parts-sweep.test.ts.
 *
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";
import { CHIP_RC, CHIP_RC_SPECS } from "../src/plugins/kicad-parts.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("kicad-parts-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("kicad-parts-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
if (!findLust()) {
  if (ci || process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("kicad-parts-occt: lust is required");
    process.exit(1);
  }
  console.log("kicad-parts-occt: skipped (set LIME_LUST)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-kicad-chip-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");
for (const name of ["R_Lime_0603.kicad_mod", "C_Lime_1206.kicad_mod"]) {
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

/** A hand-made two-pad land, the same fillet goals as mcp/fixtures/kicad/generate.mjs. Not from a library. */
function writeChip(name: string, l: number, w: number, band: number): string {
  const toe = 0.35;
  const heel = 0.05;
  const side = 0.05;
  const court = 0.25;
  const length = band + toe + heel;
  const width = w + 2 * side;
  const center = (l - band + toe - heel) / 2;
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  const pads = [{ n: "1", x: -center }, { n: "2", x: center }];
  let maxX = l / 2;
  let maxY = w / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + length / 2);
    maxY = Math.max(maxY, width / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + court));
  const cyY = fmt(ceil01(maxY + court));
  const bx = fmt(l / 2);
  const by = fmt(w / 2);
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice's chip family: ${name}. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${bx} -${by}) (end ${bx} ${by}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    lines.push(`\t(pad "${pad.n}" smd roundrect (at ${fmt(pad.x)} 0) (size ${fmt(length)} ${fmt(width)}) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25))`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  const file = `${name}.kicad_mod`;
  writeFileSync(join(workspace, file), `${lines.join("\n")}\n`);
  return file;
}

const engine = loadEngineWorker(root);
const session = new Session(engine);
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;
type Box = { min: number[]; max: number[] };
type Report = Record<string, unknown> & { passed?: unknown; verdict?: unknown; standoffMm?: unknown };
function extent(box: Box | undefined): number[] | null {
  if (!box?.min || !box?.max || box.min.length < 3 || box.max.length < 3) return null;
  return [0, 1, 2].map((i) => box.max[i]! - box.min[i]!);
}
function within(got: number[] | null, want: number[], tol = 0.1) {
  return !!got && got.length === want.length && got.every((v, i) => Math.abs(v - want[i]!) <= tol);
}

await call("project_create", {});

const refused = await call("recipe_run", { plugin: CHIP_RC, params: { kind: "capacitor", size: "2010", footprint: "R_Lime_0603.kicad_mod" } });
const plate = await call("plate_list", {});
const left = Array.isArray(plate.objects) ? plate.objects.length : -1;
check("2010 capacitor is refused, and the plate stays empty", refused.ok === false && String(refused.reason).includes("No standard MLCC thickness for 2010") && left === 0, { reason: refused.reason, parts: left });

async function built(label: string, params: Record<string, unknown>, want: [number, number, number], parts: number) {
  const ran = await call("recipe_run", { plugin: CHIP_RC, params });
  const report = (ran.kicad ?? {}) as Report;
  const metrics = ran.metrics as Record<string, unknown> | undefined;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  check(`${label}: the KiCad check passes`, ran.ok === true && report.passed === true, ran.ok === true ? report : ran);
  check(`${label}: ${parts} parts`, metrics?.parts === parts && metrics?.family === "chip_rc", metrics);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  check(`${label}: the box is L × W × T within 0.1 mm`, within(box, want), { box: exported.bboxMm, size: box, want });
  const stand = report.standoffMm;
  check(`${label}: standoff is within 0.05 mm of 0, and the body is off the pads`, typeof stand === "number" && stand > 0.01 && stand <= 0.05, stand);
  return ran.ok === true && report.passed === true;
}

await built("0603 resistor", { kind: "resistor", size: "0603", footprint: "R_Lime_0603.kicad_mod" }, [1.6, 0.8, 0.45], 4);
await built("1206 capacitor", { kind: "capacitor", size: "1206", footprint: "C_Lime_1206.kicad_mod" }, [3.2, 1.6, 1.6], 3);
const inductor = writeChip("L_Lime_0805", 2, 1.25, 0.5);
await built("0805 inductor", { kind: "inductor", size: "0805", footprint: inductor }, [2, 1.25, 0.5], 3);

if (process.env.LIME_KICAD_SWEEP === "1") {
  for (const row of CHIP_RC_SPECS) {
    const file = writeChip(`Chip_${row.kind}_${row.size}`, row.l, row.w, row.band);
    await built(`${row.size} ${row.kind}`, { kind: row.kind, size: row.size, footprint: file }, [row.l, row.w, row.t], row.kind === "resistor" ? 4 : 3);
  }
  const again = await call("recipe_run", { plugin: CHIP_RC, params: { kind: "capacitor", size: "2512", footprint: inductor } });
  check("2512 capacitor is refused", again.ok === false && String(again.reason).includes("No standard MLCC thickness for 2512"), again.reason);
}

if (failed) {
  console.error(`kicad-parts-occt: ${failed} failed`);
  process.exit(1);
}
console.log("kicad-parts-occt: all passed");
process.exit(0);
