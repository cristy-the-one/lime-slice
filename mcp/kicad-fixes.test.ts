/**
 * The last KiCad parts milestones over MCP on the stand-in engine (docs/plan-kicad-parts.md section 9, D12, D13).
 *
 * 1. Small fixes: an ellipsoid's radii are refused with the plan's sentence, on solid_new and on a boolean; the
 *    instructions name plan_run's steps; two parts on one spot get the new overlap note.
 * 2. Render dimensions: a 20 × 10 × 5 box from the top shows 20.00 and 10.00, a point pair reads its distance, and dims
 *    with several views, or points on a mesh part, are refused with a sentence.
 * 3. Provenance on project variables: model_params {about} keeps source, tolerance and estimated, counts the estimated,
 *    refuses a source with estimated, and a saved project reopens with them.
 * 4. Provenance on recipe params (needs lust; skipped without it): recipe_run lists each number param with its
 *    provenance and counts the estimated ones, a param both sourced and estimated is refused at run, and a kept plugin's
 *    nugget get lists them.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fakeEngine } from "./engine.ts";
import { DISCOVERY_INSTRUCTIONS } from "./protocol.ts";
import { findLust } from "./recipe.ts";
import { validateTool } from "./schema.ts";
import { Session } from "./session.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-kicad-fixes-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-mcp-kicad-fixes-lib-"));
process.env.LIME_MCP_FAKE = "1";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2000)}`);
}
type R = Record<string, unknown>;
const session = new Session(fakeEngine());
const call = async (tool: string, args: R): Promise<R> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, thrown: err instanceof Error ? err.message : String(err) };
  }
};

// --- 1. Small fixes.
const ELLIPSOID = "An ellipsoid takes dx, dy and dz, its full widths.";
check("solid_new {radii} is refused with the ellipsoid sentence", String(validateTool("solid_new", { primitive: "ellipsoid", radii: [1, 2, 3] })).endsWith(ELLIPSOID), validateTool("solid_new", { primitive: "ellipsoid", radii: [1, 2, 3] }));
check("a boolean's radii are refused the same way", String(validateTool("model_probe", { op: { kind: "boolean", op: "fuse", primitive: "ellipsoid", radii: [1, 2, 3], centre: [0, 0, 0] } })).startsWith(`op.radii is not a field of this tool. ${ELLIPSOID}`), validateTool("model_probe", { op: { kind: "boolean", op: "fuse", primitive: "ellipsoid", radii: [1, 2, 3], centre: [0, 0, 0] } }));
check("the instructions name plan_run's steps", DISCOVERY_INSTRUCTIONS.includes("plan_run {steps:[{tool, args}]} runs several calls in one"));
const stl = join(workspace, "cube.stl");
const tri = (a: number[], b: number[], c: number[]) => `facet normal 0 0 0\nouter loop\nvertex ${a.join(" ")}\nvertex ${b.join(" ")}\nvertex ${c.join(" ")}\nendloop\nendfacet\n`;
writeFileSync(stl, `solid c\n${tri([0, 0, 0], [10, 0, 0], [0, 10, 0])}${tri([0, 0, 0], [0, 10, 0], [0, 0, 10])}${tri([0, 0, 0], [0, 0, 10], [10, 0, 0])}${tri([10, 0, 0], [0, 0, 10], [0, 10, 0])}endsolid c\n`);
await call("mesh_import", { path: stl });
const second = await call("mesh_import", { path: stl });
console.log(`  overlap note: ${String(second.note)}`);
check("two parts on one spot get the overlap note that points at Arrange and the interference check", String(second.note).includes("These parts overlap on the bed. Arrange (plate_arrange) separates them for printing; model_check {interference:true} checks the assembly. A part that is a model only can be set to Don't print (object_place {dontPrint:true})."), second);

// --- 2. Render dimensions.
const box = String((await call("solid_new", { primitive: "box", dx: 20, dy: 10, dz: 5 })).object);
const top = await call("render_view", { object: box, camera: "top", dims: true, inline: false, name: "dims-top.png" });
console.log(`  render dims: ${JSON.stringify(top.dims)}`);
check("from the top the box shows 20.00 and 10.00, in the part's frame", JSON.stringify(top.dims) === JSON.stringify([{ kind: "box", axis: "x", mm: 20 }, { kind: "box", axis: "y", mm: 10 }]) && top.dimsFrame === "part", top);
const pair = await call("render_view", { object: box, camera: "top", dims: [{ from: [-8, -2, 5], to: [-5.46, -2, 5], label: "pitch" }], inline: false, name: "dims-pair.png" });
const distance = (pair.dims as R[] | undefined)?.find((row) => row.kind === "distance");
check("a point pair reads its distance, echoed as typed", distance?.mm === 2.54 && JSON.stringify(distance?.from) === "[-8,-2,5]" && distance?.label === "pitch", pair.dims);
const many = await call("render_view", { object: box, turntable: 4, dims: true, inline: false });
check("dims in a turntable is refused", many.ok === false && many.reason === "dims needs one view.", many);
const meshPart = String(((await call("plate_list", {})).objects as R[])[0]!.object);
const onMesh = await call("render_view", { object: meshPart, camera: "top", dims: [{ from: [0, 0, 0], to: [1, 0, 0] }], inline: false });
check("points on a mesh part are refused with a sentence", onMesh.ok === false && String(onMesh.reason).startsWith("dims points need a solid part"), onMesh);

// --- 3. Project variables.
const about = await call("model_params", { set: { baseH: 3.5, standoff: 0.1, width: 6 }, about: { baseH: { source: "catalogue p2", tolerance: [-0.1, 0.1] }, standoff: { estimated: true } } });
console.log(`  model_params: ${JSON.stringify({ about: about.about, note: about.note })}`);
check("model_params keeps each name's provenance", JSON.stringify(about.about) === JSON.stringify({ baseH: { source: "catalogue p2", tolerance: [-0.1, 0.1] }, standoff: { estimated: true } }), about);
check("and counts the estimated ones", about.note === "1 of 3 values is estimated: standoff.", about.note);
const both = await call("model_params", { about: { width: { source: "p2", estimated: true } } });
check("a source with estimated is refused and nothing changes", both.ok === false && both.reason === "width has a source and is marked estimated; a value is one or the other. Drop source or estimated." && !("width" in ((session as unknown as { paramAbout: R }).paramAbout)), both);
const nobody = await call("model_params", { about: { depth: { estimated: true } } });
check("about a name that is not set is refused", nobody.ok === false && String(nobody.reason).startsWith("about.depth names no parameter"), nobody);
const saved = await call("project_save", { name: "sourced" });
check("the project saves", saved.ok === true, saved);
const savedPath = String(saved.path ?? "sourced.lime");
const reopened = new Session(fakeEngine());
const opened = await reopened.call("project_open", { path: savedPath });
const again = await reopened.call("model_params", {});
check("and reopens with each name's provenance", opened.ok === true && JSON.stringify(again.about) === JSON.stringify(about.about), { opened: opened.ok, again });
const forget = await call("model_params", { about: { standoff: {} } });
check("{} forgets one name's provenance", JSON.stringify(forget.about) === JSON.stringify({ baseH: { source: "catalogue p2", tolerance: [-0.1, 0.1] } }) && forget.note === undefined, forget);

// --- 4. Recipe params (needs lust).
if (!findLust()) {
  if (process.env.LIME_RECIPE_REQUIRED === "1") {
    console.error("kicad-fixes: lust is required here (LIME_LUST)");
    process.exit(1);
  }
  console.log("kicad-fixes: recipe provenance skipped (set LIME_LUST to a lust build)");
} else {
  const source = `use lime_recipe::{ops, Json, Session};

fn main() {
    let mut s = Session::start();
    let width = s.number("width", 6.0).unit("mm").source("catalogue p2").get();
    let base_h = s.number("baseH", 3.5).unit("mm").source("catalogue p2").tolerance(-0.1, 0.1).get();
    let standoff = s.number("standoff", 0.1).unit("mm").estimated().get();
    let lead = s.number("leadT", 0.2).estimated().get();
    let p = s.solid_new(ops::cuboid(width, width, base_h + standoff + lead)).unwrap();
    s.done_with(&p, Json::obj());
}
`;
  const run = await call("recipe_run", { source, name: "switch" });
  console.log(`  recipe_run params: ${JSON.stringify(run.params)}`);
  console.log(`  recipe_run notes: ${JSON.stringify(run.notes)}`);
  check("recipe_run lists each number param with its value and provenance", JSON.stringify(run.params) === JSON.stringify([
    { name: "width", value: 6, unit: "mm", source: "catalogue p2" },
    { name: "baseH", value: 3.5, unit: "mm", source: "catalogue p2", tolerance: [-0.1, 0.1] },
    { name: "standoff", value: 0.1, unit: "mm", estimated: true },
    { name: "leadT", value: 0.2, estimated: true },
  ]), run);
  check("and counts the estimated ones", ((run.notes ?? []) as string[]).includes("2 of 4 values are estimated: standoff, leadT."), run.notes);
  const plainRun = await call("recipe_run", { source: source.replace(/\.source\("catalogue p2"\)|\.tolerance\(-0\.1, 0\.1\)|\.estimated\(\)/g, ""), name: "plain" });
  check("a run with no provenance lists no params", plainRun.ok === true && plainRun.params === undefined, plainRun);
  const refused = await call("recipe_run", { source: source.replace('s.number("width", 6.0).unit("mm").source("catalogue p2")', 's.number("width", 6.0).unit("mm").source("catalogue p2").estimated()'), name: "both" });
  console.log(`  both: ${String(refused.reason)}`);
  check("a param both sourced and estimated is refused at run", refused.ok === false && String(refused.reason).startsWith("width has a source and is marked estimated; a value is one or the other."), refused);
  const kept = await call("recipe_run", { source, name: "switch-kept", keep: { title: "Switch body", description: "A body with sourced and estimated sizes." } });
  const id = String((kept.kept as R | undefined)?.id ?? "");
  const got = await call("nugget", { action: "get", kind: "plugin", id });
  const params = (got.params ?? []) as R[];
  console.log(`  nugget get params: ${JSON.stringify(params)}`);
  check("nugget get lists the provenance of a kept plugin's params", params.find((p) => p.name === "baseH")?.source === "catalogue p2" && JSON.stringify(params.find((p) => p.name === "baseH")?.tolerance) === "[-0.1,0.1]" && params.find((p) => p.name === "standoff")?.estimated === true, { kept, got });
}

if (failed) {
  console.error(`kicad-fixes: ${failed} failed`);
  process.exit(1);
}
console.log("kicad-fixes: all passed");
process.exit(0);
