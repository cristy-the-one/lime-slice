/** Screen-constant gizmo sizing, the Model dock, and drag snapping. Pure math, no Three.js. */

/**
 * The rings' largest radius on a canvas, in pixels: 230, or 0.34 of the canvas's smaller side when that is less
 * (docs/plan-rotation-gizmo.md, rule 5).
 */
export function ringCapPx(widthPx: number, heightPx: number): number {
  return Math.min(230, Math.min(Math.max(1, widthPx), Math.max(1, heightPx)) * 0.34);
}

/** The rings' smallest radius on a roomy canvas, in pixels, and the arrows' unit there. */
export const ARROW_UNIT_PX = 96;

/**
 * Pixels one handle unit spans, for every arrow and knob that moves or sizes a part: the same for a big part and a
 * small one. It is the rings' smallest radius on this canvas, so an arrow inside the rings never reaches past them.
 */
export function arrowUnitPx(widthPx: number, heightPx: number): number {
  return Math.min(ARROW_UNIT_PX, ringCapPx(widthPx, heightPx));
}

/** The dark outline round every arrow and knob, in pixels: wide enough to read a pale arrow over a pale part. */
export const HANDLE_HALO_PX = 2;

/** How far a hot handle's colour moves toward white: as a hot ring's does, so it keeps its axis colour. */
export const HOT_LIFT = 0.2;

/**
 * The Model dock: one fixed seat on the right edge for every handle that edits the tool's object.
 * Lengths are in handle units, where one unit is the handle's on-screen pixel size.
 */
export const HANDLE_ARROW_TIP = 0.97;
export const HANDLE_RING_RADIUS = 0.7;
export const HANDLE_KNOB_PICK = 0.17;
/** A size knob sits this far out on its axis, past the arrow heads and outside the rings. */
export const DOCK_KNOB_REACH = 1.3;
/** Handle units from the dock's middle to the far side of anything on it: a knob's grab sphere. Arrows and rings sit inside it. */
export const DOCK_REACH = DOCK_KNOB_REACH + HANDLE_KNOB_PICK;
/** The smallest handle size the dock shrinks to on a canvas too small for the full one. */
export const DOCK_MIN_PX = 48;
/** Further left than this the dock would sit over the middle of the solid: it shrinks instead. */
const DOCK_MIN_NDC_X = 0.42;

/**
 * Pixels the dock keeps clear of each canvas edge: 24 from the right, and above and below it the
 * Model toolbar and the Measure chip at the top and the view cube at the bottom right.
 */
export interface DockClear {
  right: number;
  top: number;
  bottom: number;
}
export const MODEL_DOCK_CLEAR: DockClear = { right: 24, top: 96, bottom: 136 };

export interface DockSeat {
  ndcX: number;
  ndcY: number;
  /** The handle size the dock is drawn at, `handlePx` or smaller. */
  handlePx: number;
}

/**
 * Where the dock sits, in NDC, and how large. The dock is a ball of `DOCK_REACH` handle units around
 * its middle, drawn at a constant pixel size; seen in perspective, the side of it nearer the camera
 * stands out further. The seat puts that whole ball inside the clear area, as far right as it goes,
 * and shrinks the handles when even that does not fit. It depends on the canvas size, the field of
 * view, and the handle size and on nothing else, so it does not follow the solid and does not move
 * when the view orbits, zooms, or pans.
 */
export function dockSeat(widthPx: number, heightPx: number, fovDeg: number, handlePx: number, clear: DockClear = MODEL_DOCK_CLEAR): DockSeat {
  const width = Math.max(1, widthPx);
  const height = Math.max(1, heightPx);
  const right = 1 - (2 * clear.right) / width;
  const top = 1 - (2 * clear.top) / height;
  const bottom = -1 + (2 * clear.bottom) / height;
  const ndcY = Math.max(-0.5, Math.min(0.5, (top + bottom) / 2));
  let seat: DockSeat | null = null;
  for (let px = Math.max(handlePx, DOCK_MIN_PX); ; px = Math.max(DOCK_MIN_PX, px - 2)) {
    let lo = -1;
    let hi = 1;
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2;
      if (dockOutline(width, height, fovDeg, px, mid, ndcY).right <= right) lo = mid;
      else hi = mid;
    }
    // At the smallest size the dock still stays on the right side: on a canvas that small it may run
    // past the margin there, but it never jumps across onto the solid.
    seat = { ndcX: px === DOCK_MIN_PX ? Math.max(lo, DOCK_MIN_NDC_X) : lo, ndcY, handlePx: px };
    const outline = dockOutline(width, height, fovDeg, px, lo, ndcY);
    if ((lo >= DOCK_MIN_NDC_X && outline.top <= top && outline.bottom >= bottom) || px === DOCK_MIN_PX) break;
  }
  return seat;
}

