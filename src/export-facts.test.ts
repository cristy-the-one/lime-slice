/**
 * The frame of an export (docs/plan-kicad-parts.md, milestone 2) and what file_inspect reads from a STEP file's text
 * (milestone 6): the STEP tree an assembly export writes (D6), the reply's boxes, seating plane and warnings, the done
 * line, and the per-solid colour verdict, units and colours read from a file's text. No kernel.
 */
import { strict as assert } from "node:assert";

import { boxAndColoursSaid, boxSaid, exportFacts, exportFactsSaid, flatTreeOf, nodeTreeOf, stepTreeOf } from "./export-facts.ts";
import { stepColourVerdict, stepColoursOfText, stepLengthUnit, stepSolidStyles } from "./step-text.ts";

// --- D6: the root goes up one level; a member with children deeper down is "<member> group".
const switchMembers = [
  { name: "Base", parentIndex: -1 },
  { name: "Lead 1", parentIndex: 0 },
  { name: "Lead 2", parentIndex: 0 },
  { name: "Lead 3", parentIndex: 0 },
];
assert.deepEqual(stepTreeOf("Switch", switchMembers), [
  { name: "Switch", children: [{ name: "Base" }, { name: "Lead 1" }, { name: "Lead 2" }, { name: "Lead 3" }] },
], "a root with three children: one assembly product with four direct children");
assert.deepEqual(stepTreeOf("LED cover", [
  { name: "body", parentIndex: -1 },
  { name: "hook", parentIndex: 0 },
  { name: "clip", parentIndex: 1 },
  { name: "clip-2", parentIndex: 1 },
]), [{ name: "LED cover", children: [{ name: "body" }, { name: "hook group", children: [{ name: "hook" }, { name: "clip" }, { name: "clip-2" }] }] }], "a hinge chain still nests");
assert.deepEqual(stepTreeOf("Plate", [
  { name: "A", parentIndex: -1 },
  { name: "A1", parentIndex: 0 },
  { name: "Loose", parentIndex: -1 },
]), [{ name: "Plate", children: [{ name: "A group", children: [{ name: "A" }, { name: "A1" }] }, { name: "Loose" }] }], "several roots (a plate written assembled): each root with children stays a group");
assert.deepEqual(stepTreeOf("One", [{ name: "Solo", parentIndex: -1 }]), [{ name: "One", children: [{ name: "Solo" }] }]);
assert.deepEqual(flatTreeOf(switchMembers), [{ name: "Base" }, { name: "Lead 1" }, { name: "Lead 2" }, { name: "Lead 3" }]);
assert.deepEqual(nodeTreeOf("Switch", switchMembers), [{ name: "Switch", children: [{ name: "Base", children: [{ name: "Lead 1" }, { name: "Lead 2" }, { name: "Lead 3" }] }] }], "a glb keeps its joint tree");

// --- The reply's facts: boxes to 0.01 mm, the whole box, the seating plane within 0.01 mm, two solids named.
const facts = exportFacts([
  { object: "obj_1", name: "Base", colour: "#1c1c1e", colourFrom: "part", solids: 1, bboxMm: { min: [-3.0004, -3.05, 0.004], max: [3, 3.05, 3.5] } },
  { object: "obj_2", name: "Lead 1", colour: "#c0c0c0", colourFrom: "part", solids: 2, bboxMm: { min: [-3.5, -0.5, -0.006], max: [-2.5, 0.5, 0.2] } },
  { object: "obj_3", name: "Cap", colour: "#c0c0c0", colourFrom: "palette", solids: 1, bboxMm: { min: [-1, -1, 3.5], max: [1, 1, 4] } },
  { object: "obj_4", name: "Ghost", bboxMm: null },
], "mm");
assert.deepEqual(facts.parts[0]!.bboxMm, { min: [-3, -3.05, 0], max: [3, 3.05, 3.5] }, "boxes are rounded to 0.01 mm");
assert.deepEqual(facts.bboxMm, { min: [-3.5, -3.05, -0.01], max: [3, 3.05, 4] });
assert.equal(facts.minZMm, -0.01);
assert.deepEqual(facts.onMinZ, ["Base", "Lead 1"], "a part within 0.01 mm of the lowest point is on the seating plane");
assert.deepEqual(facts.warnings, [{ reason: "1 part is written as more than one solid: Lead 1 (2). Each solid is a body of its own in the file." }]);
assert.equal(exportFactsSaid(facts), "4 parts, 2 colours, box −3.5 … 3.0 × −3.05 … 3.05 × −0.01 … 4.0 mm");
assert.equal(boxSaid({ min: [-3, -3.05, 0], max: [3, 3.05, 3.5] }), "−3.0 … 3.0 × −3.05 … 3.05 × 0 … 3.5 mm", "the plan's done line");
assert.equal(boxAndColoursSaid(facts), "Box −3.5 … 3.0 × −3.05 … 3.05 × −0.01 … 4.0 mm, 2 colours.", "after a line that already counts the parts");
assert.equal(exportFactsSaid(exportFacts([{ object: "obj_1", name: "Plain", bboxMm: { min: [-1, -1, 0], max: [1, 1, 1] } }], "mm")), "1 part, box −1.0 … 1.0 × −1.0 … 1.0 × 0 … 1.0 mm");

