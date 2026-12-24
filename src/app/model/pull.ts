/** Face push/pull: the live dry-run, its guard, and the diameter sync. */
import { viewRequest } from "../../model-mesh-quality";
import { decodeSolid, type ParsedSolid } from "../../model-reply";
import { probeFromBody, type ProbeView } from "../../model-feasibility";
import { type ModelOp, type NodeId } from "../../model-tree";
import { probeRequest } from "../../model-request";
import { pullFieldText } from "../../push-pull-ui";
import { depthBehind, faceCoversPart, neighboursStay, pullLimit, pullRefusal, straightOp, straightText, type Straight } from "../../push-pull";
import { faceTable } from "../../interact/face-table";
import { modelCardOpen, openModelTool, setModelPreview, setModelProbe } from "../../ui/model-chrome";
import { sketchOccupiesView } from "../sketch";
import { state } from "../state";
import { stressPicking } from "../../ui/stress.ts";
import { S } from "./shared";
import { treeOf } from "./edges";
import { treeCall } from "./engine";
import { num } from "./geometry";
import { readout } from "./pick";
import { keepPreview, previewOf, probeName, remember, sendPending } from "./probe";
import { answers, type Body, shaped } from "./shared";
import { boxOf, viewed } from "./view";
import { mountPull } from "../../push-pull-ui";
import { modelPreviewFresh, setAllowPullPreview, setPullLive } from "../../ui/model-chrome";
import { fx } from "../fx";
import { applyPull } from "./apply";
import { currentParams } from "./parameters";
import { faceAction, faceArmed } from "./face-tool";
import { editPull } from "./run-edit";
import { openPose } from "./view";

let pullGen = 0;

/** P1. Drop a face drag's dry-run. A late answer is ignored. */
export function clearPullPreview() {
  pullGen += 1;
  setModelProbe(null);
  setModelPreview(null);
}

/**
 * P1. The kernel preview for a face drag, after the pointer has been still. It waits in the same single line as the
 * panel's checks: a drag that rests, moves and rests again sends only the newest, after the one running answers.
 * `pullProbe` is the gesture's own hold (`hold`), not set here, so a probe that gives up never leaves it on.
 */
export function probePull(op: ModelOp) {
  const gen = ++pullGen;
  const at = S.open;
  const tree = treeOf(at);
  if (!at || !tree || !pullLiveNow()) return;
  const node = tree.current;
  const settled = settledPull(op, at.key, node);
  const said = pullGuard(settled.op);
  if (said) {
    setModelProbe({ phase: "done", ok: false, error: said });
    setModelPreview(null);
    readout(said);
    return;
  }
  const key = probeName(at.key, node, settled.op);
  const known = answers.get(key);
  if (known && !(shaped.has(key) && !previewOf(key))) {
    setModelProbe(known);
    setModelPreview(previewOf(key));
    sayStraight(settled, known);
    return;
  }
  setModelProbe({ phase: "checking" });
  S.pendingProbe = () => sendPullProbe(gen, key, at.key, node, op, settled);
  sendPending();
}

/** The readout names straight material while the drag still holds it, so the release is no surprise. */
function sayStraight(settled: SettledPull, view: ProbeView) {
  const said = straightSentence(settled);
  if (said && view?.phase === "done" && view.ok) readout(said);
}

async function sendPullProbe(gen: number, key: string, treeKey: string, node: NodeId, asked: ModelOp, settled: SettledPull) {
  if (gen !== pullGen || !S.pullProbe) return;
  const body = await treeCall(treeKey, node, viewRequest(probeRequest(treeKey, node, settled.op, state.stepTolerance)));
  if (gen !== pullGen || !S.pullProbe || state.stage !== "model") return;
  const view = probeFromBody(body);
  if (typeof body.ok === "boolean") remember(key, view);
  const shape = body.ok === true && body.preview && typeof body.preview === "object" ? decodeSolid(body.preview as Body) : null;
  if (shape && typeof shape !== "string") {
    keepPreview(key, shape);
    shaped.add(key);
  }
  if (gen !== pullGen || !S.pullProbe) return;
  // The neighbours cannot follow: the same drag is asked again, as straight material.
  if (!settled.why && settledPull(asked, treeKey, node).why) {
    probePull(asked);
    return;
  }
  setModelProbe(view);
  setModelPreview(shape && typeof shape !== "string" ? shape : null);
  sayStraight(settled, view);
  if (view && view.phase === "done" && !view.ok && view.error) readout(view.error.endsWith(".") ? view.error : `${view.error}.`);
}

