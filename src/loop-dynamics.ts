/**
 * Coordinate partitioning for a closed loop (docs/plan-loop-dynamics.md, D-L1). One independent joint is integrated by
 * the existing stepper. The others are dependent rates from the loop's Jacobian, G = ∂q/∂qᵢ. The inertia the stepper
 * sees is Gᵀ M(q) G and the force is Gᵀ Q, with Q holding gravity, the drive and the Coriolis term from M(q). A pin is
 * projected with solveLoops only once its gap exceeds 1e-4 mm, and a gap that cannot be brought under 0.01 mm stops
 * the run. A joint whose parent moves is a body only when one of these closures ties its chain; that choice is made
 * in buildSystem.
 */
import { jointAt, solveAssembly, type Assembly, type Member } from "./assembly.ts";
import { bodyOf, withMass, type Integrals, type Mat3, type MassBody } from "./mass.ts";
import { applyPose, IDENTITY_POSE, thenPose, turnDir, type Affine } from "./model-space.ts";
import { turnInAssembly } from "./pose.ts";
import { closureGapMm, DRIVE_SPAN, loopFollowerIds, loopJointIds, loopKeyRefusals, loopSentence, relativeResidual, solveLoops } from "./pose-loops.ts";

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
const applyMat = (m: Mat3, v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];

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

