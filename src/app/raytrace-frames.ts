import type { PoseCameraState } from "../pose-view.ts";

/** Scale both axes together so the overlaid image still lines up with Pose. */
export function frameSize(width: number, height: number, scale: number) {
  if (!width || !height) return { width: 0, height: 0 };
  // The backend clamps each axis to at least 64 pixels.
  const fits = Math.min(Math.max(scale, 64 / Math.min(width, height)), 1600 / width, 1000 / height);
  return { width: Math.round(width * fits), height: Math.round(height * fits) };
}

/**
 * One frame: coarse while the camera moves; at rest `samples` more, the first of them starting the picture. A `quiet`
 * one only adds its samples: cleaning a picture can take longer than they do.
 */
export interface FramePass { moving: boolean; start: boolean; samples: number; quiet: boolean }

/** How long the camera stands before the picture at rest begins, ms. */
const SETTLED_MS = 90;
/** How long a lot of samples may take, so that a camera that moves again is followed soon. */
const LOT_MS = 160;

/**
 * How much of each side the moving picture traces, from how long the renderer took for the last ones. It changes only
 * when three frames running agree: a new size makes OptiX start over, and its first frame is slow for that alone.
 */
export function framePacer() {
  let scale = 0.5;
  let votes = 0;
  return {
    get scale() { return scale; },
    took(ms: number) {
      const vote = ms > 30 ? -1 : ms < 15 ? 1 : 0;
      votes = vote !== 0 && Math.sign(votes) === -vote ? vote : vote === 0 ? 0 : votes + vote;
      if (Math.abs(votes) < 3) return;
      scale = Math.min(0.5, Math.max(0.15, scale * (votes < 0 ? 0.8 : 1.25)));
      votes = 0;
    },
  };
}

/**
 * One request in flight a scene. A camera that moved is followed at once by a coarse frame; once it stands, samples add
 * up in quick lots, and the picture is shown at 1, 2, 4, 8 of them and so on to `goal`. `render` says how long it took.
 */
export function raytraceFrames(
  render: (camera: PoseCameraState, pass: FramePass) => Promise<number>,
  failed: (error: unknown) => void,
  goal: () => number,
) {
  let busy = false;
  let stopped = false;
  let camera: PoseCameraState | undefined;
  let followed: PoseCameraState | undefined;
  let movedAt = 0;
  let taken = 0;
  let lot = 1;
  let wake: (() => void) | undefined;

  async function run() {
    if (busy) return;
    busy = true;
    try {
      while (!stopped && camera) {
        const now = camera;
        if (now !== followed) {
          followed = now;
          [taken, lot] = [0, 1];
          await render(now, { moving: true, start: true, samples: 1, quiet: false });
          continue;
        }
        const wait = movedAt + SETTLED_MS - performance.now();
        if (wait > 0) {
          await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, wait); });
          continue;
        }
        if (taken >= goal()) break;
        // The next picture comes at twice the samples of the last.
        const shown = Math.min(goal(), taken === 0 ? 1 : 2 ** Math.floor(Math.log2(taken) + 1));
        const samples = Math.min(lot, shown - taken);
        const ms = await render(now, { moving: false, start: taken === 0, samples, quiet: taken + samples < shown });
        if (now !== camera) continue;
        taken += samples;
        lot = Math.max(1, Math.min(samples * 2, Math.floor((samples * LOT_MS) / Math.max(ms, 1))));
      }
    } catch (error) {
      if (!stopped) failed(error);
    } finally {
      busy = false;
    }
  }

  return {
    update(next: PoseCameraState) {
      camera = next;
      movedAt = performance.now();
      wake?.();
      void run();
    },
    stop() {
      stopped = true;
      wake?.();
    },
  };
}
