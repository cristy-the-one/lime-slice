/** "Can it go together?" (`take-apart.ts`) off the UI thread: a large assembly takes some seconds. Stopping it ends the worker. */
import { alikeOf, assemblySize, buildParts, type BuildPart } from "./build-steps.ts";
import { takeApartSteps, type ApartAnswer, type ApartPart } from "./take-apart.ts";

export interface ApartJob {
  parts: (ApartPart & { name: string })[];
  /** Pairs meant to be tight, and pairs that are glued (`apartFits`). */
  fits: [string, string][];
  glued: [string, string][];
}
export type ApartReply = { out: number; of: number } | { answer: ApartAnswer; built: BuildPart[]; sizeMm: number; ms: number };

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<ApartJob>) => void) | null;
  postMessage(data: ApartReply): void;
};

if (typeof window === "undefined") {
  scope.onmessage = (ev) => {
    const start = performance.now();
    const built = buildParts(ev.data.parts);
    const run = takeApartSteps(ev.data.parts, { fits: ev.data.fits, glued: ev.data.glued, alike: alikeOf(built) });
    let said = start;
    for (;;) {
      const next = run.next();
      if (next.done) return scope.postMessage({ answer: next.value, built, sizeMm: assemblySize(ev.data.parts), ms: performance.now() - start });
      if (performance.now() - said < 100) continue;
      said = performance.now();
      scope.postMessage(next.value);
    }
  };
}
