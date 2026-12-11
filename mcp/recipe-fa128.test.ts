/**
 * Epson FA-128 (2.0 × 1.6 mm, 4 pads) built from the blocks, with no family plugin.
 *
 * The recipe is mcp/fixtures/fa-128.rs. lust 0.4.2 checks it in the sandbox and builds it there, and rustc builds the
 * same source against the same crate. Both runs, given the datasheet's typed pads, send the same calls. The pads are
 * the footprint's own numbers from FA-128_E_Ver2.1 page 6; the host's reader would negate y, and the stub does too.
 * Skips without lust. LIME_RECIPE_REQUIRED=1 makes that a failure.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findLust, RecipeHost, type RecipeCallSite, type RecipeReply } from "./recipe.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const crateDir = join(root, "crates", "lime-recipe");
const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("recipe-fa128: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("recipe-fa128: skipped (set LIME_LUST to a lust build)");
  process.exit(0);
}

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2000)}`);
}

/** FA-128_E_Ver2.1 page 6, recommended footprint, in the footprint's own numbers. Pin 1 is bottom-left. */
const PADS = [
  { number: "1", x: -0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "2", x: 0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "3", x: 0.725, y: -0.575, w: 0.95, h: 0.85 },
  { number: "4", x: -0.725, y: -0.575, w: 0.95, h: 0.85 },
];

/** The reader's model frame (R8): y negated, corners of the rectangle. */
function footprintReply(): Record<string, unknown> {
  const pads = PADS.map((pad) => {
    const hw = pad.w / 2;
    const hh = pad.h / 2;
    const at = [pad.x, -pad.y];
    const flip = (x: number, y: number): number[] => [x, -y];
    return {
      number: pad.number,
      type: "smd",
      shape: "rect",
      at,
      fp: [pad.x, pad.y],
      size: [pad.w, pad.h],
      angle: 0,
      corners: [flip(pad.x - hw, pad.y - hh), flip(pad.x + hw, pad.y - hh), flip(pad.x + hw, pad.y + hh), flip(pad.x - hw, pad.y + hh)],
    };
  });
  return { name: "", file: "", sha256: "", bytes: 0, kind: "smd", pads, models: [], warnings: [] };
}

const version = spawnSync(lust, ["--version"], { encoding: "utf8" });
check("lust is 0.4.2", version.status === 0 && /0\.4\.2/.test(`${version.stdout}${version.stderr}`), `${version.stdout}${version.stderr}`);

const source = readFileSync(join(root, "mcp", "fixtures", "fa-128.rs"), "utf8");
const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
console.log(`recipe lines ${lines}`);

const dir = mkdtempSync(join(tmpdir(), "lime-recipe-fa128-"));
const hostRoot = join(dir, "host");
const host = new RecipeHost({ crateDir, root: hostRoot, lust });
const built = await host.build("fa128", source, false);
check("lust builds the FA-128 recipe in the sandbox", built.ok, built.diagnostics.length ? built.diagnostics : built.reason);

function mains(at: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(at)) {
    const path = join(at, name);
    if (statSync(path).isDirectory()) out.push(...mains(path));
    else if (name === "main.rs") out.push(path);
  }
  return out;
}
const main = built.ok ? mains(hostRoot).find((path) => readFileSync(path, "utf8") === source) : undefined;
check("the sandbox build wrote the recipe", !!main, mains(hostRoot));
if (main) {
  const slot = join(main, "..", "..");
  const checked = spawnSync(lust, ["check", "--sandbox", "--json", main, "--manifest-path", join(slot, "Cargo.toml")], {
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, LUST_DAEMON_SOCKET: join(hostRoot, "lust.sock"), LUST_CACHE_DIR: join(hostRoot, "cache") },
  });
  check("lust check --sandbox accepts the FA-128 recipe", checked.status === 0, `${checked.stdout}\n${checked.stderr}`.slice(0, 2000));
}

