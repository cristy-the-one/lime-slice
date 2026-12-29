import fs from "node:fs";
import path from "node:path";
import { partAction } from "./plate-rows";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/** What a part is made of (docs/plan-build-wins.md, W3): the card at the part's row in Prepare, next to Don't print. */

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const shots = process.env.LIME_SHOTS ?? path.join("test-results", "part-material");

/** The cube ("part") and a ledge, the ledge selected. */
async function open(page: Page): Promise<string> {
  fs.mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", (route) => route.fulfill({ json: cube }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
  return (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
}

const row = (page: Page, id: string) => page.locator(`#objectList [data-plate-id='${id}']`);
const button = (page: Page, id: string) => page.locator(`#objectList [data-part-material='${id}']`);
const card = (page: Page) => page.locator("#partMaterialMenu");

async function saved(page: Page): Promise<{ objects: { name: string; material?: unknown }[] }> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await download.path())!, "utf8"));
}

test("a part is made of steel from its row: the row says so, the slice stays current, and Ctrl+Z takes it back", async ({ page }) => {
  await open(page);
  await page.locator("#slice").click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#tabPrepare").click();

  await (await partAction(page, "part", "material")).click();
  await expect(card(page)).toHaveAttribute("aria-label", /^Material of /);
  await expect(button(page, "part")).toHaveAttribute("aria-expanded", "true");
  await expect(card(page).getByRole("menuitemradio")).toHaveText([/^Filament1\.24$/, /^Steel7\.85$/, /^Stainless steel7\.9$/, /^Brass8\.5$/, /^Aluminium2\.7$/, /^Glass2\.5$/, /^Wood0\.7$/, /^Rubber1\.2$/, /^Nothingfor show$/]);
  await expect(card(page).locator('[data-material="filament"]')).toBeFocused();
  await expect(card(page).locator('[data-material="filament"]')).toHaveAttribute("aria-checked", "true");
  await page.screenshot({ path: path.join(shots, "part-material-card.png") });
  // The card is wholly in the window, beside its row.
  const box = (await card(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(1000);

  await card(page).locator('[data-material="steel"]').click();
  await expect(card(page)).toHaveCount(0);
  await expect(row(page, "part").locator(".obj-made-of")).toHaveText("Steel");
  await expect(button(page, "part")).toBeFocused();
  await expect(button(page, "part")).toHaveAttribute("data-tip", /^Material: Steel\./);
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.screenshot({ path: path.join(shots, "part-material-steel.png") });
  expect((await saved(page)).objects.map((obj) => obj.material)).toEqual(["steel", undefined]);

  await page.keyboard.press("Control+z");
  await expect(row(page, "part").locator(".obj-made-of")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(row(page, "part").locator(".obj-made-of")).toHaveText("Steel");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
});

test("the command opens the selected part's card, a density is typed there, and Escape changes nothing", async ({ page }) => {
  const ledge = await open(page);
  const command = page.locator('#paletteList [data-id="part-material"]');
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("steel");
  await command.click();
  await expect(card(page)).toBeVisible();
  await expect(button(page, ledge)).toHaveAttribute("aria-expanded", "true");

  const density = card(page).locator("#partDensity");
  await density.fill("99");
  await density.press("Enter");
  await expect(card(page)).toBeVisible();
  await density.fill("7.2");
  await density.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(row(page, ledge).locator(".obj-made-of")).toHaveText("Density 7.2");

  // The arrows walk the card, and Escape closes it as it was.
  await (await partAction(page, ledge, "material")).click();
  await expect(density).toHaveValue("7.2");
  await density.fill("3");
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(row(page, ledge).locator(".obj-made-of")).toHaveText("Density 7.2");
  await (await partAction(page, ledge, "material")).click();
  await card(page).locator('[data-material="filament"]').focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(row(page, ledge).locator(".obj-made-of")).toHaveText("Steel");
  // A second press on the button closes the card; a press elsewhere does too.
  await (await partAction(page, ledge, "material")).click();
  await expect(card(page)).toBeVisible();
  await (await partAction(page, ledge, "material")).click();
  await expect(card(page)).toHaveCount(0);
  await (await partAction(page, ledge, "material")).click();
  await page.locator("#prepare").click({ position: { x: 20, y: 300 } });
  await expect(card(page)).toHaveCount(0);

  await page.keyboard.press("2");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("steel");
  await expect(command).toHaveAttribute("title", "Material is in Prepare.");
});
