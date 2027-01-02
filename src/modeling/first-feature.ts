/**
 * `solid_new {feature}`: a part whose first step is said as `model_apply` says it. One reading of it, for the MCP
 * session and for a run in the window, so the same recipe makes the same part in both.
 */
import { primitiveBounds } from "../model-primitive.ts";
import { IDENTITY_POSE } from "../model-space.ts";
import { isFeatureOp, type FeatureOp } from "../model-tree.ts";
import type { Vec3 } from "../pivot.ts";
import { GLOBAL_WORKPLANE } from "../workplane.ts";
import { bakeOp, type BakeContext, type Baked } from "./bake.ts";
import { primitiveFrom } from "./compose.ts";
import { ORIGIN_REFUSAL } from "./placement.ts";

type Body = Record<string, unknown>;

const FEATURE_ROOTS = new Set(["extrude", "revolve", "loft", "sweep", "nurbsSurface", "sheet"]);
export const FIRST_FEATURES = "solid_new's feature is an extrude, a revolve, a loft, a sweep, a gear, a boolean fuse of a primitive, a nurbsSurface or a sheet.";

/** Why these fields cannot start a part, or null. */
export function firstFeatureRefusal(input: Body): { code: "conflicting-arguments" | "bad-argument" | "bad-op"; reason: string } | null {
  if (["primitive", "gear", "coupon", "kind"].some((key) => input[key] !== undefined)) return { code: "conflicting-arguments", reason: "Give a feature or a primitive, gear, part or coupon, not both." };
  if (input.centre !== undefined) return { code: "bad-argument", reason: "solid_new's centre places a primitive; a feature starts in its own frame." };
  const { kind } = input.feature as Body;
  return kind === "gear" || kind === "boolean" || (typeof kind === "string" && FEATURE_ROOTS.has(kind)) ? null : { code: "bad-op", reason: FIRST_FEATURES };
}

/**
 * A first gear or primitive with nothing there yet to join: `solid_new {gear}` or `{primitive}`, standing where the
 * same op would put it on a part. Null for any other feature.
 */
export function firstPrimitive(feature: Body): Body | { reason: string } | null {
  if (feature.kind !== "gear" && feature.kind !== "boolean") return null;
  const { kind, op, label: _label, centre, corner, origin, turn, ...own } = feature;
  if (op !== undefined && op !== "fuse") return { reason: "A part starts with something added. Leave op out, or give fuse." };
  // A gear's origin is its base centre, as `ops::gear` writes it. A primitive's means a different point for each kind.
  if (origin !== undefined && kind !== "gear") return { reason: ORIGIN_REFUSAL };
  let stands: { centre?: Vec3 } = {};
  if (centre !== undefined || corner !== undefined || origin !== undefined) {
    const placed = primitiveFrom({ ...own, ...(kind === "gear" ? { primitive: "gear" } : {}), centre, corner, origin });
    if ("reason" in placed) return placed;
    // solid_new's centre is the middle of the box; an op's is the point the tool turns about.
    const { min, max } = primitiveBounds(placed);
    stands = { centre: [0, 1, 2].map((k) => (min[k]! + max[k]!) / 2) as Vec3 };
  }
  return { ...stands, ...(turn !== undefined ? { turn } : {}), ...(kind === "gear" ? { gear: own } : own) };
}

/** Any other first feature, baked as `model_apply` bakes it, in the part's own frame. */
export function firstOp(feature: Body): (Baked & { op: FeatureOp }) | { reason: string } {
  const none = { reason: "A part that starts from a surface has no faces to pick yet." };
  const ctx = { pose: IDENTITY_POSE, solid: null, plane: GLOBAL_WORKPLANE, expand: () => ({ faces: [], faceBy: () => none }), nodeOf: () => null, hasNode: () => false } as unknown as BakeContext;
  const baked = bakeOp(feature, ctx);
  if ("reason" in baked) return baked;
  return isFeatureOp(baked.op) ? { ...baked, op: baked.op } : { reason: FIRST_FEATURES };
}

/** The label a first feature was given, which its step is found by; else what the step is called without one. */
export function firstLabel(feature: unknown, plain: string): string {
  const label = (feature as { label?: unknown } | undefined)?.label;
  return typeof label === "string" && label.trim() ? label.trim().slice(0, 80) : plain;
}
