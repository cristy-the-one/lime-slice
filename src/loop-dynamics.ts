/**
 * Coordinate partitioning for a closed loop (docs/plan-loop-dynamics.md, D-L1). One independent joint is integrated by
 * the existing stepper. The others are dependent rates from the loop's Jacobian, G = ∂q/∂qᵢ. The inertia the stepper
 * sees is Gᵀ M(q) G and the force is Gᵀ Q, with Q holding gravity, the drive and the Coriolis term from M(q). A pin is
 * projected with solveLoops only once its gap exceeds 1e-4 mm, and a gap that cannot be brought under 0.01 mm stops
 * the run. A joint whose parent moves is a body only when one of these closures ties its chain; that choice is made
 * in buildSystem.
 */
import { jointAt, solveAssembly, type Assembly, type Coupling, type Member } from "./assembly.ts";
import { bakePiece, PoseRig, type BakedPiece, type BodyMass } from "./loop-rig.ts";
import { type Integrals } from "./mass.ts";
import { applyPose, IDENTITY_POSE, turnDir, type Affine } from "./model-space.ts";
import { closureGapMm, DRIVE_SPAN, loopFollowerIds, loopJointIds, loopKeyRefusals, loopPathIds, loopSentence, solveLoops } from "./pose-loops.ts";

/** 1 N·mm in g·mm²/s², the same unit src/dynamics.ts uses. */
const N_MM = 1e6;
const DEG = Math.PI / 180;
/** Project past this, stop past the kinematic fail. The pair D2 keeps. */
const CLOSE_MM = 1e-4;
const FAIL_MM = 0.01;
/** Central difference for ∂Mᵣ/∂qᵢ, in the independent coordinate's unit. */
const MASS_EPS = 1e-6;

type Vec3 = [number, number, number];
type Kind = "hinge" | "slide";

export interface MassPiece { integrals: Integrals; density: number; local: Affine; member: string }

/** What the stepper hands the loop: its velocity, the ledger, and the reduced inertia for this step. */
export interface LoopStep {
  v: ArrayLike<number>;
  t: number;
  ledger: { out: Record<string, number> };
  setReduced(index: number, inertia: number): void;
}

export interface LoopModel {
  assembly: Assembly;
  independent: string;
  jointIds: string[];
  projections: number;
  /** The greatest closure gap at the pose the run last accepted, mm. */
  gap: number;
  stopped: string | null;
  broke: boolean;
  /** False when the pose is a dead point: the step is not taken. */
  begin(step: LoopStep, h: number): boolean;
  restore(): void;
  /** Gᵀ Q at the midpoint, including the Coriolis term, written into `out`. */
  forces(step: LoopStep, q: ArrayLike<number>, out: Float64Array): void;
  /** Writes the dependent joints and projects. True when the run must stop and the step is discarded. */
  finish(step: LoopStep, q: Float64Array, v: Float64Array, h: number): boolean;
  potential(drive: boolean): number;
}

interface BodyLike {
  object: string;
  name: string;
  kind: Kind;
  coord: number;
  scale: number;
  start: number;
  min?: number;
  max?: number;
  massG: number;
  drives: boolean;
  pinFriction: number;
  pinLoadG: number;
}

interface CoordLike {
  lead: string;
  name: string;
  unit: "rad" | "mm";
  inertia: number;
  friction: number;
  viscous: number;
  torque: number;
  lo: number;
  hi: number;
  bodies: number[];
}

interface DriveLike { member: string; torqueNmm?: number; weightG?: number; radiusMm?: number }

export interface ReducedBuilt { coords: CoordLike[]; notes: string[]; loop: LoopModel }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function memberOf(assembly: Assembly, id: string): Member | undefined {
  return assembly.members.find((row) => row.object === id);
}

function chain(assembly: Assembly, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = memberOf(assembly, cur)?.parent ?? null;
  }
  return out;
}

function depth(assembly: Assembly, id: string): number {
  return chain(assembly, id).length;
}

function kindOf(assembly: Assembly, id: string): Kind | null {
  const joint = memberOf(assembly, id)?.joint;
  return joint?.kind === "hinge" || joint?.kind === "slide" ? joint.kind : null;
}

/** Degrees (a hinge) or mm (a slide) for a coordinate step `dq`. `g` is ∂(rad or mm)/∂qᵢ. */
function nativeStep(kind: Kind, g: number, dq: number): number {
  return kind === "hinge" ? (g * dq) / DEG : g * dq;
}

function jointWorld(assembly: Assembly, poses: ReadonlyMap<string, Affine>, id: string): { kind: Kind; axis: Vec3; point: Vec3 } | null {
  const member = memberOf(assembly, id);
  const joint = member?.joint;
  if (!member || (joint?.kind !== "hinge" && joint?.kind !== "slide")) return null;
  const pose = poses.get(id) ?? IDENTITY_POSE;
  return { kind: joint.kind, axis: turnDir(pose, joint.axis), point: applyPose(pose, joint.pivot) };
}

/** ∂(point)/∂q for one joint, in mm per radian or mm per mm. Zero when the joint does not move `member`. */
function pointRate(assembly: Assembly, poses: ReadonlyMap<string, Affine>, ancestors: ReadonlySet<string>, member: string, local: Vec3, jointId: string): Vec3 {
  if (!ancestors.has(jointId)) return [0, 0, 0];
  const world = jointWorld(assembly, poses, jointId);
  if (!world) return [0, 0, 0];
  const at = applyPose(poses.get(member) ?? IDENTITY_POSE, local);
  return world.kind === "slide" ? world.axis : cross(world.axis, sub(at, world.point));
}

