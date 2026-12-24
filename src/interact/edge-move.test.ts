/** DE2b and DE2d: an edge read off a mesh, the pointer as two numbers across it, snaps, the ghost, and the words. */
import type { Vec3 } from "../model-blend.ts";
import {
  grabPoint,
  placeEdge,
  moverFields,
  moverGhost,
  moverLabels,
  moverLevels,
  moverLine,
  moverNumbers,
  moverOffset,
  pointerNumbers,
  readMover,
  tiltMover,
  type EdgeMover,
  type MoverSolid,
} from "./edge-move.ts";
import { doneNote, liveNote, snapOne } from "./placeable.ts";

function check(name: string, ok: boolean, detail = "") {
  if (ok) return;
  process.exitCode = 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}
const near = (value: unknown): unknown => (typeof value === "number" ? Math.round(value * 1e4) / 1e4 + 0 : Array.isArray(value) ? value.map(near) : value);
function eq(name: string, got: unknown, want: unknown) {
  check(name, JSON.stringify(near(got)) === JSON.stringify(want), `\n  got  ${JSON.stringify(near(got))}\n  want ${JSON.stringify(want)}`);
}

/** Flat faces as rings of corners, seen from outside, fanned into triangles. */
function flatSolid(rings: { ring: Vec3[]; normal: Vec3 }[], edges: [Vec3, Vec3][]): MoverSolid {
  const positions: number[] = [];
  const triangles: number[] = [];
  rings.forEach(({ ring }, face) => {
    for (let i = 1; i + 1 < ring.length; i += 1) {
      positions.push(...ring[0]!, ...ring[i]!, ...ring[i + 1]!);
      triangles.push(face);
    }
  });
  return {
    positions,
    triangles,
    faces: rings.map(({ normal }, id) => ({ id, normal })),
    edges: edges.map(([a, b], id) => ({ id, points: [...a, ...b] })),
  };
}

// A 40 × 30 × 20 box: face 0 is the bottom, 1 the top, 2 x = 0, 3 x = 40, 4 y = 0, 5 y = 30.
const p = (x: number, y: number, z: number): Vec3 => [x * 40, y * 30, z * 20];
const box = flatSolid(
  [
    { ring: [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], normal: [0, 0, -1] },
    { ring: [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)], normal: [0, 0, 1] },
    { ring: [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], normal: [-1, 0, 0] },
    { ring: [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)], normal: [1, 0, 0] },
    { ring: [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], normal: [0, -1, 0] },
    { ring: [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)], normal: [0, 1, 0] },
  ],
  [
    [p(1, 0, 1), p(1, 1, 1)],
    [p(0, 0, 1), p(0, 1, 1)],
    [p(1, 0, 0), p(1, 0, 1)],
    [p(0, 0, 1), p(1, 0, 1)],
    [p(1, 0, 0), p(1, 1, 0)],
  ],
);
const ridge = readMover(box, 0) as EdgeMover;
check("a box's edge can be moved", !("reason" in ridge) && ridge.kind === "straight", JSON.stringify(ridge));
eq("it counts along its two faces, away from each", [...ridge.axes].sort(), [[0, 0, 1], [1, 0, 0]]);
const up = ridge.axes.findIndex((axis) => axis[2] > 0.5);
const pair = (x: number, z: number): [number, number] => (up === 1 ? [x, z] : [z, x]);
eq("two numbers are one offset", moverOffset(ridge, pair(3, -5)), [3, 0, -5]);
eq("and back, without the part along the edge", moverNumbers(ridge, [3, 99, -5]), pair(3, -5));

// The pointer: a view from the front right, above. The edge follows the ray across the edge.
const eye: Vec3 = [200, -150, 160];
const aim = (at: Vec3) => ({ origin: eye, direction: [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]] as Vec3 });
const grab = grabPoint(ridge, aim([40, 10, 20]));
eq("the edge is held where it was pressed", grab, [40, 10, 20]);
eq("the pointer over a place across the edge names it", pointerNumbers(ridge, grab, aim([47, 10, 14])), pair(7, -6));
// Looking straight along x, square to the edge: only up and down can be told.
const side = { origin: [500, 10, 24] as Vec3, direction: [-1, 0, 0] as Vec3 };
eq("a view that shows one direction moves along that one", pointerNumbers(ridge, [40, 10, 20], side), pair(0, 4));

const levels = moverLevels(ridge, box);
eq("the other corners are levels, and so is staying on a face", [levels[up === 1 ? 0 : 1].sort((a, b) => a - b), levels[up].sort((a, b) => a - b)], [[-40, 0], [-20, 0]]);
const ridgeThing = placeEdge(ridge, box);
const plain = { round: false, fine: false };
eq("near a level the number takes it", [ridgeThing.snap(pair(0.4, -6.23), 0.5, plain), snapOne(0.4, levels[up === 1 ? 0 : 1], 0.5, {}).on], [pair(0, -6.2), true]);
eq("Shift counts whole millimetres", ridgeThing.snap([2.6, -6.23], 0.5, { round: true, fine: false }), [3, -6]);
eq("Ctrl keeps the pointer's own number", ridgeThing.snap([0.41, -6.234], 0.5, { round: false, fine: true }), [0.41, -6.23]);

