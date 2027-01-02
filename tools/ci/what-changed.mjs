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
 * and, for the Windows and macOS jobs (CI C4, docs/ci-timings.md section 5):
 *   - `occt_windows` / `occt_macos`: the OCCT dynamic-link jobs. They run, in full, only when something they
 *     compile or read changed: a workspace crate in the dependency graph of the packages they test (from
 *     `cargo metadata`, see `occtCrateDirs`), a file those crates read from outside their folders, or the
 *     build setup. Otherwise nothing they test can have changed, and they are skipped.
 *   - `mcp_windows` / `mcp_macos`: the MCP server jobs on Windows and macOS.
 *   - `mcp_full`: those jobs also run lust's heavy `--opt` checks (recipe-opt, the `--opt` plugin corpus) and
 *     stage the Intel macOS lust package. Implies `recipes`.
 *   - `full`: the Platforms workflow (`--full`): only the Windows and macOS jobs, every test in them.
 *
 * Safety rule: if in doubt, run. Unknown paths, failed diffs, Cargo/toolchain/CI/tools-ci
 * edits, and pushes to `main` (for any code change) run everything. If `cargo metadata` fails,
 * the OCCT jobs run whenever the Rust jobs do. The one push to `main` that runs nothing more is a merge of exactly
 * the files its pull request was tested with (`alreadyTested`).
 *
 * Usage:
 *   node tools/ci/what-changed.mjs --base <sha> --head <sha> [--event pull_request|push|workflow_dispatch] [--github-output <path>] [--json]
 *   node tools/ci/what-changed.mjs --files "<path> <path>..." [--event pull_request]   classify these paths as a PR would
 *   node tools/ci/what-changed.mjs --full                                               the Platforms workflow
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

/**
 * The packages each OCCT dynamic-link job tests (`cargo test -p ...` in `.github/workflows/ci.yml`).
 * Windows also runs `lime-model-load`'s `bundled_layout` and `step_import` tests through the loaded bridge.
 */
export const OCCT_TESTED_PACKAGES = {
  windows: ["lime-model", "lime-model-occt", "lime-model-load"],
  macos: ["lime-model", "lime-model-occt"],
};

/**
 * Files outside those crates' folders that their code or tests read (include_bytes!, CARGO_MANIFEST_DIR joins).
 * Audited 2026-12-08; what-changed.test.mjs re-scans the crates and fails on a new one that is missing here.
 */
export const OCCT_EXTERNAL_INPUTS = [
  (p) => p.startsWith("public/fonts/model/"),
  (p) => p.startsWith("samples/") && !isMarkdown(p),
  (p) => p === "src/mesh-check.ts",
  (p) => p === "mcp/fixtures/model-4.0.0-fillets.lime",
  (p) => p === "mcp/fixtures/text-stroke-boxes-5.1.lime",
  (p) => p.startsWith("crates/lime-slice-core/tests/fixtures/"),
];

/** Changes that can change any build or test on Windows and macOS: the toolchain, the OCCT build, CI itself. */
function isPlatformBuildPath(p) {
  return (
    p === "Cargo.toml" ||
    p === "Cargo.lock" ||
    p.startsWith("rust-toolchain") ||
    p.startsWith(".cargo/") ||
    p.startsWith("tools/occt/") ||
    p.startsWith("third_party/") ||
    p === ".github/workflows/ci.yml" ||
    p === ".github/workflows/platforms.yml" ||
    p === "tools/ci/what-changed.mjs"
  );
}

/**
 * What lust's heavy checks on Windows and macOS (recipe-opt, the `--opt` plugin corpus, the Intel macOS
 * package) build or run against: lust's and zig's pins, the engine and the native addon, the recipe runners,
 * the recipe crate that recipes compile against, the corpus itself, and the release workflow that stages lust.
 */
function isMcpFullPath(p) {
  return (
    p.startsWith("tools/lust/") ||
    p.startsWith("mcp/engine") ||
    p.startsWith("mcp/native") ||
    p === "mcp/recipe.ts" ||
    p.startsWith("mcp/recipe-opt") ||
    p.startsWith("mcp/plugin-corpus") ||
    p.startsWith("mcp/fixtures/plugins/") ||
    p.startsWith("crates/lime-mcp-engine/") ||
    p.startsWith("crates/lime-recipe-runner/") ||
    p.startsWith("crates/lime-recipe/") ||
    p === ".github/workflows/release.yml" ||
    p === ".github/workflows/ci.yml" ||
    p === ".github/workflows/platforms.yml" ||
    p === "tools/ci/what-changed.mjs"
  );
}

