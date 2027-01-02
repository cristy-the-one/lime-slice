/**
 * The native raytracer uses the same meshes, poses, camera directions and colour precedence as MCP's raster views. It keeps
 * the shapes of the last pictures (crates/lime-raytrace/src/shapes.rs): a part goes over as its mesh's name and its pose, and
 * the mesh itself only when the renderer asks for it.
 */
import { createHash } from "node:crypto";
import type { Bounds } from "../src/mesh-place.ts";
import { seatLift, type Affine } from "../src/model-space.ts";
import { rgbColour } from "../src/part-colour.ts";
import { anyLamp, poseRows, raytraceAppearance, visibleInRender } from "../src/raytrace-part.ts";
import { eventLoopTurn } from "./animation-run.ts";
import { type Engine, NO_RAYTRACER } from "./engine.ts";
import { encodeFrame, frameBackground, frameView, isAnimated, partOn, type FrameBytes, type FramePixels } from "./frame-draw.ts";
import type { FrameJob } from "./frame-pool.ts";
import { cameraBasis, pictureSize, pngFromRgb, type Camera, type CameraSpec } from "./render.ts";
import type { PlateObject } from "./session/shared.ts";

export interface RaytraceOptions {
  engine?: "cycles" | "eevee";
  device?: "auto" | "cpu" | "gpu";
  samples?: number;
  bounces?: number;
  lighting?: "day" | "evening" | "night" | "lamps";
  backdrop?: string;
  denoise?: boolean | number;
  exposure?: number;
  floor?: "bed" | "studio" | "none";
}

export class RaytraceError extends Error {}
/** The most a raytraced picture's long side may be, pixels. */
export const MOST_TRACED = 3840;

/** Only lamps, and none of them lit: the picture would be black. */
export function lampsRefusal(rows: readonly PlateObject[], options?: RaytraceOptions): string | null {
  return options?.lighting === "lamps" && !anyLamp(rows) ? "lighting \"lamps\" shows only what the glowing parts light, and none glows. Give one a glow: model_place {object, glow}." : null;
}

/** What a picture shows of a part: its mesh, where that stands, and how far it was lowered from the part's own zero. */
export interface Shown { mesh: Float32Array; pose: Affine; seat?: number }

const names = new WeakMap<Float32Array, string>();
/** The name of a mesh, by what it holds: copies of a part share one. */
function nameOf(mesh: Float32Array): string {
  let name = names.get(mesh);
  if (!name) names.set(mesh, name = createHash("sha1").update(bytesOf(mesh)).digest("base64url"));
  return name;
}
const bytesOf = (mesh: Float32Array) => new Uint8Array(mesh.buffer, mesh.byteOffset, mesh.byteLength);

export function raytraceParts(rows: readonly PlateObject[], shown: readonly (Shown | null)[], overrides?: ReadonlyMap<string, [number, number, number]>, colors?: ReadonlyMap<string, string>) {
  return rows.flatMap((row, i) => {
    const one = shown[i];
    if (!one || one.mesh.length < 9 || !visibleInRender(row)) return [];
    const override = overrides?.get(row.id);
    const appearance = raytraceAppearance(row, i, { ...(one.seat ? { pose: seatLift(-one.seat) } : {}), animation: colors?.get(row.id), ...(override ? { call: rgbColour(override) } : {}) });
    return [{ mesh: one.mesh, pose: poseRows(one.pose), ...appearance }];
  });
}

interface Scene {
  camera: Camera | CameraSpec;
  fit: Bounds;
  /** The long side, pixels, and the picture's width to its height. */
  edge: number;
  aspect?: number;
  /** `RenderOptions.lens`. */
  lens?: { at: [number, number, number]; reach: number };
  smooth?: boolean;
}

