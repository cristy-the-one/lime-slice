/**
 * The KiCad model check (docs/plan-kicad-parts.md, section 8, D11, D14): a part or an assembly, at its poses in design
 * space (the frame every export writes), read against KiCad's frame and a footprint's pads. It reports; it never moves
 * anything. When the model sits on its pads only after a turn about Z or a move, it says which model_place call fixes
 * it, and the agent or the person makes that call.
 *
 * Checks, as the plan letters them:
 *   (a) units are millimetres;
 *   (b) the seating plane: an SMD part's leads stand on z = 0, a THT part's go below it and nothing else does;
 *   the leads are the parts named after pads (Pin N, Lead N, Pad N) when they cover every pad, else found by height;
 *   (c) a lead on every pad (needs pads); named leads pair pad N with Pin N, so a foot on another pin's pad fails;
 *   (d) the origin is the footprint anchor, with the turn and move that fixes a mismatch (a verdict needs pads);
 *   (e) every part has its own colour, none on the palette;
 *   (f) the body inside the F.CrtYd courtyard (needs a footprint);
 *   (g) the footprint's (model …) entry: offset 0, rotation 0, scale 1, a file named as the footprint (warnings);
 *   the standoff (reported, never judged) and pin 1 by name.
 *
 * Every pad given here is already in the model's frame (`src/kicad-footprint.ts`, R8): this module never negates a y.
 * The seating plane and the boxes are the export reply's own numbers (`exportFacts`, `src/export-facts.ts`).
 * No DOM, no Node: the MCP server and the window's Check panel both run it.
 */
import { exportFacts, type BoxMm } from "./export-facts.ts";
import type { FootprintKind, KicadFootprint, KicadModelEntry, KicadPad, XY } from "./kicad-footprint.ts";
import { eulerOrient, matMul, orientEuler, rotZ, type Mat3 } from "./mesh-place.ts";
import { IDENTITY_POSE, posedBounds, posedPositions, thenPose, type Affine } from "./model-space.ts";
import type { ColourFrom } from "./part-colour.ts";

/** Within this of z = 0 a point is on the board's top (R7). */
export const SEAT_TOLERANCE_MM = 0.01;
/** The section that finds the feet is cut this far above the seating plane (below it, for THT). */
export const SECTION_MM = 0.01;
/** Feet off their pads, all the same way, by more than this: the origin is not the anchor. */
export const SHIFT_TOLERANCE_MM = 0.05;

/** One part of the model, at its pose in design space. */
export interface KicadMember {
  object: string;
  name: string;
  /** Its triangles in model space, already posed: x, y, z per corner. */
  positions: Float32Array;
  /** Its box at that pose, as the export reply gives it. */
  bboxMm: { min: readonly number[]; max: readonly number[] } | null;
  colour?: string;
  colourFrom: ColourFrom;
}

export interface KicadCheckInput {
  members: readonly KicadMember[];
  /** The kind typed, which wins over the footprint's; null takes the footprint's, else SMD. */
  kind: FootprintKind | null;
  /** A footprint read from its file, or null. */
  footprint: KicadFootprint | null;
  /** The footprint file's name (for the verdict and rule R12), when there is one. */
  footprintFile?: string;
  /** A known import or export filename of this STEP. A recipe has none. */
  stepName?: string;
  /** Explicitly check the entry even when it names another model. */
  placement?: "entry";
  /** Typed pads, already in the model's frame, used when there is no footprint. */
  pads?: readonly KicadPad[];
  /** The part a model_place call moves the whole model with (an assembly's root, or the part), and its pose now. */
  placeTarget?: { name: string; pose: Affine } | null;
}

/** One line of the window's list: a check, what it found, and whether it is a failure. */
export interface KicadRow {
  check: "a" | "b" | "c" | "d" | "e" | "f" | "g" | "standoff" | "pin1" | "asStored" | "asPlaced";
  ok: boolean;
  /** A warning is a row that does not fail the model (g, pin 1 off a typed list). */
  warn?: boolean;
  text: string;
}

type Foot = {
  member: number;
  points: XY[];
  segments: [XY, XY][];
  centre: XY;
};

const r2 = (value: number) => Math.round(value * 100) / 100 + 0;
const r3 = (value: number) => Math.round(value * 1000) / 1000 + 0;
const mmSaid = (value: number) => String(r2(value)).replace("-", "−");
const xySaid = (p: XY) => `(${mmSaid(p[0])}, ${mmSaid(p[1])})`;
/** A model point said in the footprint's own numbers (R8 backwards, for the sentence only). */
const fpSaid = (p: XY) => xySaid([p[0], -p[1]]);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The pad a part is named after (`Pin 1`, `Lead 3`, `Pad EP1`…), or null. The leads by name and the pin rows read it. */
export function padNamed(name: string, padIds?: ReadonlySet<string>): string | null {
  const named = /^(?:pin|lead|pad)\s*[-_ ]?\s*([A-Za-z]*\d+[A-Za-z]*)$/i.exec(name.trim());
  if (named) return named[1]!;
  // Only accept words when the footprint confirms them. "Pin mark" is usually artwork.
  const word = /^(?:pin|lead|pad)[\s_-]+([A-Za-z]+)$/i.exec(name.trim())?.[1];
  return word && padIds?.has(word.toLowerCase()) ? word : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Geometry.

/** The section of a triangle soup by the plane z = `z`: its segments. A vertex on the plane counts as above it. */
export function sectionAt(positions: Float32Array, z: number): [XY, XY][] {
  const out: [XY, XY][] = [];
  const cut = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): XY => {
    // The same edge from either of its two triangles gives the same point: order its ends first.
    if (ax > bx || (ax === bx && (ay > by || (ay === by && az > bz)))) [ax, ay, az, bx, by, bz] = [bx, by, bz, ax, ay, az];
    const t = (z - az) / (bz - az);
    return [ax + (bx - ax) * t, ay + (by - ay) * t];
  };
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const p = [0, 1, 2].map((k) => [positions[i + k * 3]!, positions[i + k * 3 + 1]!, positions[i + k * 3 + 2]!] as const);
    const above = p.map((v) => v[2] >= z);
    const ups = above.filter(Boolean).length;
    if (ups === 0 || ups === 3) continue;
    const pts: XY[] = [];
    for (let k = 0; k < 3; k += 1) {
      const a = p[k]!;
      const b = p[(k + 1) % 3]!;
      if (above[k] !== above[(k + 1) % 3]) pts.push(cut(a[0], a[1], a[2], b[0], b[1], b[2]));
    }
    if (pts.length === 2) out.push([pts[0]!, pts[1]!]);
  }
  return out;
}

