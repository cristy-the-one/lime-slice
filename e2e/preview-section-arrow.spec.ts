import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { serveSliceJob } from "./serve-job";
import { autoSliceOff } from "./auto-slice";
import { previewStill } from "./settle";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const beltCube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-belt.json"), "utf8"));
const out = path.resolve("test-results/preview-section-arrow");

const AMBER: [number, number, number] = [0xf5, 0xa5, 0x24];
const HOT: [number, number, number] = [0xff, 0xff, 0xff];

type Gizmo = { foot: [number, number]; head: [number, number]; amber: number; hot: number; hued: number; light: number };

/**
 * The section arrow, which stands on the plane where it passes closest to the part centre: its foot and head (its tip)
 * from the view's test data, in page px, and its pixels on screen around it: amber ones, white ones, and those of
 * amber's hue at any lightness (`hued`, with their mean lightness `light`).
 */
async function gizmo(page: Page, name = ""): Promise<Gizmo> {
  const view = page.locator("#view3d");
  await expect(view).toHaveAttribute("data-section-arrow", /:/);
  const box = (await view.boundingBox())!;
  const [foot, head] = ((await view.getAttribute("data-section-arrow")) ?? "").split(":").map((p) => {
    const [x, y] = p.split(",").map(Number);
    return [x!, y!] as [number, number];
  }) as [[number, number], [number, number]];
  const png = name ? await view.screenshot({ path: path.join(out, `${name}.png`) }) : await view.screenshot();
  const counts = await page.evaluate(async ({ data, amber, hot, foot, head }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const near = (i: number, c: number[], tol: number) =>
      Math.abs(px[i] - c[0]) + Math.abs(px[i + 1] - c[1]) + Math.abs(px[i + 2] - c[2]) < tol;
    // Within a few pixels of the shaft from the foot to the head.
    const dx = head[0] - foot[0], dy = head[1] - foot[1];
    const len = Math.hypot(dx, dy) || 1;
    let an = 0, hn = 0, hued = 0, light = 0;
    const amberHue = (() => {
      const [r, g, b] = amber.map((v: number) => v / 255);
      const max = Math.max(r!, g!, b!), min = Math.min(r!, g!, b!);
      return ((g! - b!) / (max - min)) * 60;
    })();
    for (let y = Math.max(0, Math.floor(Math.min(foot[1], head[1]) - 16)); y < Math.min(canvas.height, Math.max(foot[1], head[1]) + 16); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(foot[0], head[0]) - 16)); x < Math.min(canvas.width, Math.max(foot[0], head[0]) + 16); x++) {
        const t = ((x - foot[0]) * dx + (y - foot[1]) * dy) / (len * len);
        const off = Math.abs((x - foot[0]) * dy - (y - foot[1]) * dx) / len;
        if (t < 0.15 || t > 1.05 || off > 12) continue;
        const i = (y * canvas.width + x) * 4;
        if (near(i, amber, 60)) an++;
        if (near(i, hot, 24)) hn++;
        const r = px[i]! / 255, g = px[i + 1]! / 255, b = px[i + 2]! / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (max === r && max - min > 0.25 && Math.abs(((g - b) / (max - min)) * 60 - amberHue) < 14) {
          hued++;
          light += r + g + b;
        }
      }
    }
    return { amber: an, hot: hn, hued, light: hued ? light / hued : 0 };
  }, { data: png.toString("base64"), amber: AMBER, hot: HOT, foot, head });
  return { foot: [box.x + foot[0], box.y + foot[1]], head: [box.x + head[0], box.y + head[1]], ...counts };
}

async function offsetOf(page: Page) {
  return Number(await page.locator("#sectionOffset").inputValue());
}

