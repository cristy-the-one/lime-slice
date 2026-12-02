/**
 * Compression spring sizing, validation, centreline, and fast closed-mesh builder (docs/plan-spring.md).
 *
 * The centreline formula matches `make_spring` in `crates/lime-model-occt/cpp/kernel.cpp`:
 *   - open: linear pitch p = (L - d) / n from z = d/2 to L - d/2.
 *   - closed: one dead coil at pitch d at each end, with a C2 quartic smoothstep blend over 0.25 turns
 *     centred at u = 1 and u = n_t - 1, from z = d/2 to L - d/2.
 *   - closed-ground: same pitch law from z = 0 to L, clipped flat at z = 0 and z = L.
 */

export type SpringEnds = "open" | "closed" | "closed-ground";
export type SpringHand = "right" | "left";

/** Shear modulus of spring steel in MPa (N/mm²), 79.3 GPa (docs/plan-spring.md §6). */
export const SPRING_STEEL_G_MPA = 79_300;

/** Default margin per active coil above solid height, as a fraction of wire diameter (docs/plan-spring.md §8). */
export const SPRING_MARGIN_PER_COIL = 0.1;

/** Quarter-turn C2 blend width between dead pitch and active pitch. */
const BLEND_TURNS = 0.25;

export interface SpringInput {
  wire?: number;
  diameter?: number;
  coils?: number;
  ends?: string;
  hand?: string;
  freeLength?: number;
  printLength?: number | "free";
  rate?: number;
}

export interface SpringParams {
  wire: number;
  diameter: number;
  coils: number;
  ends: SpringEnds;
  hand: SpringHand;
  freeLength: number;
  /** Solid's length in mm (equals freeLength when printLength is "free" or absent). */
  printLength: number;
  /** True when printLength was explicitly typed as a number rather than "free". */
  printLengthTyped: boolean;
  /** Optional user-typed rate in N/mm. */
  rate?: number;
}

export interface SpringSizing {
  active: number;
  solidHeight: number;
  minLength: number;
  pitch: number;
  helixDeg: number;
  coilGap: number;
  outside: number;
  inside: number;
  index: number;
  rate: number;
  rateFrom: "steel" | "typed";
  printLength: number;
  freeLength: number;
}

export function isSpringEnds(value: unknown): value is SpringEnds {
  return value === "open" || value === "closed" || value === "closed-ground";
}

export function isSpringHand(value: unknown): value is SpringHand {
  return value === "right" || value === "left";
}

export function springActiveCoils(coils: number, ends: SpringEnds): number {
  return ends === "open" ? coils : coils - 2;
}

export function springSolidHeight(wire: number, coils: number, ends: SpringEnds): number {
  return ends === "closed-ground" ? coils * wire : (coils + 1) * wire;
}

export function springMinLength(wire: number, coils: number, ends: SpringEnds): number {
  const hs = springSolidHeight(wire, coils, ends);
  const n = springActiveCoils(coils, ends);
  return hs + n * SPRING_MARGIN_PER_COIL * wire;
}

export function springMinInstalled(wire: number, coils: number, ends: SpringEnds, lift: number): number {
  return springMinLength(wire, coils, ends) + lift;
}

/** Default unloaded length from pitch max(D/3, 1.25 d) (docs/plan-spring.md §1). */
export function springDefaultFreeLength(wire: number, diameter: number, coils: number, ends: SpringEnds): number {
  const active = springActiveCoils(coils, ends);
  const defaultPitch = Math.max(diameter / 3, wire * 1.25);
  return ends === "open"
    ? active * defaultPitch + wire
    : ends === "closed"
      ? active * defaultPitch + 3 * wire
      : active * defaultPitch + 2 * wire;
}

/** Shortest length where tilted active coils do not overlap (p > d / cos(alpha)). */
export function springMinClearLength(wire: number, diameter: number, coils: number, ends: SpringEnds): number {
  const active = springActiveCoils(coils, ends);
  const ratio = wire / (Math.PI * diameter);
  const minClearPitch = ratio < 1 ? wire / Math.sqrt(1 - ratio * ratio) : wire;
  return ends === "open"
    ? active * minClearPitch + wire
    : ends === "closed"
      ? active * minClearPitch + 3 * wire
      : active * minClearPitch + 2 * wire;
}

