import * as THREE from "three";
import { syncBedGrid } from "./bed-grid";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { orbitGlide } from "./orbit-glide";
import type { StressCells } from "./sim/stress-cells";
import { featureColor, OTHER_COLOR, SAFETY_RAMP, SAFETY_RANGE, SPEED_RAMP, SPEED_RANGE_MM_S, STRESS_RAMP, WEIGHT_RAMP, type ColorMode, type Ramp } from "./colors";
import { buildCutPlane, disposeTree, previewFrame, splitDragAt } from "./cut-plane";
import { GIZMO_SCREEN_PX, gizmoRadiusForPixels, parkLeftCameraSpace, snapStep } from "./gizmo-math";
import { clampSplit, roundSplit, type AxisBounds } from "./split-at";
import { fillHiddenKindMask, INNER_HALF_SCALE, KIND_SHIFT, layerUp, MARGIN_SHADE, MAX_KINDS, meshCenter, ODD_LAYER_BIT, scenePoint, STYLE_WORDS, WEIGHT_STEPS, type PointRun, type PreviewChunk, type PreviewGeometry } from "./preview-geom";
import { beadLod, beadWidthPx, interiorWindow, layerKindsOf, layoutBeads, revealInterior, shellEnclosed, shellFromLayerKinds, visibleSpans, type BeadLod, type InteriorWindow, type KindLayout, type LayerKinds } from "./preview-draw";
import { aimSection, anchor, clampOffset, normalize, sectionReach, threeClip, type SectionSpec, type Vec3 } from "./section-plane";
import { beltStripLength, tiltPose, type BeltSettings } from "./belt";
import { planeLean } from "./belt-scene";
import { hexToThree, themeColors, type ThemeColors } from "./theme";
import { poseAffine, type PlacedPart } from "./mesh-place";
import type { CoverageGap, TiltedGap } from "./support-edits";
import { replyFrameRay, sceneShift } from "./bed-offset";
import type { Ray } from "./support-pick";
import { sameBox, type Box } from "./measure";
import { perspectiveMeasure } from "./measure-camera";
import { mountMeasureOverlay } from "./measure-overlay";
import { onMeasureChange } from "./measure-pref";
import { downscaleRgba, encodeRgbaPng, rgbaIsBlank } from "./png-rgba";
import { THUMB_MAX_BYTES, THUMB_MAX_EDGE } from "./project-thumb";

export interface PreviewBuffers extends PreviewGeometry {
  span: number;
  midZ: number;
  centerX: number;
  centerY: number;
  /** The camera reframes when this changes, and otherwise stays where the user left it. */
  frame: string;
}

export interface SupportOverlay {
  /** Capsules from `capsulesOf`, print space. */
  hover: Float32Array | null;
  selected: Float32Array | null;
  gaps: readonly CoverageGap[];
  /** Indices in `gaps` of the hovered or selected gap, drawn brighter. A belt draws a gap once on each copy. */
  hotGaps: readonly number[];
  /** Layer slab, print z. The overlay clips to it. */
  zLow: number;
  zHigh: number;
}

export interface PickEvent {
  kind: "move" | "click" | "leave";
  ray: Ray;
  shiftKey: boolean;
  /** Millimetres one screen pixel spans at the orbit target. */
  pixelMm: number;
}

export interface SliceView3d {
  setModel(min: number[], max: number[]): void;
  /** Rebuilds the ghost only for another `canonical` array; a pose change moves it. */
  setGhost(part: PlacedPart | null): void;
  setBuffers(buffers: PreviewBuffers | null): void;
  setBed(x: number, y: number, z: number): void;
  /** A conveyor under the preview, or null for the cartesian plate. */
  setBelt(belt: BeltSettings | null): void;
  setRange(low: number, high: number): void;
  setShowTravel(show: boolean): void;
  setHidden(kinds: ReadonlySet<string>): void;
  setColorMode(mode: ColorMode): void;
  /**
   * The sliced stress result the stress and safety colour modes read, and which
   * plate objects it is of; null clears it. Each fragment of a bead looks up the
   * cell it sits in, so a long bead changes colour where its cells do.
   */
  setStressField(cells: StressCells | null, studied: (object: number) => boolean): void;
  setPlane(plane: { axis: "x" | "y"; at: number } | null): void;
  onPlane(cb: ((at: number) => void) | null): void;
  setBedOpacity(opacity: number): void;
  setSection(section: SectionSpec | null): void;
  onSection(cb: ((section: SectionSpec, hud: string) => void) | null): void;
  setTheme(): void;
  setPlayhead(seg: { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number } | null): void;
  /** Reply-frame geometry plus this bed offset, as a group matrix. Buffers stay put. */
  setBedOffset(x: number, y: number): void;
  /**
   * Each plate object's paths drawn at its own offset on top of the bed offset, one group
   * matrix per object, and the support overlay and picking at object `support`'s offset.
   */
  setObjectOffsets(offsets: readonly (readonly [number, number])[], support: number): void;
  setSupportOverlay(overlay: SupportOverlay | null): void;
  /** The printed part's box in bed millimetres, which the size callouts measure. Null for none. */
  setMeasureBox(box: Box | null): void;
  /** Edit-mode pointer: `move` on hover, `click` on a press-release that moved under 5 px (a drag still orbits). Rays are print space. */
  onPick(cb: ((ev: PickEvent) => void) | null): void;
  /** Crosshair cursor, and only then `onPick` fires. */
  setPicking(on: boolean): void;
  resize(): void;
  /**
   * One frame of this view, at the current camera, into a PNG. The drawing buffer is not read back:
   * the frame is rendered into a target. Null when the view is empty or the pixels will not encode.
   */
  captureThumbnail(): Promise<Uint8Array | null>;
}

const noopView: SliceView3d = {
  setModel() {},
  setGhost() {},
  setBuffers() {},
  setBed() {},
  setBelt() {},
  setRange() {},
  setShowTravel() {},
  setHidden() {},
  setColorMode() {},
  setStressField() {},
  setPlane() {},
  onPlane() {},
  setBedOpacity() {},
  setSection() {},
  onSection() {},
  setTheme() {},
  setPlayhead() {},
  setBedOffset() {},
  setObjectOffsets() {},
  setSupportOverlay() {},
  setMeasureBox() {},
  onPick() {},
  setPicking() {},
  resize() {},
  captureThumbnail: () => Promise.resolve(null),
};

export function createSliceView(canvas: HTMLCanvasElement): SliceView3d {
  try {
    return mountSliceView(canvas);
  } catch (err) {
    console.error(err);
    return noopView;
  }
}

