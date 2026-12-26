/**
 * Can an assembly be put together? (docs/plan-build-wins.md, W2.) It is taken apart on its own, one straight pull at a
 * time; the reverse is an order to build it in. What no straight pull gets out is locked.
 *
 * For one direction, each part is seen as columns of solid along it. A part stands in another's way when, in the same
 * column, it has solid above the other's. Whatever nothing stands in the way of can leave; when no single part can, the
 * smallest group that nothing outside it holds. A group that left as one is then taken apart itself.
 *
 * Every part is tried along the first part's three axes. One they do not free is tried along the ways its own contacts
 * leave open: a pin in a slanted hole touches it all round, and the one way none of those faces is in is the hole's axis.
 *
 * The columns see the whole way but only every `pixel` mm across. So each pull is run once more through the crossing
 * check that Pose and the animations use, at places along the way; a pair it finds crossing blocks that pull.
 *
 * Of what can leave, a part that leaves the rest hanging together goes first, so that turned round nothing is put in the
 * air: the post before the ring on it. The others stand on the first part, those of a group on the one with the largest footprint. That one never
 * leaves: where only it could, the others leave it the other way, which is the same pull.
 *
 * What parts are fixed to (`fits`) carries them: the wheel its moon, not the moon the wheel. Where both can leave, what is
 * carried goes first. And like parts wait for each other: seven lamps are not five now and two later because a shaft was
 * in the way of two.
 */
import { interference, MESH_TOLERANCE_MM, treeOf } from "./interference.ts";
import { meshDistanceWithin } from "./contact.ts";
import { applyPose, inversePose, posedBounds, thenPose, turnDir, type Affine } from "./model-space.ts";

export type Dir = [number, number, number];

export interface ApartPart {
  id: string;
  positions: Float32Array;
  pose: Affine;
}

export interface ApartStep {
  /** What leaves in this step: one part, or a group that leaves as one. */
  parts: string[];
  /** What it leaves behind. */
  rest: string[];
  /** The way it leaves, a unit vector in model space. */
  direction: Dir;
  /** How far it goes until it is past everything in its way. */
  travelMm: number;
}

/** Two parts of a locked set that no straight pull parts from each other, whatever else is there. */
export interface ApartHold {
  a: string;
  b: string;
  /** The line along which `a` has the most play in `b`, a unit vector in model space. */
  direction: Dir;
  /** How far `a` goes that way before it catches, and how far the other way. */
  playMm: [number, number];
  /** Where it catches each way, in model space. */
  at: [Dir | null, Dir | null];
}

/** Parts that no straight pull takes apart. */
export interface ApartLock {
  parts: string[];
  /** The pairs that hold each other. Empty when only three or more together do. */
  holds: ApartHold[];
}

export interface ApartAnswer {
  /** In the order taken apart: the reverse puts it together. */
  steps: ApartStep[];
  locked: ApartLock[];
  /** Pairs that cross where they stand and are not said to be meant so: a press fit, a thread, a mistake. The crossing check of a pull leaves them out, so one can hide a locked part. */
  tight: [string, string][];
  /** Pairs that touch where they stand, tight ones and fits among them. */
  touching: [string, string][];
}

export interface ApartOptions {
  /**
   * Pairs meant to be tight (`Assembly.fits`): pressed, glued, threaded or snapped. Such a pair does come apart, whatever
   * has to be squeezed, bent or screwed past on the way, but only along its easiest way (`Bench.fitWay`): a pin is not
   * pulled sideways through its wall.
   */
  fits?: readonly (readonly [string, string])[];
  /** What each part is alike with, by its id (`buildParts` in build-steps.ts): of what can leave as well, like parts go one after another. */
  alike?: ReadonlyMap<string, string>;
}

/** Solid this deep over another part's is contact: meshes, clearances and a thread's bite. */
const DEPTH_MM = 0.35;
/** Columns in which a part must stand in the way before it does: fewer are the two meshes' edges side by side. */
const FEW = 4;
const PIXEL_MIN = 0.15;
const PIXEL_MAX = 0.5;
/** Two directions closer than this are one, as the cosine of 1°. */
const SAME = 0.99985;
/** Faces this close, turned to each other, are in contact. */
const NEAR_MM = 0.4;
/** Ways out tried from one part's contacts. */
const WAYS = 4;

