/**
 * `model_check {assembly: true}`: can the part's assembly be put together (docs/plan-build-wins.md, W2), and in what order
 * (W5)? The solver, its words, the steps and the page are the window's (`src/take-apart.ts`, `src/build-steps.ts`,
 * `src/build-page.ts`).
 */
import { writeFileSync } from "node:fs";
import { memberNamesOf } from "../../src/anim-members.ts";
import { assemblyOf, type Assembly } from "../../src/assembly.ts";
import { buildPage } from "../../src/build-page.ts";
import { alikeOf, assemblyBox, assemblySize, buildParts, buildScript, buildSteps, type BuildPart, type BuildStep } from "../../src/build-steps.ts";
import { apartFits } from "../../src/fits.ts";
import { ownColour, seeThrough } from "../../src/looks.ts";
import { colourRgb, partColourOf } from "../../src/part-colour.ts";
import { forShow } from "../../src/part-material.ts";
import { takeApartSteps, type ApartAnswer, type Dir } from "../../src/take-apart.ts";
import { APART_LIMITS, apartFitSentence, apartRows, apartSentence, NO_STEPS, overlapSentence, tightSentence } from "../../src/take-apart-words.ts";
import { eventLoopTurn } from "../animation-run.ts";
import { NEXT, refuse } from "../refusals.ts";
import type { Session } from "../session.ts";
import { resolveWrite } from "../workspace.ts";
import { assembledMembers } from "./model.ts";
import { shownName, type PlateObject } from "./shared.ts";
import { roundTo } from "../../src/values.ts";

/** How long the solver runs before the event loop gets a turn: progress goes out, and a cancel is heard. */
const SLICE_MS = 20;

const place = (at: Dir | null) => at && at.map((v: number) => roundTo(v, 2));

/** An assembly as the solver took it apart, with what the build steps need of its parts. */
export interface Taken {
  assembly: Assembly;
  members: ReturnType<typeof assembledMembers>["members"];
  built: BuildPart[];
  answer: ApartAnswer;
  /** Pairs pressed, threaded or snapped that were taken at their word. */
  fits: number;
  nameOf: (id: string) => string;
}

