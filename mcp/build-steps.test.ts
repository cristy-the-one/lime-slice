/**
 * An assembly's build steps over MCP (docs/plan-build-wins.md, W5): `export {format: "steps"}` writes the page the window
 * writes, and `pose_animate {buildSteps}` plays them as a script that can be kept and corrected. The script and the window's
 * own playback are two writings of one thing, so their frames are compared. Fake engine; the script needs real lust
 * (LIME_LUST, LIME_RECIPE_REQUIRED=1 in CI).
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberNamesOf } from "../src/anim-members.ts";
import { assemblySize, buildAnimation, buildParts, buildSteps, alikeOf } from "../src/build-steps.ts";
import { sampleAnimation, type AnimationFrame } from "../src/pose-anim.ts";
import { apartFits } from "../src/fits.ts";
import { box, joined, LOCKED_RING, rod, stl } from "../src/take-apart-shapes.ts";
import { takeApart } from "../src/take-apart.ts";
import { fakeEngine } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";
import { type Reply } from "./test-kit.ts";

const workspace = (process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-build-")));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-build-lib-"));
const session = new Session(fakeEngine());
const call = async (name: string, args: Reply) => {
  assert.equal(validateTool(name, args), null, `${name} ${JSON.stringify(args)}`);
  return (await session.call(name, args)) as Reply;
};

/** The parts linked to the first where they stand, and their handles by name. */
async function made(shapes: Record<string, Float32Array>): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const [name, positions] of Object.entries(shapes)) {
    const file = `${name.replace(/\W/g, "-")}.stl`;
    writeFileSync(join(workspace, file), stl(positions));
    const reply = await call("mesh_import", { path: file });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    ids[name] = String(reply.object);
    assert.equal((await call("object_select", { object: ids[name], name })).ok, true);
    // Where the file put it, whatever the import did to sit it on the bed.
    session.find(ids[name]!)!.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  }
  const [first, ...rest] = Object.values(ids);
  for (const id of rest) assert.equal((await call("model_place", { object: id, to: first })).ok, true);
  return ids;
}
const moved = (p: Float32Array, x: number, y: number, z = 0) => p.map((v, i) => v + [x, y, z][i % 3]!);

// A hub with its grub screw goes into a cup as one; two like pins and a knob go on a plate beside it.
const hub = joined(box([3, -8, 0], [9, -1.5, 10]), box([3, 1.5, 0], [9, 8, 10]), box([3, -1.5, 0], [9, 1.5, 3.5]), box([3, -1.5, 6.5], [9, 1.5, 10]), box([-9, -8, 0], [-3, 8, 10]), box([-3, 3, 0], [3, 8, 10]), box([-3, -8, 0], [3, -3, 10]));
const cup = joined(box([-14, -14, -6], [60, 14, -2]), box([-14, -14, -2], [-10, 14, 14]), box([10, -14, -2], [14, 14, 14]), box([-10, 10, -2], [10, 14, 14]), box([-10, -14, -2], [10, -10, 14]), box([-3, -3, -2], [3, 3, 12]));
const ids = await made({ Cup: cup, Hub: hub, "Grub \"M3\"": moved(box([3, -1.4, -1.4], [9, 1.4, 1.4]), 0, 0, 5), "Pin 1": moved(rod(2, -2, 9), 25, 0), "Pin 2": moved(rod(2, -2, 9), 45, 0), Knob: moved(rod(5, -2, 4), 35, 0) });
session.find(ids.Knob!)!.dontPrint = true;
assert.equal((await call("object_place", { object: ids.Knob, material: "brass" })).ok, true);

const asked = await call("model_check", { object: ids.Cup, assembly: true });
const says = (asked.steps as { says: string }[]).map((step) => step.says);
assert.ok(says.includes("On the side, start with Hub.") && says.includes("Slide 2 × Pin onto Cup, from above."), says.join(" "));
assert.equal(says.length, 6, says.join(" "));

