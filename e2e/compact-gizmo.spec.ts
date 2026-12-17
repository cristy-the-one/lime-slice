import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { canvasShare } from "../src/ui/compact/viewport-share.ts";
import { arrowUnitPx } from "../src/gizmo-math.ts";
import { autoSliceOff } from "./auto-slice";

const shots = path.resolve("/opt/cursor/artifacts/compact-gizmo");
fs.mkdirSync(shots, { recursive: true });

async function quiet(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) }));
}

async function loadCube(page: Page) {
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#prepare")).toHaveAttribute("data-cam", /.+/);
  await expect(page.locator("#prepare")).toHaveAttribute("data-gizmo-px", /.+/);
}

async function share(page: Page) {
  const box = await page.evaluate(() => {
    const rect = document.querySelector("#prepare")!.getBoundingClientRect();
    return { width: rect.width, height: rect.height, viewW: window.innerWidth, viewH: window.innerHeight };
  });
  return canvasShare({ width: box.width, height: box.height }, { width: box.viewW, height: box.viewH });
}

/** The arrows' unit for the canvas as it is now: the rings' smallest radius there. */
async function unit(page: Page) {
  const size = await page.locator("#prepare").evaluate((el) => [el.clientWidth, el.clientHeight]);
  return String(Math.round(arrowUnitPx(size[0]!, size[1]!) * 10) / 10);
}

/** The ring hub and the drawn part's middle, in canvas pixels: the widget sits on the part (docs/plan-rotation-gizmo.md). */
async function hubOnPart(page: Page) {
  await expect.poll(async () => {
    const hub = ((await page.locator("#prepare").getAttribute("data-ring-hub")) ?? "").split(",").map(Number);
    const mid = ((await page.locator("#prepare").getAttribute("data-part-mid")) ?? "").split(",").map(Number);
    return hub.length === 2 && mid.length === 2 ? Math.round(Math.hypot(hub[0]! - mid[0]!, hub[1]! - mid[1]!)) : -1;
  }).toBeLessThan(4);
  const width = await page.locator("#prepare").evaluate((el) => el.clientWidth);
  const hubX = Number(((await page.locator("#prepare").getAttribute("data-ring-hub")) ?? "0").split(",")[0]);
  // The frame stays centred: no strip is kept on the left for a parked widget.
  expect(Math.abs(hubX - width / 2)).toBeLessThan(width * 0.12);
}

test.describe("phone prepare", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the widget sits on the part at the arrows' one size, and the frame stays centred", async ({ page }) => {
    await quiet(page);
    await page.goto("/?layout=compact");
    await autoSliceOff(page);
    await expect(page.locator("html")).toHaveClass(/layout-compact/);
    await loadCube(page);
    await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
    await expect.poll(async () => share(page), { timeout: 3_000 }).toBeGreaterThanOrEqual(0.7);
    await expect(page.locator("#prepare")).toHaveAttribute("data-gizmo-px", await unit(page));
    await expect(page.locator("#prepare")).toHaveAttribute("data-gizmo-at", "part");
    await hubOnPart(page);
    await page.screenshot({ path: path.join(shots, "after-phone.png") });
  });
});

test("a desktop prepare draws the arrows at their one size and frames the part in the middle", async ({ page }) => {
  await quiet(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await autoSliceOff(page);
  await loadCube(page);
  await expect(page.locator("#prepare")).toHaveAttribute("data-gizmo-px", "96");
  await expect(page.locator("#prepare")).toHaveAttribute("data-gizmo-at", "part");
  await hubOnPart(page);
  const home = await page.locator("#prepare").getAttribute("data-cam");
  await page.locator("#viewPresets button").nth(0).click();
  await expect.poll(() => page.locator("#prepare").getAttribute("data-cam")).not.toBe(home);
  await page.locator("[data-plate-frame=part]").click();
  await expect.poll(() => page.locator("#prepare").getAttribute("data-cam")).toBe(home);
});
