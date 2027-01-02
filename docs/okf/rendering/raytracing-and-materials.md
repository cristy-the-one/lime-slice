---
type: Feature
title: Raytracing and materials
description: A CPU and CUDA raytracer draws stills, films, and a live Pose view. Parts carry a material that sets their weight and look.
tags: [rendering, raytrace, materials]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: doc
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-raytrace/README.md
    title: crates/lime-raytrace/README.md
  - id: lib
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-raytrace/src/lib.rs
    title: crates/lime-raytrace/src/lib.rs
  - id: tauri
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/src/raytrace.rs
    title: src-tauri/src/raytrace.rs
  - id: weight
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/part-material.ts
    title: src/part-material.ts
  - id: looks
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/looks.ts
    title: src/looks.ts
  - id: nodes
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/material-nodes.ts
    title: src/material-nodes.ts
  - id: mcp
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/raytrace.ts
    title: mcp/raytrace.ts
  - id: commands
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/commands.ts
    title: src/ui/commands.ts
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-materials.md
    title: docs/plan-materials.md
---

# The renderer

`lime-raytrace` runs on the CPU with Rayon, or on an NVIDIA card with CUDA. Auto uses CUDA when it can and falls back to the CPU. There are two engines of Lime Slice's own, inspired by Blender: a path tracer (`cycles`) and a faster preview (`eevee`). Neither needs Blender.[^doc] [^lib]

Raytrace… (Ctrl+Shift+R) renders a still. Live RT follows the camera in Pose.[^commands] The desktop app runs the renderer in process.[^tauri] For browser development a helper, `lime-raytrace-server`, is run beside `npm run dev`.[^doc] MCP `render_view` and `pose_animate` take a `raytrace` option.[^mcp] [^doc]

# Light, denoise, and OptiX

A part with Glow above zero is a lamp. Denoise is a filter shared by CPU and GPU. Live RT can use NVIDIA's OptiX denoiser on RTX cards; it is off until chosen.[^doc]

The Windows release builds the CUDA library and ships it in the installer; other platforms use the CPU.[^doc]

# Materials

A part's `material` is what it weighs: a named material, a typed density, or, absent, the filament. It is used for weight, balance, and motion runs, never by the slice. `nothing` is a part for show: weightless and left out of collision and assembly checks.[^weight] Its `look` is what it looks like, from one table of built-ins (metals, plastics, glass, wood, stone, and more) that Pose, the renders, and the exports share.[^looks] The Material designer builds patterned materials from nodes. A material compiles to a list of steps that the Rust renderer, the CUDA renderer, Pose's shader, and the swatches all run, so a change to a step goes in all four.[^nodes] [^plan]

[^doc]: crates/lime-raytrace/README.md
[^lib]: crates/lime-raytrace/src/lib.rs
[^tauri]: src-tauri/src/raytrace.rs
[^weight]: src/part-material.ts
[^looks]: src/looks.ts
[^nodes]: src/material-nodes.ts
[^mcp]: mcp/raytrace.ts
[^commands]: src/ui/commands.ts
[^plan]: docs/plan-materials.md
