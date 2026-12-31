/**
 * Materials that vary over a part (docs/plan-materials.md, M4): nodes that turn a place in the part into colour, roughness
 * and the rest. `compileMaterial` flattens them into a list of small steps. The Rust renderer (`pattern.rs`), its CUDA twin
 * and Pose's shader (`material-glsl.ts`) run that same list, and `runProgram` here does for swatches and tests. The four
 * have to stay in step: a step's number and its constants mean the same in each.
 */
import { colourRgb, readPartColour } from "./part-colour.ts";
import type { Vec3 } from "./pivot.ts";

/** An input: a number, a colour, or what another node gives. */
export type Input = number | string | { node: string };

export interface MaterialNode {
  id: string;
  kind: NodeKind;
  /** Its inputs and settings, by the names in `NODES`. */
  in?: Record<string, Input>;
  /** A ramp's colours: each at a place from 0 to 1. */
  stops?: [number, string][];
  axis?: "x" | "y" | "z";
  op?: MathOp;
  /** What a distance is measured from. */
  shape?: DistanceShape;
  /** How a number repeats. */
  form?: RepeatForm;
  /** Cells: how far to the edge, in place of a number for each. */
  edge?: boolean;
  /** A ramp whose colours change at once at each stop. */
  hard?: boolean;
  /** Where the designer draws it. */
  at?: [number, number];
}

export interface Graph {
  nodes: MaterialNode[];
  /** What the surface takes, by the names in `SURFACE`. What is absent is the look's own number. */
  surface: Partial<Record<SurfaceInput, Input>>;
}

export type Plug = "place" | "number" | "colour";
export const MATH_OPS = ["add", "subtract", "multiply", "divide", "smaller", "larger", "power"] as const;
export type MathOp = (typeof MATH_OPS)[number];

export const SHAPES = ["point", "line", "plane"] as const;
export type DistanceShape = (typeof SHAPES)[number];
export const FORMS = ["up and down", "saw", "sine", "step"] as const;
export type RepeatForm = (typeof FORMS)[number];
export const MAX_STOPS = 16;

interface Slot {
  plug: Plug;
  label: string;
  /** What it is when nothing is said. A place without one is the place on the part. */
  value?: number | string;
  min?: number;
  max?: number;
  /** A number that is typed, never wired. */
  typed?: true;
}
const place: Slot = { plug: "place", label: "Place" };
const size = (label: string, value: number): Slot => ({ plug: "number", label, value, min: 0.01, max: 1000 });
const typed = (label: string, value: number): Slot => ({ ...size(label, value), typed: true });
const share = (label: string, value: number): Slot => ({ plug: "number", label, value, min: 0, max: 1 });
const any = (label: string, value: number): Slot => ({ plug: "number", label, value, min: -1000, max: 1000 });

const spot = { x: { ...any("X", 0), typed: true }, y: { ...any("Y", 0), typed: true }, z: { ...any("Z", 0), typed: true } } as const satisfies Record<string, Slot>;

