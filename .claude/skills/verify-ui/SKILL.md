---
name: verify-ui
description: Prove a Lime Slice UI, e2e, unit, or MCP change on this machine. Build, run the right Playwright specs in headless Chromium, the unit chain, the release engine for MCP tests, screenshots in the owner's theme. Use after changes to src/, e2e/, mcp/ or CSS, or before a PR. Not for golden A/B or releases.
---

# Verify a UI change

The owner's rule: when you say it is fixed, show evidence from the same view they used. Reproduce first, change, then show before and after.

## Browser: headless Chromium only

Playwright runs its own headless Chromium. **Never launch Edge or the owner's Chrome.** Each launch logs Windows logon events the owner has to explain at work. The repo's `playwright.config.ts` has no `channel`. Before using any local config (`pw-*.config.ts`, which is never committed), grep it for `channel` and remove one if it is there.

## Build, then test

`playwright.config.ts` serves the **built** app (`vite preview` on port 43117), so a spec run before `npm run build` tests the old code. The order is:

1. `npx tsc --noEmit -p .`, then `npx tsc --noEmit -p mcp` if `mcp/` changed.
2. `npm run build`.
3. `npx playwright test <specs> --reporter=line`.

Which specs to run:

| Change | Specs |
|---|---|
| Model dock, panes, Stress panel | every `e2e/model-*.spec.ts` (not the `*-real` ones), `e2e/compact-*.spec.ts`, `e2e/preview-stress.spec.ts` |
| Prepare or Preview | the matching specs in `e2e/`, plus `compact-*` for any layout CSS |
| One spec you wrote or fixed | that spec with `--repeat-each=3`; CI's software GL is slower, so a single pass is weak evidence |
| Anything wider | `npm run test:smoke` (all of the CI smoke list) |

Specs that need a real engine are `test:engine`. They run with `--workers=1` against `target/release/lime-slice serve`. Leave them to CI unless the change is in the engine path.

A new spec file runs in the smoke shards by itself. One that needs a real engine goes into `ENGINE` in `tools/ci/specs.mjs`.

## Unit tests

`node tools/run-unit.mjs` runs `tools/unit-tests.txt`, several files at once. `LIME_UNIT_JOBS` sets how many (otherwise the smaller of the machine's cores and 8); `LIME_UNIT_JOBS=1` runs one at a time. A line marked `# serial` runs alone after the others. Every file runs, and a failure is listed at the end with its exit code. A new test file has to be added to `tools/unit-tests.txt`, and takes `check`, `eq` and `done` from `src/test-kit.ts`. Helpers that several specs share are in `e2e/kit.ts` and `mcp/test-kit.ts`.

## MCP and engine tests

The MCP tests load `target/release/lime_mcp_engine.dll` and the `lime-sim` binary. Rebuild both after a Rust change or a version bump. A stale engine fails the version check in the unit chain ("the loaded addon reports engine X.Y.Z").

```bash
CARGO_BUILD_JOBS=4 OCCT_ROOT=/d/occt-8.0.2 cargo build --release -p lime-mcp-engine -p lime-sim
```

Then run each test as `node --experimental-strip-types --no-warnings mcp/<name>.test.ts`. The sim tests are `sim`, `sim-sliced`, `sim-reslice`, `sim-loop` and `layer-stress`. Use one heavy cargo build at a time on this machine.

## Probes and screenshots

- **Probe specs.** For questions no existing spec answers (overlap, sizes, what a header covers), write a throwaway `e2e/zz-<topic>.spec.ts`. It is never committed, and the evidence is the numbers it prints.
- **Screenshots.** Use the owner's view:
  - the dark theme, via `page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"))`;
  - 1440×1000;
  - the dock or the panel they showed.

  Save them under `test-results/<topic>/`, open each one, and look at it before reporting.
- **Auto-slice.** Specs start with it off (`storageState`). A spec that loads a mesh and counts slices calls `autoSliceOff(page)` first.

## Traps on this machine

- A `\n` inside a Bash heredoc can land in a file as a real newline; it broke a `.join("\n")` and a workflow file. Edit code with the Edit/Write tools, then run `tsc`.
- Bash exit codes after a pipe are the last command's, not the test's. Capture the test's own exit code, or read its pass and fail summary.
- `cargo test` G-code hash-lock tests fail on Windows on clean main (float rounding). They are Linux-only guards; use a golden A/B instead.
- **"Target crashed" is usually a kill, not the page.** A shell `timeout N` around `npx playwright` SIGTERMs the worker, and the page's `crash` event fires just before `worker process exited unexpectedly (code=143)`. So does any `Stop-Process chrome-headless-shell`, which also kills every other session's browsers. Bound probes with `test.setTimeout` or `--global-timeout` (5 minutes at most), give a shell `timeout` a wider margin, and stop only your own processes. On 2026-10-29 every split-card and export "crash" was one of these.
- A locator on an element that does not exist (`innerText()`, `evaluate()`) waits until the test times out. A probe that seems to hang the page right after a step is usually waiting on a wrong id.
