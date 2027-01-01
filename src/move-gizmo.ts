/**
 * Move's handles in Pose, on the part itself, inside the rings that turn it (`src/rotation-gizmo.ts`): an arrow along
 * each axis, and a square between each two for moving in that plane. One size on screen, Prepare's, drawn over
 * everything. The arrows point the way the numbers grow; the squares stand in the corner that faces the camera. A handle
 * seen end-on, or edge-on, could only make the part jump, so it goes away until the view shows it again.
 */
import * as THREE from "three";
import { ARROW_HEAD_LENGTH, ARROW_HEAD_RADIUS, RINGED_ARROW_FROM, RINGED_ARROW_TIP, arrowGeometry, haloMaterial, haloMesh, handleMaterial, paintHandle, setHaloPixels, setHaloTint } from "./gizmo-handle.ts";
import { HANDLE_HALO_PX, arrowUnitPx, gizmoRadiusForPixels } from "./gizmo-math.ts";
import type { Vec3 } from "./pivot.ts";
import type { ChipClear } from "./rotation-gizmo.ts";

/** A "ring" is one of the rotation gizmo's, which stand round these. */
export type HandleKind = "arrow" | "plane" | "ring";
/** `axis`: the arrow's own, a square's normal, the axis a ring turns about. 0, 1, 2 for x, y, z. */
export interface MoveHandle { kind: HandleKind; axis: number }

export interface MoveGizmoSpec {
  /** The part, so that a hover stays through a redraw. */
  key: string;
  /** The part's middle, in the scene. */
  pivot: Vec3;
  /** The three directions, unit length, in the scene: the model's or the part's own. */
  axes: [Vec3, Vec3, Vec3];
  /** A part that is pushed at its joint has no rings: the joint turns it. */
  turns: boolean;
}

/**
 * In handle units: the squares' near and far side. The middle stays free: there the part itself is taken, moved over the
 * bed or pushed at its joint.
 */
const SQUARE: [number, number] = [0.32, 0.58];
const ARROW_MIDDLE = (RINGED_ARROW_FROM + RINGED_ARROW_TIP) / 2, ARROW_LONG = RINGED_ARROW_TIP - RINGED_ARROW_FROM;
/** An arrow within this of the line of sight, a plane within this of its edge, is not offered. */
const END_ON = 0.95;
const EDGE_ON = 0.12;
const LETTERS = "XYZ";

export interface MoveGizmo {
  readonly group: THREE.Group;
  set(spec: MoveGizmoSpec | null): void;
  readonly spec: MoveGizmoSpec | null;
  /** Fits its size and what it offers to the camera. Each frame. */
  fit(): void;
  /** The handle under the ray, the nearest on screen. */
  pick(raycaster: THREE.Raycaster): MoveHandle | null;
  /** Lights a handle. One that is held stays, however the view turns. */
  light(handle: MoveHandle | null, held?: boolean): void;
  setColors(axis: readonly [number, number, number], stage: string): void;
  /** Where the lit handle is drawn, in canvas pixels. */
  held(): [number, number] | null;
  /** What the rings' chip keeps clear of, in canvas pixels. */
  clear(): ChipClear[];
  /** For a test: where to press for each handle offered, on the page, as `arrow-x:120,300`. */
  places(rect: DOMRect): string;
}

