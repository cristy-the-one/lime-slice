// Run: node tools/ci/timings.test.mjs (listed in tools/unit-tests.txt).
// Pure unit tests for tools/ci/timings.mjs (log splitting, step classification, job totals, slowest chain).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyStep, findSlowestChain, formatTable, GATE_PARENTS, splitMixedStepFromLog, summarizeJob } from "./timings.mjs";

let failed = 0;
function ok(name, condition, detail = "") {
  if (condition) return;
  failed += 1;
  console.error(`FAIL ${name} ${detail}`);
}

// 1. Step classification
ok("Test is mixed", classifyStep("Test") === "mixed");
ok("MCP OCCT step is mixed", classifyStep("MCP server against real Open CASCADE") === "mixed");
ok("Auto ribs OCCT step is mixed", classifyStep("Auto ribs against real Open CASCADE") === "mixed");
ok("Dynamic link test is mixed", classifyStep("Test the dynamic link") === "mixed");
ok("Release build is build", classifyStep("Release in-process engine") === "build");
ok("Typecheck is build", classifyStep("Typecheck") === "build");
ok("Playwright smoke is test", classifyStep("Playwright smoke") === "test");
ok("Unit tests is test", classifyStep("Unit tests") === "test");
ok("Free disk space is setup", classifyStep("Free disk space") === "setup");

// 2. Splitting a mixed Cargo + nextest step using Finished and Summary lines (with ANSI codes)
const rustStep = {
  name: "Test",
  started_at: "2026-12-07T06:08:00.000Z",
  completed_at: "2026-12-07T06:28:05.000Z", // 1205 s total
  conclusion: "success",
};
const rustLog = [
  "2026-12-07T06:08:00.100Z ##[group]Run cargo build -p lime-model-occt --locked",
  "2026-12-07T06:08:38.000Z \x1b[1;32mFinished\x1b[0m `dev` profile [unoptimized + debuginfo] target(s) in 37.9s",
  "2026-12-07T06:16:52.000Z \x1b[1;32mFinished\x1b[0m `test` profile [unoptimized + debuginfo] target(s) in 490.2s",
  "2026-12-07T06:16:52.100Z Starting 1512 tests across 211 binaries",
  "2026-12-07T06:28:05.000Z Summary [ 673.000s] 1512 tests run: 1512 passed, 26 skipped",
].join("\n");
const split = splitMixedStepFromLog(rustStep, rustLog);
ok("rust split build is 532s (38s bridge + 494s tests)", Math.abs(split.build - 532) < 1, `got ${split.build}`);
ok("rust split test is 673s", Math.abs(split.test - 673) < 1, `got ${split.test}`);
ok("rust split sums to step duration", Math.abs(split.build + split.test - 1205) < 0.01);
ok("rust split source records finished+summary", split.source === "finished+summary", split.source);

// 2b. A Finished line emitted AFTER test binaries start running (e.g. a trailing build or adjacent step)
//     does not overwrite the compile-to-test boundary.
const dynStep = {
  name: "Test the dynamic link",
  started_at: "2026-12-07T06:08:58.000Z",
  completed_at: "2026-12-07T06:19:27.000Z", // 629s total
  conclusion: "success",
};
const dynLog = [
  "2026-12-07T06:08:58.100Z ##[group]Run cargo test -p lime-model -p lime-model-occt --locked -- --nocapture",
  "2026-12-07T06:10:28.000Z     Finished `test` profile [unoptimized + debuginfo] target(s) in 1m 30s",
  "2026-12-07T06:10:28.100Z      Running unittests src\\lib.rs (target\\debug\\deps\\lime_model.exe)",
  "2026-12-07T06:19:25.000Z test result: ok. 108 passed; 0 failed",
  "2026-12-07T06:19:26.700Z     Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.27s",
].join("\n");
const dynSplit = splitMixedStepFromLog(dynStep, dynLog);
ok("dynamic link split build is 90s", Math.abs(dynSplit.build - 90) < 1, `got ${dynSplit.build}`);
ok("dynamic link split test is 539s", Math.abs(dynSplit.test - 539) < 1, `got ${dynSplit.test}`);

