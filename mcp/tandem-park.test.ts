/**
 * New MCP parts and the person's parts on the window's plate (found 2026-12-02 on 7.10.1: with the owner's two boxes on
 * the plate, MCP's solid_new parts arrived on the bed's centre, on top of them, and Prepare listed "Box 1 overlaps MCP
 * post"). MCP's session does not know the person's parts, so it places its new parts as if the plate were empty; the
 * window puts one that lands on the person's parts where its own Add would, and its receipt says where (`parked`).
 * Here, against a stand-in window that lays out as the window does (`bridgeParkNew`, `bridgeWithPlaces`):
 * - the session takes the window's place for each parked part, so plate_list and the next snapshot agree with it;
 * - a part MCP then places itself (object_place) keeps MCP's place, and the window takes it;
 * - a place the window chose for a part MCP has moved since is not taken.
 */
import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { mirror } from "./bridge-client.ts";
import { bridgeParkNew, bridgePlateKey, bridgeWithPlaces, mirrorPlate, type BridgeMessage, type BridgeParked, type BridgeSeen, type MirrorObject } from "../src/bridge.ts";
import { placeObject, type PlateObject } from "../src/plate.ts";
import { ID_MATRIX, type Mat3 } from "../src/mesh-place.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-tandem-park-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-tandem-park-plugins-"));
delete process.env.LIME_MCP_BRIDGE_FILE;

const BED = 220;
/** A closed 30 mm box's corners as triangles: enough for its bounds. */
const box30 = new Float32Array([0, 0, 0, 30, 0, 0, 30, 30, 0, 0, 0, 30, 30, 30, 30, 0, 30, 30]);
const person = (id: string, x: number): MirrorObject<null> => ({ id, name: id === "p1" ? "Box 1" : "Box 2", scalePercent: 100, centered: false, offset: { x, y: 95, z: 0 }, orient: [...ID_MATRIX] as Mat3, meshHash: `own-${id}`, extra: null });

const receipts: Record<string, unknown>[] = [];
const sent: BridgeMessage[] = [];
/** The stand-in window: the person's two boxes on the centre of the bed, and what MCP mirrored. */
let desktop: MirrorObject<null>[] = [person("p1", 80), person("p2", 112)];
const sources = new Map<string, Float32Array>([["p1", box30], ["p2", box30]]);
let seen: BridgeSeen = { session: "", seq: 0 };
let owned = new Set<string>();
const parked = new Map<string, { from: string; offset: BridgeParked }>();

const bounds = (row: { id: string; orient: Mat3; scalePercent: number; centered: boolean; offset: { x: number; y: number; z: number } }) =>
  placeObject({ sourcePos: sources.get(row.id)!, orient: row.orient, partScale: row.scalePercent / 100, centered: row.centered, offset: row.offset } as PlateObject, BED, BED).bounds;

const window: Server = createServer((request, response) => {
  response.setHeader("x-lime-bridge-instance", "test-window");
  response.setHeader("x-lime-bridge-features", "open tandem-context tandem-receipts tandem-live tandem-park");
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
    const raw = JSON.parse(Buffer.concat(chunks).toString()) as BridgeMessage;
    response.writeHead(204).end();
    if (raw.activity || typeof raw.seq !== "number") return;
    sent.push(raw);
    // As src/app/bridge-mount.ts: the window's places for parts it parked, while MCP still sends where it parked them from.
    const keep = new Map<string, BridgeParked>();
    for (const row of raw.plate ?? []) {
      const entry = parked.get(row.object);
      if (entry && bridgePlateKey(row) === entry.from) keep.set(row.object, entry.offset);
    }
    const result = mirrorPlate(desktop, bridgeWithPlaces(raw, keep), seen, owned);
    if (!result.applied) return;
    for (const row of result.plate) if (row.mesh) sources.set(row.id, row.mesh.source);
    const fresh = new Set(result.plate.filter((row) => !desktop.some((old) => old.id === row.id) && result.owned.has(row.id)).map((row) => row.id));
    const theirs = new Set(result.plate.filter((row) => !result.owned.has(row.id)).map((row) => row.id));
    const parts = result.plate.map((row) => ({ id: row.id, sourcePos: sources.get(row.id)!, orient: row.orient, partScale: row.scalePercent / 100, centered: row.centered, offset: row.offset }));
    const fresher = bridgeParkNew(parts, fresh, theirs, BED, BED);
    desktop = result.plate.map((row) => {
      const offset = fresher.get(row.id);
      return { ...row, ...(offset ? { centered: false, offset: { ...offset } } : {}), extra: null, mesh: undefined };
    });
    for (const id of [...parked.keys()]) if (!keep.has(id)) parked.delete(id);
    for (const [id, offset] of fresher) parked.set(id, { from: bridgePlateKey(raw.plate!.find((row) => row.object === id)!), offset });
    owned = result.owned;
    seen = result.seen;
    const named = [...fresher].map(([id, offset]) => ({ object: id, name: result.plate.find((row) => row.id === id)!.name, offset }));
    receipts.push({ session: raw.session, seq: raw.seq, outcome: "applied", ...(named.length ? { parked: named } : {}) });
  });
});
await new Promise<void>((resolve) => window.listen(0, "127.0.0.1", resolve));
const address = window.address();
if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
process.env.LIME_MCP_BRIDGE = `http://127.0.0.1:${address.port}/`;
process.env.LIME_MCP_BRIDGE_TOKEN = "test-token";

