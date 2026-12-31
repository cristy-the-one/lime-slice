/**
 * The frames of an animation, drawn several at a time and handed out in order (`drawFrames`). A frame depends on nothing
 * but its own sampled pose, and its place in the GIF or the Animated PNG on its pixels and those of the frame before it,
 * so worker threads (mcp/frame-worker.ts) draw and encode while the caller writes. With no worker the caller's own
 * thread does the same steps one after another. The bytes are the same either way (mcp/frame-pool.test.ts).
 */
import { availableParallelism, freemem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { eventLoopTurn } from "./animation-run.ts";
import { type DrawFrame, type DrawPart, drawFrame, encodeFrame, frameBackground, type FrameBytes, type FramePixels, type FrameScene, isAnimated } from "./frame-draw.ts";
import { pictureSize } from "./render.ts";
import type { FrameAnswer, FrameTask, FrameWorkerData } from "./frame-worker.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The installed server is plain JavaScript, its workers beside it; a checkout runs the TypeScript files (mcp/engine.ts). */
const BUNDLED = import.meta.url.endsWith(".mjs");

export interface FrameJob {
  scene: FrameScene;
  frames: readonly DrawFrame[];
  /** How many of `frames` to draw, from the first. */
  count: number;
}

/** How many pixels the renderer's picture has. */
const pixelCount = ({ edge, aspect }: FrameScene) => { const { width, height } = pictureSize(edge, aspect); return width * height; };
const trianglesOf = (job: FrameJob) => job.scene.parts.reduce((sum, part) => sum + (part.positions?.length ?? 0) / 9, 0);

/** The memory a thread takes while it draws, in bytes: measured at 25,000 to 3.5 million triangles and 1024 pixels, rounded up. */
const workerBytes = (triangles: number, pixels: number) => 100 * 2 ** 20 + triangles * 220 + pixels * 50;
/** About how long one thread takes for a small frame, in ms, on the machine that was measured; a big one takes longer. */
const frameMs = (triangles: number, pixels: number) => triangles * 0.0006 + pixels * 0.00003;

/** The number of threads LIME_MCP_FRAME_WORKERS asks for outright, 0 for none, or null when it does not say. */
export function askedWorkers(env: NodeJS.ProcessEnv = process.env): number | null {
  const asked = env.LIME_MCP_FRAME_WORKERS?.trim();
  return asked && Number.isFinite(Number(asked)) && Number(asked) >= 0 ? Math.floor(Number(asked)) : null;
}

/**
 * How many threads a job that keeps `useful` of them busy gets, each taking `bytes`: a third of the machine's cores stay
 * free for the app's window and everything else, and the threads together take no more than half of the memory that is
 * free. Fewer than two are not worth their start.
 */
export function workersFor(useful: number, bytes: number, cores = availableParallelism(), freeBytes = freemem()): number {
  if (useful < 2) return 0;
  const byCores = cores - Math.max(1, Math.ceil(cores / 3)), byMemory = Math.floor(freeBytes / 2 / bytes);
  return Math.min(useful, Math.max(1, Math.min(byCores, byMemory)));
}

/** How many threads draw `job`: as many as LIME_MCP_FRAME_WORKERS says, else as many as it keeps busy (`workersFor`). */
export function frameWorkers(job: FrameJob, env: NodeJS.ProcessEnv = process.env, cores = availableParallelism(), freeBytes = freemem()): number {
  const triangles = trianglesOf(job), pixels = pixelCount(job.scene);
  return Math.min(job.count, askedWorkers(env) ?? workersFor(Math.floor(job.count * frameMs(triangles, pixels) / 250), workerBytes(triangles, pixels), cores, freeBytes));
}

/** A thread that runs `name` beside this file (`frame-worker`, `crossing-worker`). */
export function serverThread(name: string, workerData: unknown): Worker {
  const thread = new Worker(join(HERE, `${name}.${BUNDLED ? "mjs" : "ts"}`), {
    workerData,
    execArgv: BUNDLED ? [] : ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"],
    // This process's stdout is the protocol, so a thread's never goes there by itself.
    stdout: true,
  });
  thread.stdout.on("data", (chunk) => process.stderr.write(chunk));
  return thread;
}

/**
 * The bytes of each frame of `job`, in order. A frame is drawn ahead of the one asked for only within a small window, so
 * memory does not grow with their number. Ends early, with no error, when `signal` aborts. Leaving the loop, by any
 * way, stops the threads.
 */
export async function* drawFrames(job: FrameJob, workers: number, signal?: AbortSignal): AsyncGenerator<FrameBytes, void, void> {
  let next = 0;
  if (workers > 0) {
    const pool = new FramePool(job, workers, signal);
    try {
      for (; next < job.count; next += 1) {
        const bytes = await pool.take(next);
        if (signal?.aborted) return;
        if (!bytes) break;
        yield bytes;
      }
    } finally {
      await pool.close();
    }
  }
  // This thread's own work: every frame with no worker, else what is left once the last worker is lost.
  const { scene, frames } = job;
  const pixelsOf = (index: number, rgb: Uint8Array): FramePixels => ({ rgb, background: frameBackground(scene, frames[index]!) });
  let before = next > 0 && next < job.count && isAnimated(scene, next) ? pixelsOf(next - 1, drawFrame(scene, next - 1, frames[next - 1]!).rgb!) : undefined;
  for (; next < job.count; next += 1) {
    // A turn of the event loop before each frame: the server answers other calls and hears slice_cancel meanwhile.
    await eventLoopTurn();
    if (signal?.aborted) return;
    const { png, rgb } = drawFrame(scene, next, frames[next]!);
    const bytes: FrameBytes = png ? { png } : {};
    if (rgb && isAnimated(scene, next)) {
      const now = pixelsOf(next, rgb);
      Object.assign(bytes, await encodeFrame(scene, next, now, before));
      before = now;
    }
    yield bytes;
  }
}

/** Puts meshes in memory every thread reads, one copy of each: like parts often hold the same array. */
export function sharedMeshes(): (positions: Float32Array) => Float32Array {
  const shared = new Map<Float32Array, Float32Array>();
  return (positions) => {
    let copy = shared.get(positions);
    if (!copy) {
      copy = new Float32Array(new SharedArrayBuffer(positions.length * 4));
      copy.set(positions);
      shared.set(positions, copy);
    }
    return copy;
  };
}

/** Every field that drawing reads, by name: one left out here would be lost on the threads alone, so it does not compile. */
type Every<T> = { [K in keyof Required<T>]: T[K] };

/** The scene with its meshes shared. */
function sharedScene(scene: FrameScene): FrameScene {
  const share = sharedMeshes();
  // Only what drawing reads: a caller's part can carry more, which would be copied to every thread.
  return { ...scene, parts: scene.parts.map(({ object, positions, spring, bearing, colour, glass, pattern }): Every<DrawPart> => ({ object, positions: positions && share(positions), spring, bearing, colour, glass, pattern })) };
}

class FramePool {
  private readonly job: FrameJob;
  private readonly signal: AbortSignal | undefined;
  private readonly slots: Uint8Array[];
  /** How many frames, from the one asked for, may be begun. The slots hold those and the frame before them. */
  private readonly window: number;
  /** Each live thread and the step it is on. */
  private readonly threads = new Map<Worker, FrameTask | null>();
  private next = 0;
  private toDraw = 0;
  /** Frames whose thread was lost while it drew them. */
  private readonly again: number[] = [];
  private readonly drawn = new Set<number>();
  private readonly encoding = new Set<number>();
  private readonly encoded = new Set<number>();
  private readonly bytes = new Map<number, FrameBytes>();
  private wake: () => void = () => {};
  private readonly aborted = () => this.wake();

  constructor(job: FrameJob, workers: number, signal: AbortSignal | undefined) {
    this.job = job;
    this.signal = signal;
    // Cores differ in speed, so the quick ones run ahead of the slowest by about its share again.
    this.window = Math.min(job.count, workers * 2);
    const animated = job.scene.gif || job.scene.apng;
    this.slots = animated ? Array.from({ length: this.window + 1 }, () => new Uint8Array(new SharedArrayBuffer(pixelCount(job.scene) * 3))) : [];
    signal?.addEventListener("abort", this.aborted);
    const data: FrameWorkerData = { scene: sharedScene(job.scene), slots: this.slots };
    for (let k = 0; k < workers; k += 1) this.start(data);
    this.assign();
  }

  private start(workerData: FrameWorkerData): void {
    const thread = serverThread("frame-worker", workerData);
    this.threads.set(thread, null);
    thread.on("message", (answer: FrameAnswer) => this.heard(thread, answer));
    thread.on("error", (err) => this.lost(thread, err instanceof Error ? err.message : String(err)));
    thread.on("exit", (code) => this.lost(thread, `it ended with code ${code}`));
  }

  private heard(thread: Worker, answer: FrameAnswer): void {
    if (!this.threads.has(thread)) return;
    if ("failed" in answer) {
      // An array it could not get the memory for, or a real fault. With one thread fewer the frame is tried again, in the
      // end on the caller's own thread, which throws what is really wrong. (Memory that V8 needs for its own heap is another
      // matter: without it the whole process ends, not one thread. `frameWorkers` keeps far away from that.)
      this.lost(thread, answer.failed);
      void thread.terminate();
      return;
    }
    this.threads.set(thread, null);
    (answer.step === "draw" ? this.drawn : this.encoded).add(answer.index);
    this.bytes.set(answer.index, { ...this.bytes.get(answer.index), ...answer.bytes });
    this.assign();
    this.wake();
  }

  private lost(thread: Worker, why: string): void {
    const task = this.threads.get(thread);
    if (task === undefined) return;
    this.threads.delete(thread);
    process.stderr.write(`A frame worker stopped (${why}); ${this.threads.size} left.\n`);
    if (task?.step === "draw") this.again.push(task.index);
    else if (task) this.encoding.delete(task.index);
    this.assign();
    this.wake();
  }

  /** The slot frame `index` is drawn in. It is free again once the frame after it is encoded, before it is given out. */
  private slotOf(index: number): number {
    return this.slots.length ? index % this.slots.length : 0;
  }

  private assign(): void {
    for (const [thread, busy] of this.threads) {
      if (busy) continue;
      const task = this.nextTask();
      if (!task) return;
      this.threads.set(thread, task);
      thread.postMessage(task);
    }
  }

  /** What is needed soonest: a frame whose thread was lost, a drawn frame to encode, else the next one to draw. */
  private nextTask(): FrameTask | null {
    const { scene, frames, count } = this.job;
    const draw = (index: number): FrameTask => {
      const { poses, colors, background, camera, springs, bearings, hidden } = frames[index]!, frame: Every<DrawFrame> = { poses, colors, background, camera, springs, bearings, hidden };
      return { step: "draw", index, slot: this.slotOf(index), frame };
    };
    const lost = this.again.shift();
    if (lost !== undefined) return draw(lost);
    const pixels = (index: number) => ({ slot: this.slotOf(index), background: frameBackground(scene, frames[index]!) });
    for (let index = this.next; index < this.toDraw; index += 1) {
      if (!isAnimated(scene, index) || !this.drawn.has(index) || this.encoding.has(index) || (index > 0 && !this.drawn.has(index - 1))) continue;
      this.encoding.add(index);
      return { step: "encode", index, now: pixels(index), ...(index > 0 ? { before: pixels(index - 1) } : {}) };
    }
    if (this.toDraw >= count || this.toDraw >= this.next + this.window) return null;
    this.toDraw += 1;
    return draw(this.toDraw - 1);
  }

  /** Frame `index`, asked for in order. Undefined once the signal aborts or no thread is left to draw it. */
  async take(index: number): Promise<FrameBytes | undefined> {
    for (;;) {
      if (this.signal?.aborted) return undefined;
      if (this.drawn.has(index) && (this.encoded.has(index) || !isAnimated(this.job.scene, index))) break;
      if (!this.threads.size) return undefined;
      await new Promise<void>((resolve) => { this.wake = resolve; });
    }
    const bytes = this.bytes.get(index)!;
    this.bytes.delete(index);
    // The frame after this one is encoded against it, so it stays drawn until that is given out.
    for (const set of [this.drawn, this.encoding, this.encoded]) set.delete(index - 1);
    this.next = index + 1;
    this.assign();
    return bytes;
  }

  /** Stops the threads, whatever they are doing. */
  async close(): Promise<void> {
    this.signal?.removeEventListener("abort", this.aborted);
    const threads = [...this.threads.keys()];
    this.threads.clear();
    await Promise.all(threads.map((thread) => thread.terminate()));
  }
}
