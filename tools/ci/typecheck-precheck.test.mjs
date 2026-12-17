/**
 * Keeps the fast type pre-check a pre-check.
 *
 * `npm run typecheck:fast` and `npm run typecheck:fast:mcp` run tsgo (TypeScript 7's native compiler, from
 * @typescript/native-preview) in about 2 seconds, and CI runs each one in front of its tsc step. tsc stays the judge:
 * the preview is not proof, and the two are compared side by side before anyone drops tsc (the owner's call).
 *
 * The check:
 * - @typescript/native-preview is pinned to one exact version in package.json, and package-lock.json holds that version;
 * - the two fast scripts run tsgo, and `build` still runs tsc;
 * - .github/workflows/ci.yml still runs `npx tsc --noEmit` and `npx tsc -p mcp`, each in a job that runs its fast step
 *   first.
 *
 * Run: node tools/ci/typecheck-precheck.test.mjs (listed in tools/unit-tests.txt).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const PACKAGE = "@typescript/native-preview";
/** Each fast step and the tsc step that must follow it in the same job. */
export const PAIRS = [
  { fast: "npm run typecheck:fast", judge: "npx tsc --noEmit" },
  { fast: "npm run typecheck:fast:mcp", judge: "npx tsc -p mcp" },
];

/** One exact version: no range, tag, or wildcard. */
export function isExactVersion(spec) {
  return typeof spec === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(spec);
}

/** ci.yml as { job: [one-line run commands, in order] }. A multi-line `run: |` script counts as its lines. */
export function jobRuns(ci) {
  const text = ci.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const jobsAt = text.search(/^jobs:\s*$/m);
  if (jobsAt < 0) return {};
  const jobs = {};
  let job = null;
  let inScript = false;
  let scriptIndent = 0;
  for (const line of text.slice(jobsAt).split("\n").slice(1)) {
    const head = /^ {2}([\w-]+):\s*$/.exec(line);
    if (head) {
      job = head[1];
      jobs[job] = [];
      inScript = false;
      continue;
    }
    if (!job) continue;
    if (inScript) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() === "" || indent >= scriptIndent) {
        if (line.trim()) jobs[job].push(line.trim());
        continue;
      }
      inScript = false;
    }
    const run = /^(\s*)(?:- )?run:\s*(.*)$/.exec(line);
    if (!run) continue;
    const value = run[2].trim();
    if (value === "|" || value === ">" || value === "|-" || value === ">-") {
      inScript = true;
      scriptIndent = run[1].length + 2;
    } else if (value) {
      jobs[job].push(value.replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  return jobs;
}

/** Problems with the pairs in ci.yml: a missing tsc step, or one without its fast step before it in the same job. */
export function pairProblems(ci) {
  const jobs = jobRuns(ci);
  const problems = [];
  for (const { fast, judge } of PAIRS) {
    const holders = Object.entries(jobs).filter(([, runs]) => runs.includes(judge));
    if (holders.length === 0) {
      problems.push(`no step runs \`${judge}\``);
      continue;
    }
    for (const [job, runs] of holders) {
      const f = runs.indexOf(fast);
      if (f < 0) problems.push(`job ${job} runs \`${judge}\` without \`${fast}\``);
      else if (f > runs.indexOf(judge)) problems.push(`job ${job} runs \`${fast}\` after \`${judge}\``);
    }
  }
  return problems;
}

let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) return;
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

// The helpers on small cases.
for (const spec of ["7.0.0-dev.20260707.2", "7.0.2", "1.2.3+build.5"]) ok(`${spec} is exact`, isExactVersion(spec));
for (const spec of ["^7.0.0", "~7.0.2", "latest", "7.x", "7", ">=7.0.0", "7.0.0 || 8.0.0", "*", "", undefined]) {
  ok(`${spec} is not exact`, !isExactVersion(spec));
}
const sample = (a, b, c) =>
  `name: CI\non: push\njobs:\n  ui:\n    steps:\n${a}\n  mcp:\n    steps:\n${b}\n${c}\n`;
