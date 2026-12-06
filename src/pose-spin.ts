/**
 * Spin (`docs/plan-bearings.md` §4 B6, §6, §7):
 * A looping animation on any hinge, made on the fly and never saved, played by the existing
 * playback (`PosePlayback`) so couplings, gears, springs, and seated bearings all turn together.
 * Stop ends it and restores the shaft to its original pose.
 */
import { assemblyOf, jointAt, type Assembly } from "./assembly.ts";
import { memberNamesOf } from "./anim-members.ts";
import { trainTurn } from "./gear-train.ts";
import type { AnimationPart, PoseAnimation } from "./pose-anim.ts";

export interface SpinTarget {
  assembly: Assembly;
  member: string;
}

/**
 * Resolve which hinged member `id` spins: `id` itself if it has a hinge, or its seated bearing's
 * `inner` member if `id` is a seated bearing whose inner member has a hinge.
 * Returns a §6 Q4 refusal sentence otherwise.
 */
export function resolveSpinTarget(
  assemblies: readonly Assembly[],
  id: string | null,
  names: (id: string) => string,
): SpinTarget | { reason: string } {
  if (!id) return { reason: "Spin turns a hinge: select a hinged part." };
  const assembly = assemblyOf(assemblies, id);
  if (!assembly) return { reason: `Spin turns a hinge: ${names(id)} has no joint.` };
  const direct = assembly.members.find((m) => m.object === id);
  if (direct?.joint?.kind === "hinge") {
    return { assembly, member: id };
  }
  // If a seated bearing is selected, Spin targets its inner shaft/gear.
  const seat = (assembly.bearings ?? []).find((b) => b.bearing === id);
  if (seat) {
    const inner = assembly.members.find((m) => m.object === seat.inner);
    if (inner?.joint?.kind === "hinge") {
      return { assembly, member: seat.inner };
    }
    return { reason: `Spin turns a hinge: ${names(seat.inner)} has no joint.` };
  }
  return { reason: `Spin turns a hinge: ${names(id)} has no joint.` };
}

/**
 * Names of everything that turns when `memberId`'s hinge spins:
 * coupled gears/parts (via `trainTurn`) and seated bearings riding on `memberId` or any coupled part.
 */
export function spinFollowers(
  assembly: Assembly,
  memberId: string,
  names: (id: string) => string,
): { coupled: string[]; bearings: string[]; all: string[] } {
  const turned = trainTurn(assembly, memberId, 1);
  const turningIds = new Set<string>([memberId]);
  const coupledIds: string[] = [];
  if (!("reason" in turned)) {
    for (const row of turned.angles) {
      if (row.object !== memberId && !turningIds.has(row.object)) {
        turningIds.add(row.object);
        coupledIds.push(row.object);
      }
    }
  }
  const bearingIds: string[] = [];
  for (const seat of assembly.bearings ?? []) {
    if (turningIds.has(seat.inner) && !bearingIds.includes(seat.bearing)) {
      bearingIds.push(seat.bearing);
    }
  }
  const coupled = coupledIds.map(names);
  const bearings = bearingIds.map(names);
  return { coupled, bearings, all: [...coupled, ...bearings] };
}

/**
 * Build a one-revolution looping `PoseAnimation` for `memberId` at `rpm` (signed; positive = +angle).
 * Never saved to the project.
 */
export function buildSpinAnimation(
  assembly: Assembly,
  memberId: string,
  rpm: number,
  parts: readonly AnimationPart[],
): PoseAnimation | { reason: string } {
  if (!Number.isFinite(rpm) || Math.abs(rpm) < 1e-6 || Math.abs(rpm) > 100000) {
    return { reason: "Spin RPM must be a finite non-zero number (up to 100000)." };
  }
  const member = assembly.members.find((m) => m.object === memberId);
  if (!member || member.joint?.kind !== "hinge") {
    return { reason: "Spin turns a hinge." };
  }
  const partById = new Map(parts.map((p) => [p.object, p]));
  const uniqueNames = memberNamesOf(assembly.members, (id) => partById.get(id)?.name);
  const keyName = uniqueNames.get(memberId) ?? memberId;
  const startAngle = jointAt(member.joint);
  const deltaDeg = rpm >= 0 ? 360 : -360;
  const periodS = 60 / Math.abs(rpm);
  const fps = Math.max(12, Math.min(60, Math.round(30 / Math.max(0.25, Math.min(2, periodS)))));
  return {
    fps,
    keys: [
      { t: 0, set: { [keyName]: startAngle } },
      { t: periodS, ease: "linear", set: { [keyName]: startAngle + deltaDeg } },
    ],
  };
}
