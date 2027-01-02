/**
 * Pure unit tests for `tools/ci/what-changed.mjs` (CI C2).
 *
 * Run: `node tools/ci/what-changed.test.mjs`
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { alreadyTested, classifyChanges, expandChangedPaths, OCCT_TESTED_PACKAGES, occtCrateDirs, skippedJobsFor } from "./what-changed.mjs";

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
// Every file a crate reads outside its own folder, other crates' folders included (for the OCCT jobs' rule).
const crossReads = [];
for (const rootDir of ["crates", "src-tauri"]) {
  for (const rsFile of walkRs(join(repoRoot, rootDir))) {
    const src = readFileSync(rsFile, "utf8");
    const rsDir = dirname(rsFile);
    const crateDir = crateRootFor(rsFile);
    const crateRel = `${relative(repoRoot, crateDir).replace(/\\/g, "/")}/`;
    const noteRead = (rel) => {
      if (rel !== "" && !rel.startsWith("..") && !rel.startsWith(crateRel)) {
        crossReads.push({ crate: crateRel, file: relative(repoRoot, rsFile).replace(/\\/g, "/"), path: rel });
      }
    };

    // Literal include_str!("...") / include_bytes!("...")
    for (const m of src.matchAll(/\binclude_(?:str|bytes)!\s*\(\s*"([^"]+)"\s*\)/g)) {
      const abs = normalize(resolve(rsDir, m[1]));
      const rel = relative(repoRoot, abs).replace(/\\/g, "/");
      noteRead(rel);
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
      noteRead(rel);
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

// ---------------------------------------------------------------------------------------------------------------
// C4: the Windows and macOS jobs.

// 14. The OCCT jobs' crate folders come from the dependency graph: each tested package, its normal and build
//     dependencies (transitively), and its own dev-dependencies; a dependency's dev-dependencies are not built.
const fakeMeta = {
  workspace_root: "D:\\repo",
  packages: [
    { name: "a", manifest_path: "D:\\repo\\crates\\a\\Cargo.toml", dependencies: [{ name: "b", path: "D:\\repo\\crates\\b" }, { name: "t", path: "D:\\repo\\crates\\t", kind: "dev" }] },
    { name: "b", manifest_path: "D:\\repo\\crates\\b\\Cargo.toml", dependencies: [{ name: "c", path: "D:\\repo\\crates\\c", kind: "build" }, { name: "x", path: "D:\\repo\\crates\\x", kind: "dev" }, { name: "serde" }] },
    { name: "c", manifest_path: "D:\\repo\\crates\\c\\Cargo.toml", dependencies: [] },
    { name: "t", manifest_path: "D:\\repo\\crates\\t\\Cargo.toml", dependencies: [{ name: "v", path: "D:\\repo\\third_party\\v" }] },
    { name: "x", manifest_path: "D:\\repo\\crates\\x\\Cargo.toml", dependencies: [] },
    { name: "lonely", manifest_path: "D:\\repo\\crates\\lonely\\Cargo.toml", dependencies: [] },
  ],
};
ok(
  "occtCrateDirs follows normal, build and the root's dev dependencies, not a dependency's dev dependencies",
  JSON.stringify(occtCrateDirs(fakeMeta, ["a"])) === JSON.stringify(["crates/a/", "crates/b/", "crates/c/", "crates/t/", "third_party/v/"]),
  JSON.stringify(occtCrateDirs(fakeMeta, ["a"])),
);
ok("occtCrateDirs: an unknown package fails closed (null)", occtCrateDirs(fakeMeta, ["nope"]) === null);
ok("occtCrateDirs: unreadable metadata fails closed (null)", occtCrateDirs({}, ["a"]) === null);
ok(
  "occtCrateDirs: a path dependency outside the repository fails closed (null)",
  occtCrateDirs({ workspace_root: "/r", packages: [{ name: "a", manifest_path: "/r/a/Cargo.toml", dependencies: [{ name: "o", path: "/elsewhere/o" }] }] }, ["a"]) === null,
);

// The repository's own graph, when cargo is here (it is on the CI runner and on a developer's machine).
let repoOcctDirs = null;
try {
  const meta = JSON.parse(
    execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      // On a CI runner the image's stable cargo reads the manifests; rust-toolchain.toml would install 1.88 first.
      env: process.env.CI ? { ...process.env, RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN || "stable" } : process.env,
    }),
  );
  repoOcctDirs = {
    windows: occtCrateDirs(meta, OCCT_TESTED_PACKAGES.windows),
    macos: occtCrateDirs(meta, OCCT_TESTED_PACKAGES.macos),
  };
} catch {
  console.log("what-changed: cargo metadata unavailable, the repository graph checks are skipped");
}
if (repoOcctDirs) {
  for (const os of ["windows", "macos"]) {
    const dirs = repoOcctDirs[os];
    ok(`the ${os} OCCT graph is readable`, Array.isArray(dirs), String(dirs));
    for (const pkg of OCCT_TESTED_PACKAGES[os]) {
      ok(`the ${os} OCCT graph has ${pkg}`, dirs?.includes(`crates/${pkg}/`), JSON.stringify(dirs));
    }
  }
  ok(
    "every macOS OCCT crate is a Windows one",
    repoOcctDirs.macos?.every((dir) => repoOcctDirs.windows?.includes(dir)),
    JSON.stringify(repoOcctDirs),
  );
  // Every file that an OCCT job builds or tests reads from outside its crate's folder runs that job: any read
  // in a tested package, and a read in the library code (src/, build.rs) of any other crate in its graph.
  for (const os of ["windows", "macos"]) {
    for (const { crate, file, path } of crossReads) {
      if (!repoOcctDirs[os]?.includes(crate)) continue;
      const tested = OCCT_TESTED_PACKAGES[os].some((pkg) => crate === `crates/${pkg}/`);
      const built = file.startsWith(`${crate}src/`) || file === `${crate}build.rs`;
      if (!tested && !built) continue;
      // src/slice/tests.rs and the like are compiled only for that crate's own tests.
      if (!tested && /(?:^|\/)tests?\.rs$|\/tests\//.test(file.slice(crate.length))) continue;
      const res = classifyChanges({ files: [path], occtDirs: repoOcctDirs });
      ok(`${crate} reads ${path}: a change to it runs the ${os} OCCT job`, res[`occt_${os}`] === true, JSON.stringify(res));
    }
    for (const path of ["public/fonts/model/Inter-Regular.ttf", "mcp/fixtures/model-4.0.0-fillets.lime", "mcp/fixtures/text-stroke-boxes-5.1.lime"]) {
      const res = classifyChanges({ files: [path], occtDirs: repoOcctDirs });
      ok(`lime-model-occt reads ${path}: a change to it runs the ${os} OCCT job`, res[`occt_${os}`] === true, JSON.stringify(res));
    }
  }
}

// 15. The OCCT jobs run in full when their graph, their inputs or the build changed, and are skipped otherwise.
const graph = {
  windows: ["crates/lime-model-load/", "crates/lime-model-occt/", "crates/lime-model/", "crates/lime-recipe/", "crates/lime-slice-core/"],
  macos: ["crates/lime-model-load/", "crates/lime-model-occt/", "crates/lime-model/", "crates/lime-recipe/"],
};
const occt = (files, extra = {}) => classifyChanges({ files, occtDirs: graph, ...extra });
assertFlags("a crate outside the OCCT graph skips both OCCT jobs", occt(["crates/lime-sim/src/lib.rs"]), {
  rust: true,
  occt_windows: false,
  occt_macos: false,
  mcp_windows: true,
  mcp_macos: true,
});
assertFlags("src-tauri skips both OCCT jobs", occt(["src-tauri/src/main.rs"]), { rust: true, occt_windows: false, occt_macos: false });
assertFlags("lime-slice-core (a dev-dependency of lime-model-load) runs only the Windows OCCT job", occt(["crates/lime-slice-core/src/lib.rs"]), {
  occt_windows: true,
  occt_macos: false,
});
assertFlags("lime-slice-core's STEP fixtures run both (lime-model-occt's mesh_quality reads them)", occt(["crates/lime-slice-core/tests/fixtures/duck-plate.step"]), {
  occt_windows: true,
  occt_macos: true,
});
for (const p of [
  "crates/lime-model-occt/cpp/kernel.cpp",
  "crates/lime-model-occt/build.rs",
  "crates/lime-model-occt/src/lib.rs",
  "crates/lime-model/src/lib.rs",
  "crates/lime-model-load/src/lib.rs",
  "crates/lime-recipe/src/lib.rs",
  "Cargo.lock",
  "Cargo.toml",
  "rust-toolchain.toml",
  ".cargo/config.toml",
  "tools/occt/install.py",
  "third_party/occt/patch.diff",
  ".github/workflows/ci.yml",
  ".github/workflows/platforms.yml",
  "tools/ci/what-changed.mjs",
  "samples/step_cube.step",
  "src/mesh-check.ts",
  "public/fonts/model/Inter-Regular.ttf",
]) {
  assertFlags(`${p} runs both OCCT jobs`, occt([p]), { occt_windows: true, occt_macos: true });
}
assertFlags("an unknown path runs both OCCT jobs", occt(["weird/thing.bin"]), { occt_windows: true, occt_macos: true, mcp_full: true });
assertFlags("docs only runs no OCCT job", occt(["docs/ci-timings.md", "crates/lime-model-occt/README.md"]), { occt_windows: false, occt_macos: false });
assertFlags("src/ only runs no OCCT job", occt(["src/viewer/camera.ts"]), { occt_windows: false, occt_macos: false, mcp_windows: true, mcp_macos: false });
assertFlags("no graph (cargo metadata failed): the OCCT jobs follow Rust", occt(["crates/lime-sim/src/lib.rs"], { occtDirs: null }), {
  occt_windows: true,
  occt_macos: true,
});
assertFlags("no graph and no Rust change: no OCCT job", occt(["src/viewer/camera.ts"], { occtDirs: null }), { occt_windows: false, occt_macos: false });
assertFlags("a push to main follows the graph", occt(["crates/lime-sim/src/lib.rs"], { eventName: "push" }), { rust: true, occt_windows: false, occt_macos: false });
assertFlags("a manual run with no paths runs every platform check", occt(["crates/lime-sim/src/lib.rs"], { eventName: "workflow_dispatch" }), {
  occt_windows: true,
  occt_macos: true,
  mcp_full: true,
});
assertFlags("a failed diff runs every platform check", classifyChanges({ diffFailed: true, occtDirs: graph }), {
  occt_windows: true,
  occt_macos: true,
  mcp_windows: true,
  mcp_macos: true,
  mcp_full: true,
  full: false,
});
assertFlags("a version bump runs no platform job", occt(["package.json", "Cargo.toml", "Cargo.lock"], { bumpOnly: true }), {
  occt_windows: false,
  occt_macos: false,
  mcp_windows: false,
  mcp_macos: false,
});

// 16. lust's heavy checks (recipe-opt, the --opt plugin corpus, the Intel macOS package) run on their paths.
for (const p of [
  "tools/lust/LUST_VERSION",
  "tools/lust/zig.sh",
  "mcp/engine.ts",
  "mcp/engine-worker.ts",
  "mcp/native.ts",
  "mcp/recipe.ts",
  "mcp/recipe-opt.ts",
  "mcp/recipe-opt.test.ts",
  "mcp/plugin-corpus.test.ts",
  "mcp/fixtures/plugins/gear.lust",
  "crates/lime-mcp-engine/src/lib.rs",
  "crates/lime-recipe-runner/src/lib.rs",
  "crates/lime-recipe/src/lib.rs",
  ".github/workflows/release.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/platforms.yml",
  "tools/ci/what-changed.mjs",
]) {
  assertFlags(`${p} runs lust's heavy checks`, occt([p]), { mcp_full: true, recipes: true });
}
for (const p of ["mcp/session.ts", "mcp/recipe-query.ts", "src/recipe/host.ts", "crates/lime-sim/src/lib.rs", "src/main.ts", "crates/lime-model-occt/src/lib.rs"]) {
  assertFlags(`${p} leaves lust's heavy checks to the night`, occt([p]), { mcp_full: false });
}

// 17. The Platforms workflow: every Windows and macOS job in full, no Linux job, no gate.
assertFlags("--full", classifyChanges({ full: true }), {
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
});
ok(
  "--full skips only Linux jobs",
  skippedJobsFor(classifyChanges({ full: true })).join(",") ===
    "rust-tests,rust-tests-occt,rust-clippy,rust-tauri,rust-mcp-occt,rust-folded-occt,rust-ribs-occt,mcp,ui,smoke,bench",
  skippedJobsFor(classifyChanges({ full: true })).join(","),
);
ok(
  "a crate outside the OCCT graph skips the two OCCT link jobs",
  skippedJobsFor(occt(["crates/lime-sim/src/lib.rs"])).join(",") === "occt-windows,occt-macos",
  skippedJobsFor(occt(["crates/lime-sim/src/lib.rs"])).join(","),
);

// 18. The workflow reads every flag this script writes, under the same name.
const ciYml = readFileSync(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
for (const flag of ["occt_windows", "occt_macos", "mcp_windows", "mcp_macos", "mcp_full", "full"]) {
  ok(`ci.yml's what changed job outputs ${flag}`, ciYml.includes(`${flag}: \${{ steps.diff.outputs.${flag} }}`));
  ok(`ci.yml reads needs.changes.outputs.${flag}`, ciYml.includes(`needs.changes.outputs.${flag}`));
}

ok("the what changed job may read the pull request's run", /  changes:\n(?: .*\n)*?    permissions: \{ contents: read, actions: read \}\n(?: .*\n|\n)*?      - id: diff\n        env:\n(?: .*\n)*?          GH_TOKEN: /.test(ciYml.replace(/\r/g, "")));

// 19. A merge to main of exactly what its pull request was tested with runs nothing again. Any doubt runs everything.
const PR_HEAD = "8d053b260f52e105cc73a3bbe5118d43da0c64b8";
const prRun = { id: 53275915779, run_number: 41, head_sha: PR_HEAD, event: "pull_request", status: "completed", conclusion: "success" };
const merge = {
  eventName: "push",
  before: "8a37ba7a",
  parents: ["8a37ba7a", PR_HEAD],
  tree: "22877ce9",
  testedTree: "22877ce9",
  runs: [prRun],
  files: ["crates/lime-raytrace/src/lib.rs", "src/app/pose.ts"],
  lockDiff: "",
};
const verdict = (change = {}) => alreadyTested({ ...merge, ...change });
ok("identical and green is skipped", verdict().yes, JSON.stringify(verdict()));
ok("the reason names the commit and the run", verdict().reason === "same files as 8d053b26, tested in run 53275915779", verdict().reason);
const bumpedLock = '@@ -3262 +3262 @@ name = "lime-raytrace"\n-version = "10.6.2"\n+version = "10.7.0"';
ok("a version bump alone in Cargo.lock is skipped", verdict({ files: ["Cargo.lock", "package.json"], lockDiff: bumpedLock }).yes);
ok("a run that failed and was green when run again is skipped", verdict({ runs: [prRun, { ...prRun, id: 1, run_number: 40, conclusion: "failure" }] }).yes);
for (const [name, change] of Object.entries({
  "main had moved": { tree: "aaaaaaaa" },
  "the pull request's run failed": { runs: [{ ...prRun, conclusion: "failure" }] },
  "the pull request's run was cancelled": { runs: [{ ...prRun, conclusion: "cancelled" }] },
  "the pull request's run is still going": { runs: [{ ...prRun, status: "in_progress", conclusion: null }] },
  "an older run was green, the latest failed": { runs: [prRun, { ...prRun, run_number: 42, conclusion: "failure" }] },
  "the only run is of another commit": { runs: [{ ...prRun, head_sha: "8a37ba7a" }] },
  "the only run is a push": { runs: [{ ...prRun, event: "push" }] },
  "there is no run": { runs: [] },
  "a squash merge or a direct push": { parents: ["8a37ba7a"] },
  "two merges in one push": { before: "7fc7e1d5" },
  "a first push, with nothing before it": { before: "" },
  "the lookup failed": { runs: null },
  "the diff failed": { files: null },
  "tools/occt changed": { files: ["tools/occt/install.py"] },
  "tools/lust changed": { files: ["tools/lust/LUST_VERSION"] },
  "the toolchain changed": { files: ["rust-toolchain.toml"] },
  "ci.yml changed": { files: ["src/main.ts", ".github/workflows/ci.yml"] },
  "a Cargo.lock checksum changed": { files: ["Cargo.lock"], lockDiff: `${bumpedLock}\n-checksum = "aa"\n+checksum = "bb"` },
  "a dependency left Cargo.lock": { files: ["Cargo.lock"], lockDiff: '@@ -9,4 +8,0 @@\n-[[package]]\n-name = "x"\n-checksum = "aa"' },
  "a pull request": { eventName: "pull_request" },
  "a manual run": { eventName: "workflow_dispatch" },
})) {
  ok(`${name}: everything runs`, !verdict(change).yes, JSON.stringify(verdict(change)));
}

if (failed > 0) {
  process.exit(1);
}
console.log("what-changed: ok");
