/** Materials from nodes (docs/plan-materials.md, M4): the refusals, the steps, and one answer from every renderer. */
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { LOOKS, programOf } from "./looks.ts";
import { patternShader } from "./material-glsl.ts";
import { compileMaterial, graphRefusal, MAX_NODES, runProgram, STEP_SIZE, type Graph, type MaterialNode, type Program } from "./material-nodes.ts";

const graph = (nodes: MaterialNode[], surface: Graph["surface"] = {}): Graph => ({ nodes, surface });
const refused = (g: unknown, says: RegExp) => assert.match(graphRefusal(g) ?? "accepted", says);
refused(null, /needs nodes and a surface/);
refused(graph([{ id: "a", kind: "swirl" as never }]), /"swirl" is not a node\. The nodes are place, partColour/);
refused(graph([{ id: "a", kind: "noise" }, { id: "a", kind: "noise" }]), /Two nodes are called "a"/);
refused(graph([{ id: "a", kind: "noise", in: { size: 0 } }]), /"a"\.size is a number from 0\.01 to 1000, or a node/);
refused(graph([{ id: "a", kind: "noise", in: { width: 1 } }]), /has no input "width"\. It takes place, size, detail/);
refused(graph([{ id: "a", kind: "noise" }], { colour: { node: "a" } }), /surface\.colour takes a colour, and "a" gives a number/);
refused(graph([], { roughness: { node: "gone" } }), /takes node "gone", which is not there/);
refused(graph([{ id: "a", kind: "ramp", stops: [[0.5, "#ffffff"], [0.2, "#000000"]] }]), /places from 0 to 1 in order/);
refused(graph([{ id: "a", kind: "math", in: { a: { node: "b" } } }, { id: "b", kind: "math", in: { a: { node: "a" } } }], { roughness: { node: "a" } }), /takes its own result/);
refused(graph(Array.from({ length: MAX_NODES + 1 }, (_, i) => ({ id: `n${i}`, kind: "place" }))), /at most 200 nodes/);
assert.match((compileMaterial(graph([{ id: "n", kind: "noise" }, { id: "s", kind: "stretch", in: { x: { node: "n" } } }, { id: "c", kind: "cells", in: { place: { node: "s" } } }], { roughness: { node: "c" } })) as { reason: string }).reason, /Stretch takes typed numbers/);

// What no one uses costs nothing, and what two use is worked out once.
const two = compileMaterial(graph([{ id: "n", kind: "noise" }, { id: "unused", kind: "cells" }, { id: "m", kind: "math", op: "add", in: { a: { node: "n" }, b: { node: "n" } } }], { roughness: { node: "m" } })) as Program;
assert.equal(two.code.filter((_, i) => i % STEP_SIZE === 0 && two.code[i] === 5).length, 1);
assert.ok(!two.code.some((_, i) => i % STEP_SIZE === 0 && two.code[i] === 10));

