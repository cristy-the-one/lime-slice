/**
 * The parts' crossing check of an animation, one frame at a time. A frame's answer depends on nothing but that frame, so
 * the frames may be checked in any order and on any thread: by `sampleAnimationSteps` where it stands (the window's
 * worker and its sliced fallback), or by the server's threads (mcp/crossing-pool.ts). `CrossingTally` puts the answers
 * together into one warning a pair, the same whichever way they came.
 *
 * It is the mesh pass (`interference`) at a tolerance, by default `MESH_TOLERANCE_MM`: the kernel meshes each face to
 * within that of its surface, so two meshes that overlap less than that deep may be faces that only touch (an arbor
 * turning in a hole of its own size). Overlap deeper than that is a crossing; `model_check {interference, exact}`
 * measures a pose's common volume. Two parts that already overlap at rest (as the plate holds them, before any key),
 * and stand on a frame as they stood at rest to each other, are one warning with `atRest`: the same overlap, not one a
 * frame. Frames where they have moved and still cross are counted as crossings.
 */
import { memberNamesOf } from "./anim-members.ts";
import { solveAssembly, type Assembly } from "./assembly.ts";
import { interference, MESH_TOLERANCE_MM } from "./interference.ts";
import { boundsOf, type Bounds } from "./mesh-place.ts";
import { boxUnder, inversePose, thenPose, type Affine } from "./model-space.ts";
import type { AnimationPart, AnimationWarning } from "./pose-anim.ts";
import { solveSprings, SpringMeshCache, springMeshForLength } from "./pose-springs.ts";

/** Bytes of spring triangles one check keeps while it runs (docs/plan-spring.md §4). */
const SPRING_BYTES = 16 * 1024 * 1024;

/** What a check needs to know once, as data: a function cannot cross to a worker. */
export interface CrossingScene {
  assembly: Assembly;
  /** The members' poses as the plate holds them. */
  poses: ReadonlyMap<string, Affine | undefined>;
  parts: readonly AnimationPart[];
  toleranceMm: number;
  /** Pairs of member handles that are never tested: the caller named them as fits that overlap by design, or the assembly says they are. */
  ignore: readonly (readonly [string, string])[];
}
/** Frame `frame` (0-based) at `time`, its parts at `poses`, each seated spring at its length in `springLengths`. */
export interface CrossingFrame { frame: number; time: number; poses: ReadonlyMap<string, Affine>; springLengths?: ReadonlyMap<string, number> }
/** The pairs that cross on one frame. `pair` and `part` order them as the assembly lists its members. */
export interface FrameCrossings {
  frame: number;
  time: number;
  hits: { pair: number; names: [string, string]; atRest: boolean }[];
  /** Springs whose mesh at a length did not build: left out of that frame's pairs, never read at their print length. */
  unbuilt: { part: number; name: string; length: number }[];
}