const exe = process.platform === "win32" ? ".exe" : "";
const rlib = join(dir, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8", timeout: 180_000 });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr?.slice(0, 2000));
const rustcExe = join(dir, `fa128${exe}`);
const rustcRecipe = lib.status === 0
  ? spawnSync("rustc", ["--edition", "2024", "-O", join(root, "mcp", "fixtures", "fa-128.rs"), "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8", timeout: 120_000 })
  : null;
check("rustc builds the FA-128 recipe", rustcRecipe?.status === 0, rustcRecipe?.stderr?.slice(0, 2000));

type Param = Record<string, unknown>;
const described = built.ok && built.exe
  ? await host.run(built.exe, { describe: true, params: { pads: PADS }, context: { units: "mm" } }, async () => ({ ok: false, error: "Describe mode makes no calls." }))
  : undefined;
const declared = (described?.described?.params ?? []) as Param[];
const byName = (name: string) => declared.find((row) => row.name === name);
const cited = byName("D");
check("describe lists the cited length, with its source and ±0.1 mm", described?.ok === true && cited?.source === "FA-128_E_Ver2.1 p.6 [7], https://download.epsondevice.com/td/pdf/app/FA-128_en.pdf" && JSON.stringify(cited?.tolerance) === "[-0.1,0.1]" && cited?.estimated !== true, cited);
const height = byName("A");
check("the total height is sourced as 0.5 mm Max.", height?.default === 0.5 && JSON.stringify(height?.tolerance) === "[-0.5,0]" && height?.estimated !== true, height);
const estimated = ["A1", "base", "lid", "lidInset", "tTerm"];
check("the base and cover split, the inset, the standoff and the terminal thickness are estimated", estimated.every((name) => byName(name)?.estimated === true && byName(name)?.source === undefined), estimated.map((name) => byName(name)));
check("the sheet's terminal and land numbers are sourced and not estimated", ["L", "b", "gapX", "gapY", "landX", "landY"].every((name) => typeof byName(name)?.source === "string" && byName(name)?.tolerance === undefined && byName(name)?.estimated !== true), declared.map((row) => row.name));

function stub(log: string[]) {
  let n = 0;
  const pads = footprintReply();
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(JSON.stringify([site.tool, site.args, site.line]));
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: `obj_${(n += 1)}` } };
    if (site.tool === "footprint") return { ok: true, result: pads };
    return { ok: true, result: { ok: true } };
  };
}

if (built.ok && built.exe && rustcRecipe?.status === 0) {
  const viaLust: string[] = [];
  const viaRustc: string[] = [];
  const a = await host.run(built.exe, { params: { pads: PADS }, context: { units: "mm" } }, stub(viaLust));
  const b = await host.run(rustcExe, { params: { pads: PADS }, context: { units: "mm" } }, stub(viaRustc));
  const first = viaLust.findIndex((row, i) => row !== viaRustc[i]);
  const tools = viaLust.map((row) => (JSON.parse(row) as [string])[0]);
  console.log(`FA-128 session calls ${viaLust.length}: ${tools.join(", ")}`);
  check(
    "lust and rustc both finish, and send the same calls",
    a.ok === true && b.ok === true && viaLust.length > 0 && viaLust.length === viaRustc.length && first < 0,
    { lust: a.reason ?? a.stderr, rustc: b.reason ?? b.stderr, line: first >= 0 ? first + 1 : undefined, lustCall: viaLust[first], rustcCall: viaRustc[first] },
  );
  check("the run reads the footprint, builds the body first, and attaches the leads", tools[0] === "mesh_at_end" && tools[1] === "footprint" && tools.filter((tool) => tool === "solid_new").length === 6 && tools.filter((tool) => tool === "model_place").length === 5, tools);
  const read = (a.readParams ?? []) as Param[];
  const readA = read.find((row) => row.name === "A");
  const readInset = read.find((row) => row.name === "lidInset");
  check("the run lists the height's source and the cover inset as estimated", readA?.value === 0.5 && typeof readA?.source === "string" && readInset?.estimated === true && readInset?.value === 0.1, read);
}

if (failed > 0) {
  console.error(`recipe-fa128: ${failed} failed`);
  process.exit(1);
}
console.log("recipe-fa128: all passed");
