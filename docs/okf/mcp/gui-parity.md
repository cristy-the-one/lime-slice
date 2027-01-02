---
type: Reference
title: GUI parity
description: The window and MCP share the modelling code; a few things exist on one side only.
tags: [mcp, gui, parity]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-gui-mcp-parity.md
    title: docs/plan-gui-mcp-parity.md
  - id: features
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/model-features.ts
    title: src/model-features.ts
  - id: host
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/recipe/host.ts
    title: src/recipe/host.ts
  - id: commands
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/commands.ts
    title: src/ui/commands.ts
  - id: schema
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/schema.ts
    title: mcp/schema.ts
  - id: desktop
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sim/desktop-solve.ts
    title: src/sim/desktop-solve.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: claude
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/CLAUDE.md
    title: CLAUDE.md
---

# What is shared

Composite features expand through `src/modeling` into the same pieces the MCP builds.[^features] The recipe host is one module for both.[^host] The README says an agent's part and G-code match what a person would make by hand.[^readme] A feature plan names its command and its MCP word.[^claude]

`docs/plan-gui-mcp-parity.md` is the original plan, written at 2.8.1. It is history, not a list of current gaps.[^plan]

# One side only

- Send to printer is a window command; no MCP tool does it.[^commands] [^schema]
- Some surface steps are made only over MCP and in recipes: new sheets, the sweep along a 3D curve, guided lofts, trim, replace face, and split face.[^readme]
- The stress solve runs in the desktop app and over MCP, not in a plain browser.[^desktop]

[^plan]: docs/plan-gui-mcp-parity.md
[^features]: src/model-features.ts
[^host]: src/recipe/host.ts
[^commands]: src/ui/commands.ts
[^schema]: mcp/schema.ts
[^desktop]: src/sim/desktop-solve.ts
[^readme]: README.md
[^claude]: CLAUDE.md
