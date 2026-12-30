/**
 * Seated ball bearings in Pose (docs/plan-bearings.md §3 B5, §4 B6, §6, §8 M3):
 *  - Read `BearingParams` from a part's Model history tree (`bearingParamsOfTree`).
 *  - Seat and remove `BearingSeat` rows on an `Assembly` without mutating in place, with §6 Q4 refusals.
 *  - Compute the inner ring's angle since it was seated, relative to the bearing about its +Z, from the poses Pose draws with
 *    (`solveAssembly` / `assembledParts`), using the coaxial hinge's unwrapped angle when within 1°,
 *    or unwrapping across ±180° in a session-local map (`BearingUnwrapState`) otherwise.
 *  - Derive cage angle `(1−γ)/2 · θ` and ball spin relative to the cage from §2 B4.
 *  - Report the axis misalignment line (> 1° off axis or > 0.05 mm pivot offset) and the Make-the-hinge
 *    assist (`model_place` hinge call filled in at the bearing's centre and +Z axis) when `inner` has no joint.
 */
import {
  assemblyOf,
  jointAt,
  solveAssembly,
  withBearings,
  type Assembly,
  type BearingSeat,
  type PoseOf,
} from "./assembly.ts";
import {
    bearingInput,
  bearingKinematics,
  defaultBearingFrictionMu,
  isValidBearingFrictionMu,
  resolveBearing,
  type BearingKinematics,
  type BearingParams,
} from "./model-bearing.ts";
import { type PrimitiveSpec } from "./model-primitive.ts";
import { applyPose, IDENTITY_POSE, relativePose, turnDir, type Affine } from "./model-space.ts";
import { pathTo, type ModelTree, type Vec3 } from "./model-tree.ts";
import { dot, unit } from "./vec.ts";

export type BearingSpecOf = (id: string) => BearingParams | null;

/** Session-local unwrap state (seat id -> last unwrapped inner angle in degrees). Never saved to file. */
export type BearingUnwrapState = Map<string, number>;

/** Ready-to-send `model_place` call that creates a coaxial hinge on `inner` at the bearing's centre & +Z axis. */
export interface MakeHingeOffer {
  tool: "model_place";
  input: {
    object: string;
    joint: {
      kind: "hinge";
      pivot: Vec3;
      axis: Vec3;
    };
  };
}

/** Solved instantaneous state of one seated ball bearing. */
export interface SolvedBearing {
  id: string;
  bearing: string;
  inner: string;
  params: BearingParams;
  kinematics: BearingKinematics;
  /** Inner ring's unwrapped turn relative to the bearing about bearing +Z, degrees. */
  innerAngleDeg: number;
  /** Cage orbit angle relative to the bearing, degrees: (1 − γ)/2 · innerAngleDeg. */
  cageAngleDeg: number;
  /** Ball spin angle relative to the cage, degrees: −(Dm / (2·db)) · (1 − γ²) · innerAngleDeg. */
  ballSpinDeg: number;
  /** True when `innerAngleDeg` came directly from `inner`'s coaxial hinge (within 1°). */
  fromCoaxialHinge: boolean;
  /** Tilt between `inner`'s hinge axis and the bearing's +Z axis (degrees), or null if `inner` has no hinge. */
  axisTiltDeg: number | null;
  /** Perpendicular distance from `inner`'s hinge pivot to the bearing's axis (mm), or null if `inner` has no hinge. */
  axisOffsetMm: number | null;
  /** One-line warning when `inner`'s hinge is > 1° off axis or > 0.05 mm off axis; null when aligned or unjointed. */
  axisLine: string | null;
  /** Ready-to-send `model_place` hinge call when `inner` has no joint; null when `inner` already has a joint. */
  makeHinge: MakeHingeOffer | null;
  /** Effective rolling friction coefficient μb for this seat (override or default from rolling/cage). */
  frictionMu: number;
  /** Whether `frictionMu` is a per-seat override or the catalogue default. */
  frictionSource: "default" | "override";
}

const RAD_TO_DEG = 180 / Math.PI;

function round(value: number, places = 4): number {
  const k = 10 ** places;
  const r = Math.round(value * k) / k;
  return Object.is(r, -0) ? 0 : r;
}

