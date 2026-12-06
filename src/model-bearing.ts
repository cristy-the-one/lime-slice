/**
 * Native deep-groove ball bearing specification, shared catalogue table
 * (`crates/lime-model-occt/data/bearings.json`), exact epicyclic rolling kinematics,
 * and fast closed procedural ghost mesh builder (`docs/plan-bearings.md` §2 B1–B4).
 *
 * Coordinate convention (matches `crates/lime-model-occt/src/tree/part.rs`):
 *   - Bearing axis is +Z, base at z = 0, top at z = width (centred in X, Y at (0, 0, width / 2)).
 *   - Pitch circle lies in z = width / 2 with radius Rm = (bore + outer) / 4.
 *   - Reference rings have groove conformity 0.52·db centred so the balls touch both grooves
 *     at r_in_bot = Rm − rb and r_out_bot = Rm + rb (zero radial clearance).
 *
 * Exact no-slip epicyclic rolling kinematics (α = 0 deep groove):
 *   γ = db / Dm
 *   ωc = ((1 − γ) / 2)·ωi + ((1 + γ) / 2)·ωo
 *   ωb_rel = (Dm / (2·db))·(1 − γ²)·(ωo − ωi)
 *   Defect orders (multiples of shaft speed, outer ring still):
 *     FTF  = (1 − γ) / 2
 *     BPFO = (N / 2)·(1 − γ)
 *     BPFI = (N / 2)·(1 + γ)
 *     BSF  = (Dm / (2·db))·(1 − γ²)
 */

import rawTable from "../crates/lime-model-occt/data/bearings.json" with { type: "json" };

export type BearingRolling = "ball" | "roller" | "needle";
export type BearingVariant = "reference" | "print";
export type BearingShields = "none" | "both";

/** One row of the shared bearing table (`crates/lime-model-occt/data/bearings.json`). */
export interface BearingRow {
  readonly name: string;
  readonly bore: number;
  readonly outer: number;
  /** Shielded (ZZ) width, mm. */
  readonly width: number;
  /** Open width, mm, when narrower than shielded width (used when shields is "none"). */
  readonly openWidth?: number;
  readonly elementCount: number;
  readonly elementDiameter: number;
  readonly source: string;
}

export const BEARING_TABLE: readonly BearingRow[] = rawTable as readonly BearingRow[];

export const BEARING_DESIGNATIONS: readonly string[] = BEARING_TABLE.map((row) => row.name);

export const DEFAULT_BEARING_NAME = "608";

/** Look up a standard bearing row by name (case-insensitive). */
export function bearingRow(name: string | undefined): BearingRow | undefined {
  if (!name) return undefined;
  const key = name.trim().toUpperCase();
  return BEARING_TABLE.find((row) => row.name.toUpperCase() === key);
}

/** Derived element diameter when a custom size or unsourced row omits `elementDiameter` (§2 B3). */
export function derivedBallDiameter(bore: number, outer: number): number {
  return Math.round(0.3 * (outer - bore) * 1000) / 1000;
}

/** Raw input fields accepted from Solid, UI, or MCP. */
export interface BearingInput {
  /** Rolling element kind: "ball" (default), "roller", or "needle" (§13 B10). */
  rolling?: string;
  /** Size name (e.g. "608", "625", "MR85", "6202") or "custom". Defaults to "608". */
  nominal?: string;
  /** Bore diameter d, mm. Overrides the table when positive. */
  bore?: number;
  /** Outer diameter D, mm. Overrides the table when positive. */
  diameter?: number;
  /** Axial width W, mm (`height` on Solid). 0 or absent uses table row (openWidth when shields is "none"). */
  width?: number;
  /** Variant: "reference" (default) or "print". */
  variant?: string;
  /** Shields: "none" (default) or "both". */
  shields?: string;
  /** Whether a ribbon cage is included. Default true. */
  cage?: boolean;
  /** Number of rolling elements N. Overrides the table when positive. */
  elementCount?: number;
  /** Rolling element diameter Dw, mm. Overrides the table when positive. */
  elementDiameter?: number;
  /** Radial clearance per side, mm (print variant only). */
  clearance?: number;
  /** Element/cage orbit phase in degrees (default 0). */
  phase?: number;
}

