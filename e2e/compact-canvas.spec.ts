import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff, idleEngine } from "./auto-slice";
import { share } from "./kit";
import { settled } from "./settle";

/**
 * On a phone the part keeps seven tenths of the screen, whatever the sheet under it holds. One visit to every setting that
 * adds rows to the sheet or a bar to the view: the control is there, and back at the peek the canvas is as large as before.
 */
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });

const tab = (page: Page, name: "settings" | "prepare" | "device") => page.locator(`#compactTabs [data-tab=${name}]`).click();
const seen = async (page: Page, ...ids: string[]) => { for (const id of ids) await expect(page.locator(id)).toBeVisible(); };
/** A box deep in the sheet, ticked where it is. */
async function check(page: Page, id: string) {
  await page.locator(id).scrollIntoViewIfNeeded();
  await page.locator(id).check();
}

const VISITS: { what: string; on?: "device" | "view"; go(page: Page): Promise<void>; after?(page: Page): Promise<void> }[] = [
  { what: "height ranges and modifier volumes", go: (page) => seen(page, "#heightAdd", "#volumeBox") },
  { what: "the profile picker", go: async (page) => {
    await seen(page, "#profilePick", "#profileSave");
    await expect(page.locator("#profilePick")).toHaveAttribute("aria-label", "Settings profile");
  } },
  { what: "settings search", go: async (page) => {
    const find = page.getByLabel("Search settings");
    await find.fill("layer");
    await seen(page, "#lh");
    await expect(page.locator("#gyroid3d")).toBeHidden();
    await find.fill("");
  } },
  { what: "the printer's library", on: "device", go: (page) => seen(page, "#compactDevice #machinePrinter", "#compactDevice #machineFilament", "#compactShare") },
  { what: "the printer's settings and its host", go: async (page) => {
    await seen(page, "#machineAdvance");
    await page.locator("#machineMore").evaluate((menu: HTMLDetailsElement) => { menu.open = true; });
    await seen(page, "#machineHost", "#prusaTest");
  }, after: async (page) => {
    await tab(page, "device");
    await expect(page.locator("#compactSend")).toBeHidden();
  } },
  { what: "the parts, one of them twice", go: async (page) => {
    await seen(page, "#compactSheet #plateAdd", "#compactSheet #plateDuplicate", "#compactSheet #objectList");
    await page.locator("#plateDuplicate").click();
    await expect(page.locator("#compactSheet [data-plate-id]")).toHaveCount(2);
    await seen(page, "#compactSheet #plateOverlap");
  } },
  { what: "one part at a time", go: async (page) => {
    await page.locator("#printOrder").selectOption("sequential");
    await seen(page, "#seqclear");
  } },
  { what: "fuzzy skin", go: async (page) => { await check(page, "#fuzzy"); await seen(page, "#fuzzythick"); } },
  { what: "the seam and ironing", go: async (page) => {
    await page.locator("#seam").scrollIntoViewIfNeeded();
    await seen(page, "#seam");
    await check(page, "#ironing");
    await seen(page, "#ironflow");
  } },
  { what: "a seam brush", on: "view", go: async (page) => { await page.locator('[data-tool="seam"]').click(); await seen(page, "#seamBar"); } },
  { what: "a reinforce brush", on: "view", go: async (page) => { await page.locator('[data-tool="reinforce"]').click(); await seen(page, "#reinforceBar"); } },
  { what: "a belt printer", go: async (page) => {
    await page.locator("#machineKind").selectOption("belt");
    await seen(page, "#beltFields");
  }, after: async (page) => {
    await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "1");
    await expect(page.locator("#prepare")).toHaveAttribute("data-belt-plane", "1");
  } },
];

test("the part keeps 70 % of a phone, from the first look and after every setting", async ({ page }) => {
  test.setTimeout(120_000);
  const roomy = async (when: string) => {
    await settled(page);
    const canvas = await share(page, "#prepare");
    expect(canvas, `${when}: the canvas has ${canvas} of the screen`).toBeGreaterThanOrEqual(0.7);
  };
  await page.addInitScript(() => localStorage.setItem("lime-slice-closed-groups", "[]"));
  await idleEngine(page);
  await page.goto("/?layout=compact");
  await expect(page.locator("html")).toHaveClass(/layout-compact/);
  const first = await share(page, "#prepare");
  expect(first, `an empty plate: the canvas has ${first} of the screen`).toBeGreaterThanOrEqual(0.7);
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#compactFile")).toContainText("calibration_cube");
  await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
  await roomy("a part");
  for (const visit of VISITS) {
    await test.step(visit.what, async () => {
      if (visit.on !== "view") await tab(page, visit.on ?? "settings");
      await visit.go(page);
      if (visit.on !== "view") {
        await tab(page, "prepare");
        await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
      }
      await roomy(visit.what);
      await visit.after?.(page);
      if (visit.after) await tab(page, "prepare");
    });
  }
});
