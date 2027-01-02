/**
 * Exact normals in raytraced views, through the MCP server against real Open CASCADE, drawn on the processor. The sides of a
 * 16-sided prism bend by 22.5°, which shading by angle alone blends into a barrel. With the solid beside the mesh each side is
 * flat, as with `smooth: false`, and a cylinder is still round. Skips when LIME_OCCT_BRIDGE is unset, and fails in CI then.
 */
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker, type Engine } from "./engine.ts";
import { stlBytes } from "./request.ts";
import { Session } from "./session.ts";
import { check, done } from "../src/test-kit.ts";
import { bridge, ci } from "./test-kit.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (!bridge || !existsSync(bridge) || !engineCandidates(root).some((path) => existsSync(path))) {
  console[ci ? "error" : "log"]("raytrace-exact: LIME_OCCT_BRIDGE and the MCP addon are required");
  process.exit(ci ? 1 : 0);
}
const workspace = mkdtempSync(join(tmpdir(), "lime-mcp-raytrace-exact-"));
process.env.LIME_MCP_WORKSPACE = workspace;

const native = loadEngineWorker(root), pictures: Buffer[] = [];
const engine: Engine = { ...native, raytrace: async (body, shapes, signal) => {
  const reply = await native.raytrace!(body, shapes, signal), { rgbB64 } = JSON.parse(reply) as { rgbB64?: string };
  if (rgbB64) pictures.push(Buffer.from(rgbB64, "base64"));
  return reply;
} };
const session = new Session(engine), stages: string[] = [], note = session.noteStage.bind(session);
session.noteStage = (text, at) => { stages.push(text); note(text, at); };
const call = async (name: string, args: unknown = {}) => (await session.call(name, args)) as Record<string, unknown>;

async function picture(object: string, smooth: boolean): Promise<Buffer> {
  const made = await call("render_view", { object, camera: "front", longEdge: 96, smooth, inline: false, raytrace: { device: "cpu", samples: 16, denoise: 0 } });
  check("the view is raytraced", made.ok === true, JSON.stringify(made).slice(0, 300));
  return pictures.at(-1)!;
}
/** How far two pictures are apart, levels a number. */
const apart = (a: Buffer, b: Buffer) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]!), 0) / a.length;

const ring = Array.from({ length: 16 }, (_, i) => [10 * Math.cos(i * Math.PI / 8), 10 * Math.sin(i * Math.PI / 8)]);
const prism = String((await call("solid_new", { feature: { kind: "extrude", profile: ring, depth: 20 } })).object);
const sides = await picture(prism, true), flat = await picture(prism, false);
check("each side of a prism is flat, before it is committed", apart(sides, flat) < 0.01, String(apart(sides, flat)));
check("the wait for its solid is told", stages.includes("Reading surfaces 0/1"), stages.join(" | "));

const barrel = String((await call("solid_new", { primitive: "cylinder", radius: 10, height: 20 })).object);
await call("model_commit", { object: barrel });
const round = apart(await picture(barrel, true), await picture(barrel, false));
check("a cylinder is round, not made of facets", round > 0.2, String(round));

await call("model_commit", { object: prism });
const committed = apart(await picture(prism, true), flat);
check("and after it", committed < 0.01, String(committed));

// The same triangles without a solid are smooth up to 38°, and another shape to the renderer.
writeFileSync(join(workspace, "prism.stl"), stlBytes(session.find(prism)!.source, "prism.stl"));
const mesh = String((await call("mesh_import", { path: "prism.stl" })).object);
const blended = apart(await picture(mesh, true), flat);
check("an STL of the prism is still shaded by angle", blended > 0.5, String(blended));
done("raytrace-exact");
process.exit(process.exitCode ?? 0);
