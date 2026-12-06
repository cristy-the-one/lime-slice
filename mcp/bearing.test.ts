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

// 2b. R0: validateTool refuses old field names with exact sentences, accepts rolling: "ball", refuses roller/needle.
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
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", rolling: "roller" }),
  "Roller and needle bearings are not built yet.",
);
assert.equal(
  validateTool("solid_new", { primitive: "part", partKind: "bearing", nominal: "608", rolling: "needle" }),
  "Roller and needle bearings are not built yet.",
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

console.log("mcp/bearing.test.ts: all assertions passed");
