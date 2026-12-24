/**
 * P2, DE2b and DE2d. In Edge mode a drag of an edge does the one thing chosen beside Edge: Move, Tilt, Fillet or Chamfer.
 * Hovering lights the edge and says what a drag will do; a drag anywhere on it does that, and a still click picks it. To
 * tilt, the end nearer the pointer goes, and a dot marks the one that stays. Moving and tilting are
 * `src/app/edge-move.ts`; the size of a fillet or a chamfer is how far it is pulled across the edge. While the pointer
 * moves only the ghost is drawn. The kernel is asked once it has been still, and `maxMm` clamps the size. Release
 * applies. A number typed over an edge opens the box, and Tab, for a few seconds, reopens the step just made.
 *
 * Nothing is left behind: a drag that is refused says why at the pointer and is gone, and a click elsewhere, or Esc, puts
 * an open box away. The fillet and chamfer panels are unchanged.
 */

import { mountHud, type HudMount, type Params } from "../interact/hud";
import { isPlainNumber } from "../modeling/params.ts";
import {
  blendSize,
  edgeAppliedNote,
  edgeDragEdges,
  edgeDragNote,
  edgeDragOp,
  edgeDragRefusal,
  edgeHoverHint,
  edgeSizeRefusal,
  goesSomewhere,
  EDGE_MIN_MM,
  SMOOTH_EDGE,
  tabStillOpen,
  type BlendKind,
  type EdgeAction,
} from "../interact";
import { smoothEdge, type SmoothSolid } from "../interact/edge-drag";
import { GHOST_PROBE_WAIT_MS } from "../interact/ghosts";
import type { MoverSolid } from "../interact/edge-move";
import { mountPointerNote, type PointerNote } from "../interact/pointer-note";
import type { EdgeDragEvent, ModelGhost, ModelSolid, ModelView } from "../model-view";
import { applyPose, type Affine } from "../model-space";
import type { Vec3 } from "../model-drag";
import type { ModelOp } from "../model-tree";
import { mountEdgeMove } from "./edge-move";
import { startsNumber, typeInto } from "./placing";

export interface EdgeSolid extends SmoothSolid {
  edges: { id: number; points: ArrayLike<number> }[];
}

export interface EdgeProbe {
  ok: boolean;
  error: string;
  maxMm: number | null;
  shape: ModelSolid | null;
  /** Where a move settled, or where it could go when it is refused, as the kernel says it. */
  settled?: unknown;
  nearest?: unknown;
}

export interface EdgeDragHost {
  stage(): string;
  /** Edge mode, no other tool is using the view, and the solid can be edited. */
  armed(): boolean;
  /** What a drag does, as chosen beside Edge. */
  action(): EdgeAction;
  solid(): EdgeSolid | null;
  pose(): Affine;
  selectedEdges(): number[];
  highlight(edges: readonly number[]): void;
  restoreHighlight(): void;
  readout(message: string): void;
  /** What the readout says now: the engine's reason, after an apply it refused. */
  said(): string;
  about(): string;
  probe(op: ModelOp): Promise<EdgeProbe>;
  /** Apply a new step. The id of the step that landed, or null when it did not. */
  apply(op: ModelOp): Promise<number | null>;
  /** Show the step's parent and hold an edit of `node`. */
  beginEdit(node: number, op: ModelOp): Promise<boolean>;
  commitEdit(op: ModelOp): Promise<number | null>;
  abortEdit(): void;
  editing(): boolean;
  /** The stored step's edges, as they are on the solid now showing. */
  matchedEdges(op: ModelOp): number[];
  nodeOp(node: number): ModelOp | null;
  view(): ModelView | null;
  canvas(): HTMLCanvasElement | null;
  setGhost(ghost: Extract<ModelGhost, { kind: "blend" }> | null): void;
  setPreview(shape: ModelSolid | null): void;
  ray(x: number, y: number): { origin: Vec3; direction: Vec3 };
  params(): Params;
  /** The step on screen. Tab edits the step just made only while it is the one showing. */
  current(): number | null;
  /** DE2b: the solid with its faces, for an edge that is moved, and the ghost of the faces beside it. */
  moverSolid(): MoverSolid | null;
  setMoveGhost(positions: Float32Array | null): void;
}

