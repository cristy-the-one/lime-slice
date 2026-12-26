/**
 * MCP integration tests for seated springs (docs/plan-spring.md, Milestone 3):
 * seat, drive the tappet, solid-height clamp, free gap, keying refusal, drop rules,
 * remove, plate_undo, and project save/reopen — using the fake engine.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";
import { resolveSpring, type SpringParams } from "../src/model-spring.ts";
import { springParamsOfTree, springStopLength } from "../src/pose-springs.ts";
import { SpringSolids } from "./session/model.ts";
import { springMeshAt } from "./spring-meshes.ts";
import type { SpringExportRow } from "../src/pose-export.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-springs-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-springs-plugins-"));
const s = new Session(fakeEngine());
const call = (name: string, input: Record<string, unknown> = {}) => s.call(name, input);

// 1. Schema validation & pose guide section
assert.equal(
  validateTool("model_place", {
    object: "Valve spring",
    spring: { from: "Block", fromAt: [0, 0, 10], to: "Retainer", toAt: [0, 0, 2] },
  }),
  null,
);
assert.equal(
  validateTool("model_place", { object: "Valve spring", spring: { remove: true } }),
  null,
);

const poseGuide = await call("guide", { kind: "pose" });
assert.equal(poseGuide.ok, true);
assert.match(String(poseGuide.text), /Springs:/);
assert.match(String(poseGuide.text), /model_place \{object: spring, spring: \{from, fromAt, to, toAt\}\}/);

// 2. Build the valve-train assembly: Block, Valve (slide), Retainer (on Valve), Tappet (slide coupled 1:1), Valve spring
const block = String((await call("solid_new", { primitive: "box", name: "Block", dx: 30, dy: 30, dz: 10 })).object);
const valve = String((await call("solid_new", { primitive: "cylinder", name: "Valve", radius: 3, height: 30 })).object);
const retainer = String((await call("solid_new", { primitive: "cylinder", name: "Retainer", radius: 9, height: 4 })).object);
const tappet = String((await call("solid_new", { primitive: "cylinder", name: "Tappet", radius: 6, height: 10 })).object);
const spring = String(
  (
    await call("solid_new", {
      primitive: "part",
      partKind: "spring",
      name: "Valve spring",
      wire: 1.8,
      diameter: 15,
      coils: 5,
      ends: "closed-ground",
      freeLength: 24,
    })
  ).object,
);

// Place Block at origin, Valve on Block at z=29 with -Z slide, Retainer on Valve at z=0, Tappet on Block at z=40 with -Z slide
assert.equal((await call("model_place", { object: block, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: valve, to: block, x: 0, y: 0, z: 29, assembly: "Valve train" })).ok, true);
assert.equal((await call("model_place", { object: retainer, to: valve, x: 0, y: 0, z: 0 })).ok, true);
assert.equal((await call("model_place", { object: tappet, to: block, x: 0, y: 0, z: 40 })).ok, true);
assert.equal(
  (await call("model_place", { object: valve, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20 } })).ok,
  true,
);
assert.equal(
  (await call("model_place", { object: tappet, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20 } })).ok,
  true,
);
assert.equal(
  (await call("model_place", { object: tappet, couple: { driven: valve, kind: "ratio", ratio: 1 } })).ok,
  true,
);

// 3. Refusals (each changes nothing)
const badNotSpring = await call("model_place", {
  object: valve,
  spring: { from: block, fromAt: [0, 0, 10], to: retainer, toAt: [0, 0, 2] },
});
assert.equal(badNotSpring.ok, false);
assert.match(String(badNotSpring.reason), /Valve is not a spring/);

const badSame = await call("model_place", {
  object: spring,
  spring: { from: block, fromAt: [0, 0, 10], to: block, toAt: [0, 0, 31] },
});
assert.equal(badSame.ok, false);
assert.equal(badSame.reason, "Both seats are on Block: a spring stands between two parts.");

const badSelf = await call("model_place", {
  object: spring,
  spring: { from: spring, fromAt: [0, 0, 0], to: retainer, toAt: [0, 0, 2] },
});
assert.equal(badSelf.ok, false);
assert.equal(badSelf.reason, "A seat is on another part, not on Valve spring.");

const badTooClose = await call("model_place", {
  object: spring,
  spring: { from: block, fromAt: [0, 0, 22.8], to: retainer, toAt: [0, 0, 2] },
});
assert.equal(badTooClose.ok, false);
assert.equal(badTooClose.reason, "Block and Retainer stand 8.20 mm apart here; Valve spring is solid at 9.00 mm.");

// 4. Seat by unique names at installed length 21.00 mm (Block z=10 to Retainer z=29+2=31)
const seated = await call("model_place", {
  object: "Valve spring",
  spring: { from: "Block", fromAt: [0, 0, 10], to: "Retainer", toAt: [0, 0, 2] },
});
assert.equal(seated.ok, true, JSON.stringify(seated));
const sprRow = seated.spring as Record<string, unknown>;
assert.equal(sprRow.id, "spr_1");
assert.equal(sprRow.object, "Valve spring");
assert.equal(sprRow.from, "Block");
assert.equal(sprRow.to, "Retainer");
assert.equal(sprRow.length, 21);
assert.equal(sprRow.freeLength, 24);
assert.equal(sprRow.solidHeight, 9);
// The stop: the tilted coils touch at 9.0039 mm, which reads 9.00 mm too.
assert.equal(sprRow.stopMm, 9);
assert.equal(sprRow.minLength, 9.54);
assert.equal(sprRow.pitch, 5.8);
assert.equal(sprRow.coilGap, 3.99);
assert.equal(sprRow.travelLeft, 11.46);
assert.equal(sprRow.force, 30.8);
assert.equal(sprRow.rateFrom, "steel");
assert.match(String(seated.note), /21\.00 mm, 3\.00 mm compressed \(30\.8 N in steel\)/);
// The spring's reported box is its box at its seated length, 21 mm from the Block's top face, not its 24 mm print solid's.
type Box = { min: number[]; max: number[] };
const near = (a: number | undefined, b: number, tol = 0.01) => a !== undefined && Math.abs(a - b) <= tol;
const springBoxIs = (box: Box | undefined, from: number, length: number) => !!box && near(box.min[2], from) && near(box.max[2], from + length) && near(box.max[0] - box.min[0], 16.8, 0.05);
const seatedMoved = (seated.moved as { object: string; assembledMm?: Box }[] | undefined)?.find((row) => row.object === spring);
assert.ok(springBoxIs(seatedMoved?.assembledMm, 10, 21), JSON.stringify(seated.moved));
const listedBox = async () => ((await call("plate_list", {})).objects as { object: string; assembledMm?: Box }[]).find((row) => row.object === spring)?.assembledMm;
assert.ok(springBoxIs(await listedBox(), 10, 21), JSON.stringify(await listedBox()));

// 5. Drive Tappet 7 mm (valve opens -> spring closes to 14.00 mm)
const atLift = await call("model_place", { object: "Tappet", travel: 7 });
assert.equal(atLift.ok, true, JSON.stringify(atLift));
assert.equal(atLift.stopped, undefined);
const liftSprings = atLift.springs as Record<string, unknown>[];
assert.equal(liftSprings.length, 1);
assert.equal(liftSprings[0]!.length, 14);
assert.equal(liftSprings[0]!.force, 102.8);
assert.ok(springBoxIs(await listedBox(), 10, 14), JSON.stringify(await listedBox()));

// 5b. Drive Tappet below minimum working length (travel 11.8 -> L = 9.20 mm < 9.54 mm) warns in note
const belowMin = await call("model_place", { object: "Tappet", travel: 11.8 });
assert.equal(belowMin.ok, true, JSON.stringify(belowMin));
assert.match(String(belowMin.note), /under its minimum working length 9\.54 mm/);
// Under the minimum working length there is no travel left: 0, never a negative number.
assert.deepEqual([(belowMin.springs as Record<string, unknown>[])[0]!.travelLeft, (belowMin.springs as Record<string, unknown>[])[0]!.belowMin], [0, true]);

// 6. Drive Tappet past solid height (ask for 15 mm -> clamped to 12.00 mm, L = 9.00 mm)
const clamped = await call("model_place", { object: "Tappet", travel: 15 });
assert.equal(clamped.ok, true, JSON.stringify(clamped));
assert.equal(clamped.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
const clampedSprings = clamped.springs as Record<string, unknown>[];
assert.equal(clampedSprings[0]!.length, 9);
assert.equal(clampedSprings[0]!.travelLeft, 0, JSON.stringify(clampedSprings[0]));
assert.equal(clampedSprings[0]!.belowMin, true);
// At the stop its box is its box at the stop, 9 mm.
assert.ok(springBoxIs(await listedBox(), 10, 9), JSON.stringify(await listedBox()));

// 7. Drive Tappet back to -5 mm (past free length -> stays at 24.00 mm with 2.00 mm free gap and note)
const atFree = await call("model_place", { object: "Tappet", travel: -5 });
assert.equal(atFree.ok, true, JSON.stringify(atFree));
const freeSprings = atFree.springs as Record<string, unknown>[];
assert.equal(freeSprings[0]!.length, 24);
assert.equal(freeSprings[0]!.freeGap, 2);
assert.equal(freeSprings[0]!.force, 0);
assert.match(String(atFree.note), /Valve spring is free: 2\.00 mm off Retainer\./);
// Free: its box is at its free length on its from seat, with the 2 mm gap off the Retainer left out.
assert.ok(springBoxIs(await listedBox(), 10, 24), JSON.stringify(await listedBox()));

// Return Tappet to 0
assert.equal((await call("model_place", { object: "Tappet", travel: 0 })).ok, true);

// 8. Turning, sliding, or typing the pose of a seated spring is refused; placing Retainer below solid height is refused.
// A turn or a travel says to turn or slide the driver, by its joint (it said "key Tappet" until 2026-12-02: that is the
// animation word); a placement by numbers says to move the driver or
// remove the seats; a link says to remove the seats first (one helper, springKeySentence, one sentence per context).
const turnSpring = await call("model_place", { object: "Valve spring", angle: 10 });
assert.equal(turnSpring.ok, false);
assert.equal(turnSpring.reason, "Valve spring follows its seats: slide Tappet.");

const slideSpring = await call("model_place", { object: "Valve spring", travel: 5 });
assert.equal(slideSpring.ok, false);
assert.equal(slideSpring.reason, "Valve spring follows its seats: slide Tappet.");

const typeSpringPose = await call("model_place", { object: "Valve spring", z: 5 });
assert.equal(typeSpringPose.ok, false);
assert.equal(typeSpringPose.reason, "Valve spring follows its seats: move Tappet, or remove its seats.");

const linkSpring = await call("model_place", { object: "Valve spring", to: "Tappet" });
assert.equal(linkSpring.ok, false);
assert.equal(linkSpring.reason, "Valve spring follows its seats: remove its seats before you link it.");

const badNumPlace = await call("model_place", { object: "Retainer", z: -20 });
assert.equal(badNumPlace.ok, false);
assert.match(String(badNumPlace.reason), /Valve spring is solid at 9\.00 mm/);

// 8b. A contact move (until) stops where the spring goes solid, before the Valve would reach the Block, and says so
const untilStop = await call("model_place", { object: "Tappet", until: { contact: "Block", dir: 1, exact: false } });
assert.equal(untilStop.ok, true, JSON.stringify(untilStop));
// The stop is where the tilted coils touch, 9.0039 mm, four thousandths above the 9.00 mm solid height (plan section 3).
const valveStop = springStopLength((resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 }) as { params: SpringParams }).params);
assert.ok(Math.abs(Number(untilStop.travel) - (21 - valveStop)) < 0.001, String(untilStop.travel));
assert.equal(untilStop.reachedContact, false);
assert.equal(untilStop.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
assert.match(String(untilStop.note), /^Valve spring is solid at 9\.00 mm: Tappet stops at 12\.00 mm\. Valve would touch Block at 1[89][.0-9]* mm, past that stop\./);
assert.equal((untilStop.springs as Record<string, unknown>[])[0]!.length, 9);
assert.equal((await call("model_place", { object: "Tappet", travel: 0 })).ok, true);

// 8d. A placement that does not move a spring's seats carries no springs line
const pin = String((await call("solid_new", { primitive: "box", name: "Pin", dx: 4, dy: 4, dz: 4 })).object);
const pinPlaced = await call("model_place", { object: pin, to: "Block", x: 40, y: 0, z: 0 });
assert.equal(pinPlaced.ok, true, JSON.stringify(pinPlaced));
assert.equal(pinPlaced.springs, undefined, JSON.stringify(pinPlaced.springs));

// 8e. The crossing check reads the seated spring at the length its seats give it (21 mm), not at its 24 mm print
// length (milestone 4; milestone 3 left it out until then). Its ground end rests on the Block's top face: a touch, not a
// crossing. (The fake engine's Valve and Retainer are 20 mm stand-in cubes, so their pairs are not read here.) A pin
// through its coils is still found as a crossing.
const crossings = await call("model_check", { object: "Block", interference: true });
assert.equal(crossings.ok, true, JSON.stringify(crossings));
assert.equal(crossings.springsLeftOut, undefined);
assert.deepEqual(crossings.springs, [{ object: spring, name: "Valve spring", lengthMm: 21 }]);
const onBlock = (crossings.pairs as { names: string[]; verdict: string; gapMm?: number }[]).find((row) => row.names.includes("Valve spring") && row.names.includes("Block"));
assert.equal(onBlock?.verdict, "touch", JSON.stringify(crossings.pairs));
assert.match(String(crossings.note), /Seated springs are checked at the length their seats give them here./);
assert.equal((await call("model_place", { object: pin, to: "Block", x: 7.5, y: 0, z: 18 })).ok, true);
const pinCross = await call("model_check", { object: "Block", interference: true });
assert.ok((pinCross.pairs as { names: string[]; verdict: string }[]).some((row) => row.names.includes("Valve spring") && row.names.includes("Pin") && row.verdict === "crossing"), JSON.stringify(pinCross.pairs));
assert.equal((await call("model_place", { object: pin, to: "Block", x: 40, y: 0, z: 0 })).ok, true);

// 8f. A parameter that moves a seat moves the spring; one that closes it below its solid height is reported
assert.equal((await call("model_params", { set: { seat: 0 } })).ok, true);
assert.equal((await call("model_place", { object: "Retainer", to: "Valve", x: 0, y: 0, z: "seat" })).ok, true);
const seatDown = await call("model_params", { set: { seat: -8 } });
assert.equal(seatDown.ok, true, JSON.stringify(seatDown));
assert.equal(seatDown.assemblyErrors, undefined, JSON.stringify(seatDown.assemblyErrors));
const seatTooFar = await call("model_params", { set: { seat: -15 } });
assert.equal(seatTooFar.ok, true, JSON.stringify(seatTooFar));
assert.ok((seatTooFar.assemblyErrors as { reason: string }[] | undefined)?.some((row) => row.reason === "Valve spring is solid at 9.00 mm: its seats now stand 6.00 mm apart."), JSON.stringify(seatTooFar.assemblyErrors));
assert.equal((await call("model_params", { set: { seat: 0 } })).ok, true);

// 9. Save project, reopen in a fresh Session, verify seats survive (without internal basis) and clamp still works
const saved = await call("project_save", { name: "valve-spring-test" });
assert.equal(saved.ok, true, JSON.stringify(saved));
const reopened = new Session(fakeEngine());
const opened = await reopened.call("project_open", { path: String(saved.path) });
assert.equal(opened.ok, true, JSON.stringify(opened));
const info = await reopened.call("session_info", {});
const asmList = info.assemblies as { assembly: string; springs?: Record<string, unknown>[] }[];
assert.equal(asmList.length, 1);
assert.equal(asmList[0]!.springs?.length, 1);
assert.equal(asmList[0]!.springs![0]!.basis, undefined);

const listed = await reopened.call("plate_list", {});
const springObj = (listed.objects as Record<string, unknown>[]).find((o) => o.name === "Valve spring");
assert.ok(Array.isArray(springObj?.springs) && (springObj!.springs as Record<string, unknown>[]).length === 1);
assert.equal((springObj!.springs as Record<string, unknown>[])[0]!.basis, undefined);

const reopenedClamp = await reopened.call("model_place", { object: "Tappet", travel: 15 });
assert.equal(reopenedClamp.ok, true, JSON.stringify(reopenedClamp));
assert.equal(reopenedClamp.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");

// 10. Remove seats (rejecting extra fields) and undo via plate_undo
const badRemove = await call("model_place", { object: "Valve spring", spring: { remove: true, from: "Block" } });
assert.equal(badRemove.ok, false);
assert.equal(badRemove.code, "conflicting-arguments");

const removed = await call("model_place", { object: "Valve spring", spring: { remove: true } });
assert.equal(removed.ok, true, JSON.stringify(removed));
assert.equal(removed.springs, undefined);

const undone = await call("plate_undo", {});
assert.equal(undone.ok, true, JSON.stringify(undone));
const afterUndo = await call("model_place", { object: "Tappet", travel: 15 });
assert.equal(afterUndo.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");

// 10b. Making a seated spring the root drops its seats cleanly (no cycle) and undo restores them
const asRoot = await call("model_place", { object: "Valve spring", root: true });
assert.equal(asRoot.ok, true, JSON.stringify(asRoot));
assert.match(String(asRoot.note), /Dropped spring seats on Valve spring/);
// The next move does not hang the spring back under Block: one root, no cycle, no seats left.
const afterRoot = await call("model_place", { object: "Tappet", travel: 5 });
assert.equal(afterRoot.ok, true, JSON.stringify(afterRoot));
assert.equal(afterRoot.springs, undefined);
const rootedAsm = s.assemblies.find((row) => row.members.some((member) => member.object === spring))!;
assert.deepEqual(rootedAsm.members.filter((member) => member.parent === null).map((member) => member.object), [spring]);
assert.equal(rootedAsm.springs, undefined);
assert.equal((await call("plate_undo", {})).ok, true);
assert.equal((await call("plate_undo", {})).ok, true);
assert.equal(s.assemblies.find((row) => row.members.some((member) => member.object === spring))!.springs?.length, 1);

// 11. Giving a seated spring a joint is refused and drops nothing, as the window's Joint controls are (decided
// 2026-12-02; until then MCP dropped the seats with a note).
const seatsBefore = JSON.stringify(s.assemblies);
const withJoint = await call("model_place", {
  object: "Valve spring",
  joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1] },
});
assert.equal(withJoint.ok, false, JSON.stringify(withJoint));
assert.equal(withJoint.reason, "Valve spring follows its seats: remove its seats to give it a joint.");
assert.equal(JSON.stringify(s.assemblies), seatsBefore, "the refusal changed nothing");

// 12. Linking a part onto a seated spring is refused the same way, in the window and over MCP (decided 2026-12-02).
const nut = String((await call("solid_new", { primitive: "box", name: "Cap", dx: 4, dy: 4, dz: 2 })).object);
const withChild = await call("model_place", { object: nut, to: "Valve spring" });
assert.equal(withChild.ok, false, JSON.stringify(withChild));
assert.equal(withChild.reason, "Valve spring follows its seats: remove its seats before you link a part to it.");
const linkedOnto = await call("assembly_link", { child: nut, parent: "Valve spring" });
assert.equal(linkedOnto.ok, false, JSON.stringify(linkedOnto));
assert.equal(linkedOnto.reason, "Valve spring follows its seats: remove its seats before you link a part to it.");
const joinedOnto = await call("model_place", { objects: [nut], to: "Valve spring" });
assert.equal(joinedOnto.ok, false, JSON.stringify(joinedOnto));
assert.equal(joinedOnto.reason, "Valve spring follows its seats: remove its seats before you link a part to it.");
assert.equal(JSON.stringify(s.assemblies), seatsBefore, "the refusals changed nothing");
// Back to the state the next sections measure from. Before 2026-12-02 they ran after section 12's `plate_undo` of the
// dropped link, and that state was recorded on origin/main at 3610334d just before section 13: the Cap was not on the
// plate (the undo took back to before its solid_new), the Valve and the Retainer stood at z 29 and the Tappet at z 40
// (the travel of section 10 undone too), so the Valve spring stood at 21 mm. Here the refusals changed nothing, so that
// state is made by hand and checked.
assert.equal((await call("object_remove", { object: nut })).ok, true);
assert.equal((await call("model_place", { object: "Tappet", travel: 0 })).ok, true);
assert.equal(s.find(nut), null, "the Cap is off the plate");
assert.deepEqual([valve, retainer, tappet].map((id) => s.find(id)!.modelPose.t[2]), [29, 29, 40], "the Valve and Retainer at 29, the Tappet at 40");

// 13. Reach is clamped like a turn. A Lever hinged on a Base at z = 20, a spring from the Base at (20, 0, 6) to the
// Lever's tip (20, 0, 20): 14 mm, solid at 6 mm. Reaching the tip toward the point of its circle nearest the base seat
// (4.4 mm from it) stops where the spring is solid.
const base = String((await call("solid_new", { primitive: "box", name: "Base", dx: 40, dy: 10, dz: 4 })).object);
const lever = String((await call("solid_new", { primitive: "box", name: "Lever", dx: 22, dy: 4, dz: 2 })).object);
const leverSpring = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Lever spring", wire: 1, diameter: 8, coils: 6, ends: "closed-ground", freeLength: 18 })).object);
assert.equal((await call("model_place", { object: lever, to: base, x: 0, y: 0, z: 20, assembly: "Lever" })).ok, true);
assert.equal((await call("model_place", { object: lever, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } })).ok, true);
const leverSeated = await call("model_place", { object: leverSpring, spring: { from: base, fromAt: [20, 0, 6], to: lever, toAt: [20, 0, 0] } });
assert.equal(leverSeated.ok, true, JSON.stringify(leverSeated));
assert.equal((leverSeated.spring as Record<string, unknown>).length, 14);
const reachStop = await call("model_place", { object: lever, reach: { at: [20, 0, 0], to: [16.39, 0, 8.52] } });
assert.equal(reachStop.ok, true, JSON.stringify(reachStop));
assert.equal(reachStop.stopped, "Lever spring is solid at 6.00 mm: Lever stops short of the target.");
const reachSprings = reachStop.springs as Record<string, unknown>[];
assert.equal(reachSprings.length, 1);
assert.ok(Math.abs(Number(reachSprings[0]!.length) - 6) <= 0.01, JSON.stringify(reachSprings));
// Part of the way there is not clamped.
assert.equal((await call("plate_undo", {})).ok, true);
const reachSome = await call("model_place", { object: lever, reach: { at: [20, 0, 0], to: [19.7, 0, 16.5] } });
assert.equal(reachSome.ok, true, JSON.stringify(reachSome));
assert.equal(reachSome.stopped, undefined, JSON.stringify(reachSome));

// 14. pose_animate solves the spring on every frame (milestone 4): keying the Tappet past the spring's stop is clamped
// like a joint limit, not refused; the key it held back says so, one warning names the frame and the line, and the
// reply gives each spring's shortest length. reply:"summary" keeps the springs and the held keys.
const pastStop = `use lime_recipe::{anim::*, Session};
fn main() {
  let mut s = Session::start();
  let mut a = Animation::new(10);
  a.key(0.0, Pose::new().set("Tappet", Aim::Travel(0.0)));
  a.key(0.5, Pose::new().set("Tappet", Aim::Travel(15.0)));
  s.animate(&a).unwrap();
}`;
const played = await call("pose_animate", { object: "Tappet", source: pastStop });
// The script needs lust: the unit run without it skips this block; the MCP job runs it with LIME_RECIPE_REQUIRED=1.
const noLust = played.ok === false && /need lust/i.test(String(played.reason));
if (noLust && process.env.LIME_RECIPE_REQUIRED === "1") throw new Error("lust is required");
if (noLust) console.log("springs: pose_animate skipped, no lust here");
else {
  assert.equal(played.ok, true, JSON.stringify(played));
  const springRows = played.springs as { name: string; shortestMm: number; shortestFrame: number; minLength: number; solidHeight: number }[];
  assert.equal(springRows.length, 1, JSON.stringify(played.springs));
  assert.equal(springRows[0]!.name, "Valve spring");
  assert.equal((springRows[0] as { stopMm?: number }).stopMm, 9);
  assert.ok(Math.abs(springRows[0]!.shortestMm - valveStop) < 0.01, JSON.stringify(springRows));
  const playedKeys = played.keys as { t: number; line?: number; clamped?: string[] }[];
  assert.deepEqual(playedKeys[1]!.clamped, ["Valve spring"]);
  const stopWarnings = (played.warnings as { reason: string; line?: number; firstFrame?: number }[]).filter((row) => row.reason.startsWith("Valve spring is solid at 9.00 mm from frame"));
  assert.equal(stopWarnings.length, 1, JSON.stringify(played.warnings));
  assert.equal(stopWarnings[0]!.reason, "Valve spring is solid at 9.00 mm from frame 5: Tappet stops at 12.00 mm.");
  assert.equal(stopWarnings[0]!.line, playedKeys[1]!.line);
  assert.ok((played.warnings as { reason: string }[]).some((row) => /^Valve spring closes to 9\.00 mm at frame \d+, under its minimum working length 9\.54 mm\.$/.test(row.reason)), JSON.stringify(played.warnings));
  const brief = await call("pose_animate", { object: "Tappet", source: pastStop, reply: "summary" });
  assert.equal(brief.ok, true, JSON.stringify(brief));
  assert.deepEqual(brief.springs, played.springs);
  assert.deepEqual((brief.clamped as { t: number }[]).map((key) => key.t), [0.5]);
  assert.equal("keys" in brief, false);
}

// 15. model_check {interference, exact}: a pair with the spring is measured on the spring's solid at its length where
// its seats stand, built once for the call in a history of its own, and that history is closed after.
const engineSeen = s.engine as unknown as { opens: Record<string, unknown>[]; calls: string[] };
const opensBefore = engineSeen.opens.length;
const callsBefore = engineSeen.calls.length;
const exactCheck = await call("model_check", { object: "Block", interference: true, exact: true });
assert.equal(exactCheck.ok, true, JSON.stringify(exactCheck));
const springOpens = engineSeen.opens.slice(opensBefore).filter((body) => typeof body.key === "string" && (body.key as string).startsWith("mcp-spring-at-"));
assert.ok(springOpens.length >= 1, JSON.stringify(engineSeen.opens.slice(opensBefore).map((body) => body.key)));
assert.ok(springOpens.every((body) => Math.abs(Number((body.primitive as { printLength?: number }).printLength) - 21) < 1e-6), JSON.stringify(springOpens.map((body) => body.primitive)));
assert.equal(new Set(springOpens.map((body) => body.key)).size, springOpens.length, "one history per length");
assert.ok(engineSeen.calls.slice(callsBefore).filter((one) => one === "close").length >= springOpens.length, JSON.stringify(engineSeen.calls.slice(callsBefore)));

// 16. render_view {view: "assembly"} draws the spring at its length: the joined mesh holds the 21 mm spring's triangles,
// not the 24 mm print-length solid's.
const blockRow = s.find(block)!;
const joined = (s as unknown as { viewMesh(obj: unknown, view: string): Float32Array }).viewMesh(blockRow, "assembly");
const springRow = s.find(spring)!;
const at21 = springMeshAt(springParamsOfTree(springRow.tree)!, 21)!;
const others = s.assemblies.find((row) => row.members.some((member) => member.object === spring))!.members.filter((member) => member.object !== spring).reduce((sum, member) => { const row = s.find(member.object)!; return sum + (row.solid && row.solid.positions.length >= 9 ? row.solid.positions.length : row.source.length); }, 0);
assert.equal(joined.length, others + at21.length, String([joined.length, others, at21.length]));
const shot = await call("render_view", { object: "Block", view: "assembly", inline: false, longEdge: 48, name: "spring-assembly.png" });
assert.notEqual(shot.ok, false, JSON.stringify(shot));

// 17. A sweep checks every pair with a seated spring and ends where the spring would go solid. A Rocker on a hinge on
// the Base carries the Lever spring's top seat round past the stop.
const rockerBase = String((await call("solid_new", { primitive: "box", name: "Sweep base", dx: 60, dy: 10, dz: 4 })).object);
const rocker = String((await call("solid_new", { primitive: "box", name: "Rocker", dx: 2, dy: 4, dz: 2 })).object);
const rockerSpring = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Rocker spring", wire: 1, diameter: 8, coils: 6, ends: "closed-ground", freeLength: 18 })).object);
assert.equal((await call("model_place", { object: rocker, to: rockerBase, x: 0, y: 0, z: 14, assembly: "Rocker" })).ok, true);
assert.equal((await call("model_place", { object: rocker, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } })).ok, true);
assert.equal((await call("model_place", { object: rockerSpring, spring: { from: rockerBase, fromAt: [20, 0, 4], to: rocker, toAt: [20, 0, 2] } })).ok, true);
const swept = await call("model_check", { object: rocker, sweep: { from: 0, to: 60, step: 5, tolerance: 0.5 } });
assert.equal(swept.ok, true, JSON.stringify(swept));
assert.equal((swept.springStop as { name?: string } | undefined)?.name, "Rocker spring", JSON.stringify(swept).slice(0, 1500));
assert.match(String(swept.stopped), /^Rocker spring is solid at 6\.00 mm: Rocker stops at -?\d+(\.\d+)?°\.$/);
assert.match(String(swept.note), /Seated springs were checked at the length their seats give them at each angle\./);

// 18. Milestone 5: the pose sheet records each seated spring at its length here, with its stop, rate and force, and
// says the forces are reported, not simulated. Every pose_export names its assembly: the Rocker made last is selected.
const work = process.env.LIME_MCP_WORKSPACE!;
const springExportOpens = (from: number) => engineSeen.opens.slice(from).filter((body) => typeof body.key === "string" && (body.key as string).startsWith("mcp-spring-export-"));
{
  const poseOut = await call("pose_export", { assembly: "Valve train", format: "pose", path: join(work, "valve-pose.json") });
  assert.equal(poseOut.ok, true, JSON.stringify(poseOut));
  assert.deepEqual(poseOut.springs, [{ object: spring, name: "Valve spring", lengthMm: 21, stopMm: 9, forceN: 30.8 }]);
  assert.match(String(poseOut.note), /Spring forces are reported, not simulated/);
  const sheet = JSON.parse(readFileSync(String(poseOut.path), "utf8")) as { springs?: Record<string, unknown>[]; springNotes?: string[] };
  assert.equal(sheet.springs?.length, 1);
  const row = sheet.springs![0]!;
  assert.equal(row.name, "Valve spring");
  assert.equal(row.lengthMm, 21);
  assert.equal(row.stopMm, 9);
  assert.equal(row.forceN, 30.8);
  assert.equal(row.rateNPerMm, 10.277);
  assert.equal(row.rateFrom, "steel");
  assert.equal(row.solidHeightMm, 9);
  assert.equal(row.minLengthMm, 9.54);
  assert.equal(row.solid, undefined);
  assert.match(String(sheet.springNotes?.[0]), /^Spring forces are reported, not simulated/);
}

// 19. Two springs with the same numbers at the same length share one AP242 product; at another length they are two.
// Each export builds a spring from its numbers in a history of its own, one per length, and closes it after.
{
  const spring2 = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Valve spring 2", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 })).object);
  assert.equal((await call("model_place", { object: spring2, spring: { from: "Block", fromAt: [25, 0, 10], to: "Retainer", toAt: [25, 0, 2] } })).ok, true);
  const opensSame = engineSeen.opens.length;
  const callsSame = engineSeen.calls.length;
  const stepSame = await call("pose_export", { assembly: "Valve train", format: "step", path: join(work, "two-same.step") });
  assert.equal(stepSame.ok, true, JSON.stringify(stepSame));
  const builtSame = springExportOpens(opensSame);
  assert.equal(builtSame.length, 1, JSON.stringify(builtSame.map((body) => body.key)));
  assert.equal((builtSame[0]!.primitive as { printLength?: number }).printLength, 21);
  assert.equal(engineSeen.calls.slice(callsSame).filter((one) => one === "close").length, 1, JSON.stringify(engineSeen.calls.slice(callsSame)));
  assert.match(String(stepSame.note), /Seated springs are written at the length their seats give them here/);

  assert.equal((await call("model_place", { object: spring2, spring: { from: "Block", fromAt: [25, 0, 15], to: "Retainer", toAt: [25, 0, 2] } })).ok, true);
  const opensDiff = engineSeen.opens.length;
  const stepDiff = await call("pose_export", { assembly: "Valve train", format: "step", path: join(work, "two-diff.step") });
  assert.equal(stepDiff.ok, true, JSON.stringify(stepDiff));
  assert.equal(Number(stepDiff.distinctParts), Number(stepSame.distinctParts) + 1, `two spring lengths are two AP242 products (same ${stepSame.distinctParts}, different ${stepDiff.distinctParts})`);
  assert.deepEqual(springExportOpens(opensDiff).map((body) => (body.primitive as { printLength?: number }).printLength).sort((a, b) => a! - b!), [16, 21]);

  const poseTwo = await call("pose_export", { assembly: "Valve train", format: "pose", path: join(work, "two-pose.json") });
  assert.equal(poseTwo.ok, true, JSON.stringify(poseTwo));
  const sheetTwo = JSON.parse(readFileSync(String(poseTwo.path), "utf8")) as { springs?: { lengthMm: number }[] };
  assert.deepEqual(sheetTwo.springs!.map((r) => r.lengthMm).sort((a, b) => a - b), [16, 21]);
  assert.equal((await call("model_place", { object: spring2, spring: { remove: true } })).ok, true);
}

// 20. A spring whose seats a parameter closed past its stop is exported at its stop, as model_check draws it, and the
// reply and the pose sheet say so in one sentence.
{
  assert.equal((await call("model_params", { set: { seat: -15 } })).ok, true);
  const sheetOut = await call("pose_export", { assembly: "Valve train", format: "pose", path: join(work, "blocked-pose.json") });
  assert.equal(sheetOut.ok, true, JSON.stringify(sheetOut));
  const blockedLine = "Valve spring is solid at 9.00 mm: its seats stand 6.00 mm apart here, so it is exported at 9.00 mm and runs 3.00 mm into its seats.";
  assert.ok(String(sheetOut.note).includes(blockedLine), String(sheetOut.note));
  const sheet = JSON.parse(readFileSync(String(sheetOut.path), "utf8")) as { springs: Record<string, unknown>[]; springNotes: string[] };
  assert.equal(sheet.springs[0]!.lengthMm, 9);
  assert.equal(sheet.springs[0]!.blocked, true);
  assert.equal(sheet.springs[0]!.solid, true);
  assert.equal(sheet.springs[0]!.seatDistanceMm, 6);
  assert.deepEqual(sheet.springNotes.slice(1), [blockedLine]);
  const opensBlocked = engineSeen.opens.length;
  const meshOut = await call("pose_export", { assembly: "Valve train", format: "3mf", path: join(work, "blocked.3mf") });
  assert.equal(meshOut.ok, true, JSON.stringify(meshOut));
  assert.ok(String(meshOut.note).includes(blockedLine), String(meshOut.note));
  assert.deepEqual((meshOut.springs as Record<string, unknown>[])[0], { object: spring, name: "Valve spring", lengthMm: 9, stopMm: 9, forceN: 154.1, blocked: true });
  const builtAtStop = springExportOpens(opensBlocked);
  assert.equal(builtAtStop.length, 1);
  assert.ok(Math.abs(Number((builtAtStop[0]!.primitive as { printLength?: number }).printLength) - (valveStop + 1e-4)) < 1e-9, JSON.stringify(builtAtStop[0]!.primitive));
  assert.equal((await call("model_params", { set: { seat: 0 } })).ok, true);
}

// 21. A part export and the print layout keep the print length: no spring is built at a pose's length for them. The
// export tool's assembly scope is pose_export's, at the pose's length.
{
  const opensBefore = engineSeen.opens.length;
  const partStep = await call("export", { scope: "part", format: "step", object: "Valve spring", name: join(work, "spring-print.step") });
  assert.equal(partStep.ok, true, JSON.stringify(partStep));
  const part3mf = await call("export", { scope: "part", format: "3mf", object: "Valve spring", name: join(work, "spring-print.3mf") });
  assert.equal(part3mf.ok, true, JSON.stringify(part3mf));
  assert.equal(part3mf.springs, undefined);
  const print3mf = await call("export", { scope: "plate-print", format: "3mf", name: join(work, "print-layout.3mf") });
  assert.equal(print3mf.ok, true, JSON.stringify(print3mf));
  assert.equal(springExportOpens(opensBefore).length, 0, JSON.stringify(springExportOpens(opensBefore).map((body) => body.key)));
  const asmStl = await call("export", { scope: "assembly", assembly: "Valve train", format: "stl", stl: "each", name: join(work, "pose-asm.zip") });
  assert.equal(asmStl.ok, true, JSON.stringify(asmStl));
  assert.deepEqual((asmStl.springs as { lengthMm: number }[]).map((row) => row.lengthMm), [21]);
  const plateObj = await call("export", { scope: "plate-assembled", format: "obj", name: join(work, "plate-assembled.obj") });
  assert.equal(plateObj.ok, true, JSON.stringify(plateObj));
  assert.ok((plateObj.springs as { name: string; lengthMm: number }[]).some((row) => row.name === "Valve spring" && row.lengthMm === 21), JSON.stringify(plateObj.springs));
}

// 30. Temporary spring histories (M5 review): each SpringSolids names its keys with its own number, so two calls'
// exports never share a key (one would close the other's history), and a build call that throws closes the history it
// named instead of leaving it open.
{
  const sent: Record<string, unknown>[] = [];
  let throwOpen = false;
  const stub = {
    treeCall: async (body: Record<string, unknown>) => {
      sent.push(body);
      if (body.call === "open" && throwOpen) throw new Error("The modeler stopped.");
      return body.call === "open" ? { error: "The stub builds nothing." } : { ok: true };
    },
  } as unknown as Session;
  const resolved30 = resolveSpring({ wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 });
  if ("reason" in resolved30) throw new Error(resolved30.reason);
  const row30 = { solved: {}, params: resolved30.params, length: 21, key: "spring:21", blocked: false, laterSteps: 0 } as unknown as SpringExportRow;
  await new SpringSolids(stub, new Map()).exported(row30, 0.05, "Valve spring");
  await new SpringSolids(stub, new Map()).exported(row30, 0.05, "Valve spring");
  const openKeys = sent.filter((body) => body.call === "open").map((body) => String(body.key));
  assert.equal(openKeys.length, 2, JSON.stringify(sent));
  assert.notEqual(openKeys[0], openKeys[1], "two SpringSolids open two keys");
  assert.ok(openKeys.every((key) => key.startsWith("mcp-spring-export-")), JSON.stringify(openKeys));
  throwOpen = true;
  await assert.rejects(new SpringSolids(stub, new Map()).exported(row30, 0.05, "Valve spring"), /The modeler stopped/);
  const thrownKey = String(sent.filter((body) => body.call === "open").at(-1)!.key);
  assert.ok(sent.some((body) => body.call === "close" && body.key === thrownKey), JSON.stringify(sent.slice(-2)));
}

// 20. A parameter that moves both seats (PR #980 review): model_params' moved rows read the spring's box after every
// pose is written. The spring is a member listed before its upper seat, so its box was read with the upper seat still
// where it stood, at a length it never had.
{
  const p = new Session(fakeEngine());
  const pc = (name: string, input: Record<string, unknown> = {}) => p.call(name, input);
  assert.equal((await pc("model_params", { set: { a: 5 } })).ok, true);
  const frame = String((await pc("solid_new", { primitive: "box", name: "Frame", dx: 30, dy: 30, dz: 4 })).object);
  const lower = String((await pc("solid_new", { primitive: "box", name: "Lower", dx: 20, dy: 20, dz: 2 })).object);
  const coil = String((await pc("solid_new", { primitive: "part", partKind: "spring", name: "Coil", wire: 1, diameter: 8, coils: 6, ends: "closed-ground", freeLength: 24 })).object);
  const upper = String((await pc("solid_new", { primitive: "box", name: "Upper", dx: 20, dy: 20, dz: 2 })).object);
  assert.equal((await pc("model_place", { object: lower, to: frame, x: 0, y: 0, z: "a", assembly: "Press" })).ok, true);
  assert.equal((await pc("model_place", { object: coil, to: frame, x: 0, y: 0, z: 0 })).ok, true);
  assert.equal((await pc("model_place", { object: upper, to: frame, x: 0, y: 0, z: "a + 22" })).ok, true);
  const seat = await pc("model_place", { object: coil, spring: { from: lower, fromAt: [0, 0, 2], to: upper, toAt: [0, 0, 0] } });
  assert.equal(seat.ok, true, JSON.stringify(seat));
  const order = p.assemblies[0]!.members.map((row) => row.object);
  assert.ok(order.indexOf(coil) < order.indexOf(upper), JSON.stringify(order));
  const set = await pc("model_params", { set: { a: 9 } });
  assert.equal(set.ok, true, JSON.stringify(set));
  const movedRows = set.moved as { object: string; assembledMm?: { min: number[]; max: number[] } }[];
  const coilRow = movedRows.find((row) => row.object === coil);
  assert.ok(coilRow?.assembledMm, JSON.stringify(movedRows));
  const listedCoil = ((await pc("plate_list", {})).objects as { object: string; assembledMm?: unknown }[]).find((row) => row.object === coil);
  assert.deepEqual(coilRow.assembledMm, listedCoil?.assembledMm, "the moved row's box is the spring as it stands after the change");
  // The same in the session's writeSolved (model_place {until} writes its solve through it): a carrier moved with both
  // seats on it, the spring listed before its upper seat.
  const carrier = String((await pc("solid_new", { primitive: "box", name: "Carrier", dx: 30, dy: 30, dz: 2 })).object);
  const low2 = String((await pc("solid_new", { primitive: "box", name: "Low", dx: 20, dy: 20, dz: 2 })).object);
  const coil2 = String((await pc("solid_new", { primitive: "part", partKind: "spring", name: "Coil 2", wire: 1, diameter: 8, coils: 6, ends: "closed-ground", freeLength: 24 })).object);
  const up2 = String((await pc("solid_new", { primitive: "box", name: "Up", dx: 20, dy: 20, dz: 2 })).object);
  assert.equal((await pc("model_place", { object: carrier, to: frame, x: 60, y: 0, z: 0 })).ok, true);
  assert.equal((await pc("model_place", { object: low2, to: carrier, x: 0, y: 0, z: 2 })).ok, true);
  assert.equal((await pc("model_place", { object: coil2, to: carrier, x: 0, y: 0, z: 4 })).ok, true);
  assert.equal((await pc("model_place", { object: up2, to: carrier, x: 0, y: 0, z: 26 })).ok, true);
  assert.equal((await pc("model_place", { object: coil2, spring: { from: low2, fromAt: [0, 0, 2], to: up2, toAt: [0, 0, 0] } })).ok, true);
  const press = p.assemblies.find((row) => row.members.some((member) => member.object === carrier))!;
  const lifted = { ...press, members: press.members.map((member) => (member.object === carrier ? { ...member, offset: [60, 0, 15] as [number, number, number] } : member)) };
  p.assemblies = p.assemblies.map((row) => (row.id === press.id ? lifted : row));
  const carried = p.writeSolved(lifted, "");
  const carriedCoil = (carried.moved as { object: string; assembledMm?: unknown }[]).find((row) => row.object === coil2);
  const listedCoil2 = ((await pc("plate_list", {})).objects as { object: string; assembledMm?: unknown }[]).find((row) => row.object === coil2);
  assert.ok(carriedCoil?.assembledMm, JSON.stringify(carried.moved));
  assert.deepEqual(carriedCoil.assembledMm, listedCoil2?.assembledMm, "writeSolved's moved row reads the spring after both seats moved");
}

console.log("all MCP springs (M3 to M6) tests passed");
