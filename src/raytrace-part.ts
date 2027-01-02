/** Material and emission shared by Raytrace Studio and MCP stills and films. */
import { lookOf, ownColour, programOf, seeThrough, type PartLook } from "./looks.ts";
import { applyPose, seatLift, type Affine } from "./model-space.ts";
import { partColourOf } from "./part-colour.ts";
import { forShow, type PartMaterial } from "./part-material.ts";
import type { Vec3 } from "./pivot.ts";
import type { Solid } from "./plate.ts";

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
 * A part's surface as the renderer reads it. Its mesh is held lowered by `seat` from the part's own zero (`meshSeat`), and a
 * pattern is placed from that zero. `clay` leaves the materials out, for a look at the shapes alone.
 */
export function raytraceAppearance(obj: Part, index: number, sources: { seat?: number; animation?: string; call?: string; clay?: boolean } = {}): Appearance {
  // Clay keeps glass and lamps: they are what the light does. A lamp made of nothing is never glass.
  const { look } = lookOf(forShow(obj) ? { material: "nothing" } : sources.clay && !seeThrough(obj) ? {} : obj);
  const own = partColourOf({ call: sources.call, animation: sources.animation, part: obj.color, index }), painted = own.from !== "palette";
  const color = sources.clay && !obj.glow && !seeThrough(obj) ? "#c9c5bd" : painted || !look.colour ? own.colour : (ownColour(obj) ?? own.colour);
  const { roughness, metal, coat, coatRoughness, clear, ior } = look, program = programOf(look);
  return {
    color, glow: obj.glow,
    look: { roughness, metal, coat, coatRoughness, clear, ior, ...(program ? { code: program.code, reach: program.reach, own: color, ...(sources.seat ? { frame: poseRows(seatLift(sources.seat)) } : {}) } : {}) },
  };
}

/** A pose as the renderer reads it, three rows of four. */
function poseRows({ m, t }: Affine): number[] {
  return [m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2]];
}

/** What a picture shows of a part: its mesh, where that stands, and how far it was lowered from the part's own zero. */
export interface Shown { mesh: Float32Array; pose: Affine; seat?: number }

/** `solid`: of a part that is shown by its own mesh. The renderer has its exact normals from that; any other mesh is smooth up to 38°. */
export interface TracedPart extends Appearance { mesh: Float32Array; solid?: Solid; pose: number[] }

export function tracedPart(obj: Part, index: number, { mesh, pose, seat }: Shown, sources: { animation?: string; call?: string; clay?: boolean; solid?: Solid }): TracedPart {
  return { mesh, solid: sources.solid, pose: poseRows(pose), ...raytraceAppearance(obj, index, { ...sources, seat }) };
}

/** How many solids go over at once. The renderer meshes them side by side, and tells in between what it still wants. */
const SOLIDS = 24;

/**
 * Asks the renderer for a picture or a scene of `parts`. It keeps the shapes of the last ones (crates/lime-raytrace/src/
 * shapes.rs): a part goes over as its shape's name and its pose, and the shape itself, its mesh and its solid, only when the
 * renderer asks for it. `reading` hears how many of the new solids it has read.
 */
export async function askWithShapes<T>(request: { crease?: number }, parts: readonly TracedPart[], nameOf: (mesh: Float32Array) => string, send: (json: string, shapes: Uint8Array[]) => Promise<string>, reading?: (done: number, of: number) => void): Promise<T> {
  // Flat triangles need no normals. A mesh with its solid and the same one without are two shapes.
  const flat = request.crease === 0, called = ({ mesh, solid }: TracedPart) => nameOf(mesh) + (solid && !flat ? "+" : "");
  const held = new Map(parts.map((part) => [called(part), { mesh: part.mesh, solid: flat ? undefined : part.solid }]));
  const named = parts.map((part) => ({ ...part, shape: called(part), mesh: undefined, solid: undefined }));
  let shapes: string[] = [], solids = 0;
  for (;;) {
    const sent = shapes.map((name) => ({ name, ...held.get(name)! }));
    const body = { ...request, parts: named, shapes: sent.map(({ name, mesh, solid }) => ({ name, floats: mesh.length, solid: solid?.bytes.length, chord: solid?.chord })) };
    const reply = JSON.parse(await send(JSON.stringify(body), sent.flatMap(({ mesh, solid }) => [new Uint8Array(mesh.buffer, mesh.byteOffset, mesh.byteLength), ...(solid ? [solid.bytes] : [])])));
    const missing = (reply.missing ?? []) as string[];
    if (!missing.length) return reply;
    if (missing.some((name) => shapes.includes(name) || !held.has(name))) throw new Error("The renderer lost a shape.");
    // The largest first, so that none of them keeps the last group waiting alone.
    const left = missing.filter((name) => held.get(name)!.solid).sort((a, b) => held.get(b)!.mesh.length - held.get(a)!.mesh.length);
    shapes = [...missing.filter((name) => !held.get(name)!.solid), ...left.slice(0, SOLIDS)];
    solids = Math.max(solids, left.length);
    if (left.length) reading?.(solids - left.length, solids);
  }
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
