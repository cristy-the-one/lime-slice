/** A material's pattern as plain colours, for what holds no nodes: quick pictures and glb files. */
import { lookOf, programOf, type Look } from "./looks.ts";
import { compileMaterial, runProgram, type Program } from "./material-nodes.ts";
import type { Vec3 } from "./pivot.ts";

const held = new WeakMap<Look, Program | null>();

/** The steps that make the colour alone, or null when the colour is one all over. Glass is drawn as glass. */
export function colourProgram(look: Look): Program | null {
  let program = held.get(look);
  if (program !== undefined) return program;
  const colour = look.graph?.surface.colour, made = typeof colour === "object" && look.clear <= 0.5 && programOf(look) ? compileMaterial({ nodes: look.graph!.nodes, surface: { colour } }) : null;
  program = made && !("reason" in made) ? made : null;
  held.set(look, program);
  return program;
}

const share = (v: number): number => Math.min(1, Math.max(0, v));
/** The colour at a place in the part's own millimetres, linear, 0 to 1. */
export function colourAt(program: Program, at: Vec3, own: Vec3): Vec3 {
  const { colour } = runProgram(program, at, own);
  return colour ? [share(colour[0]), share(colour[1]), share(colour[2])] : own;
}
/** The same as a screen shows it, 0 to 255. */
export const onScreen = (linear: Vec3): Vec3 => linear.map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)) as Vec3;

export interface Finish { metal: number; roughness: number; pattern?: Program }

/** How metal and how rough a part of a material is, for a file that carries it, and its pattern. None for the filament. */
export function finishOf(part: Parameters<typeof lookOf>[0]): Finish | undefined {
  const { name, look } = lookOf(part), pattern = colourProgram(look);
  return name === null || part?.glass ? undefined : { metal: look.metal, roughness: look.roughness, ...(pattern ? { pattern } : {}) };
}

/** A colour at each corner needs corners: about this many triangles a part at most. */
const MOST = 40_000;

/**
 * The mesh cut fine enough to carry a pattern at its corners. An edge is halved for its length alone, so two triangles
 * that share one halve it at the same place, and no gap opens between them.
 */
export function cutFine(positions: ArrayLike<number>, most = MOST): Float32Array {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k]!, positions[i]!); hi[k] = Math.max(hi[k]!, positions[i]!); }
  for (let longest = Math.max(0.05, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) / 140); ; longest *= 1.3) {
    const out: number[] = [], room = Math.max(most, positions.length / 9) * 9;
    const long = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > longest;
    const half = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const cut = (a: Vec3, b: Vec3, c: Vec3): void => {
      if (out.length > room) return;
      const ab = long(a, b), bc = long(b, c), ca = long(c, a), count = Number(ab) + Number(bc) + Number(ca);
      if (!count) return void out.push(...a, ...b, ...c);
      if (count === 3) { const x = half(a, b), y = half(b, c), z = half(c, a); cut(a, x, z); cut(x, b, y); cut(z, y, c); cut(x, y, z); return; }
      // Turned so that ab is halved, and with two of them bc as well.
      if (count === 1 ? !ab : ca) return cut(b, c, a);
      const x = half(a, b);
      if (count === 1) { cut(a, x, c); cut(x, b, c); return; }
      const y = half(b, c);
      cut(x, b, y);
      cut(a, x, y);
      cut(a, y, c);
    };
    const at = (i: number): Vec3 => [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    for (let i = 0; i + 8 < positions.length; i += 9) cut(at(i), at(i + 3), at(i + 6));
    if (out.length <= room) return Float32Array.from(out);
  }
}
