/**
 * A part's stored workplane follows its solid through Set origin steps (docs/plan-kicad-parts.md section 17): a frame
 * set before the step lands on the same faces after it, Undo past the step takes it back, a branch that edits the step
 * moves it by the difference, and the global frame never moves.
 */
import { applyPose } from "./model-space.ts";
import { jumped, newTree, reserveId, ROOT, withChild, type ModelOp, type ModelTree, type NodeId } from "./model-tree.ts";
import { originPoseBetween, setOriginPose, workplaneThroughOrigin } from "./model-set-origin.ts";
import { framePose, GLOBAL_WORKPLANE, type Workplane } from "./workplane.ts";

let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name} ${JSON.stringify(detail)}`);
}
const near = (a: readonly number[], b: readonly number[], eps = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= eps);

function grow(tree: ModelTree, parent: NodeId, op: ModelOp, label: string): [ModelTree, NodeId] {
  const [reserved, id] = reserveId(tree);
  const next = withChild(reserved, parent, { id, op, label, fingerprint: null });
  return [jumped(next, id), id];
}

const root = newTree("k", { kind: "primitive", primitive: "box", dx: 20, dy: 10, dz: 6 } as never, "Box", null);
const [withFillet, fillet] = grow(root, ROOT, { kind: "fillet", edges: [1], size: 1 } as ModelOp, "fillet");
const set: ModelOp = { kind: "setOrigin", point: [10, 5, 0], turn: [0, 0, 90] } as ModelOp;
const [tree, origin] = grow(withFillet, fillet, set, "origin");

// A frame on the box's +X face (x = 10) before the step: origin [10, 0, 3], W along +X.
const onFace: Workplane = { source: "face", origin: [10, 0, 3], turn: [0, 90, 0] };
const moved = workplaneThroughOrigin(onFace, tree, fillet, origin);
const pose = setOriginPose([10, 5, 0], [0, 0, 90]);
check("the frame's origin moves with the solid", near(moved.origin, applyPose(pose, [10, 0, 3]), 1e-9), moved);
// Its W axis turns with the solid too: +X becomes +Y under a quarter turn about Z.
const w = (plane: Workplane) => { const m = framePose(plane).m; return [m[2], m[5], m[8]]; };
check("and its W turns with it", near(w(moved), [0, 1, 0], 1e-9), w(moved));
check("the frame keeps its source", moved.source === "face");
const back = workplaneThroughOrigin(moved, tree, origin, fillet);
check("Undo past the step takes it back", near(back.origin, onFace.origin, 1e-9) && near(w(back), w(onFace), 1e-9), back);
check("no Set origin step between two steps: the same plane", workplaneThroughOrigin(onFace, tree, ROOT, fillet) === onFace);
check("the global frame never moves", workplaneThroughOrigin(GLOBAL_WORKPLANE, tree, fillet, origin) === GLOBAL_WORKPLANE);

// An edited Set origin on a branch beside the first: from one to the other is the difference.
const edited: ModelOp = { kind: "setOrigin", point: [10, 5, 0], turn: [0, 0, 0] } as ModelOp;
const [branched, other] = grow(tree, fillet, edited, "origin");
const between = originPoseBetween(branched, origin, other);
// A point of the solid before both steps: through the first step, then `between`, lands where the second step puts it.
const p: [number, number, number] = [1, 2, 3];
check("between two branches the pose undoes one step and does the other", !!between && near(applyPose(between, applyPose(pose, p)), applyPose(setOriginPose([10, 5, 0], [0, 0, 0]), p), 1e-9), between);

if (failed) {
  console.error(`model-set-origin: ${failed} failed`);
  process.exit(1);
}
console.log("model-set-origin: all passed");
