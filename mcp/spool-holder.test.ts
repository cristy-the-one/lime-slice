/**
 * Bearings milestone 7 (docs/plan-bearings.md section 8, row 7): recipe API 1.22 and the spool-holder sample.
 *
 * 1. samples/recipes/spool_holder.rs built by lust and by rustc, each run through an MCP session (stand-in engine),
 *    sends the same calls with the same metrics, and they are the calls e2e/fixtures/spool-holder/spool-holder.json
 *    holds (rebuild it with e2e/fixtures/spool-holder/build-fixture.ts after changing the sample). `ops::bearing`, the
 *    seat cut (`ops::bearing("608").set("seat", "press")` in a Boolean → Cut) and `Session::bearing_seat` are among
 *    them, and the seat replies are read back: the cage ratio, the axis lines, the hinge the first reply offers.
 * 2. Rule O8: a recipe seats a bearing only on parts it made: a shaft it did not make, or a bearing it did not make,
 *    is refused and the run is taken back.
 * 3. On real Open CASCADE: the fixture's calls, replayed, build the spool holder with no crossing at rest and none at
 *    any of twelve angles through one turn of the shaft, the cages turning at the seat's ratio; each upright's pocket is
 *    22 mm plus the press fit's clearance plus the allowance.
 *
 * Needs lust (LIME_RECIPE_REQUIRED=1 makes its absence a failure) and rustc; part 3 needs LIME_OCCT_BRIDGE and the MCP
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
    console.error("spool-holder: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("spool-holder: skipped (set LIME_LUST to a lust build)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-spool-holder-ws-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-spool-holder-plugins-"));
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
  metrics: Record<string, number | boolean | null>;
  calls: [string, Record<string, unknown>][];
}
const fixture = JSON.parse(readFileSync(join(root, "e2e", "fixtures", "spool-holder", "spool-holder.json"), "utf8")) as Fixture;
const sample = readFileSync(join(root, "samples", "recipes", "spool_holder.rs"), "utf8");
/** The 608's pocket the seat tool cuts: 22 mm, the press fit's ISO 286 clearance at 22 mm (18 to 30 mm: -0.018), the allowance. */
const POCKET_MM = 22 - 0.018 + fixture.params.allowance!;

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
const scratch = mkdtempSync(join(tmpdir(), "lime-spool-holder-"));
function sessionWith(host: RecipeHost, engine: Engine = fakeEngine()): { session: SessionT; call: (name: string, args?: unknown) => Promise<Record<string, unknown>> } {
  const session = new Session(engine);
  session.clientName = "spool-holder-test";
  session.recipeHost = host;
  return { session, call: async (name, args = {}) => (await session.call(name, args)) as Record<string, unknown> };
}

// --- 1. lust and rustc: the same calls, the fixture's calls.
const exe = process.platform === "win32" ? ".exe" : "";
const rlib = join(scratch, "liblime_recipe.rlib");
const lib = spawnSync("rustc", ["--edition", "2024", "-O", "--crate-type", "rlib", "--crate-name", "lime_recipe", join(crateDir, "src", "lib.rs"), "-o", rlib], { encoding: "utf8" });
check("rustc builds lime_recipe", lib.status === 0, lib.stderr);
const samplePath = join(scratch, "spool_holder.rs");
writeFileSync(samplePath, sample);
const rustcExe = join(scratch, `spool_holder${exe}`);
const rustcBuild = lib.status === 0 ? spawnSync("rustc", ["--edition", "2024", "-O", samplePath, "--extern", `lime_recipe=${rlib}`, "-o", rustcExe], { encoding: "utf8" }) : null;
check("rustc builds the sample with no warning", rustcBuild?.status === 0 && !/warning/.test(rustcBuild.stderr), rustcBuild?.stderr);