/** The nodes, with what each takes and gives. Lengths are millimetres. */
export const NODES = {
  place: { label: "Place in the part", gives: "place", in: {} },
  partColour: { label: "Part colour", gives: "colour", in: {} },
  stretch: { label: "Stretch", gives: "place", in: { place, x: typed("X", 1), y: typed("Y", 1), z: typed("Z", 1) } },
  bend: { label: "Bend", gives: "place", in: { place, size: size("Size", 20), by: { ...any("By, mm", 2), min: 0 } } },
  move: { label: "Move", gives: "place", in: { place, ...spot } },
  noise: { label: "Noise", gives: "number", in: { place, size: size("Size", 10), detail: { plug: "number", label: "Detail", value: 3, min: 1, max: 6 } } },
  rings: { label: "Rings", gives: "number", axis: true, in: { place, size: size("Spacing", 4) } },
  stripes: { label: "Stripes", gives: "number", axis: true, in: { place, size: size("Spacing", 1) } },
  checks: { label: "Checks", gives: "number", in: { place, size: size("Size", 10) } },
  bricks: { label: "Bricks", gives: "number", in: { place, long: typed("Length", 20), high: typed("Height", 8), gap: typed("Gap", 1) } },
  cells: { label: "Cells", gives: "number", edge: true, in: { place, size: size("Size", 4) } },
  distance: { label: "Distance", gives: "number", shape: true, axis: true, in: { place, ...spot, size: size("Is 1 at, mm", 20) } },
  angle: { label: "Angle", gives: "number", axis: true, in: { place, times: size("Times round", 1) } },
  ramp: { label: "Colour ramp", gives: "colour", stops: true, in: { value: share("Value", 0.5) } },
  mix: { label: "Mix colours", gives: "colour", in: { a: { plug: "colour", label: "From", value: "#ffffff" }, b: { plug: "colour", label: "To", value: "#000000" }, share: share("Share", 0.5) } },
  repeat: { label: "Repeat", gives: "number", form: true, in: { value: any("Value", 0), size: size("Every", 1) } },
  math: { label: "Math", gives: "number", op: true, in: { a: any("A", 0), b: any("B", 1) } },
  range: { label: "Range", gives: "number", in: { value: share("Value", 0.5), from: any("From", 0), to: any("To", 1) } },
} as const satisfies Record<string, { label: string; gives: Plug; in: Record<string, Slot>; axis?: true; stops?: true; op?: true; shape?: true; form?: true; edge?: true }>;
export type NodeKind = keyof typeof NODES;
export const NODE_KINDS = Object.keys(NODES) as NodeKind[];

/** What a surface takes. */
export const SURFACE = {
  colour: { plug: "colour", label: "Colour", value: "#ffffff" },
  roughness: share("Roughness", 0.5),
  metal: share("Metal", 0),
  coat: share("Clear coat", 0),
  clear: share("See-through", 0),
  bump: { plug: "number", label: "Bump, mm", value: 0, min: -5, max: 5 },
} as const satisfies Record<string, Slot>;
export type SurfaceInput = keyof typeof SURFACE;
export const SURFACE_INPUTS = Object.keys(SURFACE) as SurfaceInput[];

/** Steps by number: `pattern.rs` and `raytrace_cuda.cu` hold the same list. */
export const STEP = { set: 0, place: 1, partColour: 2, stretch: 3, bend: 4, noise: 5, rings: 6, stripes: 7, checks: 8, bricks: 9, cells: 10, stop: 11, mix: 12, math: 13, range: 14, out: 15, move: 16, distance: 17, angle: 18, repeat: 19, edge: 20 } as const;
/** Each step: its number, where its result goes, three places it reads, and four constants. */
export const STEP_SIZE = 9;
/** How many of a step's three places it reads. */
const READS: Record<number, number> = { ...Object.fromEntries(Object.values(STEP).map((op) => [op, 2])), [STEP.set]: 0, [STEP.place]: 0, [STEP.partColour]: 0, [STEP.stretch]: 1, [STEP.bricks]: 1, [STEP.move]: 1, [STEP.out]: 1, [STEP.bend]: 3, [STEP.noise]: 3, [STEP.stop]: 3, [STEP.mix]: 3, [STEP.range]: 3 };
/** What a renderer has room for: one material's steps, and the results it holds at a time (`pattern.rs`, `raytrace_cuda.cu`). */
const MAX_STEPS = 512, MAX_HELD = 96;
export const MAX_NODES = 200;

export interface Program {
  /** `STEP_SIZE` numbers a step. */
  code: number[];
  /** How many results it holds at a time. */
  slots: number;
  /** How far apart the bump is read, mm. 0 without a bump. */
  reach: number;
}

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const linearColour = (hex: string): Vec3 => colourRgb(hex).map((v) => linear(v / 255)) as Vec3;

