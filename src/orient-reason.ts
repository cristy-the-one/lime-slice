/** Why Orient cannot run. Null when a selected part in Prepare can take a turn, including a member of an assembly: its print pose is its own. Kept off the scorer so the first chunk does not load it. */
export function orientReasonFor(facts: { stage: string; selected: boolean }): string | null {
  if (facts.stage !== "prepare") return "Orient is in Prepare.";
  if (!facts.selected) return "Select a part to orient.";
  return null;
}
