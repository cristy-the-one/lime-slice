# Runtime performance plan: simulation, OCCT kernel, app IPC, and slicer

Status: planning against `main` (`6596c981`). Phases are ordered by what a user actually waits for:

1. **Phase 1 — FEM / Auto-ribs solver (`lime-sim`, `lime-sim-bridge`)**: multi-second studies and rib-planning loops — pending
2. **Phase 2 — OCCT solid modeler (`lime-model-occt`)**: multi-second booleans, tessellation, and organic fills — pending (measure baseline first)
3. **Phase 3 — Desktop IPC & viewport (`src-tauri`, `src/`)**: large-mesh load stalls and 200+-part hover latency — pending (measure baseline first)
4. **Phase 4 — Slicer core (`lime-slice-core`)**: ~160–200 ms core on `dragon_2_5.stl`; instrument unclocked `void_fill` time before deeper work — initial cleanup in #1143

Read this first when continuing the series. Each phase lands as its own PR against `main`.

## Why

Earlier passes (`f6058857`, `83e730cd`, `41fe11fb`, `1dc054b7`) already landed several hot-path wins (gyroid scanlines and trig tables, `orient_loops` box culling, `route_inside` via `Outline::cells()`, static-solve `me: None` and identity-rotation skip, preview UTF-8 bounds, and infill sort keys). This plan tracks the remaining high-value runtime work verified against `6596c981`, with per-item targets and explicit separation between pure-speed changes and result-changing algorithmic changes.

## Measurement & ledger rules

Follow `docs/performance-ledger.md` ("How to compare") for every phase:
- Keep the same runtime and input data on both revisions.
- Warm up, alternate revision order, and report medians with units.
- Verify output equivalence (or document intentional tolerances) before comparing times.
- Record landed measurements in `docs/performance-ledger.md`. Do not gate CI on wall-clock thresholds.

## Invariants

- **Simulation (`lime-sim`)**: pure-speed items preserve deflections, safety factors, mode frequencies/buckling factors, and chosen ribs (`cargo test -p lime-sim -p lime-sim-bridge`). Items that can change which ribs are chosen are marked **(result change)** below.
- **OCCT (`lime-model-occt`)**: closed-solid verdicts, weld point choice and `first_mid` ordering, face/edge lineage, volumes, and `occt_ab` tolerances stay unchanged.
- **App / IPC**: wire payloads and hover pick results stay equivalent; `npm run test:unit`, `npm run build`, and Playwright smoke stay green.
- **Slicer (`lime-slice-core`)**: `tools/golden.sh` hashes stay byte-identical; any rounding-sensitive change is kept only if golden hashes do not move.

---

## Phase 1 — FEM / Auto-ribs solver (`crates/lime-sim`, `crates/lime-sim-bridge`)

### Measured baseline (`shell_timing`, Windows release, 51,200 tris / 152,163 free DOFs)

- First solve: **0.954 s** (`assemble_shell` 0.106 s, `analyse` 0.100 s, `ribs` 0.013 s, `factor` 0.682 s, `solve` 0.047 s, `recover` 0.004 s).
- Re-solve after rib change: **0.811 s**.

### Targets

1. **3D rasterization & surface painting** (`crates/lime-sim/src/sliced.rs`, `crates/lime-sim/src/sliced_study.rs`) — *pure speed*
   - Parallelize `SlicedGrid::rasterize` across layers/slabs, replace per-cell heap `Vec`s in `clipped_area` with fixed stack arrays (≤ 8 vertices), and retain the final `fitted_h_xy` grid instead of rasterizing the same `h` twice.
   - Factor the 4×4 normal matrix once per corner in `paint_surface` (instead of 5×) and parallelize corner painting.
   - **Target**: 3–6× faster rasterization and surface painting on large sliced studies (measure via `study_bench.rs` before/after).
2. **Multi-case linear solves: keep `K` without reassembling** (`crates/lime-sim/src/lib.rs`) — *pure speed*
   - `K` is still read for the residual check (`r - K du`) on each linear case, so do not skip building it; retain the assembled sparse operator / CSC from case 1 and assemble only the RHS on cases `2..N`.
   - **Target**: eliminate `(N - 1) / N` of `K` assembly time on multi-case linear studies.
