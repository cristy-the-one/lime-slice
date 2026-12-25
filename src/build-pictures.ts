/**
 * The pictures of the build steps (docs/plan-build-wins.md, W5), drawn as an instruction sheet draws them: what is there
 * already is pale, what comes in is in its colour and a little way off, with an arrow to where it goes. Without a graphics
 * card, so the window and the server make the same page.
 */
import type { BuildStep } from "./build-steps.ts";
import { posedBounds, type Affine } from "./model-space.ts";
import { GLASS, glassRgb } from "./part-colour.ts";
import type { Dir } from "./take-apart.ts";

export interface PicturePart {
  id: string;
  positions: Float32Array;
  pose: Affine;
  rgb: readonly [number, number, number];
  /** A part of glass (`PlateObject.glass`): what is behind it shows, as in Pose. */
  glass?: true;
}

/** Drawn this many times larger and shrunk, so lines and edges are smooth. */
const FINER = 2;
const PAPER = 255;
/** How much of a part's own colour is left once it is there. */
const PALE = 0.34;
/** What shows of a new part behind another. */
const BEHIND = 0.4;
/** The darkest a part is drawn: black would swallow its own lines. */
const DARKEST = 44;
const ARROW: readonly [number, number, number] = [214, 40, 40];
/** What a part of glass covers of the rest: its near face and its far one, each as Pose draws it. */
const THROUGH = 1 - (1 - GLASS.opacity) ** 2;

const dot = (a: Dir, b: Dir) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Dir): Dir => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: Dir, b: Dir): Dir => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

interface Look { right: Dir; up: Dir; eye: Dir }
/** From the front right and above, but from the side a part comes from, so that it is seen in front of the rest. */
function lookFor(way: Dir | null): Look {
  const from: Dir = way ? [-way[0], -way[1], -way[2]] : [0, 0, 1];
  const eye = unit([from[0] < -0.5 ? -0.6 : 0.6, from[1] > 0.5 ? 0.85 : -0.85, from[2] < -0.5 ? -0.62 : 0.62]);
  const right = unit(cross([0, 0, 1], eye));
  return { right, up: cross(eye, right), eye };
}
/** Where a step's picture is seen from when that is not the front right and above: "from the back and below". */
export function seenFrom(step: BuildStep): string | null {
  if (step.kind !== "add") return null;
  const { eye } = lookFor(step.moves[0]!.direction);
  const words = [eye[1] > 0 ? "the back" : "", eye[0] < 0 ? "the left" : "", eye[2] < 0 ? "below" : ""].filter(Boolean);
  return words.length ? `from ${words.join(" and ")}` : null;
}

interface Box { x0: number; y0: number; x1: number; y1: number }
const wider = (a: Box | null, b: Box): Box => (a ? { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) } : b);
/** A part's box as it is seen. */
function seen(part: PicturePart, look: Look, shift: Dir = [0, 0, 0]): Box | null {
  const box = posedBounds(part.positions, part.pose);
  if (!box) return null;
  let out: Box | null = null;
  for (let k = 0; k < 8; k += 1) {
    const p: Dir = [(k & 1 ? box.max : box.min)[0]! + shift[0], (k & 2 ? box.max : box.min)[1]! + shift[1], (k & 4 ? box.max : box.min)[2]! + shift[2]];
    const x = dot(p, look.right), y = dot(p, look.up);
    out = wider(out, { x0: x, y0: y, x1: x, y1: y });
  }
  return out;
}

/** What is in front at each pixel: how near, which part, and which way its face looks in the picture's axes. */
interface Layer { depth: Float32Array; part: Int32Array; facing: Int8Array }
const layer = (pixels: number): Layer => ({ depth: new Float32Array(pixels).fill(-Infinity), part: new Int32Array(pixels).fill(-1), facing: new Int8Array(pixels * 3) });

interface Frame { look: Look; width: number; height: number; /** Pixels a millimetre, and the picture's middle in mm. */ scale: number; midX: number; midY: number }

