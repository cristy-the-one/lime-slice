/**
 * The edge drag's geometry and wording, without WebGL: which faces an edge belongs to, which edges are rounded
 * together, how far a pull is as a size, what counts as smooth, and what the one chosen drag is called.
 */
import { buildRayTree, boxCandidates } from "../model-view/ray-tree.ts";
import { blendSize, edgeAppliedNote, edgeDragEdges, edgeDragNote, edgeDragOp, edgeDragRefusal, edgeHoverHint, edgeIsSmooth, edgeSides, edgeSizeRefusal, facesOnEdge, smoothEdge, tabStillOpen, EDGE_ACTIONS, EDGE_EDIT_MS } from "./edge-drag.ts";
import type { Vec3 } from "../model-drag.ts";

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

eq("a hovered edge that is not selected moves alone", edgeDragEdges(4, [1, 3]), [4]);
eq("a hovered edge that is selected moves every selected edge, in pick order", edgeDragEdges(1, [5, 1, 3, 1]), [5, 1, 3]);
eq("one selected edge stays one edge", edgeDragEdges(3, [3]), [3]);

// A bottom face (outward −Z) and a front face (outward −Y) share the edge along X.
const positions = [0, 0, 0, 0, 10, 0, 10, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 10];
const triangles = [0, 1];
const edge = [0, 0, 0, 10, 0, 0];
eq("the shared edge names its two faces", facesOnEdge(positions, triangles, edge), [0, 1]);
eq("a segment that misses both faces names no face", facesOnEdge(positions, triangles, [0, 5, 5, 1, 5, 5]), []);

eq("a pull is a size in tenths", blendSize(2.34), 2.3);
eq("Shift counts halves", blendSize(2.34, { round: true }), 2.5);
eq("Ctrl keeps the hundredths", blendSize(2.344, { fine: true }), 2.34);
eq("never past the largest that fits", blendSize(9, { max: 2.75 }), 2.75);

eq("the op names the edges and the size", edgeDragOp("chamfer", [1, 4], 0.5), { kind: "chamfer", edges: [1, 4], size: 0.5 });
eq("the hint says the one thing a drag does", EDGE_ACTIONS.map((action) => edgeHoverHint(action, 1)), [
  "Drag to move this edge, or type how far",
  "Drag to tilt this edge: this end goes, the end with the dot stays. Or type how far",
  "Drag to fillet this edge, or type a size",
  "Drag to chamfer this edge, or type a size",
]);
eq("several picked edges are rounded together", edgeHoverHint("fillet", 3), "Drag to fillet these 3 edges, or type a size");
eq("the live note is the size", edgeDragNote("fillet", 2, null), "Fillet 2 mm.");
eq("the live note says why a drag stopped", edgeDragNote("fillet", 2.5, 2.5), "Fillet 2.5 mm. The largest that fits is 2.5 mm.");
eq("a chamfer is named as one", edgeDragNote("chamfer", 1, null), "Chamfer 1 mm.");
eq("a refusal keeps the probe's sentence and its largest size", edgeDragRefusal("The fillet did not fit this edge", 2.5), "The fillet did not fit this edge. The largest that fits is 2.5 mm.");
eq("the applied note offers Tab", edgeAppliedNote("fillet", 2), "Fillet 2 mm · Tab to edit");
check("Tab still reaches a step inside the window", tabStillOpen(1000, 1000 + EDGE_EDIT_MS));
check("Tab misses a step once the window has passed", !tabStillOpen(1000, 1000 + EDGE_EDIT_MS + 1));

