/**
 * plan_run against the stand-in engine: references between steps, a bad reference, a refused middle step, and a plan
 * that runs past the reply time and answers with a job.
 */
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeEngine } from "./engine.ts";
import { GUIDES } from "./guides.ts";
import { planProblem, resolveReferences } from "./plan.ts";
import { Session } from "./session.ts";
import { autosavePath } from "./autosave.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-plan-"));

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

async function reply(session: Session, name: string, args: unknown): Promise<Record<string, unknown> | string> {
  try {
    return await session.call(name, args);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

type StepRow = { step: number; tool: string; ok?: boolean; result?: Record<string, unknown> };

// The next step must not start until the first changed plate is on disk.
{
  const originalWorkspace = process.env.LIME_MCP_WORKSPACE;
  process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-plan-save-"));
  const session = new Session(fakeEngine());
  const originalCall = session.runCall.bind(session);
  let savedBeforeNext = false;
  session.runCall = (name, args, meta, inPlan) => {
    if (name === "session_info") {
      const path = autosavePath();
      savedBeforeNext = !!path && existsSync(path) && (JSON.parse(readFileSync(path, "utf8")) as { objects: unknown[] }).objects.length === 1;
    }
    return originalCall(name, args, meta, inPlan);
  };
  const result = await session.call("plan_run", { steps: [{ tool: "solid_new", args: { primitive: "box", dx: 10, dy: 10, dz: 10 } }, { tool: "session_info" }] });
  check("a completed plan step is saved before the next starts", result.ok === true && savedBeforeNext);
  const path = autosavePath()!;
  renameSync(path, join(process.env.LIME_MCP_WORKSPACE, "autosave-2147483646.lime"));
  const restarted = new Session(fakeEngine());
  const recovered = await restarted.call("slice_wait", { job: "job_1" });
  const recovery = recovered.plan as { total?: number; completed?: { step: number; tool: string }[] } | undefined;
  check("a restarted server reports the saved plan steps", recovered.status === "lost" && recovery?.total === 2 && JSON.stringify(recovery.completed) === JSON.stringify([{ step: 1, tool: "solid_new" }, { step: 2, tool: "session_info" }]), JSON.stringify(recovered));
  process.env.LIME_MCP_WORKSPACE = originalWorkspace;
}

// A plate that takes long to write is not written after every quick step (336 parts were given their material in eleven
// minutes, nearly all of it autosaves). A step that can run long still starts from a plate on disk, and the end is whole.
{
  const originalWorkspace = process.env.LIME_MCP_WORKSPACE;
  process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-mcp-plan-slow-"));
  const session = new Session(fakeEngine());
  const saved = () => JSON.parse(readFileSync(autosavePath()!, "utf8")) as { objects: { material?: string }[]; mcpPlanRecovery?: { completed: { step: number }[] } };
  const settled = session.autosaveSettled.bind(session), flush = session.flushAutosave.bind(session), original = session.runCall.bind(session);
  let writes = 0, beforeLong = 0;
  session.flushAutosave = (...args) => { writes += 1; flush(...args); };
  session.autosaveSettled = async () => { await settled(); await new Promise((resolve) => setTimeout(resolve, 250)); };
  session.runCall = (name, args, meta, inPlan) => {
    if (name === "model_apply_batch") beforeLong = saved().mcpPlanRecovery?.completed.length ?? 0;
    return original(name, args, meta, inPlan);
  };
  const steps = [
    { tool: "solid_new", args: { primitive: "box", dx: 10, dy: 10, dz: 10 } },
    ...Array.from({ length: 30 }, (_, i) => ({ tool: "object_place", args: { object: "$1.object", material: i % 2 ? "brass" : "steel" } })),
    { tool: "model_apply_batch", args: { object: "$1.object", ops: [{ kind: "scale", factor: 2 }] } },
    { tool: "object_place", args: { object: "$1.object", material: "glass" } },
  ];
  const plan = await session.call("plan_run", { steps });
  check("a plan of quick steps does not write the plate after each", plan.ok === true && writes <= 5, `${writes} writes for ${steps.length} steps: ${JSON.stringify(plan).slice(0, 300)}`);
  check("the plate is on disk before a step that can run long", beforeLong === 31, String(beforeLong));
  check("and whole at the plan's end", saved().mcpPlanRecovery?.completed.length === steps.length && saved().objects[0]?.material === "glass", JSON.stringify(saved().mcpPlanRecovery?.completed.length));
  process.env.LIME_MCP_WORKSPACE = originalWorkspace;
}

// A solid and its top face in one call, the face list read through a reference to the new object.
{
  const session = new Session(fakeEngine());
  const plan = await session.call("plan_run", {
    steps: [
      { tool: "solid_new", args: { primitive: "box", dx: 40, dy: 30, dz: 10 } },
      { tool: "faces_find", args: { object: "$1.object", normal: [0, 0, 1] } },
      { tool: "workplane_set", args: { object: "$1.object", faceIndex: "$2.faces.0.index" } },
    ],
  });
  const steps = plan.steps as StepRow[];
  const made = steps[0]?.result?.object;
  const faces = steps[1]?.result?.faces as { index: number; normal: number[] }[] | undefined;
  check("a plan makes a solid and reads its faces in one call", plan.ok === true && steps.length === 3 && typeof made === "string" && (faces?.length ?? 0) >= 1, JSON.stringify(plan).slice(0, 600));
  check("the reference handed step 2 the new object", steps[1]?.result?.ok === true && (faces?.[0]?.normal[2] ?? 0) > 0.99, JSON.stringify(steps[1]).slice(0, 400));
  check("a number reference stays a number", steps[2]?.result?.ok === true, JSON.stringify(steps[2]));
  const alone = await session.call("faces_find", { object: made, normal: [0, 0, 1] });
  check("the plan's step answers as the call alone does", JSON.stringify(alone.faces) === JSON.stringify(faces), JSON.stringify(alone).slice(0, 300));
  const history = await session.call("model_history", { object: made });
  check("the plan's steps are ordinary steps in the history", history.ok === true, JSON.stringify(history).slice(0, 300));
}

// References that cannot work are refused with the step and the path.
{
  const session = new Session(fakeEngine());
  const ahead = await reply(session, "plan_run", { steps: [{ tool: "faces_find", args: { object: "$2.object" } }, { tool: "session_info" }] });
  check("a reference to a later step is refused before anything runs", ahead === "Step 1: $2.object at args.object refers to step 2, which does not run before step 1. A reference names an earlier step, from 1.", String(ahead));
  const malformed = await reply(session, "plan_run", { steps: [{ tool: "session_info" }, { tool: "faces_find", args: { object: "$one.object" } }] });
  check("a malformed reference is refused with its path", malformed === "Step 2: \"$one.object\" at args.object is not a reference. Write \"$N.path\" with N an earlier step's number, e.g. \"$1.object\", or start with \"$$\" for a literal \"$\".", String(malformed));
  const nested = await reply(session, "plan_run", { steps: [{ tool: "plan_run", args: { steps: [{ tool: "session_info" }] } }] });
  check("plan_run cannot be a step", nested === "Step 1: plan_run cannot run inside a plan. Put its steps in this plan instead.", String(nested));
  const longer = await session.call("plan_run", { steps: Array.from({ length: 26 }, () => ({ tool: "session_info" })) });
  check("a plan can run more than 25 steps", longer.ok === true && (longer.steps as unknown[]).length === 26, JSON.stringify(longer).slice(0, 300));
  const tooMany = await reply(session, "plan_run", { steps: Array.from({ length: 251 }, () => ({ tool: "session_info" })) });
  check("more than 250 steps is refused", tooMany === "input.steps is too long.", String(tooMany));
  const missing = await session.call("plan_run", {
    steps: [
      { tool: "solid_new", args: { primitive: "box", dx: 10, dy: 10, dz: 10 } },
      { tool: "faces_find", args: { object: "$1.object", normal: [0, 0, 1] } },
      { tool: "workplane_set", args: { object: "$1.object", faceIndex: "$2.margins.0.value" } },
    ],
  });
  check(
    "a reference that names nothing stops the plan at that step",
    missing.ok === false && missing.failedStep === 3 && missing.reason === "Step 3: $2.margins.0.value names nothing: step 2's result has no margins." && (missing.steps as StepRow[]).length === 2,
    JSON.stringify(missing).slice(0, 400),
  );
}

// A refused middle step stops the plan; the steps before it stay, the steps after it do not run.
{
  const session = new Session(fakeEngine());
  const plan = await session.call("plan_run", {
    steps: [
      { tool: "solid_new", args: { primitive: "box", dx: 20, dy: 20, dz: 20 } },
      { tool: "model_apply", args: { object: "$1.object", op: { kind: "fillet", edges: [0], radius: 1 } } },
      { tool: "model_commit", args: { object: "$1.object" } },
    ],
  });
  const steps = plan.steps as (StepRow & { ok?: boolean; reason?: string })[];
  check(
    "a failing middle step stops the plan and says which",
    plan.ok === false && plan.failedStep === 2 && steps.length === 2 && steps[1]?.ok === false
      && String(plan.reason).startsWith("Step 2 (model_apply) failed: input.op.radius is not a field of this tool. A fillet op takes edges"),
    JSON.stringify(plan).slice(0, 600),
  );
  const listed = await session.call("plate_list", {});
  check("the steps before the failed one stay applied", (listed.objects as unknown[]).length === 1, JSON.stringify(listed).slice(0, 300));
  const refusedPlan = await session.call("plan_run", { steps: [{ tool: "object_select", args: { object: "obj_99" } }, { tool: "session_info" }] });
  check("a refusal (ok false) stops the plan too", refusedPlan.ok === false && refusedPlan.failedStep === 1 && String(refusedPlan.reason).startsWith("Step 1 (object_select) was refused: "), JSON.stringify(refusedPlan).slice(0, 300));
}

// A plan that runs past the reply time answers with a job; slice_wait returns the plan's result.
{
  process.env.LIME_MCP_REPLY_S = "0.2";
  process.env.LIME_MCP_FAKE_MODEL_MS = "150";
  const session = new Session(fakeEngine());
  const first = await session.call("plan_run", {
    steps: [
      { tool: "solid_new", args: { primitive: "box", dx: 20, dy: 20, dz: 20 } },
      { tool: "model_apply", args: { object: "$1.object", op: { kind: "scale", factor: 1.5 }, probe: true } },
      { tool: "model_apply", args: { object: "$1.object", op: { kind: "scale", factor: 0.5 }, probe: true } },
    ],
  });
  const busy = await session.call("model_undo", { object: "obj_1" });
  let done = first;
  for (let i = 0; i < 40 && first.status === "running" && done.status !== "done"; i += 1) done = await session.call("slice_wait", { job: first.job, timeoutS: 5 });
  delete process.env.LIME_MCP_REPLY_S;
  delete process.env.LIME_MCP_FAKE_MODEL_MS;
  check("an edit while the plan runs is refused with the plan's job", busy.ok === false && String(busy.reason).startsWith(`plan_run is still running in the background as ${String(first.job)}`), JSON.stringify(busy));
  check("a long plan answers with a job", first.status === "running" && first.tool === "plan_run", JSON.stringify(first).slice(0, 300));
  const planSave = JSON.parse(readFileSync(autosavePath()!, "utf8")) as { mcpPlanRecovery?: { job?: string; completed?: unknown[] } };
  check("the recovered plan uses the same job handle", planSave.mcpPlanRecovery?.job === first.job && planSave.mcpPlanRecovery?.completed?.length === 3, JSON.stringify(planSave.mcpPlanRecovery));
  check("slice_wait on the plan's job returns the plan's result", done.ok === true && done.status === "done" && (done.steps as unknown[]).length === 3, JSON.stringify(done).slice(0, 400));
}

// Which steps' results the reply carries in full.
{
  const steps = [
    { tool: "solid_new", args: { primitive: "box", dx: 40, dy: 30, dz: 10 } },
    { tool: "model_describe", args: { object: "$1.object" } },
    { tool: "faces_find", args: { object: "$1.object", normal: [0, 0, 1] } },
    { tool: "edges_find", args: { object: "$1.object" } },
    { tool: "workplane_set", args: { object: "$1.object", faceIndex: "$3.faces.0.index" } },
  ];
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const run = async (results?: string) => (await new Session(fakeEngine()).call("plan_run", { steps, ...(results ? { results } : {}) })) as { ok: boolean; steps: (StepRow & { ok?: boolean; object?: string })[] };
  const usual = await run();
  const last = await run("last");
  const all = await run("all");
  console.log(`a five-step plan: ${bytes(usual)} bytes by default, ${bytes(last)} with results last, ${bytes(all)} with results all`);
  check("by default the last step and the steps a reference names are in full", usual.ok === true && usual.steps.length === 5 && usual.steps[0]!.result?.object !== undefined && usual.steps[2]!.result?.faces !== undefined && usual.steps[4]!.result?.ok === true, JSON.stringify(usual).slice(0, 600));
  check("a step nobody read is {step, tool, ok} with its handles", JSON.stringify(usual.steps[1]) === JSON.stringify({ step: 2, tool: "model_describe", ok: true }) && JSON.stringify(usual.steps[3]) === JSON.stringify({ step: 4, tool: "edges_find", ok: true }), JSON.stringify(usual.steps[1]));
  check("results last keeps only the last step in full, with the handles of the rest", last.steps[4]!.result?.ok === true && last.steps[2]!.result === undefined && JSON.stringify(last.steps[0]) === JSON.stringify({ step: 1, tool: "solid_new", ok: true, object: last.steps[0]!.object }) && typeof last.steps[0]!.object === "string", JSON.stringify(last.steps[0]));
  check("results all gives every step's result", all.steps.every((row) => row.result !== undefined) && (all.steps[1]!.result as { faces?: unknown[] }).faces !== undefined);
  check("the default is smaller than all, and last smaller still", bytes(last) < bytes(usual) && bytes(usual) < bytes(all));
  const refusedPlan = (await new Session(fakeEngine()).call("plan_run", { results: "last", steps: [steps[0], steps[1], { tool: "model_describe", args: { object: "obj_99" } }, steps[3]] })) as { ok: boolean; failedStep?: number; steps: StepRow[] };
  check("a refused step is in full whatever the mode", refusedPlan.ok === false && refusedPlan.failedStep === 3 && refusedPlan.steps.length === 3 && (refusedPlan.steps[2]!.result as { ok?: boolean; reason?: string }).ok === false && typeof (refusedPlan.steps[2]!.result as { reason?: string }).reason === "string", JSON.stringify(refusedPlan).slice(0, 500));
}

// plan_run {path}: the steps from a workspace file, as a list or as {steps, results}.
{
  const dir = process.env.LIME_MCP_WORKSPACE!;
  const list = [{ tool: "solid_new", args: { primitive: "box", dx: 10, dy: 10, dz: 10 } }, { tool: "model_describe", args: { object: "$1.object" } }, { tool: "session_info" }];
  writeFileSync(join(dir, "plan-list.json"), JSON.stringify(list));
  writeFileSync(join(dir, "plan-object.json"), JSON.stringify({ steps: list, results: "all" }));
  writeFileSync(join(dir, "plan-bad.json"), "{not json");
  writeFileSync(join(dir, "plan-empty.json"), JSON.stringify({ nothing: true }));
  const fromList = (await reply(new Session(fakeEngine()), "plan_run", { path: "plan-list.json" })) as { ok?: boolean; steps?: StepRow[] };
  check("plan_run reads a JSON list of steps from a workspace file", typeof fromList === "object" && fromList.ok === true && fromList.steps?.length === 3, JSON.stringify(fromList).slice(0, 300));
  const fromObject = (await reply(new Session(fakeEngine()), "plan_run", { path: "plan-object.json" })) as { ok?: boolean; steps?: StepRow[] };
  check("a file of {steps, results} applies its results", typeof fromObject === "object" && fromObject.steps?.every((row) => row.result !== undefined) === true);
  const overridden = (await reply(new Session(fakeEngine()), "plan_run", { path: "plan-object.json", results: "last" })) as { steps?: StepRow[] };
  check("results in the call win over the file's", typeof overridden === "object" && overridden.steps?.[0]?.result === undefined);
  const both = await reply(new Session(fakeEngine()), "plan_run", { path: "plan-list.json", steps: list });
  check("steps and path together are refused in a sentence", both === "plan_run takes steps or path, not both. Pass the calls as steps, or the workspace file that holds them as path.", String(both));
  const neither = await reply(new Session(fakeEngine()), "plan_run", {});
  check("neither steps nor path is refused in a sentence", neither === "plan_run needs steps (the calls, in order) or path (a workspace file holding them as a JSON list).", String(neither));
  const bad = await reply(new Session(fakeEngine()), "plan_run", { path: "plan-bad.json" });
  check("a file that is not JSON is refused", typeof bad === "string" && bad.includes("is not JSON"), String(bad));
  const empty = await reply(new Session(fakeEngine()), "plan_run", { path: "plan-empty.json" });
  check("a file with no steps is refused", typeof empty === "string" && empty.includes("holds no list of steps"), String(empty));
  const missing = await reply(new Session(fakeEngine()), "plan_run", { path: "nope.json" });
  check("a missing file is refused", typeof missing === "string" && missing.includes("was not found"), String(missing));
  const outside = mkdtempSync(join(tmpdir(), "lime-mcp-plan-outside-"));
  writeFileSync(join(outside, "plan.json"), JSON.stringify(list));
  const away = await reply(new Session(fakeEngine()), "plan_run", { path: join(outside, "plan.json") });
  check("a file outside the workspace is refused", typeof away === "string" && away.includes("inside LIME_MCP_WORKSPACE"), String(away));
  writeFileSync(join(dir, "plan-wrong.json"), JSON.stringify([{ args: {} }]));
  const wrong = await reply(new Session(fakeEngine()), "plan_run", { path: "plan-wrong.json" });
  check("a step with no tool in the file is refused, naming the file", typeof wrong === "string" && wrong.startsWith("In plan-wrong.json:"), String(wrong));
}

// plan_run results: a list of step numbers.
{
  const session = new Session(fakeEngine());
  const steps = [{ tool: "solid_new", args: { primitive: "box", dx: 10, dy: 10, dz: 10 } }, { tool: "model_describe", args: { object: "$1.object" } }, { tool: "model_describe", args: { object: "$1.object" } }, { tool: "session_info" }];
  const picked = (await session.call("plan_run", { steps, results: [1, 3] })) as { ok?: boolean; steps: StepRow[] };
  check("results [1, 3] gives steps 1 and 3 in full and the others lean", picked.ok === true && picked.steps[0]!.result !== undefined && picked.steps[2]!.result !== undefined && picked.steps[1]!.result === undefined && picked.steps[3]!.result === undefined && picked.steps[3]!.ok === true, JSON.stringify(picked.steps.map((row) => Object.keys(row))));
  const high = await reply(new Session(fakeEngine()), "plan_run", { steps, results: [2, 9] });
  check("a step number past the plan is refused with the range", high === "results names step 9, but the plan has 4 steps. Steps are numbered from 1 to 4.", String(high));
  const zero = await reply(new Session(fakeEngine()), "plan_run", { steps, results: [0] });
  check("step number 0 is refused", typeof zero === "string" && zero.length > 0 && !zero.startsWith("{"), String(zero));
}

// A long plan's progress is the plan's: (step index + the step's own fraction) / steps, not the last step's own number.
{
  const session = new Session(fakeEngine());
  const seen: { fraction: number; stage: string }[] = [];
  session.onProgress = (_job, fraction, stage) => seen.push({ fraction, stage });
  const original = session.runCall.bind(session);
  session.runCall = (name, args, meta, inPlan) => {
    if (inPlan && name === "session_info" && meta) session.callContext.run(meta, () => {
      session.noteStage("inner work", 0.5);
      session.noteStage("inner work, nearly", 1);
    });
    return original(name, args, meta, inPlan);
  };
  const ctxs: { fraction?: number }[] = [];
  const steps = [{ tool: "session_info" }, { tool: "session_info" }, { tool: "session_info" }, { tool: "session_info" }];
  const done = await session.call("plan_run", { steps });
  check("the plan with progressing steps completes", done.ok === true, JSON.stringify(done).slice(0, 200));
  const second = seen.filter((row) => row.stage.startsWith("plan step 2 of 4"));
  check("step 2 of 4 at half its own work is 0.375 of the plan", second.some((row) => Math.abs(row.fraction - 0.375) < 1e-9), JSON.stringify(second));
  check("the plan's fraction never goes back", seen.every((row, i) => i === 0 || row.fraction >= seen[i - 1]!.fraction - 1e-9), JSON.stringify(seen.map((row) => row.fraction)));
  check("a step's stage is kept under the plan's step label", second.some((row) => row.stage === "plan step 2 of 4: session_info: inner work"), JSON.stringify(second));
  void ctxs;
}

// The pure parts.
check("$$ is a literal dollar", JSON.stringify(resolveReferences({ label: "$$5" }, [], 1)) === JSON.stringify({ value: { label: "$5" } }));
check("$1 alone is the whole result", JSON.stringify(resolveReferences(["$1"], [{ ok: true }], 2)) === JSON.stringify({ value: [{ ok: true }] }));
check("a reference inside a list is checked", planProblem([{ tool: "a" }, { tool: "b", args: { at: [0, "$3.x"] } }]) === "Step 2: $3.x at args.at[1] refers to step 3, which does not run before step 2. A reference names an earlier step, from 1.");
const plans = GUIDES.find((row) => row.uri === "lime://guide/plans");
check("the plans guide is served", !!plans && plans.text.includes("$2.faces.0.index"));

// results as a list of field names, the way other tools take a field list. last, all, step numbers and the default stay byte for byte.
{
  const steps = [
    { tool: "solid_new", args: { primitive: "box", dx: 4, dy: 4, dz: 4 } },
    { tool: "plate_list", args: {} },
  ];
  const run = (results?: unknown) => new Session(fakeEngine()).call("plan_run", { steps, ...(results === undefined ? {} : { results }) });
  const fields = await reply(new Session(fakeEngine()), "plan_run", { steps, results: ["object"] });
  const rows = typeof fields === "object" ? fields.steps as { tool?: string; result?: Record<string, unknown> }[] : undefined;
  check(
    "results as a field list keeps only those fields of each step",
    typeof fields === "object" && fields.ok === true && Object.keys(rows?.[0]?.result ?? {}).join() === "object" && rows?.[0]?.result?.object === "obj_1" && rows?.[1]?.result !== undefined && Object.keys(rows[1].result).length === 0,
    typeof fields === "string" ? fields : JSON.stringify(fields),
  );
  const absent = await reply(new Session(fakeEngine()), "plan_run", { steps, results: ["nope"] });
  const absentRows = typeof absent === "object" ? absent.steps as { result?: Record<string, unknown> }[] : undefined;
  check("a field the step lacks is omitted, not refused", typeof absent === "object" && absent.ok === true && Object.keys(absentRows?.[0]?.result ?? {}).length === 0, typeof absent === "string" ? absent : JSON.stringify(absent));
  const mixed = await reply(new Session(fakeEngine()), "plan_run", { steps, results: ["object", 1] });
  check("a field list mixed with a step number is refused", typeof mixed === "string" && mixed.length > 0, String(mixed));
  const refused = await reply(new Session(fakeEngine()), "plan_run", { results: ["object"], steps: [steps[0], { tool: "object_select", args: { object: "obj_99" } }] });
  const refusedRows = typeof refused === "object" ? refused.steps as { result?: { ok?: boolean; reason?: string } }[] : undefined;
  check(
    "a refused step stays in full under a field list",
    typeof refused === "object" && refused.ok === false && refusedRows?.[1]?.result?.ok === false && typeof refusedRows?.[1]?.result?.reason === "string",
    typeof refused === "string" ? refused : JSON.stringify(refused).slice(0, 500),
  );
  // A solid not committed yet stands on the plate as its real shape (the live mirror, 2026-12-02); until then plate_list
  // gave it the 1 mm stand-in box, which these replies pinned.
  const DEFAULT = '{"ok":true,"steps":[{"step":1,"tool":"solid_new","ok":true,"object":"obj_1"},{"step":2,"tool":"plate_list","result":{"ok":true,"objects":[{"object":"obj_1","name":"box","bboxMm":{"min":[108,108,0],"max":[112,112,4]},"centreMm":[110,110,2],"assembledMm":{"min":[-2,-2,0],"max":[2,2,4]},"scalePercent":100,"notes":[]}]}}]}';
  const LAST = DEFAULT;
  const ALL = '{"ok":true,"steps":[{"step":1,"tool":"solid_new","result":{"ok":true,"object":"obj_1","fingerprint":{"volumeMm3":64,"faces":6,"edges":12},"bounds":{"min":[-2,-2,0],"max":[2,2,4]},"frame":"part","groupOpened":"model"}},{"step":2,"tool":"plate_list","result":{"ok":true,"objects":[{"object":"obj_1","name":"box","bboxMm":{"min":[108,108,0],"max":[112,112,4]},"centreMm":[110,110,2],"assembledMm":{"min":[-2,-2,0],"max":[2,2,4]},"scalePercent":100,"notes":[]}]}}]}';
  const NUMS = '{"ok":true,"steps":[{"step":1,"tool":"solid_new","result":{"ok":true,"object":"obj_1","fingerprint":{"volumeMm3":64,"faces":6,"edges":12},"bounds":{"min":[-2,-2,0],"max":[2,2,4]},"frame":"part","groupOpened":"model"}},{"step":2,"tool":"plate_list","ok":true}]}';
  check("the default plan reply is unchanged", JSON.stringify(await run()) === DEFAULT, JSON.stringify(await run()));
  check("results last is unchanged", JSON.stringify(await run("last")) === LAST);
  check("results all is unchanged", JSON.stringify(await run("all")) === ALL);
  check("results step numbers are unchanged", JSON.stringify(await run([1])) === NUMS);
  check("the plans guide says results takes a field list", !!plans && plans.text.includes('results:["object","bounds"]'));
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("plan: ok");
