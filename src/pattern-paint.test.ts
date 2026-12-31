/** A pattern in files and quick pictures that hold no nodes: src/pattern-paint.ts. */
import { strict as assert } from "node:assert";
import { LOOKS } from "./looks.ts";
import { colourAt, colourProgram, cutFine, finishOf, onScreen } from "./pattern-paint.ts";
import { encodePoseGlb, orderExportMembers } from "./pose-export.ts";

// A box of two triangles a side, cut: the same surface, closed, and fine.
const box = (() => {
  const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d], p = (x: number, y: number, z: number) => [x * 60, y * 20, z * 12];
  return Float32Array.from([...quad(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)), ...quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)), ...quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)), ...quad(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)), ...quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)), ...quad(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1))]);
})();
const fine = cutFine(box);
const area = (mesh: Float32Array) => { let sum = 0; for (let i = 0; i < mesh.length; i += 9) { const e = [3, 4, 5, 6, 7, 8].map((k) => mesh[i + k]! - mesh[i + (k % 3)]!) as [number, number, number, number, number, number]; sum += Math.hypot(e[1] * e[5] - e[2] * e[4], e[2] * e[3] - e[0] * e[5], e[0] * e[4] - e[1] * e[3]) / 2; } return sum; };
assert.ok(Math.abs(area(fine) - area(box)) < 0.01 && area(box) === 2 * (60 * 20 + 60 * 12 + 20 * 12));
assert.ok(fine.length / 9 > 5000 && fine.length / 9 <= 40_000, String(fine.length / 9));
// Closed: each edge is there once each way.
const edges = new Map<string, number>();
for (let i = 0; i < fine.length; i += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]] as const) {
  const at = (k: number) => `${fine[i + k]},${fine[i + k + 1]},${fine[i + k + 2]}`;
  edges.set(`${at(a)}|${at(b)}`, (edges.get(`${at(a)}|${at(b)}`) ?? 0) + 1);
}
for (const [edge, count] of edges) assert.ok(count === 1 && edges.get(edge.split("|").reverse().join("|")) === 1, `an open edge ${edge}`);
assert.ok(cutFine(box, 500).length / 9 <= 500);

// Only a colour that comes from nodes is a pattern; glass is drawn as glass.
assert.equal(colourProgram(LOOKS.get("steel")!), null);
assert.equal(finishOf({}), undefined);
assert.deepEqual(finishOf({ material: "steel" }), { metal: 0.92, roughness: 0.28 });
const walnut = finishOf({ look: "walnut" })!.pattern!;
assert.ok(walnut.code.length > 50);
const shades = new Set(Array.from({ length: 50 }, (_, i) => Math.round(onScreen(colourAt(walnut, [i * 0.3, 2, 1], [0, 0, 0]))[0])));
assert.ok(shades.size > 10, "light wood and dark rings");

// The glb carries it at its corners, on a white base, and a plain part beside it stays as it was.
const assembly = { id: "a", name: "Two", members: [{ object: "wood", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "bar", parent: "wood", offset: [0, 0, 20], turn: [0, 0, 0] }] } as unknown as Parameters<typeof orderExportMembers>[0];
const looks = { wood: { look: "walnut" }, bar: { material: "steel" as const } } as Record<string, Parameters<typeof finishOf>[0]>;
const glb = encodePoseGlb(orderExportMembers(assembly, (id) => id, () => "box", () => box, () => undefined, (id) => (id === "wood" ? "#6a4630" : "#c2c5ca"), undefined, (id) => finishOf(looks[id])));
const view = new DataView(glb.buffer, glb.byteOffset), json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))));
const [wood, bar] = json.meshes.map((mesh: { primitives: { attributes: Record<string, number>; material: number }[] }) => mesh.primitives[0]!);
assert.ok(wood.attributes.COLOR_0 !== undefined && bar.attributes.COLOR_0 === undefined);
assert.deepEqual([json.accessors[wood.attributes.COLOR_0].type, json.accessors[wood.attributes.COLOR_0].componentType, json.accessors[wood.attributes.COLOR_0].normalized], ["VEC4", 5123, true]);
assert.equal(json.accessors[wood.attributes.COLOR_0].count, json.accessors[wood.attributes.POSITION].count);
assert.deepEqual(json.materials[wood.material].pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 1]);
assert.equal(json.accessors[bar.attributes.POSITION].count, box.length / 3);
console.log("pattern-paint: ok", fine.length / 9, "triangles", (glb.length / 1e6).toFixed(1), "MB");
