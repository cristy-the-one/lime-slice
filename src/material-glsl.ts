/** A material's steps as a shader for Pose (docs/plan-materials.md, M4): what `runProgram` does, written out as GLSL. */
import { STEP, STEP_SIZE, SURFACE_INPUTS, type Program } from "./material-nodes.ts";

/** The steps' own functions, as in `pattern.rs`. */
const FUNCTIONS = /* glsl */ `
uint limeHash(ivec3 p) {
  uint h = uint(p.x) * 0x8da6b343u ^ uint(p.y) * 0xd8163841u ^ uint(p.z) * 0xcb1ab31fu;
  h = (h ^ (h >> 13)) * 0x5bd1e995u;
  return h ^ (h >> 15);
}
float limeCorner(ivec3 cell, vec3 g) {
  uint h = limeHash(cell) & 15u;
  float u = h < 8u ? g.x : g.y;
  float v = h < 4u ? g.y : (h == 12u || h == 14u) ? g.x : g.z;
  return ((h & 1u) != 0u ? -u : u) + ((h & 2u) != 0u ? -v : v);
}
float limeNoise(vec3 p) {
  vec3 base = floor(p), f = p - base, w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec3 c = ivec3(base);
  float r[4];
  for (int n = 0; n < 4; n++) {
    ivec3 o = ivec3(0, n & 1, n >> 1);
    r[n] = mix(limeCorner(c + o, f - vec3(o)), limeCorner(c + o + ivec3(1, 0, 0), f - vec3(o) - vec3(1.0, 0.0, 0.0)), w.x);
  }
  return mix(mix(r[0], r[1], w.y), mix(r[2], r[3], w.y), w.z);
}
float limeCloud(vec3 p, float detail) {
  float sum = 0.0, weight = 1.0, total = 0.0;
  for (int n = 0; n < 6; n++) {
    if (float(n) >= floor(detail + 0.5)) break;
    sum += weight * limeNoise(p); total += weight; weight *= 0.5;
    p = p * 2.0 + vec3(5.1, 1.7, 9.2);
  }
  return clamp(0.5 + 0.8 * sum / max(total, 1e-4), 0.0, 1.0);
}
float limeWave(float v) { return 1.0 - abs(2.0 * fract(v) - 1.0); }
float limeCell(vec3 p) {
  ivec3 base = ivec3(floor(p));
  float best = 1e30, value = 0.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec3 at = base + ivec3(i, j, k);
    uint h = limeHash(at);
    vec3 d = vec3(at) + vec3(uvec3(h, h >> 10, h >> 20) & 1023u) / 1023.0 - p;
    if (dot(d, d) < best) { best = dot(d, d); value = float(limeHash(at.zxy) & 65535u) / 65535.0; }
  }
  return value;
}
float limeEdge(vec3 p) {
  ivec3 base = ivec3(floor(p));
  float best = 1e30, away = 1e30; vec3 near = vec3(0.0), points[27]; int n = 0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    ivec3 at = base + ivec3(i, j, k);
    uint h = limeHash(at);
    vec3 to = vec3(at) + vec3(uvec3(h, h >> 10, h >> 20) & 1023u) / 1023.0 - p;
    points[n++] = to;
    if (dot(to, to) < best) { best = dot(to, to); near = to; }
  }
  for (n = 0; n < 27; n++) {
    vec3 across = points[n] - near;
    float far = dot(across, across);
    if (far > 1e-8) away = min(away, 0.5 * dot(across, points[n] + near) / sqrt(far));
  }
  return clamp(2.0 * away, 0.0, 1.0);
}
float limeTurn(vec2 p) { float t = atan(p.y, p.x) / 6.283185307; return t < 0.0 ? t + 1.0 : t; }
float limeBricks(vec3 p, vec3 size) {
  float row = floor(p.z / size.y), along = (p.x + p.y) / size.x + 0.5 * float(int(row) & 1);
  return fract(along) * size.x < size.z || (p.z / size.y - row) * size.y < size.z ? 0.0 : 1.0;
}
`;

export interface PatternShader {
  /** The functions and `limePattern`, which writes what the material's nodes give and leaves the rest. */
  source: string;
  /** The material's numbers, four for each entry of `limeK`. They are not in the source: a number that is dragged needs no new shader. */
  numbers: Float32Array;
}

