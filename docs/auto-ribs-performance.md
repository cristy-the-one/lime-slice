# Auto ribs performance, 2026-12-07

Two retained changes improve geometry Apply and checking several load cases. The
requested 2× improvement to release-mode planning remains open.

## Measurements

Windows, real OCCT 8.0.2, release builds, medians of three runs. Main `03a9abd8`
adds C1's development-profile optimizations and C2's CI filtering. Neither changes
the release profile or the Rust/OCCT source used by the baseline (`43f58eae`).

The dense fixture is the manually specified 312-run lattice in
`mcp/rib-net-occt.test.ts`: a 200 × 140 × 30 mm shell, 2 mm walls, 1.2 mm ribs
5 mm high. Timings include the actual `model_apply` call and mesh/readout.

| Apply | Before, ms | After, ms | Speedup |
| --- | ---: | ---: | ---: |
| Straight lattice | 3359 | 998 | 3.37× |
| Drafted lattice | 10966 | 2063 | 5.32× |
| Tee lattice | 20586 | 2942 | 7.00× |

All six complete test-file runs passed. Each checks one shell, unchanged outside
surfaces (1663 rays for the lattice), bounds, added volume, one History row, undo,
redo, and the print checks. Added volumes match: 22370.400, 22970.349 and
37139.479 mm³ respectively.

The actual planner-and-Apply benchmark uses a 64 × 40 × 14 mm shelled box,
600 mm³ budget, three load cases and verification:

| Operation | Separate studies, ms | Shared studies, ms |
| --- | ---: | ---: |
| Plan | 129.2 | 117.8 |
| Apply including verification | 3969.4 | 1456.6 |
| Plan and Apply including verification | 4098.7 | 1690.1 |

Apply with verification is **2.73×** faster; the complete measured flow is
**2.43×** faster. Every per-case deflection, safety factor, mass, trust word and
slice estimate is exactly equal. The plan hash, stiffness, volume, bounds, outside
rays and undo also match.

The lattice exercises redundant tools. A generated plan with few collinear
overlaps has less to gain from tool compaction. Planning itself has not improved
2×; both verification modes use the same planner, so the planning-time difference
above is timing noise.

## What changed

* Before the OCCT fuse, overlapping collinear boxes or extrudes with identical
  cross-sections become longer prisms. The original tools are validated first;
  failures keep their original step indexes. The original boolean remains the
  fallback if the compacted tools cannot build or fuse. Gaps, tapers, different
  sections and other shapes retain their existing tools.
* New rib groups carry `source.ribTools: 1`. Old saved groups keep their original
  build and face numbering. Both the TypeScript History cache and the kernel
  cache distinguish the topology versions. Saved steps remain the original
  steps, and native tests reopen both versions with matching fingerprints.
* Auto ribs load cases share one slice, grid and stiffness factor before the ribs
  and one after. Every load case still has its own solve and readouts. The
  native report exposes per-case summaries; one-case replies stay unchanged.
  Incompatible or refused batches fall back to individual studies. Painting
  retains the last original case, and results retain the user's case order.

No solver ordering, convergence threshold, mesh resolution, shortlist, physical
model, build profile or CI configuration was changed by this work. Ordering,
factorization and eigensolver experiments that did not produce a useful gain were
discarded.

## Reproduce

Build the release engine and bridge with `OCCT_ROOT` set to OCCT 8.0.2. Set
`LIME_MCP_ENGINE` to that engine and `LIME_OCCT_BRIDGE` to the bridge, with its
OCCT dependency DLLs beside it. Preserve an unmodified-main bridge separately
for the geometry comparison, then run each bridge three times:

```powershell
node --experimental-strip-types --no-warnings mcp/rib-net-occt.test.ts
```

The verification A/B uses the same engine, bridge, part and load cases. The
benchmark's `--legacy-verify` option restores the original individual-study
calls; it is confined to the benchmark.

```powershell
node --experimental-strip-types --no-warnings mcp/bench/auto-ribs-bench.ts --dx 64 --dy 40 --dz 14 --budget 600 --cases 3 --verify --legacy-verify --runs 3 --json before.json
node --experimental-strip-types --no-warnings mcp/bench/auto-ribs-bench.ts --dx 64 --dy 40 --dz 14 --budget 600 --cases 3 --verify --runs 3 --json after.json --baseline before.json --metric applyMs
```

The second command checks the physical/readout comparisons and refuses a
speedup below 2×. `--wire wall.json` captures the real planner request for a
short native replay:

```powershell
cargo run --release --locked -p lime-sim-bridge --example ribs-bench -- wall.json
```
