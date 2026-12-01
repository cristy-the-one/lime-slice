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
  springPitch,
  springRate,
  springSolidHeight,
  type SpringParams,
} from "./model-spring.ts";
import { pathTo, type ModelTree, type Vec3 } from "./model-tree.ts";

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
  minLength: number;
  pitch: number;
  coilGap: number;
  /** Travel remaining above minimum working length (negative when below minLength), mm. */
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
}

export interface SpringSolveResult {
  assembly: Assembly;
  springs: SolvedSpring[];
  /** First spring whose seats came closer than solid height (`seatDistance < solidHeight - 1e-4`). */
  blocked?: SolvedSpring;
  /** Spring ids whose seats were dropped because the part is no longer a spring. */
  dropped?: string[];
}

const SOLID_EPS = 1e-4;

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
  const minLength = springMinLength(params.wire, params.coils, params.ends);
  const freeGap = Math.max(0, seatDistance - params.freeLength);
  const length = Math.min(seatDistance, params.freeLength);
  const pitch = springPitch(params.wire, params.coils, params.ends, Math.max(length, solidHeight));
  const coilGap = springCoilGap(params.wire, params.diameter, pitch);
  const rate = springRate(params.wire, params.diameter, params.coils, params.ends, params.rate);
  const rateFrom: "steel" | "typed" = params.rate !== undefined ? "typed" : "steel";
  const force = springForce(rate, params.freeLength, length);
  const travelLeft = length - minLength;
  const solid = seatDistance <= solidHeight + SOLID_EPS;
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
    if (!blocked && solved.seatDistance < solved.solidHeight - SOLID_EPS) {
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
  const solidHeight = springSolidHeight(params.wire, params.coils, params.ends);
  if (seatDist <= solidHeight + 1e-6) {
    return {
      reason: `${names(from)} and ${names(to)} stand ${seatDist.toFixed(2)} mm apart here; ${names(spring)} is solid at ${solidHeight.toFixed(2)} mm.`,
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
    from: { member: from, at: fromAt },
    to: { member: to, at: toAt },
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
  const driverId = findDriven(row.to.member) ?? findDriven(row.from.member);
  return driverId ? names(driverId) : null;
}

/** Plain-language refusal when someone tries to key, turn, or type the pose of a seated spring. */
export function springKeySentence(
  assembly: Assembly,
  row: SpringSeats,
  names: (id: string) => string,
  poseOf: PoseOf = () => undefined,
): string {
  const driver = springDriverName(assembly, row, names, poseOf);
  return driver
    ? `${names(row.spring)} follows its seats: key ${driver}.`
    : `${names(row.spring)} follows its rigid seats and cannot move.`;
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
    return `${sName} sits between ${fromName} and ${toName} at ${solved.length.toFixed(2)} mm, ${compressed.toFixed(2)} mm compressed (${forceText}), below its minimum working length ${solved.minLength.toFixed(2)} mm; it is solid at ${solved.solidHeight.toFixed(2)} mm.`;
  }
  return `${sName} sits between ${fromName} and ${toName} at ${solved.length.toFixed(2)} mm, ${compressed.toFixed(2)} mm compressed (${forceText}). It can close ${solved.travelLeft.toFixed(2)} mm more before its minimum working length; it is solid at ${solved.solidHeight.toFixed(2)} mm.`;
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
}

/** Build (or return cached) closed spring mesh at `length` rounded to 0.01 mm, clamped above coil overlap. */
export function springMeshForLength(
  params: SpringParams,
  length: number,
  cache?: Map<string, Float32Array>,
): Float32Array {
  const minClear = springMinClearLength(params.wire, params.diameter, params.coils, params.ends) + 1e-3;
  const safeLen = Math.min(params.freeLength, Math.max(length, minClear));
  const rounded = Math.round(safeLen * 100) / 100;
  const drawLen = Math.max(rounded, minClear);
  const key = `${params.wire}|${params.diameter}|${params.coils}|${params.ends}|${params.hand}|${drawLen.toFixed(2)}`;
  const hit = cache?.get(key);
  if (hit) return hit;
  const mesh = springMesh(params, drawLen);
  cache?.set(key, mesh);
  return mesh;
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
  if (!after.blocked) {
    return { ...turned, assembly: after.assembly, springs: after.springs };
  }

  // Bisect between 0 (base) and the achieved delta (after any earlier clamp) to find the solid-height stop.
  const baseJoint = jointAt(base.members.find((m) => m.object === object)?.joint);
  const achievedDelta = jointAt(turned.assembly.members.find((m) => m.object === object)?.joint) - baseJoint;
  const searchDelta = Math.abs(achievedDelta) > 1e-9 ? achievedDelta : delta;

  const baseSolved = solveSprings(base, poseOf, springOf);
  let bestSolved = baseSolved;
  let blocked = after.blocked;

  if (Math.abs(searchDelta) > 1e-9 && !baseSolved.blocked) {
    let lo = 0;
    let hi = searchDelta;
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
  const sentence = `${names(blocked.spring)} is solid at ${blocked.solidHeight.toFixed(2)} mm: ${names(object)} stops at ${stopVal}.`;
  return {
    assembly: bestSolved.assembly,
    angles: anglesBetween(base, bestSolved.assembly, object),
    clamped: true,
    ...(turned.slipped ? { slipped: turned.slipped } : {}),
    stopped: sentence,
    springs: bestSolved.springs,
  };
}
