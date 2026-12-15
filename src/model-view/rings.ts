/**
 * Model's rotation rings, on the one shared gizmo (docs/plan-rotation-gizmo.md, step R4). Workplane, Set origin, Boolean,
 * Split, Split to print and Revolve give ring handles (src/model-drag.ts, src/ui/split-print.ts, src/sketch/revolve.ts);
 * they are drawn here, on the pivot each tool turns about (D1), each ring one field of a gimbal (D7), so its readout and
 * its snap are the field's own value.
 *
 * A drag reads out at its grip. Shift snaps the value to 15°, with the ticks; Ctrl turns it at a tenth of the speed;
 * digits typed while the ring is held set it (D5) and Enter keeps it; Esc puts it back and leaves no step. A press on a
 * ring's band that never moves is a click on what lies under it, so a face or a sketch region under the rings can still
 * be picked.
 */
import * as THREE from "three";
import { rotationGizmo, type GizmoRing, type GizmoSpec } from "../rotation-gizmo";
import { type DragHandle, type FinePointer, moveFine, startFine, wrapDegrees } from "../model-drag";
import { typedAngleChar, typedAngleMinus, wrapTurn } from "../gizmo-math";
import type { Bounds } from "../mesh-place";
import type { ViewCtx } from "./ctx";

/** A press on a ring's band that moves no further than this, in pixels, is a click on what lies under it. */
const BAND_SLOP_PX = 4;
/** Every Model ring snaps its value to whole steps of this (D2). */
const SNAP_DEG = 15;

interface RingDrag {
  handle: DragHandle;
  index: number;
  pointerId: number;
  /** The press. One on a band waits here until it moves past the slop. */
  press: PointerEvent;
  /** The pointer's total in degrees, once the drag has begun. */
  follow: ((x: number, y: number) => number) | null;
  fine: FinePointer;
  /** The field's value at the press. */
  start: number;
  total: number;
  /** Digits typed while the ring is held (D5), or null while the pointer leads. */
  typed: string | null;
  /** The value last sent, as the field takes it, and whether a move sent one. */
  sent: number;
  moved: boolean;
}

