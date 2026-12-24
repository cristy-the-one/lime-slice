/**
 * A recipe rerun followed by a placement of another assembly member, and what a rerun does with loops: the recipe's own
 * come back, and one added by hand is lost only with a word (it went silently up to 8.11.0).
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";

const rootDir = fileURLToPath(new URL("..", import.meta.url));
if (!process.env.LIME_OCCT_BRIDGE || !existsSync(process.env.LIME_OCCT_BRIDGE) || !engineCandidates(rootDir).some(existsSync) || !findLust()) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") throw new Error("recipe assembly rerun needs LIME_OCCT_BRIDGE, lime-mcp-engine, and LIME_LUST");
  console.log("recipe assembly rerun: skipped (needs lust and native engine)");
  process.exit(0);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-recipe-assembly-"));
const session = new Session(loadEngineWorker(rootDir));
const source = `
use lime_recipe::{ops, Json, Session};
fn main() {
    let mut s = Session::start();
    let height = s.param_f64("height", 10.0);
    let root = s.solid_new(ops::cuboid(4.0, 4.0, 4.0)).unwrap();
    let cap = s.solid_new(ops::cuboid(2.0, 2.0, 2.0)).unwrap();
    s.call("model_place", Json::obj().set("object", cap.object.as_str()).set("z", height)).unwrap();
    let other = s.solid_new(ops::cuboid(2.0, 2.0, 2.0)).unwrap();
    s.done(&root);
}
`;
const first = await session.call("recipe_run", { source, name: "assembly-rerun" });
if (first.ok !== true || !Array.isArray(first.created) || first.created.length !== 3) throw new Error(`initial recipe failed: ${JSON.stringify(first)}`);
const [root, cap, other] = first.created as string[];
for (const object of [cap!, other!]) {
  const joined = await session.call("model_place", { object, to: root });
  if (joined.ok !== true) throw new Error(`join failed: ${JSON.stringify(joined)}`);
}
const childMade = await session.call("solid_new", { primitive: "box", dx: 1, dy: 1, dz: 1 });
const child = String(childMade.object);
const childJoined = await session.call("model_place", { object: child, to: cap });
if (childJoined.ok !== true) throw new Error(`child join failed: ${JSON.stringify(childJoined)}`);
const rerun = await session.call("recipe_run", { object: root, params: { height: 20 } });
if (rerun.ok !== true || session.find(cap!)?.modelPose.t[2] !== 20) throw new Error(`rerun failed: ${JSON.stringify(rerun)}`);
const moved = await session.call("model_place", { object: other, x: 3 });
if (moved.ok !== true || session.find(cap!)?.modelPose.t[2] !== 20 || session.find(child)?.modelPose.t[2] !== 0) throw new Error(`unrelated member moved after placement: ${JSON.stringify(moved)}; cap z=${session.find(cap!)?.modelPose.t[2]}, child z=${session.find(child)?.modelPose.t[2]}`);

// Bars on a frame, hinged at one place and pinned together in pairs. `close` says which pairs the recipe pins itself.
const pinned = `
use lime_recipe::{ops, Json, Session};
fn main() {
    let mut s = Session::start();
    let n = s.param_u32("n", 3) as usize;
    let close = s.param_u32("close", 0) as usize;
    let root = s.solid_new(Json::obj().set("primitive", "box").set("name", "Frame").set("dx", 4.0).set("dy", 4.0).set("dz", 4.0)).unwrap();
    for k in 0..n {
        let mut pair = Vec::new();
        for side in ["Rod", "Wing"] {
            let bar = s.solid_new(Json::obj().set("primitive", "box").set("name", format!("{side} {}", k + 1).as_str()).set("dx", 2.0).set("dy", 2.0).set("dz", 2.0)).unwrap();
            s.attach(&bar, &root, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]).unwrap();
            s.hinge(&bar, [0.0, 0.0, 0.0], [0.0, 1.0, 0.0]).unwrap();
            pair.push(bar);
        }
        if k < close { s.close_loop(&pair[0], [5.0, 0.0, 0.0], &pair[1], [5.0, 0.0, 0.0]).unwrap(); }
    }
    s.done(&root);
}
`;
const point = [5, 0, 0];
const handle = (name: string) => session.objects.find((row) => row.name === name)!.id;
const loops = () => session.liveAssemblies().flatMap((row) => row.closures ?? []).map((row) => [row.a.member, row.b.member].map((id) => session.find(id)?.name).join("-")).sort();
const pin = (a: string, b: string) => session.call("model_place", { object: handle(a), loop: { to: handle(b), at: point, toAt: point } });
const warned = (reply: Record<string, unknown>) => ((reply.warnings ?? []) as unknown[]).filter((row) => typeof row === "string" && row.includes("loop")).join(" | ");
const same = (label: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const again = async (params: Record<string, number>) => {
  const reply = await session.call("recipe_run", { source: pinned, name: "pinned", object: handle("Frame"), params });
  if (reply.ok !== true) throw new Error(`pinned rerun failed: ${JSON.stringify(reply)}`);
  return reply;
};
await session.call("project_create", { discard: true });
const built = await session.call("recipe_run", { source: pinned, name: "pinned", params: { n: 3, close: 1 } });
if (built.ok !== true) throw new Error(`pinned recipe failed: ${JSON.stringify(built)}`);
same("the recipe closes its own loop", loops(), ["Rod 1-Wing 1"]);
let reply = await again({ n: 3, close: 1 });
same("a rerun closes it again", loops(), ["Rod 1-Wing 1"]);
same("with nothing to warn of", warned(reply), "");
// One more between two parts of the recipe, and one from a part made by hand.
if ((await pin("Rod 2", "Wing 2")).ok !== true) throw new Error("the loop by hand was refused");
await session.call("solid_new", { name: "Hand", primitive: "box", dx: 1, dy: 1, dz: 1 });
await session.call("model_place", { object: handle("Hand"), to: handle("Frame") });
await session.call("model_place", { object: handle("Hand"), joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } });
if ((await pin("Hand", "Wing 3")).ok !== true) throw new Error("the loop from outside was refused");
same("three loops before the rerun", loops(), ["Hand-Wing 3", "Rod 1-Wing 1", "Rod 2-Wing 2"]);
reply = await again({ n: 3, close: 1 });
same("the loop to the part made by hand stays", loops(), ["Hand-Wing 3", "Rod 1-Wing 1"]);
same("the one the recipe does not close is named", warned(reply), "The rerun dropped a loop the recipe does not close: Rod 2 to Wing 2. Close it in the recipe (s.close_loop), or again with model_place {loop}.");
// The recipe takes that loop over: nothing is lost.
if ((await pin("Rod 2", "Wing 2")).ok !== true) throw new Error("the loop by hand was refused");
reply = await again({ n: 3, close: 2 });
same("the recipe closes it itself now", loops(), ["Hand-Wing 3", "Rod 1-Wing 1", "Rod 2-Wing 2"]);
same("so there is no warning", warned(reply), "");
// Two units fewer: their own loops go with their parts, which the reply names; the hand's partner is one of them.
reply = await again({ n: 1, close: 1 });
same("only the first unit is left", loops(), ["Rod 1-Wing 1"]);
same("the hand's loop is named, the recipe's own are not", warned(reply), "The rerun dropped a loop the recipe does not close: Hand to Wing 3. Close it in the recipe (s.close_loop), or again with model_place {loop}.");
console.log("recipe assembly rerun: ok");
process.exit(0);
