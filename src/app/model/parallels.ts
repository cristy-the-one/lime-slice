import { lastEdge, matchingParallels } from "../../model-select";
import { edgeMode, openModelTool } from "../../ui/model-chrome";
import { MODEL_BUILDING, modelActionsEnabled } from "./actions";
import { S } from "./shared";
import { viewed } from "./view";

// The palette, button and click handler all check the same selection.
// Avoid scanning every edge on each repaint while a blend size changes.
const matches = new WeakMap<typeof S.picks, { solid: ReturnType<typeof viewed>; ids: number[] | null }>();

export function parallelMatches() {
  const solid = viewed();
  if (!solid || lastEdge(S.picks) === null) return null;
  const cached = matches.get(S.picks);
  if (cached?.solid === solid) return cached.ids;
  const ids = matchingParallels(solid.edges, solid.seams, S.picks);
  matches.set(S.picks, { solid, ids });
  return ids;
}

export function parallelReason(): string | null {
  const tool = openModelTool();
  if (!modelActionsEnabled()) return MODEL_BUILDING;
  if (S.lens && !S.editing) return "Return to the latest step or edit this step first.";
  if (!viewed()) return "Open a solid first.";
  if (tool !== "fillet" && tool !== "chamfer") return "Open Fillet or Chamfer first.";
  if (edgeMode() !== "picked") return "Switch to picked edges first.";
  const ids = parallelMatches();
  if (!ids) return "Pick a straight edge to match.";
  return ids.length ? null : "No more parallel edges of the same length.";
}

// Keep the expansion local to the exact selection and feature being edited.
// A new pick or a rebuilt solid invalidates it without retaining either mesh.
const parallelSteps = new WeakMap<typeof S.picks, {
  tool: ReturnType<typeof openModelTool>; solid: ReturnType<typeof viewed>; undo?: typeof S.picks; redo?: typeof S.picks;
}>();

export function rememberParallels(before: typeof S.picks, after: typeof S.picks) {
  const context = { tool: openModelTool(), solid: viewed() };
  parallelSteps.set(after, { ...context, undo: before });
  parallelSteps.set(before, { ...context, redo: after });
}

export function parallelStep() {
  const step = parallelSteps.get(S.picks);
  return step && step.tool === openModelTool() && edgeMode() === "picked" &&
    step.solid === viewed() ? step : null;
}
