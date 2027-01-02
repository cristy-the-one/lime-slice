/**
 * docs/plan-native-recipes.md 7.1: the queue of booleans a recipe run keeps, against a stand-in port. Grouping (same
 * kind, boxes apart, moves only past tools it misses), what flushes a part's queue, the explicit queue's refusals, and
 * a late refusal that asks for the run to be built again one by one.
 */
import type { Box } from "../modeling/anchors.ts";
import { parseUnread, reportedColumn, unreadKeys, type RecipeCallSite, type RecipeReply } from "./host.ts";
import type { ModelOp } from "../model-tree.ts";
import type { SolidView } from "../modeling/model-calls.ts";
import { groupSkipsMesh, guardReadsBefore, liteSolid, planGroups, queuedGuard, queueSummary, RecipeQueue, readsAssembly, replayNote, type QueueKind, type QueuePort } from "./queue.ts";
import { runInOne, type StepsPort } from "../modeling/run-steps.ts";
import { done, eq } from "../test-kit.ts";

const box = (x: number, w = 2): Box => ({ min: [x, 0, 0], max: [x + w, 2, 2] });
const tool = (kind: QueueKind, x: number, w = 2) => ({ kind, box: box(x, w) });

// --- Grouping.
// gears-on-sphere: per gear a fuse (the gear), a fuse on it (the hub) and a cut in the hub (the bore); gears apart.
const gears = [0, 10, 20].flatMap((x) => [tool("fuse", x, 4), tool("fuse", x + 1, 2), tool("cut", x + 1.5, 1)]);
eq("gears, hubs and bores become three booleans", planGroups(gears), [[0, 3, 6], [1, 4, 7], [2, 5, 8]]);
eq("tools apart of one kind are one boolean", planGroups([tool("cut", 0), tool("cut", 5), tool("cut", 10)]), [[0, 1, 2]]);
eq("an overlapping cut after a fuse keeps its place", planGroups([tool("fuse", 0), tool("cut", 1), tool("fuse", 5)]), [[0, 2], [1]]);
eq("a fuse over that cut does not move ahead of it", planGroups([tool("fuse", 0), tool("cut", 1), tool("fuse", 1.5)]), [[0], [1], [2]]);
eq("overlapping tools of one kind stay apart", planGroups([tool("fuse", 0), tool("fuse", 1)]), [[0], [1]]);
const merged = (kind: QueueKind, x: number) => ({ ...tool(kind, x), merge: true });
eq("a merging boolean never joins an extrude's group", planGroups([merged("fuse", 0), tool("fuse", 5), merged("fuse", 10)]), [[0, 2], [1]]);
eq("merging booleans apart are one boolean", planGroups([merged("cut", 0), merged("cut", 5)]), [[0, 1]]);

// --- The queue, against a port that records what it was asked.
interface Seen { kind: string; detail: unknown }
function stand(opts: { refuseGroup?: { reason: string; index?: number }; refuseOne?: (site: RecipeCallSite) => string | null } = {}) {
  const seen: Seen[] = [];
  const port: QueuePort = {
    tool: async (_object, op) => (op.kind === "boolean" ? { kind: op.op === "cut" ? "cut" : "fuse", box: box(Number(op.x ?? 0)) } : null),
    partBox: () => ({ min: [-100, -100, -100], max: [100, 100, 100] }),
    build: async (_object, ops, groups) => {
      seen.push({ kind: "build", detail: { lines: ops.map((q) => q.site.line), groups } });
      return opts.refuseGroup ? { ok: false, ...opts.refuseGroup } : { ok: true };
    },
    applyOne: async (site) => {
      seen.push({ kind: "one", detail: site.line });
      const no = opts.refuseOne?.(site);
      return no ? { ok: false, error: no } : { ok: true, result: { ok: true } };
    },
  };
  return { port, seen };
}
let id = 0;
/** Every call of these tests is at column 7 of its line, unless it says otherwise. */
const site = (tool: string, line: number, args: Record<string, unknown>, col = 7): RecipeCallSite => ({ id: ++id, tool, line, col, args });
/** lust's marks for unread `s.apply` calls at column 7 of `lines`, as the queue takes them (`unreadKeys`). */
const marks = (...lines: number[]) => unreadKeys(lines.map((line) => ({ line, col: 7 })));
const cut = (line: number, x: number, extra: Record<string, unknown> = {}) => site("model_apply", line, { object: "obj_1", op: { kind: "boolean", op: "cut", x }, probe: true, ...extra });
const inner = (seen: Seen[]) => async (s: RecipeCallSite): Promise<RecipeReply> => {
  seen.push({ kind: "inner", detail: `${s.tool}@${s.line}` });
  return { ok: true, result: { ok: true } };
};

