/**
 * Zero-allocation GPU-instanced bearing rig math and cached component meshes for Pose
 * (`docs/plan-bearings.md` §4 B6 & §13 B13 "Turning").
 *
 * Every element instance is placed directly from the `part.matrix` that `assembledParts(...)`
 * gives the bearing (carrying bed placement, joints, scene shift, and the frame) — never `modelPoseOf`.
 * Element geometries are keyed on `rolling` (balls by diameter; rollers and needles by diameter + length).
 */
import { bearingComponentMeshes, bearingPitchDiameter, type BearingParams } from "./model-bearing.ts";
import type { Affine } from "./model-space.ts";

const DEG_TO_RAD = Math.PI / 180;

/** One seated bearing's live draw state for `PoseView.setScene`. */
export interface PoseBearingDraw {
  /** Plate object id of the bearing part. */
  id: string;
  /** Bearing seat id (`brg_1`, ...). */
  seatId: string;
  /** Plate object id of the inner member. */
  inner: string;
  params: BearingParams;
  /** Unwrapped inner ring angle relative to the bearing about bearing +Z, degrees. */
  innerAngleDeg: number;
  /** Cage orbit angle relative to the bearing, degrees: (1 − γ)/2 · innerAngleDeg. */
  cageAngleDeg: number;
  /** Ball spin angle relative to the cage, degrees. */
  ballSpinDeg: number;
}

/** Cache key for one rolling element geometry (keyed on `rolling` + diameter, plus length for rollers/needles, per §13 B13). */
export function elementGeometryKey(params: BearingParams): string {
  if (params.rolling === "ball") return `ball:${params.elementDiameter.toFixed(4)}`;
  const len = params.elementLength ?? params.elementDiameter;
  return `${params.rolling}:${params.elementDiameter.toFixed(4)}:${len.toFixed(4)}`;
}

/** Cache key for the bearing's static rings (+ shields / washer) and optional cage meshes. */
export function bearingComponentKey(params: BearingParams): string {
  const pitch = bearingPitchDiameter(params);
  const len = params.elementLength ?? 0;
  const form = params.form ?? "";
  return `${params.rolling}:${form}:${params.bore.toFixed(3)}:${params.outer.toFixed(3)}:${params.width.toFixed(3)}:${pitch.toFixed(4)}:${params.elementCount}:${params.elementDiameter.toFixed(4)}:${len.toFixed(4)}:${params.shields}:${params.cage ? 1 : 0}`;
}

export interface CachedBearingParts {
  /** Static inner + outer rings (+ optional shields) in bearing local frame. */
  rings: Float32Array;
  /** Retainer cage mesh in bearing local frame (base phase 0), or null when `cage === false`. */
  cage: Float32Array | null;
  /** Single rolling element mesh centred at origin in its local frame. */
  element: Float32Array;
}

const componentCache = new Map<string, CachedBearingParts>();
const elementCache = new Map<string, Float32Array>();

/** Cached rings (+ shields), cage, and single-element triangle soups for a bearing's dimensions. */
export function cachedBearingParts(params: BearingParams): CachedBearingParts {
  const key = bearingComponentKey(params);
  let hit = componentCache.get(key);
  if (hit) return hit;
  // Build component meshes at phase = 0 so the cage rotates cleanly via its world matrix.
  const comps = bearingComponentMeshes({ ...params, phase: 0 }, false);
  // HK and RNA run on the shaft: their static ring mesh is only the cup/outer ring.
  const innerRace = params.rolling === "needle" && params.form !== "na" ? null : comps.innerRace;
  const ringLen =
    (innerRace ? innerRace.length : 0) +
    comps.outerRace.length +
    (comps.shields ? comps.shields.length : 0) +
    (comps.washer ? comps.washer.length : 0);
  const rings = new Float32Array(ringLen);
  let off = 0;
  if (innerRace) {
    rings.set(innerRace, off);
    off += innerRace.length;
  }
  rings.set(comps.outerRace, off);
  off += comps.outerRace.length;
  if (comps.shields) {
    rings.set(comps.shields, off);
    off += comps.shields.length;
  }
  if (comps.washer) rings.set(comps.washer, off);

  const eKey = elementGeometryKey(params);
  let element = elementCache.get(eKey);
  if (!element) {
    // The shared component slot carries the needle mesher's +Z cylinder for rolling:
    // needle (and the roller cylinder for rolling: roller), centred at the origin.
    element = comps.ball;
    elementCache.set(eKey, element);
  }
  hit = { rings, cage: comps.cage, element };
  if (componentCache.size > 64) componentCache.clear();
  componentCache.set(key, hit);
  return hit;
}

