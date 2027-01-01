import { isRecord } from "../values.ts";

const PLACEMENT_OTHERS = ["to", "align.to", "couple.driven", "couple.click", "loop.to", "spring.from", "spring.to", "bearing.bearing", "bearing.inner", "fit.to"];

/**
 * The parts a recipe's `model_place` or `object_place` call names besides the one it places: what it is placed on or
 * aligned to, the part a coupling drives and its click, the far end of a loop, both seats of a spring, and a bearing
 * and the shaft it seats on. A recipe places, joins, couples, closes loops and seats springs and bearings only on
 * parts it made (docs/plan-plugin-recipes.md, section 6), so a plugin cannot add a member to, or stop, the person's own
 * assembly. The app's run (`src/recipe/app-calls.ts`) and MCP's (`mcp/session/recipe.ts`) check the same list. "bed"
 * is the plate, not a part.
 */
export function placementOthers(args: Record<string, unknown>): string[] {
  return PLACEMENT_OTHERS.flatMap((path) => partsAt(args, path)).filter((value) => value !== "bed");
}

/** Every field of a recipe's call that names a part: dotted, with `[]` for each row of a list. */
export const PART_FIELDS: readonly string[] = [
  "object", "objects[]", ...PLACEMENT_OTHERS, "unloop", "reach.from", "reach.plant[].object", "until.contact", "shadow.from", "op.toolObject", "ops[].toolObject",
];

/** What stands at `path` of a call, each through `change` when one is given: a copy along the way, the rest as it was. */
function through(value: unknown, path: string, change: (text: string) => string): unknown {
  if (path === "") return typeof value === "string" ? change(value) : value;
  const [, key, rows, rest] = /^([^.[]*)(\[\])?\.?(.*)$/.exec(path)!;
  if (!isRecord(value)) return value;
  const held = value[key!];
  const next = rows ? (Array.isArray(held) ? held.map((row) => through(row, rest!, change)) : held) : through(held, rest!, change);
  const same = rows && Array.isArray(held) ? (next as unknown[]).every((row, i) => row === held[i]) : next === held;
  return same ? value : { ...value, [key!]: next };
}

function partsAt(args: Record<string, unknown>, path: string): string[] {
  const found: string[] = [];
  through(args, path, (text) => { found.push(text); return text; });
  return found;
}

/** The parts a run's calls may name: the one it was given and those it made. */
export interface RunParts {
  has(id: string): boolean;
  all(): readonly { id: string; name: string }[];
}

/**
 * A recipe's call with each part it names by its name turned into the part itself, as a call outside a recipe takes
 * either. An id comes first, "bed" and "any" stay words, and a name no part of the run has is left for the call to
 * refuse. Two parts of one name are refused with both.
 */
export function withPartsNamed(args: Record<string, unknown>, parts: RunParts): { args: Record<string, unknown> } | { reason: string } {
  let reason: string | undefined;
  const change = (text: string): string => {
    if (text === "bed" || text === "any" || parts.has(text)) return text;
    const named = parts.all().filter((part) => part.name === text);
    if (named.length > 1) reason ??= `Part name "${text}" is ambiguous; it matches ${named.map((part) => part.id).join(", ")}.`;
    return named[0]?.id ?? text;
  };
  const out = PART_FIELDS.reduce<unknown>((value, path) => through(value, path, change), args) as Record<string, unknown>;
  return reason === undefined ? { args: out } : { reason };
}

/** The part a run ends on, `done`'s, by its id when the recipe gave its name. */
export function partNamed(text: string, parts: RunParts): string {
  const named = withPartsNamed({ object: text }, parts);
  return "args" in named ? String(named.args.object) : text;
}

/** Why a placement is refused: `who` are the parts it names, `made` says whether the run made one. Null when it made them all. */
export function placementRefusal(tool: string, who: readonly unknown[], made: (id: string) => boolean): string | null {
  const other = who.find((id) => typeof id !== "string" || !made(id));
  if (other === undefined && !who.includes(undefined)) return null;
  return `${tool} in a recipe places only the objects this run made (solid_new), relative to each other or the bed.${typeof other === "string" && other ? ` ${other} is none of them.` : ""}`;
}
