/**
 * What a part is made of, over MCP (docs/plan-build-wins.md, W3): object_place {material} weighs a steel rod by its
 * volume and steel's density, a pendulum with a steel bob swings in the period worked by hand, in model_mass and in a run,
 * and the slice's request never changes. The parts are tree roots, so no kernel call decides a number here.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { G_MM_S2 } from "../src/mass.ts";
import { fakeEngine } from "./engine.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";
import { type Reply, show } from "./test-kit.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-material-"));
process.env.LIME_MCP_WORKSPACE = workspace;
const engine = fakeEngine();
const session = new Session(engine);
const call = async (name: string, args: Reply = {}) => (await session.call(name, args)) as Reply;
const near = (a: unknown, b: number, rel = 1e-5) => typeof a === "number" && Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));
const solid = async (input: Reply) => {
  const made = await call("solid_new", { primitive: "box", ...input });
  assert.equal(made.ok, true, show(made));
  return String(made.object);
};
const rowOf = async (id: string) => ((await call("plate_list")).objects as Reply[]).find((row) => row.object === id)!;
const grams = (reply: Reply) => (reply.mass as { grams: number }).grams;
const rho = session.filament().densityGCm3;

const frame = await solid({ dx: 60, dy: 20, dz: 10, name: "frame" });
const rod = await solid({ dx: 4, dy: 4, dz: 200, name: "rod" });
const bob = await solid({ dx: 30, dy: 10, dz: 30, name: "bob" });

// --- A steel rod: its volume times steel's density, and the reply says so.
const set = await call("object_place", { object: rod, material: "steel" });
assert.deepEqual([set.ok, set.object, set.material, set.densityGCm3], [true, rod, "steel", 7.85], show(set));
assert.equal((await rowOf(rod)).material, "steel");
assert.equal("material" in (await rowOf(bob)), false, "a part of the filament says nothing");
const steel = await call("model_mass", { object: rod, part: true });
assert.ok(near(grams(steel), (3200 * 7.85) / 1000), show(steel.mass));
assert.deepEqual([(steel.mass as Reply).from, (steel.mass as Reply).densityGCm3], ["material", 7.85]);
assert.match(String(steel.note), /at steel \(7\.85 g\/cm³\)/);
assert.doesNotMatch(String(steel.note), /infill/, "nothing here has infill");
console.log(`a 4 × 4 × 200 mm steel rod: ${grams(steel)} g`);

// A density given on the call weighs every part at it.
const asked = await call("model_mass", { object: rod, part: true, density: 1.27 });
assert.ok(near(grams(asked), (3200 * 1.27) / 1000) && (asked.mass as Reply).from === "density", show(asked.mass));

// A typed density, and the filament again; each one step.
assert.equal((await call("object_place", { object: rod, material: 7.2 })).densityGCm3, 7.2);
assert.equal((await call("object_place", { object: rod, material: "filament" })).material, "filament");
assert.equal("material" in (await rowOf(rod)), false);
assert.match(show(await call("plate_undo")), /Material/, "one step, named");
assert.equal((await rowOf(rod)).material, 7.2);
await call("plate_undo");
assert.equal((await rowOf(rod)).material, "steel");
assert.equal((await call("plate_redo")).ok, true);
assert.equal((await rowOf(rod)).material, 7.2);
await call("object_place", { object: rod, material: "filament" });
for (const bad of [0, 26, true, { name: "x" }]) assert.notEqual(validateTool("object_place", { object: rod, material: bad }), null, String(bad));
for (const good of ["filament", "stainless steel", "copper", 7.2]) assert.equal(validateTool("object_place", { object: rod, material: good }), null, String(good));

const unknown = await call("object_place", { object: rod, material: "unobtainium" });
assert.match(String(unknown.reason), /"unobtainium" is not a material\. It is filament, steel, .*copper.*, or one of your own/);
// A look with a weight of its own (docs/plan-materials.md): copper looks like copper and weighs what it does.
const copper = await call("object_place", { object: rod, material: "copper" });
assert.deepEqual([copper.ok, copper.material, copper.densityGCm3], [true, "copper", 8.96], show(copper));
assert.match(String(copper.note), /^Weighed as copper, 8\.96 g\/cm³/);
assert.equal((await rowOf(rod)).material, "copper");
assert.equal(((await call("model_mass", { object: rod, part: true })).parts as { material?: unknown }[])[0]!.material, "copper", "the mass names it too");
// One of the caller's own, then by its name on another part. A graph that is none is refused in words.
const graph = { nodes: [{ id: "lines", kind: "stripes", axis: "z", in: { size: 2 } }, { id: "two", kind: "ramp", in: { value: { node: "lines" } }, stops: [[0, "#202020"], [1, "#e0e0e0"]] }], surface: { colour: { node: "two" }, roughness: 0.4 } };
const striped = await call("object_place", { object: rod, material: { name: "striped", density: 1.1, graph } });
assert.deepEqual([striped.ok, striped.material, striped.densityGCm3], [true, "striped", 1.1], show(striped));
assert.equal((await call("object_place", { object: bob, material: "striped" })).ok, true, "a part here is made of it, so its name will do");
assert.deepEqual([(await rowOf(rod)).material, (await rowOf(bob)).material], ["striped", "striped"]);
await call("object_place", { object: bob, material: "filament" });
assert.match(String((await call("object_place", { object: rod, material: { name: "wrong", graph: { nodes: [{ id: "a", kind: "swirl" }], surface: {} } } })).reason), /"swirl" is not a node/);
// A material of one's own with a fault is told that fault, not that a name was wanted (201 nodes, found on 10.6.0).
const own = (material: unknown) => validateTool("object_place", { object: rod, material });
assert.equal(own({ name: "long", graph: { nodes: Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, kind: "noise" })), surface: {} } }), "input.material.graph.nodes is too long: at most 200, got 201.");
assert.equal(own({ name: "no graph" }), "input.material.graph is required.");
assert.match(String(own(99)), /^material must be at most /);
assert.match(String((await call("object_place", { object: rod, material: { name: "copper", graph } })).reason), /"copper" is a built-in material/);
await call("object_place", { object: bob, material: "glass" });
assert.match(String((await call("model_place", { object: bob, glass: false })).note), /^Still see-through: it is made of glass\./, "the switch does not undo the material");
await call("object_place", { object: bob, material: "filament" });
assert.match(String((await call("model_place", { object: bob, glass: false })).note), /^Drawn opaque\./);
// What a lamp sees of the rod, standing 200 mm tall: thrown on a wall as far behind it as the lamp is before, twice as large.
const [mx, my] = (await call("model_mass", { object: rod, part: true })).centreOfGravityMm as number[];
const cast = await call("model_check", { object: rod, shadow: { from: [mx, my! - 300, 0], onto: { point: [mx, my! + 298, 0], normal: [0, -1, 0] }, inline: false } });
assert.ok(cast.ok && Math.abs((cast.sizeMm as number[])[1]! - 400) < 6 && cast.holes === 0 && (cast.loops as unknown[]).length === 1, show(cast));
assert.match(String((await call("model_check", { object: rod, shadow: { from: "nobody", onto: { point: [0, 0, 0], normal: [0, 0, 1] } } })).reason), /shadow\.from is the lamp/);
const named = await call("model_check", { object: rod, shadow: { from: String((await rowOf(bob)).name), onto: { point: [mx, my! + 298, 0], normal: [0, -1, 0] }, inline: false } });
assert.doesNotMatch(String(named.reason ?? ""), /shadow\.from is the lamp/, "a part's own name will do for the lamp");
await call("object_place", { object: rod, material: "filament" });

// --- A pendulum with a steel bob: rod on a level hinge at its top, the bob seated on it.
const base = ((await call("model_mass", { object: rod, part: true })).centreOfGravityMm as number[])[2]! - 100;
assert.equal((await call("model_place", { object: rod, to: frame, x: 0, y: 30, z: -200 })).ok, true);
assert.equal((await call("model_place", { object: rod, joint: { kind: "hinge", pivot: [0, 0, 200 + base], axis: [1, 0, 0] } })).ok, true);
assert.equal((await call("model_place", { object: bob, to: rod, x: 0, y: 0, z: -30 })).ok, true);
/** By hand about the rod's top: the rod's centre is 100 mm below it, the bob's 215 mm. */
const periodWith = (bobDensity: number): number => {
  const mr = (3200 * rho) / 1000, mb = (9000 * bobDensity) / 1000;
  const inertia = (mr * (16 + 40000)) / 12 + mr * 100 * 100 + (mb * (100 + 900)) / 12 + mb * 215 * 215;
  return 2 * Math.PI * Math.sqrt(inertia / (G_MM_S2 * (mr * 100 + mb * 215)));
};
const printed = await call("model_mass", { object: rod, about: "hinge" });
const periodOf = (reply: Reply) => (reply.about as { pendulum: { periodS: number } }).pendulum.periodS;
assert.ok(near(periodOf(printed), periodWith(rho)), show(printed.about));
await call("object_place", { object: bob, material: "steel" });
const hung = await call("model_mass", { object: rod, about: "hinge" });
assert.ok(near(periodOf(hung), periodWith(7.85)), show({ about: hung.about, want: periodWith(7.85) }));
assert.ok(near(grams(hung), (3200 * rho + 9000 * 7.85) / 1000), show(hung.mass));
assert.deepEqual((hung.parts as Reply[]).map((row) => row.material), [undefined, "steel"]);
assert.match(String(hung.note), /bob of steel \(7\.85 g\/cm³\); the rest of the filament/);
assert.match(String(hung.note), /infill weighs less/, "the rod may have it");
assert.ok(Math.abs(periodWith(7.85) - periodWith(rho)) > 1e-3, "the two periods differ enough to tell");
console.log(`pendulum: ${periodOf(printed)} s printed, ${periodOf(hung)} s with a steel bob`);