export function moveGizmo(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement): MoveGizmo {
  const group = new THREE.Group(), pickMaterial = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
  group.visible = false;
  let spec: MoveGizmoSpec | null = null, colours: readonly [number, number, number] = [0xff5555, 0x55cc55, 0x5588ff], lit: MoveHandle | null = null, holding = false, unitPx = 90;
  /** Which side of each axis faces the camera. */
  const facing = [1, 1, 1];
  const halo = haloMaterial("#101010");
  const arrow = arrowGeometry(RINGED_ARROW_FROM, RINGED_ARROW_TIP);
  // Each built for z, between x and y; the other two are the same turned round the corner of the axes.
  const [near, far] = SQUARE, square = new THREE.BufferGeometry().setFromPoints([[near, near], [far, near], [far, far], [near, near], [far, far], [near, far]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const frame = new THREE.BufferGeometry().setFromPoints([[near, near], [far, near], [far, far], [near, far], [near, near]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  // The arrow as it is drawn, and with room round it.
  const arrowPick = new THREE.CylinderGeometry(ARROW_HEAD_RADIUS, ARROW_HEAD_RADIUS, ARROW_LONG, 8).translate(0, ARROW_MIDDLE, 0);
  const rodPick = new THREE.CylinderGeometry(0.15, 0.15, ARROW_LONG, 8).translate(0, ARROW_MIDDLE + 0.03, 0);
  const squarePick = new THREE.PlaneGeometry(far - near + 0.08, far - near + 0.08).translate((near + far) / 2, (near + far) / 2, 0);
  interface Part { handle: MoveHandle; root: THREE.Group; paint: THREE.MeshBasicMaterial[]; line?: THREE.LineBasicMaterial; at: THREE.Vector3 }
  const parts: Part[] = [], picks: THREE.Mesh[] = [];
  const put = (handle: MoveHandle, at: THREE.Vector3, body: THREE.BufferGeometry[], outline: THREE.BufferGeometry[], pick: THREE.BufferGeometry[], order: number) => {
    const root = new THREE.Group(), clear = handle.kind === "plane", paint = body.map(() => handleMaterial(0xffffff, clear ? { transparent: true, opacity: 0.4 } : {}));
    for (const geometry of outline) root.add(haloMesh(geometry, halo, order));
    body.forEach((geometry, i) => { const mesh = new THREE.Mesh(geometry, paint[i]); mesh.renderOrder = order; mesh.frustumCulled = false; mesh.raycast = () => undefined; root.add(mesh); });
    const line = clear ? new THREE.LineBasicMaterial({ depthTest: false }) : undefined;
    if (line) { const edge = new THREE.Line(frame, line); edge.renderOrder = order + 0.1; edge.raycast = () => undefined; root.add(edge); }
    // Where several lie under the pointer: an arrow that is touched, then a square, then what is near.
    pick.forEach((geometry, near) => {
      const hit = new THREE.Mesh(geometry, pickMaterial);
      hit.userData.handle = handle;
      hit.userData.rank = handle.kind === "arrow" ? near * 2 : 1;
      picks.push(hit);
      root.add(hit);
    });
    group.add(root);
    parts.push({ handle, root, paint, ...(line ? { line } : {}), at });
  };
  for (const axis of [0, 1, 2]) {
    put({ kind: "plane", axis }, new THREE.Vector3((near + far) / 2, (near + far) / 2, 0), [square], [], [squarePick], 21);
    put({ kind: "arrow", axis }, new THREE.Vector3(0, RINGED_ARROW_TIP - ARROW_HEAD_LENGTH / 2, 0), [arrow.body], [arrow.halo], [arrowPick, rodPick], 22);
  }

  /** The squares in the corner that faces the camera, right-handed there too. */
  const turnCorner = () => {
    const axes = spec!.axes.map((axis, k) => new THREE.Vector3(...axis).multiplyScalar(facing[k]!));
    for (const { handle, root } of parts) {
      if (handle.kind === "arrow") continue;
      const a = axes[(handle.axis + 1) % 3]!, b = axes[(handle.axis + 2) % 3]!;
      root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, a.clone().cross(b)));
    }
  };

  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), handleMaterial(0xffffff));
  dot.renderOrder = 23;
  dot.raycast = () => undefined;
  group.add(dot);

  const isLit = ({ kind, axis }: MoveHandle) => lit?.kind === kind && lit.axis === axis;
  /** Where a point of a handle is drawn, in canvas pixels. */
  const seen = (root: THREE.Object3D, x: number, y: number): [number, number] => {
    const p = root.localToWorld(new THREE.Vector3(x, y, 0)).project(camera);
    return [((p.x + 1) * canvas.clientWidth) / 2, ((1 - p.y) * canvas.clientHeight) / 2];
  };
  const repaint = () => {
    for (const { handle, paint, line } of parts) {
      const hot = isLit(handle);
      for (const one of paint) {
        paintHandle(one, colours[handle.axis]!, hot);
        if (handle.kind === "plane") one.opacity = hot ? 0.8 : 0.4;
      }
      line?.color.setHex(colours[handle.axis]!);
    }
  };
  /** Whether the view shows the handle well enough to be dragged. */
  const offered = ({ kind, axis }: MoveHandle, sight: THREE.Vector3): boolean => {
    const along = Math.abs(sight.dot(new THREE.Vector3(...spec!.axes[axis]!)));
    return kind === "arrow" ? along < END_ON : along > EDGE_ON;
  };

  return {
    group,
    get spec() { return spec; },
    set(next) {
      if (next?.key !== spec?.key) { lit = null; holding = false; }
      spec = next;
      group.visible = !!next;
      if (!next) return;
      group.position.set(...next.pivot);
      // The rings have a dot of their own there.
      dot.visible = !next.turns;
      for (const { handle, root } of parts) if (handle.kind === "arrow") root.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...next.axes[handle.axis]!));
      turnCorner();
      repaint();
    },
    fit() {
      if (!spec) return;
      const height = canvas.clientHeight || 1;
      unitPx = arrowUnitPx(canvas.clientWidth || 1, height);
      const sight = group.position.clone().sub(camera.position), distance = sight.length();
      sight.normalize();
      group.scale.setScalar(gizmoRadiusForPixels(distance * Math.max(0.2, sight.dot(camera.getWorldDirection(new THREE.Vector3()))), camera.fov, height, unitPx, camera.zoom));
      setHaloPixels(halo, unitPx);
      // The corner follows the camera with a little play, so that it does not flicker at the turn, and never under the hand.
      let turned = false;
      if (!holding) spec.axes.forEach((axis, k) => { const side = -sight.dot(new THREE.Vector3(...axis)); if (side * facing[k]! < -0.06) { facing[k] = Math.sign(side); turned = true; } });
      if (turned) turnCorner();
      for (const { handle, root } of parts) root.visible = offered(handle, sight) || (holding && isLit(handle));
      group.updateMatrixWorld(true);
    },
    pick(raycaster) {
      if (!spec || !group.visible) return null;
      const hits = raycaster.intersectObjects(picks.filter((pick) => pick.parent!.visible), false);
      return (hits.sort((a, b) => a.object.userData.rank - b.object.userData.rank)[0]?.object.userData.handle as MoveHandle | undefined) ?? null;
    },
    light(handle, held = false) {
      if (handle?.kind === lit?.kind && handle?.axis === lit?.axis && held === holding) return;
      lit = handle;
      holding = held;
      repaint();
    },
    setColors(axis, stage) {
      colours = axis;
      setHaloTint(halo, stage);
      repaint();
    },
    held() {
      const part = parts.find(({ handle }) => isLit(handle));
      return part ? seen(part.root, part.at.x, part.at.y) : null;
    },
    clear() {
      if (!spec || !group.visible) return [];
      return parts.filter(({ root }) => root.visible).map(({ handle, root, at }) => handle.kind === "arrow"
        ? { a: seen(root, 0, RINGED_ARROW_FROM), b: seen(root, 0, RINGED_ARROW_TIP), r: ARROW_HEAD_RADIUS * unitPx + HANDLE_HALO_PX }
        : { a: seen(root, at.x, at.y), b: seen(root, at.x, at.y), r: ((far - near) / 2) * unitPx });
    },
    places(rect) {
      if (!spec) return "";
      return parts.filter(({ root }) => root.visible).map(({ handle, root, at }) => {
        const [x, y] = seen(root, at.x, at.y);
        return `${handle.kind}-${LETTERS[handle.axis]!.toLowerCase()}:${(rect.left + x).toFixed(1)},${(rect.top + y).toFixed(1)}`;
      }).join(" ");
    },
  };
}
