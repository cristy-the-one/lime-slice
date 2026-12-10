/**
 * The frame of an export and file_inspect (docs/plan-kicad-parts.md, milestones 2 and 6) through the MCP server against
 * real Open CASCADE.
 *
 * A switch: a base (8 × 4 × 3 mm) as the root, three leads seated on it, and a cap seated on the third lead, so the
 * third lead has a child. The root is turned 90° about Z and moved, then the assembly is exported as a STEP tree.
 * - Milestone 2: the reply's tree has the root and its children directly under the assembly and "Lead 3 group" for
 *   the lead with a child; each part's row has its colour, one solid and its box; the base's box is turned; the whole
 *   box and the seating plane are given; colours is "per solid". The boxes in the reply equal a read-back of the file
 *   (the engine's own solid reader) within 0.01 mm. A glb says its tree and units, a flat STEP its flat tree.
 * - Milestone 6: file_inspect on the same file gives the same tree, the turn and move of each instance, each solid's
 *   colour (the part's), and the same whole box and seating plane, and changes nothing on the plate. A file that is
 *   not STEP is refused with the plan's sentence. mesh_import of the coloured STEP, as pieces and as one object, fills
 *   each part's colour from the file; an uncoloured part's file reads "none".
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { bytesToBase64 } from "../src/base64.ts";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("step-frame-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("step-frame-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-step-frame-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";
// Never join a window: the bridge file is one that does not exist.
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window", "tandem-bridge.json");

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail === "" ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const engine = loadEngineWorker(root);
const session = new Session(engine);
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;
type Box = { min: number[]; max: number[] };
type PartRow = { object: string; name: string; colour?: string; colourFrom?: string; solids?: number; bboxMm: Box | null };
type TreeNode = { name: string; children?: TreeNode[] };
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol + 1e-9;
const sameBox = (a: Box | null | undefined, b: Box | null | undefined, tol = 0.01) => !!a && !!b && [0, 1, 2].every((k) => near(a.min[k]!, b.min[k]!, tol) && near(a.max[k]!, b.max[k]!, tol));
const show = (value: unknown) => JSON.stringify(value);

await call("project_create", {});

// --- The switch. Each part stands on z = 0, centred in X and Y, in its own frame.
const base = String((await call("solid_new", { primitive: "box", dx: 8, dy: 4, dz: 3, name: "Base", colour: "#1c1c1e" })).object);
const lead1 = String((await call("solid_new", { primitive: "box", dx: 1, dy: 0.7, dz: 0.2, name: "Lead 1", colour: "#c0c0c0" })).object);
const lead2 = String((await call("solid_new", { primitive: "box", dx: 1, dy: 0.7, dz: 0.2, name: "Lead 2", colour: "#c0c0c0" })).object);
const lead3 = String((await call("solid_new", { primitive: "box", dx: 1, dy: 0.7, dz: 0.2, name: "Lead 3", colour: "#b87333" })).object);
const cap = String((await call("solid_new", { primitive: "cylinder", radius: 0.3, height: 0.5, name: "Cap", colour: "#e03030" })).object);
await call("model_place", { object: lead1, to: base, x: -3, y: 0, z: 0, assembly: "Switch" });
await call("model_place", { object: lead2, to: base, x: 3, y: 0, z: 0 });
await call("model_place", { object: lead3, to: base, x: 0, y: 1.5, z: 0 });
await call("model_place", { object: cap, to: lead3, x: 0, y: 0, z: 0.2 });
// D5: the file's frame is design space; turn the assembly by its root.
const turned = await call("model_place", { object: base, turnZ: 90, x: 1, y: 2, z: 0 });
check("the root turns 90° about Z and moves", turned.ok === true, turned);

const tree = await call("export", { scope: "assembly", format: "step", assembly: "Switch", name: "switch.step" });
const parts = (tree.parts ?? []) as PartRow[];
const byName = new Map(parts.map((row) => [row.name, row]));
console.log(`export reply: ${show({ ...tree, note: undefined })}`);

// --- Milestone 2: the reply.
const wantTree: TreeNode[] = [{ name: "Switch", children: [{ name: "Base" }, { name: "Lead 1" }, { name: "Lead 2" }, { name: "Lead 3 group", children: [{ name: "Lead 3" }, { name: "Cap" }] }] }];
check("the STEP export writes 5 members", tree.ok === true && tree.members === 5 && tree.step === "tree", tree);
check("its tree has the root and its children directly under the assembly, and a group for the lead with a child", show(tree.tree) === show(wantTree), tree.tree);
check("the reply says the file is in mm", tree.units === "mm", tree.units);
check("parts has one row a member, each with its colour, where it came from and one solid", parts.length === 5 && parts.every((row) => row.colourFrom === "part" && row.solids === 1 && !!row.colour), parts);
check("distinctParts counts the products (the leads are three meshes)", typeof tree.distinctParts === "number", tree.distinctParts);
check("the colours are the parts'", show(parts.map((row) => [row.name, row.colour])) === show([["Base", "#1c1c1e"], ["Lead 1", "#c0c0c0"], ["Lead 2", "#c0c0c0"], ["Lead 3", "#b87333"], ["Cap", "#e03030"]]), parts);
check("every solid carries its own colour", tree.colours === "per solid" && tree.uncolouredSolids === undefined && tree.overridingStyles === undefined, tree);
const baseBox = byName.get("Base")?.bboxMm;
check("the base's box is turned: 4 mm along X, 8 mm along Y, moved by (1, 2)", !!baseBox && near(baseBox.max[0]! - baseBox.min[0]!, 4) && near(baseBox.max[1]! - baseBox.min[1]!, 8) && near((baseBox.max[0]! + baseBox.min[0]!) / 2, 1) && near((baseBox.max[1]! + baseBox.min[1]!) / 2, 2), baseBox);
const lead1Box = byName.get("Lead 1")?.bboxMm;
check("a lead at x = -3 on the base now stands at y = -3 from the root's place, turned with it", !!lead1Box && near((lead1Box.min[0]! + lead1Box.max[0]!) / 2, 1) && near((lead1Box.min[1]! + lead1Box.max[1]!) / 2, 2 - 3), lead1Box);
const whole = tree.bboxMm as Box | undefined;
check("the whole box holds every part", !!whole && parts.every((row) => row.bboxMm && [0, 1, 2].every((k) => row.bboxMm!.min[k]! >= whole.min[k]! - 1e-9 && row.bboxMm!.max[k]! <= whole.max[k]! + 1e-9)), whole);
check("the seating plane is z = 0, with the base and the three leads on it, not the cap", tree.minZMm === 0 && show(tree.onMinZ) === show(["Base", "Lead 1", "Lead 2", "Lead 3"]), { minZMm: tree.minZMm, onMinZ: tree.onMinZ });

// The boxes in the reply equal a read-back of the file within 0.01 mm.
const fileB64 = bytesToBase64(new Uint8Array(readFileSync(String(tree.path))));
const readSolids = JSON.parse(await engine.modelTree(JSON.stringify({ call: "stepSolids", dataB64: fileB64 }))) as { solids: { name: string; bounds: number[] }[] };
for (const row of readSolids.solids) {
  const replied = byName.get(row.name)?.bboxMm;
  const read = { min: row.bounds.slice(0, 3), max: row.bounds.slice(3) };
  check(`read back, ${row.name}'s box equals the reply's within 0.01 mm`, sameBox(replied, read), { replied, read });
}
check("the read-back holds five solids", readSolids.solids.length === 5, readSolids.solids.map((row) => row.name));

// --- Milestone 6: file_inspect on the same file.
const before = show(await call("plate_list", { limit: 100 }));
const inspected = await call("file_inspect", { path: String(tree.path) });
console.log(`file_inspect reply: ${show(inspected)}`);
check("file_inspect reads it", inspected.ok === true && inspected.format === "step", inspected);
check("and changes nothing on the plate", show(await call("plate_list", { limit: 100 })) === before);
check("its tree equals the export reply's", show(inspected.tree) === show(tree.tree), { inspected: inspected.tree, exported: tree.tree });
check("its units are mm", inspected.units === "mm", inspected.units);
check("its whole box equals the export reply's", sameBox(inspected.bboxMm as Box, whole), { inspected: inspected.bboxMm, exported: whole });
check("its seating plane equals the export reply's", inspected.minZMm === tree.minZMm && show(inspected.onMinZ) === show(tree.onMinZ), { minZMm: inspected.minZMm, onMinZ: inspected.onMinZ });
type Instance = { name: string; product: string; parent: string; turnDeg: number[]; moveMm: number[]; matrix: number[][]; colour?: string; colourOn?: string };
const instances = new Map(((inspected.instances ?? []) as Instance[]).map((row) => [row.name, row]));
const baseInst = instances.get("Base");
check("the base's instance says its turn and move: 90° about Z at (1, 2, 0)", !!baseInst && show(baseInst.turnDeg) === show([0, 0, 90]) && show(baseInst.moveMm) === show([1, 2, 0]) && baseInst.parent === "Switch", baseInst);
check("its matrix is 4 × 4, the turn then the move", !!baseInst && near(baseInst.matrix[0]![1]!, -1, 1e-9) && near(baseInst.matrix[1]![0]!, 1, 1e-9) && near(baseInst.matrix[0]![3]!, 1, 1e-6) && show(baseInst.matrix[3]) === show([0, 0, 0, 1]), baseInst?.matrix);
check("the cap sits in Lead 3 group", instances.get("Cap")?.parent === "Lead 3 group" && instances.get("Lead 3")?.parent === "Lead 3 group", [...instances.values()].map((row) => [row.name, row.parent]));
type Solid = { name: string; colour?: string; bboxMm: Box };
const inspectedSolids = (inspected.solids ?? []) as Solid[];
check("each solid's colour is its part's, on the solid", inspectedSolids.length === 5 && inspectedSolids.every((row) => row.colour === byName.get(row.name)?.colour) && [...instances.values()].every((row) => row.colourOn === "solid"), inspectedSolids);
check("each solid's box equals the export reply's", inspectedSolids.every((row) => sameBox(row.bboxMm, byName.get(row.name)?.bboxMm)), inspectedSolids);
check("colours is per solid, none uncoloured", inspected.colours === "per solid" && inspected.uncoloured === undefined, inspected.colours);

// A flat STEP: its tree is one product a part, and file_inspect reads the same.
const flat = await call("export", { scope: "assembly", format: "step", assembly: "Switch", step: "flat", name: "switch-flat.step" });
check("a flat STEP's tree is one product a part", show(flat.tree) === show(["Base", "Lead 1", "Lead 2", "Lead 3", "Cap"].map((name) => ({ name }))), flat.tree);
const flatInspected = await call("file_inspect", { path: String(flat.path) });
check("file_inspect reads the flat tree back", show(flatInspected.tree) === show(flat.tree) && flatInspected.colours === "per solid", flatInspected.tree);

// A glb says its node tree (the joints, as written) and its units.
const glb = await call("export", { scope: "assembly", format: "glb", assembly: "Switch", name: "switch.glb" });
check("a glb's reply has its units, tree and boxes", glb.ok === true && glb.units === "m" && show(glb.tree) === show([{ name: "Switch", children: [{ name: "Base", children: [{ name: "Lead 1" }, { name: "Lead 2" }, { name: "Lead 3", children: [{ name: "Cap" }] }] }] }]) && sameBox(glb.bboxMm as Box, whole, 0.02), glb);

// --- An uncoloured part's own STEP reads "none".
const plain = String((await call("solid_new", { primitive: "box", dx: 2, dy: 2, dz: 1, name: "Plain" })).object);
const plainOut = await call("export", { scope: "part", format: "step", object: plain, name: "plain.step" });
check("an uncoloured part's STEP says colours none, with its box in its own frame", plainOut.ok === true && plainOut.colours === "none" && sameBox(plainOut.bboxMm as Box, { min: [-1, -1, 0], max: [1, 1, 1] }), plainOut);
const plainInspected = await call("file_inspect", { path: String(plainOut.path) });
check("file_inspect names it uncoloured", plainInspected.colours === "none" && (plainInspected.uncoloured as string[] | undefined)?.length === 1, plainInspected);

// --- Refused: a file that is not STEP.
const stl = await call("export", { scope: "part", format: "stl", object: plain, name: "plain.stl" });
const refused = await call("file_inspect", { path: String(stl.path) });
check("a file that is not STEP is refused with the plan's sentence", refused.ok === false && refused.reason === "file_inspect reads STEP files for now.", refused);

// --- mesh_import fills colours from a STEP.
const pieces = await call("mesh_import", { path: String(tree.path), pieces: true });
const list = (await call("plate_list", { limit: 100 })).objects as { object: string; name: string; colour?: string }[];
const made = new Set((pieces.objects as string[] | undefined) ?? []);
const importedColours = list.filter((row) => made.has(row.object)).map((row) => [row.name, row.colour]);
check("mesh_import {pieces} gives each piece its solid's colour", importedColours.length === 5 && importedColours.every(([name, colour]) => byName.get(String(name))?.colour === colour), { pieces, importedColours });
// Section 12's first question: an imported STEP keeps the file's coordinates in design space. Each piece's
// assembledMm is its box in the file.
const placedPieces = (list as (typeof list[number] & { assembledMm?: Box })[]).filter((row) => made.has(row.object));
check("imported pieces stand in design space where the file put them (assembledMm = the file's boxes)", placedPieces.length === 5 && placedPieces.every((row) => sameBox(row.assembledMm, byName.get(row.name)?.bboxMm)), placedPieces.map((row) => [row.name, row.assembledMm]));
const one =await call("export", { scope: "part", format: "step", object: base, name: "base-only.step" });
const imported = await call("mesh_import", { path: String(one.path) });
const importedRow = ((await call("plate_list", { limit: 100 })).objects as { object: string; colour?: string }[]).find((row) => row.object === imported.object);
check("mesh_import of a one-colour STEP gives the part its colour", imported.ok === true && imported.colour === "#1c1c1e" && importedRow?.colour === "#1c1c1e", { imported, importedRow });
const whole1 = await call("mesh_import", { path: String(tree.path) });
check("mesh_import of a many-colour STEP as one object takes the colour of the most volume (the base)", whole1.ok === true && whole1.colour === "#1c1c1e", whole1);
const plainImported = await call("mesh_import", { path: String(plainOut.path) });
check("an uncoloured STEP imports with no colour", plainImported.ok === true && plainImported.colour === undefined, plainImported);
// A file standing above z = 0, imported as one object: the plate lays it on the bed, design space keeps its height.
await call("model_place", { object: base, z: 5 });
const lifted = await call("export", { scope: "assembly", format: "step", assembly: "Switch", step: "flat", name: "lifted.step" });
const liftedImport = await call("mesh_import", { path: String(lifted.path) });
const liftedRow = ((await call("plate_list", { limit: 100 })).objects as { object: string; bboxMm: Box; assembledMm?: Box }[]).find((row) => row.object === liftedImport.object);
check("a file lifted to z = 5 imports on the bed, and its assembledMm is the file's box", lifted.minZMm === 5 && !!liftedRow && near(liftedRow.bboxMm.min[2]!, 0) && sameBox(liftedRow.assembledMm, lifted.bboxMm as Box), { file: lifted.bboxMm, row: liftedRow });

if (failed) {
  console.error(`step-frame-occt: ${failed} failed`);
  process.exit(1);
}
console.log("step-frame-occt: ok");
process.exit(0);
