import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import { LOOSE_RING, stl, tube } from "../src/take-apart-shapes.ts";

/**
 * Meant to be tight (docs/plan-build-wins.md, W4). A ring pressed on a post crosses it. Said once on the row that
 * complains, the pair is left out: by the collisions, by Can it go together?, after Undo and Redo, and in a project
 * that is saved and opened again. It is taken back in the same list, or on the part.
 */
const shots = process.env.LIME_SHOTS;

async function pressedRing(page: Page): Promise<Record<string, string>> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  const ids: Record<string, string> = {};
  for (const [name, positions] of Object.entries({ ...LOOSE_RING, Ring: tube(2.8, 9, 37, 43) })) {
    await page.locator("#plateAddFile").setInputFiles({ name: `${name}.stl`, mimeType: "model/stl", buffer: Buffer.from(stl(positions)) });
    await expect(page.locator("#objectList .obj")).toHaveCount(Object.keys(ids).length + 1);
    ids[name] = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  }
  await linkInPose(page, ids.Dumbbell!, ids.Stand!);
  await linkInPose(page, ids.Ring!, ids.Stand!);
  await page.locator("#tabPose").click();
  return ids;
}
const collisions = (page: Page) => page.getByRole("group", { name: "Collisions", exact: true });
const together = (page: Page) => page.getByRole("group", { name: "Can it go together?", exact: true });
const review = (page: Page) => page.getByRole("dialog", { name: "Collision review" });
const meant = (page: Page) => review(page).getByRole("group", { name: "Meant to be tight" });
const undo = async (page: Page, key: string) => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(key);
};

test("a pair said to be pressed stops being a collision, and is taken back the same way", async ({ page }) => {
  const ids = await pressedRing(page);
  // Before a check there is no pair to mark, and the command says so.
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("meant to be tight");
  const command = page.locator('#paletteList [data-id="pose-fit"]');
  await expect(command).toHaveAttribute("aria-disabled", "true");
  await expect(command).toContainText("Check the collisions first");
  await page.keyboard.press("Escape");

  await collisions(page).getByRole("button", { name: "Check" }).click();
  await expect(collisions(page).getByRole("status")).toHaveText("1 collision");
  // By its command: the card opens at the pair.
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("meant to be tight");
  await page.keyboard.press("Enter");
  await expect(review(page).locator("strong")).toHaveText("Collisions (1)");
  const pick = review(page).getByRole("combobox");
  await expect(pick).toBeFocused();
  await expect(pick.locator("option:checked")).toHaveText("Meant to be tight");
  if (shots) await page.screenshot({ path: path.join(shots, "pose-fits-1-collision.png") });
  await pick.selectOption("Pressed");

  await expect(collisions(page).getByRole("status")).toHaveText("0 collisions, 1 meant to be tight");
  await expect(review(page).locator("strong"), "the card stays, with what is left").toHaveText("No collisions");
  await expect(page.locator("[data-pose-status]")).toContainText("are pressed together.");
  const row = meant(page).getByRole("button");
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.locator("#pose")).toHaveAttribute("data-collision-pair", new RegExp(`${ids.Ring}`));
  if (shots) await page.screenshot({ path: path.join(shots, "pose-fits-2-said.png") });

  // What it was asked for: nothing is said to cross, and the pair is taken to come apart.
  await together(page).getByRole("button", { name: "Check" }).click();
  await expect(together(page).getByRole("status")).toHaveText("All 3 parts can be fitted, in 2 steps. 1 pair meant to be tight is taken to come apart.");

  // One Undo step, and an answer given with the fit goes with it.
  await undo(page, "Control+z");
  await expect(collisions(page).getByRole("status")).toHaveText("1 collision");
  await expect(together(page).getByRole("status")).toHaveText("Can it go together?");
  await undo(page, "Control+Shift+z");
  await expect(collisions(page).getByRole("status")).toHaveText("0 collisions, 1 meant to be tight");

  // Another kind, and then none: the pair is a collision again.
  if (!(await review(page).isVisible())) await collisions(page).getByRole("button", { name: "Review" }).click();
  await meant(page).getByRole("combobox").selectOption("Glued");
  await expect(meant(page).locator("option:checked")).toHaveText("Glued");
  await meant(page).getByRole("combobox").selectOption("Not tight");
  await expect(collisions(page).getByRole("status")).toHaveText("1 collision");
  await expect(meant(page)).toHaveCount(0);
});

test("a fit is kept in the project, shown on its part, and removed there", async ({ page }) => {
  const ids = await pressedRing(page);
  await collisions(page).getByRole("button", { name: "Check" }).click();
  await collisions(page).getByRole("button", { name: "Review" }).click();
  await review(page).getByRole("combobox").selectOption("Pressed");
  await expect(collisions(page).getByRole("status")).toHaveText("0 collisions, 1 meant to be tight");
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const saved = fs.readFileSync((await download.path())!);
  const { assemblies } = JSON.parse(saved.toString("utf8")) as { assemblies: { fits?: { a: string; b: string; kind: string }[] }[] };
  expect(assemblies[0]!.fits?.map((fit) => [[fit.a, fit.b].sort(), fit.kind])).toEqual([[[ids.Ring, ids.Dumbbell].sort(), "pressed"]]);

  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "pressed.lime", mimeType: "application/json", buffer: saved });
  await page.locator("#tabPose").click();
  await collisions(page).getByRole("button", { name: "Check" }).click();
  await expect(collisions(page).getByRole("status")).toHaveText("0 collisions, 1 meant to be tight");
  // The part names it, whoever looks for it there.
  await page.locator(`#posePanel [data-object='${ids.Ring}']`).click();
  const fits = page.locator("[data-pose-fits]");
  await expect(fits).toContainText("Meant to be tight");
  await expect(fits).toContainText(/Pressed with Dumbbell/);
  if (shots) await page.screenshot({ path: path.join(shots, "pose-fits-3-part.png") });
  await fits.getByRole("button").click();
  await expect(fits).toHaveCount(0);
  await expect(collisions(page).getByRole("status")).toHaveText("1 collision");
});
