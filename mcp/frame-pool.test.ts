/**
 * Animation frames drawn on worker threads (mcp/frame-pool.ts), against the same frames drawn one after another on the
 * server's own thread. A small made-up stage (mcp/bench/made-stage.ts): springs, a bearing, glass, parts that hide,
 * colours and backgrounds that change.
 *
 * - The GIF, the Animated PNG and the numbered PNGs are byte for byte the same with no worker, one, or several, and the
 *   same as the streaming encoders the window uses make of the frames.
 * - Frames come in order, and are drawn only a small window ahead of the one asked for.
 * - A cancel ends the export between frames and leaves no file; an error reads as it does without workers.
 * - An export goes on when a thread is lost, and when all of them are.
 * - The installed server's bundle finds its worker.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { build } from "esbuild";

import { apngFrames } from "../src/animation-png.ts";
import { LOOKS } from "../src/looks.ts";
import { colourProgram } from "../src/pattern-paint.ts";
import { type AnimationResult, sampleAnimation } from "../src/pose-anim.ts";
import { GIF_END, gifFrames, gifHead } from "./animation-gif.ts";
import { madeStage } from "./bench/made-stage.ts";
import { drawFrame, type FrameBytes, frameBackground } from "./frame-draw.ts";
import { drawFrames, type FrameJob, frameWorkers } from "./frame-pool.ts";
import type { FrameTask } from "./frame-worker.ts";
import type { Session } from "./session.ts";
import { animationMethods } from "./session/animation.ts";
import { check, done } from "../src/test-kit.ts";

const PAPER: [number, number, number] = [248, 248, 255];
// Three seconds, with the background, a hidden part and the presses all changing on the way.
const stage = madeStage({ size: 0.04, seconds: 3, fps: 8 });
// One plain part has a pattern: a thread draws it as the server does.
stage.parts.find((part) => !part.spring && !part.bearing && !part.glass)!.pattern = colourProgram(LOOKS.get("walnut")!)!;
// And the camera goes round, so a thread that is not told of it draws another picture.
stage.animation.keys.at(-1)!.camera = { turn: 200, height: 20, zoom: 1.5 };
stage.animation.keys[0]!.camera = { turn: 0 };
const sampled = sampleAnimation(stage.animation, stage.assembly, stage.poseOf, stage.parts, { interference: false }) as AnimationResult;
check("the stage has every kind of frame", sampled.frames.length === 25 && sampled.frames.some((frame) => frame.background) && sampled.frames.some((frame) => frame.hidden?.size) && sampled.frames.every((frame) => frame.springs?.size && frame.bearings?.size) && stage.parts.some((part) => part.glass), sampled.frames.length);

const folder = mkdtempSync(join(tmpdir(), "lime-frame-pool-"));
process.env.LIME_MCP_WORKSPACE = folder;
const OUT = { gif: "film.gif", apng: "film.apng", frames: "film" };
type Notes = { stage: string; fraction: number }[];
async function write(name: string, workers: string, more: { result?: AnimationResult; out?: Partial<typeof OUT>; longEdge?: number; signal?: AbortSignal; heard?: (notes: Notes) => void } = {}) {
  process.env.LIME_MCP_FRAME_WORKERS = workers;
  const notes: Notes = [];
  const session = { noteStage: (text: string, fraction: number) => { notes.push({ stage: text, fraction }); more.heard?.(notes); } } as unknown as Session;
  const out = Object.fromEntries(Object.entries(more.out ?? OUT).map(([kind, path]) => [kind, `${name}/${path}`]));
  const answer = await animationMethods.writeAnimationFrames.call(session, more.result ?? sampled, stage.parts, { out, longEdge: more.longEdge ?? 160, background: PAPER }, more.signal ? { signal: more.signal } as never : undefined) as { files?: Record<string, unknown>; ok?: boolean; code?: string; reason?: string };
  return { answer, notes };
}
const filesIn = (name: string) => (existsSync(join(folder, name)) ? readdirSync(join(folder, name), { recursive: true }).map(String).filter((file) => statSync(join(folder, name, file)).isFile()).sort() : []);
/** The first file that differs between two exports, or "" when they are the same files with the same bytes. */
const differs = (a: string, b: string) => {
  const files = filesIn(a);
  if (files.join() !== filesIn(b).join()) return `${files.join()} against ${filesIn(b).join()}`;
  return files.find((file) => !readFileSync(join(folder, a, file)).equals(readFileSync(join(folder, b, file)))) ?? "";
};

