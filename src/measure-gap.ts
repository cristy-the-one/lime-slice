/**
 * The words Measure gives between two parts, shared by the app's Measure (Model and Prepare) and the MCP's
 * `measure {object, to}`. No three.js here, so the MCP server can import it.
 */

function mm(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** The nearest gap between two parts. `chordMm` is said when a solid's curved face was meshed. */
export function gapSentence(mmGap: number, chordMm?: number): string {
  const line = `Nearest gap ${mm(mmGap)} mm.`;
  return chordMm == null ? line : `${line} Curved faces are meshed to within ${mm(chordMm)} mm.`;
}
