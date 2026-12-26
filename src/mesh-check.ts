/**
 * Whether a triangle soup closes: each edge, once its corners are welded, used by exactly two triangles. A crack (an
 * edge used once) leaves the slicer guessing at a gap; an edge used by four triangles is where two pieces only touch
 * along a line. `closeCracks` mends the cracks a mesher leaves where two faces sample a shared edge at different points.
 */

export type Vec3 = [number, number, number];

/** Corners closer than this are one point: 1 µm, far under any print, far over float32 noise at a metre. */
export const WELD_MM = 1e-3;

export interface EdgeIssue {
  /** The edge's middle, in the mesh's frame. */
  at: Vec3;
  lengthMm: number;
}

export interface EdgeReport {
  triangles: number;
  /** Triangles whose corners weld into fewer than three points. */
  degenerate: number;
  /** Edges used by one triangle: cracks and holes. */
  open: number;
  /** Edges used by more than two triangles: pieces that touch along a line. */
  nonManifold: number;
  openAt: EdgeIssue[];
  nonManifoldAt: EdgeIssue[];
}

export interface Welded {
  /** Welded points, three numbers each. */
  points: number[];
  /** Three point indexes per kept triangle. */
  tris: number[];
  degenerate: number;
}

/** A grid cell's number: three cell indexes hashed together. Points in one cell are told apart by distance. */
function cellKey(i: number, j: number, k: number): number {
  return (Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791)) | 0;
}

/**
 * Corners within `tol` of each other become one point, whichever side of a grid line they fall: a point is looked for
 * in its own cell, then in the 26 around it.
 */
export function weld(positions: ArrayLike<number>, tol = WELD_MM): Welded {
  // Keep the 27 probes per new point in flat arrays. A link is a point id + 1,
  // leaving zero for an empty chain. Fold high bits for meshes aligned to a grid.
  const corners = Math.floor(positions.length / 3);
  const heads = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(1, corners))));
  const mask = heads.length - 1;
  const bucket = (key: number) => (key ^ (key >>> 16)) & mask;
  const keys = new Int32Array(corners);
  const next = new Uint32Array(corners);
  // A point strictly inside a 32-cell block can only match points in that
  // block. Hash collisions here just cause extra probes, never a false weld.
  const occupied = new Uint8Array(heads.length);
  const boundary = (n: number) => (n & 31) === 0 || (n & 31) === 31;
  const points: number[] = [];
  const tris: number[] = [];
  let degenerate = 0;
  const near = (id: number, x: number, y: number, z: number) =>
    Math.abs(points[id * 3]! - x) <= tol && Math.abs(points[id * 3 + 1]! - y) <= tol && Math.abs(points[id * 3 + 2]! - z) <= tol;
  const lookup = (key: number, x: number, y: number, z: number) => {
    // Chains run newest first. Keep the oldest match to preserve weld order.
    let hit = -1;
    for (let id = heads[bucket(key)]! - 1; id >= 0; id = next[id]! - 1) {
      if (keys[id] === key && near(id, x, y, z)) hit = id;
    }
    return hit;
  };
  const idOf = (x: number, y: number, z: number): number => {
    const i = Math.floor(x / tol);
    const j = Math.floor(y / tol);
    const k = Math.floor(z / tol);
    const key = cellKey(i, j, k);
    const own = lookup(key, x, y, z);
    if (own >= 0) return own;
    const block = bucket(cellKey(i >> 5, j >> 5, k >> 5));
    if (occupied[block] || boundary(i) || boundary(j) || boundary(k)) {
      for (let di = -1; di <= 1; di += 1) {
        for (let dj = -1; dj <= 1; dj += 1) {
          for (let dk = -1; dk <= 1; dk += 1) {
            if (di === 0 && dj === 0 && dk === 0) continue;
            const neighbor = cellKey(i + di, j + dj, k + dk);
            if (!heads[bucket(neighbor)]) continue;
            const hit = lookup(neighbor, x, y, z);
            if (hit >= 0) return hit;
          }
        }
      }
    }
    occupied[block] = 1;
    const id = points.length / 3;
    points.push(x, y, z);
    const slot = bucket(key);
    keys[id] = key;
    next[id] = heads[slot]!;
    heads[slot] = id + 1;
    return id;
  };
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const a = idOf(positions[i]!, positions[i + 1]!, positions[i + 2]!);
    const b = idOf(positions[i + 3]!, positions[i + 4]!, positions[i + 5]!);
    const c = idOf(positions[i + 6]!, positions[i + 7]!, positions[i + 8]!);
    if (a === b || b === c || a === c) {
      degenerate += 1;
      continue;
    }
    tris.push(a, b, c);
  }
  return { points, tris, degenerate };
}

