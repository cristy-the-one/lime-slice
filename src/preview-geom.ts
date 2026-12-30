/** Compact point records for the 3D preview. Built off the main thread, expanded into beads by the shader. */

import type { PathColumns } from "./preview-wire";
import type { BeadLayout } from "./preview-draw";

/** One preview layer as the engine sends it: paths in columns, not one object per point. */
export interface WireLayer {
  index: number;
  z: number;
  height?: number;
  paths: PathColumns;
}

/** Fraction of bead half-width kept as the bright face. The rest is the dark margin. */
export const INNER_HALF_SCALE = 0.78;
export const MARGIN_SHADE = 0.6;
/** Set in a point's speed word on odd layers, so the shader can alternate their brightness. */
export const ODD_LAYER_BIT = 0x8000;

/** Kind slots the preview shader can color and hide. Later kinds share the last slot. */
export const MAX_KINDS = 32;

/**
 * Layers per chunk, by engine layer index. A patch re-uploads only the chunks
 * it touches, and every chunk costs a few draw calls per frame.
 */
export const CHUNK_LAYERS = 32;

/** u16 words per point in `PointRun.style`. */
export const STYLE_WORDS = 4;
/** Blend weight steps in the low bits of the first style word; the kind slot sits above them. */
export const WEIGHT_STEPS = 2047;
export const KIND_SHIFT = 2048;

/** Marks kind slots the preview should hide. One slot per kind name, so hiding thin wall leaves gap fill drawn. */
export function fillHiddenKindMask(mask: Float32Array, kinds: readonly string[], hidden: ReadonlySet<string>) {
  mask.fill(0);
  const n = Math.min(kinds.length, mask.length);
  for (let i = 0; i < n; i++) {
    if (hidden.has(kinds[i])) mask[i] = 1;
  }
}

/** Machine XY + nozzle Z → scene, matching the centered preview (Y up). */
export function scenePoint(x: number, y: number, z: number, cx: number, cy: number): [number, number, number] {
  return [x - cx, z, -(y - cy)];
}

export function meshCenter(min: number[], max: number[]): { cx: number; cy: number } {
  return { cx: (min[0] + max[0]) / 2, cy: (min[1] + max[1]) / 2 };
}

export type Vec3 = [number, number, number];

/**
 * Scene normal of a printed layer, pointing the way layers stack. A flat bed's layers stack
 * straight up. A belt's nozzle plane leans its top toward print +Y (scene −Z), so its layers
 * stack along print (0, −sin a, cos a), scene (0, cos a, sin a), as the engine's `lab` turns them.
 */
export function layerUp(beltAngleDeg: number | null): Vec3 {
  if (beltAngleDeg == null) return [0, 1, 0];
  const a = (Math.min(80, Math.max(10, beltAngleDeg)) * Math.PI) / 180;
  return [0, Math.cos(a), Math.sin(a)];
}

/**
 * The bead box the preview shader draws for the segment `a` to `b`, in scene space: the top face
 * lies in the layer plane, `half` to each side across the run, and the bead hangs `height` below
 * it along `up`. Eight corners, `a`'s four then `b`'s, each end's side +1 before side −1 and top
 * before bottom. The vertex shader computes the same points.
 */
export function beadCorners(a: Vec3, b: Vec3, half: number, height: number, up: Vec3): Vec3[] {
  const run: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const lift = run[0] * up[0] + run[1] * up[1] + run[2] * up[2];
  const along: Vec3 = [run[0] - up[0] * lift, run[1] - up[1] * lift, run[2] - up[2] * lift];
  const len = Math.hypot(along[0], along[1], along[2]);
  const side: Vec3 = len > 0
    ? [(up[1] * along[2] - up[2] * along[1]) / len, (up[2] * along[0] - up[0] * along[2]) / len, (up[0] * along[1] - up[1] * along[0]) / len]
    : [0, 0, 0];
  const out: Vec3[] = [];
  for (const end of [a, b]) {
    for (const s of [1, -1]) {
      for (const drop of [0, 1]) {
        out.push([0, 1, 2].map((k) => end[k] + side[k] * half * s - up[k] * height * drop) as Vec3);
      }
    }
  }
  return out;
}

