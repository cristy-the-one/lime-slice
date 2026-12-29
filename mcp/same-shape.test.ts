/**
 * Two parts of one shape at two heights (found 2026-12-25 in a pagoda: the windows of the fourth storey were written inside
 * the third). A plate mesh is stored lowered onto Z = 0, with how far beside it, so such parts have the same bytes. Told
 * apart by the bytes alone they became one part of an export, drawn where the first one is, and one mesh of the live
 * mirror. Every mesh format is read back from its file; STEP and the kernel's own meshes are in pose-export.test.ts.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { mirrorPlate, type BridgeMessage, type MirrorObject } from "../src/bridge.ts";
import { box, stl } from "../src/take-apart-shapes.ts";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { type Reply } from "./test-kit.ts";

const workspace = (process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-same-shape-")));
const session = new Session(fakeEngine());
const call = async (name: string, args: Reply = {}) => (await session.call(name, args)) as Reply;

/** The part as an import leaves it: its mesh on Z = 0, `seatMm` lower than its file has it. */
async function part(name: string, positions: Float32Array, seatMm: number): Promise<string> {
  writeFileSync(join(workspace, `${name}.stl`), stl(positions));
  const id = String((await call("mesh_import", { path: `${name}.stl` })).object);
  const made = session.find(id)!;
  made.name = name;
  made.seatMm = seatMm;
  made.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  return id;
}
const window = () => box([0, 0, 0], [10, 5, 4]);
const base = await part("Base", box([-20, -20, 0], [20, 20, 2]), 0);
const low = await part("Low", window(), 10);
const high = await part("High", window(), 30);
// A second one like High, moved aside: these two are one shape in one place of their own frame, and stay one part.
const twin = await part("Twin", window(), 30);
for (const id of [low, high, twin]) assert.equal((await call("model_place", { object: id, to: base, x: id === twin ? 12 : 0 })).ok, true);

/** The z ranges of 4 mm tall boxes in a list of heights. */
const stlHeights = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), z = new Set<number>();
  for (let t = 0; t < view.getUint32(80, true); t += 1) for (let k = 0; k < 3; k += 1) z.add(Math.round(view.getFloat32(84 + t * 50 + 12 + k * 12 + 8, true) * 100) / 100);
  return [...z].sort((a, b) => a - b);
};
const heights = [0, 2, 10, 14, 30, 34];
for (const scope of ["assembly", "plate-assembled"]) {
  const write = async (format: string, extra: Reply = {}) => {
    const reply = await call("export", { scope, format, name: `${scope}-${format}`, ...(scope === "assembly" ? { object: base } : {}), ...extra });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.distinctParts, 3, `${scope} ${format}: Base, Low and High are three parts, and Twin is High again`);
    return readFileSync(String(reply.path));
  };
  assert.deepEqual(stlHeights(await write("stl")), heights, `${scope} stl`);
  const each = unzipSync(await write("stl", { stl: "each" }));
  assert.deepEqual(stlHeights(each[Object.keys(each).find((name) => name.includes("High"))!]!), [30, 34], `${scope} stl each`);
  const obj = strFromU8(await write("obj"));
  assert.deepEqual([...new Set(obj.split("\n").filter((line) => line.startsWith("v ")).map((line) => Number(line.split(" ")[3])))].sort((a, b) => a - b), heights, `${scope} obj`);
  const model = strFromU8(Object.entries(unzipSync(await write("3mf"))).find(([name]) => name.endsWith(".model"))![1]);
  assert.deepEqual([...new Set([...model.matchAll(/<vertex [^>]*z="([^"]+)"/g)].map((row) => Number(row[1])))].sort((a, b) => a - b), heights, `${scope} 3mf`);
  const glb = await write("glb");
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { nodes: { name: string; mesh?: number }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: { min: number[]; max: number[] }[] };
  const reach = (name: string) => { const at = gltf.accessors[gltf.meshes[gltf.nodes.find((node) => node.name === name)!.mesh!]!.primitives[0]!.attributes.POSITION]!; return [at.min[2], at.max[2]]; };
  assert.deepEqual([reach("Low"), reach("High"), reach("Twin")], [[10, 14], [30, 34], [30, 34]], `${scope} glb`);
}

// The live mirror: the window gets each part at its own height, and hears of one that was only raised.
let desktop: MirrorObject<null>[] = [];
let seen = { session: "", seq: 0 }, owned = new Set<string>();
const seats = new Map<string, number | undefined>();
const show = async (tool: string, args: Reply) => {
  assert.equal((await call(tool, args)).ok, true);
  const result = mirrorPlate(desktop, session.lastBridge as unknown as BridgeMessage, seen, owned);
  assert.ok(result.applied, JSON.stringify(result.missing));
  for (const row of result.plate) if (row.mesh) seats.set(row.id, row.mesh.seatMm);
  desktop = result.plate.map((row) => ({ ...row, extra: null }));
  seen = result.seen as typeof seen;
  owned = result.owned;
};
session.bridgeLink.known.clear();
session.bridgeRowHash.clear();
await show("object_place", { object: base, centreX: 100, centreY: 100 });
assert.deepEqual([seats.get(low), seats.get(high), seats.get(twin)], [10, 30, 30], "each part's own height");
session.find(high)!.seatMm = 50;
await show("object_place", { object: base, centreX: 90, centreY: 100 });
assert.equal(seats.get(high), 50, "a part that was only raised reaches the window");
const quiet = (session.lastBridge as unknown as BridgeMessage).meshes ?? {};
assert.equal(Object.keys(quiet).length, 1, "and it alone is sent again");
console.log("same shape, two heights: ok");
process.exit(0);
