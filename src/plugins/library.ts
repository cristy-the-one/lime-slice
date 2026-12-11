/**
 * --- The plugin library in the app (docs/plan-recipe-plugins.md D7, D13, milestone 7). The app reads the same folder
 * the MCP server writes (`%APPDATA%\com.limeslice.slicer\plugins`, or `LIME_PLUGINS_DIR`) through the desktop shell
 * (`src-tauri/src/plugins.rs`), and keeps everything it decides here, browser-safe: which files are plugins, their
 * presets (`presets/<plugin>.json`), the "Plugin author" setting (`settings.json`), the panel's sections and search,
 * the version a save gets, and which library version a stamped step could move to.
 *
 * A page under test sets `__limePluginLibrary` (or the recipe runner's `__limeRecipeRunner`) to answer the shell's
 * commands, as the recipe runner's own specs do; the browser build has no library and says so.
 */
import { isTauri } from "../platform.ts";
import { bodySha256, readPluginFile, type PluginFileInfo, type PluginParamInfo } from "../plugin-file.ts";
import type { PluginStamp, PluginValue } from "../model-tree.ts";
import { isPickValue, pickProblem } from "../recipe/picks.ts";
import { carriedIngredients, moduleOf } from "../recipe/ingredients.ts";
import { carriedData } from "../recipe/plugin-data.ts";
import { readMarks, type ImportMark } from "./share.ts";
import { SHIPPED_PLUGINS as CLOCK_SHIPPED } from "./clock-parts.ts";
import { SHIPPED_PLUGINS as KICAD_SHIPPED } from "./kicad-parts.ts";

/** Clock parts and KiCad families, the plugins that ship with the app. */
export const SHIPPED_PLUGINS = [...CLOCK_SHIPPED, ...KICAD_SHIPPED];

/**
 * What the shell lists: every plugin `.rs` file of the folder (current and older versions), the presets, the settings,
 * and the other nuggets (docs/plan-recipe-ingredients.md I9–I15): the `ingredients/` files and `lessons.json`. A shell
 * from before nuggets lists none of those.
 */
export interface LibraryListing {
  dir: string;
  files: { name: string; text: string }[];
  presets: { plugin: string; text: string }[];
  ingredients?: { name: string; text: string }[];
  lessons?: string | null;
  settings: string | null;
  /** `imported.json` (milestone 8): plugins added from a file or a project, until their first run is approved. */
  imported?: string | null;
}

/** One ingredient of the library (I9): a module recipes import, at its current version. */
export interface LibraryIngredient {
  id: string;
  title: string;
  version: number;
  description: string;
  author: string;
  /** Older versions kept beside it, lowest first. */
  older: number[];
  /** Its public items, in order: what a recipe gets from `use ingredients::<module>::*;`. */
  items: { kind: string; name: string }[];
  text: string;
}

/** One lesson (I15): a sentence about an op kind or helper, learned from a run. */
export interface Lesson {
  n: number;
  about: string;
  text: string;
  created: string;
}

/** One plugin of the library, its current version, read and checked against its own header's hash. */
export interface LibraryPlugin {
  file: PluginFileInfo;
  /** The body's hash as it is now. */
  sha256: string;
  /** False when the body was edited after the header was written. */
  intact: boolean;
  /** Older versions kept beside it (`<id>.vN.rs`), lowest first. */
  older: number[];
  /** --- docs/plan-clock-parts.md. It ships with the app (no file in the folder): listed as Built in, never imported. */
  shipped?: boolean;
}

export interface Preset {
  name: string;
  params: Record<string, PluginValue>;
}

/** The library as the app last read it. */
export interface PluginLibrary {
  dir: string;
  /** Current versions by id. */
  plugins: ReadonlyMap<string, LibraryPlugin>;
  /** Every version the folder holds, current and older, by its body's hash. */
  bySha: ReadonlyMap<string, PluginFileInfo>;
  presets: ReadonlyMap<string, Preset[]>;
  /** Ingredients by id, current versions. */
  ingredients: ReadonlyMap<string, LibraryIngredient>;
  /** Lessons, oldest first, as `lessons.json` keeps them. */
  lessons: readonly Lesson[];
  /** The "Plugin author" setting; empty when none is set. */
  author: string;
  /** Plugins marked imported (D11.6), by id, until a person approves their first run. */
  imported: Readonly<Record<string, ImportMark>>;
}

