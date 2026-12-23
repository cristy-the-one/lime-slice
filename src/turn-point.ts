/**
 * The spot a 3D view turns around. OrbitControls turns about the middle of the view, at a depth nobody sees, so a part
 * away from it swings off the screen. Here the view turns around the spot the drag began on, and that spot keeps its
 * place on the screen. A drag that begins beside everything turns around the last spot while that is in view, else
 * around the middle of the view. In Preview a click chooses the spot too; elsewhere a click selects, and turning around
 * a face picked at one end of a long part would swing the other end away. A mark shows the spot while the view turns.
 *
 * The wheel zooms at the pointer, as the 2D layer does, and a pan moves what is under the pointer with it: both read
 * the distance to the camera's target, so the target first moves along the line of sight to the depth of what is there.
 *
 * The middle button turns the view as well, so it still turns where the left one pushes a face, paints or draws.
 */
import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** A press that moved less than this is a click. */
const CLICK_PX = 5;
/** Wheel events closer than this are one gesture, which looks under the pointer once. */
const WHEEL_GAP_MS = 300;
/** How long the mark stays once the view is let go. */
const MARK_MS = 1100;

/** A `start` event from something other than OrbitControls' own pointer and wheel: `turns` when it is about to turn the view. */
export interface TurnStart {
  turns?: boolean;
}

export interface TurnPointHooks {
  /** The point drawn at this page point, in the scene, or null beside everything. */
  pick(clientX: number, clientY: number): THREE.Vector3 | null;
  /** A click chooses the spot too, and shows the mark: for a view where a click has no other meaning. */
  clicks?: boolean;
}

export interface TurnPoint {
  /** The chosen spot, in the scene. Null: the view turns around its middle. */
  spot(): THREE.Vector3 | null;
  /** Forget the spot, for a view that frames something anew. */
  clear(): void;
}

const eye = new THREE.Vector3();
const ahead = new THREE.Vector3();
const arm = new THREE.Vector3();
const swung = new THREE.Vector3();
const before = new THREE.Quaternion();
const turn = new THREE.Quaternion();
const look = new THREE.Matrix4();

