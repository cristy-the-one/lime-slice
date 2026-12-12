/**
 * The chip family that ships with the app: `kicad-chip-rc` in `src/plugins/kicad-parts.ts`, with its hash and
 * declared parameters in `kicad-parts.json`.
 *
 * 1. Always: the shipped file reads as a plugin whose header hash is its body's, the size table lists every EIA code,
 *    and the cited numbers that are easy to get wrong are the drawings' (no lust).
 * 2. With lust: lust and rustc build it, it declares the parameters its header lists, and the representative runs
 *    (0603 resistor, 1206 capacitor, 0805 inductor, plus the defaults) send the same calls and the table's dimensions.
 *    Refusals come back as the run's own sentence. Skips without lust; LIME_RECIPE_REQUIRED=1 makes that a failure.
 *
 * The full 0201–2512 × R/C/L run, the extra QFN/DFN outlines, the gull-wing outlines, the SOT-23 outlines and the LQFP
 * outlines are `mcp/kicad-parts-sweep.test.ts` (LIME_KICAD_SWEEP=1, the nightly Platforms job). Real Open CASCADE
 * checks of the representative footprints, including QFN-16, the 56-pin QFN, SOIC-8, HTSSOP-16, SOT-23-5 and LQFP-64,
 * are `mcp/kicad-parts-occt.test.ts`.
 *
 * To record after changing the body: LIME_KICAD_RECORD=1 with LIME_LUST set writes `kicad-parts.json` again.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { paramRows, type ParamRow } from "../src/recipe/provenance.ts";
import { listLibrary, listShipped, parsePlugin, pluginText, readPlugin, shippedIdTaken, writePlugin } from "./plugins.ts";
import { findLust, RecipeHost, type RecipeCallSite, type RecipeReply } from "./recipe.ts";
import { DIODE_BODY, DIODE_SMD, DIODE_SPECS } from "../src/plugins/kicad-diode.ts";
import { CHIP_INSET, CHIP_RC, CHIP_RC_REFUSED, CHIP_RC_SPECS, CHIP_TOP_COAT, KICAD_API, KICAD_SOURCES, QFN_DFN, QFN_SPECS, QFP, QFP_SPECS, SHIPPED_PLUGINS, SOIC_SPECS, SOIC_TSOP, SOT23, SOT_BEND, SOT_SPECS, qfnSpecLine, qfpSpecLine, soicSpecLine, sotSpecLine, type ChipSpec, type QfnSpec, type QfpSpec, type ShippedRecord, type SoicSpec, type SotSpec } from "../src/plugins/kicad-parts.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const crateDir = join(root, "crates", "lime-recipe");
const recordFile = join(root, "src", "plugins", "kicad-parts.json");
const record = process.env.LIME_KICAD_RECORD === "1";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`);
}
function finish(): never {
  if (failed > 0) {
    console.error(`kicad-parts: ${failed} failed`);
    process.exit(1);
  }
  console.log("kicad-parts: all passed");
  process.exit(0);
}

const spec = (size: string, kind: string): ChipSpec => {
  const row = CHIP_RC_SPECS.find((item) => item.size === size && item.kind === kind);
  if (!row) throw new Error(`no spec ${size} ${kind}`);
  return row;
};
const near = (got: number, want: number) => Math.abs(got - want) < 1e-9;

type RunWithParams = { ok: boolean; readParams?: Record<string, unknown>[] };
/** The `recipe_run` params list: the number params the run read, as the reply lists them. */
const replyParams = (run: RunWithParams): ParamRow[] => paramRows(run.readParams);
const replyRow = (rows: readonly ParamRow[], name: string): ParamRow | undefined => rows.find((row) => row.name === name);
/** A number the caller sent: `source: "typed"`, and neither a tolerance nor a named-row citation. */
const isTyped = (row: ParamRow | undefined, value: number) => !!row && near(row.value ?? NaN, value) && row.source === "typed" && row.tolerance === undefined && row.estimated !== true;
/** A number left at a cited default: that row's citation, and its tolerance. */
const isCited = (row: ParamRow | undefined, value: number, citation: string) => !!row && near(row.value ?? NaN, value) && typeof row.source === "string" && row.source.includes(citation) && row.source !== "typed" && Array.isArray(row.tolerance);
const sameParams = (a: RunWithParams, b: RunWithParams) => JSON.stringify(replyParams(a)) === JSON.stringify(replyParams(b));

// A named outline must report every numeric value that reached the geometry,
// including estimated dimensions and the derived lead exit. Compare both compilers.
function checkNamed(a: RunWithParams, b: RunWithParams, metrics?: Record<string, unknown>) {
  const rows = replyParams(a);
  const mismatch = rows.filter(row => !near(row.value ?? NaN, Number(metrics?.[row.name === "top_coat" ? "topCoat" : row.name])));
  check(String(metrics?.size) + ": every named parameter agrees with the built dimensions", rows.length > 0 && !mismatch.length && sameParams(a, b), { mismatch, metrics });
  if (metrics?.dims === "estimated") check("an estimated chip cites no capacitor drawing", rows.every(row => row.estimated && !row.source && !row.tolerance), rows);
}

// --- The table itself, against the drawings (no lust). A wrong transcription fails here even if the recipe copies it.
const sizes = ["0201", "0402", "0603", "0805", "1206", "1210", "1812", "2010", "2512"];
check("every EIA size is in the table for resistor and inductor", sizes.every((size) => CHIP_RC_SPECS.some((row) => row.size === size && row.kind === "resistor") && CHIP_RC_SPECS.some((row) => row.size === size && row.kind === "inductor")));
check("capacitors stop at 1812", sizes.filter((size) => size !== "2010" && size !== "2512").every((size) => CHIP_RC_SPECS.some((row) => row.size === size && row.kind === "capacitor")) && CHIP_RC_REFUSED.map((row) => `${row.size} ${row.kind}`).join() === "2010 capacitor,2512 capacitor");
{
  const r0603 = spec("0603", "resistor");
  check("0603 resistor is Yageo L W T and Vishay's 0.30 band", r0603.l === 1.6 && r0603.w === 0.8 && r0603.t === 0.45 && r0603.band === 0.3 && r0603.flag === "cited" && r0603.note.includes("Vishay CRCW"));
  const c0603 = spec("0603", "capacitor");
  check("0603 capacitor band is the midpoint 0.40, not the old 0.30", c0603.t === 0.8 && c0603.band === 0.4 && c0603.note.includes("0.20–0.60"));
  check("0805 capacitor band is the midpoint 0.50", spec("0805", "capacitor").band === 0.5 && spec("0805", "capacitor").t === 1.25);
  check("1206 resistor L is the EIA 3.20, not Yageo's 3.10", spec("1206", "resistor").l === 3.2 && spec("1206", "resistor").w === 1.6 && spec("1206", "resistor").flag === "mixed");
  check("1210 resistor width is Vishay's 2.50, not Yageo's 2.60", spec("1210", "resistor").w === 2.5 && spec("1210", "resistor").l === 3.2);
  check("2512 resistor is 6.30 × 3.20, and the width is estimated", spec("2512", "resistor").l === 6.3 && spec("2512", "resistor").w === 3.2 && spec("2512", "resistor").flag === "mixed" && spec("2512", "resistor").note.includes("estimated"));
  check("1210 and 1812 capacitors use the thickest Murata class", spec("1210", "capacitor").t === 2.5 && spec("1812", "capacitor").t === 2 && spec("1210", "capacitor").note.includes("Murata catalogue C02E") && spec("1812", "capacitor").note.includes("Murata catalogue C02E"));
  check("0603 inductor takes the resistor thickness and the capacitor band", spec("0603", "inductor").t === 0.45 && spec("0603", "inductor").band === 0.4 && spec("0603", "inductor").flag === "estimated");
  check("1812 resistor and every inductor are estimated", spec("1812", "resistor").flag === "estimated" && CHIP_RC_SPECS.filter((row) => row.kind === "inductor").every((row) => row.flag === "estimated"));
  check("0805 resistor band stays 0.40 and is marked mixed", spec("0805", "resistor").band === 0.4 && spec("0805", "resistor").flag === "mixed");
  check("the drawings are named", ["Yageo RC_L V.14 p.4", "Yageo CC NP0 V.18 p.3", "Yageo CC mid-voltage V.25 p.3", "Vishay CRCW e3 doc 20035 p.11", "Murata catalogue C02E"].every((token) => CHIP_RC_SPECS.some((row) => row.note.includes(token))));
}

const qfnSpec = (size: string): QfnSpec => {
  const row = QFN_SPECS.find((item) => item.size === size);
  if (!row) throw new Error(`no qfn spec ${size}`);
  return row;
};
{
  const qfn16 = qfnSpec("qfn-16");
  check("QFN-16 is 3 by 3, L 0.40, exposed pad 1.68, height 0.85", qfn16.pattern === "quad" && qfn16.pins === 16 && qfn16.npx === 4 && qfn16.npy === 4 && qfn16.d === 3 && qfn16.e === 3 && qfn16.pitch === 0.5 && qfn16.b === 0.25 && qfn16.l === 0.4 && qfn16.a === 0.85 && qfn16.a1 === 0.02 && qfn16.a3 === 0.2 && qfn16.d2 === 1.68 && qfn16.e2 === 1.68 && qfn16.flag === "cited" && qfn16.note.includes("TI RGT0016C") && qfn16.note.includes("1.68"));
  const tqfn = qfnSpec("tqfn-56");
  check("TQFN-56 is 8 by 8 with a 5.10 mm exposed pad and A 0.85", tqfn.pins === 56 && tqfn.npx === 14 && tqfn.npy === 14 && tqfn.d === 8 && tqfn.e === 8 && tqfn.a === 0.85 && tqfn.a1 === 0.02 && tqfn.a3 === 0.2 && tqfn.b === 0.23 && tqfn.l === 0.4 && tqfn.d2 === 5.1 && tqfn.e2 === 5.1 && tqfn.flag === "cited" && tqfn.note.includes("C04-224A") && tqfn.note.includes("5.10") && tqfn.note.includes("CP-56-5") && tqfn.note.includes("unmodelled"));
  const dfn = qfnSpec("dfn-8");
  check("DFN-8 is 2 by 3, dual, with the midpoint exposed pad", dfn.pattern === "dual" && dfn.pins === 8 && dfn.npx === 0 && dfn.npy === 4 && dfn.d === 2 && dfn.e === 3 && dfn.a === 0.9 && dfn.d2 === 1.425 && dfn.e2 === 1.625 && dfn.flag === "cited" && dfn.note.includes("C04-123"));
  const sot = qfnSpec("sot-583");
  check("SOT-583 overhang is 0.20 and it has no exposed pad", sot.pattern === "dual" && sot.pins === 8 && sot.overhang === 0.2 && sot.d2 === 0 && sot.e2 === 0 && sot.d === 2.1 && sot.e === 1.2 && sot.flag === "mixed" && sot.note.includes("DRL0008A") && sot.note.includes("estimated"));
  check("the no-lead drawings are named", ["Microchip C04-142A", "TI RGT0016C", "Microchip C04-224A", "ADI CP-56-5", "TI RTQ0056C", "Microchip C04-123", "TI DRL0008A"].every((token) => QFN_SPECS.some((row) => row.note.includes(token))));
}

const soicSpec = (size: string): SoicSpec => {
  const row = SOIC_SPECS.find((item) => item.size === size);
  if (!row) throw new Error(`no soic spec ${size}`);
  return row;
};
/** The flat foot JEDEC L leaves once the gauge crossing is taken off, for the family's 0.10 mm R1 and 0.25 mm gauge. */
function soicFoot(row: SoicSpec): number {
  const ro = 0.1 + row.c;
  const gauge = 0.25;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  return row.l - dg;
}
{
  const soic = soicSpec("soic-8");
  check("SOIC-8 is the narrow body, L the midpoint 0.835, and it has no exposed pad", soic.pins === 8 && soic.d === 4.9 && soic.e === 6 && soic.e1 === 3.9 && soic.pitch === 1.27 && soic.b === 0.41 && soic.c === 0.21 && soic.l === 0.835 && soic.a1 === 0.175 && soic.a2 === 1.4 && soic.a === 1.575 && soic.d2 === 0 && soic.e2 === 0 && soic.flag === "mixed" && soic.note.includes("C04-00057-SN") && soic.note.includes("1.40"));
  const tssop8 = soicSpec("tssop-8");
  check("TSSOP-8 is 3 by 4.40 on a 0.65 mm pitch, b the midpoint 0.245", tssop8.pins === 8 && tssop8.d === 3 && tssop8.e === 6.4 && tssop8.e1 === 4.4 && tssop8.pitch === 0.65 && tssop8.b === 0.245 && tssop8.c === 0.15 && tssop8.l === 0.625 && tssop8.a1 === 0.1 && tssop8.a === 1.1 && tssop8.d2 === 0 && tssop8.note.includes("PW0008A"));
  const tssop16 = soicSpec("tssop-16");
  check("TSSOP-16 is 5 mm long and b is the midpoint 0.235", tssop16.pins === 16 && tssop16.d === 5 && tssop16.b === 0.235 && tssop16.e === 6.4 && tssop16.e1 === 4.4 && tssop16.d2 === 0 && tssop16.note.includes("PW0016A") && tssop16.note.includes("mpds361b"));
  const htssop = soicSpec("htssop-16");
  check("HTSSOP-16 keeps the TSSOP body and adds a 3 mm exposed pad", htssop.pins === 16 && htssop.d === 5 && htssop.e === 6.4 && htssop.e1 === 4.4 && htssop.b === 0.245 && htssop.d2 === 3 && htssop.e2 === 3 && htssop.note.includes("PWP0016A") && htssop.note.includes("3.0"));
  const vssop = soicSpec("vssop-8");
  check("VSSOP-8 is the 3 mm body inside a 4.90 mm span", vssop.pins === 8 && vssop.d === 3 && vssop.e === 4.9 && vssop.e1 === 3 && vssop.b === 0.315 && vssop.c === 0.18 && vssop.l === 0.55 && vssop.a === 1 && vssop.d2 === 0 && vssop.note.includes("DGK0008A"));
  const hvssop = soicSpec("hvssop-8");
  check("HVSSOP-8 adds the midpoint exposed pad 1.76 by 1.425", hvssop.b === 0.315 && hvssop.d2 === 1.76 && hvssop.e2 === 1.425 && hvssop.note.includes("DGN0008D") && hvssop.note.includes("1.63–1.89"));
  check("every outline's overall height is A1 + A2, and the flat foot is long enough to land", SOIC_SPECS.every((row) => row.a === row.a1 + row.a2 && soicFoot(row) > 0.2));
  check("the gull-wing drawings are named", ["Microchip C04-00057-SN", "TI D0008A", "ADI R-8", "TI PW0008A", "TI PW0016A", "TI PWP0016A", "TI DGK0008A", "TI DGN0008D"].every((token) => SOIC_SPECS.some((row) => row.note.includes(token))));
}

