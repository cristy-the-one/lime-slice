import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ID_MATRIX, placeMesh, rotAbout } from "../src/mesh-place.ts";
import { bedPose, IDENTITY_POSE, movedPose, posedPositions } from "../src/model-space.ts";
import { resolveSpring, type SpringParams } from "../src/model-spring.ts";
import type { AnimationResult } from "../src/pose-anim.ts";
import { solidOf } from "../src/plate.ts";
import { askWithShapes, raytraceAppearance, type TracedPart } from "../src/raytrace-part.ts";
import { readGif } from "../tools/gif-read.ts";
import { fakeEngine } from "./engine.ts";
import { imagesOf } from "./inline.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";

const dir = mkdtempSync(join(tmpdir(), "lime-raytrace-"));
process.env.LIME_MCP_WORKSPACE = dir;
const engine = fakeEngine();
const s = new Session(engine);
const make = async (name: string) => String((await s.call("solid_new", { primitive: "box", dx: 4, dy: 3, dz: 2, name })).object);
const root = await make("Root"), lamp = await make("Lamp");
assert.equal((await s.call("model_place", { object: lamp, to: root, x: 8 })).ok, true);
const helper = s.find(lamp)!;
helper.material = "nothing";
helper.glass = true;
helper.color = "#ff0000";
const raytrace = { engine: "cycles", device: "cpu", samples: 2, bounces: 3, denoise: true, lighting: "night", exposure: 2, floor: "studio", backdrop: "#112233" } as const;
const view = { object: root, view: "assembly", longEdge: 64 };
for (const tool of ["render_view", "pose_animate"]) {
  assert.equal(validateTool(tool, { raytrace }), null);
  for (const denoise of [false, true, 0, 1, 49, 50, 51, 100]) {
    assert.equal(validateTool(tool, { raytrace: { denoise } }), null, `${tool} denoise ${denoise}`);
  }
  for (const denoise of [-1, 101, 2.5, "50", null]) {
    assert.match(validateTool(tool, { raytrace: { denoise } }) ?? "", /denoise/);
  }
  for (const invalid of [true, { engine: "bogus" }, { device: "cuda" }, { samples: 0 }, { bounces: 17 }, { exposure: -1 }, { lighting: "dawn" }, { backdrop: "red" }, { typo: true }]) {
    assert.ok(validateTool(tool, { raytrace: invalid }), JSON.stringify(invalid));
  }
  assert.ok(validateTool(tool, { raytrace, longEdge: 32 }));
}
assert.equal((await s.call("pose_animate", { object: lamp, raytrace })).code, "missing-argument");
assert.match(String((await s.call("render_view", { ...view, raytrace })).reason), /no raytracer/);
assert.equal((await s.call("render_view", { ...view, dims: true, raytrace })).code, "bad-view");

