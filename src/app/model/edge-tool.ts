/** The edge tool: the fillet/chamfer probe, apply, and its edit. */
import { viewRequest } from "../../model-mesh-quality";
import { matchEdges, replayChain } from "../../model-edit";
import { decodeSolid, type ParsedSolid } from "../../model-reply";
import { probeFromBody } from "../../model-feasibility";
import { type EdgeRef, type ModelOp, type NodeId, type Vec3 } from "../../model-tree";
import { probeRequest } from "../../model-request";
import { modelCardOpen, openModelTool } from "../../ui/model-chrome";
import { rowKey } from "../../model-history";
import { plainModelError } from "../../modeling/model-error";
import { sketchOccupiesView } from "../sketch";
import { state } from "../state";
import { stressPicking } from "../../ui/stress.ts";
import { S } from "./shared";
import { applyOp } from "./apply";
import { treeOf } from "./edges";
import { treeCall } from "./engine";
import { about } from "./pick";
import { runEdit } from "./run-edit";
import type { Body, Editing } from "./shared";
import { setMode, showNode } from "./tree";
import { syncUndo } from "./undo";
import { viewed } from "./view";
import { selectedEdges } from "../../model-blend";
import { mountEdgeDrag, type EdgeProbe } from "../edge-drag";
import { registerContextAction } from "../../context-bar";
import { EDGE_ACTIONS, type EdgeAction } from "../../interact/edge-drag";
import { readMover } from "../../interact/edge-move";
import { prefs } from "../../prefs";
import { setMoveEdgeReason } from "../command-reasons";
import { fx } from "../fx";
import { cancelEdit } from "./edit";
import { currentParams } from "./parameters";
import { readout } from "./pick";
import { openPose } from "./view";

/** What a drag of an edge does: the button lit beside Edge. */
export function edgeAction(): EdgeAction {
  const saved = prefs.get("lime-slice-model-edge-drag") as EdgeAction;
  return EDGE_ACTIONS.includes(saved) ? saved : "move";
}

function paintEdgeAction() {
  const action = edgeAction();
  for (const button of document.querySelectorAll<HTMLElement>("#modelEdgeDrag [data-edge-drag]")) {
    const on = button.dataset.edgeDrag === action;
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("on", on);
  }
}

/** Move, Tilt, Fillet or Chamfer: from now on every drag of an edge does that. The commands turn Edge on with it. */
export function chooseEdgeDrag(action: EdgeAction) {
  // A box open for the choice before belongs to that one.
  if (S.edgeDrag?.holding()) S.edgeDrag.end();
  prefs.set("lime-slice-model-edge-drag", action);
  paintEdgeAction();
  if (document.querySelector("#modelPickEdge")?.getAttribute("aria-pressed") !== "true") setMode("edge");
  S.edgeDrag?.sync();
  readout(action === "tilt" ? "Drag an edge near one end to tilt it: that end goes, the other stays." : `Drag an edge to ${action} it.`);
}

/** P2. Edges answer the pointer in Edge mode, while no other tool is using the view and the solid can be edited. */
export function edgeArmed(): boolean {
  if (document.querySelector("#modelPickEdge")?.getAttribute("aria-pressed") !== "true") return false;
  // --- S2: the edges wait while a sketch is open. ---
  return state.stage === "model" && !openModelTool() && !modelCardOpen() && !stressPicking() && !sketchOccupiesView() && !(S.lens && !S.editing) && !!viewed()?.editable && !S.busy && !S.jumping;
}

/** P2. Dry-run a fillet or chamfer on the solid on screen. The shape is drawn by the drag, not by the panel. */
export async function probeEdge(op: ModelOp): Promise<EdgeProbe & { shape: ParsedSolid | null }> {
  const at = S.open;
  const tree = treeOf(at);
  if (!at || !tree || state.stage !== "model") return { ok: false, error: "Nothing is open.", maxMm: null, shape: null };
  const node = S.editing?.edgeOp ? S.editing.parent : tree.current;
  const body = await treeCall(at.key, node, viewRequest(probeRequest(at.key, node, op, state.stepTolerance)));
  const view = probeFromBody(body);
  if (view?.phase === "done" && view.ok) {
    const decoded = body.preview && typeof body.preview === "object" ? decodeSolid(body.preview as Body) : null;
    const settled = body.settled as { offset?: Vec3; shortMm?: number } | undefined;
    return {
      ok: true,
      error: "",
      maxMm: null,
      shape: decoded && typeof decoded !== "string" ? decoded : null,
      ...(settled?.offset && settled.shortMm != null ? { settled: { offset: settled.offset, shortMm: settled.shortMm } } : {}),
    };
  }
  if (view?.phase === "done") {
    return {
      ok: false,
      error: plainModelError(view.error ?? "This does not fit.", op.kind),
      maxMm: view.maxMm ?? null,
      shape: null,
      ...(Array.isArray(body.nearest) ? { nearest: body.nearest as Vec3 } : {}),
    };
  }
  return { ok: false, error: "This does not fit.", maxMm: null, shape: null };
}

