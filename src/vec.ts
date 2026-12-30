// Points and directions, in space and on a plane. Every stage does this arithmetic, so it has one home.

export type Point2 = readonly [number, number];
export type Point3 = readonly [number, number, number];

export const dot = (a: Point3, b: Point3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: Point3, b: Point3): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Point3, b: Point3): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (v: Point3, by: number): [number, number, number] => [v[0] * by, v[1] * by, v[2] * by];
export const negate = (v: Point3): [number, number, number] => [-v[0], -v[1], -v[2]];
export const len = (v: Point3): number => Math.hypot(v[0], v[1], v[2]);
export const dist = (a: Point3, b: Point3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const cross = (a: Point3, b: Point3): [number, number, number] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** The point `t` of the way from `a` to `b`. */
export const lerp = (a: Point3, b: Point3, t: number): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** `v` made one long, or null when it is no longer than `least` and so points nowhere. */
export function direction(v: Point3, least = 1e-9): [number, number, number] | null {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > least ? [v[0] / n, v[1] / n, v[2] / n] : null;
}

/** `v` made one long. What points nowhere points up. */
export function unit(v: Point3): [number, number, number] {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 0, 1];
}

/** A 3 by 3 matrix, row by row, times a vector. */
export const apply3 = (m: readonly number[], v: Point3): [number, number, number] => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

export const add2 = (a: Point2, b: Point2): [number, number] => [a[0] + b[0], a[1] + b[1]];
export const sub2 = (a: Point2, b: Point2): [number, number] => [a[0] - b[0], a[1] - b[1]];
export const scale2 = (v: Point2, by: number): [number, number] => [v[0] * by, v[1] * by];
export const dot2 = (a: Point2, b: Point2): number => a[0] * b[0] + a[1] * b[1];
export const cross2 = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
export const dist2 = (a: Point2, b: Point2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const mid2 = (a: Point2, b: Point2): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
export const polar = (radius: number, angle: number): [number, number] => [radius * Math.cos(angle), radius * Math.sin(angle)];

/** Twice the area of the triangle a, b, c: above zero when the way from a over b to c turns left. */
export const turn2 = (a: Point2, b: Point2, c: Point2): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
