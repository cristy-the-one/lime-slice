/**
 * Spring milestone 6 (docs/plan-spring.md section 10, row 6): recipe API 1.21 and the valve-spring sample.
 *
 * 1. samples/recipes/valve_spring.rs built by lust and by rustc, each run through an MCP session (stand-in engine), sends
 *    the same calls with the same metrics, and they are the calls e2e/fixtures/valve-spring/valve-spring.json holds
 *    (rebuild it with e2e/fixtures/valve-spring/build-fixture.ts after changing the sample). `ops::spring` (fractional
 *    coils included) and `Session::spring_seat` are among them, and the seat's reply is read back.
 * 2. The sample refuses an installed length under its minimum for the lift in one sentence; an unknown `ends` in a `mech`
 *    function stops a recipe at its line with one sentence.
 * 3. Rule O8: a recipe seats a spring only on parts it made: a part it was given, or one it names by handle, is refused
 *    and the run is taken back.
 * 4. On real Open CASCADE: the fixture's calls, replayed, build a valve train with no crossing at rest, and its animation
 *    (the tappet keyed open and shut) has no crossing on any frame and never closes the spring under its minimum
 *    working length.
 *
 * Needs lust (LIME_RECIPE_REQUIRED=1 makes its absence a failure) and rustc; part 4 needs LIME_OCCT_BRIDGE and the MCP
 * addon (required in CI). The plugins folder is an empty temp folder.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, fakeEngine, loadEngineWorker, type Engine } from "./engine.ts";
import { findLust, RecipeHost, type BuildResult, type RecipeCall, type RecipeLimits, type RunOutcome } from "./recipe.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const crateDir = join(root, "crates", "lime-recipe");
const lust = findLust();
if (!lust) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("valve-spring: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("valve-spring: skipped (set LIME_LUST to a lust build)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-valve-spring-ws-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-valve-spring-plugins-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 3000)}`);
}

interface Fixture {
  params: Record<string, number>;
  metrics: Record<string, number>;
  calls: [string, Record<string, unknown>][];
  animation: string;
}
const fixture = JSON.parse(readFileSync(join(root, "e2e", "fixtures", "valve-spring", "valve-spring.json"), "utf8")) as Fixture;
const sample = readFileSync(join(root, "samples", "recipes", "valve_spring.rs"), "utf8");

/** A host that keeps every call a run sends. */
class TapHost extends RecipeHost {
  calls: [string, Record<string, unknown>][] = [];
  override run(exe: string, start: Record<string, unknown>, call: RecipeCall, limits?: RecipeLimits, signal?: AbortSignal): Promise<RunOutcome> {
    return super.run(exe, start, (site) => {
      this.calls.push([site.tool, site.args]);
      return call(site);
    }, limits, signal);
  }
}
/** The same host, but the program it runs is the one rustc built from the same source against the same crate. */
class RustcHost extends TapHost {
  private readonly exe: string;
  constructor(options: ConstructorParameters<typeof RecipeHost>[0], exe: string) {
    super(options);
    this.exe = exe;
  }
  override async build(_name: string, source: string): Promise<BuildResult> {
    // A run starts in the host's folder, which lust's build would have made.
    mkdirSync(this.root, { recursive: true });
    return { ok: true, diagnostics: [], source, fixRounds: 0, ms: 0, exe: this.exe };
  }
}

const { Session } = await import("./session.ts");
type SessionT = InstanceType<typeof Session>;
const scratch = mkdtempSync(join(tmpdir(), "lime-valve-spring-"));
function sessionWith(host: RecipeHost, engine: Engine = fakeEngine()): { session: SessionT; call: (name: string, args?: unknown) => Promise<Record<string, unknown>> } {
  const session = new Session(engine);
  session.clientName = "valve-spring-test";
  session.recipeHost = host;
  return { session, call: async (name, args = {}) => (await session.call(name, args)) as Record<string, unknown> };
}

