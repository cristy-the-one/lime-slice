#!/usr/bin/env node
/**
 * Pure change classifier for `.github/workflows/ci.yml`'s `changes` ("what changed") job.
 *
 * Given a list of changed repository-relative paths (plain paths or `git diff --name-status`
 * lines, so renames always inspect BOTH old and new paths), decides which CI job groups need
 * to run:
 *   - `code`:    any non-docs, non-bump change (gates `ui`, `smoke`, `bench`, and the gate jobs)
 *   - `rust`:    Rust workspace tests, clippy, Tauri build, and OCCT dynamic-link jobs
 *   - `mcp`:     MCP server jobs (Linux/Windows/macOS) and the 3 real-OCCT MCP jobs
 *   - `macos`:   macOS-relevant native/engine/build changes (`occt-macos`, `mcp-macos`)
 *   - `recipes`: plugin corpus + zig `--opt` checks
 *   - `bump`:    version-bump-only change (handled externally via `tools/ci/bump-only.mjs`)
 *
 * Safety rule: if in doubt, run. Unknown paths, failed diffs, Cargo/toolchain/CI/tools-ci
 * edits, and pushes to `main` (for any code change) run everything.
 *
 * Usage:
 *   node tools/ci/what-changed.mjs --base <sha> --head <sha> [--event pull_request|push|workflow_dispatch] [--github-output <path>] [--json]
 */

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Non-Rust files outside `crates/` and `src-tauri/` that Rust code or Rust tests read
 * via `include_str!`, `include_bytes!`, `build.rs`, or runtime `fs::read` (audited in C2).
 * Each entry specifies whether it also affects `macos` (OCCT bridge tests on macOS) or `recipes`.
 */
export const RUST_EXTERNAL_INPUTS = [
  { match: (p) => p.startsWith("public/fonts/model/"), macos: true, recipes: false },
  { match: (p) => p === "src/recipe/host.ts", macos: false, recipes: true },
  { match: (p) => p === "src/ui/stage-labels.json", macos: false, recipes: false },
  { match: (p) => p === "src/mesh-check.ts", macos: true, recipes: false },
  { match: (p) => p === "tools/fixtures/vent-graphs.json", macos: false, recipes: false },
  { match: (p) => p === "mcp/fixtures/model-4.0.0-fillets.lime", macos: true, recipes: false },
  { match: (p) => p === "mcp/fixtures/text-stroke-boxes-5.1.lime", macos: true, recipes: false },
  { match: (p) => p === "e2e/fixtures/sim-study-box.json", macos: false, recipes: false },
  { match: (p) => p.startsWith("samples/") && !isMarkdown(p), macos: true, recipes: false },
];

function normPath(raw) {
  return String(raw ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function isMarkdown(p) {
  return p.toLowerCase().endsWith(".md");
}

function isDocsOnly(p) {
  // tools/readme-media makes the README's pictures by hand (docs/readme-media.md). No job runs it and the
  // typecheck covers src/ only, so a change there is documentation, like the pictures it writes.
  return p === "" || p.startsWith("docs/") || isMarkdown(p) || p.startsWith("tools/readme-media/");
}

/**
 * Expand plain paths or `git diff --name-status` lines (including renames `R100\told\tnew`
 * and copies `C100\told\tnew`) into individual normalized repo-relative paths.
 */
export function expandChangedPaths(entries) {
  const out = [];
  for (const raw of entries) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed) continue;
    const tabParts = trimmed.split("\t");
    if (tabParts.length >= 2 && /^[ACDMRTUXB]\d*$/.test(tabParts[0])) {
      for (const p of tabParts.slice(1)) {
        const n = normPath(p);
        if (n) out.push(n);
      }
      continue;
    }
    const n = normPath(trimmed);
    if (n) out.push(n);
  }
  return out;
}

function isRunEverythingPath(p) {
  // tools/ci/bundle-budget.json is frontend data (handled as frontend config below);
  // every other file under tools/ci/ runs everything.
  if (p === "tools/ci/bundle-budget.json") return false;
  return (
    p === "Cargo.toml" ||
    p === "Cargo.lock" ||
    p.startsWith("rust-toolchain") ||
    p.startsWith(".cargo/") ||
    p.startsWith(".config/") ||
    p.startsWith(".github/") ||
    p.startsWith("tools/ci/") ||
    p.startsWith("tools/occt/") ||
    p.startsWith("tools/lust/") ||
    p.startsWith("tools/mcp/") ||
    p.startsWith("third_party/") ||
    p === "package-lock.json"
  );
}

