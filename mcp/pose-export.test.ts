/**
 * Pose export (docs/plan-pose-export.md, E1/E2/E3) through the MCP server against real Open CASCADE:
 * - model_export_step {assembly: true} (AP242 tree) and {assembly: true, flat: true}
 * - pose_export for every format: step (tree & flat), glb (static + animated), 3mf, stl (one & each), obj + mtl, pose
 * - Verifies shared parts (two instances of one part -> 3 distinct parts for 4 members), bounds, triangle counts,
 *   XCAF readback, and frame export (frame: {animation, t}) leaving the assembly unchanged.
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when unset.
 */
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { findLust } from "./recipe.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((p) => existsSync(p)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("pose-export: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("pose-export: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-pose-export-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-mcp-pose-export-plugins-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "25";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(name);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

type Box = { min: number[]; max: number[] };
type Row = { object: string; name: string; bboxMm: Box; assembledMm?: Box; assembly?: string };
const session = new Session(loadEngineWorker(root));
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;
const plate = async () => ((await call("plate_list", { limit: 100 })).objects as Row[]);
const unionBoxes = (boxes: Box[]): Box => ({
  min: [0, 1, 2].map((i) => Math.min(...boxes.map((b) => b.min[i]!))),
  max: [0, 1, 2].map((i) => Math.max(...boxes.map((b) => b.max[i]!))),
});
const sameBox = (a: Box | undefined, b: Box | undefined, tol = 0.05) =>
  !!a && !!b && [...a.min, ...a.max].every((v, i) => Math.abs(v - [...b.min, ...b.max][i]!) <= tol);
const show = (value: unknown) => JSON.stringify(value);

function parseBinaryStlBounds(bytes: Uint8Array): { triangles: number; box: Box } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangles = view.getUint32(80, true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < triangles; t++) {
    const base = 84 + t * 50 + 12;
    for (let v = 0; v < 3; v++) {
      for (let a = 0; a < 3; a++) {
        const val = view.getFloat32(base + v * 12 + a * 4, true);
        if (val < min[a]!) min[a] = val;
        if (val > max[a]!) max[a] = val;
      }
    }
  }
  return { triangles, box: { min, max } };
}

function parseObjStats(text: string): { groups: string[]; triangles: number; box: Box } {
  const groups: string[] = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let triangles = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("g ")) groups.push(line.slice(2).trim());
    else if (line.startsWith("v ")) {
      const nums = line.slice(2).trim().split(/\s+/).map(Number);
      for (let a = 0; a < 3; a++) {
        if (nums[a]! < min[a]!) min[a] = nums[a]!;
        if (nums[a]! > max[a]!) max[a] = nums[a]!;
      }
    } else if (line.startsWith("f ")) triangles += 1;
  }
  return { groups, triangles, box: { min, max } };
}

await call("project_create", {});
const base = String((await call("solid_new", { primitive: "box", dx: 40, dy: 20, dz: 10 })).object);
const arm = String((await call("solid_new", { primitive: "box", dx: 30, dy: 8, dz: 6 })).object);
const clip = String((await call("solid_new", { primitive: "cylinder", radius: 4, height: 8 })).object);
session.find(base)!.name = "Base";
session.find(arm)!.name = "Arm";
session.find(clip)!.name = "Clip";

await call("model_place", { object: arm, to: base, x: 40, y: 6, z: 2, assembly: "Robot Arm" });
await call("model_place", { object: arm, joint: { kind: "hinge", pivot: [0, 4, 3], axis: [0, 0, 1], min: -90, max: 90 } });
await call("model_place", { object: clip, to: arm, x: 26, y: 4, z: 6 });
const dup = await call("object_duplicate", { object: clip });
const clip2 = String((dup.objects as string[])[0]);
session.find(clip2)!.name = "Clip 2";
await call("model_place", { object: clip2, x: 14, y: 4, z: 6 });
await call("model_place", { object: arm, angle: 30 });

const before = await plate();
const expectedBox = unionBoxes(before.map((r) => r.assembledMm!));
const bedBefore = before.map((r) => r.bboxMm);