export function installRings(ctx: ViewCtx): void {
  const { camera, canvas, controls, scene } = ctx;
  const rings = rotationGizmo(canvas, camera, () => ctx.kick());
  const group = new THREE.Group();
  group.name = "rings";
  scene.add(group);
  ctx.rings = rings;
  ctx.ringHandles = [];
  ctx.setRingHandles = setRingHandles;
  ctx.syncRings = syncRings;
  ctx.ringRadius = () => (group.children.length ? rings.radius() : null);
  ctx.ringPress = ringPress;
  ctx.ringMove = ringMove;
  ctx.ringUp = ringUp;
  ctx.ringHover = ringHover;
  ctx.ringBusy = () => hot >= 0 || !!drag || held !== null;
  ctx.projectRings = projectRings;
  ctx.ringEntries = ringEntries;

  let drag: RingDrag | null = null;
  /** A drag ended by a key with the button still down: the pointer stays captured until it is let go, so the camera holds. */
  let held: number | null = null;
  /** The ring under the pointer. */
  let hot = -1;
  /** The ring handles drawn, in the gizmo's order. */
  let shown: DragHandle[] = [];
  /** Where the rings stand and how large, before the screen clamp. A drag keeps the ones it began on. */
  let pivot: THREE.Vector3 | null = null;
  let radius = 1;
  let heldSeat: { pivot: THREE.Vector3; radius: number } | null = null;
  /** What the rings were last built from, so a still tool does not build them again each time its handles are set. */
  let drawn = "";
  /** Each ring's value as last drawn: a value changed away from the rings (typed, undone) draws its change a moment. */
  const lastValues = new Map<string, number>();

  // Before Model's own Esc and the heads-up fields' listeners, which the Model module registers after its view, so a
  // held ring takes its keys first (study risk 5).
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", (ev) => {
    if (drag?.follow && ev.key === "Shift") emit(false);
  }, true);
  // The system took the pointer away (a window switch, a pen out of range): the drag is put back, as Esc puts it.
  canvas.addEventListener("lostpointercapture", (ev) => {
    if (held === ev.pointerId) {
      held = null;
      release(ev.pointerId);
    }
    if (drag?.pointerId !== ev.pointerId) return;
    if (drag.follow) finish(false, true);
    else {
      drag = null;
      heldSeat = null;
      ctx.down = null;
      release(ev.pointerId);
    }
  });

  const idOf = (handle: DragHandle) => `${handle.id}/${handle.fields[0] ?? ""}`;

  function setRingHandles(next: DragHandle[]) {
    ctx.ringHandles = next;
    // A tool that closed under a drag takes its rings with it: the drag is over, put back as Esc puts it (so the tool
    // forgets the gesture it was holding), and the release waits.
    if (drag && !next.some((handle) => idOf(handle) === idOf(drag!.handle))) {
      const d = drag;
      abandon(d);
      if (d.moved) ctx.handleCb({ handle: d.handle, values: [d.start], phase: "cancel" });
    }
    syncRings();
  }

  function colorOf(color: DragHandle["color"]): string {
    if (color === "x") return ctx.colors.axisX;
    if (color === "y") return ctx.colors.axisY;
    if (color === "z") return ctx.colors.axisZ;
    // An axis that is not one of the frame's (a tilted cut's, a revolve's): the joint colour (rule 2).
    return ctx.colors.pose;
  }

  /** The size of what turns: the Boolean's primitive, else the solid, else the revolve's ghost. */
  function sizeNow(): number {
    const ghost = ctx.ghost?.kind === "primitive" ? ctx.ghostBounds() : null;
    if (ghost) return ghost.max.distanceTo(ghost.min) / 2;
    const solid = ctx.solidBox;
    if (solid) return Math.hypot(solid.max[0] - solid.min[0], solid.max[1] - solid.min[1], solid.max[2] - solid.min[2]) / 2;
    const any = ctx.ghostBounds();
    return any ? any.max.distanceTo(any.min) / 2 : 20;
  }

  /** What the grips stay clear of on screen: the thing that turns, or for a revolve's axis line its own pivot. */
  function boundsFor(frame: string, at: THREE.Vector3): Bounds | null {
    if (frame === "joint") return { min: [at.x, at.y, at.z], max: [at.x, at.y, at.z] };
    const ghost = ctx.ghost?.kind === "primitive" ? ctx.ghostBounds() : null;
    if (ghost) return { min: [ghost.min.x, ghost.min.y, ghost.min.z], max: [ghost.max.x, ghost.max.y, ghost.max.z] };
    const solid = ctx.solidBox;
    return solid ? { min: [...solid.min], max: [...solid.max] } : null;
  }

  /** Draw the rings the handles describe now: built again only when something they show changed. */
  function syncRings() {
    const handles = ctx.ringHandles.filter((handle) => handle.turn).slice(0, 3);
    if (handles.length === 0) {
      if (drawn) {
        drawn = "";
        group.clear();
        rings.set(null, null);
        rings.setSnapping(false);
        setHot(-1);
        ctx.kick();
      }
      shown = [];
      pivot = null;
      heldSeat = null;
      lastValues.clear();
      delete canvas.dataset.ringHub;
      return;
    }
    const turn = handles[0]!.turn!;
    const at = heldSeat?.pivot ?? new THREE.Vector3(...turn.pivot);
    const size = heldSeat?.radius ?? Math.max((turn.size ?? sizeNow()) * 1.08, 1);
    const wrap = handles.some((handle) => handle.turn!.wrap);
    const rows: GizmoRing[] = handles.map((handle) => {
      const own = handle.turn!;
      return {
        direction: new THREE.Vector3(...handle.dir).normalize(),
        letter: own.letter,
        color: colorOf(handle.color),
        field: own.field ?? `#${handle.fields[0]}`,
        ...(own.lights ? { lights: own.lights } : {}),
        angle: handle.values[0] ?? 0,
        arm: new THREE.Vector3(...own.arm).normalize(),
        ...(handle.min !== undefined ? { min: handle.min } : {}),
        ...(handle.max !== undefined ? { max: handle.max } : {}),
      };
    });
    const key = `model|${turn.frame}|${handles.map((handle) => `${idOf(handle)}/${handle.cutIndex ?? ""}`).join(",")}`;
    const bounds = boundsFor(turn.frame, at);
    const round = (v: THREE.Vector3) => v.toArray().map((n) => n.toFixed(4)).join(",");
    const change = JSON.stringify([
      key, round(at), size.toFixed(3), wrap, bounds,
      rows.map((row) => [round(row.direction), row.letter, row.color, row.field, row.lights ?? "", row.angle!.toFixed(4), round(row.arm!), row.min ?? "", row.max ?? ""]),
    ]);
    if (change === drawn) return;
    drawn = change;
    // A value changed away from the rings (typed in its field, undone) draws its change on its ring a moment (rule 9).
    // A drag's own values are its own, and a ring that was not drawn has nothing to change from.
    handles.forEach((handle, i) => {
      const value = handle.values[0] ?? 0;
      const before = lastValues.get(idOf(handle));
      lastValues.set(idOf(handle), value);
      if (drag || before === undefined) return;
      if (Math.abs(wrap ? wrapTurn(value - before) : value - before) > 1e-6) rows[i]!.flashFrom = before;
    });
    shown = handles;
    pivot = at;
    radius = size;
    const spec: GizmoSpec = { key, pivot: at, radius: size, frame: turn.frame, rings: rows, snapDeg: SNAP_DEG, readout: "absolute", wrap };
    group.clear();
    for (const mesh of rings.set(spec, bounds)) group.add(mesh);
    ctx.kick();
  }

  function setHot(index: number) {
    if (index === hot) return;
    hot = index;
    rings.highlight(index);
    // The gizmo cleared the cursor; the view's own handles set theirs again.
    if (index < 0) ctx.paintHandles();
  }

  /** The section and stress arrows are controls of their own: a ring's band gives way to them as to a handle. */
  const overArrow = (x: number, y: number) => ctx.stressArrowHit(x, y) || ctx.sectionHit(x, y);

  /** The ring under the page point: its grip first, then its band where no other handle is (`overHandle`) or arrow. */
  function ringAt(x: number, y: number, overHandle: () => boolean): THREE.Object3D | undefined {
    if (!group.children.length) return undefined;
    return rings.pick(x, y, "grip") ?? (overHandle() || overArrow(x, y) ? undefined : rings.pick(x, y, "band"));
  }

  function ringHover(ev: PointerEvent | null, overHandle = false): boolean {
    if (drag || held !== null) return true;
    const ring = ev ? ringAt(ev.clientX, ev.clientY, () => overHandle) : undefined;
    setHot((ring?.userData.axis as number | undefined) ?? -1);
    return !!ring;
  }

  function release(pointerId: number) {
    if (!ctx.sketchAnim && !ctx.viewHelper.animating) controls.enabled = true;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  }

  function ringPress(ev: PointerEvent): boolean {
    if (ev.button !== 0 || drag || held !== null || !group.children.length) return false;
    const grip = rings.pick(ev.clientX, ev.clientY, "grip");
    const ring = grip ?? (ctx.handleAt(ev.clientX, ev.clientY) || overArrow(ev.clientX, ev.clientY) ? undefined : rings.pick(ev.clientX, ev.clientY, "band"));
    const index = ring?.userData.axis as number | undefined;
    const handle = index === undefined ? undefined : shown[index];
    if (!handle || index === undefined || !pivot) return false;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    const start = handle.values[0] ?? 0;
    drag = { handle, index, pointerId: ev.pointerId, press: ev, follow: null, fine: startFine(ev.clientX, ev.clientY, ev.ctrlKey || ev.metaKey), start, total: 0, typed: null, sent: start, moved: false };
    heldSeat = { pivot: pivot.clone(), radius };
    if (grip) {
      if (!begin(drag)) abandon(drag);
    } else if (!ctx.sketchCapture) {
      // A band press that never moves is the click it would have been: the view's click handler takes it then.
      ctx.down = { x: ev.clientX, y: ev.clientY };
    }
    return true;
  }

  /** The drag begins, from where it was pressed: the ring is hot and the readout shows. */
  function begin(d: RingDrag): boolean {
    const mesh = group.children[d.index];
    const follow = mesh ? rings.follow(mesh, d.press.clientX, d.press.clientY) : null;
    if (!follow) return false;
    d.follow = follow;
    ctx.down = null;
    hot = d.index;
    rings.highlight(d.index, true);
    canvas.dataset.turnActive = String(d.index);
    ctx.kick();
    return true;
  }

  /** A press that cannot turn its ring: nothing changed, and the release waits. */
  function abandon(d: RingDrag) {
    if (d.follow) rings.end(false);
    drag = null;
    heldSeat = null;
    held = d.pointerId;
    ctx.down = null;
    delete canvas.dataset.turnActive;
    rings.highlight(-1);
    hot = -1;
  }

  function ringMove(ev: PointerEvent): boolean {
    if (held !== null && ev.pointerId === held) return true;
    const d = drag;
    if (!d || ev.pointerId !== d.pointerId) return false;
    if (!d.follow) {
      if (Math.hypot(ev.clientX - d.press.clientX, ev.clientY - d.press.clientY) <= BAND_SLOP_PX) return true;
      if (!begin(d)) {
        abandon(d);
        return true;
      }
    }
    // Ctrl moves the pointer the drag follows at a tenth of the speed (D2).
    d.fine = moveFine(d.fine, ev.clientX, ev.clientY, ev.ctrlKey || ev.metaKey);
    d.total = d.follow!(d.fine.x, d.fine.y);
    emit(ev.shiftKey);
    return true;
  }

  /**
   * Send the drag's value: the typed number if there is one, else the field's value plus the pointer's total, snapped to
   * whole steps of the value while Shift is held, held at the ring's stops.
   */
  function emit(shift: boolean) {
    const d = drag;
    if (!d?.follow) return;
    rings.setSnapping(shift);
    // Until a digit is typed ("-" or "." alone), the pointer still leads.
    const typed = d.typed !== null && /\d/.test(d.typed) ? Number.parseFloat(d.typed) : null;
    const exact = typed !== null && Number.isFinite(typed);
    const target = exact ? rings.typedTurn(typed) : shift ? rings.snap(d.total) : d.total;
    const places = d.fine.fine ? 100 : 10;
    const asked = exact || shift ? d.start + target : Math.round((d.start + target) * places) / places;
    rings.update(asked - d.start);
    let value = asked;
    if (d.handle.min !== undefined) value = Math.max(d.handle.min, value);
    if (d.handle.max !== undefined) value = Math.min(d.handle.max, value);
    const sent = d.handle.turn?.wrap ? wrapDegrees(value) : value;
    if (d.moved && sent === d.sent) return;
    d.sent = sent;
    d.moved = true;
    ctx.handleCb({ handle: d.handle, values: [sent], phase: "move" });
    syncRings();
  }

  /** End a drag: kept (let go, Enter) leaves one step; put back (Esc, a lost pointer) leaves the value it began with. */
  function finish(kept: boolean, released: boolean) {
    const d = drag;
    if (!d) return;
    drag = null;
    heldSeat = null;
    if (released) release(d.pointerId);
    else held = d.pointerId;
    delete canvas.dataset.turnActive;
    if (d.follow) rings.end(kept);
    rings.highlight(-1);
    hot = -1;
    // A grip pressed and let go without a move changes nothing: no step, and no field rewritten from its rounded text.
    if (kept && d.follow && d.moved) ctx.handleCb({ handle: d.handle, values: [d.sent], phase: "end" });
    else if (!kept && d.moved) {
      // The value goes back where it was: no wedge for it.
      lastValues.set(idOf(d.handle), d.start);
      ctx.handleCb({ handle: d.handle, values: [d.start], phase: "cancel" });
    }
    syncRings();
    ctx.paintHandles();
    ctx.kick();
  }

  function ringUp(ev: PointerEvent): boolean {
    if (held !== null && ev.pointerId === held) {
      held = null;
      release(ev.pointerId);
      ctx.paintHandles();
      return true;
    }
    const d = drag;
    if (!d || ev.pointerId !== d.pointerId) return false;
    if (!d.follow) {
      // A band press that never moved: the click on what lies under the ring.
      drag = null;
      heldSeat = null;
      release(ev.pointerId);
      if (ev.type === "pointercancel") {
        ctx.down = null;
        return true;
      }
      if (ctx.sketchCapture) {
        ctx.sketchCb(ctx.sketchPointerEvent("down", d.press));
        ctx.sketchCb(ctx.sketchPointerEvent("up", ev));
        return true;
      }
      return false;
    }
    // Let go keeps the turn; a pointer the system took away (a pen out of range, capture lost) puts it back.
    finish(ev.type === "pointerup", true);
    return true;
  }

  /** While a ring is held: Esc puts it back, Shift snaps at once, digits set the value and Enter keeps it (D5). */
  function onKey(ev: KeyboardEvent) {
    const d = drag;
    if (!d || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta") return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === "Escape") {
      if (d.follow) finish(false, false);
      else abandon(d);
      return;
    }
    if (ev.key === "Shift") {
      // A band press still waiting to be a click is not turned by a held Shift's repeats.
      if (d.follow && !ev.repeat) emit(true);
      return;
    }
    if (ev.key === "Enter") {
      if (!d.follow) return;
      emit(ev.shiftKey);
      finish(true, false);
      return;
    }
    let text = d.typed;
    const char = typedAngleChar(ev);
    if (char !== null) text = (text ?? "") + char;
    else if (typedAngleMinus(ev)) text = text?.startsWith("-") ? text.slice(1) || null : "-" + (text ?? "");
    else if (ev.key === "Backspace" && text !== null) text = text.slice(0, -1) || null;
    else return;
    if (!d.follow && !begin(d)) {
      abandon(d);
      return;
    }
    d.typed = text;
    rings.typed(text);
    emit(ev.shiftKey);
  }

  function projectRings() {
    if (group.children.length) rings.project(canvas.getBoundingClientRect());
  }

  /** Each ring's grip under its handle's id, its seat the pivot, and the hub, for a test to find them. */
  function ringEntries(width: number, height: number): { grips: string[]; seats: string[] } {
    const grips: string[] = [];
    const seats: string[] = [];
    if (!group.children.length || !pivot) return { grips, seats };
    const hub = pivot.clone().project(camera);
    const hx = (hub.x * 0.5 + 0.5) * width;
    const hy = (-hub.y * 0.5 + 0.5) * height;
    const at = rings.grips();
    shown.forEach((handle, i) => {
      const grip = at[i];
      if (grip) grips.push(`${handle.id}:${Math.round(grip.x)},${Math.round(grip.y)}`);
      seats.push(`${handle.id}:${Math.round(hx)},${Math.round(hy)}`);
    });
    const text = `${hx.toFixed(1)},${hy.toFixed(1)}`;
    if (canvas.dataset.ringHub !== text) canvas.dataset.ringHub = text;
    return { grips, seats };
  }
}
