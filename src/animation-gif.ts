import { changedRect } from "./animation-rect.ts";

/** Animated GIF with one fixed RGB palette for its frames; one entry of it can hold an exact background colour. */
type Rgb = readonly [number, number, number];
/** `background`: this frame's own, when it is not the one the head was written with. The frame then brings its palette. */
export interface GifFrame { rgb: Uint8Array; delayCs: number; background?: Rgb }

/** A compact LZW stream. GIF codes are packed least-significant bit first. */
function compress(indices: Uint8Array): number[] {
  const clear = 256, stop = 257;
  let next = 258, width = 9, bits = 0, count = 0;
  const bytes: number[] = [];
  // A hold repaints one pixel and never enters the dictionary loop.
  // At most 3838 phrases between clears. Pack a 20-bit prefix/byte pair and its
  // 12-bit code in each slot. Zero is free because codes start at 258.
  const dict = new Uint32Array(indices.length === 1 ? 0 : 8192);
  const emit = (code: number) => {
    bits |= code << count; count += width;
    while (count >= 8) { bytes.push(bits & 255); bits >>>= 8; count -= 8; }
  };
  emit(clear);
  let current = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const byte = indices[i]!, pair = current * 256 + byte;
    let slot = Math.imul(pair, 0x9e3779b1) >>> 19;
    while (dict[slot] && (dict[slot]! >>> 12) !== pair) slot = (slot + 1) & 8191;
    if (dict[slot]) { current = dict[slot]! & 4095; continue; }
    emit(current);
    if (next < 4096) {
      dict[slot] = (pair << 12) | next++;
      // The decoder adds its corresponding entry after the next code, one behind the encoder.
      if (next > (1 << width) && width < 12) width++;
    } else {
      emit(clear); dict.fill(0); next = 258; width = 9;
    }
    current = byte;
  }
  emit(current);
  // Reading the final phrase can also grow the decoder's table across a width boundary.
  if (next === (1 << width) && width < 12) width++;
  emit(stop);
  if (count) bytes.push(bits & 255);
  return bytes;
}

const paletteIndex = (r: number, g: number, b: number) => (r & 0xe0) | ((g & 0xe0) >> 3) | (b >> 6);
/** The fixed 3/3/2 palette, with the entry `background` falls in made exactly that colour. */
function paletteBytes(background?: Rgb): Uint8Array {
  const out = new Uint8Array(768);
  for (let i = 0; i < 256; i++) out.set([Math.round(((i >> 5) & 7) * 255 / 7), Math.round(((i >> 2) & 7) * 255 / 7), Math.round((i & 3) * 255 / 3)], i * 3);
  if (background) out.set(background, paletteIndex(background[0], background[1], background[2]) * 3);
  return out;
}

/**
 * The GIF's head: the screen, the one shared palette and the loop block. The palette is the fixed 3/3/2 one, with the
 * entry `background` falls in made exactly that colour, so it depends on no frame: an encoder can write the head first
 * and each frame as it is drawn, holding one frame at a time.
 */
export function gifHead(width: number, height: number, background?: Rgb): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 65535 || height > 65535) throw new Error("GIF needs valid dimensions.");
  const bytes: number[] = [];
  const byte = (...v: number[]) => { for (const one of v) bytes.push(one); };
  const word = (v: number) => byte(v & 255, (v >>> 8) & 255);
  byte(...new TextEncoder().encode("GIF89a")); word(width); word(height); byte(0xf7, 0, 0);
  byte(...paletteBytes(background));
  byte(0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
  return Uint8Array.from(bytes);
}

/** One frame of a GIF that `gifHead` began: its delay, its image, and its LZW data in blocks of 255. */
export function gifFrame(width: number, height: number, frame: GifFrame): Uint8Array {
  return gifFrames(width, height)(frame);
}

/** A frame as the encoder reads it: its palette indices, its own background and its delay. */
interface Indexed { indices: Uint8Array; own: Rgb | undefined; delay: number }