interface Request {
  parts: { shape: string; pose: number[]; look: { frame?: number[] }; material: string; glow?: number; color: string }[];
  shapes: { name: string; floats: number; solid?: number }[]; more: boolean;
  fit: unknown; eye: number[]; target: number[]; up: number[]; backdrop?: string; denoise?: boolean | number;
}
const requests: Request[] = [];
// The renderer's side: it holds the shapes it was sent, and asks for the others.
const held = new Map<string, Uint8Array>();
let asked: string[] = [];
const draw = (body: string, meshes: Uint8Array = new Uint8Array()) => {
  const parsed = JSON.parse(body) as Request & { returnRgb: boolean };
  let at = 0;
  for (const { name, floats, solid = 0 } of parsed.shapes) { held.set(name, Uint8Array.from(meshes.subarray(at, at + floats * 4))); at += floats * 4 + solid; }
  assert.equal(at, meshes.length);
  const missing = [...new Set(parsed.parts.map((part) => part.shape))].filter((name) => !held.has(name));
  if (missing.length) { asked.push(...missing); return JSON.stringify({ ok: false, missing }); }
  requests.push(parsed);
  assert.ok(parsed.returnRgb);
  const rgbB64 = Buffer.alloc(64 * 64 * 3, requests.length).toString("base64");
  return JSON.stringify({ ok: true, width: 64, height: 64, engine: "cycles", device: "rust-cpu", rgbB64 });
};
engine.raytrace = draw;
assert.equal((await s.call("render_view", view)).ok, true);
assert.equal(requests.length, 0, "the default stays raster");
const still = await s.call("render_view", { ...view, raytrace, background: "#cccccc", direction: [0, -2, 0], up: [1, 0, 0] });
assert.deepEqual(still.raytrace, { engine: "cycles", device: "rust-cpu" });
assert.equal(imagesOf(still)[0]?.data, readFileSync(String(still.path)).toString("base64"));
const first = requests[0]!;
assert.equal(first.parts.length, 1, "a glass helper made of nothing stays hidden");
assert.deepEqual(first.parts[0]!.pose, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
assert.deepEqual([...new Float32Array(held.get(first.parts[0]!.shape)!.buffer)], [...s.find(root)!.solid!.positions]);
assert.deepEqual(first.up, [1, 0, 0]);
assert.equal(first.eye[0], first.target[0]);
assert.ok(first.eye[1]! < first.target[1]!);
for (const [field, value] of Object.entries(raytrace)) assert.equal(Reflect.get(first, field), value, field);

helper.glow = 8;
const lit = raytraceAppearance(helper, 1, { clay: true });
assert.deepEqual([lit.color, lit.glow, lit.look.clear], ["#ff0000", 8, 0], "a lamp keeps its colour in clay, and one of nothing is not glass");
assert.deepEqual([raytraceAppearance({ material: "steel" }, 1, { clay: true }).color, raytraceAppearance({ material: "steel" }, 1).look.metal, raytraceAppearance({ material: "glass" }, 1, { clay: true }).look.clear], ["#c9c5bd", 0.92, 0.92]);
// A pattern goes with its steps. A mesh is held lowered onto Z = 0, and its pattern still starts at the part's own zero, 2.5 under the mesh's here.
const { code, frame } = raytraceAppearance({ look: "walnut" }, 1, { seat: 2.5 }).look;
assert.ok(code!.length > 50);
assert.deepEqual(frame, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2.5]);
const fit = { min: [-8, -8, -8], max: [12, 12, 12] } as const;
const views = await s.call("render_view", { ...view, raytrace: { ...raytrace, denoise: 25 }, fit, views: ["top", "front"], partColours: { Lamp: "#113355" } });
assert.equal(imagesOf(views).length, 2);
assert.deepEqual(requests.map((request) => request.denoise), [true, 25, 25]);
assert.equal(asked.length, 1, "two boxes of one size are one shape, and a later picture sends nothing");
assert.deepEqual(requests.map((request) => request.more), [false, true, false], "the card keeps them until the last view");
const last = requests.at(-1)!;
assert.deepEqual(last.fit, fit);
assert.deepEqual(last.target, [2, 2, 2]);
assert.equal(last.parts[1]?.color, "#113355");
assert.equal(last.parts[1]?.glow, 8);

