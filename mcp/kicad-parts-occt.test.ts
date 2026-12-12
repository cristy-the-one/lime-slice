/**
 * The shipped chip family on real Open CASCADE.
 *
 * Pull requests run the representative set: a 0603 resistor on R_Lime_0603, a 1206 capacitor on C_Lime_1206,
 * an 0805 inductor on a hand-made land of the same fillet rules as the fixtures, and one refusal (no MLCC at 2010).
 * The no-lead family is the first speed test: QFN-16 on QFN_Lime_16_3x3_EP and the 56-pin QFN on
 * TQFN_Lime_56_8x8_EP, each warm, plus a DFN-8 and one refusal (the exposed pad inside the 0.15 mm floor).
 * The gull-wing family builds SOIC-8 on SOIC_Lime_8 and HTSSOP-16 on HTSSOP_Lime_16_EP, plus TSSOP-8,
 * TSSOP-16, VSSOP-8 and HVSSOP-8 on hand-made lands of the same fillet rules, and two refusals (an exposed
 * pad in the footprint while D2 is 0, and a foot that does not clear the gauge plane).
 * The SOT-23 family builds SOT-23-5 on SOT23_Lime_5, plus SOT-23-3 and SOT-23-6 on hand-made lands of the
 * same fillet rules, and one refusal (the 5-pin footprint read as SOT-23-3). SOT-23-5 and SOT-23-3 also
 * build on lands 0.3 mm in from the lead tips; the same lands shifted 0.05 mm are refused (R4).
 * The quad gull-wing family is the last speed test: LQFP-64 on LQFP_Lime_64_10x10, warm, against the 10 s
 * MCP limit and the 30 s app limit, with the solid top at A1 + A2 and no solid overlap of the body. LQFP-48
 * and LQFP-100 are built on hand-made lands, plus an exposed pad and the refusals.
 * LIME_KICAD_SWEEP=1 also builds every EIA size. That sweep is not what pull requests run; the nightly Platforms
 * job runs the lust sweep in mcp/kicad-parts-sweep.test.ts.
 *
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { bridgeHasPlateUpdate, mirrorPlate, type BridgeMessage, type MirrorObject } from "../src/bridge.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";
import type { ParamRow } from "../src/recipe/provenance.ts";
import { DIODE_SMD } from "../src/plugins/kicad-diode.ts";
import { CHIP_RC, CHIP_RC_SPECS, QFN_DFN, QFN_SPECS, QFP, QFP_SPECS, SOIC_SPECS, SOIC_TSOP, SOT23, SOT_BEND, SOT_SPECS, type QfpSpec, type SoicSpec, type SotSpec } from "../src/plugins/kicad-parts.ts";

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
for (const name of ["R_Lime_0603.kicad_mod", "C_Lime_1206.kicad_mod", "QFN_Lime_16_3x3_EP.kicad_mod", "TQFN_Lime_56_8x8_EP.kicad_mod", "SOIC_Lime_8.kicad_mod", "HTSSOP_Lime_16_EP.kicad_mod", "SOT23_Lime_5.kicad_mod", "LQFP_Lime_64_10x10.kicad_mod"]) {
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

// Inspect the public recipe_run reply rather than just the geometry or the plugin header.
// Each drawing below belongs to a non-default row already built in this test.
function checkDrawing(ran: Record<string, unknown>, size: string, field: string, nominal: number, tolerance: number, drawing: string) {
  const params = (ran.params ?? []) as ParamRow[];
  const metrics = (ran.metrics ?? {}) as Record<string, unknown>;
  const cited = params.find(p => p.name === field);
  const mismatch = params.filter(p => typeof metrics[p.name] === "number" && metrics[p.name] !== p.value);
  check(`${size}: numeric parameters agree with metrics`, metrics.size === size && !mismatch.length, mismatch);
  check(`${size}: ${field} cites ${drawing} and its limits`, metrics[field] === nominal && cited?.value === nominal
    && !!cited.source?.includes(drawing) && !cited.estimated
    && cited.tolerance?.[0] === -tolerance && cited.tolerance[1] === tolerance, { cited, metric: metrics[field] });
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
type Report = Record<string, unknown> & { passed?: unknown; verdict?: unknown; standoffMm?: unknown; seating?: { leadsFrom?: string } };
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
  if (params.kind === "capacitor" && params.size === "1206") checkDrawing(ran, "1206", "T", 1.6, 0.2, "CC mid-voltage");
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

// Independent synthetic lands. Keep centers and widths separate from the recipe's dimension table.
const diodeCases: [string, number, number, number, number, number, number][] = [
  // size, pad X, length, width, overall span, body width, height
  ["SOD-523", 0.75, 0.5, 0.45, 1.625, 0.8, 0.615],
  ["SOD-323", 1.15, 0.65, 0.5, 2.5, 1.25, 0.95],
  ["SOD-123", 1.7, 0.8, 0.85, 3.6, 1.6, 1.15],
  ["SOD-123F", 1.6, 0.8, 0.85, 3.5, 1.6, 1.1],
  ["SMA", 2.1, 1.6, 1.7, 5.105, 2.665, 2.135],
  ["SMB", 2.2, 1.6, 2.35, 5.4, 3.62, 2.285],
  ["SMC", 3.5, 1.7, 3.3, 7.94, 5.905, 2.34],
];
for (const [size, x, length, width, span, w, a] of diodeCases) {
  const name = `D_Lime_${size}`;
  const file = name + ".kicad_mod";
  const cathode = size === "SMA" ? "C" : size === "SOD-123" ? "K" : "1";
  const pads = (left: string, right: string) => `(footprint "${name}" (layer "F.Cu") (attr smd)
    (pad "${right}" smd rect (at ${x} 0) (size ${length} ${width}) (layers "F.Cu"))
    (pad "${left}" smd rect (at -${x} 0) (size ${length} ${width}) (layers "F.Cu")))`;
  const params = { size, footprint: file };
  if (cathode !== "1") {
    writeFileSync(join(workspace, file), pads("A", cathode));
    const bad = await call("recipe_run", { plugin: DIODE_SMD, params });
    check(size + " rejects reversed polarity despite perfect geometric coverage", bad.ok === false && String(bad.reason).includes("polarity"), bad.reason);
  }
  if (size === "SMA") {
    const tvs = await call("recipe_run", { plugin: DIODE_SMD, params: { ...params, bidirectional: true } });
    const metrics = tvs.metrics as Record<string, unknown> | undefined;
    check("reversed TVS has two leads and no cathode band", tvs.ok === true && (tvs.kicad as Report)?.passed === true
      && metrics?.parts === 3 && !("cathode" in metrics), tvs.reason ?? metrics);
    writeFileSync(join(workspace, file), pads("1", "A"));
    const mixed = await call("recipe_run", { plugin: DIODE_SMD, params });
    check("mixed labels cannot identify the cathode", mixed.ok === false && String(mixed.reason).includes("pad roles"), mixed.reason);
  }
  writeFileSync(join(workspace, file), pads(cathode, cathode === "1" ? "2" : "A"));
  const ran = await call("recipe_run", { plugin: DIODE_SMD, params });
  const report = ran.kicad as Report | undefined;
  check(size + " passes the native KiCad check", ran.ok === true && report?.passed === true, report ?? ran.reason);
  if (!ran.ok) continue;
  const step = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: name + ".step" });
  // The SMA TVS above already uses this footprint. Read the actual product name back from STEP.
  const assembly = name + (size === "SMA" ? " assembly 2" : " assembly");
  check(size + " uses its footprint as the STEP root", step.assembly === assembly && (step.tree as { name: string }[])?.[0]?.name === assembly, step.tree);
  if (size === "SMA") {
    const inspected = await call("file_inspect", { path: step.path });
    check("second SMA has its own STEP name", inspected.ok === true && (inspected.tree as { name: string }[])?.[0]?.name === assembly, inspected.tree);
  }
  await exactTop(name, ran.object, step, a, "Cathode band");
  // The export reply rounds each endpoint to hundredths of a millimetre.
  const box = step.bboxMm as Box | undefined;
  check(size + " STEP envelope including flush band", !!box && within(box.min, [-span / 2, -w / 2, 0], 0.005001)
    && within(box.max, [span / 2, w / 2, a], 0.005001), box);
}
const customDiode = await call("recipe_run", { plugin: DIODE_SMD, params: {
  size: "custom", D: 3, W: 1.9, A: 1.4, span: 4.2, foot: 0.4, stand: 0.08, band_width: 0.25,
  footprint: writeChip("D_Lime_custom", 4.2, 1.9, 0.4),
} });
check("custom diode passes the KiCad check", customDiode.ok === true && (customDiode.kicad as Report)?.passed === true, customDiode.reason ?? customDiode.kicad);
if (customDiode.ok) {
  const step = await call("export", { scope: "assembly", format: "step", assembly: customDiode.object, name: "D_Lime_custom.step" });
  check("custom dimensions reach the STEP solid", within(extent(step.bboxMm as Box), [4.2, 1.9, 1.4], 0.001), step.bboxMm);
  await exactTop("D_Lime_custom", customDiode.object, step, 1.4, "Cathode band");
  const saved = JSON.parse(readFileSync(join(workspace, "D_Lime_custom.lime"), "utf8")) as {
    objects: { id: string; name: string; modelTree?: { nodes: { name?: string }[] } }[];
  };
  for (const [name, role] of [["Pin 1", "cathode"], ["Pin 2", "anode"]] as const) {
    const part = (step.parts as { object: string; name: string }[]).find(p => p.name === name);
    const pin = saved.objects.find(obj => obj.id === part?.object);
    check(name + " saves its role on the Model root", pin?.modelTree?.nodes[0]?.name === role, [part, pin?.modelTree?.nodes[0]?.name]);
  }
}
const noFile = await call("recipe_run", { plugin: DIODE_SMD, params: { size: "SOD-123" } });
check("named diode builds without a footprint", noFile.ok === true, noFile.reason);
check("the KiCad verdict still says no footprint", String((noFile.kicad as Report)?.verdict).includes("no footprint"), noFile.kicad);
check("an omitted optional footprint is not a refusal", !noFile.refused, noFile.refused);
const offers = (noFile.nuggets ?? []) as { save: { kind: string } }[];
check("no lesson for the optional probe, the preset offer remains", !offers.some(row => row.save.kind === "lesson") && offers.some(row => row.save.kind === "preset"), offers);
const missingFile = await call("recipe_run", { plugin: DIODE_SMD, params: { footprint: "D_Lime_Absent.kicad_mod" } });
const required = await call("recipe_run", { plugin: CHIP_RC, params: { size: "0603" } });
for (const [label, result] of [["a named file that does not exist", missingFile], ["an omitted required footprint", required]] as const) {
  check(label + " remains a refusal", result.ok === false && (result.refused as { tool: string }[] | undefined)?.some(row => row.tool === "footprint") === true, result);
}

/** A hand-made 8-lead DFN, the same fillet goals as mcp/fixtures/kicad/generate.mjs. Body 3 mm across by 2 mm along the rows. Not from a library. */
function writeDfn(): string {
  const bodyX = 3;
  const bodyY = 2;
  const half = bodyX / 2;
  const padOuter = half + 0.3;
  const padInner = half - 0.4 - 0.05;
  const length = Math.round((padOuter - padInner) * 1000) / 1000;
  const center = Math.round(((padOuter + padInner) / 2) * 1000) / 1000;
  const width = 0.25;
  const n = 4;
  const pitch = 0.5;
  const at = Array.from({ length: n }, (_, i) => Math.round((i - (n - 1) / 2) * pitch * 1000) / 1000);
  const pads: { n: string; x: number; y: number; w: number; h: number; rect?: boolean }[] = [];
  for (let i = 0; i < n; i += 1) pads.push({ n: String(i + 1), x: -center, y: at[i]!, w: length, h: width });
  for (let i = 0; i < n; i += 1) pads.push({ n: String(n + i + 1), x: center, y: at[n - 1 - i]!, w: length, h: width });
  pads.push({ n: "9", x: 0, y: 0, w: 1.7, h: 1.5, rect: true });
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  let maxX = bodyX / 2;
  let maxY = bodyY / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + 0.25));
  const cyY = fmt(ceil01(maxY + 0.25));
  const name = "DFN_Lime_8_2x3_EP";
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice's DFN family: 8-lead 2 by 3 mm. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${fmt(bodyX / 2)} -${fmt(bodyY / 2)}) (end ${fmt(bodyX / 2)} ${fmt(bodyY / 2)}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    const shape = pad.rect ? "rect" : "roundrect";
    const ratio = pad.rect ? "" : " (roundrect_rratio 0.25)";
    lines.push(`\t(pad "${pad.n}" smd ${shape} (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask")${ratio})`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  writeFileSync(join(workspace, `${name}.kicad_mod`), `${lines.join("\n")}\n`);
  return `${name}.kicad_mod`;
}

