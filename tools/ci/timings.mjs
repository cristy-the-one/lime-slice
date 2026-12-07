#!/usr/bin/env node
/**
 * Measure a GitHub Actions CI run's job timings (C0).
 *
 *   node tools/ci/timings.mjs <run-id> [--repo owner/name] [--json]
 *
 * Prints per job: queue wait, setup, build, test, total; then the slowest chain
 * and the wall-clock wait from push/PR creation to the last required check.
 * Uses `gh` for GitHub API calls and splits mixed compile+test steps using the
 * job log's Cargo "Finished" and nextest "Summary" lines.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REQUIRED_CHECKS = [
  "test, clippy, and Tauri",
  "release bench smoke",
  "typecheck and frontend build",
  "Playwright smoke",
];

/** Dependency edges matching `.github/workflows/ci.yml`'s `needs:` graph (by job display name). */
export const GATE_PARENTS = new Map([
  ["test, clippy, and Tauri", [
    "Rust tests",
    "Rust tests (OCCT)",
    "MCP server against real Open CASCADE",
    "Folded shell against real Open CASCADE",
    "Auto ribs against real Open CASCADE",
    "clippy and GPU stress test",
    "Tauri build",
    "OCCT dynamic link (Windows)",
    "OCCT dynamic link (macOS)",
  ]],
  ["Playwright smoke", [
    "Playwright smoke (shard 1/4)",
    "Playwright smoke (shard 2/4)",
    "Playwright smoke (shard 3/4)",
    "Playwright smoke (shard 4/4)",
  ]],
]);

const MIXED_STEP_RE = /^(Test|Doctests|MCP server against real Open CASCADE|Auto ribs against real Open CASCADE|Folded shell against real Open CASCADE|Test the dynamic link|Load the bridge from the bundled layout without PATH|STEP import regression through the loaded bridge|Explorer thumbnail handler|Stress solver with the gpu feature|Recipe runner|Recipe runner with lust)$/i;

const BUILD_STEP_RE = /^(Build |Release |Frontend build|Typecheck|Clippy|ESLint|Every version agrees|Cargo\.lock is current|New engine dependencies|Check the macOS build log|Bundle |Build the )/i;

const TEST_STEP_RE = /^(Unit tests|Playwright |Schema, scenarios|Plugin |Recipe |Recipes|Can press|Slice bundled|Print-time estimate|Load the addon|Did the macOS|All Rust|All Playwright|Test )/i;

/** Strip ANSI escape codes from a log string. */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** Parse ISO-8601 timestamp to epoch milliseconds, or NaN. */
export function parseMs(iso) {
  if (!iso) return NaN;
  return Date.parse(iso);
}

