/** The meshes of seated springs at their lengths, kept across calls. Each thread that draws keeps its own. */
import type { SpringParams } from "../src/model-spring.ts";
import { springMeshForLength, SpringMeshCache } from "../src/pose-springs.ts";

/** Per-length spring meshes kept across calls, capped by bytes. */
export const SPRING_MESHES = new SpringMeshCache(32 * 1024 * 1024);

/** A seated spring's mesh at `length` from this thread's cache. Null when the mesher cannot build it. */
export function springMeshAt(params: SpringParams, length: number): Float32Array | null {
  return springMeshForLength(params, length, SPRING_MESHES);
}
