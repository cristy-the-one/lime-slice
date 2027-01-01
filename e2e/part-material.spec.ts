import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { openPose, setMaterial } from "./kit";

/** What a part is made of (docs/plan-materials.md): chosen in Pose, where it shows, and made in the material designer. */

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const shots = process.env.LIME_SHOTS ?? path.join("test-results", "part-material");

/** The cube ("part") and a ledge, the ledge selected, in Pose. */
async function open(page: Page): Promise<string> {
  fs.mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await idleEngine(page);
  await page.route("**/api/slice", (route) => route.fulfill({ json: cube }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
  const ledge = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await openPose(page);
  return ledge;
}

const card = (page: Page) => page.locator("#partMaterialMenu");
const field = (page: Page) => page.locator("#posePanel [data-pose-material]");
const surfaces = (page: Page) => page.locator("#pose").getAttribute("data-surfaces");

async function saved(page: Page): Promise<{ objects: { id: string; material?: unknown; look?: unknown; glass?: boolean }[] }> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await download.path())!, "utf8"));
}

test("a material is chosen in Pose, shows there, and the card speaks of whichever part is selected", async ({ page }) => {
  const ledge = await open(page);
  await expect(page.locator("#objectList [data-part-material]"), "Prepare has nothing to do with it").toHaveCount(0);
  await expect(field(page)).toHaveText("Filament");
  expect(await surfaces(page)).toBeNull();

  await field(page).click();
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('[aria-selected="true"]')).toHaveText("Filament");
  await expect(card(page).locator('[aria-selected="true"]')).toBeFocused();
  await expect(card(page).locator("h4")).toHaveText(["Printed", "Metal", "Plastic and rubber", "Glass and stone", "Natural", "Wood", "For show"]);
  // It lies wholly in the window, and leaves the list of parts free.
  const box = (await card(page).boundingBox())!, panel = (await page.locator("#posePanel").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(panel.x + panel.width);
  expect(box.y + box.height).toBeLessThanOrEqual(900);

  await card(page).locator('[data-material="copper"]').click();
  await expect(field(page)).toHaveText("Copper");
  expect(await surfaces(page)).toBe(`${ledge}:Metal:0.22:0.96`);
  // The next part, with the card still open.
  await page.locator("#posePanel [data-pose-action='select'][data-object='part']").click();
  await expect(card(page).locator('[aria-selected="true"]')).toHaveText("Filament");
  await card(page).locator('[data-material="walnut"]').click();
  await expect(field(page)).toHaveText("Walnut");
  await expect.poll(() => surfaces(page)).toContain("part:Wood:");
  await page.screenshot({ path: path.join(shots, "pose-materials.png") });

  // An older app reads copper's weight, and finds nothing it does not know.
  const file = await saved(page);
  expect(file.objects.map(({ material, look }) => ({ material, look }))).toEqual([{ material: 0.64, look: "walnut" }, { material: 8.96, look: "copper" }]);
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(field(page)).toHaveText("Filament");
  await page.keyboard.press("Control+Shift+z");
  await expect(field(page)).toHaveText("Walnut");
  // The slice reads none of it.
  await page.locator("#tabPrepare").click();
  await page.locator("#slice").click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await openPose(page);
  await setMaterial(page, "gold");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
});

test("the command opens the card, a search finds by other words, and a density can be typed", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("walnut oak");
  await page.locator("#paletteInput").fill("brass");
  await page.locator('#paletteList [data-id="part-material"]').click();
  await expect(card(page)).toBeVisible();
  const search = card(page).locator("#materialSearch"), rows = card(page).getByRole("option");
  await search.fill("plexiglass");
  await expect(rows).toHaveText(["Acrylic"]);
  await search.fill("stone");
  await expect(rows.first()).toBeVisible();
  await search.fill("unobtainium");
  await expect(card(page).locator("p")).toContainText("No material by that name");
  await search.fill("");
  const density = card(page).locator("#partDensity");
  await density.fill("99");
  await density.press("Enter");
  await expect(field(page)).toHaveText("Filament");
  await density.fill("7.2");
  await density.press("Enter");
  await expect(field(page)).toHaveText("Density 7.2");
  // The arrows walk the materials, and Enter takes one.
  await card(page).locator('[data-material="steel"]').focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveText("Stainless steel");
  // Another stage has no use for the card.
  await page.locator("#tabPrepare").click();
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("brass");
  await expect(page.locator('#paletteList [data-id="part-material"]')).toHaveAttribute("title", "Material is in Pose.");
});