const MCP_LIMIT_MS = 10_000;
const APP_LIMIT_MS = 30_000;

/** Three runs. The first pays for the build; the warm time is the quicker of the next two. */
async function timed(label: string, params: Record<string, unknown>, wantBox: [number, number, number], parts: number, calls: number, standoff: number) {
  const runs: { calls: number; buildMs: number; runMs: number }[] = [];
  let last: Record<string, unknown> = {};
  for (let i = 0; i < 3; i += 1) {
    const ran = await call("recipe_run", { plugin: QFN_DFN, params });
    last = ran;
    runs.push({ calls: Number(ran.calls), buildMs: Number(ran.buildMs), runMs: Number(ran.runMs) });
  }
  const report = (last.kicad ?? {}) as Report;
  const metrics = last.metrics as Record<string, unknown> | undefined;
  const warm = Math.min(runs[1]!.runMs, runs[2]!.runMs);
  const line = `SPEED ${label}: calls ${runs[2]!.calls}, buildMs ${runs.map((run) => run.buildMs).join("/")}, runMs ${runs.map((run) => run.runMs).join("/")}, warm runMs ${warm} (limits ${MCP_LIMIT_MS} ms MCP, ${APP_LIMIT_MS} ms app)`;
  console.log(line);
  check(`${label}: the KiCad check passes`, last.ok === true && report.passed === true, last.ok === true ? report : last);
  check(`${label}: ${parts} parts and the cited outline`, metrics?.parts === parts && metrics?.family === "qfn_dfn" && metrics?.dims === "cited", metrics);
  check(`${label}: ${calls} calls`, runs.every((run) => run.calls === calls), runs);
  check(`${label}: warm build is under the 10 s MCP limit and the 30 s app limit`, warm < MCP_LIMIT_MS && warm < APP_LIMIT_MS, line);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: last.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  check(`${label}: the box is within 0.1 mm`, within(box, wantBox), { box: exported.bboxMm, size: box, want: wantBox });
  const stand = report.standoffMm;
  check(`${label}: standoff is ${standoff} mm`, stand === standoff, stand);
}

