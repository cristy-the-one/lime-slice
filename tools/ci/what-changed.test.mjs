/**
 * Pure unit tests for `tools/ci/what-changed.mjs` (CI C2).
 *
 * Run: `node tools/ci/what-changed.test.mjs`
 */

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
  "src/ only skips rust-tests, rust-clippy, rust-tauri, occt-windows, occt-macos, mcp-macos",
  skippedJobsFor(classifyChanges({ files: ["src/viewer/camera.ts"] })).join(",") ===
    "rust-tests,rust-clippy,rust-tauri,occt-windows,occt-macos,mcp-macos",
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

// 7. Cargo.toml, Cargo.lock, toolchain, .github/, tools/ci/ run everything
for (const allPath of [
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  ".cargo/config.toml",
  ".github/workflows/ci.yml",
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

// 11. Pushes to main run everything (for any code change)
assertFlags("push to main (src/ only)", classifyChanges({ files: ["src/viewer/camera.ts"], eventName: "push" }), {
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

if (failed > 0) {
  process.exit(1);
}
console.log("what-changed: ok");