test("the designer opens a material as nodes, a wire is drawn with the mouse, and the part takes the result", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (/THREE\.WebGLProgram/.test(message.text())) errors.push(message.text()); });
  const ledge = await open(page);
  await setMaterial(page, "walnut");
  await field(page).click();
  await card(page).locator("#materialDesign").click();
  const designer = page.locator("#materialDesigner"), nodes = designer.locator("[data-node]"), said = designer.locator(".designer-said");
  await expect(designer.locator("#designerName")).toHaveValue("my walnut");
  // 2.6 × 9 reads as 23.4, not with the computer's tail.
  const numbers = await designer.locator('.designer-node input[type="number"]').evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value));
  expect(numbers.length > 5 && numbers.every((one) => one.length < 8), numbers.join(" ")).toBe(true);
  await expect(nodes).toHaveCount(10);
  await expect(designer.locator(".designer-wire")).toHaveCount(10);
  await page.screenshot({ path: path.join(shots, "designer.png") });

  // A new node, wired into the surface: only plugs that fit take the wire.
  await designer.locator("#designerAdd").selectOption("cells");
  await expect(nodes).toHaveCount(11);
  await designer.locator("#designerFit").click();
  const plug = async (node: string, key: string) => { const box = (await designer.locator(`[data-node="${node}"] [data-plug="${key}"]`).boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const from = await plug("cells1", "out"), to = await plug("surface", "in-metal");
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, to[1] + 30, { steps: 4 });
  await expect(designer.locator('[data-node="surface"] [data-plug="in-colour"]'), "a number gets to a colour through a ramp").toHaveAttribute("data-fits", "through");
  await expect(designer.locator('[data-node="bent"] [data-plug="in-place"]')).toHaveAttribute("data-fits", "false");
  await expect(designer.locator('[data-node="surface"] [data-plug="in-metal"]')).toHaveAttribute("data-fits", "true");
  await page.mouse.move(...to, { steps: 4 });
  await page.mouse.up();
  await expect(designer.locator(".designer-wire")).toHaveCount(11);
  await page.keyboard.press("Control+z");
  await expect(designer.locator(".designer-wire")).toHaveCount(10);
  await page.keyboard.press("Control+Shift+z");
  await expect(designer.locator(".designer-wire")).toHaveCount(11);

  // The same with the keyboard: Enter picks a result up, Enter puts it in.
  await designer.locator('[data-node="cells1"] [data-plug="out"]').focus();
  await page.keyboard.press("Enter");
  await designer.locator('[data-node="surface"] [data-plug="in-coat"]').focus();
  await page.keyboard.press("Enter");
  await expect(designer.locator(".designer-wire")).toHaveCount(12);

  // A built-in's name is taken, and it says so.
  await designer.locator("#designerName").fill("copper");
  await expect(said).toContainText("is a built-in material");
  await expect(designer.locator("#designerSave")).toBeDisabled();
  await designer.locator("#designerName").fill("sparkling walnut");
  await expect(said).toHaveText("");
  await designer.locator("#designerSave").click();
  await expect(designer).toHaveCount(0);
  await expect(field(page)).toHaveText("Sparkling walnut");
  await expect.poll(() => surfaces(page)).toContain(`${ledge}:Yours:`);
  expect(errors).toEqual([]);

  // It is one Undo step, saved whole with the part, and kept for the next one.
  const file = await saved(page);
  expect(file.objects.find((row) => row.id === ledge)).toMatchObject({ material: 0.64, look: { name: "sparkling walnut", graph: { surface: { metal: { node: "cells1" } } } } });
  await page.locator("#posePanel [data-pose-action='select'][data-object='part']").click();
  await setMaterial(page, "sparkling walnut");
  await expect(field(page)).toHaveText("Sparkling walnut");
  await page.keyboard.press("Control+z");
  await expect(field(page)).toHaveText("Filament");
  // Picking the other part was a step too, as everywhere in Pose.
  await page.keyboard.press("Control+z");
  await expect(field(page)).toHaveText("Sparkling walnut");
  await page.keyboard.press("Control+z");
  await expect.poll(() => surfaces(page)).toContain(`${ledge}:Wood:`);
});

test("every built-in with a pattern draws in Pose", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (/THREE\.WebGLProgram/.test(message.text())) errors.push(message.text().replace(/\s+/g, " ").slice(0, 600)); });
  const ledge = await open(page);
  await field(page).click();
  for (const name of ["oak", "walnut", "beech", "plywood", "marble", "granite", "terracotta", "brushed steel", "print lines", "glass", "chrome"]) {
    await card(page).locator(`[data-material="${name}"]`).click();
    await expect(field(page)).toHaveText(name[0]!.toUpperCase() + name.slice(1));
    await expect.poll(() => surfaces(page)).toContain(`${ledge}:`);
    // The shader is built with the next frame.
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    expect(errors, name).toEqual([]);
  }
});

