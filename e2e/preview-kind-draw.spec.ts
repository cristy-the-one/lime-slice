import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { frameStats, previewFrames, watchGl } from "./gl-frame";
import { serveSliceJob } from "./serve-job";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));

/**
 * Waits until the preview stops drawing on its own: it renders only when something changed, and a gliding (damped)
 * camera asks for a frame every tick until it rests. Done once no frame is drawn for `quiet` animation frames in a row.
 */
async function previewIdle(page: Page, quiet = 10) {
  await page.evaluate(async (quiet) => {
    const w = window as unknown as { __previewPerf: unknown[]; __previewPump: boolean };
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    w.__previewPump = false;
    w.__previewPerf = [];
    const until = performance.now() + 5_000;
    let still = 0;
    while (still < quiet && performance.now() < until) {
      const drawn = w.__previewPerf.length;
      await frame();
      still = w.__previewPerf.length === drawn ? still + 1 : 0;
    }
    w.__previewPerf = [];
  }, quiet);
}

async function openCube(page: Page) {
  await watchGl(page);
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await serveSliceJob(page, cube);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "20 mm cube" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.locator("#slice").click();
  await expect.poll(async () => page.locator("#rangeHigh").evaluate((el: HTMLInputElement) => Number(el.max))).toBeGreaterThan(10);
  await expect(page.locator('#legend input[data-kind="solid"]')).toBeAttached();
  await previewIdle(page);
}

test("Preview can hide model edges independently and isolates features without outlines", async ({ page }) => {
  await openCube(page);
  const canvas = page.locator("#view3d");
  await expect(canvas).toHaveAttribute("data-contours", "1");
  await page.locator('[data-fly="flyFeatures"]').click();
  const edges = page.locator("#showContours");
  await edges.uncheck();
  await expect(canvas).toHaveAttribute("data-contours", "0");
  await edges.check();
  await expect(canvas).toHaveAttribute("data-contours", "1");
  await page.locator('#legend input[data-kind="outer"]').uncheck();
  await expect(canvas).toHaveAttribute("data-contours", "0");
});

test("middle zoom keeps the outer wall visible at a grazing angle", async ({ page }) => {
  await openCube(page);
  await page.evaluate(() => {
    for (const input of document.querySelectorAll<HTMLInputElement>("#legend input[data-kind]")) {
      if (input.checked && input.dataset.kind !== "outer") input.click();
    }
    (window as unknown as { __previewAimBeadPx(px: number): void }).__previewAimBeadPx(3);
  });
  const canvas = page.locator("#view3d");
  const rect = (await canvas.boundingBox())!;
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - rect.height * 0.054, { steps: 8 });
  await page.mouse.up();
  await previewIdle(page);

  async function wallPixels(lod: "box" | "face") {
    await page.evaluate((lod) => {
      (window as unknown as { __previewForceLod(shape: string): void }).__previewForceLod(lod);
    }, lod);
    await previewIdle(page);
    return page.evaluate(async (png) => {
      const img = new Image();
      img.src = "data:image/png;base64," + png;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, c.width, c.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 100 && data[i] > data[i + 1] * 1.35 && data[i] > data[i + 2] * 1.6) count++;
      }
      return count;
    }, (await canvas.screenshot()).toString("base64"));
  }

  const box = await wallPixels("box");
  const face = await wallPixels("face");
  // Both shapes should cover essentially the same wall in this view.
  expect(box).toBeGreaterThan(1000);
  expect(face).toBeGreaterThan(box * 0.9);
});

test("hiding solid infill leaves its instances out of the preview draw", async ({ page }) => {
  await openCube(page);
  const shown = frameStats(await previewFrames(page, 400, true));
  expect(shown.n).toBeGreaterThan(0);
  expect(shown.instances).toBeGreaterThan(0);

  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#legend input[data-kind="solid"]')!;
    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const hidden = frameStats(await previewFrames(page, 400, true));
  expect(hidden.instances).toBeLessThan(shown.instances);
  expect(hidden.draws).toBeGreaterThan(0);

  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#legend input[data-kind="solid"]')!;
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const restored = frameStats(await previewFrames(page, 400, true));
  expect(restored.instances).toBe(shown.instances);

  const view = await page.locator("#view3d").boundingBox();
  if (!view) throw new Error("preview canvas has no box");
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 150);
  await previewIdle(page);
  const lined = frameStats(await previewFrames(page, 400, true));
  expect(lined.instances).toBeGreaterThan(0);
  // Framed beads on this slice sit in the middle band, and the wheel-out lands on lines.
  // Both draw each span once, so the summed instance count matches. Box mode still
  // draws the box and the face; this zoom does not reach it.
  expect(lined.instances).toBe(restored.instances);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -200);
  await previewIdle(page);
  const boxed = frameStats(await previewFrames(page, 400, true));
  expect(boxed.instances).toBe(restored.instances);
});