function lineBasis(along: Vec3): { u: Vec3; v: Vec3; wn: number; tmp: Vec3 } {
  const tmp: Vec3 = Math.abs(along[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const w = cross(along, tmp);
  const wn = Math.hypot(...w) || 1;
  const u = scale(w, 1 / wn);
  return { u, v: cross(along, u), wn, tmp };
}

/** ∂Φ/∂q of a line closure. `dAlong` is ω × along for the joint's share of B's spin. */
function lineRate(along: Vec3, delta: Vec3, dDelta: Vec3, dAlong: Vec3): [number, number] {
  const s = dot(delta, along);
  const rest = sub(delta, scale(along, s));
  const { u, v, wn, tmp } = lineBasis(along);
  const dS = dot(dDelta, along) + dot(delta, dAlong);
  const dRest = sub(dDelta, add(scale(dAlong, s), scale(along, dS)));
  const dw = cross(dAlong, tmp);
  const du = scale(sub(dw, scale(u, dot(u, dw))), 1 / wn);
  const dv = add(cross(dAlong, u), cross(along, du));
  return [dot(dRest, u) + dot(rest, du), dot(dRest, v) + dot(rest, dv)];
}

interface Columns { ids: string[]; columns: number[][]; error: number[]; gap: number }

/** Analytic ∂Φ/∂q at `assembly`, one column per loop joint. A hinge is per radian; `perDegree` rescales it to per degree. */
function constraintColumns(assembly: Assembly, perDegree: boolean): Columns | null {
  const ids: string[] = [];
  for (const closure of assembly.closures ?? []) for (const id of loopPathIds(assembly, closure)) if (!ids.includes(id)) ids.push(id);
  if (!ids.length) return null;
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  const closures = assembly.closures ?? [];
  const widths = closures.map((closure) => (closure.kind === "line" ? 2 : 3));
  const ancestors = new Map(ids.map((id) => [id, new Set(chain(assembly, id))]));
  // A closure point's member may sit still (a slot on the frame). Its chain is not a joint.
  const chainOf = (id: string) => ancestors.get(id) ?? new Set(chain(assembly, id));
  const columns = ids.map(() => [] as number[]);
  const errors: number[] = [];
  closures.forEach((closure) => {
    const poseA = poses.get(closure.a.member), poseB = poses.get(closure.b.member);
    const pa = poseA ? applyPose(poseA, closure.a.at) : [0, 0, 0] as Vec3;
    const pb = poseB ? applyPose(poseB, closure.b.at) : [0, 0, 0] as Vec3;
    const delta = sub(pa, pb);
    if (closure.kind !== "line" || !closure.b.along) {
      errors.push(delta[0], delta[1], delta[2]);
    } else {
      const along = turnDir(poseB ?? IDENTITY_POSE, closure.b.along);
      const s = dot(delta, along);
      const rest = sub(delta, scale(along, s));
      const { u, v } = lineBasis(along);
      errors.push(dot(rest, u), dot(rest, v));
    }
    ids.forEach((id, j) => {
      const va = pointRate(assembly, poses, chainOf(closure.a.member), closure.a.member, closure.a.at, id);
      const vb = pointRate(assembly, poses, chainOf(closure.b.member), closure.b.member, closure.b.at, id);
      const dDelta = sub(va, vb);
      const per = perDegree && kindOf(assembly, id) === "hinge" ? DEG : 1;
      if (closure.kind !== "line" || !closure.b.along) {
        columns[j]!.push(dDelta[0] * per, dDelta[1] * per, dDelta[2] * per);
      } else {
        const along = turnDir(poseB ?? IDENTITY_POSE, closure.b.along);
        const world = jointWorld(assembly, poses, id);
        const spins = world && world.kind === "hinge" && chainOf(closure.b.member).has(id) ? cross(world.axis, along) : [0, 0, 0] as Vec3;
        const row = lineRate(along, delta, dDelta, spins);
        columns[j]!.push(row[0] * per, row[1] * per);
      }
    });
  });
  let gap = 0, at = 0;
  for (const width of widths) {
    let sum = 0;
    for (let k = 0; k < width; k += 1) sum += (errors[at + k] ?? 0) ** 2;
    gap = Math.max(gap, Math.sqrt(sum));
    at += width;
  }
  return { ids, columns, error: errors, gap };
}

/** The numeric jacobian's units: hinge columns per degree, slide columns per mm. For the D-L1 check against `loopNumericJacobian`. */
export function loopAnalyticColumns(assembly: Assembly): { ids: string[]; columns: number[][] } | { reason: string } {
  const built = constraintColumns(assembly, true);
  if (!built) return { reason: "This assembly has no loop joint." };
  return { ids: built.ids, columns: built.columns };
}

let augScratch = new Float64Array(64);
let solScratch = new Float64Array(16);

function hypotArr(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) { const v = values[i]!; sum += v * v; }
  return Math.sqrt(sum);
}

function leastSquares(cols: Float64Array[], rhs: Float64Array): Float64Array | null {
  const n = cols.length, m = rhs.length;
  if (!n || !m) return null;
  const w = n + 1;
  if (augScratch.length < n * w) augScratch = new Float64Array(n * w);
  if (solScratch.length < n) solScratch = new Float64Array(n);
  const aug = augScratch;
  let scaleA = 0;
  for (let i = 0; i < n; i += 1) {
    const ci = cols[i]!;
    for (let j = 0; j < n; j += 1) {
      const cj = cols[j]!;
      let s = 0;
      for (let k = 0; k < m; k += 1) s += ci[k]! * cj[k]!;
      aug[i * w + j] = s;
      const abs = s < 0 ? -s : s;
      if (abs > scaleA) scaleA = abs;
    }
    let s = 0;
    for (let k = 0; k < m; k += 1) s += ci[k]! * rhs[k]!;
    aug[i * w + n] = s;
  }
  for (let col = 0; col < n; col += 1) {
    let best = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(aug[r * w + col]!) > Math.abs(aug[best * w + col]!)) best = r;
    const lead = aug[best * w + col]!;
    if (!(Math.abs(lead) > 1e-14 * (scaleA + 1))) return null;
    if (best !== col) for (let c = 0; c < w; c += 1) { const t = aug[col * w + c]!; aug[col * w + c] = aug[best * w + c]!; aug[best * w + c] = t; }
    for (let c = col; c <= n; c += 1) aug[col * w + c]! /= lead;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = aug[r * w + col]!;
      if (f === 0) continue;
      for (let c = col; c <= n; c += 1) aug[r * w + c]! -= f * aug[col * w + c]!;
    }
  }
  const out = solScratch;
  for (let r = 0; r < n; r += 1) out[r] = aug[r * w + n]!;
  return out;
}

/**
 * G with Gᵢ = 1 and J_d G_d = −Jᵢ. A dependent column already in the span of the others is dropped, the same residual
 * test as the kinematic rank. Null when the remaining block cannot cancel the independent column.
 */
let rhsScratch = new Float64Array(0);
let residScratch = new Float64Array(0);

function negated(column: ArrayLike<number>): Float64Array {
  const m = column.length;
  if (rhsScratch.length !== m) rhsScratch = new Float64Array(m);
  for (let i = 0; i < m; i += 1) rhsScratch[i] = -column[i]!;
  return rhsScratch;
}

