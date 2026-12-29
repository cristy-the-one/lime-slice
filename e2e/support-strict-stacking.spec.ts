import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { idleEngine, openApp } from "./auto-slice";
import { setSupports } from "./supports";
import { choosePrinter } from "./kit";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const beltCube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-belt.json"), "utf8"));

type SliceBody = { belt?: unknown; supportStyle?: string; supportStrictStacking?: boolean };

async function quiet(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-closed-groups", "[]"));
  await idleEngine(page);
  const bodies: SliceBody[] = [];
  await page.route("**/api/slice", (route) => {
    const body = route.request().postDataJSON() as SliceBody;
    bodies.push(body);
    return route.fulfill({ json: body.belt ? beltCube : cube });
  });
  return bodies;
}

async function sliceMatching(page: Page, bodies: SliceBody[], match: (body: SliceBody) => boolean) {
  const slice = page.locator("#slice");
  const start = bodies.length;
  await slice.click();
  await expect.poll(() => bodies.slice(start).some(match)).toBe(true);
  await expect(slice).toBeEnabled({ timeout: 0 });
}

test("tip under every row shows for belt trees only, is off by default, and is sent only when on", async ({ page }) => {
  const bodies = await quiet(page);
  await openApp(page);
  await page.locator("#levelPick").selectOption("advanced");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");

  const box = page.locator("#rowtips");
  await expect(page.locator("#sstyle")).toHaveValue("tree");
  await expect(box).toBeHidden();

  await choosePrinter(page, "ideaformer-ir3-v2");
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await sliceMatching(page, bodies, (body) => !!body.belt && !("supportStrictStacking" in body));

  await box.check();
  await sliceMatching(page, bodies, (body) => !!body.belt && body.supportStrictStacking === true);

  await page.locator("#sstyle").selectOption("grid");
  await expect(page.locator("#rowtips")).toBeHidden();
  await sliceMatching(page, bodies, (body) => body.supportStyle === "grid" && !("supportStrictStacking" in body));
});
