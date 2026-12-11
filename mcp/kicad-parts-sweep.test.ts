/**
 * The full Chip R/C size sweep: every EIA code from 0201 to 2512, for resistor, capacitor and inductor.
 *
 * Not part of pull-request CI. The nightly Platforms workflow sets LIME_KICAD_SWEEP=1 and runs this file
 * (lust and rustc, the same dimensions and the same refusals). The three footprint builds on real Open CASCADE
 * stay in mcp/kicad-parts-occt.test.ts, which pull requests run.
 *
 * Without LIME_KICAD_SWEEP=1 the file exits 0 so a unit run that picks it up does not do the sweep.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findLust, RecipeHost, type RecipeCallSite, type RecipeReply } from "./recipe.ts";
import { CHIP_INSET, CHIP_RC_REFUSED, CHIP_RC_SPECS, CHIP_TOP_COAT, KICAD_SOURCES, type ChipKind } from "../src/plugins/kicad-parts.ts";

if (process.env.LIME_KICAD_SWEEP !== "1") {
  console.log("kicad-parts-sweep: skipped (set LIME_KICAD_SWEEP=1; the nightly Platforms run does)");
  process.exit(0);
}

const root = fileURLToPath(new URL("..", import.meta.url));
const crateDir = join(root, "crates", "lime-recipe");
const src = KICAD_SOURCES[0]!;
let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2000)}`);
}
const near = (got: number, want: number) => Math.abs(got - want) < 1e-9;

const lust = findLust();
if (!lust) {
  console.error("kicad-parts-sweep: lust is required (LIME_LUST)");
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "lime-kicad-sweep-"));
const host = new RecipeHost({ crateDir, root: join(dir, "host"), lust });
const exe = process.platform === "win32" ? ".exe" : "";
const rlib = join(dir, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr?.slice(-2000));
if (lib.status !== 0) process.exit(1);

const built = await host.build(src.id, src.body, false);
check("lust builds the chip family", built.ok, built.diagnostics.length ? built.diagnostics : built.reason);
const rustFile = join(dir, "kicad_chip_rc.rs");
writeFileSync(rustFile, src.body);
const rustcExe = join(dir, `kicad_chip_rc${exe}`);
const rustc = spawnSync("rustc", ["--edition", "2024", "-O", rustFile, "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8" });
check("rustc builds the chip family", rustc.status === 0, rustc.stderr?.slice(-2000));
if (!built.ok || rustc.status !== 0 || !built.exe) process.exit(1);

function footprint() {
  const pads = [{ number: "1", x: -10 }, { number: "2", x: 10 }];
  return {
    name: "stub",
    file: "chip.kicad_mod",
    sha256: "abc",
    bytes: 10,
    attr: "smd",
    kind: "smd",
    pads: pads.map((pad) => {
      const hx = 15;
      const hy = 15;
      return {
        number: pad.number, type: "smd", shape: "rect", at: [pad.x, 0], fp: [pad.x, 0], size: [30, 30], angle: 0,
        corners: [[pad.x - hx, hy], [pad.x + hx, hy], [pad.x + hx, -hy], [pad.x - hx, -hy]],
      };
    }),
    courtyard: null, models: [], warnings: [],
  };
}
const reply = footprint();
function stub() {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "footprint") return { ok: true, result: reply };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

for (const row of CHIP_RC_SPECS) {
  const params = { kind: row.kind, size: row.size };
  const a = await host.run(built.exe, { params, context: { units: "mm" } }, stub());
  const b = await host.run(rustcExe, { params, context: { units: "mm" } }, stub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.kind === "resistor" ? 4 : 3;
  check(`${row.size} ${row.kind}: table dimensions, ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && near(Number(metrics?.L), row.l) && near(Number(metrics?.W), row.w) && near(Number(metrics?.T), row.t) && near(Number(metrics?.band), row.band) && metrics?.parts === parts && near(Number(metrics?.inset), CHIP_INSET) && near(Number(metrics?.topCoat), row.kind === "resistor" ? CHIP_TOP_COAT : 0) && metrics?.dims === row.flag && metrics?.source === row.note, { lust: a.reason, rustc: b.reason, metrics, want: row });
}

for (const row of CHIP_RC_REFUSED) {
  const params = { kind: row.kind as ChipKind, size: row.size };
  const a = await host.run(built.exe, { params, context: { units: "mm" } }, stub());
  const b = await host.run(rustcExe, { params, context: { units: "mm" } }, stub());
  const words = `No standard MLCC thickness for ${row.size}`;
  check(`${row.size} capacitor: refused`, !a.ok && !b.ok && a.reason === b.reason && String(a.reason).includes(words), { lust: a.reason, rustc: b.reason });
}

if (failed > 0) {
  console.error(`kicad-parts-sweep: ${failed} failed`);
  process.exit(1);
}
console.log(`kicad-parts-sweep: ${CHIP_RC_SPECS.length} sizes and ${CHIP_RC_REFUSED.length} refusals passed`);
