import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * Face push/pull against the real modeler:
 *   lime-slice serve --port 43218   (with LIME_OCCT_BRIDGE set)
 *   LIME_EDIT_API=http://127.0.0.1:43218 npx playwright test model-push-real
 */
const api = process.env.LIME_EDIT_API;

test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
test.setTimeout(180_000);

// The slicing job's engine has no OCCT bridge: then there is no modeler to push a face with.
test.beforeAll(async ({ request }) => {
  const res = await request.post(`${api}/api/model/tree`, {
    data: { call: "open", key: "push-real-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 },
  });
  const body = (await res.json().catch(() => ({}))) as { volumeMm3?: number };
  test.skip(typeof body.volumeMm3 !== "number", "this engine has no OCCT modeler");
  await request.post(`${api}/api/model/tree`, { data: { call: "close", key: "push-real-probe" } });
});

async function proxy(page: Page) {
  await page.route("http://127.0.0.1:43118/**", async (route) => {
    const url = route.request().url().replace("http://127.0.0.1:43118", api!);
    await route.fulfill({ response: await route.fetch({ url, timeout: 120_000 }) });
  });
}

/** A new solid from the empty Model view. */
async function newSolid(page: Page, kind: string, fields: Record<string, number>) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await proxy(page);
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator(`#modelPrim [data-kind="${kind}"]`).click();
  for (const [id, value] of Object.entries(fields)) await page.locator(`#${id}`).fill(String(value));
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume", { timeout: 60_000 });
  await expect(page.locator("#modelPanel")).toBeHidden();
}

/** The solid's box on screen, X, Y and Z widths to the tenth. */
async function widths(page: Page): Promise<number[]> {
  const box = ((await page.locator("#model").getAttribute("data-solid")) ?? "").split(",").map(Number);
  return [box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!].map((value) => Math.round(value * 10) / 10);
}

function volume(text: string | null): number {
  const match = /Volume ([\d.,]+) mm³/.exec(text ?? "");
  return match ? Number(match[1]!.replace(/,/g, "")) : Number.NaN;
}

test("pushing a cylinder's wall moves it along its radius, and the box shows the diameter it builds", async ({ page }) => {
  await newSolid(page, "cylinder", { modelRadius: 10, modelHeight: 20 });
  const before = volume(await page.locator("#modelReadout").textContent());
  expect(before).toBeCloseTo(Math.PI * 100 * 20, -1);
  const canvas = page.locator("#model");
  const rect = (await canvas.boundingBox())!;
  const screen = (await canvas.getAttribute("data-solid-screen"))!.split(",").map(Number);
  // The middle of the solid on screen, a little low, is on the wall that faces the camera.
  const at = { x: rect.x + screen[0]! + screen[2]! / 2, y: rect.y + screen[1]! + screen[3]! * 0.62 };
  let nudge = 0;
  await expect.poll(async () => {
    nudge = (nudge + 1) % 3;
    await page.mouse.move(at.x + nudge, at.y);
    return canvas.getAttribute("data-handles") ?? "";
  }).toContain("pull:");
  const grip = /pull:(-?\d+),(-?\d+)/.exec((await canvas.getAttribute("data-handles")) ?? "")!;
  const arrow = { x: rect.x + Number(grip[1]) - at.x, y: rect.y + Number(grip[2]) - at.y };
  expect(Math.hypot(arrow.x, arrow.y), "the wall has an arrow to drag").toBeGreaterThan(2);

  await page.mouse.down();
  for (let step = 6; step <= 30; step += 6) await page.mouse.move(at.x + (arrow.x / Math.hypot(arrow.x, arrow.y)) * step, at.y + (arrow.y / Math.hypot(arrow.x, arrow.y)) * step);
  const inputs = page.locator(".interact-hud:not([hidden]) input");
  await expect(inputs).toHaveCount(2);
  await page.keyboard.type("-4");
  await expect(inputs.nth(0)).toHaveValue("-4");
  await expect(inputs.nth(1), "a 4 mm push on r10 leaves ⌀12").toHaveValue("12");
  await page.keyboard.press("Enter");
  await page.mouse.up();
  const width = async () => {
    const box = ((await canvas.getAttribute("data-solid")) ?? "").split(",").map(Number);
    return [box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!].map((value) => Math.round(value * 10) / 10);
  };
  await expect.poll(width, { timeout: 60_000, message: "the kernel built ⌀12, as tall as before" }).toEqual([12, 12, 20]);
});