/** Validated, fully-resolved bearing parameters. */
export interface BearingParams {
  name: string;
  rolling: BearingRolling;
  bore: number;
  outer: number;
  width: number;
  variant: BearingVariant;
  shields: BearingShields;
  cage: boolean;
  elementCount: number;
  elementDiameter: number;
  phase: number;
  source: string;
}

/** Exact precomputed geometric & epicyclic kinematic ratios/orders (§2 B4). */
export interface BearingKinematics {
  /** Pitch diameter Dm = (bore + outer) / 2, mm. */
  pitchDiameter: number;
  /** Pitch radius Rm = Dm / 2, mm. */
  pitchRadius: number;
  /** Element radius rb = elementDiameter / 2, mm. */
  ballRadius: number;
  /** Groove arc radius rg = 0.52 · db, mm. */
  grooveRadius: number;
  /** Inner ring groove bottom radius Rm − rb, mm (exact ball contact). */
  innerGrooveBotR: number;
  /** Outer ring groove bottom radius Rm + rb, mm (exact ball contact). */
  outerGrooveBotR: number;
  /** Inner ring shoulder radius, mm. */
  innerShoulderR: number;
  /** Outer ring shoulder radius, mm. */
  outerShoulderR: number;
  /** Dimensionless epicyclic geometry factor γ = db / Dm (α = 0). */
  gamma: number;
  /** Cage orbit ratio per unit inner-ring turn (outer fixed): (1 − γ) / 2. */
  cageRatioInner: number;
  /** Cage orbit ratio per unit outer-ring turn (inner fixed): (1 + γ) / 2. */
  cageRatioOuter: number;
  /** Ball spin ratio relative to cage per unit (ωo − ωi): (Dm / (2·db)) · (1 − γ²). */
  ballSpinRatio: number;
  /** Defect frequency orders (multiples of shaft speed, outer ring fixed). */
  ftfOrder: number;
  bpfoOrder: number;
  bpfiOrder: number;
  bsfOrder: number;
  /** Maximum balls that fit around the pitch circle: floor(π · Dm · 0.9 / db). */
  maxBalls: number;
  /** Circumferential ball-to-ball angular pitch, rad (2π / N). */
  ballPitchRad: number;
}

function minRingWall(variant: BearingVariant): number {
  return variant === "print" ? 0.35 : 0.2;
}

