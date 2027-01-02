---
type: Machine
title: FDM machines
description: The built-in cartesian printers are the Lime 220, Lime 300, and Lime 180, with PLA, PETG, ABS, and TPU filaments.
tags: [printers, fdm, filament]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: library
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/machine-library.ts
    title: src/ui/machine-library.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Built-in machines

| id | name | bed X, Y, Z (mm) |
| --- | --- | --- |
| `lime-220` | Lime 220 | 220, 220, 250 |
| `lime-300` | Lime 300 | 300, 300, 320 |
| `lime-180` | Lime 180 | 180, 180, 180 |

The library also has two belt printers; see [Belt machines](belt.md).[^library] A user adds printers of their own from any of them.[^readme]

# Filaments

The built-in filaments are PLA, PETG, ABS, and TPU, each with temperatures, density, cost, fan settings, and a per-nozzle pressure advance. The code calls the pressure advance values starting numbers, not a vendor table.[^library] Nozzle sizes are 0.4, 0.6, and 0.8 mm.[^library]

[^library]: src/ui/machine-library.ts
[^readme]: README.md
