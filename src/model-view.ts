import { state } from "./app/state";
import { wallThresholdMm } from "./measure-walls";
import type { ModelView } from "./model-view/types";
import type { ViewCtx } from "./model-view/ctx";
import { installScene } from "./model-view/scene";
import { installState } from "./model-view/state";
import { installMesh } from "./model-view/mesh";
import { installContext } from "./model-view/context";
import { installChrome } from "./model-view/chrome";
import { installGhost } from "./model-view/ghost";
import { installSplit } from "./model-view/split";
import { installFrame } from "./model-view/frame";
import { installPicking } from "./model-view/picking";
import { installEvents } from "./model-view/events";
import { installStress } from "./model-view/stress";
import { installSketch } from "./model-view/sketch";
import { installHandles } from "./model-view/handles";
import { installAspect } from "./model-view/aspect";
import { installLayout } from "./model-view/layout";
import { installSnap } from "./model-view/snap";
import { installGrab } from "./model-view/grab";
import { buildApi } from "./model-view/api";
export type { ModelPick, ModelSolid, ModelGhost, FacePointer, HandleDrag, ModelGrabHooks, EdgeKnobEvent, StressDraw, ModelView, SketchDraw, SketchViewPointer, SketchCameraCommand, SketchViewState } from "./model-view/types";

export function createModelView(canvas: HTMLCanvasElement): ModelView {
  const ctx = { canvas } as ViewCtx;
  ctx.wallMinMm = () => wallThresholdMm(state.profile.nozzleDiameter);
  // The hover outline is set up with the picking; what runs before that finds nothing to do.
  ctx.hoverRefresh = ctx.hoverTheme = ctx.hoverResize = ctx.hoverPaint = () => {};
  installScene(ctx);
  installState(ctx);
  installMesh(ctx);
  installContext(ctx);
  installChrome(ctx);
  installGhost(ctx);
  installSplit(ctx);
  installFrame(ctx);
  installPicking(ctx);
  installEvents(ctx);
  installStress(ctx);
  installSketch(ctx);
  installHandles(ctx);
  installAspect(ctx);
  installLayout(ctx);
  installSnap(ctx);
  installGrab(ctx);
  ctx.mountGrabListeners();
  return buildApi(ctx);
}