const dot = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Dir, b: Dir): Dir => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a: Dir): Dir => [-a[0], -a[1], -a[2]];
function unit(a: Dir): Dir | null {
  const length = Math.hypot(a[0], a[1], a[2]);
  return length > 1e-9 ? [a[0] / length, a[1] / length, a[2] / length] : null;
}

/** A part in model space: its triangles, nine numbers each, and its box. */
interface Placed {
  id: string;
  world: Float64Array;
  part: ApartPart;
  min: Dir;
  max: Dir;
}

/** A face of one part that another touches: its outward normal, and how much of it. */
interface Wall {
  normal: Dir;
  area: number;
}

/** A part's columns along a line: pixel to the heights at which its surface is crossed, sorted. */
type Columns = Map<number, number[]>;

/** A line through the assembly, with what was worked out along it so far. */
interface Line {
  direction: Dir;
  u: Dir;
  v: Dir;
  columns: (Columns | undefined)[];
  /** `i * parts + j`: whether j stands in i's way there (1), back (2), both (3) or neither (0). */
  pairs: Map<number, number>;
}

/** One way along a line. */
interface Way {
  line: Line;
  back: boolean;
}

function lineAlong(direction: Dir, parts: number): Line {
  const u = unit(Math.abs(direction[0]) < 0.9 ? cross(direction, [1, 0, 0]) : cross(direction, [0, 1, 0]))!;
  return { direction, u, v: cross(direction, u), columns: new Array<Columns | undefined>(parts), pairs: new Map() };
}
const wayOf = (way: Way): Dir => (way.back ? minus(way.line.direction) : way.line.direction);

