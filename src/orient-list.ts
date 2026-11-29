/**
 * The Orient list: the turns `orient_compare` scores, in that tool's order, with no slice.
 * `scoreTurn` and `better` are the same functions the MCP tool calls (`mcp/session/orient.ts`).
 */
import { better, defaultTurns, scoreTurn, type OrientPrinter, type OrientScore } from "./orient-score.ts";

export { orientReasonFor } from "./orient-reason.ts";

/**
 * Every default turn, scored, then ordered as `orient_compare` orders them: unheld length, overhang,
 * time, grams, and a tie keeps the earlier turn.
 */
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