/** Extract resolved `BearingParams` from a part's Model history tree, or null if it is not a bearing. */
export function bearingParamsOfTree(tree: ModelTree | null | undefined): BearingParams | null {
  if (!tree) return null;
  const chain = pathTo(tree, tree.current);
  let spec: PrimitiveSpec | null = null;
  if (tree.root.kind === "primitive" && tree.root.solid.primitive === "part" && tree.root.solid.partKind === "bearing") {
    spec = tree.root.solid;
  }
  for (const id of chain) {
    const op = tree.nodes.get(id)?.op;
    if (op?.kind === "root") {
      spec = op.primitive === "part" && op.partKind === "bearing" ? op : null;
    }
  }
  if (!spec) return null;
  const resolved = resolveBearing(bearingInput(spec));
  return "reason" in resolved ? null : resolved;
}

/**
 * Below this cosine between the two parts' +Z the shaft counts as pointing against the bearing. It is not 0, so a shaft
 * modelled across the bearing's axis, a common case, stays on one side of it whatever the rounding.
 */
const OPPOSED_COS = -0.6;

/**
 * Turn of `innerPose` relative to `bearingPose` about `bearing`'s local +Z axis since `restDeg`, in (−180, 180] degrees.
 *
 * On `R = R_b^T · R_i`, a turn θ about the bearing's +Z adds θ to the angle of both `(r00 + r11, r10 − r01)` and
 * `(r00 − r11, r10 + r01)`. Their lengths are `1 + r22` and `1 − r22`, with `r22` the cosine between the two +Z axes: the
 * first vanishes when the axes are opposite, the second when they agree. So the axes choose which one is read. The
 * choice does not change as the shaft turns, and neither reading is moved by small off-axis tilts.
 */
export function relativeBearingAngleDeg(bearingPose: Affine, innerPose: Affine, restDeg = 0): number {
  const m = relativePose(bearingPose, innerPose).m;
  // Row-major 3×3: r00 = m[0], r01 = m[1], r10 = m[3], r11 = m[4], r22 = m[8].
  const sign = m[8] < OPPOSED_COS ? -1 : 1;
  return wrapDeg(Math.atan2(m[3] - sign * m[1], m[0] + sign * m[4]) * RAD_TO_DEG - restDeg);
}