function columnsOf(world: Float64Array, { direction, u, v }: Line, pixel: number): Columns {
  const out: Columns = new Map();
  for (let at = 0; at < world.length; at += 9) {
    // Off the grid, so a column does not run along the faces and edges of a part drawn on round numbers.
    const along = (k: number, d: Dir) => world[at + k]! * d[0] + world[at + k + 1]! * d[1] + world[at + k + 2]! * d[2];
    const ax = along(0, u) / pixel - 0.0037, bx = along(3, u) / pixel - 0.0037, cx = along(6, u) / pixel - 0.0037;
    const ay = along(0, v) / pixel - 0.0071, by = along(3, v) / pixel - 0.0071, cy = along(6, v) / pixel - 0.0071;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.ceil(Math.min(ax, bx, cx)), x1 = Math.floor(Math.max(ax, bx, cx));
    const y0 = Math.ceil(Math.min(ay, by, cy)), y1 = Math.floor(Math.max(ay, by, cy));
    if (x0 > x1 || y0 > y1) continue;
    const ah = along(0, direction), bh = along(3, direction), ch = along(6, direction);
    for (let py = y0; py <= y1; py += 1) {
      for (let px = x0; px <= x1; px += 1) {
        const a = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const b = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const c = 1 - a - b;
        if (a < 0 || b < 0 || c < 0) continue;
        const key = (px + 32768) * 65536 + (py + 32768);
        const list = out.get(key);
        if (list) list.push(a * ah + b * bh + c * ch);
        else out.set(key, [a * ah + b * bh + c * ch]);
      }
    }
  }
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

/** Whether `other` has solid above some of `own`'s in this column. */
function above(own: readonly number[], other: readonly number[]): boolean {
  for (let s = 0; s + 1 < other.length; s += 2) {
    for (let r = 0; r + 1 < own.length; r += 2) if (other[s]! >= own[r + 1]! - DEPTH_MM && other[s + 1]! > own[r + 1]!) return true;
  }
  return false;
}
/** The same downwards. */
function below(own: readonly number[], other: readonly number[]): boolean {
  for (let s = 0; s + 1 < other.length; s += 2) {
    for (let r = 0; r + 1 < own.length; r += 2) if (other[s + 1]! <= own[r]! + DEPTH_MM && other[s]! < own[r]!) return true;
  }
  return false;
}

/** The faces of `other` that `own` touches. */
function wallsBetween(own: Placed, other: Placed): Wall[] {
  const walls: Wall[] = [];
  if ([0, 1, 2].some((k) => own.min[k]! > other.max[k]! + NEAR_MM || other.min[k]! > own.max[k]! + NEAR_MM)) return walls;
  const tree = treeOf(other.part.positions), q = other.part.positions;
  const into = thenPose(own.part.pose, inversePose(other.part.pose));
  const mine = own.part.positions;
  for (let t = 0; t + 8 < mine.length; t += 9) {
    const a = applyPose(into, [mine[t]!, mine[t + 1]!, mine[t + 2]!]) as Dir;
    const b = applyPose(into, [mine[t + 3]!, mine[t + 4]!, mine[t + 5]!]) as Dir;
    const c = applyPose(into, [mine[t + 6]!, mine[t + 7]!, mine[t + 8]!]) as Dir;
    const lo = [0, 1, 2].map((k) => Math.min(a[k]!, b[k]!, c[k]!) - NEAR_MM), hi = [0, 1, 2].map((k) => Math.max(a[k]!, b[k]!, c[k]!) + NEAR_MM);
    if (tree.nodes === 0 || [0, 1, 2].some((k) => tree.boxes[k]! > hi[k]! || tree.boxes[3 + k]! < lo[k]!)) continue;
    const n = unit(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]));
    if (!n) continue;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!, box = node * 6;
      if ([0, 1, 2].some((k) => tree.boxes[box + k]! > hi[k]! || tree.boxes[box + 3 + k]! < lo[k]!)) continue;
      if (tree.left[node]! >= 0) {
        stack.push(tree.left[node]!, tree.right[node]!);
        continue;
      }
      for (let at = tree.start[node]!; at < tree.end[node]!; at += 1) {
        const o = tree.order[at]! * 9;
        const wide = cross([q[o + 3]! - q[o]!, q[o + 4]! - q[o + 1]!, q[o + 5]! - q[o + 2]!], [q[o + 6]! - q[o]!, q[o + 7]! - q[o + 1]!, q[o + 8]! - q[o + 2]!]);
        const m = unit(wide);
        // Turned to each other, near each other's plane, and over each other.
        if (!m || dot(m, n) > -0.9 || Math.abs(dot(m, a) - dot(m, [q[o]!, q[o + 1]!, q[o + 2]!])) > NEAR_MM) continue;
        if ([0, 1, 2].some((k) => Math.min(q[o + k]!, q[o + 3 + k]!, q[o + 6 + k]!) > hi[k]! || Math.max(q[o + k]!, q[o + 3 + k]!, q[o + 6 + k]!) < lo[k]!)) continue;
        const normal = turnDir(other.part.pose, m) as Dir, area = Math.hypot(wide[0], wide[1], wide[2]) / 2;
        const same = walls.find((wall) => dot(wall.normal, normal) > 0.999);
        if (same) same.area += area;
        else walls.push({ normal, area });
      }
    }
  }
  return walls;
}

/** The ways these walls leave open, the ones with the most wall alongside first. */
function openWays(walls: readonly Wall[]): Dir[] {
  const all = walls.reduce((sum, wall) => sum + wall.area, 0);
  // Only what touches enough to hold: the rest is the end of a facet or two.
  const real = walls.filter((wall) => wall.area > all * 0.002).sort((a, b) => b.area - a.area).slice(0, 80);
  const found: { way: Dir; along: number }[] = [];
  const offer = (d: Dir) => {
    if (real.some((wall) => dot(wall.normal, d) < -0.03) || found.some((row) => dot(row.way, d) > SAME)) return;
    // Walls the part slides along say more than walls it leaves.
    found.push({ way: d, along: real.reduce((sum, wall) => sum + (dot(wall.normal, d) < 0.03 ? wall.area : 0), 0) });
  };
  for (const [k, a] of real.entries()) {
    offer(a.normal);
    for (const b of real.slice(k + 1)) {
      const turn = cross(a.normal, b.normal);
      if (Math.hypot(turn[0], turn[1], turn[2]) < 0.2) continue;
      const d = unit(turn)!;
      offer(d);
      offer(minus(d));
    }
  }
  return found.sort((a, b) => b.along - a.along).slice(0, WAYS).map((row) => row.way);
}

