import * as THREE from "three";
import { arrowUnitPx, gizmoRadiusForPixels, readoutText, ringCapPx, segmentDistance, snapTurn, unwrapTurn, wrapTurn } from "./gizmo-math";
import type { Bounds } from "./mesh-place";
import { themeColors } from "./theme";
import "./rotation-gizmo.css";

/**
 * The one rotation gizmo (docs/plan-rotation-gizmo.md, sections 3 and 5). Every use describes its rings and gets the
 * same drawing and picking: lit thin rings on the pivot, a hub with the pivot dot and the frame's glyph, a lettered grip
 * per ring, snap ticks while Shift is held, the stops, a wedge and a readout at the grip while dragging.
 */

/** The frame the rings turn in. Its glyph at the hub says so before a drag. */
export type GizmoFrame = "bed" | "model" | "part" | "workplane" | "joint";

export interface GizmoRing {
  /** The axis the ring turns about: a unit vector in the scene. */
  direction: THREE.Vector3;
  /** The grip's letter: the letter its field uses. */
  letter: string;
  color: string;
  /** The panel field this ring writes, as a selector: hovering one lights the other. */
  field?: string;
  /**
   * The fields a turn on this ring changes (a selector list), lit while the ring is hot, when that is not simply
   * `field`: a fixed axis can change several Euler fields and leave its own alone.
   */
  lights?: string;
  /**
   * Absolute only: this ring's own value, arm, stops and typed-from value, as the spec's are (a gimbal's ring is one
   * field, D7). The first ring falls back to the spec's for each one it does not set.
   */
  angle?: number;
  arm?: THREE.Vector3;
  min?: number;
  max?: number;
  flashFrom?: number;
}

export interface GizmoSpec {
  /**
   * What the rings turn. The same key across rebuilds keeps the hover and a drag: the other rings may turn meanwhile
   * (a gimbal), but the dragged ring's axis must not, since its drag follows the axis it began with.
   */
  key: string;
  pivot: THREE.Vector3;
  /** The radius in scene units before the screen clamp. */
  radius: number;
  frame: GizmoFrame;
  rings: GizmoRing[];
  /** The step Shift snaps to, in degrees. */
  snapDeg: number;
  /**
   * "delta": the readout counts the drag's total. "absolute": it shows the dragged ring's `angle`, and the snap rounds
   * that. A ring with no angle (its own, or the spec's for the first ring) counts its drag.
   */
  readout: "delta" | "absolute";
  /** Absolute only: the first ring's value now, unless it has its own. */
  angle?: number;
  /** Absolute only: a scene direction in the first ring's plane that turns with the part, where `angle` stands. */
  arm?: THREE.Vector3;
  /** Absolute only: the first ring's stops, in the units of `angle`. */
  min?: number;
  max?: number;
  /**
   * Absolute only: the values wrap to (−180, 180], as Model's Turn fields do. The readout shows the wrapped value;
   * the drag keeps counting past ±180, so its wedge, snap and stops never jump a turn. The angles given may be
   * either wrapped or not.
   */
  wrap?: boolean;
  /** A ball's cone: where the part's arm rests and points now (scene directions), and its half-angle. */
  cone?: { rest: THREE.Vector3; arm: THREE.Vector3; deg: number };
  /** Absolute only: the value the first ring's typed field just replaced, so the change is drawn as a wedge for a moment. */
  flashFrom?: number;
  /** Delta only: the last drag step was held back (a ball's cone, a spring), so the wedge holds where it was. */
  stopped?: boolean;
}

/**
 * A handle the view draws at the rings' pivot, which the hub's glyph chip and the letters keep clear of: an arrow from `a` (its foot)
 * to `b` (its tip), or a knob at `a` = `b`, with its half-width `r`, all in canvas pixels.
 */
export interface ChipClear {
  a: readonly [number, number];
  b: readonly [number, number];
  r: number;
}

/** Whether a test's driver runs the page (Playwright, WebDriver): test-only data is written only then. */
const DRIVEN = typeof navigator !== "undefined" && navigator.webdriver === true;

/** The glyph chip's radius on screen with its ring, and a margin kept round it; a ring's letter grip's, with its halo. */
const CHIP_R = 16.5;
const BADGE_R = 15;
const CHIP_MARGIN = 2;
/** The chip's centre off the pivot when nothing is in its way: the stylesheet's place (translate 10, 8 of a 30 px chip). */
const CHIP_HOME = { x: 25, y: 23 };
/** How far out the chip may step to clear the handles, nearest first; the last is past an arrow's tip. */
const CHIP_REACH = [34, 48, 64, 82, 100];

/** Each frame's glyph, drawn with the DOM (no markup): an outline in the stage's ink, a part's own triad in axis colours. */
type GlyphMark = [tag: "path" | "rect", attrs: Record<string, string>];
const cube: GlyphMark[] = [["path", { d: "M9 1.8 14.5 4.6v5.6L9 13 3.5 10.2V4.6z" }], ["path", { d: "M3.5 4.6 9 7.4l5.5-2.8M9 7.4V13" }]];
const GLYPHS: Record<GizmoFrame, GlyphMark[]> = {
  bed: [["path", { d: "M1.5 12.5 5.5 7.5h11l-4 5z" }], ["path", { d: "M5.2 10h9.3", opacity: ".6" }]],
  // Model space: the world's own axes standing on a grid, with no part in it.
  model: [["path", { d: "M1.5 13.5 6 10.5h10.5L12 13.5z", opacity: ".6" }], ["path", { d: "M9 12V2.5M7 4.5 9 2.5l2 2M9 12l6.2-.2M9 12 4.2 15.4" }]],
  // The part's own frame: a cube carrying its own coloured axes.
  part: [...cube, ["path", { d: "M9 7.4h5.8", stroke: "var(--axis-x)", "stroke-width": "2" }], ["path", { d: "M9 7.4 12.6 4", stroke: "var(--axis-y)", "stroke-width": "2" }], ["path", { d: "M9 7.4V1.2", stroke: "var(--axis-z)", "stroke-width": "2" }]],
  workplane: [["path", { d: "M1.5 12 9 15.5 16.5 12 9 8.5z" }], ["path", { d: "M9 12V2.2M6.6 4.6 9 2.2l2.4 2.4" }]],
  joint: [["path", { d: "M9 1v16" }], ["rect", { x: "6.6", y: "2.4", width: "4.8", height: "5", rx: "1.6" }], ["rect", { x: "6.6", y: "10.6", width: "4.8", height: "5", rx: "1.6" }],
    ["path", { d: "M6.6 4.9H2v8.2h4.6M11.4 13.1H16V4.9h-4.6", opacity: ".7" }]],
};
function glyphSvg(frame: GizmoFrame): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 18 18");
  for (const [tag, attrs] of GLYPHS[frame]) {
    const el = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    svg.append(el);
  }
  return svg;
}


