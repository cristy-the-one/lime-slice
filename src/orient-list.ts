/**
 * The Orient list: the turns `orient_compare` scores, in that tool's order, with no slice.
 * `scoreTurn` and `better` are the same functions the MCP tool calls (`mcp/session/orient.ts`).
 */
import type { Mat3 } from "./mesh-place.ts";
import { better, defaultTurns, scoreTurn, type OrientPrinter, type OrientScore } from "./orient-score.ts";

export { orientReasonFor } from "./orient-reason.ts";

/**
 * Every default turn, scored, then ordered as `orient_compare` orders them: unheld length, overhang,
 * time, grams, and a tie keeps the earlier turn.
 */
/**
 * The print turn of one part. The assembly value is returned as it was given: Orient does not write
 * a member's assembled pose or its joints.
 */
export function orientMember<T extends { orient: Mat3 }, A>(object: T, assembly: A, orient: Mat3): { object: T; assembly: A } {
  return { object: { ...object, orient: [...orient] as Mat3 }, assembly };
}

export function orientRows(
  positions: Float32Array,
  scale: number,
  printer: OrientPrinter,
  layerHeight: number,
  nozzleMm: number,
  densityGCm3: number,
): OrientScore[] {
  return defaultTurns(printer.kind === "belt")
    .map((turn, index) => ({ score: scoreTurn(positions, scale, turn, printer, layerHeight, nozzleMm, densityGCm3), index }))
    .sort((a, b) => better(a.score, b.score) || a.index - b.index)
    .map((row) => row.score);
}
