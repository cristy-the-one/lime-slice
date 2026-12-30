import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { settled } from "./settle";
import { commit, openPose, setMaterial } from "./kit";

/**
 * A part of glass is drawn see-through in Pose (the material glass, or the switch an older file has), saved
 * with the project and one Undo step. The object under the pointer that a click would select is outlined in Pose and in
 * Prepare, and `data-hover-object` says which.
 */

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "ux-glass-hover");

/** The cube ("part") at (90, 100) and the ledge at (150, 100), the ledge selected. Returns the ledge's id. */
async function cubeAndLedge(page: Page): Promise<string> {
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await idleEngine(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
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

/** One animation frame later, twice: the hover is picked on the next frame, and drawn on the one after. */
async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

test("a Glass part is see-through in Pose, saved with the project, and one Undo step", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const ledge = await cubeAndLedge(page);
  await page.locator(`[data-plate-select='${ledge}']`).click();
  await openPose(page);
  const pose = page.locator("#pose");
  await expect(pose).toHaveAttribute("data-opaque", "true");
  await expect(pose).not.toHaveAttribute("data-glass", /.+/);

  const material = page.locator("#posePanel [data-pose-material]");
  await expect(material).toHaveText("Filament");
  await expect(page.locator("#posePanel [data-pose-glass]"), "the switch is an older file's").toHaveCount(0);
  await setMaterial(page, "glass");
  await expect(pose).toHaveAttribute("data-opaque", "false");
  await expect(pose).toHaveAttribute("data-glass", ledge);
  // Selection still tints it.
  await expect(pose).toHaveAttribute("data-looks", `${ledge}:selected`);

  // One Ctrl+Z takes it back, and Redo brings it again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(pose).toHaveAttribute("data-opaque", "true");
  await expect(material).toHaveText("Filament");
  await page.keyboard.press("Control+Shift+z");
  await expect(pose).toHaveAttribute("data-opaque", "false");
  await expect(material).toHaveText("Glass");

  // The shot with the ledge selected: glass, tinted by the selection.
  await settled(page);
  await page.screenshot({ path: path.join(shots, "pose-glass-selected.png") });

  // It stays pickable, and a pick selects without moving the camera.
  const box = (await pose.boundingBox())!;
  await settled(page);
  const camera = await pose.getAttribute("data-camera");
  expect(camera).toBeTruthy();
  let picked = "";
  for (let y = 0.3; y <= 0.8 && picked !== ledge; y += 0.05) {
    for (let x = 0.3; x <= 0.8 && picked !== ledge; x += 0.05) {
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
      picked = (await pose.getAttribute("data-picked")) ?? "";
    }
  }
  expect(picked, "a click on the glass part picks it").toBe(ledge);
  await page.locator("[data-pose-action='select'][data-object='part']").click();
  await expect(pose).toHaveAttribute("data-selected", "part");
  // Kept: proves an absence (selecting starts no camera move); gives a wrong move time to begin.
  await page.waitForTimeout(400);
  expect(await pose.getAttribute("data-camera"), "selecting does not move the camera").toBe(camera);

  // The shot: the ledge as glass, the cube solid behind it.
  await settled(page);
  await page.screenshot({ path: path.join(shots, "pose-glass.png") });

  // Saved with the project, and read back from it; a file without the field reads as not glass.
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await download.path())!).toString("utf8")) as { version: number; objects: { id: string; material?: unknown; glass?: boolean }[] };
  expect(doc.objects.find((row) => row.id === ledge)?.material).toBe("glass");
  expect(doc.objects.find((row) => row.id === "part")?.material).toBeUndefined();
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "glass.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await openPose(page);
  await expect(pose).toHaveAttribute("data-opaque", "false");
  await expect(pose).toHaveAttribute("data-glass", ledge);

  // An older file's switch still draws glass, and can be turned off.
  const switched = { ...doc, objects: doc.objects.map(({ material: _made, ...row }) => (row.id === ledge ? { ...row, glass: true } : row)) };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "switched.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(switched)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await openPose(page);
  await expect(pose).toHaveAttribute("data-glass", ledge);
  await page.locator(`[data-pose-action='select'][data-object='${ledge}']`).click();
  // The switch goes with what it said.
  await page.locator("#posePanel [data-pose-glass]").click();
  await expect(pose).toHaveAttribute("data-opaque", "true");

  const older = { ...doc, objects: doc.objects.map(({ material: _made, ...row }) => row) };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "older.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(older)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await openPose(page);
  await expect(pose).toHaveAttribute("data-opaque", "true");
});

