/**
 * A thread that draws and encodes animation frames for mcp/frame-pool.ts. The scene arrives once, with the meshes and
 * the pixel slots in shared memory. Each message asks for one step of one frame and is answered with that frame's number,
 * or with why the step failed. The pool gives a thread one step at a time and writes the files itself.
 */
import { parentPort, workerData } from "node:worker_threads";

import { type DrawFrame, drawFrame, encodeFrame, type FrameBytes, type FramePixels, type FrameScene } from "./frame-draw.ts";

/** `slots` hold drawn pixels, a frame each: whichever thread encodes a frame reads it and the one before it there. */
export interface FrameWorkerData { scene: FrameScene; slots: Uint8Array[] }
export type FrameTask =
  | { step: "draw"; index: number; frame: DrawFrame; slot: number }
  | { step: "encode"; index: number; now: SlotPixels; before?: SlotPixels };
export interface SlotPixels { slot: number; background: [number, number, number] }
export type FrameAnswer = { index: number; step: FrameTask["step"]; bytes: FrameBytes } | { index: number; step: FrameTask["step"]; failed: string };

if (!parentPort) throw new Error("The frame worker needs the thread that started it.");
const port = parentPort;
const { scene, slots } = workerData as FrameWorkerData;
const pixels = ({ slot, background }: SlotPixels): FramePixels => ({ rgb: slots[slot]!, background });

async function run(task: FrameTask): Promise<FrameBytes> {
  if (task.step === "encode") return encodeFrame(scene, task.index, pixels(task.now), task.before && pixels(task.before));
  const { png, rgb } = drawFrame(scene, task.index, task.frame);
  if (rgb && slots.length) slots[task.slot]!.set(rgb);
  return png ? { png } : {};
}

port.on("message", (task: FrameTask) => {
  const { index, step } = task;
  run(task).then(
    (bytes) => port.postMessage({ index, step, bytes } satisfies FrameAnswer, [bytes.png, bytes.gif, ...(bytes.apng ?? [])].flatMap((one) => (one ? [one.buffer as ArrayBuffer] : []))),
    (err: unknown) => port.postMessage({ index, step, failed: err instanceof Error ? err.message : String(err) } satisfies FrameAnswer),
  );
});
