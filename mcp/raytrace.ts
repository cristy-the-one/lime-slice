/** The native raytracer uses the same posed meshes, camera directions and colour precedence as MCP's raster views. */
import { encodeStl, type Bounds } from "../src/mesh-place.ts";
import { rgbColour } from "../src/part-colour.ts";
import { anyLamp, ownPose, raytraceAppearance, visibleInRender } from "../src/raytrace-part.ts";
import { eventLoopTurn } from "./animation-run.ts";
import { type Engine, NO_RAYTRACER } from "./engine.ts";
import { encodeFrame, frameBackground, framePieces, frameView, isAnimated, type FrameBytes, type FramePixels } from "./frame-draw.ts";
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

/** Where a part's own millimetres lie in a picture, read from its mesh there. */
export const pictured = (row: PlateObject, mesh: Float32Array) =>
  row.solid?.positions.length === mesh.length ? ownPose(row.solid.positions, 0, mesh) : ownPose(row.source, row.seatMm, mesh);

export function raytraceParts(rows: readonly PlateObject[], meshes: readonly Float32Array[], overrides?: ReadonlyMap<string, [number, number, number]>, colors?: ReadonlyMap<string, string>) {
  return rows.flatMap((row, i) => {
    const mesh = meshes[i]!;
    if (mesh.length < 9 || !visibleInRender(row)) return [];
    const override = overrides?.get(row.id);
    const appearance = raytraceAppearance(row, i, { pose: pictured(row, mesh), animation: colors?.get(row.id), ...(override ? { call: rgbColour(override) } : {}) });
    return [{ stlB64: Buffer.from(encodeStl(mesh, row.name)).toString("base64"), ...appearance }];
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

/** Match Studio's perspective fit while retaining MCP's exact named directions and custom up vectors. */
export async function raytraceRgb(engine: Engine, parts: ReturnType<typeof raytraceParts>, scene: Scene, options: RaytraceOptions, signal?: AbortSignal) {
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
  const request = { floor: "none", ...options, parts, fit, fov, eye, target, up: basis.up, width, height, crease: scene.smooth === false ? 0 : 38, returnRgb: true };
  signal?.throwIfAborted();
  try {
    const result = JSON.parse(await engine.raytrace(JSON.stringify(request), signal));
    signal?.throwIfAborted();
    if (!result.ok) throw new Error(result.reason ?? result.error ?? "Raytracing failed.");
    const rgb = Buffer.from(result.rgbB64, "base64");
    if (result.width !== width || result.height !== height || rgb.length !== width * height * 3) throw new Error("Raytracing returned an incomplete image.");
    return { rgb, width, height, raytrace: { engine: String(result.engine), device: String(result.device) } };
  } catch (error) {
    throw new RaytraceError(error instanceof Error ? error.message : String(error));
  }
}

/** One native call at a time. The native renderer parallelizes each frame and the film encoder needs only two. */
export async function* raytraceFrames(engine: Engine, job: FrameJob, rows: PlateObject[], options: RaytraceOptions, signal?: AbortSignal): AsyncGenerator<FrameBytes> {
  const { scene, frames } = job;
  let before: FramePixels | undefined;
  for (let i = 0; i < job.count; i++) {
    await eventLoopTurn();
    if (signal?.aborted) return;
    const frame = frames[i]!;
    const { meshes } = framePieces(scene.parts, frame, scene.partColours);
    const parts = raytraceParts(rows, meshes, scene.partColours, frame.colors);
    const background = frameBackground(scene, frame);
    // Keep the same sky and floor through frames where every part is hidden.
    const { rgb, width, height } = await raytraceRgb(engine, parts, { ...scene, ...frameView(scene, frame) }, { ...options, backdrop: frame.background ?? options.backdrop }, signal);
    const bytes: FrameBytes = scene.png ? { png: pngFromRgb(rgb, width, height) } : {};
    if (isAnimated(scene, i)) {
      const now = { rgb, background };
      Object.assign(bytes, await encodeFrame(scene, i, now, before));
      before = now;
    }
    yield bytes;
  }
}
