/** Constants the view's modules share. */
import { ARROW_UNIT_PX, HANDLE_ARROW_TIP } from "../gizmo-math";
import { ARROW_HEAD_RADIUS, RINGED_ARROW_FROM, RINGED_ARROW_TIP } from "../gizmo-handle";
import type { DragHandle } from "../model-drag";


/** P2. The edge drag's ghost is rebuilt when its size changes by this much. */
export const BLEND_GHOST_STEP_MM = 0.05;

/** P1. The push/pull arrow's handle id (`pullHandles` in `model-drag.ts`). */
export const PULL_HANDLE_ID = "pull";

export const EDGE_PX = 16;
/** A press this close to a lit edge, in pixels, moves the edge. Farther off it still pushes the face, and the edge only offers its knob. */
export const EDGE_BODY_PX = 7;
/** On-screen length of one handle unit, the same unit Prepare's arrows use. A docked arrow is about this long. */
export const HANDLE_PX = ARROW_UNIT_PX;
export const IDLE_EDGE = 0x8d9780;
/** --- Organic surfaces S4 (U6): bright open-border highlight and subtle cool inside-face tint on open sheets. */
export const NAKED_EDGE = 0xf97316;
export const SHEET_BACK_TINT = 0x64748b;
/** Where an arrow's head is centred, in handle units. */
export const ARROW_HEAD = HANDLE_ARROW_TIP - 0.15;
/** A size knob's side and a point's radius, in handle units. */
export const KNOB_SIZE = 0.13;
export const DOT_RADIUS = 0.1;

/**
 * Whether a handle is Prepare's move arrow, one size on screen: an arrow inside the rings, or on a ghost (Boolean, New
 * solid). The ghost's own size no longer sizes it (docs/plan-rotation-gizmo.md, rule 5).
 */
export function standardArrow(handle: Pick<DragHandle, "look" | "seat">): boolean {
  return handle.look === "arrow" && ((handle.seat.at === "feature" && handle.seat.unit === "rings") || handle.seat.at === "ghost");
}

/**
 * Where a handle's shape runs along its axis and how wide it is across, in handle units: a standard arrow is
 * Prepare's, from 0.2 to 0.78; a docked or feature arrow runs from 0.125 to 0.97; a knob or a point sits at 0.
 */
export function handleSpan(handle: Pick<DragHandle, "look" | "seat">): { from: number; tip: number; half: number } {
  if (handle.look === "arrow") {
    return standardArrow(handle) ? { from: RINGED_ARROW_FROM, tip: RINGED_ARROW_TIP, half: ARROW_HEAD_RADIUS } : { from: 0.125, tip: HANDLE_ARROW_TIP, half: ARROW_HEAD_RADIUS };
  }
  return { from: 0, tip: 0, half: handle.look === "knob" ? KNOB_SIZE * Math.SQRT1_2 : DOT_RADIUS };
}
/** Facets of a round primitive's ghost meet at up to 22.5 degrees; its real edges at more. Below this they shade smooth and draw no line. */
export const PRIMITIVE_CREASE_DEG = 25;
/** A join's tool past this many triangles is drawn without its outline, which would take a noticeable while to find. */
export const OBJECT_OUTLINE_MAX_TRIANGLES = 150_000;
/** The load arrow, and the faces it pushes on. */
export const STRESS_LOAD = 0xc2410c;

/** Frames the view still draws after its last change, for anything that settles a frame late. */
export const STILL_FRAMES = 3;
