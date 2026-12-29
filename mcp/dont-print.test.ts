/**
 * "Don't print" over MCP (docs/plan-dont-print.md, P1). The stand-in engine checks the slice request, which decides the
 * G-code: a plate with one part switched off sends the request of the same plate with that part removed. The real engine,
 * when this checkout has built it, checks the G-code itself.
 */
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { sampleAnimation } from "../src/pose-anim.ts";
import { bearingParamsOfTree } from "../src/pose-bearings.ts";
import { buildSpinAnimation } from "../src/pose-spin.ts";
import { engineCandidates, fakeEngine, loadEngineWorker, type Engine } from "./engine.ts";
import { Session } from "./session.ts";
import { type Reply } from "./test-kit.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-dont-print-"));
process.env.LIME_MCP_WORKSPACE = workspace;

const sample = (name: string) => fileURLToPath(new URL(`../samples/${name}.stl`, import.meta.url));

async function plate(engine: Engine) {
  const session = new Session(engine);
  const call = (name: string, args: unknown = {}) => session.call(name, args) as Promise<Reply>;
  const ids: string[] = [];
  for (const [name, x] of [["calibration_cube_20mm", 50], ["overhang_ledge", 100], ["calibration_cube_20mm", 150]] as const) {
    const made = await call("mesh_import", { path: sample(name) });
    ids.push(String(made.object));
    assert.equal((await call("object_place", { object: made.object, centreX: x, centreY: 100 })).ok, true);
  }
  return { session, call, ids: ids as [string, string, string] };
}
const rowOf = async (call: (name: string, args?: unknown) => Promise<Reply>, id: string) => ((await call("plate_list")).objects as Reply[]).find((row) => row.object === id)!;

const engine = fakeEngine();
const { session, call, ids: [a, b, c] } = await plate(engine);

