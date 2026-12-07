/**
 * Guard test for `crates/lime-slice-core/tests/integration.rs` (CI C3).
 *
 * Ensures:
 * 1. Every `.rs` file in `crates/lime-slice-core/tests/suite/` has a matching `mod <name>;`
 *    declaration in `crates/lime-slice-core/tests/integration.rs` (so a new file can never
 *    be silently skipped).
 * 2. No file in `crates/lime-slice-core/tests/suite/` calls `keep_support_bases` or
 *    `set_step_mesher` (which mutate process-wide state and break parallel `cargo test`).
 *
 * Run: `node tools/ci/slice-suite.test.mjs`
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const testsDir = join(root, "crates", "lime-slice-core", "tests");
const suiteDir = join(testsDir, "suite");
const integrationPath = join(testsDir, "integration.rs");

let failed = 0;
function ok(name, cond, detail = "") {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
    failed += 1;
  }
}

const integrationSrc = readFileSync(integrationPath, "utf8");
const declaredMods = new Set();
for (const m of integrationSrc.matchAll(/^\s*mod\s+([a-zA-Z0-9_]+)\s*;/gm)) {
  declaredMods.add(m[1]);
}

const suiteFiles = readdirSync(suiteDir)
  .filter((f) => f.endsWith(".rs"))
  .sort();

ok("tests/suite/ is non-empty", suiteFiles.length > 0, `found ${suiteFiles.length}`);

for (const file of suiteFiles) {
  const modName = file.slice(0, -3);
  ok(
    `integration.rs declares mod ${modName}`,
    declaredMods.has(modName),
    `missing \`mod ${modName};\` for tests/suite/${file}`,
  );

  const src = readFileSync(join(suiteDir, file), "utf8");
  const forbidden = /\b(keep_support_bases|set_step_mesher)\s*\(/.exec(src);
  ok(
    `tests/suite/${file} does not mutate process-wide state`,
    !forbidden,
    forbidden ? `calls ${forbidden[1]}(); move it to tests/ as its own binary` : "",
  );
}

for (const modName of declaredMods) {
  ok(
    `declared mod ${modName} exists in tests/suite/`,
    suiteFiles.includes(`${modName}.rs`),
    `tests/suite/${modName}.rs not found`,
  );
}

if (failed > 0) {
  process.exit(1);
}
console.log(`slice-suite: ok (${suiteFiles.length} modules verified)`);
