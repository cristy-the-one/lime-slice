/**
 * The Tandem live mirror of uncommitted work and assembly edits (found 2026-12-02 on 7.10.0: `project_create` and three
 * `solid_new` came back "applied" while the window showed an empty plate, and `model_place` never reached the window),
 * against a stand-in window: a loopback server that answers as the desktop bridge does and writes a receipt for each
 * plate snapshot it would apply.
 * - A: a part made or edited in Model shows in the window as its real shape when the call returns, with its history at
 *   that step, before any commit; its commit sends nothing new; plate_list gives its real box, not a 1 mm stand-in.
 * - B: model_place (link, spring seats, travel) reaches the window with its assemblies and poses, and a receipt.
 * - C: a part a snapshot cannot carry makes the receipt `partial`, naming it, never `applied`; session_info says it.
 * - An older window (no `tandem-live`) is told apart: a Model or assembly change answers `older-app` at once.
 */
import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { ensureMeshes } from "./session/mesh-end.ts";
import { bridgeFeatures, mirror } from "./bridge-client.ts";
import { mirrorPlate, type BridgeMessage, type BridgeSeen, type MirrorObject } from "../src/bridge.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-tandem-mirror-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-tandem-mirror-plugins-"));
delete process.env.LIME_MCP_BRIDGE_FILE;

/** The window's feature words: a current app names `tandem-live`. */
let features = "open tandem-context tandem-receipts tandem-live";
const receipts: Record<string, unknown>[] = [];
const sent: BridgeMessage[] = [];
/** The stand-in window's plate, as `mirrorPlate` (the window's own merge) leaves it. */
let desktop: MirrorObject<null>[] = [];
let seen: BridgeSeen = { session: "", seq: 0 };
let owned = new Set<string>();
const window: Server = createServer((request, response) => {
  response.setHeader("x-lime-bridge-instance", "test-window");
  response.setHeader("x-lime-bridge-features", features);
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
    const body = JSON.parse(Buffer.concat(chunks).toString()) as BridgeMessage;
    // The window answers an activity message late, as a busy window may: the server must not wait for one to learn
    // what the window takes (the first call after a connect came back `missing` before it asked /health).
    if (body.activity) {
      setTimeout(() => response.writeHead(204).end(), 400);
      return;
    }
    response.writeHead(204).end();
    if (typeof body.seq !== "number") return;
    sent.push(body);
    // An older window takes only the plate tools it knows; it writes no receipt for the others.
    if (!features.includes("tandem-live") && /^(model_|assembly_|recipe_run|ribs_apply|mesh_close_holes)/.test(String(body.tool)) && body.tool !== "model_commit") return;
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
const call = async (name: string, args: Record<string, unknown> = {}) => await session.call(name, args);
const last = () => sent.at(-1)!;
const status = (reply: Record<string, unknown>) => (reply.tandemReceipt as { status?: string } | undefined)?.status;

// --- The first call after a connect is a Model call: the server asks the window what it takes first, so its snapshot
// carries the mesh, and the window applies it (it answered `missing` when the server guessed an older window).
assert.equal(bridgeFeatures(), null, "nothing has answered yet");
const seed = await call("model_build", { base: { primitive: "box", dx: 6, dy: 6, dz: 6 }, ops: [], name: "Seed" });
assert.equal(seed.ok, true, JSON.stringify(seed));
assert.equal(status(seed), "applied", JSON.stringify(seed.tandemReceipt));
assert.ok(Object.keys(last().meshes ?? {}).length > 0, "the first snapshot carries its mesh");
// A server whose list of assemblies is empty sends none: an empty list never reads as "drop the window's own".
assert.equal(last().assemblies, undefined);

// --- A. A new solid shows at once, as its kernel mesh, with its history; no commit.
assert.equal(status(await call("project_create", {})), "applied");
assert.equal(last().assemblies, undefined, "a new project with no assemblies sends no empty list");
const made = await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10, name: "Block" });
const block = String(made.object);
assert.equal(status(made), "applied", JSON.stringify(made.tandemReceipt));
const madeRow = last().plate?.find((row) => row.object === block);
assert.ok(madeRow?.meshHash, "the uncommitted solid is a row of the snapshot (it was left out before)");
const madeMesh = last().meshes?.[madeRow.meshHash!];
assert.ok(madeMesh && Buffer.from(madeMesh.positionsB64, "base64").byteLength > 36, "its mesh is the kernel's shape, not a stand-in triangle");
const madeTree = last().modelHistories?.[block]?.tree;
assert.ok(madeTree?.rootPrimitive, "its editable history rides with it");
assert.equal(madeTree.committed, madeTree.current, "the history's plate step is the step the window draws");
assert.ok(desktop.some((row) => row.id === block), "the window's plate has the part");
// plate_list gives the solid's real box, not the 1 mm stand-in at the bed's centre.
const listed = ((await call("plate_list", {})).objects as { object: string; bboxMm: { min: number[]; max: number[] } }[]).find((row) => row.object === block)!;
const size = listed.bboxMm.max.map((value, at) => Math.round((value - listed.bboxMm.min[at]!) * 100) / 100);
assert.deepEqual(size, [20, 20, 10], JSON.stringify(listed.bboxMm));