const step = (name, run) => `      - name: ${name}\n        run: ${run}`;
const good = sample(
  `${step("fast", "npm run typecheck:fast")}\n${step("tsc", "npx tsc --noEmit")}`,
  step("fast mcp", "npm run typecheck:fast:mcp"),
  `${step("tsc mcp", "npx tsc -p mcp")}\n      - name: script\n        run: |\n          echo one\n          npx tsc --noEmit --other\n`,
);
ok("a good workflow passes", pairProblems(good).length === 0, JSON.stringify(pairProblems(good)));
ok("a multi-line script is read line by line", jobRuns(good).mcp.includes("echo one"), JSON.stringify(jobRuns(good)));
const noJudge = good.replace("run: npx tsc --noEmit", "run: echo gone");
ok("a missing tsc step fails", pairProblems(noJudge).some((p) => p.includes("no step runs `npx tsc --noEmit`")), JSON.stringify(pairProblems(noJudge)));
const swapped = sample(
  `${step("tsc", "npx tsc --noEmit")}\n${step("fast", "npm run typecheck:fast")}`,
  step("fast mcp", "npm run typecheck:fast:mcp"),
  step("tsc mcp", "npx tsc -p mcp"),
);
ok("a fast step after tsc fails", pairProblems(swapped).some((p) => p.includes("after")), JSON.stringify(pairProblems(swapped)));
const elsewhere = sample(
  step("tsc", "npx tsc --noEmit"),
  `${step("fast", "npm run typecheck:fast")}\n${step("fast mcp", "npm run typecheck:fast:mcp")}`,
  step("tsc mcp", "npx tsc -p mcp"),
);
ok("a fast step in another job fails", pairProblems(elsewhere).some((p) => p.includes("without")), JSON.stringify(pairProblems(elsewhere)));
ok("CRLF reads the same", pairProblems(good.replace(/\n/g, "\r\n")).length === 0);

// This repository.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const spec = pkg.devDependencies?.[PACKAGE];
ok(`${PACKAGE} is a devDependency pinned to one exact version`, isExactVersion(spec), `(package.json says ${JSON.stringify(spec)})`);
ok(`${PACKAGE} is not also a dependency`, pkg.dependencies?.[PACKAGE] === undefined);
ok("package-lock.json's root lists the same pin", lock.packages?.[""]?.devDependencies?.[PACKAGE] === spec,
  `(${JSON.stringify(lock.packages?.[""]?.devDependencies?.[PACKAGE])})`);
ok("package-lock.json installs the pinned version", lock.packages?.[`node_modules/${PACKAGE}`]?.version === spec,
  `(${JSON.stringify(lock.packages?.[`node_modules/${PACKAGE}`]?.version)})`);
ok("typecheck:fast runs tsgo on the app", pkg.scripts?.["typecheck:fast"] === "tsgo --noEmit", JSON.stringify(pkg.scripts?.["typecheck:fast"]));
ok("typecheck:fast:mcp runs tsgo on the server", pkg.scripts?.["typecheck:fast:mcp"] === "tsgo -p mcp --noEmit", JSON.stringify(pkg.scripts?.["typecheck:fast:mcp"]));
ok("build still typechecks with tsc", /(^|&&\s*)tsc --noEmit(\s*&&|$)/.test(pkg.scripts?.build ?? ""), JSON.stringify(pkg.scripts?.build));
ok("build does not use tsgo", !/\btsgo\b/.test(pkg.scripts?.build ?? "") && !/\btsgo\b/.test(pkg.scripts?.["build:mcp"] ?? ""));

const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
const problems = pairProblems(ci);
ok("ci.yml runs each tsc step after its fast pre-check", problems.length === 0, problems.join("; "));

if (failed) {
  console.error(`typecheck-precheck: ${failed} failed`);
  process.exit(1);
}
console.log("typecheck-precheck: ok");