function writeJoints(assembly: Assembly, values: ReadonlyMap<string, number>): Assembly {
  let current = assembly;
  for (const [id, value] of values) {
    const at = jointAt(memberOf(current, id)?.joint);
    const delta = value - at;
    if (!(Math.abs(delta) > 1e-12)) continue;
    const next = turnInAssembly(current, id, delta);
    if ("reason" in next) return current;
    current = next;
  }
  return current;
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
  for (const closure of assembly.closures ?? []) for (const id of loopJointIds(assembly, closure)) if (!ids.includes(id)) ids.push(id);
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

/**
 * One Newton step of the dependent joints at a fixed independent joint. The rate update follows the tangent; this puts
 * the pose back on the position constraint so the gap does not accumulate. A step that would move a joint by more than
 * a small correction is left to solveLoops.
 */
function projectDependents(assembly: Assembly, ids: string[], independent: number): Assembly {
  const built = constraintColumns(assembly, false);
  if (!built || built.gap <= 1e-8) return assembly;
  const kept: number[] = [];
  const keptCols: number[][] = [];
  for (let j = 0; j < built.columns.length; j += 1) {
    if (j === independent) continue;
    if (relativeResidual(keptCols, built.columns[j]!) > DRIVE_SPAN) { kept.push(j); keptCols.push(built.columns[j]!); }
  }
  if (!kept.length) return assembly;
  const sol = leastSquares(keptCols, built.error.map((value) => -value));
  if (!sol) return assembly;
  const values = new Map<string, number>();
  for (let i = 0; i < kept.length; i += 1) {
    const j = kept[i]!;
    const id = ids[j]!;
    const kind = kindOf(assembly, id);
    const delta = sol[i]!;
    if (!Number.isFinite(delta) || Math.abs(delta) > (kind === "slide" ? 0.5 : 0.02)) return assembly;
    const step = kind === "hinge" ? delta / DEG : delta;
    values.set(id, jointAt(memberOf(assembly, id)?.joint) + step);
  }
  return writeJoints(assembly, values);
}

/** The numeric jacobian's units: hinge columns per degree, slide columns per mm. For the D-L1 check against `loopNumericJacobian`. */
export function loopAnalyticColumns(assembly: Assembly): { ids: string[]; columns: number[][] } | { reason: string } {
  const built = constraintColumns(assembly, true);
  if (!built) return { reason: "This assembly has no loop joint." };
  return { ids: built.ids, columns: built.columns };
}

function leastSquares(cols: number[][], rhs: number[]): Float64Array | null {
  const n = cols.length, m = rhs.length;
  if (!n || !m) return null;
  const w = n + 1;
  const aug = new Float64Array(n * w);
  let scaleA = 0;
  for (let i = 0; i < n; i += 1) {
    const ci = cols[i]!;
    for (let j = 0; j < n; j += 1) {
      const cj = cols[j]!;
      let s = 0;
      for (let k = 0; k < m; k += 1) s += (ci[k] ?? 0) * (cj[k] ?? 0);
      aug[i * w + j] = s;
      scaleA = Math.max(scaleA, Math.abs(s));
    }
    let s = 0;
    for (let k = 0; k < m; k += 1) s += (ci[k] ?? 0) * (rhs[k] ?? 0);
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
  const out = new Float64Array(n);
  for (let r = 0; r < n; r += 1) out[r] = aug[r * w + n]!;
  return out;
}

/**
 * G with Gᵢ = 1 and J_d G_d = −Jᵢ. A dependent column already in the span of the others is dropped, the same residual
 * test as the kinematic rank. Null when the remaining block cannot cancel the independent column.
 */
function reducedG(columns: number[][], independent: number): Float64Array | null {
  const n = columns.length;
  const G = new Float64Array(n);
  G[independent] = 1;
  const rhs = columns[independent]!.map((value) => -value);
  const kept: number[] = [];
  const keptCols: number[][] = [];
  for (let j = 0; j < n; j += 1) {
    if (j === independent) continue;
    if (relativeResidual(keptCols, columns[j]!) > DRIVE_SPAN) { kept.push(j); keptCols.push(columns[j]!); }
  }
  const scaleRhs = Math.hypot(...rhs);
  if (!kept.length) return scaleRhs < 1e-8 ? G : null;
  const sol = leastSquares(keptCols, rhs);
  if (!sol) return null;
  const resid = rhs.slice();
  kept.forEach((j, i) => {
    G[j] = sol[i]!;
    const col = keptCols[i]!;
    for (let r = 0; r < resid.length; r += 1) resid[r]! -= (col[r] ?? 0) * sol[i]!;
  });
  if (scaleRhs > 1e-8 && Math.hypot(...resid) / scaleRhs > 1e-4) return null;
  for (const value of G) if (!Number.isFinite(value)) return null;
  return G;
}

/** The independent column lies in the dependents' span: this joint can still drive. */
function driverOk(columns: number[][], independent: number): boolean {
  const free: number[][] = [];
  columns.forEach((column, j) => { if (j !== independent) free.push(column); });
  return relativeResidual(free, columns[independent]!) <= DRIVE_SPAN;
}

interface MassEval { M: number[][]; Q: number[] }

function massAt(poses: ReadonlyMap<string, Affine>, pieces: readonly MassPiece[], grams: number): MassBody {
  const mass = bodyOf(pieces.map((piece) => ({ integrals: piece.integrals, densityGCm3: piece.density, pose: thenPose(piece.local, poses.get(piece.member) ?? IDENTITY_POSE) })));
  return grams > 0 && mass.massG > 0 && grams !== mass.massG ? withMass(mass, grams) : mass;
}

/** Joint-space M(q) and gravity's Q. Pieces of one body move together; a joint moves a body when it is that body or above it. */
function massMatrix(assembly: Assembly, ids: string[], bodies: ReadonlyMap<string, BodyLike>, pieces: ReadonlyMap<string, MassPiece[]>, g: number): MassEval {
  const poses = solveAssembly(assembly, () => IDENTITY_POSE).poses;
  const n = ids.length;
  const M = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const Q = new Array<number>(n).fill(0);
  const down: Vec3 = [0, 0, -g];
  for (const id of bodies.keys()) {
    const body = bodies.get(id)!;
    const rows = pieces.get(id);
    if (!rows?.length) continue;
    const mass = massAt(poses, rows, body.massG);
    const ancestors = new Set(chain(assembly, id));
    const Jv: Vec3[] = [];
    const Jw: Vec3[] = [];
    for (const jointId of ids) {
      if (!ancestors.has(jointId)) { Jv.push([0, 0, 0]); Jw.push([0, 0, 0]); continue; }
      const world = jointWorld(assembly, poses, jointId);
      if (!world) { Jv.push([0, 0, 0]); Jw.push([0, 0, 0]); continue; }
      if (world.kind === "slide") { Jv.push(world.axis); Jw.push([0, 0, 0]); }
      else { Jv.push(cross(world.axis, sub(mass.centreMm, world.point))); Jw.push(world.axis); }
    }
    for (let i = 0; i < n; i += 1) {
      Q[i]! += mass.massG * dot(Jv[i]!, down);
      for (let j = i; j < n; j += 1) {
        const value = mass.massG * dot(Jv[i]!, Jv[j]!) + dot(Jw[i]!, applyMat(mass.inertiaGmm2, Jw[j]!));
        M[i]![j]! += value;
        if (i !== j) M[j]![i]! += value;
      }
    }
  }
  return { M, Q };
}

function quad(G: ArrayLike<number>, M: number[][]): number {
  const n = G.length;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    let row = 0;
    for (let j = 0; j < n; j += 1) row += M[i]![j]! * G[j]!;
    sum += G[i]! * row;
  }
  return sum;
}

function dotG(G: ArrayLike<number>, Q: number[]): number {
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

interface State { columns: number[][]; G: Float64Array; M: number[][]; Q: number[]; Mr: number; gap: number }

function evaluate(assembly: Assembly, ids: string[], independent: number, bodies: ReadonlyMap<string, BodyLike>, pieces: ReadonlyMap<string, MassPiece[]>, g: number): State | null {
  const columns = constraintColumns(assembly, false);
  if (!columns) return null;
  const G = reducedG(columns.columns, independent);
  if (!G || !driverOk(columns.columns, independent)) return null;
  const mass = massMatrix(assembly, ids, bodies, pieces, g);
  const Mr = quad(G, mass.M);
  if (!(Mr > 0) || !Number.isFinite(Mr)) return null;
  return { columns: columns.columns, G, M: mass.M, Q: mass.Q, Mr, gap: columns.gap };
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
  private readonly index: number;
  private readonly kinds: Kind[];
  private readonly bodies: ReadonlyMap<string, BodyLike>;
  private readonly pieces: ReadonlyMap<string, MassPiece[]>;
  private readonly g: number;
  private readonly names: (id: string) => string;
  private readonly coord: CoordLike;
  private readonly lead: BodyLike;
  /** Torque on a hinge, g·mm²/s², in that hinge's sense. Mapped through G each step. */
  private readonly torqueJoint: number;
  private readonly torque: number;
  private snap = new Map<string, number>();
  private savedInertia = 0;
  private savedTorque = 0;
  private G0: Float64Array | null = null;
  private Gmid: Float64Array | null = null;
  private h = 0;

  constructor(assembly: Assembly, ids: string[], independent: string, bodies: ReadonlyMap<string, BodyLike>, pieces: ReadonlyMap<string, MassPiece[]>, g: number, names: (id: string) => string, coord: CoordLike, lead: BodyLike, torqueJoint: number, torque: number, gap: number) {
    this.assembly = assembly;
    this.jointIds = ids;
    this.independent = independent;
    this.index = ids.indexOf(independent);
    this.kinds = ids.map((id) => kindOf(assembly, id) ?? "hinge");
    this.bodies = bodies;
    this.pieces = pieces;
    this.g = g;
    this.names = names;
    this.coord = coord;
    this.lead = lead;
    this.torqueJoint = torqueJoint;
    this.torque = torque;
    this.gap = gap;
  }

  potential(drive: boolean): number {
    const poses = solveAssembly(this.assembly, () => IDENTITY_POSE).poses;
    let sum = 0;
    for (const body of this.bodies.values()) {
      if (body.drives !== drive) continue;
      const rows = this.pieces.get(body.object);
      if (!rows) continue;
      const mass = massAt(poses, rows, body.massG);
      sum += mass.massG * this.g * mass.centreMm[2];
    }
    return sum;
  }

  private read(): Map<string, number> {
    return new Map(this.jointIds.map((id) => [id, jointAt(memberOf(this.assembly, id)?.joint)]));
  }

  private nativeOf(q: number): number {
    const per = this.lead.kind === "hinge" ? this.lead.scale / DEG : this.lead.scale;
    return this.lead.start + q * per;
  }

  private vRef: number | null = null;

  begin(step: LoopStep, h: number): boolean {
    this.broke = false;
    this.h = h;
    this.snap = this.read();
    this.savedInertia = this.coord.inertia;
    this.savedTorque = this.coord.torque;
    this.vRef = step.v[0] ?? 0;
    const state = evaluate(this.assembly, this.jointIds, this.index, this.bodies, this.pieces, this.g);
    if (!state) {
      this.stopped = withTime(loopSentence(this.assembly, this.independent, this.names, { gap: this.gap, closure: this.assembly.closures?.[0] }), step.t);
      this.G0 = null;
      return false;
    }
    this.G0 = state.G;
    this.gap = state.gap;
    return true;
  }

  restore(): void {
    this.assembly = writeJoints(this.assembly, this.snap);
    this.coord.inertia = this.savedInertia;
    this.coord.torque = this.savedTorque;
    this.broke = false;
  }

  private shift(base: Assembly, baseValues: ReadonlyMap<string, number>, G: Float64Array, eps: number): Assembly {
    const values = new Map(baseValues);
    this.jointIds.forEach((id, j) => values.set(id, (baseValues.get(id) ?? 0) + nativeStep(this.kinds[j]!, G[j]!, eps)));
    return writeJoints(base, values);
  }

  forces(step: LoopStep, q: ArrayLike<number>, out: Float64Array): void {
    const G0 = this.G0;
    if (!G0) { this.broke = true; this.stop(step.t); return; }
    const v = step.v[0] ?? 0;
    const midValues = new Map(this.snap);
    midValues.set(this.independent, this.nativeOf(q[0] ?? 0));
    this.jointIds.forEach((id, j) => {
      if (id === this.independent) return;
      midValues.set(id, (this.snap.get(id) ?? 0) + 0.5 * this.h * nativeStep(this.kinds[j]!, G0[j]!, v));
    });
    this.assembly = projectDependents(writeJoints(this.assembly, midValues), this.jointIds, this.index);
    const mid = evaluate(this.assembly, this.jointIds, this.index, this.bodies, this.pieces, this.g);
    if (!mid) { this.broke = true; this.stop(step.t); return; }
    this.Gmid = mid.G;
    const plus = evaluate(this.shift(this.assembly, midValues, mid.G, MASS_EPS), this.jointIds, this.index, this.bodies, this.pieces, this.g);
    const minus = evaluate(this.shift(this.assembly, midValues, mid.G, -MASS_EPS), this.jointIds, this.index, this.bodies, this.pieces, this.g);
    const dMr = plus && minus ? (plus.Mr - minus.Mr) / (2 * MASS_EPS) : 0;
    const reducedTorque = this.torqueJoint >= 0 ? mid.G[this.torqueJoint]! * this.torque : 0;
    // Mᵣ a = Gᵀ Q − ½ (∂Mᵣ/∂q) v². v² is v₀² − v₀v₁ + v₁², the value that cancels the step's kinetic change
    // when Mᵣ varies; v₀² alone leaves a drift that halves with dt. Q already has gravity.
    const force = coriolisForce(dotG(mid.G, mid.Q) + reducedTorque, dMr, mid.Mr, v, this.h);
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
    const values = new Map(this.snap);
    values.set(this.independent, this.nativeOf(q[0] ?? 0));
    this.jointIds.forEach((id, j) => {
      if (id === this.independent) return;
      const moved = 0.5 * h * nativeStep(this.kinds[j]!, G0[j]!, v0) + 0.5 * h * nativeStep(this.kinds[j]!, Gmid[j]!, v1);
      values.set(id, (this.snap.get(id) ?? 0) + moved);
    });
    this.assembly = projectDependents(writeJoints(this.assembly, values), this.jointIds, this.index);
    let state = evaluate(this.assembly, this.jointIds, this.index, this.bodies, this.pieces, this.g);
    let gap = state?.gap ?? closureGapMm(this.assembly, () => IDENTITY_POSE);
    if (gap > CLOSE_MM) {
      const before = this.held(state?.Mr ?? this.coord.inertia, v1);
      const solved = solveLoops(this.assembly, { driven: new Set([this.independent]), names: this.names });
      this.projections += 1;
      if (solved.gap > FAIL_MM) {
        const sentence = loopSentence(this.assembly, this.independent, this.names, solved.cause, solved.assembly);
        this.restore();
        this.stopped = withTime(sentence, step.t);
        return true;
      }
      this.assembly = solved.assembly;
      state = evaluate(this.assembly, this.jointIds, this.index, this.bodies, this.pieces, this.g);
      if (!state) {
        const sentence = loopSentence(this.snapAssembly(), this.independent, this.names, solved.cause, solved.assembly);
        this.restore();
        this.stopped = withTime(sentence, step.t);
        return true;
      }
      gap = state.gap;
      const after = this.held(state.Mr, v1);
      const work = before - after;
      step.ledger.out.projection = (step.ledger.out.projection ?? 0) + work;
    }
    if (!state) {
      this.restore();
      this.stopped = withTime(loopSentence(this.assembly, this.independent, this.names, { gap, closure: this.assembly.closures?.[0] }), step.t);
      return true;
    }
    this.gap = gap;
    step.setReduced(0, state.Mr);
    return false;
  }

  /** The pose the step started from, for a sentence after `restore` has put the joints back. */
  private snapAssembly(): Assembly {
    return writeJoints(this.assembly, this.snap);
  }

  /** The step cannot be taken. The sentence quotes the last held pose, and the run stops. */
  private stop(t: number): void {
    if (this.stopped) return;
    this.stopped = withTime(loopSentence(this.snapAssembly(), this.independent, this.names, { gap: this.gap, closure: this.assembly.closures?.[0] }), t);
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

/** The system of a tied chain: one reduced coordinate, or why the pose is already a dead point. */
export function reducedLoop(assembly: Assembly, bodies: BodyLike[], pieces: ReadonlyMap<string, MassPiece[]>, inputs: { friction: number; pinRadiusMm: number; restitution: number; drive?: DriveLike }, nameOf: (id: string) => string, g: number, drive: DriveLike | undefined, driveBody: BodyLike | undefined): ReducedBuilt | { reason: string } {
  const names = (id: string) => nameOf(id);
  const prefer = driveBody?.object ?? null;
  const picked = pickIndependent(assembly, prefer, names);
  if (typeof picked !== "string") return picked;
  const lead = bodies.find((body) => body.object === picked);
  if (!lead) return { reason: `${nameOf(picked)} does not move: it has no joint, or it is held.` };
  const notes: string[] = [];
  let torqueJoint = -1;
  let torque = 0;
  if (drive?.torqueNmm !== undefined) {
    if (!driveBody || driveBody.kind !== "hinge") return { reason: `${driveBody?.name ?? nameOf(drive.member)} slides: a torque drives a hinge. Give a weight, or drive its drum.` };
    torqueJoint = -2;
    torque = drive.torqueNmm * N_MM;
  } else if (drive?.weightG !== undefined && drive.radiusMm === undefined && driveBody?.kind === "slide") {
    const solid = driveBody.massG;
    driveBody.massG = drive.weightG;
    driveBody.drives = true;
    notes.push(`The weight is ${driveBody.name}, taken as ${drive.weightG} g in place of its solid's ${round(solid, 1)} g, on an inextensible, massless cord; it does not swing.`);
  } else if (drive?.weightG !== undefined || drive?.radiusMm !== undefined) {
    return { reason: "A weight hangs on a cord: couple a drum to the weight's slide (Couplings: Winch), or give the drum's radius." };
  }
  lead.coord = 0;
  lead.scale = 1;
  const owned = structuredClone(assembly);
  const ids: string[] = [];
  for (const closure of owned.closures ?? []) for (const id of loopJointIds(owned, closure)) if (!ids.includes(id) && bodies.some((body) => body.object === id)) ids.push(id);
  const index = ids.indexOf(picked);
  if (index < 0) return { reason: `${lead.name} is not a joint of this loop.` };
  const byId = new Map(bodies.map((body) => [body.object, body]));
  const state = evaluate(owned, ids, index, byId, pieces, g);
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
  const loop = new LoopRuntime(owned, ids, picked, byId, pieces, g, names, coord, lead, jointIndex, torque, state.gap);
  return { coords: [coord], notes, loop };
}