{
  const { port, seen } = stand();
  const q = new RecipeQueue(port, marks(10), { silent: true, timeLimitS: 30 });
  const a = await q.call(cut(10, 0), inner(seen));
  const b = await q.call(cut(10, 5), inner(seen));
  eq("an unread line is answered queued", [a, b].map((r) => r.ok && (r.result as { queued?: boolean }).queued), [true, true]);
  eq("nothing is built yet", seen, []);
  await q.call(site("faces_find", 20, { object: "obj_1" }), inner(seen));
  eq("a read of the part builds its queue first, as one boolean", seen, [{ kind: "build", detail: { lines: [10, 10], groups: [[0, 1]] } }, { kind: "inner", detail: "faces_find@20" }]);
  await q.call(cut(10, 0), inner(seen));
  await q.call(site("faces_find", 20, { object: "obj_2" }), inner(seen));
  eq("a read of another part does not", seen.slice(2), [{ kind: "inner", detail: "faces_find@20" }]);
  await q.call(cut(30, 9), inner(seen));
  eq("a line whose reply is read builds the queue, then itself in its place", seen.slice(3), [{ kind: "one", detail: 10 }, { kind: "inner", detail: "model_apply@30" }]);
  await q.call(cut(10, 0), inner(seen));
  await q.call(cut(10, 4), inner(seen));
  await q.call(site("faces_find", 21, { object: "obj_1" }), inner(seen));
  await q.call(cut(10, 0), inner(seen));
  await q.call(site("faces_find", 21, { object: "obj_1" }), inner(seen));
  const summary = queueSummary(q.report);
  eq("the reply counts what queued and how many booleans it took", summary.queued, { applies: 6, booleans: 4 });
  eq("a read that kept building the queue is a hint", summary.queueHints?.[0], "faces_find at line 21 built the queue 2 times (3 applies); read before the loop of applies so they build together.");
  // Placing a part reads no shape: what is queued on it stays queued, and the reply leaves out the box it cannot know.
  let frame: "own" | "free" | "model" = "free";
  const place = (args: Record<string, unknown>) => site("model_place", 40, { object: "obj_1", ...args });
  const boxed = async (s: RecipeCallSite): Promise<RecipeReply> => { seen.push({ kind: "inner", detail: `${s.tool}@${s.line}` }); return { ok: true, result: { ok: true, assembledMm: {} } }; };
  const waits = async (source: string, call: RecipeCallSite, queued = cut(10, 0)) => {
    const at = seen.length, mine = new RecipeQueue({ ...port, frameOf: () => frame }, marks(10), { silent: true, timeLimitS: 30, source });
    await mine.call(queued, inner(seen));
    const reply = await mine.call(call, boxed);
    return seen.slice(at).map((row) => row.kind).join() === "inner" && reply.ok && !("assembledMm" in (reply.result as object));
  };
  eq("an attach with its joint leaves the queue alone", await waits("", place({ to: "obj_2", x: 1, joint: { kind: "hinge" }, colour: "#a0b0c0" })), true);
  eq("so do a colour and a material", [await waits("", place({ colour: "#a0b0c0" })), await waits("", site("object_place", 40, { object: "obj_1", material: "brass" }))], [true, true]);
  eq("a move of a part whose numbers are typed in model space builds it first", await waits("", place({ x: 5 })), false);
  frame = "own";
  eq("a move of an assembly's member does not", await waits("", place({ x: 5 })), true);
  eq("a joint driven until it touches does", await waits("", place({ until: { contact: "any", dir: 1 } })), false);
  eq("so does a recipe that reads the box of a placement", await waits('r.at("assembledMm.max")', place({ to: "obj_2" })), false);
  eq("and a queue the recipe asked for", await waits("", place({ to: "obj_2" }), cut(10, 0, { queue: "later" })), false);
  frame = "model";
  eq("a part that stands elsewhere is built before it is attached", await waits("", place({ to: "obj_2" })), false);

  // docs/plan-kicad-parts.md section 9 (5.5): a run of 2 s or less gets no hints; the count stays.
  eq("a run of 2 s gets the count and no hint", queueSummary(q.report, (line) => line, 2000), { queued: { applies: 6, booleans: 4 } });
  eq("a run just over 2 s gets the hint", queueSummary(q.report, (line) => line, 2001).queueHints?.[0], summary.queueHints?.[0]);
}