/**
 * The workspace folders (repo-relative, each ending in "/") of every crate a job compiles when it runs
 * `cargo test -p <packages>`: each package, what it depends on (normal and build, transitively), and its
 * dev-dependencies with what they depend on. A dependency's own dev-dependencies are not built, so they are
 * not followed. `metadata` is `cargo metadata --no-deps --format-version 1`, where path dependencies carry
 * `path`. Returns null when the metadata cannot be read; the OCCT jobs then run (fail closed).
 */
export function occtCrateDirs(metadata, packages) {
  try {
    const root = normPath(metadata.workspace_root).replace(/\/+$/, "");
    const lowerRoot = root.toLowerCase();
    const byName = new Map(metadata.packages.map((pkg) => [pkg.name, pkg]));
    const dirs = new Set();
    const rel = (abs) => {
      const n = normPath(abs).replace(/\/+$/, "");
      if (!n.toLowerCase().startsWith(`${lowerRoot}/`)) {
        throw new Error(`${abs} is outside the repository`);
      }
      return `${n.slice(root.length + 1)}/`;
    };
    const seen = new Set();
    const visit = (pkg) => {
      if (seen.has(pkg.name)) return;
      seen.add(pkg.name);
      dirs.add(rel(normPath(pkg.manifest_path).replace(/\/Cargo\.toml$/, "")));
      for (const dep of pkg.dependencies ?? []) {
        if (dep.path && dep.kind !== "dev") follow(dep);
      }
    };
    const follow = (dep) => {
      const pkg = byName.get(dep.name);
      if (pkg) visit(pkg);
      else dirs.add(rel(dep.path)); // a path dependency outside the workspace members still counts
    };
    for (const name of packages) {
      const pkg = byName.get(name);
      if (!pkg) throw new Error(`package ${name} is not in the workspace`);
      visit(pkg);
      for (const dep of pkg.dependencies ?? []) {
        if (dep.path && dep.kind === "dev") follow(dep);
      }
    }
    return [...dirs].sort();
  } catch {
    return null;
  }
}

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
export function classifyChanges({
  files = [],
  eventName = "pull_request",
  diffFailed = false,
  bumpOnly = false,
  occtDirs = null,
  full = false,
} = {}) {
  if (full) {
    // The Platforms workflow: every Windows and macOS job with every test in it, and no Linux job.
    return {
      code: false,
      rust: false,
      mcp: false,
      macos: false,
      recipes: true,
      bump: false,
      occt_windows: true,
      occt_macos: true,
      mcp_windows: true,
      mcp_macos: true,
      mcp_full: true,
      full: true,
      reasons: ["full"],
    };
  }
  if (diffFailed || !Array.isArray(files)) {
    return {
      code: true,
      rust: true,
      mcp: true,
      macos: true,
      recipes: true,
      bump: false,
      occt_windows: true,
      occt_macos: true,
      mcp_windows: true,
      mcp_macos: true,
      mcp_full: true,
      full: false,
      reasons: ["diff-failed-or-missing-base"],
    };
  }

  let code = false;
  let rust = false;
  let mcp = false;
  let macos = false;
  let recipes = false;
  let mcpFull = false;
  // The OCCT dynamic-link jobs' crate folders; null (no graph) runs them whenever the Rust jobs run.
  const occtWin = { changed: false, dirs: occtDirs?.windows ?? null };
  const occtMac = { changed: false, dirs: occtDirs?.macos ?? null };
  const reasons = new Set();

  const paths = expandChangedPaths(files);

  for (const p of paths) {
    if (isDocsOnly(p)) continue;

    code = true;
    if (isRecipesPath(p)) recipes = true;
    if (isMcpFullPath(p)) {
      mcpFull = true;
      reasons.add(`mcp-full:${p}`);
    }
    for (const [os, occt] of [["windows", occtWin], ["macos", occtMac]]) {
      if (
        isPlatformBuildPath(p) ||
        OCCT_EXTERNAL_INPUTS.some((match) => match(p)) ||
        (occt.dirs !== null && occt.dirs.some((dir) => p.startsWith(dir)))
      ) {
        occt.changed = true;
        reasons.add(`occt-${os}:${p}`);
      }
    }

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
    mcpFull = true;
    occtWin.changed = true;
    occtMac.changed = true;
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
      occt_windows: false,
      occt_macos: false,
      mcp_windows: false,
      mcp_macos: false,
      mcp_full: false,
      full: false,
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
    mcpFull = true;
    occtWin.changed = true;
    occtMac.changed = true;
    reasons.add("event:workflow_dispatch");
  }

  // The lust --opt checks run in the step that `recipes` turns on.
  if (mcpFull) recipes = true;

  const occtRuns = (occt) => occt.dirs === null || occt.changed;

  return {
    code,
    rust,
    mcp,
    macos,
    recipes,
    bump,
    occt_windows: rust && occtRuns(occtWin),
    occt_macos: rust && macos && occtRuns(occtMac),
    mcp_windows: mcp,
    mcp_macos: mcp && macos,
    mcp_full: mcp && mcpFull,
    full: false,
    reasons: [...reasons],
  };
}

