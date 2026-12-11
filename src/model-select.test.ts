import { matchingParallels, faceBoundarySegments, faceOutlines, lastEdge, modelApplyReady, nextModelPicks, selectionChipLabel, selectionCountLabel, shellFacesLabel } from "./model-select.ts";

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const left = JSON.stringify(got);
  const right = JSON.stringify(want);
  if (left === right) return;
  failed += 1;
  console.error(`FAIL ${name}\n  got  ${left}\n  want ${right}`);
}
function check(name: string, ok: boolean) {
  if (ok) return;
  failed += 1;
  console.error(`FAIL ${name}`);
}

const face = (index: number) => ({ kind: "face" as const, index });
const edge = (index: number) => ({ kind: "edge" as const, index });

eq("a click replaces", nextModelPicks([face(1)], face(2), false), [face(2)]);
eq("shift-click adds", nextModelPicks([face(1)], face(2), true), [face(1), face(2)]);
eq("shift-click removes", nextModelPicks([face(1), edge(4)], face(1), true), [edge(4)]);
eq("a miss clears", nextModelPicks([face(1), edge(4)], null, false), []);
eq("shift on empty space still clears", nextModelPicks([face(1)], null, true), []);
eq("the same face clicked again stays the only selection", nextModelPicks([face(3), edge(1)], face(3), false), [face(3)]);

eq("one face", selectionCountLabel([face(0)]), "1 face");
eq("the chip names the face", selectionChipLabel([face(0)]), "1 face ▾");
eq("the chip names the edges", selectionChipLabel([edge(0), edge(1), edge(2)]), "3 edges ▾");
eq("faces and an edge", selectionCountLabel([face(0), face(1), edge(2)]), "2 faces · 1 edge");
eq("nothing selected has no chip", selectionCountLabel([]), "");

eq("the last edge wins", lastEdge([edge(1), face(0), edge(4)]), 4);
eq("no edge", lastEdge([face(2)]), null);

check("fillet waits for an edge", modelApplyReady("fillet", [face(1)], 2) === false);
check("fillet applies to the last edge", modelApplyReady("fillet", [edge(3)], 2));
check("fillet waits while the dry-run says it will not fit", modelApplyReady("fillet", [edge(3)], 2, true, false) === false);
check("scale of 1 is not an edit", modelApplyReady("scale", [], 1) === false);
check("scale of 2 is an edit", modelApplyReady("scale", [], 2));
check("a boolean can apply with nothing picked", modelApplyReady("boolean", [], 1));
check("a hole waits while the dry-run says it misses", modelApplyReady("hole", [], 1, true, false) === false);
check("split applies when the plane is inside the part", modelApplyReady("split", [], 1, true));
check("split waits when the plane would shave a face", modelApplyReady("split", [], 1, false) === false);
check("a pocket applies when the dry-run says it fits", modelApplyReady("pocket", [], 1));
check("a pocket waits while the dry-run says it will not fit", modelApplyReady("pocket", [], 1, true, false) === false);
check("a shell applies once the dry-run says it fits, with or without a face", modelApplyReady("shell", [], 1) && modelApplyReady("shell", [face(1)], 1));
check("a shell waits while the dry-run says the wall is too thick", modelApplyReady("shell", [face(1)], 1, true, false) === false);
check("a pattern applies when the dry-run says it fits", modelApplyReady("pattern", [], 1));
check("a pattern waits while the dry-run says it will not fit", modelApplyReady("pattern", [], 1, true, false) === false);
check("a mirror applies when the dry-run says it fits", modelApplyReady("mirror", [], 1));
eq("a closed shell says so", shellFacesLabel(2, true), "Closed inside.");
eq("no open face", shellFacesLabel(0, false), "No face open.");
eq("one open face", shellFacesLabel(1, false), "1 face open");
eq("two open faces", shellFacesLabel(2, false), "2 faces open");


// A square face, two triangles. The shared diagonal is not part of the outline.
const positions = [
  0, 0, 0, 1, 0, 0, 1, 1, 0,
  0, 0, 0, 1, 1, 0, 0, 1, 0,
];
const outline = faceBoundarySegments(positions, [7, 7]);
eq("one face keeps its boundary", outline.size, 1);
eq("the diagonal is dropped", (outline.get(7)?.length ?? 0) / 6, 4);

// Read one face at a time, each outline is the one the whole-mesh walk gives: three faces mixed through the mesh,
// one of them a strip whose inner sides cancel, and a face that no triangle has.
{
  const mesh: number[] = [];
  const owner: number[] = [];
  const quad = (x: number, z: number, face: number) => {
    mesh.push(x, 0, z, x + 1, 0, z, x + 1, 1, z, x, 0, z, x + 1, 1, z, x, 1, z);
    owner.push(face, face);
  };
  for (let i = 0; i < 6; i += 1) {
    quad(i, 0, 3);
    quad(i * 2, 5, i % 2 === 0 ? 1 : 9);
  }
  const whole = faceBoundarySegments(mesh, owner);
  const lazy = faceOutlines(mesh, owner);
  for (const id of [9, 3, 1, 3]) eq(`face ${id} read alone has the whole walk's outline`, lazy.get(id), whole.get(id));
  eq("the strip keeps only its rim", (lazy.get(3)?.length ?? 0) / 6, 14);
  eq("a face with no triangle has no outline", lazy.get(4), undefined);
  check("the same mesh gives the same outlines back", faceOutlines(mesh, owner) === lazy);
  check("another face list of the same points is read afresh", faceOutlines(mesh, [...owner]) !== lazy);
}

{
  const edges = [
    [0, 0, 0, 3, 4, 0], [4, 5, 1, 1, 1, 1], [0, 0, 0, 4, 3, 0],
    [0, 0, 0, 1, 1, 0, 3, 4, 0], [0, 0, 0, 3, 4, 0], [0, 0, 0, 6, 8, 0],
    [1, 1, 1, 2.5, 3, 1, 4, 5, 1], [0, 0, 0, 0, 0, 0],
  ].map((points, id) => ({ id, lengthMm: id === 5 ? 10 : 5, points }));
  const edge = (index: number) => ({ kind: "edge" as const, index });
  eq("reversed and subdivided matches, excluding seams and curves", matchingParallels(edges, [4], [edge(0)]), [1, 6]);
  eq("retain existing picks", matchingParallels(edges, [4], [edge(1), edge(0)]), [6]);
  const distant = [0, 1, 2].map(id => ({
    id, lengthMm: Math.hypot(3.003, 4),
    points: new Float32Array([10000 + id * 0.0005, 0, 0, 10003.003 + id * 0.0005, id === 2 ? -4 : 4, 0]),
  }));
  eq("float32 endpoints far from the origin", matchingParallels(distant, [], [edge(0)]), [1]);
  eq("closed seed", matchingParallels(edges, [], [edge(7)]), null);
  eq("curved seed", matchingParallels(edges, [], [edge(3)]), null);
}

if (failed) {
  console.error(`${failed} failed`);
  throw new Error(`${failed} failed`);
}
console.log("model-select: click, shift, colors, outline ok");
