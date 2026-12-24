/** DE3: what a drag of a face does (Pull, Turn or Move), and the kernel and tree behind Turn and Move. */
import { readFeature } from "../../interact/feature-move";
import { faceTable } from "../../interact/face-table";
import { matchFaces } from "../../model-edit";
import { faceFeatureRequest } from "../../model-request";
import type { ModelOp } from "../../model-tree";
import { prefs } from "../../prefs";
import { modelCardOpen, openModelTool } from "../../ui/model-chrome";
import { stressPicking } from "../../ui/stress.ts";
import { FACE_ACTIONS, type FaceAction, mountFaceDrag } from "../face-drag";
import { fx } from "../fx";
import { sketchOccupiesView } from "../sketch";
import { state } from "../state";
import { cancelEdit } from "./edit";
import { applyEdge, beginEdgeEdit, commitEdgeEdit, probeEdge } from "./edge-tool";
import { treeOf } from "./edges";
import { treeCall } from "./engine";
import { currentParams } from "./parameters";
import { about, readout } from "./pick";
import { S } from "./shared";
import { setMode } from "./tree";
import { openPose, viewed } from "./view";

/** What a drag of a face does: the button lit beside Face. */
export function faceAction(): FaceAction {
  const saved = prefs.get("lime-slice-model-face-drag") as FaceAction;
  return FACE_ACTIONS.includes(saved) ? saved : "pull";
}

export function paintFaceAction() {
  const action = faceAction();
  for (const button of document.querySelectorAll<HTMLElement>("#modelFaceDrag [data-face-drag]")) {
    const on = button.dataset.faceDrag === action;
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("on", on);
  }
}

const SAYS: Record<FaceAction, string> = {
  pull: "Drag a face to pull or push it.",
  turn: "Drag a face near one side to turn it: that side goes, the one across stays.",
  move: "Drag a hole, a pocket or a boss to move it over the part.",
};

/** Pull, Turn or Move: from now on every drag of a face does that. The commands turn Face on with it. */
export function chooseFaceDrag(action: FaceAction) {
  // A box open for the choice before belongs to that one.
  if (S.faceDrag?.holding()) S.faceDrag.end();
  S.endPullDrag?.();
  prefs.set("lime-slice-model-face-drag", action);
  paintFaceAction();
  if (document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") setMode("face");
  S.syncPullDrag?.();
  S.faceDrag?.sync();
  readout(SAYS[action]);
}

/** Faces turn or move under the pointer in Face mode, while no other tool is using the view and the solid can be edited. */
export function faceArmed(): boolean {
  if (faceAction() === "pull" || document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") return false;
  return state.stage === "model" && !openModelTool() && !modelCardOpen() && !stressPicking() && !sketchOccupiesView() && !(S.lens && !S.editing) && !!viewed()?.editable && !S.busy && !S.jumping;
}

/** The step's face on the solid now showing. */
function matchedFace(op: ModelOp): number | null {
  const solid = viewed();
  if (!solid || (op.kind !== "turnFace" && op.kind !== "moveFeature")) return null;
  const middles = faceTable(solid.positions, solid.triangles);
  const rows = solid.faces.flatMap((face) => {
    const mid = middles.get(face.id)?.centre;
    return mid ? [{ id: face.id, areaMm2: face.areaMm2, mid }] : [];
  });
  return matchFaces(rows, [op.face], state.stepTolerance).picked[0] ?? null;
}

export function bindFaceDrag() {
  paintFaceAction();
  S.faceDrag = mountFaceDrag({
    stage: () => state.stage,
    armed: faceArmed,
    action: faceAction,
    solid: viewed,
    async feature(face) {
      const at = S.open;
      const node = viewed()?.id;
      if (!at || node == null) return { reason: "Nothing is open." };
      return readFeature(await treeCall(at.key, node, faceFeatureRequest(at.key, node, face)));
    },
    pose: openPose,
    highlight(picks) {
      fx.model?.highlight([...picks]);
    },
    restoreHighlight() {
      fx.model?.highlight(S.picks);
    },
    readout,
    said: () => document.querySelector("#modelReadout")?.textContent ?? "",
    about() {
      const solid = viewed();
      return solid ? about(solid) : "";
    },
    probe: probeEdge,
    apply: applyEdge,
    beginEdit: beginEdgeEdit,
    commitEdit: commitEdgeEdit,
    abortEdit() {
      if (S.editing?.edgeOp) cancelEdit();
    },
    editing: () => !!S.editing?.edgeOp,
    matchedFace,
    nodeOp: (node) => treeOf(S.open)?.nodes.get(node)?.op ?? null,
    view: () => fx.model ?? null,
    canvas: () => document.querySelector<HTMLCanvasElement>("#model"),
    setPreview(shape) {
      fx.model?.setPreview(shape);
    },
    setMoveGhost(positions) {
      fx.model?.setGhost(positions && positions.length > 0 ? { kind: "soup", positions } : null);
    },
    ray: (x, y) => fx.model?.pointerRay(x, y) ?? { origin: [0, 0, 0], direction: [0, 0, -1] },
    params: () => currentParams(),
    current: () => treeOf(S.open)?.current ?? null,
  });
  S.faceDrag.sync();
}
