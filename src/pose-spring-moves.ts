/**
 * Every Pose move path's stop at a seated spring (docs/plan-spring.md §3: "the clamp runs wherever a loop is solved"),
 * through the same solver the MCP server uses (`followSpringsTurn`, `clampSpringMove`, `solveSprings`). The app's ball
 * drag, Move tool, Reach, joint fields, Rest, Until and From contact, Close loop and Link each call one of these, so a
 * spring stops the window's mechanism where it stops a `model_place`.
 */
import { assemblyOf, jointAt, withSprings, type Assembly, type PoseOf } from "./assembly.ts";
import { trainTurn, type TrainOptions, type Turned } from "./gear-train.ts";
import {
  clampSpringMove,
  droppedSpringLines,
  followSpringsTurn,
  solveSprings,
  springKeySentence,
  springMoveNotes,
  springSolidWords,
  touchedSprings,
  type SolvedSpring,
  type SpringSpecOf,
} from "./pose-springs.ts";

export interface SpringMoveContext {
  poseOf: PoseOf;
  springOf: SpringSpecOf;
  names: (id: string) => string;
}

/** A move the springs allow: the assembly to write, the touched springs, their lines, and the stop sentence if one stopped it. */
export interface SpringGated {
  assembly: Assembly;
  springs: SolvedSpring[];
  /** The free, under-minimum and dropped-seat lines of the springs the move touched. */
  lines: string[];
  stopped?: string;
  /** For `springMove`: how much of the move was kept, 0 to 1. */
  fraction?: number;
}

/**
 * A joint's turn and its train (a hinge or slide drag, the Angle and Travel fields, Rest on a driving joint, Exact
 * contact, Until contact): `followSpringsTurn` bisects the joint back to the last value every spring allows. `turned`
 * is the result of the train turn the caller already made (or null to make it here).
 */
export function springTurn(base: Assembly, object: string, delta: number, options: TrainOptions, ctx: SpringMoveContext, turned?: Turned): (SpringGated & { turned: Turned }) | { reason: string } {
  const train = turned ?? trainTurn(base, object, delta, options);
  if ("reason" in train) return train;
  if (!train.assembly.springs?.length) return { assembly: train.assembly, springs: [], lines: [], turned: train };
  const followed = followSpringsTurn(base, train, object, delta, { ...options, poseOf: options.poseOf ?? ctx.poseOf, names: options.names ?? ctx.names }, ctx.springOf);
  if (followed.blockedAtStart) return { reason: `${springSolidWords(followed.blockedAtStart, ctx.names)}, and its seats stand ${followed.blockedAtStart.seatDistance.toFixed(2)} mm apart where ${ctx.names(object)} stands now. Nothing moved.` };
  const touched = touchedSprings(base, followed.springs, ctx.poseOf, ctx.springOf, followed.stoppedBy);
  return {
    assembly: followed.assembly,
    springs: touched,
    lines: [...springMoveNotes(touched, ctx.names), ...droppedSpringLines(followed.dropped, ctx.names)],
    ...(followed.stoppedBy && followed.stopped ? { stopped: followed.stopped } : {}),
    turned: followed,
  };
}

/**
 * A move that is not one joint's value (a ball drag, the Move tool, Reach): `moveAt(t)` is the move a share `t` of the
 * way, and it is bisected back to the last share every spring allows. `mover` names what stops ("Retainer stops
 * short."); `target` adds "of the target" for a Reach.
 */
