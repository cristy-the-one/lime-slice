/** Footprints kept with plugin runs. No filesystem access and no lookup on a discarded History branch. */
import { runsOnPath } from "./plugin-step.ts";
import type { ModelTree } from "./model-tree.ts";
import { EMBEDDED_FOOTPRINT } from "./recipe/footprint.ts";
import { readFootprint } from "./kicad-footprint.ts";
import { kicadCheck, type KicadMember } from "./kicad-check.ts";
import { posedPositions, posedBounds, type Affine } from "./model-space.ts";
import { partColourOf } from "./part-colour.ts";

export function snapshotText(value: unknown): string | null {
  return typeof value === "string" && value.startsWith(EMBEDDED_FOOTPRINT) ? value.slice(EMBEDDED_FOOTPRINT.length) : null;
}

export function projectFootprint(tree: ModelTree | undefined): string | null {
  if (!tree) return null;
  for (const run of runsOnPath(tree).reverse()) {
    const params = run.stamp?.params;
    if (params && ("footprint" in params || "pads" in params)) return snapshotText(params.footprint);
  }
  return null;
}

export function readSnapshot(text: string) {
  return readFootprint(text, new TextEncoder().encode(text).length);
}

/** Use the same model-space mesh in Preview and Prepare. The latter supplies the seat correction in pose. */
export function checkMember(object: string, name: string, source: Float32Array, pose: Affine, color: string | undefined, index: number): KicadMember {
  const positions = posedPositions(source, pose);
  const colour = partColourOf({ part: color, index });
  return { object, name, positions, bboxMm: posedBounds(source, pose), colour: colour.colour, colourFrom: colour.from };
}

/** A check is advisory. Preview and Apply never silently move a model or change a footprint. */
export function pluginCheck(text: string, members: readonly KicadMember[]): string {
  const footprint = readSnapshot(text);
  if ("reason" in footprint) return footprint.reason;
  const { passed, rows, reply } = kicadCheck({ members, kind: null, footprint });
  const result = passed ? "passed" : "failed";
  const issue = rows.find(row => !row.ok && !row.warn);
  const warning = rows.find(row => row.warn);
  const placed = reply.asPlaced as { passed: boolean } | undefined;
  const comparison = placed ? ` as stored. With the footprint entry applied, the model ${placed.passed ? "passed" : "failed"}.` : ".";
  return `KiCad check ${result} for ${footprint.name || "saved footprint"} (${footprint.pads.length} pads)${comparison}${issue ? " " + issue.text : ""}${warning ? " " + warning.text : ""}`;
}
