# Runtime performance plan: slicer, simulation, OCCT kernel, and app IPC

Status: planning. Target branch order:
1. **Phase 1 — Slicer core (`lime-slice-core`)**: pending (next)
2. **Phase 2 — FEM / Auto-ribs solver (`lime-sim`, `lime-sim-bridge`)**: pending
3. **Phase 3 — OCCT solid modeler (`lime-model-occt`)**: pending
4. **Phase 4 — Desktop IPC & viewport (`src-tauri`, `src/`)**: pending

Read this first when continuing the series. Each phase lands as its own PR against `main`, verified with before/after release benchmarks and exact-output / regression checks.

## Why

Earlier hot-path passes (`f6058857`, `83e730cd`, `41fe11fb`, `1dc054b7`) already landed low-hanging wins (gyroid scanlines/trig tables, static-solve `me: None` and identity-rotation skip, preview UTF-8 bounds, and infill sort keys). Auditing current `main` (`6596c981`) across all four runtime subsystems shows that major algorithmic and per-call overheads remain — ranging from 2×–5× on whole end-to-end flows up to 10×+ on individual hot stages.

## Invariants

- **Slicer (`lime-slice-core`)**: `tools/golden.sh` hashes and `lime-slice-core` unit/integration tests must remain intact; any intentional numerical change must be explicitly documented and justified.
- **Simulation (`lime-sim`)**: deflections, safety factors, mode frequencies/buckling factors, and rib-plan readouts must stay within existing test tolerances (`cargo test -p lime-sim -p lime-sim-bridge`).
- **OCCT (`lime-model-occt`)**: closed-solid checks, face/edge lineage, volumes, and `occt_ab` tolerances stay unchanged.
- **App / IPC**: wire payloads and hover pick results stay equivalent; `npm run test:unit`, `npm run build`, and Playwright smoke stay green.

---

## Phase 1 — Slicer core (`crates/lime-slice-core`)

### Measured baseline (Windows release, `samples/dragon_2_5.stl`, 37,986 tris, 160 layers)

- `speed`: ~218 ms core (~385 ms whole call = 218 ms core + 167 ms reply/preview after core).
  - `toolpaths`: 75 ms wall (`infillCpu` **1,357 ms** summed across threads, `wallsCpu` 171 ms)
  - `order`: 47 ms wall (vs 4.3 ms classic)
  - `combing`: 19 ms wall (vs 2.1 ms classic)
  - `supports`: 24 ms, `roofs`: 17 ms, `index`: 17 ms

### Targets

1. **Batch `bead_cover` and trim redundant `emit_void_fill_over` work** (`crates/lime-slice-core/src/toolpath/void_fill.rs`)
   - `bead_cover(paths)` currently inflates every `Extrusion` individually with `JoinType::Round`, runs `loops_from_paths` (including `drop_collinear` + `orient_loops`) on each inflated bead, and then unions all of them in Clipper2.
   - Group paths by `(width, closed)` and batch-inflate in Clipper2 once per width group (skipping per-path `loops_from_paths`), and skip inflating sparse infill beads already covered by `skip`.
2. **Spatial indexing & vertex caching in `apply_overhang`** (`crates/lime-slice-core/src/toolpath/bridges.rs`)
   - `apply_overhang` runs on every segment of every extrusion path on every layer `i > 0`, calling raw `in_solid(lower, ...)` and full-edge-scan `outside_dist` (with `sqrt` per edge) with no spatial index, while also re-checking shared vertices (`pts[i]`) and evaluating `span_class(pts[0], pts[1])` twice.
   - Build an `Outline` / `EdgeGrid` (already in the crate) once per layer `lower`, compute squared distances before `sqrt`, cache per-vertex support along each polyline, and remove the duplicate first-segment `span_class` call.