const viaLust = new TapHost({ crateDir, root: join(scratch, "host-lust"), lust });
const lustSession = sessionWith(viaLust);
const lustRun = await lustSession.call("recipe_run", { source: sample, name: "spool-holder", params: fixture.params });
const lustCalls = [...viaLust.calls];
check("lust: the sample runs at the fixture's values", lustRun.ok === true, lustRun);
const viaRustc = new RustcHost({ crateDir, root: join(scratch, "host-rustc"), lust }, rustcExe);
const rustcRun = rustcBuild?.status === 0 ? await sessionWith(viaRustc).call("recipe_run", { source: sample, name: "spool-holder", params: fixture.params }) : { ok: false };
check("rustc: the sample runs at the fixture's values", rustcRun.ok === true, rustcRun);
check("lust and rustc send the same calls", viaLust.calls.length > 0 && JSON.stringify(viaLust.calls) === JSON.stringify(viaRustc.calls), { lust: viaLust.calls.length, rustc: viaRustc.calls.length });
check("and report the same metrics", JSON.stringify(lustRun.metrics) === JSON.stringify(rustcRun.metrics), { lust: lustRun.metrics, rustc: rustcRun.metrics });
check("they are the fixture's calls (rebuild it with e2e/fixtures/spool-holder/build-fixture.ts)", JSON.stringify(viaLust.calls) === JSON.stringify(fixture.calls), { now: viaLust.calls, fixture: fixture.calls });
check("and its metrics", JSON.stringify(lustRun.metrics) === JSON.stringify(fixture.metrics), { now: lustRun.metrics, fixture: fixture.metrics });

const made = viaLust.calls.filter(([tool, args]) => tool === "solid_new" && args.partKind === "bearing").map(([, args]) => args);
check("ops::bearing sends solid_new {primitive: part, partKind: bearing, nominal: 608} for both bearings", made.length === 2 && made.every((args) => JSON.stringify({ ...args, name: undefined }) === JSON.stringify({ primitive: "part", partKind: "bearing", nominal: "608" })), made);
const seatCuts = viaLust.calls.filter(([tool, args]) => tool === "model_apply" && (args.op as { partKind?: string } | undefined)?.partKind === "bearing").map(([, args]) => args);
check("each upright's pocket is the seat tool in a Boolean → Cut (press, the allowance)", seatCuts.length === 2 && seatCuts.every((args) => {
  const op = args.op as Record<string, unknown>;
  return op.kind === "boolean" && op.op === "cut" && op.primitive === "part" && op.nominal === "608" && op.seat === "press" && op.allowance === fixture.params.allowance;
}), seatCuts);
const seats = viaLust.calls.filter(([tool, args]) => tool === "model_place" && args.bearing !== undefined).map(([, args]) => args);
check("bearing_seat sends model_place {object, bearing: {bearing, inner}} for each bearing, on the shaft", JSON.stringify(seats) === JSON.stringify([{ object: "obj_4", bearing: { bearing: "obj_4", inner: "obj_6" } }, { object: "obj_5", bearing: { bearing: "obj_5", inner: "obj_6" } }]), seats);
const seatAt = viaLust.calls.findIndex(([tool, args]) => tool === "model_place" && args.bearing !== undefined);
const hinge = viaLust.calls[seatAt + 1];
check("the first seat's makeHinge offer is sent next: the shaft's coaxial hinge at the bearing's middle", hinge?.[0] === "model_place" && JSON.stringify(hinge[1]) === JSON.stringify({ object: "obj_6", joint: { kind: "hinge", pivot: [0, 0, 3], axis: [0, 0, 1] } }), hinge);
const m = lustRun.metrics as Record<string, number | boolean | null> | undefined;
check("the seat reply is read back: the cage turns at 0.3677 of the shaft, no axis line, a hinge was offered", m?.cageRatio === 0.3677 && m.axisLines === 0 && m.hinged === true, m);
check("the sizes come from horology: pocket 22.132 mm, shaft 7.838 mm, pitch 15 mm, 7 balls", Math.abs(Number(m?.pocketMm) - POCKET_MM) < 1e-9 && Math.abs(Number(m?.shaftMm) - (8 - 0.012 - 0.15)) < 1e-9 && m?.pitchMm === 15 && m.balls === 7, m);
// --- docs/plan-dont-print.md, P2: the 608s are bought, so the holder slices straight after the recipe without them.
check("the fixture's calls were read before the rerun below", lustCalls.length === fixture.calls.length);
{
  const { session, call } = lustSession;
  const off = () => session.objects.filter((obj) => obj.dontPrint).map((obj) => obj.name).sort();
  check("the recipe's two 608s start with Don't print on, and nothing else does", JSON.stringify(off()) === JSON.stringify(["Left 608", "Right 608"]), off());
  const sliced = await call("slice_start", { scope: "plate" });
  check("the plate's slice is the five printed parts", Array.isArray(sliced.sliced) && sliced.sliced.length === 5 && (sliced.notPrinted as unknown[] | undefined)?.length === 2, sliced);
  // The person prints one 608 and leaves the hub out: the rerun makes every part again and keeps both choices.
  const idOf = (name: string) => session.objects.find((obj) => obj.name === name)!.id;
  await call("object_place", { object: idOf("Left 608"), dontPrint: false });
  await call("object_place", { object: idOf("Hub"), dontPrint: true });
  const again = await call("recipe_run", { object: idOf("Base"), params: { ...fixture.params, span: 100 } });
  check("the rerun replaces the seven parts", again.ok === true && (again.replaced as unknown[] | undefined)?.length === 7, again);
  check("and keeps what the person switched, both ways", JSON.stringify(off()) === JSON.stringify(["Hub", "Right 608"]), off());
}
// The cage-ratio metric is the reply's: a seat reply with no bearing row leaves it null.
{
  class NoRowHost extends TapHost {
    override run(exe: string, start: Record<string, unknown>, call: RecipeCall, limits?: RecipeLimits, signal?: AbortSignal): Promise<RunOutcome> {
      return super.run(exe, start, async (site) => {
        const reply = await call(site);
        const result = (reply as { result?: Record<string, unknown> }).result;
        if (site.tool === "model_place" && result && typeof result === "object" && result.bearing && typeof result.bearing === "object") delete (result.bearing as Record<string, unknown>).cageRatio;
        return reply;
      }, limits, signal);
    }
  }
  const { session } = sessionWith(new NoRowHost({ crateDir, root: join(scratch, "host-no-ratio"), lust }));
  const run = (await session.call("recipe_run", { source: sample, name: "spool-holder-no-ratio", params: fixture.params })) as Record<string, unknown>;
  check("a seat reply with no cage ratio gives no cage-ratio metric (the check above can fail)", run.ok === true && (run.metrics as Record<string, unknown> | undefined)?.cageRatio === null, run);
}

