import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { openApp } from "./auto-slice";
import { loadCube } from "./kit";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));

async function quiet(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined });
  });
}

async function captureSlices(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) }));
  await page.route("**/api/slice", (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ json: cube });
  });
  return bodies;
}

test("fuzzy skin is omitted until it is on, then sent, and undone", async ({ page }) => {
  await quiet(page);
  const bodies = await captureSlices(page);
  await openApp(page);
  await loadCube(page);

  await expect(page.locator("#fuzzy")).not.toBeChecked();
  await expect(page.locator("#fuzzythick")).toHaveCount(0);
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page.locator("#slice")).toBeEnabled();
  expect(bodies[0]).not.toHaveProperty("fuzzySkin");

  await page.locator("#fuzzy").check();
  await expect(page.locator("#fuzzythick")).toHaveValue("0.3");
  await expect(page.locator("#fuzzydist")).toHaveValue("0.8");
  // Kept: noteEdit's 280 ms gesture must land so the check and each fill are separate undo steps; no app signal says a step landed.
  await page.waitForTimeout(400);
  await page.locator("#fuzzythick").fill("0.5");
  // Kept: as above, so the two fills are separate undo steps.
  await page.waitForTimeout(400);
  await page.locator("#fuzzydist").fill("1.2");
  await expect(page.locator("#fuzzydist")).toHaveValue("1.2");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toHaveProperty("fuzzySkin", { thickness: 0.5, pointDistance: 1.2 });
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: /fuzzy/i })).toHaveCount(0);

  await page.keyboard.press("Control+z");
  await expect(page.locator("#fuzzydist")).toHaveValue("0.8");
  await page.keyboard.press("Control+z");
  await expect(page.locator("#fuzzythick")).toHaveValue("0.3");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2]).toHaveProperty("fuzzySkin", {});
  await page.keyboard.press("Control+z");
  await expect(page.locator("#fuzzy")).not.toBeChecked();
});
