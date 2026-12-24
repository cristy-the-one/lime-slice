/**
 * DE4 (docs/plan-direct-edit.md). Delete face: the picked faces are taken off and the ones around them close the gap. The
 * kernel takes the rest of a hole, pocket, boss, slot or step along where a face cannot go alone, and the step names what
 * went, so the readout and History can say it.
 */
import { registerContextAction } from "../../context-bar";
import { selectedFaces } from "../../model-blend";
import { deleteFacesOp } from "../../model-request";
import { setDeleteFaceReason } from "../command-reasons";
import { state } from "../state";
import { applyOp } from "./apply";
import { readout } from "./pick";
import { S } from "./shared";
import { openModelTool } from "../../ui/model-chrome";
import { viewed } from "./view";

/** Why Delete face cannot run on what is picked, or null. */
export function deleteFaceReason(): string | null {
  if (state.stage !== "model") return "Delete face is in Model.";
  const solid = viewed();
  if (!solid) return "Open a solid to delete a face.";
  if (selectedFaces(S.picks).length === 0) return "Pick a face to delete.";
  if (openModelTool()) return "Close the open tool to delete a face.";
  if (!solid.editable) return "This part has no solid to edit.";
  return S.busy || S.jumping ? "Wait for the step being built." : null;
}

/** The command, the Delete key and the selection bar. */
export async function deletePickedFaces(): Promise<void> {
  const why = deleteFaceReason();
  if (why) {
    readout(why);
    return;
  }
  const faces = selectedFaces(S.picks);
  await applyOp(deleteFacesOp(faces), faces.length === 1 ? "Deleting the face…" : `Deleting ${faces.length} faces…`);
}

export function bindDeleteFace(): void {
  setDeleteFaceReason(deleteFaceReason);
}

registerContextAction({
  id: "delete-face",
  label: "Delete",
  when: ["flat-face", "faces", "cylinder", "curved"],
  order: 90,
  tip: "Take this off: a round, a chamfer, or the whole hole, pocket or boss. The faces around close the gap",
  command: "model-delete-face",
  run: () => void deletePickedFaces(),
});
