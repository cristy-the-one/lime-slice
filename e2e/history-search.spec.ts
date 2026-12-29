import { expect, test, type Page } from "@playwright/test";
import { quietEngine } from "./kit";

async function openCube(page: Page) {
  await quietEngine(page);
  await page.goto("/");
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "20 mm cube" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
}

test("undo and redo restore a placement edit", async ({ page }) => {
  await openCube(page);
  const scale = page.locator("#partScale");
  await expect(scale).toHaveValue("100");
  await scale.fill("150");
  await expect(scale).toHaveValue("150");
  await page.keyboard.press("Control+z");
  await expect(scale).toHaveValue("100");
  await page.keyboard.press("Control+Shift+Z");
  await expect(scale).toHaveValue("150");
  await page.keyboard.press("Control+z");
  await expect(scale).toHaveValue("100");
  await scale.fill("150");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("Undo");
  await page.keyboard.press("Enter");
  await expect(scale).toHaveValue("100");
});

test("settings search matches a label and a keyword", async ({ page }) => {
  await openCube(page);
  const find = page.getByLabel("Search settings");
  await find.fill("layer height");
  await expect(page.locator("#lh")).toBeVisible();
  await expect(page.locator("#gyroid3d")).toBeHidden();
  await find.fill("lattice");
  await expect(page.locator("#gyroid3d")).toBeVisible();
  await expect(page.locator("#lh")).toBeHidden();
  await find.fill("");
  await expect(page.locator("#lh")).toBeVisible();
});