/** Segments that share an end, gathered into separate outlines: one foot each. */
function feetOf(member: number, segments: readonly [XY, XY][]): Foot[] {
  const key = (p: XY) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let at = k;
    while (parent.get(at) !== at) at = parent.get(at)!;
    parent.set(k, at);
    return at;
  };
  for (const [a, b] of segments) {
    const ka = key(a);
    const kb = key(b);
    if (!parent.has(ka)) parent.set(ka, ka);
    if (!parent.has(kb)) parent.set(kb, kb);
    const ra = find(ka);
    const rb = find(kb);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map<string, [XY, XY][]>();
  for (const seg of segments) {
    const root = find(key(seg[0]));
    const list = groups.get(root) ?? [];
    list.push(seg);
    groups.set(root, list);
  }
  const feet: Foot[] = [];
  for (const list of groups.values()) {
    const points = list.flatMap((seg) => [seg[0], seg[1]]);
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const centre: XY = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    feet.push({ member, points, segments: list, centre });
  }
  // An outline wholly inside another of the same part (a hollow foot's inner wall) is that foot's, not a foot.
  return feet.filter((foot) => !feet.some((other) => other !== foot && other.points.length > foot.points.length && insideSegments(foot.centre, other.segments) && foot.points.every((p) => insideSegments(p, other.segments))));
}

/** Point in an outline given as loose segments (even-odd). */
function insideSegments(p: XY, segments: readonly [XY, XY][]): boolean {
  let inside = false;
  for (const [a, b] of segments) {
    if ((a[1] > p[1]) !== (b[1] > p[1])) {
      const x = a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
      if (x > p[0]) inside = !inside;
    }
  }
  return inside;
}