/** P2. Apply the drag as a new step. The id of the step now showing, or null when it did not land. */
export async function applyEdge(op: ModelOp): Promise<number | null> {
  const before = treeOf(S.open)?.current ?? null;
  const count = op.kind === "fillet" || op.kind === "chamfer" ? (op.edges.length === 1 ? "the edge" : `${op.edges.length} edges`) : "";
  const working = op.kind === "moveEdges" ? "Moving the edge…" : op.kind === "chamfer" ? `Chamfering ${count}…` : `Filleting ${count}…`;
  await applyOp(op, working);
  const after = treeOf(S.open)?.current ?? null;
  return after != null && after !== before ? after : null;
}

/**
 * P2. Show the step's parent and hold an edit of `node`, without opening the fillet or chamfer panel.
 * Tab, for a few seconds after a drag, is what asks for this.
 */
export async function beginEdgeEdit(node: NodeId, op: ModelOp): Promise<boolean> {
  const at = S.open;
  const tree = treeOf(at);
  if (!at || !tree || state.stage !== "model" || S.busy || S.jumping) return false;
  if (S.editing && !S.editing.edgeOp) return false;
  const parent = tree.nodes.get(node)?.parent;
  if (parent == null || !tree.nodes.has(parent)) return false;
  const from = tree.current;
  const run: Editing = {
    key: at.key,
    target: at.key,
    row: rowKey([], node),
    joins: [],
    node,
    parent,
    from,
    replay: replayChain(tree, node, from),
    op,
    edgeOp: op,
    panel: null,
    opened: null,
  };
  S.editing = run;
  syncUndo();
  const shown = await showNode(S.ticket, at.objectId, at.key, parent, about);
  if (S.editing !== run || !shown) {
    if (S.editing === run) {
      S.editing = null;
      syncUndo();
    }
    return false;
  }
  return true;
}

/** P2. Replace the edited fillet or chamfer and replay what was under it. The id of the step now showing. */
export async function commitEdgeEdit(op: ModelOp): Promise<number | null> {
  const run = S.editing;
  if (!run?.edgeOp) return null;
  const before = treeOf(S.open)?.current ?? null;
  run.edgeOp = op;
  run.op = op;
  await runEdit(run);
  if (S.editing != null) return null;
  const after = treeOf(S.open)?.current ?? null;
  return after != null && after !== before ? after : null;
}

/** P2. The stored blend's edges as they are on the solid now showing. An earlier step's edges are left out. */
export function matchedEdgeIds(op: ModelOp): number[] {
  if (op.kind !== "fillet" && op.kind !== "chamfer" && op.kind !== "moveEdges") return [];
  const solid = viewed();
  if (!solid) return [];
  const refs = (op.edges as (typeof op.edges)[number][]).filter((edge): edge is number | EdgeRef => typeof edge === "number" || !("fromNode" in edge));
  return matchEdges(solid.edges, refs, state.stepTolerance).picked;
}

/** DE2b. Why Move edge cannot run on what is picked, or null. */
export function moveEdgeReason(): string | null {
  const edges = selectedEdges(S.picks);
  if (edges.length === 0) return "Pick an edge to move.";
  if (edges.length > 1) return "Edges are moved one at a time: pick one.";
  if (!edgeArmed()) return "Close the open tool to move an edge.";
  const solid = viewed();
  const mover = solid ? readMover(solid, edges[0]!) : null;
  return !mover ? "Open a solid to move an edge." : "reason" in mover ? mover.reason : null;
}

/** DE2b. The command and the selection bar: the two numbers of the picked edge, in the box beside it. */
export function openMoveEdge() {
  const why = moveEdgeReason();
  if (why) readout(why);
  else S.edgeDrag?.openMove(selectedEdges(S.picks)[0]!);
}

// The edge can also be dragged; this is where its two numbers are typed.
registerContextAction({
  id: "move-edge",
  label: "Move edge",
  when: ["edges"],
  order: 30,
  tip: "Type how far the edge moves",
  command: "model-move-edge",
  run: openMoveEdge,
});

export function bindEdgeDrag() {
  setMoveEdgeReason(moveEdgeReason);
  paintEdgeAction();
  S.edgeDrag = mountEdgeDrag({
    stage: () => state.stage,
    armed: edgeArmed,
    action: edgeAction,
    solid: viewed,
    pose: openPose,
    selectedEdges: () => selectedEdges(S.picks),
    highlight(edges) {
      fx.model?.highlight(edges.map((index) => ({ kind: "edge" as const, index })));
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
    matchedEdges: matchedEdgeIds,
    nodeOp(node) {
      return treeOf(S.open)?.nodes.get(node)?.op ?? null;
    },
    view: () => fx.model ?? null,
    canvas: () => document.querySelector<HTMLCanvasElement>("#model"),
    setGhost(ghost) {
      fx.model?.setGhost(ghost);
    },
    setPreview(shape) {
      fx.model?.setPreview(shape);
    },
    ray(x, y) {
      return fx.model?.pointerRay(x, y) ?? { origin: [0, 0, 0], direction: [0, 0, -1] };
    },
    params: () => currentParams(),
    current: () => treeOf(S.open)?.current ?? null,
    moverSolid: viewed,
    setMoveGhost(positions) {
      fx.model?.setGhost(positions && positions.length > 0 ? { kind: "soup", positions } : null);
    },
  });
  S.edgeDrag.sync();
}
