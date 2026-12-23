/**
 * How much of the light around it each bead in the 3D Preview loses to the beads beside and above it. The beads are drawn
 * once into a target that holds where they are, and each pixel then looks at the beads around it, out to a few layers'
 * reach: one that stands higher takes light away. So the shade comes from beads that are really drawn there: a groove
 * between two beads, the depth of an open infill cell, the underside of a slope.
 *
 * It loads the first time the print is shown as printed (`view3d.ts`), which the bead shader reads as `shadeMap`.
 */
import * as THREE from "three";

/** How far a bead's shade reaches, in millimetres: across an infill cell, and a dozen layers down into it. */
const REACH_MM = 6;
/** The reach on screen is kept between these, in pixels: under the first there is nothing to see, past the second it costs. */
const MIN_REACH_PX = 3;
const MAX_REACH_PX = 110;
/** About a bead's width: how fine the surface is that the shade is worked out on. */
const BEAD_MM = 0.45;
const DIRECTIONS = 8;
const STEPS = 6;
/** A bead this little above the surface takes no light: the steps of a gentle slope would else shade themselves. */
const BIAS = 0.08;
const STRENGTH = 2.6;

const COVER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const SHADE = `
uniform highp sampler2D where;
uniform vec2 size;
uniform vec3 eye;
/** Pixels one millimetre covers at a distance of one millimetre. */
uniform float pxPerMm;
varying vec2 vUv;
vec4 at(ivec2 p) { return texelFetch(where, clamp(p, ivec2(0), ivec2(size) - 1), 0); }
/** The step to the neighbour on the nearer surface, so a normal at an edge belongs to one side of it. */
vec3 run(vec4 here, vec4 next, vec4 last) {
  vec3 a = next.xyz - here.xyz;
  vec3 b = here.xyz - last.xyz;
  if (next.a < 0.5) return b;
  if (last.a < 0.5) return a;
  return dot(a, a) < dot(b, b) ? a : b;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 here = at(p);
  if (here.a < 0.5) { gl_FragColor = vec4(1.0); return; }
  vec3 toEye = eye - here.xyz;
  float far = length(toEye);
  // Beads a few pixels wide are read across, for the surface they make together: their own grooves would only shimmer.
  int wide = clamp(int(ceil(18.0 * far / (${BEAD_MM.toFixed(2)} * pxPerMm))), 1, 5);
  vec3 normal = cross(run(here, at(p + ivec2(wide, 0)), at(p - ivec2(wide, 0))), run(here, at(p + ivec2(0, wide)), at(p - ivec2(0, wide))));
  float len = length(normal);
  if (len < 1e-12) { gl_FragColor = vec4(1.0); return; }
  normal /= len;
  if (dot(normal, toEye) < 0.0) normal = -normal;
  float reachPx = clamp(${REACH_MM.toFixed(1)} * pxPerMm / far, ${MIN_REACH_PX.toFixed(1)}, ${MAX_REACH_PX.toFixed(1)});
  float reach = reachPx * far / pxPerMm;
  // Four by four pixels share the directions between them, and the blur after puts them together.
  float turn = (float((p.x & 3) + ((p.y & 3) << 2)) + 0.5) / 16.0;
  float jitter = fract(turn * 7.0);
  float taken = 0.0;
  for (int d = 0; d < ${DIRECTIONS}; d++) {
    float angle = (float(d) + turn) * ${((2 * Math.PI) / DIRECTIONS).toFixed(6)};
    vec2 dir = vec2(cos(angle), sin(angle));
    float most = 0.0;
    for (int s = 0; s < ${STEPS}; s++) {
      float t = (float(s) + jitter) / ${STEPS.toFixed(1)};
      vec4 other = at(p + ivec2(round(dir * (float(wide) + t * t * reachPx))));
      if (other.a < 0.5) continue;
      vec3 v = other.xyz - here.xyz;
      float dist = length(v);
      if (dist < 1e-5) continue;
      float up = dot(normal, v) / dist - ${BIAS.toFixed(2)};
      most = max(most, up * clamp(1.0 - dist / reach, 0.0, 1.0));
    }
    taken += most;
  }
  gl_FragColor = vec4(vec3(clamp(1.0 - taken * ${(STRENGTH / DIRECTIONS).toFixed(4)}, 0.0, 1.0)), 1.0);
}`;

