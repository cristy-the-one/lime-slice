// Run: node tools/ci/e2e-coverage.test.mjs (listed in tools/unit-tests.txt).
// tools/ci/specs.mjs names the specs that do not run in the smoke shards; every other spec does. The names have to be
// real, or a renamed spec would leave its old name behind and run in the wrong place.
import assert from "node:assert/strict";
import { ENGINE, OPT_IN, allSpecs, pathOf, smokeSpecs } from "./specs.mjs";

const all = allSpecs();
for (const name of [...ENGINE, ...Object.keys(OPT_IN)]) assert.ok(all.includes(name), `tools/ci/specs.mjs names ${name}, and e2e/${name}.spec.ts is not there`);
const smoke = smokeSpecs();
for (const name of all) assert.ok(smoke.includes(pathOf(name)) || ENGINE.includes(name) || OPT_IN[name], `${name} runs nowhere`);
for (const name of all) if (name.endsWith("-real")) assert.ok(ENGINE.includes(name), `${name} needs the real engine: add it to ENGINE`);
console.log(`e2e coverage ok: ${smoke.length} smoke, ${ENGINE.length} engine, ${Object.keys(OPT_IN).length} opt-in`);
