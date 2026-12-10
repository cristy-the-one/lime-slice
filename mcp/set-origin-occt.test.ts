/**
 * Set origin and named planes against real Open CASCADE (docs/plan-kicad-parts.md D7 and D9, milestones 3 and 5).
 *
 * 1. Set origin on a free part keeps its volume and its face and edge counts, moves and turns its box as asked, and
 *    model_undo restores it: the same box and the same fingerprint. On a member of an assembly it is refused.
 * 2. Named planes: an extrude on XZ and one on turn [90, 0, 0] give the same solid; on each named plane, flipped and
 *    not, a profile [0..10] x [0..4] pushed 2 mm lands along the table's U, V and W, read from the kernel's own box.
 * 3. A saved project with a Set origin step reopens without the engine's solid and rebuilds the same solid.
 *
 * Skips without LIME_OCCT_BRIDGE; fails in CI when it is unset. Ends with process.exit.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { SET_ORIGIN_MEMBER } from "../src/model-set-origin.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("set-origin-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("set-origin-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-set-origin-occt-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2000)}`);
}
type Box = { min: number[]; max: number[] };
type Fingerprint = { volumeMm3?: number; faces?: number; edges?: number };
const EPS = 0.01;
const nearBox = (a: Box | undefined, b: Box, eps = EPS) => !!a && [0, 1, 2].every((i) => Math.abs(a.min[i]! - b.min[i]!) <= eps && Math.abs(a.max[i]! - b.max[i]!) <= eps);

const session = new Session(loadEngineWorker(root));
const call = async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
};
const describe = async (object: string) => {
  const reply = await call("model_describe", { object, limit: 0 });
  return { box: reply.bounds as Box | undefined, volume: Number(reply.volumeMm3), print: reply.fingerprint as Fingerprint | undefined, faces: Number(reply.faceCount), edges: Number(reply.edgeCount) };
};

// --- 1. Set origin on a free part: a 20 x 10 x 6 box with a through hole, so it has a step and a round face to keep.
const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 10, dz: 6, name: "Switch base" })).object);
const holed = await call("model_apply", { object: part, probe: true, op: { kind: "hole", origin: [5, 0, 6], axis: [0, 0, -1], diameterMm: 3, through: true } });
check("a hole in the base", holed.ok === true, holed);
await call("model_commit", { object: part });
const bedBefore = ((await call("plate_list", {})).objects as { object: string; bboxMm: Box }[]).find((row) => row.object === part)?.bboxMm;
const before = await describe(part);
check("the base stands centred on z = 0", nearBox(before.box, { min: [-10, -5, 0], max: [10, 5, 6] }), before.box);

// The middle of the base's long edge at -Y becomes 0, 0, 0, then the part turns 90 degrees about Z: X runs along its short side.
const set = await call("model_apply", { object: part, probe: true, op: { kind: "setOrigin", point: [0, -5, 0], turn: [0, 0, 90] } });
check("set origin applies on real Open CASCADE", set.ok === true, set);
const after = await describe(part);
console.log(`before ${JSON.stringify(before)}\nafter  ${JSON.stringify(after)}`);
check("the volume is unchanged", Math.abs(after.volume - before.volume) <= 1e-6 * before.volume, [before.volume, after.volume]);
check("the face and edge counts are unchanged", after.faces === before.faces && after.edges === before.edges && after.print?.faces === before.print?.faces && after.print?.edges === before.print?.edges, [before, after]);
check("the box moved to the new origin and turned about Z", nearBox(after.box, { min: [-10, -10, 0], max: [0, 10, 6] }), after.box);

const undone = await call("model_undo", { object: part });
const back = await describe(part);
check("model_undo restores the box and the fingerprint", undone.ok === true && nearBox(back.box, before.box!, 1e-9) && JSON.stringify(back.print) === JSON.stringify(before.print), [undone, back, before]);
await call("model_redo", { object: part });
const committed = await call("model_commit", { object: part });
check("the step commits to the plate", committed.ok === true, committed);
const bed = ((await call("plate_list", {})).objects as { object: string; bboxMm: Box }[]).find((row) => row.object === part)?.bboxMm;
check("and the part lies on the bed as it did: the print layout does not move", nearBox(bed, bedBefore!), [bed, bedBefore]);

// On a member of an assembly it is refused, and nothing changes.
const base = String((await call("solid_new", { primitive: "box", dx: 30, dy: 30, dz: 4, name: "Board" })).object);
const lead = String((await call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 6, name: "Lead" })).object);
await call("model_place", { object: lead, to: base, x: 5, y: 0, z: 4 });
const leadBefore = await describe(lead);
const refused = await call("model_apply", { object: lead, probe: true, op: { kind: "setOrigin", point: [1, 0, 0] } });
check("set origin on an assembly member is refused with its sentence", refused.ok === false && String(refused.reason).includes(SET_ORIGIN_MEMBER), refused);
check("and the member is unchanged", JSON.stringify(await describe(lead)) === JSON.stringify(leadBefore));

// --- 2. Named planes. The same solid on XZ and on turn [90, 0, 0].
const profile = [[0, 0], [10, 0], [10, 4], [0, 4]];
const pair: Record<string, unknown>[] = [];
for (const place of [{ plane: "XZ" }, { turn: [90, 0, 0] }]) {
  const id = String((await call("solid_new", { feature: { kind: "extrude", op: "fuse", origin: [0, 0, 0], ...place, profile, depth: 2 } })).object);
  pair.push(await call("model_describe", { object: id, limit: 0 }));
}
check("an extrude on XZ is the same solid as on turn [90, 0, 0]", pair.length === 2 && JSON.stringify(pair[0]!.fingerprint) === JSON.stringify(pair[1]!.fingerprint) && nearBox(pair[0]!.bounds as Box, pair[1]!.bounds as Box, 1e-9), pair.map((row) => [row.fingerprint, row.bounds]));

// Each named plane, flipped and not: the profile spans U 0..10 and V 0..4, and the depth runs 0..2 along W.
const axes: Record<string, [number[], number[], number[]]> = {
  XY: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  XZ: [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  YZ: [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
};
for (const [plane, [u, v, w]] of Object.entries(axes)) {
  for (const flip of [false, true]) {
    const U = flip ? u.map((x) => -x) : u;
    const W = flip ? w.map((x) => -x) : w;
    // The box the table says: the sum of the profile's corners along U and V and the depth along W.
    const want: Box = { min: [0, 0, 0], max: [0, 0, 0] };
    for (let i = 0; i < 3; i += 1) {
      const spans = [[U[i]! * 0, U[i]! * 10], [v[i]! * 0, v[i]! * 4], [W[i]! * 0, W[i]! * 2]];
      want.min[i] = spans.reduce((sum, [a, b]) => sum + Math.min(a!, b!), 0);
      want.max[i] = spans.reduce((sum, [a, b]) => sum + Math.max(a!, b!), 0);
    }
    const made = await call("solid_new", { feature: { kind: "extrude", op: "fuse", origin: [0, 0, 0], plane, ...(flip ? { flip: true } : {}), profile, depth: 2 } });
    const id = String(made.object);
    const got = await describe(id);
    check(`${plane}${flip ? " flipped" : ""}: the kernel puts U, V and W where the table says`, nearBox(got.box, want), { got: got.box, want, made: made.ok === false ? made : undefined });
    check(`${plane}${flip ? " flipped" : ""}: the solid is the profile's area times the depth`, Math.abs(got.volume - 80) < 1e-6, got.volume);
  }
}

// --- 3. A saved project with a Set origin step reopens and rebuilds the same solid.
{
  const saved = await call("project_save", { name: "set-origin.lime" });
  check("the project saves", saved.ok === true, saved);
  const doc = JSON.parse(readFileSync(String(saved.path), "utf8")) as { objects: { brep?: unknown }[] };
  for (const row of doc.objects) delete row.brep;
  writeFileSync(String(saved.path), JSON.stringify(doc));
  const firstObj = session.objects.find((row) => row.id === part)!;
  const ops = (tree: typeof firstObj.tree | undefined) => JSON.stringify([...(tree?.nodes.values() ?? [])].map((node) => [node.id, node.op, node.fingerprint]));
  const second = new Session(loadEngineWorker(root));
  let opened = await second.call("project_open", { path: "set-origin.lime" });
  for (let round = 0; opened.status === "running" && round < 20; round += 1) opened = await second.call("slice_wait", { job: opened.job, timeoutS: 30 });
  const again = second.objects.find((row) => row.name === "Switch base");
  check("the project reopens", opened.ok === true && !!again, opened);
  check("its steps, Set origin among them, are stored as they were", ops(again?.tree) === ops(firstObj.tree), { before: ops(firstObj.tree), after: ops(again?.tree) });
  const a = await call("model_describe", { object: part, limit: 0 });
  const b = await second.call("model_describe", { object: again!.id, limit: 0 });
  check("and rebuild the same solid", a.volumeMm3 === b.volumeMm3 && JSON.stringify(a.bounds) === JSON.stringify(b.bounds) && JSON.stringify(a.fingerprint) === JSON.stringify(b.fingerprint), { a: [a.volumeMm3, a.bounds], b: [b.volumeMm3, b.bounds] });
}

if (failed) {
  console.error(`set-origin-occt: ${failed} failed`);
  process.exit(1);
}
console.log("set-origin-occt: ok");
process.exit(0);
