import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import { LOCKED_RING, LOOSE_RING, stl, tube } from "../src/take-apart-shapes.ts";

/**
 * "Can it go together?" in Pose (docs/plan-build-wins.md, W2): a ring closed round a dumbbell is named, with its play, and
 * outlined from its row; with a plain post in the dumbbell's place all three parts can be fitted.
 */
const shots = process.env.LIME_SHOTS;

/** The three parts, added as files and linked to the stand where their files put them. Pose is open after it. */
async function openWith(page: Page, parts: Record<string, Float32Array>): Promise<Record<string, string>> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  const ids: Record<string, string> = {};
  for (const [name, positions] of Object.entries(parts)) {
    await page.locator("#plateAddFile").setInputFiles({ name: `${name}.stl`, mimeType: "model/stl", buffer: Buffer.from(stl(positions)) });
    await expect(page.locator("#objectList .obj")).toHaveCount(Object.keys(ids).length + 1);
    ids[name] = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  }
  await linkInPose(page, ids.Dumbbell!, ids.Stand!);
  await linkInPose(page, ids.Ring!, ids.Stand!);
  await page.locator("#tabPose").click();
  return ids;
}
const group = (page: Page) => page.getByRole("group", { name: "Can it go together?", exact: true });
const card = (page: Page) => page.getByRole("dialog", { name: "Can it go together?" });

test("parts that lock each other are named, and a row outlines them", async ({ page }) => {
  const ids = await openWith(page, LOCKED_RING);
  await expect(group(page).getByRole("status")).toHaveText("Can it go together?");
  await group(page).getByRole("button", { name: "Check" }).click();
  // The answer opens by itself: it was asked for.
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator("strong")).toHaveText("2 of 3 parts are locked.");
  await expect(card(page)).toContainText("fine for parts printed together");
  const rows = card(page).getByRole("group", { name: "Locked parts" }).getByRole("button");
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveText(/^Dumbbell\S* .*and Ring\S* .*hold each other: 9 mm of play each way\.$/);
  await rows.click();
  await expect(rows).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#pose")).toHaveAttribute("data-collision-pair", `${ids.Dumbbell} ${ids.Ring}`);
  if (shots) await page.screenshot({ path: path.join(shots, "pose-together.png") });
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator("#pose")).not.toHaveAttribute("data-collision-pair", /./);
  await expect(group(page).getByRole("status")).toHaveText("2 of 3 parts are locked.");
  await group(page).getByRole("button", { name: "Review" }).click();
  await expect(card(page)).toBeVisible();
});

test("an assembly that can be put together says so in one line, and the line goes when the parts change", async ({ page }) => {
  await openWith(page, LOOSE_RING);
  // By its command, as from the button.
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("go together");
  await page.keyboard.press("Enter");
  await expect(group(page).getByRole("status")).toHaveText("All 3 parts can be fitted, in 2 steps.");
  await expect(card(page), "nothing to review").toHaveCount(0);
  await expect(group(page).getByRole("button", { name: "Check" })).toBeEnabled();
  // The last link undone, the ring is no part of the assembly: the answer was about another one.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(group(page).getByRole("status")).toHaveText("Can it go together?");
  await group(page).getByRole("button", { name: "Check" }).click();
  await expect(group(page).getByRole("status")).toHaveText("Both parts can be fitted, in 1 step.");
});

test("a long check says how far it is and stops when asked", async ({ page }) => {
  // The worker that never ends: it says it is under way, and nothing more.
  await page.addInitScript(() => {
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("take-apart")) return;
        this.postMessage = () => setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: { out: 1, of: 3 } })), 50);
        const end = this.terminate.bind(this);
        this.terminate = () => { (window as unknown as { ended?: number }).ended = ((window as unknown as { ended?: number }).ended ?? 0) + 1; end(); };
      }
    };
  });
  await openWith(page, LOOSE_RING);
  await group(page).getByRole("button", { name: "Check" }).click();
  await expect(group(page).getByRole("status")).toHaveText("1 of 3 parts out…");
  await group(page).getByRole("button", { name: "Stop" }).click();
  await expect(group(page).getByRole("status")).toHaveText("Can it go together?");
  await expect(group(page).getByRole("button", { name: "Check" })).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { ended?: number }).ended)).toBe(1);
});

test("parts that overlap already are said beside the answer: one can hide a locked part", async ({ page }) => {
  // The ring is pressed on: its hole is smaller than the post.
  await openWith(page, { ...LOOSE_RING, Ring: tube(2.8, 9, 37, 43) });
  await group(page).getByRole("button", { name: "Check" }).click();
  await expect(group(page).getByRole("status")).toHaveText("All 3 parts can be fitted, in 2 steps. 1 pair crosses already where it stands, which can hide a locked part. See Collisions.");
  await page.getByRole("group", { name: "Collisions", exact: true }).getByRole("button", { name: "Check" }).click();
  await expect(page.getByRole("group", { name: "Collisions", exact: true })).toContainText("1 collision");
});
