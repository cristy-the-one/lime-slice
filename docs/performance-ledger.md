# Performance ledger

Measurements from Windows, Node 24.16 and optimized Rust, against d982488e. Times are medians for the operation named. They exclude app startup, disk access, rendering and any downstream work unless specified. The units matter. A large ratio on a microsecond operation can have little visible effect.

| Operation and workload | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| Project envelope, 105 objects with repeated assets | 126.35 ms | 57.93 ms | 2.18× |
| Project envelope, 17 objects with repeated assets | 48.71 ms | 23.95 ms | 2.03× |
| Project envelope, 16 instances of the same part | 101.19 ms | 12.44 ms | 8.13× |
| Group shells, dragon_2_5.stl | 29.53 ms | 7.55 ms | 3.91× |
| Repair holes, dragon_2_5.stl | 303.08 ms | 110.65 ms | 2.74× |
| Prepare and Preview outlines, 280k triangles on a torus | 75.61 ms | 36.11 ms | 2.09× |
| Preview bead layout, 262k points in four-point paths | 8.01 ms | 3.36 ms | 2.38× |
| Preview geometry patch, 60 objects, 1200 layers, one edited layer | 8.26 ms | 0.74 ms | 11.16× |
| Preview geometry patch, same plate, 60 scattered edits | 30.01 ms | 13.81 ms | 2.17× |
| Pose Reach, 12 links and 100 additional parts | 10.69 ms | 0.82 ms | 13.02× |
| History layout and presentation, 40 groups of ten | 526 µs | 200 µs | 2.63× |
| Solid-fill direction, 160 × 100 mm rectangle | 143.39 µs | 20.59 µs | 6.96× |
| Solid-fill direction, 160 holes of 32 vertices | 10.70 ms | 1.68 ms | 6.39× |
| `preview_mesh` decode, 300k tris (2.7M floats, JSON → `LMP1` binary) | 197.00 ms | 0.10 ms | 2,048× |
| Hover raycast, 200k-tri plain-triangle torus (`Mesh.prototype.raycast` → `treeRaycast`) | 5.22 ms | 0.007 ms | 710× |
| Hover raycast, 200 plain-triangle parts (2k tris each) | 0.071 ms | 0.022 ms | 3.29× |
| OCCT 1,000-hole plate cut + unify + plate mesh (`kernel`) | 2,782.52 ms | 1,799.93 ms | 1.55× |
| OCCT 1,000-hole plate mesh stage (`kernel`, `plate_mesh_stays_open`) | 449.93 ms | 382.18 ms | 1.18× |
| Sliced grid rasterize, 60 × 40 × 12 mm (60 layers, 45° + X beads, `h_xy=1.5`) | 261.12 ms | 13.66 ms | 19.12× |
| Sliced surface paint, 20,000 corners | 11.66 ms | 0.91 ms | 12.76× |
| Multi-case linear sliced study, 4 cases (40 × 16 × 4 mm, `h_xy=2.0`) | 212.98 ms | 197.94 ms | 1.08× |

## How to compare

Keep the same runtime and data on both revisions. Alternate the order after warming up. Verify the outputs before comparing times. Do not gate CI on a wall-clock threshold.

- Run `node tools/bench-mesh.mjs` on both revisions with the same script. It reads three bundled STLs. All 15 combinations measured 2.74–4.83× in nine trials.
- For project reads, time `decodeProjectEnvelope` on an already loaded string over nine trials. The two real assemblies are local examples. To exercise duplication, copy one part 16 times with distinct object IDs. Compare the decoded records including their names and bytes.
- For outlines, use a non-indexed Three.js torus with radii 12 and 2, 350 × 400 segments, and 25° creases. Compare seven trials. For bead layout use 32 layers, seven kinds and two widths over 17 trials. For patches use three points per object per layer, changing every twentieth layer for the scattered case, over 11 trials.
- For Reach and History use linear chains and 11 batches. Reach includes the gear hook with unrelated parts. History measures building the rows before DOM work.
- For solid fill use optimized Rust and 0.45 mm spacing, seven batches. Verify chord endpoints and the selected angle. The scan comparison covered 2,384 sets of chords and 124 direction decisions.
- For `preview_mesh` IPC and plain-triangle `treeRaycast`, compare in Node 24.16 over seven alternating rounds after warmup, verifying identical `Float32Array` values / `seatMm` and identical raycast hit counts, `faceIndex`, and distances before comparing medians.
- For OCCT `mesh_speed`, compare release binaries against Open CASCADE 8.0.2 in alternating order (`BEFORE → AFTER`, then `AFTER → BEFORE`, 3 rounds per invocation) on the 1,000-hole plate cut + unify + plate mesh edit, reporting the quieter second alternating round (`3,261.8 → 2,089.6 ms` / `1.56×` in round 1, `2,782.5 → 1,799.9 ms` / `1.55×` in round 2).
- For `lime-sim` rasterize, surface paint, and 4-case linear study, compare release binaries in alternating order after warmup on the same synthetic 45° + X bead block (`6596c981` vs branch), verifying cell count, deposited volume, max displacement, and summed surface `von_mises`/`u_z` before comparing medians.

## Revisit

| Workload under 2× | Observation | Next experiment |
| --- | --- | --- |
| Single-part decode | 7.48 → 7.74 ms. No repeated data. | Profile gzip and base64 separately on larger unique parts. |
| Rectangular chord generation | 1.44×. Four edges already take the short path. | Measure row allocation in a full slice before changing storage. |
| 96-point paths and scattered single-object patches | 1.71× and 1.57×. Copying remains. | Measure worker transfer and GPU upload together. |
| Bare three-link Reach | 69 → 47 µs. Little unrelated geometry. | Profile train-coupled mechanisms before caching more transforms. |
| 400 ungrouped history steps | 264 → 143 µs. Every row still has to be emitted. | Measure DOM cost and visible row count. |
| Dense coincident meshes | Corner-indexed arrays require scratch memory. Hash collisions may extend chains. | Measure peak memory and tail latency on highly duplicated meshes. |