const session = new Session(fakeEngine());
const call = async (name: string, args: Record<string, unknown> = {}) => await session.call(name, args);
const receiptOf = (reply: Record<string, unknown>) => reply.tandemReceipt as { status?: string; parked?: { object: string; name: string; offset: BridgeParked }[]; note?: string } | undefined;
const listed = async () => ((await call("plate_list", {})).objects as { object: string; bboxMm: { min: number[]; max: number[] } }[]);
const overlap = (a: { min: number[]; max: number[] }, b: { min: number[]; max: number[] }) => Math.min(a.max[0]!, b.max[0]!) - Math.max(a.min[0]!, b.min[0]!) > 0.05 && Math.min(a.max[1]!, b.max[1]!) - Math.max(a.min[1]!, b.min[1]!) > 0.05;
const near = (a: readonly number[], b: readonly number[]) => a.every((value, at) => Math.abs(value - b[at]!) < 1e-3);
const theirBoxes = () => desktop.filter((row) => row.id === "p1" || row.id === "p2").map(bounds);
const personBefore = theirBoxes();

// --- MCP's post and arm: each dropped on the centre by solid_new, on the person's boxes. The window parks both.
const post = await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 40, name: "MCP post" });
assert.equal(post.ok, true, JSON.stringify(post));
const postId = String(post.object);
assert.equal(receiptOf(post)?.status, "applied", JSON.stringify(post.tandemReceipt));
assert.deepEqual(receiptOf(post)?.parked?.map((row) => row.object), [postId], JSON.stringify(post.tandemReceipt));
assert.match(String(receiptOf(post)?.note), /MCP post on free plate space/);
const arm = await call("solid_new", { primitive: "box", dx: 40, dy: 10, dz: 10, name: "MCP arm" });
const armId = String(arm.object);
assert.deepEqual(receiptOf(arm)?.parked?.map((row) => row.object), [armId], JSON.stringify(arm.tandemReceipt));

// In the window: no MCP part on a box of the person's, nor on each other; the person's boxes did not move.
const shown = new Map(desktop.map((row) => [row.id, bounds(row)]));
for (const id of [postId, armId]) for (const theirs of theirBoxes()) assert.ok(!overlap(shown.get(id)!, theirs), `${id} is clear of the person's parts`);
assert.ok(!overlap(shown.get(postId)!, shown.get(armId)!), "MCP's parts are clear of each other");
assert.deepEqual(theirBoxes(), personBefore, "the person's parts stay where they were");

// MCP's plate_list has the places the window settled on, and the next snapshot sends them: both sides agree.
const mine = await listed();
for (const id of [postId, armId]) {
  const row = mine.find((item) => item.object === id)!;
  assert.ok(near(row.bboxMm.min.slice(0, 2), shown.get(id)!.min.slice(0, 2)) && near(row.bboxMm.max.slice(0, 2), shown.get(id)!.max.slice(0, 2)), `${id}: ${JSON.stringify(row.bboxMm)} vs ${JSON.stringify(shown.get(id))}`);
}
const third = await call("model_place", { object: armId, glass: true });
assert.equal(receiptOf(third)?.status, "applied", JSON.stringify(third.tandemReceipt));
assert.equal(receiptOf(third)?.parked, undefined, "a part the window has is never parked again");
for (const id of [postId, armId]) {
  const row = sent.at(-1)!.plate!.find((item) => item.object === id)!;
  assert.equal(row.centered, false);
  assert.ok(near([row.offset.x, row.offset.y], [desktop.find((item) => item.id === id)!.offset.x, desktop.find((item) => item.id === id)!.offset.y]), `${id} is sent at the window's place`);
}
assert.equal(parked.size, 0, "the window has nothing of its own left to keep: MCP sends its places");

// --- A part MCP places itself keeps MCP's place, on the person's boxes too: object_place is MCP's explicit choice.
const placed = await call("object_place", { object: postId, centreX: 110, centreY: 110 });
assert.equal(placed.ok, true, JSON.stringify(placed));
assert.equal(receiptOf(placed)?.parked, undefined);
const atCentre = bounds(desktop.find((row) => row.id === postId)!);
assert.ok(near([(atCentre.min[0]! + atCentre.max[0]!) / 2, (atCentre.min[1]! + atCentre.max[1]!) / 2], [110, 110]), JSON.stringify(atCentre));
const placedRow = (await listed()).find((row) => row.object === postId)!;
assert.ok(near([(placedRow.bboxMm.min[0]! + placedRow.bboxMm.max[0]!) / 2, (placedRow.bboxMm.min[1]! + placedRow.bboxMm.max[1]!) / 2], [110, 110]));

// --- A place the window chose for a part MCP moved since that snapshot is not taken: MCP's later move stands.
const stale = session.tandemParked(session.bridgePlateSeq - 1, [{ object: postId, name: "MCP post", offset: { x: 1, y: 2, z: 0 } }]);
assert.deepEqual(stale, []);
assert.deepEqual(session.tandemParked(9999, [{ object: postId, name: "MCP post", offset: { x: 1, y: 2, z: 0 } }]), [], "an unknown snapshot takes nothing");

await mirror({ test: "drain" });
delete process.env.LIME_MCP_BRIDGE;
delete process.env.LIME_MCP_BRIDGE_TOKEN;
await new Promise<void>((resolve, reject) => window.close((error) => (error ? reject(error) : resolve())));
console.log("tandem park: MCP's new parts take the window's free plate space, both sides agree, and MCP's own moves stand");
