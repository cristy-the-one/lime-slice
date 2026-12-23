import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { watchGl } from "./gl-frame";
import { serveSliceJob } from "./serve-job";
import { previewStill } from "./settle";

/**
 * As printed: Preview draws every bead of the layers shown, rounded, each in the shade of the ones around it. The
 * ordinary view leaves out the infill the walls hide, and stays exactly as it was.
 */

/**
 * The 20 mm cube with infill through its whole height: the engine's own infill stands only under the top skin, and here
 * every middle layer prints layer 95's paths, which have some.
 */
const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
for (let i = 5; i < 95; i++) cube.layers[i].paths = cube.layers[95].paths;
const shots = path.resolve("test-results/as-printed");
const view = (page: Page) => page.locator("#view3d");
/** The first shaded frame also compiles its shaders, without a graphics card. */
const SHADED_MS = 60_000;

async function openCube(page: Page) {
  await watchGl(page);
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await serveSliceJob(page, cube);
  // A small view: CI draws without a graphics card, where one shaded frame of a large one takes seconds.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await autoSliceOff(page);
  await slicedCube(page);
}

async function slicedCube(page: Page) {
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(view(page)).toHaveAttribute("data-preview-token", "");
  // The cube's edges come from a worker: wait for them, so two pictures of the ordinary view can be compared.
  await expect(view(page)).toHaveAttribute("data-contours", "1");
  // Down to a layer in the middle, close enough to see into the infill.
  await page.locator("#rangeHigh").evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = String(Math.round(Number(input.max) * 0.7));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const box = (await view(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 24; i++) await page.mouse.wheel(0, -200);
  await away(page);
}

/** Nothing under the pointer, no control focused, and the view at rest. */
async function away(page: Page) {
  await page.mouse.move(1275, 715);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await previewStill(page);
}

/** Beads drawn by the last frame. As printed draws them twice: once for where they are, once for their colour. */
async function beads(page: Page, act: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const w = window as unknown as { __gl: { draws: number; instances: number }; __previewPerf: unknown[] };
    w.__gl = { draws: 0, instances: 0 };
    w.__previewPerf = [];
  });
  await act();
  return page.evaluate(() => (window as unknown as { __previewPerf: { instances: number }[] }).__previewPerf.map((row) => row.instances));
}

/**
 * How light the darkest parts of the print are, 0 to 255: the mean brightness of each 12 px square that lies on the
 * green infill or the blue inner walls, and of those the tenth from the dark end in a hundred. A square covers a few
 * beads, so the lines between beads even out and the shade of a whole corner is left.
 */
async function deepLight(page: Page, name: string): Promise<number> {
  const png = await view(page).screenshot({ path: path.join(shots, `${name}.png`) });
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const size = 12;
    const squares: number[] = [];
    for (let y = 0; y + size <= canvas.height; y += size) for (let x = 0; x + size <= canvas.width; x += size) {
      const px = ctx.getImageData(x, y, size, size).data;
      let inside = 0;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i]!, px[i + 1]!, px[i + 2]!];
        sum += Math.max(r, g, b);
        if (Math.max(g, b) > r + 20 && Math.abs(g - b) > 15) inside += 1;
      }
      if (inside > size * size * 0.9) squares.push(sum / (size * size));
    }
    squares.sort((p, q) => p - q);
    return squares.length > 20 ? squares[Math.floor(squares.length / 10)]! : -1;
  }, png.toString("base64"));
}

test("P shows the print as printed: every bead, in the shade of the others, and back to the same picture", async ({ page }) => {
  test.setTimeout(300_000);
  fs.mkdirSync(shots, { recursive: true });
  // The shade's code comes on first use. Held back, the beads stand there without it: what the shade is measured against.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/bead-shade*", async (route) => { await held; await route.continue(); });
  await openCube(page);
  const box = page.locator("#showAsPrinted");
  await expect(box, "off unless chosen").not.toBeChecked();
  await expect(view(page)).not.toHaveAttribute("data-as-printed", /./);
  const plain = await view(page).screenshot({ path: path.join(shots, "plain.png") });

  await page.keyboard.press("p");
  await expect(box).toBeChecked();
  await expect(view(page)).toHaveAttribute("data-as-printed", "beads");
  await away(page);
  const open = await deepLight(page, "beads");
  expect(open, "infill and inner walls in the picture").toBeGreaterThan(0);
  release();
  await expect(view(page)).toHaveAttribute("data-as-printed", "shaded", { timeout: SHADED_MS });
  await away(page);
  const shaded = await deepLight(page, "printed");
  expect(shaded, `deep in the infill the beads take each other's light: ${open.toFixed(1)} without, ${shaded.toFixed(1)} with`).toBeLessThan(open * 0.85);
  // A print has no drawn edges.
  await expect(view(page)).toHaveAttribute("data-contours", "0");
  await expect(page.locator("#showContours")).toBeDisabled();

  await page.keyboard.press("p");
  await expect(box).not.toBeChecked();
  await expect(page.locator("#showContours")).toBeEnabled();
  await expect(view(page)).toHaveAttribute("data-contours", "1");
  await away(page);
  expect((await view(page).screenshot()).equals(plain), "the ordinary view is the same picture as before").toBe(true);
});

test("as printed keeps every bead while the view turns, and the choice is remembered", async ({ page }) => {
  test.setTimeout(300_000);
  await openCube(page);
  const box = (await view(page).boundingBox())!;
  // One shape for every bead in both views, so a draw is a bead: the ordinary view's wide beads are drawn in two parts.
  const redraw = () => page.evaluate(() => {
    (window as unknown as { __previewForceLod: (lod: "face") => void }).__previewForceLod("face");
    return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const [ordinary] = await beads(page, redraw);

  await page.locator('#toolRail [data-fly="flyFeatures"]').click();
  await page.locator("#showAsPrinted").check();
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveAttribute("data-as-printed", "shaded", { timeout: SHADED_MS });
  await away(page);
  const [rest] = await beads(page, redraw);
  const all = rest! / 2;
  // Layers 9 to 62 of the 70 shown: 22 segments of infill each, less the ones that only close a path.
  expect(all, `${ordinary} beads in the ordinary view, ${all} as printed`).toBeGreaterThan(ordinary! + 1000);

  const turning = await beads(page, async () => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(box.x + box.width / 2 + i * 12, box.y + box.height / 2 + i * 4);
    await page.waitForTimeout(400);
    await page.mouse.up();
  });
  expect(turning.length).toBeGreaterThan(0);
  // With its shade a frame draws them twice, and on a slow machine without it once: never fewer.
  expect(Math.min(...turning), "every bead stays while it turns").toBeGreaterThanOrEqual(all);

  await page.reload();
  await expect(page.locator("#showAsPrinted")).toBeChecked();
});
