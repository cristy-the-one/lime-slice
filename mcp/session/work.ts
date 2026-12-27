/**
 * Background jobs and plans: a call that runs past the reply time becomes a job, and plan_run runs steps through the same pipeline.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { readFileSync } from "node:fs";

import { ProtocolError } from "../engine.ts";
import { imagesOf, withImages, type InlineImage } from "../inline.ts";
import { planProblem, referencedSteps, resolveReferences, type PlanStep } from "../plan.ts";
import { validateTool } from "../schema.ts";
import { resolveWorkspaceData } from "../workspace.ts";
import { isComposite } from "../../src/modeling/compose.ts";
import { CHANGES_NOTHING, type CallMeta, LONG_CALLS, SLICE_WAIT_DEFAULT_S, SLICE_WAIT_MAX_S, WHILE_BUSY, type WorkJob, replySeconds } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse } from "../refusals.ts";
import { leanReply } from "../lean.ts";

/** The call's answer, or a job handle when it is not done within replySeconds() or its request is cancelled. */
function detachable(this: Session, name: string, input: Record<string, unknown>, work: Promise<Record<string, unknown>>, ctx: CallMeta, stop: AbortController, request?: AbortSignal): Promise<Record<string, unknown>> {
  // Count the job's seconds from here, when the call starts waiting, not from the moment it detaches.
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let answered = false;
    const finish = () => {
      answered = true;
      clearTimeout(timer);
      request?.removeEventListener("abort", detach);
    };
    const detach = () => {
      if (answered) return;
      finish();
      resolve(this.workReply(this.startWorkJob(name, input, work, ctx, stop, started)));
    };
    const timer = setTimeout(detach, replySeconds() * 1000);
    timer.unref?.();
    request?.addEventListener("abort", detach, { once: true });
    work.then((value) => {
      if (answered) return;
      finish();
      resolve(value);
    }, (err: unknown) => {
      if (answered) return;
      finish();
      reject(err);
    });
    if (request?.aborted) detach();
  });
}

function startWorkJob(this: Session, name: string, input: Record<string, unknown>, work: Promise<Record<string, unknown>>, ctx: CallMeta, stop: AbortController, started = Date.now()): WorkJob {
  if (!ctx.planJob) this.jobSeq += 1;
  const object = typeof input.object === "string" ? input.object : name.startsWith("model_") || name === "solid_new" ? this.selected : undefined;
  // pose_animate stops between frames and removes the files it had begun; motion_run between slices of its run. Neither
  // changes a part. model_check {sweep} stops between angles and puts the poses back; model_place {until} stops between
  // poses before it moves anything. A SketchUp file's read stops at the engine's next definition and lands nothing.
  const stoppable = (name === "mesh_import" && /\.skp$/i.test(String(input.path ?? ""))) || name === "plan_run" || name === "recipe_run" || name === "ribs_plan" || name === "model_apply_batch" || name === "model_build" || name === "pose_animate" || name === "motion_run" || (name === "model_apply" && isComposite((input.op as { kind?: unknown } | undefined)?.kind))
    || (name === "model_check" && input.sweep !== undefined) || (name === "model_place" && input.until !== undefined)
    || (name === "render_view" && input.raytrace !== undefined);
  const job: WorkJob = { handle: ctx.planJob ?? `job_${this.jobSeq}`, tool: name, ...(object ? { object } : {}), started, ctx, stop, stoppable, done: false, settled: Promise.resolve() };
  job.settled = work.then((value) => {
    job.result = value;
  }, (err: unknown) => {
    job.error = err instanceof Error ? err.message : "The call failed.";
  }).finally(() => {
    job.done = true;
    // The work's own end already scheduled the autosave; a finished job is kept a while for its wait.
    const finished = this.workJobs.filter((row) => row.done);
    if (finished.length > 8) this.workJobs.splice(this.workJobs.indexOf(finished[0]!), 1);
  });
  this.workJobs.push(job);
  return job;
}

