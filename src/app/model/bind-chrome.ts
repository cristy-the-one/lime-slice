/** The Model view's binders for this area: called once, in order, by bindModelView. */
import type { EdgeAction } from "../../interact/edge-drag";
import { chooseEdgeDrag } from "./edge-tool";
import { chooseFaceDrag } from "./face-tool";
import type { FaceAction } from "../face-drag";
import { mountContextBar } from "../../context-bar-ui";
import { unionBox } from "../../measure";
import { printFrame } from "../../model-check.ts";
import { PROBE_WAIT_MS } from "../../model-feasibility";
import { isFeatureTool } from "../../model-features";
import { throughLength } from "../../model-hole";
import { primitiveBounds } from "../../model-primitive";
import { isRepeatTool, repeatSourceIds, setRepeatSources } from "../../model-repeat";
import { applyPose, boxUnder, inversePose, isIdentity, thenPose, turnDir } from "../../model-space";
import { toSolidOp } from "../../model-solid-op";
import { type LetteringOp, ROOT } from "../../model-tree";
import { type ModelPick } from "../../model-view";
import { meshToModel, modelPoseOf } from "../../plate";
import { holeMarks, holeSizeRefusal, holesInModel } from "../../sketch/holes.ts";
import { parallelMatches, parallelReason, parallelStep, rememberParallels } from "./parallels";
import { mountModelChrome, onModelSelection, openModelTool, syncModelChrome } from "../../ui/model-chrome";
import { paintRepeatSources } from "../../ui/model-history";
import { splitPrintHistory, splitPrintStep } from "../../ui/split-print.ts";
import { endStressPick, stressOpen, stressUndoState, takeStressRedo, takeStressUndo } from "../../ui/stress.ts";
import { printOrient } from "../../workplane";
import { livePlate, openMeshPicker, pickAddedMesh } from "../files";
import { fx } from "../fx";
import { sketchHistoryButtons, sketchOccupiesView, sketchRedo, sketchUndo } from "../sketch";
import { state } from "../state";
import { modelActionsEnabled } from "./actions";
import { applyOp, applyTool } from "./apply";
import { installNurbsStub } from "./nurbs-tool";
import { sewOp, thickenOp } from "../../model-request";
import { gearsInTree, type WorldGear } from "../../gear-pair";
import { solveSprings, springParamsOfTree } from "../../pose-springs";
import { liveAssemblies } from "../assemblies";
import { modelTrees } from "../model-trees";
import { newSolidInView, plateBoxes } from "./create";
import { blendTarget, edgeStepChoices, editUntouched, paintBlendHighlight, refreshStepEdges, treeOf } from "./edges";
import { cancelEdit } from "./edit";
import { stepFileName } from "./export";
import { curvedKind, featureNow, oneFeatureFace, paintTextAnchor } from "./features";
import { drillAxis, holeSeat, shellSeat, splitLegal, splitState } from "./geometry";
import { notATool, sayJoin, solidObject } from "./join";
import { holeSizesNow } from "./ops";
import { currentParams } from "./parameters";
import { about, onPick, paintContextBar, readout } from "./pick";
import { placeFrame } from "./place";
import { scheduleProbe, sendPending } from "./probe";
import { repeatNow } from "./repeat";
import { editJoinGhost } from "./run-edit";
import { userFontIdsOfTrees } from "./save";
import { S } from "./shared";
import { selectedEdges } from "../../model-blend";
import { syncEdgeBadges } from "./surface-tools";
import { setMode, step } from "./tree";
import { syncUndo } from "./undo";
import { isMeshPart, openMeshInModel } from "./open-mesh";
import { treeCall } from "./engine";
import { boxOf, frameModel, ghostId, inView, openBox, openPose, present, refreshModelContext, viewFrame, viewed } from "./view";
import { cancelWorkplane, endWorkplane, faceWorkplane, plateObjectOpen, printWUp, sameMat, workplaneMoved, workplaneOfOpen, workplaneStep } from "./workplane";

const plateObject = (id: string) => state.plate.objects.find((item) => item.id === id);

/** The readout says why the sketch holes' sizes cannot drill, so it is put back once they can. */
let holeRefused = false;