// The owner's 3.1.0 report: an ellipsoid is one closed face, and every push, pull, and Alt on it was refused with
// "cannot move with its neighbours … hold Alt".
test("the only face of an ellipsoid pulls out all round, and a push past its fold or Alt is refused with why", async ({ page }) => {
  await newSolid(page, "ellipsoid", { modelDx: 86.2, modelDy: 10, modelDz: 24 });
  expect(await widths(page)).toEqual([86.2, 10, 24]);
  const sent: { kind?: string; distance?: number }[] = [];
  page.on("request", (req) => {
    if (!req.url().includes("/api/model/tree")) return;
    const body = JSON.parse(req.postData() ?? "{}") as { op?: { kind?: string; distance?: number; faces?: { distance: number }[] } };
    if (body.op) sent.push({ kind: body.op.kind, distance: body.op.distance ?? body.op.faces?.[0]?.distance });
  });
  const canvas = page.locator("#model");
  const rect = (await canvas.boundingBox())!;
  const screen = (await canvas.getAttribute("data-solid-screen"))!.split(",").map(Number);
  const middle = { x: rect.x + screen[0]! + screen[2]! / 2, y: rect.y + screen[1]! + screen[3]! / 2 };
  await page.mouse.click(middle.x, middle.y);
  await page.locator("#modelToolPull").click();
  const note = page.locator("#modelNote");
  const distance = page.locator("#modelPull");

  // 24.9 mm in on a part 10 mm thick, and far past where its long ends fold (radius 5² / 43.1 = 0.58 mm).
  await distance.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("-24.9");
  await expect(note).toHaveText(
    "Pushed in 24.9 mm, this surface would fold onto itself where it curves tightest. It can go in at most 0.5 mm.",
  );
  expect(sent.filter((op) => op.distance === -24.9), "refused before the kernel is asked").toEqual([]);

  // 2 mm out: the whole surface moves, so every width grows by 4.
  await distance.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("2");
  await page.locator("#modelApply").click();
  await expect.poll(() => widths(page), { timeout: 60_000, message: "the kernel offset the whole surface" }).toEqual([90.2, 14, 28]);
  await expect(page.locator("#modelHistoryTree")).toContainText("Pull face 2 mm");
  await page.keyboard.press("Escape");

  // Alt on the whole part: a prism has no outline to sweep. Nothing is applied, and the sentence says what works.
  const count = sent.length;
  const at = { x: middle.x, y: rect.y + screen[1]! + screen[3]! * 0.3 };
  let nudge = 0;
  await expect.poll(async () => {
    nudge = (nudge + 1) % 3;
    await page.mouse.move(at.x + nudge, at.y);
    return canvas.getAttribute("data-handles") ?? "";
  }).toContain("pull:");
  await page.keyboard.down("Alt");
  await page.mouse.down();
  for (let step = 5; step <= 60; step += 5) await page.mouse.move(at.x, at.y + step);
  await expect(page.locator("#modelReadout")).toHaveText(
    "Alt adds a prism on a face's outline, and this face is the whole part, so it has none. Drag without Alt to grow or shrink the part all round.",
  );
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.waitForTimeout(500);
  expect(sent.slice(count).filter((op) => op.kind === "faceExtrude"), "no prism reaches the kernel").toEqual([]);
  expect(await widths(page)).toEqual([90.2, 14, 28]);
});

/** A face by its outward normal and, among those, by where it lies on screen: the canvas point of its middle. */
async function facesUp(page: Page): Promise<{ x: number; y: number }[]> {
  const canvas = page.locator("#model");
  await expect.poll(() => canvas.getAttribute("data-faces")).toBeTruthy();
  const rect = (await canvas.boundingBox())!;
  return (await canvas.getAttribute("data-faces"))!
    .split(" ")
    .map((item) => item.split(":"))
    .filter(([, , normal]) => Number(normal!.split(",")[2]) > 0.5)
    .map(([, at]) => at!.split(",").map(Number))
    .map(([x, y]) => ({ x: rect.x + x!, y: rect.y + y! }))
    .sort((a, b) => a.y - b.y);
}

