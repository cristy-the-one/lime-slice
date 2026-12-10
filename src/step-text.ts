/**
 * What a STEP file's own text says, read without the kernel (docs/plan-kicad-parts.md, sections 4 and 7): its length
 * unit, and whether each solid carries a colour of its own. KiCad reads a colour per solid from a `STYLED_ITEM` whose
 * item is the solid (rule R11); an `OVER_RIDING_STYLED_ITEM` ties a colour to an assembly path instead, a form a reader
 * that looks at solids can miss. Shared by the export reply and `file_inspect`. No DOM, no Node.
 */

/** The solid B-rep entities a STEP file declares, each one solid. */
const SOLID_TYPES = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "FACETED_BREP"]);

/** One entity of the DATA section: its type (the first keyword, "(complex)" for a complex entity) and its text. */
interface Entity {
  type: string;
  args: string;
}

function entitiesOf(text: string): Map<string, Entity> {
  const out = new Map<string, Entity>();
  const at = text.indexOf("DATA;");
  if (at < 0) return out;
  const data = text.slice(at + 5);
  for (const match of data.matchAll(/#(\d+)\s*=\s*([\s\S]*?);\s*(?=#\d+\s*=|ENDSEC)/g)) {
    const body = match[2]!.trim();
    const head = /^([A-Z_0-9]+)\s*\(/.exec(body);
    out.set(`#${match[1]}`, { type: head ? head[1]! : "(complex)", args: body });
  }
  return out;
}

const refsOf = (args: string) => [...args.matchAll(/#\d+/g)].map((m) => m[0]);

/** How the solids of a STEP file are coloured, as its text writes them. */
export interface StepSolidStyles {
  /** Solid B-rep entities in the file. */
  solids: number;
  /** Of those, the ones that are the item of a `STYLED_ITEM` whose style chain ends in a colour. */
  styled: number;
  /** `OVER_RIDING_STYLED_ITEM` entities: colours tied to an assembly path rather than a solid. */
  overriding: number;
}

/**
 * Counts the solids that carry their own colour: each solid B-rep that is the item (the last reference) of a
 * `STYLED_ITEM` whose style chain reaches a `COLOUR_RGB` or a `DRAUGHTING_PRE_DEFINED_COLOUR`.
 */
export function stepSolidStyles(text: string): StepSolidStyles {
  const all = entitiesOf(text);
  const solids = new Set<string>();
  const styledItems: string[][] = [];
  let overriding = 0;
  for (const [id, entity] of all) {
    if (SOLID_TYPES.has(entity.type)) solids.add(id);
    else if (entity.type === "STYLED_ITEM") styledItems.push(refsOf(entity.args));
    else if (entity.type === "OVER_RIDING_STYLED_ITEM") overriding += 1;
  }
  const reachesColour = (start: readonly string[]): boolean => {
    const seen = new Set<string>();
    const stack = [...start];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const entity = all.get(id);
      if (!entity) continue;
      if (entity.type === "COLOUR_RGB" || entity.type === "DRAUGHTING_PRE_DEFINED_COLOUR") return true;
      stack.push(...refsOf(entity.args));
    }
    return false;
  };
  const styled = new Set<string>();
  for (const refs of styledItems) {
    const item = refs.at(-1);
    if (item && solids.has(item) && !styled.has(item) && reachesColour(refs.slice(0, -1))) styled.add(item);
  }
  return { solids: solids.size, styled: styled.size, overriding };
}

/** The verdict a reply gives on a file's colours: every solid its own, some, or none. */
export type StepColourVerdict = "per solid" | "some solids" | "none";

export function stepColourVerdict(styles: StepSolidStyles): StepColourVerdict {
  if (styles.solids > 0 && styles.styled === styles.solids) return "per solid";
  return styles.styled > 0 ? "some solids" : "none";
}

/**
 * The distinct colours a STEP file's styles end in, `#rrggbb` sRGB, in the order the file first gives them: its
 * `COLOUR_RGB` entities that a `STYLED_ITEM` or an `OVER_RIDING_STYLED_ITEM` reaches. Cheap, so an import asks it
 * before reading the solids through the kernel.
 */
export function stepColoursOfText(text: string): string[] {
  if (!text.includes("COLOUR_RGB")) return [];
  const all = entitiesOf(text);
  const reached = new Set<string>();
  const stack: string[] = [];
  for (const entity of all.values()) {
    if (entity.type !== "STYLED_ITEM" && entity.type !== "OVER_RIDING_STYLED_ITEM") continue;
    // Only the styles, (#a, #b): the item and an over-ridden style lead into the geometry, not to a colour.
    const styles = /^[A-Z_]+\s*\(\s*'(?:[^']|'')*'\s*,\s*\(([^)]*)\)/.exec(entity.args);
    if (styles) stack.push(...refsOf(styles[1]!));
  }
  while (stack.length) {
    const id = stack.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const entity = all.get(id);
    if (entity && entity.type !== "COLOUR_RGB") stack.push(...refsOf(entity.args));
  }
  const out: string[] = [];
  for (const [id, entity] of all) {
    if (entity.type !== "COLOUR_RGB" || !reached.has(id)) continue;
    const values = entity.args.slice(entity.args.indexOf(",") + 1).split(",").map((v) => Number(v.replace(/[^0-9.eE+-]/g, "")));
    if (values.length < 3 || values.some((v) => !Number.isFinite(v))) continue;
    const hex = `#${values.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0")).join("")}`;
    if (!out.includes(hex)) out.push(hex);
  }
  return out;
}

/**
 * docs/plan-kicad-parts.md D10. The colour a STEP file gives the one part it is imported as, from its solids as the
 * kernel's `stepSolids` reads them: the colour on the most volume, as a SketchUp import takes the material with the most
 * area. Undefined when no solid has one. Both the MCP's `mesh_import` and the window's Add to plate take it.
 */
export function colourOfMostVolume(solids: readonly { volumeMm3?: unknown; colour?: unknown }[]): string | undefined {
  const byColour = new Map<string, number>();
  for (const row of solids) {
    const colour = typeof row.colour === "string" && /^#[0-9a-f]{6}$/i.test(row.colour) ? row.colour.toLowerCase() : null;
    const volume = typeof row.volumeMm3 === "number" && Number.isFinite(row.volumeMm3) ? Math.abs(row.volumeMm3) : 0;
    if (colour) byColour.set(colour, (byColour.get(colour) ?? 0) + volume);
  }
  let best: string | undefined;
  for (const [colour, volume] of byColour) if (best === undefined || volume > byColour.get(best)!) best = colour;
  return best;
}

/**
 * The colour of an imported STEP file: none without a `COLOUR_RGB` (read from the text, so an uncoloured file costs
 * no kernel read), its only colour, or, when its solids carry several, `colourOfMostVolume` of what `readSolids` gives.
 */
export async function stepImportColour(bytes: Uint8Array, readSolids: () => Promise<readonly { volumeMm3?: unknown; colour?: unknown }[] | null>): Promise<string | undefined> {
  const named = stepColoursOfText(new TextDecoder("latin1").decode(bytes));
  if (named.length <= 1) return named[0];
  const solids = await readSolids().catch(() => null);
  return solids ? colourOfMostVolume(solids) : undefined;
}

const SI_PREFIX: Record<string, string> = { "": "m", MILLI: "mm", CENTI: "cm", DECI: "dm", KILO: "km", MICRO: "um" };

/**
 * The length unit a STEP file's numbers are in, from its `LENGTH_UNIT`: `mm`, `m`, `cm`, `inch`, `foot` and so on, or
 * null when the file names none. Open CASCADE converts every unit to millimetres on reading.
 */
export function stepLengthUnit(text: string): string | null {
  for (const match of text.matchAll(/=\s*\(([^;]*?LENGTH_UNIT\s*\(\s*\)[^;]*?)\)\s*;/g)) {
    const body = match[1]!;
    const si = /SI_UNIT\s*\(\s*(?:\.([A-Z]+)\.|\$)\s*,\s*\.METRE\.\s*\)/.exec(body);
    if (si) return SI_PREFIX[si[1] ?? ""] ?? `${si[1]!.toLowerCase()} metre`;
    const named = /CONVERSION_BASED_UNIT\s*\(\s*'([^']*)'/.exec(body);
    if (named) return named[1]!.trim().toLowerCase() || null;
  }
  return null;
}
