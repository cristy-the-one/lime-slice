/**
 * How long pose_animate takes to draw and write its frames, on the made-up stage of 181 parts (mcp/bench/made-stage.ts).
 * The writer runs as the tool runs it, into a temporary folder: a GIF, an Animated PNG and numbered PNGs. Each run
 * prints a hash of every byte it wrote, which must not depend on the number of workers.
 * Run: node --experimental-strip-types mcp/bench/animation-frames.ts [frames] [workers ...]
 * `workers` as in LIME_MCP_FRAME_WORKERS, 0 for none, or "auto" for the server's own choice (the default).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { join } from "node:path";

import { type AnimationResult, sampleAnimation } from "../../src/pose-anim.ts";
import type { Session } from "../session.ts";
import { animationMethods } from "../session/animation.ts";
import { madeStage } from "./made-stage.ts";

const [frames = "48", ...asked] = process.argv.slice(2);
const fps = 24, count = Math.max(2, Math.floor(Number(frames)));
// The keys stand on half seconds, so the film ends on the first of them that gives at least `count` frames.
const stage = madeStage({ seconds: Math.ceil((count - 1) / fps * 2) / 2, fps });
const from = performance.now();
const sampled = sampleAnimation(stage.animation, stage.assembly, stage.poseOf, stage.parts) as AnimationResult;
console.log(`${stage.parts.length} parts, ${stage.triangles} triangles, ${sampled.frames.length} frames at 1024 px; ${cpus()[0]?.model.trim()}, ${availableParallelism()} threads, Node ${process.version}`);
console.log(`posing and crossing check: ${((performance.now() - from) / sampled.frames.length).toFixed(0)} ms a frame`);

for (const workers of asked.length ? asked : ["auto"]) {
  const folder = mkdtempSync(join(tmpdir(), "lime-frames-"));
  process.env.LIME_MCP_WORKSPACE = folder;
  if (workers === "auto") delete process.env.LIME_MCP_FRAME_WORKERS;
  else process.env.LIME_MCP_FRAME_WORKERS = workers;
  let first = 0, peak = 0;
  // The longest the server's own thread went without a turn of its event loop, which is how long another call waits.
  let last = performance.now(), held = 0;
  const pulse = setInterval(() => {
    held = Math.max(held, performance.now() - last);
    last = performance.now();
    peak = Math.max(peak, process.memoryUsage.rss());
  }, 5);
  const began = performance.now();
  const session = { noteStage: () => { first ||= performance.now() - began; } } as unknown as Session;
  const answer = await animationMethods.writeAnimationFrames.call(session, sampled, stage.parts, { out: { gif: "stage.gif", apng: "stage.apng", frames: "stage" }, longEdge: 1024, background: [248, 248, 255] });
  const ms = performance.now() - began;
  clearInterval(pulse);
  if (!("files" in answer)) throw new Error(JSON.stringify(answer));
  const hash = createHash("sha256");
  for (const name of readdirSync(folder, { recursive: true }).map(String).sort()) if (statSync(join(folder, name)).isFile()) hash.update(readFileSync(join(folder, name)));
  rmSync(folder, { recursive: true, force: true });
  console.log(`workers ${workers.padStart(4)}: ${(ms / 1000).toFixed(1)} s, ${(ms / sampled.frames.length).toFixed(0)} ms a frame, first frame after ${(first / 1000).toFixed(1)} s, thread held ${held.toFixed(0)} ms at most, ${(peak / 2 ** 30).toFixed(1)} GB, sha256 ${hash.digest("hex").slice(0, 16)}`);
}
