/**
 * Assemblies in the app (docs/plan-assemblies.md, M5): the session's assemblies against the plate, a hand move that
 * carries a root's members or re-seats a member, Link and Ungroup from Pose, Lay out from the object list, and the
 * assembly view, which draws every object at its pose in model space on Prepare's viewport.
 */
import { assemblyOf, attached, freshAssemblyId, isBearingTree, movedTo, readAssemblies, samePose, solveAssembly, type Assembly } from "../assembly.ts";
import { modelTrees } from "./model-trees.ts";
import type { Bounds } from "../mesh-place.ts";
import type { PairResult } from "../interference.ts";
import type { ContextPart } from "../model-context.ts";
import { movedPose, posedBounds, thenPose, type Affine } from "../model-space.ts";
import { meshToModel, modelPoseOf, withModelPose } from "../plate.ts";
import { markProjectDirty } from "../project-dirty.ts";
import type { SpringParams } from "../model-spring.ts";
import { fx } from "./fx.ts";
import { refreshObjectList } from "./settings.ts";
import { session, state } from "./state.ts";

/**
 * The session's assemblies against the objects on the plate: a removed member is dropped, its children re-seated (D10).
 * Read, not stored: a project still loading its meshes, or an Undo of the removal, finds the assemblies whole.
 */
export function liveAssemblies(): Assembly[] {
  if (session.assemblies.length === 0) return session.assemblies;
  return readAssemblies(session.assemblies, state.plate.objects, (id) => {
    const obj = state.plate.objects.find((item) => item.id === id);
    if (!obj) return false;
    if (!obj.modelTree) return false;
    const tree = modelTrees.get(obj.modelTree);
    return tree ? isBearingTree(tree) : true;
  });
}

export function assemblyOfObject(id: string): Assembly | undefined {
  return assemblyOf(liveAssemblies(), id);
}

function poseOf(id: string): Affine | undefined {
  const obj = state.plate.objects.find((item) => item.id === id);
  return obj ? modelPoseOf(obj) : undefined;
}

/**
 * `id` was put at `pose` by hand. Its root carries the assembly (D9); a member's offset becomes the one that keeps it
 * there. Writes the other members' poses and says whether any moved. With seated springs in the assembly (the Move tool,
 * the rail's nudge, Model's Position Reset), the move goes through their stop first (docs/plan-spring.md §3): a seated spring is
 * not moved by hand, and a move that would close one past its stop is held there. The part is then put where the move
 * was allowed to take it, and `takeSpringLine` gives the sentence.
 */
export function followAssemblyMove(id: string, pose: Affine): boolean {
  const live = liveAssemblies();
  const assembly = assemblyOf(live, id);
  if (!assembly) return false;
  let moved: { assembly: Assembly; poses: Map<string, Affine> };
  const member = assembly.members.find((row) => row.object === id);
  if (assembly.springs?.length && member && member.parent !== null) {
    const solver = springSolver();
    // Where the part stood: its parent's pose and its own offset, which the caller has not changed yet.
    const from = solveAssembly(assembly, poseOf).poses.get(id) ?? pose;
    if (!solver) {
      springLine = "Seated springs are still loading: move it again in a moment.";
      state.plate = withModelPose(state.plate, id, from);
      return false;
    }
    const gated = solver.gateHandMove(assembly, id, from, pose);
    if ("reason" in gated) {
      springLine = gated.reason;
      state.plate = withModelPose(state.plate, id, from);
      return false;
    }
    springLine = gated.line ?? null;
    state.plate = withModelPose(state.plate, id, gated.pose);
    moved = { assembly: gated.assembly, poses: solver.posesWith(gated.assembly, id, gated.pose) };
  } else {
    moved = movedTo(assembly, id, pose, poseOf);
    if (assembly.springs?.length) {
      // A root carries the whole assembly: its seats move together, and its springs with them.
      const solver = springSolver();
      if (solver) moved = { assembly: solver.solveSeated(moved.assembly), poses: moved.poses };
    }
  }
  session.assemblies = live.map((row) => (row === assembly ? moved.assembly : row));
  let changed = false;
  for (const [object, next] of moved.poses) {
    const now = poseOf(object);
    if (object === id || !now || samePose(now, next)) continue;
    state.plate = withModelPose(state.plate, object, next);
    changed = true;
  }
  return changed;
}