// Every built-in with nodes builds, and says something sensible all over a part.
const at = (i: number): [number, number, number] => [((i * 7.31) % 40) - 20, ((i * 3.77) % 40) - 20, ((i * 11.13) % 40) - 20];
const own: [number, number, number] = [0.1, 0.4, 0.2];
const samples: { name: string; code: number[]; reach: number; places: { at: number[]; out: (number[] | null)[] }[] }[] = [];
const record = (name: string, program: Program) => samples.push({ name, code: program.code, reach: program.reach, places: Array.from({ length: 24 }, (_, i) => {
  const said = runProgram(program, at(i), own), wide = (v: number | undefined) => (v === undefined ? null : [v, v, v].map((x) => Number(x.toPrecision(7))));
  return { at: at(i).map((v) => Number(v.toFixed(4))), out: [said.colour?.map((v) => Number(v.toPrecision(7))) ?? null, ...(["roughness", "metal", "coat", "clear", "bump"] as const).map((key) => wide(said[key]))] };
}) });
for (const [name, look] of LOOKS) {
  if (!look.graph) continue;
  const program = programOf(look);
  assert.ok(program, `${name} builds`);
  for (let i = 0; i < 200; i++) {
    const said = runProgram(program, at(i), own);
    assert.ok((said.colour ?? [0.5]).every((v) => v >= 0 && v <= 1), `${name}: colour ${said.colour}`);
    assert.ok(said.roughness === undefined || (said.roughness >= 0 && said.roughness <= 1), `${name}: roughness ${said.roughness}`);
  }
  const shader = patternShader(program);
  assert.match(shader.source, /void limePattern\(/);
  // Another number is another table, not another shader: dragging one does not build anew.
  const wider = structuredClone(look.graph), sized = wider.nodes.find((node) => typeof node.in?.size === "number");
  if (sized) { sized.in!.size = 7.123; const next = patternShader(compileMaterial(wider) as Program); assert.equal(next.source, shader.source, name); assert.notDeepEqual(next.numbers, shader.numbers, name); }
  record(name, program);
}
// Every step once, for the renderers to be held to.
const all: Graph = graph([
  { id: "bent", kind: "bend", in: { size: 9, by: 3 } }, { id: "long", kind: "stretch", in: { place: { node: "bent" }, x: 2, y: 0.5, z: 7 } },
  { id: "noise", kind: "noise", in: { place: { node: "long" }, size: 3, detail: 6 } }, { id: "ringsX", kind: "rings", axis: "x", in: { size: 5 } }, { id: "ringsY", kind: "rings", axis: "y", in: { size: 4 } },
  { id: "stripes", kind: "stripes", axis: "y", in: { size: 6 } }, { id: "checks", kind: "checks", in: { size: 7 } }, { id: "bricks", kind: "bricks", in: { long: 11, high: 5, gap: 0.8 } }, { id: "cells", kind: "cells", in: { size: 6 } },
  { id: "sum", kind: "math", op: "add", in: { a: { node: "ringsX" }, b: { node: "ringsY" } } }, { id: "less", kind: "math", op: "subtract", in: { a: { node: "sum" }, b: { node: "stripes" } } }, { id: "share", kind: "math", op: "divide", in: { a: { node: "less" }, b: 3 } },
  { id: "low", kind: "math", op: "smaller", in: { a: { node: "share" }, b: { node: "cells" } } }, { id: "high", kind: "math", op: "larger", in: { a: { node: "low" }, b: 0.1 } }, { id: "curve", kind: "math", op: "power", in: { a: { node: "noise" }, b: 2.2 } },
  { id: "own", kind: "partColour" }, { id: "ramp", kind: "ramp", in: { value: { node: "noise" } }, stops: [[0.2, "#102030"], [0.5, "#c08040"], [0.9, "#f0f0e0"]] },
  { id: "mixed", kind: "mix", in: { a: { node: "own" }, b: { node: "ramp" }, share: { node: "bricks" } } }, { id: "range", kind: "range", in: { value: { node: "high" }, from: 0.2, to: 0.9 } },
], { colour: { node: "mixed" }, roughness: { node: "range" }, metal: { node: "checks" }, coat: { node: "cells" }, clear: { node: "curve" }, bump: { node: "stripes" } });
record("every step", compileMaterial(all) as Program);
const later: Graph = graph([
  { id: "off", kind: "move", in: { x: 1.5, y: -2, z: 3 } }, { id: "ball", kind: "distance", in: { x: 2, y: 1, z: -3, size: 25 } }, { id: "pole", kind: "distance", shape: "line", axis: "y", in: { place: { node: "off" }, size: 30 } }, { id: "floor", kind: "distance", shape: "plane", axis: "z", in: { z: -20, size: 50 } },
  { id: "round", kind: "angle", axis: "z", in: { times: 3 } }, { id: "roundX", kind: "angle", axis: "x", in: { place: { node: "off" }, times: 1 } }, { id: "saw", kind: "repeat", form: "saw", in: { value: { node: "round" }, size: 0.7 } }, { id: "sine", kind: "repeat", form: "sine", in: { value: { node: "ball" }, size: 0.3 } },
  { id: "tri", kind: "repeat", in: { value: { node: "pole" }, size: 0.4 } }, { id: "step", kind: "repeat", form: "step", in: { value: { node: "floor" }, size: 0.51 } }, { id: "edge", kind: "cells", edge: true, in: { place: { node: "off" }, size: 9 } },
  { id: "hard", kind: "ramp", hard: true, in: { value: { node: "roundX" } }, stops: [[0, "#102030"], [0.31, "#c08040"], [0.62, "#f0f0e0"]] }, { id: "both", kind: "math", op: "multiply", in: { a: { node: "saw" }, b: { node: "sine" } } },
], { colour: { node: "hard" }, roughness: { node: "both" }, metal: { node: "tri" }, coat: { node: "step" }, clear: { node: "edge" }, bump: { node: "floor" } });
record("the later steps", compileMaterial(later) as Program);
// Forty seeds in a ring and a mottled ground: more steps than there are places for results, so the places are used again.
const seeds = Array.from({ length: 40 }, (_, i): MaterialNode => ({ id: `seed${i}`, kind: "distance", in: { x: 12 * Math.cos(i * 0.157), y: 12 * Math.sin(i * 0.157), size: 2 + (i % 5) } }));
const nearest = seeds.slice(1).map((seed, i): MaterialNode => ({ id: `near${i + 1}`, kind: "math", op: "smaller", in: { a: { node: i ? `near${i}` : "seed0" }, b: { node: seed.id } } }));
const long = graph([...seeds, ...nearest, { id: "ground", kind: "noise", in: { size: 4, detail: 3 } }, { id: "skin", kind: "ramp", in: { value: { node: "ground" } }, stops: [[0, "#205018"], [1, "#a8c850"]] },
  { id: "dark", kind: "range", in: { value: { node: "near39" }, from: 1, to: 0 } }, { id: "seeded", kind: "mix", in: { a: { node: "skin" }, b: "#120c08", share: { node: "dark" } } }], { colour: { node: "seeded" }, roughness: { node: "near39" }, bump: { node: "ground" } });
const longest = compileMaterial(long) as Program;
assert.ok(longest.code.length / STEP_SIZE > 96 && longest.slots < 12, `${longest.code.length / STEP_SIZE} steps in ${longest.slots} places`);
record("a long material", longest);
const most = graph(Array.from({ length: MAX_NODES }, (_, i): MaterialNode => ({ id: `n${i}`, kind: "math", op: "add", in: { a: i ? { node: `n${i - 1}` } : 0, b: 0.001 } })), { roughness: { node: `n${MAX_NODES - 1}` } });
assert.ok(Math.abs(runProgram(compileMaterial(most) as Program, [0, 0, 0], own).roughness! - 0.2) < 1e-9, "as many nodes as a material takes");
// By hand: 3-4-5 from the origin, a quarter turn, and the way to a plane with its sign.
const one = (node: MaterialNode, at: [number, number, number]) => runProgram(compileMaterial(graph([node], { roughness: { node: node.id } })) as Program, at, own).roughness!;
const near = (is: number, wanted: number) => assert.ok(Math.abs(is - wanted) < 1e-9, `${is}, not ${wanted}`);
near(one({ id: "d", kind: "distance", in: { size: 1 } }, [3, 4, 0]), 5);
near(one({ id: "d", kind: "distance", shape: "line", axis: "z", in: { size: 10 } }, [3, 4, 99]), 0.5);
near(one({ id: "d", kind: "distance", shape: "plane", axis: "x", in: { x: 5, size: 2 } }, [1, 7, 7]), -2);
near(one({ id: "a", kind: "angle", axis: "z", in: { times: 4 } }, [0, 2, 1]), 1);
near(one({ id: "a", kind: "angle", axis: "z", in: { times: 1 } }, [0, -2, 1]), 0.75);
near(one({ id: "r", kind: "repeat", form: "step", in: { value: 2, size: 3 } }, [0, 0, 0]), 0);
near(one({ id: "r", kind: "repeat", form: "saw", in: { value: 7.25, size: 1 } }, [0, 0, 0]), 0.25);
refused(graph([{ id: "d", kind: "distance", shape: "ball" as "point" }]), /shape is point, line, plane/);
refused(graph([{ id: "n", kind: "noise", edge: true }]), /edge is true or false, on cells/);

// `crates/lime-raytrace/src/tests.rs` runs the same places through the Rust renderer. LIME_WRITE=1 writes the file again.
const file = new URL("../crates/lime-raytrace/src/pattern-samples.json", import.meta.url), text = `${JSON.stringify(samples)}\n`;
if (process.env.LIME_WRITE) writeFileSync(file, text);
/** Where two of them differ, or null. The last digits of a power are not the same on every machine, so numbers are compared as numbers. */
const differs = (a: unknown, b: unknown, at = "samples"): string | null => {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)) ? null : `${at}: ${a}, not ${b}`;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return a === b ? null : `${at}: ${String(a)}, not ${String(b)}`;
  const keys = Object.keys(b);
  if (Object.keys(a).length !== keys.length) return `${at}: ${Object.keys(a).length} entries, not ${keys.length}`;
  for (const key of keys) { const found = differs(Reflect.get(a, key), Reflect.get(b, key), `${at}.${key}`); if (found) return found; }
  return null;
};
assert.ok(differs([1, 2], [1, 2.001]) && !differs([1, 2], [1, 2 + 1e-12]) && differs([1], [1, 2]) && differs([null], [[1]]));
assert.equal(differs(samples, JSON.parse(readFileSync(file, "utf8"))), null, "the renderers' samples are what the nodes say now: run with LIME_WRITE=1, then look at pattern.rs and raytrace_cuda.cu");
console.log("material-nodes: ok");
