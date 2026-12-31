import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Clip, ROOT, openApp, still } from "./media";

/**
 * Pose: three gears that mesh (made by tools/readme-media/mcp-media.ts) are coupled with one button, then the pinion
 * is turned through a full turn by its Angle field, and the wheel and the idler follow at their tooth ratios.
 */
test("gear train in Pose", async ({ page }) => {
  await openApp(page);
  await page.locator("#projectFile").setInputFiles(join(ROOT, "artifacts/readme-media/gear-train.lime"));
  await expect(page.locator("[data-plate-select]")).toHaveCount(3, { timeout: 60_000 });
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  const rows = panel.locator("[data-object]");
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  await panel.getByText("Pinion", { exact: false }).first().click();
  await expect(panel.getByRole("button", { name: "Couple gears" })).toBeVisible();
  // Closer in on the gears, the pointer off the buttons so no tooltip shows.
  await page.mouse.move(900, 520);
  for (let i = 0; i < 6; i += 1) { await page.mouse.wheel(0, -240); await page.waitForTimeout(80); }
  await page.waitForTimeout(1500);
  await expect(page.locator("#pose")).toHaveAttribute("data-selection-drawn", "true");
  await still(page, "pose-selection.png");
  const clip = new Clip(page, { fps: 10, width: 800, colors: 96, clip: { x: 0, y: 0, width: 1440, height: 1000 } });
  await clip.frame(8);
  await panel.getByRole("button", { name: "Couple gears" }).click();
  await page.mouse.move(900, 520);
  await page.waitForTimeout(1200);
  await clip.frame(12);
  const angle = panel.getByLabel("Angle °");
  for (let a = 6; a <= 360; a += 8) {
    await angle.fill(String(a));
    await angle.press("Tab");
    await page.waitForTimeout(60);
    await clip.frame();
  }
  await clip.frame(6);
  console.log(`clip-gear-train.gif ${clip.save("clip-gear-train.gif")} bytes, ${clip.frames} frames`);
});

test("materials in Pose, and the designer", async ({ page }) => {
  await openApp(page);
  await page.locator("#projectFile").setInputFiles(join(ROOT, "artifacts/readme-media/materials.lime"));
  await expect(page.locator("[data-plate-select]")).toHaveCount(10, { timeout: 60_000 });
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  await panel.getByText("Walnut", { exact: true }).click();
  await panel.locator("[data-pose-material]").click();
  await expect(page.locator("#partMaterialMenu")).toBeVisible();
  await page.mouse.move(900, 900);
  await page.waitForTimeout(1500);
  await still(page, "pose-materials.png");
  await page.locator("#partMaterialMenu").getByRole("button", { name: "Material designer" }).click();
  const designer = page.locator("#materialDesigner");
  await expect(designer).toBeVisible();
  // Two effects over the walnut, a third tried on.
  await designer.locator("#designerEffects").click();
  await designer.locator('[data-offer="Cracks"]').click();
  await page.waitForTimeout(1200);
  await designer.locator('[data-offer="Gold veins"]').hover();
  await page.waitForTimeout(2500);
  await still(page, "material-designer.png");
});

test("Move's handles and guides", async ({ page }) => {
  await openApp(page);
  await page.locator("#projectFile").setInputFiles(join(ROOT, "artifacts/readme-media/materials.lime"));
  await expect(page.locator("[data-plate-select]")).toHaveCount(10, { timeout: 60_000 });
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel"), pose = page.locator("#pose");
  await panel.getByText("Walnut", { exact: true }).click();
  await page.keyboard.press("m");
  for (const [field, value] of [["X", 56], ["Y", 6], ["Z", 9]] as const) {
    await page.locator(`#poseMove${field}`).fill(String(value));
    await page.locator(`#poseMove${field}`).press("Enter");
  }
  await page.mouse.move(900, 520);
  for (let i = 0; i < 5; i += 1) { await page.mouse.wheel(0, -240); await page.waitForTimeout(80); }
  await page.waitForTimeout(1200);
  const at = (await pose.getAttribute("data-move-handles"))!.split(" ").find((row) => row.startsWith("plane-z:"))!.split(":")[1]!.split(",").map(Number);
  await page.mouse.move(at[0]!, at[1]!);
  await page.waitForTimeout(800);
  await still(page, "pose-move.png");
});