const sotSpec = (size: string): SotSpec => {
  const row = SOT_SPECS.find((item) => item.size === size);
  if (!row) throw new Error(`no sot spec ${size}`);
  return row;
};
/** The flat foot JEDEC L leaves once the gauge crossing is taken off, for the family's bend and the 0.25 mm gauge. */
function sotFoot(row: SotSpec): number {
  const ro = SOT_BEND + row.c;
  const gauge = 0.25;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  return row.l - dg;
}
{
  const three = sotSpec("sot-23-3");
  check("SOT-23-3 is TO-236, L the nominal 0.43, and A2 is the estimated split of A 1.00", three.variant === 3 && three.d === 2.9 && three.e === 2.4 && three.e1 === 1.3 && three.pitch === 0.95 && three.b === 0.44 && three.c === 0.14 && three.l === 0.43 && three.a1 === 0.06 && three.a2 === 0.94 && three.a === 1 && three.flag === "mixed" && three.note.includes("CASE 318") && three.note.includes("0.94"));
  const five = sotSpec("sot-23-5");
  check("SOT-23-5 is MO-178, the midpoints, and A2 1.10 makes A1 + A2 the midpoint of A", five.variant === 5 && five.d === 2.9 && five.e === 2.8 && five.e1 === 1.6 && five.pitch === 0.95 && five.b === 0.4 && five.c === 0.15 && five.l === 0.45 && five.a1 === 0.075 && five.a2 === 1.1 && five.a === 1.175 && five.flag === "mixed" && five.note.includes("DBV0005A") && five.note.includes("1.175"));
  const six = sotSpec("sot-23-6");
  check("SOT-23-6 keeps the SOT-23-5 body and b is the midpoint 0.375", six.variant === 6 && six.d === five.d && six.e === five.e && six.e1 === five.e1 && six.pitch === five.pitch && six.l === five.l && six.a === five.a && six.b === 0.375 && six.note.includes("DBV0006A") && six.note.includes("0.25–0.50"));
  check("every SOT-23 outline's overall height is A1 + A2, and the flat foot is long enough to land", SOT_SPECS.every((row) => row.a === row.a1 + row.a2 && sotFoot(row) > 0.05));
  check("the SOT-23 drawings are named", ["onsemi CASE 318", "Nexperia SOT23", "TI DBV0005A", "TI DBV0006A", "JEDEC MO-178"].every((token) => SOT_SPECS.some((row) => row.note.includes(token))));
}

const qfpSpec = (size: string): QfpSpec => {
  const row = QFP_SPECS.find((item) => item.size === size);
  if (!row) throw new Error(`no qfp spec ${size}`);
  return row;
};
/** The flat foot JEDEC L leaves once the gauge crossing is taken off, for the family's 0.08 mm R1 and 0.25 mm gauge. */
function qfpFoot(row: QfpSpec): number {
  const ro = 0.08 + row.c;
  const gauge = 0.25;
  const dg = gauge < ro ? Math.sqrt(ro * ro - (ro - gauge) ** 2) : ro;
  return row.l - dg;
}
{
  const lqfp48 = qfpSpec("lqfp-48");
  check("LQFP-48 is the 7 mm body on a 9 mm span, c the printed 0.145", lqfp48.pins === 48 && lqfp48.d === 9 && lqfp48.e === 9 && lqfp48.d1 === 7 && lqfp48.e1 === 7 && lqfp48.pitch === 0.5 && lqfp48.b === 0.22 && lqfp48.c === 0.145 && lqfp48.l === 0.6 && lqfp48.a1 === 0.1 && lqfp48.a2 === 1.4 && lqfp48.a === 1.5 && lqfp48.d2 === 0 && lqfp48.flag === "mixed" && lqfp48.note.includes("Q48.7x7A") && lqfp48.note.includes("0.145"));
  const lqfp64 = qfpSpec("lqfp-64");
  check("LQFP-64 is the 10 mm body on a 12 mm span, c the estimated 0.127", lqfp64.pins === 64 && lqfp64.d === 12 && lqfp64.e === 12 && lqfp64.d1 === 10 && lqfp64.e1 === 10 && lqfp64.pitch === 0.5 && lqfp64.b === 0.22 && lqfp64.c === 0.127 && lqfp64.l === 0.6 && lqfp64.a === 1.5 && lqfp64.d2 === 0 && lqfp64.note.includes("Q64.10x10A") && lqfp64.note.includes("estimated") && lqfp64.note.includes("0.127"));
  const lqfp100 = qfpSpec("lqfp-100");
  check("LQFP-100 is the 14 mm body on a 16 mm span, c the printed 0.15", lqfp100.pins === 100 && lqfp100.d === 16 && lqfp100.e === 16 && lqfp100.d1 === 14 && lqfp100.e1 === 14 && lqfp100.pitch === 0.5 && lqfp100.b === 0.22 && lqfp100.c === 0.15 && lqfp100.a2 === 1.4 && lqfp100.d2 === 0 && lqfp100.note.includes("ST-100-1") && lqfp100.note.includes("C04-21007"));
  check("every LQFP outline is square, four equal sides, A1 + A2, and the flat foot is long enough to land", QFP_SPECS.every((row) => row.pins % 4 === 0 && row.d === row.e && row.d1 === row.e1 && row.a === row.a1 + row.a2 && row.d2 === 0 && row.e2 === 0 && qfpFoot(row) > 0.2));
  check("the LQFP drawings are named", ["Renesas Q48.7x7A", "Renesas PLQP0048KF-A", "Renesas Q64.10x10A", "ADI ST-64-2", "ADI ST-100-1", "NXP SOT407-1", "Microchip C04-21007"].every((token) => QFP_SPECS.some((row) => row.note.includes(token))));
}