function setParallelPicks(picks: ModelPick[]) {
  S.measureSeq++;
  S.picks = picks;
  syncEdgeBadges(selectedEdges(picks));
  paintBlendHighlight();
  syncModelChrome(S.picks);
  S.edgeDrag?.picksChanged();
  syncUndo();
  const count = selectedEdges(S.picks).length;
  readout(count + (count === 1 ? " edge selected." : " edges selected."));
}

export function bindToolbar() {
  // --- P3 context bar ---
  mountContextBar({ project: (at) => fx.model?.projectPoint(at) ?? null });
  document.querySelector("#modelEdgesParallel")?.addEventListener("click", () => {
    if (parallelReason()) return;
    const matches = parallelMatches();
    if (!matches?.length) return;
    // Keep the handle on the original pick.
    const expanded = [...matches.map(index => ({ kind: "edge" as const, index })), ...S.picks];
    rememberParallels(S.picks, expanded);
    setParallelPicks(expanded);
  });
  onModelSelection(() => paintContextBar());
  fx.model?.onPick((pick: ModelPick | null, shift: boolean, at: { x: number; y: number }) => void onPick(pick, shift, at));
  document.querySelector("#modelPickFace")?.addEventListener("click", () => setMode("face"));
  document.querySelector("#modelPickEdge")?.addEventListener("click", () => setMode("edge"));
  for (const button of document.querySelectorAll<HTMLElement>("#modelFaceDrag [data-face-drag]")) {
    button.addEventListener("click", () => chooseFaceDrag(button.dataset.faceDrag as FaceAction));
  }
  for (const button of document.querySelectorAll<HTMLElement>("#modelEdgeDrag [data-edge-drag]")) {
    button.addEventListener("click", () => chooseEdgeDrag(button.dataset.edgeDrag as EdgeAction));
  }
  document.querySelector("#modelApply")?.addEventListener("click", () => void applyTool());
  document.querySelector("#modelSheetThickenGo")?.addEventListener("click", () => {
    if (!modelActionsEnabled()) return;
    const input = document.querySelector<HTMLInputElement>("#modelSheetThickenMm");
    const thickness = Number(input?.value ?? 2);
    if (!(thickness > 0) || !Number.isFinite(thickness)) {
      readout("Enter a positive wall thickness in mm to thicken this sheet.");
      return;
    }
    void applyOp(thickenOp(thickness), `Thickening sheet to ${thickness} mm…`);
  });
  document.querySelector("#modelSheetSewGo")?.addEventListener("click", () => {
    if (!modelActionsEnabled()) return;
    void applyOp(sewOp({ capPlanar: true, makeSolid: true }), "Capping & sewing sheet into a solid…");
  });
  document.querySelector("#modelStep")?.addEventListener("click", () => {
    if (!modelActionsEnabled()) return;
    void import("../export-dialog.ts").then(({ showExport }) => {
      showExport({
        scope: "part",
        format: "step",
        explicitFormat: true,
        objectId: state.plate.selectedId ?? undefined,
        fileName: stepFileName(state.mesh?.name ?? "solid"),
      });
    });
  });
  // While Workplane is open, Undo and Redo step its moves; the solid's history waits until it closes.
  document.querySelector("#modelUndo")?.addEventListener("click", () => {
    // --- S2: an open sketch has its own undo, separate from the solid. ---
    if (sketchHistoryButtons()) {
      sketchUndo();
      return;
    }
    if (stressOpen() && !openModelTool() && stressUndoState().undo) {
      takeStressUndo();
      return;
    }
    // --- Split to print: while the card is open, Undo steps its cuts, a drag at a time; the solid's history waits.
    if (splitPrintHistory()) {
      splitPrintStep("undo");
      return;
    }
    if (!modelActionsEnabled()) return;
    const picks = parallelStep()?.undo;
    if (picks) return setParallelPicks(picks);
    if (openModelTool() === "workplane") workplaneStep("undo");
    else void step("undo");
  });
  document.querySelector("#modelRedo")?.addEventListener("click", () => {
    if (sketchHistoryButtons()) {
      sketchRedo();
      return;
    }
    if (stressOpen() && !openModelTool() && stressUndoState().redo) {
      takeStressRedo();
      return;
    }
    if (splitPrintHistory()) {
      splitPrintStep("redo");
      return;
    }
    if (!modelActionsEnabled()) return;
    const picks = parallelStep()?.redo;
    if (picks) return setParallelPicks(picks);
    if (openModelTool() === "workplane") workplaneStep("redo");
    else void step("redo");
  });
  document.querySelector("#modelResetView")?.addEventListener("click", (ev) => frameModel((ev as MouseEvent).shiftKey));
  document.querySelector("#modelEmptyNew")?.addEventListener("click", () => {
    document.querySelector<HTMLButtonElement>("#modelToolNew")?.click();
    // The card hides with its button: focus goes on to the primitive picked.
    document.querySelector<HTMLButtonElement>('#modelPrim [aria-checked="true"]')?.focus();
  });
  document.querySelector("#modelEmptyOpen")?.addEventListener("click", () => (state.plate.objects.length > 0 ? pickAddedMesh() : openMeshPicker()));
  document.querySelector("#modelEmptyOpenMesh")?.addEventListener("click", () => void openMeshInModel());
}

