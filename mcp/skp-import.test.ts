/**
 * SketchUp files over MCP (docs/plan-skp-import.md, milestone 3): `mesh_import {path: "x.skp"}` through the in-process
 * engine, and what reaches a window over the Tandem bridge.
 *
 * - The guide: guide {tool:"mesh_import"} and guide {topic:"import"} name SketchUp files, the fields, the reply and the
 *   refusals; guide {query:"sketchup"} finds them.
 * - The parts, names, Don't print flags, counts and note are the window's: the same engine job the window runs
 *   (`skpStart`/`skpPoll`), each part's STL byte for byte, the note `skpNote` writes for the window, with mesh_close_holes
 *   in place of the panel's button.
 * - pieces:false, hiddenTags:true, a name already on the plate, plate_undo taking every part back in one step.
 * - Refusals that change nothing: too-many-triangles with its numbers, no-faces, unreadable, the wrong option for the
 *   file, and a read cancelled after it became a job.
 * - A stand-in window on the bridge gets every part, named, with its Don't print flag; app_open takes a .skp.
 *
 * The engine parts need the release or debug in-process engine; without one they say so and stop, unless
 * LIME_SKP_ENGINE_REQUIRED=1 (CI's MCP job), which fails instead. Nothing here reads or writes the owner's workspace,
 * plugin library or open window: the workspace and plugins are temporary folders, and LIME_MCP_BRIDGE_FILE names a
 * file that does not exist.
 */
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { create } from "openskp";

import { base64ToBytes } from "../src/base64.ts";
import { bridgeDontPrint, mirrorPlate, type BridgeMessage, type BridgeSeen, type MirrorObject } from "../src/bridge.ts";
import { skpNote, type SkpImportReply } from "../src/skp-note.ts";
import { mirror } from "./bridge-client.ts";
import { engineCandidates, fakeEngine, loadEngineWorker, type Engine } from "./engine.ts";
import { Session } from "./session.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-skp-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-mcp-skp-plugins-"));
// Never the owner's open window: no bridge until the stand-in below, and no token file to find one with.
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-bridge-here.json");
delete process.env.LIME_MCP_BRIDGE;
delete process.env.LIME_MCP_BRIDGE_TOKEN;

type Reply = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const fixture = (name: string) => fileURLToPath(new URL(`../crates/lime-slice-core/tests/fixtures/skp/${name}`, import.meta.url));
const caller = (session: Session) => (name: string, args: unknown = {}) => session.call(name, args) as Promise<Reply>;

// --- The guide, on the stand-in engine.
{
  const call = caller(new Session(fakeEngine()));
  const tool = await call("guide", { tool: "mesh_import" });
  const text = JSON.stringify(tool);
  for (const word of [".skp", "SketchUp file", "hiddenTags", "pieces", "too-many-triangles", "no-faces", "unreadable", "cancelled", "leftOut", "placedTriangles", "dontPrint", "mesh_close_holes", "plate_undo", "slice_wait", "chair_and_table.skp"]) {
    assert.ok(text.includes(word), `guide {tool:"mesh_import"} names ${word}: ${text.slice(0, 400)}`);
  }
  const found = ((await call("guide", { query: "sketchup" })).found as string[]).join("\n");
  assert.ok(found.includes("-> guide {tool:\"mesh_import\"}"), `guide {query:"sketchup"} finds mesh_import: ${found}`);
  assert.ok(found.includes("-> guide {topic:\"import\"}"), `and the import guide: ${found}`);
  const topic = await call("guide", { topic: "import" });
  assert.equal(topic.ok, true, JSON.stringify(topic));
  assert.match(String(topic.text), /SketchUp files\. mesh_import \{path: "x\.skp"\} adds each top-level group or component as its own part/);
  assert.match(String(topic.text), /Over 5,368,707 placed triangles the file is refused\./);

  // A SketchUp option on another file, refused before any read; an engine without the reader says so.
  const stl = fileURLToPath(new URL("../samples/calibration_cube_20mm.stl", import.meta.url));
  const tagged = await call("mesh_import", { path: stl, hiddenTags: true });
  assert.equal(tagged.code, "bad-argument", JSON.stringify(tagged));
  assert.equal((await call("plate_list")).objects.length, 0, "a refusal adds nothing");
  await assert.rejects(call("mesh_import", { path: fixture("parts_vff.skp") }), /Rebuild the in-process engine/);
}

const root = fileURLToPath(new URL("..", import.meta.url));
if (!engineCandidates(root).some((path) => existsSync(path))) {
  if (process.env.LIME_SKP_ENGINE_REQUIRED === "1") throw new Error("LIME_SKP_ENGINE_REQUIRED=1, and the in-process engine is not built.");
  console.log("skp-import: the in-process engine is not built here; the SketchUp reads were not run");
  process.exit(0);
}

