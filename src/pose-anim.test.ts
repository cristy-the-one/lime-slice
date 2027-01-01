import assert from "node:assert/strict";
import { type Assembly, memberPose, rotationQuaternion } from "./assembly.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "./model-space.ts";
import { animationRig, rigGroup, sampleAnimation, slerp, type AnimationPart, type PoseAnimation, gatherIssues, issuesText } from "./pose-anim.ts";
import { solvePose } from "./pose.ts";

const rig: Assembly = { id: "arm", name: "Arm", members: [
  { object: "root", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
  { object: "upper", parent: "root", offset: [0, 0, 0], turn: [0, 0, 15], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], min: -90, max: 90, angle: 0 } },
  { object: "tip", parent: "upper", offset: [10, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], min: -90, max: 90, angle: 0 } },
] };
const parts: AnimationPart[] = [{ object: "root", name: "Body" }, { object: "upper", name: "Finger" }, { object: "tip", name: "Finger" }];
const rows = animationRig(rig, parts);
assert.deepEqual(rows.map((r) => r.name), ["Body", "Finger", "Finger-2"]);
assert.equal(rows[2]!.parent, "Finger");
assert.deepEqual(rigGroup(rows, "Finger*|Body").map((r) => r.name), ["Body", "Finger", "Finger-2"]);
const poseOf = () => IDENTITY_POSE;
const initial = structuredClone(rig);
const animation: PoseAnimation = { fps: 4, keys: [{ t: 0, rest: true }, { t: 1, set: { Finger: 90, 'Finger-2': 30 } }] };
const result = sampleAnimation(animation, rig, poseOf, parts);
if ("issues" in result) throw Error(JSON.stringify(result.issues));
// Frames at 0, 1/4, 2/4, 3/4 and 1 s: a 1 s animation at 4 fps is five frames, one every 1/4 s.
assert.equal(result.frames.length, 5);
assert.deepEqual(result.frames.map((frame) => frame.time), [0, 0.25, 0.5, 0.75, 1]);
assert.equal(result.durationS, 1);
for (let i = 0; i < 5; i++) {
  const members = result.frames[i]!.assembly.members;
  assert.ok(Math.abs((members[1]!.joint?.kind === "hinge" ? members[1]!.joint.angle! : 999) - i * 22.5) < 1e-6);
  assert.ok(Math.abs((members[2]!.joint?.kind === "hinge" ? members[2]!.joint.angle! : 999) - i * 7.5) < 1e-6);
}
assert.deepEqual(rig, initial);
assert.deepEqual(result.frames[0]!.poses.get("root"), IDENTITY_POSE);
assert.equal(result.interferenceChecked, false);
const held = sampleAnimation({ fps: 4, keys: [{ t: 0, hold: 0.5, set: { Finger: 0 } }, { t: 1, set: { Finger: 90 }, ease: "inOut" }] }, rig, poseOf, parts);
if ("issues" in held) throw Error(JSON.stringify(held.issues));
assert.equal((held.frames[1]!.assembly.members[1]!.joint as {angle:number}).angle, 0);
assert.equal((held.frames[2]!.assembly.members[1]!.joint as {angle:number}).angle, 0, "0.5 s is the hold's end");
// At 0.75 s the move is half done in its own time (0.25 of 0.5 s), and smoothstep(0.5) is 0.5.
assert.ok(Math.abs((held.frames[3]!.assembly.members[1]!.joint as {angle:number}).angle - 45) < 1e-5);
// Key lookup must use the final assignment and the correct adjacent points,
// even when the file is out of order and the displaced key was a reach.
const unsorted = sampleAnimation({ fps: 4, keys: [
  { t: 1, set: { Finger: 80 } },
  { t: 0.5, set: { Finger: { reach: { at: [10, 0, 0], to: [0, 10, 0] } } } },
  { t: 0, set: { Finger: 0 } },
  { t: 0.5, set: { Finger: 30 } },
] }, rig, poseOf, parts);
if ("issues" in unsorted) throw Error(JSON.stringify(unsorted.issues));
assert.deepEqual(unsorted.frames.map((frame) => (frame.assembly.members[1]!.joint as { angle: number }).angle), [0, 15, 30, 55, 80]);
assert.equal(unsorted.keys[1]!.reached, undefined);
assert.equal(unsorted.keys[1]!.goals, undefined);
assert.equal(unsorted.warnings.filter((w) => w.reason.includes("set twice")).length, 1);
assert.ok(unsorted.warnings.every((w) => !w.reason.includes("more like it")), "one is said as it is");
// A film's shots meet at one time and colour every part there: the first is named, the rest are counted.
const meeting = sampleAnimation({ fps: 4, keys: [0, 1, 2].flatMap((shot) => [{ t: shot, line: shot + 5, colors: { "*": "#102030" } }, { t: shot, colors: { "*": "#405060" } }]) }, rig, poseOf, parts);
if ("issues" in meeting) throw Error(JSON.stringify(meeting.issues));
assert.deepEqual(meeting.warnings.map((w) => w.reason), [`${parts[0]!.name} has two colours at 0; the later key wins. ${3 * rig.members.length - 1} more like it.`]);
assert.equal(meeting.frames[0]!.colors.get(rig.members[0]!.object), "#405060");
assert.notEqual(unsorted.frames[0]!.poses, unsorted.frames[1]!.poses);
const globalHold = sampleAnimation({ fps: 8, keys: [{ t: 0, set: { Finger: 0 } }, { t: 0.5, hold: 0.25, set: { "Finger-2": 10 } }, { t: 1, set: { Finger: 90 } }] }, rig, poseOf, parts);
if ("issues" in globalHold) throw Error(JSON.stringify(globalHold.issues));
const heldA = (globalHold.frames[4]!.assembly.members[1]!.joint as { angle: number }).angle;
const heldB = (globalHold.frames[5]!.assembly.members[1]!.joint as { angle: number }).angle;
assert.ok(Math.abs(heldA - heldB) < 1e-8);
const adjacent = sampleAnimation({ fps: 8, keys: [{ t: 0, hold: 0.5, set: { Finger: 0 } }, { t: 0.5, set: { Finger: 90 } }, { t: 1 }] }, rig, poseOf, parts);
if ("issues" in adjacent) throw Error(JSON.stringify(adjacent.issues));
assert.equal((adjacent.frames[0]!.assembly.members[1]!.joint as { angle: number }).angle, 0);
assert.equal((adjacent.frames[3]!.assembly.members[1]!.joint as { angle: number }).angle, 0);
assert.equal((adjacent.frames[4]!.assembly.members[1]!.joint as { angle: number }).angle, 90);
const overlappingHold = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 6, hold: 1 }, { t: 0.5 }] }, rig, poseOf, parts);
assert.ok("issues" in overlappingHold && overlappingHold.issues.some((issue) => issue.line === 6 && issue.reason.includes("hold")));
const fractionalFps = sampleAnimation({ fps: 4.5, keys: [{ t: 0 }] }, rig, poseOf, parts);
assert.ok("issues" in fractionalFps && fractionalFps.issues.some((issue) => issue.reason.includes("whole number")));
const bad = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 7, set: { missing: 1, Finger: 200, Body: 0 } }] }, rig, poseOf, parts);
assert.ok("issues" in bad && bad.issues.length === 3 && bad.issues.every((issue) => issue.line === 7));
const named = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: "aligned", 'Finger-2': { fraction: -0.5 } } }] }, rig, poseOf, parts);
if ("issues" in named) throw Error(JSON.stringify(named.issues));
assert.ok(Math.abs((named.frames[0]!.assembly.members[1]!.joint as {angle:number}).angle + 15) < 1e-6);
assert.equal((named.frames[0]!.assembly.members[2]!.joint as {angle:number}).angle, -45);
const duplicate = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 2, set: { Finger: 10 } }, { t: 0, line: 3, set: { Finger: 20 } }] }, rig, poseOf, parts);
if ("issues" in duplicate) throw Error(JSON.stringify(duplicate.issues));
assert.equal(duplicate.warnings.length, 1); assert.equal((duplicate.frames[0]!.assembly.members[1]!.joint as {angle:number}).angle, 20);
const malformed = sampleAnimation({ fps: 4, keys: [null, { t: 1, set: [] }] } as unknown as PoseAnimation, rig, poseOf, parts);
assert.ok("issues" in malformed && malformed.issues.length >= 2);
const override = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true, set: { "Finger*": 10 } }] }, rig, poseOf, parts);
if ("issues" in override) throw Error(JSON.stringify(override.issues));
assert.equal(override.warnings.length, 0);
assert.equal((override.frames[0]!.assembly.members[2]!.joint as { angle: number }).angle, 10);
const coloured = sampleAnimation({ fps: 4, colors: { "Finger*": "#E07040" }, keys: [{ t: 0 }, { t: 0.5, colors: { "Finger-2": "#102030" } }, { t: 1 }] }, rig, poseOf, parts);
if ("issues" in coloured) throw Error(JSON.stringify(coloured.issues));
assert.equal(coloured.frames[1]!.colors.get("tip"), "#e07040");
assert.equal(coloured.frames[2]!.colors.get("tip"), "#102030");
assert.equal(coloured.frames[3]!.colors.get("upper"), "#e07040");
const badColor = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 9, colors: { Finger: "orange" } }] }, rig, poseOf, parts);
assert.ok("issues" in badColor && badColor.issues[0]!.line === 9);
const q = slerp([0,0,0,1], [0,0,1,0], 0.5);
assert.ok(Math.abs(q[2] - Math.SQRT1_2) < 1e-8 && Math.abs(q[3] - Math.SQRT1_2) < 1e-8);
const ballRig: Assembly = { ...rig, members: [rig.members[0]!, { ...rig.members[1]!, turn: [0,0,0], joint: { kind: "ball", pivot: [0,0,0], rest: [0,0,0,1] } }] };
const ball = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }, { t: 1, set: { Finger: { rotation: [0,0,1,0] } } }] }, ballRig, poseOf, parts);
if ("issues" in ball) throw Error(JSON.stringify(ball.issues));
assert.ok(Math.abs(Math.abs(rotationQuaternion(memberPose(ball.frames[4]!.assembly.members[1]!).m)[2]) - 1) < 1e-8);
const coneRig: Assembly = { ...ballRig, members: [ballRig.members[0]!, { ...ballRig.members[1]!, joint: { kind: "ball", pivot: [0,0,0], rest: [0,0,0,1], cone: 10 } }] };
const coneParts = parts.map((part) => part.object === "upper" ? { ...part, centre: [1,0,0] as [number, number, number] } : part);
const beyondCone = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 21, set: { Finger: { rotation: [0,0,Math.SQRT1_2,Math.SQRT1_2] } } }] }, coneRig, poseOf, coneParts);
assert.ok("issues" in beyondCone && beyondCone.issues.some((issue) => issue.line === 21 && issue.reason.includes("cone")));
const transition = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }, { t: 1, line: 23, set: { Finger: { reach: { at: [10,0,0], to: [0,10,0] } } } }] }, rig, poseOf, parts);
if ("issues" in transition) throw Error(JSON.stringify(transition.issues));
const transitionAngles = transition.frames.map((f) => (f.assembly.members[1]!.joint as {angle:number}).angle);
assert.ok(transitionAngles[1]! > transitionAngles[0]! && transitionAngles[2]! > transitionAngles[1]! && transitionAngles[3]! > transitionAngles[2]!);
assert.equal(transition.keys[1]!.reached, true);
const offGrid = sampleAnimation({ fps: 4, keys: [{ t: 0.7, line: 24, set: { Finger: { reach: { at: [10,0,0], to: [0,10,0] } } } }, { t: 1 }] }, rig, poseOf, parts);
if ("issues" in offGrid) throw Error(JSON.stringify(offGrid.issues));
assert.equal(offGrid.keys[0]!.reached, true);
// Bounds cover the entire sweep, even though no one frame has both extrema.
const triangle = new Float32Array([0,0,0, 2,0,0, 0,1,0]);
const shapedParts = parts.map((part) => ({ ...part, positions: triangle }));
const sweep = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: -45 } }, { t: 1, set: { Finger: 45 } }] }, rig, poseOf, shapedParts);
if ("issues" in sweep) throw Error(JSON.stringify(sweep.issues));
assert.ok(sweep.bounds && sweep.bounds.min[0] < 0 && sweep.bounds.max[0] > 10 && sweep.bounds.min[1] < -5 && sweep.bounds.max[1] > 5);
assert.equal(sweep.interferenceChecked, true);
// Interference is reported per frame, without refusing the animation.
const vertices = [[0,0,0],[2,0,0],[2,2,0],[0,2,0],[0,0,2],[2,0,2],[2,2,2],[0,2,2]];
const faces = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
const cube = Float32Array.from(faces.flatMap((f) => f.flatMap((v) => vertices[v]!)));
const clashRig: Assembly = { ...rig, members: [rig.members[0]!, { ...rig.members[1]!, offset: [1,1,1] }] };
const clashParts = parts.filter((part) => part.object !== "tip").map((part) => ({ ...part, positions: cube }));
const clash = sampleAnimation({ fps: 4, keys: [{ t: 0 }] }, clashRig, poseOf, clashParts);
if ("issues" in clash) throw Error(JSON.stringify(clash.issues));
// Two parts that overlap at rest are one warning that says so, not one a frame (docs/plan-mcp-reliability.md, item 2).
assert.equal(clash.warnings.length, 1, JSON.stringify(clash.warnings));
assert.equal(clash.warnings[0]!.atRest, true);
assert.deepEqual(clash.warnings[0]!.pair, ["Body", "Finger"]);
assert.ok(clash.warnings[0]!.reason.includes("overlaps Finger at rest") && clash.warnings[0]!.reason.includes("deeper than 0.05 mm"), clash.warnings[0]!.reason);
// Two parts that stand still are tested once: the one warning counts every frame.
const still = sampleAnimation({ fps: 4, keys: [{ t: 0 }, { t: 1 }] }, clashRig, poseOf, clashParts);
if ("issues" in still) throw Error(JSON.stringify(still.issues));
assert.equal(still.warnings.length, 1, JSON.stringify(still.warnings));
assert.equal(still.warnings[0]!.atRest, true);
assert.equal(still.warnings[0]!.frames, still.frames.length);
assert.ok(still.warnings[0]!.reason.includes("every frame keeps them so"), still.warnings[0]!.reason);
// Turned away from its rest pose and still crossing, the same pair is a crossing on the frames it moved.
const turned = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }, { t: 1, set: { Finger: 60 } }] }, clashRig, poseOf, clashParts);
if ("issues" in turned) throw Error(JSON.stringify(turned.issues));
const turnedRest = turned.warnings.find((warning) => warning.atRest), turnedMoving = turned.warnings.find((warning) => !warning.atRest);
assert.equal(turnedRest?.frames, 1, JSON.stringify(turned.warnings));
assert.equal(turnedMoving?.frames, 4, JSON.stringify(turned.warnings));
assert.equal(turnedMoving?.firstFrame, 2);
assert.equal(turnedMoving?.timeS, 0.25);
assert.ok(turnedMoving!.reason.startsWith("Body intersects Finger on 4 of 5 frames, first frame 2 at 0.25 s"), turnedMoving!.reason);
// A part driven into another is reported on the frames it crosses, with the first frame and its time: the tolerance
// does not hide a real crossing. An arm turns on a hinge into a post that stands on the base.
const block = (x0: number, y0: number, z0: number, dx: number, dy: number, dz: number) => cube.map((v, i) => [x0, y0, z0][i % 3]! + v / 2 * [dx, dy, dz][i % 3]!);
const swing: Assembly = { id: "swing", name: "Swing", members: [
  { object: "base", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
  { object: "post", parent: "base", offset: [0, 0, 0], turn: [0, 0, 0] },
  { object: "arm", parent: "base", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } },
] };
const swingParts: AnimationPart[] = [
  { object: "base", name: "Base", positions: Float32Array.from(block(-12, -12, -1, 24, 24, 1)) },
  { object: "post", name: "Post", positions: Float32Array.from(block(5, 3, 0, 2, 2, 3)) },
  { object: "arm", name: "Arm", positions: Float32Array.from(block(0, -0.5, 1, 10, 1, 1)) },
];
const driven = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Arm: 0 } }, { t: 1, set: { Arm: 45 } }] }, swing, poseOf, swingParts);
if ("issues" in driven) throw Error(JSON.stringify(driven.issues));
const intoPost = driven.warnings.filter((warning) => warning.pair?.includes("Post") && warning.pair.includes("Arm"));
assert.equal(intoPost.length, 1, JSON.stringify(driven.warnings));
assert.equal(intoPost[0]!.atRest, undefined, "clear at rest, so it is a crossing");
assert.equal(intoPost[0]!.firstFrame, 3, JSON.stringify(intoPost));
assert.ok(intoPost[0]!.frames! >= 1);
assert.ok(!driven.warnings.some((warning) => warning.pair?.includes("Base")), "the arm and the post rest on the base: a touch, not a crossing");
// An export at another frame rate asks for the poses only.
const posesOnly = sampleAnimation({ fps: 4, keys: [{ t: 0 }, { t: 1 }] }, clashRig, poseOf, clashParts, { interference: false });
if ("issues" in posesOnly) throw Error(JSON.stringify(posesOnly.issues));
assert.equal(posesOnly.warnings.length, 0);
assert.equal(posesOnly.interferenceChecked, false);
assert.deepEqual(posesOnly.frames.map((frame) => [...frame.poses]), still.frames.map((frame) => [...frame.poses]));
// A fit whose parts move against each other (a collet slipping on its pin) overlaps on every frame by design: a pair the
// caller names in ignore is left out of the crossing check, and the answer says so. Feedback 2.13.
{
  const fitted = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }, { t: 1, set: { Finger: 60 } }] }, clashRig, poseOf, clashParts, { ignore: [["Finger", "Body"]] });
  if ("issues" in fitted) throw Error(JSON.stringify(fitted.issues));
  assert.equal(fitted.warnings.length, 0, JSON.stringify(fitted.warnings));
  assert.equal(fitted.interferenceChecked, true, "the check ran for every other pair");
  assert.deepEqual(fitted.ignored?.pairs, [["Finger", "Body"]]);
  assert.equal(fitted.ignored?.reason, "Left out of the crossing check because the call named this pair in ignore: Finger and Body. Their overlap on any frame is not reported.");
  assert.deepEqual(fitted.frames.map((frame) => [...frame.poses]), turned.frames.map((frame) => [...frame.poses]), "ignore changes no pose");
  // By handle, in either order, said twice: one pair, named as the rig names it.
  const byHandle = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }, { t: 1, set: { Finger: 60 } }] }, clashRig, poseOf, clashParts, { ignore: [["root", "upper"], ["Finger", "Body"]] });
  if ("issues" in byHandle) throw Error(JSON.stringify(byHandle.issues));
  assert.equal(byHandle.warnings.length, 0);
  assert.deepEqual(byHandle.ignored?.pairs, [["Body", "Finger"]]);
  // Only the named pair is left out: the arm still crosses the post.
  const others = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Arm: 0 } }, { t: 1, set: { Arm: 45 } }] }, swing, poseOf, swingParts, { ignore: [["Arm", "Base"]] });
  if ("issues" in others) throw Error(JSON.stringify(others.issues));
  assert.deepEqual(others.warnings, driven.warnings);
  assert.deepEqual(others.ignored?.pairs, [["Arm", "Base"]]);
  // A name that is not a member refuses the animation and names the field; so does a pair of one member, or a bad shape.
  const unknown = sampleAnimation({ fps: 4, keys: [{ t: 0 }] }, clashRig, poseOf, clashParts, { ignore: [["Finger", "Collet"]] });
  assert.ok("issues" in unknown && unknown.issues[0]!.reason === 'ignore: "Collet" is not a member of this assembly. Its members: Body, Finger.', JSON.stringify(unknown));
  const twice = sampleAnimation({ fps: 4, keys: [{ t: 0 }] }, clashRig, poseOf, clashParts, { ignore: [["Finger", "upper"]] });
  assert.ok("issues" in twice && twice.issues[0]!.reason.startsWith('ignore: ["Finger", "upper"] names Finger twice'), JSON.stringify(twice));
  const shape = sampleAnimation({ fps: 4, keys: [{ t: 0 }] }, clashRig, poseOf, clashParts, { ignore: [["Finger"]] as unknown as [string, string][] });
  assert.ok("issues" in shape && shape.issues[0]!.reason.startsWith("ignore is a list of pairs"), JSON.stringify(shape));
  // Without the crossing check there is nothing to leave out, and the reply says nothing of it.
  const unchecked = sampleAnimation({ fps: 4, keys: [{ t: 0 }] }, clashRig, poseOf, clashParts, { interference: false, ignore: [["Finger", "Body"]] });
  assert.ok(!("issues" in unchecked) && unchecked.ignored === undefined);
}
const constrained = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 30, set: { Finger: { reach: { at: [10,0,0], to: [-10,0,0] } } } }] }, rig, poseOf, parts);
if ("issues" in constrained) throw Error(JSON.stringify(constrained.issues));
assert.equal(constrained.keys[0]!.reached, false);
assert.ok(constrained.keys[0]!.distanceMm! > 0.05 && constrained.keys[0]!.clamped?.includes("Finger"));
const reach = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: { reach: { at: [10,0,0], to: [0,10,0] } } } }] }, rig, poseOf, parts);
if ("issues" in reach) throw Error(JSON.stringify(reach.issues));
assert.ok(reach.keys[0]!.reached && reach.keys[0]!.distanceMm! < 0.05);
// R1 (docs/plan-rig.md): a joint keyed in the frame stays, and Reach {from} stops the chain there.
// The figure is built here: a body hung from a fixed ground on a hinge, and a two-hinge leg under it.
{
  const hinge = (object: string, parent: string, x: number) => ({ object, parent, offset: [x, 0, 0] as [number, number, number], turn: [0, 0, 0] as [number, number, number], joint: { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 0, min: -170, max: 170 } });
  const figure: Assembly = { id: "fig", name: "Figure", members: [
    { object: "ground", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    hinge("body", "ground", 0),
    hinge("thigh", "body", 10),
    hinge("foot", "thigh", 10),
  ] };
  const figureParts: AnimationPart[] = [
    { object: "ground", name: "Ground" }, { object: "body", name: "Body" }, { object: "thigh", name: "Thigh" }, { object: "foot", name: "Foot" },
  ];
  const groundPose = (id: string) => id === "ground" ? IDENTITY_POSE : undefined;
  const hingeAngle = (assembly: Assembly, object: string) => {
    const joint = assembly.members.find((member) => member.object === object)?.joint;
    return joint?.kind === "hinge" ? joint.angle ?? 0 : Number.NaN;
  };
  const footDistance = (poses: Map<string, Affine>, to: [number, number, number]) => {
    const point = applyPose(poses.get("foot")!, [10, 0, 0]);
    return Math.hypot(point[0] - to[0], point[1] - to[1], point[2] - to[2]);
  };
  // [0, 20, 0] is within the two-link leg of the body held at 30°, and past the leg while the body stays at 0.
  const heldTarget: [number, number, number] = [0, 20, 0];
  const before = structuredClone(figure);
  const keyed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Body: 30, Foot: { reach: { at: [10, 0, 0], to: heldTarget } } } }] }, figure, groundPose, figureParts);
  if ("issues" in keyed) throw Error(JSON.stringify(keyed.issues));
  assert.equal(hingeAngle(keyed.frames[0]!.assembly, "body"), 30, "a keyed body stays at its key");
  assert.ok(footDistance(keyed.frames[0]!.poses, heldTarget) <= 0.05, `foot distance ${footDistance(keyed.frames[0]!.poses, heldTarget)}`);
  assert.deepEqual(figure, before, "sampling does not write the assembly it was given");
  const climbed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Foot: { reach: { at: [10, 0, 0], to: heldTarget } } } }] }, figure, groundPose, figureParts);
  if ("issues" in climbed) throw Error(JSON.stringify(climbed.issues));
  const climbedSolve = solvePose(figure, groundPose, "foot", [10, 0, 0], heldTarget);
  if ("reason" in climbedSolve) throw Error(climbedSolve.reason);
  assert.equal(hingeAngle(climbed.frames[0]!.assembly, "body"), hingeAngle(climbedSolve.assembly, "body"), "no key above the grab is today's climb");
  assert.notEqual(hingeAngle(climbed.frames[0]!.assembly, "body"), 0);
  // [0, 10, 0] is within the leg while the body stays at 0.
  const fromTarget: [number, number, number] = [0, 10, 0];
  const stopped = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Foot: { reach: { at: [10, 0, 0], to: fromTarget, from: "Body" } } } }] }, figure, groundPose, figureParts);
  if ("issues" in stopped) throw Error(JSON.stringify(stopped.issues));
  assert.equal(hingeAngle(stopped.frames[0]!.assembly, "body"), 0, "from naming the body leaves it still");
  assert.ok(footDistance(stopped.frames[0]!.poses, fromTarget) <= 0.05, `from distance ${footDistance(stopped.frames[0]!.poses, fromTarget)}`);
  const usedUp = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 8, set: { Foot: { reach: { at: [10, 0, 0], to: fromTarget, from: "Foot" } } } }] }, figure, groundPose, figureParts);
  assert.ok("issues" in usedUp && usedUp.issues.some((issue) => issue.line === undefined && issue.reason === "This part has no jointed chain to reach with."), JSON.stringify(usedUp));
  assert.deepEqual(figure, before, "an empty chain leaves the assembly that was passed in");
  const offChain = sampleAnimation({ fps: 4, keys: [{ t: 0, line: 12, set: { Foot: { reach: { at: [10, 0, 0], to: fromTarget, from: "Ground" } } } }] }, figure, groundPose, figureParts);
  assert.ok("issues" in offChain && offChain.issues.some((issue) => issue.line === 12 && issue.reason.includes("Reach stops at a part of this chain.")), JSON.stringify(offChain));
  assert.deepEqual(figure, before, "a from off the chain leaves the assembly that was passed in");
  // One reach, nothing keyed above the grab: the three-hinge chain of src/pose.test.ts.
  const link = hinge;
  const leg: Assembly = { id: "leg", name: "leg", members: [
    { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    link("hip", "body", 0), link("knee2", "hip", 10), link("ankle", "knee2", 10),
  ] };
  const legParts: AnimationPart[] = [
    { object: "body", name: "Body" }, { object: "hip", name: "Hip" }, { object: "knee2", name: "Knee" }, { object: "ankle", name: "Ankle" },
  ];
  const legPose = (id: string) => id === "body" ? IDENTITY_POSE : undefined;
  const legTarget: [number, number, number] = [17, 17, 0];
  const legSolve = solvePose(leg, legPose, "ankle", [10, 0, 0], legTarget);
  if ("reason" in legSolve) throw Error(legSolve.reason);
  const legSample = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Ankle: { reach: { at: [10, 0, 0], to: legTarget } } } }] }, leg, legPose, legParts);
  if ("issues" in legSample) throw Error(JSON.stringify(legSample.issues));
  for (const id of ["hip", "knee2", "ankle"]) assert.equal(hingeAngle(legSample.frames[0]!.assembly, id), hingeAngle(legSolve.assembly, id), id);
  console.log(`reach chain stops: keyed body ${hingeAngle(keyed.frames[0]!.assembly, "body")} foot ${footDistance(keyed.frames[0]!.poses, heldTarget)} mm; free body ${hingeAngle(climbed.frames[0]!.assembly, "body")}; from body ${hingeAngle(stopped.frames[0]!.assembly, "body")} foot ${footDistance(stopped.frames[0]!.poses, fromTarget)} mm`);
}
// A slide's keys are millimetres of travel: they interpolate, clamp to the joint, and rest like a hinge.
const slideRig: Assembly = { id: "press", name: "Press", members: [
  { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
  { object: "ram", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [1, 0, 0], travel: 4, min: 0, max: 20 } },
] };
const slideParts: AnimationPart[] = [{ object: "frame", name: "Frame" }, { object: "ram", name: "Ram" }];
const travelOf = (sampled: ReturnType<typeof sampleAnimation>, frame: number) => {
  if ("issues" in sampled) throw new Error(JSON.stringify(sampled.issues));
  const joint = sampled.frames[frame]!.assembly.members.find((row) => row.object === "ram")!.joint;
  if (joint?.kind !== "slide") throw new Error("ram is not a slide");
  return joint.travel ?? 0;
};
const slid = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Ram: 0 } }, { t: 1, set: { Ram: 10 } }] }, slideRig, poseOf, slideParts, { interference: false });
[0, 2.5, 5, 7.5, 10].forEach((want, frame) => assert.ok(Math.abs(travelOf(slid, frame) - want) < 1e-6, `frame ${frame} travel ${travelOf(slid, frame)} want ${want}`));
const late = sampleAnimation({ fps: 4, keys: [{ t: 1, set: { Ram: 12 } }] }, slideRig, poseOf, slideParts, { interference: false });
assert.ok(Math.abs(travelOf(late, 0) - 4) < 1e-6, "a track's first value is the slide's travel");
assert.ok(Math.abs(travelOf(late, 2) - 8) < 1e-6 && Math.abs(travelOf(late, 4) - 12) < 1e-6);
const limits = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Ram: "min" } }, { t: 0.5, set: { Ram: { fraction: 0.5 } } }, { t: 1, set: { Ram: "max" } }] }, slideRig, poseOf, slideParts, { interference: false });
assert.ok(Math.abs(travelOf(limits, 0) - 0) < 1e-6 && Math.abs(travelOf(limits, 2) - 10) < 1e-6 && Math.abs(travelOf(limits, 4) - 20) < 1e-6);
const rested = sampleAnimation({ fps: 4, keys: [{ t: 0, rest: true }] }, slideRig, poseOf, slideParts, { interference: false });
assert.ok(Math.abs(travelOf(rested, 0)) < 1e-6, "rest puts a slide at travel 0");
const over = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Ram: 30 } }] }, slideRig, poseOf, slideParts, { interference: false });
assert.ok("issues" in over && over.issues.some((issue) => issue.reason.includes("outside this slide's limits")), JSON.stringify(over));
const train: Assembly = { id: "rack", name: "Rack", members: [
  { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
  { object: "pin", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } },
  { object: "rack", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [1, 0, 0], travel: 0, min: -50, max: 50 } },
], couplings: [{ driver: "pin", driven: "rack", ratio: 0.1, kind: "ratio", names: ["Pinion", "Rack"], on: ["hinge", "slide"], rack: "driven" }] };
const rackParts: AnimationPart[] = [{ object: "frame", name: "Frame" }, { object: "pin", name: "Pinion" }, { object: "rack", name: "Rack" }];
const rackKey = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Rack: 5 } }] }, train, poseOf, rackParts, { interference: false });
assert.ok("issues" in rackKey && rackKey.issues.some((issue) => issue.reason.includes("A slide moves with its pinion: key the pinion's angle.")), JSON.stringify(rackKey));
const bothKeyed = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Pinion: 0, Rack: 5 } }, { t: 1, set: { Pinion: 10 } }] }, train, poseOf, rackParts, { interference: false });
assert.ok("issues" in bothKeyed && bothKeyed.issues.some((issue) => issue.reason.includes("A slide moves with its pinion: key the pinion's angle.")), JSON.stringify(bothKeyed));
const pinion = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Pinion: 0 } }, { t: 1, set: { Pinion: 10 } }] }, train, poseOf, rackParts, { interference: false });
if ("issues" in pinion) throw new Error(JSON.stringify(pinion.issues));
const rackTravel = pinion.frames.at(-1)!.assembly.members.find((row) => row.object === "rack")!.joint;
assert.ok(rackTravel?.kind === "slide" && Math.abs((rackTravel.travel ?? 0) - 1) < 1e-6, JSON.stringify(rackTravel));
// A slide that drives a coupling and is driven by none (a tappet that lifts its valve one to one) takes keys in mm and
// carries its train; the slide it drives keeps the refusal, and the sentence names what drives it, not a pinion.
{
  const valveRig: Assembly = { id: "valves", name: "Valves", members: [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "tappet", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0, min: 0, max: 8 } },
    { object: "valve", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0, min: 0, max: 8 } },
  ], couplings: [{ driver: "tappet", driven: "valve", ratio: 1, kind: "ratio", names: ["Tappet", "Valve"], on: ["slide", "slide"] }] };
  const valveParts: AnimationPart[] = [{ object: "block", name: "Block" }, { object: "tappet", name: "Tappet" }, { object: "valve", name: "Valve" }];
  const travelIn = (sampled: ReturnType<typeof sampleAnimation>, frame: number, id: string) => {
    if ("issues" in sampled) throw new Error(JSON.stringify(sampled.issues));
    const joint = sampled.frames[frame]!.assembly.members.find((row) => row.object === id)!.joint;
    return joint?.kind === "slide" ? joint.travel ?? 0 : NaN;
  };
  const lifted = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 1, set: { Tappet: 6 } }] }, valveRig, poseOf, valveParts, { interference: false });
  assert.ok(!("issues" in lifted), `a driving slide is keyed in mm: ${JSON.stringify("issues" in lifted ? lifted.issues : "")}`);
  assert.ok(Math.abs(travelIn(lifted, 2, "tappet") - 3) < 1e-6 && Math.abs(travelIn(lifted, 4, "tappet") - 6) < 1e-6, "the tappet's travel follows its keys");
  assert.ok(Math.abs(travelIn(lifted, 4, "valve") - 6) < 1e-6, "the valve it drives follows it one to one");
  const rested = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 5 } }, { t: 1, rest: true }] }, valveRig, poseOf, valveParts, { interference: false });
  assert.ok(Math.abs(travelIn(rested, 4, "tappet")) < 1e-6, "rest takes a driving slide back to 0");
  // A rest key in a script that never names the tappet or its valve holds them where they stand, as 7.9.0 did; a
  // tappet whose limits leave 0 out rests at its nearest limit instead of refusing the animation.
  const heldRig: Assembly = { ...structuredClone(valveRig), members: [
    ...structuredClone(valveRig.members).map((row) => row.joint?.kind === "slide" ? { ...row, joint: { ...row.joint, travel: 4, min: 2, max: 8 } } : row),
    { object: "arm", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } },
  ] };
  const heldParts: AnimationPart[] = [...valveParts, { object: "arm", name: "Arm" }];
  const others = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Arm: 30 } }, { t: 1, rest: true }] }, heldRig, poseOf, heldParts, { interference: false });
  assert.ok(!("issues" in others), `a rest key with the tappet unnamed is not refused: ${JSON.stringify("issues" in others ? others.issues : "")}`);
  assert.ok(Math.abs(travelIn(others, 4, "tappet") - 4) < 1e-6 && Math.abs(travelIn(others, 4, "valve") - 4) < 1e-6, "an unnamed tappet and its valve hold still at a rest key");
  const clamped = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 6 } }, { t: 1, rest: true }] }, heldRig, poseOf, heldParts, { interference: false });
  assert.ok(!("issues" in clamped), `rest clamps into the slide's limits: ${JSON.stringify("issues" in clamped ? clamped.issues : "")}`);
  assert.ok(Math.abs(travelIn(clamped, 4, "tappet") - 2) < 1e-6 && Math.abs(travelIn(clamped, 4, "valve") - 2) < 1e-6, "a keyed tappet rests at its lower limit, 2 mm, and its valve follows");
  // A slide that drives a hinge (degrees per mm), and a slide that drives another the other way (a negative ratio).
  const rockerRig: Assembly = { id: "rocker", name: "Rocker", members: [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "tappet", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0 } },
    { object: "rocker", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0 } },
    { object: "push", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [1, 0, 0], travel: 0 } },
  ], couplings: [
    { driver: "tappet", driven: "rocker", ratio: 5, kind: "ratio", names: ["Tappet", "Rocker"], on: ["slide", "hinge"] },
    { driver: "tappet", driven: "push", ratio: -0.5, kind: "ratio", names: ["Tappet", "Push"], on: ["slide", "slide"] },
  ] };
  const rockerParts: AnimationPart[] = [{ object: "block", name: "Block" }, { object: "tappet", name: "Tappet" }, { object: "rocker", name: "Rocker" }, { object: "push", name: "Push" }];
  const rocked = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Tappet: 0 } }, { t: 1, set: { Tappet: 4 } }] }, rockerRig, poseOf, rockerParts, { interference: false });
  if ("issues" in rocked) throw new Error(JSON.stringify(rocked.issues));
  const rockerJoint = rocked.frames[4]!.assembly.members.find((row) => row.object === "rocker")!.joint;
  assert.ok(rockerJoint?.kind === "hinge" && Math.abs((rockerJoint.angle ?? 0) - 20) < 1e-6, `a 4 mm key turns the rocker 20°: ${JSON.stringify(rockerJoint)}`);
  assert.ok(Math.abs(travelIn(rocked, 4, "push") + 2) < 1e-6 && Math.abs(travelIn(rocked, 2, "push") + 1) < 1e-6, "a ratio of -0.5 slides the push rod back half as far");
  // A chain: a cam hinge drives a slide that drives another. Keying the last names the head, the hinge.
  const chainRig: Assembly = { id: "chain", name: "Chain", members: [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "cam", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0 } },
    { object: "tappet", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0 } },
    { object: "valve", parent: "block", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0 } },
  ], couplings: [
    { driver: "cam", driven: "tappet", ratio: 0.1, kind: "ratio", names: ["Cam", "Tappet"], on: ["hinge", "slide"] },
    { driver: "tappet", driven: "valve", ratio: 1, kind: "ratio", names: ["Tappet", "Valve"], on: ["slide", "slide"] },
  ] };
  const chainKey = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Valve: 2 } }] }, chainRig, poseOf, [{ object: "block", name: "Block" }, { object: "cam", name: "Cam" }, { object: "tappet", name: "Tappet" }, { object: "valve", name: "Valve" }], { interference: false });
  assert.ok("issues" in chainKey && chainKey.issues.some((issue) => issue.reason === "Valve: A slide driven by a coupling moves with Tappet, which Cam drives: key Cam."), JSON.stringify(chainKey));
  const valveKey = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Valve: 2 } }] }, valveRig, poseOf, valveParts, { interference: false });
  assert.ok("issues" in valveKey && valveKey.issues.some((issue) => issue.reason === "Valve: A slide driven by a coupling moves with Tappet: key Tappet."), JSON.stringify(valveKey));
  const winchRig: Assembly = { id: "hoist", name: "Hoist", members: [
    { object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "drum", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [1, 0, 0], angle: 0 } },
    { object: "load", parent: "frame", offset: [0, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, 1], travel: 0 } },
  ], couplings: [{ driver: "drum", driven: "load", ratio: 2 * Math.PI * 5 / 360, kind: "winch", names: ["Drum", "Load"], on: ["hinge", "slide"], radius: 5, wind: "in" }] };
  const winchKey = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Load: 2 } }] }, winchRig, poseOf, [{ object: "frame", name: "Frame" }, { object: "drum", name: "Drum" }, { object: "load", name: "Load" }], { interference: false });
  assert.ok("issues" in winchKey && winchKey.issues.some((issue) => issue.reason === "Load: A slide driven by a coupling moves with Drum: key Drum."), JSON.stringify(winchKey));
}
console.log("pose animation: interpolation, holds, names, validation, slerp and reach ok");