// An edit, not committed: its new shape shows, history at that step.
const applied = await call("model_apply", { object: block, op: { kind: "hole", diameterMm: 4, depth: 5, origin: [0, 0, 10], axis: [0, 0, -1] }, probe: true });
assert.equal(applied.ok, true, JSON.stringify(applied));
assert.equal(status(applied), "applied", JSON.stringify(applied.tandemReceipt));
assert.equal(last().tool, "model_apply");
const editedHash = last().plate?.find((row) => row.object === block)?.meshHash;
assert.notEqual(editedHash, madeRow.meshHash, "the edit's shape reached the window");
assert.ok(last().meshes?.[editedHash!], "with its mesh");
const editedTree = last().modelHistories?.[block]?.tree;
assert.equal(editedTree?.committed, editedTree?.current);
assert.ok((editedTree?.nodes.length ?? 0) >= 2, "with the step");
// Its commit is the same mesh: nothing new travels.
const committed = await call("model_commit", { object: block });
assert.equal(committed.ok, true, JSON.stringify(committed));
assert.equal(last().commit?.meshHash, editedHash, "the commit's mesh is the one the window already shows");
assert.equal(last().meshes, undefined, "so it is not sent again");

// --- B. Assembly edits reach the window, each with a receipt.
const retainer = String((await call("solid_new", { primitive: "cylinder", name: "Retainer", radius: 6, height: 4 })).object);
const spring = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Valve spring", wire: 1.2, diameter: 10, coils: 5, ends: "closed-ground", freeLength: 20 })).object);
const linked = await call("model_place", { object: retainer, to: block, x: 0, y: 0, z: 30, assembly: "Valve" });
assert.equal(linked.ok, true, JSON.stringify(linked));
assert.equal(status(linked), "applied", JSON.stringify(linked.tandemReceipt));
assert.equal(last().tool, "model_place");
const asm = () => (last().assemblies ?? []) as { name: string; members: { object: string; parent: string | null; joint?: { kind: string } }[]; springs?: { spring: string }[] }[];
assert.equal(asm()[0]?.members.find((row) => row.object === retainer)?.parent, block, "the link rides with the snapshot");
assert.deepEqual(last().plate?.find((row) => row.object === retainer)?.modelPose?.t, [0, 0, 30]);
const joint = await call("model_place", { object: retainer, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20 } });
assert.equal(status(joint), "applied", JSON.stringify(joint.tandemReceipt));
assert.equal(asm()[0]?.members.find((row) => row.object === retainer)?.joint?.kind, "slide");
const seated = await call("model_place", { object: spring, spring: { from: block, fromAt: [0, 0, 10], to: retainer, toAt: [0, 0, 0] } });
assert.equal(seated.ok, true, JSON.stringify(seated));
assert.equal(status(seated), "applied", JSON.stringify(seated.tandemReceipt));
assert.deepEqual(asm()[0]?.springs?.map((row) => row.spring), [spring], "the spring's seats ride with the snapshot");
const springBefore = last().plate?.find((row) => row.object === spring)?.modelPose;
const travelled = await call("model_place", { object: retainer, travel: 5 });
assert.equal(travelled.ok, true, JSON.stringify(travelled));
assert.equal(status(travelled), "applied", JSON.stringify(travelled.tandemReceipt));
assert.equal(last().plate?.find((row) => row.object === retainer)?.modelPose?.t[2], 25, "the travel moved the retainer in the snapshot");
// The spring stands on its lower seat; its length follows the retainer, which the window solves from these poses.
assert.deepEqual(last().plate?.find((row) => row.object === spring)?.modelPose, springBefore);
assert.ok(Array.isArray(travelled.springs), "the reply names the spring the travel squeezed");
// An assembly edit that leaves the assemblies as they were does not send them again.
const sameAgain = await call("model_place", { object: retainer, travel: 5 });
assert.equal(status(sameAgain), "applied");
assert.equal(last().assemblies, undefined, "unchanged assemblies stay off the message");
const unseated = await call("model_place", { object: spring, spring: { remove: true } });
assert.equal(status(unseated), "applied", JSON.stringify(unseated.tandemReceipt));
assert.equal(asm()[0]?.springs, undefined, "removing the seats reaches the window too");
const glassed = await call("model_place", { object: retainer, glass: true });
assert.equal(status(glassed), "applied", JSON.stringify(glassed.tandemReceipt));
assert.equal(last().plate?.find((row) => row.object === retainer)?.glass, true, "glass rides with the row");
assert.equal(last().plate?.find((row) => row.object === block)?.glass, false);

