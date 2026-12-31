/**
 * `separate: true`, on real Open CASCADE: what a step adds may stand apart from the part, a body of its own in the same
 * solid. Every step that adds takes it, over MCP and in a run in the window; without it the refusal stays and names it;
 * a hollow it would seal is refused either way; and the part it leaves is saved, edited, exported and sliced as one.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";
import { AppRecipeCalls } from "../src/recipe/app-calls.ts";
import { check, done } from "../src/test-kit.ts";
import { bridge, ci, type Reply, show } from "./test-kit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("separate-piece-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("separate-piece-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-separate-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";

const engine = loadEngineWorker(root), session = new Session(engine);
const call = async (tool: string, args: unknown = {}) => (await session.call(tool, args)) as Reply;
const kernel = async (request: object) => JSON.parse(await engine.modelTree(JSON.stringify(request))) as Record<string, unknown>;
const run = new AppRecipeCalls(null, { tree: async (_key, _node, request) => kernel(request), open: kernel }, { chordMm: 0.05 });
const inWindow = async (tool: string, args: Record<string, unknown>): Promise<Reply> => {
  const reply = await run.call({ id: 1, tool, line: 1, col: 1, args });
  return reply.ok ? (reply.result as Reply) : { ok: false, reason: reply.error };
};
await call("project_create", {});

const leg = { primitive: "box", dx: 10, dy: 10, dz: 40, centre: [0, 0, 20] };
const line = (to: number[]) => ({ kind: "line", to });
const steps: Record<string, Record<string, unknown>> = {
  "a box": { kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 10, dz: 40, centre: [30, 0, 20] },
  "a cylinder whose box overlaps the part": { kind: "boolean", op: "fuse", primitive: "cylinder", radius: 5, height: 40, centre: [9.8, 9.8, 20] },
  "a gear": { kind: "gear", op: "fuse", teeth: 12, module: 1, thickness: 5, centre: [30, 0, 3] },
  "an extrude": { kind: "extrude", op: "fuse", profile: [[25, -5], [35, -5], [35, 5], [25, 5]], depth: 40 },
  "an extrude of two outlines, one of them apart": { kind: "extrude", op: "fuse", loops: [[3, 13], [25, 35]].map(([a, b]) => ({ start: [a, -5], segments: [[b, -5], [b, 5], [a, 5], [a, -5]].map((to) => line(to as number[])) })), depth: 40 },
  "a loft": { kind: "loft", op: "fuse", sections: [[0, 5], [30, 3]].map(([z, r]) => ({ origin: [30, 0, z], radius: r })) },
};
for (const [host, on] of [["over MCP", call], ["in the window", inWindow]] as const) for (const [name, op] of Object.entries(steps)) {
  const object = String((await on("solid_new", { ...leg })).object);
  const alone = await on("model_apply", { object, probe: true, op });
  check(`${name} that misses the part is refused ${host}, and hears how it may stay`, alone.ok === false && /^This would add a separate/.test(String(alone.reason)) && String(alone.reason).includes("Or give separate: true"), show(alone));
  const made = await on("model_apply", { object, probe: true, op: { ...op, separate: true } });
  check(`${name} may stand apart ${host}`, made.ok === true, show(made));
}

// A second leg, mirrored: one object of two bodies.
const legs = String((await call("solid_new", { ...leg, name: "Legs" })).object);
const mirrored = await call("model_apply", { object: legs, probe: true, op: { kind: "mirror", normal: [1, 0, 0], origin: [15, 0, 0], keepOriginal: false, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 10, dz: 40, centre: [0, 0, 20], separate: true } } });
const volume = async () => Number(((await call("model_describe", { object: legs })) as { volumeMm3?: number }).volumeMm3);
check("a mirrored leg stands apart", mirrored.ok === true && Math.abs((await volume()) - 8000) < 1e-3, show([mirrored, await volume()]));
const other = await call("model_apply", { object: legs, probe: true, op: { kind: "boolean", op: "cut", primitive: "cylinder", radius: 2, height: 60, centre: [30, 0, 20] } });
check("a later step works on the second body alone", other.ok === true && Math.abs((await volume()) - (8000 - Math.PI * 4 * 40)) < 0.01, show(other));
const checked = await call("model_check", { object: legs });
check("it is a closed solid to print", checked.ok === true && !/does not close|open edge/.test(show(checked)), show(checked).slice(0, 400));
const step = await call("model_export_step", { object: legs, name: "legs" });
check("the STEP file holds both bodies", step.ok === true && (readFileSync(String(step.path), "utf8").match(/MANIFOLD_SOLID_BREP/g) ?? []).length === 2, show(step));
const saved = await call("project_save", { name: "legs" });
await call("project_open", { path: String(saved.path) });
const again = await call("model_edit", { object: legs, probe: true, node: (mirrored.nodes as string[] | undefined)?.[0] ?? mirrored.node, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 12, dy: 10, dz: 40, centre: [30, 0, 20], separate: true } });
check("saved and opened again, the step is still separate and can be edited", saved.ok === true && again.ok === true && Math.abs((await volume()) - (8800 - Math.PI * 4 * 40)) < 0.01, show([saved, again, await volume()]));
const joined = await call("model_apply", { object: legs, probe: true, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 40, dy: 10, dz: 8, centre: [15, 0, 44 - 1] } });
check("a hip joins the two again without a word about pieces", joined.ok === true, show(joined));

// Two parts into one, each where it stands.
const left = String((await call("solid_new", { ...leg })).object), right = String((await call("solid_new", { ...leg, centre: [30, 0, 20] })).object);
const fused = await call("model_apply", { object: left, probe: true, op: { kind: "join", op: "fuse", toolObject: right, separate: true } });
check("another part joins as a separate piece", fused.ok === true, show(fused));

// All copies in one boolean.
const post = String((await call("solid_new", { ...leg })).object);
const row = await call("model_apply_batch", { object: post, combine: "fuse", ops: [20, 40, 60].map((x) => ({ kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 10, dz: 40, centre: [x, 0, 20], separate: true })) });
check("several at once stand apart", row.ok === true, show(row));
const mixed = await call("model_apply_batch", { object: post, combine: "fuse", ops: [80, 100].map((x, i) => ({ kind: "boolean", op: "fuse", primitive: "box", dx: 10, dy: 10, dz: 40, centre: [x, 0, 20], ...(i ? { separate: true } : {}) })) });
check("one boolean of some separate and some not is refused, and says why", mixed.ok === false && show(mixed).includes("all separate or none"), show(mixed));

// What it does not excuse: a hollow sealed inside, and a cut.
const cup = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 20, centre: [0, 0, 10] })).object);
await call("model_apply", { object: cup, probe: true, op: { kind: "boolean", op: "cut", primitive: "box", dx: 10, dy: 10, dz: 12, centre: [0, 0, 14] } });
const lid = await call("model_apply", { object: cup, probe: true, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 20, dy: 20, dz: 4, centre: [0, 0, 21], separate: true } });
check("a lid that seals a hollow is refused all the same", lid.ok === false && String(lid.reason).startsWith("This would seal off a hollow"), show(lid));
const bored = await call("model_apply", { object: cup, probe: true, op: { kind: "boolean", op: "cut", primitive: "cylinder", radius: 1, height: 60, centre: [8, 8, 10], separate: true } });
check("separate goes with a fuse", bored.ok === false && String(bored.reason).includes('goes with op: "fuse"'), show(bored));

const plated = await call("model_commit", { object: legs });
const started = await call("slice_start", {}), sliced = started.job ? await call("slice_wait", { job: started.job }) : started;
check("and it slices", plated.ok === true && sliced.ok === true, show([plated, sliced]).slice(0, 600));
done("separate-piece-occt: ok");
process.exit(0);