const slotsOf = (kind: NodeKind): Record<string, Slot> => NODES[kind].in;
const isLink = (input: Input | undefined): input is { node: string } => typeof input === "object" && input !== null;

/** Why this is no material graph, in a sentence, or null. */
export function graphRefusal(graph: unknown): string | null {
  const g = graph as Graph | null;
  if (!g || typeof g !== "object" || !Array.isArray(g.nodes) || !g.surface || typeof g.surface !== "object") return "A material needs nodes and a surface.";
  if (g.nodes.length > MAX_NODES) return `A material takes at most ${MAX_NODES} nodes.`;
  const byId = new Map<string, MaterialNode>();
  for (const node of g.nodes) {
    if (!node || typeof node.id !== "string" || !node.id) return "Each node needs an id.";
    if (byId.has(node.id)) return `Two nodes are called "${node.id}".`;
    if (!Object.hasOwn(NODES, node.kind)) return `"${String(node.kind)}" is not a node. The nodes are ${NODE_KINDS.join(", ")}.`;
    byId.set(node.id, node);
  }
  const check = (where: string, slot: Slot, input: Input): string | null => {
    if (isLink(input)) {
      const from = byId.get(input.node);
      if (!from) return `${where} takes node "${input.node}", which is not there.`;
      const gives = NODES[from.kind].gives;
      return gives === slot.plug ? null : `${where} takes a ${slot.plug}, and "${input.node}" gives a ${gives}.`;
    }
    if (slot.plug === "place") return `${where} takes a node that gives a place.`;
    if (slot.plug === "colour") return readPartColour(input) ? null : `${where} is a colour like "#1c1c1e", or a node.`;
    return typeof input === "number" && Number.isFinite(input) && input >= slot.min! && input <= slot.max! ? null : `${where} is a number from ${slot.min} to ${slot.max}, or a node.`;
  };
  for (const node of g.nodes) {
    const slots = slotsOf(node.kind), kind = NODES[node.kind];
    for (const [key, input] of Object.entries(node.in ?? {})) {
      if (!Object.hasOwn(slots, key)) return `"${node.id}" (${node.kind}) has no input "${key}". It takes ${Object.keys(slots).join(", ") || "none"}.`;
      const wrong = check(`"${node.id}".${key}`, slots[key]!, input);
      if (wrong) return wrong;
    }
    if (node.axis !== undefined && (!("axis" in kind) || !["x", "y", "z"].includes(node.axis))) return `"${node.id}".axis is x, y or z, on rings, stripes, distance and angle.`;
    if (node.op !== undefined && (!("op" in kind) || !MATH_OPS.includes(node.op))) return `"${node.id}".op is ${MATH_OPS.join(", ")}, on math.`;
    if (node.shape !== undefined && (!("shape" in kind) || !SHAPES.includes(node.shape))) return `"${node.id}".shape is ${SHAPES.join(", ")}, on distance.`;
    if (node.form !== undefined && (!("form" in kind) || !FORMS.includes(node.form))) return `"${node.id}".form is ${FORMS.join(", ")}, on repeat.`;
    if (node.edge !== undefined && (!("edge" in kind) || typeof node.edge !== "boolean")) return `"${node.id}".edge is true or false, on cells.`;
    if (node.hard !== undefined && (!("stops" in kind) || typeof node.hard !== "boolean")) return `"${node.id}".hard is true or false, on ramp.`;
    if ("stops" in kind) {
      const stops = node.stops;
      if (!Array.isArray(stops) || stops.length < 2 || stops.length > MAX_STOPS) return `"${node.id}" is a ramp of 2 to ${MAX_STOPS} stops.`;
      if (stops.some((stop, i) => !Array.isArray(stop) || !(stop[0] >= 0 && stop[0] <= 1) || !readPartColour(stop[1]) || (i > 0 && stop[0] < stops[i - 1]![0]))) return `"${node.id}".stops are [place, "#rrggbb"], places from 0 to 1 in order.`;
    } else if (node.stops !== undefined) return `"${node.id}" (${node.kind}) has no stops.`;
  }
  for (const [key, input] of Object.entries(g.surface)) {
    if (!Object.hasOwn(SURFACE, key)) return `The surface has no "${key}". It takes ${SURFACE_INPUTS.join(", ")}.`;
    const wrong = check(`surface.${key}`, SURFACE[key as SurfaceInput], input as Input);
    if (wrong) return wrong;
  }
  // A node may not wait for itself.
  const done = new Set<string>(), open = new Set<string>();
  const turns = (id: string): boolean => {
    if (done.has(id)) return false;
    if (open.has(id)) return true;
    open.add(id);
    const loop = Object.values(byId.get(id)!.in ?? {}).some((input) => isLink(input) && turns(input.node));
    done.add(id);
    return loop;
  };
  const looped = g.nodes.find((node) => turns(node.id));
  return looped ? `"${looped.id}" takes its own result, through other nodes.` : null;
}