/** Averages the four by four pixels that shared the directions, only over the surface the pixel is on. */
const BLUR = `
uniform sampler2D shade;
uniform highp sampler2D where;
uniform vec2 size;
uniform vec3 eye;
uniform float pxPerMm;
varying vec2 vUv;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 here = texelFetch(where, p, 0);
  if (here.a < 0.5) { gl_FragColor = vec4(1.0); return; }
  float near = 6.0 * distance(eye, here.xyz) / pxPerMm;
  float sum = 0.0;
  float n = 0.0;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
    ivec2 q = clamp(p + ivec2(x, y), ivec2(0), ivec2(size) - 1);
    vec4 other = texelFetch(where, q, 0);
    if (other.a < 0.5 || distance(other.xyz, here.xyz) > near) continue;
    sum += texelFetch(shade, q, 0).r;
    n += 1.0;
  }
  gl_FragColor = vec4(vec3(n > 0.0 ? sum / n : 1.0), 1.0);
}`;

export interface BeadShade {
  /** The light left at each pixel, 0 to 1, for the frame about to be drawn. */
  readonly map: THREE.Texture;
  /**
   * Work the shade out for `camera`'s picture of `width` by `height` pixels. `drawWhere` draws the beads into the bound
   * target, writing each one's scene position with alpha 1.
   */
  draw(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, width: number, height: number, drawWhere: () => void): void;
  /** Bytes its targets hold on the graphics card. */
  bytes(): number;
  dispose(): void;
}

export function createBeadShade(): BeadShade {
  const where = new THREE.WebGLRenderTarget(1, 1, { format: THREE.RGBAFormat, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  const flat = { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false } as const;
  const raw = new THREE.WebGLRenderTarget(1, 1, { ...flat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const map = new THREE.WebGLRenderTarget(1, 1, flat);
  const shared = { where: { value: where.texture }, size: { value: new THREE.Vector2(1, 1) }, eye: { value: new THREE.Vector3() }, pxPerMm: { value: 1 } };
  const plain = { depthTest: false, depthWrite: false, vertexShader: COVER };
  const shade = new THREE.ShaderMaterial({ ...plain, uniforms: shared, fragmentShader: SHADE });
  const blur = new THREE.ShaderMaterial({ ...plain, uniforms: { ...shared, shade: { value: raw.texture } }, fragmentShader: BLUR });
  const cover = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shade);
  cover.frustumCulled = false;
  const flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  return {
    map: map.texture,
    draw(renderer, camera, width, height, drawWhere) {
      if (map.width !== width || map.height !== height) {
        for (const target of [where, raw, map]) target.setSize(width, height);
        shared.size.value.set(width, height);
      }
      shared.eye.value.copy(camera.position);
      shared.pxPerMm.value = (height * camera.zoom) / (2 * Math.tan((camera.fov * Math.PI) / 360));
      const previous = renderer.getRenderTarget();
      const clear = renderer.getClearColor(new THREE.Color());
      const clearAlpha = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(where);
      renderer.clear();
      drawWhere();
      cover.material = shade;
      renderer.setRenderTarget(raw);
      renderer.render(cover, flatCamera);
      cover.material = blur;
      renderer.setRenderTarget(map);
      renderer.render(cover, flatCamera);
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clear, clearAlpha);
    },
    bytes: () => map.width * map.height * (16 + 4 + 1 + 1),
    dispose() {
      for (const target of [where, raw, map]) target.dispose();
      shade.dispose();
      blur.dispose();
      cover.geometry.dispose();
    },
  };
}