function mountSliceView(canvas: HTMLCanvasElement): SliceView3d {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.localClippingEnabled = true;
  applyPixelRatio(renderer);
  let colors = themeColors();
  renderer.setClearColor(hexToThree(colors.stage), 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
  canvas.dataset.projection = camera.isPerspectiveCamera ? "perspective" : "orthographic";
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  const glide = orbitGlide(controls, camera);
  controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.touches.ONE = THREE.TOUCH.ROTATE;
  controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;

  const root = new THREE.Group();
  /** One group per plate object, positioned at that object's offset. */
  const objectGroups: THREE.Group[] = [];
  let objectsKey = "";
  const previewShift = new THREE.Group();
  previewShift.add(root);
  scene.add(previewShift);
  let bedOff: [number, number] = [0, 0];
  canvas.dataset.bedOffset = "0.000,0.000";
  canvas.dataset.layerUp = "0.0000,1.0000,0.0000";
  const bed = new THREE.Group();
  scene.add(bed);
  const bedPlateMat = new THREE.MeshBasicMaterial({
    color: hexToThree(colors.bed),
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const bedPlate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), bedPlateMat);
  bedPlate.rotation.x = -Math.PI / 2;
  scene.add(bedPlate);
  const bedEdge = new THREE.LineLoop(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: hexToThree(colors.teal) }),
  );
  scene.add(bedEdge);
  const volume = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: hexToThree(colors.teal), transparent: true, opacity: 0.35 }),
  );
  scene.add(volume);
  const tiltMat = new THREE.MeshBasicMaterial({
    color: hexToThree(colors.amber),
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.22,
    depthWrite: false,
  });
  const tilt = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), tiltMat);
  const tiltEdge = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.5, -0.5, 0),
      new THREE.Vector3(0.5, -0.5, 0),
      new THREE.Vector3(0.5, 0.5, 0),
      new THREE.Vector3(-0.5, 0.5, 0),
    ]),
    new THREE.LineBasicMaterial({ color: hexToThree(colors.amber) }),
  );
  tiltEdge.raycast = () => undefined;
  tilt.add(tiltEdge);
  tilt.visible = false;
  tilt.raycast = () => undefined;
  scene.add(tilt);
  let bedX = 220;
  let bedY = 220;
  let bedZ = 250;
  let belt: BeltSettings | null = null;
  syncBedGrid(bed, bedX, bedY, hexToThree(colors.line), hexToThree(colors.bedMinor));

  let cut: THREE.Group | null = null;
  let cutPicks: THREE.Object3D[] = [];
  let cutKey = "";
  const cursorMat = new THREE.MeshBasicMaterial({ color: hexToThree(colors.amber), depthTest: false });
  const cursor = new THREE.Mesh(new THREE.SphereGeometry(0.7, 12, 10), cursorMat);
  cursor.visible = false;
  cursor.renderOrder = 4;
  previewShift.add(cursor);
  const playGeo = new THREE.BufferGeometry();
  playGeo.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
  const playLine = new THREE.Line(playGeo, new THREE.LineBasicMaterial({ color: hexToThree(colors.amber), depthTest: false }));
  playLine.visible = false;
  playLine.renderOrder = 4;
  previewShift.add(playLine);

  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6);
  const clipPlanes = [clipPlane];
  // Scene-space plane. Negative distance is the arrow side and is discarded in the fragment shader.
  const sectionPlane = { value: new THREE.Vector4(0, 1, 0, 1e6) };
  const sectionRig = buildSectionRig();
  previewShift.add(sectionRig.root);
  scene.add(sectionRig.gizmo);

  let ghost: THREE.Mesh | null = null;
  let ghostSig = "";
  let ghostSource: Float32Array | null = null;
  const ghostMat = new THREE.MeshBasicMaterial({ color: hexToThree(colors.mesh), clippingPlanes: clipPlanes });
  attachSectionClip(ghostMat, sectionPlane);
  let chunks: ChunkMeshes[] = [];
  /** Frame key of the paths the camera was last aimed at. */
  let framed = "";
  /** Camera pose from that aim, so a perf shot can return to the same view. */
  const homePos = new THREE.Vector3();
  const homeTarget = new THREE.Vector3();
  let haveHome = false;
  let model: { min: number[]; max: number[] } | null = null;
  let low = 0;
  let high = 0;
  let showTravel = false;
  let kinds: string[] = [];
  let hidden: ReadonlySet<string> = new Set();
  let colorMode: ColorMode = "feature";
  const pathUniforms = {
    palette: { value: new Float32Array(MAX_KINDS * 3) },
    hiddenKinds: { value: new Float32Array(MAX_KINDS) },
    mode: { value: 0 },
    valuePeak: { value: 1 },
    stressGrid: { value: emptyGrid() },
    slabLut: { value: emptyLut() },
    partToSlice: { value: new THREE.Matrix4() },
    gridOrigin: { value: new THREE.Vector2() },
    gridH: { value: 1 },
    gridDims: { value: new THREE.Vector3(1, 1, 1) },
    lutZ: { value: new THREE.Vector3(0, 1, 1) },
    centre: { value: new THREE.Vector2() },
    layerUp: { value: new THREE.Vector3(...layerUp(null)) },
    sectionPlane,
    viewport: { value: new THREE.Vector2(1, 1) },
  };
  let stressStudied: ((object: number) => boolean) | null = null;
  const beadMat = pathMaterial(pathUniforms, 1, 1, { side: THREE.DoubleSide });
  const travelMat = pathMaterial(pathUniforms, 1, 0.7, { transparent: true });
  const lineMat = pathMaterial(pathUniforms, 1, 1, {});
  let planeSpec: { axis: "x" | "y"; at: number } | null = null;
  let planeCb: ((at: number) => void) | null = null;
  let section: SectionSpec | null = null;
  let sectionCb: ((section: SectionSpec, hud: string) => void) | null = null;
  let origin = { cx: 0, cy: 0 };
  let regionDrag = false;
  let sectionDrag: SectionDrag = null;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const support = buildSupportOverlay(clipPlane, colors);
  previewShift.add(support.root);
  let picking = false;
  let pickCb: ((ev: PickEvent) => void) | null = null;
  let press: { x: number; y: number } | null = null;

  // Render only when something changed. Damping keeps emitting change
  // from controls.update() until the camera settles.
  let frameQueued = false;
  /** A pointer is on the controls, and whether frames draw at one pixel per CSS pixel. */
  let held = false;
  let lowRes = false;
  /** Wall time of the previous preview frame, for the orbit perf spec. */
  let lastPerf = 0;
  function requestRender() {
    if (frameQueued) return;
    frameQueued = true;
    requestAnimationFrame(frame);
  }
  function frame() {
    frameQueued = false;
    const now = performance.now();
    const frameMs = lastPerf ? now - lastPerf : 0;
    lastPerf = now;
    const moved = glide(now);
    // An orbit draws at device pixel ratio 1 from its first move until the camera settles, then once sharp.
    const coarse = moved ? held || lowRes : held && lowRes;
    if (coarse !== lowRes) {
      lowRes = coarse;
      applyPixelRatio(renderer, lowRes);
      // The sharp frame after the camera settles uses the resting window. While moving, interior infill is the top layers only.
      applyFocus();
    }
    updateBeadLods();
    fitSection();
    pathUniforms.viewport.value.set(Math.max(1, canvas.width), Math.max(1, canvas.height));
    renderer.render(scene, camera);
    drawMeasure();
    const host = window as unknown as {
      __previewPerf?: { ms: number; calls: number; instances: number; low: boolean }[];
      __gl?: { draws: number; instances: number };
      __previewPump?: boolean;
    };
    if (host.__previewPerf && host.__gl) {
      host.__previewPerf.push({ ms: frameMs, calls: host.__gl.draws, instances: host.__gl.instances, low: lowRes });
      host.__gl.draws = 0;
      host.__gl.instances = 0;
    }
    if (host.__previewPump) requestRender();
  }
  const previewHooks = window as unknown as {
    __previewReframe?: () => void;
    __previewAimBeadPx?: (px: number) => { px: number; lod: BeadLod; nominal: number }[];
    __previewForceLod?: (lod: BeadLod | null) => void;
    __previewBeadStats?: () => { px: number; lod: BeadLod; nominal: number }[];
  };
  previewHooks.__previewAimBeadPx = aimBeadPx;
  previewHooks.__previewBeadStats = beadStats;
  previewHooks.__previewForceLod = (lod) => {
    forcedLod = lod;
    updateBeadLods();
    applyFocus();
    requestRender();
  };
  previewHooks.__previewReframe = () => {
    if (!haveHome) return;
    camera.position.copy(homePos);
    controls.target.copy(homeTarget);
    controls.update();
    if (lowRes) {
      lowRes = false;
      applyPixelRatio(renderer, false);
      applyFocus();
    }
    requestRender();
  };
  controls.addEventListener("change", requestRender);
  onMeasureChange(requestRender);

  const measure = mountMeasureOverlay(canvas.parentElement ?? document.body, { scalePhone: { right: 76, bottom: 68 } });
  let measureBox: Box | null = null;
  /** Print X, Y, Z is scene X - cx, Z, -(Y - cy), centred on the model like the toolpaths. */
  function drawMeasure() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const eye = camera.position;
    const plate = plateSpan();
    measure.render({
      w,
      h,
      box: measureBox,
      cam: [eye.x + origin.cx, -eye.z + origin.cy, eye.y],
      bed: { x0: 0, y0: 0, x1: plate.x, y1: plate.y },
      ...perspectiveMeasure(camera, controls.target, w, h, (p, out) => out.set(p[0] - origin.cx, p[2], -(p[1] - origin.cy))),
    });
  }
  let userAimed = false;
  controls.addEventListener("start", () => {
    held = true;
    userAimed = true;
  });
  controls.addEventListener("end", () => {
    held = false;
    requestRender();
  });
  frameEmptyPerspective();

  function resize() {
    requestRender();
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    applyPixelRatio(renderer, lowRes);
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
  }

  function ensureBeads(draw: BeadDraw, n: number) {
    while (draw.solid.length < n) {
      const solid = new THREE.Mesh(beadGeometry(draw.cull), beadMat);
      const line = new THREE.LineSegments(instanced(LINE_CORNERS, null, draw.cull), lineMat);
      line.visible = false;
      draw.solid.push(solid);
      draw.line.push(line);
      draw.group?.add(solid, line);
    }
  }

  /** One instanced draw per visible kind span. Hidden kinds are not submitted; the shader mask stays as a fallback. */
  function showBeads(draw: BeadDraw, lo: number, hi: number, interior: InteriorWindow) {
    const spans = visibleSpans(draw.layouts, kinds, lo, hi, hidden, interior);
    ensureBeads(draw, spans.length);
    for (let i = 0; i < draw.solid.length; i++) {
      const span = spans[i];
      const solid = draw.solid[i];
      const line = draw.line[i];
      if (!span || !solid || !line) {
        if (solid) solid.visible = false;
        if (line) line.visible = false;
        continue;
      }
      const asLines = draw.lod === "line";
      solid.visible = !asLines;
      line.visible = asLines;
      const solidGeometry = solid.geometry as THREE.InstancedBufferGeometry;
      const faceOnly = draw.lod === "face";
      solidGeometry.setDrawRange(faceOnly ? FACE_INDEX_START : 0, faceOnly ? FACE_INDEX_COUNT : FACE_INDEX_START + FACE_INDEX_COUNT);
      for (const mesh of [solid, line]) {
        const geometry = mesh.geometry as THREE.InstancedBufferGeometry;
        geometry.instanceCount = span.count;
        if (mesh.userData.spanFrom === span.from) continue;
        mesh.userData.spanFrom = span.from;
        geometry.setAttribute("segA", new THREE.InterleavedBufferAttribute(draw.xyz, 3, span.from * 3));
        geometry.setAttribute("segB", new THREE.InterleavedBufferAttribute(draw.xyz, 3, (span.from + 1) * 3));
        geometry.setAttribute("segStyle", new THREE.InterleavedBufferAttribute(draw.style, STYLE_WORDS, span.from * STYLE_WORDS));
        geometry.setAttribute("segValue", new THREE.InterleavedBufferAttribute(draw.values, 2, span.from * 2));
      }
    }
  }

  const beadCenter = new THREE.Vector3();
  /** Set by the orbit spec to hold every chunk on one shape while a picture is taken. */
  let forcedLod: BeadLod | null = null;
  /** Boxes while a bead is wide, the bright face in the middle, lines once it is thin. The choice sticks per chunk. */
  function updateBeadLods() {
    let flipped = false;
    const height = canvas.clientHeight || 1;
    for (const c of chunks) {
      const draw = c.beads;
      if (!(draw.nominalWidth > 0) || !draw.group) continue;
      beadCenter.copy(draw.center);
      draw.group.localToWorld(beadCenter);
      const px = beadWidthPx(camera.position.distanceTo(beadCenter), draw.nominalWidth, height, camera.fov, camera.zoom);
      const next = forcedLod ?? beadLod(draw.lod, px);
      if (next !== draw.lod) {
        draw.lod = next;
        flipped = true;
      }
    }
    if (flipped) applyFocus();
  }

  function beadStats(): { px: number; lod: BeadLod; nominal: number }[] {
    const height = canvas.clientHeight || 1;
    const out: { px: number; lod: BeadLod; nominal: number }[] = [];
    for (const c of chunks) {
      const draw = c.beads;
      if (!(draw.nominalWidth > 0) || !draw.group) continue;
      beadCenter.copy(draw.center);
      draw.group.localToWorld(beadCenter);
      out.push({
        px: beadWidthPx(camera.position.distanceTo(beadCenter), draw.nominalWidth, height, camera.fov, camera.zoom),
        lod: draw.lod,
        nominal: draw.nominalWidth,
      });
    }
    return out;
  }

  /** Move along the current view so the first chunk's bead is `px` pixels wide. The home pose stays put. */
  function aimBeadPx(px: number): { px: number; lod: BeadLod; nominal: number }[] {
    const draw = chunks.map((c) => c.beads).find((row) => row.nominalWidth > 0 && row.group);
    if (draw?.group) {
      beadCenter.copy(draw.center);
      draw.group.localToWorld(beadCenter);
      const height = canvas.clientHeight || 1;
      const dist = (draw.nominalWidth * height * Math.max(camera.zoom, 1e-6)) / (2 * Math.max(px, 1e-3) * Math.tan((camera.fov * Math.PI) / 360));
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-12) dir.set(1, 0.4, 1);
      dir.normalize();
      const offset = controls.target.clone().sub(beadCenter);
      const b = dir.dot(offset);
      const c0 = offset.lengthSq() - dist * dist;
      const disc = b * b - c0;
      const along = disc > 0 ? -b + Math.sqrt(disc) : dist;
      camera.position.copy(controls.target).addScaledVector(dir, Math.max(along, 0.05));
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = true;
    }
    updateBeadLods();
    applyFocus();
    requestRender();
    return beadStats();
  }

  /** True when every object that has beads is closed by walls and by top and bottom skin. */
  function shellIsEnclosed(): boolean {
    const byObject = new Map<number, LayerKinds[]>();
    for (const c of chunks) {
      const rows = layerKindsOf(c.first, c.beads.layouts, kinds);
      if (rows.length === 0) continue;
      const list = byObject.get(c.chunk.object);
      if (list) list.push(...rows);
      else byObject.set(c.chunk.object, rows);
    }
    return shellEnclosed([...byObject.values()].map(shellFromLayerKinds));
  }

  function applyFocus() {
    const reveal = !lowRes && revealInterior({
      hidden,
      kindNames: kinds,
      section: section != null,
      cut: planeSpec != null,
      colorMode,
      enclosed: shellIsEnclosed(),
    });
    const bands = interiorWindow(lowRes, low, high, reveal);
    for (const c of chunks) {
      const lo = Math.max(low, c.first) - c.first;
      const hi = Math.min(high, c.first + c.chunk.indices.length - 1) - c.first;
      const local = bands?.map(([start, end]) => [start - c.first, end - c.first] as const) ?? null;
      showBeads(c.beads, lo, hi, local);
      showLayers(c.travel, c.chunk.travel, showTravel ? lo : 1, showTravel ? hi : 0);
    }
    placePlane();
  }

  function plateSpan() {
    if (!belt) return { x: bedX, y: bedY };
    const depth = model ? Math.max(1, model.max[1] - model.min[1]) : 40;
    return { x: Math.max(10, belt.widthMm), y: beltStripLength(belt, depth).lengthMm };
  }

  function placeBed(span: number, centerX = 0, centerY = 0) {
    const plate = plateSpan();
    const size = Math.max(plate.x, plate.y, span);
    syncBedGrid(bed, plate.x, plate.y, hexToThree(colors.line), hexToThree(colors.bedMinor), centerX, centerY);
    bedPlate.scale.set(plate.x, plate.y, 1);
    bedPlate.position.set(plate.x / 2 - centerX, -0.05, -(plate.y / 2 - centerY));
    bedEdge.geometry.dispose();
    bedEdge.geometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-centerX, 0.08, centerY),
      new THREE.Vector3(plate.x - centerX, 0.08, centerY),
      new THREE.Vector3(plate.x - centerX, 0.08, -(plate.y - centerY)),
      new THREE.Vector3(-centerX, 0.08, -(plate.y - centerY)),
    ]);
    volume.visible = !belt;
    volume.scale.set(plate.x, bedZ, plate.y);
    volume.position.set(plate.x / 2 - centerX, bedZ / 2, -(plate.y / 2 - centerY));
    if (belt) {
      const pose = tiltPose(plate.x, bedZ, belt.angleDeg);
      tilt.visible = true;
      tilt.scale.set(plate.x, pose.slopeMm, 1);
      tilt.rotation.set(pose.rotationX, 0, 0);
      tilt.position.set(pose.x - centerX, pose.y, pose.z + centerY);
      canvas.dataset.belt = "1";
      canvas.dataset.beltPlane = "1";
      canvas.dataset.beltPlaneLean = planeLean(tilt);
    } else {
      canvas.dataset.beltPlaneLean = "";
      tilt.visible = false;
      canvas.dataset.belt = "0";
      canvas.dataset.beltPlane = "0";
    }
    return size;
  }

  /** Iso perspective of the empty bed. A user orbit, a mesh, or a slice keeps its own camera. */
  function frameEmptyPerspective() {
    if (userAimed || model || chunks.length > 0) return;
    const plate = plateSpan();
    placeBed(Math.max(plate.x, plate.y));
    camera.position.set(plate.x * 0.85, bedZ * 0.55, plate.y * 0.95);
    controls.target.set(plate.x / 2, Math.min(30, bedZ * 0.12), -plate.y / 2);
    controls.update();
    requestRender();
  }

  function placePlane() {
    requestRender();
    const bounds = model ? asBounds(model.min, model.max) : null;
    const key = planeSpec && bounds
      ? `${planeSpec.axis}:${planeSpec.at.toFixed(2)}:${bounds.min.map((v) => v.toFixed(2)).join()}:${bounds.max.map((v) => v.toFixed(2)).join()}:${origin.cx.toFixed(2)}:${origin.cy.toFixed(2)}:${bedX}:${bedY}`
      : "";
    if (key === cutKey) return;
    cutKey = key;
    if (cut) {
      cut.removeFromParent();
      disposeTree(cut);
      cut = null;
      cutPicks = [];
    }
    if (!planeSpec || !bounds) return;
    const built = buildCutPlane(planeSpec.axis, planeSpec.at, bounds, previewFrame(origin.cx, origin.cy), bedX, bedY);
    cut = built.group;
    cutPicks = built.picks;
    previewShift.add(cut);
  }

  function pointerNdc(ev: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    fitSection();
    scene.updateMatrixWorld(true);
    raycaster.setFromCamera(pointer, camera);
  }

  function partCenter(): Vec3 | null {
    if (!model) return null;
    return [
      (model.min[0] + model.max[0]) / 2,
      (model.min[1] + model.max[1]) / 2,
      (model.min[2] + model.max[2]) / 2,
    ];
  }

  function reach() {
    return model ? sectionReach(model.min, model.max) : 100;
  }

  function writeClip(x: number, y: number, z: number, constant: number) {
    const shift = previewShift.position;
    const adjusted = constant - (x * shift.x + y * shift.y + z * shift.z);
    clipPlane.set(new THREE.Vector3(x, y, z), adjusted);
    sectionPlane.value.set(x, y, z, adjusted);
  }

  function syncClip() {
    const center = partCenter();
    if (!section || !center) {
      writeClip(0, 1, 0, 1e6);
      return;
    }
    const placed = threeClip(center, section);
    writeClip(placed.normal[0], placed.normal[1], placed.normal[2], placed.constant);
  }

  const park = new THREE.Vector3();

  function fitSection() {
    if (!sectionRig.gizmo.visible) return;
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    const distance = Math.max(8, camera.position.distanceTo(controls.target));
    const radius = gizmoRadiusForPixels(distance, camera.fov, rect.height, GIZMO_SCREEN_PX, camera.zoom);
    sectionRig.rings.scale.setScalar(radius);
    sectionRig.arrow.scale.setScalar(radius * 0.72);
    const [x, y, z] = parkLeftCameraSpace(rect.width, distance, camera.fov, camera.aspect, camera.zoom);
    park.set(x, y, z);
    park.applyMatrix4(camera.matrixWorld);
    sectionRig.gizmo.position.copy(park);
    sectionRig.gizmo.updateMatrixWorld(true);
  }

  function placeSection() {
    const center = partCenter();
    const show = !!section && !!center;
    sectionRig.root.visible = show;
    sectionRig.gizmo.visible = show;
    if (section && center) {
      const foot = anchor(center, section);
      sectionRig.root.position.set(foot[0] - origin.cx, foot[2], -(foot[1] - origin.cy));
      const dir = new THREE.Vector3(section.normal[0], section.normal[2], -section.normal[1]);
      if (dir.lengthSq() < 1e-8) dir.set(0, 1, 0);
      dir.normalize();
      sectionRig.sheet.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      sectionRig.arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      const span = Math.max(24, reach() * 2);
      sectionRig.sheet.scale.set(span, span, 1);
      fitSection();
    }
    syncClip();
    requestRender();
  }

  function emitSection(hud: string) {
    if (!section) return;
    sectionCb?.({
      normal: [section.normal[0], section.normal[1], section.normal[2]],
      offset: section.offset,
    }, hud);
  }

  function sectionPick(): SectionHit | null {
    if (!sectionRig.gizmo.visible) return null;
    const hits = raycaster.intersectObjects(sectionRig.picks, false);
    let ring: Axis | null = null;
    let ringDist = Infinity;
    for (const hit of hits) {
      const kind = hit.object.userData.section as string | undefined;
      // The arrow is drawn over the rings, so where they cross it takes the press.
      if (kind === "arrow") return { kind: "arrow", distance: hit.distance };
      if (kind === "ring" && hit.distance < ringDist) {
        const axis = hit.object.userData.axis as Axis;
        if (axis === "x" || axis === "y" || axis === "z") {
          ring = axis;
          ringDist = hit.distance;
        }
      }
    }
    return ring ? { kind: "ring", axis: ring, distance: ringDist } : null;
  }

  function angleOn(axis: Axis): number | null {
    if (!sectionRig.gizmo.visible) return null;
    const originV = sectionRig.gizmo.getWorldPosition(new THREE.Vector3());
    const dir = sceneAxis(axis);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(dir, originV);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, hit)) return null;
    const v = new THREE.Vector3(hit.x - originV.x, -(hit.z - originV.z), hit.y - originV.y);
    const ax = printAxis(axis);
    const along = v.x * ax.x + v.y * ax.y + v.z * ax.z;
    v.addScaledVector(ax, -along);
    if (v.lengthSq() < 1e-8) return null;
    const u = new THREE.Vector3();
    if (Math.abs(ax.x) < 0.9) u.crossVectors(ax, new THREE.Vector3(1, 0, 0));
    else u.crossVectors(ax, new THREE.Vector3(0, 1, 0));
    u.normalize();
    const w = new THREE.Vector3().crossVectors(ax, u);
    return Math.atan2(v.dot(w), v.dot(u));
  }

  let gizmoHot: SectionHot = null;
  function paintRings(active: SectionHot) {
    if (active === gizmoHot) return;
    gizmoHot = active;
    for (const [axis, mat] of sectionRig.ringMats) {
      mat.color.setHex(active === axis ? hexToThree(colors.gizmoHot) : ringHex(axis));
    }
    sectionRig.arrowMat.color.setHex(hexToThree(active === "arrow" ? colors.gizmoHot : colors.amber));
    requestRender();
  }

  function hotOf(hit: SectionHit | null): SectionHot {
    if (!hit) return null;
    return hit.kind === "arrow" ? "arrow" : hit.axis;
  }

  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || !model) return;
    pointerNdc(ev);
    const sectionHit = sectionPick();
    const regionHit = planeSpec ? raycaster.intersectObjects(cutPicks, false)[0] : undefined;
    const takeSection = !!sectionHit && (!regionHit || sectionHit.distance <= regionHit.distance);
    if (takeSection && section && sectionHit) {
      const base: SectionSpec = { normal: [...section.normal], offset: section.offset };
      if (sectionHit.kind === "arrow") {
        const origin = sectionRig.gizmo.getWorldPosition(new THREE.Vector3());
        const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(sectionRig.arrow.getWorldQuaternion(new THREE.Quaternion())).normalize();
        const start = alongLine(origin, dir, raycaster.ray);
        if (start == null) return;
        sectionDrag = { kind: "arrow", base, origin, dir, start };
      } else {
        sectionDrag = { kind: "ring", axis: sectionHit.axis, last: angleOn(sectionHit.axis) ?? 0, total: 0, applied: 0, base };
      }
      paintRings(hotOf(sectionHit));
      controls.enabled = false;
      canvas.setPointerCapture(ev.pointerId);
      canvas.style.cursor = "grabbing";
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (!planeSpec || !regionHit) return;
    regionDrag = true;
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    canvas.style.cursor = "grabbing";
    ev.preventDefault();
    ev.stopPropagation();
  }, { capture: true });
  canvas.addEventListener("pointermove", (ev) => {
    if (!model) return;
    if (!regionDrag && !sectionDrag) {
      pointerNdc(ev);
      const sectionHit = sectionPick();
      const regionHot = !!planeSpec && raycaster.intersectObjects(cutPicks, false).length > 0;
      canvas.style.cursor = sectionHit || regionHot ? "grab" : restCursor();
      paintRings(hotOf(sectionHit));
      return;
    }
    canvas.style.cursor = "grabbing";
    pointerNdc(ev);
    if (sectionDrag?.kind === "arrow" && section) {
      const at = alongLine(sectionDrag.origin, sectionDrag.dir, raycaster.ray);
      if (at == null) return;
      const travel = snapStep(at - sectionDrag.start, ev.shiftKey, 1);
      const offset = Math.round(clampOffset(sectionDrag.base.offset + travel, reach()) * 10) / 10;
      if (Math.abs(offset - section.offset) < 0.05) return;
      section = { normal: section.normal, offset };
      placeSection();
      emitSection(`Offset ${offset >= 0 ? "+" : ""}${offset.toFixed(1)} mm`);
      return;
    }
    if (sectionDrag?.kind === "ring" && section) {
      const angle = angleOn(sectionDrag.axis);
      if (angle == null) return;
      let step = angle - sectionDrag.last;
      while (step > Math.PI) step -= Math.PI * 2;
      while (step < -Math.PI) step += Math.PI * 2;
      sectionDrag.last = angle;
      sectionDrag.total += step * (180 / Math.PI);
      const target = snapStep(sectionDrag.total, ev.shiftKey, 15);
      if (Math.abs(target - sectionDrag.applied) < 0.04) return;
      sectionDrag.applied = target;
      const axis = printAxis(sectionDrag.axis);
      const next = aimSection(sectionDrag.base, [axis.x, axis.y, axis.z], target * Math.PI / 180);
      section = { normal: next.normal, offset: clampOffset(next.offset, reach()) };
      placeSection();
      const sign = target >= 0 ? "+" : "";
      emitSection(`${sectionDrag.axis.toUpperCase()} ${sign}${target.toFixed(0)}°`);
      const rebased = angleOn(sectionDrag.axis);
      if (rebased != null) sectionDrag.last = rebased;
      return;
    }
    if (!planeSpec || !regionDrag) return;
    const bounds = asBounds(model.min, model.max);
    const pivot: [number, number, number] = [
      planeSpec.axis === "x" ? planeSpec.at : (bounds.min[0] + bounds.max[0]) / 2,
      planeSpec.axis === "y" ? planeSpec.at : (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2,
    ];
    const ray = raycaster.ray.clone();
    ray.origin.sub(previewShift.position);
    const raw = splitDragAt(ray, planeSpec.axis, pivot, previewFrame(origin.cx, origin.cy), camera.position);
    if (raw == null) return;
    const at = roundSplit(clampSplit(raw, bounds, planeSpec.axis));
    if (Math.abs(at - planeSpec.at) < 0.05) return;
    planeSpec = { ...planeSpec, at };
    placePlane();
    planeCb?.(at);
  });
  const endDrag = () => {
    const spun = sectionDrag;
    regionDrag = false;
    sectionDrag = null;
    controls.enabled = true;
    canvas.style.cursor = restCursor();
    paintRings(null);
    if (spun) emitSection("");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", (ev) => {
    if (!regionDrag && !sectionDrag) canvas.style.cursor = restCursor();
    emitPick("leave", ev);
  });

  function restCursor() {
    return picking ? "crosshair" : "";
  }
  function emitPick(kind: PickEvent["kind"], ev: PointerEvent) {
    if (!picking || !pickCb || !model) return;
    pointerNdc(ev);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    const rect = canvas.getBoundingClientRect();
    const viewMm = 2 * camera.position.distanceTo(controls.target) * Math.tan((camera.fov * Math.PI) / 360);
    const [px, py, pz] = replyFrameRay(
      [o.x + origin.cx, origin.cy - o.z, o.y],
      [previewShift.position.x + support.root.position.x, -(previewShift.position.z + support.root.position.z)],
    );
    pickCb({
      kind,
      ray: { origin: [px, py, pz], dir: [d.x, -d.z, d.y] },
      shiftKey: ev.shiftKey,
      pixelMm: viewMm / Math.max(1, rect.height) / camera.zoom,
    });
  }
  // The section and region handlers run first, in the capture phase; a press they took never picks.
  canvas.addEventListener("pointerdown", (ev) => {
    press = ev.button === 0 && picking && !regionDrag && !sectionDrag ? { x: ev.clientX, y: ev.clientY } : null;
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (ev.buttons === 0 && !regionDrag && !sectionDrag) emitPick("move", ev);
  });
  canvas.addEventListener("pointerup", (ev) => {
    const at = press;
    press = null;
    if (at && Math.hypot(ev.clientX - at.x, ev.clientY - at.y) < 5) emitPick("click", ev);
  });

  function applyHidden() {
    fillHiddenKindMask(pathUniforms.hiddenKinds.value, kinds, hidden);
  }

  function dropChunks(drop: Iterable<ChunkMeshes>) {
    for (const c of drop) {
      for (const mesh of [...c.beads.solid, ...c.beads.line, ...c.travel.meshes]) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
    }
  }

  /** The group object `o`'s chunks draw under, made on first use. */
  function objectGroup(o: number) {
    while (objectGroups.length <= o) {
      const group = new THREE.Group();
      root.add(group);
      objectGroups.push(group);
    }
    return objectGroups[o];
  }

  async function captureThumbnail(): Promise<Uint8Array | null> {
    const rect = canvas.getBoundingClientRect();
    const aspect = rect.width > 1 && rect.height > 1 ? rect.width / rect.height : 1;
    const width = aspect >= 1 ? THUMB_MAX_EDGE : Math.max(1, Math.round(THUMB_MAX_EDGE * aspect));
    const height = aspect >= 1 ? Math.max(1, Math.round(THUMB_MAX_EDGE / aspect)) : THUMB_MAX_EDGE;
    const target = new THREE.WebGLRenderTarget(width, height, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: true });
    const previous = renderer.getRenderTarget();
    const clear = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const aspectBefore = camera.aspect;
    try {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);
      const pixels = new Uint8Array(width * height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      const flipped = new Uint8Array(pixels.length);
      const stride = width * 4;
      for (let y = 0; y < height; y += 1) flipped.set(pixels.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
      if (rgbaIsBlank(flipped)) return null;
      let png = await encodeRgbaPng(flipped, width, height);
      if (png && png.byteLength > THUMB_MAX_BYTES) {
        const smaller = downscaleRgba(flipped, width, height, 256);
        png = await encodeRgbaPng(smaller.rgba, smaller.width, smaller.height);
      }
      return png && png.byteLength <= THUMB_MAX_BYTES ? png : null;
    } catch {
      return null;
    } finally {
      camera.aspect = aspectBefore;
      camera.updateProjectionMatrix();
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clear, clearAlpha);
      target.dispose();
    }
  }

  return {
    resize,
    captureThumbnail,
    setBed(x, y, z) {
      bedX = x;
      bedY = y;
      bedZ = z;
      if (belt || model || chunks.length > 0) placeBed(Math.max(plateSpan().x, plateSpan().y), bed.userData.cx ?? 0, bed.userData.cy ?? 0);
      frameEmptyPerspective();
    },
    setBelt(next) {
      belt = next;
      const up = layerUp(next ? next.angleDeg : null);
      pathUniforms.layerUp.value.set(...up);
      canvas.dataset.layerUp = up.map((v) => v.toFixed(4)).join(",");
      const plate = plateSpan();
      placeBed(Math.max(plate.x, plate.y), bed.userData.cx ?? 0, bed.userData.cy ?? 0);
      frameEmptyPerspective();
    },
    setBuffers(buffers) {
      requestRender();
      // A chunk object the last buffers also held keeps its meshes and GPU buffers.
      const shown = new Map(chunks.map((c) => [c.chunk, c]));
      chunks = [];
      if (!buffers || buffers.chunks.length === 0) {
        dropChunks(shown.values());
        return;
      }
      origin = { cx: buffers.centerX, cy: buffers.centerY };
      kinds = buffers.kinds;
      const palette = pathUniforms.palette.value;
      kinds.forEach((kind, i) => palette.set(linearRgb(featureColor(kind)), i * 3));
      applyHidden();
      // The renderer culls by each geometry's bounding sphere and cannot compute
      // one for instanced points. A sphere around the print's bounds holds every path.
      const sphere = new THREE.Sphere(new THREE.Vector3(0, buffers.midZ, 0), buffers.span + 10);
      // `first` counts layers within one object: every object's chunks span the whole preview.
      let first = 0;
      let object = -1;
      for (const chunk of buffers.chunks) {
        if (chunk.object !== object) {
          object = chunk.object;
          first = 0;
        }
        let meshes = shown.get(chunk);
        shown.delete(chunk);
        if (!meshes) {
          meshes = chunkMeshes(chunk, sphere, travelMat);
          const group = objectGroup(chunk.object);
          meshes.beads.group = group;
          for (const mesh of meshes.travel.meshes) group.add(mesh);
        }
        meshes.first = first;
        chunks.push(meshes);
        first += chunk.indices.length;
      }
      dropChunks(shown.values());
      pathUniforms.centre.value.set(origin.cx, origin.cy);
      for (const meshes of chunks) markStudied(meshes, stressStudied);
      const size = placeBed(buffers.span, buffers.centerX, buffers.centerY);
      if (buffers.frame !== framed) {
        framed = buffers.frame;
        camera.position.set(size * 0.9, buffers.midZ + size * 0.45, size * 0.9);
        controls.target.set(0, buffers.midZ, 0);
        controls.update();
        homePos.copy(camera.position);
        homeTarget.copy(controls.target);
        haveHome = true;
      }
      updateBeadLods();
      applyFocus();
      placeSection();
    },
    setShowTravel(show) {
      showTravel = show;
      applyFocus();
    },
    setHidden(next) {
      hidden = new Set(next);
      applyHidden();
      applyFocus();
      requestRender();
    },
    setColorMode(mode) {
      pathUniforms.mode.value = mode === "weight" ? 1 : mode === "speed" ? 2 : mode === "stress" ? 3 : mode === "safety" ? 4 : 0;
      colorMode = mode;
      applyFocus();
      requestRender();
    },
    setStressField(cells, studied) {
      stressStudied = cells ? studied : null;
      loadStressField(pathUniforms, cells);
      for (const meshes of chunks) markStudied(meshes, stressStudied);
      requestRender();
    },
    setRange(nextLow, nextHigh) {
      low = nextLow;
      high = nextHigh;
      applyFocus();
    },
    setPlane(spec) {
      planeSpec = spec;
      applyFocus();
    },
    onPlane(cb) {
      planeCb = cb;
    },
    setBedOpacity(opacity) {
      applyPlateOpacity(bedPlateMat, bedPlate, opacity);
      requestRender();
    },
    setSection(spec) {
      if (sectionDrag) return;
      const next = spec ? { normal: normalize(spec.normal), offset: clampOffset(spec.offset, reach()) } : null;
      if (sameSection(section, next)) return;
      section = next;
      applyFocus();
      placeSection();
    },
    onSection(cb) {
      sectionCb = cb;
    },
    setTheme() {
      requestRender();
      colors = themeColors();
      renderer.setClearColor(hexToThree(colors.stage), 1);
      cutKey = "";
      placePlane();
      cursorMat.color.setHex(hexToThree(colors.amber));
      sectionRig.arrowMat.color.setHex(hexToThree(colors.amber));
      bedPlateMat.color.setHex(hexToThree(colors.bed));
      ghostMat.color.setHex(hexToThree(colors.mesh));
      (sectionRig.sheet.material as THREE.MeshBasicMaterial).color.setHex(hexToThree(colors.sheet));
      const sheetEdge = sectionRig.sheet.children[0] as THREE.LineLoop;
      (sheetEdge.material as THREE.LineBasicMaterial).color.setHex(hexToThree(colors.sheet));
      for (const [axis, mat] of sectionRig.ringMats) {
        mat.color.setHex(hexToThree(axis === "x" ? colors.axisX : axis === "y" ? colors.axisY : colors.axisZ));
      }
      (bedEdge.material as THREE.LineBasicMaterial).color.setHex(hexToThree(colors.teal));
      (playLine.material as THREE.LineBasicMaterial).color.setHex(hexToThree(colors.amber));
      (volume.material as THREE.LineBasicMaterial).color.setHex(hexToThree(colors.teal));
      tiltMat.color.setHex(hexToThree(colors.amber));
      (tiltEdge.material as THREE.LineBasicMaterial).color.setHex(hexToThree(colors.amber));
      support.recolor(colors);
      bed.userData.gridKey = "";
      placeBed(Math.max(plateSpan().x, plateSpan().y), bed.userData.cx ?? 0, bed.userData.cy ?? 0);
    },
    setBedOffset(x, y) {
      const ox = Number.isFinite(x) ? x : 0;
      const oy = Number.isFinite(y) ? y : 0;
      if (Math.abs(ox - bedOff[0]) < 1e-4 && Math.abs(oy - bedOff[1]) < 1e-4) return;
      bedOff = [ox, oy];
      previewShift.position.set(ox, 0, -oy);
      canvas.dataset.bedOffset = `${ox.toFixed(3)},${oy.toFixed(3)}`;
      syncClip();
      requestRender();
    },
    setObjectOffsets(offsets, supportObject) {
      const key = `${offsets.map((o) => `${o[0].toFixed(4)},${o[1].toFixed(4)}`).join(";")}|${supportObject}`;
      if (key === objectsKey) return;
      objectsKey = key;
      offsets.forEach(([x, y], o) => objectGroup(o).position.set(...sceneShift([x, y])));
      const [sx, sy] = offsets[supportObject] ?? [0, 0];
      support.root.position.set(...sceneShift([sx, sy]));
      canvas.dataset.objectOffsets = offsets.map((o) => `${o[0].toFixed(3)},${o[1].toFixed(3)}`).join(";");
      requestRender();
    },
    setPlayhead(seg) {
      requestRender();
      if (!seg || !model) {
        cursor.visible = false;
        playLine.visible = false;
        return;
      }
      cursor.visible = true;
      playLine.visible = true;
      const head = scenePoint(seg.x1, seg.y1, seg.z1, origin.cx, origin.cy);
      const tail = scenePoint(seg.x0, seg.y0, seg.z0, origin.cx, origin.cy);
      cursor.position.set(head[0], head[1], head[2]);
      const pos = playGeo.getAttribute("position") as THREE.BufferAttribute;
      pos.setXYZ(0, tail[0], tail[1], tail[2]);
      pos.setXYZ(1, head[0], head[1], head[2]);
      pos.needsUpdate = true;
    },
    setSupportOverlay(next) {
      if (support.set(next, origin)) requestRender();
    },
    setMeasureBox(box) {
      if (sameBox(box, measureBox)) return;
      measureBox = box;
      requestRender();
    },
    onPick(cb) {
      pickCb = cb;
    },
    setPicking(on) {
      picking = on;
      if (!on) press = null;
      if (!regionDrag && !sectionDrag) canvas.style.cursor = restCursor();
    },
    setGhost(part) {
      const canonical = part && part.canonical.length >= 9 ? part.canonical : null;
      const a = canonical && part ? poseAffine(part.pose) : null;
      const sig = a ? `${a.join()}:${origin.cx}:${origin.cy}` : "";
      if (sig === ghostSig && canonical === ghostSource) return;
      ghostSig = sig;
      requestRender();
      if (canonical !== ghostSource) {
        ghostSource = canonical;
        if (ghost) {
          scene.remove(ghost);
          ghost.geometry.dispose();
          ghost = null;
        }
        if (canonical) {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.BufferAttribute(canonical, 3));
          ghost = new THREE.Mesh(geometry, ghostMat);
          ghost.matrixAutoUpdate = false;
          scene.add(ghost);
        }
      }
      if (ghost && a) {
        // Print X, Y, Z is scene X, -Z, Y, centered on the model like the toolpaths.
        ghost.matrix.set(a[0], a[1], a[2], a[3] - origin.cx, a[8], a[9], a[10], a[11], -a[4], -a[5], -a[6], origin.cy - a[7], 0, 0, 0, 1);
        ghost.matrixWorldNeedsUpdate = true;
      }
    },
    setModel(min, max) {
      const next = { min: [...min], max: [...max] };
      const same = !!model && model.min.every((v, i) => v === next.min[i]) && model.max.every((v, i) => v === next.max[i]);
      model = next;
      origin = meshCenter(min, max);
      if (!same && chunks.length === 0) {
        const span = Math.max(next.max[0] - next.min[0], next.max[1] - next.min[1], next.max[2] - next.min[2], 1);
        const midZ = (next.min[2] + next.max[2]) / 2;
        placeBed(span, origin.cx, origin.cy);
        const dist = Math.max(span, 28) * 2.3;
        camera.position.set(dist * 0.85, midZ + dist * 0.55, dist * 0.95);
        controls.target.set(0, Math.max(midZ, 6), 0);
        controls.update();
      }
      placePlane();
      placeSection();
    },
  };
}

