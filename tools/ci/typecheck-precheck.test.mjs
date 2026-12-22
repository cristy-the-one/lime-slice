/**
 * Keeps the fast type pre-check a pre-check.
 *
 * `npm run typecheck:fast` and `npm run typecheck:fast:mcp` run TypeScript 7.0.2's native compiler through
 * tools/typecheck-fast.mjs in about 2 seconds, and CI runs each one in front of its tsc step. tsc (TypeScript 5) stays
 * the judge: the fast check is not proof, and the two are compared side by side before anyone drops tsc (the owner's
 * call).
 *
 * The check:
 * - each platform package in tools/typecheck-fast.mjs's PLATFORMS is in package.json's optionalDependencies, all at one
 *   exact version, and package-lock.json holds that version for each;
 * - only TypeScript 5 declares a `tsc` bin: `typescript@7` and its aliases name their bin `tsc` too, and installed
 *   beside TypeScript 5 one of them can take node_modules/.bin/tsc, so `npx tsc` would quietly run TypeScript 7.
 *   Where node_modules is installed, .bin/tsc must run the `typescript` package, at major 5;
 * - the two fast scripts run tools/typecheck-fast.mjs, and `build` still runs tsc;
 * - .github/workflows/ci.yml still runs `npx tsc --noEmit` and `npx tsc -p mcp`, each in a job that runs its fast step
 *   first.
 *
 * Run: node tools/ci/typecheck-precheck.test.mjs (listed in tools/unit-tests.txt).
 */
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLATFORMS, compilerPath, platformPackage } from "../typecheck-fast.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Each fast step and the tsc step that must follow it in the same job. */
export const PAIRS = [
  { fast: "npm run typecheck:fast", judge: "npx tsc --noEmit" },
  { fast: "npm run typecheck:fast:mcp", judge: "npx tsc -p mcp" },
];
export const SCRIPTS = {
  "typecheck:fast": "node tools/typecheck-fast.mjs --noEmit",
  "typecheck:fast:mcp": "node tools/typecheck-fast.mjs -p mcp --noEmit",
};

/** One exact version: no range, tag, or wildcard. */
export function isExactVersion(spec) {
  return typeof spec === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(spec);
}

/** The major version of a version or a plain range (`^5.6`, `~5.9.3`, `5.9.3`), else NaN. */
export function majorOf(spec) {
  const m = /^[\^~=v]?(\d+)(?:\.|$)/.exec(String(spec ?? "").trim());
  return m ? Number(m[1]) : NaN;
}

