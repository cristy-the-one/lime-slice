import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { settled } from "./settle";

/**
 * A part's colour (docs/plan-kicad-parts.md, milestone 1): the Colour swatch in Pose's part panel (`pose-colour`) draws
 * the selected part in its colour, one Undo step, Clear takes it away, it is saved with the project, and the command
 * is listed with its reason where it cannot run. `data-part-colors` on the Pose canvas says which parts are drawn in
 * their own colour.
 */

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "pose-colour");

async function commit(page: Page, id: "#placeX" | "#placeY", value: number) {
  await page.locator(id).fill(String(value));
  await page.locator(id).press("Tab");
}

/** The cube ("part") at (90, 100) and the ledge at (150, 100), the ledge selected. Returns the ledge's id. */
async function cubeAndLedge(page: Page): Promise<string> {
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await commit(page, "#placeX", 90);
  await commit(page, "#placeY", 100);
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await commit(page, "#placeX", 150);
  await commit(page, "#placeY", 100);
  const id = await page.locator("#prepare").getAttribute("data-plate-selected");
  expect(id).toBeTruthy();
  return id!;
}

async function openPose(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("2");
  await expect(page.locator("#tabPose")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#pose")).toHaveAttribute("data-opaque", /true|false/);
}

async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test("the Colour swatch draws a part in its colour in Pose, one Undo step, cleared, and saved with the project", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const ledge = await cubeAndLedge(page);
  await page.locator(`[data-plate-select='${ledge}']`).click();
  await openPose(page);
  const pose = page.locator("#pose");
  await expect(pose).not.toHaveAttribute("data-part-colors", /.+/);

  const swatch = page.locator("#posePanel [data-pose-colour]");
  await expect(swatch).toHaveAttribute("data-pose-colour", ledge);
  await expect(swatch).toHaveAttribute("data-pose-colour-none", "true");
  await expect(page.locator("#posePanel [data-pose-action='colour-clear']")).toBeDisabled();

  await swatch.fill("#d4af37");
  await expect(pose).toHaveAttribute("data-part-colors", `${ledge}:#d4af37`);
  await expect(page.locator("#posePanel [data-pose-colour]")).toHaveValue("#d4af37");
  await expect(page.locator("#posePanel [data-pose-colour]")).not.toHaveAttribute("data-pose-colour-none", /.*/);
  // Selected, it keeps its look: the selection still marks it.
  await expect(pose).toHaveAttribute("data-looks", `${ledge}:selected`);

  // One Ctrl+Z takes it back, and Redo brings it again.
  await blur(page);
  await page.keyboard.press("Control+z");
  await expect(pose).not.toHaveAttribute("data-part-colors", /.+/);
  await expect(page.locator("#posePanel [data-pose-colour]")).toHaveAttribute("data-pose-colour-none", "true");
  await page.keyboard.press("Control+Shift+z");
  await expect(pose).toHaveAttribute("data-part-colors", `${ledge}:#d4af37`);

  // The cube too, so the shot has one part selected and one not.
  await page.locator("[data-pose-action='select'][data-object='part']").click();
  await expect(pose).toHaveAttribute("data-selected", "part");
  await page.locator("#posePanel [data-pose-colour]").fill("#1c1c1e");
  await expect(pose).toHaveAttribute("data-part-colors", new RegExp(`(^| )part:#1c1c1e( |$)`));
  await expect(pose).toHaveAttribute("data-part-colors", new RegExp(`(^| )${ledge}:#d4af37( |$)`));
  await page.locator("[data-pose-action='select'][data-object='" + ledge + "']").click();
  await expect(pose).toHaveAttribute("data-selected", ledge);
  const box = (await pose.boundingBox())!;
  await page.mouse.move(box.x + 8, box.y + box.height - 8);
  await settled(page);
  await page.screenshot({ path: path.join(shots, "pose-colour.png") });

  // Clear takes it away, one step that Undo takes back.
  await page.locator("#posePanel [data-pose-action='colour-clear']").click();
  await expect(pose).toHaveAttribute("data-part-colors", "part:#1c1c1e");
  await blur(page);
  await page.keyboard.press("Control+z");
  await expect(pose).toHaveAttribute("data-part-colors", new RegExp(`(^| )${ledge}:#d4af37( |$)`));

  // Saved with the project, and read back from it; a file without the field draws no colour.
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await download.path())!).toString("utf8")) as { objects: { id: string; color?: string }[] };
  expect(doc.objects.find((row) => row.id === ledge)?.color).toBe("#d4af37");
  expect(doc.objects.find((row) => row.id === "part")?.color).toBe("#1c1c1e");
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "colour.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await openPose(page);
  await expect(pose).toHaveAttribute("data-part-colors", new RegExp(`(^| )${ledge}:#d4af37( |$)`));

  const older = { ...doc, objects: doc.objects.map(({ color: _color, ...row }) => row) };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "older.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(older)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await openPose(page);
  await expect(pose).not.toHaveAttribute("data-part-colors", /.+/);
});

test("the Colour command is listed with its reason until a part is selected in Pose", async ({ page }) => {
  const ledge = await cubeAndLedge(page);
  const row = page.locator('#paletteList [data-id="pose-colour"]');
  const ask = async () => {
    await blur(page);
    await page.keyboard.press("Control+K");
    await page.locator("#paletteInput").fill("colour");
  };
  // In Prepare it is listed but cannot run: the reason is in its tip, never hidden.
  await ask();
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toHaveAttribute("title", "Colour is in Pose.");
  await page.keyboard.press("Escape");
  await expect(page.locator("#palette")).toBeHidden();

  // In Pose with a part selected it can run.
  await page.locator(`[data-plate-select='${ledge}']`).click();
  await openPose(page);
  await ask();
  await expect(row).not.toHaveAttribute("aria-disabled", "true");
});
