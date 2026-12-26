/**
 * A made-up stage for timing and testing animation frames: turned columns in rows, puppets on hinges, wavy curtains,
 * panes of glass, presses that squeeze seated springs, and a bearing on a turning shaft. 181 parts at full size. All of
 * it comes from formulas here; none of it is anybody's model.
 */
import type { Assembly, Member } from "../../src/assembly.ts";
import { resolveBearing, bearingGhostMesh, type BearingParams } from "../../src/model-bearing.ts";
import type { Affine } from "../../src/model-space.ts";
import { resolveSpring, springMesh, type SpringParams } from "../../src/model-spring.ts";
import type { AnimationPart, PoseAnimation, PoseKey } from "../../src/pose-anim.ts";

type Vec3 = [number, number, number];

/** A block with these corners. */
function block(min: Vec3, max: Vec3): Float32Array {
  const out: number[] = [];
  const at = (bits: number): Vec3 => [bits & 1 ? max[0] : min[0], bits & 2 ? max[1] : min[1], bits & 4 ? max[2] : min[2]];
  for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] as const) out.push(...at(a), ...at(b), ...at(c), ...at(a), ...at(c), ...at(d));
  return Float32Array.from(out);
}

/** A turned shape about +Z: `radius(z)` at `rings` heights, `turns` facets round, closed at both ends. */
function turned(height: number, rings: number, facets: number, radius: (h: number) => number): Float32Array {
  const out: number[] = [];
  const at = (ring: number, facet: number): Vec3 => {
    const h = ring / rings, a = (facet % facets) * 2 * Math.PI / facets, r = radius(h);
    return [r * Math.cos(a), r * Math.sin(a), h * height];
  };
  for (let f = 0; f < facets; f += 1) {
    out.push(0, 0, 0, ...at(0, f + 1), ...at(0, f), 0, 0, height, ...at(rings, f), ...at(rings, f + 1));
    for (let r = 0; r < rings; r += 1) out.push(...at(r, f), ...at(r, f + 1), ...at(r + 1, f + 1), ...at(r, f), ...at(r + 1, f + 1), ...at(r + 1, f));
  }
  return Float32Array.from(out);
}

/** A hanging sheet of `cells` by `cells`, `thick` mm through, in folds. */
function curtain(width: number, height: number, thick: number, folds: number, cells: number): Float32Array {
  const out: number[] = [];
  const at = (i: number, j: number, side: number): Vec3 => [width * i / cells, side * thick + 3 * Math.sin(folds * 2 * Math.PI * i / cells) * (0.6 + 0.4 * j / cells), height * j / cells];
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  for (let i = 0; i < cells; i += 1) {
    for (let j = 0; j < cells; j += 1) {
      quad(at(i, j, 0), at(i + 1, j, 0), at(i + 1, j + 1, 0), at(i, j + 1, 0));
      quad(at(i, j, 1), at(i, j + 1, 1), at(i + 1, j + 1, 1), at(i + 1, j, 1));
    }
    quad(at(i, 0, 1), at(i + 1, 0, 1), at(i + 1, 0, 0), at(i, 0, 0));
    quad(at(i, cells, 0), at(i + 1, cells, 0), at(i + 1, cells, 1), at(i, cells, 1));
    quad(at(0, i, 0), at(0, i + 1, 0), at(0, i + 1, 1), at(0, i, 1));
    quad(at(cells, i, 1), at(cells, i + 1, 1), at(cells, i + 1, 0), at(cells, i, 0));
  }
  return Float32Array.from(out);
}

export interface MadeStage { assembly: Assembly; parts: AnimationPart[]; poseOf: (id: string) => Affine; animation: PoseAnimation; triangles: number }

