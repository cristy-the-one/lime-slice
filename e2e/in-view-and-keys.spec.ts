import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { mockModelTree } from "./model-tree-mock";
import { commit, openPose } from "./kit";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";

/**
 * Two complaints of the owner's (2026-12-30): a new or moved object that stands outside the view, and Enter that does
 * nothing after a click. A view says in `data-unseen` which parts are not wholly in it (src/reveal-view.ts).
 */

const solid = (spec: PrimitiveSpec) => {
  const positions = [...primitiveMesh(spec)].map((v, i) => v + spec.origin[i % 3]!);
  return { volumeMm3: 1000, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 0 }], edges: [] };
};

async function openModel(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: (request) => solid(request.primitive as PrimitiveSpec), apply: (_request, parent) => ({ ...parent, volumeMm3: parent.volumeMm3 - 100 }) });
  await openApp(page);
  await page.locator("#tabModel").click();
}
const model = (page: Page) => page.locator("#model");
const objects = (page: Page) => page.locator("#objectList .obj");
const newSolid = (page: Page) => page.locator("#modelToolNew");

test("a second solid is seen whole while it is made and after, and so is the first", async ({ page }) => {
  await openModel(page);
  await newSolid(page).click();
  await page.locator("#modelApply").click();
  await expect(objects(page)).toHaveCount(1);
  // The second stands beside the first, where the view of the first alone ended.
  await newSolid(page).click();
  await expect(page.locator("#modelPanelTitle")).toHaveText("New solid");
  await expect(model(page)).toHaveAttribute("data-unseen", "");
  // It grows out of the view as its numbers are typed.
  const width = page.locator("#modelPanel").getByLabel("Width X"), height = page.locator("#modelPanel").getByLabel("Height Z");
  for (const [field, value] of [[width, "120"], [height, "90"]] as const) {
    await field.fill(value);
    await field.press("Tab");
    await expect(model(page)).toHaveAttribute("data-unseen", "");
  }
  await page.locator("#modelApply").click();
  await expect(objects(page)).toHaveCount(2);
  await expect(model(page)).toHaveAttribute("data-unseen", "");
  await newSolid(page).click();
  await expect(model(page)).toHaveAttribute("data-unseen", "");
});

/** The cube and the ledge, the ledge selected, in Prepare. */
async function openPlate(page: Page) {
  const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
  await idleEngine(page);
  await page.route("**/api/slice", (route) => route.fulfill({ json: cube }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
}

test("Pose shows a part that was moved out of the view, and leaves the camera alone while it is dragged", async ({ page }) => {
  await openPlate(page);
  await openPose(page);
  const pose = page.locator("#pose");
  await expect(pose).toHaveAttribute("data-unseen", "");
  await page.keyboard.press("m");
  /** The camera's place is written with a frame, so two frames after the parts were drawn it is the new one. */
  const settled = () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  for (const [axis, value] of [["X", 400], ["Y", -300], ["Z", 150]] as const) {
    const before = await pose.getAttribute("data-camera"), posed = (await pose.getAttribute("data-posed"))!;
    const field = page.locator(`#poseMove${axis}`);
    await field.fill(String(value));
    await field.press("Enter");
    await expect(field).toHaveValue(String(value));
    // The view draws after the field: wait for the part to stand somewhere else.
    await expect(pose).not.toHaveAttribute("data-posed", posed);
    await expect(pose, `after ${axis} ${value}`).toHaveAttribute("data-unseen", "");
    if (axis === "X") await expect(pose, "the camera went after it").not.toHaveAttribute("data-camera", before!);
  }
  // A millimetre more moves nothing: it is in the view as it is.
  await settled();
  const still = await pose.getAttribute("data-camera"), posed = (await pose.getAttribute("data-posed"))!;
  await page.locator("#poseMoveZ").fill("149");
  await page.locator("#poseMoveZ").press("Enter");
  await expect(page.locator("#poseMoveZ")).toHaveValue("149");
  await expect(pose).not.toHaveAttribute("data-posed", posed);
  await settled();
  expect(await pose.getAttribute("data-camera")).toBe(still);
});

test("Prepare shows a part placed out of a close view", async ({ page }) => {
  await openPlate(page);
  await page.locator("#tabPrepare").click();
  const prepare = page.locator("#prepare");
  await expect(prepare).toHaveAttribute("data-unseen", "");
  await commit(page, "#placeX", 30);
  await expect(prepare).toHaveAttribute("data-unseen", "");
  await commit(page, "#placeY", 190);
  await expect(prepare).toHaveAttribute("data-unseen", "");
});

test("Enter creates after a click on the tool, on a shape or in the view, and presses a button the keyboard is on", async ({ page }) => {
  await openModel(page);
  await newSolid(page).click();
  await page.keyboard.press("Enter");
  await expect(objects(page), "New solid was clicked, and Enter creates").toHaveCount(1);
  await newSolid(page).click();
  await page.locator('#modelPrim [data-kind="cylinder"]').click();
  await page.keyboard.press("Enter");
  await expect(objects(page), "a shape was clicked").toHaveCount(2);
  await newSolid(page).click();
  await model(page).click({ position: { x: 700, y: 60 } });
  await page.keyboard.press("Enter");
  await expect(objects(page), "the view was clicked").toHaveCount(3);
  // With Tab on a shape, Enter picks the shape.
  await newSolid(page).click();
  await page.locator('#modelPrim [data-kind="cone"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.locator('#modelPrim [data-kind="cone"]')).toHaveAttribute("aria-checked", "true");
  await expect(objects(page), "and creates nothing").toHaveCount(3);
});

test("the letter keys work right after a tick box was clicked", async ({ page }) => {
  await openPlate(page);
  await page.locator("#tabPrepare").click();
  const box = page.locator("#tabPrepare").page().locator("input[type=checkbox]:visible").first();
  await box.click();
  await expect(box).toBeFocused();
  await page.keyboard.press("r");
  await expect(page.locator('#toolRail [data-tool="rotate"]')).toHaveAttribute("aria-pressed", "true");
});

for (const [tool, title] of [["#modelToolHole", "Hole"], ["#modelToolShell", "Shell"], ["#modelToolScale", "Scale"], ["#modelToolSplit", "Split"], ["#modelToolMirror", "Mirror"]] as const) {
  test(`Enter right after a click on ${title} does not close it again`, async ({ page }) => {
    await openModel(page);
    await newSolid(page).click();
    await page.locator("#modelApply").click();
    await expect(objects(page)).toHaveCount(1);
    await page.locator(tool).click();
    await expect(page.locator("#modelPanelTitle")).toContainText(title);
    // Nothing is picked yet, or the tool is ready: either way Enter is Apply's.
    const ready = await page.locator("#modelApply").isEnabled();
    const before = await page.locator("#modelReadout").innerText();
    await page.keyboard.press("Enter");
    if (!ready) await expect(page.locator("#modelPanelTitle"), "still open").toContainText(title);
    else await expect(page.locator("#modelReadout"), "applied").not.toHaveText(before);
  });
}
