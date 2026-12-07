/**
 * Real OCCT Auto ribs: measure planning and Apply independently, checking the
 * outside, added volume, resulting plan, each load case, and undo.
 * Set LIME_MCP_ENGINE and LIME_OCCT_BRIDGE to matching release binaries.
 * --legacy-verify replays the original separate-study calls for an A/B.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEngineWorker } from "../engine.ts";
import { Session } from "../session.ts";
import { newTap } from "../session/mesh-end.ts";

const arg = (key: string, fallback = "") => { const i = process.argv.indexOf(`--${key}`); return i < 0 ? fallback : process.argv[i+1]!; };
const workspaceRoot = resolve(tmpdir());
const workspace = mkdtempSync(join(workspaceRoot, "lime-ribs-speed-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.once("exit", () => {
  assert.equal(dirname(workspace), workspaceRoot);
  rmSync(workspace, { recursive: true, force: true, maxRetries: 2 });
});
process.env.LIME_MCP_MODEL_TIMEOUT_S = "600";
const root = fileURLToPath(new URL("../..", import.meta.url));
const engine = loadEngineWorker(root);
const rawStart = engine.ribPlanStart!.bind(engine);
engine.ribPlanStart = async (body: string) => {
  const parsed = JSON.parse(body);
  if (arg("workers")) parsed.options = {...parsed.options, workers:Number(arg("workers"))};
  if (arg("wire")) writeFileSync(arg("wire"), JSON.stringify(parsed));
  return await rawStart(JSON.stringify(parsed));
};
const session = new Session(engine);
if (process.argv.includes("--legacy-verify")) {
  const internal = session as any;
  internal.solveSlicedCases = async (obj: unknown, studies: unknown[]) => {
    const replies = [];
    for (const study of studies) replies.push(await internal.solveSliced(obj, study, false));
    return replies;
  };
}
// Benchmark-only inspection of the session's internal geometry and timing counters.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = Record<string, any>;
const call = async (name: string, input: unknown = {}) => await session.call(name, input) as Reply;
async function wait(reply: Reply): Promise<Reply> {
  while (reply.status === "running") reply = await call("slice_wait", { job: reply.job, timeoutS: 2 });
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0,1000));
  return reply;
}
const rows: Reply[] = [];
for (let run = 0; run < Number(arg("runs", "1")); run++) {
  const object = String((await call("solid_new", { primitive: "box", dx: Number(arg("dx", "200")), dy: Number(arg("dy", "100")), dz: Number(arg("dz", "30")) })).object);
  const shelled = await call("model_apply", { object, probe: true, op: { kind: "shell", thickness: 2, openFaces: [{ normal: [0,0,1] }] } });
  assert.equal(shelled.ok, true, JSON.stringify(shelled));
  const before = (session as any).find(object).solid;
  const bareVolume = before.volumeMm3;
  let floor = -1;
  for (let i=0;i<before.positions.length;i+=9) {
    if ([2,5,8].every(k=>Math.abs(before.positions[i+k]-2)<1e-5)) { floor=Number(before.triangles[i/9]); break; }
  }
  assert.ok(floor>=0);
  const loadCases = Array.from({length:Number(arg("cases", "0"))},(_,i)=>({name:`load ${i+1}`,loads:[{kind:"force",faces:[floor],magnitude:20*(i+1),direction:[0,0,-1]}]}));

  const rays = [-50,-25,0,25,50].flatMap(x => [-25,0,25].map(y => ({point:[x,y,-10],direction:[0,0,1]})));
  const outsideBefore = await call("surface_at", {object, rays});
  (session as any).kernelTap = newTap();
  const t0 = performance.now();
  console.log(`run ${run+1}: planning the actual shelled box`);
  const plan = await wait(await call("ribs_plan", { object, ...(loadCases.length ? {loadCases} : {}), goal: arg("budget") ? {budgetMm3:Number(arg("budget"))} : arg("frequency") ? {frequency:Number(arg("frequency"))} : {stiffer:Number(arg("stiffer", "3"))}, wall: { face: { normal: [0,0,1], nearPoint: [0,0,2] } } }));
  const t1 = performance.now();
  const planKernel = (session as any).kernelTap.all;
  (session as any).kernelTap = newTap();
  console.log(`run ${run+1}: plan ${(t1-t0).toFixed(1)} ms; applying ${plan.plan?.ribs?.length} ribs`);
  const applied = await wait(await call("ribs_apply", { job: plan.job, verify: process.argv.includes("--verify") }));
  const t2 = performance.now();
  const applyKernel = (session as any).kernelTap.all;
  (session as any).kernelTap = null;
  const after = (session as any).find(object).solid;
  assert.ok(after.volumeMm3 > bareVolume);
  assert.deepEqual(after.bounds, before.bounds);
  const outsideAfter = await call("surface_at", {object, rays});
  assert.deepEqual(outsideAfter.hits, outsideBefore.hits);
  const measured = after.volumeMm3 - bareVolume;
  assert.ok(Math.abs(measured-plan.adds.mm3) <= measured*0.05);
  const row = {run, planKernel, applyKernel, planMs:t1-t0, applyMs:t2-t1, totalMs:t2-t0, seconds:plan.seconds, stats:plan.plan.stats, ribs:plan.plan.ribs.length,
    stiffness:plan.plan.stiffnessFactor, bareVolume, volume:after.volumeMm3, added:measured, bounds:after.bounds,
    verify:applied.verify?.cases, paths:applied.paths, ribNet:applied.ribNet, planHash:createHash("sha256").update(JSON.stringify(plan.plan.ribs)).digest("hex")};
  console.log(JSON.stringify(row)); rows.push(row);
  assert.equal((await call("model_undo", {object})).ok, true);
  assert.ok(Math.abs((session as any).find(object).solid.volumeMm3-bareVolume)<1e-6);
}
if (arg("json")) writeFileSync(arg("json"), JSON.stringify(rows,null,2));
if (arg("baseline")) {
  const baseline = JSON.parse(readFileSync(arg("baseline"), "utf8"));
  const median = (a: number[]) => [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]!;
  for (const current of rows) {
    const previous = baseline[0];
    assert.equal(current.planHash, previous.planHash);
    assert.equal(current.stiffness, previous.stiffness);
    assert.deepEqual(current.bounds, previous.bounds);
    assert.ok(Math.abs(current.volume-previous.volume)<=Math.max(1,current.volume)*1e-6);
    assert.deepEqual(current.verify,previous.verify);
  }
  const metric = arg("metric", "totalMs");
  const ratio = median(baseline.map((r:Reply)=>r[metric]))/median(rows.map(r=>r[metric]));
  console.log(`${arg("metric", "totalMs")} speedup: ${ratio.toFixed(3)}x`);
  assert.ok(ratio>=2, `needs 2x, measured ${ratio.toFixed(3)}x`);
}
process.exit(0);