const ghost = [...moverGhost(ridge, box, pair(3, -5))];
const corners = Array.from({ length: ghost.length / 3 }, (_, i) => near(ghost.slice(i * 3, i * 3 + 3)) as Vec3);
eq("the ghost draws the two faces beside the edge", corners.length, 12);
check("the edge's corners go along, and the far sides stay", corners.every((c) => [[43, 15], [0, 20], [40, 0]].some(([x, z]) => c[0] === x && c[2] === z)), JSON.stringify(corners));
eq("the line is the edge at its new place", moverLine(ridge, box, pair(3, -5)), [[43, 0, 15], [43, 30, 15]]);

// Tilted about its end at y = 0: the other end goes, and both faces stay flat.
const lean = tiltMover(box, 0, [40, 2, 21]) as EdgeMover;
check("a box's edge can be tilted", !("reason" in lean) && !!lean.tilt, JSON.stringify(lean));
eq("the end nearest the point stays, the other goes", [lean.tilt?.stay, lean.at], [[40, 0, 20], [40, 30, 20]]);
eq("the numbers are how far that end goes", moverOffset(lean, pair(3, -5)), [3, 0, -5]);
eq("the line runs from the end that stays", moverLine(lean, box, pair(3, -5)), [[40, 0, 20], [43, 30, 15]]);
const sloped = [...moverGhost(lean, box, pair(0, 3))];
const slope = Array.from({ length: sloped.length / 3 }, (_, i) => near(sloped.slice(i * 3, i * 3 + 3)) as Vec3).filter((c) => c[2] > 10);
check("the top slopes along the edge, its far side with it", slope.every((c) => c[2] === 20 + c[1] / 10), JSON.stringify(slope));
const held = grabPoint(lean, aim([40, 20, 20]));
eq("held at two thirds of its length, the end goes half as far again", pointerNumbers(lean, held, aim([46, 20, 14])), pair(9, -9));

// The same box with its end at y = 30 cut on a slant: the end slides on that face, so the face keeps its place.
const cut = (x: number, z: number): Vec3 => [x, 30 - x / 4, z];
const wedge = flatSolid(
  [
    { ring: [[0, 0, 20], [40, 0, 20], cut(40, 20), cut(0, 20)], normal: [0, 0, 1] },
    { ring: [[40, 0, 0], cut(40, 0), cut(40, 20), [40, 0, 20]], normal: [1, 0, 0] },
    { ring: [cut(0, 0), cut(0, 20), cut(40, 20), cut(40, 0)], normal: [1 / Math.hypot(1, 4), 4 / Math.hypot(1, 4), 0] },
  ],
  [[[40, 0, 20], cut(40, 20)], [[0, 0, 20], [40, 0, 20]], [[40, 0, 0], [40, 0, 20]]],
);
const slid = tiltMover(wedge, 0, [40, 0, 20]) as EdgeMover;
const [, end] = moverLine(slid, wedge, moverNumbers(slid, [4, 0, 0]));
eq("the end stays on the face it ends at", end, [44, 19, 20]);

// A turned part: a direction that lies along no world axis is named by its face, one that points down counts up.
const same = (dir: Vec3) => dir;
eq("the numbers are called by their axes", moverFields(pair(3, -5), moverLabels(ridge, same)).map((field) => [field.label, field.value]).sort(), [["X", 3], ["Z", -5]]);
const flipped = moverLabels(ridge, ([x, y, z]) => [-x, y, -z]);
eq("against an axis they count the axis's way", moverFields(pair(3, -5), flipped).map((field) => [field.label, field.value]).sort(), [["X", -3], ["Z", 5]]);
eq("a slanted one by its face", moverLabels(ridge, ([x, y, z]) => [(x - z) * Math.SQRT1_2, y, (x + z) * Math.SQRT1_2]).labels, ["Side 1", "Side 2"]);

