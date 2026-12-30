/**
 * What an export wrote, said in its reply (docs/plan-kicad-parts.md, section 4, "The export reply"): the units, the
 * whole file's box and each part's in the file's own coordinates, each part's colour and solids, the tree of products
 * as the file nests them, and the seating plane (the lowest z and the parts that stand on it). The numbers come from
 * the poses and boxes the export already holds, not from reading the file back; `file_inspect` reads it back.
 * Shared by the window's Export dialog and the MCP server. No DOM, no Node.
 */
import type { ColourFrom } from "./part-colour.ts";
import { roundTo } from "./values.ts";

export type Vec3 = [number, number, number];

/** A box in millimetres, to 0.01 mm. */
export interface BoxMm {
  min: Vec3;
  max: Vec3;
}

/** One part as written: a member of the exported assembly, or the one part of a part export. */
export interface ExportPartRow {
  object: string;
  name: string;
  /** The colour it was written in, `#rrggbb`; absent when the file holds none for it. */
  colour?: string;
  colourFrom?: ColourFrom;
  /** How many solids the file holds for it. Absent for the mesh formats, which hold triangles. */
  solids?: number;
  /** Its box in the file's own coordinates, millimetres, Z up. */
  bboxMm: BoxMm | null;
}

/** A node of the file's tree: an instance (named as the file names it) and, for an assembly, what it holds. */
export interface ExportTreeNode {
  name: string;
  children?: ExportTreeNode[];
}

/** The parts within this of the lowest point are on the seating plane. */
export const SEATING_TOLERANCE_MM = 0.01;

/** A box rounded to 0.01 mm. */
export function roundBox(box: { min: readonly number[]; max: readonly number[] }): BoxMm {
  return { min: [roundTo(box.min[0]!, 2), roundTo(box.min[1]!, 2), roundTo(box.min[2]!, 2)], max: [roundTo(box.max[0]!, 2), roundTo(box.max[1]!, 2), roundTo(box.max[2]!, 2)] };
}

/** The box around every box given, or null when none is. */
export function unionBox(boxes: readonly (BoxMm | null | undefined)[]): BoxMm | null {
  let out: BoxMm | null = null;
  for (const box of boxes) {
    if (!box) continue;
    if (!out) {
      out = { min: [...box.min], max: [...box.max] };
      continue;
    }
    for (let axis = 0; axis < 3; axis += 1) {
      out.min[axis] = Math.min(out.min[axis]!, box.min[axis]!);
      out.max[axis] = Math.max(out.max[axis]!, box.max[axis]!);
    }
  }
  return out;
}

/**
 * The STEP tree an assembly export writes (D6): the one root and its children directly under the assembly, each
 * member with children deeper down a `<member> group` that holds the member and its children. With several roots (a
 * plate written assembled), each root with children is a group of its own. Mirrors `write_step_assembly`
 * (crates/lime-model-occt/cpp/kernel.cpp).
 */
export function stepTreeOf(assemblyName: string, members: readonly { name: string; parentIndex: number }[]): ExportTreeNode[] {
  const children: number[][] = members.map(() => []);
  const roots: number[] = [];
  members.forEach((member, at) => {
    if (member.parentIndex >= 0 && member.parentIndex < members.length && member.parentIndex !== at) children[member.parentIndex]!.push(at);
    else roots.push(at);
  });
  const node = (at: number): ExportTreeNode => {
    const name = members[at]!.name;
    if (!children[at]!.length) return { name };
    return { name: `${name} group`, children: [{ name }, ...children[at]!.map(node)] };
  };
  const top = roots.length === 1
    ? [{ name: members[roots[0]!]!.name }, ...children[roots[0]!]!.map(node)]
    : roots.map(node);
  return [{ name: assemblyName, children: top }];
}

/** A flat STEP file's tree: one free product a part, in order. */
export function flatTreeOf(members: readonly { name: string }[]): ExportTreeNode[] {
  return members.map((member) => ({ name: member.name }));
}

