/**
 * The steps of a run and a window that is slower than they are (found 2026-12-25: a recipe of 260 parts sent the window
 * 1,148 snapshots, 349 MB, and it fell minutes behind). A step goes to the window only when it has shown the last one;
 * what is not sent comes with the next, and the window ends with the plate as it is. A stand-in window takes snapshots as
 * the app does (`mirrorPlate`) and answers for each after a while. The recipe part needs lust and skips without it.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mirrorPlate, type BridgeMessage, type BridgeSeen, type MirrorObject } from "../src/bridge.ts";
import { fakeEngine } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-pace-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-pace-plugins-"));
delete process.env.LIME_MCP_BRIDGE_FILE;

const ANSWER_MS = 250;
const sent: BridgeMessage[] = [];
let activity = 0;
const receipts: Record<string, unknown>[] = [];
let desktop: MirrorObject<null>[] = [];
let seen: BridgeSeen = { session: "", seq: 0 };
let owned = new Set<string>();
const histories = new Set<string>();
const window = createServer((request, response) => {
  response.setHeader("x-lime-bridge-instance", "slow-window");
  response.setHeader("x-lime-bridge-features", "open tandem-context tandem-receipts tandem-live");
  if (request.method === "GET") {
    response.end(request.url === "/tandem-receipts" ? JSON.stringify(receipts) : request.url === "/tandem-context" ? "null" : "ok");
    return;
  }
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    response.writeHead(204).end();
    const body = JSON.parse(Buffer.concat(chunks).toString()) as BridgeMessage;
    if (body.activity) activity += 1;
    if (body.activity || typeof body.seq !== "number") return;
    sent.push(body);
    const result = mirrorPlate(desktop, body, seen, owned);
    assert.equal(result.missing, null, `snapshot ${body.seq} lacks a mesh`);
    if (result.applied) {
      desktop = result.plate.map((row) => ({ ...row, extra: null }));
      owned = result.owned;
      seen = result.seen;
      for (const id of Object.keys(body.modelHistories ?? {})) histories.add(id);
    }
    setTimeout(() => receipts.push({ session: body.session, seq: body.seq, outcome: "applied" }), ANSWER_MS);
  });
});
await new Promise<void>((resolve) => window.listen(0, "127.0.0.1", resolve));
const address = window.address();
if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
process.env.LIME_MCP_BRIDGE = `http://127.0.0.1:${address.port}/`;
process.env.LIME_MCP_BRIDGE_TOKEN = "test-token";

const session = new Session(fakeEngine());
type Reply = Record<string, unknown>;
const call = async (name: string, args: Reply = {}) => (await session.call(name, args)) as Reply;
const settle = async () => {
  for (let last = -1; last !== sent.length;) {
    last = sent.length;
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS + 150));
  }
};
const plain = (rows: readonly { id: string; name: string; offset: { x: number; y: number; z: number } }[]) => rows.map((row) => [row.id, row.name, row.offset.x, row.offset.y]).sort();
const plate = () => session.objects.map((obj) => ({ id: obj.id, name: obj.name, offset: obj.offset }));
const same = (what: string) => assert.deepEqual(plain(desktop), plain(plate()), `${what}: the window has the plate as it is`);

// --- A plan of 80 steps: a handful of snapshots, and the whole plate at the end.
const steps = Array.from({ length: 40 }, (_, n) => [
  { tool: "solid_new", args: { primitive: "box", name: `Box ${n + 1}`, dx: 10 + n, dy: 10, dz: 10 } },
  { tool: "object_place", args: { object: `Box ${n + 1}`, centreX: 10 + n, centreY: 20 } },
]).flat();
const planned = await call("plan_run", { steps });
assert.equal(planned.ok, true, JSON.stringify(planned).slice(0, 400));
await settle();
assert.ok(sent.length >= 1 && sent.length < 20, `80 steps, ${sent.length} snapshots`);
assert.equal(session.objects.length, 40);
same("a plan");
for (const obj of session.objects) assert.ok(histories.has(obj.id), `${obj.name}'s history came along`);
console.log(`a plan of ${steps.length} steps: ${sent.length} snapshots, the window has all ${desktop.length} parts and their histories`);

// A call of its own is shown at once, as ever, and says so.
const before = sent.length;
const moved = await call("object_place", { object: "Box 1", centreX: 90, centreY: 90 });
assert.equal((moved.tandemReceipt as { status?: string }).status, "applied", JSON.stringify(moved.tandemReceipt));
assert.equal(sent.length, before + 1);
same("a single call");

// Settings are changes, not a state: a step that sets them is never held back.
const layer = await call("plan_run", { steps: [{ tool: "object_place", args: { object: "Box 2", centreX: 50, centreY: 50 } }, { tool: "settings_set", args: { values: { layerHeight: 0.24 } } }, { tool: "object_place", args: { object: "Box 3", centreX: 60, centreY: 60 } }] });
assert.equal(layer.ok, true, JSON.stringify(layer).slice(0, 400));
await settle();
assert.ok(sent.some((message) => message.settings?.layerHeight === 0.24), "the settings step went by itself");
same("settings among the steps");

// --- A recipe run: one run in the window's eyes, no word of each step, and taken back when it fails.
if (!findLust()) {
  assert.notEqual(process.env.LIME_RECIPE_REQUIRED, "1", "lust is required here (LIME_LUST)");
  console.log("bridge-pace: the recipe part is skipped (no lust)");
} else {
  const recipe = (fails: boolean) => `use lime_recipe::{ops, Session};
fn main() {
    let mut s = Session::start();
    let mut last = None;
    for i in 0..40 {
        let part = s.solid_new(ops::cuboid(5.0 + i as f64, 6.0, 7.0).set("name", format!("Row {i}"))).unwrap();
        s.colour(&part, "#aa3344").unwrap();
        last = Some(part);
    }
    ${fails ? "s.refuse(\"no good\");" : "s.done(&last.unwrap());"}
}
`;
  const from = sent.length, spoken = activity;
  const ran = await call("recipe_run", { source: recipe(false), name: "rows" });
  assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 600));
  await settle();
  const own = sent.slice(from);
  assert.ok(own.length < 30, `80 calls and 40 commits, ${own.length} snapshots`);
  assert.equal(new Set(own.map((message) => message.run)).size, 1, "all of one run");
  assert.ok(own[0]!.run);
  assert.ok(activity - spoken <= 4, `${activity - spoken} words of activity for one run`);
  same("a recipe");
  assert.equal(desktop.length, 80);

  const stood = plain(desktop);
  const broken = await call("recipe_run", { source: recipe(true), name: "rows-2" });
  assert.equal(broken.ok, false);
  await settle();
  assert.deepEqual(plain(desktop), stood, "a run that failed leaves nothing in the window");
  same("a failed run");
  const next = await call("object_place", { object: "Box 1", centreX: 91, centreY: 90 });
  assert.equal(next.ok, true);
  assert.equal(sent.at(-1)!.run, undefined, "the next call is no part of the run");
  console.log(`a recipe of 120 steps: ${own.length} snapshots; a failed one leaves the window as it was`);
}

window.close();
console.log("bridge-pace: ok");
process.exit(0);
