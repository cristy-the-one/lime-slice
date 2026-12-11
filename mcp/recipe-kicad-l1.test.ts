/**
 * lime_recipe::kicad L1 (KiCad geometry, API 1.28): a recipe that calls every pure function prints the same lines,
 * byte for byte, built by lust and by rustc. The geometry calls nothing, so the two builds agree on the sentences
 * and the boxes. Skips without lust; LIME_RECIPE_REQUIRED=1 makes that a failure.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findLust, RecipeHost } from "./recipe.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const crateDir = join(root, "crates", "lime-recipe");
const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("recipe-kicad-l1: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("recipe-kicad-l1: skipped (set LIME_LUST to a lust build)");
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

const dir = mkdtempSync(join(tmpdir(), "lime-recipe-kicad-l1-"));
const host = new RecipeHost({ crateDir, root: join(dir, "host"), lust });
const exe = process.platform === "win32" ? ".exe" : "";
const source = readFileSync(join(root, "mcp", "fixtures", "kicad-l1-parity.rs"), "utf8");

const rlib = join(dir, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr);

if (lib.status === 0) {
  const built = await host.build("kicad-l1", source, false);
  check("lust builds the KiCad geometry recipe", built.ok, built.diagnostics.length ? built.diagnostics : built.reason);
  check("lust gave an exe", !!built.exe);
  const src = join(dir, "kicad-l1.rs");
  writeFileSync(src, source);
  const rustcExe = join(dir, `kicad-l1${exe}`);
  const r = spawnSync("rustc", ["--edition", "2024", "-O", src, "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8" });
  check("rustc builds the KiCad geometry recipe", r.status === 0, r.stderr);
  if (built.ok && built.exe && r.status === 0) {
    const viaLust = spawnSync(built.exe, [], { encoding: "utf8", input: "", timeout: 60_000 });
    const viaRustc = spawnSync(rustcExe, [], { encoding: "utf8", input: "", timeout: 60_000 });
    check("both runs exit 0", viaLust.status === 0 && viaRustc.status === 0, { lust: viaLust.stderr, rustc: viaRustc.stderr });
    const textA = viaLust.stdout.replace(/\r\n/g, "\n");
    const textB = viaRustc.stdout.replace(/\r\n/g, "\n");
    const linesA = textA.split("\n");
    const linesB = textB.split("\n");
    const first = linesA.findIndex((line, i) => line !== linesB[i]);
    const sha = createHash("sha256").update(textA, "utf8").digest("hex");
    console.log(`     ${linesA.length} lines, sha256 ${sha}`);
    check(
      `geometry: ${linesA.length} lines, the same bytes under lust and rustc`,
      linesA.length > 50 && textA === textB && textA.includes("role:") && textA.includes("mm:") && textA.includes("plan gull:") && textA.includes("item 7:") && textA.includes("from_json:") && textA.includes("cuboid:") && textA.includes("mark kind:"),
      first >= 0 ? { line: first + 1, lust: linesA[first]?.slice(0, 400), rustc: linesB[first]?.slice(0, 400) } : { lust: linesA.length, rustc: linesB.length },
    );
  }
}

if (failed > 0) {
  console.error(`recipe-kicad-l1: ${failed} failed`);
  process.exit(1);
}
console.log("recipe-kicad-l1: all passed");
