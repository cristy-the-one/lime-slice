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