const sha = (body: string) => createHash("sha256").update(body.replace(/\r\n?/g, "\n"), "utf8").digest("hex");
const src = KICAD_SOURCES[0]!;
if (!record) {
  const text = SHIPPED_PLUGINS[0]!;
  const file = parsePlugin(text);
  check("kicad-chip-rc reads as a plugin, its hash its body's, api 1.28, kicad smd", !("reason" in file) && file.matches && file.header.plugin === CHIP_RC && file.header.api === KICAD_API && file.header.target === "new" && file.body.startsWith("//! kicad: smd") && file.header.params.length > 0, "reason" in file ? file.reason : { want: sha(src.body), header: file.header["source-sha256"] });
  for (const row of CHIP_RC_SPECS) {
    const line = `// chip ${row.size} ${row.kind} ${row.l} ${row.w} ${row.t} ${row.band} ${row.flag} ${row.note}`;
    check(`${row.size} ${row.kind}: the recipe quotes its row`, src.body.includes(line), line);
  }
  check("inset and top coat are quoted as estimated", src.body.includes(`// chip inset ${CHIP_INSET} estimated`) && src.body.includes(`// chip top_coat ${CHIP_TOP_COAT} estimated`));
  const qfn = KICAD_SOURCES.find((row) => row.id === QFN_DFN)!;
  const qfnText = SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${QFN_DFN}`))!;
  const qfnFile = parsePlugin(qfnText);
  check("kicad-qfn-dfn reads as a plugin, its hash its body's, api 1.28, kicad smd", !("reason" in qfnFile) && qfnFile.matches && qfnFile.header.plugin === QFN_DFN && qfnFile.header.api === KICAD_API && qfnFile.header.target === "new" && qfnFile.body.startsWith("//! kicad: smd") && qfnFile.header.params.length > 0, "reason" in qfnFile ? qfnFile.reason : { want: sha(qfn.body), header: qfnFile.header["source-sha256"] });
  for (const row of QFN_SPECS) check(`${row.size}: the recipe quotes its row`, qfn.body.includes(qfnSpecLine(row)), qfnSpecLine(row));
  check("K, pullback and the unmodelled draft are quoted", qfn.body.includes("// qfn K 0.15 estimated") && qfn.body.includes("// qfn pullback 0 estimated") && qfn.body.includes("corner chamfer"));
  const soic = KICAD_SOURCES.find((row) => row.id === SOIC_TSOP)!;
  const soicText = SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${SOIC_TSOP}`))!;
  const soicFile = parsePlugin(soicText);
  check("kicad-soic-tsop reads as a plugin, its hash its body's, api 1.28, kicad smd", !("reason" in soicFile) && soicFile.matches && soicFile.header.plugin === SOIC_TSOP && soicFile.header.api === KICAD_API && soicFile.header.target === "new" && soicFile.body.startsWith("//! kicad: smd") && soicFile.header.params.length > 0, "reason" in soicFile ? soicFile.reason : { want: sha(soic.body), header: soicFile.header["source-sha256"] });
  for (const row of SOIC_SPECS) check(`${row.size}: the recipe quotes its row`, soic.body.includes(soicSpecLine(row)), soicSpecLine(row));
  check("the gauge, the bend radii and the lead exit are quoted as estimated", soic.body.includes("// soic gauge 0.25") && soic.body.includes("// soic R 0.10 estimated") && soic.body.includes("// soic R1 0.10 estimated") && soic.body.includes("// soic z_exit estimated"));
  const sot = KICAD_SOURCES.find((row) => row.id === SOT23)!;
  const sotText = SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${SOT23}`))!;
  const sotFile = parsePlugin(sotText);
  check("kicad-sot23 reads as a plugin, its hash its body's, api 1.28, kicad smd", !("reason" in sotFile) && sotFile.matches && sotFile.header.plugin === SOT23 && sotFile.header.api === KICAD_API && sotFile.header.target === "new" && sotFile.body.startsWith("//! kicad: smd") && sotFile.header.params.length > 0, "reason" in sotFile ? sotFile.reason : { want: sha(sot.body), header: sotFile.header["source-sha256"] });
  for (const row of SOT_SPECS) check(`${row.size}: the recipe quotes its row`, sot.body.includes(sotSpecLine(row)), sotSpecLine(row));
  check("the SOT-23 gauge and the bend radii are quoted as estimated", sot.body.includes("// sot23 gauge 0.25") && sot.body.includes(`// sot23 R ${SOT_BEND} estimated`) && sot.body.includes(`// sot23 R1 ${SOT_BEND} estimated`) && sot.body.includes("// sot23 z_exit estimated"));
  check("no cited drawing prints a minimum lead bend above 0.06, so the shoulder is not shortened", sot.body.includes("No cited drawing prints a minimum lead bend above 0.06") && sot.body.includes("CASE 318 issue AV has no R") && sot.body.includes("Nexperia SOT23 has no R") && sot.body.includes("TI DBV (R0.05) is the land corner") && sot.body.includes("The shoulder is not shortened"));
  const qfp = KICAD_SOURCES.find((row) => row.id === QFP)!;
  const qfpText = SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${QFP}`))!;
  const qfpFile = parsePlugin(qfpText);
  check("kicad-qfp reads as a plugin, its hash its body's, api 1.28, kicad smd", !("reason" in qfpFile) && qfpFile.matches && qfpFile.header.plugin === QFP && qfpFile.header.api === KICAD_API && qfpFile.header.target === "new" && qfpFile.body.startsWith("//! kicad: smd") && qfpFile.header.params.length > 0, "reason" in qfpFile ? qfpFile.reason : { want: sha(qfp.body), header: qfpFile.header["source-sha256"] });
  for (const row of QFP_SPECS) check(`${row.size}: the recipe quotes its row`, qfp.body.includes(qfpSpecLine(row)), qfpSpecLine(row));
  check("the LQFP gauge, the bend radii, the lead exit and the pin-1 dot are quoted as estimated", qfp.body.includes("// qfp gauge 0.25") && qfp.body.includes("// qfp R 0.08 estimated") && qfp.body.includes("// qfp R1 0.08 estimated") && qfp.body.includes("// qfp z_exit estimated") && qfp.body.includes("// qfp mark_dia 0 estimated") && qfp.body.includes("// qfp mark_inset 0 estimated"));
}


// A shipped plugin wins its id.
{
  const dir = mkdtempSync(join(tmpdir(), "lime-kicad-id-"));
  const shipped = parsePlugin(SHIPPED_PLUGINS[0]!);
  if ("reason" in shipped) check("the shipped plugin reads", false, shipped.reason);
  else {
    const id = shipped.header.plugin;
    const body = "fn main() {}\n";
    const own = { ...shipped.header, title: "My own", version: 7, "source-sha256": createHash("sha256").update(body).digest("hex") };
    writeFileSync(join(dir, `${id}.rs`), pluginText(own, body));
    const read = readPlugin(id, dir);
    check("a library file under the shipped id is passed over", !!read && !("reason" in read) && read.header.title === shipped.header.title, read);
    check("the library list leaves that file out and the shipped list keeps it", !listLibrary(dir).some((file) => file.header.plugin === id) && listShipped().some((file) => file.header.plugin === id));
    let said = "";
    try { writePlugin(own, body, dir); } catch (err) { said = (err as Error).message; }
    check("nothing is saved under the shipped id", said === shippedIdTaken(id), said);
  }
}

const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("kicad-parts: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("kicad-parts: the lust and rustc runs skipped (set LIME_LUST to a lust build)");
  finish();
}

const dir = mkdtempSync(join(tmpdir(), "lime-kicad-parts-"));
const host = new RecipeHost({ crateDir, root: join(dir, "host"), lust });
const exe = process.platform === "win32" ? ".exe" : "";
const rlib = join(dir, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr);
if (lib.status !== 0) finish();

/** Pads far enough out to clear every body, and large enough that a terminal still overlaps its pad. */
function footprint(pads: { number: string; x: number; type?: string }[]) {
  return {
    name: "stub",
    file: "chip.kicad_mod",
    sha256: "abc",
    bytes: 10,
    attr: "smd",
    kind: "smd",
    pads: pads.map((pad) => {
      const w = 30;
      const h = 30;
      const hx = w / 2;
      const hy = h / 2;
      return {
        number: pad.number,
        type: pad.type ?? "smd",
        shape: "rect",
        at: [pad.x, 0],
        fp: [pad.x, 0],
        size: [w, h],
        angle: 0,
        corners: [[pad.x - hx, hy], [pad.x + hx, hy], [pad.x + hx, -hy], [pad.x - hx, -hy]],
      };
    }),
    courtyard: null,
    models: [],
    warnings: [],
  };
}
const goodFootprint = footprint([{ number: "1", x: -10 }, { number: "2", x: 10 }]);
const rightFootprint = footprint([{ number: "1", x: 10 }, { number: "2", x: -10 }]);
const holeFootprint = footprint([{ number: "1", x: -10, type: "thru_hole" }, { number: "2", x: 10 }]);

let footprintMode: "good" | "right" | "hole" = "good";
function stub(log: string[]) {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args]));
    if (site.tool === "footprint") {
      const result = footprintMode === "right" ? rightFootprint : footprintMode === "hole" ? holeFootprint : goodFootprint;
      return { ok: true, result };
    }
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

const built = await host.build(src.id, src.body, false);
check("kicad-chip-rc: lust builds it (sandbox)", built.ok, built.diagnostics.length ? built.diagnostics : built.reason);
const rustFile = join(dir, "kicad_chip_rc.rs");
writeFileSync(rustFile, src.body);
const rustcExe = join(dir, `kicad_chip_rc${exe}`);
const rustc = spawnSync("rustc", ["--edition", "2024", "-O", rustFile, "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8" });
check("kicad-chip-rc: rustc builds it", rustc.status === 0, rustc.stderr);
if (!built.ok || rustc.status !== 0) finish();

const described = await host.run(built.exe!, { describe: true, params: {}, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }));
const params = (described.described?.params ?? []).map(({ line: _line, ...param }) => param);
const recorded: ShippedRecord = { [src.id]: { sha256: sha(src.body), params } };
if (!record) {
  const shipped = parsePlugin(SHIPPED_PLUGINS[0]!);
  check("declares the parameters its header lists, before its first call", described.ok && described.described?.readObject === false && !("reason" in shipped) && JSON.stringify(shipped.header.params) === JSON.stringify(params), { describe: params, header: "reason" in shipped ? shipped.reason : shipped.header.params });
  const byName = Object.fromEntries(params.map((param) => [String(param.name), param]));
  const num = (name: string) => byName[name] as { kind?: string; default?: number; source?: string; tolerance?: number[]; estimated?: boolean; help?: string };
  const has = (value: string | undefined, token: string) => value?.includes(token) === true;
  check("L and W cite the 0603 capacitor nominal with its printed tolerance", num("L").default === 1.6 && num("W").default === 0.8 && has(num("L").source, "Yageo CC NP0 V.18 p.3") && has(num("W").source, "Yageo CC NP0 V.18 p.3") && JSON.stringify(num("L").tolerance) === JSON.stringify([-0.1, 0.1]) && JSON.stringify(num("W").tolerance) === JSON.stringify([-0.1, 0.1]));
  check("T cites the 0603 capacitor thickness", num("T").default === 0.8 && has(num("T").source, "Yageo CC mid-voltage V.25 p.3") && JSON.stringify(num("T").tolerance) === JSON.stringify([-0.1, 0.1]) && has(num("T").help, "Murata catalogue C02E"));
  check("band is the midpoint of 0.20–0.60", num("band").default === 0.4 && has(num("band").source, "mid of 0.20–0.60") && has(num("band").source, "Yageo CC NP0 V.18 p.3") && JSON.stringify(num("band").tolerance) === JSON.stringify([-0.2, 0.2]));
  check("inset and top coat are estimated, and not also sourced", num("inset").estimated === true && num("inset").default === CHIP_INSET && num("inset").source === undefined && num("top_coat").estimated === true && num("top_coat").default === CHIP_TOP_COAT && num("top_coat").source === undefined);
  const numbers = params.filter((param) => param.kind === "number");
  check("every number is sourced with a tolerance, or estimated, and never both", numbers.every((param) => {
    const sourced = typeof param.source === "string" && Array.isArray(param.tolerance);
    const estimated = param.estimated === true && param.source === undefined && param.tolerance === undefined;
    return sourced !== estimated && (sourced || estimated);
  }), numbers);
  const sizeOptions = byName.size?.options;
  check("kind and size default to capacitor and 0603", byName.kind?.default === "capacitor" && byName.size?.default === "0603" && Array.isArray(sizeOptions) && sizeOptions.includes("custom"));
}

const runs: Record<string, unknown>[] = [
  {},
  ...CHIP_RC_SPECS.map(({ kind, size }) => ({ kind, size })),
  { kind: "capacitor", size: "1206", T: 0.8 }, // stale custom values cannot replace the selected drawing
  { size: "custom", kind: "capacitor", L: 1.6, W: 0.8, T: 0.8, band: 0.4 },
];
for (const run of runs) {
  footprintMode = "good";
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const a = await host.run(built.exe!, { params: run, context: { units: "mm" } }, stub(viaLust));
  const b = await host.run(rustcExe, { params: run, context: { units: "mm" } }, stub(viaRustc));
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const kind = String(run.kind ?? "capacitor");
  const size = String(run.size ?? "0603");
  const custom = size === "custom";
  const want = custom ? { l: 1.6, w: 0.8, t: 0.8, band: 0.4, flag: "custom", note: "custom" } : spec(size, kind);
  const parts = kind === "resistor" ? 4 : 3;
  check(`${kind} ${size}: done, the same calls under lust and rustc, the table's dimensions, ${parts} parts, provenance ${want.flag}`, a.ok && b.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && metrics?.family === "chip_rc" && metrics?.pins === 2 && metrics?.parts === parts && near(Number(metrics?.L), want.l) && near(Number(metrics?.W), want.w) && near(Number(metrics?.T), want.t) && near(Number(metrics?.band), want.band) && near(Number(metrics?.topCoat), kind === "resistor" ? CHIP_TOP_COAT : 0) && metrics?.dims === want.flag && metrics?.source === want.note, { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, metrics, want });
  if (!custom) checkNamed(a, b, metrics);
  if (run.T && !custom) check("the named thickness keeps its drawing even with a stale custom input", isCited(replyRow(replyParams(a), "T"), 1.6, "Yageo CC mid-voltage"), replyParams(a));
}

{
  footprintMode = "good";
  const namedA = await host.run(built.exe!, { params: { kind: "capacitor", size: "0603" }, context: { units: "mm" } }, stub([]));
  const namedB = await host.run(rustcExe, { params: { kind: "capacitor", size: "0603" }, context: { units: "mm" } }, stub([]));
  const custom = { size: "custom", kind: "capacitor", L: 2, W: 1, T: 0.6, band: 0.35 };
  const customA = await host.run(built.exe!, { params: custom, context: { units: "mm" } }, stub([]));
  const customB = await host.run(rustcExe, { params: custom, context: { units: "mm" } }, stub([]));
  const namedRows = replyParams(namedA);
  const customRows = replyParams(customA);
  check(
    "kicad-chip-rc: a named size keeps the 0603 capacitor's citations and tolerances",
    namedA.ok && namedB.ok && sameParams(namedA, namedB) && isCited(replyRow(namedRows, "L"), 1.6, "Yageo CC NP0") && isCited(replyRow(namedRows, "W"), 0.8, "Yageo CC NP0") && isCited(replyRow(namedRows, "T"), 0.8, "Yageo CC mid-voltage") && isCited(replyRow(namedRows, "band"), 0.4, "0.20–0.60") && replyRow(namedRows, "inset")?.estimated === true && replyRow(namedRows, "inset")?.source === undefined,
    { named: namedRows, reason: namedA.reason },
  );
  check(
    "kicad-chip-rc: size custom reports the typed L, W, T and band as typed, with no tolerance or default-row citation",
    customA.ok && customB.ok && sameParams(customA, customB) && isTyped(replyRow(customRows, "L"), 2) && isTyped(replyRow(customRows, "W"), 1) && isTyped(replyRow(customRows, "T"), 0.6) && isTyped(replyRow(customRows, "band"), 0.35) && !String(replyRow(customRows, "L")?.source).includes("Yageo") && replyRow(customRows, "inset")?.estimated === true && replyRow(customRows, "top_coat")?.estimated === true && replyRow(customRows, "top_coat")?.source === undefined,
    { custom: customRows, reason: customA.reason ?? customA.stderr },
  );
}

const refusals: [Record<string, unknown>, string, "good" | "right" | "hole"][] = [
  [{ kind: "capacitor", size: "2010" }, "No standard MLCC thickness for 2010", "good"],
  [{ kind: "capacitor", size: "2512" }, "No standard MLCC thickness for 2512", "good"],
  [{ size: "custom", L: 1.6, W: 3.2, T: 0.45, band: 0.3 }, "wide-terminal", "good"],
  [{ size: "custom", L: 1.6, W: 0.8, T: 0.45, band: 0.8 }, "leave less than 0.1 mm of body", "good"],
  [{ kind: "resistor", size: "0603" }, "Pad 1 is right of the body", "right"],
  [{ kind: "resistor", size: "0603" }, "plated hole", "hole"],
];
for (const [paramsOf, words, mode] of refusals) {
  footprintMode = mode;
  const a = await host.run(built.exe!, { params: paramsOf, context: { units: "mm" } }, stub([]));
  const b = await host.run(rustcExe, { params: paramsOf, context: { units: "mm" } }, stub([]));
  check(`${JSON.stringify(paramsOf)} (${mode}): refused in one sentence, the same under both`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words) && !/panicked|unwrap/.test(String(a.reason)), { lust: a.reason, rustc: b.reason });
}

const qfn = KICAD_SOURCES.find((row) => row.id === QFN_DFN)!;
const qfnBuilt = await host.build(qfn.id, qfn.body, false);
check("kicad-qfn-dfn: lust builds it (sandbox)", qfnBuilt.ok, qfnBuilt.diagnostics.length ? qfnBuilt.diagnostics : qfnBuilt.reason);
const qfnRust = join(dir, "kicad_qfn_dfn.rs");
writeFileSync(qfnRust, qfn.body);
const qfnExe = join(dir, `kicad_qfn_dfn${exe}`);
const qfnRustc = spawnSync("rustc", ["--edition", "2024", "-O", qfnRust, "--extern", `lime_recipe=${rlib}`, "-o", qfnExe], { encoding: "utf8" });
check("kicad-qfn-dfn: rustc builds it", qfnRustc.status === 0, qfnRustc.stderr);
if (!qfnBuilt.ok || qfnRustc.status !== 0 || !qfnBuilt.exe) finish();