/** The check of one scene's frames. It keeps each mesh's box tree and each pair as it last stood, so one check is made and fed many frames. */
export function crossingCheck({ assembly, poses: platePoses, parts, toleranceMm, ignore }: CrossingScene): (frame: CrossingFrame) => FrameCrossings {
  const poseOf = (id: string) => platePoses.get(id);
  const key = (a: string, b: string) => [a, b].sort().join("\u0000");
  const skip = new Set(ignore.map(([a, b]) => key(a, b)));
  const partById = new Map(parts.map((part) => [part.object, part]));
  const names = memberNamesOf(assembly.members, (id) => partById.get(id)?.name);
  // A seated spring and the parts its seats are on touch by construction: its ground end rests on the seat face, and a
  // seat that tilts a little digs that end in, which the lean line says. Such a pair counts as a crossing only deeper
  // than half the wire plus the mesh tolerance: a seat part pushed through the coils, or a bore wall the spring is driven
  // into, still shows (docs/plan-spring.md §4).
  const seatDepth = new Map<string, number>();
  // Which end of which spring a seat part holds: the from seat at z = 0 of the spring's frame, the to seat at its length.
  const seatEnd = new Map<string, "from" | "to">();
  for (const row of assembly.springs ?? []) {
    seatEnd.set(`${row.spring}\u0000${row.from.member}`, "from");
    seatEnd.set(`${row.spring}\u0000${row.to.member}`, "to");
    const wire = partById.get(row.spring)?.spring?.wire;
    if (wire === undefined) continue;
    for (const seat of [row.from.member, row.to.member]) seatDepth.set(key(row.spring, seat), Math.max(toleranceMm, wire / 2 + MESH_TOLERANCE_MM));
  }
  const depthOf = (a: string, b: string) => seatDepth.get(key(a, b)) ?? toleranceMm;
  const boxes = new Map<Float32Array, Bounds>();
  const usable = assembly.members.flatMap((member) => {
    const part = partById.get(member.object);
    if (!part?.positions || part.positions.length < 9 || part.show) return [];
    let box = boxes.get(part.positions);
    if (!box) boxes.set(part.positions, box = boundsOf(part.positions));
    return [{ id: member.object, name: names.get(member.object)!, positions: part.positions, box, spring: part.spring ?? null }];
  });
  type Part = (typeof usable)[number];
  // A seated spring is checked at each frame's length (docs/plan-spring.md §4). Its box is worked out from its numbers
  // (a cylinder of its outside diameter and that length), and its mesh, the cheaper drag mesh, is made only when that box
  // meets another part's, kept in a byte-capped cache.
  const springMeshes = new SpringMeshCache(SPRING_BYTES);
  const springRest = new Map(solveSprings(assembly, poseOf, (id) => partById.get(id)?.spring ?? null).springs.map((row) => [row.spring, row.length] as const));
  const boxAt = (part: Part, length: number | undefined): Bounds => {
    if (!part.spring || length === undefined) return part.box;
    const r = (part.spring.diameter + part.spring.wire) / 2;
    return { min: [-r, -r, 0], max: [r, r, length] };
  };
  /** Each pair as it was last tested. Two parts that ride on one body stand to each other as they did: tested once, however far the body goes. */
  const pairSeen = new Map<number, { relative: Affine; ma: Float32Array; mb: Float32Array; hit: boolean }>();
  // Two relative poses within these are the same: a pair that turns together keeps its pose to rounding.
  const sameRelative = (p: Affine, q: Affine) => p.m.every((v, k) => Math.abs(v - q.m[k]!) <= 1e-9) && p.t.every((v, k) => Math.abs(v - q.t[k]!) <= 1e-6);
  const crosses = (ma: Float32Array, mb: Float32Array, pa: Affine, pb: Affine, depth: number) => {
    const result = interference({ positions: ma, pose: pa }, { positions: mb, pose: pb }, { toleranceMm: depth });
    return result.verdict === "crossing" || !!result.nested;
  };
  let rest: Map<string, Affine> | undefined;
  // Per pair: whether it overlaps at rest (tested the first time the pair crosses on a frame), and its relative pose then.
  const atRest = new Map<number, { hit: boolean; relative?: Affine }>();
  return ({ frame, time, poses, springLengths }) => {
    const hits: FrameCrossings["hits"] = [];
    const unbuilt = new Map<number, FrameCrossings["unbuilt"][number]>();
    const meshAt = (at: number, length: number | undefined): Float32Array | null => {
      const part = usable[at]!;
      if (!part.spring || length === undefined) return part.positions;
      const mesh = springMeshForLength(part.spring, length, springMeshes, true);
      if (!mesh && !unbuilt.has(at)) unbuilt.set(at, { part: at, name: part.name, length });
      return mesh;
    };
    const frameMeshes: (Float32Array | null | undefined)[] = usable.map((part) => (part.spring ? undefined : part.positions));
    const meshOf = (at: number) => (frameMeshes[at] === undefined ? (frameMeshes[at] = meshAt(at, springLengths?.get(usable[at]!.id))) : frameMeshes[at]);
    const frameBoxes = usable.map((part) => {
      const pose = poses.get(part.id);
      return pose ? boxUnder(boxAt(part, springLengths?.get(part.id)), pose) : null;
    });
    for (let i = 0; i < usable.length; i++) for (let j = i + 1; j < usable.length; j++) {
      const ba = frameBoxes[i], bb = frameBoxes[j];
      if (!ba || !bb || ba.min[0] > bb.max[0] || bb.min[0] > ba.max[0]
        || ba.min[1] > bb.max[1] || bb.min[1] > ba.max[1]
        || ba.min[2] > bb.max[2] || bb.min[2] > ba.max[2]) continue;
      const a = usable[i]!, b = usable[j]!, pa = poses.get(a.id)!, pb = poses.get(b.id)!;
      if (skip.size && skip.has(key(a.id, b.id))) continue;
      // A seat part that stays within its end slab of the spring (its box, in the spring's frame, at or beyond that end
      // less the seat depth) can only touch the ground end: the pair is clear without meshing the spring.
      const springSide = a.spring ? a : b.spring ? b : null, seatSide = springSide === a ? b : a;
      const end = springSide ? seatEnd.get(`${springSide.id}\u0000${seatSide.id}`) : undefined;
      const length = springSide ? springLengths?.get(springSide.id) : undefined;
      if (springSide?.spring && length !== undefined) {
        const local = boxUnder(seatSide.box, thenPose(springSide === a ? pb : pa, inversePose(springSide === a ? pa : pb)));
        const depth = depthOf(a.id, b.id);
        if (end && (end === "from" ? local.max[2] <= depth : local.min[2] >= length - depth)) continue;
        // A part whose box, in the spring's frame, stays inside the coils' bore (a valve stem) or wholly outside their
        // outside diameter cannot meet the wire: clear without meshing the spring.
        const { diameter, wire } = springSide.spring;
        const corners = [local.min[0], local.max[0]].flatMap((x) => [local.min[1], local.max[1]].map((y) => Math.hypot(x, y)));
        const nearX = Math.max(local.min[0], 0, -local.max[0]), nearY = Math.max(local.min[1], 0, -local.max[1]);
        if (Math.max(...corners) < (diameter - wire) / 2 - depth || Math.hypot(nearX, nearY) > (diameter + wire) / 2 + depth) continue;
      }
      const ma = meshOf(i), mb = meshOf(j);
      if (!ma || !mb) continue;
      const pair = i * usable.length + j, last = pairSeen.get(pair), relative = thenPose(pb, inversePose(pa));
      let hit: boolean;
      if (last && last.ma === ma && last.mb === mb && sameRelative(last.relative, relative)) hit = last.hit;
      else {
        hit = crosses(ma, mb, pa, pb, depthOf(a.id, b.id));
        pairSeen.set(pair, { relative, ma, mb, hit });
      }
      if (!hit) continue;
      let start = atRest.get(pair);
      if (!start) {
        // At rest a spring stands at its rest length: an overlap there is the plate's own, said once like any other.
        rest ??= solveAssembly(assembly, poseOf).poses;
        const ra = rest.get(a.id), rb = rest.get(b.id);
        const restA = meshAt(i, springRest.get(a.id)), restB = meshAt(j, springRest.get(b.id));
        start = ra && rb && restA && restB && crosses(restA, restB, ra, rb, depthOf(a.id, b.id)) ? { hit: true, relative: thenPose(rb, inversePose(ra)) } : { hit: false };
        atRest.set(pair, start);
      }
      // A pair with a spring keeps its rest overlap only while the spring keeps its rest length too.
      const sameLength = (part: Part) => !part.spring || Math.abs((springLengths?.get(part.id) ?? 0) - (springRest.get(part.id) ?? 0)) < 0.005;
      hits.push({ pair, names: [a.name, b.name], atRest: start.hit && sameLength(a) && sameLength(b) && sameRelative(relative, start.relative!) });
    }
    return { frame, time, hits, unbuilt: [...unbuilt.values()] };
  };
}

