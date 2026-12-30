/**
 * A new or moved part must be seen: the one rule Model, Pose and Prepare share. While all of it is in the view nothing
 * moves. Otherwise the camera backs away along its own line of sight, and when that would leave everything small it also
 * slides over. It never turns, and what was in view stays in view.
 */
import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Room left at the edge of the view, so nothing touches it. */
const MARGIN = 0.94;
/** Backing away further than this many times the nearest view of it all, it is better to slide over. */
const BACK = 1.5;

export interface Box3 { min: readonly number[]; max: readonly number[] }
/** `left`: how much of the view's left side is covered, by a card beside the panel, 0 to 1. `stay`: only back away, never slide over. */
export interface Free { left?: number; stay?: boolean }

export function cornersOf(box: Box3, place: (x: number, y: number, z: number) => THREE.Vector3 = (x, y, z) => new THREE.Vector3(x, y, z)): THREE.Vector3[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => place((i & 1 ? box.max : box.min)[0]!, (i & 2 ? box.max : box.min)[1]!, (i & 4 ? box.max : box.min)[2]!));
}

/** The view's own axes and how far it opens to each side at a distance of 1. */
function sight(camera: THREE.PerspectiveCamera, free: Free) {
  const high = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom, wide = high * camera.aspect;
  const [right, up, back] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  new THREE.Matrix4().makeRotationFromQuaternion(camera.quaternion).extractBasis(right, up, back);
  const left = Math.min(0.6, Math.max(0, free.left ?? 0));
  return { right, up, ahead: back.negate(), x0: wide * (-1 + 2 * left) * MARGIN, x1: wide * MARGIN, y: high * MARGIN };
}

/** Whether every corner is in the view, whole. */
export function inSight(camera: THREE.PerspectiveCamera, corners: readonly THREE.Vector3[], free: Free = {}, eye: THREE.Vector3 = camera.position): boolean {
  const s = sight(camera, free), to = new THREE.Vector3();
  return corners.every((corner) => {
    to.subVectors(corner, eye);
    const depth = to.dot(s.ahead), x = to.dot(s.right), y = to.dot(s.up);
    return depth > 1e-6 && x >= s.x0 * depth && x <= s.x1 * depth && Math.abs(y) <= s.y * depth;
  });
}

/**
 * Moves the camera until all of `part` is in the view, with `around`, what is to stay there too. Returns whether it had to.
 * `free` leaves out the side a card covers.
 */
export function revealPart(camera: THREE.PerspectiveCamera, controls: OrbitControls, part: readonly THREE.Vector3[], around: readonly THREE.Vector3[] = part, free: Free = {}): boolean {
  camera.updateMatrixWorld(true);
  if (!part.length || inSight(camera, part, free)) return false;
  const s = sight(camera, free), target = controls.target.clone(), away = camera.position.distanceTo(target), all = [...part, ...around];
  // As near as every corner allows: each side of the view is a plane through the eye.
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity], middle = 0;
  for (const corner of all) {
    const x = corner.dot(s.right), y = corner.dot(s.up), d = corner.dot(s.ahead);
    x1 = Math.max(x1, x - s.x1 * d);
    x0 = Math.min(x0, x - s.x0 * d);
    y1 = Math.max(y1, y - s.y * d);
    y0 = Math.min(y0, y + s.y * d);
    middle += d / all.length;
  }
  // Never nearer than it stood: the parts keep their size when they can.
  let d = Math.min((x0 - x1) / (s.x1 - s.x0), (y0 - y1) / (2 * s.y), middle - away);
  // A hair further, or rounding leaves the outermost corner on the wrong side of the edge.
  d -= (middle - d) * 1e-4;
  let eye = new THREE.Vector3().addScaledVector(s.right, (x1 + s.x1 * d + x0 + s.x0 * d) / 2).addScaledVector(s.up, (y1 + s.y * d + y0 - s.y * d) / 2).addScaledVector(s.ahead, d);
  let depth = middle - d;
  // Backing away about the same target is the lesser move, so it goes first where it shows them nearly as large. How close
  // the camera stood says nothing here: from right in front of a detail, any other part is many times further.
  const from = (dist: number) => target.clone().addScaledVector(s.ahead, -dist);
  let far = free.stay ? away : depth * BACK;
  for (let step = 0; free.stay && step < 40 && !inSight(camera, all, free, from(far)); step++) far *= 1.5;
  if (far > away && inSight(camera, all, free, from(far))) {
    let near = away;
    for (let step = 0; step < 28; step++) { const mid = (near + far) / 2; if (inSight(camera, all, free, from(mid))) far = mid; else near = mid; }
    eye = from(far);
    depth = far;
  }
  // An orbit still gliding would carry on past this: let it land first, undamped.
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  camera.position.copy(eye);
  controls.target.copy(eye).addScaledVector(s.ahead, depth);
  camera.near = Math.min(camera.near, Math.max(0.01, depth / 200));
  camera.far = Math.max(camera.far, depth * 20);
  camera.updateProjectionMatrix();
  controls.update();
  controls.enableDamping = damping;
  return true;
}

/** Whether any of it is in the view: a corner, or its middle. */
const touches = (camera: THREE.PerspectiveCamera, corners: readonly THREE.Vector3[], free: Free): boolean =>
  [...corners, corners.reduce((sum, corner) => sum.add(corner), new THREE.Vector3()).divideScalar(corners.length)].some((point) => inSight(camera, [point], free));

/**
 * Follows the parts of a view from one drawing to the next, and shows what came or moved out of sight. A part the person
 * looks at from close by, so that it already reached past the edge, does not pull the camera back when it moves a little.
 * While something is dragged or played (`moving`) nothing happens; where that ends is one move.
 */
export function partWatch(camera: THREE.PerspectiveCamera, controls: OrbitControls, place?: (x: number, y: number, z: number) => THREE.Vector3): (boxes: ReadonlyMap<string, Box3>, moving?: boolean) => boolean {
  let was: ReadonlyMap<string, Box3> | null = null;
  const same = (a: Box3, b: Box3) => [0, 1, 2].every((k) => Math.abs(a.min[k]! - b.min[k]!) < 1e-3 && Math.abs(a.max[k]! - b.max[k]!) < 1e-3);
  return (boxes, moving = false) => {
    if (moving) return false;
    const before = was, view = (controls.domElement as HTMLElement | null)?.dataset;
    was = new Map(boxes);
    // What a test reads: the parts that are not wholly in the view.
    const tell = (moved: boolean): boolean => {
      if (view) view.unseen = [...boxes].filter(([, box]) => !inSight(camera, cornersOf(box, place))).map(([id]) => id).join(" ");
      return moved;
    };
    // The first parts are framed, not revealed, and so is another project.
    if (!before?.size || ![...boxes.keys()].some((id) => before.has(id))) return tell(false);
    camera.updateMatrixWorld(true);
    const show: THREE.Vector3[] = [], keep: THREE.Vector3[] = [];
    for (const [id, box] of boxes) {
      const old = before.get(id), corners = cornersOf(box, place);
      if (old && same(old, box)) { if (inSight(camera, corners)) keep.push(...corners); } else if (!old || inSight(camera, cornersOf(old, place)) || !touches(camera, corners, {})) show.push(...corners);
    }
    return tell(revealPart(camera, controls, show, keep));
  };
}
