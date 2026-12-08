import { expect, test, type Page } from "@playwright/test";
import { acceptSheets } from "./ask-sheet";
import fs from "node:fs";
import path from "node:path";
import { decodePaths, type PathColumns } from "../src/preview-wire";
import { autoSliceOff } from "./auto-slice";
import { previewStill, settled } from "./settle";

function withLayerGcode(src: { gcode?: string; layers: { index: number; z: number; height: number; paths: PathColumns }[] }) {
  const body = structuredClone(src);
  if (typeof body.gcode === "string" && body.gcode.includes(";LAYER:")) return body;
  const lines = ["; preview sync"];
  for (const layer of body.layers) {
    lines.push(`;LAYER:${layer.index} Z:${layer.z.toFixed(3)} H:${layer.height.toFixed(3)}`);
    let e = 0;
    for (const path of decodePaths(layer.paths, layer.z)) {
      lines.push(`;TYPE:${path.kind.toUpperCase()}`);
      const feed = Math.round((path.effectiveSpeed || path.speed || 40) * 60);
      for (const pt of path.pts) {
        if (path.kind !== "travel") e += 0.05;
        const xy = `X${pt[0].toFixed(3)} Y${pt[1].toFixed(3)}`;
        lines.push(path.kind === "travel" ? `G1 ${xy} F${feed}` : `G1 ${xy} E${e.toFixed(5)} F${feed}`);
      }
    }
  }
  body.gcode = lines.join("\n");
  return body;
}

const out = path.resolve("artifacts/ui-v3");
fs.mkdirSync(out, { recursive: true });

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const hull = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/hull-speed.json"), "utf8"));

async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(out, name) });
}