// --- Where frames fall (6.8.0): frame k at exactly k / fps, from 0 to the first grid time at or after the end. The
// same cases as the recipe crate's `frame_times_are_the_hosts` (crates/lime-recipe/src/lib.rs), so the two agree.
{
  const { endsWhereItStarts, frameCount, frameTimes, frameTiming, MAX_FRAMES } = await import("./pose-anim.ts");
  assert.deepEqual(frameTimes(12, 0), [0], "end 0 is one frame");
  assert.deepEqual(frameTimes(4, 0.1), [0, 0.25], "an end off the grid is shown by the next frame");
  const whole = frameTimes(12, 3);
  assert.equal(whole.length, 37, "3 s at 12 fps: 36 intervals, 37 frames");
  whole.forEach((time, k) => assert.ok(Object.is(time, k / 12), `frame ${k} is exactly ${k}/12`));
  assert.equal(whole[36], 3);
  const off = frameTimes(12, 2.95);
  assert.equal(off.length, 37);
  assert.equal(off[36], 3);
  assert.equal(frameTimes(12, 35 / 12).length, 36, "35/12 s, however it rounds, ends on frame 35");
  assert.equal(frameTimes(30, 0.1 + 0.2).length, 10, "0.30000000000000004 s at 30 fps ends on frame 9");
  assert.equal(frameCount(30, 600), 18001);
  // The cap is on the frames themselves: 17999 intervals is the most.
  const capRig = rig, capKeys = (end: number) => ({ fps: 30, keys: [{ t: 0 }, { t: end }] });
  assert.ok("issues" in sampleAnimation(capKeys(600), capRig, poseOf, parts), "600 s at 30 fps is 18001 frames");
  assert.equal(frameCount(30, 17999 / 30), MAX_FRAMES);

  // A script that keys every 1/fps lands each key on a frame, and frameTiming has nothing to say.
  const everyFrame = sampleAnimation({ fps: 12, keys: Array.from({ length: 13 }, (_, k) => ({ t: k / 12, set: { Finger: k * 5 } })) }, rig, poseOf, parts);
  if ("issues" in everyFrame) throw Error(JSON.stringify(everyFrame.issues));
  assert.equal(everyFrame.frames.length, 13);
  everyFrame.frames.forEach((frame, k) => {
    assert.ok(Object.is(frame.time, k / 12));
    assert.ok(Math.abs((frame.assembly.members[1]!.joint as { angle: number }).angle - k * 5) < 1e-9, `frame ${k} shows key ${k}`);
  });
  assert.equal(frameTiming(everyFrame), null);
  // A key between frames is still solved at its own time, and frameTiming says so.
  const between = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: 0 } }, { t: 0.4, set: { Finger: { reach: { at: [10, 0, 0], to: [0, 10, 0] } } } }, { t: 1, set: { Finger: 0 } }] }, rig, poseOf, parts);
  if ("issues" in between) throw Error(JSON.stringify(between.issues));
  assert.deepEqual(between.frames.map((frame) => frame.time), [0, 0.25, 0.5, 0.75, 1]);
  assert.equal(between.keys[1]!.reached, true, "the key at 0.4 s reports its own target");
  assert.ok(frameTiming(between)?.startsWith("1 of 3 keys fall between frames: frames are at whole multiples of 1/4 s"), String(frameTiming(between)));

  // An end off the grid: 2.95 s at 12 fps ends on frame 36 at 3 s, which shows the last key's pose; the duration is 3 s.
  const offEnd = sampleAnimation({ fps: 12, keys: [{ t: 0, set: { Finger: 0 } }, { t: 2.95, set: { Finger: 59 } }] }, rig, poseOf, parts);
  if ("issues" in offEnd) throw Error(JSON.stringify(offEnd.issues));
  assert.equal(offEnd.frames.length, 37);
  assert.equal(offEnd.durationS, 3);
  assert.equal(offEnd.frames.at(-1)!.time, 3);
  assert.equal((offEnd.frames.at(-1)!.assembly.members[1]!.joint as { angle: number }).angle, 59, "the last frame is the last pose");
  assert.ok(Math.abs((offEnd.frames[35]!.assembly.members[1]!.joint as { angle: number }).angle - 59 * (35 / 12) / 2.95) < 1e-9);
  assert.equal(frameTiming(offEnd), null, "the last key is shown by the frame after it");
  // A hold off the grid ends the same way.
  const heldOff = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: 10 } }, { t: 0.5, hold: 0.3, set: { Finger: 20 } }] }, rig, poseOf, parts);
  if ("issues" in heldOff) throw Error(JSON.stringify(heldOff.issues));
  assert.deepEqual(heldOff.frames.map((frame) => frame.time), [0, 0.25, 0.5, 0.75, 1]);
  assert.equal(heldOff.durationS, 1);
  // One key at 0: one frame, no duration.
  const single = sampleAnimation({ fps: 12, keys: [{ t: 0 }] }, rig, poseOf, parts);
  if ("issues" in single) throw Error(JSON.stringify(single.issues));
  assert.equal(single.frames.length, 1);
  assert.equal(single.durationS, 0);
  assert.equal(endsWhereItStarts(single.frames), false);

  // A whole turn ends where it starts: a looping GIF leaves that last frame out. Half a turn, or a colour that changed, does not.
  const turn = (angle: number, colors?: Record<string, string>) => {
    const out = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Body: 0 } }, { t: 1, set: { Body: angle }, ...(colors ? { colors } : {}) }] }, { ...rig, members: [{ ...rig.members[0]!, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } }, ...rig.members.slice(1)] }, poseOf, parts);
    if ("issues" in out) throw Error(JSON.stringify(out.issues));
    return out;
  };
  assert.equal(endsWhereItStarts(turn(360).frames), true);
  assert.equal(endsWhereItStarts(turn(-720).frames), true);
  assert.equal(endsWhereItStarts(turn(180).frames), false);
  assert.equal(endsWhereItStarts(turn(360, { Body: "#ff0000" }).frames), false);
  console.log("frame times on the 1/fps grid: ok");
}