test("the Material command is listed with its reason until a part is selected in Pose", async ({ page }) => {
  const ledge = await cubeAndLedge(page);
  const row = page.locator('#paletteList [data-id="part-material"]');
  const ask = async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+K");
    await page.locator("#paletteInput").fill("glass");
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator("#palette")).toBeHidden();
  };
  // In Prepare it is listed but cannot run: the reason is in its tip, never hidden.
  await ask();
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toHaveAttribute("title", "Material is in Pose.");
  await close();

  // In Pose with a part selected it runs: the command ticks the Glass checkbox.
  await page.locator(`[data-plate-select='${ledge}']`).click();
  await openPose(page);
  await ask();
  await expect(row).not.toHaveAttribute("aria-disabled", "true");
  await row.click();
  await page.locator('#partMaterialMenu [data-material="glass"]').click();
  await expect(page.locator("#pose")).toHaveAttribute("data-glass", ledge);
});

test("Pose outlines the part under the pointer, and says which in data-hover-object", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const ledge = await cubeAndLedge(page);
  await page.locator(`[data-plate-select='${ledge}']`).click();
  await openPose(page);
  const pose = page.locator("#pose");
  await expect(pose).toHaveAttribute("data-hover-object", "");
  const box = (await pose.boundingBox())!;

  // Sweep the view for the cube, the part that is not selected. The selected ledge is never outlined.
  let found: { x: number; y: number } | null = null;
  for (let y = 0.25; y <= 0.85 && !found; y += 0.05) {
    for (let x = 0.2; x <= 0.8 && !found; x += 0.04) {
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
      await frames(page);
      const hovered = await pose.getAttribute("data-hover-object");
      expect(hovered, "the selected part is never outlined").not.toBe(ledge);
      if (hovered === "part") found = { x: box.x + box.width * x, y: box.y + box.height * y };
    }
  }
  expect(found, "the cube is somewhere under the pointer").not.toBeNull();
  await expect(pose).toHaveAttribute("data-hover-drawn", "true");
  await settled(page);
  await page.screenshot({ path: path.join(shots, "hover-pose.png") });

  // Not while a button is down: an orbit that passes over the cube outlines nothing.
  await page.mouse.move(box.x + 12, box.y + box.height - 12);
  await expect(pose).toHaveAttribute("data-hover-object", "");
  await page.mouse.down();
  await page.mouse.move(found!.x, found!.y, { steps: 6 });
  await frames(page);
  await expect(pose).toHaveAttribute("data-hover-object", "");
  await page.mouse.up();

  // Gone when the pointer leaves the canvas.
  await page.mouse.move(found!.x, found!.y);
  await expect(pose).toHaveAttribute("data-hover-object", /part|^$/);
  await page.mouse.move(box.x + box.width + 40, box.y + 40);
  await expect(pose).toHaveAttribute("data-hover-object", "");
  await expect(pose).toHaveAttribute("data-hover-drawn", "false");
});

/** Where a grey object sits on the Prepare page, once the camera has stopped. */
async function greyCentre(page: Page, id: string): Promise<{ x: number; y: number }> {
  const canvas = page.locator("#prepare");
  const read = async () => {
    const raw = (await canvas.getAttribute("data-plate-context-screen")) ?? "";
    const entry = raw.split(" ").find((item) => item.startsWith(`${id}:`));
    return entry ? entry.split(":")[1]!.split(",").map(Number) : null;
  };
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await read());
    const settled = now === last && now !== "null";
    last = now;
    return settled;
  }).toBe(true);
  const [x, y, w, h] = (await read())!;
  const box = (await canvas.boundingBox())!;
  return { x: box.x + x! + w! / 2, y: box.y + y! + h! / 2 };
}

