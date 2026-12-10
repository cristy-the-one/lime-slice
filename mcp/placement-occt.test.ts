/**
 * One placement rule (docs/plan-kicad-parts.md D8, milestone 4) against real Open CASCADE:
 *
 * 1. For each primitive kind, turned and not, a tool placed by `corner` and by `centre` lands where the placement
 *    table says, read from the kernel's own box of the tool (`toolBox`), and the reply's `toolMm` equals that box.
 * 2. A saved project whose history holds origin steps reopens with no engine solid to start from, replays them, and
 *    rebuilds byte-identical: the same stored ops and the same kernel fingerprints.
 *
 * Skips without LIME_OCCT_BRIDGE; fails in CI when it is unset. Ends with process.exit.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { primitiveFrom } from "../src/modeling/compose.ts";
import { primitiveBounds, type PrimitiveSpec } from "../src/model-primitive.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("placement-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("placement-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-placement-occt-"));
process.env.LIME_MCP_WORKSPACE = workspace;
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
type Box = { min: number[]; max: number[] };
const within = (a: Box | undefined, b: Box | undefined, eps: number) => !!a && !!b && [0, 1, 2].every((i) => Math.abs(a.min[i]! - b.min[i]!) <= eps && Math.abs(a.max[i]! - b.max[i]!) <= eps);
const gap = (a: Box | undefined, b: Box | undefined) => (a && b ? Math.max(...[0, 1, 2].flatMap((i) => [Math.abs(a.min[i]! - b.min[i]!), Math.abs(a.max[i]! - b.max[i]!)])) : Infinity);

const session = new Session(loadEngineWorker(root));
const call = async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
};
const internal = session as unknown as { treeCall(body: Record<string, unknown>, label?: string): Promise<Record<string, unknown>> };

const part = String((await call("solid_new", { primitive: "box", dx: 200, dy: 200, dz: 200, centre: [0, 0, 0] })).object);
check("a block to cut into", part !== "undefined");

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
// The tolerance a kernel box is read to: Open CASCADE's bounding boxes carry the shape's tolerance (1e-7) and an
// optimal box of a curved face; 0.01 mm is the plan's figure for "equals".
const EPS = 0.01;
const at = [7, -3, 2];
const rows: string[] = [];
for (const fields of KINDS) {
  const kind = String(fields.primitive);
  for (const turn of [[0, 0, 0], [0, 90, 0], [30, 0, 45]]) {
    if (kind === "sphere" && turn.some((v) => v !== 0)) continue;
    for (const place of ["corner", "centre"] as const) {
      // A gear is its own op kind (guide {kind:"gear"}), typed the same way.
      const typed = kind === "gear" ? { kind: "gear", op: "cut", teeth: fields.teeth, module: fields.module, thickness: fields.thickness, [place]: at, turn } : { kind: "boolean", op: "cut", ...fields, [place]: at, turn };
      const probe = await call("model_probe", { object: part, op: typed });
      let kernel: Box | undefined;
      try {
        const reply = await internal.treeCall({ call: "toolBox", op: { ...(probe.typed as Record<string, unknown>) } }, "boolean");
        kernel = Array.isArray(reply.min) && Array.isArray(reply.max) ? { min: reply.min as number[], max: reply.max as number[] } : undefined;
        if (!kernel) rows.push(`${kind} ${turn} ${place}: toolBox answered ${JSON.stringify(reply).slice(0, 300)}`);
      } catch (err) {
        kernel = undefined;
        rows.push(`${kind} ${turn} ${place}: toolBox failed ${String(err)}`);
      }
      const toolMm = probe.toolMm as Box | undefined;
      rows.push(`${kind.padEnd(9)} turn ${JSON.stringify(turn).padEnd(10)} ${place.padEnd(6)} toolMm ${JSON.stringify(toolMm)} kernel ${JSON.stringify(kernel?.min.map((v) => +v.toFixed(4)))}..${JSON.stringify(kernel?.max.map((v) => +v.toFixed(4)))} off ${gap(toolMm, kernel).toFixed(5)}`);
      check(`${kind} ${turn} by ${place}: the probe answers`, probe.ok === true || probe.code === "does-not-fit", probe);
      check(`${kind} ${turn} by ${place}: toolMm equals the kernel's box of the tool`, within(toolMm, kernel, EPS), { toolMm, kernel });
      // Where it landed, per the table, from the kernel's own box of the unturned tool.
      if (turn.every((v) => v === 0) && kernel) {
        const spec = primitiveFrom({ ...fields, [place]: at }) as PrimitiveSpec;
        const own = primitiveBounds(spec);
        if (place === "corner" && kind !== "gear") check(`${kind} by corner: the kernel's box starts at corner`, [0, 1, 2].every((i) => Math.abs(kernel!.min[i]! - at[i]!) <= EPS), { kernel, at });
        if (place === "corner" && kind === "gear") check(`gear by corner: the kernel's box starts at corner in Z and within the tip circle in X and Y`, Math.abs(kernel.min[2]! - at[2]!) <= EPS && kernel.min[0]! >= at[0]! - EPS && kernel.min[1]! >= at[1]! - EPS, { kernel, at });
        if (place === "centre" && (kind === "box" || kind === "wedge" || kind === "sphere" || kind === "ellipsoid" || kind === "torus" || kind === "cylinder" || kind === "tube")) {
          const mid = [0, 1, 2].map((i) => (kernel!.min[i]! + kernel!.max[i]!) / 2);
          check(`${kind} by centre: the kernel's box is centred there`, [0, 1, 2].every((i) => Math.abs(mid[i]! - at[i]!) <= EPS), { mid, at, own });
        }
      }
    }
  }
}
console.log(rows.join("\n"));

// --- 2. A saved project with origin steps: reopened without the engine's solid, replayed, byte-identical.
{
  const first = new Session(loadEngineWorker(root));
  const id = String((await first.call("solid_new", { primitive: "box", dx: 30, dy: 30, dz: 20 })).object);
  for (const op of [
    { kind: "boolean", op: "cut", primitive: "box", dx: 4, dy: 4, dz: 4, corner: [-2, -2, 17] },
    { kind: "boolean", op: "cut", primitive: "cylinder", radius: 2, height: 6, centre: [8, 8, 18] },
    { kind: "boolean", op: "fuse", primitive: "sphere", radius: 3, centre: [-8, 8, 20] },
    { kind: "boolean", op: "cut", primitive: "cylinder", radius: 1, height: 40, centre: [0, -8, 10], turn: [0, 90, 0] },
  ]) {
    const done = await first.call("model_apply", { object: id, probe: true, op });
    check(`the project's step ${String(op.primitive)} applies`, done.ok === true, done);
  }
  await first.call("model_commit", { object: id });
  const saved = await first.call("project_save", { name: "origins.lime" });
  const doc = JSON.parse(readFileSync(String(saved.path), "utf8")) as { objects: { brep?: unknown }[] };
  for (const row of doc.objects) delete row.brep;
  writeFileSync(String(saved.path), JSON.stringify(doc));
  const firstObj = first.objects.find((row) => row.id === id)!;
  const ops = (tree: typeof firstObj.tree) => JSON.stringify([...(tree?.nodes.values() ?? [])].map((node) => [node.id, node.op, node.fingerprint]));
  const second = new Session(loadEngineWorker(root));
  let opened = await second.call("project_open", { path: "origins.lime" });
  for (let round = 0; opened.status === "running" && round < 20; round += 1) opened = await second.call("slice_wait", { job: opened.job, timeoutS: 30 });
  const back = second.objects[0];
  check("a saved project with origin steps reopens", opened.ok === true && !!back, opened);
  const storedOps = [...(back?.tree?.nodes.values() ?? [])].map((node) => (node.op ?? {}) as { origin?: number[] });
  check("its steps are stored by origin", storedOps.filter((op) => Array.isArray(op.origin)).length >= 4, storedOps);
  check("and rebuild byte-identical: the same ops and kernel fingerprints", ops(back?.tree) === ops(firstObj.tree), { before: ops(firstObj.tree), after: ops(back?.tree) });
  const describedA = await first.call("model_describe", { object: id });
  const describedB = await second.call("model_describe", { object: back!.id });
  check("and the same solid", describedA.volumeMm3 === describedB.volumeMm3 && JSON.stringify(describedA.bounds) === JSON.stringify(describedB.bounds), { a: [describedA.volumeMm3, describedA.bounds], b: [describedB.volumeMm3, describedB.bounds] });
  console.log(`project volume ${String(describedA.volumeMm3)} / ${String(describedB.volumeMm3)}`);
}

if (failed) {
  console.error(`placement-occt: ${failed} failed`);
  process.exit(1);
}
console.log("placement-occt: ok");
process.exit(0);