/** Draws `request`, and sends the meshes the renderer says it does not hold. */
async function traced(engine: Engine, request: Record<string, unknown>, parts: ReturnType<typeof raytraceParts>, signal?: AbortSignal) {
  const meshes = new Map(parts.map(({ mesh }) => [nameOf(mesh), mesh])), sent = new Set<string>();
  for (;;) {
    const shapes = [...sent].map((name) => ({ name, mesh: meshes.get(name)! }));
    const body = { ...request, parts: parts.map(({ mesh, ...part }) => ({ shape: nameOf(mesh), ...part })), shapes: shapes.map(({ name, mesh }) => ({ name, floats: mesh.length })) };
    const reply = JSON.parse(await engine.raytrace!(JSON.stringify(body), Buffer.concat(shapes.map(({ mesh }) => bytesOf(mesh))), signal));
    signal?.throwIfAborted();
    const missing = (reply.missing ?? []) as string[];
    if (!missing.length) return reply;
    if (missing.some((name) => sent.has(name) || !meshes.has(name))) throw new Error("The renderer lost a shape.");
    for (const name of missing) sent.add(name);
  }
}

/**
 * Match Studio's perspective fit while retaining MCP's exact named directions and custom up vectors. `more`: another picture
 * of these parts follows, so the graphics card keeps them.
 */
export async function raytraceRgb(engine: Engine, parts: ReturnType<typeof raytraceParts>, scene: Scene, options: RaytraceOptions, more: boolean, signal?: AbortSignal) {
  if (!engine.raytrace) throw new RaytraceError(NO_RAYTRACER);
  const { camera, fit, lens } = scene, { width, height } = pictureSize(scene.edge, scene.aspect, MOST_TRACED);
  const basis = cameraBasis(camera);
  if ("reason" in basis) throw new RaytraceError(basis.reason);
  const fov = 36;
  const target = lens?.at ?? fit.min.map((v, i) => (v + fit.max[i]!) / 2);
  const radius = lens?.reach ?? Math.max(1, Math.hypot(...fit.max.map((v, i) => v - fit.min[i]!)) / 2);
  // The lens opens up and down; a tall picture sees less to the sides.
  const half = fov * Math.PI / 360, opens = width < height ? Math.atan(Math.tan(half) * width / height) : half;
  const distance = radius * 1.18 / Math.sin(opens);
  const eye = target.map((v, i) => v + basis.eye[i]! * distance);
  const request = { floor: "none", ...options, more, fit, fov, eye, target, up: basis.up, width, height, crease: scene.smooth === false ? 0 : 38, returnRgb: true };
  signal?.throwIfAborted();
  try {
    const result = await traced(engine, request, parts, signal);
    if (!result.ok) throw new Error(result.reason ?? result.error ?? "Raytracing failed.");
    const rgb = Buffer.from(result.rgbB64, "base64");
    if (result.width !== width || result.height !== height || rgb.length !== width * height * 3) throw new Error("Raytracing returned an incomplete image.");
    return { rgb, width, height, raytrace: { engine: String(result.engine), device: String(result.device) } };
  } catch (error) {
    throw new RaytraceError(error instanceof Error ? error.message : String(error));
  }
}

/** The frames in order. The next one is traced while this one is encoded and written. */
export async function* raytraceFrames(engine: Engine, job: FrameJob, rows: PlateObject[], options: RaytraceOptions, signal?: AbortSignal): AsyncGenerator<FrameBytes> {
  const { scene, frames } = job;
  const trace = (i: number) => {
    const frame = frames[i]!;
    const parts = raytraceParts(rows, scene.parts.map((part) => partOn(part, frame)), scene.partColours, frame.colors);
    // Keep the same sky and floor through frames where every part is hidden.
    const coming = raytraceRgb(engine, parts, { ...scene, ...frameView(scene, frame) }, { ...options, backdrop: frame.background ?? options.backdrop }, i + 1 < job.count, signal);
    // A failure is told when its frame's turn comes.
    coming.catch(() => {});
    return coming;
  };
  let before: FramePixels | undefined;
  let coming = job.count > 0 ? trace(0) : undefined;
  for (let i = 0; coming; i++) {
    await eventLoopTurn();
    if (signal?.aborted) return;
    const { rgb, width, height } = await coming;
    coming = i + 1 < job.count ? trace(i + 1) : undefined;
    const bytes: FrameBytes = scene.png ? { png: pngFromRgb(rgb, width, height) } : {};
    if (isAnimated(scene, i)) {
      const now = { rgb, background: frameBackground(scene, frames[i]!) };
      Object.assign(bytes, await encodeFrame(scene, i, now, before));
      before = now;
    }
    yield bytes;
  }
}
