// Numbers as they are shown and stored, and values that came from a file or a message.

const TENS = [1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9];

/** `value` to so many decimal places; never minus zero. */
export function roundTo(value: number, places: number): number {
  const by = TENS[places] ?? 10 ** places;
  return Math.round(value * by) / by + 0;
}

/** A place as `x,y,z` to a tenth, the same text for the same place: never a minus zero. */
export const tenths = ({ x, y, z }: { x: number; y: number; z: number }): string => [x, y, z].map((value) => roundTo(value, 1).toFixed(1)).join(",");

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Three finite numbers. */
export const isPoint = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === "number" && Number.isFinite(n));

/** A copy of the three finite numbers in `value`, or null when it is anything else. */
export const readPoint = (value: unknown): [number, number, number] | null =>
  isPoint(value) ? [value[0], value[1], value[2]] : null;

/** `text` with every line ended by a line feed alone. */
export const lfOnly = (text: string): string => text.replace(/\r\n?/g, "\n");
