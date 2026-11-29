/**
 * Belt-printer geometry the UI can use before the engine slices a tilted plane.
 * Angle is the nozzle plane against the belt. Advance per layer is
 * `layerHeight / sin(angle)`, which is `layerHeight * √2` at 45°.
 */

export type PrinterKind = "cartesian" | "belt";
export type BeltAxis = "x" | "y" | "z";

export interface BeltSettings {
  /** Nozzle plane against the belt, degrees. 45 is a CR-30. */
  angleDeg: number;
  /** Firmware axis that advances the belt. Z on a CR-30 and a BlackBelt. */
  axis: BeltAxis;
  /** +1 advances as the axis increases. */
  direction: 1 | -1;
  /** Usable width across the belt, mm. */
  widthMm: number;
  /** Cap along the belt, mm. Null is unlimited. */
  maxLengthMm: number | null;
  /** Back-to-back copies, including the original. */
  copies: number;
  /** Gap between copies along the belt, mm. */
  gapMm: number;
  /** Solid pad layers on the belt before the part. 0 is off. */
  raftLayers: number;
}

/**
 * The `belt` object on a slice request, or nothing for a cartesian printer.
 * `maxLengthMm` is omitted when the belt is unlimited, so a missing cap is
 * the same bytes as an unlimited belt. Supports grow to the belt, so
 * `floorSupports` is sent with them and never beside a raft. The seam needs no
 * belt flag: a blend seam is the belt edge on a belt.
 */
export function beltSliceField(belt: BeltSettings | null, supports: boolean): { belt?: Omit<BeltSettings, "maxLengthMm" | "raftLayers"> & { maxLengthMm?: number; raftLayers?: number; floorSupports?: true } } {
  if (!belt) return {};
  const { maxLengthMm, raftLayers, ...rest } = belt;
  return {
    belt: {
      ...rest,
      ...(maxLengthMm == null ? {} : { maxLengthMm }),
      ...(raftLayers > 0 ? { raftLayers } : {}),
      ...(supports && raftLayers === 0 ? { floorSupports: true as const } : {}),
    },
  };
}

/**
 * The belt run an engine error reports when it is longer than the printer's
 * Max length, or null for any other message. Matches
 * `belt.maxLengthMm {cap} is shorter than the belt run of {run} mm`.
 */