export const EMPTY_LIBRARY: PluginLibrary = { dir: "", plugins: new Map(), bySha: new Map(), presets: new Map(), ingredients: new Map(), lessons: [], author: "", imported: {} };

/** A preset's name: a slug, as `nugget save {kind: "preset"}` takes it. */
export const PRESET_NAME = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const LESSON_MAX = 200;
/** The lessons an op's card shows, newest first: as many as `guide {kind}` gives an agent. */
export const LESSONS_SHOWN = 5;

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
export const AUTHOR_MAX = 60;
export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 280;

export function isSlug(id: string): boolean {
  return SLUG.test(id);
}

/** `[a-z0-9-]`, at most 48 characters, from a title (`slugOf` in `mcp/plugins.ts`). */
export function slugOf(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "");
}

/** Plugin text is data (D11.5): one line, no control characters, at most `max` characters. */
export function oneLine(text: unknown, max: number): string {
  return String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** The listing read: plugins by id with their older versions, every version by hash, presets, the author. */
export async function readLibrary(listing: LibraryListing): Promise<PluginLibrary> {
  const plugins = new Map<string, LibraryPlugin>();
  const bySha = new Map<string, PluginFileInfo>();
  const older = new Map<string, number[]>();
  for (const { name, text } of listing.files) {
    const m = /^([a-z0-9-]+?)(?:\.v(\d+))?\.rs$/.exec(name);
    if (!m || !isSlug(m[1]!)) continue;
    const file = readPluginFile(text);
    if (!file || file.plugin !== m[1]) continue;
    const sha = await bodySha256(file.body);
    if (m[2]) {
      older.set(m[1]!, [...(older.get(m[1]!) ?? []), Number(m[2])]);
      if (!bySha.has(sha)) bySha.set(sha, file);
      continue;
    }
    plugins.set(file.plugin, { file, sha256: sha, intact: sha === file.headerSha, older: [] });
    bySha.set(sha, file);
  }
  for (const [id, versions] of older) {
    const row = plugins.get(id);
    if (row) plugins.set(id, { ...row, older: versions.sort((a, b) => a - b) });
  }
  await addShipped(plugins, bySha);
  const presets = new Map<string, Preset[]>();
  for (const { plugin, text } of listing.presets) presets.set(plugin, readPresets(text));
  return { dir: listing.dir, plugins, bySha, presets, ingredients: readIngredients(listing.ingredients ?? []), lessons: readLessons(listing.lessons ?? null), author: readAuthor(listing.settings), imported: readMarks(listing.imported) };
}

/**
 * --- docs/plan-clock-parts.md. The plugins that ship with the app, read once: added to the library as its own, each
 * under its id (a file of the same id in the folder is passed over, but its code is still found by hash), so they run without a first-run view, a
 * project's step finds its code by hash, and History offers Use vN when an update ships a newer version.
 */
let shippedRead: Promise<{ file: PluginFileInfo; sha256: string }[]> | null = null;
async function addShipped(plugins: Map<string, LibraryPlugin>, bySha: Map<string, PluginFileInfo>): Promise<void> {
  shippedRead ??= Promise.all(SHIPPED_PLUGINS.map(async (text) => {
    const file = readPluginFile(text)!;
    return { file, sha256: await bodySha256(file.body) };
  }));
  for (const { file, sha256 } of await shippedRead) {
    plugins.set(file.plugin, { file, sha256, intact: sha256 === file.headerSha, older: [], shipped: true });
    if (!bySha.has(sha256)) bySha.set(sha256, file);
  }
}

/** The library where the folder cannot be read (the browser build): the shipped plugins alone. */
export async function shippedLibrary(): Promise<PluginLibrary> {
  const plugins = new Map<string, LibraryPlugin>();
  const bySha = new Map<string, PluginFileInfo>();
  await addShipped(plugins, bySha);
  return { ...EMPTY_LIBRARY, plugins, bySha };
}

/** The `//! key: value` lines of a `//! ---` header, or null when the text has none. */
function headerFields(text: string): Map<string, string> | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[0]?.trim() !== "//! ---") return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "//! ---");
  if (end < 0) return null;
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    const m = /^\/\/!\s?([a-z0-9-]+):\s?(.*)$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.trim());
  }
  return fields;
}