const qfn16 = QFN_SPECS.find((row) => row.size === "qfn-16")!;
const tqfn = QFN_SPECS.find((row) => row.size === "tqfn-56")!;
const dfn = QFN_SPECS.find((row) => row.size === "dfn-8")!;
await timed("QFN-16", { size: "qfn-16", footprint: "QFN_Lime_16_3x3_EP.kicad_mod" }, [qfn16.e, qfn16.d, qfn16.a], qfn16.pins + 3, 7 + 2 * qfn16.pins + 2, qfn16.a1);
await timed("TQFN-56", { size: "tqfn-56", footprint: "TQFN_Lime_56_8x8_EP.kicad_mod" }, [tqfn.e, tqfn.d, tqfn.a], tqfn.pins + 3, 7 + 2 * tqfn.pins + 2, tqfn.a1);

const dfnFile = writeDfn();
const dfnRun = await call("recipe_run", { plugin: QFN_DFN, params: { size: "dfn-8", footprint: dfnFile } });
checkDrawing(dfnRun, "dfn-8", "D2", 1.425, 0.125, "C04-123");
const dfnReport = (dfnRun.kicad ?? {}) as Report;
const dfnMetrics = dfnRun.metrics as Record<string, unknown> | undefined;
console.log(`DFN-8: ${JSON.stringify(dfnRun.ok === true ? dfnReport.verdict : dfnRun.reason ?? dfnRun)}`);
check("DFN-8: the KiCad check passes", dfnRun.ok === true && dfnReport.passed === true, dfnRun.ok === true ? dfnReport : dfnRun);
check("DFN-8: 11 parts, a dual outline", dfnMetrics?.parts === dfn.pins + 3 && dfnMetrics?.pattern === "dual" && dfnMetrics?.dims === "cited", dfnMetrics);
const dfnExport = await call("export", { scope: "assembly", format: "step", assembly: dfnRun.object, name: "DFN-8.step" });
check("DFN-8: the box is 3 by 2 by A within 0.1 mm", within(extent(dfnExport.bboxMm as Box | undefined), [dfn.e, dfn.d, dfn.a]), { box: dfnExport.bboxMm, want: [dfn.e, dfn.d, dfn.a] });
check("DFN-8: standoff is 0.02 mm", dfnReport.standoffMm === dfn.a1, dfnReport.standoffMm);

/**
 * A hand-made no-lead land. Centres along each side match the family's sites. The toe and heel are the same fillet
 * goals as mcp/fixtures/kicad/generate.mjs. Not from a library, and not a company footprint.
 */