/** The frames' answers put together, in whatever order they come. */
export class CrossingTally {
  private readonly pairs = new Map<number, { names: [string, string]; pair: number; rest: number; moving: number; seen: number; first: number; time: number }>();
  private readonly unbuilt = new Map<number, { name: string; length: number; part: number; frame: number }>();

  add({ frame, time, hits, unbuilt }: FrameCrossings): void {
    for (const { pair, names, atRest } of hits) {
      const row = this.pairs.get(pair) ?? { names, pair, rest: 0, moving: 0, seen: frame, first: Infinity, time };
      this.pairs.set(pair, row);
      row.seen = Math.min(row.seen, frame);
      if (atRest) row.rest += 1;
      else {
        row.moving += 1;
        if (frame < row.first) { row.first = frame; row.time = time; }
      }
    }
    for (const row of unbuilt) if (frame < (this.unbuilt.get(row.part)?.frame ?? Infinity)) this.unbuilt.set(row.part, { ...row, frame });
  }

  /** One warning a pair, over `total` frames: overlaps at rest first, then crossings by their first frame. */
  warnings(total: number, toleranceMm: number): AnimationWarning[] {
    const check = `mesh pass: the meshes overlap deeper than ${toleranceMm} mm`;
    const out: AnimationWarning[] = [...this.unbuilt.values()].sort((x, y) => x.frame - y.frame || x.part - y.part)
      .map(({ name, length }) => ({ reason: `${name} is drawn at its print length: its mesh at ${length.toFixed(2)} mm did not build, so its crossings were not checked there.` }));
    const rows = [...this.pairs.values()].sort((x, y) => x.seen - y.seen || x.pair - y.pair);
    for (const { names: [a, b], rest } of rows) if (rest > 0) {
      const kept = rest === total ? "every frame keeps them so" : `${rest} of ${total} frames keep them so`;
      out.push({ reason: `${a} overlaps ${b} at rest, and ${kept} (${check}). Said once: the overlap is the plate's own, not the animation's.`, pair: [a, b], frames: rest, atRest: true });
    }
    for (const { names: [a, b], moving, first, time } of rows.filter((row) => row.moving > 0).sort((x, y) => x.first - y.first)) {
      const timeS = Math.round(time * 1000) / 1000;
      out.push({ reason: `${a} intersects ${b} on ${moving} of ${total} frame${total === 1 ? "" : "s"}, first frame ${first + 1} at ${timeS} s (${check}).`, pair: [a, b], frames: moving, firstFrame: first + 1, timeS });
    }
    return out;
  }
}
