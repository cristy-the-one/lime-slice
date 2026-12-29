// Run: node tools/ci/size.test.mjs (listed in tools/unit-tests.txt).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { areaOf, countLines, overBudget } from "./size.mjs";

assert.deepEqual(countLines("a.ts", "// one\n\n/* two\nstill */\nconst a = 1; // counts\n/** doc */\n"), { code: 1, test: 0 });
assert.deepEqual(countLines("a.rs", "fn a() {}\n#[cfg(test)]\nmod tests {\n}\n"), { code: 1, test: 3 });
assert.deepEqual(countLines("a.yml", "# note\non: push\n"), { code: 1, test: 0 });
assert.deepEqual(
  ["src/app/pose.ts", "src/styles.css", "src/plate.ts", "src/plate.test.ts", "e2e/pose.spec.ts", "crates/x/src/a.rs", "crates/x/tests/a.rs", "mcp/server.ts", "tools/ci/size.mjs"].map(areaOf),
  ["interface", "interface", "modelling and plate logic", "tests: TypeScript", "tests: browser", "engine", "tests: Rust", "MCP server", "tools and CI"],
);
assert.deepEqual(overBudget({ a: 5, b: 1 }, { a: 4, b: 1 }), ["a: 5 lines, budget 4"]);
assert.equal(overBudget({ fresh: 1 }, {}).length, 1, "an area the budget does not name is over it");
const saved = JSON.parse(readFileSync(new URL("./size-budget.json", import.meta.url), "utf8"));
for (const [area, lines] of Object.entries(saved.start)) if (saved.raised?.[area] === undefined) assert.ok(saved.budget[area] <= lines, `${area}: the budget may not pass the start without a reason under "raised"`);
console.log("size ledger ok");
