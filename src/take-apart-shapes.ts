/** Small closed meshes for the tests of "Can it go together?": unit, MCP and browser build the same ones. */

export type P = [number, number, number];
const quad = (a: P, b: P, c: P, d: P) => [...a, ...b, ...c, ...a, ...c, ...d];
/** A solid turned about Z from `[radius, z]` points, anticlockwise seen with radius to the right and Z up. */
export function turned(points: [number, number][], sides = 48): Float32Array {
  const at = (r: number, z: number, k: number): P => [r * Math.cos((2 * Math.PI * k) / sides), r * Math.sin((2 * Math.PI * k) / sides), z];
  const out: number[] = [];
  points.forEach(([r0, z0], i) => {
    const [r1, z1] = points[(i + 1) % points.length]!;
    for (let k = 0; k < sides; k += 1) {
      const a = at(r0, z0, k), b = at(r0, z0, k + 1), c = at(r1, z1, k + 1), d = at(r1, z1, k);
      if (r0 > 0) out.push(...a, ...b, ...c);
      if (r1 > 0) out.push(...a, ...c, ...d);
    }
  });
  return new Float32Array(out);
}
export const rod = (r: number, z0: number, z1: number) => turned([[0, z0], [r, z0], [r, z1], [0, z1]]);
export const tube = (inner: number, outer: number, z0: number, z1: number) => turned([[inner, z0], [outer, z0], [outer, z1], [inner, z1]]);
export function box(lo: P, hi: P): Float32Array {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
  return new Float32Array([
    ...quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]), ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
    ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]), ...quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]),
    ...quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]), ...quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
  ]);
}
export const joined = (...soups: Float32Array[]) => new Float32Array(soups.flatMap((soup) => [...soup]));

/** A mesh as a binary STL file. */
export function stl(positions: Float32Array): Uint8Array {
  const count = positions.length / 9, out = new DataView(new ArrayBuffer(84 + count * 50));
  out.setUint32(80, count, true);
  for (let t = 0; t < count; t += 1) for (let k = 0; k < 9; k += 1) out.setFloat32(84 + t * 50 + 12 + k * 4, positions[t * 9 + k]!, true);
  return new Uint8Array(out.buffer);
}

/** A ring closed round a dumbbell, the two on a stand: the stand comes off, the other two never part. The ring has 9 mm of play each way. */
export const LOCKED_RING = {
  Stand: box([-15, -15, 0], [15, 15, 20]),
  Dumbbell: turned([[0, 20], [8, 20], [8, 28], [3, 28], [3, 52], [8, 52], [8, 60], [0, 60]]),
  Ring: tube(4, 9, 37, 43),
};
/** The same with a plain post for the dumbbell: all three come apart. */
export const LOOSE_RING = { ...LOCKED_RING, Dumbbell: rod(3, 20, 60) };
