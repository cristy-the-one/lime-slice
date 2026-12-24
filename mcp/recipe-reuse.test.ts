/**
 * A recipe run again builds only what changed (docs/plan-build-wins.md, W1): a step asked for after the same history as
 * before is handed back by the modeler, the parts are what a fresh build gives, and another project starts from nothing.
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
  if (process.env.LIME_RECIPE_REQUIRED === "1") throw new Error("recipe reuse needs LIME_OCCT_BRIDGE, lime-mcp-engine, and LIME_LUST");
  console.log("recipe reuse: skipped (needs lust and native engine)");
  process.exit(0);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-recipe-reuse-"));
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}: ${detail}`);
};

// A plate with a row of holes, the third one `wide`; two like pins; and a cap with a pin fused into it.
const source = `
use lime_recipe::{ops, Json, Session};
fn pin(s: &mut Session, name: &str, tall: f64) -> lime_recipe::Part {
    let p = s.solid_new(Json::obj().set("primitive", "cylinder").set("name", name).set("radius", 2.0).set("height", tall)).unwrap();
    s.apply(&p, Json::obj().set("kind", "boolean").set("op", "cut").set("primitive", "box").set("corner", vec![-3.0, -0.4, tall - 1.0]).set("dx", 6.0).set("dy", 0.8).set("dz", 2.0)).unwrap();
    let _ = s.bounds(&p).unwrap();
    p
}
fn main() {
    let mut s = Session::start();
    let wide = s.param_f64("wide", 2.0);
    let plate = s.solid_new(Json::obj().set("primitive", "box").set("name", "Plate").set("dx", 60.0).set("dy", 20.0).set("dz", 5.0)).unwrap();
    for k in 0..5 {
        let r = if k == 2 { wide } else { 1.5 };
        s.apply(&plate, Json::obj().set("kind", "boolean").set("op", "cut").set("primitive", "cylinder").set("centre", vec![-20.0 + 10.0 * k as f64, 0.0, 2.5]).set("radius", r).set("height", 20.0)).unwrap();
        let _ = s.bounds(&plate).unwrap();
    }
    pin(&mut s, "Pin 1", 12.0);
    pin(&mut s, "Pin 2", 12.0);
    let cap = s.solid_new(Json::obj().set("primitive", "box").set("name", "Cap").set("dx", 10.0).set("dy", 10.0).set("dz", 3.0)).unwrap();
    let tool = pin(&mut s, "Stud", 9.0);
    s.apply(&cap, Json::obj().set("kind", "join").set("op", "fuse").set("toolObject", tool.object.as_str())).unwrap();
    s.done(&plate);
}
`;
type Reply = Record<string, unknown>;
const reuse = (reply: Reply) => (reply.reused ?? { steps: 0, of: 0 }) as { steps: number; of: number };

/** Every part of the plate by name: its size, faces, edges and steps. */
async function parts(session: Session): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const obj of session.objects) {
    const said = await session.call("model_describe", { object: obj.id }) as Reply;
    const history = await session.call("model_history", { object: obj.id, limit: 100 }) as Reply;
    out[obj.name] = JSON.stringify([said.volumeMm3, said.faces, said.edges, said.bounds, (history.nodes as unknown[]).length]);
  }
  return out;
}
const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

const session = new Session(loadEngineWorker(rootDir));
const run = async (args: Reply) => {
  const reply = await session.call("recipe_run", args) as Reply;
  if (reply.ok !== true) throw new Error(`the recipe failed: ${JSON.stringify(reply)}`);
  return reply;
};
const first = await run({ source, name: "reuse" });
const made = await parts(session);
check("the parts are there", ["Cap", "Pin 1", "Pin 2", "Plate"].every((name) => name in made), JSON.stringify(Object.keys(made)));
check("the second of two like pins is not built", reuse(first).steps === 2, JSON.stringify(first.reused));

const again = await run({ object: String(first.object) });
check("a run again with nothing changed builds nothing", reuse(again).steps === reuse(again).of && reuse(again).of > 10, JSON.stringify(again.reused));
check("and gives the same parts", same(made, await parts(session)), JSON.stringify([made, await parts(session)]));

// The third hole is another size: the plate goes on from its second, and no other part is built.
const wider = await run({ object: String(first.object), params: { wide: 2.5 } });
const changed = await parts(session);
check("one changed value builds from there", reuse(wider).of - reuse(wider).steps === 3, JSON.stringify(wider.reused));
check("and changes only the part it is in", Object.keys(made).filter((name) => made[name] !== changed[name]).join() === "Plate", JSON.stringify([made, changed]));
check("the parts keep their handles", String(wider.object) === String(first.object), String(wider.object));

// A hole made by hand on a pin stays when the plate changes: the run builds the pin as it was, and the pin goes on as it is.
const pinned = session.objects.find((obj) => obj.name === "Pin 1")!.id;
const drilled = await session.call("model_apply", { object: pinned, probe: true, op: { kind: "hole", origin: [0, 0, 0], axis: [0, 0, 1], diameterMm: 1.5, depth: 5 } }) as Reply;
if (drilled.ok !== true) throw new Error(JSON.stringify(drilled));
const byHand = await parts(session);
const beside = await run({ object: String(first.object), params: { wide: 2.2 } });
const left = await parts(session);
check("a hole made by hand on a part that did not change stays", left["Pin 1"] === byHand["Pin 1"] && left["Pin 1"] !== changed["Pin 1"] && left.Plate !== byHand.Plate, JSON.stringify([byHand, left]));
check("and the reply says so", ((beside.notes ?? []) as string[]).some((note) => note.startsWith("Pin 1 came out as before and keeps the steps made by hand")), JSON.stringify(beside.notes));

// What a dry run built serves the run that follows it.
const dry = await run({ object: String(first.object), params: { wide: 3 }, mode: "dry" });
const kept = await run({ object: String(first.object), params: { wide: 3 } });
check("a dry run's steps serve the run after it", reuse(dry).of > reuse(dry).steps && reuse(kept).of === reuse(kept).steps, JSON.stringify([dry.reused, kept.reused]));
const third = await parts(session);

// Another project: nothing is left of this one's, and the same values give the same parts from nothing.
const plate = await session.call("project_create", { discard: true }) as Reply;
if (plate.ok !== true) throw new Error(JSON.stringify(plate));
const fresh = await run({ source, name: "reuse", params: { wide: 3 } });
check("another project starts from nothing", reuse(fresh).steps === 2, JSON.stringify(fresh.reused));
const { "Pin 1": _drilled, ...rest } = third, { "Pin 1": _plain, ...built } = await parts(session);
check("a fresh build is the one that was put together from kept steps", same(rest, built), JSON.stringify([rest, built]));

if (failed) {
  console.error(`${failed} recipe-reuse checks failed`);
  process.exit(1);
}
console.log("recipe reuse: ok");
process.exit(0);
