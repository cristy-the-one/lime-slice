/**
 * DE2b and DE2d (docs/plan-direct-edit.md). With Move chosen beside Edge, a drag of an edge moves it; with Tilt, one of its
 * ends goes and the other stays. While the pointer moves only
 * the two faces beside it are drawn. Once it rests, the kernel says where the edge goes: there, or the nearest place where
 * the part still holds. Release applies that. The box at the pointer takes the two numbers. `src/app/edge-drag.ts` owns
 * the hover, the keys and Tab, and hands a move over to this.
 */

import { mountHud, type HudCommit, type HudMount } from "../interact/hud";
import { GHOST_PROBE_WAIT_MS } from "../interact/ghosts";
import { FACE_SNAP_PX } from "../interact/drag-axis";
import {
  grabPoint,
  MOVE_MIN_MM,
  movedNote,
  moveNote,
  moverFields,
  moverGhost,
  moverLabels,
  moverLevels,
  moverLine,
  moverNumbers,
  moverOffset,
  pointerNumbers,
  readMover,
  snapNumbers,
  type EdgeMover,
  type MoverRefusal,
  tiltMover,
  type MoverSolid,
} from "../interact/edge-move";
import { moveEdgesOp } from "../model-request";
import { applyPose, inversePose, turnDir } from "../model-space";
import type { Vec3 } from "../model-drag";
import type { MoveEdgesOp } from "../model-tree";
import type { EdgeDragEvent } from "../model-view";
import type { EdgeDragHost } from "./edge-drag";

export type EdgeMoveHost = Pick<EdgeDragHost, "pose" | "highlight" | "restoreHighlight" | "readout" | "about" | "probe" | "apply" | "commitEdit" | "abortEdit" | "view" | "canvas" | "setPreview" | "ray" | "params" | "said"> & {
  moverSolid(): MoverSolid | null;
  setMoveGhost(positions: Float32Array | null): void;
  /** A sentence at the pointer, for a drag that did nothing. */
  tell(text: string, at: { x: number; y: number }): void;
  /** The dot at the end that stays, in the solid's frame. */
  pin(stay: Vec3 | null): void;
  /** A move landed as this step: Tab reopens it. */
  landed(node: number): void;
};

interface Session {
  mover: EdgeMover;
  solid: MoverSolid;
  levels: [number[], number[]];
  numbers: [number, number];
  /** The point of the edge under the press, or null while only the box is open. */
  grab: Vec3 | null;
  /** The numbers when it was pressed: a step being edited goes on from where it is. */
  from: [number, number];
  dragging: boolean;
  typing: boolean;
  editing: boolean;
  /** The kernel's answer for `numbers`: where the edge goes and how far short that is, or why it cannot. */
  answer: { offset: Vec3; shortMm: number | null } | { refused: string } | null;
}

export interface EdgeMoveControl {
  /** Why `edge` cannot be moved, or tilted about `stay`, or null. */
  refusal(edge: number, stay: Vec3 | null): string | null;
  /** A drag of the lit edge, from the press on. With `stay`, that end keeps its place. */
  drag(ev: EdgeDragEvent, edge: number | null, stay: Vec3 | null): void;
  /** The numbers for `edge`, in the box: 0 for a new move, or the ones of the step being edited. False when it cannot be moved. */
  open(edge: number, op: MoveEdgesOp | null, stay: Vec3 | null): boolean;
  /** The box, once it was opened. */
  box(): HTMLElement | null;
  holding(): boolean;
  /** The edge being moved, or whose box is open. */
  edge(): number | null;
  /** The end of it that stays, while it is tilted. */
  stay(): Vec3 | null;
  editing(): boolean;
  /** Drop the move. `quiet` leaves the readout to whoever called. */
  cancel(quiet?: boolean): void;
}

