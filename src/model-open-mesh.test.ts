import { readFileSync } from "node:fs";
import { OPEN_MESH_MAX_TRIANGLES, openMeshSizeReason, sewPositions, sewnNote, type SewnMesh } from "./model-open-mesh.ts";

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const left = JSON.stringify(got);
  const right = JSON.stringify(want);
  if (left === right) return;
  failed += 1;
  console.error(`FAIL ${name}\n  got  ${left}\n  want ${right}`);
}

const sewn = (over: Partial<SewnMesh>): SewnMesh => ({
  solid: true,
  solids: 1,
  faces: 6,
  freeEdges: 0,
  freeLoops: 0,
  freeChains: 0,
  triangles: 12,
  refusedFaces: 0,
  invalidSolid: false,
  volumeMm3: 8000,
  ms: {},
  ...over,
});

// The limit is the engine's: the window refuses what the engine would refuse, with the same sentence.
const rust = readFileSync("crates/lime-model-occt/src/tree/sew_mesh.rs", "utf8");
const constant = /SEW_MESH_MAX_TRIANGLES: usize = ([\d_]+);/.exec(rust)?.[1]?.replaceAll("_", "");
eq("the limit matches SEW_MESH_MAX_TRIANGLES", Number(constant), OPEN_MESH_MAX_TRIANGLES);
eq("at the limit it sews", openMeshSizeReason("Rug", 100_000), null);
eq("over the limit it says why", openMeshSizeReason("House", 100_001), "House has 100,001 triangles; Open in Model sews at most 100,000.");

eq("a closed cube", sewnNote("Red box", sewn({})), "Red box is a solid of 6 faces, sewn from 12 triangles.");
eq("two solids", sewnNote("Pair", sewn({ solids: 2, faces: 12, triangles: 24 })), "Pair is 2 solids of 12 faces, sewn from 24 triangles.");
eq(
  "an open box",
  sewnNote("Open box", sewn({ solid: false, solids: 0, faces: 5, freeEdges: 4, freeLoops: 1, triangles: 10 })),
  "Open box is a sheet of 5 faces, sewn from 10 triangles: 4 free edges in 1 opening stay open.",
);
eq(
  "one flat face",
  sewnNote("Rug", sewn({ solid: false, solids: 0, faces: 1, freeEdges: 4, freeLoops: 1, triangles: 2 })),
  "Rug is a sheet of 1 face, sewn from 2 triangles: 4 free edges in 1 opening stay open.",
);
eq(
  "closed but invalid, one face refused",
  sewnNote("Knot", sewn({ solid: false, solids: 0, faces: 40, freeEdges: 0, refusedFaces: 1, invalidSolid: true, triangles: 1200 })),
  "Knot is a sheet of 40 faces, sewn from 1,200 triangles. It closes, but not as a valid solid. 1 face could not be built and is missing.",
);

const lifted = sewPositions(new Float32Array([1, 2, -3, 4, 5, 6]), 3);
eq("the seat lifts z only", Array.from(lifted), [1, 2, 0, 4, 5, 9]);
const source = new Float32Array([1, 2, 3]);
sewPositions(source, 5);
eq("the source is left alone", Array.from(source), [1, 2, 3]);

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("model-open-mesh: ok");