// 1. STEP AP242 assembly tree via pose_export (4 members, 3 distinct parts)
const stepTree = await call("pose_export", { assembly: "Robot Arm", format: "step" });
check("pose_export step writes AP242 assembly with 4 members and 3 distinct parts", stepTree.ok === true && stepTree.members === 4 && stepTree.distinctParts === 3 && stepTree.step === "tree" && String(stepTree.path).endsWith("robot-arm-pose.step"), show(stepTree));
const stepText = readFileSync(String(stepTree.path), "utf8");
const schemaMatch = /FILE_SCHEMA\s*\([^;]*\)/.exec(stepText);
check("STEP tree FILE_SCHEMA header is AP242", !!schemaMatch && schemaMatch[0].includes("AP242_MANAGED_MODEL_BASED_3D_ENGINEERING"), schemaMatch?.[0] ?? stepText.slice(0, 400));

// 2. STEP flat option via pose_export and model_export_step
const stepFlat = await call("pose_export", { assembly: "Robot Arm", format: "step", step: "flat", path: "flat.step" });
check("pose_export step flat succeeds", stepFlat.ok === true && stepFlat.step === "flat" && stepFlat.members === 4, show(stepFlat));
const modStepFlat = await call("model_export_step", { object: base, name: "model-flat.step", assembly: true, flat: true });
check("model_export_step {assembly:true, flat:true} succeeds", modStepFlat.ok === true && modStepFlat.step === "flat" && modStepFlat.solids === 4, show(modStepFlat));

// 3. GLB
const glbRes = await call("pose_export", { assembly: "Robot Arm", format: "glb" });
check("pose_export glb writes 4 members and 3 distinct parts", glbRes.ok === true && glbRes.members === 4 && glbRes.distinctParts === 3 && String(glbRes.path).endsWith("robot-arm-pose.glb"), show(glbRes));
const glbBytes = readFileSync(String(glbRes.path));
const gltfJson = JSON.parse(glbBytes.subarray(20, 20 + glbBytes.readUInt32LE(12)).toString("utf8"));
check("GLB has root mm->m Y-up node plus 4 member nodes", gltfJson.nodes.length === 5 && gltfJson.nodes[0].scale[0] === 0.001, show(gltfJson.nodes));

// 4. 3MF assembly
const tmfRes = await call("pose_export", { assembly: "Robot Arm", format: "3mf" });
check("pose_export 3mf writes 4 members and 3 distinct parts", tmfRes.ok === true && tmfRes.members === 4 && tmfRes.distinctParts === 3 && String(tmfRes.path).endsWith("robot-arm-pose.3mf"), show(tmfRes));
const tmfFiles = unzipSync(readFileSync(String(tmfRes.path)));
const tmfModel = new TextDecoder().decode(tmfFiles["3D/3dmodel.model"]!);
const itemCount = (tmfModel.match(/<item\b/g) ?? []).length;
check("3MF has 4 build items and basematerials", itemCount === 4 && tmfModel.includes("<basematerials"), show({ itemCount }));

// 5. STL one & each
const stlOne = await call("pose_export", { assembly: "Robot Arm", format: "stl" });
check("pose_export stl (one) succeeds", stlOne.ok === true && stlOne.members === 4 && Number(stlOne.triangles) > 0 && String(stlOne.path).endsWith("robot-arm-pose.stl"), show(stlOne));
const stlStats = parseBinaryStlBounds(readFileSync(String(stlOne.path)));
check("STL triangle count and posed bounds match assembly", stlStats.triangles === stlOne.triangles && sameBox(stlStats.box, expectedBox), show({ stlStats, expectedBox }));

const stlEach = await call("pose_export", { assembly: "Robot Arm", format: "stl", stl: "each" });
check("pose_export stl (each) writes ZIP of 4 STLs", stlEach.ok === true && String(stlEach.path).endsWith("robot-arm-pose.zip"), show(stlEach));
const stlZip = unzipSync(readFileSync(String(stlEach.path)));
check("STL ZIP contains 4 .stl files", Object.keys(stlZip).filter((k) => k.endsWith(".stl")).length === 4, show(Object.keys(stlZip)));