/** Resolve and validate bearing parameters, matching `crates/lime-model-occt/src/tree/part.rs` exactly. */
export function resolveBearing(input: BearingInput = {}): BearingParams | { reason: string } {
  const rollingStr = (input.rolling ?? "").trim() || "ball";
  if (rollingStr === "roller" || rollingStr === "needle") {
    return { reason: "Roller and needle bearings are not built yet." };
  }
  if (rollingStr !== "ball") {
    return { reason: "Bearing rolling element is ball, roller, or needle." };
  }
  const variantStr = (input.variant ?? "").trim() || "reference";
  if (variantStr === "print") {
    return { reason: 'Print-in-place bearings are not available yet. Use variant "reference".' };
  }
  if (variantStr !== "reference") {
    return { reason: "Bearing variant is reference or print." };
  }
  if (input.clearance !== undefined) {
    return { reason: "Reference bearings have zero radial clearance; clearance is for the print variant." };
  }
  const shieldsStr = (input.shields ?? "").trim() || "none";
  if (shieldsStr !== "none" && shieldsStr !== "both") {
    return { reason: "Bearing shields are none or both." };
  }
  const shields: BearingShields = shieldsStr;
  const cage = input.cage ?? true;
  const phase = input.phase ?? 0;
  if (!Number.isFinite(phase)) {
    return { reason: "Bearing phase must be a finite angle in degrees." };
  }

  const rawNom = (input.nominal ?? "").trim() || DEFAULT_BEARING_NAME;
  const isCustom = rawNom.toLowerCase() === "custom";
  const row = isCustom ? BEARING_TABLE[0]! : bearingRow(rawNom);
  if (!row) {
    return { reason: `Unknown bearing size "${rawNom}". Pick a standard size (such as 608, 625, MR85, 6202) or custom.` };
  }

  const bore = input.bore !== undefined && input.bore > 0 ? input.bore : row.bore;
  const outer = input.diameter !== undefined && input.diameter > 0 ? input.diameter : row.outer;
  const defaultWidth = shields === "none" ? (row.openWidth ?? row.width) : row.width;
  const width = input.width !== undefined && input.width > 0 ? input.width : defaultWidth;

  if (!Number.isFinite(bore) || bore < 1 || bore > 300) {
    return { reason: "Bearing bore must be between 1 and 300 mm." };
  }
  if (!Number.isFinite(outer) || outer < bore + 2 - 1e-9 || outer > 500) {
    return { reason: `Bearing outer diameter must be at least ${(bore + 2).toFixed(1)} mm and at most 500 mm.` };
  }
  if (!Number.isFinite(width) || width < 1.5 || width > 200) {
    return { reason: "Bearing width must be between 1.5 and 200 mm." };
  }

  const radialSpan = (outer - bore) * 0.5;
  const hasCustomElemD = input.elementDiameter !== undefined && input.elementDiameter > 0;
  const elementDiameter = hasCustomElemD
    ? input.elementDiameter!
    : !isCustom && input.bore === undefined && input.diameter === undefined
      ? row.elementDiameter
      : derivedBallDiameter(bore, outer);

  if (!Number.isFinite(elementDiameter) || elementDiameter < 0.5) {
    return { reason: "Ball diameter must be at least 0.5 mm." };
  }
  const minWall = minRingWall(variantStr);
  if ((radialSpan - elementDiameter) * 0.5 < minWall - 1e-6) {
    const maxBall = Math.floor((radialSpan - 2 * minWall) * 1000) / 1000;
    return { reason: `Balls of ${elementDiameter.toFixed(3)} mm leave less than ${minWall} mm of ring wall: use at most ${maxBall.toFixed(3)} mm.` };
  }
  if (elementDiameter > width - 0.3 + 1e-6) {
    const maxBallW = Math.floor((width - 0.3) * 1000) / 1000;
    return { reason: `Balls of ${elementDiameter.toFixed(3)} mm exceed the ${width.toFixed(1)} mm width: use at most ${maxBallW.toFixed(3)} mm.` };
  }

  const pitchDiameter = (bore + outer) * 0.5;
  const maxElements = Math.max(3, Math.floor((Math.PI * pitchDiameter * 0.9) / elementDiameter));
  const rawCount =
    input.elementCount !== undefined && input.elementCount > 0
      ? input.elementCount
      : !isCustom && input.bore === undefined && input.diameter === undefined && !hasCustomElemD
        ? row.elementCount
        : Math.max(6, Math.min(maxElements, Math.floor((maxElements * 2) / 3)));

  if (!Number.isFinite(rawCount) || Math.abs(rawCount - Math.round(rawCount)) > 1e-9) {
    return { reason: "Bearing ball count must be a whole number." };
  }
  const elementCount = Math.round(rawCount);
  if (elementCount < 3) {
    return { reason: "A ball bearing needs at least 3 balls." };
  }
  if (elementCount > maxElements) {
    return { reason: `At most ${maxElements} balls of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle.` };
  }

  const matchesRow =
    !isCustom &&
    Math.abs(bore - row.bore) <= 1e-6 &&
    Math.abs(outer - row.outer) <= 1e-6 &&
    Math.abs(width - defaultWidth) <= 1e-6 &&
    elementCount === row.elementCount &&
    Math.abs(elementDiameter - row.elementDiameter) <= 1e-6;

  return {
    name: matchesRow ? row.name : "custom",
    rolling: "ball",
    bore,
    outer,
    width,
    variant: "reference",
    shields,
    cage,
    elementCount,
    elementDiameter,
    phase,
    source: matchesRow ? row.source : "derived",
  };
}

/** Exact ring profile dimensions matching `build_bearing` in `crates/lime-model-occt/src/tree/part.rs`. */
export interface RingLayout {
  rBore: number;
  rOut: number;
  pitchR: number;
  ballR: number;
  rg: number;
  rInBot: number;
  rOutBot: number;
  rGIn: number;
  rGOut: number;
  rInSh: number;
  rOutSh: number;
  dzIn: number;
  dzOut: number;
  chamfer: number;
  halfW: number;
}