3. **Eliminate per-segment `Outline` rebuilds in `gyroid::section` and `bridge_gaps`** (`crates/lime-slice-core/src/gyroid.rs`)
   - Boundary marching-squares cells still call `clip_open_segment(loops, a, b)`, which allocates a fresh `Outline::new(loops)` per segment; `bridge_gaps` still uses raw `in_solid`.
   - Build one `Outline` per layer and pass it into boundary clipping and `bridge_gaps`.
4. **Fast-path `orient_loops` and `drop_collinear`** (`crates/lime-slice-core/src/poly.rs`)
   - Add per-loop bounding-box pre-checks to `orient_loops` (currently O(L² × V) without bbox culling) and replace `f64::hypot` calls in `drop_collinear` with squared-distance comparisons.
   - Audit `loops_from_paths` calls where Clipper2 already guarantees canonical orientation.
5. **Profile & trim `reply after core` (`preview` / `reply`) and `order` / `combing`** (`crates/lime-slice-core/src/slice/pipeline.rs`, `src/slice/tours.rs`, `src/toolpath/combing.rs`)
   - Run `inner_prof` on `dragon_2_5.stl` (and `pipeline_profile`) to break down the 167 ms `reply after core` and `infillCpu` hotspots; skip unconditional SHA-256 layer hashing when `kept` is `None`, and wire `Outline::cells()` into `route_inside` for combing A*.

### Verification

- `lime-slice bench --json samples/dragon_2_5.stl` (and `samples/lime_hull.stl`) before/after.
- `tools/golden.sh` diff to verify G-code stability.
- `cargo test -p lime-slice-core -p lime-slice` and `cargo clippy -p lime-slice-core -p lime-slice --all-targets --locked -- -D warnings`.

---

## Phase 2 — FEM / Auto-ribs solver (`crates/lime-sim`, `crates/lime-sim-bridge`)

### Measured baseline (`shell_timing`, release, 51,200 tris / 152,163 free DOFs)

- First solve: 0.954 s (`assemble_shell` 0.106 s, `analyse` 0.100 s, `factor` 0.682 s, `solve` 0.047 s). Re-solve after rib change: 0.811 s.

### Targets

1. **Node/vertex-level AMD ordering & reusable symbolic pattern** (`crates/lime-sim/src/shell/sparse.rs`, `crates/lime-sim/src/shell/model.rs`, `crates/lime-sim/src/solve.rs`)
   - Compute AMD on the vertex/node adjacency graph (6× fewer nodes / 36× fewer edges in shell; 3× / 9× in 3D) and expand to DOF permutation via `SymmetricOrdering::Custom`.
   - In `ShellModel`, reuse the shell vertex ordering across `set_ribs()` candidates instead of re-running full DOF-level AMD + symbolic Cholesky per candidate.
   - Avoid duplicating the full triplet slice in `FaerLdlt::factor_with`.
2. **Warm-started, multi-RHS modal & buckling eigensolver for rib planning** (`crates/lime-sim/src/shell/modes.rs`, `crates/lime-sim/src/shell/planner/buckling.rs`, `crates/lime-sim/src/shell/planner/frequency.rs`)
   - Replace cold-start random-vector complex Krylov-Schur (`tol = 1e-9`) during candidate ranking with warm-started real symmetric subspace iteration / block solves using the current design's converged modes, reserving full-precision solve for accepted designs and final verification.
   - Solve multi-RHS blocks in `ShiftInv::apply` rather than locking a `Mutex` per single column.
3. **3D rasterization & surface painting** (`crates/lime-sim/src/sliced.rs`, `crates/lime-sim/src/sliced_study.rs`)
   - Parallelize `SlicedGrid::rasterize` across layers/slabs, replace per-cell heap `Vec`s in `clipped_area` with fixed stack arrays (≤ 8 vertices), and retain the final `fitted_h_xy` grid instead of rasterizing the same `h` twice.
   - Factor the 4×4 normal matrix once per corner in `paint_surface` (instead of 5×) and parallelize corner painting.