function writeNoLead(name: string, spec: { pattern: "quad" | "dual"; npx: number; npy: number; d: number; e: number; pitch: number; b: number; l: number; d2: number; e2: number }): string {
  const toe = 0.3;
  const heel = 0.05;
  const length = toe + spec.l + heel;
  const centerOut = (edge: number) => (edge + toe + (edge - spec.l - heel)) / 2;
  const off = (i: number, n: number) => (i - 0.5 * (n - 1)) * spec.pitch;
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  const pads: { n: string; x: number; y: number; w: number; h: number; rect?: boolean }[] = [];
  let count = 0;
  const push = (x: number, y: number, w: number, h: number) => pads.push({ n: String(++count), x, y, w, h });
  const cx = centerOut(spec.e / 2);
  const cy = centerOut(spec.d / 2);
  if (spec.pattern === "quad") {
    for (let i = 0; i < spec.npy; i += 1) push(-cx, off(i, spec.npy), length, spec.b);
    for (let i = 0; i < spec.npx; i += 1) push(off(i, spec.npx), cy, spec.b, length);
    for (let i = 0; i < spec.npy; i += 1) push(cx, -off(i, spec.npy), length, spec.b);
    for (let i = 0; i < spec.npx; i += 1) push(-off(i, spec.npx), -cy, spec.b, length);
  } else {
    for (let i = 0; i < spec.npy; i += 1) push(-cx, off(i, spec.npy), length, spec.b);
    for (let i = 0; i < spec.npy; i += 1) push(cx, -off(i, spec.npy), length, spec.b);
  }
  if (spec.d2 > 0 && spec.e2 > 0) pads.push({ n: String(count + 1), x: 0, y: 0, w: spec.e2, h: spec.d2, rect: true });
  let maxX = spec.e / 2;
  let maxY = spec.d / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + 0.25));
  const cyY = fmt(ceil01(maxY + 0.25));
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice: ${name}. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${fmt(spec.e / 2)} -${fmt(spec.d / 2)}) (end ${fmt(spec.e / 2)} ${fmt(spec.d / 2)}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    const shape = pad.rect ? "rect" : "roundrect";
    const ratio = pad.rect ? "" : " (roundrect_rratio 0.25)";
    lines.push(`\t(pad "${pad.n}" smd ${shape} (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask")${ratio})`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  writeFileSync(join(workspace, `${name}.kicad_mod`), `${lines.join("\n")}\n`);
  return `${name}.kicad_mod`;
}

/** The exported box stands on z = 0 and its top is A, to 0.0001 mm, so a pin-1 dot stacked on the body (A + 0.01) fails. */
function topIsA(box: Box | undefined, a: number): boolean {
  if (!box?.min || !box.max) return false;
  const minZ = box.min[2]!;
  const maxZ = box.max[2]!;
  const close = (got: number, want: number) => Math.abs(got - want) <= 1e-4;
  return close(minZ, 0) && close(maxZ, a) && close(maxZ - minZ, a);
}

async function heightCase(label: string, params: Record<string, unknown>, a: number, standoff: number, leadsFrom: string) {
  const ran = await call("recipe_run", { plugin: QFN_DFN, params });
  const report = (ran.kicad ?? {}) as Report;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  check(`${label}: the KiCad check passes`, ran.ok === true && report.passed === true, ran.ok === true ? report : ran);
  check(`${label}: leads from ${leadsFrom}`, report.seating?.leadsFrom === leadsFrom, report.seating);
  check(`${label}: standoff is ${standoff} mm`, report.standoffMm === standoff, report.standoffMm);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
  const box = exported.bboxMm as Box | undefined;
  check(`${label}: the STEP box height is A exactly, not A + 0.01`, topIsA(box, a), { box, wantTop: a });
  const parts = Array.isArray(exported.parts) ? exported.parts as { name?: string; bboxMm?: Box }[] : [];
  const body = parts.find((part) => part.name === "Body")?.bboxMm;
  const dot = parts.find((part) => part.name === "Pin 1 mark")?.bboxMm;
  const bodyTop = body?.max?.[2];
  const dotTop = dot?.max?.[2];
  const dotBottom = dot?.min?.[2];
  check(
    `${label}: the body top and the pin-1 dot top are both A`,
    typeof bodyTop === "number" && typeof dotTop === "number" && typeof dotBottom === "number" && Math.abs(bodyTop - a) <= 1e-4 && Math.abs(dotTop - a) <= 1e-4 && Math.abs(dotBottom - (a - 0.01)) <= 1e-4,
    { body, dot },
  );
}

const flushFile = "QFN_Lime_16_3x3_EP.kicad_mod";
await heightCase("A1 0 flush body", { size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0, A3: 0.2, D2: 1.68, E2: 1.68, footprint: flushFile }, 0.85, 0, "name");

const wson = writeNoLead("WSON_Lime_12", { pattern: "dual", npx: 0, npy: 6, d: 4, e: 3, pitch: 0.5, b: 0.25, l: 0.4, d2: 0, e2: 0 });
await heightCase("WSON-12 style A 0.80", { size: "custom", pattern: "dual", pins: 12, npx: 0, npy: 6, D: 4, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.8, A1: 0.02, A3: 0.2, D2: 0, E2: 0, footprint: wson }, 0.8, 0.02, "name");

const vqfn = writeNoLead("VQFN_Lime_16", { pattern: "quad", npx: 4, npy: 4, d: 3, e: 3, pitch: 0.5, b: 0.25, l: 0.4, d2: 1.5, e2: 1.5 });
await heightCase("VQFN-16 style A 1.00", { size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 1, A1: 0.02, A3: 0.2, D2: 1.5, E2: 1.5, footprint: vqfn }, 1, 0.02, "name");

const tooClose = await call("recipe_run", { plugin: QFN_DFN, params: { size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0.02, A3: 0.2, D2: 1.96, E2: 1.96, K: 0.05, footprint: "QFN_Lime_16_3x3_EP.kicad_mod" } });
check("an exposed pad inside the 0.15 mm floor is refused even when K is 0.05", tooClose.ok === false && String(tooClose.reason).includes("0.15 mm is needed (K)"), tooClose.reason);

/**
 * A hand-made gull-wing land, the same fillet goals as mcp/fixtures/kicad/generate.mjs: toe 0.40 past the tip,
 * heel 0.20 past the inner end of the flat foot, side 0.05. The foot is JEDEC L at the 0.25 mm gauge with R1 0.10.
 * Not from a library.
 */
function writeGull(row: SoicSpec): string {
  const gauge = 0.25;
  const ro = 0.1 + row.c;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  const foot = row.l - dg;
  const tip = row.e / 2;
  const footInner = tip - foot;
  const padOuter = tip + 0.4;
  const padInner = footInner - 0.2;
  const length = Math.round((padOuter - padInner) * 1000) / 1000;
  const center = Math.round(((padOuter + padInner) / 2) * 1000) / 1000;
  const width = Math.round((row.b + 0.1) * 1000) / 1000;
  const n = row.pins / 2;
  const at = Array.from({ length: n }, (_, i) => Math.round((i - (n - 1) / 2) * row.pitch * 1000) / 1000);
  const pads: { n: string; x: number; y: number; w: number; h: number; rect?: boolean }[] = [];
  for (let i = 0; i < n; i += 1) pads.push({ n: String(i + 1), x: -center, y: at[i]!, w: length, h: width });
  for (let i = 0; i < n; i += 1) pads.push({ n: String(n + i + 1), x: center, y: at[n - 1 - i]!, w: length, h: width });
  if (row.d2 > 0 && row.e2 > 0) pads.push({ n: String(row.pins + 1), x: 0, y: 0, w: row.e2, h: row.d2, rect: true });
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  let maxX = row.e1 / 2;
  let maxY = row.d / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + 0.25));
  const cyY = fmt(ceil01(maxY + 0.25));
  const name = `Gull_Lime_${row.size}`;
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice's gull-wing family: ${row.size}. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${fmt(row.e1 / 2)} -${fmt(row.d / 2)}) (end ${fmt(row.e1 / 2)} ${fmt(row.d / 2)}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    const shape = pad.rect ? "rect" : "roundrect";
    const ratio = pad.rect ? "" : " (roundrect_rratio 0.25)";
    lines.push(`\t(pad "${pad.n}" smd ${shape} (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask")${ratio})`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  writeFileSync(join(workspace, `${name}.kicad_mod`), `${lines.join("\n")}\n`);
  return `${name}.kicad_mod`;
}

async function gull(label: string, row: SoicSpec, file: string) {
  const ran = await call("recipe_run", { plugin: SOIC_TSOP, params: { size: row.size, footprint: file } });
  if (row.size === "hvssop-8") checkDrawing(ran, row.size, "D2", 1.76, 0.13, "DGN0008D");
  const report = (ran.kicad ?? {}) as Report;
  const metrics = ran.metrics as Record<string, unknown> | undefined;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  const parts = row.pins + 2 + (row.d2 > 0 ? 1 : 0);
  check(`${label}: the KiCad check passes`, ran.ok === true && report.passed === true, ran.ok === true ? report : ran);
  check(`${label}: ${parts} parts and the outline`, metrics?.parts === parts && metrics?.family === "soic_tsop" && metrics?.dims === "mixed" && metrics?.pins === row.pins, metrics);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  check(`${label}: the box is E × D × A within 0.1 mm`, within(box, [row.e, row.d, row.a]), { box: exported.bboxMm, size: box, want: [row.e, row.d, row.a] });
  const stand = report.standoffMm;
  check(`${label}: standoff is within 0.01 mm of A1`, typeof stand === "number" && Math.abs(stand - row.a1) <= 0.01, { stand, want: row.a1 });
  if (row.size === "soic-8" || row.size === "htssop-16") await exactTop(label, ran.object, exported, row.a1 + row.a2);
}

const soic8 = SOIC_SPECS.find((row) => row.size === "soic-8")!;
const htssop = SOIC_SPECS.find((row) => row.size === "htssop-16")!;
await gull("SOIC-8", soic8, "SOIC_Lime_8.kicad_mod");
await gull("HTSSOP-16", htssop, "HTSSOP_Lime_16_EP.kicad_mod");
for (const size of ["tssop-8", "tssop-16", "vssop-8", "hvssop-8"]) {
  const row = SOIC_SPECS.find((item) => item.size === size)!;
  await gull(size, row, writeGull(row));
}

