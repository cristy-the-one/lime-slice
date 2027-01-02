/**
 * One frame of an animation drawn and encoded, from plain data alone. The server's own thread and the frame workers
 * (mcp/frame-worker.ts) both run these functions, so a file is the same bytes whichever drew it.
 */
import { apngFrame } from "../src/animation-png.ts";
import type { Bounds } from "../src/mesh-place.ts";
import { bearingGhostMesh } from "../src/model-bearing.ts";
import { type Affine, IDENTITY_POSE, inversePose, posedPositions } from "../src/model-space.ts";
import { linearColour } from "../src/material-nodes.ts";
import type { AnimationFrame, AnimationPart } from "../src/pose-anim.ts";
import { gifFrameAfter } from "./animation-gif.ts";
import { type Camera, type CameraSpec, filmView, partPaletteColour, pictureSize, renderMesh, renderRgb, type RenderOptions } from "./render.ts";
import { springMeshAt } from "./spring-meshes.ts";

type Rgb = [number, number, number];

/** What drawing reads of a part. */
export type DrawPart = Pick<AnimationPart, "object" | "positions" | "spring" | "bearing" | "colour" | "glass" | "pattern">;
/** What drawing reads of a sampled frame. */
export type DrawFrame = Pick<AnimationFrame, "poses" | "colors" | "background" | "camera" | "springs" | "bearings" | "hidden">;

/** What every frame of one export shares. */
export interface FrameScene {
  parts: readonly DrawPart[];
  partColours?: ReadonlyMap<string, Rgb>;
  camera: Camera | CameraSpec;
  /** The picture's long side in pixels, as the call gave it, and its width to its height. */
  edge: number;
  aspect?: number;
  /** false: every facet flat, as cut glass is. */
  smooth?: boolean;
  /** The call chose the camera, so the keys' own is not followed. */
  still?: true;
  fit: Bounds;
  fps: number;
  /** The background of a frame with none of its own. */
  background: Rgb;
  /** The background the GIF's head was written with: the first frame's. */
  headBackground: Rgb;
  /** How many frames, from the first, the GIF and the Animated PNG hold. */
  loopCount: number;
  /** What each frame is wanted as. */
  png: boolean;
  gif: boolean;
  apng: boolean;
}

/** A frame's bytes for each file it goes in: a whole PNG, its block of the GIF, its chunks of the Animated PNG. */
export interface FrameBytes { png?: Uint8Array; gif?: Uint8Array; apng?: Uint8Array[] }