function inModel({ positions, pose }: ApartPart): Float64Array {
  const out = new Float64Array(positions.length - (positions.length % 9));
  for (let i = 0; i < out.length; i += 3) out.set(applyPose(pose, [positions[i]!, positions[i + 1]!, positions[i + 2]!]), i);
  return out;
}

/** The assembly at rest, and every question about one part and another, each answered once. */
class Bench {
  readonly placed: Placed[] = [];
  readonly tight = new Set<number>();
  /** The pairs of `tight` that were said to be: `ApartOptions.fits`. */
  readonly fitted = new Set<number>();
  /** The first part's three axes, both ways: tried for every part. */
  readonly base: Way[] = [];
  /** For a fitted pair, `i * parts + j`: the least that j has in i's way (`inTheWay`), of all ways tried. */
  private readonly easiest = new Map<number, number>();
  private readonly pixel: number;
  private readonly lines: Line[] = [];
  private readonly walls = new Map<number, Wall[]>();

  constructor(parts: readonly ApartPart[]) {
    for (const part of parts) {
      const box = posedBounds(part.positions, part.pose);
      if (box) this.placed.push({ id: part.id, world: inModel(part), part, min: [...box.min] as Dir, max: [...box.max] as Dir });
    }
    const size = [0, 1, 2].map((k) => Math.max(...this.placed.map((row) => row.max[k]!)) - Math.min(...this.placed.map((row) => row.min[k]!)));
    this.pixel = Math.min(PIXEL_MAX, Math.max(PIXEL_MIN, Math.max(...size) / 600));
    for (const axis of this.placed.length ? ([[0, 0, 1], [1, 0, 0], [0, 1, 0]] as Dir[]) : []) {
      const { line } = this.way(unit(turnDir(this.placed[0]!.part.pose, axis) as Dir)!);
      this.base.push({ line, back: false }, { line, back: true });
    }
  }

  pair(i: number, j: number): number {
    return i < j ? i * this.placed.length + j : j * this.placed.length + i;
  }

  way(d: Dir): Way {
    for (const line of this.lines) {
      const turn = dot(line.direction, d);
      if (Math.abs(turn) > SAME) return { line, back: turn < 0 };
    }
    const line = lineAlong(d, this.placed.length);
    this.lines.push(line);
    return { line, back: false };
  }

  /** Whether two parts touch, or nearly: within what a clearance leaves. */
  touches(i: number, j: number): boolean {
    const a = this.placed[i]!, b = this.placed[j]!;
    if ([0, 1, 2].some((k) => a.min[k]! > b.max[k]! + NEAR_MM || b.min[k]! > a.max[k]! + NEAR_MM)) return false;
    return meshDistanceWithin(a.part, b.part, NEAR_MM, NEAR_MM) !== null;
  }

  /** How far part `i` goes along `d`, by the boxes, until it is past part `j`: 0 when it never meets it. */
  past(i: number, j: number, d: Dir): number {
    const a = this.placed[i]!, b = this.placed[j]!;
    let from = 0, to = Infinity;
    for (let k = 0; k < 3; k += 1) {
      if (Math.abs(d[k]!) < 1e-9) {
        if (a.min[k]! > b.max[k]! || b.min[k]! > a.max[k]!) return 0;
        continue;
      }
      const s = (b.min[k]! - a.max[k]!) / d[k]!, e = (b.max[k]! - a.min[k]!) / d[k]!;
      from = Math.max(from, Math.min(s, e));
      to = Math.min(to, Math.max(s, e));
    }
    return to > from ? to : 0;
  }

  /**
   * How broad what part `j` has in part `i`'s way is, in columns from its edge to its middle: how far something has to
   * bend or be squeezed to let `i` past. A snap's lip and the crest of a thread are a narrow band, a wall is not.
   */
  private inTheWay({ line, back }: Way, i: number, j: number): number {
    const own = (line.columns[i] ??= columnsOf(this.placed[i]!.world, line, this.pixel));
    const other = (line.columns[j] ??= columnsOf(this.placed[j]!.world, line, this.pixel));
    let left = new Set<number>();
    for (const [at, list] of own) {
      const met = other.get(at);
      if (met && (back ? below : above)(list, met)) left.add(at);
    }
    let deep = 0;
    for (; left.size >= FEW; deep += 1) left = new Set([...left].filter((at) => left.has(at - 1) && left.has(at + 1) && left.has(at - 65536) && left.has(at + 65536)));
    return deep;
  }

