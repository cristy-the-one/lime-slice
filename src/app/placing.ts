/**
 * The one drag that puts a thing somewhere else: an edge (DE2), a face that turns or a hole, pocket or boss (DE3 of
 * docs/plan-direct-edit.md). While the pointer moves, only a sketch of it is drawn. Once it rests, the kernel says where
 * it goes: there, or the nearest place where the part still holds. Release applies that. The box at the pointer takes its
 * numbers. `Placeable` says what is dragged; the hover, the keys and Tab belong to whoever hands it over.
 */

import { mountHud, type HudCommit, type HudMount, type Params } from "../interact/hud";
import { GHOST_PROBE_WAIT_MS } from "../interact/ghosts";
import { FACE_SNAP_PX } from "../interact/drag-axis";
import { doneNote, liveNote, type Placeable, shortNote } from "../interact/placeable";
import { type Affine, applyPose, inversePose, turnDir } from "../model-space";
import type { Vec3 } from "../model-drag";
import type { ModelOp } from "../model-tree";
import type { ModelPick, ModelSolid, ModelView } from "../model-view";

/** What the kernel said to a step before it is made. `settled` and `nearest` are read by the thing that asked. */
export interface PlaceProbe {
  ok: boolean;
  error: string;
  shape: ModelSolid | null;
  settled?: unknown;
  nearest?: unknown;
}

export interface PlacingHost {
  pose(): Affine;
  highlight(picks: readonly ModelPick[]): void;
  restoreHighlight(): void;
  readout(message: string): void;
  /** What the readout says now: the engine's reason, after an apply it refused. */
  said(): string;
  about(): string;
  probe(op: ModelOp): Promise<PlaceProbe>;
  /** Apply a new step. The id of the step that landed, or null when it did not. */
  apply(op: ModelOp): Promise<number | null>;
  commitEdit(op: ModelOp): Promise<number | null>;
  abortEdit(): void;
  view(): ModelView | null;
  canvas(): HTMLCanvasElement | null;
  setPreview(shape: ModelSolid | null): void;
  /** Its triangles where the pointer has it, in the solid's frame. */
  setMoveGhost(positions: Float32Array | null): void;
  ray(x: number, y: number): { origin: Vec3; direction: Vec3 };
  params(): Params;
  /** A sentence at the pointer, for a drag that did nothing. */
  tell(text: string, at: { x: number; y: number }): void;
  /** For a test: what is being placed, and how far short it settles. Null when nothing is. */
  publish(thing: Placeable | null, numbers: readonly number[], short: number | null): void;
  /** The step landed: Tab reopens it. */
  landed(node: number): void;
}

/** A press, a drag or its end, as the view reports it. */
export interface PlaceEvent {
  phase: "down" | "move" | "up" | "cancel";
  x: number;
  y: number;
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
}

interface Session {
  thing: Placeable;
  numbers: number[];
  /** The point under the press, or null while only the box is open. */
  grab: Vec3 | null;
  /** The numbers when it was pressed: a step being edited goes on from where it is. */
  from: readonly number[];
  dragging: boolean;
  typing: boolean;
  editing: boolean;
  /** The kernel's answer for `numbers`: the step and how far short it stops, or why it cannot be. */
  answer: { op: ModelOp; numbers: number[]; short: number | null } | { refused: string } | null;
}

export interface Placing {
  /** A drag, from the press on. `at` is the point pressed, in the solid's frame, when the view knows it. */
  drag(ev: PlaceEvent, thing: Placeable | null, at?: Vec3 | null): void;
  /** Its numbers, in the box beside it. */
  open(thing: Placeable, numbers: readonly number[], editing: boolean): boolean;
  /** The box, once it was opened. */
  box(): HTMLElement | null;
  holding(): boolean;
  held(): Placeable | null;
  editing(): boolean;
  /** For a test: "drag", "type" or "edit" while something is held. */
  state(): string | null;
  /** Drop it. `quiet` leaves the readout to whoever called. */
  cancel(quiet?: boolean): void;
}