{
  const { port, seen } = stand();
  const q = new RecipeQueue(port, marks(10), { silent: true, timeLimitS: 30 });
  await q.call(site("queue", 5, { silent: false }), inner(seen));
  await q.call(cut(10, 0), inner(seen));
  eq("queue(false) builds every apply in its place", seen, [{ kind: "inner", detail: "model_apply@10" }]);
}

{
  // Two applies on one line, one read and one not: lust marks the call, not the line, so only the unread one queues.
  const { port, seen } = stand();
  const q = new RecipeQueue(port, marks(10), { silent: true, timeLimitS: 30 });
  const unread = await q.call(cut(10, 0), inner(seen));
  const read = await q.call(site("model_apply", 10, { object: "obj_1", op: { kind: "boolean", op: "cut", x: 5 }, probe: true }, 52), inner(seen));
  eq("the unread call of a line queues and the read one beside it is built", [unread.ok && (unread.result as { queued?: boolean }).queued, read.ok && (read.result as { queued?: boolean }).queued, seen], [true, undefined, [{ kind: "one", detail: 10 }, { kind: "inner", detail: "model_apply@10" }]]);
  // A call that carries no column (a program that is not lime-recipe's) is never taken for a marked one.
  const bare = await q.call({ id: ++id, tool: "model_apply", line: 10, args: { object: "obj_1", op: { kind: "boolean", op: "cut", x: 0 }, probe: true } }, inner(seen));
  eq("a call without a column is built in its place", bare.ok && (bare.result as { queued?: boolean }).queued, undefined);
}

{
  // No marks at all (a lust older than 0.3.0): nothing queues silently, s.queue(true) cannot turn it on, no line is
  // blamed for a read, and the explicit queue still works.
  const { port, seen } = stand();
  const q = new RecipeQueue(port, unreadKeys(undefined), { silent: true, timeLimitS: 30 });
  await q.call(site("queue", 5, { silent: true }), inner(seen));
  for (let i = 0; i < 5; i += 1) await q.call(cut(10, i * 3), inner(seen));
  eq("without marks every apply is built in its place", [q.silent, seen.length, seen.every((row) => row.kind === "inner")], [false, 5, true]);
  eq("and the reply has no hint about reads", queueSummary(q.report), {});
  const later = await q.call(cut(40, 0, { queue: "later" }), inner(seen));
  eq("apply_later still queues", later.ok && (later.result as { queued?: boolean }).queued, true);
}