const padOnPlain = await call("recipe_run", { plugin: SOIC_TSOP, params: { size: "custom", pins: 16, D: 5, E: 6.4, E1: 4.4, e: 0.65, b: 0.245, c: 0.15, L: 0.625, A1: 0.1, A2: 1, A: 1.1, D2: 0, E2: 0, footprint: "HTSSOP_Lime_16_EP.kicad_mod" } });
check("an exposed pad in the footprint is refused when D2 is 0", padOnPlain.ok === false && String(padOnPlain.reason).includes("The footprint has an exposed pad (pad 17) but D2 is 0"), padOnPlain.reason);
const shortFoot = await call("recipe_run", { plugin: SOIC_TSOP, params: { size: "custom", L: 0.2, footprint: "SOIC_Lime_8.kicad_mod" } });
check("a foot that does not clear the gauge plane is refused", shortFoot.ok === false && String(shortFoot.reason).includes("leaves no flat foot"), shortFoot.reason);

/**
 * A hand-made SOT-23 land. Pads are centred on the lead tips, so an asymmetric variant still matches its sites.
 * `inset` pulls each land in from ±E/2, and `nudge` shifts every land in x. The foot is JEDEC L at the 0.25 mm
 * gauge with the family's bend. Not from a library.
 */
function writeSot(row: SotSpec, inset = 0, nudge = 0): string {
  const gauge = 0.25;
  const ro = SOT_BEND + row.c;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  const foot = row.l - dg;
  const tip = row.e / 2 - inset;
  const length = Math.round((foot + 0.6) * 1000) / 1000;
  const width = Math.round((row.b + 0.1) * 1000) / 1000;
  const offset = (i: number) => (i - 1) * row.pitch;
  const all: { n: string; x: number; y: number }[] = [];
  for (let i = 0; i < 3; i += 1) all.push({ n: String(i + 1), x: -tip + nudge, y: offset(i) });
  for (let i = 0; i < 3; i += 1) all.push({ n: String(3 + i + 1), x: tip + nudge, y: -offset(i) });
  const pick = row.variant === 3 ? [0, 2, 4] : row.variant === 5 ? [0, 1, 2, 3, 5] : [0, 1, 2, 3, 4, 5];
  const pads = pick.map((index, n) => ({ ...all[index]!, n: String(n + 1), w: length, h: width }));
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  let maxX = row.e1 / 2;
  let maxY = row.d / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + 0.25));
  const cyY = fmt(ceil01(maxY + 0.25));
  const name = inset === 0 && nudge === 0 ? `SOT_Lime_${row.size}` : `SOT_Lime_${row.size}_i${inset}_n${nudge}`;
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice's SOT-23 family: ${row.size}. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${fmt(row.e1 / 2)} -${fmt(row.d / 2)}) (end ${fmt(row.e1 / 2)} ${fmt(row.d / 2)}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    lines.push(`\t(pad "${pad.n}" smd roundrect (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25))`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  writeFileSync(join(workspace, `${name}.kicad_mod`), `${lines.join("\n")}\n`);
  return `${name}.kicad_mod`;
}

/** The export box is rounded to 0.01 mm. The body and the pin-1 dot are read from their solids, so 0.001 mm can see a dot stacked on the top. */
async function exactTop(label: string, root: unknown, exported: Record<string, unknown>, wantTop: number, mark = "Pin 1 mark") {
  const saved = await call("project_save", { name: `${label}.lime` });
  const project = saved.ok === true ? JSON.parse(readFileSync(join(workspace, `${label}.lime`), "utf8")) as { objects?: { id?: string; frame?: string; modelPose?: { t?: number[] } }[] } : {};
  const poseOf = new Map((project.objects ?? []).map((obj) => [obj.id, obj]));
  const written = (Array.isArray(exported.parts) ? exported.parts : []) as { object?: string; name?: string }[];
  let top = Number.NEGATIVE_INFINITY;
  let stripeOk = false;
  for (const part of written) {
    if ((part.name !== "Body" && part.name !== mark) || !part.object) continue;
    const described = await call("model_describe", { object: part.object, limit: 0 });
    const local = (described.bounds as { max?: number[] } | undefined)?.max?.[2];
    if (typeof local !== "number") { top = Number.NaN; break; }
    const pose = poseOf.get(part.object);
    const lifted = described.frame === "part" ? (pose?.modelPose?.t?.[2] ?? 0) + local : local;
    if (part.name === "Cathode band") {
      const right = (described.bounds as Box).max[0]! + (described.frame === "part" ? (pose?.modelPose?.t?.[0] ?? 0) : 0);
      stripeOk = right < 0 && Math.abs(lifted - wantTop) <= 0.001;
    }
    top = Math.max(top, lifted);
  }
  if (mark === "Cathode band") check(label + " stripe is flush and entirely on the cathode side", stripeOk);
  check(`${label}: the box top is A1 + A2 within 0.001 mm`, Number.isFinite(top) && Math.abs(top - wantTop) <= 0.001, { top, wantTop, export: exported.bboxMm });
  const overlap = await call("model_check", { object: root, interference: true, exact: true });
  const pairs = (overlap.pairs ?? []) as { names?: string[]; verdict?: string; nested?: boolean }[];
  const intoBody = pairs.filter((pair) => (pair.names ?? []).includes("Body") && (pair.verdict === "crossing" || pair.nested === true));
  check(`${label}: no solid overlaps the body`, overlap.ok === true && intoBody.length === 0, { reason: overlap.reason, intoBody });
}

async function sot(label: string, row: SotSpec, file: string) {
  const ran = await call("recipe_run", { plugin: SOT23, params: { size: row.size, footprint: file } });
  if (row.size === "sot-23-3") checkDrawing(ran, row.size, "D", 2.9, 0.1, "CASE 318");
  const report = (ran.kicad ?? {}) as Report;
  const metrics = ran.metrics as Record<string, unknown> | undefined;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  const parts = row.variant + 2;
  check(`${label}: the KiCad check passes`, ran.ok === true && report.passed === true, ran.ok === true ? report : ran);
  check(`${label}: ${parts} parts and the outline`, metrics?.parts === parts && metrics?.family === "sot23" && metrics?.dims === "mixed" && metrics?.variant === row.variant, metrics);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  check(`${label}: the box is E × D × A within 0.1 mm`, within(box, [row.e, row.d, row.a]), { box: exported.bboxMm, size: box, want: [row.e, row.d, row.a] });
  const stand = report.standoffMm;
  check(`${label}: standoff is within 0.01 mm of A1`, typeof stand === "number" && Math.abs(stand - row.a1) <= 0.01, { stand, want: row.a1 });
  if (row.size === "sot-23-5") await exactTop(label, ran.object, exported, row.a1 + row.a2);
}

