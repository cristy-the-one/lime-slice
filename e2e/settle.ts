import type { Page } from "@playwright/test";

/**
 * Waits until what a screenshot or a pixel read would show has stopped changing, in place of a fixed
 * `waitForTimeout` before one. The view is settled when every canvas's published camera (`data-camera` in Model
 * and Pose, `data-cam` in Prepare, `data-sketch-camera` while a sketch turns) has stayed the same for `frames`
 * animation frames in a row, and no finite CSS animation or transition is running (an endless spinner does not
 * count). One more frame is then drawn, so the last change is on screen.
 *
 * The wait is bounded by `timeout` and does not fail when it runs out: a view that keeps moving (a camera still
 * damping on a slow runner) is shot as it is, as a fixed wait would have shot it. Assertions never rely on it;
 * they wait on their own condition.
 */
export async function settled(page: Page, { frames = 3, timeout = 5_000 }: { frames?: number; timeout?: number } = {}) {
  await page.evaluate(
    async ({ frames, timeout }) => {
      const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const signature = () =>
        [...document.querySelectorAll("canvas")]
          .map((canvas) => `${canvas.dataset.camera ?? ""}|${canvas.dataset.cam ?? ""}|${canvas.dataset.sketchCamera ?? ""}`)
          .join(";");
      const animating = () =>
        document.getAnimations().some((animation) => {
          if (animation.playState !== "running") return false;
          const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
          return Number.isFinite(end);
        });
      const until = performance.now() + timeout;
      let last = signature();
      let still = 0;
      while (still < frames && performance.now() < until) {
        await frame();
        const now = signature();
        still = now === last && !animating() ? still + 1 : 0;
        last = now;
      }
      await frame();
    },
    { frames, timeout },
  );
}

/**
 * Waits until the Preview's 3D view has stopped drawing. Its canvas publishes no camera, but `view3d` records each
 * frame it draws in `__previewPerf` while `__gl` is set, so five animation frames in a row with no new record mean its
 * glide and redraws are done. Bounded at 10 s and not failing, like {@link settled}, which then waits out CSS motion.
 */
export async function previewStill(page: Page) {
  await page.evaluate(async () => {
    const w = window as unknown as { __gl?: { draws: number; instances: number }; __previewPerf?: unknown[] };
    w.__gl ??= { draws: 0, instances: 0 };
    w.__previewPerf ??= [];
    const frames = w.__previewPerf;
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const until = performance.now() + 10_000;
    let last = frames.length;
    for (let still = 0; still < 5 && performance.now() < until; ) {
      await frame();
      still = frames.length === last ? still + 1 : 0;
      last = frames.length;
    }
  });
  await settled(page);
}
