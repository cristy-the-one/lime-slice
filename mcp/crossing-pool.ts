/**
 * An animation's crossing check on several threads (mcp/crossing-worker.ts), a frame at a time. Most animations are
 * checked in a moment on the server's own thread, and how long a scene takes shows only in the checking: near parts that
 * move against each other cost, not parts or triangles. So this thread begins, and hands the rest over once it has
 * worked a while and what is left would keep threads busy. The answers are the same either way (`CrossingTally`).
 */
import type { Worker } from "node:worker_threads";

import { crossingCheck, type CrossingFrame, type CrossingScene, type FrameCrossings } from "../src/pose-crossings.ts";
import type { CrossingRunner } from "../src/pose-anim.ts";
import type { CrossingAnswer } from "./crossing-worker.ts";
import { askedWorkers, serverThread, sharedMeshes, workersFor } from "./frame-pool.ts";

/** This thread checks at least this long, and at least two frames: the first one builds every mesh's tree. */
const ALONE_MS = 400;
/** A thread is worth its start, its modules and its own trees, for this much checking. */
const WORTH_MS = 750;
/** The memory a thread takes, in bytes: its modules, and the trees over the meshes, which are shared. */
const threadBytes = (triangles: number) => 100 * 2 ** 20 + triangles * 150;

export class CrossingPool {
  private readonly signal: AbortSignal | undefined;
  /** Each live thread and the frame it is on. */
  private readonly threads = new Map<Worker, CrossingFrame | null>();
  private readonly queue: CrossingFrame[] = [];
  private begun = false;
  private closed = false;
  private wake: () => void = () => {};
  private heard: (row: FrameCrossings) => void = () => {};
  private readonly aborted = () => void this.close();

  constructor(signal?: AbortSignal) {
    this.signal = signal;
    signal?.addEventListener("abort", this.aborted);
  }

  /** Given to the sampler as `SampleOptions.crossings`. */
  readonly run: CrossingRunner = (scene, count, heard) => {
    this.heard = heard;
    const asked = askedWorkers();
    const check = crossingCheck(scene);
    let done = 0, spent = 0;
    const here = (frame: CrossingFrame) => {
      const from = performance.now();
      heard(check(frame));
      const took = performance.now() - from;
      done += 1;
      spent += took;
      if (asked === null && !this.begun && done >= 2 && spent >= ALONE_MS) this.start(scene, workersFor(Math.floor((count - done) * took / WORTH_MS), threadBytes(trianglesOf(scene))));
    };
    if (asked) this.start(scene, Math.min(asked, count));
    return {
      frame: (frame) => {
        if (!this.threads.size) return here(frame);
        this.queue.push(frame);
        this.assign();
        // Two frames a thread are enough to keep it busy; more would only be held in memory.
        return this.until(() => this.queue.length <= this.threads.size, here);
      },
      end: () => (this.threads.size ? this.until(() => !this.queue.length && [...this.threads.values()].every((frame) => !frame), here) : undefined),
    };
  };

  /** Settles once `ready`, or once the pool is closed. With every thread lost, what is queued is checked by `here`. */
  private async until(ready: () => boolean, here: (frame: CrossingFrame) => void): Promise<void> {
    while (!this.closed && !ready()) {
      if (this.threads.size) await new Promise<void>((resolve) => { this.wake = resolve; });
      else for (const frame of this.queue.splice(0)) here(frame);
    }
  }

  private start(scene: CrossingScene, workers: number): void {
    if (!workers) return;
    this.begun = true;
    const share = sharedMeshes();
    // Only what the check reads: a caller's part can carry more, which would be copied to every thread.
    const parts = scene.parts.map(({ object, name, positions, spring, show }) => ({ object, name, ...(positions ? { positions: share(positions) } : {}), ...(spring ? { spring } : {}), ...(show ? { show } : {}) }));
    for (let k = 0; k < workers; k += 1) {
      const thread = serverThread("crossing-worker", { ...scene, parts } satisfies CrossingScene);
      this.threads.set(thread, null);
      thread.on("message", (answer: CrossingAnswer) => {
        if (!this.threads.has(thread)) return;
        if ("failed" in answer) {
          this.lost(thread, answer.failed);
          void thread.terminate();
          return;
        }
        this.threads.set(thread, null);
        this.heard(answer);
        this.assign();
        this.wake();
      });
      thread.on("error", (err) => this.lost(thread, err instanceof Error ? err.message : String(err)));
      thread.on("exit", (code) => this.lost(thread, `it ended with code ${code}`));
    }
  }

  private assign(): void {
    for (const [thread, busy] of this.threads) {
      if (busy || !this.queue.length) continue;
      const frame = this.queue.shift()!;
      this.threads.set(thread, frame);
      thread.postMessage(frame);
    }
  }

  /** A thread that stopped: its frame is checked by another, in the end by the caller's own thread. */
  private lost(thread: Worker, why: string): void {
    const frame = this.threads.get(thread);
    if (frame === undefined) return;
    this.threads.delete(thread);
    process.stderr.write(`A crossing worker stopped (${why}); ${this.threads.size} left.\n`);
    if (frame) this.queue.unshift(frame);
    this.assign();
    this.wake();
  }

  /** Stops the threads, whatever they are doing. */
  async close(): Promise<void> {
    this.closed = true;
    this.signal?.removeEventListener("abort", this.aborted);
    const threads = [...this.threads.keys()];
    this.threads.clear();
    this.wake();
    await Promise.all(threads.map((thread) => thread.terminate()));
  }
}

const trianglesOf = (scene: CrossingScene) => scene.parts.reduce((sum, part) => sum + (part.positions?.length ?? 0) / 9, 0);
