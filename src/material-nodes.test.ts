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
refused(graph(Array.from({ length: MAX_NODES + 1 }, (_, i) => ({ id: `n${i}`, kind: "place" }))), /at most 40 nodes/);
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
  assert.match(patternShader(program), /void limePattern\(/);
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