/** Seconds between two ISO timestamps (clamped to >= 0). */
export function diffSec(startIso, endIso) {
  const a = parseMs(startIso);
  const b = parseMs(endIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return (b - a) / 1000;
}

/** Classify a single CI step as "setup", "build", "test", or "mixed". */
export function classifyStep(name) {
  if (MIXED_STEP_RE.test(name)) return "mixed";
  if (BUILD_STEP_RE.test(name)) return "build";
  if (TEST_STEP_RE.test(name)) return "test";
  return "setup";
}

/**
 * Split a mixed compile+test step into `{ build, test }` seconds using the job log's
 * Cargo `Finished` and nextest `Summary` lines inside `[step.started_at, step.completed_at]`.
 *
 * Returns `{ build, test, source }` where `build + test` equals the step's total duration.
 */
export function splitMixedStepFromLog(step, logText) {
  const total = diffSec(step.started_at, step.completed_at);
  if (total <= 0) return { build: 0, test: 0, source: "empty" };
  if (!logText) return { build: 0, test: total, source: "no-log" };

  const startMs = parseMs(step.started_at);
  const endMs = parseMs(step.completed_at) + 999;
  const clean = stripAnsi(logText);

  let inStep = false;
  let lastFinishedMs = null;
  let summarySec = null;
  let testsStarted = false;

  for (const raw of clean.split(/\r?\n/)) {
    const m = raw.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/);
    if (!m) continue;
    const ts = Date.parse(m[1]);
    if (!Number.isFinite(ts) || ts < startMs || ts > endMs) continue;
    const body = m[2];

    if (body.startsWith("##[group]Run ")) {
      if (inStep && ts >= startMs + 1000) break;
      inStep = true;
      lastFinishedMs = null;
      summarySec = null;
      testsStarted = false;
      continue;
    }
    if (!inStep) continue;

    if (!testsStarted && (/\bFinished\s+`[^`]+`\s+profile\b/.test(body) || /\bFinished\s+(dev|test|release)\b/.test(body))) {
      lastFinishedMs = ts;
    }
    if (/^\s*(Running unittests|Running tests|Starting \d+ tests|test result:|Doc-tests )/.test(body)) {
      testsStarted = true;
    }
    const sm = body.match(/\bSummary\s+\[\s*([\d.]+)s\]\s+\d+\s+tests?\s+run\b/);
    if (sm) {
      summarySec = Number.parseFloat(sm[1]);
      testsStarted = true;
    }
  }

  // Prefer Cargo's last `Finished` timestamp inside the step before test execution;
  // when nextest's `Summary [Xs]` is present, cross-check and use it if `Finished` was missing.
  if (lastFinishedMs !== null) {
    const stepStartMs = parseMs(step.started_at);
    const build = Math.max(0, Math.min(total, (lastFinishedMs - stepStartMs) / 1000));
    return { build, test: Math.max(0, total - build), source: summarySec !== null ? "finished+summary" : "finished" };
  }
  if (summarySec !== null) {
    const test = Math.max(0, Math.min(total, summarySec));
    return { build: Math.max(0, total - test), test, source: "summary" };
  }
  return { build: 0, test: total, source: "fallback-test" };
}

/**
 * Summarize one GitHub Actions job into `{ name, conclusion, queue, setup, build, test, runTotal, total, waste }`.
 * `total` = `completed_at - created_at` (matches GitHub's end-to-end wait for that job).
 * `runTotal` = `completed_at - started_at` (matches GitHub's job duration shown in the UI).
 */
export function summarizeJob(job, logText = "") {
  const queue = diffSec(job.created_at, job.started_at);
  const runTotal = diffSec(job.started_at, job.completed_at);
  const total = diffSec(job.created_at, job.completed_at);
  const steps = Array.isArray(job.steps) ? job.steps : [];

  let setup = 0;
  let build = 0;
  let test = 0;
  let diskCleanup = 0;
  let pkgInstall = 0;
  let splitUnknown = false;

  for (const step of steps) {
    if (!step.started_at || !step.completed_at || step.conclusion === "skipped") continue;
    const dur = diffSec(step.started_at, step.completed_at);
    const kind = classifyStep(step.name);
    if (kind === "mixed") {
      const split = splitMixedStepFromLog(step, logText);
      if (split.source === "no-log" || split.source === "fallback-test") splitUnknown = true;
      build += split.build;
      test += split.test;
    } else if (kind === "build") {
      build += dur;
    } else if (kind === "test") {
      test += dur;
    } else {
      setup += dur;
      if (/Free disk space|Wait for the disk space/i.test(step.name)) diskCleanup += dur;
      if (/Install GTK|Install the C\+\+|Install Playwright|Install npm|Install CMake|Install cargo-nextest|Fetch lust|Restore the downloaded GTK/i.test(step.name)) {
        pkgInstall += dur;
      }
    }
  }

  // Attribute any tiny sub-second rounding / runner transition gaps between steps to setup
  // so `setup + build + test` equals GitHub's `runTotal` exactly.
  const accounted = setup + build + test;
  if (runTotal > accounted) {
    setup += runTotal - accounted;
  }

  return {
    id: job.id,
    name: job.name,
    conclusion: job.conclusion ?? job.status ?? "unknown",
    createdAt: job.created_at,
    startedAt: job.started_at,
    completedAt: job.completed_at,
    queue,
    setup,
    build,
    test,
    runTotal,
    total,
    splitUnknown,
    waste: { diskCleanup, pkgInstall },
  };
}

/**
 * Find the slowest dependency chain ending at a required check, plus the wall-clock wait
 * from run creation to the last required check.
 */
export function findSlowestChain(run, jobSummaries) {
  const byName = new Map(jobSummaries.map((j) => [j.name, j]));
  const runStartMs = parseMs(run.created_at);
  const whatChanged = byName.get("what changed");

  const chains = [];
  for (const req of REQUIRED_CHECKS) {
    const gate = byName.get(req);
    if (!gate || gate.conclusion === "skipped") continue;
    const parents = GATE_PARENTS.get(req);
    const wallEndMs = parseMs(gate.completedAt);
    const wallSec = Number.isFinite(runStartMs) && Number.isFinite(wallEndMs) ? Math.max(0, (wallEndMs - runStartMs) / 1000) : gate.total;

    if (parents) {
      let slowestParent = null;
      for (const pName of parents) {
        const p = byName.get(pName);
        if (!p || p.conclusion === "skipped") continue;
        const pEnd = parseMs(p.completedAt);
        if (!slowestParent || pEnd > parseMs(slowestParent.completedAt)) {
          slowestParent = p;
        }
      }
      const hops = [whatChanged, slowestParent, gate].filter(Boolean);
      chains.push({ requiredCheck: req, wallSec, hops });
    } else {
      const hops = [whatChanged, gate].filter(Boolean);
      chains.push({ requiredCheck: req, wallSec, hops });
    }
  }

  chains.sort((a, b) => b.wallSec - a.wallSec);
  const slowest = chains[0] ?? null;
  const runWallSec = diffSec(run.created_at, run.updated_at);
  return { slowest, chains, runWallSec };
}

export function formatDuration(sec) {
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}m${String(r).padStart(2, "0")}s`;
}

export function formatTable(run, jobs, chainInfo) {
  const lines = [];
  lines.push(`Run ${run.id} (${run.event} · ${run.head_branch}) — ${run.display_title ?? ""}`);
  if (chainInfo.slowest) {
    lines.push(`Push -> last required check: ${formatDuration(chainInfo.slowest.wallSec)} (${Math.round(chainInfo.slowest.wallSec)}s) via "${chainInfo.slowest.requiredCheck}"`);
  }
  lines.push(`GitHub run total (created -> updated): ${formatDuration(chainInfo.runWallSec)} (${Math.round(chainInfo.runWallSec)}s)`);
  lines.push("");

  const header = ["Job", "Queue", "Setup", "Build", "Test", "Run", "Total"];
  const visible = [...jobs]
    .filter((j) => j.conclusion !== "skipped")
    .sort((a, b) => b.total - a.total);
  const rows = visible.map((j) => [
    j.name,
    `${Math.round(j.queue)}s`,
    `${Math.round(j.setup)}s`,
    `${Math.round(j.build)}s${j.splitUnknown ? "?" : ""}`,
    `${Math.round(j.test)}s${j.splitUnknown ? "?" : ""}`,
    `${Math.round(j.runTotal)}s`,
    `${Math.round(j.total)}s`,
  ]);

  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmtRow = (r) => r.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  lines.push(fmtRow(header));
  lines.push(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) lines.push(fmtRow(r));
  if (visible.some((j) => j.splitUnknown)) {
    lines.push("");
    lines.push('Note: "?" marks jobs whose build/test split is unknown (log download failed or no Finished/Summary line found).');
  }

  if (chainInfo.slowest) {
    lines.push("");
    const hopText = chainInfo.slowest.hops
      .map((h) => `${h.name} (q:${Math.round(h.queue)}s + run:${Math.round(h.runTotal)}s)`)
      .join(" -> ");
    lines.push(`Slowest chain (${Math.round(chainInfo.slowest.wallSec)}s): ${hopText}`);
  }
  return lines.join("\n");
}

function ghJson(args) {
  const out = execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out);
}

function ghText(args) {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
}

function detectRepo() {
  const out = execFileSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { encoding: "utf8" });
  return out.trim();
}