// A tangent edge offers no drag: the faces either side of it face the same way.
const edgeLine = [0, 0, 0, 10, 0, 0];
const square = [0, 0, 0, 10, 0, 0, 0, 10, 0, /* the other face, at 90° */ 0, 0, 0, 0, 0, 10, 10, 0, 0];
eq("a square corner is not smooth", edgeIsSmooth(square, [0, 1], edgeLine), false);
const flat = [0, 0, 0, 10, 0, 0, 0, 10, 0, /* the other face, on in the same plane */ 0, 0, 0, 10, -10, 0, 10, 0, 0];
eq("faces that carry on flat across the edge are smooth", edgeIsSmooth(flat, [0, 1], edgeLine), true);
const tangent = [0, 0, 0, 10, 0, 0, 0, 10, 0, /* 2° off flat, as a fillet meets its face */ 0, 0, 0, 10, -10, -Math.tan((2 * Math.PI) / 180) * 10, 10, 0, 0];
eq("faces 2° off flat are smooth", edgeIsSmooth(tangent, [0, 1], edgeLine), true);
const bent = [0, 0, 0, 10, 0, 0, 0, 10, 0, /* 10° off flat */ 0, 0, 0, 10, -10, -Math.tan((10 * Math.PI) / 180) * 10, 10, 0, 0];
eq("faces 10° off flat are a corner", edgeIsSmooth(bent, [0, 1], edgeLine), false);
// A 2.5 mm round in five facets: the first leans 9° off the face it leaves, though the surface itself carries on.
const facet = [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 0, 10, -10, -Math.tan((9 * Math.PI) / 180) * 10, 10, 0, 0];
const exact = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, -Math.sin(0.31), Math.cos(0.31), 0, 0, 1];
eq("a round's first facet looks like a corner", edgeIsSmooth(facet, [0, 1], edgeLine), false);
eq("its own direction says it is smooth", edgeIsSmooth(facet, [0, 1], edgeLine, exact), true);
eq("and the solid's display mesh carries that", smoothEdge({ positions: facet, triangles: [0, 1], display: { positions: facet, triangles: [0, 1], normals: exact } }, edgeLine), true);
eq("a real corner stays one, by its own directions too", edgeIsSmooth(square, [0, 1], edgeLine, [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]), false);
eq("one face alone is not judged smooth", edgeIsSmooth(square.slice(0, 9), [0], edgeLine), false);

eq("a typed 0 is refused", edgeSizeRefusal("fillet", 0), "A fillet needs a radius of at least 0.05 mm.");
eq("a typed negative chamfer is refused", edgeSizeRefusal("chamfer", -2), "A chamfer needs a distance of at least 0.05 mm.");
eq("a typed 2 is taken", edgeSizeRefusal("fillet", 2), null);

// C20. The blend ghost reads each edge point's two faces from the mesh: on a cube's top front edge, the top and the front.
{
  const q = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => [...a, ...b, ...c, ...a, ...c, ...d];
  const cube = [
    ...q([0, 0, 0], [0, 10, 0], [10, 10, 0], [10, 0, 0]),
    ...q([0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]),
    ...q([0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]),
    ...q([0, 10, 0], [0, 10, 10], [10, 10, 10], [10, 10, 0]),
    ...q([0, 0, 0], [0, 0, 10], [0, 10, 10], [0, 10, 0]),
    ...q([10, 0, 0], [10, 10, 0], [10, 10, 10], [10, 0, 10]),
  ];
  const faces = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5];
  const sides = edgeSides(cube, faces, [0, 0, 10, 5, 0, 10, 10, 0, 10]);
  const copies = Float32Array.from(Array.from({ length: 256 }, (_, k) =>
    Array.from(cube, (v, i) => v + (i % 3 === 0 ? 20 * k : 0))).flat());
  const ids = new Uint32Array(copies.length / 9);
  const tree = buildRayTree(copies);
  const points = [0, 0, 10, 5, 0, 10, 10, 0, 10];
  const local = boxCandidates(tree, [-1, -1, 9], [11, 1, 11]);
  if (!local?.length || local.length > 32) throw new Error("local edge query did not prune distant solids");
  if (boxCandidates(tree, [-1, -1, -1], [6000, 20, 20]) !== null) throw new Error("wide query should fall back");
  if (JSON.stringify(edgeSides(copies, ids, points, tree)) !== JSON.stringify(edgeSides(copies, ids, points))) {
    throw new Error("indexed blend changed the preview");
  }
  const round = (v: readonly number[]) => v.map((n) => Math.round(n * 1e6) / 1e6 + 0);
  eq("three edge points, each with its two faces", sides.length, 3);
  eq("the faces are the top and the front, not the end face at a corner", sides.map((side) => [round(side.n1), round(side.n2)].sort().join(" ")), Array(3).fill("0,-1,0 0,0,1"));
  eq("a cube's edge is convex", sides.map((side) => side.convex), [true, true, true]);
  eq("into the top is +Y, into the front is −Z", round(sides[1]!.n1[2] === 1 ? sides[1]!.w1 : sides[1]!.w2), [0, 1, 0]);
}

if (failed > 0) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("edge drag: bisector, edges, clamp, and notes ok");
