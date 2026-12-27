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
 * It is tried along the axes of its own shape too: a pin with room in its slots touches nothing that says which way. And
 * before parts are said to be locked, they are tried along the ways that a face close by only leans into, and all round:
 * through a wide opening a part may leave at a slant that no face of it points out.
 *
 * The columns see the whole way but only every `pixel` mm across. So each pull is run once more through the crossing
 * check that Pose and the animations use, at places along the way; a pair it finds crossing blocks that pull. Flush walls
 * that slide along each other do not count: what crosses has to stand deeper in the other than two meshes may.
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
import { crossesDeep, meshDistanceWithin, overlapDepth, triangleDistance } from "./contact.ts";
import { applyPose, IDENTITY_POSE, inversePose, posedBounds, thenPose, turnDir, turnOffset, type Affine } from "./model-space.ts";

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
  /** Glued pairs that stand in each other, and how deep in mm, the deepest first. Glue does not make room: one needs a seat cut in it. */
  overlaps: [string, string, number][];
  /** Pairs that touch where they stand, tight ones and fits among them. */
  touching: [string, string][];
}

export interface ApartOptions {
  /**
   * Pairs meant to be tight (`Assembly.fits`): pressed, threaded or snapped. Such a pair does come apart, whatever has to
   * be squeezed, bent or screwed past on the way, but only along its easiest way (`Bench.fitWay`): a pin is not pulled
   * sideways through its wall.
   */
  fits?: readonly (readonly [string, string])[];
  /** Pairs that are glued: they hang together, and the smaller is carried, but each has to get there like any other part. */
  glued?: readonly (readonly [string, string])[];
  /** What each part is alike with, by its id (`buildParts` in build-steps.ts): of what can leave as well, like parts go one after another. */
  alike?: ReadonlyMap<string, string>;
  /** `KEEP_BYTES`, for a test of what is forgotten. */
  keepBytes?: number;
}

/** Solid this deep over another part's is contact: meshes, clearances and a thread's bite. */
const DEPTH_MM = 0.35;
/** Columns in which a part must stand in the way before it does: fewer are the two meshes' edges side by side. */
const FEW = 4;
const PIXEL_MIN = 0.15;
const PIXEL_MAX = 0.5;
/** Two directions closer than this are one to a person, and among the ways a part's contacts leave: the cosine of 1°. */
const SAME = 0.99985;
/**
 * A part asks along a line that is there already when, over its own length, the two are this close: what the crossing check
 * does not see. A long pin has a tenth of a millimetre in its hole, and half a degree is more than that.
 */
const SLIP_MM = MESH_TOLERANCE_MM;
/** Faces this close, turned to each other, are in contact. */
const NEAR_MM = 0.4;
/** Glued parts that stand deeper in each other than this overlap: less is the two meshes, each within `MESH_TOLERANCE_MM` of its solid. */
const GLUE_MM = 3 * MESH_TOLERANCE_MM;
/** Ways out tried from one part's contacts. */
const WAYS = 4;
/** Lines tried all round, some 14° apart, before parts are said to be locked. */
const ROUND = 96;
/** An axis of a shape stands out when this much more or less of the surface, of all of it, faces along it than along the others. */
const STANDS_OUT = 0.01;
/**
 * What the lines beyond the first part's axes may hold between them, in bytes. Every part has ways of its own, so a large
 * assembly asks along a thousand lines and more. Over this, the oldest forget their columns, and only when that is not
 * enough what they found: both are worked out again when they are asked for.
 */
const KEEP_BYTES = 256 * 1024 * 1024;

const dot = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Dir, b: Dir): Dir => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a: Dir): Dir => [-a[0], -a[1], -a[2]];
function unit(a: Dir): Dir | null {
  const length = Math.hypot(a[0], a[1], a[2]);
  return length > 1e-9 ? [a[0] / length, a[1] / length, a[2] / length] : null;
}

/** A part in model space: its triangles, nine numbers each, its box, the middle and the half sides of the box it has in its own frame, and how long that is corner to corner. */
interface Placed {
  id: string;
  world: Float64Array;
  part: ApartPart;
  min: Dir;
  max: Dir;
  middle: Dir;
  sides: [Dir, Dir, Dir];
  long: number;
}

/** A face of one part that another touches: its outward normal, and how much of it. */
interface Wall {
  normal: Dir;
  area: number;
}

