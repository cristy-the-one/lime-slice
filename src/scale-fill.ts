/**
 * Scale's percent field, filled in and not applied. The person applies it; that apply is the undo.
 * A settings repaint reads the same number, so the field does not snap back to the part's scale.
 */

let suggested: number | null = null;

/** The percent waiting in the Scale field, or null when the field shows the part's own scale. */
export function suggestedPartPercent(): number | null {
  return suggested;
}

/** Put `percent` in the Scale field. Does not change the part. */
export function fillPartPercent(percent: number): void {
  suggested = percent;
  const input = document.querySelector<HTMLInputElement>("#partScale");
  if (input && document.activeElement !== input) input.value = String(percent);
}

/** The field goes back to the part's scale. Called when the person applies a percent, or the part changes. */
export function clearSuggestedPartPercent(): void {
  suggested = null;
}
