import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openLinked } from "./link-in-pose";
import { box, joined, LOCKED_RING, LOOSE_RING, rod } from "../src/take-apart-shapes.ts";

/**
 * Build steps in Pose (docs/plan-build-wins.md, W5): the order found by "Can it go together?" plays one part after another,
 * each step said over the transport, and a step can be played on its own.
 */
const shots = process.env.LIME_SHOTS;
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
  // The check it rests on has its answer now, and the row above says it.
  await expect(page.getByRole("group", { name: "Can it go together?", exact: true }).getByRole("status")).toHaveText("All 3 parts can be fitted, in 2 steps.");
  // The post stands before the ring goes on it.
  await caption(page).getByRole("button", { name: "Next step" }).click();
  await expect(caption(page)).toContainText("2 of 3 Slide Dumbbell 2 onto Stand, from above.");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const { [ids.Ring!]: _ring, ...two } = stands;
  await expect.poll(() => drawn(page)).toEqual(two);
  if (shots) await page.screenshot({ path: path.join(shots, "pose-build-step.png") });
  await caption(page).getByRole("button", { name: "Next step" }).click();
  await expect(caption(page)).toContainText("3 of 3 Slide Ring 2 onto Stand, from above.");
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
  await expect(caption(page)).toContainText("2 of 2 Slide Dumbbell 2 and Ring 2, already together, onto Stand, from above.");
  await page.keyboard.press("Escape");
  await expect(caption(page)).toHaveCount(0);
});
