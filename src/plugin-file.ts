/**
 * --- Plugin steps (docs/plan-recipe-plugins.md D6, D7). A plugin file as the app reads the project's copies: its `//!`
 * front matter and its body, and whether the body is still the code its hash names. Browser-safe: the hash is Web
 * Crypto's. The MCP server writes these files (`mcp/plugins.ts`); this reads the same format.
 */
import type { PluginValue } from "./model-tree.ts";
import { memberListText, readMemberList } from "./anim-members.ts";
import { lfOnly } from "./values.ts";

/** One declared parameter, as the crate's describe mode writes it (D4) and the header's `params` caches it. */
export interface PluginParam {
  name: string;
  kind: "number" | "count" | "toggle" | "choice" | "text" | "face" | "outline";
  default: PluginValue | null;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  label?: string;
  help?: string;
  options?: string[];
  maxLen?: number;
  /** A face parameter that takes a curved face too (recipe API 1.3). */
  curved?: boolean;
  /** Provenance of a number (recipe API 1.26, docs/plan-kicad-parts.md D12): where it came from. */
  source?: string;
  /** Its tolerance below and above the value, in its unit. */
  tolerance?: [number, number];
  /** The value was guessed. */
  estimated?: boolean;
}

export interface PluginFileInfo {
  plugin: string;
  /** Animation plugins run in Pose, not Model. Absent means a recipe plugin. */
  kind?: "animation";
  title: string;
  version: number;
  description: string;
  author: string;
  madeBy: string;
  api: string;
  params: PluginParam[];
  /** Whether a run needs a part (`object`), may take one (`either`), or makes its own (`new`). */
  target: PluginTarget;
  /** An animation's text parameters that name assembly members (docs/plan-animation-plugins.md A2). */
  memberParams?: string[];
  /** The member names or patterns an animation uses as written, that no parameter sets. */
  memberNames?: string[];
  /** The names an animation only colours: an assembly without one still plays it. */
  memberOptional?: string[];
  /** The header's `source-sha256`: the body the header was written for. */
  headerSha: string;
  created: string;
  lust: string;
  built?: string;
  body: string;
  /** The whole file, LF line ends. */
  text: string;
}

export type PluginTarget = "new" | "object" | "either";

/** A project's copy, read and checked: `intact` when its body hashes to the key it is kept under. */
export interface CheckedCopy {
  file: PluginFileInfo | null;
  intact: boolean;
}

const FENCE = "//! ---";

export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 280;
export const AUTHOR_MAX = 60;
export const SLUG_MAX = 48;

/** `[a-z0-9-]`, at most 48 characters, from a title or a name. Empty when nothing is left. */
export function slugOf(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SLUG_MAX).replace(/-+$/, "");
}

/** Whether `id` names a plugin, an ingredient or a preset: `slugOf` leaves it as it is. */
export function isSlug(id: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(id);
}

/** One line of plain text, at most `max` characters: plugin text is data (D11.5), never markup or a second line. */
export function oneLine(text: unknown, max: number): string {
  return String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The `//! title:` a script's text gives itself, or "". */
export function scriptTitle(source: string): string {
  return oneLine(/^\/\/!\s*title:\s*(.+)$/m.exec(source)?.[1], TITLE_MAX);
}

/** The text of a file whose front matter has `fields`, written as inner doc comments, so the file is a valid main.rs as it stands. */
export function withFrontMatter(fields: readonly (readonly [string, unknown])[], body: string): string {
  const lines = fields.filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => `//! ${key}: ${value}`);
  return [FENCE, ...lines, FENCE, lfOnly(body).replace(/^\n+/, "")].join("\n");
}

/** Which line closes the front matter, or -1 when there is none. */
export function closingFence(lines: readonly string[]): number {
  return lines[0]?.trim() === FENCE ? lines.findIndex((line, i) => i > 0 && line.trim() === FENCE) : -1;
}

/** The front matter's fields and what follows it, or a sentence saying what is wrong with it. */
export function frontMatter(raw: string): { fields: Map<string, string>; body: string; text: string } | { reason: string } {
  const text = lfOnly(raw);
  const lines = text.split("\n");
  if (lines[0]?.trim() !== FENCE) return { reason: "A plugin file starts with a //! --- front matter header." };
  const end = closingFence(lines);
  if (end < 0) return { reason: "The plugin's front matter has no closing //! --- line." };
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    const m = /^\/\/!\s?([a-z0-9-]+):\s?(.*)$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.trim());
  }
  return { fields, body: lines.slice(end + 1).join("\n"), text };
}

export function headerFields(raw: string): Map<string, string> | null {
  const read = frontMatter(raw);
  return "reason" in read ? null : read.fields;
}

/** What every file of the library says about itself; its title is its `id` when it has none. */
export function aboutFile(fields: ReadonlyMap<string, string>, id: string): { title: string; version: number; description: string; author: string } {
  return {
    title: oneLine(fields.get("title") || id, TITLE_MAX),
    version: Math.max(1, Math.floor(Number(fields.get("version")) || 1)),
    description: oneLine(fields.get("description"), DESCRIPTION_MAX),
    author: oneLine(fields.get("author") || "unknown", AUTHOR_MAX),
  };
}

