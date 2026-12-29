import { expect, type Locator, type Page } from "@playwright/test";

/** What can be done to a part, under its row in Prepare's list or Model's Inspect. Only the selected part shows it. */
const ACTIONS = { check: "data-plate-check", frame: "data-plate-frame", remove: "data-plate-remove", material: "data-part-material" } as const;
type PartAction = keyof typeof ACTIONS;

/** The ids of the parts in the list, top first. */
export const partIds = (page: Page, list = "#objectList") => page.locator(`${list} [data-plate-select]`).evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.plateSelect!));

/** The button of `action` for the part `id`, which is selected first, as a person has to. */
export async function partAction(page: Page, id: string, action: PartAction, list = "#objectList"): Promise<Locator> {
  const row = page.locator(`${list} [data-plate-select="${id}"]`);
  if ((await row.getAttribute("aria-pressed")) !== "true") await row.click();
  const button = page.locator(`${list} [${ACTIONS[action]}="${id}"]`);
  await expect(button).toBeVisible();
  return button;
}

/**
 * E3. Click a plate list button the way a user can reach it: in Prepare the Objects list, and in Model, which hides the
 * settings, Inspect's rows (the right dock, opened from the estimate when shut and shut again after).
 */
export async function plateClick(page: Page, action: "select" | "duplicate" | PartAction, index = 0) {
  const model = (await page.locator("#tabModel").getAttribute("aria-selected")) === "true";
  const list = model ? "#modelInspect" : "#left";
  const opened = model && !(await page.locator("#modelInspect").isVisible());
  if (opened) await page.locator("#timing").click();
  if (action === "duplicate") await page.locator(model ? "#modelInspectDuplicate" : "#plateDuplicate").click();
  else if (action === "select") await page.locator(`${list} [data-plate-select]`).nth(index).click();
  else await (await partAction(page, (await partIds(page, list))[index]!, action, list)).click();
  if (opened && (await page.locator("#modelInspect").isVisible())) await page.locator("#timing").click();
}
