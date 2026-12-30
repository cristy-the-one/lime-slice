/**
 * The README's media that start over MCP, made with the real engine (docs/readme-media.md):
 *   - artifacts/readme-media/gear-train.lime: three spur gears at mesh, uncoupled, for tools/readme-media/pose.media.ts;
 *   - artifacts/readme-media/materials.lime: ten parts of ten materials, for tools/readme-media/pose.media.ts;
 *   - artifacts/readme-media/lettering.lime: a cylinder with text wrapped round it, for model.media.ts;
 *   - docs/screenshots/clip-escapement.gif: a Graham escapement run in time by motion_run, drawn by the server;
 *   - docs/screenshots/clip-valve-spring.gif: a valve spring seated between a block and a retainer, the valve keyed open
 *     and shut by pose_animate (it needs lust: LIME_LUST), the spring drawn at each frame's length.
 * Run from the repository root:
 *   node --experimental-strip-types --no-warnings tools/readme-media/mcp-media.ts
 * with LIME_MCP_ENGINE (the release lime_mcp_engine library) and LIME_OCCT_BRIDGE set. The plugin library is an empty
 * folder of its own, so nothing from a personal library ends up in a picture. LIME_MEDIA_ONLY names the parts to make,
 * comma separated (gear-train, materials, lettering, escapement, valve-spring); unset makes them all.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(root, "artifacts", "readme-media");
const shots = process.env.LIME_MEDIA_OUT ?? join(root, "docs", "screenshots");
mkdirSync(artifacts, { recursive: true });
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-readme-ws-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-readme-plugins-"));

const { loadEngineWorker } = await import("../../mcp/engine.ts");
const { Session } = await import("../../mcp/session.ts");
const session = new Session(loadEngineWorker(root));
const call = async (name: string, input: Record<string, unknown> = {}) => {
  const reply = (await session.call(name, input)) as Record<string, unknown>;
  if (reply.ok !== true) throw new Error(`${name}: ${JSON.stringify(reply).slice(0, 600)}`);
  return reply;
};
const only = process.env.LIME_MEDIA_ONLY?.split(",").map((name) => name.trim());
const wanted = (name: string) => !only || only.includes(name);
const wait = async (reply: Record<string, unknown>) => {
  let r = reply;
  while (r.status === "running") r = await call("slice_wait", { job: r.job, timeoutS: 60 });
  return r;
};

// Three gears at mesh, as a person leaves them after making them in Model and placing them where the gear card says
// they mesh: no hinge, no assembly. Couple gears in Pose does the rest (pose.media.ts).
if (wanted("gear-train")) {
  const pinion = String((await call("solid_new", { gear: { teeth: 12, module: 2, thickness: 6, bore: 5 }, name: "Pinion" })).object);
  const wheel = String((await call("solid_new", { gear: { teeth: 24, module: 2, thickness: 6, bore: 5, phaseDeg: 172.5 }, name: "Wheel" })).object);
  const idler = String((await call("solid_new", { gear: { teeth: 18, module: 2, thickness: 6, bore: 5, phaseDeg: 180 }, name: "Idler" })).object);
  for (const [object, x] of [[wheel, 36], [idler, 78]] as const) await call("model_place", { object, x, y: 0, z: 0 });
  const saved = await call("project_save", { name: "gear-train.lime" });
  copyFileSync(String(saved.path), join(artifacts, "gear-train.lime"));
  console.log(JSON.stringify({ gearTrain: { pinion, wheel, idler } }));
  await call("object_remove", { objects: [pinion, wheel, idler] });
}

// Ten parts, each of another material, for the Material card and the designer (pose.media.ts).
if (wanted("materials")) {
  const made: string[] = [];
  for (const [i, material] of ["copper", "gold", "walnut", "marble", "frosted glass", "porcelain", "oak", "granite", "chrome", "leather"].entries()) {
    const block = material === "walnut" || material === "oak";
    const object = String((await call("solid_new", { ...(block ? { primitive: "box", dx: 20, dy: 20, dz: 20 } : { primitive: "sphere", radius: 11 }), name: material[0]!.toUpperCase() + material.slice(1) })).object);
    await call("model_place", { object, x: (i % 5) * 28, y: Math.floor(i / 5) * 30, z: 0 });
    await call("object_place", { object, material });
    made.push(object);
  }
  const saved = await call("project_save", { name: "materials.lime" });
  copyFileSync(String(saved.path), join(artifacts, "materials.lime"));
  await call("object_remove", { objects: made });
}

// Lettering on a curved face: a 44 mm drum with raised Inter letters wrapped round it.
if (wanted("lettering")) {
  const drum = String((await call("solid_new", { primitive: "cylinder", radius: 22, height: 30, name: "Drum" })).object);
  const found = await call("faces_find", { object: drum, kind: "cylinder" });
  const face = (found.faces as { index: number }[])[0]!.index;
  await call("model_apply", { object: drum, op: { kind: "text", faceIndex: face, text: "Lime Slice", font: "sans", style: "bold", height: 7, depth: 1.2, point: [15.556, -15.556, 15] }, commit: true });
  const saved = await call("project_save", { name: "lettering.lime" });
  copyFileSync(String(saved.path), join(artifacts, "lettering.lime"));
  console.log(JSON.stringify({ lettering: drum }));
  await call("object_remove", { objects: [drum] });
}

// A Graham escapement from horology's outlines (30 teeth, tip 22.5, root 17.5, lean 12, span 7.5): the wheel on a hinge
// about +Y, the anchor on a hinge above it, a rod and a bob on the anchor. motion_run drives the wheel with a small
// torque, gives the pendulum a push and draws the run.
if (wanted("escapement")) {
  const { clockMeshes } = await import("../../src/escapement-parts.ts");
  const { escapeWheel, graham, restPose } = await import("../../src/graham.ts");
  const { box } = await import("../../src/box-mesh.ts");
  const g = graham(escapeWheel(30, 22.5, 17.5, 12), 7.5);
  const meshes = clockMeshes(g, (restPose(g) as [number, number])[0] - 0.3);
  if ("reason" in meshes) throw new Error(meshes.reason);
  const d = meshes.pivotDistance;
  const part = async (name: string, positions: Float32Array) => {
    const n = positions.length / 9, bytes = Buffer.alloc(84 + 50 * n);
    bytes.writeUInt32LE(n, 80);
    for (let i = 0; i < n; i += 1) for (let k = 0; k < 9; k += 1) bytes.writeFloatLE(positions[i * 9 + k]!, 84 + 50 * i + 12 + 4 * k);
    const path = join(process.env.LIME_MCP_WORKSPACE!, `${name}.stl`);
    writeFileSync(path, bytes);
    return String((await call("mesh_import", { path })).object);
  };
  const frame = await part("Frame", box(64, 4, 64, [0, -10, d / 2]));
  const wheel = await part("Escape wheel", meshes.wheel);
  const anchor = await part("Anchor", meshes.anchor);
  const rod = await part("Rod", box(3, 3, 140, [0, 12, d - 70]));
  const bob = await part("Bob", box(30, 6, 30, [0, 12, d - 140]));
  for (const id of [wheel, anchor]) await call("model_place", { object: id, to: frame });
  for (const id of [rod, bob]) await call("model_place", { object: id, to: anchor });
  await call("model_place", { object: wheel, joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0] } });
  await call("model_place", { object: anchor, joint: { kind: "hinge", pivot: [0, 0, d], axis: [0, 1, 0] } });
  const escapement = { wheel, anchor, teeth: 30, tip: 22.5, root: 17.5, lean: 12, span: 7.5 };
  const run = await wait(await call("motion_run", {
    object: wheel, escapement, drive: { member: wheel, torque: 0.25 }, seconds: 6, push: 3.5, sweep: false, keys: true, fps: 12,
    camera: { direction: [0, 1, 0.12], up: [0, 0, 1] }, longEdge: 600, background: "#15171a", out: { gif: "escapement.gif" },
  }));
  console.log(JSON.stringify({ escapement: { verdict: run.verdict, sentences: run.sentences } }, null, 1));
  // The server's GIF, cropped to the clock and re-encoded at fewer colours to keep the repository light.
  const raw = join(process.env.LIME_MCP_WORKSPACE!, "escapement.gif");
  const out = join(shots, "clip-escapement.gif");
  execFileSync(process.env.FFMPEG ?? "ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-vf", "crop=300:600:150:0,split[a][b];[a]palettegen=max_colors=64:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", "-loop", "0", out]);
  console.log(`clip-escapement.gif ${statSync(out).size} bytes (server GIF ${statSync(raw).size})`);
}

// A valve spring (docs/plan-spring.md): 1.8 mm wire, 15 mm mean diameter, 5 coils, closed and ground, 24 mm free,
// seated between a block's top face and the underside of a retainer on a valve that slides down its Z. pose_animate
// keys the valve 8 mm open and shut again; the spring is drawn at each frame's length, 21 mm closing to 13 mm.
if (wanted("valve-spring")) {
  const block = String((await call("solid_new", { primitive: "box", name: "Block", dx: 40, dy: 40, dz: 10 })).object);
  const valve = String((await call("solid_new", { primitive: "cylinder", name: "Valve", radius: 3, height: 11 })).object);
  const retainer = String((await call("solid_new", { primitive: "cylinder", name: "Retainer", radius: 10, height: 4 })).object);
  const spring = String((await call("solid_new", { primitive: "part", partKind: "spring", name: "Valve spring", wire: 1.8, diameter: 15, coils: 5, ends: "closed-ground", freeLength: 24 })).object);
  await call("model_place", { object: block, x: 0, y: 0, z: 0 });
  await call("model_place", { object: valve, to: block, x: 0, y: 0, z: 20, assembly: "Valve train" });
  await call("model_place", { object: retainer, to: valve, x: 0, y: 0, z: 11 });
  await call("model_place", { object: valve, joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: 0, max: 10 } });
  await call("model_place", { object: spring, spring: { from: block, fromAt: [0, 0, 10], to: retainer, toAt: [0, 0, 0] } });
  const source = `use lime_recipe::{anim::*, Session};
fn main() {
  let mut s = Session::start();
  let mut a = Animation::new(15);
  a.key(0.0, Pose::new().set("Valve", Aim::Travel(0.0)));
  a.key(0.8, Pose::new().set("Valve", Aim::Travel(8.0)));
  a.key(1.6, Pose::new().set("Valve", Aim::Travel(0.0)));
  s.animate(&a).unwrap();
}`;
  const played = await wait(await call("pose_animate", { object: valve, source, camera: { direction: [1, -1.4, 0.45], up: [0, 0, 1] }, longEdge: 480, background: "#15171a", out: { gif: "valve-spring.gif" } }));
  console.log(JSON.stringify({ valveSpring: { springs: played.springs, warnings: played.warnings } }, null, 1));
  const raw = join(process.env.LIME_MCP_WORKSPACE!, "valve-spring.gif");
  const out = join(shots, "clip-valve-spring.gif");
  execFileSync(process.env.FFMPEG ?? "ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-vf", "split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", "-loop", "0", out]);
  console.log(`clip-valve-spring.gif ${statSync(out).size} bytes (server GIF ${statSync(raw).size})`);
}
process.exit(0);
