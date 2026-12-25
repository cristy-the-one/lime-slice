/**
 * Old shapes, packed. An undo step holds every shape it can bring back, and a recipe that redraws 260 parts makes 260 of
 * them a run: 151 MB a step, 6 GB for 40 steps (measured 2026-12-25). What no part shows now is deflated, a fifth of the
 * size and less, and comes back byte for byte. Packing runs on the browser's own thread for it; unpacking is at once,
 * since Undo does not wait. A binary STL's positions are in its file, so they are not kept twice.
 */
import type { inflateSync } from "fflate";

import { through } from "./pack-bytes.ts";

export interface PackedMesh {
  /** The file's bytes, deflated. */
  file: Uint8Array;
  fileSize: number;
  /** The positions, deflated, or null when they are the ones in the STL. */
  positions: Uint8Array | null;
  count: number;
}

let inflate: typeof inflateSync | null = null;

const deflated = (bytes: Uint8Array) => through(bytes, new CompressionStream("deflate-raw"));

/** Whether `positions` are exactly the corners in this binary STL, in its order. */
export function inStl(bytes: Uint8Array, positions: Float32Array): boolean {
  const triangles = positions.length / 9;
  if (!Number.isInteger(triangles) || bytes.byteLength !== 84 + triangles * 50) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(80, true) !== triangles) return false;
  for (let t = 0; t < triangles; t += 1) {
    for (let k = 0; k < 9; k += 1) if (!Object.is(view.getFloat32(96 + t * 50 + k * 4, true), positions[t * 9 + k])) return false;
  }
  return true;
}

/** The corners in a binary STL, in its order. */
export function stlPositions(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangles = view.getUint32(80, true), out = new Float32Array(triangles * 9);
  for (let t = 0; t < triangles; t += 1) for (let k = 0; k < 9; k += 1) out[t * 9 + k] = view.getFloat32(96 + t * 50 + k * 4, true);
  return out;
}

export async function packMesh(bytes: ArrayBuffer, positions: Float32Array): Promise<PackedMesh> {
  // Loaded with the first shape that is packed, so it is there for the first that is unpacked.
  inflate ??= (await import("fflate")).inflateSync;
  const own = !inStl(new Uint8Array(bytes), positions);
  return {
    file: await deflated(new Uint8Array(bytes)),
    fileSize: bytes.byteLength,
    positions: own ? await deflated(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength)) : null,
    count: positions.length,
  };
}

export function unpackMesh(packed: PackedMesh): { bytes: ArrayBuffer; sourcePos: Float32Array } {
  if (!inflate) throw new Error("A shape was packed without its unpacker.");
  const file = inflate(packed.file, { out: new Uint8Array(packed.fileSize) });
  if (!packed.positions) return { bytes: file.buffer as ArrayBuffer, sourcePos: stlPositions(file) };
  const sourcePos = new Float32Array(packed.count);
  inflate(packed.positions, { out: new Uint8Array(sourcePos.buffer) });
  return { bytes: file.buffer as ArrayBuffer, sourcePos };
}
