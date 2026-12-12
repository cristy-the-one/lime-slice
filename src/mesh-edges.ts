/**
 * The segments three.js `EdgesGeometry` draws for a non-indexed triangle soup, in the same order:
 * an edge whose two faces bend more than `thresholdDeg`, or that has one face only.
 * Vertices join at 1e-4 mm as there. Integer tables replace its string keys, which took 1.2 s on a 475k-triangle mesh.
 */
export function sharpEdges(positions: Float32Array, thresholdDeg: number): Float32Array {
  const thresholdDot = Math.cos((Math.PI / 180) * thresholdDeg);
  const verts = Math.floor(positions.length / 9) * 3;
  const ids = vertexIds(positions, verts);

  // Bucket both directions at the less busy endpoint, so a fan of triangles
  // around a hub is spread across the rim. Each link is the original corner
  // index: endpoints and face normals need no copies in an edge hash table.
  const degree = new Int32Array(verts);
  for (let i = 0; i < verts; i++) degree[ids[i]!] += 1;
  const heads = new Int32Array(verts).fill(-1);
  const next = new Int32Array(verts);
  const live = new Uint8Array(verts);
  const normals = new Float64Array(verts);

  const out = new Float32Array(verts * 6);
  let n = 0;
  const push = (v: number) => {
    out[n++] = positions[v * 3]!;
    out[n++] = positions[v * 3 + 1]!;
    out[n++] = positions[v * 3 + 2]!;
  };

  for (let t = 0; t < verts; t += 3) {
    const a = ids[t]!;
    const b = ids[t + 1]!;
    const c = ids[t + 2]!;
    if (a === b || b === c || c === a) continue;
    const [nx, ny, nz] = faceNormal(positions, t);
    normals[t] = nx;
    normals[t + 1] = ny;
    normals[t + 2] = nz;
    for (let j = 0; j < 3; j++) {
      const v0 = t + j;
      const v1 = t + ((j + 1) % 3);
      const from = ids[v0]!;
      const to = ids[v1]!;
      const balance = degree[from]! - degree[to]!;
      let bucket = balance === 0 ? Math.min(from, to) : balance < 0 ? from : to;
      // If both ends are hubs, spread their links instead of scanning a long list.
      if (degree[bucket]! > 32) {
        const hash = Math.imul(Math.min(from, to), 0x9e3779b1) ^ Math.imul(Math.max(from, to), 0x85ebca6b);
        bucket = (hash >>> 0) % verts;
      }
      // On non-manifold input a consumed edge still blocks a duplicate,
      // but a live reverse must win even if we saw that duplicate first.
      let seen = false;
      for (let k = heads[bucket]!; k !== -1; k = next[k]!) {
        const start = ids[k]!;
        const end = ids[nextCorner(k)]!;
        if (start === from && end === to) seen = true;
        if (start !== to || end !== from || !live[k]) continue;
        const face = k - k % 3;
        if (nx * normals[face]! + ny * normals[face + 1]! + nz * normals[face + 2]! <= thresholdDot) {
          push(v0);
          push(v1);
        }
        live[k] = 0;
        seen = true;
        break;
      }
      if (seen) continue;
      next[v0] = heads[bucket]!;
      heads[bucket] = v0;
      live[v0] = 1;
    }
  }
  // Open edges follow creases in original insertion order.
  for (let v0 = 0; v0 < verts; v0++) {
    if (!live[v0]) continue;
    push(v0);
    push(nextCorner(v0));
  }
  return out.slice(0, n);
}

function nextCorner(i: number) {
  return i % 3 === 2 ? i - 2 : i + 1;
}

/** One id per position after rounding each coordinate to 1e-4. */
export function vertexIds(positions: Float32Array, verts: number): Int32Array {
  const keys = new Int32Array(verts * 3);
  for (let i = 0; i < verts * 3; i++) keys[i] = Math.round(positions[i]! * 1e4);
  const size = tableSize(verts);
  const mask = size - 1;
  const owner = new Int32Array(size).fill(-1);
  const ids = new Int32Array(verts);
  for (let v = 0; v < verts; v++) {
    const x = keys[v * 3]!;
    const y = keys[v * 3 + 1]!;
    const z = keys[v * 3 + 2]!;
    let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (;;) {
      const o = owner[slot]!;
      if (o === -1) {
        owner[slot] = v;
        ids[v] = v;
        break;
      }
      if (keys[o * 3] === x && keys[o * 3 + 1] === y && keys[o * 3 + 2] === z) {
        ids[v] = o;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return ids;
}

/** three.js `Triangle.getNormal`: (c − b) × (a − b), unit length, or zero for a sliver. */
export function faceNormal(p: Float32Array, t: number): [number, number, number] {
  const ax = p[t * 3]!, ay = p[t * 3 + 1]!, az = p[t * 3 + 2]!;
  const bx = p[t * 3 + 3]!, by = p[t * 3 + 4]!, bz = p[t * 3 + 5]!;
  const cx = p[t * 3 + 6]!, cy = p[t * 3 + 7]!, cz = p[t * 3 + 8]!;
  const ux = cx - bx, uy = cy - by, uz = cz - bz;
  const vx = ax - bx, vy = ay - by, vz = az - bz;
  const x = uy * vz - uz * vy;
  const y = uz * vx - ux * vz;
  const z = ux * vy - uy * vx;
  const lengthSq = x * x + y * y + z * z;
  if (lengthSq <= 0) return [0, 0, 0];
  const inv = 1 / Math.sqrt(lengthSq);
  return [x * inv, y * inv, z * inv];
}

export function tableSize(entries: number): number {
  let size = 16;
  while (size < entries * 2) size *= 2;
  return size;
}