/** Half the flat top of a rounded bead, as a part of its half width. The sides fall from it to half height. */
const ROUND_TOP = 0.62;

/**
 * A rounded bead: six points round, from the flat top out to the sides at half height and back in underneath, and a far
 * end that carries the same shape round in three steps of 60°. The next bead of the path starts inside that round end,
 * so a bend is closed; the shader draws a path's last one back by as much, so the path is no longer than it prints. The
 * near end is square: only a path's first bead shows it. Four numbers a corner: the segment's
 * end, the half widths across, the bead heights down, and the half widths past the end.
 */
export function roundBead(): { corners: number[]; index: number[] } {
  const corners: number[] = [];
  const index: number[] = [];
  /** The rings of the shape: how far out and how far down. */
  const rows = [[ROUND_TOP, 0], [1, 0.5], [ROUND_TOP, 1]] as const;
  // Once round the bead seen from above: the far end's half circle, then the two corners of the near end.
  const around: [number, number, number][] = [];
  for (let k = 0; k < 4; k++) {
    const angle = ((90 - 60 * k) * Math.PI) / 180;
    around.push([1, Math.sin(angle), Math.cos(angle)]);
  }
  around.push([0, -1, 0], [0, 1, 0]);
  for (const [out, down] of rows) for (const [end, side, past] of around) corners.push(end, side * out, down, past * out);
  const n = around.length;
  for (let row = 0; row + 1 < rows.length; row++) for (let i = 0; i < n; i++) {
    const a = row * n + i, b = row * n + ((i + 1) % n);
    index.push(a, b, a + n, b, b + n, a + n);
  }
  const under = (rows.length - 1) * n;
  for (let i = 1; i + 1 < n; i++) {
    index.push(0, i + 1, i);
    index.push(under, under + i, under + i + 1);
  }
  return { corners, index };
}

/**
 * Path points in print order. `xyz` is each point in scene space. `style` is
 * `STYLE_WORDS` u16 per point describing the segment that starts there:
 * `[kind slot * KIND_SHIFT + blend weight * WEIGHT_STEPS, speed * 10 + ODD_LAYER_BIT on odd layers, half width µm, bead height µm]`.
 * A path's last point has all zeros, so no segment joins it to the next path.
 */
export interface PointRun {
  xyz: Float32Array;
  style: Uint16Array;
  /** First point of each layer of the chunk, then the point count. */
  at: Int32Array;
}

/** Consecutive layers of one plate object sharing one set of GPU buffers, in that object's part frame. */
export interface PreviewChunk {
  /** Plate object index. Each object is drawn under its own offset. */
  object: number;
  /** Engine index of each layer, in order. */
  indices: number[];
  beads: PointRun;
  /** Kind-grouped bead layout precomputed in the geometry worker when available. */
  laid?: BeadLayout;
  travel: PointRun;
}

/**
 * The 3D preview of a slice. Kind slots, blend weight, and speed go to the
 * shader as numbers, so color mode and hidden kinds change without a rebuild.
 */
export interface PreviewGeometry {
  /** Kind name per slot. */
  kinds: string[];
  chunks: PreviewChunk[];
}

export function chunkKey(index: number): number {
  return Math.floor(index / CHUNK_LAYERS);
}

/** Plate objects a preview's layers draw: one more than the highest object index, at least one. */
export function objectCount(layers: readonly WireLayer[]): number {
  let n = 1;
  for (const layer of layers) for (const o of layer.paths.object ?? []) n = Math.max(n, o + 1);
  return n;
}

/**
 * `kinds` seeds the kind slots, so the result can be spliced into geometry built with that table.
 * `objects` is the plate's object count; every object gets a chunk for every layer range, empty or not.
 *
 * Each path is counted once and copied once. Kind slots stay in the old order: every range of
 * object 0 before object 1, so an earlier object's later layer still claims a name first.
 */
