/**
 * What a part that is being moved lines up with (the owner, 2026-12-31: "guide lines drawn, faintly … like shadows of the
 * object"): its real outline, hatched on whatever it would meet along each axis and on the floor, and a thin line to the
 * nearest of them with the way that is left. `clearance` is the measuring, and needs no view.
 */
import * as THREE from "three";
import { boundsOf, type Bounds } from "./mesh-place.ts";
import { applyPose, type Affine } from "./model-space.ts";
import type { Vec3 } from "./pivot.ts";
import { rayCandidates, rayTreeOf } from "./model-view/ray-tree.ts";

export interface GuidePart { id: string; positions: Float32Array; matrix: Affine }
/** The nearest thing along an axis: how far off, and the two places that would touch first. */
export interface Clearance { id: string; mm: number; from: Vec3; to: Vec3 }

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** So many corners of each part look for the other: enough to find where they touch, few enough for every frame. */
const LOOKS = 320;

const boxes = new WeakMap<Float32Array, Bounds>();
const boxOf = (positions: Float32Array): Bounds => { let box = boxes.get(positions); if (!box) boxes.set(positions, (box = boundsOf(positions) as Bounds)); return box; };

/** The part's extent along a direction. */
function extent(part: GuidePart, along: Vec3): [number, number] {
  const box = boxOf(part.positions);
  // The box's corners bound it; a turned part's own corners bound it more tightly, and a guide wants the real edge.
  const own: Vec3 = [0, 1, 2].map((k) => part.matrix.m[k]! * along[0] + part.matrix.m[k + 3]! * along[1] + part.matrix.m[k + 6]! * along[2]) as Vec3;
  const still = own.filter((v) => Math.abs(v) > 1e-9).length === 1, shift = dot(part.matrix.t as unknown as Vec3, along);
  let low = Infinity, high = -Infinity;
  if (still) for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) { const v = x * own[0] + y * own[1] + z * own[2]; low = Math.min(low, v); high = Math.max(high, v); }
  else for (let i = 0; i < part.positions.length; i += 3) { const v = part.positions[i]! * own[0] + part.positions[i + 1]! * own[1] + part.positions[i + 2]! * own[2]; if (v < low) low = v; if (v > high) high = v; }
  return [low + shift, high + shift];
}

/** Two directions square to one. */
export function across(axis: Vec3): [Vec3, Vec3] {
  const other: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n = (v: Vec3): Vec3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const u = n(cross(other, axis));
  return [u, cross(axis, u)];
}

const found: number[] = [];
/** How far along `way` (unit, in the scene) the mesh of `part` is first struck from `from`; Infinity for never. */
function strike(part: GuidePart, from: Vec3, way: Vec3): number {
  const { m, t } = part.matrix, scale2 = m[0]! ** 2 + m[3]! ** 2 + m[6]! ** 2, off: Vec3 = [from[0] - t[0]!, from[1] - t[1]!, from[2] - t[2]!];
  const back = (v: Vec3): Vec3 => [0, 1, 2].map((k) => (m[k]! * v[0] + m[k + 3]! * v[1] + m[k + 6]! * v[2]) / scale2) as Vec3, o = back(off), d = back(way), p = part.positions;
  let nearest = Infinity;
  rayCandidates(rayTreeOf(p), o[0], o[1], o[2], d[0], d[1], d[2], found);
  for (const triangle of found) {
    const i = triangle * 9, ax = p[i]!, ay = p[i + 1]!, az = p[i + 2]!, e1: Vec3 = [p[i + 3]! - ax, p[i + 4]! - ay, p[i + 5]! - az], e2: Vec3 = [p[i + 6]! - ax, p[i + 7]! - ay, p[i + 8]! - az];
    const h: Vec3 = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], a = dot(e1, h);
    if (Math.abs(a) < 1e-12) continue;
    const s: Vec3 = [o[0] - ax, o[1] - ay, o[2] - az], u = dot(s, h) / a;
    if (u < -1e-7 || u > 1 + 1e-7) continue;
    const q: Vec3 = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = dot(d, q) / a;
    if (v < -1e-7 || u + v > 1 + 1e-7) continue;
    const at = dot(e2, q) / a;
    if (at > -1e-6 && at < nearest) nearest = Math.max(0, at);
  }
  return nearest;
}