export function mountEdgeMove(host: EdgeMoveHost): EdgeMoveControl {
  let live: Session | null = null;
  let hud: HudMount | null = null;
  let gen = 0;
  let timer = 0;
  let committing = false;
  let at = { x: 48, y: 48 };
  /** Reading an edge looks at the whole mesh, so it is done once per edge of each solid. */
  const known = new WeakMap<object, Map<string, EdgeMover | MoverRefusal>>();

  function read(solid: MoverSolid, edge: number, stay: Vec3 | null): EdgeMover | MoverRefusal {
    const key = solid.positions as unknown as object;
    let rows = known.get(key);
    if (!rows) known.set(key, (rows = new Map()));
    const name = `${edge} ${stay ?? ""}`;
    let found = rows.get(name);
    if (!found) rows.set(name, (found = stay ? tiltMover(solid, edge, stay) : readMover(solid, edge)));
    return found;
  }

  function start(edge: number, stay: Vec3 | null, numbers: [number, number], editing: boolean): Session | null {
    const solid = host.moverSolid();
    const mover = solid ? read(solid, edge, stay) : null;
    if (!solid || !mover || "reason" in mover) return null;
    host.highlight([edge]);
    host.pin(mover.tilt?.stay ?? null);
    return (live = { mover, solid, levels: moverLevels(mover, solid), numbers, grab: null, from: [0, 0], dragging: false, typing: false, editing, answer: null });
  }

  function drag(ev: EdgeDragEvent, edge: number | null, stay: Vec3 | null) {
    if (ev.phase === "down") {
      // With the box open for one edge, another one waits.
      if (committing || edge == null || (live && edge !== live.mover.edge)) return;
      if (!live && !start(edge, stay, [0, 0], false)) return;
      at = { x: ev.x, y: ev.y };
      live!.grab = grabPoint(live!.mover, ray(ev));
      live!.from = [...live!.numbers];
      live!.dragging = true;
      live!.typing = false;
      openHud();
      return;
    }
    if (!live?.dragging) return;
    if (ev.phase === "move") move(ev);
    else if (ev.phase === "up") {
      live.dragging = false;
      void commit(live.typing);
    } else cancel();
  }

  /** The pointer's ray in the solid's own frame. */
  function ray(ev: { x: number; y: number }) {
    const back = inversePose(host.pose());
    const seen = host.ray(ev.x, ev.y);
    return { origin: applyPose(back, seen.origin), direction: turnDir(back, seen.direction) };
  }

  function move(ev: EdgeDragEvent) {
    const session = live!;
    at = { x: ev.x, y: ev.y };
    hud?.move(inFrame(at));
    if (session.typing) return;
    const moved = pointerNumbers(session.mover, session.grab!, ray(ev));
    if (!moved) return;
    const raw: [number, number] = [session.from[0] + moved[0], session.from[1] + moved[1]];
    const reach = FACE_SNAP_PX * mmPerPx(session);
    set(snapNumbers(raw, session.levels, reach, { round: ev.shift, fine: ev.ctrl || ev.meta }).numbers);
  }

  function set(numbers: [number, number]) {
    const session = live;
    if (!session) return;
    if (numbers[0] !== session.numbers[0] || numbers[1] !== session.numbers[1]) {
      session.numbers = numbers;
      session.answer = null;
      host.setPreview(null);
      if (!session.typing) hud?.setValues(fields(session).map((field) => field.value));
    }
    paint();
    window.clearTimeout(timer);
    const mine = ++gen;
    if (session.answer == null && size(session) >= MOVE_MIN_MM) timer = window.setTimeout(() => void ask(mine), GHOST_PROBE_WAIT_MS);
  }

  /** How many millimetres a pixel is at the edge, for the snaps' reach. */
  function mmPerPx({ mover }: Session): number {
    const view = host.view();
    const pose = host.pose();
    const from = view?.projectPoint(applyPose(pose, mover.middle));
    const seen = mover.axes.map((axis) => {
      const to = view?.projectPoint(applyPose(pose, [mover.middle[0] + axis[0], mover.middle[1] + axis[1], mover.middle[2] + axis[2]]));
      return from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
    });
    const most = Math.max(...seen);
    return most > 0.5 ? 1 / most : 0;
  }

  const size = ({ mover, numbers }: Session) => Math.hypot(...moverOffset(mover, numbers));
  const names = ({ mover }: Session) => moverLabels(mover, (dir) => turnDir(host.pose(), dir));
  const fields = (session: Session) => moverFields(session.numbers, names(session));

  function shortOf(session: Session): number | null {
    return session.answer && "offset" in session.answer ? session.answer.shortMm : null;
  }

  function paint() {
    const session = live;
    if (!session) return;
    const { mover, solid, numbers } = session;
    const moved = size(session) > 0;
    // Once the kernel has drawn its own answer, that is what is seen.
    host.setMoveGhost(moved && !(session.answer && "offset" in session.answer) ? moverGhost(mover, solid, numbers) : null);
    const short = shortOf(session);
    if (short != null && session.answer && "offset" in session.answer) {
      // From where the edge settles to where the pointer asks for it.
      const pose = host.pose();
      const middle = (to: [number, number]) => {
        const line = moverLine(mover, solid, to);
        const half = line[line.length >> 1] ?? mover.middle;
        const one = mover.tilt ? line[1]! : mover.kind === "straight" ? ([0, 1, 2].map((i) => (line[0]![i]! + line[line.length - 1]![i]!) / 2) as Vec3) : half;
        return applyPose(pose, one);
      };
      host.view()?.setAlign([middle(moverNumbers(mover, session.answer.offset)), middle(numbers)]);
    } else host.view()?.setAlign(null);
    const refused = session.answer && "refused" in session.answer ? session.answer.refused : null;
    host.readout(refused ?? moveNote(mover, numbers, short));
    // The same under the box: that is where the eyes are.
    hud?.setNote(refused ?? (short != null ? `The part would break there: it settles ${Math.round(short * 100) / 100} mm short.` : ""));
    publish();
  }

  function publish() {
    const canvas = host.canvas();
    if (!canvas) return;
    if (!live) {
      delete canvas.dataset.edgeMove;
      delete canvas.dataset.edgeMoveShort;
      return;
    }
    canvas.dataset.edgeMove = moverOffset(live.mover, live.numbers).map((value) => (Math.round(value * 100) / 100 + 0).toString()).join(",");
    const short = shortOf(live);
    if (short == null) delete canvas.dataset.edgeMoveShort;
    else canvas.dataset.edgeMoveShort = String(short);
  }

  /** A drag settles. A typed place is the person's own: it is refused with the nearest one that works, not changed. */
  async function ask(mine: number): Promise<boolean> {
    const session = live;
    if (!session || mine !== gen) return false;
    if (session.answer) return "offset" in session.answer;
    const offset = moverOffset(session.mover, session.numbers);
    const typed = session.typing;
    const got = await host.probe(moveEdgesOp([session.mover.edge], offset, !typed, session.mover.tilt?.stay));
    if (mine !== gen || live !== session) return false;
    if (got.ok) {
      session.answer = { offset: got.settled?.offset ?? offset, shortMm: got.settled?.shortMm ?? null };
      host.setPreview(got.shape);
    } else {
      const nearest = got.nearest ? moverFields(moverNumbers(session.mover, got.nearest), names(session)) : null;
      const place = nearest ? ` The nearest place that works is ${nearest.map((field) => `${field.label} ${Math.round(field.value * 100) / 100}`).join(", ")}.` : "";
      session.answer = { refused: `${got.error.replace(/\.$/, "")}.${place}` };
      host.setPreview(null);
    }
    paint();
    return got.ok;
  }

  async function commit(typed: boolean) {
    const session = live;
    if (!session || committing) return;
    if (size(session) < MOVE_MIN_MM) {
      if (!typed && !session.editing) cancel();
      else host.readout("Type how far the edge moves. Esc cancels.");
      return;
    }
    committing = true;
    try {
      window.clearTimeout(timer);
      const ok = await ask(++gen);
      if (live !== session) return;
      if (!ok) {
        const why = session.answer && "refused" in session.answer ? session.answer.refused : "This edge could not be moved.";
        // A typed place stays in the box for another number. A drag that has nowhere to go leaves the part as it was.
        if (typed || session.editing) session.typing = true;
        else {
          cancel(true);
          host.readout(why);
          host.tell(why, at);
        }
        return;
      }
      const { offset, shortMm } = session.answer as { offset: Vec3; shortMm: number | null };
      const op = moveEdgesOp([session.mover.edge], offset, false, session.mover.tilt?.stay);
      // Dropped before the view is replaced, so that refresh does not cancel the move it is committing.
      clear();
      const node = session.editing ? await host.commitEdit(op) : await host.apply(op);
      if (node == null) {
        if (session.editing) host.abortEdit();
        host.tell(host.said(), at);
        return;
      }
      host.landed(node);
      host.readout(movedNote(session.mover, moverNumbers(session.mover, offset), shortMm));
    } finally {
      committing = false;
    }
  }

  function clear() {
    host.pin(null);
    gen += 1;
    window.clearTimeout(timer);
    live = null;
    hud?.close();
    host.setMoveGhost(null);
    host.setPreview(null);
    host.view()?.setAlign(null);
    publish();
  }

  function cancel(quiet = false) {
    const session = live;
    if (!session) return;
    clear();
    host.restoreHighlight();
    if (session.editing) host.abortEdit();
    else if (!quiet) host.readout(host.about());
  }

  function inFrame(spot: { x: number; y: number }) {
    const frame = host.canvas()?.parentElement?.getBoundingClientRect();
    return frame ? { x: spot.x - frame.left, y: spot.y - frame.top } : spot;
  }

  function openHud() {
    const parent = host.canvas()?.parentElement;
    if (!parent || !live) return;
    if (!hud) {
      hud = mountHud(parent);
      host.view()?.watchFocus(hud.element);
      hud.onEdit((values) => {
        if (!live) return;
        live.typing = true;
        set(typedNumbers(values));
      });
      hud.onCommit((done: HudCommit) => {
        if (!live) return;
        live.typing = true;
        live.dragging = false;
        set(typedNumbers(done.values));
        void commit(true);
      });
      hud.onCancel(() => cancel());
      hud.onClickAway(() => {
        if (live && !live.dragging && !committing) cancel();
      });
    }
    hud.open(fields(live), inFrame(at), host.params());
  }

  function typedNumbers(values: readonly number[]): [number, number] {
    const { signs } = names(live!);
    return [0, 1].map((i) => (Number.isFinite(values[i]) ? values[i]! * signs[i]! + 0 : live!.numbers[i]!)) as [number, number];
  }

  return {
    refusal(edge, stay) {
      const solid = host.moverSolid();
      const found = solid ? read(solid, edge, stay) : null;
      return found && "reason" in found ? found.reason : null;
    },
    drag,
    box: () => hud?.element ?? null,
    open(edge, op, stay) {
      if (live || committing) return false;
      const session = start(edge, stay, [0, 0], op != null);
      if (!session) return false;
      if (op) session.numbers = moverNumbers(session.mover, op.offset);
      session.typing = true;
      const spot = host.view()?.projectPoint(applyPose(host.pose(), session.mover.middle));
      if (spot) at = spot;
      openHud();
      set(session.numbers);
      host.readout(session.mover.tilt ? "Type how far this end goes. The end with the dot stays. Enter sets it, Esc cancels." : "Type how far the edge moves. Enter sets it, Esc cancels.");
      return true;
    },
    holding: () => live != null || committing,
    edge: () => live?.mover.edge ?? null,
    stay: () => live?.mover.tilt?.stay ?? null,
    editing: () => !!live?.editing,
    cancel,
  };
}