// --- animationStale: what stops a built animation from playing. A part stored again is the same part.
{
  const { animationStale } = await import("./pose-anim.ts");
  const hinge = { kind: "hinge" as const, pivot: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: 0 };
  const built = { id: "a", name: "Train", members: [{ object: "frame", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "wheel", parent: "frame", offset: [36, 0, 0], turn: [0, 0, 0], joint: hinge }] } as unknown as import("./assembly.ts").Assembly;
  const at = (x: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [x, 0, 0] }) as unknown as import("./model-space.ts").Affine;
  const points = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const was = new Map([["frame", { name: "Frame", pose: undefined, points }], ["wheel", { name: "Wheel", pose: at(36), points }]]);
  const same = (got: string | null, want: string | null, name: string) => { if (got !== want) throw new Error(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  same(animationStale(built, structuredClone(built), was, was), null, "nothing changed");
  // The same parts as new records: a copied pose and copied points, as a mirror from an MCP session leaves them.
  const again = new Map([["frame", { name: "Frame", pose: undefined, points: new Float32Array(points) }], ["wheel", { name: "Wheel", pose: at(36), points: new Float32Array(points) }]]);
  same(animationStale(built, structuredClone(built), was, again), null, "a part stored again is the same part");
  same(animationStale(built, structuredClone(built), was, new Map([...again, ["wheel", { name: "Wheel", pose: at(37), points }]])), "Wheel moved", "a moved part is named");
  same(animationStale(built, structuredClone(built), was, new Map([...again, ["wheel", { name: "Wheel", pose: at(36), points: new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0]) }]])), "Wheel's shape changed", "a changed shape is named");
  same(animationStale(built, structuredClone(built), was, new Map([...again, ["wheel", undefined]])), "Wheel was removed", "a removed part is named");
  const turned = structuredClone(built);
  (turned.members[1]!.joint as { angle: number }).angle = 20;
  same(animationStale(built, turned, was, again), "The assembly's joints changed", "a turned hinge");
  same(animationStale(built, { ...structuredClone(built), members: [built.members[0]!] }, was, again), "The assembly's parts changed", "a member that left");
  same(animationStale(built, undefined, was, again), "The assembly was removed", "no assembly");
  console.log("animationStale: ok");
}

