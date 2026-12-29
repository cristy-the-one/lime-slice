/**
 * A pool of light on the bed under each part, in the part's colour: it sets the part down on the dark stage and says
 * which it is (docs/plan-beta-interface.md B7). One quad a part, all in one draw, so a plate of hundreds costs nothing.
 */
import * as THREE from "three";
import { hexToThree } from "./theme.ts";

type Vec3 = [number, number, number];
export interface PooledPart {
  /** The part's box in the view's print space, millimetres. */
  min: readonly number[];
  max: readonly number[];
  /** `#rrggbb` */
  colour: string;
}

/** How far over the bed a part may hang before its light is gone. */
const FADE_MM = 60;
const SIZE = 64;

/** How bright the pool is under a part `lift` mm over the bed: whole on it, none at `FADE_MM`. */
export function poolStrength(lift: number): number {
  return Math.max(0, 1 - Math.max(0, lift) / FADE_MM) ** 2;
}

/** The quad of a part's pool: its footprint and a margin that grows with it. */
export function poolQuad(part: Pick<PooledPart, "min" | "max">): [number, number, number, number] {
  const margin = 4 + 0.22 * Math.max(part.max[0]! - part.min[0]!, part.max[1]! - part.min[1]!);
  return [part.min[0]! - margin, part.min[1]! - margin, part.max[0]! + margin, part.max[1]! + margin];
}

/** Brightest in the middle, nothing at the rim, a rounded square between. */
function falloff(): THREE.DataTexture {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    const x = Math.abs(((i % SIZE) + 0.5) / SIZE * 2 - 1);
    const y = Math.abs((Math.floor(i / SIZE) + 0.5) / SIZE * 2 - 1);
    const t = Math.max(0, 1 - (x ** 3 + y ** 3) ** (1 / 3));
    data.set([255, 255, 255, 255 * t * t * (3 - 2 * t)], i * 4);
  }
  const texture = new THREE.DataTexture(data, SIZE, SIZE);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function mountLightPools(scene: THREE.Scene, toScene: (x: number, y: number, z: number) => Vec3) {
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.MeshBasicMaterial({ map: falloff(), vertexColors: true, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.raycast = () => undefined;
  scene.add(mesh);
  const tint = new THREE.Color();
  return {
    /** The pools under `parts`, on the bed at `floor`. */
    set(parts: readonly PooledPart[], floor = 0): void {
      const position: number[] = [], uv: number[] = [], color: number[] = [], index: number[] = [];
      for (const part of parts) {
        const strength = poolStrength(part.min[2]! - floor);
        if (strength === 0) continue;
        const [x0, y0, x1, y1] = poolQuad(part);
        const at = position.length / 3;
        tint.setHex(hexToThree(part.colour)).multiplyScalar(strength);
        for (const [x, y, u, v] of [[x0, y0, 0, 0], [x1, y0, 1, 0], [x1, y1, 1, 1], [x0, y1, 0, 1]] as const) {
          position.push(...toScene(x, y, floor + 0.03));
          uv.push(u, v);
          color.push(tint.r, tint.g, tint.b);
        }
        index.push(at, at + 1, at + 2, at, at + 2, at + 3);
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
      geometry.setIndex(index);
      mesh.visible = index.length > 0;
    },
    dispose(): void {
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
    },
  };
}
