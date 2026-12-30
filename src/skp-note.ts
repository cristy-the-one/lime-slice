/**
 * What the window says about a SketchUp file (docs/plan-skp-import.md, sections 5 and 6): the toast line while it is
 * read, and the one note after its parts land. Plain text from the engine's counts, no DOM, so a unit test reads it.
 */

/** Over this many top-level parts the engine joins them into one (`SKP_PART_LIMIT`, D4). */
export const SKP_PART_LIMIT = 200;

/** What was in the file and was not brought in (the engine's `leftOut`). */
export interface SkpLeftOut {
  hidden: number;
  hiddenTags: number;
  looseLines: number;
  backSides: number;
  images: number;
  textures: number;
}

/** One part as the engine read it, and as the window gets it: its binary STL in Base64. */
export interface SkpPartReply {
  name: string;
  triangles: number;
  openEdges: number;
  turnedFaces: number;
  unturnablePieces: number;
  enclosesNothing: boolean;
  /** The colour on most of its area, `#rrggbb`; absent when most is unpainted. */
  color?: string;
  stlB64: string;
}

/** A SketchUp file read into parts (`lime_slice_core::SkpImport`). */
export interface SkpImportReply {
  sketchup: string;
  units?: string;
  parts: SkpPartReply[];
  partsInFile: number;
  joined: boolean;
  placedTriangles: number;
  turnedFaces: number;
  leftOut: SkpLeftOut;
  materials: string[];
  unreadRootEntities: number;
}

/** One step of the read (`lime_slice_core::SkpProgress`). */
export type SkpStep =
  | { step: "reading"; stage: string; current: number; total: number }
  | { step: "building"; part: number; parts: number };

/** A part as it landed: its name on the plate, which can differ from the file's when the plate already had it. */
export interface SkpNotePart {
  name: string;
  triangles: number;
  openEdges: number;
  turnedFaces: number;
  unturnablePieces: number;
  dontPrint: boolean;
}

export interface SkpNote {
  text: string;
  tone: "info" | "warn";
}

export { isSkpName } from "./file-drop.ts";

/** The toast line while `file` is read: "Reading house.skp…", then "Building part 3 of 7…". */
export function skpProgressText(file: string, step: SkpStep | null | undefined): string {
  if (step?.step === "building" && step.parts > 1) return `Building part ${count(step.part)} of ${count(step.parts)}…`;
  return `Reading ${file}…`;
}

/** "SketchUp 2017" from the file's own `{17.0.1}`; SketchUp 3 to 8 kept their numbers. */
export function sketchupVersion(raw: string): string {
  const major = Number(/\d+/.exec(raw)?.[0]);
  if (!Number.isFinite(major) || major <= 0) return "SketchUp";
  if (major >= 2000) return `SketchUp ${major}`;
  if (major >= 13 && major < 100) return `SketchUp ${2000 + major}`;
  return `SketchUp ${major}`;
}

/**
 * The note after `file`'s parts land: how many came in, which have open edges, which faces were turned, which parts
 * are set to Don't print, and what was left out. Back-side copies are not mentioned: the person did not draw them.
 * Warning level when something is open, could not be turned, could not be read, or the parts were joined.
 * `where` is who reads it: the window points at Close holes in the part's panel, the MCP at `mesh_close_holes`.
 */
