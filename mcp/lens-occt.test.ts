/**
 * A 1 mm disc fused through an r 0.8 sphere, the way a session applies it (probe, then commit).
 * The commit mesh is the plate mesh: chord 0.05 mm, half a radian, then the 1 µm weld and the
 * 0.05 mm crack mend. Both caps of the sphere poke through the disc. The commit must close.
 * Skips when LIME_OCCT_BRIDGE is unset, and fails in CI when it is unset.
 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("lens-occt: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("lens-occt: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}
process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-lens-occt-"));
process.env.LIME_MCP_MODEL_TIMEOUT_S = process.env.LIME_MCP_MODEL_TIMEOUT_S ?? "60";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`ok ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}${detail ? ` ${detail}` : ""}`);
}

const session = new Session(loadEngineWorker(root));
async function call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let reply = await session.call(tool, args);
  while (reply.job && reply.status === "running") {
    const waited = await session.call("slice_wait", { job: reply.job, timeoutS: 10 });
    if (waited.status !== "running") reply = (waited.result as Record<string, unknown> | undefined) ?? waited;
  }
  return reply;
}

const made = await call("solid_new", { primitive: "sphere", centre: [-83.0, 33.0, 165.0], radius: 0.8 });
const object = String(made.object ?? "");
check("the seed sphere is a solid", made.ok === true && object !== "", JSON.stringify(made));

const op = {
  kind: "boolean",
  op: "fuse",
  primitive: "cylinder",
  centre: [-83.1, 33.0, 165.0],
  radius: 5.0,
  height: 1.0,
  turn: [0.0, 90.0, 0.0],
};
const applied = await call("model_apply", { object, probe: true, op });
check("the disc fuses", applied.ok === true, JSON.stringify(applied.reason ?? applied));
const described = await call("model_describe", { object });
const volume = described.volumeMm3;
check("both caps stay in the solid", typeof volume === "number" && volume > Math.PI * 25, JSON.stringify(volume));

const committed = await call("model_commit", { object });
check("the lens commits closed", committed.ok === true, JSON.stringify(committed.reason ?? committed));

if (failed > 0) {
  console.error(`lens-occt: ${failed} failed`);
  process.exit(1);
}
console.log("lens-occt: ok");
process.exit(0);