/** The packages a bin link or shim runs, from its text: `../typescript/bin/tsc` gives `typescript`. */
export function binPackages(text) {
  return [...text.matchAll(/\.\.[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)[\\/]bin[\\/]tsc\b/g)].map((m) => m[1].replace(/\\/g, "/"));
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
for (const [spec, major] of [["^5.6", 5], ["~5.9.3", 5], ["5.9.3", 5], ["7.0.2", 7], ["npm:typescript@7.0.2", NaN], ["latest", NaN]]) {
  ok(`majorOf(${spec}) is ${major}`, Object.is(majorOf(spec), major), String(majorOf(spec)));
}
ok("a symlink target names its package", JSON.stringify(binPackages("../typescript/bin/tsc")) === '["typescript"]');
ok("an npm 12 shim names its package", JSON.stringify(binPackages('exec "$PROG_EXE"  "$basedir_win/../typescript/bin/tsc" "$@"')) === '["typescript"]');
ok("a cmd shim names its package", JSON.stringify(binPackages('"%_prog%"  "%dp0%\\..\\typescript-7\\bin\\tsc" %*')) === '["typescript-7"]');
ok("a scoped package is read whole", JSON.stringify(binPackages("../@scope/ts/bin/tsc")) === '["@scope/ts"]');
ok("tsserver is not tsc", binPackages("../typescript/bin/tsserver").length === 0);
ok("platformPackage names the package", platformPackage("linux", "x64") === "@typescript/typescript-linux-x64");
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

// This repository: the pins.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
const lockRoot = lock.packages?.[""] ?? {};
const pinned = PLATFORMS.map((p) => platformPackage(...p.split("-")));
const versions = new Set(pinned.map((name) => pkg.optionalDependencies?.[name]));
const version = [...versions][0];
ok("every platform package is pinned in optionalDependencies", pinned.every((name) => pkg.optionalDependencies?.[name] !== undefined),
  `(missing: ${pinned.filter((name) => pkg.optionalDependencies?.[name] === undefined).join(", ")})`);
ok("the platform packages share one exact version", versions.size === 1 && isExactVersion(version), `(${JSON.stringify([...versions])})`);
const extra = Object.keys(pkg.optionalDependencies ?? {}).filter((name) => name.startsWith("@typescript/typescript-") && !pinned.includes(name));
ok("no platform package is pinned outside PLATFORMS", extra.length === 0, `(${extra.join(", ")}: add it to PLATFORMS in tools/typecheck-fast.mjs)`);
for (const name of pinned) {
  ok(`${name} is not also a dependency or devDependency`, pkg.dependencies?.[name] === undefined && pkg.devDependencies?.[name] === undefined);
  ok(`package-lock.json's root lists ${name}`, lockRoot.optionalDependencies?.[name] === version, `(${JSON.stringify(lockRoot.optionalDependencies?.[name])})`);
  const entry = lock.packages?.[`node_modules/${name}`];
  const [os, cpu] = name.replace("@typescript/typescript-", "").split("-");
  ok(`package-lock.json installs ${name}@${version}`, entry?.version === version, `(${JSON.stringify(entry?.version)})`);
  ok(`package-lock.json keeps ${name} optional, for ${os} ${cpu} only`,
    entry?.optional === true && JSON.stringify(entry?.os) === JSON.stringify([os]) && JSON.stringify(entry?.cpu) === JSON.stringify([cpu]));
}

// Only TypeScript 5 may own the `tsc` bin.
const tscOwners = Object.entries(lock.packages ?? {})
  .filter(([path, entry]) => /^node_modules\/(?:@[^/]+\/)?[^/]+$/.test(path) && entry.bin && Object.hasOwn(entry.bin, "tsc"))
  .map(([path, entry]) => `${path.slice("node_modules/".length)}@${entry.version}`);
ok("only typescript@5 declares a tsc bin at the top of node_modules", tscOwners.length === 1 && /^typescript@5\./.test(tscOwners[0]),
  `(${tscOwners.join(", ") || "none"})`);
ok("the typescript devDependency stays on 5", majorOf(pkg.devDependencies?.typescript) === 5, JSON.stringify(pkg.devDependencies?.typescript));
const aliases = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies })
  .filter(([, spec]) => /^npm:(?:typescript|@typescript\/native-preview)@/.test(String(spec)));
ok("no alias installs a second TypeScript", aliases.length === 0, `(${aliases.map(([name, spec]) => `${name}: ${spec}`).join(", ")})`);

// The scripts.
for (const [name, cmd] of Object.entries(SCRIPTS)) ok(`${name} runs tools/typecheck-fast.mjs`, pkg.scripts?.[name] === cmd, JSON.stringify(pkg.scripts?.[name]));
ok("build still typechecks with tsc", /(^|&&\s*)tsc --noEmit(\s*&&|$)/.test(pkg.scripts?.build ?? ""), JSON.stringify(pkg.scripts?.build));
for (const name of ["build", "build:mcp"]) {
  ok(`${name} does not use the fast check`, !/typecheck-fast|\btsgo\b/.test(pkg.scripts?.[name] ?? ""), JSON.stringify(pkg.scripts?.[name]));
}

// What is installed, where it is.
const bin = join(root, "node_modules", ".bin");
if (existsSync(bin)) {
  for (const file of ["tsc", "tsc.cmd"]) {
    const path = join(bin, file);
    if (!existsSync(path)) continue;
    const text = lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path, "utf8");
    const owners = binPackages(text);
    ok(`node_modules/.bin/${file} runs the typescript package`, owners.length > 0 && owners.every((o) => o === "typescript"), `(it runs ${owners.join(", ") || "something else"})`);
  }
  ok("node_modules/.bin/tsc exists", existsSync(join(bin, "tsc")));
  const installed = JSON.parse(readFileSync(join(root, "node_modules", "typescript", "package.json"), "utf8")).version;
  ok("the installed typescript is 5", majorOf(installed) === 5, `(${installed})`);
  if (PLATFORMS.includes(`${process.platform}-${process.arch}`)) {
    let found = "";
    try {
      found = compilerPath();
    } catch (e) {
      found = `error: ${e.message}`;
    }
    ok(`${platformPackage()} is installed`, !found.startsWith("error:"), found);
  }
}

const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
const problems = pairProblems(ci);
ok("ci.yml runs each tsc step after its fast pre-check", problems.length === 0, problems.join("; "));

if (failed) {
  console.error(`typecheck-precheck: ${failed} failed`);
  process.exit(1);
}
console.log("typecheck-precheck: ok");
