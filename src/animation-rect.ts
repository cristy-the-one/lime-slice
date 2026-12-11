/** Bounding rectangle of changed pixels. Repaint one pixel on holds to preserve frame count and timing. */
export function changedRect(now: Uint8Array, before: Uint8Array | undefined, width: number, height: number, channels: 1 | 3) {
  if (!before) return { x: 0, y: 0, width, height };
  let left = width, right = -1, top = height, bottom = -1;
  const stride = width * channels;
  for (let y = 0; y < height; y++) {
    const start = y * stride;
    let first = start, last = start + stride - 1;
    while (first <= last && now[first] === before[first]) first++;
    if (first > last) continue;
    while (last > first && now[last] === before[last]) last--;
    left = Math.min(left, Math.floor((first - start) / channels));
    right = Math.max(right, Math.floor((last - start) / channels));
    top = Math.min(top, y);
    bottom = y;
  }
  if (right < 0) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
