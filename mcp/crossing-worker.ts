/**
 * A thread that checks animation frames for parts that cross, for mcp/crossing-pool.ts. The scene arrives once, its
 * meshes in shared memory; each message is one frame, answered with its crossings or with why the check failed.
 */
import { parentPort, workerData } from "node:worker_threads";

import { crossingCheck, type CrossingFrame, type CrossingScene, type FrameCrossings } from "../src/pose-crossings.ts";

export type CrossingAnswer = FrameCrossings | { failed: string };

if (!parentPort) throw new Error("The crossing worker needs the thread that started it.");
const port = parentPort;
const check = crossingCheck(workerData as CrossingScene);

port.on("message", (frame: CrossingFrame) => {
  let answer: CrossingAnswer;
  try {
    answer = check(frame);
  } catch (err) {
    answer = { failed: err instanceof Error ? err.message : String(err) };
  }
  port.postMessage(answer);
});
