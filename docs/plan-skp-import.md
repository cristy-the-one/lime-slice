# Plan: open SketchUp files

Status: approved 2026-12-08 (section 11). Written 2026-12-08 against `main` at `fff48052` (the merge of #1015).
Milestone 1 (the engine read) is built; its results and where it departs from this plan are in section 13.
Milestone 2 (in the window) is built; section 14 records the same for it.
Milestone 3 (MCP) is built; section 15 records the same for it, and corrects section 7's refusal names.
Milestone 5 (Open in Model) is built; section 16 records the same for it.

## Why

People who print what they drew in SketchUp have to export an STL from SketchUp first, and SketchUp's free web
version cannot write STL without an extension. Lime Slice should open a `.skp` file the way it opens STL, 3MF and STEP.

OpenSKP (https://github.com/iamahsanmehmood/openskp, MIT, by Ahsan Mehmood) reads `.skp` files without SketchUp or its
SDK. It ships six separate ports of the same reader: Python, TypeScript, .NET, Dart, C++ and Rust. The owner found it
through IngeTrazo, a GPL-3.0 modeler that uses it. Lime may use OpenSKP's code under its MIT licence, with its notice.
**Nothing is taken from IngeTrazo**: not code, not file layouts, not wording. This plan was written from OpenSKP's
repository and Lime's own code only.

This plan compares the Rust and TypeScript ports, reports a spike that read 130 files with both, and settles how a
`.skp` becomes plate objects. It answers the six questions in `CLAUDE.md` ("Where a feature goes").

## 1. What exists today (read on `fff48052`)

| Area | What the code does | Where |
|---|---|---|
| Opening files | Open replaces the plate (`adoptBytes`); Add to plate adds one object per file (`addMeshBytes`), one undo step each. STL is parsed in TypeScript; 3MF and STEP go to the Rust engine (`needsEngine`: `/\.(3mf\|step\|stp)$/`). | `src/app/files.ts`, `src/app/settings.ts:852` |
| The engine read | Tauri `preview_mesh` runs `mesh_preview_tol` off the UI thread; the browser posts to `/api/mesh`. `load_noted` picks the reader and otherwise says "unsupported mesh: use STL, 3MF, or STEP". The reply carries one mesh and an optional `note`, shown as a warning toast. | `src-tauri/src/lib.rs:386`, `crates/lime-slice-core/src/load.rs` |
| Commands | `open` "Open mesh or project", File, Ctrl+O; `add-to-plate` "Add to plate", File, Ctrl+Shift+O. Keywords name stl, 3mf and step. | `src/ui/commands.ts:79-80` |
| File pickers | Hidden inputs accept `.stl,.3mf,.step,.stp` (and `.lime` for Open). Tauri's `OPEN_EXTENSIONS` covers the command line, a second launch and the MCP bridge, with a 256 MiB cap. Drag and drop goes through `planFileDrop`. | `src/app/markup.ts:53-54`, `src-tauri/src/open_file.rs`, `src/file-drop.ts` |
| One file, several objects | 3MF is merged into **one** object (colours dropped). A STEP of several solids comes in as one object and a toast offers to separate it, per solid (`separateSolids`) or per shell (`replaceWithShells`). Pieces are named from the file (`solidNames`, `unusedName`). Separate is one plate undo step. | `load.rs:334`, `src/app/shell-actions.ts`, `src/step-solids.ts`, `src/plate.ts:1409` |
| Mesh checks | `edgeReport` counts open and non-manifold edges; `closeHoles` closes cracks and fills open loops. The object panel shows "Close holes · N open edges" (skipped over 300k triangles). Nothing runs on import. The slicer welds cracks up to 1.25 mm and reports it after slicing (`#meshWarn`). **There is no check or fix for faces that point the wrong way.** | `src/mesh-check.ts`, `src/mesh-holes.ts`, `src/app/hole-count.ts`, `src/app/mesh-warning.ts` |
| Colours | A plate object has no colour or material field. 3MF colours are dropped. Multi-material is stored only. | `src/plate.ts:149`, `docs/multi-material.md` |
| Model | Model opens STEP solids only. A mesh object shows "This object is a mesh". OCCT has a `sew` op (used for organic sheets). Since milestone 5 the card's first button, Open in Model, sews any mesh part's flat faces into a solid or a sheet (section 16). | `src/app/model/tree.ts:61`, `crates/lime-model-occt/src/tree/k1.rs:561` |
| Stage | An import lands in Prepare (`fx.setStage("prepare")`). Files are app level. | `files.ts:125`, `docs/plan-interaction-model.md` section 1 |
| "Don't print" | A part can stay in the project, Model and Pose and be left out of the slice and print files. | `PlateObject.dontPrint`, `docs/plan-dont-print.md` |
| Progress, cancel, limits | None for imports. A newer Open drops an older result (`meshEpoch`) but the Rust work runs to the end. Limits are file size only (256 MiB). | `files.ts`, `open_file.rs`, `mcp/workspace.ts` |
| MCP | `mesh_import {path, stepToleranceMm, pieces}` adds STL, 3MF and STEP through the in-process engine (`lime-mcp-engine`, which calls the same `mesh_preview_tol`). | `mcp/schema.ts:1566`, `mcp/session/plate.ts:239` |
| Notices | `third_party/occt/` and `third_party/fonts/` hold notices. There is no About screen and no combined third-party list. | `third_party/`, `tools/occt/stage_bundle.py` |
| Licence gate | CI's "New engine dependencies stay MIT or Apache-2.0" greps `cargo tree -p lime-mcp-engine` for GPL. `lime-slice-core` is inside that tree. It does not cover npm packages. | `.github/workflows/ci.yml:1130` |
| Bundle budget | The first chunk may grow 5 % over 1,487,717 bytes (about 74 kB). A dynamic `import()` gets its own chunk and stays out. `--update` is never run to pass a PR. | `tools/ci/bundle-budget.mjs`, `bundle-budget.json` |

## 2. OpenSKP: the Rust port and the TypeScript port

Read from the repository at `97afe5db` (2026-12-08) and the npm package `openskp@1.8.0`.

| | Rust (`packages/rust`) | TypeScript (npm `openskp`) |
|---|---|---|
| Version | 1.8.0, by git tag `v1.8.0` (`fe47a096`). **Not on crates.io.** | 1.8.0 on npm (2026-12-04). |
| Reads SketchUp 2021+ files (the zip container) | yes | yes |
| Reads classic files (SketchUp 3 to 2020) | yes, every version in the parity table | yes; one wild SketchUp 5 file fails, and SketchUp 3 to 5 samples come in empty (upstream issue #831) |
| Components, groups, nesting, instance transforms | yes | yes |
| Tags (layers), their colour and visibility | yes; the scene builder reports visibility but does not apply it | same |
| Hidden faces and placements | left out of the scene by default | same |
| Materials and textures | colours, texture average colour, PNG textures built in | same |
| Units | geometry is always inches inside the file; scenes come out in metres; the file's display unit is reported | same |
| A "front side only" option (no reversed back copies) | **no**; back copies are listed per primitive (`back_triangles`) | yes (`frontSideOnly`) |
| Progress | a progress callback; **no cancel** | same |
| Writer | classic SketchUp 2017 files only; the 2021+ writer is not ported (upstream issue #862) | classic and 2021+ |
| Dependencies | **none**: DEFLATE, ZIP and FlatBuffers are in the crate | `earcut` (ISC), `fflate` (MIT, Lime already ships it), `flatbuffers` (Apache-2.0) |
| Licence | MIT | MIT, and its dependencies are ISC, MIT and Apache-2.0 |
| Size | 37,500 lines; `unsafe` used 0 times; a release build takes 32 s on 4 jobs; the spike's whole executable is 1.5 MB | `dist` is 1 MB; a minified bundle of `buildScene` alone is 181 kB (66 kB gzipped), of `parseSkp` alone 137 kB (48 kB) |
| Toolchain | needs Rust 1.88, the same as Lime's workspace `rust-version` | Node 22.12 or later |
| Known large-file limit | none written; see the spike | "a 113 MB file needs 8 to 16 GB of Node heap"; a browser tab may not read files over about 150 to 200 MB (its README) |
| Tests | 796 `#[test]` functions, 118 fixture files; CI runs `cargo test --release --locked` and a byte-for-byte writer check against the C++ port | about 785 tests, 109 fixture files |
| Age | the port started 2026-11-07 (92 commits) | started 2026-06-18 (300 commits) |

Maintenance of the project as a whole: first commit 2026-06-18, 1,059 commits, one main author (819 commits) and about
ten other contributors, 223 stars. Releases every one to three weeks (1.4.0 on 2026-10-27 to 1.8.0 on 2026-12-04, all
ports together). 27 open issues, 2 open pull requests. A "Fuzz Readers" CI job feeds mutated fixtures to every reader.
The repository and every port carry the line that the project is "not affiliated with or endorsed by Trimble Inc. or
SketchUp".

### Decision D1: which port

- **A. Rust**, inside `lime-slice-core`, next to the STEP and 3MF readers.
- **B. TypeScript**, in `src/`, loaded with a dynamic `import()` when a `.skp` is picked; the MCP would add the npm
  package too.
- **C. Both**: TypeScript in the window, Rust for the MCP.

| | A. Rust | B. TypeScript | C. Both |
|---|---|---|---|
| One reader for the window, the browser build and the MCP | yes: Tauri, `/api/mesh` and `lime-mcp-engine` all call `lime-slice-core` | no: the MCP would need its own copy in `mcp/` | no |
| Speed and memory (section 3) | 2 to 7 times faster on every file; a quarter of the memory on the dense sphere | slower; ran out of memory on the doubling chain | |
| First-chunk budget | no change | none if lazy; 181 kB in its own chunk, more than twice the 74 kB headroom if it ever slipped into the first chunk | |
| Licence gate | covered by the existing `cargo tree` check | not covered: the gate does not read npm | |
| New dependencies | one crate, zero of its own | three packages | four |
| Risk | the youngest port (one month); a git dependency, the first in the workspace | the most used port; a known heap ceiling | twice the upkeep, and two readers that disagree (section 3) |

**Recommended: A, Rust.** The window, the browser build and the MCP already share `lime-slice-core`, so one reader serves
all three and cannot drift. It has no dependencies, needs the toolchain Lime already pins, and was faster and leaner on
every file. Its youth is the risk: the plan pins one commit (D2), and the tests in section 9 read every fixture we commit
on every CI run, so an upgrade that changes geometry fails loudly.

### Decision D2: how Lime depends on it

- **A. A git dependency pinned to a commit:** `openskp = { git = "https://github.com/iamahsanmehmood/openskp", rev =
  "fe47a09662e7847621a5752e514fe03f1b692d8a" }` (tag `v1.8.0`). `Cargo.lock` records it; `--locked` builds keep working.
- **B. A vendored copy** in `third_party/openskp/` (37,500 lines), updated by hand.
- **C. Wait for crates.io.**

**Recommended: A.** It is the form OpenSKP's own README gives. Upgrades are one line and one `Cargo.lock` change, read in
review. B puts 37,500 lines of someone else's code in Lime's reviews. C has no date. If GitHub is unreachable, CI fails
the same way it does for crates.io today. It is the workspace's first git dependency, so the PR says so.

## 3. The spike

Built and run on this machine on 2026-12-08, in a scratch folder outside the repository. Nothing from it is committed.

- Rust: `openskp` at `97afe5db` (35 commits after `v1.8.0`, 13 of them in the Rust or TypeScript ports), release build,
  `CARGO_BUILD_JOBS=4`, rustc 1.88. One process per file; memory is the process's peak private bytes.
- TypeScript: `openskp@1.8.0` from npm, Node 24.16. One process per file; memory is peak resident size, which includes
  Node's own 60 MB or so.
- Each file was read twice: once to the model (`parse`), once to the triangulated scene (`build_scene`). Positions were
  turned from the scene's metres, Y up, into Lime's millimetres, Z up: `(x, y, z) -> (1000x, -1000z, 1000y)`.
- Open edges were counted the way `edgeReport` does: corners welded at 1 µm, per object (per placement path), back-side
  copies left out.

### Files

| Set | Files | Where from |
|---|---|---|
| OpenSKP's samples | `modern_house.skp`, `chair_and_table.skp`, both written by OpenSKP's own writer (version `{17.0.1}`) | `examples/web-viewer/samples/` (MIT repository) |
| OpenSKP's Rust fixtures | all 118 `.skp` files, SketchUp 3 to 2027, synthetic and SketchUp-saved | `packages/rust/tests/fixtures/` |
| One more sample | `garden_studio_su2017.skp`, also `{17.0.1}` | `packages/cpp/tests/fixtures/` |
| Written with OpenSKP's writers | `parts_classic.skp`, `parts_vff.skp`: a 20 mm cube component placed four times (plain, painted blue, hidden, on a hidden tag), a red group, an open box, a box with one face reversed, a loose polyline. `tagface_*.skp`: faces on a hidden tag, at the root and inside a group. `balls200_classic`, `balls1000_classic`, `balls1000_vff`: a 3,968-triangle sphere component placed 200 or 1,000 times. `groups5000_vff`: 5,000 box groups. `sphere_dense_vff`: one sphere of 516,960 triangles. | a scratch script using the npm package's `create()` and `createVff()` |

No public sample files from other sites were used: none found had a licence that clearly allows test use.

### Every fixture, both ports

121 files (118 fixtures, 2 samples, the garden studio):

| | Count |
|---|---|
| Read by both | 120 |
| Read by Rust only | 1: `vff_doubling_chain.skp` (below). The TypeScript process aborted (exit 134) at Node's default heap. |
| Same triangle count | 115 of 120 |
| Same surface area (within 0.01 %) | 116 of 120 |
| Same bounding box (within 0.05 mm) | 118 of 120 |
| Total time for the 120 | Rust 1.7 s, TypeScript 8.8 s |

Where the ports disagree:

| File | Rust | TypeScript |
|---|---|---|
| `Untitled.skp` (saved by SketchUp 2025) | 16,883 triangles, 89.73 m² | 18,636 triangles, 92.79 m²: 10 % more triangles and 3 % more area, spread over the root and many window components |
| `coedge_orientation_regression.skp` (SketchUp 2026) | 291,561 triangles | 292,812 (0.4 % more), area 0.07 % more |
| `modern_house.skp` | 511 | 512, same area |
| `legacy_v4_image.skp`, `legacy_v8_image.skp` (image entities) | 6 triangles each | 0 and 2 |

Which port is right on `Untitled.skp` was **not established**: that needs SketchUp itself. It is one more reason for one
reader (D1), and for tests that pin our own fixtures' numbers.

### Real and large files

| File | Size | Version | Rust parse + scene | TypeScript parse + scene | Rust memory | TS memory | Triangles | Size (mm) | Open edges |
|---|---|---|---|---|---|---|---|---|---|
| `modern_house` | 52 kB | OpenSKP writer | 3 + 2 ms | 18 + 19 ms | 3.5 MB | 67 MB | 511 | 18,034 × 14,732 × 4,064 | 67 |
| `chair_and_table` | 31 kB | OpenSKP writer | 1 + 1 ms | 17 + 15 ms | 2.1 MB | 63 MB | 704 (352 are back copies) | 1,245 × 508 × 864 | 128 |
| `garden_studio_su2017` | 781 kB | OpenSKP writer | 3 + 10 ms | 26 + 34 ms | 6.3 MB | 70 MB | 2,632 | 80,000 × 70,000 × 5,061 | 24 |
| `gondola_v20` | 773 kB | SketchUp 2020 | 55 + 116 ms | 89 + 424 ms | 39 MB | 208 MB | 57,505 | 3,820 × 4,817 × 3,140 | 10,095 |
| `Untitled` | 416 kB | SketchUp 2025, mm | 42 + 64 ms | 214 + 232 ms | 12 MB | 158 MB | 16,883 / 18,636 | 13,417 × 7,247 × 2,820 | 3,713 |
| `coedge_orientation_regression` | 5.5 MB | SketchUp 2026 | 406 + 886 ms | 1,256 + 4,685 ms | 129 MB | 785 MB | 291,561 | 3,539 × 1,442 × 1,346 | 51,275 |
| `groups5000_vff` | 2.1 MB | written | 207 + 297 ms | 629 + 741 ms | 76 MB | 453 MB | 60,000 | 10,600 × 10,600 × 600 | 0 |
| `balls1000_vff` | 154 kB | written | 21 ms + 4.3 s | 103 ms + 13.4 s | 892 MB | 941 MB | 3,968,000 | 795 × 795 × 20 | 0 |
| `sphere_dense_vff` | 14.8 MB | written | 2.8 + 4.6 s | 6.4 + 9.8 s | 1.09 GB | 4.62 GB | 516,960 | 100 × 100 × 100 | 0 |
| `vff_doubling_chain` | **7 kB** | 2025 format, synthetic | 1 ms + **94 s** | out of memory | **33 GB** | — | 8,388,608 | 5,690 × 102 × 0 | — |

What the numbers say:

- **Units are exact.** A cube written as 20 mm (20/25.4 inches) reads as 20.00 mm in both ports, classic and 2021+. The
  file's display unit ("Inches", "Millimeter", or empty in classic files) does not change the geometry.
- **Real SketchUp models are not watertight.** Of the five files in the spike that SketchUp itself saved
  (`gondola_v20`, `Untitled`, `SU_File`, `capilla_quiroz_v17`, `coedge_orientation_regression`), four have open edges,
  from 101 to 51,275. Even the writer-made samples have some (24 to 128). Architectural models are also large: the
  garden studio sample is 80 × 70 m, the house 18 × 15 m; neither fits a bed without scaling.
- **Back copies would double the walls.** Where a face is painted on one side only, the scene adds a reversed copy for
  the other side: half the triangles of `chair_and_table`, 40 % of `coedge_orientation_regression`. A printable mesh
  must leave them out.
- **Tag visibility is not applied.** In both ports, a cube placed on a hidden tag and faces on a hidden tag come into the
  scene. A hidden placement and hidden faces are left out.
- **File size says nothing about the work.** `vff_doubling_chain.skp` is 7 kB: 22 levels of components, each placing the
  one below twice, make 8.4 million placements. Rust took 94 s and 33 GB to bake it; TypeScript died. Counting the
  placed triangles from the parsed model, before baking anything, took **under 1 ms** and gave the exact number
  (8,388,608). On `balls1000_vff` the same count gave the exact 3,968,000 in 0.05 ms. That count is the limit's
  measure (D7).
- The reversed face in `parts_*.skp` is invisible to an edge count: the box has no open edge. Lime needs a direction
  check (D6).

## 4. Where it goes

Opening a file is **app level** (interaction model section 1): Open and Add to plate in the File menu, drag and drop,
the command line and the MCP. A `.skp` is one more format of the same two commands; it gets no menu entry of its own.
Its parts land in **Prepare**, as every import does, laid out on the plate. Because they keep where SketchUp put them
(D5), **Pose** shows the model assembled as it was drawn.

### Decision D3: who turns the file into triangles

- **A. Lime's own walk over the parsed model.** OpenSKP reads the file (`parse_skp`); Lime walks the definitions and
  placements itself and triangulates each face with OpenSKP's public `triangulate_face_3d`.
- **B. OpenSKP's scene builder** (`build_scene`), then Lime filters the result: drop back copies through
  `back_triangles`, drop placements on hidden tags through each mesh's `layer`.

| | A. Own walk | B. Scene builder |
|---|---|---|
| Faces on a hidden tag | left out | cannot be: the scene does not keep a face's tag |
| Back copies | never made | made, then dropped |
| The limit (D7) | checked before any triangle is made | needs the same count first, then a second parse |
| Cancel | checked between definitions | not possible inside `build_scene` |
| What becomes one object (D4) | Lime's rule | rebuilt from path strings |
| Code | about 400 to 600 lines in `lime-slice-core` | about 150 |
| Drift from upstream's colour rules | Lime owns the colour rule (face material, else the nearest painted placement above it, else none) | none |

**Recommended: A.** Hidden tags, the limit and cancel all need it. The test in milestone 1 keeps it honest: on every
committed fixture without hidden tags, Lime's triangles match `build_scene`'s front-side triangles in count and area.

### Decision D4: what becomes one object

- **A. One object per top-level group or component.** Anything nested inside it is part of it. Faces drawn loose at the
  model's root become one more object, named after the file.
- **B. One object per innermost placement** (every nested component on its own).
- **C. One object for the whole file**, with the toast offering to separate it, as a STEP assembly does.

What A gives on the spike files: `chair_and_table` 2 parts (Chair, Table); `modern_house` 7 (Deck, Front door, Living
block, Living roof, Site, Studio, Studio roof); `gondola_v20` 23; `coedge_orientation_regression` 5; `garden_studio` 99,
because every fence post, deck board and stepping stone is its own group at the top; `groups5000_vff` 5,000, over the
cut-off below. B would split the chair into its backrest cushion, backrest frame, seat and each leg.

**Recommended: A.** In SketchUp a part is a group or a component at the top; nesting is how people build a part from
pieces. The owner's rule for MCP assemblies is one object per part (memory: separate model objects). B breaks a door
into its hinges; C hides the parts behind a second step. **Above 200 objects** the file comes in as one object instead,
with a note giving the count ("garden_studio.skp has 1,240 parts; it came in as one object. Hide tags in SketchUp, or
group parts, to bring it in part by part"). 200 is a guess at what the object list stays usable with; question 4.

Names: the placement's name, else its component's name, else `<file>-<n>`; repeats get " 2", " 3" through
`unusedName`. Names that only number an unnamed item (SketchUp's own "Group#3", or OpenSKP's stand-in "Component_5") are skipped
for the next choice.

### Decision D5: where each object sits

- **A. As placed in SketchUp.** Each object's mesh is in the model's frame: its placement transforms are applied, a
  mirrored placement has its triangles turned back the right way, `modelPose` stays absent. Pose shows the model as
  drawn; Prepare lays the parts out (Arrange) for the bed.
- **B. In its component's own frame**, with the placement stored as `modelPose`.

**Recommended: A.** It is what a STEP assembly's pieces do today, it needs nothing new, and Prepare's Lay flat and Rotate
work the same either way. B only pays off for repeated components, and Lime has no shared meshes to pay it into.

Size: parts come in at the size drawn, in millimetres. A house does not fit a bed; the bed warning says so, and
Prepare's Scale (S) shrinks it. Nothing is scaled without a click.

### Decision D6: what is left out, and what is fixed

Left out, and counted in the import note:

| What | Why |
|---|---|
| Faces and placements hidden in SketchUp | SketchUp does not draw them. |
| Placements and faces on hidden tags | The same; the MCP can ask for them (`hiddenTags: true`). |
| Edges with no face (lines, arcs, circles drawn as lines) | Nothing to print. Counted: "41 loose lines were left out." |
| Back-side copies | One surface is one surface. Counted in the MCP reply only: the person did not draw them. |
| Text, dimensions, guides, section planes, images, scenes, cameras | Not geometry. |
| Textures | Not printable. A textured material counts as its average colour where colour is kept (D8). |

Kept as they are, **never invented**:

- Open edges stay open. After the import, each part with open edges shows the existing "Close holes · N open edges"
  button, and the import note names them: "3 of 7 parts have open edges: Roof, Wall west, Window. Close holes is in each
  part's panel." Nothing is closed without a click.
- A part that encloses no volume (a lone face, a flat plan, a sheet) comes in with **Don't print** set, so it stays
  visible in Pose and is left out of the slice. The note says so: "Floor plan encloses nothing, so it is set to Don't
  print." The person can untick it.

Faces that point the wrong way (SketchUp's "reversed faces", common in drawn models):

- **A. Turn them on import.** Within each connected piece, faces are turned to agree with their neighbours across shared
  edges; a closed piece is then turned outward (positive volume). No point moves and no triangle is added. The note
  gives the count: "12 faces of Bracket faced inward and were turned."
- **B. Only report them**, with a new "Fix face directions" button beside Close holes.
- **C. Leave them.**

**Recommended: A.** In SketchUp the front and back of a face are a matter of colour, not of solid and empty, so turning
them changes no shape the person drew. Lime has no direction check today, so the slicer's handling of a reversed face
(it unions loops with the non-zero rule, `crates/lime-slice-core/src/poly.rs`) was not measured; milestone 1 slices the
`parts` fixture both ways and records it. A piece that is open and cannot be made to agree (a Möbius-like strip) is left
as it is and named in the note.

### Decision D7: big files

- **The limit is placed triangles, not bytes.** Before any triangle is made, Lime counts the placed triangles from the
  parsed model (under 1 ms on every spike file). Over the limit, the import stops and changes nothing: "house.skp places
  8,388,608 triangles; 5,368,707 is the most. Hide tags in SketchUp, or export the parts you want to print." The limit
  is **5,368,707**, the most triangles a 256 MiB binary STL (Lime's file cap) can hold, so a `.skp` can never bring in
  more than an STL can.
- **Progress.** Reading reports OpenSKP's stages, then "Building part 37 of 120". The window shows it in the existing
  toast line, as STEP separation does ("Reading the 12 solids of …").
- **Cancel.** The toast has a Cancel button. Lime's walk checks a cancel flag between definitions (the crate already has
  `cancel.rs` for slicing). OpenSKP's own parse cannot be stopped; it was under 3 s on the 14.8 MB file, and its result is
  dropped. The MCP's existing job form (`LONG_CALLS`) covers the same call.
- The file cap stays 256 MiB.

### Decision D8: colours

- **A. Dropped.** The note lists the materials used. The same as 3MF today.
- **B. One display colour per object:** the material covering most of its area (a textured material counts as its
  average colour). A new optional `PlateObject.color`, saved in `.lime`, drawn in Prepare and Pose, never read by the
  slicer. Later 3MF imports could fill it too.
- **C. Split each part by material**, one object per colour.

**Recommended: A in milestones 1 to 3, B as milestone 4.** Import should land without a new plate field; a display colour
is a separate, small change that also helps 3MF and assemblies in Pose, and wants its own review. C breaks parts apart for
a reason that has nothing to do with printing.

### Decision D9: mesh only, or into Model

- **A. Mesh only.** Parts are meshes: they print, Pose moves and joins them, and Model shows its "This object is a mesh"
  card.
- **B. Also "Open in Model"**, later. A SketchUp face is already a flat polygon with holes, so a part can become an Open
  CASCADE solid face for face: write each part as a STEP of its flat polygons (not triangles) and sew it with the existing
  `sew` op (`makeSolid`). A closed part becomes a solid with the faces the person drew; an open one becomes a sheet.
- **C. Sew every part on import.**

**Recommended: A now, B as milestone 5, never C.** Sewing costs kernel time on every part of a big model, most parts are
printed as they are, and open parts would come in as sheets that Slice refuses. B's cost was **not measured**: the
kernel time for sewing a 291k-triangle file's 5 parts is the first number milestone 5 records.

B as built (section 16) differs in two ways: it works on any mesh part, not only SketchUp's, and it rebuilds the flat
faces from the part's triangles, since the plate keeps no `.skp`. It hands the kernel faces, not a STEP file.

### Decision D10: the MCP

- **A. `mesh_import` takes `.skp` too.** `pieces` (already "an object per STEP solid") becomes "an object per part":
  default **true** for `.skp` (D4), `false` gives one object. One new field, `hiddenTags` (boolean, default false).
- **B. A new tool `skp_import`.**

**Recommended: A.** Opening a file is one idea with one tool (rule R7). A new tool would repeat `path`, the size cap, the
job form and the reply.

## 5. The six questions

| # | Question | Answer |
|---|---|---|
| 1 | Which stage? | **App level** (files). Parts land in Prepare, laid out on the plate; Pose shows them as drawn. |
| 2 | Its one home? | **File → Open** (replace the plate) and **File → Add to plate**. Drag and drop, the command line, a second launch and the MCP bridge all go through the same read. No new menu entry, sheet or rail tool. |
| 3 | Its command? | The existing `open` ("Open mesh or project", File, Ctrl+O) and `add-to-plate` ("Add to plate", File, Ctrl+Shift+O). Their keywords gain "skp sketchup". No new command or key. |
| 4 | When can it not run? | The commands are never disabled by it. A file that cannot be read is refused in the error toast with Retry, as today: over 256 MiB; over 5,368,707 placed triangles (D7); "This SketchUp file has no faces to print (it holds 41 lines)."; a parse error, with OpenSKP's stage ("SketchUp file could not be read at tlv_walk, record 1,203 of 5,881."). A classic file whose root walk stopped early (`unread_root_entities` above 0) comes in with a warning naming the count. |
| 5 | Its word? | **SketchUp file**, extension `.skp`. Picker filter "SketchUp file (.skp)"; MCP description "Add an .stl, .3mf, .step, .stp or .skp file"; guide section "SketchUp files". A part of it is a **part** (the plate's word); SketchUp's own words (group, component, tag) appear only in the note, where they say what was in the file. |
| 6 | How is it undone? | As Open and Add are today. An Add of a `.skp` is **one** plate undo step that removes all its parts (`noteEdit` … `flushEdit`, as Separate does); Ctrl+Z in Prepare, `plate_undo` over MCP. |

## 6. What the person sees

With OpenSKP's `chair_and_table.skp` (the numbers are the spike's):

1. They pick it with Add to plate (or drop it with Shift).
2. The toast reads "Reading chair_and_table.skp…", then "Building part 1 of 2…", with Cancel.
3. Two parts appear on the plate, arranged clear of each other, named as in SketchUp: "Chair" (188 triangles) and
   "Table" (164).
4. One note toast, at warning level because something is open:
   "chair_and_table.skp: 2 parts from SketchUp 2017, 352 triangles. Both have open edges: Chair (64), Table (64). Close
   holes is in each part's panel."
   Back-side copies (352 triangles in this file) are left out without a mention: they are not something the person drew.
5. Pose shows the chair beside the table, as drawn.
6. Ctrl+Z removes both.

With `modern_house.skp`, seven parts come in, and four of them have open edges (Front door 4, Living block 43, Site 4,
Studio 16).

## 7. MCP

```json
{ "tool": "mesh_import", "args": { "path": "chair_and_table.skp" } }
```

Fields: `path` (required), `pieces` (`.skp` default true), `hiddenTags` (`.skp` only, default false),
`stepToleranceMm` (STEP only; refused for other files, as now).

Reply:

```json
{ "ok": true, "file": "chair_and_table.skp", "sketchup": "{17.0.1}",
  "objects": [ { "id": "obj_4", "name": "Chair", "triangles": 188, "openEdges": 64 },
               { "id": "obj_5", "name": "Table", "triangles": 164, "openEdges": 64 } ],
  "turnedFaces": 0, "dontPrint": [],
  "leftOut": { "hidden": 0, "hiddenTags": 0, "looseLines": 0, "backSides": 352, "images": 0, "textures": 0 },
  "materials": ["…"],
  "note": "2 parts from SketchUp 2017. Both have open edges: Chair (64), Table (64); mesh_close_holes closes them." }
```

Refusals (the call changes nothing): the existing `not-found`, `too-large` and `unsupported`; new
`too-many-triangles` with the count and the limit. Over 200 parts the call succeeds with one object and says so in
`note`.

Guide text (`guide {topic: "import"}`, found by `guide {query: "sketchup"}`):

> **SketchUp files.** `mesh_import {path: "x.skp"}` adds each top-level group or component as its own part, where
> SketchUp placed it, in millimetres. Hidden items, items on hidden tags, loose lines, text and images are left out and
> counted; `hiddenTags: true` brings tagged items in. Faces that point inward are turned. Open edges stay open:
> `mesh_close_holes` closes them. A part that encloses nothing is set to Don't print. `pieces: false` gives one object.
> Over 5,368,707 placed triangles the file is refused.

`docs/mcp-server.md` and the `/lime-slice` skill get the same sentences.

## 8. Notices and licence

- Add `third_party/openskp/LICENSE` (OpenSKP's MIT text, "Copyright (c) 2024-2026 Ahsan Mehmood") and
  `third_party/openskp/NOTICE.md`: what Lime uses (the Rust port, its commit), that the format was reverse-engineered by
  the OpenSKP project, and: "Lime Slice and OpenSKP are not affiliated with or endorsed by Trimble Inc. or SketchUp.
  SketchUp is a trademark of Trimble Inc."
- The MIT notice must travel with the binaries. Today only OCCT's notices are bundled (`tools/occt/stage_bundle.py`), and
  only with the OCCT bundle. Milestone 1 adds `third_party/openskp/` to the resources every installer carries, and the
  release check that already looks for licence files in the Linux package (`release.yml:408`) looks for this one too.
- The CI licence gate already reads `lime-slice-core`'s tree; OpenSKP's `MIT` passes it.
- No IngeTrazo code, text or file is used. The fixtures are generated (section 9).
- The note's wording and the picker never say "SketchUp import by Trimble" or use SketchUp's logo.

## 9. Tests

- **Fixtures, generated and committed with their script.** `tools/gen_skp_fixtures.mjs` writes, with OpenSKP's npm
  writer (`openskp` as a pinned devDependency, never shipped):
  - `parts_classic.skp` and `parts_vff.skp` (the spike's parts file, plus a mirrored placement), about 10 kB each;
  - `tagged_faces.skp` (faces on a hidden tag, at the root and in a group);
  - `flat_plan.skp` (one face, no volume);
  - `nested.skp` (a component of components, to prove D4).
  They go in `crates/lime-slice-core/tests/fixtures/skp/`. Under 60 kB together. The guard's file is not committed: the
  test builds a 22-level doubling chain in memory with the Rust writer (`openskp::create`). **Never company files**, and
  none of OpenSKP's SketchUp-saved fixtures, whose origin is not ours to vouch for.
- **Rust (`lime-slice-core`).** The parts file: 6 objects with their names, a 20 mm cube is 20.000 mm, the hidden
  placement and the hidden-tag placement left out, 1 loose line counted, the open box has 4 open edges, the reversed face
  turned (1 face), the mirrored placement has positive volume. Tagged faces left out at both levels. The flat plan set to
  Don't print. The doubling chain refused in under 100 ms with the exact count. Lime's walk against `build_scene`'s
  front-side triangles on every fixture without hidden tags: same count and area. A truncated and a corrupted file give
  an error, never a panic (the call runs inside `catch_unwind`).
- **Unit (`tools/unit-tests.txt`).** `src/skp-note.test.ts`: the note text for each case above. `mcp/skp-import.test.ts
  # os`: `mesh_import` of the parts file, `pieces: false`, `hiddenTags: true`, the refusal, `plate_undo` removing all
  parts.
- **e2e (`test:smoke` in `package.json`).** `e2e/skp-import.spec.ts`: Add to plate with the parts file (the engine reply
  mocked as `step-solids.spec.ts` does), the parts appear with their names, the note shows, Ctrl+Z removes them all.

## 10. Milestones

Each is its own PR into `main`, with this plan as its spec.

| # | What | Proof | Size |
|---|---|---|---|
| 1 | **Read SketchUp files in the engine.** The `openskp` dependency (D2), the notices (section 8), Lime's walk (D3) with the object rule (D4), frames (D5), what is left out and turned (D6), the limit and cancel flag (D7). A new engine call returns the parts as binary STL bytes plus the counts. The fixtures and their script. | The Rust tests of section 9. The reversed-face slice measured with and without turning, recorded here. The licence gate green. Build time and binary growth of `lime-slice-core` recorded. | medium |
| 2 | **In the window.** `.skp` in both pickers, drag and drop, `OPEN_EXTENSIONS`, the keywords, progress and Cancel in the toast, the note, one undo step, Don't print on flat parts. | `e2e/skp-import.spec.ts` in `test:smoke`; the note unit test. Screenshot in the owner's dark 1440×1000 view with `chair_and_table.skp` in Prepare and Pose. | medium |
| 3 | **MCP.** `mesh_import` for `.skp` (D10), `too-many-triangles`, the reply, the guide section, `docs/mcp-server.md`, the skill. | `mcp/skp-import.test.ts`. | small |
| 4 | **Display colour per part** (D8 B), if the owner wants it. `PlateObject.color`, saved in `.lime`, drawn in Prepare and Pose; filled from the material with the most area. Since `docs/plan-kicad-parts.md` milestone 1 the field, its drawing (Pose only, that plan's D4), saving, undo and every export exist: this milestone is only the area rule that fills it from the SketchUp read. **Built, 10.2.0**: a part mostly unpainted keeps the palette's colour. | Unit test of the area rule; save and reopen keeps it; a slice request is byte-identical with and without it. | small |
| 5 | **Open in Model** (D9 B), if the owner wants it. A part written as a STEP of its flat faces and sewn into a solid or a sheet. | Kernel test: the parts file's cube becomes a 6-face solid; the open box becomes a sheet. Sewing time recorded for the five parts of `coedge_orientation_regression`. | medium |

Out of scope, possible later:

- **Writing `.skp`.** OpenSKP writes SketchUp files too (the Rust port classic 2017 only; 2021+ in TypeScript, Python
  and .NET). An "Export → SketchUp file" for a posed assembly would be a milestone of `docs/plan-export-and-linking.md`.
- Keeping SketchUp's scenes, cameras, or Dynamic Component attributes.
- Textures, and per-face colours.
- Choosing tags in a dialog before the import.

## 11. Questions for the owner

**Approved 2026-12-08: all nine as recommended** (D1 a, D2 a, D3 a, D4 a with 200, D6 a and a, D8 a now and b later, D9 a now and b as milestone 5, D10 a).

1. **Which port (D1).** (a) Rust in `lime-slice-core`; (b) TypeScript in `src/`, loaded on demand; (c) both.
   **Recommended: (a).** One reader for the window, the browser build and the MCP; no dependencies; faster and leaner on
   every spike file; no bundle cost.
2. **How to depend on it (D2).** (a) git dependency pinned to `fe47a096` (`v1.8.0`); (b) a vendored copy; (c) wait for
   crates.io. **Recommended: (a)**, the workspace's first git dependency.
3. **Who makes the triangles (D3).** (a) Lime's own walk with OpenSKP's face triangulator; (b) OpenSKP's scene builder,
   filtered. **Recommended: (a)**: faces on hidden tags, the limit before any work, and Cancel all need it.
4. **What is one object (D4).** (a) each top-level group or component, one object over 200; (b) each innermost
   placement; (c) one object with the Separate offer. **Recommended: (a)**, and tell me if 200 is the wrong number.
5. **Reversed faces (D6).** (a) turned on import and counted; (b) reported, with a new fix button; (c) left alone.
   **Recommended: (a).** No point moves and nothing is added.
6. **Flat parts (D6).** (a) imported with Don't print set; (b) imported as ordinary parts. **Recommended: (a).**
7. **Colours (D8).** (a) dropped; (b) one display colour per part, milestone 4; (c) one object per colour.
   **Recommended: (a) now, (b) later.**
8. **Model (D9).** (a) mesh only; (b) "Open in Model" later, sewing the drawn faces; (c) sew on import.
   **Recommended: (a) now, (b) as milestone 5.**
9. **MCP (D10).** (a) `mesh_import` takes `.skp`; (b) a new tool. **Recommended: (a).**

## 12. Not verified

- Which port is right where they disagree (`Untitled.skp`: 10 % of triangles, 3 % of area). Needs SketchUp.
- Any `.skp` larger than 14.8 MB, and any real architectural file of tens or hundreds of megabytes. The spike had none
  whose licence allows use.
- ~~What the slicer does with a reversed face inside a closed part~~: measured in milestone 1 (section 13).
- The 200-part cut-off: a guess, not measured against the object list.
- ~~The time to sew a part's faces in OCCT~~: measured in milestone 5 (section 16).
- OpenSKP's behaviour on hostile files beyond its own fuzz job; Lime's `catch_unwind` and the triangle limit are the
  guard. The Rust port has no `unsafe`, which was checked; that it never panics was not.
- How fast the Rust port's results change between releases: it is one month old. The fixture tests pin our numbers so an
  upgrade that changes them is seen.

## 13. Milestone 1: results and departures

Built on `claude/skp-import-m1` from `main` at `ce3b7e3b`. Measured on this machine (Windows 11, rustc 1.88,
`CARGO_BUILD_JOBS=4`) on 2026-12-08.

### What landed

- `openskp` as a git dependency of `lime-slice-core`, pinned to `fe47a096` (`v1.8.0`), in `Cargo.lock`. It is the
  workspace's first git dependency. CI fetches it from GitHub like a crates.io crate (no job builds `--offline`), and
  `Swatinem/rust-cache` keeps `~/.cargo/git` with the registry. The licence gate (`cargo tree -p lime-mcp-engine`)
  reads it as `MIT`.
- `lime_slice_core::load_skp(filename, bytes, &SkpOptions) -> Result<SkpImport, SkpError>`
  (`crates/lime-slice-core/src/skp.rs`). Options: `pieces` (default true), `hidden_tags`, a `cancel` flag
  (`Arc<AtomicBool>`) and a `progress` callback (OpenSKP's stages, then "part n of m"). Each `SkpPart` carries its
  binary STL bytes (millimetres, SketchUp's frame, Z up), `triangles`, `open_edges`, `turned_faces`,
  `unturnable_pieces` and `encloses_nothing`. The import carries `sketchup`, `units`, `parts_in_file`, `joined`,
  `placed_triangles`, `turned_faces`, `left_out` (`hidden`, `hidden_tags`, `loose_lines`, `back_sides`, `images`,
  `textures`), `materials` and `unread_root_entities`. `SkpError` is `TooManyTriangles`, `NoFaces`, `Unreadable` or
  `Cancelled`, each with its sentence and a `code()` for the MCP (`too-many-triangles`, ...). The whole call runs inside
  `catch_unwind`. The STL bytes are not serialized (`#[serde(skip)]`): milestone 2 picks how they reach the window.
- `third_party/openskp/LICENSE` and `NOTICE.md`. `src-tauri/tauri.conf.json` bundles the folder as
  `licenses/openskp/`, so every installer carries it (the release builds merge `tauri.occt.json` and the others into
  that base config), and `release.yml`'s `.deb` check looks for both files.
- Five fixtures in `crates/lime-slice-core/tests/fixtures/skp/`, 44 kB together, written by
  `tools/gen_skp_fixtures.mjs` with `openskp@1.8.0` (an exact devDependency, never shipped): `parts_classic.skp`
  (SketchUp 2017 format), `parts_vff.skp` (2021+ format), `tagged_faces.skp`, `flat_plan.skp`, `nested.skp`.
- The tests (`tests/suite/skp_import.rs`, 13, and 4 unit tests in `skp.rs`): every item of section 9's Rust list,
  plus hidden tags brought in, 201 groups joined into one part, a file of lines refused, the cancel flag, progress, and
  the back-side count against `build_scene`'s.

### Measurements

| What | Result |
|---|---|
| Reversed face, sliced (`parts_vff.skp`'s box with its +X face inward; Speed, 0.2 mm, 0.45 mm line) | As drawn: 100 layers, **every one repaired** by the slicer's contour mending, and the "mesh-repair" warning. Toolpaths the same as the turned box: 1,867 extrusion moves, E 803.806 mm. Turned: no repair, no warning, identical to a plain 20 mm cube at the same place. So turning on import changes no toolpath on a closed box; it removes a repair on every layer and the warning the person would see. |
| The nesting bomb (22 levels, 2^23 placed triangles) | Refused before building, with the exact count 8,388,608: **0.4 to 0.6 ms** (release) for the 23 kB classic file the test writes with OpenSKP's Rust writer; **0.6 to 1.0 ms** for a 7.9 kB 2021+ file from the npm writer (not committed); 3.8 ms in the test profile, where OpenSKP is unoptimised. |
| The fixtures | 0.5 to 1.0 ms each, release. |
| One part of 1,000,000 triangles (a 10,000-face grid placed 50 times in one group, 2.4 MB) | 0.9 s, parse (0.15 to 0.27 s) included. The first version took 2.8 s; triangulating each face once per definition and matching edges by sorting brought it down. |
| Build time, `cargo build --release -p lime-slice-core --lib` after `cargo clean -p` | Wall clock 73 s before, 69 s after: within noise. OpenSKP compiles in 26 s on a parallel job while `lime-slice-core` (65 to 73 s) is the critical path. |
| Binary growth | A release program that reads STL only is 2,341,888 bytes; the same program also calling `load_skp` is 3,420,672: **+1.03 MiB** (Windows, thin LTO). This is what milestone 2 adds to the app and milestone 3 to the MCP engine. Nothing calls `load_skp` yet, so this milestone's installers do not grow. |
| Agreement with OpenSKP's scene builder | Every fixture, hidden tags brought in: the same front-side triangle count, the same area (within 1e-4), the same count before building, and Lime's `back_sides` equal to the scene's back copies. |

### Where milestone 1 departs from or adds to the plan

- **Names are made unique within the file** ("Leg", "Leg 2") in the engine, so the MCP and the window get the same
  names; the window's `unusedName` then only has to clear names already on the plate.
- **"Encloses nothing" means every connected piece lies in one plane** (within 1 µm). A lone face, a floor plan and a
  set of flat sheets are caught. A bent open sheet (an L of two faces, a terrain) is not: it comes in as an ordinary
  part with open edges, and Close holes or Don't print is the person's call.
- **A loose line** is one edge with no face, and an arc or a circle drawn as lines counts once (OpenSKP's
  `loose_edge_runs`). The plan's "1 loose line" fixture is a single segment.
- **Hidden and hidden-tag counts are per placed occurrence**: a hidden face inside a component placed four times counts
  four.
- **An open piece is turned the way most of its area already faced**; a closed piece outward. A piece whose faces cannot
  agree is left as drawn and counted in `unturnable_pieces`.
- **The bomb file in the test is 23 kB, not 7 kB**: the Rust writer writes classic files only (section 2). The 7.9 kB
  2021+ version was measured separately (above).
- **A parse error's sentence keeps OpenSKP's own message** after the stage and record: "SketchUp file could not be
  read at tlv_walk, record 1,203 of 5,881 (…)." A component that holds itself, or nesting over 256 deep, is refused as
  unreadable.
- **The placed-triangle count** takes `n + 2h - 2` triangles for a face of `n` corners and `h` holes, without
  triangulating. It equalled OpenSKP's triangulation on every fixture.
- **Corners are welded at 1 µm** before open edges are counted and faces turned, as `edgeReport` does; triangles that
  weld to a line are dropped.

## 14. Milestone 2: results and departures

Built on `claude/skp-import-m2` from `main` at `458fd406` (the merge of #1018). Measured on this machine (Windows 11,
rustc 1.88, `CARGO_BUILD_JOBS=4`) on 2026-12-08.

### What landed

- **Where the reader runs.** There is no WebAssembly build: the browser build reaches the engine over `serve`'s HTTP
  routes, the desktop app over Tauri commands, and both are native Rust. The read is a job on a thread of its own
  (`lime_slice_core::skp_job_start`, `skp_job_poll`, `skp_job_cancel`, in `src/skp_job.rs`), called by the desktop's
  `skp_import_start`, `skp_import_poll` and `skp_import_cancel` commands and by `serve`'s `POST /api/skp/start`,
  `/api/skp/poll` and `/api/skp/cancel`. A reader panic is caught inside `load_skp` and again around the job's thread, so
  a damaged file ends its own job as a refusal ("unreadable") and never reaches the window or the engine's other work.
  Poll gives the last step while the job runs, then its end once (`{state: "done", import}` with each part's binary STL
  in `stlB64`, or `{state: "error", code, error}`), and forgets the job. At most 4 jobs are kept.
- **The window** (`src/app/skp-import.ts`, loaded with the first `.skp` opened): Open and Add to plate, both pickers,
  drag and drop (plain and Shift), and the command line, a second launch and the MCP bridge (`OPEN_EXTENSIONS` gains
  `skp`). The commands `open` and `add-to-plate` gain the keywords "skp sketchup". A toast line shows "Reading x.skp…",
  then "Building part n of m…", with Cancel. The parts land in Prepare, each in the first clear shelf slot
  (`src/plate-parts.ts`), named as the engine names them, a part that encloses nothing with Don't print set. One note
  follows (`src/skp-note.ts`). An Add is one undo step; an Open clears the history as every Open does.
- **Pose** shows each part where SketchUp placed it with no new field: a part's STL is read as an STL file is, so its
  points keep X and Y and its seat on Z = 0 is kept for model space (D5).
- `chair_and_table.skp`, a doll's-house chair and table at 1:12 on a flat rug, drawn by `tools/gen_skp_fixtures.mjs`
  (which now takes file names, so the other fixtures keep their bytes). Three parts: Chair (72 triangles), Rug (2, Don't
  print), Table (60).

### Measurements

| What | Result |
|---|---|
| Desktop program (`lime-slice-desktop.exe`, release, no OCCT) | 33,728,512 bytes on `main`, 34,830,848 on the branch: **+1,102,336 (+1.05 MiB)**, as milestone 1 predicted. |
| NSIS installer (`npx tauri build`, no OCCT) | 11,426,853 bytes on `main`, 11,732,263 on the branch: **+305,410 (+298 KiB)**. |
| WebAssembly | none exists. |
| First chunk (`bundle-budget.mjs`, not `--update`) | 1,497,644 bytes on `main`, 1,497,778 on the branch: **+134 bytes**, the two hooks that load the reader, the pickers' `.skp` and the keywords. The reader's window code is its own 7 kB chunk. |

### Where milestone 2 departs from or adds to the plan

- **The wire is a job, not `/api/mesh`.** Section 1 names `preview_mesh` and `/api/mesh`; a read with progress and
  Cancel needed start, poll and cancel calls, as the auto-ribs jobs have.
- **A refusal or Cancel leaves the plate as it was**, for Open too. An STL that cannot be read empties the plate today;
  a SketchUp file is read before anything is cleared.
- **Cancel answers at once in the window**; the engine's parse runs to its end (D7) and its result is dropped.
- **No picker filter name.** Both pickers are HTML file inputs, in the desktop app too, and an `accept` list has no
  label, so "SketchUp file (.skp)" (section 5, question 5) cannot be shown; the dialog lists `.skp` with the others.
  "SketchUp file" is the word in every message the window writes.
- **The note does not list materials or textures** (D8 A said it would list the materials). Section 6's note does not,
  and the counts stay in the engine's reply for the MCP (milestone 3).
- **Each part is an STL object**, file name `<part>.stl`: a saved project carries the parts' meshes, never the `.skp`.
- **The parts are not grouped as an assembly**, unlike a STEP file's solids after Separate. Pose shows them where they
  were drawn without one; grouping them is a follow-up if the owner wants it.
- The note's wording for cases section 6 does not show: "1 of 7 parts has open edges", "Some faces of X could not be
  made to face one way and were left as drawn.", "3 items at the top of the file could not be read and are missing.",
  and a list longer than six cut to five and a count.

## 15. Milestone 3: results and departures

Built on `claude/skp-import-m3` from `main` at `55615547` (the merge of #1019), on 2026-12-08.

### What landed

- **The in-process engine** (`crates/lime-mcp-engine`) exports `skpStart`, `skpPoll` and `skpCancel`, which call
  `lime_slice_core::skp_job_start`, `_poll` and `_cancel`: the job the window's Add to plate runs. The server calls them
  on the mesh preview's engine process (`mcp/engine.ts`), whose memory cap can end a runaway read without the slicer or
  the modeler. An engine built before them answers "Rebuild the in-process engine. This one does not read SketchUp
  files."
- **The job's wire grew, compatibly.** The start body takes `pieces` (absent is true) and `hiddenTags` (absent is
  false); the window sends neither, so its reads are unchanged. A `too-many-triangles` end also gives `placed` and
  `limit`, a `no-faces` end `looseLines`.
- **`mesh_import {path: "x.skp"}`** (`mcp/session/skp.ts`) lands the parts as the window does (`src/app/skp-import.ts`):
  each part an STL object of the engine's bytes, `<part>.stl`, read through the mesh preview so its seat on Z = 0 is
  kept for model space; named as the engine names it and made unique against the plate (`unusedName`); in the first
  clear shelf slot (`parkClear`, which `addedParts` uses); Don't print where it encloses nothing; not grouped as an
  assembly; the first part selected. The whole add is one plate step, "Add SketchUp file", so `plate_undo` takes every
  part back. The note is the window's (`skpNote`), with `mesh_close_holes` where the window names Close holes
  (`skpNote(..., "mcp")`).
- **The job form.** `mesh_import` was already a detachable long call (`DETACHABLE`, `LONG_CALLS`): a read that outlasts
  the reply time answers with a job and `slice_wait {job}` returns its reply. Its stage is the window's toast line
  ("Reading x.skp…", "Building part 3 of 7…") with a fraction. A SketchUp read is also **stoppable**: `slice_cancel {job}`
  sets the engine's cancel flag, and the call ends `cancelled` with nothing added.
- **The window bridge.** With the live bridge on, the parts reach an open window as any STL object does, with their
  names and Don't print on each row. `app_open {path: "x.skp"}` accepts a SketchUp file in the workspace and sends it
  to the window, which reads it itself (milestone 2 added `skp` to `OPEN_EXTENSIONS`).
- **The guide.** `guide {tool: "mesh_import"}` gives the full description (SketchUp files, the reply, the refusals),
  the fields (`hiddenTags` new, `pieces` and `stepToleranceMm` described) and two `.skp` examples. A new guide topic,
  `guide {topic: "import"}` (`lime://guide/import`), carries section 7's sentences; `guide {query: "sketchup"}` finds
  both. The search reads "SketchUp" in a text as "sketch up" (camel case), so the query word "sketchup" now also looks
  for "sketch" and "skp" (`QUERY_SYNONYMS` in `mcp/catalog.ts`); without it the guide topic was not found. `docs/mcp-server.md` and the served skill (`mcp/skills/lime-slice/SKILL.md`) have the same sentences.
- **Proof.** `mcp/skp-import.test.ts`, `# os` in `tools/unit-tests.txt` (Windows' "MCP server" job runs it with the
  release engine), and on CI's Linux "MCP server" job with `LIME_SKP_ENGINE_REQUIRED=1`, so a missing engine fails
  there instead of skipping. It checks, against the engine's own read of the same file: the parts, their order, names,
  triangles, open edges and Don't print, each part's STL byte for byte, and the note; a 20 mm cube is 20 mm; the
  parts stand clear of each other; a name already on the plate takes the next number; one `plate_undo` takes six parts
  back; `hiddenTags`, `pieces: false`; the flat plan and the chair-and-table rug set to Don't print; the nesting bomb
  (22 levels, written in the test with OpenSKP's npm writer) refused with `placed` 8,388,608 and `limit` 5,368,707 in
  about 60 ms through the whole MCP call; a file of lines (`no-faces`) and a file of text (`unreadable`); the wrong
  option for the file; a 600,000-triangle read cancelled after it became a job, nothing landed; a stand-in window on
  the bridge receiving the three chair-and-table parts with their STL and the rug's Don't print; `app_open` of a `.skp`.
  `crates/lime-slice-core/tests/suite/skp_import.rs` gains the job's options and the refusal's numbers.

### Measurements

| What | Result |
|---|---|
| The nesting bomb through `mesh_import` | refused in 50 to 60 ms (file read, the IPC hop to the engine process, start and poll), the engine's own count well under 1 ms (section 13) |
| `lime_mcp_engine.dll`, release, Windows | 19,966,464 bytes on the branch. The installed engine of 2026-12-07 is 18,890,240: about 1 MiB more, as section 13 predicted. Not an A/B on one base: other work also landed between them. |

### Where milestone 3 departs from or corrects the plan

- **Refusal names (section 7 was wrong).** The MCP had no `not-found`, `too-large` or `unsupported` codes: a missing
  file is `file-not-found`, and a file over the cap or with an extension the server does not open is `bad-path`, as
  for every other file. The new codes are `too-many-triangles` (with `placed` and `limit`), `no-faces` (with
  `looseLines`) and `unreadable`; `cancelled` already existed. All are in `mcp/refusals.ts` and `docs/mcp-server.md`.
- **`stepToleranceMm` was never refused for other files**, as section 7 says it is "now". It is refused for a SketchUp
  file only; STL and 3MF still take it and ignore it. `hiddenTags` is refused for anything but a SketchUp file.
- **Reply rows name the handle `object`, not `id`**, the word every MCP reply uses for a plate handle, and the reply
  gives the first part as `object` too, as a mesh import always has. Rows also carry `bboxMm`, and `turnedFaces`,
  `unturnablePieces` and `dontPrint` when they apply. The reply adds `partsInFile`, `joined`, `placedTriangles`,
  `units` (when the file names one), `unreadRootEntities` (above 0) and `label`.
- **There was no `import` guide topic**; this milestone adds it.
- **An STL, 3MF or STEP `mesh_import` is still not a plate undo step** (it never was); only a SketchUp file's add is,
  because section 5 says so. Making every import undoable is a separate change.
- **The note** is the window's, word for word, apart from the Close holes sentence. Section 7's example note
  ("2 parts from SketchUp 2017. Both have open edges…") predates milestone 2's wording.
- **Don't print in the stand-in window** is checked on the bridge message (`bridgeDontPrint`), because `mirrorPlate`
  leaves the switch to the window's own merge; the app's handling of the switch is milestone 2's and the Don't print
  plan's.

## 16. Milestone 5: results and departures

Built on `claude/skp-import-m5` from `main` at `55615547` (the merge of #1019). Measured on this machine (Windows 11,
Open CASCADE 8.0.2, release bridge, `CARGO_BUILD_JOBS=4`) on 2026-12-08.

### What landed

- **The kernel call `sewMesh`** (`lime-model-occt/src/tree/sew_mesh.rs`, `docs/step-modeler.md`). It takes a mesh's
  triangles (float32 XYZ, base64) and answers the sewn shape in the engine's own format (`brepB64`) with what it found.
  - **Flat faces from triangles** (`src/mesh_faces.rs`, pure Rust): corners welded by their exact bits; degenerate
    triangles and slivers dropped and counted; neighbours across manifold edges grown into regions whose normals agree
    within 1e-4 rad and whose corners lie on the seed's plane; each region's boundary chained into loops, outer loops
    counterclockwise and holes clockwise, each hole given to the smallest outer loop around it. A region whose loops'
    area does not match its triangles' area stays one face per triangle (`keptAsTriangles`).
  - **Sewing** (`build_sewn_flat_faces` in `cpp/kernel.cpp`): one planar face per region, an edge shared by two faces
    built once when the mesh is manifold there, then `BRepBuilderAPI_Sewing` (non-manifold mode off). No free edge: each
    shell becomes a solid, turned outward, checked by `BRepCheck_Analyzer`; several solids are a compound. Otherwise the
    sewn sheet is answered with its free edges counted (`freeEdges`, `freeLoops`, `freeChains`). Nothing is filled.
  - **The limit:** 100,000 triangles (`SEW_MESH_MAX_TRIANGLES`), refused with "This mesh has N triangles; Open in Model
    sews at most 100,000."
- **The window:** the mesh card's first button, **Open in Model** (`src/app/model/open-mesh.ts`), the palette command
  `model-open-mesh`, the reasons in its tip, and Model's Undo and Redo for it.
- **MCP:** `model_open_mesh {object}` (`mcp/session/open-mesh.ts`), one plate step that `plate_undo` takes back, with
  its guide sentence, example and row in `docs/mcp-server.md`.

### The six questions

| # | Question | Answer |
|---|---|---|
| 1 | Which stage? | **Model.** It gives a part a solid for Model to shape; the plate mesh, and so Prepare, does not change. |
| 2 | Its one home? | The **"This object is a mesh" card** in Model, whose first button it now is. The palette runs the same function, switching to Model first. |
| 3 | Its command? | `model-open-mesh`, "Open in Model", group Model, target `#modelEmptyOpenMesh`. No key: it runs once per part. |
| 4 | When can it not run? | Shown disabled with the reason in its tip: "Select a mesh part to open in Model.", "X already opens in Model.", "X has no triangles.", "X has N triangles; Open in Model sews at most 100,000.", "Open in Model is sewing X.", and Model's own busy reason. |
| 5 | Its word? | **Open in Model**: the button, the command, the readout ("Sewing the N triangles of X…", "X is a solid of 6 faces, sewn from 12 triangles."), `model_open_mesh` and its guide line. |
| 6 | How is it undone? | **Ctrl+Z in Model** while the history is still at its root: the part is a mesh again ("Open in Model undone: X is a mesh again."), and Ctrl+Shift+Z sews it back without asking the engine. Over MCP, `plate_undo`. |

### Measurements

The five parts of `coedge_orientation_regression.skp` (291,561 triangles in the spike's count, section 3; 173,813 in the five
parts the engine makes), each through `sewMesh` (`crates/lime-model-load/tests/skp_open_in_model.rs`, the ignored timing test with
`LIME_SKP_SEW_FILE`). Every part is open in the file, so each comes back as a sheet; nothing was refused or kept as
triangles. Times in ms; wall is the whole call, base64 both ways included.

| Part | Triangles | Flat faces | Free edges (loops) | Merge | Build | Sew | Close | Write | Wall | Brep |
|---|---|---|---|---|---|---|---|---|---|---|
| FIAT 850 DEL 1964 | 78,513 | 44,769 | 12,691 (500) | 79 | 1,088 | 2,783 | 862 | 512 | 5.73 s | 20.9 MB |
| part 2 | 23,825 | 20,253 | 9,579 (299) | 21 | 480 | 548 | 390 | 190 | 1.78 s | 8.5 MB |
| part 3 | 23,825 | 20,331 | 9,579 (299) | 19 | 451 | 578 | 365 | 223 | 1.81 s | 8.6 MB |
| part 4 | 23,825 | 20,288 | 9,579 (298) | 18 | 445 | 552 | 339 | 181 | 1.67 s | 8.6 MB |
| part 5 | 23,825 | 20,332 | 9,579 (300) | 16 | 458 | 639 | 396 | 192 | 1.85 s | 8.6 MB |
| **All five** | **173,813** | | | | | | | | **12.8 s** | |

- **Shared edges at construction.** The first build made every face's edges its own and left all the joining to
  `BRepBuilderAPI_Sewing`: the large part took **13.35 s** to sew alone. Building one edge for each manifold edge of the
  mesh, used by both faces, leaves Sewing only the real gaps: **2.8 s**, with the same 12,691 free edges.
- **The limit.** Sewing grows faster than the triangle count (3.2 s for 24k triangles and 13.4 s for 78.5k before the
  change), so 100,000 triangles, not the plan's import limit, is where one part stops: an estimated 8 s at the most on this
  machine by that growth (not measured at 100,000), on a part as broken up as this one.
- **The tests.** `cargo test -p lime-model-occt --test sew_mesh` (cube 6 faces and 8,000 mm³, filleted; open box 5
  faces, 4 free edges; a 20 × 20 grid one face; two cubes two solids; the refusals) and `skp_open_in_model` (every
  closed part of `parts_classic.skp` and `parts_vff.skp` a 6-face solid of 8,000 mm³, the open box a sheet of 5 faces
  with 4 free edges in one opening, `flat_plan.skp` one face) pass in debug and release.

### Where milestone 5 departs from or adds to the plan

- **Any mesh part, not only SketchUp's.** The plate keeps a SketchUp part as `<part>.stl` (section 14), so there is no
  `.skp` face to go back to; the flat faces are rebuilt from the triangles, which works the same for an STL, a 3MF or a
  mesh-only STEP. The card's text says so for every mesh.
- **No STEP in between.** D9 B named "a STEP of its flat polygons" and the `sew` op. The engine builds the faces in
  Open CASCADE directly and answers its own binary format, which Model already opens exactly and fast; a mesh STEP
  without a solid sends the STEP reader into slow healing.
- **Coplanar triangles are merged by the kernel's caller**, with the tolerances above. A SketchUp face split into
  triangles comes back as one face, holes included; a curved surface drawn as facets stays one face per facet.
- **Undo is Model's**, not Prepare's: the plate mesh is untouched, so there is nothing for Prepare's history to take
  back. The window's Ctrl+Z works while the new history is at its root; after a step on it, Undo takes that step first.
- **No Cancel.** The slowest sewing under the limit measured in seconds (above), shown as the busy readout; the window
  stays usable and a part changed meanwhile drops the answer. A Cancel is a follow-up if the limit is raised.
- **The MCP word is a tool, `model_open_mesh`**, beside `model_commit`, not an op of `model_apply`: it makes a history
  rather than adding a step to one.