function indexed(width: number, height: number, head: Rgb | undefined, frame: GifFrame): Indexed {
  if (frame.rgb.length !== width * height * 3 || !Number.isFinite(frame.delayCs) || frame.delayCs < 0 || frame.delayCs > 65535) throw new Error("GIF frame dimensions or delay are invalid.");
  const indices = new Uint8Array(width * height);
  for (let i = 0; i < indices.length; i++) indices[i] = paletteIndex(frame.rgb[3 * i]!, frame.rgb[3 * i + 1]!, frame.rgb[3 * i + 2]!);
  return { indices, own: frame.background ?? head, delay: Math.round(frame.delayCs) };
}

function indexedBlock(width: number, height: number, head: Rgb | undefined, now: Indexed, before: Indexed | undefined): Uint8Array {
  const rect = changedRect(now.indices, before && String(before.own) === String(now.own) ? before.indices : undefined, width, height, 1);
  return imageBlock(now.indices, width, rect, now.delay, String(now.own) === String(head) ? undefined : paletteBytes(now.own));
}

/**
 * Keep the last palette indices. Disposal 1 retains the canvas outside the next opaque rectangle. `head` is the background
 * `gifHead` was given: a frame with another one is written whole, with a palette that holds its own exactly.
 */
export function gifFrames(width: number, height: number, head?: Rgb) {
  let previous: Indexed | undefined;
  return (frame: GifFrame): Uint8Array => {
    const now = indexed(width, height, head, frame), out = indexedBlock(width, height, head, now, previous);
    previous = now;
    return out;
  };
}

/** The bytes `gifFrames` gives `frame` when `before` was the frame before it (none: the first), from the two alone. */
export function gifFrameAfter(width: number, height: number, head: Rgb | undefined, frame: GifFrame, before?: GifFrame): Uint8Array {
  return indexedBlock(width, height, head, indexed(width, height, head, frame), before && indexed(width, height, head, before));
}

function imageBlock(indices: Uint8Array, stride: number, rect: ReturnType<typeof changedRect>, delay: number, palette?: Uint8Array): Uint8Array {
  const { x, y, width, height } = rect;
  let pixels = indices;
  if (width === stride) pixels = indices.subarray(y * stride, (y + height) * stride);
  else {
    pixels = new Uint8Array(width * height);
    for (let row = 0; row < height; row++) {
      const start = (y + row) * stride + x;
      pixels.set(indices.subarray(start, start + width), row * width);
    }
  }
  const compressed = compress(pixels);
  const blocks = Math.ceil(compressed.length / 255);
  const own = palette?.length ?? 0;
  const out = new Uint8Array(8 + 10 + own + 1 + compressed.length + blocks + 1);
  // 0x87: a palette of 256 colours of this image's own follows.
  out.set([0x21, 0xf9, 4, 4, delay & 255, (delay >>> 8) & 255, 0, 0, 0x2c, x & 255, x >>> 8, y & 255, y >>> 8, width & 255, (width >>> 8) & 255, height & 255, (height >>> 8) & 255, palette ? 0x87 : 0]);
  if (palette) out.set(palette, 18);
  out[18 + own] = 8;
  let at = 19 + own;
  for (let from = 0; from < compressed.length; from += 255) {
    const part = compressed.slice(from, from + 255);
    out[at++] = part.length;
    out.set(part, at);
    at += part.length;
  }
  out[at] = 0;
  return out;
}

/** The byte that ends a GIF. */
export const GIF_END = Uint8Array.of(0x3b);

/**
 * Encode opaque RGB frames using a consistent 3/3/2-bit colour palette. With `background`, the palette entry that colour
 * falls in becomes exactly that colour, so background pixels decode unchanged. Other pixels in the same entry take it
 * too: they are already within one quantisation step of it. The same bytes as `gifHead`, a `gifFrames` stream and `GIF_END`.
 */
export function animatedGif(width: number, height: number, frames: readonly GifFrame[], background?: Rgb): Uint8Array {
  if (!frames.length) throw new Error("GIF needs a nonempty set of frames with valid dimensions.");
  const parts = [gifHead(width, height, background), ...frames.map(gifFrames(width, height, background)), GIF_END];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