test("Prepare outlines the grey object a Ctrl-click would select, and clears it when the pointer leaves", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const ledge = await cubeAndLedge(page);
  await page.locator("[data-plate-select='part']").click();
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", "part");
  const canvas = page.locator("#prepare");
  // Back off, so the grey ledge is on screen.
  const stage = (await canvas.boundingBox())!;
  await page.mouse.move(stage.x + stage.width * 0.6, stage.y + stage.height * 0.6);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 300);
  const centre = await greyCentre(page, ledge);

  await page.mouse.move(centre.x, centre.y);
  await expect(canvas).toHaveAttribute("data-hover-object", ledge);
  await expect(canvas).toHaveAttribute("data-hover-drawn", "true");
  await settled(page);
  await page.screenshot({ path: path.join(shots, "hover-prepare.png") });

  // Over the selected part itself, nothing: it is already marked.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 6, box.y + box.height / 2);
  await expect(canvas).toHaveAttribute("data-hover-object", "");

  // Not while a button is down.
  await page.mouse.move(box.x + 60, box.y + box.height - 60);
  await page.mouse.down();
  await page.mouse.move(centre.x, centre.y, { steps: 6 });
  await frames(page);
  await expect(canvas).toHaveAttribute("data-hover-object", "");
  await page.mouse.up();

  // Leaving the canvas clears it. The orbit moved the camera, so the ledge stands elsewhere now.
  const moved = await greyCentre(page, ledge);
  await page.mouse.move(moved.x, moved.y);
  await expect(canvas).toHaveAttribute("data-hover-object", ledge);
  await page.mouse.move(box.x + box.width + 60, box.y + 20);
  await expect(canvas).toHaveAttribute("data-hover-object", "");

  // A Ctrl-click on it selects it and leaves the camera where it was; the selected one is not outlined.
  const camera = await canvas.getAttribute("data-cam");
  await page.keyboard.down("Control");
  await page.mouse.click(moved.x, moved.y);
  await page.keyboard.up("Control");
  await expect(canvas).toHaveAttribute("data-plate-selected", ledge);
  // Kept: proves an absence (selecting starts no camera move); gives a wrong move time to begin.
  await page.waitForTimeout(400);
  expect(await canvas.getAttribute("data-cam"), "selecting does not move the camera").toBe(camera);
  await page.mouse.move(moved.x + 2, moved.y + 1);
  await frames(page);
  await expect(canvas).toHaveAttribute("data-hover-object", "");
});

/** The project as saved, for a test to edit and open again. */
type SavedDoc = { objects: { id: string; glass?: boolean; modelPose?: { m: number[]; t: number[] } }[] };

test("glass behind an opaque part is hidden by it; glass in front of it shows", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const ledge = await cubeAndLedge(page);
  await page.locator(`[data-plate-select='${ledge}']`).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await download.path())!).toString("utf8")) as SavedDoc;

  /** The cube's face in the Front view, with the ledge `y` mm along the line of sight, glass or not. */
  async function middle(y: number, glass: boolean): Promise<Buffer> {
    const edited: SavedDoc = JSON.parse(JSON.stringify(doc));
    const row = edited.objects.find((item) => item.id === ledge)!;
    row.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, y, 0] };
    if (glass) row.glass = true;
    else delete row.glass;
    await page.reload();
    await page.locator("#projectFile").setInputFiles({ name: "depth.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(edited)) });
    await expect(page.locator("#objectList .obj")).toHaveCount(2);
    await openPose(page);
    await page.locator("[data-pose-action='select'][data-object='part']").click();
    await page.keyboard.press("y");
    await expect(page.locator("#pose")).toHaveAttribute("data-camera-preset", "front");
    const box = (await page.locator("#pose").boundingBox())!;
    await page.mouse.move(box.x + 8, box.y + box.height - 8);
    await settled(page);
    if (glass) await page.screenshot({ path: path.join(shots, `pose-glass-${y > 0 ? "behind" : "front"}.png`) });
    // The cube's face in the 1440 x 900 view: inside it, away from its edges and from the ledge beside it.
    return page.screenshot({ clip: { x: 806, y: 450, width: 30, height: 36 } });
  }

  // Seen from the front (-Y), +Y is behind the cube. The glass ledge there must not show through its face.
  const behindOn = await middle(60, true);
  const behindOff = await middle(60, false);
  expect(behindOn.equals(behindOff), "glass behind an opaque part does not show through it").toBe(true);
  // In front it does: the same clip differs once the ledge is glass.
  const frontOn = await middle(-60, true);
  const frontOff = await middle(-60, false);
  expect(frontOn.equals(frontOff), "glass in front of an opaque part is seen over it").toBe(false);
});

test("the hover outline of a part with many edges is its contour, not a cage", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await cubeAndLedge(page);
  await page.locator("#plateAddFile").setInputFiles("samples/dragon_2_5.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  const dragon = await page.locator("#prepare").getAttribute("data-plate-selected");
  await page.locator("[data-plate-select='part']").click();
  await openPose(page);
  const pose = page.locator("#pose");
  const box = (await pose.boundingBox())!;
  let found = false;
  for (let y = 0.2; y <= 0.9 && !found; y += 0.05) {
    for (let x = 0.2; x <= 0.8 && !found; x += 0.04) {
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
      await frames(page);
      found = (await pose.getAttribute("data-hover-object")) === dragon;
    }
  }
  expect(found).toBe(true);
  await expect(pose).toHaveAttribute("data-hover-drawn", "true");
  await settled(page);
  await page.screenshot({ path: path.join(shots, "hover-pose-many-edges.png") });
});
