/**
 * Build the generic valve-train fixture (docs/plan-spring.md, milestone 6) from samples/recipes/valve_spring.rs and write
 * e2e/fixtures/valve-spring/valve-spring.json: the calls the sample sends at its default values, in order, and the
 * animation that keys its tappet open and shut. Run it after changing the sample, with lust:
 *   LIME_LUST=... node --experimental-strip-types --no-warnings e2e/fixtures/valve-spring/build-fixture.ts
 * The stand-in engine is enough: the calls do not depend on the engine's answers. The parts are generic (block, valve,
 * retainer, tappet, spring); no project of the owner's is read. mcp/valve-spring.test.ts checks that lust and rustc
 * builds of the sample still send exactly these calls, replays them on real Open CASCADE, and plays the animation:
 * no part crosses another and the spring never closes under its minimum working length.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { fakeEngine } from "../../../mcp/engine.ts";
import { findLust, RecipeHost, type RecipeCall, type RecipeLimits, type RunOutcome } from "../../../mcp/recipe.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const lust = findLust();
if (!lust) {
  console.error("build-fixture needs lust (LIME_LUST)");
  process.exit(1);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-valve-fixture-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-valve-fixture-plugins-"));

/** The sample's defaults, written out so the fixture says what it was built from. */
export const PARAMS = { lift: 7, wire: 1.8, diameter: 15, coils: 5, installed: 21, preload: 3 };
/** Tappet open over 0.6 s, held, and shut again, at 12 frames a second. */
export function animationSource(lift: number): string {
  return `use lime_recipe::{anim::*, Session};
fn main() {
    let mut s = Session::start();
    let mut a = Animation::new(12);
    a.key(0.0, Pose::new().set("Tappet", Aim::Travel(0.0)));
    a.key(0.6, Pose::new().set("Tappet", Aim::Travel(${lift.toFixed(1)}))).hold(0.2);
    a.key(1.4, Pose::new().set("Tappet", Aim::Travel(0.0)));
    s.animate(&a).unwrap();
}
`;
}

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
  const { Session } = await import("../../../mcp/session.ts");
  const session = new Session(fakeEngine());
  const host = new TapHost({ crateDir: join(root, "crates", "lime-recipe"), root: mkdtempSync(join(tmpdir(), "lime-valve-fixture-host-")), lust });
  session.recipeHost = host;
  const source = readFileSync(join(root, "samples", "recipes", "valve_spring.rs"), "utf8");
  const built = await session.call("recipe_run", { source, name: "valve-spring", params: PARAMS });
  if (built.ok !== true) {
    console.error(JSON.stringify(built).slice(0, 2000));
    process.exit(1);
  }
  const fixture = {
    about: "Generic valve train (block, valve, retainer, tappet, spring) from samples/recipes/valve_spring.rs at these params; written by e2e/fixtures/valve-spring/build-fixture.ts, checked by mcp/valve-spring.test.ts.",
    sample: "samples/recipes/valve_spring.rs",
    params: PARAMS,
    metrics: built.metrics,
    calls: host.calls,
    animation: animationSource(PARAMS.lift),
  };
  const out = join(here, "valve-spring.json");
  writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`valve-spring.json: ${host.calls.length} calls`);
  process.exit(0);
}
