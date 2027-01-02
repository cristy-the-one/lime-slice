---
type: Practice
title: Project rules
description: What the repository states about byte-identical G-code, where features go, licences, network use, and defaults.
tags: [conventions, gcode, licence, defaults]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: claude
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/CLAUDE.md
    title: CLAUDE.md
  - id: settings
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/settings.rs
    title: crates/lime-slice-core/src/slice/settings.rs
  - id: progress
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/slice-progress.md
    title: docs/slice-progress.md
  - id: golden
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/tools/golden.sh
    title: tools/golden.sh
  - id: ci
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/.github/workflows/ci.yml
    title: .github/workflows/ci.yml
  - id: notice
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/third_party/occt/NOTICE.md
    title: third_party/occt/NOTICE.md
  - id: commands
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/ui/commands.ts
    title: src/ui/commands.ts
  - id: serve
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice/src/main.rs
    title: crates/lime-slice/src/main.rs
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-interaction-model.md
    title: docs/plan-interaction-model.md
---

# How work lands

Work goes through pull requests to `main`. The owner tags releases and publishes them. The procedures are skills in `.claude/skills` (`land-pr`, `verify-ui`, `release`). Plans are `docs/plan-*.md`, reviewed as docs-only PRs.[^claude]

# Where a feature goes

Every feature plan and PR answers six questions: which stage's job it is, its one home, its command, when it is disabled and why (never hidden), its one word across label, command, MCP tool, and guide, and how it is undone.[^claude] The reasoning is in `docs/plan-interaction-model.md`.[^plan]

# G-code stays byte-identical

A new slice field that would change G-code is omitted until asked for.[^settings] `tools/golden.sh` hashes G-code for the samples so a refactor can prove it changed nothing,[^golden] and a run with no progress sink, or an uncancelled one, writes the same bytes.[^progress] Stored baseline runs are kept; old code is not re-sliced to make one.[^claude]

# Licences

The workspace is MIT. CI fails if a GPL-family crate enters the MCP engine, and also LGPL for the stress solver.[^ci] Open CASCADE (LGPL 2.1 with its exception) is shipped as shared libraries that are loaded, not linked into the slicer.[^notice]

# Network

`lime-slice serve` binds `127.0.0.1` unless told otherwise, and accepts a token.[^serve] MCP has no send-to-printer tool; the window can upload to a printer host.[^commands]

# Keys

Every key is declared in the command list.[^commands]

[^claude]: CLAUDE.md
[^settings]: crates/lime-slice-core/src/slice/settings.rs
[^progress]: docs/slice-progress.md
[^golden]: tools/golden.sh
[^ci]: .github/workflows/ci.yml
[^notice]: third_party/occt/NOTICE.md
[^commands]: src/ui/commands.ts
[^serve]: crates/lime-slice/src/main.rs
[^plan]: docs/plan-interaction-model.md