export function buildWirePreview(msg: { layers: WireLayer[]; min: number[]; max: number[]; kinds?: readonly string[]; objects?: number }): PreviewGeometry {
  const kinds = [...(msg.kinds ?? [])];
  const { cx, cy } = meshCenter(msg.min, msg.max);
  const layers = msg.layers;
  const objects = Math.max(msg.objects ?? 1, objectCount(layers));
  const slots = objectSlots(objects);
  if (slots === 0) return { kinds, chunks: [] };
  const ranges: WireLayer[][] = [];
  for (let i = 0; i < layers.length;) {
    const key = chunkKey(layers[i].index);
    let j = i + 1;
    while (j < layers.length && chunkKey(layers[j].index) === key) j++;
    ranges.push(layers.slice(i, j));
    i = j;
  }
  const introduced: string[][] = Array.from({ length: slots }, () => []);
  const seen: Array<Set<string>> = Array.from({ length: slots }, () => new Set());
  const counted = ranges.map((range) => countLayerRange(range, objects, introduced, seen));
  for (const names of introduced) for (const name of names) assignSlot(kinds, name);
  const built = counted.map((range) => buildChunksForLayerRange(range, kinds, cx, cy));
  const chunks: PreviewChunk[] = [];
  for (let object = 0; object < slots; object++) for (const group of built) chunks.push(group[object]);
  return { kinds, chunks };
}

function assignSlot(kinds: string[], kind: string): number {
  let i = kinds.indexOf(kind);
  if (i < 0 && kinds.length < MAX_KINDS) i = kinds.push(kind) - 1;
  return i < 0 ? MAX_KINDS - 1 : i;
}

/** How many integer object slots `for (object = 0; object < objects; object++)` visits. */
function objectSlots(objects: number): number {
  return objects > 0 ? Math.ceil(objects) : 0;
}

/** Index the per-object scan would draw, or -1 when that path matched no slot. */
function objectSlot(raw: number | undefined, objects: number): number {
  const obj = raw ?? 0;
  if (obj < 0 || obj >= objects || !Number.isInteger(obj)) return -1;
  return obj;
}

interface RangeCounts {
  layers: WireLayer[];
  objects: number;
  travelSlot: Int32Array;
  beadAt: Int32Array[];
  travelAt: Int32Array[];
}

/** One pass over the range: point counts per object, and the kind names each object introduces. */
function countLayerRange(layers: WireLayer[], objects: number, introduced: string[][], seen: Array<Set<string>>): RangeCounts {
  const slots = introduced.length;
  const travelSlot = new Int32Array(layers.length);
  const beadAt = Array.from({ length: slots }, () => new Int32Array(layers.length + 1));
  const travelAt = Array.from({ length: slots }, () => new Int32Array(layers.length + 1));
  for (let l = 0; l < layers.length; l++) {
    const cols = layers[l].paths;
    travelSlot[l] = cols.kinds.indexOf("travel");
    for (let i = 0; i < cols.kind.length; i++) {
      const points = cols.start[i + 1] - cols.start[i];
      if (points < 2) continue;
      const object = objectSlot(cols.object?.[i], objects);
      if (object < 0) continue;
      const name = cols.kinds[cols.kind[i]];
      if (!seen[object].has(name)) {
        seen[object].add(name);
        introduced[object].push(name);
      }
      if (cols.kind[i] === travelSlot[l]) travelAt[object][l + 1] += points;
      else beadAt[object][l + 1] += points;
    }
    for (let object = 0; object < slots; object++) {
      beadAt[object][l + 1] += beadAt[object][l];
      travelAt[object][l + 1] += travelAt[object][l];
    }
  }
  return { layers, objects, travelSlot, beadAt, travelAt };
}

/**
 * One pass over the range writes every object's chunk. Buffers are already sized, one shared by
 * the empty objects, and kind slots are already claimed in object order.
 */
