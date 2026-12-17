/** How far `framePart` sits the camera. A short canvas may only increase this. */
export const FRAME_FACTOR = 2.4;

/** Pixels the framed solid keeps clear of the canvas edges, all told on each axis (half a side). */
const FRAME_MARGIN_PX = 24;

const OFFSET = { x: 0.85, y: 0.62, z: 0.9 };
const OFFSET_LEN = Math.hypot(OFFSET.x, OFFSET.y, OFFSET.z);

/**
 * Multiplier on the solid's largest side. Stays at {@link FRAME_FACTOR} when that distance already fits the canvas.
 * Never gets closer. The widget sits on the part, so no strip of the canvas is kept for it.
 */
export function frameFactor(spanMm: number, fovDeg: number, viewport: { width: number; height: number }): number {
  const span = Math.max(spanMm, 28);
  const height = Math.max(1, viewport.height);
  const width = Math.max(1, viewport.width);
  if (!(fovDeg > 0) || !Number.isFinite(span)) return FRAME_FACTOR;
  const cam = FRAME_FACTOR * span * OFFSET_LEN;
  const worldPerPx = (2 * Math.tan((fovDeg * Math.PI) / 360) * cam) / height;
  const px = worldPerPx > 0 ? span / worldPerPx : 0;
  const usableW = Math.max(32, width - FRAME_MARGIN_PX);
  const usableH = Math.max(32, height - FRAME_MARGIN_PX);
  const limit = Math.min(usableW, usableH);
  if (!(px > limit)) return FRAME_FACTOR;
  return FRAME_FACTOR * (px / limit);
}
