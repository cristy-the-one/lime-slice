/**
 * model_open_mesh: Open in Model (docs/plan-skp-import.md, milestone 5), the window's command of the same name. A mesh
 * part's flat faces are sewn as drawn by the engine's `sewMesh`: a closed part becomes a solid of those faces, an open
 * one a sheet whose free edges stay open; nothing is filled. The solid is kept as the part's `brep`, as a STEP part's is,
 * and opens as the root of its Model history. The plate mesh does not change. One plate step: plate_undo takes it back.
 */
import { base64ToBytes, bytesToBase64 } from "../../src/base64.ts";
import { OPEN_MESH_LABEL, openMeshSizeReason, sewnNote, sewPositions, type SewnMesh } from "../../src/model-open-mesh.ts";
import { refuse } from "../refusals.ts";
import type { PlateObject } from "./shared.ts";
import type { Session } from "../session.ts";

export async function openMesh(s: Session, obj: PlateObject): Promise<Record<string, unknown>> {
  if (!s.meshBlock(obj)) return refuse("bad-argument", `${obj.name} already opens in Model: it has a solid. model_describe reads it.`);
  if (obj.source.length < 9) return refuse("bad-argument", `${obj.name} has no triangles.`);
  const big = openMeshSizeReason(obj.name, obj.source.length / 9);
  if (big) return refuse("out-of-range", big);
  const positions = sewPositions(obj.source, obj.seatMm);
  const reply = await s.treeCall({ call: "sewMesh", positionsB64: bytesToBase64(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength)) }, "sewMesh");
  if (typeof reply.error === "string") return refuse("kernel-refused", `${obj.name} could not be opened in Model: ${reply.error}`);
  const brep = typeof reply.brepB64 === "string" ? base64ToBytes(reply.brepB64) : null;
  if (!brep || brep.byteLength === 0) return refuse("kernel-refused", `${obj.name} could not be opened in Model: the engine answered without a solid.`);
  s.remember(OPEN_MESH_LABEL);
  obj.brep = brep;
  obj.sewnFromMesh = true;
  obj.tree = null;
  obj.solid = null;
  await s.ensureTree(obj);
  s.autosaveDirty = true;
  const sewn = reply as unknown as SewnMesh;
  return {
    ok: true,
    object: obj.id,
    solid: sewn.solid,
    solids: sewn.solids,
    faces: sewn.faces,
    freeEdges: sewn.freeEdges,
    openings: sewn.freeLoops + sewn.freeChains,
    triangles: sewn.triangles,
    ...(sewn.solid ? { volumeMm3: Math.round(sewn.volumeMm3 * 1e4) / 1e4 } : {}),
    note: `${sewnNote(obj.name, sewn)} ${sewn.solid ? "Model edits it now: model_describe, then model_probe." : "Model's sheet ops (sew, thicken) take it from here; the plate mesh still prints as it did."} plate_undo takes it back.`,
  };
}