export const hexRgb = (hex: string): Rgb => { const n = parseInt(hex.replace(/^#/, ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
export const frameBackground = (scene: Pick<FrameScene, "background">, frame: DrawFrame): Rgb => (frame.background ? hexRgb(frame.background) : scene.background);
/** The camera of a frame, and what of the model it shows where a key moves it. */
export const frameView = (scene: Pick<FrameScene, "camera" | "fit" | "still">, frame: DrawFrame): { camera: Camera | CameraSpec; lens?: RenderOptions["lens"] } => (frame.camera && !scene.still ? filmView(frame.camera, scene.fit) : { camera: scene.camera });
/** Whether frame `index` goes in the GIF or the Animated PNG, so its pixels are needed, and the next frame needs them. */
export const isAnimated = (scene: FrameScene, index: number): boolean => (scene.gif || scene.apng) && index < scene.loopCount;

export function joinedPositions(parts: ArrayLike<number>[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A part on a frame: its mesh, and where that stands. None while it is hidden. */
export function partOn(part: DrawPart, frame: DrawFrame): { mesh: Float32Array; pose: Affine; spring: boolean; own: boolean } | null {
  if (frame.hidden?.has(part.object)) return null;
  // A seated spring holds only its length on the frame: its mesh is made here, as the frame is drawn.
  const length = frame.springs?.get(part.object)?.length, turned = frame.bearings?.get(part.object);
  const spring = part.spring && length !== undefined ? springMeshAt(part.spring, length) : null;
  const bearing = part.bearing && turned ? bearingGhostMesh({ ...part.bearing, phase: part.bearing.phase + turned.cageAngleDeg }) : null;
  return { mesh: spring ?? bearing ?? part.positions!, pose: frame.poses.get(part.object) ?? IDENTITY_POSE, spring: !!spring, own: !spring && !bearing };
}

/**
 * One frame's meshes in part order, each part's triangle span with its colour (the caller's partColours, else the
 * script's colour for this frame, else the part's palette colour), and the spans of the seated springs drawn at their
 * length there, which the renderer draws smooth (`RenderOptions.smoothSpans`), as render_view and Pose do: no facet
 * stripes along the wire (PR #980 review). `glass` is the spans of the parts of glass, drawn see-through.
 */
export function framePieces(parts: readonly DrawPart[], frame: DrawFrame, partColours?: ReadonlyMap<string, Rgb>): { meshes: Float32Array[]; tints: NonNullable<RenderOptions["partTints"]>; smoothSpans: { start: number; end: number }[]; glass: { start: number; end: number }[] } {
  let start = 0;
  const tints: NonNullable<RenderOptions["partTints"]> = [];
  const smoothSpans: { start: number; end: number }[] = [];
  const glass: { start: number; end: number }[] = [];
  const meshes = parts.map((part, at) => {
    const shown = partOn(part, frame);
    const mesh = !shown ? new Float32Array(0) : shown.pose === IDENTITY_POSE ? shown.mesh : posedPositions(shown.mesh, shown.pose);
    const end = start + mesh.length / 9;
    // docs/plan-kicad-parts.md D3: the call's partColours, the script's colour at this frame, the part's own, the palette.
    const color = frame.colors.get(part.object) ?? part.colour;
    const asked = partColours?.get(part.object), pattern = part.pattern && !asked && shown?.own ? { program: part.pattern, own: linearColour(color ?? "#b8c0cc"), toPart: inversePose(shown.pose) } : undefined;
    tints.push({ start, end, rgb: asked ?? (color ? hexRgb(color) : partPaletteColour(at)), ...(pattern ? { pattern } : {}) });
    if (shown?.spring) smoothSpans.push({ start, end });
    if (part.glass && end > start) glass.push({ start, end });
    start = end;
    return mesh;
  });
  return { meshes, tints, smoothSpans, glass };
}

/** Frame `index` drawn: its PNG when one is wanted, and its pixels when it goes in the GIF or the Animated PNG. */
export function drawFrame(scene: FrameScene, index: number, frame: DrawFrame): { png?: Uint8Array; rgb?: Uint8Array } {
  const { meshes, tints, smoothSpans, glass } = framePieces(scene.parts, frame, scene.partColours);
  const positions = joinedPositions(meshes);
  const { camera, lens } = frameView(scene, frame);
  const options = { fit: scene.fit, ...(lens ? { lens } : {}), ...(scene.aspect === undefined ? {} : { aspect: scene.aspect }), ...(scene.smooth === false ? { smooth: false } : {}), partTints: tints, background: frameBackground(scene, frame), ...(smoothSpans.length ? { smoothSpans } : {}), ...(glass.length ? { glass } : {}) };
  if (!scene.png) return { rgb: renderRgb(positions, camera, scene.edge, options) };
  const drawn = renderMesh(positions, camera, scene.edge, undefined, { ...options, pixels: isAnimated(scene, index) });
  return { png: drawn.png, ...(drawn.rgb ? { rgb: drawn.rgb } : {}) };
}

/** A drawn frame as an encoder reads it. */
export interface FramePixels { rgb: Uint8Array; background: Rgb }

/** Frame `index`'s part of the GIF and of the Animated PNG. Both hold what changed since `before`, the frame before it. */
export async function encodeFrame(scene: FrameScene, index: number, now: FramePixels, before: FramePixels | undefined): Promise<FrameBytes> {
  // Frame i shows from i/fps to (i+1)/fps, in the GIF's whole hundredths: the delays add up to the frames' times.
  const delayCs = Math.round((index + 1) * 100 / scene.fps) - Math.round(index * 100 / scene.fps);
  const { width, height } = pictureSize(scene.edge, scene.aspect, Infinity);
  return {
    ...(scene.gif ? { gif: gifFrameAfter(width, height, scene.headBackground, { ...now, delayCs }, before && { ...before, delayCs: 0 }) } : {}),
    ...(scene.apng ? { apng: await apngFrame(width, height, scene.loopCount, scene.fps, index, now.rgb, before?.rgb) } : {}),
  };
}