/** Pads on the outline's sites, plus the exposed pad when the outline has one. Centres match the family's sites, so the lateral check passes; the pads are large enough that a terminal overlaps its pad. */
function qfnFootprint(row: QfnSpec, dropEp = false) {
  const off = (i: number, n: number) => (i - 0.5 * (n - 1)) * row.pitch;
  const pads: { number: string; x: number; y: number }[] = [];
  let n = 0;
  const push = (x: number, y: number) => pads.push({ number: String(++n), x, y });
  if (row.pattern === "quad") {
    for (let i = 0; i < row.npy; i += 1) push(-row.e / 2, -off(i, row.npy));
    for (let i = 0; i < row.npx; i += 1) push(off(i, row.npx), -row.d / 2);
    for (let i = 0; i < row.npy; i += 1) push(row.e / 2, off(i, row.npy));
    for (let i = 0; i < row.npx; i += 1) push(-off(i, row.npx), row.d / 2);
  } else {
    for (let i = 0; i < row.npy; i += 1) push(-row.e / 2, -off(i, row.npy));
    for (let i = 0; i < row.npy; i += 1) push(row.e / 2, off(i, row.npy));
  }
  const box = (number: string, x: number, y: number, w: number, h: number) => ({
    number, type: "smd", shape: "rect", at: [x, y], fp: [x, -y], size: [w, h], angle: 0,
    corners: [[x - w / 2, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y - h / 2], [x - w / 2, y - h / 2]],
  });
  const smd = pads.map((pad) => box(pad.number, pad.x, pad.y, 1.2, 1.2));
  if (!dropEp && row.d2 > 0 && row.e2 > 0) smd.push(box(String(row.pins + 1), 0, 0, row.e2, row.d2));
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: smd, courtyard: null, models: [], warnings: [] };
}
/** Session calls for one outline: mesh, footprint, the body (new, origin, one pocket batch), two per terminal, two for an exposed pad, two for the pin-1 mark. */
function qfnCalls(row: QfnSpec) {
  return 7 + 2 * row.pins + (row.d2 > 0 && row.e2 > 0 ? 2 : 0);
}
let qfnPads = qfnFootprint(qfnSpec("qfn-16"));
function qfnStub(log: string[]) {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args]));
    if (site.tool === "footprint") return { ok: true, result: qfnPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

const qfnDescribed = await host.run(qfnBuilt.exe, { describe: true, params: {}, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }));
const qfnParams = (qfnDescribed.described?.params ?? []).map(({ line: _line, ...param }) => param);
recorded[qfn.id] = { sha256: sha(qfn.body), params: qfnParams };
if (!record) {
  const shipped = parsePlugin(SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${QFN_DFN}`))!);
  check("kicad-qfn-dfn declares the parameters its header lists, before its first call", qfnDescribed.ok && qfnDescribed.described?.readObject === false && !("reason" in shipped) && JSON.stringify(shipped.header.params) === JSON.stringify(qfnParams), { describe: qfnParams, header: "reason" in shipped ? shipped.reason : shipped.header.params });
  const byName = Object.fromEntries(qfnParams.map((param) => [String(param.name), param]));
  const num = (name: string) => byName[name] as { kind?: string; default?: number; source?: string; tolerance?: number[]; estimated?: boolean; help?: string; min?: number; max?: number };
  const has = (value: string | undefined, token: string) => value?.includes(token) === true;
  check("D and E cite the QFN-16 nominal", num("D").default === 3 && num("E").default === 3 && has(num("D").source, "Microchip C04-142A") && JSON.stringify(num("D").tolerance) === JSON.stringify([-0.1, 0.1]));
  check("L is TI's midpoint 0.40 and b is the printed 0.25", num("L").default === 0.4 && has(num("L").source, "mid of 0.30–0.50") && has(num("L").source, "TI RGT0016C") && JSON.stringify(num("L").tolerance) === JSON.stringify([-0.1, 0.1]) && num("b").default === 0.25 && JSON.stringify(num("b").tolerance) === JSON.stringify([-0.07, 0.05]));
  check("A is the printed 0.85, not the draft 0.90", num("A").default === 0.85 && has(num("A").source, "Microchip C04-142A") && JSON.stringify(num("A").tolerance) === JSON.stringify([-0.05, 0.05]) && has(num("A").help, "draft"));
  check("the exposed pad is TI RGT0016C's 1.68, and the help says it is set per part", num("D2").default === 1.68 && num("E2").default === 1.68 && has(num("D2").source, "TI RGT0016C") && JSON.stringify(num("D2").tolerance) === JSON.stringify([-0.07, 0.07]) && has(num("D2").help, "per part"));
  check("A1 defaults to 0.02, its range is 0 to 0.05, and a flush body is not refused", num("A1").default === 0.02 && num("A1").min === 0 && num("A1").max === 0.05 && !has(num("A1").help, "Below 0.02") && !has(num("A1").help, "refused") && has(num("A1").help, "flush"));
  check("K, pullback and overhang are estimated, and K's floor is 0.15", num("K").estimated === true && num("K").default === 0.15 && num("K").source === undefined && has(num("K").help, "0.15") && num("pullback").estimated === true && num("overhang").estimated === true);
  const numbers = qfnParams.filter((param) => param.kind === "number");
  check("every QFN number is sourced with a tolerance, or estimated, and never both", numbers.every((param) => {
    const sourced = typeof param.source === "string" && Array.isArray(param.tolerance);
    const estimated = param.estimated === true && param.source === undefined && param.tolerance === undefined;
    return sourced !== estimated && (sourced || estimated);
  }), numbers);
  check("size defaults to qfn-16 and pattern to quad", byName.size?.default === "qfn-16" && byName.pattern?.default === "quad" && byName.pins?.default === 16 && byName.plating?.default === "tin");
}

for (const row of QFN_SPECS) {
  qfnPads = qfnFootprint(row);
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const paramsOf = { size: row.size };
  const a = await host.run(qfnBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, qfnStub(viaLust));
  const b = await host.run(qfnExe, { params: paramsOf, context: { units: "mm" } }, qfnStub(viaRustc));
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 2 + (row.d2 > 0 ? 1 : 0);
  const calls = qfnCalls(row);
  check(`${row.size}: done, ${calls} calls, ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && viaLust.length === calls && metrics?.family === "qfn_dfn" && metrics?.pattern === row.pattern && metrics?.pins === row.pins && metrics?.parts === parts && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.A), row.a) && near(Number(metrics?.A1), row.a1) && near(Number(metrics?.A2), row.a - row.a1) && near(Number(metrics?.D2), row.d2) && near(Number(metrics?.E2), row.e2) && near(Number(metrics?.L), row.l) && near(Number(metrics?.overhang), row.overhang) && metrics?.dims === row.flag && metrics?.source === row.note, { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, calls: viaLust.length, want: calls, metrics });
  checkNamed(a, b, metrics);
  console.log(`calls ${row.size}: ${viaLust.length}`);
}

qfnPads = qfnFootprint(qfnSpec("qfn-16"));
const goldLust: string[] = [];
const goldRust: string[] = [];
const goldA = await host.run(qfnBuilt.exe!, { params: { plating: "gold" }, context: { units: "mm" } }, qfnStub(goldLust));
const goldB = await host.run(qfnExe, { params: { plating: "gold" }, context: { units: "mm" } }, qfnStub(goldRust));
check("gold plating is the lead-gold colour, and the two builds agree", goldA.ok && goldB.ok && JSON.stringify(goldLust) === JSON.stringify(goldRust) && goldLust.some((line) => line.includes("#d4af37")) && (goldA.done?.metrics as { plating?: string } | undefined)?.plating === "gold", { lust: goldA.reason, rustc: goldB.reason });

const qfnRefusals: [Record<string, unknown>, string, boolean][] = [
  [{ size: "custom", pattern: "quad", pins: 16, npx: 5, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0.02, A3: 0.2, D2: 1.68, E2: 1.68 }, "2 × (5 + 4) = 18", false],
  [{ size: "custom", pattern: "dual", pins: 8, npx: 2, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.9, A1: 0.02, A3: 0.2, D2: 0, E2: 0 }, "pins on the ends", false],
  [{ size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0.02, A3: 0.2, D2: 1.96, E2: 1.96, K: 0.05 }, "0.15 mm is needed (K)", false],
  [{ size: "qfn-16" }, "footprint has none", true],
];
for (const [paramsOf, words, dropEp] of qfnRefusals) {
  qfnPads = qfnFootprint(qfnSpec("qfn-16"), dropEp);
  const a = await host.run(qfnBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, qfnStub([]));
  const b = await host.run(qfnExe, { params: paramsOf, context: { units: "mm" } }, qfnStub([]));
  check(`${words}: refused in one sentence, the same under both`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words) && !/panicked|unwrap/.test(String(a.reason)), { lust: a.reason, rustc: b.reason });
}

const lustBin = findLust();
const lustVersion = lustBin ? spawnSync(lustBin, ["--version"], { encoding: "utf8" }) : { status: 1, stdout: "", stderr: "no lust" };
const rustcVersion = spawnSync("rustc", ["--version"], { encoding: "utf8" });
check("lust is 0.4.2 and rustc is 1.88.0", lustVersion.status === 0 && /0\.4\.2/.test(`${lustVersion.stdout}${lustVersion.stderr}`) && rustcVersion.status === 0 && /1\.88\.0/.test(rustcVersion.stdout), { lust: `${lustVersion.stdout}${lustVersion.stderr}`, rustc: rustcVersion.stdout });

qfnPads = qfnFootprint(qfnSpec("qfn-16"));
const flushParams = { size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0, A3: 0.2, D2: 1.68, E2: 1.68 };
const flushLust: string[] = [];
const flushRust: string[] = [];
const flushA = await host.run(qfnBuilt.exe!, { params: flushParams, context: { units: "mm" } }, qfnStub(flushLust));
const flushB = await host.run(qfnExe, { params: flushParams, context: { units: "mm" } }, qfnStub(flushRust));
const flushMetrics = flushA.done?.metrics as Record<string, unknown> | undefined;
type FlushCall = [string, { op?: { kind?: string }; ops?: { kind?: string; op?: string; dz?: number; corner?: number[] }[]; z?: number }];
const flushCalls = flushLust.map((line) => JSON.parse(line) as FlushCall);
const setOrigin = flushCalls.some(([tool, args]) => tool === "model_apply" && args.op?.kind === "setOrigin");
const dotSeatZ = 0.85 - 0.01;
const dotCut = flushCalls.some(([tool, args]) => tool === "model_apply_batch" && (args.ops ?? []).some((op) => op.kind === "boolean" && op.op === "cut" && Array.isArray(op.corner) && Math.abs(op.corner[2]! - dotSeatZ) < 1e-6 && typeof op.dz === "number" && Math.abs(op.dz - 0.06) < 1e-6));
const dotSeat = flushCalls.some(([tool, args]) => tool === "model_place" && typeof args.z === "number" && Math.abs(args.z - dotSeatZ) < 1e-6);
const flushWantCalls = 6 + 2 * 16 + 2;
check(
  "A1 0 builds a flush body, and lust 0.4.2 and rustc 1.88.0 agree",
  flushA.ok && flushB.ok && JSON.stringify(flushLust) === JSON.stringify(flushRust) && flushLust.length === flushWantCalls && flushMetrics?.A1 === 0 && flushMetrics?.A === 0.85 && !setOrigin && dotCut && dotSeat,
  { lust: flushA.reason ?? flushA.stderr, rustc: flushB.reason ?? flushB.stderr, calls: flushLust.length, want: flushWantCalls, setOrigin, dotCut, dotSeat, metrics: flushMetrics },
);
{
  const flushRows = replyParams(flushA);
  const typedNames = ["D", "E", "e", "b", "L", "A", "A1", "A3", "D2", "E2"] as const;
  const namedA = await host.run(qfnBuilt.exe!, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub([]));
  const namedB = await host.run(qfnExe, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub([]));
  const namedRows = replyParams(namedA);
  check(
    "kicad-qfn-dfn: qfn-16 keeps the QFN-16 citations and tolerances",
    namedA.ok && namedB.ok && sameParams(namedA, namedB) && isCited(replyRow(namedRows, "D"), 3, "Microchip C04-142A") && isCited(replyRow(namedRows, "L"), 0.4, "TI RGT0016C") && isCited(replyRow(namedRows, "b"), 0.25, "Microchip C04-142A") && isCited(replyRow(namedRows, "D2"), 1.68, "TI RGT0016C") && replyRow(namedRows, "K")?.estimated === true && replyRow(namedRows, "K")?.source === undefined,
    { named: namedRows, reason: namedA.reason },
  );
  check(
    "kicad-qfn-dfn: size custom reports the typed dimensions as typed, with no tolerance or default-row citation",
    flushA.ok && flushB.ok && sameParams(flushA, flushB) && typedNames.every((name) => isTyped(replyRow(flushRows, name), Number(flushParams[name]))) && !String(replyRow(flushRows, "D")?.source).includes("Microchip") && !String(replyRow(flushRows, "L")?.source).includes("TI RGT0016C") && replyRow(flushRows, "K")?.estimated === true && replyRow(flushRows, "pullback")?.estimated === true && replyRow(flushRows, "overhang")?.source === undefined,
    { custom: flushRows, reason: flushA.reason },
  );
}

/** A plated hole the host would read from a `.kicad_mod`: centre, drill and a box, in the model frame. */
function holePad(number: string, x: number, y: number, size = 0.2) {
  const h = size / 2;
  return {
    number, type: "thru_hole", shape: "circle", at: [x, y], fp: [x, -y], size: [size, size], angle: 0,
    corners: [[x - h, y + h], [x + h, y + h], [x + h, y - h], [x - h, y - h]],
    radius: h, drill: size / 2, hole: [x, y],
  };
}

