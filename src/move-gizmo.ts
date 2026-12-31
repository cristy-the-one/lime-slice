/**
 * Move's handles in Pose, on the part itself: an arrow along each axis, a square between each two for moving in that
 * plane, and a quarter arc between each two for turning about the third. One size on screen, drawn over everything. The
 * arrows point the way the numbers grow; the squares and arcs stand in the corner that faces the camera. A handle seen
 * end-on, or edge-on, could only make the part jump, so it goes away until the view shows it again.
 */
import * as THREE from "three";
import { arrowGeometry, dotGeometry, haloMaterial, haloMesh, handleMaterial, paintHandle, setHaloPixels, setHaloTint } from "./gizmo-handle.ts";
import { arrowUnitPx, gizmoRadiusForPixels } from "./gizmo-math.ts";
import type { Vec3 } from "./pivot.ts";

export type HandleKind = "arrow" | "plane" | "arc";
/** `axis`: the arrow's own, a square's normal, the axis an arc turns about. 0, 1, 2 for x, y, z. */
export interface MoveHandle { kind: HandleKind; axis: number }

export interface MoveGizmoSpec {
  /** The part, so that a hover stays through a redraw. */
  key: string;
  /** The part's middle, in the scene. */
  pivot: Vec3;
  /** The three directions, unit length, in the scene: the model's or the part's own. */
  axes: [Vec3, Vec3, Vec3];
  /** A part that is pushed at its joint has no arcs: the joint turns it. */
  turns: boolean;
}

/**
 * In handle units: the squares' near and far side, the arcs' radius. The arrows run from 0.2 to 1. The middle stays free:
 * there the part itself is taken, moved over the bed or pushed at its joint.
 */
