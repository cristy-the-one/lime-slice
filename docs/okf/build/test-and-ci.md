---
type: Reference
title: Test and CI
description: CI runs Rust, Open CASCADE, frontend, Playwright, and MCP jobs, and runs only what a change can affect.
tags: [build, test, ci]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: ci
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/ci.yml
    title: .github/workflows/ci.yml
  - id: platforms
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/platforms.yml
    title: .github/workflows/platforms.yml
  - id: perf
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/perf.yml
    title: .github/workflows/perf.yml
  - id: cuda
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/raytrace-cuda.yml
    title: .github/workflows/raytrace-cuda.yml
  - id: release
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/release.yml
    title: .github/workflows/release.yml
  - id: pkg
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/package.json
    title: package.json
  - id: specs
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/tools/ci/specs.mjs
    title: tools/ci/specs.mjs
  - id: unit
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/tools/run-unit.mjs
    title: tools/run-unit.mjs
  - id: pw
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/playwright.config.ts
    title: playwright.config.ts
  - id: rust
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/rust-toolchain.toml
    title: rust-toolchain.toml
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: claude
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/CLAUDE.md
    title: CLAUDE.md
  - id: land
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.claude/skills/land-pr/SKILL.md
    title: .claude/skills/land-pr/SKILL.md
---

# Local commands

| script | what it does |
| --- | --- |
| `build` | `tsc --noEmit` and `vite build`[^pkg] |
| `typecheck:fast`, `typecheck:fast:mcp` | TypeScript 7 native pre-check; `tsc` stays the judge[^claude] |
| `test:unit` | the files in `tools/unit-tests.txt`, several at once; `# serial` lines run alone[^unit] |
| `test:smoke` | Playwright over every spec `tools/ci/specs.mjs` does not set aside[^specs] |
| `test:engine` | the specs that need a running engine[^specs] |
| `test:perf` | the frame-timing specs[^pkg] |
| `build:mcp` | bundle the MCP server[^pkg] |

A new spec runs in smoke by itself.[^specs] Playwright starts specs with auto-slice off.[^pw] UI tests are headless Chromium, never Edge or Chrome, and local Rust builds use `CARGO_BUILD_JOBS=4`.[^claude] Rust is pinned to 1.88.0.[^rust]

# CI

`ci.yml` runs on pushes to `main` and pull requests to `main` or `feature/**`. Its first job, `what changed`, decides what runs: a docs-only diff skips the rest, and a pure version bump runs only `version check`.[^ci] [^readme]

The other jobs cover Rust tests, jobs against real Open CASCADE, clippy with the GPU stress test, the Tauri build, typecheck with unit tests and the bundle and code-size budgets, four Playwright smoke shards, the MCP server on three systems, a release bench with `test:engine`, and OCCT link tests on Windows and macOS.[^ci]

Required on `main`: "test, clippy, and Tauri", "release bench smoke", "typecheck and frontend build", and "Playwright smoke" (one gate over the four shards).[^land]

Other workflows: `platforms.yml` runs the Windows and macOS jobs nightly,[^platforms] `perf.yml` the frame timing,[^perf] `raytrace-cuda.yml` builds the CUDA library when the raytracer changes,[^cuda] and `release.yml` builds unsigned installers into a draft release on a `v*` tag.[^release]

# "Target crashed" in Playwright

Killing a Playwright worker (a shell `timeout`, or `Stop-Process` on `chrome-headless-shell`, which also hits other sessions) reports "Target crashed" with code 143. Bound a probe with `test.setTimeout` or `--global-timeout` instead.

G-code checks against stored baselines are in [Project rules](../conventions/project-rules.md).

[^ci]: .github/workflows/ci.yml
[^platforms]: .github/workflows/platforms.yml
[^perf]: .github/workflows/perf.yml
[^cuda]: .github/workflows/raytrace-cuda.yml
[^release]: .github/workflows/release.yml
[^pkg]: package.json
[^specs]: tools/ci/specs.mjs
[^unit]: tools/run-unit.mjs
[^pw]: playwright.config.ts
[^rust]: rust-toolchain.toml
[^readme]: README.md
[^claude]: CLAUDE.md
[^land]: .claude/skills/land-pr/SKILL.md