/**
 * The length where a seated spring stops a move (docs/plan-spring.md §3): its solid height, or the length where its tilted
 * active coils touch (`springMinClearLength`) when that is longer, which it is for every helix by a little (0.004 mm on
 * the plan's valve spring, over 2 mm on a squat spring of 100 coils). Coils are never drawn crossing.
 */
export function springStopLength(params: Pick<SpringParams, "wire" | "diameter" | "coils" | "ends">): number {
  return Math.max(springSolidHeight(params.wire, params.coils, params.ends), springMinClearLength(params.wire, params.diameter, params.coils, params.ends));
}

/**
 * The root of a spring's solid at `length` for an exact check (docs/plan-spring.md §4): its own numbers, with that
 * length (kept just above its stop and no longer than its free length) as its print length, standing on z = 0 as the
 * mesher draws it. Assembly exports at a pose's length build the same way.
 */
export function springRootAt(params: SpringParams, length: number): Record<string, unknown> {
  const printLength = Math.min(params.freeLength, Math.max(length, springStopLength(params) + 1e-4));
  return { primitive: "part", partKind: "spring", origin: [0, 0, 0], size: [0, 0, 0], radius: 0, height: 0, turn: [0, 0, 0], wire: params.wire, diameter: params.diameter, coils: params.coils, ends: params.ends, hand: params.hand, freeLength: params.freeLength, printLength, ...(params.rate !== undefined ? { rate: params.rate } : {}) };
}

export function springPitch(wire: number, coils: number, ends: SpringEnds, length: number): number {
  const n = springActiveCoils(coils, ends);
  if (ends === "open") return (length - wire) / n;
  if (ends === "closed") return (length - 3 * wire) / n;
  return (length - 2 * wire) / n;
}

export function springHelixDeg(diameter: number, pitch: number): number {
  return (Math.atan(pitch / (Math.PI * diameter)) * 180) / Math.PI;
}

export function springCoilGap(wire: number, diameter: number, pitch: number): number {
  const alpha = Math.atan(pitch / (Math.PI * diameter));
  return pitch - wire / Math.cos(alpha);
}

export function springRate(wire: number, diameter: number, coils: number, ends: SpringEnds, typedRate?: number): number {
  if (typedRate !== undefined) return typedRate;
  const n = springActiveCoils(coils, ends);
  return (SPRING_STEEL_G_MPA * wire ** 4) / (8 * diameter ** 3 * n);
}

export function springForce(rate: number, freeLength: number, length: number): number {
  return Math.max(0, rate * (freeLength - length));
}

function endsLabel(ends: SpringEnds): string {
  if (ends === "open") return "open ends";
  if (ends === "closed") return "closed ends";
  return "closed, ground ends";
}

