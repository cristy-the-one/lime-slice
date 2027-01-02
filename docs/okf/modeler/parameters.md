---
type: Feature
title: Parameters
description: A project can store named parameters. Expressions evaluate before the engine sees numbers.
tags: [modeler, parameters]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: project
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/project-envelope.ts
    title: src/project-envelope.ts
  - id: params
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/modeling/params.ts
    title: src/modeling/params.ts
  - id: expr
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/modeling/expr.ts
    title: src/modeling/expr.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Storage

A `.lime` file may carry `parameters`: names in evaluation order, each a number or an expression such as `wallH / 2`. It is omitted when there are none. `mcpModel` keeps what the MCP server builds from, and the app writes it back on save.[^project]

# Evaluation

A later name may use an earlier one. A bad row keeps its error sentence and later rows do not see it.[^params] Expressions support arithmetic, powers, brackets, names, `pi`, and a few functions with angles in degrees. Nothing is run as code.[^expr] Expression text is stored beside a Model step and replaced by numbers before the engine sees it.[^params]

# Where they apply

Sketch dimensions, Model panel fields, and assembly member offsets and turns can name a parameter.[^readme] See [Sketching and features](sketching.md) and [Assemblies and Pose](assemblies.md).

[^project]: src/project-envelope.ts
[^params]: src/modeling/params.ts
[^expr]: src/modeling/expr.ts
[^readme]: README.md
