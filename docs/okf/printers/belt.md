---
type: Machine
title: Belt machines
description: A belt request lays the part flat, slices it with the planar pipeline, and maps moves back into the gantry frame.
tags: [printers, belt, fdm]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: beltrs
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/belt.rs
    title: crates/lime-slice-core/src/belt.rs
  - id: prepare
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/belt.rs
    title: crates/lime-slice-core/src/slice/belt.rs
  - id: beltts
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/belt.ts
    title: src/belt.ts
  - id: library
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/machine-library.ts
    title: src/ui/machine-library.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# What a belt slice does

The nozzle plane is tilted to the belt by an angle. The mesh is rotated so that plane is horizontal, the planar pipeline slices it, and the writer maps moves back into the gantry frame. Belt advance per layer is `layer_height / sin(angle)`. The belt carries the part toward the design's +Y, so the part is laid flat after a mirror in Y, and the preview and paint stay in the design's frame.[^beltrs] Comparing two slices is not supported on a belt.[^prepare] The UI default is 45°.[^beltts]

# Built-in belt printers

| id | name | bed (mm) |
| --- | --- | --- |
| `generic-belt-45` | Generic belt 45° | 200 × 200 × 200 |
| `ideaformer-ir3-v2` | Ideaformer IR3 V2 | 250 × 250 × 250 |

The IR3 V2 carries its own limits, speeds, and start and end G-code, and no arc moves.[^library]

# Supports

Belt supports stand on the belt and are tied to it with anchor lines. "Support thin belt edges" is off by default. "Belt needle contacts" is experimental.[^readme] The layer readout's Z is the position along the belt.[^readme]

[^beltrs]: crates/lime-slice-core/src/belt.rs
[^prepare]: crates/lime-slice-core/src/slice/belt.rs
[^beltts]: src/belt.ts
[^library]: src/ui/machine-library.ts
[^readme]: README.md
