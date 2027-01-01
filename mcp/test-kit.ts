/**
 * Helpers the server's tests share. Each was the same, word for word, in the tests that import it. The harness itself
 * (check, eq, done) is src/test-kit.ts.
 */
import { readFileSync } from "node:fs";

import { type BridgeMessage } from "../src/bridge.ts";
import { type ModelTree } from "../src/model-tree.ts";
import { type Piece, primitiveFrom } from "../src/modeling/compose.ts";
import { type RecipeCallSite, type RecipeReply } from "./recipe.ts";
import { Session } from "./session.ts";

/** The lust that tools/lust pins. */
export const PINNED_LUST = readFileSync(new URL("../tools/lust/LUST_VERSION", import.meta.url), "utf8").trim();

export type Box = { min: number[]; max: number[] };

export interface Held {
  solid?: { positions: Float32Array; triangles: Uint32Array };
}

export interface Internal {
  find(id: string): { tree?: ModelTree } | undefined;
}

export type R = Record<string, unknown>;

export type Reply = Record<string, unknown>;

export type Row = Record<string, unknown>;

export type V = [number, number, number];

export type V3 = [number, number, number];

export const bridge = process.env.LIME_OCCT_BRIDGE ?? "";

export const callOf = (session: Session) => async (name: string, args: unknown = {}): Promise<R> => {
  try {
    return await session.call(name, args) as R;
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
};

export const ci = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";

export const exe = process.platform === "win32" ? ".exe" : "";

export const failures: string[] = [];

export const KINDS: Record<string, unknown>[] = [
  { primitive: "box", dx: 12, dy: 8, dz: 6 },
  { primitive: "wedge", dx: 12, dy: 8, dz: 6, topX: 4 },
  { primitive: "cylinder", radius: 3, height: 10 },
  { primitive: "cone", radius: 4, topRadius: 1.5, height: 9 },
  { primitive: "tube", radius: 5, innerRadius: 3, height: 7 },
  { primitive: "polygon", sides: 6, across: 10, flats: true, height: 4 },
  { primitive: "sphere", radius: 4 },
  { primitive: "ellipsoid", dx: 10, dy: 6, dz: 4 },
  { primitive: "torus", radius: 8, tubeRadius: 2 },
  { primitive: "gear", teeth: 18, module: 1.5, thickness: 6 },
  { primitive: "part", partKind: "nut", nominal: "M6" },
];

export const near = (value: unknown, expected: number, tol = 1e-3) => typeof value === "number" && Math.abs(value - expected) < tol;

/** Typed pads, footprint numbers. Pin 1 bottom-left, then counter-clockwise, as FA-128_E_Ver2.1 page 6. */
export const PADS = [
  { number: "1", x: -0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "2", x: 0.725, y: 0.575, w: 0.95, h: 0.85 },
  { number: "3", x: 0.725, y: -0.575, w: 0.95, h: 0.85 },
  { number: "4", x: -0.725, y: -0.575, w: 0.95, h: 0.85 },
];

export const receipts: Record<string, unknown>[] = [];

export const report: string[] = [];

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const sent: BridgeMessage[] = [];

export const show = (value: unknown) => JSON.stringify(value);

export const toPart = (op: Record<string, unknown>): Piece | { reason: string } => {
  const spec = primitiveFrom(op);
  return "reason" in spec ? spec : { op: op.op === "fuse" ? "fuse" : "cut", spec };
};

/** A closed box, outward, sitting on Z = 0. */
export function boxPositions(min: number[], max: number[]): Float32Array {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const c = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads = [
    [4, 5, 6, 7],
    [0, 3, 2, 1],
    [1, 2, 6, 5],
    [0, 4, 7, 3],
    [3, 7, 6, 2],
    [0, 1, 5, 4],
  ];
  const positions = new Float32Array(quads.length * 18);
  quads.forEach((quad, face) => {
    const corner = (index: number) => c[quad[index]!]!;
    const write = (tri: number, a: number[], b: number[], d: number[]) => {
      positions.set([...a, ...b, ...d], (face * 2 + tri) * 9);
    };
    write(0, corner(0), corner(1), corner(2));
    write(1, corner(0), corner(2), corner(3));
  });
  return positions;
}

export function extent(box: Box | undefined): number[] | null {
  if (!box?.min || !box?.max || box.min.length < 3 || box.max.length < 3) return null;
  return [0, 1, 2].map((i) => box.max[i]! - box.min[i]!);
}

export function opOf(session: Session, object: unknown, node: unknown): R | undefined {
  const obj = session.objects.find((row) => row.id === object);
  const id = typeof node === "string" ? Number(node.replace("node_", "")) : NaN;
  return obj?.tree?.nodes.get(id)?.op as R | undefined;
}

export function rpc(id: number, method: string, params?: Record<string, unknown>): string {
  const message: Record<string, unknown> = { jsonrpc: "2.0", id, method };
  if (params) message.params = params;
  return `${JSON.stringify(message)}\n`;
}

export function stub(log: RecipeCallSite[]) {
  return async (site: RecipeCallSite): Promise<RecipeReply> => {
    log.push(site);
    if (site.tool === "solid_new") return { ok: true, result: { ok: true, object: "obj_1" } };
    return { ok: true, result: { ok: true, volumeMm3: 1000 } };
  };
}

export function toolText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  for (const row of content) {
    if (!row || typeof row !== "object") continue;
    const item = row as { type?: unknown; text?: unknown };
    if (item.type === "text" && typeof item.text === "string") return item.text;
  }
  return "";
}

export function within(got: number[] | null, want: number[], tol = 0.1) {
  return !!got && got.length === want.length && got.every((v, i) => Math.abs(v - want[i]!) <= tol);
}