// --- A STEP file's text: the solids that carry their own colour, an over-riding style, the units and the colours.
const step = (data: string) => `ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const styled = step([
  "#1 = MANIFOLD_SOLID_BREP('Base',#9);",
  "#2 = MANIFOLD_SOLID_BREP('Lead',#9);",
  "#3 = STYLED_ITEM('color',(#4),#1);",
  "#4 = PRESENTATION_STYLE_ASSIGNMENT((#5));",
  "#5 = SURFACE_STYLE_USAGE(.BOTH.,#6);",
  "#6 = SURFACE_SIDE_STYLE('',(#7));",
  "#7 = SURFACE_STYLE_FILL_AREA(#8);",
  "#8 = FILL_AREA_STYLE('',(#10));",
  "#9 = CLOSED_SHELL('',());",
  "#10 = FILL_AREA_STYLE_COLOUR('',#11);",
  "#11 = COLOUR_RGB('',0.109803921569,0.109803921569,0.117647058824);",
  "#12 = STYLED_ITEM('color',(#14),#2);",
  "#14 = PRESENTATION_STYLE_ASSIGNMENT((#15));",
  "#15 = SURFACE_STYLE_USAGE(.BOTH.,#16);",
  "#16 = SURFACE_SIDE_STYLE('',(#17));",
  "#17 = SURFACE_STYLE_FILL_AREA(#18);",
  "#18 = FILL_AREA_STYLE('',(#19));",
  "#19 = FILL_AREA_STYLE_COLOUR('',#20);",
  "#20 = COLOUR_RGB('',0.752941176471,0.752941176471,0.752941176471);",
  "#21 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );",
].join("\n"));
assert.deepEqual(stepSolidStyles(styled), { solids: 2, styled: 2, overriding: 0 });
assert.equal(stepColourVerdict(stepSolidStyles(styled)), "per solid");
assert.deepEqual(stepColoursOfText(styled), ["#1c1c1e", "#c0c0c0"]);
assert.equal(stepLengthUnit(styled), "mm");

// One solid styled only through an over-riding style on an assembly path, and the other not at all.
const overriding = step([
  "#1 = MANIFOLD_SOLID_BREP('Base',#9);",
  "#2 = MANIFOLD_SOLID_BREP('Lead',#9);",
  "#3 = OVER_RIDING_STYLED_ITEM('color',(#4),#1,#30);",
  "#4 = PRESENTATION_STYLE_ASSIGNMENT((#5));",
  "#5 = SURFACE_STYLE_USAGE(.BOTH.,#6);",
  "#6 = SURFACE_SIDE_STYLE('',(#7));",
  "#7 = SURFACE_STYLE_FILL_AREA(#8);",
  "#8 = FILL_AREA_STYLE('',(#10));",
  "#9 = CLOSED_SHELL('',());",
  "#10 = FILL_AREA_STYLE_COLOUR('',#11);",
  "#11 = COLOUR_RGB('',1.,0.,0.);",
  "#30 = STYLED_ITEM('color',(#4),#1);",
  "#40 = ( CONVERSION_BASED_UNIT('INCH',#41) LENGTH_UNIT() NAMED_UNIT(#42) );",
].join("\n"));
assert.deepEqual(stepSolidStyles(overriding), { solids: 2, styled: 1, overriding: 1 });
assert.equal(stepColourVerdict(stepSolidStyles(overriding)), "some solids");
assert.deepEqual(stepColoursOfText(overriding), ["#ff0000"]);
assert.equal(stepLengthUnit(overriding), "inch");

const plain = step(["#1 = MANIFOLD_SOLID_BREP('Plain',#2);", "#2 = CLOSED_SHELL('',());", "#3 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );"].join("\n"));
assert.deepEqual(stepSolidStyles(plain), { solids: 1, styled: 0, overriding: 0 });
assert.equal(stepColourVerdict(stepSolidStyles(plain)), "none");
assert.deepEqual(stepColoursOfText(plain), []);
assert.equal(stepLengthUnit(plain), "m");
assert.equal(stepLengthUnit(step("#1 = CLOSED_SHELL('',());")), null);

console.log("export-facts: ok");
