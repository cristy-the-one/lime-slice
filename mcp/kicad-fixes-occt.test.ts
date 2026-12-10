/**
 * The last KiCad parts milestones against real Open CASCADE (docs/plan-kicad-parts.md section 9, milestone 8; section 17).
 *
 * 1. 5.1: a fillet of two edges refused with the largest size that fits names the edge that limits it, with that edge's
 *    own largest size, and not the edge that fits alone.
 * 2. 5.4: render_view's sliver note names the step that made the specks, from the kernel's stepFaces.
 * 3. 5.7: an extrude whose profile points carry corner radii builds the rounded outline: the volume added is the
 *    rounded rectangle's area times the depth, and the reply echoes the loop.
 * 4. Section 17: a workplane set on a face before a Set origin step stays on that face after it: a boss extruded on the
 *    workplane lands on the face, and model_undo takes the workplane back.
 *
 * Skips without LIME_OCCT_BRIDGE; fails in CI when it is unset. Ends with process.exit.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";
import type { Workplane } from "../src/workplane.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("kicad-fixes-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("kicad-fixes-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-kicad-fixes-occt-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 2500)}`);
}
type R = Record<string, unknown>;
type Box = { min: number[]; max: number[] };
type Edge = { index: number; lengthMm: number; start: number[]; end: number[] };

const session = new Session(loadEngineWorker(root));
const call = async (tool: string, args: R): Promise<R> => {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, thrown: err instanceof Error ? err.message : String(err) };
  }
};
const volume = async (object: string) => Number(((await call("model_describe", { object, limit: 0 })).fingerprint as { volumeMm3?: number } | undefined)?.volumeMm3);
const bounds = async (object: string) => (await call("model_describe", { object, limit: 0 })).bounds as Box;
const edgesOf = async (object: string, args: R = {}) => ((await call("edges_find", { object, limit: 100, ...args })).edges ?? []) as Edge[];

// --- 1. The edge that limits a fillet.
{
  const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 })).object);
  const boss = await call("model_apply", { object: part, probe: true, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 2, dy: 2, dz: 2, corner: [-1, -1, 10], label: "boss" } });
  check("a 2 mm boss stands on a 20 x 20 x 10 box", boss.ok === true, boss);
  const edges = await edgesOf(part);
  const long = edges.find((e) => Math.abs(e.lengthMm - 20) < 1e-6 && Math.abs(e.start[2]! - 10) < 1e-6 && Math.abs(e.end[2]! - 10) < 1e-6);
  const short = edges.find((e) => Math.abs(e.lengthMm - 2) < 1e-6 && Math.abs(e.start[0]! - e.end[0]!) < 1e-6 && Math.abs(e.start[1]! - e.end[1]!) < 1e-6);
  check("a long top edge and a vertical edge of the boss are found", !!long && !!short, edges.length);
  const began = performance.now();
  const refused = await call("model_probe", { object: part, op: { kind: "fillet", edges: [long!.index, short!.index], size: 3 } });
  const ms = Math.round(performance.now() - began);
  console.log(`  refusal: ${String(refused.reason)}`);
  console.log(`  limitedBy: ${JSON.stringify(refused.limitedBy)} (${ms} ms with the per-edge probes)`);
  const rows = (refused.limitedBy ?? []) as { edge: number; maxMm?: number }[];
  check("a 3 mm fillet of both is refused with the largest that fits", refused.ok === false && typeof refused.maxMm === "number", refused);
  check("the refusal names the boss edge, alone, with its own largest size", rows.length === 1 && rows[0]!.edge === short!.index && typeof rows[0]!.maxMm === "number" && rows[0]!.maxMm! < 3, rows);
  check("and says so in its sentence", String(refused.reason).includes(`Alone, this edge does not fit: edge ${short!.index}`), refused.reason);
  const alone = await call("model_probe", { object: part, op: { kind: "fillet", edges: [long!.index], size: 3 } });
  check("the long edge alone takes 3 mm", alone.ok === true, alone);
}

// --- 2. Specks named by their step.
{
  const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 })).object);
  const speck = await call("model_apply", { object: part, probe: true, op: { kind: "boolean", op: "fuse", primitive: "box", dx: 0.2, dy: 0.2, dz: 0.2, corner: [-0.1, -0.1, 10], label: "speck" } });
  check("a 0.2 mm cube is fused on top", speck.ok === true, speck);
  const shot = await call("render_view", { object: part, camera: "iso", inline: false });
  const slivers = shot.slivers as { count?: number; note?: string; steps?: { step: string; node: string; faces: number }[] } | undefined;
  console.log(`  slivers: ${JSON.stringify(slivers)}`);
  check("the sliver note counts the specks", (slivers?.count ?? 0) >= 5, shot);
  check("and names the step that made them", slivers?.steps?.[0]?.step === "speck" && String(slivers?.note).includes('made by "speck"'), slivers);
}

// --- 3. Corner radii on a profile.
{
  const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 })).object);
  const before = await volume(part);
  const tab = await call("model_apply", { object: part, probe: true, op: { kind: "extrude", op: "fuse", origin: [0, 0, 10], depth: 2, profile: [[-4, -3, 1], [4, -3, 1], [4, 3, 1], [-4, 3, 1]], label: "tab" } });
  const added = (await volume(part)) - before;
  const expected = (8 * 6 - (4 - Math.PI)) * 2;
  console.log(`  rounded tab: added ${added.toFixed(4)} mm³, a rounded 8 x 6 rectangle of radius 1 times 2 is ${expected.toFixed(4)}`);
  check("an extrude with corner radii builds", tab.ok === true, tab);
  check("the volume added is the rounded outline's", Math.abs(added - expected) < 0.05, { added, expected });
  const echoed = tab.roundedProfile as { at: string; loops: { segments: { kind: string }[] }[] }[] | undefined;
  check("the reply echoes the loop it sent", echoed?.[0]?.at === "profile" && echoed[0]!.loops[0]!.segments.filter((s) => s.kind === "arc").length === 4, tab.roundedProfile);
  const tooBig = await call("model_probe", { object: part, op: { kind: "extrude", op: "fuse", origin: [0, 0, 12], depth: 1, profile: [[-4, -3, 5], [4, -3, 5], [4, 3], [-4, 3]] } });
  console.log(`  refusal: ${String(tooBig.reason)}`);
  check("a radius that does not fit is refused with a sentence", tooBig.ok === false && String(tooBig.reason).startsWith("profile[0]: the corner radius does not fit"), tooBig);
}

// --- 4. The workplane follows a Set origin step.
{
  const part = String((await call("solid_new", { primitive: "box", dx: 20, dy: 20, dz: 10 })).object);
  const top = ((await call("faces_find", { object: part, normal: [0, 0, 1] })).faces as { index: number }[])[0]!.index;
  const set = await call("workplane_set", { object: part, faceIndex: top });
  check("a workplane is set on the top face", set.ok === true, set);
  const plane = () => (session as unknown as { find(id: string): { workplane: Workplane } }).find(part).workplane;
  const before = structuredClone(plane());
  const origin = await call("model_apply", { object: part, probe: true, op: { kind: "setOrigin", point: [10, 10, 0], turn: [0, 0, 90] } });
  check("Set origin moves the part's frame", origin.ok === true, origin);
  const after = plane();
  console.log(`  workplane origin ${JSON.stringify(before.origin)} -> ${JSON.stringify(after.origin.map((v) => Math.round(v * 1e6) / 1e6))}`);
  check("the workplane moved with the solid: the top face's centre is now [10, -10, 10]", [10, -10, 10].every((v, i) => Math.abs(after.origin[i]! - v) < 1e-6), after);
  const boss = await call("model_apply", { object: part, probe: true, op: { kind: "extrude", op: "fuse", depth: 2, profile: [[-2, -2], [2, -2], [2, 2], [-2, 2]] } });
  const box = await bounds(part);
  check("a boss drawn on the workplane stands on the face, inside the part's outline", boss.ok === true && Math.abs(box.max[2]! - 12) < 0.01 && box.min[0]! > -0.01 && box.max[1]! < 0.01, { boss, box });
  await call("model_undo", { object: part });
  await call("model_undo", { object: part });
  const back = plane();
  check("model_undo past the step takes the workplane back", before.origin.every((v, i) => Math.abs(back.origin[i]! - v) < 1e-6), { before, back });
}

if (failed) {
  console.error(`kicad-fixes-occt: ${failed} failed`);
  process.exit(1);
}
console.log("kicad-fixes-occt: ok");
process.exit(0);
