/** How far a part can go along an axis before it meets another: src/move-guides.ts. */
import { strict as assert } from "node:assert";
import { primitiveMesh, type PrimitiveSpec } from "./model-primitive.ts";
import { IDENTITY_POSE, movedPose, type Affine } from "./model-space.ts";
import { across, clearance, type GuidePart } from "./move-guides.ts";

const solid = (id: string, spec: Partial<PrimitiveSpec>, at: [number, number, number], matrix: Affine = IDENTITY_POSE): GuidePart => ({ id, positions: Float32Array.from(primitiveMesh({ primitive: "box", origin: [0, 0, 0], size: [10, 10, 10], radius: 5, height: 10, turn: [0, 0, 0], ...spec } as PrimitiveSpec)), matrix: movedPose(matrix, at) });
const near = (is: number | undefined, wanted: number, off: number, what: string) => assert.ok(is !== undefined && Math.abs(is - wanted) < off, `${what}: ${is}, not ${wanted}`);

const box = solid("box", {}, [0, 0, 0]), far = solid("far", {}, [40, 0, 0]), wall = solid("wall", { size: [2, 60, 60] }, [25, -10, -10]);
// Two boxes face to face: 30 mm between them, and the wall in front of the far one comes first.
near(clearance(box, [far], [1, 0, 0])?.mm, 30, 1e-4, "boxes");
const first = clearance(box, [far, wall], [1, 0, 0])!;
assert.equal(first.id, "wall");
// The way it says is along the axis, and as long as it says.
near(first.to[0] - first.from[0], first.mm, 1e-4, "its line");
assert.ok(Math.abs(first.to[1] - first.from[1]) < 1e-6 && Math.abs(first.to[2] - first.from[2]) < 1e-6);
assert.equal(clearance(box, [far, wall], [-1, 0, 0]), null, "nothing behind it");
assert.equal(clearance(box, [far], [0, 1, 0]), null, "beside the path is not in it");
// The larger one's corners never meet the smaller one's face, only the other way round. Both are looked at.
near(clearance(wall, [box], [-1, 0, 0])?.mm, clearance(box, [wall], [1, 0, 0])!.mm, 1e-4, "both ways the same");
// Curved ones: the surfaces, not their boxes. A ball beside a ball, half a radius off its line.
const ball = solid("ball", { primitive: "sphere" }, [0, 0, 0]), other = solid("other", { primitive: "sphere" }, [30, 5, 0]);
near(clearance(ball, [other], [1, 0, 0])?.mm, 30 - 2 * Math.sqrt(25 - 2.5 ** 2), 0.25, "balls");
// Turned parts, and along a slanted axis.
const s = Math.SQRT1_2, turned: Affine = { m: [s, -s, 0, s, s, 0, 0, 0, 1], t: [0, 0, 0] }, a = solid("a", { origin: [-5, -5, 0] }, [0, 0, 0], turned), b = solid("b", { origin: [-5, -5, 0] }, [20 * s, 20 * s, 0], turned);
near(clearance(a, [b], [s, s, 0])?.mm, 10, 1e-3, "along a slanted axis");
// Touching is nought, not missing.
near(clearance(box, [solid("next", {}, [10, 0, 0])], [1, 0, 0])?.mm, 0, 1e-4, "touching");
for (const axis of [[1, 0, 0], [0, 0, 1], [s, s, 0]] as [number, number, number][]) { const [u, v] = across(axis); assert.ok(Math.abs(u[0] * axis[0] + u[1] * axis[1] + u[2] * axis[2]) < 1e-9 && Math.abs(u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) < 1e-9 && Math.abs(Math.hypot(...v) - 1) < 1e-9); }
const many = Array.from({ length: 60 }, (_, i) => solid(`p${i}`, { primitive: "sphere" }, [20 + (i % 10) * 12, Math.floor(i / 10) * 8 - 20, 0]));
clearance(ball, many, [1, 0, 0]);
const start = performance.now();
for (let i = 0; i < 20; i++) clearance(ball, many, [1, 0, 0]);
console.log(`move-guides: ok, ${((performance.now() - start) / 20).toFixed(1)} ms a look past 60 parts`);