// --- Progress, and the window's ways of sampling: each frame is told as it is ready, and every way answers the same.
{
  const { sampleAnimationSteps } = await import("./pose-anim.ts");
  const { sampleAnimationInBackground, sampleAnimationSliced, CANCELLED } = await import("./pose-anim-sample.ts");
  const spec: PoseAnimation = { fps: 10, colors: { "Finger*": "#e07040" }, keys: [{ t: 0, rest: true }, { t: 0.55, line: 4, set: { Finger: { reach: { at: [10, 0, 0], to: [0, 10, 0] } } } }, { t: 2, set: { Finger: 30 } }] };
  const heard: [number, number][] = [];
  const plain = sampleAnimation(spec, clashRig, poseOf, clashParts);
  const told = sampleAnimation(spec, clashRig, poseOf, clashParts, { onProgress: (frame, count) => heard.push([frame, count]) });
  if ("issues" in told || "issues" in plain) throw Error("the progress animation was refused");
  assert.equal(told.frames.length, 21);
  // 0 of 21 once the keys are read, then 1 … 21: one call per frame, in order, never past the count.
  assert.deepEqual(heard, Array.from({ length: 22 }, (_, frame) => [frame, 21]));
  assert.deepEqual(told, plain, "a progress callback changes nothing in the answer");
  assert.ok(told.warnings.length > 0 && told.interferenceChecked, "the crossing check ran in the frames progress counts");
  // A refused animation says nothing of frames.
  const refusedHeard: number[] = [];
  const refused = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { missing: 1 } }] }, rig, poseOf, parts, { onProgress: (frame) => refusedHeard.push(frame) });
  assert.ok("issues" in refused && refusedHeard.length === 0);
  // The steps run to the end are sampleAnimation.
  const steps = sampleAnimationSteps(spec, clashRig, poseOf, clashParts);
  let step = steps.next();
  while (!step.done) step = steps.next();
  assert.deepEqual(step.value, plain);
  // The window's thread in slices, and the background call where no Worker exists (node): the same answer.
  const slicedHeard: number[] = [];
  const sliced = await sampleAnimationSliced(spec, clashRig, poseOf, clashParts, { onProgress: (frame) => slicedHeard.push(frame) });
  assert.deepEqual(sliced, plain);
  assert.deepEqual(slicedHeard, Array.from({ length: 22 }, (_, frame) => frame));
  assert.deepEqual(await sampleAnimationInBackground(spec, clashRig, poseOf, clashParts), plain);
  // The window's ways pass ignore on as the server does: the same pairs left out, the same refusal.
  const fit = sampleAnimation(spec, clashRig, poseOf, clashParts, { ignore: [["Body", "Finger"]] });
  assert.ok(!("issues" in fit) && fit.ignored && fit.warnings.length < plain.warnings.length);
  assert.deepEqual(await sampleAnimationSliced(spec, clashRig, poseOf, clashParts, { ignore: [["Body", "Finger"]] }), fit);
  assert.deepEqual(await sampleAnimationInBackground(spec, clashRig, poseOf, clashParts, { ignore: [["Body", "Finger"]] }), fit);
  assert.ok("issues" in await sampleAnimationSliced(spec, clashRig, poseOf, clashParts, { ignore: [["Body", "Pin"]] }));
  // What a worker sends back crosses by structured clone: the Maps, the frames' assemblies and the warnings intact.
  const crossed = structuredClone(plain);
  assert.deepEqual(crossed, plain);
  assert.ok(crossed.frames[3]!.poses instanceof Map && crossed.frames[3]!.colors.get("upper") === "#e07040");
  // The frames' shared assemblies stay shared: a clone keeps one object where the sampler kept one.
  const shared = plain.frames.findIndex((frame, at) => at > 0 && frame.assembly === plain.frames[at - 1]!.assembly);
  if (shared > 0) assert.equal(crossed.frames[shared]!.assembly, crossed.frames[shared - 1]!.assembly);
  // A cancel stops between frames, and says so.
  const abort = new AbortController();
  await assert.rejects(sampleAnimationSliced(spec, clashRig, poseOf, clashParts, { signal: abort.signal, onProgress: (frame) => { if (frame === 3) abort.abort(); } }), new RegExp(CANCELLED));
  console.log("sampleAnimation progress, slices and clone equality: ok");
}