function paint(into: Layer, frame: Frame, part: PicturePart, index: number, shift: Dir): void {
  const { look: { right, up, eye }, width, height, scale } = frame, { m, t } = part.pose, p = part.positions;
  const row = (axis: Dir): [number, number, number, number] => [
    axis[0] * m[0]! + axis[1] * m[3]! + axis[2] * m[6]!, axis[0] * m[1]! + axis[1] * m[4]! + axis[2] * m[7]!, axis[0] * m[2]! + axis[1] * m[5]! + axis[2] * m[8]!,
    axis[0] * (t[0] + shift[0]) + axis[1] * (t[1] + shift[1]) + axis[2] * (t[2] + shift[2]),
  ];
  const [xx, xy, xz, xt] = row(right), [yx, yy, yz, yt] = row(up), [zx, zy, zz, zt] = row(eye);
  const { depth, part: who, facing } = into, offX = width / 2 - frame.midX * scale, offY = height / 2 + frame.midY * scale;
  const X = [0, 0, 0], Y = [0, 0, 0], Z = [0, 0, 0];
  for (let i = 0; i + 8 < p.length; i += 9) {
    for (let k = 0; k < 3; k += 1) {
      const a = p[i + k * 3]!, b = p[i + k * 3 + 1]!, c = p[i + k * 3 + 2]!;
      X[k] = (xx * a + xy * b + xz * c + xt) * scale + offX;
      Y[k] = offY - (yx * a + yy * b + yz * c + yt) * scale;
      Z[k] = (zx * a + zy * b + zz * c + zt) * scale;
    }
    const x0 = X[0]!, x1 = X[1]!, x2 = X[2]!, y0 = Y[0]!, y1 = Y[1]!, y2 = Y[2]!;
    const left = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)), end = Math.min(width - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
    if (left > end) continue;
    const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)), last = Math.min(height - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
    if (top > last) continue;
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-9) continue;
    // The face's normal in the picture's axes: x right, y up, z to the eye. A face seen from behind shows its back.
    const ux = x1 - x0, uy = y0 - y1, uz = Z[1]! - Z[0]!, vx = x2 - x0, vy = y0 - y2, vz = Z[2]! - Z[0]!;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const long = (nz < 0 ? -127 : 127) / Math.hypot(nx, ny, nz);
    nx *= long; ny *= long; nz *= long;
    const da = (y1 - y2) / area, db = (y2 - y0) / area;
    for (let y = top; y <= last; y += 1) {
      const py = y + 0.5;
      let a = ((x1 - (left + 0.5)) * (y2 - py) - (x2 - (left + 0.5)) * (y1 - py)) / area, b = ((x2 - (left + 0.5)) * (y0 - py) - (x0 - (left + 0.5)) * (y2 - py)) / area;
      for (let x = left, at = y * width + left; x <= end; x += 1, at += 1, a += da, b += db) {
        const c = 1 - a - b;
        if (a < -1e-6 || b < -1e-6 || c < -1e-6) continue;
        const z = a * Z[0]! + b * Z[1]! + c * Z[2]!;
        if (z <= depth[at]!) continue;
        depth[at] = z;
        who[at] = index;
        facing[at * 3] = nx; facing[at * 3 + 1] = ny; facing[at * 3 + 2] = nz;
      }
    }
  }
}

/** How dark the line at a pixel is, 0 to 1: a part's outline, a step in depth, a crease. */
function lineAt(of: Layer, width: number, height: number, x: number, y: number): number {
  const at = y * width + x, me = of.part[at]!;
  let line = 0;
  for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    const next = ny * width + nx;
    if (of.part[next] !== me) return 1;
    const o = at * 3, q = next * 3, f = of.facing;
    const flat = Math.max(12, f[o + 2]!);
    // Where this face would be at the next pixel, and where the next pixel is.
    const slope = (-dx * f[o]! + dy * f[o + 1]!) / flat, there = of.depth[next]! - of.depth[at]!;
    const back = Math.max(12, f[q + 2]!), slopeThere = (-dx * f[q]! + dy * f[q + 1]!) / back;
    if (Math.abs(there - slope) > 4 && Math.abs(there - slopeThere) > 4) line = Math.max(line, 0.9);
    else if (f[o]! * f[q]! + f[o + 1]! * f[q + 1]! + f[o + 2]! * f[q + 2]! < 0.9 * 127 * 127) line = Math.max(line, 0.55);
  }
  return line;
}