{
  // lust's lines, as `lust build --json --mark-unread lime_recipe::Session::apply` writes them on a passing build.
  const main = "C:\\slots\\slot-0\\src/main.rs";
  const line = (fn: string, file: string, at: number, col: number) => JSON.stringify({ schema: 1, kind: "unread_result", fn, file, span: { start: 1, end: 6, line: at, col, end_line: at, end_col: col + 5 } });
  const stdout = [
    line("lime_recipe::Session::apply", main, 2, 7),
    line("lime_recipe::Session::apply", "C:\\slots\\lime-recipe\\src/lib.rs", 3, 7),
    line("lime_recipe::Session::call", main, 2, 7),
    '{"schema":1,"kind":"diagnostic","code":"L0001","severity":"warning","span":{"line":2,"col":1}}',
    "opt: cached optimised build",
    line("lime_recipe::Session::apply", main, 3, 4),
    line("lime_recipe::Session::apply", main, 4, 7),
    line("lime_recipe::Session::apply", main, 5, 7),
    line("lime_recipe::Session::apply", main, 5, 46),
    line("lime_recipe::Session::apply", main, 9, 7),
  ].join("\n");
  // Line 3 is indented with a tab, line 4 with two and a space; line 5 has text outside ASCII between its two calls;
  // line 9 is past the text.
  const text = ["fn main() {", "    s.apply(a)?;", "\ts.apply(a)?;", "\t\t s\t.apply(a)?;", "    s.apply(a)?; s.log(\"é 日本\"); s.apply(b)?;", "}"].join("\n");
  eq("only the recipe's own s.apply calls are marks, at the column each call reports", parseUnread(stdout, main, text), [{ line: 2, col: 7 }, { line: 3, col: 7 }, { line: 4, col: 16 }, { line: 5, col: 7 }]);
  eq("a tab counts four, and a call after text outside ASCII is not claimed", [reportedColumn("\ts.apply", 4), reportedColumn("é s.apply", 6), reportedColumn("s.apply", 3)], [7, null, 3]);
  eq("as line:col keys", [...(unreadKeys(parseUnread(stdout, main, text)) ?? [])].slice(0, 2), ["2:7", "3:7"]);
  eq("no answer from lust is no marks, not an empty set", unreadKeys(undefined), null);
}

{
  // The explicit queue: refusals come back from flush, each with its line, built one by one to say which.
  const { port, seen } = stand({ refuseGroup: { reason: "Open CASCADE did not complete the boolean" }, refuseOne: (s) => (s.line === 41 ? "The cut does not change the part." : null) });
  const q = new RecipeQueue(port, marks(), { silent: true, timeLimitS: 30 });
  await q.call(cut(40, 0, { queue: "later" }), inner(seen));
  await q.call(cut(41, 5, { queue: "later" }), inner(seen));
  const flushed = await q.call(site("flush", 50, { object: "obj_1" }), inner(seen));
  eq("flush reports the refused op by its place and line", flushed, { ok: true, result: { ok: true, applied: 1, failures: [{ index: 1, reason: "The cut does not change the part.", line: 41 }] } });
  eq("and the run goes on", q.replay, null);
}

{
  // A silent op refused inside a group: the run must be built again one by one, naming the op's line.
  const { port, seen } = stand({ refuseGroup: { reason: "The cut does not change the part.", index: 1 } });
  const q = new RecipeQueue(port, marks(10, 11), { silent: true, timeLimitS: 30 });
  await q.call(cut(10, 0), inner(seen));
  await q.call(cut(11, 5), inner(seen));
  const done = await q.flushAll();
  eq("a late refusal ends the run for its replay", done?.ok === false && (done as { fatal?: boolean }).fatal, true);
  eq("naming the op the engine named", q.replay, { line: 11, reason: "The cut does not change the part." });
  // A helper's line is every part's: the reply names the part too (found 2026-12-26 on a theatre of 181 parts).
  const named = new RecipeQueue({ ...port, nameOf: (object) => (object === "obj_1" ? "Track" : undefined) }, marks(10, 11), { silent: true, timeLimitS: 30 });
  await named.call(cut(10, 0), inner(seen));
  await named.call(cut(11, 5), inner(seen));
  await named.flushAll();
  eq("and the part, when the host knows its name", replayNote(named.replay!, 712), "Built one by one: the tool at line 712 was refused inside a queued boolean on Track (The cut does not change the part.).");
}