// 2c. Regression: a "test result:" line from the previous step in the same whole second as this step's start
//     must be ignored until "##[group]Run " begins this step (run 47765663759, MCP OCCT).
const prevSecStep = {
  name: "MCP server against real Open CASCADE",
  started_at: "2026-12-07T06:41:42Z",
  completed_at: "2026-12-07T06:58:00Z", // 978s total
  conclusion: "success",
};
const prevSecLog = [
  "2026-12-07T06:41:42.7440000Z test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.10s",
  "2026-12-07T06:41:42.7800000Z ##[group]Run cargo build -p lime-mcp-engine -p lime-model-occt --locked",
  "2026-12-07T06:42:31.1220000Z     Finished `dev` profile [unoptimized + debuginfo] target(s) in 48.30s",
  "2026-12-07T06:58:00.0000000Z mcp/recipe-queue.test.ts: ok",
].join("\n");
const prevSecSplit = splitMixedStepFromLog(prevSecStep, prevSecLog);
ok("same-second previous-step test result does not hide Finished (build ~49s)", Math.abs(prevSecSplit.build - 49.122) < 1, `got ${prevSecSplit.build}`);
ok("same-second previous-step test result leaves test ~929s", Math.abs(prevSecSplit.test - 928.878) < 1, `got ${prevSecSplit.test}`);

// 2d. Regression: a sub-second previous step that also starts with "##[group]Run " in the same
//     whole second must not cause this step's "##[group]Run " to break out of parsing.
const subSecPrevStep = {
  name: "Test the dynamic link",
  started_at: "2026-12-07T06:45:19Z",
  completed_at: "2026-12-07T06:57:32Z", // 733s total
  conclusion: "success",
};
const subSecPrevLog = [
  "2026-12-07T06:45:19.4490000Z ##[group]Run set -euo pipefail",
  "2026-12-07T06:45:19.5000000Z macOS log check: ok",
  "2026-12-07T06:45:19.6200000Z ##[group]Run cargo test -p lime-model-occt --locked",
  "2026-12-07T06:46:13.0000000Z     Finished `test` profile [unoptimized + debuginfo] target(s) in 53.10s",
  "2026-12-07T06:46:13.1000000Z      Running unittests src/lib.rs",
  "2026-12-07T06:57:32.1000000Z ##[group]Run next step",
  "2026-12-07T06:57:32.9000000Z     Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.50s",
].join("\n");
const subSecPrevSplit = splitMixedStepFromLog(subSecPrevStep, subSecPrevLog);
ok("sub-second previous step in same start second still splits build (~54s)", Math.abs(subSecPrevSplit.build - 54) < 1, `got ${subSecPrevSplit.build}`);
ok("sub-second previous step in same start second still splits test (~679s)", Math.abs(subSecPrevSplit.test - 679) < 1, `got ${subSecPrevSplit.test}`);

// 3. Summarize job: queue + setup + build + test equals GitHub total within 1s
const fakeJob = {
  id: 1,
  name: "Rust tests",
  conclusion: "success",
  created_at: "2026-12-07T06:06:00.000Z",
  started_at: "2026-12-07T06:06:20.000Z", // 20s queue
  completed_at: "2026-12-07T06:28:30.000Z", // 1330s run, 1350s total
  steps: [
    { name: "Free disk space", started_at: "2026-12-07T06:06:20.000Z", completed_at: "2026-12-07T06:06:25.000Z", conclusion: "success" },
    { name: "Install GTK and WebKitGTK", started_at: "2026-12-07T06:06:25.000Z", completed_at: "2026-12-07T06:07:10.000Z", conclusion: "success" },
    { name: "Wait for the disk space", started_at: "2026-12-07T06:07:10.000Z", completed_at: "2026-12-07T06:07:40.000Z", conclusion: "success" },
    rustStep,
    { name: "Doctests", started_at: "2026-12-07T06:28:05.000Z", completed_at: "2026-12-07T06:28:30.000Z", conclusion: "success" },
  ],
};
const summary = summarizeJob(fakeJob, rustLog);
ok("queue is 20s", summary.queue === 20, `got ${summary.queue}`);
ok("runTotal is 1330s", summary.runTotal === 1330, `got ${summary.runTotal}`);
ok("total is 1350s", summary.total === 1350, `got ${summary.total}`);
ok("components sum to total", Math.abs(summary.queue + summary.setup + summary.build + summary.test - summary.total) < 0.01);
ok("waste tracks diskCleanup (35s) and pkgInstall (45s)", summary.waste.diskCleanup === 35 && summary.waste.pkgInstall === 45, JSON.stringify(summary.waste));

