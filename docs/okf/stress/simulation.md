---
type: Feature
title: Simulation
description: An in-house linear static solver estimates stress in the part as sliced. It is not a certification.
tags: [stress, simulation]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: sim
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim/src/lib.rs
    title: crates/lime-sim/src/lib.rs
  - id: error
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim/src/error.rs
    title: crates/lime-sim/src/error.rs
  - id: cargo
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim/Cargo.toml
    title: crates/lime-sim/Cargo.toml
  - id: trust
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim/src/trust.rs
    title: crates/lime-sim/src/trust.rs
  - id: bridge
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-sim-bridge/src/lib.rs
    title: crates/lime-sim-bridge/src/lib.rs
  - id: study
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sim/study.ts
    title: src/sim/study.ts
  - id: cards
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sim/cards.ts
    title: src/sim/cards.ts
  - id: desktop
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/sim/desktop-solve.ts
    title: src/sim/desktop-solve.ts
  - id: ribs
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/auto-ribs.ts
    title: src/auto-ribs.ts
  - id: guide
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/modeler-guide.md
    title: docs/modeler-guide.md
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Solver

`lime-sim` is a linear static solver in millimetres, newtons, and MPa.[^sim] It uses quadratic tetrahedra and refuses linear ones, temperature, modal analysis, and a bead-by-bead model.[^error] With the `gpu` feature, which the app and MCP turn on, part of the iterative check runs on a GPU; without an adapter it runs on the CPU.[^cargo]

# A study

`lime-sim-bridge` slices one object and solves the part as sliced. The desktop app and MCP call the same function, and points are in the model frame.[^bridge] A study has holds (bed, faces, or a plane), loads (force or pressure), a material card, and optional targets. A `smear` representation is the other choice beside `sliced`.[^study]

The four cards (PLA, PETG, ABS, TPU) are placeholders, not measured data, so a result that uses one stays rough.[^cards] Otherwise trust is `converged`, `usable`, or `rough`, by how much a second solve differs.[^trust] [^guide]

In the window it is Model → Stress…. A browser cannot run the solve.[^desktop] Over MCP it is `sim_setup`, `sim_run`, `sim_field`, `sim_sweep`, and `sim_cancel`.

# Auto ribs

Auto ribs plans ribs on a wall and applies them as one history step. It aims at stiffness, a higher frequency, or resisting buckling, takes several weighted load cases, can fold in side walls, and reports moulding rules for a moulded part.[^ribs] [^readme] The numbers are relative, because the cards are placeholders. Over MCP it is `ribs_plan` and `ribs_apply`.[^readme]

[^sim]: crates/lime-sim/src/lib.rs
[^error]: crates/lime-sim/src/error.rs
[^cargo]: crates/lime-sim/Cargo.toml
[^trust]: crates/lime-sim/src/trust.rs
[^bridge]: crates/lime-sim-bridge/src/lib.rs
[^study]: src/sim/study.ts
[^cards]: src/sim/cards.ts
[^desktop]: src/sim/desktop-solve.ts
[^ribs]: src/auto-ribs.ts
[^guide]: docs/modeler-guide.md
[^readme]: README.md
