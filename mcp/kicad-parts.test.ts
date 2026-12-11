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
 * The full 0201–2512 × R/C/L run is `mcp/kicad-parts-sweep.test.ts` (LIME_KICAD_SWEEP=1, the nightly Platforms job).
 * Real Open CASCADE checks of the three representative footprints are `mcp/kicad-parts-occt.test.ts`.
 *
 * To record after changing the body: LIME_KICAD_RECORD=1 with LIME_LUST set writes `kicad-parts.json` again.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { listLibrary, listShipped, parsePlugin, pluginText, readPlugin, shippedIdTaken, writePlugin } from "./plugins.ts";
import { findLust, RecipeHost, type RecipeCallSite, type RecipeReply } from "./recipe.ts";
import { CHIP_INSET, CHIP_RC, CHIP_RC_REFUSED, CHIP_RC_SPECS, CHIP_TOP_COAT, KICAD_API, KICAD_SOURCES, SHIPPED_PLUGINS, type ChipSpec, type ShippedRecord } from "../src/plugins/kicad-parts.ts";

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

const runs: Record<string, unknown>[] = [{}, { kind: "resistor", size: "0603" }, { kind: "capacitor", size: "1206" }, { kind: "inductor", size: "0805" }, { size: "custom", kind: "capacitor", L: 1.6, W: 0.8, T: 0.8, band: 0.4 }];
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

if (record) {
  writeFileSync(recordFile, `${JSON.stringify(recorded, null, 2)}\n`);
  console.log(`recorded ${recordFile}`);
}
finish();
