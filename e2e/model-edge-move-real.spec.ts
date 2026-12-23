import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * DE2b against the real modeler, as model-push-real.spec.ts runs it: an edge dragged past where the part holds settles,
 * and a hole's rim makes a cone. The volumes are worked out from the offset the drag names.
 */
const api = process.env.LIME_EDIT_API;

test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
test.setTimeout(180_000);

test.beforeAll(async ({ request }) => {
  const res = await request.post(`${api}/api/model/tree`, {
    data: { call: "open", key: "edge-move-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 },
  });
  const body = (await res.json().catch(() => ({}))) as { volumeMm3?: number };
  test.skip(typeof body.volumeMm3 !== "number", "this engine has no OCCT modeler");
  await request.post(`${api}/api/model/tree`, { data: { call: "close", key: "edge-move-probe" } });
});

const canvas = (page: Page) => page.locator("#model");
const readout = (page: Page) => page.locator("#modelReadout");

async function newBox(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("http://127.0.0.1:43118/**", async (route) => {
    const url = route.request().url().replace("http://127.0.0.1:43118", api!);
    await route.fulfill({ response: await route.fetch({ url, timeout: 120_000 }) });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  for (const [id, value] of Object.entries({ modelDx: 40, modelDy: 30, modelDz: 20 })) await page.locator(`#${id}`).fill(String(value));
  await page.locator("#modelApply").click();
  await expect(readout(page)).toContainText("Volume 24000 mm³", { timeout: 60_000 });
  await expect(page.locator("#modelPanel")).toBeHidden();
}

/** Walk from `from` by `step` until the pointer is on an edge's own line. */
async function onEdge(page: Page, from: { x: number; y: number }, step: { x: number; y: number }): Promise<{ x: number; y: number }> {
  for (let i = 0; i < 200; i += 1) {
    const at = { x: from.x + step.x * i, y: from.y + step.y * i };
    await page.mouse.move(at.x, at.y);
    if ((await canvas(page).evaluate((el) => (el as HTMLElement).style.cursor)) === "move") return at;
  }
  throw new Error("no edge line on that way");
}

const offsetNow = async (page: Page) => (await canvas(page).getAttribute("data-edge-move"))!.split(",").map(Number) as [number, number, number];

/** The exact volume of the step on screen, from the selection's own facts once History shows it. */
async function volume(page: Page): Promise<number> {
  await page.keyboard.press("Escape");
  await expect(readout(page)).toContainText("Volume");
  return Number(/Volume ([\d.]+) mm³/.exec((await readout(page).textContent()) ?? "")![1]);
}

test("an edge lifted tilts the faces beside it, and one pushed through the floor settles above it", async ({ page }) => {
  await newBox(page);
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number);
  const above = { x: frame.x + left! + width! * 0.75, y: frame.y + top! };
  let at = await onEdge(page, above, { x: 0, y: 3 });
  await page.keyboard.down("Shift");
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(at.x, at.y - i * 6);
  const [x, y, z] = await offsetNow(page);
  expect(x).toBe(0);
  expect(z).toBeGreaterThan(0);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(readout(page)).toHaveText(/^Moved edge [\d.]+ mm · Tab to edit$/, { timeout: 60_000 });
  // The far top edge at y = 30, z = 20 went to 30 + y, 20 + z; the outline seen from the side times the 40 mm length.
  const outline: [number, number][] = [[0, 0], [30, 0], [30 + y, 20 + z], [0, 20]];
  const shoelace = Math.abs(outline.reduce((sum, [a, b], i) => sum + a * outline[(i + 1) % 4]![1] - outline[(i + 1) % 4]![0] * b, 0)) / 2;
  expect(await volume(page)).toBeCloseTo(shoelace * 40, 0);

  await page.locator("#modelUndo").click();
  await expect(readout(page)).toContainText("Volume 24000 mm³");
  at = await onEdge(page, above, { x: 0, y: 3 });
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(at.x, at.y + i * 32);
  await expect(readout(page)).toHaveText(/The part would break there: it settles [\d.]+ mm short\.$/, { timeout: 30_000 });
  await page.mouse.up();
  await expect(readout(page)).toHaveText(/^Moved edge [\d.]+ mm · settled [\d.]+ mm short, where the part still holds · Tab to edit$/, { timeout: 60_000 });
  const settled = await volume(page);
  expect(settled, "about half of the box is left: a wedge").toBeGreaterThan(11_000);
  expect(settled).toBeLessThan(15_000);
});
