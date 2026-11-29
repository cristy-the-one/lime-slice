/**
 * World poses of a loop's joints, kept in buffers (docs/plan-loop-dynamics.md, D-L2). The stepper asks for the same
 * poses `solveAssembly` would give with the root fixed at the identity, without building a new assembly on each step.
 * Joint numbers are written back onto the members when a caller reads the assembly (a pin gap, a projection).
 */
import { jointAt, solveAssembly, type Assembly, type Member } from "./assembly.ts";
import { orientEuler, type Mat3 } from "./mesh-place.ts";
import { posedIntegrals, type Integrals } from "./mass.ts";
import { IDENTITY_POSE, type Affine } from "./model-space.ts";
import { restOf } from "./pose.ts";

const DEG = Math.PI / 180;

export interface BakedPiece {
  member: number;
  /** ρ-scaled integrals in the member frame: volume is already the mass in grams. */
  volume: number;
  first: Float64Array;
  second: Float64Array;
}

export interface BodyMass {
  mass: number;
  c: Float64Array;
  inertia: Float64Array;
}

const ID9 = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

function hypot3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

/** `out = A * B`, row-major 3×3, the same product `matMul` uses. */
function mulMM(out: Float64Array, oo: number, a: Float64Array, ao: number, b: Float64Array, bo: number): void {
  for (let r = 0; r < 3; r += 1) {
    const r0 = a[ao + r * 3]!, r1 = a[ao + r * 3 + 1]!, r2 = a[ao + r * 3 + 2]!;
    for (let c = 0; c < 3; c += 1) out[oo + r * 3 + c] = r0 * b[bo + c]! + r1 * b[bo + 3 + c]! + r2 * b[bo + 6 + c]!;
  }
}

function mulMV(a: Float64Array, ao: number, x: number, y: number, z: number, out: Float64Array, oo: number): void {
  out[oo] = a[ao]! * x + a[ao + 1]! * y + a[ao + 2]! * z;
  out[oo + 1] = a[ao + 3]! * x + a[ao + 4]! * y + a[ao + 5]! * z;
  out[oo + 2] = a[ao + 6]! * x + a[ao + 7]! * y + a[ao + 8]! * z;
}

/** Rodrigues for an axis that is already a unit vector. */
function rotUnit(out: Float64Array, x: number, y: number, z: number, radians: number): void {
  const c = Math.cos(radians), s = Math.sin(radians), t = 1 - c;
  out[0] = t * x * x + c;
  out[1] = t * x * y - s * z;
  out[2] = t * x * z + s * y;
  out[3] = t * x * y + s * z;
  out[4] = t * y * y + c;
  out[5] = t * y * z - s * x;
  out[6] = t * x * z - s * y;
  out[7] = t * y * z + s * x;
  out[8] = t * z * z + c;
}

/** ρ-scaled integrals in the member frame, so a later world pose is one transform. */
export function bakePiece(integrals: Integrals, local: Affine, densityGCm3: number, member: number): BakedPiece {
  const posed = posedIntegrals(integrals, local);
  const rho = densityGCm3 / 1000;
  return {
    member,
    volume: rho * posed.volume,
    first: Float64Array.from(posed.first, (value) => value * rho),
    second: Float64Array.from(posed.second, (value) => value * rho),
  };
}

/**
 * One assembly's joints. `q` is degrees or millimetres, the joint's own unit. World rotation and translation are
 * refreshed together after a batch of joint writes.
 */
export class PoseRig {
  readonly members: Member[];
  readonly ids: string[];
  private readonly parent: Int32Array;
  private readonly order: Int32Array;
  /** 0 fixed, 1 hinge, 2 slide. */
  private readonly kind: Uint8Array;
  private readonly restM: Float64Array;
  private readonly restT: Float64Array;
  private readonly axis: Float64Array;
  /** Original axis length. A slide's travel is `q / axisLen` along the unit axis. */
  private readonly axisLen: Float64Array;
  /** `restM * pivot + restT`, constant for a hinge. */
  private readonly pivotParent: Float64Array;
  /** Unit direction of a slide in the parent frame. */
  private readonly slideDir: Float64Array;
  private readonly pivot: Float64Array;
  private readonly localM: Float64Array;
  private readonly localT: Float64Array;
  private readonly worldM: Float64Array;
  private readonly worldT: Float64Array;
  private readonly q: Float64Array;
  private readonly indexOf = new Map<string, number>();
  private readonly loopOfMember: Int32Array;
  /** `moves[member * nLoop + joint]`: that loop joint is on the member's chain, itself included. */
  private readonly moves: Uint8Array;
  private readonly loopMember: Int32Array;
  private readonly rot = new Float64Array(9);
  private readonly v3 = new Float64Array(3);
  private readonly v3b = new Float64Array(3);