let residF = new Float64Array(0);
let workF = new Float64Array(0);
const basisF: Float64Array[] = [];
const keptIdx: number[] = [];
const keptCols: Float64Array[] = [];
/** Least-squares residual of the last `reducedG`, over the independent column. Infinity when G was not built. */
let reducedRatio = Infinity;

/** `relativeResidual` without a fresh array per column. The same drop and the same ratio. */
function residualOf(free: Float64Array[], column: Float64Array): number {
  const m = column.length;
  let scale = 0;
  for (let i = 0; i < m; i += 1) { const v = column[i]!; scale += v * v; }
  scale = Math.sqrt(scale);
  if (!(scale > 1e-15)) return 0;
  if (residF.length !== m) residF = new Float64Array(m);
  residF.set(column);
  let biggest = scale;
  for (let c = 0; c < free.length; c += 1) {
    const col = free[c]!;
    let sum = 0;
    for (let i = 0; i < m; i += 1) { const v = col[i]!; sum += v * v; }
    const nrm = Math.sqrt(sum);
    if (nrm > biggest) biggest = nrm;
  }
  const drop = biggest * 1e-8;
  let bcount = 0;
  if (workF.length !== m) workF = new Float64Array(m);
  for (let s = 0; s < free.length; s += 1) {
    const source = free[s]!;
    for (let i = 0; i < m; i += 1) workF[i] = source[i]!;
    for (let b = 0; b < bcount; b += 1) {
      const q = basisF[b]!;
      let dot = 0;
      for (let i = 0; i < m; i += 1) dot += workF[i]! * q[i]!;
      for (let i = 0; i < m; i += 1) workF[i]! -= dot * q[i]!;
    }
    let vn = 0;
    for (let i = 0; i < m; i += 1) vn += workF[i]! * workF[i]!;
    vn = Math.sqrt(vn);
    if (vn < drop) continue;
    let q = basisF[bcount];
    if (!q || q.length !== m) { q = new Float64Array(m); basisF[bcount] = q; }
    const inv = 1 / vn;
    for (let i = 0; i < m; i += 1) q[i] = workF[i]! * inv;
    bcount += 1;
  }
  for (let b = 0; b < bcount; b += 1) {
    const q = basisF[b]!;
    let dot = 0;
    for (let i = 0; i < m; i += 1) dot += residF[i]! * q[i]!;
    for (let i = 0; i < m; i += 1) residF[i]! -= dot * q[i]!;
  }
  let rn = 0;
  for (let i = 0; i < m; i += 1) rn += residF[i]! * residF[i]!;
  return Math.sqrt(rn) / scale;
}

function reducedG(columns: Float64Array[], independent: number): Float64Array | null {
  const n = columns.length;
  const G = new Float64Array(n);
  G[independent] = 1;
  const rhs = negated(columns[independent]!);
  keptIdx.length = 0;
  keptCols.length = 0;
  for (let j = 0; j < n; j += 1) {
    if (j === independent) continue;
    if (residualOf(keptCols, columns[j]!) > DRIVE_SPAN) { keptIdx.push(j); keptCols.push(columns[j]!); }
  }
  const scaleRhs = hypotArr(rhs);
  if (!keptIdx.length) {
    reducedRatio = 0;
    return scaleRhs < 1e-8 ? G : null;
  }
  const sol = leastSquares(keptCols, rhs);
  if (!sol) { reducedRatio = Infinity; return null; }
  if (residScratch.length !== rhs.length) residScratch = new Float64Array(rhs.length);
  residScratch.set(rhs);
  for (let i = 0; i < keptIdx.length; i += 1) {
    G[keptIdx[i]!] = sol[i]!;
    const col = keptCols[i]!;
    const gain = sol[i]!;
    for (let r = 0; r < residScratch.length; r += 1) residScratch[r]! -= col[r]! * gain;
  }
  const ratio = scaleRhs > 1e-8 ? hypotArr(residScratch) / scaleRhs : 0;
  reducedRatio = ratio;
  if (ratio > 1e-4) return null;
  for (let i = 0; i < n; i += 1) if (!Number.isFinite(G[i]!)) return null;
  return G;
}

/** The independent column lies in the dependents' span: this joint can still drive. */
function driverOk(columns: Float64Array[], independent: number): boolean {
  keptCols.length = 0;
  for (let j = 0; j < columns.length; j += 1) if (j !== independent) keptCols.push(columns[j]!);
  return residualOf(keptCols, columns[independent]!) <= DRIVE_SPAN;
}

function quad(G: ArrayLike<number>, M: Float64Array[]): number {
  const n = G.length;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const row = M[i]!;
    let acc = 0;
    for (let j = 0; j < n; j += 1) acc += row[j]! * G[j]!;
    sum += G[i]! * acc;
  }
  return sum;
}

function dotG(G: ArrayLike<number>, Q: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < Q.length; i += 1) sum += G[i]! * Q[i]!;
  return sum;
}

/**
 * The force the midpoint step applies. Solving M (v₁ − v₀) / h = Q − ½ M′ (v₀² − v₀ v₁ + v₁²) makes the
 * step's change in ½ M v² cancel the Coriolis work when M′ is taken constant across the step. The explicit
 * v₀² form is the fallback when that quadratic has no real root.
 */
function coriolisForce(Q: number, dMr: number, Mr: number, v0: number, h: number): number {
  const explicit = Q - 0.5 * dMr * v0 * v0;
  if (!(Mr > 0) || !(h > 0) || !Number.isFinite(dMr)) return explicit;
  const d = (h * dMr) / (2 * Mr);
  if (!(Math.abs(d) > 1e-18)) return explicit;
  const A = d;
  const B = 1 - d * v0;
  const C = d * v0 * v0 - v0 - (h / Mr) * Q;
  const disc = B * B - 4 * A * C;
  if (!(disc >= 0)) return explicit;
  const q = -0.5 * (B + (B >= 0 ? 1 : -1) * Math.sqrt(disc));
  if (!(q !== 0)) return explicit;
  const v1 = C / q;
  if (!Number.isFinite(v1)) return explicit;
  return ((v1 - v0) * Mr) / h;
}

interface State { columns: Float64Array[]; G: Float64Array; M: Float64Array[]; Q: Float64Array; Mr: number; gap: number }

interface MassBody {
  member: number;
  massG: number;
  pieces: readonly BakedPiece[];
  /** 1 when loop joint j moves this body. An undriven body adds nothing to M or Q. */
  drive: Uint8Array;
}