/** Gives each result a place only until it is read for the last time, and says how many places that takes. */
function pack(code: number[]): number {
  const last = new Map<number, number>(), place = new Map<number, number>(), free: number[] = [];
  const read = (i: number) => code.slice(i + 2, i + 2 + READS[code[i]!]!);
  let used = 0;
  for (let i = 0; i < code.length; i += STEP_SIZE) for (const from of read(i)) last.set(from, i);
  for (let i = 0; i < code.length; i += STEP_SIZE) {
    const from = read(i);
    from.forEach((one, n) => (code[i + 2 + n] = place.get(one)!));
    for (const one of new Set(from)) if (last.get(one) === i) free.push(place.get(one)!);
    if (code[i] === STEP.out) continue;
    const to = free.pop() ?? used++;
    place.set(code[i + 1]!, to);
    code[i + 1] = to;
  }
  return used;
}

/** The nodes the surface uses, as a list of steps. */
export function compileMaterial(graph: Graph): Program | { reason: string } {
  const wrong = graphRefusal(graph);
  if (wrong) return { reason: wrong };
  const code: number[] = [], byId = new Map(graph.nodes.map((node) => [node.id, node])), made = new Map<string, number>(), constants = new Map<string, number>();
  let slots = 0, least = Infinity;
  const step = (op: number, a = 0, b = 0, c = 0, k: readonly number[] = []): number => {
    code.push(op, slots, a, b, c, k[0] ?? 0, k[1] ?? 0, k[2] ?? 0, k[3] ?? 0);
    return slots++;
  };
  const constant = (value: readonly number[]): number => {
    const key = value.join(" ");
    if (!constants.has(key)) constants.set(key, step(STEP.set, 0, 0, 0, value));
    return constants.get(key)!;
  };
  let whole = -1;
  const take = (slot: Slot, input: Input | undefined): number => {
    if (isLink(input)) return build(input.node);
    const value = input ?? slot.value;
    if (value === undefined) return whole < 0 ? (whole = step(STEP.place)) : whole;
    return constant(typeof value === "string" ? linearColour(value) : [value, value, value]);
  };
  const build = (id: string): number => {
    const held = made.get(id);
    if (held !== undefined) return held;
    const node = byId.get(id)!, spec = slotsOf(node.kind);
    const of = (key: string) => take(spec[key]!, node.in?.[key]);
    const axis = ["x", "y", "z"].indexOf(node.axis ?? "z");
    for (const key of node.kind === "repeat" ? [] : ["size", "high"]) if (typeof (node.in?.[key] ?? spec[key]?.value) === "number") least = Math.min(least, (node.in?.[key] ?? spec[key]!.value) as number);
    let at: number;
    switch (node.kind) {
      case "place": at = take(place, undefined); break;
      case "partColour": at = step(STEP.partColour); break;
      case "stretch":
      case "move":
      case "distance": {
        // Three numbers into one step.
        const typed = ["x", "y", "z"].map((key) => node.in?.[key] ?? spec[key]!.value!);
        if (!typed.every((v) => typeof v === "number")) return fail(`"${id}": ${NODES[node.kind].label} takes typed numbers.`);
        if (node.kind === "distance") at = step(STEP.distance, of("place"), of("size"), 0, [...(typed as number[]), node.shape === "line" ? 1 + axis : node.shape === "plane" ? 4 + axis : 0]);
        else at = step(STEP[node.kind], of("place"), 0, 0, typed as number[]);
        break;
      }
      case "angle": at = step(STEP.angle, of("place"), of("times"), 0, [axis]); break;
      case "repeat": at = step(STEP.repeat, of("value"), of("size"), 0, [FORMS.indexOf(node.form ?? "up and down")]); break;
      case "bend": at = step(STEP.bend, of("place"), of("size"), of("by")); break;
      case "noise": at = step(STEP.noise, of("place"), of("size"), of("detail")); break;
      case "rings": at = step(STEP.rings, of("place"), of("size"), 0, [axis]); break;
      case "stripes": at = step(STEP.stripes, of("place"), of("size"), 0, [axis]); break;
      case "checks": at = step(STEP.checks, of("place"), of("size")); break;
      case "bricks": {
        const typed = ["long", "high", "gap"].map((key) => node.in?.[key] ?? spec[key]!.value!);
        if (typed.every((v) => typeof v === "number")) at = step(STEP.bricks, of("place"), 0, 0, typed as number[]);
        else return fail(`"${id}": Bricks takes typed numbers.`);
        break;
      }
      case "cells": at = step(node.edge ? STEP.edge : STEP.cells, of("place"), of("size")); break;
      case "ramp": {
        const value = of("value"), stops = node.stops!;
        at = constant(linearColour(stops[0]![1]));
        for (let i = 1; i < stops.length; i++) {
          const to = constant(linearColour(stops[i]![1]));
          at = step(STEP.stop, value, at, to, [stops[node.hard ? i : i - 1]![0], stops[i]![0]]);
        }
        break;
      }
      case "mix": at = step(STEP.mix, of("a"), of("b"), of("share")); break;
      case "math": at = step(STEP.math, of("a"), of("b"), 0, [MATH_OPS.indexOf(node.op ?? "multiply")]); break;
      case "range": at = step(STEP.range, of("value"), of("from"), of("to")); break;
    }
    made.set(id, at);
    return at;
  };
  let failed = "";
  const fail = (reason: string): number => {
    failed ||= reason;
    return 0;
  };
  for (const key of SURFACE_INPUTS) {
    const input = graph.surface[key];
    // The bump's step comes last, so reading only it again stops there.
    if (input !== undefined) {
      const from = take(SURFACE[key], input);
      code.push(STEP.out, 0, from, 0, 0, SURFACE_INPUTS.indexOf(key), 0, 0, 0);
    }
  }
  if (failed) return { reason: failed };
  const held = pack(code);
  if (code.length / STEP_SIZE > MAX_STEPS || held > MAX_HELD) return { reason: "This material has too many steps. Take some nodes out." };
  return { code, slots: held, reach: isLink(graph.surface.bump) ? Math.min(0.2, Math.max(0.002, (Number.isFinite(least) ? least : 1) * 0.02)) : 0 };
}