const sot5 = SOT_SPECS.find((row) => row.size === "sot-23-5")!;
await sot("SOT-23-5", sot5, "SOT23_Lime_5.kicad_mod");
for (const size of ["sot-23-3", "sot-23-6"]) {
  const row = SOT_SPECS.find((item) => item.size === size)!;
  await sot(size, row, writeSot(row));
}

const r4 = "The pads are centred at (0.05, 0.00) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre.";
for (const size of ["sot-23-5", "sot-23-3"]) {
  const row = SOT_SPECS.find((item) => item.size === size)!;
  const label = `${size} inward 0.3 mm`;
  const ran = await call("recipe_run", { plugin: SOT23, params: { size, footprint: writeSot(row, 0.3) } });
  const report = (ran.kicad ?? {}) as Report;
  const metrics = ran.metrics as Record<string, unknown> | undefined;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  check(`${label}: builds with no R4 refusal`, ran.ok === true, ran.ok === true ? report.verdict : ran.reason);
  check(`${label}: ${row.variant + 2} parts`, metrics?.parts === row.variant + 2 && metrics?.family === "sot23" && metrics?.variant === row.variant, metrics);
  if (ran.ok === true) {
    const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
    const box = extent(exported.bboxMm as Box | undefined);
    check(`${label}: the box is E × D × A within 0.1 mm`, within(box, [row.e, row.d, row.a]), { box: exported.bboxMm, size: box, want: [row.e, row.d, row.a] });
  }
  const shifted = await call("recipe_run", { plugin: SOT23, params: { size, footprint: writeSot(row, 0.3, 0.05) } });
  check(`${size} inward lands shifted 0.05 mm are refused (R4)`, shifted.ok === false && shifted.reason === r4, shifted.reason);
}

const wrongVariant = await call("recipe_run", { plugin: SOT23, params: { size: "sot-23-3", footprint: "SOT23_Lime_5.kicad_mod" } });
check("a 5-pin footprint read as SOT-23-3 is refused", wrongVariant.ok === false && String(wrongVariant.reason).includes("SOT-23-3 pad 2 is at the left") && String(wrongVariant.reason).includes("Check the variant."), wrongVariant.reason);

/**
 * A hand-made quad gull-wing land. The foot is JEDEC L at the 0.25 mm gauge with the family's R1 of 0.08.
 * Toe 0.40 past the tip, heel 0.20 past the inner end of the flat foot, side 0.04 on a 0.50 mm pitch.
 * Not from a library.
 */
function writeQuad(row: QfpSpec, ep?: { d2: number; e2: number }): string {
  const gauge = 0.25;
  const ro = 0.08 + row.c;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  const foot = row.l - dg;
  const side = 0.04;
  const width = Math.round((row.b + 2 * side) * 1000) / 1000;
  const per = row.pins / 4;
  const off = (i: number) => Math.round((i - (per - 1) / 2) * row.pitch * 1000) / 1000;
  const land = (span: number) => {
    const tip = span / 2;
    const padOuter = tip + 0.4;
    const padInner = tip - foot - 0.2;
    return {
      length: Math.round((padOuter - padInner) * 1000) / 1000,
      center: Math.round(((padOuter + padInner) / 2) * 1000) / 1000,
    };
  };
  const alongX = land(row.e);
  const alongY = land(row.d);
  const pads: { n: string; x: number; y: number; w: number; h: number; rect?: boolean }[] = [];
  let count = 0;
  const push = (x: number, y: number, w: number, h: number, rect = false) => pads.push({ n: String(++count), x, y, w, h, rect });
  for (let i = 0; i < per; i += 1) push(-alongX.center, off(i), alongX.length, width);
  for (let i = 0; i < per; i += 1) push(off(i), alongY.center, width, alongY.length);
  for (let i = 0; i < per; i += 1) push(alongX.center, -off(i), alongX.length, width);
  for (let i = 0; i < per; i += 1) push(-off(i), -alongY.center, width, alongY.length);
  if (ep) push(0, 0, ep.e2, ep.d2, true);
  const fmt = (value: number) => {
    const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
    if (Object.is(rounded, -0) || rounded === 0) return "0";
    return String(rounded);
  };
  let maxX = row.e1 / 2;
  let maxY = row.d1 / 2;
  for (const pad of pads) {
    maxX = Math.max(maxX, Math.abs(pad.x) + pad.w / 2);
    maxY = Math.max(maxY, Math.abs(pad.y) + pad.h / 2);
  }
  const ceil01 = (value: number) => Math.ceil(value * 100 - 1e-9) / 100;
  const cyX = fmt(ceil01(maxX + 0.25));
  const cyY = fmt(ceil01(maxY + 0.25));
  const name = ep ? `Qfp_Lime_${row.size}_EP` : `Qfp_Lime_${row.size}`;
  const lines = [
    `(footprint "${name}"`,
    `\t(version 20241229)`,
    `\t(generator "hand")`,
    `\t(layer "F.Cu")`,
    `\t(descr "Hand-made test footprint for Lime Slice's LQFP family: ${row.size}. Not from KiCad's libraries.")`,
    `\t(attr smd)`,
    `\t(fp_line (start -${cyX} -${cyY}) (end ${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} -${cyY}) (end ${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start ${cyX} ${cyY}) (end -${cyX} ${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_line (start -${cyX} ${cyY}) (end -${cyX} -${cyY}) (stroke (width 0.05) (type solid)) (layer "F.CrtYd"))`,
    `\t(fp_rect (start -${fmt(row.e1 / 2)} -${fmt(row.d1 / 2)}) (end ${fmt(row.e1 / 2)} ${fmt(row.d1 / 2)}) (stroke (width 0.1) (type solid)) (fill none) (layer "F.Fab"))`,
  ];
  for (const pad of pads) {
    const shape = pad.rect ? "rect" : "roundrect";
    const ratio = pad.rect ? "" : " (roundrect_rratio 0.25)";
    lines.push(`\t(pad "${pad.n}" smd ${shape} (at ${fmt(pad.x)} ${fmt(pad.y)}) (size ${fmt(pad.w)} ${fmt(pad.h)}) (layers "F.Cu" "F.Paste" "F.Mask")${ratio})`);
  }
  lines.push(`\t(model "\${KICAD9_3DMODEL_DIR}/Lime_Test.3dshapes/${name}.step"`);
  lines.push(`\t\t(offset (xyz 0 0 0))`);
  lines.push(`\t\t(scale (xyz 1 1 1))`);
  lines.push(`\t\t(rotate (xyz 0 0 0))`);
  lines.push(`\t)`);
  lines.push(`)`);
  writeFileSync(join(workspace, `${name}.kicad_mod`), `${lines.join("\n")}\n`);
  return `${name}.kicad_mod`;
}