  /** The assembly whose members this rig writes. Rebuilt when a caller replaces that assembly. */
  readonly assembly: Assembly;
  /** Bumped on every pose refresh, so a Jacobian can skip a second frame cache at the same pose. */
  gen = 0;

  constructor(assembly: Assembly, loopIds: readonly string[]) {
    this.assembly = assembly;
    const members = assembly.members;
    const n = members.length;
    this.members = members;
    this.ids = members.map((member) => member.object);
    this.parent = new Int32Array(n);
    this.kind = new Uint8Array(n);
    this.restM = new Float64Array(n * 9);
    this.restT = new Float64Array(n * 3);
    this.axis = new Float64Array(n * 3);
    this.axisLen = new Float64Array(n);
    this.pivotParent = new Float64Array(n * 3);
    this.slideDir = new Float64Array(n * 3);
    this.pivot = new Float64Array(n * 3);
    this.localM = new Float64Array(n * 9);
    this.localT = new Float64Array(n * 3);
    this.worldM = new Float64Array(n * 9);
    this.worldT = new Float64Array(n * 3);
    this.q = new Float64Array(n);
    members.forEach((member, i) => this.indexOf.set(member.object, i));
    for (let i = 0; i < n; i += 1) {
      const member = members[i]!;
      const parent = member.parent === null ? -1 : this.indexOf.get(member.parent) ?? -1;
      this.parent[i] = parent;
      const rest = restOf(member);
      this.restM.set(rest.m, i * 9);
      this.restT.set(rest.t, i * 3);
      const joint = member.joint;
      if (joint?.kind === "hinge" || joint?.kind === "slide") {
        this.kind[i] = joint.kind === "hinge" ? 1 : 2;
        this.axis.set(joint.axis, i * 3);
        this.pivot.set(joint.pivot, i * 3);
        this.q[i] = jointAt(joint);
      }
    }
    for (let i = 0; i < n; i += 1) {
      const kind = this.kind[i]!;
      if (kind === 0) continue;
      const a = i * 3;
      const len = hypot3(this.axis[a]!, this.axis[a + 1]!, this.axis[a + 2]!) || 1;
      this.axisLen[i] = len;
      this.axis[a] = this.axis[a]! / len;
      this.axis[a + 1] = this.axis[a + 1]! / len;
      this.axis[a + 2] = this.axis[a + 2]! / len;
      if (kind === 1) {
        mulMV(this.restM, i * 9, this.pivot[a]!, this.pivot[a + 1]!, this.pivot[a + 2]!, this.v3, 0);
        this.pivotParent[a] = this.v3[0]! + this.restT[a]!;
        this.pivotParent[a + 1] = this.v3[1]! + this.restT[a + 1]!;
        this.pivotParent[a + 2] = this.v3[2]! + this.restT[a + 2]!;
      } else {
        mulMV(this.restM, i * 9, this.axis[a]!, this.axis[a + 1]!, this.axis[a + 2]!, this.v3, 0);
        const nrm = hypot3(this.v3[0]!, this.v3[1]!, this.v3[2]!) || 1;
        this.slideDir[a] = this.v3[0]! / nrm;
        this.slideDir[a + 1] = this.v3[1]! / nrm;
        this.slideDir[a + 2] = this.v3[2]! / nrm;
      }
    }
    const order: number[] = [];
    const root = members.findIndex((member) => member.parent === null);
    if (root >= 0) {
      const children = new Map<number, number[]>();
      for (let i = 0; i < n; i += 1) {
        const p = this.parent[i]!;
        if (p < 0) continue;
        const list = children.get(p);
        if (list) list.push(i); else children.set(p, [i]);
      }
      const queue = [root];
      for (let head = 0; head < queue.length; head += 1) {
        const at = queue[head]!;
        order.push(at);
        for (const child of children.get(at) ?? []) queue.push(child);
      }
    }
    this.order = Int32Array.from(order);
    this.loopMember = Int32Array.from(loopIds, (id) => this.indexOf.get(id) ?? -1);
    this.loopOfMember = new Int32Array(n).fill(-1);
    this.loopMember.forEach((member, j) => { if (member >= 0) this.loopOfMember[member] = j; });
    this.moves = new Uint8Array(n * loopIds.length);
    for (let i = 0; i < n; i += 1) {
      let at = i;
      while (at >= 0) {
        const j = this.loopOfMember[at]!;
        if (j >= 0) this.moves[i * loopIds.length + j] = 1;
        at = this.parent[at]!;
      }
    }
    this.refresh();
    this.check(assembly);
  }

