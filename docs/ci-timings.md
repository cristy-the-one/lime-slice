# CI Timings Baseline (C0)

Measured with [`tools/ci/timings.mjs`](../tools/ci/timings.mjs) on **5 recent green PR runs** and **3 recent green `main` runs** (all full code runs from 2026-12-06 / 2026-12-07). No CI behaviour changed in C0.

Reproduce any run:

```bash
node tools/ci/timings.mjs <run-id>
```

## 1. End-to-End Wait (Push → Last Required Check)

The four required checks are `"test, clippy, and Tauri"`, `"release bench smoke"`, `"typecheck and frontend build"`, and `"Playwright smoke"`.

### Five recent green PR runs

| Run | Branch | Push → last required check | GitHub run total | Diff | Slowest chain |
|---|---|---:|---:|---:|---|
| `47765663759` | `claude/dont-print-defaults` | **22m30s** (1350s) | 22m31s (1351s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47758646746` | `claude/dont-print` | **22m07s** (1327s) | 22m08s (1328s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47752361413` | `claude/rename-object` | **22m15s** (1335s) | 22m16s (1336s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47704170450` | `gemini/bearings-m6a` | **25m42s** (1542s) | 25m42s (1542s) | 0s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47699642922` | `claude/bearing-seat-fixes` | **29m58s** (1798s) | 29m58s (1798s) | 0s | `what changed` → `Auto ribs against real Open CASCADE` → `test, clippy, and Tauri` |

**PR median wait:** **22m30s (1350s)** (range 22m07s – 29m58s).

### Three recent green `main` runs

| Run | Merge commit | Push → last required check | GitHub run total | Diff | Slowest chain |
|---|---|---:|---:|---:|---|
| `47761384694` | Merge PR #1005 | **23m02s** (1382s) | 23m03s (1383s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47754991286` | Merge PR #1004 | **28m49s** (1729s) | 28m50s (1730s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |
| `47708640336` | Merge PR #1000 | **20m32s** (1232s) | 20m33s (1233s) | 1s | `what changed` → `Rust tests` → `test, clippy, and Tauri` |

**`main` median wait:** **23m02s (1382s)** (range 20m32s – 28m49s).

Every measured run total matches GitHub's `created_at → updated_at` within **0–1 s** (requirement: ≤ 5 s).

---

## 2. Per-Job Breakdown (Median Across the 8 Runs)

Mixed compile+test steps (`Test`, `Test the dynamic link`, and the three real-OCCT MCP steps) are split using the job log's Cargo `Finished` and nextest `Summary` lines.

| Job | Runs (`n`) | Queue | Setup | Build | Test | Total |
|---|---:|---:|---:|---:|---:|---:|
| **Rust tests** | 8 | 3s | 106s | **552s** | **674s** | **1341s** (22m21s) |
| **Auto ribs against real Open CASCADE** | 8 | 3s | 38s | 54s | **1059s** | **1153s** (19m13s) |
| **MCP server against real Open CASCADE** | 8 | 3s | 39s | **51s** | **971s** | **1070s** (17m50s) |
| **MCP server (Windows)** | 8 | 3s | 86s | 176s | 627s | **950s** (15m50s) |
| **Playwright smoke (shard 2/4)** | 8 | 3s | 46s | 11s | 792s | **912s** (15m12s) |
| **Playwright smoke (shard 1/4)** | 8 | 3s | 38s | 11s | 827s | **880s** (14m40s) |
| **OCCT dynamic link (macOS)** | 4 | **52s** | 39s | 97s | 659s | **842s** (14m02s) |
| **Playwright smoke (shard 4/4)** | 8 | 3s | 40s | 12s | 728s | **829s** (13m49s) |
| **OCCT dynamic link (Windows)** | 8 | 3s | 53s | **175s** | **544s** | **775s** (12m55s) |
| **Playwright smoke (shard 3/4)** | 8 | 4s | 52s | 11s | 666s | **754s** (12m34s) |
| **MCP server (macOS)** | 4 | 4s | 205s | 151s | 229s | **650s** (10m50s) |
| **release bench smoke** | 8 | 3s | 63s | 186s | 335s | **585s** (9m45s) |
| **Folded shell against real Open CASCADE** | 8 | 3s | 44s | 52s | 439s | **542s** (9m02s) |
| **MCP server** (Linux) | 8 | 4s | 41s | 132s | 287s | **477s** (7m57s) |
| **typecheck and frontend build** | 8 | 3s | 21s | 81s | 198s | **306s** (5m06s) |
| **clippy and GPU stress test** | 8 | 3s | 87s | 66s | 15s | **175s** (2m55s) |
| **Tauri build** | 8 | 3s | 85s | 44s | 0s | **131s** (2m11s) |
| **what changed** | 8 | 3s | 15s | 0s | 0s | **18s** |
| **Playwright smoke** (gate) | 8 | 3s | 3s | 0s | 0s | **6s** |
| **test, clippy, and Tauri** (gate) | 8 | 3s | 3s | 0s | 0s | **5s** |

*Note: `Rust tests` is the bottleneck in 7 of the 8 runs; `Auto ribs against real Open CASCADE` was the bottleneck in run `47699642922` (29m58s).*

---

## 3. Wasted Waiting Breakdown

| Category | On the critical path (`Rust tests`) | Summed across all jobs (median/run) | Source |
|---|---:|---:|---|
| **Queue time** | 8 s (`what changed` 3s + `Rust tests` 3s + gate 2s) | **71 s** | Mostly 2–4 s on Ubuntu/Windows, but **52 s** median on `OCCT dynamic link (macOS)` (and up to 31 s on the `Playwright smoke` gate). |
| **Disk clean-up** | **27 s** | **30 s** | `Free disk space` (`nohup rm -rf ... &`) + `Wait for the disk space` (`while pgrep -x rm; do sleep 2; done`) in `Rust tests` (`.github/workflows/ci.yml` L124–199). |
| **Package installs** | **31 s** | **315 s** | `Install GTK and WebKitGTK` (31–42 s × 3 Linux Rust jobs), `Install Playwright Chromium` (21–39 s × 5 jobs), `Install npm dependencies`, `Fetch lust`. |
| **Compiling** | **552 s** (9m12s) | **1,832 s** (30m32s) | `Rust tests` spends ~38 s building the OCCT bridge, ~8m10s compiling 211 test binaries, and ~22 s compiling doctests. Meanwhile the 3 real-OCCT MCP jobs build `lime-mcp-engine` in unoptimised `dev` profile (~51–54 s each), causing `Auto ribs` (1,059 s), `MCP OCCT` (971 s) and `Folded shell` (439 s) to run FEM/modal/buckling solves unoptimised. |
| **Fixed sleeps** | — (off critical path, inside Playwright shards) | **163.8 s** (313 `waitForTimeout` calls) | Across `e2e/`: led by `model-split-print.spec.ts` (34 calls, 16.3 s), `step-solids.spec.ts` (3 calls, 7.0 s), `model-context-bar.spec.ts` (2 calls, 6.6 s), `responsiveness.spec.ts` (10 calls, 5.9 s), and `model-autoslice.spec.ts` (5.9 s). |

### Notable per-job findings to investigate

- **`OCCT dynamic link (Windows)` double compile (C3):** In run `47765663759`, `"Test the dynamic link"` compiles for **1m19s**, then `"Load the bridge from the bundled layout without PATH"` compiles tests for another **1m19s** (the same double compile happens across all 8 runs, pushing the job's median build time to **175 s**). Find out why the second step rebuilds instead of reusing the first step's artefacts.
- **`MCP server (macOS)` setup time (C4):** In run `47765663759`, **143 s** of its **215 s** setup is spent in `"Stage the Intel macOS lust package"`.

---

## 4. C3 Measurements & Results (`Rust tests` + `Rust tests (OCCT)`)

### Pre-decision breakdown

- **Per-crate test time (`47765663759`, all 1,512 tests):** `lime-sim` 228 tests / 1,093 s; `lime-model-occt` 445 tests / 1,060 s; `lime-slice-core` 636 tests / 424 s; other 10 crates 203 tests / 97 s → **2,674 CPU-s** (`2,674 / 4 = 669 s` vs `670 s` actual).
- **Compile time per crate (`cargo test --no-run --timings`, run `47882986117`):** 230 units, `312.1 s` lib + `1,437.6 s` test binaries (`82%` test binaries; `99%` codegen+link, only `16.4 s` `rmeta`). Top crates: `lime-slice-core` (`135.6 s` lib + `933.9 s` across 71 test binaries), `lime-model-occt` (`17.4 s` + `241.9 s` / 84 binaries), `lime-sim` (`84.3 s` + `168.3 s` / 28 binaries).
- **`lime-model-occt` `opt-level = 1` vs `2` (`47888170621`, `PROFILE="debug"`, `debug-assertions=true`):**
  - `opt-level = 1` (chosen): cold `test` build `1m36s`, `patch_blend` `107.8 s`, all 445 tests `237.8 s` (`445 passed, 3 skipped`).
  - `opt-level = 2`: cold `test` build `2m22s` (`+46 s`), `patch_blend` `101.4 s`, all 445 tests `229.2 s` (`445 passed, 3 skipped`).
- **`OCCT dynamic link (Windows)` second compile:** `"Test the dynamic link"` compiles `lime-model` + `lime-model-occt` (`1m19s`), then `"Load the bridge from the bundled layout without PATH"` runs `cargo test -p lime-model-load --test bundled_layout`, which compiles `lime-model-load`'s `[dev-dependencies]` crate `lime-slice-core` at `opt-level = 2` for the first time in that job (`1m19s`).

### Three-run measurement on C3 (`bb4ea778` / `2050f6a3`) and C3b (`8a0ab724`)

*Note: "Max wait (ex-queue)" below is the **longest required job** in the run (including `OCCT dynamic link (Windows)` and Playwright shards), not only the two Rust test jobs. C3 inadvertently slowed `OCCT dynamic link (Windows)` by setting `CARGO_PROFILE_TEST_DEBUG=line-tables-only` (causing `cargo build -p lime-model-occt` in the `dev` profile to recompile for ~2m) and compiling `lime-model-occt` at `opt-level = 1` under MSVC; C3b fixed both by switching to `CARGO_PROFILE_DEV_DEBUG=line-tables-only` (inherited by `test`) across `Rust tests`, `Rust tests (OCCT)`, and `OCCT dynamic link (Windows)`, and passing `opt-level = 0` for `lime-model-occt` to all 4 cargo commands in `OCCT dynamic link (Windows)`.*

#### Before C3b (3 runs on C3)

| Run | `Rust tests` (Build / Test / **Run**) | `Rust tests (OCCT)` (Build / Test / **Run**) | `OCCT dynamic link (Windows)` (Build / `cargo build` / Test / **Run**) | `OCCT dynamic link (macOS)` (Build / Test / **Run**) | Longest required job (ex-queue) |
|---|---|---|---|---|---|
| `47903538006` | 393s / 325s / **809s (13m29s)** | 163s / 219s / **455s (7m35s)** | 359s / `1m35s` / 460s / **878s (14m38s)** | 166s / 520s / **727s (12m07s)** | **878s (14m38s)** (`OCCT Windows`) |
| `47907787871` | 484s / 457s / **1,071s (17m51s)** | 161s / 230s / **449s (7m29s)** | 521s / `2m08s` / 602s / **1,218s (20m18s)** | 174s / 548s / **767s (12m47s)** | **1,218s (20m18s)** (`OCCT Windows`) |
| `47912779351` | 414s / 586s / **1,076s (17m56s)** | 161s / 230s / **453s (7m33s)** | 445s / `2m03s` / 617s / **1,118s (18m38s)** | 155s / 420s / **612s (10m12s)** | **1,152s (19m12s)** (`Playwright 2/4`) |
| **C3 median** | **414s / 457s / 1,071s (17m51s)** | **161s / 230s / 453s (7m33s)** | **445s / `2m03s` / 602s / 1,118s (18m38s)** | **166s / 520s / 727s (12m07s)** | **1,152s (19m12s)** |

#### After C3b (3 runs on `8a0ab724`)

| Run | `Rust tests` (Build / Test / **Run**) | `Rust tests (OCCT)` (Build / Test / **Run**) | `OCCT dynamic link (Windows)` (Build / `cargo build` / Test / **Run**) | `OCCT dynamic link (macOS)` (Build / Test / **Run**) | Longest required job (ex-queue) |
|---|---|---|---|---|---|
| `47924052358` | 396s / 538s / **1,105s (18m25s)** | 109s / 227s / **403s (6m43s)** | 141s / `3.85s` / 421s / **607s (10m07s)** | 132s / 427s / **593s (9m53s)** | **1,105s (18m25s)** (`Rust tests`) |
| `47924076091` | 429s / 381s / **986s (16m26s)** | 131s / 324s / **493s (8m13s)** | 254s / `0.27s` / 639s / **994s (16m34s)** | 113s / 386s / **529s (8m49s)** | **1,000s (16m40s)** (`Playwright 1/4`) |
| `47924089104` | 419s / 393s / **914s (15m14s)** | 104s / 220s / **372s (6m12s)** | 166s / `0.20s` / 427s / **659s (10m59s)** | 154s / 518s / **708s (11m48s)** | **914s (15m14s)** (`Rust tests`) |
| **C3b median** | **419s / 393s / 986s (16m26s)** | **109s / 227s / 403s (6m43s)** | **166s / `0.27s` / 427s / 659s (10m59s)** | **132s / 427s / 593s (9m53s)** | **1,000s (16m40s)** |

- **Nextest counts:** `Rust tests` `1,068 run, 23 skipped` + `Rust tests (OCCT)` `448 run, 3 skipped` = **`1,516 run, 26 skipped`**, matching `main` after `#1012` (`47903082582`: `1,516 run, 26 skipped`).
- **Windows `opt-level = 0` vs `1` A/B (run `47918247233`, both with `CARGO_PROFILE_DEV_DEBUG=line-tables-only`):** `opt-level = 1` took `408s` build (`4m16s` + `0.30s` + `2m27s` cold) + `589s` test = `1,091s (18m11s)` run; `opt-level = 0` took `261s` build (`1m47s` + `0.29s` + `2m28s` cold) + `676s` test = `1,034s (17m14s)` run (**−57s** net win).
- **`OCCT dynamic link (macOS)`:** stays at `opt-level = 1` (`529s–767s` run vs `790s` C0 median — clear net win on macOS).

---

## 5. C4: Windows and macOS run what a change can affect; the rest runs nightly

The rule (owner): core behaviour that cannot change by being compiled on another OS is not tested again on Windows and macOS for every pull request. Interactions with the OS, and anything in doubt, still are. Nothing leaves pull requests without running in the nightly **Platforms** workflow ([`.github/workflows/platforms.yml`](../.github/workflows/platforms.yml)), which calls `ci.yml` with `platforms: true`: the same four job definitions (no copy to drift), every test in them, and no Linux job. [`tools/ci/what-changed.mjs`](../tools/ci/what-changed.mjs) decides the split and prints its reasons in the `what changed` log; if it fails, everything runs.

### Corrections to the step-1 proposal (#1014)

- "0 OS-only failures in 80 runs" was wrong. Over the last 200 runs: macOS-only `crates/lime-model-occt/tests/spring.rs:534` (0.0122 against a 0.01 mm tolerance; job `142705568659`, run `46660774986`), macOS-only `tests/tree.rs:248` timing (job `142530879447`, main), Windows-only `npm run test:unit` (an EBUSY unlink in `mcp/recipe-find.test.ts`; run `46875280994`, job `143439839465`), and a macOS-only `mcp/recipe.test.ts` in `release.yml` (2026-11-29). Geometry results do differ by compiler and OS, so no "pure geometry" part of the OCCT suites was cut.
- OS-gated tests (`mesh_angle.rs:142` compares the mesh hash only under `cfg!(windows)`; `kernel.rs` and `locale.rs` have OS branches) run on every pull request that can change them: the OCCT jobs now run whole or not at all.
- `npm run test:unit` is not pure TypeScript: 115 of its files start processes, open sockets, write files or branch on the platform. Those stay on Windows pull requests.
- There is no "7-binary" smoke set any more, so its miscount does not matter.
- The `mcp/` plugin, ingredient, nugget, walker and query steps all spawn lust and write files; they stay on PRs.
- No automatic GitHub issue from the nightly run (see the TODO below).

### What a pull request runs on Windows and macOS

| Job | Runs on a PR when | What runs then | Nightly adds |
|---|---|---|---|
| `OCCT dynamic link (Windows)` | `occt_windows`: a crate in the graph of `lime-model`, `lime-model-occt`, `lime-model-load` changed (from `cargo metadata --no-deps`: each package, its normal and build dependencies transitively, and its own dev-dependencies; today `lime-model`, `lime-model-occt`, `lime-model-load`, `lime-recipe`, `lime-slice-core`); a file they read from outside their folders (`public/fonts/model/`, `samples/`, `src/mesh-check.ts`, `mcp/fixtures/model-4.0.0-fillets.lime`, `mcp/fixtures/text-stroke-boxes-5.1.lime`, `crates/lime-slice-core/tests/fixtures/`); `Cargo.lock`, `Cargo.toml`, `rust-toolchain*`, `.cargo/**`, `tools/occt/**`, `third_party/**`, `ci.yml`, `platforms.yml`, `tools/ci/what-changed.mjs`; or an unknown path | the whole job, unchanged: `cargo test -p lime-model -p lime-model-occt --locked` (with the opt-level 0 configs), `cargo test -p lime-model-load --test bundled_layout`, `cargo test -p lime-model-load --test step_import` | the whole job |
| `OCCT dynamic link (macOS)` | `occt_macos`: the same over the graph of `lime-model`, `lime-model-occt` (macOS does not test `lime-model-load`, so its dev-dependency `lime-slice-core` is never built there) | the whole job: `cargo build -p lime-model -p lime-model-occt --locked`, the Open CASCADE warning check, `cargo test -p lime-model -p lime-model-occt --locked` | the whole job |
| `MCP server (Windows)` | as before (`mcp`) | as before, except: unit tests are `node tools/run-unit.mjs --only os` (the files tagged `# os` in `tools/unit-tests.txt`); under `recipes`, `LIME_LUST_OPT=now` runs `recipe-floatmath` and `recipe-native-bytes`, and `recipe-opt.test.ts` and the `--opt` `plugin-corpus.test.ts` only under `mcp_full` | `npm run test:unit` (all 419 files), `recipe-opt`, `--opt` `plugin-corpus` |
| `MCP server (macOS)` | as before (`mcp` and `macos`) | as before, except: "Stage the Intel macOS lust package" only under `mcp_full` (its `lust-intel` and `zig-intel` downloads are now cached); under `recipes`, `lust --opt=bg: recipe-opt` and `lust --opt: plugin-corpus` only under `mcp_full` (tcc `recipe-floatmath`, `recipe-native-bytes`, `plugin-corpus` and `--opt` `recipe-floatmath`, `recipe-native-bytes` always) | Intel staging, `recipe-opt`, `--opt` `plugin-corpus` |

`mcp_full` (lust's heavy checks) is on when `tools/lust/**`, `mcp/engine*`, `mcp/native*`, `mcp/recipe.ts`, `mcp/recipe-opt*`, `mcp/plugin-corpus*`, `mcp/fixtures/plugins/**`, `crates/lime-mcp-engine/**`, `crates/lime-recipe-runner/**`, `crates/lime-recipe/**`, `release.yml`, `ci.yml`, `platforms.yml` or `tools/ci/what-changed.mjs` changed, or on an unknown path. It implies `recipes`.

Kept on every PR that runs the job, by rule: every lust-against-rustc float and bytes check (`recipe-floatmath`, `recipe-geom2d`, `recipe-native-bytes`, `ingredient`, the first two also under `--opt`), every process, Job Object and cancel test (`recipe-cancel`, `recipe-checkpoint`, `cargo test -p lime-recipe-runner`), the Explorer thumbnail handler, and the addon, scenario and stdio tests on macOS.

**The `# os` tag.** [`tools/ci/unit-os.test.mjs`](../tools/ci/unit-os.test.mjs), itself in the unit list (Linux runs it on every PR), fails when a listed file that uses a process, a socket, a temporary folder, a file write, rename or delete, or a platform branch lacks `# os`, or when a tagged file uses none. Exempt, with reasons in the file: `tools/ci/*` (CI scripts that run only on the Linux runner) and `src/modeling/index.test.ts` (names `child_process` only in a banned-import pattern). Tagged without a marker: `src/windows-quiet.test.ts`. A new OS-touching test cannot quietly drop off Windows PRs. `escapement.test.ts` (188 s), the largest file, is plain TypeScript and moved to nightly.

**Pushes to main** follow the same path rules for the Windows and macOS jobs (the Linux jobs still run in full on any code change); the night covers the rest. A manual CI run with no input runs everything. `gh workflow run ci.yml --ref <branch> -f changed="<paths>"` runs what a pull request changing those paths would run.

### C4 measurements

Run time per job (`node tools/ci/timings.mjs <run-id>`, the "Run" column: start to end, queue excluded; GitHub machines vary about 1.5×). Before: two full `main` runs. After: the PR's own run (full, because it changes `ci.yml`), three runs of a typical Rust + MCP + frontend change (`gh workflow run ci.yml --ref claude/ci-c4 -f changed="crates/lime-sim/src/lib.rs mcp/session.ts src/main.ts"`: Rust, MCP, macOS and recipes on; no OCCT graph or lust path), and one change to an OCCT crate (`-f changed="crates/lime-model-occt/src/lib.rs"`). The four dispatch runs were started together, so their queue times (up to 23 minutes) are contention, not CI.

| Job | main `47989796100` | main `47917551015` | PR full `48012162016` | typical `48015160502` | typical `48015176404` | typical `48015192958` | OCCT crate `48015210226` |
|---|---:|---:|---:|---:|---:|---:|---:|
| OCCT dynamic link (Windows) | 1007s | 1249s | 715s | skipped | skipped | skipped | 732s |
| OCCT dynamic link (macOS) | 634s | 700s | 575s | skipped | skipped | skipped | 770s |
| MCP server (Windows) | 914s | 922s | 1010s | **503s** | **770s** | **493s** | 643s |
| MCP server (macOS) | 553s | 735s | 642s | **396s** | **519s** | **437s** | 340s |
| Rust tests | 1038s | 1040s | 855s | 960s | 1051s | 1069s | 788s |
| MCP server against real Open CASCADE | 1018s | 1043s | 713s | 1005s | 705s | 721s | 1017s |
| Playwright smoke (shard 1/4) | 758s | 775s | 966s | 717s | 758s | 762s | 779s |
| Playwright smoke (shard 2/4) | 1104s | 873s | 994s | 897s | 813s | 775s | 900s |
| Playwright smoke (shard 3/4) | 984s | 749s | 731s | 718s | 744s | 750s | 732s |
| Playwright smoke (shard 4/4) | 1088s | 881s | 994s | 810s | 1085s | 839s | 851s |
| release bench smoke | 622s | 664s | 615s | 583s | 597s | 695s | 587s |
| MCP server | 484s | 492s | 531s | 588s | 486s | 639s | 430s |
| Rust tests (OCCT) | 532s | 451s | 490s | 376s | 467s | 381s | 335s |
| Folded shell against real Open CASCADE | 323s | 297s | 286s | 373s | 303s | 304s | 306s |
| Auto ribs against real Open CASCADE | 321s | 264s | 315s | 200s | 314s | 262s | 242s |
| typecheck and frontend build | 288s | 315s | 316s | 319s | 302s | 323s | 275s |
| Tauri build | 179s | 208s | 194s | 187s | 176s | 185s | 181s |
| clippy and GPU stress test | 142s | 195s | 160s | 157s | 164s | 178s | 153s |
| what changed | 10s | 18s | 16s | 14s | 11s | 19s | 8s |
| test, clippy, and Tauri (gate) | 4s | 3s | 5s | 4s | 5s | 2s | 5s |
| Playwright smoke (gate) | 5s | 4s | 5s | 5s | 4s | 4s | 6s |
| **Windows + macOS runner time** | **3108s** | **3606s** | 2942s | **899s** | **1289s** | **930s** | 2485s |
| **Longest job** | 1104s | 1249s | 1010s | 1005s | 1085s | 1069s | 1017s |

- A typical PR now spends about **930 s** of Windows and macOS runner time instead of **3,100 to 3,600 s** (about −37 minutes a PR, and two fewer scarce macOS jobs), and the OCCT link jobs no longer set the critical path (main `47917551015`: 1,249 s on `OCCT dynamic link (Windows)`). The longest job is now `Rust tests` or a Playwright shard, as on Linux before.
- `MCP server (Windows)`: unit tests `--only os` took **90 to 134 s** for 115 files (main: 239 s for 418), and the `--opt` step dropped `recipe-opt` and the `--opt` corpus (about 290 s). `MCP server (macOS)`: no Intel staging (about 134 s) and no `recipe-opt` or `--opt` corpus (about 150 s).
- An OCCT crate change runs both OCCT jobs in full (732 s, 770 s) and nothing heavier on MCP than before.
- Linux jobs are unchanged; their differences are machine noise.

**Nightly coverage.** The Platforms run `48012162233` (from this PR's `pull_request` trigger, green) ran, against main's full run `47989796100`: `OCCT dynamic link (Windows)` 454 cargo tests (451 ok, 3 ignored) against 454 (451, 3), the same 454 test names; `OCCT dynamic link (macOS)` 452 (449 ok, 3 ignored) against 452 (449, 3), the same names; `MCP server (Windows)` 31 cargo tests against 31 and 419 unit files passed against 418 (the new `unit-os.test.mjs`), every main file present; `MCP server (macOS)` the same steps, with "lipo -archs: x86_64", `lust --opt=bg: recipe-opt passed`, `tcc: plugin-corpus passed` and `lust --opt: plugin-corpus passed` in both. Every normalized output line of main's four jobs that is missing from the nightly is checkout, runner, timing or script-echo text.

**How the owner hears of a red night.** A failed Platforms run shows red in the Actions tab and on the workflow's badge, and GitHub sends its own failed-run notice for scheduled runs. TODO (owner's choice): whether to add any other notice. No issue, comment or post is made automatically.
