import { changedRect } from "./animation-rect.ts";
import { chunk, zlibDeflate } from "./png-rgba.ts";

/** Lossless opaque APNG. The first frame doubles as the still image for ordinary PNG readers.
 * The caller can reuse its RGB buffer once the previous call finishes. */
export function apngFrames(width: number, height: number, count: number, fps: number) {
  let previous: Uint8Array | undefined;
  let index = 0;
  checkSize(width, height, count, fps);
  return async (rgb: Uint8Array): Promise<Uint8Array[]> => {
    const parts = await apngFrame(width, height, count, fps, index, rgb, previous);
    previous ??= new Uint8Array(rgb.length);
    previous.set(rgb);
    index++;
    return parts;
  };
}

function checkSize(width: number, height: number, count: number, fps: number): void {
  if (![width, height, count, fps].every(n => Number.isInteger(n) && n > 0) || fps > 65535) {
    throw new Error("Invalid animated PNG dimensions or timing.");
  }
}

/** The chunks `apngFrames` gives frame `index` of `count` when `previous` was the frame before it, from the two alone. */
export async function apngFrame(width: number, height: number, count: number, fps: number, index: number, rgb: Uint8Array, previous?: Uint8Array): Promise<Uint8Array[]> {
  checkSize(width, height, count, fps);
  if (index >= count || rgb.length !== width * height * 3) throw new Error("Invalid animated PNG frame.");
  // The first frame takes one sequence number, its control; every later one takes two, its control and its data.
  let sequence = index ? index * 2 - 1 : 0;
  const parts: Uint8Array[] = [];
  if (!index) {
    const header = new Uint8Array(13), view = new DataView(header.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    header.set([8, 2], 8); // RGB8
    const animation = new Uint8Array(8);
    new DataView(animation.buffer).setUint32(0, count); // zero plays means infinite
    parts.push(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", header), chunk("acTL", animation));
  }
  const rect = changedRect(rgb, previous, width, height, 3);
  const control = new Uint8Array(26), view = new DataView(control.buffer);
  // Keep the previous canvas and replace the rectangle, including any newly exposed background.
  view.setUint32(0, sequence++);
  view.setUint32(4, rect.width);
  view.setUint32(8, rect.height);
  view.setUint32(12, rect.x);
  view.setUint32(16, rect.y);
  view.setUint16(20, 1);
  view.setUint16(22, fps);
  parts.push(chunk("fcTL", control));
  const stride = rect.width * 3 + 1;
  const raw = new Uint8Array(stride * rect.height);
  for (let row = 0; row < rect.height; row++) {
    const start = ((rect.y + row) * width + rect.x) * 3;
    raw.set(rgb.subarray(start, start + stride - 1), row * stride + 1);
  }
  const compressed = await zlibDeflate(raw);
  if (!compressed) throw new Error("Could not compress the animated PNG frame.");
  if (!index) parts.push(chunk("IDAT", compressed));
  else {
    const data = new Uint8Array(4 + compressed.length);
    new DataView(data.buffer).setUint32(0, sequence);
    data.set(compressed, 4);
    parts.push(chunk("fdAT", data));
  }
  if (index + 1 === count) parts.push(chunk("IEND", new Uint8Array()));
  return parts;
}
