import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOnState, ORIGIN } from "../playwright.config";
import { settled } from "./settle";

/**
 * Slice at once after each change: a switch the user turns on by hand, for quick feedback while painting and editing
 * supports. Off, auto-slice waits for two quiet seconds in Preview (e2e/stale-preview.spec.ts).
 */
test.use({ storageState: autoSliceOnState(ORIGIN) });

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const mark = (page: Page) => page.locator("#sliceAtOnceMark");

/** Replies to each slice request; `hold()` keeps the next one open until its release runs. */
async function mockEngine(page: Page, coreMs = cube.coreMs as number) {
  const slices: Record<string, unknown>[] = [];
  let gate: Promise<void> | null = null;
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", async (route) => {
    slices.push(route.request().postDataJSON() as Record<string, unknown>);
    const held = gate;
    gate = null;
    if (held) await held;
    // Preview picks in bed coordinates: the reply's box is where the part stands.
    await route.fulfill({ json: { ...cube, coreMs, mesh: { ...cube.mesh, min: [100, 100, 0], max: [120, 120, 20] } } }).catch(() => {});
  });
  const hold = () => {
    let release = () => {};
    gate = new Promise<void>((resolve) => { release = resolve; });
    return () => release();
  };
  return Object.assign(slices, { hold });
}

/** The cube, sliced once, in Preview, and slicing at once turned on by its key. */
async function openAtOnce(page: Page, slices: unknown[]) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect.poll(() => slices.length).toBe(1);
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#tabPreview").click();
  await settled(page);
  await expect(mark(page), "off unless chosen").toBeHidden();
  await page.keyboard.press("Alt+Enter");
  await expect(mark(page)).toBeVisible();
  await expect(page.locator("#sliceAtOnce")).toBeChecked();
}

const turn = (page: Page) => page.evaluate(() => document.querySelector<HTMLButtonElement>("#rotZ")!.click());
// Without a graphics card the page can stand still for seconds while it draws a slice. What is measured here is which
// slices are asked for, not how fast one is drawn.
const current = (page: Page) => expect(page.locator("#export")).toHaveAttribute("data-slice", "current", { timeout: 30_000 });

test("a paint stroke slices as soon as the brush is let go, and not before", async ({ page }) => {
  const slices = await mockEngine(page);
  await openAtOnce(page, slices);
  await page.evaluate(() => {
    const w = window as unknown as { __let: number; __asked: number };
    window.addEventListener("pointerup", () => { w.__let = performance.now(); }, true);
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: [unknown, never]) {
      if ((args[0] as { payload?: unknown })?.payload) w.__asked = performance.now();
      return post.apply(this, args);
    } as typeof post;
  });
  await page.locator('#toolRail [data-tool="paint"]').click();
  await page.locator('#paintBar [data-kind="block"]').click();
  await settled(page);
  const canvas = page.locator("#view3d");
  const box = (await canvas.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 10, at.y + 4, { steps: 4 });
  await expect(canvas).toHaveAttribute("data-paint-disks", /[1-9]/);
  // Kept: proves an absence (a stroke still in the hand slices nothing).
  await page.waitForTimeout(400);
  expect(slices).toHaveLength(1);
  // The page's clock stands still but for half a second, so the wait measured is the app's own, not how long a runner
  // without a graphics card takes to draw the stroke.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await page.mouse.up();
  await page.clock.runFor(500);
  await expect.poll(() => slices.length).toBe(2);
  expect(slices[1]!.supportPaint).toBeTruthy();
  const waited = await page.evaluate(() => { const w = window as unknown as { __let: number; __asked: number }; return w.__asked - w.__let; });
  expect(waited, "well under auto-slice's two seconds").toBeLessThan(1000);
  await page.clock.resume();
  await current(page);
});

test("a newer change starts the running slice over, and a slice the user asked for lands first", async ({ page }) => {
  const slices = await mockEngine(page);
  await openAtOnce(page, slices);
  const first = slices.hold();
  await turn(page);
  await expect.poll(() => slices.length).toBe(2);
  const second = slices.hold();
  await turn(page);
  await expect.poll(() => slices.length, "the second change does not wait for the first slice").toBe(3);
  first();
  await expect(page.locator("#staleChip")).toBeVisible();
  second();
  await current(page);

  const asked = slices.hold();
  await page.locator("#tabModel").click();
  await turn(page);
  await page.keyboard.press("Control+Enter");
  await expect.poll(() => slices.length).toBe(4);
  await page.locator("#tabPreview").click();
  await turn(page);
  // Kept: proves an absence (the slice the user asked for is not dropped for a newer one).
  await page.waitForTimeout(600);
  expect(slices).toHaveLength(4);
  asked();
  // The slice just answered is drawn first, which holds the page up on a runner without a graphics card.
  await expect.poll(() => slices.length, { timeout: 30_000 }).toBe(5);
  await current(page);
});

test("it slices in Prepare too, waits in Model, counts typing as one change, and has no time limit", async ({ page }) => {
  const slices = await mockEngine(page, 45_000);
  await openAtOnce(page, slices);
  await page.locator("#tabPrepare").click();
  await turn(page);
  await expect.poll(() => slices.length, "a slice of 45 s is still repeated").toBe(2);
  await current(page);

  await page.locator("#lh").selectText();
  await page.keyboard.type("0.28", { delay: 60 });
  await expect.poll(() => slices.length).toBe(3);
  await current(page);
  // Kept: proves an absence (the digits before the last sent nothing).
  await page.waitForTimeout(500);
  expect(slices).toHaveLength(3);
  expect(slices[2]).toMatchObject({ layerHeight: 0.28 });

  await page.locator("#tabModel").click();
  await turn(page);
  await page.waitForTimeout(600);
  expect(slices, "Model is left alone").toHaveLength(3);
  await page.locator("#tabPrepare").click();
  await expect.poll(() => slices.length).toBe(4);
});

test("the switch is in the gear, is remembered, and off again waits as before", async ({ page }) => {
  const slices = await mockEngine(page);
  await openAtOnce(page, slices);
  await page.reload();
  await expect(mark(page)).toBeVisible();
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await expect(page.locator("#sliceAtOnce")).toBeChecked();
  await page.locator("#sliceAtOnce").uncheck();
  await expect(mark(page)).toBeHidden();
  await expect(page.locator("#autoslice"), "auto-slice keeps its own choice").toBeChecked();
  await page.reload();
  await expect(mark(page)).toBeHidden();
  await expect(page.locator("#sliceAtOnce")).not.toBeChecked();
});
