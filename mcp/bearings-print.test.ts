/**
 * Bearings M6a MCP test (`docs/plan-bearings.md` §4 B9, §13 B14):
 * - Guide print example validates against schema (`solid_new` and `model_apply`).
 * - Print 608 ball and 608 NU roller succeed with `fakeEngine()` and report elementCount + clearance.
 * - All M6a refusals return the expected sentences.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";
import { validateTool } from "./schema.ts";
import { guideSections } from "./guides.ts";

process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-bearings-print-"));
process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-bearings-print-plugins-"));

// 1. Guide carries the print 608 example and it validates against solid_new & model_apply schemas.
const partSection = (guideSections("ops") ?? []).find((sec) => sec.section === "part");
assert.ok(partSection, "ops guide has a part section");
const guideText = partSection.text;
assert.ok(
  guideText.includes('solid_new {primitive:"part", partKind:"bearing", nominal:"608", variant:"print", clearance:0.2}'),
  "part guide must include the 608 print example",
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.2 }),
  null,
  "print 608 ball validates on solid_new",
);
assert.equal(
  validateTool("solid_new", {
    primitive: "part",
    partKind: "bearing",
    rolling: "roller",
    form: "nu",
    nominal: "custom",
    bore: 8,
    diameter: 22,
    height: 7,
    elementDiameter: 4,
    variant: "print",
    clearance: 0.2,
  }),
  null,
  "print 608 NU roller validates on solid_new",
);
assert.equal(
  validateTool("model_apply", {
    object: "obj_1",
    op: { kind: "boolean", op: "cut", primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.2 },
  }),
  null,
  "print 608 ball validates on model_apply",
);

// 2. Session with fakeEngine: valid print 608 ball and 608 NU roller succeed and report count + clearance.
const s = new Session(fakeEngine());
const call = (tool: string, input: Record<string, unknown>) => s.call(tool, input);

const ball = await call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.2 });
assert.equal(ball.ok, true, JSON.stringify(ball));
const ballInfo = ball.bearing as Record<string, unknown>;
assert.equal(ballInfo.variant, "print");
assert.equal(ballInfo.clearance, 0.2);
assert.equal(ballInfo.elementCount, 7);
assert.equal(ballInfo.cage, false);
assert.equal(ballInfo.shields, "none");

const roller = await call("solid_new", {
  primitive: "part",
  partKind: "bearing",
  rolling: "roller",
  form: "nu",
  nominal: "custom",
  bore: 8,
  diameter: 22,
  height: 7,
  elementDiameter: 4,
  variant: "print",
  clearance: 0.2,
});
assert.equal(roller.ok, true, JSON.stringify(roller));
const rollerInfo = roller.bearing as Record<string, unknown>;
assert.equal(rollerInfo.variant, "print");
assert.equal(rollerInfo.form, "nu");
assert.equal(rollerInfo.clearance, 0.2);
assert.equal(rollerInfo.elementCount, 9);
assert.equal(rollerInfo.elementLength, 7);
assert.equal(rollerInfo.cage, false);

// 3. Refusals: missing clearance, out-of-range clearance, clearance on reference, needle, non-nu roller,
//    shields/cage with print, and elements under 3 mm.
const refusals: [string, Record<string, unknown>, string][] = [
  [
    "ball missing clearance",
    { primitive: "part", partKind: "bearing", nominal: "608", variant: "print" },
    "Give a clearance: the fit coupon sets the print default (milestone 6).",
  ],
  [
    "roller missing clearance",
    { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NU204", variant: "print" },
    "Give a clearance: the fit coupon sets the print default (milestone 6).",
  ],
  [
    "clearance on reference",
    { primitive: "part", partKind: "bearing", nominal: "608", clearance: 0.2 },
    "Reference bearings have zero radial clearance; clearance is for the print variant.",
  ],
  [
    "needle with print",
    { primitive: "part", partKind: "bearing", rolling: "needle", nominal: "HK0810", variant: "print", clearance: 0.2 },
    "A printed needle is too thin to turn: use rolling: roller with variant: print.",
  ],
  [
    "roller form nj with print",
    { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NJ204", variant: "print", clearance: 0.2 },
    "Only form nu prints: its V-grooves hold the rollers.",
  ],
  [
    "roller form nup with print",
    { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NUP204", variant: "print", clearance: 0.2 },
    "Only form nu prints: its V-grooves hold the rollers.",
  ],
  [
    "roller form n with print",
    { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "N204", variant: "print", clearance: 0.2 },
    "Only form nu prints: its V-grooves hold the rollers.",
  ],
  [
    "shields with print",
    { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.2, shields: "both" },
    "Shields are not printed on print-in-place bearings.",
  ],
  [
    "cage with print ball",
    { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.2, cage: true },
    "Cages are not printed on print-in-place bearings.",
  ],
  [
    "cage with print roller",
    { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NU204", variant: "print", clearance: 0.2, cage: true },
    "Cages are not printed on print-in-place bearings.",
  ],
  [
    "ball under 3 mm",
    { primitive: "part", partKind: "bearing", nominal: "625", variant: "print", clearance: 0.2 },
    "Printed balls need a 3 mm element at least.",
  ],
  [
    "roller under 3 mm",
    {
      primitive: "part",
      partKind: "bearing",
      rolling: "roller",
      form: "nu",
      nominal: "custom",
      bore: 8,
      diameter: 22,
      height: 7,
      elementDiameter: 2.5,
      variant: "print",
      clearance: 0.2,
    },
    "Printed rollers need a 3 mm element at least.",
  ],
];

for (const [label, input, expect] of refusals) {
  const res = await call("solid_new", input);
  assert.equal(res.ok, false, `${label}: expected refusal, got ${JSON.stringify(res)}`);
  assert.ok(String(res.reason ?? "").includes(expect), `${label}: got "${String(res.reason)}", expected "${expect}"`);
}

// Schema rejects out-of-range clearance on validateTool too.
assert.ok(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.04 }) !== null,
  "clearance < 0.05 rejected by schema",
);
assert.ok(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", variant: "print", clearance: 0.55 }) !== null,
  "clearance > 0.5 rejected by schema",
);

console.log("mcp/bearings-print.test.ts: all passed");
