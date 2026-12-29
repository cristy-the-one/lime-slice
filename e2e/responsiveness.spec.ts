import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { decodePaths } from "../src/preview-wire";
import { autoSliceOff } from "./auto-slice";
import { previewStill, settled } from "./settle";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));

async function mockEngine(page: Page, delayMs: () => number) {
  const slices: unknown[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", async (route) => {
    slices.push(route.request().postDataJSON());
    const delay = delayMs();
    // Kept: the mock's configurable delay simulates a slow engine; it is test data, not a wait.
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await route.fulfill({ json: cube }).catch(() => {});
  });
  return slices;
}

async function openCube(page: Page) {
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "20 mm cube" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
}

test("a setting changed during a slice leaves the finished result stale", async ({ page }) => {
  await mockEngine(page, () => 1500);
  await openCube(page);
  await page.locator("#slice").click();
  await expect(page.locator("[data-state=slicing]")).toBeVisible();
  await page.locator("#lh").fill("0.28");
  await expect(page.locator("#estimate")).toContainText("g", { timeout: 10_000 });
  await expect(page.locator("#slice")).toHaveText("Re-slice");
  await expect(page.locator("#slice")).toHaveAttribute("data-slice-action", "changed");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "first");
});

test("the parked G-code body is fetched once, when the G-code tab first needs it", async ({ page }) => {
  const layer = cube.layers.at(-1);
  const body = [`;LAYER:${layer.index} Z:${layer.z}`, ";TYPE:OUTER", ...decodePaths(layer.paths, layer.z)[0].pts.map((p) => `G1 X${p[0]} Y${p[1]} E0.1 F1800`)].join("\n");
  const fetches: string[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", (route) => route.fulfill({ json: { ...cube, gcode: "", gcodeToken: "t1" } }));
  await page.route("**/api/gcode/*", (route) => {
    fetches.push(route.request().url());
    return route.fulfill({ body });
  });
  await openCube(page);
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  // Kept: proves an absence (Preview must not fetch the parked G-code), so the fetch gets time to show up.
  await page.waitForTimeout(300);
  expect(fetches).toEqual([]);
  await page.getByRole("tab", { name: "G-code", exact: true }).click();
  await expect(page.locator("#gcodePane .gcode-text")).toHaveText(body);
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("tab", { name: "G-code", exact: true }).click();
  await expect(page.locator("#gcodePane .gcode-text")).toHaveText(body);
  expect(fetches).toHaveLength(1);
  expect(fetches[0]).toMatch(/\/api\/gcode\/t1$/);
});

test("legend and Color by recolor the 3D preview without rebuilding it", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __layerPosts: number };
    w.__layerPosts = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...args: Parameters<Worker["postMessage"]>) {
      if ((args[0] as { layers?: unknown })?.layers) w.__layerPosts += 1;
      return post.apply(this, args);
    } as Worker["postMessage"];
  });
  await mockEngine(page, () => 0);
  await openCube(page);
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.locator("#rangeHigh").evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = input.max;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const canvas = page.locator("#view3d");
  // The slice's geometry is on screen once the preview stamps its token ("" for a reply without one).
  await expect(canvas).toHaveAttribute("data-preview-token", "");
  await previewStill(page);
  const feature = await canvas.screenshot();
  await page.locator('#toolRail [data-fly="flyFeatures"]').click();
  await page.locator("#legend label", { hasText: "Outer wall" }).locator("input").uncheck();
  await page.keyboard.press("Escape");
  await previewStill(page);
  const noOuter = await canvas.screenshot();
  await page.locator('#toolRail [data-fly="flyColor"]').click();
  await page.locator("#colorBy").selectOption("speed");
  await page.keyboard.press("Escape");
  await previewStill(page);
  const speed = await canvas.screenshot();
  await page.locator('#toolRail [data-fly="flyFeatures"]').click();
  await page.locator("#legend label", { hasText: "Outer wall" }).locator("input").check();
  await page.locator('#toolRail [data-fly="flyColor"]').click();
  await page.locator("#colorBy").selectOption("feature");
  await page.keyboard.press("Escape");
  await previewStill(page);
  const back = await canvas.screenshot();
  expect(noOuter.equals(feature)).toBe(false);
  expect(speed.equals(noOuter)).toBe(false);
  expect(back.equals(feature)).toBe(true);
  const mainThreadLayerPosts = await page.evaluate(() => (window as unknown as { __layerPosts: number }).__layerPosts);
  expect(mainThreadLayerPosts).toBe(0);
});