// The plugin corpus (docs/plan-recipe-plugins.md D12, milestone 9) runs when something an old plugin builds
// or runs against changed: lust's pin, the lime-recipe crate, the recipe host, the op JSON the session and
// src/modeling answer with, or the corpus itself. About 15 s in the MCP jobs, which already build lust.
function isRecipesPath(p) {
  return (
    p.startsWith("tools/lust/") ||
    p.startsWith("crates/lime-recipe") ||
    p === "tools/mcp/bundle.mjs" ||
    p.startsWith("mcp/fixtures/plugins/") ||
    p.startsWith("mcp/recipe") ||
    p.startsWith("mcp/plugin") ||
    p === "mcp/session.ts" ||
    p.startsWith("mcp/session/") ||
    p === "mcp/refusals.ts" ||
    p.startsWith("src/recipe/") ||
    p.startsWith("src/modeling/") ||
    p.startsWith("src/model-tree") ||
    p.startsWith("src/plugin-step") ||
    p === ".github/workflows/ci.yml"
  );
}

// The macOS jobs run only when something that can behave differently on macOS changed: native code,
// the build, the engine's loading, or CI itself. macOS runners are scarce, and queued macOS jobs were
// cancelled with no runner several times on 2026-11-02 while TypeScript-only PRs waited on them.
function isMacosMcpPath(p) {
  return p.startsWith("mcp/native") || p.startsWith("mcp/engine") || p.startsWith("mcp/recipe");
}

function isFrontendConfigPath(p) {
  return (
    p === "package.json" ||
    p === "tools/ci/bundle-budget.json" ||
    p === "index.html" ||
    p === "vite.config.ts" ||
    p === "tsconfig.json" ||
    p === "tsconfig.lint.json" ||
    p === "eslint.config.js" ||
    p === "tools/unit-tests.txt" ||
    (p.startsWith("public/") && !p.startsWith("public/fonts/model/"))
  );
}

/**
 * Pure decision function.
 * @param {object} opts
 * @param {string[]} [opts.files] - Changed paths (or `--name-status` lines).
 * @param {string} [opts.eventName] - GitHub event name (`pull_request`, `push`, `workflow_dispatch`).
 * @param {boolean} [opts.diffFailed] - True when `git diff` failed or `BASE` commit is missing.
 * @param {boolean} [opts.bumpOnly] - True when `tools/ci/bump-only.mjs` confirmed a version-bump-only diff.
 */
export function classifyChanges({ files = [], eventName = "pull_request", diffFailed = false, bumpOnly = false } = {}) {
  if (diffFailed || !Array.isArray(files)) {
    return {
      code: true,
      rust: true,
      mcp: true,
      macos: true,
      recipes: true,
      bump: false,
      reasons: ["diff-failed-or-missing-base"],
    };
  }

  let code = false;
  let rust = false;
  let mcp = false;
  let macos = false;
  let recipes = false;
  const reasons = new Set();

  const paths = expandChangedPaths(files);

  for (const p of paths) {
    if (isDocsOnly(p)) continue;

    code = true;
    if (isRecipesPath(p)) recipes = true;

    // 1. Always-run-everything paths (Cargo, toolchain, CI, tools/ci, package manifests, etc.)
    if (isRunEverythingPath(p)) {
      rust = true;
      mcp = true;
      macos = true;
      recipes = true;
      reasons.add(`all:${p}`);
      continue;
    }

    // 2. Rust workspace / Tauri (non-Markdown files; Markdown was already skipped above)
    if (p.startsWith("crates/") || p.startsWith("src-tauri/")) {
      rust = true;
      mcp = true;
      macos = true;
      reasons.add("rust-crate");
      continue;
    }

    // 3. Non-Rust files read by Rust code/tests (include_str!, include_bytes!, runtime fixtures/samples)
    const extInput = RUST_EXTERNAL_INPUTS.find((entry) => entry.match(p));
    if (extInput) {
      rust = true;
      mcp = true;
      if (extInput.macos) macos = true;
      if (extInput.recipes) recipes = true;
      reasons.add(`rust-input:${p}`);
      continue;
    }

    // 4. Frontend `src/` (excluding the Rust-read files handled in step 3)
    if (p.startsWith("src/")) {
      mcp = true;
      reasons.add("src");
      continue;
    }

    // 5. MCP TypeScript server/tests/fixtures (excluding Rust-read `.lime` fixtures in step 3)
    if (p.startsWith("mcp/")) {
      mcp = true;
      if (isMacosMcpPath(p)) macos = true;
      reasons.add("mcp");
      continue;
    }

    // 6. E2E fixtures (some MCP tests read `e2e/fixtures/*`) vs E2E specs/config
    if (p.startsWith("e2e/fixtures/")) {
      mcp = true;
      reasons.add("e2e-fixtures");
      continue;
    }
    if (p.startsWith("e2e/") || p === "playwright.config.ts") {
      reasons.add("e2e");
      continue;
    }

    // 7. Known frontend/tooling config
    if (isFrontendConfigPath(p)) {
      mcp = true;
      reasons.add("frontend-config");
      continue;
    }

    // 8. Unknown path: if in doubt, run everything.
    rust = true;
    mcp = true;
    macos = true;
    recipes = true;
    reasons.add(`unknown:${p}`);
  }

  // Version bump only: skip every heavy job (verified by bump-only.mjs).
  let bump = false;
  if (code && bumpOnly) {
    return {
      code: false,
      rust: false,
      mcp: false,
      macos: false,
      recipes: false,
      bump: true,
      reasons: ["bump-only"],
    };
  }

  // Pushes to main run Rust and MCP for any code change, while leaving macOS and recipes
  // to the path rules (macOS runners are scarce). Manual workflow_dispatch runs everything.
  if (code && eventName === "push") {
    rust = true;
    mcp = true;
    reasons.add("event:push");
  } else if (code && eventName === "workflow_dispatch") {
    rust = true;
    mcp = true;
    macos = true;
    recipes = true;
    reasons.add("event:workflow_dispatch");
  }

  return {
    code,
    rust,
    mcp,
    macos,
    recipes,
    bump,
    reasons: [...reasons],
  };
}