4. **Multi-case linear RHS-only assembly & planner retry warm-start** (`crates/lime-sim/src/lib.rs`, `crates/lime-sim/src/shell/planner/mod.rs`)
   - Skip rebuilding `K` triplets on cases `2..N` when `req.linear` reuses the factorization.
   - Continue from the grown rib set on `clean_retries` rather than restarting from 0 ribs.

### Verification

- `cargo test -p lime-sim --release --test shell_timing -- --ignored --nocapture`
- `crates/lime-sim-bridge/examples/study_bench.rs` and `ribs-bench.rs`
- `cargo test -p lime-sim -p lime-sim-bridge` and `cargo clippy -p lime-sim -p lime-sim-bridge --all-targets --locked -- -D warnings`.

---

## Phase 3 — OCCT solid modeler (`crates/lime-model-occt`)

### Targets

1. **Replace hash-heavy `plate_mesh_stays_open()`** (`crates/lime-model-occt/cpp/kernel.cpp`)
   - Replace the 27-probe-per-corner `std::unordered_map<int, std::vector<int>>` spatial hash and unreserved edge `std::unordered_map` with flat reserved/sorted arrays, and scope checks to `made` + adjacent faces when `mesh_around_made` succeeded on a closed parent.
2. **Parallel `BRepCheck_Analyzer` & short-circuit `merge_same_domain`** (`crates/lime-model-occt/cpp/kernel.cpp`, `cpp/text.cpp`, `cpp/tree.cpp`)
   - Pass `theIsParallel = true` (`BRepCheck_Analyzer(shape, true, true)`) at all call sites (OCCT 8.0.2).
   - Flip `if (closed_solid(shape) && !closed_solid(merged))` to `if (!closed_solid(merged) && closed_solid(shape))` so the happy path validates once instead of twice.
3. **Incremental tessellation caching** (`crates/lime-model-occt/cpp/kernel.cpp`, `src/tree/shape_edges.rs`)
   - Inherit unchanged per-face analytic normals and per-edge sampled polylines on `Held` (matching `face_about`/`edge_about`) instead of recomputing across the entire solid on every edit.
4. **Optimize `organic_fill.inc` (`patch_blend`)** (`crates/lime-model-occt/cpp/organic_fill.inc`)
   - Factorize the dense system once (LU + 3 back-substitutions for X/Y/Z) on flat contiguous storage, use stack arrays in `bspline_basis`, and parallelize independent surface/curve projections via `OSD_Parallel::For`.
5. **Linearize `mesh_order`** (`crates/lime-model-occt/cpp/tree.cpp`)
   - Replace the O(F_parent × F_made) `Geom_Surface*` pointer scan with a hash map.

### Verification

- Real-OCCT `lime-model-occt` tests (`OCCT_ROOT=D:\occt-8.0.2`), `mcp/rib-net-occt.test.ts`, and `tools/occt_ab.py`.
- `cargo clippy -p lime-model-occt --all-targets --locked -- -D warnings`.

---

## Phase 4 — Desktop App / IPC / Viewport (`src-tauri`, `src/`)

### Targets

1. **Binary IPC for `preview_mesh` / `/api/mesh`** (`src-tauri/src/lib.rs`, `src/app/files.ts`)
   - Return raw little-endian `f32` bytes via `tauri::ipc::Response` (matching `model_tree`) instead of JSON-encoding millions of ASCII floats and parsing them on the main thread.
2. **Wire existing BVH (`treeRaycast`) onto context, pose, and prepare meshes** (`src/model-view/context.ts`, `src/pose-view.ts`, `src/prepare-view.ts`)
   - Replace Three.js's linear O(triangles) hover raycast on non-open meshes with `treeRaycast` (`src/model-view/solid-ray.ts`).
3. **Move heavy synchronous Tauri commands off the UI thread** (`src-tauri/src/lib.rs`)
   - Convert `gcode_text`, `gcode_skeleton`, and `calibrate_*` handlers to `async` + `spawn_blocking`.

### Verification

- `npm run test:unit`, `npm run build`, and Playwright smoke (`verify-ui`).