const LIGHT = unit([-0.45, 0.65, 0.62]);
const lit = (f: Int8Array, o: number) => 0.62 + 0.42 * Math.max(0, (f[o]! * LIGHT[0] + f[o + 1]! * LIGHT[1] + f[o + 2]! * LIGHT[2]) / 127);

export interface Picture { rgba: Uint8Array; width: number; height: number }

/** `there` pale and `coming` in colour, each moved by its shift, with an arrow for each of `arrows`. */
function draw(there: readonly PicturePart[], coming: readonly { part: PicturePart; shift: Dir }[], arrows: readonly [Dir, Dir][], look: Look, box: Box, width: number, height: number): Picture {
  const w = width * FINER, h = height * FINER, margin = 0.06 * Math.min(w, h);
  const scale = Math.min((w - 2 * margin) / Math.max(1e-6, box.x1 - box.x0), (h - 2 * margin) / Math.max(1e-6, box.y1 - box.y0));
  const frame: Frame = { look, width: w, height: h, scale, midX: (box.x0 + box.x1) / 2, midY: (box.y0 + box.y1) / 2 };
  const old = layer(w * h), fresh = layer(w * h);
  there.forEach((part, i) => { if (!part.glass) paint(old, frame, part, i, [0, 0, 0]); });
  coming.forEach(({ part, shift }, i) => { if (!part.glass) paint(fresh, frame, part, i, shift); });
  /** A new part's colour in its light, and one that is there already, paler. */
  const bright = (v: number, light: number) => Math.min(PAPER, (DARKEST + (v * (PAPER - DARKEST)) / PAPER) * light);
  const pale = (v: number, light: number) => Math.min(PAPER, (PAPER + (v - PAPER) * PALE) * (0.72 + 0.28 * light));
  const fine = new Uint8Array(w * h * 3).fill(PAPER);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const at = y * w + x, a = old.part[at]!, b = fresh.part[at]!;
      if (a < 0 && b < 0) continue;
      const px = [PAPER, PAPER, PAPER];
      if (a >= 0) {
        const light = lit(old.facing, at * 3), line = lineAt(old, w, h, x, y) * 0.45;
        for (let k = 0; k < 3; k += 1) px[k] = pale(there[a]!.rgb[k]!, light) * (1 - line);
      }
      if (b >= 0) {
        const light = lit(fresh.facing, at * 3), line = lineAt(fresh, w, h, x, y) * 0.85;
        const over = a < 0 || fresh.depth[at]! >= old.depth[at]! - 0.5 ? 1 : BEHIND;
        for (let k = 0; k < 3; k += 1) px[k] = px[k]! * (1 - over) + bright(coming[b]!.part.rgb[k]!, light) * (1 - line) * over;
      }
      fine[at * 3] = px[0]!; fine[at * 3 + 1] = px[1]!; fine[at * 3 + 2] = px[2]!;
    }
  }
  // The parts of glass over all that, the farthest first: each on its own, so that one shows through another.
  const clear = [...there.map((part) => ({ part, shift: [0, 0, 0] as Dir, isNew: false })), ...coming.map((one) => ({ ...one, isNew: true }))]
    .flatMap((one) => { const box = one.part.glass ? seen(one.part, look, one.shift) : null; return box ? [{ ...one, box }] : []; });
  const middle = ({ part, shift }: (typeof clear)[number]) => { const { min, max } = posedBounds(part.positions, part.pose)!; return dot([(min[0] + max[0]) / 2 + shift[0], (min[1] + max[1]) / 2 + shift[1], (min[2] + max[2]) / 2 + shift[2]], look.eye); };
  const own = clear.length ? layer(w * h) : null;
  for (const one of clear.sort((a, b) => middle(a) - middle(b))) {
    paint(own!, frame, one.part, 0, one.shift);
    const x0 = Math.max(0, Math.floor((one.box.x0 - frame.midX) * scale + w / 2) - 1), x1 = Math.min(w - 1, Math.ceil((one.box.x1 - frame.midX) * scale + w / 2) + 1);
    const y0 = Math.max(0, Math.floor(h / 2 - (one.box.y1 - frame.midY) * scale) - 1), y1 = Math.min(h - 1, Math.ceil(h / 2 - (one.box.y0 - frame.midY) * scale) + 1);
    const hue = glassRgb(one.part.rgb);
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
      const at = y * w + x, z = own!.depth[at]!;
      if (own!.part[at]! < 0 || z < fresh.depth[at]! - 0.5) continue;
      const behind = z < old.depth[at]! - 0.5;
      if (behind && !one.isNew) continue;
      const light = lit(own!.facing, at * 3), shows = behind ? BEHIND : 1, line = lineAt(own!, w, h, x, y) * (one.isNew ? 0.85 : 0.45) * shows;
      for (let k = 0; k < 3; k += 1) {
        const px = fine[at * 3 + k]! * (1 - THROUGH * shows) + (one.isNew ? bright(hue[k]!, light) : pale(hue[k]!, light)) * THROUGH * shows;
        fine[at * 3 + k] = px * (1 - line);
      }
    }
    for (let y = y0; y <= y1; y += 1) { own!.depth.fill(-Infinity, y * w + x0, y * w + x1 + 1); own!.part.fill(-1, y * w + x0, y * w + x1 + 1); }
  }
  const on = (p: Dir): [number, number] => [(dot(p, look.right) - frame.midX) * scale + w / 2, h / 2 - (dot(p, look.up) - frame.midY) * scale];
  const lines = arrows.map(([from, to]) => [on(from), on(to)] as const).filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) > 8 * FINER);
  // Many like parts have thinner arrows, or the arrows hide them.
  const thick = (lines.length > 8 ? 1.1 : 1.8) * FINER;
  for (const halo of [true, false]) for (const [a, b] of lines) arrow(fine, w, h, a, b, thick, halo);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = (y * width + x) * 4;
    for (let k = 0; k < 3; k += 1) {
      let sum = 0;
      for (let j = 0; j < FINER; j += 1) for (let i = 0; i < FINER; i += 1) sum += fine[((y * FINER + j) * w + x * FINER + i) * 3 + k]!;
      // In steps of 4: no eye sees it, and the file is a third smaller.
      rgba[at + k] = Math.min(255, Math.round(sum / (FINER * FINER) / 4) * 4);
    }
    rgba[at + 3] = 255;
  }
  return { rgba, width, height };
}