export function ringLayout(p: BearingParams): RingLayout {
  const rBore = p.bore * 0.5;
  const rOut = p.outer * 0.5;
  const pitchR = (p.bore + p.outer) * 0.25;
  const ballR = p.elementDiameter * 0.5;
  const rg = 0.52 * p.elementDiameter;
  const rInBot = pitchR - ballR;
  const rOutBot = pitchR + ballR;
  const rGIn = rInBot + rg;
  const rGOut = rOutBot - rg;

  let rInSh = Math.min(rInBot + 0.2 * p.elementDiameter, pitchR - 0.15 * p.elementDiameter);
  let rOutSh = Math.max(rOutBot - 0.2 * p.elementDiameter, pitchR + 0.15 * p.elementDiameter);
  const halfW = p.width * 0.5;
  const chamfer = Math.min(
    Math.max(0.1, Math.min(0.3, 0.04 * p.width)),
    (rInSh - rBore) * 0.2,
    (rOut - rOutSh) * 0.2,
    p.width * 0.12,
  );
  const maxDz = Math.max(0.15, halfW - chamfer - 0.08);
  const drIn = Math.max(0, rGIn - rInSh);
  const dzIn = Math.min(maxDz, Math.sqrt(Math.max(0.01, rg * rg - drIn * drIn)));
  rInSh = rGIn - Math.sqrt(Math.max(0, rg * rg - dzIn * dzIn));

  const drOut = Math.max(0, rOutSh - rGOut);
  const dzOut = Math.min(maxDz, Math.sqrt(Math.max(0.01, rg * rg - drOut * drOut)));
  rOutSh = rGOut + Math.sqrt(Math.max(0, rg * rg - dzOut * dzOut));

  return { rBore, rOut, pitchR, ballR, rg, rInBot, rOutBot, rGIn, rGOut, rInSh, rOutSh, dzIn, dzOut, chamfer, halfW };
}

/** Precompute all exact geometric & epicyclic kinematic ratios/orders (§2 B4). */
export function bearingKinematics(p: BearingParams): BearingKinematics {
  const lay = ringLayout(p);
  const pitchDiameter = (p.bore + p.outer) * 0.5;
  const gamma = p.elementDiameter / pitchDiameter;
  const cageRatioInner = (1 - gamma) * 0.5;
  const cageRatioOuter = (1 + gamma) * 0.5;
  const ballSpinRatio = (pitchDiameter / (2 * p.elementDiameter)) * (1 - gamma * gamma);
  const maxBalls = Math.max(3, Math.floor((Math.PI * pitchDiameter * 0.9) / p.elementDiameter));

  return {
    pitchDiameter,
    pitchRadius: lay.pitchR,
    ballRadius: lay.ballR,
    grooveRadius: lay.rg,
    innerGrooveBotR: lay.rInBot,
    outerGrooveBotR: lay.rOutBot,
    innerShoulderR: lay.rInSh,
    outerShoulderR: lay.rOutSh,
    gamma,
    cageRatioInner,
    cageRatioOuter,
    ballSpinRatio,
    ftfOrder: cageRatioInner,
    bpfoOrder: (p.elementCount * (1 - gamma)) * 0.5,
    bpfiOrder: (p.elementCount * (1 + gamma)) * 0.5,
    bsfOrder: ballSpinRatio,
    maxBalls,
    ballPitchRad: (2 * Math.PI) / p.elementCount,
  };
}

/** Characteristic bearing defect / pass frequencies (Hz) at given inner & outer angular speeds (rad/s). */
export interface BearingFrequencies {
  ftfHz: number;
  bpfoHz: number;
  bpfiHz: number;
  bsfHz: number;
  cageOmega: number;
  ballSpinOmega: number;
}

export function bearingFrequencies(
  params: BearingParams,
  kin: BearingKinematics,
  innerOmegaRadS: number,
  outerOmegaRadS: number,
): BearingFrequencies {
  const cageOmega = kin.cageRatioInner * innerOmegaRadS + kin.cageRatioOuter * outerOmegaRadS;
  const ballSpinOmega = kin.ballSpinRatio * (outerOmegaRadS - innerOmegaRadS);
  const inv2Pi = 1 / (2 * Math.PI);
  return {
    ftfHz: Math.abs(cageOmega) * inv2Pi,
    bpfoHz: params.elementCount * Math.abs(cageOmega - outerOmegaRadS) * inv2Pi,
    bpfiHz: params.elementCount * Math.abs(innerOmegaRadS - cageOmega) * inv2Pi,
    bsfHz: Math.abs(ballSpinOmega) * inv2Pi,
    cageOmega,
    ballSpinOmega,
  };
}

