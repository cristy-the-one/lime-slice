import * as THREE from "three";
import { type RigidPose } from "./mesh-place";
import { STYLE_WORDS, type PreviewChunk } from "./preview-geom";

/** The mesh and transform that went into the job, independent of subsequent plate edits. */
export interface SlicedSolid {
  source: Float32Array;
  pose: RigidPose;
  scale: number;
  offset: readonly [number, number];
}

type Entry = {
  source: Float32Array;
  lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  chunks: { chunk: PreviewChunk; first: number }[];
  lower: THREE.Plane;
  upper: THREE.Plane;
};

/** Reuse the Prepare crease extractor. One outstanding copy bounds memory on plates with many parts. */
export function previewContours(canvas: HTMLCanvasElement, section: THREE.Plane, render: () => void) {
  const cache = new Map<Float32Array, THREE.BufferGeometry>();
  let entries: Entry[] = [];
  let worker: Worker | null = null;
  let pending: Float32Array | null = null;
  let enabled = true;

  function report() {
    const count = String(entries.filter((e) => e.lines.visible && e.lines.geometry !== empty).length);
    if (canvas.dataset.contours !== count) canvas.dataset.contours = count;
  }

  function pump() {
    if (!enabled || pending) return;
    const source = entries.find((e) => !cache.has(e.source))?.source;
    if (!source) {
      worker?.terminate();
      worker = null;
      return;
    }
    if (!worker) {
      worker = new Worker(new URL("./edges-worker.ts", import.meta.url), { type: "module" });
      worker.onerror = () => {
        worker?.terminate();
        worker = null;
        pending = null;
      };
      worker.onmessage = ({ data }: MessageEvent<{ edges: Float32Array }>) => {
        const done = pending!;
        pending = null;
        if (entries.some((e) => e.source === done)) {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute("position", new THREE.BufferAttribute(data.edges, 3));
          cache.set(done, geometry);
          for (const e of entries) if (e.source === done) e.lines.geometry = geometry;
          report();
          render();
        }
        pump();
      };
    }
    pending = source;
    const positions = source.slice();
    worker.postMessage({ id: 0, positions, thresholdDeg: 25 }, [positions.buffer]);
  }

  const empty = new THREE.BufferGeometry();
  empty.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
  function set(solids: readonly (SlicedSolid | null)[], chunks: readonly { chunk: PreviewChunk; first: number }[],
    origin: { cx: number; cy: number }, parent: (object: number) => THREE.Group) {
    for (const e of entries) {
      e.lines.removeFromParent();
      e.lines.material.dispose();
    }
    entries = [];
    const keep = new Set(solids.map((s) => s?.source));
    for (const [source, geometry] of cache) if (!keep.has(source)) {
      geometry.dispose();
      cache.delete(source);
    }
    if (pending && !keep.has(pending)) {
      worker?.terminate();
      worker = null;
      pending = null;
    }
    const byObject = new Map<number, Entry["chunks"]>();
    for (const item of chunks) {
      const index = item.chunk.object;
      if (!byObject.has(index)) byObject.set(index, []);
      byObject.get(index)!.push(item);
    }
    solids.forEach((solid, index) => {
      const runs = byObject.get(index);
      if (!solid || !runs) return;
      const { source, pose, scale, offset } = solid;
      const lower = new THREE.Plane(), upper = new THREE.Plane();
      const material = new THREE.LineBasicMaterial({
        color: 0x141829, transparent: true, opacity: 0.88, depthWrite: false,
        clippingPlanes: [section, lower, upper],
      });
      // Lift only the depth, by a fraction of a bead. Keep the projected edge and clipping exact.
      material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `
          #include <project_vertex>
          vec4 nearer = projectionMatrix * vec4(mvPosition.xyz - normalize(mvPosition.xyz) * 0.18, 1.0);
          gl_Position.z = nearer.z * gl_Position.w / nearer.w;
        `);
      };
      const lines = new THREE.LineSegments(cache.get(source) ?? empty, material);
      const m = pose.rotation, t = pose.translation, p = pose.pivot;
      // The group already applies the sliced offset plus any subsequent XY move.
      lines.matrixAutoUpdate = false;
      lines.matrix.set(
        m[0], m[1], m[2], t[0] - origin.cx - offset[0],
        m[6], m[7], m[8], t[2],
        -m[3], -m[4], -m[5], origin.cy + offset[1] - t[1],
        0, 0, 0, 1,
      ).scale(new THREE.Vector3(scale, scale, scale)).multiply(new THREE.Matrix4().makeTranslation(-p[0], -p[1], -p[2]));
      lines.raycast = () => undefined;
      parent(index).add(lines);
      entries.push({ source, lines, chunks: runs, lower, upper });
    });
    report();
    pump();
  }

  // Read only the first bead at either boundary. Its projection also works for tilted belt layers.
  function focus(low: number, high: number, up: THREE.Vector3, hidden: ReadonlySet<string>) {
    for (const e of entries) {
      const lines = e.lines;
      lines.visible = false;
      if (!enabled || hidden.has("outer")) continue;
      let bottom = Infinity, top = -Infinity;
      for (const { chunk, first } of e.chunks) {
        const { at, xyz, style } = chunk.beads;
        let a = Math.max(0, low - first), b = Math.min(at.length - 2, high - first);
        if (a > b || at[a] === at[b + 1]) continue;
        while (at[a] === at[a + 1]) a++;
        while (at[b] === at[b + 1]) b--;
        const project = (i: number) => up.y * xyz[i * 3 + 1] + up.z * xyz[i * 3 + 2];
        bottom = Math.min(bottom, project(at[a]) - style[at[a] * STYLE_WORDS + 3] / 1000);
        top = Math.max(top, project(at[b]));
      }
      if (top < bottom) continue;
      const shift = lines.parent!.getWorldPosition(new THREE.Vector3()).dot(up);
      e.lower.set(up, -bottom - shift + 0.01);
      e.upper.set(up, -top - shift - 0.01).negate();
      lines.visible = true;
    }
    report();
  }

  return { set, focus, toggle(on: boolean) { enabled = on; pump(); } };
}
