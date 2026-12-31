/** A small lit ball of a material, as the Material card and the designer's list show it. No WebGL: a list needs dozens. */
import type { Look } from "./looks.ts";
import { programOf, PRINTED } from "./looks.ts";
import { linearColour, runProgram } from "./material-nodes.ts";
import type { Vec3 } from "./pivot.ts";

const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const LIGHTS: [Vec3, number][] = [[unit([0.5, -0.65, 0.75]), 2.4], [unit([-0.8, -0.35, 0.3]), 0.7]];
/** A plain room to reflect: a dark floor, a light wall, a bright window above. */
const room = (d: Vec3, blur: number): number => {
  const window = Math.exp(-((1 - dot(d, unit([-0.35, -0.5, 0.8]))) / (0.03 + blur * 0.5))) * (1.6 - blur);
  return 0.12 + 0.55 * (0.5 + 0.5 * Math.tanh((d[2] + 0.05) * (6 - 5 * blur))) + window;
};

/** `size` × `size` pixels, RGBA, see-through around the ball. The ball is `across` mm wide. Filament takes the part's colour. */
export function swatchPixels(look: Look, partColour: string, size: number, across = 24): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(size * size * 4), own = linearColour(partColour), base = look.colour && look !== PRINTED ? linearColour(look.colour) : own, program = programOf(look);
  const around = 1.5 / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (2 * (x + 0.5)) / size - 1, w = 1 - (2 * (y + 0.5)) / size, r2 = (u * u + w * w) / 0.94 ** 2;
    const edge = Math.min(1, Math.max(0, (1 - Math.sqrt(r2)) / around));
    if (edge <= 0) continue;
    let n: Vec3 = [u / 0.94, -Math.sqrt(Math.max(0, 1 - r2)), w / 0.94];
    // Turned a little, so rings show their ends and their sides.
    const at: Vec3 = [n[0] * 0.92 + n[1] * 0.2, n[1] * 0.8 - n[2] * 0.52, n[2] * 0.82 + n[1] * 0.55].map((v) => (v * across) / 2 + 7) as Vec3;
    const s = program ? runProgram(program, at, own) : {};
    if (program?.reach) {
      // A relief leans the surface. It is read a pixel apart, so that what is finer does not flicker.
      const reach = Math.max(program.reach, across / size / 2);
      const [x1, y1, z1] = [0, 1, 2].map((k) => ((runProgram(program, at.map((v, i) => (i === k ? v + reach : v)) as Vec3, own).bump ?? 0) - (s.bump ?? 0)) / reach) as Vec3;
      const lean: Vec3 = [0.92 * x1, 0.2 * x1 + 0.8 * y1 + 0.55 * z1, 0.82 * z1 - 0.52 * y1], along = dot(lean, n);
      n = unit(n.map((v, i) => v - (lean[i]! - along * v)) as Vec3);
    }
    const colour = s.colour ?? base, rough = Math.max(0.03, s.roughness ?? look.roughness), metal = s.metal ?? look.metal, coat = s.coat ?? look.coat, clear = s.clear ?? look.clear;
    const back = 2 * n[1] * -1, d: Vec3 = [n[0] * back, -1 * -1 + n[1] * back, n[2] * back];
    const facing = Math.max(0, -n[1]), rim = (1 - facing) ** 5;
    const mirror = room(d, rough), coated = room(d, look.coatRoughness) * coat * (0.04 + 0.96 * rim);
    const shade = [0, 1, 2].map((k) => {
      let v = 0;
      for (const [to, strength] of LIGHTS) {
        const half = unit([to[0], to[1] - 1, to[2]]), power = 2 / rough ** 3;
        const shine = Math.max(0, dot(n, half)) ** power * (power + 8) * 0.02;
        const f0 = 0.04 + (colour[k]! - 0.04) * metal;
        v += strength * Math.max(0, dot(n, to)) * (colour[k]! * (1 - metal) * 0.32 + f0 * shine);
      }
      v += colour[k]! * (1 - metal) * (0.16 + 0.1 * n[2]) + (metal * colour[k]! + (1 - metal) * (0.04 + 0.5 * rim * (1 - rough))) * mirror * (0.35 + 0.65 * metal) + coated;
      // What shows through: the room behind, bent, in the material's colour.
      return clear > 0 ? v * (1 - clear * 0.75) + clear * 0.75 * colour[k]! * room([-n[0] * 0.8, 0.6, -n[2] * 0.8], rough) : v;
    });
    const i = (y * size + x) * 4;
    for (let k = 0; k < 3; k++) { const v = Math.min(1, shade[k]!); out[i + k] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); }
    out[i + 3] = 255 * edge;
  }
  return out;
}