/** Seat `child` on `parent` where it stands. Null when done, else the reason it was refused. */
export function attachTo(child: string, parent: string): string | null {
  const name = state.plate.objects.find((obj) => obj.id === parent)?.name ?? "Assembly";
  const live = liveAssemblies();
  // A seated spring follows its seats: it is not linked onto another part (docs/plan-spring.md §3). The sentence is
  // springKeySentence's "link" one; before the solver's chunk loads it is written here, word for word, so the first chunk
  // does not carry the spring solver.
  const childHome = assemblyOf(live, child);
  const childSeat = childHome?.springs?.find((row) => row.spring === child);
  if (childHome && childSeat) {
    const solver = springSolver();
    return solver ? solver.keySentence(childHome, childSeat) : `${state.plate.objects.find((obj) => obj.id === child)?.name ?? child} follows its seats: remove its seats before you link it.`;
  }
  // Nor is a part linked onto a seated spring: refused, its seats kept, as over MCP (decided 2026-12-02).
  const parentHome = assemblyOf(live, parent);
  const parentSeat = parentHome?.springs?.find((row) => row.spring === parent);
  if (parentHome && parentSeat) {
    const solver = springSolver();
    return solver ? solver.keySentence(parentHome, parentSeat, "child") : `${name} follows its seats: remove its seats before you link a part to it.`;
  }
  const next = attached(live, child, parent, poseOf, name.replace(/\.[a-z0-9]+$/i, ""));
  if ("reason" in next) return next.reason;
  session.assemblies = next;
  return null;
}

/** The line the last hand move or Link left about a seated spring (stopped, refused, seats dropped). Read once. */
let springLine: string | null = null;
export function takeSpringLine(): string | null {
  const line = springLine;
  springLine = null;
  return line;
}

/**
 * --- Assemblies M8 (D7). Parts that already sit assembled (a split to print's pieces, a STEP file's solids) become one
 * assembly with `root` as its root, each where it stands: in `root`'s assembly if it has one, else a new one named
 * `name`. A member's typed Model numbers are read in its own frame (D2). Call it inside the edit that made the parts.
 */
export function groupAsBuilt(root: string, ids: readonly string[], name: string) {
  let next = liveAssemblies();
  const joined = new Set<string>();
  for (const id of ids) {
    if (id === root) continue;
    const made = attached(next, id, root, poseOf, name);
    if ("reason" in made) continue;
    next = made;
    joined.add(id);
  }
  session.assemblies = next;
  if (joined.size > 0) state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (joined.has(obj.id) ? { ...obj, frame: "part" as const } : obj)) };
}

/**
 * --- docs/plan-plugin-recipes.md, section 6. The assemblies a plugin run built of the parts it just put on the plate:
 * each added (its id renewed when the project has it), and solved, its poses written as Pose writes them. Call it
 * inside the edit that added the parts, so one Undo takes both back. Returns the assemblies as added.
 */
export function addBuiltAssemblies(built: readonly Assembly[]): Assembly[] {
  const added: Assembly[] = [];
  for (const row of built) {
    const taken = [...session.assemblies, ...added];
    const next = taken.some((other) => other.id === row.id) ? { ...row, id: freshAssemblyId(taken) } : row;
    added.push(next);
  }
  session.assemblies = [...session.assemblies, ...added];
  for (const assembly of added) writeSolvedPoses(assembly);
  return added;
}

/**
 * --- Section 6.4. A rebuilt run's assemblies in place of the old (`rerunSet`): the project's list is `next`, and every
 * assembly that holds one of `parts` is solved from its root where it stands, its poses written as Pose writes them.
 * Call it inside the edit that swapped the parts.
 */
export function replaceRunAssemblies(next: readonly Assembly[], parts: readonly string[]): void {
  session.assemblies = [...next];
  for (const assembly of liveAssemblies()) if (assembly.members.some((member) => parts.includes(member.object))) writeSolvedPoses(assembly);
}

/** Every member of `assembly` at its solved pose in model space; identity drops the key. */
function writeSolvedPoses(assembly: Assembly): void {
  for (const [object, pose] of solveAssembly(assembly, poseOf).poses) {
    const now = poseOf(object);
    if (now && !samePose(now, pose)) state.plate = withModelPose(state.plate, object, pose);
  }
}

/** The assembly is gone; its parts keep the poses they have. */
export function ungroup(id: string) {
  session.assemblies = liveAssemblies().filter((row) => row.id !== id);
}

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

/**
 * The mesh pass and the exact verdict, loaded on the first assembly that has two parts (it is ~10 kB the rest of the
 * app never runs). Until it is here no pair is checked; when it lands the list and the tint are drawn again.
 */