function asBounds(min: number[], max: number[]): AxisBounds {
  return {
    min: [min[0], min[1], min[2]],
    max: [max[0], max[1], max[2]],
  };
}

/** One chunk's draws. Beads are reordered by kind so a hidden kind is a span the draw skips. */
interface ChunkMeshes {
  chunk: PreviewChunk;
  /** Position of the chunk's first layer in the whole preview. */
  first: number;
  beads: BeadDraw;
  travel: PointDraw;
}

/** Instanced bead draws. One solid mesh per visible span (box and face in one geometry), plus a line mesh. */
interface BeadDraw {
  layouts: KindLayout[];
  xyz: THREE.InstancedInterleavedBuffer;
  style: THREE.InstancedInterleavedBuffer;
  /** Stress and safety factor of the segment starting at each point; −1 has no reading. */
  values: THREE.InstancedInterleavedBuffer;
  /** Box and face together. The face index range is drawn alone in the middle band. */
  solid: THREE.Mesh[];
  /** Same spans, drawn when the beads are under a pixel and a half wide. */
  line: THREE.LineSegments[];
  /** Starts as boxes so the framed view is unchanged until the width says otherwise. */
  lod: BeadLod;
  /** Usual bead width, millimetres. 0 when the chunk has no bead. */
  nominalWidth: number;
  /** Bead bounds centre, in the chunk group's local space. */
  center: THREE.Vector3;
  group: THREE.Object3D | null;
  cull: THREE.Sphere;
}