export function patternShader(program: Program): PatternShader {
  const numbers: number[] = [], held = (...v: number[]): string => { numbers.push(...[0, 1, 2, 3].map((i) => v[i] ?? 0)); return `limeK[${numbers.length / 4 - 1}]`; };
  const lines: string[] = [], { code } = program, names = ["colour", "roughness", "metal", "coat", "clear", "bump"];
  for (let i = 0; i < code.length; i += STEP_SIZE) {
    const [op, to, ia, ib, ic, ...k] = code.slice(i, i + STEP_SIZE) as [number, number, number, number, number, ...number[]];
    const a = `s${ia}`, b = `s${ib}`, c = `s${ic}`, k3 = () => `${held(...k.slice(0, 3))}.xyz`, scaled = `${a} / max(${b}.x, 1e-4)`, axis = "xyz"[k[0]!];
    const one = (v: string) => `vec3(${v})`;
    const step: Record<number, () => string> = {
      [STEP.set]: k3,
      [STEP.place]: () => "at",
      [STEP.partColour]: () => "own",
      [STEP.stretch]: () => `${a} / ${k3()}`,
      [STEP.bend]: () => `${a} + ${c}.x * vec3(limeNoise(${scaled}), limeNoise(${scaled} + vec3(17.3, 0.0, 0.0)), limeNoise(${scaled} + vec3(0.0, 31.7, 0.0)))`,
      [STEP.noise]: () => one(`limeCloud(${scaled}, ${c}.x)`),
      [STEP.rings]: () => one(`limeWave(length(${a}.${["yz", "xz", "xy"][k[0]!]}) / max(${b}.x, 1e-4))`),
      [STEP.stripes]: () => one(`limeWave(${a}.${axis} / max(${b}.x, 1e-4))`),
      [STEP.checks]: () => one(`float((int(floor(${a}.x / max(${b}.x, 1e-4))) + int(floor(${a}.y / max(${b}.x, 1e-4))) + int(floor(${a}.z / max(${b}.x, 1e-4)))) & 1)`),
      [STEP.bricks]: () => one(`limeBricks(${a}, ${k3()})`),
      [STEP.cells]: () => one(`limeCell(${scaled})`),
      [STEP.move]: () => `${a} - ${k3()}`,
      [STEP.distance]: () => { const d = `(${a} - ${k3()})`, m = k[3]!; return one(`${m > 3 ? `${d}.${"xyz"[m - 4]}` : `length(${d}${m ? `.${["yz", "xz", "xy"][m - 1]}` : ""})`} / max(${b}.x, 1e-4)`); },
      [STEP.angle]: () => one(`limeTurn(${a}.${["yz", "xz", "xy"][k[0]!]}) * ${b}.x`),
      [STEP.repeat]: () => { const v = `(${a}.x / max(${b}.x, 1e-4))`; return one([`limeWave(${v})`, `fract(${v})`, `0.5 - 0.5 * cos(6.283185307 * ${v})`, `step(1.0, ${v})`][k[0]!]!); },
      [STEP.edge]: () => one(`limeEdge(${scaled})`),
      [STEP.stop]: () => { const from = held(k[0]!, Math.max(k[1]! - k[0]!, 1e-5)); return `mix(${b}, ${c}, clamp((${a}.x - ${from}.x) / ${from}.y, 0.0, 1.0))`; },
      [STEP.mix]: () => `mix(${a}, ${b}, clamp(${c}.x, 0.0, 1.0))`,
      [STEP.math]: () => one([`${a}.x + ${b}.x`, `${a}.x - ${b}.x`, `${a}.x * ${b}.x`, `${a}.x / (abs(${b}.x) < 1e-6 ? 1e-6 : ${b}.x)`, `min(${a}.x, ${b}.x)`, `max(${a}.x, ${b}.x)`, `pow(max(${a}.x, 0.0), ${b}.x)`][k[0]!]!),
      [STEP.range]: () => one(`mix(${b}.x, ${c}.x, clamp(${a}.x, 0.0, 1.0))`),
    };
    lines.push(op === STEP.out ? `  ${names[SURFACE_INPUTS.indexOf(SURFACE_INPUTS[k[0]!]!)]} = ${a}${k[0] === 0 ? "" : ".x"};` : `  s${to} = ${step[op]!()};`);
  }
  if (program.slots) lines.unshift(`  vec3 ${Array.from({ length: program.slots }, (_, i) => `s${i}`).join(", ")};`);
  if (!numbers.length) held();
  return {
    source: `uniform vec4 limeK[${numbers.length / 4}];\n${FUNCTIONS}\nvoid limePattern(vec3 at, vec3 own, inout vec3 colour, inout float roughness, inout float metal, inout float coat, inout float clear, inout float bump) {\n${lines.join("\n")}\n}\n`,
    numbers: Float32Array.from(numbers),
  };
}
