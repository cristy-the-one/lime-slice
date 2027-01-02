---
type: Feature
title: Assemblies and Pose
description: An assembly is a tree of parts with joints, couplings, and closed loops that Pose moves, animates, checks, and runs in time.
tags: [modeler, assemblies, pose, motion]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: assembly
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/assembly.ts
    title: src/assembly.ts
  - id: loops
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/pose-loops.ts
    title: src/pose-loops.ts
  - id: apart
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/take-apart.ts
    title: src/take-apart.ts
  - id: build
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/build-steps.ts
    title: src/build-steps.ts
  - id: motion
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/motion.ts
    title: src/motion.ts
  - id: dynamics
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/dynamics.ts
    title: src/dynamics.ts
  - id: commands
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/commands.ts
    title: src/ui/commands.ts
  - id: schema
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/schema.ts
    title: mcp/schema.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# The model

One member is the root. Every other member sits at its parent's pose times its own offset and turn, which can be expressions. Solving walks the tree and writes each part's model pose.[^assembly] This is design space; it does not move the print layout.[^schema]

A joint is a hinge, a slide, or a ball, with optional limits. A part with no joint is fixed, and one can be held on purpose.[^assembly]

# What ties parts together

- Couplings: meshing gears (and rack and pinion), a ratio, a winch, a ratchet, or a clutch.[^assembly]
- Closed loops: a pin or a line between two members, solved after the tree by damped least squares.[^assembly] [^loops]
- Seated compression springs and bearings.[^assembly]

There is no general mate-constraint solver: parts are placed by the tree, joints, couplings, and loops.[^assembly]

# In the window

Pose's tools include Select, Move, Turn joint, Reach (inverse kinematics), Joint, and Link.[^commands] Collisions lists overlapping pairs; a pair can be marked pressed, glued, threaded, or snapped so it is left out.[^assembly] [^readme] Each part has a material, see [Raytracing and materials](../rendering/raytracing-and-materials.md).

# Building it

"Can it go together?" takes the assembly apart one straight pull at a time; what no pull frees is reported locked.[^apart] Build steps is that order reversed and said in words, playable and exportable as a page.[^build] [^readme]

# Animation and motion runs

An animation is a plugin script that sets joint values over time. It exports as GIF, animated PNG, or PNG frames.[^readme] A motion run is different: it integrates the assembly in time under gravity, a drive, and friction, including a Graham escapement, and reports whether it starts, swings, and keeps going.[^motion] [^dynamics]

A posed assembly exports as STEP, glTF, 3MF, STL, OBJ, or a pose sheet.[^schema]

[^assembly]: src/assembly.ts
[^loops]: src/pose-loops.ts
[^apart]: src/take-apart.ts
[^build]: src/build-steps.ts
[^motion]: src/motion.ts
[^dynamics]: src/dynamics.ts
[^commands]: src/ui/commands.ts
[^schema]: mcp/schema.ts
[^readme]: README.md