let engine: typeof import("../interference.ts") | null = null;
let engineLoading = false;
function loadEngine() {
  if (engine || engineLoading) return;
  engineLoading = true;
  void import("../interference.ts").then((module) => {
    engine = module;
    syncAssemblyView();
    refreshObjectList();
  });
}

const clashCache = new Map<string, PairResult>();
// Reuse the full list between redraws. Pair results remain useful after a rename or an exact measurement.
let clashList: { signature: string; rows: Clash[] } | undefined;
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

/**
 * A part drawn and checked with another mesh at another pose: a seated spring at the length its seats give it
 * (docs/plan-spring.md §4). `spring` is its numbers and that length, for the kernel's exact check.
 */
export interface MeshOverride {
  positions: Float32Array;
  pose: Affine;
  spring?: { params: SpringParams; length: number };
  /** The spring's mesh at its length did not build (or its solver is still loading): drawn as it is, never judged. */
  failed?: true;
}

/**
 * The seated springs' solver (src/app/spring-solver.ts), in a chunk of its own. Pose hands it over when it loads; before
 * that, a project with a seated spring loads it here on first need, and the clash list and the object list are read
 * again once it is in. Until then a seated spring is left out of the clash list rather than read at its print length.
 */
let solverModule: typeof import("./spring-solver.ts") | null = null;
let solverLoading = false;
export function setSpringSolver(module: typeof import("./spring-solver.ts")): void {
  solverModule = module;
}
function springSolver(): typeof import("./spring-solver.ts") | null {
  if (solverModule || solverLoading) return solverModule;
  if (!session.assemblies.some((row) => row.springs?.length)) return null;
  solverLoading = true;
  void import("./spring-solver.ts").then((module) => {
    solverModule = module;
    syncAssemblyView();
    refreshObjectList();
  }).catch(() => { solverLoading = false; });
  return null;
}
/**
 * The lines for seated springs a parameter change closed past their stop (MCP's `assemblyErrors` sentence), read where
 * the parts stand now; it loads the solver's chunk when it is not in yet. Empty without a seated spring.
 */
export async function springParamLines(): Promise<string[]> {
  if (!session.assemblies.some((row) => row.springs?.length)) return [];
  solverModule ??= await import("./spring-solver.ts");
  return solverModule.paramStopLines(liveAssemblies());
}

/** The seated springs at their lengths where they stand, or null while the solver loads (springs are then left out). */
function currentOverrides(): ReadonlyMap<string, MeshOverride> | undefined {
  const assemblies = liveAssemblies();
  if (!assemblies.some((row) => row.springs?.length)) return undefined;
  const solver = springSolver();
  if (solver) return solver.springOverrides(assemblies).overrides;
  // Not loaded yet: each seated spring is left out (marked failed) rather than read at its print length.
  const out = new Map<string, MeshOverride>();
  for (const row of assemblies) for (const seat of row.springs ?? []) out.set(seat.spring, { positions: new Float32Array(0), pose: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, failed: true });
  return out;
}

/**
 * --- Assemblies M6 (D5). The mesh pass for every pair of parts in one assembly, at their poses in model space. Pairs in
 * different assemblies, or in none, are not checked. Each answer is kept until a mesh or a pose of the pair changes. A
 * seated spring is its mesh at its solved length, wherever the list is read (Pose, the object list, Measure).
 */
export function assemblyClashes(overrides: ReadonlyMap<string, MeshOverride> | undefined = currentOverrides(), assemblies = liveAssemblies()): Clash[] {
  if (!engine) {
    if (assemblies.some((assembly) => assembly.members.length > 1)) loadEngine();
    return [];
  }
  const out: Clash[] = [];
  const objects = new Map(state.plate.objects.map((obj) => [obj.id, obj]));
  // Evict oldest entries rather than wiping the whole cache on large assemblies (>32 parts = >512 pairs).
  if (clashCache.size > 8192) {
    let drop = clashCache.size - 4096;
    for (const k of clashCache.keys()) {
      clashCache.delete(k);
      if (--drop <= 0) break;
    }
  }
  const groups = assemblies.map((assembly) =>
    assembly.members.flatMap((row) => {
      const obj = objects.get(row.object);
      if (!obj) return [];
      const over = overrides?.get(row.object);
      // A spring whose mesh at its length is not to hand is left out of the verdicts rather than read at print length.
      if (over?.failed) return [];
      const positions = over?.positions ?? obj.sourcePos;
      if (positions.length < 9) return [];
      const pose = over?.pose ?? meshToModel(obj);
      const sig = `${arrayId(positions)}|${pose.m.join(",")}|${pose.t.join(",")}`;
      return [{ obj, positions, pose, sig }];
    }),
  );
  const signature = JSON.stringify(groups.map((group) => group.map(({ obj, sig }) => [obj.id, obj.name, sig])));
  if (clashList?.signature === signature) return clashList.rows;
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
  clashList = { signature, rows: out };
  return out;
}

