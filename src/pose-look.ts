/** Which look a part takes in the Pose stage (`docs/plan-pose.md`, section 4). Pure, so a unit test can read it. */

export type PoseLook = "part" | "selected" | "chain";

export interface PoseLooks {
  selectedId: string | null;
  /** The other jointed members a Reach drag would turn (plan D8). */
  chain: ReadonlySet<string>;
}

/** Selection wins over the chain. Collision review only draws outlines. */
export function lookOf(id: string, scene: PoseLooks): PoseLook {
  if (id === scene.selectedId) return "selected";
  if (scene.chain.has(id)) return "chain";
  return "part";
}