/** Attach a fresh window for the cold LQFP run only. The two warm runs keep their usual timing. */
async function mirrorQfp(params: Record<string, unknown>, parts: number) {
  const prior = session.objects.length;
  const { recordLazyBridge, windowTakesLive } = session;
  let plate: MirrorObject[] = [];
  let seen = { session: "", seq: 0 };
  let owned = new Set<string>();
  let failure: unknown;
  session.bridgeLink.known.clear();
  session.windowTakesLive = () => true;
  session.recordLazyBridge = (tool, args, reply) => {
    const packet = session.bridgePayload(tool, args, reply).payload as BridgeMessage;
    if (failure || !bridgeHasPlateUpdate(packet)) return;
    const next = mirrorPlate(plate, packet, seen, owned);
    if (!next.applied || packet.leftOut?.length) failure = { tool, seq: packet.seq, missing: next.missing, leftOut: packet.leftOut };
    ({ plate, seen, owned } = next);
  };
  try {
    const ran = await call("recipe_run", { plugin: QFP, params });
    check("LQFP: every Tandem snapshot applies, including repeated pin edits and placements",
      ran.ok === true && !failure && plate.length === prior + parts, failure ?? { prior, shown: plate.length, reason: ran.reason });
    return ran;
  } finally {
    session.recordLazyBridge = recordLazyBridge;
    session.windowTakesLive = windowTakesLive;
  }
}

/** Three runs. The first pays for the build; the warm time is the quicker of the next two. */
async function timedQfp(label: string, params: Record<string, unknown>, row: QfpSpec, calls: number) {
  const runs: { calls: number; buildMs: number; runMs: number }[] = [];
  let last: Record<string, unknown> = {};
  for (let i = 0; i < 3; i += 1) {
    const ran = i === 0 ? await mirrorQfp(params, row.pins + 2) : await call("recipe_run", { plugin: QFP, params });
    last = ran;
    runs.push({ calls: Number(ran.calls), buildMs: Number(ran.buildMs), runMs: Number(ran.runMs) });
  }
  const report = (last.kicad ?? {}) as Report;
  const metrics = last.metrics as Record<string, unknown> | undefined;
  const warm = Math.min(runs[1]!.runMs, runs[2]!.runMs);
  const line = `SPEED ${label}: calls ${runs[2]!.calls}, buildMs ${runs.map((run) => run.buildMs).join("/")}, runMs ${runs.map((run) => run.runMs).join("/")}, warm runMs ${warm} (limits ${MCP_LIMIT_MS} ms MCP, ${APP_LIMIT_MS} ms app)`;
  console.log(line);
  const parts = row.pins + 2;
  check(`${label}: the KiCad check passes`, last.ok === true && report.passed === true, last.ok === true ? report : last);
  check(`${label}: ${parts} parts and the outline`, metrics?.parts === parts && metrics?.family === "qfp" && metrics?.dims === "mixed" && metrics?.pins === row.pins, metrics);
  check(`${label}: ${calls} calls`, runs.every((run) => run.calls === calls), runs);
  check(`${label}: warm build is under the 10 s MCP limit and the 30 s app limit`, warm < MCP_LIMIT_MS && warm < APP_LIMIT_MS, line);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: last.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  check(`${label}: the box is E × D × A within 0.1 mm`, within(box, [row.e, row.d, row.a]), { box: exported.bboxMm, size: box, want: [row.e, row.d, row.a] });
  const stand = report.standoffMm;
  check(`${label}: standoff is within 0.01 mm of A1`, typeof stand === "number" && Math.abs(stand - row.a1) <= 0.01, { stand, want: row.a1 });
  const saved = await call("project_save", { name: `${label}.lime` });
  const project = saved.ok === true ? JSON.parse(readFileSync(join(workspace, `${label}.lime`), "utf8")) as { objects?: { id?: string; frame?: string; modelPose?: { t?: number[] } }[] } : {};
  const poseOf = new Map((project.objects ?? []).map((obj) => [obj.id, obj]));
  const written = (Array.isArray(exported.parts) ? exported.parts : []) as { object?: string; name?: string }[];
  let top = Number.NEGATIVE_INFINITY;
  for (const part of written) {
    if ((part.name !== "Body" && part.name !== "Pin 1 mark") || !part.object) continue;
    const described = await call("model_describe", { object: part.object, limit: 0 });
    const local = (described.bounds as { max?: number[] } | undefined)?.max?.[2];
    if (typeof local !== "number") { top = Number.NaN; break; }
    const pose = poseOf.get(part.object);
    const lifted = described.frame === "part" ? (pose?.modelPose?.t?.[2] ?? 0) + local : local;
    top = Math.max(top, lifted);
  }
  const wantTop = row.a1 + row.a2;
  check(`${label}: the box top is A1 + A2 within 0.001 mm`, Number.isFinite(top) && Math.abs(top - wantTop) <= 0.001, { top, wantTop, export: exported.bboxMm });
  const overlap = await call("model_check", { object: last.object, interference: true, exact: true });
  const pairs = (overlap.pairs ?? []) as { names?: string[]; verdict?: string; nested?: boolean; volumeMm3?: number }[];
  const intoBody = pairs.filter((pair) => (pair.names ?? []).includes("Body") && (pair.verdict === "crossing" || pair.nested === true));
  check(`${label}: no solid overlaps the body`, overlap.ok === true && intoBody.length === 0, { reason: overlap.reason, intoBody });
  return { warm, calls: runs[2]!.calls, line };
}

const lqfp64 = QFP_SPECS.find((row) => row.size === "lqfp-64")!;
const lqfpSpeed = await timedQfp("LQFP-64", { size: "lqfp-64", footprint: "LQFP_Lime_64_10x10.kicad_mod" }, lqfp64, 7 + 3 * lqfp64.pins);
console.log(`LQFP-64 warm MCP calls ${lqfpSpeed.calls}, warm wall time ${lqfpSpeed.warm} ms`);

async function qfpOutline(label: string, row: QfpSpec, file: string, extra: Record<string, unknown> = {}) {
  const ran = await call("recipe_run", { plugin: QFP, params: { size: row.size, footprint: file, ...extra } });
  if (row.size === "lqfp-48") checkDrawing(ran, row.size, "b", 0.22, 0.05, "Q48.7x7A");
  const report = (ran.kicad ?? {}) as Report;
  const metrics = ran.metrics as Record<string, unknown> | undefined;
  console.log(`${label}: ${JSON.stringify(ran.ok === true ? report.verdict : ran.reason ?? ran)}`);
  const ep = Number(extra.D2 ?? row.d2) > 0 ? 1 : 0;
  const parts = row.pins + 2 + ep;
  check(`${label}: the KiCad check passes`, ran.ok === true && report.passed === true, ran.ok === true ? report : ran);
  check(`${label}: ${parts} parts and the outline`, metrics?.parts === parts && metrics?.family === "qfp" && metrics?.pins === row.pins, metrics);
  const exported = await call("export", { scope: "assembly", format: "step", assembly: ran.object, name: `${label}.step` });
  const box = extent(exported.bboxMm as Box | undefined);
  const spanE = Number(extra.E ?? row.e);
  const spanD = Number(extra.D ?? row.d);
  const height = Number(extra.A ?? row.a);
  check(`${label}: the box is E × D × A within 0.1 mm`, within(box, [spanE, spanD, height]), { box: exported.bboxMm, size: box, want: [spanE, spanD, height] });
}

