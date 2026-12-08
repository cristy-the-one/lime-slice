/**
 * Open in Model (docs/plan-skp-import.md, milestone 5): the words and numbers of the command that sews a mesh part's flat
 * faces as drawn, so Model can edit it. The engine's `sewMesh` call does the work (`lime-model-occt/src/tree/sew_mesh.rs`);
 * the window and the MCP say the same sentences, which live here.
 */

/** The most triangles Open in Model sews: the engine's `SEW_MESH_MAX_TRIANGLES`, which refuses the same count. */
export const OPEN_MESH_MAX_TRIANGLES = 100_000;

export const OPEN_MESH_LABEL = "Open in Model";

/** What the engine's `sewMesh` answers, besides the solid itself (`brepB64`). */
export interface SewnMesh {
  solid: boolean;
  solids: number;
  faces: number;
  freeEdges: number;
  freeLoops: number;
  freeChains: number;
  triangles: number;
  refusedFaces: number;
  invalidSolid: boolean;
  volumeMm3: number;
  ms: { total?: number };
}

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** Why the part named `name` with `triangles` cannot be sewn, or null when it can: the limit is the only one here. */
export function openMeshSizeReason(name: string, triangles: number): string | null {
  if (triangles <= OPEN_MESH_MAX_TRIANGLES) return null;
  return `${name} has ${count(triangles)} triangles; ${OPEN_MESH_LABEL} sews at most ${count(OPEN_MESH_MAX_TRIANGLES)}.`;
}

/** The sentence after a sewing: what the part became, and its free edges where it is a sheet. Nothing was filled. */
export function sewnNote(name: string, sewn: SewnMesh): string {
  const faces = plural(sewn.faces, "face");
  const from = `from ${plural(sewn.triangles, "triangle")}`;
  const refused = sewn.refusedFaces > 0 ? ` ${plural(sewn.refusedFaces, "face")} could not be built and ${sewn.refusedFaces === 1 ? "is" : "are"} missing.` : "";
  if (sewn.solid) {
    const what = sewn.solids > 1 ? `${count(sewn.solids)} solids` : "a solid";
    return `${name} is ${what} of ${faces}, sewn ${from}.${refused}`;
  }
  const open = sewn.freeLoops + sewn.freeChains;
  const where = open > 0 ? ` in ${plural(open, "opening")}` : "";
  const invalid = sewn.invalidSolid ? " It closes, but not as a valid solid." : "";
  const free = sewn.freeEdges > 0 ? `: ${plural(sewn.freeEdges, "free edge")}${where} ${sewn.freeEdges === 1 ? "stays" : "stay"} open.` : ".";
  return `${name} is a sheet of ${faces}, sewn ${from}${free}${invalid}${refused}`;
}

/** The mesh as the engine sews it: `sourcePos` lifted by the part's seat, so the solid stands where its file put it. */
export function sewPositions(sourcePos: Float32Array, seat: number): Float32Array {
  const out = new Float32Array(sourcePos);
  if (seat !== 0) for (let i = 2; i < out.length; i += 3) out[i]! += seat;
  return out;
}