const engine: Engine = loadEngineWorker(root);

/** The engine's own read, as the window gets it. */
async function engineRead(path: string, extra: Record<string, unknown> = {}): Promise<SkpImportReply> {
  const { readFileSync } = await import("node:fs");
  const name = path.split(/[\\/]/).pop()!;
  const started = JSON.parse(await engine.skpStart!(JSON.stringify({ filename: name, ...extra }), new Uint8Array(readFileSync(path)))) as { id: number };
  for (;;) {
    const reply = JSON.parse(await engine.skpPoll!(String(started.id))) as { state: string; import?: SkpImportReply };
    if (reply.state === "done") return reply.import!;
    assert.equal(reply.state, "running", JSON.stringify(reply));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// --- The parts file: the window's parts, names, flags and counts, each part's STL byte for byte.
{
  const session = new Session(engine);
  const call = caller(session);
  const path = fixture("parts_vff.skp");
  const read = await engineRead(path);
  const got = await call("mesh_import", { path });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.file, "parts_vff.skp");
  assert.deepEqual(got.objects.map((row: Reply) => row.name).sort(), ["Cube blue", "Cube mirrored", "Cube plain", "Open box", "Red box", "Reversed box"]);
  assert.deepEqual(got.objects.map((row: Reply) => row.name), read.parts.map((part) => part.name), "in the engine's order");
  assert.equal(got.object, got.objects[0].object, "the handle is the first part");
  for (const [at, row] of (got.objects as Reply[]).entries()) {
    const part = read.parts[at]!;
    assert.equal(row.triangles, part.triangles, row.name);
    assert.equal(row.openEdges, part.openEdges, row.name);
    assert.equal(row.dontPrint === true, part.enclosesNothing, row.name);
    const obj = session.find(row.object)!;
    assert.equal(obj.fileName, `${part.name}.stl`);
    assert.deepEqual(Buffer.from(obj.bytes), Buffer.from(base64ToBytes(part.stlB64)!), `${row.name}: the window's STL`);
  }
  const cube = (got.objects as Reply[]).find((row) => row.name === "Cube plain")!;
  for (const axis of [0, 1, 2]) assert.ok(Math.abs(cube.bboxMm.max[axis] - cube.bboxMm.min[axis] - 20) < 1e-3, `a 20 mm cube is 20 mm: ${JSON.stringify(cube.bboxMm)}`);
  assert.equal((got.objects as Reply[]).find((row) => row.name === "Open box")!.openEdges, 4);
  assert.equal((got.objects as Reply[]).find((row) => row.name === "Reversed box")!.turnedFaces, 1);
  assert.equal(got.turnedFaces, 1);
  assert.deepEqual(got.leftOut, { hidden: 1, hiddenTags: 1, looseLines: 1, backSides: read.leftOut.backSides, images: 0, textures: 0 });
  assert.deepEqual(got.materials, ["Blue", "Red"]);
  assert.equal(got.partsInFile, 6);
  assert.equal(got.joined, false);
  assert.equal(got.placedTriangles, 70);
  assert.deepEqual(got.dontPrint, []);
  // The note is the window's, pointing at mesh_close_holes instead of the panel.
  const rows = (got.objects as Reply[]).map((row) => ({ name: row.name, triangles: row.triangles, openEdges: row.openEdges, turnedFaces: row.turnedFaces ?? 0, unturnablePieces: row.unturnablePieces ?? 0, dontPrint: row.dontPrint === true }));
  assert.equal(got.note, skpNote("parts_vff.skp", read, rows, "mcp").text);
  const asWindow = String(got.note).replace("mesh_close_holes {object} closes them.", "Close holes is in each part's panel.").replace("mesh_close_holes closes them.", "Close holes is in its panel.");
  assert.equal(asWindow, skpNote("parts_vff.skp", read, rows).text);
  assert.match(got.note, /1 of 6 parts has open edges: Open box \(4\)\. mesh_close_holes \{object\} closes them\./);

  // The parts stand clear of each other on the plate, as the window's Add to plate lays them out.
  const listed = (await call("plate_list")).objects as Reply[];
  assert.equal(listed.length, 6);
  for (const [i, a] of listed.entries()) {
    for (const b of listed.slice(i + 1)) {
      const apart = a.bboxMm.max[0] <= b.bboxMm.min[0] + 1e-6 || b.bboxMm.max[0] <= a.bboxMm.min[0] + 1e-6 || a.bboxMm.max[1] <= b.bboxMm.min[1] + 1e-6 || b.bboxMm.max[1] <= a.bboxMm.min[1] + 1e-6;
      assert.ok(apart, `${a.name} and ${b.name} overlap`);
    }
  }

  // The same file again: names already on the plate take the next number; one plate_undo takes the whole add back.
  const again = await call("mesh_import", { path });
  assert.ok(again.objects.some((row: Reply) => row.name === "Cube plain 2"), JSON.stringify(again.objects.map((row: Reply) => row.name)));
  const undone = await call("plate_undo");
  assert.equal(undone.label, "Add SketchUp file");
  assert.equal((await call("plate_list")).objects.length, 6, "one step took all six back");
  assert.equal((await call("plate_undo")).ok, true);
  assert.equal((await call("plate_list")).objects.length, 0);

  // hiddenTags brings the tagged cube in; pieces:false gives one object.
  const tagged = await call("mesh_import", { path, hiddenTags: true });
  assert.equal(tagged.objects.length, 7);
  assert.ok(tagged.objects.some((row: Reply) => row.name === "Cube tagged"));
  assert.equal(tagged.leftOut.hiddenTags, 0);
  const whole = await call("mesh_import", { path: fixture("nested.skp"), pieces: false });
  assert.equal(whole.objects.length, 1, JSON.stringify(whole));
  assert.equal(whole.joined, true);
  assert.equal(whole.objects[0].name, "nested");
  assert.equal(whole.objects[0].triangles, 84);
  const step = await call("mesh_import", { path, stepToleranceMm: 0.05 });
  assert.equal(step.code, "bad-argument", JSON.stringify(step));
}

// --- A part that encloses nothing comes in set to Don't print, and says so.
{
  const call = caller(new Session(engine));
  const flat = await call("mesh_import", { path: fixture("flat_plan.skp") });
  assert.deepEqual(flat.dontPrint, ["Floor plan"]);
  assert.equal(flat.objects[0].dontPrint, true);
  assert.match(flat.note, /Floor plan encloses nothing, so it is set to Don't print\./);
  const chair = await call("mesh_import", { path: fixture("chair_and_table.skp") });
  assert.deepEqual(chair.objects.map((row: Reply) => [row.name, row.triangles, row.dontPrint === true]), [["Chair", 72, false], ["Rug", 2, true], ["Table", 60, false]]);
  assert.equal(((await call("plate_list")).objects as Reply[]).find((row) => row.name === "Rug")!.dontPrint, true);
}

// --- Refusals change nothing.
{
  const session = new Session(engine);
  const call = caller(session);
  const write = (name: string, bytes: Uint8Array) => {
    const path = join(workspace, name);
    writeFileSync(path, bytes);
    return path;
  };
  const inch = 1 / 25.4;
  const square = (z: number): [number, number, number][] => [[0, 0, z], [20 * inch, 0, z], [20 * inch, 20 * inch, z], [0, 20 * inch, z]];

  // 22 levels of components, each placing the one below twice: a small file that places 2^23 triangles.
  const chain = create();
  let below = chain.addComponentDefinition("Level 0", (def) => def.addFace(square(0)));
  for (let level = 1; level <= 22; level += 1) {
    const inner = below;
    below = chain.addComponentDefinition(`Level ${level}`, (def) => {
      def.addInstance(inner, { translation: [0, 0, 0] });
      def.addInstance(inner, { translation: [0, 0, inch] });
    });
  }
  chain.addInstance(below, { translation: [0, 0, 0] });
  const started = Date.now();
  const bomb = await call("mesh_import", { path: write("chain.skp", chain.toBytes()) });
  assert.equal(bomb.code, "too-many-triangles", JSON.stringify(bomb));
  assert.equal(bomb.placed, 8_388_608);
  assert.equal(bomb.limit, 5_368_707);
  assert.equal(bomb.reason, "chain.skp places 8,388,608 triangles; 5,368,707 is the most. Hide tags in SketchUp, or export the parts you want to print.");
  console.log(`skp-import: the nesting bomb refused in ${Date.now() - started} ms`);

  const lines = create();
  lines.addPolyline([[0, 0, 0], [100 * inch, 0, 0]]);
  const none = await call("mesh_import", { path: write("lines.skp", lines.toBytes()) });
  assert.equal(none.code, "no-faces", JSON.stringify(none));
  assert.equal(none.looseLines, 1);

  const garbage = await call("mesh_import", { path: write("garbage.skp", new TextEncoder().encode("not a sketchup file at all")) });
  assert.equal(garbage.code, "unreadable", JSON.stringify(garbage));
  assert.match(garbage.reason, /SketchUp file could not be read/);

  assert.equal((await call("plate_list")).objects.length, 0, "no refusal added anything");
  assert.equal((await call("plate_undo")).code, "nothing-to-undo", "nor took a plate step");

  // A long read becomes a job (as every long mesh_import does); slice_cancel stops it and nothing lands.
  const grid = create();
  const tile = grid.addComponentDefinition("Grid", (def) => {
    for (let i = 0; i < 100; i += 1) {
      for (let j = 0; j < 100; j += 1) def.addFace([[i * inch, j * inch, 0], [(i + 0.9) * inch, j * inch, 0], [(i + 0.9) * inch, (j + 0.9) * inch, 0], [i * inch, (j + 0.9) * inch, 0]]);
    }
  });
  grid.addGroup((group) => {
    for (let k = 0; k < 30; k += 1) group.addInstance(tile, { translation: [0, 0, k * inch] });
  }, { name: "Stack" });
  const big = write("stack.skp", grid.toBytes());
  const reply = process.env.LIME_MCP_REPLY_S;
  process.env.LIME_MCP_REPLY_S = "0.005";
  const detached = await call("mesh_import", { path: big });
  if (reply === undefined) delete process.env.LIME_MCP_REPLY_S;
  else process.env.LIME_MCP_REPLY_S = reply;
  assert.equal(detached.status, "running", JSON.stringify(detached));
  // slice_cancel waits a moment for the job: it answers with its end, or that it is stopping.
  let ended = await call("slice_cancel", { job: detached.job });
  while (ended.status === "running" || ended.status === "cancelling") ended = await call("slice_wait", { job: detached.job });
  assert.equal(ended.code, "cancelled", JSON.stringify(ended).slice(0, 600));
  assert.equal(ended.reason, "Reading the SketchUp file was cancelled. Nothing was added.");
  assert.equal((await call("plate_list")).objects.length, 0, "a cancelled read lands nothing");
}

// --- A window on the bridge gets the parts as STL objects, named, with Don't print; app_open takes a .skp.
{
  const sent: BridgeMessage[] = [];
  let desktop: MirrorObject<null>[] = [];
  let seen: BridgeSeen = { session: "", seq: 0 };
  let owned = new Set<string>();
  const receipts: Record<string, unknown>[] = [];
  const window: Server = createServer((request, response) => {
    response.setHeader("x-lime-bridge-instance", "skp-window");
    response.setHeader("x-lime-bridge-features", "open tandem-context tandem-receipts tandem-live");
    if (request.headers.authorization !== "Bearer skp-token") {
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
      response.writeHead(204).end();
      if (typeof body.seq !== "number") return;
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
  process.env.LIME_MCP_BRIDGE_TOKEN = "skp-token";

  const session = new Session(engine);
  const call = caller(session);
  const got = await call("mesh_import", { path: fixture("chair_and_table.skp") });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal((got.tandemReceipt as Reply | undefined)?.status, "applied", JSON.stringify(got.tandemReceipt));
  assert.deepEqual(desktop.map((row) => row.name), ["Chair", "Rug", "Table"]);
  // Don't print travels on each row; the window takes a new part's own switch (\`bridgeDontPrint\`).
  const last = sent.at(-1)!;
  const switches = bridgeDontPrint(last, [], null);
  assert.deepEqual(desktop.map((row) => switches.get(row.id) === true), [false, true, false], JSON.stringify(last.plate?.map((row) => [row.name, row.dontPrint])));
  for (const row of desktop) {
    const obj = session.find(row.id)!;
    assert.equal(row.mesh?.fileName, `${row.name}.stl`);
    assert.deepEqual(Buffer.from(row.mesh!.bytes), Buffer.from(obj.bytes), `${row.name}: the window gets the part's STL`);
  }
  assert.equal(last.tool, "mesh_import");

  // app_open sends a SketchUp file in the workspace to the window, which reads it the same way (milestone 2).
  const opened: string[] = [];
  session.appOpener = { viaBridge: async (path) => { opened.push(path); return { opened: true }; }, installed: () => null, launch: async () => undefined };
  const copy = join(workspace, "chair_and_table.skp");
  const { copyFileSync } = await import("node:fs");
  copyFileSync(fixture("chair_and_table.skp"), copy);
  const app = await call("app_open", { path: copy });
  assert.equal(app.opened, "bridge", JSON.stringify(app));
  assert.ok(opened[0]?.endsWith("chair_and_table.skp"));
  await mirror({ test: "drain" });
  delete process.env.LIME_MCP_BRIDGE;
  delete process.env.LIME_MCP_BRIDGE_TOKEN;
  window.closeAllConnections();
  await new Promise<void>((resolve, reject) => window.close((error) => (error ? reject(error) : resolve())));
  // Let the closed sockets finish closing: Node on Windows aborts (exit 127, a libuv assertion) when process.exit
  // meets a socket still closing.
  await new Promise((resolve) => setTimeout(resolve, 200));
}

console.log("skp-import: all checks passed");
process.exit(0);