// --- C. A part the snapshot cannot carry: the receipt is partial and names it; session_info says so.
session.bridgeMeshBudget = 1000;
const big = await call("solid_new", { primitive: "sphere", radius: 30, name: "Dome" });
const dome = String(big.object);
const partial = big.tandemReceipt as { status: string; window: string; notMirrored: { object: string; name: string; why: string }[]; notMirroredCount: number; note: string };
assert.equal(partial.status, "partial", JSON.stringify(partial));
assert.equal(partial.window, "applied");
assert.deepEqual(partial.notMirrored, [{ object: dome, name: "Dome", why: "too-large" }]);
assert.equal(partial.notMirroredCount, 1);
assert.match(partial.note, /Dome/);
assert.ok(!last().plate?.some((row) => row.object === dome), "a new part left out is not on the window's plate");
assert.deepEqual(last().leftOut, [{ object: dome, name: "Dome", why: "too-large" }], "the window is told what did not arrive");
const said = (await call("session_info", {})).tandem as { notMirrored?: { parts: { object: string }[] } };
assert.deepEqual(said.notMirrored?.parts.map((row) => row.object), [dome]);
// Said once per version of the part: the next snapshot, with the Dome still left out and unchanged, is applied and does
// not name it again (the window toasts once); session_info keeps the standing list.
const quiet = await call("object_place", { object: block, centreX: 100, centreY: 110 });
assert.equal(status(quiet), "applied", JSON.stringify(quiet.tandemReceipt));
assert.equal(last().leftOut, undefined, "the window is not told again");
assert.deepEqual(((await call("session_info", {})).tandem as { notMirrored?: { parts: { object: string }[] } }).notMirrored?.parts.map((row) => row.object), [dome]);
// A part the window already has, edited past the bound: the window keeps the version it has, and the receipt says so.
const blockHash = last().plate?.find((row) => row.object === block)?.meshHash;
// (model_undo takes the Block back to its first shape, not committed: a mesh the window does not have.)
const grown = await call("model_undo", { object: block });
assert.equal(grown.ok, true, JSON.stringify(grown));
assert.equal(status(grown), "partial", JSON.stringify(grown.tandemReceipt));
assert.deepEqual((grown.tandemReceipt as { notMirrored: { object: string }[] }).notMirrored.map((row) => row.object), [block], "only the part newly left out is named");
assert.equal(last().plate?.find((row) => row.object === block)?.meshHash, blockHash, "the window keeps the shape it has for the part left out");
session.bridgeMeshBudget = 192 * 1024 * 1024;
const caught = await call("object_place", { object: dome, centreX: 60, centreY: 60 });
assert.equal(status(caught), "applied", "the next snapshot carries what was left out");
assert.ok(last().plate?.some((row) => row.object === dome));
assert.equal(((await call("session_info", {})).tandem as { notMirrored?: unknown }).notMirrored, undefined);

// A recipe using mesh_at_end keeps its intermediate cuts private. Only the finished Body is mirrored.
const body = String((await call("solid_new", { primitive: "box", name: "Body", dx: 10, dy: 10, dz: 2 })).object);
const beforeCut = sent.length;
session.recipeDepth += 1;
session.meshDeferNow = true;
const cut = await session.runCall("model_apply", {
  object: body, op: { kind: "boolean", op: "cut", primitive: "box", corner: [1, 1, 1.5], dx: 1, dy: 1, dz: 1 }, probe: true,
}, undefined, true);
session.meshDeferNow = false;
session.recipeDepth -= 1;
assert.equal(cut.ok, true, JSON.stringify(cut));
assert.ok(session.meshPending.has(body));
await mirror({ test: "drain" });
assert.equal(sent.length, beforeCut, "no intermediate snapshot with a missing Body");
assert.equal(await ensureMeshes(session), null);
assert.equal(status(await call("model_commit", { object: body })), "applied");
assert.ok(!session.meshPending.has(body));
assert.ok(last().plate?.find((row) => row.object === body)?.meshHash);

// --- An older window: a Model or assembly change says so at once, a plate change still applies.
features = "open tandem-context tandem-receipts";
await call("object_place", { object: block, centreX: 100, centreY: 100 });
const older = await call("model_place", { object: retainer, travel: 2 });
assert.equal(status(older), "older-app", JSON.stringify(older.tandemReceipt));
assert.match(String((older.tandemReceipt as { note: string }).note), /older/);
assert.equal(((await call("session_info", {})).tandem as { window?: string }).window, "older-app");
assert.equal(status(await call("object_place", { object: block, centreX: 90, centreY: 100 })), "applied");

await mirror({ test: "drain" });
delete process.env.LIME_MCP_BRIDGE;
delete process.env.LIME_MCP_BRIDGE_TOKEN;
await new Promise<void>((resolve, reject) => window.close((error) => (error ? reject(error) : resolve())));
console.log("tandem mirror: uncommitted parts and assembly edits reach the window, and a receipt says what did not");
