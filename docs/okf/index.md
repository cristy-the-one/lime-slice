---
okf_version: "0.2"
---

# Lime Slice

Knowledge bundle for Lime Slice 10.7.0, checked against the tree at commit `8d053b260f52e105cc73a3bbe5118d43da0c64b8`. It follows [Open Knowledge Format v0.2](https://github.com/GoogleCloudPlatform/open-knowledge-format/blob/main/SPEC.md).

Concept files are UTF-8 Markdown with YAML frontmatter. `type` is required. This file is the bundle root: its only frontmatter key is `okf_version`. Nested `index.md` files and `log.md` have no frontmatter. A `sources[].resource` value is an absolute URL pinned to that commit; `sources[].title` is the path in the repository. A footnote label is a `sources[].id`.

`status` is `draft` on every concept. Nothing here is `verified`. The bundle was produced by reading the repository; it does not add behaviour the code does not have.

# Architecture

* [Overview](architecture/overview.md) - Lime Slice is a solid modeler, an assembly tool, and a filament slicer in one window, with a Rust planner, a Tauri 2 shell, a browser UI, and an MCP server.
* [Engine](architecture/engine.md) - The Rust workspace plans toolpaths, edits solids, solves stress, renders pictures, and runs recipes, in separate crates.
* [UI](architecture/ui.md) - The window is a web UI with five stages: Model, Pose, Prepare, Preview, and G-code.
* [Desktop shell](architecture/desktop.md) - The Tauri 2 app calls the engine in-process; the same pages talk to lime-slice serve over HTTP in a browser.
* [MCP server](architecture/mcp-server.md) - A Node server speaks MCP on stdio and runs the engine in child processes. It does not send a job to a printer.

# Slicing

* [Pipeline](slicing/pipeline.md) - A slice request is loaded, cut, pathed, toured, combed, supported, assembled, and emitted as G-code by one core for the app, browser, CLI, and MCP.

# Printers

* [FDM machines](printers/fdm.md) - The built-in cartesian printers are the Lime 220, Lime 300, and Lime 180, with PLA, PETG, ABS, and TPU filaments.
* [Belt machines](printers/belt.md) - A belt request lays the part flat, slices it with the planar pipeline, and maps moves back into the gantry frame.
* [Resin and Form 4](printers/resin-form-4.md) - The Formlabs Form 4 is an export-only resin target for split to print. The app does not slice resin.

# Modeler

* [Sketching and features](modeler/sketching.md) - Sketches, constraints, and history steps live in the app; solids are built by the Open CASCADE bridge.
* [Parameters](modeler/parameters.md) - A project can store named parameters. Expressions evaluate before the engine sees numbers.
* [Split to print](modeler/split-to-print.md) - A partition cuts one solid into pieces that fit a printer volume, with optional connectors.
* [Assemblies and Pose](modeler/assemblies.md) - An assembly is a tree of parts with joints, couplings, and closed loops that Pose moves, animates, checks, and runs in time.

# Rendering

* [Raytracing and materials](rendering/raytracing-and-materials.md) - A CPU and CUDA raytracer draws stills, films, and a live Pose view. Parts carry a material that sets their weight and look.

# Recipes

* [Recipes and plugins](recipes/recipes-and-plugins.md) - A recipe is a Rust program that builds parts by calling the same tools MCP uses; a kept recipe is a plugin, and smaller reusable pieces are nuggets.

# Stress

* [Simulation](stress/simulation.md) - An in-house linear static solver estimates stress in the part as sliced. It is not a certification.

# Live slicing

* [Interactive slice](live-slicing/interactive-slice.md) - The engine keeps slice stages in memory and can draw toolpaths before the tour finishes; the UI slices again after edits.

# Settings

* [Profiles](settings/profiles.md) - Print settings, the machine library, and named settings profiles are separate things.

# MCP

* [Tool catalog](mcp/tools.md) - The MCP server lists four tools by default and reaches all others through guide and call. They are core tools and named groups.
* [GUI parity](mcp/gui-parity.md) - The window and MCP share the modelling code; a few things exist on one side only.

# Build

* [Test and CI](build/test-and-ci.md) - CI runs Rust, Open CASCADE, frontend, Playwright, and MCP jobs, and runs only what a change can affect.

# Conventions

* [Project rules](conventions/project-rules.md) - What the repository states about byte-identical G-code, where features go, licences, network use, and defaults.
