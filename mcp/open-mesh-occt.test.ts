/**
 * model_open_mesh (docs/plan-skp-import.md, milestone 5) against real Open CASCADE: a closed box imported as an STL
 * opens in Model as a solid of six faces and takes a fillet; an open box opens as a sheet with its four free edges;
 * plate_undo makes the first a mesh again; a part that already has a solid is refused.
 *
 * Skips without LIME_OCCT_BRIDGE; fails in CI when it is unset. Ends with process.exit.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { engineCandidates, loadEngineWorker } from "./engine.ts";
import { stlBytes } from "./request.ts";
import { Session } from "./session.ts";

const bridge = process.env.LIME_OCCT_BRIDGE ?? "";
const root = fileURLToPath(new URL("..", import.meta.url));
const addon = engineCandidates(root).find((path) => existsSync(path)) ?? "";
const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (!bridge || !existsSync(bridge) || !addon) {
  if (ci) {
    console.error("open-mesh: LIME_OCCT_BRIDGE and the MCP addon are required");
    process.exit(1);
  }
  console.log("open-mesh: skipped (set LIME_OCCT_BRIDGE and build lime-mcp-engine)");
  process.exit(0);
}

const workspace = mkdtempSync(join(tmpdir(), "lime-open-mesh-occt-"));
process.env.LIME_MCP_WORKSPACE = workspace;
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

type Reply = Record<string, unknown>;
type V = [number, number, number];

/** A box of the given size as outward triangles, two a side; `open` leaves the top out. */
function box([x, y, z]: V, open = false): Float32Array {
  const c: V[] = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
  const quads = [[0, 3, 2, 1], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], ...(open ? [] : [[4, 5, 6, 7]])];
  return Float32Array.from(quads.flatMap(([a, b, d, e]) => [c[a!]!, c[b!]!, c[d!]!, c[a!]!, c[d!]!, c[e!]!].flat()));
}

const session = new Session(loadEngineWorker(root));
async function call(tool: string, args: Record<string, unknown> = {}): Promise<Reply> {
  try {
    return await session.call(tool, args);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

try {
  writeFileSync(join(workspace, "closed.stl"), stlBytes(box([20, 20, 20]), "closed.stl"));
  writeFileSync(join(workspace, "open.stl"), stlBytes(box([20, 20, 10], true), "open.stl"));

  const closed = String((await call("mesh_import", { path: "closed.stl" })).object);
  const sewn = await call("model_open_mesh", { object: closed });
  console.log(`closed: ${JSON.stringify(sewn)}`);
  check("a closed box opens as a solid of six faces", sewn.ok === true && sewn.solid === true && sewn.faces === 6 && sewn.freeEdges === 0 && sewn.volumeMm3 === 8000, JSON.stringify(sewn));
  check("the note says what it became", String(sewn.note).startsWith("closed.stl is a solid of 6 faces, sewn from 12 triangles."), String(sewn.note));
  const described = await call("model_describe", { object: closed });
  check("Model reads it as a solid", described.ok !== false && JSON.stringify(described).includes("8000"), JSON.stringify(described).slice(0, 300));
  const filleted = await call("model_apply", { object: closed, op: { kind: "fillet", edges: { select: { direction: [0, 0, 1], convex: true } }, size: 1 }, probe: true });
  check("Model edits it: a fillet on its upright edges", filleted.ok === true, JSON.stringify(filleted).slice(0, 300));

  const again = await call("model_open_mesh", { object: closed });
  check("a part with a solid is refused", again.ok === false && String(again.reason ?? again.error ?? JSON.stringify(again)).includes("already opens in Model"), JSON.stringify(again));

  const open = String((await call("mesh_import", { path: "open.stl" })).object);
  const sheet = await call("model_open_mesh", { object: open });
  console.log(`open: ${JSON.stringify(sheet)}`);
  check("an open box opens as a sheet with its four free edges in one opening", sheet.ok === true && sheet.solid === false && sheet.faces === 5 && sheet.freeEdges === 4 && sheet.openings === 1, JSON.stringify(sheet));

  const undone = await call("plate_undo");
  check("plate_undo takes the sheet back", undone.ok !== false, JSON.stringify(undone));
  const back = await call("model_open_mesh", { object: open });
  check("after plate_undo the open box is a mesh again and opens once more", back.ok === true && back.solid === false, JSON.stringify(back));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

if (failed > 0) {
  console.error(`open-mesh: ${failed} failed`);
  process.exit(1);
}
console.log("open-mesh: ok");
process.exit(0);
