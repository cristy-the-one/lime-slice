/// Build the compact preview off the main thread.
/// Layers arrive from the slice worker over a port; buffers go to the main thread.

import { buildWirePreview, type WireLayer } from "./preview-geom";
import { layoutBeads } from "./preview-draw";

/** Layers as the engine sends them: paths in columns. `kinds` seeds the kind slots. */
interface WireRequest {
  id: number;
  layers: WireLayer[];
  min: number[];
  max: number[];
  kinds?: string[];
  /** Plate objects, each drawn in its own chunks. */
  objects?: number;
}

/** The slice worker's port, once, then builds from the main thread for partial previews. */
self.onmessage = (event: MessageEvent<{ slicePort: MessagePort } | WireRequest>) => {
  const msg = event.data;
  if ("slicePort" in msg) msg.slicePort.onmessage = (ev: MessageEvent<WireRequest>) => build(ev.data);
  else build(msg);
};

function build(msg: WireRequest) {
  const built = buildWirePreview(msg);
  const buffers: Transferable[] = [];
  for (const c of built.chunks) {
    const laid = layoutBeads(c.beads);
    c.laid = laid;
    buffers.push(
      c.beads.xyz.buffer as ArrayBuffer, c.beads.style.buffer as ArrayBuffer, c.beads.at.buffer as ArrayBuffer,
      c.travel.xyz.buffer as ArrayBuffer, c.travel.style.buffer as ArrayBuffer, c.travel.at.buffer as ArrayBuffer,
      laid.xyz.buffer as ArrayBuffer, laid.style.buffer as ArrayBuffer,
    );
    for (const l of laid.layouts) buffers.push(l.at.buffer as ArrayBuffer);
  }
  (self as unknown as Worker).postMessage({ id: msg.id, geom: built }, buffers);
}