/**
 * Predict which CI jobs would be skipped for a PR given a classification result.
 * Used by the C2 report script on historical PRs.
 */
export function skippedJobsFor(result) {
  const skipped = [];
  if (!result.code) {
    return [
      "rust-tests",
      "rust-tests-occt",
      "rust-mcp-occt",
      "rust-folded-occt",
      "rust-ribs-occt",
      "rust-clippy",
      "rust-tauri",
      "occt-windows",
      "occt-macos",
      "ui",
      "smoke",
      "mcp",
      "mcp-windows",
      "mcp-macos",
      "bench",
    ];
  }
  if (!result.rust) {
    skipped.push("rust-tests", "rust-tests-occt", "rust-clippy", "rust-tauri", "occt-windows", "occt-macos");
  } else if (!result.macos) {
    skipped.push("occt-macos");
  }
  if (!result.mcp) {
    skipped.push("rust-mcp-occt", "rust-folded-occt", "rust-ribs-occt", "mcp", "mcp-windows", "mcp-macos");
  } else if (!result.macos) {
    skipped.push("mcp-macos");
  }
  return skipped;
}

function runCli() {
  const args = process.argv.slice(2);
  let base = "";
  let head = "HEAD";
  let eventName = process.env.GITHUB_EVENT_NAME || "pull_request";
  let githubOutput = "";
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--base") base = args[++i] ?? "";
    else if (a === "--head") head = args[++i] ?? "HEAD";
    else if (a === "--event") eventName = args[++i] ?? eventName;
    else if (a === "--github-output") githubOutput = args[++i] ?? "";
    else if (a === "--json") asJson = true;
  }

  let diffFailed = false;
  let files = [];
  let bumpOnly = false;

  if (!base) {
    diffFailed = true;
  } else {
    try {
      execFileSync("git", ["cat-file", "-e", `${base}^{commit}`], { stdio: "ignore" });
      // `--no-renames` emits both the deleted old path and the added new path for renames.
      const raw = execFileSync("git", ["diff", "--no-renames", "--name-only", `${base}...${head}`], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      });
      files = raw.split(/\r?\n/).filter(Boolean);
    } catch {
      diffFailed = true;
    }
  }

  if (!diffFailed) {
    const prelim = classifyChanges({ files, eventName: "pull_request", diffFailed: false, bumpOnly: false });
    if (prelim.code) {
      try {
        const out = execFileSync(process.execPath, ["tools/ci/bump-only.mjs", base, head], {
          encoding: "utf8",
        }).trim();
        bumpOnly = out === "true";
      } catch {
        bumpOnly = false;
      }
    }
  }

  const result = classifyChanges({ files, eventName, diffFailed, bumpOnly });

  if (githubOutput) {
    const lines = [
      `code=${result.code}`,
      `rust=${result.rust}`,
      `mcp=${result.mcp}`,
      `macos=${result.macos}`,
      `recipes=${result.recipes}`,
      `bump=${result.bump}`,
    ];
    appendFileSync(githubOutput, `${lines.join("\n")}\n`, "utf8");
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Code changed: ${result.code}, Rust: ${result.rust}, MCP: ${result.mcp}, macOS-relevant: ${result.macos}, version bump only: ${result.bump}, plugin corpus: ${result.recipes}\n`,
    );
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  runCli();
}