// --- The steps, as every renderer does them. Whole numbers wrap at 32 bits.

function hash(x: number, y: number, z: number): number {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(z, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp1 = (v: number): number => Math.min(1, Math.max(0, v));

/** Smooth noise, about -1 to 1, that is 0 on whole numbers. */
function noise([px, py, pz]: Vec3): number {
  const [ix, iy, iz] = [Math.floor(px), Math.floor(py), Math.floor(pz)], [x, y, z] = [px - ix, py - iy, pz - iz];
  const corner = (i: number, j: number, k: number): number => {
    const h = hash(ix + i, iy + j, iz + k) & 15, gx = x - i, gy = y - j, gz = z - k;
    const u = h < 8 ? gx : gy, v = h < 4 ? gy : h === 12 || h === 14 ? gx : gz;
    return (h & 1 ? -u : u) + (h & 2 ? -v : v);
  };
  const [u, v, w] = [fade(x), fade(y), fade(z)];
  const row = (j: number, k: number) => lerp(corner(0, j, k), corner(1, j, k), u);
  return lerp(lerp(row(0, 0), row(1, 0), v), lerp(row(0, 1), row(1, 1), v), w);
}

/** Up from 0 to 1 and down again, once a spacing. */
const wave = (v: number): number => 1 - Math.abs(2 * (v - Math.floor(v)) - 1);

function cell(p: Vec3): number {
  const base = p.map(Math.floor) as Vec3;
  let best = 1e30, value = 0;
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const at = [base[0] + i, base[1] + j, base[2] + k] as const, h = hash(...at);
    const d = [h & 1023, (h >>> 10) & 1023, (h >>> 20) & 1023].reduce((sum, bits, axis) => sum + (at[axis]! + bits / 1023 - p[axis]!) ** 2, 0);
    if (d < best) [best, value] = [d, (hash(at[2], at[0], at[1]) & 65535) / 65535];
  }
  return value;
}

/** How far from a place to the edge of its cell, 0 at the edge and about 1 in the middle: the nearest plane halfway to another cell's point. */
function cellEdge(p: Vec3): number {
  const base = p.map(Math.floor) as Vec3, points: Vec3[] = [];
  let best = 1e30, near: Vec3 = [0, 0, 0], away = 1e30;
  for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const at = [base[0] + i, base[1] + j, base[2] + k] as const, h = hash(...at);
    const to = [h & 1023, (h >>> 10) & 1023, (h >>> 20) & 1023].map((bits, axis) => at[axis]! + bits / 1023 - p[axis]!) as Vec3, d = to[0] ** 2 + to[1] ** 2 + to[2] ** 2;
    points.push(to);
    if (d < best) [best, near] = [d, to];
  }
  for (const to of points) {
    const across: Vec3 = [to[0] - near[0], to[1] - near[1], to[2] - near[2]], long = across[0] ** 2 + across[1] ** 2 + across[2] ** 2;
    if (long > 1e-8) away = Math.min(away, (0.5 * (across[0] * (to[0] + near[0]) + across[1] * (to[1] + near[1]) + across[2] * (to[2] + near[2]))) / Math.sqrt(long));
  }
  return clamp1(2 * away);
}

