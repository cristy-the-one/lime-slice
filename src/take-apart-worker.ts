/** "Can it go together?" (`take-apart.ts`) off the UI thread: a large assembly takes some seconds. Stopping it ends the worker. */
import { takeApartSteps, type ApartAnswer, type ApartPart } from "./take-apart.ts";

export interface ApartJob {
  parts: ApartPart[];
  /** Pairs meant to be tight. */
  fits: [string, string][];
}
export type ApartReply = { out: number; of: number } | { answer: ApartAnswer; ms: number };

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<ApartJob>) => void) | null;
  postMessage(data: ApartReply): void;
};

if (typeof window === "undefined") {
  scope.onmessage = (ev) => {
    const start = performance.now();
    const run = takeApartSteps(ev.data.parts, { fits: ev.data.fits });
    let said = start;
    for (;;) {
      const next = run.next();
      if (next.done) return scope.postMessage({ answer: next.value, ms: performance.now() - start });
      if (performance.now() - said < 100) continue;
      said = performance.now();
      scope.postMessage(next.value);
    }
  };
}
