/** Material and emission shared by Raytrace Studio and MCP stills and films. */
import { lookOf, ownColour, programOf, seeThrough, type PartLook } from "./looks.ts";
import { applyPose, inversePose, seatLift, thenPose, type Affine } from "./model-space.ts";
import { partColourOf } from "./part-colour.ts";
import { forShow, type PartMaterial } from "./part-material.ts";
import type { Vec3 } from "./pivot.ts";

interface Part {
  material?: PartMaterial;
  look?: PartLook;
  color?: string;
  glass?: boolean;
  glow?: number;
}

/** A show-only helper stays hidden even when made of glass. */
export function visibleInRender(obj: Part): boolean {
  return !forShow(obj) || (obj.glow ?? 0) > 0;
}

/** Whether something of `parts` gives light in a raytraced view. */
export const anyLamp = (parts: readonly Part[]): boolean => parts.some((part) => (part.glow ?? 0) > 0);

export interface Appearance {
  color: string;
  glow?: number;
  look: { roughness: number; metal: number; coat: number; coatRoughness: number; clear: number; ior: number; code?: number[]; reach?: number; frame?: number[]; own?: string };
}

/**
 * A part's surface as the renderer reads it. `pose` is where its own millimetres lie in the scene: a pattern sits in the
 * part and turns with it. `clay` leaves the materials out, for a look at the shapes alone.
 */
export function raytraceAppearance(obj: Part, index: number, sources: { pose?: Affine; animation?: string; call?: string; clay?: boolean } = {}): Appearance {
  // Clay keeps glass and lamps: they are what the light does. A lamp made of nothing is never glass.
  const { look } = lookOf(forShow(obj) ? { material: "nothing" } : sources.clay && !seeThrough(obj) ? {} : obj);
  const own = partColourOf({ call: sources.call, animation: sources.animation, part: obj.color, index }), painted = own.from !== "palette";
  const color = sources.clay && !obj.glow && !seeThrough(obj) ? "#c9c5bd" : painted || !look.colour ? own.colour : (ownColour(obj) ?? own.colour);
  const { roughness, metal, coat, coatRoughness, clear, ior } = look, program = programOf(look);
  return {
    color, glow: obj.glow,
    look: { roughness, metal, coat, coatRoughness, clear, ior, ...(program ? { code: program.code, reach: program.reach, own: color, ...(sources.pose ? { frame: inverseRows(sources.pose) } : {}) } : {}) },
  };
}

/** The way from the scene into the part's own millimetres, three rows of four. */
function inverseRows(pose: Affine): number[] {
  const { m, t } = inversePose(pose);
  return [m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2]];
}

/** Where a part's own millimetres lie in the scene. Its mesh is held lowered by `seat` from its own zero (`meshSeat`), and a pattern is placed from that zero. */
export function ownPose(held: ArrayLike<number>, seat: number, posed: ArrayLike<number>): Affine | undefined {
  const pose = poseBetween(held, posed);
  return pose ? thenPose(seatLift(-seat), pose) : undefined;
}

/** The turn, move and scale that took `source` to `posed`, read from its widest corner. Null when the two are not one mesh. */
export function poseBetween(source: ArrayLike<number>, posed: ArrayLike<number>): Affine | null {
  if (source.length !== posed.length || source.length < 9) return null;
  let best = 0, at = -1;
  const corner = (mesh: ArrayLike<number>, i: number): Vec3[] => [0, 3, 6].map((k) => [mesh[i + k]!, mesh[i + k + 1]!, mesh[i + k + 2]!] as Vec3);
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  for (let i = 0; i + 8 < source.length; i += 9) {
    const [a, b, c] = corner(source, i) as [Vec3, Vec3, Vec3], area = Math.hypot(...cross(minus(b, a), minus(c, a)));
    if (area > best) [best, at] = [area, i];
  }
  if (at < 0) return null;
  // Each side's own axes: along one edge, the normal, and across.
  const axes = (mesh: ArrayLike<number>) => {
    const [a, b, c] = corner(mesh, at) as [Vec3, Vec3, Vec3], along = minus(b, a), length = Math.hypot(...along), n = cross(along, minus(c, a)), l = Math.hypot(...n);
    const x = along.map((v) => v / length) as Vec3, z = n.map((v) => v / l) as Vec3;
    return { a, length, rows: [x, cross(z, x), z] };
  };
  const from = axes(source), to = axes(posed), scale = to.length / from.length;
  const m = [0, 1, 2].flatMap((row) => [0, 1, 2].map((col) => scale * [0, 1, 2].reduce((sum, k) => sum + to.rows[k]![row]! * from.rows[k]![col]!, 0))) as Affine["m"];
  const moved = applyPose({ m, t: [0, 0, 0] }, from.a);
  return { m, t: minus(to.a, moved) };
}
