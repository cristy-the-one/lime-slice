/**
 * The rules of Pose's list of parts, apart from how it is drawn (`src/app/pose-parts.ts`): the parts of an assembly as
 * a tree, each under the part it is linked to. A parent can be folded, as a folder is in a file manager. Looking for a
 * name shows the parts that have it, with their parents above them so their place stays clear, and folds do not count.
 */
export interface TreeMember {
  object: string;
  parent: string | null;
}

export interface PartRow {
  id: string;
  name: string;
  /** How deep it is drawn. A root is 0. */
  depth: number;
  /** How many parts are under it, at any depth. */
  under: number;
  folded: boolean;
  /** Where the words looked for stand in its name, as [from, to) pairs. Empty with nothing looked for, and for a parent shown for a part under it. */
  hits: [number, number][];
}

/** Where every one of `words` stands in `name`, joined where only a space or nothing is between. Null when one of them is not in it. */
export function wordsIn(name: string, words: string): [number, number][] | null {
  const low = name.toLowerCase();
  const spans: [number, number][] = [];
  for (const word of words.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = low.indexOf(word);
    if (at < 0) return null;
    spans.push([at, at + word.length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const [from, to] of spans) {
    const last = joined.at(-1);
    if (last && !name.slice(last[1], from).trim()) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}

/** The rows to show, top to bottom. A part whose name `nameOf` does not know is not on the plate and gets no row. */
export function partRows(members: readonly TreeMember[], nameOf: (id: string) => string | undefined, folded: ReadonlySet<string>, words = ""): PartRow[] {
  const children = new Map<string | null, string[]>();
  for (const member of members) {
    const row = children.get(member.parent);
    if (row) row.push(member.object);
    else children.set(member.parent, [member.object]);
  }
  const looking = words.trim() !== "";
  const seen = new Set<string>();
  /** The rows of everything under `parent`, and how many parts that is, shown or not. */
  const under = (parent: string | null, depth: number): { rows: PartRow[]; count: number } => {
    const rows: PartRow[] = [];
    let count = 0;
    for (const id of children.get(parent) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const below = under(id, depth + 1);
      const name = nameOf(id);
      count += below.count + (name === undefined ? 0 : 1);
      if (name === undefined) { rows.push(...below.rows); continue; }
      const hits = looking ? wordsIn(name, words) : [];
      if (hits === null && below.rows.length === 0) continue;
      const shut = !looking && below.count > 0 && folded.has(id);
      rows.push({ id, name, depth, under: below.count, folded: shut, hits: hits ?? [] });
      if (!shut) rows.push(...below.rows);
    }
    return { rows, count };
  };
  return under(null, 0).rows;
}

/** The parts above `id`, the nearest first: what must be open for it to show. */
export function partsAbove(members: readonly TreeMember[], id: string): string[] {
  const parentOf = new Map(members.map((member) => [member.object, member.parent]));
  const out: string[] = [];
  for (let at = parentOf.get(id); at && at !== id && !out.includes(at); at = parentOf.get(at)) out.push(at);
  return out;
}

/** The found part `step` places on from `current` among `found`, round the end. The first one when `current` is not among them. */
export function nextFound(found: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (!found.length) return null;
  const at = current === null ? -1 : found.indexOf(current);
  if (at < 0) return step > 0 ? found[0]! : found.at(-1)!;
  return found[(at + step + found.length) % found.length]!;
}
