/**
 * MCP schema & guide validation for native ball bearings (docs/plan-bearings.md §7 & §8 M1).
 *
 * Verifies:
 *  - validateTool accepts the guide's own solid_new example and every bearing field
 *  - validateTool accepts "bearing" in solid_new (both partKind and kind) and model_build.base
 *  - guide {topic:"ops", section:"part"} carries the bearing row and its example parses & validates
 */
import assert from "node:assert/strict";
import { validateTool } from "./schema.ts";
import { guideSections } from "./guides.ts";
import { bakeOp, type BakeContext } from "../src/modeling/bake.ts";
import { GLOBAL_WORKPLANE } from "../src/workplane.ts";
import { IDENTITY_POSE } from "../src/model-space.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeEngine } from "./engine.ts";
import { Session } from "./session.ts";

// 1. Guide carries the ball bearing row and its own example passes validateTool!
const opsSections = guideSections("ops") ?? [];
const partSection = opsSections.find((s) => s.section === "part");
assert.ok(partSection, "ops guide has a part section");
const guideText = partSection.text;
assert.ok(guideText.includes('partKind:"bearing"'), "part guide mentions bearing");

// Guide's exact example: solid_new {primitive:"part", partKind:"bearing", nominal:"608"}
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608" }),
  null,
  "validateTool must accept the guide's own solid_new bearing example",
);

// 2. Both `kind` and `partKind`, plus every bearing field on solid_new and model_build.base.
assert.equal(
  validateTool("solid_new", {
    primitive: "part",
    kind: "bearing",
    nominal: "6202",
    rolling: "ball",
    variant: "reference",
    shields: "both",
    cage: true,
    elementCount: 8,
    elementDiameter: 5.953,
    phase: 22.5,
  }),
  null,
);

// 2b. R0: validateTool refuses old field names with exact sentences, accepts rolling: "ball", refuses needle (R1 builds rollers).
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", balls: 7 }),
  "balls is now elementCount.",
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", ballDiameter: 4 }),
  "ballDiameter is now elementDiameter.",
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", rolling: "ball" }),
  null,
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "NU204", rolling: "roller" }),
  null,
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "HK0810", rolling: "needle" }),
  null,
);

assert.equal(
  validateTool("solid_new", {
    primitive: "part",
    partKind: "bearing",
    nominal: "custom",
    bore: 10,
    diameter: 26,
    height: 8,
    shields: "none",
    cage: false,
  }),
  null,
);

assert.equal(
  validateTool("model_build", {
    base: { primitive: "part", kind: "bearing", nominal: "608", shields: "none" },
    ops: [],
  }),
  null,
);

// Guide's exact seat example: model_apply {op:{kind:"boolean", op:"cut", primitive:"part", partKind:"bearing", nominal:"608", seat:"sliding", allowance:0.1}}
assert.ok(guideText.includes('seat:"sliding"'), "part guide mentions bearing seat cut");
assert.equal(
  validateTool("model_apply", {
    op: {
      kind: "boolean",
      op: "cut",
      primitive: "part",
      partKind: "bearing",
      nominal: "608",
      seat: "sliding",
      allowance: 0.1,
    },
  }),
  null,
  "validateTool must accept the guide's own bearing seat cut example",
);

// 3. Seat is refused outside Boolean Cut (solid_new, model_build.base, boolean fuse/common).
assert.ok(
  validateTool("solid_new", {
    primitive: "part",
    partKind: "bearing",
    nominal: "608",
    seat: "sliding",
  }) !== null,
  "solid_new with seat must be refused",
);

const stubCtx: BakeContext = {
  plane: GLOBAL_WORKPLANE,
  pose: IDENTITY_POSE,
  solid: null,
  expand: () => ({
    plane: GLOBAL_WORKPLANE,
    face: () => ({ reason: "no face" }),
    faceBy: () => ({ reason: "no face" }),
    first: () => null,
  }),
  nodeOf: () => null,
  hasNode: () => false,
};
for (const badOp of ["fuse", "common"] as const) {
  const res = bakeOp(
    { kind: "boolean", op: badOp, primitive: "part", partKind: "bearing", nominal: "608", seat: "sliding" },
    stubCtx,
  );
  assert.ok("reason" in res && res.reason === "A bearing seat is a cut: use Boolean → Cut.", `${badOp} with seat must be refused`);
}

// 4. Invalid enum values are rejected by schema validation.
assert.ok(
  validateTool("model_apply", {
    op: {
      kind: "boolean",
      op: "cut",
      primitive: "part",
      partKind: "bearing",
      nominal: "608",
      seat: "loose",
    },
  }) !== null,
  "invalid seat enum rejected",
);
assert.ok(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", shields: "single" }) !== null,
  "invalid shields enum rejected",
);
assert.ok(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", variant: "steel" }) !== null,
  "invalid variant enum rejected",
);