const SQUARE: [number, number] = [0.26, 0.48];
const ARC = 0.8;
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
  /** Lights a handle and dims the rest while it is held. */
  light(handle: MoveHandle | null, held?: boolean): void;
  setColors(axis: readonly [number, number, number], stage: string): void;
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
  const arrow = arrowGeometry(0.2, 1), knob = dotGeometry(0.052);
  // Each built for z, between x and y; the other two are the same turned round the corner of the axes.
  const [near, far] = SQUARE, square = new THREE.BufferGeometry().setFromPoints([[near, near], [far, near], [far, far], [near, near], [far, far], [near, far]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const frame = new THREE.BufferGeometry().setFromPoints([[near, near], [far, near], [far, far], [near, far], [near, near]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const arc = new THREE.TorusGeometry(ARC, 0.026, 10, 48, Math.PI / 2), arcHalo = new THREE.TorusGeometry(ARC, 0.048, 10, 48, Math.PI / 2), arcPick = new THREE.TorusGeometry(ARC, 0.1, 6, 24, Math.PI / 2);
  // The arrow as it is drawn, and with room round it.
  const arrowPick = new THREE.CylinderGeometry(0.075, 0.075, 0.8, 8).translate(0, 0.62, 0);
  const rodPick = new THREE.CylinderGeometry(0.11, 0.11, 0.74, 8).translate(0, 0.68, 0);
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
      hit.userData.rank = handle.kind === "arrow" ? near * 2 : handle.kind === "plane" ? 1 : 3;
      picks.push(hit);
      root.add(hit);
    });
    group.add(root);
    parts.push({ handle, root, paint, ...(line ? { line } : {}), at });
  };
  // The arc's outline is a wider tube: `haloMesh` would need a grown shape, which a torus gives by itself.
  arcHalo.setAttribute("grow", new THREE.BufferAttribute(new Float32Array(arcHalo.getAttribute("position").count * 3), 3));
  const middle = Math.SQRT1_2 * ARC, grip = { body: knob.body.clone().translate(middle, middle, 0), halo: knob.halo.clone().translate(middle, middle, 0) };
  for (const axis of [0, 1, 2]) {
    put({ kind: "arc", axis }, new THREE.Vector3(middle, middle, 0), [arc, grip.body], [arcHalo, grip.halo], [arcPick], 20);
    put({ kind: "plane", axis }, new THREE.Vector3((near + far) / 2, (near + far) / 2, 0), [square], [], [squarePick], 21);
    put({ kind: "arrow", axis }, new THREE.Vector3(0, 0.8, 0), [arrow.body], [arrow.halo], [arrowPick, rodPick], 22);
  }

  // Where the corner lies on an axis's far side, a thin line shows that axis there.
  const stubs = [0, 1, 2].map(() => { const stub = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.05, 0), new THREE.Vector3(0, ARC, 0)]), new THREE.LineBasicMaterial({ depthTest: false, transparent: true, opacity: 0.55 })); stub.renderOrder = 19; stub.raycast = () => undefined; group.add(stub); return stub; });
  /** The squares and arcs in the corner that faces the camera, right-handed there too. */
  const turnCorner = () => {
    const axes = spec!.axes.map((axis, k) => new THREE.Vector3(...axis).multiplyScalar(facing[k]!));
    for (const { handle, root } of parts) {
      if (handle.kind === "arrow") continue;
      const a = axes[(handle.axis + 1) % 3]!, b = axes[(handle.axis + 2) % 3]!;
      root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, a.clone().cross(b)));
    }
    stubs.forEach((stub, k) => { stub.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axes[k]!); });
  };

  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), handleMaterial(0xffffff));
  dot.renderOrder = 23;
  dot.raycast = () => undefined;
  group.add(dot);

  const repaint = () => {
    stubs.forEach((stub, k) => (stub.material as THREE.LineBasicMaterial).color.setHex(colours[k]!));
    for (const { handle, paint, line } of parts) {
      const hot = lit?.kind === handle.kind && lit.axis === handle.axis;
      for (const one of paint) {
        paintHandle(one, colours[handle.axis]!, hot);
        if (handle.kind === "plane") one.opacity = hot ? 0.8 : 0.4;
      }
      line?.color.setHex(colours[handle.axis]!);
    }
  };
  /** Whether the view shows the handle well enough to be dragged. */
  const offered = ({ kind, axis }: MoveHandle, sight: THREE.Vector3): boolean => {
    if (kind === "arc" && !spec!.turns) return false;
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
      for (const { handle, root } of parts) if (handle.kind === "arrow") root.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...next.axes[handle.axis]!));
      turnCorner();
      repaint();
    },
    fit() {
      if (!spec) return;
      const height = canvas.clientHeight || 1;
      unitPx = 1.4 * arrowUnitPx(canvas.clientWidth || 1, height);
      const sight = group.position.clone().sub(camera.position), distance = sight.length();
      sight.normalize();
      group.scale.setScalar(gizmoRadiusForPixels(distance * Math.max(0.2, sight.dot(camera.getWorldDirection(new THREE.Vector3()))), camera.fov, height, unitPx, camera.zoom));
      setHaloPixels(halo, unitPx);
      // The corner follows the camera with a little play, so that it does not flicker at the turn, and never under the hand.
      let turned = false;
      if (!holding) spec.axes.forEach((axis, k) => { const side = -sight.dot(new THREE.Vector3(...axis)); if (side * facing[k]! < -0.06) { facing[k] = Math.sign(side); turned = true; } });
      if (turned) turnCorner();
      stubs.forEach((stub, k) => { stub.visible = facing[k]! < 0 && !holding; });
      for (const { handle, root } of parts) root.visible = holding ? lit?.kind === handle.kind && lit.axis === handle.axis : offered(handle, sight);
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
    places(rect) {
      if (!spec) return "";
      return parts.filter(({ root }) => root.visible).map(({ handle, root, at }) => {
        const p = root.localToWorld(at.clone()).project(camera);
        return `${handle.kind}-${LETTERS[handle.axis]!.toLowerCase()}:${(rect.left + ((p.x + 1) * rect.width) / 2).toFixed(1)},${(rect.top + ((1 - p.y) * rect.height) / 2).toFixed(1)}`;
      }).join(" ");
    },
  };
}
