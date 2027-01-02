/**
 * The Pose stage's viewport (`docs/plan-pose.md`, section 4). Every object stands at its assembled pose, drawn the way
 * Model draws its open solid: one shaded, opaque material with outline edges. Unlike Model's grey context, no part here
 * turns transparent unless it is of glass: that is drawn see-through, with its outline kept, so a design of many parts
 * stays readable. A part with a material looks like it (`src/pose-surface.ts`). The selected part is drawn in the pose colour, the rest
 * of its chain in the quieter chain colour. Collision review outlines just the inspected pair.
 *
 * The view draws and picks. It changes nothing: what a click selects is the app's call (`src/app/pose.ts`).
 */
import * as THREE from "three";
import { treeRaycast } from "./model-view/solid-ray.ts";
import { rotationGizmo, type GizmoSpec } from "./rotation-gizmo";
import { arrowUnitPx, gizmoRadiusForPixels, typedAngleChar, typedAngleMinus } from "./gizmo-math";
import { ARROW_HEAD_LENGTH, ARROW_HEAD_RADIUS, RINGED_ARROW_FROM, RINGED_ARROW_TIP, arrowGeometry, drawOnTop, handleMaterial, haloMaterial, haloMesh, paintHandle, setHaloPixels, setHaloTint } from "./gizmo-handle";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { ContextPart } from "./model-context";
import { affineRows } from "./model-context";
import { mountLightPools, type PooledPart } from "./light-pool";
import { posedBounds } from "./model-space";
import { sharpEdges } from "./mesh-edges";
import { creasedNormals } from "./mesh-crease";
import { SPRING_CREASE_DEG } from "./model-spring";
import type { Bounds } from "./mesh-place";
import { GLASS } from "./part-colour";
import { hexToThree, themeColors, type ThemeColors } from "./theme";
import { interference } from "./interference";
import { moveGizmo, type MoveGizmoSpec, type MoveHandle } from "./move-gizmo";
import { moveGuides } from "./move-guides";
import { mountBedReference, mountStudioLights, mountViewHelper, renderViewHelper, viewHelperHit } from "./viewport-chrome";
import { orbitGlide } from "./orbit-glide";
import { cornersOf, partWatch, revealPart } from "./reveal-view";
import { mountTurnPoint } from "./turn-point";
import { IDLE_EDGE } from "./model-view/constants";
import { lookOf, type PoseLook, type PoseLooks } from "./pose-look";
import type { Look } from "./looks";
import { poseSurfaces } from "./pose-surface";
import { grabDegrees } from "./viewport-grab";
import { isCreased, isShaded, onShading, plateGeometry, shadeGeometry } from "./plate-shading-carry";
import type { Screen } from "./place-snap";
import { tenths } from "./values";
import { hoverDrawer, mountHover, type HoverHit } from "./hover";
import { bearingCageMatrix, cachedBearingParts, elementGeometryKey, writeBearingElementMatrices, type PoseBearingDraw } from "./bearing-rig";

export type PoseCamera = "top" | "front" | "iso";

export interface PoseScene extends PoseLooks {
  parts: ContextPart[];
  /** Parts of glass: drawn see-through, after the opaque ones, and still picked. */
  glass?: ReadonlySet<string>;
  /** How each part with a material looks. The others are drawn as filament. */
  surfaces?: ReadonlyMap<string, Look>;
  /** Per-part colours for animation frames; no selection tint while playing. */
  colors?: ReadonlyMap<string, string>;
  /**
   * Each part's own display colour (`PlateObject.color`, docs/plan-kicad-parts.md D4), `#rrggbb`. A part with one is
   * drawn in it, under a frame's colour; selected or in the chain it keeps its colour, tinted toward that look.
   */
  partColors?: ReadonlyMap<string, string>;
  /** The colour of each part that has none of its own (`plateColours`), so the list, this view, renders and files agree. */
  palette?: ReadonlyMap<string, string>;
  /** Something is being dragged or played: the camera keeps still until it ends. */
  moving?: boolean;
  /** An animation's background, #rrggbb. It replaces the stage colour and hides the bed, so the colour is the whole backdrop. */
  background?: string;
  gizmo?: PoseGizmo;
  /** Move's handles on the selected part, and what its guides need. */
  mover?: PoseMover;
  /** `plant` is a Reach plant mark. A click on it removes that plant; it is not a joint mark. */
  marks?: { pivot: [number, number, number]; axis?: [number, number, number]; plant?: number }[];
  /** Per-length spring meshes kept in a small LRU cache across drags and animation frames instead of disposed each tick. */
  keep?: ReadonlySet<Float32Array>;
  /** Seated bearings drawn with instanced rolling elements and rotating cage placed by `part.matrix` (§4 B6). */
  bearings?: readonly PoseBearingDraw[];
}

/** `rides`: the parts that go with it, which are never in its way. */
export interface PoseMover extends MoveGizmoSpec { rides: ReadonlySet<string>; nameOf(id: string): string }

export type ReachEvent =
  | { phase: "start"; object: string; point: [number, number, number] }
  | { phase: "change"; target: [number, number, number] }
  | { phase: "end" }
  | { phase: "cancel" };

/**
 * Turn's handle on the selected joint (docs/plan-rotation-gizmo.md, section 6): a ball's three rings in the part's own
 * frame, a hinge's one ring, or a slide's arrow. Directions are in the scene.
 */
export interface PoseGizmo {
  /** The part it turns: the same key across rebuilds keeps the hover. */
  key: string;
  /** "grab": Move's three rings round its arrows. `hot` is the axis being turned about, by a ring or a right-drag. */
  kind: "ball" | "hinge" | "slide" | "grab";
  /** A grab's frame: the part's own axes or model space, as Move's switch says. */
  frame?: "model" | "part";
  hot?: number;
  /** A grab's snapped degrees so far, for its wedge and readout. */
  turned?: number;
  /** A grab on the selected part: its rings light the Move card's Turn fields, which are that part's. */
  fields?: boolean;
  pivot: [number, number, number];
  axes: [number, number, number][];
  radius: number;
  /** A hinge: its angle, a direction in its ring's plane that turns with the part, its stops, and the angle a typed field just replaced. */
  angle?: number;
  arm?: [number, number, number];
  min?: number;
  max?: number;
  flashFrom?: number;
  /** A ball with a cone: where the part's arm rests and points now, and the cone's half-angle. */
  cone?: { rest: [number, number, number]; arm: [number, number, number]; deg: number };
  /** A ball's drag whose last step the cone or a spring held back. */
  stopped?: boolean;
}

/** A ring or arrow drag. "cancel" (Esc) puts the joint back and leaves no undo step. */
export type TurnEvent = { phase: "start"; axis: number } | { phase: "end"; axis: number } | { phase: "cancel"; axis: number } | { phase: "change"; axis: number; delta: number };

export type MoveAxis = "x" | "y" | "z";

/** A Move drag. The view reports it; Pose decides the pose. */
export type MoveEvent =
  | { phase: "start"; kind: "move" | "turn"; object: string }
  | { phase: "change"; kind: "move"; delta: [number, number, number]; shift: boolean; alt: boolean; screen: Screen; /** The axes it may snap along: a handle's own. All of the bed's plane when absent. */ snap?: MoveAxis[] }
  | { phase: "change"; kind: "turn"; axis: MoveAxis; degrees: number; shift: boolean }
  | { phase: "end" }
  | { phase: "cancel" };

export interface PoseHit { point: [number, number, number]; ray: { origin: [number, number, number]; direction: [number, number, number] }; shift: boolean; triangle: [number, number, number][] }

export interface PoseCameraState {
  eye: [number, number, number];
  target: [number, number, number];
  /** Screen up in world coordinates, including when orbiting over a pole. */
  up: [number, number, number];
  fov: number;
}

export interface PoseView {
  setScene(scene: PoseScene): void;
  outlineParts(ids: readonly string[] | null): void;
  setBed(x: number, y: number, z: number): void;
  setTheme(): void;
  setCamera(preset: PoseCamera): void;
  /** Look from a part at the middle of the others: what a lamp there sees. */
  lookFrom(id: string): void;
  /** Show all of a part, right of what covers the view's left side, 0 to 1 of its width. */
  reveal(id: string, left: number): void;
  getCameraState(): PoseCameraState;
  onCameraChange(cb: ((cam: PoseCameraState) => void) | null): void;
  /** A raytraced picture covers the view, so its own is not drawn. */
  setCovered(on: boolean): void;
  /** Frame every part, from the front right and above, as Model frames its solid. */
  frameAll(): void;
  resize(): void;
  /** Off-screen renderer with a camera fixed for the whole export. */
  beginCapture(size: number, preset?: { bounds: Bounds; direction: [number, number, number]; up?: [number, number, number] }): { frame(format: "png" | "rgb"): Promise<Uint8Array>; dispose(): void };
  /** A click (not a drag) on a part, or on empty space (`null`). */
  onPick(cb: ((id: string | null, hit?: PoseHit) => void) | null): void;
  onTurn(cb: ((event: TurnEvent) => void) | null): void;
  setReach(on: boolean): void;
  onReach(cb: ((event: ReachEvent) => boolean | void) | null): void;
  /** A click on a plant mark, by the index Pose gave that mark. */
  onPlantMark(cb: ((index: number) => void) | null): void;
  cancelReach(): void;
  setMove(on: boolean): void;
  onMove(cb: ((event: MoveEvent) => void) | null): void;
  cancelMove(): void;
  /** Whether a drag of this part with Move is a push: it is then reported as a Reach. */
  setPushed(cb: ((id: string) => boolean) | null): void;
}

/** Edges sharper than this crease are outlined. Model's ghost outlines a mesh tool at the same angle. */
const EDGE_ANGLE_DEG = 30;
/** A press that moves less than this is a click, not an orbit. */
const CLICK_PX = 4;
/** Frames drawn with nothing changing before the loop stops, as Model's frame loop does. */
const STILL_FRAMES = 3;

