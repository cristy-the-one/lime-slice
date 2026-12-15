/**
 * The plate scale each part prints at, by plate object id. The plate notes it on every scale change; Measure's hole
 * callouts (`measure-feature.ts`) read it. Kept apart so the plate's first-chunk code does not pull in Measure's snap
 * and feature code, which loads with Model and Prepare.
 */
const printedScale = new Map<string, number>();

/** The plate scale applied to a part's remembered diameters. Model's own callouts stay in model millimetres. */
export function notePrintedScale(objectId: string, factor: number): void {
  if (Number.isFinite(factor) && factor > 0) printedScale.set(objectId, factor);
}

/** The scale last noted for a part: 1 when none was. */
export function printedScaleOf(objectId: string): number {
  return printedScale.get(objectId) ?? 1;
}