/** The tube radius the torus is built with, as a fraction of the ring radius. The shader sets the drawn one. */
const BUILT_TUBE = 0.018;
/** The tube radius on screen, in pixels, at every ring size: Pose's ring at about 100 px, as R1 drew it. */
const TUBE_PX = 1.8;
/** The dark halo around each tube, in pixels: the axis colour reads over a part of the same colour. */
const HALO_PX = 1;

// Keep the same unit mesh throughout a drag. A tube's normal gives it a rounded
// highlight and camera-space depth separates the near arc from the far one.
export function rotationGizmo(canvas: HTMLCanvasElement, camera: THREE.PerspectiveCamera, kick: () => void) {
  const geometry = new THREE.TorusGeometry(1, BUILT_TUBE, 12, 128);
  const materials = [0, 1, 2].map(() => new THREE.ShaderMaterial({
    transparent: true,
    uniforms: { tint: { value: new THREE.Color() }, emphasis: { value: 0 }, tube: { value: BUILT_TUBE } },
    // The tube's radius is set each frame (rule 1: one thickness in pixels at any ring size): a vertex sits on the
    // centre circle plus the tube radius along its normal, and the built radius is taken back out.
    vertexShader: `
      uniform float tube;
      varying float front;
      varying vec3 n;
      void main() {
        vec4 p = modelViewMatrix * vec4(position + (tube - ${BUILT_TUBE.toFixed(3)}) * normal, 1.);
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
  // The rings are drawn over the scene: a ring on a pivot inside a part (Prepare turns about the part's middle) must
  // not vanish into it once the part outgrows the 230 px cap; the near arc solid and the far one faint is the depth
  // cue. This draw, just before them, clears the depth the scene wrote, so the rings still hide each other where they
  // cross, nearest in front.
  const clearDepth = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3)),
    new THREE.MeshBasicMaterial({ transparent: true, colorWrite: false, depthWrite: false, depthTest: false }),
  );
  clearDepth.renderOrder = 9.5;
  clearDepth.frustumCulled = false;
  clearDepth.raycast = () => {};
  // A clear writes only where the depth mask lets it: the object drawn just before may have left it off (a pick mesh,
  // an outline, anything with depthWrite false), and then the part's depth stayed and buried the rings inside a part
  // bigger than they are. The mask is turned on first.
  clearDepth.onBeforeRender = (renderer) => {
    renderer.state.buffers.depth.setMask(true);
    renderer.clearDepth();
  };
  // A halo of the stage's colour behind each ring: the same torus a pixel wider each side, drawn before the rings and
  // writing no depth, so it shows only round a ring's edge. It fades with its ring's far arc and when the ring mutes.
  const haloMaterials = materials.map(() => new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { tint: { value: new THREE.Color() }, emphasis: { value: 0 }, tube: { value: BUILT_TUBE } },
    vertexShader: materials[0]!.vertexShader,
    fragmentShader: `
      uniform vec3 tint;
      uniform float emphasis;
      varying float front;
      varying vec3 n;
      void main() {
        float alpha = emphasis > 0. ? .9 : mix(.34, .9, smoothstep(-.32, .20, front));
        if (emphasis < 0.) alpha *= .32;
        gl_FragColor = vec4(tint, alpha);
        #include <colorspace_fragment>
      }`,
  }));
  const layer = document.createElement("div");
  layer.className = "rotation-gizmo";
  layer.hidden = true;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.classList.add("gizmo-marks");
  const mark = (cls: string, tag = "path") => {
    const el = document.createElementNS(svgNS, tag);
    el.setAttribute("class", cls);
    svg.append(el);
    return el;
  };
  const coneMark = mark("gizmo-cone");
  const hatchMark = mark("gizmo-hatch");
  const wedgeMark = mark("gizmo-wedge");
  const sweepMark = mark("gizmo-sweep");
  const startMark = mark("gizmo-wedge-start");
  const edgeMark = mark("gizmo-wedge-edge");
  const ticksFar = mark("gizmo-ticks gizmo-far");
  const ticksNear = mark("gizmo-ticks");
  const ticksLit = mark("gizmo-ticks gizmo-lit");
  const barsMark = mark("gizmo-bars");
  const stopMark = mark("gizmo-bars gizmo-stop");
  const armMark = mark("gizmo-arm", "circle");
  armMark.setAttribute("r", "4.5");
  // Off until a ball's cone shows: with no place yet it would sit in the view's corner.
  armMark.setAttribute("display", "none");
  const pivotMark = mark("gizmo-pivot", "circle");
  pivotMark.setAttribute("r", "4.5");
  const glyph = document.createElement("span");
  glyph.className = "gizmo-glyph";
  glyph.setAttribute("aria-hidden", "true");
  const readout = document.createElement("div");
  readout.className = "ring-readout";
  readout.hidden = true;
  // A second line under the readout, for what the turn measures there (Prepare's contact with the bed).
  const note = document.createElement("div");
  note.className = "ring-note";
  note.hidden = true;
  let noteText = "";
  /** The readout's size for the text it shows (a typed one has its own frame). */
  let readoutBox = { text: "", w: 0, h: 0 };
  const guide = document.createElement("div");
  guide.className = "ring-axis";
  guide.hidden = true;
  layer.append(svg, guide, glyph);
  canvas.parentElement!.append(layer);
  const badges = materials.map(() => {
    const badge = document.createElement("span");
    badge.className = "ring-badge";
    layer.append(badge);
    return badge;
  });
  layer.append(readout, note);

  let spec: GizmoSpec | null = null;
  let rings: THREE.Mesh[] = [];
  /** The ring under the pointer, the ring whose field is hovered or focused, and whether that field is the ball's cone. */
  let hover = -1;
  let fieldRing = -1;
  let fieldCone = false;
  let active = -1;
  let snapping = false;
  const partCentre = new THREE.Vector3();
  let hasPart = false;
  /**
   * Where a drag's wedge is drawn: the scene direction it began at and the one a quarter turn on, about the ring's axis
   * then. Kept in the scene, so a ring that tilts during the drag (a ball held at its cone) does not move the wedge.
   */
  type Basis = { from: THREE.Vector3; side: THREE.Vector3 };
  /** The drag: its ring, its basis, the value then, what was asked and what holds. */
  let drag: { axis: number; basis: Basis | null; angle0: number; asked: number; shown: number; typed: string | null; stop: "" | "min" | "max" | "limit" } | null = null;
  /** A wedge that stays a moment after a drag or a typed value, then fades. */
  let fade: { axis: number; basis: Basis; sweep: number; start: number; hold: number } | null = null;
  const FADE_MS = 300;
  const steps = 96;
  const circle = Array.from({ length: steps }, (_, i) => new THREE.Vector3(Math.cos(2 * Math.PI * i / steps), Math.sin(2 * Math.PI * i / steps), 0));
  const paths = badges.map(() => circle.map(() => new THREE.Vector3()));
  const anchors = [-1, -1, -1];
  const scratch = new THREE.Vector3();

  /** A ring-local angle of a scene direction in that ring's plane. */
  function localAngle(ring: THREE.Object3D, direction: THREE.Vector3): number {
    const local = direction.clone().applyQuaternion(ring.quaternion.clone().invert());
    return Math.atan2(local.y, local.x);
  }
  /** Where a ring-local angle, at `scale` of the radius, falls on screen. */
  function screenAt(ring: THREE.Object3D, theta: number, scale: number, rect: DOMRect): { x: number; y: number; near: number } {
    const p = scratch.set(Math.cos(theta) * scale, Math.sin(theta) * scale, 0).applyMatrix4(ring.matrixWorld).project(camera);
    const near = new THREE.Vector3(Math.cos(theta), Math.sin(theta), 0).applyQuaternion(ring.quaternion).transformDirection(camera.matrixWorldInverse).z;
    return { x: (1 + p.x) * rect.width / 2, y: (1 - p.y) * rect.height / 2, near };
  }
  /** The basis of ring-local angle `theta` on `ring`, in the scene. */
  function basisOf(ring: THREE.Object3D, theta: number): Basis {
    const from = new THREE.Vector3(Math.cos(theta), Math.sin(theta), 0).applyQuaternion(ring.quaternion);
    return { from, side: (ring.userData.direction as THREE.Vector3).clone().cross(from).normalize() };
  }
  /** Where angle `theta` of a basis, at `scale` of the radius, falls on screen. */
  function basisAt(basis: Basis, theta: number, scale: number, rect: DOMRect): { x: number; y: number; near: number } {
    const dir = basis.from.clone().multiplyScalar(Math.cos(theta)).addScaledVector(basis.side, Math.sin(theta));
    const p = scratch.copy(spec!.pivot).addScaledVector(dir, rings[0]!.scale.x * scale).project(camera);
    return { x: (1 + p.x) * rect.width / 2, y: (1 - p.y) * rect.height / 2, near: dir.transformDirection(camera.matrixWorldInverse).z };
  }
  /** Attributes written only when they change: the marks are painted every frame the view draws. */
  const written = new Map<Element, Map<string, string | null>>();
  function attr(el: Element, name: string, value: string | null) {
    let row = written.get(el);
    if (!row) written.set(el, row = new Map());
    if (row.get(name) === value) return;
    row.set(name, value);
    if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
  }
  const radians = (deg: number) => deg * Math.PI / 180;
  /** Ring `i`'s value, arm, stops and typed-from value: its own, or for the first ring the spec's. */
  function valueOf(i: number): { angle?: number; arm?: THREE.Vector3; min?: number; max?: number; flashFrom?: number } {
    const row = spec?.rings[i], first = i === 0 ? spec : null;
    return { angle: row?.angle ?? first?.angle, arm: row?.arm ?? first?.arm, min: row?.min ?? first?.min, max: row?.max ?? first?.max, flashFrom: row?.flashFrom ?? first?.flashFrom };
  }
  /** Whether ring `i` shows an absolute value. */
  const absolute = (i: number) => spec?.readout === "absolute" && valueOf(i).angle !== undefined;
  /** The ring a snap or a typed number is for: the dragged one, else the hot one, else the first. */
  const ringNow = () => Math.max(0, current());
  /** The ring-local angle where an absolute value stands on ring `i`, from the arm that turns with the part. */
  function valueAngle(i: number, value: number): number | null {
    const ring = rings[i], own = valueOf(i);
    if (!ring || !own.arm || own.angle === undefined) return null;
    return localAngle(ring, own.arm) + radians(value - own.angle);
  }

  function emphasise(next: number) {
    if (active === next) return;
    active = next;
    materials.forEach((material, i) => {
      material.uniforms.emphasis!.value = next < 0 ? 0 : next === i ? 1 : -1;
      haloMaterials[i]!.uniforms.emphasis!.value = material.uniforms.emphasis!.value;
      badges[i]!.classList.toggle("hot", next === i);
      badges[i]!.classList.toggle("muted", next >= 0 && next !== i);
    });
    if (next < 0) delete canvas.dataset.turnHover;
    else canvas.dataset.turnHover = String(next);
    lightFields();
    kick();
  }
  function current(): number {
    return drag ? drag.axis : hover >= 0 ? hover : fieldRing;
  }
  /** The ring under the pointer, or -1. A drag keeps its own ring hot. */
  function highlight(axis: number, dragging = false) {
    hover = axis;
    emphasise(current());
    canvas.style.cursor = dragging ? "grabbing" : axis >= 0 ? "grab" : "";
  }
  /** The fields a hot ring writes are lit, in the ring's colour. Only the ones this gizmo lit are put out again. */
  let litLabel: Element | null = null;
  let litNow = new Set<Element>();
  function lightFields() {
    const lit = new Set<Element>();
    const ring = current();
    const row = spec?.rings[ring];
    const label = row?.field ? document.querySelector(row.field)?.closest("label") : null;
    const lights = row?.lights ?? row?.field;
    // forEach, not for-of: the MCP build's lib has no DOM.Iterable.
    if (lights) document.querySelectorAll(lights).forEach((one) => { const more = one.closest("label"); if (more) lit.add(more); });
    for (const old of litNow) if (!lit.has(old)) { old.classList.remove("gizmo-lit"); (old as HTMLElement).style.removeProperty("--gizmo-lit"); }
    for (const one of lit) { one.classList.add("gizmo-lit"); (one as HTMLElement).style.setProperty("--gizmo-lit", row!.color); }
    litNow = lit;
    litLabel = label ?? null;
  }
  /** A field hovered or focused lights its ring; the ball's cone field shows the cone. The whole field row counts. */
  const none = { ring: -1, cone: false };
  let fieldHover = none, fieldFocus = none;
  function fieldMatch(target: EventTarget | null): { ring: number; cone: boolean } {
    if (!spec || !(target instanceof Element)) return none;
    const row = target.closest("label");
    const matches = spec.rings.map((ring, i) => (ring.field && (target.closest(ring.field) || row?.querySelector(ring.field)) ? i : -1)).filter((i) => i >= 0);
    return { ring: matches.length === 1 ? matches[0]! : -1, cone: matches.length > 1 || (!!spec.cone && matches.length > 0) };
  }
  function fieldEvent(hover: { ring: number; cone: boolean } | null, focus: { ring: number; cone: boolean } | null) {
    if (hover) fieldHover = hover;
    if (focus) fieldFocus = focus;
    const ring = fieldHover.ring >= 0 ? fieldHover.ring : fieldFocus.ring;
    const cone = fieldHover.cone || fieldFocus.cone;
    if (ring === fieldRing && cone === fieldCone) return;
    fieldRing = ring;
    fieldCone = cone;
    emphasise(current());
    kick();
  }
  document.addEventListener("pointerover", (ev) => fieldEvent(fieldMatch(ev.target), null));
  document.addEventListener("pointerout", (ev) => { if (!ev.relatedTarget) fieldEvent(none, null); });
  document.addEventListener("focusin", (ev) => fieldEvent(null, fieldMatch(ev.target)));
  document.addEventListener("focusout", () => fieldEvent(null, none));
  const shiftKey = (ev: KeyboardEvent) => { if (ev.key === "Shift") setSnapping(ev.type === "keydown"); };
  window.addEventListener("keydown", shiftKey, true);
  window.addEventListener("keyup", shiftKey, true);
  window.addEventListener("blur", () => setSnapping(false));
  function setSnapping(on: boolean) {
    if (snapping === on) return;
    snapping = on;
    if (rings.length) kick();
  }

  /** Build the rings for `next`, or take them away. Returns the ring meshes to add to the scene. */
  function set(next: GizmoSpec | null, bounds: Bounds | null): THREE.Mesh[] {
    hasPart = !!bounds;
    if (bounds) partCentre.fromArray(bounds.min).lerp(new THREE.Vector3(...bounds.max), 0.5);
    if (!next || next.key !== spec?.key) {
      hover = -1; fieldRing = -1; fieldCone = false; fieldHover = none; fieldFocus = none; fade = null;
      // Another part, or none: a drag on the old one is over (the view ends it too).
      drag = null;
      delete layer.dataset.flash;
      emphasise(-1);
      anchors.fill(-1);
    }
    if (drag && next && drag.axis >= next.rings.length) drag = null;
    const before = spec;
    spec = next;
    layer.hidden = !next;
    rings = [];
    if (!next) { lightFields(); data("ringAxes", undefined); return rings; }
    // For a test: each ring's axis in the scene.
    data("ringAxes", next.rings.map((row) => row.direction.toArray().map((v) => (Math.abs(v) < 5e-3 ? 0 : v).toFixed(2)).join(",")).join(" "));
    if (layer.dataset.frame !== next.frame) {
      layer.dataset.frame = next.frame;
      glyph.replaceChildren(glyphSvg(next.frame));
    }
    next.rings.slice(0, materials.length).forEach((row, i) => {
      const ring = new THREE.Mesh(geometry, materials[i]!);
      ring.position.copy(next.pivot);
      ring.scale.setScalar(next.radius);
      ring.userData.radius = next.radius;
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), row.direction);
      ring.userData.axis = i;
      ring.userData.direction = row.direction;
      ring.renderOrder = 10;
      const halo = new THREE.Mesh(geometry, haloMaterials[i]!);
      halo.renderOrder = 9.75;
      halo.raycast = () => {};
      ring.add(halo);
      rings.push(ring);
      materials[i]!.uniforms.tint!.value.set(row.color);
      haloMaterials[i]!.uniforms.tint!.value.set(themeColors().stage);
      badges[i]!.textContent = row.letter;
      badges[i]!.style.color = row.color;
    });
    // What the drag asked and what the scene now holds: an absolute value reads back (a wrapped one whole turns from
    // the ask, so a drag past ±180 keeps counting); a cone stops a ball's turn.
    if (drag) {
      if (absolute(drag.axis)) {
        const { angle, min, max } = valueOf(drag.axis);
        drag.shown = next.wrap ? unwrapTurn(angle!, drag.angle0, drag.asked) : angle! - drag.angle0;
        const missed = Math.abs(drag.asked - drag.shown) > 0.05;
        drag.stop = !missed ? "" : max !== undefined && Math.abs(angle! - max) < 0.05 ? "max" : min !== undefined && Math.abs(angle! - min) < 0.05 ? "min" : "limit";
      } else {
        // What the app held back (a cone, a spring) leaves the wedge where the last free step put it.
        if (!next.stopped) drag.shown = drag.asked;
        drag.stop = next.stopped ? "limit" : "";
      }
    } else if (before?.key === next.key) {
      // A typed value on a ring's field: its change, drawn from where the value stood (the short way for a wrap).
      for (let i = 0; i < rings.length; i++) {
        const { angle, flashFrom } = valueOf(i);
        if (flashFrom === undefined || !absolute(i)) continue;
        const sweep = next.wrap ? wrapTurn(angle! - flashFrom) : angle! - flashFrom;
        const from = valueAngle(i, flashFrom);
        if (Math.abs(sweep) <= 1e-6 || from === null) continue;
        fade = { axis: i, basis: basisOf(rings[i]!, from), sweep, start: performance.now(), hold: 500 };
        // For a test: the last typed change drawn, which stays after the wedge has faded.
        layer.dataset.flash = sweep.toFixed(1);
        break;
      }
    }
    // The depth clear rides on the first ring (its own render order still puts it before them all), so callers
    // that read the rings' group see only rings.
    rings[0]?.add(clearDepth);
    emphasise(current());
    lightFields();
    return rings;
  }
  /** Every ring count keeps one screen size: a hinge's single ring as a ball's three (docs/plan-rotation-gizmo.md, step 1). */
  function resize() {
    if (!rings.length) return;
    const ring = rings[0]!;
    const depth = -ring.position.clone().applyMatrix4(camera.matrixWorldInverse).z;
    const height = canvas.clientHeight;
    const px = gizmoRadiusForPixels(depth, camera.fov, height, 1, camera.zoom);
    const limit = ringCapPx(canvas.clientWidth, height);
    // The smallest radius is the arrows' unit: an arrow inside the rings never reaches past them.
    const radius = THREE.MathUtils.clamp(ring.userData.radius, arrowUnitPx(canvas.clientWidth, height) * px, limit * px);
    for (const mesh of rings) mesh.scale.setScalar(radius);
    const tube = TUBE_PX * px / radius;
    for (const material of materials) material.uniforms.tube!.value = tube;
    const halo = (TUBE_PX + HALO_PX) * px / radius;
    for (const material of haloMaterials) material.uniforms.tube!.value = halo;
  }

  /**
   * A drag on ring `axis` begins where `from`, a scene direction in its plane, points; without one, at the ring's grip
   * (a grab turns the part with no point on a ring under the pointer).
   */
  function begin(axis: number, from?: THREE.Vector3) {
    const ring = rings[axis];
    if (!ring) return;
    drag = { axis, basis: from ? basisOf(ring, localAngle(ring, from)) : null, angle0: valueOf(axis).angle ?? 0, asked: 0, shown: 0, typed: null, stop: "" };
    fade = null;
    emphasise(axis);
  }
  /** The total the drag asks for now, in degrees, after any snap. */
  function update(asked: number) {
    if (!drag) return;
    drag.asked = asked;
    if (!absolute(drag.axis) && !spec?.stopped) drag.shown = asked;
    kick();
  }
  /** The digits typed during the drag, or null when the pointer leads (decision D5). */
  function typed(text: string | null) {
    if (!drag) return;
    drag.typed = text;
    kick();
  }
  /**
   * A turn made away from the rings (a typed value, a 90° button, a nudge): its wedge shows on ring `axis` for a
   * moment, from the grip, then fades (docs/plan-rotation-gizmo.md, section 3, rule 9).
   */
  function flash(axis: number, sweep: number) {
    const ring = rings[axis];
    if (!ring || drag || Math.abs(sweep) < 1e-6) return;
    fade = { axis, basis: basisOf(ring, 2 * Math.PI * Math.max(0, anchors[axis]!) / steps), sweep, start: performance.now(), hold: 500 };
    // For a test: the last change drawn, which stays after the wedge has faded.
    layer.dataset.flash = sweep.toFixed(1);
    kick();
  }
  /** The drag is over: a kept one leaves its wedge to fade, a cancelled one takes it away at once. */
  function end(kept: boolean) {
    if (drag?.basis && kept && Math.abs(drag.shown) > 1e-6) fade = { axis: drag.axis, basis: drag.basis, sweep: drag.shown, start: performance.now(), hold: 0 };
    drag = null;
    emphasise(current());
    kick();
  }
  /**
   * The drag total a typed number asks for: the number itself, or for an absolute readout the turn to reach it (the
   * short way, for values that wrap).
   */
  function typedTurn(value: number): number {
    const i = ringNow();
    if (!absolute(i)) return value;
    const turn = value - (drag?.angle0 ?? valueOf(i).angle!);
    return spec?.wrap ? wrapTurn(turn) : turn;
  }
  /** Shift's snap for the dragged ring: a whole number of steps of what the readout shows. */
  function snap(total: number): number {
    const i = ringNow();
    return snapTurn(total, spec?.snapDeg ?? 0, absolute(i) ? (drag?.angle0 ?? valueOf(i).angle) : undefined);
  }

  function arcPath(ring: THREE.Object3D, from: number, sweep: number, scale: number, rect: DOMRect): string {
    const count = Math.max(2, Math.ceil(Math.abs(sweep) / radians(3)));
    let d = "";
    for (let k = 0; k <= count; k++) {
      const p = screenAt(ring, from + sweep * k / count, scale, rect);
      d += (k ? "L" : "M") + p.x.toFixed(1) + " " + p.y.toFixed(1);
    }
    return d;
  }
  function radial(ring: THREE.Object3D, theta: number, inner: number, outer: number, rect: DOMRect): string {
    const a = screenAt(ring, theta, inner, rect), b = screenAt(ring, theta, outer, rect);
    return `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  }

  function project(rect: DOMRect) {
    if (!rings.length || !spec) return;
    const centrePx = partCentre.clone().project(camera);
    centrePx.x = (centrePx.x + 1) * rect.width / 2;
    centrePx.y = (1 - centrePx.y) * rect.height / 2;
    const pivot = spec.pivot.clone().project(camera);
    const px = (pivot.x + 1) * rect.width / 2, py = (1 - pivot.y) * rect.height / 2;
    attr(pivotMark, "cx", px.toFixed(1));
    attr(pivotMark, "cy", py.toFixed(1));
    glyph.style.left = px + "px";
    glyph.style.top = py + "px";
    const hotIndex = current();
    const hot = rings[hotIndex];
    guide.hidden = !hot;
    if (hot) {
      const centre = hot.position.clone().project(camera);
      const tip = hot.localToWorld(new THREE.Vector3(0, 0, 1.24)).project(camera);
      const dx = (tip.x - centre.x) * rect.width / 2, dy = (centre.y - tip.y) * rect.height / 2;
      guide.style.left = (centre.x + 1) * rect.width / 2 + "px";
      guide.style.top = (1 - centre.y) * rect.height / 2 + "px";
      guide.style.color = badges[hotIndex]!.style.color;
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
        // Off the arrows inside the rings, which a ring seen edge-on runs along.
        let over = 0;
        for (const { a, b, r } of clearOf ?? []) over = Math.max(over, BADGE_R + r - segmentDistance(p.x, p.y, a, b));
        const score = Math.sqrt(gap) + 32 * near + clear * 0.6 - 0.01 * p.y - 6 * over;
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
    // A drag begun at the grip starts where the grip stands now.
    if (drag && !drag.basis && rings[drag.axis]) drag.basis = basisOf(rings[drag.axis]!, 2 * Math.PI * Math.max(0, anchors[drag.axis]!) / steps);
    // For a test: a point on each ring's near arc, along from its grip and clear of a hot grip's chevrons, where the
    // ring's own colour shows.
    data("ringPoints", rings.map((_, i) => {
      const at = paths[i]![(Math.max(0, anchors[i]!) + 9) % steps]!;
      return `${i}:${(rect.left + at.x).toFixed(1)},${(rect.top + at.y).toFixed(1)}`;
    }).join(" "));
    // For a test: a point on each ring's far arc, at least 12 px from the other rings and the grips, and the way out
    // from the pivot there, where the ring shows over whatever is behind it. Only under a test's driver: it is a few
    // thousand distances a frame that nothing in the app reads.
    if (DRIVEN) data("ringFar", rings.map((ring, i) => {
      let best: { j: number; depth: number } | null = null;
      for (let j = 0; j < steps; j += 1) {
        const p = paths[i]![j]!;
        if (Math.min(p.x, p.y, rect.width - p.x, rect.height - p.y) < 16) continue;
        let gap = Infinity;
        for (let k = 0; k < rings.length; k++) if (k !== i) for (const q of paths[k]!) gap = Math.min(gap, Math.hypot(p.x - q.x, p.y - q.y));
        for (let k = 0; k < rings.length; k++) {
          const at = paths[k]![anchors[k]!];
          if (at) gap = Math.min(gap, Math.hypot(p.x - at.x, p.y - at.y) - 6);
        }
        if (gap < 12) continue;
        const depth = circle[j]!.clone().applyQuaternion(ring.quaternion).transformDirection(camera.matrixWorldInverse).z;
        if (!best || depth < best.depth) best = { j, depth };
      }
      if (!best) return `${i}:`;
      const at = paths[i]![best.j]!;
      const out = Math.atan2(at.y - py, at.x - px);
      return `${i}:${(rect.left + at.x).toFixed(1)},${(rect.top + at.y).toFixed(1)},${out.toFixed(3)}`;
    }).join(" "));
    // A panel drawn again since the ring lit has lost the lit field: light the new one.
    if (hotIndex >= 0 && spec.rings[hotIndex]?.field && !litLabel?.isConnected) lightFields();
    placeChip(px, py, paintMarks(rect, px, py));
  }

  /** Where the glyph's chip sits off the pivot, written only when it changes; empty keeps the stylesheet's place. */
  let chip = "";
  function chipAt(transform: string) {
    if (chip === transform) return;
    chip = transform;
    glyph.style.transform = transform;
  }

  /**
   * The handles the view draws at the pivot (`keepClear`), or null for a view that never said: its chip keeps the
   * stylesheet's place. And the angle the chip last stood at among them.
   */
  let clearOf: readonly ChipClear[] | null = null;
  let chipAngle: number | null = null;
  /**
   * The view's arrows and knobs at the pivot, in canvas pixels, set each frame before `project`: the chip stays off
   * them and off the rings' letter grips. An empty list still keeps it off the grips.
   */
  function keepClear(shapes: readonly ChipClear[] | null) {
    clearOf = shapes;
  }

  /**
   * The glyph's chip: off the pivot, clear of the view's handles (`keepClear`), and during a drag on the far side of
   * the pivot from the wedge (`away`, a unit vector). With no handles it keeps the stylesheet's place. Among the
   * handles it takes the nearest reach with room, and there the place nearest where it stood, so it moves only when a
   * handle comes into its way: an arrow drag or an orbit does not make it wander.
   */
  function placeChip(px: number, py: number, away: { x: number; y: number } | null) {
    let x: number, y: number;
    if (!clearOf) {
      chipAngle = null;
      if (away) {
        chipAt(`translate(${(away.x * 30 - 15).toFixed(0)}px, ${(away.y * 30 - 15).toFixed(0)}px)`);
        x = away.x * 30;
        y = away.y * 30;
      } else {
        chipAt("");
        x = CHIP_HOME.x;
        y = CHIP_HOME.y;
      }
    } else {
      // The rings' letter grips, where they stand this frame, are in its way too.
      const shapes: ChipClear[] = [...clearOf];
      badges.forEach((badge, i) => {
        const at = anchors[i]! >= 0 && !badge.hidden ? paths[i]?.[anchors[i]!] : undefined;
        if (at) shapes.push({ a: [at.x, at.y], b: [at.x, at.y], r: BADGE_R });
      });
      const prefer = away ? Math.atan2(away.y, away.x) : chipAngle ?? Math.atan2(CHIP_HOME.y, CHIP_HOME.x);
      const reaches = away ? [30, ...CHIP_REACH] : CHIP_REACH;
      let found: { angle: number; reach: number } | null = null;
      let roomiest = { angle: prefer, reach: reaches[0]!, room: -Infinity };
      for (const reach of reaches) {
        let turn = Infinity;
        for (let k = -1; k < 72; k += 1) {
          const angle = k < 0 ? prefer : (k / 72) * Math.PI * 2;
          const cx = px + Math.cos(angle) * reach, cy = py + Math.sin(angle) * reach;
          let room = Infinity;
          for (const shape of shapes) room = Math.min(room, segmentDistance(cx, cy, shape.a, shape.b) - shape.r - CHIP_R - CHIP_MARGIN);
          if (room > roomiest.room) roomiest = { angle, reach, room };
          const off = Math.abs(Math.atan2(Math.sin(angle - prefer), Math.cos(angle - prefer)));
          if (room >= 0 && off < turn) {
            turn = off;
            found = { angle, reach };
          }
        }
        if (found) break;
      }
      const spot = found ?? roomiest;
      if (!away) chipAngle = spot.angle;
      x = Math.cos(spot.angle) * spot.reach;
      y = Math.sin(spot.angle) * spot.reach;
      chipAt(`translate(${(x - 15).toFixed(0)}px, ${(y - 15).toFixed(0)}px)`);
    }
    // For a test: the chip's centre and radius in canvas pixels.
    data("chip", `${(px + x).toFixed(1)},${(py + y).toFixed(1)},${CHIP_R}`);
  }
  /** A data attribute of the layer, written only when it changes; undefined removes it. */
  function data(name: string, value: string | undefined) {
    if (layer.dataset[name] === value) return;
    if (value === undefined) delete layer.dataset[name]; else layer.dataset[name] = value;
  }
  /** Whether any mark is on screen, so a frame with nothing to draw and nothing drawn does no work. */
  let painted = false;

  /**
   * The wedge, the ticks, the stops, the cone and the readout: what a drag or a hover adds to the rings. Returns the
   * way from the pivot away from a drawn wedge (a unit vector), where the glyph's chip goes, or null with none.
   */
  function paintMarks(rect: DOMRect, px: number, py: number): { x: number; y: number } | null {
    const now = performance.now();
    const hotIndex = current();
    const ring = rings[hotIndex];
    if (drag && !rings[drag.axis]) drag = null;
    let away: { x: number; y: number } | null = null;
    if (!drag && !fade && !ring && !fieldCone && !painted) return away;
    painted = !!(drag || fade || ring || fieldCone);
    // The hot ring's absolute value (a drag's own ring), and where it stands now: past a wrap, where the drag counts.
    const abs = absolute(hotIndex), own = valueOf(hotIndex);
    const valueNow = drag?.axis === hotIndex && abs && spec!.wrap ? drag.angle0 + drag.shown : own.angle;
    const centre = `M${px.toFixed(1)} ${py.toFixed(1)}`;
    // The wedge: the drag's turn so far, or a moment's after-image of a drag or a typed value.
    let wedge: { axis: number; basis: Basis; sweep: number; alpha: number } | null = null;
    if (drag?.basis) wedge = { axis: drag.axis, basis: drag.basis, sweep: radians(drag.shown), alpha: 1 };
    else if (fade) {
      const t = (now - fade.start - fade.hold) / FADE_MS;
      if (t >= 1) fade = null;
      else { wedge = { axis: fade.axis, basis: fade.basis, sweep: radians(fade.sweep), alpha: Math.min(1, 1 - t) }; kick(); }
    }
    if (wedge && Math.abs(wedge.sweep) > 1e-4) {
      const sweep = THREE.MathUtils.clamp(wedge.sweep, -2 * Math.PI, 2 * Math.PI);
      const count = Math.max(2, Math.ceil(Math.abs(sweep) / radians(3)));
      // A filled sector, the arc it sweeps drawn bold along the ring, and both of its edges: readable on either theme.
      let arc = "";
      for (let k = 0; k <= count; k++) { const p = basisAt(wedge.basis, sweep * k / count, 1, rect); arc += `${k ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`; }
      attr(wedgeMark, "d", centre + arc.replace(/^M/, "L") + "Z");
      attr(sweepMark, "d", arc);
      const start = basisAt(wedge.basis, 0, 1, rect), end = basisAt(wedge.basis, sweep, 1, rect);
      attr(edgeMark, "d", `${centre}L${end.x.toFixed(1)} ${end.y.toFixed(1)}`);
      attr(startMark, "d", `${centre}L${start.x.toFixed(1)} ${start.y.toFixed(1)}`);
      const color = spec!.rings[wedge.axis]?.color ?? "";
      const alpha = wedge.alpha.toFixed(3);
      attr(wedgeMark, "style", `fill:${color};opacity:${alpha}`);
      attr(sweepMark, "style", `stroke:${color};opacity:${alpha}`);
      attr(startMark, "style", `stroke:${color};opacity:${alpha}`);
      attr(edgeMark, "style", `stroke:${drag?.stop ? "var(--amber)" : color};opacity:${alpha}`);
      // The glyph's chip steps to the far side of the pivot from the wedge, so neither hides the other.
      const bx = (start.x + end.x) / 2 - px, by = (start.y + end.y) / 2 - py;
      const len = Math.hypot(bx, by);
      const ux = len > 4 ? -bx / len : -Math.cos(Math.atan2(end.y - py, end.x - px) + Math.PI / 2);
      const uy = len > 4 ? -by / len : -Math.sin(Math.atan2(end.y - py, end.x - px) + Math.PI / 2);
      away = { x: ux, y: uy };
      data("wedge", (wedge.sweep * 180 / Math.PI).toFixed(1));
    } else {
      attr(wedgeMark, "d", null); attr(edgeMark, "d", null); attr(sweepMark, "d", null); attr(startMark, "d", null);
      data("wedge", undefined);
    }
    // Snap ticks on the hot ring while Shift is held, every step and longer every 90°; the ones the wedge passed light.
    let near = "", far = "", lit = "", count = 0;
    if (ring && snapping && spec!.snapDeg > 0) {
      const step = spec!.snapDeg, n = Math.round(360 / step);
      // A drag's own ticks count from where it began; a hover's from the grip; an absolute value's from its zero.
      const basis = drag?.basis && drag.axis === hotIndex ? drag.basis : basisOf(ring, 2 * Math.PI * Math.max(0, anchors[hotIndex]!) / steps);
      for (let k = 0; k < n; k++) {
        let theta: number, value: number, on: boolean, tick: Basis = basis;
        if (abs && own.arm) {
          // At whole steps of the value, within half a turn of where it stands.
          const v = (Math.round(valueNow! / step) + k - Math.floor(n / 2)) * step;
          tick = basisOf(ring, 0);
          theta = valueAngle(hotIndex, v)!;
          value = v;
          const from = drag ? drag.angle0 : valueNow!, to = valueNow!;
          on = !!drag && v >= Math.min(from, to) - 1e-6 && v <= Math.max(from, to) + 1e-6;
        } else {
          theta = radians(k * step);
          value = k * step;
          const back = (n - k) % n;
          on = !!drag && drag.axis === hotIndex && (drag.shown >= 0 ? k * step <= drag.shown + 1e-6 : back * step <= -drag.shown + 1e-6);
        }
        const long = Math.abs(value % 90) < 1e-6;
        const a = basisAt(tick, theta, long ? 0.84 : 0.91, rect), b = basisAt(tick, theta, long ? 1.16 : 1.09, rect);
        const d = `M${a.x.toFixed(1)} ${a.y.toFixed(1)}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
        if (on) lit += d;
        else if (a.near < -0.1) far += d;
        else near += d;
        count++;
      }
      const color = `stroke:${spec!.rings[hotIndex]!.color}`;
      attr(ticksNear, "style", color); attr(ticksFar, "style", color); attr(ticksLit, "style", "stroke:var(--gizmo-hot)");
    }
    attr(ticksNear, "d", near); attr(ticksFar, "d", far); attr(ticksLit, "d", lit);
    data("ticks", count ? String(count) : undefined);
    // A hinge's or a tilt's stops: a bar at each, the arc it cannot reach hatched. At a stop the bar turns amber.
    let bars = "", stops = "", hatch = "";
    const { min, max } = own;
    if (ring && abs && own.arm && (min !== undefined || max !== undefined)) {
      for (const [value, which] of [[min, "min"], [max, "max"]] as const) {
        if (value === undefined) continue;
        const d = radial(ring, valueAngle(hotIndex, value)!, 0.8, 1.2, rect);
        if (drag?.stop === which) stops += d; else bars += d;
      }
      if (min !== undefined && max !== undefined && max - min < 360) {
        hatch = arcPath(ring, valueAngle(hotIndex, max)!, radians(360 - (max - min)), 1, rect);
      }
      attr(barsMark, "style", `stroke:${spec!.rings[hotIndex]!.color}`);
    }
    attr(barsMark, "d", bars); attr(stopMark, "d", stops); attr(hatchMark, "d", hatch);
    const shownStops = bars + stops ? [min !== undefined ? "min" : "", max !== undefined ? "max" : ""].filter(Boolean).join(" ") : "";
    data("stops", shownStops || undefined);
    // A ball's cone: its rim and four lines from the pivot, and a dot where the part's arm points.
    const cone = spec!.cone;
    if (cone && (hotIndex >= 0 || fieldCone) && cone.deg < 180) {
      const r = rings[0]!.scale.x;
      const rest = cone.rest.clone().normalize();
      const u = new THREE.Vector3().crossVectors(rest, Math.abs(rest.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
      const v = new THREE.Vector3().crossVectors(rest, u);
      const half = radians(cone.deg);
      const toScreen = (w: THREE.Vector3) => { const p = w.project(camera); return `${((p.x + 1) * rect.width / 2).toFixed(1)} ${((1 - p.y) * rect.height / 2).toFixed(1)}`; };
      const rim = (phi: number) => spec!.pivot.clone().addScaledVector(rest, r * Math.cos(half)).addScaledVector(u, r * Math.sin(half) * Math.cos(phi)).addScaledVector(v, r * Math.sin(half) * Math.sin(phi));
      let d = "";
      for (let k = 0; k <= 48; k++) d += (k ? "L" : "M") + toScreen(rim(2 * Math.PI * k / 48));
      for (let k = 0; k < 4; k++) d += `${centre}L` + toScreen(rim(Math.PI * k / 2));
      attr(coneMark, "d", d);
      const arm = toScreen(spec!.pivot.clone().addScaledVector(cone.arm.clone().normalize(), r)).split(" ");
      attr(armMark, "cx", arm[0]!); attr(armMark, "cy", arm[1]!);
      attr(armMark, "display", null);
      const stopped = drag?.stop ? "" : null;
      attr(coneMark, "data-stopped", stopped); attr(armMark, "data-stopped", stopped);
      data("cone", String(cone.deg));
    } else {
      attr(coneMark, "d", null);
      attr(armMark, "display", "none");
      data("cone", undefined);
    }
    // The readout rides beside the dragged grip, and the grip rides the drag's angle.
    if (drag?.basis && spec) {
      const row = spec.rings[drag.axis]!;
      const grip = basisAt(drag.basis, radians(drag.shown), 1, rect);
      const badge = badges[drag.axis]!;
      badge.hidden = false;
      badge.style.left = grip.x + "px";
      badge.style.top = grip.y + "px";
      // The drag's own ring is the hot one, so `abs` and `own` are its.
      const value = abs ? own.angle! : drag.shown;
      const typedText = drag.typed === null ? null : drag.typed.startsWith("-") ? "−" + drag.typed.slice(1) : (abs ? "" : "+") + drag.typed;
      const text = typedText !== null ? `${row.letter} ${typedText}°` : readoutText(row.letter, value, !abs, abs && !!spec.wrap);
      if (readout.textContent !== text) readout.textContent = text;
      readout.classList.toggle("is-typing", drag.typed !== null);
      readout.style.color = drag.stop ? "var(--amber)" : row.color;
      if (drag.stop) readout.dataset.stopped = drag.stop; else delete readout.dataset.stopped;
      readout.hidden = false;
      // Out from the pivot past the grip's 26 px badge, by as much of the readout as faces it: a wide "Z +30.6°"
      // beside the grip clears the badge as a short one above it does.
      const dx = grip.x - px, dy = grip.y - py, length = Math.hypot(dx, dy) || 1;
      const ux = dx / length, uy = dy / length;
      // The box is measured once per text: a layout read after the style writes above would force a layout a frame.
      const boxKey = text + (drag.typed !== null ? "\u0000typed" : "");
      if (readoutBox.text !== boxKey) readoutBox = { text: boxKey, w: readout.offsetWidth, h: readout.offsetHeight };
      const { w, h } = readoutBox;
      const reach = 19 + Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2;
      const x = THREE.MathUtils.clamp(grip.x + ux * reach, 40, rect.width - 40);
      const y = THREE.MathUtils.clamp(grip.y + uy * reach, 16, rect.height - 16);
      readout.style.left = x + "px";
      readout.style.top = y + "px";
      if (note.textContent !== noteText) note.textContent = noteText;
      note.hidden = !noteText;
      if (noteText) {
        // Under the readout (over it when the readout stands above the grip, or at the canvas's foot), flush with its
        // outer edge: the line runs away from the grip, never back over its badge, and stays in the canvas.
        const below = uy >= -0.3 && y + h / 2 + 18 <= rect.height;
        note.style.left = (ux >= 0 ? x - w / 2 : x + w / 2) + "px";
        note.style.top = (below ? y + h / 2 + 10 : y - h / 2 - 10) + "px";
        note.style.transform = `translate(${ux >= 0 ? "0" : "-100%"}, -50%)`;
      }
    } else if (!readout.hidden) {
      readoutBox = { text: "", w: 0, h: 0 };
      readout.hidden = true;
      note.hidden = true;
      delete readout.dataset.stopped;
    }    return away;
  }

  /**
   * The ring under the page point (x, y): a grip within 14 px wins outright, else the band within 7 px, the arc in
   * front first. "grip" or "band" asks for only the one, for a view that ranks its own handles between them.
   */
  function pick(x: number, y: number, mode?: "grip" | "band") {
    if (!rings.length) return;
    const rect = canvas.getBoundingClientRect();
    x -= rect.left; y -= rect.top;
    if (mode !== "band") {
      for (let i = 0; i < rings.length; i++) {
        const anchor = paths[i]![anchors[i]!];
        if (anchor && Math.hypot(anchor.x - x, anchor.y - y) <= 14) return rings[i];
      }
    }
    if (mode === "grip") return;
    let distance = 7, depth = Infinity, chosen: THREE.Mesh | undefined;
    for (let i = 0; i < rings.length; i++) {
      const path = paths[i]!;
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
  /**
   * Begin a drag on `ring` (from `pick`) pressed at the page point (x, y), and follow the pointer from there: the
   * returned function gives the drag's total in degrees at a later page point. A ring seen edge-on follows the tangent
   * of its near arc on screen; any other, the pointer's angle about the pivot in the ring's plane. Null when the press
   * cannot be followed (the ring's plane is missed).
   */
  const caster = new THREE.Raycaster();
  function follow(ring: THREE.Object3D, x: number, y: number): ((x: number, y: number) => number) | null {
    const direction = (ring.userData.direction as THREE.Vector3).clone();
    const pivot = ring.position.clone();
    const axis = ring.userData.axis as number;
    const rect = canvas.getBoundingClientRect();
    const eye = camera.position.clone().sub(pivot).normalize();
    if (Math.abs(direction.dot(eye)) < 0.15) {
      // Edge-on, the ring's plane is too steep to cross reliably: the drag runs along the near arc's tangent, in
      // radians of the ring's own radius on screen.
      const centre = pivot.clone().project(camera);
      const tip = direction.clone().cross(eye).normalize().multiplyScalar(ring.scale.x).add(pivot).project(camera);
      const tangent = new THREE.Vector2((tip.x - centre.x) * rect.width / 2, (centre.y - tip.y) * rect.height / 2);
      if (tangent.lengthSq() < 1) return null;
      // The wedge starts on the near arc, the ring's point closest to the eye.
      begin(axis, eye.clone().addScaledVector(direction, -eye.dot(direction)).normalize());
      return (nx, ny) => THREE.MathUtils.radToDeg(new THREE.Vector2(nx - x, ny - y).dot(tangent) / tangent.lengthSq());
    }
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(direction, pivot);
    const at = (px: number, py: number) => {
      const box = canvas.getBoundingClientRect();
      caster.setFromCamera(new THREE.Vector2(((px - box.left) / box.width) * 2 - 1, -((py - box.top) / box.height) * 2 + 1), camera);
      const point = caster.ray.intersectPlane(plane, new THREE.Vector3());
      return point && point.distanceToSquared(pivot) > 1e-12 ? point.sub(pivot).normalize() : null;
    };
    const from = at(x, y);
    if (!from) return null;
    begin(axis, from);
    let previous = 0, total = 0;
    return (nx, ny) => {
      const to = at(nx, ny);
      if (!to) return total;
      const raw = THREE.MathUtils.radToDeg(Math.atan2(direction.dot(new THREE.Vector3().crossVectors(from, to)), from.dot(to)));
      let step = raw - previous;
      if (step > 180) step -= 360;
      if (step < -180) step += 360;
      previous = raw;
      total += step;
      return total;
    };
  }
  /** The ring being dragged, or -1. */
  function dragging(): number {
    return drag ? drag.axis : -1;
  }
  /** A line under the readout while dragging, or none. */
  function setNote(text: string | null) {
    if (noteText === (text ?? "")) return;
    noteText = text ?? "";
    if (drag) kick();
  }
  /** The rings' radius in scene units as last drawn (after the screen clamp), or null with no rings. */
  function radius(): number | null {
    return rings[0]?.scale.x ?? null;
  }
  /** For a view's test data: each ring's grip where a press picks it, in canvas pixels as last projected; null if hidden. */
  function grips(): ({ x: number; y: number } | null)[] {
    return rings.map((_, i) => {
      const at = paths[i]![anchors[i]!];
      return at ? { x: at.x, y: at.y } : null;
    });
  }
  return { set, highlight, resize, project, pick, follow, begin, update, typed, typedTurn, end, flash, snap, setSnapping, dragging, setNote, radius, grips, keepClear };
}

export type RotationGizmo = ReturnType<typeof rotationGizmo>;