// --- 2. O8: seats only on parts the run made.
{
  const host = new TapHost({ crateDir, root: join(scratch, "host-o8"), lust });
  const { session, call } = sessionWith(host);
  const frame = String((await call("solid_new", { primitive: "box", name: "Frame", dx: 30, dy: 30, dz: 10 })).object);
  const theirShaft = String((await call("solid_new", { primitive: "cylinder", name: "Their shaft", radius: 3.9, height: 30 })).object);
  const theirBearing = String((await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", name: "Their 608" })).object);
  await call("model_place", { object: theirShaft, to: frame, x: 0, y: 0, z: 0, assembly: "Theirs" });
  await call("model_place", { object: theirBearing, to: frame, x: 0, y: 0, z: 10 });
  const seatOn = (bearing: string, inner: string) => `use lime_recipe::{ops, Json, Part, Session};
fn main() {
    let mut s = Session::start();
    let housing = s.solid_new(ops::cuboid(30.0, 30.0, 10.0)).unwrap();
    let mine = s.solid_new(ops::bearing("608")).unwrap();
    let shaft = s.solid_new(ops::cylinder(3.9, 30.0)).unwrap();
    s.attach(&mine, &housing, [0.0, 0.0, 3.0], [0.0, 0.0, 0.0]).unwrap();
    s.attach(&shaft, &housing, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]).unwrap();
    let bearing = ${bearing};
    let inner = ${inner};
    match s.bearing_seat(&bearing, &inner) {
        Ok(_) => s.done_with(&housing, Json::obj()),
        Err(e) => s.refuse(&e.reason),
    }
}
`;
  const SENTENCE = "model_place in a recipe places only the objects this run made (solid_new), relative to each other or the bed.";
  const plateCount = async () => ((await call("plate_list", { limit: 100 })).objects as unknown[]).length;
  const plateBefore = await plateCount();
  const onTheirs = await call("recipe_run", { source: seatOn("mine", `Part { object: "${theirShaft}".to_string() }`), name: "seat-on-theirs" });
  check("O8: a seat on a shaft the run did not make is refused", onTheirs.ok === false && onTheirs.reason === SENTENCE, onTheirs);
  const theirs = await call("recipe_run", { source: seatOn(`Part { object: "${theirBearing}".to_string() }`, "shaft"), name: "seat-theirs" });
  check("O8: seating a bearing the run did not make is refused", theirs.ok === false && theirs.reason === SENTENCE, theirs);
  const given = await call("recipe_run", { source: seatOn("mine", "s.object().unwrap()"), name: "seat-given", object: theirShaft });
  check("O8: a seat on the part the run was given is refused too", given.ok === false && given.reason === SENTENCE, given);
  const plateAfter = await plateCount();
  const theirsRow = session.assemblies.find((row) => row.name === "Theirs");
  check("and the run is taken back: nothing it made is left, their assembly has no seats", plateAfter === plateBefore && !(theirsRow?.bearings?.length), { plateAfter, plateBefore, bearings: theirsRow?.bearings });
  // The same recipe on its own parts seats (the refusals above are O8's, not the seat's).
  const own = await call("recipe_run", { source: seatOn("mine", "shaft"), name: "seat-own" });
  check("the same recipe seats its own bearing on its own shaft", own.ok === true, own);
}

// --- 3. On real Open CASCADE: the fixture at rest and through one turn of the shaft.
const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const addon = engineCandidates(root).find((p) => existsSync(p)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci || process.env.LIME_REQUIRE_OCCT === "1") check("LIME_OCCT_BRIDGE and the MCP addon are here", false);
  else console.log("spool-holder: the real-kernel part skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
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
    type Pair = { names: string[]; verdict: string };
    const crossings = (reply: Record<string, unknown>) => ((reply.pairs ?? []) as Pair[]).filter((row) => row.verdict === "crossing");
    // The exact pass: Open CASCADE's common of each pair, so a bearing nested in solid would be a crossing too.
    const rest = await call("model_check", { object: "Base", interference: true, exact: true });
    check("at rest no part crosses another, by the exact check (the bearings in their pockets, the shaft in the bearings, the hub on the shaft)", rest.ok === true && rest.pass === "exact" && crossings(rest).length === 0, { crossings: crossings(rest), pairs: rest.pairs });
    for (const upright of ["Left upright", "Right upright"]) {
      const faces = await call("faces_find", { object: upright, kind: "cylinder" });
      const radii = ((faces.faces ?? []) as { radiusMm: number }[]).map((row) => row.radiusMm);
      const pocket = radii.filter((r) => r > 10);
      check(`${upright}'s pocket is 22 + press fit + allowance = ${POCKET_MM.toFixed(3)} mm`, pocket.length === 1 && Math.abs(2 * pocket[0]! - POCKET_MM) < 1e-3, radii);
    }
    const crossedAt: { angle: number; crossings: Pair[] }[] = [];
    const cageRows: { angle: number; rows: unknown }[] = [];
    let cageOff = 0;
    for (let angle = 30; angle <= 360; angle += 30) {
      const turned = await call("model_place", { object: "Shaft", angle });
      const cages = (turned.bearings ?? []) as { cageRatio: number; innerAngleDeg: number; cageAngleDeg: number }[];
      // Each bearing's inner ring turns with the shaft (the right one faces the other way, so its angle is negative)
      // and its cage at the seat's ratio of that.
      for (const row of cages) cageOff = Math.max(cageOff, Math.abs(Math.abs(row.innerAngleDeg) - angle), Math.abs(row.cageAngleDeg - row.cageRatio * row.innerAngleDeg));
      if (cages.length !== 2) cageOff = Infinity;
      cageRows.push({ angle, rows: cages.map((row) => [row.innerAngleDeg, row.cageAngleDeg]) });
      const at = await call("model_check", { object: "Base", interference: true, exact: true });
      if (at.ok !== true || crossings(at).length > 0) crossedAt.push({ angle, crossings: crossings(at) });
    }
    check("no part crosses another at any of twelve angles through one turn of the shaft (exact check)", crossedAt.length === 0, crossedAt);
    check("and both inner rings turn with the shaft, their cages at the seat's ratio (within 0.1°)", cageOff <= 0.1, { cageOff, cageRows });
  }
  // The check can see a crossing here: the same calls without the seat cuts leave each bearing in solid upright.
  const control = sessionWith(new TapHost({ crateDir, root: join(scratch, "host-control"), lust }), loadEngineWorker(root));
  for (const [tool, args] of fixture.calls) {
    if (tool === "model_apply" && (args.op as { partKind?: string } | undefined)?.partKind === "bearing") continue;
    await control.call(tool, args);
  }
  const unseated = await control.call("model_check", { object: "Base", interference: true, exact: true });
  const crossed = (a: string, b: string) => ((unseated.pairs ?? []) as { names: string[]; verdict: string }[]).some((row) => row.verdict === "crossing" && row.names.includes(a) && row.names.includes(b));
  check("control: without the seat cuts the check finds each bearing, and the shaft, crossing the uprights", crossed("Left 608", "Left upright") && crossed("Right 608", "Right upright") && crossed("Shaft", "Left upright"), unseated.pairs);
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("spool-holder: all passed");
process.exit(0);