/**
 * Exact revolved-ring procedural mesh builder (closed, outward-facing triangles).
 * Profile is a closed CCW loop of (r, z) points in the (r, z) half-plane.
 */
function buildRevolvedMesh(profile: readonly [number, number][], radialSegments: number): Float32Array {
  const m = profile.length;
  const out = new Float32Array(m * radialSegments * 18);
  const cos = new Float64Array(radialSegments + 1);
  const sin = new Float64Array(radialSegments + 1);
  for (let i = 0; i <= radialSegments; i++) {
    const a = (i / radialSegments) * Math.PI * 2;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  let ptr = 0;
  for (let i = 0; i < radialSegments; i++) {
    const c0 = cos[i]!, s0 = sin[i]!;
    const c1 = cos[i + 1]!, s1 = sin[i + 1]!;
    for (let j = 0; j < m; j++) {
      const [r0, z0] = profile[j]!;
      const [r1, z1] = profile[(j + 1) % m]!;
      const x00 = r0 * c0, y00 = r0 * s0;
      const x01 = r0 * c1, y01 = r0 * s1;
      const x10 = r1 * c0, y10 = r1 * s0;
      const x11 = r1 * c1, y11 = r1 * s1;
      out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z0;
      out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z0;
      out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z1;
      out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z0;
      out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z1;
      out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z1;
    }
  }
  return out;
}

function innerRaceProfile(p: BearingParams, lay: RingLayout, grooveSteps = 10): [number, number][] {
  const zMid = lay.halfW;
  const aMax = Math.asin(Math.min(1, lay.dzIn / lay.rg));
  const pts: [number, number][] = [
    [lay.rBore + lay.chamfer, 0],
    [lay.rInSh - lay.chamfer, 0],
    [lay.rInSh, lay.chamfer],
  ];
  for (let i = 0; i <= grooveSteps; i++) {
    const a = -aMax + (2 * aMax * i) / grooveSteps;
    pts.push([lay.rGIn - lay.rg * Math.cos(a), zMid + lay.rg * Math.sin(a)]);
  }
  pts.push(
    [lay.rInSh, p.width - lay.chamfer],
    [lay.rInSh - lay.chamfer, p.width],
    [lay.rBore + lay.chamfer, p.width],
    [lay.rBore, p.width - lay.chamfer],
    [lay.rBore, lay.chamfer],
  );
  return pts;
}

function outerRaceProfile(p: BearingParams, lay: RingLayout, grooveSteps = 10): [number, number][] {
  const zMid = lay.halfW;
  const aMax = Math.asin(Math.min(1, lay.dzOut / lay.rg));
  const pts: [number, number][] = [
    [lay.rOutSh + lay.chamfer, 0],
    [lay.rOut - lay.chamfer, 0],
    [lay.rOut, lay.chamfer],
    [lay.rOut, p.width - lay.chamfer],
    [lay.rOut - lay.chamfer, p.width],
    [lay.rOutSh + lay.chamfer, p.width],
    [lay.rOutSh, p.width - lay.chamfer],
  ];
  for (let i = 0; i <= grooveSteps; i++) {
    const a = aMax - (2 * aMax * i) / grooveSteps;
    pts.push([lay.rGOut + lay.rg * Math.cos(a), zMid + lay.rg * Math.sin(a)]);
  }
  pts.push([lay.rOutSh, lay.chamfer]);
  return pts;
}

function buildSphereMesh(r: number, lonSegs = 20, latSegs = 12): Float32Array {
  const out = new Float32Array(lonSegs * (latSegs - 1) * 18);
  let ptr = 0;
  for (let lat = 0; lat < latSegs; lat++) {
    const theta0 = (lat / latSegs) * Math.PI;
    const theta1 = ((lat + 1) / latSegs) * Math.PI;
    const sin0 = Math.sin(theta0), cos0 = Math.cos(theta0);
    const sin1 = Math.sin(theta1), cos1 = Math.cos(theta1);
    for (let lon = 0; lon < lonSegs; lon++) {
      const phi0 = (lon / lonSegs) * Math.PI * 2;
      const phi1 = ((lon + 1) / lonSegs) * Math.PI * 2;
      const c0 = Math.cos(phi0), s0 = Math.sin(phi0);
      const c1 = Math.cos(phi1), s1 = Math.sin(phi1);
      const x00 = r * sin0 * c0, y00 = r * sin0 * s0, z00 = r * cos0;
      const x01 = r * sin0 * c1, y01 = r * sin0 * s1, z01 = r * cos0;
      const x10 = r * sin1 * c0, y10 = r * sin1 * s0, z10 = r * cos1;
      const x11 = r * sin1 * c1, y11 = r * sin1 * s1, z11 = r * cos1;
      if (lat > 0) {
        out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z00;
        out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z10;
        out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z01;
      }
      if (lat < latSegs - 1) {
        out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z01;
        out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z10;
        out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z11;
      }
    }
  }
  return out.subarray(0, ptr);
}

/** Exact crown cage dimensions matching `bearing_cage_layout` in `crates/lime-model-occt/src/tree/part.rs`. */
export interface CageLayout {
  rIn: number;
  rOut: number;
  zLo: number;
  zHi: number;
  pocketR: number;
}

export function cageLayout(p: BearingParams, lay: RingLayout = ringLayout(p)): CageLayout | null {
  if (lay.rOutSh - lay.rInSh <= 0.3) return null;
  const shieldT = Math.max(0.2, Math.min(0.5, 0.06 * p.width));
  const cageT = Math.min(Math.max(0.18, Math.min(0.7, 0.16 * p.elementDiameter)), (lay.rOutSh - lay.rInSh) * 0.45);
  const pocketR = lay.ballR + 0.05;
  const hasShields = p.shields === "both";
  const maxZ = lay.halfW - (hasShields ? shieldT + 0.08 : 0.08);
  const crownExtra = Math.max(0.2, Math.min(0.45, 0.08 * p.elementDiameter));
  const zHi = Math.min(pocketR + crownExtra, maxZ);
  const zLo = Math.max(-0.3 * p.elementDiameter, -maxZ);
  if (zHi > pocketR + 0.08 && cageT > 0.15) {
    return {
      rIn: lay.pitchR - cageT * 0.5,
      rOut: lay.pitchR + cageT * 0.5,
      zLo,
      zHi,
      pocketR,
    };
  }
  return null;
}

function buildCrownCageMesh(p: BearingParams, lay: RingLayout, cl: CageLayout, ringSegs: number): Float32Array {
  const zMid = lay.halfW;
  // 1. Unbroken crown ring above the ball pockets (zMid + pocketR .. zMid + zHi)
  const crown = buildRevolvedMesh(
    [
      [cl.rIn, zMid + cl.pocketR],
      [cl.rOut, zMid + cl.pocketR],
      [cl.rOut, zMid + cl.zHi],
      [cl.rIn, zMid + cl.zHi],
    ],
    ringSegs,
  );
  // 2. N prongs between adjacent ball pockets (zMid + zLo .. zMid + pocketR)
  const phaseRad = (p.phase * Math.PI) / 180;
  const pitchRad = (2 * Math.PI) / p.elementCount;
  const halfPocketAngle = Math.asin(Math.min(0.95, cl.pocketR / lay.pitchR));
  const prongSpan = pitchRad - 2 * halfPocketAngle;
  if (prongSpan <= 0.02) return crown;

  const subSegs = 3;
  const z0 = zMid + cl.zLo;
  const z1 = zMid + cl.pocketR;
  const tris: number[] = [];
  const pushQuad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number]) => {
    tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    tris.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  };
  const pt = (r: number, ang: number, z: number): [number, number, number] => [r * Math.cos(ang), r * Math.sin(ang), z];

  for (let i = 0; i < p.elementCount; i++) {
    const aStart = phaseRad + i * pitchRad + halfPocketAngle;
    const aEnd = phaseRad + (i + 1) * pitchRad - halfPocketAngle;
    for (let s = 0; s < subSegs; s++) {
      const t0 = aStart + (prongSpan * s) / subSegs;
      const t1 = aStart + (prongSpan * (s + 1)) / subSegs;
      // Outer cylindrical wall
      pushQuad(pt(cl.rOut, t0, z0), pt(cl.rOut, t1, z0), pt(cl.rOut, t1, z1), pt(cl.rOut, t0, z1));
      // Inner cylindrical wall
      pushQuad(pt(cl.rIn, t1, z0), pt(cl.rIn, t0, z0), pt(cl.rIn, t0, z1), pt(cl.rIn, t1, z1));
      // Bottom face
      pushQuad(pt(cl.rIn, t0, z0), pt(cl.rIn, t1, z0), pt(cl.rOut, t1, z0), pt(cl.rOut, t0, z0));
    }
    // Two pocket-side end walls
    pushQuad(pt(cl.rIn, aStart, z0), pt(cl.rOut, aStart, z0), pt(cl.rOut, aStart, z1), pt(cl.rIn, aStart, z1));
    pushQuad(pt(cl.rOut, aEnd, z0), pt(cl.rIn, aEnd, z0), pt(cl.rIn, aEnd, z1), pt(cl.rOut, aEnd, z1));
  }
  const out = new Float32Array(crown.length + tris.length);
  out.set(crown, 0);
  out.set(tris, crown.length);
  return out;
}