/** Mount right after the controls: this has to see a press before the view's own handlers take it. */
export function mountTurnPoint(
  controls: OrbitControls,
  camera: THREE.PerspectiveCamera,
  canvas: HTMLElement,
  hooks: TurnPointHooks,
): TurnPoint {
  let spot: THREE.Vector3 | null = null;
  /** What the turn under way goes around: the spot, or null for the middle of the view. */
  let around: THREE.Vector3 | null = null;
  let press: { id: number; x: number; y: number; turns: boolean; led: boolean; aimed: boolean } | null = null;
  let wheel = { at: -Infinity, x: 0, y: 0 };
  /** The wheel event on its way to the controls begins a gesture. */
  let fresh = false;
  let markTimer = 0;
  let frame: { left: number; top: number; width: number; height: number } | null = null;

  const mark = document.createElement("div");
  mark.className = "turn-mark";
  mark.setAttribute("aria-hidden", "true");
  canvas.parentElement?.append(mark);

  controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
  controls.zoomToCursor = true;

  // OrbitControls has moved the camera as if around its target. The same turn around the spot differs by one shift of
  // camera and target together, so pan, zoom, damping and the polar limits stay its own.
  const plain = controls.update.bind(controls);
  controls.update = (deltaTime?: number | null) => {
    if (!around) {
      const moved = plain(deltaTime);
      if (moved) placeMark();
      return moved;
    }
    // The turn from where the camera looks now, not from its last frame: a view preset has already moved it.
    before.setFromRotationMatrix(look.lookAt(camera.position, controls.target, camera.up));
    arm.copy(around).sub(controls.target);
    const moved = plain(deltaTime);
    turn.copy(camera.quaternion).multiply(before.invert()).normalize();
    if (Math.abs(turn.x) + Math.abs(turn.y) + Math.abs(turn.z) > 1e-12) {
      arm.sub(swung.copy(arm).applyQuaternion(turn));
      camera.position.add(arm);
      controls.target.add(arm);
    }
    if (moved) placeMark();
    return moved;
  };

  function depthOf(point: THREE.Vector3): number {
    camera.getWorldDirection(ahead);
    return eye.copy(point).sub(camera.position).dot(ahead);
  }

  /** Move the target along the line of sight to `point`'s depth. The picture does not change. */
  function reach(point: THREE.Vector3): void {
    const depth = depthOf(point);
    if (depth > camera.near) controls.target.copy(camera.position).addScaledVector(ahead, depth);
  }

  function inView(point: THREE.Vector3): boolean {
    if (depthOf(point) <= camera.near) return false;
    camera.updateMatrixWorld();
    eye.copy(point).project(camera);
    return Math.abs(eye.x) <= 1 && Math.abs(eye.y) <= 1;
  }

  function choose(point: THREE.Vector3 | null): void {
    spot = point;
    canvas.dataset.turnPoint = point ? point.toArray().map((v) => v.toFixed(3)).join(",") : "";
  }

  function aim(x: number, y: number, turns: boolean): void {
    // A locked sketch view keeps its distance from the drawing, and does not turn.
    if (!controls.enableRotate) return;
    const hit = hooks.pick(x, y);
    if (!turns) {
      if (hit) reach(hit);
      return;
    }
    if (hit) choose(hit);
    else if (spot && !inView(spot)) choose(null);
    around = spot;
    if (spot) reach(spot);
    showMark();
  }

  function placeMark(): void {
    if (!frame) return;
    camera.updateMatrixWorld();
    eye.copy(around ?? controls.target).project(camera);
    const x = frame.left + ((eye.x + 1) / 2) * frame.width;
    const y = frame.top + ((1 - eye.y) / 2) * frame.height;
    mark.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  function showMark(): void {
    window.clearTimeout(markTimer);
    const host = mark.parentElement?.getBoundingClientRect();
    const rect = canvas.getBoundingClientRect();
    if (!host || rect.width < 1) return;
    frame = { left: rect.left - host.left, top: rect.top - host.top, width: rect.width, height: rect.height };
    placeMark();
    mark.classList.add("is-on");
  }

  function fadeMark(): void {
    window.clearTimeout(markTimer);
    markTimer = window.setTimeout(() => {
      mark.classList.remove("is-on");
      frame = null;
    }, MARK_MS);
  }

  canvas.addEventListener("pointerdown", (ev) => {
    // A second finger is not another choice.
    if (press && !ev.isPrimary) return;
    // The right button pans, and so does the left one with a key held, as OrbitControls has it.
    const turns = ev.button !== 2 && !(ev.ctrlKey || ev.metaKey || ev.shiftKey);
    press = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, turns, led: false, aimed: false };
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (!press || press.id !== ev.pointerId || !press.led || press.aimed) return;
    // Look only once the press has become a drag: a click leaves the camera's own numbers alone.
    press.aimed = true;
    aim(press.x, press.y, press.turns);
  }, true);
  const release = (ev: PointerEvent) => {
    const done = press;
    if (!done || done.id !== ev.pointerId) return;
    press = null;
    if (done.aimed) {
      fadeMark();
      return;
    }
    if (!hooks.clicks || !done.led || ev.type !== "pointerup" || !done.turns || !controls.enableRotate) return;
    if (Math.hypot(ev.clientX - done.x, ev.clientY - done.y) >= CLICK_PX) return;
    const hit = hooks.pick(done.x, done.y);
    if (!hit) return;
    choose(hit);
    around = hit;
    showMark();
    fadeMark();
  };
  canvas.addEventListener("pointerup", release, true);
  canvas.addEventListener("pointercancel", release, true);
  canvas.addEventListener("wheel", (ev) => {
    const now = performance.now();
    const same = now - wheel.at < WHEEL_GAP_MS && Math.hypot(ev.clientX - wheel.x, ev.clientY - wheel.y) < CLICK_PX;
    wheel = same ? { ...wheel, at: now } : { at: now, x: ev.clientX, y: ev.clientY };
    fresh = !same;
  }, { capture: true, passive: true });

  controls.addEventListener("start", (event) => {
    if (press) {
      press.led = true;
      return;
    }
    const turns = (event as TurnStart).turns === true;
    if (fresh) aim(wheel.x, wheel.y, turns);
    fresh = false;
    if (turns) fadeMark();
  });

  return {
    spot: () => spot,
    clear() {
      choose(null);
      around = null;
      window.clearTimeout(markTimer);
      mark.classList.remove("is-on");
      frame = null;
    },
  };
}
