/**
 * Face extrude and face move, on the client: the ops as sent, their history labels, a `.lime` round trip,
 * a stored face matching a fresh index, and the sentence when there is no edit panel yet.
 */
import { editRefusal } from "./model-edit.ts";
import { isProbed, probeNote } from "./model-feasibility.ts";
import { deleteFacesOp, draftOp, faceExtrudeOp, faceLoopsRequest, moveEdgesOp, moveFacesOp, moveFeatureOp, shellOp, turnFaceOp } from "./model-request.ts";
import { type Affine } from "./model-space.ts";
import { toSolidOp } from "./model-solid-op.ts";
import { loadedTree, readSavedTree, savedTree } from "./model-tree-file.ts";
import { childWithOp, newTree, opLabel, withChild, type FaceRef, type ModelOp, type Vec3 } from "./model-tree.ts";
import { eulerOrient } from "./mesh-place.ts";

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const left = JSON.stringify(got);
  const right = JSON.stringify(want);
  if (left === right) return;
  failed += 1;
  console.error(`FAIL ${name}\n  got  ${left}\n  want ${right}`);
}

const face: FaceRef = { index: 5, mid: [10, 10, 10], areaMm2: 400 };
const pull = moveFacesOp([{ face: 5, distance: 5 }]);
const push = moveFacesOp([{ face: 3, distance: -3 }]);
const two = moveFacesOp([{ face: 1, distance: 1.5 }, { face: 2, distance: 1.5 }]);
const mixed = moveFacesOp([{ face: 1, distance: 2 }, { face: 4, distance: -1 }]);
const prism = faceExtrudeOp(2, 8);
const drafted = faceExtrudeOp(face, 5, { draftDeg: 4, upTo: 1 });

eq("a pull sends the face and the distance", pull, { kind: "moveFaces", faces: [{ face: 5, distance: 5 }] });
eq("a face extrude sends no draft or stop it was not given", prism, { kind: "faceExtrude", face: 2, distance: 8 });
eq("a draft and a stop face are sent when set", drafted, { kind: "faceExtrude", face, distance: 5, draftDeg: 4, upTo: 1 });
eq("a draft of 0 is not sent", "draftDeg" in faceExtrudeOp(2, 5, { draftDeg: 0 }), false);
eq("face loops names the face", faceLoopsRequest("k", 0, 5), { call: "faceLoops", key: "k", node: 0, face: 5 });

eq("labels", [opLabel(pull), opLabel(push), opLabel(two), opLabel(mixed), opLabel(prism), opLabel(faceExtrudeOp(1, -3)), opLabel(drafted)], [
  "Pull face 5 mm",
  "Push face 3 mm",
  "Move 2 faces 1.5 mm",
  "Move 2 faces",
  "Extrude face 8 mm",
  "Cut face 3 mm",
  "Extrude face 5 mm, draft 4°, up to a face",
]);

const fp = (volumeMm3: number) => ({ volumeMm3, faces: 6, edges: 12 });
const root = { kind: "primitive" as const, solid: { primitive: "box" as const, origin: [0, 0, 0] as Vec3, size: [20, 20, 10] as Vec3, radius: 0, height: 0, turn: [0, 0, 0] as Vec3 } };
const stored: ModelOp[] = [
  { kind: "moveFaces", faces: [{ face, distance: 5 }] },
  { kind: "faceExtrude", face, distance: 8 },
  shellOp(1, [4]),
  // --- DE2a: an edge move, as the engine stores it.
  { kind: "moveEdges", edges: [{ index: 5, mid: [20, 10, 10], lengthMm: 20 }], offset: [0, 0, -3] },
  // --- DE2d: the same edge tilted, about the end it keeps.
  { kind: "moveEdges", edges: [{ index: 5, mid: [20, 10, 10], lengthMm: 20 }], offset: [0, 0, -3], stay: [20, 0, 10] },
  // --- DE4: a pocket taken off, every face that went named.
  { kind: "deleteFaces", faces: [{ index: 6, mid: [20, 15, 12], areaMm2: 280 }, { index: 7, mid: [10, 15, 16], areaMm2: 112 }] },
  // --- DE3: a turned face, and a hole that went elsewhere.
  { kind: "turnFace", face: { index: 1, mid: [20, 15, 20], areaMm2: 1200 }, point: [20, 0, 20], axis: [1, 0, 0], deg: 7.5 },
  { kind: "moveFeature", face: { index: 6, mid: [14, 12, 10], areaMm2: 500 }, offset: [3, 4, 0], what: "hole" },
];
let tree = newTree("k", root, "Box", fp(4000));
stored.forEach((op, i) => (tree = withChild(tree, i, { id: i + 1, op, label: opLabel(op), fingerprint: fp(1000 + i) })));
const json = JSON.parse(JSON.stringify({ ...savedTree(tree, 3, () => undefined), rootPrimitive: root.solid }));
const read = readSavedTree(json);
eq("a saved tree reads the face ops and an older shell", read?.nodes.map((node) => node.op), [null, ...stored]);
const loaded = read && loadedTree(read, "k2", root, "Box", null, () => undefined);
eq("and opens with each step labelled", loaded && [1, 2, 3, 4, 5, 6, 7, 8].map((id) => loaded.nodes.get(id)?.label), stored.map(opLabel));

