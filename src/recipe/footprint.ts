/**
 * --- Recipe API 1.27: `footprint`, the footprint a recipe is for (docs/plan-kicad-parts.md section 8, the KiCad
 * building-blocks plan's host change). A recipe asks the host, which reads the file with the one reader `model_check
 * {kicad}` uses (`../kicad-footprint.ts`, R8 applied once), and answers the reader's JSON with `file`, `sha256` and
 * `bytes`. This module holds the rules both hosts share: which footprint a run means, in one order for the call and for
 * the `//! kicad:` check at the end of the run, the typed-pads answer, and the sentences. Browser-safe: no file system.
 */
import { bodySha256 } from "../plugin-file.ts";
import { readFootprint, typedPads, type FootprintKind, type KicadFootprint } from "../kicad-footprint.ts";

/** The run names no footprint at all: no path, no `footprint` param, no `//! footprint:` line, no `pads` param. */
export const FOOTPRINT_NONE = "This recipe names no footprint: add //! footprint: <path>, a text param footprint, or a pads param [{number, x, y, w, h}] in the footprint's own numbers.";

/** The pads param is not a pads list (the same words as the end-of-run check). */
export const PADS_NOT_A_LIST = "The param pads is not a list of pads: [{number, x, y, w, h}], in the footprint's own numbers.";

/** The Plugins panel reads no workspace file: a footprint file is read over MCP. */
export const FOOTPRINT_FILE_IN_APP = "The Plugins panel cannot open a workspace path. Choose a .kicad_mod in the panel or run this recipe over MCP (recipe_run), where the workspace's .kicad_mod is read, or give it a pads param.";

/** A user-selected file lives in the existing text parameter so History can rebuild it offline. */
export const EMBEDDED_FOOTPRINT = "kicad_mod:\n";

export async function embeddedFootprint(text: string): Promise<FootprintReply | { reason: string }> {
  const bytes = new TextEncoder().encode(text).length;
  const parsed = readFootprint(text, bytes);
  if ("reason" in parsed) return parsed;
  return { ...parsed, file: "", sha256: await bodySha256(text), bytes };
}

/** Where a run's footprint comes from, in the order of spec section 4.2. */
export type FootprintSource =
  | { from: "call" | "param" | "header"; path: string }
  | { from: "embedded"; text: string }
  | { from: "pads"; pads: unknown; kind: FootprintKind }
  | { from: "none" };

/** `//! footprint: <path>` in a recipe's text, or undefined. */
export function footprintHeader(source: string): string | undefined {
  const path = /^\s*\/\/!\s*footprint:\s*(.*?)\s*$/m.exec(source)?.[1];
  return path ? path : undefined;
}

/** `//! kicad: smd|tht`'s kind, smd when the line is missing or says something else (the check refuses that itself). */
export function kicadKindHeader(source: string): FootprintKind {
  const word = /^\s*\/\/!\s*kicad:\s*(.*?)\s*$/m.exec(source)?.[1]?.toLowerCase();
  return word === "tht" ? "tht" : "smd";
}

/**
 * Which footprint a run means: the path the call gives (`Session::footprint_file`), then a non-empty text param
 * `footprint`, then the `//! footprint:` line, then a `pads` param. The end-of-run check asks the same with no path.
 */
export function footprintSource(source: string, params: Record<string, unknown>, path?: unknown): FootprintSource {
  if (typeof path === "string" && path.trim()) return { from: "call", path: path.trim() };
  if (typeof params.footprint === "string" && params.footprint.startsWith(EMBEDDED_FOOTPRINT)) return { from: "embedded", text: params.footprint.slice(EMBEDDED_FOOTPRINT.length) };
  if (typeof params.footprint === "string" && params.footprint.trim()) return { from: "param", path: params.footprint.trim() };
  const header = footprintHeader(source);
  if (header) return { from: "header", path: header };
  if (params.pads !== undefined && params.pads !== null && params.pads !== "") return { from: "pads", pads: params.pads, kind: kicadKindHeader(source) };
  return { from: "none" };
}

/** A `pads` param's value as a list: a JSON text is parsed (a text param), anything else is taken as it is. */
export function padsValue(raw: unknown): unknown | { reason: string } {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { reason: PADS_NOT_A_LIST };
  }
}

/** The `footprint` call's answer: a file the reader read, with its name, hash and size. */
export type FootprintReply = KicadFootprint & { file: string; sha256: string; bytes: number };

/** The answer for typed pads: no file, no courtyard, no model entries, the kind from `//! kicad:`. */
export function padsFootprint(raw: unknown, kind: FootprintKind): FootprintReply | { reason: string } {
  const value = padsValue(raw);
  if (value && typeof value === "object" && !Array.isArray(value) && "reason" in value) return value as { reason: string };
  const pads = typedPads(value);
  if ("reason" in pads) return pads;
  return { name: "", attr: null, kind, pads, courtyard: null, models: [], warnings: [], file: "", sha256: "", bytes: 0 };
}

/** The footprint files a run read, by the path it named: what `recipe_run` lists and keeps (spec section 4.4). */
export type FootprintsRead = Record<string, { sha256: string; bytes: number }>;

/** The warning a rerun or a rebuild gives when a footprint it read changed since the part was made: both hashes. */
export function footprintChanged(file: string, before: string, now: string): string {
  return `${file} changed since this part was made (sha ${before.slice(0, 12)}… → ${now.slice(0, 12)}…); the leads follow the new pads.`;
}

/** A kept `footprints` row, checked: only rows with a hash and a size. */
export function readFootprintsRead(value: unknown): FootprintsRead | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: FootprintsRead = {};
  for (const [path, row] of Object.entries(value as Record<string, unknown>)) {
    const r = row as { sha256?: unknown; bytes?: unknown } | null;
    if (r && typeof r.sha256 === "string" && typeof r.bytes === "number") out[path] = { sha256: r.sha256, bytes: r.bytes };
  }
  return Object.keys(out).length ? out : undefined;
}
