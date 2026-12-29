// How much hand-written code the repo holds, by area: lines that are neither blank nor only a comment.
//
//   node tools/ci/size.mjs                 a table, against the budget
//   node tools/ci/size.mjs --check         the same, and exit 1 when an area is over its budget
//   node tools/ci/size.mjs --update        lower the budget to today's numbers (it never raises one)
//
// docs/plan-beta-interface.md section 5 says why: the beta has to end 25 % smaller, and a number that only goes
// down keeps each step honest. Comments do not count, so cutting them wins nothing.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUDGET = join(root, "tools", "ci", "size-budget.json");
const CODE = /\.(ts|css|rs|cpp|h|mjs|py|yml)$/;
const SKIP = /^(third_party|docs|samples)\//;
const TEST = /(\.test\.|\/test-kit\.|\.spec\.|\/tests?\/|\/fixtures\/|^e2e\/|_test\.|\/bench\/|\/benches\/)/;

/** The area a file counts in. Tests are counted apart from the code they test. */
export function areaOf(file) {
  if (TEST.test(file)) return file.startsWith("e2e/") ? "tests: browser" : /\.rs$|\.cpp$/.test(file) ? "tests: Rust" : "tests: TypeScript";
  if (/^src\/(app|ui)\/|\.css$/.test(file)) return "interface";
  if (file.startsWith("src/")) return "modelling and plate logic";
  if (file.startsWith("mcp/")) return "MCP server";
  if (/^(crates|src-tauri)\//.test(file)) return "engine";
  return "tools and CI";
}

/** Lines that hold code. `test` is the part of a Rust file from its first `#[cfg(test)]` on. */
export function countLines(file, text) {
  const hash = /\.(yml|py)$/.test(file);
  const rust = file.endsWith(".rs");
  const out = { code: 0, test: 0 };
  let comment = false;
  let inTest = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (rust && /^#\[cfg\((all\()?test/.test(line)) inTest = true;
    if (!line) continue;
    if (comment) {
      if (line.includes("*/")) comment = false;
      continue;
    }
    if (line.startsWith("/*")) {
      if (!line.includes("*/")) comment = true;
      continue;
    }
    if (line.startsWith("//") || (hash && line.startsWith("#"))) continue;
    out[inTest ? "test" : "code"]++;
  }
  return out;
}

export function measure() {
  const list = (...args) => execFileSync("git", ["ls-files", ...args], { cwd: root, maxBuffer: 1 << 28 }).toString().split("\n");
  // A file written but not yet added counts too, or a change looks smaller than it is until it is committed.
  const files = [...list(), ...list("--others", "--exclude-standard", "--", "src", "mcp", "crates", "e2e", "tools")].filter((f) => CODE.test(f) && !SKIP.test(f));
  const areas = {};
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue; // Deleted in the working tree.
    }
    const { code, test } = countLines(file, text);
    const area = areaOf(file);
    areas[area] = (areas[area] ?? 0) + code;
    if (test) areas["tests: Rust"] = (areas["tests: Rust"] ?? 0) + test;
  }
  return areas;
}

/** Areas over budget, as sentences. An area the budget does not name is over it. */
export function overBudget(areas, budget) {
  return Object.entries(areas).filter(([area, lines]) => lines > (budget[area] ?? 0)).map(([area, lines]) => `${area}: ${lines} lines, budget ${budget[area] ?? 0}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const saved = JSON.parse(readFileSync(BUDGET, "utf8"));
  const areas = measure();
  const total = Object.values(areas).reduce((a, b) => a + b, 0);
  const start = Object.values(saved.start).reduce((a, b) => a + b, 0);
  const pct = (now, was) => (was ? `${now > was ? "+" : ""}${(((now - was) / was) * 100).toFixed(1)} %` : "new");
  console.log("| Area | Start | Budget | Now | Change |\n|---|---:|---:|---:|---:|");
  for (const area of Object.keys(saved.start)) console.log(`| ${area} | ${saved.start[area]} | ${saved.budget[area]} | ${areas[area] ?? 0} | ${pct(areas[area] ?? 0, saved.start[area])} |`);
  console.log(`| **total** | ${start} | ${Object.values(saved.budget).reduce((a, b) => a + b, 0)} | ${total} | ${pct(total, start)} |`);
  if (process.argv.includes("--update")) {
    for (const [area, lines] of Object.entries(areas)) saved.budget[area] = Math.min(saved.budget[area] ?? lines, lines);
    writeFileSync(BUDGET, `${JSON.stringify(saved, null, 2)}\n`);
  }
  const over = overBudget(areas, saved.budget);
  if (process.argv.includes("--check") && over.length) {
    console.error(`\nOver the size budget (tools/ci/size-budget.json):\n  ${over.join("\n  ")}\nMake it smaller, or say in the PR why this area has to grow and raise its budget there.`);
    process.exit(1);
  }
}
