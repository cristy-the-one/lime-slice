---
type: Machine
title: Resin and Form 4
description: The Formlabs Form 4 is an export-only resin target for split to print. The app does not slice resin.
tags: [printers, resin, form-4, export]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: library
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/machine-library.ts
    title: src/ui/machine-library.ts
  - id: partition
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/modeling/partition.ts
    title: src/modeling/partition.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Not a slicer target

`FORMLABS_FORM_4` is an `ExportPrinterRecord`: a printer parts are cut for that the app does not slice for. Its volume in the code is 200 × 125 × 210 mm. Choosing it to slice is refused with a sentence that says to use it as a split to print's target.[^library]

# Where it is used

[Split to print](../modeler/split-to-print.md) can cut for it. The planner has resin clearances and a thinnest wall of its own.[^partition] The pieces are exported as STEP, 3MF, or STL.[^readme]

[^library]: src/ui/machine-library.ts
[^partition]: src/modeling/partition.ts
[^readme]: README.md