/** A glb's node tree: the root node named after the assembly, the members nested by their joints, as written. */
export function nodeTreeOf(assemblyName: string, members: readonly { name: string; parentIndex: number }[]): ExportTreeNode[] {
  const children: number[][] = members.map(() => []);
  const roots: number[] = [];
  members.forEach((member, at) => {
    if (member.parentIndex >= 0 && member.parentIndex < members.length && member.parentIndex !== at) children[member.parentIndex]!.push(at);
    else roots.push(at);
  });
  const node = (at: number): ExportTreeNode => (children[at]!.length ? { name: members[at]!.name, children: children[at]!.map(node) } : { name: members[at]!.name });
  return [{ name: assemblyName, children: roots.map(node) }];
}

/** The facts every export reply carries about what it wrote. */
export interface ExportFacts {
  units: string;
  bboxMm: BoxMm | null;
  /** The lowest z of the whole file: the seating plane a KiCad model stands on. */
  minZMm: number | null;
  /** The parts whose lowest point lies on it, within 0.01 mm. */
  onMinZ: string[];
  parts: ExportPartRow[];
  /** A part written as more than one solid, named (a KiCad model colours each solid). */
  warnings: { reason: string }[];
}

/** A part as the caller holds it: its box not yet rounded. */
export type ExportPartInput = Omit<ExportPartRow, "bboxMm"> & { bboxMm: { min: readonly number[]; max: readonly number[] } | null };

/** The reply's facts for `rows`, the parts as written, in a file whose numbers are in `units`. */
export function exportFacts(rows: readonly ExportPartInput[], units: string): ExportFacts {
  const parts = rows.map((row) => ({ ...row, bboxMm: row.bboxMm ? roundBox(row.bboxMm) : null }));
  const bboxMm = unionBox(parts.map((row) => row.bboxMm));
  const minZMm = bboxMm ? bboxMm.min[2] : null;
  const onMinZ = minZMm === null ? [] : parts.filter((row) => row.bboxMm && row.bboxMm.min[2] - minZMm <= SEATING_TOLERANCE_MM + 1e-9).map((row) => row.name);
  const several = parts.filter((row) => (row.solids ?? 1) > 1);
  const warnings = several.length
    ? [{ reason: `${several.length === 1 ? "1 part is" : `${several.length} parts are`} written as more than one solid: ${several.map((row) => `${row.name} (${row.solids})`).join(", ")}. Each solid is a body of its own in the file.` }]
    : [];
  return { units, bboxMm, minZMm, onMinZ, parts, warnings };
}

/** A number for a sentence: to 0.01 mm, a minus sign, at least one decimal unless it is 0. */
function said(value: number): string {
  const v = roundTo(value, 2);
  if (v === 0) return "0";
  const text = Number.isInteger(v) ? v.toFixed(1) : String(v);
  return text.replace("-", "−");
}

/** The box as the done line says it: "−3.0 … 3.0 × −3.05 … 3.05 × 0 … 3.5 mm". */
export function boxSaid(box: BoxMm): string {
  return [0, 1, 2].map((axis) => `${said(box.min[axis]!)} … ${said(box.max[axis]!)}`).join(" × ") + " mm";
}

function coloursSaid(facts: Pick<ExportFacts, "parts">): string {
  const colours = new Set(facts.parts.map((row) => row.colour).filter((colour): colour is string => !!colour)).size;
  return colours ? `${colours} ${colours === 1 ? "colour" : "colours"}` : "";
}

/** "8 parts, 7 colours, box −3.0 … 3.0 × −3.05 … 3.05 × 0 … 3.5 mm": the facts of a written file in one phrase. */
export function exportFactsSaid(facts: Pick<ExportFacts, "parts" | "bboxMm">): string {
  const parts = `${facts.parts.length} ${facts.parts.length === 1 ? "part" : "parts"}`;
  const colours = coloursSaid(facts);
  return `${parts}${colours ? `, ${colours}` : ""}${facts.bboxMm ? `, box ${boxSaid(facts.bboxMm)}` : ""}`;
}

/** "Box −3.0 … 3.0 × −3.05 … 3.05 × 0 … 3.5 mm, 7 colours.": the same after a line that already counts the parts. */
export function boxAndColoursSaid(facts: Pick<ExportFacts, "parts" | "bboxMm">): string {
  const said = [facts.bboxMm ? `box ${boxSaid(facts.bboxMm)}` : "", coloursSaid(facts)].filter((text) => text).join(", ");
  return said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}.` : "";
}
