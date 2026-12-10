/**
 * Set origin (docs/plan-kicad-parts.md D7): a Model step that moves and turns a solid inside its own frame. `point`
 * becomes 0, 0, 0, then the solid turns by `turn`, degrees about X, then Y, then Z, about that new origin, the order
 * every turn uses (`eulerOrient`, and the kernel's `build_set_origin`). The shape does not change.
 */
import { eulerOrient, matMul, type Mat3 } from "./mesh-place.ts";
import { applyPose, inversePose, thenPose, type Affine } from "./model-space.ts";
import { isGlobalFrame, workplaneIn, type Workplane } from "./workplane.ts";
import { pathTo, type ModelTree, type NodeId } from "./model-tree.ts";

type Vec3 = [number, number, number];

/** Why Set origin cannot run on a member of an assembly: one Model step would move Pose's data too, with two undo stacks for one act. */
export const SET_ORIGIN_MEMBER = "Set origin moves a part's own frame; in an assembly, turn the assembly in Pose instead.";

/** A Set origin's probe: it moves the frame, so there is nothing for the kernel to judge. */
export const SET_ORIGIN_FITS = "This origin fits: the part moves and turns in its own frame, and its shape stays.";

/** A Set origin that names the frame the part already has. */
export const SET_ORIGIN_NOTHING = "Set origin needs a new origin or a turn: 0, 0, 0 with no turn changes nothing.";

/** The pose a Set origin step applies to every point of the solid: q = R · (p − point). */
export function setOriginPose(point: readonly number[], turn: readonly number[]): Affine {
  const m = eulerOrient(turn[0] ?? 0, turn[1] ?? 0, turn[2] ?? 0);
  const p: Vec3 = [point[0] ?? 0, point[1] ?? 0, point[2] ?? 0];
  const t: Vec3 = [
    -(m[0] * p[0] + m[1] * p[1] + m[2] * p[2]),
    -(m[3] * p[0] + m[4] * p[1] + m[5] * p[2]),
    -(m[6] * p[0] + m[7] * p[1] + m[8] * p[2]),
  ];
  return { m, t };
}

/** A box's eight corners through a Set origin step, as the box round them: exact for a turn by quarter turns. */
export function setOriginBox(box: { min: readonly number[]; max: readonly number[] }, point: readonly number[], turn: readonly number[]): { min: Vec3; max: Vec3 } {
  const pose = setOriginPose(point, turn);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner += 1) {
    const at = applyPose(pose, [corner & 1 ? box.max[0]! : box.min[0]!, corner & 2 ? box.max[1]! : box.min[1]!, corner & 4 ? box.max[2]! : box.min[2]!]);
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis]!, at[axis]!);
      max[axis] = Math.max(max[axis]!, at[axis]!);
    }
  }
  return { min, max };
}

const transpose = (m: Mat3): Mat3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/**
 * The turn the Set origin steps between node `a` and node `b` put on the solid: `b`'s mesh is this turn of `a`'s, plus a
 * move. Up from `a` to the step both descend from, each step is undone; down to `b`, each is done in order. Null when no
 * Set origin step turns on the way, so a commit without one leaves the print layout exactly as it was.
 */
export function originTurnBetween(tree: ModelTree, a: NodeId, b: NodeId): Mat3 | null {
  const up = pathTo(tree, a);
  const down = pathTo(tree, b);
  const common = new Set(up);
  const meet = [...down].reverse().find((id) => common.has(id));
  const below = (path: NodeId[]) => (meet === undefined ? path : path.slice(path.indexOf(meet) + 1));
  const turnOf = (id: NodeId): Mat3 | null => {
    const op = tree.nodes.get(id)?.op;
    return op?.kind === "setOrigin" && op.turn.some((value) => value !== 0) ? eulerOrient(op.turn[0], op.turn[1], op.turn[2]) : null;
  };
  let total: Mat3 | null = null;
  // Up from `a`: the nearest step first, each undone (its turn transposed).
  for (const id of below(up).reverse()) {
    const turn = turnOf(id);
    if (turn) total = total ? matMul(transpose(turn), total) : transpose(turn);
  }
  // Down to `b`: each step in order.
  for (const id of below(down)) {
    const turn = turnOf(id);
    if (turn) total = total ? matMul(turn, total) : turn;
  }
  return total;
}

/**
 * The whole move the Set origin steps between node `a` and node `b` put on the solid's frame, turn and move: a point of
 * `a`'s solid is at `applyPose(pose, p)` in `b`'s. Up from `a` each step is undone, down to `b` each is done, as
 * `originTurnBetween` walks them. Null when no Set origin step lies between them.
 */
export function originPoseBetween(tree: ModelTree, a: NodeId, b: NodeId): Affine | null {
  if (a === b) return null;
  const up = pathTo(tree, a);
  const down = pathTo(tree, b);
  const common = new Set(up);
  const meet = [...down].reverse().find((id) => common.has(id));
  const below = (path: NodeId[]) => (meet === undefined ? path : path.slice(path.indexOf(meet) + 1));
  const poseOf = (id: NodeId): Affine | null => {
    const op = tree.nodes.get(id)?.op;
    return op?.kind === "setOrigin" ? setOriginPose(op.point, op.turn) : null;
  };
  let total: Affine | null = null;
  for (const id of below(up).reverse()) {
    const pose = poseOf(id);
    if (pose) total = total ? thenPose(total, inversePose(pose)) : inversePose(pose);
  }
  for (const id of below(down)) {
    const pose = poseOf(id);
    if (pose) total = total ? thenPose(total, pose) : pose;
  }
  return total;
}

/**
 * --- docs/plan-kicad-parts.md D7, section 17. A part's stored workplane after its solid moved from step `a` to step `b`:
 * a frame set before a Set origin step stays on the faces it was set on, so it moves with the solid; Undo past the
 * step takes it back. The global frame (none stored) is model space and does not move. The plane as it was when no Set
 * origin step lies between the two.
 */
export function workplaneThroughOrigin(plane: Workplane, tree: ModelTree, a: NodeId, b: NodeId): Workplane {
  if (isGlobalFrame(plane)) return plane;
  const pose = originPoseBetween(tree, a, b);
  return pose ? workplaneIn(plane, pose) : plane;
}

/**
 * --- docs/plan-kicad-parts.md D7. The plate's orient once the plate takes a solid that Set origin steps turned by `turn`
 * (`originTurnBetween`): the old orient with the turn undone, so the part lies on the bed exactly as it did. Set origin
 * moves the part's own frame, the frame a file is written in; the print layout does not move.
 */
export function orientAfterOrigin(orient: Mat3, turn: Mat3 | null): Mat3 {
  return turn ? matMul(orient, transpose(turn)) : orient;
}

/** Every point of a flat x, y, z list through a Set origin step, as a new list. */
export function setOriginPositions(positions: ArrayLike<number>, point: readonly number[], turn: readonly number[]): Float32Array {
  const pose = setOriginPose(point, turn);
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const at = applyPose(pose, [positions[i]!, positions[i + 1]!, positions[i + 2]!]);
    out[i] = at[0]!;
    out[i + 1] = at[1]!;
    out[i + 2] = at[2]!;
  }
  return out;
}