// 5. R1: cylindrical roller bearings. The guide's own example validates; form and elementLength are refused on a ball.
assert.ok(guideText.includes('rolling:\\"roller\\"') || guideText.includes('rolling:"roller"'), "part guide names rolling roller");
assert.ok(/NU202–NU204/.test(guideText) && guideText.includes("elementLength") && guideText.includes("form nu|nj|nup|n"), "part guide names NU/NJ/NUP/N 202–204, form and elementLength");
const rollerExample = guideText.match(/solid_new (\{primitive:"part", partKind:"bearing", rolling:"roller", nominal:"NU204"\})/);
assert.ok(rollerExample, "the guide carries a roller solid_new example");
const rollerArgs = JSON.parse(rollerExample[1]!.replace(/(\w+):/g, '"$1":')) as Record<string, unknown>;
assert.equal(validateTool("solid_new", rollerArgs), null, "validateTool accepts the guide's roller example");
for (const form of ["nu", "nj", "nup", "n"]) {
  assert.equal(validateTool("solid_new", { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "204", form, elementLength: 7, cage: false, elementCount: 12, elementDiameter: 7.5 }), null, form);
}
assert.equal(validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", form: "nu" }), "form is for roller and needle bearings.");
assert.equal(validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", elementLength: 3 }), "elementLength is for roller and needle bearings.");
assert.equal(
  validateTool("model_apply", { op: { kind: "boolean", op: "cut", primitive: "part", partKind: "bearing", nominal: "608", form: "nj", seat: "sliding" } }),
  "form is for roller and needle bearings.",
);
assert.ok(validateTool("solid_new", { primitive: "part", partKind: "bearing", rolling: "roller", form: "nx" }) !== null, "invalid form enum rejected");
assert.equal(
  validateTool("model_build", { base: { primitive: "part", kind: "bearing", rolling: "roller", nominal: "NUP204" }, ops: [] }),
  null,
);

// 6. R1: solid_new's reply for a roller bearing carries rolling, form, elementLength, the axial line and the row text.
{
  process.env.LIME_MCP_WORKSPACE = mkdtempSync(join(tmpdir(), "lime-bearing-r1-"));
  process.env.LIME_PLUGINS_DIR = mkdtempSync(join(tmpdir(), "lime-bearing-r1-plugins-"));
  const session = new Session(fakeEngine());
  const made = await session.call("solid_new", { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NU204" });
  assert.equal(made.ok, true, JSON.stringify(made));
  const bearing = made.bearing as Record<string, unknown>;
  assert.equal(bearing.rolling, "roller");
  assert.equal(bearing.form, "nu");
  assert.equal(bearing.elementLength, 7.5);
  assert.equal(bearing.elementCount, 12);
  assert.equal(bearing.axial, "Floats along the shaft: locate the shaft with a ball bearing or a shoulder.");
  assert.equal(bearing.text, "NU204 · 20 × 47 × 14 · 12 rollers ⌀7.5 × 7.5 · pitch ⌀34 · cage 0.39× shaft · BPFO 4.68× · BPFI 7.32× · derived");
  for (const [nominal, axial] of [["NJ204", "Locates the shaft one way."], ["NUP204", "Locates the shaft both ways."], ["N203", "Floats along the shaft: locate the shaft with a ball bearing or a shoulder."]] as const) {
    const reply = await session.call("solid_new", { primitive: "part", partKind: "bearing", rolling: "roller", nominal });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal((reply.bearing as Record<string, unknown>).axial, axial, nominal);
  }
  const ball = await session.call("solid_new", { primitive: "part", partKind: "bearing", nominal: "608" });
  const ballReply = ball.bearing as Record<string, unknown>;
  assert.equal(ballReply.text, "608 · 8 × 22 × 7 · 7 balls ⌀3.969 · pitch ⌀15 · cage 0.37× shaft · BPFO 2.57× · BPFI 4.43×");
  assert.ok(!("form" in ballReply) && !("axial" in ballReply), "a ball reply has no roller fields");
  const shielded = await session.call("solid_new", { primitive: "part", partKind: "bearing", rolling: "roller", nominal: "NU204", shields: "both" });
  assert.equal(shielded.ok, false);
  assert.match(String(shielded.reason), /Roller bearings have no shields here\./);
}



// R2: the guide's own needle example validates; all forms carry the axial line.
assert.ok(guideText.includes("forms hk (drawn cup), na (inner ring), rna (shaft raceway)"));
assert.ok(guideText.includes('solid_new {primitive:"part", partKind:"bearing", rolling:"needle", nominal:"HK0810"}'));
const needleExample = guideText.match(/solid_new (\{primitive:"part", partKind:"bearing", rolling:"needle", nominal:"HK0810"\})/);
assert.ok(needleExample);
assert.equal(validateTool("solid_new", JSON.parse(needleExample[1]!.replace(/(\w+):/g, '"$1":'))), null);
assert.equal(validateTool("solid_new", {primitive:"part",partKind:"bearing",rolling:"needle",form:"nu"}), "A needle bearing's form is hk, na, or rna.");
assert.equal(validateTool("solid_new", {primitive:"part",partKind:"bearing",rolling:"roller",form:"hk"}), "A roller bearing's form is nu, nj, nup, or n.");
const session = new Session(fakeEngine());
for (const nominal of ["HK0810","RNA4900","NA4900"]) {
  const made=await session.call("solid_new",{primitive:"part",partKind:"bearing",rolling:"needle",nominal});
  assert.equal(made.ok,true,JSON.stringify(made));
  const bearing=made.bearing as Record<string,unknown>;
  assert.equal(bearing.axial,"Floats along the shaft: locate the shaft with a ball bearing or a shoulder.");
  assert.equal(bearing.rolling,"needle");
  assert.ok(String(bearing.text).includes("needles ⌀"));
}

console.log("mcp/bearing.test.ts: all assertions passed");
