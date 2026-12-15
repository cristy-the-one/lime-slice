/** Measure's features, built ahead so the first hover finds them held. */
import { warmFeatures } from "../measure-feature";
import type { ViewCtx } from "./ctx";

export function installMeasureWarm(ctx: ViewCtx): void {
  ctx.warmMeasure = warmMeasure;

  let warmTimer = 0;

  /**
   * The features a Measure point reads are a pass over every vertex of each object: a few hundred milliseconds for a
   * part of 170 000 triangles. While Measure is open they are built a moment after the objects change, one object to a
   * task, so the first hover finds them held.
   */
  function warmMeasure() {
    window.clearTimeout(warmTimer);
    if (!ctx.measureOpen) return;
    warmTimer = window.setTimeout(() => {
      if (!ctx.measureOpen) return;
      const jobs: (() => void)[] = [];
      if (ctx.solid && ctx.solid.positions.length >= 9) {
        const own = ctx.solid;
        jobs.push(() => warmFeatures(own.positions, own.edges.filter((edge) => !own.seams?.includes(edge.id)).map((edge) => edge.points)));
      }
      for (const part of ctx.contextList) {
        if (part.self) continue;
        jobs.push(() => warmFeatures(part.positions));
      }
      const next = () => {
        jobs.shift()?.();
        if (jobs.length > 0) warmTimer = window.setTimeout(next, 0);
      };
      next();
    }, 700);
  }
}
