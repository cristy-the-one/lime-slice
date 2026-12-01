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
assert.equal(sprRow.minLength, 9.54);
assert.equal(sprRow.pitch, 5.8);
assert.equal(sprRow.coilGap, 3.99);
assert.equal(sprRow.travelLeft, 11.46);
assert.equal(sprRow.force, 30.8);
assert.equal(sprRow.rateFrom, "steel");
assert.match(String(seated.note), /21\.00 mm, 3\.00 mm compressed \(30\.8 N in steel\)/);

// 5. Drive Tappet 7 mm (valve opens -> spring closes to 14.00 mm)
const atLift = await call("model_place", { object: "Tappet", travel: 7 });
assert.equal(atLift.ok, true, JSON.stringify(atLift));
assert.equal(atLift.stopped, undefined);
const liftSprings = atLift.springs as Record<string, unknown>[];
assert.equal(liftSprings.length, 1);
assert.equal(liftSprings[0]!.length, 14);
assert.equal(liftSprings[0]!.force, 102.8);

// 5b. Drive Tappet below minimum working length (travel 11.8 -> L = 9.20 mm < 9.54 mm) warns in note
const belowMin = await call("model_place", { object: "Tappet", travel: 11.8 });
assert.equal(belowMin.ok, true, JSON.stringify(belowMin));
assert.match(String(belowMin.note), /under its minimum working length 9\.54 mm/);

// 6. Drive Tappet past solid height (ask for 15 mm -> clamped to 12.00 mm, L = 9.00 mm)
const clamped = await call("model_place", { object: "Tappet", travel: 15 });
assert.equal(clamped.ok, true, JSON.stringify(clamped));
assert.equal(clamped.stopped, "Valve spring is solid at 9.00 mm: Tappet stops at 12.00 mm.");
const clampedSprings = clamped.springs as Record<string, unknown>[];
assert.equal(clampedSprings[0]!.length, 9);

// 7. Drive Tappet back to -5 mm (past free length -> stays at 24.00 mm with 2.00 mm free gap and note)
const atFree = await call("model_place", { object: "Tappet", travel: -5 });
assert.equal(atFree.ok, true, JSON.stringify(atFree));
const freeSprings = atFree.springs as Record<string, unknown>[];
assert.equal(freeSprings[0]!.length, 24);
assert.equal(freeSprings[0]!.freeGap, 2);
assert.equal(freeSprings[0]!.force, 0);
assert.match(String(atFree.note), /Valve spring is free: 2\.00 mm off Retainer\./);

// Return Tappet to 0
assert.equal((await call("model_place", { object: "Tappet", travel: 0 })).ok, true);

// 8. Turning, sliding, or typing the pose of a seated spring is refused; placing Retainer below solid height is refused
const turnSpring = await call("model_place", { object: "Valve spring", angle: 10 });
assert.equal(turnSpring.ok, false);
assert.equal(turnSpring.reason, "Valve spring follows its seats: key Tappet.");

const slideSpring = await call("model_place", { object: "Valve spring", travel: 5 });
assert.equal(slideSpring.ok, false);
assert.equal(slideSpring.reason, "Valve spring follows its seats: key Tappet.");

const typeSpringPose = await call("model_place", { object: "Valve spring", z: 5 });
assert.equal(typeSpringPose.ok, false);
assert.equal(typeSpringPose.reason, "Valve spring follows its seats: key Tappet.");

const badNumPlace = await call("model_place", { object: "Retainer", z: -20 });
assert.equal(badNumPlace.ok, false);
assert.match(String(badNumPlace.reason), /Valve spring is solid at 9\.00 mm/);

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
assert.equal((await call("plate_undo", {})).ok, true);

// 11. Giving a seated spring a joint drops its seats with a note
const withJoint = await call("model_place", {
  object: "Valve spring",
  joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1] },
});
assert.equal(withJoint.ok, true, JSON.stringify(withJoint));
assert.match(String(withJoint.note), /Dropped spring seats on Valve spring/);
assert.equal((await call("plate_undo", {})).ok, true);

// 12. Giving a seated spring a child drops its seats with a note
const nut = String((await call("solid_new", { primitive: "box", name: "Cap", dx: 4, dy: 4, dz: 2 })).object);
const withChild = await call("model_place", { object: nut, to: "Valve spring" });
assert.equal(withChild.ok, true, JSON.stringify(withChild));
assert.match(String(withChild.note), /Dropped spring seats on Valve spring/);
assert.equal((await call("plate_undo", {})).ok, true);

