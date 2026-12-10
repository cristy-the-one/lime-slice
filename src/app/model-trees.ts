/** One Model history tree per plate object, by the key the object carries (`PlateObject.modelTree`) and the engine uses. */
import type { ModelTree } from "../model-tree";

/** Told when a tree's current step changes: the tree before and after, under one key. */
export type TreeMoved = (key: string, before: ModelTree, after: ModelTree) => void;

const moved: TreeMoved[] = [];

/** Listens for a tree's current step changing, whoever changed it (an apply, Undo, Redo, a jump, a rebuild). */
export function onTreeMoved(listener: TreeMoved): void {
  moved.push(listener);
}

/** The tree store: a Map that tells `onTreeMoved` listeners when a tree it held moves to another step. */
class Trees extends Map<string, ModelTree> {
  override set(key: string, tree: ModelTree): this {
    const before = this.get(key);
    super.set(key, tree);
    if (before && before.current !== tree.current) for (const listener of moved) listener(key, before, tree);
    return this;
  }
}

export const modelTrees: Map<string, ModelTree> = new Trees();

/** A serve process outlives a page reload, so keys from an earlier page must not come back. */
const page = Math.random().toString(36).slice(2, 8);
let seq = 0;

export function freshTreeKey(objectId: string): string {
  seq += 1;
  return `${objectId}#${page}.${seq}`;
}