3. **Modal & buckling eigensolver in rib planning** (`crates/lime-sim/src/shell/modes.rs`, `crates/lime-sim/src/shell/planner/buckling.rs`, `crates/lime-sim/src/shell/planner/frequency.rs`)
   - *Pure speed*: in `ShiftInv::apply` (which locks its scratch once per `apply` call, then loops column-by-column), solve multi-RHS blocks at once instead of 1 column at a time. **Target**: 1.3–2× faster `ShiftInv::apply` on multi-vector blocks.
   - *(Result change)*: warm-start candidate solves from the current design's converged modes using real symmetric subspace iteration / LOBPCG with a looser ranking tolerance, polishing accepted designs to `1e-9`. Because a warm start can miss a mode that dropped below the tracked cluster, verify the eigenvalue count against the inertia (negative diagonal count) of the LDLᵀ factor. **Target**: 3–8× faster frequency/buckling candidate ranking.
4. **Planner retry continuation** (`crates/lime-sim/src/shell/planner/mod.rs`) — *(result change)*
   - Continue from the already-grown rib set on `clean_retries` rather than restarting from 0 ribs. Can select a different rib sequence; gate/document as a result change. **Target**: up to 2–3× fewer candidate evaluations on retrying plans.
5. **Symbolic analysis & ordering** (`crates/lime-sim/src/shell/sparse.rs`, `crates/lime-sim/src/solve.rs`) — *low priority, pure speed*
   - On the 51k-tri baseline, `analyse` is 0.100 s of 0.954 s (~10.5%), and identical rib patterns already skip AMD via `share_rib_symbolic`. Node/vertex-level AMD only becomes high-priority if it also reduces fill-in and cuts the 0.682 s `factor` stage. Measure fill-in (`nnz(L)`) and `factor` time before keeping.
   - Avoid duplicating the full triplet slice in `FaerLdlt::factor_with` (peak memory + copy time).
   - **Target**: ≤ 10% total shell solve unless fill-in drops; meaningful RAM drop on large 3D direct solves.

### Verification

- `cargo test -p lime-sim --release --test shell_timing -- --ignored --nocapture`
- `crates/lime-sim-bridge/examples/study_bench.rs` and `ribs-bench.rs`
- `cargo test -p lime-sim -p lime-sim-bridge` and `cargo clippy -p lime-sim -p lime-sim-bridge --all-targets --locked -- -D warnings`.

---

## Phase 2 — OCCT solid modeler (`crates/lime-model-occt`)

### Baseline

No baseline measured yet on `6596c981`. First step: instrument and record medians on real edits (`mcp/rib-net-occt.test.ts`, a multi-step fillet/boolean edit, and `patch_blend`) before changing code.

### Targets (ordered by risk/return)

1. **Short-circuit `merge_same_domain` & parallelize `BRepCheck_Analyzer`** (`crates/lime-model-occt/cpp/kernel.cpp`, `cpp/text.cpp`, `cpp/tree.cpp`) — *goes first, pure speed*
   - Flip `if (closed_solid(shape) && !closed_solid(merged))` to `if (!closed_solid(merged) && closed_solid(shape))` so the happy path runs full validation once instead of twice.
   - Pass `theIsParallel = true` (`BRepCheck_Analyzer(shape, true, true)`) at OCCT 8.0.2 call sites.
   - **Target**: ~2× faster `merge_same_domain` validation immediately, plus multi-core speedup on `BRepCheck_Analyzer` (measure on real boolean/unify/fillet edits).
2. **Replace hash-heavy containers in `plate_mesh_stays_open()`** (`crates/lime-model-occt/cpp/kernel.cpp`) — *pure speed*
   - Keep the **full-solid** open-edge check (limiting to `made` + adjacent faces would weaken open-mesh detection; only consider scoping if proven to produce identical verdicts on the entire test corpus).
   - Preserve the weld's point choice and `first_mid` ordering while replacing the 27-probe-per-corner `std::unordered_map<int, std::vector<int>>` and unreserved edge `std::unordered_map` with flat reserved/sorted storage.
   - **Target**: 3–8× faster `plate_mesh_stays_open()` on 50k–200k-triangle solids (measure its share of total tessellation first).