export function measureRun(runId, repo = detectRepo()) {
  const run = ghJson(["api", `repos/${repo}/actions/runs/${runId}`]);
  const jobsResp = ghJson(["api", "--paginate", `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`]);
  const rawJobs = Array.isArray(jobsResp.jobs) ? jobsResp.jobs : [];

  const summaries = [];
  for (const job of rawJobs) {
    const needsLog =
      job.conclusion !== "skipped" &&
      Array.isArray(job.steps) &&
      job.steps.some((s) => s.conclusion !== "skipped" && classifyStep(s.name) === "mixed");
    let logText = "";
    if (needsLog) {
      try {
        logText = ghText(["api", `repos/${repo}/actions/jobs/${job.id}/logs`]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`warning: could not fetch log for "${job.name}" (job ${job.id}): ${msg}`);
        logText = "";
      }
    }
    summaries.push(summarizeJob(job, logText));
  }

  const chainInfo = findSlowestChain(run, summaries);
  return { run, jobs: summaries, chainInfo };
}

function main(argv) {
  let runId = "";
  let repo = "";
  let asJson = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") asJson = true;
    else if (a === "--repo") repo = argv[++i] ?? "";
    else if (!runId) runId = a;
  }
  if (!runId || !/^\d+$/.test(runId)) {
    console.error("usage: node tools/ci/timings.mjs <run-id> [--repo owner/name] [--json]");
    return 2;
  }
  const result = measureRun(runId, repo || detectRepo());
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatTable(result.run, result.jobs, result.chainInfo));
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