/** Meshes drawing one point run, one instance per point. */
interface PointDraw {
  meshes: (THREE.Mesh | THREE.LineSegments)[];
  xyz: THREE.InstancedInterleavedBuffer;
  style: THREE.InstancedInterleavedBuffer;
  /** Stress and safety factor of the segment starting at each point; −1 has no reading. */
  values: THREE.InstancedInterleavedBuffer;
  /** Point the instance attributes start at. */
  from: number;
}

/**
 * Corner of the bead box per vertex: x picks the segment end, y the side
 * (times half width), z the bottom (times bead height). Four sides, no caps,
 * wound outward.
 */
const BOX_CORNERS = [0, 1, 0, 0, -1, 0, 1, 1, 0, 1, -1, 0, 0, 1, 1, 0, -1, 1, 1, 1, 1, 1, -1, 1];
const BOX_INDEX = [1, 3, 2, 1, 2, 0, 5, 6, 7, 5, 4, 6, 0, 2, 6, 0, 6, 4, 1, 7, 3, 1, 5, 7];
const FACE_CORNERS = [0, INNER_HALF_SCALE, 0, 0, -INNER_HALF_SCALE, 0, 1, INNER_HALF_SCALE, 0, 1, -INNER_HALF_SCALE, 0];
const FACE_INDEX = [1, 3, 2, 1, 2, 0];
/** Box corners, then the bright face. One geometry, so a span is one draw. */
const BEAD_CORNERS = [...BOX_CORNERS, ...FACE_CORNERS];
const BEAD_SHADE = [...Array<number>(BOX_CORNERS.length / 3).fill(MARGIN_SHADE), ...Array<number>(FACE_CORNERS.length / 3).fill(1)];
const BEAD_INDEX = [...BOX_INDEX, ...FACE_INDEX.map((index) => index + BOX_CORNERS.length / 3)];
const FACE_INDEX_START = BOX_INDEX.length;
const FACE_INDEX_COUNT = FACE_INDEX.length;
const LINE_CORNERS = [0, 0, 0, 1, 0, 0];