/** Runs `work` with each step sent to a thread passing through `on`, which sends it, late or not at all. */
async function sending<T>(on: (thread: Worker, task: FrameTask, send: () => void) => void, work: () => Promise<T>): Promise<T> {
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<typeof post>) { on(this, args[0] as FrameTask, () => post.apply(this, args)); };
  try { return await work(); } finally { Worker.prototype.postMessage = post; }
}

// --- The same bytes, however many threads.
const alone = await write("alone", "0");
check("the server's own thread writes every file", !!alone.answer.files && filesIn("alone").length === 2 + 25, alone.answer);
for (const workers of ["1", "3", "7"]) {
  const { answer, notes } = await write(`with-${workers}`, workers);
  check(`${workers} worker${workers === "1" ? " writes" : "s write"} the same bytes`, !!answer.files && differs("alone", `with-${workers}`) === "", differs("alone", `with-${workers}`));
  check(`${workers}: progress counts the frames in order`, notes.map((note) => note.stage).join() === sampled.frames.map((_, i) => `Rendering frame ${i + 1}/25`).join() && notes.at(-1)!.fraction === 1, notes.length);
}
{
  // The window encodes a stream of frames; the server encodes each from itself and the one before it.
  const scene = { parts: stage.parts, camera: "iso" as const, edge: 160, fit: sampled.bounds!, fps: sampled.fps, background: PAPER, headBackground: PAPER, loopCount: 25, png: false, gif: true, apng: true };
  const gif = gifFrames(160, 160, PAPER), apng = apngFrames(160, 160, 25, sampled.fps);
  const gifParts: Uint8Array[] = [gifHead(160, 160, PAPER)], apngParts: Uint8Array[] = [];
  for (const [i, frame] of sampled.frames.entries()) {
    const rgb = drawFrame(scene, i, frame).rgb!;
    gifParts.push(gif({ rgb, background: frameBackground(scene, frame), delayCs: Math.round((i + 1) * 100 / sampled.fps) - Math.round(i * 100 / sampled.fps) }));
    apngParts.push(...await apng(rgb));
  }
  // smooth: false leaves every facet flat, as a still of cut glass has it (the anneal findings, 3).
  const flat = drawFrame({ ...scene, smooth: false }, 0, sampled.frames[0]!).rgb!, soft = drawFrame(scene, 0, sampled.frames[0]!).rgb!;
  check("a film can show flat facets", flat.length === soft.length && flat.some((v, i) => v !== soft[i]));
  check("the GIF is the streaming encoder's", readFileSync(join(folder, "alone", "film.gif")).equals(Buffer.concat([...gifParts, GIF_END])));
  check("the Animated PNG is the streaming encoder's", readFileSync(join(folder, "alone", "film.apng")).equals(Buffer.concat(apngParts)));
}

// A loop leaves its last frame out of the GIF and keeps it as a PNG, so that frame is drawn and never encoded.
const loop: AnimationResult = { ...sampled, frames: [...sampled.frames.slice(0, 9), sampled.frames[0]!] };
await write("loop-alone", "0", { result: loop });
const looped = await write("loop-with", "3", { result: loop });
check("a loop's files are the same too", looped.answer.files?.gifFrames === 9 && looped.answer.files.apngFrames === 9 && looped.answer.files.count === 10 && differs("loop-alone", "loop-with") === "", looped.answer);
for (const [kind, path] of Object.entries(OUT)) {
  await write(`${kind}-alone`, "0", { out: { [kind]: path } });
  await write(`${kind}-with`, "3", { out: { [kind]: path } });
  check(`only ${kind}: the same bytes`, filesIn(`${kind}-with`).length > 0 && differs(`${kind}-alone`, `${kind}-with`) === "", differs(`${kind}-alone`, `${kind}-with`));
}