// Five vias numbered 17. Four sit outside the 1.68 mm exposed pad; they share its number, so they are thermal vias.
const qfnViaAt: [number, number][] = [[0, 0], [0.95, 0], [-0.95, 0], [0, 0.95], [0, -0.95]];
qfnPads = qfnFootprint(qfnSpec("qfn-16"));
qfnPads.pads.push(...qfnViaAt.map(([x, y]) => holePad("17", x, y)));
const qfnViaLust: string[] = [];
const qfnViaRust: string[] = [];
const qfnViaA = await host.run(qfnBuilt.exe!, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub(qfnViaLust));
const qfnViaB = await host.run(qfnExe, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub(qfnViaRust));
const qfnViaCalls = qfnCalls(qfnSpec("qfn-16"));
check("qfn-16 with five exposed-pad thermal vias numbered 17 builds, lust and rustc agree", qfnViaA.ok && qfnViaB.ok && JSON.stringify(qfnViaLust) === JSON.stringify(qfnViaRust) && qfnViaLust.length === qfnViaCalls && (qfnViaA.done?.metrics as { parts?: number; pins?: number } | undefined)?.parts === 19 && (qfnViaA.done?.metrics as { pins?: number } | undefined)?.pins === 16, { lust: qfnViaA.reason ?? qfnViaA.stderr, rustc: qfnViaB.reason ?? qfnViaB.stderr, calls: qfnViaLust.length, want: qfnViaCalls });

qfnPads = qfnFootprint(qfnSpec("qfn-16"));
qfnPads.pads.push(holePad("18", 0.3, 0.3));
const qfnHoleA = await host.run(qfnBuilt.exe!, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub([]));
const qfnHoleB = await host.run(qfnExe, { params: { size: "qfn-16" }, context: { units: "mm" } }, qfnStub([]));
const qfnHoleWords = "qfn-16.kicad_mod pad 18 is a plated hole; this family is surface-mount.";
check("qfn-16 refuses a plated hole numbered 18, the same sentence under both", !qfnHoleA.ok && !qfnHoleB.ok && qfnHoleA.reason === qfnHoleB.reason && qfnHoleA.reason === qfnHoleWords, { lust: qfnHoleA.reason, rustc: qfnHoleB.reason });

const soic = KICAD_SOURCES.find((row) => row.id === SOIC_TSOP)!;
const soicBuilt = await host.build(soic.id, soic.body, false);
check("kicad-soic-tsop: lust builds it (sandbox)", soicBuilt.ok, soicBuilt.diagnostics.length ? soicBuilt.diagnostics : soicBuilt.reason);
const soicRust = join(dir, "kicad_soic_tsop.rs");
writeFileSync(soicRust, soic.body);
const soicExe = join(dir, `kicad_soic_tsop${exe}`);
const soicRustc = spawnSync("rustc", ["--edition", "2024", "-O", soicRust, "--extern", `lime_recipe=${rlib}`, "-o", soicExe], { encoding: "utf8" });
check("kicad-soic-tsop: rustc builds it", soicRustc.status === 0, soicRustc.stderr);
if (!soicBuilt.ok || soicRustc.status !== 0 || !soicBuilt.exe) finish();

/** Pads on the lead tips, plus the exposed pad when the outline has one. `extraEp` puts a pad on a part that has none; `dropEp` leaves a part's pad off. Centres match the family's rows in Y; each pad is wide enough that the flat foot overlaps it. */
function soicFootprint(row: SoicSpec, opts: { extraEp?: boolean; dropEp?: boolean } = {}) {
  const n = row.pins / 2;
  const off = (i: number) => (i - 0.5 * (n - 1)) * row.pitch;
  const pads: { number: string; x: number; y: number; w: number; h: number }[] = [];
  for (let i = 0; i < n; i += 1) pads.push({ number: String(i + 1), x: -row.e / 2, y: -off(i), w: 2, h: 1.2 });
  for (let i = 0; i < n; i += 1) pads.push({ number: String(n + i + 1), x: row.e / 2, y: off(i), w: 2, h: 1.2 });
  if (!opts.dropEp && (opts.extraEp || (row.d2 > 0 && row.e2 > 0))) pads.push({ number: String(row.pins + 1), x: 0, y: 0, w: row.e2 > 0 ? row.e2 : 1, h: row.d2 > 0 ? row.d2 : 1 });
  const box = (pad: { number: string; x: number; y: number; w: number; h: number }) => ({
    number: pad.number, type: "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [pad.w, pad.h], angle: 0,
    corners: [[pad.x - pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y - pad.h / 2], [pad.x - pad.w / 2, pad.y - pad.h / 2]],
  });
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
/** mesh, footprint, the body (new, origin, and one pocket batch: the pin-1 seat, plus the exposed pad when there is one), three per lead (stock, profile, attach), two for an exposed pad, two for the pin-1 mark. */
function soicCalls(row: SoicSpec) {
  const ep = row.d2 > 0 && row.e2 > 0 ? 1 : 0;
  return 7 + 3 * row.pins + 2 * ep;
}
let soicPads = soicFootprint(soicSpec("soic-8"));
function soicStub(log: string[]) {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args]));
    if (site.tool === "footprint") return { ok: true, result: soicPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

const soicDescribed = await host.run(soicBuilt.exe, { describe: true, params: {}, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }));
const soicParams = (soicDescribed.described?.params ?? []).map(({ line: _line, ...param }) => param);
recorded[soic.id] = { sha256: sha(soic.body), params: soicParams };
if (!record) {
  const shipped = parsePlugin(SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${SOIC_TSOP}`))!);
  check("kicad-soic-tsop declares the parameters its header lists, before its first call", soicDescribed.ok && soicDescribed.described?.readObject === false && !("reason" in shipped) && JSON.stringify(shipped.header.params) === JSON.stringify(soicParams), { describe: soicParams, header: "reason" in shipped ? shipped.reason : shipped.header.params });
  const byName = Object.fromEntries(soicParams.map((param) => [String(param.name), param]));
  const num = (name: string) => byName[name] as { kind?: string; default?: number; source?: string; tolerance?: number[]; estimated?: boolean; help?: string; min?: number };
  const has = (value: string | undefined, token: string) => value?.includes(token) === true;
  check("D, E and E1 cite the SOIC-8 nominals", num("D").default === 4.9 && num("E").default === 6 && num("E1").default === 3.9 && has(num("D").source, "Microchip C04-00057-SN") && has(num("E").source, "TI D0008A") && JSON.stringify(num("D").tolerance) === JSON.stringify([-0.1, 0.1]) && JSON.stringify(num("E").tolerance) === JSON.stringify([-0.2, 0.2]));
  check("L is the midpoint 0.835 and b and c are the printed midpoints", num("L").default === 0.835 && has(num("L").source, "mid of 0.40–1.27") && num("b").default === 0.41 && num("c").default === 0.21 && JSON.stringify(num("c").tolerance) === JSON.stringify([-0.04, 0.04]));
  check("A1 is the midpoint 0.175, and A2 and A are estimated under the 1.75 maximum", num("A1").default === 0.175 && has(num("A1").source, "mid of 0.10–0.25") && num("A2").estimated === true && num("A2").default === 1.4 && num("A2").source === undefined && num("A").estimated === true && num("A").default === 1.575 && has(num("A").help, "1.75"));
  check("R, R1 and z_exit are estimated, and z_exit is A1 + A2/2", num("R").estimated === true && num("R").default === 0.1 && num("R1").estimated === true && num("R1").default === 0.1 && num("z_exit").estimated === true && num("z_exit").default === 0.875 && num("z_exit").source === undefined && has(num("z_exit").help, "A1 + A2/2"));
  check("D2 and E2 default to no exposed pad and are estimated", num("D2").default === 0 && num("E2").default === 0 && num("D2").estimated === true && num("E2").estimated === true && has(num("D2").help, "no exposed pad"));
  const numbers = soicParams.filter((param) => param.kind === "number");
  check("every gull-wing number is sourced with a tolerance, or estimated, and never both", numbers.every((param) => {
    const sourced = typeof param.source === "string" && Array.isArray(param.tolerance);
    const estimated = param.estimated === true && param.source === undefined && param.tolerance === undefined;
    return sourced !== estimated && (sourced || estimated);
  }), numbers);
  check("size defaults to soic-8, the foot is measured at the gauge, and plating is tin", byName.size?.default === "soic-8" && byName.l_ref?.default === "gauge" && byName.pins?.default === 8 && byName.plating?.default === "tin");
}

for (const row of SOIC_SPECS) {
  soicPads = soicFootprint(row);
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const paramsOf = { size: row.size };
  const a = await host.run(soicBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, soicStub(viaLust));
  const b = await host.run(soicExe, { params: paramsOf, context: { units: "mm" } }, soicStub(viaRustc));
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const ep = row.d2 > 0 ? 1 : 0;
  const parts = row.pins + 2 + ep;
  const calls = soicCalls(row);
  check(`${row.size}: done, ${calls} calls, ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && viaLust.length === calls && metrics?.family === "soic_tsop" && metrics?.pins === row.pins && metrics?.parts === parts && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.E1), row.e1) && near(Number(metrics?.e), row.pitch) && near(Number(metrics?.b), row.b) && near(Number(metrics?.c), row.c) && near(Number(metrics?.L), row.l) && near(Number(metrics?.A), row.a) && near(Number(metrics?.A1), row.a1) && near(Number(metrics?.A2), row.a2) && near(Number(metrics?.z_exit), row.a1 + row.a2 / 2) && near(Number(metrics?.R), 0.1) && near(Number(metrics?.R1), 0.1) && near(Number(metrics?.D2), row.d2) && near(Number(metrics?.E2), row.e2) && metrics?.l_ref === "gauge" && metrics?.dims === row.flag && metrics?.source === row.note, { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, calls: viaLust.length, want: calls, metrics });
  checkNamed(a, b, metrics);
  console.log(`calls ${row.size}: ${viaLust.length}`);
}

soicPads = soicFootprint(soicSpec("soic-8"));
const soicGoldLust: string[] = [];
const soicGoldRust: string[] = [];
const soicGoldA = await host.run(soicBuilt.exe!, { params: { plating: "gold" }, context: { units: "mm" } }, soicStub(soicGoldLust));
const soicGoldB = await host.run(soicExe, { params: { plating: "gold" }, context: { units: "mm" } }, soicStub(soicGoldRust));
check("gull-wing gold plating is the lead-gold colour, and the two builds agree", soicGoldA.ok && soicGoldB.ok && JSON.stringify(soicGoldLust) === JSON.stringify(soicGoldRust) && soicGoldLust.some((line) => line.includes("#d4af37")) && (soicGoldA.done?.metrics as { plating?: string } | undefined)?.plating === "gold", { lust: soicGoldA.reason, rustc: soicGoldB.reason });

{
  soicPads = soicFootprint(soicSpec("soic-8"));
  const namedA = await host.run(soicBuilt.exe!, { params: { size: "soic-8" }, context: { units: "mm" } }, soicStub([]));
  const namedB = await host.run(soicExe, { params: { size: "soic-8" }, context: { units: "mm" } }, soicStub([]));
  const namedRows = replyParams(namedA);
  // HTSSOP-16's outline, typed as custom: b is 0.245, which is not SOIC-8's 0.41, so it must not wear SOIC-8's citation.
  soicPads = soicFootprint(soicSpec("htssop-16"));
  const custom = { size: "custom", pins: 16, D: 5, E: 6.4, E1: 4.4, e: 0.65, b: 0.245, c: 0.15, L: 0.625, A1: 0.1, A2: 1, A: 1.1, D2: 3, E2: 3 };
  const customA = await host.run(soicBuilt.exe!, { params: custom, context: { units: "mm" } }, soicStub([]));
  const customB = await host.run(soicExe, { params: custom, context: { units: "mm" } }, soicStub([]));
  const customRows = replyParams(customA);
  const typedNames = ["D", "E", "E1", "e", "b", "c", "L", "A1", "A2", "A", "D2", "E2"] as const;
  check(
    "kicad-soic-tsop: soic-8 keeps the SOIC-8 citations and tolerances",
    namedA.ok && namedB.ok && sameParams(namedA, namedB) && isCited(replyRow(namedRows, "b"), 0.41, "Microchip C04-00057-SN") && isCited(replyRow(namedRows, "D"), 4.9, "Microchip C04-00057-SN") && isCited(replyRow(namedRows, "L"), 0.835, "0.40–1.27") && replyRow(namedRows, "A2")?.estimated === true && replyRow(namedRows, "A2")?.source === undefined && replyRow(namedRows, "R")?.estimated === true,
    { named: namedRows, reason: namedA.reason },
  );
  check(
    "kicad-soic-tsop: a custom build reports typed b = 0.245 as typed, not SOIC-8's citation",
    customA.ok && customB.ok && sameParams(customA, customB) && typedNames.every((name) => isTyped(replyRow(customRows, name), Number(custom[name]))) && replyRow(customRows, "b")?.source === "typed" && !String(replyRow(customRows, "b")?.source).includes("C04-00057-SN") && replyRow(customRows, "b")?.tolerance === undefined && replyRow(customRows, "R")?.estimated === true && replyRow(customRows, "R1")?.source === undefined && near(Number((customA.done?.metrics as { b?: number } | undefined)?.b), 0.245),
    { custom: customRows, reason: customA.reason ?? customA.stderr, metrics: customA.done?.metrics },
  );
}