function massBodies(rig: PoseRig, bodies: ReadonlyMap<string, BodyLike>, baked: ReadonlyMap<string, BakedPiece[]>): MassBody[] {
  const n = rig.jointCount();
  const out: MassBody[] = [];
  for (const [id, body] of bodies) {
    const pieces = baked.get(id);
    if (!pieces?.length) continue;
    const member = rig.memberOf(id);
    const drive = new Uint8Array(n);
    let any = false;
    for (let j = 0; j < n; j += 1) if (member >= 0 && rig.drives(member, j)) { drive[j] = 1; any = true; }
    if (!any) continue;
    out.push({ member, massG: body.massG, pieces, drive });
  }
  return out;
}

interface EvalBuf {
  cols: Float64Array[];
  error: number[];
  M: Float64Array[];
  Q: Float64Array;
  Jv: Float64Array;
  Jw: Float64Array;
  applied: Float64Array;
  mass: BodyMass;
}

function makeBuf(n: number, m: number): EvalBuf {
  return {
    cols: Array.from({ length: n }, () => new Float64Array(m)),
    error: new Array<number>(m).fill(0),
    M: Array.from({ length: n }, () => new Float64Array(n)),
    Q: new Float64Array(n),
    Jv: new Float64Array(n * 3),
    Jw: new Float64Array(n * 3),
    applied: new Float64Array(3),
    mass: { mass: 0, c: new Float64Array(3), inertia: new Float64Array(9) },
  };
}

function rowCount(assembly: Assembly): number {
  let m = 0;
  for (const closure of assembly.closures ?? []) m += closure.kind === "line" && closure.b.along ? 2 : 3;
  return m;
}

const spa = new Float64Array(3);
const spb = new Float64Array(3);
const sva = new Float64Array(3);
const svb = new Float64Array(3);
const saxis = new Float64Array(3);
const spoint = new Float64Array(3);
const salong = new Float64Array(3);
const sspin = new Float64Array(3);
let jAx = new Float64Array(48);
let jPt = new Float64Array(48);
let cachedRig: PoseRig | null = null;
let cachedGen = -1;

/** Unit axis and pivot of every loop joint, once per pose. A second call at the same pose is a no-op. */
function cacheFrames(rig: PoseRig, n: number): void {
  if (cachedRig === rig && cachedGen === rig.gen) return;
  if (jAx.length < n * 3) { jAx = new Float64Array(n * 3); jPt = new Float64Array(n * 3); }
  for (let j = 0; j < n; j += 1) {
    rig.jointWorld(rig.jointMember(j), saxis, spoint);
    jAx[j * 3] = saxis[0]!; jAx[j * 3 + 1] = saxis[1]!; jAx[j * 3 + 2] = saxis[2]!;
    jPt[j * 3] = spoint[0]!; jPt[j * 3 + 1] = spoint[1]!; jPt[j * 3 + 2] = spoint[2]!;
  }
  cachedRig = rig;
  cachedGen = rig.gen;
}

/** ∂(world point)/∂q. The point is already in world; a joint that does not move `member` writes zero. */
function rateFrom(rig: PoseRig, member: number, wx: number, wy: number, wz: number, joint: number, out: Float64Array): void {
  if (member < 0 || !rig.drives(member, joint)) { out[0] = 0; out[1] = 0; out[2] = 0; return; }
  const o = joint * 3;
  const ax = jAx[o]!, ay = jAx[o + 1]!, az = jAx[o + 2]!;
  if (rig.jointKind(joint) === 2) { out[0] = ax; out[1] = ay; out[2] = az; return; }
  const dx = wx - jPt[o]!, dy = wy - jPt[o + 1]!, dz = wz - jPt[o + 2]!;
  out[0] = ay * dz - az * dy;
  out[1] = az * dx - ax * dz;
  out[2] = ax * dy - ay * dx;
}

/** Analytic ∂Φ/∂q into reused columns, per radian or per mm. Returns the greatest closure gap, mm. */
function columnsFromRig(rig: PoseRig, assembly: Assembly, cols: Float64Array[], error: number[]): number {
  const closures = assembly.closures ?? [];
  const n = cols.length;
  cacheFrames(rig, n);
  let row = 0, gap = 0;
  for (const closure of closures) {
    const a = rig.memberOf(closure.a.member), b = rig.memberOf(closure.b.member);
    const aa = closure.a.at, bb = closure.b.at;
    rig.pointAt(a, aa[0], aa[1], aa[2], spa, 0);
    rig.pointAt(b, bb[0], bb[1], bb[2], spb, 0);
    const dx = spa[0]! - spb[0]!, dy = spa[1]! - spb[1]!, dz = spa[2]! - spb[2]!;
    const line = closure.kind === "line" && closure.b.along ? closure.b.along : null;
    const width = line ? 2 : 3;
    if (!line) { error[row] = dx; error[row + 1] = dy; error[row + 2] = dz; }
    else {
      rig.dirAt(b, line[0], line[1], line[2], salong);
      const s = dx * salong[0]! + dy * salong[1]! + dz * salong[2]!;
      const rx = dx - salong[0]! * s, ry = dy - salong[1]! * s, rz = dz - salong[2]! * s;
      const basis = lineBasis(salong as unknown as Vec3);
      error[row] = basis.u[0] * rx + basis.u[1] * ry + basis.u[2] * rz;
      error[row + 1] = basis.v[0] * rx + basis.v[1] * ry + basis.v[2] * rz;
    }
    const pax = spa[0]!, pay = spa[1]!, paz = spa[2]!;
    const pbx = spb[0]!, pby = spb[1]!, pbz = spb[2]!;
    for (let j = 0; j < n; j += 1) {
      rateFrom(rig, a, pax, pay, paz, j, sva);
      rateFrom(rig, b, pbx, pby, pbz, j, svb);
      const ddx = sva[0]! - svb[0]!, ddy = sva[1]! - svb[1]!, ddz = sva[2]! - svb[2]!;
      const col = cols[j]!;
      if (!line) { col[row] = ddx; col[row + 1] = ddy; col[row + 2] = ddz; }
      else {
        const spins = rig.jointKind(j) === 1 && rig.drives(b, j);
        if (spins) {
          const o = j * 3;
          sspin[0] = jAx[o + 1]! * salong[2]! - jAx[o + 2]! * salong[1]!;
          sspin[1] = jAx[o + 2]! * salong[0]! - jAx[o]! * salong[2]!;
          sspin[2] = jAx[o]! * salong[1]! - jAx[o + 1]! * salong[0]!;
        } else { sspin[0] = 0; sspin[1] = 0; sspin[2] = 0; }
        const pair = lineRate(salong as unknown as Vec3, [dx, dy, dz], [ddx, ddy, ddz], sspin as unknown as Vec3);
        col[row] = pair[0];
        col[row + 1] = pair[1];
      }
    }
    let sum = 0;
    for (let k = 0; k < width; k += 1) sum += (error[row + k] ?? 0) ** 2;
    gap = Math.max(gap, Math.sqrt(sum));
    row += width;
  }
  return gap;
}

