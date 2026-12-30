/**
 * The server's undo steps hold each shape once and pack the old ones (mcp/plate-keep.ts), and packing bytes lets them go
 * (src/pack-bytes.ts). Found 2026-12-25: twelve recipe runs of 260 parts filled 3.2 GB, 205 MB a run.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { encodeStl } from "../src/mesh-place.ts";
import { through } from "../src/pack-bytes.ts";
import { fakeEngine } from "./engine.ts";
import { PlateKeep, type KeptRow } from "./plate-keep.ts";
import { Session } from "./session.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
const hex = (value: Uint8Array | Float32Array) => Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("hex");
const packed = (row: KeptRow, field: keyof KeptRow) => Object.getOwnPropertyDescriptor(row, field)?.get !== undefined;

/** A part as a step holds it, its buffers its own. */
function part(lift: number, solid = 40_000): KeptRow {
  const source = new Float32Array(9 * 300);
  for (let i = 0; i < source.length; i += 1) source[i] = Math.fround((i % 97) * 0.5 + lift);
  return { source, bytes: new Uint8Array(encodeStl(source, "part.stl")), brep: new Uint8Array(solid).map((_, i) => (i * 7 + lift) & 255) };
}
const text = (row: KeptRow) => [hex(row.bytes), hex(row.source), row.brep ? hex(row.brep) : ""];

// --- Equal contents are one buffer, the plate's own; nothing is packed while it is little.
{
  const plate = [part(1), part(2)];
  const steps = Array.from({ length: 10 }, () => ({ objects: [part(1), part(2)] }));
  const want = steps.map((step) => step.objects.map(text));
  await new PlateKeep(() => plate, () => steps).tidy();
  for (const step of steps) step.objects.forEach((row, n) => assert.ok(row.bytes === plate[n]!.bytes && row.source === plate[n]!.source && row.brep === plate[n]!.brep, "one buffer for one shape"));
  assert.deepEqual(steps.map((step) => step.objects.map(text)), want);
}

// --- Old shapes over the limit are packed, the oldest first, and read as they were; the plate's own never are.
{
  const plate = [part(9)];
  const steps = Array.from({ length: 6 }, (_, n) => ({ objects: [part(n + 1), part(9)] }));
  // A part with triangles that are not its file's (a STEP), and one with no solid.
  steps[1]!.objects.push({ ...part(20), bytes: new Uint8Array([1, 2, 3, 4]) });
  steps[2]!.objects.push({ source: part(21).source, bytes: part(21).bytes });
  const want = steps.map((step) => step.objects.map(text));
  const half = new PlateKeep(() => plate, () => steps, 250_000);
  await half.tidy();
  assert.ok(packed(steps[0]!.objects[0]!, "brep") && packed(steps[0]!.objects[0]!, "source") && !packed(steps[5]!.objects[0]!, "brep"), "the oldest first, the newest left for the next undo");
  await new PlateKeep(() => plate, () => steps, 0).tidy();
  for (const step of steps) {
    assert.ok(packed(step.objects[0]!, "bytes") && packed(step.objects[0]!, "source") && packed(step.objects[0]!, "brep"));
    assert.ok(!packed(step.objects[1]!, "bytes") && step.objects[1]!.bytes === plate[0]!.bytes, "what the plate shows stays");
  }
  assert.deepEqual(steps.map((step) => step.objects.map(text)), want, "every shape as it was");
  assert.deepEqual(text({ ...steps[1]!.objects[2]! }), want[1]![2], "a copy of a row has the buffers themselves");
}

// --- In a session: undo and redo through packed steps give each plate back.
{
  process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-keep-"));
  const session = new Session(fakeEngine());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = (await session.call(name, args)) as Record<string, unknown>;
    assert.equal(reply.ok, true, `${name}: ${JSON.stringify(reply).slice(0, 300)}`);
    return reply;
  };
  const look = () => session.objects.map((obj) => [obj.id, obj.offset.x, hex(obj.bytes), hex(obj.source)]);
  const states: unknown[] = [];
  for (let n = 0; n < 4; n += 1) {
    const made = await call("solid_new", { primitive: "box", name: `Box ${n}`, dx: 10 + n, dy: 10, dz: 10 });
    await call("model_commit", { object: made.object });
    await call("object_place", { object: made.object, centreX: 20 + n * 30, centreY: 50 });
    states.push(look());
  }
  await new PlateKeep(() => [], () => [...session.undoStack, ...session.redoStack], 0).tidy();
  assert.ok(session.undoStack.some((snap) => snap.objects.some((row) => packed(row, "bytes") || row.bytes.byteLength === 0)));
  let steps = 0;
  while (session.undoStack.length) {
    await call("plate_undo");
    steps += 1;
  }
  for (let n = 0; n < steps; n += 1) await call("plate_redo");
  assert.deepEqual(look(), states[3], "all the way down and up again");

  // What a part says of itself, where it lies and what was painted on it: a step back gives each one back.
  const part = session.objects[0]!;
  const said = { sheet: true, glass: true, glow: 40, color: "#336699", dontPrint: true, material: "steel", pivot: [1, 2, 3], chain: { parent: "obj_2", offset: [4, 5, 6], turn: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, jointLimits: { x: [-10, 20] } };
  const paint = { kind: "block", p: [1, 2, 3], n: [0, 0, 1], r: 4 };
  Object.assign(part, structuredClone(said), { supportPaint: [structuredClone(paint)], objectSettings: { walls: 5 } });
  const lying = () => JSON.stringify([Object.fromEntries(Object.keys(said).map((key) => [key, part[key as keyof typeof part]])), part.orient, part.offset, part.modelPose, part.supportPaint, part.objectSettings]);
  const full = lying();
  session.remember("Marks");
  {
    for (const key of Object.keys(said)) delete part[key as keyof typeof part];
    Object.assign(part, { orient: [0, -1, 0, 1, 0, 0, 0, 0, 1], offset: { x: 1, y: 2 }, supportPaint: [], objectSettings: {} });
  }
  assert.notEqual(lying(), full);
  await call("plate_undo");
  assert.equal(lying(), full, "undo");
  await call("plate_redo");
  assert.notEqual(lying(), full, "redo");
}

// --- Packing lets the bytes go: an autosave that kept them grew the server by the project at every save.
{
  const data = new Uint8Array(6 * 1024 * 1024).map((_, i) => (i * 31) & 255);
  const zipped = await through(data, new CompressionStream("gzip"));
  assert.equal(hex(await through(zipped, new DecompressionStream("gzip"))), hex(data));
  gc();
  const before = process.memoryUsage().arrayBuffers;
  for (let n = 0; n < 12; n += 1) await through(data, new CompressionStream("gzip"));
  for (let n = 0; n < 4; n += 1) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const kept = (process.memoryUsage().arrayBuffers - before) / 1048576;
  assert.ok(kept < 20, `twelve packings of 6 MB kept ${kept.toFixed(0)} MB`);
}

console.log("plate-keep: ok");
process.exit(0);