export function skpNote(file: string, read: SkpImportReply, parts: readonly SkpNotePart[], where: "window" | "mcp" = "window"): SkpNote {
  const lines: string[] = [];
  const triangles = parts.reduce((sum, part) => sum + part.triangles, 0);
  const tooMany = read.joined && read.partsInFile > SKP_PART_LIMIT;
  if (tooMany) {
    lines.push(`${file} has ${count(read.partsInFile)} parts; it came in as one object. Hide tags in SketchUp, or group parts, to bring it in part by part.`);
  } else {
    lines.push(`${file}: ${plural(parts.length, "part")} from ${sketchupVersion(read.sketchup)}, ${plural(triangles, "triangle")}.`);
  }
  // A part set to Don't print is not printed, so its open edges are no reason to close holes.
  const printing = parts.filter((part) => !part.dontPrint);
  const open = printing.filter((part) => part.openEdges > 0);
  if (open.length > 0) lines.push(openLine(open, printing.length, where));
  const turned = parts.filter((part) => part.turnedFaces > 0);
  if (turned.length === 1) {
    const one = turned[0]!;
    lines.push(`${plural(one.turnedFaces, "face")} of ${one.name} faced inward and ${one.turnedFaces === 1 ? "was" : "were"} turned.`);
  } else if (turned.length > 1) {
    const total = turned.reduce((sum, part) => sum + part.turnedFaces, 0);
    lines.push(`${count(total)} faces faced inward and were turned: ${capped(turned.map((part) => `${part.name} (${count(part.turnedFaces)})`)).join(", ")}.`);
  }
  const stuck = parts.filter((part) => part.unturnablePieces > 0);
  if (stuck.length > 0) lines.push(`Some faces of ${names(stuck)} could not be made to face one way and were left as drawn.`);
  const flat = parts.filter((part) => part.dontPrint);
  if (flat.length === 1) lines.push(`${flat[0]!.name} encloses nothing, so it is set to Don't print.`);
  else if (flat.length > 1) lines.push(`${names(flat)} enclose nothing, so they are set to Don't print.`);
  const left = leftOutLine(read.leftOut);
  if (left) lines.push(left);
  if (read.unreadRootEntities > 0) {
    const n = read.unreadRootEntities;
    lines.push(`${plural(n, "item")} at the top of the file could not be read and ${n === 1 ? "is" : "are"} missing.`);
  }
  const warn = open.length > 0 || stuck.length > 0 || read.unreadRootEntities > 0 || tooMany;
  return { text: lines.join(" "), tone: warn ? "warn" : "info" };
}

function openLine(open: readonly SkpNotePart[], of: number, where: "window" | "mcp"): string {
  const each = capped(open.map((part) => `${part.name} (${count(part.openEdges)})`)).join(", ");
  if (of === 1) {
    const one = open[0]!;
    return `${one.name} has ${plural(one.openEdges, "open edge")}. ${where === "mcp" ? "mesh_close_holes closes them." : "Close holes is in its panel."}`;
  }
  const lead = open.length === of
    ? of === 2 ? "Both have open edges" : `All ${count(of)} have open edges`
    : `${count(open.length)} of ${count(of)} parts ${open.length === 1 ? "has" : "have"} open edges`;
  return `${lead}: ${each}. ${where === "mcp" ? "mesh_close_holes {object} closes them." : "Close holes is in each part's panel."}`;
}

function leftOutLine(left: SkpLeftOut): string | null {
  const items: [number, string][] = [];
  if (left.hidden > 0) items.push([left.hidden, plural(left.hidden, "hidden item")]);
  if (left.hiddenTags > 0) items.push([left.hiddenTags, left.hiddenTags === 1 ? "1 item on a hidden tag" : `${count(left.hiddenTags)} items on hidden tags`]);
  if (left.looseLines > 0) items.push([left.looseLines, plural(left.looseLines, "loose line")]);
  if (left.images > 0) items.push([left.images, plural(left.images, "image")]);
  if (items.length === 0) return null;
  const one = items.length === 1 && items[0]![0] === 1;
  return `${listed(items.map(([, text]) => text))} ${one ? "was" : "were"} left out.`;
}

function names(parts: readonly { name: string }[]): string {
  return listed(parts.map((part) => part.name));
}

/** The first five, then how many more. */
function capped(items: readonly string[]): string[] {
  return items.length > 6 ? [...items.slice(0, 5), `${count(items.length - 5)} more`] : [...items];
}

function listed(items: readonly string[]): string {
  const shown = capped(items);
  if (shown.length === 1) return shown[0]!;
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

function plural(n: number, word: string): string {
  return `${count(n)} ${word}${n === 1 ? "" : "s"}`;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}