  jointCount(): number {
    return this.loopMember.length;
  }

  /** Native joint value, degrees or millimetres. */
  at(joint: number): number {
    const member = this.loopMember[joint]!;
    return member >= 0 ? this.q[member]! : 0;
  }

  read(into: Float64Array): void {
    for (let j = 0; j < this.loopMember.length; j += 1) into[j] = this.at(j);
  }

  /** Write every loop joint, then one pose refresh. */
  write(values: ArrayLike<number>): void {
    for (let j = 0; j < this.loopMember.length; j += 1) {
      const member = this.loopMember[j]!;
      if (member >= 0) this.q[member] = values[j]!;
    }
    this.refresh();
  }

  /** The loop joint moves this member when it sits on the member or above it. */
  drives(member: number, joint: number): boolean {
    return this.moves[member * this.loopMember.length + joint] === 1;
  }

  memberOf(id: string): number {
    return this.indexOf.get(id) ?? -1;
  }

  /** The member a loop joint sits on, or −1. */
  jointMember(joint: number): number {
    return this.loopMember[joint] ?? -1;
  }

  /** 1 hinge, 2 slide, 0 none. */
  jointKind(joint: number): number {
    const member = this.jointMember(joint);
    return member >= 0 ? this.kind[member]! : 0;
  }

  /** Copy the world poses onto the members' offset, turn and joint, for a reader that solves the assembly. */
  publish(): void {
    for (let i = 0; i < this.members.length; i += 1) {
      if (this.parent[i]! < 0) continue;
      const member = this.members[i]!;
      const turn = orientEuler(this.localM.subarray(i * 9, i * 9 + 9) as unknown as Mat3);
      const offset = member.offset;
      const angles = member.turn;
      offset[0] = this.localT[i * 3]!;
      offset[1] = this.localT[i * 3 + 1]!;
      offset[2] = this.localT[i * 3 + 2]!;
      angles[0] = turn.rx;
      angles[1] = turn.ry;
      angles[2] = turn.rz;
      const joint = member.joint;
      if (joint?.kind === "hinge") joint.angle = this.q[i];
      else if (joint?.kind === "slide") joint.travel = this.q[i];
    }
  }

  /** Unit world direction of a member-frame vector. */
  dirAt(member: number, x: number, y: number, z: number, out: Float64Array): void {
    if (member < 0) {
      const n = hypot3(x, y, z) || 1;
      out[0] = x / n; out[1] = y / n; out[2] = z / n;
      return;
    }
    mulMV(this.worldM, member * 9, x, y, z, out, 0);
    const n = hypot3(out[0]!, out[1]!, out[2]!) || 1;
    out[0] /= n; out[1] /= n; out[2] /= n;
  }

  /** World position of a member-frame point. */
  pointAt(member: number, x: number, y: number, z: number, out: Float64Array, at: number): void {
    if (member < 0) { out[at] = x; out[at + 1] = y; out[at + 2] = z; return; }
    const o = member * 9;
    const t = member * 3;
    mulMV(this.worldM, o, x, y, z, this.v3, 0);
    out[at] = this.v3[0]! + this.worldT[t]!;
    out[at + 1] = this.v3[1]! + this.worldT[t + 1]!;
    out[at + 2] = this.v3[2]! + this.worldT[t + 2]!;
  }

