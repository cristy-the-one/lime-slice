/**
 * The thin-wall scan behind Measure's callout. It runs when a mesh is replaced, and a later draw only reads the number
 * already held here. A pointer move or a camera move does not call `scanThinWall`. The caller passes the threshold, so
 * this module does not read the app profile.
 */

interface Held {
  minMm: number;
  thin: number | null;
  ready: boolean;
  gen: number;
}

const held = new WeakMap<Float32Array, Held>();

/** Same rule as Check's `defaultThinMm`: twice the nozzle, and 0.4 mm when the nozzle is missing. */
export function wallThresholdMm(nozzleMm: number): number {
  const nozzle = nozzleMm > 0 ? nozzleMm : 0.4;
  return Math.round(nozzle * 2 * 100) / 100;
}

/** The thinnest wall already measured for this mesh, or null when the scan found none or has not finished. */
export function thinMmOf(positions: Float32Array | null | undefined): number | null {
  if (!positions) return null;
  const row = held.get(positions);
  return row?.ready ? row.thin : null;
}

/**
 * Measure `positions` once at `minMm`. The same array and threshold do not scan again. `done` runs after the scan so
 * the view can draw the callout; it is not a pointer or camera callback.
 */
export function scanThinWall(positions: Float32Array, minMm: number, done?: () => void): void {
  const known = held.get(positions);
  if (known && known.minMm === minMm) return;
  const gen = (known?.gen ?? 0) + 1;
  held.set(positions, { minMm, thin: null, ready: false, gen });
  void import("./modeling/thin.ts").then(({ thinWalls }) => {
    const row = held.get(positions);
    if (!row || row.gen !== gen) return;
    const found = thinWalls(positions, minMm);
    let worst: number | null = null;
    for (const region of found.regions) {
      if (worst == null || region.thinnestMm < worst) worst = region.thinnestMm;
    }
    row.thin = worst;
    row.ready = true;
    done?.();
  });
}