// 6. OBJ + MTL
const objRes = await call("pose_export", { assembly: "Robot Arm", format: "obj" });
check("pose_export obj writes .obj and sibling .mtl", objRes.ok === true && existsSync(String(objRes.path)) && existsSync(String(objRes.mtlPath)), show(objRes));
const objStats = parseObjStats(readFileSync(String(objRes.path), "utf8"));
check("OBJ has 4 member groups and matching posed bounds", objStats.groups.length === 4 && objStats.triangles === objRes.triangles && sameBox(objStats.box, expectedBox), show({ objStats, expectedBox }));

// 7. Pose sheet JSON
const poseRes = await call("pose_export", { assembly: "Robot Arm", format: "pose" });
check("pose_export pose writes JSON pose sheet", poseRes.ok === true && String(poseRes.path).endsWith("robot-arm-pose.json"), show(poseRes));
const sheet = JSON.parse(readFileSync(String(poseRes.path), "utf8"));
const armRow = sheet.members.find((m: { name: string }) => m.name === "Arm");
check("Pose sheet records 4 members and Arm hinge at 30 deg", sheet.format === "lime-pose" && sheet.members.length === 4 && Math.abs(armRow.joint.value - 30) < 1e-6, show(sheet));

// 8. Frame export & animated GLB (when lust is available; LIME_RECIPE_REQUIRED=1 makes a missing lust a failure)
if (!findLust() && process.env.LIME_RECIPE_REQUIRED === "1") {
  console.error("pose-export: lust is required here (LIME_LUST)");
  process.exit(1);
}
if (findLust()) {
  const animSrc = `use lime_recipe::{anim::*, Session};
fn main() {
  let mut s = Session::start();
  let mut a = Animation::new(4);
  a.key(0.0, Pose::rest());
  a.key(1.0, Pose::new().set("Arm", 75.0));
  s.animate(&a).unwrap();
}`;
  const animRun = await call("pose_animate", { object: base, name: "swing", source: animSrc, longEdge: 64, out: { gif: "swing.gif" } });
  check("pose_animate keeps swing animation", animRun.ok === true, show(animRun));

  const framePose = await call("pose_export", { assembly: "Robot Arm", format: "pose", frame: { animation: "swing", t: 1.0 } });
  check("pose_export at frame t=1.0 succeeds with frame filename", framePose.ok === true && framePose.frame === 5 && String(framePose.path).endsWith("robot-arm-frame-5.json"), show(framePose));
  const frameSheet = JSON.parse(readFileSync(String(framePose.path), "utf8"));
  const frameArm = frameSheet.members.find((m: { name: string }) => m.name === "Arm");
  check("Frame pose sheet has Arm at 75 deg (different from rest 30 deg)", Math.abs(frameArm.joint.value - 75) < 1e-4, show(frameArm));

  const animGlb = await call("pose_export", { assembly: "Robot Arm", format: "glb", animation: "swing", path: "swing.glb" });
  check("pose_export glb with animation embeds animation", animGlb.ok === true && (animGlb.animation as { frames?: number })?.frames === 5, show(animGlb));
  const animGlbBytes = readFileSync(String(animGlb.path));
  const animGltf = JSON.parse(animGlbBytes.subarray(20, 20 + animGlbBytes.readUInt32LE(12)).toString("utf8"));
  check("Animated GLB carries 1 animation with moving channels", animGltf.animations?.length === 1 && animGltf.animations[0].channels.length >= 1, show(animGltf.animations));

  // Verify the live assembly is completely unchanged after frame export!
  const afterSheet = await call("pose_export", { assembly: "Robot Arm", format: "pose", path: "after.json" });
  const afterArm = JSON.parse(readFileSync(String(afterSheet.path), "utf8")).members.find((m: { name: string }) => m.name === "Arm");
  check("Assembly stays at 30 deg after exporting frame at 75 deg", Math.abs(afterArm.joint.value - 30) < 1e-6, show(afterArm));
} else {
  console.log("pose-export frame/animation check: skipped (LIME_LUST unset)");
}

check("Print layout did not move", show((await plate()).map((r) => r.bboxMm)) === show(bedBefore));

