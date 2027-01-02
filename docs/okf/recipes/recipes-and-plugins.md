---
type: Feature
title: Recipes and plugins
description: A recipe is a Rust program that builds parts by calling the same tools MCP uses; a kept recipe is a plugin, and smaller reusable pieces are nuggets.
tags: [recipes, plugins, lust, mcp]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: crate
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-recipe/src/lib.rs
    title: crates/lime-recipe/src/lib.rs
  - id: host
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/recipe/host.ts
    title: src/recipe/host.ts
  - id: runner
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/crates/lime-recipe-runner/src/lib.rs
    title: crates/lime-recipe-runner/src/lib.rs
  - id: build
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/recipe.ts
    title: mcp/recipe.ts
  - id: plugins
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/plugins.ts
    title: mcp/plugins.ts
  - id: nuggets
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/nuggets.ts
    title: mcp/nuggets.ts
  - id: ingredients
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/src/recipe/ingredients.ts
    title: src/recipe/ingredients.ts
  - id: lust
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/tools/lust/LUST_VERSION
    title: tools/lust/LUST_VERSION
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
---

# Recipes

A recipe is built with lust (pinned in `tools/lust`) under `--sandbox` with a memory limit, and run as a program.[^build] [^lust] It writes one tool call per line and reads one reply per line, so it builds what the window builds.[^crate] The host (`src/recipe/host.ts`) is shared by the MCP server and the window, and allows only a fixed list of tools.[^host] In the desktop app, `lime-recipe-runner` builds and runs it under time, output, and memory limits.[^runner] A plain browser does not run recipes.[^readme]

`lime-recipe` is the crate a recipe builds against. It has no dependencies, carries an API level, and includes 2D geometry helpers.[^crate] A queued step the kernel refuses fails the run and nothing is kept.[^readme]

# Plugins

A plugin is one `.rs` file whose `//!` front matter describes it. It lives in the user's plugin library (`LIME_PLUGINS_DIR`, else `plugins` in the app's data folder).[^plugins] Features → Plugins… (Ctrl+Alt+L) runs one with a form for its values. Its step stays editable in History. An imported plugin shows its code before its first run. Clock parts and KiCad part families ship built in.[^readme] [^plugins] Animations are plugins too.[^readme]

# Nuggets

Smaller things a run leaves for the next one:[^nuggets]

- ingredients: Rust modules that recipes import by name;[^ingredients]
- presets: named parameter values for a plugin;[^nuggets]
- lessons: one sentence about an op or helper. Some ship with the app.[^nuggets]

Nothing is saved by itself; saving is an explicit call.[^nuggets] Over MCP the tools are `recipe_run`, `plugin`, and `nugget`.

[^crate]: crates/lime-recipe/src/lib.rs
[^host]: src/recipe/host.ts
[^runner]: crates/lime-recipe-runner/src/lib.rs
[^build]: mcp/recipe.ts
[^plugins]: mcp/plugins.ts
[^nuggets]: mcp/nuggets.ts
[^ingredients]: src/recipe/ingredients.ts
[^lust]: tools/lust/LUST_VERSION
[^readme]: README.md
