/**
 * The replay of calls queued while Prepare's view loads. A throw in one call must not drop the ones after it.
 */
import { attachPrepare } from "./prepare-load.ts";

let failed = 0;

function eq<T>(name: string, actual: T, expected: T): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  failed += 1;
  console.error(`FAIL ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

interface View {
  boom(): void;
  after(): void;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void } {
  let resolve: (value: T) => void = () => {};
  let reject: (err: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const calls: string[] = [];
const gate = deferred<unknown>();
const view = attachPrepare<View>({
  load: () => gate.promise,
  create: () => ({
    boom() {
      calls.push("boom");
      throw new Error("refused");
    },
    after() {
      calls.push("after");
    },
  }),
  reportLoad: () => calls.push("load"),
  reportCall: () => calls.push("reported"),
  finish: () => calls.push("finish"),
  valueBeforeReady: () => undefined,
});

view.boom();
view.after();
gate.resolve({});

await gate.promise;
await Promise.resolve();

eq("a throw does not stop the calls after it, and the final step still runs", calls, ["boom", "reported", "after", "finish"]);

const lost: string[] = [];
const broken = deferred<unknown>();
const dead = attachPrepare<View>({
  load: () => broken.promise,
  create: () => {
    throw new Error("webgl");
  },
  reportLoad: (err) => lost.push(`load:${err instanceof Error ? err.message : String(err)}`),
  reportCall: () => lost.push("call"),
  finish: () => lost.push("finish"),
  valueBeforeReady: (prop) => (prop === "pointMeasureOn" || prop === "cancelStrip" ? false : undefined),
});
dead.boom();
broken.resolve({});
await broken.promise;
await Promise.resolve();
for (let i = 0; i < 20; i += 1) dead.after();
eq("a failed create toasts once, skips the final step, and later calls do nothing", lost, ["load:webgl"]);
eq("after a failed create, the two queries still say no", [dead.boom(), (dead as unknown as { pointMeasureOn(): boolean; cancelStrip(): boolean }).pointMeasureOn(), (dead as unknown as { cancelStrip(): boolean }).cancelStrip()], [undefined, false, false]);

if (failed) {
  console.error(`prepare-load: ${failed} failed`);
  process.exit(1);
}
console.log("prepare-load: a thrown replay leaves the calls after it");