test("Escape leaves the designer, and the part as it was", async ({ page }) => {
  await open(page);
  await setMaterial(page, "steel");
  await field(page).click();
  await card(page).locator("#materialDesign").click();
  const designer = page.locator("#materialDesigner");
  await expect(designer.locator("[data-node]"), "a plain metal is its surface alone").toHaveCount(1);
  await designer.locator('[data-node="surface"] [data-key="roughness"] input').fill("0.9");
  // Nothing takes its own result: math into itself is refused in words.
  await designer.locator("#designerAdd").selectOption("math");
  const own = designer.locator('[data-node="math1"]');
  await own.locator('[data-plug="out"]').focus();
  await page.keyboard.press("Enter");
  await own.locator('[data-plug="in-a"]').focus();
  await page.keyboard.press("Enter");
  await expect(designer.locator(".designer-said")).toContainText("takes its own result");
  await expect(designer.locator(".designer-wire")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(designer).toHaveCount(0);
  await expect(field(page)).toHaveText("Steel");
});

test("Look from this lamp stands where the lamp is", async ({ page }) => {
  const ledge = await open(page);
  await expect(page.locator("[data-pose-action='lamp-view']")).toHaveCount(0);
  const glow = page.locator("#posePanel [data-pose-glow]");
  await glow.fill("5");
  await glow.press("Tab");
  const before = await page.locator("#pose").getAttribute("data-camera");
  await page.locator("[data-pose-action='lamp-view']").click();
  await expect(page.locator("#pose")).not.toHaveAttribute("data-camera", before!);
  await expect(page.locator("#pose")).toHaveAttribute("data-selected", ledge);
});

test("a pattern is measured from the part's own zero, in Pose and in Live RT", async ({ page }) => {
  // Red up to Z = 23 and green above it, on a cube drawn from Z = 7 to 27. The plate holds its mesh lowered by those 7.
  const graph = { nodes: [
    { id: "high", kind: "distance", shape: "plane", axis: "z", in: { z: 23, size: 1 } },
    { id: "tone", kind: "mix", in: { a: "#ff0000", b: "#00ff00", share: { node: "high" } } },
  ], surface: { colour: { node: "tone" } } };
  await page.addInitScript((made) => localStorage.setItem("lime-slice-materials", JSON.stringify([made])), { name: "two tones", graph });
  await open(page);
  const stl = fs.readFileSync("samples/calibration_cube_20mm.stl");
  for (let at = 84; at < stl.length; at += 50) for (const z of [20, 32, 44]) stl.writeFloatLE(stl.readFloatLE(at + z) + 7, at + z);
  await page.locator("#tabPrepare").click();
  await page.locator("#plateAddFile").setInputFiles({ name: "raised.stl", mimeType: "model/stl", buffer: stl });
  await expect(page.locator("#objectList .obj-row")).toHaveCount(3);
  const raised = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await openPose(page);
  await setMaterial(page, "two tones");
  await expect.poll(() => surfaces(page)).toContain(`${raised}:Yours:`);
  const green = async () => page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" })), flat = document.createElement("canvas");
    [flat.width, flat.height] = [bitmap.width, bitmap.height];
    const context = flat.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, flat.width, flat.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 1]! > 180 && data[i]! < 110 && data[i + 2]! < 110) count++;
    return count;
  }, [...await page.locator("#pose").screenshot({ path: path.join(shots, "own-zero.png") })]);
  await expect.poll(green, "its top 4 mm are green").toBeGreaterThan(3000);

  let sent: { parts: { stlB64: string; look: { frame?: number[] } }[] } | undefined;
  await page.route("**/api/raytrace/scene", (route) => { sent = route.request().postDataJSON(); return route.fulfill({ json: { ok: true, sceneId: "1" } }); });
  await page.route("**/api/raytrace/frame", (route) => route.fulfill({ body: Buffer.alloc(4), headers: { "X-Render-Width": "1", "X-Render-Height": "1" } }));
  await page.route("**/api/raytrace/release", (route) => route.fulfill({ json: { ok: true } }));
  await page.locator("#liveRaytraceBtn").click();
  await expect.poll(() => !!sent).toBe(true);
  const part = sent!.parts.find((one) => one.look.frame)!, mesh = Buffer.from(part.stlB64, "base64"), heights: number[] = [];
  const [a, b, c, d] = part.look.frame!.slice(8) as [number, number, number, number];
  for (let at = 84; at < mesh.length; at += 50) for (const v of [12, 24, 36]) heights.push(a * mesh.readFloatLE(at + v) + b * mesh.readFloatLE(at + v + 4) + c * mesh.readFloatLE(at + v + 8) + d);
  expect(Math.min(...heights)).toBeCloseTo(7, 3);
  expect(Math.max(...heights)).toBeCloseTo(27, 3);
});
