# Lime Slice: notes for agents

Lime Slice is a filament slicer and a solid modeler in one Tauri 2 window, with an MCP server. The owner works with several agents at once (Claude Code, Cursor/Grok). Work lands through PRs to `main`; the owner tags releases and publishes them.

## Skills in this repo

`.claude/skills/` holds the procedures this project repeats. Each one fires on its own when its job comes up:

| Skill | Use it to |
|---|---|
| `land-pr` | open a PR, watch its CI, and merge it. Required checks include the "Playwright smoke" gate, so auto-merge can be armed at once. |
| `verify-ui` | prove a UI, e2e, unit, or MCP change on this machine: build first, headless Chromium only, the right specs, screenshots in the owner's view. |
| `release` | bump the version everywhere (`Cargo.lock` included), tag the merge commit, and attach notes to the draft. Never publish. |

Project memory (`~/.claude/projects/C--Users-marius-lime-slice/memory/`) holds the owner's preferences and the history behind these rules. Read its index at the start of a session.

## Tools, by role

| Role | Tool | Notes |
|---|---|---|
| GitHub (PRs, CI, releases) | `gh` CLI (logged in) | PR state through the desktop app's `ccd_pr` tools: bind, monitor, auto-merge |
| UI tests | Playwright, headless Chromium | never Edge or Chrome; see `verify-ui` |
| Rust build | `cargo`, `CARGO_BUILD_JOBS=4` | OCCT 8.0.2 at `D:\occt-8.0.2` for `lime-model-occt`, with the DLLs beside the bridge. A machine without a D: drive keeps it in `~/.lime-slice/occt-8.0.2`: point `OCCT_ROOT` at the one that exists. |
| Slicer A/B | `tools/golden.sh`, stored runs in `~/.lime-slice/golden` | never re-slice old code for a baseline |
| Driving the app | the lime-slice MCP server | the installed `server.mjs`; never edit the owner's MCP config |
| Plans | `docs/plan-*.md`, reviewed as docs-only PRs | the plan is the spec an implementation follows |

**Fast type pre-check.** `npm run typecheck:fast` and `npm run typecheck:fast:mcp` run TypeScript 7.0.2's native compiler (its platform packages, pinned exactly, through `tools/typecheck-fast.mjs`) in about 2 seconds, and CI runs them in front of the `tsc` steps so a type error fails early. They are a pre-check for quick feedback and mutation checks, nothing more. `tsc` (`npx tsc --noEmit`, `npx tsc -p mcp`) remains the judge and runs before any work is reported as done. A clean fast check is not proof; when the two disagree, `tsc` is right and the difference goes to the owner.

## Where a feature goes

`docs/plan-interaction-model.md` gives each stage one job: Model shapes one part, Pose puts parts together and owns design space, Prepare lays them out to print, Preview checks the slice, and G-code reads and sends the print. Files, export, printers, settings and undo belong to the app. Every feature plan and PR answers these six questions:

1. **Which stage's job is it?** Name the stage, or "app level". A change to design space goes in Pose; a change to the print layout goes in Prepare.
2. **Where is its one home?** A rail tool or a menu entry. Any other button opens that home, already filled in.
3. **What is its command?** Give its id, label and group in `COMMANDS`, and a key if it is used often. An idea that already has a key elsewhere uses that key.
4. **When can it not run?** Then it is shown disabled, with the reason in its tip, never hidden.
5. **What is its word?** The same in the label, the command, the MCP tool and the guide.
6. **How is it undone?** Ctrl+Z in its stage takes it back.

## Change history

| Date | Change | Target | Reason |
|---|---|---|---|
| 2026-10-23 | Added `land-pr`, `verify-ui`, `release` and this file | `.claude/skills/`, `CLAUDE.md` | A harness review found the repeated procedures living only as notes in memory. #407 merged with red smoke shards, and the 3.6.0 bump failed every `--locked` CI job on a stale `Cargo.lock`. |
| 2026-10-28 | Shortened the `land-pr` and `verify-ui` descriptions | `.claude/skills/` | Descriptions load into every chat; the owner asked to cut context without losing triggers. |
| 2026-10-29 | Added the "Target crashed is a kill" and missing-locator traps to `verify-ui` | `.claude/skills/verify-ui/SKILL.md` | Two sessions reported page crashes (Split to print, large exports) that were shell `timeout` SIGTERMs and a machine-wide `Stop-Process chrome-headless-shell`. |
| 2026-11-05 | "Playwright smoke" gate job; `land-pr` auto-merge note | `.github/workflows/ci.yml`, `.claude/skills/land-pr/SKILL.md`, this file | Requiring the four shard names blocked bump-only PR #586: a skipped matrix job reports its name unexpanded. |
| 2026-11-24 | "Where a feature goes" checklist | this file, `docs/plan-interaction-model.md` | The owner found the app grown by "blind evolution": export only in Pose, and only after Attach in Prepare. |
| 2026-12-01 | OCCT row names 8.0.2 and both local places | this file | #954 moved Model mode to Open CASCADE 8.0.2 (7.9.0). The docs name `D:\occt-8.0.2`, outside the profile on purpose; one of the owner's machines has no D: drive and keeps it under `~/.lime-slice`. |
| 2026-12-01 | The gate passes a macOS OCCT job that never got a runner, with a warning | `.github/workflows/ci.yml`, this file | Since #954 the macOS OCCT job counts towards "test, clippy, and Tauri". GitHub left it without a runner on #957 (three times) and #966: cancelled after 15 minutes, no runner, no steps. A job that ran and failed still blocks. |
| 2026-12-17 | "Fast type pre-check" paragraph | this file, `package.json`, `.github/workflows/ci.yml`, `tools/typecheck-fast.mjs`, `tools/ci/typecheck-precheck.test.mjs` | tsc takes 15-30 s a check. tsgo gave identical diagnostics on the app and the server (10 of 10 planted errors) in about 1.5 s, once the tsconfigs state the 5.9 defaults that TypeScript 6/7 changed; pinned to stable 7.0.2 (same output), from its platform packages, because the `typescript@7` package's `tsc` bin can take `npx tsc` from TypeScript 5. It runs first and tsc stays the judge, until the owner decides after a few weeks side by side. |
| 2026-12-29 | Smoke specs are found, not listed; one test harness; a code-size ledger | `tools/ci/specs.mjs`, `tools/ci/size.mjs`, `src/test-kit.ts`, `land-pr`, `verify-ui`, `ci.yml` | `docs/plan-beta-interface.md`: the 272 names typed into `package.json` were the usual merge conflict, 420 test files each had their own `check`, and the beta has to end smaller than it began. |
| 2027-01-02 | Main skips the jobs when a merge holds exactly the files its PR was tested with | `.github/workflows/ci.yml`, `tools/ci/what-changed.mjs`, `land-pr`, `release` | Every merge ran the whole CI a second time on the same files. Any doubt still runs everything. |
