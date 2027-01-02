---
type: Component
title: MCP server
description: A Node server speaks MCP on stdio and runs the engine in child processes. It does not send a job to a printer.
tags: [architecture, mcp]
status: draft
generated: { by: claude/sonnet-5.6, at: 2027-01-02T09:40:00Z }
sources:
  - id: server
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/server.ts
    title: mcp/server.ts
  - id: engine
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/engine.ts
    title: mcp/engine.ts
  - id: protocol
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/protocol.ts
    title: mcp/protocol.ts
  - id: sessions
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/client-sessions.ts
    title: mcp/client-sessions.ts
  - id: client
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/mcp/bridge-client.ts
    title: mcp/bridge-client.ts
  - id: readme
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/README.md
    title: README.md
  - id: doc
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/mcp-server.md
    title: docs/mcp-server.md
  - id: setup
    resource: https://github.com/cristy-the-one/lime-slice/blob/8d053b260f52e105cc73a3bbe5118d43da0c64b8/docs/mcp-setup.md
    title: docs/mcp-setup.md
---

# Process

`mcp/server.ts` holds the project and the plate. stdout is the protocol and diagnostics go to stderr. `LIME_MCP_FAKE=1` uses a fake engine.[^server] The engine (`lime-mcp-engine`) is loaded in child processes, one each for slicing, modelling, preview, and raytracing, so a long or oversized kernel call can be stopped while the server keeps the plate.[^engine] An agent that shares a connection can have a private session with a server process and workspace of its own.[^sessions]

# Protocol

One JSON-RPC message per line. Accepted versions are `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`, and `2026-07-28`. The stateless 2026-07-28 revision also offers long calls as tasks. Besides tools there are prompts and `lime://guide/...` resources.[^protocol] Other clients get a job and poll it with `slice_wait`.[^readme]

# Limits

There is no send-to-printer tool. Files are written inside the client's workspace folder, and autosaves are kept there per project.[^doc] [^readme] See [Tool catalog](../mcp/tools.md).

# The window

With the live bridge on, an agent's changes appear in the window as they happen, each one undoable.[^readme] The client accepts only loopback bridge URLs.[^client] See [Desktop shell](desktop.md).

The installed app carries the server. Running it from a checkout is described in `docs/mcp-setup.md`.[^setup]

[^server]: mcp/server.ts
[^engine]: mcp/engine.ts
[^protocol]: mcp/protocol.ts
[^sessions]: mcp/client-sessions.ts
[^client]: mcp/bridge-client.ts
[^readme]: README.md
[^doc]: docs/mcp-server.md
[^setup]: docs/mcp-setup.md
