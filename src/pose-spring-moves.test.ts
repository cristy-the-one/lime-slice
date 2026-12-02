/**
 * The app's move paths stop at a seated spring through the solver MCP uses (docs/plan-spring.md §3, milestone 4): a
 * joint's turn (drag, Angle and Travel fields, Rest, Until and Exact contact), a move that is not one joint's value
 * (ball drag, Move tool, Reach), an edit with no value to clamp (joint pivot, axis or limits, Close loop), and Link.
 */
import assert from "node:assert/strict";
import { movedTo, solveAssembly, withMember, type Assembly } from "./assembly.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { resolveSpring, type SpringParams } from "./model-spring.ts";
import { turnBall } from "./pose.ts";
import { seatSpring, springStopLength } from "./pose-springs.ts";
import { springEdit, springLink, springMove, springToSeat, springTurn, type SpringMoveContext } from "./pose-spring-moves.ts";

const made = resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 });
if ("reason" in made) throw new Error(made.reason);
const valveSpring: SpringParams = made.params;
const names = (id: string) => ({ block: "Block", valve: "Valve", retainer: "Retainer", tappet: "Tappet", spring: "Valve spring", rocker: "Rocker", cap: "Cap" })[id] ?? id;
const poseOf = (): Affine => IDENTITY_POSE;
const ctx: SpringMoveContext = { poseOf, springOf: (id) => (id === "spring" ? valveSpring : null), names };
const stop = springStopLength(valveSpring);

// The plan's valve train: Block (root), Valve on a -Z slide, Retainer on the Valve, Tappet on a -Z slide coupled 1:1.
const train: Assembly = {
  id: "asm_1",
  name: "Valve train",
  members: [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "valve", parent: "block", offset: [0, 0, 29], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 20 } },
    { object: "retainer", parent: "valve", offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "tappet", parent: "block", offset: [0, 0, 40], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 20 } },
  ],
  couplings: [{ driver: "tappet", driven: "valve", ratio: 1, kind: "ratio", names: ["Tappet", "Valve"], on: ["slide", "slide"] }],
};
const seated = seatSpring([train], { spring: "spring", from: "block", fromAt: [0, 0, 10], to: "retainer", toAt: [0, 0, 2] }, ctx.springOf, names, poseOf);
if ("reason" in seated) throw new Error(seated.reason);
const valveTrain = seated.assembly;
const seatGap = (assembly: Assembly) => {
  const poses = solveAssembly(assembly, poseOf).poses;
  return applyPose(poses.get("retainer")!, [0, 0, 2])[2] - applyPose(poses.get("block")!, [0, 0, 10])[2];
};

// 1. A joint's turn: the slide drag, the Travel field and Rest. Past the stop it stops there, with the sentence MCP
// gives, one line for the spring it touched, and the tappet's value where it stopped.
{
  const far = springTurn(valveTrain, "tappet", 15, { poseOf, names }, ctx);
  assert.ok(!("reason" in far), JSON.stringify(far));
  assert.equal(far.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
  assert.ok(Math.abs(seatGap(far.assembly) - stop) < 1e-3, String(seatGap(far.assembly)));
  assert.equal(far.springs.length, 1);
  assert.deepEqual(far.lines, ["Valve spring is at 9.00 mm, under its minimum working length 9.54 mm."]);
  // Within the travel nothing is stopped; Rest (a turn back to 0) moves it home.
  const lift = springTurn(valveTrain, "tappet", 7, { poseOf, names }, ctx);
  assert.ok(!("reason" in lift) && !lift.stopped && Math.abs(seatGap(lift.assembly) - 14) < 1e-6);
  const rest = springTurn(lift.assembly, "tappet", -7, { poseOf, names }, ctx);
  assert.ok(!("reason" in rest) && Math.abs(seatGap(rest.assembly) - 21) < 1e-6);
}

// 2. A move that is not one joint's value: the Move tool re-seating the Retainer down its valve, bisected back along the
// move to the stop; the spring itself is never the part moved (its seats move it).
{
  const standing = solveAssembly(valveTrain, poseOf).poses;
  const lower = (t: number) => movedTo(valveTrain, "retainer", { m: IDENTITY_POSE.m, t: [0, 0, 29 - 15 * t] }, (id) => standing.get(id)).assembly;
  const moved = springMove(valveTrain, lower, "retainer", ctx);
  assert.ok(!("reason" in moved), JSON.stringify(moved));
  assert.equal(moved.stopped, "Valve spring is solid at 9.00 mm: Retainer stops short.");
  assert.ok(Math.abs(seatGap(moved.assembly) - stop) < 1e-3, String(seatGap(moved.assembly)));
  assert.ok(Math.abs(moved.fraction! - (21 - stop) / 15) < 1e-4, String(moved.fraction));
  // A Reach is said with "of the target".
  const reach = springMove(valveTrain, lower, "retainer", ctx, true);
  assert.ok(!("reason" in reach) && reach.stopped === "Valve spring is solid at 9.00 mm: Retainer stops short of the target.");
  // A move the spring allows is kept whole, with no stop.
  const some = springMove(valveTrain, (t) => lower(t * 0.5), "retainer", ctx);
  assert.ok(!("reason" in some) && !some.stopped && some.fraction === 1);
}

// 3. A ball drag: a Rocker on a ball at the Block's top carries the upper seat; tipping it far enough to bring the seat
// down past the block is stopped where the spring is solid, though at the end of the drag (60 degrees) the seats stand
// apart again: the way there is scanned, not only where it ends.
{
  const rocked: Assembly = {
    id: "asm_2",
    name: "Rocker",
    members: [
      { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "rocker", parent: "block", offset: [0, 0, 10], turn: [0, 0, 0], joint: { kind: "ball", pivot: [0, 0, 0] } },
    ],
  };
  const onRocker = seatSpring([rocked], { spring: "spring", from: "block", fromAt: [20, 0, 10], to: "rocker", toAt: [20, 0, 12] }, ctx.springOf, names, poseOf);
  if ("reason" in onRocker) throw new Error(onRocker.reason);
  const start = onRocker.assembly;
  const rocker = start.members.find((row) => row.object === "rocker")!;
  const tip = (t: number) => {
    const turned = turnBall(rocker, [0, 1, 0], 60 * t, [0, 0, 0]);
    if ("reason" in turned) return null;
    const next = withMember(start, turned);
    return "reason" in next ? null : next;
  };
  const dragged = springMove(start, tip, "rocker", ctx);
  assert.ok(!("reason" in dragged), JSON.stringify(dragged));
  assert.match(String(dragged.stopped), /^Valve spring is solid at 9\.00 mm: Rocker stops short\.$/);
  assert.ok(Math.abs(dragged.springs[0]!.seatDistance - stop) < 1e-3, String(dragged.springs[0]!.seatDistance));
  assert.ok(dragged.fraction! > 0 && dragged.fraction! < 1);
}

// 3b. The same rocker on a hinge, turned 60 degrees in one go (a typed Angle): the turn passes the stop on its way and
// is stopped there, through followSpringsTurn's scan.
{
  const hinged: Assembly = {
    id: "asm_3",
    name: "Hinged rocker",
    members: [
      { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: "rocker", parent: "block", offset: [0, 0, 10], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0 } },
    ],
  };
  const onHinge = seatSpring([hinged], { spring: "spring", from: "block", fromAt: [20, 0, 10], to: "rocker", toAt: [20, 0, 12] }, ctx.springOf, names, poseOf);
  if ("reason" in onHinge) throw new Error(onHinge.reason);
  const typed = springTurn(onHinge.assembly, "rocker", 60, { poseOf, names }, ctx);
  assert.ok(!("reason" in typed), JSON.stringify(typed));
  assert.match(String(typed.stopped), /^Valve spring is solid at 9\.00 mm: Rocker stops at \d+\.\d°\.$/);
  assert.ok(Math.abs(typed.springs[0]!.seatDistance - stop) < 1e-3, String(typed.springs[0]?.seatDistance));
}

