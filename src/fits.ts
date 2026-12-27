/**
 * Fits (docs/plan-build-wins.md, W4): two parts that are meant to be tight, said once. The words the window, the replies
 * and the recipes share; where a fit is kept is in `assembly.ts`.
 */
import { FIT_KINDS, type Assembly, type Fit, type FitKind } from "./assembly.ts";

/** The label of the command, the row's button and the list. */
export const FIT_LABEL = "Meant to be tight";
export const FIT_TITLES: Record<FitKind, string> = { pressed: "Pressed", glued: "Glued", threaded: "Threaded", snapped: "Snapped" };

/** "Pin and Body are pressed together." */
export const fitSentence = (a: string, b: string, kind: FitKind): string => `${a} and ${b} are ${kind} together.`;

/** What every crossing check says of the pairs it did not look at; null when there are none. */
export function leftOutSentence(count: number): string | null {
  return count ? `${count} ${count === 1 ? "pair" : "pairs"} meant to be tight ${count === 1 ? "is" : "are"} left out.` : null;
}

/** The fits whose two parts are both in `parts`, as pairs. */
export function fitPairs(assembly: Pick<Assembly, "fits"> | undefined, parts?: ReadonlySet<string>): [string, string][] {
  return (assembly?.fits ?? []).filter((row) => !parts || (parts.has(row.a) && parts.has(row.b))).map((row) => [row.a, row.b]);
}

/**
 * The fits as "Can it go together?" takes them (`ApartOptions`): what has to be squeezed, bent or turned past on the way in,
 * and what is only glued, which has to get there like any other part.
 */
export function apartFits(assembly: Pick<Assembly, "fits"> | undefined, parts?: ReadonlySet<string>): { fits: [string, string][]; glued: [string, string][] } {
  const of = (glued: boolean) => fitPairs({ fits: (assembly?.fits ?? []).filter((row) => (row.kind === "glued") === glued) }, parts);
  return { fits: of(false), glued: of(true) };
}

/** The other part of each of `id`'s fits. */
export function fitsOfPart(assembly: Pick<Assembly, "fits"> | undefined, id: string): { fit: Fit; other: string }[] {
  return (assembly?.fits ?? []).filter((row) => row.a === id || row.b === id).map((fit) => ({ fit, other: fit.a === id ? fit.b : fit.a }));
}

export const readFitKind = (value: unknown): FitKind | null => FIT_KINDS.find((kind) => kind === value) ?? null;
