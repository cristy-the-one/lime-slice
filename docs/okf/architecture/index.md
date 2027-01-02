# Architecture

* [Overview](overview.md) - Lime Slice is a solid modeler, an assembly tool, and a filament slicer in one window, with a Rust planner, a Tauri 2 shell, a browser UI, and an MCP server.
* [Engine](engine.md) - The Rust workspace plans toolpaths, edits solids, solves stress, renders pictures, and runs recipes, in separate crates.
* [UI](ui.md) - The window is a web UI with five stages: Model, Pose, Prepare, Preview, and G-code.
* [Desktop shell](desktop.md) - The Tauri 2 app calls the engine in-process; the same pages talk to lime-slice serve over HTTP in a browser.
* [MCP server](mcp-server.md) - A Node server speaks MCP on stdio and runs the engine in child processes. It does not send a job to a printer.
