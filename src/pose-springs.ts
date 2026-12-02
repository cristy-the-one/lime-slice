/**
 * Seated compression springs in Pose (docs/plan-spring.md §3, §6, §8, §9).
 *
 * A spring part stands between two points (`from.at` on `from.member` and `to.at` on `to.member`).
 * After the assembly tree, couplings, and loops are solved, each spring's pose is placed at `from.at`
 * pointing along `to - from` with its twist carried by the smallest rotation from its seated axis.
 * At or below solid height it stops the move by bisection; past free length it stays free and reports the gap.
 */

import {
  assemblyOf,
  drives,
  jointAt,
  memberFields,
  solveAssembly,
  withMember,
  withSprings,
  type Assembly,
  type Member,
  type PoseOf,
  type SpringSeats,
} from "./assembly.ts";
import { trainTurn, type TrainOptions, type Turned } from "./gear-train.ts";
import { loopFollowerIds } from "./pose-loops.ts";
import {
  applyPose,
  IDENTITY_POSE,
  inversePose,
  thenPose,
  turnDir,
  type Affine,
} from "./model-space.ts";
import {
  resolveSpring,
  springCoilGap,
  springForce,
  springMesh,
  springMinClearLength,
  springMinLength,
  springStopLength,
  springPitch,
  springRate,
  springSolidHeight,
  type SpringParams,
} from "./model-spring.ts";
import { pathTo, type ModelTree, type Vec3 } from "./model-tree.ts";
import type { ContactAsk } from "./contact.ts";
import { MESH_TOLERANCE_MM } from "./interference.ts";

export type SpringSpecOf = (objectId: string) => SpringParams | null;

export interface SolvedSpring {
  id: string;
  spring: string;
  from: string;
  to: string;
  /** Raw model-space distance |to - from|, mm. */
  seatDistance: number;
  /** Solved spring length (capped at freeLength; never stretched), mm. */
  length: number;
  freeLength: number;
  solidHeight: number;
  /**
   * Where the spring stops a move: its solid height, or the length where its tilted active coils first touch when that
   * is longer (`springStopLength`), so the per-length mesh never pokes through its seats (docs/plan-spring.md §3).
   */
  stopLength: number;
  minLength: number;
  pitch: number;
  coilGap: number;
  /** Travel remaining above minimum working length, mm: 0 at or below it (`belowMin` then says so), never negative. */
  travelLeft: number;
  force: number;
  rate: number;
  rateFrom: "steel" | "typed";
  /** Positive gap to `to` seat when `seatDistance > freeLength`, else 0. */
  freeGap: number;
  /** True when `seatDistance` is at or below solid height. */
  solid: boolean;
  /** True when `length` is below minimum working length. */
  belowMin: boolean;
  /** Spring's pose in `from.member`'s part frame. */
  localPose: Affine;
  /** Spring's pose in model space. */
  worldPose: Affine;
  /** The `to` seat less the `from` seat in model space: how far a move carried one seat relative to the other. */
  seatVector: Vec3;
}

export interface SpringSolveResult {
  assembly: Assembly;
  springs: SolvedSpring[];
  /** First spring whose seats came closer than its stop (`seatDistance < stopLength - 1e-4`). */
  blocked?: SolvedSpring;
  /** Spring ids whose seats were dropped because the part is no longer a spring. */
  dropped?: string[];
}

const SOLID_EPS = 1e-4;

/**
 * The length where a seated spring stops a move: its solid height, or the length where its tilted active coils touch
 * (`springMinClearLength`) when that is longer, which it is for every helix by a little (0.004 mm on the plan's valve
 * spring, more for a squat spring of many coils). Below it the per-length mesh could only be drawn taller than its seats.
 */
export { springStopLength };

/**
 * Where a spring stops, in words, without its name: "is solid at 9.00 mm" when the stop and the solid height read the
 * same to 0.01 mm, else "'s coils touch at 100.30 mm, before its solid height 98.00 mm" (docs/plan-spring.md §3).
 */
export function springStopWords(solved: Pick<SolvedSpring, "stopLength" | "solidHeight">): string {
  const stop = solved.stopLength.toFixed(2), solid = solved.solidHeight.toFixed(2);
  return stop === solid ? ` is solid at ${solid} mm` : `'s coils touch at ${stop} mm, before its solid height ${solid} mm`;
}