{
  // Not a plain tool: built in its place, so its own answer comes back at its line.
  const { port, seen } = stand();
  const q = new RecipeQueue(port, marks(10, 12), { silent: true, timeLimitS: 30 });
  await q.call(cut(10, 0), inner(seen));
  await q.call(site("model_apply", 12, { object: "obj_1", op: { kind: "fillet" }, probe: true }), inner(seen));
  eq("a fillet builds the queue, then itself", seen, [{ kind: "one", detail: 10 }, { kind: "inner", detail: "model_apply@12" }]);
}

{
  // A cancel, or the run's time limit, stops the build before the next boolean: the run ends, with no replay.
  const { port, seen } = stand();
  const abort = new AbortController();
  const q = new RecipeQueue(port, marks(10), { silent: true, timeLimitS: 30, signal: abort.signal });
  await q.call(cut(10, 0), inner(seen));
  abort.abort();
  const done = await q.flushAll();
  eq("a cancel stops the queue's build", [done?.ok, (done as { error?: string })?.error, q.replay, seen.length], [false, "The recipe was cancelled.", null, 0]);
  // The limit is long enough that the call itself is never late: at 80 % of the limit a call builds the queue on the
  // spot, and with a 1 ms limit a slow machine reached that inside the call, so the flush below had nothing to stop.
  const late = new RecipeQueue(port, marks(10), { silent: true, timeLimitS: 0.2 });
  await late.call(cut(10, 0), inner(seen));
  await new Promise((resolve) => setTimeout(resolve, 260));
  eq("so does the time limit", (await late.flushAll() as { error?: string })?.error, "The recipe ran past its 0.2 s limit and was stopped. Raise it with timeoutS (at most 600) or a //! budget: line in the recipe.");
}

// --- A flush meshes only what is read: every group but the last skips its mesh unless it holds a primitive boolean.
{
  const prim = (op: "fuse" | "cut", x: number) => ({ kind: "boolean", op, primitive: "box", origin: [x, 0, 0], size: [2, 2, 2], radius: 0, height: 0, turn: [0, 0, 0] }) as unknown as ModelOp;
  const extrude = { kind: "extrude", op: "fuse" } as unknown as ModelOp;
  const skips = (groups: ModelOp[][]) => groups.map((_, g) => groupSkipsMesh(groups, g));
  eq("gears, hubs, bores: only the gears' extrudes skip the mesh", skips([[extrude, extrude], [prim("fuse", 0)], [prim("cut", 0)]]), [true, false, false]);
  eq("the last group is always meshed", skips([[extrude]]), [false]);
  eq("extrudes before extrudes skip it", skips([[extrude], [extrude], [extrude]]), [true, true, false]);
  eq("a group with one primitive boolean among extrudes is meshed", skips([[extrude, prim("fuse", 0)], [extrude]]), [false, false]);

  // Three triangles on one edge: pieces meeting along a line, inside the box of a primitive at x 0.
  const fan = (x: number) => [x, 1, 0, x, 1, 2, x + 1, 0, 1, x, 1, 0, x, 1, 2, x + 1, 2, 1, x, 1, 0, x, 1, 2, x - 1, 1, 1];
  const clean = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const solid = (positions: number[], volumeMm3 = 100) => ({ volumeMm3, positions });
  eq("the guard reads the solid before only when pieces meet along an edge after", [guardReadsBefore([prim("fuse", 0)], solid(clean)), guardReadsBefore([prim("fuse", 0)], solid(fan(1))), guardReadsBefore([extrude], solid(fan(1))), guardReadsBefore([prim("fuse", 0)], null)], [false, true, false, false]);
  // The same verdict with the mesh before left out whenever the guard does not read it.
  const meshes = [clean, fan(1), [...fan(1), ...fan(1.5)]];
  const opSets = [[prim("fuse", 0)], [prim("cut", 0)], [extrude], [extrude, prim("fuse", 0)], [prim("fuse", 0), prim("fuse", 40)]];
  let same = 0;
  let asked = 0;
  for (const ops of opSets) {
    for (const before of meshes) {
      for (const after of meshes) {
        for (const volumes of [[100, 101], [100, 50]]) {
          const full = queuedGuard(ops, solid(before, volumes[0]), solid(after, volumes[1]));
          const reads = guardReadsBefore(ops, solid(after, volumes[1]));
          if (reads) asked += 1;
          const lean = queuedGuard(ops, solid(reads ? before : [], volumes[0]), solid(after, volumes[1]));
          if (full === lean) same += 1;
        }
      }
    }
  }
  eq("the guard's verdict is the same without the mesh before, whenever it is not read", [same, asked > 0 && asked < 90], [90, true]);
  eq("and a touching edge that was there before is still not this group's", queuedGuard([prim("fuse", 0)], solid(fan(1)), solid(fan(1))), null);

  const prior = { id: 3, volumeMm3: 8000, editable: true, fingerprint: { volumeMm3: 8000, faces: 6, edges: 12 }, positions: new Float32Array(9), triangles: new Uint32Array(3), faces: [], edges: [], lines: [], bounds: { min: [0, 0, 0], max: [20, 20, 20] } } as unknown as SolidView;
  const lite = liteSolid({ id: 7, format: "lime-solid-lite", fingerprint: { volumeMm3: 8100, faces: 10, edges: 24 } }, prior, [{ min: [18, 0, 0], max: [25, 5, 5] }, { min: [-3, 0, 0], max: [1, 5, 30] }]);
  eq("an unmeshed group's solid: its step, volume and fingerprint, no faces, the box grown by its fuse tools", lite && [lite.id, lite.volumeMm3, lite.fingerprint, lite.positions.length, lite.bounds], [7, 8100, { volumeMm3: 8100, faces: 10, edges: 24 }, 0, { min: [-3, 0, 0], max: [25, 20, 30] }]);
  eq("a cut group keeps the part's box", liteSolid({ id: 7, format: "lime-solid-lite", fingerprint: { volumeMm3: 7000, faces: 10, edges: 24 } }, prior, [])?.bounds, { min: [0, 0, 0], max: [20, 20, 20] });
  eq("a meshed reply, or no solid before, is not a light solid", [liteSolid({ id: 7, format: "lime-solid", fingerprint: { volumeMm3: 1, faces: 1, edges: 1 } }, prior, []), liteSolid({ id: 7, format: "lime-solid-lite", fingerprint: { volumeMm3: 1, faces: 1, edges: 1 } }, null, [])], [null, null]);
}

