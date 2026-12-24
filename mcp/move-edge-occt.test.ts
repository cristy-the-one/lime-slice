/**
 * moveEdges against real Open CASCADE, as an agent calls it (docs/plan-direct-edit.md, DE2a): an offset typed in model
 * space on a part that was turned and moved, the nearest place a refusal names, settle, and the step in a saved project.
 * The same for a tilt (DE2d), whose staying end is a point in model space, an edge beside a round (DE2c),
 * a turned face and a moved hole (DE3), and faces deleted (DE4).
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("move-edge-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("move-edge-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-move-edge-occt-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}

type Reply = Record<string, unknown>;
const session = new Session(loadEngineWorker(root));
async function call(tool: string, args: Reply): Promise<Reply> {
  let reply = await session.call(tool, args);
  while (reply.job && reply.status === "running") {
    const waited = await session.call("slice_wait", { job: reply.job, timeoutS: 10 });
    if (waited.status !== "running") reply = (waited.result as Reply | undefined) ?? waited;
  }
  return reply;
}
const volume = async (object: string) => Number((await call("model_describe", { object })).volumeMm3);
const near = (got: number, want: number) => Math.abs(got - want) <= 0.01;
const boundsOf = async (object: string) => (await call("model_describe", { object })).bounds as { min: number[]; max: number[] };

/** The straight edge whose middle is at `point`, as edges_find reads it. */
async function edgeAt(object: string, point: number[]): Promise<number[]> {
  const found = await call("edges_find", { object });
  const rows = (found.edges ?? []) as { index: number; start: number[]; end: number[] }[];
  const hit = rows.filter((row) => Math.hypot(...point.map((value, i) => (row.start[i]! + row.end[i]!) / 2 - value)) < 0.01);
  check(`one edge at ${JSON.stringify(point)}`, hit.length === 1, found);
  return hit.map((row) => row.index);
}

// A 40 × 30 × 20 box, and the edge along Y at its top right.
const made = await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 });
check("a box is made", made.ok === true, made);
const object = String(made.object ?? "");
const first = await boundsOf(object);
const right = [first.max[0]!, (first.min[1]! + first.max[1]!) / 2, first.max[2]!];
const edges = await edgeAt(object, right);
const roof = await call("model_apply", { object, probe: true, op: { kind: "moveEdges", edges, offset: [0, 0, 6] } });
check("raising an edge applies", roof.ok === true, roof);
check("and tilts the top about its far side", near(await volume(object), 24_000 + (40 * 6 * 30) / 2), await volume(object));

// Below the floor: refused, with the nearest place that works, which then does.
const deep = { kind: "moveEdges", edges: await edgeAt(object, [right[0]!, right[1]!, right[2]! + 6]), offset: [0, 0, -40] };
const refused = await call("model_probe", { object, op: deep });
const nearest = refused.nearest as number[] | undefined;
check("a place where the part breaks is refused, and the nearest one is named", refused.ok === false && Array.isArray(nearest) && String(refused.reason).includes(`The nearest offset that works is [${nearest.join(", ")}]; settle: true goes there.`), refused);
const there = await call("model_probe", { object, op: { ...deep, offset: nearest } });
check("the place it names works", there.ok === true, there);

const settled = await call("model_apply", { object, probe: true, op: { ...deep, settle: true } });
const went = (settled.settled as { offset?: number[]; shortMm?: number } | undefined) ?? {};
check("settle goes there and says how far short", settled.ok === true && Math.abs((went.offset?.[2] ?? 0) + 40 - (went.shortMm ?? 0)) < 0.2 && (went.shortMm ?? 0) > 13.9, settled);
const stored = settled.stored as { settle?: boolean; offset?: number[] };
check("the step is stored where it went", stored.settle === undefined && JSON.stringify(stored.offset) === JSON.stringify(went.offset), stored);

