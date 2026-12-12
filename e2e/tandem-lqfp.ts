/**
 * Make Tandem packets with the real MCP sender. The browser suite has no recipe compiler or
 * modeler, so use the synthetic footprint and the stand-in kernel. As in kicad-qfp, every
 * lead starts as a blank, takes the same finished shape as its neighbours, then joins Body.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "../mcp/engine.ts";
import { Session } from "../mcp/session.ts";
import { readFootprint } from "../src/kicad-footprint.ts";

const workspace = mkdtempSync(join(tmpdir(), "lime-tandem-qfp-"));
process.env.LIME_MCP_WORKSPACE = workspace;
process.env.LIME_PLUGINS_DIR = workspace;
process.env.LIME_MCP_BRIDGE_FILE = join(workspace, "no-window");
delete process.env.LIME_MCP_BRIDGE;
const session = new Session(fakeEngine());
session.windowTakesLive = () => true;
const packets: Record<string, unknown>[] = [];
session.recordLazyBridge = (tool, args, reply) => packets.push(session.bridgePayload(tool, args, reply).payload);

const call = async (tool: string, args: Record<string, unknown>) => {
  const reply = await session.call(tool, args);
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply.object;
};
const footprint = readFootprint(readFileSync("mcp/fixtures/kicad/LQFP_Lime_64_10x10.kicad_mod", "utf8"));
if ("reason" in footprint) throw new Error(footprint.reason);
assert.equal(footprint.pads.length, 64);
const body = await call("solid_new", { primitive: "box", name: "Body", dx: 10, dy: 10, dz: 1.4 });
for (const { number, at: [x, y] } of footprint.pads) {
  const object = await call("solid_new", { primitive: "box", name: `Pin ${number}`, dx: 2, dy: 0.44, dz: 0.26 });
  // The fake kernel does not cut a lead profile. Scaling the blank changes its mesh in the same way for every pin.
  await call("model_apply", { object, op: { kind: "scale", factor: 0.5 }, probe: true });
  await call("model_place", { object, to: body, x, y, z: 0, turnZ: Math.abs(y) > Math.abs(x) ? 90 : 0 });
}
const mark = await call("solid_new", { primitive: "cylinder", name: "Pin 1 mark", radius: 0.5, height: 0.01 });
await call("model_place", { object: mark, to: body, x: -4, y: 4, z: 1.4 });
process.stdout.write(JSON.stringify(packets));
