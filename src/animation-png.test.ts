import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { apngFrames } from "./animation-png.ts";
import { crc32 } from "./png-rgba.ts";

const width = 17, height = 5, count = 5;
const encode = apngFrames(width, height, count, 60);
const canvas = new Uint8Array(width * height * 3);
const rgb = new Uint8Array(canvas.length);
let seq = 0;
for (const [i, at] of [1, 4, 4, 84, 0].entries()) {
  rgb.fill(37); // The capture backend can reuse a single buffer.
  rgb.set([37, 37, 38], at * 3); // a one-channel change below GIF precision
  const parts = await encode(rgb);
  if (!i) assert.deepEqual([...parts.shift()!], [137, 80, 78, 71, 13, 10, 26, 10]);
  const take = (name: string) => {
    const bytes = Buffer.from(parts.shift()!);
    assert.equal(bytes.toString("ascii", 4, 8), name);
    assert.equal(bytes.readUInt32BE(), bytes.length - 12);
    assert.equal(bytes.readUInt32BE(bytes.length - 4), crc32(bytes.subarray(4, -4)));
    return bytes.subarray(8, -4);
  };
  if (!i) {
    assert.equal(take("IHDR")[9], 2);
    assert.deepEqual([...take("acTL")], [0, 0, 0, count, 0, 0, 0, 0]);
  }
  const control = take("fcTL");
  assert.equal(control.readUInt32BE(), seq++);
  const w = control.readUInt32BE(4), h = control.readUInt32BE(8);
  const x = control.readUInt32BE(12), y = control.readUInt32BE(16);
  assert.deepEqual([...control.subarray(20)], [0, 1, 0, 60, 0, 0]);
  if (!i) assert.deepEqual([w, h], [width, height]);
  if (i === 1) assert.deepEqual([x, y, w, h], [1, 0, 4, 1]);
  if (i === 2) assert.equal(w * h, 1);
  const data = take(i ? "fdAT" : "IDAT");
  if (i) assert.equal(data.readUInt32BE(), seq++);
  const raw = inflateSync(data.subarray(i ? 4 : 0));
  for (let row = 0; row < h; row++) {
    const start = row * (1 + w * 3);
    assert.equal(raw[start], 0);
    canvas.set(raw.subarray(start + 1, start + 1 + w * 3), ((y + row) * width + x) * 3);
  }
  assert.deepEqual(canvas, rgb);
  if (i === count - 1) take("IEND");
  assert.equal(parts.length, 0);
}
await assert.rejects(encode(canvas));
console.log("animation-png: lossless motion, timing, holds and chunk order passed");