/** Component triangle soups matching `build_bearing` in the OCCT kernel within chord tolerance. */
export interface BearingComponentMeshes {
  innerRace: Float32Array;
  outerRace: Float32Array;
  ball: Float32Array;
  shields: Float32Array | null;
  cage: Float32Array | null;
}

export function bearingComponentMeshes(p: BearingParams, coarse = false): BearingComponentMeshes {
  const lay = ringLayout(p);
  const ringSegs = coarse ? 36 : 64;
  const grooveSegs = coarse ? 6 : 10;
  const innerRace = buildRevolvedMesh(innerRaceProfile(p, lay, grooveSegs), ringSegs);
  const outerRace = buildRevolvedMesh(outerRaceProfile(p, lay, grooveSegs), ringSegs);
  const ball = buildSphereMesh(lay.ballR, coarse ? 14 : 22, coarse ? 10 : 14);
  let shields: Float32Array | null = null;
  if (p.shields === "both" && lay.rOutSh - lay.rInSh > 0.25) {
    const shieldT = Math.max(0.2, Math.min(0.5, 0.06 * p.width));
    const rIn = lay.rInSh + 0.05;
    const rOut = lay.rOutSh - 0.05;
    const s0 = buildRevolvedMesh([[rIn, 0], [rOut, 0], [rOut, shieldT], [rIn, shieldT]], ringSegs);
    const s1 = buildRevolvedMesh([[rIn, p.width - shieldT], [rOut, p.width - shieldT], [rOut, p.width], [rIn, p.width]], ringSegs);
    shields = new Float32Array(s0.length + s1.length);
    shields.set(s0, 0);
    shields.set(s1, s0.length);
  }
  const cl = p.cage ? cageLayout(p, lay) : null;
  const cage = cl ? buildCrownCageMesh(p, lay, cl, ringSegs) : null;
  return { innerRace, outerRace, ball, shields, cage };
}