// Set, report, undo, redo, copy.
const set = await call("object_place", { object: b, dontPrint: true });
assert.equal(set.dontPrint, true, JSON.stringify(set));
assert.equal((await rowOf(call, b)).dontPrint, true);
assert.equal("dontPrint" in (await rowOf(call, a)), false, "a part that prints says nothing");
const undone = await call("plate_undo");
assert.equal(undone.ok, true);
assert.match(JSON.stringify(undone), /Don't print/, "one step, named");
assert.equal("dontPrint" in (await rowOf(call, b)), false);
assert.equal((await call("plate_redo")).ok, true);
assert.equal((await rowOf(call, b)).dontPrint, true);

// The plate's slice is the slice of the plate without the part, whichever part is selected.
await call("object_select", { object: b });
const sliced = await call("slice_start", { scope: "plate" });
assert.deepEqual(sliced.sliced, [a, c], JSON.stringify(sliced));
assert.equal((sliced.notPrinted as string[]).length, 1);
const done = await call("slice_wait", { job: sliced.job });
assert.deepEqual(done.notPrinted, sliced.notPrinted, "the finished slice names it too");
const body = engine.lastSlice;
const removed = fakeEngine();
const other = await plate(removed);
assert.equal((await other.call("object_remove", { object: other.ids[1] })).ok, true);
await other.call("object_select", { object: other.ids[0] });
const plain = await other.call("slice_start", { scope: "plate" });
assert.equal(plain.ok, true);
assert.equal("notPrinted" in plain, false);
assert.equal(body, removed.lastSlice, "the same request as with the part removed");

// Moving the part leaves the slice current; switching it does not.
assert.equal((await call("object_place", { object: b, centreX: 100, centreY: 60 })).ok, true);
assert.equal((await call("gcode_summary", { job: sliced.job })).ok, true, "a part that is not printed may move");
await call("object_place", { object: b, dontPrint: false });
assert.equal((await call("gcode_summary", { job: sliced.job })).code, "stale-slice", "a part that prints again is not in that slice");
await call("object_place", { object: b, dontPrint: true });

// That part on its own is refused, with the way back.
await call("object_select", { object: b });
for (const scope of [undefined, "object"]) {
  const refused = await call("slice_start", { cancelRunning: true, ...(scope ? { scope } : {}) });
  assert.equal(refused.code, "not-printed", JSON.stringify(refused));
  assert.match(String(refused.next), new RegExp(`object_place \\{object: "${b}", dontPrint: false\\}`));
}

// Bed checks and Arrange leave it out.
await call("object_place", { object: b, centreX: 50, centreY: 100 });
assert.deepEqual((await rowOf(call, a)).notes, [], "it lies over another part: no warning");
assert.deepEqual((await rowOf(call, b)).notes, []);
await call("object_place", { object: b, centreX: -300, centreY: 100 });
assert.deepEqual((await rowOf(call, b)).notes, [], "off the bed: no warning");
const stood = { ...session.find(b)!.offset };
const arranged = await call("plate_arrange", {});
assert.equal(arranged.fits, true, JSON.stringify(arranged));
assert.deepEqual((arranged.moved as Reply[]).map((row) => row.object), [a, c]);
assert.deepEqual(session.find(b)!.offset, stood);

// The print layout leaves it out and says so; the part by name is written.
const layout = await call("export", { scope: "plate-print", format: "3mf", name: "layout" });
assert.deepEqual((layout.written as Reply[]).map((row) => row.object), [a, c], JSON.stringify(layout));
assert.equal((layout.notPrinted as string[]).length, 1);
assert.match(String(layout.note), /Left out, set to Don't print/);
const stl = await call("export", { scope: "plate-print", format: "stl", name: "layout" });
assert.match(String(stl.note), /^Wrote 2 objects/);
const part = await call("export", { scope: "part", format: "stl", name: "bought", object: b });
assert.equal(part.ok, true, JSON.stringify(part));

// Saved and opened again; duplicated.
assert.equal((await call("project_save", { name: "off.lime" })).ok, true);
const file = JSON.parse(readFileSync(join(workspace, "off.lime"), "utf8")) as { objects: { id: string; dontPrint?: true }[] };
assert.deepEqual(file.objects.map((row) => row.dontPrint), [undefined, true, undefined]);
const again = new Session(fakeEngine());
assert.equal((await again.call("project_open", { path: "off.lime" })).ok, true);
assert.deepEqual(again.objects.map((obj) => obj.dontPrint), [undefined, true, undefined]);
const copy = await call("object_duplicate", { object: b });
assert.equal(session.objects.filter((obj) => obj.dontPrint).length, 2, JSON.stringify(copy));

// Every part off: the same sentence as the window's, for the slice and the print layout.
for (const obj of session.objects) await call("object_place", { object: obj.id, dontPrint: true });
for (const [tool, args] of [["slice_start", { scope: "plate" }], ["slice_start", {}], ["export", { scope: "plate-print", format: "3mf", name: "none" }], ["export", { scope: "plate-print", format: "stl", name: "none" }]] as const) {
  const none = await call(tool, args);
  assert.equal(none.code, "not-printed", `${tool}: ${JSON.stringify(none)}`);
  assert.equal(none.reason, "Every part is set to Don't print.");
}

// solid_new takes it.
const solid = await call("solid_new", { primitive: "box", dx: 10, dy: 10, dz: 10, dontPrint: true });
assert.equal(solid.dontPrint, true, JSON.stringify(solid));
assert.equal(session.find(String(solid.object))?.dontPrint, true);
const usual = await call("solid_new", { primitive: "box", dx: 10, dy: 10, dz: 10 });
assert.equal(session.find(String(usual.object))?.dontPrint, undefined);

// A shaft in a seated 608: with the bearing switched off, the joint, the seat, the frames and the exports are the same.
{
  const rig = new Session(fakeEngine());
  const run = (name: string, args: Record<string, unknown>) => rig.call(name, args) as Promise<Reply>;
  const housing = String((await run("solid_new", { primitive: "box", name: "Housing", dx: 60, dy: 40, dz: 20 })).object);
  const bearing = String((await run("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Bearing" })).object);
  const shaft = String((await run("solid_new", { primitive: "cylinder", name: "Shaft", radius: 4, height: 30 })).object);
  await run("object_place", { object: bearing, dontPrint: false });
  await run("model_place", { object: housing, x: 0, y: 0, z: 0 });
  await run("model_place", { object: bearing, to: housing, x: 0, y: 0, z: 5, assembly: "Drive" });
  await run("model_place", { object: shaft, to: housing, x: 0, y: 0, z: 0 });
  const seated = await run("model_place", { bearing: { bearing, inner: shaft } });
  const hinge = seated.makeHinge as { tool: string; input: Record<string, unknown> };
  assert.equal((await run(hinge.tool, hinge.input)).ok, true, JSON.stringify(seated));
  const read = async (tag: string) => {
    const assembly = rig.liveAssemblies()[0]!;
    const parts = assembly.members.map((member) => ({ object: member.object, name: rig.find(member.object)!.name, bearing: bearingParamsOfTree(rig.find(member.object)!.tree) }));
    const spin = buildSpinAnimation(assembly, shaft, 60, parts);
    assert.ok(!("reason" in spin));
    const sampled = sampleAnimation(spin, assembly, (id) => rig.find(id)?.modelPose, parts, { interference: false });
    assert.ok(!("issues" in sampled));
    const files: Record<string, string> = {};
    for (const format of ["step", "glb"]) {
      const out = await run("pose_export", { assembly: "Drive", format, path: `${tag}.${format}` });
      assert.equal(out.ok, true, JSON.stringify(out));
      // A STEP header carries its own name and the time it was written.
      files[format] = readFileSync(String(out.path), "latin1").replace(/FILE_NAME\([\s\S]*?\);/, "");
    }
    return { assemblies: structuredClone(rig.liveAssemblies()), frames: sampled.frames, files };
  };
  const printing = await read("on");
  assert.ok(printing.frames.length > 1 && printing.frames.at(-1)!.bearings?.has(bearing), "the bearing turns in the animation");
  assert.equal((await run("object_place", { object: bearing, dontPrint: true })).ok, true);
  assert.deepEqual(await read("off"), printing);
}

// --- P2 (D4). Springs and reference bearings start with it on; nothing after that changes it.
{
  const shop = new Session(fakeEngine());
  const run = (name: string, args: Record<string, unknown> = {}) => shop.call(name, args) as Promise<Reply>;
  const off = (id: unknown) => shop.find(String(id))?.dontPrint === true;
  const part = { primitive: "part" };
  const b608 = { ...part, partKind: "bearing", nominal: "608" };
  const spring = { ...part, partKind: "spring", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 };
  for (const [name, args, bought] of [
    ["608", b608, true],
    ["spring", spring, true],
    ["printed 608", { ...b608, variant: "print", clearance: 0.2 }, false],
    ["nut", { ...part, partKind: "nut", nominal: "M5" }, false],
    ["box", { primitive: "box", dx: 5, dy: 5, dz: 5 }, false],
    ["608 to print", { ...b608, dontPrint: false }, false],
  ] as const) {
    const made = await run("solid_new", { ...args, name });
    assert.equal(made.ok, true, `${name}: ${JSON.stringify(made)}`);
    assert.equal(off(made.object), bought, name);
    assert.equal(made.dontPrint === true, bought, `${name}: the reply says so`);
    if (bought) assert.match(String(made.note), /Usually bought, so it is not printed\. object_place \{object:"obj_\d+", dontPrint:false\} prints it\.$/);
    else assert.ok(!String(made.note ?? "").includes("Usually bought"));
  }
  const built = await run("model_build", { base: b608, ops: [], name: "Built 608" });
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.ok(off(built.object) && built.dontPrint === true, JSON.stringify(built));

  // Switched on by the person, then edited: it stays on. A seat cut makes no part and switches nothing.
  const kept = String(built.object);
  await run("object_place", { object: kept, dontPrint: false });
  const edited = await run("model_build", { object: kept, base: b608, ops: [{ kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 30, dz: 2, corner: [0, 0, 5] }] });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.ok(edited.object === kept && !("dontPrint" in edited), JSON.stringify(edited));
  assert.equal(off(kept), false, "an edit leaves the switch alone");
  const housing = String((await run("solid_new", { primitive: "box", dx: 60, dy: 60, dz: 16 })).object);
  const count = shop.objects.length;
  const cut = await run("model_apply", { object: housing, probe: true, op: { kind: "boolean", op: "cut", ...b608, seat: "press", allowance: 0.1, corner: [-11, -11, 9] } });
  assert.equal(cut.ok, true, JSON.stringify(cut));
  assert.ok(shop.objects.length === count && !off(housing));

  // D5. A bearing saved with no flag, as every 7.11.0 project has it, opens printing.
  const saved = await run("project_save", { name: "old-bearing" });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const opened = new Session(fakeEngine());
  const reply = await (opened.call("project_open", { path: String(saved.path) }) as Promise<Reply>);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const switches = (s: Session) => s.objects.map((obj) => [obj.name, obj.dontPrint === true]);
  assert.deepEqual(switches(opened), switches(shop));
  assert.equal(opened.find(kept)?.dontPrint, undefined);
}

const root = fileURLToPath(new URL("..", import.meta.url));
if (!engineCandidates(root).some((path) => existsSync(path))) console.log("dont-print: the real engine is not built here; its G-code was not compared");
else {
  const gcode = async (off: boolean, name: string) => {
    const { call: run, ids } = await plate(loadEngineWorker(root));
    assert.equal((await run(off ? "object_place" : "object_remove", { object: ids[1], ...(off ? { dontPrint: true } : {}) })).ok, true);
    let reply = await run("slice_start", { scope: "plate", wait: true });
    while (reply.status === "running") reply = await run("slice_wait", { job: reply.job });
    assert.equal(reply.status, "done", JSON.stringify(reply));
    const written = await run("gcode_export", { name, now: "2026-01-01T00:00:00Z" });
    assert.equal(written.ok, true, JSON.stringify(written));
    return String(written.sha256);
  };
  assert.equal(await gcode(true, "off"), await gcode(false, "removed"), "the same G-code, byte for byte");
  console.log("dont-print: the real engine writes the same G-code");
}
console.log("dont-print over MCP: ok");
process.exit(0);
