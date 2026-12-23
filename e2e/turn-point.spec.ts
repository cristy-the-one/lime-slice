import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree } from "./model-tree-mock";
import { serveSliceJob } from "./serve-job";
import { previewStill, settled } from "./settle";

/**
 * Every 3D view turns around the spot the drag began on (src/turn-point.ts), so a part away from the middle of the view
 * stays on the screen. A drag beside the part turns around the last spot, the wheel zooms at the pointer, and the middle
 * button turns the view where the left one has another job.
 */

type V = [number, number, number];
const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const beltCube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-belt.json"), "utf8"));
const shots = path.resolve("test-results/turn-point");

const view = (page: Page) => page.locator("#view3d");

async function openPreview(page: Page, belt: boolean) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await serveSliceJob(page, belt ? beltCube : cube);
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
  await expect(view(page)).toHaveAttribute("data-preview-token", "");
  // A layer in the middle of the print.
  await page.locator("#rangeHigh").evaluate((el) => {
    const input = el as HTMLInputElement;
    input.value = String(Math.round(Number(input.max) / 2));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await previewStill(page);
}

/** Click a page point and read the spot it chose, in the scene. */
async function spotAt(page: Page, x: number, y: number): Promise<V> {
  await page.mouse.click(x, y);
  const text = (await view(page).getAttribute("data-turn-point")) ?? "";
  expect(text, `a bead under ${x.toFixed(0)}, ${y.toFixed(0)}`).not.toBe("");
  return text.split(",").map(Number) as V;
}
/**
 * How far two looks at one spot may land apart. The infill of a middle layer is open: from another side the bead under
 * the same pixel can be one of the few layers below. A turn about the middle of the view lands 20 mm away and more.
 */
const OPEN_INFILL_MM = 2.5;
const apart = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How far the middle of the mark is from a page point, in pixels. */
async function offMark(page: Page, at: [number, number]): Promise<number> {
  const seen = (await page.locator("#pane3d .turn-mark").boundingBox())!;
  return Math.hypot(seen.x + seen.width / 2 - at[0], seen.y + seen.height / 2 - at[1]);
}

async function drag(page: Page, from: [number, number], by: [number, number], button: "left" | "middle" = "left") {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down({ button });
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 12 });
}

for (const belt of [false, true]) {
  test(`Preview turns around the spot of the layer the drag began on (${belt ? "belt" : "plate"})`, async ({ page }) => {
    fs.mkdirSync(shots, { recursive: true });
    const name = belt ? "belt" : "plate";
    await openPreview(page, belt);
    const box = (await view(page).boundingBox())!;
    // The framed print stands in the middle of the view: take a spot to its side.
    const at: [number, number] = [box.x + box.width / 2 + 14, box.y + box.height / 2 - 2];
    const chosen = await spotAt(page, ...at);
    const mark = page.locator("#pane3d .turn-mark");
    await expect(mark, "a click shows where the spot is").toHaveClass(/is-on/);

    // The wheel zooms at the pointer: what was under it still is.
    await page.mouse.move(...at);
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -200);
    await previewStill(page);
    const near = await spotAt(page, ...at);
    expect(apart(near, chosen), "the wheel zooms at the pointer").toBeLessThan(OPEN_INFILL_MM);
    await page.screenshot({ path: path.join(shots, `${name}-before.png`) });

    // To the side and over the top, so the layer stays in sight.
    await drag(page, at, [260, 60]);
    await previewStill(page);
    // The mark is drawn where the camera sees the spot, so this is the spot's own place once the turn has come to rest.
    expect(await offMark(page, at), "the mark, on the spot, is still under the pointer's first place").toBeLessThan(1.5);
    await expect(mark).toHaveClass(/is-on/);
    await page.screenshot({ path: path.join(shots, `${name}-turning.png`) });
    await page.mouse.up();
    await previewStill(page);
    await page.screenshot({ path: path.join(shots, `${name}-after.png`) });
    const turned = await spotAt(page, ...at);
    expect(apart(turned, near), "the layer's bead kept its place on the screen").toBeLessThan(OPEN_INFILL_MM);
    await expect(mark, "the mark fades once the view is let go").not.toHaveClass(/is-on/);

    // Beside the part, the view still turns around the last spot. Zoomed out, so there is room beside it.
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 200);
    await previewStill(page);
    const small = await spotAt(page, ...at);
    await drag(page, [box.x + 40, box.y + box.height - 60], [150, 20]);
    await previewStill(page);
    expect(await view(page).getAttribute("data-turn-point"), "a drag beside the part keeps the spot").toBe(small.map((v) => v.toFixed(3)).join(","));
    expect(await offMark(page, at), "and turns around it").toBeLessThan(1.5);
    await page.mouse.up();
  });
}

function boxSolid([sx, sy, sz]: V) {
  const c = (x: number, y: number, z: number): V => [x * sx, y * sy, z * sz];
  const quads: V[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const positions: number[] = [];
  const triangles: number[] = [];
  quads.forEach((q, face) => {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const i of tri) positions.push(...q[i]!);
      triangles.push(face);
    }
  });
  return { volumeMm3: sx * sy * sz, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges: [] };
}

test("in Model the middle button turns the view around a face the left button would push", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  const solid = boxSolid([40, 30, 20]);
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: solid.positions } }));
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  await mockModelTree(page, { open: () => solid });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "box.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  const canvas = page.locator("#model");
  await settled(page, { frames: 20 });
  const box = (await canvas.boundingBox())!;
  const camera = async () => ((await canvas.getAttribute("data-camera")) ?? "").split(";").map((p) => p.split(",").map(Number) as V) as [V, V];
  const at: [number, number] = [box.x + box.width / 2 + 60, box.y + box.height / 2 + 10];

  const [eye] = await camera();
  asked.length = 0;
  await drag(page, at, [220, 40], "middle");
  await expect(page.locator("#modelBody .turn-mark")).toHaveClass(/is-on/);
  await page.mouse.up({ button: "middle" });
  await settled(page, { frames: 20 });
  const [turnedEye] = await camera();
  const spot = ((await canvas.getAttribute("data-turn-point")) ?? "").split(",").map(Number) as V;
  expect(spot).toHaveLength(3);
  expect(apart(eye, turnedEye), "the camera moved").toBeGreaterThan(10);
  expect(Math.abs(apart(eye, spot) - apart(turnedEye, spot)), "around the face, at the same distance").toBeLessThan(0.3);
  expect(asked.filter((url) => url.startsWith("/api/")), "and pushed nothing").toEqual([]);
});

test("in Prepare a drag on the part turns the view around that spot", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  const canvas = page.locator("#prepare");
  await settled(page, { frames: 20 });
  const box = (await canvas.boundingBox())!;
  const eyeNow = async () => ((await canvas.getAttribute("data-cam")) ?? "").split(" ").map(Number) as V;
  const eye = await eyeNow();
  const at: [number, number] = [box.x + box.width / 2 + 40, box.y + box.height / 2 + 30];
  await drag(page, at, [-180, 30], "middle");
  await page.mouse.up({ button: "middle" });
  await settled(page, { frames: 20 });
  const spot = ((await canvas.getAttribute("data-turn-point")) ?? "").split(",").map(Number) as V;
  expect(spot, "the drag began on the cube").toHaveLength(3);
  const turned = await eyeNow();
  expect(apart(eye, turned), "the camera moved").toBeGreaterThan(10);
  expect(Math.abs(apart(eye, spot) - apart(turned, spot)), "around the spot").toBeLessThan(0.3);
});