function insidePolygon(p: XY, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1])) {
      const x = a[0] + ((p[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
      if (x > p[0]) inside = !inside;
    }
  }
  return inside;
}

function segmentDistance(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function boundaryDistance(p: XY, poly: readonly XY[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) best = Math.min(best, segmentDistance(p, poly[j]!, poly[i]!));
  return best;
}

function segmentsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const cross = (o: XY, p: XY, q: XY) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** How far a point lies outside a pad's copper, 0 inside. */
function outsidePad(p: XY, pad: KicadPad): number {
  if (pad.radius !== undefined) return Math.max(0, Math.hypot(p[0] - pad.at[0], p[1] - pad.at[1]) - pad.radius);
  return insidePolygon(p, pad.corners) ? 0 : boundaryDistance(p, pad.corners);
}

/** A foot's outline meets a pad's copper. */
function footOnPad(foot: Foot, pad: KicadPad): boolean {
  if (foot.points.some((p) => outsidePad(p, pad) === 0)) return true;
  if (insideSegments(pad.at, foot.segments)) return true;
  if (pad.radius === undefined) {
    const edges = pad.corners.map((c, i) => [c, pad.corners[(i + 1) % pad.corners.length]!] as const);
    return foot.segments.some(([a, b]) => edges.some(([c, d]) => segmentsCross(a, b, c, d)));
  }
  return foot.segments.some(([a, b]) => segmentDistance(pad.at, a, b) <= pad.radius!);
}

function moveFoot(foot: Foot, turnDeg: number, d: XY): Foot {
  const r = (turnDeg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const map = (p: XY): XY => [p[0] * c - p[1] * s + d[0], p[0] * s + p[1] * c + d[1]];
  return { member: foot.member, points: foot.points.map(map), segments: foot.segments.map(([a, b]) => [map(a), map(b)] as [XY, XY]), centre: map(foot.centre) };
}

// ---------------------------------------------------------------------------------------------------------------------
// (c): feet against pads.

interface PadMatch {
  /** For each pad, the feet on it. */
  byPad: number[][];
  /** For each foot, the pads it is on. */
  byFoot: number[][];
  /** The offset from the feet to the centres of their pads: the shift every foot shares (see commonShift). */
  shift: XY;
}

/** One matched pair: a pad's centre (or a THT hole's) and the centre of the foot on it. */
interface PadFoot {
  pad: XY;
  foot: XY;
}

/**
 * The shift every foot shares off its pad. A land sits inward or outward of its foot, so on a part with uneven rows
 * (SOT-23-3 is 2+1, SOT-23-5 is 3+2) the mean of (pad − foot) over all pairs is biased along the outward axis by the
 * longer row. Pairs are grouped by side: the side is the pad's place relative to the pairs' bounding-box centre, the
 * axis its distance is larger on in units of the box's half-size, and a pad near the centre on both axes is under the
 * body and belongs to no side. When every opposite pair of sides has equal counts, or no pads, it is the mean as
 * always (SOIC, QFN, SOT-23-6, a chip give the same number). Otherwise the shift across the rows is the midpoint of the
 * two sides' mean offsets, and along a row the midpoint of the row's extreme pads' offsets; one side alone is that side.
 * The same rule as lime_recipe::kicad::match_pads.
 */
function commonShift(pairs: readonly PadFoot[]): XY {
  if (!pairs.length) return [0, 0];
  const n = pairs.length;
  const mean: XY = [pairs.reduce((s, q) => s + q.pad[0] - q.foot[0], 0) / n, pairs.reduce((s, q) => s + q.pad[1] - q.foot[1], 0) / n];
  const xs = pairs.map((q) => q.pad[0]);
  const ys = pairs.map((q) => q.pad[1]);
  const mid: XY = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const half: XY = [(Math.max(...xs) - Math.min(...xs)) / 2, (Math.max(...ys) - Math.min(...ys)) / 2];
  // Corner pads tie on both axes. If only one axis has exactly two rows,
  // use it for every corner, including a 2+1 package turned through 90 degrees.
  const twoRows = (axis: 0 | 1) => half[axis] > 1e-9 &&
    pairs.every(({ pad }) => Math.abs(Math.abs(pad[axis] - mid[axis]) - half[axis]) < 1e-6);
  const horizontalRows = twoRows(1) && !twoRows(0);
  // Rows 0..3 are W, S, E, N.
  interface Row { n: number; sum: XY; lo: PadFoot | null; hi: PadFoot | null }
  const rows: Row[] = [0, 1, 2, 3].map(() => ({ n: 0, sum: [0, 0], lo: null, hi: null }));
  for (const q of pairs) {
    const dx = q.pad[0] - mid[0];
    const dy = q.pad[1] - mid[1];
    const nx = half[0] > 1e-9 ? Math.abs(dx) / half[0] : 0;
    const ny = half[1] > 1e-9 ? Math.abs(dy) / half[1] : 0;
    if (nx <= 0.25 && ny <= 0.25) continue;
    const vertical = !horizontalRows && nx >= ny; // a W or E row runs along Y
    const slot = vertical ? (dx < 0 ? 0 : 2) : dy < 0 ? 1 : 3;
    const along = (v: PadFoot) => v.pad[vertical ? 1 : 0];
    const row = rows[slot]!;
    row.n += 1;
    row.sum = [row.sum[0] + q.pad[0] - q.foot[0], row.sum[1] + q.pad[1] - q.foot[1]];
    if (!row.lo || along(q) < along(row.lo)) row.lo = q;
    if (!row.hi || along(q) > along(row.hi)) row.hi = q;
  }
  const paired = (a: Row, b: Row) => (!a.n && !b.n) || (a.n > 0 && b.n > 0 && a.n === b.n);
  if (paired(rows[0]!, rows[2]!) && paired(rows[1]!, rows[3]!)) return mean;
  const midOf = (a: number | null, b: number | null) => (a !== null && b !== null ? (a + b) / 2 : a ?? b);
  const rowMean = (row: Row, axis: 0 | 1) => (row.n ? row.sum[axis] / row.n : null);
  const rowExtreme = (row: Row, axis: 0 | 1) => (row.lo && row.hi ? (row.lo.pad[axis] + row.hi.pad[axis]) / 2 - (row.lo.foot[axis] + row.hi.foot[axis]) / 2 : null);
  const [w, s, e, nn] = rows as [Row, Row, Row, Row];
  const twoVertical = w.n > 0 && e.n > 0;
  const twoHorizontal = s.n > 0 && nn.n > 0;
  const x = twoVertical ? midOf(rowMean(w, 0), rowMean(e, 0)) : twoHorizontal ? midOf(rowExtreme(s, 0), rowExtreme(nn, 0)) : null;
  const y = twoHorizontal ? midOf(rowMean(s, 1), rowMean(nn, 1)) : twoVertical ? midOf(rowExtreme(w, 1), rowExtreme(e, 1)) : null;
  return [x ?? mean[0], y ?? mean[1]];
}

/** Which foot stands on which pad. A THT lead is "on" a hole when its centre lies inside the hole's circle. */
function matchPads(feet: readonly Foot[], pads: readonly KicadPad[], tht: boolean): PadMatch {
  const byPad = pads.map(() => [] as number[]);
  const byFoot = feet.map(() => [] as number[]);
  feet.forEach((foot, f) => {
    pads.forEach((pad, p) => {
      const on = tht && pad.drill !== undefined
        ? Math.hypot(foot.centre[0] - pad.hole![0], foot.centre[1] - pad.hole![1]) <= pad.drill / 2
        : footOnPad(foot, pad);
      if (on) {
        byPad[p]!.push(f);
        byFoot[f]!.push(p);
      }
    });
  });
  // The shift is read from pads with exactly one foot that stands on that pad alone.
  const pairs = pads.flatMap((pad, p) => (byPad[p]!.length === 1 && byFoot[byPad[p]![0]!]!.length === 1 ? [[pad, feet[byPad[p]![0]!]!] as const] : []));
  const shift = commonShift(pairs.map(([pad, foot]) => ({ pad: tht && pad.hole ? pad.hole : pad.at, foot: foot.centre })));
  return { byPad, byFoot, shift };
}

/** A pad a lead lands on: a plated hole for a THT part, any copper pad for an SMD one. */
const isLeadPad = (pad: KicadPad, tht: boolean) => (tht ? pad.type === "thru_hole" && pad.drill !== undefined : pad.type !== "np_thru_hole");

/**
 * Pads that are one net: those with the same non-empty number (an exposed pad, its back-copper copy and its thermal
 * vias all carry one). An unnumbered pad merges with nothing, so it is a group of its own.
 */
const netKey = (pad: KicadPad, p: number) => (pad.number.trim() === "" ? `#${p}` : `n:${pad.number}`);

/** The numbers a foot spans, each once, for a sentence ("" said as "unnumbered"). */
const padNumbersSaid = (list: readonly number[], pads: readonly KicadPad[]) => [...new Set(list.map((p) => pads[p]!.number.trim() || "unnumbered"))];

/** A foot is a bridge only when the pads under it are different nets. */
const isBridge = (list: readonly number[], pads: readonly KicadPad[]) => new Set(list.map((p) => netKey(pads[p]!, p))).size > 1;

const padArea = (pad: KicadPad) => (pad.radius !== undefined ? Math.PI * pad.radius * pad.radius : pad.size[0] * pad.size[1]);

/** Separate physical lands still need separate feet even when electrically common.
 * On SMD parts, plated vias sharing a surface land's number need no foot of their own.
 * A via drawn as a separate SMD land still requires coverage, even outside the exposed pad.
 * Plated holes may lie outside the exposed pad. Keep them in the bridge and overhang checks.
 */
function requiredLands(pads: readonly KicadPad[], tht: boolean): number[] {
  const surface = new Set(pads.flatMap((pad, p) => pad.type === "smd" ? [netKey(pad, p)] : []));
  return pads.flatMap((pad, p) => {
    if (!isLeadPad(pad, tht)) return [];
    if (!tht && pad.type === "thru_hole" && surface.has(netKey(pad, p))) return [];
    return [p];
  });
}

function matchPasses(match: PadMatch, pads: readonly KicadPad[], required: readonly number[]): boolean {
  return required.every((p) => match.byPad[p]!.length > 0)
    && match.byFoot.every((list) => !isBridge(list, pads))
    && Math.hypot(match.shift[0], match.shift[1]) <= SHIFT_TOLERANCE_MM;
}

/** Feet on pad `p` that belong to the part named after that pad. Nearest-foot pairing is not used. */
function namedFeetOnPad(p: number, feet: readonly Foot[], pads: readonly KicadPad[], geo: PadMatch, pinIds: readonly (string | null)[]): number[] {
  const id = pads[p]!.number.toLowerCase();
  if (!id) return [];
  return geo.byPad[p]!.filter((f) => pinIds[feet[f]!.member]?.toLowerCase() === id);
}

/**
 * Named leads whose feet miss every pad of their own number and sit on a lead pad of a different number.
 * `named` is those pin ids, lowercase. A foot still on its own pad is a bridge, not this.
 */
function feetOnAnotherPin(feet: readonly Foot[], pads: readonly KicadPad[], geo: PadMatch, pinIds: readonly (string | null)[], tht: boolean): { count: number; named: Set<string> } {
  const named = new Set<string>();
  let count = 0;
  feet.forEach((foot, f) => {
    const id = pinIds[foot.member]?.toLowerCase();
    if (!id) return;
    const on = geo.byFoot[f]!;
    const onOwn = on.some((p) => pads[p]!.number.toLowerCase() === id);
    const onOther = on.some((p) => {
      const num = pads[p]!.number.trim().toLowerCase();
      return num !== "" && num !== id && isLeadPad(pads[p]!, tht);
    });
    if (!onOwn && onOther) {
      count += 1;
      named.add(id);
    }
  });
  return { count, named };
}

/** (d): the turn about Z and the move that put the feet on their pads, or null when none does. */
function findFix(feet: readonly Foot[], pads: readonly KicadPad[], tht: boolean, pinIds: readonly (string | null)[]): { turnDeg: number; move: XY } | null {
  const required = requiredLands(pads, tht);
  const leadPads = required.map((p) => pads[p]!);
  const named = pinIds.flatMap((id, member) => id === null ? [] : [member]);
  const pinMatches = (match: PadMatch) => {
    const correct = new Set<number>();
    feet.forEach(({ member }, f) => {
      const id = pinIds[member]?.toLowerCase();
      if (id && match.byFoot[f]!.some((p) => isLeadPad(pads[p]!, tht) && pads[p]!.number.toLowerCase() === id)) correct.add(member);
    });
    return named.every((member) => correct.has(member));
  };
  if (!feet.length || !leadPads.length) return null;
  const target = (pad: KicadPad) => (tht && pad.hole ? pad.hole : pad.at);
  const padCentroid: XY = [leadPads.reduce((s, pad) => s + target(pad)[0], 0) / leadPads.length, leadPads.reduce((s, pad) => s + target(pad)[1], 0) / leadPads.length];
  const found: { turnDeg: number; move: XY }[] = [];
  for (const turnDeg of [0, 90, 180, -90]) {
    const turned = feet.map((foot) => moveFoot(foot, turnDeg, [0, 0]));
    const candidates: XY[] = [];
    // The pattern moved as a whole: its centroid onto the pads'. Then each pad to its nearest foot, twice.
    const footCentroid: XY = [turned.reduce((s, f) => s + f.centre[0], 0) / turned.length, turned.reduce((s, f) => s + f.centre[1], 0) / turned.length];
    candidates.push([padCentroid[0] - footCentroid[0], padCentroid[1] - footCentroid[1]]);
    let move: XY = [0, 0];
    for (let pass = 0; pass < 2; pass += 1) {
      const offsets = leadPads.map((pad) => {
        const t = target(pad);
        let best: XY = [0, 0];
        let bestD = Infinity;
        for (const foot of turned) {
          const dx = t[0] - (foot.centre[0] + move[0]);
          const dy = t[1] - (foot.centre[1] + move[1]);
          const d = Math.hypot(dx, dy);
          if (d < bestD) {
            bestD = d;
            best = [dx, dy];
          }
        }
        return best;
      });
      move = [move[0] + offsets.reduce((s, o) => s + o[0], 0) / offsets.length, move[1] + offsets.reduce((s, o) => s + o[1], 0) / offsets.length];
      candidates.push(move);
    }
    for (const candidate of candidates) {
      // Refine by the matched feet's own shift, then judge.
      let at = candidate;
      for (let pass = 0; pass < 3; pass += 1) {
        const m = matchPads(turned.map((foot) => moveFoot(foot, 0, at)), pads, tht);
        at = [at[0] + m.shift[0], at[1] + m.shift[1]];
      }
      const rounded: XY = [r3(at[0]), r3(at[1])];
      const m = matchPads(turned.map((foot) => moveFoot(foot, 0, rounded)), pads, tht);
      if (matchPasses(m, pads, required) && pinMatches(m)) found.push({ turnDeg, move: rounded });
    }
  }
  if (!found.length) return null;
  // The smallest turn, then the smallest move.
  found.sort((a, b) => Math.abs(a.turnDeg) - Math.abs(b.turnDeg) || Math.hypot(...a.move) - Math.hypot(...b.move));
  return found[0]!;
}

// ---------------------------------------------------------------------------------------------------------------------
// The check.

/** The model_place call that turns the whole model by `turnDeg` about Z, moves it by `move` and lifts it by `dz`. */
export function placeCall(target: { name: string; pose: Affine }, turnDeg: number, move: XY, dz: number): { args: Record<string, unknown>; text: string } {
  const change: Affine = { m: rotZ(turnDeg) as Affine["m"], t: [move[0], move[1], dz] };
  const next = thenPose(target.pose, change);
  const now = orientEuler(target.pose.m as Mat3);
  const then = orientEuler(next.m as Mat3);
  const args: Record<string, unknown> = { object: target.name };
  const add = (key: string, before: number, after: number) => {
    if (Math.abs(after - before) > 1e-6) args[key] = r3(after);
  };
  add("turnX", now.rx, then.rx);
  add("turnY", now.ry, then.ry);
  add("turnZ", now.rz, then.rz);
  add("x", target.pose.t[0], next.t[0]);
  add("y", target.pose.t[1], next.t[1]);
  add("z", target.pose.t[2], next.t[2]);
  const fields = Object.entries(args).map(([key, value]) => `${key}:${typeof value === "string" ? JSON.stringify(value) : value}`).join(", ");
  return { args, text: `model_place {${fields}}` };
}

/** KiCad scales the STEP in its own axes, rotates by -X, -Y, -Z, then offsets in mm.
 * The offset uses model coordinates. Only the footprint reader flips pad Y. */
export function kicadModelPose(entry: KicadModelEntry): Affine {
  const [sx, sy, sz] = entry.scale;
  const [rx, ry, rz] = entry.rotate;
  const m = matMul(eulerOrient(-rx, -ry, -rz), [sx, 0, 0, 0, sy, 0, 0, 0, sz]);
  return { m, t: [...entry.offset] };
}

type CheckResult = { reply: Record<string, unknown>; rows: KicadRow[]; passed: boolean };

const filename = (path: string) => path.split(/[\\/]/).pop() ?? "";

/** Prefer the visible entry naming this STEP. The first visible entry otherwise serves as a comparison. */
export function kicadEntry(footprint: KicadFootprint | null, stepName?: string) {
  const visible = footprint?.models.filter(row => !row.hidden) ?? [];
  const step = stepName && /\.(step|stp)$/i.test(stepName) ? filename(stepName) : null;
  const match = visible.find(row => filename(row.path) === step);
  const entry = match ?? visible[0];
  if (!entry) return null;
  const changed = entry.offset.some(v => v !== 0) || entry.rotate.some(v => v !== 0) || entry.scale.some(v => v !== 1);
  return { entry, changed, matches: !!match, multiple: visible.length > 1, file: filename(entry.path) };
}

/** Place a temporary copy of the complete assembly, around the footprint anchor. */
export function kicadCheck(input: KicadCheckInput): CheckResult {
  const selected = kicadEntry(input.footprint, input.stepName);
  const stored = checkGeometry(input, selected);
  if (!selected) return stored;
  const origin = stored.reply.origin as Record<string, unknown>;
  const seating = stored.reply.seating as Record<string, unknown>;
  const asStored = {
    passed: stored.passed,
    verdict: stored.reply.verdict,
    ...(origin.ok === false ? { origin } : {}),
    ...(seating.ok === false ? { seating } : {}),
  };
  if (!selected.changed) {
    stored.reply.asStored = asStored;
    return stored;
  }
  const pose = kicadModelPose(selected.entry);
  const members = input.members.map(member => {
    const positions = posedPositions(member.positions, pose);
    return { ...member, positions, bboxMm: posedBounds(positions, IDENTITY_POSE) };
  });
  // Only the stored check can suggest an absolute model_place edit to the Lime root.
  const placed = checkGeometry({ ...input, members, placeTarget: null }, selected);
  if (!selected.matches && input.placement !== "entry") {
    stored.reply.asPlaced = { passed: placed.passed, verdict: placed.reply.verdict };
    stored.reply.verdict = `As stored. ${stored.reply.verdict}`;
    const detail = placed.rows.find(row => !row.ok)?.text;
    const text = `With the footprint entry applied, the model ${placed.passed ? "passed" : "failed"}.${detail ? " " + detail : ""}`;
    stored.rows.push({ check: "asPlaced", ok: true, text });
    return stored;
  }
  const status = stored.passed ? "passed" : "failed";
  const detail = origin.call ? origin.text : stored.rows.find(row => !row.ok)?.text;
  const text = `As stored (no footprint transform) ${status}.${detail ? " " + detail : ""}`;
  placed.reply.verdict = `As placed by KiCad. ${placed.reply.verdict}`;
  placed.reply.asStored = asStored;
  placed.rows.push({ check: "asStored", ok: true, warn: !stored.passed, text });
  return placed;
}

/** The KiCad model check in one coordinate frame. */
function checkGeometry(input: KicadCheckInput, selected: ReturnType<typeof kicadEntry>): CheckResult {
  const members = input.members;
  const footprint = input.footprint;
  const pads: readonly KicadPad[] = footprint ? footprint.pads : input.pads ?? [];
  const havePads = pads.length > 0;
  const kind: FootprintKind = input.kind ?? footprint?.kind ?? (pads.some((pad) => pad.drill !== undefined) ? "tht" : "smd");
  const tht = kind === "tht";
  const rows: KicadRow[] = [];
  const warnings: string[] = [...(footprint?.warnings ?? [])];
  if (input.kind && footprint && footprint.attr && input.kind !== footprint.attr) warnings.push(`The kind typed (${input.kind.toUpperCase()}) wins over the footprint's (attr ${footprint.attr === "smd" ? "smd" : "through_hole"}).`);
  const leadPads = pads.filter((pad) => isLeadPad(pad, tht));
  const name = (m: number) => members[m]!.name;

  // The export reply's numbers: each part's box, the whole box, the seating plane and the parts on it.
  const facts = exportFacts(members.map((row) => ({ object: row.object, name: row.name, bboxMm: row.bboxMm })), "mm");
  const boxes: (BoxMm | null)[] = facts.parts.map((row) => row.bboxMm);
  const minZ = facts.minZMm ?? 0;

  // --- (a) units. Lime's model is millimetres; a written file's are in the export reply and file_inspect.
  const units = { ok: true, units: "mm" };
  rows.push({ check: "a", ok: true, text: "Units: millimetres, as KiCad wants them (a written file's units are in the export reply and file_inspect)." });

  // --- Which parts are leads. By name, when the parts named after pads cover every numbered lead pad (the exposed pad
  // too): those parts and no others, so a body flush with its terminals (a QFN at A1 = 0) is no lead. Else by height, so
  // a model that names only some of its leads (Pin 1 alone, a vendor file) is judged as before. With pads: the parts
  // whose lowest section stands on a pad (SMD) or that reach below the board inside a hole (THT). Without: SMD, the parts
  // on the seating plane; THT, the parts below z = 0.
  const padIds = new Set(pads.map((pad) => pad.number.toLowerCase()));
  const pinIds = members.map((member) => padNamed(member.name, padIds));
  const named = pinIds.flatMap((id, m) => (boxes[m] && id !== null ? [m] : []));
  const namesSaid = new Set(named.map((m) => pinIds[m]!.toLowerCase()));
  const numberedPads = leadPads.filter((pad, i) => pad.number.trim() !== "" && leadPads.findIndex((other) => other.number === pad.number) === i);
  const namedPads = numberedPads.filter((pad) => namesSaid.has(pad.number.toLowerCase())).length;
  const byName = named.length > 0 && numberedPads.length > 0 && namedPads === numberedPads.length;
  // Why parts named after pads did not make the leads, when some are.
  const notByName = named.length && !byName ? (numberedPads.length ? `${namedPads} of ${plural(numberedPads.length, "pad")} ${namedPads === 1 ? "has a part" : "have a part"} named after ${namedPads === 1 ? "it" : "them"}` : "no pads to match the names against") : null;
  const bottomFeet = members.map((member, m) => {
    const box = boxes[m];
    if (!box) return [] as Foot[];
    return feetOf(m, sectionAt(member.positions, box.min[2] + SECTION_MM));
  });
  const leadSet = new Set<number>();
  if (byName) {
    for (const m of named) leadSet.add(m);
  } else if (havePads && !tht) {
    // Over a pad, and as low as the lowest part over a pad: a body that stands off the board above a pad is no lead.
    const over = bottomFeet.flatMap((feet, m) => (feet.some((foot) => leadPads.some((pad) => footOnPad(foot, pad))) ? [m] : []));
    const lowest = over.length ? Math.min(...over.map((m) => boxes[m]!.min[2])) : 0;
    // A model turned off its pads may still stand a body over one: leads are found only when that part is seated.
    if (over.length && lowest - minZ <= SEAT_TOLERANCE_MM + 1e-9) for (const m of over) if (boxes[m]!.min[2] - lowest <= SEAT_TOLERANCE_MM + 1e-9) leadSet.add(m);
  } else if (tht) {
    boxes.forEach((box, m) => {
      if (box && box.min[2] < -SEAT_TOLERANCE_MM) leadSet.add(m);
    });
  } else {
    boxes.forEach((box, m) => {
      if (box && box.min[2] - minZ <= SEAT_TOLERANCE_MM + 1e-9) leadSet.add(m);
    });
  }
  const leadsFound = leadSet.size > 0;
  // With pads and no part on one (a turned model), the parts on the seating plane stand in for the leads.
  if (!leadsFound) boxes.forEach((box, m) => {
    if (box && box.min[2] - minZ <= SEAT_TOLERANCE_MM + 1e-9) leadSet.add(m);
  });
  const leads = [...leadSet];
  const leadMinZ = leads.length ? Math.min(...leads.map((m) => boxes[m]!.min[2])) : minZ;

  // --- (b) the seating plane.
  let seatingOk: boolean;
  let seatingText: string;
  let lift = 0;
  if (!tht) {
    const below = members.flatMap((_, m) => (boxes[m] && boxes[m]!.min[2] < -SEAT_TOLERANCE_MM ? [m] : []));
    lift = leadMinZ;
    seatingOk = Math.abs(leadMinZ) <= SEAT_TOLERANCE_MM && below.length === 0;
    const whose = byName || (havePads && leadsFound) ? "The leads' lowest point" : "The model's lowest point";
    seatingText = below.length
      ? `${below.map(name).join(", ")} ${below.length === 1 ? "goes" : "go"} below the board's top, to z = ${mmSaid(Math.min(...below.map((m) => boxes[m]!.min[2])))} mm; an SMD part stands on z = 0.`
      : seatingOk
      ? `${whose} is on z = 0, the board's top (R7).`
      : `${whose} is at z = ${mmSaid(leadMinZ)} mm, not on the board's top at z = 0 (R7): the model is ${leadMinZ > 0 ? "lifted" : "sunk"} by ${mmSaid(Math.abs(leadMinZ))} mm.${input.placeTarget ? ` ${placeCall(input.placeTarget, 0, [0, 0], -leadMinZ).text} sets it on the board.` : ""}`;
  } else {
    // THT: the leads go below 0, and nothing but the leads does.
    const below = members.flatMap((_, m) => (boxes[m] && boxes[m]!.min[2] < -SEAT_TOLERANCE_MM ? [m] : []));
    const underBoard = havePads ? below.flatMap((m) => {
      const cut = feetOf(m, sectionAt(members[m]!.positions, -SECTION_MM));
      return cut.filter((foot) => !leadPads.some((pad) => pad.drill !== undefined && Math.hypot(foot.centre[0] - pad.hole![0], foot.centre[1] - pad.hole![1]) <= pad.drill / 2)).map((foot) => ({ m, at: foot.centre }));
    }) : [];
    seatingOk = below.length > 0 && underBoard.length === 0;
    seatingText = below.length === 0
      ? "No part goes below the board's top (z = 0): a through-hole part's leads go through the board (R7)."
      : underBoard.length
      ? `${[...new Set(underBoard.map((row) => name(row.m)))].join(", ")} ${underBoard.length === 1 ? "goes" : "go"} below the board's top away from every hole, at ${underBoard.map((row) => fpSaid(row.at)).join(", ")} in the footprint's numbers.`
      : `The leads go below the board's top to z = ${mmSaid(Math.min(...below.map((m) => boxes[m]!.min[2])))} mm, and nothing else does (R7).`;
  }
  const seating = { ok: seatingOk, leadsFrom: byName ? "name" : "height", ...(notByName ? { leadsFromWhy: notByName } : {}), minZMm: facts.minZMm, onMinZ: facts.onMinZ, ...(havePads || tht ? { leads: leads.map(name), leadsMinZMm: r2(leadMinZ) } : {}), text: seatingText };
  rows.push({ check: "b", ok: seatingOk, text: seatingText });

  // --- (c) a lead on every pad.
  let padsReply: Record<string, unknown> | null = null;
  let feet: Foot[] = [];
  let padsOk = true;
  let largest: { mm: number; part: string } | null = null;
  if (havePads) {
    // SMD: the section just above the leads' own lowest point (so a lifted model is judged by (b), not here). THT: just
    // below the board's top, where a lead crosses it.
    const z = tht ? -SECTION_MM : leadMinZ + SECTION_MM;
    feet = leads.flatMap((m) => feetOf(m, sectionAt(members[m]!.positions, z)));
    const match = matchPads(feet, pads, tht);
    // Leads found by name: pad N is paired with Pin N. A foot that has left its pad and sits on another pin's is not
    // that pad's foot, even when it is the nearest copper.
    const namedOn = byName ? pads.map((_, p) => namedFeetOnPad(p, feet, pads, match, pinIds)) : null;
    const another = byName ? feetOnAnotherPin(feet, pads, match, pinIds, tht) : { count: 0, named: new Set<string>() };
    const padRows = pads.map((pad, p): { pad: string; at: XY; lead: string | null; overhangMm?: number; noLead?: true } => {
      if (!isLeadPad(pad, tht)) return { pad: pad.number, at: pad.fp, noLead: true as const, lead: null };
      const on = namedOn ? namedOn[p]! : match.byPad[p]!;
      const overhang = on.length ? Math.max(...on.map((f) => {
        const foot = feet[f]!;
        if (tht && pad.drill !== undefined) return Math.max(0, ...foot.points.map((q) => Math.hypot(q[0] - pad.hole![0], q[1] - pad.hole![1]) - pad.drill! / 2));
        // A point inside any pad of the same net (an exposed pad and its vias) is not overhanging.
        const net = pads.filter((other, o) => netKey(other, o) === netKey(pad, p) && isLeadPad(other, tht));
        return Math.max(0, ...foot.points.map((q) => Math.min(...net.map((other) => outsidePad(q, other)))));
      })) : null;
      return {
        pad: pad.number,
        at: pad.fp,
        lead: on.length ? [...new Set(on.map((f) => name(feet[f]!.member)))].join(", ") : null,
        ...(overhang !== null ? { overhangMm: r2(overhang) } : {}),
      };
    });
    const required = requiredLands(pads, tht);
    const hasFoot = (p: number) => (namedOn ? namedOn[p]!.length : match.byPad[p]!.length) > 0;
    const noFoot = required.filter((p) => !hasFoot(p)).map((p) => pads[p]!.number);
    const bridges = match.byFoot.flatMap((list, f) => (isBridge(list, pads) ? [{ part: name(feet[f]!.member), pads: padNumbersSaid(list, pads) }] : []));
    const offPad = match.byFoot.flatMap((list, f) => (list.length === 0 ? [{ part: name(feet[f]!.member), at: [r2(feet[f]!.centre[0]), r2(-feet[f]!.centre[1])] }] : []));
    const shiftMm = r2(Math.hypot(match.shift[0], match.shift[1]));
    padsOk = matchPasses(match, pads, required);
    if (byName && (another.count > 0 || noFoot.length > 0)) padsOk = false;
    for (const row of padRows) {
      if (typeof row.overhangMm === "number" && (!largest || row.overhangMm > largest.mm)) largest = { mm: row.overhangMm, part: row.lead ?? "" };
    }
    const leadCount = required.length;
    const onCount = leadCount - noFoot.length;
    const parts: string[] = [];
    // A pad whose own pin sits on a different pin's pad is that sentence, not a list of every number.
    const listed = noFoot.filter((n) => !another.named.has(n.toLowerCase()));
    if (listed.length) parts.push(`no ${tht ? "lead in" : "foot on"} ${listed.length === 1 ? "pad" : "pads"} ${listed.join(", ")}`);
    if (bridges.length) parts.push(bridges.map((row) => `${row.part} spans pads ${row.pads.join(" and ")}`).join("; "));
    if (another.count) parts.push(`${plural(another.count, tht ? "lead" : "foot", tht ? "leads" : "feet")} ${another.count === 1 ? "is" : "are"} ${tht ? "in another pin's hole" : "on another pin's pad"}`);
    else if (!noFoot.length && !bridges.length && shiftMm > SHIFT_TOLERANCE_MM) parts.push(`every ${tht ? "lead" : "foot"} sits ${mmSaid(shiftMm)} mm off its pad, all the same way (${mmSaid(-match.shift[0])}, ${mmSaid(match.shift[1])} in the footprint's numbers)`);
    const text = padsOk
      ? `${plural(onCount, tht ? "lead" : "foot", tht ? "leads" : "feet")} on ${plural(leadCount, tht ? "hole" : "pad")}${largest ? `, largest overhang ${mmSaid(largest.mm)} mm (${largest.part})` : ""}.`
      : `${onCount} of ${leadCount} ${tht ? "holes" : "pads"} have a ${tht ? "lead" : "foot"}; ${parts.join("; ")}.`;
    padsReply = {
      ok: padsOk,
      section: tht ? "z = −0.01 mm, just below the board's top" : `z = ${mmSaid(z)} mm, ${SECTION_MM} mm above the leads' lowest point`,
      pads: padRows,
      ...(noFoot.length ? { noFoot } : {}),
      ...(bridges.length ? { bridges } : {}),
      ...(offPad.length ? { offPad } : {}),
      shiftMm,
      ...(largest ? { largestOverhangMm: largest.mm } : {}),
      text,
    };
    rows.push({ check: "c", ok: padsOk, text });
    if (offPad.length) warnings.push(`${offPad.map((row) => `${row.part} at (${row.at.join(", ")})`).join(", ")} ${offPad.length === 1 ? "touches" : "touch"} the board away from every pad (footprint numbers): a lead that misses its pad, or a body resting on the board.`);
  }

  // --- Pin 1 (and every pin) by name: a part named after a pad lies over any lead pad of that pad's net (as the overhang reads it).
  const pinRows: Record<string, unknown>[] = [];
  if (havePads) {
    members.forEach((member, m) => {
      const number = pinIds[m] ?? null;
      if (number === null) return;
      // The pad's net: every lead pad with that number (an exposed pad and its thermal vias), as the overhang reads it.
      const same = pads.filter((row) => row.number.toLowerCase() === number.toLowerCase());
      if (!same.length) {
        pinRows.push({ part: member.name, pad: number, ok: false, text: `${member.name} is named after pad ${number}, which the footprint does not have.` });
        return;
      }
      const net = same.filter((row) => isLeadPad(row, tht));
      // The main pad is the net's largest (the exposed pad, not a via); it names the place when the part is over none.
      const main = (net.length ? net : same).reduce((best, row) => (padArea(row) > padArea(best) ? row : best));
      const z = tht ? -SECTION_MM : (boxes[m]?.min[2] ?? 0) + SECTION_MM;
      const own = feetOf(m, sectionAt(member.positions, z));
      const on = net.some((pad) => own.some((foot) => (tht && pad.drill !== undefined ? Math.hypot(foot.centre[0] - pad.hole![0], foot.centre[1] - pad.hole![1]) <= pad.drill / 2 : footOnPad(foot, pad))));
      pinRows.push({ part: member.name, pad: main.number, ok: on, text: on ? `${member.name} is over pad ${main.number}.` : `${member.name} is named after pad ${main.number} but is not over it (pad ${main.number} is at ${xySaid(main.fp)} in the footprint's numbers).` });
    });
  }
  const pinsOk = pinRows.every((row) => row.ok !== false);

  // --- (d) the origin is the anchor.
  let originReply: Record<string, unknown>;
  if (havePads) {
    if (padsOk && pinsOk) {
      originReply = { ok: true, text: "The origin is the footprint anchor: the pads are given from it (R1, R3), and the feet are on them." };
    } else {
      // SMD: every part on the seating plane, by its lowest outline (a turned model's leads may stand on no pad).
      // Leads by name: those parts only, so a flush body's outline does not stand in for a foot.
      const seated = byName ? leads : members.map((_, m) => m).filter((m) => boxes[m] && boxes[m]!.min[2] - minZ <= SEAT_TOLERANCE_MM + 1e-9);
      const fix = findFix(tht ? feet : seated.flatMap((m) => bottomFeet[m]!), pads, tht, pinIds);
      if (fix) {
        // The fix turns the model by turnDeg, so the model stands turned by −turnDeg from where the pads want it.
        const turnedDeg = fix.turnDeg === 0 ? 0 : fix.turnDeg === 180 ? 180 : -fix.turnDeg;
        const movedMm = r2(Math.hypot(fix.move[0], fix.move[1]));
        const call = input.placeTarget ? placeCall(input.placeTarget, fix.turnDeg, fix.move, !tht && !seatingOk ? -lift : 0) : null;
        const how = [turnedDeg ? `turned ${Math.abs(turnedDeg)}° about Z` : "", movedMm > 0 ? `moved ${mmSaid(movedMm)} mm off the anchor` : ""].filter(Boolean).join(" and ");
        const on = input.placeTarget ? (members.length > 1 ? " on the assembly's root" : " on the part") : "";
        const steps = [fix.turnDeg ? `a turn of ${fix.turnDeg}° about Z` : "", movedMm > 0 ? `a move of (${mmSaid(fix.move[0])}, ${mmSaid(fix.move[1])}) mm` : ""].filter(Boolean).join(", then ");
        const text = `The model is ${how}: ${steps} puts its ${tht ? "leads in their holes" : "feet on their pads"}.${call ? ` ${call.text}${on} fixes it.` : ""}`;
        originReply = { ok: false, said: how, turnedDeg, movedMm, fixTurnZDeg: fix.turnDeg, fixMoveMm: fix.move, ...(call ? { fix: call.args, call: call.text } : {}), text };
      } else {
        originReply = { ok: false, text: "No turn about Z by 90°, 180° or 270° and no move puts the feet on the pads: the leads' pattern itself does not match the footprint." };
      }
    }
  } else {
    const box = facts.bboxMm;
    const centre: XY = box ? [r2((box.min[0] + box.max[0]) / 2), r2((box.min[1] + box.max[1]) / 2)] : [0, 0];
    const off = Math.hypot(centre[0], centre[1]);
    originReply = { ok: null, hint: true, centreMm: centre, text: tht ? "Without pads the origin is not checked: a THT model's origin is pin 1's hole (KLC F7.2)." : off <= SHIFT_TOLERANCE_MM ? "The model's X/Y box is centred on 0, 0, as an SMD body usually is (KLC F6.2; a hint only, the datasheet may say otherwise)." : `The model's X/Y box is centred at ${xySaid(centre)}, not 0, 0. An SMD body's anchor is usually its centroid (KLC F6.2); a hint only, the datasheet may say otherwise.` };
  }
  rows.push({ check: "d", ok: originReply.ok !== false, ...(originReply.ok === null ? { warn: true } : {}), text: String(originReply.text) });

  // --- (e) colours.
  const palette = members.filter((row) => row.colourFrom === "palette").map((row) => row.name);
  const coloursReply = { ok: palette.length === 0, ...(palette.length ? { palette } : {}), text: palette.length ? `${palette.join(", ")} ${palette.length === 1 ? "has" : "have"} no colour of ${palette.length === 1 ? "its" : "their"} own and would be written in palette colours: model_place {object, colour:"#rrggbb"} gives one.` : "Every part has its own colour, written on its solid (R11)." };
  rows.push({ check: "e", ok: coloursReply.ok, text: coloursReply.text });

  // --- (f) the courtyard.
  let courtyardReply: Record<string, unknown> | null = null;
  if (footprint) {
    const outline = footprint.courtyard;
    if (!outline) {
      courtyardReply = { ok: null, text: "The footprint has no F.CrtYd courtyard, so the body's fit is not checked (KLC F5.3 asks for one)." };
      rows.push({ check: "f", ok: true, warn: true, text: String(courtyardReply.text) });
    } else {
      let out: { mm: number; at: XY; part: string } | null = null;
      let margin = Infinity;
      members.forEach((member) => {
        const pos = member.positions;
        for (let i = 0; i + 2 < pos.length; i += 3) {
          const p: XY = [pos[i]!, pos[i + 1]!];
          const d = boundaryDistance(p, outline);
          if (insidePolygon(p, outline)) margin = Math.min(margin, d);
          else if (!out || d > out.mm) out = { mm: d, at: p, part: member.name };
        }
      });
      const past = out as { mm: number; at: XY; part: string } | null;
      courtyardReply = past
        ? { ok: false, outMm: r2(past.mm), part: past.part, atMm: [r2(past.at[0]), r2(past.at[1])], footprintAt: [r2(past.at[0]), r2(-past.at[1])], text: `${past.part} reaches ${mmSaid(past.mm)} mm past the F.CrtYd courtyard, at ${fpSaid(past.at)} in the footprint's numbers.` }
        : { ok: true, insideByMm: r2(Number.isFinite(margin) ? margin : 0), text: `The model is inside the F.CrtYd courtyard by ${mmSaid(Number.isFinite(margin) ? margin : 0)} mm.` };
      rows.push({ check: "f", ok: courtyardReply.ok === true, text: String(courtyardReply.text) });
    }
  }

  // --- (g) the model entry (warnings only).
  let entryReply: Record<string, unknown> | null = null;
  if (footprint) {
    const notes: string[] = [];
    const entry = selected?.entry;
    if (!selected && footprint.models.length) notes.push("Every model entry is hidden. Checking the STEP as stored.");
    else if (!selected) notes.push("The footprint has no (model …) entry, so KiCad shows no 3D model for it.");
    else {
      const { entry, file, matches, changed, multiple } = selected;
      if (multiple) notes.push(`Multiple visible models. Only the ${matches ? "matching" : "first visible"} entry (${file}) was checked.`);
      if (changed && !matches && input.placement !== "entry") {
        notes.push(`The footprint's model entry points to ${file}. Its model offset is (${entry.offset.join(", ")}) mm, model rotation is (${entry.rotate.join(", ")})°, and model scale is (${entry.scale.join(", ")}). Set offset and rotation to 0 and scale to 1 when you point it at this model.`);
      } else {
        if (entry.offset.some((v) => Math.abs(v) > 1e-9)) notes.push(`Its model offset is (${entry.offset.join(", ")}) mm; KLC F9.3 wants 0, with the model aligned in the modeller (R2).`);
        if (entry.rotate.some((v) => Math.abs(v) > 1e-9)) notes.push(`Its model rotation is (${entry.rotate.join(", ")})°; KLC F9.3 wants 0 (R2).`);
        if (entry.scale.some((v) => v !== 1)) notes.push(`Its model scale is (${entry.scale.join(", ")}); KLC F9.3 wants 1 (R2).`);
        const stem = file.replace(/\.[^.]*$/, "");
        if (footprint.name && stem !== footprint.name) notes.push(`Its model file is ${file}; KLC F9.3 names it after the footprint, ${footprint.name}.step (R12).`);
        else if (!/\.(step|stp)$/i.test(file)) notes.push(`Its model file is ${file}; Lime writes ${footprint.name || stem}.step (R12).`);
      }
    }
    entryReply = { ok: notes.length === 0, ...(entry ? { model: entry } : {}), ...(notes.length ? { warnings: notes } : {}), text: notes.length ? notes.join(" ") : `The model entry names ${entry!.path.split(/[\\/]/).pop()}, with offset 0, rotation 0 and scale 1 (R2, R12).` };
    rows.push({ check: "g", ok: true, ...(notes.length ? { warn: true } : {}), text: String(entryReply.text) });
  }

  // --- The standoff: the gap from z = 0 to the lowest point of every part that is not a lead. Reported, never judged.
  const nonLeads = members.map((_, m) => m).filter((m) => !leadSet.has(m) && boxes[m]);
  // A body that is one part with its leads cannot be told from them: the standoff is then not measured, not 0.
  const standoffMm = nonLeads.length ? r2(Math.min(...nonLeads.map((m) => boxes[m]!.min[2]))) : null;
  const standoffText = standoffMm !== null
    ? `Standoff ${mmSaid(standoffMm)} mm: the lowest body (${nonLeads.filter((m) => r2(boxes[m]!.min[2]) === standoffMm).map(name).join(", ")}) above z = 0. Reported, not judged: the datasheet decides it.`
    : tht
    ? "Standoff not measured: every part reaches below the board, so there is no body to measure."
    : "Standoff not measured: the body and its leads are one part. With the leads as parts of their own, it is the body's height above z = 0.";
  rows.push({ check: "standoff", ok: true, text: standoffText });

  if (havePads) {
    const one = pinRows.find((row) => String(row.pad) === "1");
    const bad = pinRows.filter((row) => row.ok === false);
    if (pinRows.length) rows.push({ check: "pin1", ok: bad.length === 0, text: bad.length ? bad.map((row) => String(row.text)).join(" ") : one ? String(one.text) : `${plural(pinRows.length, "part")} named after a pad ${pinRows.length === 1 ? "is" : "are"} over ${pinRows.length === 1 ? "it" : "them"}.` });
  }


  // --- The verdict.
  const leadsSaid = byName ? `leads by name: ${plural(named.length, "part")} named after pads` : `leads by height${notByName ? ` (${notByName})` : ""}`;
  const checked = ["a", "b", ...(havePads ? ["c", "d"] : []), "e", ...(footprint ? ["f", "g"] : []), "standoff", ...(havePads ? ["pin1"] : [])];
  const passed = seatingOk && padsOk && originReply.ok !== false && coloursReply.ok && (courtyardReply?.ok !== false) && pinsOk;
  const source = footprint ? `footprint ${input.footprintFile ?? footprint.name}` : havePads ? `${plural(pads.length, "typed pad")}` : "no footprint";
  const said = [
    seatingOk ? (tht ? "leads through the board" : "seating plane at z = 0") : tht ? "leads not through the board as they should be" : `seating plane at z = ${mmSaid(leadMinZ)} mm`,
    ...(havePads ? [String(padsReply!.text).replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())] : []),
    ...(havePads ? [originReply.ok ? "origin at the anchor" : originReply.said ? `origin off the anchor, ${String(originReply.said)}${originReply.call ? ` (${String(originReply.call)})` : ""}` : "origin off the anchor"] : []),
    coloursReply.ok ? "every part coloured" : `${plural(palette.length, "part")} on the palette`,
    ...(courtyardReply && courtyardReply.ok !== null ? [courtyardReply.ok ? `inside the courtyard by ${mmSaid(Number(courtyardReply.insideByMm))} mm` : `${mmSaid(Number(courtyardReply.outMm))} mm past the courtyard (${String(courtyardReply.part)})`] : []),
    standoffMm === null ? "" : `standoff ${mmSaid(standoffMm)} mm`,
    leadsSaid,
  ].filter(Boolean);
  const verdict = `KiCad model (${kind === "smd" ? "SMD" : "THT"}, ${source}): ${said.join("; ")}.`;
  const reply: Record<string, unknown> = {
    passed,
    kind,
    ...(footprint ? { footprint: { name: footprint.name, ...(input.footprintFile ? { file: input.footprintFile } : {}), attr: footprint.attr, pads: footprint.pads.length, courtyard: !!footprint.courtyard } } : {}),
    padsFrom: footprint ? "footprint" : havePads ? "typed" : "none",
    checked,
    ...(havePads ? {} : { notChecked: footprint ? [] : ["c", "d (a hint only)", "f", "g", "pin1"], note: "Without a footprint or typed pads, only (a) units, (b) the seating plane, (e) colours and the standoff are checked." }),
    units,
    seating,
    ...(padsReply ? { pads: padsReply } : {}),
    origin: originReply,
    colours: coloursReply,
    ...(courtyardReply ? { courtyard: courtyardReply } : {}),
    ...(entryReply ? { modelEntry: entryReply } : {}),
    standoffMm,
    ...(pinRows.length ? { pins: pinRows } : {}),
    ...(warnings.length ? { warnings } : {}),
    verdict,
  };
  return { reply, rows, passed };
}
