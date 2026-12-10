/**
 * file_inspect {path} (docs/plan-kicad-parts.md D10, milestone 6): what a STEP file holds, read without adding it to
 * the plate. Its units, its tree of products, each instance's placement (a 4 × 4 matrix, and its turn and move), each
 * product's colour and solids, each solid's volume, box and colour, the whole file's box and its seating plane, all in
 * the file's own coordinates (millimetres: Open CASCADE converts a file's units on reading). And whether each solid
 * carries its own colour, as KiCad reads one (rule R11). It changes nothing. Other formats come later.
 */
import { readFile } from "node:fs/promises";
import { bytesToBase64 } from "../../src/base64.ts";
import { roundBox, unionBox, SEATING_TOLERANCE_MM, type BoxMm, type ExportTreeNode } from "../../src/export-facts.ts";
import { steadyTurn } from "../../src/model-space.ts";
import type { Mat3 } from "../../src/mesh-place.ts";
import { rgbColour } from "../../src/part-colour.ts";
import { stepColourVerdict, stepLengthUnit, stepSolidStyles } from "../../src/step-text.ts";
import { refuse } from "../refusals.ts";
import { resolveReadAsync } from "../workspace.ts";
import type { ToolHandler } from "./shared.ts";
import type { Session } from "../session.ts";

/** The refusal for a file that is not STEP. */
export const INSPECT_STEP_ONLY = "file_inspect reads STEP files for now.";

interface ReadTreeNode {
  name: string;
  product: string;
  children?: ReadTreeNode[];
  instance?: number;
}

interface ReadAssembly {
  assemblyName: string;
  products: { id: string; name: string; solids: number; colouredSolids: number; color?: number[] }[];
  instances: { name: string; parent: string; productId: string; pose: { m: number[]; t: number[] }; color?: number[]; colorOn?: "solid" | "instance" }[];
  tree: ReadTreeNode[];
  error?: string;
}

interface ReadSolid {
  name: string;
  volumeMm3: number;
  bounds: number[] | null;
  colour?: string;
}

const hexOf = (rgb: readonly number[] | undefined) => (rgb && rgb.length === 3 ? rgbColour([rgb[0]! * 255, rgb[1]! * 255, rgb[2]! * 255]) : undefined);
const round = (value: number, places: number) => {
  const f = 10 ** places;
  return Math.round(value * f) / f + 0;
};

/** The reader's tree with names only, as an export reply gives it: `{name, children?}`. */
export function treeNames(tree: readonly ReadTreeNode[]): ExportTreeNode[] {
  return tree.map((node) => (node.children ? { name: node.name, children: treeNames(node.children) } : { name: node.name }));
}

