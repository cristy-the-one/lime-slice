/**
 * `model_check {assembly: true}` (docs/plan-build-wins.md, W2): a ring round a dumbbell is named with its play and where it
 * catches; loose parts come with an order to build in that, played back, brings every part home without meeting another.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interference } from "../src/interference.ts";
import { box, LOCKED_RING, LOOSE_RING, stl } from "../src/take-apart-shapes.ts";
import { fakeEngine } from "./engine.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";

const workspace = (process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-together-")));
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
};
type Reply = Record<string, unknown>;
/** The first of an assembly or of a group is put down: it has no way. */
interface Step { says: string; parts: string[]; direction?: [number, number, number]; travelMm?: number }

/** A session with the three parts linked where their files put them, and their handles by name. */
async function made(shapes: Record<string, Float32Array>) {
  const session = new Session(fakeEngine());
  const call = (name: string, args: Reply = {}) => session.call(name, args) as Promise<Reply>;
  const ids: Record<string, string> = {};
  for (const [name, positions] of Object.entries(shapes)) {
    writeFileSync(join(workspace, `${name}.stl`), stl(positions));
    const reply = await call("mesh_import", { path: `${name}.stl` });
    if (reply.ok !== true) throw new Error(JSON.stringify(reply));
    ids[name] = String(reply.object);
    // Its plain name, and where the file put it, whatever the import did to sit it on the bed.
    const part = session.find(ids[name]!)!;
    part.name = name;
    part.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  }
  return { session, call, ids };
}

{
  const { session, call, ids } = await made(LOCKED_RING);
  const alone = await call("model_check", { object: ids.Ring, assembly: true });
  check("a part in no assembly is refused", alone.ok === false && String(alone.reason).includes("in no assembly"), alone);
  for (const name of ["Dumbbell", "Ring"]) await call("model_place", { object: ids[name], to: ids.Stand });
  check("the schema takes it", validateTool("model_check", { object: ids.Ring, assembly: true }) === null, validateTool("model_check", { object: ids.Ring, assembly: true }));
  const got = await call("model_check", { object: ids.Ring, assembly: true });
  check("a locked pair is said in words", got.ok === true && got.together === false && got.parts === 3 && got.says === "2 of 3 parts are locked. Dumbbell and Ring hold each other: 9 mm of play each way.", got);
  const lock = (got.locked as { parts: string[]; holds: { a: string; b: string; direction: number[]; playMm: number[]; atMm: (number[] | null)[] }[] }[])[0]!;
  const hold = lock.holds[0]!;
  check("and in numbers", [...lock.parts].sort().join() === [ids.Dumbbell, ids.Ring].sort().join() && Math.abs(hold.direction[2]!) === 1 && hold.playMm.every((mm) => Math.abs(mm - 9) < 0.15) && // The dumbbell goes, the ring stays: it catches on the ring's own faces.
    hold.atMm.every((at) => !!at && (Math.abs(at[2]! - 37) < 0.2 || Math.abs(at[2]! - 43) < 0.2)), lock);
  check("what is not locked still has its step, and the locked ones go in as one piece", (got.steps as Step[]).map((step) => step.says).join(" ") === "Start with Stand. Put Dumbbell and Ring, already together, on Stand, from above.", got.steps);
  check("the note says what is not tried", String(got.note).includes("printed together"), got.note);
  check("nothing moved", session.objects.every((obj) => obj.modelPose.t.every((v) => v === 0)), session.objects.map((obj) => obj.modelPose.t));
  const both = await call("model_check", { object: ids.Ring, assembly: true, interference: true });
  check("one question at a time", both.ok === false, both);
}
{
  const { session, call, ids } = await made(LOOSE_RING);
  for (const name of ["Dumbbell", "Ring"]) await call("model_place", { object: ids[name], to: ids.Stand });
  const got = await call("model_check", { object: ids.Stand, assembly: true });
  check("loose parts go together", got.together === true && got.says === "All 3 parts can be fitted." && got.locked === undefined, got);
  // The order played back: each row's parts come in from travelMm away, past what is already there.
  const steps = got.steps as Step[];
  const home = new Set<string>();
  const met: string[] = [];
  for (const step of steps) {
    for (let k = 0; k <= 20; k += 1) {
      const back = (step.travelMm ?? 0) * (1 - k / 20);
      for (const id of step.parts) for (const other of home) {
        const [a, b] = [session.find(id)!, session.find(other)!];
        const pose = { m: a.modelPose.m, t: a.modelPose.t.map((v, axis) => v - (step.direction?.[axis] ?? 0) * back) as [number, number, number] };
        if (interference({ positions: a.source, pose }, { positions: b.source, pose: b.modelPose }, { toleranceMm: 0.05 }).verdict === "crossing") met.push(`${a.name} meets ${b.name} ${back.toFixed(1)} mm from home`);
      }
    }
    for (const id of step.parts) home.add(id);
  }
  check("the order builds it, and nothing is in the way", steps.length === 3 && home.size === 3 && met.length === 0, { steps, met });
  check("and says it", steps.map((step) => step.says).join(" ") === "Start with Stand. Put Dumbbell on Stand, from above. Slide Ring onto Stand, from above.", steps);
}
// A ring glued round the dumbbell does not get over its head, and a post glued deep in its stand is said to be.
{
  const { call, ids } = await made({ ...LOCKED_RING, Stand: box([-15, -15, 0], [15, 15, 22]) });
  for (const name of ["Dumbbell", "Ring"]) await call("model_place", { object: ids[name], to: ids.Stand });
  for (const [a, b] of [["Ring", "Dumbbell"], ["Dumbbell", "Stand"]]) await call("model_place", { object: ids[a!], fit: { to: ids[b!], kind: "glued" } });
  const got = await call("model_check", { object: ids.Stand, assembly: true });
  check("glue is no way over a closed ring", got.together === false && String(got.says).startsWith("2 of 3 parts are locked."), got.says);
  check("and glued parts in each other are said", String(got.says).endsWith("are glued but overlap by 2 mm: let one cut a seat in the other.") && JSON.stringify((got.gluedOverlaps as { mm: number }[]).map((row) => row.mm)) === "[2]" && got.tight === undefined && got.fits === undefined, got);
}

if (failed) {
  console.error(`${failed} assembly-together checks failed`);
  process.exit(1);
}
console.log("assembly together: ok");
process.exit(0);