export type Shaded = Partial<Record<Exclude<SurfaceInput, "colour">, number>> & { colour?: Vec3 };

/** What a program says of a place in the part, mm. Colours are linear. */
export function runProgram(program: Program, at: Vec3, partColour: Vec3): Shaded {
  const held: Vec3[] = [], out: Record<string, number | Vec3> = {}, { code } = program;
  for (let i = 0; i < code.length; i += STEP_SIZE) {
    const [op, to, ia, ib, ic, k0, k1, k2, k3] = code.slice(i, i + STEP_SIZE) as [number, number, number, number, number, number, number, number, number];
    const a = held[ia] ?? [0, 0, 0], b = held[ib] ?? [0, 0, 0], c = held[ic] ?? [0, 0, 0];
    const all = (v: number): Vec3 => [v, v, v];
    const scaled = (size: number): Vec3 => a.map((v) => v / Math.max(size, 1e-4)) as Vec3;
    switch (op) {
      case STEP.set: held[to] = [k0, k1, k2]; break;
      case STEP.place: held[to] = at; break;
      case STEP.partColour: held[to] = partColour; break;
      case STEP.stretch: held[to] = [a[0] / k0, a[1] / k1, a[2] / k2]; break;
      case STEP.bend: {
        const p = scaled(b[0]);
        held[to] = [a[0] + c[0] * noise(p), a[1] + c[0] * noise([p[0] + 17.3, p[1], p[2]]), a[2] + c[0] * noise([p[0], p[1] + 31.7, p[2]])];
        break;
      }
      case STEP.noise: {
        let p = scaled(b[0]), sum = 0, weight = 1, total = 0;
        for (let round = 0; round < Math.min(6, Math.round(c[0])); round++) {
          sum += weight * noise(p);
          total += weight;
          weight *= 0.5;
          p = [p[0] * 2 + 5.1, p[1] * 2 + 1.7, p[2] * 2 + 9.2];
        }
        held[to] = all(clamp1(0.5 + 0.8 * sum / Math.max(total, 1e-4)));
        break;
      }
      case STEP.rings: held[to] = all(wave((k0 === 0 ? Math.hypot(a[1], a[2]) : k0 === 1 ? Math.hypot(a[0], a[2]) : Math.hypot(a[0], a[1])) / Math.max(b[0], 1e-4))); break;
      case STEP.stripes: held[to] = all(wave(a[k0]! / Math.max(b[0], 1e-4))); break;
      case STEP.checks: { const p = scaled(b[0]).map(Math.floor) as Vec3; held[to] = all((p[0] + p[1] + p[2]) & 1); break; }
      case STEP.bricks: {
        const row = Math.floor(a[2] / k1), along = (a[0] + a[1]) / k0 + 0.5 * (row & 1), up = a[2] / k1 - row;
        held[to] = all((along - Math.floor(along)) * k0 < k2 || up * k1 < k2 ? 0 : 1);
        break;
      }
      case STEP.cells: held[to] = all(cell(scaled(b[0]))); break;
      case STEP.stop: { const t = clamp1((a[0] - k0) / Math.max(k1 - k0, 1e-5)); held[to] = b.map((v, n) => lerp(v, c[n]!, t)) as Vec3; break; }
      case STEP.mix: held[to] = a.map((v, n) => lerp(v, b[n]!, clamp1(c[0]))) as Vec3; break;
      case STEP.math: held[to] = all([a[0] + b[0], a[0] - b[0], a[0] * b[0], a[0] / (Math.abs(b[0]) < 1e-6 ? 1e-6 : b[0]), Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.max(a[0], 0) ** b[0]][k0]!); break;
      case STEP.range: held[to] = all(b[0] + (c[0] - b[0]) * clamp1(a[0])); break;
      case STEP.move: held[to] = [a[0] - k0, a[1] - k1, a[2] - k2]; break;
      case STEP.distance: {
        const d: Vec3 = [a[0] - k0, a[1] - k1, a[2] - k2];
        if (k3 > 0 && k3 < 4) d[k3 - 1] = 0;
        held[to] = all((k3 > 3 ? d[k3 - 4]! : Math.hypot(...d)) / Math.max(b[0], 1e-4));
        break;
      }
      case STEP.angle: { const turn = Math.atan2(k0 === 2 ? a[1] : a[2], k0 === 0 ? a[1] : a[0]) / (2 * Math.PI); held[to] = all((turn < 0 ? turn + 1 : turn) * b[0]); break; }
      case STEP.repeat: { const v = a[0] / Math.max(b[0], 1e-4); held[to] = all(k0 === 0 ? wave(v) : k0 === 1 ? v - Math.floor(v) : k0 === 2 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * v) : v >= 1 ? 1 : 0); break; }
      case STEP.edge: held[to] = all(cellEdge(scaled(b[0]))); break;
      case STEP.out: out[SURFACE_INPUTS[k0]!] = k0 === 0 ? a : a[0]; break;
    }
  }
  return out as Shaded;
}