/** A job's state as slice_wait and the detached call answer it. A finished job answers with its call's own result. */
function workReply(this: Session, job: WorkJob): Record<string, unknown> {
  if (job.done) {
    if (job.error !== undefined) return refuse("job-failed", job.error, { job: job.handle, status: "error", tool: job.tool });
    const result = job.result ?? { ok: false, code: "job-failed" };
    // A call whose result is a job of its own (slice_start's slice) keeps that handle and status, so the same wait
    // loop goes on to wait for the slice; the background job is named beside it.
    if (typeof result.job === "string") return { ...result, workJob: job.handle, tool: job.tool };
    // Progress a wait has not read yet (a rib plan's last events) comes with the result, once.
    return withImages({ ...result, ...(job.ctx.progress && result.ok === true ? job.ctx.progress() : {}), job: job.handle, status: "done", tool: job.tool }, imagesOf(result));
  }
  return {
    ok: true,
    job: job.handle,
    status: "running",
    tool: job.tool,
    ...(job.object ? { object: job.object } : {}),
    fraction: Math.round((job.ctx.fraction ?? 0) * 1000) / 1000,
    ...(job.ctx.stage ? { stage: job.ctx.stage } : {}),
    ...(job.ctx.progress ? job.ctx.progress() : {}),
    seconds: Math.round((Date.now() - job.started) / 1000),
    note: `${job.tool} runs longer than a client waits, so it goes on in the background. Call slice_wait {job:"${job.handle}"} until status is done: that reply is the call's own result. slice_cancel takes the work back. Edits wait until it is done.`,
  };
}

/** While a background job runs, only reads that leave the modeler alone, and the job's wait and cancel, are answered. */
function busyRefusal(this: Session, name: string): Record<string, unknown> | null {
  const job = this.workJobs.find((row) => !row.done && row.ctx.shared !== true);
  if (!job || WHILE_BUSY.has(name)) return null;
  const at = job.ctx.stage ? `, ${job.ctx.stage}` : "";
  return refuse("job-running", `${job.tool}${job.object ? ` on ${job.object}` : ""} is still running in the background as ${job.handle}${at}. Call slice_wait {job:"${job.handle}"} until it is done, or slice_cancel to take it back, then call this again.`, { job: job.handle }, NEXT.slicewait);
}

/**
 * plan_run: its steps in order through runCall, so each is checked, applied, and autosaved as if called alone. The
 * plan as a whole is detachable: past replySeconds() it answers with a job, and slice_wait returns the plan's result.
 */
function planRun(this: Session, args: unknown, meta?: CallMeta): Promise<Record<string, unknown>> {
  const problem = validateTool("plan_run", args ?? {});
  if (problem) throw new ProtocolError(problem);
  const given = (args ?? {}) as { steps?: PlanStep[]; path?: string; results?: unknown };
  if (given.steps !== undefined && given.path !== undefined) throw new ProtocolError("plan_run takes steps or path, not both. Pass the calls as steps, or the workspace file that holds them as path.");
  if (given.steps === undefined && given.path === undefined) throw new ProtocolError("plan_run needs steps (the calls, in order) or path (a workspace file holding them as a JSON list).");
  let steps = given.steps;
  let results = given.results;
  if (steps === undefined) {
    const loaded = readPlanFile(given.path!);
    steps = loaded.steps;
    if (results === undefined) results = loaded.results;
  }
  const bad = planProblem(steps) ?? resultsProblem(results, steps.length);
  if (bad) throw new ProtocolError(bad);
  if (this.inflight === 0) this.flushAutosave();
  const stop = new AbortController();
  const ctx: CallMeta = { progressToken: meta?.progressToken, signal: stop.signal, planJob: `job_${++this.jobSeq}` };
  const work = this.callContext.run(ctx, () => this.runPlan(steps, ctx, results === "all" || results === "last" || Array.isArray(results) ? (results as "all" | "last" | number[] | string[]) : undefined));
  // What the steps changed and did not show by themselves goes to the window with the plan's end.
  void work.then(() => this.settleSteps(null), () => this.settleSteps(null));
  return this.detachable("plan_run", args as Record<string, unknown>, work, ctx, stop, meta?.signal);
}

/** The steps of a plan file: a JSON list of steps, or {steps, results}. Checked as plan_run checks the same fields. */
function readPlanFile(path: string): { steps: PlanStep[]; results?: unknown } {
  const full = resolveWorkspaceData(path, 8 * 1024 * 1024);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(full, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new ProtocolError(`${path} is not JSON. A plan file holds a JSON list of steps, or {"steps": [...], "results": ...}.`);
  }
  const body = Array.isArray(parsed) ? { steps: parsed } : parsed && typeof parsed === "object" ? (parsed as { steps?: unknown; results?: unknown }) : null;
  if (!body || !Array.isArray(body.steps)) throw new ProtocolError(`${path} holds no list of steps. A plan file is a JSON list of {tool, args} steps, or {"steps": [...], "results": ...}.`);
  const shape = validateTool("plan_run", body);
  if (shape) throw new ProtocolError(`In ${path}: ${shape}`);
  return { steps: body.steps as PlanStep[], results: (body as { results?: unknown }).results };
}

