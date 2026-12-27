/** What "Can it go together?" answers (`take-apart.ts`), in the words the window and `model_check {assembly}` share. */
import type { ApartAnswer } from "./take-apart.ts";

/** Said with every locked part: what the check does not try. */
export const APART_LIMITS = "No straight way out was found. That is fine for parts printed together, or turned or bent into place.";

const mm = (value: number) => `${Math.round(value * 10) / 10} mm`;

/** "A", "A and B", "A, B and C", "A, B, C and 4 more". */
function listed(names: readonly string[]): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : [...names];
  const last = shown.pop()!;
  return shown.length ? `${shown.join(", ")} and ${last}` : last;
}

/** Why an assembly has no build steps. */
export const NO_STEPS = "No part of this assembly comes off, so there is no order to put it together in.";

/** How many parts are locked. */
export function lockedParts(answer: ApartAnswer): number {
  return answer.locked.reduce((sum, lock) => sum + lock.parts.length, 0);
}

/** The answer for `count` parts in one sentence. */
export function apartSentence(answer: ApartAnswer, count: number): string {
  const locked = lockedParts(answer);
  if (locked) return `${locked} of ${count} parts are locked.`;
  return `${count === 2 ? "Both" : `All ${count}`} parts can be fitted.`;
}

/** One line for each pair that holds each other, and for what is caught with it; and the parts the line is about. */
export function apartRows(answer: ApartAnswer, nameOf: (id: string) => string): { text: string; parts: string[] }[] {
  return answer.locked.flatMap((lock) => {
    const rows = lock.holds.map(({ a, b, playMm }) => {
      const [least, most] = [...playMm].sort((x, y) => x - y) as [number, number];
      const play = most < 0.1 ? "no play" : Math.round(least * 10) === Math.round(most * 10) ? `${mm(most)} of play each way` : `${mm(least)} of play one way, ${mm(most)} the other`;
      return { text: `${nameOf(a)} and ${nameOf(b)} hold each other: ${play}.`, parts: [a, b] };
    });
    if (!rows.length) return [{ text: `${listed(lock.parts.map(nameOf))} are locked together.`, parts: lock.parts }];
    const caught = lock.parts.filter((id) => !rows.some((row) => row.parts.includes(id)));
    return caught.length ? [...rows, { text: `${listed(caught.map(nameOf))} ${caught.length === 1 ? "is" : "are"} caught with them.`, parts: caught }] : rows;
  });
}

/** That pairs meant to be tight were taken at their word. */
export const apartFitSentence = (count: number): string => `${count} ${count === 1 ? "pair" : "pairs"} meant to be tight ${count === 1 ? "is" : "are"} taken to come apart.`;

/** That glued parts stand in each other, the deepest first; null when none do. */
export function overlapSentence(answer: ApartAnswer, nameOf: (id: string) => string): string | null {
  const pairs = answer.overlaps.map(([a, b, deep]) => ({ who: `${nameOf(a)} and ${nameOf(b)}`, deep: mm(deep) }));
  if (!pairs.length) return null;
  if (pairs.length === 1) return `${pairs[0]!.who} are glued but overlap by ${pairs[0]!.deep}: let one cut a seat in the other.`;
  const more = pairs.length - 3;
  return `${pairs.length} glued pairs overlap: ${pairs.slice(0, 3).map(({ who, deep }) => `${who} by ${deep}`).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Let one of each pair cut a seat in the other.`;
}

/** That parts cross where they stand, which the check of a pull cannot see past; null when none do. */
export function tightSentence(answer: ApartAnswer): string | null {
  const n = answer.tight.length;
  return n ? `${n} ${n === 1 ? "pair crosses" : "pairs cross"} already where ${n === 1 ? "it stands" : "they stand"}, which can hide a locked part.` : null;
}