function chunkMeshes(chunk: PreviewChunk, sphere: THREE.Sphere, travel: THREE.Material): ChunkMeshes {
  const laid = layoutBeads(chunk.beads);
  const beads: BeadDraw = {
    layouts: laid.layouts,
    xyz: new THREE.InstancedInterleavedBuffer(laid.xyz, 3),
    style: new THREE.InstancedInterleavedBuffer(laid.style, STYLE_WORDS),
    values: new THREE.InstancedInterleavedBuffer(new Float32Array((laid.xyz.length / 3) * 2).fill(-1), 2),
    solid: [],
    line: [],
    lod: "box",
    nominalWidth: laid.nominalWidth,
    center: new THREE.Vector3(laid.center[0], laid.center[1], laid.center[2]),
    group: null,
    cull: sphere,
  };
  const lines = pointDraw(chunk.travel, [new THREE.LineSegments(instanced(LINE_CORNERS, null, sphere), travel)]);
  return { chunk, first: 0, beads, travel: lines };
}

function pointDraw(run: PointRun, meshes: (THREE.Mesh | THREE.LineSegments)[]): PointDraw {
  return {
    meshes,
    xyz: new THREE.InstancedInterleavedBuffer(run.xyz, 3),
    style: new THREE.InstancedInterleavedBuffer(run.style, STYLE_WORDS),
    values: new THREE.InstancedInterleavedBuffer(new Float32Array((run.xyz.length / 3) * 2).fill(-1), 2),
    from: -1,
  };
}

