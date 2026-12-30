/** Seam paint against the live session: brush strokes, clear, and the drawn disks. */
import { fx } from "./fx";
import { session, state } from "./state";
import { beginEdit, flushEdit } from "./history";
import { syncPlateFromState } from "./plate-sync";
import { touch } from "./settings";
import { sourceFrame } from "../plate";
import { MAX_PAINT_DISKS, strokeTakes, type SeamDisk } from "../seam-paint";
import type { BrushHooks } from "../prepare-view";
import { pushToast } from "../ui/toasts";
import { inMeshFrame, diskAt, addDisk } from "../support-paint.ts";

/** Draw the selected object's seam paint on the prepare mesh and repaint the brush bar. */
export function drawSeam() {
  const source = state.sourcePos;
  const frame = source ? sourceFrame(source, state.partScale) : null;
  fx.prepare?.setSeamPaint(frame ? state.seamPaint.map((d) => inMeshFrame(d, frame)) : []);
  session.seamUi?.refresh();
}

function painted() {
  syncPlateFromState();
  drawSeam();
  touch();
}

/** One brush drag makes one undo step. */
export function seamStroke(radius: number): BrushHooks {
  const before = state.seamPaint;
  let last: SeamDisk | undefined;
  let warned = false;
  return {
    start: () => beginEdit(),
    hit(point, normal) {
      const placed = state.placed;
      if (!placed || !state.sourcePos) return;
      const disk = diskAt(point, normal, radius, placed.pose, sourceFrame(state.sourcePos, state.partScale));
      if (!strokeTakes(last, disk)) return;
      const next = addDisk(state.seamPaint, disk);
      if (next === state.seamPaint) {
        if (!warned) pushToast(`One object holds at most ${MAX_PAINT_DISKS} seam disks. Clear some paint to add more.`, "warn");
        warned = true;
        return;
      }
      state.seamPaint = next;
      last = disk;
      drawSeam();
    },
    end() {
      flushEdit();
      if (state.seamPaint !== before) painted();
    },
    cancel() {
      state.seamPaint = before;
      flushEdit();
      drawSeam();
    },
  };
}

export function clearSeam() {
  if (state.seamPaint.length === 0) return;
  beginEdit();
  state.seamPaint = [];
  flushEdit();
  painted();
}