/** The public items of an ingredient's body, at its top level, in order. */
export function publicItems(text: string): { kind: string; name: string }[] {
  const out: { kind: string; name: string }[] = [];
  for (const m of text.replace(/\r\n?/g, "\n").matchAll(/^pub\s+(?:const\s+fn|fn|struct|enum|const|static|type|trait|mod)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)) {
    const kind = /^pub\s+(const\s+fn|fn|struct|enum|const|static|type|trait|mod)/.exec(m[0])![1]!.replace(/^const\s+fn$/, "fn");
    out.push({ kind, name: m[1]! });
  }
  return out;
}

/** The ingredients folder's files read: current versions by id, with the older versions kept beside each. */
export function readIngredients(files: readonly { name: string; text: string }[]): Map<string, LibraryIngredient> {
  const out = new Map<string, LibraryIngredient>();
  const older = new Map<string, number[]>();
  for (const { name, text } of files) {
    const m = /^([a-z0-9-]+?)(?:\.v(\d+))?\.rs$/.exec(name);
    if (!m || !isSlug(m[1]!)) continue;
    const fields = headerFields(text);
    if (!fields || fields.get("ingredient") !== m[1]) continue;
    if (m[2]) {
      older.set(m[1]!, [...(older.get(m[1]!) ?? []), Number(m[2])]);
      continue;
    }
    out.set(m[1]!, {
      id: m[1]!,
      title: oneLine(fields.get("title") || m[1]!, TITLE_MAX),
      version: Math.max(1, Math.floor(Number(fields.get("version")) || 1)),
      description: oneLine(fields.get("description"), DESCRIPTION_MAX),
      author: oneLine(fields.get("author") || "unknown", AUTHOR_MAX),
      older: [],
      items: publicItems(text),
      text: text.replace(/\r\n?/g, "\n"),
    });
  }
  for (const [id, versions] of older) {
    const row = out.get(id);
    if (row) out.set(id, { ...row, older: versions.sort((a, b) => a - b) });
  }
  return out;
}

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

/** `lessons.json` without lesson `n`, as `nugget remove {kind: "lesson"}` writes it. */
export function lessonsWithout(existing: string | null, n: number): string {
  let rows: unknown[] = [];
  try {
    const parsed = existing ? (JSON.parse(existing) as unknown) : [];
    if (Array.isArray(parsed)) rows = parsed;
  } catch {
    rows = [];
  }
  return `${JSON.stringify(rows.filter((row) => (row as { n?: unknown } | null)?.n !== n), null, 2)}\n`;
}

/** The lessons about any of `about`, newest first, at most `LESSONS_SHOWN` (`guide {kind}`'s "Seen in practice"). */
export function lessonsAbout(lessons: readonly Lesson[], about: readonly string[]): Lesson[] {
  return lessons.filter((row) => about.includes(row.about)).slice(-LESSONS_SHOWN).reverse();
}

/** The op kinds (and helpers) whose lessons a Model tool's card shows: the tool's own kind, and the ops it applies. */
export const TOOL_LESSONS: Readonly<Record<string, readonly string[]>> = {
  create: ["root", "solid_new", "extrude", "revolve", "loft", "sweep"],
  boolean: ["boolean", "join"],
  pushpull: ["faceExtrude", "moveFaces", "extrude"],
  ribs: ["ribs", "rib"],
};

export function toolLessonKinds(tool: string): readonly string[] {
  return TOOL_LESSONS[tool] ?? [tool];
}

/** The ingredients a plugin file carries inline (I11): id and version, from the stamps a save writes. */
export function pluginIngredients(file: Pick<PluginFileInfo, "text">): { id: string; version: number }[] {
  return carriedIngredients(file.text).map(({ id, version }) => ({ id, version }));
}

/** The recipe data a plugin file carries (`data {name}`): name and size, read without parsing the values. */
export function pluginData(file: Pick<PluginFileInfo, "body">): { name: string; bytes: number }[] {
  return carriedData(file.body).map(({ name, bytes }) => ({ name, bytes }));
}

