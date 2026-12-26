/**
 * An animation's crossing check on worker threads (mcp/crossing-pool.ts), against the same check on the caller's own
 * thread. The made-up stage of the frame tests, its parts pushed together until many of them cross.
 *
 * - The warnings are the same with no thread, one, or several, and in whatever order the frames are answered.
 * - A short check starts no thread; a cancel ends one that runs; a lost thread's frame is checked by another, and with
 *   all of them lost by the caller.
 * - The installed server's bundle finds its worker.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { build } from "esbuild";

import { type AnimationResult, sampleAnimation, sampleAnimationSteps } from "../src/pose-anim.ts";
import { madeStage } from "./bench/made-stage.ts";
import { CrossingPool } from "./crossing-pool.ts";
import { workersFor } from "./frame-pool.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) { console.log(`ok   ${name}`); return; }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

const stage = madeStage({ size: 0.3, seconds: 3, fps: 8 });
const crowd = { ...stage.assembly, members: stage.assembly.members.map((row) => (row.parent === null ? row : { ...row, offset: row.offset.map((mm) => mm * 0.45) as typeof row.offset })) };
const alone = sampleAnimation(stage.animation, crowd, stage.poseOf, stage.parts) as AnimationResult;
const moving = alone.warnings.filter((row) => row.pair && !row.atRest).length, atRest = alone.warnings.filter((row) => row.atRest).length;
check("the crowded stage crosses in both ways", moving >= 5 && atRest >= 5, { moving, atRest });

type Made = { new (signal?: AbortSignal): Pick<CrossingPool, "run" | "close"> };
/** The stage's warnings as the server samples them, with this many threads; null when `signal` ended it first. */
async function warned(workers: string | undefined, signal?: AbortSignal, Pool: Made = CrossingPool): Promise<string | null> {
  if (workers === undefined) delete process.env.LIME_MCP_FRAME_WORKERS;
  else process.env.LIME_MCP_FRAME_WORKERS = workers;
  const pool = new Pool(signal);
  try {
    const steps = sampleAnimationSteps(stage.animation, crowd, stage.poseOf, stage.parts, { crossings: pool.run });
    for (;;) {
      const step = steps.next();
      if (step.done) return JSON.stringify((step.value as AnimationResult).warnings);
      await step.value.wait;
      if (signal?.aborted) return null;
    }
  } finally {
    await pool.close();
  }
}
const same = JSON.stringify(alone.warnings);

/** Runs `work` with each frame sent to a thread passing through `on`, which sends it, late or not at all. Counts the threads it met. */
async function sending<T>(on: (thread: Worker, send: () => void) => void, work: () => Promise<T>): Promise<{ value: T; threads: number }> {
  const post = Worker.prototype.postMessage, met = new Set<Worker>();
  Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<typeof post>) { met.add(this); on(this, () => post.apply(this, args)); };
  try { return { value: await work(), threads: met.size }; } finally { Worker.prototype.postMessage = post; }
}

for (const workers of ["0", "1", "3"]) {
  const { value, threads } = await sending((_, send) => send(), () => warned(workers));
  check(`${workers} threads give the same warnings`, value === same && threads === Number(workers), { threads, value: value?.slice(0, 300) });
}
{
  let sent = 0;
  const { value } = await sending((_, send) => { sent += 1; if (sent % 3 === 1) setTimeout(send, 60); else send(); }, () => warned("3"));
  check("frames answered out of their order give the same warnings", value === same);
}
{
  const { value, threads } = await sending((_, send) => send(), () => warned(undefined));
  check("a check of a moment starts no thread", value === same && threads === 0, threads);
}
for (const deaths of [1, 3]) {
  let left = deaths, sent = 0;
  const { value } = await sending((thread, send) => { if ((sent += 1) > 4 && left > 0) { left -= 1; void thread.terminate(); } else send(); }, () => warned("3"));
  check(`${deaths} of 3 threads lost: the same warnings`, left === 0 && value === same, left);
}
{
  // Threads that never answer stand for a frame that takes long.
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const from = performance.now();
  const { value } = await sending(() => {}, () => warned("2", stop.signal));
  check("a cancel while the threads work is heard at once", value === null && performance.now() - from < 5000, performance.now() - from);
}
{
  const GB = 2 ** 30;
  check("threads for the work there is, a third of the cores and half of the memory left", workersFor(1, GB, 24, 64 * GB) === 0 && workersFor(3, GB, 24, 64 * GB) === 3 && workersFor(99, GB, 24, 64 * GB) === 16 && workersFor(99, GB, 24, 8 * GB) === 4);
}

// --- The installed server: its workers beside it.
{
  const root = fileURLToPath(new URL("..", import.meta.url)), dir = mkdtempSync(join(tmpdir(), "lime-crossing-pool-"));
  const bundled = spawnSync(process.execPath, ["tools/mcp/bundle.mjs", dir], { cwd: root, encoding: "utf8" });
  check("the bundle has the crossing worker, and the server names it", bundled.status === 0 && existsSync(join(dir, "crossing-worker.mjs")) && /serverThread\d*\("crossing-worker"/.test(readFileSync(join(dir, "server.mjs"), "utf8")), bundled.stderr);
  await build({ entryPoints: [join(root, "mcp", "crossing-pool.ts")], bundle: true, platform: "node", format: "esm", target: "node22", outfile: join(dir, "crossing-pool.mjs"), logLevel: "warning" });
  const { CrossingPool: Installed } = await import(pathToFileURL(join(dir, "crossing-pool.mjs")).href) as { CrossingPool: Made };
  // A thread that did not start would leave its frames to the caller's own thread: it says so on stderr.
  const said: string[] = [], write = process.stderr.write;
  process.stderr.write = ((text: string) => { said.push(String(text)); return true; }) as typeof process.stderr.write;
  const value = await warned("2", undefined, Installed).finally(() => { process.stderr.write = write; });
  check("its threads give the same warnings", value === same && said.length === 0, said);
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("crossing-pool: ok");
