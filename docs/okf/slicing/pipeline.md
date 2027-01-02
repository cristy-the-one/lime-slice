---
type: Pipeline
title: Pipeline
description: A slice request is loaded, cut, pathed, toured, combed, supported, assembled, and emitted as G-code by one core for the app, browser, CLI, and MCP.
tags: [slicing, gcode, pipeline]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: pipe
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/pipeline.rs
    title: crates/lime-slice-core/src/slice/pipeline.rs
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/plan.rs
    title: crates/lime-slice-core/src/slice/plan.rs
  - id: tours
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/tours.rs
    title: crates/lime-slice-core/src/slice/tours.rs
  - id: progress
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/progress.rs
    title: crates/lime-slice-core/src/progress.rs
  - id: load
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/load.rs
    title: crates/lime-slice-core/src/load.rs
  - id: gcode
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/gcode.rs
    title: crates/lime-slice-core/src/gcode.rs
  - id: strategy
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/strategy.rs
    title: crates/lime-slice-core/src/strategy.rs
  - id: request
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/slice-request.ts
    title: src/slice-request.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Entries

The desktop command, the local HTTP API, MCP `slice_start`, and the CLI all run `lime-slice-core`. See [Desktop shell](../architecture/desktop.md) and [MCP server](../architecture/mcp-server.md). The UI request leaves the G-code text out of the reply (`includeGcode: false`) and fetches it by token.[^request]

# Stages

Progress stages are Load, Cut, Part (walls, infill, skin), Travel (the part's tour), Supports, Assemble, and Emit.[^progress] `slice_plate` drives them.[^pipe] Cutting is `cut_mesh`,[^plan] toolpaths, tours, and combing are in `tours.rs`,[^tours] and the G-code writer is in `gcode.rs`.[^gcode]

# Inputs

STL, 3MF, and STEP load through `load.rs`.[^load] A foreign slicer's 3MF opens as a mesh, and its layer height, walls, infill, and supports can be copied.[^readme]

# Strategies

The engine has two named strategies, Speed and Toughness, and blends them by weight, by layer, or by region.[^strategy] The window also offers a mid weight as Efficiency.[^readme]

The output is G-code. The app does not slice resin; see [Resin and Form 4](../printers/resin-form-4.md).

[^pipe]: crates/lime-slice-core/src/slice/pipeline.rs
[^plan]: crates/lime-slice-core/src/slice/plan.rs
[^tours]: crates/lime-slice-core/src/slice/tours.rs
[^progress]: crates/lime-slice-core/src/progress.rs
[^load]: crates/lime-slice-core/src/load.rs
[^gcode]: crates/lime-slice-core/src/gcode.rs
[^strategy]: crates/lime-slice-core/src/strategy.rs
[^request]: src/slice-request.ts
[^readme]: README.md