test("ui states from real slice fixtures", async ({ page }) => {
  let delay = 0;
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/pareto", (route) =>
    route.fulfill({
      json: [
        { label: "speed", toughness: 0, seconds: 170.7, filamentG: 1.84, score: 0.42 },
        { label: "weight 25%", toughness: 0.25, seconds: 420, filamentG: 2.6, score: 0.7 },
        { label: "weight 50%", toughness: 0.5, seconds: 900, filamentG: 3.4, score: 1.0 },
        { label: "weight 75%", toughness: 0.75, seconds: 1500, filamentG: 4.2, score: 1.2 },
        { label: "toughness", toughness: 1, seconds: 2300, filamentG: 4.73, score: 1.35 },
      ],
    }),
  );
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", async (route) => {
    // Kept: the mock's configurable delay simulates a slow engine; it is test data, not a wait.
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const name = route.request().postDataJSON()?.filename as string;
    const src = name?.includes("hull") ? hull : cube;
    await route.fulfill({ json: withLayerGcode(src) });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await autoSliceOff(page);
  await shot(page, "v3-01-empty.png");

  await page.locator("#fileMenu > summary").click();

  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "20 mm cube" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await expect(page.locator("#prepareBody")).toBeVisible();
  await settled(page);
  await shot(page, "p1-prepare.png");
  await page.locator("#left").screenshot({ path: path.join(out, "p1-profiles.png") });
  await page.keyboard.press("?");
  await expect(page.locator("#help")).toBeVisible();
  await shot(page, "p1-shortcuts.png");
  await page.keyboard.press("Escape");
  await acceptSheets(page);
  const dropped = fs.readFileSync(path.resolve("samples/calibration_cube_20mm.stl")).toString("base64");
  await page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], "dropped-cube.stl");
    const transfer = new DataTransfer();
    transfer.items.add(file);
    document.querySelector(".app")!.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));
  }, dropped);
  await expect(page.locator("#objectList")).toContainText("dropped-cube.stl");
  await shot(page, "p1-drop.png");

  const strategy = page.locator('#left [data-group="strategy"]');
  await page.getByRole("button", { name: /^Speed/ }).click();
  await strategy.screenshot({ path: path.join(out, "v3-03-card-speed.png") });
  await page.getByRole("button", { name: /^Efficiency/ }).click();
  await strategy.screenshot({ path: path.join(out, "v3-04-card-efficiency.png") });
  await page.getByRole("button", { name: /^Toughness/ }).click();
  await strategy.screenshot({ path: path.join(out, "v3-05-card-toughness.png") });
  await page.getByRole("button", { name: /^Speed/ }).click();

  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("2.59 g");
  await expect(page.locator(".chip").first()).toBeVisible();
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await expect(page.locator("#spark")).toBeVisible();
  await page.locator("#move").evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = "4";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#playReadout")).toContainText("mm/s");
  await page.locator(".stage-tools").screenshot({ path: path.join(out, "p2-spark-playback.png") });
  await page.getByRole("tab", { name: "G-code", exact: true }).click();
  await expect(page.locator("#gcodePane .gcode-mark")).toBeVisible();
  await page.locator("#gcodePane").screenshot({ path: path.join(out, "p2-gcode-sync.png") });
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#theme").selectOption("light");
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await settled(page);
  await shot(page, "p2-light-theme.png");
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#theme").selectOption("dark");
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await page.locator("#timing").click();
  await page.getByRole("button", { name: "Compare speed, mixes, toughness" }).click();
  await expect(page.locator(".pareto-dot")).toHaveCount(5);
  await page.locator("#pareto").screenshot({ path: path.join(out, "p1-pareto.png") });
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator(".top").screenshot({ path: path.join(out, "p1-export.png") });
  // 1440 fits one dock beside the stage: closing results brings settings back.
  await page.locator("#timing").click();

  await page.getByRole("button", { name: /^By layer/ }).click();
  await expect(page.locator("#layerBand")).toBeVisible();
  await page.locator("#vslider").screenshot({ path: path.join(out, "v3-06-layer-blend.png") });

  await page.getByRole("button", { name: /^By region/ }).click();
  await page.locator("#at").fill("10");
  await page.locator("#at").dispatchEvent("change");
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await previewStill(page);
  await page.locator("#view3d").screenshot({ path: path.join(out, "v3-07-region-blend-plane.png") });

  await page.getByRole("button", { name: /^Speed/ }).click();
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await acceptSheets(page);
  await page.getByRole("button", { name: "60 mm hull" }).click();
  // Loading a sample sends the app back to Prepare; under load that lands after a fast Preview click.
  await expect(page.locator("#objectList")).toContainText("lime_hull");
  await expect(page.getByRole("tab", { name: "Prepare", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  delay = 2500;
  await page.locator("#slice").click();
  await expect(page.locator("[data-state=slicing]")).toBeVisible();
  await shot(page, "v3-08-slicing-progress.png");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#cancel")).toBeHidden();
  await shot(page, "v3-09-cancelled.png");

  delay = 0;
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("6.59 g");
  const mid = Math.floor(hull.layers.length / 2);
  await page.locator("#rangeHigh").evaluate((el, value) => {
    const input = el as HTMLInputElement;
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, mid);
  await page.locator('#toolRail [data-fly="flyFeatures"]').click();
  await page.locator("#legend label", { hasText: "Travel" }).locator("input").check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "2D", exact: true }).click();
  await settled(page);
  await page.locator("#view").screenshot({ path: path.join(out, "v3-12-preview-2d.png") });
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await previewStill(page);
  await page.locator(".previews").screenshot({ path: path.join(out, "v3-17-split.png") });
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await previewStill(page);
  await page.locator("#view3d").screenshot({ path: path.join(out, "v3-13-preview-3d.png") });

  await page.locator('#toolRail [data-fly="flyFeatures"]').click();
  await page.locator("#legend label", { hasText: "Outer wall" }).locator("input").uncheck();
  await page.locator("#flyFeatures").screenshot({ path: path.join(out, "v3-14-legend-toggles.png") });
  await page.keyboard.press("Escape");

  await page.locator("#timing").click();
  await page.locator("#estimate").scrollIntoViewIfNeeded();
  await page.locator("#estimate").screenshot({ path: path.join(out, "v3-15-estimate-card.png") });
  await page.locator("#timing").click();

  await page.setViewportSize({ width: 960, height: 800 });
  await settled(page);
  await shot(page, "v3-16-narrow-960.png");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.locator("#lh").fill("0.28");
  await page.locator("#lh").dispatchEvent("change");
  await expect(page.locator("#slice")).toHaveAccessibleName("Re-slice");
  await expect(page.getByRole("button", { name: "Export G-code" })).toHaveAttribute("data-slice", "first");
  await shot(page, "v3-10-stale.png");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.unroute("**/api/health");
  await page.route("**/api/health", (route) => route.abort());
  await page.goto("/");
  await autoSliceOff(page);
  await expect(page.locator("#banner")).toContainText("Slicer engine not running");
  await expect(page.locator("#banner")).toContainText("127.0.0.1:43118");
  await shot(page, "v3-11-error-banner.png");
});

test("connection settings and a 390x844 layout", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.locator("#engineLink")).toHaveAttribute("data-state", "ok");
  await page.locator("#gear").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await expect(page.locator("#connection")).toBeVisible();
  await expect(page.locator("#apiBase")).toHaveAttribute("placeholder", "http://127.0.0.1:43118");
  await page.locator(".gear-panel").screenshot({ path: path.join(out, "connection-settings.png") });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator(".app")).toBeVisible();
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return { w: root.scrollWidth - root.clientWidth, h: root.scrollHeight - root.clientHeight };
  });
  expect(overflow.w, "horizontal overflow at 390").toBe(0);
  expect(overflow.h, "vertical overflow at 390").toBe(0);
  await shot(page, "phone-390x844.png");
});