/** A 40 × 30 × 20 box with its right half cut down to 10: the upright's top, and a low step beside it. */
async function ell(page: Page) {
  await newSolid(page, "box", { modelDx: 40, modelDy: 30, modelDz: 20 });
  await page.locator("#modelToolBoolean").click();
  await page.locator("#modelCut").click();
  for (const [id, value] of Object.entries({ modelDx: 20, modelDy: 30, modelDz: 10, modelX: 0, modelY: -15, modelZ: 10 })) await page.locator(`#${id}`).fill(String(value));
  await expect(page.locator("#modelApply")).toBeEnabled({ timeout: 30_000 });
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 18000 mm³", { timeout: 60_000 });
}

// docs/plan-direct-edit.md, DE1b: both rows of the table of what used to ask for Alt.
test("a step pulled past the upright beside it adds straight material without Alt, says so before the release, and Tab brings the plain pull back", async ({ page }) => {
  await ell(page);
  // Its middle lies over the far bottom edge, which the hover would take for a fillet: a little nearer the front.
  const middle = (await facesUp(page)).at(-1)!;
  const step = { x: middle.x - 24, y: middle.y + 36 };
  const canvas = page.locator("#model");
  const readout = page.locator("#modelReadout");
  let nudge = 0;
  await expect.poll(async () => {
    nudge = (nudge + 1) % 3;
    await page.mouse.move(step.x + nudge, step.y);
    return canvas.getAttribute("data-handles") ?? "";
  }).toContain("pull:");
  await page.keyboard.down("Shift");
  await page.mouse.down();
  let at = 0;
  await expect.poll(async () => {
    const pull = Number((await canvas.getAttribute("data-pull")) ?? "NaN");
    if (pull !== 15) await page.mouse.move(step.x, step.y - (at += pull < 15 || Number.isNaN(pull) ? 3 : -1));
    return pull;
  }, { intervals: [20], timeout: 30_000 }).toBe(15);
  await expect(readout, "the drag still holds it").toHaveText("Adds 15 mm on this face: its neighbours end below it.", { timeout: 30_000 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(readout).toHaveText("Added 15 mm on this face: its neighbours end below it · Tab to edit · Volume 27000 mm³", { timeout: 60_000 });
  await expect(page.locator("#modelHistoryTree")).toContainText("Extrude face 15 mm");
  expect(await widths(page)).toEqual([40, 30, 25]);

  await page.keyboard.press("Tab");
  await expect(page.locator(".interact-hud input").first()).toBeVisible();
  await page.keyboard.type("4");
  await page.keyboard.press("Enter");
  await expect(readout, "4 mm stays below the upright's top, so the neighbours follow").toHaveText("Pulled 4 mm · Tab to edit · Volume 20400 mm³", { timeout: 60_000 });
  await expect(page.locator("#modelHistoryTree")).toContainText("Pull face 4 mm");
});

test("a push deeper than the part cuts straight through it, in the panel as in the drag, unless nothing would be left", async ({ page }) => {
  await ell(page);
  const step = (await facesUp(page)).at(-1)!;
  await page.mouse.click(step.x, step.y);
  await page.locator("#modelToolPull").click();
  await page.locator("#modelPull").fill("-25");
  await expect(page.locator("#modelNote")).toHaveText("Cuts straight through the part from this face.");
  await expect(page.locator("#modelApply")).toBeEnabled({ timeout: 30_000 });
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Cut straight through the part from this face. Volume 12000 mm³", { timeout: 60_000 });
  expect(await widths(page)).toEqual([20, 30, 20]);

  // What is left is one box: all of it lies behind its top.
  const top = (await facesUp(page))[0]!;
  await page.mouse.click(top.x, top.y);
  if (!(await page.locator("#modelPull").isVisible())) await page.locator("#modelToolPull").click();
  await page.locator("#modelPull").fill("-25");
  await expect(page.locator("#modelNote")).toHaveText("That push goes through the part: it is 20 mm deep there. Push less.");
  await expect(page.locator("#modelApply")).toBeDisabled();
});