async function openSection(page: Page, belt: boolean) {
  const logs: string[] = [];
  page.on("pageerror", (err) => logs.push(`pageerror: ${err.message}`));
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  if (belt) {
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.route("**/api/slice", (route) => route.fulfill({ json: beltCube }));
  } else {
    await serveSliceJob(page, cube);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  if (belt) {
    await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
    await page.locator("#machinePrinter").selectOption("ideaformer-ir3-v2");
    await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  }
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  // The slice's geometry is on screen once the preview stamps its token ("" for a reply without one).
  await expect(page.locator("#view3d")).toHaveAttribute("data-preview-token", "");
  await page.locator('#toolRail [data-tool="section"]').click();
  await expect(page.locator("#sectionOn")).toBeChecked();
  await expect(page.locator("#sectionAxis")).toHaveValue("z");
  await page.mouse.move(1430, 990);
  await previewStill(page);
  return logs;
}

for (const belt of [false, true]) {
  const name = belt ? "ir3" : "flat";
  test(`the clip plane's arrow stands on the plane, lights on hover, and its drag moves the plane (${name})`, async ({ page }) => {
    fs.mkdirSync(out, { recursive: true });
    const logs = await openSection(page, belt);
    const rest = await gizmo(page, `${name}-rest`);
    expect(rest.amber, "the arrow is drawn amber").toBeGreaterThan(80);
    // On a plane through the part centre the arrow springs from the rings' hub (docs/plan-rotation-gizmo.md D1).
    const hub = ((await page.locator("#view3d").getAttribute("data-ring-hub")) ?? "").split(",").map(Number);
    const box = (await page.locator("#view3d").boundingBox())!;
    expect(Math.hypot(box.x + hub[0]! - rest.foot[0], box.y + hub[1]! - rest.foot[1]), "the arrow's foot is on the hub").toBeLessThan(3);
    const along = { x: rest.head[0] - rest.foot[0], y: rest.head[1] - rest.foot[1] };
    const length = Math.hypot(along.x, along.y);
    const ux = along.x / length;
    const uy = along.y / length;
    // Grab it most of the way out, clear of the hub's glyph.
    const grabX = rest.foot[0] + along.x * 0.65;
    const grabY = rest.foot[1] + along.y * 0.65;
    await page.mouse.move(grabX, grabY, { steps: 4 });
    await expect(page.locator("#view3d")).toHaveCSS("cursor", "grab");
    await previewStill(page);
    const hovered = await gizmo(page, `${name}-hover`);
    await page.screenshot({ path: path.join(out, `${name}-page-hover.png`) });
    expect(hovered.amber, "a hovered arrow is no longer its resting amber").toBeLessThan(rest.amber * 0.3);
    // It keeps amber's hue, lighter, and never turns white (docs/plan-rotation-gizmo.md, rule 2).
    expect(hovered.hued, "a hovered arrow keeps amber's hue").toBeGreaterThan(rest.hued * 0.8);
    expect(hovered.light, "a hovered arrow is lighter").toBeGreaterThan(rest.light + 0.1);
    expect(hovered.hot, "a hovered arrow does not turn white").toBeLessThanOrEqual(rest.hot + 10);
    await expect(page.locator("#view3d")).toHaveCSS("cursor", "grab");

    const before = await offsetOf(page);
    const readout = page.locator("#pane3d .ring-readout").last();
    await page.mouse.down();
    await page.mouse.move(grabX - ux * 60, grabY - uy * 60, { steps: 10 });
    // The offset reads at the arrow's head while it moves; there is no corner chip.
    await expect(readout).toBeVisible();
    await expect(readout).toHaveText(/^[+−]\d+\.\d mm$/);
    await page.screenshot({ path: path.join(out, `${name}-page-drag.png`) });
    await page.mouse.up();
    await expect(readout).toBeHidden();
    await expect.poll(() => offsetOf(page), { message: "dragging the arrow back lowers the plane" }).toBeLessThan(before - 1);
    const lowered = await offsetOf(page);

    // The arrow moved with the plane: the next grab is where it stands now.
    await page.mouse.move(1430, 990);
    await previewStill(page);
    const moved = await gizmo(page);
    expect(Math.hypot(moved.foot[0] - rest.foot[0], moved.foot[1] - rest.foot[1]), "the arrow's foot moved with the plane").toBeGreaterThan(5);
    const nextX = moved.foot[0] + (moved.head[0] - moved.foot[0]) * 0.65;
    const nextY = moved.foot[1] + (moved.head[1] - moved.foot[1]) * 0.65;
    await page.mouse.move(nextX, nextY, { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(nextX + ux * 30, nextY + uy * 30, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => offsetOf(page), { message: "dragging the arrow out raises the plane" }).toBeGreaterThan(lowered + 1);
    await page.mouse.move(1430, 990);
    await previewStill(page);
    const after = await gizmo(page, `${name}-after`);
    expect(after.amber).toBeGreaterThan(rest.amber * 0.6);
    await page.screenshot({ path: path.join(out, `${name}-page-after.png`) });
    // Zoomed in, the part grows on screen and the arrow keeps its length: one size, as every move arrow (rule 5).
    const span = (at: Gizmo) => Math.hypot(at.head[0] - at.foot[0], at.head[1] - at.foot[1]);
    // The wheel zooms at the pointer: at the arrow's foot, so it stays by the middle of the view.
    await page.mouse.move(after.foot[0], after.foot[1]);
    for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, -200);
    await page.mouse.move(1430, 990);
    await previewStill(page);
    const zoomed = await gizmo(page, `${name}-zoomed`);
    expect(Math.abs(span(zoomed) - span(after)), `${span(after)} px, then ${span(zoomed)} px zoomed in`).toBeLessThan(3);
    expect(logs).toEqual([]);
  });
}