function massFromRig(rig: PoseRig, bodies: readonly MassBody[], g: number, buf: EvalBuf): void {
  const n = buf.Q.length;
  const M = buf.M, Q = buf.Q;
  for (let i = 0; i < n; i += 1) {
    Q[i] = 0;
    M[i]!.fill(0);
  }
  const { Jv, Jw, applied, mass } = buf;
  cacheFrames(rig, n);
  for (let b = 0; b < bodies.length; b += 1) {
    const body = bodies[b]!;
    const drive = body.drive;
    rig.massOf(body.pieces, body.massG, mass);
    for (let j = 0; j < n; j += 1) {
      const jv = j * 3;
      if (drive[j] !== 1) {
        Jv[jv] = 0; Jv[jv + 1] = 0; Jv[jv + 2] = 0;
        Jw[jv] = 0; Jw[jv + 1] = 0; Jw[jv + 2] = 0;
        continue;
      }
      const o = j * 3;
      const ax = jAx[o]!, ay = jAx[o + 1]!, az = jAx[o + 2]!;
      if (rig.jointKind(j) === 2) {
        Jv[jv] = ax; Jv[jv + 1] = ay; Jv[jv + 2] = az;
        Jw[jv] = 0; Jw[jv + 1] = 0; Jw[jv + 2] = 0;
      } else {
        const dx = mass.c[0]! - jPt[o]!, dy = mass.c[1]! - jPt[o + 1]!, dz = mass.c[2]! - jPt[o + 2]!;
        Jv[jv] = ay * dz - az * dy;
        Jv[jv + 1] = az * dx - ax * dz;
        Jv[jv + 2] = ax * dy - ay * dx;
        Jw[jv] = ax; Jw[jv + 1] = ay; Jw[jv + 2] = az;
      }
    }
    const I = mass.inertia;
    for (let i = 0; i < n; i += 1) {
      const iv = i * 3;
      Q[i]! += mass.mass * Jv[iv + 2]! * -g;
      for (let j = i; j < n; j += 1) {
        const jv = j * 3;
        const vx = Jv[iv]! * Jv[jv]! + Jv[iv + 1]! * Jv[jv + 1]! + Jv[iv + 2]! * Jv[jv + 2]!;
        const wx = Jw[jv]!, wy = Jw[jv + 1]!, wz = Jw[jv + 2]!;
        applied[0] = I[0]! * wx + I[1]! * wy + I[2]! * wz;
        applied[1] = I[3]! * wx + I[4]! * wy + I[5]! * wz;
        applied[2] = I[6]! * wx + I[7]! * wy + I[8]! * wz;
        const ww = Jw[iv]! * applied[0]! + Jw[iv + 1]! * applied[1]! + Jw[iv + 2]! * applied[2]!;
        const value = mass.mass * vx + ww;
        M[i]![j]! += value;
        if (i !== j) M[j]![i]! += value;
      }
    }
  }
}

/** G, M(q) and the gap at the rig's current pose. Columns stay in `buf` for the caller that projects. */
function poseState(rig: PoseRig, assembly: Assembly, independent: number, bodies: readonly MassBody[], g: number, buf: EvalBuf, knownGap: number | null): State | null {
  const gap = knownGap === null ? columnsFromRig(rig, assembly, buf.cols, buf.error) : knownGap;
  const G = reducedG(buf.cols, independent);
  // The least-squares residual is the same span test as driverOk when it is already under DRIVE_SPAN.
  if (!G || (reducedRatio > DRIVE_SPAN && !driverOk(buf.cols, independent))) return null;
  massFromRig(rig, bodies, g, buf);
  const Mr = quad(G, buf.M);
  if (!(Mr > 0) || !Number.isFinite(Mr)) return null;
  return { columns: buf.cols, G, M: buf.M, Q: buf.Q, Mr, gap };
}

function bakeBodies(rig: PoseRig, pieces: ReadonlyMap<string, MassPiece[]>): Map<string, BakedPiece[]> {
  const out = new Map<string, BakedPiece[]>();
  for (const [id, rows] of pieces) {
    out.set(id, rows.map((piece) => bakePiece(piece.integrals, piece.local, piece.density, rig.memberOf(piece.member))));
  }
  return out;
}

function round(value: number, digits: number): number {
  return Math.round(value * 10 ** digits) / 10 ** digits;
}

function withTime(text: string, t: number): string {
  return `${text} at ${t.toFixed(4)} s`;
}

/**
 * The reduced coordinate. `bodies` are the ones buildSystem admitted; the independent one leads `coord`, and the
 * dependents are not stepper coordinates. Their joint values live on `assembly`.
 */
class LoopRuntime implements LoopModel {
  assembly: Assembly;
  readonly independent: string;
  readonly jointIds: string[];
  projections = 0;
  gap: number;
  stopped: string | null = null;
  broke = false;
  private rig: PoseRig;
  private readonly index: number;
  private readonly kinds: Kind[];
  private readonly bodies: ReadonlyMap<string, BodyLike>;
  private readonly baked: ReadonlyMap<string, BakedPiece[]>;
  private readonly g: number;
  private readonly names: (id: string) => string;
  private readonly coord: CoordLike;
  private readonly lead: BodyLike;
  /** Torque on a hinge, g·mm²/s², in that hinge's sense. Mapped through G each step. */
  private readonly torqueJoint: number;
  private readonly torque: number;
  private readonly buf: EvalBuf;
  private readonly snapQ: Float64Array;
  private readonly workQ: Float64Array;
  private readonly projQ: Float64Array;
  private readonly plusQ: Float64Array;
  private readonly heldMass: BodyMass;
  private readonly anyDrive: boolean;
  private readonly anyHeld: boolean;
  private readonly forceQ: Float64Array;
  private readonly followers: readonly CoupledFollower[];
  private massList: MassBody[];
  private endQ: Float64Array | null = null;
  private endG: Float64Array | null = null;
  private savedInertia = 0;
  private savedTorque = 0;
  private G0: Float64Array | null = null;
  private Gmid: Float64Array | null = null;
  private h = 0;

