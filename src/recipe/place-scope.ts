/**
 * The parts a recipe's `model_place` or `object_place` call names besides the one it places: what it is placed on or
 * aligned to, the part a coupling drives and its click, the far end of a loop, both seats of a spring, and a bearing
 * and the shaft it seats on. A recipe places, joins, couples, closes loops and seats springs and bearings only on
 * parts it made (docs/plan-plugin-recipes.md, section 6), so a plugin cannot add a member to, or stop, the person's own
 * assembly. The app's run (`src/recipe/app-calls.ts`) and MCP's (`mcp/session/recipe.ts`) check the same list. "bed"
 * is the plate, not a part.
 */
export function placementOthers(args: Record<string, unknown>): string[] {
  const field = (value: unknown, key: string): unknown =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
  const named = [
    args.to,
    field(args.align, "to"),
    field(args.couple, "driven"),
    field(args.couple, "click"),
    field(args.loop, "to"),
    field(args.spring, "from"),
    field(args.spring, "to"),
    field(args.bearing, "bearing"),
    field(args.bearing, "inner"),
  ];
  return named.filter((value): value is string => typeof value === "string" && value !== "bed");
}
