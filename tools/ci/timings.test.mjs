// Run: node tools/ci/timings.test.mjs (listed in tools/unit-tests.txt).
// Pure unit tests for tools/ci/timings.mjs (log splitting, step classification, job totals, slowest chain).
import { classifyStep, findSlowestChain, splitMixedStepFromLog, summarizeJob } from "./timings.mjs";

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
  "2026-12-07T06:10:28.000Z     Finished `test` profile [unoptimized + debuginfo] target(s) in 1m 30s",
  "2026-12-07T06:10:28.100Z      Running unittests src\\lib.rs (target\\debug\\deps\\lime_model.exe)",
  "2026-12-07T06:19:25.000Z test result: ok. 108 passed; 0 failed",
  "2026-12-07T06:19:26.700Z     Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.27s",
].join("\n");
const dynSplit = splitMixedStepFromLog(dynStep, dynLog);
ok("dynamic link split build is 90s", Math.abs(dynSplit.build - 90) < 1, `got ${dynSplit.build}`);
ok("dynamic link split test is 539s", Math.abs(dynSplit.test - 539) < 1, `got ${dynSplit.test}`);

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

if (failed > 0) {
  console.error(`timings.test.mjs: ${failed} failed`);
  process.exit(1);
}
console.log("timings: ok");
