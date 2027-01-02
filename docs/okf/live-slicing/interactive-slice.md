---
type: Pipeline
title: Interactive slice
description: The engine keeps slice stages in memory and can draw toolpaths before the tour finishes; the UI slices again after edits.
tags: [slicing, live, cache]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: kept
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/slice/kept.rs
    title: crates/lime-slice-core/src/slice/kept.rs
  - id: progress
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice-core/src/progress.rs
    title: crates/lime-slice-core/src/progress.rs
  - id: tauri
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/src/lib.rs
    title: src-tauri/src/lib.rs
  - id: serve
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-slice/src/main.rs
    title: crates/lime-slice/src/main.rs
  - id: run
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/app/slice-run.ts
    title: src/app/slice-run.ts
  - id: action
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/slice-action.ts
    title: src/slice-action.ts
  - id: prefs
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/prefs.ts
    title: src/prefs.ts
  - id: plan
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/plan-gpu-slicing.md
    title: docs/plan-gpu-slicing.md
---

# Kept stages

`keep_support_bases` keeps contours, toolpaths, tours, travels, supports, and joins of the last interactive slices, so a support edit or a settings change recomputes only what it changed. It is off by default.[^kept] The desktop app and `lime-slice serve` turn it on.[^tauri] [^serve]

# Early preview

A watched slice can ask for the toolpaths before the tour orders them.[^progress] The UI asks for this when a result is already on screen.[^run]

# When the UI slices by itself

Auto-slice is on by default (`lime-slice-auto-slice`).[^prefs] It runs only in Preview; edits made in other stages wait until Preview is opened. It also holds back when the last slice took over 20 s, or, before any slice, when the mesh is very large.[^action] "Slice at once after each change" is a separate switch, off by default, that slices in Prepare, Preview, and G-code.[^action] [^prefs]

`docs/plan-gpu-slicing.md` records the CPU work behind the speed, and why slicing stays off the GPU.[^plan]

[^kept]: crates/lime-slice-core/src/slice/kept.rs
[^progress]: crates/lime-slice-core/src/progress.rs
[^tauri]: src-tauri/src/lib.rs
[^serve]: crates/lime-slice/src/main.rs
[^run]: src/app/slice-run.ts
[^action]: src/slice-action.ts
[^prefs]: src/prefs.ts
[^plan]: docs/plan-gpu-slicing.md