/** The NDC box a dock at (`ndcX`, `ndcY`) covers: its ball's outline, sampled around the cone it fills. */
export function dockOutline(widthPx: number, heightPx: number, fovDeg: number, handlePx: number, ndcX: number, ndcY: number): { right: number; top: number; bottom: number } {
  const t = Math.tan((fovDeg * Math.PI) / 360);
  const aspect = widthPx / Math.max(1, heightPx);
  // The ball's radius over its distance from the camera: `gizmoRadiusForPixels` sizes it by that distance.
  const sine = Math.min(0.95, (DOCK_REACH * handlePx * 2 * t) / Math.max(1, heightPx));
  const cosine = Math.sqrt(1 - sine * sine);
  const u = unit([ndcX * t * aspect, ndcY * t, 1]);
  const e1 = unit([u[2], 0, -u[0]]);
  const e2 = [u[1] * e1[2] - u[2] * e1[1], u[2] * e1[0] - u[0] * e1[2], u[0] * e1[1] - u[1] * e1[0]];
  let right = -Infinity;
  let top = -Infinity;
  let bottom = Infinity;
  for (let i = 0; i < 96; i += 1) {
    const phi = (i / 96) * Math.PI * 2;
    const w = [0, 1, 2].map((k) => cosine * u[k]! + sine * (Math.cos(phi) * e1[k]! + Math.sin(phi) * e2[k]!));
    right = Math.max(right, w[0]! / w[2]! / (t * aspect));
    top = Math.max(top, w[1]! / w[2]! / t);
    bottom = Math.min(bottom, w[1]! / w[2]! / t);
  }
  return { right, top, bottom };
}

function unit(v: number[]): number[] {
  const length = Math.hypot(...v);
  return v.map((value) => value / length);
}

/**
 * World-space radius that projects to `pixels` of vertical screen height.
 * Perspective dolly changes `distance`; dividing by it keeps the on-screen size put.
 * `zoom` is the camera's orthographic/perspective zoom factor (1 for a normal dolly).
 */
export function gizmoRadiusForPixels(
  distance: number,
  fovDeg: number,
  viewportHeightPx: number,
  pixels: number,
  zoom = 1,
): number {
  const height = Math.max(1, viewportHeightPx);
  const dist = Math.max(1e-4, distance);
  const z = zoom > 1e-4 ? zoom : 1;
  const worldPerPx = (2 * Math.tan((fovDeg * Math.PI) / 360) * dist) / (height * z);
  return pixels * worldPerPx;
}

/** A point in screen pixels. */
export type Px = readonly [number, number];

/** Pixels from (`x`, `y`) to the segment `a`–`b`. */
export function segmentDistance(x: number, y: number, a: Px, b: Px): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length > 1e-9 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

/** A screen box, in pixels. */
export interface PxBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Pixels between the segment `a`–`b` and `box`: 0 where they meet. */
export function segmentBoxDistance(a: Px, b: Px, box: PxBox): number {
  const inside = (p: Px) => p[0] >= box.left && p[0] <= box.right && p[1] >= box.top && p[1] <= box.bottom;
  if (inside(a) || inside(b)) return 0;
  const corners: Px[] = [[box.left, box.top], [box.right, box.top], [box.right, box.bottom], [box.left, box.bottom]];
  const cross = (o: Px, p: Px, q: Px) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  for (let i = 0; i < 4; i += 1) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return 0;
  }
  const outside = (p: Px) => Math.hypot(Math.max(box.left - p[0], 0, p[0] - box.right), Math.max(box.top - p[1], 0, p[1] - box.bottom));
  return Math.min(outside(a), outside(b), ...corners.map((c) => segmentDistance(c[0], c[1], a, b)));
}

/** A handle drawn on screen from `a` to `b`, `r` wide: an arrow, or a knob with `a` = `b`. */
export interface PxShape {
  a: Px;
  b: Px;
  r: number;
}

/**
 * The least shift that leaves `box` `room` pixels clear of every one of `shapes`: none for a box already clear, else
 * the shortest of 16 ways out in 4 px steps, kept inside `bounds` when given. Null when no shift within 200 px does.
 */
export function shiftClear(box: PxBox, shapes: readonly PxShape[], room = 4, bounds?: PxBox): { dx: number; dy: number } | null {
  const clear = (dx: number, dy: number) => {
    const moved = { left: box.left + dx, top: box.top + dy, right: box.right + dx, bottom: box.bottom + dy };
    if (bounds && (dx !== 0 || dy !== 0) && (moved.left < bounds.left || moved.top < bounds.top || moved.right > bounds.right || moved.bottom > bounds.bottom)) return false;
    return shapes.every((shape) => segmentBoxDistance(shape.a, shape.b, moved) >= shape.r + room);
  };
  if (clear(0, 0)) return { dx: 0, dy: 0 };
  for (let step = 4; step <= 200; step += 4) {
    for (let k = 0; k < 16; k += 1) {
      const angle = (k / 16) * Math.PI * 2;
      const dx = Math.round(Math.cos(angle) * step), dy = Math.round(Math.sin(angle) * step);
      if (clear(dx, dy)) return { dx, dy };
    }
  }
  return null;
}

