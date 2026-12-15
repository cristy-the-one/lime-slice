/** The open part's pose in model space: the Position row and its Reset, and assemblies that follow a parameter. */
import { IDENTITY_POSE, isIdentity, placeFields, type Affine, type ObjectFrame } from "../../model-space";
import { markProjectDirty } from "../../project-dirty";
import { refreshModelGhost } from "../../ui/model-chrome";
import { syncModelPosition } from "../../ui/model-history";
import { lookPoseChanged } from "../../ui/model-look";
import { modelPoseOf, withModelPose } from "../../plate";
import { beginEdit, flushEdit, markModelEdit } from "../history";
import { shownTurnFor } from "../pose-move";
import { fx } from "../fx";
import { session, state } from "../state";
import type { Params } from "../../modeling/expr.ts";
import { readAssemblies, resolveForParameters } from "../../assembly";
import { assemblyOfObject, followAssemblyMove, springParamLines, syncAssemblyView, takeSpringLine } from "../assemblies.ts";
import { readout } from "./pick";
import { S } from "./shared";
import { currentParams } from "./parameters";
import { objectPose, openPose, pivotOf, refreshModelContext, viewFrame } from "./view";
import { openObject } from "./workplane";

/** --- Assemblies M3. Each assembly that reads a changed parameter is solved again, and its members move in model space. */
export function followAssemblyPoses(before: Params) {
  if (session.assemblies.length === 0) return;
  const live = readAssemblies(session.assemblies, state.plate.objects);
  const followed = resolveForParameters(live, (id) => {
    const obj = state.plate.objects.find((item) => item.id === id);
    return obj ? modelPoseOf(obj) : undefined;
  }, before, currentParams());
  session.assemblies = followed.assemblies;
  if (followed.moved.length === 0) return;
  for (const { object, pose } of followed.moved) state.plate = withModelPose(state.plate, object, pose);
  // A parameter that closes a seated spring past its stop is not clamped back (the number is the person's): the readout
  // says so, the sentence MCP's model_params gives in assemblyErrors.
  void springParamLines().then((lines) => { if (lines.length) readout(lines.join(" ")); });
  syncAssemblyView();
  if (S.open && followed.moved.some((row) => row.object === S.open!.objectId)) {
    fx.model?.setPose(openPose());
    lookPoseChanged();
    refreshModelGhost();
  }
  refreshModelContext();
}

/** The open part stands at `pose` in model space, and the view, the grey parts and the ghost follow. */
function putPose(objectId: string, pose: Affine) {
  const framed = !isIdentity(viewFrame());
  state.plate = withModelPose(state.plate, objectId, pose);
  // --- Assemblies M5. The root carries its assembly (D9); a member keeps where it was put, as its new offset.
  // --- M10. A part open in its own frame stays put, and the others move the opposite way.
  if (followAssemblyMove(objectId, pose) || framed || !isIdentity(viewFrame())) refreshModelContext();
  // A seated spring that stopped or refused the move (docs/plan-spring.md §3) says so; the part stands where it was let.
  const springLine = takeSpringLine();
  if (springLine) readout(springLine);
  fx.model?.setPose(openPose());
  lookPoseChanged();
  refreshModelGhost();
  markProjectDirty();
}

/** --- Assemblies M11. The open part's frame, for the Position row and Set origin: null for a part in no assembly. */
export function placeFrame(): ObjectFrame | null {
  const obj = openObject();
  return obj && assemblyOfObject(obj.id) ? obj.frame ?? "model" : null;
}

/** The Position row, from the pose the plate object holds and the solid's own box, read once per solid. */
export function syncPosition() {
  const pose = objectPose();
  const near = S.open ? shownTurnFor(S.open.objectId, pose) : undefined;
  syncModelPosition(S.open ? placeFields(pose, pivotOf(S.open.solid), near) : null, isIdentity(pose), placeFrame());
}

/** The Position row's Reset: back to where the file put the part, as one step, which Prepare undo takes back. */
export function resetPose() {
  const at = S.open;
  if (!at || S.busy || S.jumping || isIdentity(objectPose())) return;
  beginEdit();
  putPose(at.objectId, IDENTITY_POSE);
  flushEdit();
  markModelEdit();
  syncPosition();
}