async function fileInspect(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (typeof input.path !== "string" || !input.path.trim()) return refuse("bad-argument", "path is the STEP file to read.");
  const full = await resolveReadAsync(input.path.trim(), "mesh");
  if (!/\.(step|stp)$/i.test(full)) return refuse("bad-argument", INSPECT_STEP_ONLY);
  const bytes = new Uint8Array(await readFile(full));
  const dataB64 = bytesToBase64(bytes);
  let assembly: ReadAssembly;
  let solids: ReadSolid[];
  try {
    assembly = JSON.parse(await this.ask(this.engine.modelTree(JSON.stringify({ call: "stepAssembly", dataB64 })))) as ReadAssembly;
    if (typeof assembly.error === "string") return refuse("unreadable", assembly.error);
    const read = JSON.parse(await this.ask(this.engine.modelTree(JSON.stringify({ call: "stepSolids", dataB64 })))) as { solids?: ReadSolid[]; error?: string };
    if (typeof read.error === "string") return refuse("unreadable", read.error);
    solids = read.solids ?? [];
  } catch (err) {
    return refuse("unreadable", err instanceof Error ? err.message : String(err));
  }
  const text = new TextDecoder("latin1").decode(bytes);
  const styles = stepSolidStyles(text);
  const productName = new Map(assembly.products.map((row) => [row.id, row.name]));

  const solidRows = solids.map((row) => {
    const box = row.bounds && row.bounds.length === 6 ? roundBox({ min: row.bounds.slice(0, 3), max: row.bounds.slice(3) }) : null;
    return { name: row.name, volumeMm3: round(row.volumeMm3, 3), bboxMm: box, ...(row.colour ? { colour: row.colour } : {}) };
  });
  const bboxMm: BoxMm | null = unionBox(solidRows.map((row) => row.bboxMm));
  const minZMm = bboxMm ? bboxMm.min[2] : null;
  const onMinZ = minZMm === null ? [] : solidRows.filter((row) => row.bboxMm && row.bboxMm.min[2] - minZMm <= SEATING_TOLERANCE_MM + 1e-9).map((row) => row.name);
  const uncoloured = solidRows.filter((row) => !row.colour).map((row) => row.name);

  const instances = assembly.instances.map((row) => {
    const m = row.pose.m;
    const t = row.pose.t;
    const turn = steadyTurn(m as unknown as Mat3);
    const colour = hexOf(row.color);
    return {
      name: row.name,
      product: productName.get(row.productId) ?? "",
      parent: row.parent,
      matrix: [
        [round(m[0]!, 9), round(m[1]!, 9), round(m[2]!, 9), round(t[0]!, 6)],
        [round(m[3]!, 9), round(m[4]!, 9), round(m[5]!, 9), round(t[1]!, 6)],
        [round(m[6]!, 9), round(m[7]!, 9), round(m[8]!, 9), round(t[2]!, 6)],
        [0, 0, 0, 1],
      ],
      turnDeg: [round(turn.rx, 3), round(turn.ry, 3), round(turn.rz, 3)],
      moveMm: [round(t[0]!, 4), round(t[1]!, 4), round(t[2]!, 4)],
      ...(colour ? { colour, colourOn: row.colorOn ?? "solid" } : {}),
    };
  });
  const products = assembly.products.map((row) => {
    const colour = hexOf(row.color);
    return { name: row.name, solids: row.solids, ...(colour ? { colour } : {}), ...(row.colouredSolids < row.solids ? { uncolouredSolids: row.solids - row.colouredSolids } : {}) };
  });
  const verdict = stepColourVerdict(styles);
  const unit = stepLengthUnit(text);
  const onInstance = instances.filter((row) => row.colourOn === "instance").map((row) => row.name);
  const notes = [
    `${products.length} ${products.length === 1 ? "product" : "products"}, ${instances.length} ${instances.length === 1 ? "instance" : "instances"}, ${solidRows.length} ${solidRows.length === 1 ? "solid" : "solids"}.`,
    verdict === "per solid" ? "Every solid carries its own colour." : verdict === "none" ? "No solid carries a colour of its own: KiCad draws them grey." : `${styles.solids - styles.styled} of ${styles.solids} solids carry no colour of their own: KiCad draws them grey.`,
    ...(styles.overriding ? [`${styles.overriding} ${styles.overriding === 1 ? "colour is" : "colours are"} tied to an assembly path (OVER_RIDING_STYLED_ITEM), which a reader that looks at solids can miss.`] : []),
    ...(unit && unit !== "mm" ? [`The file is in ${unit}; every number here is in millimetres.`] : []),
    "The plate is unchanged.",
  ];
  return {
    ok: true,
    path: full,
    format: "step",
    bytes: bytes.byteLength,
    units: unit ?? "unknown",
    assembly: assembly.assemblyName || null,
    tree: treeNames(assembly.tree),
    products,
    instances,
    solids: solidRows,
    bboxMm,
    minZMm,
    onMinZ,
    colours: verdict,
    ...(uncoloured.length ? { uncoloured } : {}),
    ...(styles.styled < styles.solids ? { uncolouredSolids: styles.solids - styles.styled } : {}),
    ...(styles.overriding ? { overridingStyles: styles.overriding } : {}),
    ...(onInstance.length ? { colourOnInstance: onInstance } : {}),
    note: notes.join(" "),
  };
}

export const inspectMethods = { fileInspect };
export const inspectHandlers: Record<string, ToolHandler> = {
  file_inspect: (session, input) => session.fileInspect(input),
};