// --- Parts that come in one by one (docs/plan-build-wins.md, W5): apart needs no joint and moves that member only; hide
// takes a member out of the picture, the framing and the crossing check until show brings it back.
{
  const box = (at: number) => cube.map((v, i) => (i % 3 === 0 ? v + at : v));
  const pair: Assembly = { id: "pair", name: "Pair", members: [
    { object: "base", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "lid", parent: "base", offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "knob", parent: "lid", offset: [0, 0, 0], turn: [0, 0, 0] },
  ] };
  const pairParts: AnimationPart[] = [{ object: "base", name: "Base", positions: cube }, { object: "lid", name: "Lid", positions: box(100) }, { object: "knob", name: "Knob", positions: box(200) }];
  const place = (r: ReturnType<typeof sampleAnimation>, k: number, id: string) => { assert.ok("frames" in r, JSON.stringify(r)); return [...r.frames[k]!.poses.get(id)!.t]; };
  const come = sampleAnimation({ fps: 4, keys: [{ t: 0, hide: ["Lid", "Knob"] }, { t: 0.5, show: ["Lid"], apart: { Lid: [0, 0, 40] } }, { t: 1, apart: { Lid: [0, 0, 0] } }] }, pair, poseOf, pairParts);
  assert.ok("frames" in come, JSON.stringify(come));
  assert.deepEqual(come.frames.map((frame) => [...(frame.hidden ?? [])]), [["lid", "knob"], ["lid", "knob"], ["knob"], ["knob"], ["knob"]]);
  assert.deepEqual([2, 3, 4].map((k) => place(come, k, "lid")), [[0, 0, 40], [0, 0, 20], [0, 0, 0]]);
  assert.deepEqual(place(come, 2, "knob"), [0, 0, 0], "what sits on it stays where it is");
  assert.equal(come.bounds!.max[0], Math.max(...cube.filter((_, i) => i % 3 === 0)) + 100, "a part that never shows does not widen the picture");
  const only = sampleAnimation({ fps: 4, keys: [{ t: 0, hide: ["*"], show: ["Lid"] }] }, pair, poseOf, pairParts);
  assert.ok("frames" in only && [...only.frames[0]!.hidden!].join() === "base,knob", "show has the last word in a key");
  // A joint key beside it works as ever, and a first apart key later than 0 starts from home.
  const both = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: 0 } }, { t: 1, set: { Finger: 40 }, apart: { "Finger-2": [8, 0, 0] } }] }, rig, poseOf, parts);
  const alone = sampleAnimation({ fps: 4, keys: [{ t: 0, set: { Finger: 0 } }, { t: 1, set: { Finger: 40 } }] }, rig, poseOf, parts);
  for (let k = 0; k < 5; k++) assert.deepEqual(place(both, k, "tip"), place(alone, k, "tip").map((v, i) => (i === 0 ? v + 2 * k : v)));
  // Two parts in one place cross; hidden, or apart, they do not.
  const same: AnimationPart[] = [{ object: "base", name: "Base", positions: cube }, { object: "lid", name: "Lid", positions: cube }, { object: "knob", name: "Knob", positions: box(200) }];
  const crossings = (keys: PoseAnimation["keys"]) => { const r = sampleAnimation({ fps: 4, keys }, { ...pair, members: pair.members.map((row) => (row.object === "lid" ? { ...row, offset: [1, 1, 1] } : row)) }, poseOf, same); assert.ok("frames" in r, JSON.stringify(r)); return r.warnings.length; };
  assert.equal(crossings([{ t: 0 }, { t: 1 }]), 1);
  assert.equal(crossings([{ t: 0, hide: ["Lid"] }, { t: 1 }]), 0);
  assert.equal(crossings([{ t: 0, apart: { Lid: [0, 0, 500] } }, { t: 1 }]), 0);
  // On its way in a part flies through others: only where it stands is it checked, and the result says how many flew. A
  // part for show is in nobody's way.
  const beside = { ...pair, members: pair.members.map((row) => (row.object === "lid" ? { ...row, offset: [100, 1, 1] as [number, number, number] } : row)) };
  const flight = sampleAnimation({ fps: 8, keys: [{ t: 0, apart: { Lid: [-200, 0, 0] } }, { t: 1, apart: { Lid: [0, 0, 0] } }, { t: 1.5 }] }, beside, poseOf, same);
  assert.ok("frames" in flight && flight.warnings.length === 0 && flight.apartLeftOut === 1, JSON.stringify("frames" in flight ? flight.warnings : flight));
  const lands = sampleAnimation({ fps: 8, keys: [{ t: 0, apart: { Lid: [-200, 0, 0] } }, { t: 1, apart: { Lid: [0, 0, 0] } }, { t: 1.5 }] }, { ...pair, members: pair.members.map((row) => (row.object === "lid" ? { ...row, offset: [1, 1, 1] as [number, number, number] } : row)) }, poseOf, same);
  assert.ok("frames" in lands && lands.warnings.length === 1, "a part that lands in another is still said");
  const show = sampleAnimation({ fps: 4, keys: [{ t: 0 }, { t: 1 }] }, { ...pair, members: pair.members.map((row) => (row.object === "lid" ? { ...row, offset: [1, 1, 1] as [number, number, number] } : row)) }, poseOf, same.map((part) => (part.object === "lid" ? { ...part, show: true as const } : part)));
  assert.ok("frames" in show && show.warnings.length === 0 && show.apartLeftOut === undefined);
  // Refused: a name nobody has, a move that is not three numbers, lists that are none.
  for (const [key, says] of [[{ apart: { Nobody: [0, 0, 1] } }, "No member matches Nobody."], [{ apart: { Lid: [0, 1] } }, "Lid: apart takes three finite numbers, in mm."], [{ hide: ["Nobody"] }, "No member matches Nobody."], [{ show: "Lid" }, "hide and show are lists of member names."], [{ apart: ["Lid"] }, "apart maps member names to three numbers, in mm."]] as const) {
    const r = sampleAnimation({ fps: 4, keys: [{ t: 0, ...(key as object) }] }, pair, poseOf, pairParts);
    assert.ok("issues" in r && r.issues[0]!.reason === says, JSON.stringify(r));
  }
  console.log("apart, hide and show: ok");
  // A film sets its parts at every picture: one missing name is said once, with how many keys have it (the bloodwork findings, 1).
  const film = sampleAnimation({ fps: 8, keys: Array.from({ length: 200 }, (_, i) => ({ t: 1 + i / 8, line: 7, hide: i % 2 ? ["Nobody", "Leg 1"] : ["Nobody"], apart: { Lid: [0, i] } })) as never }, pair, poseOf, pairParts);
  assert.deepEqual("issues" in film && film.issues, [
    { line: 7, reason: "Lid: apart takes three finite numbers, in mm. On 200 keys, the first at 1 s.", keys: 200 },
    { line: 7, reason: "No member matches Nobody. On 200 keys, the first at 1 s.", keys: 200 },
    { line: 7, reason: "No member matches Leg 1. On 100 keys, the first at 1.125 s.", keys: 100 },
  ]);
  const rows = gatherIssues([{ reason: "Arm 1: 95.5 is past 90.", t: 2 }, { reason: "Arm 1: 97 is past 90.", t: 1 }, { reason: "Arm 2: 95.5 is past 90.", t: 1 }, { reason: "No member matches Leg 1." }, { reason: "No member matches Leg 2." }]);
  assert.deepEqual(rows, [{ reason: "Arm 1: 95.5 is past 90. On 2 keys, the first at 1 s.", keys: 2 }, { reason: "Arm 2: 95.5 is past 90." }, { reason: "No member matches Leg 1." }, { reason: "No member matches Leg 2." }], "numbers differ, parts do not");
  assert.equal(issuesText([{ line: 3, reason: "A." }, { reason: "B." }]), "line 3: A.; B.");
}
// A key's colours and background are a cut, or with `fade` run there from the last key's as an angle does (recipe API 1.32).
{
  const frames = (keys: PoseAnimation["keys"], more: Partial<PoseAnimation> = {}, own: AnimationPart[] = parts) => {
    const r = sampleAnimation({ fps: 4, ...more, keys }, rig, poseOf, own);
    if ("issues" in r) throw Error(JSON.stringify(r.issues));
    return r.frames;
  };
  const colours = (list: ReturnType<typeof frames>, id = "tip") => list.map((frame) => frame.colors.get(id));
  const night = { t: 1, colors: { "Finger-2": "#FFFFFF" } };
  assert.deepEqual(colours(frames([{ t: 0, colors: { "Finger-2": "#000000" } }, night])), ["#000000", "#000000", "#000000", "#000000", "#ffffff"], "a cut");
  const faded = frames([{ t: 0, colors: { "Finger-2": "#000000" } }, { ...night, fade: true }]);
  assert.deepEqual(colours(faded), ["#000000", "#404040", "#808080", "#bfbfbf", "#ffffff"], "half way at half time");
  assert.deepEqual(colours(faded, "upper"), [undefined, undefined, undefined, undefined, undefined], "another member is left alone");
  assert.ok(faded.every((frame) => !("background" in frame)));
  // As an angle: with the key's ease, held through a hold, from the last key that set it, not the last key.
  assert.equal(colours(frames([{ t: 0, colors: { "Finger-2": "#000000" } }, { ...night, fade: true, ease: "inOut" }]))[1], "#282828");
  assert.deepEqual(colours(frames([{ t: 0, hold: 0.5, colors: { "Finger-2": "#000000" } }, { ...night, fade: true }])), ["#000000", "#000000", "#000000", "#808080", "#ffffff"]);
  assert.deepEqual(colours(frames([{ t: 0, colors: { "Finger-2": "#000000" } }, { t: 0.5, set: { Finger: 10 } }, { ...night, fade: true }])), colours(faded));
  // After a fade, a cut; and a member that fades and one that cuts at the same time, by two keys.
  assert.deepEqual(colours(frames([{ t: 0, colors: { "Finger-2": "#000000" } }, { ...night, t: 0.5, fade: true }, { t: 1, colors: { "Finger-2": "#ff0000" } }])), ["#000000", "#808080", "#ffffff", "#ffffff", "#ff0000"]);
  const both = frames([{ t: 0, colors: { "*": "#000000" } }, { ...night, fade: true }, { t: 1, colors: { Finger: "#ffffff" } }]);
  assert.deepEqual([colours(both)[2], colours(both, "upper")[2], colours(both, "upper")[4]], ["#808080", "#000000", "#ffffff"]);
  // With no colour before it: the script's palette, else the part's own colour, else the palette's by its place.
  assert.equal(colours(frames([{ t: 0 }, { ...night, fade: true }], { colors: { "Finger*": "#000000" } }))[2], "#808080");
  assert.deepEqual(colours(frames([{ t: 0 }, { ...night, fade: true }], {}, parts.map((part) => (part.object === "tip" ? { ...part, colour: "#000000" } : part)))).slice(0, 3), ["#000000", "#404040", "#808080"]);
  assert.equal(colours(frames([{ t: 0 }, { ...night, fade: true }]))[0], "#59a14f", "the third part of the palette");

  // The background the same way. Without one at a key no frame carries it: the script's is every frame's.
  const behind = (keys: PoseAnimation["keys"], more: Partial<PoseAnimation> = {}) => frames(keys, more).map((frame) => frame.background);
  assert.deepEqual(behind([{ t: 0 }, { t: 1 }], { background: "#112233" }), Array(5).fill(undefined));
  assert.deepEqual(behind([{ t: 0 }, { t: 0.5, background: "#0B1030" }, { t: 1 }]), [undefined, undefined, "#0b1030", "#0b1030", "#0b1030"]);
  assert.deepEqual(behind([{ t: 0 }, { t: 1, background: "#ffffff", fade: true }], { background: "#000000" }), ["#000000", "#404040", "#808080", "#bfbfbf", "#ffffff"]);
  assert.deepEqual(behind([{ t: 0, background: "#000000" }, { t: 1, background: "#ffffff", fade: true }]), ["#000000", "#404040", "#808080", "#bfbfbf", "#ffffff"]);
  // A loop's last frame is left out only when it is on the first one's background too.
  const { endsWhereItStarts } = await import("./pose-anim.ts");
  assert.equal(endsWhereItStarts(frames([{ t: 0, background: "#000000" }, { t: 1, background: "#ffffff" }])), false);
  assert.equal(endsWhereItStarts(frames([{ t: 0, background: "#000000" }, { t: 0.5, background: "#ffffff" }, { t: 1, background: "#000000", fade: true }])), true);
  // Refused, with the key's line: a background that is no colour, or that has none to fade from.
  for (const [key, says] of [[{ background: "red" }, "A background is a colour written #rrggbb, such as #e07040."], [{ background: "#ffffff", fade: true }, "This background has none to fade from: give the animation one, or an earlier key."], [{ fade: 1 }, "fade is true or false."]] as const) {
    const r = sampleAnimation({ fps: 4, keys: [{ t: 0 }, { t: 1, line: 7, ...(key as object) }] }, rig, poseOf, parts);
    assert.ok("issues" in r && r.issues.length === 1 && r.issues[0]!.reason === says && r.issues[0]!.line === 7, JSON.stringify(r));
  }
  // Another frame rate shows the same film: the frames both have are the same.
  const twice = frames([{ t: 0, colors: { "Finger-2": "#000000" }, background: "#102030" }, { ...night, background: "#ffe0c0", fade: true }], { fps: 8 });
  assert.deepEqual(twice.filter((_, i) => i % 2 === 0).map((frame) => [frame.colors.get("tip"), frame.background]), frames([{ t: 0, colors: { "Finger-2": "#000000" }, background: "#102030" }, { ...night, background: "#ffe0c0", fade: true }]).map((frame) => [frame.colors.get("tip"), frame.background]));
  console.log("fade and background: ok");
}
