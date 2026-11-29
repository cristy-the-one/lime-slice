import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * From contact in Pose (docs/plan-assist.md A5): the same arm and stop as Until contact. Clearing the hinge's minimum
 * lets both directions use firstContact's default turn. The button fills Minimum and Maximum, the angle stays, and one
 * Ctrl+Z puts both fields back.
 */
const shots = process.env.LIME_SHOTS ?? path.join("test-results", "from-contact");
type Ids = { frame: string; arm: string; stop: string };

test("From contact fills both limits and Ctrl+Z restores both, without moving the joint", async ({ page }, info) => {
  test.setTimeout(180_000);
  const file = info.outputPath("pose-from-contact.lime");
  const printed = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "e2e/gear-train-project.ts", file, "--contact"], { encoding: "utf8" });
  const ids = JSON.parse(printed.trim().split("\n").at(-1)!) as Ids;

  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#projectFile").setInputFiles(file);
  await expect(page.locator("[data-plate-select]")).toHaveCount(3, { timeout: 30_000 });
  const panel = page.locator("#posePanel");
  await expect(async () => {
    if ((await page.locator("#tabPose").getAttribute("aria-selected")) !== "true") await page.locator("#tabPose").click();
    await expect(panel.locator(`[data-object='${ids.arm}']`)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });

  await panel.locator(`[data-object='${ids.stop}']`).click();
  const blocked = panel.locator("[data-pose-from-contact] button");
  await expect(blocked).toHaveText("From contact");
  await expect(blocked).toHaveAttribute("aria-disabled", "true");
  await expect(blocked).toHaveAttribute("title", "From contact is a hinge or a slide.");

  await panel.locator(`[data-object='${ids.arm}']`).click();
  const angle = panel.getByLabel("Angle °");
  const min = panel.getByLabel("Minimum °");
  const max = panel.getByLabel("Maximum °");
  await expect(angle).toHaveValue("0");
  await expect(min).toHaveValue("-30");
  await expect(max).toHaveValue("");
  // The saved minimum stops the backward search at -30, short of the stop. Free lets that way use the default turn.
  await min.evaluate((el: HTMLInputElement) => {
    el.value = "";
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(min).toHaveValue("");
  const from = panel.locator("[data-pose-from-contact] button");
  await expect(from).toHaveText("From contact");
  await expect(from).toBeEnabled();
  const minBefore = await min.inputValue();
  const maxBefore = await max.inputValue();
  await from.click();
  await expect(min).not.toHaveValue("", { timeout: 60_000 });
  await expect(max).not.toHaveValue("");
  await expect(angle).toHaveValue("0");
  await expect(from).toBeEnabled();
  const note = panel.locator("[data-pose-from-contact-note]");
  await expect(note).toContainText("Minimum");
  await expect(note).toContainText("Maximum");
  const ms = await panel.getAttribute("data-from-contact-ms");
  console.log(`pose-from-contact: min ${await min.inputValue()} max ${await max.inputValue()} angle ${await angle.inputValue()} in ${ms}`);
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "pose-from-contact.png") });

  await page.keyboard.press("Control+z");
  await expect(min).toHaveValue(minBefore);
  await expect(max).toHaveValue(maxBefore);
  await expect(angle).toHaveValue("0");
  await expect(panel.getByRole("button", { name: "Turn on until contact" })).toBeVisible();
});