test("the 3D view draws only while something changes", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __draws: number };
    w.__draws = 0;
    const draw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (this: WebGL2RenderingContext, ...args: Parameters<typeof draw>) {
      w.__draws += 1;
      return draw.apply(this, args);
    };
  });
  const draws = () => page.evaluate(() => (window as unknown as { __draws: number }).__draws);
  await mockEngine(page, () => 0);
  await openCube(page);
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  const canvas = page.locator("#view3d");
  const drawsIn = async (ms: number) => {
    const start = await draws();
    // Kept: a measurement window; the draws counted over it are the result.
    await page.waitForTimeout(ms);
    return (await draws()) - start;
  };
  // The slice's geometry is on screen once the preview stamps its token, and the first fit has stopped drawing.
  await expect(canvas).toHaveAttribute("data-preview-token", "");
  await expect.poll(() => drawsIn(500), { timeout: 30_000, message: "the first fit stops drawing" }).toBe(0);
  const idle = await draws();
  // Kept: proves an absence (an idle view draws nothing for a full second).
  await page.waitForTimeout(1000);
  expect(await draws()).toBe(idle);

  const before = await canvas.screenshot();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 30, { steps: 8 });
  await page.mouse.up();
  expect(await draws()).toBeGreaterThan(idle);
  expect((await canvas.screenshot()).equals(before)).toBe(false);
  // Damping settles in frames (about 115), and a software-GL CI runner draws about 10 a second.
  await expect.poll(() => drawsIn(500), { timeout: 30_000, message: "damping settles and drawing stops" }).toBe(0);
});