/**
 * --- Assemblies M7 (D5, on request). The kernel's common volume for every clash not yet measured, one at a time, then
 * the list and the tint again. A pair whose meshes or poses changed since is measured afresh next time.
 */
export async function measureClashes(volume: (a: string, b: string, springs: ReadonlyMap<string, MeshOverride>) => Promise<number | string>) {
  if (measured.size > 512) {
    measured.clear();
    clashList = undefined;
  }
  const overrides = currentOverrides() ?? new Map<string, MeshOverride>();
  for (const clash of assemblyClashes(overrides)) {
    if (measured.has(clash.key)) continue;
    measured.set(clash.key, await volume(clash.a, clash.b, overrides));
    clashList = undefined;
  }
  syncAssemblyView();
  refreshObjectList();
}

/** View state: Prepare draws the assembled poses instead of the print layout. Not saved, not in the undo stack. */
export const assemblyView = { on: false };

/**
 * Prepare shows only the print layout (D5). Pose is the assembly view, so the old view chip is not built.
 * Callers still refresh Pose from here.
 */
export function syncAssemblyView() {
  assemblyView.on = false;
  document.querySelector("#assemblyViewChip")?.remove();
  fx.prepare?.setAssembled?.(null, state.plate.selectedId, new Set());
  fx.syncPose?.();
}

/** --- In the assembly view a move nudge moves the selected part in model space, carrying what sits on it. */
export function nudgeAssembled(axis: "x" | "y" | "z", mm: number): boolean {
  const obj = state.plate.objects.find((item) => item.id === state.plate.selectedId);
  if (!obj) return false;
  const delta: [number, number, number] = [axis === "x" ? mm : 0, axis === "y" ? mm : 0, axis === "z" ? mm : 0];
  const pose = movedPose(modelPoseOf(obj), delta);
  state.plate = withModelPose(state.plate, obj.id, pose);
  followAssemblyMove(obj.id, pose);
  markProjectDirty();
  syncAssemblyView();
  refreshObjectList();
  return true;
}

/**
 * Every plate object at its pose in model space, moved as one onto the bed: centred on it in X and Y, standing on it.
 * `bounds` is the whole set's box in that frame, for framing the camera.
 */
export function assembledParts(bedX: number, bedY: number, fixedShift?: Affine, overrides?: ReadonlyMap<string, MeshOverride>): { parts: ContextPart[]; bounds: Bounds | null; shift?: Affine } {
  const placed = state.plate.objects.flatMap((obj) => {
    const over = overrides?.get(obj.id);
    const positions = over?.positions && over.positions.length >= 9 ? over.positions : obj.sourcePos;
    return positions.length >= 9 ? [{ obj, positions, pose: over?.pose ?? meshToModel(obj) }] : [];
  });
  let box: Bounds | null = null;
  for (const { positions, pose } of placed) {
    const one = posedBounds(positions, pose);
    if (!one) continue;
    box = box
      ? { min: [Math.min(box.min[0], one.min[0]), Math.min(box.min[1], one.min[1]), Math.min(box.min[2], one.min[2])], max: [Math.max(box.max[0], one.max[0]), Math.max(box.max[1], one.max[1]), Math.max(box.max[2], one.max[2])] }
      : one;
  }
  if (!box) return { parts: [], bounds: null };
  const shift: Affine = fixedShift ?? { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [bedX / 2 - (box.min[0] + box.max[0]) / 2, bedY / 2 - (box.min[1] + box.max[1]) / 2, -box.min[2]] };
  const parts = placed.map(({ obj, positions, pose }) => ({ id: obj.id, name: obj.name, positions, matrix: thenPose(pose, shift) }));
  const bounds: Bounds = { min: [box.min[0] + shift.t[0], box.min[1] + shift.t[1], box.min[2] + shift.t[2]], max: [box.max[0] + shift.t[0], box.max[1] + shift.t[1], box.max[2] + shift.t[2]] };
  return { parts, bounds, shift };
}
