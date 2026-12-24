/** DE3: the line a face turns about, the pointer as an angle, and a hole's two numbers, snaps and words. */
import type { Vec3 } from "../model-drag.ts";
import type { MoverSolid } from "./edge-move.ts";
import { type FaceTurn, lineFor, lineOf, placeTurn, readTurn, type TurnLine } from "./face-turn.ts";
import { featureNumbers, type FeatureRead, placeFeature, readFeature } from "./feature-move.ts";
import { doneNote, liveNote } from "./placeable.ts";

function check(name: string, ok: boolean, detail = "") {
  if (ok) return;
  process.exitCode = 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}
const near = (value: unknown): unknown => (typeof value === "number" ? Math.round(value * 1e4) / 1e4 + 0 : Array.isArray(value) ? value.map(near) : value);
function eq(name: string, got: unknown, want: unknown) {
  check(name, JSON.stringify(near(got)) === JSON.stringify(near(want)), `\n  got  ${JSON.stringify(near(got))}\n  want ${JSON.stringify(want)}`);
}

/** One flat face on z = 20, `ring` round it, with an edge for each side in `sides`. Face 1 is a wall under each edge. */
function plate(ring: Vec3[], sides: number[]): MoverSolid {
  const positions: number[] = [];
  const triangles: number[] = [];
  for (let i = 1; i + 1 < ring.length; i += 1) {
    positions.push(...ring[0]!, ...ring[i]!, ...ring[i + 1]!);
    triangles.push(0);
  }
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    positions.push(...a, ...b, b[0], b[1], 0);
    triangles.push(1);
  });
  return {
    positions,
    triangles,
    faces: [{ id: 0, normal: [0, 0, 1] }, { id: 1, surface: "cylinder", axis: [0, 0, 1], axisPoint: [0, 0, 0] }],
    edges: sides.map((i, id) => ({ id, points: [...ring[i]!, ...ring[(i + 1) % ring.length]!] })),
  };
}
const p = (x: number, y: number): Vec3 => [x, y, 20];

// A top of 40 by 30.
const top = plate([p(0, 0), p(40, 0), p(40, 30), p(0, 30)], [0, 1, 2, 3]);
const turn = readTurn(top, 0) as FaceTurn;
eq("a rectangle turns about any of its four sides", turn.lines.map((line) => line.width), [30, 40, 30, 40]);
const right = lineFor(turn, p(38, 14));
eq("grabbed near the right side, the left one stays", [right.ends.map((end) => end[0]), right.pull], [[0, 0], [1, 0, 0]]);
eq("grabbed near the back, the front stays", lineFor(turn, p(20, 27)).pull, [0, 1, 0]);
// Long and narrow: near a long side it is the other long side that stays, though an end is farther.
const strip = readTurn(plate([p(0, 0), p(200, 0), p(200, 10), p(0, 10)], [0, 1, 2, 3]), 0) as FaceTurn;
eq("how near is measured against the width that way", lineFor(strip, p(100, 9)).pull, [0, 1, 0]);
// The inner corner's sides have some of the face behind them.
const ell = readTurn(plate([p(0, 0), p(40, 0), p(40, 10), p(10, 10), p(10, 30), p(0, 30)], [0, 1, 2, 3, 4, 5]), 0) as FaceTurn;
check("an L turns about its outer sides only", ell.lines.length === 4 && ell.lines.every((line) => line.width >= 30), JSON.stringify(ell.lines));
eq("a round face cannot", readTurn(top, 1), { reason: "This face cannot be turned: only a flat face can." });

const thing = placeTurn(turn, right, top);
// Looking along y at the side: the pointer goes straight up by 38 tan 10 where it was pressed.
const high = 38 * Math.tan(Math.PI / 18);
const level = (z: number) => ({ origin: [38, -500, z] as Vec3, direction: [0, 1, 0] as Vec3 });
eq("the grabbed point follows the pointer", thing.pointer(p(38, 14), level(20 + high)), [10]);
eq("and down is a negative angle", thing.pointer(p(38, 14), level(20 - high)), [-10]);
eq("half degrees, five with Shift, hundredths with Ctrl", [thing.snap([10.2], 1, { round: false, fine: false }), thing.snap([12], 1, { round: true, fine: false }), thing.snap([10.234], 1, { round: false, fine: true }), thing.snap([99], 1, { round: false, fine: false })], [[10], [10], [10.23], [85]]);
const ghost = [...thing.ghost([10])];
const ends = Array.from({ length: ghost.length / 3 }, (_, i) => ghost.slice(i * 3, i * 3 + 3));
check("the sketch turns the face about its line", ends.every((c) => Math.abs(c[2]! - 20 - c[0]! * Math.tan(Math.PI / 18)) < 1e-4), JSON.stringify(ends));
const op = thing.op([10], true);
check("the step's line is the marked one, and positive comes out", op.kind === "turnFace" && op.point[0] === 0 && op.deg === 10 && op.settle === true, JSON.stringify(op));
if (op.kind === "turnFace") {
  // As the kernel reads it: outward crossed with the axis is the side that comes out.
  const [x, y] = op.axis;
  eq("its axis says which side", [-y, x], [1, 0]);
  eq("a stored step names its line again", lineOf(turn, op.point, op.axis).pull, [1, 0, 0]);
}
eq("the words", [liveNote(thing, [-12.5], null), liveNote(thing, [40], 6.5), doneNote(thing, [33.5], 6.5)], [
  "Turn face 12.5°.",
  "Turn face 40°. The part would break there: it settles 6.5° short.",
  "Turned face 33.5° · settled 6.5° short, where the part still holds · Tab to edit",
]);
eq("where it stopped", thing.settled({ deg: 33.5, shortDeg: 6.5 })?.numbers, [33.5]);