export function springMove(start: Assembly, moveAt: (t: number) => Assembly | null, mover: string, ctx: SpringMoveContext, target = false): SpringGated | { reason: string } {
  if (!start.springs?.length) {
    const whole = moveAt(1);
    return whole ? { assembly: whole, springs: [], lines: [] } : { reason: "Nothing moved." };
  }
  const clamped = clampSpringMove(start, moveAt, ctx.poseOf, ctx.springOf);
  if ("reason" in clamped) return { reason: "Nothing moved." };
  if ("blockedAtStart" in clamped) return { reason: `${springSolidWords(clamped.blockedAtStart, ctx.names)}, and its seats stand ${clamped.blockedAtStart.seatDistance.toFixed(2)} mm apart where ${ctx.names(mover)} stands now. Nothing moved.` };
  const touched = touchedSprings(start, clamped.springs, ctx.poseOf, ctx.springOf, clamped.stoppedBy?.spring);
  return {
    assembly: clamped.assembly,
    springs: touched,
    lines: [...springMoveNotes(touched, ctx.names), ...droppedSpringLines(clamped.dropped, ctx.names)],
    fraction: clamped.fraction,
    ...(clamped.stoppedBy ? { stopped: `${springSolidWords(clamped.stoppedBy, ctx.names)}: ${ctx.names(mover)} stops short${target ? " of the target" : ""}.` } : {}),
  };
}

/**
 * An edit with no value to clamp back along (a joint's pivot, axis or limits, Rest on a ball, Close loop, Link, a
 * removed coupling): solved, and refused with the spring's sentence when it would close a spring below its stop that
 * was not already there. Every Pose write goes through it, so no path writes a spring through itself.
 */
export function springEdit(before: Assembly | undefined, after: Assembly, ctx: SpringMoveContext): SpringGated | { reason: string } {
  if (!after.springs?.length) return { assembly: after, springs: [], lines: [] };
  const solved = solveSprings(after, ctx.poseOf, ctx.springOf);
  if (solved.blocked) {
    const was = before?.springs?.length ? solveSprings(before, ctx.poseOf, ctx.springOf).springs.find((row) => row.spring === solved.blocked!.spring) : undefined;
    // A spring already that short before the edit (a file saved so) is not this edit's doing: it is kept, not refused.
    if (!was || was.seatDistance > solved.blocked.seatDistance + 1e-6) {
      return { reason: `${springSolidWords(solved.blocked, ctx.names)}: this would close it to ${solved.blocked.seatDistance.toFixed(2)} mm. Nothing changed.` };
    }
  }
  const touched = touchedSprings(before, solved.springs, ctx.poseOf, ctx.springOf);
  return { assembly: solved.assembly, springs: touched, lines: [...springMoveNotes(touched, ctx.names), ...droppedSpringLines(solved.dropped, ctx.names)] };
}

/**
 * Link: `child` sits on `parent`. A seated spring is never linked as a child ("Valve spring follows its seats: key
 * Tappet."), and a seated spring given a child drops its seats, with the line that says so (plan §3).
 */
export function springLink(assemblies: readonly Assembly[], child: string, parent: string, ctx: SpringMoveContext): { refuse: string } | { dropParentSeats: boolean; line?: string } {
  const childAsm = assemblyOf(assemblies, child);
  const childSeat = childAsm?.springs?.find((row) => row.spring === child);
  if (childAsm && childSeat) return { refuse: springKeySentence(childAsm, childSeat, ctx.names, ctx.poseOf) };
  const parentAsm = assemblyOf(assemblies, parent);
  const parentSeat = parentAsm?.springs?.some((row) => row.spring === parent);
  return parentSeat ? { dropParentSeats: true, line: `Dropped spring seats on ${ctx.names(parent)} because a seated spring has no children.` } : { dropParentSeats: false };
}

/** `assemblies` with the seats of the spring `id` dropped, wherever they are. */
export function withoutSeatsOf(assemblies: readonly Assembly[], id: string): Assembly[] {
  return assemblies.map((row) => ((row.springs ?? []).some((s) => s.spring === id) ? withSprings(row, row.springs!.filter((s) => s.spring !== id)) : row));
}

/** The value a joint stands at, as a stop sentence says it: "12.00 mm" for a slide, "41.3°" for a hinge. */
export function jointWords(assembly: Assembly, object: string): string {
  const joint = assembly.members.find((row) => row.object === object)?.joint;
  if (!joint) return "";
  return joint.kind === "slide" ? `${jointAt(joint).toFixed(2)} mm` : `${jointAt(joint).toFixed(1)}°`;
}