// A post of radius 5 on z = 0..10: face 0 its wall, 1 its flat top. Edge 0 is the top rim, 1 the foot.
const steps = 32;
const ring = (z: number, r: number): Vec3[] => Array.from({ length: steps + 1 }, (_, i) => [r * Math.cos((i / steps) * 2 * Math.PI), r * Math.sin((i / steps) * 2 * Math.PI), z]);
const post: MoverSolid = (() => {
  const top = ring(10, 5);
  const foot = ring(0, 5);
  const positions: number[] = [];
  const triangles: number[] = [];
  for (let i = 0; i < steps; i += 1) {
    positions.push(...foot[i]!, ...foot[i + 1]!, ...top[i + 1]!, ...foot[i]!, ...top[i + 1]!, ...top[i]!);
    triangles.push(0, 0);
    positions.push(0, 0, 10, ...top[i]!, ...top[i + 1]!);
    triangles.push(1);
  }
  return {
    positions,
    triangles,
    faces: [{ id: 0, surface: "cylinder", axisPoint: [0, 0, 0], axis: [0, 0, 1] }, { id: 1, normal: [0, 0, 1] }],
    edges: [{ id: 0, points: top.flat() }, { id: 1, points: foot.flat() }],
  };
})();
const rim = readMover(post, 0) as EdgeMover;
check("a round rim can be moved", !("reason" in rim) && rim.kind === "rim", JSON.stringify(rim));
eq("outward is read at its middle, as the kernel does", rim.axes, [[-1, 0, 0], [0, 0, 1]]);
eq("grabbed anywhere, outward there is outward", pointerNumbers(rim, [0, -5, 10], { origin: [80, -7, 12], direction: [-1, 0, 0] }), [2, 2]);
const drawn = [...moverGhost(rim, post, [2, 3])];
const reach = (z: number) => Math.max(...drawn.map((_, i) => (i % 3 === 0 && Math.abs(drawn[i + 2]! - z) < 1e-3 ? Math.hypot(drawn[i]!, drawn[i + 1]!) : 0)));
eq("the wall becomes a cone about its foot, under the lifted top", [reach(0), reach(13)], [5, 7]);
eq("it counts out and by its axis", moverLabels(rim, same).labels, ["Out", "Z"]);
check("a foot with no flat face beside it cannot be tilted either, in that word", (tiltMover(post, 1, [5, 0, 0]) as { reason?: string }).reason === "This edge cannot be tilted: only a straight edge between two flat faces can.");
// A box corner rounded by 5 mm: the arc where the round ends, between it and the flat top, is no rim of a hole.
const bend = Array.from({ length: 9 }, (_, i): Vec3 => [5 * Math.cos((i / 8) * (Math.PI / 2)), 5 * Math.sin((i / 8) * (Math.PI / 2)), 10]);
const down = (at: Vec3): Vec3 => [at[0], at[1], 0];
const rounded: MoverSolid = (() => {
  const positions: number[] = [];
  const triangles: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    positions.push(...down(bend[i]!), ...down(bend[i + 1]!), ...bend[i + 1]!, ...down(bend[i]!), ...bend[i + 1]!, ...bend[i]!, 0, 0, 10, ...bend[i]!, ...bend[i + 1]!);
    triangles.push(0, 0, 1);
  }
  positions.push(5, -20, 0, 5, 0, 0, 5, 0, 10, 5, -20, 0, 5, 0, 10, 5, -20, 10);
  triangles.push(2, 2);
  return {
    positions,
    triangles,
    faces: [{ id: 0, surface: "cylinder", axisPoint: [0, 0, 0], axis: [0, 0, 1] }, { id: 1, normal: [0, 0, 1] }, { id: 2, normal: [1, 0, 0] }],
    edges: [{ id: 0, points: bend.flat() }, { id: 1, points: [5, 0, 0, 5, 0, 10] }],
    display: { positions, triangles, normals: positions.flatMap((_, i) => (i % 9 ? [] : (() => {
      const face = triangles[i / 9]!;
      return [0, 3, 6].flatMap((k) => (face === 1 ? [0, 0, 1] : face === 2 ? [1, 0, 0] : [positions[i + k]! / 5, positions[i + k + 1]! / 5, 0]));
    })())) },
  };
})();
eq("the end of a round says so", [readMover(rounded, 0), tiltMover(rounded, 0, [5, 0, 10])], [{ reason: "This edge is the end of a round. Change the round in its own step." }, { reason: "This edge is the end of a round. Change the round in its own step." }]);
check("a rim has no ends to tilt", (tiltMover(post, 0, [5, 0, 10]) as { reason?: string }).reason === "A round rim has no ends to tilt. Choose Move for it.");
check("a foot with no flat face beside it cannot be moved", "reason" in readMover(post, 1));

eq("the live note", liveNote(ridgeThing, pair(3, 4), null), "Move edge 5 mm.");
eq("and where it will settle", liveNote(ridgeThing, pair(0, -30), 10.05), "Move edge 30 mm. The part would break there: it settles 10.05 mm short.");
eq("what leads off its face is no shortfall", ridgeThing.settled({ offset: [0, 0, -2], shortMm: 0, along: true })?.short, null);
eq("after the release", doneNote(ridgeThing, pair(0, -19.95), 10.05), "Moved edge 19.95 mm · settled 10.05 mm short, where the part still holds · Tab to edit");
const leanThing = placeEdge(lean, box);
eq("a tilt says so", [liveNote(leanThing, pair(0, 3), null), doneNote(leanThing, pair(0, 3), null)], ["Tilt edge 3 mm.", "Tilted edge 3 mm · Tab to edit"]);
if (!process.exitCode) console.log("edge move: reading, pointer, snaps, ghost, words ok");
