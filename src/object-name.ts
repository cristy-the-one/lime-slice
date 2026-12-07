/**
 * Renaming an object (docs/plan-dont-print.md section 5): the rules for a typed name, and which of the project's saved
 * animations stop finding a part once it has another name. Shared by the window and the MCP server. No DOM, no Node.
 */
import { memberNamesOf, nameMatcher } from "./anim-members.ts";

/** The longest name an object is given. */
export const OBJECT_NAME_LIMIT = 120;

/** A typed name as it is kept: no spaces at the ends, within the limit. Null for an empty one, which changes nothing. */
export function cleanObjectName(typed: string): string | null {
  return typed.trim().slice(0, OBJECT_NAME_LIMIT).trim() || null;
}

/** Each text literal of a script, escapes read for the two that a name can hold. */
function literalsOf(source: string): string[] {
  return [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(["\\])/g, "$1")).filter((text) => text.trim() !== "");
}

/**
 * The saved animations that name `object` and will not find the same parts once it is called `next`, by their names in
 * the project. A script names parts by a name or a pattern (`nameMatcher`), as the rig of its own assembly lists them;
 * a pattern that still finds the same parts is not affected. `animations` is the project's record, read with care.
 */
export function animationsNaming(
  animations: unknown,
  assemblies: readonly { id: string; members: readonly { object: string }[] }[],
  nameOf: (object: string) => string | undefined,
  object: string,
  next: string,
): string[] {
  if (!animations || typeof animations !== "object" || Array.isArray(animations)) return [];
  const found: string[] = [];
  for (const [name, value] of Object.entries(animations)) {
    const row = value as { source?: unknown; params?: unknown; assembly?: unknown } | null;
    if (!row || typeof row.source !== "string") continue;
    const assembly = assemblies.find((item) => item.id === row.assembly);
    if (!assembly?.members.some((member) => member.object === object)) continue;
    const before = memberNamesOf(assembly.members, nameOf);
    const after = memberNamesOf(assembly.members, (id) => (id === object ? next : nameOf(id)));
    const given = row.params && typeof row.params === "object" && !Array.isArray(row.params) ? Object.values(row.params).filter((text): text is string => typeof text === "string" && text.trim() !== "") : [];
    const affected = [...literalsOf(row.source), ...given].some((text) => {
      const match = nameMatcher(text);
      const was = [...before].filter(([, label]) => match(label)).map(([id]) => id);
      return was.length > 0 && was.join() !== [...after].filter(([, label]) => match(label)).map(([id]) => id).join();
    });
    if (affected) found.push(name);
  }
  return found;
}

/** What the window and the MCP say about those animations, or null when there are none. */
export function animationsNamingLine(animations: readonly string[], was: string): string | null {
  if (animations.length === 0) return null;
  return animations.length === 1
    ? `The animation ${animations[0]} names ${was}: change it there too.`
    : `The animations ${animations.slice(0, -1).join(", ")} and ${animations.at(-1)} name ${was}: change it there too.`;
}
