/**
 * `model_check {assembly: true}`: can the part's assembly be put together (docs/plan-build-wins.md, W2)? The solver and its
 * words are Pose's (`src/take-apart.ts`, `src/take-apart-words.ts`); the reply turns its steps round, into an order to build
 * in.
 */
import { assemblyOf } from "../../src/assembly.ts";
import { alikeOf, buildParts } from "../../src/build-steps.ts";
import { fitPairs } from "../../src/fits.ts";
import { takeApartSteps, type ApartAnswer, type Dir } from "../../src/take-apart.ts";
import { APART_LIMITS, apartFitSentence, apartRows, apartSentence, tightSentence } from "../../src/take-apart-words.ts";
import { eventLoopTurn } from "../animation-run.ts";
import { NEXT, refuse } from "../refusals.ts";
import type { Session } from "../session.ts";
import { assembledMembers } from "./model.ts";
import { shownName, type PlateObject } from "./shared.ts";

/** How long the solver runs before the event loop gets a turn: progress goes out, and a cancel is heard. */
const SLICE_MS = 20;

const r2 = (value: number) => Math.round(value * 100) / 100 + 0;
const r4 = (value: number) => Math.round(value * 1e4) / 1e4 + 0;
const place = (at: Dir | null) => at && at.map(r2);

export async function assemblyCheck(s: Session, obj: PlateObject): Promise<Record<string, unknown>> {
  const assembly = assemblyOf(s.liveAssemblies(), obj.id);
  if (!assembly) return refuse("no-assembly", "This part is in no assembly. model_place {to} puts it in one.", undefined, NEXT.assembly);
  const { members } = assembledMembers(s, assembly);
  if (members.length < 2) return refuse("no-assembly", "This assembly has fewer than two parts to put together.", undefined, NEXT.assembly);
  const names = new Map(members.map(({ part }) => [part.id, shownName(part.name)]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const fits = fitPairs(assembly, new Set(names.keys()));
  const signal = s.callContext.getStore()?.signal;
  const parts = members.map(({ part, positions, pose }) => ({ id: part.id, name: nameOf(part.id), positions, pose }));
  const run = takeApartSteps(parts, { fits, alike: alikeOf(buildParts(parts)) });
  let answer: ApartAnswer;
  for (let last = Date.now(); ; ) {
    const next = run.next();
    if (next.done) {
      answer = next.value;
      break;
    }
    if (Date.now() - last <= SLICE_MS) continue;
    s.noteStage(`assembly: ${next.value.out} of ${next.value.of} parts out`, next.value.out / next.value.of);
    await eventLoopTurn();
    last = Date.now();
    if (signal?.aborted) return refuse("cancelled", `model_check {assembly} was cancelled after ${next.value.out} of ${next.value.of} parts; nothing moved.`);
  }
  const locked = answer.locked.length > 0;
  const tight = tightSentence(answer);
  return {
    ok: true,
    assembly: assembly.name,
    parts: members.length,
    together: !locked,
    says: [apartSentence(answer, members.length), ...apartRows(answer, nameOf).map((row) => row.text)].join(" "),
    ...(locked
      ? {
          locked: answer.locked.map((lock) => ({
            parts: lock.parts,
            holds: lock.holds.map(({ a, b, direction, playMm, at }) => ({ a, b, names: [nameOf(a), nameOf(b)], direction: direction.map(r4), playMm: playMm.map(r2), atMm: at.map(place) })),
          })),
        }
      : {}),
    // The way out turned round is the way in, and the last out is the first in.
    steps: [...answer.steps].reverse().map(({ parts, direction, travelMm }) => ({ parts, names: parts.map(nameOf), direction: direction.map((v) => r4(-v)), travelMm: r2(travelMm) })),
    ...(answer.tight.length ? { tight: answer.tight } : {}),
    ...(fits.length ? { fits: fits.length } : {}),
    note: [
      "steps is one order to build in: each row's parts, a group already put together when there are several, slide along direction by travelMm to where they stand. Only straight pulls are tried.",
      ...(locked ? [APART_LIMITS, "In holds, a goes playMm[0] along direction and playMm[1] back before it catches on b, at atMm."] : []),
      ...(tight ? [`${tight} model_check {interference: true} says where; model_place {fit} says that a pair is meant to be tight.`] : []),
      ...(fits.length ? [apartFitSentence(fits.length)] : []),
    ].join(" "),
  };
}