test("playback readout does not resize the print slider", async ({ page }) => {
  await mockEngine(page, () => 0);
  await openCube(page);
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  const move = page.locator("#move");
  await expect(move).toBeVisible();
  await expect(move).toBeEnabled();
  const max = Number(await move.getAttribute("max"));
  expect(max).toBeGreaterThan(4);
  const box = async () => (await move.boundingBox())!;
  const first = await box();
  const texts = new Set<string>();
  for (const t of [0, 0.15, 0.35, 0.55, 0.75, 1]) {
    await move.evaluate((el, value) => {
      const input = el as HTMLInputElement;
      input.value = String(value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, Math.round(max * t));
    texts.add((await page.locator("#playReadout").textContent()) ?? "");
    const now = await box();
    expect(Math.abs(now.x - first.x)).toBeLessThan(1);
    expect(Math.abs(now.width - first.width)).toBeLessThan(1);
    expect(Math.abs(now.y - first.y)).toBeLessThan(1);
  }
  expect(texts.size).toBeGreaterThan(1);
  const play = page.locator("#play");
  await expect(play).toHaveText("Play");
  await expect(page.locator("#stop")).toHaveCount(0);
  const playBefore = (await play.boundingBox())!;
  const hitX = playBefore.x + playBefore.width / 2;
  const hitY = playBefore.y + playBefore.height / 2;
  await page.mouse.click(hitX, hitY);
  await expect(play).toHaveText("Pause");
  await expect(play).toBeEnabled();
  const playing = await box();
  const playAfter = (await play.boundingBox())!;
  expect(Math.abs(playing.x - first.x)).toBeLessThan(1);
  expect(Math.abs(playing.y - first.y)).toBeLessThan(1);
  expect(Math.abs(playing.width - first.width)).toBeLessThan(1);
  expect(Math.abs(playAfter.x - playBefore.x)).toBeLessThan(1);
  expect(Math.abs(playAfter.width - playBefore.width)).toBeLessThan(1);
  await page.mouse.click(hitX, hitY);
  await expect(play).toHaveText("Play");
  await page.mouse.click(hitX, hitY);
  await expect(play).toHaveText("Pause");
  // Kept: proves playback holds (no flip back to Play, no slider shift) while it runs for a while.
  await page.waitForTimeout(240);
  await expect(play).toHaveText("Pause");
  const later = await box();
  expect(Math.abs(later.x - first.x)).toBeLessThan(1);
  expect(Math.abs(later.width - first.width)).toBeLessThan(1);
  await page.mouse.click(hitX, hitY);
  await expect(play).toHaveText("Play");
  await expect(play).toBeEnabled();
  const stopped = await box();
  expect(Math.abs(stopped.x - first.x)).toBeLessThan(1);
  expect(Math.abs(stopped.width - first.width)).toBeLessThan(1);
});

test("layer scrub does not resize the spark or the layer track", async ({ page }) => {
  await mockEngine(page, () => 0);
  await openCube(page);
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  const spark = page.locator("#spark");
  const track = page.locator("#vslider .track");
  const spark0 = (await spark.boundingBox())!;
  const track0 = (await track.boundingBox())!;
  const label0 = await page.locator("#scrub").getAttribute("data-tip");
  expect(label0, "the chart's tip names the two colors").toMatch(/slow[\s\S]*too fast/);
  expect(label0, "the layer's time lives in the slider readout").not.toMatch(/\d s/);
  const z0 = await page.locator("#readHigh").innerText();
  await page.locator("#rangeHigh").evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = input.min;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#readHigh")).not.toHaveText(z0);
  const spark1 = (await spark.boundingBox())!;
  const track1 = (await track.boundingBox())!;
  expect(await page.locator("#scrub").getAttribute("data-tip"), "a scrub leaves the chart's tip alone").toBe(label0);
  await expect(page.locator("#readLow"), "the layer's time is in the slider readout").toHaveText(/^\d+(\.\d)? s$|^\d+ min \d+ s$/);
  expect(Math.abs(spark1.x - spark0.x)).toBeLessThan(1);
  expect(Math.abs(spark1.width - spark0.width)).toBeLessThan(1);
  expect(Math.abs(track1.x - track0.x)).toBeLessThan(1);
  expect(Math.abs(track1.width - track0.width)).toBeLessThan(1);
});

test("starting a slice keeps Cancel off the Slice hitbox and the action row still", async ({ page }) => {
  await mockEngine(page, () => 4000);
  await openCube(page);
  const slice = page.locator("#slice");
  const cancel = page.locator("#cancel");
  const exportBtn = page.locator("#export");
  await expect(slice).toHaveText("Slice");
  await expect(slice).toBeEnabled();
  await expect(cancel).toBeHidden();
  const force = page.locator("#force");
  await expect(force).toBeHidden();
  const before = (await slice.boundingBox())!;
  const exportBefore = (await exportBtn.boundingBox())!;
  const topBefore = (await page.locator(".top").boundingBox())!;
  const stageBefore = (await page.locator(".workspace").boundingBox())!;
  const x = before.x + before.width / 2;
  const y = before.y + before.height / 2;
  await page.mouse.click(x, y);
  await expect(slice).toHaveText("Slicing…");
  await expect(slice).toBeDisabled();
  await expect(cancel).toBeVisible();
  await expect(page.locator("[data-state=slicing]")).toBeVisible();
  const after = (await slice.boundingBox())!;
  const cancelAfter = (await cancel.boundingBox())!;
  const exportAfter = (await exportBtn.boundingBox())!;
  const topAfter = (await page.locator(".top").boundingBox())!;
  const stageAfter = (await page.locator(".workspace").boundingBox())!;
  expect(Math.abs(after.x - before.x)).toBeLessThan(1);
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);
  expect(Math.abs(after.width - before.width)).toBeLessThan(1);
  expect(Math.abs(exportAfter.x - exportBefore.x)).toBeLessThan(1);
  expect(Math.abs(topAfter.y - topBefore.y)).toBeLessThan(1);
  expect(Math.abs(topAfter.height - topBefore.height)).toBeLessThan(1);
  expect(Math.abs(stageAfter.y - stageBefore.y)).toBeLessThan(1);
  expect(x).toBeGreaterThanOrEqual(after.x);
  expect(x).toBeLessThan(after.x + after.width);
  expect(x < cancelAfter.x || x >= cancelAfter.x + cancelAfter.width).toBe(true);
  await page.mouse.click(x, y);
  await expect(cancel).toBeVisible();
  await expect(page.locator("[data-state=slicing]")).toBeVisible();
  await expect(page.locator("#timing")).toHaveText(/^Slicing… \d+\.\d s$/);
  const timing = await page.locator("#timing").textContent();
  await expect(page.locator("#timing")).not.toHaveText(timing!);
  const ticked = (await slice.boundingBox())!;
  const cancelTicked = (await cancel.boundingBox())!;
  expect(Math.abs(ticked.x - before.x)).toBeLessThan(1);
  expect(Math.abs(cancelTicked.x - cancelAfter.x)).toBeLessThan(1);
  expect(Math.abs(((await page.locator(".workspace").boundingBox())!).y - stageBefore.y)).toBeLessThan(1);
});

test("a running slice shows elapsed time and Cancel aborts the request", async ({ page }) => {
  await mockEngine(page, () => 4000);
  await openCube(page);
  const failed: string[] = [];
  page.on("requestfailed", (req) => failed.push(req.url()));
  const railBefore = (await page.locator("#sliceRail").boundingBox())!;
  const stageBefore = (await page.locator(".workspace").boundingBox())!;
  await page.locator("#slice").click();
  await expect(page.locator("[data-state=slicing]")).toHaveClass(/indeterminate/);
  await expect(page.locator("#timing")).toHaveText(/^Slicing… \d+\.\d s$/);
  const first = await page.locator("#timing").textContent();
  await expect(page.locator("#timing")).not.toHaveText(first!);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#cancel")).toBeHidden();
  await expect(page.locator("#toasts .toast")).toHaveCount(0);
  await expect(page.locator("#timing")).toHaveText("");
  const railAfter = (await page.locator("#sliceRail").boundingBox())!;
  const stageAfter = (await page.locator(".workspace").boundingBox())!;
  expect(Math.abs(railAfter.height - railBefore.height)).toBeLessThan(1);
  expect(Math.abs(stageAfter.y - stageBefore.y)).toBeLessThan(1);
  await expect.poll(() => failed.filter((url) => url.includes("/api/slice")).length).toBe(1);
});

test("a collapsed settings group stays collapsed when the panel re-renders", async ({ page }) => {
  await mockEngine(page, () => 0);
  await openCube(page);
  const walls = page.locator('details[data-group="walls"]');
  await walls.locator("summary").click();
  await expect(walls).not.toHaveAttribute("open");
  await page.locator("#adaptive").check();
  await expect(page.locator("#amin")).toBeVisible();
  await expect(walls).not.toHaveAttribute("open");
  await expect(page.locator('details[data-group="quality"]')).toHaveAttribute("open");
});

test("auto-slice runs after a structural toggle", async ({ page }) => {
  const slices = await mockEngine(page, () => 0);
  await openCube(page);
  await page.locator("#slice").click();
  await expect.poll(() => slices.length).toBe(1);
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#autoslice").check();
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await page.locator("#adaptive").check();
  await page.locator("#tabPreview").click();
  await expect.poll(() => slices.length).toBe(2);
  expect((slices[1] as { adaptive: boolean }).adaptive).toBe(true);
});

test("auto-slice picks up an edit made while a slice was running", async ({ page }) => {
  let calls = 0;
  const slices = await mockEngine(page, () => (calls++ === 0 ? 1200 : 0));
  await openCube(page);
  await page.locator("#slice").click();
  await expect.poll(() => slices.length).toBe(1);
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#autoslice").check();
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  // Arc fit is locked off on the default Klipper printer, so the edit is Travel and seam.
  await page.locator("#travelopt").uncheck();
  await page.locator("#tabPreview").click();
  await expect.poll(() => slices.length, { timeout: 5000 }).toBe(2);
  expect((slices[1] as { travelOpt: boolean }).travelOpt).toBe(false);
  await expect(page.locator("#slice")).toHaveText("Slice");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
});

test("the slice button names a cache hit, a real recompute, and a forced recompute", async ({ page }) => {
  const slices = (await mockEngine(page, () => 0)) as { reslice: boolean; layerHeight: number }[];
  await openCube(page);
  const slice = page.locator("#slice");
  const force = page.locator("#force");
  await expect(slice).toHaveText("Slice");
  await expect(slice).toHaveAttribute("data-tip", "Plan this slice.");
  await expect(force).toBeHidden();
  const sliceBox = (await slice.boundingBox())!;
  await slice.click();
  await expect.poll(() => slices.length).toBe(1);
  await expect(slice).toHaveText("Slice");
  await expect(slice).toHaveAttribute("data-slice-action", "current");
  await expect(slice).toHaveAttribute("data-tip", "Up to date. Force re-slice is in the menu.");
  await expect(page.locator("#export")).toHaveClass(/primary/);
  await expect(page.locator("#timing")).toContainText(" g");
  const shown = (await slice.boundingBox())!;
  expect(Math.abs(shown.width - sliceBox.width)).toBeLessThan(1);
  expect(Math.abs(shown.x - sliceBox.x)).toBeLessThan(1);
  await expect(page.locator("#sliceMore")).not.toHaveClass(/is-off/);
  await page.locator("#sliceMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await expect(force).toBeVisible();
  await expect(force).toHaveAttribute("data-tip", "Plan this slice again instead of showing the saved one.");
  await page.locator("#sliceMore").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await slice.click();
  await expect.poll(() => slices.length).toBe(2);
  expect(slices[1]!.reslice).toBe(false);
  await page.locator("#sliceMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await force.click();
  await expect.poll(() => slices.length).toBe(3);
  expect(slices[2]!.reslice).toBe(true);
  // The request is counted before the reply repaints the panel. Filling during that paint drops the edit.
  await expect(slice).toHaveText("Slice");
  await expect(slice).toHaveAttribute("data-slice-action", "current");
  await page.locator("#lh").fill("0.28");
  await expect(slice).toHaveText("Re-slice");
  await expect(slice).toHaveAttribute("data-slice-action", "changed");
  await expect(slice).toHaveAttribute("data-tip", "Settings changed. Plan this slice again.");
  await expect(page.locator("#stage")).toHaveClass(/stale/);
  await expect(page.locator("#export")).toHaveAttribute("data-tip", "Slice, then save G-code");
  await expect(page.locator("#banner")).toBeEmpty();
  await expect(force).toBeHidden();
  await expect(page.locator("#sliceMore")).toHaveClass(/is-off/);
  const resliceBox = (await slice.boundingBox())!;
  expect(Math.abs(resliceBox.width - sliceBox.width)).toBeLessThan(1);
  expect(Math.abs(resliceBox.x - sliceBox.x)).toBeLessThan(1);
  await slice.click();
  await expect.poll(() => slices.length).toBe(4);
  // With Auto-slice off, returning to a stored recipe offers it on the Slice button.
  await expect(slice).toBeEnabled({ timeout: 20_000 });
  await expect(slice).toHaveText("Slice");
  await page.locator("#lh").fill("0.2");
  await expect(slice).toHaveAttribute("data-slice-action", "cached");
  await slice.click();
  await expect.poll(() => slices.length).toBe(5);
  await expect(slice).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await expect(page.locator("#stage")).not.toHaveClass(/stale/);
  expect(slices.map((s) => [s.layerHeight, s.reslice])).toEqual([
    [0.2, false],
    [0.2, false],
    [0.2, true],
    [0.28, false],
    [0.2, false],
  ]);
});
