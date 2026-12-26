import assert from "node:assert/strict";
import { decodePreviewMeshFrame } from "./preview-frame.ts";

function encodeFrame(meta: Record<string, unknown>, positions: Float32Array): ArrayBuffer {
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const pad = (4 - (header.length % 4)) % 4;
  const buf = new ArrayBuffer(8 + header.length + pad + positions.byteLength);
  const bytes = new Uint8Array(buf);
  bytes.set([0x4c, 0x4d, 0x50, 0x31], 0);
  new DataView(buf).setUint32(4, header.length, true);
  bytes.set(header, 8);
  new Uint8Array(buf, 8 + header.length + pad).set(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength));
  return buf;
}

// Round-trip across all four header-length mod-4 alignments (0, 1, 2, 3) with seatMm and note.
const pts = new Float32Array([1.5, -2.25, 0, 10, 20, 30, -0.5, 4.75, 12.125]);
for (const note of ["", "a", "ab", "abc", "abcd"]) {
  const frame = encodeFrame({ seatMm: 0.375, note: note || null }, pts);
  const out = decodePreviewMeshFrame(frame);
  assert.equal(out.seatMm, 0.375);
  assert.equal(out.note, note ? note : undefined);
  assert.deepEqual(Array.from(out.positions), Array.from(pts));
}

// Rejects bad magic or truncated payload.
assert.throws(() => decodePreviewMeshFrame(new ArrayBuffer(4)));
assert.throws(() => decodePreviewMeshFrame(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]).buffer));
assert.throws(() => decodePreviewMeshFrame(encodeFrame({ seatMm: 0 }, pts).slice(0, -2)));

console.log("preview-frame tests passed");
