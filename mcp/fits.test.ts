/**
 * Two parts meant to be tight, over MCP (docs/plan-build-wins.md, W4): model_place {fit} says so once, and the crossing
 * check, "Can it go together?", a joint's sweep and an animation leave the pair out and say how many they left out. It is
 * one undo step, stays with the project, follows a rename, and joins the other assembly when two are merged.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleAnimation } from "../src/pose-anim.ts";
import type { Closure } from "../src/assembly.ts";
import { LOOSE_RING, rod, stl, tube } from "../src/take-apart-shapes.ts";
import { fakeEngine } from "./engine.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";

const workspace = (process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-fits-")));
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
};
type Reply = Record<string, unknown>;

const session = new Session(fakeEngine());
const call = (name: string, args: Reply = {}) => session.call(name, args) as Promise<Reply>;
const ids: Record<string, string> = {};
const add = async (name: string, positions: Float32Array) => {
  writeFileSync(join(workspace, `${name}.stl`), stl(positions));
  const reply = await call("mesh_import", { path: `${name}.stl` });
  if (reply.ok !== true) throw new Error(JSON.stringify(reply));
  ids[name] = String(reply.object);
  const part = session.find(ids[name]!)!;
  part.name = name;
  part.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
};
const rowOf = async (name: string) => ((await call("plate_list")).objects as Reply[]).find((row) => row.object === ids[name])!;

// The ring is pressed on the post: its hole is 5.6 mm, the post 6.
for (const [name, positions] of Object.entries({ ...LOOSE_RING, Ring: tube(2.8, 9, 37, 43) })) await add(name, positions);
const early = await call("model_place", { object: ids.Ring, fit: { to: ids.Dumbbell, kind: "pressed" } });
check("two parts that share no assembly are refused", early.ok === false && String(early.reason) === "Both parts of a fit are in one assembly.", early);
for (const name of ["Dumbbell", "Ring"]) await call("model_place", { object: ids[name], to: ids.Stand });

const before = await call("model_check", { object: ids.Ring, interference: true, crossingsOnly: true });
check("the pair crosses", (before.pairs as Reply[]).length === 1 && before.fitsLeftOut === undefined && String(before.note).includes("model_place {fit} says so once"), before);

const said = await call("model_place", { object: ids.Ring, fit: { to: "Dumbbell", kind: "pressed" } });
check("a fit is said by name, and in words", said.ok === true && JSON.stringify(said.fit) === JSON.stringify({ a: ids.Ring, b: ids.Dumbbell, names: ["Ring", "Dumbbell"], kind: "pressed" }) && said.note === "Ring and Dumbbell are pressed together. The crossing checks leave the pair out.", said);
check("both parts show it", JSON.stringify((await rowOf("Ring")).fits) === JSON.stringify([{ to: ids.Dumbbell, name: "Dumbbell", kind: "pressed" }]) && JSON.stringify((await rowOf("Dumbbell")).fits) === JSON.stringify([{ to: ids.Ring, name: "Ring", kind: "pressed" }]) && (await rowOf("Stand")).fits === undefined, await rowOf("Ring"));

const after = await call("model_check", { object: ids.Ring, interference: true });
check("the crossing check leaves it out and says so", (after.pairs as Reply[]).every((row) => row.verdict !== "crossing") && after.fitsLeftOut === 1 && String(after.note).endsWith("1 pair meant to be tight is left out."), after);
const apart = await call("model_check", { object: ids.Ring, assembly: true });
check("the pair is taken to come apart, and is no surprise", apart.together === true && apart.tight === undefined && apart.fits === 1 && String(apart.note).endsWith("1 pair meant to be tight is taken to come apart."), apart);

// An animation: the ring crosses the post on every frame, and nobody is told.
{
  const assembly = session.liveAssemblies()[0]!;
  const parts = assembly.members.map((row) => ({ object: row.object, name: session.find(row.object)!.name, positions: session.find(row.object)!.source as Float32Array }));
  const poseOf = (id: string) => session.find(id)?.modelPose;
  const spec = { fps: 4, keys: [{ t: 0 }, { t: 1 }] };
  const run = sampleAnimation(spec, assembly, poseOf, parts);
  check("an animation leaves the pair out on every frame", "frames" in run && run.warnings.length === 0 && run.fitsLeftOut === 1, "frames" in run ? { warnings: run.warnings, left: run.fitsLeftOut } : run);
  const { fits: _fits, ...unsaid } = assembly;
  const plain = sampleAnimation(spec, unsaid, poseOf, parts);
  check("which it reports when nobody has said so", "frames" in plain && plain.warnings.length === 1 && plain.fitsLeftOut === undefined, "frames" in plain ? plain.warnings : plain);
}

// Undo and redo, another kind, and the same kind again, which is no step.
await call("plate_undo");
check("undone in one step", session.liveAssemblies()[0]!.fits === undefined);
await call("plate_redo");
check("and done again", session.liveAssemblies()[0]!.fits?.length === 1);
const steps = session.plateUndo.length;
await call("model_place", { object: ids.Dumbbell, fit: { to: ids.Ring, kind: "pressed" } });
check("the same said again is no step", session.plateUndo.length === steps, [session.plateUndo.length, steps]);
const glued = await call("model_place", { object: ids.Dumbbell, fit: { to: ids.Ring, kind: "glued" } });
check("another kind takes its place, whichever part is named first", JSON.stringify((glued.fits as Reply[]).map((row) => row.kind)) === '["glued"]', glued);

// Kept in the project, and by the part, not by its name.
await call("object_select", { object: ids.Ring, name: "Collar" });
await call("project_save", { name: "pressed.lime" });
const again = new Session(fakeEngine());
const opened = await again.call("project_open", { path: "pressed.lime" }) as Reply;
check("saved, opened and renamed, it is still there", opened.ok === true && JSON.stringify(again.liveAssemblies()[0]!.fits) === JSON.stringify([{ a: ids.Ring, b: ids.Dumbbell, kind: "glued" }]), again.liveAssemblies()[0]?.fits ?? opened);

// Two assemblies made one: what the second held together comes along, its fits, loops and seats.
await add("Block", tube(2.8, 9, 100, 106));
await add("Peg", rod(3, 98, 110));
await call("model_place", { object: ids.Peg, to: ids.Block, assembly: "Second" });
await call("model_place", { object: ids.Peg, fit: { to: ids.Block, kind: "threaded" } });
const pin: Closure = { id: "loop_1", kind: "pin", a: { member: ids.Peg!, at: [0, 0, 98] }, b: { member: ids.Block!, at: [0, 0, 98] } };
session.assemblies = session.liveAssemblies().map((row) => (row.name === "Second" ? { ...row, closures: [pin] } : row));
const merged = await call("assembly_merge", { from: "Second", into: session.liveAssemblies()[0]!.name });
const one = session.liveAssemblies();
check("a merge keeps the fits and loops of both", merged.ok === true && one.length === 1 && one[0]!.fits?.map((row) => row.kind).join() === "glued,threaded" && one[0]!.closures?.length === 1, one);

const removed = await call("model_place", { object: ids.Peg, fit: { to: ids.Block, remove: true } });
check("taken back, the pair is looked at again", removed.ok === true && (removed.fits as Reply[]).length === 1 && removed.note === "The crossing checks look at this pair again.", removed);
const none = await call("model_place", { object: ids.Peg, fit: { to: ids.Block, remove: true } });
check("there is none to take back twice", none.ok === false && none.reason === "Peg and Block have no fit.", none);
await call("object_remove", { object: ids.Ring });
check("a part that goes takes its fits along", session.liveAssemblies()[0]!.fits === undefined, session.liveAssemblies()[0]!.fits);

const refused: Reply[] = [{ to: ids.Peg, kind: "pressed" }, { to: ids.Block }, { to: ids.Block, kind: "pressed", remove: true }, { to: "obj_99", kind: "pressed" }];
for (const fit of refused) {
  const reply = await call("model_place", { object: ids.Peg, fit });
  check(`${JSON.stringify(fit)} is refused`, reply.ok === false, reply);
}
for (const bad of [{ kind: "pressed" }, { to: "a", kind: "welded" }, { to: "a", remove: false }, "pressed"]) check(`the schema refuses ${JSON.stringify(bad)}`, validateTool("model_place", { object: "obj_1", fit: bad }) !== null);
const mixed = await call("model_place", { object: ids.Peg, x: 1, fit: { to: ids.Block, kind: "pressed" } });
check("a fit is given on its own", mixed.ok === false && mixed.reason === "Give fit on its own.", mixed);

if (failed) {
  console.error(`${failed} fits checks failed`);
  process.exit(1);
}
console.log("fits: ok");
process.exit(0);