  constructor(assembly: Assembly, ids: string[], independent: string, bodies: ReadonlyMap<string, BodyLike>, baked: ReadonlyMap<string, BakedPiece[]>, g: number, names: (id: string) => string, coord: CoordLike, lead: BodyLike, torqueJoint: number, torque: number, gap: number, rig: PoseRig, followers: readonly CoupledFollower[] = []) {
    this.assembly = assembly;
    this.rig = rig;
    this.jointIds = ids;
    this.independent = independent;
    this.index = ids.indexOf(independent);
    this.kinds = ids.map((id) => kindOf(assembly, id) ?? "hinge");
    this.bodies = bodies;
    this.baked = baked;
    this.g = g;
    this.names = names;
    this.coord = coord;
    this.lead = lead;
    this.torqueJoint = torqueJoint;
    this.torque = torque;
    this.gap = gap;
    this.buf = makeBuf(ids.length, rowCount(assembly));
    this.snapQ = new Float64Array(ids.length);
    this.workQ = new Float64Array(ids.length);
    this.projQ = new Float64Array(ids.length);
    this.plusQ = new Float64Array(ids.length);
    this.forceQ = new Float64Array(ids.length);
    this.massList = massBodies(rig, bodies, baked);
    this.heldMass = { mass: 0, c: new Float64Array(3), inertia: new Float64Array(9) };
    this.anyDrive = [...bodies.values()].some((body) => body.drives);
    this.anyHeld = [...bodies.values()].some((body) => !body.drives);
    this.followers = followers;
  }

  potential(drive: boolean): number {
    if (drive ? !this.anyDrive : !this.anyHeld) return 0;
    let sum = 0;
    for (const body of this.bodies.values()) {
      if (body.drives !== drive) continue;
      const rows = this.baked.get(body.object);
      if (!rows?.length) continue;
      this.rig.massOf(rows, body.massG, this.heldMass);
      sum += this.heldMass.mass * this.g * this.heldMass.c[2]!;
    }
    return sum;
  }

  private nativeOf(q: number): number {
    const per = this.lead.kind === "hinge" ? this.lead.scale / DEG : this.lead.scale;
    return this.lead.start + q * per;
  }

  private sameQ(a: Float64Array, b: Float64Array): boolean {
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  }

  /** G and the gap at the rig's pose. `knownGap` reuses columns a projection already built at this pose. */
  private eval(knownGap: number | null = null): State | null {
    return poseState(this.rig, this.assembly, this.index, this.massList, this.g, this.buf, knownGap);
  }

  private vRef: number | null = null;

  begin(step: LoopStep, h: number): boolean {
    this.broke = false;
    this.h = h;
    // A caller may replace the assembly between steps (a test that opens a pin). The rig then follows the new joints.
    if (this.rig.assembly !== this.assembly) {
      this.rig = new PoseRig(this.assembly, this.jointIds);
      this.massList = massBodies(this.rig, this.bodies, this.baked);
      this.endG = null;
    }
    this.rig.read(this.snapQ);
    this.savedInertia = this.coord.inertia;
    this.savedTorque = this.coord.torque;
    this.vRef = step.v[0] ?? 0;
    if (this.endQ && this.endG && this.sameQ(this.endQ, this.snapQ)) {
      this.G0 = this.endG;
      return true;
    }
    const state = this.eval();
    if (!state) {
      this.rig.publish();
      this.stopped = withTime(loopSentence(this.assembly, this.independent, this.names, { gap: this.gap, closure: this.assembly.closures?.[0] }), step.t);
      this.G0 = null;
      this.endG = null;
      return false;
    }
    this.G0 = state.G;
    this.gap = state.gap;
    return true;
  }

  restore(): void {
    this.rig.write(this.snapQ);
    this.rig.publish();
    this.endG = null;
    this.coord.inertia = this.savedInertia;
    this.coord.torque = this.savedTorque;
    this.broke = false;
  }

  /**
   * One Newton step of the dependents, matching `projectDependents`: drop a redundant column, and skip a large correction.
   * Returns the gap when the pose did not move, so the following eval can reuse the columns. Null when it did move.
   */
  private project(): number | null {
    const gap = columnsFromRig(this.rig, this.assembly, this.buf.cols, this.buf.error);
    if (gap <= 1e-8) return gap;
    keptIdx.length = 0;
    keptCols.length = 0;
    for (let j = 0; j < this.jointIds.length; j += 1) {
      if (j === this.index) continue;
      if (residualOf(keptCols, this.buf.cols[j]!) > DRIVE_SPAN) { keptIdx.push(j); keptCols.push(this.buf.cols[j]!); }
    }
    if (!keptIdx.length) return gap;
    const rhs = negated(this.buf.error);
    const sol = leastSquares(keptCols, rhs);
    if (!sol) return gap;
    this.rig.read(this.projQ);
    for (let i = 0; i < keptIdx.length; i += 1) {
      const delta = sol[i]!;
      const kind = this.kinds[keptIdx[i]!]!;
      if (!Number.isFinite(delta) || Math.abs(delta) > (kind === "slide" ? 0.5 : 0.02)) return gap;
    }
    for (let i = 0; i < keptIdx.length; i += 1) {
      const j = keptIdx[i]!;
      this.projQ[j] = this.projQ[j]! + (this.kinds[j] === "hinge" ? sol[i]! / DEG : sol[i]!);
    }
    this.rig.write(this.projQ);
    return null;
  }

  private shift(base: Float64Array, G: Float64Array, eps: number): void {
    for (let j = 0; j < base.length; j += 1) this.plusQ[j] = base[j]! + nativeStep(this.kinds[j]!, G[j]!, eps);
    this.rig.write(this.plusQ);
  }