3. **Incremental tessellation caching** (`crates/lime-model-occt/cpp/kernel.cpp`, `src/tree/shape_edges.rs`) — *pure speed*
   - Inherit unchanged per-face analytic normals and per-edge sampled polylines on `Held` (matching `face_about`/`edge_about`) instead of recomputing across the entire solid on every edit.
   - **Target**: proportional to `(total faces / changed faces)` on normal & edge readout during interactive edits (measure baseline readout time first).
4. **Optimize `organic_fill.inc` (`patch_blend`)** (`crates/lime-model-occt/cpp/organic_fill.inc`) — *pure speed*
   - Factorize the dense system once (LU + 3 back-substitutions for X/Y/Z) on flat contiguous storage, use stack arrays in `bspline_basis`, and parallelize independent OCCT surface/curve projections with `OSD_Parallel::For`.
   - **Target**: 2–5× faster `patch_blend` (measure release `patch_blend` baseline first).
5. **Dropped / only if profiled**: `mesh_order` (`cpp/tree.cpp`) compares `Geom_Surface*` pointers (likely microseconds); do not touch unless profiling shows measurable time.

### Verification

- Real-OCCT `lime-model-occt` tests (`OCCT_ROOT=D:\occt-8.0.2`), `mcp/rib-net-occt.test.ts`, and `tools/occt_ab.py`.
- `cargo clippy -p lime-model-occt --all-targets --locked -- -D warnings`.

---

## Phase 3 — Desktop IPC & viewport (`src-tauri`, `src/`)

### Baseline

No baseline measured yet on `6596c981`. First step: measure (a) `preview_mesh` / `/api/mesh` round-trip on a 300k-triangle mesh and (b) hover pick latency on a 200+-part scene before changing code.

### Targets

1. **Binary IPC for `preview_mesh` / `/api/mesh`** (`src-tauri/src/lib.rs`, `src/app/files.ts`) — *pure speed*
   - Return raw little-endian `f32` bytes via `tauri::ipc::Response` (matching `model_tree`) instead of JSON-encoding millions of ASCII floats and parsing them on the main thread.
   - **Target**: 5–10× faster mesh preview transfer/decode and removal of main-thread `JSON.parse` stall on 300k+-triangle imports.
2. **BVH raycasting (`treeRaycast`) for context, pose, and prepare meshes** (`src/model-view/solid-ray.ts`, `src/model-view/context.ts`, `src/pose-view.ts`, `src/prepare-view.ts`, `src/prepare-measure.ts`) — *pure speed*
   - Note: `prepare-view.ts` (`partUnder`, `grabTarget`) and `prepare-measure.ts` call `THREE.Mesh.prototype.raycast` directly, so setting `mesh.raycast` alone has no effect there — update those direct call sites too.
   - Note: `treeRaycast` currently falls back to the slow path for indexed `BufferGeometry`; add indexed-geometry support in `ray-tree.ts` / `solid-ray.ts` so indexed meshes actually hit the BVH.
   - **Target**: 5–20× faster hover picks on 200+-part / high-triangle scenes (measure baseline first).
3. **Move heavy synchronous Tauri commands off the UI thread** (`src-tauri/src/lib.rs`) — *responsiveness*
   - Convert `gcode_text`, `gcode_skeleton`, and `calibrate_*` handlers to `async` + `spawn_blocking` so they do not block the Tauri main thread.
   - **Target**: zero main-thread UI stall during G-code formatting and calibration slices.

### Verification

- `npm run test:unit`, `npm run build`, Playwright smoke (`verify-ui`), and before/after hover + IPC timing scripts.

---

## Phase 4 — Slicer core (`crates/lime-slice-core`)

### Measured baseline (Windows release, `samples/dragon_2_5.stl`, 37,986 tris, 160 layers, `6596c981`)

