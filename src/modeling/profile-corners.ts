/**
 * Corner radii on a point profile (docs/plan-kicad-parts.md section 9, item 5.7). A profile point may be `[u, v, r]`:
 * `r` rounds that corner with an arc of radius r, tangent to both sides, as a recipe's `Poly::round_corners` does. The
 * host turns such a profile into one loop of lines and arcs (`loops`, the form an extrude already takes), so the kernel
 * and the stored op see what they always saw, and the reply echoes the loop it made.
 */
import { ORIGIN_CHECKED } from "./placement.ts";

type Point = [number, number];

/** One loop as `loops` takes it: a start, then lines and arcs back to it. */
export interface CornerLoop {
  start: Point;
  segments: ({ kind: "line"; to: Point } | { kind: "arc"; through: Point; to: Point })[];
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
const pt = (p: readonly number[]): Point => [round6(p[0]!), round6(p[1]!)];

/** Whether any point of a profile carries a third number, a corner radius. */
export function hasCornerRadii(profile: unknown): boolean {
  return Array.isArray(profile) && profile.some((point) => Array.isArray(point) && point.length === 3);
}

/**
 * The loop a profile of `[u, v]` and `[u, v, r]` points makes: each corner with `r > 0` is cut back by r / tan(θ/2)
 * along both sides (θ the corner's angle) and joined by an arc through the point on the bisector at r from the arc's
 * centre. Refused with a sentence when a radius does not fit its sides, or a point has a radius but no corner.
 */
export function roundedProfileLoop(profile: readonly (readonly number[])[]): CornerLoop | { reason: string } {
  let points = profile.map((point) => ({ u: point[0]!, v: point[1]!, r: point.length >= 3 ? point[2]! : 0 }));
  // A closing point equal to the first is the same corner.
  const last = points[points.length - 1];
  if (points.length > 3 && last && Math.hypot(last.u - points[0]!.u, last.v - points[0]!.v) < 1e-9) {
    if (last.r > 0 && points[0]!.r === 0) points[0]!.r = last.r;
    points = points.slice(0, -1);
  }
  const n = points.length;
  if (n < 3) return { reason: "A profile needs at least three points." };
  for (const [i, p] of points.entries()) {
    if (!Number.isFinite(p.r) || p.r < 0) return { reason: `profile[${i}]: a corner radius is a number of mm, 0 or more.` };
  }
  // Each corner's cut-back along its two sides, and its arc.
  const corners = points.map((p, i) => {
    const prev = points[(i + n - 1) % n]!;
    const next = points[(i + 1) % n]!;
    const a = [prev.u - p.u, prev.v - p.v];
    const b = [next.u - p.u, next.v - p.v];
    const la = Math.hypot(a[0]!, a[1]!);
    const lb = Math.hypot(b[0]!, b[1]!);
    if (p.r === 0) return { i, cut: 0, la, lb, arc: null };
    if (la < 1e-9 || lb < 1e-9) return { i, cut: Number.NaN, la, lb, arc: null };
    const da = [a[0]! / la, a[1]! / la];
    const db = [b[0]! / lb, b[1]! / lb];
    const cos = Math.max(-1, Math.min(1, da[0]! * db[0]! + da[1]! * db[1]!));
    const angle = Math.acos(cos);
    // A straight run (angle near 180°) has no corner to round; a fold back (near 0°) has no arc that fits.
    if (angle > Math.PI - 1e-6 || angle < 1e-6) return { i, cut: Number.NaN, la, lb, arc: null };
    const cut = p.r / Math.tan(angle / 2);
    const bis = [da[0]! + db[0]!, da[1]! + db[1]!];
    const bl = Math.hypot(bis[0]!, bis[1]!);
    const toCentre = p.r / Math.sin(angle / 2);
    const centre = [p.u + (bis[0]! / bl) * toCentre, p.v + (bis[1]! / bl) * toCentre];
    const mid: Point = [centre[0]! - (bis[0]! / bl) * p.r, centre[1]! - (bis[1]! / bl) * p.r];
    const enter: Point = [p.u + da[0]! * cut, p.v + da[1]! * cut];
    const leave: Point = [p.u + db[0]! * cut, p.v + db[1]! * cut];
    return { i, cut, la, lb, arc: { enter, mid, leave } };
  });
  for (const corner of corners) {
    if (Number.isNaN(corner.cut)) return { reason: `profile[${corner.i}] has a corner radius but no corner to round: its sides run straight on, or back on themselves.` };
  }
  // Two cut-backs on one side must not pass each other.
  for (let i = 0; i < n; i += 1) {
    const here = corners[i]!;
    const next = corners[(i + 1) % n]!;
    const side = here.lb;
    if (here.cut + next.cut > side + 1e-9) {
      const fits = (r: number, cut: number, other: number) => (cut > 0 ? r * Math.max(0, side - other) / cut : 0);
      const pr = points[i]!.r;
      const nr = points[(i + 1) % n]!.r;
      const which = pr > 0 ? i : (i + 1) % n;
      const most = pr > 0 ? fits(pr, here.cut, next.cut) : fits(nr, next.cut, here.cut);
      return { reason: `profile[${which}]: the corner radius does not fit the side from point ${i} to point ${(i + 1) % n} (${round6(side)} mm). At most ${Math.floor(most * 1000 + 1e-6) / 1000} mm fits there, with the corner at its other end as it is.` };
    }
  }
  const first = corners[0]!;
  const start: Point = first.arc ? pt(first.arc.enter) : pt([points[0]!.u, points[0]!.v]);
  const segments: CornerLoop["segments"] = [];
  const push = (corner: (typeof corners)[number]) => {
    if (corner.arc) segments.push({ kind: "arc", through: pt(corner.arc.mid), to: pt(corner.arc.leave) });
  };
  push(first);
  for (let i = 1; i < n; i += 1) {
    const corner = corners[i]!;
    const at: Point = corner.arc ? pt(corner.arc.enter) : pt([points[i]!.u, points[i]!.v]);
    segments.push({ kind: "line", to: at });
    push(corner);
  }
  segments.push({ kind: "line", to: start });
  // A line of zero length (two cut-backs that meet exactly) is left out.
  const kept: CornerLoop["segments"] = [];
  let from = start;
  for (const segment of segments) {
    if (segment.kind === "line" && Math.hypot(segment.to[0] - from[0], segment.to[1] - from[1]) < 1e-6) continue;
    kept.push(segment);
    from = segment.to;
  }
  return { start, segments: kept };
}

/** The argument that holds a call's op or ops: the calls that check a typed origin, and a part started from a feature. */
const OP_FIELDS: Readonly<Record<string, readonly string[]>> = { ...ORIGIN_CHECKED, solid_new: ["feature"] };

/** The op fields that hold a profile beside a `loops` field, and the section lists whose items do. */
const SECTION_LISTS = ["sections"];

/**
 * An op with every profile that carries a corner radius turned into `loops`, and the loops made, by where they were
 * (`profile`, `sections.1.profile`). `smooth` with a radius is refused: a spline through the points has no corners.
 */
export function opWithRoundedCorners(op: unknown): { op: unknown; made: { at: string; loops: CornerLoop[] }[] } | { reason: string } {
  if (!op || typeof op !== "object" || Array.isArray(op)) return { op, made: [] };
  const made: { at: string; loops: CornerLoop[] }[] = [];
  const fix = (row: Record<string, unknown>, at: string): { row: Record<string, unknown> } | { reason: string } => {
    if (!hasCornerRadii(row.profile)) return { row };
    if (row.smooth === true) return { reason: `${at === "op" ? "profile" : `${at.slice(3)}.profile`}: smooth draws a spline through the points, so a point cannot carry a corner radius. Leave out smooth, or the radii.` };
    if (row.loops !== undefined) return { reason: "Give profile or loops, not both." };
    const loop = roundedProfileLoop(row.profile as number[][]);
    if ("reason" in loop) return { reason: at === "op" ? loop.reason : `${at.slice(3)}: ${loop.reason}` };
    const { profile: _profile, corners: _corners, ...rest } = row;
    made.push({ at: at === "op" ? "profile" : `${at.slice(3)}.profile`, loops: [loop] });
    return { row: { ...rest, loops: [loop] } };
  };
  // A sweep's own profile takes no loops: its corners are rounded in its sections, which do.
  const root = op as Record<string, unknown>;
  const first = root.kind === "sweep" ? { row: root } : fix(root, "op");
  if ("reason" in first) return first;
  let out = first.row;
  for (const list of SECTION_LISTS) {
    const items = out[list];
    if (!Array.isArray(items)) continue;
    const next: unknown[] = [];
    for (const [index, item] of items.entries()) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        next.push(item);
        continue;
      }
      const fixed = fix(item as Record<string, unknown>, `op.${list}.${index}`);
      if ("reason" in fixed) return fixed;
      next.push(fixed.row);
    }
    out = { ...out, [list]: next };
  }
  return { op: made.length ? out : op, made };
}

