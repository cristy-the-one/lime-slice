/**
 * The messages a real MCP session sends the window for a small valve (review of #981: the window tests fed hand-built
 * messages, and the MCP tests a stand-in window that only runs `mirrorPlate`). A real `Session` (fake engine) builds a
 * block, a retainer and a spring, links the retainer, gives it a slide, seats the spring, travels the slide and makes the
 * retainer glow through glass. Every snapshot is recorded. `e2e/tandem-bridge.spec.ts` feeds these same messages to the
 * window's own code and checks what the window then holds. This test fails when the session's messages drift from the
 * recorded file, so the window test always runs on what MCP sends today. `LIME_UPDATE_FIXTURES=1` writes the file again.
 */
import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { mirror } from "./bridge-client.ts";
import { mirrorPlate, type BridgeMessage, type BridgeSeen, type MirrorObject } from "../src/bridge.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-tandem-fixture-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-tandem-fixture-plugins-"));
delete process.env.LIME_MCP_BRIDGE_FILE;

const FIXTURE = fileURLToPath(new URL("../e2e/fixtures/tandem-session.json", import.meta.url));
const sent: BridgeMessage[] = [];
const receipts: Record<string, unknown>[] = [];
let desktop: MirrorObject<null>[] = [];
let seen: BridgeSeen = { session: "", seq: 0 };
let owned = new Set<string>();
const window: Server = createServer((request, response) => {
  response.setHeader("x-lime-bridge-instance", "fixture-window");
  response.setHeader("x-lime-bridge-features", "open tandem-context tandem-receipts tandem-live");
  if (request.headers.authorization !== "Bearer test-token") {
    response.writeHead(401).end();
    return;
  }
  if (request.method === "GET") {
    response.end(request.url === "/tandem-receipts" ? JSON.stringify(receipts) : request.url === "/tandem-context" ? "null" : "ok");
    return;
  }
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    response.writeHead(204).end();
    const body = JSON.parse(Buffer.concat(chunks).toString()) as BridgeMessage;
    if (body.activity || typeof body.seq !== "number") return;
    sent.push(body);
    const result = mirrorPlate(desktop, body, seen, owned);
    if (!result.applied) return;
    if (Array.isArray(body.plate)) {
      desktop = result.plate.map((row) => ({ ...row, extra: null }));
      owned = result.owned;
    }
    seen = result.seen;
    receipts.push({ session: body.session, seq: body.seq, outcome: "applied" });
  });
});
await new Promise<void>((resolve) => window.listen(0, "127.0.0.1", resolve));
const address = window.address();
if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
process.env.LIME_MCP_BRIDGE = `http://127.0.0.1:${address.port}/`;
process.env.LIME_MCP_BRIDGE_TOKEN = "test-token";

const session = new Session(fakeEngine());
const call = async (name: string, args: Record<string, unknown>) => {
  const reply = await session.call(name, args);
  assert.equal(reply.ok, true, `${name}: ${JSON.stringify(reply).slice(0, 300)}`);
  assert.equal((reply.tandemReceipt as { status?: string } | undefined)?.status, "applied", `${name}: ${JSON.stringify(reply.tandemReceipt)}`);
  return reply;
};
await call("project_create", {});
const block = String((await call("solid_new", { primitive: "box", name: "Block", dx: 30, dy: 30, dz: 10 })).object);
const retainer = String((await call("solid_new", { primitive: "cylinder", name: "Retainer", radius: 9, height: 4 })).object);
const spring = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Valve spring", wire: 1.2, diameter: 10, coils: 5, ends: "closed-ground", freeLength: 20 })).object);
await call("model_place", { object: retainer, to: block, x: 0, y: 0, z: 30, assembly: "Valve" });
await call("model_place", { object: retainer, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20 } });
await call("model_place", { object: spring, spring: { from: block, fromAt: [0, 0, 10], to: retainer, toAt: [0, 0, 0] } });
await call("model_place", { object: retainer, travel: 5 });
await call("model_place", { object: retainer, glass: true, glow: 3.5 });
await mirror({ test: "drain" });
await new Promise<void>((resolve, reject) => window.close((error) => (error ? reject(error) : resolve())));

// The process's session id is random: the file names it "mcp".
const recorded = JSON.parse(JSON.stringify(sent).replaceAll(session.bridgeSession, "mcp")) as BridgeMessage[];
const text = `${JSON.stringify({ parts: { block, retainer, spring }, messages: recorded }, null, 1)}\n`;
if (process.env.LIME_UPDATE_FIXTURES === "1" || !existsSync(FIXTURE)) {
  writeFileSync(FIXTURE, text);
  console.log(`tandem fixture: wrote ${recorded.length} messages`);
} else {
  const kept = readFileSync(FIXTURE, "utf8").replaceAll("\r\n", "\n");
  assert.equal(text, kept, "The messages a session sends the window changed. Run with LIME_UPDATE_FIXTURES=1 and check e2e/tandem-bridge.spec.ts still passes.");
  console.log(`tandem fixture: the session's ${recorded.length} messages match e2e/fixtures/tandem-session.json`);
}
