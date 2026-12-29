import fs from "node:fs";
import path from "node:path";
import { partAction } from "./plate-rows";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/** "Don't print" (docs/plan-dont-print.md, P1): the switch in each part's row in Prepare, and everything about the bed that follows it. */

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const shots = process.env.LIME_SHOTS ?? path.join("test-results", "dont-print");
const NOTHING = "Every part is set to Don't print.";

type Sent = { objects?: { id: string }[]; printOrder?: string } & Record<string, unknown>;

/** The cube ("part") and `more` ledges, the last one selected. `sent` is every slice request, newest last. */
async function open(page: Page, more = 1): Promise<{ ids: string[]; sent: Sent[] }> {
  fs.mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  const sent: Sent[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: cube });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  const ids = ["part"];
  for (let nth = 1; nth <= more; nth += 1) {
    await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
    await expect(page.locator("#objectList .obj-row")).toHaveCount(nth + 1);
    ids.push((await page.locator("#prepare").getAttribute("data-plate-selected"))!);
  }
  return { ids, sent };
}

const toggle = (page: Page, id: string) => page.locator(`#objectList [data-dont-print='${id}']`);
const row = (page: Page, id: string) => page.locator(`#objectList [data-plate-id='${id}']`);
const current = (page: Page, value: "current" | "first") => expect(page.locator("#export")).toHaveAttribute("data-slice", value);

async function slice(page: Page, sent: Sent[]): Promise<Sent> {
  const before = sent.length;
  await page.locator("#slice").click();
  await expect.poll(() => sent.length).toBe(before + 1);
  await current(page, "current");
  await page.locator("#tabPrepare").click();
  return sent.at(-1)!;
}

/** A request without the fields that name this run. */
const recipe = ({ jobId: _job, previewBase: _base, earlyPreview: _early, reslice: _again, ...rest }: Sent) => rest;

async function saved(page: Page) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await download.path())!, "utf8"));
}

test("a part set to Don't print fades, is not sliced, may move without a new slice, and Ctrl+Z prints it again", async ({ page }) => {
  const { ids: [, ledge], sent } = await open(page);
  await expect(toggle(page, ledge!)).toHaveAttribute("aria-pressed", "false");
  for (const [field, value] of [["#placeX", "150"], ["#placeY", "110"]] as const) {
    await page.locator(field).fill(value);
    await page.locator(field).press("Enter");
  }
  await (await partAction(page, ledge!, "frame")).click();
  await toggle(page, ledge!).click();
  await expect(toggle(page, ledge!)).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, ledge!)).toContainText("Not printed");
  await expect(page.locator("#prepare")).toHaveAttribute("data-not-printed", ledge!);
  await expect(page.locator("#prepare"), "the selection stays").toHaveAttribute("data-plate-selected", ledge!);
  await page.screenshot({ path: path.join(shots, "selected.png") });

  // The part that prints is not the selected one, and is the one sliced.
  const request = await slice(page, sent);
  expect(request.objects?.map((obj) => obj.id)).toEqual(["part"]);

  // Moving it changes nothing that is printed.
  await page.locator("#placeX").fill("145");
  await page.locator("#placeX").press("Enter");
  await current(page, "current");

  await page.locator("[data-plate-select='part']").click();
  await page.screenshot({ path: path.join(shots, "beside.png") });
  await page.locator(`[data-plate-select='${ledge}']`).click();

  const doc = await saved(page);
  expect(doc.objects.map((obj: { dontPrint?: true }) => obj.dontPrint)).toEqual([undefined, true]);

  await toggle(page, ledge!).click();
  await expect(row(page, ledge!)).not.toContainText("Not printed");
  await current(page, "first");
  await page.keyboard.press("Control+z");
  await expect(row(page, ledge!)).toContainText("Not printed");
  await expect(page.locator("#prepare")).toHaveAttribute("data-not-printed", ledge!);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator("#prepare")).toHaveAttribute("data-not-printed", "");

  // The file keeps it.
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "off.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(row(page, ledge!)).toContainText("Not printed");
  await expect(toggle(page, ledge!)).toHaveAttribute("aria-pressed", "true");
});