  /** Unit joint axis and pivot, in world. */
  jointWorld(member: number, axis: Float64Array, point: Float64Array): void {
    const o = member * 9;
    const a = member * 3;
    // The stored axis is a unit vector and the world pose is a rotation, so the image is already unit.
    mulMV(this.worldM, o, this.axis[a]!, this.axis[a + 1]!, this.axis[a + 2]!, axis, 0);
    mulMV(this.worldM, o, this.pivot[a]!, this.pivot[a + 1]!, this.pivot[a + 2]!, this.v3, 0);
    const t = member * 3;
    point[0] = this.v3[0]! + this.worldT[t]!;
    point[1] = this.v3[1]! + this.worldT[t + 1]!;
    point[2] = this.v3[2]! + this.worldT[t + 2]!;
  }

  /**
   * Centre and inertia about that centre, for pieces of one body. `grams`, when it differs, spreads the same way
   * `withMass` does. Writes into `out`, which the caller owns.
   */
  massOf(pieces: readonly BakedPiece[], grams: number, out: BodyMass): void {
    let mass: number;
    let f0: number, f1: number, f2: number;
    let s0: number, s1: number, s2: number, s3: number, s4: number, s5: number, s6: number, s7: number, s8: number;
    if (pieces.length === 1) {
      this.poseScaled(pieces[0]!);
      mass = this.posedVolume;
      f0 = this.posedFirst[0]!; f1 = this.posedFirst[1]!; f2 = this.posedFirst[2]!;
      const B = this.posedSecond;
      s0 = B[0]!; s1 = B[1]!; s2 = B[2]!; s3 = B[3]!; s4 = B[4]!; s5 = B[5]!; s6 = B[6]!; s7 = B[7]!; s8 = B[8]!;
    } else {
      const first = this.scratchMassFirst;
      const second = this.scratchMassSecond;
      first.fill(0);
      second.fill(0);
      for (const piece of pieces) {
        this.poseScaled(piece);
        first[0] += this.posedFirst[0]!;
        first[1] += this.posedFirst[1]!;
        first[2] += this.posedFirst[2]!;
        for (let k = 0; k < 9; k += 1) second[k] += this.posedSecond[k]!;
      }
      mass = this.summedVolume(pieces);
      f0 = first[0]!; f1 = first[1]!; f2 = first[2]!;
      s0 = second[0]!; s1 = second[1]!; s2 = second[2]!; s3 = second[3]!; s4 = second[4]!; s5 = second[5]!; s6 = second[6]!; s7 = second[7]!; s8 = second[8]!;
    }
    const c = out.c;
    c[0] = mass > 0 ? f0 / mass : 0;
    c[1] = mass > 0 ? f1 / mass : 0;
    c[2] = mass > 0 ? f2 / mass : 0;
    const inertia = out.inertia;
    const g0 = s0 - mass * c[0]! * c[0]!;
    const g1 = s1 - mass * c[0]! * c[1]!;
    const g2 = s2 - mass * c[0]! * c[2]!;
    const g3 = s3 - mass * c[1]! * c[0]!;
    const g4 = s4 - mass * c[1]! * c[1]!;
    const g5 = s5 - mass * c[1]! * c[2]!;
    const g6 = s6 - mass * c[2]! * c[0]!;
    const g7 = s7 - mass * c[2]! * c[1]!;
    const g8 = s8 - mass * c[2]! * c[2]!;
    const trace = g0 + g4 + g8;
    inertia[0] = trace - g0; inertia[1] = -g1; inertia[2] = -g2;
    inertia[3] = -g3; inertia[4] = trace - g4; inertia[5] = -g5;
    inertia[6] = -g6; inertia[7] = -g7; inertia[8] = trace - g8;
    if (grams > 0 && mass > 0 && grams !== mass) {
      const scale = grams / mass;
      for (let k = 0; k < 9; k += 1) inertia[k] *= scale;
      out.mass = grams;
    } else out.mass = mass;
  }