export function mountPlacing(host: PlacingHost): Placing {
  let live: Session | null = null;
  let hud: HudMount | null = null;
  let gen = 0;
  let timer = 0;
  let committing = false;
  let at = { x: 48, y: 48 };

  const turned = (dir: Vec3) => turnDir(host.pose(), dir);
  const posed = (p: Vec3) => applyPose(host.pose(), p);

  function start(thing: Placeable, numbers: readonly number[], editing: boolean): Session {
    host.highlight(thing.picks);
    host.view()?.setPin(thing.pin ? posed(thing.pin) : null);
    host.view()?.setHinge(thing.line ? [posed(thing.line[0]), posed(thing.line[1])] : null);
    return (live = { thing, numbers: [...numbers], grab: null, from: thing.rest, dragging: false, typing: false, editing, answer: null });
  }

  function drag(ev: PlaceEvent, thing: Placeable | null, pressed: Vec3 | null = null) {
    if (ev.phase === "down") {
      // With the box open for one thing, another one waits.
      if (committing || !thing || (live && thing.id !== live.thing.id)) return;
      const session = live ?? start(thing, thing.rest, false);
      at = { x: ev.x, y: ev.y };
      session.grab = pressed ?? session.thing.grab(ray(ev));
      session.from = [...session.numbers];
      session.dragging = true;
      session.typing = false;
      openHud();
      paint();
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

  function move(ev: PlaceEvent) {
    const session = live!;
    at = { x: ev.x, y: ev.y };
    hud?.move(inFrame(at));
    if (session.typing) return;
    const moved = session.thing.pointer(session.grab!, ray(ev));
    if (!moved) return;
    set(session.thing.snap(moved.map((value, i) => session.from[i]! + value), FACE_SNAP_PX * mmPerPx(session), { round: ev.shift, fine: ev.ctrl || ev.meta }));
  }

  function set(numbers: number[]) {
    const session = live;
    if (!session) return;
    if (numbers.some((value, i) => value !== session.numbers[i])) {
      session.numbers = numbers;
      session.answer = null;
      host.setPreview(null);
      if (!session.typing) hud?.setValues(fields(session).map((field) => field.value));
    }
    paint();
    window.clearTimeout(timer);
    const mine = ++gen;
    if (session.answer == null && size(session) >= session.thing.least) timer = window.setTimeout(() => void ask(mine), GHOST_PROBE_WAIT_MS);
  }

  /** How many millimetres a pixel is there, for the snaps' reach. */
  function mmPerPx({ thing }: Session): number {
    const view = host.view();
    const from = view?.projectPoint(posed(thing.middle));
    const seen = thing.axes.map((axis) => {
      const to = view?.projectPoint(posed([thing.middle[0] + axis[0], thing.middle[1] + axis[1], thing.middle[2] + axis[2]]));
      return from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
    });
    const most = Math.max(...seen);
    return most > 0.5 ? 1 / most : 0;
  }

  const size = ({ thing, numbers }: Session) => thing.amount(numbers);
  const fields = ({ thing, numbers }: Session) => thing.fields(numbers, turned);
  const placed = (session: Session) => (session.answer && "op" in session.answer ? session.answer : null);

  function paint() {
    const session = live;
    if (!session) return;
    const { thing, numbers } = session;
    const there = placed(session);
    // Once the kernel has drawn its own answer, that is what is seen.
    const drawn = size(session) > 0 && !there;
    host.setMoveGhost(drawn ? thing.ghost(numbers) : null);
    host.view()?.setOutline((drawn && thing.outline?.(numbers).map((line) => line.map(posed))) || null);
    const short = there?.short ?? null;
    // From where it settles to where the pointer asks for it.
    const line = short != null && there ? thing.gap(there.numbers, numbers) : null;
    host.view()?.setAlign(line ? [posed(line[0]), posed(line[1])] : null);
    const refused = session.answer && "refused" in session.answer ? session.answer.refused : null;
    host.readout(refused ?? liveNote(thing, short == null && there ? there.numbers : numbers, short));
    // The same under the box: that is where the eyes are.
    hud?.setNote(refused ?? (short != null ? shortNote(thing, short) : ""));
    host.publish(thing, numbers, short);
  }

  /** A drag settles. A typed place is the person's own: it is refused with the nearest one that works, not changed. */
  async function ask(mine: number): Promise<boolean> {
    const session = live;
    if (!session || mine !== gen) return false;
    if (session.answer) return "op" in session.answer;
    const { thing, numbers } = session;
    const got = await host.probe(thing.op(numbers, !session.typing));
    if (mine !== gen || live !== session) return false;
    if (got.ok) {
      session.answer = thing.settled(got.settled) ?? { op: thing.op(numbers, false), numbers: [...numbers], short: null };
      // It only goes one of the ways it was asked for: the box shows that one, not the pointer.
      if (session.answer.short == null && !session.typing) hud?.setValues(thing.fields(session.answer.numbers, turned).map((field) => field.value));
      host.setPreview(got.shape);
    } else {
      const nearest = thing.nearest(got.nearest);
      const place = nearest
        ? ` The nearest place that works is ${thing.fields(nearest, turned).map((field) => `${field.label} ${Math.round(field.value * 100) / 100}${field.unit === "°" ? "°" : ""}`).join(", ")}.`
        : "";
      session.answer = { refused: `${got.error.replace(/\.$/, "")}.${place}` };
      host.setPreview(null);
    }
    paint();
    return got.ok;
  }

  async function commit(typed: boolean) {
    const session = live;
    if (!session || committing) return;
    if (size(session) < session.thing.least) {
      if (!typed && !session.editing) cancel();
      else host.readout(`${session.thing.ask} Esc cancels.`);
      return;
    }
    committing = true;
    try {
      window.clearTimeout(timer);
      const ok = await ask(++gen);
      if (live !== session) return;
      const there = placed(session);
      if (!ok || !there) {
        const why = session.answer && "refused" in session.answer ? session.answer.refused : "This could not be done here.";
        // A typed place stays in the box for another number. A drag that has nowhere to go leaves the part as it was.
        if (typed || session.editing) session.typing = true;
        else {
          cancel(true);
          host.readout(why);
          host.tell(why, at);
        }
        return;
      }
      // Dropped before the view is replaced, so that refresh does not cancel the step it is committing.
      clear();
      const node = session.editing ? await host.commitEdit(there.op) : await host.apply(there.op);
      if (node == null) {
        if (session.editing) host.abortEdit();
        host.tell(host.said(), at);
        return;
      }
      host.landed(node);
      host.readout(doneNote(session.thing, there.numbers, there.short));
    } finally {
      committing = false;
    }
  }

  function clear() {
    gen += 1;
    window.clearTimeout(timer);
    live = null;
    hud?.close();
    host.setMoveGhost(null);
    host.view()?.setOutline(null);
    host.setPreview(null);
    host.view()?.setPin(null);
    host.view()?.setHinge(null);
    host.view()?.setAlign(null);
    host.publish(null, [], null);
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
        set(typed(live, values));
      });
      hud.onCommit((done: HudCommit) => {
        if (!live) return;
        live.typing = true;
        live.dragging = false;
        set(typed(live, done.values));
        void commit(true);
      });
      hud.onCancel(() => cancel());
      hud.onClickAway(() => {
        if (live && !live.dragging && !committing) cancel();
      });
    }
    hud.open(fields(live), inFrame(at), host.params());
  }

  /** A field that holds no number yet leaves its own as it was. */
  const typed = ({ thing, numbers }: Session, values: readonly number[]) => thing.typed(values, turned).map((value, i) => (Number.isFinite(value) ? value : numbers[i]!));

  return {
    drag,
    box: () => hud?.element ?? null,
    open(thing, numbers, editing) {
      if (live || committing) return false;
      const session = start(thing, numbers, editing);
      session.typing = true;
      const spot = host.view()?.projectPoint(posed(thing.middle));
      if (spot) at = spot;
      openHud();
      set(session.numbers);
      host.readout(`${thing.ask} Enter sets it, Esc cancels.`);
      return true;
    },
    holding: () => live != null || committing,
    held: () => live?.thing ?? null,
    editing: () => !!live?.editing,
    state: () => (!live ? null : live.dragging ? "drag" : live.editing ? "edit" : "type"),
    cancel,
  };
}

/** A digit, a decimal, a minus or an opening parenthesis starts a number over what is lit. */
export const startsNumber = (ev: KeyboardEvent): boolean => !ev.repeat && /^[0-9.(-]$/.test(ev.key);

/** The first character is written into the box: its key would also be a workspace tab's shortcut (4 is Preview). */
export function typeInto(box: HTMLElement | null, key: string) {
  const input = box?.querySelector("input");
  if (!input) return;
  input.value = key;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