/** `deg` in (−180, 180]. */
function wrapDeg(deg: number): number {
  const wrapped = deg - 360 * Math.ceil((deg - 180) / 360);
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

/** Unwrap a wrapped angle `wrappedDeg` ∈ (−180, 180] continuously from `prevDeg` across ±180° crossings. */
export function unwrapAngleDeg(wrappedDeg: number, prevDeg: number | undefined): number {
  if (prevDeg === undefined || !Number.isFinite(prevDeg)) return wrappedDeg;
  let delta = ((((wrappedDeg - prevDeg + 180) % 360) + 360) % 360) - 180;
  if (delta === -180 && wrappedDeg - prevDeg > 0) delta = 180;
  return prevDeg + delta;
}

/**
 * Axis misalignment between `inner`'s hinge and the bearing's axis (bearing centre `C_b`, axis `+Z`),
 * both evaluated from the assembled world poses Pose draws with.
 */
export function bearingAxisMisalignment(
  bearingPose: Affine,
  bearingWidth: number,
  innerPose: Affine,
  hinge: { pivot: Vec3; axis: Vec3 },
  bearingName: string,
  innerName: string,
): { tiltDeg: number; offsetMm: number; axisSign: 1 | -1; axisLine: string | null } {
  const cB = applyPose(bearingPose, [0, 0, bearingWidth * 0.5]);
  const aB = unit(turnDir(bearingPose, [0, 0, 1]));
  const pH = applyPose(innerPose, hinge.pivot);
  const aH = unit(turnDir(innerPose, hinge.axis));

  const cos = dot(aH, aB);
  const axisSign: 1 | -1 = cos >= 0 ? 1 : -1;
  const clamped = Math.min(1, Math.max(0, Math.abs(cos)));
  const tiltDeg = Math.acos(clamped) * RAD_TO_DEG;

  const diff: Vec3 = [pH[0] - cB[0], pH[1] - cB[1], pH[2] - cB[2]];
  const along = dot(diff, aB);
  const perpX = diff[0] - along * aB[0];
  const perpY = diff[1] - along * aB[1];
  const perpZ = diff[2] - along * aB[2];
  const offsetMm = Math.hypot(perpX, perpY, perpZ);

  let axisLine: string | null = null;
  if (tiltDeg > 1) {
    const shown = tiltDeg >= 1.5 ? String(Math.round(tiltDeg)) : tiltDeg.toFixed(1);
    axisLine = `${innerName} turns ${shown}° off ${bearingName}'s axis.`;
  } else if (offsetMm > 0.05) {
    axisLine = `${innerName}'s hinge sits ${offsetMm.toFixed(2)} mm off ${bearingName}'s axis.`;
  }
  return { tiltDeg, offsetMm, axisSign, axisLine };
}

/** Ready-to-send `model_place` call that creates a coaxial hinge on `inner` at the bearing's centre & +Z axis. */
export function makeBearingHingeOffer(
  bearingPose: Affine,
  bearingWidth: number,
  innerId: string,
  innerPose: Affine,
): MakeHingeOffer {
  const rel = relativePose(innerPose, bearingPose);
  const p = applyPose(rel, [0, 0, bearingWidth * 0.5]);
  const a = unit(turnDir(rel, [0, 0, 1]));
  return {
    tool: "model_place",
    input: {
      object: innerId,
      joint: {
        kind: "hinge",
        pivot: [round(p[0], 4), round(p[1], 4), round(p[2], 4)],
        axis: [round(a[0], 6), round(a[1], 6), round(a[2], 6)],
      },
    },
  };
}

/**
 * Solve one seated bearing from the assembly's solved world poses (as Pose draws them, never `modelPoseOf`).
 * Updates `unwrap` in place when unwrapping is used.
 */
export function solveBearingSeat(
  assembly: Assembly,
  seat: BearingSeat,
  poses: ReadonlyMap<string, Affine>,
  params: BearingParams,
  names: (id: string) => string,
  unwrap?: BearingUnwrapState,
): SolvedBearing {
  const kin = bearingKinematics(params);
  const bearingPose = poses.get(seat.bearing) ?? IDENTITY_POSE;
  const innerPose = poses.get(seat.inner) ?? IDENTITY_POSE;
  const bearingMember = assembly.members.find((m) => m.object === seat.bearing);
  const innerMember = assembly.members.find((m) => m.object === seat.inner);

  let fromCoaxialHinge = false;
  let axisTiltDeg: number | null = null;
  let axisOffsetMm: number | null = null;
  let axisLine: string | null = null;
  let innerAngleDeg: number;

  if (innerMember?.joint?.kind === "hinge") {
    const mis = bearingAxisMisalignment(
      bearingPose,
      params.width,
      innerPose,
      innerMember.joint,
      names(seat.bearing),
      names(seat.inner),
    );
    axisTiltDeg = mis.tiltDeg;
    axisOffsetMm = mis.offsetMm;
    axisLine = mis.axisLine;

    // When `inner`'s own hinge is coaxial with the bearing (within 1°) and shares the bearing's housing frame
    // (same parent, so the parent's rotation cancels), use the hinge's unwrapped typed angle directly.
    const sameHousing = bearingMember?.parent === innerMember.parent;
    if (mis.tiltDeg <= 1 && sameHousing) {
      fromCoaxialHinge = true;
      innerAngleDeg = mis.axisSign * jointAt(innerMember.joint);
      if (unwrap) unwrap.set(seat.id, innerAngleDeg);
    } else {
      const wrapped = relativeBearingAngleDeg(bearingPose, innerPose, seat.restDeg);
      innerAngleDeg = unwrapAngleDeg(wrapped, unwrap?.get(seat.id));
      if (unwrap) unwrap.set(seat.id, innerAngleDeg);
    }
  } else {
    const wrapped = relativeBearingAngleDeg(bearingPose, innerPose, seat.restDeg);
    innerAngleDeg = unwrapAngleDeg(wrapped, unwrap?.get(seat.id));
    if (unwrap) unwrap.set(seat.id, innerAngleDeg);
  }

  const cageAngleDeg = kin.cageRatioInner * innerAngleDeg;
  const ballSpinDeg = -kin.ballSpinRatio * innerAngleDeg;
  const makeHinge = !innerMember?.joint
    ? makeBearingHingeOffer(bearingPose, params.width, seat.inner, innerPose)
    : null;

  const isOverride = isValidBearingFrictionMu(seat.frictionMu);
  const frictionMu: number = isValidBearingFrictionMu(seat.frictionMu) ? seat.frictionMu : defaultBearingFrictionMu(params);
  const frictionSource: "default" | "override" = isOverride ? "override" : "default";

  return {
    id: seat.id,
    bearing: seat.bearing,
    inner: seat.inner,
    params,
    kinematics: kin,
    innerAngleDeg,
    cageAngleDeg,
    ballSpinDeg,
    fromCoaxialHinge,
    axisTiltDeg,
    axisOffsetMm,
    axisLine,
    makeHinge,
    frictionMu,
    frictionSource,
  };
}

/** Solve all seated bearings in an assembly using `solveAssembly` poses. */
export function solveBearings(
  assembly: Assembly,
  poseOf: PoseOf,
  bearingOf: BearingSpecOf,
  names: (id: string) => string,
  unwrap?: BearingUnwrapState,
): SolvedBearing[] {
  if (!assembly.bearings?.length) return [];
  const poses = solveAssembly(assembly, poseOf).poses;
  const out: SolvedBearing[] = [];
  for (const seat of assembly.bearings) {
    const params = bearingOf(seat.bearing);
    if (!params) continue;
    out.push(solveBearingSeat(assembly, seat, poses, params, names, unwrap));
  }
  return out;
}

/** A seated bearing as an export writes it: its cage turned on by the shaft, from the phase it was made at. */
export interface TurnedBearing {
  params: BearingParams;
  phase: number;
  cageAngleDeg: number;
}

/** Each seated bearing of `assembly`, by its part: as a frame solved them (`solved`), or as the poses put them. */
export function turnedBearings(
  assembly: Assembly,
  poseOf: PoseOf,
  bearingOf: BearingSpecOf,
  names: (id: string) => string,
  unwrap: ReadonlyMap<string, number> | undefined,
  solved?: ReadonlyMap<string, { cageAngleDeg: number }>,
): Map<string, TurnedBearing> {
  const out = new Map<string, TurnedBearing>();
  const put = (part: string, params: BearingParams, cageAngleDeg: number) => out.set(part, { params, phase: params.phase + cageAngleDeg, cageAngleDeg });
  if (solved?.size) {
    for (const { bearing } of assembly.bearings ?? []) {
      const at = solved.get(bearing);
      const params = bearingOf(bearing);
      if (at && params) put(bearing, params, at.cageAngleDeg);
    }
  } else for (const row of solveBearings(assembly, poseOf, bearingOf, names, unwrap && new Map(unwrap))) put(row.bearing, row.params, row.cageAngleDeg);
  return out;
}

/** The root a turned bearing's solid is built from. A catalogue roller's sizes come from its row. */
export function turnedBearingRoot({ params: p, phase }: TurnedBearing): PrimitiveSpec {
  const listed = p.rolling === "roller" && p.name !== "custom";
  return {
    primitive: "part",
    partKind: "bearing",
    rolling: p.rolling,
    ...(p.form ? { form: p.form } : {}),
    nominal: p.name,
    height: listed ? 0 : p.width,
    ...(listed ? {} : { bore: p.bore, diameter: p.outer, elementCount: p.elementCount, elementDiameter: p.elementDiameter, ...(p.elementLength !== undefined ? { elementLength: p.elementLength } : {}) }),
    variant: p.variant,
    ...(p.rolling === "ball" ? { shields: p.shields } : {}),
    cage: p.cage,
    phase,
    origin: [0, 0, 0],
    size: [0, 0, 0],
    radius: 0,
    turn: [0, 0, 0],
  };
}

/** Next unused bearing seat id (`brg_1`, `brg_2`, ...) in `assembly`. */
function freshBearingSeatId(assembly: Assembly): string {
  const used = new Set((assembly.bearings ?? []).map((row) => row.id));
  let n = 1;
  while (used.has(`brg_${n}`)) n += 1;
  return `brg_${n}`;
}

/**
 * The rest angle of a new seat: the pose angle as it stands, so the seat reads 0. When the inner member's own hinge gives
 * the angle, the pose angle is made to agree with it, so a later change of joint does not turn the balls.
 */
function seatRestDeg(home: Assembly, seat: BearingSeat, params: BearingParams, poseOf: PoseOf, names: (id: string) => string): number {
  const poses = solveAssembly(home, poseOf).poses;
  const raw = relativeBearingAngleDeg(poses.get(seat.bearing) ?? IDENTITY_POSE, poses.get(seat.inner) ?? IDENTITY_POSE);
  const solved = solveBearingSeat(home, seat, poses, params, names);
  const rest = wrapDeg(raw - (solved.fromCoaxialHinge ? solved.innerAngleDeg : 0));
  return Math.abs(rest) < 1e-9 ? 0 : rest;
}

/**
 * Seat a ball bearing on an inner member (shaft or gear) in its assembly, returning a new `Assembly`
 * without mutating `assemblies`. Refusals match `docs/plan-bearings.md` §6 Q4 word for word.
 */
export function seatBearing(
  assemblies: readonly Assembly[],
  spec: { bearing: string; inner: string; frictionMu?: number | null },
  bearingOf: BearingSpecOf,
  names: (id: string) => string,
  poseOf: PoseOf,
  unwrap?: BearingUnwrapState,
): { assembly: Assembly; seat: BearingSeat; solved: SolvedBearing } | { reason: string } {
  const { bearing, inner, frictionMu } = spec;
  if (frictionMu !== undefined && frictionMu !== null && !isValidBearingFrictionMu(frictionMu)) {
    return { reason: "Bearing frictionMu must be a finite number from 0 to 0.05." };
  }
  const bearingName = names(bearing);
  const innerName = names(inner);
  const params = bearingOf(bearing);
  if (!params) {
    return { reason: `${bearingName} is not a bearing: make one with New solid → Part → Ball bearing.` };
  }
  if (bearing === inner) {
    return { reason: `A bearing cannot seat on itself: pick the shaft or gear on its bore.` };
  }
  const home = assemblyOf(assemblies, bearing);
  if (!home) {
    return { reason: "Link the bearing to its housing first." };
  }
  const bearingMember = home.members.find((m) => m.object === bearing);
  if (bearingMember?.joint) {
    const verb = bearingMember.joint.kind === "hinge" ? "turns on a hinge" : "has a joint";
    return { reason: `${bearingName} ${verb}: a seated bearing sits in its housing with no joint.` };
  }
  const innerMember = home.members.find((m) => m.object === inner);
  if (!innerMember) {
    return { reason: `${innerName} is not in ${home.name}: link it to the same assembly first.` };
  }
  const existing = (home.bearings ?? []).find((row) => row.bearing === bearing);
  const nextMu = frictionMu === null ? undefined : frictionMu !== undefined ? frictionMu : existing?.frictionMu;
  // Seated again on the same member (a new friction value), the bearing keeps its angle. On another one it starts anew.
  const kept = existing?.inner === inner ? existing : undefined;
  const id = existing ? existing.id : freshBearingSeatId(home);
  if (!kept) unwrap?.delete(id);
  const restDeg = kept ? kept.restDeg ?? 0 : seatRestDeg(home, { id, bearing, inner }, params, poseOf, names);
  const seat: BearingSeat = {
    id,
    bearing,
    inner,
    ...(nextMu !== undefined ? { frictionMu: nextMu } : {}),
    ...(restDeg !== 0 ? { restDeg } : {}),
  };
  const nextBearings = existing
    ? (home.bearings ?? []).map((row) => (row.bearing === bearing ? seat : row))
    : [...(home.bearings ?? []), seat];
  const updated = withBearings(home, nextBearings);
  const poses = solveAssembly(updated, poseOf).poses;
  const solved = solveBearingSeat(updated, seat, poses, params, names, unwrap);
  return { assembly: updated, seat, solved };
}

/** Remove a bearing's seat from `assembly`, returning a new `Assembly` without mutating in place. */
export function removeBearingSeat(
  assembly: Assembly,
  bearing: string,
  names: (id: string) => string,
): { assembly: Assembly; removed: BearingSeat } | { reason: string } {
  const existing = (assembly.bearings ?? []).find((row) => row.bearing === bearing);
  if (!existing) {
    return { reason: `${names(bearing)} is not seated on a shaft.` };
  }
  const remaining = (assembly.bearings ?? []).filter((row) => row.bearing !== bearing);
  return { assembly: withBearings(assembly, remaining), removed: existing };
}

/** Format a solved bearing seat for MCP `model_place` replies (§2 B4, §3 B5, §7). */
export function bearingSeatReply(solved: SolvedBearing, names: (id: string) => string): Record<string, unknown> {
  const kin = solved.kinematics;
  return {
    id: solved.id,
    bearing: solved.bearing,
    bearingName: names(solved.bearing),
    inner: solved.inner,
    innerName: names(solved.inner),
    size: solved.params.name,
    bore: solved.params.bore,
    outer: solved.params.outer,
    width: solved.params.width,
    elementCount: solved.params.elementCount,
    elementDiameter: solved.params.elementDiameter,
    pitchDiameter: round(kin.pitchDiameter, 4),
    gamma: round(kin.gamma, 4),
    cageRatio: round(kin.cageRatioInner, 4),
    ftfOrder: round(kin.ftfOrder, 4),
    bpfoOrder: round(kin.bpfoOrder, 4),
    bpfiOrder: round(kin.bpfiOrder, 4),
    bsfOrder: round(kin.bsfOrder, 4),
    innerAngleDeg: round(solved.innerAngleDeg, 3),
    cageAngleDeg: round(solved.cageAngleDeg, 3),
    ballSpinDeg: round(solved.ballSpinDeg, 3),
    frictionMu: solved.frictionMu,
    frictionSource: solved.frictionSource,
    ...(solved.axisLine ? { axisLine: solved.axisLine } : {}),
    ...(solved.makeHinge ? { makeHinge: solved.makeHinge } : {}),
  };
}
