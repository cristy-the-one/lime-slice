/**
 * How a part looks (docs/plan-materials.md): one table for Pose, the renders, both raytracers and the exports. A part's
 * `material` stays what it weighs (`src/part-material.ts`). Its `look` names what it looks like when that is not one of
 * the first seven, whose name says both: a built-in below, or one made in the material designer, held whole.
 *
 * Written like that, a file with copper in it opens in an older app with copper's weight.
 */
import { compileMaterial, graphRefusal, type Graph, type Program } from "./material-nodes.ts";
import { partColourOf } from "./part-colour.ts";
import { DENSITY_RANGE, FILAMENT, MATERIALS, readPartMaterial, type PartMaterial } from "./part-material.ts";
import { WOODS_AND_STONES } from "./material-patterns.ts";

/** A surface in numbers: what a renderer needs when nothing varies over the part. Colours are `#rrggbb`. */
export interface Surface {
  colour: string;
  roughness: number;
  metal: number;
  /** A clear layer on top, 0 to 1, and how rough it is. */
  coat: number;
  coatRoughness: number;
  /** How much light goes through: 1 is glass. */
  clear: number;
  /** Index of refraction. */
  ior: number;
}

export interface Look extends Surface {
  group: string;
  /** g/cm³. None is printed, so it weighs what the filament does. */
  density?: number;
  /** What varies over the part. */
  graph?: Graph;
}

/** A material from the designer: a part holds it whole, so undo, copies and files need no list beside the parts. */
export interface MadeMaterial extends Look {
  name: string;
  graph: Graph;
}

/** What a part names as its look. Absent: the material's own name, else the filament. */
export type PartLook = string | MadeMaterial;

type Row = [density: number | undefined, colour: string, roughness: number, metal: number, coat?: number, coatRoughness?: number, clear?: number, ior?: number];
const rows = (group: string, list: Record<string, Row>): [string, Look][] => Object.entries(list).map(([name, [density, colour, roughness, metal, coat = 0, coatRoughness = 0.1, clear = 0, ior = 1.5]]) =>
  [name, { group, ...(density === undefined ? {} : { density }), colour, roughness, metal, coat, coatRoughness, clear, ior }]);

/** The plastic a part is printed in, when nothing else is said. Its colour is the part's. */
export const PRINTED: Look = { group: "Printed", colour: "#5fb668", roughness: 0.34, metal: 0, coat: 0.25, coatRoughness: 0.18, clear: 0, ior: 1.46 };

/** The built-in looks, by the word the app, MCP and recipes share. */
export const LOOKS: ReadonlyMap<string, Look> = new Map([
  ...rows("Metal", {
    steel: [7.85, "#c2c5ca", 0.28, 0.92],
    "stainless steel": [7.9, "#e2e4e7", 0.18, 0.96],
    "cast iron": [7.2, "#6b6b6e", 0.62, 0.85],
    chrome: [7.19, "#e8ebee", 0.06, 1],
    aluminium: [2.7, "#e4e7ea", 0.26, 0.92],
    "black anodised aluminium": [2.7, "#26282c", 0.36, 0.6],
    titanium: [4.51, "#a9a39c", 0.34, 0.92],
    brass: [8.5, "#ecce81", 0.22, 0.95],
    bronze: [8.8, "#b98550", 0.3, 0.92],
    copper: [8.96, "#e8a184", 0.22, 0.96],
    gold: [19.3, "#ffd673", 0.14, 1],
    silver: [10.49, "#f6f3ee", 0.12, 1],
  }),
  ...rows("Printed", {
    "matte plastic": [undefined, "", 0.85, 0, 0, 0.5],
    "glossy plastic": [undefined, "", 0.16, 0, 0.6, 0.05],
    "silk plastic": [undefined, "", 0.24, 0.35, 0.5, 0.16],
    "carbon-fibre plastic": [undefined, "#2a2b2d", 0.7, 0.08, 0.05, 0.4],
    "clear plastic": [undefined, "", 0.16, 0, 0.3, 0.12, 0.86, 1.57],
  }),
  ...rows("Plastic and rubber", {
    acrylic: [1.19, "#f4f8f9", 0.03, 0, 0.2, 0.03, 0.93, 1.49],
    nylon: [1.14, "#ebe7dc", 0.5, 0, 0.08, 0.3],
    foam: [0.03, "#f3f3f0", 0.95, 0],
    rubber: [1.2, "#3f4245", 0.82, 0],
  }),
  ...rows("Glass and stone", {
    glass: [2.5, "#f6fcfd", 0.04, 0, 0.15, 0.04, 0.92, 1.52],
    "frosted glass": [2.5, "#eef6f7", 0.38, 0, 0, 0.1, 0.9, 1.52],
    "green glass": [2.5, "#7fc6a0", 0.04, 0, 0.15, 0.04, 0.92, 1.52],
    porcelain: [2.4, "#f5f3ee", 0.3, 0, 0.7, 0.04],
    ceramic: [2.3, "#e4ddd0", 0.55, 0, 0.1, 0.3],
    concrete: [2.4, "#a7a6a1", 0.9, 0],
  }),
  ...rows("Natural", {
    wood: [0.7, "#a67e55", 0.68, 0, 0.08, 0.35],
    cork: [0.2, "#c39a6b", 0.92, 0],
    leather: [0.9, "#7a4a2c", 0.58, 0, 0.12, 0.35],
    felt: [0.2, "#8b8f94", 1, 0],
    paper: [0.8, "#f3f0e6", 0.92, 0],
    wax: [0.95, "#f3e3c0", 0.42, 0, 0.2, 0.3],
  }),
  ...WOODS_AND_STONES,
  ...rows("For show", { nothing: [0, "#f9a03f", 0.5, 0, 0, 0.1, 0, 1.3] }),
]);