// 9. Mirrored member pose is refused across formats (consistent with STEP).
{
  const clipObj = session.find(clip)!;
  const savedPose = structuredClone(clipObj.modelPose);
  clipObj.modelPose = { m: [-1, 0, 0, 0, 1, 0, 0, 0, 1], t: [...savedPose.t] };
  const mirroredGlb = await call("pose_export", { assembly: "Robot Arm", format: "glb", path: "mirrored.glb" });
  const mirrored3mf = await call("pose_export", { assembly: "Robot Arm", format: "3mf", path: "mirrored.3mf" });
  clipObj.modelPose = savedPose;
  check("mirrored member pose is refused for glb", mirroredGlb.ok === false && String(mirroredGlb.reason ?? "").includes("no shear or mirror"), show(mirroredGlb));
  check("mirrored member pose is refused for 3mf", mirrored3mf.ok === false && String(mirrored3mf.reason ?? "").includes("no shear or mirror"), show(mirrored3mf));
}

// 10. Seated springs (docs/plan-spring.md S5, milestone 5). An assembly export writes each spring at the length its
// seats give it, built per length in the kernel: STEP at "now" and at two animation frames, the mesh formats from the
// kernel mesh of that build. A part export and the print layout keep the print length while the pose is compressed.
{
  const sSession = new Session(loadEngineWorker(root));
  const sCall = async (name: string, args: unknown = {}) => (await sSession.call(name, args)) as Record<string, unknown>;
  const tall = (box: Box | undefined) => (box ? box.max[2]! - box.min[2]! : NaN);
  const reimport = async (path: string) => {
    const fresh = new Session(loadEngineWorker(root));
    const added = (await fresh.call("mesh_import", { path, ...(/.step$/i.test(path) ? { pieces: true } : {}) })) as Record<string, unknown>;
    const rows = ((await fresh.call("plate_list", { limit: 20 })) as { objects: Row[] }).objects;
    return { added, rows };
  };
  const springRow = (rows: Row[], name: string) => rows.find((r) => r.name.includes(name));
  await sCall("project_create", {});
  const sBlock = String((await sCall("solid_new", { primitive: "box", name: "Block", dx: 50, dy: 30, dz: 10 })).object);
  const sRet = String((await sCall("solid_new", { primitive: "box", name: "Retainer", dx: 50, dy: 30, dz: 4 })).object);
  await sCall("model_place", { object: sRet, to: sBlock, x: 0, y: 0, z: 29, assembly: "SpringRig" });
  await sCall("model_place", { object: sRet, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 30 } });
  const sp1 = String((await sCall("solid_new", { primitive: "part", partKind: "spring", name: "Spring A", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 })).object);
  const sp2 = String((await sCall("solid_new", { primitive: "part", partKind: "spring", name: "Spring B", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 })).object);
  const seatA = await sCall("model_place", { object: sp1, spring: { from: "Block", fromAt: [0, 0, 10], to: "Retainer", toAt: [0, 0, 2] } });
  const seatB = await sCall("model_place", { object: sp2, spring: { from: "Block", fromAt: [20, 0, 15], to: "Retainer", toAt: [20, 0, 2] } });
  check("springs seat at 21 and 16 mm", (seatA.spring as { length?: number })?.length === 21 && (seatB.spring as { length?: number })?.length === 16, show([seatA, seatB]));

  const partStep = await sCall("export", { scope: "part", format: "step", object: sp1, name: "spring-a-print.step" });
  check("single-part STEP of a seated spring succeeds", partStep.ok === true, show(partStep));
  const partBack = await reimport(String(partStep.path));
  check("single-part STEP stays at its 24 mm print length", partBack.added.ok === true && Math.abs(tall(partBack.rows[0]?.bboxMm) - 24) < 0.05, show(partBack.rows[0]?.bboxMm));

  const asmStep = await sCall("pose_export", { assembly: "SpringRig", format: "step", path: "spring-rig.step" });
  check("assembly STEP with two spring lengths has 4 distinct parts (Block, Retainer, 21 mm, 16 mm)", asmStep.ok === true && asmStep.distinctParts === 4, show(asmStep));
  const asmBack = await reimport(String(asmStep.path));
  check("re-imported assembly STEP: Spring A is 21 mm tall", asmBack.added.ok === true && Math.abs(tall(springRow(asmBack.rows, "Spring A")?.bboxMm) - 21) < 0.05, show(asmBack.rows));
  check("re-imported assembly STEP: Spring B is 16 mm tall", Math.abs(tall(springRow(asmBack.rows, "Spring B")?.bboxMm) - 16) < 0.05, show(asmBack.rows));

  // The mesh formats use the kernel mesh of that build (plan section 5): one STL per member, each spring at its length.
  const asmStl = await sCall("pose_export", { assembly: "SpringRig", format: "stl", stl: "each", path: "spring-rig.zip" });
  const stlFiles = asmStl.ok === true ? unzipSync(readFileSync(String(asmStl.path))) : {};
  const stlTall = (name: string) => { const file = Object.keys(stlFiles).find((k) => k.includes(name)); return file ? tall(parseBinaryStlBounds(stlFiles[file]!).box) : NaN; };
  check("assembly STL: Spring A 21 mm and Spring B 16 mm tall, from the kernel mesh", Math.abs(stlTall("Spring A") - 21) < 0.05 && Math.abs(stlTall("Spring B") - 16) < 0.05, show({ files: Object.keys(stlFiles), a: stlTall("Spring A"), b: stlTall("Spring B"), reply: asmStl }));
  // The kernel mesh of each spring's build stands where its pose puts it (M5 review, item 1): its base on its from seat
  // (Spring A on the Block's top at the Block's centre, Spring B 20 mm along X on a seat 5 mm higher), not at the origin.
  const stlBox = (name: string) => { const file = Object.keys(stlFiles).find((k) => k.includes(name)); return file ? parseBinaryStlBounds(stlFiles[file]!).box : undefined; };
  const placedOn = (spring: Box | undefined, block: Box | undefined, dx: number, dz: number) => !!spring && !!block
    && Math.abs(spring.min[2]! - (block.max[2]! + dz)) < 0.05
    && Math.abs((spring.min[0]! + spring.max[0]!) / 2 - ((block.min[0]! + block.max[0]!) / 2 + dx)) < 0.05
    && Math.abs((spring.min[1]! + spring.max[1]!) / 2 - (block.min[1]! + block.max[1]!) / 2) < 0.05;
  check("assembly STL: each spring's kernel mesh stands on its from seat at the pose", placedOn(stlBox("Spring A"), stlBox("Block"), 0, 0) && placedOn(stlBox("Spring B"), stlBox("Block"), 20, 5), show({ a: stlBox("Spring A"), b: stlBox("Spring B"), block: stlBox("Block") }));

  // The print layout keeps the free length while the pose compresses the springs (decision S5, owner's answer 3(a)).
  // New springs start as Don't print (docs/plan-dont-print.md, D4), so the layout leaves them out until they are switched on.
  const without = await sCall("export", { scope: "plate-print", format: "3mf", name: "spring-print-layout-off.3mf" });
  check("the print layout leaves new springs out, and names them", without.ok === true && Array.isArray(without.notPrinted) && without.notPrinted.length === 2, show(without));
  for (const object of [sp1, sp2]) await sCall("object_place", { object, dontPrint: false });
  const print3mf = await sCall("export", { scope: "plate-print", format: "3mf", name: "spring-print-layout.3mf" });
  check("print-layout 3MF of a compressed assembly succeeds", print3mf.ok === true, show(print3mf));
  // Read back: one 3MF object per plate part, in plate order (Block, Retainer, Spring A, Spring B), each mesh's height.
  const printModel = print3mf.ok === true ? new TextDecoder().decode(unzipSync(readFileSync(String(print3mf.path)))["3D/3dmodel.model"]!) : "";
  const objectHeights = [...printModel.matchAll(/<object\b[^>]*>([\s\S]*?)<\/object>/g)].map((match) => {
    const zs = [...match[1]!.matchAll(/<vertex\b[^>]*\bz="([^"]+)"/g)].map((v) => Number(v[1]));
    return zs.length ? Math.max(...zs) - Math.min(...zs) : NaN;
  });
  check(
    "re-read print-layout 3MF: both springs at their 24 mm free length while the pose holds them at 21 and 16 mm",
    objectHeights.length === 4 && Math.abs(objectHeights[0]! - 10) < 0.05 && Math.abs(objectHeights[1]! - 4) < 0.05 && Math.abs(objectHeights[2]! - 24) < 0.05 && Math.abs(objectHeights[3]! - 24) < 0.05,
    show(objectHeights),
  );
  const printBack = await reimport(String(print3mf.path));
  check("print-layout 3MF imports again, 24 mm tall at most", printBack.added.ok === true && printBack.rows.every((r) => tall(r.bboxMm) < 24 + 0.05), show(printBack.rows.map((r) => ({ name: r.name, tall: tall(r.bboxMm) }))));

  // STEP at two animation frames: the Retainer slides 5 mm down, so each spring is 5 mm shorter in the second.
  if (findLust()) {
    const press = `use lime_recipe::{anim::*, Session};
fn main() {
  let mut s = Session::start();
  let mut a = Animation::new(4);
  a.key(0.0, Pose::new().set("Retainer", Aim::Travel(0.0)));
  a.key(1.0, Pose::new().set("Retainer", Aim::Travel(5.0)));
  s.animate(&a).unwrap();
}`;
    const pressed = await sCall("pose_animate", { object: sBlock, name: "press", source: press, longEdge: 64, out: { gif: "press.gif" }, reply: "summary" });
    check("pose_animate keeps the press animation", pressed.ok === true, show(pressed));
    const first = await sCall("pose_export", { assembly: "SpringRig", format: "step", frame: { animation: "press", t: 0 }, path: "press-frame-1.step" });
    const last = await sCall("pose_export", { assembly: "SpringRig", format: "step", frame: { animation: "press", t: 1 }, path: "press-frame-5.step" });
    check("STEP at frames 1 and 5 succeed", first.ok === true && first.frame === 1 && last.ok === true && last.frame === 5, show([first, last]));
    const firstBack = await reimport(String(first.path));
    const lastBack = await reimport(String(last.path));
    const a1 = tall(springRow(firstBack.rows, "Spring A")?.bboxMm);
    const a5 = tall(springRow(lastBack.rows, "Spring A")?.bboxMm);
    const b5 = tall(springRow(lastBack.rows, "Spring B")?.bboxMm);
    check("STEP at two frames has two spring heights: Spring A 21 mm, then 16 mm", Math.abs(a1 - 21) < 0.05 && Math.abs(a5 - 16) < 0.05, show({ a1, a5, first: firstBack.rows, last: lastBack.rows }));
    check("Spring B at frame 5 is 11 mm", Math.abs(b5 - 11) < 0.05, show({ b5 }));
    const frameSheet = await sCall("pose_export", { assembly: "SpringRig", format: "pose", frame: { animation: "press", t: 1 }, path: "press-frame-5.json" });
    const frameRows = JSON.parse(readFileSync(String(frameSheet.path), "utf8")).springs as { name: string; lengthMm: number; forceN: number }[];
    check("frame pose sheet records each spring's length and force there", frameRows.some((r) => r.name === "Spring A" && r.lengthMm === 16 && r.forceN === 82.2) && frameRows.some((r) => r.name === "Spring B" && r.lengthMm === 11), show(frameRows));
    const heldGlb = await sCall("pose_export", { assembly: "SpringRig", format: "glb", animation: "press", path: "press.glb" });
    check("animated glTF says each spring holds its now length", heldGlb.ok === true && String(heldGlb.note).includes('Seated springs hold their "now" length in every frame (Spring A 21.00 mm, Spring B 16.00 mm)'), show(heldGlb));
  } else if (process.env.LIME_RECIPE_REQUIRED === "1") {
    check("STEP at two animation frames: lust is required here (LIME_RECIPE_REQUIRED=1)", false);
  } else {
    console.log("pose-export spring frames: skipped (LIME_LUST unset)");
  }

  // A blocked spring on the real kernel (M5 review, item 1): a parameter moves the Retainer down until Spring A's seats
  // stand 6 mm apart, under its 9.00 mm stop. The export writes it at its stop, with the line, in STEP and in a mesh.
  check("a seat parameter", (await sCall("model_params", { set: { seat: 29 } })).ok === true);
  check("the Retainer placed by it", (await sCall("model_place", { object: sRet, to: sBlock, x: 0, y: 0, z: "seat" })).ok === true);
  const closing = await sCall("model_params", { set: { seat: 14 } });
  check("a seat parameter that closes the springs is taken, and reported", closing.ok === true, show(closing));
  const blockedLine = "Spring A is solid at 9.00 mm: its seats stand 6.00 mm apart here, so it is exported at 9.00 mm and runs 3.00 mm into its seats.";
  const blockedStep = await sCall("pose_export", { assembly: "SpringRig", format: "step", path: "spring-rig-blocked.step" });
  check("blocked spring STEP: written, with the blocked line", blockedStep.ok === true && String(blockedStep.note).includes(blockedLine), show(blockedStep));
  const blockedBack = await reimport(String(blockedStep.path));
  check("blocked spring STEP re-imports with Spring A at its 9.00 mm stop", blockedBack.added.ok === true && Math.abs(tall(springRow(blockedBack.rows, "Spring A")?.bboxMm) - 9) < 0.05, show(blockedBack.rows));
  const blockedStl = await sCall("pose_export", { assembly: "SpringRig", format: "stl", stl: "each", path: "spring-rig-blocked.zip" });
  const blockedFiles = blockedStl.ok === true ? unzipSync(readFileSync(String(blockedStl.path))) : {};
  const blockedBox = (name: string) => { const file = Object.keys(blockedFiles).find((k) => k.includes(name)); return file ? parseBinaryStlBounds(blockedFiles[file]!).box : undefined; };
  const aBlocked = blockedBox("Spring A");
  const blockBlocked = blockedBox("Block");
  check(
    "blocked spring STL: the kernel mesh at its stop, on its from seat, with the line",
    String(blockedStl.note).includes(blockedLine) && Math.abs(tall(aBlocked) - 9) < 0.05 && !!aBlocked && !!blockBlocked && Math.abs(aBlocked.min[2]! - blockBlocked.max[2]!) < 0.05,
    show({ a: aBlocked, block: blockBlocked, note: blockedStl.note }),
  );
}

