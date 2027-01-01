import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDENTITY_POSE, movedPose } from "../src/model-space.ts";
import type { AnimationResult } from "../src/pose-anim.ts";
import { ownPose, poseBetween, raytraceAppearance } from "../src/raytrace-part.ts";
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
  parts: { stlB64: string; material: string; glow?: number; color: string }[];
  fit: unknown; eye: number[]; target: number[]; up: number[]; backdrop?: string; denoise?: boolean | number;
}
const requests: Request[] = [];
const draw = (body: string) => {
  const parsed = JSON.parse(body);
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
assert.deepEqual(first.up, [1, 0, 0]);
assert.equal(first.eye[0], first.target[0]);
assert.ok(first.eye[1]! < first.target[1]!);
for (const [field, value] of Object.entries(raytrace)) assert.equal(Reflect.get(first, field), value, field);

helper.glow = 8;
const lit = raytraceAppearance(helper, 1, { clay: true });
assert.deepEqual([lit.color, lit.glow, lit.look.clear], ["#ff0000", 8, 0], "a lamp keeps its colour in clay, and one of nothing is not glass");
assert.deepEqual([raytraceAppearance({ material: "steel" }, 1, { clay: true }).color, raytraceAppearance({ material: "steel" }, 1).look.metal, raytraceAppearance({ material: "glass" }, 1, { clay: true }).look.clear], ["#c9c5bd", 0.92, 0.92]);
// A pattern goes with its steps and the way into the part, read from the mesh before and after.
const corner = [0, 0, 0, 30, 0, 0, 0, 20, 10], turned = Float32Array.from([0, 1, 2].flatMap((i) => [5 - corner[i * 3 + 1]!, 7 + corner[i * 3]!, corner[i * 3 + 2]! - 3]));
const walnut = raytraceAppearance({ look: "walnut" }, 1, { pose: poseBetween(corner, turned)! }).look;
assert.ok(walnut.code!.length > 50);
assert.deepEqual(walnut.frame!.map((v) => Math.round(v * 1e4) / 1e4 + 0), [0, 1, 0, -7, -1, 0, 0, 5, 0, 0, 1, 3]);
// A mesh is held lowered onto Z = 0. Its pattern still starts at the part's own zero, 2.5 under the mesh's here.
const raised = raytraceAppearance({ look: "walnut" }, 1, { pose: ownPose(corner, 2.5, turned) }).look;
assert.deepEqual(raised.frame!.map((v) => Math.round(v * 1e4) / 1e4 + 0), [0, 1, 0, -7, -1, 0, 0, 5, 0, 0, 1, 5.5]);
const fit = { min: [-8, -8, -8], max: [12, 12, 12] } as const;
const views = await s.call("render_view", { ...view, raytrace: { ...raytrace, denoise: 25 }, fit, views: ["top", "front"], partColours: { Lamp: "#113355" } });
assert.equal(imagesOf(views).length, 2);
assert.deepEqual(requests.map((request) => request.denoise), [true, 25, 25]);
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
assert.notEqual(opening.parts[1]!.stlB64, closing.parts[1]!.stlB64);
assert.deepEqual([opening, closing].map((frame) => frame.parts[1]!.color), ["#0000ff", "#00ff00"]);
assert.equal(readGif(readFileSync(join(dir, out.gif))).frames.length, 3);
assert.ok(readFileSync(join(dir, out.apng)).includes("acTL"));
assert.equal(readdirSync(join(dir, out.frames)).length, 3);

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
engine.raytrace = async (body) => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return draw(body);
};
const slow = await s.call("render_view", { ...view, raytrace });
assert.equal(slow.status, "running");
const waited = await s.call("slice_wait", { job: slow.job });
assert.equal(imagesOf(waited).length, 1);
let calls = 0;
engine.raytrace = (body, signal) => ++calls === 1 ? draw(body) : new Promise((_, reject) => {
  const timer = setTimeout(() => reject(new Error("Cancellation missed")), 1000);
  signal!.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("Worker stopped")); });
});
const running = await s.call("render_view", { ...view, name: "multi", views: ["top", "front"], raytrace });
assert.equal(running.status, "running");
s.pause = () => new Promise((resolve) => setTimeout(resolve, 100)); // Shorten the job cancellation fallback timer.
assert.equal((await s.call("slice_cancel", { job: running.job })).code, "cancelled");
assert.ok(!existsSync(join(dir, "multi-top.png")));
console.log("raytrace: MCP stills, films, device errors, cancellation and inline results ok");
