/**
 * Seated springs in the window (docs/plan-spring.md §3, §4), in a chunk of their own: each spring at the length its
 * seats give it, for the view, the clash list and the object list, and the stop on a hand move of a part (the Move tool,
 * the rail's nudge, Model's Position Reset). `src/app/assemblies.ts` loads this when a project has a seated spring and Pose has
 * not loaded it yet, so the first chunk does not carry the spring solver, and a project opened from disk is checked at
 * its springs' lengths before Pose is ever opened.
 */
import { movedTo, solveAssembly, type Assembly } from "../assembly.ts";
import { type Affine } from "../model-space.ts";
import type { SpringParams } from "../model-spring.ts";
import type { Vec3 } from "../model-tree.ts";
import { modelPoseOf } from "../plate.ts";
import { springMove, type SpringMoveContext } from "../pose-spring-moves.ts";
import { solveSprings, springKeySentence, springMeshForLength, SpringMeshCache, springParamsOfTree, springSeatsStopLines, type SolvedSpring } from "../pose-springs.ts";
import type { MeshOverride } from "./assemblies.ts";
import { modelTrees } from "./model-trees.ts";
import { state } from "./state.ts";

/** A part's spring numbers from its Model history, or null when it is not a spring. */
export function springOf(id: string): SpringParams | null {
  const obj = state.plate.objects.find((item) => item.id === id);
  const tree = obj?.modelTree ? modelTrees.get(obj.modelTree) : undefined;
  return springParamsOfTree(tree);
}
function poseOf(id: string): Affine | undefined {
  const obj = state.plate.objects.find((item) => item.id === id);
  return obj ? modelPoseOf(obj) : undefined;
}
function names(id: string): string {
  return state.plate.objects.find((obj) => obj.id === id)?.name ?? id;
}
export const springCtx = (): SpringMoveContext => ({ poseOf, springOf, names });

/**
 * Per-length spring meshes the window keeps, capped by bytes (docs/plan-spring.md §4): about 0.42 MB for a ten-coil
 * spring, 4 MB for a hundred, so a drag or a playback holds at most this much however many lengths it passes.
 */
const meshes = new SpringMeshCache(24 * 1024 * 1024);

/** "Valve spring is drawn at its print length: its mesh at 13.27 mm did not build." */
export function meshFailedLine(id: string, length: number): string {
  return `${names(id)} is drawn at its print length: its mesh at ${length.toFixed(2)} mm did not build.`;
}

/**
 * Each seated spring where it stands: its mesh at its solved length (`coarse`, the cheaper mesh, while a drag or a
 * playback is on) and its model pose. A spring whose mesh does not build keeps its own mesh for the view, is marked
 * `failed` so no clash verdict reads it, and gives one line.
 */
export function springOverrides(assemblies: readonly Assembly[], coarse = false): {
  overrides: Map<string, MeshOverride>;
  solvedById: Map<string, SolvedSpring>;
  keep: Set<Float32Array>;
  failed: string[];
} {
  const overrides = new Map<string, MeshOverride>();
  const solvedById = new Map<string, SolvedSpring>();
  const keep = new Set<Float32Array>();
  const failed: string[] = [];
  for (const assembly of assemblies) {
    if (!assembly.springs?.length) continue;
    for (const row of solveSprings(assembly, poseOf, springOf).springs) {
      const params = springOf(row.spring);
      if (!params) continue;
      solvedById.set(row.spring, row);
      const positions = springMeshForLength(params, row.length, meshes, coarse);
      if (!positions) {
        const own = state.plate.objects.find((obj) => obj.id === row.spring)?.sourcePos;
        if (own && own.length >= 9) overrides.set(row.spring, { positions: own, pose: row.worldPose, failed: true });
        failed.push(meshFailedLine(row.spring, row.length));
        continue;
      }
      overrides.set(row.spring, { positions, pose: row.worldPose, spring: { params, length: row.length } });
      keep.add(positions);
    }
  }
  return { overrides, solvedById, keep, failed };
}

/** The lines for springs a parameter change closed past their stop, where the parts stand now: MCP's assemblyErrors. */
export function paramStopLines(assemblies: readonly Assembly[]): string[] {
  return springSeatsStopLines(assemblies, poseOf, springOf, names);
}

/** A seated spring's mesh at `length`, for a frame being drawn. Null when the mesher cannot build it. */
export function springMeshAt(id: string, length: number, coarse = false): Float32Array | null {
  const params = springOf(id);
  return params ? springMeshForLength(params, length, meshes, coarse) : null;
}

/** The assembly with its seated springs solved, as a hand move leaves it. */
export function solveSeated(assembly: Assembly): Assembly {
  return assembly.springs?.length ? solveSprings(assembly, poseOf, springOf).assembly : assembly;
}

/**
 * A hand move of `id` to `pose` (the Move tool and its fields, the rail's nudge, Model's Position Reset) through the seated
 * springs' stop, the same as a drag in Pose: a seated spring itself follows its seats and is not moved; a move that
 * would close a spring past its stop is bisected back along the move. A move that also turns the part cannot be shared
 * out along the way, so it stays where it was. `from` is where the part stood.
 */
export function gateHandMove(assembly: Assembly, id: string, from: Affine, pose: Affine): { pose: Affine; assembly: Assembly; line?: string } | { reason: string } {
  const ctx = springCtx();
  const seat = assembly.springs?.find((row) => row.spring === id);
  if (seat) return { reason: springKeySentence(assembly, seat, ctx.names, ctx.poseOf, "move") };
  const turns = pose.m.some((v, k) => Math.abs(v - from.m[k]!) > 1e-12);
  const at = (t: number): Affine | null => (t >= 1 ? pose : t <= 0 ? from : turns ? null : { m: [...from.m] as Affine["m"], t: [0, 1, 2].map((k) => from.t[k]! + (pose.t[k]! - from.t[k]!) * t) as Vec3 });
  const gated = springMove(assembly, (t) => { const there = at(t); return there ? movedTo(assembly, id, there, ctx.poseOf).assembly : null; }, id, ctx);
  if ("reason" in gated) return gated;
  const kept = gated.fraction !== undefined && gated.fraction < 1 ? at(gated.fraction) ?? from : pose;
  const line = [gated.stopped, ...gated.lines].filter(Boolean).join(" ");
  return { pose: kept, assembly: gated.assembly, ...(line ? { line } : {}) };
}

/**
 * "Valve spring follows its seats: remove its seats before you link it." for a seated spring someone tried to link, or,
 * with `child`, "…: remove its seats before you link a part to it." for one someone tried to link a part onto.
 */
export function keySentence(assembly: Assembly, seat: NonNullable<Assembly["springs"]>[number], context: "link" | "child" = "link"): string {
  return springKeySentence(assembly, seat, names, poseOf, context);
}

/** The poses of `assembly` with `id` standing at `pose`. */
export function posesWith(assembly: Assembly, id: string, pose: Affine): Map<string, Affine> {
  return solveAssembly(assembly, (one) => (one === id ? pose : poseOf(one))).poses;
}