// A batch in one boolean is judged as a single step is. Open CASCADE once dropped a rack, kept the two pins fused on it,
// and said it was done.
{
  const pin = (at: number) => ({ kind: "boolean", op: "fuse", primitive: "cylinder", radius: 1.3, height: 4, centre: [at, 0, 3.5] });
  const run = async (after: number) => {
    let node = 1, volumeMm3 = 3083;
    const port = {
      anchored: (op: unknown) => ({ op }), bake: (op: unknown) => ({ op, typed: op }), current: () => node, budgetMs: 1000,
      solid: () => ({ volumeMm3, positions: new Float32Array(0), fingerprint: null, bounds: null }),
      probeApply: async () => { node = 2; volumeMm3 = after; return { probed: { ok: true }, done: { ok: true, node: "node_2" } }; },
      back: async (to: number) => { node = to; volumeMm3 = 3083; return null; },
    };
    const reply = await runInOne(port as unknown as StepsPort, [pin(0), pin(20)], "fuse", undefined);
    return [reply.ok, reply.code, String(reply.reason ?? "").includes("the part would be lost"), node];
  };
  eq("two pins that lose the part are refused, and taken back", await run(50), [false, "step-guard", true, 1]);
  eq("two pins that fit stay", await run(3110), [true, undefined, false, 2]);
}

// A check of the assembly reads parts the call does not name: theirs must be built first (the anneal findings, 2).
eq("what reads the assembly", [readsAssembly("model_check", { object: "a", interference: true }), readsAssembly("model_place", { object: "a", until: { dir: 1 } }), readsAssembly("model_check", { object: "a" }), readsAssembly("model_check", { interference: false }), readsAssembly("model_apply", { sweep: 1 })], [true, true, false, false, false]);

done("queue: all passed");
