/**
 * Pure unit tests for `tools/ci/what-changed.mjs` (CI C2).
 *
 * Run: `node tools/ci/what-changed.test.mjs`
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyChanges, expandChangedPaths, skippedJobsFor } from "./what-changed.mjs";

let failed = 0;
function ok(name, cond, detail = "") {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
    failed += 1;
  }
}

function assertFlags(name, res, expected) {
  for (const [k, v] of Object.entries(expected)) {
    ok(`${name} (${k}=${v})`, res[k] === v, `got ${JSON.stringify(res)}`);
  }
}

// 1. src/ only: runs UI, smoke, bench, and MCP (including real-OCCT MCP), skips Rust workspace & macOS
assertFlags("src/ only", classifyChanges({ files: ["src/viewer/camera.ts"] }), {
  code: true,
  rust: false,
  mcp: true,
  macos: false,
  recipes: false,
  bump: false,
});
ok(
  "src/ only skips rust-tests, rust-tests-occt, rust-clippy, rust-tauri, occt-windows, occt-macos, mcp-macos",
  skippedJobsFor(classifyChanges({ files: ["src/viewer/camera.ts"] })).join(",") ===
    "rust-tests,rust-tests-occt,rust-clippy,rust-tauri,occt-windows,occt-macos,mcp-macos",
);

// 2. mcp/ only: keeps MCP jobs, skips Rust workspace; mcp/engine.ts also enables macos
assertFlags("mcp/ only (non-native)", classifyChanges({ files: ["mcp/schema.test.ts"] }), {
  code: true,
  rust: false,
  mcp: true,
  macos: false,
  recipes: false,
});
assertFlags("mcp/engine.ts enables macos", classifyChanges({ files: ["mcp/engine.ts"] }), {
  code: true,
  rust: false,
  mcp: true,
  macos: true,
});

// 3. e2e/ only: skips Rust workspace AND MCP jobs (keeps UI, smoke, bench)
assertFlags("e2e/ spec only", classifyChanges({ files: ["e2e/pose-bearing.spec.ts"] }), {
  code: true,
  rust: false,
  mcp: false,
  macos: false,
  recipes: false,
});
// e2e/fixtures/* (non-Rust) keeps MCP jobs because mcp/valve-spring & mcp/tandem-fixture read them
assertFlags("e2e/fixtures/* keeps mcp", classifyChanges({ files: ["e2e/fixtures/tandem-session.json"] }), {
  code: true,
  rust: false,
  mcp: true,
  macos: false,
});

// 4. One .rs file: runs Rust, MCP, and macOS
assertFlags("one .rs file", classifyChanges({ files: ["crates/lime-sim/src/lib.rs"] }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
  recipes: false,
});

// 5. A README under crates/: docs-only, must NOT start Rust or macOS jobs
assertFlags("README under crates/", classifyChanges({ files: ["crates/lime-model-occt/README.md"] }), {
  code: false,
  rust: false,
  mcp: false,
  macos: false,
  recipes: false,
  bump: false,
});

// 6. Rust test fixtures (both in-crate and external non-Rust files read by Rust tests)
const rustFixtures = [
  "crates/lime-model-occt/data/bearings.json",
  "crates/lime-slice-core/tests/fixtures/duck-plate.step",
  "public/fonts/model/Inter-Regular.ttf",
  "src/recipe/host.ts",
  "src/ui/stage-labels.json",
  "src/mesh-check.ts",
  "tools/fixtures/vent-graphs.json",
  "mcp/fixtures/model-4.0.0-fillets.lime",
  "mcp/fixtures/text-stroke-boxes-5.1.lime",
  "e2e/fixtures/sim-study-box.json",
  "samples/calibration_cube_20mm.stl",
];
for (const fixture of rustFixtures) {
  assertFlags(`Rust fixture ${fixture}`, classifyChanges({ files: [fixture] }), {
    code: true,
    rust: true,
    mcp: true,
  });
}

// 7. Cargo.toml, Cargo.lock, toolchain, .github/, package-lock.json, and tools/ci/ (except bundle-budget.json) run everything
for (const allPath of [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  ".cargo/config.toml",
  ".github/workflows/ci.yml",
  "package-lock.json",
  "tools/ci/what-changed.mjs",
]) {
  assertFlags(`run-all ${allPath}`, classifyChanges({ files: [allPath] }), {
    code: true,
    rust: true,
    mcp: true,
    macos: true,
    recipes: true,
  });
}

// 7b. package.json and tools/ci/bundle-budget.json are frontend config: code and mcp true; rust, macos, recipes false
for (const fePath of ["package.json", "tools/ci/bundle-budget.json"]) {
  assertFlags(`frontend-config ${fePath}`, classifyChanges({ files: [fePath] }), {
    code: true,
    rust: false,
    mcp: true,
    macos: false,
    recipes: false,
  });
}

// 8. A rename out of crates/ (both --name-status and --no-renames forms) must still run Rust & macOS
ok(
  "expandChangedPaths keeps both sides of a rename",
  expandChangedPaths(["R100\tcrates/lime-sim/src/old.rs\tdocs/old.md"]).join(",") ===
    "crates/lime-sim/src/old.rs,docs/old.md",
);
assertFlags("rename out of crates/ (--name-status)", classifyChanges({ files: ["R100\tcrates/lime-sim/src/old.rs\tdocs/old.md"] }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
});
assertFlags("rename out of crates/ (--no-renames)", classifyChanges({ files: ["crates/lime-sim/src/old.rs", "docs/old.md"] }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
});

// 9. Unknown path: if in doubt, run everything
assertFlags("unknown path", classifyChanges({ files: ["some-new-dir/widget.dat"] }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
  recipes: true,
});

// 10. Failed diff: run everything
assertFlags("failed diff", classifyChanges({ files: [], diffFailed: true }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
  recipes: true,
  bump: false,
});

// 11. Pushes to main run Rust and MCP for any code change, leaving macOS and recipes to the path rules;
//     workflow_dispatch runs everything.
assertFlags("push to main (src/ only)", classifyChanges({ files: ["src/viewer/camera.ts"], eventName: "push" }), {
  code: true,
  rust: true,
  mcp: true,
  macos: false,
  recipes: false,
});
assertFlags("push to main (src/recipe/ sets recipes, not macos)", classifyChanges({ files: ["src/recipe/types.ts"], eventName: "push" }), {
  code: true,
  rust: true,
  mcp: true,
  macos: false,
  recipes: true,
});
assertFlags("workflow_dispatch (src/ only) runs everything", classifyChanges({ files: ["src/viewer/camera.ts"], eventName: "workflow_dispatch" }), {
  code: true,
  rust: true,
  mcp: true,
  macos: true,
  recipes: true,
});

// 12. Version bump only skips all heavy jobs
assertFlags("version bump only", classifyChanges({ files: ["package.json", "Cargo.toml", "Cargo.lock"], bumpOnly: true }), {
  code: false,
  rust: false,
  mcp: false,
  macos: false,
  recipes: false,
  bump: true,
});

// 13. Keep RUST_EXTERNAL_INPUTS honest: scan crates/ and src-tauri/ .rs files for literal
//     include_str!/include_bytes! paths and CARGO_MANIFEST_DIR paths that escape crates/ and src-tauri/,
//     and assert every one classifies as rust=true.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function walkRs(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkRs(full, out);
    else if (entry.name.endsWith(".rs")) out.push(full);
  }
  return out;
}

function crateRootFor(rsFile) {
  let cur = dirname(rsFile);
  while (cur.startsWith(repoRoot)) {
    try {
      readFileSync(join(cur, "Cargo.toml"), "utf8");
      return cur;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return dirname(rsFile);
}

const externalDiscovered = new Set();
for (const rootDir of ["crates", "src-tauri"]) {
  for (const rsFile of walkRs(join(repoRoot, rootDir))) {
    const src = readFileSync(rsFile, "utf8");
    const rsDir = dirname(rsFile);
    const crateDir = crateRootFor(rsFile);

    // Literal include_str!("...") / include_bytes!("...")
    for (const m of src.matchAll(/\binclude_(?:str|bytes)!\s*\(\s*"([^"]+)"\s*\)/g)) {
      const abs = normalize(resolve(rsDir, m[1]));
      const rel = relative(repoRoot, abs).replace(/\\/g, "/");
      if (!rel.startsWith("crates/") && !rel.startsWith("src-tauri/") && !rel.startsWith("..")) {
        externalDiscovered.add(rel);
      }
    }

    // Literal paths joined/concatenated onto env!("CARGO_MANIFEST_DIR")
    for (const m of src.matchAll(/env!\s*\(\s*"CARGO_MANIFEST_DIR"\s*\)[\s\S]{0,160}?"(\.\.[^"]*|\s*\/\.\.[^"]*)"/g)) {
      const rawRel = m[1].trim().replace(/^\/+/, "");
      // Skip ignored fixture-writer outputs (e2e/fixtures/{name}) — only non-template paths
      if (rawRel.includes("{")) continue;
      const abs = normalize(resolve(crateDir, rawRel));
      let rel = relative(repoRoot, abs).replace(/\\/g, "/");
      // Directory paths (e.g. "../../samples" or "../../samples/") represent files inside that directory
      if (rel === "samples" || rel.endsWith("/")) rel = `${rel.replace(/\/+$/, "")}/probe.stl`;
      if (rel === "" || rel === "." || rel.startsWith("crates/") || rel.startsWith("src-tauri/") || rel.startsWith("..")) {
        continue;
      }
      externalDiscovered.add(rel);
    }
  }
}

// Dynamic/macro paths the static scan cannot resolve on its own:
// - crates/lime-model-occt/src/text/fonts.rs: include_bytes!(concat!("../../../../public/fonts/model/", $name))
// - crates/lime-model-occt/tests/persistent_refs.rs: format!("{}/../../{path}", env!("CARGO_MANIFEST_DIR"))
const dynamicExternalInputs = [
  "public/fonts/model/Inter-Regular.ttf",
  "mcp/fixtures/model-4.0.0-fillets.lime",
  "mcp/fixtures/text-stroke-boxes-5.1.lime",
];
for (const p of dynamicExternalInputs) externalDiscovered.add(p);

ok("scanner discovered external Rust inputs", externalDiscovered.size >= 8, `found ${externalDiscovered.size}: ${[...externalDiscovered].join(", ")}`);
for (const extPath of [...externalDiscovered].sort()) {
  const res = classifyChanges({ files: [extPath] });
  ok(`discovered external Rust input classifies rust=true (${extPath})`, res.rust === true, JSON.stringify(res));
}

if (failed > 0) {
  process.exit(1);
}
console.log("what-changed: ok");