for (const size of ["lqfp-48", "lqfp-100"]) {
  const row = QFP_SPECS.find((item) => item.size === size)!;
  await qfpOutline(size, row, writeQuad(row));
}

const epFile = writeQuad(lqfp64, { d2: 4, e2: 4 });
await qfpOutline("LQFP-64 exposed pad", lqfp64, epFile, { size: "custom", pins: 64, npx: 16, npy: 16, D: 12, E: 12, D1: 10, E1: 10, e: 0.5, b: 0.22, c: 0.127, L: 0.6, A1: 0.1, A2: 1.4, A: 1.5, D2: 4, E2: 4 });

const qfpPadOnPlain = await call("recipe_run", { plugin: QFP, params: { size: "lqfp-64", footprint: epFile } });
check("an exposed pad in the footprint is refused when D2 is 0", qfpPadOnPlain.ok === false && String(qfpPadOnPlain.reason).includes("but D2 is 0"), qfpPadOnPlain.reason);
const qfpShort = await call("recipe_run", { plugin: QFP, params: { size: "custom", L: 0.2, footprint: "LQFP_Lime_64_10x10.kicad_mod" } });
check("a quad foot that does not clear the gauge plane is refused", qfpShort.ok === false && String(qfpShort.reason).includes("leaves no flat foot"), qfpShort.reason);
const qfpUneven = await call("recipe_run", { plugin: QFP, params: { size: "custom", pins: 64, npx: 17, npy: 15, footprint: "LQFP_Lime_64_10x10.kicad_mod" } });
check("uneven LQFP sides are refused", qfpUneven.ok === false && String(qfpUneven.reason).includes("same number of leads on every side"), qfpUneven.reason);
const qfpHeight = await call("recipe_run", { plugin: QFP, params: { size: "custom", A: 2, footprint: "LQFP_Lime_64_10x10.kicad_mod" } });
check("LQFP heights that do not add are refused", qfpHeight.ok === false && String(qfpHeight.reason).includes("is not A1 + A2"), qfpHeight.reason);
const qfpDot = await call("recipe_run", { plugin: QFP, params: { size: "custom", mark_dia: 0.8, mark_inset: 0.2, footprint: "LQFP_Lime_64_10x10.kicad_mod" } });
check("a pin-1 dot that hangs off the edge is refused", qfpDot.ok === false && String(qfpDot.reason).includes("hangs off the body's top edge"), qfpDot.reason);
const qfpMismatch = await call("recipe_run", { plugin: QFP, params: { size: "lqfp-64", footprint: writeQuad(QFP_SPECS.find((row) => row.size === "lqfp-48")!) } });
check("a 48-pad footprint is refused for LQFP-64", qfpMismatch.ok === false && String(qfpMismatch.reason).includes("has no pad"), qfpMismatch.reason);

/** Copy `file` and insert plated holes before its `(model` line. A hole that shares an SMD pad's number is a thermal via. */
function withPlatedHoles(file: string, holes: { n: string; x: number; y: number; size?: number }[]): string {
  const text = readFileSync(join(workspace, file), "utf8");
  const lines = holes.map((hole) => {
    const size = hole.size ?? 0.2;
    const drill = Math.round((size / 2) * 1000) / 1000;
    const fmt = (value: number) => {
      const rounded = Math.round(Math.round(value * 1e9) / 1e9 * 1000) / 1000;
      if (Object.is(rounded, -0) || rounded === 0) return "0";
      return String(rounded);
    };
    return `\t(pad "${hole.n}" thru_hole circle (at ${fmt(hole.x)} ${fmt(hole.y)}) (size ${fmt(size)} ${fmt(size)}) (drill ${fmt(drill)}) (layers "*.Cu"))`;
  });
  const next = text.replace("\t(model ", `${lines.join("\n")}\n\t(model `);
  const out = file.replace(/\.kicad_mod$/, "_vias.kicad_mod");
  writeFileSync(join(workspace, out), `${next.endsWith("\n") ? next : `${next}\n`}`);
  return out;
}

const qfnFive = [[0, 0], [0.95, 0], [-0.95, 0], [0, 0.95], [0, -0.95]].map(([x, y]) => ({ n: "17", x, y }));
const qfnViaFile = withPlatedHoles("QFN_Lime_16_3x3_EP.kicad_mod", qfnFive);
check("the QFN via footprint lists five plated holes numbered 17", (readFileSync(join(workspace, qfnViaFile), "utf8").match(/\(pad "17" thru_hole/g) ?? []).length === 5, qfnViaFile);
const qfnViaRun = await call("recipe_run", { plugin: QFN_DFN, params: { size: "qfn-16", footprint: qfnViaFile } });
const qfnViaReport = (qfnViaRun.kicad ?? {}) as Report;
console.log(`QFN-16 thermal vias: ${JSON.stringify(qfnViaRun.ok === true ? qfnViaReport.verdict : qfnViaRun.reason ?? qfnViaRun)}`);
check("QFN-16 with five exposed-pad thermal vias numbered 17 builds and the KiCad check passes", qfnViaRun.ok === true && qfnViaReport.passed === true && (qfnViaRun.metrics as { parts?: number } | undefined)?.parts === qfn16.pins + 3, qfnViaRun.ok === true ? qfnViaReport : qfnViaRun);

const qfnStrayFile = withPlatedHoles("QFN_Lime_16_3x3_EP.kicad_mod", [...qfnFive, { n: "18", x: 0.3, y: 0.3 }]);
const qfnStray = await call("recipe_run", { plugin: QFN_DFN, params: { size: "qfn-16", footprint: qfnStrayFile } });
check("QFN-16 refuses a plated hole numbered 18", qfnStray.ok === false && String(qfnStray.reason).includes("pad 18 is a plated hole") && String(qfnStray.reason).includes("surface-mount"), qfnStray.reason);

const htssopVias = [[0, 0], [-1.12, -2.4], [1.12, -2.4], [-1.12, 2.4], [1.12, 2.4]].map(([x, y]) => ({ n: "17", x, y, size: 0.5 }));
await gull("HTSSOP-16 thermal vias", htssop, withPlatedHoles("HTSSOP_Lime_16_EP.kicad_mod", htssopVias));

const qfpVias = [[0, 0], [2.4, 0], [-2.4, 0], [0, 2.4], [0, -2.4]].map(([x, y]) => ({ n: "65", x, y, size: 0.5 }));
await qfpOutline("LQFP-64 thermal vias", lqfp64, withPlatedHoles(epFile, qfpVias), { size: "custom", pins: 64, npx: 16, npy: 16, D: 12, E: 12, D1: 10, E1: 10, e: 0.5, b: 0.22, c: 0.127, L: 0.6, A1: 0.1, A2: 1.4, A: 1.5, D2: 4, E2: 4 });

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
