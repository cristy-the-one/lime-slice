/**
 * Disconnected triangle shells. Vertices within `WELD_MM` are the same point,
 * so a shell whose STL repeats its corners stays one piece. Shells that do not
 * touch stay separate. Nothing here moves a shell onto the bed.
 */

/** Coincident corners in an STL are rarely the same float. A micron welds them. */
export const WELD_MM = 0.001;

export interface ShellGroups {
  count: number;
  /** Triangle indexes, largest shell first. */
  groups: number[][];
}

interface Analysis {
  count: number;
  groups: number[][] | null;
}

const cached = new WeakMap<Float32Array, Analysis>();

function quant(value: number): number {
  return Math.round(value / WELD_MM);
}

// The previous string keys grouped +0 with -0, and NaN with NaN.
function same(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function analyze(pos: Float32Array): Analysis {
  const hit = cached.get(pos);
  if (hit) return hit;
  const count = Math.floor(pos.length / 9);
  const groups = count < 2 ? null : components(pos, count);
  const next: Analysis = { count: groups?.length ?? (count > 0 ? 1 : 0), groups: groups && groups.length >= 2 ? groups : null };
  cached.set(pos, next);
  return next;
}

function components(pos: Float32Array, tris: number): number[][] | null {
  const parent = new Int32Array(tris);
  for (let i = 0; i < tris; i++) parent[i] = i;
  const find = (index: number) => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== root) {
      const next = parent[index]!;
      parent[index] = root;
      index = next;
    }
    return root;
  };
  let remaining = tris;
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent[rb] = ra;
      remaining--;
    }
  };
  // One chain of representative corners per bucket. Store corner + 1 so zero means
  // empty. Recheck all three quantized coordinates, even when the 32-bit hash agrees.
  const heads = new Uint32Array(tris);
  const next = new Uint32Array(3 * tris);
  for (let tri = 0; tri < tris; tri++) {
    const base = tri * 9;
    for (let corner = 0; corner < 3; corner++) {
      const at = base + corner * 3;
      const x = quant(pos[at]!), y = quant(pos[at + 1]!), z = quant(pos[at + 2]!);
      const hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
      const bucket = ((hash ^ (hash >>> 16)) >>> 0) % tris;
      let link = heads[bucket]!;
      while (link) {
        const prev = (link - 1) * 3;
        if (same(x, quant(pos[prev]!)) && same(y, quant(pos[prev + 1]!)) && same(z, quant(pos[prev + 2]!))) {
          union(Math.floor(prev / 9), tri);
          if (remaining === 1) return null;
          break;
        }
        link = next[link - 1]!;
      }
      if (!link) {
        next[at / 3] = heads[bucket]!;
        heads[bucket] = at / 3 + 1;
      }
    }
  }
  const buckets = new Map<number, number[]>();
  for (let tri = 0; tri < tris; tri++) {
    const root = find(tri);
    const list = buckets.get(root);
    if (list) list.push(tri);
    else buckets.set(root, [tri]);
  }
  return [...buckets.values()].sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

/** How many shells this mesh has. One solid is 1. An empty mesh is 0. */
export function shellCount(pos: Float32Array): number {
  return analyze(pos).count;
}

/** Triangle groups when the mesh is more than one shell. Otherwise null. */
export function shellGroups(pos: Float32Array): ShellGroups | null {
  const found = analyze(pos);
  if (!found.groups) return null;
  return { count: found.count, groups: found.groups };
}

/** Copy `groups` out of `pos`. `pos` and the group source must be the same triangle order. */
export function takeGroups(pos: Float32Array, groups: readonly number[][]): Float32Array[] {
  return groups.map((tris) => {
    const out = new Float32Array(tris.length * 9);
    let write = 0;
    for (const tri of tris) {
      const at = tri * 9;
      out[write] = pos[at]!;
      out[write + 1] = pos[at + 1]!;
      out[write + 2] = pos[at + 2]!;
      out[write + 3] = pos[at + 3]!;
      out[write + 4] = pos[at + 4]!;
      out[write + 5] = pos[at + 5]!;
      out[write + 6] = pos[at + 6]!;
      out[write + 7] = pos[at + 7]!;
      out[write + 8] = pos[at + 8]!;
      write += 9;
    }
    return out;
  });
}

/** STEP assemblies only. The button is the way an STL splits; this is the extra offer. */
export function assemblyNotice(fileName: string, shells: number): { message: string; label: string } | null {
  if (shells < 2 || !/\.(step|stp)$/i.test(fileName)) return null;
  return {
    message: `Imported assembly with ${shells} solids.`,
    label: `Split into ${shells} objects`,
  };
}
