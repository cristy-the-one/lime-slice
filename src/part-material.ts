/**
 * What a part is made of (docs/plan-build-wins.md, W3), for its weight: a named material, a typed density, or, when the
 * part has none, the selected filament. Weight, balance and a run in time read it through `densityOf`; the slice never
 * does. The words are the same in Pose, over MCP (`object_place {material}`) and in recipes (`s.material`).
 * What it looks like is `src/looks.ts`.
 *
 * "nothing" is a part for show: a beam of light, a flame, the hand that turns a crank. It weighs nothing and is in
 * nobody's way, so the crossing checks, "Can it go together?", the build steps and their parts list leave it out
 * (`forShow`). Pose and raster views draw it like any other. Raytraced views include it only when it glows.
 */

/** Densities in g/cm³ of what is usually sold: plain carbon steel, 304, CuZn39Pb3, window glass, beech, nitrile. */
export const MATERIALS = {
  steel: 7.85,
  "stainless steel": 7.9,
  brass: 8.5,
  aluminium: 2.7,
  glass: 2.5,
  wood: 0.7,
  rubber: 1.2,
  nothing: 0,
} as const;

export type MaterialName = keyof typeof MATERIALS;

/** A named material, or a density in g/cm³. A part of the filament has no field at all. */
export type PartMaterial = MaterialName | number;

export const MATERIAL_NAMES = Object.keys(MATERIALS) as MaterialName[];

/** The word that takes a part's material away: it is printed, of whatever filament is selected. */
export const FILAMENT = "filament";

/** A typed density, g/cm³: from foam to the heaviest metals. */
export const DENSITY_RANGE = { min: 0.01, max: 25 } as const;

/** A material as a file, a call or a field gives it, or null when it is none: the filament, or not a material. */
export function readPartMaterial(value: unknown): PartMaterial | null {
  if (typeof value === "number") return value >= DENSITY_RANGE.min && value <= DENSITY_RANGE.max ? value : null;
  return typeof value === "string" && Object.hasOwn(MATERIALS, value) ? (value as MaterialName) : null;
}

/** What a part weighs per cm³: its own material's density, else the filament's. */
export function densityOf(part: { material?: PartMaterial } | null | undefined, filamentGCm3: number): number {
  const material = part?.material;
  return material === undefined ? filamentGCm3 : typeof material === "number" ? material : MATERIALS[material];
}

/** Whether a part is there for show alone: it is made of nothing. */
export const forShow = (part: { material?: PartMaterial | null } | null | undefined): boolean => part?.material === "nothing";

/** What a part for show weighs in a run in time, g/cm³: as much as air. A joint cannot swing a body of no mass at all. */
const AIR = 0.0012;
/** `densityOf` for a body that has to move. */
export const movingDensityOf = (part: { material?: PartMaterial } | null | undefined, filamentGCm3: number): number => Math.max(AIR, densityOf(part, filamentGCm3));

/** What bodies of these parts are made of, in one phrase: "steel (7.85 g/cm³)", or each part that is not of the filament. */
export function materialPhrase(parts: readonly { name: string; material?: PartMaterial; look?: string | { name: string } }[], filament: { name?: string; densityGCm3: number }): string {
  // A look with a weight of its own is that material, under its name.
  const named = new Map(parts.flatMap((part) => (typeof part.material === "number" && part.look ? [[part.material, typeof part.look === "string" ? part.look : part.look.name] as const] : [])));
  const own = (material: PartMaterial) => (material === "nothing" ? "nothing, for show" : typeof material !== "number" ? `${material} (${MATERIALS[material]} g/cm³)` : named.has(material) ? `${named.get(material)} (${material} g/cm³)` : `${material} g/cm³ as typed`);
  const printed = `the filament${filament.name ? ` ${filament.name}` : ""} (${filament.densityGCm3} g/cm³)`;
  const groups = new Map<PartMaterial | null, string[]>();
  for (const part of parts) {
    const key = part.material ?? null;
    groups.set(key, [...(groups.get(key) ?? []), part.name]);
  }
  const say = (key: PartMaterial | null) => (key === null ? printed : own(key));
  if (groups.size <= 1) return say([...groups.keys()][0] ?? null);
  const said = [...groups].filter(([key]) => key !== null).map(([key, names]) => `${names.join(", ")} of ${say(key)}`);
  return `${said.join("; ")}${groups.has(null) ? `; the rest of ${printed}` : ""}`;
}