// 13. M4: model_check {interference} uses the seated spring's compressed mesh (21 mm, not 24 mm print length)
{
  const check = await call("model_check", { interference: true });
  assert.equal(check.ok, true, JSON.stringify(check));
  const pairs = (check.interference ?? []) as { names?: string[]; verdict?: string }[];
  const springCrossRetainer = pairs.find(
    (p) => p.verdict === "crossing" && p.names?.includes("Valve spring") && p.names?.includes("Retainer"),
  );
  assert.equal(springCrossRetainer, undefined, `compressed spring should not cross Retainer: ${JSON.stringify(pairs)}`);
}

// 14. M5: Pose sheet includes spring length, force, pitch, gap, travelLeft
const work = process.env.LIME_MCP_WORKSPACE!;
{
  const poseOut = await call("pose_export", { format: "pose", path: join(work, "valve-pose.json") });
  assert.equal(poseOut.ok, true, JSON.stringify(poseOut));
  assert.equal(poseOut.springs, 1);
  const sheet = JSON.parse(readFileSync(String(poseOut.path), "utf8")) as {
    springs?: { name: string; lengthMm: number; forceN: number; rateFrom: string; solidHeightMm: number; minLengthMm: number }[];
  };
  assert.equal(sheet.springs?.length, 1);
  assert.equal(sheet.springs![0]!.name, "Valve spring");
  assert.equal(sheet.springs![0]!.lengthMm, 21);
  assert.equal(sheet.springs![0]!.forceN, 30.8);
  assert.equal(sheet.springs![0]!.rateFrom, "steel");
  assert.equal(sheet.springs![0]!.solidHeightMm, 9);
  assert.equal(sheet.springs![0]!.minLengthMm, 9.54);
}

// 15. M5: Two identical springs in one AP242 STEP at the same length share 1 product; at different lengths become 2 distinct products
{
  const spring2 = String((await call("solid_new", {
    primitive: "part",
    partKind: "spring",
    name: "Valve spring 2",
    wire: 1.8,
    diameter: 15,
    coils: 5,
    ends: "closed-ground",
    freeLength: 24,
  })).object);
  // Same length (21 mm) as Valve spring -> shares 1 AP242 product
  const seatSame = await call("model_place", {
    object: spring2,
    spring: { from: "Block", fromAt: [25, 0, 10], to: "Retainer", toAt: [25, 0, 2] },
  });
  assert.equal(seatSame.ok, true, JSON.stringify(seatSame));
  const stepSame = await call("pose_export", { format: "step", path: join(work, "two-same.step") });
  assert.equal(stepSame.ok, true, JSON.stringify(stepSame));
  const partsSame = Number(stepSame.parts);

  // Move spring2's from seat up by 5 mm -> length becomes 16 mm -> must become a second distinct AP242 product
  const seatDiff = await call("model_place", {
    object: spring2,
    spring: { from: "Block", fromAt: [25, 0, 15], to: "Retainer", toAt: [25, 0, 2] },
  });
  assert.equal(seatDiff.ok, true, JSON.stringify(seatDiff));
  const stepDiff = await call("pose_export", { format: "step", path: join(work, "two-diff.step") });
  assert.equal(stepDiff.ok, true, JSON.stringify(stepDiff));
  assert.equal(Number(stepDiff.parts), partsSame + 1, `two different spring lengths should add 1 distinct AP242 product (same=${partsSame}, diff=${stepDiff.parts})`);

  // Pose sheet records both springs with their distinct lengths & forces
  const poseTwo = await call("pose_export", { format: "pose", path: join(work, "two-pose.json") });
  assert.equal(poseTwo.ok, true, JSON.stringify(poseTwo));
  const sheetTwo = JSON.parse(readFileSync(String(poseTwo.path), "utf8")) as { springs?: { name: string; lengthMm: number; forceN: number }[] };
  assert.equal(sheetTwo.springs?.length, 2);
  const lengths = sheetTwo.springs!.map((r) => r.lengthMm).sort((a, b) => a - b);
  assert.deepEqual(lengths, [16, 21]);
}

// 16. M5: Single-part STEP, print-layout 3MF, and assembly 3MF/STL all succeed
{
  const partStep = await call("export", { scope: "part", format: "step", object: "Valve spring", name: join(work, "spring-print.step") });
  assert.equal(partStep.ok, true, JSON.stringify(partStep));
  const print3mf = await call("export", { scope: "plate-print", format: "3mf", name: join(work, "print-layout.3mf") });
  assert.equal(print3mf.ok, true, JSON.stringify(print3mf));
  const asm3mf = await call("pose_export", { format: "3mf", path: join(work, "pose-asm.3mf") });
  assert.equal(asm3mf.ok, true, JSON.stringify(asm3mf));
  const asmStl = await call("pose_export", { format: "stl", stl: "each", path: join(work, "pose-asm.zip") });
  assert.equal(asmStl.ok, true, JSON.stringify(asmStl));
}

console.log("all MCP springs (M3+M4+M5) tests passed");