/** Takes `assembly` apart, or says why not (`refused`). `call`: what the caller says it was doing when it is cancelled. */
export async function takenApart(s: Session, assembly: Assembly, call: string): Promise<Taken | { refused: Record<string, unknown> }> {
  // A part for show is no part of the build.
  const members = assembledMembers(s, assembly).members.filter(({ part }) => !forShow(part));
  if (members.length < 2) return { refused: refuse("no-assembly", "This assembly has fewer than two parts to put together.", undefined, NEXT.assembly) };
  const names = new Map(members.map(({ part }) => [part.id, shownName(part.name)]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const said = apartFits(assembly, new Set(names.keys()));
  const signal = s.callContext.getStore()?.signal;
  const parts = members.map(({ part, positions, pose }) => ({ id: part.id, name: nameOf(part.id), positions, pose }));
  const built = buildParts(parts);
  const run = takeApartSteps(parts, { ...said, alike: alikeOf(built) });
  for (let last = Date.now(); ; ) {
    const next = run.next();
    if (next.done) return { assembly, members, built, answer: next.value, fits: said.fits.length, nameOf };
    if (Date.now() - last <= SLICE_MS) continue;
    s.noteStage(`assembly: ${next.value.out} of ${next.value.of} parts out`, next.value.out / next.value.of);
    await eventLoopTurn();
    last = Date.now();
    if (signal?.aborted) return { refused: refuse("cancelled", `${call} was cancelled after ${next.value.out} of ${next.value.of} parts; nothing moved.`) };
  }
}

/** The steps of a build as a reply lists them: what each says, and how each part gets where it stands. */
const stepRows = (steps: readonly BuildStep[]) => steps.map(({ kind, text, moves }) => ({
  says: text,
  parts: moves.flatMap((move) => move.parts),
  ...(kind === "add" ? { direction: moves[0]!.direction.map((v: number) => roundTo(v, 4)), travelMm: roundTo(Math.max(...moves.map((move) => move.travelMm)), 2) } : {}),
}));

export async function assemblyCheck(s: Session, obj: PlateObject): Promise<Record<string, unknown>> {
  const assembly = assemblyOf(s.liveAssemblies(), obj.id);
  if (!assembly) return refuse("no-assembly", "This part is in no assembly. model_place {to} puts it in one.", undefined, NEXT.assembly);
  const taken = await takenApart(s, assembly, "model_check {assembly}");
  if ("refused" in taken) return taken.refused;
  const { members, built, answer, fits, nameOf } = taken;
  const locked = answer.locked.length > 0;
  const tight = tightSentence(answer);
  const steps = buildSteps(answer, assembly, built);
  return {
    ok: true,
    assembly: assembly.name,
    parts: members.length,
    together: !locked,
    says: [apartSentence(answer, members.length), ...apartRows(answer, nameOf).map((row) => row.text), overlapSentence(answer, nameOf)].filter(Boolean).join(" "),
    ...(locked
      ? {
          locked: answer.locked.map((lock) => ({
            parts: lock.parts,
            holds: lock.holds.map(({ a, b, direction, playMm, at }) => ({ a, b, names: [nameOf(a), nameOf(b)], direction: direction.map((v: number) => roundTo(v, 4)), playMm: playMm.map((v: number) => roundTo(v, 2)), atMm: at.map(place) })),
          })),
        }
      : {}),
    steps: stepRows(steps ?? []),
    ...(answer.tight.length ? { tight: answer.tight } : {}),
    ...(answer.overlaps.length ? { gluedOverlaps: answer.overlaps.map(([a, b, deep]) => ({ a, b, names: [nameOf(a), nameOf(b)], mm: roundTo(deep, 2) })) } : {}),
    ...(fits ? { fits } : {}),
    note: [
      ...(steps ? ["steps is one order to build in: each row's parts slide along direction by travelMm to where they stand. export {scope: \"assembly\", format: \"steps\"} writes it as a page with pictures and a parts list."] : [NO_STEPS]),
      ...(locked ? [APART_LIMITS, "In holds, a goes playMm[0] along direction and playMm[1] back before it catches on b, at atMm."] : []),
      ...(tight ? [`${tight} model_check {interference: true} says where; model_place {fit} says that a pair is meant to be tight.`] : []),
      ...(fits ? [apartFitSentence(fits)] : []),
    ].join(" "),
  };
}

/** `export {scope: "assembly", format: "steps"}`: the parts list, and a picture and a sentence a step, as one HTML page. */
export async function exportBuildSteps(s: Session, assembly: Assembly, path: string): Promise<Record<string, unknown>> {
  const taken = await takenApart(s, assembly, "export {format: \"steps\"}");
  if ("refused" in taken) return taken.refused;
  const filament = s.filament(), signal = s.callContext.getStore()?.signal;
  const place = new Map(assembly.members.map((member, index) => [member.object, index]));
  const run = buildPage({
    assembly,
    parts: taken.members.map(({ part, positions, pose }) => ({
      id: part.id, name: taken.nameOf(part.id), positions, pose, rgb: colourRgb(partColourOf({ part: ownColour(part), index: place.get(part.id)! }).colour),
      ...(part.material !== undefined ? { material: part.material } : {}),
      ...(part.dontPrint ? { bought: true } : {}),
      ...(part.look !== undefined ? { look: part.look } : {}),
      ...(seeThrough(part) ? { glass: true as const } : {}),
    })),
    filament: { name: filament.name, densityGCm3: filament.densityGCm3 },
  }, taken.answer, taken.built);
  for (;;) {
    const next = await run.next();
    if (next.done) {
      if (!next.value) return refuse("bad-assembly", NO_STEPS);
      const { html, steps, list } = next.value;
      const out = resolveWrite(path, ".html"), bytes = Buffer.from(html, "utf8");
      writeFileSync(out, bytes);
      return {
        ok: true, path: out, format: "steps", bytes: bytes.length, assembly: assembly.name, parts: taken.members.length, steps: steps.length,
        list: list.map(({ name, ids, made, grams }) => ({ name, count: ids.length, made, gramsEach: roundTo(grams, 2), parts: ids })),
        note: `Wrote ${assembly.name} as a page to print: the parts list, then ${steps.length} steps, each a picture and a sentence. model_check {assembly: true} gives the steps as data.${taken.answer.locked.length ? " Parts that do not come apart are shown as one piece." : ""}`,
      };
    }
    s.noteStage(`build steps: ${next.value.done} of ${next.value.of} pictures`, next.value.done / next.value.of);
    await eventLoopTurn();
    if (signal?.aborted) return refuse("cancelled", `export {format: "steps"} was cancelled after ${next.value.done} of ${next.value.of} pictures; no file was written.`);
  }
}

/**
 * `pose_animate {buildSteps: true}`: the build as an animation script, and the box to frame it on: the finished assembly
 * with a little room, so that parts come in from outside the picture. `refused` when there is none.
 */
export async function buildStepsScript(s: Session, assembly: Assembly): Promise<{ source: string; fit: { min: number[]; max: number[] } } | { refused: Record<string, unknown> }> {
  const taken = await takenApart(s, assembly, "pose_animate {buildSteps}");
  if ("refused" in taken) return taken;
  const steps = buildSteps(taken.answer, assembly, taken.built);
  if (!steps) return { refused: refuse("bad-assembly", NO_STEPS) };
  // The names the rig gives its members, as every animation names them.
  const names = memberNamesOf(assembly.members, (id) => s.find(id)?.name);
  const size = assemblySize(taken.members), box = assemblyBox(taken.members);
  return { source: buildScript(`${assembly.name} build steps`, steps, names, size), fit: { min: box.min.map((v) => v - 0.1 * size), max: box.max.map((v) => v + 0.1 * size) } };
}