/** "Valve spring is solid at 9.00 mm", the first half of every stop sentence. */
export function springSolidWords(solved: Pick<SolvedSpring, "spring" | "stopLength" | "solidHeight">, names: (id: string) => string): string {
  return `${names(solved.spring)}${springStopWords(solved)}`;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

/** Deterministic unit vector orthogonal to unit vector `axis`. */
function orthoX(axis: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return norm3(cross3(ref, axis));
}

/** Rotate unit vector `v` by the smallest rotation taking unit vector `from` to unit vector `to`. */
function rotateShortestArc(v: Vec3, from: Vec3, to: Vec3): Vec3 {
  const c = dot3(from, to);
  if (c > 1 - 1e-12) return v;
  if (c < -1 + 1e-12) {
    // 180° flip about an axis orthogonal to `from` (keeps `v` orthogonal to `to`).
    const perp = orthoX(from);
    const d = dot3(v, perp);
    return norm3([2 * d * perp[0] - v[0], 2 * d * perp[1] - v[1], 2 * d * perp[2] - v[2]]);
  }
  const k = cross3(from, to);
  // Rodrigues formula with sin(theta)*axis = k and cos(theta) = c:
  // v' = v*c + (k x v) + k * ((k . v) / (1 + c))
  const kv = cross3(k, v);
  const s = dot3(k, v) / (1 + c);
  return norm3([
    v[0] * c + kv[0] + k[0] * s,
    v[1] * c + kv[1] + k[1] * s,
    v[2] * c + kv[2] + k[2] * s,
  ]);
}

function basisMatrix(x: Vec3, y: Vec3, z: Vec3): Affine["m"] {
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

/** Extract resolved spring parameters from a part's Model history tree, or null if it is not a spring. */
export function springParamsOfTree(tree: ModelTree | null | undefined): SpringParams | null {
  if (!tree) return null;
  // Walk the current branch from root to current: an edited spring root is a `kind === "root"` op.
  const chain = pathTo(tree, tree.current);
  let spec: Record<string, unknown> | null = null;
  if (tree.root.kind === "primitive" && tree.root.solid.primitive === "part" && tree.root.solid.partKind === "spring") {
    spec = tree.root.solid as unknown as Record<string, unknown>;
  }
  for (const id of chain) {
    const op = tree.nodes.get(id)?.op;
    if (op?.kind === "root") {
      spec = op.primitive === "part" && op.partKind === "spring" ? (op as unknown as Record<string, unknown>) : null;
    }
  }
  if (!spec) return null;
  const resolved = resolveSpring({
    wire: typeof spec.wire === "number" ? spec.wire : undefined,
    diameter: typeof spec.diameter === "number" ? spec.diameter : undefined,
    coils: typeof spec.coils === "number" ? spec.coils : undefined,
    ends: typeof spec.ends === "string" ? spec.ends : undefined,
    hand: typeof spec.hand === "string" ? spec.hand : undefined,
    freeLength: typeof spec.freeLength === "number" ? spec.freeLength : undefined,
    printLength: spec.printLength === "free" || typeof spec.printLength === "number" ? spec.printLength : undefined,
    rate: typeof spec.rate === "number" ? spec.rate : undefined,
  });
  return "reason" in resolved ? null : resolved.params;
}

/**
 * How many Model steps a spring part has after its spring root on its current branch (a cut, a fillet). Pose draws and
 * exports a seated spring from its numbers alone, so these are what an assembly export leaves out (plan section 5).
 */
export function springLaterSteps(tree: ModelTree | null | undefined): number {
  if (!tree) return 0;
  return pathTo(tree, tree.current).filter((id) => {
    const op = tree.nodes.get(id)?.op;
    return !!op && op.kind !== "root";
  }).length;
}

function computeOneSpring(
  row: SpringSeats,
  params: SpringParams,
  fromWorld: Affine,
  toWorld: Affine,
): SolvedSpring {
  const pFrom = applyPose(fromWorld, row.from.at);
  const pTo = applyPose(toWorld, row.to.at);
  const vWorld: Vec3 = [pTo[0] - pFrom[0], pTo[1] - pFrom[1], pTo[2] - pFrom[2]];
  const seatDistance = Math.hypot(vWorld[0], vWorld[1], vWorld[2]);

  const invFrom = inversePose(fromWorld);
  const curAxis = seatDistance > 1e-9 ? turnDir(invFrom, vWorld) : (row.basis?.axis ?? [0, 0, 1]);
  const curX = row.basis
    ? rotateShortestArc(row.basis.x, row.basis.axis, curAxis)
    : orthoX(curAxis);
  // Re-orthogonalize against curAxis to avoid drift.
  const proj = dot3(curX, curAxis);
  const xOrth = norm3([curX[0] - proj * curAxis[0], curX[1] - proj * curAxis[1], curX[2] - proj * curAxis[2]]);
  const yOrth = norm3(cross3(curAxis, xOrth));

  const localPose: Affine = { m: basisMatrix(xOrth, yOrth, curAxis), t: row.from.at };
  const worldPose = thenPose(localPose, fromWorld);

  const solidHeight = springSolidHeight(params.wire, params.coils, params.ends);
  const stopLength = springStopLength(params);
  const minLength = springMinLength(params.wire, params.coils, params.ends);
  const freeGap = Math.max(0, seatDistance - params.freeLength);
  const length = Math.min(seatDistance, params.freeLength);
  const pitch = springPitch(params.wire, params.coils, params.ends, Math.max(length, solidHeight));
  const coilGap = springCoilGap(params.wire, params.diameter, pitch);
  const rate = springRate(params.wire, params.diameter, params.coils, params.ends, params.rate);
  const rateFrom: "steel" | "typed" = params.rate !== undefined ? "typed" : "steel";
  const force = springForce(rate, params.freeLength, length);
  // Below the minimum working length there is no travel left: 0, not a negative number (belowMin says why). Every reply,
  // status line and note reads it from here.
  const travelLeft = Math.max(0, length - minLength);
  const solid = seatDistance <= stopLength + SOLID_EPS;
  const belowMin = length < minLength - 1e-6;

  return {
    id: row.id,
    spring: row.spring,
    from: row.from.member,
    to: row.to.member,
    seatDistance,
    length,
    freeLength: params.freeLength,
    solidHeight,
    stopLength,
    minLength,
    pitch,
    coilGap,
    travelLeft,
    force,
    rate,
    rateFrom,
    freeGap,
    solid,
    belowMin,
    localPose,
    worldPose,
    seatVector: vWorld,
  };
}

/**
 * Solve every seated spring in `assembly` after its tree, couplings, and loops.
 * Updates each spring member's `{ offset, turn }` in `assembly` so `solveAssembly` places it between its seats.
 */
export function solveSprings(
  assembly: Assembly,
  poseOf: PoseOf,
  springOf: SpringSpecOf,
): SpringSolveResult {
  const rows = assembly.springs ?? [];
  if (rows.length === 0) return { assembly, springs: [] };
  const poses = solveAssembly(assembly, poseOf).poses;
  const springs: SolvedSpring[] = [];
  const keptRows: SpringSeats[] = [];
  const dropped: string[] = [];
  let blocked: SolvedSpring | undefined;
  let members = assembly.members;
  let changed = false;

  for (const row of rows) {
    const params = springOf(row.spring);
    if (!params) {
      dropped.push(row.spring);
      continue;
    }
    keptRows.push(row);
    const fromWorld = poses.get(row.from.member) ?? poseOf(row.from.member) ?? IDENTITY_POSE;
    const toWorld = poses.get(row.to.member) ?? poseOf(row.to.member) ?? IDENTITY_POSE;
    const solved = computeOneSpring(row, params, fromWorld, toWorld);
    springs.push(solved);
    if (!blocked && solved.seatDistance < solved.stopLength - SOLID_EPS) {
      blocked = solved;
    }
    const fields = memberFields(solved.localPose);
    const idx = members.findIndex((m) => m.object === row.spring);
    if (idx >= 0) {
      const prev = members[idx]!;
      if (prev.parent === null) continue;
      const nextMember: Member = {
        ...prev,
        parent: row.from.member,
        offset: fields.offset,
        turn: fields.turn,
      };
      if (!changed) {
        members = [...members];
        changed = true;
      }
      members[idx] = nextMember;
    }
  }

  let nextAsm = changed ? { ...assembly, members } : assembly;
  if (dropped.length > 0) nextAsm = withSprings(nextAsm, keptRows);

  return {
    assembly: nextAsm,
    springs,
    ...(blocked ? { blocked } : {}),
    ...(dropped.length > 0 ? { dropped } : {}),
  };
}

function freshSpringId(assembly: Assembly): string {
  const used = new Set((assembly.springs ?? []).map((row) => row.id));
  let n = (assembly.springs?.length ?? 0) + 1;
  while (used.has(`spr_${n}`)) n += 1;
  return `spr_${n}`;
}

export interface SeatSpringInput {
  spring: string;
  from: string;
  fromAt: Vec3;
  to: string;
  toAt: Vec3;
  /** The picked faces' normals, in those members' part frames, when the seats were picked on faces (the lean line). */
  fromNormal?: Vec3 | null;
  toNormal?: Vec3 | null;
}

/**
 * Seat a spring part between `from.at` on `from` and `to.at` on `to`.
 * Refuses with a plain sentence (and changes nothing) for every invalid setup in docs/plan-spring.md §9.
 */
export function seatSpring(
  assemblies: readonly Assembly[],
  input: SeatSpringInput,
  springOf: SpringSpecOf,
  names: (id: string) => string,
  poseOf: PoseOf,
): { assembly: Assembly; seat: SpringSeats; solved: SolvedSpring } | { reason: string } {
  const { spring, from, fromAt, to, toAt } = input;
  const params = springOf(spring);
  if (!params) {
    return { reason: `${names(spring)} is not a spring: solid_new {primitive: "part", partKind: "spring"} makes one.` };
  }
  if (from === spring || to === spring) {
    return { reason: `A seat is on another part, not on ${names(spring)}.` };
  }
  if (from === to) {
    return { reason: `Both seats are on ${names(from)}: a spring stands between two parts.` };
  }
  const fromAsm = assemblyOf(assemblies, from);
  const toAsm = assemblyOf(assemblies, to);
  if (!fromAsm || !toAsm || fromAsm.id !== toAsm.id) {
    return { reason: `${names(from)} and ${names(to)} are in no one assembly: link them first (model_place {to}).` };
  }
  const springAsm = assemblyOf(assemblies, spring);
  if (springAsm && springAsm.id !== fromAsm.id) {
    return { reason: `${names(spring)} is in ${springAsm.name}, not ${fromAsm.name}. A part sits in one assembly.` };
  }
  const seatedSeat = (fromAsm.springs ?? []).find((s) => s.spring === from || s.spring === to);
  if (seatedSeat) {
    return { reason: `${names(seatedSeat.spring)} is a seated spring: a spring cannot seat on another spring.` };
  }
  const existingMember = fromAsm.members.find((m) => m.object === spring);
  if (existingMember) {
    if (existingMember.joint) {
      const verb = existingMember.joint.kind === "slide" ? "slides on a slide" : existingMember.joint.kind === "ball" ? "turns on a ball" : "turns on a hinge";
      return { reason: `${names(spring)} ${verb}: a seated spring has no joint.` };
    }
    if (fromAsm.members.some((m) => m.parent === spring)) {
      return { reason: `${names(spring)} has children: a seated spring has no children.` };
    }
    if (existingMember.parent === null) {
      return { reason: `${names(spring)} is the root of ${fromAsm.name}: a seated spring cannot be the root.` };
    }
  }

  const poses = solveAssembly(fromAsm, poseOf).poses;
  const fromWorld = poses.get(from) ?? poseOf(from) ?? IDENTITY_POSE;
  const toWorld = poses.get(to) ?? poseOf(to) ?? IDENTITY_POSE;
  const pFrom = applyPose(fromWorld, fromAt);
  const pTo = applyPose(toWorld, toAt);
  const vWorld: Vec3 = [pTo[0] - pFrom[0], pTo[1] - pFrom[1], pTo[2] - pFrom[2]];
  const seatDist = Math.hypot(vWorld[0], vWorld[1], vWorld[2]);
  const stopLength = springStopLength(params);
  if (seatDist <= stopLength + 1e-6) {
    return {
      reason: `${names(from)} and ${names(to)} stand ${seatDist.toFixed(2)} mm apart here; ${names(spring)}${springStopWords({ stopLength, solidHeight: springSolidHeight(params.wire, params.coils, params.ends) })}.`,
    };
  }

  const invFrom = inversePose(fromWorld);
  const axis = turnDir(invFrom, vWorld);
  const prevSeat = (fromAsm.springs ?? []).find((row) => row.spring === spring);
  const basis = prevSeat?.basis && prevSeat.from.member === from
    ? { axis, x: rotateShortestArc(prevSeat.basis.x, prevSeat.basis.axis, axis) }
    : { axis, x: orthoX(axis) };
  const seat: SpringSeats = {
    id: prevSeat?.id ?? freshSpringId(fromAsm),
    spring,
    from: { member: from, at: fromAt, ...(input.fromNormal ? { normal: input.fromNormal } : {}) },
    to: { member: to, at: toAt, ...(input.toNormal ? { normal: input.toNormal } : {}) },
    basis,
  };

  const solvedPreview = computeOneSpring(seat, params, fromWorld, toWorld);
  const fields = memberFields(solvedPreview.localPose);
  const member: Member = {
    object: spring,
    parent: from,
    offset: fields.offset,
    turn: fields.turn,
  };
  const withSpringMember = withMember(fromAsm, member);
  if ("reason" in withSpringMember) return withSpringMember;
  const nextRows = [
    ...(withSpringMember.springs ?? []).filter((row) => row.spring !== spring),
    seat,
  ];
  const updated = withSprings(withSpringMember, nextRows);
  const finalSolve = solveSprings(updated, poseOf, springOf);
  const solved = finalSolve.springs.find((s) => s.spring === spring) ?? solvedPreview;
  return { assembly: finalSolve.assembly, seat, solved };
}

/**
 * For a seated spring and a part one of its seats is on: how deep their meshes may overlap and still only touch, half the
 * wire and the mesh tolerance (the ground end resting on its seat face, a little dug in where a seat tilts). Deeper is a
 * crossing: a seat part pushed through the coils, a bore wall the spring is driven into (docs/plan-spring.md §4).
 * Undefined for any other pair.
 */
export function springSeatDepth(rows: readonly SpringSeats[], a: string, b: string, springOf: SpringSpecOf): number | undefined {
  const row = rows.find((one) => (one.spring === a && (one.from.member === b || one.to.member === b)) || (one.spring === b && (one.from.member === a || one.to.member === a)));
  const params = row ? springOf(row.spring) : null;
  return params ? params.wire / 2 + MESH_TOLERANCE_MM : undefined;
}

/**
 * The line for a spring a parameter change closed past its stop: the number is the person's, so it is not clamped back;
 * MCP's `model_params` reports it in `assemblyErrors` and the window's Model readout says it.
 */
export function springSeatsStopLine(blocked: Pick<SolvedSpring, "spring" | "stopLength" | "solidHeight" | "seatDistance">, names: (id: string) => string): string {
  return `${springSolidWords(blocked, names)}: its seats now stand ${blocked.seatDistance.toFixed(2)} mm apart.`;
}

/** Each assembly's `springSeatsStopLine` where `poseOf` stands the parts: the first spring past its stop in each. */
export function springSeatsStopLines(assemblies: readonly Assembly[], poseOf: PoseOf, springOf: SpringSpecOf, names: (id: string) => string): string[] {
  return assemblies.flatMap((asm) => {
    if (!asm.springs?.length) return [];
    const blocked = solveSprings(asm, poseOf, springOf).blocked;
    return blocked ? [springSeatsStopLine(blocked, names)] : [];
  });
}

/** The line a move adds for each spring whose seats it dropped because the part is no longer a spring. */
export function droppedSpringLines(dropped: readonly string[] | undefined, names: (id: string) => string): string[] {
  return (dropped ?? []).map((id) => `Dropped spring seats on ${names(id)} because it is no longer a spring.`);
}

/**
 * The springs a move touched (docs/plan-spring.md §9): those whose seats moved, and the one that stopped it. A spring
 * whose seats stood still is left out of the reply and the status line.
 */
export function touchedSprings(
  before: Assembly | undefined,
  after: readonly SolvedSpring[],
  poseOf: PoseOf,
  springOf: SpringSpecOf,
  stoppedBy?: string,
): SolvedSpring[] {
  const was = new Map((before?.springs?.length ? solveSprings(before, poseOf, springOf).springs : []).map((row) => [row.spring, row.seatDistance] as const));
  return after.filter((row) => {
    const prior = was.get(row.spring);
    return prior === undefined || Math.abs(row.seatDistance - prior) > 1e-4 || row.spring === stoppedBy;
  });
}

/** What `clampSpringMove` hands back: the move as far as the springs allow it. */
export interface SpringMoveResult {
  assembly: Assembly;
  springs: SolvedSpring[];
  /** How much of the move was kept, 0 to 1. Below 1 when a spring stopped it. */
  fraction: number;
  stoppedBy?: SolvedSpring;
  dropped?: string[];
}

/**
 * A move that is not one joint's turn (a ball drag, a Move tool drag, a Reach, a frame of an animation), stopped by any
 * seated spring the way `followSpringsTurn` stops a turn: `moveAt(t)` is the move a share `t` of the way (0 is where it
 * starts, 1 the whole move), and the share is bisected back to the last one where every spring is at or above its stop.
 * A spring already below its stop where the move starts is `blockedAtStart`: there is nothing to clamp back to.
 */
export function clampSpringMove(
  start: Assembly,
  moveAt: (t: number) => Assembly | null,
  poseOf: PoseOf,
  springOf: SpringSpecOf,
): SpringMoveResult | { blockedAtStart: SolvedSpring } | { reason: "no-move" } {
  const whole = moveAt(1);
  if (!whole) return { reason: "no-move" };
  const after = solveSprings(whole, poseOf, springOf);
  // Where the move starts: its share 0, which may carry a part of the step no spring holds back.
  const atStart = solveSprings(moveAt(0) ?? start, poseOf, springOf);
  const kept = { assembly: after.assembly, springs: after.springs, fraction: 1, ...(after.dropped ? { dropped: after.dropped } : {}) };
  // A move away from a spring already past its stop is let through; one that stays past it has nothing to clamp to.
  if (atStart.blocked) return after.blocked ? { blockedAtStart: atStart.blocked } : kept;
  let lo = 0, hi = 1;
  let best = atStart;
  let blocked = after.blocked;
  // A move can pass a spring's stop and come out the other side (a ball tipped past it, a part slid across it): when
  // a seat moved, relative to the other, farther than it stood from the stop, the way is scanned in steps of about half
  // the stop first, and the first step past a stop is where the bisection starts. A move that cannot reach a stop costs
  // no scan.
  const steps = blocked ? 0 : passThroughSteps(atStart.springs, after.springs);
  for (let k = 1; k < steps && !blocked; k += 1) {
    const trial = moveAt(k / steps);
    if (!trial) continue;
    const checked = solveSprings(trial, poseOf, springOf);
    if (checked.blocked) { hi = k / steps; blocked = checked.blocked; break; }
    lo = k / steps;
    best = checked;
  }
  if (!blocked) return kept;
  for (let i = 0; i < 30 && hi - lo > 1e-6; i += 1) {
    const mid = (lo + hi) / 2;
    const trial = moveAt(mid);
    const checked = trial ? solveSprings(trial, poseOf, springOf) : null;
    if (!checked || checked.blocked) { hi = mid; continue; }
    lo = mid;
    best = checked;
  }
  return { assembly: best.assembly, springs: best.springs, fraction: lo, stoppedBy: blocked, ...(best.dropped ? { dropped: best.dropped } : {}) };
}

/** Most steps a move is scanned in for a stop it would pass through. */
const SCAN_MAX = 200;

/**
 * Steps to scan a move in for a stop it would pass through and come out of: 0 when no seat moved, relative to the other,
 * farther than it stood from its spring's stop (the move cannot reach it); else enough steps of about half the stop.
 */
export function passThroughSteps(before: readonly SolvedSpring[], after: readonly SolvedSpring[]): number {
  let steps = 0;
  for (const was of before) {
    const now = after.find((row) => row.spring === was.spring);
    if (!now) continue;
    const moved = Math.hypot(now.seatVector[0] - was.seatVector[0], now.seatVector[1] - was.seatVector[1], now.seatVector[2] - was.seatVector[2]);
    if (moved <= was.seatDistance - was.stopLength) continue;
    steps = Math.max(steps, Math.ceil(moved / Math.max(0.5 * was.stopLength, 1e-3)) + 1);
  }
  return Math.min(SCAN_MAX, steps);
}

/**
 * A byte-capped, least-recently-used store of per-length spring meshes. The Pose view, the animation sampler and the
 * MCP server each keep one, so a long animation or a 100-coil spring never holds more than `maxBytes` of triangles.
 */
export class SpringMeshCache {
  private readonly rows = new Map<string, Float32Array>();
  private held = 0;
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }
  get bytes(): number {
    return this.held;
  }
  get size(): number {
    return this.rows.size;
  }
  get(key: string): Float32Array | undefined {
    const hit = this.rows.get(key);
    if (hit) {
      this.rows.delete(key);
      this.rows.set(key, hit);
    }
    return hit;
  }
  set(key: string, mesh: Float32Array): void {
    const old = this.rows.get(key);
    if (old) {
      this.held -= old.byteLength;
      this.rows.delete(key);
    }
    this.rows.set(key, mesh);
    this.held += mesh.byteLength;
    // The newest row stays even when it alone is over the cap: it is the one about to be drawn.
    while (this.held > this.maxBytes && this.rows.size > 1) {
      const oldest = this.rows.keys().next().value as string;
      this.held -= this.rows.get(oldest)!.byteLength;
      this.rows.delete(oldest);
    }
  }
  clear(): void {
    this.rows.clear();
    this.held = 0;
  }
}

/**
 * A contact search's view of the seated springs (`ContactAsk.shaped`, src/contact.ts): each pose solves them after the
 * train and draws each at that pose's length; a spring and a part its seats are on is a contact only deeper than
 * `springSeatDepth`. Undefined when the assembly has no seated spring. The app's worker and model_place {until} both
 * build it here.
 */
export function springContactShape(assembly: Assembly, poseOf: PoseOf, springOf: SpringSpecOf, cache?: SpringMeshCache): ContactAsk["shaped"] {
  const rows = assembly.springs ?? [];
  if (rows.length === 0) return undefined;
  return {
    solve: (asm) => {
      const sprung = solveSprings(asm, poseOf, springOf);
      const meshes = new Map<string, Float32Array>();
      for (const row of sprung.springs) {
        const params = springOf(row.spring);
        const mesh = params ? springMeshForLength(params, row.length, cache) : null;
        // A length that does not mesh is an empty mesh, which touches nothing, never the print-length one.
        meshes.set(row.spring, mesh ?? new Float32Array(0));
      }
      return { assembly: sprung.assembly, meshes };
    },
    seatDepth: (a, b) => springSeatDepth(rows, a, b, springOf),
  };
}

/** Triangles of a cheaper spring mesh, drawn while a drag is in progress: half the segments a turn and around the wire. */
export const SPRING_DRAG_MESH = { perTurn: 24, aroundWire: 8 } as const;

/** Drop the seats of `springId` from `assembly`, keeping the spring as a fixed member where it last stood. */
export function removeSpringSeats(
  assembly: Assembly,
  springId: string,
  names: (id: string) => string,
): { assembly: Assembly; removed: SpringSeats } | { reason: string } {
  const existing = (assembly.springs ?? []).find((row) => row.spring === springId);
  if (!existing) {
    return { reason: `${names(springId)} has no spring seats.` };
  }
  const rest = (assembly.springs ?? []).filter((row) => row.spring !== springId);
  return { assembly: withSprings(assembly, rest), removed: existing };
}

/** Find a keyable driven part name that moves this spring's seats, or null if both seats are rigid. */
export function springDriverName(
  assembly: Assembly,
  row: SpringSeats,
  names: (id: string) => string,
  poseOf: PoseOf = () => undefined,
): string | null {
  const driverId = springDriver(assembly, row, poseOf);
  return driverId ? names(driverId) : null;
}

/** The part that moves this spring's seats (`springDriverName`), by id, or null if both seats are rigid. */
function springDriver(assembly: Assembly, row: SpringSeats, poseOf: PoseOf): string | null {
  const memberOf = (id: string) => assembly.members.find((m) => m.object === id);
  const followers = assembly.closures?.length ? loopFollowerIds(assembly, poseOf) : new Set<string>();
  const findDriven = (startId: string): string | null => {
    let at = memberOf(startId);
    const seen = new Set<string>();
    while (at && !seen.has(at.object)) {
      seen.add(at.object);
      if (drives(at.joint)) {
        // Prefer a coupled driver (e.g., Tappet driving Valve) if one exists.
        const coupling = (assembly.couplings ?? []).find((c) => c.driven === at!.object && c.driver !== at!.object);
        const candidate = coupling ? coupling.driver : at.object;
        if (!followers.has(candidate)) return candidate;
      }
      at = at.parent === null ? undefined : memberOf(at.parent);
    }
    return null;
  };
  return findDriven(row.to.member) ?? findDriven(row.from.member);
}

/**
 * What the person tried to do to a seated spring, for the one sentence that refuses it:
 * - `key`: key it in an animation (`pose_animate`): the plan's "Valve spring follows its seats: key Tappet."
 *   (docs/plan-spring.md §3, §9);
 * - `drive`: turn or slide it by hand (`model_place {angle | travel}`): "…: turn Tappet." for a driver on a hinge, "…:
 *   slide Tappet." for one on a slide, since the person is posing, not animating (decided 2026-12-02);
 * - `move`: place it by numbers, a typed pose, a drag, the Move tool or a Reach: "…: move Tappet, or remove its seats.";
 * - `link`: link it onto another part (`model_place {to}`, Link): "…: remove its seats before you link it.";
 * - `joint`: give it a joint (the Joint select, From contact in Pose, `model_place {joint}`): "…: remove its seats to give it
 *   a joint.";
 * - `child`: link another part onto it (`model_place {to: spring}`, Link, Attach): "…: remove its seats before you link a
 *   part to it.". Both are refused everywhere, the window and MCP alike (decided 2026-12-02); nothing is dropped.
 */
export type SpringRefusalContext = "key" | "drive" | "move" | "link" | "joint" | "child";

/** The one sentence that refuses a seated spring being keyed, moved or linked by hand, in that context's words. */
export function springKeySentence(
  assembly: Assembly,
  row: SpringSeats,
  names: (id: string) => string,
  poseOf: PoseOf = () => undefined,
  context: SpringRefusalContext = "key",
): string {
  const name = names(row.spring);
  if (context === "link") return `${name} follows its seats: remove its seats before you link it.`;
  if (context === "joint") return `${name} follows its seats: remove its seats to give it a joint.`;
  if (context === "child") return `${name} follows its seats: remove its seats before you link a part to it.`;
  const driverId = springDriver(assembly, row, poseOf);
  const driver = driverId ? names(driverId) : null;
  if (context === "drive" && driverId) {
    const kind = assembly.members.find((member) => member.object === driverId)?.joint?.kind;
    return `${name} follows its seats: ${kind === "slide" ? "slide" : "turn"} ${driver}.`;
  }
  if (context === "move") {
    return driver ? `${name} follows its seats: move ${driver}, or remove its seats.` : `${name} follows its rigid seats: remove its seats to move it.`;
  }
  return driver ? `${name} follows its seats: key ${driver}.` : `${name} follows its rigid seats and cannot move.`;
}

/** Keying refusals for any seated spring in `keyed` (docs/plan-spring.md §3 & §9). */
export function springKeyRefusals(
  assembly: Assembly,
  keyed: ReadonlySet<string>,
  names: (id: string) => string,
  poseOf: PoseOf = () => undefined,
): string[] {
  const out: string[] = [];
  for (const row of assembly.springs ?? []) {
    if (!keyed.has(row.spring)) continue;
    out.push(springKeySentence(assembly, row, names, poseOf));
  }
  return out;
}

/** Warning and free-gap sentences for springs after a move (docs/plan-spring.md §3 & §8). */
export function springMoveNotes(springs: readonly SolvedSpring[], names: (id: string) => string): string[] {
  const out: string[] = [];
  for (const s of springs) {
    const sName = names(s.spring);
    if (s.freeGap > 1e-4) {
      out.push(`${sName} is free: ${s.freeGap.toFixed(2)} mm off ${names(s.to)}.`);
    } else if (s.belowMin) {
      out.push(`${sName} is at ${s.length.toFixed(2)} mm, under its minimum working length ${s.minLength.toFixed(2)} mm.`);
    }
  }
  return out;
}

/** Format one solved spring row for MCP replies (docs/plan-spring.md §9). */
export function springReply(solved: SolvedSpring, names: (id: string) => string): Record<string, unknown> {
  return {
    id: solved.id,
    object: names(solved.spring),
    from: names(solved.from),
    to: names(solved.to),
    length: round2(solved.length),
    freeLength: round2(solved.freeLength),
    solidHeight: round2(solved.solidHeight),
    stopMm: round2(solved.stopLength),
    minLength: round2(solved.minLength),
    pitch: round2(solved.pitch),
    coilGap: round2(solved.coilGap),
    travelLeft: round2(solved.travelLeft),
    force: round1(solved.force),
    rateFrom: solved.rateFrom,
    ...(solved.freeGap > 1e-4 ? { freeGap: round2(solved.freeGap) } : {}),
    ...(solved.belowMin ? { belowMin: true } : {}),
  };
}

/** "it is solid at 9.00 mm", or "its coils touch at 24.01 mm, before its solid height 24.00 mm". */
function stopClause(solved: Pick<SolvedSpring, "stopLength" | "solidHeight">): string {
  const words = springStopWords(solved);
  return words.startsWith(" is") ? `it${words}` : `its${words.slice(2)}`;
}

/** Plain-language summary sentence for a seated spring (docs/plan-spring.md §3 & §9). */
export function springNote(solved: SolvedSpring, names: (id: string) => string): string {
  const sName = names(solved.spring);
  const fromName = names(solved.from);
  const toName = names(solved.to);
  if (solved.freeGap > 1e-4) {
    return `${sName} is free: ${solved.freeGap.toFixed(2)} mm off ${toName}.`;
  }
  const compressed = Math.max(0, solved.freeLength - solved.length);
  const forceText = solved.rateFrom === "steel"
    ? `${solved.force.toFixed(1)} N in steel`
    : `${solved.force.toFixed(1)} N`;
  if (solved.belowMin) {
    return `${sName} sits between ${fromName} and ${toName} at ${solved.length.toFixed(2)} mm, ${compressed.toFixed(2)} mm compressed (${forceText}), below its minimum working length ${solved.minLength.toFixed(2)} mm; ${stopClause(solved)}.`;
  }
  return `${sName} sits between ${fromName} and ${toName} at ${solved.length.toFixed(2)} mm, ${compressed.toFixed(2)} mm compressed (${forceText}). It can close ${solved.travelLeft.toFixed(2)} mm more before its minimum working length; ${stopClause(solved)}.`;
}

function jointStopValue(assembly: Assembly, objectId: string): string {
  const member = assembly.members.find((m) => m.object === objectId);
  if (!member?.joint) return "0";
  const val = jointAt(member.joint);
  return member.joint.kind === "slide" ? `${val.toFixed(2)} mm` : `${val.toFixed(1)}°`;
}

function anglesBetween(base: Assembly, next: Assembly, object: string): Turned["angles"] {
  const out: Turned["angles"] = [];
  const order = [object, ...next.members.map((row) => row.object).filter((id) => id !== object)];
  for (const id of order) {
    const was = base.members.find((m) => m.object === id);
    const now = next.members.find((m) => m.object === id);
    if (!now || !drives(now.joint)) continue;
    if (id !== object && jointAt(now.joint) === jointAt(was?.joint)) continue;
    out.push(now.joint.kind === "slide" ? { object: id, travel: jointAt(now.joint) } : { object: id, angle: jointAt(now.joint) });
  }
  return out;
}

export interface SpringTurnResult extends Turned {
  springs: SolvedSpring[];
  /** Spring ids whose seats were dropped because the part is no longer a spring. */
  dropped?: string[];
  /** The spring that stopped the turn, when one did. */
  stoppedBy?: string;
  /** A spring already closed below its solid height before the turn (a joint set in the same call): nothing to clamp. */
  blockedAtStart?: SolvedSpring;
}

/**
 * The closed spring mesh at `length`, rounded to 0.01 mm and kept above the coil-overlap length, from `cache` when it
 * holds it. `coarse` is the cheaper mesh a drag draws (`SPRING_DRAG_MESH`). Null when the mesher cannot build it: its
 * ground-end cap can stall on a degenerate cut, so the lengths 0.01 and 0.02 mm either side are tried first, and the
 * caller then draws the part's own print-length mesh.
 */
export function springMeshForLength(
  params: SpringParams,
  length: number,
  cache?: SpringMeshCache,
  coarse = false,
): Float32Array | null {
  const floor = springMinClearLength(params.wire, params.diameter, params.coils, params.ends) + 1e-4;
  const clampLen = (value: number) => Math.max(floor, Math.min(params.freeLength, value));
  const drawLen = clampLen(Math.round(clampLen(length) * 100) / 100);
  const key = `${params.wire}|${params.diameter}|${params.coils}|${params.ends}|${params.hand}|${drawLen.toFixed(4)}|${coarse ? "c" : "f"}`;
  const hit = cache?.get(key);
  if (hit) return hit;
  for (const nudge of [0, 0.01, -0.01, 0.02, -0.02]) {
    try {
      const mesh = springMesh(params, clampLen(drawLen + nudge), coarse ? SPRING_DRAG_MESH : {});
      if (mesh.length < 9) continue;
      cache?.set(key, mesh);
      return mesh;
    } catch {
      // The ear clipper stalled on this cut: try the next length.
    }
  }
  return null;
}

/**
 * The length a seated spring stands at where `poseOf` puts its seats, the length it is drawn, checked and exported at:
 * its solved length between its seats, its free length when they stand farther apart (the free gap stays off its box),
 * and its stop when they stand closer. Null when `id` is not a seated spring in `assemblies`. Every reported box of a
 * seated spring (`assembledMm`) is the box at this length, not its print-length solid's.
 */
export function seatedSpringLength(assemblies: readonly Assembly[], id: string, poseOf: PoseOf, springOf: SpringSpecOf): number | null {
  for (const asm of assemblies) {
    const row = asm.springs?.find((one) => one.spring === id);
    if (!row) continue;
    const params = springOf(id);
    if (!params) return null;
    const solved = computeOneSpring(row, params, poseOf(row.from.member) ?? IDENTITY_POSE, poseOf(row.to.member) ?? IDENTITY_POSE);
    return Math.max(solved.length, solved.stopLength);
  }
  return null;
}

/**
 * The mesh a seated spring's box is read from at `length` (`seatedSpringLength`), in the spring's own frame like its
 * solid; null when `tree` is not a spring or the length does not mesh (the caller then keeps the solid's box).
 */
export function seatedSpringMesh(tree: ModelTree | null | undefined, length: number, cache?: SpringMeshCache): Float32Array | null {
  const params = springParamsOfTree(tree);
  return params ? springMeshForLength(params, length, cache) : null;
}

/** Acute angle in degrees between the spring's axis and a picked seat face normal (0° = square). */
export function seatTiltDeg(springAxis: Vec3, faceNormal: Vec3): number {
  const a = norm3(springAxis);
  const n = norm3(faceNormal);
  const cos = Math.min(1, Math.abs(dot3(a, n)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Warning sentence when a picked seat face normal tilts more than 3° off the spring axis, else null. */
export function seatTiltWarning(
  springName: string,
  seatPartName: string,
  springAxis: Vec3,
  faceNormal: Vec3,
): string | null {
  const deg = seatTiltDeg(springAxis, faceNormal);
  if (deg <= 3 + 1e-6) return null;
  return `${springName} leans ${deg.toFixed(1)}° on ${seatPartName}: a real spring bows.`;
}

/**
 * The lean lines of a seated spring where it stands now (docs/plan-spring.md §3): one for each seat picked on a face
 * whose normal is more than 3 degrees off the spring's axis. `poseOf` gives each seat member's model pose.
 */
export function springLeanLines(row: SpringSeats, solved: SolvedSpring, poseOf: PoseOf, names: (id: string) => string): string[] {
  const axis = turnDir(solved.worldPose, [0, 0, 1]);
  const out: string[] = [];
  for (const end of [row.from, row.to]) {
    const pose = end.normal ? poseOf(end.member) : undefined;
    if (!end.normal || !pose) continue;
    const line = seatTiltWarning(names(row.spring), names(end.member), axis, turnDir(pose, end.normal));
    if (line) out.push(line);
  }
  return out;
}

/**
 * Solve seated springs after `trainTurn` (which already applied couplings and loops).
 * If any seated spring would close below its solid height, bisect the driver back to the last valid value
 * and return `clamped: true` with `stopped: "<Spring> is solid at <Hs> mm: <Driver> stops at <val>."`.
 */
export function followSpringsTurn(
  base: Assembly,
  turned: Turned,
  object: string,
  delta: number,
  options: TrainOptions,
  springOf: SpringSpecOf,
): SpringTurnResult {
  const poseOf = options.poseOf ?? (() => undefined);
  const names = options.names ?? ((id: string) => id);
  const rows = turned.assembly.springs ?? [];
  if (rows.length === 0) return { ...turned, springs: [] };

  const after = solveSprings(turned.assembly, poseOf, springOf);
  const baseJoint = jointAt(base.members.find((m) => m.object === object)?.joint);
  const achievedDelta = jointAt(turned.assembly.members.find((m) => m.object === object)?.joint) - baseJoint;
  const searchDelta = Math.abs(achievedDelta) > 1e-9 ? achievedDelta : delta;
  // A turn or a slide can carry a seat past a spring's stop and out the other side (a hinge turned far, a slide typed
  // past it): when a seat moved, relative to the other, farther than it stood from the stop, the turn is scanned in steps
  // of about half the stop first, and the first step past a stop is where the bisection starts. A turn that cannot reach
  // a stop (most drag events) costs no scan.
  let scanLo = 0;
  let scanHi = searchDelta;
  let scanned: SpringSolveResult | null = null;
  let blockedOnWay = after.blocked;
  const atBase = blockedOnWay ? null : solveSprings(base, poseOf, springOf);
  const steps = atBase && !atBase.blocked ? passThroughSteps(atBase.springs, after.springs) : 0;
  if (steps > 1) {
    for (let k = 1; k < steps; k += 1) {
      const at = (searchDelta * k) / steps;
      const trial = trainTurn(base, object, at, options);
      if ("reason" in trial) continue;
      const checked = solveSprings(trial.assembly, poseOf, springOf);
      if (checked.blocked) { scanHi = at; blockedOnWay = checked.blocked; break; }
      scanLo = at;
      scanned = checked;
    }
  }
  if (!blockedOnWay) {
    return { ...turned, assembly: after.assembly, springs: after.springs, ...(after.dropped ? { dropped: after.dropped } : {}) };
  }

  // Bisect between the last value known clear and the first one past the stop (the achieved delta, after any earlier
  // clamp, when no scan ran).
  const baseSolved = solveSprings(base, poseOf, springOf);
  if (baseSolved.blocked) return { ...turned, assembly: after.assembly, springs: after.springs, blockedAtStart: baseSolved.blocked };
  let bestSolved = scanned ?? baseSolved;
  let blocked = blockedOnWay;

  if (Math.abs(searchDelta) > 1e-9) {
    let lo = scanLo;
    let hi = scanHi;
    for (let i = 0; i < 28 && Math.abs(hi - lo) > 1e-4; i += 1) {
      const mid = lo + (hi - lo) / 2;
      const trial = trainTurn(base, object, mid, options);
      if ("reason" in trial) {
        hi = mid;
        continue;
      }
      const checked = solveSprings(trial.assembly, poseOf, springOf);
      if (checked.blocked) {
        hi = mid;
        blocked = checked.blocked;
      } else {
        lo = mid;
        bestSolved = checked;
      }
    }
  }

  const stopVal = jointStopValue(bestSolved.assembly, object);
  const sentence = `${springSolidWords(blocked, names)}: ${names(object)} stops at ${stopVal}.`;
  return {
    assembly: bestSolved.assembly,
    angles: anglesBetween(base, bestSolved.assembly, object),
    clamped: true,
    ...(turned.slipped ? { slipped: turned.slipped } : {}),
    stopped: sentence,
    stoppedBy: blocked.spring,
    springs: bestSolved.springs,
    ...(bestSolved.dropped ? { dropped: bestSolved.dropped } : {}),
  };
}
