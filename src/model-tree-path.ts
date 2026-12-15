/**
 * The root's id and the walk from the root to a node, apart from `model-tree.ts`. The first chunk reads these (a part's
 * Don't print switch, a plate row's root); `model-tree.ts` itself imports every primitive's labels, bearings and
 * springs included, so it stays with Model's lazy chunks. `model-tree.ts` exports both again.
 */
import type { ModelTree, NodeId } from "./model-tree.ts";

export const ROOT: NodeId = 0;

/** The ids from the root down to `id`. Empty when `id` is not in the tree. */
export function pathTo(tree: ModelTree, id: NodeId): NodeId[] {
  const path: NodeId[] = [];
  for (let at = tree.nodes.get(id); at; at = at.parent === null ? undefined : tree.nodes.get(at.parent)) path.push(at.id);
  return path.reverse();
}
