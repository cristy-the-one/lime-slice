/** What a lamp sees of a part (docs/plan-materials.md, M3), against sums done by hand. */
import { strict as assert } from "node:assert";
import { againstDrawing, castShadow, type Shadow } from "./shadow.ts";
import type { Vec3 } from "./pivot.ts";

const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => [...a, ...b, ...c, ...a, ...c, ...d];
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => [
  ...quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]), ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]), ...quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
  ...quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]), ...quad([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]), ...quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
];
const near = (is: number, wanted: number, by: number, what: string) => assert.ok(Math.abs(is - wanted) <= by, `${what}: ${is}, not ${wanted}`);
const cast = (...args: Parameters<typeof castShadow>): Shadow => { const made = castShadow(...args); assert.ok(!("reason" in made), JSON.stringify(made)); return made as Shadow; };
const floor = { point: [0, 0, 0] as Vec3, normal: [0, 0, 1] as Vec3 };

// A 20 mm box on the floor under a lamp 100 mm up: its top, 20 mm high, is thrown 100 / 80 as large.
const under = cast(box(-10, -10, 0, 10, 10, 20), [0, 0, 100], floor);
near(under.areaMm2, 625, 1.5, "area under the lamp");
near(under.max[0] - under.min[0], 25, 0.01, "width");
assert.deepEqual([under.loops.length, under.loops[0]!.length], [1, 4], "a square is four points");

// A ball of 10 mm, its middle 50 mm up, the lamp 150 mm up: a cone of sin a = 10 / 100 meets the floor in a circle.
const ball: number[] = [], P = (i: number, j: number): Vec3 => { const a = (i / 96) * 2 * Math.PI, b = (j / 48) * Math.PI; return [10 * Math.sin(b) * Math.cos(a), 10 * Math.sin(b) * Math.sin(a), 50 - 10 * Math.cos(b)]; };
for (let i = 0; i < 96; i++) for (let j = 0; j < 48; j++) ball.push(...quad(P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)));
const round = cast(ball, [0, 0, 150], floor);
near(round.areaMm2, Math.PI * (150 * Math.tan(Math.asin(0.1))) ** 2, 3, "a ball's shadow");

// A frame lets light through: its hole is a loop of its own. On a wall, v is up and u runs to the right of who looks at it.
const frame = [...box(-10, 0, 0, 10, 2, 4), ...box(-10, 0, 16, 10, 2, 20), ...box(-10, 0, 4, -6, 2, 16), ...box(6, 0, 4, 10, 2, 16)];
const wall = cast(frame, [0, -1000, 10], { point: [0, 50, 0], normal: [0, -1, 0] });
assert.equal(wall.loops.length, 2);
assert.deepEqual([wall.u.map((x) => Math.round(x) + 0), wall.v.map((x) => Math.round(x) + 0)], [[1, 0, 0], [0, 0, 1]]);
near(wall.min[1], 10 - 10 * 1.05, 0.02, "the foot on the wall");

// Against a drawing: half as wide, so half is covered and half of the shadow lies outside.
const half = againstDrawing(under, [[[-12.5, -12.5], [0, -12.5], [0, 12.5], [-12.5, 12.5]]]);
near(half.coveredShare, 1, 0.005, "the drawing is covered");
near(half.spillMm2, 312.5, 2, "and as much again spills over");
const wide: [number, number][] = [[-25, -12.5], [25, -12.5], [25, 12.5], [-25, 12.5]], twice = againstDrawing(cast(box(-10, -10, 0, 10, 10, 20), [0, 0, 100], floor, [wide]), [wide]);
near(twice.coveredShare, 0.5, 0.005, "a drawing twice as wide is half covered");

const why = (...args: Parameters<typeof castShadow>) => (castShadow(...args) as { reason: string }).reason;
assert.match(why(box(-10, -10, 0, 10, 10, 20), [0, 0, 15], floor), /as far from the plane as the lamp/);
assert.match(why(box(-10, -10, -5, 10, 10, 20), [0, 0, 100], floor), /behind that plane/);
assert.match(why(box(0, 0, 1, 1, 1, 2), [0, 0, 0], floor), /lies in that plane/);
// A slanted edge is a line in the answer, not the grid's steps: a triangle has a handful of points.
const slanted = castShadow([-10, 0, 0, 10, 1, 0, 0, 0, 14], [0, -50, 5], { point: [0, 50, 0], normal: [0, -1, 0] }) as Shadow;
assert.ok(slanted.loops.length === 1 && slanted.loops[0]!.length < 10, `${slanted.loops[0]?.length} points`);
console.log("shadow: ok");