/** A straight arrow, or the white edge under it. */
function arrow(fine: Uint8Array, w: number, h: number, a: readonly [number, number], b: readonly [number, number], thick: number, halo: boolean): void {
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / long, dy = (b[1] - a[1]) / long;
  const head = Math.min(long * 0.6, thick * 5.5), wide = head * 0.5, edge = halo ? 1.2 * FINER : 0, reach = wide + edge + 1;
  for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1]) - reach)); y <= Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + reach)); y += 1) {
    for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0]) - reach)); x <= Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + reach)); x += 1) {
      const along = (x - a[0]) * dx + (y - a[1]) * dy, off = Math.abs((x - a[0]) * dy - (y - a[1]) * dx);
      if (along < -edge || along > long + edge) continue;
      if (off > (along < long - head ? thick / 2 : Math.max(0, long - along) * (wide / head)) + edge) continue;
      const at = (y * w + x) * 3;
      for (let k = 0; k < 3; k += 1) fine[at + k] = halo ? PAPER : ARROW[k]!;
    }
  }
}

/** Parts where they stand, in their colours: the finished assembly, or one part of the list. */
export function drawParts(parts: readonly PicturePart[], width: number, height: number): Picture {
  const look = lookFor(null);
  const box = parts.reduce<Box | null>((all, part) => { const one = seen(part, look); return one ? wider(all, one) : all; }, null);
  return draw([], parts.map((part) => ({ part, shift: [0, 0, 0] })), [], look, box ?? { x0: 0, y0: 0, x1: 1, y1: 1 }, width, height);
}

/** The least the picture shows round the new parts, as a part of what is there. */
const CLOSE = 0.5;