  forces(step: LoopStep, q: ArrayLike<number>, out: Float64Array): void {
    const G0 = this.G0;
    // A reading before a step (the pendulum's rest, the escapement's fit) is not a closure that failed.
    // Stopping here would publish the unset pose and mark the loop stopped.
    if (!G0) { out[0] = 0; return; }
    const v = step.v[0] ?? 0;
    this.workQ.set(this.snapQ);
    this.workQ[this.index] = this.nativeOf(q[0] ?? 0);
    for (let j = 0; j < this.workQ.length; j += 1) {
      if (j === this.index) continue;
      this.workQ[j] = this.snapQ[j]! + 0.5 * this.h * nativeStep(this.kinds[j]!, G0[j]!, v);
    }
    this.rig.write(this.workQ);
    const known = this.project();
    const mid = this.eval(known);
    if (!mid) { this.broke = true; this.stop(step.t); return; }
    this.Gmid = mid.G;
    this.forceQ.set(mid.Q);
    // The derivative is about the tangent midpoint, as the assembly path was: the projection corrects the pose Mr is
    // read at, and the shift is applied to the unprojected values. Q is copied first: the buffer is reused by the shifts.
    this.shift(this.workQ, mid.G, MASS_EPS);
    const plus = this.eval();
    this.shift(this.workQ, mid.G, -MASS_EPS);
    const minus = this.eval();
    const dMr = plus && minus ? (plus.Mr - minus.Mr) / (2 * MASS_EPS) : 0;
    const reducedTorque = this.torqueJoint >= 0 ? mid.G[this.torqueJoint]! * this.torque : 0;
    // Mᵣ a = Gᵀ Q − ½ (∂Mᵣ/∂q) v². v² is v₀² − v₀v₁ + v₁², the value that cancels the step's kinetic change
    // when Mᵣ varies; v₀² alone leaves a drift that halves with dt. Q already has gravity.
    const force = coriolisForce(dotG(mid.G, this.forceQ) + reducedTorque, dMr, mid.Mr, v, this.h);
    this.coord.torque = reducedTorque;
    step.setReduced(0, mid.Mr);
    out[0] = force;
    for (let c = 1; c < out.length; c += 1) out[c] = 0;
  }

  finish(step: LoopStep, q: Float64Array, v: Float64Array, h: number): boolean {
    const G0 = this.G0, Gmid = this.Gmid;
    if (!G0 || !Gmid) { this.broke = true; this.restore(); return true; }
    const v0 = this.vRef ?? 0;
    const v1 = v[0] ?? 0;
    this.workQ.set(this.snapQ);
    this.workQ[this.index] = this.nativeOf(q[0] ?? 0);
    for (let j = 0; j < this.workQ.length; j += 1) {
      if (j === this.index) continue;
      const moved = 0.5 * h * nativeStep(this.kinds[j]!, G0[j]!, v0) + 0.5 * h * nativeStep(this.kinds[j]!, Gmid[j]!, v1);
      this.workQ[j] = this.snapQ[j]! + moved;
    }
    this.rig.write(this.workQ);
    const known = this.project();
    let state = this.eval(known);
    let gap = state?.gap ?? this.gapOfAssembly();
    if (gap > CLOSE_MM) {
      const before = this.held(state?.Mr ?? this.coord.inertia, v1);
      this.rig.publish();
      const solved = solveLoops(this.assembly, { driven: new Set([this.independent]), names: this.names });
      this.projections += 1;
      if (solved.gap > FAIL_MM) {
        const sentence = loopSentence(this.assembly, this.independent, this.names, solved.cause, solved.assembly);
        this.restore();
        this.stopped = withTime(sentence, step.t);
        return true;
      }
      this.assembly = solved.assembly;
      this.rig = new PoseRig(this.assembly, this.jointIds);
      this.massList = massBodies(this.rig, this.bodies, this.baked);
      state = this.eval();
      if (!state) {
        const sentence = loopSentence(this.posedSnap(), this.independent, this.names, solved.cause, solved.assembly);
        this.restore();
        this.stopped = withTime(sentence, step.t);
        return true;
      }
      gap = state.gap;
      const after = this.held(state.Mr, v1);
      step.ledger.out.projection = (step.ledger.out.projection ?? 0) + (before - after);
    }
    if (!state) {
      this.restore();
      this.stopped = withTime(loopSentence(this.assembly, this.independent, this.names, { gap, closure: this.assembly.closures?.[0] }), step.t);
      return true;
    }
    this.gap = gap;
    this.rig.publish();
    const limited = this.dependentPast();
    if (limited) {
      const sentence = loopSentence(this.assembly, this.independent, this.names, { gap, closure: this.assembly.closures?.[0], limited }, this.assembly);
      this.restore();
      this.stopped = withTime(sentence, step.t);
      return true;
    }
    this.placeFollowers();
    if (!this.endQ) this.endQ = new Float64Array(this.snapQ.length);
    this.rig.read(this.endQ);
    this.endG = state.G;
    step.setReduced(0, state.Mr);
    return false;
  }

  private gapOfAssembly(): number {
    this.rig.publish();
    return closureGapMm(this.assembly, () => IDENTITY_POSE);
  }

  /** The pose the step started from, posed onto the assembly for a sentence. */
  private posedSnap(): Assembly {
    this.rig.write(this.snapQ);
    this.rig.publish();
    return this.assembly;
  }

  /** The step cannot be taken. The sentence quotes the last held pose, and the run stops. */
  private stop(t: number): void {
    if (this.stopped) return;
    this.stopped = withTime(loopSentence(this.posedSnap(), this.independent, this.names, { gap: this.gap, closure: this.assembly.closures?.[0] }), t);
  }

  /** A dependent joint outside its own limits. The independent joint's stop stays a Gauss–Seidel row. */
  private dependentPast(): string | null {
    for (let j = 0; j < this.jointIds.length; j += 1) {
      if (j === this.index) continue;
      const id = this.jointIds[j]!;
      const body = this.bodies.get(id);
      if (!body) continue;
      const at = this.rig.at(j);
      if (body.min !== undefined && at < body.min - 1e-6) return id;
      if (body.max !== undefined && at > body.max + 1e-6) return id;
    }
    return null;
  }

  /** The ratio coupling's follower, from the driver's move since the run started. Not a second coordinate. */
  private placeFollowers(): void {
    if (!this.followers.length) return;
    for (const row of this.followers) {
      const driven = this.assembly.members.find((member) => member.object === row.id);
      const joint = driven?.joint;
      if (joint?.kind !== "hinge" && joint?.kind !== "slide") continue;
      const now = jointAt(this.assembly.members.find((member) => member.object === row.driver)?.joint);
      const next = row.start + row.ratio * (now - row.driverStart);
      if (joint.kind === "hinge") joint.angle = next;
      else joint.travel = next;
    }
  }

  /** Kinetic plus the bodies' potential. A drive weight's fall is booked by the stepper, not here. */
  private held(mr: number, v: number): number {
    return 0.5 * mr * v * v + this.potential(false);
  }
}