export function beltRunTooLong(message: string): number | null {
  const match = /(?:belt\.maxLengthMm \S+ is shorter than the belt run of |The belt's max length is \S+ mm, shorter than this run of )(\d+(?:\.\d+)?) mm/.exec(message);
  return match ? Number(match[1]) : null;
}

export function defaultBelt(widthMm = 220): BeltSettings {
  return {
    angleDeg: 45,
    axis: "z",
    direction: 1,
    widthMm: clamp(widthMm, 10, 4000),
    maxLengthMm: null,
    copies: 1,
    gapMm: 5,
    raftLayers: 0,
  };
}

/** Belt travel between two layers, mm. */
export function beltAdvanceMm(layerHeightMm: number, angleDeg: number): number {
  const sin = Math.sin((clamp(angleDeg, 10, 80) * Math.PI) / 180);
  return layerHeightMm / sin;
}

/**
 * Drawn length of the strip. An unlimited belt is long enough for the copies
 * and then some, and is still a finite mesh.
 */
export function beltStripLength(belt: BeltSettings, partDepthMm: number): { lengthMm: number; unlimited: boolean } {
  const depth = Math.max(partDepthMm, 1);
  const span = belt.copies * depth + Math.max(0, belt.copies - 1) * belt.gapMm;
  const cap = belt.maxLengthMm;
  const unlimited = cap == null;
  const wanted = cap == null ? Math.max(belt.widthMm * 3, span + 80, 480) : cap;
  return { lengthMm: Math.max(wanted, span + 20, 40), unlimited };
}

/** The nozzle plane's fill and outline opacity: a hint of the layer angle, not a wall in front of the parts. */
export const BELT_PLANE_FILL = 0.05;
export const BELT_PLANE_EDGE = 0.35;

/**
 * How tall the nozzle plane is drawn: a little above the tallest part (`topMm`, print Z), never past the
 * printable height, and at least 30 mm so it still reads as a slope on an empty belt.
 */
export function beltPlaneHeight(printableMm: number, topMm: number | null): number {
  const wanted = topMm == null || !Number.isFinite(topMm) ? 30 : Math.max(30, topMm + 15);
  return Math.min(Math.max(printableMm, 10), wanted);
}

/**
 * Pose of a unit plane that shows the nozzle plane. Scale Y by `slopeMm`.
 * Print X, Y, Z is scene X, −Z, Y. Print Y runs along the belt and the belt
 * carries the part toward +Y, which is how the engine lays the plate flat:
 * each layer plane leans with its top toward high Y. The foot is on the belt
 * at print Y = 0, the upstream edge, and the plane rises toward the back.
 */
export function tiltPose(widthMm: number, heightMm: number, angleDeg: number): {
  rotationX: number;
  x: number;
  y: number;
  z: number;
  slopeMm: number;
} {
  const angle = (clamp(angleDeg, 10, 80) * Math.PI) / 180;
  const slope = Math.max(heightMm, 10) / Math.sin(angle);
  const half = slope / 2;
  return {
    rotationX: -Math.PI / 2 + angle,
    x: widthMm / 2,
    y: half * Math.sin(angle),
    z: -half * Math.cos(angle),
    slopeMm: slope,
  };
}

/**
 * The belt arrow beside a part that spans print Y `minY` to `maxY`: print Y of
 * the tail, of the head, and of the barbs. The head is toward +Y, past the
 * part's back end, where the belt carries the part out, so the end nearest
 * the head prints first and leaves first. The firmware direction only signs
 * the belt axis; it does not mirror the plate, so it is not an input.
 */
export function beltArrowRun(minY: number, maxY: number): { tailY: number; headY: number; barbY: number } {
  const tailY = minY - 10;
  const headY = maxY + 14;
  return { tailY, headY, barbY: headY - Math.min(18, (headY - tailY) * 0.25) };
}

/**
 * --- Print transitions (docs/plan-belt-transitions.md, section 3). The build direction in a part's own frame: the side
 * each new layer is laid on. `orient` is the plate orientation, row by row, which takes the part onto the plate. The
 * engine slices a belt along `s = −y·sin α + z·cos α` in the plate frame (`mirror_rotate_x` in
 * crates/lime-slice-core/src/belt.rs), so the direction there is (0, −sin α, cos α); a flat bed builds along +Z.
 * Position, offset and uniform scale do not change a direction.
 */
export function buildDirection(orient: readonly number[], belt: Pick<BeltSettings, "angleDeg"> | null): [number, number, number] {
  const row = (k: number): [number, number, number] => [orient[3 * k] ?? 0, orient[3 * k + 1] ?? 0, orient[3 * k + 2] ?? 0];
  const angle = belt ? (clamp(belt.angleDeg, 10, 80) * Math.PI) / 180 : 0;
  const [y, z] = [row(1), row(2)];
  const along: [number, number, number] = [0, 1, 2].map((i) => -Math.sin(angle) * y[i]! + Math.cos(angle) * z[i]!) as [number, number, number];
  const length = Math.hypot(...along);
  return length > 1e-12 ? [along[0] / length + 0, along[1] / length + 0, along[2] / length + 0] : [0, 0, 1];
}

/**
 * Fill gaps and clamp. A missing length is unlimited. Keys this app no longer
 * has, `seamOnEdge` and `floorSupports` from older saves, are dropped here.
 */
export function coerceBelt(value: unknown, widthFallback: number): BeltSettings {
  const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const angleDeg = finite(row.angleDeg) ? clamp(row.angleDeg, 10, 80) : 45;
  const axis: BeltAxis = row.axis === "x" || row.axis === "y" || row.axis === "z" ? row.axis : "z";
  const direction: 1 | -1 = row.direction === -1 ? -1 : 1;
  const widthMm = finite(row.widthMm) && row.widthMm > 0 ? clamp(row.widthMm, 10, 4000) : clamp(widthFallback, 10, 4000);
  let maxLengthMm: number | null = null;
  if (row.maxLengthMm != null && finite(row.maxLengthMm) && row.maxLengthMm > 0) {
    maxLengthMm = clamp(row.maxLengthMm, 10, 100000);
  }
  const copies = finite(row.copies) ? Math.round(clamp(row.copies, 1, 24)) : 1;
  const gapMm = finite(row.gapMm) && row.gapMm >= 0 ? clamp(row.gapMm, 0, 500) : 5;
  const raftLayers = finite(row.raftLayers) && row.raftLayers > 0 ? Math.round(clamp(row.raftLayers, 1, 8)) : 0;
  return { angleDeg, axis, direction, widthMm, maxLengthMm, copies, gapMm, raftLayers };
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