/**
 * Count an undirected edge at its first occurrence in triangle order. This
 * preserves the order of reported issues. Other occurrences stay at zero
 * unless checking every triangle for flaps.
 */
export function edgeCounts(tris: readonly number[], occurrences: "first" | "all" = "first"): Uint32Array {
  const heads = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(1, tris.length))));
  const mask = heads.length - 1;
  const next = new Uint32Array(tris.length);
  const counts = new Uint32Array(tris.length);
  for (let e = 0; e < tris.length; e++) {
    const a = tris[e]!, b = tris[endOf(e)]!;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const hash = Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663);
    const bucket = (hash ^ (hash >>> 16)) & mask;
    let first = heads[bucket]! - 1;
    while (first >= 0) {
      const x = tris[first]!, y = tris[endOf(first)]!;
      if ((x === a && y === b) || (x === b && y === a)) break;
      first = next[first]! - 1;
    }
    if (first < 0) {
      next[e] = heads[bucket]!;
      heads[bucket] = e + 1;
      first = e;
    } else {
      // Only first occurrences belong to a chain. A duplicate can reuse
      // its link to remember the first occurrence for the flap check.
      next[e] = first;
    }
    counts[first]!++;
  }
  if (occurrences === "all") {
    for (let e = 0; e < counts.length; e++) {
      if (!counts[e]) counts[e] = counts[next[e]!]!;
    }
  }
  return counts;
}

function endOf(e: number): number {
  return e % 3 === 2 ? e - 2 : e + 1;
}

/** Open and non-manifold edges of a soup of triangles, nine numbers each. `limit` caps the places listed. */
export function edgeReport(positions: ArrayLike<number>, limit = 8): EdgeReport {
  const welded = weld(positions);
  const counts = edgeCounts(welded.tris);
  const report: EdgeReport = { triangles: Math.floor(positions.length / 9), degenerate: welded.degenerate, open: 0, nonManifold: 0, openAt: [], nonManifoldAt: [] };
  const issue = (e: number): EdgeIssue => {
    const a = welded.tris[e]!;
    const b = welded.tris[endOf(e)]!;
    const p = welded.points;
    const at: Vec3 = [0, 1, 2].map((k) => Math.round(((p[a * 3 + k]! + p[b * 3 + k]!) / 2) * 100) / 100) as Vec3;
    const lengthMm = Math.round(Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!) * 1000) / 1000;
    return { at, lengthMm };
  };
  for (let e = 0; e < counts.length; e++) {
    const count = counts[e]!;
    if (count === 1) {
      report.open += 1;
      if (report.openAt.length < limit) report.openAt.push(issue(e));
    } else if (count > 2) {
      report.nonManifold += 1;
      if (report.nonManifoldAt.length < limit) report.nonManifoldAt.push(issue(e));
    }
  }
  return report;
}

/** Every edge used by more than two triangles, as its two welded ends: six numbers an edge, in the soup's frame. */
export function nonManifoldSegments(positions: ArrayLike<number>): Float64Array {
  const welded = weld(positions);
  const p = welded.points;
  const out: number[] = [];
  const counts = edgeCounts(welded.tris);
  for (let e = 0; e < counts.length; e++) {
    if (counts[e]! <= 2) continue;
    const x = welded.tris[e]!, y = welded.tris[endOf(e)]!;
    const a = Math.min(x, y), b = Math.max(x, y);
    out.push(p[a * 3]!, p[a * 3 + 1]!, p[a * 3 + 2]!, p[b * 3]!, p[b * 3 + 1]!, p[b * 3 + 2]!);
  }
  return Float64Array.from(out);
}

/** The splits a round of `closeCracks` makes at most: far more than cracks need, for each open corner and besides. */
const SPLITS_PER_CORNER = 16;
const SPLITS_FREE = 50_000;

/**
 * Cracks mended: where one triangle's open edge runs past corners of the faces beside it (within `tolMm` of the
 * edge), that triangle is split at those corners, so both sides of the seam share the same points. Points move by at
 * most `tolMm`. Returns the soup with degenerate triangles dropped, welded corners snapped together, and cracks split.
 *
 * Along a crack a corner lies on an edge or two. Where a surface is folded on itself thousands of open edges lie on one
 * line, each over the corners of all the others, and splitting them all grows with the square of their number (found
 * 2026-12-26: a thickened sheet ended in "Invalid array length"). Such a round is left undone, so the mesh comes back
 * with its open edges and the check that follows names them.
 */