export function bindChrome() {
  installNurbsStub();
  mountModelChrome({
    clearSelection() {
      if (S.lens && !S.editing && S.open) {
        present(S.open.solid, about(S.open.solid));
        return;
      }
      S.picks = [];
      paintBlendHighlight();
      syncEdgeBadges([]);
      syncModelChrome([]);
      const solid = viewed();
      if (solid) readout(`${about(solid)} Pick a face or an edge.`);
    },
    split() {
      return splitState();
    },
    splitLegal() {
      return splitLegal();
    },
    usedFontIds() {
      return userFontIdsOfTrees();
    },
    paramsChanged(typed) {
      syncEdgeBadges(selectedEdges(S.picks));
      if (openModelTool()) endStressPick();
      // --- F4. The draft lives only while the Hole panel is the points layout. ---
      if (S.sketchHoleDraft && openModelTool() !== "hole" && !S.holdSketchHoles) S.sketchHoleDraft = null;
      // A size that cannot drill is said here, and nothing is sent for the engine to refuse.
      const holeRefusal = S.sketchHoleDraft && openModelTool() === "hole" ? holeSizeRefusal(holeSizesNow()) : null;
      if (holeRefusal) {
        readout(holeRefusal);
        holeRefused = true;
      } else if (holeRefused) {
        holeRefused = false;
        const shown = viewed();
        if (shown) readout(about(shown));
      }
      // Workplane closed while a typed move was settling: that move is its step now, before Undo means the solid again.
      if (S.wpBefore && openModelTool() !== "workplane") endWorkplane();
      if (ghostId() !== S.ghosted) refreshModelContext();
      sayJoin();
      // --- A5. Outline the step's edges, and ask the engine when the step or the filter changed. ---
      void refreshStepEdges();
      scheduleProbe(typed ? PROBE_WAIT_MS : 0);
      syncUndo();
      // P1/P2. A tool opening or closing arms or disarms the face push and the edges: closed with Esc or
      // Cancel, nothing else would wake the push before the next click.
      S.syncPullDrag?.();
      S.edgeDrag?.sync();
      // --- S2 sketch ---
      S.sketchUi?.sync();
    },
    probeNow() {
      if (!S.pendingProbe) return;
      window.clearTimeout(S.probeTimer);
      sendPending();
    },
    solidBox() {
      return openBox();
    },
    // --- A7 model check ---
    // --- D13. The check reads the part as it prints: the plate's turn and scale, lowered to the bed.
    checkSource() {
      const solid = viewed();
      const shown = solid ? state.plate.objects.find((item) => item.id === S.open?.objectId) : undefined;
      if (solid && shown && solid.positions.length >= 9) {
        const printed = printFrame(solid.positions, shown.orient, shown.partScale);
        return { positions: printed.positions, toModel: thenPose(printed.toSource, openPose()) };
      }
      const obj = state.plate.objects.find((item) => item.id === state.plate.selectedId);
      if (obj && obj.sourcePos.length >= 9) {
        const printed = printFrame(obj.sourcePos, obj.orient, obj.partScale);
        return { positions: printed.positions, toModel: thenPose(printed.toSource, inView(meshToModel(obj))) };
      }
      return null;
    },
    edgePoints(edge) {
      const points = viewed()?.edges.find((item) => item.id === edge)?.points;
      const pose = openPose();
      if (!points || isIdentity(pose)) return points ?? null;
      const out = new Float32Array(points.length);
      for (let i = 0; i + 2 < points.length; i += 3) out.set(applyPose(pose, [points[i]!, points[i + 1]!, points[i + 2]!]), i);
      return out;
    },
    holeAxis() {
      return drillAxis();
    },
    holeSeat,
    throughLength(origin, dir) {
      const solid = viewed();
      if (!solid) return null;
      // In the solid's own frame, from its own box, read once per solid, as the kernel measures it.
      const back = inversePose(openPose());
      return throughLength(boxOf(solid.positions), applyPose(back, origin), turnDir(back, dir));
    },
    // --- F4. The cylinders for the points H snapped. ---
    sketchHoleView() {
      const draft = S.sketchHoleDraft;
      if (!draft) return null;
      const sizes = holeSizesNow();
      const pose = openPose();
      const built = holesInModel({ sketch: draft.sketch, points: draft.points, pose, sizes });
      if (!("op" in built)) return null;
      const solid = viewed();
      const marks = holeMarks(toSolidOp(built.op, pose), pose, (origin, axis) => {
        if (!solid) return sizes.depth;
        const back = inversePose(pose);
        return throughLength(boxOf(solid.positions), applyPose(back, origin), turnDir(back, axis)) ?? sizes.depth;
      });
      return { marks };
    },
    placeFrame,
    // Ctrl-click: the camera stays. Selecting here would frame the object it opens, as a first look does.
    openObject: (id) => {
      S.keepViewFor = id;
      fx.selectPlateObject?.(id);
    },
    frameObject: (id) => {
      const target = id ?? S.open?.objectId ?? state.plate.selectedId;
      // The first click of the double-click kept the camera; this one asks for the frame.
      S.keepViewFor = null;
      if (target) fx.framePlateObject?.(target);
    },
    alignChoices() {
      const at = S.open;
      return at ? livePlate().filter((obj) => obj.id !== at.objectId && obj.sourcePos.length >= 9).map((obj) => ({ id: obj.id, name: obj.name })) : [];
    },
    objectName(id) {
      return livePlate().find((obj) => obj.id === (id ?? S.open?.objectId))?.name ?? "";
    },
    workplane: workplaneOfOpen,
    workplaneMoved,
    workplaneCancel: cancelWorkplane,
    faceWorkplane,
    workplaneSet(plane) {
      endWorkplane();
      workplaneMoved(plane, "end");
    },
    editing: () => !!S.editing,
    printsWUp() {
      const obj = plateObjectOpen();
      return !obj || sameMat(state.orient, printOrient(obj.workplane));
    },
    printWUp,
    newSolidAt: (spec) => newSolidInView(spec),
    gearMates(onOpenSolid: boolean): WorldGear[] {
      // The card's gear is part of the open solid when it is fused onto it or is one of its steps being edited. That
      // solid's gears are one body with it, so none of them is a mate.
      const own = onOpenSolid || S.editing ? (S.open?.objectId ?? "") : "";
      const gears: WorldGear[] = [];
      for (const obj of livePlate()) {
        if (own && obj.id === own) continue;
        const tree = obj.modelTree ? modelTrees.get(obj.modelTree) : undefined;
        if (!tree) continue;
        gears.push(...gearsInTree(tree, inView(modelPoseOf(obj)), obj.id, obj.name));
      }
      return gears;
    },
    seatedSpringLength(): number | null {
      const id = S.open?.objectId;
      if (!id) return null;
      const poseOf = (memberId: string) => {
        const obj = state.plate.objects.find((item) => item.id === memberId);
        return obj ? modelPoseOf(obj) : undefined;
      };
      const springOf = (memberId: string) => {
        const obj = state.plate.objects.find((item) => item.id === memberId);
        const tree = obj?.modelTree ? modelTrees.get(obj.modelTree) : undefined;
        return springParamsOfTree(tree);
      };
      for (const assembly of liveAssemblies()) {
        if (!assembly.springs?.some((s) => s.spring === id)) continue;
        const solved = solveSprings(assembly, poseOf, springOf);
        const row = solved.springs.find((s) => s.spring === id);
        // Typed to 0.01 mm, a length at the stop would round under it and be refused: it is rounded up to the first
        // hundredth that prints.
        if (row) return Math.max(Math.round(row.length * 100) / 100, Math.ceil((row.stopLength + 1e-4) * 100) / 100);
      }
      return null;
    },
    frameNewSolid(spec) {
      const others = plateBoxes();
      const frame = viewFrame();
      fx.model?.frame(unionBox([primitiveBounds(newSolidInView(spec, others)), ...others.map((box) => boxUnder(box, frame))])!);
    },
    joinChoices() {
      const at = S.open;
      return at ? livePlate().filter((obj) => obj.id !== at.objectId && solidObject(obj)).map((obj) => ({ id: obj.id, name: obj.name })) : [];
    },
    joinGhost(id) {
      const obj = livePlate().find((item) => item.id === id);
      return obj ? { id, positions: obj.sourcePos, matrix: inView(meshToModel(obj)) } : null;
    },
    notATool(id) {
      const obj = plateObject(id);
      if (!obj) return;
      readout(notATool(obj));
      S.joinSaid = "";
    },
    toolRefusal(id) {
      const obj = plateObject(id);
      return obj && !solidObject(obj) ? notATool(obj) : null;
    },
    nothingOpen: () => !S.open && state.plate.objects.length > 0 && !sketchOccupiesView(),
    meshName(id) {
      const obj = plateObject(id);
      return obj && isMeshPart(obj) ? obj.name : null;
    },
    isSelected: (id) => id === state.plate.selectedId,
    editClosed: cancelEdit,
    editJoinGhost,
    parallelReason,
    editUnchanged: editUntouched,
    // --- A3 composite features ---
    pickedCurved: () => curvedKind(oneFeatureFace()),
    centreText() {
      S.textAnchor = null;
      S.featureMemo = null;
      paintTextAnchor();
    },
    featureView() {
      const current = openModelTool();
      if (!isFeatureTool(current)) return { note: null, pieces: null, frame: null, outward: null, letters: null, round: null };
      const expanded = featureNow(current);
      // --- Text with real fonts: the lettering step, in the solid's own frame, which the card draws as outlines.
      const letters = expanded.letters ? (toSolidOp(expanded.letters, openPose()) as LetteringOp) : null;
      // --- Text on a cylinder or a cone: the engine lays the letters out on the face under the anchor, on the solid on screen.
      const at = S.open;
      const tree = treeOf(at);
      const on = at && tree ? (S.lens ? { key: S.lens.key, node: S.lens.node } : { key: at.key, node: tree.current }) : null;
      const round = expanded.round && on ? { surface: expanded.round.surface, ...on } : null;
      return { note: expanded.note, pieces: expanded.pieces, frame: expanded.frame, outward: expanded.outward, letters, round };
    },
    // --- end A3 ---
    // --- A4 pattern and mirror ---
    repeatView() {
      const current = openModelTool();
      if (!isRepeatTool(current)) return { note: null, pieces: null, repeating: "" };
      const expanded = repeatNow(current);
      return { note: expanded.note, pieces: expanded.pieces, repeating: expanded.repeating };
    },
    seedRepeat() {
      const tree = treeOf(S.open);
      if (!tree || S.lens) setRepeatSources([]);
      else setRepeatSources(tree.current === ROOT ? [] : [tree.current]);
      paintRepeatSources(repeatSourceIds());
    },
    // --- end A4 ---
    // --- A5. The blend is built on the step on screen, and can take edges from it or a step above it. ---
    shownNode() {
      return blendTarget()?.node ?? null;
    },
    edgeSteps() {
      return edgeStepChoices();
    },
    // --- A2 shell ---
    shellSeat() {
      return shellSeat();
    },
    openSolid() {
      return viewed();
    },
    measurePart(id) {
      if (!id) {
        const solid = viewed();
        return solid && solid.positions.length >= 9 ? { positions: solid.positions, pose: openPose() } : null;
      }
      const obj = livePlate().find((item) => item.id === id);
      return obj && obj.sourcePos.length >= 9 ? { positions: obj.sourcePos, pose: inView(meshToModel(obj)) } : null;
    },
    async faceDistance(aFace, bFace) {
      const at = S.open;
      const tree = treeOf(at);
      if (!at || !tree) return null;
      const [key, node] = S.lens ? [S.lens.key, S.lens.node] : [at.key, tree.current];
      const body = await treeCall(key, node, { call: "distance", key, node, aKind: "face", aIndex: aFace, bKind: "face", bIndex: bFace });
      return typeof body.distanceMm === "number" ? body.distanceMm : null;
    },
    parameters: () => currentParams(),
  });
}
