/**
 * One placement rule for primitives (docs/plan-kicad-parts.md, section 5, D8), against the stand-in engine.
 *
 * 1. For each primitive kind, `corner` and `centre` land where the placement table says, turned and not, and a stored
 *    `origin` still means what it meant (a box's corner, a cylinder's base centre, a sphere's centre).
 * 2. `toolBox` (what `toolMm` echoes) is the tool's box: no sampled point of its surface lies outside it, and the
 *    farthest ones reach it, turned off the axes too.
 * 3. A newly typed `origin` on a boolean is refused with the sentence that names centre and corner, and changes
 *    nothing: model_apply, model_probe, model_apply_batch, model_build, model_define, model_edit {op}, render_view and a
 *    plan_run step. A gear op keeps its origin.
 * 4. Every boolean probe and apply answers toolMm; a tool that misses the part names both boxes.
 * 5. Stored `origin` keeps its meaning: a model_build saved with origin ops reruns (model_build {object, params}),
 *    is patched (model_edit {patch}), and a saved project whose history holds origin steps reopens and rebuilds with
 *    the same stored ops and solids.
 * 6. Recipe levels: `keepsOrigin` keeps origin below API 1.24 and refuses it at 1.24, or with no API declared.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { primitiveFrom } from "../src/modeling/compose.ts";
import { centreOf, cornerOf, declaredApi, keepsOrigin, ORIGIN_REFUSAL, toolBox } from "../src/modeling/placement.ts";
import { eulerOrient } from "../src/mesh-place.ts";
import { primitiveBounds, turnCentre, type PrimitiveSpec } from "../src/model-primitive.ts";
import { pathTo } from "../src/model-tree.ts";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-placement-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_FAKE = "1";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}
type V = [number, number, number];
const near = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);

// --- 1. The table, kind by kind.
const KINDS: Record<string, unknown>[] = [
  { primitive: "box", dx: 12, dy: 8, dz: 6 },
  { primitive: "wedge", dx: 12, dy: 8, dz: 6, topX: 4 },
  { primitive: "cylinder", radius: 3, height: 10 },
  { primitive: "cone", radius: 4, topRadius: 1.5, height: 9 },
  { primitive: "tube", radius: 5, innerRadius: 3, height: 7 },
  { primitive: "polygon", sides: 6, across: 10, flats: true, height: 4 },
  { primitive: "sphere", radius: 4 },
  { primitive: "ellipsoid", dx: 10, dy: 6, dz: 4 },
  { primitive: "torus", radius: 8, tubeRadius: 2 },
  { primitive: "gear", teeth: 18, module: 1.5, thickness: 6 },
  { primitive: "part", partKind: "nut", nominal: "M6" },
];
const TURNS: V[] = [[0, 0, 0], [0, 90, 0], [30, 0, 45]];
const at: V = [7, -3, 2];

for (const fields of KINDS) {
  const kind = String(fields.primitive);
  for (const turn of TURNS) {
    if (kind === "sphere" && turn.some((v) => v !== 0)) continue;
    const byCorner = primitiveFrom({ ...fields, corner: at, turn });
    const byCentre = primitiveFrom({ ...fields, centre: at, turn });
    const byOrigin = primitiveFrom({ ...fields, origin: at, turn });
    if ("reason" in byCorner || "reason" in byCentre || "reason" in byOrigin) {
      check(`${kind} reads`, false, { byCorner, byCentre, byOrigin });
      continue;
    }
    const own = primitiveBounds(byCorner);
    check(`${kind} ${turn}: corner is the min corner of its own box before the turn`, near(own.min, at) && near(cornerOf(byCorner), at), own);
    check(`${kind} ${turn}: centre is the point it turns about`, near(centreOf(byCentre), at) && near(byCentre.origin.map((v, i) => v + turnCentre(byCentre)[i]!), at), byCentre.origin);
    // What a stored origin meant, per the table.
    const box = primitiveBounds(byOrigin);
    const mid = box.min.map((v, i) => (v + box.max[i]!) / 2);
    const meant = kind === "box" || kind === "wedge" ? near(box.min, at)
      : kind === "sphere" || kind === "ellipsoid" || kind === "torus" ? near(mid, at)
      : near([mid[0]!, mid[1]!, box.min[2]!], at);
    check(`${kind} ${turn}: a stored origin keeps its meaning`, meant && near(byOrigin.origin, at), { box, at });
    if (kind === "box" || kind === "wedge") check(`${kind} ${turn}: centre is the middle of its box`, near(primitiveBounds(byCentre).min.map((v, i) => (v + primitiveBounds(byCentre).max[i]!) / 2), at));
    if (kind === "cylinder" || kind === "cone" || kind === "tube" || kind === "polygon") {
      const b = primitiveBounds(byCentre);
      check(`${kind} ${turn}: centre is halfway up the axis`, near([byCentre.origin[0], byCentre.origin[1], (b.min[2] + b.max[2]) / 2], at) && near([byCentre.origin[0], byCentre.origin[1]], [at[0], at[1]]));
    }
  }
}
check("two places are refused", (primitiveFrom({ primitive: "box", corner: [0, 0, 0], centre: [1, 1, 1] }) as { reason?: string }).reason === "Give centre or corner, not both.");
check("origin with corner is refused", (primitiveFrom({ primitive: "box", corner: [0, 0, 0], origin: [1, 1, 1] }) as { reason?: string }).reason === "Give centre or corner, not both.");

// --- 2. toolBox against the tool's own surface, sampled.
function sampled(spec: PrimitiveSpec): { min: V; max: V } {
  const rot = eulerOrient(spec.turn[0], spec.turn[1], spec.turn[2]);
  const mid = turnCentre(spec);
  const pivot: V = [spec.origin[0] + mid[0], spec.origin[1] + mid[1], spec.origin[2] + mid[2]];
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  const put = (p: V) => {
    const d = [spec.origin[0] + p[0] - pivot[0], spec.origin[1] + p[1] - pivot[1], spec.origin[2] + p[2] - pivot[2]];
    const w = [0, 1, 2].map((i) => pivot[i]! + rot[i * 3]! * d[0]! + rot[i * 3 + 1]! * d[1]! + rot[i * 3 + 2]! * d[2]!);
    for (let i = 0; i < 3; i += 1) { min[i] = Math.min(min[i]!, w[i]!); max[i] = Math.max(max[i]!, w[i]!); }
  };
  const N = 720;
  const ring = (r: number, z: number) => { for (let k = 0; k < N; k += 1) put([r * Math.cos((2 * Math.PI * k) / N), r * Math.sin((2 * Math.PI * k) / N), z]); };
  if (spec.primitive === "cylinder" || spec.primitive === "tube") { ring(spec.radius, 0); ring(spec.radius, spec.height); }
  if (spec.primitive === "cone") { ring(spec.radius, 0); ring(spec.topRadius ?? 0, spec.height); }
  if (spec.primitive === "sphere" || spec.primitive === "ellipsoid") {
    const [a, b, c] = spec.primitive === "sphere" ? [spec.radius, spec.radius, spec.radius] : [spec.size[0] / 2, spec.size[1] / 2, spec.size[2] / 2];
    for (let i = 0; i <= 180; i += 1) for (let k = 0; k < 360; k += 1) {
      const t = (Math.PI * i) / 180, f = (2 * Math.PI * k) / 360;
      put([a * Math.sin(t) * Math.cos(f), b * Math.sin(t) * Math.sin(f), c * Math.cos(t)]);
    }
  }
  if (spec.primitive === "torus") {
    const R = spec.radius, r = spec.tubeRadius ?? 0;
    for (let i = 0; i < 360; i += 1) for (let k = 0; k < 360; k += 1) {
      const u = (2 * Math.PI * i) / 360, v = (2 * Math.PI * k) / 360;
      put([(R + r * Math.cos(v)) * Math.cos(u), (R + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v)]);
    }
  }
  if (spec.primitive === "box") for (const x of [0, spec.size[0]]) for (const y of [0, spec.size[1]]) for (const z of [0, spec.size[2]]) put([x, y, z]);
  return { min, max };
}
for (const fields of KINDS.filter((row) => !["gear", "part", "wedge", "polygon"].includes(String(row.primitive)))) {
  for (const turn of TURNS) {
    const spec = primitiveFrom({ ...fields, corner: at, turn }) as PrimitiveSpec;
    const box = toolBox(spec);
    const s = sampled(spec);
    const inside = [0, 1, 2].every((i) => s.min[i]! >= box.min[i]! - 1e-6 && s.max[i]! <= box.max[i]! + 1e-6);
    const tight = [0, 1, 2].every((i) => s.min[i]! - box.min[i]! < 2e-3 && box.max[i]! - s.max[i]! < 2e-3);
    check(`${fields.primitive} ${turn}: toolBox holds the tool and is tight`, inside && tight, { box, sampled: s });
  }
}

// --- 3 to 5, through the session.
const session = new Session(fakeEngine());
const call = (name: string, args: unknown = {}) => session.call(name, args) as Promise<Record<string, unknown>>;
const part = String((await call("solid_new", { primitive: "box", dx: 40, dy: 40, dz: 20 })).object);
const obj = () => session.objects.find((row) => row.id === part)!;
const steps = () => obj().tree?.nodes.size ?? 0;
const before = steps();
const cutByOrigin = { kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 4, dz: 4, origin: [0, 0, 18] };
const refusedCalls: [string, Record<string, unknown>][] = [
  ["model_apply", { object: part, probe: true, op: cutByOrigin }],
  ["model_probe", { object: part, op: cutByOrigin }],
  ["model_apply_batch", { object: part, ops: [cutByOrigin] }],
  ["model_build", { base: { primitive: "box", dx: 10, dy: 10, dz: 10 }, ops: [cutByOrigin] }],
  ["model_define", { name: "pin", params: {}, ops: [cutByOrigin] }],
  ["model_edit", { object: part, node: "node_1", op: cutByOrigin }],
  ["render_view", { object: part, op: cutByOrigin }],
  ["model_apply", { object: part, probe: true, op: { kind: "pattern", count: 2, along: [10, 0, 0], op: cutByOrigin } }],
];
for (const [tool, args] of refusedCalls) {
  const reply = await call(tool, args);
  check(`${tool} refuses a newly typed origin with the sentence`, reply.ok === false && reply.reason === ORIGIN_REFUSAL && reply.code === "bad-argument", reply);
}
const plan = await call("plan_run", { steps: [{ tool: "model_apply", args: { object: part, probe: true, op: cutByOrigin } }] });
check("a plan_run step that types origin is refused", JSON.stringify(plan).includes("no longer taken here"), plan);
check("the refusals changed nothing", steps() === before && session.objects.length === 1, { steps: steps(), objects: session.objects.length });
check("the refusal names centre and corner", ORIGIN_REFUSAL.includes("Give centre") && ORIGIN_REFUSAL.includes("corner (the min corner of its box before the turn)"));

const byCorner = await call("model_apply", { object: part, probe: true, op: { kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 4, dz: 4, corner: [0, 0, 18] } });
const storedBox = obj().tree!.nodes.get(obj().tree!.current)!.op as { origin: number[] };
check("corner on a box applies and stores the same origin", byCorner.ok === true && near(storedBox.origin, [0, 0, 18]), byCorner);
check("the apply echoes toolMm", near((byCorner.toolMm as { min: number[] }).min, [0, 0, 18]) && near((byCorner.toolMm as { max: number[] }).max, [4, 4, 22]), byCorner.toolMm);
const turned = await call("model_probe", { object: part, op: { kind: "boolean", op: "cut", primitive: "cylinder", radius: 2, height: 10, centre: [0, 0, 20], turn: [0, 90, 0] } });
check("a probe of a turned cylinder by centre echoes toolMm, its axis, and no turnNote", turned.ok === true && near((turned.toolMm as { min: number[] }).min, [-5, -2, 18]) && near((turned.toolMm as { max: number[] }).max, [5, 2, 22]) && turned.turnNote === undefined && !!turned.axis, turned);
const cornerCyl = await call("model_probe", { object: part, op: { kind: "boolean", op: "cut", primitive: "cylinder", radius: 2, height: 10, corner: [-2, -2, 15] } });
check("a cylinder by corner stands with its axis at corner + r", cornerCyl.ok === true && near((cornerCyl.stored as { origin: number[] }).origin, [0, 0, 15]) && near((cornerCyl.toolMm as { min: number[] }).min, [-2, -2, 15]), cornerCyl);
const missed = await call("model_probe", { object: part, op: { kind: "boolean", op: "cut", primitive: "sphere", radius: 2, centre: [100, 0, 0] } });
check("a tool that misses the part names both boxes and echoes toolMm", missed.ok === false && String(missed.note).startsWith("The tool's box ([98, -2, -2] to [102, 2, 2]) does not reach the part (") && !!missed.toolMm, missed);
const gearOp = await call("model_probe", { object: part, op: { kind: "gear", op: "cut", teeth: 12, module: 1, thickness: 4, origin: [0, 0, 16] } });
check("a gear op keeps its origin, its base centre", gearOp.ok === true && near((gearOp.stored as { origin: number[] }).origin, [0, 0, 16]), gearOp);
const gearCorner = await call("model_probe", { object: part, op: { kind: "gear", op: "cut", teeth: 12, module: 1, thickness: 4, corner: [-7, -7, 16] } });
check("a gear op takes corner, and echoes toolMm", gearCorner.ok === true && !!gearCorner.toolMm, gearCorner);

// A build saved with origin ops, as older apps wrote it: it reruns and patches with that meaning.
const built = await call("model_build", { base: { primitive: "box", dx: 30, dy: 30, dz: 10 }, ops: [{ kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 4, dz: 4, corner: [0, 0, 8], label: "pocket" }] });
const buildId = String(built.object);
const buildObj = () => session.objects.find((row) => row.id === buildId)!;
const recipe = buildObj().recipe as { ops: Record<string, unknown>[] };
recipe.ops = recipe.ops.map(({ corner, ...rest }) => ({ ...rest, origin: corner }));
/** The ops on the shown path of the build, root first, without the step ids. */
const shownOps = () => {
  const tree = buildObj().tree!;
  return pathTo(tree, tree.current).map((id) => tree.nodes.get(id)!.op);
};
const storedBefore = JSON.stringify(shownOps());
const rerun = await call("model_build", { object: buildId, params: {} });
check("a saved build with origin ops reruns", rerun.ok === true, rerun);
check("and stores the same ops", JSON.stringify(shownOps()) === storedBefore, { before: storedBefore, after: JSON.stringify(shownOps()) });
const patched = await call("model_edit", { object: buildId, node: "pocket", patch: { dz: 3 } });
const pocket = shownOps().at(-1) as { origin?: number[]; size?: number[] } | null;
check("a patch on a stored origin step keeps its place", patched.ok === true && near(pocket?.origin ?? [], [0, 0, 8]) && pocket?.size?.[2] === 3, { patched, pocket });

