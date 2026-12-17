/**
 * The arrows and knobs that move and size a part, built one way for Prepare and Model (docs/plan-rotation-gizmo.md,
 * rules 2, 3 and 5): a flat axis colour, an outline of the stage's colour a constant width in pixels behind it, the
 * way a ring has one, and, while hot, the axis colour brightened as a hot ring's is, never white.
 *
 * Sizes are in handle units: the group a handle sits in is scaled so one unit is `arrowUnitPx` pixels (or the Model
 * dock's size). The outline is drawn by `haloMaterial`, whose width is set each frame from those pixels.
 */
import * as THREE from "three";
import { HANDLE_HALO_PX, HOT_LIFT } from "./gizmo-math";

/** An arrow's shaft and head, in handle units. */
export const ARROW_SHAFT_RADIUS = 0.042;
export const ARROW_HEAD_RADIUS = 0.098;
export const ARROW_HEAD_LENGTH = 0.3;

/**
 * An arrow inside the rings (Prepare's widget and tools, Model's Workplane) runs from 0.2 to 0.78 of a unit: the unit
 * is the rings' smallest radius, so the tip stays inside them.
 */
export const RINGED_ARROW_FROM = 0.2;
export const RINGED_ARROW_TIP = 0.78;

/** Round segments of a built arrow: smooth at the largest unit, cheap to draw. */
const SEGMENTS = 16;

/** One point of a revolved outline: radius and height, and the way the outline's edge moves there, per unit of width. */
interface ProfilePoint {
  r: number;
  y: number;
  gr: number;
  gy: number;
}

/**
 * An arrow along +Y from `from` (the shaft's foot) to `tip`, in handle units: the body and its outline, which share
 * one shape. The outline's corners are mitred, and its tip is rounded, so it is the same width all round.
 */
export function arrowGeometry(from: number, tip: number): { body: THREE.BufferGeometry; halo: THREE.BufferGeometry } {
  const neck = tip - ARROW_HEAD_LENGTH;
  const hyp = Math.hypot(ARROW_HEAD_RADIUS, ARROW_HEAD_LENGTH);
  // The cone's outward normal in the (radius, height) plane.
  const c = ARROW_HEAD_LENGTH / hyp;
  const s = ARROW_HEAD_RADIUS / hyp;
  const body: ProfilePoint[] = [
    { r: 0, y: from, gr: 0, gy: -1 },
    { r: ARROW_SHAFT_RADIUS, y: from, gr: 1, gy: -1 },
    { r: ARROW_SHAFT_RADIUS, y: neck, gr: 1, gy: -1 },
    // The head's rim: the mitre of its flat back (0, −1) and its cone (c, s).
    { r: ARROW_HEAD_RADIUS, y: neck, gr: c / (1 - s), gy: -1 },
    { r: 0, y: tip, gr: c, gy: s },
  ];
  // Round the outline's tip: the cone's normal turned up to the axis, about the tip.
  const cap: ProfilePoint[] = [1, 2, 3].map((k) => {
    const a = Math.atan2(s, c) + ((Math.PI / 2 - Math.atan2(s, c)) * k) / 3;
    return { r: 0, y: tip, gr: Math.cos(a), gy: Math.sin(a) };
  });
  return { body: revolve(body), halo: revolve([...body, ...cap]) };
}

/** A box `size` units a side, and its outline: the same box grown at every corner. */
export function knobGeometry(size: number): { body: THREE.BufferGeometry; halo: THREE.BufferGeometry } {
  const body = new THREE.BoxGeometry(size, size, size);
  const halo = body.clone();
  const at = halo.getAttribute("position");
  const grow = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i += 1) {
    grow[i * 3] = Math.sign(at.getX(i));
    grow[i * 3 + 1] = Math.sign(at.getY(i));
    grow[i * 3 + 2] = Math.sign(at.getZ(i));
  }
  halo.setAttribute("grow", new THREE.BufferAttribute(grow, 3));
  return { body, halo };
}

/** A ball of `radius` units, and its outline: the same ball, larger. */
export function dotGeometry(radius: number): { body: THREE.BufferGeometry; halo: THREE.BufferGeometry } {
  const body = new THREE.SphereGeometry(radius, 14, 10);
  const halo = body.clone();
  halo.setAttribute("grow", halo.getAttribute("normal").clone());
  return { body, halo };
}

