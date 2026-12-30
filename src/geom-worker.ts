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

const NOTHING_LAID = layoutBeads({ xyz: new Float32Array(0), style: new Uint16Array(0), at: new Int32Array(1) });

function build(msg: WireRequest) {
  const built = buildWirePreview(msg);
  // Only what holds a path is handed over: a browser compares each buffer of the list with all before it, and the 617 000
  // of a clock of 207 parts, nearly all empty, took it half a minute.
  const buffers: Transferable[] = [];
  const give = (...arrays: { buffer: ArrayBufferLike }[]) => buffers.push(...arrays.map((array) => array.buffer as ArrayBuffer));
  for (const c of built.chunks) {
    c.laid = c.beads.xyz.length ? layoutBeads(c.beads) : NOTHING_LAID;
    for (const run of [c.beads, c.travel]) if (run.xyz.length) give(run.xyz, run.style, run.at);
    if (c.laid !== NOTHING_LAID) give(c.laid.xyz, c.laid.style, ...c.laid.layouts.map((layout) => layout.at));
  }
  (self as unknown as Worker).postMessage({ id: msg.id, geom: built }, buffers);
}
