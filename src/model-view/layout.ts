/** Handle layout: screen boxes, the ghost's bounds, and the size and seat of each grip. */
import * as THREE from "three";
import { HANDLE_PX, handleSpan, standardArrow } from "./constants";
import { type DockSeat, HANDLE_HALO_PX, HANDLE_KNOB_PICK, type PxBox, arrowUnitPx, dockSeat, gizmoRadiusForPixels, segmentBoxDistance, segmentDistance } from "../gizmo-math";
import { ARROW_HEAD_LENGTH, RINGED_ARROW_TIP, arrowGeometry, handleMaterial, haloMaterial, haloMesh, paintHandle, setHaloPixels, setHaloTint } from "../gizmo-handle";
import type { ChipClear } from "../rotation-gizmo";
import type { DragHandle } from "../model-drag";
import type { ModelSolid } from "./types";
import { faceTable } from "../interact/face-table";
import type { ViewCtx } from "./ctx";

/** Where the section arrow's shaft starts off the plane, in arrow units, as Preview's does (../view3d.ts). */
const SECTION_ARROW_FOOT = 0.1;
/** Grips never stand closer than this on screen; the Model specs ask for 14 px. */
const GRIP_GAP_PX = 16;
/** How far a size knob on a ghost steps out at a time, and at most, to clear the other handles. */
const KNOB_STEP_PX = 4;
const KNOB_STEPS = 60;
/** How far a box over the view (the phone's readout and its chips) keeps from a handle on the ghost, in pixels. */
const COVER_GAP_PX = 8;
/** The boxes over the view that may come near a handle: the readout and its chips, over the view on the phone only. */
const VIEW_COVERS = ["#modelReadout", "#modelFitWarn", "#modelPaused"];

/** A drawn handle where the layout seated it: its direction and its size in world units. */
type LaidHandle = { part: ViewCtx["handleParts"][number]; dir: THREE.Vector3; size: number };

