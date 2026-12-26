/** Pose's resting mesh check. Loaded with Pose. MCP checks its own session independently. */
import type { Assembly } from "../assembly.ts";
import * as engine from "../interference.ts";
import { posedBounds } from "../model-space.ts";
import { forShow } from "../part-material.ts";
import { meshToModel } from "../plate.ts";
import type { MeshOverride } from "./assemblies.ts";
import { state } from "./state.ts";
import { loadModel } from "./workspaces.ts";

export interface Clash {
  a: string;
  b: string;
  /** "crossing", or a part wholly inside the other. */
  kind: "crossing" | "nested";
  line: string;
  /** The pair's cache key: its meshes and poses. */
  key: string;
  /** M7: the kernel's common volume, once measured; or why it could not be. */
  volumeMm3?: number;
  unmeasured?: string;
}

/** --- Assemblies M7. The exact pass's answers, by the same key as the mesh pass's: a volume, or why not. */
const measured = new Map<string, number | string>();

const clashCache = new Map<string, engine.PairResult>();
const arrayIds = new WeakMap<Float32Array, number>();
let nextArrayId = 1;
const arrayId = (positions: Float32Array) => {
  let id = arrayIds.get(positions);
  if (id === undefined) {
    id = nextArrayId++;
    arrayIds.set(positions, id);
  }
  return id;
};

export interface ClashReport {
  signature: string;
  rows: Clash[];
  overrides: ReadonlyMap<string, MeshOverride>;
  refresh?: boolean;
}

/**
 * What a check of the assembled pose reads: each assembly's parts, their meshes and where they stand, and a signature that
 * changes with any of it, a name included. Parts for show are not among them: they are in nobody's way.
 */
export function checkedParts(assemblies: readonly Assembly[], overrides: ReadonlyMap<string, MeshOverride>) {
  const objects = new Map(state.plate.objects.map((obj) => [obj.id, obj]));
  const groups = assemblies.map((assembly) =>
    assembly.members.flatMap((row) => {
      const obj = objects.get(row.object);
      if (!obj || forShow(obj)) return [];
      const over = overrides.get(row.object);
      // A spring whose mesh at its length is not to hand is left out of the verdicts rather than read at print length.
      if (over?.failed) return [];
      const positions = over?.positions ?? obj.sourcePos;
      if (positions.length < 9) return [];
      const pose = over?.pose ?? meshToModel(obj);
      const sig = `${arrayId(positions)}|${pose.m.join(",")}|${pose.t.join(",")}`;
      return [{ obj, positions, pose, sig }];
    }),
  );
  return { groups, signature: JSON.stringify(groups.map((group) => group.map(({ obj, sig }) => [obj.id, obj.name, sig]))) };
}

/**
 * A manual check remains valid across redraws until membership, meshes or poses change.
 * Without a request, never run the pair loop for a new pose. An unchecked pose is distinct
 * from a checked pose with zero crossings.
 */
export function assemblyClashes(
  assemblies: Assembly[], overrides: ReadonlyMap<string, MeshOverride>, last: ClashReport | undefined, run: boolean,
): ClashReport | undefined {
  if (!run && !last) return undefined;
  const out: Clash[] = [];
  const { groups, signature } = checkedParts(assemblies, overrides);
  if (last?.signature !== signature && !run) return undefined;
  if (last?.signature === signature && !last.refresh) return last;
  // Evict oldest entries rather than wiping the whole cache on large assemblies (>32 parts = >512 pairs).
  if (clashCache.size > 8192) {
    let drop = clashCache.size - 4096;
    for (const k of clashCache.keys()) {
      clashCache.delete(k);
      if (--drop <= 0) break;
    }
  }
  const tol = engine.MESH_TOLERANCE_MM;
  for (const group of groups) {
    if (group.length < 2) continue;
    const members = group.map((member) => ({ ...member, bounds: posedBounds(member.positions, member.pose) }));
    for (let i = 0; i < members.length; i += 1) {
      const a = members[i]!;
      const ab = a.bounds;
      for (let j = i + 1; j < members.length; j += 1) {
        const b = members[j]!;
        const bb = b.bounds;
        // Broad-phase AABB rejection: skip disjoint pairs without hashing, caching, or running triangle interference.
        if (
          ab && bb && (
            ab.max[0] + tol < bb.min[0] || bb.max[0] + tol < ab.min[0] ||
            ab.max[1] + tol < bb.min[1] || bb.max[1] + tol < ab.min[1] ||
            ab.max[2] + tol < bb.min[2] || bb.max[2] + tol < ab.min[2]
          )
        ) {
          continue;
        }
        const key = `${a.sig}||${b.sig}`;
        let result = clashCache.get(key);
        if (!result) {
          // At the kernel's mesh chord, as model_check {interference} and pose_animate read the same pair: faces that
          // touch in the solids (an axle in a hole of its size) overlap up to that much in their meshes.
          result = engine.interference({ positions: a.positions, pose: a.pose }, { positions: b.positions, pose: b.pose }, { toleranceMm: tol });
          clashCache.set(key, result);
        }
        if (result.verdict !== "crossing" && !result.nested) continue;
        const exact = measured.get(key);
        // The kernel's answer wins over the mesh's: a sliver under D11's threshold is a touch, so no clash.
        if (typeof exact === "number" && engine.exactVerdict(exact, [engine.meshVolume(a.positions), engine.meshVolume(b.positions)]) === "touch") continue;
        const volume = typeof exact === "number" ? `: ${exact.toFixed(1)} mm³` : "";
        const kind = result.verdict === "crossing" ? "crossing" : "nested";
        const line = kind === "crossing" ? `${a.obj.name} crosses ${b.obj.name}${volume}` : `${a.obj.name} and ${b.obj.name}: one sits inside the other${volume}`;
        out.push({ a: a.obj.id, b: b.obj.id, kind, key, line, ...(typeof exact === "number" ? { volumeMm3: exact } : {}), ...(typeof exact === "string" ? { unmeasured: exact } : {}) });
      }
    }
  }
  return { signature, rows: out, overrides };
}

/** Measure only on request, with the seated springs from the checked pose. */
export async function measureClashes(checked: ClashReport, active: () => boolean) {
  const model = await loadModel();
  if (measured.size > 512) measured.clear();
  for (const row of checked.rows) {
    if (!active()) break;
    if (measured.has(row.key)) continue;
    const volume = await model.commonVolume(row.a, row.b, undefined, checked.overrides);
    measured.set(row.key, volume);
  }
  checked.refresh = true;
}