/** Revolve `profile` about Y. The outline's `grow` attribute is each point's edge direction, turned with it. */
function revolve(profile: ProfilePoint[]): THREE.BufferGeometry {
  const n = profile.length;
  const position = new Float32Array((SEGMENTS + 1) * n * 3);
  const grow = new Float32Array((SEGMENTS + 1) * n * 3);
  for (let i = 0; i <= SEGMENTS; i += 1) {
    const phi = (i / SEGMENTS) * Math.PI * 2;
    const sin = Math.sin(phi);
    const cos = Math.cos(phi);
    profile.forEach((p, j) => {
      const k = (i * n + j) * 3;
      position[k] = p.r * sin;
      position[k + 1] = p.y;
      position[k + 2] = p.r * cos;
      grow[k] = p.gr * sin;
      grow[k + 1] = p.gy;
      grow[k + 2] = p.gr * cos;
    });
  }
  const index: number[] = [];
  for (let i = 0; i < SEGMENTS; i += 1) {
    for (let j = 0; j < n - 1; j += 1) {
      const a = i * n + j;
      const b = (i + 1) * n + j;
      index.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("grow", new THREE.BufferAttribute(grow, 3));
  geometry.setIndex(index);
  return geometry;
}

/**
 * The flat colour a handle is drawn in. Drawn over the part (no depth test) on both sides, so the winding of the
 * built shape does not matter.
 */
export function handleMaterial(color: number, options: { transparent?: boolean; opacity?: number } = {}): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color,
    depthTest: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    transparent: options.transparent ?? false,
    opacity: options.opacity ?? 1,
  });
}

/**
 * The outline behind a handle: its outline shape, each point moved out along `grow` by the width `halo` (in handle
 * units, set by `setHaloPixels`), in `tint`. It writes no depth and is drawn just before its handle (render order
 * a quarter less), so it shows only round the handle's edge. A transparent handle gets a transparent outline, so
 * both are drawn in the same pass.
 */
export function haloMaterial(tint: string, transparent = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { tint: { value: new THREE.Color(tint) }, halo: { value: 0 }, alpha: { value: transparent ? 0.9 : 1 } },
    vertexShader: `
      attribute vec3 grow;
      uniform float halo;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + halo * grow, 1.);
      }`,
    fragmentShader: `
      uniform vec3 tint;
      uniform float alpha;
      void main() {
        gl_FragColor = vec4(tint, alpha);
        #include <colorspace_fragment>
      }`,
  });
}

/** The outline's width for a handle whose unit is `unitPx` pixels on screen. */
export function setHaloPixels(material: THREE.ShaderMaterial, unitPx: number): void {
  material.uniforms.halo!.value = HANDLE_HALO_PX / Math.max(1, unitPx);
}

/** The outline's colour: the stage's, as the rings' halo. */
export function setHaloTint(material: THREE.ShaderMaterial, tint: string): void {
  (material.uniforms.tint!.value as THREE.Color).set(tint);
}

/** A handle's colour: its axis colour, brightened while hot as a hot ring's is. */
export function paintHandle(material: THREE.MeshBasicMaterial, color: number, hot: boolean): void {
  material.color.setHex(color);
  if (hot) material.color.lerp(WHITE, HOT_LIFT);
}

const WHITE = new THREE.Color(1, 1, 1);

/** The outline's mesh for a handle's mesh: the same place and turn, drawn just before it, never picked. */
export function haloMesh(geometry: THREE.BufferGeometry, material: THREE.ShaderMaterial, renderOrder: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = renderOrder - 0.25;
  mesh.frustumCulled = false;
  mesh.raycast = () => undefined;
  return mesh;
}

/**
 * Draw `layer` (a stage's handles and rings) over what is on screen, after the selection and hover outlines: an
 * outline painted along an edge must not hide an arrow lying on it. The layer is kept out of the scene's own draw
 * (hidden there) and drawn here, with the colour and depth already drawn left in place.
 */
export function drawOnTop(renderer: THREE.WebGLRenderer, layer: THREE.Object3D, camera: THREE.Camera): void {
  const auto = renderer.autoClear;
  renderer.autoClear = false;
  renderer.render(layer, camera);
  renderer.autoClear = auto;
}