/** What a push or pull builds, and why it is straight material when nobody asked for that. */
export interface SettledPull {
  op: ModelOp;
  why: Straight | null;
}

/**
 * DE1b (docs/plan-direct-edit.md). `op` as it will be built on `node`: a move of one flat face becomes straight material
 * on that face where the push goes through the part, or once the kernel has said its neighbours cannot follow. The panel,
 * the drag, Apply, Tab and a History edit all ask here, so they build the same step. `solid` is the one `node` made.
 */
export function settledPull(op: ModelOp, key: string, node: NodeId, solid: ParsedSolid | null = viewed()): SettledPull {
  const asked: SettledPull = { op, why: null };
  const straight = straightOp(op);
  if (!straight || !solid) return asked;
  const index = typeof straight.face === "number" ? straight.face : straight.face.index;
  const info = solid.faces[index];
  const centre = faceTable(solid.positions, solid.triangles).get(index)?.centre;
  if (!info?.normal || info.surface || info.closed || !centre) return asked;
  const depth = depthBehind(solid.positions, centre, info.normal);
  if (depth != null && -straight.distance >= depth - 1e-6) {
    return faceCoversPart(solid.positions, solid.triangles, index, info.normal) ? asked : { op: straight, why: "through" };
  }
  const known = answers.get(probeName(key, node, op));
  return known?.phase === "done" && !known.ok && neighboursStay(known.error) ? { op: straight, why: "neighbours" } : asked;
}

/** What the readout or the panel says about it before it is built. Null for a step as it was asked. */
export function straightSentence({ op, why }: SettledPull): string | null {
  return why && op.kind === "faceExtrude" ? `${straightText(op.distance, why, false)}.` : null;
}

/** An Apply or an edit the kernel refused because the neighbours cannot follow, kept as its answer: `settledPull` then says what to build instead. */
export function keepPullRefusal(op: ModelOp, key: string, node: NodeId, body: Body): void {
  if (op.kind === "moveFaces" && typeof body.error === "string" && neighboursStay(body.error)) remember(probeName(key, node, op), probeFromBody(body));
}

/**
 * P1. Why a push or pull is refused before the kernel is asked: a distance past ten bed or part diagonals, a move
 * that pushes a planar face as deep as the part, or a face that is the whole part moved past where it folds or given
 * Alt's prism. Null lets the kernel decide. Each face is read on the solid on screen,
 * so `depths` is false where that solid is the step's own result (a Tab edit), not the one it is built on.
 */
export function pullGuard(op: ModelOp, depths = true): string | null {
  if (op.kind !== "moveFaces" && op.kind !== "faceExtrude") return null;
  const solid = viewed();
  if (!solid) return null;
  const box = boxOf(solid.positions);
  const part = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  const bed = Math.hypot(state.profile.bedX, state.profile.bedY, state.profile.bedZ);
  const limit = pullLimit(part, bed);
  const rows = op.kind === "moveFaces" ? op.faces : [{ face: op.face, distance: op.distance }];
  const table = faceTable(solid.positions, solid.triangles);
  for (const row of rows) {
    const index = typeof row.face === "number" ? row.face : row.face.index;
    const info = solid.faces[index];
    // A face that is the whole part has no plane to measure behind: its centre is inside the part, and its one normal
    // is any direction. The kernel's fold distances bound it instead, read like the depth on the solid the step builds on.
    const closed = depths && info?.closed ? { inMaxMm: info.inMaxMm, outMaxMm: info.outMaxMm, only: solid.faces.length === 1 } : null;
    const normal = info && !info.surface && !closed ? info.normal ?? null : null;
    const centre = table.get(index)?.centre;
    const depth = depths && normal && centre ? depthBehind(solid.positions, centre, normal) : null;
    const said = pullRefusal(op.kind === "moveFaces" ? "move" : "extrude", row.distance, [depth], limit, closed);
    if (said) return said;
  }
  return null;
}