// Exercise the real frame writer without a script compiler or a GPU. A hidden frame must still be encoded.
const parts = s.objects.map((row) => ({ object: row.id, name: row.name, positions: row.solid!.positions }));
const sampled: AnimationResult = {
  fps: 2, durationS: 1, bounds: { min: [-8, -8, -8], max: [12, 12, 12] }, keys: [], warnings: [], interferenceChecked: false,
  frames: [0, 1, 2].map((i) => ({
    time: i / 2, assembly: s.liveAssemblies()[0]!, poses: new Map([[lamp, movedPose(IDENTITY_POSE, [i, 0, 0])]]),
    colors: new Map([[lamp, i ? "#00ff00" : "#0000ff"]]), ...(i === 1 ? { hidden: new Set([root, lamp]) } : {}),
  })),
};
const out = { gif: "film.gif", apng: "film.png", frames: "film" };
const options = { out, longEdge: 64, background: [17, 34, 51] as [number, number, number], raytrace: { ...raytrace, denoise: 75 } };
requests.length = 0;
const written = await s.writeAnimationFrames(sampled, parts, options);
assert.ok(written.files, JSON.stringify(written));
assert.equal(requests.length, 3);
assert.deepEqual(requests.map((request) => request.denoise), [75, 75, 75]);
const [opening, hidden, closing] = requests as [Request, Request, Request];
assert.deepEqual(opening.eye, hidden.eye);
assert.deepEqual(opening.eye, closing.eye);
assert.deepEqual(hidden.parts, []);
assert.deepEqual(hidden.fit, opening.fit);
assert.equal(hidden.backdrop, raytrace.backdrop);
assert.equal(opening.parts[1]!.shape, closing.parts[1]!.shape);
assert.deepEqual([opening, closing].map((frame) => frame.parts[1]!.pose[3]), [0, 2], "a part that moves sends where it stands");
assert.deepEqual(requests.map((request) => request.more), [true, true, false]);
assert.equal(asked.length, 1);
assert.deepEqual([opening, closing].map((frame) => frame.parts[1]!.color), ["#0000ff", "#00ff00"]);
assert.equal(readGif(readFileSync(join(dir, out.gif))).frames.length, 3);
assert.ok(readFileSync(join(dir, out.apng)).includes("acTL"));
assert.equal(readdirSync(join(dir, out.frames)).length, 3);

// A seated spring is another shape at every length: only that one is sent. A renderer that starts anew asks again.
const spring = (resolveSpring({ wire: 1, diameter: 8, coils: 3, ends: "closed-ground", freeLength: 12 }) as { params: SpringParams }).params;
const springs = { ...sampled, frames: sampled.frames.map(({ hidden: _, ...frame }, i) => ({ ...frame, springs: new Map([[lamp, { length: 12 - i }]]) })) } as unknown as AnimationResult;
requests.length = asked.length = 0;
engine.raytrace = (body, meshes) => { if (requests.length === 2) held.clear(); return draw(body, meshes); };
assert.ok((await s.writeAnimationFrames(springs, parts.map((part) => (part.object === lamp ? { ...part, spring } : part)), options)).files);
const [box, lengths] = [requests[0]!.parts[0]!.shape, requests.map((request) => request.parts[1]!.shape)];
assert.equal(new Set(lengths).size, 3);
assert.deepEqual(asked, [lengths[0], lengths[1], box, lengths[2]]);
engine.raytrace = (body) => JSON.stringify({ ok: false, missing: [JSON.parse(body).parts[0].shape] });
assert.match(String((await s.call("render_view", { ...view, raytrace })).reason), /lost a shape/);

// The solids of new parts go over in groups, the largest first, and the renderer says in between what it still wants. A part
// without one goes with the first group. A flat picture needs no solids, and its shapes are others.
const block = (size: number, solid: boolean): TracedPart => ({ mesh: new Float32Array(size * 9), ...(solid ? { solid: { bytes: new Uint8Array(size), chord: 0.05 } } : {}), pose: [], color: "#ffffff", look: lit.look });
const blocks = [...Array.from({ length: 30 }, (_, i) => block(i + 1, true)), block(99, false)], sizes = new Map(blocks.map(({ mesh }) => [mesh, String(mesh.length / 9)]));
for (const crease of [38, 0]) {
  const known = new Set<string>(), groups: string[][] = [], told: string[] = [];
  const answer = await askWithShapes<{ ok: boolean }>({ crease }, blocks, (shape) => sizes.get(shape)!, async (json, bytes) => {
    const { parts, shapes } = JSON.parse(json) as { parts: { shape: string; mesh?: unknown; solid?: unknown }[]; shapes: { name: string; floats: number; solid?: number; chord?: number }[] };
    assert.ok(parts.every((part) => !part.mesh && !part.solid));
    assert.deepEqual(bytes.map((one) => one.length), shapes.flatMap(({ floats, solid }) => [floats * 4, ...(solid ? [solid] : [])]));
    if (shapes.length) groups.push(shapes.map(({ name }) => name));
    for (const { name } of shapes) known.add(name);
    const missing = parts.map((part) => part.shape).filter((name) => !known.has(name));
    return JSON.stringify(missing.length ? { ok: false, missing } : { ok: true });
  }, (done, of) => told.push(`${done}/${of}`));
  assert.ok(answer.ok);
  const largest = Array.from({ length: 30 }, (_, i) => `${30 - i}+`);
  assert.deepEqual(groups, crease ? [["99", ...largest.slice(0, 24)], largest.slice(24)] : [[...sizes.values()]]);
  assert.deepEqual(told, crease ? ["0/30", "24/30"] : []);
}
// What a part's mesh was made from: the solid Model saved, or the STEP file it came as.
const file = { bytes: new Uint8Array(3), fileName: "a.stl", stepTolerance: 0 };
assert.equal(solidOf(file), undefined);
assert.deepEqual([solidOf({ ...file, fileName: "A.STEP" })?.chord, solidOf({ ...file, brep: new ArrayBuffer(5), stepTolerance: 9 })], [0.1, { bytes: new Uint8Array(5), chord: 2 }]);

