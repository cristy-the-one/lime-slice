---
type: Component
title: UI
description: The window is a web UI with five stages: Model, Pose, Prepare, Preview, and G-code.
tags: [architecture, ui]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: chrome
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/chrome.ts
    title: src/ui/chrome.ts
  - id: commands
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/commands.ts
    title: src/ui/commands.ts
  - id: platform
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/platform.ts
    title: src/platform.ts
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-interaction-model.md
    title: docs/plan-interaction-model.md
  - id: claude
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/CLAUDE.md
    title: CLAUDE.md
---

# Shell

A tool rail on the left, a dock on each side, and a status line. The rail's tools follow the stage; Preview and G-code share a set. The docks are named Model and Inspect in Model, Pose and Results in Pose, and Settings and Results elsewhere.[^chrome] `engineMode()` is `"invoke"` inside Tauri and `"http"` in a browser.[^platform]

# Stages

The tabs are Model (key 1), Pose (2), Prepare (3), Preview (4), and G-code (5).[^commands]

- Model edits a STEP solid or starts one from a primitive, gear, part, or sketch.[^readme] See [Sketching and features](../modeler/sketching.md).
- Pose joins parts into assemblies and moves them.[^readme] See [Assemblies and Pose](../modeler/assemblies.md).
- Prepare places parts on the plate, paints supports, seams, and reinforcement, and picks a strategy. Preview draws the toolpaths in 2D, 3D, or both. G-code shows the file.[^readme]

Stress and Auto ribs are tools in Model, not stages.[^commands] See [Simulation](../stress/simulation.md). Raytrace and Live RT are covered in [Raytracing and materials](../rendering/raytracing-and-materials.md).

# Commands and undo

`src/ui/commands.ts` is the one list of commands: the palette, the shortcut sheet, tooltips, and the key dispatcher read it. Ctrl+Z in Model reads the open part's history; Pose, Prepare, Preview, and G-code read the plate history; an open sketch keeps its own.[^commands] The rules for where a new feature goes are in [Project rules](../conventions/project-rules.md).[^plan] [^claude]

# Phone layout

`?layout=compact`, or Interface layout set to Compact, draws a phone-sized shell. Auto uses it at 600 px wide or less. It is the same web UI, not an iOS app.[^readme] Pose, G-code, and Raytrace are desktop-layout commands.[^commands]

[^readme]: README.md
[^chrome]: src/ui/chrome.ts
[^commands]: src/ui/commands.ts
[^platform]: src/platform.ts
[^plan]: docs/plan-interaction-model.md
[^claude]: CLAUDE.md