/** Whether each bead segment belongs to the studied object: 1 if it does, −1 if not. */
function markStudied(meshes: ChunkMeshes, studied: ((object: number) => boolean) | null) {
  const values = meshes.beads.values.array as Float32Array;
  values.fill(studied?.(meshes.chunk.object) ? 1 : -1);
  meshes.beads.values.needsUpdate = true;
}

function emptyGrid(): THREE.Data3DTexture {
  const texture = new THREE.Data3DTexture(new Float32Array([-1, -1]), 1, 1, 1);
  texture.format = THREE.RGFormat;
  texture.type = THREE.FloatType;
  texture.needsUpdate = true;
  return texture;
}

function emptyLut(): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Float32Array([-1]), 1, 1, THREE.RedFormat, THREE.FloatType);
  texture.needsUpdate = true;
  return texture;
}

/** Fine Z steps per slab of the thinnest slab, for the slab lookup table. */
const LUT_PER_SLAB = 4;
const LUT_MAX = 8192;

/**
 * The cells as textures the fragment shader reads: stress and safety per
 * `(i, j, slab)`, −1 where there is no cell, and a table from fine Z steps to
 * slab indices, since slabs are whole layers and not evenly spaced.
 */
function loadStressField(uniforms: Record<string, THREE.IUniform>, cells: StressCells | null) {
  const old = [uniforms.stressGrid.value, uniforms.slabLut.value] as THREE.Texture[];
  if (!cells || cells.values.size === 0 || cells.slabs.length === 0) {
    uniforms.stressGrid.value = emptyGrid();
    uniforms.slabLut.value = emptyLut();
    uniforms.gridDims.value.set(1, 1, 1);
    for (const texture of old) texture.dispose();
    return;
  }
  let nx = 1;
  let ny = 1;
  for (const key of cells.values.keys()) {
    const [i, j] = key.split(",").map(Number);
    nx = Math.max(nx, i + 1);
    ny = Math.max(ny, j + 1);
  }
  const nz = cells.slabs.length;
  const grid = new Float32Array(nx * ny * nz * 2).fill(-1);
  for (const [key, [, stress, safety]] of cells.values) {
    const [i, j, k] = key.split(",").map(Number);
    const at = ((k * ny + j) * nx + i) * 2;
    grid[at] = stress;
    grid[at + 1] = safety;
  }
  const texture = new THREE.Data3DTexture(grid, nx, ny, nz);
  texture.format = THREE.RGFormat;
  texture.type = THREE.FloatType;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  const z0 = cells.slabs[0][0];
  const z1 = cells.slabs[nz - 1][1];
  const thinnest = Math.min(...cells.slabs.map(([lo, hi]) => hi - lo));
  const count = Math.min(LUT_MAX, Math.max(1, Math.ceil(((z1 - z0) / Math.max(thinnest, 1e-3)) * LUT_PER_SLAB)));
  const step = (z1 - z0) / count;
  const lut = new Float32Array(count).fill(-1);
  for (let n = 0, k = 0; n < count; n++) {
    const z = z0 + (n + 0.5) * step;
    while (k < nz && z >= cells.slabs[k][1]) k++;
    if (k < nz && z >= cells.slabs[k][0]) lut[n] = k;
  }
  const lutTexture = new THREE.DataTexture(lut, count, 1, THREE.RedFormat, THREE.FloatType);
  lutTexture.needsUpdate = true;
  uniforms.stressGrid.value = texture;
  uniforms.slabLut.value = lutTexture;
  const m = cells.partToSlice;
  uniforms.partToSlice.value.set(
    m[0][0], m[0][1], m[0][2], m[0][3],
    m[1][0], m[1][1], m[1][2], m[1][3],
    m[2][0], m[2][1], m[2][2], m[2][3],
    0, 0, 0, 1,
  );
  uniforms.gridOrigin.value.set(cells.origin[0], cells.origin[1]);
  uniforms.gridH.value = cells.h;
  uniforms.gridDims.value.set(nx, ny, nz);
  uniforms.lutZ.value.set(z0, step, count);
  uniforms.valuePeak.value = cells.peakMpa > 0 ? cells.peakMpa : 1;
  for (const texture of old) texture.dispose();
}

function beadGeometry(sphere: THREE.Sphere) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("corner", new THREE.Float32BufferAttribute(BEAD_CORNERS, 3));
  geometry.setAttribute("vertShade", new THREE.Float32BufferAttribute(BEAD_SHADE, 1));
  geometry.setIndex(BEAD_INDEX);
  geometry.boundingSphere = sphere.clone();
  geometry.instanceCount = 0;
  return geometry;
}

function instanced(corners: number[], index: number[] | null, sphere: THREE.Sphere) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute("corner", new THREE.Float32BufferAttribute(corners, 3));
  if (index) geometry.setIndex(index);
  else geometry.setDrawRange(0, corners.length / 3);
  geometry.boundingSphere = sphere.clone();
  geometry.instanceCount = 0;
  return geometry;
}

/**
 * Draws layers `lo..hi` of the chunk, none when `lo > hi`. Instance `i` is the
 * segment from point `i` to point `i + 1`, so the attributes start at the
 * layers' first point. A layer's last point ends a path: no instance for it.
 */