const shellOnly = JSON.parse(JSON.stringify({
  ...savedTree(withChild(newTree("s", root, "Box", fp(1)), 0, { id: 1, op: shellOp(2), label: "Shell 2, closed", fingerprint: fp(1) }), 1, () => undefined),
  rootPrimitive: root.solid,
}));
eq("an older shell file still opens", readSavedTree(shellOnly)?.nodes.map((node) => node.op), [null, shellOp(2)]);

eq("a fresh index finds the stored face", childWithOp(tree, 0, moveFacesOp([{ face: 5, distance: 5 }])), 1);
eq("a different distance does not", childWithOp(tree, 0, moveFacesOp([{ face: 5, distance: 4 }])), null);
eq("a fresh extrude index finds the stored face", childWithOp(tree, 1, faceExtrudeOp(5, 8)), 2);

eq("a fresh edge index finds the stored edge move, and another offset does not", [childWithOp(tree, 3, moveEdgesOp([5], [0, 0, -3])), childWithOp(tree, 3, moveEdgesOp([5], [0, 0, -4]))], [4, null]);
eq("a tilt is another step than a move, and than a tilt about the other end", [[20, 0, 10], [20, 20, 10]].map((stay) => childWithOp(withChild(tree, 3, { id: 9, op: moveEdgesOp([5], [0, 0, 7], false, [20, 0, 10]), label: "", fingerprint: fp(1) }), 3, moveEdgesOp([5], [0, 0, 7], false, stay as Vec3))), [9, null]);
eq("a delete says how many went", [opLabel(deleteFacesOp([6])), opLabel(deleteFacesOp([6, 7, 8]))], ["Delete face", "Delete 3 faces"]);
eq("a fresh pick of the same faces finds the stored delete", [childWithOp(tree, 5, deleteFacesOp([6, 7])), childWithOp(tree, 5, deleteFacesOp([6]))], [6, null]);
eq("a delete keeps its faces through a pose, and has nothing to edit", [toSolidOp(deleteFacesOp([6]), { m: eulerOrient(0, 0, 90), t: [10, 0, 0] }), editRefusal(tree, 6)], [deleteFacesOp([6]), "A delete has nothing to set. Delete this step to have the faces back."]);
eq("a turn and a move say what and how far", [opLabel(turnFaceOp(1, [0, 0, 20], [1, 0, 0], -12.5)), opLabel(stored[7]!), opLabel(moveFeatureOp(6, [3, 4, 0]))], ["Turn face 12.5°", "Move hole 5 mm", "Move feature 5 mm"]);
eq("a fresh pick of the same face finds them", [childWithOp(tree, 6, turnFaceOp(1, [20, 0, 20], [1, 0, 0], 7.5)), childWithOp(tree, 7, moveFeatureOp(6, [3, 4, 0])), childWithOp(tree, 7, moveFeatureOp(6, [3, 5, 0]))], [7, 8, null]);
eq(
  "their line and their offset turn into the solid's own frame",
  JSON.parse(JSON.stringify([turnFaceOp(1, [10, 5, 0], [0, 1, 0], 9), moveFeatureOp(6, [0, 5, 0])].map((op) => toSolidOp(op, { m: eulerOrient(0, 0, 90), t: [10, 0, 0] })), (_, value) => (typeof value === "number" ? Math.round(value * 1e9) / 1e9 + 0 : value))),
  [turnFaceOp(1, [5, 0, 0], [1, 0, 0], 9), moveFeatureOp(6, [5, 0, 0])],
);
eq("both can be edited", [editRefusal(tree, 7), editRefusal(tree, 8)], [null, null]);
eq("a tilt says so", opLabel(moveEdgesOp([5], [0, 0, 3], false, [0, 0, 0])), "Tilt edge 3 mm");
eq("a file's tilt of two edges, or about no point, is not read", [[[5, 9], [0, 0, 0]], [[5], [0, 0]]].map(([edges, stay]) => {
  const bad = structuredClone(json) as { nodes: { op: unknown }[] };
  bad.nodes.at(-1)!.op = { kind: "moveEdges", edges, offset: [0, 0, 1], stay };
  return readSavedTree(bad)?.nodes.some((node) => node.op?.kind === "moveEdges" && !!node.op.stay) ?? false;
}), [false, false]);
eq("an edge move names how far", [opLabel(moveEdgesOp([5], [3, 0, 4])), opLabel(moveEdgesOp([5, 9], [0, 0, 1.5]))], ["Move edge 5 mm", "Move 2 edges 1.5 mm"]);
eq("a face move settles only when asked", [moveFacesOp([{ face: 5, distance: 2 }]), moveFacesOp([{ face: 5, distance: 2 }], true)], [{ kind: "moveFaces", faces: [{ face: 5, distance: 2 }] }, { kind: "moveFaces", faces: [{ face: 5, distance: 2 }], settle: true }]);
eq("settle is sent only when asked", [moveEdgesOp([5], [0, 0, 1]), moveEdgesOp([5], [0, 0, 1], true)], [{ kind: "moveEdges", edges: [5], offset: [0, 0, 1] }, { kind: "moveEdges", edges: [5], offset: [0, 0, 1], settle: true }]);

