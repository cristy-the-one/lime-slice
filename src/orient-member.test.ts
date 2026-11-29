/**
 * A member's print pose is its own (assemblies D6). Orient changes that turn and leaves the
 * assembly pose and the joints. One gesture is one undo step.
 */
import type { Assembly } from "./assembly.ts";
import { eulerOrient, ID_MATRIX, type Mat3 } from "./mesh-place.ts";
import { orientMember } from "./orient-list.ts";
import { beginGesture, commitGesture, emptyHistory, undoSnap, type EditSnap } from "./ui/edit-history.ts";

let failed = 0;

function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  console.error(`FAIL ${name}${text ? ` ${text}` : ""}`);
}

const pose = { m: [0, -1, 0, 1, 0, 0, 0, 0, 1] as Mat3, t: [30, 0, 10] as [number, number, number] };
const joint = { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 15, min: -20, max: 40 };
const assembly: Assembly = {
  id: "cover",
  name: "Cover",
  members: [
    { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "hook", parent: "body", offset: [12, 0, 4], turn: [0, 90, 0], joint },
  ],
};
const member = { id: "hook", orient: ID_MATRIX, modelPose: pose };
const turn = eulerOrient(180, 0, 0);

function snap(orient: Mat3, kept: Assembly): EditSnap {
  return {
    placement: { orient: [...orient], partScale: 1, centered: true, offset: { x: 0, y: 0, z: 0 }, stepTolerance: 0.1 },
    settings: {},
    splitCustom: false,
    profile: {
      nozzleDiameter: 0.4,
      bedX: 220,
      bedY: 220,
      bedZ: 250,
      maxVolumetricMm3S: 12,
      maxAccel: 10000,
      filamentDensityGCm3: 1.24,
      filamentCostPerKg: 20,
    },
    level: "expert",
    assemblies: [kept],
  };
}

const next = orientMember(member, assembly, turn);
check("the print turn changes", next.object.orient.every((value, index) => value === turn[index]) && next.object.orient.some((value, index) => value !== member.orient[index]));
check("the assembly pose stays", next.object.modelPose === pose);
check("the joints stay", next.assembly === assembly && next.assembly.members[1]?.joint === joint);
check("the member's assembly turn stays", JSON.stringify(next.assembly.members[1]?.turn) === JSON.stringify([0, 90, 0]));

const before = snap(member.orient, assembly);
let history = beginGesture(emptyHistory(), before);
history = commitGesture(history, snap(next.object.orient, next.assembly));
check("one undo step", history.undo.length === 1 && history.redo.length === 0 && history.pending === null);
const undone = undoSnap(history, snap(next.object.orient, next.assembly));
check("undo restores the print turn", JSON.stringify(undone?.restore.placement.orient) === JSON.stringify([...member.orient]));
check("undo keeps the assembly", JSON.stringify(undone?.restore.assemblies) === JSON.stringify([assembly]));

if (failed) {
  console.error(`orient-member: ${failed} failed`);
  process.exit(1);
}
console.log("orient-member: ok");