function trimNum(v: number): string {
  const clean = Math.round(v * 1e6) / 1e6;
  return String(clean);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Validate spring fields and compute its resolved parameters and sizing at free length. */
export function resolveSpring(input: SpringInput): { params: SpringParams; sizing: SpringSizing } | { reason: string } {
  const wire = input.wire ?? 1;
  if (typeof wire !== "number" || !Number.isFinite(wire) || wire <= 0) {
    return { reason: "The wire diameter must be above 0 mm." };
  }
  const diameter = input.diameter ?? 10;
  if (typeof diameter !== "number" || !Number.isFinite(diameter) || diameter <= 0) {
    return { reason: "The mean coil diameter must be above 0 mm." };
  }
  if (diameter + 1e-9 < 1.5 * wire) {
    return {
      reason: "The mean coil diameter must be at least 1.5 times the wire diameter, or the coil closes on its own axis.",
    };
  }
  const rawEnds = typeof input.ends === "string" && input.ends.trim().length > 0 ? input.ends.trim() : "closed-ground";
  if (!isSpringEnds(rawEnds)) {
    return { reason: "Spring ends are open, closed, or closed-ground." };
  }
  const ends: SpringEnds = rawEnds;

  const rawHand = typeof input.hand === "string" && input.hand.trim().length > 0 ? input.hand.trim() : "right";
  if (!isSpringHand(rawHand)) {
    return { reason: "Spring hand is right or left." };
  }
  const hand: SpringHand = rawHand;

  const coils = input.coils ?? 6;
  if (typeof coils !== "number" || !Number.isFinite(coils) || coils <= 0) {
    return { reason: "The coil count must be above 0." };
  }
  if (coils > 100 + 1e-9) {
    return { reason: "A spring takes at most 100 coils." };
  }
  const active = springActiveCoils(coils, ends);
  if (active + 1e-9 < 1) {
    return { reason: "A spring needs at least 1 active coil." };
  }
  const solidHeight = springSolidHeight(wire, coils, ends);
  const defaultFree = springDefaultFreeLength(wire, diameter, coils, ends);

  const freeLength = input.freeLength ?? defaultFree;
  if (typeof freeLength !== "number" || !Number.isFinite(freeLength) || freeLength <= solidHeight + 1e-9) {
    return {
      reason: `${trimNum(coils)} coils of ${trimNum(wire)} mm wire with ${endsLabel(ends)} are solid at ${solidHeight.toFixed(2)} mm: give a free length above that.`,
    };
  }
  const pitch = springPitch(wire, coils, ends, freeLength);
  const minClearLength = springMinClearLength(wire, diameter, coils, ends);
  if (springCoilGap(wire, diameter, pitch) <= 1e-9) {
    const ceilLen = Math.ceil(minClearLength * 100) / 100;
    return {
      reason: `At ${freeLength.toFixed(2)} mm the tilted coils overlap: give a free length above ${ceilLen.toFixed(2)} mm.`,
    };
  }
  const helixDeg = springHelixDeg(diameter, pitch);
  if (helixDeg > 30 + 1e-9) {
    return {
      reason: `The helix angle at the free length is ${helixDeg.toFixed(1)}°, above 30°: give a shorter free length, more coils, or a larger diameter.`,
    };
  }
  if (input.rate !== undefined) {
    if (typeof input.rate !== "number" || !Number.isFinite(input.rate) || input.rate <= 0) {
      return { reason: "The spring rate must be above 0 N/mm." };
    }
  }
  let printLength = freeLength;
  let printLengthTyped = false;
  if (input.printLength !== undefined && input.printLength !== "free") {
    if (typeof input.printLength !== "number" || !Number.isFinite(input.printLength) || input.printLength <= solidHeight + 1e-9) {
      return { reason: `The print length must be above the solid height (${solidHeight.toFixed(2)} mm).` };
    }
    if (input.printLength > freeLength + 1e-9) {
      return { reason: `The print length cannot be longer than the free length (${freeLength.toFixed(2)} mm).` };
    }
    const printPitch = springPitch(wire, coils, ends, input.printLength);
    if (springCoilGap(wire, diameter, printPitch) <= 1e-9) {
      const ceilLen = Math.ceil(minClearLength * 100) / 100;
      return {
        reason: `At ${input.printLength.toFixed(2)} mm the tilted coils overlap: give a print length above ${ceilLen.toFixed(2)} mm.`,
      };
    }
    printLength = input.printLength;
    printLengthTyped = true;
  }

  const params: SpringParams = {
    wire,
    diameter,
    coils,
    ends,
    hand,
    freeLength,
    printLength,
    printLengthTyped,
    ...(input.rate !== undefined ? { rate: input.rate } : {}),
  };
  return { params, sizing: springSizingAt(params, freeLength) };
}

/** Sizing numbers of a spring at `length` (free length by default). */
export function springSizingAt(params: SpringParams, length = params.freeLength): SpringSizing {
  const active = springActiveCoils(params.coils, params.ends);
  const solidHeight = springSolidHeight(params.wire, params.coils, params.ends);
  const minLength = springMinLength(params.wire, params.coils, params.ends);
  const pitch = springPitch(params.wire, params.coils, params.ends, length);
  const helixDeg = springHelixDeg(params.diameter, pitch);
  const coilGap = springCoilGap(params.wire, params.diameter, pitch);
  const rate = springRate(params.wire, params.diameter, params.coils, params.ends, params.rate);
  return {
    active,
    solidHeight: round2(solidHeight),
    minLength: round2(minLength),
    pitch: round2(pitch),
    helixDeg: round1(helixDeg),
    coilGap: round2(coilGap),
    outside: round2(params.diameter + params.wire),
    inside: round2(params.diameter - params.wire),
    index: round2(params.diameter / params.wire),
    rate: round2(rate),
    rateFrom: params.rate !== undefined ? "typed" : "steel",
    printLength: round2(params.printLength),
    freeLength: round2(params.freeLength),
  };
}

/** Plain-language summary note for `solid_new` replies (docs/plan-spring.md §9). */
export function springReplyNote(name: string, params: SpringParams, sizing: SpringSizing): string {
  const printed = params.printLengthTyped
    ? `Printed at ${params.printLength.toFixed(2)} mm (free length ${params.freeLength.toFixed(2)} mm).`
    : `Printed at its free length, ${params.freeLength.toFixed(2)} mm.`;
  const indexNote =
    sizing.index < 4 || sizing.index > 12
      ? ` Spring index ${sizing.index.toFixed(2)} is outside 4 to 12 (hard to wind in practice).`
      : "";
  return `${name}: ${trimNum(params.coils)} coils of ${trimNum(params.wire)} mm wire, ${trimNum(sizing.active)} active, solid at ${sizing.solidHeight.toFixed(2)} mm. ${printed}${indexNote} A printed spring is a model of the spring, not a working one.`;
}

// ---------------------------------------------------------------------------
// Exact centreline & fast closed triangle mesher
// ---------------------------------------------------------------------------

type Vec3 = [number, number, number];

/** Evaluate z(u) and dz/du(u) for turn parameter u in [0, coils]. */
export function springAxialAt(params: SpringParams, length: number, u: number): { z: number; dzdu: number } {
  const { wire, coils, ends } = params;
  const pitch = springPitch(wire, coils, ends, length);
  const z0 = ends === "closed-ground" ? 0 : wire * 0.5;
  if (ends === "open") {
    return { z: z0 + pitch * u, dzdu: pitch };
  }
  const b = BLEND_TURNS;
  const u1 = 1 - 0.5 * b;
  const u2 = 1 + 0.5 * b;
  const u3 = coils - 1 - 0.5 * b;
  const u4 = coils - 1 + 0.5 * b;
  if (u <= u1) {
    return { z: z0 + wire * u, dzdu: wire };
  }
  const z1 = z0 + wire * u1;
  if (u <= u2) {
    const t = (u - u1) / b;
    const t2 = t * t;
    const t3 = t2 * t;
    const smooth = 3 * t2 - 2 * t3;
    const integ = t3 - 0.5 * t3 * t;
    return {
      z: z1 + wire * (u - u1) + (pitch - wire) * b * integ,
      dzdu: wire + (pitch - wire) * smooth,
    };
  }
  const z2 = z1 + 0.5 * (wire + pitch) * b;
  if (u <= u3) {
    return { z: z2 + pitch * (u - u2), dzdu: pitch };
  }
  const z3 = z2 + pitch * (u3 - u2);
  if (u <= u4) {
    const t = (u - u3) / b;
    const t2 = t * t;
    const t3 = t2 * t;
    const smooth = 3 * t2 - 2 * t3;
    const integ = t3 - 0.5 * t3 * t;
    return {
      z: z3 + pitch * (u - u3) - (pitch - wire) * b * integ,
      dzdu: pitch - (pitch - wire) * smooth,
    };
  }
  const z4 = z3 + 0.5 * (pitch + wire) * b;
  return { z: z4 + wire * (u - u4), dzdu: wire };
}

/** Point and unit tangent on the spring centreline at turn u in [0, coils]. */
export function springCentreline(params: SpringParams, length: number, u: number): { point: Vec3; tangent: Vec3; theta: number } {
  const r = params.diameter * 0.5;
  const sign = params.hand === "left" ? -1 : 1;
  const twoPi = 2 * Math.PI;
  const theta = sign * twoPi * u;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const { z, dzdu } = springAxialAt(params, length, u);
  const dxd = -sign * twoPi * r * s;
  const dyd = sign * twoPi * r * c;
  const invLen = 1 / Math.hypot(dxd, dyd, dzdu);
  return {
    point: [r * c, r * s, z],
    tangent: [dxd * invLen, dyd * invLen, dzdu * invLen],
    theta,
  };
}

export interface SpringMeshOptions {
  /** Segments per full coil turn. Default 48. */
  perTurn?: number;
  /** Segments around the wire cross-section. Default 12. */
  aroundWire?: number;
}

/**
 * The angle a spring mesh's edge lines and shading crease at. Its tube turns 30 degrees from facet to facet around the
 * wire (45 on the coarse drag mesh), which a part's 25 to 30 degree crease draws as stripes along the wire; a spring is
 * smooth there, and only its real edges stay: the ground ends' rims and the wire's end faces.
 */
export const SPRING_CREASE_DEG = 60;

/**
 * Build a closed, outward-oriented triangle mesh (flat Float32Array of xyz triplets) of a compression spring
 * at `length` mm, standing on z = 0..length centred on the Z axis.
 * Throws if `length` is at or below solid height or if coils would overlap.
 */
export function springMesh(params: SpringParams, length: number, options: SpringMeshOptions = {}): Float32Array {
  const solidHeight = springSolidHeight(params.wire, params.coils, params.ends);
  if (!Number.isFinite(length) || length <= solidHeight + 1e-9) {
    throw new Error(`Spring length ${length} mm is at or below solid height (${solidHeight.toFixed(2)} mm).`);
  }
  const pitch = springPitch(params.wire, params.coils, params.ends, length);
  if (springCoilGap(params.wire, params.diameter, pitch) <= 1e-9) {
    throw new Error(`Spring length ${length} mm overlaps adjacent coils (pitch ${pitch.toFixed(3)} mm).`);
  }
  const perTurn = Math.max(12, Math.round(options.perTurn ?? 48));
  const around = Math.max(6, Math.round(options.aroundWire ?? 12));
  const steps = Math.max(perTurn, Math.ceil(params.coils * perTurn));
  const rw = params.wire * 0.5;

  const cosPhi = new Float64Array(around);
  const sinPhi = new Float64Array(around);
  for (let j = 0; j < around; j += 1) {
    const phi = (2 * Math.PI * j) / around;
    cosPhi[j] = Math.cos(phi);
    sinPhi[j] = Math.sin(phi);
  }

  // Ring vertices: (steps + 1) * around * 3
  const rings = new Float64Array((steps + 1) * around * 3);
  let pStart: Vec3 = [0, 0, 0];
  let pEnd: Vec3 = [0, 0, 0];

  for (let i = 0; i <= steps; i += 1) {
    const u = (params.coils * i) / steps;
    const { point, tangent, theta } = springCentreline(params, length, u);
    if (i === 0) pStart = point;
    if (i === steps) pEnd = point;
    const rx = Math.cos(theta);
    const ry = Math.sin(theta);
    // B = T x R_dir (unit vector perpendicular to both T and horizontal radial R_dir)
    const [tx, ty, tz] = tangent;
    const bx = -tz * ry;
    const by = tz * rx;
    const bz = tx * ry - ty * rx;
    const base = i * around * 3;
    for (let j = 0; j < around; j += 1) {
      const cp = cosPhi[j]! * rw;
      const sp = sinPhi[j]! * rw;
      const idx = base + j * 3;
      rings[idx] = point[0] + cp * rx + sp * bx;
      rings[idx + 1] = point[1] + cp * ry + sp * by;
      rings[idx + 2] = point[2] + sp * bz;
    }
  }

  const tris: number[] = [];
  const pushTri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) => {
    tris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  };

  // Tube walls (outward normal = dV/dj x dV/di)
  for (let i = 0; i < steps; i += 1) {
    const r0 = i * around * 3;
    const r1 = (i + 1) * around * 3;
    for (let j = 0; j < around; j += 1) {
      const j1 = (j + 1) % around;
      const a = r0 + j * 3;
      const b = r0 + j1 * 3;
      const c = r1 + j1 * 3;
      const d = r1 + j * 3;
      pushTri(rings[a]!, rings[a + 1]!, rings[a + 2]!, rings[b]!, rings[b + 1]!, rings[b + 2]!, rings[c]!, rings[c + 1]!, rings[c + 2]!);
      pushTri(rings[a]!, rings[a + 1]!, rings[a + 2]!, rings[c]!, rings[c + 1]!, rings[c + 2]!, rings[d]!, rings[d + 1]!, rings[d + 2]!);
    }
  }

  // Start cap (outward normal = -T)
  for (let j = 0; j < around; j += 1) {
    const j1 = (j + 1) % around;
    const a = j * 3;
    const b = j1 * 3;
    pushTri(pStart[0], pStart[1], pStart[2], rings[b]!, rings[b + 1]!, rings[b + 2]!, rings[a]!, rings[a + 1]!, rings[a + 2]!);
  }

  // End cap (outward normal = +T)
  const rLast = steps * around * 3;
  for (let j = 0; j < around; j += 1) {
    const j1 = (j + 1) % around;
    const a = rLast + j * 3;
    const b = rLast + j1 * 3;
    pushTri(pEnd[0], pEnd[1], pEnd[2], rings[a]!, rings[a + 1]!, rings[a + 2]!, rings[b]!, rings[b + 1]!, rings[b + 2]!);
  }

  if (params.ends !== "closed-ground") {
    return Float32Array.from(tris);
  }

  // Ground ends: clip flat at z = 0 (keep z >= 0) and z = length (keep z <= length), capping each planar cut.
  const clippedLow = clipMeshZ(tris, 0, true);
  const clippedBoth = clipMeshZ(clippedLow, length, false);
  return Float32Array.from(clippedBoth);
}