const pose: Affine = { m: eulerOrient(0, 0, 90), t: [10, 0, 0] };
eq("an edge's offset turns with the part and does not move with it", (toSolidOp(moveEdgesOp([5], [0, 5, 3]), pose) as { offset: Vec3 }).offset.map((value) => Math.round(value * 1e6) / 1e6 + 0), [5, 0, 3]);
eq("the end a tilt keeps is a place, and moves with the part", (toSolidOp(moveEdgesOp([5], [0, 5, 3], false, [10, 7, 2]), pose) as { stay: Vec3 }).stay.map((value) => Math.round(value * 1e6) / 1e6 + 0), [7, 0, 2]);
eq("a face move has no point to take through the pose", toSolidOp(pull, pose), pull);
eq("a face extrude keeps its index", toSolidOp(prism, pose), prism);

eq("the new tools are checked by the kernel", ["faceExtrude", "moveFaces", "draft"].map(isProbed), [true, true, true]);
const tilted = draftOp([5], 3);
eq("a draft keeps its index through a pose", toSolidOp(tilted, pose), tilted);
eq("a draft names its wall and its angle", opLabel(tilted), "Draft 1 wall 3°");
eq("four drafted walls name the count", opLabel(draftOp([2, 3, 4, 5], -3, { pull: [0, 0, -1] })), "Draft 4 walls -3°");
eq(
  "a refusal reads as it came",
  probeNote("moveFaces", { phase: "done", ok: false, error: "This face cannot move with its neighbours here. Push or pull adds material instead: hold Alt." })?.text,
  "This face cannot move with its neighbours here. Push or pull adds material instead: hold Alt.",
);
for (const id of [1, 2]) eq(`step ${id} opens Push/Pull`, loaded && editRefusal(loaded, id), null);
eq("a shell step can be edited", loaded && editRefusal(loaded, 3), null);

if (failed) {
  console.error(`model-face: ${failed} failed`);
  throw new Error(`model-face: ${failed} failed`);
}
console.log("model-face: face extrude and move faces ok");
