/**
 * What a lamp sees of a part (docs/plan-materials.md, M3): its shadow on a plane, as an outline. The triangles are thrown
 * from the lamp onto the plane, drawn on a fine grid and traced. It says where the shadow falls, not how dark it is.
 */
import type { Vec3 } from "./pivot.ts";

export interface ShadowPlane { point: Vec3; normal: Vec3 }
export interface Shadow {
  /** Closed outlines on the plane, in its u and v, mm. A hole runs the other way round. */
  loops: [number, number][][];
  areaMm2: number;
  min: [number, number];
  max: [number, number];
  /** The plane's own axes in the scene. Its zero is `point`. */
  u: Vec3;
  v: Vec3;
  /** How fine the grid was: the outline is right to about this. */
  stepMm: number;
  /** The grid itself, row by row from the lowest v, for a picture. */
  grid: { bits: Uint8Array; width: number; height: number };
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 | null => { const l = Math.hypot(...a); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null; };

/** A plane's axes: v is up as near as it can be, u runs to the right as the lamp's side sees it. */
export function planeAxes(normal: Vec3): { u: Vec3; v: Vec3; n: Vec3 } | null {
  const n = unit(normal);
  if (!n) return null;
  const up: Vec3 = Math.abs(n[2]) > 0.999 ? [0, 1, 0] : [0, 0, 1], u = unit(cross(up, n))!;
  return { u, v: cross(n, u), n };
}

/** Grid points inside closed loops, by the even-odd rule. */
function fill(loops: readonly (readonly [number, number][])[], at: (p: readonly [number, number]) => [number, number], width: number, height: number): Uint8Array {
  const bits = new Uint8Array(width * height), drawn = loops.map((loop) => loop.map(at));
  for (let y = 0; y < height; y++) {
    const hits: number[] = [], line = y + 0.5;
    for (const loop of drawn) loop.forEach((a, i) => { const b = loop[(i + 1) % loop.length]!; if (a[1] <= line !== b[1] <= line) hits.push(a[0] + ((line - a[1]) / (b[1] - a[1])) * (b[0] - a[0])); });
    hits.sort((a, b) => a - b);
    for (let i = 0; i + 1 < hits.length; i += 2) for (let x = Math.max(0, Math.ceil(hits[i]! - 0.5)); x < Math.min(width, hits[i + 1]! - 0.5); x++) bits[y * width + x] = 1;
  }
  return bits;
}

/** The outlines of the set cells: along their edges, the set side on the left, corners cut where the line is straight. */
function trace(bits: Uint8Array, width: number, height: number): [number, number][][] {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && bits[y * width + x] === 1;
  const next = new Map<number, number[]>(), key = (x: number, y: number) => y * (width + 1) + x;
  const edge = (x0: number, y0: number, x1: number, y1: number) => { const k = key(x0, y0), list = next.get(k); if (list) list.push(key(x1, y1)); else next.set(k, [key(x1, y1)]); };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!on(x, y)) continue;
    if (!on(x, y - 1)) edge(x, y, x + 1, y);
    if (!on(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
    if (!on(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
    if (!on(x - 1, y)) edge(x, y + 1, x, y);
  }
  const loops: [number, number][][] = [];
  for (const [from, list] of next) while (list.length) {
    const loop: [number, number][] = [];
    let at = from;
    do {
      loop.push([at % (width + 1), Math.floor(at / (width + 1))]);
      at = next.get(at)!.pop()!;
    } while (at !== from);
    loops.push(loop);
  }
  return loops;
}

/** The loop without the points that say nothing: none is further than `off` from what is left. */
function simplify(loop: [number, number][], off: number): [number, number][] {
  const far = (from: number, to: number): number[] => {
    const a = loop[from]!, b = loop[to % loop.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let best = off, at = -1;
    for (let i = from + 1; i < to; i++) { const p = loop[i % loop.length]!, d = l < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / l; if (d > best) [best, at] = [d, i]; }
    return at < 0 ? [from] : [...far(from, at), ...far(at, to)];
  };
  const half = loop.reduce((best, p, i) => (Math.hypot(p[0] - loop[0]![0], p[1] - loop[0]![1]) > Math.hypot(loop[best]![0] - loop[0]![0], loop[best]![1] - loop[0]![1]) ? i : best), 0);
  return [...far(0, half), ...far(half, loop.length)].map((i) => loop[i % loop.length]!);
}

export const SHADOW_CELLS = 1200;
/** A slanted line is traced as steps, which reach up to the square root of 2 cells to its side. This much slack makes it a line again. */
const STEPS = 1.5;

/** The shadow `positions` throw on `plane` from a lamp at `lamp`, or why there is none. `drawing` widens the grid to hold it. */
export function castShadow(positions: ArrayLike<number>, lamp: Vec3, plane: ShadowPlane, drawing: readonly (readonly [number, number][])[] = []): Shadow | { reason: string } {
  const axes = planeAxes(plane.normal);
  if (!axes) return { reason: "onto.normal needs a direction." };
  const { u, v, n } = axes, off = (p: Vec3) => dot([p[0] - plane.point[0], p[1] - plane.point[1], p[2] - plane.point[2]], n), high = off(lamp);
  if (Math.abs(high) < 1e-6) return { reason: "The lamp lies in that plane, so it throws no shadow on it." };
  const count = Math.floor(positions.length / 3), flat = new Float64Array(count * 2), min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const p: Vec3 = [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!], share = off(p) / high;
    // 0 is on the plane, 1 as high as the lamp.
    if (share > 0.999) return { reason: "Part of it is as far from the plane as the lamp, or further, so its shadow has no edge there. Move the lamp away from the part." };
    if (share < -1e-6) return { reason: "Part of it is behind that plane. Move the plane, or say one that lies wholly beyond the part." };
    const t = 1 / (1 - share), at: Vec3 = [lamp[0] + (p[0] - lamp[0]) * t - plane.point[0], lamp[1] + (p[1] - lamp[1]) * t - plane.point[1], lamp[2] + (p[2] - lamp[2]) * t - plane.point[2]];
    flat[i * 2] = dot(at, u);
    flat[i * 2 + 1] = dot(at, v);
    for (const k of [0, 1] as const) { min[k] = Math.min(min[k], flat[i * 2 + k]!); max[k] = Math.max(max[k], flat[i * 2 + k]!); }
  }
  if (!count) return { reason: "There is nothing to throw a shadow." };
  const lo: [number, number] = [min[0], min[1]], hi: [number, number] = [max[0], max[1]];
  for (const p of drawing.flat()) for (const k of [0, 1] as const) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  const step = Math.max(hi[0] - lo[0], hi[1] - lo[1]) / SHADOW_CELLS, width = Math.ceil((hi[0] - lo[0]) / step) + 2, height = Math.ceil((hi[1] - lo[1]) / step) + 2;
  const from = [lo[0] - step, lo[1] - step] as const, bits = new Uint8Array(width * height);
  for (let i = 0; i + 5 < flat.length; i += 6) {
    const [ax, ay, bx, by, cx, cy] = [0, 1, 2, 3, 4, 5].map((k) => (flat[i + k]! - from[k & 1]!) / step - 0.5) as [number, number, number, number, number, number];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-12) continue;
    const s = Math.sign(area), y1 = Math.min(height - 1, Math.floor(Math.max(ay, by, cy)));
    for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy))); y <= y1; y++) {
      // The row's span inside the triangle, from its three edges.
      let x0 = -Infinity, x1 = Infinity;
      for (const [px, py, qx, qy] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]] as const) {
        const k = -(qy - py) * s, d = ((qx - px) * (y - py) + (qy - py) * px) * s + 1e-9;
        if (Math.abs(k) < 1e-12) { if (d < 0) x1 = -Infinity; } else if (k > 0) x0 = Math.max(x0, -d / k); else x1 = Math.min(x1, -d / k);
      }
      for (let x = Math.max(0, Math.ceil(x0)); x <= Math.min(width - 1, Math.floor(x1)); x++) bits[y * width + x] = 1;
    }
  }
  let cells = 0;
  for (const bit of bits) cells += bit;
  if (!cells) return { reason: "Seen from there the part is edge on, and throws no shadow." };
  const loops = trace(bits, width, height).filter((loop) => loop.length > 8).map((loop) => simplify(loop, STEPS).map(([x, y]) => [from[0] + x * step, from[1] + y * step] as [number, number]));
  return { loops, areaMm2: cells * step * step, min, max, u, v, stepMm: step, grid: { bits, width, height } };
}

/** How a shadow fits a drawing on the same plane: what of the drawing it covers, and how much lies outside. */
export function againstDrawing(shadow: Shadow, drawing: readonly (readonly [number, number][])[]): { coveredShare: number; missingMm2: number; spillMm2: number; drawn: Uint8Array } {
  const { bits, width, height } = shadow.grid, step = shadow.stepMm, all = [...drawing.flat(), shadow.min, shadow.max];
  const from = [Math.min(...all.map((p) => p[0])) - step, Math.min(...all.map((p) => p[1])) - step] as const;
  const drawn = fill(drawing, (p) => [(p[0] - from[0]) / step, (p[1] - from[1]) / step], width, height);
  let both = 0, only = 0, spill = 0;
  for (let i = 0; i < bits.length; i++) if (drawn[i]) { if (bits[i]) both++; else only++; } else if (bits[i]) spill++;
  return { coveredShare: both / Math.max(1, both + only), missingMm2: only * step * step, spillMm2: spill * step * step, drawn };
}