// --- 1. lust and rustc: the same calls, the fixture's calls.
const exe = process.platform === "win32" ? ".exe" : "";
const rlib = join(scratch, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr);
const samplePath = join(scratch, "valve_spring.rs");
writeFileSync(samplePath, sample);
const rustcExe = join(scratch, `valve_spring${exe}`);
const rustcBuild = lib.status === 0 ? spawnSync("rustc", ["--edition", "2024", "-O", samplePath, "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8" }) : null;
check("rustc builds the sample with no warning", rustcBuild?.status === 0 && !/warning/.test(rustcBuild.stderr), rustcBuild?.stderr);

const viaLust = new TapHost({ crateDir, root: join(scratch, "host-lust"), lust });
const lustRun = await sessionWith(viaLust).call("recipe_run", { source: sample, name: "valve-spring", params: fixture.params });
check("lust: the sample runs at the fixture's values", lustRun.ok === true, lustRun);
const viaRustc = new RustcHost({ crateDir, root: join(scratch, "host-rustc"), lust }, rustcExe);
const rustcRun = rustcBuild?.status === 0 ? await sessionWith(viaRustc).call("recipe_run", { source: sample, name: "valve-spring", params: fixture.params }) : { ok: false };
check("rustc: the sample runs at the fixture's values", rustcRun.ok === true, rustcRun);
check("lust and rustc send the same calls", viaLust.calls.length > 0 && JSON.stringify(viaLust.calls) === JSON.stringify(viaRustc.calls), { lust: viaLust.calls.length, rustc: viaRustc.calls.length });
check("and report the same metrics", JSON.stringify(lustRun.metrics) === JSON.stringify(rustcRun.metrics), { lust: lustRun.metrics, rustc: rustcRun.metrics });
check("they are the fixture's calls (rebuild it with e2e/fixtures/valve-spring/build-fixture.ts)", JSON.stringify(viaLust.calls) === JSON.stringify(fixture.calls), { now: viaLust.calls, fixture: fixture.calls });
check("and its metrics", JSON.stringify(lustRun.metrics) === JSON.stringify(fixture.metrics), { now: lustRun.metrics, fixture: fixture.metrics });

const made = viaLust.calls.find(([tool, args]) => tool === "solid_new" && args.partKind === "spring")?.[1];
check("ops::spring sends solid_new {primitive: part, partKind: spring} with its numbers", made?.primitive === "part" && made.wire === 1.8 && made.diameter === 15 && made.coils === 5 && made.ends === "closed-ground" && made.freeLength === 24, made);
const seat = viaLust.calls.find(([tool, args]) => tool === "model_place" && args.spring !== undefined)?.[1];
check("spring_seat sends model_place {object, spring: {from, fromAt, to, toAt}}", JSON.stringify(seat) === JSON.stringify({ object: "obj_5", spring: { from: "obj_1", fromAt: [0, 0, 12], to: "obj_3", toAt: [0, 0, 33] } }), seat);
const m = lustRun.metrics as Record<string, number> | undefined;
check("the seat's reply is read back: its stop, 9.00 mm", m?.stopMm === 9, m);
// The stop metric is the reply's, not the solid height again: a seat reply with no stopMm leaves it null.
{
  /** The sample's host, but each seat reply reaches the recipe without its stopMm. */
  class NoStopHost extends TapHost {
    override run(exe: string, start: Record<string, unknown>, call: RecipeCall, limits?: RecipeLimits, signal?: AbortSignal): Promise<RunOutcome> {
      return super.run(exe, start, async (site) => {
        const reply = await call(site);
        const row = (reply as { result?: { spring?: Record<string, unknown> } }).result?.spring;
        if (site.tool === "model_place" && row && typeof row === "object") delete row.stopMm;
        return reply;
      }, limits, signal);
    }
  }
  const { session } = sessionWith(new NoStopHost({ crateDir, root: join(scratch, "host-no-stop"), lust }));
  const run = (await session.call("recipe_run", { source: sample, name: "valve-spring-no-stop", params: fixture.params })) as Record<string, unknown>;
  const metrics = run.metrics as Record<string, unknown> | undefined;
  check("a seat reply with no stop gives no stop metric (the check above can fail)", run.ok === true && metrics?.stopMm === null && metrics.solidHeightMm === 9, run);
}
check("the mech sizing: installed 21, 14 at full lift, minimum installed 16.54, minimum working 9.54", m?.installedMm === 21 && m.atLiftMm === 14 && Math.abs(m.minInstalledMm! - 16.54) < 1e-9 && Math.abs(m.minWorkingMm! - 9.54) < 1e-9 && Math.abs(m.rateNPerMm! - 10.27728) < 1e-9, m);
const coupled = viaLust.calls.find(([tool, args]) => tool === "model_place" && args.couple !== undefined)?.[1];
check("the coupling names its driven part (driven, not to)", JSON.stringify(coupled?.couple) === JSON.stringify({ driven: "obj_2", kind: "ratio", ratio: 1 }), coupled);
check("every part is attached with zero offsets", viaLust.calls.filter(([tool, args]) => tool === "model_place" && args.to !== undefined).every(([, args]) => args.x === 0 && args.y === 0 && args.z === 0 && args.turnX === 0 && args.turnY === 0 && args.turnZ === 0), viaLust.calls);

