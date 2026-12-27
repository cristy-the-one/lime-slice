import type { PoseCameraState } from "../pose-view.ts";

/** Scale both axes together so the overlaid image still lines up with Pose. */
export function frameSize(width: number, height: number, refine: boolean) {
  if (!width || !height) return { width: 0, height: 0 };
  // The backend clamps each axis to at least 64 pixels.
  const scale = Math.min(Math.max(refine ? 0.95 : 0.5, 64 / Math.min(width, height)), 1600 / width, 1000 / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** One request in flight per scene. A newer camera replaces any queued work, including a stale refinement. */
export function raytraceFrames(
  render: (camera: PoseCameraState, refine: boolean) => Promise<void>,
  failed: (error: unknown) => void,
) {
  let busy = false;
  let stopped = false;
  let pending: { camera: PoseCameraState; refine: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function request(camera: PoseCameraState, refine: boolean) {
    if (stopped) return;
    pending = { camera, refine };
    if (busy) return;
    busy = true;
    try {
      while (pending) {
        const next = pending;
        pending = undefined;
        await render(next.camera, next.refine);
      }
    } catch (error) {
      if (!stopped) failed(error);
    } finally {
      busy = false;
    }
  }

  return {
    update(camera: PoseCameraState) {
      clearTimeout(timer);
      void request(camera, false);
      timer = setTimeout(() => void request(camera, true), 160);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      pending = undefined;
    },
  };
}