interface Shown {
  material?: PartMaterial;
  look?: PartLook;
  glass?: boolean;
  color?: string;
}

/** What a part looks like, and by which name. The switch an older file has for glass counts as the material does. */
export function lookOf(part: Shown | null | undefined): { name: string | null; look: Look } {
  const named = part?.look ?? (part?.glass ? "glass" : typeof part?.material === "string" ? part.material : undefined);
  if (typeof named === "object") return { name: named.name, look: named };
  const look = named === undefined ? undefined : LOOKS.get(named);
  return look ? { name: named!, look } : { name: null, look: PRINTED };
}

/** How metal and how rough a part of a material is, for a file that carries it. None for the filament. */
export const finishOf = (part: Shown | null | undefined): { metal: number; roughness: number } | undefined => { const { name, look } = lookOf(part); return name === null || part?.glass ? undefined : { metal: look.metal, roughness: look.roughness }; };

/** Whether what is behind a part shows through it. */
export const seeThrough = (part: Shown | null | undefined): boolean => lookOf(part).look.clear > 0.5;

/** The colour a part has of itself: its own, else its material's. None is a printed part, which takes the palette's. */
export function ownColour(part: Shown | null | undefined): string | undefined {
  return part?.color ?? (lookOf(part).look.colour && lookOf(part).name !== null ? lookOf(part).look.colour : undefined);
}

/**
 * Every part's colour in the window's lists and views: its own, else the palette by its place in its assembly, as the
 * renders and exports take it, or on the plate when it is in none. One part alone has nothing to be told apart from, so
 * it only has a colour of its own.
 */
export function plateColours(objects: readonly (Shown & { id: string })[], assemblies: readonly { members: readonly { object: string }[] }[]): Map<string, string> {
  const place = new Map(assemblies.flatMap((assembly) => assembly.members.map((member, index) => [member.object, index] as const)));
  const shown = objects.length > 1 ? objects : objects.filter((obj) => ownColour(obj));
  return new Map(shown.map((obj, index) => [obj.id, partColourOf({ part: ownColour(obj), index: place.get(obj.id) ?? index }).colour]));
}

/** What a person, a call or a recipe picks: a built-in's name, a density, one from the designer, or null for the filament. */
export type Choice = string | number | MadeMaterial | null;

/** A part made of the choice: what it weighs and what it looks like, set together. */
export function withChoice<T extends Pick<Shown, "material" | "look" | "glass">>(part: T, choice: Choice): T {
  const { material: _weight, look: _look, glass: _glass, ...rest } = part;
  if (choice === null) return rest as T;
  if (typeof choice === "number" || (typeof choice === "string" && Object.hasOwn(MATERIALS, choice))) return { ...rest, material: choice } as T;
  const density = typeof choice === "string" ? LOOKS.get(choice)?.density : choice.density;
  return { ...rest, look: choice, ...(density === undefined ? {} : { material: density }) } as T;
}

/** A part's choice again: "" is the filament. One from the designer is its JSON, so every way a word travels carries it. */
export function materialWord(part: Pick<Shown, "material" | "look">): string | number {
  return typeof part.look === "object" ? JSON.stringify(part.look) : (part.look ?? part.material ?? "");
}