// Fractional coils reach the kernel as they are.
const half = await sessionWith(new TapHost({ crateDir, root: join(scratch, "host-half"), lust })).call("recipe_run", { source: sample, name: "valve-spring-half", params: { ...fixture.params, coils: 5.5 } });
check("5.5 coils: the spring is made with 5.5 coils", half.ok === true && Math.abs((half.metrics as { solidHeightMm?: number }).solidHeightMm! - 9.9) < 1e-9, half);

// The /lime-slice skill's spring example compiles against this crate and does what its comments say.
{
  const skill = readFileSync(join(root, "mcp", "skills", "lime-slice", "SKILL.md"), "utf8");
  const snippet = /- Springs \(7\.10\.0[\s\S]*?```rust\n([\s\S]*?)```/.exec(skill)?.[1] ?? "";
  check("the skill has a spring recipe example", snippet.includes("ops::spring(") && snippet.includes("spring_seat("), snippet);
  const wrapped = `use lime_recipe::{mech, ops, Json, Session};
fn main() {
    let mut s = Session::start();
    let block = s.solid_new(ops::cuboid(30.0, 30.0, 12.0).set("centre", [0.0, 0.0, 6.0])).unwrap();
    let retainer = s.solid_new(ops::cylinder(10.0, 3.0).set("centre", [0.0, 0.0, 34.5])).unwrap();
    s.attach(&retainer, &block, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]).unwrap();
${snippet}    let length = seated.at("spring.length").and_then(Json::as_f64).unwrap_or(0.0);
    s.done_with(&spring, Json::obj().set("lmin", lmin).set("length", length));
}
`;
  const ran = await sessionWith(new TapHost({ crateDir, root: join(scratch, "host-skill"), lust })).call("recipe_run", { source: wrapped, name: "skill-spring" });
  const sm = ran.metrics as { lmin?: number; length?: number } | undefined;
  check("and it runs: 16.54 mm for a 7 mm lift, the spring seated at 21 mm", ran.ok === true && Math.abs(sm!.lmin! - 16.54) < 1e-9 && sm!.length === 21, ran);
}

// --- 2. Refusals in a sentence, never a panic line.
const short = await sessionWith(new TapHost({ crateDir, root: join(scratch, "host-short"), lust })).call("recipe_run", { source: sample, name: "valve-spring-short", params: { ...fixture.params, installed: 15 } });
check("an installed length under the minimum for the lift is refused in a sentence", short.ok === false && short.reason === "A 7.0 mm lift needs the spring installed at 16.54 mm or more (its minimum working length 9.54 mm plus the lift); 15.00 mm is shorter." && !String(short.reason).includes("panicked"), short);
// The parameter ranges keep the spring inside what the kernel builds: the steepest coil they allow (thin wire, small
// diameter, few coils, long and loaded) is 29° of helix, under the 30° limit, and the fattest wire on the smallest coil
// still clears the guide boss. A refusal would be the tool's sentence (or_refuse), never a panic.
for (const [what, corner] of [["the steepest spring the ranges allow", { lift: 1, wire: 1, diameter: 12, coils: 4, installed: 36, preload: 8 }], ["the fattest wire on the smallest coil", { lift: 10, wire: 2.5, diameter: 12, coils: 8, installed: 36, preload: 8 }]] as const) {
  const r = await sessionWith(new TapHost({ crateDir, root: join(scratch, `host-${corner.wire}`), lust })).call("recipe_run", { source: sample, name: `valve-spring-${corner.wire}`, params: corner });
  check(`${what} builds`, r.ok === true, r);
}
// The mech helpers read ends the way solid_new does: trimmed, empty is closed-ground, and anything else is refused with
// solid_new's own sentence, as a plain refusal at its line (not "The recipe panicked at line N: ..."), under lust and
// rustc alike.
const endsRecipe = (ends: string) => `use lime_recipe::{mech, ops, Json, Session};
fn main() {
    let mut s = Session::start();
    let h = mech::spring_solid_height(1.8, 5.0, ${JSON.stringify(ends)});
    let p = s.solid_new(ops::cuboid(h, 10.0, 2.0)).unwrap();
    s.done_with(&p, Json::obj().set("h", h));
}
`;
/** The ends recipe built by rustc against this crate, run by a host like the sample's. */
function rustcEnds(ends: string): RustcHost | null {
  if (lib.status !== 0) return null;
  const src = join(scratch, `ends-${ends.trim() || "empty"}.rs`);
  writeFileSync(src, endsRecipe(ends));
  const out = join(scratch, `ends-${ends.trim() || "empty"}${exe}`);
  const built = spawnSync("rustc", ["--edition", "2024", "-O", src, "--extern", `lime_recipe=${rlib}`, "-o", out], { encoding: "utf8" });
  check(`rustc builds the ends recipe (${JSON.stringify(ends)})`, built.status === 0, built.stderr);
  return built.status === 0 ? new RustcHost({ crateDir, root: join(scratch, `host-rustc-ends-${ends.trim() || "empty"}`), lust }, out) : null;
}
for (const [via, hostOf] of [["lust", (ends: string) => new TapHost({ crateDir, root: join(scratch, `host-ends-${ends.trim() || "empty"}`), lust })], ["rustc", rustcEnds]] as const) {
  const bad = hostOf("ground");
  const ends = bad ? await sessionWith(bad).call("recipe_run", { source: endsRecipe("ground"), name: "bad-ends" }) : { ok: false, reason: "not built" };
  check(`${via}: an unknown ends stops the recipe at its line with solid_new's sentence, not a panic`, ends.ok === false && ends.line === 4 && ends.reason === "Spring ends are open, closed, or closed-ground.", ends);
  for (const [given, height] of [["", 9], [" open", 10.8], ["closed ", 10.8]] as const) {
    const host = hostOf(given);
    const run = host ? await sessionWith(host).call("recipe_run", { source: endsRecipe(given), name: "ends" }) : { ok: false, reason: "not built" };
    check(`${via}: ends ${JSON.stringify(given)} is read like solid_new (solid at ${height} mm)`, run.ok === true && Math.abs(Number((run.metrics as { h?: number } | undefined)?.h) - height) < 1e-9, run);
  }
}

// --- 3. O8: seats only on parts the run made.
{
  const host = new TapHost({ crateDir, root: join(scratch, "host-o8"), lust });
  const { session, call } = sessionWith(host);
  const block = String((await call("solid_new", { primitive: "box", name: "Block", dx: 30, dy: 30, dz: 10 })).object);
  const cap = String((await call("solid_new", { primitive: "cylinder", name: "Cap", radius: 10, height: 4 })).object);
  await call("model_place", { object: cap, to: block, x: 0, y: 0, z: 31, assembly: "Theirs" });
  const seatOn = (from: string) => `use lime_recipe::{ops, Json, Part, Session};
fn main() {
    let mut s = Session::start();
    let spring = s.solid_new(ops::spring(1.8, 15.0, 5.0, "closed-ground", 24.0)).unwrap();
    let from = ${from};
    let to = Part { object: "${cap}".to_string() };
    match s.spring_seat(&spring, &from, [0.0, 0.0, 10.0], &to, [0.0, 0.0, 0.0]) {
        Ok(_) => s.done_with(&spring, Json::obj()),
        Err(e) => s.refuse(&e.reason),
    }
}
`;
  const plateCount = async () => ((await call("plate_list", { limit: 100 })).objects as unknown[]).length;
  const plateBefore = await plateCount();
  const named = await call("recipe_run", { source: seatOn(`Part { object: "${block}".to_string() }`), name: "seat-theirs" });
  check("O8: a seat on parts the run did not make is refused", named.ok === false && named.reason === "model_place in a recipe places only the objects this run made (solid_new), relative to each other or the bed.", named);
  const given = await call("recipe_run", { source: seatOn("s.object().unwrap()"), name: "seat-given", object: block });
  check("O8: a seat on the part the run was given is refused too", given.ok === false && given.reason === "model_place in a recipe places only the objects this run made (solid_new), relative to each other or the bed.", given);
  const theirs = session.assemblies.find((row) => row.name === "Theirs");
  const plateAfter = await plateCount();
  check("and the run is taken back: no spring is left, their assembly has no seats", plateAfter === plateBefore && !(theirs?.springs?.length), { plateAfter, plateBefore, springs: theirs?.springs });
}

// --- 4. On real Open CASCADE: the fixture, at rest and through its animation.
const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const addon = engineCandidates(root).find((p) => existsSync(p)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci || process.env.LIME_REQUIRE_OCCT === "1") check("LIME_OCCT_BRIDGE and the MCP addon are here", false);
  else console.log("valve-spring: the real-kernel part skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
} else {
  const { call } = sessionWith(new TapHost({ crateDir, root: join(scratch, "host-real"), lust }), loadEngineWorker(root));
  let replayed = true;
  for (const [tool, args] of fixture.calls) {
    const r = await call(tool, args);
    if (r.ok === false) {
      check(`the fixture's ${tool} replays on the kernel`, false, { args, r });
      replayed = false;
      break;
    }
  }
  check("the fixture's calls replay on real Open CASCADE", replayed);
  if (replayed) {
    const rest = await call("model_check", { object: "Block", interference: true });
    const crossings = ((rest.pairs ?? []) as { names: string[]; verdict: string }[]).filter((row) => row.verdict === "crossing");
    check("at rest no part crosses another (the stem in its bores, the spring on its seats)", rest.ok === true && crossings.length === 0, { crossings, pairs: rest.pairs });
    check("the spring is checked at its seated length, 21 mm", JSON.stringify((rest.springs as { lengthMm: number }[] | undefined)?.map((row) => row.lengthMm)) === "[21]", rest.springs);
    const played = await call("pose_animate", { object: "Tappet", source: fixture.animation });
    check("the animation plays", played.ok === true, played);
    const warnings = (played.warnings ?? []) as { reason: string; pair?: string[] }[];
    check("no part crosses another on any frame", !warnings.some((row) => row.pair), warnings);
    check("and nothing else is warned (no stop, nothing under the minimum working length)", warnings.length === 0, warnings);
    const spring = ((played.springs ?? []) as { name: string; shortestMm: number; minLength: number }[])[0];
    check("the spring closes to 14.00 mm at full lift, above its minimum working length 9.54 mm", spring?.name === "Valve spring" && Math.abs(spring.shortestMm - 14) < 0.01 && spring.shortestMm >= spring.minLength && Math.abs(spring.minLength - 9.54) < 1e-9, played.springs);
  }
  // The check can see a crossing here: the same calls without the block's bore leave the stem through solid block.
  const control = sessionWith(new TapHost({ crateDir, root: join(scratch, "host-control"), lust }), loadEngineWorker(root));
  for (const [tool, args] of fixture.calls) {
    const op = (args as { op?: { op?: string } }).op;
    if (tool === "model_apply" && args.object === "obj_1" && op?.op === "cut") continue;
    await control.call(tool, args);
  }
  const unbored = await control.call("model_check", { object: "Block", interference: true });
  check("control: without the bore the check finds the Valve crossing the Block", ((unbored.pairs ?? []) as { names: string[]; verdict: string }[]).some((row) => row.verdict === "crossing" && row.names.includes("Valve") && row.names.includes("Block")), unbored.pairs);
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("valve-spring: all passed");
process.exit(0);