// The page: everything in one file, and the reply has its parts list.
// A part for show, a beam of light right through the cup, is no step, no part of the list and in nobody's way.
writeFileSync(join(workspace, "Beam.stl"), stl(rod(1, -30, 60)));
const beam = String((await call("mesh_import", { path: "Beam.stl" })).object);
session.find(beam)!.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [12, 0, 0] };
assert.equal((await call("model_place", { object: beam, to: ids.Cup })).ok, true);
const crossing = async () => ((await call("model_check", { object: ids.Cup, interference: true })).pairs as { a: string; b: string; verdict: string }[]).filter((row) => row.verdict === "crossing" && [row.a, row.b].includes(beam)).length;
assert.ok((await crossing()) > 0, "made of something, it runs into the cup");
assert.equal((await call("object_place", { object: beam, material: "nothing" })).ok, true);
assert.equal(await crossing(), 0);
const without = await call("model_check", { object: ids.Cup, assembly: true });
assert.deepEqual([without.parts, without.steps], [6, asked.steps], "the build is the one without it");
const weight = await call("model_mass", { object: beam, part: true });
assert.ok(weight.ok === false && /made of nothing/.test(String(weight.reason)), JSON.stringify(weight));
const bare = await call("export", { scope: "assembly", format: "steps", object: ids.Hub, name: "with-beam" });
assert.ok(bare.parts === 6 && !readFileSync(String(bare.path), "utf8").includes("Beam"), JSON.stringify(bare));
assert.equal((await call("object_remove", { object: beam })).ok, true);
const page = await call("export", { scope: "assembly", format: "steps", object: ids.Hub, name: "cup" });
assert.equal(page.ok, true, JSON.stringify(page));
assert.ok(String(page.path).endsWith("cup.html") && existsSync(String(page.path)));
assert.equal(page.parts, 6);
assert.equal(page.steps, 6);
const list = page.list as { name: string; count: number; made: string; gramsEach: number }[];
assert.deepEqual(list.map((row) => [row.name, row.count]).sort(), [["Cup", 1], ["Grub \"M3\"", 1], ["Hub", 1], ["Knob", 1], ["Pin", 2]]);
const knob = list.find((row) => row.name === "Knob")!;
assert.equal(knob.made, "Not printed, brass");
assert.ok(Math.abs(knob.gramsEach - Math.PI * 25 * 6 * 8.5 / 1000) < 0.05, String(knob.gramsEach));
const html = readFileSync(String(page.path), "utf8");
assert.equal(html.match(/<img src="data:image\/png;base64,/g)!.length, 1 + list.length + 6);
assert.ok(!/<script|<link|https?:/.test(html), "the page needs nothing else");
assert.ok(html.includes("Grub &#34;M3&#34;") && !html.includes('Grub "M3"'), "a name is text, never markup");
for (const said of says) assert.ok(html.includes(said.replace(/"/g, "&#34;")), said);
const framed = await call("export", { scope: "assembly", format: "steps", object: ids.Hub, name: "x.html", frame: { animation: "wave", t: 0 } });
assert.ok(framed.ok === false && String(framed.reason).includes("as it stands"), JSON.stringify(framed));
for (const scope of ["part", "plate-assembled"]) assert.equal((await call("export", { scope, format: "steps", name: "x.html" })).ok, false, scope);

// Nothing comes apart: said, and no file.
const lockedIds = await made(LOCKED_RING);
const pair = await made({ "Link 1": LOCKED_RING.Dumbbell, "Link 2": LOCKED_RING.Ring });
const stuck = await call("export", { scope: "assembly", format: "steps", object: pair["Link 1"], name: "stuck.html" });
assert.ok(stuck.ok === false && String(stuck.reason).startsWith("No part of this assembly comes off") && !existsSync(join(workspace, "stuck.html")), JSON.stringify(stuck));
assert.equal((await call("export", { scope: "assembly", format: "steps", object: lockedIds.Ring, name: "ring.html" })).ok, true, "a locked pair is one piece of the rest");

if (!findLust()) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") throw new Error("lust is required");
  console.log("build-steps over MCP: ok, the script skipped (set LIME_LUST)");
  process.exit(0);
}
// The script plays, touches nothing, and is the window's own playback, frame for frame.
const played = await call("pose_animate", { object: ids.Cup, buildSteps: true, keep: { title: "Cup build" } });
assert.equal(played.ok, true, JSON.stringify(played));
assert.equal(played.warnings, undefined, JSON.stringify(played.warnings));
assert.equal((played.kept as { id?: string }).id, "cup-build", JSON.stringify(played.kept));
const assembly = session.liveAssemblies().find((row) => row.members.some((member) => member.object === ids.Cup))!;
const parts = assembly.members.map(({ object }) => { const part = session.find(object)!; return { id: object, object, name: part.name, positions: part.source, pose: part.modelPose }; });
const known = buildParts(parts);
const steps = buildSteps(takeApart(parts, { ...apartFits(assembly), alike: alikeOf(known) }), assembly, known)!;
const { animation } = buildAnimation(steps, memberNamesOf(assembly.members, (id) => session.find(id)?.name), assemblySize(parts));
const ours = sampleAnimation(animation, assembly, (id) => session.find(id)?.modelPose, parts, { interference: false });
assert.ok("frames" in ours);
assert.equal(played.frames, ours.frames.length);
const { runAnimation } = await import("./animation-run.ts");
const { buildStepsScript } = await import("./session/together.ts");
const script = await buildStepsScript(session, assembly);
assert.ok("source" in script, JSON.stringify(script));
// Filmed on the finished assembly with a little room: the cup is 74 mm long.
assert.ok(Math.abs(script.fit.max[0]! - script.fit.min[0]! - 74 * 1.2) < 0.01, JSON.stringify(script.fit));
const run = await runAnimation(session.recipeHost!, script.source, {}, assembly, (id) => session.find(id)?.modelPose, parts);
assert.ok(run.ok, JSON.stringify(run));
/** What a frame shows and where, to a hundredth of a millimetre: the script's table is written to that. */
const shown = (frame: AnimationFrame) => [...frame.poses].filter(([id]) => !frame.hidden?.has(id));
let most = 0;

for (const [k, frame] of run.result.frames.entries()) {
  const mine = shown(ours.frames[k]!), theirs = shown(frame);
  assert.deepEqual(theirs.map(([id]) => id), mine.map(([id]) => id), `frame ${k} shows other parts`);
  for (const [i, [, pose]] of theirs.entries()) most = Math.max(most, ...pose.t.map((v, axis) => Math.abs(v - mine[i]![1].t[axis]!)));
}
assert.ok(most < 0.01, `the script and the window differ by ${most} mm`);
const film = await call("pose_animate", { object: ids.Cup, buildSteps: true, params: { seconds: 0.2, fps: 10 }, longEdge: 160, out: { gif: "cup.gif" } });
assert.ok(film.ok === true && existsSync(join(workspace, "cup.gif")), JSON.stringify(film).slice(0, 400));
// Kept, it plays again by its name, and a frame of it is the assembly so far.
const again = await call("pose_animate", { object: ids.Cup, plugin: "cup-build", params: { seconds: 1 } });
assert.ok(again.ok === true && Number(again.frames) < Number(played.frames), JSON.stringify(again).slice(0, 300));
const two = await call("pose_animate", { object: ids.Cup, buildSteps: true, plugin: "cup-build" });
assert.equal(two.ok, false);
console.log("build-steps over MCP: ok");
process.exit(0);