// 4. An edit with no value to clamp back along (a joint's pivot, axis or limits, Close loop): refused when it would close
// a spring below its stop, with nothing changed; kept when it does not.
{
  const valve = valveTrain.members.find((row) => row.object === "valve")!;
  const sunk = withMember(valveTrain, { ...valve, offset: [0, 0, 16] });
  if ("reason" in sunk) throw new Error(sunk.reason);
  const refused = springEdit(valveTrain, sunk, ctx);
  assert.ok("reason" in refused, JSON.stringify(refused));
  assert.equal(refused.reason, "Valve spring is solid at 9.00 mm: this would close it to 8.00 mm. Nothing changed.");
  const ok = withMember(valveTrain, { ...valve, offset: [0, 0, 27] });
  if ("reason" in ok) throw new Error(ok.reason);
  const kept = springEdit(valveTrain, ok, ctx);
  assert.ok(!("reason" in kept) && Math.abs(seatGap(kept.assembly) - 19) < 1e-6 && kept.springs.length === 1);
  // A spring that is no longer a spring has its seats dropped, and the edit says so.
  const gone = springEdit(valveTrain, valveTrain, { ...ctx, springOf: () => null });
  assert.ok(!("reason" in gone) && gone.assembly.springs === undefined);
  assert.deepEqual(gone.lines, ["Dropped spring seats on Valve spring because it is no longer a spring."]);
}

// 5. Link: a seated spring is never linked as a child, and a seated spring given a child drops its seats with a line.
{
  assert.deepEqual(springLink([valveTrain], "spring", "block", ctx), { refuse: "Valve spring follows its seats: remove its seats before you link it." });
  // Decided 2026-12-02: a part linked onto a seated spring is refused too, the seats kept (it dropped them before).
  assert.deepEqual(springLink([valveTrain], "cap", "spring", ctx), { refuse: "Valve spring follows its seats: remove its seats before you link a part to it." });
  assert.deepEqual(springLink([valveTrain], "cap", "retainer", ctx), {});
}

// The Seat a spring hint names a spring only when it is the one unseated spring of the part's own assembly (PR #980
// review: it named a spring already seated, or one in another assembly).
{
  const spare: Assembly = { id: "asm_2", name: "Rocker arm", members: [{ object: "rocker", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "spring2", parent: "rocker", offset: [0, 0, 5], turn: [0, 0, 0] }] };
  const springs = ["spring", "spring2", "loose"];
  // The rocker arm's unseated spring is named for a part of the rocker arm.
  assert.equal(springToSeat([valveTrain, spare], "rocker", springs), "spring2");
  // For the valve train, whose only spring is seated already, neither that one nor the rocker arm's: the one standing
  // in no assembly (it named Valve spring, the seated one, before).
  assert.equal(springToSeat([valveTrain, spare], "retainer", springs), "loose");
  assert.equal(springToSeat([valveTrain, spare], "retainer", ["spring", "spring2"]), null);
  // A part in no assembly: the one spring in no assembly.
  assert.equal(springToSeat([valveTrain, spare], "cap", springs), "loose");
  // Two to choose from: none named, the hint says "select a spring part".
  assert.equal(springToSeat([valveTrain, spare], "cap", [...springs, "loose2"]), null);
}

console.log("pose-spring-moves: ok");