const soicRefusals: [Record<string, unknown>, string, { extraEp?: boolean; dropEp?: boolean }, string][] = [
  [{ size: "custom", pins: 9 }, "odd pin count", {}, "soic-8"],
  [{ size: "custom", pins: 8, D: 2.5, e: 1.27, b: 0.41 }, "at least 0.1 mm", {}, "soic-8"],
  [{ size: "custom", A: 2 }, "is not A1 + A2", {}, "soic-8"],
  [{ size: "custom", L: 0.2 }, "leaves no flat foot", {}, "soic-8"],
  [{ size: "custom", D2: 4.85, E2: 3.85 }, "leaves under 0.05 mm", {}, "soic-8"],
  [{ size: "custom", D2: 1, E2: 0 }, "Set both D2 and E2", {}, "soic-8"],
  [{ size: "soic-8" }, "but D2 is 0", { extraEp: true }, "soic-8"],
  [{ size: "htssop-16" }, "footprint has none", { dropEp: true }, "htssop-16"],
];
for (const [paramsOf, words, opts, outline] of soicRefusals) {
  soicPads = soicFootprint(soicSpec(outline), opts);
  const a = await host.run(soicBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, soicStub([]));
  const b = await host.run(soicExe, { params: paramsOf, context: { units: "mm" } }, soicStub([]));
  check(`${words}: refused in one sentence, the same under both`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words) && !/panicked|unwrap/.test(String(a.reason)), { lust: a.reason, rustc: b.reason });
}

const htssop = soicSpec("htssop-16");
const htssopViaAt: [number, number][] = [[0, 0], [-1.12, -2.4], [1.12, -2.4], [-1.12, 2.4], [1.12, 2.4]];
soicPads = soicFootprint(htssop);
soicPads.pads.push(...htssopViaAt.map(([x, y]) => holePad("17", x, y, 0.5)));
const htssopLust: string[] = [];
const htssopRust: string[] = [];
const htssopA = await host.run(soicBuilt.exe!, { params: { size: "htssop-16" }, context: { units: "mm" } }, soicStub(htssopLust));
const htssopB = await host.run(soicExe, { params: { size: "htssop-16" }, context: { units: "mm" } }, soicStub(htssopRust));
const htssopCalls = soicCalls(htssop);
check("htssop-16 with exposed-pad thermal vias numbered 17 builds, lust and rustc agree", htssopA.ok && htssopB.ok && JSON.stringify(htssopLust) === JSON.stringify(htssopRust) && htssopLust.length === htssopCalls && (htssopA.done?.metrics as { parts?: number } | undefined)?.parts === htssop.pins + 3, { lust: htssopA.reason ?? htssopA.stderr, rustc: htssopB.reason ?? htssopB.stderr, calls: htssopLust.length, want: htssopCalls });

const sot = KICAD_SOURCES.find((row) => row.id === SOT23)!;
const sotBuilt = await host.build(sot.id, sot.body, false);
check("kicad-sot23: lust builds it (sandbox)", sotBuilt.ok, sotBuilt.diagnostics.length ? sotBuilt.diagnostics : sotBuilt.reason);
const sotRust = join(dir, "kicad_sot23.rs");
writeFileSync(sotRust, sot.body);
const sotExe = join(dir, `kicad_sot23${exe}`);
const sotRustc = spawnSync("rustc", ["--edition", "2024", "-O", sotRust, "--extern", `lime_recipe=${rlib}`, "-o", sotExe], { encoding: "utf8" });
check("kicad-sot23: rustc builds it", sotRustc.status === 0, sotRustc.stderr);
if (!sotBuilt.ok || sotRustc.status !== 0 || !sotBuilt.exe) finish();

/**
 * Pads in the variant's own order. `swap45` exchanges pins 4 and 5, the MO-178 mistake.
 * `inset` pulls each land in from ±E/2 (0 is the lead tip). `nudge` shifts every land in x.
 */
function sotFootprint(row: SotSpec, swap45 = false, inset = 0, nudge = 0) {
  const land = row.e / 2 - inset;
  const offset = (i: number) => (i - 1) * row.pitch;
  const all: { number: string; x: number; y: number }[] = [];
  for (let i = 0; i < 3; i += 1) all.push({ number: String(i + 1), x: -land + nudge, y: -offset(i) });
  for (let i = 0; i < 3; i += 1) all.push({ number: String(3 + i + 1), x: land + nudge, y: offset(i) });
  const pick = row.variant === 3 ? [0, 2, 4] : row.variant === 5 ? [0, 1, 2, 3, 5] : [0, 1, 2, 3, 4, 5];
  const pads = pick.map((index, n) => ({ ...all[index]!, number: String(n + 1) }));
  if (swap45) {
    for (const pad of pads) {
      if (pad.number === "4") pad.number = "5";
      else if (pad.number === "5") pad.number = "4";
    }
  }
  const box = (pad: { number: string; x: number; y: number }) => {
    const w = 1.2;
    const h = 0.6;
    return {
      number: pad.number, type: "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [w, h], angle: 0,
      corners: [[pad.x - w / 2, pad.y + h / 2], [pad.x + w / 2, pad.y + h / 2], [pad.x + w / 2, pad.y - h / 2], [pad.x - w / 2, pad.y - h / 2]],
    };
  };
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
/** mesh, footprint, the body (new, origin, and one pocket batch for the pin-1 seat), three per lead (stock, profile, attach), two for the pin-1 mark. */
function sotCalls(row: SotSpec) {
  return 7 + 3 * row.variant;
}
let sotPads = sotFootprint(sotSpec("sot-23-5"));
function sotStub(log: string[]) {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args]));
    if (site.tool === "footprint") return { ok: true, result: sotPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

const sotDescribed = await host.run(sotBuilt.exe, { describe: true, params: {}, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }));
const sotParams = (sotDescribed.described?.params ?? []).map(({ line: _line, ...param }) => param);
recorded[sot.id] = { sha256: sha(sot.body), params: sotParams };
if (!record) {
  const shipped = parsePlugin(SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${SOT23}`))!);
  check("kicad-sot23 declares the parameters its header lists, before its first call", sotDescribed.ok && sotDescribed.described?.readObject === false && !("reason" in shipped) && JSON.stringify(shipped.header.params) === JSON.stringify(sotParams), { describe: sotParams, header: "reason" in shipped ? shipped.reason : shipped.header.params });
  const byName = Object.fromEntries(sotParams.map((param) => [String(param.name), param]));
  const num = (name: string) => byName[name] as { kind?: string; default?: number; source?: string; tolerance?: number[]; estimated?: boolean; help?: string; min?: number };
  const has = (value: string | undefined, token: string) => value?.includes(token) === true;
  check("D, E and E1 cite the SOT-23-5 midpoints", num("D").default === 2.9 && num("E").default === 2.8 && num("E1").default === 1.6 && has(num("D").source, "TI DBV0005A") && has(num("E").source, "2.6–3.0") && JSON.stringify(num("D").tolerance) === JSON.stringify([-0.15, 0.15]) && JSON.stringify(num("E").tolerance) === JSON.stringify([-0.2, 0.2]));
  check("L is the midpoint 0.45 and b and c are the printed midpoints", num("L").default === 0.45 && has(num("L").source, "mid of 0.3–0.6") && num("b").default === 0.4 && num("c").default === 0.15 && JSON.stringify(num("c").tolerance) === JSON.stringify([-0.07, 0.07]));
  check("A1 is the midpoint 0.075, A is the midpoint 1.175, and A2 is the estimated split", num("A1").default === 0.075 && has(num("A1").source, "mid of 0.00–0.15") && num("A").default === 1.175 && has(num("A").source, "0.90–1.45") && num("A2").estimated === true && num("A2").default === 1.1 && num("A2").source === undefined && has(num("A2").help, "1.175"));
  check("R and R1 are the estimated 0.06 mm bends, not 0.10, and the shoulder is not shortened", num("R").estimated === true && num("R").default === SOT_BEND && num("R").source === undefined && num("R1").estimated === true && num("R1").default === SOT_BEND && has(num("R").help, "0.06") && has(num("R").help, "0.10") && has(num("R").help, "not shortened") && has(num("R").help, "gauge plane") && has(num("R").help, "land-pattern corner"));
  const numbers = sotParams.filter((param) => param.kind === "number");
  check("every SOT-23 number is sourced with a tolerance, or estimated, and never both", numbers.every((param) => {
    const sourced = typeof param.source === "string" && Array.isArray(param.tolerance);
    const estimated = param.estimated === true && param.source === undefined && param.tolerance === undefined;
    return sourced !== estimated && (sourced || estimated);
  }), numbers);
  check("size defaults to sot-23-5, the foot is measured at the gauge, and the variant is 5", byName.size?.default === "sot-23-5" && byName.l_ref?.default === "gauge" && byName.variant?.default === 5 && byName.plating?.default === "tin" && Array.isArray(byName.l_ref?.options) && (byName.l_ref?.options as string[]).join() === "gauge,tip");
}

for (const row of SOT_SPECS) {
  sotPads = sotFootprint(row);
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const paramsOf = { size: row.size };
  const a = await host.run(sotBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, sotStub(viaLust));
  const b = await host.run(sotExe, { params: paramsOf, context: { units: "mm" } }, sotStub(viaRustc));
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.variant + 2;
  const calls = sotCalls(row);
  check(`${row.size}: done, ${calls} calls, ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && viaLust.length === calls && metrics?.family === "sot23" && metrics?.variant === row.variant && metrics?.pins === row.variant && metrics?.parts === parts && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.E1), row.e1) && near(Number(metrics?.e), row.pitch) && near(Number(metrics?.b), row.b) && near(Number(metrics?.c), row.c) && near(Number(metrics?.L), row.l) && near(Number(metrics?.A), row.a) && near(Number(metrics?.A1), row.a1) && near(Number(metrics?.A2), row.a2) && near(Number(metrics?.z_exit), row.a1 + row.a2 / 2) && near(Number(metrics?.R), SOT_BEND) && near(Number(metrics?.R1), SOT_BEND) && metrics?.l_ref === "gauge" && metrics?.dims === row.flag && metrics?.source === row.note, { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, calls: viaLust.length, want: calls, metrics });
  checkNamed(a, b, metrics);
  console.log(`calls ${row.size}: ${viaLust.length}`);
}

sotPads = sotFootprint(sotSpec("sot-23-5"));
const sotGoldLust: string[] = [];
const sotGoldRust: string[] = [];
const sotGoldA = await host.run(sotBuilt.exe!, { params: { plating: "gold" }, context: { units: "mm" } }, sotStub(sotGoldLust));
const sotGoldB = await host.run(sotExe, { params: { plating: "gold" }, context: { units: "mm" } }, sotStub(sotGoldRust));
check("SOT-23 gold plating is the lead-gold colour, and the two builds agree", sotGoldA.ok && sotGoldB.ok && JSON.stringify(sotGoldLust) === JSON.stringify(sotGoldRust) && sotGoldLust.some((line) => line.includes("#d4af37")) && (sotGoldA.done?.metrics as { plating?: string } | undefined)?.plating === "gold", { lust: sotGoldA.reason, rustc: sotGoldB.reason });

const sotCustomLust: string[] = [];
const sotCustomRust: string[] = [];
const sotCustomA = await host.run(sotBuilt.exe!, { params: { size: "custom", variant: 5 }, context: { units: "mm" } }, sotStub(sotCustomLust));
const sotCustomB = await host.run(sotExe, { params: { size: "custom", variant: 5 }, context: { units: "mm" } }, sotStub(sotCustomRust));
check("SOT-23 custom keeps the typed numbers and says custom", sotCustomA.ok && sotCustomB.ok && JSON.stringify(sotCustomLust) === JSON.stringify(sotCustomRust) && (sotCustomA.done?.metrics as { dims?: string; variant?: number } | undefined)?.dims === "custom" && (sotCustomA.done?.metrics as { variant?: number } | undefined)?.variant === 5, { lust: sotCustomA.reason, rustc: sotCustomB.reason });

{
  sotPads = sotFootprint(sotSpec("sot-23-5"));
  const namedA = await host.run(sotBuilt.exe!, { params: { size: "sot-23-5" }, context: { units: "mm" } }, sotStub([]));
  const namedB = await host.run(sotExe, { params: { size: "sot-23-5" }, context: { units: "mm" } }, sotStub([]));
  const namedRows = replyParams(namedA);
  const custom = { size: "custom", variant: 5, b: 0.375, D: 2.9, E: 2.8, E1: 1.6, e: 0.95, c: 0.15, L: 0.45, A1: 0.075, A: 1.175 };
  const customA = await host.run(sotBuilt.exe!, { params: custom, context: { units: "mm" } }, sotStub([]));
  const customB = await host.run(sotExe, { params: custom, context: { units: "mm" } }, sotStub([]));
  const customRows = replyParams(customA);
  const typedNames = ["b", "D", "E", "E1", "e", "c", "L", "A1", "A"] as const;
  check(
    "kicad-sot23: sot-23-5 keeps the SOT-23-5 citations and tolerances",
    namedA.ok && namedB.ok && sameParams(namedA, namedB) && isCited(replyRow(namedRows, "b"), 0.4, "TI DBV0005A") && isCited(replyRow(namedRows, "D"), 2.9, "2.75–3.05") && isCited(replyRow(namedRows, "L"), 0.45, "0.3–0.6") && replyRow(namedRows, "A2")?.estimated === true && replyRow(namedRows, "A2")?.source === undefined,
    { named: namedRows, reason: namedA.reason },
  );
  check(
    "kicad-sot23: size custom reports the typed dimensions as typed, with no tolerance or default-row citation",
    customA.ok && customB.ok && sameParams(customA, customB) && typedNames.every((name) => isTyped(replyRow(customRows, name), Number(custom[name]))) && !String(replyRow(customRows, "b")?.source).includes("TI DBV0005A") && replyRow(customRows, "A2")?.estimated === true && replyRow(customRows, "R")?.source === undefined,
    { custom: customRows, reason: customA.reason ?? customA.stderr },
  );
}

