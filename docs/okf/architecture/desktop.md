---
type: Component
title: Desktop shell
description: The Tauri 2 app calls the engine in-process; the same pages talk to lime-slice serve over HTTP in a browser.
tags: [architecture, tauri, desktop]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: conf
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/tauri.conf.json
    title: src-tauri/tauri.conf.json
  - id: lib
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/src/lib.rs
    title: src-tauri/src/lib.rs
  - id: bridge
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/src/bridge.rs
    title: src-tauri/src/bridge.rs
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: windows
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/tauri.windows.conf.json
    title: src-tauri/tauri.windows.conf.json
  - id: macos
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/tauri.macos.conf.json
    title: src-tauri/tauri.macos.conf.json
  - id: occt
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/tauri.occt.json
    title: src-tauri/tauri.occt.json
  - id: cuda
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src-tauri/tauri.cuda.json
    title: src-tauri/tauri.cuda.json
---

# App

The product is Lime Slice, identifier `com.limeslice.slicer`. The window has no system decorations, and `.lime` is a file association. Overlays set the installer: NSIS on Windows, DMG on macOS, and a `deb` by default.[^conf] [^windows] [^macos] The release also builds an AppImage.[^readme] Other overlays bundle Open CASCADE with the MCP server, and the CUDA raytracer DLL.[^occt] [^cuda]

# Commands

The shell's commands cover slicing (`slice_model`, emitting `slice-progress`), calibration, Model (`model_tree`), stress and rib planning, SketchUp import, the live bridge, the recipe runner, the plugin and font libraries, Prusa Link, and the raytracer.[^lib]

In a browser, `cargo run -p lime-slice --release -- serve` listens on `127.0.0.1:43118` and `npm run dev` serves the window on 43117. A new slice supersedes the one in flight.[^readme]

# Live bridge (Tandem)

The bridge mirrors an MCP session into the window. It is off unless `LIME_BRIDGE` and `LIME_BRIDGE_TOKEN` are set, or the person turns on the Tandem light; then the app keeps a random token in `tandem-bridge.json`, which the bundled MCP server reads. It listens on `127.0.0.1` only. Port 43119 is preferred; if it is taken and `LIME_BRIDGE_PORT` does not name one, the app takes a free port and writes it to the token file.[^bridge] See [MCP server](mcp-server.md).

[^conf]: src-tauri/tauri.conf.json
[^lib]: src-tauri/src/lib.rs
[^bridge]: src-tauri/src/bridge.rs
[^readme]: README.md
[^windows]: src-tauri/tauri.windows.conf.json
[^macos]: src-tauri/tauri.macos.conf.json
[^occt]: src-tauri/tauri.occt.json
[^cuda]: src-tauri/tauri.cuda.json