/** Files that fill the caches: pull requests read main's, so a change to one of these has to run on main. */
const fillsCaches = (p) =>
  p.startsWith("tools/occt/") || p.startsWith("tools/lust/") || p === "rust-toolchain.toml" || p === ".github/workflows/ci.yml";

/**
 * Whether a push to main only merges files that its pull request was tested with, and why (not). Any doubt is a no.
 * @param {object} facts
 * @param {string} facts.eventName
 * @param {string} facts.before - Where main was before the push (`github.event.before`).
 * @param {string[]} facts.parents - The parents of the pushed commit.
 * @param {string} facts.tree - The pushed commit's files, as git's hash of them.
 * @param {string} facts.testedTree - The same of its second parent, the pull request's last commit.
 * @param {object[] | null} facts.runs - ci.yml's pull_request runs for that commit, as GitHub lists them; null: no answer.
 * @param {string[] | null} facts.files - Paths changed since `before`; null: the diff failed.
 * @param {string} facts.lockDiff - `git diff` of Cargo.lock since `before`.
 */
export function alreadyTested({ eventName, before, parents, tree, testedTree, runs, files, lockDiff }) {
  const no = (reason) => ({ yes: false, reason });
  if (eventName !== "push") return no("not a push");
  if (parents?.length !== 2) return no("not a merge of one pull request");
  if (!before || parents[0] !== before) return no("the push brought more than this merge");
  if (!tree || tree !== testedTree) return no("main had moved since the pull request was tested");
  const own = runs?.filter((run) => run.head_sha === parents[1] && run.event === "pull_request");
  if (!own?.length) return no("no run of the pull request was found");
  const last = own.reduce((a, b) => (b.run_number > a.run_number ? b : a));
  if (last.status !== "completed" || last.conclusion !== "success") return no(`run ${last.id} of the pull request is ${last.conclusion || last.status}`);
  if (!files) return no("the diff failed");
  const cache = files.find(fillsCaches) ?? (/^[+-]checksum = /m.test(lockDiff) ? "Cargo.lock, an outside dependency" : undefined);
  if (cache) return no(`main's caches need a run: ${cache}`);
  return { yes: true, reason: `same files as ${parents[1].slice(0, 8)}, tested in run ${last.id}` };
}

/**
 * Predict which CI jobs would be skipped for a PR given a classification result.
 * Used by the C2 report script on historical PRs.
 */
export function skippedJobsFor(result) {
  const skipped = [];
  if (!result.code && !result.full) {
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
  // A result from before C4 has no platform flags: the platform jobs then ran with the Rust and MCP jobs.
  const occtWindows = result.occt_windows ?? result.rust;
  const occtMacos = result.occt_macos ?? (result.rust && result.macos);
  const mcpWindows = result.mcp_windows ?? result.mcp;
  const mcpMacos = result.mcp_macos ?? (result.mcp && result.macos);
  if (!result.rust) skipped.push("rust-tests", "rust-tests-occt", "rust-clippy", "rust-tauri");
  if (!occtWindows) skipped.push("occt-windows");
  if (!occtMacos) skipped.push("occt-macos");
  if (!result.mcp) skipped.push("rust-mcp-occt", "rust-folded-occt", "rust-ribs-occt", "mcp");
  if (!mcpWindows) skipped.push("mcp-windows");
  if (!mcpMacos) skipped.push("mcp-macos");
  if (!result.code) skipped.push("ui", "smoke", "bench"); // the Platforms workflow
  return skipped;
}

/** The OCCT jobs' crate folders from `cargo metadata`, or null if cargo cannot say (they then run). */
function readOcctDirs() {
  let metadata;
  try {
    metadata = JSON.parse(
      execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
  } catch (err) {
    process.stderr.write(`what-changed: cargo metadata failed (${err.message}); the OCCT jobs run whenever Rust does\n`);
    return null;
  }
  return {
    windows: occtCrateDirs(metadata, OCCT_TESTED_PACKAGES.windows),
    macos: occtCrateDirs(metadata, OCCT_TESTED_PACKAGES.macos),
  };
}

/** `alreadyTested` with the facts from git and GitHub. */
function askAlreadyTested({ eventName, before, head, files }) {
  const run = (program, ...args) => execFileSync(program, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] }).trim();
  try {
    const [, ...parents] = run("git", "rev-list", "--parents", "-n", "1", head).split(" ");
    const facts = { eventName, before, parents, files, runs: null };
    if (parents.length === 2 && files) {
      facts.tree = run("git", "rev-parse", `${head}^{tree}`);
      facts.testedTree = run("git", "rev-parse", `${head}^2^{tree}`);
      facts.lockDiff = run("git", "diff", "-U0", before, head, "--", "Cargo.lock");
      const list = `repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?head_sha=${parents[1]}&event=pull_request`;
      facts.runs = JSON.parse(run("gh", "api", list)).workflow_runs;
    }
    return alreadyTested(facts);
  } catch (err) {
    return { yes: false, reason: `the lookup failed (${err.message.split("\n")[0]})` };
  }
}

