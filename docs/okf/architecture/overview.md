---
type: System
title: Overview
description: Lime Slice is a solid modeler, an assembly tool, and a filament slicer in one window, with a Rust planner, a Tauri 2 shell, a browser UI, and an MCP server.
tags: [architecture, overview]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: cargo
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/Cargo.toml
    title: Cargo.toml
  - id: claude
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/CLAUDE.md
    title: CLAUDE.md
---

# What it is

Lime Slice 10.7.0 brings solid modelling, assemblies, and filament slicing into one window. A Rust planner builds the toolpaths for a flat bed or a 45° belt. Model edits go through Open CASCADE. The window is a Tauri 2 desktop app, and the same web UI runs in a browser against a local engine.[^readme] The workspace licence is MIT and the Rust version is 1.88.0.[^cargo] The owner tags releases and publishes them.[^claude]

# Stages

The work goes design first, then print. Each stage has one job.[^claude]

| Stage | Job |
| --- | --- |
| Model | shape one part |
| Pose | put parts together, and own design space |
| Prepare | lay parts out to print |
| Preview | check the slice |
| G-code | read and send the print |

Files, export, printers, settings, and undo belong to the app.[^claude]

# Where to read next

| Area | Concept |
| --- | --- |
| Crates | [Engine](engine.md) |
| Window | [UI](ui.md), [Desktop shell](desktop.md) |
| Modeler and assemblies | [Sketching and features](../modeler/sketching.md), [Assemblies and Pose](../modeler/assemblies.md) |
| Rendering | [Raytracing and materials](../rendering/raytracing-and-materials.md) |
| Recipes | [Recipes and plugins](../recipes/recipes-and-plugins.md) |
| Agent API | [MCP server](mcp-server.md) |

[^readme]: README.md
[^cargo]: Cargo.toml
[^claude]: CLAUDE.md
