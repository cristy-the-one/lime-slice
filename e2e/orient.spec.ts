import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { formatDeg } from "../src/mesh-place.ts";
import { autoSliceOff } from "./auto-slice";

const shots = path.resolve("test-results/orient");
fs.mkdirSync(shots, { recursive: true });

async function quiet(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) }));
}

test("the second Orient row turns the part, and undo restores the first", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-open-subgroups", JSON.stringify(["object-pose"]));
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await quiet(page);
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  const rotate = page.locator('#toolRail [data-tool="rotate"]');
  if ((await rotate.getAttribute("aria-pressed")) !== "true") await rotate.click();
  const rows = page.locator("#orientSection [data-orient-row]");
  await expect(rows).toHaveCount(6, { timeout: 15_000 });
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  // "≈" marks the time and the grams as estimates (docs/plan-rotation-gizmo.md, section 7).
  await expect(rows.nth(1)).toContainText(/≈ \d+ s · ≈ \d+\.\d+ g/);

  const angle = async (row: number, axis: "x" | "y" | "z") => formatDeg(Number(await rows.nth(row).getAttribute(`data-rot-${axis}`)));
  const first = { x: await angle(0, "x"), y: await angle(0, "y"), z: await angle(0, "z") };
  const second = { x: await angle(1, "x"), y: await angle(1, "y"), z: await angle(1, "z") };
  await rows.nth(1).click();
  await expect(page.locator("#placeRx")).toHaveValue(second.x);
  await expect(page.locator("#placeRy")).toHaveValue(second.y);
  await expect(page.locator("#placeRz")).toHaveValue(second.z);
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  await rows.nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "orient-dark.png") });
  await page.keyboard.press("Control+z");
  await expect(page.locator("#placeRx")).toHaveValue(first.x);
  await expect(page.locator("#placeRy")).toHaveValue(first.y);
  await expect(page.locator("#placeRz")).toHaveValue(first.z);
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
});
