---
type: Feature
title: Sketching and features
description: Sketches, constraints, and history steps live in the app; solids are built by the Open CASCADE bridge.
tags: [modeler, sketch, features]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: sketch
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sketch/model.ts
    title: src/sketch/model.ts
  - id: solve
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sketch/solve.ts
    title: src/sketch/solve.ts
  - id: tree
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-tree.ts
    title: src/model-tree.ts
  - id: drag
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-drag.ts
    title: src/model-drag.ts
  - id: features
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-features.ts
    title: src/model-features.ts
  - id: part
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-part.ts
    title: src/model-part.ts
  - id: step
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/step-modeler.md
    title: docs/step-modeler.md
  - id: organic
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-organic-surfaces.md
    title: docs/plan-organic-surfaces.md
  - id: envelope
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/project-envelope.ts
    title: src/project-envelope.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Sketch

A sketch is plain JSON (`"v": 1`) with shared points, lines, arcs, circles, and splines, and optional driving dimensions.[^sketch] The solver is the app's own Levenberg-Marquardt code, not PlaneGCS or FreeCAD.[^solve] A size can be a number or an expression naming a [parameter](parameters.md). From a sketch you extrude, revolve, loft, sweep, or drill holes.[^readme]

# History steps

`ModelOp` in `src/model-tree.ts` is the list of step kinds. It covers booleans and joins between objects, holes, fillet and chamfer, shell, draft, scale, split and split to print, extrude, revolve, loft, sweep, direct face and edge moves, patterns and features as groups, lettering, print transitions, and sheet and NURBS surface steps.[^tree] Every step is in History, where it can be reopened and the later steps are built again.[^readme] A step the window has no panel for says so.[^tree]

# Tools

Besides the basic edits, the window has Pocket, Boss, Texture, Array, Ribs, and Text, which expand into a group of boolean steps, the same ones MCP builds.[^features] [^drag] New solid also makes gears and parts: fasteners, fittings, brackets, pulleys, springs, and bearings. Modelled threads are not available.[^part] [^readme]

# Surfaces

NURBS surfaces, exact sketch splines, G2 and conic fillets, open sheets with thicken and sew, and patch and blend are available. Some surface steps (making sheets, the sweep along a 3D curve, guided lofts, trim, replace and split face) are made only over MCP and in recipes.[^readme] [^step] Limits are listed in the docs: G2 and conic fillets only on a straight edge between two flat faces, and patch sides G0 or G1.[^step] [^organic]

# Project version

A project that uses the newer step kinds or holds an open sheet is saved as version 5; any other is written as version 4.[^envelope] An open sheet is not sliced or exported until it is closed.[^readme]

Model needs the Open CASCADE bridge. Without it, an unedited STEP file still slices.[^readme] Text, Model space, and each tool's limits are written out in `docs/step-modeler.md`.[^step]

[^sketch]: src/sketch/model.ts
[^solve]: src/sketch/solve.ts
[^tree]: src/model-tree.ts
[^drag]: src/model-drag.ts
[^features]: src/model-features.ts
[^part]: src/model-part.ts
[^step]: docs/step-modeler.md
[^organic]: docs/plan-organic-surfaces.md
[^envelope]: src/project-envelope.ts
[^readme]: README.md
