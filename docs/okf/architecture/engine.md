---
type: Component
title: Engine
description: The Rust workspace plans toolpaths, edits solids, solves stress, renders pictures, and runs recipes, in separate crates.
tags: [architecture, engine, rust]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: cargo
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/Cargo.toml
    title: Cargo.toml
  - id: core
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/lib.rs
    title: crates/lime-slice-core/src/lib.rs
  - id: cli
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice/src/main.rs
    title: crates/lime-slice/src/main.rs
  - id: alloc
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-alloc/src/lib.rs
    title: crates/lime-alloc/src/lib.rs
  - id: model
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-model/src/lib.rs
    title: crates/lime-model/src/lib.rs
  - id: occt
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-model-occt/src/lib.rs
    title: crates/lime-model-occt/src/lib.rs
  - id: load
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-model-load/src/lib.rs
    title: crates/lime-model-load/src/lib.rs
  - id: recipe
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-recipe/src/lib.rs
    title: crates/lime-recipe/src/lib.rs
  - id: runner
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-recipe-runner/src/lib.rs
    title: crates/lime-recipe-runner/src/lib.rs
  - id: ray
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-raytrace/README.md
    title: crates/lime-raytrace/README.md
  - id: mcp
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-mcp-engine/src/lib.rs
    title: crates/lime-mcp-engine/src/lib.rs
  - id: sim
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim/src/lib.rs
    title: crates/lime-sim/src/lib.rs
  - id: bridge
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim-bridge/src/lib.rs
    title: crates/lime-sim-bridge/src/lib.rs
  - id: preview
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-preview/src/lib.rs
    title: crates/lime-preview/src/lib.rs
  - id: shell
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-shell/src/lib.rs
    title: crates/lime-shell/src/lib.rs
---

# Crates

The workspace members are these crates and `src-tauri`.[^cargo]

| Crate | What it does |
| --- | --- |
| `lime-slice-core` | Mesh in, strategy-blended FDM toolpaths and G-code out. Also STEP and SketchUp loading, calibration towers, audit.[^core] |
| `lime-slice` | The CLI (`slice`, `bench`, `serve`, `calibrate`) and the local HTTP API.[^cli] |
| `lime-alloc` | The allocator (mimalloc) of the desktop app, the CLI, and the MCP engine.[^alloc] |
| `lime-model` | Kernel boundary for STEP editing. Links Open CASCADE when `OCCT_ROOT` is set.[^model] |
| `lime-model-occt` | The Open CASCADE bridge for Model: the history tree, JSON in and out.[^occt] |
| `lime-model-load` | Finds and loads that bridge at run time, without linking Open CASCADE.[^load] |
| `lime-recipe` | The recipe side of the recipe protocol. No dependencies; built by lust and by rustc.[^recipe] |
| `lime-recipe-runner` | Builds a recipe with the bundled lust and runs it under limits, for the desktop app.[^runner] |
| `lime-raytrace` | CPU and CUDA raytracer.[^ray] |
| `lime-mcp-engine` | The slicer, model loader, stress, and raytracer as a library Node loads for MCP.[^mcp] |
| `lime-sim` | In-house linear static stress solver.[^sim] |
| `lime-sim-bridge` | The one place that links the slicer and the stress solver.[^bridge] |
| `lime-preview` | Reads the thumbnail and summary at the front of a `.lime` file.[^preview] |
| `lime-shell` | Windows Explorer thumbnail, preview, and property handler for `.lime`.[^shell] |

# What does not link what

The slicer does not know about stress, and `lime-sim` does not link the slicer.[^bridge] `lime-slice-core` does not depend on `lime-model`.[^model] The Open CASCADE bridge is loaded at run time, so a missing bridge does not stop the app from starting.[^load]

[^cargo]: Cargo.toml
[^core]: crates/lime-slice-core/src/lib.rs
[^cli]: crates/lime-slice/src/main.rs
[^alloc]: crates/lime-alloc/src/lib.rs
[^model]: crates/lime-model/src/lib.rs
[^occt]: crates/lime-model-occt/src/lib.rs
[^load]: crates/lime-model-load/src/lib.rs
[^recipe]: crates/lime-recipe/src/lib.rs
[^runner]: crates/lime-recipe-runner/src/lib.rs
[^ray]: crates/lime-raytrace/README.md
[^mcp]: crates/lime-mcp-engine/src/lib.rs
[^sim]: crates/lime-sim/src/lib.rs
[^bridge]: crates/lime-sim-bridge/src/lib.rs
[^preview]: crates/lime-preview/src/lib.rs
[^shell]: crates/lime-shell/src/lib.rs
