/**
 * Walker-session modeling fixes, against the stand-in engine.
 * 1. solid_new keeps a cylinder's turn (a sphere's turn is refused).
 * 2. recipe_run {object} matches kept parts by name.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";
import type { PrimitiveSpec } from "../src/model-primitive.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-walker-fixes-"));

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const engine = fakeEngine();
const session = new Session(engine);

const turned = await session.call("solid_new", { primitive: "cylinder", radius: 2, height: 10, turn: [0, 90, 0] });
const sent = engine.opens.at(-1) as { primitive?: PrimitiveSpec } | undefined;
const sentTurn = sent?.primitive?.turn;
const stored = session.find(String(turned.object))?.tree?.root;
const storedTurn = stored?.kind === "primitive" ? stored.solid.turn : undefined;
console.log(`cylinder turn sent to the kernel: ${JSON.stringify(sentTurn)}`);
console.log(`cylinder turn stored on the part: ${JSON.stringify(storedTurn)}`);
check("solid_new cylinder turn [0, 90, 0] reaches the kernel", JSON.stringify(sentTurn) === JSON.stringify([0, 90, 0]), sentTurn);
check("solid_new cylinder turn [0, 90, 0] is stored", JSON.stringify(storedTurn) === JSON.stringify([0, 90, 0]), storedTurn);

const sphere = await session.call("solid_new", { primitive: "sphere", radius: 5, turn: [0, 90, 0] });
console.log(`sphere turn reply: ${JSON.stringify(sphere)}`);
check(
  "a sphere turn is refused in a sentence",
  sphere.ok === false && typeof sphere.reason === "string" && /sphere/i.test(sphere.reason) && /turn/i.test(sphere.reason),
  sphere,
);
const plain = await session.call("solid_new", { primitive: "sphere", radius: 5 });
check("a sphere with no turn is made", plain.ok === true, plain);
const zero = await session.call("solid_new", { primitive: "sphere", radius: 5, turn: [0, 0, 0] });
check("a sphere turn of zero is made", zero.ok === true, zero);

if (!findLust()) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("FAIL recipe name match needs lust");
    process.exit(1);
  }
  console.log("recipe name match: skipped (needs lust)");
  if (failed) {
    console.error(`walker-fixes: ${failed} failed`);
    process.exit(1);
  }
  console.log("walker-fixes: ok");
  process.exit(0);
}

const source = `
use lime_recipe::{ops, Session};
fn main() {
    let mut s = Session::start();
    let arm = s.param_f64("arm", 0.0) > 0.5;
    if arm {
        let _arm = s.solid_new(ops::cuboid(12.0, 4.0, 4.0).set("name", "Arm")).unwrap();
    }
    let coxa = s.solid_new(ops::cuboid(10.0, 4.0, 4.0).set("name", "Coxa FL")).unwrap();
    let _femur = s.solid_new(ops::cuboid(8.0, 4.0, 4.0).set("name", "Femur FL")).unwrap();
    if !arm {
        let _tibia = s.solid_new(ops::cuboid(6.0, 4.0, 4.0).set("name", "Tibia FL")).unwrap();
    }
    s.done(&coxa);
}
`;

const first = await session.call("recipe_run", { source, name: "walker-legs", params: { arm: 0 } });
if (first.ok !== true) {
  console.error(`FAIL recipe first run ${JSON.stringify(first)}`);
  process.exit(1);
}
const widthOf = (id: string): number => {
  const bounds = session.find(id)?.solid?.bounds;
  if (!bounds) return NaN;
  return bounds.max[0] - bounds.min[0];
};
const idOf = (name: string): string => {
  const row = session.objects.find((object) => object.name === name);
  if (!row) throw new Error(`no part named ${name}: ${session.objects.map((object) => object.name).join(", ")}`);
  return row.id;
};
const coxaId = idOf("Coxa FL");
const femurId = idOf("Femur FL");
const tibiaId = idOf("Tibia FL");
console.log(`first parts: Coxa ${coxaId} width ${widthOf(coxaId)}, Femur ${femurId} width ${widthOf(femurId)}, Tibia ${tibiaId} width ${widthOf(tibiaId)}`);

const again = await session.call("recipe_run", { object: coxaId, params: { arm: 1 } });
const names = session.objects.map((object) => `${object.name}#${object.id} w=${widthOf(object.id)}`);
console.log(`rerun reply removed=${JSON.stringify(again.removed)} removedNames=${JSON.stringify(again.removedNames)} notes=${JSON.stringify(again.notes)}`);
console.log(`rerun parts: ${names.join("; ")}`);
const coxa = session.find(coxaId);
const femur = session.find(femurId);
const arm = session.objects.find((object) => object.name === "Arm");
const namedGone = [
  ...(Array.isArray(again.removedNames) ? again.removedNames : []),
  ...(Array.isArray(again.notes) ? again.notes : []),
].join(" ");
check("the coxa object is still the 10 mm coxa", coxa?.name === "Coxa FL" && Math.abs(widthOf(coxaId) - 10) < 1e-6, { name: coxa?.name, width: widthOf(coxaId) });
check("the femur object is still the 8 mm femur", femur?.name === "Femur FL" && Math.abs(widthOf(femurId) - 8) < 1e-6, { name: femur?.name, width: widthOf(femurId) });
check("the arm is a new object", !!arm && arm.id !== coxaId && arm.id !== femurId && arm.id !== tibiaId && Math.abs(widthOf(arm.id) - 12) < 1e-6, arm ? { id: arm.id, width: widthOf(arm.id) } : names);
check("Tibia FL is named as gone", namedGone.includes("Tibia FL") && !session.find(tibiaId), { removed: again.removed, removedNames: again.removedNames, note: again.note, tibia: session.find(tibiaId)?.name });

if (failed) {
  console.error(`walker-fixes: ${failed} failed`);
  process.exit(1);
}
console.log("walker-fixes: ok");
