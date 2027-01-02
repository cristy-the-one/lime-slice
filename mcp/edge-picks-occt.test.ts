/**
 * Picks on the real kernel: convex and concave edges where faces are curved, a step found by its label though it is the
 * first, and a check of the assembly inside a recipe whose parts still have cuts queued (the anneal findings on 10.6.2).
 */
import { check, done } from "../src/test-kit.ts";
import { loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";
import { fileURLToPath } from "node:url";

if (!process.env.LIME_OCCT_BRIDGE) { console.log("edge picks: skipped, no kernel"); process.exit(process.env.CI ? 1 : 0); }
const session = new Session(loadEngineWorker(fileURLToPath(new URL("..", import.meta.url))));
const call = async (tool: string, args: Record<string, unknown>) => await session.call(tool, args) as Record<string, unknown>;
const total = async (object: unknown, filter: object) => (await call("edges_find", { object, limit: 1, ...filter })).total;

const ring = (z: number, r: number) => ({ origin: [0, 0, z], profile: Array.from({ length: 10 }, (_, i) => [r * Math.cos(i * Math.PI / 5), r * Math.sin(i * Math.PI / 5)]) });
const gem = await call("solid_new", { name: "Gem", feature: { kind: "loft", op: "fuse", label: "body", sections: [ring(0, 5), ring(6, 12), ring(14, 7)] } });
check("every edge of a loft with corners is convex", await total(gem.object, { convex: true }) === 30 && await total(gem.object, { convex: false }) === 0);
const blunt = await call("model_apply", { object: gem.object, probe: true, op: { kind: "fillet", size: 0.3, edges: { fromNode: "body" } } });
check("the first step is found by its label, and its edges are its own", blunt.ok === true, blunt);

const box = await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 });
const apply = (op: object) => call("model_apply", { object: box.object, probe: true, op });
await apply({ kind: "fillet", size: 1, edges: { select: { direction: [0, 0, 1] } } });
await apply({ kind: "boolean", op: "cut", primitive: "cylinder", radius: 3, height: 6, centre: [0, 0, 10] });
await apply({ kind: "boolean", op: "fuse", primitive: "cylinder", radius: 2, height: 10, centre: [6, 6, 12] });
const counts = [await total(box.object, {}), await total(box.object, { convex: true }), await total(box.object, { convex: false })];
check("seams where a round meets a face are neither", JSON.stringify(counts) === "[30,18,2]", counts);

const pins = (end: boolean) => `use lime_recipe::{ops, Json, Session};
fn main() {
    let mut s = Session::start(); ${end ? "s.mesh_at_end();" : ""}
    let mut pins = Vec::new();
    for i in 0..4 { pins.push(s.solid_new(ops::cylinder(3.0, 20.0).set("name", format!("Pin {}", i).as_str())).unwrap()); }
    let base = s.solid_new(ops::cuboid(60.0, 20.0, 10.0).set("name", "Base")).unwrap();
    for i in 0..4 { s.attach(&pins[i], &base, [-18.0 + 12.0 * i as f64, 0.0, -5.0], [0.0; 3]).unwrap(); }
    for i in 0..4 { s.apply(&base, ops::boolean_centre("cut", ops::cylinder(3.1, 30.0), [-18.0 + 12.0 * i as f64, 0.0, 5.0])).unwrap(); }
    let found = s.call("model_check", Json::obj().set("object", pins[0].object.as_str()).set("interference", true)).unwrap();
    s.log(&format!("clear {:?}", found.get("clearPairs").and_then(Json::as_f64)));
    s.done(&base);
}
`;
for (const end of [false, true]) {
  const ran = await call("recipe_run", { name: `pins-${end}`, source: pins(end) });
  check(`pins with room in their bores are clear inside the recipe too${end ? ", with its mesh at the end" : ""}`, ran.ok === true && (ran.notes as string[]).some((note) => note.endsWith("clear Some(10.0)")), ran);
}
done("edge picks: all passed");
process.exit(0);