/** Free drag, or a snapped multiple of `step` while Shift is held. */
export function snapStep(total: number, shift: boolean, step: number): number {
  if (!shift || !(step > 0) || !Number.isFinite(total)) return total;
  return Math.round(total / step) * step;
}

/**
 * Fine steps for the prepare gizmo. Smaller than the Shift snap (1 mm / 15°).
 * The on-screen gizmo and its pick geometry stay the same size; these steps are
 * how a touchpad moves one increment without dragging.
 */
export const GIZMO_NUDGE_MM = 0.1;
export const GIZMO_NUDGE_DEG = 1;

/** One percentage point of part scale per millimetre of travel along a scale handle. */
export const SCALE_PERCENT_PER_MM = 2;
/** Shift snap for a scale drag, matching the Scale % field step. */
export const SCALE_SNAP_PERCENT = 5;
/** Wheel and nudge step for the scale tool. */
export const SCALE_NUDGE_PERCENT = 1;
export const SCALE_MIN_PERCENT = 10;
export const SCALE_MAX_PERCENT = 400;

/** The Scale % field's range, rounded to a whole percent. */
export function clampPartPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 100;
  return Math.min(SCALE_MAX_PERCENT, Math.max(SCALE_MIN_PERCENT, Math.round(percent)));
}

/**
 * One discrete step from a mouse wheel or touchpad scroll.
 * Pixel deltas accumulate until `threshold`; a line or page delta is one step.
 * Positive `deltaY` (scroll down) yields a negative notch.
 */
export function wheelNotch(
  deltaY: number,
  deltaMode: number,
  accum: number,
  threshold = 48,
): { notches: number; accum: number } {
  if (!Number.isFinite(deltaY) || deltaY === 0) return { notches: 0, accum };
  if (deltaMode === 1 || deltaMode === 2) return { notches: deltaY > 0 ? -1 : 1, accum: 0 };
  const next = accum + deltaY;
  if (Math.abs(next) < threshold) return { notches: 0, accum: next };
  return { notches: next > 0 ? -1 : 1, accum: 0 };
}

/**
 * "Z +30°" for a drag's total, "H 25°" for an absolute value: one decimal at most, and a true minus sign. `wrap` shows
 * the value as a field that wraps to (−180, 180] does, after the rounding, so 539.98 reads "X 180°".
 */
export function readoutText(letter: string, value: number, signed: boolean, wrap = false): string {
  const rounded = Math.round(value * 10) / 10;
  const n = wrap ? Math.round(wrapTurn(rounded) * 10) / 10 : Object.is(rounded, -0) ? 0 : rounded;
  const body = Math.abs(n).toFixed(Number.isInteger(n) ? 0 : 1);
  return `${letter} ${n < 0 ? "−" : signed ? "+" : ""}${body}°`;
}

/** An angle in (−180, 180], as a field that wraps (Model's Turn fields) shows it. */
export function wrapTurn(deg: number): number {
  const out = (((deg + 180) % 360) + 360) % 360 - 180;
  return out === -180 ? 180 : out + 0;
}

/**
 * The turn from `from` to `to` for a value that wraps, taken whole turns from `near` (what the drag asked): a drag on a
 * wrapped field past ±180 keeps counting, so its wedge does not flip and no stop shows that is not there.
 */
export function unwrapTurn(to: number, from: number, near: number): number {
  const turn = to - from;
  return turn + 360 * Math.round((near - turn) / 360);
}

/** The drag total Shift gives: a whole number of steps of the number the readout shows. */
export function snapTurn(total: number, step: number, absoluteFrom?: number): number {
  if (!(step > 0)) return total;
  if (absoluteFrom === undefined) return Math.round(total / step) * step;
  return Math.round((absoluteFrom + total) / step) * step - absoluteFrom;
}

/**
 * The character a key adds to an angle typed during a ring drag (decision D5): a digit, or "." for "." and ",".
 * With Shift held (the snap) a digit key gives a symbol ("5" is "%"), so the digit is read from the key's place.
 */
export function typedAngleChar(ev: { key: string; code: string; shiftKey: boolean }): string | null {
  if (/^[0-9]$/.test(ev.key)) return ev.key;
  if (ev.shiftKey && /^(?:Digit|Numpad)[0-9]$/.test(ev.code)) return ev.code.slice(-1);
  if (ev.key === "." || ev.key === ",") return ".";
  if (ev.shiftKey && /^(?:Period|Comma|NumpadDecimal)$/.test(ev.code)) return ".";
  return null;
}

/** Whether a key is the minus that flips a typed angle's sign: "-", or the minus key's place with Shift held ("_"). */
export function typedAngleMinus(ev: { key: string; code: string; shiftKey: boolean }): boolean {
  return ev.key === "-" || (ev.shiftKey && (ev.code === "Minus" || ev.code === "NumpadSubtract"));
}