const sotRefusals: [Record<string, unknown>, string, string, boolean][] = [
  [{ size: "custom", variant: 4 }, "is not a SOT-23 variant", "sot-23-5", false],
  [{ size: "custom", D: 2 }, "at least 0.1 mm", "sot-23-5", false],
  [{ size: "custom", A: 2 }, "is not A1 + A2", "sot-23-5", false],
  [{ size: "custom", L: 0.2 }, "leaves no flat foot", "sot-23-5", false],
  [{ size: "sot-23-5" }, "SOT-23-5 pad 4 is at the top right; SOT-23-5 has pin 4 at the bottom right (MO-178). Check the variant.", "sot-23-5", true],
];
for (const [paramsOf, words, outline, swap45] of sotRefusals) {
  sotPads = sotFootprint(sotSpec(outline), swap45);
  const a = await host.run(sotBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, sotStub([]));
  const b = await host.run(sotExe, { params: paramsOf, context: { units: "mm" } }, sotStub([]));
  check(`${words}: refused in one sentence, the same under both`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words) && !/panicked|unwrap/.test(String(a.reason)), { lust: a.reason, rustc: b.reason });
}

const r4 = "The pads are centred at (0.05, 0.00) in the footprint; this family puts the body centre on the anchor (R4). Use a footprint whose anchor is the body centre.";
for (const size of ["sot-23-5", "sot-23-3"]) {
  const row = sotSpec(size);
  sotPads = sotFootprint(row, false, 0.3, 0);
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const builtA = await host.run(sotBuilt.exe!, { params: { size }, context: { units: "mm" } }, sotStub(viaLust));
  const builtB = await host.run(sotExe, { params: { size }, context: { units: "mm" } }, sotStub(viaRustc));
  check(`${size} lands 0.3 mm in from the tips centre at (0, 0) and build, lust and rustc agree`, builtA.ok && builtB.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && viaLust.length === sotCalls(row) && (builtA.done?.metrics as { variant?: number } | undefined)?.variant === row.variant, { lust: builtA.reason ?? builtA.stderr, rustc: builtB.reason ?? builtB.stderr, calls: viaLust.length });
  sotPads = sotFootprint(row, false, 0.3, 0.05);
  const shiftA = await host.run(sotBuilt.exe!, { params: { size }, context: { units: "mm" } }, sotStub([]));
  const shiftB = await host.run(sotExe, { params: { size }, context: { units: "mm" } }, sotStub([]));
  check(`${size} lands shifted 0.05 mm are refused with the R4 sentence, the same under both`, !shiftA.ok && !shiftB.ok && shiftA.reason === shiftB.reason && shiftA.reason === r4, { lust: shiftA.reason, rustc: shiftB.reason });
}

const qfp = KICAD_SOURCES.find((row) => row.id === QFP)!;
const qfpBuilt = await host.build(qfp.id, qfp.body, false);
check("kicad-qfp: lust builds it (sandbox)", qfpBuilt.ok, qfpBuilt.diagnostics.length ? qfpBuilt.diagnostics : qfpBuilt.reason);
const qfpRust = join(dir, "kicad_qfp.rs");
writeFileSync(qfpRust, qfp.body);
const qfpExe = join(dir, `kicad_qfp${exe}`);
const qfpRustc = spawnSync("rustc", ["--edition", "2024", "-O", qfpRust, "--extern", `lime_recipe=${rlib}`, "-o", qfpExe], { encoding: "utf8" });
check("kicad-qfp: rustc builds it", qfpRustc.status === 0, qfpRustc.stderr);
if (!qfpBuilt.ok || qfpRustc.status !== 0 || !qfpBuilt.exe) finish();

/** Pads on the lead tips, plus the exposed pad when asked. Centres match the family's sites along each side; each pad is wide enough that the flat foot overlaps it. */
function qfpFootprint(row: QfpSpec, opts: { extraEp?: boolean; dropEp?: boolean; d2?: number; e2?: number; hole?: boolean } = {}) {
  const per = row.pins / 4;
  const off = (i: number) => (i - 0.5 * (per - 1)) * row.pitch;
  const pads: { number: string; x: number; y: number; w: number; h: number; type?: string }[] = [];
  const push = (x: number, y: number, w: number, h: number) => pads.push({ number: String(pads.length + 1), x, y, w, h });
  for (let i = 0; i < per; i += 1) push(-row.e / 2, -off(i), 2, 1.2);
  for (let i = 0; i < per; i += 1) push(off(i), -row.d / 2, 1.2, 2);
  for (let i = 0; i < per; i += 1) push(row.e / 2, off(i), 2, 1.2);
  for (let i = 0; i < per; i += 1) push(-off(i), row.d / 2, 1.2, 2);
  const epW = opts.e2 ?? (row.e2 > 0 ? row.e2 : 1);
  const epH = opts.d2 ?? (row.d2 > 0 ? row.d2 : 1);
  if (!opts.dropEp && (opts.extraEp || (row.d2 > 0 && row.e2 > 0) || (opts.d2 && opts.e2))) pads.push({ number: String(row.pins + 1), x: 0, y: 0, w: epW, h: epH });
  if (opts.hole && pads[0]) pads[0].type = "thru_hole";
  const box = (pad: { number: string; x: number; y: number; w: number; h: number; type?: string }) => ({
    number: pad.number, type: pad.type ?? "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [pad.w, pad.h], angle: 0,
    corners: [[pad.x - pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y - pad.h / 2], [pad.x - pad.w / 2, pad.y - pad.h / 2]],
  });
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
/** mesh, footprint, the body (new, origin, and one pocket batch: the pin-1 seat, plus the exposed pad when there is one), three per lead (stock, profile, attach), two for an exposed pad, two for the pin-1 mark. */
function qfpCalls(row: QfpSpec, ep = row.d2 > 0 && row.e2 > 0) {
  return 7 + 3 * row.pins + (ep ? 2 : 0);
}
let qfpPads = qfpFootprint(qfpSpec("lqfp-64"));
function qfpStub(log: string[]) {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args]));
    if (site.tool === "footprint") return { ok: true, result: qfpPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

const qfpDescribed = await host.run(qfpBuilt.exe, { describe: true, params: {}, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }));
const qfpParams = (qfpDescribed.described?.params ?? []).map(({ line: _line, ...param }) => param);
recorded[qfp.id] = { sha256: sha(qfp.body), params: qfpParams };
if (!record) {
  const shipped = parsePlugin(SHIPPED_PLUGINS.find((text) => text.includes(`plugin: ${QFP}`))!);
  check("kicad-qfp declares the parameters its header lists, before its first call", qfpDescribed.ok && qfpDescribed.described?.readObject === false && !("reason" in shipped) && JSON.stringify(shipped.header.params) === JSON.stringify(qfpParams), { describe: qfpParams, header: "reason" in shipped ? shipped.reason : shipped.header.params });
  const byName = Object.fromEntries(qfpParams.map((param) => [String(param.name), param]));
  const num = (name: string) => byName[name] as { kind?: string; default?: number; source?: string; tolerance?: number[]; estimated?: boolean; help?: string };
  const has = (value: string | undefined, token: string) => value?.includes(token) === true;
  check("D, E, D1 and E1 cite the LQFP-64 nominals", num("D").default === 12 && num("E").default === 12 && num("D1").default === 10 && num("E1").default === 10 && has(num("D").source, "Renesas Q64.10x10A") && has(num("E").source, "ADI ST-64-2") && JSON.stringify(num("D").tolerance) === JSON.stringify([-0.2, 0.2]) && JSON.stringify(num("D1").tolerance) === JSON.stringify([-0.2, 0.2]));
  check("L is the printed 0.60 and b is the printed 0.22", num("L").default === 0.6 && has(num("L").source, "Renesas Q64.10x10A") && JSON.stringify(num("L").tolerance) === JSON.stringify([-0.15, 0.15]) && num("b").default === 0.22 && JSON.stringify(num("b").tolerance) === JSON.stringify([-0.05, 0.05]));
  check("A1 is the midpoint 0.10, A2 is the printed 1.40, and A is estimated at 1.50", num("A1").default === 0.1 && has(num("A1").source, "mid of 0.05–0.15") && num("A2").default === 1.4 && has(num("A2").source, "Renesas Q64.10x10A") && num("A2").estimated !== true && num("A").estimated === true && num("A").default === 1.5 && num("A").source === undefined && has(num("A").help, "1.60"));
  check("c, R, R1, z_exit and the pin-1 dot are estimated", num("c").estimated === true && num("c").default === 0.127 && num("c").source === undefined && has(num("c").help, "5 mil") && num("R").estimated === true && num("R").default === 0.08 && num("R1").estimated === true && num("R1").default === 0.08 && num("z_exit").estimated === true && num("z_exit").default === 0.8 && num("mark_dia").estimated === true && num("mark_dia").default === 0 && num("mark_inset").estimated === true && num("mark_inset").default === 0);
  check("D2 and E2 default to no exposed pad and are estimated", num("D2").default === 0 && num("E2").default === 0 && num("D2").estimated === true && num("E2").estimated === true && has(num("D2").help, "no exposed pad"));
  const numbers = qfpParams.filter((param) => param.kind === "number");
  check("every LQFP number is sourced with a tolerance, or estimated, and never both", numbers.every((param) => {
    const sourced = typeof param.source === "string" && Array.isArray(param.tolerance);
    const estimated = param.estimated === true && param.source === undefined && param.tolerance === undefined;
    return sourced !== estimated && (sourced || estimated);
  }), numbers);
  check("size defaults to lqfp-64, the foot is measured at the gauge, and plating is tin", byName.size?.default === "lqfp-64" && byName.l_ref?.default === "gauge" && byName.pins?.default === 64 && byName.npx?.default === 16 && byName.npy?.default === 16 && byName.plating?.default === "tin");
}

