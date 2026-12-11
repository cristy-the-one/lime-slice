import { treeOf, exactVerdict, interference, MESH_TOLERANCE_MM, trianglesCross } from "./interference.ts";
import { eulerOrient } from "./mesh-place.ts";
import { IDENTITY_POSE, type Affine } from "./model-space.ts";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}
function eq(name: string, actual: unknown, expected: unknown): void {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, same, same ? "" : `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
}

// Partly filled last levels and repeated centres must preserve the stable triangle order.
for (let count = 1; count <= 257; count++) {
  const mesh = new Float32Array(count * 9);
  for (let i = 0; i < count; i++) mesh[i * 9] = (i * 13) % 17;
  const tree = treeOf(mesh);
  const expected = Array.from({ length: count }, (_, i) => i);
  const split = (from: number, to: number): number => {
    if (to - from <= 4) return 1;
    const run = expected.slice(from, to).sort((a, b) => mesh[a * 9]! - mesh[b * 9]!);
    expected.splice(from, run.length, ...run);
    const mid = (from + to) >> 1;
    return 1 + split(from, mid) + split(mid, to);
  };
  const nodes = split(0, count);
  check(`tree capacity for ${count} triangles`, tree.nodes === nodes && tree.left.length === nodes);
  eq(`stable order for ${count} triangles`, [...tree.order], expected);
}

/** A closed box from (0, 0, 0) to (dx, dy, dz), two triangles a face, wound outward. */
function box(dx: number, dy: number, dz: number): Float32Array {
  const c = (x: number, y: number, z: number) => [x * dx, y * dy, z * dz];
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

/** A UV sphere of radius r about the origin: `rings` × `segments` × 2 triangles. */
function sphere(r: number, rings: number, segments: number): Float32Array {
  const at = (i: number, j: number) => {
    const theta = (Math.PI * i) / rings;
    const phi = (2 * Math.PI * j) / segments;
    return [r * Math.sin(theta) * Math.cos(phi), r * Math.sin(theta) * Math.sin(phi), r * Math.cos(theta)];
  };
  const out: number[] = [];
  for (let i = 0; i < rings; i += 1) {
    for (let j = 0; j < segments; j += 1) {
      out.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1));
      out.push(...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
    }
  }
  return new Float32Array(out);
}

const at = (x: number, y: number, z: number, turn: [number, number, number] = [0, 0, 0]): Affine => ({ m: eulerOrient(turn[0], turn[1], turn[2]), t: [x, y, z] });
const body = { positions: box(70, 40, 10), pose: IDENTITY_POSE };
const hook = box(6, 6, 8);

// Clear: boxes apart.
eq("two parts apart are clear", interference(body, { positions: hook, pose: at(100, 0, 0) }).verdict, "clear");
eq("a gap of 0.1 mm is clear", interference(body, { positions: hook, pose: at(10, 10, 10.1) }).verdict, "clear");

// Touch: faces and edges resting on each other.
eq("a hook sitting on the rim touches", interference(body, { positions: hook, pose: at(10, 10, 10) }), { verdict: "touch" });
eq("a part flush against a side touches", interference(body, { positions: hook, pose: at(70, 10, 0) }), { verdict: "touch" });
eq("a part flush against the -X side touches, not nested", interference(body, { positions: hook, pose: at(-6, 10, 0) }), { verdict: "touch" });
eq("an edge resting on the top touches", interference(body, { positions: hook, pose: at(10, 10, 10, [45, 0, 0]) }).verdict, "touch");
eq("a hook on the rim's corner touches", interference(body, { positions: hook, pose: at(67, 37, 10) }).verdict, "touch");

// Crossing: sunk in, tilted in, pushed through.
const sunk = interference(body, { positions: hook, pose: at(10, 10, 9) });
eq("a hook sunk 1 mm into the rim crosses", sunk.verdict, "crossing");
check("and says where", !!sunk.at && Math.abs(sunk.at[2] - 10) < 1e-6, JSON.stringify(sunk.at));
eq("a hook tilted into the rim crosses", interference(body, { positions: hook, pose: at(10, 10, 9, [0, 0, 30]) }).verdict, "crossing");
eq("a peg through the body crosses", interference(body, { positions: box(4, 4, 30), pose: at(20, 20, -10) }).verdict, "crossing");
eq("half out of the body crosses", interference(body, { positions: hook, pose: at(67, 10, 2) }).verdict, "crossing");
eq("the order of the two parts does not matter", interference({ positions: hook, pose: at(10, 10, 9) }, body).verdict, "crossing");

// Nested: wholly inside, no triangle crosses.
eq("a part wholly inside another is a nested touch", interference(body, { positions: box(4, 4, 4), pose: at(20, 20, 3) }), { verdict: "touch", nested: true });
eq("either way round", interference({ positions: box(4, 4, 4), pose: at(20, 20, 3) }, body), { verdict: "touch", nested: true });
eq("a part resting on the inside floor of a box is nested", interference(body, { positions: box(4, 4, 4), pose: at(20, 20, 0) }).nested, true);

// The posed frames: the same pair, both moved and turned together, answers the same.
const together = at(-30, 55, 12, [10, 20, 30]);
const moved = (pose: Affine): Affine => ({ m: together.m.map((_, i) => [0, 1, 2].reduce((s, k) => s + together.m[Math.floor(i / 3) * 3 + k]! * pose.m[k * 3 + (i % 3)]!, 0)) as Affine["m"], t: [0, 1, 2].map((r) => together.t[r]! + [0, 1, 2].reduce((s, k) => s + together.m[r * 3 + k]! * pose.t[k]!, 0)) as Affine["t"] });
eq("a sunk hook still crosses when the pair is moved together", interference({ positions: body.positions, pose: together }, { positions: hook, pose: moved(at(10, 10, 9)) }).verdict, "crossing");
eq("a resting hook still touches when the pair is moved together", interference({ positions: body.positions, pose: together }, { positions: hook, pose: moved(at(10, 10, 10)) }).verdict, "touch");

// A peg in a square hole, flush top and bottom: no face crosses another when the peg is too wide, yet they share volume.
function holed(outer: number, inner: number, h: number): Float32Array {
  const o = outer / 2;
  const i = inner / 2;
  const out: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => out.push(...a, ...b, ...c, ...a, ...c, ...d);
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let k = 0; k < 4; k += 1) {
    const [ax, ay] = ring[k]!;
    const [bx, by] = ring[(k + 1) % 4]!;
    quad([ax! * o, ay! * o, 0], [bx! * o, by! * o, 0], [bx! * o, by! * o, h], [ax! * o, ay! * o, h]);
    quad([ax! * i, ay! * i, h], [bx! * i, by! * i, h], [bx! * i, by! * i, 0], [ax! * i, ay! * i, 0]);
    quad([ax! * i, ay! * i, h], [ax! * o, ay! * o, h], [bx! * o, by! * o, h], [bx! * i, by! * i, h]);
    quad([ax! * i, ay! * i, 0], [bx! * i, by! * i, 0], [bx! * o, by! * o, 0], [ax! * o, ay! * o, 0]);
  }
  return new Float32Array(out);
}
const plate = { positions: holed(40, 6, 10), pose: IDENTITY_POSE };
eq("a peg narrower than its hole touches", interference(plate, { positions: box(5.8, 5.8, 10), pose: at(-2.9, -2.9, 0) }).verdict, "touch");
eq("a peg wider than its hole, flush top and bottom, crosses", interference(plate, { positions: box(7, 7, 10), pose: at(-3.5, -3.5, 0) }).verdict, "crossing");
eq("a peg that fills its hole exactly touches", interference(plate, { positions: box(6, 6, 10), pose: at(-3, -3, 0) }).verdict, "touch");

// Triangle pairs.
check("two triangles in one plane do not cross", trianglesCross([[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0.2, 0.2, 0], [2, 0, 0], [0, 2, 0]]) === null);
check("a triangle standing on another does not cross it", trianglesCross([[0, 0, 0], [4, 0, 0], [0, 4, 0]], [[1, 1, 0], [2, 1, 0], [1, 1, 3]]) === null);
check("a triangle through another crosses it", trianglesCross([[0, 0, 0], [4, 0, 0], [0, 4, 0]], [[1, 1, -1], [2, 1, -1], [1, 1, 3]]) !== null);

// A large pair inside a time budget: two spheres of 20 000 triangles, the worst case of boxes that overlap and no cut.
const ball = sphere(10, 100, 100);
const started = performance.now();
const near = interference({ positions: ball, pose: IDENTITY_POSE }, { positions: sphere(10, 100, 100), pose: at(14.6, 14.6, 0) });
const farMs = performance.now() - started;
eq("two balls whose boxes overlap but which do not meet touch", near.verdict, "touch");
check("and the pass takes under a second", farMs < 1000, `${farMs.toFixed(0)} ms`);
const crossStart = performance.now();
eq("two balls pushed together cross", interference({ positions: ball, pose: IDENTITY_POSE }, { positions: ball, pose: at(12, 0, 0) }).verdict, "crossing");
check("and answer as fast", performance.now() - crossStart < 1000);

// The crossing's point is on the cut line: on the rim's top face, inside the hook's footprint.
check("a crossing's point lies where the two parts cut", !!sunk.at && sunk.at[0] >= 10 - 1e-6 && sunk.at[0] <= 16 + 1e-6 && sunk.at[1] >= 10 - 1e-6 && sunk.at[1] <= 16 + 1e-6, JSON.stringify(sunk.at));
const tilted = interference(body, { positions: hook, pose: at(30, 10, 9, [0, 0, 30]) });
check("and so it is for a turned part", !!tilted.at && Math.abs(tilted.at[2] - 10) < 1e-4 && tilted.at[0] > 20 && tilted.at[0] < 40, JSON.stringify(tilted.at));

// docs/plan-mcp-reliability.md, item 2: a tolerance for meshes made to the kernel's 0.05 mm chord. An axle in a round
// hole of its own radius touches in the solids. Meshed alike it touches; turned half a segment, or meshed with another
// count, the meshes overlap by up to the chord, and only the tolerance reads that as the touch it is.
function tube(rOut: number, rIn: number, h: number, n: number, phase = 0): Float32Array {
  const out: number[] = [];
  const p = (r: number, k: number, z: number) => { const a = phase + (2 * Math.PI * k) / n; return [r * Math.cos(a), r * Math.sin(a), z]; };
  for (let k = 0; k < n; k += 1) {
    out.push(...p(rOut, k, 0), ...p(rOut, k + 1, 0), ...p(rOut, k + 1, h), ...p(rOut, k, 0), ...p(rOut, k + 1, h), ...p(rOut, k, h));
    if (rIn > 0) {
      out.push(...p(rIn, k, 0), ...p(rIn, k + 1, h), ...p(rIn, k + 1, 0), ...p(rIn, k, 0), ...p(rIn, k, h), ...p(rIn, k + 1, h));
      out.push(...p(rOut, k, 0), ...p(rIn, k, 0), ...p(rIn, k + 1, 0), ...p(rOut, k, 0), ...p(rIn, k + 1, 0), ...p(rOut, k + 1, 0));
      out.push(...p(rOut, k, h), ...p(rOut, k + 1, h), ...p(rIn, k + 1, h), ...p(rOut, k, h), ...p(rIn, k + 1, h), ...p(rIn, k, h));
    } else {
      out.push(0, 0, 0, ...p(rOut, k + 1, 0), ...p(rOut, k, 0), 0, 0, h, ...p(rOut, k, h), ...p(rOut, k + 1, h));
    }
  }
  return new Float32Array(out);
}
const radius = 2.35, segments = Math.ceil(Math.PI / Math.acos(1 - MESH_TOLERANCE_MM / radius));
const bearing = { positions: tube(8, radius, 6, segments), pose: IDENTITY_POSE };
const arbor = (r: number, n: number, phase: number) => ({ positions: tube(r, 0, 6, n, phase), pose: IDENTITY_POSE });
eq("an arbor meshed as its hole touches", interference(bearing, arbor(radius, segments, 0)).verdict, "touch");
eq("turned half a segment, the meshes cross by the old 0.001 mm", interference(bearing, arbor(radius, segments, Math.PI / segments)).verdict, "crossing");
eq("and touch within the mesh tolerance", interference(bearing, arbor(radius, segments, Math.PI / segments), { toleranceMm: MESH_TOLERANCE_MM }).verdict, "touch");
eq("meshed with another count, they touch within it too", interference(bearing, arbor(radius, segments + 3, 0.1), { toleranceMm: MESH_TOLERANCE_MM }).verdict, "touch");
eq("an arbor 0.1 mm over its hole still crosses", interference(bearing, arbor(radius + 0.1, segments, Math.PI / segments), { toleranceMm: MESH_TOLERANCE_MM }).verdict, "crossing");
eq("a hook sunk 0.04 mm touches within the tolerance", interference(body, { positions: hook, pose: at(10, 10, 9.96) }, { toleranceMm: MESH_TOLERANCE_MM }).verdict, "touch");
eq("but crosses at the old 0.001 mm", interference(body, { positions: hook, pose: at(10, 10, 9.96) }).verdict, "crossing");
eq("a hook sunk 0.1 mm crosses within it", interference(body, { positions: hook, pose: at(10, 10, 9.9) }, { toleranceMm: MESH_TOLERANCE_MM }).verdict, "crossing");
eq("a peg 0.2 mm over its hole, flush top and bottom, crosses within it", interference(plate, { positions: box(6.2, 6.2, 10), pose: at(-3.1, -3.1, 0) }, { toleranceMm: MESH_TOLERANCE_MM }).verdict, "crossing");
eq("a part wholly inside another is nested within it", interference(body, { positions: box(4, 4, 4), pose: at(20, 20, 3) }, { toleranceMm: MESH_TOLERANCE_MM }), { verdict: "touch", nested: true });

// D11: the exact pass's sliver threshold.
eq("a common volume of 0.009 mm³ is a touch", exactVerdict(0.009, [100, 100]), "touch");
eq("0.01 mm³ between small parts crosses", exactVerdict(0.01, [100, 100]), "crossing");
eq("under a millionth of the smaller part is a touch", exactVerdict(0.5, [1e6, 1e7]), "touch");
eq("a millionth of the smaller part crosses", exactVerdict(1, [1e6, 1e7]), "crossing");
eq("14.2 mm³ of a pin in a hole crosses", exactVerdict(14.2, [300, 28000]), "crossing");

if (failed) {
  console.error(`${failed} failed`);
  throw new Error(`${failed} failed`);
}
console.log(`interference: clear, touch, crossing, nested, posed, ${farMs.toFixed(0)} ms for 2 x 20000 triangles ok`);