// The same edge on a part turned a quarter about Z and moved: the offset is typed in model space.
const other = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
const placed = await call("model_place", { object: other, x: 100, y: 50, z: 0, turnZ: 90 });
check("the second box is placed", placed.ok === true, placed);
const { min, max } = await boundsOf(other);
const far = await edgeAt(other, [(min[0]! + max[0]!) / 2, max[1]!, max[2]!]);
const turned = await call("model_apply", { object: other, probe: true, op: { kind: "moveEdges", edges: far, offset: [0, 5, 3] } });
check("on a turned part the edge goes where it was sent", turned.ok === true, turned);
const after = await boundsOf(other);
check("outward and up in model space", near(after.max[1]!, max[1]! + 5) && near(after.max[2]!, max[2]! + 3) && near(after.min[0]!, min[0]!) && near(after.max[0]!, max[0]!), { before: { min, max }, after });
const low = { kind: "moveEdges", edges: await edgeAt(other, [(min[0]! + max[0]!) / 2, max[1]! + 5, max[2]! + 3]), offset: [0, 0, -60] };
const back = await call("model_probe", { object: other, op: low });
const where = back.nearest as number[] | undefined;
check("the nearest place is named in model space too", back.ok === false && Array.isArray(where) && Math.abs(where[0]!) < 1e-3 && where[2]! < -15, back);
const again = await call("model_probe", { object: other, op: { ...low, offset: where } });
check("and works there", again.ok === true, again);

// DE2d. A third box, turned and moved, whose edge keeps the end it is told to: the top slopes along the edge.
const third = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
await call("model_place", { object: third, x: -100, y: 50, z: 0, turnZ: 90 });
const was = await boundsOf(third);
const lean = await edgeAt(third, [(was.min[0]! + was.max[0]!) / 2, was.max[1]!, was.max[2]!]);
const stay = [was.min[0]!, was.max[1]!, was.max[2]!];
const two = await call("model_probe", { object: third, op: { kind: "moveEdges", edges: [lean[0]!, lean[0]! + 1], offset: [0, 0, 3], stay } });
check("two edges do not tilt together", two.ok === false && two.reason === "Tilt one edge at a time.", two);
const leant = await call("model_apply", { object: third, probe: true, op: { kind: "moveEdges", edges: lean, offset: [0, 0, 3], stay } });
check("an edge tilts about the end it keeps", leant.ok === true && near(await volume(third), 24_000 + (40 * 30 * 3) / 2), leant);
const slope = (await call("edges_find", { object: third })).edges as { start: number[]; end: number[] }[];
const corners = slope.flatMap((row) => [row.start, row.end]);
check("that end stays and the other is 3 mm up", [stay, [was.max[0]!, was.max[1]!, was.max[2]! + 3]].every((want) => corners.some((p) => Math.hypot(...p.map((value, i) => value - want[i]!)) < 0.01)), corners);
const kept = await volume(third);

// DE2c. Beside a round of 3 mm the edge moves too: the top slopes from 20 to 15 mm, and the round's corner stands under it.
const fourth = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
const box = await boundsOf(fourth);
const upright = await edgeAt(fourth, [box.max[0]!, box.min[1]!, (box.min[2]! + box.max[2]!) / 2]);
await call("model_apply", { object: fourth, probe: true, op: { kind: "fillet", edges: upright, size: 3 } });
const beside = await edgeAt(fourth, [box.max[0]!, (box.min[1]! + 3 + box.max[1]!) / 2, box.max[2]!]);
const lowered = await call("model_apply", { object: fourth, probe: true, op: { kind: "moveEdges", edges: beside, offset: [0, 0, -5] } });
const into = (10 - 3 * Math.PI) / (4 - Math.PI);
const sloped = 40 * 30 * 17.5 - 9 * (1 - Math.PI / 4) * (15 + (5 * into) / 40);
check("an edge beside a round moves, and the round goes on again", lowered.ok === true && near(await volume(fourth), sloped), { lowered, volume: await volume(fourth), sloped });