function showLayers(draw: PointDraw, run: PointRun, lo: number, hi: number) {
  const count = lo <= hi ? run.at[hi + 1] - run.at[lo] - 1 : 0;
  for (const mesh of draw.meshes) {
    mesh.visible = count > 0;
    (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = Math.max(0, count);
  }
  const from = run.at[lo];
  if (count <= 0 || from === draw.from) return;
  draw.from = from;
  for (const mesh of draw.meshes) {
    const geometry = mesh.geometry;
    geometry.setAttribute("segA", new THREE.InterleavedBufferAttribute(draw.xyz, 3, from * 3));
    geometry.setAttribute("segB", new THREE.InterleavedBufferAttribute(draw.xyz, 3, (from + 1) * 3));
    geometry.setAttribute("segStyle", new THREE.InterleavedBufferAttribute(draw.style, STYLE_WORDS, from * STYLE_WORDS));
    geometry.setAttribute("segValue", new THREE.InterleavedBufferAttribute(draw.values, 2, from * 2));
  }
}

/** The legend's sRGB hex as the linear triple the shader works in, so both show the same color. */
const linearRgb = (hex: string) => new THREE.Color(hex).toArray() as [number, number, number];
const rgb = (hex: string) => `vec3(${linearRgb(hex).map((v) => v.toFixed(4)).join(", ")})`;
/** GLSL for `ramp` at `t` (an expression from 0 to 1), the same stops `rampColor` walks. */
const rampGlsl = (ramp: Ramp, t: string) =>
  `mix(mix(${rgb(ramp[0])}, ${rgb(ramp[1])}, clamp((${t}) * 2.0, 0.0, 1.0)), ${rgb(ramp[2])}, clamp((${t}) * 2.0 - 1.0, 0.0, 1.0))`;
const [SPEED_LO, SPEED_HI] = SPEED_RANGE_MM_S;
const [SAFETY_LO, SAFETY_HI] = SAFETY_RANGE;

/**
 * Light on the beads, fixed to the camera so orbiting does not relight them: a key from the upper left,
 * a weak fill from the right, some ambient. A crown facing the key reads about 1, a flank in shadow
 * about half of that.
 */
const AMBIENT = 0.3;
const KEY = 0.88;
const FILL = 0.15;
const KEY_DIR = "normalize(vec3(-0.45, 0.62, 0.64))";
const FILL_DIR = "normalize(vec3(0.7, 0.2, 0.5))";
/** The flank's lower edge leans down (its normal's up part is 1 - this), so the seam between layers shades dark. */
const FLANK_SAG = 2;
/** Crown normal tilt per unit of bead half width. */
const CROWN_TILT = 0.9;
/** Share odd layers lose, so neighbouring layers show a line between them. */
const LAYER_ALTERNATION = 0.12;

/**
 * Expands one segment per instance: from `segA` to `segB`, sideways by the
 * half width in the layer plane and down `layerUp` by the bead height in
 * `segStyle`, as `beadCorners` does. A belt's layers lean, so a bead hangs
 * along the tilted normal and meets the layer under it. Colored by its kind
 * slot, blend weight, and speed. Hidden kinds and path ends collapse off-screen.
 * Fragments on the negative side of `sectionPlane` (scene space, xyz = normal,
 * w = constant) are dropped.
 */
const PATH_VERTEX = `
attribute vec3 corner;
attribute float vertShade;
attribute vec3 segA;
attribute vec3 segB;
attribute vec4 segStyle;
attribute vec2 segValue;
uniform vec3 palette[${MAX_KINDS}];
uniform float hiddenKinds[${MAX_KINDS}];
uniform int mode;
uniform float shade;
uniform vec4 sectionPlane;
uniform vec2 centre;
uniform vec3 layerUp;
uniform vec2 viewport;
varying vec3 vColor;
varying float vSectionDist;
varying vec3 vPart;
varying float vLit;
varying float vStudied;
vec3 windowAt(vec3 c) {
  vec3 run = segB - segA;
  vec3 along = run - layerUp * dot(run, layerUp);
  float len = length(along);
  vec3 side = len > 0.0 ? cross(layerUp, along / len) : vec3(0.0);
  vec3 point = mix(segA, segB, c.x) + side * (segStyle.z * 0.001 * c.y) - layerUp * (segStyle.w * 0.001 * c.z);
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(point, 1.0);
  vec3 ndc = clip.xyz / clip.w;
  vec2 xy = vec2((ndc.x * 0.5 + 0.5) * viewport.x, (ndc.y * 0.5 + 0.5) * viewport.y);
  return vec3(xy, ndc.z * 0.5 + 0.5);
}
float depthSlope(vec3 a, vec3 b, vec3 c) {
  vec3 p0 = windowAt(a);
  vec3 p1 = windowAt(b);
  vec3 p2 = windowAt(c);
  vec2 e1 = p1.xy - p0.xy;
  vec2 e2 = p2.xy - p0.xy;
  float det = e1.x * e2.y - e2.x * e1.y;
  if (abs(det) < 1e-4) return 0.0;
  float dzdx = (e2.y * (p1.z - p0.z) - e1.y * (p2.z - p0.z)) / det;
  float dzdy = (e1.x * (p2.z - p0.z) - e2.x * (p1.z - p0.z)) / det;
  return max(abs(dzdx), abs(dzdy));
}
void main() {
  float slot = floor(segStyle.x / ${KIND_SHIFT.toFixed(1)});
  int kind = int(slot);
  if (segStyle.w < 0.5 || hiddenKinds[kind] > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 run = segB - segA;
  vec3 along = run - layerUp * dot(run, layerUp);
  float len = length(along);
  vec3 side = len > 0.0 ? cross(layerUp, along / len) : vec3(0.0);
  vec3 point = mix(segA, segB, corner.x);
  point += side * (segStyle.z * 0.001 * corner.y);
  point -= layerUp * (segStyle.w * 0.001 * corner.z);
  vec4 mvPosition = modelViewMatrix * vec4(point, 1.0);
  vec4 worldPos = modelMatrix * vec4(point, 1.0);
  vSectionDist = dot(worldPos.xyz, sectionPlane.xyz) + sectionPlane.w;
  float weight = (segStyle.x - slot * ${KIND_SHIFT.toFixed(1)}) / ${WEIGHT_STEPS.toFixed(1)};
  float odd = step(${ODD_LAYER_BIT.toFixed(1)}, segStyle.y);
  float speed = (segStyle.y - odd * ${ODD_LAYER_BIT.toFixed(1)}) * 0.1;
  vec3 color = palette[kind];
  if (mode == 1) color = ${rampGlsl(WEIGHT_RAMP, "weight")};
  if (mode == 2) color = ${rampGlsl(SPEED_RAMP, `clamp((speed - ${SPEED_LO.toFixed(1)}) / ${(SPEED_HI - SPEED_LO).toFixed(1)}, 0.0, 1.0)`)};
  // Stress and safety are looked up per fragment; scene [x − cx, z, −(y − cy)] is part (x, y, z).
  vPart = vec3(point.x + centre.x, centre.y - point.z, point.y);
  vStudied = segValue.x;
  // A bead is a rounded roll: the crown (corner z 0) tilts outward toward its edge, the flank (z 1) faces sideways.
  vec3 outward = side * sign(corner.y);
  float tilt = mix(abs(corner.y) * ${CROWN_TILT.toFixed(2)}, 1.0, corner.z);
  vec3 normal = normalize(layerUp * (1.0 - corner.z * ${FLANK_SAG.toFixed(2)}) + outward * tilt);
  vec3 view = normalize(normalMatrix * normal);
  float lit = ${AMBIENT.toFixed(2)} + ${KEY.toFixed(2)} * max(dot(view, ${KEY_DIR}), 0.0) + ${FILL.toFixed(2)} * max(dot(view, ${FILL_DIR}), 0.0);
  float beadShade = vertShade > 0.0 ? vertShade : shade;
  vLit = beadShade * lit * (1.0 - ${LAYER_ALTERNATION.toFixed(2)} * odd);
  vColor = color * vLit;
  gl_Position = projectionMatrix * mvPosition;
  // The bright face used to be a second mesh with polygonOffset(-2, -2). The same
  // window-depth pull, from this face triangle, is added at every face vertex.
  // Box vertices are not moved, so the wide picture stays the box-and-face one.
  if (vertShade > 0.9) {
    float slope = depthSlope(vec3(0.0, ${(-INNER_HALF_SCALE).toFixed(2)}, 0.0), vec3(1.0, ${(-INNER_HALF_SCALE).toFixed(2)}, 0.0), vec3(1.0, ${INNER_HALF_SCALE.toFixed(2)}, 0.0));
    float windowBias = -2.0 * slope - 2.0 / 16777216.0;
    gl_Position.z += windowBias * 2.0 * gl_Position.w;
  }
}`;

const PATH_FRAGMENT = `
uniform float alpha;
uniform int mode;
uniform float valuePeak;
uniform highp sampler3D stressGrid;
uniform sampler2D slabLut;
uniform mat4 partToSlice;
uniform vec2 gridOrigin;
uniform float gridH;
uniform vec3 gridDims;
uniform vec3 lutZ;
varying vec3 vColor;
varying float vSectionDist;
varying vec3 vPart;
varying float vLit;
varying float vStudied;
/** The cell under a part-frame point: stress and safety, or −1 outside the solved part. */
vec2 stressAt(vec3 part) {
  vec3 s = (partToSlice * vec4(part, 1.0)).xyz;
  float i = floor((s.x - gridOrigin.x) / gridH);
  float j = floor((s.y - gridOrigin.y) / gridH);
  float n = floor((s.z - lutZ.x) / lutZ.y);
  if (i < 0.0 || j < 0.0 || n < 0.0 || i >= gridDims.x || j >= gridDims.y || n >= lutZ.z) return vec2(-1.0);
  float k = texelFetch(slabLut, ivec2(int(n), 0), 0).r;
  if (k < 0.0) return vec2(-1.0);
  return texelFetch(stressGrid, ivec3(int(i), int(j), int(k)), 0).rg;
}
void main() {
  if (vSectionDist < -0.0001) discard;
  vec3 color = vColor;
  if (mode >= 3) {
    vec2 cell = vStudied > 0.0 ? stressAt(vPart) : vec2(-1.0);
    vec3 base = ${rgb(OTHER_COLOR)};
    if (mode == 3 && cell.x >= 0.0) base = ${rampGlsl(STRESS_RAMP, "clamp(cell.x / valuePeak, 0.0, 1.0)")};
    if (mode == 4 && cell.y >= 0.0) base = ${rampGlsl(SAFETY_RAMP, `clamp((cell.y - ${SAFETY_LO.toFixed(1)}) / ${(SAFETY_HI - SAFETY_LO).toFixed(1)}, 0.0, 1.0)`)};
    color = base * vLit;
  }
  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}`;

/** Same discard for the solid ghost, which is a built-in material. */
function attachSectionClip(material: THREE.Material, plane: { value: THREE.Vector4 }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.sectionPlane = plane;
    shader.vertexShader = `uniform vec4 sectionPlane;\nvarying float vSectionDist;\n${shader.vertexShader.replace(
      "#include <project_vertex>",
      "#include <project_vertex>\n\tvSectionDist = dot((modelMatrix * vec4(position, 1.0)).xyz, sectionPlane.xyz) + sectionPlane.w;",
    )}`;
    shader.fragmentShader = `uniform vec4 sectionPlane;\nvarying float vSectionDist;\n${shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      "if (vSectionDist < -0.0001) discard;\n\t#include <opaque_fragment>",
    )}`;
  };
}

function pathMaterial(
  shared: Record<string, THREE.IUniform>,
  shade: number,
  alpha: number,
  params: THREE.ShaderMaterialParameters,
) {
  const material = new THREE.ShaderMaterial({
    ...params,
    uniforms: { ...shared, shade: { value: shade }, alpha: { value: alpha } },
    vertexShader: PATH_VERTEX,
    fragmentShader: PATH_FRAGMENT,
  });
  // A mesh without vertShade (travel, lines) keeps the uniform shade. 0 is that signal.
  (material.defaultAttributeValues as { vertShade?: number[] }).vertShade = [0];
  return material;
}

type Axis = "x" | "y" | "z";
type SectionHit = { kind: "ring"; axis: Axis; distance: number } | { kind: "arrow"; distance: number };
type SectionDrag =
  | { kind: "ring"; axis: Axis; last: number; total: number; applied: number; base: SectionSpec }
  | { kind: "arrow"; base: SectionSpec; origin: THREE.Vector3; dir: THREE.Vector3; start: number }
  | null;
type SectionHot = Axis | "arrow" | null;

/** Scene millimetres along the line `origin + t·dir` to where the ray passes closest; null when the ray runs along it. */
function alongLine(origin: THREE.Vector3, dir: THREE.Vector3, ray: THREE.Ray): number | null {
  const w = origin.clone().sub(ray.origin);
  const b = dir.dot(ray.direction);
  const denom = 1 - b * b;
  if (denom < 1e-6) return null;
  return (b * ray.direction.dot(w) - dir.dot(w)) / denom;
}

function ringHex(axis: Axis): number {
  const colors = themeColors();
  const hex = axis === "x" ? colors.axisX : axis === "y" ? colors.axisY : colors.axisZ;
  return hexToThree(hex);
}

function sameSection(a: SectionSpec | null, b: SectionSpec | null) {
  if (!a || !b) return a === b;
  return Math.abs(a.offset - b.offset) < 1e-4
    && Math.abs(a.normal[0] - b.normal[0]) < 1e-4
    && Math.abs(a.normal[1] - b.normal[1]) < 1e-4
    && Math.abs(a.normal[2] - b.normal[2]) < 1e-4;
}

function applyPlateOpacity(mat: THREE.MeshBasicMaterial, mesh: THREE.Object3D, opacity: number) {
  const o = Math.min(1, Math.max(0, opacity));
  const solid = o >= 0.999;
  const transparent = !solid;
  if (mat.transparent !== transparent || mat.depthWrite !== solid) {
    mat.transparent = transparent;
    mat.depthWrite = solid;
    mat.needsUpdate = true;
  }
  mat.opacity = o;
  mesh.visible = o > 0.004;
}

function sceneAxis(axis: Axis) {
  if (axis === "x") return new THREE.Vector3(1, 0, 0);
  if (axis === "y") return new THREE.Vector3(0, 0, -1);
  return new THREE.Vector3(0, 1, 0);
}

function printAxis(axis: Axis) {
  if (axis === "x") return new THREE.Vector3(1, 0, 0);
  if (axis === "y") return new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3(0, 0, 1);
}

function orientRing(mesh: THREE.Mesh, axis: Axis) {
  if (axis === "x") mesh.rotation.y = Math.PI / 2;
  else if (axis === "z") mesh.rotation.x = Math.PI / 2;
}