export function installLayout(ctx: ViewCtx): void {
  const { INSIDE, body, camera, canvas, context, controls, dockAt, ghosts, scene } = ctx;
  ctx.ghostBounds = ghostBounds;
  ctx.gripPoint = gripPoint;
  ctx.sizeHandles = sizeHandles;
  ctx.paintSectionArrow = paintSectionArrow;

  /** The section arrow's look: the inside colour, a transparent pass as the other Model handles, and its outline. */
  const sectionMat = handleMaterial(INSIDE, { transparent: true, opacity: 0.95 });
  const sectionHalo = haloMaterial(ctx.colors.stage, true);
  let sectionHot = false;
  let sectionTint = "";
  function paintSectionArrow(hot: boolean) {
    if (hot === sectionHot) return;
    sectionHot = hot;
    paintHandle(sectionMat, INSIDE, hot);
    // For a test: the arrow is drawn hot.
    canvas.dataset.sectionHot = hot ? "1" : "";
    ctx.kick();
  }

  /** The dock's seat for the canvas size it was worked out for: it changes only when the canvas does. */
  let seated: { width: number; height: number; seat: DockSeat } | null = null;
  /** The ghost's world box and face points. Rebuilt when the ghost is, and re-projected when only its pose changes. */
  let ghostCache: { serial: number; pose: number; centre: THREE.Vector3; min: THREE.Vector3; max: THREE.Vector3; faces: Map<string, THREE.Vector3> } | null = null;
  /** What `data-faces` was last written for, so a still view does not redo it. */
  let facesSolid: ModelSolid | null = null;
  /**
   * `data-faces` is there for a test to find a face by, and nothing in the app reads it. Writing it for a part of
   * thousands of faces is a string of 50–300 kB on every frame of an orbit, so it is written only when a driver runs
   * the page (Playwright, WebDriver), read once here.
   */
  const facesRead = typeof navigator !== "undefined" && navigator.webdriver === true;

  /** Docked handles share one screen-fixed seat. A feature handle stays on the solid. */
  /** Where the grey context and the open solid land on screen, each as `x,y,w,h` canvas pixels, so a test can click or compare them. */
  function publishScreenBoxes(width: number, height: number) {
    const contextText = context.children.length > 0 ? screenRect(new THREE.Box3().setFromObject(context), width, height) : null;
    if (contextText === null) delete canvas.dataset.contextScreen;
    else if (canvas.dataset.contextScreen !== contextText) canvas.dataset.contextScreen = contextText;
    const solidText = ctx.solidBox ? screenRect(new THREE.Box3(new THREE.Vector3(...ctx.solidBox.min), new THREE.Vector3(...ctx.solidBox.max)), width, height) : null;
    if (solidText === null) delete canvas.dataset.solidScreen;
    else if (canvas.dataset.solidScreen !== solidText) canvas.dataset.solidScreen = solidText;
  }

  /**
   * P1. Each face's centre on the canvas and its outward normal in model space: `index:x,y:nx,ny,nz`.
   * The centres and normals are read once per solid; the text is redone only when the camera, the pose or the canvas changed.
   * Only under a test's driver: see `facesRead`.
   */
  function publishFaces(width: number, height: number) {
    if (!facesRead || !ctx.faceDrag || !ctx.solid) {
      ctx.facesKey = "";
      if (canvas.dataset.faces) delete canvas.dataset.faces;
      return;
    }
    body.updateMatrixWorld(true);
    const key = `${width},${height};${camera.matrixWorld.elements.join(",")};${camera.projectionMatrix.elements.join(",")};${body.matrixWorld.elements.join(",")}`;
    if (facesSolid === ctx.solid && key === ctx.facesKey) return;
    facesSolid = ctx.solid;
    ctx.facesKey = key;
    const parts: string[] = [];
    const world = new THREE.Vector3();
    const normal = new THREE.Vector3();
    for (const [face, row] of faceTable(ctx.solid.positions, ctx.solid.triangles)) {
      world.set(...row.centre);
      body.localToWorld(world);
      const p = world.project(camera);
      const x = Math.round((p.x * 0.5 + 0.5) * width);
      const y = Math.round((-p.y * 0.5 + 0.5) * height);
      normal.set(...(row.normal ?? [0, 0, 1])).transformDirection(body.matrixWorld);
      parts.push(`${face}:${x},${y}:${normal.x.toFixed(3)},${normal.y.toFixed(3)},${normal.z.toFixed(3)}`);
    }
    const text = parts.join(" ");
    if (canvas.dataset.faces !== text) canvas.dataset.faces = text;
  }

  function screenRect(box: THREE.Box3, width: number, height: number): string {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const p = new THREE.Vector3(x, y, z).project(camera);
          minX = Math.min(minX, (p.x * 0.5 + 0.5) * width);
          maxX = Math.max(maxX, (p.x * 0.5 + 0.5) * width);
          minY = Math.min(minY, (-p.y * 0.5 + 0.5) * height);
          maxY = Math.max(maxY, (-p.y * 0.5 + 0.5) * height);
        }
      }
    }
    return [minX, minY, maxX - minX, maxY - minY].map(Math.round).join(",");
  }

  function canvasPoint(point: THREE.Vector3, width: number, height: number): { x: number; y: number } {
    const mark = point.clone().project(camera);
    return { x: (mark.x * 0.5 + 0.5) * width, y: (-mark.y * 0.5 + 0.5) * height };
  }

  /** World box of the ghost. The walk runs once per ghost, not once per frame. */
  function ghostBounds(): { centre: THREE.Vector3; min: THREE.Vector3; max: THREE.Vector3 } | null {
    if (ghosts.children.length === 0) {
      ghostCache = null;
      return null;
    }
    if (ghostCache?.serial === ctx.ghostSerial && ghostCache.pose === ctx.ghostPose) return ghostCache;
    ghosts.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(ghosts);
    if (box.isEmpty()) {
      ghostCache = null;
      return null;
    }
    ghostCache = { serial: ctx.ghostSerial, pose: ctx.ghostPose, centre: box.getCenter(new THREE.Vector3()), min: box.min.clone(), max: box.max.clone(), faces: new Map() };
    return ghostCache;
  }

  /** The ghost's centre, its screen box, and whether its centre is on the canvas. */
  function readGhost(width: number, height: number): { centre: THREE.Vector3; hits: boolean; screen: string } | null {
    const box = ghostBounds();
    if (!box) return null;
    const centre = box.centre;
    const xs: number[] = [];
    const ys: number[] = [];
    const corner = new THREE.Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const at = canvasPoint(corner.set(x, y, z), width, height);
          xs.push(at.x);
          ys.push(at.y);
        }
      }
    }
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const mid = canvasPoint(centre, width, height);
    return {
      centre,
      hits: mid.x >= 8 && mid.x <= width - 8 && mid.y >= 8 && mid.y <= height - 8,
      screen: [minX, minY, maxX - minX, maxY - minY].map((value) => Math.round(value)).join(","),
    };
  }

  /** The centre of the ghost's face that `dir` points at: the supporting plane through the centre. */
  function facePoint(centre: THREE.Vector3, dir: THREE.Vector3): THREE.Vector3 {
    const axis = dir.clone().normalize();
    const key = `${axis.x.toFixed(5)},${axis.y.toFixed(5)},${axis.z.toFixed(5)}`;
    const known = ghostCache?.faces.get(key);
    if (known) return known.clone();
    let half = 0;
    const vertex = new THREE.Vector3();
    ghosts.traverse((obj) => {
      const geometry = (obj as THREE.Mesh).geometry;
      const attr = geometry?.getAttribute?.("position");
      if (!attr) return;
      obj.updateWorldMatrix(true, false);
      for (let i = 0; i < attr.count; i += 1) {
        vertex.fromBufferAttribute(attr, i).applyMatrix4(obj.matrixWorld);
        half = Math.max(half, vertex.sub(centre).dot(axis));
      }
    });
    const at = centre.clone().addScaledVector(axis, Math.max(half, 0));
    ghostCache?.faces.set(key, at.clone());
    return at;
  }

  function sizeHandles() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    publishScreenBoxes(width, height);
    publishFaces(width, height);
    camera.updateMatrixWorld();
    // The rings keep one size on screen (./rings.ts). Arrows inside them keep one too, the rings' smallest radius,
    // whatever size the rings are drawn at: the same arrow as Prepare's.
    ctx.rings.resize();
    const unitPx = arrowUnitPx(width, height);
    const needsGhost = ctx.drawnHandles().some((part) => part.handle.seat.at === "ghost");
    const ghostNow = needsGhost ? readGhost(width, height) : null;
    // A ghost smaller than its handles keeps them: they reach past it, as Prepare's arrows reach past a small part.
    const ghostHits = ghostNow != null && ghostNow.hits;
    // A unit of `arrowUnitPx` at the ghost's depth: its arrows and knobs keep one size on screen whatever its size.
    const ghostSize = ghostHits && ghostNow
      ? gizmoRadiusForPixels(-ghostNow.centre.clone().applyMatrix4(camera.matrixWorldInverse).z, camera.fov, height, unitPx, camera.zoom)
      : 0;
    if (ghostNow) canvas.dataset.ghostScreen = ghostNow.screen;
    else delete canvas.dataset.ghostScreen;
    // The rings' grips and their pivot, under their handles' ids, as the other handles publish theirs.
    const rings = ctx.ringEntries(width, height);
    let placed = place(ghostHits);
    if (ghostHits) {
      clearGhostKnobs(placed.laid, rings.grips, width, height);
      // A box over the view (the phone's readout and its chips) never covers a handle: where one would come near a
      // handle on the ghost, the handles take the dock, which keeps clear of those boxes.
      if (coversGhostHandle(placed.laid, viewCovers(), width, height)) placed = place(false);
    }
    const { laid, dock } = placed;
    if (dock) {
      if (canvas.dataset.gizmoAt !== dock.at) canvas.dataset.gizmoAt = dock.at;
      if (canvas.dataset.dockPx !== dock.px) canvas.dataset.dockPx = dock.px;
    } else {
      delete canvas.dataset.gizmoAt;
      delete canvas.dataset.dockPx;
    }
    const grips: string[] = [];
    const seats: string[] = [];
    const clear: ChipClear[] = [];
    for (const { part, dir, size } of laid) {
      // The outline's width in handle units, from the pixels one unit spans where the handle stands.
      const partPx = size / gizmoRadiusForPixels(camera.position.distanceTo(part.root.position), camera.fov, height, 1, camera.zoom);
      setHaloPixels(part.halo, partPx);
      // Its shape on screen, which the rings' glyph chip keeps clear of.
      part.screen = shapeOf(part.handle, part.root.position, dir, size, partPx, width, height);
      clear.push(part.screen);
      const seatAt = canvasPoint(part.root.position, width, height);
      seats.push(`${part.handle.id}:${Math.round(seatAt.x)},${Math.round(seatAt.y)}`);
      const at = gripPoint(part.handle, part.root.position, size).project(camera);
      grips.push(`${part.handle.id}:${Math.round((at.x * 0.5 + 0.5) * width)},${Math.round((-at.y * 0.5 + 0.5) * height)}`);
    }
    ctx.rings.keepClear(clear);
    grips.push(...rings.grips);
    seats.push(...rings.seats);
    const seatText = seats.join(" ");
    if (canvas.dataset.handleSeat !== seatText) canvas.dataset.handleSeat = seatText;
    const text = grips.join(" ");
    if (canvas.dataset.handles !== text) canvas.dataset.handles = text;
    if (ctx.aspectNow) {
      ctx.placeAspectLabel();
      // The sample is for a still view. Raycasting the solid on every drag frame dominates the frame.
      if (!ctx.drag) ctx.publishAspectSample();
    } else if (canvas.dataset.aspectSample) delete canvas.dataset.aspectSample;
    // --- A10. The section arrow: the standard arrow on the plane, one size on screen (docs/plan-rotation-gizmo.md, rule 5).
    if (ctx.sectionPlaneWorld) {
      if (!ctx.sectionArrow) {
        const built = arrowGeometry(SECTION_ARROW_FOOT, RINGED_ARROW_TIP);
        const body = new THREE.Mesh(built.body, sectionMat);
        body.renderOrder = 7;
        body.frustumCulled = false;
        body.raycast = () => undefined;
        ctx.sectionArrow = new THREE.Group();
        ctx.sectionArrow.add(haloMesh(built.halo, sectionHalo, 7), body);
        scene.add(ctx.sectionArrow);
      }
      if (sectionTint !== ctx.colors.stage) {
        sectionTint = ctx.colors.stage;
        setHaloTint(sectionHalo, sectionTint);
      }
      const { origin, normal } = ctx.sectionPlaneWorld;
      const size = gizmoRadiusForPixels(-origin.clone().applyMatrix4(camera.matrixWorldInverse).z, camera.fov, height, unitPx, camera.zoom);
      ctx.sectionArrow.position.copy(origin);
      ctx.sectionArrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      ctx.sectionArrow.scale.setScalar(size);
      ctx.sectionArrow.visible = true;
      setHaloPixels(sectionHalo, unitPx);
      // Where the pick reaches: the arrow's tip.
      ctx.sectionArrowLength = size * RINGED_ARROW_TIP;
      const head = origin.clone().addScaledVector(normal, size * (RINGED_ARROW_TIP - ARROW_HEAD_LENGTH / 2));
      const at = head.clone().project(camera);
      const handle = `${Math.round((at.x * 0.5 + 0.5) * width)} ${Math.round((-at.y * 0.5 + 0.5) * height)}`;
      if (canvas.dataset.sectionHandle !== handle) canvas.dataset.sectionHandle = handle;
      // For a test: the arrow's foot (on the plane) and tip, in canvas pixels.
      const foot = canvasPoint(origin, width, height);
      const tip = canvasPoint(origin.clone().addScaledVector(normal, size * RINGED_ARROW_TIP), width, height);
      const arrowText = `${foot.x.toFixed(1)},${foot.y.toFixed(1)}:${tip.x.toFixed(1)},${tip.y.toFixed(1)}`;
      if (canvas.dataset.sectionArrow !== arrowText) canvas.dataset.sectionArrow = arrowText;
    } else if (ctx.sectionArrow) {
      ctx.sectionArrow.visible = false;
      delete canvas.dataset.sectionHandle;
      delete canvas.dataset.sectionArrow;
    }

    /**
     * Seats every drawn handle: those of a ghost on it when `onGhost`, else on the dock. Also where the dock stands
     * on the canvas and its size, when a handle uses it.
     */
    function place(onGhost: boolean): { laid: LaidHandle[]; dock: { at: string; px: string } | null } {
      const wantsDock = ctx.handleParts.some((part) => {
        const seat = part.handle.seat;
        return seat.at === "dock" || (seat.at === "ghost" && !onGhost);
      });
      let dockSize = 0;
      let dock: { at: string; px: string } | null = null;
      if (wantsDock) {
        if (seated?.width !== width || seated.height !== height) seated = { width, height, seat: dockSeat(width, height, camera.fov, HANDLE_PX) };
        const { ndcX, ndcY, handlePx } = seated.seat;
        dockAt.set(ndcX, ndcY, controls.target.clone().project(camera).z).unproject(camera);
        dockSize = gizmoRadiusForPixels(camera.position.distanceTo(dockAt), camera.fov, height, handlePx, camera.zoom);
        const mark = canvasPoint(dockAt, width, height);
        dock = { at: `${Math.round(mark.x)},${Math.round(mark.y)}`, px: String(handlePx) };
      }
      const seatsNow: LaidHandle[] = [];
      for (const part of ctx.drawnHandles()) {
        const seat = part.handle.seat;
        const dir = new THREE.Vector3(...part.handle.dir).normalize();
        let size = dockSize;
        if (seat.at === "ghost" && onGhost && ghostNow) {
          // On the ghost's centre, or a size knob a constant few pixels out past the face it pulls.
          const at = seat.role === "face" ? facePoint(ghostNow.centre, dir) : ghostNow.centre.clone();
          if (seat.role === "face") at.addScaledVector(dir, HANDLE_KNOB_PICK * ghostSize);
          part.root.position.copy(at);
          size = ghostSize;
        } else if (seat.at === "feature") {
          part.root.position.set(...seat.origin);
          // Inside the rings, as Prepare's arrows are, sized by the depth the rings are sized by.
          size = standardArrow(part.handle)
            ? gizmoRadiusForPixels(-part.root.position.clone().applyMatrix4(camera.matrixWorldInverse).z, camera.fov, height, unitPx, camera.zoom)
            : gizmoRadiusForPixels(camera.position.distanceTo(part.root.position), camera.fov, height, HANDLE_PX, camera.zoom);
        } else {
          const reach = seat.at === "dock" ? seat.reach : seat.fallback;
          part.root.position.copy(dockAt).addScaledVector(dir, reach * dockSize);
        }
        part.root.scale.setScalar(size);
        seatsNow.push({ part, dir, size });
      }
      return { laid: seatsNow, dock };
    }
  }

  /** A handle's shape on screen: its axis from foot to tip, and its half-width with the outline, in canvas pixels. */
  function shapeOf(handle: DragHandle, at: THREE.Vector3, dir: THREE.Vector3, size: number, partPx: number, width: number, height: number): ChipClear {
    const span = handleSpan(handle);
    const foot = canvasPoint(at.clone().addScaledVector(dir, span.from * size), width, height);
    const end = canvasPoint(at.clone().addScaledVector(dir, span.tip * size), width, height);
    return { a: [foot.x, foot.y], b: [end.x, end.y], r: span.half * partPx + HANDLE_HALO_PX };
  }

  /**
   * The boxes over the view, in canvas pixels: the readout and its chips where they sit over it (the phone's foot).
   * Elsewhere they are in the status line, outside the view, and nothing is measured.
   */
  function viewCovers(): PxBox[] {
    const host = canvas.parentElement;
    if (!host) return [];
    const nodes = VIEW_COVERS.map((id) => host.querySelector<HTMLElement>(id)).filter((node): node is HTMLElement => node != null);
    if (!nodes.length) return [];
    const frame = canvas.getBoundingClientRect();
    const boxes: PxBox[] = [];
    for (const node of nodes) {
      const box = node.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      boxes.push({ left: box.left - frame.left, top: box.top - frame.top, right: box.right - frame.left, bottom: box.bottom - frame.top });
    }
    return boxes;
  }

  /** Whether a box over the view comes within `COVER_GAP_PX` of a handle seated on the ghost. */
  function coversGhostHandle(laid: LaidHandle[], covers: PxBox[], width: number, height: number): boolean {
    if (!covers.length) return false;
    for (const { part, dir, size } of laid) {
      if (part.handle.seat.at !== "ghost") continue;
      const partPx = size / gizmoRadiusForPixels(camera.position.distanceTo(part.root.position), camera.fov, height, 1, camera.zoom);
      const shape = shapeOf(part.handle, part.root.position, dir, size, partPx, width, height);
      if (covers.some((box) => segmentBoxDistance(shape.a, shape.b, box) < shape.r + COVER_GAP_PX)) return true;
    }
    return false;
  }

  /**
   * A ghost's size knobs at the standard size can land on an arrow or by another grip, on a small ghost most. Each
   * steps out along its own direction until its grip is `GRIP_GAP_PX` from every other grip and clear of every arrow,
   * rather than shrinking: the handles keep one size on screen.
   */
  function clearGhostKnobs(laid: LaidHandle[], ringGrips: string[], width: number, height: number): void {
    const fixed: { x: number; y: number }[] = ringGrips.map((entry) => {
      const [x, y] = entry.slice(entry.lastIndexOf(":") + 1).split(",").map(Number);
      return { x: x!, y: y! };
    });
    const arrows: ChipClear[] = [];
    for (const { part, dir, size } of laid) {
      if (part.handle.look !== "arrow") continue;
      const grip = canvasPoint(gripPoint(part.handle, part.root.position, size), width, height);
      fixed.push(grip);
      const partPx = size / gizmoRadiusForPixels(camera.position.distanceTo(part.root.position), camera.fov, height, 1, camera.zoom);
      arrows.push(shapeOf(part.handle, part.root.position, dir, size, partPx, width, height));
    }
    const knobs = laid.filter(({ part }) => part.handle.look !== "arrow");
    knobs.forEach((knob, i) => {
      const seat = knob.part.handle.seat;
      if (seat.at !== "ghost" || seat.role !== "face") return;
      const half = handleSpan(knob.part.handle).half * arrowUnitPx(width, height) + HANDLE_HALO_PX;
      const others = () => [...fixed, ...knobs.filter((_, j) => j !== i).map((other) => canvasPoint(other.part.root.position, width, height))];
      const blocked = (at: { x: number; y: number }) =>
        others().some((p) => Math.hypot(p.x - at.x, p.y - at.y) < GRIP_GAP_PX)
        || arrows.some((arrow) => segmentDistance(at.x, at.y, arrow.a, arrow.b) < arrow.r + half + 2);
      const step = (KNOB_STEP_PX / arrowUnitPx(width, height)) * knob.size;
      let at = canvasPoint(knob.part.root.position, width, height);
      for (let n = 0; n < KNOB_STEPS && blocked(at); n += 1) {
        knob.part.root.position.addScaledVector(knob.dir, step);
        const next = canvasPoint(knob.part.root.position, width, height);
        // Seen end-on, a step does not move it on screen: no step will.
        if (Math.hypot(next.x - at.x, next.y - at.y) < 0.5) break;
        at = next;
      }
    });
  }

  /** Where a pointer grabs a handle: an arrow's head, or a knob or dot itself. Rings are the shared gizmo's (./rings.ts). */
  function gripPoint(handle: DragHandle, at: THREE.Vector3, size: number): THREE.Vector3 {
    const origin = at.clone();
    if (handle.look !== "arrow") return origin;
    return origin.addScaledVector(new THREE.Vector3(...handle.dir).normalize(), (handleSpan(handle).tip - ARROW_HEAD_LENGTH / 2) * size);
  }
}