/** results as a list of step numbers: each is one of the plan's steps. A list of field names is not step numbers. */
function resultsProblem(results: unknown, count: number): string | null {
  if (!Array.isArray(results) || results.every((item) => typeof item === "string")) return null;
  const outside = results.find((n) => !Number.isInteger(n) || n < 1 || n > count);
  if (outside === undefined) return null;
  return `results names step ${JSON.stringify(outside)}, but the plan has ${count} step${count === 1 ? "" : "s"}. Steps are numbered from 1 to ${count}.`;
}

/** The context one step runs under: its own progress is reported to the plan as that step's share of the whole. */
function stepContext(ctx: CallMeta, index: number, total: number, label: string): CallMeta {
  let own: number | undefined;
  let ownStage: string | undefined;
  return {
    progressToken: ctx.progressToken,
    signal: ctx.signal,
    planJob: ctx.planJob,
    plan: ctx,
    get fraction() {
      return own;
    },
    set fraction(value: number | undefined) {
      own = value;
      if (value !== undefined && Number.isFinite(value)) ctx.fraction = Math.min(0.999, (index + Math.min(1, Math.max(0, value))) / total);
    },
    get stage() {
      return ownStage;
    },
    set stage(value: string | undefined) {
      ownStage = value;
      ctx.stage = value ? `${label}: ${value}` : label;
    },
  };
}

/**
 * The plan's steps as its reply gives them. A plan is written to save round trips, and most of its steps hand a handle
 * to the next one: their whole results were read by nobody. So a step's result is given in full when it is the last
 * one run, when it was refused, or when a later step's reference names it (what the plan itself read); any other step
 * is {step, tool, ok} with the handles it made. results: "last" gives only the last and a refused one in full, and
 * results: "all" every step's, as before. results: [3, 5] gives steps 3 and 5 in full, and a refused one.
 * results: ["object", "bounds"] keeps only those fields of each step's result; a refused step stays in full.
 */
function planSteps(done: Record<string, unknown>[], mode: "all" | "last" | number[] | string[] | undefined, named: Set<number>): Record<string, unknown>[] {
  if (mode === "all") return done;
  if (Array.isArray(mode) && mode.every((item): item is string => typeof item === "string")) {
    const fields = mode;
    return done.map((row) => {
      const result = row.result as Record<string, unknown> | undefined;
      if (!result || result.ok === false) return row;
      const picked: Record<string, unknown> = {};
      for (const key of fields) if (Object.hasOwn(result, key)) picked[key] = result[key];
      return { step: row.step, tool: row.tool, result: picked };
    });
  }
  const picked = Array.isArray(mode) ? new Set(mode) : null;
  return done.map((row, i) => {
    const result = row.result as Record<string, unknown> | undefined;
    if (picked) {
      if (!result || result.ok === false || picked.has(Number(row.step))) return row;
    } else if (!result || result.ok === false || i === done.length - 1 || (mode === undefined && named.has(Number(row.step)))) return row;
    const handles = Object.fromEntries(["object", "node", "job"].filter((key) => typeof result[key] === "string").map((key) => [key, result[key]]));
    return { step: row.step, tool: row.tool, ok: true, ...handles };
  });
}

/** The share of a plan's time its autosaves may take: the next one waits until the plan has worked four times as long as the last took. */
const PLAN_SAVE_WAIT = 4;

