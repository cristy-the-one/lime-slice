/**
 * DE3 (docs/plan-direct-edit.md). In Face mode a drag of a face does the one thing chosen beside Face: Pull, Turn or Move.
 * Pull is `src/push-pull-ui.ts`. With Turn, the side across from the pointer is marked: it stays, and a drag turns the
 * face about it. With Move, the whole hole, pocket or boss under the pointer is lit, and a drag takes it over the part.
 * Where a face cannot, the pointer and the readout say so before the press. The drag, the box and the settling are
 * `src/app/placing.ts`. A number typed over a face opens the box, and Tab, for a few seconds, reopens the step just made.
 */

import { tabStillOpen } from "../interact";
import type { MoverSolid } from "../interact/edge-move";
import { type FaceTurn, lineFor, lineOf, placeTurn, readTurn } from "../interact/face-turn";
import { featureNumbers, type FeatureRead, placeFeature } from "../interact/feature-move";
import { mountPointerNote, type PointerNote } from "../interact/pointer-note";
import type { Placeable } from "../interact/placeable";
import type { Vec3 } from "../model-drag";
import { applyPose } from "../model-space";
import type { ModelOp } from "../model-tree";
import type { FacePointer } from "../model-view";
import { mountPlacing, type PlacingHost, startsNumber, typeInto } from "./placing";

export const FACE_ACTIONS = ["pull", "turn", "move"] as const;
export type FaceAction = (typeof FACE_ACTIONS)[number];

export interface FaceDragHost extends Omit<PlacingHost, "tell" | "publish" | "landed"> {
  stage(): string;
  /** Face mode with Turn or Move chosen, no other tool is using the view, and the solid can be edited. */
  armed(): boolean;
  action(): FaceAction;
  solid(): MoverSolid | null;
  /** What `face` is part of, as the kernel says, or why it cannot be moved. */
  feature(face: number): Promise<FeatureRead | { reason: string }>;
  nodeOp(node: number): ModelOp | null;
  /** Show the step's parent and hold an edit of `node`. */
  beginEdit(node: number, op: ModelOp): Promise<boolean>;
  editing(): boolean;
  /** The stored step's face, as it is on the solid now showing. */
  matchedFace(op: ModelOp): number | null;
  /** The step on screen. Tab edits the step just made only while it is the one showing. */
  current(): number | null;
}

export interface FaceDragControl {
  /** The open tool, the solid, the mode or the choice changed. */
  sync(): void;
  holding(): boolean;
  end(): void;
  /** Reopen a step this gesture made. */
  reopen(node: number): Promise<void>;
}

/** The kernel is asked about a face once the pointer has been on it this long. */
const LOOK_MS = 40;

interface Lit {
  face: number;
  /** Null while the kernel is still looking, or when it cannot be. */
  thing: Placeable | null;
  held: string | null;
}