/** A fillet or a chamfer being sized. */
interface Session {
  kind: BlendKind;
  edges: number[];
  /** The press, the way across the edge there on screen, out of the part, what a pixel is, and the size it began with. */
  pull: { x: number; y: number; out: { x: number; y: number }; mmPerPx: number; from: number } | null;
  size: number;
  original: number;
  maxMm: number | null;
  dragging: boolean;
  typing: boolean;
  proved: string | null;
  /** Why the kernel will not take the size now. */
  refused: string;
  editing: boolean;
  /** The radius or distance as typed, when it was an expression. */
  expr?: string;
}

export interface EdgeDragControl {
  /** The open tool, the solid, the mode or the choice changed. */
  sync(): void;
  picksChanged(): void;
  holding(): boolean;
  end(): void;
  /** The numbers of a move of `edge`, in the box at the edge. False when that edge cannot be moved. */
  openMove(edge: number): boolean;
  /** Reopen a step this gesture made: its size, or its two numbers. */
  reopen(node: number): Promise<void>;
}

export function mountEdgeDrag(host: EdgeDragHost): EdgeDragControl {
  let live: Session | null = null;
  /** The edge under the pointer, and the edges a drag of it takes. */
  let lit: { edge: number; edges: number[]; stay: Vec3 | null } | null = null;
  /** Why the lit edge cannot take the chosen drag. */
  let held: string | null = null;
  let hinting = false;
  let lastAt = { x: 48, y: 48 };
  let tab: { at: number; node: number } | null = null;
  let hud: HudMount | null = null;
  let note: PointerNote | null = null;
  let bound = false;
  let probeGen = 0;
  let timer = 0;
  let committing = false;
  const smoothEdges = new WeakMap<object, Map<number, boolean>>();

  const mover = mountEdgeMove({
    ...host,
    highlight: (picks) => host.highlight(picks.map((pick) => pick.index)),
    tell,
    publish(thing, numbers, short) {
      const canvas = host.canvas();
      if (!canvas) return;
      const offset = thing?.op(numbers, false);
      if (offset?.kind === "moveEdges") canvas.dataset.edgeMove = offset.offset.map((value) => (Math.round(value * 100) / 100 + 0).toString()).join(",");
      else delete canvas.dataset.edgeMove;
      if (short == null) delete canvas.dataset.edgeMoveShort;
      else canvas.dataset.edgeMoveShort = String(short);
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
    view.onEdgeHover(onHover);
    view.onEdgeDrag(onDrag);
    window.addEventListener("keydown", onKey, true);
  }

  /** Why a drag that was just let go did nothing, where the pointer is. The readout has it too. */
  function tell(text: string, at: { x: number; y: number }) {
    const parent = host.canvas()?.parentElement;
    if (parent) (note ??= mountPointerNote(parent)).say(text, inFrame(at));
  }

  function inFrame(at: { x: number; y: number }): { x: number; y: number } {
    const frame = host.canvas()?.parentElement?.getBoundingClientRect();
    return frame ? { x: at.x - frame.left, y: at.y - frame.top } : at;
  }

  // --- The box ---

  function openHud(size: number) {
    const parent = host.canvas()?.parentElement;
    if (!parent || !live) return;
    if (!hud) {
      hud = mountHud(parent);
      host.view()?.watchFocus(hud.element);
      hud.onCommit((commit) => {
        if (!live) return;
        const typed = commit.values[0];
        const text = commit.texts[0];
        live.typing = true;
        live.dragging = false;
        // 0, a negative size, or one too small is refused in a sentence, and the box stays open for another number.
        const said = edgeSizeRefusal(live.kind, typed ?? Number.NaN);
        if (said) {
          host.readout(said);
          hud?.setNote(said);
          return;
        }
        live.size = typed!;
        live.expr = text && !isPlainNumber(text) ? text.trim() : undefined;
        live.proved = null;
        void commitSession(true);
      });
      hud.onCancel(() => cancel());
      hud.onClickAway(() => {
        if (live && !live.dragging && !committing) cancel();
      });
      hud.onEdit((values) => {
        const typed = values[0];
        if (!live || typed == null || !Number.isFinite(typed)) return;
        live.typing = true;
        resize(Math.max(0, typed));
      });
    }
    hud.open([{ id: "size", label: live.kind === "fillet" ? "Radius" : "Distance", unit: "mm", value: size, places: 2 }], inFrame(lastAt), host.params());
  }

  // --- What is drawn ---

  function paint() {
    const session = live;
    if (!session) return;
    host.setGhost(session.size > 0 ? { kind: "blend", edges: session.edges, radius: session.size, chamfer: session.kind === "chamfer" } : null);
    if (hud?.shown && !session.typing) hud.setValues([session.size]);
    hud?.setNote(session.refused);
    host.readout(session.refused || edgeDragNote(session.kind, session.size, session.size > 0 ? session.maxMm : null));
    publish();
  }

  /** For a test: what the gesture is doing, on the canvas. */
  function publish() {
    const canvas = host.canvas();
    if (!canvas) return;
    if (!live && !lit) {
      for (const key of ["edgeDrag", "edgeKind", "edgeSize", "edgeEdges", "edgeClamp"]) delete canvas.dataset[key];
      return;
    }
    canvas.dataset.edgeDrag = live?.dragging ? "drag" : live?.typing ? "type" : live?.editing ? "edit" : held ? "held" : "hover";
    canvas.dataset.edgeKind = live?.kind ?? host.action();
    canvas.dataset.edgeSize = String(live?.size ?? 0);
    canvas.dataset.edgeEdges = (live?.edges ?? lit?.edges ?? []).join(",");
    if (live?.maxMm != null && live.size >= live.maxMm - 1e-6) canvas.dataset.edgeClamp = String(live.maxMm);
    else delete canvas.dataset.edgeClamp;
  }

  // --- Hover ---

  /** Whether the edge is smooth, read once per edge of each mesh. */
  function smooth(edge: number): boolean {
    const solid = host.solid();
    if (!solid) return false;
    const key = solid.positions as unknown as object;
    let known = smoothEdges.get(key);
    if (!known) smoothEdges.set(key, (known = new Map()));
    let answer = known.get(edge);
    if (answer == null) {
      const found = solid.edges.find((item) => item.id === edge);
      answer = !!found && smoothEdge(solid, found.points);
      known.set(edge, answer);
    }
    return answer;
  }

  const CURSOR: Record<EdgeAction, string> = { move: "move", tilt: "move", fillet: "grab", chamfer: "grab" };

  /** Say what a drag of `edge` will do now, or why it will do nothing. */
  function offer(edge: number) {
    const action = host.action();
    const edges = goesSomewhere(action) ? [edge] : edgeDragEdges(edge, host.selectedEdges());
    const stay = action === "tilt" ? farEnd(edge) : null;
    lit = { edge, edges, stay };
    held = smooth(edge) ? SMOOTH_EDGE : goesSomewhere(action) ? mover.refusal(edge, stay) : null;
    pin(held ? null : stay);
    host.view()?.setEdgeDrag(held ? "not-allowed" : CURSOR[action]);
    host.readout(held ?? edgeHoverHint(action, edges.length));
    hinting = true;
    publish();
  }

  /** The end of `edge` farther from the pointer on screen: the one that stays when it is tilted. */
  function farEnd(edge: number): Vec3 | null {
    const points = host.solid()?.edges.find((item) => item.id === edge)?.points;
    const view = host.view();
    if (!view || !points || points.length < 6) return null;
    const pose = host.pose();
    const ends = [0, points.length - 3].map((i) => [points[i]!, points[i + 1]!, points[i + 2]!] as Vec3);
    const far = ends.map((end) => {
      const seen = view.projectPoint(applyPose(pose, end));
      return seen ? Math.hypot(seen.x - lastAt.x, seen.y - lastAt.y) : 0;
    });
    return far[0]! > far[1]! ? ends[0]! : ends[1]!;
  }

  /** The dot at the end that stays. */
  function pin(stay: Vec3 | null) {
    host.view()?.setPin(stay ? applyPose(host.pose(), stay) : null);
  }

  function forget() {
    pin(null);
    lit = null;
    held = null;
    hinting = false;
    host.view()?.setEdgeDrag(null);
    publish();
  }

  function onHover(edge: number | null, at: { x: number; y: number } | null) {
    if (at) lastAt = at;
    if (busy()) {
      // With a box open, a drag of its own edge goes on from the number in it. Any other edge waits.
      const mine = edge != null && (live ? live.edges.includes(edge) : mover.edge() === edge);
      lit = mine ? { edge, edges: live?.edges ?? [edge], stay: mover.stay() } : null;
      held = null;
      host.view()?.setEdgeDrag(mine ? CURSOR[live?.kind ?? "move"] : null);
      return;
    }
    if (edge == null || !host.armed()) {
      if (!lit) return;
      const said = hinting;
      forget();
      if (said && host.armed()) host.readout(host.about());
      return;
    }
    const turned = lit?.stay != null && host.action() === "tilt" && String(farEnd(edge)) !== String(lit.stay);
    if (edge !== lit?.edge || turned) offer(edge);
  }

  const busy = () => live != null || mover.holding();

  function picksChanged() {
    // The click already wrote "Edge N" (or the selection count): the hint would hide that sentence.
    if (lit && !live && !goesSomewhere(host.action())) {
      lit = { ...lit, edges: edgeDragEdges(lit.edge, host.selectedEdges()) };
      publish();
    }
  }

  // --- The drag ---

  function onDrag(ev: EdgeDragEvent) {
    lastAt = { x: ev.x, y: ev.y };
    if (mover.holding()) {
      mover.drag(ev, lit?.edge ?? null, null);
      return;
    }
    if (ev.phase === "down") {
      if (committing || !lit) return;
      if (!live && held) {
        host.readout(held);
        tell(held, lastAt);
        return;
      }
      if (!live && goesSomewhere(host.action())) {
        mover.drag(ev, lit.edge, lit.stay);
        return;
      }
      begin(ev);
    } else if (ev.phase === "move") move(ev);
    else if (ev.phase === "up") void finish();
    else cancel();
  }

  function start(kind: BlendKind, edges: number[], size: number, editing: boolean): Session {
    live = { kind, edges, size, original: size, pull: null, maxMm: null, dragging: false, typing: false, proved: null, refused: "", editing };
    host.highlight(edges);
    return live;
  }

  function begin(ev: EdgeDragEvent) {
    // With the box open for some edges, a drag of another one waits.
    if (live && !live.edges.includes(lit!.edge)) return;
    const session = live ?? start(host.action() as BlendKind, lit!.edges, 0, false);
    session.dragging = true;
    session.typing = false;
    session.pull = across(ev, lit!.edge, session.size);
    if (!hud?.shown) openHud(session.size);
    paint();
  }

  /** The direction across the edge on screen where it is pressed, and what a pixel is there. */
  function across(at: { x: number; y: number }, edge: number, size: number): Session["pull"] {
    const view = host.view();
    const solid = host.solid();
    const points = solid?.edges.find((item) => item.id === edge)?.points;
    if (!view || !solid || !points) return null;
    const pose = host.pose();
    const spot = (p: Vec3) => view.projectPoint(applyPose(pose, p));
    let best = Infinity;
    let near: Vec3 | null = null;
    let way = { x: 1, y: 0 };
    let last: { p: Vec3; seen: { x: number; y: number } | null } | null = null;
    for (let i = 0; i + 2 < points.length; i += 3) {
      const p: Vec3 = [points[i]!, points[i + 1]!, points[i + 2]!];
      const seen = spot(p);
      if (last?.seen && seen) {
        const [dx, dy] = [seen.x - last.seen.x, seen.y - last.seen.y];
        const long = Math.hypot(dx, dy);
        const t = long > 0 ? Math.max(0, Math.min(1, ((at.x - last.seen.x) * dx + (at.y - last.seen.y) * dy) / (long * long))) : 0;
        const gap = Math.hypot(at.x - last.seen.x - dx * t, at.y - last.seen.y - dy * t);
        if (gap < best && long > 0) {
          best = gap;
          way = { x: -dy / long, y: dx / long };
          const from = last.p;
          near = [0, 1, 2].map((k) => from[k]! + (p[k]! - from[k]!) * t) as Vec3;
        }
      }
      last = { p, seen };
    }
    const from = near && spot(near);
    if (!near || !from) return null;
    const pxPerMm = Math.max(
      ...([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((step) => {
        const to = spot([near[0] + step[0], near[1] + step[1], near[2] + step[2]]);
        return to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
      }),
    );
    if (pxPerMm <= 1e-3) return null;
    // Out of the part: away from the middle of its edges, as drawn.
    const middle: Vec3 = [0, 0, 0];
    let count = 0;
    for (const item of solid.edges) {
      for (let i = 0; i + 2 < item.points.length; i += 3, count += 1) for (let k = 0; k < 3; k += 1) middle[k]! += item.points[i + k]!;
    }
    const core = spot(middle.map((value) => value / Math.max(1, count)) as Vec3);
    const outward = !core || (from.x - core.x) * way.x + (from.y - core.y) * way.y >= 0;
    return { x: at.x, y: at.y, out: outward ? way : { x: -way.x, y: -way.y }, mmPerPx: 1 / pxPerMm, from: size };
  }

  function move(ev: EdgeDragEvent) {
    const pull = live?.pull;
    if (!live?.dragging || live.typing || !pull) return;
    hud?.move(inFrame(lastAt));
    // A new one counts to either side. One that goes on from a number grows outward and shrinks inward.
    const mm = ((ev.x - pull.x) * pull.out.x + (ev.y - pull.y) * pull.out.y) * pull.mmPerPx;
    resize(blendSize(pull.from > 0 ? pull.from + mm : Math.abs(mm), { round: ev.shift, fine: ev.ctrl || ev.meta, max: live.maxMm }));
  }

  function resize(size: number) {
    const session = live!;
    if (Math.abs(size - session.size) >= 1e-9) {
      session.size = size;
      session.proved = null;
      session.refused = "";
      host.setPreview(null);
    }
    paint();
    window.clearTimeout(timer);
    const gen = ++probeGen;
    // The pointer is still moving: the kernel waits until it has been still. A drag stops at the largest size that fits;
    // a typed size is the person's number: it is refused, not changed.
    if (size >= EDGE_MIN_MM) timer = window.setTimeout(() => void check(gen, !session.typing), GHOST_PROBE_WAIT_MS);
  }

  async function finish() {
    const session = live;
    if (!session?.dragging) return;
    session.dragging = false;
    if (session.editing && Math.abs(session.size - session.original) < 1e-9) return;
    if (session.size < EDGE_MIN_MM && !session.typing) {
      if (!session.editing) cancel();
      return;
    }
    await commitSession(session.typing);
  }

  async function check(gen: number, clampAgain: boolean): Promise<boolean> {
    const session = live;
    if (!session || gen !== probeGen || session.size < EDGE_MIN_MM) return false;
    const op = edgeDragOp(session.kind, session.edges, session.size);
    const key = JSON.stringify(op);
    if (session.proved === key) return true;
    const answer = await host.probe(op);
    if (gen !== probeGen || live !== session) return false;
    if (answer.ok) {
      session.proved = key;
      host.setPreview(answer.shape);
      return true;
    }
    host.setPreview(null);
    session.maxMm = answer.maxMm;
    if (clampAgain && answer.maxMm != null && session.size > answer.maxMm + 1e-6) {
      session.size = answer.maxMm;
      session.proved = null;
      paint();
      return check(++probeGen, false);
    }
    session.refused = edgeDragRefusal(answer.error, answer.maxMm);
    paint();
    return false;
  }

  /** Apply the session. `typed`: the number is the person's own, so it is refused rather than changed, and the box stays. */
  async function commitSession(typed: boolean) {
    const session = live;
    if (!session || committing) return;
    committing = true;
    try {
      window.clearTimeout(timer);
      const ok = await check(++probeGen, !typed);
      if (live !== session) return;
      if (!ok) {
        if (typed || session.editing) {
          session.typing = true;
          return;
        }
        // A box left open after a drag would keep the pointer from every other edge.
        const why = session.refused || "This edge cannot be rounded here.";
        cancel(true);
        host.readout(why);
        tell(why, lastAt);
        return;
      }
      const made = edgeDragOp(session.kind, session.edges, session.size);
      const op = session.expr ? { ...made, exprs: { modelBlend: session.expr } } : made;
      // Drop the session before the view is replaced, so that refresh does not cancel the edit it is committing.
      clear();
      const node = session.editing ? await host.commitEdit(op) : await host.apply(op);
      if (node != null) {
        tab = { at: performance.now(), node };
        host.readout(edgeAppliedNote(session.kind, session.size));
        return;
      }
      if (session.editing && host.editing()) host.abortEdit();
      tell(host.said(), lastAt);
    } finally {
      committing = false;
    }
  }

  function clear() {
    window.clearTimeout(timer);
    probeGen += 1;
    live = null;
    hud?.close();
    host.setGhost(null);
    host.setPreview(null);
    forget();
  }

  /** Drop the size being set. `quiet` leaves the readout to whoever called. */
  function cancel(quiet = false) {
    const session = live;
    if (!session) return;
    clear();
    host.restoreHighlight();
    if (session.editing) host.abortEdit();
    else if (!quiet && host.armed()) host.readout(host.about());
  }

  // --- Keys ---

  function onKey(ev: KeyboardEvent) {
    if (ev.defaultPrevented || document.documentElement.dataset.overlay || host.stage() !== "model") return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey || busy()) return;
    if (tab && tab.node !== host.current()) tab = null;
    if (ev.key === "Tab" && !ev.shiftKey && tab && tabStillOpen(tab.at, performance.now())) {
      ev.preventDefault();
      ev.stopPropagation();
      const node = tab.node;
      tab = null;
      void reopen(node);
      return;
    }
    // "-2" is refused rather than read as 2. Letters stay with the tool keys until the box is open, and then the box
    // takes them.
    if (!lit || held || !startsNumber(ev)) return;
    ev.preventDefault();
    // The box listens on the window too, once it was mounted: it would take this same key again, and make 22 of a 2.
    ev.stopImmediatePropagation();
    if (goesSomewhere(host.action())) {
      if (!mover.open(lit.edge, null, lit.stay)) return;
      typeInto(mover.box(), ev.key);
      return;
    }
    start(host.action() as BlendKind, lit.edges, 0, false).typing = true;
    openHud(0);
    paint();
    typeInto(hud?.element ?? null, ev.key);
  }

  async function reopen(node: number) {
    const op = host.nodeOp(node);
    if (!op || (op.kind !== "fillet" && op.kind !== "chamfer" && op.kind !== "moveEdges")) return;
    if (!(await host.beginEdit(node, op))) return;
    const edges = host.matchedEdges(op);
    if (op.kind === "moveEdges" ? edges.length === 1 && mover.open(edges[0]!, op, op.stay ?? null) : edges.length > 0) {
      if (op.kind === "moveEdges") return;
      start(op.kind, edges, op.size, true);
      paint();
      openHud(op.size);
      host.readout(`${edgeDragNote(op.kind, op.size, null)} Enter sets the size, Esc cancels.`);
      return;
    }
    host.abortEdit();
    host.readout("This step's edges are not on this solid any more: pick them again.");
  }

  function sync() {
    bind();
    const view = host.view();
    if (!view) return;
    // An edit opens its own solid, and its box stays while that lands. A history jump drops the edit, and leaves its readout.
    const on = host.armed();
    const dropped = (editing: boolean) => (editing ? !host.editing() : !on);
    if (live && dropped(live.editing)) cancel(true);
    if (mover.holding() && dropped(mover.editing())) mover.cancel(true);
    view.setEdgeHover(on);
    // The solid, or what a drag does, may have changed: the next move asks again.
    if (!busy()) forget();
  }

  return {
    sync,
    picksChanged,
    holding: busy,
    openMove(edge) {
      return !busy() && host.armed() && mover.open(edge, null, null);
    },
    reopen,
    end() {
      tab = null;
      cancel(true);
      mover.cancel(true);
    },
  };
}