/** Combined triangle soup for the Model ghost preview (never asks the engine). */
export function bearingGhostMesh(p: BearingParams, coarse = false): Float32Array {
  const lay = ringLayout(p);
  const comps = bearingComponentMeshes(p, coarse);
  const totalLen =
    comps.innerRace.length +
    comps.outerRace.length +
    comps.ball.length * p.elementCount +
    (comps.shields ? comps.shields.length : 0) +
    (comps.cage ? comps.cage.length : 0);
  const out = new Float32Array(totalLen);
  let off = 0;
  out.set(comps.innerRace, off);
  off += comps.innerRace.length;
  out.set(comps.outerRace, off);
  off += comps.outerRace.length;
  if (comps.shields) {
    out.set(comps.shields, off);
    off += comps.shields.length;
  }
  if (comps.cage) {
    out.set(comps.cage, off);
    off += comps.cage.length;
  }
  const phaseRad = (p.phase * Math.PI) / 180;
  const pitchRad = (2 * Math.PI) / p.elementCount;
  const zMid = lay.halfW;
  for (let i = 0; i < p.elementCount; i++) {
    const phi = phaseRad + i * pitchRad;
    const cx = lay.pitchR * Math.cos(phi);
    const cy = lay.pitchR * Math.sin(phi);
    const b = comps.ball;
    for (let k = 0; k < b.length; k += 3) {
      out[off++] = b[k]! + cx;
      out[off++] = b[k + 1]! + cy;
      out[off++] = b[k + 2]! + zMid;
    }
  }
  return out;
}