// The same in a run: its free period is the steel bob's, and a density given is every part's again.
const run = async (extra: Reply = {}) => await call("motion_run", { object: rod, pendulum: rod, seconds: 3, friction: 0, sweep: false, push: 1, ...extra });
const ran = await run();
assert.equal(ran.ok, true, show(ran));
/** The free period its sentences quote, and the one the push run measured. */
const free = (reply: Reply) => Number(/free small-swing period is ([\d.]+) s/.exec((reply.sentences as string[]).join(" "))?.[1]);
assert.ok(near(free(ran), periodWith(7.85), 1e-4), show([free(ran), periodWith(7.85)]));
assert.ok(near((ran.fromPush as { periodS: number }).periodS, periodWith(7.85), 1e-4), "and the swing it ran agrees");
assert.match(String(ran.weighed), /bob of steel/);
const plain = await run({ density: rho });
assert.ok(near(free(plain), periodWith(rho), 1e-4), show(free(plain)));
assert.equal(plain.weighed, undefined);

// --- The slice never reads it: the same request, and a slice that stays current.
await call("object_select", { object: bob });
const sliced = await call("slice_start", { scope: "object" });
await call("slice_wait", { job: sliced.job });
const request = engine.lastSlice;
await call("object_place", { object: bob, material: "brass" });
assert.equal((await call("gcode_summary", { job: sliced.job })).ok, true, "still current");
const again = await call("slice_start", { scope: "object" });
await call("slice_wait", { job: again.job });
assert.deepEqual(engine.lastSlice, request, "the same request");
// And the grams of a print are not offered as a brass part's.
assert.equal((await call("model_mass", { object: bob, part: true })).sliced, undefined);