  /** Whether `way` is one along which the fitted pair `i` and `j` comes apart: its easiest, or as easy as that. */
  private fitWay(way: Way, i: number, j: number): boolean {
    const key = i * this.placed.length + j;
    let least = this.easiest.get(key);
    if (least === undefined) {
      least = Math.min(...[...this.base, ...this.open(i, [j]).map((d) => this.way(d)), ...this.open(j, [i]).map((d) => this.way(minus(d)))].map((one) => this.inTheWay(one, i, j)));
      this.easiest.set(key, least);
    }
    return this.inTheWay(way, i, j) <= least + 1;
  }

  /** Whether part `j` stands in part `i`'s way. */
  blocks(way: Way, i: number, j: number): boolean {
    if (this.fitted.has(this.pair(i, j))) return !this.fitWay(way, i, j);
    const { line, back } = way, key = i * this.placed.length + j;
    let known = line.pairs.get(key);
    if (known === undefined) {
      known = 0;
      if (this.past(i, j, line.direction) > 0 || this.past(i, j, minus(line.direction)) > 0) {
        const own = (line.columns[i] ??= columnsOf(this.placed[i]!.world, line, this.pixel));
        const other = (line.columns[j] ??= columnsOf(this.placed[j]!.world, line, this.pixel));
        let up = 0, down = 0;
        const [few, many] = own.size <= other.size ? [own, other] : [other, own];
        for (const [at, list] of few) {
          const met = many.get(at);
          if (!met) continue;
          const [mine, its] = few === own ? [list, met] : [met, list];
          if (up < FEW && above(mine, its)) up += 1;
          if (down < FEW && below(mine, its)) down += 1;
          if (up >= FEW && down >= FEW) break;
        }
        known = (up >= FEW ? 1 : 0) | (down >= FEW ? 2 : 0);
      }
      line.pairs.set(key, known);
    }
    return (known & (back ? 2 : 1)) !== 0;
  }

  /** The crossing check caught `i` on `j` along `way`. */
  hold(way: Way, i: number, j: number): void {
    const key = i * this.placed.length + j;
    way.line.pairs.set(key, (way.line.pairs.get(key) ?? 0) | (way.back ? 2 : 1));
  }

  /** The ways part `i`'s contacts with `others` leave open. */
  open(i: number, others: Iterable<number>): Dir[] {
    const all: Wall[] = [];
    for (const j of others) {
      const key = i * this.placed.length + j;
      let walls = this.walls.get(key);
      if (!walls) this.walls.set(key, (walls = wallsBetween(this.placed[i]!, this.placed[j]!)));
      for (const wall of walls) {
        const same = all.find((row) => dot(row.normal, wall.normal) > 0.999);
        if (same) same.area += wall.area;
        else all.push({ ...wall });
      }
    }
    return openWays(all);
  }

  /** Where part `i`, moved `s` along `d`, crosses part `j`, by the check Pose uses; null when it does not. */
  crossing(i: number, j: number, d: Dir, s: number, surfacesOnly = true): Dir | null {
    const a = this.placed[i]!, b = this.placed[j]!;
    for (let k = 0; k < 3; k += 1) if (a.min[k]! + d[k]! * s > b.max[k]! || b.min[k]! > a.max[k]! + d[k]! * s) return null;
    const { positions, pose } = a.part;
    const moved: Affine = { m: pose.m, t: [pose.t[0] + d[0] * s, pose.t[1] + d[1] * s, pose.t[2] + d[2] * s] };
    const met = interference({ positions, pose: moved }, { positions: b.part.positions, pose: b.part.pose }, { toleranceMm: MESH_TOLERANCE_MM, surfacesOnly });
    if (met.verdict !== "crossing" && !met.nested) return null;
    return met.at ? [...met.at] : ([0, 1, 2].map((k) => (Math.max(a.min[k]!, b.min[k]!) + Math.min(a.max[k]!, b.max[k]!)) / 2) as Dir);
  }

