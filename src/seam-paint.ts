/**
 * Seam paint: disks that pull a wall's start into the painted ball. Pure: no three.js, no DOM.
 *
 * Disks live in the object's source frame, like support paint, and the slice request sends
 * them in the mesh frame. An empty list is omitted, so the recipe key is untouched.
 */
import {
  MAX_PAINT_DISKS,
  PAINT_R_MAX_MM,
  PAINT_R_MIN_MM,
  readDisk,
  strokeTakes,
  wireDisk,
  type PaintDisk,
  type SourceFrame,
} from "./support-paint.ts";

export type SeamDisk = Omit<PaintDisk, "kind">;

export { MAX_PAINT_DISKS, PAINT_R_MAX_MM, PAINT_R_MIN_MM, strokeTakes };

/** `seamPaint` for the slice request. `{}` when there is no paint. */
export function seamRequestFields(list: readonly SeamDisk[], frame: SourceFrame): { seamPaint?: SeamDisk[] } {
  if (list.length === 0) return {};
  return { seamPaint: list.slice(0, MAX_PAINT_DISKS).map((disk) => wireDisk(disk, frame)) };
}

/** Parse seam paint from a project file. `[]` when absent; a damaged entry fails the open. */
export function readSeamPaint(value: unknown): SeamDisk[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PAINT_DISKS) return "The seam paint in this project is damaged.";
  const out: SeamDisk[] = [];
  for (const item of value) {
    const disk = readDisk(item);
    if (!disk) return "The seam paint in this project is damaged.";
    out.push(disk);
  }
  return out;
}
