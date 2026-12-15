/**
 * Parts people usually buy, not print: springs and reference bearings (`docs/plan-dont-print.md`, D4). A new one starts
 * with "Don't print" on, once, where it is made: in Model, by `solid_new` or `model_build`, by a recipe. No later edit
 * changes the switch. A bearing with `variant: "print"` is made to be printed, and people do print nuts and spacers.
 */
import type { ModelTree } from "./model-tree.ts";
import { pathTo } from "./model-tree-path.ts";

/** The row's line for such a part that is switched off. */
export const BOUGHT_NOT_PRINTED = "Usually bought, so it is not printed.";
/** The row's line for one that prints: from a project saved before the switch (D5), or switched on. */
export const BOUGHT_PRINTED = "Usually bought: set it to Don't print to leave it out of the print.";

/** Whether a new part made from these numbers starts with "Don't print" on. */
export function usuallyBought(solid: { primitive?: unknown; partKind?: unknown; variant?: unknown }): boolean {
  if (solid.primitive !== "part") return false;
  return solid.partKind === "spring" || (solid.partKind === "bearing" && solid.variant !== "print");
}

/** The same for a part as its history stands now: the last root on the way to its shown step. */
export function usuallyBoughtTree(tree: ModelTree | null | undefined): boolean {
  if (!tree) return false;
  let bought = tree.root.kind === "primitive" && usuallyBought(tree.root.solid);
  for (const id of pathTo(tree, tree.current)) {
    const op = tree.nodes.get(id)?.op;
    if (op?.kind === "root") bought = usuallyBought(op);
  }
  return bought;
}