/**
 * P1. The panel's Diameter beside Distance, while Push/Pull is open on exactly one cylinder: "Change diameter" then
 * types a diameter, as Shapr3D and Fusion show one for a cylindrical face. Distance stays the offset either way.
 */
export function syncPullDiameter() {
  const row = document.querySelector<HTMLElement>("#modelPullDiameterRow");
  const input = document.querySelector<HTMLInputElement>("#modelPullDiameter");
  if (!row || !input) return;
  const distance = num("#modelPull");
  const diameter = openModelTool() === "pushpull" && S.pullPanel ? S.pullPanel.pickedDiameter(Number.isFinite(distance) ? distance : 0) : null;
  row.hidden = diameter == null;
  if (diameter != null && document.activeElement !== input) input.value = pullFieldText(diameter);
}

/** P1. Face drag is on in Face mode, on an editable solid, when no other tool is open. */
export function pullLiveNow(): boolean {
  // --- S2: a sketch being chosen or edited owns the left button. ---
  if (sketchOccupiesView()) return false;
  if (state.stage !== "model" || S.busy || S.jumping || stressPicking()) return false;
  const tool = openModelTool();
  if ((tool && tool !== "pushpull") || modelCardOpen()) return false;
  // DE3. With Turn or Move chosen beside Face, a drag is that. The open Push/Pull panel still pulls.
  if (!tool && faceAction() !== "pull") return false;
  if (document.querySelector("#modelPickFace")?.getAttribute("aria-pressed") !== "true") return false;
  const solid = viewed();
  if (!solid?.editable) return false;
  // A History edit, Push/Pull's own included, is typed in its panel: a drag would add a step beside the one edited.
  if (S.lens || S.editing) return false;
  return true;
}

export function bindPull() {
  // --- P1: face push/pull. The default when no other model tool is open. ---
  if (fx.model) {
    const pull = mountPull(fx.model, {
      live: pullLiveNow,
      toolOpen: () => openModelTool() === "pushpull",
      solid: () => viewed(),
      pose: () => openPose(),
      selectedFaces: () => S.picks.filter((pick) => pick.kind === "face").map((pick) => pick.index),
      distance: () => num("#modelPull"),
      setField(distance) {
        const input = document.querySelector<HTMLInputElement>("#modelPull");
        if (!input || document.activeElement === input) return;
        input.value = pullFieldText(distance);
      },
      readout,
      said: () => document.querySelector("#modelReadout")?.textContent ?? "",
      parameters: () => currentParams(),
      arm(on) {
        fx.model?.setFaceDrag(on || faceArmed() || !!S.faceDrag?.holding());
      },
      hold(on) {
        S.pullProbe = on;
      },
      armPreview: setAllowPullPreview,
      previewFresh: modelPreviewFresh,
      probe(op) {
        probePull(op);
      },
      clearPreview: clearPullPreview,
      apply: applyPull,
      edit: editPull,
      busy: () => S.busy || S.jumping,
      current: () => treeOf(S.open)?.current ?? null,
    });
    S.syncPullDrag = () => {
      pull.sync();
      syncPullDiameter();
      S.faceDrag?.sync();
    };
    S.pullPanel = pull;
    // A typed diameter is the distance that reaches it: Distance follows, and the panel checks that as it would a typed distance.
    document.querySelector<HTMLInputElement>("#modelPullDiameter")?.addEventListener("input", (ev) => {
      // An emptied field is not a diameter of 0: Distance waits for a number.
      const text = (ev.currentTarget as HTMLInputElement).value.trim();
      const typed = Number(text);
      const distance = text !== "" && Number.isFinite(typed) && typed > 0 ? pull.pickedDistance(typed) : null;
      const field = document.querySelector<HTMLInputElement>("#modelPull");
      if (distance == null || !field) return;
      field.value = pullFieldText(distance);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    S.endPullDrag = () => {
      pull.end();
      S.faceDrag?.end();
    };
    setPullLive(() => {
      const drawn = pull.sync();
      S.faceDrag?.sync();
      return drawn;
    });
  }
}