export function createPoseView(canvas: HTMLCanvasElement): PoseView {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 5000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.touches.ONE = THREE.TOUCH.ROTATE;
  controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
  const glide = orbitGlide(controls, camera);
  const turnPoint = mountTurnPoint(controls, camera, canvas, {
    pick(x, y) {
      rayAt(x, y);
      return raycaster.intersectObjects(group.children, false).find((row) => row.object.visible && hitObjectId(row) !== null)?.point.clone() ?? null;
    },
  });
  const watch = partWatch(camera, controls);
  mountStudioLights(scene, "z-up");
  const viewHelper = mountViewHelper(camera, canvas);
  const bedRef = mountBedReference(scene, "z-up");
  const pools = mountLightPools(scene, (x, y, z) => [x, y, z]);
  let colors: ThemeColors = themeColors();
  let background: string | null = null;
  const clearColor = () => hexToThree(background ?? colors.stage);
  let covered = false;
  const setClear = () => renderer.setClearColor(clearColor(), covered ? 0 : 1);

  // Model's solid look (src/model-view/mesh.ts), opaque and depth-written, one material per look.
  const solid = (color: string, emissive = 0) =>
    new THREE.MeshStandardMaterial({
      color: hexToThree(color),
      roughness: 0.55,
      metalness: 0.05,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      emissive: hexToThree(color),
      emissiveIntensity: emissive,
    });
  const materials: Record<PoseLook, THREE.MeshStandardMaterial> = {
    part: solid(colors.context),
    selected: solid(colors.pose, 0.12),
    chain: solid(colors.poseChain, 0.06),
  };
  /** A part's look as glass: its colour toward a cool tint, see-through, and no depth written so what is behind shows. */
  const paintGlass = (material: THREE.MeshStandardMaterial, color: string) => {
    material.color.setHex(hexToThree(color)).lerp(new THREE.Color(GLASS.tint), GLASS.mix);
    material.emissive.copy(material.color);
  };
  const glassOf = (color: string, emissive = 0) => {
    const material = solid(color, emissive);
    paintGlass(material, color);
    material.transparent = true;
    material.opacity = GLASS.opacity;
    material.depthWrite = false;
    return material;
  };
  const glassMaterials: Record<PoseLook, THREE.MeshStandardMaterial> = {
    part: glassOf(colors.context),
    selected: glassOf(colors.pose, 0.12),
    chain: glassOf(colors.poseChain, 0.06),
  };
  const animationMaterials = new Map<string, THREE.MeshStandardMaterial>();
  const animationGlass = new Map<string, THREE.MeshStandardMaterial>();
  /**
   * The colours `held` has that this frame does not draw, out of it, each material free for a new colour: a fade has new
   * colours on every frame, and a new material each time would have the card build its shader again.
   */
  const idle = (held: Map<string, THREE.MeshStandardMaterial>, wanted: ReadonlySet<string>): THREE.MeshStandardMaterial[] => [...held].flatMap(([color, material]) => {
    if (wanted.has(color)) return [];
    held.delete(color);
    return [material];
  });
  /** A part's own colour in a look: plain, lit up in its own colour when selected (the outline says the rest), or tinted toward the chain. */
  const OWN_TINT: Record<PoseLook, { mix: number; emissive: number }> = { part: { mix: 0, emissive: 0 }, selected: { mix: 0, emissive: 0.26 }, chain: { mix: 0.18, emissive: 0.06 } };
  const ownMaterials = new Map<string, { material: THREE.MeshStandardMaterial; color: string; look: PoseLook; glass: boolean }>();
  const paintOwn = (entry: { material: THREE.MeshStandardMaterial; color: string; look: PoseLook; glass: boolean }) => {
    const toward = entry.look === "selected" ? colors.pose : entry.look === "chain" ? colors.poseChain : entry.color;
    const tinted = new THREE.Color(hexToThree(entry.color)).lerp(new THREE.Color(hexToThree(toward)), OWN_TINT[entry.look].mix);
    const hex = `#${tinted.getHexString()}`;
    if (entry.glass) paintGlass(entry.material, hex);
    else {
      entry.material.color.copy(tinted);
      entry.material.emissive.copy(tinted);
    }
    entry.material.emissiveIntensity = OWN_TINT[entry.look].emissive;
  };
  const ownMaterial = (color: string, look: PoseLook, glass: boolean): THREE.MeshStandardMaterial => {
    const key = `${color}|${look}|${glass ? "g" : "o"}`;
    let entry = ownMaterials.get(key);
    if (!entry) {
      entry = { material: glass ? glassOf(color) : solid(color), color, look, glass };
      paintOwn(entry);
      ownMaterials.set(key, entry);
    }
    return entry.material;
  };
  const surfaces = poseSurfaces(renderer);
  const edgeMaterial = new THREE.LineBasicMaterial({ color: IDLE_EDGE });

  const group = new THREE.Group();
  scene.add(group);
  /** One geometry and one outline per source array: a pose change rewrites matrices and uploads no vertex. */
  const held = new Map<Float32Array, { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();
  const bearingHeld = new Map<Float32Array, { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();
  const bearingInstanced = new Map<string, THREE.InstancedMesh>();
  const partMatrixWorld = new Map<string, THREE.Matrix4>();
  const cageMaterial = new THREE.MeshStandardMaterial({ color: 0xc99c52, metalness: 0.45, roughness: 0.4 });
  const cageGlassMaterial = new THREE.MeshStandardMaterial({ color: 0xc99c52, metalness: 0.2, roughness: 0.35, transparent: true, opacity: GLASS.opacity, depthWrite: false, side: THREE.DoubleSide });
  const ballMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.25 });
  const ballGlassMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.2, roughness: 0.3, transparent: true, opacity: GLASS.opacity, depthWrite: false, side: THREE.DoubleSide });
  function bearingGeomOf(positions: Float32Array, withSpinBands = false): { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry } {
    let entry = bearingHeld.get(positions);
    if (entry) return entry;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    if (withSpinBands) {
      const vertCount = positions.length / 3;
      const vColors = new Float32Array(vertCount * 3);
      for (let i = 0; i < vertCount; i++) {
        const x = positions[i * 3]!;
        const y = positions[i * 3 + 1]!;
        const z = positions[i * 3 + 2]!;
        const r = Math.hypot(x, y, z) || 1;
        const stripe = Math.abs(x / r) < 0.18;
        vColors[i * 3] = stripe ? 0.25 : 0.86;
        vColors[i * 3 + 1] = stripe ? 0.46 : 0.89;
        vColors[i * 3 + 2] = stripe ? 0.72 : 0.93;
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(vColors, 3));
    }
    geometry.computeBoundingSphere();
    const edges = new THREE.BufferGeometry();
    edges.setAttribute("position", new THREE.BufferAttribute(sharpEdges(positions, EDGE_ANGLE_DEG), 3));
    entry = { geometry, edges };
    bearingHeld.set(positions, entry);
    return entry;
  }
  /**
   * Per-length spring geometries (docs/plan-spring.md §4), least recently drawn first, capped by bytes: a drag or a
   * looping animation reuses the lengths it passes without building them again, and never holds more than this much of
   * the GPU. They are disposed when evicted, and all at once when a scene draws no spring.
   */
  const springHeld = new Map<Float32Array, { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry; bytes: number }>();
  const SPRING_GPU_BYTES = 48 * 1024 * 1024;
  let springBytes = 0;
  function dropSpring(positions: Float32Array) {
    const entry = springHeld.get(positions);
    if (!entry) return;
    entry.geometry.dispose();
    entry.edges.dispose();
    springBytes -= entry.bytes;
    springHeld.delete(positions);
  }
  let box: Bounds | null = null;
  /** Every part's box as it is drawn. */
  let boxes = new Map<string, Bounds>();
  let framed = false;
  /** The meshes of the scene last shown: a scene that shares none of them is another plate, and is framed anew. */
  let shown = new Set<Float32Array>();
  let pickCb: ((id: string | null, hit?: PoseHit) => void) | null = null;
  let turnCb: ((event: TurnEvent) => void) | null = null;
  let reachCb: ((event: ReachEvent) => boolean | void) | null = null;
  let plantMarkCb: ((index: number) => void) | null = null;
  let reachEnabled = false;
  let moveCb: ((event: MoveEvent) => void) | null = null;
  let moveEnabled = false;
  let sceneParts: ContextPart[] = [];
  let sceneSelected: string | null = null;
  const gizmos = new THREE.Group();
  const marks = new THREE.Group();
  scene.add(gizmos, marks);
  const markLine = new THREE.LineBasicMaterial({ color: hexToThree(colors.pose), depthTest: false });
  const markBall = new THREE.MeshBasicMaterial({ color: hexToThree(colors.pose), depthTest: false });
  const markSphere = new THREE.SphereGeometry(1.5, 10, 8);
  const rings = rotationGizmo(canvas, camera, kick);
  const mover = moveGizmo(camera, canvas), guides = moveGuides(renderer, canvas, (id) => sceneMover?.nameOf(id) ?? id);
  let sceneMover: PoseMover | null = null;
  scene.add(guides.group);
  const tintMover = () => {
    const axes = [colors.axisX, colors.axisY, colors.axisZ].map(hexToThree) as [number, number, number];
    mover.setColors(axes, colors.stage);
    guides.setColors(axes, hexToThree(colors.context));
  };
  tintMover();
  // The slide arrow is the standard arrow, both ways from its seat, in the joint colour with the stage-coloured outline
  // (docs/plan-rotation-gizmo.md, rule 5). It uses its own material so a hover can light it without recolouring a
  // hinge's ring. Transparent, so it draws after a see-through part, over it.
  const slideMaterial = handleMaterial(hexToThree(colors.pose), { transparent: true, opacity: 0.95 });
  const slideHalo = haloMaterial(colors.stage, true);
  const slidePickMaterial = new THREE.MeshBasicMaterial({ visible: false, depthTest: false, side: THREE.DoubleSide });
  /** The built arrow, both heads, in handle units: shared by every slide joint. */
  const slideArrow = arrowGeometry(0, RINGED_ARROW_TIP);
  const slidePick = new THREE.CylinderGeometry(ARROW_HEAD_RADIUS * 1.35, ARROW_HEAD_RADIUS * 1.35, RINGED_ARROW_TIP * 2, 10);
  /** Where the drawn slide arrow stands and points, and its +head's middle on it (kept for a test), when one is drawn. */
  let slideSeat: { at: THREE.Vector3; dir: THREE.Vector3; tip: THREE.Vector3 } | null = null;
  let slideHot = false;
  /** A hot or dragged slide keeps the joint colour, brightened as a hot ring's is (rule 2). */
  function paintSlide(hot: boolean): void {
    if (slideHot === hot) return;
    slideHot = hot;
    paintHandle(slideMaterial, hexToThree(colors.pose), hot);
    canvas.dataset.handleHot = hot ? "slide" : "";
    if (!reachEnabled) canvas.style.cursor = hot ? "grab" : "";
    kick();
  }
  /** One size on screen: a unit of `arrowUnitPx` pixels at the seat's depth, the same as a Move arrow's. */
  function fitSlide(): void {
    if (!slideSeat) return;
    camera.updateMatrixWorld();
    const depth = -slideSeat.at.clone().applyMatrix4(camera.matrixWorldInverse).z;
    const unitPx = arrowUnitPx(canvas.clientWidth, canvas.clientHeight);
    const size = gizmoRadiusForPixels(depth, camera.fov, canvas.clientHeight, unitPx, camera.zoom);
    for (const mesh of gizmos.children) if (mesh.userData.slide) mesh.scale.setScalar(size);
    setHaloPixels(slideHalo, unitPx);
    slideSeat.tip.copy(slideSeat.at).addScaledVector(slideSeat.dir, (RINGED_ARROW_TIP - ARROW_HEAD_LENGTH / 2) * size);
  }

  function geometryOf(positions: Float32Array, keep = false) {
    if (keep) {
      let entry = springHeld.get(positions);
      if (entry) {
        springHeld.delete(positions);
        springHeld.set(positions, entry);
        return entry;
      }
      // A spring is a smooth tube: its normals and its edge lines crease at SPRING_CREASE_DEG, not at a part's angle,
      // so its wire is not striped by its facets; the ground ends' rims and the wire's end faces keep their lines.
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(creasedNormals(positions, SPRING_CREASE_DEG), 3));
      geometry.computeBoundingSphere();
      const edges = new THREE.BufferGeometry();
      edges.setAttribute("position", new THREE.BufferAttribute(sharpEdges(positions, SPRING_CREASE_DEG), 3));
      // Positions, normals and the outline: what this length holds on the GPU.
      let bytes = (edges.attributes.position!.array as Float32Array).byteLength;
      for (const attribute of Object.values(geometry.attributes)) bytes += (attribute.array as Float32Array).byteLength;
      entry = { geometry, edges, bytes };
      springHeld.set(positions, entry);
      springBytes += bytes;
      // Least recently drawn first, never one the scene being drawn still holds (several large springs at once may then
      // stand over the cap until the next scene).
      for (const oldest of [...springHeld.keys()]) {
        if (springBytes <= SPRING_GPU_BYTES) break;
        if (oldest === positions || shown.has(oldest)) continue;
        dropSpring(oldest);
      }
      return entry;
    }
    let entry = held.get(positions);
    if (!entry) {
      // The exact corner normals when the part has them (src/plate-shading.ts), else creased ones from its own triangles.
      const geometry = plateGeometry(positions);
      geometry.computeBoundingSphere();
      // The segments `EdgesGeometry` draws, in its order, from integer tables in place of its string keys: about
      // a fifth of the time on a part of a few hundred thousand triangles, which every part pays on entering Pose.
      const edges = new THREE.BufferGeometry();
      edges.setAttribute("position", new THREE.BufferAttribute(sharpEdges(positions, EDGE_ANGLE_DEG), 3));
      entry = { geometry, edges };
      held.set(positions, entry);
    }
    return entry;
  }

  // A part's exact normals can come after it is drawn (a project just opened): its geometry takes them in place.
  onShading(() => {
    let changed = false;
    for (const [positions, entry] of held) if (!isShaded(entry.geometry) && shadeGeometry(entry.geometry, positions)) changed = true;
    if (changed) publishShading();
  });

  /** For the tests: how many of the parts drawn (a duplicate counts apart) are shaded with their exact normals, and how many from their own triangles. */
  function publishShading() {
    let shaded = 0;
    let creasedParts = 0;
    for (const node of group.children) {
      if (!(node instanceof THREE.Mesh)) continue;
      const geometry = node.geometry as THREE.BufferGeometry;
      if (isShaded(geometry)) shaded += 1;
      else if (isCreased(geometry)) creasedParts += 1;
    }
    canvas.dataset.plateShaded = String(shaded);
    canvas.dataset.plateCreased = String(creasedParts);
  }

  let sampledFrame = false;
  let capturing = false;
  function setScene(next: PoseScene) {
    sampledFrame = next.colors !== undefined;
    const wanted = new Set(next.parts.map((part) => part.positions));
    // Another file was opened: the camera still looks at where the last one stood, and a small part is out of view.
    if (framed && shown.size > 0 && wanted.size > 0 && ![...wanted].some((positions) => shown.has(positions))) framed = false;
    shown = wanted;
    for (const [positions, entry] of held) {
      if (wanted.has(positions)) continue;
      entry.geometry.dispose();
      entry.edges.dispose();
      held.delete(positions);
    }
    group.clear();
    // A scene with no seated spring in it lets every per-length spring geometry go.
    if (!next.keep?.size) for (const positions of [...springHeld.keys()]) dropSpring(positions);
    canvas.dataset.springGeometries = `${springHeld.size}:${springBytes}`;
    background = next.background ?? null;
    setClear();
    bedRef.setVisible(!background);
    if (background) canvas.dataset.animationBackground = background;
    else delete canvas.dataset.animationBackground;
    const colorsInFrame = new Set(next.colors?.values() ?? []);
    const idleSolid = idle(animationMaterials, colorsInFrame), idleGlass = idle(animationGlass, colorsInFrame);
    const ownInScene = new Set([...(next.partColors?.values() ?? []), ...(next.palette?.values() ?? [])]);
    for (const [key, entry] of ownMaterials) if (!ownInScene.has(entry.color)) { entry.material.dispose(); ownMaterials.delete(key); }
    const drawnOwn: string[] = [];
    const glassIds: string[] = [];
    const published: string[] = [];
    boxes = new Map();
    const looks: string[] = [];
    const pooled: PooledPart[] = [];
    let union: Bounds | null = null;
    let selectedBox: Bounds | null = null;
    let grabBox: Bounds | null = null;
    partMatrixWorld.clear();
    const bearingById = new Map((next.bearings ?? []).map((b) => [b.id, b]));
    type ElemBucket = {
      key: string;
      elementPos: Float32Array;
      glass: boolean;
      material: THREE.Material;
      total: number;
      items: { draw: PoseBearingDraw; partMatrix: ContextPart["matrix"] }[];
    };
    const elemBuckets = new Map<string, ElemBucket>();
    for (const part of next.parts) {
      const look = lookOf(part.id, next);
      const matrix = new THREE.Matrix4().set(...(affineRows(part.matrix) as [number, number, number, number, number, number, number, number, number, number, number, number]), 0, 0, 0, 1);
      partMatrixWorld.set(part.id, matrix);
      const color = next.colors?.get(part.id);
      const glass = next.glass?.has(part.id) === true;
      let material: THREE.MeshStandardMaterial = glass ? glassMaterials[look] : materials[look];
      const own = color ? undefined : next.partColors?.get(part.id);
      const surface = next.surfaces?.get(part.id);
      if (surface) {
        material = surfaces.of(surface, color ?? own ?? next.palette?.get(part.id) ?? colors.context, color ? "part" : look, part.seat);
        if (own) drawnOwn.push(`${part.id}:${own}`);
      } else if (color) {
        const held = glass ? animationGlass : animationMaterials;
        let custom = held.get(color);
        if (!custom) {
          custom = (glass ? idleGlass : idleSolid).pop();
          if (!custom) custom = glass ? glassOf(color) : solid(color);
          else if (glass) paintGlass(custom, color);
          else { custom.color.setHex(hexToThree(color)); custom.emissive.setHex(hexToThree(color)); }
          held.set(color, custom);
        }
        material = custom;
      } else if (own) {
        material = ownMaterial(own, look, glass);
        drawnOwn.push(`${part.id}:${own}`);
      } else if (next.palette?.has(part.id)) material = ownMaterial(next.palette.get(part.id)!, look, glass);
      const bDraw = bearingById.get(part.id);
      if (bDraw) {
        const partsMesh = cachedBearingParts(bDraw.params);
        const ringsEntry = bearingGeomOf(partsMesh.rings, false);
        const ringsMesh = new THREE.Mesh(ringsEntry.geometry, material);
        ringsMesh.raycast = treeRaycast;
        if (glass) { ringsMesh.renderOrder = 2; glassIds.push(part.id); }
        ringsMesh.matrixAutoUpdate = false;
        ringsMesh.matrix.copy(matrix);
        ringsMesh.userData.id = part.id;
        const ringLines = new THREE.LineSegments(ringsEntry.edges, edgeMaterial);
        ringLines.matrixAutoUpdate = false;
        ringLines.matrix.copy(matrix);
        ringLines.raycast = () => undefined;
        group.add(ringsMesh, ringLines);

        if (partsMesh.cage) {
          const cageEntry = bearingGeomOf(partsMesh.cage, false);
          const cageMat = look === "selected" ? material : glass ? cageGlassMaterial : cageMaterial;
          const cageMesh = new THREE.Mesh(cageEntry.geometry, cageMat);
          cageMesh.raycast = treeRaycast;
          if (glass) cageMesh.renderOrder = 2;
          const cm = bearingCageMatrix(part.matrix, bDraw.params.phase, bDraw.cageAngleDeg);
          cageMesh.matrixAutoUpdate = false;
          cageMesh.matrix.set(...(affineRows(cm) as [number, number, number, number, number, number, number, number, number, number, number, number]), 0, 0, 0, 1);
          cageMesh.userData.id = part.id;
          group.add(cageMesh);
        }

        const eKey = `${elementGeometryKey(bDraw.params)}:${glass ? "g" : "o"}`;
        let bucket = elemBuckets.get(eKey);
        if (!bucket) {
          bucket = {
            key: eKey,
            elementPos: partsMesh.element,
            glass,
            material: glass ? ballGlassMaterial : ballMaterial,
            total: 0,
            items: [],
          };
          elemBuckets.set(eKey, bucket);
        }
        bucket.total += bDraw.params.elementCount;
        bucket.items.push({ draw: bDraw, partMatrix: part.matrix });
      } else {
        const entry = geometryOf(part.positions, next.keep?.has(part.positions) === true);
        const mesh = new THREE.Mesh(entry.geometry, material);
        mesh.raycast = treeRaycast;
        // Transparent parts draw after the opaque ones (three sorts them so); the order here puts them after each other too.
        if (glass) { mesh.renderOrder = 2; glassIds.push(part.id); }
        mesh.matrixAutoUpdate = false;
        mesh.matrix.copy(matrix);
        mesh.userData.id = part.id;
        const lines = new THREE.LineSegments(entry.edges, edgeMaterial);
        lines.matrixAutoUpdate = false;
        lines.matrix.copy(matrix);
        lines.raycast = () => undefined;
        group.add(mesh, lines);
      }
      const one = posedBounds(part.positions, part.matrix);
      if (one) {
        boxes.set(part.id, one);
        published.push(`${part.id}:${[...one.min, ...one.max].map((value) => value.toFixed(2)).join(",")}`);
        union = union
          ? { min: [Math.min(union.min[0], one.min[0]), Math.min(union.min[1], one.min[1]), Math.min(union.min[2], one.min[2])], max: [Math.max(union.max[0], one.max[0]), Math.max(union.max[1], one.max[1]), Math.max(union.max[2], one.max[2])] }
          : one;
      }
      if (one) pooled.push({ ...one, colour: own ?? next.palette?.get(part.id) ?? colors.context });
      if (part.id === next.selectedId && one) selectedBox = one;
      if (next.gizmo?.kind === "grab" && part.id === next.gizmo.key && one) grabBox = one;
      if (look !== "part") looks.push(`${part.id}:${look}`);
    }
    // A playing animation brings its own colours, and a background that is the whole backdrop.
    pools.set(next.colors || next.background ? [] : pooled, (union as Bounds | null)?.min[2] ?? 0);
    for (const material of [...idleSolid, ...idleGlass]) material.dispose();
    surfaces.sweep();
    // Emit one InstancedMesh per element geometry bucket (zero-allocation matrix write per bearing).
    for (const [k, oldInst] of bearingInstanced) {
      if (!elemBuckets.has(k)) { oldInst.dispose(); bearingInstanced.delete(k); }
    }
    for (const bucket of elemBuckets.values()) {
      const elemEntry = bearingGeomOf(bucket.elementPos, true);
      let inst = bearingInstanced.get(bucket.key);
      if (!inst || inst.count !== bucket.total || inst.geometry !== elemEntry.geometry || inst.material !== bucket.material) {
        inst?.dispose();
        inst = new THREE.InstancedMesh(elemEntry.geometry, bucket.material, bucket.total);
        inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        inst.frustumCulled = false;
        bearingInstanced.set(bucket.key, inst);
      }
      if (bucket.glass) inst.renderOrder = 2;
      const arr = inst.instanceMatrix.array as Float32Array;
      const instanceIds: string[] = new Array(bucket.total);
      let idx = 0;
      for (const item of bucket.items) {
        writeBearingElementMatrices(arr, idx * 16, item.partMatrix, item.draw.params, item.draw.cageAngleDeg, item.draw.ballSpinDeg);
        for (let k = 0; k < item.draw.params.elementCount; k++) instanceIds[idx + k] = item.draw.id;
        idx += item.draw.params.elementCount;
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.userData.instanceIds = instanceIds;
      group.add(inst);
    }
    group.updateMatrixWorld(true);
    for (const mark of marks.children) if (mark instanceof THREE.Line) mark.geometry.dispose();
    marks.clear();
    for (const mark of next.marks ?? []) {
      const pivot = new THREE.Vector3(...mark.pivot);
      if (mark.axis) {
        const axis = new THREE.Vector3(...mark.axis).normalize().multiplyScalar(6);
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([pivot.clone().sub(axis), pivot.clone().add(axis)]), markLine);
        line.renderOrder = 11; marks.add(line);
      } else {
        const dot = new THREE.Mesh(markSphere, markBall); dot.position.copy(pivot); dot.renderOrder = 11;
        if (mark.plant !== undefined) { dot.userData.plant = mark.plant; dot.scale.setScalar(3); }
        marks.add(dot);
      }
    }
    sceneMover = next.mover ?? null;
    // A right-drag may turn another part than the selected one: then the rings are there, and no arrows here.
    mover.set(next.gizmo && next.gizmo.key !== sceneMover?.key ? null : sceneMover);
    gizmos.clear();
    if (next.gizmo?.kind !== "ball" && next.gizmo?.kind !== "hinge" && next.gizmo?.kind !== "grab") rings.set(null, selectedBox);
    // A drag whose handle went away or now belongs to another part or joint (the tool changed, MCP or Tandem selected
    // another part) is over, kept as far as it went. After this scene is built, so the end does not draw into it.
    const handle = next.gizmo ? `${next.gizmo.key}:${next.gizmo.kind}` : "";
    if (turnDrag && turnDrag.handle !== handle) {
      const stale = turnDrag;
      queueMicrotask(() => { if (turnDrag === stale) finishTurn(true); });
    }
    sceneHandle = handle;
    sceneGrab = next.gizmo?.kind === "grab";
    slideSeat = null;
    if (next.gizmo) {
      const { pivot, axes, radius } = next.gizmo;
      const at = new THREE.Vector3(...pivot);
      if (next.gizmo.kind === "slide") {
        const dir = new THREE.Vector3(...axes[0]!).normalize();
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        const back = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().negate());
        // The part's centre, dropped onto the slide axis. A projection that misses the part keeps the pivot.
        const centre = selectedBox
          ? new THREE.Vector3((selectedBox.min[0] + selectedBox.max[0]) / 2, (selectedBox.min[1] + selectedBox.max[1]) / 2, (selectedBox.min[2] + selectedBox.max[2]) / 2)
          : at.clone();
        const projected = at.clone().add(dir.clone().multiplyScalar(dir.dot(centre.clone().sub(at))));
        const onPart = !!selectedBox && projected.x >= selectedBox.min[0] - 1e-4 && projected.x <= selectedBox.max[0] + 1e-4
          && projected.y >= selectedBox.min[1] - 1e-4 && projected.y <= selectedBox.max[1] + 1e-4
          && projected.z >= selectedBox.min[2] - 1e-4 && projected.z <= selectedBox.max[2] + 1e-4;
        const origin = onPart ? projected : at.clone();
        // The arrow keeps one size on screen whatever the part's size (`fitSlide`), its tips as far out as a Move arrow's.
        const tip = new THREE.Vector3();
        slideSeat = { at: origin, dir, tip };
        const place = (mesh: THREE.Mesh, turn: THREE.Quaternion, order: number) => {
          mesh.quaternion.copy(turn);
          mesh.position.copy(origin);
          mesh.userData.axis = 0;
          mesh.userData.direction = dir;
          mesh.userData.slide = true;
          mesh.userData.pivot = at;
          mesh.userData.tip = tip;
          mesh.renderOrder = order;
          mesh.frustumCulled = false;
          gizmos.add(mesh);
        };
        for (const turn of [quat, back]) {
          place(haloMesh(slideArrow.halo, slideHalo, 10), turn, 9.75);
          place(new THREE.Mesh(slideArrow.body, slideMaterial), turn, 10);
        }
        // The pick runs the whole drawn arrow, head to head.
        place(new THREE.Mesh(slidePick, slidePickMaterial), quat, 10);
        fitSlide();
      } else {
        const g = next.gizmo, grab = g.kind === "grab", ball = g.kind === "ball" || grab;
        const vector = (v: [number, number, number]) => new THREE.Vector3(...v).normalize();
        // A ball turns in the part's own frame and counts the drag; a hinge turns about its pin and shows its angle. A
        // Move grab counts the drag in its switch's frame; in model space a ring writes the Turn field of its letter.
        const field = (i: number) => grab ? (g.frame === "part" || !g.fields ? undefined : `#poseMoveR${"xyz"[i]}`) : `#posePanel [data-pose-field="${ball ? "cone" : "angle"}"]`;
        const spec: GizmoSpec = {
          key: g.key,
          pivot: at,
          radius,
          frame: grab ? g.frame ?? "model" : ball ? "part" : "joint",
          rings: axes.map((axis, i) => ({
            direction: vector(axis),
            letter: ball ? "XYZ"[i]! : "H",
            color: ball ? [colors.axisX, colors.axisY, colors.axisZ][i]! : colors.pose,
            ...(field(i) ? { field: field(i)! } : {}),
          })),
          snapDeg: 15,
          readout: ball ? "delta" : "absolute",
          ...(g.angle !== undefined ? { angle: g.angle } : {}),
          ...(g.arm ? { arm: vector(g.arm) } : {}),
          ...(g.min !== undefined ? { min: g.min } : {}),
          ...(g.max !== undefined ? { max: g.max } : {}),
          ...(g.flashFrom !== undefined ? { flashFrom: g.flashFrom } : {}),
          ...(g.cone ? { cone: { rest: vector(g.cone.rest), arm: vector(g.cone.arm), deg: g.cone.deg } } : {}),
          ...(g.stopped ? { stopped: true } : {}),
        };
        for (const ring of rings.set(spec, grab ? grabBox : selectedBox)) gizmos.add(ring);
        // The keyed axis's ring carries the grab's wedge and readout, from its grip.
        if (grab && g.hot !== undefined) {
          if (rings.dragging() !== g.hot) rings.begin(g.hot);
          rings.update(g.turned ?? 0);
        }
      }
      gizmos.updateMatrixWorld(true);
    }
    box = union;
    // For a test: every part's box where it stands, and which parts are not in the plain look.
    if (published.length) canvas.dataset.posed = published.join(" ");
    else delete canvas.dataset.posed;
    canvas.dataset.looks = looks.join(" ");
    publishShading();
    sceneParts = next.parts;
    paintGuides();
    if (next.colors?.size) canvas.dataset.animationColors = [...next.colors].map(([id, color]) => `${id}:${color}`).join(" ");
    else delete canvas.dataset.animationColors;
    // For a test: the parts drawn in their own colour (PlateObject.color).
    if (drawnOwn.length) canvas.dataset.partColors = drawnOwn.join(" ");
    else delete canvas.dataset.partColors;
    canvas.dataset.opaque = String(glassIds.length === 0 && Object.values(materials).every((material) => !material.transparent && material.opacity === 1 && material.depthWrite));
    // What a test reads: which parts are drawn as which material.
    if (next.surfaces?.size) canvas.dataset.surfaces = [...next.surfaces].map(([id, surface]) => `${id}:${surface.group}:${surface.roughness}:${surface.metal}`).join(" ");
    else delete canvas.dataset.surfaces;
    if (glassIds.length) canvas.dataset.glass = glassIds.join(" ");
    else delete canvas.dataset.glass;
    sceneSelected = next.selectedId;
    const active = next.parts.find((part) => part.id === next.selectedId);
    selection.draw(active ? { id: active.id, positions: active.positions, matrixWorld: partMatrixWorld.get(active.id)! } : null);
    if (next.selectedId) canvas.dataset.selected = next.selectedId;
    else delete canvas.dataset.selected;
    hover.refresh();
    if (!framed && box && canvas.clientWidth > 0) {
      framed = true;
      frameAll();
      watch(boxes);
    } else if (watch(boxes, next.moving === true)) shifted();
    kick();
  }

  /** The camera moved by itself. */
  function shifted() {
    turnPoint.clear();
    delete canvas.dataset.cameraPreset;
    emitCameraChange();
  }

  function reveal(id: string, left: number) {
    const one = boxes.get(id);
    if (!one || !revealPart(camera, controls, cornersOf(one), undefined, { left })) return;
    shifted();
    kick();
  }

  function frameAll() {
    if (!box) return;
    aim(box, new THREE.Vector3(1, -1.15, 0.72));
  }

  function lookFrom(id: string) {
    const lamp = boxes.get(id), rest = [...boxes].filter(([part]) => part !== id).map(([, one]) => one);
    if (!lamp || !rest.length) return;
    const middle = (b: Bounds) => new THREE.Vector3(...b.min).add(new THREE.Vector3(...b.max)).multiplyScalar(0.5);
    const all = rest.reduce((a, b) => ({ min: a.min.map((v, k) => Math.min(v, b.min[k]!)), max: a.max.map((v, k) => Math.max(v, b.max[k]!)) }) as Bounds);
    const from = middle(lamp).sub(middle(all));
    // From just outside the lamp, so its own skin is not in the way.
    const skin = Math.hypot(...lamp.max.map((v, k) => v - lamp.min[k]!)) / 2, dist = Math.max(1, from.length() - skin * 1.05);
    placeCamera(middle(all), from, dist);
  }

  function setCamera(preset: PoseCamera) {
    if (!box) return;
    const offset = preset === "top" ? new THREE.Vector3(0, -0.04, 1) : preset === "front" ? new THREE.Vector3(0, -1, 0.08) : new THREE.Vector3(1, -1.15, 0.72);
    aim(box, offset);
    canvas.dataset.cameraPreset = preset;
  }

  /** Model's framing: the box's centre, the box filling the view, seen along `from`. */
  function aim(target: Bounds, from: THREE.Vector3) {
    const look = new THREE.Vector3((target.min[0] + target.max[0]) / 2, (target.min[1] + target.max[1]) / 2, (target.min[2] + target.max[2]) / 2);
    const size = Math.max(target.max[0] - target.min[0], target.max[1] - target.min[1], target.max[2] - target.min[2], 1);
    const radius = (size * Math.sqrt(3)) / 2;
    const dist = (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.35;
    placeCamera(look, from, dist);
  }

  /** The camera `dist` mm from `at`, toward `from`, looking at `at`. A test uses it to click a face the whole-press frame draws thinner than a pixel. */
  function placeCamera(at: THREE.Vector3, from: THREE.Vector3, dist: number) {
    camera.near = Math.max(0.01, dist / 200);
    camera.far = dist * 20;
    turnPoint.clear();
    controls.enableDamping = false;
    controls.update();
    camera.up.set(0, 0, 1);
    camera.position.copy(at).add(from.clone().normalize().multiplyScalar(dist));
    controls.target.copy(at);
    camera.updateProjectionMatrix();
    controls.update();
    controls.enableDamping = true;
    emitCameraChange();
    kick();
  }

  let cameraChangeCb: ((cam: PoseCameraState) => void) | null = null;
  function getCameraState(): PoseCameraState {
    return {
      eye: camera.position.toArray(),
      target: controls.target.toArray(),
      up: new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).toArray(),
      fov: camera.fov,
    };
  }
  function emitCameraChange() {
    if (!cameraChangeCb) return;
    cameraChangeCb(getCameraState());
  }
  controls.addEventListener("change", () => emitCameraChange());

  let running = false;
  let still = 0;
  function kick() {
    still = 0;
    if (running || capturing) return;
    running = true;
    let last = performance.now();
    const loop = () => {
      if (capturing || canvas.closest("[hidden]") != null) {
        running = false;
        return;
      }
      const now = performance.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (viewHelper.animating) {
        controls.enabled = false;
        viewHelper.update(dt);
        if (!viewHelper.animating) controls.enabled = true;
      }
      const moved = glide(now);
      viewHelper.center.copy(controls.target);
      rings.resize();
      fitSlide();
      // The rings and the slide arrow draw last, over the selection and hover outlines (drawOnTop).
      const handles = gizmos.visible && gizmos.children.length > 0;
      if (handles) gizmos.visible = false;
      // A raytraced picture shows the parts, and Pose only its handles and guides over it.
      if (covered) {
        scene.updateMatrixWorld();
        renderer.clear();
        drawOnTop(renderer, guides.group, camera);
      } else {
        renderer.render(scene, camera);
        selection.paint(renderer, camera);
        outline.paint(renderer, camera);
      }
      if (pairOutline && (pair.length || meeting.length)) {
        for (const hit of [...pair, ...meeting]) {
          pairOutline.show(hit);
          pairOutline.paint(renderer, camera);
        }
        if (pair.length) canvas.dataset.collisionPair ??= pair.map((hit) => hit.id).join(" ");
      }
      if (handles) {
        gizmos.visible = true;
        drawOnTop(renderer, gizmos, camera);
      }
      if (mover.group.visible) {
        mover.fit();
        drawOnTop(renderer, mover.group, camera);
        canvas.dataset.moveHandles = mover.places(canvas.getBoundingClientRect());
      } else delete canvas.dataset.moveHandles;
      guides.fit(camera);
      placeReadout();
      // For a test: where the camera stands, to a tenth of a millimetre, so a select can be shown to leave it alone.
      const where = `${tenths(camera.position)};${tenths(controls.target)}`;
      if (canvas.dataset.camera !== where) canvas.dataset.camera = where;
      if (moveEnabled && sceneParts.length) {
        const rect = canvas.getBoundingClientRect();
        const project = (point: THREE.Vector3) => {
          const v = point.clone().project(camera);
          return [(v.x * 0.5 + 0.5) * rect.width, (0.5 - v.y * 0.5) * rect.height] as const;
        };
        canvas.dataset.screen = sceneParts.map((part) => {
          const bounds = posedBounds(part.positions, part.matrix);
          if (!bounds) return "";
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]]) {
            const [sx, sy] = project(new THREE.Vector3(x, y, z));
            x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
          }
          return `${part.id}:${x0.toFixed(1)},${y0.toFixed(1)},${(x1 - x0).toFixed(1)},${(y1 - y0).toFixed(1)}`;
        }).filter(Boolean).join(" ");
      } else delete canvas.dataset.screen;
      if (reachEnabled) {
        const rect = canvas.getBoundingClientRect();
        canvas.dataset.reachPoints = group.children.filter((part) => part instanceof THREE.Mesh && typeof part.userData.id === "string").map((part) => {
          const mesh = part as THREE.Mesh;
          const point = mesh.geometry.boundingSphere!.center.clone().applyMatrix4(mesh.matrixWorld).project(camera);
          return `${mesh.userData.id}:${(rect.left + (point.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - point.y) * rect.height / 2).toFixed(1)}`;
        }).join(" ");
        const plantRows = marks.children.filter((mark) => typeof mark.userData.plant === "number");
        if (plantRows.length) {
          canvas.dataset.plantMarks = plantRows.map((mark) => {
            const at = mark.getWorldPosition(new THREE.Vector3()).project(camera);
            return `${mark.userData.plant}:${(rect.left + (at.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - at.y) * rect.height / 2).toFixed(1)}`;
          }).join(" ");
        } else delete canvas.dataset.plantMarks;
      } else {
        delete canvas.dataset.reachPoints;
        delete canvas.dataset.plantMarks;
      }
      // A test names a direction (`x,y,z`) so a flat face that faces away from Front can be clicked.
      const lookFrom = canvas.dataset.lookFrom;
      if (lookFrom && box) {
        const [x, y, z] = lookFrom.split(",").map(Number);
        if (x !== undefined && y !== undefined && z !== undefined && [x, y, z].every(Number.isFinite) && Math.hypot(x, y, z) > 1e-6) {
          delete canvas.dataset.lookFrom;
          const from = new THREE.Vector3(x, y, z);
          const lookLocal = canvas.dataset.lookLocal;
          const lookDist = Number(canvas.dataset.lookDist);
          const split = lookLocal?.indexOf(":") ?? -1;
          const [lx, ly, lz] = split >= 0 ? lookLocal!.slice(split + 1).split(",").map(Number) : [];
          const mesh = split >= 0 ? group.children.find((part) => part instanceof THREE.Mesh && part.userData.id === lookLocal!.slice(0, split)) : undefined;
          if (mesh && lx !== undefined && ly !== undefined && lz !== undefined && [lx, ly, lz].every(Number.isFinite) && lookDist > 1) {
            placeCamera(new THREE.Vector3(lx, ly, lz).applyMatrix4(mesh.matrixWorld), from, lookDist);
          } else aim(box, from);
          canvas.dataset.cameraFrom = `${x},${y},${z}`;
        }
      }
      // lookAt refreshes the world matrix and then changes the quaternion, so a projection in this same frame
      // would use the camera from before the aim and publish the ring off the canvas. Publish where it stands now.
      camera.updateMatrixWorld(true);
      // A test names a part-local point (`id:x,y,z`). Project it with this camera so a click can land on a known hole.
      const projectSpec = canvas.dataset.projectLocal;
      if (projectSpec) {
        const rect = canvas.getBoundingClientRect();
        const meshes = new Map(group.children.filter((part) => part instanceof THREE.Mesh && typeof part.userData.id === "string").map((part) => [(part as THREE.Mesh).userData.id as string, part as THREE.Mesh]));
        const projected: string[] = [];
        for (const item of projectSpec.split(" ")) {
          const split = item.indexOf(":");
          if (split < 0) continue;
          const id = item.slice(0, split);
          const [x, y, z] = item.slice(split + 1).split(",").map(Number);
          const mesh = meshes.get(id);
          if (!mesh || x === undefined || y === undefined || z === undefined || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
          const point = new THREE.Vector3(x, y, z).applyMatrix4(mesh.matrixWorld).project(camera);
          projected.push(`${id}:${(rect.left + (point.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - point.y) * rect.height / 2).toFixed(1)}`);
        }
        canvas.dataset.projected = projected.join(" ");
      } else delete canvas.dataset.projected;
      if (gizmos.children.length) {
        const rect = canvas.getBoundingClientRect();
        rings.keepClear(sceneGrab && mover.group.visible ? mover.clear() : null);
        rings.project(rect);
        const origin = (gizmos.children[0]!.userData.pivot as THREE.Vector3 | undefined)?.clone() ?? gizmos.children[0]!.position.clone();
        const centre = origin.project(camera);
        canvas.dataset.turnCenter = `${(rect.left + (centre.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - centre.y) * rect.height / 2).toFixed(1)}`;
        const handles = new Map<number, string>();
        for (const ring of gizmos.children) {
          const axis = ring.userData.axis as number;
          if (handles.has(axis)) continue;
          const tip = ring.userData.tip as THREE.Vector3 | undefined;
          const at = (tip ? tip.clone() : ring.localToWorld(new THREE.Vector3(1, 0, 0))).project(camera);
          handles.set(axis, `${axis}:${(rect.left + (at.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - at.y) * rect.height / 2).toFixed(1)}`);
        }
        canvas.dataset.turnHandles = [...handles.values()].join(" ");
        canvas.dataset.turnKind = gizmos.children.some((ring) => ring.userData.slide) ? "slide" : "ring";
        // For a test: the slide arrow's seat and both tips, on the page.
        if (slideSeat) {
          const size = gizmos.children.find((mesh) => mesh.userData.slide)?.scale.x ?? 0;
          const onPage = (p: THREE.Vector3) => { const q = p.clone().project(camera); return `${(rect.left + (q.x + 1) * rect.width / 2).toFixed(1)},${(rect.top + (1 - q.y) * rect.height / 2).toFixed(1)}`; };
          const end = (sign: number) => onPage(slideSeat!.at.clone().addScaledVector(slideSeat!.dir, sign * RINGED_ARROW_TIP * size));
          canvas.dataset.slideArrow = `${onPage(slideSeat.at)}:${end(1)}:${end(-1)}`;
        } else delete canvas.dataset.slideArrow;
      } else { delete canvas.dataset.turnHandles; delete canvas.dataset.turnCenter; delete canvas.dataset.turnKind; delete canvas.dataset.slideArrow; }
      renderViewHelper(renderer, viewHelper);
      still = moved || viewHelper.animating ? 0 : still + 1;
      // Each new sample kicks the renderer. With a stationary camera a second
      // identical draw would only spend GPU time between samples.
      if (still > (sampledFrame && !lookFrom ? 0 : STILL_FRAMES)) {
        running = false;
        return;
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  // A test sets data-look-from after the view has settled. The loop has already stopped, so wake it.
  new MutationObserver(() => { if (canvas.dataset.lookFrom || canvas.dataset.projectLocal) kick(); }).observe(canvas, { attributes: true, attributeFilter: ["data-look-from", "data-project-local"] });
  controls.addEventListener("change", kick);
  controls.addEventListener("start", kick);
  new ResizeObserver(() => resize()).observe(canvas);

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(width, height, false);
    outline.resize();
    if (!framed && box && rect.width > 0) {
      framed = true;
      frameAll();
    }
    kick();
  }

  // --- Move's handles: an arrow, a square or a ring on the selected part. What it does is on the handle, and nothing else moves.
  /** `from`: where the press lies along the arrow, or its place in the plane. `follow`: a ring's degrees for a place of the pointer. */
  let grip: { pointer: number; handle: MoveHandle; object: string; x: number; y: number; pivot: THREE.Vector3; axes: THREE.Vector3[]; plane: THREE.Plane; from: THREE.Vector3; started: boolean; push: boolean; follow?: (x: number, y: number) => number; typed: string | null; ev: { x: number; y: number; shift: boolean; alt: boolean } } | null = null;
  let hovered: MoveHandle | null = null;
  const readout = document.createElement("div");
  readout.className = "move-readout";
  readout.hidden = true;
  canvas.parentElement!.append(readout);
  /**
   * The handle under the pointer. An arrow comes first, then a ring's letter, a square, and the ring itself. The middle is
   * the part's own, to drag it by: seen along an axis, two rings cross there.
   */
  function handleAt(x: number, y: number): MoveHandle | null {
    rayAt(x, y);
    const rect = canvas.getBoundingClientRect(), at = mover.spec && new THREE.Vector3(...mover.spec.pivot).project(camera);
    const middle = !!at && Math.hypot(rect.left + ((at.x + 1) * rect.width) / 2 - x, rect.top + ((1 - at.y) * rect.height) / 2 - y) < RINGED_ARROW_FROM * arrowUnitPx(rect.width, rect.height);
    const inner = mover.pick(raycaster), ring = !sceneGrab || inner?.kind === "arrow" ? undefined : rings.pick(x, y, inner || middle ? "grip" : undefined);
    return ring ? { kind: "ring", axis: ring.userData.axis as number } : inner;
  }
  function takeHandle(ev: PointerEvent): boolean {
    const handle = handleAt(ev.clientX, ev.clientY), spec = mover.spec;
    if (!handle || !spec) return false;
    const follow = handle.kind === "ring" ? rings.follow(gizmos.children[handle.axis]!, ev.clientX, ev.clientY) : undefined;
    const pivot = new THREE.Vector3(...spec.pivot), axes = spec.axes.map((axis) => new THREE.Vector3(...axis)), axis = axes[handle.axis]!;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(handle.kind === "arrow" ? slidePlane(axis) : axis, pivot), from = follow ? pivot : raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (!from || follow === null) return false;
    grip = { pointer: ev.pointerId, handle, object: spec.key, x: ev.clientX, y: ev.clientY, pivot, axes, plane, from, started: false, push: !!pushed?.(spec.key), ...(follow ? { follow } : {}), typed: null, ev: { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey, alt: ev.altKey } };
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    mover.light(handle, true);
    if (follow) rings.highlight(handle.axis, true);
    paintGuides();
    kick();
    ev.preventDefault();
    ev.stopImmediatePropagation();
    return true;
  }
  /** Where the pointer, or the typed number, has the part now. */
  function dragHandle(): void {
    if (!grip) return;
    const { handle, pivot, axes, plane, from, follow, ev } = grip, turned = follow?.(ev.x, ev.y);
    rayAt(ev.x, ev.y);
    const at = follow ? pivot.clone() : raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (!at) return;
    if (!grip.started) {
      if (grip.typed === null && Math.hypot(ev.x - grip.x, ev.y - grip.y) < 3) return;
      grip.started = true;
      if (grip.push) {
        if (reachCb?.({ phase: "start", object: grip.object, point: pivot.toArray() as [number, number, number] }) === false) return finishHandle(true);
      } else moveCb?.({ phase: "start", kind: follow ? "turn" : "move", object: grip.object });
    }
    const typed = grip.typed !== null && /\d/.test(grip.typed) ? Number.parseFloat(grip.typed) : null;
    if (turned !== undefined) {
      rings.setSnapping(ev.shift && typed === null);
      moveCb?.({ phase: "change", kind: "turn", axis: "xyz"[handle.axis] as MoveAxis, degrees: typed ?? turned, shift: ev.shift && typed === null });
      return;
    }
    // Along the arrow, or along the two sides of the square: whole millimetres with Shift.
    const ways = handle.kind === "arrow" ? [handle.axis] : [(handle.axis + 1) % 3, (handle.axis + 2) % 3], off = at.sub(from), delta = new THREE.Vector3();
    for (const way of ways) {
      const along = off.dot(axes[way]!);
      delta.addScaledVector(axes[way]!, typed !== null && handle.kind === "arrow" ? typed : ev.shift ? Math.round(along) : along);
    }
    if (grip.push) { reachCb?.({ phase: "change", target: pivot.clone().add(delta).toArray() as [number, number, number] }); return; }
    // Snapping goes along the model's axes. A part's own, turned out of them, has none.
    const square = ways.every((way) => Math.max(...axes[way]!.toArray().map(Math.abs)) > 0.9999);
    moveCb?.({ phase: "change", kind: "move", delta: delta.toArray() as [number, number, number], shift: false, alt: ev.alt || ev.shift || typed !== null || !square, screen: screenBasis(pivot), snap: ways.map((way) => "xyz"[axes[way]!.toArray().findIndex((v) => Math.abs(v) > 0.9)] as MoveAxis).filter(Boolean) });
  }
  function finishHandle(cancel: boolean): void {
    if (!grip) return;
    const { pointer, started, push, follow } = grip;
    grip = null;
    if (follow) endRing(!cancel);
    controls.enabled = true;
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    mover.light(null);
    readout.hidden = true;
    if (started && push) reachCb?.({ phase: cancel ? "cancel" : "end" });
    else if (started) moveCb?.({ phase: cancel ? "cancel" : "end" });
    paintGuides();
    kick();
  }
  function endRing(kept: boolean): void { rings.end(kept); rings.setSnapping(false); rings.highlight(-1); }
  /** How far the part has gone, beside the handle. A turn's degrees stand on its ring. */
  function placeReadout(): void {
    readout.hidden = !grip?.started || !!grip.follow || !mover.spec;
    if (readout.hidden) return;
    const { handle, pivot, axes, typed } = grip!, now = new THREE.Vector3(...mover.spec!.pivot), gone = now.clone().sub(pivot), ways = handle.kind === "arrow" ? [handle.axis] : [(handle.axis + 1) % 3, (handle.axis + 2) % 3];
    readout.textContent = typed !== null ? `${"XYZ"[handle.axis]} ${typed} mm` : ways.sort().map((way) => { const v = gone.dot(axes[way]!); return `${"XYZ"[way]} ${v < 0 ? "\u2212" : "+"}${Math.abs(v).toFixed(2)}`; }).join("  ") + " mm";
    readout.classList.toggle("is-typing", typed !== null);
    // Past the handle, on the side away from the part's middle.
    const middle = now.project(camera), x = ((middle.x + 1) * canvas.clientWidth) / 2, y = ((1 - middle.y) * canvas.clientHeight) / 2, held = mover.held() ?? [x, y], away = new THREE.Vector2(held[0] - x, held[1] - y);
    if (away.length() < 12) away.set(0, 1); else away.normalize();
    readout.style.transform = `translate(${(held[0] + away.x * (readout.offsetWidth / 2 + 24)).toFixed(1)}px, ${(held[1] + away.y * (readout.offsetHeight / 2 + 24)).toFixed(1)}px) translate(-50%, -50%)`;
  }
  canvas.addEventListener("pointermove", (ev) => {
    if (grip?.pointer === ev.pointerId) {
      grip.ev = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey, alt: ev.altKey };
      if (grip.typed === null) dragHandle();
      kick();
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    if (!mover.spec || ev.buttons) return;
    const over = handleAt(ev.clientX, ev.clientY);
    if (over?.kind === hovered?.kind && over?.axis === hovered?.axis) return;
    hovered = over;
    mover.light(over);
    if (sceneGrab) rings.highlight(over?.kind === "ring" ? over.axis : -1);
    canvas.style.cursor = over ? "grab" : "";
    paintGuides();
    kick();
  }, true);
  canvas.addEventListener("pointerleave", () => { if (hovered && !grip) { hovered = null; mover.light(null); canvas.style.cursor = ""; paintGuides(); kick(); } });
  canvas.addEventListener("pointerup", (ev) => {
    if (grip?.pointer !== ev.pointerId) return;
    finishHandle(false);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointercancel", (ev) => { if (grip?.pointer === ev.pointerId) finishHandle(true); }, true);
  // Held: Esc puts the part back, a number is the way or the angle, Enter keeps it.
  window.addEventListener("keydown", (ev) => {
    if (!grip || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta") return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === "Escape") return finishHandle(true);
    if (ev.key === "Enter") return finishHandle(false);
    if (ev.key === "Shift") { if (!ev.repeat) { grip.ev.shift = true; if (grip.started) dragHandle(); } return; }
    if (grip.handle.kind === "plane") return;
    const char = typedAngleChar(ev);
    let text = grip.typed;
    if (char !== null) text = (text ?? "") + char;
    else if (typedAngleMinus(ev)) text = text?.startsWith("-") ? text.slice(1) || null : "-" + (text ?? "");
    else if (ev.key === "Backspace" && text !== null) text = text.slice(0, -1) || null;
    else return;
    grip.typed = text;
    if (grip.follow) rings.typed(text);
    dragHandle();
    kick();
  }, true);
  window.addEventListener("keyup", (ev) => { if (grip && ev.key === "Shift") { grip.ev.shift = false; if (grip.started) dragHandle(); } }, true);

  // --- What the part lines up with, and what it runs into, while it is moved or a handle is pointed at.
  let meeting: HoverHit[] = [], meetTimer = 0, meetCost = 0;
  function paintGuides(): void {
    const spec = sceneMover, part = spec && sceneParts.find((one) => one.id === spec.key), about = grip?.handle ?? hovered, body = moveDrag?.kind === "move";
    if (!moveEnabled || !spec || !part) {
      guides.set(null);
      meeting = [];
      delete canvas.dataset.guides;
      return;
    }
    const others = sceneParts.filter((one) => one.id !== spec.key && !spec.rides.has(one.id) && one.positions.length >= 9);
    const on = [0, 1, 2].map((axis) => (body ? axis < 2 : about?.kind === "arrow" ? axis === about.axis : about?.kind === "plane" ? axis !== about.axis : false)), busy = body || !!about;
    clearTimeout(meetTimer);
    // The exact test of two meshes. Quick ones run with the drag, a slow one when the hand rests.
    if (!busy) meeting = []; else if (meetCost < 8) meet(); else meetTimer = window.setTimeout(() => { meet(); show(); kick(); }, 120);
    show();
    /** What it stands in is outlined and named. A way to that part means nothing then. */
    function show(): void {
      guides.set({ part: part!, others: others.filter((other) => !meeting.some((hit) => hit.id === other.id)), axes: body ? [[1, 0, 0], [0, 1, 0], [0, 0, 1]] : spec!.axes, on, floorZ: 0, into: meeting.map((hit) => hit.id) });
      canvas.dataset.guides = guides.said;
      if (meeting.length) { canvas.dataset.runsInto = meeting.map((hit) => hit.id).join(" "); needPairOutline(); } else delete canvas.dataset.runsInto;
    }
    function meet(): void {
      const start = performance.now(), box = posedBounds(part!.positions, part!.matrix);
      meeting = !box ? [] : others.filter((other) => {
        const its = posedBounds(other.positions, other.matrix);
        if (!its || [0, 1, 2].some((k) => its.min[k]! > box.max[k]! - 1e-3 || its.max[k]! < box.min[k]! + 1e-3)) return false;
        const met = interference({ positions: part!.positions, pose: part!.matrix }, { positions: other.positions, pose: other.matrix });
        return met.verdict === "crossing" || !!met.nested;
      }).flatMap((other) => { const matrixWorld = partMatrixWorld.get(other.id); return matrixWorld ? [{ id: other.id, positions: other.positions, matrixWorld }] : []; });
      meetCost = performance.now() - start;
    }
  }

  // Move: a drag on a part translates it on a horizontal plane; a right-drag turns it. A short press still picks.
  type MovePending = { pointer: number; x: number; y: number; button: number; object: string; point: THREE.Vector3; axis: MoveAxis };
  let pushed: ((id: string) => boolean) | null = null;
  let movePending: MovePending | null = null;
  let moveDrag: { pointer: number; kind: "move" | "turn"; object: string; point: THREE.Vector3; plane: THREE.Plane; axis: MoveAxis; x0: number; x: number; shift: boolean } | null = null;
  /** A turn grab's change: the degrees from where the current axis began, with Shift's snap shown on the rings. */
  const emitMoveTurn = () => {
    if (moveDrag?.kind !== "turn") return;
    rings.setSnapping(moveDrag.shift);
    moveCb?.({ phase: "change", kind: "turn", axis: moveDrag.axis, degrees: grabDegrees(moveDrag.x - moveDrag.x0), shift: moveDrag.shift });
  };
  const screenBasis = (at: THREE.Vector3): Screen => {
    const rect = canvas.getBoundingClientRect();
    const project = (point: THREE.Vector3) => {
      const v = point.clone().project(camera);
      return [(v.x * 0.5 + 0.5) * rect.width, (0.5 - v.y * 0.5) * rect.height] as [number, number];
    };
    const origin = project(at);
    const along = (x: number, y: number, z: number): [number, number] => {
      const point = project(at.clone().add(new THREE.Vector3(x, y, z)));
      return [point[0] - origin[0], point[1] - origin[1]];
    };
    return { x: along(1, 0, 0), y: along(0, 1, 0), z: along(0, 0, 1) };
  };
  function finishMove(cancel: boolean): void {
    const pending = movePending;
    const active = moveDrag;
    movePending = null;
    moveDrag = null;
    controls.enabled = true;
    if (active?.kind === "turn") endRing(!cancel);
    const pointer = active?.pointer ?? pending?.pointer;
    if (pointer !== undefined && canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    if (active) moveCb?.({ phase: cancel ? "cancel" : "end" });
    else if (pending && pending.button === 0 && !cancel) {
      canvas.dataset.picked = pending.object;
      pickCb?.(pending.object);
    }
  }
  canvas.addEventListener("pointerdown", (ev) => {
    if (!moveEnabled || moveDrag || movePending || grip || (ev.button !== 0 && ev.button !== 2)) return;
    if (viewHelperHit(viewHelper, canvas, ev)) return;
    if (ev.button === 0 && takeHandle(ev)) return;
    rayAt(ev.clientX, ev.clientY);
    const hit = raycaster.intersectObjects(group.children, false).find((row) => typeof row.object.userData.id === "string");
    // A part a joint holds is pushed: the handler below follows the hand, in the plane that faces the view.
    if (!hit || pushed?.(hit.object.userData.id as string)) return;
    movePending = { pointer: ev.pointerId, x: ev.clientX, y: ev.clientY, button: ev.button, object: hit.object.userData.id as string, point: hit.point.clone(), axis: "z" };
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (movePending && movePending.pointer === ev.pointerId && Math.hypot(ev.clientX - movePending.x, ev.clientY - movePending.y) > CLICK_PX) {
      const pending = movePending;
      movePending = null;
      const kind = pending.button === 2 ? "turn" : "move";
      moveDrag = { pointer: pending.pointer, kind, object: pending.object, point: pending.point, plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -pending.point.z), axis: pending.axis, x0: pending.x, x: ev.clientX, shift: ev.shiftKey };
      moveCb?.({ phase: "start", kind, object: pending.object });
    }
    if (!moveDrag || moveDrag.pointer !== ev.pointerId) return;
    if (moveDrag.kind === "turn") {
      moveDrag.x = ev.clientX;
      moveDrag.shift = ev.shiftKey;
      emitMoveTurn();
    } else {
      rayAt(ev.clientX, ev.clientY);
      const point = raycaster.ray.intersectPlane(moveDrag.plane, new THREE.Vector3());
      if (point) {
        moveCb?.({
          phase: "change",
          kind: "move",
          delta: [point.x - moveDrag.point.x, point.y - moveDrag.point.y, point.z - moveDrag.point.z],
          shift: ev.shiftKey,
          alt: ev.altKey,
          screen: screenBasis(moveDrag.point),
        });
      }
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  const endMovePointer = (ev: PointerEvent) => {
    if (moveDrag?.pointer === ev.pointerId || movePending?.pointer === ev.pointerId) {
      finishMove(false);
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };
  canvas.addEventListener("pointerup", endMovePointer, true);
  canvas.addEventListener("pointercancel", (ev) => {
    if (moveDrag?.pointer === ev.pointerId || movePending?.pointer === ev.pointerId) finishMove(true);
  }, true);
  canvas.addEventListener("contextmenu", (ev) => { if (moveEnabled) ev.preventDefault(); });
  window.addEventListener("keydown", (ev) => {
    if (!moveDrag && !movePending) return;
    if (ev.key === "Escape") {
      finishMove(true);
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    if (ev.key === "Shift" && moveDrag?.kind === "turn") {
      // Held Shift repeats; one change is enough.
      if (!ev.repeat) {
        moveDrag.shift = true;
        emitMoveTurn();
      }
      return;
    }
    const axis = ev.key.toLowerCase();
    if (axis !== "x" && axis !== "y" && axis !== "z") return;
    if (movePending) movePending.axis = axis;
    // A new axis turns from where the part stands now: its ring lights and its wedge starts at nought.
    if (moveDrag?.kind === "turn" && moveDrag.axis !== axis) {
      moveDrag.axis = axis;
      moveDrag.x0 = moveDrag.x;
      emitMoveTurn();
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  window.addEventListener("keyup", (ev) => {
    if (ev.key !== "Shift" || moveDrag?.kind !== "turn") return;
    moveDrag.shift = false;
    emitMoveTurn();
  }, true);

  // A click picks; a drag orbits. The press position tells them apart.
  const raycaster = new THREE.Raycaster();
  let press: { x: number; y: number; id: number } | null = null;
  /** A ring or arrow drag. `typed` holds digits typed during a ring drag (decision D5); while it does, they set the angle. */
  let turnDrag: { pointer: number; axis: number; handle: string; normal: THREE.Vector3; pivot: THREE.Vector3; total: number; emitted: number; typed: string | null; slide?: boolean; axisDir?: THREE.Vector3; startAlong?: number; follow?: (x: number, y: number) => number } | null = null;
  /** The part and joint kind the drawn handle belongs to: a drag ends when it changes. */
  let sceneHandle = "";
  /** The rings are Move's: its own handler presses them. */
  let sceneGrab = false;
  /** A plane that contains `axis` and faces the camera, so a drag along the arrow reads as millimetres. */
  const slidePlane = (axis: THREE.Vector3): THREE.Vector3 => {
    const view = camera.getWorldDirection(new THREE.Vector3());
    let side = new THREE.Vector3().crossVectors(axis, view);
    if (side.lengthSq() < 1e-8) {
      side = new THREE.Vector3().crossVectors(axis, camera.up);
      if (side.lengthSq() < 1e-8) side = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(1, 0, 0));
    }
    return new THREE.Vector3().crossVectors(axis, side).normalize();
  };
  const rayAt = (x: number, y: number) => {
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), camera);
  };
  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || !turnCb || !gizmos.children.length || sceneGrab) return;
    rayAt(ev.clientX, ev.clientY);
    const ring = gizmos.children[0]?.userData.slide
      ? raycaster.intersectObjects(gizmos.children, false)[0]?.object
      : rings.pick(ev.clientX, ev.clientY);
    if (!ring) return;
    const direction = (ring.userData.direction as THREE.Vector3).clone();
    const pivot = ring.userData.slide ? (ring.userData.pivot as THREE.Vector3).clone() : ring.position.clone();
    if (ring.userData.slide) {
      const normal = slidePlane(direction);
      const point = raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, pivot), new THREE.Vector3());
      if (!point) return;
      turnDrag = { pointer: ev.pointerId, axis: ring.userData.axis as number, handle: sceneHandle, normal, pivot, total: 0, emitted: 0, typed: null, slide: true, axisDir: direction, startAlong: point.sub(pivot).dot(direction) };
    } else {
      // The shared gizmo follows the pointer round the ring (edge-on, along its near arc) and begins the drag there.
      const follow = rings.follow(ring, ev.clientX, ev.clientY);
      if (!follow) return;
      turnDrag = { pointer: ev.pointerId, axis: ring.userData.axis as number, handle: sceneHandle, normal: direction, pivot, total: 0, emitted: 0, typed: null, follow };
      rings.highlight(turnDrag.axis, true);
    }
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    if (turnDrag.slide) paintSlide(true);
    canvas.dataset.turnActive = String(turnDrag.axis);
    turnCb({ phase: "start", axis: turnDrag.axis });
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (!turnDrag || turnDrag.pointer !== ev.pointerId) return;
    rayAt(ev.clientX, ev.clientY);
    if (turnDrag.slide && turnDrag.axisDir && turnDrag.startAlong !== undefined) {
      const point = raycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(turnDrag.normal, turnDrag.pivot), new THREE.Vector3());
      if (point) {
        const delta = point.sub(turnDrag.pivot).dot(turnDrag.axisDir) - turnDrag.startAlong;
        if (Math.abs(delta - turnDrag.emitted) > 1e-8) { turnDrag.emitted = delta; turnCb?.({ phase: "change", axis: turnDrag.axis, delta }); }
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    if (turnDrag.follow) turnDrag.total = turnDrag.follow(ev.clientX, ev.clientY);
    emitTurn(ev.shiftKey);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  /** Send a ring drag's total: the typed number if there is one, else the pointer's, snapped while Shift is held. */
  const emitTurn = (shift: boolean) => {
    if (!turnDrag || turnDrag.slide) return;
    rings.setSnapping(shift);
    // Until a digit is typed ("-" or "." alone), the pointer still leads.
    const typed = turnDrag.typed !== null && /\d/.test(turnDrag.typed) ? Number.parseFloat(turnDrag.typed) : null;
    const target = typed !== null && Number.isFinite(typed) ? rings.typedTurn(typed) : shift ? rings.snap(turnDrag.total) : turnDrag.total;
    rings.update(target);
    if (Math.abs(target - turnDrag.emitted) > 1e-8) { turnDrag.emitted = target; turnCb?.({ phase: "change", axis: turnDrag.axis, delta: target }); }
  };
  /** End a drag: kept (let go, Enter) leaves one undo step; not kept (Esc) puts the joint back and leaves none. */
  const finishTurn = (kept: boolean, ev?: PointerEvent) => {
    if (!turnDrag) return;
    const { axis, pointer } = turnDrag;
    const wasSlide = !!turnDrag.slide;
    turnDrag = null;
    delete canvas.dataset.turnActive;
    controls.enabled = true;
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    if (wasSlide) {
      if (ev) rayAt(ev.clientX, ev.clientY);
      paintSlide(!!ev && !!raycaster.intersectObjects(gizmos.children, false)[0]?.object.userData.slide);
    } else {
      rings.end(kept);
      rings.highlight(-1);
    }
    turnCb?.({ phase: kept ? "end" : "cancel", axis });
  };
  const endTurn = (ev: PointerEvent) => {
    if (!turnDrag || turnDrag.pointer !== ev.pointerId) return;
    finishTurn(true, ev);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  canvas.addEventListener("pointerup", endTurn, true);
  // A pointer the system took away (a pen lifted out of range, capture lost) is no choice to keep: put the drag back.
  canvas.addEventListener("pointercancel", (ev) => {
    if (!turnDrag || turnDrag.pointer !== ev.pointerId) return;
    finishTurn(false);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  // While a ring or arrow is held: Esc puts it back, Shift snaps at once, and digits set the angle, Enter keeps it
  // (decision D5). No other key acts mid-drag, so a shortcut cannot leave a drag half done.
  window.addEventListener("keydown", (ev) => {
    if (!turnDrag || ev.key === "Control" || ev.key === "Alt" || ev.key === "Meta") return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.key === "Escape") { finishTurn(false); return; }
    if (turnDrag.slide) return;
    if (ev.key === "Shift") { if (!ev.repeat) emitTurn(true); return; }
    if (ev.key === "Enter") { emitTurn(ev.shiftKey); finishTurn(true); return; }
    let text = turnDrag.typed;
    const char = typedAngleChar(ev);
    if (char !== null) text = (text ?? "") + char;
    else if (typedAngleMinus(ev)) text = text?.startsWith("-") ? text.slice(1) || null : "-" + (text ?? "");
    else if (ev.key === "Backspace" && text !== null) text = text.slice(0, -1) || null;
    else return;
    turnDrag.typed = text;
    rings.typed(text);
    emitTurn(ev.shiftKey);
  }, true);
  window.addEventListener("keyup", (ev) => {
    if (turnDrag && !turnDrag.slide && ev.key === "Shift") emitTurn(false);
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (sceneGrab) return;
    if (!turnDrag && gizmos.children.length && !gizmos.children[0]!.userData.slide) {
      const ring = ev.buttons ? undefined : rings.pick(ev.clientX, ev.clientY);
      rings.highlight(ring?.userData.axis ?? -1);
      return;
    }
    if (turnDrag || !gizmos.children.some((child) => child.userData.slide)) {
      if (!turnDrag && slideHot) paintSlide(false);
      return;
    }
    rayAt(ev.clientX, ev.clientY);
    paintSlide(!!raycaster.intersectObjects(gizmos.children, false)[0]?.object.userData.slide);
  });
  canvas.addEventListener("pointerleave", () => {
    if (!turnDrag && canvas.dataset.turnHover !== undefined) rings.highlight(-1);
  });
  let reachDrag: { pointer: number; plane: THREE.Plane } | null = null;
  // Esc takes a push back and stays in Move, as it does for any other Move drag.
  window.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape" || !reachDrag || !moveEnabled) return;
    finishReach(true);
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointerdown", (ev) => {
    const pushing = !reachEnabled && moveEnabled;
    if (!(reachEnabled || pushing) || !(ev.button === 0 || (pushing && ev.button === 2)) || !reachCb) return;
    if (pushing && (moveDrag || movePending || viewHelperHit(viewHelper, canvas, ev))) return;
    rayAt(ev.clientX, ev.clientY);
    const markHit = pushing ? undefined : raycaster.intersectObjects(marks.children, false).find((row) => typeof row.object.userData.plant === "number");
    if (markHit) {
      plantMarkCb?.(markHit.object.userData.plant as number);
      ev.preventDefault(); ev.stopImmediatePropagation();
      return;
    }
    const hit = raycaster.intersectObjects(group.children, false).find((row) => typeof row.object.userData.id === "string");
    if (!hit) return;
    if (pushing && !pushed?.(hit.object.userData.id as string)) return;
    const point = hit.point.clone();
    const accepted = reachCb({ phase: "start", object: hit.object.userData.id as string, point: point.toArray() as [number, number, number] });
    if (accepted === false) return;
    const normal = camera.getWorldDirection(new THREE.Vector3());
    reachDrag = { pointer: ev.pointerId, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point) };
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointermove", (ev) => {
    if (!reachDrag || reachDrag.pointer !== ev.pointerId) return;
    rayAt(ev.clientX, ev.clientY);
    const point = raycaster.ray.intersectPlane(reachDrag.plane, new THREE.Vector3());
    if (point) reachCb?.({ phase: "change", target: point.toArray() as [number, number, number] });
    ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  function finishReach(cancel: boolean): void {
    if (!reachDrag) return;
    const pointer = reachDrag.pointer;
    reachDrag = null;
    controls.enabled = true;
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    reachCb?.({ phase: cancel ? "cancel" : "end" });
  }
  canvas.addEventListener("pointerup", (ev) => {
    if (!reachDrag || reachDrag.pointer !== ev.pointerId) return;
    finishReach(false); ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointercancel", (ev) => {
    if (!reachDrag || reachDrag.pointer !== ev.pointerId) return;
    finishReach(true); ev.preventDefault(); ev.stopImmediatePropagation();
  }, true);
  canvas.addEventListener("pointerdown", (ev) => {
    if (viewHelperHit(viewHelper, canvas, ev)) {
      kick();
      return;
    }
    press = ev.button === 0 ? { x: ev.clientX, y: ev.clientY, id: ev.pointerId } : null;
  });
  function hitObjectId(hit: THREE.Intersection | undefined): string | null {
    if (!hit) return null;
    if (typeof hit.object.userData.id === "string") return hit.object.userData.id;
    const ids = hit.object.userData.instanceIds as string[] | undefined;
    if (ids && hit.instanceId !== undefined && hit.instanceId >= 0 && hit.instanceId < ids.length) return ids[hit.instanceId] ?? null;
    return null;
  }

  canvas.addEventListener("pointerup", (ev) => {
    const start = press;
    press = null;
    if (!start || start.id !== ev.pointerId || Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > CLICK_PX) return;
    rayAt(ev.clientX, ev.clientY);
    const hit = raycaster.intersectObjects(group.children, false).find((row) => hitObjectId(row) !== null);
    const id = hitObjectId(hit);
    canvas.dataset.picked = id ?? "";
    const attr = hit?.object instanceof THREE.Mesh ? hit.object.geometry.getAttribute("position") : null;
    const triangle: [number, number, number][] = [];
    if (hit && attr && hit.face) for (const index of [hit.face.a, hit.face.b, hit.face.c]) {
      const point = hit.object.localToWorld(new THREE.Vector3().fromBufferAttribute(attr, index));
      triangle.push(point.toArray() as [number, number, number]);
    }
    pickCb?.(id, hit ? { point: hit.point.toArray() as [number, number, number], ray: { origin: raycaster.ray.origin.toArray() as [number, number, number], direction: raycaster.ray.direction.toArray() as [number, number, number] }, shift: ev.shiftKey, triangle } : undefined);
  });

  // Reuse a single mask, painting each contour separately so a nested part still has an outline.
  let pairOutline: import("./hover-outline").HoverOutline | undefined;
  let pair: HoverHit[] = [];
  function outlineParts(ids: readonly string[] | null) {
    pair = [];
    delete canvas.dataset.collisionPair;
    for (const id of ids ?? []) {
      const part = sceneParts.find((p) => p.id === id);
      const matrixWorld = partMatrixWorld.get(id);
      if (part && matrixWorld) pair.push({ id, positions: part.positions, matrixWorld });
    }
    if (pair.length) needPairOutline();
    kick();
  }
  function needPairOutline(): void {
    if (!pairOutline) void import("./hover-outline").then(({ createHoverOutline }) => {
      pairOutline ??= createHoverOutline(scene, canvas, colors.amber);
      kick();
    });
  }

  /** The part under the pointer that a click would select, but for the selected one: its outline is drawn over everything. */
  // Keep the selected silhouette distinct from yellow hover and coral part shading.
  // Playback passes a null selection and offscreen captures never run these passes.
  const selection = hoverDrawer(scene, canvas, () => "#26e6ff", kick, "selection");
  const outline = hoverDrawer(scene, canvas, () => colors.hover, kick);
  const hover = mountHover({
    canvas,
    pick(x, y) {
      if (turnDrag || grip || handleAt(x, y) || (!sceneGrab && rings.pick(x, y))) return null;
      const hit = raycaster.intersectObjects(group.children, false).find((row) => hitObjectId(row) !== null);
      const id = hitObjectId(hit);
      if (!hit || id === null || id === sceneSelected) return null;
      const part = sceneParts.find((row) => row.id === id);
      return part ? { id, positions: part.positions, matrixWorld: partMatrixWorld.get(id) ?? hit.object.matrixWorld } : null;
    },
    draw: outline.draw,
  });

  function setTheme() {
    colors = themeColors();
    setClear();
    bedRef.setColors(hexToThree(colors.bed), hexToThree(colors.bedMinor), hexToThree(colors.line), hexToThree(colors.teal));
    const paint = (material: THREE.MeshStandardMaterial, color: string) => {
      material.color.setHex(hexToThree(color));
      material.emissive.setHex(hexToThree(color));
    };
    paint(materials.part, colors.context);
    paint(materials.selected, colors.pose);
    paint(materials.chain, colors.poseChain);
    paintGlass(glassMaterials.part, colors.context);
    paintGlass(glassMaterials.selected, colors.pose);
    paintGlass(glassMaterials.chain, colors.poseChain);
    pairOutline?.setColor(colors.amber);
    tintMover();
    for (const entry of ownMaterials.values()) paintOwn(entry);
    outline.recolor();
    paintHandle(slideMaterial, hexToThree(colors.pose), slideHot);
    setHaloTint(slideHalo, colors.stage);
    markLine.color.setHex(hexToThree(colors.pose));
    markBall.color.setHex(hexToThree(colors.pose));
    canvas.dataset.poseColor = colors.pose;
    kick();
  }
  setTheme();

  return {
    setScene,
    outlineParts,
    setBed(x, y, z) {
      bedRef.setSize(x, y, z);
      kick();
    },
    setTheme,
    setCamera,
    lookFrom,
    reveal,
    frameAll,
    resize,
    beginCapture(size, preset) {
      const offscreen = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      offscreen.setPixelRatio(1); offscreen.setSize(size, size, false);
      offscreen.outputColorSpace = renderer.outputColorSpace;
      offscreen.toneMapping = renderer.toneMapping;
      const fixedCamera = camera.clone(); fixedCamera.aspect = 1; fixedCamera.updateProjectionMatrix();
      if (preset) {
        const direction = new THREE.Vector3(...preset.direction);
        if (direction.lengthSq() < 1e-12) { offscreen.dispose(); throw new Error("The animation camera needs a nonzero direction."); }
        const up = new THREE.Vector3(...(preset.up ?? [0, 0, 1])).normalize();
        if (up.lengthSq() < 1e-12 || Math.abs(up.dot(direction.clone().normalize())) > 0.999) { offscreen.dispose(); throw new Error("The animation camera up must not point along its direction."); }
        const min = new THREE.Vector3(...preset.bounds.min), max = new THREE.Vector3(...preset.bounds.max);
        const centre = min.clone().add(max).multiplyScalar(0.5);
        const radius = Math.max(1, max.clone().sub(min).length() / 2);
        fixedCamera.up.copy(up);
        const distance = radius / Math.sin(THREE.MathUtils.degToRad(fixedCamera.fov / 2)) * 1.1;
        fixedCamera.position.copy(centre).add(direction.normalize().multiplyScalar(distance));
        fixedCamera.near = Math.max(0.01, distance - radius * 1.5); fixedCamera.far = distance + radius * 1.5 + 10;
        fixedCamera.lookAt(centre); fixedCamera.updateProjectionMatrix(); fixedCamera.updateMatrixWorld();
      }
      const pixels = document.createElement("canvas"); pixels.width = size; pixels.height = size;
      const context = pixels.getContext("2d", { willReadFrequently: true });
      if (!context) { offscreen.dispose(); throw new Error("Could not create an animation canvas."); }
      // The modal export renders this same scene through its fixed camera.
      // Keep the viewport on the chosen pose until capture ends.
      capturing = true;
      return {
        async frame(format) {
          offscreen.setClearColor(clearColor(), 1);
          offscreen.render(scene, fixedCamera);
          context.drawImage(offscreen.domElement, 0, 0);
          if (format === "png") {
            const blob = await new Promise<Blob | null>((resolve) => pixels.toBlob(resolve, "image/png"));
            if (!blob) throw new Error("Could not encode an animation frame.");
            return new Uint8Array(await blob.arrayBuffer());
          }
          const rgba = context.getImageData(0, 0, size, size).data, rgb = new Uint8Array(size * size * 3);
          for (let i = 0; i < size * size; i++) { rgb[i * 3] = rgba[i * 4]!; rgb[i * 3 + 1] = rgba[i * 4 + 1]!; rgb[i * 3 + 2] = rgba[i * 4 + 2]!; }
          return rgb;
        },
        dispose() { capturing = false; kick(); offscreen.dispose(); offscreen.forceContextLoss(); },
      };
    },
    onPick(cb) {
      pickCb = cb;
    },
    onTurn(cb) {
      turnCb = cb;
    },
    setReach(on) { reachEnabled = on; canvas.style.cursor = on ? "crosshair" : ""; kick(); },
    onReach(cb) { reachCb = cb; },
    onPlantMark(cb) { plantMarkCb = cb; },
    cancelReach() { finishReach(true); },
    setMove(on) {
      moveEnabled = on;
      if (!on) {
        finishHandle(true);
        hovered = null;
        canvas.style.cursor = "";
        finishMove(true);
        delete canvas.dataset.snap;
        delete canvas.dataset.snapTarget;
      } else {
        canvas.dataset.snap = "";
        canvas.dataset.snapTarget = "";
      }
      kick();
    },
    onMove(cb) { moveCb = cb; },
    cancelMove() { finishHandle(true); finishMove(true); },
    setPushed(cb) { pushed = cb; },
    getCameraState,
    onCameraChange(cb) {
      cameraChangeCb = cb;
    },
    setCovered(on) {
      if (covered === on) return;
      covered = on;
      setClear();
      kick();
    },
  };
}