/** A part's columns along a line: a grid of pixels over the part, and for each the heights at which its surface is crossed, sorted. */
interface Columns {
  /** The grid's first pixel, and how many there are each way. */
  x: number;
  y: number;
  wide: number;
  high: number;
  /** Where the heights of each pixel begin, row by row, and one more at the end. */
  from: Uint32Array;
  heights: Float64Array;
}

/** A line through the assembly, with what was worked out along it so far. */
interface Line {
  direction: Dir;
  u: Dir;
  v: Dir;
  columns: (Columns | undefined)[];
  /** At `i * parts + j`: 0 while not known, else 4 and whether j stands in i's way there (1), back (2) or both. */
  pairs: Uint8Array | null;
  /** What the crossing check found in the way, as in `pairs`. It is never forgotten. */
  held: Map<number, number>;
  /** For fitted pairs, at `(i * parts + j) * 2`, one more for back: how much of j is in i's way (`Bench.inTheWay`). Few, and not forgotten. */
  eased: Map<number, number>;
  /** What `columns` hold, in bytes. */
  bytes: number;
}

/** One way along a line. */
interface Way {
  line: Line;
  back: boolean;
}

function lineAlong(direction: Dir, parts: number): Line {
  const u = unit(Math.abs(direction[0]) < 0.9 ? cross(direction, [1, 0, 0]) : cross(direction, [0, 1, 0]))!;
  return { direction, u, v: cross(direction, u), columns: new Array<Columns | undefined>(parts), pairs: null, held: new Map(), eased: new Map(), bytes: 0 };
}
const wayOf = (way: Way): Dir => (way.back ? minus(way.line.direction) : way.line.direction);

/** The crossings of one part as they are found: which pixel, and how high. Used again for every part. */
let hitPixel = new Uint32Array(1 << 16), hitHeight = new Float64Array(1 << 16);

/** Off the grid, so a column does not run along the faces and edges of a part drawn on round numbers. */
const OFF_U = 0.0037, OFF_V = 0.0071;

/** The triangles of a part, by where they begin in `world`, whose boxes lie over `own`'s grid along `line`: the rest of a large part is not looked at. */
function* trianglesOver({ part }: Placed, { u, v }: Line, own: Columns, pixel: number): Generator<number, void> {
  const tree = treeOf(part.positions), { m, t } = part.pose;
  if (!tree.nodes) return;
  // What a point of the part's own frame is across the line.
  const sides = ([[u, OFF_U, own.x, own.wide], [v, OFF_V, own.y, own.high]] as const).map(([d, off, first, count]) => ({
    d: [0, 1, 2].map((k) => (m[k]! * d[0] + m[3 + k]! * d[1] + m[6 + k]! * d[2]) / pixel), at: (t[0]! * d[0] + t[1]! * d[1] + t[2]! * d[2]) / pixel - off, lo: first - 0.01, hi: first + count - 0.99,
  }));
  const stack = [0];
  while (stack.length) {
    const node = stack.pop()!, box = node * 6;
    if (sides.some(({ d, at, lo, hi }) => {
      let least = at, most = at;
      for (let k = 0; k < 3; k += 1) {
        const a = d[k]! * tree.boxes[box + k]!, b = d[k]! * tree.boxes[box + 3 + k]!;
        least += Math.min(a, b);
        most += Math.max(a, b);
      }
      return least > hi || most < lo;
    })) continue;
    if (tree.left[node]! >= 0) stack.push(tree.left[node]!, tree.right[node]!);
    else for (let k = tree.start[node]!; k < tree.end[node]!; k += 1) yield tree.order[k]! * 9;
  }
}