function buildChunksForLayerRange(range: RangeCounts, kinds: string[], cx: number, cy: number): PreviewChunk[] {
  const { layers, objects, travelSlot, beadAt, travelAt } = range;
  const slots = beadAt.length;
  const chunks: PreviewChunk[] = new Array(slots);
  const indices = layers.map((layer) => layer.index);
  const none: PointRun = { ...NO_POINTS, at: new Int32Array(layers.length + 1) };
  for (let object = 0; object < slots; object++) chunks[object] = { object, indices, beads: emptyRun(beadAt[object], none), travel: emptyRun(travelAt[object], none) };
  const beadCur = new Int32Array(slots);
  const travelCur = new Int32Array(slots);
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    const cols = layer.paths;
    const slotOf = new Int16Array(cols.kinds.length).fill(-1);
    for (let object = 0; object < slots; object++) {
      beadCur[object] = beadAt[object][l];
      travelCur[object] = travelAt[object][l];
    }
    for (let i = 0; i < cols.kind.length; i++) {
      const start = cols.start[i];
      const end = cols.start[i + 1];
      if (end - start < 2) continue;
      const object = objectSlot(cols.object?.[i], objects);
      if (object < 0) continue;
      const isTravel = cols.kind[i] === travelSlot[l];
      const run = isTravel ? chunks[object].travel : chunks[object].beads;
      const at = isTravel ? travelCur[object] : beadCur[object];
      const z = cols.z.length >= end ? cols.z : null;
      for (let k = start; k < end; k++) {
        const o = (at + k - start) * 3;
        run.xyz[o] = cols.xy[2 * k] - cx;
        run.xyz[o + 1] = z ? (z[k] ?? layer.z) : layer.z;
        run.xyz[o + 2] = -(cols.xy[2 * k + 1] - cy);
      }
      if (slotOf[cols.kind[i]] < 0) slotOf[cols.kind[i]] = assignSlot(kinds, cols.kinds[cols.kind[i]]);
      const word = slotOf[cols.kind[i]] * KIND_SHIFT + Math.round(clamp01(cols.toughness[i] ?? 0) * WEIGHT_STEPS);
      const speed = Math.min(ODD_LAYER_BIT - 1, u16((cols.effectiveSpeed[i] ?? cols.speed[i] ?? 0) * 10)) | (layer.index & 1 ? ODD_LAYER_BIT : 0);
      const half = u16(halfWidth(cols.width[i]) * 1000);
      const height = u16(beadHeight(cols.beadHeight[i], layer.height) * 1000);
      for (let s = at * STYLE_WORDS, last = (at + end - start - 1) * STYLE_WORDS; s < last; s += STYLE_WORDS) {
        run.style[s] = word;
        run.style[s + 1] = speed;
        run.style[s + 2] = half;
        run.style[s + 3] = height;
      }
      if (isTravel) travelCur[object] = at + end - start;
      else beadCur[object] = at + end - start;
    }
  }
  return chunks;
}

/** What every run without a point shares. On a plate of many parts most chunks are empty: 75 000 of 76 000 for a clock on a belt. */
const NO_POINTS = { xyz: new Float32Array(0), style: new Uint16Array(0) };

function emptyRun(at: Int32Array, none: PointRun): PointRun {
  const points = at[at.length - 1];
  if (points === 0) return none;
  return { xyz: new Float32Array(points * 3), style: new Uint16Array(points * STYLE_WORDS), at };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const u16 = (v: number) => Math.min(65535, Math.max(0, Math.round(v)));

function halfWidth(width: number | undefined): number {
  return Math.max(0.05, (width ?? 0.45) / 2);
}

function beadHeight(bead: number | undefined, layerH: number | undefined): number {
  const picked = bead && bead > 1e-6 ? bead : layerH;
  const height = picked && picked > 1e-6 ? picked : 0.2;
  return Math.max(0.04, height);
}