/** Clip a closed triangle soup by the plane z = zCut (`keepAbove`: keep z >= zCut, else z <= zCut) and cap the cut. */
function clipMeshZ(tris: number[], zCut: number, keepAbove: boolean): number[] {
  const out: number[] = [];
  const segments: [number, number, number, number][] = [];
  const sign = keepAbove ? 1 : -1;
  const EPS = 1e-12;

  const interp = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): Vec3 => {
    const t = (zCut - az) / (bz - az);
    return [ax + t * (bx - ax), ay + t * (by - ay), zCut];
  };

  const pushNonDegenerate = (a: Vec3, b: Vec3, c: Vec3) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz > 1e-20) {
      out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    }
  };

  for (let i = 0; i < tris.length; i += 9) {
    const v: Vec3[] = [
      [tris[i]!, tris[i + 1]!, tris[i + 2]!],
      [tris[i + 3]!, tris[i + 4]!, tris[i + 5]!],
      [tris[i + 6]!, tris[i + 7]!, tris[i + 8]!],
    ];
    const d = [sign * (v[0]![2] - zCut), sign * (v[1]![2] - zCut), sign * (v[2]![2] - zCut)];
    const inside = [d[0]! >= -EPS, d[1]! >= -EPS, d[2]! >= -EPS];
    const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
    if (count === 0) continue;
    if (count === 3) {
      pushNonDegenerate(v[0]!, v[1]!, v[2]!);
      continue;
    }
    if (count === 1) {
      const k = inside[0] ? 0 : inside[1] ? 1 : 2;
      const a = v[k]!;
      const b = v[(k + 1) % 3]!;
      const c = v[(k + 2) % 3]!;
      const ab = interp(a[0], a[1], a[2], b[0], b[1], b[2]);
      const ca = interp(c[0], c[1], c[2], a[0], a[1], a[2]);
      pushNonDegenerate(a, ab, ca);
      if (Math.hypot(ca[0] - ab[0], ca[1] - ab[1]) > 1e-9) {
        segments.push([ab[0], ab[1], ca[0], ca[1]]);
      }
    } else {
      // count === 2: one vertex outside
      const k = !inside[0] ? 0 : !inside[1] ? 1 : 2;
      const outV = v[k]!;
      const b = v[(k + 1) % 3]!;
      const c = v[(k + 2) % 3]!;
      const ob = interp(outV[0], outV[1], outV[2], b[0], b[1], b[2]);
      const co = interp(c[0], c[1], c[2], outV[0], outV[1], outV[2]);
      pushNonDegenerate(b, c, co);
      pushNonDegenerate(b, co, ob);
      if (Math.hypot(ob[0] - co[0], ob[1] - co[1]) > 1e-9) {
        segments.push([co[0], co[1], ob[0], ob[1]]);
      }
    }
  }

  // Chain boundary segments on z = zCut into closed 2D loops and ear-clip each loop to cap the cut.
  const loops = chainSegments2D(segments);
  for (const loop of loops) {
    if (loop.length < 3) continue;
    // Reverse loop orientation so the cap faces outward (-Z for keepAbove, +Z for !keepAbove).
    const capTris = earClip2D(loop);
    for (const [a, b, c] of capTris) {
      // Check normal sign: we want outward normal (0, 0, -sign).
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross * -sign >= 0) {
        out.push(a[0], a[1], zCut, b[0], b[1], zCut, c[0], c[1], zCut);
      } else {
        out.push(a[0], a[1], zCut, c[0], c[1], zCut, b[0], b[1], zCut);
      }
    }
  }
  return out;
}