  /** Volume of several pieces. `poseScaled` leaves only the last piece's volume, so the sum is taken on its own. */
  private summedVolume(pieces: readonly BakedPiece[]): number {
    let volume = 0;
    for (const piece of pieces) volume += piece.volume;
    return volume;
  }

  private readonly scratchMassFirst = new Float64Array(3);
  private readonly scratchMassSecond = new Float64Array(9);
  private posedVolume = 0;
  private readonly posedFirst = new Float64Array(3);
  private readonly posedSecond = new Float64Array(9);

  /** `posedIntegrals` of a ρ-scaled member-frame row by the member's world pose, written into the scratch. */
  private poseScaled(piece: BakedPiece): void {
    const o = piece.member * 9;
    const t0 = this.worldT[piece.member * 3]!, t1 = this.worldT[piece.member * 3 + 1]!, t2 = this.worldT[piece.member * 3 + 2]!;
    const A = this.worldM;
    const f = piece.first;
    const af0 = A[o]! * f[0]! + A[o + 1]! * f[1]! + A[o + 2]! * f[2]!;
    const af1 = A[o + 3]! * f[0]! + A[o + 4]! * f[1]! + A[o + 5]! * f[2]!;
    const af2 = A[o + 6]! * f[0]! + A[o + 7]! * f[1]! + A[o + 8]! * f[2]!;
    const vol = piece.volume;
    // det of a rotation is 1. The poses here are rigid.
    this.posedVolume = vol;
    this.posedFirst[0] = af0 + t0 * vol;
    this.posedFirst[1] = af1 + t1 * vol;
    this.posedFirst[2] = af2 + t2 * vol;
    // second_out = A * S * Aᵀ + af tᵀ + t afᵀ + vol t tᵀ
    const S = piece.second;
    const B = this.posedSecond;
    // B = A * S * Aᵀ. C = S * Aᵀ is formed once; the old triple loop rebuilt each column per row.
    const A0 = A[o]!, A1 = A[o + 1]!, A2 = A[o + 2]!;
    const A3 = A[o + 3]!, A4 = A[o + 4]!, A5 = A[o + 5]!;
    const A6 = A[o + 6]!, A7 = A[o + 7]!, A8 = A[o + 8]!;
    const S0 = S[0]!, S1 = S[1]!, S2 = S[2]!, S3 = S[3]!, S4 = S[4]!, S5 = S[5]!, S6 = S[6]!, S7 = S[7]!, S8 = S[8]!;
    const C0 = S0 * A0 + S1 * A1 + S2 * A2, C1 = S0 * A3 + S1 * A4 + S2 * A5, C2 = S0 * A6 + S1 * A7 + S2 * A8;
    const C3 = S3 * A0 + S4 * A1 + S5 * A2, C4 = S3 * A3 + S4 * A4 + S5 * A5, C5 = S3 * A6 + S4 * A7 + S5 * A8;
    const C6 = S6 * A0 + S7 * A1 + S8 * A2, C7 = S6 * A3 + S7 * A4 + S8 * A5, C8 = S6 * A6 + S7 * A7 + S8 * A8;
    B[0] = A0 * C0 + A1 * C3 + A2 * C6;
    B[1] = A0 * C1 + A1 * C4 + A2 * C7;
    B[2] = A0 * C2 + A1 * C5 + A2 * C8;
    B[3] = A3 * C0 + A4 * C3 + A5 * C6;
    B[4] = A3 * C1 + A4 * C4 + A5 * C7;
    B[5] = A3 * C2 + A4 * C5 + A5 * C8;
    B[6] = A6 * C0 + A7 * C3 + A8 * C6;
    B[7] = A6 * C1 + A7 * C4 + A8 * C7;
    B[8] = A6 * C2 + A7 * C5 + A8 * C8;
    const af0s = af0, af1s = af1, af2s = af2;
    B[0] = B[0]! + af0s * t0 + t0 * af0s + vol * t0 * t0;
    B[1] = B[1]! + af0s * t1 + t0 * af1s + vol * t0 * t1;
    B[2] = B[2]! + af0s * t2 + t0 * af2s + vol * t0 * t2;
    B[3] = B[3]! + af1s * t0 + t1 * af0s + vol * t1 * t0;
    B[4] = B[4]! + af1s * t1 + t1 * af1s + vol * t1 * t1;
    B[5] = B[5]! + af1s * t2 + t1 * af2s + vol * t1 * t2;
    B[6] = B[6]! + af2s * t0 + t2 * af0s + vol * t2 * t0;
    B[7] = B[7]! + af2s * t1 + t2 * af1s + vol * t2 * t1;
    B[8] = B[8]! + af2s * t2 + t2 * af2s + vol * t2 * t2;
  }