- `speed`: 156.7 ms core (`toolpaths` 47.3 ms wall / `infillCpu` 747.7 ms summed across threads, `order` 33.8 ms, `prep` 17.8 ms, `index` 16.8 ms, `supports` 12.4 ms, `combing` 11.3 ms, `roofs` 9.4 ms).
- `toughness`: 172.8 ms core (`toolpaths` 59.7 ms wall / `infillCpu` 814.4 ms CPU, `wallsCpu` 204.2 ms CPU).
- Note on `bench` "reply after core" (~106–119 ms): that is `baseline_estimate()` (a second slice). Production callers (`slice-request.ts`, `mcp/request.ts`) send `baseline: false`; `preview` itself is only ~2–4 ms (`LIME_INNER_PROFILE=1`), so reply/preview is not a production bottleneck.

### Targets

1. **Instrument and optimize `void_fill` (dominates `infillCpu`)** (`crates/lime-slice-core/src/toolpath/void_fill.rs`, `src/inner_prof.rs`) — *pure speed*
   - `void_fill` accounts for ~840 ms CPU (nearly all of `infillCpu`): `void_cover` ~255 ms, `void_bool` ~117 ms, `void_skin` ~30 ms, `void_narrow` ~14 ms, and **~420 ms is currently unclocked**.
   - **Step 1**: Add `inner_prof` clocks for the unclocked work (`inradius_until`, `offset_loops`, `emit_middles`, `fill_void_piece`) and run `LIME_INNER_PROFILE=1` to pinpoint the 420 ms before optimizing it.
   - **Step 2**: Batch `bead_cover` by exact bead width only (do **not** group by `closed` — every path is stroked with `EndType::Square` on purpose). A sparse bead may be skipped only if its entire inflated width lies inside `skip`.
   - **Target**: 30–60% reduction in `void_fill` CPU (20–40% on `toolpaths` wall time), keeping `tools/golden.sh` byte-identical.
2. **Spatial indexing & vertex caching in `apply_overhang`** (`crates/lime-slice-core/src/toolpath/bridges.rs`, `src/toolpath/outline.rs`) — *pure speed*
   - Build one `Outline` per layer, add exact `within_margin` and `outside_dist` using `EdgeCells` + squared distances, remove the duplicate first-segment `span_class` call, short-circuit on supported midpoints, and cache endpoint support.
   - **Target**: 5–15% reduction in `toolpaths` wall time on overhang-heavy meshes, byte-identical golden output.
3. **Share `Outline` in `gyroid::section` and `bridge_gaps`** (`crates/lime-slice-core/src/gyroid.rs`) — *small share, pure speed*
   - `gyroid` is only ~17–47 ms of ~850 ms CPU in `toughness`, so this is a small win, but clean: share one `Outline` per layer instead of rebuilding it per boundary cell in `clip_open_segment`.
   - **Target**: ~2–5% of `toughness` `infillCpu`.
4. **Skip unkept layer hashing only when `kept::on()` is `false`** (`crates/lime-slice-core/src/slice/tours.rs`) — *pure speed*
   - Do **not** skip hashing merely because `kept` is `None`: when `kept::on()` is `true`, `PartPaths.inputs` must still be populated for the *next* slice to compare against. Skip only when `!kept::on()`.
   - **Target**: minor CLI/bench-only savings.
5. **Conditional: `drop_collinear` squared distances** (`crates/lime-slice-core/src/poly.rs`) — *keep only if `golden.sh` is byte-identical*
   - Replacing `f64::hypot` with squared-distance comparisons changes rounding right at the `1e-5` / `1e-4` threshold; keep only if `tools/golden.sh` produces identical hashes.
   - *(Already landed on `main` and dropped from this plan: `orient_loops` box culling from `83e730cd` and `route_inside` `Outline::cells()` via `meets()`/`contains()`.)*

### Verification

- `LIME_INNER_PROFILE=1` breakdown + `lime-slice bench --json samples/dragon_2_5.stl` before/after.
- `tools/golden.sh` diff (must stay byte-identical).
- `cargo test -p lime-slice-core -p lime-slice` and `cargo clippy -p lime-slice-core -p lime-slice --all-targets --locked -- -D warnings`.
