import * as THREE from "three";
import { gizmoRadiusForPixels } from "./gizmo-math";
import type { Bounds } from "./mesh-place";
import type { ThemeColors } from "./theme";
import "./pose-rings.css";

// Keep the same unit mesh throughout a drag. A tube's normal gives it a rounded
// highlight and camera-space depth separates the near arc from the far one.
export function rotationRings(canvas: HTMLCanvasElement, camera: THREE.PerspectiveCamera, kick: () => void) {
  const geometry = new THREE.TorusGeometry(1, 0.018, 12, 128);
  const materials = [0, 1, 2].map(() => new THREE.ShaderMaterial({
    transparent: true,
    uniforms: { tint: { value: new THREE.Color() }, emphasis: { value: 0 } },
    vertexShader: `
      varying float front;
      varying vec3 n;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        front = (p.z - modelViewMatrix[3].z) / length(modelViewMatrix[0].xyz);
        n = normalMatrix * normal;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `
      uniform vec3 tint;
      uniform float emphasis;
      varying float front;
      varying vec3 n;
      void main() {
        float nearArc = smoothstep(-.32, .20, front);
        float light = max(0., dot(normalize(n), normalize(vec3(-.4,.65,1.))));
        vec3 tube = tint * (.52 + .56 * light) + vec3(.32 * pow(light, 12.));
        float alpha = mix(.38, 1., nearArc);
        if (emphasis > 0.) { alpha = 1.; tube = mix(tube, vec3(1.), .2); }
        if (emphasis < 0.) alpha *= .32;
        gl_FragColor = vec4(tube, alpha);
        #include <colorspace_fragment>
      }`,
  }));
  const layer = document.createElement("div");
  layer.className = "pose-rings";
  layer.hidden = true;
  const caption = document.createElement("div");
  caption.className = "stage-chip ring-caption";
  const guide = document.createElement("div");
  guide.className = "ring-axis";
  guide.hidden = true;
  layer.append(guide, caption);
  canvas.parentElement!.append(layer);
  const badges = materials.map(() => {
    const badge = document.createElement("span");
    badge.className = "ring-badge";
    layer.append(badge);
    return badge;
  });
  const letters = ["X", "Y", "Z"];
  let active = -1;
  let target = "";
  const partCentre = new THREE.Vector3();
  let hasPart = false;
  let rings: THREE.Mesh[] = [];
  const steps = 96;
  const circle = Array.from({ length: steps }, (_, i) => new THREE.Vector3(Math.cos(2 * Math.PI * i / steps), Math.sin(2 * Math.PI * i / steps), 0));
  const paths = badges.map(() => circle.map(() => new THREE.Vector3()));
  const anchors = [-1, -1, -1];
  function highlight(axis: number, dragging = false) {
    if (active !== axis) {
      active = axis;
      materials.forEach((material, i) => {
        material.uniforms.emphasis!.value = axis < 0 ? 0 : axis === i ? 1 : -1;
        badges[i]!.classList.toggle("hot", axis === i);
        badges[i]!.classList.toggle("muted", axis >= 0 && axis !== i);
      });
      if (axis < 0) delete canvas.dataset.turnHover;
      else canvas.dataset.turnHover = String(axis);
      kick();
    }
    canvas.style.cursor = dragging ? "grabbing" : axis >= 0 ? "grab" : "";
    const label = rings.length === 1 ? "Hinge" : axis < 0 ? "Local axes" : "Local " + letters[axis];
    const text = label + "  ·  " + target + (axis >= 0 ? "  ·  Shift snaps 5°" : "");
    if (caption.textContent !== text) caption.textContent = text;
    caption.style.borderColor = axis < 0 ? "" : badges[axis]!.style.color;
  }
  function reset(name: string, bounds: Bounds | null) {
    hasPart = !!bounds;
    if (bounds) partCentre.fromArray(bounds.min).lerp(new THREE.Vector3(...bounds.max), 0.5);
    if (name !== target || !name) {
      if (active >= 0) highlight(-1);
      anchors.fill(-1);
    }
    target = name;
    rings = [];
    layer.hidden = !name;
  }
  function add(direction: THREE.Vector3, pivot: THREE.Vector3, radius: number, colors: ThemeColors, ball: boolean) {
    const i = rings.length;
    const ring = new THREE.Mesh(geometry, materials[i]!);
    ring.position.copy(pivot);
    ring.scale.setScalar(radius);
    ring.userData.radius = radius;
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
    ring.userData.axis = i;
    ring.userData.direction = direction;
    ring.renderOrder = 10;
    rings.push(ring);
    const color = ball ? [colors.axisX, colors.axisY, colors.axisZ][i]! : colors.pose;
    materials[i]!.uniforms.tint!.value.set(color);
    badges[i]!.textContent = ball ? letters[i]! : "H";
    badges[i]!.style.color = color;
    if (!ball || i === 2) highlight(active, canvas.dataset.turnActive !== undefined);
    return ring;
  }
  /** Every ring count keeps one screen size: a hinge's single ring as a ball's three (docs/plan-rotation-gizmo.md, step 1). */
  function resize() {
    if (!rings.length) return;
    const ring = rings[0]!;
    const depth = -ring.position.clone().applyMatrix4(camera.matrixWorldInverse).z;
    const height = canvas.clientHeight;
    const px = gizmoRadiusForPixels(depth, camera.fov, height, 1, camera.zoom);
    const limit = Math.min(230, Math.min(canvas.clientWidth, height) * 0.34);
    const radius = THREE.MathUtils.clamp(ring.userData.radius, Math.min(96, limit) * px, limit * px);
    for (const mesh of rings) mesh.scale.setScalar(radius);
  }
  function project(rect: DOMRect) {
    if (!rings.length) return;
    const centrePx = partCentre.clone().project(camera);
    centrePx.x = (centrePx.x + 1) * rect.width / 2;
    centrePx.y = (1 - centrePx.y) * rect.height / 2;
    const hot = rings[active];
    guide.hidden = !hot;
    if (hot) {
      const centre = hot.position.clone().project(camera);
      const tip = hot.localToWorld(new THREE.Vector3(0, 0, 1.24)).project(camera);
      const dx = (tip.x - centre.x) * rect.width / 2, dy = (centre.y - tip.y) * rect.height / 2;
      guide.style.left = (centre.x + 1) * rect.width / 2 + "px";
      guide.style.top = (1 - centre.y) * rect.height / 2 + "px";
      guide.style.color = badges[active]!.style.color;
      guide.style.width = 2 * Math.hypot(dx, dy) + "px";
      guide.style.transform = "translateX(-50%) rotate(" + Math.atan2(dy, dx) + "rad)";
    }
    for (let i = 0; i < badges.length; i++) {
      const ring = rings[i];
      badges[i]!.hidden = !ring;
      if (!ring) continue;
      for (let j = 0; j < steps; j++) {
        const p = paths[i]![j]!.copy(circle[j]!).applyMatrix4(ring.matrixWorld).project(camera);
        p.x = (1 + p.x) * rect.width / 2;
        p.y = (1 - p.y) * rect.height / 2;
      }
    }
    // Place each grip on a visible arc away from crossings, favouring the near side.
    for (let i = 0; i < rings.length; i++) {
      const path = paths[i]!;
      let best = -Infinity;
      anchors[i] = -1;
      for (let j = 0; j < steps; j += 3) {
        const p = path[j]!;
        if (p.z > 1 || p.z < -1 || Math.min(p.x, p.y, rect.width - p.x, rect.height - p.y) < 16) continue;
        let gap = 48 ** 2;
        for (let k = 0; k < rings.length; k++) if (k !== i) {
          for (const q of paths[k]!) gap = Math.min(gap, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
        }
        const near = circle[j]!.clone().applyQuaternion(rings[i]!.quaternion).transformDirection(camera.matrixWorldInverse).z;
        const clear = hasPart ? Math.min(64, Math.hypot(p.x - centrePx.x, p.y - centrePx.y)) : 0;
        const score = Math.sqrt(gap) + 32 * near + clear * 0.6 - 0.01 * p.y;
        if (score > best) { best = score; anchors[i] = j; }
      }
      const j = anchors[i]!, badge = badges[i]!;
      badge.hidden = j < 0;
      if (j < 0) continue;
      const p = path[j]!, a = path[(j + steps - 1) % steps]!, b = path[(j + 1) % steps]!;
      badge.style.left = p.x + "px";
      badge.style.top = p.y + "px";
      badge.style.setProperty("--tangent", Math.atan2(b.y - a.y, b.x - a.x) + "rad");
    }
  }
  function pick(x: number, y: number) {
    if (!rings.length) return;
    const rect = canvas.getBoundingClientRect();
    x -= rect.left; y -= rect.top;
    let distance = 7, depth = Infinity, chosen: THREE.Mesh | undefined;
    for (let i = 0; i < rings.length; i++) {
      const path = paths[i]!, anchor = path[anchors[i]!];
      if (anchor && Math.hypot(anchor.x - x, anchor.y - y) <= 14) return rings[i];
      // A constant pixel hit area lets the visible tube stay slim at any zoom.
      for (let j = 0; j < steps; j++) {
        const a = path[j]!, b = path[(j + 1) % steps]!;
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        const d = Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
        const z = a.z + t * (b.z - a.z);
        if (z < -1 || z > 1 || d > 7 || d > distance + 1) continue;
        // At crossings, favour the arc in front within a one-pixel tie.
        if (d >= distance - 1 && z >= depth) continue;
        distance = d; depth = z; chosen = rings[i];
      }
    }
    return chosen;
  }
  return { add, reset, highlight, resize, project, pick };
}