/** The library's plugins that carry ingredient `id`, by title, at the version each carries. */
export function ingredientUsers(library: PluginLibrary, id: string): { title: string; version: number }[] {
  const out: { title: string; version: number }[] = [];
  for (const row of library.plugins.values()) {
    const carried = pluginIngredients(row.file).find((c) => c.id === id);
    if (carried) out.push({ title: row.file.title, version: carried.version });
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/** The line a recipe writes to import an ingredient: the latest version. */
export function ingredientUse(id: string): string {
  return `use ingredients::${moduleOf(id)}::*;`;
}

/** The presets file without preset `name`; `{}` when it was the last (the MCP server removes the file then). */
export function presetsWithout(existing: string | null, name: string): string {
  let rows: Record<string, unknown> = {};
  try {
    const parsed = existing ? (JSON.parse(existing) as unknown) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rows = parsed as Record<string, unknown>;
  } catch {
    rows = {};
  }
  delete rows[name];
  return `${JSON.stringify(rows, null, 2)}\n`;
}

/**
 * Why `name` cannot be a new preset for these values, ending with what to do, or null: a slug, and every value one
 * the plugin's declared ranges allow (D4, as `nugget save` checks it).
 */
/** Why a preset cannot be called this, ending with what to type, or null: the name sheet checks it as the person types. */
export function presetNameProblem(name: string): string | null {
  if (!PRESET_NAME.test(name)) return "A preset's name is lower-case letters, digits and dashes, for example pp-5mm-wall. Type one like that.";
  return null;
}

export function presetProblem(name: string, params: readonly PluginParamInfo[], values: Readonly<Record<string, FormValue>>): string | null {
  return presetNameProblem(name) ?? formProblem(params, values);
}

/** Every declared value as the form holds it now (typed or default): what a preset keeps. */
export function presetParams(params: readonly PluginParamInfo[], values: Readonly<Record<string, FormValue>>): Preset["params"] {
  const out: Preset["params"] = {};
  for (const param of params) {
    const raw = param.name in values ? values[param.name]! : param.default;
    if (raw === null) continue;
    const value = param.kind === "number" || param.kind === "count" ? formNumber(param, raw) : raw;
    if (value !== null && (typeof value === "number" || typeof value === "boolean" || typeof value === "string" || isPickValue(value))) out[param.name] = value;
  }
  return out;
}

/** `{ "<name>": {params, created} }`, as `mcp/nuggets.ts` writes it; a damaged file is no presets. */
export function readPresets(text: string): Preset[] {
  try {
    const rows = JSON.parse(text) as Record<string, { params?: unknown }>;
    if (!rows || typeof rows !== "object") return [];
    return Object.entries(rows).flatMap(([name, row]) => {
      if (!row || typeof row.params !== "object" || row.params === null) return [];
      const params = Object.fromEntries(Object.entries(row.params as Record<string, unknown>).filter(([, v]) => typeof v === "number" || typeof v === "boolean" || typeof v === "string" || isPickValue(v))) as Preset["params"];
      return [{ name, params }];
    });
  } catch {
    return [];
  }
}

/** The presets file with `preset` in it, replacing one of the same name. */
export function presetsText(existing: string | null, preset: Preset, created: string): string {
  let rows: Record<string, unknown> = {};
  try {
    const parsed = existing ? (JSON.parse(existing) as unknown) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rows = parsed as Record<string, unknown>;
  } catch {
    rows = {};
  }
  rows[preset.name] = { params: preset.params, created };
  return `${JSON.stringify(rows, null, 2)}\n`;
}

/** The library's `settings.json`: `{ "author": "…" }`. The MCP server reads the same file for a plugin's author. */
export function readAuthor(settings: string | null): string {
  if (!settings) return "";
  try {
    const parsed = JSON.parse(settings) as { author?: unknown };
    return oneLine(parsed?.author, AUTHOR_MAX);
  } catch {
    return "";
  }
}

export function settingsText(existing: string | null, author: string): string {
  let rows: Record<string, unknown> = {};
  try {
    const parsed = existing ? (JSON.parse(existing) as unknown) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rows = parsed as Record<string, unknown>;
  } catch {
    rows = {};
  }
  const name = oneLine(author, AUTHOR_MAX);
  if (name) rows.author = name;
  else delete rows.author;
  return `${JSON.stringify(rows, null, 2)}\n`;
}

/**
 * The id and version a save takes (the MCP's rule, `pluginSave`): the title's slug; the same body keeps its version;
 * another body is the next version when the run was of that plugin (`ranAs` is its id), else the clash is kept beside
 * it as `<id>-2`, `<id>-3`, …
 */
export function savePlan(library: PluginLibrary, title: string, sha256: string, ranAs?: string): { id: string; version: number; same: boolean } {
  let id = slugOf(title) || slugOf(ranAs ?? "") || "plugin";
  const existing = library.plugins.get(id);
  if (!existing) return { id, version: 1, same: false };
  if (existing.sha256 === sha256) return { id, version: existing.file.version, same: true };
  // A shipped plugin's id takes no save: a changed copy of it is kept beside it, as any clash is.
  if (ranAs !== undefined && ranAs === id && !existing.shipped) return { id, version: existing.file.version + 1, same: false };
  for (let n = 2; ; n += 1) {
    const candidate = `${id.slice(0, 45).replace(/-+$/, "")}-${n}`;
    const there = library.plugins.get(candidate);
    if (!there) return { id: (id = candidate), version: 1, same: false };
    if (there.sha256 === sha256) return { id: candidate, version: there.file.version, same: true };
  }
}

/** D9: a newer version of the stamp's plugin in the library, or null. Drafts (version 0) have none. */
export function newerInLibrary(stamp: PluginStamp, library: PluginLibrary): LibraryPlugin | null {
  if (stamp.version < 1) return null;
  const row = library.plugins.get(stamp.plugin);
  return row && row.file.version > stamp.version && row.sha256 !== stamp.sha256 ? row : null;
}

/**
 * D9's Use vN: the stamped values carried by name into the new version's parameters. A new parameter takes its
 * default (left out); a removed one is named.
 */
export function carriedValues(values: Record<string, PluginValue>, declared: readonly PluginParamInfo[]): { params: Record<string, PluginValue>; dropped: string[]; added: string[] } {
  const params: Record<string, PluginValue> = {};
  const dropped: string[] = [];
  for (const [name, value] of Object.entries(values)) {
    if (declared.some((p) => p.name === name)) params[name] = value;
    else dropped.push(name);
  }
  const added = declared.filter((p) => !(p.name in values)).map((p) => p.name);
  return { params, dropped, added };
}

/** "Studs and Edge are no longer in v4; they were dropped." for the readout, or "". */
export function droppedSentence(dropped: readonly string[], version: number): string {
  if (dropped.length === 0) return "";
  const names = dropped.length === 1 ? dropped[0]! : `${dropped.slice(0, -1).join(", ")} and ${dropped.at(-1)!}`;
  return `${names} ${dropped.length === 1 ? "is" : "are"} no longer in v${version}, so ${dropped.length === 1 ? "it was" : "they were"} dropped.`;
}

/**
 * D9: a project's plugin copies as saved. A stamp whose code the project lacks but the library holds (the current file
 * or an older `<id>.vN.rs`) gets the library's file, so the project rebuilds where the library is missing.
 */
export function projectCopies(plugins: Readonly<Record<string, string>> | undefined, stamps: Iterable<string>, library: PluginLibrary): Record<string, string> | undefined {
  let out = plugins ? { ...plugins } : undefined;
  for (const sha of stamps) {
    if (out?.[sha]) continue;
    const file = library.bySha.get(sha);
    if (file) out = { ...(out ?? {}), [sha]: file.text };
  }
  return out;
}

/** The body hashes of every plugin stamp in a project's saved objects. */
export function stampedShas(objects: unknown): string[] {
  const out = new Set<string>();
  if (!Array.isArray(objects)) return [];
  for (const obj of objects) {
    const nodes = (obj as { modelTree?: { nodes?: unknown } } | null)?.modelTree?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      const sha = (node as { plugin?: { sha256?: unknown; version?: unknown; uses?: unknown } } | null)?.plugin;
      if (sha && typeof sha.sha256 === "string" && typeof sha.version === "number" && sha.version > 0) out.add(sha.sha256);
      // --- API 1.16. The plugins the run ran from inside it: the project keeps their code too.
      if (sha?.uses && typeof sha.uses === "object") for (const pin of Object.values(sha.uses as Record<string, { sha256?: unknown }>)) if (typeof pin?.sha256 === "string") out.add(pin.sha256);
    }
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// The panel's list.
// ---------------------------------------------------------------------------

export type PanelSection = "project" | "library" | "builtin" | "samples";

/** One plugin the panel lists. */
export interface PanelPlugin {
  /** `library:<id>` or `project:<sha>`: what the panel selects by. */
  key: string;
  section: PanelSection;
  file: PluginFileInfo;
  /** The body's hash: the code a run is stamped with. */
  sha256: string;
  /** Whether the row is the library's (a project copy of a plugin the library holds is listed once, there). */
  inLibrary: boolean;
  badges: string[];
  /** When it was last applied here, for the order; 0 when never. */
  usedAt: number;
}

/** The panel's rows: the project's plugins the library lacks, then the library, each sorted by last used, then title. */
export function panelPlugins(library: PluginLibrary, project: ReadonlyMap<string, PluginFileInfo>, usedAt: Readonly<Record<string, number>>): PanelPlugin[] {
  const rows: PanelPlugin[] = [];
  for (const [sha, file] of project) {
    // The library's own plugin, at any version, is listed once there: History's Use vN moves a step between versions.
    if (library.bySha.has(sha) || library.plugins.has(file.plugin)) continue;
    rows.push({ key: `project:${sha}`, section: "project", file, sha256: sha, inLibrary: false, badges: badgesOf(file), usedAt: usedAt[file.plugin] ?? 0 });
  }
  for (const [id, row] of library.plugins) {
    if (row.shipped) {
      rows.push({ key: `library:${id}`, section: "builtin", file: row.file, sha256: row.sha256, inLibrary: true, badges: ["built in", ...badgesOf(row.file)], usedAt: usedAt[id] ?? 0 });
      continue;
    }
    rows.push({ key: `library:${id}`, section: "library", file: row.file, sha256: row.sha256, inLibrary: true, badges: [...(library.imported[id] ? ["imported"] : []), ...badgesOf(row.file), ...(row.intact ? [] : ["edited"])], usedAt: usedAt[id] ?? 0 });
  }
  const order: PanelSection[] = ["project", "library", "builtin", "samples"];
  return rows.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section) || b.usedAt - a.usedAt || a.file.title.localeCompare(b.file.title));
}

function badgesOf(file: PluginFileInfo): string[] {
  return file.kind === "animation" ? ["animation"] : file.target === "object" ? ["needs a part"] : [];
}

/** How many words of `query` the plugin's id, title or description holds (`queryScore` in `mcp/plugins.ts`). */
export function searchScore(file: Pick<PluginFileInfo, "plugin" | "title" | "description">, query: string): number {
  const hay = `${file.plugin} ${file.title} ${file.description}`.toLowerCase();
  return query.toLowerCase().split(/[\s,]+/).filter((word) => word.length > 1).filter((word) => hay.includes(word)).length;
}

/** The rows a search keeps, best match first within each section; every row when the query has no word. */
export function searched(rows: readonly PanelPlugin[], query: string): PanelPlugin[] {
  const words = query.toLowerCase().split(/[\s,]+/).filter((word) => word.length > 1);
  if (words.length === 0) return [...rows];
  return rows.map((row, i) => ({ row, i, score: searchScore(row.file, query) })).filter((item) => item.score > 0).sort((a, b) => (a.row.section === b.row.section ? b.score - a.score || a.i - b.i : a.i - b.i)).map((item) => item.row);
}

export const SECTION_TITLE: Readonly<Record<PanelSection, string>> = { project: "In this project", library: "Your plugins", builtin: "Built in", samples: "Samples" };

// ---------------------------------------------------------------------------
// The other nuggets in the panel's list (docs/plan-recipe-ingredients.md I16: one place to look).
// ---------------------------------------------------------------------------

export type NuggetKind = "all" | "plugin" | "ingredient" | "preset" | "lesson";

export const KIND_TITLE: Readonly<Record<Exclude<NuggetKind, "all">, string>> = { plugin: "Plugins", ingredient: "Ingredients", preset: "Presets", lesson: "Lessons" };

/** How many words of `query` the text holds; every row matches a query with no word. */
export function wordsIn(hay: string, query: string): number {
  const words = query.toLowerCase().split(/[\s,/]+/).filter((word) => word.length > 1);
  if (words.length === 0) return 1;
  const text = hay.toLowerCase();
  return words.filter((word) => text.includes(word)).length;
}

/** The ingredients a search keeps, best first, then by title. */
export function searchedIngredients(library: PluginLibrary, query: string): LibraryIngredient[] {
  return [...library.ingredients.values()]
    .map((row) => ({ row, score: wordsIn(`${row.id} ${row.title} ${row.description} ${row.items.map((i) => i.name).join(" ")}`, query) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.row.title.localeCompare(b.row.title))
    .map((x) => x.row);
}

/** The presets a search keeps, each with its plugin's title, for the library's plugins. */
export function searchedPresets(library: PluginLibrary, query: string): { plugin: string; title: string; preset: Preset }[] {
  const out: { plugin: string; title: string; preset: Preset; score: number }[] = [];
  for (const [plugin, presets] of library.presets) {
    const row = library.plugins.get(plugin);
    if (!row) continue;
    for (const preset of presets) {
      const score = wordsIn(`${plugin} ${row.file.title} ${preset.name} ${Object.keys(preset.params).join(" ")}`, query);
      if (score > 0) out.push({ plugin, title: row.file.title, preset, score });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title) || a.preset.name.localeCompare(b.preset.name)).map(({ score: _s, ...rest }) => rest);
}

/** The lessons a search keeps, newest first. */
export function searchedLessons(library: PluginLibrary, query: string): Lesson[] {
  return [...library.lessons].reverse().filter((row) => wordsIn(`${row.about} ${row.text}`, query) > 0);
}

// ---------------------------------------------------------------------------
// The form's values.
// ---------------------------------------------------------------------------

export type FormValue = PluginValue;

/** A typed value read for the plugin: a number for number and count (null when it is not one), else as is. */
export function formNumber(param: PluginParamInfo, raw: FormValue): number | null {
  const n = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
  if (String(raw).trim() === "" || !Number.isFinite(n)) return null;
  return param.kind === "count" && !Number.isInteger(n) ? null : n;
}

/** "1 to 10", "at least 2", or "". */
export function rangeText(param: Pick<PluginParamInfo, "min" | "max">): string {
  if (param.min !== undefined && param.max !== undefined) return `${param.min} to ${param.max}`;
  if (param.min !== undefined) return `at least ${param.min}`;
  if (param.max !== undefined) return `at most ${param.max}`;
  return "";
}

export function paramLabel(param: PluginParamInfo): string {
  return param.label?.trim() || param.name;
}

/** The first value that cannot be built, said in one sentence that names the fix; null when they all can. */
export function formProblem(params: readonly PluginParamInfo[], values: Readonly<Record<string, FormValue>>): string | null {
  for (const param of params) {
    // --- API 1.2. A face or an outline with no default rule needs a pick before a run.
    if (param.kind === "face" || param.kind === "outline") {
      const value = param.name in values ? values[param.name] : param.default;
      const label = paramLabel(param);
      if (value === null || value === undefined) return param.kind === "face" ? `${label} needs a face. Press Pick face, then click a flat face of the part.` : `${label} needs an outline. Pick a sketch, or use a face's outline.`;
      const problem = pickProblem(param.kind, value, label);
      if (problem) return problem;
      continue;
    }
    if (!(param.name in values) || (param.kind !== "number" && param.kind !== "count")) continue;
    const n = formNumber(param, values[param.name]!);
    const label = paramLabel(param);
    if (n === null) return param.kind === "count" ? `${label} is a whole number. Type one, for example ${param.default}.` : `${label} is a number. Type one, for example ${param.default}.`;
    const range = rangeText(param);
    if ((param.min !== undefined && n < param.min) || (param.max !== undefined && n > param.max)) return `${label} is ${range}${param.unit ? ` ${param.unit}` : ""}. Type a value in that range.`;
  }
  return null;
}

/** The values a run is given: those that differ from the declared defaults, as the plugin takes them. */
export function formParams(params: readonly PluginParamInfo[], values: Readonly<Record<string, FormValue>>): Record<string, FormValue> {
  const out: Record<string, FormValue> = {};
  for (const param of params) {
    if (!(param.name in values)) continue;
    const raw = values[param.name]!;
    const value = param.kind === "number" || param.kind === "count" ? formNumber(param, raw) : raw;
    if (value === null || value === param.default) continue;
    if (typeof value === "object" && JSON.stringify(value) === JSON.stringify(param.default)) continue;
    out[param.name] = value;
  }
  return out;
}

/** A preset's values that this version still declares and allows, and the names it had to leave out. */
export function presetValues(preset: Preset, params: readonly PluginParamInfo[]): { values: Record<string, FormValue>; skipped: string[] } {
  const values: Record<string, FormValue> = {};
  const skipped: string[] = [];
  for (const [name, value] of Object.entries(preset.params)) {
    const param = params.find((p) => p.name === name);
    const fits = !!param && (param.kind === "number" || param.kind === "count"
      ? typeof value === "number" && formProblem([param], { [name]: value }) === null
      : param.kind === "face" || param.kind === "outline" ? pickProblem(param.kind, value, name) === null
      : param.kind === "toggle" ? typeof value === "boolean" : param.kind === "choice" ? typeof value === "string" && (param.options ?? []).includes(value) : typeof value === "string");
    if (fits) values[name] = value;
    else skipped.push(name);
  }
  return { values, skipped };
}

// ---------------------------------------------------------------------------
// The shell's commands.
// ---------------------------------------------------------------------------

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/** What the panel asks of the folder. Writes name files the shell allows: `<id>.rs`, `presets/<id>.json`, `settings.json`. */
export interface LibraryIo {
  list(): Promise<LibraryListing>;
  /** Writes `<id>.rs`, keeping a different version there as `<id>.v<N>.rs` (at most five). The path written. */
  save(id: string, text: string): Promise<string>;
  writePresets(id: string, text: string): Promise<void>;
  writeLessons(text: string): Promise<void>;
  writeSettings(text: string): Promise<void>;
  /** Writes `imported.json`: the plugins marked imported. */
  writeImported(text: string): Promise<void>;
  /** Removes `<id>.rs` and its older versions (an ingredient's, in `ingredients/`); the number of files removed. */
  remove(id: string, kind?: "plugin" | "ingredient"): Promise<number>;
  /** Shows the plugin's (or ingredient's) file, or the folder, in the system's file manager. */
  reveal(id: string | null, kind?: "plugin" | "ingredient"): Promise<void>;
}

let tauriInvoke: Promise<Invoke | null> | null = null;

function hookInvoke(): Invoke | null {
  const g = globalThis as { __limePluginLibrary?: { invoke: Invoke }; __limeRecipeRunner?: { invoke: Invoke } };
  return g.__limePluginLibrary?.invoke ?? g.__limeRecipeRunner?.invoke ?? null;
}

async function invoker(): Promise<Invoke | null> {
  const hook = hookInvoke();
  if (hook) return hook;
  if (typeof window === "undefined" || !isTauri()) return null;
  tauriInvoke ??= import("@tauri-apps/api/core").then((m) => m.invoke as Invoke).catch(() => null);
  return tauriInvoke;
}

/** The library's commands, or null where there is no desktop shell (the browser build). */
export async function libraryIo(): Promise<LibraryIo | null> {
  const invoke = await invoker();
  if (!invoke) return null;
  return {
    list: () => invoke<LibraryListing>("plugin_library_list"),
    save: (id, text) => invoke<string>("plugin_library_save", { id, text }),
    writePresets: (id, text) => invoke<void>("plugin_library_write", { name: `presets/${id}.json`, text }),
    writeLessons: (text) => invoke<void>("plugin_library_write", { name: "lessons.json", text }),
    writeSettings: (text) => invoke<void>("plugin_library_write", { name: "settings.json", text }),
    writeImported: (text) => invoke<void>("plugin_library_write", { name: "imported.json", text }),
    remove: (id, kind) => invoke<number>("plugin_library_remove", kind && kind !== "plugin" ? { id, kind } : { id }),
    reveal: (id, kind) => invoke<void>("plugin_library_reveal", kind && kind !== "plugin" ? { id, kind } : { id }),
  };
}

export const LIBRARY_NEEDS_APP = "Your plugin library is read by the desktop app. Here the panel lists the plugins this project carries.";