/** What `materialWord` wrote, or undefined when it is no material this version knows. */
export function readWord(word: unknown): Choice | undefined {
  if (word === "") return null;
  if (typeof word === "string" && LOOKS.has(word)) return word;
  if (typeof word !== "string" || !word.startsWith("{")) return readPartMaterial(word) ?? undefined;
  try {
    return readMade(JSON.parse(word)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The name a part's material goes by, "Copper" or "Density 7.2", or null when it is the filament. */
export function madeOf(part: Pick<Shown, "material" | "look">): string | null {
  const name = typeof part.look === "object" ? part.look.name : (part.look ?? part.material);
  return name === undefined ? null : typeof name === "number" ? `Density ${name}` : name[0]!.toUpperCase() + name.slice(1);
}

const share = (value: unknown, least: number, most: number, otherwise: number): number => (typeof value === "number" && value >= least && value <= most ? value : otherwise);

/** A material from the designer, as a file, a call or the library holds it. A sentence when it is none. */
export function askedMade(value: unknown): MadeMaterial | { reason: string } {
  const row = (value ?? {}) as Record<string, unknown>, name = typeof row.name === "string" ? row.name.trim().slice(0, 60) : "";
  if (!name) return { reason: "A material needs a name." };
  if (LOOKS.has(name.toLowerCase()) || name.toLowerCase() === FILAMENT) return { reason: `"${name}" is a built-in material. Give yours another name.` };
  const wrong = graphRefusal(row.graph);
  if (wrong) return { reason: wrong };
  const compiled = compileMaterial(row.graph as Graph);
  if ("reason" in compiled) return compiled;
  if (row.density !== undefined && readPartMaterial(row.density) === null) return { reason: `density is in g/cm³, from ${DENSITY_RANGE.min} to ${DENSITY_RANGE.max}. Leave it out for a printed part.` };
  const colour = typeof row.colour === "string" && /^#[0-9a-f]{6}$/i.test(row.colour) ? row.colour.toLowerCase() : "#b8b8b8";
  return {
    name, group: "Yours", ...(row.density === undefined ? {} : { density: row.density as number }), colour, roughness: share(row.roughness, 0.02, 1, 0.5), metal: share(row.metal, 0, 1, 0), coat: share(row.coat, 0, 1, 0),
    coatRoughness: share(row.coatRoughness, 0.02, 1, 0.1), clear: share(row.clear, 0, 1, 0), ior: share(row.ior, 1, 3, 1.5), graph: structuredClone(row.graph as Graph),
  };
}
export function readMade(value: unknown): MadeMaterial | null {
  const read = askedMade(value);
  return "reason" in read ? null : read;
}

/** A part's look as a file holds it: a name this version knows, or a whole material. */
export const readLook = (value: unknown): PartLook | null => (typeof value === "string" ? (LOOKS.has(value) ? value : null) : value && typeof value === "object" ? readMade(value) : null);

/** The names a call may use, without the first seven's: those are in `MATERIAL_NAMES`. */
export const LOOK_NAMES: readonly string[] = [...LOOKS.keys()];

/** What a call asked for: a built-in, a density, or one of `made` by its name. */
export function askedChoice(value: unknown, made: readonly MadeMaterial[] = []): { choice: Choice } | { reason: string } {
  if (value === FILAMENT || value === null) return { choice: null };
  if (typeof value === "number") return readPartMaterial(value) === null ? { reason: `A density is in g/cm³, from ${DENSITY_RANGE.min} to ${DENSITY_RANGE.max}.` } : { choice: value };
  if (typeof value === "object") {
    const read = askedMade(value);
    return "reason" in read ? read : { choice: read };
  }
  const mine = made.find((one) => one.name === value);
  if (mine) return { choice: mine };
  if (typeof value === "string" && LOOKS.has(value)) return { choice: value };
  return { reason: `"${String(value)}" is not a material. It is ${FILAMENT}, ${LOOK_NAMES.join(", ")}${made.length ? `, ${made.map((one) => one.name).join(", ")}` : ""}, a density in g/cm³, or one of your own: {name, density, graph}.` };
}

const programs = new WeakMap<Graph, Program>();
/** A look's pattern as the program the renderers run, compiled once. */
export function programOf(look: Look): Program | null {
  if (!look.graph) return null;
  const held = programs.get(look.graph);
  if (held) return held;
  const made = compileMaterial(look.graph);
  if ("reason" in made) return null;
  programs.set(look.graph, made);
  return made;
}