/** `size` 1 is the 181 parts; a smaller one has fewer parts of each kind and coarser meshes. `seconds` at `fps` frames. */
export function madeStage({ size = 1, seconds = 4, fps = 24 }: { size?: number; seconds?: number; fps?: number } = {}): MadeStage {
  const many = (n: number) => Math.max(1, Math.round(n * size));
  const fine = (n: number) => Math.max(8, Math.round(n * Math.sqrt(size)));
  const members: Member[] = [], parts: AnimationPart[] = [];
  const places = new Map<string, Vec3>();
  const add = (object: string, positions: Float32Array, offset: Vec3, more: Partial<Member> = {}, looks: Partial<AnimationPart> = {}) => {
    members.push({ object, parent: members.length ? "floor" : null, offset, turn: [0, 0, 0], ...more });
    parts.push({ object, name: object, positions, ...looks });
    places.set(object, offset);
  };
  add("floor", block([0, 0, -6], [400, 300, 0]), [0, 0, 0], {}, { colour: "#6b4a2f" });
  const columns = many(98), puppets = many(40), curtains = many(24), panes = many(6), presses = many(5);
  for (let k = 0; k < columns; k += 1) {
    const lobes = 2 + (k % 4);
    add(`column-${k}`, turned(46 + (k % 5) * 4, fine(40), fine(48), (h) => 3.4 + 0.9 * Math.cos(lobes * 2 * Math.PI * h) + 1.2 * (1 - h)), [14 + (k % 14) * 28.5, 150 + Math.floor(k / 14) * 20, 0]);
  }
  for (let k = 0; k < puppets; k += 1) {
    add(`puppet-${k}`, turned(24, fine(40), fine(48), (h) => 1.2 + 3 * Math.sin(Math.PI * Math.min(1, h * 1.02)) * (0.6 + 0.4 * Math.sin(9 * h))), [16 + (k % 10) * 40, 34 + Math.floor(k / 10) * 24, 8], { joint: { kind: "hinge", pivot: [0, 0, 0], axis: [1, 0, 0], min: -80, max: 80 } }, k % 3 ? {} : { colour: "#d04838" });
  }
  for (let k = 0; k < curtains; k += 1) add(`curtain-${k}`, curtain(30, 90, 0.8, 3, fine(56)), [4 + (k % 12) * 33, 282 + Math.floor(k / 12) * 9, 0]);
  for (let k = 0; k < panes; k += 1) add(`pane-${k}`, block([0, 0, 0], [40, 1.6, 34]), [30 + k * 60, 140, 0], {}, { glass: true, colour: "#7fb0d8" });
  const spring = (resolveSpring({ wire: 1.2, diameter: 10, coils: 6, ends: "closed-ground", freeLength: 26 }) as { params: SpringParams }).params;
  const springs: NonNullable<Assembly["springs"]> = [];
  for (let k = 0; k < presses; k += 1) {
    const x = 40 + k * 78;
    add(`press-${k}`, block([-8, -8, 26], [8, 8, 30]), [x, 14, 0], { joint: { kind: "slide", pivot: [0, 0, 26], axis: [0, 0, 1], min: -12, max: 0 } });
    // Only the length of a seated spring is sampled; the frame that draws it makes its mesh.
    add(`spring-${k}`, springMesh(spring, 26), [x, 14, 0], {}, { spring });
    springs.push({ id: `spr_${k}`, spring: `spring-${k}`, from: { member: "floor", at: [x, 14, 0] }, to: { member: `press-${k}`, at: [0, 0, 26] } });
  }
  const bearing = resolveBearing({ nominal: "608" }) as BearingParams;
  add("bearing", bearingGhostMesh(bearing), [200, 126, 20], {}, { bearing });
  add("shaft", turned(40, 4, fine(48), () => bearing.bore / 2 - 0.4), [200, 126, 4], { joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1] } });
  const assembly: Assembly = { id: "stage", name: "Stage", members, springs, bearings: [{ id: "brg_1", bearing: "bearing", inner: "shaft" }] };

  // A key each half second: every puppet swings in its own time, the presses go down and up, the lights change.
  const keys: PoseKey[] = [];
  for (let at = 0; at <= seconds * 2; at += 1) {
    const set: Record<string, number> = { shaft: at * 150 };
    for (let k = 0; k < puppets; k += 1) set[`puppet-${k}`] = Math.round(55 * Math.sin(at * 1.1 + k * 0.7));
    for (let k = 0; k < presses; k += 1) set[`press-${k}`] = at % 2 ? -9 + k * 0.5 : 0;
    keys.push({ t: at / 2, set, colors: { "puppet-0": at % 2 ? "#30a050" : "#c0a020" }, ...(at === 2 ? { background: "#203040" } : at === 5 ? { background: "#e0d0c0" } : {}), ...(at === 3 ? { hide: ["column-0"] } : at === 4 ? { show: ["column-0"] } : {}) });
  }
  return {
    assembly, parts, poseOf: (id) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: places.get(id) ?? [0, 0, 0] }), animation: { fps, keys },
    triangles: parts.reduce((sum, part) => sum + part.positions!.length / 9, 0),
  };
}
