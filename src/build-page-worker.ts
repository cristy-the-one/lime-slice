/** The page of an assembly's build steps (`build-page.ts`) off the UI thread: the order, then some hundred pictures. */
import { buildPage, type PageJob } from "./build-page.ts";
import { alikeOf, buildParts } from "./build-steps.ts";
import { fitPairs } from "./fits.ts";
import { NO_STEPS } from "./take-apart-words.ts";
import { takeApartSteps, type ApartAnswer } from "./take-apart.ts";

/** `known`: what "Can it go together?" answered for the assembly as it stands. */
export type PageAsk = PageJob & { known?: ApartAnswer };
export type PageReply = { out: number; of: number } | { drawn: number; of: number } | { html: string; steps: number; parts: number } | { reason: string };

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<PageAsk>) => void) | null;
  postMessage(data: PageReply): void;
};

async function make({ known, ...job }: PageAsk): Promise<void> {
  const built = buildParts(job.parts);
  let said = performance.now();
  const say = (reply: PageReply) => {
    if (performance.now() - said < 100) return;
    said = performance.now();
    scope.postMessage(reply);
  };
  let answer = known;
  if (!answer) {
    const run = takeApartSteps(job.parts, { fits: fitPairs(job.assembly), alike: alikeOf(built) });
    for (let next = run.next(); ; next = run.next()) {
      if (next.done) { answer = next.value; break; }
      say(next.value);
    }
  }
  const run = buildPage(job, answer, built);
  for (let next = await run.next(); ; next = await run.next()) {
    if (!next.done) { say({ drawn: next.value.done, of: next.value.of }); continue; }
    scope.postMessage(next.value ? { html: next.value.html, steps: next.value.steps.length, parts: job.parts.length } : { reason: NO_STEPS });
    return;
  }
}

if (typeof window === "undefined") {
  scope.onmessage = (ev) => { void make(ev.data).catch((error: unknown) => scope.postMessage({ reason: error instanceof Error ? error.message : String(error) })); };
}