// --- A small window: frames far ahead of the one asked for are not begun.
{
  let furthest = 0;
  const frames = new Proxy(sampled.frames, { get: (all, key) => { if (typeof key === "string" && /^\d+$/.test(key)) furthest = Math.max(furthest, Number(key)); return Reflect.get(all, key) as unknown; } });
  const job: FrameJob = { scene: { parts: stage.parts, camera: "iso", edge: 64, fit: sampled.bounds!, fps: 8, background: PAPER, headBackground: PAPER, loopCount: 25, png: false, gif: true, apng: false }, frames, count: 25 };
  const drawn = drawFrames(job, 2);
  check("the first frame comes", !!(await drawn.next()).value?.gif);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let round = 0; furthest < 4 && round < 300; round += 1) await wait(100);
  await wait(500);
  check("while the writer waits, 2 workers stop 4 frames ahead", furthest === 4, furthest);
  let rest = 0;
  for await (const bytes of drawn) if (bytes.gif) rest += 1;
  check("and go on when it does", rest === 24, rest);
}

// --- A cancel.
for (const workers of ["0", "3"]) {
  const stop = new AbortController();
  const { answer, notes } = await write(`cancel-${workers}`, workers, { signal: stop.signal, heard: (heard) => { if (heard.length === 5) stop.abort(); } });
  check(`${workers} workers: a cancel stops between frames`, answer.ok === false && answer.code === "cancelled" && answer.reason === "The animation was cancelled at frame 6 of 25; no file was written." && notes.length === 5, { answer, notes: notes.length });
  check(`${workers} workers: and leaves no file, .partial or not`, filesIn(`cancel-${workers}`).length === 0, filesIn(`cancel-${workers}`));
}
{
  // Threads that never answer stand for a frame that takes long: the abort itself has to wake the writer.
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  const { answer } = await sending(() => {}, () => write("cancel-early", "2", { signal: stop.signal }));
  check("a cancel while no frame is ready is heard at once", answer.code === "cancelled" && filesIn("cancel-early").length === 0, answer);
}

// --- What goes wrong. A picture the encoder refuses fails alike with workers and without.
for (const workers of ["0", "3"]) {
  const error = await write(`fails-${workers}`, workers, { longEdge: 2000, out: { gif: OUT.gif } }).then(() => "", (err: Error) => err.message);
  check(`${workers} workers: an error reaches the caller and leaves no file`, error === "GIF frame dimensions or delay are invalid." && filesIn(`fails-${workers}`).length === 0, error);
}
// A thread that dies on its work.
for (const [name, step, deaths] of [["one thread of three, drawing,", "draw", 1], ["one thread of three, encoding,", "encode", 1], ["every thread", "draw", 3]] as const) {
  let left: number = deaths, steps = 0;
  const { answer } = await sending((thread, task, send) => {
    if (task.step === step && (steps += 1) > 4 && left > 0) { left -= 1; void thread.terminate(); } else send();
  }, () => write(`lost-${step}-${deaths}`, "3"));
  check(`${name} lost: the export ends with the same bytes`, left === 0 && !!answer.files && differs("alone", `lost-${step}-${deaths}`) === "", { left, differs: differs("alone", `lost-${step}-${deaths}`) });
}
{
  // One frame in eight waits long to be encoded, while the other threads draw on: the pixels of the one before it stay.
  const { answer } = await sending((_, task, send) => { if (task.step === "encode" && task.index % 8 === 1) setTimeout(send, 400); else send(); }, () => write("slow-encoding", "4"));
  check("pixels are kept as long as an encoder needs them", !!answer.files && differs("alone", "slow-encoding") === "", differs("alone", "slow-encoding"));
}