/** The columns of a part along `line`, of all of it or only on the grid of `own`. */
function columnsOf(placed: Placed, line: Line, pixel: number, own?: Columns): Columns {
  const { world } = placed, { direction, u, v } = line;
  const across = (at: number, d: Dir, off: number) => (world[at]! * d[0] + world[at + 1]! * d[1] + world[at + 2]! * d[2]) / pixel - off;
  let left = Infinity, right = -Infinity, low = Infinity, top = -Infinity;
  const triangles: Iterable<number> = own ? [...trianglesOver(placed, line, own, pixel)] : { *[Symbol.iterator]() { for (let at = 0; at < world.length; at += 9) yield at; } };
  for (const first of triangles) {
    for (let at = first; at < first + 9; at += 3) {
      const px = across(at, u, OFF_U), py = across(at, v, OFF_V);
      if (px < left) left = px;
      if (px > right) right = px;
      if (py < low) low = py;
      if (py > top) top = py;
    }
  }
  if (own) [left, right, low, top] = [Math.max(left, own.x), Math.min(right, own.x + own.wide - 1), Math.max(low, own.y), Math.min(top, own.y + own.high - 1)];
  const x = Math.ceil(left), y = Math.ceil(low), wide = Math.max(0, Math.floor(right) - x + 1), high = Math.max(0, Math.floor(top) - y + 1);
  if (!(wide > 0 && high > 0)) return { x: 0, y: 0, wide: 0, high: 0, from: new Uint32Array(1), heights: new Float64Array(0) };
  const from = new Uint32Array(wide * high + 1);
  let hits = 0;
  for (const at of triangles) {
    const ax = across(at, u, OFF_U), bx = across(at + 3, u, OFF_U), cx = across(at + 6, u, OFF_U);
    const ay = across(at, v, OFF_V), by = across(at + 3, v, OFF_V), cy = across(at + 6, v, OFF_V);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(x, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(x + wide - 1, Math.floor(Math.max(ax, bx, cx)));
    const y0 = Math.max(y, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(y + high - 1, Math.floor(Math.max(ay, by, cy)));
    if (x0 > x1 || y0 > y1) continue;
    const along = (k: number) => world[at + k]! * direction[0] + world[at + k + 1]! * direction[1] + world[at + k + 2]! * direction[2];
    const ah = along(0), bh = along(3), ch = along(6);
    for (let py = y0; py <= y1; py += 1) {
      for (let px = x0; px <= x1; px += 1) {
        const a = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const b = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const c = 1 - a - b;
        if (a < 0 || b < 0 || c < 0) continue;
        if (hits === hitPixel.length) {
          const pixels = new Uint32Array(hits * 2), heights = new Float64Array(hits * 2);
          pixels.set(hitPixel);
          heights.set(hitHeight);
          hitPixel = pixels;
          hitHeight = heights;
        }
        const cell = (py - y) * wide + (px - x);
        hitPixel[hits] = cell;
        hitHeight[hits] = a * ah + b * bh + c * ch;
        hits += 1;
        from[cell + 1]! += 1;
      }
    }
  }
  for (let cell = 1; cell < from.length; cell += 1) from[cell]! += from[cell - 1]!;
  const heights = new Float64Array(hits), next = from.slice(0, -1);
  for (let k = 0; k < hits; k += 1) {
    // Each goes in below the higher ones its pixel has so far.
    const cell = hitPixel[k]!, height = hitHeight[k]!;
    let to = next[cell]!;
    next[cell] = to + 1;
    for (; to > from[cell]! && heights[to - 1]! > height; to -= 1) heights[to] = heights[to - 1]!;
    heights[to] = height;
  }
  return { x, y, wide, high, from, heights };
}

/** Whether `other` has solid above some of `own`'s, in pixel `a` of the one and `b` of the other. */
function above(own: Columns, a: number, other: Columns, b: number): boolean {
  const mine = own.heights, its = other.heights, end = own.from[a + 1]!, last = other.from[b + 1]!;
  for (let s = other.from[b]!; s + 1 < last; s += 2) {
    for (let r = own.from[a]!; r + 1 < end; r += 2) if (its[s]! >= mine[r + 1]! - DEPTH_MM && its[s + 1]! > mine[r + 1]!) return true;
  }
  return false;
}
/** The same downwards. */
function below(own: Columns, a: number, other: Columns, b: number): boolean {
  const mine = own.heights, its = other.heights, end = own.from[a + 1]!, last = other.from[b + 1]!;
  for (let s = other.from[b]!; s + 1 < last; s += 2) {
    for (let r = own.from[a]!; r + 1 < end; r += 2) if (its[s + 1]! <= mine[r]! + DEPTH_MM && its[s]! < mine[r]!) return true;
  }
  return false;
}
/** The pixels two parts' grids share: the first, and how many each way. */
function overlap(own: Columns, other: Columns) {
  const x = Math.max(own.x, other.x), y = Math.max(own.y, other.y);
  return { x, y, wide: Math.min(own.x + own.wide, other.x + other.wide) - x, high: Math.min(own.y + own.high, other.y + other.high) - y };
}

/** The faces of `other` that `own` touches. */
function wallsBetween(own: Placed, other: Placed): Wall[] {
  const walls: Wall[] = [];
  if ([0, 1, 2].some((k) => own.min[k]! > other.max[k]! + NEAR_MM || other.min[k]! > own.max[k]! + NEAR_MM)) return walls;
  const tree = treeOf(other.part.positions), q = other.part.positions;
  const into = thenPose(own.part.pose, inversePose(other.part.pose));
  const mine = own.part.positions, { world } = own;
  for (let t = 0; t + 8 < mine.length; t += 9) {
    if ([0, 1, 2].some((k) => Math.min(world[t + k]!, world[t + 3 + k]!, world[t + 6 + k]!) > other.max[k]! + NEAR_MM || Math.max(world[t + k]!, world[t + 3 + k]!, world[t + 6 + k]!) < other.min[k]! - NEAR_MM)) continue;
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
        // Turned to each other, and near each other: the triangles of a long pin reach from one end to the other.
        if (!m || dot(m, n) > -0.9) continue;
        if ([0, 1, 2].some((k) => Math.min(q[o + k]!, q[o + 3 + k]!, q[o + 6 + k]!) > hi[k]! || Math.max(q[o + k]!, q[o + 3 + k]!, q[o + 6 + k]!) < lo[k]!)) continue;
        if (triangleDistance([a, b, c], [[q[o]!, q[o + 1]!, q[o + 2]!], [q[o + 3]!, q[o + 4]!, q[o + 5]!], [q[o + 6]!, q[o + 7]!, q[o + 8]!]]) > NEAR_MM) continue;
        const normal = turnDir(other.part.pose, m) as Dir, area = Math.hypot(wide[0], wide[1], wide[2]) / 2;
        const same = walls.find((wall) => dot(wall.normal, normal) > 0.999);
        if (same) same.area += area;
        else walls.push({ normal, area });
      }
    }
  }
  return walls;
}

