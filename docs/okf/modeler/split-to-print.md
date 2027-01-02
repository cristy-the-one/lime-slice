---
type: Feature
title: Split to print
description: A partition cuts one solid into pieces that fit a printer volume, with optional connectors.
tags: [modeler, split, partition]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: partition
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/modeling/partition.ts
    title: src/modeling/partition.ts
  - id: shift
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/modeling/profile-shift.ts
    title: src/modeling/profile-shift.ts
  - id: tree
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-tree.ts
    title: src/model-tree.ts
  - id: kernel
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-model-occt/src/tree/joints.rs
    title: crates/lime-model-occt/src/tree/joints.rs
  - id: schema
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/schema.ts
    title: mcp/schema.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-split-connectors.md
    title: docs/plan-split-connectors.md
---

# The operation

Split to print is one history step holding the cuts, an optional target printer, and how pieces are oriented, arranged, and labelled.[^tree] The planner is TypeScript: it proposes cuts, checks sizes, and places connectors. The kernel builds the solids.[^partition] The pieces become plate objects.[^readme]

# Cuts

Profiles are straight, lap, zig-zag, tongue, dovetail, and a sketched line. Connectors on a tongue or dovetail profile are refused.[^partition]

A shaped profile can slide along its cut (`shift`). With Auto, the planner picks the shift that leaves the thickest walls, and reshapes or drops the profile when none is thick enough, saying what changed.[^shift] [^plan]

# Connectors

Dowel, plug, hardware hole, key, and dovetail.[^partition] [^kernel] They are off by default. The MCP schema's description still says key and dovetail are not built, which is out of date.[^schema]

# Targets

The plate's printer, another in the library, or the [Form 4](../printers/resin-form-4.md). Export writes STEP, 3MF, or STL.[^readme]

[^partition]: src/modeling/partition.ts
[^shift]: src/modeling/profile-shift.ts
[^tree]: src/model-tree.ts
[^kernel]: crates/lime-model-occt/src/tree/joints.rs
[^schema]: mcp/schema.ts
[^readme]: README.md
[^plan]: docs/plan-split-connectors.md