// --- Glow can accompany colour and glass or change alone. The older glass shell of "nothing" starts dark.
assert.equal((await call("object_place", { object: frame, material: "nothing" })).ok, true);
assert.equal((await call("model_place", { object: frame, glass: true })).ok, true);
assert.equal("glow" in (await rowOf(frame)), false);
for (const glow of [-1, 10_001, "2", true]) assert.notEqual(validateTool("model_place", { object: frame, glow }), null, String(glow));
for (const glow of [0, 3.5, 100]) assert.equal(validateTool("model_place", { object: frame, glow }), null, String(glow));
const light = await call("model_place", { object: frame, glow: 3.5, colour: "#ffe9a6" });
assert.deepEqual([light.ok, light.glow, light.colour], [true, 3.5, "#ffe9a6"], show(light));
assert.equal((await rowOf(frame)).glow, 3.5);
await call("plate_undo");
assert.equal("glow" in (await rowOf(frame)), false);
await call("plate_redo");
assert.equal((await rowOf(frame)).glow, 3.5);
await call("model_place", { object: frame, glow: 0 });
assert.equal("glow" in (await rowOf(frame)), false);
await call("plate_undo");

// --- Saved, opened and duplicated.
assert.equal((await call("project_save", { name: "made.lime" })).ok, true);
const file = JSON.parse(readFileSync(join(workspace, "made.lime"), "utf8")) as { objects: { material?: unknown; glow?: number }[] };
assert.deepEqual(file.objects.map((row) => row.material), ["nothing", undefined, "brass"]);
assert.deepEqual(file.objects.map((row) => row.glow), [3.5, undefined, undefined]);
const other = new Session(fakeEngine());
assert.equal(((await other.call("project_open", { path: "made.lime" })) as Reply).ok, true);
assert.deepEqual(other.objects.map((obj) => obj.material), ["nothing", undefined, "brass"]);
const reopened = other.objects[0]!;
assert.deepEqual([reopened.glow, reopened.color, reopened.glass], [3.5, "#ffe9a6", true]);
await call("object_duplicate", { object: frame });
assert.equal(session.objects.filter((obj) => obj.glow === 3.5).length, 2);
await call("object_duplicate", { object: bob });
assert.equal(session.objects.filter((obj) => obj.material === "brass").length, 2);

// Together with a place and the switch, in one step.
const both = await call("object_place", { object: rod, centreX: 60, centreY: 60, dontPrint: true, material: "steel" });
assert.deepEqual([both.ok, both.dontPrint, both.material], [true, true, "steel"], show(both));
await call("plate_undo");
assert.deepEqual([(await rowOf(rod)).dontPrint, (await rowOf(rod)).material], [undefined, undefined]);

console.log("mcp part-material: ok");