async function runPlan(this: Session, steps: PlanStep[], ctx: CallMeta, mode?: "all" | "last" | number[] | string[]): Promise<Record<string, unknown>> {
  const results: Record<string, unknown>[] = [];
  const done: Record<string, unknown>[] = [];
  const images: InlineImage[] = [];
  const named = referencedSteps(steps);
  // A plan can run for minutes, and the ordinary delayed autosave waits for the whole of it, so the plate is written at
  // its step boundaries. A big plate takes seconds to write (two for 336 parts), so a quick step is not written alone: 336 of
  // them were eleven minutes, all but one second of it autosaves (found 2026-12-26). What a step left unwritten goes
  // with a later one, before a step that can run long, or at the plan's end.
  let owed = false, wroteAt = -Infinity, tookMs = 0;
  const save = async (now: boolean) => {
    if (!owed || (!now && performance.now() - wroteAt < tookMs * PLAN_SAVE_WAIT)) return;
    const from = performance.now();
    const completed = done.filter((row) => (row.result as Record<string, unknown> | undefined)?.ok !== false).map((row) => ({ step: Number(row.step), tool: String(row.tool) }));
    this.flushAutosave({ job: ctx.planJob!, total: steps.length, completed });
    await this.autosaveSettled();
    owed = false;
    wroteAt = performance.now();
    tookMs = wroteAt - from;
  };
  const end = async (head: Record<string, unknown>) => {
    await save(true);
    return withImages({ ...head, steps: planSteps(done, mode, named) }, images);
  };
  for (let i = 0; i < steps.length; i += 1) {
    const n = i + 1;
    const tool = steps[i]!.tool;
    if (ctx.signal?.aborted) return end(refuse("plan-cancelled", `The plan was cancelled before step ${n} (${tool}). The steps before it stay applied.`, { failedStep: n }));
    const resolved = resolveReferences(steps[i]!.args ?? {}, results, n);
    if ("reason" in resolved) return end(refuse("plan-reference", resolved.reason, { failedStep: n, ...(resolved.available ? { available: resolved.available } : {}) }));
    const label = `plan step ${n} of ${steps.length}: ${tool}`;
    this.noteStage(label, i / steps.length);
    await save(LONG_CALLS.has(tool));
    let value: Record<string, unknown>;
    try {
      // The step runs under its own context, so its progress adds to the plan's (i + the step's share) / steps and never replaces it.
      value = await this.runCall(tool, resolved.value, stepContext(ctx, i, steps.length, label), true);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "The step failed.";
      done.push({ step: n, tool, ok: false, code: "plan-step-failed", reason });
      return end(refuse("plan-step-failed", `Step ${n} (${tool}) failed: ${reason}`, { failedStep: n }));
    }
    images.push(...imagesOf(value));
    results.push(value);
    // The plan reads each step whole (a reference may name any field); its reply carries the lean form, as a call from the chat does.
    done.push({ step: n, tool, result: leanReply(tool, (resolved.value ?? {}) as Record<string, unknown>, value) });
    owed = true;
    if (value.ok === false) return end(refuse("plan-step-failed", `Step ${n} (${tool}) was refused: ${typeof value.reason === "string" ? value.reason : "no reason given."}`, { failedStep: n }));
  }
  return end({ ok: true });
}

/** What the call is doing now, for its progress notifications and its job's wait. */
function noteStage(this: Session, stage: string, fraction?: number): void {
  const meta = this.callContext.getStore();
  if (!meta) return;
  meta.stage = stage;
  if (fraction !== undefined) meta.fraction = fraction;
  const top = meta.plan ?? meta;
  this.onProgress?.("model", top.fraction ?? 0, top.stage ?? stage, meta.progressToken);
}

async function workWait(this: Session, job: WorkJob, meta: CallMeta | undefined, timeoutS?: number): Promise<Record<string, unknown>> {
  const limitS = typeof timeoutS === "number" && Number.isFinite(timeoutS) ? Math.min(SLICE_WAIT_MAX_S, Math.max(0.05, timeoutS)) : SLICE_WAIT_DEFAULT_S;
  const deadline = Date.now() + limitS * 1000;
  while (!job.done && Date.now() < deadline && !meta?.signal?.aborted) {
    this.onProgress?.(job.handle, job.ctx.fraction ?? 0, job.ctx.stage ?? "", meta?.progressToken);
    await Promise.race([job.settled, this.pause(Math.min(250, Math.max(1, deadline - Date.now())), meta?.signal)]);
  }
  return this.workReply(job);
}

async function workCancel(this: Session, job: WorkJob): Promise<Record<string, unknown>> {
  if (job.done) return { ...this.workReply(job), reason: "That job had already finished." };
  if (!job.stoppable) {
    const after = CHANGES_NOTHING.has(job.tool) ? "It changes no part." : job.tool.startsWith("model_") || job.tool === "solid_new" ? "Once it is done, model_undo or model_goto takes the part back." : "Once it is done, plate_undo takes it back.";
    return refuse("job-running", `${job.tool} cannot stop part way; it finishes in the background, and slice_wait returns its result. ${after}`, { job: job.handle, status: "running" }, NEXT.slicewait);
  }
  job.stop.abort();
  await Promise.race([job.settled, this.pause(SLICE_WAIT_DEFAULT_S * 1000)]);
  if (!job.done) return { ok: true, job: job.handle, status: "cancelling", reason: job.tool === "ribs_plan" ? "The planner stops after the solves it is on and returns the plan as it stands, marked stoppedEarly. Call slice_wait for it." : job.tool === "plan_run" ? "The plan stops at the step it is on; a batch, build, or composite step is taken back, and the steps before it stay. Call slice_wait for the outcome." : "The work stops after the step it is on, and is then taken back. Call slice_wait for the outcome." };
  return this.workReply(job);
}

/** The methods this module adds to Session. */
export const workMethods = {
  detachable,
  startWorkJob,
  workReply,
  busyRefusal,
  planRun,
  runPlan,
  noteStage,
  workWait,
  workCancel,
};
