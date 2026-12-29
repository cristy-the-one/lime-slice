import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * I6 (docs/plan-interaction-model.md D3). Calibrate is a Prepare rail button. Off Prepare the palette
 * keeps it, disabled, with the reason. The printer chip is the one printer menu.
 */

const shots = path.join("docs/screenshots/i6-calibrate-printers");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
});

async function openPalette(page: Page, query: string) {
  await page.keyboard.press("Control+K");
  const input = page.locator("#paletteInput");
  await expect(input).toBeVisible();
  await input.fill(query);
}

test("Calibrate is on Prepare's rail, absent from File, and disabled in Model", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await page.locator("#tabPrepare").click();
  const rail = page.locator('#toolRail [data-tool="calibrate"]');
  await expect(rail).toBeVisible();
  await expect(rail).toHaveAttribute("aria-label", "Calibrate");
  await page.screenshot({ path: path.join(shots, "prepare-rail.png") });

  await page.locator("#fileMenu > summary").click();
  await expect(page.locator("#fileMenu")).toHaveAttribute("open", "");
  await expect(page.locator("#fileMenu #calibrateOpen")).toHaveCount(0);
  await expect(page.locator("#fileMenu")).not.toContainText("Calibrate");
  await expect(page.locator("#fileMenu #machineOpen")).toHaveCount(0);
  await expect(page.locator("#fileMenu")).not.toContainText("printer");
  await page.locator("#fileMenu > summary").click();

  await rail.click();
  await expect(page.locator("#calibrate")).toBeVisible();
  await expect(page.locator("#calibrate #pacal")).toBeVisible();
  await expect(page.locator("#calibrate #retractcal")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "calibrate-sheet.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator("#calibrate")).toBeHidden();
  await expect(rail).toBeFocused();

  await page.locator("#tabModel").click();
  await expect(rail).toBeHidden();
  await openPalette(page, "Calibrate");
  const row = page.locator('#paletteList [data-id="calibrate"]');
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toHaveAttribute("title", "Calibrate is in Prepare.");
  await page.screenshot({ path: path.join(shots, "calibrate-disabled-model.png") });
});

test("the printer chip holds the printer, filament and nozzle, and Edit printer opens its details", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const chip = page.locator("#printerChip");
  await chip.locator("> summary").click();
  for (const id of ["machinePrinter", "machineFilament", "machineNozzle", "newPrinter", "machineOpen"]) await expect(chip.locator(`#${id}`), id).toBeVisible();
  await expect(chip.locator("#machineOpen")).toHaveText("Edit printer…");
  await page.screenshot({ path: path.join(shots, "printer-chip.png") });

  await page.keyboard.press("Escape");
  await expect(chip, "Escape closes a top bar menu").not.toHaveAttribute("open", "");
  await expect(chip.locator("> summary")).toBeFocused();

  await chip.locator("> summary").click();
  await chip.locator("#machineOpen").click();
  await expect(chip).not.toHaveAttribute("open", "");
  await expect(page.locator('#left .group[data-group="printer"]')).toHaveAttribute("open");
  await expect(page.locator("#bedx")).toBeVisible();
});
