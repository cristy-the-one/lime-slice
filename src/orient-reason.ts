/** Why Orient cannot run. Null when a selected part in Prepare can take a turn. Kept off the scorer so the first chunk does not load it. */
export function orientReasonFor(facts: { stage: string; selected: boolean; inAssembly: boolean }): string | null {
  if (facts.stage !== "prepare") return "Orient is in Prepare.";
  if (!facts.selected) return "Select a part to orient.";
  if (facts.inAssembly) return "Prepare does not turn a part in an assembly.";
  return null;
}