function chainSegments2D(segments: [number, number, number, number][]): [number, number][][] {
  const used = new Uint8Array(segments.length);
  const loops: [number, number][][] = [];
  const SNAP = 1e-5;

  for (let start = 0; start < segments.length; start += 1) {
    if (used[start]) continue;
    used[start] = 1;
    const s = segments[start]!;
    const loop: [number, number][] = [
      [s[0], s[1]],
      [s[2], s[3]],
    ];
    let headX = s[2];
    let headY = s[3];
    const startX = s[0];
    const startY = s[1];

    while (Math.hypot(headX - startX, headY - startY) > SNAP) {
      let best = -1;
      let bestDist = 1e-3;
      for (let i = 0; i < segments.length; i += 1) {
        if (used[i]) continue;
        const cand = segments[i]!;
        const dist = Math.hypot(cand[0] - headX, cand[1] - headY);
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      if (best < 0) break;
      used[best] = 1;
      headX = segments[best]![2];
      headY = segments[best]![3];
      if (Math.hypot(headX - startX, headY - startY) > SNAP) {
        loop.push([headX, headY]);
      }
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Triangulate a simple 2D polygon by ear clipping. */
function earClip2D(polygon: [number, number][]): [[number, number], [number, number], [number, number]][] {
  const pts = polygon.slice();
  let area2 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  // Ensure CCW order for ear test
  if (area2 < 0) pts.reverse();

  const idx = pts.map((_, i) => i);
  const result: [[number, number], [number, number], [number, number]][] = [];

  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  const inTriangle = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]) =>
    cross(a, b, p) >= -1e-11 && cross(b, c, p) >= -1e-11 && cross(c, a, p) >= -1e-11;

  let guard = idx.length * idx.length;
  while (idx.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;
    for (let i = 0; i < idx.length; i += 1) {
      const a = pts[idx[(i - 1 + idx.length) % idx.length]!]!;
      const b = pts[idx[i]!]!;
      const c = pts[idx[(i + 1) % idx.length]!]!;
      if (cross(a, b, c) <= 1e-12) continue;
      let contains = false;
      for (let j = 0; j < idx.length; j += 1) {
        if (j === (i - 1 + idx.length) % idx.length || j === i || j === (i + 1) % idx.length) continue;
        if (inTriangle(pts[idx[j]!]!, a, b, c)) {
          contains = true;
          break;
        }
      }
      if (!contains) {
        result.push([a, b, c]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      throw new Error(`Spring ground-end cap ear-clipping stalled with ${idx.length} vertices remaining.`);
    }
  }
  if (idx.length === 3) {
    result.push([pts[idx[0]!]!, pts[idx[1]!]!, pts[idx[2]!]!]);
  }
  return result;
}