export function closeCracks(positions: ArrayLike<number>, tolMm = 0.05): Float32Array {
  const welded = weld(positions);
  const { points } = welded;
  let tris = welded.tris;
  for (let round = 0; round < 4; round += 1) {
    const counts = edgeCounts(tris);
    const openVerts = new Set<number>();
    for (let e = 0; e < counts.length; e++) {
      if (counts[e] !== 1) continue;
      openVerts.add(Math.min(tris[e]!, tris[endOf(e)]!));
      openVerts.add(Math.max(tris[e]!, tris[endOf(e)]!));
    }
    if (openVerts.size === 0) {
      // A mesh that already closes, with nothing degenerate, comes back as it was.
      if (round === 0 && welded.degenerate === 0) return Float32Array.from(positions);
      break;
    }
    // Open corners by grid cell, so each open edge looks only at corners near it.
    const cell = Math.max(tolMm * 4, 0.5);
    const grid = new Map<string, number[]>();
    for (const v of openVerts) {
      const key = `${Math.floor(points[v * 3]! / cell)},${Math.floor(points[v * 3 + 1]! / cell)},${Math.floor(points[v * 3 + 2]! / cell)}`;
      const row = grid.get(key);
      if (row) row.push(v);
      else grid.set(key, [v]);
    }
    const onEdge = (a: number, b: number): number[] => {
      const ax = points[a * 3]!, ay = points[a * 3 + 1]!, az = points[a * 3 + 2]!;
      const dx = points[b * 3]! - ax, dy = points[b * 3 + 1]! - ay, dz = points[b * 3 + 2]! - az;
      const len2 = dx * dx + dy * dy + dz * dz;
      if (len2 < 1e-12) return [];
      const lo = [Math.min(ax, ax + dx) - tolMm, Math.min(ay, ay + dy) - tolMm, Math.min(az, az + dz) - tolMm];
      const hi = [Math.max(ax, ax + dx) + tolMm, Math.max(ay, ay + dy) + tolMm, Math.max(az, az + dz) + tolMm];
      const found: { v: number; t: number }[] = [];
      for (let i = Math.floor(lo[0]! / cell); i <= Math.floor(hi[0]! / cell); i += 1) {
        for (let j = Math.floor(lo[1]! / cell); j <= Math.floor(hi[1]! / cell); j += 1) {
          for (let k = Math.floor(lo[2]! / cell); k <= Math.floor(hi[2]! / cell); k += 1) {
            for (const v of grid.get(`${i},${j},${k}`) ?? []) {
              if (v === a || v === b) continue;
              const px = points[v * 3]! - ax, py = points[v * 3 + 1]! - ay, pz = points[v * 3 + 2]! - az;
              const t = (px * dx + py * dy + pz * dz) / len2;
              if (t <= 1e-6 || t >= 1 - 1e-6) continue;
              const ex = px - t * dx, ey = py - t * dy, ez = pz - t * dz;
              if (ex * ex + ey * ey + ez * ez <= tolMm * tolMm) found.push({ v, t });
            }
          }
        }
      }
      return found.sort((x, y) => x.t - y.t).map((row) => row.v);
    };
    const next: number[] = [];
    let copied = 0, splits = 0;
    const most = SPLITS_FREE + SPLITS_PER_CORNER * openVerts.size;
    for (let e = 0; e < counts.length && splits <= most; e++) {
      if (counts[e] !== 1) continue;
      const a = tris[e]!, b = tris[endOf(e)]!, c = tris[endOf(endOf(e))]!;
      const between = onEdge(a, b);
      if (between.length === 0) continue;
      splits += between.length;
      const start = e - e % 3;
      while (copied < start) next.push(tris[copied++]!);
      // A fan from the opposite corner over a, the corners between, and b keeps the triangle's winding.
      const chain = [a, ...between, b];
      for (let i = 0; i + 1 < chain.length; i += 1) next.push(chain[i]!, chain[i + 1]!, c);
      // Only the first successful split per triangle is applied in each round.
      copied = start + 3;
      e = copied - 1;
    }
    if (!copied || splits > most) break;
    while (copied < tris.length) next.push(tris[copied++]!);
    tris = next;
  }
  const out = new Float32Array(tris.length * 3);
  for (let i = 0; i < tris.length; i += 1) {
    out[i * 3] = points[tris[i]! * 3]!;
    out[i * 3 + 1] = points[tris[i]! * 3 + 1]!;
    out[i * 3 + 2] = points[tris[i]! * 3 + 2]!;
  }
  return out;
}
