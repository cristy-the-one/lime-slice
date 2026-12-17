/** Drag handles: building and painting them, the edge knob, hit tests, and the drag itself. */
import * as THREE from "three";
import type { ActiveDrag, HandlePart } from "./types";
import { type DragHandle, axisValues, lineParam, moveFine, planeValues, startFine } from "../model-drag";
import { EDGE_KNOB_ID } from "../interact/edge-drag";
import { HANDLE_HALO_PX, HANDLE_KNOB_PICK, gizmoRadiusForPixels } from "../gizmo-math";
import { DOT_RADIUS, KNOB_SIZE, handleSpan } from "./constants";
import { arrowGeometry, dotGeometry, handleMaterial, haloMaterial, haloMesh, knobGeometry, paintHandle, setHaloTint } from "../gizmo-handle";
import { aspectTip } from "../handle-emphasis";
import { hexToThree } from "../theme";
import { localPoint } from "../workplane";
import type { ViewCtx } from "./ctx";

export function installHandles(ctx: ViewCtx): void {
  const { camera, canvas, handleGroup, pointer, raycaster, tip, yAxis } = ctx;
  ctx.aspectHandle = aspectHandle;
  ctx.beginDrag = beginDrag;
  ctx.buildHandles = buildHandles;
  ctx.clearEdgeKnob = clearEdgeKnob;
  ctx.drawnHandles = drawnHandles;
  ctx.handleAt = handleAt;
  ctx.handleColor = handleColor;
  ctx.handlePart = handlePart;
  ctx.moveDrag = moveDrag;
  ctx.paintHandles = paintHandles;
  ctx.placeTip = placeTip;
  ctx.rayAt = rayAt;
  ctx.showTip = showTip;
  ctx.updateEdgeHover = updateEdgeHover;


  function handleColor(color: DragHandle["color"]): number {
    if (color === "x") return hexToThree(ctx.colors.axisX);
    if (color === "y") return hexToThree(ctx.colors.axisY);
    if (color === "z") return hexToThree(ctx.colors.axisZ);
    return ctx.accent;
  }

  /** The tool's handles. Its rings go to the shared rotation gizmo (./rings.ts); arrows, knobs and dots are drawn here. */
  function buildHandles(all: DragHandle[]) {
    const next = all.filter((handle) => handle.kind !== "ring");
    ctx.setRingHandles(all.filter((handle) => handle.kind === "ring"));
    const same = ctx.handleParts.length === next.length && next.every((handle, index) => {
      const held = ctx.handleParts[index]!.handle;
      return held.id === handle.id && held.look === handle.look && held.kind === handle.kind;
    });
    // A size drag only changes numbers. Rebuilding the arrows each move kept their geometries alive past GC.
    if (same) {
      for (let index = 0; index < next.length; index += 1) {
        const part = ctx.handleParts[index]!;
        part.handle = next[index]!;
        // --- Assemblies M10. A handle whose axis turned with the view turns with it, without new geometry; one under a
        // drag keeps the axis the drag started on.
        if (!ctx.drag) part.root.quaternion.setFromUnitVectors(part.built, new THREE.Vector3(...part.handle.dir).normalize());
      }
      ctx.collectFieldInputs();
      if (ctx.overHandle && !next.some((handle) => handle.id === ctx.overHandle)) ctx.overHandle = null;
      paintHandles();
      return;
    }
    for (const part of ctx.handleParts) {
      handleGroup.remove(part.root);
      ctx.disposeObject(part.root);
    }
    ctx.handleParts = next.map((handle) => handlePart(handle));
    for (const part of ctx.handleParts) handleGroup.add(part.root);
    ctx.collectFieldInputs();
    if (ctx.overHandle && !next.some((handle) => handle.id === ctx.overHandle)) ctx.overHandle = null;
    paintHandles();
  }

  /**
   * A handle drawn the way Prepare draws its own (../gizmo-handle.ts): a flat colour with an outline. An arrow inside
   * the rings is Prepare's arrow, from 0.2 to 0.78 of a unit; a docked or feature arrow is longer, to 0.97.
   */
  function handlePart(handle: DragHandle): HandlePart {
    const root = new THREE.Group();
    const dir = new THREE.Vector3(...handle.dir).normalize();
    const material = handleMaterial(handleColor(handle.color), { transparent: true, opacity: 0.95 });
    const halo = haloMaterial(ctx.colors.stage, true);
    const hidden = new THREE.MeshBasicMaterial({ visible: false });
    const shown: THREE.Mesh[] = [];
    const picks: THREE.Mesh[] = [];
    const place = (mesh: THREE.Mesh, from: THREE.Vector3, offset: number) => {
      mesh.quaternion.setFromUnitVectors(from, dir);
      mesh.position.copy(dir).multiplyScalar(offset);
      root.add(mesh);
    };
    const look = (built: { body: THREE.BufferGeometry; halo: THREE.BufferGeometry }, offset: number) => {
      const mesh = new THREE.Mesh(built.body, material);
      place(haloMesh(built.halo, halo, 7), yAxis, offset);
      place(mesh, yAxis, offset);
      shown.push(mesh);
    };
    if (handle.look === "arrow") {
      const ringed = handle.seat.at === "feature" && handle.seat.unit === "rings";
      const { from, tip } = handleSpan(handle);
      look(arrowGeometry(from, tip), 0);
      // Prepare's pick for an arrow inside the rings, else the dock's: each a little longer than its arrow.
      const pick = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, ringed ? 0.68 : 0.85, 8), hidden);
      place(pick, yAxis, ringed ? 0.5 : 0.55);
      picks.push(pick);
    } else if (handle.look === "knob") {
      look(knobGeometry(KNOB_SIZE), 0);
      const pick = new THREE.Mesh(new THREE.SphereGeometry(HANDLE_KNOB_PICK, 10, 8), hidden);
      place(pick, yAxis, 0);
      picks.push(pick);
    } else {
      look(dotGeometry(DOT_RADIUS), 0);
      const pick = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), hidden);
      place(pick, yAxis, 0);
      picks.push(pick);
    }
    for (const mesh of [...shown, ...picks]) {
      mesh.renderOrder = 7;
      mesh.frustumCulled = false;
    }
    return { handle, root, material, halo, picks, built: dir.clone() };
  }

  /** Tool handles plus the edge knob, when one is showing. */
  function drawnHandles(): HandlePart[] {
    return ctx.edgeKnobPart ? [...ctx.handleParts, ctx.edgeKnobPart] : ctx.handleParts;
  }

  /** A hot handle keeps its colour, brightened as a hot ring's is (docs/plan-rotation-gizmo.md, rule 2). */
  function paintHandles() {
    const lit = aspectHandle()?.id ?? null;
    const hot: string[] = [];
    for (const part of drawnHandles()) {
      const on = part.handle.id === lit || (ctx.edgeDrag != null && part.handle.id === EDGE_KNOB_ID);
      paintHandle(part.material, handleColor(part.handle.color), on);
      setHaloTint(part.halo, ctx.colors.stage);
      if (on) hot.push(part.handle.id);
    }
    // For a test: the handles drawn hot.
    const hotText = hot.join(" ");
    if (canvas.dataset.handleHot !== hotText) canvas.dataset.handleHot = hotText;
    // A ring under the pointer or held sets its own cursor (the shared gizmo's grab and grabbing).
    if (!ctx.ringBusy()) canvas.style.cursor = ctx.sketchCapture ? "crosshair" : ctx.drag || ctx.edgeDrag || ctx.faceDown?.moved ? "grabbing" : ctx.overHandle || (ctx.faceDrag && ctx.hover?.kind === "face") ? "grab" : "";
    ctx.paintAspect();
    ctx.kick();
  }

  /** Drag, then the handle under the pointer, then the focused field. Nothing here lights the whole solid. */
  function aspectHandle(): DragHandle | null {
    ctx.lightEveryHole = false;
    if (ctx.drag) return { ...ctx.drag.handle, values: ctx.drag.values };
    if (ctx.overHandle) return drawnHandles().find((part) => part.handle.id === ctx.overHandle)?.handle ?? null;
    if (ctx.focusedField) {
      const matches = ctx.handleParts.filter((part) => part.handle.fields.includes(ctx.focusedField!));
      if (ctx.focusedHole != null) {
        const indexed = matches.find((part) => part.handle.holeIndex === ctx.focusedHole);
        if (indexed) return indexed.handle;
      }
      const grouped = matches.filter((part) => part.handle.holeIndex != null);
      if (ctx.focusedHole == null && grouped.length > 1) ctx.lightEveryHole = true;
      return matches[0]?.handle ?? null;
    }
    return null;
  }

  function clearEdgeKnob() {
    if (!ctx.edgeKnobPart) return;
    handleGroup.remove(ctx.edgeKnobPart.root);
    ctx.disposeObject(ctx.edgeKnobPart.root);
    ctx.edgeKnobPart = null;
    if (ctx.overHandle === EDGE_KNOB_ID) ctx.overHandle = null;
  }

  /** Keep the lit edge while the pointer is on its knob, so reaching for the knob does not dismiss it. */
  function updateEdgeHover(ev: PointerEvent, over: HandlePart | null) {
    if (ctx.edgeKnobPart && over === ctx.edgeKnobPart) {
      ctx.edgeHoverCb(ctx.edgeLit, { x: ev.clientX, y: ev.clientY });
      return;
    }
    const index = ctx.pickEdge(ev)?.index ?? null;
    const at = { x: ev.clientX, y: ev.clientY };
    if (index === ctx.edgeLit) {
      ctx.edgeHoverCb(index, at);
      return;
    }
    ctx.edgeLit = index;
    ctx.paintLines();
    ctx.kick();
    ctx.edgeHoverCb(index, at);
  }

  function rayAt(x: number, y: number) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((x - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointer.y = -((y - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }

  function handleAt(x: number, y: number): HandlePart | null {
    const parts = drawnHandles();
    if (parts.length === 0) return null;
    ctx.sizeHandles();
    handleGroup.updateMatrixWorld(true);
    rayAt(x, y);
    let best: { part: HandlePart; rank: number; distance: number } | null = null;
    for (const part of parts) {
      const hit = raycaster.intersectObjects(part.picks, false)[0];
      if (!hit) continue;
      // Knobs and dots sit on arrows, so the smaller target wins an overlap. A ring's band ranks after both (./rings.ts).
      const rank = part.handle.look === "arrow" ? 1 : 0;
      if (!best || rank < best.rank || (rank === best.rank && hit.distance < best.distance)) best = { part, rank, distance: hit.distance };
    }
    return best?.part ?? null;
  }

  /** Where the pointer's ray meets the plane square to a `plane` handle's `dir` through where it was grabbed; null edge-on. */
  function planeHit(active: ActiveDrag, x: number, y: number): THREE.Vector3 | null {
    const ray = rayAt(x, y);
    const normal = new THREE.Vector3(...active.handle.dir).normalize();
    if (Math.abs(ray.direction.dot(normal)) < 0.05) return null;
    return ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, active.anchor), new THREE.Vector3());
  }

  function axisParam(active: ActiveDrag, x: number, y: number): number | null {
    const ray = rayAt(x, y);
    const dir = new THREE.Vector3(...active.handle.dir).normalize();
    const origin = active.anchor;
    return lineParam([origin.x, origin.y, origin.z], [dir.x, dir.y, dir.z], [ray.origin.x, ray.origin.y, ray.origin.z], [ray.direction.x, ray.direction.y, ray.direction.z]);
  }

  /** The line or plane a drag measures against is fixed where the handle stood when it was grabbed. */
  function beginDrag(part: HandlePart, ev: PointerEvent) {
    const handle = part.handle;
    const active: ActiveDrag = {
      handle,
      anchor: part.root.position.clone(),
      pointerId: ev.pointerId,
      fine: startFine(ev.clientX, ev.clientY, ev.ctrlKey || ev.metaKey),
      values: [...handle.values],
      startParam: null,
    };
    ctx.struck = null;
    if (handle.kind === "axis") active.startParam = axisParam(active, ev.clientX, ev.clientY);
    if (handle.kind === "plane") active.startHit = planeHit(active, ev.clientX, ev.clientY);
    ctx.drag = active;
    paintHandles();
    showTip(ev, handle, active.values);
  }

  function moveDrag(ev: PointerEvent) {
    const current = ctx.drag;
    if (!current) return;
    const fine = ev.ctrlKey || ev.metaKey;
    const snap = ev.shiftKey;
    current.fine = moveFine(current.fine, ev.clientX, ev.clientY, fine);
    const { x, y } = current.fine;
    const handle = current.handle;
    let next: number[] | null = null;
    if (handle.kind === "axis") {
      const param = axisParam(current, x, y);
      if (param != null && current.startParam != null) next = axisValues(handle, handle.values, param - current.startParam, snap, fine);
    } else if (handle.kind === "plane") {
      const hit = planeHit(current, x, y);
      const axes = handle.axes;
      if (hit && current.startHit && axes) {
        const moved = hit.clone().sub(current.startHit);
        next = planeValues(handle, handle.values, axes.map((axis) => moved.dot(new THREE.Vector3(...axis))), snap, fine);
      }
    } else {
      let point = ctx.surfacePoint(x, y, snap, handle.id.startsWith("measure"), !ev.altKey);
      ctx.showSnapMark();
      if (point && handle.frame) point = localPoint(handle.frame, point);
      const places = ctx.snappedTo ? 1000 : fine ? 100 : 10;
      if (point) next = point.map((value) => Math.round(value * places) / places);
    }
    if (next && next.some((value, i) => value !== current.values[i])) {
      current.values = next;
      ctx.handleCb({ handle, values: next, phase: "move", ...(handle.id.startsWith("measure") ? { snap: ctx.struck } : {}) });
      ctx.paintAspect();
    }
    showTip(ev, handle, current.values);
  }

  function showTip(ev: PointerEvent, handle: DragHandle, values: readonly number[]) {
    if (ctx.aspectNow?.mapped && ctx.aspectNow.dimension) {
      tip.hidden = true;
      return;
    }
    const text = aspectTip(handle, values);
    const part = drawnHandles().find((row) => row.handle.id === handle.id);
    if (!part || !placeTipBeside(part, text)) placeTip(ev, text);
  }

  /**
   * The tip beside the handle it names, clear of it, so the hot handle stays in sight: past an arrow's tip along the
   * arrow, or past a knob along its axis; to the right of one seen end-on. False when the handle is off the canvas.
   */
  function placeTipBeside(part: HandlePart, text: string): boolean {
    const parent = canvas.parentElement?.getBoundingClientRect();
    if (!parent) return false;
    const rect = canvas.getBoundingClientRect();
    const size = part.root.scale.x;
    const dir = new THREE.Vector3(...part.handle.dir).normalize();
    const at = (units: number) => {
      const p = part.root.position.clone().addScaledVector(dir, units * size).project(camera);
      return { x: rect.left - parent.left + (p.x * 0.5 + 0.5) * rect.width, y: rect.top - parent.top + (-p.y * 0.5 + 0.5) * rect.height, z: p.z };
    };
    const span = handleSpan(part.handle);
    const end = at(span.tip);
    if (end.z > 1 || end.x < 0 || end.y < 0 || end.x > parent.width || end.y > parent.height) return false;
    const unitPx = size / gizmoRadiusForPixels(camera.position.distanceTo(part.root.position), camera.fov, canvas.clientHeight, 1, camera.zoom);
    const ahead = at(span.tip + 0.3);
    let ux = ahead.x - end.x;
    let uy = ahead.y - end.y;
    const length = Math.hypot(ux, uy);
    if (length < 0.3 * unitPx * 0.25) {
      ux = 1;
      uy = 0;
    } else {
      ux /= length;
      uy /= length;
    }
    tip.textContent = text;
    tip.hidden = false;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    // Past the handle's own half-width and its outline, then a gap, then half the tip's extent along the way out.
    const out = span.half * unitPx + HANDLE_HALO_PX + 8 + Math.abs(ux) * (w / 2) + Math.abs(uy) * (h / 2);
    const x = Math.max(4, Math.min(parent.width - w - 4, end.x + ux * out - w / 2));
    const y = Math.max(4, Math.min(parent.height - h - 4, end.y + uy * out - h / 2));
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
    return true;
  }

  /** The short label that follows the pointer. */
  function placeTip(ev: { clientX: number; clientY: number }, text: string) {
    const parent = canvas.parentElement?.getBoundingClientRect();
    if (!parent) return;
    tip.textContent = text;
    tip.hidden = false;
    // The dock sits at the right edge, so the tip flips to the pointer's left rather than run off the canvas.
    const right = ev.clientX - parent.left + 14;
    const left = right + tip.offsetWidth > parent.width - 4 ? ev.clientX - parent.left - 14 - tip.offsetWidth : right;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${ev.clientY - parent.top + 14}px`;
  }
}