  /** How far part `i` goes along `d` before it catches on part `j`, and where; null when it gets past. */
  catches(i: number, j: number, d: Dir): { mm: number; at: Dir } | null {
    const far = this.past(i, j, d);
    let free = 0;
    for (const s of places(far)) {
      let at = this.crossing(i, j, d, s);
      if (!at) {
        free = s;
        continue;
      }
      let end = s;
      for (let n = 0; n < 8 && end - free > 0.05; n += 1) {
        const mid = (free + end) / 2, met = this.crossing(i, j, d, mid);
        if (met) [end, at] = [mid, met];
        else free = mid;
      }
      return { mm: free, at };
    }
    return null;
  }
}

/** Where along a pull of `far` mm the crossing check looks: close together where it starts, then evenly. */
function places(far: number): number[] {
  const at: number[] = [];
  for (let s = 0.4; s < far; s *= 1.6) at.push(s);
  for (let k = 1; k < 12; k += 1) at.push((far * k) / 12);
  return at.sort((a, b) => a - b);
}

/**
 * Takes `parts` apart. It yields how many have come out, of how many, so a caller can show it and stop; `takeApart` runs
 * it through.
 */
export function* takeApartSteps(parts: readonly ApartPart[], options: ApartOptions = {}): Generator<{ out: number; of: number }, ApartAnswer, void> {
  const steps: ApartStep[] = [];
  const locked: ApartLock[] = [];
  const bench = new Bench(parts);
  const { placed, tight } = bench;
  const of = placed.length, idOf = (i: number) => placed[i]!.id;
  if (of < 2) return { steps, locked, tight: [], touching: [] };

  // --- Pairs that cross where they stand.
  const place = new Map(placed.map((row, i) => [row.id, i]));
  for (const [a, b] of options.fits ?? []) {
    const i = place.get(a), j = place.get(b);
    if (i === undefined || j === undefined || i === j) continue;
    tight.add(bench.pair(i, j));
    bench.fitted.add(bench.pair(i, j));
  }
  /** Each part's neighbours: what it touches, or is meant to be tight with. */
  const beside: Set<number>[] = placed.map(() => new Set());
  for (let i = 0; i < of; i += 1) {
    for (let j = i + 1; j < of; j += 1) {
      if (!tight.has(bench.pair(i, j)) && bench.crossing(i, j, [0, 0, 0], 0, false)) tight.add(bench.pair(i, j));
      if (!tight.has(bench.pair(i, j)) && !bench.touches(i, j)) continue;
      beside[i]!.add(j);
      beside[j]!.add(i);
    }
    yield { out: 0, of };
  }
  /** In how many heaps `set` stands, each hanging together. */
  const heaps = (set: readonly number[]): number => {
    const todo = new Set(set);
    let count = 0;
    for (const first of set) {
      if (!todo.delete(first)) continue;
      count += 1;
      const near = [first];
      while (near.length) for (const j of beside[near.pop()!]!) if (todo.delete(j)) near.push(j);
    }
    return count;
  };

  /** What each part is fixed to. Of two, the one with more fixed to it carries the other. */
  const fixed: Set<number>[] = placed.map(() => new Set());
  for (const key of bench.fitted) {
    const i = Math.floor(key / of), j = key % of;
    fixed[i]!.add(j);
    fixed[j]!.add(i);
  }
  const carriedBy = (i: number, left: ReadonlySet<number>) => [...fixed[i]!].filter((j) => left.has(j) && fixed[j]!.size < fixed[i]!.size);

  const { base } = bench;

  /** What must leave with `i` along `way`, within `left`: whatever stands in its way, and in the way of that. */
  const group = (way: Way, i: number, left: ReadonlySet<number>, most: number): number[] | null => {
    const set = [i];
    for (let at = 0; at < set.length; at += 1) {
      for (const j of left) {
        if (set.includes(j) || !bench.blocks(way, set[at]!, j)) continue;
        if (set.length >= most) return null;
        set.push(j);
      }
    }
    return set;
  };
  const travel = (set: readonly number[], rest: readonly number[], d: Dir) => Math.max(0, ...set.flatMap((i) => rest.map((j) => bench.past(i, j, d))));
  /** The pull looked at with the crossing check at places along it: a pair it finds, or null. */
  const caught = (set: readonly number[], rest: readonly number[], d: Dir, far: number): [number, number] | null => {
    const near = set.flatMap((i) => rest.filter((j) => !tight.has(bench.pair(i, j)) && bench.past(i, j, d) > 0).map((j) => [i, j] as [number, number]));
    for (const s of places(far)) for (const [i, j] of near) if (bench.crossing(i, j, d, s)) return [i, j];
    return null;
  };
  /** The pairs of a locked set that hold each other by themselves. */
  const holdsIn = (set: readonly number[]): ApartHold[] => {
    const out: ApartHold[] = [];
    for (const [k, i] of set.entries()) {
      for (const j of set.slice(k + 1)) {
        const ways = [...base, ...[...bench.open(i, [j]), ...bench.open(j, [i]).map(minus)].map((d) => bench.way(d))];
        if (!ways.every((way) => bench.blocks(way, i, j))) continue;
        let best: ApartHold | null = null;
        for (const line of new Set(ways.map((way) => way.line))) {
          const there = bench.catches(i, j, line.direction), back = bench.catches(i, j, minus(line.direction));
          const play: [number, number] = [there?.mm ?? 0, back?.mm ?? 0];
          if (!best || play[0] + play[1] > best.playMm[0] + best.playMm[1]) best = { a: idOf(i), b: idOf(j), direction: line.direction, playMm: play, at: [there?.at ?? null, back?.at ?? null] };
        }
        if (best) out.push(best);
      }
    }
    return out;
  };

  let out = 0;
  const sets: number[][] = [placed.map((_, i) => i)];
  const footprint = (i: number) => (placed[i]!.max[0] - placed[i]!.min[0]) * (placed[i]!.max[1] - placed[i]!.min[1]);
  while (sets.length) {
    const left = new Set(sets.pop()!);
    /** What the others of the set stand on. */
    const stand = left.has(0) ? 0 : [...left].reduce((most, i) => (footprint(i) > footprint(most) ? i : most));
    /** Each part's own ways out, from its contacts with what is left. */
    const own = new Map<number, Way[]>();
    /** What the part that left last is alike with, and the way it went. */
    let last: { alike: string; way: Dir } | null = null;
    while (left.size > 1) {
      type Pull = { set: number[]; way: Way; far: number; effort: number; heaps: number; load: number; other: number; split: number };
      let best: Pull | null = null;
      /** Each part's best pull by itself that leaves nothing in the air. */
      const alone = new Map<number, Pull>();
      const whole = [...left];
      const together = heaps(whole);
      /** How many more heaps there are once `set` has left: what hung on it alone, and what of it hung on the rest alone. */
      const loose = (set: readonly number[], rest: readonly number[]): number => {
        const count = () => Math.max(0, heaps(rest) - together) + heaps(set) - 1;
        if (set.length > 1) return count();
        let known = without.get(set[0]!);
        if (known === undefined) without.set(set[0]!, (known = count()));
        return known;
      };
      const without = new Map<number, number>();
      /** Nothing is left hanging in the air by the best pull so far. */
      const clean = () => best !== null && best.heaps === 0;
      const before = (a: Pull, b: Pull) => Math.min(1, a.heaps) - Math.min(1, b.heaps) || a.set.length - b.set.length || Number(a.set.includes(stand)) - Number(b.set.includes(stand)) || a.heaps - b.heaps || a.load - b.load || a.other - b.other || a.split - b.split || (Math.abs(a.effort - b.effort) < 1e-6 ? 0 : a.effort - b.effort);
      const better = (way: Way, i: number, most: number) => {
        const set = group(way, i, left, clean() ? Math.min(best!.set.length, most) : most);
        if (!set) return;
        const rest = whole.filter((j) => !set.includes(j));
        const apart = loose(set, rest);
        if (clean() && apart > 0) return;
        const far = travel(set, rest, wayOf(way));
        const d = wayOf(way);
        const other = !last || set.length > 1 || options.alike?.get(idOf(set[0]!)) !== last.alike ? 2 : dot(d, last.way) > SAME ? 0 : 1;
        // A part is easily put on from above, less so from below.
        const effort = far * (d[2] > 0.9 ? 0.5 : d[2] < -0.9 ? 2 : 1);
        const pull: Pull = { set, way, far, effort, heaps: apart, load: 0, other, split: 0 };
        if (!best || before(pull, best) < 0) best = pull;
        const known = alone.get(i);
        if (set.length === 1 && apart === 0 && (!known || before(pull, known) < 0)) alone.set(i, pull);
      };
      /** Of the parts that leave by themselves, the best once it counts what else could: what they carry, and others like them. */
      const inTurn = () => {
        const stuck = new Set(whole.filter((i) => !alone.has(i)).map((i) => options.alike?.get(idOf(i))));
        for (const [i, pull] of alone) {
          pull.load = Number(carriedBy(i, left).some((j) => alone.has(j)));
          pull.split = Number(options.alike !== undefined && stuck.has(options.alike.get(idOf(i))));
        }
        for (const pull of alone.values()) if (!best || before(pull, best) < 0) best = pull;
      };
      const ownWays = (i: number) => {
        let ways = own.get(i);
        if (!ways) own.set(i, (ways = bench.open(i, [...left].filter((j) => j !== i)).map((d) => bench.way(d))));
        return ways;
      };
      // One part along an axis; else one part along a way of its own; else the smallest group, half of what is left at most:
      // the first of these that leaves nothing hanging in the air, or, when none does, the first there is. Of several, one
      // like the last, then the one with the least effort, so what is on the outside goes first.
      // Of those that leave as well, the last in the list goes first: turned round, screw 1 comes before screw 2.
      whole.reverse();
      for (const i of whole) for (const way of base) better(way, i, 1);
      if (clean()) inTurn();
      if (!clean()) {
        for (const i of whole) {
          for (const way of ownWays(i)) better(way, i, 1);
          yield { out, of };
        }
      }
      if (!clean()) {
        const most = Math.floor(left.size / 2);
        for (const i of whole) {
          for (const way of [...base, ...ownWays(i)]) better(way, i, most);
          yield { out, of };
        }
      }
      if (!best) {
        locked.push({ parts: [...left].map(idOf), holds: holdsIn([...left]) });
        break;
      }
      const { set: found, way: along, far }: Pull = best;
      const others = [...left].filter((j) => !found.includes(j));
      const hit = caught(found, others, wayOf(along), far);
      yield { out, of };
      if (hit) {
        bench.hold(along, hit[0], hit[1]);
        continue;
      }
      // What the others stand on stays: they leave it the other way.
      const [set, rest, way] = found.includes(stand) ? [others, found, { line: along.line, back: !along.back }] : [found, others, along];
      for (const i of set) left.delete(i);
      // A part that lost a neighbour may have a way it did not have.
      for (const i of [...own.keys()]) if (!left.has(i) || set.some((j) => bench.past(i, j, [0, 0, 0]) > 0)) own.delete(i);
      steps.push({ parts: set.map(idOf), rest: rest.map(idOf), direction: wayOf(way), travelMm: far });
      const alike = set.length === 1 ? options.alike?.get(idOf(set[0]!)) : undefined;
      last = alike === undefined ? null : { alike, way: wayOf(way) };
      if (set.length > 1) sets.push(set);
      else out += 1;
    }
    if (left.size === 1) out += 1;
  }
  return { steps, locked, tight: [...tight].filter((key) => !bench.fitted.has(key)).map((key): [string, string] => [idOf(Math.floor(key / of)), idOf(key % of)]), touching: beside.flatMap((near, i) => [...near].filter((j) => j > i).map((j): [string, string] => [idOf(i), idOf(j)])) };
}

/** `takeApartSteps` run through. */
export function takeApart(parts: readonly ApartPart[], options: ApartOptions = {}): ApartAnswer {
  const run = takeApartSteps(parts, options);
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}
