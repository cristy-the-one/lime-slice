/**
 * Provenance on parameters (docs/plan-kicad-parts.md D12): the typed fields are checked, a source and estimated together
 * are refused, the run's rows and the estimated count read as the plan says, the tip names source and tolerance, and the
 * project file keeps the table, dropping what cannot stand.
 */
import { readParameterProvenance } from "../project-envelope.ts";
import { anyProvenance, estimatedSentence, paramRows, provenanceOf, provenanceTip, readProvenance, SOURCED_AND_ESTIMATED } from "./provenance.ts";

let failed = 0;
function eq(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`ok   ${name}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${name}\n  actual   ${a}\n  expected ${e}`);
}

// Typed fields.
eq("a source and a tolerance are read", readProvenance("baseH", { source: "catalogue p2", tolerance: [-0.6, 0] }), { source: "catalogue p2", tolerance: [-0.6, 0] });
eq("estimated is read", readProvenance("standoff", { estimated: true }), { estimated: true });
eq("{} forgets", readProvenance("x", {}), {});
eq("a source and estimated together are refused", readProvenance("baseH", { source: "p2", estimated: true }), { reason: SOURCED_AND_ESTIMATED("baseH") });
eq("the refusal says what to drop", SOURCED_AND_ESTIMATED("baseH"), "baseH has a source and is marked estimated; a value is one or the other. Drop source or estimated.");
eq("a tolerance upside down is refused", readProvenance("w", { tolerance: [0.1, -0.1] }), { reason: "about.w.tolerance is [below, above] the value, the first no greater than the second, such as [-0.1, 0.1]." });
eq("another field is refused", readProvenance("w", { from: "p2" }), { reason: "about.w.from is not a field: give source, tolerance or estimated." });

// A run's rows, as recipe_run lists them, and the count.
const read = [
  { name: "width", kind: "number", default: 6, unit: "mm", source: "catalogue p2", value: 6 },
  { name: "baseH", kind: "number", default: 3.5, unit: "mm", source: "catalogue p2", tolerance: [-0.1, 0.1], value: 3.5 },
  { name: "standoff", kind: "number", default: 0.1, unit: "mm", estimated: true, value: 0.1 },
  { name: "leadT", kind: "number", default: 0.2, estimated: true, value: 0.25 },
  { name: "holes", kind: "count", default: 4, value: 4 },
];
const rows = paramRows(read);
eq("only number params are listed, with value, unit and provenance", rows, [
  { name: "width", value: 6, unit: "mm", source: "catalogue p2" },
  { name: "baseH", value: 3.5, unit: "mm", source: "catalogue p2", tolerance: [-0.1, 0.1] },
  { name: "standoff", value: 0.1, unit: "mm", estimated: true },
  { name: "leadT", value: 0.25, estimated: true },
]);
eq("the reply counts the estimated ones", estimatedSentence(rows), "2 of 4 values are estimated: standoff, leadT.");
eq("none estimated: no sentence", estimatedSentence(rows.slice(0, 2)), null);
eq("a run with no provenance lists nothing", anyProvenance(paramRows([{ name: "w", kind: "number", default: 1, value: 1 }])), false);
eq("more than eight are cut short", estimatedSentence(Array.from({ length: 10 }, (_, i) => ({ name: `p${i}`, estimated: true as const }))), "10 of 10 values are estimated: p0, p1, p2, p3, p4, p5, p6, p7, ….");

// The tip.
eq("the tip names the source and the tolerance", provenanceTip(provenanceOf(read[1]), "mm"), "Source: catalogue p2. Tolerance −0.1 / +0.1 mm.");
eq("an estimated value says so", provenanceTip({ estimated: true }), "Estimated: not read from a source.");

// The project file.
eq("the file keeps a readable table and drops bad names", readParameterProvenance({ baseH: { source: "p2", tolerance: [-0.1, 0.1] }, "bad name": { estimated: true }, standoff: { estimated: true }, empty: {} }), { baseH: { source: "p2", tolerance: [-0.1, 0.1] }, standoff: { estimated: true } });
eq("a row with a source and estimated keeps the source", readParameterProvenance({ w: { source: "p2", estimated: true } }), { w: { source: "p2" } });
if (failed) {
  console.error(`provenance: ${failed} failed`);
  process.exit(1);
}
console.log("provenance: all passed");