// DE3. A face turns about a line in it, a hole goes over the part with its size, and both say where they stop.
const leaning = 24_000 + 40 * 450 * Math.tan(Math.PI / 18);
const drilled = 24_000 - Math.PI * 16 * 12;
{
  const sixth = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
  const block = await boundsOf(sixth);
  const flatTop = { normal: [0, 0, 1] };
  const ridgeLine = { point: [0, block.min[1]!, block.max[2]!], axis: [1, 0, 0] };
  await call("model_apply", { object: sixth, probe: true, op: { kind: "turnFace", face: flatTop, ...ridgeLine, deg: 10 } });
  check("a top turned 10 degrees about its front side", near(await volume(sixth), leaning), await volume(sixth));
  const steep = await call("model_probe", { object: sixth, op: { kind: "turnFace", face: { normal: [0, -Math.sin(Math.PI / 18), Math.cos(Math.PI / 18)] }, ...ridgeLine, deg: -70 } });
  check("too far names the largest angle", steep.ok === false && Math.abs(Number(steep.nearest) + 10 + (Math.atan(20 / 30) * 180) / Math.PI) < 0.2, steep);
  const seventh = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
  await call("model_apply", { object: seventh, probe: true, op: { kind: "hole", origin: [-6, 0, block.max[2]], axis: [0, 0, -1], radius: 4, depth: 12 } });
  check("a hole is drilled", near(await volume(seventh), drilled), await volume(seventh));
  const floorOf = (x: number) => ({ normal: [0, 0, 1], nearPoint: [x, 0, block.max[2]! - 12] });
  const shifted = await call("model_apply", { object: seventh, probe: true, op: { kind: "moveFeature", face: floorOf(-6), offset: [9, 5, 3] } });
  const kept = shifted.stored as { what?: string } | undefined;
  check("it goes over the top with its floor, and says what it is", shifted.ok === true && kept?.what === "hole" && near(await volume(seventh), drilled), { shifted, volume: await volume(seventh) });
  const stopped = await call("model_apply", { object: seventh, probe: true, op: { kind: "moveFeature", face: { normal: [0, 0, 1], nearPoint: [3, 5, block.max[2]! - 12] }, offset: [30, 0, 0], settle: true } });
  const stoppedAt = (stopped.settled as { offset?: number[] } | undefined)?.offset?.[0] ?? 0;
  check("and settles before the side", stoppedAt > 12.8 && stoppedAt < 13 && near(await volume(seventh), drilled), { stopped, volume: await volume(seventh) });
  const plainSide = await call("model_probe", { object: seventh, op: { kind: "moveFeature", face: { normal: [1, 0, 0] }, offset: [0, 5, 0] } });
  check("a side of a box is no feature", plainSide.ok === false && String(plainSide.reason).startsWith("This face is not part of a hole"), plainSide);
}

// DE4. One face of a pocket takes the pocket along, and the step names all five faces.
const fifth = String((await call("solid_new", { primitive: "box", dx: 40, dy: 30, dz: 20 })).object);
const plain = await boundsOf(fifth);
const pocketed = await call("model_apply", { object: fifth, probe: true, op: { kind: "boolean", op: "cut", primitive: "box", dx: 20, dy: 14, dz: 8, corner: [-10, -7, plain.max[2]! - 8] } });
check("a pocket is cut", near(await volume(fifth), 24_000 - 20 * 14 * 8), pocketed);
const floor = { normal: [0, 0, 1], nearPoint: [0, 0, plain.max[2]! - 8] };
const filled = await call("model_apply", { object: fifth, probe: true, op: { kind: "deleteFaces", faces: [floor] } });
const gone = ((filled.stored as { faces?: unknown[] } | undefined)?.faces ?? []).length;
check("deleting its floor fills it, and names what went", filled.ok === true && gone === 5 && near(await volume(fifth), 24_000), { filled, volume: await volume(fifth) });
const side = await call("model_probe", { object: fifth, op: { kind: "deleteFaces", faces: [{ normal: [1, 0, 0] }] } });
check("a side of a box cannot go", side.ok === false && String(side.reason).startsWith("The faces around this one cannot meet to close the gap"), side);

// Saved and opened again: the same solid.
const before = await volume(object);
const saved = await call("project_save", { name: "edges.lime" });
const opened = await call("project_open", { path: saved.path });
const listed = (await call("plate_list", { limit: 10 })).objects as { object: string }[];
check("a saved edge move opens", opened.ok === true && near(await volume(listed[0]!.object), before), opened);
const steps = (await call("model_history", { object: listed[2]!.object, limit: 10 })) as { nodes?: { label?: string }[] };
check("and so does a tilt", near(await volume(listed[2]!.object), kept) && !!steps.nodes?.some((node) => node.label === "Tilt edge 3 mm"), steps);

check("and an edge moved beside a round", near(await volume(listed[3]!.object), sloped));

const last = (await call("model_history", { object: listed[6]!.object, limit: 10 })) as { nodes?: { label?: string }[] };
check("and a delete", near(await volume(listed[6]!.object), 24_000) && !!last.nodes?.some((node) => node.label === "Delete 5 faces"), last);

check("and a turned face, and a moved hole", near(await volume(listed[4]!.object), leaning) && near(await volume(listed[5]!.object), drilled), [await volume(listed[4]!.object), await volume(listed[5]!.object)]);

if (failed > 0) {
  console.error(`move-edge-occt: ${failed} failed`);
  process.exit(1);
}
console.log("move-edge-occt: ok");
process.exit(0);
