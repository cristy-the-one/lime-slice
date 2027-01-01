/**
 * How Pose draws a part that has a material (docs/plan-materials.md, M1): metal that mirrors a room, wood with its grain.
 * A part of plain filament keeps the look Pose always had, and costs what it always did.
 */
import * as THREE from "three";
import { programOf, type Look } from "./looks.ts";
import { patternShader } from "./material-glsl.ts";
import type { PoseLook } from "./pose-look.ts";

/** Lit up in its own colour when selected, as every part is, and a little when it is in the chain. */
const EMIT: Record<PoseLook, number> = { part: 0, selected: 0.07, chain: 0.03 };

export interface PoseSurfaces {
  /** The material for a part of this look and colour. The same one again for the same two. A pattern starts at the part's own zero, `seat` under its mesh's (`meshSeat`). */
  of(look: Look, colour: string, drawn: PoseLook, seat?: number): THREE.MeshPhysicalMaterial;
  /** Let go of those no `of` since the last sweep asked for. */
  sweep(): void;
}

/** What metal mirrors: a dark room with bright windows, so a flat face shows light and dark. Its up is Z. */
function studio(): THREE.Scene {
  const scene = new THREE.Scene(), wall = (brightness: number) => new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(brightness), side: THREE.DoubleSide });
  const shades = [0.32, 0.26, 0.42, 0.22, 0.75, 0.07].map(wall);
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(20, 20, 12), shades));
  const window = (x: number, y: number, z: number, width: number, height: number, brightness: number) => {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), wall(brightness));
    pane.position.set(x, y, z);
    pane.lookAt(0, 0, 0);
    scene.add(pane);
  };
  window(6, -7, 4, 5, 5, 9);
  window(-9, -2, 1.5, 2.2, 7, 5);
  window(2, 9, 2.5, 9, 1.6, 4);
  window(9, 4, 0, 1.6, 6, 3);
  window(0, 0, 5.8, 7, 3, 6);
  return scene;
}

export function poseSurfaces(renderer: THREE.WebGLRenderer): PoseSurfaces {
  let room: THREE.Texture | null = null;
  const roomLight = (): THREE.Texture => {
    if (room) return room;
    const maker = new THREE.PMREMGenerator(renderer), scene = studio();
    room = maker.fromScene(scene, 0.02, 0.1, 100).texture;
    scene.traverse((one) => { if (one instanceof THREE.Mesh) { one.geometry.dispose(); for (const paint of [one.material].flat()) paint.dispose(); } });
    maker.dispose();
    return room;
  };
  const held = new Map<Look, Map<string, THREE.MeshPhysicalMaterial>>();
  let asked = new Set<THREE.MeshPhysicalMaterial>();

  const make = (look: Look, colour: string, drawn: PoseLook, seat: number): THREE.MeshPhysicalMaterial => {
    const seen = look.clear > 0.5;
    const material = new THREE.MeshPhysicalMaterial({
      color: colour, roughness: look.roughness, metalness: look.metal, // Nodes may give a coat where the look has none, and the shader only has one when this is above zero.
      clearcoat: look.graph?.surface.coat === undefined ? look.coat : Math.max(0.001, look.coat), clearcoatRoughness: look.coatRoughness, ior: Math.min(2.3, look.ior),
      envMap: roomLight(), envMapIntensity: seen ? 1 : 0.18 + 0.72 * look.metal, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      emissive: colour, emissiveIntensity: EMIT[drawn],
      // Clear glass is mostly what is behind it, frosted glass mostly itself.
      ...(seen ? { transparent: true, opacity: 0.24 + 0.9 * look.roughness, depthWrite: false } : {}),
    });
    const program = programOf(look);
    if (program) {
      const { source, numbers } = patternShader(program);
      // Two materials that differ in their numbers alone share one shader.
      material.customProgramCacheKey = () => `${program.reach > 0}${source}`;
      material.onBeforeCompile = (parts) => {
        parts.uniforms.limeK = { value: numbers };
        parts.uniforms.limeReach = { value: program.reach };
        parts.uniforms.limeSeat = { value: seat };
        parts.vertexShader = parts.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vLimeAt;\nuniform float limeSeat;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvLimeAt = position + vec3(0.0, 0.0, limeSeat);");
        parts.fragmentShader = parts.fragmentShader
          .replace("#include <common>", `#include <common>\nvarying vec3 vLimeAt;\nuniform mat3 normalMatrix;\nuniform float limeReach;\n${source}`)
          .replace("#include <color_fragment>", "#include <color_fragment>\nfloat limeRough = roughness, limeMetal = metalness, limeCoat = 0.0, limeClear = 0.0, limeBump = 0.0;\n#ifdef USE_CLEARCOAT\nlimeCoat = clearcoat;\n#endif\nlimePattern(vLimeAt, diffuse, diffuseColor.rgb, limeRough, limeMetal, limeCoat, limeClear, limeBump);")
          .replace("#include <roughnessmap_fragment>", "float roughnessFactor = limeRough;")
          .replace("#include <metalnessmap_fragment>", "float metalnessFactor = limeMetal;")
          .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\nmaterial.clearcoat = clamp(limeCoat, 0.0, 1.0);\n#endif")
          .replace("#include <normal_fragment_maps>", program.reach > 0 ? `#include <normal_fragment_maps>
{
  // As the renderers read it, and fading out where the pattern is finer than a pixel.
  vec3 c; float r, m, o, s; vec3 slope; float reach = limeReach;
  for (int axis = 0; axis < 3; axis++) {
    float there = limeBump; vec3 to = vec3(0.0); to[axis] = reach;
    limePattern(vLimeAt + to, diffuse, c, r, m, o, s, there);
    slope[axis] = (there - limeBump) / reach;
  }
  float fine = 1.0 - smoothstep(8.0, 40.0, length(fwidth(vLimeAt)) / reach);
  vec3 g = normalMatrix * slope * fine;
  normal = normalize(normal - (g - dot(g, normal) * normal) * faceDirection);
}` : "#include <normal_fragment_maps>");
      };
    }
    return material;
  };

  return {
    of(look, colour, drawn, seat = 0) {
      const from = programOf(look) ? seat : 0, key = `${colour}|${drawn}|${from}`, list = held.get(look) ?? new Map<string, THREE.MeshPhysicalMaterial>();
      held.set(look, list);
      let material = list.get(key);
      if (!material) list.set(key, (material = make(look, colour, drawn, from)));
      asked.add(material);
      return material;
    },
    sweep() {
      for (const [look, list] of held) {
        for (const [key, material] of list) if (!asked.has(material) && list.delete(key)) material.dispose();
        if (!list.size) held.delete(look);
      }
      asked = new Set();
    },
  };
}
