/**
 * Build the spool-holder fixture (docs/plan-bearings.md, milestone 7) from samples/recipes/spool_holder.rs and write
 * e2e/fixtures/spool-holder/spool-holder.json: the calls the sample sends at its default values, in order, and the
 * metrics it reports. Run it after changing the sample, with lust:
 *   LIME_LUST=... node --experimental-strip-types --no-warnings e2e/fixtures/spool-holder/build-fixture.ts
 * The stand-in engine is enough: the calls do not depend on the engine's answers (the seat replies come from the
 * session, not the kernel). The parts are generic (base, uprights, two 608s, shaft, hub); no project of the owner's is
 * read. mcp/spool-holder.test.ts checks that lust and rustc builds of the sample still send exactly these calls,
 * replays them on real Open CASCADE, and turns the shaft through one turn: no part crosses another.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fakeEngine } from "../../../mcp/engine.ts";
import { findLust, RecipeHost, type RecipeCall, type RecipeLimits, type RunOutcome } from "../../../mcp/recipe.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");

/** The sample's defaults, written out so the fixture says what it was built from. */
export const PARAMS = { span: 90, hub: 50, allowance: 0.15 };

class TapHost extends RecipeHost {
  calls: [string, Record<string, unknown>][] = [];
  override run(exe: string, start: Record<string, unknown>, call: RecipeCall, limits?: RecipeLimits, signal?: AbortSignal): Promise<RunOutcome> {
    return super.run(exe, start, (site) => {
      this.calls.push([site.tool, site.args]);
      return call(site);
    }, limits, signal);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const lust = findLust();
  if (!lust) {
    console.error("build-fixture needs lust (LIME_LUST)");
    process.exit(1);
  }
  process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-spool-fixture-"));
  process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-spool-fixture-plugins-"));
  const { Session } = await import("../../../mcp/session.ts");
  const session = new Session(fakeEngine());
  const host = new TapHost({ crateDir: join(root, "crates", "lime-recipe"), root: mkdtempSync(join(tmpdir(), "lime-spool-fixture-host-")), lust });
  session.recipeHost = host;
  const source = readFileSync(join(root, "samples", "recipes", "spool_holder.rs"), "utf8");
  const built = await session.call("recipe_run", { source, name: "spool-holder", params: PARAMS });
  if (built.ok !== true) {
    console.error(JSON.stringify(built).slice(0, 2000));
    process.exit(1);
  }
  const fixture = {
    about: "Generic spool holder (base, two uprights, two 608 bearings, shaft, hub) from samples/recipes/spool_holder.rs at these params; written by e2e/fixtures/spool-holder/build-fixture.ts, checked by mcp/spool-holder.test.ts.",
    sample: "samples/recipes/spool_holder.rs",
    params: PARAMS,
    metrics: built.metrics,
    calls: host.calls,
  };
  const out = join(here, "spool-holder.json");
  writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`spool-holder.json: ${host.calls.length} calls`);
  process.exit(0);
}