/** Only what touches enough to hold, the largest first: the rest is the end of a facet or two. */
function realWalls(walls: readonly Wall[]): Wall[] {
  const all = walls.reduce((sum, wall) => sum + wall.area, 0);
  return walls.filter((wall) => wall.area > all * 0.002).sort((a, b) => b.area - a.area);
}

/**
 * The ways these walls leave open, the ones with the most wall alongside first. With `leaning`, the ways that some of
 * them lean into instead, the least of them first: there may be room enough to pass, which only trying says.
 */
function openWays(walls: readonly Wall[], leaning = false): Dir[] {
  const real = realWalls(walls).slice(0, 80);
  const ways: { way: Dir; open: number }[] = [];
  const offer = (d: Dir) => {
    if (real.some((wall) => dot(wall.normal, d) < -0.03) !== leaning) return;
    // There are thousands of pairs of walls, and most say the same few ways: the first of each will do.
    if (!leaning && ways.some(({ way }) => dot(way, d) > SAME)) return;
    // Walls the part slides along say more than walls it leaves; of those it runs into, the less the better.
    const open = real.reduce((sum, wall) => sum + (leaning ? Math.min(0, dot(wall.normal, d)) * wall.area : dot(wall.normal, d) < 0.03 ? wall.area : 0), 0);
    ways.push({ way: d, open });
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
  const found: Dir[] = [];
  for (const { way } of ways.sort((a, b) => b.open - a.open)) {
    if (found.length === WAYS) break;
    if (!found.some((d) => dot(d, way) > SAME)) found.push(way);
  }
  return found;
}

/**
 * The axes of a part's own shape, by which way its surface faces: the axis of a pin, a screw or a ring, the thin way of a
 * plate. Of a cube or a ball none stands out, and there is none.
 */
function shapeAxes(world: Float64Array): Dir[] {
  // How much of the surface faces along each two of x, y and z; its own axes by Jacobi's turns.
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let at = 0; at < world.length; at += 9) {
    const n = cross([world[at + 3]! - world[at]!, world[at + 4]! - world[at + 1]!, world[at + 5]! - world[at + 2]!], [world[at + 6]! - world[at]!, world[at + 7]! - world[at + 1]!, world[at + 8]! - world[at + 2]!]);
    const size = Math.hypot(n[0], n[1], n[2]);
    if (size > 0) for (let i = 0; i < 3; i += 1) for (let j = 0; j < 3; j += 1) m[i]![j]! += (n[i]! * n[j]!) / size;
  }
  const all = m[0]![0]! + m[1]![1]! + m[2]![2]!;
  if (!(all > 0)) return [];
  for (let round = 0; round < 24; round += 1) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      if (Math.abs(m[p]![q]!) < 1e-15 * all) continue;
      const turn = Math.atan2(2 * m[p]![q]!, m[q]![q]! - m[p]![p]!) / 2, c = Math.cos(turn), s = Math.sin(turn);
      const mix = (rows: number[][]) => { for (let k = 0; k < 3; k += 1) [rows[p]![k], rows[q]![k]] = [c * rows[p]![k]! - s * rows[q]![k]!, s * rows[p]![k]! + c * rows[q]![k]!]; };
      mix(m);
      for (const row of m) [row[p], row[q]] = [c * row[p]! - s * row[q]!, s * row[p]! + c * row[q]!];
      mix(axes);
    }
  }
  return [0, 1, 2].filter((k) => [0, 1, 2].every((j) => j === k || Math.abs(m[j]![j]! - m[k]![k]!) > STANDS_OUT * all)).map((k) => unit(axes[k] as Dir)!);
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
  /** The lines that hold columns and may forget them, and those that hold what they found: the oldest first. */
  private readonly cut = new Set<Line>();
  private readonly found = new Set<Line>();
  private kept = 0;
  private readonly keepBytes: number;
  private readonly walls = new Map<number, Wall[]>();
  private readonly axes = new Map<number, Dir[]>();
  private all: Way[] | undefined;

  constructor(parts: readonly ApartPart[], keepBytes: number) {
    this.keepBytes = keepBytes;
    for (const part of parts) {
      const own = posedBounds(part.positions, IDENTITY_POSE), box = posedBounds(part.positions, part.pose);
      if (!own || !box) continue;
      const half = [0, 1, 2].map((k) => (own.max[k]! - own.min[k]!) / 2);
      const middle = applyPose(part.pose, [0, 1, 2].map((k) => (own.min[k]! + own.max[k]!) / 2) as Dir) as Dir;
      const sides = [[half[0]!, 0, 0], [0, half[1]!, 0], [0, 0, half[2]!]].map((side) => turnOffset(part.pose, side)) as [Dir, Dir, Dir];
      this.placed.push({ id: part.id, world: inModel(part), part, min: [...box.min] as Dir, max: [...box.max] as Dir, middle, sides, long: 2 * Math.hypot(...sides.map((side) => Math.hypot(...side))) });
    }
    const size = [0, 1, 2].map((k) => Math.max(...this.placed.map((row) => row.max[k]!)) - Math.min(...this.placed.map((row) => row.min[k]!)));
    this.pixel = Math.min(PIXEL_MAX, Math.max(PIXEL_MIN, Math.max(...size) / 600));
    for (const axis of this.placed.length ? ([[0, 0, 1], [1, 0, 0], [0, 1, 0]] as Dir[]) : []) {
      const { line } = this.way(unit(turnDir(this.placed[0]!.part.pose, axis) as Dir)!, this.placed[0]!.long);
      this.base.push({ line, back: false }, { line, back: true });
    }
  }

  pair(i: number, j: number): number {
    return i < j ? i * this.placed.length + j : j * this.placed.length + i;
  }

  /** The way `d` for a part `long` mm long: along a line that is there already when the part could not tell. */
  way(d: Dir, long: number): Way {
    for (const line of this.lines) {
      const off = cross(line.direction, d);
      if (Math.hypot(off[0], off[1], off[2]) * long <= SLIP_MM) return { line, back: dot(line.direction, d) < 0 };
    }
    const line = lineAlong(d, this.placed.length);
    this.lines.push(line);
    return { line, back: false };
  }

  /** Forgets, the oldest first, until what the lines hold fits. `now` is in use and keeps what it has. */
  private forget(now: Line): void {
    for (const line of this.cut) {
      if (this.kept <= this.keepBytes) return;
      if (line === now) continue;
      this.cut.delete(line);
      this.kept -= line.bytes;
      line.bytes = 0;
      line.columns.fill(undefined);
    }
    for (const line of this.found) {
      if (this.kept <= this.keepBytes) return;
      if (line === now) continue;
      this.found.delete(line);
      this.kept -= line.pairs!.byteLength;
      line.pairs = null;
    }
  }
  /** Every part is asked along the first part's axes, over and over: what those hold is not counted, and stays. */
  private stays(line: Line): boolean {
    return this.base.some((way) => way.line === line);
  }

  private columns(line: Line, i: number): Columns {
    let known = line.columns[i];
    if (!known) {
      line.columns[i] = known = columnsOf(this.placed[i]!, line, this.pixel);
      if (!this.stays(line)) {
        const bytes = known.from.byteLength + known.heights.byteLength;
        line.bytes += bytes;
        this.kept += bytes;
        this.cut.add(line);
        this.forget(line);
      }
    }
    return known;
  }

  /** The columns of parts `i` and `j` where they lie over each other. Along the first part's axes, which every part asks for, both are known whole. */
  private facing(line: Line, i: number, j: number): [Columns, Columns] {
    const own = this.columns(line, i);
    return [own, line.columns[j] ?? (this.stays(line) ? this.columns(line, j) : columnsOf(this.placed[j]!, line, this.pixel, own))];
  }

  /** Whether the boxes of two parts lie over each other along `line`: when not, no column goes through both. */
  private over({ u, v }: Line, i: number, j: number): boolean {
    const a = this.placed[i]!, b = this.placed[j]!;
    for (const d of [u, v]) {
      let reach = this.pixel;
      for (let k = 0; k < 3; k += 1) reach += Math.abs(dot(a.sides[k]!, d)) + Math.abs(dot(b.sides[k]!, d));
      if (Math.abs(dot(a.middle, d) - dot(b.middle, d)) > reach) return false;
    }
    return true;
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
    const key = (i * this.placed.length + j) * 2 + Number(back);
    let known = line.eased.get(key);
    if (known === undefined) line.eased.set(key, (known = this.over(line, i, j) ? this.breadth(line, back, i, j) : 0));
    return known;
  }
  private breadth(line: Line, back: boolean, i: number, j: number): number {
    const [own, other] = this.facing(line, i, j), both = overlap(own, other);
    if (both.wide < 1 || both.high < 1) return 0;
    // A row and a column more on every side, so that a pixel at the edge has neighbours too.
    const row = both.wide + 2;
    let left = new Uint8Array(row * (both.high + 2)), count = 0;
    for (let y = 0; y < both.high; y += 1) {
      const a = (both.y + y - own.y) * own.wide + both.x - own.x, b = (both.y + y - other.y) * other.wide + both.x - other.x;
      for (let x = 0; x < both.wide; x += 1) {
        if (!(back ? below : above)(own, a + x, other, b + x)) continue;
        left[(y + 1) * row + x + 1] = 1;
        count += 1;
      }
    }
    let deep = 0;
    for (; count >= FEW; deep += 1) {
      const inner = new Uint8Array(left.length);
      count = 0;
      for (let at = row; at < left.length - row; at += 1) {
        if (!(left[at]! & left[at - 1]! & left[at + 1]! & left[at - row]! & left[at + row]!)) continue;
        inner[at] = 1;
        count += 1;
      }
      left = inner;
    }
    return deep;
  }

  /** Whether `way` is one along which the fitted pair `i` and `j` comes apart: its easiest, or as easy as that. */
  private fitWay(way: Way, i: number, j: number): boolean {
    const key = i * this.placed.length + j;
    let least = this.easiest.get(key);
    if (least === undefined) {
      least = Math.min(...this.waysApart(i, j).map((one) => this.inTheWay(one, i, j)));
      this.easiest.set(key, least);
    }
    return this.inTheWay(way, i, j) <= least + 1;
  }

  /** Whether part `j` stands in part `i`'s way. */
  blocks(way: Way, i: number, j: number): boolean {
    if (this.fitted.has(this.pair(i, j))) return !this.fitWay(way, i, j);
    const { line, back } = way, key = i * this.placed.length + j;
    let known = line.pairs?.[key] ?? 0;
    if (!known) {
      known = 4;
      if ((this.past(i, j, line.direction) > 0 || this.past(i, j, minus(line.direction)) > 0) && this.over(line, i, j)) {
        const [own, other] = this.facing(line, i, j), both = overlap(own, other);
        let up = 0, down = 0;
        for (let y = 0; y < both.high && (up < FEW || down < FEW); y += 1) {
          const a = (both.y + y - own.y) * own.wide + both.x - own.x, b = (both.y + y - other.y) * other.wide + both.x - other.x;
          for (let x = 0; x < both.wide; x += 1) {
            if (up < FEW && above(own, a + x, other, b + x)) up += 1;
            if (down < FEW && below(own, a + x, other, b + x)) down += 1;
          }
        }
        known |= (up >= FEW ? 1 : 0) | (down >= FEW ? 2 : 0);
      }
      if (!line.pairs) {
        line.pairs = new Uint8Array(this.placed.length ** 2);
        if (!this.stays(line)) {
          this.kept += line.pairs.byteLength;
          this.found.add(line);
          this.forget(line);
        }
      }
      line.pairs[key] = known;
    }
    return ((known | (line.held.get(key) ?? 0)) & (back ? 2 : 1)) !== 0;
  }

  /** The crossing check caught `i` on `j` along `way`. */
  hold(way: Way, i: number, j: number): void {
    const key = i * this.placed.length + j;
    way.line.held.set(key, (way.line.held.get(key) ?? 0) | (way.back ? 2 : 1));
  }

  /** Part `i`'s own ways: those its contacts with `others` leave open, and the axes of its shape, both ways. */
  own(i: number, others: Iterable<number>): Way[] {
    const { long, world } = this.placed[i]!;
    let axes = this.axes.get(i);
    if (!axes) this.axes.set(i, (axes = shapeAxes(world)));
    const ways: Way[] = [];
    for (const d of [...this.open(i, others), ...axes.flatMap((axis) => [axis, minus(axis)])]) {
      const way = this.way(d, long);
      if (!ways.some((known) => known.line === way.line && known.back === way.back)) ways.push(way);
    }
    return ways;
  }

  /** Of the ways all round, those on which part `i` does not run straight into something of `others` that is right there. */
  round(i: number, others: Iterable<number>): Way[] {
    const walls = realWalls(this.near(i, others));
    return this.allRound().filter((way) => !walls.some((wall) => dot(wall.normal, wayOf(way)) < -0.5));
  }
  allRound(): Way[] {
    return (this.all ??= Array.from({ length: ROUND }, (_, k) => {
      const z = (k + 0.5) / ROUND, r = Math.sqrt(1 - z * z), turn = k * Math.PI * (3 - Math.sqrt(5));
      return this.way([r * Math.cos(turn), r * Math.sin(turn), z], this.placed[0]!.long).line;
    }).flatMap((line) => [{ line, back: false }, { line, back: true }]));
  }

  /** The ways on which part `i` may leave part `j`: the first part's axes, its own and, the other way, those of `j`. */
  waysApart(i: number, j: number): Way[] {
    return [...this.base, ...this.own(i, [j]), ...this.own(j, [i]).map(({ line, back }) => ({ line, back: !back }))];
  }

  /** The ways part `i`'s contacts with `others` leave open, or those they only lean into (`openWays`). */
  open(i: number, others: Iterable<number>, leaning = false): Dir[] {
    return openWays(this.near(i, others), leaning);
  }
  /** The faces of `others` that part `i` touches. */
  private near(i: number, others: Iterable<number>): Wall[] {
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
    return all;
  }

  /** Where parts `i` and `j` cross as they stand, by the check Pose uses; null when they do not. */
  crossed(i: number, j: number): Dir | null {
    const a = this.placed[i]!, b = this.placed[j]!;
    const met = interference(a.part, b.part, { toleranceMm: MESH_TOLERANCE_MM });
    if (met.verdict !== "crossing" && !met.nested) return null;
    return met.at ? [...met.at] : ([0, 1, 2].map((k) => (Math.max(a.min[k]!, b.min[k]!) + Math.min(a.max[k]!, b.max[k]!)) / 2) as Dir);
  }

  /** Where part `i`, moved `s` along `d`, stands in part `j` deeper than meshes may; null when it does not. */
  crossing(i: number, j: number, d: Dir, s: number): Dir | null {
    const a = this.placed[i]!, b = this.placed[j]!;
    for (let k = 0; k < 3; k += 1) if (a.min[k]! + d[k]! * s > b.max[k]! || b.min[k]! > a.max[k]! + d[k]! * s) return null;
    const { positions, pose } = a.part;
    const moved: Affine = { m: pose.m, t: [pose.t[0] + d[0] * s, pose.t[1] + d[1] * s, pose.t[2] + d[2] * s] };
    return crossesDeep({ positions, pose: moved }, b.part, MESH_TOLERANCE_MM);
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
  const bench = new Bench(parts, options.keepBytes ?? KEEP_BYTES);
  const { placed, tight } = bench;
  const of = placed.length, idOf = (i: number) => placed[i]!.id;
  if (of < 2) return { steps, locked, tight: [], overlaps: [], touching: [] };

  // --- Pairs that cross where they stand.
  const place = new Map(placed.map((row, i) => [row.id, i]));
  const keysOf = (pairs: ApartOptions["fits"]) => (pairs ?? []).flatMap(([a, b]) => {
    const i = place.get(a), j = place.get(b);
    return i === undefined || j === undefined || i === j ? [] : [bench.pair(i, j)];
  });
  for (const key of keysOf(options.fits)) {
    tight.add(key);
    bench.fitted.add(key);
  }
  const glued = new Set(keysOf(options.glued).filter((key) => !bench.fitted.has(key)));
  const overlaps: ApartAnswer["overlaps"] = [];
  /** Each part's neighbours: what it touches, or is meant to be tight with. */
  const beside: Set<number>[] = placed.map(() => new Set());
  for (let i = 0; i < of; i += 1) {
    for (let j = i + 1; j < of; j += 1) {
      const key = bench.pair(i, j);
      if (!tight.has(key) && bench.crossed(i, j)) {
        tight.add(key);
        const deep = glued.has(key) ? overlapDepth(placed[i]!.part, placed[j]!.part) : 0;
        if (deep > GLUE_MM) overlaps.push([idOf(i), idOf(j), deep]);
      }
      if (!tight.has(key) && !glued.has(key) && !bench.touches(i, j)) continue;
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
  for (const key of [...bench.fitted, ...glued]) {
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
        const ways = bench.waysApart(i, j);
        if (![...ways, ...bench.allRound()].every((way) => bench.blocks(way, i, j))) continue;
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
    /** Each part's own ways out, from its shape and its contacts with what is left, and the ways those only lean into. */
    const own = new Map<number, Way[]>(), leaning = new Map<number, Way[]>();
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
      const others = (i: number) => [...left].filter((j) => j !== i);
      const ownWays = (i: number) => {
        let ways = own.get(i);
        if (!ways) own.set(i, (ways = bench.own(i, others(i))));
        return ways;
      };
      const leaningWays = (i: number) => {
        let ways = leaning.get(i);
        if (!ways) leaning.set(i, (ways = bench.open(i, others(i), true).map((d) => bench.way(d, placed[i]!.long))));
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
        // The axes first, which are known by now: a small group found there ends the search along the other ways early.
        const most = Math.floor(left.size / 2);
        for (const i of whole) for (const way of base) better(way, i, most);
        for (const i of whole) {
          for (const way of ownWays(i)) better(way, i, most);
          yield { out, of };
        }
      }
      if (!best) {
        for (const i of whole) {
          for (const way of leaningWays(i)) better(way, i, Math.floor(left.size / 2));
          yield { out, of };
        }
      }
      if (!best) {
        for (const i of whole) {
          for (const way of bench.round(i, others(i))) better(way, i, Math.floor(left.size / 2));
          yield { out, of };
        }
      }
      if (!best) {
        locked.push({ parts: [...left].map(idOf), holds: holdsIn([...left]) });
        break;
      }
      const { set: found, way: along, far }: Pull = best;
      const staying = [...left].filter((j) => !found.includes(j));
      const hit = caught(found, staying, wayOf(along), far);
      yield { out, of };
      if (hit) {
        bench.hold(along, hit[0], hit[1]);
        continue;
      }
      // What the others stand on stays: they leave it the other way.
      const [set, rest, way] = found.includes(stand) ? [staying, found, { line: along.line, back: !along.back }] : [found, staying, along];
      for (const i of set) left.delete(i);
      // A part that lost a neighbour may have a way it did not have.
      for (const known of [own, leaning]) for (const i of [...known.keys()]) if (!left.has(i) || set.some((j) => bench.past(i, j, [0, 0, 0]) > 0)) known.delete(i);
      steps.push({ parts: set.map(idOf), rest: rest.map(idOf), direction: wayOf(way), travelMm: far });
      const alike = set.length === 1 ? options.alike?.get(idOf(set[0]!)) : undefined;
      last = alike === undefined ? null : { alike, way: wayOf(way) };
      if (set.length > 1) sets.push(set);
      else out += 1;
    }
    if (left.size === 1) out += 1;
  }
  return { steps, locked, tight: [...tight].filter((key) => !bench.fitted.has(key) && !glued.has(key)).map((key): [string, string] => [idOf(Math.floor(key / of)), idOf(key % of)]), overlaps: overlaps.sort((a, b) => b[2] - a[2]), touching: beside.flatMap((near, i) => [...near].filter((j) => j > i).map((j): [string, string] => [idOf(i), idOf(j)])) };
}

/** `takeApartSteps` run through. */
export function takeApart(parts: readonly ApartPart[], options: ApartOptions = {}): ApartAnswer {
  const run = takeApartSteps(parts, options);
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}
