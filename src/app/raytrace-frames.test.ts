import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import type { PoseCameraState } from "../pose-view.ts";
import { type FramePass, framePacer, frameSize, raytraceFrames } from "./raytrace-frames.ts";

assert.deepEqual(frameSize(3200, 1200, 0.95), { width: 1600, height: 600 });
assert.deepEqual(frameSize(900, 1800, 0.95), { width: 500, height: 1000 });
assert.deepEqual(frameSize(400, 800, 0.5), { width: 200, height: 400 });
assert.deepEqual(frameSize(100, 550, 0.5), { width: 64, height: 352 });
assert.deepEqual(frameSize(0, 0, 0.5), { width: 0, height: 0 });

// Slow frames make the next ones coarser and quick ones finer, once three agree; the size is kept else, as OptiX needs.
const pace = framePacer();
const after = (...ms: number[]) => { ms.forEach((one) => pace.took(one)); return Number(pace.scale.toFixed(3)); };
assert.deepEqual([after(90), after(25, 90, 90), after(90), after(5, 5, 90, 5, 5), after(5), after(...Array<number>(30).fill(90)), after(...Array<number>(30).fill(5))], [0.5, 0.5, 0.4, 0.4, 0.5, 0.15, 0.5]);

function camera(x: number): PoseCameraState {
  return { eye: [x, 0, 1], target: [0, 0, 0], up: [0, 0, 1], fov: 40 };
}
const told = (x: number, pass: FramePass) => `${x}${pass.moving ? " moving" : pass.start ? ` from ${pass.samples}` : ` +${pass.samples}`}${pass.quiet ? " quiet" : ""}`;

// A frame in flight is never overlapped, and the camera it finds when it lands is the latest.
const calls: string[] = [];
let finish!: (ms: number) => void;
const frames = raytraceFrames((cam, pass) => {
  calls.push(told(cam.eye[0], pass));
  return new Promise<number>((resolve) => { finish = resolve; });
}, (error) => { throw error; }, () => 6);
const land = async (ms: number, then = 5) => { finish(ms); await wait(then); };
frames.update(camera(1));
frames.update(camera(2));
frames.update(camera(3));
await wait(120);
assert.deepEqual(calls, ["1 moving"], "requests for a single scene must never overlap");
await land(5);
assert.deepEqual(calls.slice(1), ["3 moving"], "the latest camera is followed, those between are not");
// At rest the picture comes at 1, 2 and 4 samples and at the goal; lots that took long are split, and the rest is quiet.
for (const ms of [5, 5, 300, 5]) await land(ms);
assert.deepEqual(calls.slice(2), ["3 from 1", "3 +1", "3 +1 quiet", "3 +1"]);
await land(5);
assert.equal(calls.at(-1), "3 +2");
await land(5);
assert.equal(calls.length, 7, "the goal is reached");
// A camera that moves during a lot is followed next, and the picture at rest starts anew.
frames.update(camera(4));
await land(5, 120);
frames.update(camera(5));
await land(5);
await land(5, 120);
assert.deepEqual(calls.slice(7), ["4 moving", "4 from 1", "5 moving", "5 from 1"]);
// Lots stay short where a sample is slow.
await land(400);
assert.equal(calls.at(-1), "5 +1");
frames.stop();
await land(5);
assert.equal(calls.length, 12, "stopping discards what would follow");
console.log("Live RT frame scheduling and viewport sizes passed");