// Two parts of one shape at two heights in their own frames (found 2026-12-25): each is written where it is, by the file's
// own numbers and not the reply's, which measured the model and was right all along.
{
  await call("project_create", {});
  const floor = String((await call("solid_new", { primitive: "box", dx: 40, dy: 40, dz: 2, name: "Floor" })).object);
  for (const [name, z] of [["Low", 10], ["High", 30]] as const) {
    const made = await call("solid_new", { name, feature: { kind: "extrude", op: "fuse", profile: [[0, 0], [10, 0], [10, 5], [0, 5]], depth: 4, origin: [0, 0, z] } });
    check(`${name} is made at its height`, made.ok === true, show(made));
    await call("model_place", { object: made.object, to: floor, x: 0, y: 0, z: 0, assembly: "Storeys" });
  }
  for (const step of ["tree", "flat"]) {
    const out = await call("pose_export", { assembly: "Storeys", format: "step", step, path: `storeys-${step}.step` });
    const zs = out.ok === true ? new Set([...readFileSync(String(out.path), "utf8").matchAll(/CARTESIAN_POINT\s*\(\s*'[^']*'\s*,\s*\(([^)]*)\)/g)].map((row) => Math.round(Number(row[1]!.split(",")[2]) * 100) / 100)) : new Set<number>();
    check(`STEP ${step}: the upper of two like parts is at its own height`, [10, 14, 30, 34].every((z) => zs.has(z)), show([...zs]));
  }
  const upper = await call("pose_export", { assembly: "Storeys", format: "stl", stl: "each", path: "storeys.zip" });
  const files = upper.ok === true ? unzipSync(readFileSync(String(upper.path))) : {};
  const high = Object.keys(files).find((name) => name.includes("High"));
  const box = high ? parseBinaryStlBounds(files[high]!).box : undefined;
  check("STL: and so it is in a mesh", !!box && Math.abs(box.min[2]! - 30) < 0.01 && Math.abs(box.max[2]! - 34) < 0.01, show(box));
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("pose-export mcp: ok");
process.exit(0);
