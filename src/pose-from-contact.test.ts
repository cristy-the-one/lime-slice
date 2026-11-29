/**
 * From contact (docs/plan-assist.md A5): two firstContact searches offer Minimum and Maximum, and the joint stays.
 * Run: node --experimental-strip-types --no-warnings src/pose-from-contact.test.ts
 */
import { firstContact, type ContactAnswer } from "./contact.ts";
import { jointAt, type Assembly, type Member } from "./assembly.ts";
import { IDENTITY_POSE } from "./model-space.ts";
import { FROM_CONTACT_JOINT, FROM_CONTACT_NO_LIMIT, fromContactBlock, limitsFromSides, slideSideBlock } from "./pose-from-contact.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

/** A closed box from (x0, y0, z0) to (x1, y1, z1), the same mesh the arm-and-stop fixture in src/contact.test.ts uses. */
function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Float32Array {
  const c = (x: number, y: number, z: number) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
  const quads = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const out: number[] = [];
  for (const q of quads) for (const i of [0, 1, 2, 0, 2, 3]) out.push(...q[i]!);
  return new Float32Array(out);
}

// The arm-and-stop fixture of src/contact.test.ts: arm [0, 20] x [-1, 1] x [0, 5], hinge at the origin about +z,
// stop [12, 14] x [5, 7].
const arm = box(0, -1, 0, 20, 1, 5);
const stop = box(0, 0, 0, 2, 2, 5);
const frame = box(-30, -30, -10, 30, 30, -5);
const hinge = (extra: Partial<Extract<Member["joint"], { kind: "hinge" }>> = {}): Member["joint"] => ({ kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0, ...extra });
const rig = (armJoint: Member["joint"] = hinge(), stopAt: [number, number, number] = [12, 5, 0]): Assembly => ({
  id: "asm_1", name: "Arm",
  members: [
    { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "arm", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: armJoint },
    { object: "stop", parent: "frame", offset: stopAt, turn: [0, 0, 0] },
  ],
});
const poseOf = (id: string) => (id === "frame" ? IDENTITY_POSE : undefined);
const parts = [{ object: "arm", positions: arm }, { object: "stop", positions: stop }, { object: "frame", positions: frame }];
const names = { arm: "Arm", stop: "Stop", frame: "Frame" } as Record<string, string>;
const nameOf = (id: string) => names[id] ?? id;

const joint = hinge();
if (!joint || joint.kind !== "hinge") throw new Error("the fixture hinge is a hinge");
const assembly = rig(joint);
const angleBefore = jointAt(joint);
const held = JSON.stringify(assembly);
const backStarted = performance.now();
const back = firstContact(assembly, poseOf, parts, { object: "arm", dir: -1, against: "any", nameOf });
const backMs = performance.now() - backStarted;
const onStarted = performance.now();
const on = firstContact(assembly, poseOf, parts, { object: "arm", dir: 1, against: "any", nameOf });
const onMs = performance.now() - onStarted;
const brief = (answer: ContactAnswer | { reason: string }) => "reason" in answer ? answer.reason : `${answer.contact ? "contact" : "miss"} ${answer.value}`;
console.log(`from-contact fixture: dir -1 ${backMs.toFixed(1)} ms (${brief(back)}), dir 1 ${onMs.toFixed(1)} ms (${brief(on)})`);
check("the fixture is unchanged by the two searches", JSON.stringify(assembly) === held);
check("dir -1 answers", "contact" in back || "reason" in back, back);
check("dir 1 answers", "contact" in on || "reason" in on, on);

const plan = limitsFromSides(joint, { kind: "answer", answer: back }, { kind: "answer", answer: on }, "Arm");
check("the joint value is unchanged", jointAt(plan.joint) === angleBefore && plan.joint.kind === "hinge" && plan.joint.angle === angleBefore, plan.joint);
check("the offer does not rewrite the joint it was given", jointAt(joint) === angleBefore && JSON.stringify(assembly) === held);
const offered = (answer: ContactAnswer | { reason: string }) => ("reason" in answer ? undefined : answer.contact ? answer.value : undefined);
if (!("reason" in back) && !("reason" in on)) {
  check("both directions are written", plan.write === true, plan);
  check("Minimum is firstContact dir -1", plan.joint.kind === "hinge" && plan.joint.min === offered(back), { min: plan.joint.kind === "hinge" ? plan.joint.min : null, back: offered(back) });
  check("Maximum is firstContact dir 1", plan.joint.kind === "hinge" && plan.joint.max === offered(on), { max: plan.joint.kind === "hinge" ? plan.joint.max : null, on: offered(on) });
  if (!back.contact) check("a miss leaves Minimum Free and names the range", plan.joint.kind === "hinge" && plan.joint.min === undefined && plan.text.includes(String(Math.round(back.searched.from * 100) / 100)) && plan.text.includes(String(Math.round(back.searched.to * 100) / 100)), plan.text);
  if (!on.contact) check("a miss leaves Maximum Free and names the range", plan.joint.kind === "hinge" && plan.joint.max === undefined && plan.text.includes(String(Math.round(on.searched.to * 100) / 100)), plan.text);
} else {
  check("a refusal leaves the fields", plan.write === false && plan.joint.kind === "hinge" && plan.joint.min === joint.min && plan.joint.max === joint.max, plan);
}