/**
 * Zero-allocation instance matrix writer: writes `params.elementCount` column-major 4×4 matrices
 * (16 floats each, matching `THREE.InstancedMesh.instanceMatrix.array`) starting at `offsetFloats`.
 *
 * Element `k` sits at orbit angle `phi_k = phase0 + cageAngle + k · 360/N` on the pitch circle
 * `(Rm·cos(phi_k), Rm·sin(phi_k), width/2)` in the bearing's frame, spun by `ballSpinDeg` about
 * its local +Z, then transformed by `partMatrix` (from `assembledParts`).
 */
export function writeBearingElementMatrices(
  out: Float32Array,
  offsetFloats: number,
  partMatrix: Affine,
  params: BearingParams,
  cageAngleDeg: number,
  ballSpinDeg: number,
): void {
  const n = params.elementCount;
  const rm = bearingPitchDiameter(params) * 0.5;
  const zMid = params.width * 0.5;
  const pitchRad = (2 * Math.PI) / n;
  const phi0 = (params.phase + cageAngleDeg) * DEG_TO_RAD;
  const spinRad = ballSpinDeg * DEG_TO_RAD;

  const pm = partMatrix.m;
  const pt = partMatrix.t;
  const pm0 = pm[0]!, pm1 = pm[1]!, pm2 = pm[2]!;
  const pm3 = pm[3]!, pm4 = pm[4]!, pm5 = pm[5]!;
  const pm6 = pm[6]!, pm7 = pm[7]!, pm8 = pm[8]!;
  const pt0 = pt[0]!, pt1 = pt[1]!, pt2 = pt[2]!;

  // Precomputed zMid contribution in world space: partMatrix.m * [0, 0, zMid] + partMatrix.t
  const baseX = pm2 * zMid + pt0;
  const baseY = pm5 * zMid + pt1;
  const baseZ = pm8 * zMid + pt2;

  const cSpin = Math.cos(spinRad);
  const sSpin = Math.sin(spinRad);
  const dCos = Math.cos(pitchRad);
  const dSin = Math.sin(pitchRad);
  let cPhi = Math.cos(phi0);
  let sPhi = Math.sin(phi0);

  let ptr = offsetFloats;
  for (let k = 0; k < n; k++) {
    const lx = rm * cPhi;
    const ly = rm * sPhi;

    // Combined local rotation Rz(phi_k + spinRad)
    const cRot = cPhi * cSpin - sPhi * sSpin;
    const sRot = sPhi * cSpin + cPhi * sSpin;

    // Column 0: partMatrix.m * [cRot, sRot, 0]
    out[ptr++] = pm0 * cRot + pm1 * sRot;
    out[ptr++] = pm3 * cRot + pm4 * sRot;
    out[ptr++] = pm6 * cRot + pm7 * sRot;
    out[ptr++] = 0;

    // Column 1: partMatrix.m * [-sRot, cRot, 0]
    out[ptr++] = -pm0 * sRot + pm1 * cRot;
    out[ptr++] = -pm3 * sRot + pm4 * cRot;
    out[ptr++] = -pm6 * sRot + pm7 * cRot;
    out[ptr++] = 0;

    // Column 2: partMatrix.m * [0, 0, 1]
    out[ptr++] = pm2;
    out[ptr++] = pm5;
    out[ptr++] = pm8;
    out[ptr++] = 0;

    // Column 3: partMatrix * [lx, ly, zMid, 1]
    out[ptr++] = pm0 * lx + pm1 * ly + baseX;
    out[ptr++] = pm3 * lx + pm4 * ly + baseY;
    out[ptr++] = pm6 * lx + pm7 * ly + baseZ;
    out[ptr++] = 1;

    // Incremental angle step (cos/sin recurrence, zero trig calls in the loop)
    const nextC = cPhi * dCos - sPhi * dSin;
    const nextS = sPhi * dCos + cPhi * dSin;
    cPhi = nextC;
    sPhi = nextS;
  }
}

/** World affine for a bearing's cage mesh: `partMatrix * Rz(phase0 + cageAngle)`. */
export function bearingCageMatrix(partMatrix: Affine, phase0Deg: number, cageAngleDeg: number): Affine {
  const rad = (phase0Deg + cageAngleDeg) * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const pm = partMatrix.m;
  return {
    m: [
      pm[0]! * c + pm[1]! * s, -pm[0]! * s + pm[1]! * c, pm[2]!,
      pm[3]! * c + pm[4]! * s, -pm[3]! * s + pm[4]! * c, pm[5]!,
      pm[6]! * c + pm[7]! * s, -pm[6]! * s + pm[7]! * c, pm[8]!,
    ],
    t: [partMatrix.t[0]!, partMatrix.t[1]!, partMatrix.t[2]!],
  };
}