// A project whose history holds origin steps reopens and rebuilds byte-identical.
{
  const first = new Session(fakeEngine());
  const id = String((await first.call("solid_new", { primitive: "box", dx: 30, dy: 30, dz: 20 })).object);
  for (const op of [
    { kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 4, dz: 4, corner: [-2, -2, 17] },
    { kind: "boolean", op: "cut", primitive: "cylinder", radius: 2, height: 6, centre: [8, 8, 18] },
    { kind: "boolean", op: "fuse", primitive: "sphere", radius: 3, centre: [-8, 8, 20] },
  ]) await first.call("model_apply", { object: id, probe: true, op });
  await first.call("model_commit", { object: id });
  const saved = await first.call("project_save", { name: "origins.lime" });
  const doc = JSON.parse(readFileSync(String(saved.path), "utf8")) as { objects: { brep?: unknown }[] };
  // As a project saved before the engine kept its own solid: the history replays from its origin steps.
  for (const row of doc.objects) delete row.brep;
  writeFileSync(String(saved.path), JSON.stringify(doc));
  const firstObj = first.objects.find((row) => row.id === id)!;
  const ops = (tree: typeof firstObj.tree) => JSON.stringify([...(tree?.nodes.values() ?? [])].map((node) => [node.id, node.op, node.fingerprint]));
  const second = new Session(fakeEngine());
  let opened = await second.call("project_open", { path: "origins.lime" });
  for (let round = 0; opened.status === "running" && round < 10; round += 1) opened = await second.call("slice_wait", { job: opened.job, timeoutS: 10 });
  const back = second.objects[0];
  check("a saved project with origin steps reopens", opened.ok === true && !!back, opened);
  const storedOps = [...(back?.tree?.nodes.values() ?? [])].map((node) => (node.op ?? {}) as { origin?: number[] });
  check("its steps keep their stored origins", storedOps.some((op) => op.origin && near(op.origin, [8, 8, 15])) && storedOps.some((op) => op.origin && near(op.origin, [-8, 8, 20])), storedOps);
  check("and rebuild byte-identical: the same ops and fingerprints", ops(back?.tree) === ops(firstObj.tree) && JSON.stringify(back?.solid?.fingerprint) === JSON.stringify(firstObj.solid?.fingerprint), { before: ops(firstObj.tree), after: ops(back?.tree) });
}

// --- 6. Recipe levels.
check("a plugin of API 1.23 (part colour) keeps origin, and 1.22 and 1.0", keepsOrigin("1.23") && keepsOrigin("1.22") && keepsOrigin("1.0"));
check("API 1.24 and a recipe with none refuse it", !keepsOrigin("1.24") && !keepsOrigin("2.0") && !keepsOrigin(null) && !keepsOrigin(undefined));
check("a recipe's //! api: is read", declaredApi("//! ---\n//! api: 1.22\n//! ---\nfn main() {}") === "1.22" && declaredApi("fn main() {}") === null);

if (failed) {
  console.error(`placement-rule: ${failed} failed`);
  process.exit(1);
}
console.log("placement-rule: ok");
process.exit(0);