test("three parts with one switched off send the request of the plate without it", async ({ page }) => {
  const { ids: [, second, third], sent } = await open(page, 2);
  await toggle(page, second!).click();
  await expect(row(page, second!)).toContainText("Not printed");
  await page.locator(`[data-plate-select='${third}']`).click();
  const off = await slice(page, sent);
  expect(off.objects?.map((obj) => obj.id)).toEqual(["part", third]);
  await (await partAction(page, second!, "remove")).click();
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
  await page.locator(`[data-plate-select='${third}']`).click();
  const before = sent.length;
  await page.locator("#sliceMore").evaluate((menu: HTMLDetailsElement) => { menu.open = true; });
  await page.locator((await page.locator("#force").isVisible()) ? "#force" : "#slice").click();
  await expect.poll(() => sent.length).toBe(before + 1);
  expect(recipe(sent.at(-1)!)).toEqual(recipe(off));
});

test("a part that is not printed gives no bed warning, and Arrange leaves it where it is", async ({ page }) => {
  const { ids: [, ledge] } = await open(page);
  const at = async () => (await saved(page)).objects.find((obj: { id: string }) => obj.id === ledge).placement;
  await page.locator("[data-plate-select='part']").click();
  const [x, y] = [await page.locator("#placeX").inputValue(), await page.locator("#placeY").inputValue()];
  await page.locator(`[data-plate-select='${ledge}']`).click();
  for (const [field, value] of [["#placeX", x], ["#placeY", y]] as const) {
    await page.locator(field).fill(value);
    await page.locator(field).press("Enter");
  }
  await expect(page.locator("#plateOverlap")).toBeVisible();
  await toggle(page, ledge!).click();
  await expect(page.locator("#plateOverlap")).toHaveCount(0);
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-overlap", "0");
  await page.locator("#placeX").fill("-400");
  await page.locator("#placeX").press("Enter");
  await expect(row(page, ledge!).locator(".obj-note")).toHaveCount(0);
  await expect(page.locator("#slice")).not.toHaveClass(/is-error/);
  await expect(page.locator("#plateArrange"), "one part left has nothing to arrange with").toBeDisabled();
  const stood = await at();
  await page.locator("#plateAddFile").setInputFiles("samples/calibration_cube_20mm.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(3);
  await page.locator("#plateArrange").click();
  expect(await at()).toEqual(stood);
});

test("with every part switched off, Slice, Export G-code and the print layout say why; one part has the switch too", async ({ page }) => {
  const { sent } = await open(page, 0);
  await toggle(page, "part").click();
  for (const id of ["#slice", "#export"]) {
    await expect(page.locator(id)).toBeDisabled();
    await expect(page.locator(id)).toHaveAttribute("data-tip", NOTHING);
  }
  await expect(page.locator("#statusText"), "not \"Slice again\"").toHaveText(NOTHING);
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("slice");
  await expect(page.locator('#paletteList [data-id="slice"]')).toHaveAttribute("title", NOTHING);
  await page.keyboard.press("Escape");
  await page.locator("#autoslice").evaluate((box: HTMLInputElement) => { box.checked = true; box.dispatchEvent(new Event("change", { bubbles: true })); });
  // Kept: proves an absence (auto-slice sends nothing); a wrong slice needs this time to be sent.
  await page.waitForTimeout(800);
  expect(sent, "auto-slice does not start either").toEqual([]);

  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("export plate");
  await page.locator('#paletteList [data-id="export-plate"]').click();
  const layout = page.locator('[data-export="scope"] option[value="plate-print"]');
  await expect(layout).toHaveAttribute("disabled", "");
  await expect(layout).toHaveText(`Plate, print layout (${NOTHING})`);
  await page.locator('[data-pose-export-action="cancel"]').click();

  await page.locator("#autoslice").evaluate((box: HTMLInputElement) => { box.checked = false; box.dispatchEvent(new Event("change", { bubbles: true })); });
  await toggle(page, "part").click();
  for (const id of ["#slice", "#export"]) await expect(page.locator(id)).toBeEnabled();
  await expect(page.locator("#export")).not.toHaveAttribute("title", NOTHING);
  await expect(page.locator("#statusText")).not.toHaveText(NOTHING);
});

test("the command toggles the selected part, and says where it is elsewhere", async ({ page }) => {
  const { ids: [, ledge] } = await open(page);
  const command = page.locator('#paletteList [data-id="plate-dont-print"]');
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("don't print");
  await command.click();
  await expect(row(page, ledge!)).toContainText("Not printed");
  await page.keyboard.press("2");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("don't print");
  await expect(command).toHaveAttribute("title", "Don't print is in Prepare.");
});
