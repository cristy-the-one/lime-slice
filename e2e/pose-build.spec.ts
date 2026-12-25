import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openLinked } from "./link-in-pose";
import { box, LOCKED_RING, LOOSE_RING, rod } from "../src/take-apart-shapes.ts";

/**
 * Build steps in Pose (docs/plan-build-wins.md, W5): the order found by "Can it go together?" plays one part after another,
 * each step said over the transport, and a step can be played on its own.
 */
const shots = process.env.LIME_SHOTS;
const moved = (p: Float32Array, x: number) => p.map((v, i) => (i % 3 === 0 ? v + x : v));
const row = (page: Page) => page.locator("#posePanel").getByRole("group", { name: "Build steps", exact: true });
const caption = (page: Page) => page.getByRole("group", { name: "Playback" }).getByRole("group", { name: "Build steps" });
/** The parts the view draws now, and the box of each where it stands. */
const drawn = async (page: Page) => Object.fromEntries(((await page.locator("#pose").getAttribute("data-posed")) ?? "").split(" ").filter(Boolean).map((part) => part.split(":") as [string, string]));

test("the steps play one after another, and each can be played on its own", async ({ page }) => {
  const ids = await openLinked(page, LOOSE_RING, { Dumbbell: "Stand", Ring: "Stand" });
  await expect(row(page).getByRole("status")).toHaveText("Build steps");
  const stands = await drawn(page);
  expect(Object.keys(stands).sort()).toEqual(Object.values(ids).sort());
  await row(page).getByRole("button", { name: "Show" }).click();
  await expect(caption(page)).toContainText("1 of 3 Start with Stand.");
  // The mouse is still where the button was; what the old one said is gone with it.
  await expect(page.getByRole("tooltip").filter({ hasText: "Put the assembly together" })).toBeHidden();
  await expect(page.getByRole("tooltip").filter({ hasText: "working out the order" })).toBeHidden();
  // The check it rests on has its answer now, and the row above says it.
  await expect(page.getByRole("group", { name: "Can it go together?", exact: true }).getByRole("status")).toHaveText("All 3 parts can be fitted.");
  // The post stands before the ring goes on it.
  await caption(page).getByRole("button", { name: "Next step" }).click();
  await expect(caption(page)).toContainText("2 of 3 Slide Dumbbell onto Stand, from above.");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const { [ids.Ring!]: _ring, ...two } = stands;
  await expect.poll(() => drawn(page)).toEqual(two);
  if (shots) await page.screenshot({ path: path.join(shots, "pose-build-step.png") });
  await caption(page).getByRole("button", { name: "Next step" }).click();
  await expect(caption(page)).toContainText("3 of 3 Slide Ring onto Stand, from above.");
  await expect(caption(page).getByRole("button", { name: "Next step" })).toBeDisabled();
  // On its way in, then home.
  expect(await drawn(page)).not.toEqual(stands);
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect.poll(() => drawn(page)).toEqual(stands);
  await caption(page).getByRole("button", { name: "Previous step" }).click();
  await expect(caption(page)).toContainText("2 of 3");
  // Stop: the assembly as it stands, and the project untouched.
  await row(page).getByRole("button", { name: "Stop" }).click();
  await expect(caption(page)).toHaveCount(0);
  await expect.poll(() => drawn(page)).toEqual(stands);
  await expect(row(page).getByRole("button", { name: "Show" })).toBeEnabled();
});

test("parts that do not come apart go in as one piece, and an assembly of nothing else says so", async ({ page }) => {
  await openLinked(page, LOCKED_RING, { Dumbbell: "Stand", Ring: "Stand" });
  await page.keyboard.press("Control+K");
  await page.locator("#paletteInput").fill("build steps");
  await page.keyboard.press("Enter");
  await expect(caption(page)).toContainText("1 of 2 Start with Stand.");
  await caption(page).getByRole("button", { name: "Next step" }).click();
  await expect(caption(page)).toContainText("2 of 2 Slide Dumbbell and Ring, already together, onto Stand, from above.");
  await page.keyboard.press("Escape");
  await expect(caption(page)).toHaveCount(0);
});

test("the page has the parts, and a picture and a sentence for every step", async ({ page }) => {
  await openLinked(page, { Plate: box([-20, -20, 0], [20, 20, 5]), "Pin 1": moved(rod(2, 5, 15), -10), "Pin 2": moved(rod(2, 5, 15), 10), Knob: rod(4, 5, 12) }, { "Pin 1": "Plate", "Pin 2": "Plate", Knob: "Plate" });
  await row(page).getByRole("button", { name: "Show" }).click();
  await expect(caption(page)).toContainText("1 of 3 Start with Plate.");
  await page.getByRole("button", { name: "Save as a page…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog.getByLabel("Format")).toHaveValue("steps");
  await expect(dialog.getByLabel("Configuration")).toBeHidden();
  await expect(dialog.getByLabel("File name")).toHaveValue("plate-build-steps.html");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export" }).click();
  const file = await (await download).path();
  await expect(page.locator(".toast, [data-toast]").last()).toContainText("4 parts in 3 steps");
  const made = await page.context().newPage();
  await made.setContent(readFileSync(file, "utf8"));
  await expect(made.getByRole("heading", { level: 1 })).toHaveText("Plate");
  await expect(made.locator(".parts li")).toHaveText([/^1 × Plate/, /^2 × Pin/, /^1 × Knob/]);
  await expect(made.locator(".steps li p:first-of-type")).toHaveText(["Start with Plate.", /^Slide (2 × Pin|Knob) onto Plate, from above\.$/, /^Slide (2 × Pin|Knob) onto Plate, from above\.$/]);
  // Every picture is in the file, and there is nothing else to fetch or run.
  const pictures = await made.locator("img").evaluateAll((all) => all.map((img) => ({ inside: (img as HTMLImageElement).src.startsWith("data:image/png"), drawn: (img as HTMLImageElement).naturalWidth > 0 })));
  expect(pictures).toHaveLength(1 + 3 + 3);
  expect(pictures.every((picture) => picture.inside && picture.drawn)).toBe(true);
  await expect(made.locator("script, link")).toHaveCount(0);
  if (shots) await made.screenshot({ path: path.join(shots, "build-page.png"), fullPage: true });
  await made.close();
});
