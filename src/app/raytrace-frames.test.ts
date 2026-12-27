import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import type { PoseCameraState } from "../pose-view.ts";
import { frameSize, raytraceFrames } from "./raytrace-frames.ts";

assert.deepEqual(frameSize(3200, 1200, true), { width: 1600, height: 600 });
assert.deepEqual(frameSize(900, 1800, true), { width: 500, height: 1000 });
assert.deepEqual(frameSize(400, 800, false), { width: 200, height: 400 });
assert.deepEqual(frameSize(100, 550, false), { width: 64, height: 352 });
assert.deepEqual(frameSize(0, 0, false), { width: 0, height: 0 });

function camera(x: number): PoseCameraState {
  return { eye: [x, 0, 1], target: [0, 0, 0], up: [0, 0, 1], fov: 40 };
}

// Keep the interactive frame in flight until the settle timer fires.
const calls: [number, boolean][] = [];
let finish!: () => void;
const frames = raytraceFrames((cam, refine) => {
  calls.push([cam.eye[0], refine]);
  return new Promise<void>((resolve) => { finish = resolve; });
}, (error) => { throw error; });
frames.update(camera(1));
frames.update(camera(2));
frames.update(camera(3));
await wait(200);
assert.deepEqual(calls, [[1, false]], "requests for a single scene must never overlap");
finish();
await Promise.resolve();
assert.deepEqual(calls, [[1, false], [3, true]], "the latest camera keeps its refinement");

frames.update(camera(4));
frames.stop();
finish();
await Promise.resolve();
assert.equal(calls.length, 2, "stopping discards work waiting behind the in-flight frame");
console.log("Live RT frame scheduling and viewport sizes passed");