// On the bed a mesh stands turned and scaled, and its pattern starts at the part's own zero, which it was lowered from.
const source = s.find(root)!.solid!.positions, laid = placeMesh(source, rotAbout([1, 2, 3], 0.7), 1.4, 220, 200, false, { x: 3, y: -5, z: 1 });
posedPositions(source, bedPose(laid.pose, 1.4)).forEach((v, i) => assert.ok(Math.abs(v - laid.positions[i]!) < 1e-4));
const plain = s.find(root)!;
engine.raytrace = draw;
Object.assign(plain, { look: "walnut", seatMm: 2.5, orient: ID_MATRIX });
requests.length = 0;
assert.equal((await s.call("render_view", { ...view, view: "print", raytrace })).ok, true);
assert.deepEqual(requests[0]!.parts.find((part) => part.look.frame)!.look.frame!.map((v) => v + 0), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2.5]);

engine.raytrace = () => { throw new Error("CUDA is unavailable."); };
const gpu = await s.call("render_view", { ...view, raytrace: { device: "gpu" } });
assert.equal(gpu.code, "bad-view");
assert.match(String(gpu.reason), /CUDA/);
const stop = new AbortController();
engine.raytrace = () => { stop.abort(); throw new Error("Worker stopped"); };
const cancelled = await s.writeAnimationFrames(sampled, parts, options, { signal: stop.signal });
assert.ok("code" in cancelled && cancelled.code === "cancelled");
assert.equal(readdirSync(dir).some((path) => path.endsWith(".partial")), false);
assert.equal(readGif(readFileSync(join(dir, out.gif))).frames.length, 3, "the previous file survives cancellation");

// A detached render keeps inline images through slice_wait. Cancelling a set leaves none of its views behind.
process.env.LIME_MCP_REPLY_S = "0.01";
engine.raytrace = async (body, meshes) => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return draw(body, meshes);
};
const slow = await s.call("render_view", { ...view, raytrace });
assert.equal(slow.status, "running");
const waited = await s.call("slice_wait", { job: slow.job });
assert.equal(imagesOf(waited).length, 1);
let calls = 0;
engine.raytrace = (body, meshes, signal) => ++calls === 1 ? draw(body, meshes) : new Promise((_, reject) => {
  const timer = setTimeout(() => reject(new Error("Cancellation missed")), 1000);
  signal!.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Worker stopped")); });
});
const running = await s.call("render_view", { ...view, name: "multi", views: ["top", "front"], raytrace });
assert.equal(running.status, "running");
s.pause = () => new Promise((resolve) => setTimeout(resolve, 100)); // Shorten the job cancellation fallback timer.
assert.equal((await s.call("slice_cancel", { job: running.job })).code, "cancelled");
assert.ok(!existsSync(join(dir, "multi-top.png")));
console.log("raytrace: MCP stills, films, device errors, cancellation and inline results ok");