export function mountFaceDrag(host: FaceDragHost): FaceDragControl {
  let lit: Lit | null = null;
  let armed: FacePointer | null = null;
  let tab: { at: number; node: number } | null = null;
  let note: PointerNote | null = null;
  let bound = false;
  let lastAt = { x: 48, y: 48 };
  let timer = 0;
  /** The faces read of each solid: for a turn off its mesh, for a move by the kernel. */
  const turns = new WeakMap<object, Map<number, FaceTurn | { reason: string }>>();
  const features = new WeakMap<object, Map<number, Promise<FeatureRead | { reason: string }>>>();

  const placing = mountPlacing({
    ...host,
    tell,
    publish(thing, numbers, short) {
      const canvas = host.canvas();
      if (!canvas) return;
      if (thing) canvas.dataset.faceMove = numbers.map((value) => String(Math.round(value * 100) / 100 + 0)).join(",");
      else delete canvas.dataset.faceMove;
      if (short == null) delete canvas.dataset.faceMoveShort;
      else canvas.dataset.faceMoveShort = String(short);
      publish();
    },
    landed(node) {
      forget();
      tab = { at: performance.now(), node };
    },
  });

  function bind() {
    const view = host.view();
    if (!view || bound) return;
    bound = true;
    view.onFacePointer(onPointer);
    window.addEventListener("keydown", onKey, true);
  }

  /** Why a drag did nothing, where the pointer is. The readout has it too. */
  function tell(text: string, at: { x: number; y: number }) {
    const parent = host.canvas()?.parentElement;
    const frame = parent?.getBoundingClientRect();
    if (parent && frame) (note ??= mountPointerNote(parent)).say(text, { x: at.x - frame.left, y: at.y - frame.top });
  }

  function read<T>(rows: WeakMap<object, Map<number, T>>, solid: MoverSolid, face: number, make: () => T): T {
    const key = solid.positions as unknown as object;
    let known = rows.get(key);
    if (!known) rows.set(key, (known = new Map()));
    let found = known.get(face);
    if (found === undefined) known.set(face, (found = make()));
    return found;
  }

  const turnOf = (solid: MoverSolid, face: number) => read(turns, solid, face, () => readTurn(solid, face));
  const featureOf = (solid: MoverSolid, face: number) => read(features, solid, face, () => host.feature(face));

  // --- Hover ---

  /** For a test: what the gesture is doing, on the canvas. */
  function publish() {
    const canvas = host.canvas();
    if (!canvas) return;
    const state = placing.state() ?? (lit ? (lit.held ? "held" : lit.thing ? "hover" : "look") : null);
    if (state) canvas.dataset.faceDrag = state;
    else delete canvas.dataset.faceDrag;
  }

  function forget() {
    window.clearTimeout(timer);
    if (!lit) return;
    lit = null;
    host.view()?.setHinge(null);
    host.view()?.setFaceCursor(null);
    host.restoreHighlight();
    publish();
  }

  /** Say what a drag of the face will do now, or why it will do nothing. */
  function offer(face: number, thing: Placeable | null, held: string | null, hint: string) {
    lit = { face, thing, held };
    const view = host.view();
    view?.setFaceCursor(held ? "not-allowed" : thing ? "move" : null);
    const pose = host.pose();
    view?.setHinge(thing?.line ? [applyPose(pose, thing.line[0]), applyPose(pose, thing.line[1])] : null);
    if (thing) host.highlight(thing.picks);
    else host.restoreHighlight();
    host.readout(held ?? hint);
    publish();
  }

  function onHover(ev: FacePointer) {
    if (placing.holding()) return;
    const solid = host.solid();
    if (ev.face == null || !ev.local || !solid || !host.armed()) {
      if (!lit) return;
      forget();
      if (host.armed()) host.readout(host.about());
      return;
    }
    const face = ev.face;
    if (host.action() === "turn") {
      const turn = turnOf(solid, face);
      if ("reason" in turn) {
        if (lit?.face !== face) offer(face, null, turn.reason, "");
        return;
      }
      const thing = placeTurn(turn, lineFor(turn, ev.local), solid);
      if (lit?.thing?.id !== thing.id) offer(face, thing, null, "Drag to turn this face: this side goes, the marked line stays. Or type the angle");
      return;
    }
    if (lit?.face === face) return;
    window.clearTimeout(timer);
    offer(face, null, null, "Drag a hole, a pocket or a boss to move it.");
    timer = window.setTimeout(() => void look(solid, face), LOOK_MS);
  }

  /** Ask what the face is part of. The answer is for this face only if the pointer is still on it. */
  async function look(solid: MoverSolid, face: number) {
    const found = await featureOf(solid, face);
    if (lit?.face !== face || lit.thing || lit.held || placing.holding() || host.solid() !== solid) return;
    if ("reason" in found) offer(face, null, found.reason, "");
    else offer(face, placeFeature(solid, face, found), null, `Drag to move this ${found.what}, or type how far`);
  }

  // --- The drag ---

  function onPointer(ev: FacePointer) {
    if (ev.phase === "hover") {
      if (host.armed() || lit) onHover(ev);
      return;
    }
    lastAt = { x: ev.x, y: ev.y };
    const busy = placing.holding();
    if (!busy && !host.armed()) {
      armed = null;
      return;
    }
    if (ev.phase === "down") {
      armed = ev;
      // A press without a move before it, as a finger's: the face under it is looked at now.
      if (!busy) onHover(ev);
    } else if (ev.phase === "move") {
      if (armed) begin(armed);
      placing.drag({ ...ev, phase: "move" }, null);
    } else if (ev.phase === "up" || ev.phase === "cancel") {
      armed = null;
      placing.drag({ ...ev, phase: ev.phase }, null);
    } else armed = null;
  }

  /** The press has become a drag. While the kernel is still looking at the face, the next move asks again. */
  function begin(press: FacePointer) {
    const held = placing.held();
    if (held) {
      armed = null;
      if (held.picks.some((pick) => pick.index === press.face)) placing.drag({ ...press, phase: "down" }, held, press.local);
      return;
    }
    if (!lit || lit.face !== press.face) {
      armed = null;
      return;
    }
    if (lit.held) {
      armed = null;
      host.readout(lit.held);
      tell(lit.held, lastAt);
      return;
    }
    if (!lit.thing) return;
    armed = null;
    host.view()?.setFaceCursor(null);
    placing.drag({ ...press, phase: "down" }, lit.thing, press.local as Vec3 | null);
  }

  // --- Keys ---

  function onKey(ev: KeyboardEvent) {
    if (ev.defaultPrevented || document.documentElement.dataset.overlay || host.stage() !== "model") return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || placing.holding()) return;
    if (tab && tab.node !== host.current()) tab = null;
    if (ev.key === "Tab" && !ev.shiftKey && tab && tabStillOpen(tab.at, performance.now())) {
      ev.preventDefault();
      ev.stopPropagation();
      const node = tab.node;
      tab = null;
      void reopen(node);
      return;
    }
    if (!lit?.thing || !host.armed() || !startsNumber(ev)) return;
    ev.preventDefault();
    // The box listens on the window too, once it was mounted: it would take this same key again.
    ev.stopImmediatePropagation();
    if (placing.open(lit.thing, lit.thing.rest, false)) typeInto(placing.box(), ev.key);
  }

  async function reopen(node: number) {
    const op = host.nodeOp(node);
    if (!op || (op.kind !== "turnFace" && op.kind !== "moveFeature")) return;
    forget();
    if (!(await host.beginEdit(node, op))) return;
    const solid = host.solid();
    const face = solid ? host.matchedFace(op) : null;
    if (solid && face != null) {
      if (op.kind === "turnFace") {
        const turn = turnOf(solid, face);
        if (!("reason" in turn) && placing.open(placeTurn(turn, lineOf(turn, op.point, op.axis), solid), [op.deg], true)) return;
      } else {
        const found = await featureOf(solid, face);
        // The edit may have been dropped while the kernel looked.
        if (!host.editing()) return;
        if (!("reason" in found) && placing.open(placeFeature(solid, face, found), featureNumbers(found, op.offset), true)) return;
      }
    }
    host.abortEdit();
    host.readout("This step's face is not on this solid any more: pick it again.");
  }

  function sync() {
    bind();
    // An edit opens its own solid, and its box stays while that lands. A history jump drops the edit, and leaves its readout.
    if (placing.holding()) {
      if (placing.editing() ? !host.editing() : !host.armed()) placing.cancel(true);
    } else forget();
  }

  return {
    sync,
    holding: placing.holding,
    end() {
      tab = null;
      armed = null;
      placing.cancel(true);
      forget();
    },
    reopen,
  };
}
