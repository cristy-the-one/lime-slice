/**
 * The full Chip R/C size sweep, the QFN/DFN outlines, the gull-wing outlines, the SOT-23 outlines and the LQFP
 * outlines: every EIA code from 0201 to 2512, the named no-lead sizes, two uncited pin counts (QFN-8 and QFN-32),
 * every SOIC/TSSOP outline, every SOT-23 outline and every LQFP outline.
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
import { CHIP_INSET, CHIP_RC_REFUSED, CHIP_RC_SPECS, CHIP_TOP_COAT, KICAD_SOURCES, QFN_DFN, QFN_SPECS, QFP, QFP_SPECS, SOIC_SPECS, SOIC_TSOP, SOT23, SOT_SPECS, type ChipKind, type QfnSpec, type QfpSpec, type SoicSpec, type SotSpec } from "../src/plugins/kicad-parts.ts";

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

const qfn = KICAD_SOURCES.find((row) => row.id === QFN_DFN)!;
const qfnBuilt = await host.build(qfn.id, qfn.body, false);
check("lust builds the no-lead family", qfnBuilt.ok, qfnBuilt.diagnostics.length ? qfnBuilt.diagnostics : qfnBuilt.reason);
const qfnRust = join(dir, "kicad_qfn_dfn.rs");
writeFileSync(qfnRust, qfn.body);
const qfnExe = join(dir, `kicad_qfn_dfn${exe}`);
const qfnRustc = spawnSync("rustc", ["--edition", "2024", "-O", qfnRust, "--extern", `lime_recipe=${rlib}`, "-o", qfnExe], { encoding: "utf8" });
check("rustc builds the no-lead family", qfnRustc.status === 0, qfnRustc.stderr?.slice(-2000));
if (!qfnBuilt.ok || qfnRustc.status !== 0 || !qfnBuilt.exe) process.exit(1);

function qfnFootprint(row: QfnSpec) {
  const off = (i: number, n: number, pitch: number) => (i - 0.5 * (n - 1)) * pitch;
  const pads: { number: string; x: number; y: number }[] = [];
  let n = 0;
  const push = (x: number, y: number) => pads.push({ number: String(++n), x, y });
  if (row.pattern === "quad") {
    for (let i = 0; i < row.npy; i += 1) push(-row.e / 2, -off(i, row.npy, row.pitch));
    for (let i = 0; i < row.npx; i += 1) push(off(i, row.npx, row.pitch), -row.d / 2);
    for (let i = 0; i < row.npy; i += 1) push(row.e / 2, off(i, row.npy, row.pitch));
    for (let i = 0; i < row.npx; i += 1) push(-off(i, row.npx, row.pitch), row.d / 2);
  } else {
    for (let i = 0; i < row.npy; i += 1) push(-row.e / 2, -off(i, row.npy, row.pitch));
    for (let i = 0; i < row.npy; i += 1) push(row.e / 2, off(i, row.npy, row.pitch));
  }
  const box = (number: string, x: number, y: number, w: number, h: number) => ({
    number, type: "smd", shape: "rect", at: [x, y], fp: [x, -y], size: [w, h], angle: 0,
    corners: [[x - w / 2, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y - h / 2], [x - w / 2, y - h / 2]],
  });
  const smd = pads.map((pad) => box(pad.number, pad.x, pad.y, 1.2, 1.2));
  if (row.d2 > 0 && row.e2 > 0) smd.push(box(String(row.pins + 1), 0, 0, row.e2, row.d2));
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: smd, courtyard: null, models: [], warnings: [] };
}
let qfnPads = qfnFootprint(QFN_SPECS[0]!);
function qfnStub() {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "footprint") return { ok: true, result: qfnPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

for (const row of QFN_SPECS) {
  qfnPads = qfnFootprint(row);
  const params = { size: row.size };
  const a = await host.run(qfnBuilt.exe, { params, context: { units: "mm" } }, qfnStub());
  const b = await host.run(qfnExe, { params, context: { units: "mm" } }, qfnStub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 2 + (row.d2 > 0 ? 1 : 0);
  check(`${row.size}: ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && metrics?.parts === parts && metrics?.dims === row.flag && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.A), row.a), { lust: a.reason, rustc: b.reason, metrics });
}

// QFN-8 and QFN-32 are not a cited outline. They reuse the QFN-16 terminal and only check that other pin counts build.
const extras: QfnSpec[] = [
  { size: "qfn-8", pattern: "quad", pins: 8, npx: 2, npy: 2, d: 3, e: 3, pitch: 0.5, b: 0.25, l: 0.4, a: 0.85, a1: 0.02, a3: 0.2, d2: 1.68, e2: 1.68, pullback: 0, overhang: 0, flag: "estimated", note: "custom" },
  { size: "qfn-32", pattern: "quad", pins: 32, npx: 8, npy: 8, d: 5, e: 5, pitch: 0.5, b: 0.25, l: 0.4, a: 0.85, a1: 0.02, a3: 0.2, d2: 2.5, e2: 2.5, pullback: 0, overhang: 0, flag: "estimated", note: "custom" },
];
for (const row of extras) {
  qfnPads = qfnFootprint(row);
  const params = { size: "custom", pattern: row.pattern, pins: row.pins, npx: row.npx, npy: row.npy, D: row.d, E: row.e, e: row.pitch, b: row.b, L: row.l, A: row.a, A1: row.a1, A3: row.a3, D2: row.d2, E2: row.e2 };
  const a = await host.run(qfnBuilt.exe, { params, context: { units: "mm" } }, qfnStub());
  const b = await host.run(qfnExe, { params, context: { units: "mm" } }, qfnStub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 3;
  check(`${row.size} custom: ${parts} parts, lust and rustc agree`, a.ok && b.ok && metrics?.parts === parts && metrics?.dims === "custom" && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics), { lust: a.reason, rustc: b.reason, metrics });
}

const tooClose = { size: "custom", pattern: "quad", pins: 16, npx: 4, npy: 4, D: 3, E: 3, e: 0.5, b: 0.25, L: 0.4, A: 0.85, A1: 0.02, A3: 0.2, D2: 1.96, E2: 1.96, K: 0.05 };
const refusedA = await host.run(qfnBuilt.exe, { params: tooClose, context: { units: "mm" } }, qfnStub());
const refusedB = await host.run(qfnExe, { params: tooClose, context: { units: "mm" } }, qfnStub());
check("an exposed pad inside the 0.15 mm floor is refused even when K is set lower", !refusedA.ok && !refusedB.ok && refusedA.reason === refusedB.reason && String(refusedA.reason).includes("0.15 mm is needed (K)"), { lust: refusedA.reason, rustc: refusedB.reason });

const soic = KICAD_SOURCES.find((row) => row.id === SOIC_TSOP)!;
const soicBuilt = await host.build(soic.id, soic.body, false);
check("lust builds the gull-wing family", soicBuilt.ok, soicBuilt.diagnostics.length ? soicBuilt.diagnostics : soicBuilt.reason);
const soicRust = join(dir, "kicad_soic_tsop.rs");
writeFileSync(soicRust, soic.body);
const soicExe = join(dir, `kicad_soic_tsop${exe}`);
const soicRustc = spawnSync("rustc", ["--edition", "2024", "-O", soicRust, "--extern", `lime_recipe=${rlib}`, "-o", soicExe], { encoding: "utf8" });
check("rustc builds the gull-wing family", soicRustc.status === 0, soicRustc.stderr?.slice(-2000));
if (!soicBuilt.ok || soicRustc.status !== 0 || !soicBuilt.exe) process.exit(1);

function soicFootprint(row: SoicSpec) {
  const n = row.pins / 2;
  const off = (i: number) => (i - 0.5 * (n - 1)) * row.pitch;
  const pads: { number: string; x: number; y: number; w: number; h: number }[] = [];
  for (let i = 0; i < n; i += 1) pads.push({ number: String(i + 1), x: -row.e / 2, y: -off(i), w: 2, h: 1.2 });
  for (let i = 0; i < n; i += 1) pads.push({ number: String(n + i + 1), x: row.e / 2, y: off(i), w: 2, h: 1.2 });
  if (row.d2 > 0 && row.e2 > 0) pads.push({ number: String(row.pins + 1), x: 0, y: 0, w: row.e2, h: row.d2 });
  const box = (pad: { number: string; x: number; y: number; w: number; h: number }) => ({
    number: pad.number, type: "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [pad.w, pad.h], angle: 0,
    corners: [[pad.x - pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y - pad.h / 2], [pad.x - pad.w / 2, pad.y - pad.h / 2]],
  });
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
let soicPads = soicFootprint(SOIC_SPECS[0]!);
function soicStub() {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "footprint") return { ok: true, result: soicPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

for (const row of SOIC_SPECS) {
  soicPads = soicFootprint(row);
  const params = { size: row.size };
  const a = await host.run(soicBuilt.exe, { params, context: { units: "mm" } }, soicStub());
  const b = await host.run(soicExe, { params, context: { units: "mm" } }, soicStub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 2 + (row.d2 > 0 ? 1 : 0);
  check(`${row.size}: ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && metrics?.parts === parts && metrics?.dims === row.flag && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.A), row.a), { lust: a.reason, rustc: b.reason, metrics });
}

const shortFoot = { size: "custom", L: 0.2 };
const wingA = await host.run(soicBuilt.exe, { params: shortFoot, context: { units: "mm" } }, soicStub());
const wingB = await host.run(soicExe, { params: shortFoot, context: { units: "mm" } }, soicStub());
check("a foot that does not clear the gauge plane is refused", !wingA.ok && !wingB.ok && wingA.reason === wingB.reason && String(wingA.reason).includes("leaves no flat foot"), { lust: wingA.reason, rustc: wingB.reason });

const sot = KICAD_SOURCES.find((row) => row.id === SOT23)!;
const sotBuilt = await host.build(sot.id, sot.body, false);
check("lust builds the SOT-23 family", sotBuilt.ok, sotBuilt.diagnostics.length ? sotBuilt.diagnostics : sotBuilt.reason);
const sotRust = join(dir, "kicad_sot23.rs");
writeFileSync(sotRust, sot.body);
const sotExe = join(dir, `kicad_sot23${exe}`);
const sotRustc = spawnSync("rustc", ["--edition", "2024", "-O", sotRust, "--extern", `lime_recipe=${rlib}`, "-o", sotExe], { encoding: "utf8" });
check("rustc builds the SOT-23 family", sotRustc.status === 0, sotRustc.stderr?.slice(-2000));
if (!sotBuilt.ok || sotRustc.status !== 0 || !sotBuilt.exe) process.exit(1);

function sotFootprint(row: SotSpec) {
  const rowX = row.e / 2;
  const offset = (i: number) => (i - 1) * row.pitch;
  const all: { number: string; x: number; y: number }[] = [];
  for (let i = 0; i < 3; i += 1) all.push({ number: String(i + 1), x: -rowX, y: -offset(i) });
  for (let i = 0; i < 3; i += 1) all.push({ number: String(3 + i + 1), x: rowX, y: offset(i) });
  const pick = row.variant === 3 ? [0, 2, 4] : row.variant === 5 ? [0, 1, 2, 3, 5] : [0, 1, 2, 3, 4, 5];
  const pads = pick.map((index, n) => ({ ...all[index]!, number: String(n + 1) }));
  const box = (pad: { number: string; x: number; y: number }) => ({
    number: pad.number, type: "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [1.2, 0.6], angle: 0,
    corners: [[pad.x - 0.6, pad.y + 0.3], [pad.x + 0.6, pad.y + 0.3], [pad.x + 0.6, pad.y - 0.3], [pad.x - 0.6, pad.y - 0.3]],
  });
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
let sotPads = sotFootprint(SOT_SPECS[0]!);
function sotStub() {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "footprint") return { ok: true, result: sotPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

for (const row of SOT_SPECS) {
  sotPads = sotFootprint(row);
  const params = { size: row.size };
  const a = await host.run(sotBuilt.exe, { params, context: { units: "mm" } }, sotStub());
  const b = await host.run(sotExe, { params, context: { units: "mm" } }, sotStub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.variant + 2;
  check(`${row.size}: ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && metrics?.parts === parts && metrics?.dims === row.flag && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.A), row.a), { lust: a.reason, rustc: b.reason, metrics });
}

const swapped = sotFootprint(SOT_SPECS.find((row) => row.size === "sot-23-5")!);
for (const pad of swapped.pads as { number: string }[]) {
  if (pad.number === "4") pad.number = "5";
  else if (pad.number === "5") pad.number = "4";
}
sotPads = swapped;
const swapA = await host.run(sotBuilt.exe, { params: { size: "sot-23-5" }, context: { units: "mm" } }, sotStub());
const swapB = await host.run(sotExe, { params: { size: "sot-23-5" }, context: { units: "mm" } }, sotStub());
check("SOT-23-5 with pins 4 and 5 swapped is refused", !swapA.ok && !swapB.ok && swapA.reason === swapB.reason && String(swapA.reason).includes("pad 4 is at the top right") && String(swapA.reason).includes("Check the variant."), { lust: swapA.reason, rustc: swapB.reason });

const qfp = KICAD_SOURCES.find((row) => row.id === QFP)!;
const qfpBuilt = await host.build(qfp.id, qfp.body, false);
check("lust builds the LQFP family", qfpBuilt.ok, qfpBuilt.diagnostics.length ? qfpBuilt.diagnostics : qfpBuilt.reason);
const qfpRust = join(dir, "kicad_qfp.rs");
writeFileSync(qfpRust, qfp.body);
const qfpExe = join(dir, `kicad_qfp${exe}`);
const qfpRustc = spawnSync("rustc", ["--edition", "2024", "-O", qfpRust, "--extern", `lime_recipe=${rlib}`, "-o", qfpExe], { encoding: "utf8" });
check("rustc builds the LQFP family", qfpRustc.status === 0, qfpRustc.stderr?.slice(-2000));
if (!qfpBuilt.ok || qfpRustc.status !== 0 || !qfpBuilt.exe) process.exit(1);

function qfpFootprint(row: QfpSpec) {
  const per = row.pins / 4;
  const off = (i: number) => (i - 0.5 * (per - 1)) * row.pitch;
  const pads: { number: string; x: number; y: number; w: number; h: number }[] = [];
  const push = (x: number, y: number, w: number, h: number) => pads.push({ number: String(pads.length + 1), x, y, w, h });
  for (let i = 0; i < per; i += 1) push(-row.e / 2, -off(i), 2, 1.2);
  for (let i = 0; i < per; i += 1) push(off(i), -row.d / 2, 1.2, 2);
  for (let i = 0; i < per; i += 1) push(row.e / 2, off(i), 2, 1.2);
  for (let i = 0; i < per; i += 1) push(-off(i), row.d / 2, 1.2, 2);
  if (row.d2 > 0 && row.e2 > 0) pads.push({ number: String(row.pins + 1), x: 0, y: 0, w: row.e2, h: row.d2 });
  const box = (pad: { number: string; x: number; y: number; w: number; h: number }) => ({
    number: pad.number, type: "smd", shape: "rect", at: [pad.x, pad.y], fp: [pad.x, -pad.y], size: [pad.w, pad.h], angle: 0,
    corners: [[pad.x - pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y + pad.h / 2], [pad.x + pad.w / 2, pad.y - pad.h / 2], [pad.x - pad.w / 2, pad.y - pad.h / 2]],
  });
  return { name: row.size, file: `${row.size}.kicad_mod`, sha256: "abc", bytes: 10, attr: "smd", kind: "smd", pads: pads.map(box), courtyard: null, models: [], warnings: [] };
}
let qfpPads = qfpFootprint(QFP_SPECS[0]!);
function qfpStub() {
  let n = 0;
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    if (site.tool === "footprint") return { ok: true, result: qfpPads };
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    return { ok: true, result: { ok: true } };
  };
}

for (const row of QFP_SPECS) {
  qfpPads = qfpFootprint(row);
  const params = { size: row.size };
  const a = await host.run(qfpBuilt.exe, { params, context: { units: "mm" } }, qfpStub());
  const b = await host.run(qfpExe, { params, context: { units: "mm" } }, qfpStub());
  const metrics = a.done?.metrics as Record<string, unknown> | undefined;
  const parts = row.pins + 2 + (row.d2 > 0 ? 1 : 0);
  check(`${row.size}: ${parts} parts, provenance ${row.flag}, lust and rustc agree`, a.ok && b.ok && JSON.stringify(a.done?.metrics) === JSON.stringify(b.done?.metrics) && metrics?.parts === parts && metrics?.dims === row.flag && near(Number(metrics?.D), row.d) && near(Number(metrics?.E), row.e) && near(Number(metrics?.A), row.a), { lust: a.reason, rustc: b.reason, metrics });
}

const uneven = { size: "custom", pins: 64, npx: 17, npy: 15 };
const sideA = await host.run(qfpBuilt.exe, { params: uneven, context: { units: "mm" } }, qfpStub());
const sideB = await host.run(qfpExe, { params: uneven, context: { units: "mm" } }, qfpStub());
check("uneven LQFP sides are refused", !sideA.ok && !sideB.ok && sideA.reason === sideB.reason && String(sideA.reason).includes("same number of leads on every side"), { lust: sideA.reason, rustc: sideB.reason });



if (failed > 0) {
  console.error(`kicad-parts-sweep: ${failed} failed`);
  process.exit(1);
}
console.log(`kicad-parts-sweep: ${CHIP_RC_SPECS.length} chip sizes, ${CHIP_RC_REFUSED.length} chip refusals, ${QFN_SPECS.length} no-lead outlines, ${extras.length} extra pin counts, ${SOIC_SPECS.length} gull-wing outlines and ${SOT_SPECS.length} SOT-23 outlines and ${QFP_SPECS.length} LQFP outlines passed`);
