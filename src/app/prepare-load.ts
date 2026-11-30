/**
 * Prepare's view, loaded off the first chunk. Calls made before it exists are kept, in order, and run once it does.
 * The shape this assumes (every member a void function, apart from two queries) is checked in `viewer.ts`.
 */

export interface PrepareLoad<V extends object> {
  /** The chunk. A rejection is a failed import. */
  load(): Promise<unknown>;
  /**
   * Builds the view from the loaded module. Runs in the load's success path, so a throw here (WebGL refused) is
   * caught there rather than becoming an unhandled rejection.
   */
  create(loaded: unknown): V;
  /** One toast for a failed import or a failed create. Later calls then do nothing. */
  reportLoad(err: unknown): void;
  /** A toast for one replayed call, or for the final step. The calls after it still run. */
  reportCall(err: unknown): void;
  /** Always runs after a view was created, including when a replayed call threw. */
  finish(view: V): void;
  /** The value a call has before the view exists, and after a failed load. */
  valueBeforeReady(prop: string): unknown;
}

export function attachPrepare<V extends object>(spec: PrepareLoad<V>): V {
  let real: V | null = null;
  let failed = false;
  const queue: (() => void)[] = [];

  function call(prop: string, args: unknown[]): unknown {
    const fn = (real as Record<string, unknown> | null)?.[prop];
    if (typeof fn !== "function") return undefined;
    return (fn as (...a: unknown[]) => unknown).apply(real, args);
  }

  function giveUp(err: unknown): void {
    if (failed) return;
    failed = true;
    queue.length = 0;
    spec.reportLoad(err);
  }

  const proxy = new Proxy({} as V, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      return (...args: unknown[]) => {
        if (failed) return spec.valueBeforeReady(prop);
        if (real) return call(prop, args);
        queue.push(() => {
          call(prop, args);
        });
        return spec.valueBeforeReady(prop);
      };
    },
  });

  // The success callback owns create and the replay. A throw in either used to reject this promise with nobody
  // listening, and `splice` had already dropped every call after the one that threw.
  void spec.load().then(
    (loaded) => {
      let view: V;
      try {
        view = spec.create(loaded);
      } catch (err) {
        giveUp(err);
        return;
      }
      real = view;
      const pending = queue.splice(0);
      for (const job of pending) {
        try {
          job();
        } catch (err) {
          spec.reportCall(err);
        }
      }
      try {
        spec.finish(view);
      } catch (err) {
        spec.reportCall(err);
      }
    },
    (err: unknown) => {
      giveUp(err);
    },
  );

  return proxy;
}
