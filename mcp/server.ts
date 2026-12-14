/**
 * Lime Slice MCP server. One stdio connection, with optional private sessions for agents sharing it.
 * stdout is the protocol. Diagnostics go to stderr.
 */
import { fileURLToPath } from "node:url";

import { ClientSessions, privateWorkspace, servePrivate } from "./client-sessions.ts";
import { PRIVATE_SESSION } from "./bridge-client.ts";
import { fakeEngine, loadEngineWorker } from "./engine.ts";
import { serve } from "./protocol.ts";
import { Session } from "./session.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (PRIVATE_SESSION) privateWorkspace();
const engine = process.env.LIME_MCP_FAKE === "1" ? fakeEngine() : loadEngineWorker(root);
const session = new Session(engine);

// The plate lives in this process. A stray failure is logged and the server goes on, rather than ending the session
// with the plate in it: Node ends the process on an unhandled rejection by default.
process.on("unhandledRejection", (err) => {
  process.stderr.write(`lime-slice mcp: unhandled ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
});
process.on("uncaughtException", (err) => {
  process.stderr.write(`lime-slice mcp: uncaught ${err.stack ?? err.message}\n`);
  session.flushAutosave();
});

if (process.send && process.argv[2] === "--session-worker") {
  servePrivate(session);
} else {
  const clients = new ClientSessions(new URL(import.meta.url), session);
  process.stdin.once("end", () => clients.stop());
  // An isolated stdio client may close immediately after its last edit, before the autosave timer fires.
  if (PRIVATE_SESSION) process.once("beforeExit", () => session.flushAutosave());
  serve(session, process.stdin, process.stdout, clients);
}