export function drawStep(parts: ReadonlyMap<string, PicturePart>, step: BuildStep, width: number, height: number): Picture {
  const of = (ids: readonly string[]) => ids.flatMap((id) => parts.get(id) ?? []);
  if (step.kind !== "add") return drawParts(of(step.moves[0]!.parts), width, height);
  const there = of(step.there), look = lookFor(step.moves[0]!.direction);
  const boxOf = (list: readonly PicturePart[], shift?: Dir) => list.reduce<Box | null>((all, part) => { const one = seen(part, look, shift); return one ? wider(all, one) : all; }, null);
  const sizeOf = (box: Box | null) => (box ? Math.max(box.x1 - box.x0, box.y1 - box.y0) : 0);
  const moving = step.moves.map((move) => ({ move, parts: of(move.parts) }));
  const home = moving.reduce<Box | null>((all, one) => { const box = boxOf(one.parts); return box ? wider(all, box) : all; }, null);
  const all = boxOf(there) ?? home!;
  // Far enough off to be seen on its own, near enough for the picture to stay large.
  const whole = sizeOf(home && wider(all, home)), near = Math.min(whole, Math.max(CLOSE * whole, 1.6 * sizeOf(home)));
  const off = Math.min(Math.max(0.3 * near, Math.min(0.6 * near, Math.max(...step.moves.map((move) => move.travelMm)))), 0.6 * near);
  const coming: { part: PicturePart; shift: Dir }[] = [], arrows: [Dir, Dir][] = [];
  let box = home;
  for (const { move, parts: list } of moving) {
    const d = move.direction, shift: Dir = [-d[0] * off, -d[1] * off, -d[2] * off];
    for (const part of list) coming.push({ part, shift });
    const one = boxOf(list, shift);
    if (one) box = box ? wider(box, one) : one;
    // From the end that goes in first, the tip of a pin, to where it goes.
    const tip = leading(list, d);
    if (!tip) continue;
    arrows.push([[tip[0] + shift[0], tip[1] + shift[1], tip[2] + shift[2]], tip]);
  }
  return draw(there, coming, arrows, look, framed(box!, wider(all, box!), near, width / height), width, height);
}

/** The middle of what goes first when `parts` move along `d`: of their points within a fiftieth of the way behind the foremost. */
function leading(parts: readonly PicturePart[], d: Dir): Dir | null {
  let least = Infinity, most = -Infinity;
  const along = (visit: (p: Dir, at: number) => void) => {
    for (const { positions, pose: { m, t } } of parts) for (let i = 0; i + 2 < positions.length; i += 3) {
      const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
      const p: Dir = [m[0]! * x + m[1]! * y + m[2]! * z + t[0], m[3]! * x + m[4]! * y + m[5]! * z + t[1], m[6]! * x + m[7]! * y + m[8]! * z + t[2]];
      visit(p, dot(p, d));
    }
  };
  along((_, at) => { least = Math.min(least, at); most = Math.max(most, at); });
  if (!(most >= least)) return null;
  const lo: Dir = [Infinity, Infinity, Infinity], hi: Dir = [-Infinity, -Infinity, -Infinity];
  along((p, at) => { if (at >= most - (most - least) / 50) for (let k = 0; k < 3; k += 1) { lo[k] = Math.min(lo[k]!, p[k]!); hi[k] = Math.max(hi[k]!, p[k]!); } });
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
}

/** `box` grown about its middle to `least` across, but no wider than `all`, and moved to show more of `all` if it can. */
function framed(box: Box, all: Box, least: number, aspect: number): Box {
  const grow = (lo: number, hi: number, allLo: number, allHi: number, want: number): [number, number] => {
    const size = Math.max(hi - lo, Math.min(want, allHi - allLo));
    const from = Math.min(Math.max((lo + hi - size) / 2, allLo), allHi - size);
    return [from, from + size];
  };
  const tall = Math.max(least, box.y1 - box.y0, (box.x1 - box.x0) / aspect);
  const [x0, x1] = grow(box.x0, box.x1, all.x0, all.x1, tall * aspect), [y0, y1] = grow(box.y0, box.y1, all.y0, all.y1, tall);
  return { x0, y0, x1, y1 };
}