const ball = { kind: "ball" as const, pivot: [0, 0, 0] as [number, number, number], cone: 40 };
check("a ball shows the disabled reason", fromContactBlock(ball) === FROM_CONTACT_JOINT, fromContactBlock(ball));
check("a ball is not a slide side", fromContactBlock(undefined) === FROM_CONTACT_JOINT);

// A slide with no end that way never starts a search on that side.
const openSlide = { kind: "slide" as const, pivot: [0, 0, 0] as [number, number, number], axis: [1, 0, 0] as [number, number, number], travel: 3, max: 40 };
check("a slide with no minimum is disabled that way", slideSideBlock(openSlide, -1) === FROM_CONTACT_NO_LIMIT && slideSideBlock(openSlide, 1) === null);
check("a slide with no limit either way disables the button", fromContactBlock({ ...openSlide, max: undefined }) === FROM_CONTACT_NO_LIMIT);
const keptTravel = openSlide.travel;
const oneSide = limitsFromSides(openSlide, { kind: "skip" }, { kind: "answer", answer: { body: "ram", kind: "slide", from: 3, contact: true, value: 12, searched: { from: 3, to: 40, limit: true }, toleranceMm: 0.01, evaluations: 4, ignored: [], assembly, angles: [] } }, "Ram");
check("the open side is offered and the blocked side stays", oneSide.write && oneSide.joint.kind === "slide" && oneSide.joint.min === undefined && oneSide.joint.max === 12 && oneSide.joint.travel === keptTravel && oneSide.text.includes(FROM_CONTACT_NO_LIMIT), oneSide);
check("the slide it was given still has its travel", openSlide.travel === keptTravel && openSlide.max === 40);

// A search that hits the 5000-pose cap: two boxes 0.04 mm apart, sliding along x, never meet. The step is the 0.05 mm
// floor, so 400 mm is more than 5000 poses.
// Long in the slide direction, so the 0.04 mm gap stays for the whole travel and every step is the 0.05 mm floor.
const ram = box(0, 0, 0, 1000, 1, 4);
const wall = box(0, 1.04, 0, 1000, 2, 4);
const slide = { kind: "slide" as const, pivot: [0, 0, 0] as [number, number, number], axis: [1, 0, 0] as [number, number, number], travel: 0, min: -400, max: 400 };
const sliding: Assembly = {
  id: "asm_slide", name: "Slide",
  members: [
    { object: "wall", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "ram", parent: "wall", offset: [0, 0, 0], turn: [0, 0, 0], joint: slide },
  ],
};
const slideParts = [{ object: "ram", positions: ram }, { object: "wall", positions: wall }];
const capStarted = performance.now();
const capped = firstContact(sliding, poseOf, slideParts, { object: "ram", dir: 1, against: "any", nameOf: (id) => (id === "ram" ? "Ram" : "Wall") });
console.log(`from-contact cap: dir 1 ${((performance.now() - capStarted) / 1000).toFixed(2)} s`);
check("the long slide is refused at the pose cap", "reason" in capped && capped.reason.includes("5000"), capped);
const refused = limitsFromSides(slide, { kind: "answer", answer: capped }, { kind: "skip" }, "Ram");
check("a refused search leaves the fields", refused.write === false && refused.joint.kind === "slide" && refused.joint.travel === 0 && refused.joint.min === -400 && refused.joint.max === 400, refused.joint);
check("a refused search shows the solver's sentence", "reason" in capped && refused.text.includes(capped.reason), refused.text);

if (failed) {
  console.error(`pose-from-contact: ${failed} failed`);
  process.exit(1);
}
console.log("pose-from-contact: ok");