/**
 * docs/plan-kicad-parts.md section 9 (5.7). A call's typed ops with every profile whose points carry a corner radius
 * (`[u, v, r]`) sent as `loops` with arcs, and the loops made, for the reply's echo (`roundedProfile`): `at` names where,
 * with the op's place in `ops` when the call takes a list.
 */
export function roundedCornersAsLoops(tool: string, args: unknown): { args: unknown; made: { op?: number; at: string; loops: CornerLoop[] }[] } | { reason: string } {
  const fields = OP_FIELDS[tool];
  if (!fields || !args || typeof args !== "object" || Array.isArray(args)) return { args, made: [] };
  let out = args as Record<string, unknown>;
  const made: { op?: number; at: string; loops: CornerLoop[] }[] = [];
  for (const field of fields) {
    const value = out[field];
    if (Array.isArray(value)) {
      const ops: unknown[] = [];
      for (const [index, op] of value.entries()) {
        const fixed = opWithRoundedCorners(op);
        if ("reason" in fixed) return { reason: `${field}[${index}]: ${fixed.reason}` };
        for (const row of fixed.made) made.push({ op: index, ...row });
        ops.push(fixed.op);
      }
      if (made.length) out = { ...out, [field]: ops };
    } else if (value !== undefined) {
      const fixed = opWithRoundedCorners(value);
      if ("reason" in fixed) return fixed;
      made.push(...fixed.made);
      if (fixed.made.length) out = { ...out, [field]: fixed.op };
    }
  }
  return { args: made.length ? out : args, made };
}