// --- How many threads.
{
  const film = (count: number, edge = 1024): FrameJob => ({ scene: { parts: [{ object: "big", positions: new Float32Array(9 * 900_000) }], camera: "iso", edge, fit: sampled.bounds!, fps: 24, background: PAPER, headBackground: PAPER, loopCount: count, png: true, gif: false, apng: false }, frames: [], count });
  const GB = 2 ** 30, many = (count: number, cores: number, free: number, env: NodeJS.ProcessEnv = {}) => frameWorkers(film(count), env, cores, free);
  check("a third of the cores stay free", many(900, 24, 64 * GB) === 16 && many(900, 8, 64 * GB) === 5 && many(900, 4, 64 * GB) === 2 && many(900, 2, 64 * GB) === 1 && many(900, 1, 64 * GB) === 1, [24, 8, 4, 2, 1].map((cores) => many(900, cores, 64 * GB)));
  check("and half of the free memory", many(900, 24, 8 * GB) === 12 && many(900, 24, GB / 4) === 1, [many(900, 24, 8 * GB), many(900, 24, GB / 4)]);
  check("no more threads than frames", many(3, 24, 64 * GB) === 3, many(3, 24, 64 * GB));
  const small: FrameJob = { ...film(20, 64), scene: { ...film(20, 64).scene, parts: [] } };
  check("a short job starts none", frameWorkers(small, {}, 24, 64 * GB) === 0);
  check("LIME_MCP_FRAME_WORKERS says it outright", many(900, 24, 64 * GB, { LIME_MCP_FRAME_WORKERS: "0" }) === 0 && many(900, 4, GB, { LIME_MCP_FRAME_WORKERS: "9" }) === 9 && many(900, 24, 64 * GB, { LIME_MCP_FRAME_WORKERS: "" }) === 16 && many(900, 24, 64 * GB, { LIME_MCP_FRAME_WORKERS: "lots" }) === 16);
}

// --- The installed server: one plain JavaScript file, with its workers beside it.
{
  const root = fileURLToPath(new URL("..", import.meta.url)), dir = join(folder, "installed");
  const bundled = spawnSync(process.execPath, ["tools/mcp/bundle.mjs", dir], { cwd: root, encoding: "utf8" });
  check("the bundle has the frame worker", bundled.status === 0 && existsSync(join(dir, "frame-worker.mjs")), bundled.stderr);
  check("and the server names it", /serverThread\d*\("frame-worker"/.test(readFileSync(join(dir, "server.mjs"), "utf8")));
  await build({ entryPoints: [join(root, "mcp", "frame-pool.ts")], bundle: true, platform: "node", format: "esm", target: "node22", outfile: join(dir, "frame-pool.mjs"), logLevel: "warning" });
  const pool = await import(pathToFileURL(join(dir, "frame-pool.mjs")).href) as { drawFrames: typeof drawFrames };
  const job: FrameJob = { scene: { parts: stage.parts, camera: "iso", edge: 160, fit: sampled.bounds!, fps: 8, background: PAPER, headBackground: PAPER, loopCount: 25, png: true, gif: true, apng: true }, frames: sampled.frames, count: 6 };
  const joined = async (draw: typeof drawFrames, workers: number) => {
    const all: Uint8Array[] = [];
    for await (const bytes of draw(job, workers) as AsyncIterable<FrameBytes>) all.push(bytes.png!, bytes.gif!, ...bytes.apng!);
    return Buffer.concat(all);
  };
  // A thread that did not start would leave its frames to the caller's own thread: it says so on stderr.
  const said: string[] = [], write2 = process.stderr.write;
  process.stderr.write = ((text: string) => { said.push(String(text)); return true; }) as typeof process.stderr.write;
  const bytes = await joined(pool.drawFrames, 2).finally(() => { process.stderr.write = write2; });
  check("its threads draw the same bytes", said.length === 0 && bytes.equals(await joined(drawFrames, 0)), said);
}

done("frame-pool: ok");
