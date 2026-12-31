/** The other plate objects drawn grey behind the open solid, and the text tags beside them. */
import * as THREE from "three";
import { treeRaycast } from "./solid-ray.ts";
import { type Bounds, boundsOf } from "../mesh-place";
import type { ContextPart } from "../model-context";
import { boxUnder } from "../model-space";
import { contextMaterial } from "../context-look";
import { shadeGeometry } from "../plate-shading-carry";
import { hexToThree } from "../theme";
import type { ViewCtx } from "./ctx";

export function installContext(ctx: ViewCtx): void {
  const { borrowed, camera, canvas, context } = ctx;
  ctx.contextHeld = contextHeld;
  ctx.contextTheme = () => {
    contextMat.color.setHex(hexToThree(ctx.colors.context));
    fronts.get("")?.color.setHex(hexToThree(ctx.colors.mesh));
  };
  ctx.placeTags = placeTags;
  ctx.setContext = setContext;
  ctx.setTags = setTags;


  const contextMat = contextMaterial(ctx.colors.context);
  ctx.contextMat = contextMat;
  /**
   * One geometry per source array, so a pose change or a new neighbour never re-uploads a mesh that did not change. A
   * join's ghost draws its tool from the same geometry, and its outline, built the first time, stays with it.
   */
  const contextGeometry = new Map<Float32Array, { geometry: THREE.BufferGeometry; box: Bounds; edges?: THREE.EdgesGeometry }>();
  ctx.objectPicking = false;
  ctx.objectPickCb = () => {};

  function contextHeld(positions: Float32Array) {
    let held = contextGeometry.get(positions);
    if (!held) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      borrowed.add(geometry);
      held = { geometry, box: boundsOf(positions) };
      contextGeometry.set(positions, held);
    }
    return held;
  }

  /** Solid, in a colour of its own: a part that steps back for nothing, as when none is open. */
  const fronts = new Map<string, THREE.MeshStandardMaterial>();
  function frontMat(colour: string) {
    let mat = fronts.get(colour);
    if (!mat) {
      mat = contextMaterial(colour || ctx.colors.mesh, true);
      Object.assign(mat, { transparent: false, opacity: 1, depthWrite: true, roughness: 0.8 });
      fronts.set(colour, mat);
    }
    return mat;
  }

  function setContext(parts: ContextPart[]) {
    const wanted = new Set(parts.map((part) => part.positions));
    if (ctx.ghost?.kind === "object") wanted.add(ctx.ghost.positions);
    for (const [positions, held] of contextGeometry) {
      if (wanted.has(positions)) continue;
      held.geometry.dispose();
      held.edges?.dispose();
      contextGeometry.delete(positions);
    }
    context.clear();
    ctx.contextList = parts;
    const published: string[] = [];
    for (const part of parts) {
      const held = contextHeld(part.positions);
      // Smooth where its solid is, as in Prepare and Pose.
      if (part.colour !== undefined) shadeGeometry(held.geometry, part.positions);
      const mesh = new THREE.Mesh(held.geometry, part.colour === undefined ? contextMat : frontMat(part.colour));
      mesh.raycast = treeRaycast;
      const { m, t } = part.matrix;
      mesh.matrixAutoUpdate = false;
      mesh.matrix.set(m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2], 0, 0, 0, 1);
      mesh.renderOrder = 1;
      mesh.userData.id = part.id;
      context.add(mesh);
      const box = boxUnder(held.box, part.matrix);
      published.push(`${part.id}:${[...box.min, ...box.max].map((value) => value.toFixed(2)).join(",")}`);
    }
    canvas.dataset.contextCount = String(parts.length);
    // For a test: how many of them stand in front, in their colours.
    canvas.dataset.contextFront = String(parts.filter((part) => part.colour !== undefined).length);
    if (published.length > 0) canvas.dataset.context = published.join(" ");
    else delete canvas.dataset.context;
    if (parts.length > 0) ctx.warmMeasure();
    ctx.hoverRefresh();
    ctx.kick();
  }

  /** How far a tag keeps from the view's edge. */
  const TAG_EDGE_PX = 4;
  const tags: { el: HTMLDivElement; at: THREE.Vector3 }[] = [];

  function setTags(next: readonly { text: string; at: [number, number, number] }[]) {
    for (const tag of tags.splice(0)) tag.el.remove();
    for (const one of next) {
      const el = document.createElement("div");
      el.className = "model-part-tag";
      el.textContent = one.text;
      canvas.parentElement?.append(el);
      tags.push({ el, at: new THREE.Vector3(...one.at) });
    }
    if (next.length > 0) canvas.dataset.tags = next.map((one) => one.text).join(" ");
    else delete canvas.dataset.tags;
    placeTags();
    ctx.kick();
  }

  /** Each tag over its point, where the camera now sees it, kept inside the view (a point near its edge slides in); hidden behind the camera. */
  function placeTags() {
    if (tags.length === 0) return;
    const box = canvas.getBoundingClientRect();
    const parent = canvas.parentElement?.getBoundingClientRect() ?? box;
    for (const tag of tags) {
      const at = tag.at.clone().project(camera);
      tag.el.hidden = at.z > 1;
      const x = box.left - parent.left + ((at.x + 1) / 2) * box.width;
      const y = box.top - parent.top + ((1 - at.y) / 2) * box.height;
      const [halfW, halfH] = [tag.el.offsetWidth / 2 + TAG_EDGE_PX, tag.el.offsetHeight / 2 + TAG_EDGE_PX];
      const inside = (value: number, low: number, size: number, half: number) => (size > 2 * half ? Math.min(Math.max(value, low + half), low + size - half) : low + size / 2);
      tag.el.style.left = `${Math.round(inside(x, box.left - parent.left, box.width, halfW))}px`;
      tag.el.style.top = `${Math.round(inside(y, box.top - parent.top, box.height, halfH))}px`;
    }
  }
}