for (const row of QFP_SPECS) {
  qfpPads = qfpFootprint(row);
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const paramsOf = { size: row.size };
  const a = await host.run(qfpBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, qfpStub(viaLust));
  const b = await host.run(qfpExe, { params: paramsOf, context: { units: "mm" } }, qfpStub(viaRustc));
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 2;
  const calls = qfpCalls(row);
  check(`${row.size}: done, ${calls} calls, ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(viaLust) === JSON.stringify(viaRustc) && viaLust.length === calls && metrics?.family === "qfp" && metrics?.pins === row.pins && metrics?.parts === parts && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.D1), row.d1) && near(Number(metrics?.E1), row.e1) && near(Number(metrics?.e), row.pitch) && near(Number(metrics?.b), row.b) && near(Number(metrics?.c), row.c) && near(Number(metrics?.L), row.l) && near(Number(metrics?.A), row.a) && near(Number(metrics?.A1), row.a1) && near(Number(metrics?.A2), row.a2) && near(Number(metrics?.z_exit), row.a1 + row.a2 / 2) && near(Number(metrics?.R), 0.08) && near(Number(metrics?.R1), 0.08) && near(Number(metrics?.D2), 0) && metrics?.l_ref === "gauge" && metrics?.dims === row.flag && metrics?.source === row.note, { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, calls: viaLust.length, want: calls, metrics });
  checkNamed(a, b, metrics);
  console.log(`calls ${row.size}: ${viaLust.length}`);
}

qfpPads = qfpFootprint(qfpSpec("lqfp-64"));
const qfpGoldLust: string[] = [];
const qfpGoldRust: string[] = [];
const qfpGoldA = await host.run(qfpBuilt.exe!, { params: { plating: "gold" }, context: { units: "mm" } }, qfpStub(qfpGoldLust));
const qfpGoldB = await host.run(qfpExe, { params: { plating: "gold" }, context: { units: "mm" } }, qfpStub(qfpGoldRust));
check("LQFP gold plating is the lead-gold colour, and the two builds agree", qfpGoldA.ok && qfpGoldB.ok && JSON.stringify(qfpGoldLust) === JSON.stringify(qfpGoldRust) && qfpGoldLust.some((line) => line.includes("#d4af37")) && (qfpGoldA.done?.metrics as { plating?: string } | undefined)?.plating === "gold", { lust: qfpGoldA.reason, rustc: qfpGoldB.reason });

const lqfp64 = qfpSpec("lqfp-64");
const epRow = { ...lqfp64, d2: 4, e2: 4 };
qfpPads = qfpFootprint(epRow);
const epLust: string[] = [];
const epRust: string[] = [];
const epParams = { size: "custom", pins: 64, npx: 16, npy: 16, D: 12, E: 12, D1: 10, E1: 10, e: 0.5, b: 0.22, c: 0.127, L: 0.6, A1: 0.1, A2: 1.4, A: 1.5, D2: 4, E2: 4 };
const epA = await host.run(qfpBuilt.exe!, { params: epParams, context: { units: "mm" } }, qfpStub(epLust));
const epB = await host.run(qfpExe, { params: epParams, context: { units: "mm" } }, qfpStub(epRust));
type QfpCall = [string, { ops?: { kind?: string; op?: string; dz?: number; corner?: number[] }[]; z?: number }];
const epCalls = epLust.map((line) => JSON.parse(line) as QfpCall);
const epBatches = epCalls.filter(([tool]) => tool === "model_apply_batch");
const epCuts = epBatches.flatMap(([, args]) => (args.ops ?? []).filter((op) => op.kind === "boolean" && op.op === "cut"));
check("a custom exposed pad is cut in the same batch as the pin-1 seat, and lust and rustc agree", epA.ok && epB.ok && JSON.stringify(epLust) === JSON.stringify(epRust) && epLust.length === qfpCalls(lqfp64, true) && epBatches.length === 1 && epCuts.length === 2 && (epA.done?.metrics as { parts?: number; D2?: number } | undefined)?.parts === 67 && (epA.done?.metrics as { D2?: number } | undefined)?.D2 === 4, { lust: epA.reason, rustc: epB.reason, calls: epLust.length, batches: epBatches.length, cuts: epCuts.length });
{
  const customRows = replyParams(epA);
  const typedNames = ["D", "E", "D1", "E1", "e", "b", "c", "L", "A1", "A2", "A", "D2", "E2"] as const;
  check(
    "kicad-qfp: size custom reports the typed dimensions as typed, with no tolerance or default-row citation",
    epA.ok && epB.ok && sameParams(epA, epB) && typedNames.every((name) => isTyped(replyRow(customRows, name), Number(epParams[name as keyof typeof epParams]))) && !String(replyRow(customRows, "b")?.source).includes("Renesas") && replyRow(customRows, "R")?.estimated === true && replyRow(customRows, "mark_dia")?.source === undefined,
    { custom: customRows, reason: epA.reason },
  );
}

const qfpViaAt: [number, number][] = [[0, 0], [2.4, 0], [-2.4, 0], [0, 2.4], [0, -2.4]];
qfpPads = qfpFootprint(epRow);
qfpPads.pads.push(...qfpViaAt.map(([x, y]) => holePad("65", x, y, 0.5)));
const qfpViaLust: string[] = [];
const qfpViaRust: string[] = [];
const qfpViaA = await host.run(qfpBuilt.exe!, { params: epParams, context: { units: "mm" } }, qfpStub(qfpViaLust));
const qfpViaB = await host.run(qfpExe, { params: epParams, context: { units: "mm" } }, qfpStub(qfpViaRust));
check("lqfp-64 with exposed-pad thermal vias numbered 65 builds, lust and rustc agree", qfpViaA.ok && qfpViaB.ok && JSON.stringify(qfpViaLust) === JSON.stringify(qfpViaRust) && qfpViaLust.length === qfpCalls(lqfp64, true) && (qfpViaA.done?.metrics as { parts?: number; D2?: number } | undefined)?.parts === 67 && (qfpViaA.done?.metrics as { D2?: number } | undefined)?.D2 === 4, { lust: qfpViaA.reason ?? qfpViaA.stderr, rustc: qfpViaB.reason ?? qfpViaB.stderr, calls: qfpViaLust.length });

qfpPads = qfpFootprint(lqfp64);
const seatLust: string[] = [];
const seatA = await host.run(qfpBuilt.exe!, { params: { size: "lqfp-64" }, context: { units: "mm" } }, qfpStub(seatLust));
const seatCalls = seatLust.map((line) => JSON.parse(line) as QfpCall);
const seatBatches = seatCalls.filter(([tool]) => tool === "model_apply_batch");
const qfpDotSeatZ = 1.5 - 0.01;
const qfpDotCut = seatBatches.some(([, args]) => (args.ops ?? []).some((op) => op.kind === "boolean" && op.op === "cut" && Array.isArray(op.corner) && Math.abs((op.corner?.[2] ?? NaN) - qfpDotSeatZ) < 1e-6 && typeof op.dz === "number" && Math.abs(op.dz - 0.06) < 1e-6));
const qfpDotSeat = seatCalls.some(([tool, args]) => tool === "model_place" && typeof args.z === "number" && Math.abs(args.z - qfpDotSeatZ) < 1e-6);
check("LQFP-64 cuts only the pin-1 seat, and the dot sits flush with the body top", seatA.ok && seatBatches.length === 1 && (seatBatches[0]?.[1].ops ?? []).filter((op) => op.op === "cut").length === 1 && qfpDotCut && qfpDotSeat, { batches: seatBatches.length, dotCut: qfpDotCut, dotSeat: qfpDotSeat, reason: seatA.reason });
{
  const namedRows = replyParams(seatA);
  check(
    "kicad-qfp: lqfp-64 keeps the LQFP-64 citations and tolerances",
    seatA.ok && isCited(replyRow(namedRows, "D"), 12, "Renesas Q64.10x10A") && isCited(replyRow(namedRows, "b"), 0.22, "Renesas Q64.10x10A") && isCited(replyRow(namedRows, "L"), 0.6, "Renesas Q64.10x10A") && isCited(replyRow(namedRows, "A2"), 1.4, "Renesas Q64.10x10A") && replyRow(namedRows, "c")?.estimated === true && replyRow(namedRows, "c")?.source === undefined && replyRow(namedRows, "A")?.estimated === true,
    { named: namedRows, reason: seatA.reason },
  );
}

const qfpRefusals: [Record<string, unknown>, string, { extraEp?: boolean; dropEp?: boolean; hole?: boolean; d2?: number; e2?: number }, string][] = [
  [{ size: "custom", pins: 63, npx: 16, npy: 16 }, "2 × (16 + 16) = 64", {}, "lqfp-64"],
  [{ size: "custom", pins: 64, npx: 17, npy: 15 }, "same number of leads on every side", {}, "lqfp-64"],
  [{ size: "custom", pins: 64, npx: 16, npy: 16, D1: 4, e: 0.5, b: 0.22 }, "at least 0.1 mm", {}, "lqfp-64"],
  [{ size: "custom", A: 2 }, "is not A1 + A2", {}, "lqfp-64"],
  [{ size: "custom", L: 0.2 }, "leaves no flat foot", {}, "lqfp-64"],
  [{ size: "custom", D2: 9.95, E2: 9.95 }, "leaves under 0.05 mm", {}, "lqfp-64"],
  [{ size: "custom", D2: 4, E2: 0 }, "Set both D2 and E2", {}, "lqfp-64"],
  [{ size: "custom", mark_dia: 0.8, mark_inset: 0.2 }, "hangs off the body's top edge", {}, "lqfp-64"],
  [{ size: "lqfp-64" }, "but D2 is 0", { extraEp: true, d2: 4, e2: 4 }, "lqfp-64"],
  [{ size: "custom", D2: 4, E2: 4 }, "footprint has none", { dropEp: true }, "lqfp-64"],
  [{ size: "lqfp-64" }, "plated hole", { hole: true }, "lqfp-64"],
  [{ size: "lqfp-64" }, "has no pad", {}, "lqfp-48"],
];
for (const [paramsOf, words, opts, outline] of qfpRefusals) {
  qfpPads = qfpFootprint(qfpSpec(outline), opts);
  const a = await host.run(qfpBuilt.exe!, { params: paramsOf, context: { units: "mm" } }, qfpStub([]));
  const b = await host.run(qfpExe, { params: paramsOf, context: { units: "mm" } }, qfpStub([]));
  check(`${words}: refused in one sentence, the same under both`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words) && !/panicked|unwrap/.test(String(a.reason)), { lust: a.reason, rustc: b.reason });
}

const diode = await host.build(DIODE_SMD, DIODE_BODY, false);
const diodeRust = join(dir, "diode.rs");
const diodeExe = join(dir, "diode" + exe);
writeFileSync(diodeRust, DIODE_BODY);
const compiled = spawnSync("rustc", ["--edition", "2024", "-O", diodeRust, "--extern", `lime_recipe=${rlib}`, "-o", diodeExe], { encoding: "utf8" });
check("Moulded diode compiles under both compilers", diode.ok && compiled.status === 0, [diode.diagnostics, diode.reason, compiled.stderr]);
if (!diode.ok || compiled.status !== 0) finish();
const desc = await host.run(diode.exe!, { describe: true, params: {}, context: { units: "mm" } }, stub([]));
recorded[DIODE_SMD] = { sha256: sha(DIODE_BODY), params: (desc.described?.params ?? []).map(({ line: _line, ...param }) => param) };
check("diode declares size and footprint", desc.ok && recorded[DIODE_SMD].params.length === 16, desc.reason);
if (!record) {
  const file = parsePlugin(SHIPPED_PLUGINS.find(text => text.includes("plugin: " + DIODE_SMD))!);
  check("diode hash and parameters match", !("reason" in file) && file.matches && JSON.stringify(file.header.params) === JSON.stringify(recorded[DIODE_SMD].params));
}
const polarityReason = "Wrong diode polarity, put cathode 1, K or C on the left and anode 2 or A on the right.";
// Keep pad order, shape and coordinates fixed. Only exchange the names in the second case.
const ka = footprint([{ number: "K", x: -1.7 }, { number: "A", x: 1.7 }]);
const swapped = structuredClone(ka);
swapped.pads[0]!.number = "A";
swapped.pads[1]!.number = "K";
const reversed = footprint([{ number: "K", x: 1.7 }, { number: "A", x: -1.7 }]);
const vertical = footprint([{ number: "K", x: 0 }, { number: "A", x: 0 }]);
vertical.pads[0]!.at = [0, -1.7];
vertical.pads[1]!.at = [0, 1.7];
for (const [label, fp, reason] of [
  ["K/A", ka, ""],
  ["labels exchanged", swapped, polarityReason],
  ["positions exchanged", reversed, polarityReason],
  ["vertical", vertical, "The pads run along Y, turn the footprint so the cathode is on the left."],
] as const) {
  const calls: string[] = [];
  const fallback = stub(calls);
  const run = await host.run(diode.exe!, { params: {}, context: { units: "mm" } },
    async site => site.tool === "footprint" ? { ok: true, result: fp } : fallback(site));
  check("diode " + label, reason ? !run.ok && run.reason === reason && !calls.some(line => line.includes("solid_new")) : run.ok, run.reason);
}
for (const row of DIODE_SPECS) {
  const input = { params: { size: row.size }, context: { units: "mm" } };
  const a: string[] = [], b: string[] = [];
  footprintMode = "good";
  const first = await host.run(diode.exe!, input, stub(a));
  const other = await host.run(diodeExe, input, stub(b));
  const values = replyParams(first);
  for (const key of ["D", "W", "A", "span", "b", "c", "foot"] as const) {
    const param = replyRow(values, key);
    const [min, max] = row[key];
    check(row.size + " " + key + " reports the drawing and its limits", param?.source?.includes(row.source) === true
      && param.source.includes("estimated") && param.value !== undefined && !!param.tolerance
      && near(param.value + param.tolerance[0], min) && near(param.value + param.tolerance[1], max), param);
  }
  check(row.size + " marks modelling choices as estimates", ["stand", "shoulder", "band_width", "band_inset", "band_depth"]
    .every(key => replyRow(values, key)?.estimated === true), values);
  const pins = a.map(line => JSON.parse(line)).filter(([tool, args]) => tool === "solid_new" && args.name.startsWith("Pin "));
  check(row.size + " preserves numeric pin names with descriptions", JSON.stringify(pins.map(([, args]) => [args.name, args.description]))
    === '[["Pin 1","cathode"],["Pin 2","anode"]]', pins);
  check(row.size + " has identical geometry under Lust and rustc", first.ok && other.ok && a.length > 4 && JSON.stringify(a) === JSON.stringify(b), [first.reason, other.reason]);
}
{
  const params = { size: "custom", D: 3, W: 1.9, A: 1.4, span: 4.2, foot: 0.4, stand: 0.08, band_width: 0.25 };
  const input = { params, context: { units: "mm" } };
  const a: string[] = [], b: string[] = [];
  const first = await host.run(diode.exe!, input, stub(a));
  const other = await host.run(diodeExe, input, stub(b));
  const values = replyParams(first);
  check("custom diode uses typed dimensions and estimates omitted values", first.ok && other.ok && JSON.stringify(a) === JSON.stringify(b)
    && Object.entries(params).every(([key, value]) => typeof value !== "number" || isTyped(replyRow(values, key), value))
    && replyRow(values, "c")?.estimated === true, first.reason ?? values);
  for (const [override, words] of [[{ span: 3 }, "span must exceed"], [{ foot: 2.2 }, "half the span"],
    [{ band_inset: 1.5 }, "Cathode band"], [{ shoulder: 1.4 }, "shoulder"]] as const) {
    const calls: string[] = [];
    const result = await host.run(diode.exe!, { ...input, params: { ...params, ...override } }, stub(calls));
    check("custom diode refuses " + words, !result.ok && String(result.reason).includes(words) && !calls.some(line => line.includes("solid_new")), result.reason);
  }
}
for (const mode of ["right", "hole"] as const) {
  footprintMode = mode;
  const calls: string[] = [];
  const result = await host.run(diode.exe!, { params: {}, context: { units: "mm" } }, stub(calls));
  check(mode + " diode refused before making solids", !result.ok && !calls.some(line => line.includes("solid_new")) && String(result.reason).includes(mode === "right" ? "polarity" : "surface-mount"), result.reason);
}

{
  const log: string[] = [], rustLog: string[] = [];
  footprintMode = "right";
  const input = { params: { bidirectional: true, size: "SMB" }, context: { units: "mm" } };
  const a = await host.run(diode.exe!, input, stub(log));
  const b = await host.run(diodeExe, input, stub(rustLog));
  check("bidirectional TVS accepts reversed pads and makes no band", a.ok && b.ok && JSON.stringify(log) === JSON.stringify(rustLog)
    && log.filter(line => line.includes("solid_new")).length === 3 && !log.some(line => line.includes("Cathode")), [a.reason, b.reason]);
}

if (record) {
  writeFileSync(recordFile, `${JSON.stringify(recorded, null, 2)}\n`);
  console.log(`recorded ${recordFile}`);
}
finish();