function runCli() {
  const args = process.argv.slice(2);
  let base = "";
  let head = "HEAD";
  let eventName = process.env.GITHUB_EVENT_NAME || "pull_request";
  let githubOutput = "";
  let asJson = false;
  let full = false;
  let given = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--base") base = args[++i] ?? "";
    else if (a === "--head") head = args[++i] ?? "HEAD";
    else if (a === "--event") eventName = args[++i] ?? eventName;
    else if (a === "--github-output") githubOutput = args[++i] ?? "";
    else if (a === "--json") asJson = true;
    else if (a === "--full") full = true;
    else if (a === "--files") given = (args[++i] ?? "").split(/\s+/).filter(Boolean);
  }

  let diffFailed = false;
  let files = [];
  let bumpOnly = false;

  if (full) {
    // The Platforms workflow: no diff to read.
  } else if (given) {
    // Paths given by hand (a manual CI run's `changed` input): classified as they are, never a bump.
    files = given;
    diffFailed = files.length === 0;
  } else if (!base) {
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

  if (!full && !given && !diffFailed) {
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

  const occtDirs = full || diffFailed ? null : readOcctDirs();
  const tested = !full && !given && eventName === "push" ? askAlreadyTested({ eventName, before: base, head, files: diffFailed ? null : files }) : null;
  const result = tested?.yes
    ? { ...classifyChanges({ files: [] }), reasons: ["already-tested"] }
    : classifyChanges({ files, eventName, diffFailed, bumpOnly, occtDirs, full });
  if (tested) {
    const line = tested.yes ? `Skipped: ${tested.reason}` : `Not skipped as already tested: ${tested.reason}`;
    process.stderr.write(`${line}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`, "utf8");
  }

  if (githubOutput) {
    const lines = [
      `code=${result.code}`,
      `rust=${result.rust}`,
      `mcp=${result.mcp}`,
      `macos=${result.macos}`,
      `recipes=${result.recipes}`,
      `bump=${result.bump}`,
      `occt_windows=${result.occt_windows}`,
      `occt_macos=${result.occt_macos}`,
      `mcp_windows=${result.mcp_windows}`,
      `mcp_macos=${result.mcp_macos}`,
      `mcp_full=${result.mcp_full}`,
      `full=${result.full}`,
    ];
    appendFileSync(githubOutput, `${lines.join("\n")}\n`, "utf8");
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ...result, occtDirs }, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Code changed: ${result.code}, Rust: ${result.rust}, MCP: ${result.mcp}, macOS-relevant: ${result.macos}, version bump only: ${result.bump}, plugin corpus: ${result.recipes}\n` +
        `Windows and macOS: OCCT link Windows ${result.occt_windows}, OCCT link macOS ${result.occt_macos}, MCP Windows ${result.mcp_windows}, MCP macOS ${result.mcp_macos}, lust --opt and Intel lust ${result.mcp_full}, full (Platforms) ${result.full}\n` +
        `OCCT crate folders: Windows ${occtDirs?.windows?.join(" ") ?? "(unknown)"}; macOS ${occtDirs?.macos?.join(" ") ?? "(unknown)"}\n` +
        `Reasons: ${result.reasons.join(" ") || "(none)"}\n`,
    );
  }
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  runCli();
}