// 4. Slowest chain selects the latest-finishing required check
const run = {
  id: 42,
  created_at: "2026-12-07T06:05:45.000Z",
  updated_at: "2026-12-07T06:28:35.000Z",
};
const changesJob = summarizeJob({
  id: 0,
  name: "what changed",
  conclusion: "success",
  created_at: "2026-12-07T06:05:45.000Z",
  started_at: "2026-12-07T06:05:46.000Z",
  completed_at: "2026-12-07T06:06:00.000Z",
  steps: [],
});
const gateJob = summarizeJob({
  id: 2,
  name: "test, clippy, and Tauri",
  conclusion: "success",
  created_at: "2026-12-07T06:28:30.000Z",
  started_at: "2026-12-07T06:28:32.000Z",
  completed_at: "2026-12-07T06:28:35.000Z",
  steps: [],
});
const chain = findSlowestChain(run, [changesJob, summary, gateJob]);
ok("slowest chain ends at test, clippy, and Tauri", chain.slowest?.requiredCheck === "test, clippy, and Tauri");
ok("slowest chain hops are what changed -> Rust tests -> gate", chain.slowest?.hops.map((h) => h.name).join(",") === "what changed,Rust tests,test, clippy, and Tauri");
ok("slowest chain wallSec is 1370s", Math.abs(chain.slowest.wallSec - 1370) < 0.01, `got ${chain.slowest?.wallSec}`);

// 5. Unknown split is flagged when log download fails or when Finished/Summary is absent
const missingLogSummary = summarizeJob(fakeJob, "");
ok("missing log sets splitUnknown=true", missingLogSummary.splitUnknown === true);
const noFinishedLog = [
  "2026-12-07T06:08:00.100Z ##[group]Run cargo build -p lime-model-occt --locked",
  "2026-12-07T06:28:05.000Z some output without Finished or Summary",
].join("\n");
const fallbackSummary = summarizeJob(fakeJob, noFinishedLog);
ok("fallback-test sets splitUnknown=true", fallbackSummary.splitUnknown === true);
const tbl = formatTable(run, [missingLogSummary], chain);
ok("formatTable marks unknown split with ?", tbl.includes("0s?") && tbl.includes("split is unknown"), tbl);

// 6. GATE_PARENTS matches the two gates' `needs:` lists in .github/workflows/ci.yml
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ciText = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
const jobsById = new Map();
let curId = null;
for (const raw of ciText.split(/\r?\n/)) {
  const jm = raw.match(/^  ([a-zA-Z0-9_-]+):\s*$/);
  if (jm) {
    curId = jm[1];
    jobsById.set(curId, { id: curId, name: curId, needs: [], shards: [] });
    continue;
  }
  if (!curId) continue;
  const job = jobsById.get(curId);
  const nm = raw.match(/^    name:\s*(.+?)\s*$/);
  if (nm) job.name = nm[1].replace(/^["']|["']$/g, "");
  const nd = raw.match(/^    needs:\s*\[([^\]]+)\]\s*$/);
  if (nd) job.needs = nd[1].split(",").map((s) => s.trim()).filter(Boolean);
  const ns = raw.match(/^    needs:\s*([a-zA-Z0-9_-]+)\s*$/);
  if (ns) job.needs = [ns[1]];
  const sm = raw.match(/^        shard:\s*\[([^\]]+)\]\s*$/);
  if (sm) job.shards = sm[1].split(",").map((s) => s.trim()).filter(Boolean);
}

for (const gateId of ["rust", "smoke-gate"]) {
  const gate = jobsById.get(gateId);
  ok(`ci.yml has gate job ${gateId}`, Boolean(gate));
  if (!gate) continue;
  const expected = [];
  for (const depId of gate.needs) {
    if (depId === "changes") continue;
    const dep = jobsById.get(depId);
    ok(`ci.yml has dependency ${depId} of ${gateId}`, Boolean(dep));
    if (!dep) continue;
    if (dep.shards.length > 0 && dep.name.includes("${{ matrix.shard }}")) {
      for (const s of dep.shards) expected.push(dep.name.replace("${{ matrix.shard }}", s));
    } else {
      expected.push(dep.name);
    }
  }
  const actual = [...(GATE_PARENTS.get(gate.name) ?? [])].sort();
  expected.sort();
  ok(
    `GATE_PARENTS["${gate.name}"] matches ci.yml needs`,
    JSON.stringify(actual) === JSON.stringify(expected),
    `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`,
  );
}

if (failed > 0) {
  console.error(`timings.test.mjs: ${failed} failed`);
  process.exit(1);
}
console.log("timings: ok");