/** The corners of a part that lie furthest that way, spread over it. */
function looks(part: GuidePart, inside: (p: Vec3) => boolean): Vec3[] {
  const out: Vec3[] = [], count = part.positions.length / 3, step = Math.max(1, Math.floor(count / (LOOKS * 4)));
  for (let i = 0; i < count; i += step) {
    const at = applyPose(part.matrix, [part.positions[i * 3]!, part.positions[i * 3 + 1]!, part.positions[i * 3 + 2]!]) as Vec3;
    if (inside(at)) out.push(at);
  }
  const thin = Math.max(1, Math.ceil(out.length / LOOKS));
  return out.filter((_, i) => i % thin === 0);
}

/**
 * What `part` would meet first on its way along `way` (unit): of `others`, the one with the least way left between the two
 * surfaces. Null when its path is free. Parts that already reach past each other along the way are not on it.
 */
export function clearance(part: GuidePart, others: readonly GuidePart[], way: Vec3): Clearance | null {
  const [u, v] = across(way), mine = [extent(part, u), extent(part, v), extent(part, way)] as const, back: Vec3 = [-way[0], -way[1], -way[2]];
  let best: Clearance | null = null, own: Vec3[] | null = null;
  const rows = others.filter((other) => other.id !== part.id && other.positions.length >= 9).map((other) => ({ other, box: [extent(other, u), extent(other, v), extent(other, way)] as const }))
    .filter(({ box }) => box[2][1] > mine[2][0] && [0, 1].every((k) => box[k]![0] < mine[k]![1] - 1e-6 && box[k]![1] > mine[k]![0] + 1e-6))
    .sort((a, b) => a.box[2][0] - b.box[2][0]);
  for (const { other, box } of rows) {
    // Its nearest face is further than what was found: so is everything after it.
    if (best && box[2][0] - mine[2][1] > best.mm) break;
    const within = (p: Vec3, of: typeof box | typeof mine) => [u, v].every((axis, k) => { const at = dot(p, axis); return at >= of[k]![0] - 1e-6 && at <= of[k]![1] + 1e-6; });
    own ??= looks(part, () => true);
    for (const from of own) {
      if (!within(from, box)) continue;
      const mm = strike(other, from, way);
      if (mm < (best?.mm ?? Infinity)) best = { id: other.id, mm, from, to: [from[0] + way[0] * mm, from[1] + way[1] * mm, from[2] + way[2] * mm] };
    }
    for (const to of looks(other, (p) => within(p, mine))) {
      const mm = strike(part, to, back);
      if (mm < (best?.mm ?? Infinity)) best = { id: other.id, mm, from: [to[0] + back[0] * mm, to[1] + back[1] * mm, to[2] + back[2] * mm], to };
    }
  }
  return best;
}

// --- Drawing.

/** What the guides show now. `axes` with `on`: those a drag or the pointer is about. */
export interface GuideSpec { part: GuidePart; others: readonly GuidePart[]; axes: readonly Vec3[]; on: readonly boolean[]; floorZ: number; /** Parts it stands in: named beside it. */ into: readonly string[] }

const SIZE = 512;
/** The outline of the part seen along an axis, as a mask: its triangles laid flat, white. */
const MASK_VERTEX = `uniform vec3 u; uniform vec3 v; uniform vec4 span; void main() { vec3 p = (modelMatrix * vec4(position, 1.)).xyz; gl_Position = vec4(2. * (dot(p, u) - span.x) / span.y - 1., 2. * (dot(p, v) - span.z) / span.w - 1., 0., 1.); }`;
/** The hatch, wherever a surface that looks back at the part lies in that outline and beyond it. */
const HATCH_VERTEX = `varying vec3 at; void main() { vec4 p = modelMatrix * vec4(position, 1.); at = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`;
const HATCH_FRAGMENT = `
uniform sampler2D mask; uniform vec3 u; uniform vec3 v; uniform vec4 span; uniform vec3 way; uniform float past; uniform vec3 tint; uniform float gap; uniform float strength;
varying vec3 at;
void main() {
  vec2 p = vec2((dot(at, u) - span.x) / span.y, (dot(at, v) - span.z) / span.w);
  if (p.x < 0. || p.x > 1. || p.y < 0. || p.y > 1. || texture2D(mask, p).r < .5 || dot(at, way) < past) discard;
  vec3 n = normalize(cross(dFdx(at), dFdy(at)));
  if (abs(dot(n, way)) < .08) discard;
  vec2 px = 1.6 * fwidth(p);
  float rim = min(min(texture2D(mask, p + vec2(px.x, 0.)).r, texture2D(mask, p - vec2(px.x, 0.)).r), min(texture2D(mask, p + vec2(0., px.y)).r, texture2D(mask, p - vec2(0., px.y)).r));
  bool line = mod(gl_FragCoord.x + gl_FragCoord.y, gap) < gap * .22;
  float alpha = rim < .5 ? .95 : line ? .6 : .14;
  gl_FragColor = vec4(tint, alpha * strength);
  #include <colorspace_fragment>
}`;

