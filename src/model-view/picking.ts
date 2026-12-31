/** Picking: face and edge hits, hover, object picking, section probes, and surface points for Measure. */
import * as THREE from "three";
import { EDGE_PX } from "./constants";
import type { FaceHit, FacePointer, ModelPick, ModelSolid } from "./types";
import { type ScreenEdges, nearestEdge, projectEdges } from "./edge-screen";
import { MEASURE_KIND_LABEL, type MeasureKind } from "../measure-snap";
import { type Vec3, lineParam } from "../model-drag";
import { featureAtHit } from "../measure-feature";
import { segmentDistance } from "./helpers";
import type { ViewCtx } from "./ctx";
import { hoverDrawer, mountHover } from "../hover";

export function installPicking(ctx: ViewCtx): void {
  const { body, camera, canvas, context, controls, pointer, posed, projected, raycaster, snapMark, snapMarkText } = ctx;
  ctx.beginFace = beginFace;
  ctx.faceEvent = faceEvent;
  ctx.faceHit = faceHit;
  ctx.finishFace = finishFace;
  ctx.greyHit = greyHit;
  ctx.objectAt = objectAt;
  ctx.solidAt = solidAt;
  ctx.pickAt = pickAt;
  ctx.pickEdge = pickEdge;
  ctx.sectionHit = sectionHit;
  ctx.sectionTravel = sectionTravel;
  ctx.setHover = setHover;
  ctx.showSnapMark = showSnapMark;
  ctx.surfacePoint = surfacePoint;


  /** P1. The face under the pointer, with the hit in model space and in the solid's frame. */
  function faceHit(ev: PointerEvent): FaceHit | null {
    if (!ctx.mesh || !ctx.solid || ctx.mode !== "face") return null;
    ctx.rayAt(ev.clientX, ev.clientY);
    const hit = ctx.solidHit(raycaster.intersectObject(ctx.mesh, false));
    if (!hit || hit.faceIndex == null) return null;
    const face = ctx.solid.triangles[hit.faceIndex];
    if (face == null) return null;
    const point = hit.point;
    const local = posed.worldToLocal(point.clone());
    return { face, triangle: hit.faceIndex, point: [point.x, point.y, point.z], local: [local.x, local.y, local.z] };
  }

  function faceEvent(phase: FacePointer["phase"], ev: PointerEvent, hit: FaceHit | null): FacePointer {
    const ray = ctx.rayAt(ev.clientX, ev.clientY);
    return {
      phase,
      face: hit?.face ?? null,
      triangle: hit?.triangle ?? null,
      point: hit?.point ?? null,
      local: hit?.local ?? null,
      ray: { origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.direction.x, ray.direction.y, ray.direction.z] },
      alt: ev.altKey,
      ctrl: ev.ctrlKey || ev.metaKey,
      shift: ev.shiftKey,
      meta: ev.metaKey,
      x: ev.clientX,
      y: ev.clientY,
    };
  }

  /** P1. Take the press when it lands on a face. False leaves the press for a handle or the orbit. */
  function beginFace(ev: PointerEvent, onArrow = false): boolean {
    if (!ctx.faceDrag || ctx.mode !== "face" || ev.button !== 0) return false;
    // A press on the arrow grabs the face it sits on, as a press on an edge grabs that.
    const hit = (onArrow ? ctx.seatHit : null) ?? faceHit(ev);
    if (!hit) return false;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    controls.enabled = false;
    canvas.setPointerCapture(ev.pointerId);
    ctx.faceDown = { x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId, moved: false, hit };
    ctx.faceCb(faceEvent("down", ev, hit));
    return true;
  }

  function finishFace(ev: PointerEvent) {
    const done = ctx.faceDown;
    ctx.faceDown = null;
    if (!done) return;
    controls.enabled = true;
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    const hit = faceHit(ev) ?? done.hit;
    if (ev.type === "pointercancel") ctx.faceCb(faceEvent("cancel", ev, hit));
    else if (done.moved) ctx.faceCb(faceEvent("up", ev, hit));
    else {
      ctx.faceCb(faceEvent("click", ev, hit));
      ctx.pickCb({ kind: "face", index: hit.face, at: hit.point }, ev.shiftKey, { x: ev.clientX, y: ev.clientY });
      const probed = ctx.stressHitLocal(ev.clientX, ev.clientY);
      if (probed) ctx.stressProbeCb(probed);
      setHover({ kind: "face", index: hit.face });
    }
    ctx.paintHandles();
  }

  function pickFace(ev: PointerEvent): ModelPick | null {
    if (!ctx.mesh) return null;
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hit = ctx.solidHit(raycaster.intersectObject(ctx.mesh, false));
    if (!hit || hit.faceIndex == null || !ctx.solid) return null;
    const face = ctx.solid.triangles[hit.faceIndex];
    if (face == null) return null;
    const point = hit.point;
    return { kind: "face", index: face, at: [point.x, point.y, point.z] };
  }

  function project(x: number, y: number, z: number, rect: DOMRect): { x: number; y: number; z: number } {
    projected.set(x, y, z);
    body.localToWorld(projected);
    projected.project(camera);
    return {
      x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
      z: projected.z,
    };
  }

  /** The edges on screen, and everything their place there was worked out from. */
  let screen: { solid: ModelSolid; key: number[]; held: ScreenEdges } | null = null;

  /**
   * The solid's edges as screen segments. Projected again only when the camera, the solid's pose, the canvas's place
   * and size, the section or the solid changed: a pointer moving over a still view projects nothing.
   */
  function edgesOnScreen(solid: ModelSolid, rect: DOMRect): ScreenEdges {
    body.updateWorldMatrix(true, false);
    // Exactly what `project` and `cutAwayLocal` read.
    const key = [rect.left, rect.top, rect.width, rect.height, ...camera.matrixWorldInverse.elements, ...camera.projectionMatrix.elements, ...body.matrixWorld.elements];
    for (const plane of ctx.sectionClip) key.push(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    if (screen && screen.solid === solid && screen.key.length === key.length && screen.key.every((value, i) => value === key[i])) return screen.held;
    // A seam is not an edge of the part: it is neither hovered nor picked (the MCP list keeps it, its index is unchanged).
    const seams = solid.seams && solid.seams.length > 0 ? new Set(solid.seams) : null;
    const held = projectEdges(
      solid.edges,
      seams,
      (points, at, out) => {
        const p = project(points[at]!, points[at + 1]!, points[at + 2]!, rect);
        out[0] = p.x;
        out[1] = p.y;
        out[2] = p.z;
      },
      // A segment the section hides wholly cannot be picked; one it crosses can, as its shown part is drawn.
      ctx.sectionClip.length > 0 ? cutAwayLocal : null,
      screen?.held,
    );
    screen = { solid, key, held };
    return held;
  }

  /**
   * The edge under the pointer that is in view. An edge the part itself hides is nearer the pointer often enough, under
   * the middle of a face above all, and is not the one meant. A click can still pick one where no other is near, unless
   * only what is `seen` counts, as for a drag.
   */
  function pickEdge(ev: PointerEvent, seen = false): ModelPick | null {
    if (!ctx.solid) return null;
    const held = edgesOnScreen(ctx.solid, canvas.getBoundingClientRect());
    const hidden = new Set<number>();
    let first: number | null = null;
    // Behind a face lie a few edges at most; after these the pointer is over a tangle, and nothing is offered.
    for (let tries = 0; tries < 8; tries += 1) {
      const index = nearestEdge(held, ev.clientX, ev.clientY, EDGE_PX, hidden);
      if (index == null) break;
      if (!edgeHidden(index, ev)) return { kind: "edge", index };
      first ??= index;
      hidden.add(index);
    }
    return first == null || seen ? null : { kind: "edge", index: first };
  }

  const edgeFrom = new THREE.Vector3();
  const edgeTo = new THREE.Vector3();
  const edgeSpot = new THREE.Vector3();

  /** The part lies in front of the edge, where the edge passes the pointer. */
  function edgeHidden(index: number, ev: PointerEvent): boolean {
    const edge = ctx.solid?.edges.find((row) => row.id === index);
    if (!edge || !ctx.mesh) return false;
    const ray = ctx.rayAt(ev.clientX, ev.clientY);
    let least = Infinity;
    const near = new THREE.Vector3();
    for (let i = 0; i + 5 < edge.points.length; i += 3) {
      edgeFrom.set(edge.points[i]!, edge.points[i + 1]!, edge.points[i + 2]!);
      edgeTo.set(edge.points[i + 3]!, edge.points[i + 4]!, edge.points[i + 5]!);
      body.localToWorld(edgeFrom);
      body.localToWorld(edgeTo);
      const gap = ray.distanceSqToSegment(edgeFrom, edgeTo, undefined, edgeSpot);
      if (gap < least) {
        least = gap;
        near.copy(edgeSpot);
      }
    }
    if (least === Infinity) return false;
    const at = near.clone().project(camera);
    pointer.set(at.x, at.y);
    raycaster.setFromCamera(pointer, camera);
    const far = raycaster.ray.origin.distanceTo(near);
    const hit = ctx.solidHit(raycaster.intersectObject(ctx.mesh, false));
    // The faces beside an edge in view are met at the edge itself, a hair before or after it.
    return !!hit && hit.distance < far - Math.max(0.05, far * 1e-3);
  }

  const sectionProbe = new THREE.Vector3();

  /** Whether the section hides the solid-frame point at `points[i]`. */
  function cutAwayLocal(points: ArrayLike<number>, i: number): boolean {
    sectionProbe.set(points[i]!, points[i + 1]!, points[i + 2]!);
    body.localToWorld(sectionProbe);
    return ctx.cutAway(sectionProbe);
  }

  function pickAt(ev: PointerEvent): ModelPick | null {
    return ctx.mode === "face" ? pickFace(ev) : pickEdge(ev);
  }

  ctx.sectionArrowLength = 1;

  /** Screen distance to the section arrow. World points: the arrow lives in model space, not the solid's frame. */
  function sectionHit(x: number, y: number): boolean {
    if (!ctx.sectionPlaneWorld || !ctx.sectionArrow?.visible) return false;
    const rect = canvas.getBoundingClientRect();
    const tip = ctx.sectionPlaneWorld.origin.clone().addScaledVector(ctx.sectionPlaneWorld.normal, ctx.sectionArrowLength);
    const projectWorld = (point: THREE.Vector3) => {
      const p = point.clone().project(camera);
      return { x: rect.left + (p.x * 0.5 + 0.5) * rect.width, y: rect.top + (-p.y * 0.5 + 0.5) * rect.height, z: p.z };
    };
    const a = projectWorld(ctx.sectionPlaneWorld.origin);
    const b = projectWorld(tip);
    if (a.z < -1 || a.z > 1 || b.z < -1 || b.z > 1) return false;
    return segmentDistance(x, y, a.x, a.y, b.x, b.y) <= 14;
  }

  /** Millimetres along `normal` from `origin` to the pointer's closest approach. The line stays put for a whole drag. */
  function sectionTravel(origin: THREE.Vector3, normal: THREE.Vector3, x: number, y: number): number | null {
    const ray = ctx.rayAt(x, y);
    return lineParam(
      [origin.x, origin.y, origin.z],
      [normal.x, normal.y, normal.z],
      [ray.origin.x, ray.origin.y, ray.origin.z],
      [ray.direction.x, ray.direction.y, ray.direction.z],
    );
  }

  function sameHover(next: ModelPick | null) {
    if (!ctx.hover || !next) return ctx.hover === next;
    return ctx.hover.kind === next.kind && ctx.hover.index === next.index;
  }

  function setHover(next: ModelPick | null) {
    if (sameHover(next)) return;
    const edges = ctx.hover?.kind === "edge" || next?.kind === "edge";
    ctx.hover = next;
    ctx.paintFaces();
    if (edges) ctx.paintLines();
    ctx.kick();
  }

  /** The grey object under the pointer, unless the open solid is in front of it. */
  function objectAt(ev: { clientX: number; clientY: number }): string | null {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    // The open solid's hidden half does not stand in front of a grey object.
    const hit = raycaster.intersectObjects(ctx.mesh ? [...context.children, ctx.mesh] : context.children, false).find((item) => item.object !== ctx.mesh || !ctx.cutAway(item.point));
    const id = hit?.object.userData.id;
    return typeof id === "string" ? id : null;
  }

  /** The open solid is what is under this point, with no grey object in front of it. */
  function solidAt(x: number, y: number): boolean {
    if (!ctx.mesh) return false;
    ctx.rayAt(x, y);
    const own = ctx.solidHit(raycaster.intersectObject(ctx.mesh, false));
    if (!own) return false;
    const other = ctx.greyHit();
    return !other || other.distance > own.distance;
  }

  /** The feature near the hit that a Measure point lands on exactly: a corner, an edge's middle, a flat face's middle, the box. */
  function featureNear(hit: THREE.Intersection, object?: string): { kind: MeasureKind; at: THREE.Vector3 } | null {
    const target = hit.object instanceof THREE.Mesh ? hit.object : null;
    if (!target) return null;
    // Only the open solid has B-rep edges, so only it offers circle centres.
    const curves = target === ctx.mesh ? ctx.solid?.edges.filter((edge) => !ctx.solid?.seams?.includes(edge.id)).map((edge) => edge.points) : undefined;
    const found = featureAtHit(hit, target, camera, canvas, curves);
    if (!found) return null;
    ctx.snappedTo = { kind: found.kind, at: found.at, object };
    return found;
  }

  function showSnapMark() {
    const parent = canvas.parentElement?.getBoundingClientRect();
    if (!ctx.snappedTo || !parent) {
      snapMark.hidden = true;
      delete canvas.dataset.measureSnap;
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const p = ctx.snappedTo.at.clone().project(camera);
    snapMark.style.left = `${rect.left - parent.left + ((p.x + 1) / 2) * rect.width}px`;
    snapMark.style.top = `${rect.top - parent.top + ((1 - p.y) / 2) * rect.height}px`;
    const named = ctx.snappedTo.object ? ctx.contextList.find((part) => part.id === ctx.snappedTo!.object)?.name : undefined;
    snapMarkText.textContent = named ? `${MEASURE_KIND_LABEL[ctx.snappedTo.kind]} · ${named}` : MEASURE_KIND_LABEL[ctx.snappedTo.kind];
    snapMark.hidden = false;
    canvas.dataset.measureSnap = `${ctx.snappedTo.kind}:${ctx.snappedTo.at.x.toFixed(3)},${ctx.snappedTo.at.y.toFixed(3)},${ctx.snappedTo.at.z.toFixed(3)}`;
  }

  /** The nearest grey object the ray strikes, and where. Nothing snaps to the open solid's own grey copy. */
  function greyHit(): THREE.Intersection | null {
    if (context.children.length === 0) return null;
    context.updateMatrixWorld(true);
    const self = new Set(ctx.contextList.filter((part) => part.self).map((part) => part.id));
    const hits = raycaster.intersectObjects(context.children, false).filter((item) => !self.has(String(item.object.userData.id)));
    return hits[0] ?? null;
  }

  /** The face and triangle a Measure ray struck, kept with the snap so a click can read them. */
  function noteStruck(hit: THREE.Intersection, kind: MeasureKind | "surface", object?: string) {
    const tri = hit.faceIndex;
    const face = tri != null && hit.object === ctx.mesh && ctx.solid ? ctx.solid.triangles[tri] : undefined;
    ctx.struck = { kind, object, ...(tri != null ? { tri } : {}), ...(typeof face === "number" ? { face } : {}) };
  }

  /** `feature` is a Measure point: it may land on a grey object, and snaps to the corners, middles and circles of what it strikes. */
  function surfacePoint(x: number, y: number, snap: boolean, feature = false, featureSnap = true): Vec3 | null {
    ctx.snappedTo = null;
    if (!ctx.mesh && !feature) {
      ctx.struck = null;
      return null;
    }
    ctx.rayAt(x, y);
    let hit: THREE.Intersection | null = ctx.mesh ? ctx.solidHit(raycaster.intersectObject(ctx.mesh, false)) : null;
    let object: string | undefined;
    if (feature) {
      const other = greyHit();
      if (other && (!hit || other.distance < hit.distance)) {
        hit = other;
        object = String(other.object.userData.id);
      }
    }
    // A miss keeps the last landing: the handle stays on that point, and the click reads the face under it.
    if (!hit) return null;
    noteStruck(hit, "surface", object);
    if (feature && featureSnap && !snap) {
      const found = featureNear(hit, object);
      if (found) {
        noteStruck(hit, found.kind, object);
        return [found.at.x, found.at.y, found.at.z];
      }
    }
    if (object || !ctx.mesh) return [hit.point.x, hit.point.y, hit.point.z];
    // A point the user puts down is a model-space number, like every other tool field.
    const point = hit.point.clone();
    if (snap && hit.faceIndex != null) {
      const positions = ctx.mesh.geometry.getAttribute("position");
      let best: THREE.Vector3 | null = null;
      for (let corner = 0; corner < 3; corner += 1) {
        const vertex = ctx.mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(positions, hit.faceIndex * 3 + corner));
        if (!best || vertex.distanceToSquared(point) < best.distanceToSquared(point)) best = vertex;
      }
      if (best) point.copy(best);
    }
    return [point.x, point.y, point.z];
  }

  // The grey object a Ctrl-click would select is outlined while the pointer is over it (src/hover.ts). Not in a sketch.
  const outline = hoverDrawer(ctx.scene, canvas, () => ctx.colors.hover, () => ctx.kick());
  // Over a part that a click cannot use, the pointer says so, and a line beside it says why and what helps.
  const says = document.createElement("div");
  says.className = "model-says";
  says.hidden = true;
  canvas.parentElement?.append(says);
  let spot = { x: 0, y: 0 };
  let cursor = "";
  function seatSays() {
    const box = canvas.parentElement!.getBoundingClientRect();
    const x = Math.max(8, Math.min(spot.x - box.left + 16, box.width - says.offsetWidth - 8));
    const y = Math.min(spot.y - box.top + 20, box.height - says.offsetHeight - 8);
    says.style.transform = `translate(${x}px, ${y}px)`;
  }
  function say(id: string | null) {
    const told = id && !ctx.measureOpen ? (ctx.grabHooks?.over(id) ?? null) : null;
    says.hidden = !told?.text;
    if (told?.text) {
      says.textContent = told.text;
      seatSays();
    }
    // Only the cursor set here is taken back: a handle under the pointer by now has set its own.
    if (cursor && canvas.style.cursor === cursor) canvas.style.cursor = "";
    cursor = told ? (told.ok ? "pointer" : "not-allowed") : "";
    if (cursor) canvas.style.cursor = cursor;
  }
  const hover = mountHover({
    canvas,
    pick(x, y) {
      spot = { x, y };
      if (!says.hidden) seatSays();
      if (!ctx.grabHooks && !ctx.objectPicking) return null;
      if (ctx.sketchCapture || ctx.sketchLock) return null;
      const id = objectAt({ clientX: x, clientY: y });
      if (!id) return null;
      const part = ctx.contextList.find((row) => row.id === id && !row.self);
      const node = context.children.find((child) => child.userData.id === id);
      if (!part || !node) return null;
      context.updateMatrixWorld(true);
      return { id, positions: part.positions, matrixWorld: node.matrixWorld };
    },
    draw(hit) {
      outline.draw(hit);
      say(hit?.id ?? null);
    },
  });
  ctx.hoverRefresh = () => hover.refresh();
  ctx.hoverTheme = outline.recolor;
  ctx.hoverResize = outline.resize;
  ctx.hoverPaint = outline.paint;
}