/** A plugin's declared parameters as its header caches them; none when they do not read. */
export function declaredParams(fields: ReadonlyMap<string, string>): PluginParam[] {
  try {
    const parsed = JSON.parse(fields.get("params") ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((p): p is PluginParam => !!p && typeof p === "object" && typeof (p as PluginParam).name === "string") : [];
  } catch {
    return [];
  }
}

/** Whether a plugin's run needs a part, may take one, or makes its own. */
export function declaredTarget(fields: ReadonlyMap<string, string>): PluginTarget {
  const target = fields.get("target");
  return target === "object" || target === "either" ? target : "new";
}

/** The front matter and body of a plugin file, or null when it has none. */
export function readPluginFile(raw: string): PluginFileInfo | null {
  const read = frontMatter(raw);
  if ("reason" in read) return null;
  const { fields, body, text } = read;
  const plugin = fields.get("plugin") ?? "";
  if (!plugin) return null;
  const animation = fields.get("kind") === "animation";
  const memberParams = animation ? readMemberList(fields.get("member-params")) : null;
  const memberNames = animation ? readMemberList(fields.get("member-names")) : null;
  const memberOptional = animation ? readMemberList(fields.get("member-optional")) : null;
  return {
    plugin,
    ...(fields.get("kind") === "animation" ? { kind: "animation" as const } : {}),
    ...aboutFile(fields, plugin),
    madeBy: oneLine(fields.get("made-by"), AUTHOR_MAX),
    api: fields.get("api") ?? "1.0",
    params: declaredParams(fields),
    target: declaredTarget(fields),
    ...(memberParams?.length ? { memberParams } : {}),
    ...(memberNames?.length ? { memberNames } : {}),
    ...(memberOptional?.length ? { memberOptional } : {}),
    headerSha: fields.get("source-sha256") ?? "",
    created: fields.get("created") ?? "",
    lust: fields.get("lust") ?? "",
    ...(fields.get("built") ? { built: oneLine(fields.get("built"), 100) } : {}),
    body,
    text,
  };
}

/** A plugin's header as it is written (D6), in the MCP server's field order (`pluginText` in `mcp/plugins.ts`). */
export interface PluginHeaderOut {
  plugin: string;
  kind?: "animation";
  title: string;
  version: number;
  description: string;
  author: string;
  madeBy?: string;
  api: string;
  lust?: string;
  sha256: string;
  created: string;
  target: PluginTarget;
  params: PluginParam[];
  memberParams?: string[];
  memberNames?: string[];
  memberOptional?: string[];
}

export function pluginFileText(header: PluginHeaderOut, body: string): string {
  return withFrontMatter([
    ["plugin", header.plugin],
    ["kind", header.kind],
    ["title", header.title],
    ["version", header.version],
    ["description", header.description],
    ["author", header.author],
    ["made-by", header.madeBy],
    ["api", header.api],
    ["lust", header.lust],
    ["source-sha256", header.sha256],
    ["created", header.created],
    ["target", header.target],
    ["params", JSON.stringify(header.params)],
    ["member-params", header.kind === "animation" ? memberListText(header.memberParams) : undefined],
    ["member-names", header.kind === "animation" ? memberListText(header.memberNames) : undefined],
    ["member-optional", header.kind === "animation" ? memberListText(header.memberOptional) : undefined],
  ], body);
}

/** SHA-256 of a body as the MCP server hashes it (`bodyHash`): UTF-8, LF line ends, lower-case hex. */
export async function bodySha256(body: string): Promise<string> {
  const bytes = new TextEncoder().encode(lfOnly(body));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Each of the project's copies read and checked against the hash it is kept under. */
export async function checkedCopies(plugins: Record<string, string> | undefined): Promise<Map<string, CheckedCopy>> {
  const out = new Map<string, CheckedCopy>();
  for (const [sha, text] of Object.entries(plugins ?? {})) {
    const file = readPluginFile(text);
    out.set(sha, { file, intact: !!file && (await bodySha256(file.body)) === sha });
  }
  return out;
}

/** One lesson (I15): a sentence about an op kind or helper, learned from a run. */
export interface Lesson {
  n: number;
  about: string;
  text: string;
  created: string;
}

export const LESSON_MAX = 200;
/** The lessons shown for an op kind, newest first, on its card and in `guide {kind}`. */
export const LESSONS_SHOWN = 5;

/** `lessons.json` as `mcp/nuggets.ts` writes it, oldest first; a damaged file is no lessons. */
export function readLessons(text: string | null): Lesson[] {
  if (!text) return [];
  try {
    const rows = JSON.parse(text) as unknown;
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) => {
      const r = row as Partial<Lesson> | null;
      if (!r || typeof r.n !== "number" || typeof r.about !== "string" || typeof r.text !== "string") return [];
      return [{ n: r.n, about: r.about, text: oneLine(r.text, LESSON_MAX), created: String(r.created ?? "") }];
    });
  } catch {
    return [];
  }
}