export interface MoveGuides {
  readonly group: THREE.Group;
  set(spec: GuideSpec | null): void;
  setColors(axis: readonly [number, number, number], floor: number): void;
  /** Puts the labels where the camera shows their lines. Each frame. */
  fit(camera: THREE.Camera): void;
  /** What is shown, by axis and side: `+x wall 12.40`. For a test and for a reader of the page. */
  readonly said: string;
}

export function moveGuides(renderer: THREE.WebGLRenderer, canvas: HTMLCanvasElement, nameOf: (id: string) => string): MoveGuides {
  const group = new THREE.Group(), flat = new THREE.Scene(), eye = new THREE.Camera();
  let colours: readonly [number, number, number] = [0xff5555, 0x55cc55, 0x5588ff], floorColour = 0x9aa3ad, said = "";
  const targets = [0, 1, 2, 3].map(() => new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter }));
  const whites = targets.map(() => new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, uniforms: { u: { value: new THREE.Vector3() }, v: { value: new THREE.Vector3() }, span: { value: new THREE.Vector4() } }, vertexShader: MASK_VERTEX, fragmentShader: "void main() { gl_FragColor = vec4(1.); }" }));
  const layer = document.createElement("div");
  layer.className = "move-guides";
  canvas.parentElement!.append(layer);
  const labels: { el: HTMLElement; at: THREE.Vector3 }[] = [];
  /** Geometry by mesh, so that a drag uploads nothing. */
  const held = new WeakMap<Float32Array, THREE.BufferGeometry>();
  const geometryOf = (positions: Float32Array) => { let geometry = held.get(positions); if (!geometry) held.set(positions, (geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3)))); return geometry; };
  const placed = (mesh: THREE.Object3D, { m, t }: Affine) => { mesh.matrixAutoUpdate = false; mesh.matrix.set(m[0]!, m[1]!, m[2]!, t[0]!, m[3]!, m[4]!, m[5]!, t[1]!, m[6]!, m[7]!, m[8]!, t[2]!, 0, 0, 0, 1); mesh.matrixWorldNeedsUpdate = true; };
  const quad = new THREE.PlaneGeometry(1, 1);

  /** The mask of `part` along an axis, and what a hatch needs to read it. */
  const outline = (part: GuidePart, axis: Vec3, slot: number) => {
    const [u, v] = across(axis), [lowU, highU] = extent(part, u), [lowV, highV] = extent(part, v), padU = (highU - lowU) * 0.02 + 1e-3, padV = (highV - lowV) * 0.02 + 1e-3;
    const span = new THREE.Vector4(lowU - padU, highU - lowU + 2 * padU, lowV - padV, highV - lowV + 2 * padV), white = whites[slot]!, mesh = new THREE.Mesh(geometryOf(part.positions), white);
    white.uniforms.u!.value.set(...u);
    white.uniforms.v!.value.set(...v);
    white.uniforms.span!.value.copy(span);
    placed(mesh, part.matrix);
    mesh.frustumCulled = false;
    flat.add(mesh);
    const was = renderer.getRenderTarget(), auto = renderer.autoClear, clear = new THREE.Color(), alpha = renderer.getClearAlpha();
    renderer.getClearColor(clear);
    renderer.autoClear = true;
    renderer.setClearColor(0, 1);
    renderer.setRenderTarget(targets[slot]!);
    renderer.render(flat, eye);
    renderer.setRenderTarget(was);
    renderer.setClearColor(clear, alpha);
    renderer.autoClear = auto;
    flat.clear();
    return { u, v, span, mask: targets[slot]!.texture };
  };
  const hatch = (read: ReturnType<typeof outline>, way: Vec3, past: number, tint: number, strength: number) => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, vertexShader: HATCH_VERTEX, fragmentShader: HATCH_FRAGMENT,
    uniforms: { mask: { value: read.mask }, u: { value: new THREE.Vector3(...read.u) }, v: { value: new THREE.Vector3(...read.v) }, span: { value: read.span }, way: { value: new THREE.Vector3(...way) }, past: { value: past }, tint: { value: new THREE.Color(tint) }, gap: { value: 9 * renderer.getPixelRatio() }, strength: { value: strength } },
  });
  const wipe = () => {
    for (const child of group.children) { const mesh = child as THREE.Mesh; (mesh.material as THREE.Material).dispose(); if (child instanceof THREE.Line) mesh.geometry.dispose(); }
    group.clear();
    for (const { el } of labels) el.remove();
    labels.length = 0;
    said = "";
  };
  const line = (from: Vec3, to: Vec3, tint: number, opacity: number) => {
    const made = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...from), new THREE.Vector3(...to)]), new THREE.LineDashedMaterial({ color: tint, dashSize: 2, gapSize: 1.4, transparent: true, opacity, depthTest: false }));
    made.computeLineDistances();
    made.renderOrder = 15;
    made.raycast = () => undefined;
    group.add(made);
  };

  return {
    group,
    get said() { return said; },
    setColors(axis, floor) { colours = axis; floorColour = floor; },
    set(spec) {
      wipe();
      if (!spec) return;
      const { part, others, axes, on, floorZ } = spec, told: string[] = [];
      // The floor, always: how the part stands over the bed is what a tilted view hides.
      const down: Vec3 = [0, 0, -1], low = extent(part, [0, 0, 1])[0];
      if (low > floorZ + 0.01) {
        const read = outline(part, down, 3), wide = extent(part, [1, 0, 0]), deep = extent(part, [0, 1, 0]), floor = new THREE.Mesh(quad, hatch(read, down, -Infinity, floorColour, 0.55));
        floor.position.set((wide[0] + wide[1]) / 2, (deep[0] + deep[1]) / 2, floorZ + 0.02);
        floor.scale.set((wide[1] - wide[0]) * 1.05, (deep[1] - deep[0]) * 1.05, 1);
        floor.renderOrder = 3;
        floor.raycast = () => undefined;
        group.add(floor);
      }
      axes.forEach((axis, k) => {
        if (!on[k]) return;
        let read: ReturnType<typeof outline> | null = null;
        for (const side of [1, -1]) {
          const way: Vec3 = [axis[0] * side, axis[1] * side, axis[2] * side], met = clearance(part, others, way);
          if (!met) continue;
          read ??= outline(part, axis, k);
          const other = others.find((one) => one.id === met.id)!, shade = new THREE.Mesh(geometryOf(other.positions), hatch(read, way, extent(part, way)[1] - 1e-3, colours[k]!, 1));
          placed(shade, other.matrix);
          shade.renderOrder = 4;
          shade.raycast = () => undefined;
          group.add(shade);
          if (met.mm > 0.005) line(met.from, met.to, colours[k]!, 0.9);
          const el = document.createElement("span");
          el.textContent = met.mm < 0.005 ? `touches ${nameOf(met.id)}` : `${met.mm < 10 ? met.mm.toFixed(2) : met.mm.toFixed(1)} mm`;
          el.style.color = `#${colours[k]!.toString(16).padStart(6, "0")}`;
          layer.append(el);
          labels.push({ el, at: new THREE.Vector3(...met.from).add(new THREE.Vector3(...met.to)).multiplyScalar(0.5) });
          told.push(`${side > 0 ? "+" : "-"}${"xyz"[k]} ${met.id} ${met.mm.toFixed(2)}`);
        }
      });
      if (spec.into.length) {
        const box = [extent(part, [1, 0, 0]), extent(part, [0, 1, 0]), extent(part, [0, 0, 1])], el = document.createElement("span");
        el.className = "is-into";
        el.textContent = `in ${spec.into.slice(0, 2).map(nameOf).join(" and ")}${spec.into.length > 2 ? ` and ${spec.into.length - 2} more` : ""}`;
        layer.append(el);
        labels.push({ el, at: new THREE.Vector3((box[0]![0] + box[0]![1]) / 2, (box[1]![0] + box[1]![1]) / 2, box[2]![1]) });
      }
      said = told.join(" | ");
    },
    fit(camera) {
      const width = canvas.clientWidth, height = canvas.clientHeight, taken: [number, number][] = [];
      for (const { el, at } of labels) {
        const p = at.clone().project(camera);
        let [x, y] = [((p.x + 1) * width) / 2, ((1 - p.y) * height) / 2];
        // Two that would lie on each other: the later one steps down.
        while (taken.some(([a, b]) => Math.abs(a - x) < 70 && Math.abs(b - y) < 20)) y += 20;
        taken.push([x, y]);
        el.hidden = p.z > 1;
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    },
  };
}