function pickIndependent(assembly: Assembly, prefer: string | null, names: (id: string) => string): string | { reason: string } {
  if (prefer && loopKeyRefusals(assembly, new Set([prefer]), names).length === 0) return prefer;
  const followers = loopFollowerIds(assembly);
  const ids: string[] = [];
  for (const closure of assembly.closures ?? []) for (const id of loopJointIds(assembly, closure)) if (!ids.includes(id)) ids.push(id);
  const choice = [...ids].sort((a, b) => depth(assembly, a) - depth(assembly, b)).find((id) => !followers.has(id));
  if (choice) return choice;
  const driver = prefer ?? ids[0] ?? "";
  return { reason: loopSentence(assembly, driver, names, { gap: closureGapMm(assembly, () => IDENTITY_POSE), closure: assembly.closures?.[0] }) };
}

/**
 * A rigid coupling whose driver is a loop joint and whose follower is not. The follower is not a coordinate: each
 * accepted step sets it from the driver's move at `ratio`. A ratchet, a clutch or a planet carrier is not one of these.
 */
export function loopFollowers(assembly: Assembly, loopIds: ReadonlySet<string>): { id: string; driver: string; ratio: number }[] {
  const out: { id: string; driver: string; ratio: number }[] = [];
  for (const row of assembly.couplings ?? []) {
    if (!rigidCoupling(row) || !loopIds.has(row.driver) || loopIds.has(row.driven)) continue;
    out.push({ id: row.driven, driver: row.driver, ratio: row.ratio });
  }
  return out;
}

function rigidCoupling(row: Coupling): boolean {
  return row.kind !== "ratchet" && row.kind !== "clutch" && !row.carrier;
}

interface CoupledFollower { id: string; driver: string; ratio: number; start: number; driverStart: number }

/** The system of a tied chain: one reduced coordinate, or why the pose is already a dead point. */
export function reducedLoop(assembly: Assembly, bodies: BodyLike[], pieces: ReadonlyMap<string, MassPiece[]>, inputs: { friction: number; pinRadiusMm: number; restitution: number; drive?: DriveLike }, nameOf: (id: string) => string, g: number, drive: DriveLike | undefined, driveBody: BodyLike | undefined): ReducedBuilt | { reason: string } {
  const names = (id: string) => nameOf(id);
  const onLoop = (id: string) => (assembly.closures ?? []).some((closure) => loopPathIds(assembly, closure).includes(id));
  const prefer = driveBody && onLoop(driveBody.object) ? driveBody.object : null;
  const picked = pickIndependent(assembly, prefer, names);
  if (typeof picked !== "string") return picked;
  const lead = bodies.find((body) => body.object === picked);
  if (!lead) return { reason: `${nameOf(picked)} does not move: it has no joint, or it is held.` };
  const notes: string[] = [];
  let torqueJoint = -1;
  let torque = 0;
  if (prefer && drive?.torqueNmm !== undefined) {
    if (!driveBody || driveBody.kind !== "hinge") return { reason: `${driveBody?.name ?? nameOf(drive.member)} slides: a torque drives a hinge. Give a weight, or drive its drum.` };
    torqueJoint = -2;
    torque = drive.torqueNmm * N_MM;
  } else if (prefer && drive?.weightG !== undefined && drive.radiusMm === undefined && driveBody?.kind === "slide") {
    const solid = driveBody.massG;
    driveBody.massG = drive.weightG;
    driveBody.drives = true;
    notes.push(`The weight is ${driveBody.name}, taken as ${drive.weightG} g in place of its solid's ${round(solid, 1)} g, on an inextensible, massless cord; it does not swing.`);
  } else if (prefer && (drive?.weightG !== undefined || drive?.radiusMm !== undefined)) {
    return { reason: "A weight hangs on a cord: couple a drum to the weight's slide (Couplings: Winch), or give the drum's radius." };
  }
  lead.coord = 0;
  lead.scale = 1;
  const owned = structuredClone(assembly);
  const ids: string[] = [];
  for (const closure of owned.closures ?? []) for (const id of loopPathIds(owned, closure)) if (!ids.includes(id) && bodies.some((body) => body.object === id)) ids.push(id);
  const index = ids.indexOf(picked);
  if (index < 0) return { reason: `${lead.name} is not a joint of this loop.` };
  const byId = new Map(bodies.map((body) => [body.object, body]));
  const rig = new PoseRig(owned, ids);
  const baked = bakeBodies(rig, pieces);
  const state = poseState(rig, owned, index, massBodies(rig, byId, baked), g, makeBuf(ids.length, rowCount(owned)), null);
  if (!state) return { reason: loopSentence(owned, picked, names, { gap: closureGapMm(owned, () => IDENTITY_POSE), closure: owned.closures?.[0] }) };
  if (inputs.friction > 0 && lead.kind === "hinge") {
    lead.pinLoadG = lead.massG;
    lead.pinFriction = inputs.friction * inputs.pinRadiusMm * lead.massG * g;
  }
  const per = lead.kind === "hinge" ? lead.scale / DEG : lead.scale;
  let lo = -Infinity, hi = Infinity;
  for (const limit of [lead.min, lead.max]) {
    if (limit === undefined || per === 0) continue;
    const at = (limit - lead.start) / per;
    if (limit === lead.min ? per > 0 : per < 0) lo = Math.max(lo, at);
    else hi = Math.min(hi, at);
  }
  const coord: CoordLike = {
    lead: lead.object, name: lead.name, unit: lead.kind === "hinge" ? "rad" : "mm", inertia: state.Mr,
    friction: Math.abs(lead.pinFriction), viscous: 0, torque: 0, lo, hi, bodies: [bodies.indexOf(lead)],
  };
  const jointIndex = torqueJoint === -2 ? ids.indexOf(driveBody!.object) : -1;
  coord.torque = jointIndex >= 0 ? state.G[jointIndex]! * torque : 0;
  const followerRows = loopFollowers(owned, new Set(ids)).map((row) => ({
    ...row,
    start: jointAt(owned.members.find((member) => member.object === row.id)?.joint),
    driverStart: jointAt(owned.members.find((member) => member.object === row.driver)?.joint),
  }));
  const loop = new LoopRuntime(owned, ids, picked, byId, baked, g, names, coord, lead, jointIndex, torque, state.gap, rig, followerRows);
  return { coords: [coord], notes, loop };
}
