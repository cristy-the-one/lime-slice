import * as THREE from "three";
import { wheelNotch } from "./gizmo-math";
import { poseAffine, type PlacedPart } from "./mesh-place";
import type { BrushHooks } from "./prepare-view";
import type { PaintDisk, SupportBrush, Vec3 } from "./support-paint";
import { hexToThree, type ThemeColors } from "./theme";
import { nudgeBrushRadius } from "./ui/brush-radius";

export interface PreviewPaint {
  setBrush(next: { kind: SupportBrush; radius: number } | null): void;
  onBrush(hooks: BrushHooks): void;
  setPaint(part: PlacedPart | null, disks: readonly PaintDisk[]): void;
}

/** Pick the original surface, never the approximation used for distant beads.
 * The pick mesh and the marks use the same local coordinates as the unsliced ghost. */
export function mountPreviewPaint(
  canvas: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.Camera, clip: THREE.Plane,
  center: () => { cx: number; cy: number }, colors: () => ThemeColors, render: () => void,
): PreviewPaint & { align(): void } {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  scene.add(group);
  const target = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  const ray = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const previous = new THREE.Vector2();
  const inverse = new THREE.Matrix4();
  let stepPx = 2;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 48),
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true }));
  ring.visible = false;
  ring.renderOrder = 20;
  group.add(ring);
  const geometry = new THREE.CircleGeometry(1, 32);
  const material = new THREE.MeshBasicMaterial({
    side: THREE.DoubleSide, transparent: true, opacity: 0.88, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, clippingPlanes: [clip],
  });
  const matrix = new THREE.Object3D();
  const z = new THREE.Vector3(0, 0, 1);
  const normal = new THREE.Vector3();
  const tint = new THREE.Color();
  let marks: THREE.InstancedMesh | undefined;
  let part: PlacedPart | null = null;
  let disks: readonly PaintDisk[] = [];
  let brush: { kind: SupportBrush; radius: number } | null = null;
  let hooks: BrushHooks;
  let active: number | null = null;
  let wheel = 0;

  function align() {
    if (!part || !brush) return;
    const a = poseAffine(part.pose);
    const { cx, cy } = center();
    group.matrix.set(a[0], a[1], a[2], a[3] - cx, a[8], a[9], a[10], a[11], -a[4], -a[5], -a[6], cy - a[7], 0, 0, 0, 1);
    inverse.copy(group.matrix).invert();
    group.matrixWorldNeedsUpdate = true;
  }
  function refresh() {
    group.visible = !!brush && !!part;
    render();
    if (!brush || !part) return;
    align();
    if (target.geometry.getAttribute("position")?.array !== part.canonical) {
      target.geometry.dispose();
      target.geometry = new THREE.BufferGeometry();
      target.geometry.setAttribute("position", new THREE.BufferAttribute(part.canonical, 3));
    }
    if (!marks || marks.instanceMatrix.count < disks.length) {
      if (marks) { group.remove(marks); marks.dispose(); }
      marks = new THREE.InstancedMesh(geometry, material, Math.max(32, disks.length * 2));
      marks.frustumCulled = false;
      group.add(marks);
    }
    marks.count = disks.length;
    const theme = colors();
    for (const [i, d] of disks.entries()) {
      normal.fromArray(d.n);
      matrix.position.fromArray(d.p).addScaledVector(normal, 0.15);
      matrix.quaternion.setFromUnitVectors(z, normal);
      matrix.scale.setScalar(d.r);
      matrix.updateMatrix();
      marks.setMatrixAt(i, matrix.matrix);
      marks.setColorAt(i, tint.setHex(hexToThree(d.kind === "block" ? theme.paintBlock : theme.paintEnforce)));
    }
    marks.instanceMatrix.needsUpdate = true;
    if (marks.instanceColor) marks.instanceColor.needsUpdate = true;
  }
  function hide() {
    canvas.dataset.brushHit = "";
    if (ring.visible) { ring.visible = false; render(); }
  }
  function pick(x: number, y: number, rect: DOMRect) {
    if (!brush || !part) return;
    pointer.set(2 * (x - rect.left) / rect.width - 1, 1 - 2 * (y - rect.top) / rect.height);
    ray.setFromCamera(pointer, camera);
    target.matrixWorld.copy(group.matrix);
    const hit = ray.intersectObject(target, false).find((h) => clip.distanceToPoint(h.point) >= 0);
    if (!hit?.face) { hide(); return; }
    const { cx, cy } = center();
    const point: Vec3 = [hit.point.x + cx, cy - hit.point.z, hit.point.y];
    const n = normal.copy(hit.face.normal).transformDirection(group.matrix);
    const outward: Vec3 = [n.x, -n.z, n.y];
    ring.position.copy(hit.point).applyMatrix4(inverse);
    const depth = -hit.point.applyMatrix4(camera.matrixWorldInverse).z;
    stepPx = Math.max(2, brush.radius * rect.height * camera.projectionMatrix.elements[5] / (8 * depth));
    ring.quaternion.setFromUnitVectors(z, hit.face.normal);
    ring.visible = true;
    canvas.dataset.brushHit = point.map((v) => v.toFixed(2)).join(",");
    render();
    return { point, normal: outward };
  }
  function finish(cancel: boolean) {
    if (active === null) return;
    const id = active;
    active = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    if (cancel) hooks.cancel();
    else hooks.end();
  }
  canvas.addEventListener("pointerdown", (ev) => {
    if (!brush || ev.button !== 0 || ev.shiftKey) return;
    if (active !== null) { finish(true); return; }
    if (!ev.isPrimary) return;
    previous.set(ev.clientX, ev.clientY);
    const hit = pick(ev.clientX, ev.clientY, canvas.getBoundingClientRect());
    if (!hit) return; // Drag empty space to orbit.
    ev.stopImmediatePropagation();
    canvas.setPointerCapture(ev.pointerId);
    active = ev.pointerId;
    hooks.start();
    hooks.hit(hit.point, hit.normal);
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (!brush || (active !== ev.pointerId && ev.buttons !== 0)) return;
    const rect = canvas.getBoundingClientRect();
    if (active !== ev.pointerId) {
      pick(ev.clientX, ev.clientY, rect);
      return;
    }
    ev.stopImmediatePropagation();
    // Sample rapid drags on the surface, never interpolate through empty space.
    const dx = ev.clientX - previous.x, dy = ev.clientY - previous.y;
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.hypot(dx, dy) / stepPx)));
    for (let i = 1; i <= steps; i++) {
      const hit = pick(previous.x + dx * i / steps, previous.y + dy * i / steps, rect);
      if (hit) hooks.hit(hit.point, hit.normal);
    }
    previous.set(ev.clientX, ev.clientY);
  }, true);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
    canvas.addEventListener(name, (ev) => {
      if (ev.pointerId !== active) return;
      ev.stopImmediatePropagation();
      finish(name !== "pointerup");
      if (ev.pointerType === "touch") hide();
    }, true);
  }
  canvas.addEventListener("pointerleave", hide);
  canvas.addEventListener("wheel", (ev) => {
    if (!brush || !(ev.altKey || ev.shiftKey)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const turn = wheelNotch(ev.deltaY, ev.deltaMode, wheel);
    wheel = turn.accum;
    if (turn.notches) nudgeBrushRadius(turn.notches * 0.5);
  }, { capture: true, passive: false });

  return {
    align,
    onBrush(next) { hooks = next; },
    setPaint(next, paint) {
      if (part?.canonical !== next?.canonical) {
        hide();
        target.geometry.dispose();
        target.geometry = new THREE.BufferGeometry();
      }
      part = next;
      disks = paint;
      canvas.dataset.paintDisks = String(disks.length);
      refresh();
    },
    setBrush(next) {
      const opening = !brush && !!next;
      brush = next;
      canvas.dataset.brush = brush?.kind ?? "";
      if (!brush) {
        finish(true);
        hide();
        group.visible = false;
        wheel = 0;
      } else {
        const theme = colors();
        ring.material.color.setHex(brush.kind === "erase" ? 0xffffff : hexToThree(brush.kind === "block" ? theme.paintBlock : theme.paintEnforce));
        ring.scale.setScalar(brush.radius);
        if (opening) refresh();
      }
      render();
    },
  };
}