function buildSectionRig() {
  const root = new THREE.Group();
  root.visible = false;
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: hexToThree(themeColors().sheet), transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }),
  );
  sheet.renderOrder = 3;
  sheet.raycast = () => undefined;
  const border = new THREE.LineLoop(
    new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ], 3)),
    new THREE.LineBasicMaterial({ color: hexToThree(themeColors().sheet), transparent: true, opacity: 0.95, depthTest: false }),
  );
  border.renderOrder = 4;
  border.raycast = () => undefined;
  sheet.add(border);
  const arrowMat = new THREE.MeshBasicMaterial({ color: hexToThree(themeColors().amber), depthTest: false, toneMapped: false });
  const arrow = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.55, 10), arrowMat);
  shaft.position.y = 0.38;
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.28, 12), arrowMat);
  head.position.y = 0.76;
  for (const part of [shaft, head]) {
    part.renderOrder = 6;
    part.frustumCulled = false;
    part.raycast = () => undefined;
    arrow.add(part);
  }
  arrow.renderOrder = 6;
  const arrowPick = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14, 0.14, 0.86, 8),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
  );
  arrowPick.position.y = 0.5;
  arrowPick.frustumCulled = false;
  arrowPick.userData.section = "arrow";
  arrow.add(arrowPick);
  const gizmo = new THREE.Group();
  gizmo.visible = false;
  const rings = new THREE.Group();
  const ringMats = new Map<Axis, THREE.MeshBasicMaterial>();
  const picks: THREE.Object3D[] = [arrowPick];
  const ringGeo = new THREE.TorusGeometry(1, 0.046, 10, 64);
  const pickGeo = new THREE.TorusGeometry(1, 0.11, 8, 24);
  for (const axis of ["x", "y", "z"] as const) {
    const mat = new THREE.MeshBasicMaterial({ color: ringHex(axis), depthTest: false, transparent: true, opacity: 0.95, toneMapped: false });
    const show = new THREE.Mesh(ringGeo, mat);
    const pick = new THREE.Mesh(pickGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    orientRing(show, axis);
    orientRing(pick, axis);
    show.renderOrder = 6;
    show.frustumCulled = false;
    show.raycast = () => undefined;
    pick.frustumCulled = false;
    pick.userData.section = "ring";
    pick.userData.axis = axis;
    rings.add(show, pick);
    picks.push(pick);
    ringMats.set(axis, mat);
  }
  root.add(sheet);
  gizmo.add(arrow, rings);
  return { root, gizmo, sheet, arrow, arrowMat, rings, ringMats, picks };
}

/** How far the highlight sits outside a limb's mean radius, so it wraps the printed ribbon. */
const WRAP_MM = 0.12;

/**
 * Support-edit highlights: hovered and selected limbs as capsules, each drawn twice
 * (an x-ray pass that ignores depth, then a solid pass), and coverage gaps as outlines and fills.
 * Every material clips to the section and to the visible layer slab.
 */
function buildSupportOverlay(sectionClip: THREE.Plane, initial: ThemeColors) {
  const root = new THREE.Group();
  const slabLow = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6);
  const slabHigh = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  const clippingPlanes = [sectionClip, slabLow, slabHigh];
  const stick = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true);
  const ball = new THREE.SphereGeometry(1, 14, 10);
  const passes = (hex: string) => [
    new THREE.MeshBasicMaterial({ color: hexToThree(hex), transparent: true, opacity: 0.28, depthTest: false, depthWrite: false, clippingPlanes }),
    new THREE.MeshBasicMaterial({ color: hexToThree(hex), transparent: true, opacity: 0.9, clippingPlanes }),
  ];
  const hoverMats = passes(initial.gizmoHot);
  const selectMats = passes(initial.amber);
  const gapLine = new THREE.LineBasicMaterial({ color: hexToThree(initial.danger), transparent: true, opacity: 0.95, depthTest: false, clippingPlanes });
  const gapFill = new THREE.MeshBasicMaterial({ color: hexToThree(initial.danger), transparent: true, opacity: 0.22, depthTest: false, depthWrite: false, side: THREE.DoubleSide, clippingPlanes });
  const gapHot = gapFill.clone();
  gapHot.opacity = 0.45;
  const hoverGroup = new THREE.Group();
  const selectGroup = new THREE.Group();
  const gapGroup = new THREE.Group();
  root.add(gapGroup, selectGroup, hoverGroup);
  let built: { hover: Float32Array | null; selected: Float32Array | null; gaps: readonly CoverageGap[] | null; hot: string; at: string } = {
    hover: null,
    selected: null,
    gaps: null,
    hot: "",
    at: "",
  };

  function clear(group: THREE.Group) {
    for (const child of [...group.children]) {
      group.remove(child);
      if (child instanceof THREE.InstancedMesh) child.dispose();
      else if (child instanceof THREE.Mesh || child instanceof THREE.LineLoop) child.geometry.dispose();
    }
  }

  function fillCapsules(group: THREE.Group, caps: Float32Array | null, mats: THREE.Material[], cx: number, cy: number) {
    clear(group);
    if (!caps || caps.length === 0) return;
    const n = caps.length / 8;
    const sticks = mats.map((mat) => new THREE.InstancedMesh(stick, mat, n));
    const balls = mats.map((mat) => new THREE.InstancedMesh(ball, mat, n * 2));
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const none = new THREE.Quaternion();
    for (let i = 0; i < n; i++) {
      const c = caps.subarray(i * 8, i * 8 + 8);
      const a = new THREE.Vector3(...scenePoint(c[0], c[1], c[2], cx, cy));
      const b = new THREE.Vector3(...scenePoint(c[4], c[5], c[6], cx, cy));
      const along = b.clone().sub(a);
      const len = along.length();
      if (len > 1e-6) q.setFromUnitVectors(up, along.divideScalar(len));
      else q.identity();
      const r = (c[3] + c[7]) / 2 + WRAP_MM;
      m.compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(r, Math.max(len, 1e-4), r));
      for (const mesh of sticks) mesh.setMatrixAt(i, m);
      const ends: [number, THREE.Vector3, number][] = [[i * 2, a, c[3]], [i * 2 + 1, b, c[7]]];
      for (const [k, at, rk] of ends) {
        const rr = rk + WRAP_MM;
        m.compose(at, none, new THREE.Vector3(rr, rr, rr));
        for (const mesh of balls) mesh.setMatrixAt(k, m);
      }
    }
    [...sticks, ...balls].forEach((mesh, i) => {
      mesh.frustumCulled = false;
      mesh.renderOrder = i % 2 === 0 ? 4 : 5;
      group.add(mesh);
    });
  }

  /** A belt gap lies on its tilted layer: the slice-frame outline is triangulated, and each corner goes to its reply-frame point. */
  function fillTiltedGap(gap: CoverageGap, tilted: TiltedGap, hot: boolean, cx: number, cy: number) {
    const loops = gap.outline
      .map((flat, k) => ({ flat: flat.map(([x, y]) => new THREE.Vector2(x, y)), lab: tilted.outline[k] ?? [] }))
      .filter((loop) => loop.flat.length >= 3 && loop.lab.length === loop.flat.length);
    if (!loops.length) return;
    const at = (p: [number, number, number]) => new THREE.Vector3(...scenePoint(p[0], p[1], p[2], cx, cy));
    for (const loop of loops) {
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(loop.lab.map(at)), gapLine);
      line.renderOrder = 6;
      gapGroup.add(line);
    }
    // A gap is one connected piece, so its largest loop is the outside and the rest are holes.
    const byArea = [...loops].sort((p, r) => Math.abs(THREE.ShapeUtils.area(r.flat)) - Math.abs(THREE.ShapeUtils.area(p.flat)));
    const contour = byArea[0].flat;
    const holes = byArea.slice(1).map((loop) => loop.flat);
    const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
    // Triangulating drops a repeated end point, so each loop's corners are as many as it kept.
    const corners = byArea.flatMap((loop) => loop.lab.slice(0, loop.flat.length));
    const geometry = new THREE.BufferGeometry().setFromPoints(corners.map(at));
    geometry.setIndex(faces.flat());
    const fill = new THREE.Mesh(geometry, hot ? gapHot : gapFill);
    fill.renderOrder = 5;
    gapGroup.add(fill);
  }

  function fillGaps(gaps: readonly CoverageGap[], hot: readonly number[], cx: number, cy: number) {
    clear(gapGroup);
    gaps.forEach((gap, i) => {
      if (gap.tilted) {
        fillTiltedGap(gap, gap.tilted, hot.includes(i), cx, cy);
        return;
      }
      const y = gap.z[1];
      const box: [number, number][] = [[gap.min[0], gap.min[1]], [gap.max[0], gap.min[1]], [gap.max[0], gap.max[1]], [gap.min[0], gap.max[1]]];
      const loops = gap.outline.filter((loop) => loop.length >= 3);
      const shown = loops.length ? loops : [box];
      for (const loop of shown) {
        const line = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(loop.map(([x, py]) => new THREE.Vector3(...scenePoint(x, py, y, cx, cy)))),
          gapLine,
        );
        line.renderOrder = 6;
        gapGroup.add(line);
      }
      const flat = (loop: [number, number][]) => loop.map(([x, py]) => new THREE.Vector2(x - cx, -(py - cy)));
      // A gap is one connected piece, so its largest loop is the outside and the rest are holes.
      const byArea = [...shown].sort((p, r) => Math.abs(THREE.ShapeUtils.area(flat(r))) - Math.abs(THREE.ShapeUtils.area(flat(p))));
      const shape = new THREE.Shape(flat(byArea[0]));
      shape.holes = byArea.slice(1).map((loop) => new THREE.Path(flat(loop)));
      const geometry = new THREE.ShapeGeometry(shape);
      geometry.rotateX(Math.PI / 2);
      geometry.translate(0, y, 0);
      const fill = new THREE.Mesh(geometry, hot.includes(i) ? gapHot : gapFill);
      fill.renderOrder = 5;
      gapGroup.add(fill);
    });
  }

  return {
    root,
    /** True when anything drawn changed. */
    set(next: SupportOverlay | null, origin: { cx: number; cy: number }) {
      const at = `${origin.cx},${origin.cy}`;
      const moved = at !== built.at;
      const hover = next?.hover ?? null;
      const selected = next?.selected ?? null;
      const gaps = next?.gaps ?? [];
      const hot = next?.hotGaps ?? [];
      const hotKey = hot.join();
      if (moved || hover !== built.hover) fillCapsules(hoverGroup, hover, hoverMats, origin.cx, origin.cy);
      if (moved || selected !== built.selected) fillCapsules(selectGroup, selected, selectMats, origin.cx, origin.cy);
      if (moved || gaps !== built.gaps || hotKey !== built.hot) fillGaps(gaps, hot, origin.cx, origin.cy);
      const low = next ? -(next.zLow - 1e-3) : 1e6;
      const high = next ? next.zHigh + 1e-3 : 1e6;
      const changed = moved || hover !== built.hover || selected !== built.selected || gaps !== built.gaps || hotKey !== built.hot
        || low !== slabLow.constant || high !== slabHigh.constant;
      built = { hover, selected, gaps, hot: hotKey, at };
      slabLow.constant = low;
      slabHigh.constant = high;
      return changed;
    },
    recolor(colors: ThemeColors) {
      for (const mat of hoverMats) mat.color.setHex(hexToThree(colors.gizmoHot));
      for (const mat of selectMats) mat.color.setHex(hexToThree(colors.amber));
      for (const mat of [gapLine, gapFill, gapHot]) mat.color.setHex(hexToThree(colors.danger));
    },
  };
}

function applyPixelRatio(renderer: THREE.WebGLRenderer, low = false) {
  const dpr = low ? 1 : window.devicePixelRatio || 1;
  if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
}