  private refresh(): void {
    for (let k = 0; k < this.order.length; k += 1) {
      const i = this.order[k]!;
      this.localAt(i);
      const p = this.parent[i]!;
      if (p < 0) {
        this.worldM.set(ID9, i * 9);
        this.worldT[i * 3] = 0;
        this.worldT[i * 3 + 1] = 0;
        this.worldT[i * 3 + 2] = 0;
      } else {
        mulMM(this.worldM, i * 9, this.worldM, p * 9, this.localM, i * 9);
        mulMV(this.worldM, p * 9, this.localT[i * 3]!, this.localT[i * 3 + 1]!, this.localT[i * 3 + 2]!, this.v3, 0);
        this.worldT[i * 3] = this.v3[0]! + this.worldT[p * 3]!;
        this.worldT[i * 3 + 1] = this.v3[1]! + this.worldT[p * 3 + 1]!;
        this.worldT[i * 3 + 2] = this.v3[2]! + this.worldT[p * 3 + 2]!;
      }
    }
    this.gen += 1;
  }

  /** Local pose in the parent frame at the current joint value. A hinge rotates about its pivot; a slide shifts. */
  private localAt(i: number): void {
    const o = i * 9;
    const kind = this.kind[i]!;
    if (kind === 1) {
      const a = i * 3;
      rotUnit(this.rot, this.axis[a]!, this.axis[a + 1]!, this.axis[a + 2]!, this.q[i]! * DEG);
      mulMM(this.localM, o, this.restM, o, this.rot, 0);
      mulMV(this.localM, o, this.pivot[a]!, this.pivot[a + 1]!, this.pivot[a + 2]!, this.v3b, 0);
      this.localT[a] = this.pivotParent[a]! - this.v3b[0]!;
      this.localT[a + 1] = this.pivotParent[a + 1]! - this.v3b[1]!;
      this.localT[a + 2] = this.pivotParent[a + 2]! - this.v3b[2]!;
    } else if (kind === 2) {
      const a = i * 3;
      this.localM.set(this.restM.subarray(o, o + 9), o);
      const disp = this.q[i]! / (this.axisLen[i] || 1);
      this.localT[a] = this.restT[a]! + this.slideDir[a]! * disp;
      this.localT[a + 1] = this.restT[a + 1]! + this.slideDir[a + 1]! * disp;
      this.localT[a + 2] = this.restT[a + 2]! + this.slideDir[a + 2]! * disp;
    } else {
      this.localM.set(this.restM.subarray(o, o + 9), o);
      this.localT[i * 3] = this.restT[i * 3]!;
      this.localT[i * 3 + 1] = this.restT[i * 3 + 1]!;
      this.localT[i * 3 + 2] = this.restT[i * 3 + 2]!;
    }
  }

  /** The cached pose matches `solveAssembly` at the identity root. A miss is a bug in the joint update, not a tolerance. */
  private check(assembly: Assembly): void {
    const solved = solveAssembly(assembly, () => IDENTITY_POSE).poses;
    for (let i = 0; i < this.members.length; i += 1) {
      const exp = solved.get(this.ids[i]!);
      if (!exp) continue;
      let worst = 0;
      for (let k = 0; k < 9; k += 1) worst = Math.max(worst, Math.abs(this.worldM[i * 9 + k]! - exp.m[k]!));
      for (let k = 0; k < 3; k += 1) worst = Math.max(worst, Math.abs(this.worldT[i * 3 + k]! - exp.t[k]!));
      if (worst > 1e-4) throw new Error(`loop pose diverged for ${this.ids[i]} by ${worst}`);
    }
  }
}