// A round top has no straight side: it turns about its rim, at one of eight places.
const disc = readTurn(plate(Array.from({ length: 48 }, (_, i) => p(10 * Math.cos((i * Math.PI) / 24), 10 * Math.sin((i * Math.PI) / 24))), []), 0) as FaceTurn;
const rim: TurnLine = lineFor(disc, p(7, 1));
eq("a round face turns about its rim", [rim.pull, rim.width, rim.ends[0][0]], [[1, 0, 0], 20, -10]);
eq("at the nearest of eight places", lineFor(disc, p(4, 5)).pull, [Math.SQRT1_2, Math.SQRT1_2, 0]);

// A hole through a plate of 40 by 30, its axis at 14, 12; another at 30, 20.
const ring = (x: number, y: number, r: number): Vec3[] => Array.from({ length: 24 }, (_, i) => [x + r * Math.cos((i * Math.PI) / 12), y + r * Math.sin((i * Math.PI) / 12), 0]);
const wall = (x: number, y: number, r: number) => ring(x, y, r).flatMap((a, i, all) => [...a, ...all[(i + 1) % all.length]!, a[0], a[1], 20]);
const drilled: MoverSolid = {
  positions: [...top.positions as number[], ...wall(14, 12, 4), ...wall(30, 20, 2)],
  triangles: [...top.triangles as number[], ...Array(24).fill(2), ...Array(24).fill(3)],
  faces: [{ id: 0, normal: [0, 0, 1] }, { id: 2, surface: "cylinder", axis: [0, 0, 1], axisPoint: [14, 12, 3] }, { id: 3, surface: "cylinder", axis: [0, 0, -1], axisPoint: [30, 20, 0] }],
  edges: [],
};
const reply = readFeature({ what: "hole", faces: [2], along: [[1, 0, 0], [0, 1, 0]] }) as FeatureRead;
eq("a refusal keeps the kernel's words", [readFeature({ error: "No." }), readFeature({ what: "hole", faces: [2], along: [] })], [{ reason: "No." }, { reason: "This face cannot be moved." }]);
const hole = placeFeature(drilled, 2, reply);
eq("it is held by its axis", hole.middle, [14, 12, 3]);
// From straight above, the pointer goes 6 right and 3 back.
const down = (x: number, y: number) => ({ origin: [x, y, 500] as Vec3, direction: [0, 0, -1] as Vec3 });
eq("the pointer's own way over the plate", hole.pointer([18, 12, 5], down(24, 15)), [6, 3]);
eq("level with the middle of the part, and with the other hole", [hole.snap([5.8, 7.9], 0.4, { round: false, fine: false }), hole.snap([15.7, 2.8], 0.4, { round: false, fine: false })], [[6, 8], [16, 3]]);
eq("named by the axes of the world, whichever way the part is turned", hole.fields([3, -2], ([x, y, z]) => [-y, x, z]).map((field) => [field.label, field.value]), [["Y", 3], ["X", 2]]);
eq("and read back so", hole.typed([3, 2], ([x, y, z]) => [-y, x, z]), [3, -2]);
eq("the step", hole.op([3, -2], false), { kind: "moveFeature", face: 2, offset: [3, -2, 0] });
eq("where it settled", hole.settled({ offset: [21.95, 0, 0], shortMm: 18.05 })?.numbers, [21.95, 0]);
eq("a stored step's numbers", featureNumbers(reply, [3, -2, 0]), [3, -2]);
eq("the words of a move", [liveNote(hole, [3, 4], null), doneNote(hole, [21.95, 0], 18.05)], ["Move hole 5 mm.", "Moved hole 21.95 mm · settled 18.05 mm short, where the part still holds · Tab to edit"]);
// On a slope one number goes up it, and the other stays level.
const slope: Vec3 = [0, Math.cos(0.3), Math.sin(0.3)];
const tilted = placeFeature(drilled, 2, { what: "hole", faces: [2], along: [[1, 0, 0], slope] });
eq("on a slope", tilted.fields([1, 2], (dir) => dir).map((field) => field.label), ["X", "Up"]);
eq("turned a little, too", tilted.fields([1, 2], ([x, y, z]) => [x * 0.8 - y * 0.6, x * 0.6 + y * 0.8, z]).map((field) => field.label), ["Level", "Up"]);
// On a rod it goes one way.
const cross = placeFeature(drilled, 2, { what: "hole", faces: [2], along: [[1, 0, 0]] });
eq("one way, one number", [cross.fields([4], (dir) => dir).map((field) => field.label), cross.pointer([18, 12, 5], down(24, 15))], [["X"], [6]]);

if (!process.exitCode) console.log("face place: lines, angle, a hole over the plate, words ok");
