import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { openPose, setMaterial } from "./kit";

/** The material designer says what fits where, on the graph itself (the owner, 2026-12-31). */
const shots = "test-results/designer-hints";

async function openDesigner(page: Page, material = "steel"): Promise<Locator> {
  await idleEngine(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  return load(page, material);
}
async function load(page: Page, material: string): Promise<Locator> {
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await openPose(page);
  await setMaterial(page, material);
  return reopen(page);
}
async function reopen(page: Page): Promise<Locator> {
  await page.locator("#posePanel [data-pose-material]").click();
  await page.locator("#materialDesign").click();
  await expect(page.locator("#materialDesigner")).toBeVisible();
  return page.locator("#materialDesigner");
}
const nodes = (designer: Locator) => designer.locator("[data-node]");
const wires = (designer: Locator) => designer.locator(".designer-wire");
const hint = (designer: Locator) => designer.locator(".designer-hint");
const middle = async (one: Locator) => { const box = (await one.boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2] as const; };

test("a plug shows what fits it: pointing tries it on, leaving takes it off, a click keeps it", async ({ page }) => {
  const designer = await openDesigner(page), colour = designer.locator('[data-node="surface"] [data-key="colour"] > span');
  await expect(nodes(designer)).toHaveCount(1);
  await expect(designer.locator('[data-plug="in-colour"]'), "no pattern yet: the plug waits for one").toHaveAttribute("data-gap", "");
  await colour.hover();
  await expect(hint(designer)).toContainText("through a Colour ramp");
  await expect(hint(designer).locator("[data-offer]")).toHaveText(["Noise", "Rings", "Stripes", "Cells", "Checks", "Bricks", "Distance", "Angle"]);
  await expect(hint(designer).locator("[data-offer] img[src^='data:image/png']")).toHaveCount(8);
  await hint(designer).locator('[data-offer="Rings"]').hover();
  await expect(designer.locator(".designer-node.is-fresh")).toHaveCount(2);
  await expect(wires(designer)).toHaveCount(2);
  await page.screenshot({ path: path.join(shots, "tried-on.png") });
  await page.mouse.move(40, 860);
  await expect(hint(designer)).toBeHidden();
  await expect(nodes(designer), "it was only tried on").toHaveCount(1);
  await expect(designer.locator("#designerUndo")).toBeDisabled();
  await colour.hover();
  await hint(designer).locator('[data-offer="Rings"]').click();
  await expect(nodes(designer)).toHaveCount(3);
  await expect(designer.locator("[data-gap]")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(nodes(designer), "one step").toHaveCount(1);
});

test("a new node asks where it goes, and a wire let go over nothing asks the same", async ({ page }) => {
  const designer = await openDesigner(page);
  await designer.locator("#designerAdd").selectOption("noise");
  await expect(hint(designer)).toContainText("Goes nowhere yet");
  await expect(hint(designer).locator("[data-offer]")).toHaveText(["Colour", "Roughness", "Metal", "Bump, mm"]);
  const out = designer.locator('[data-node="noise1"] [data-plug="out"]');
  await expect(out).toHaveAttribute("data-gap", "");
  // It lands beside Surface, not on it.
  const [noise, surface] = [(await designer.locator('[data-node="noise1"]').boundingBox())!, (await designer.locator('[data-node="surface"]').boundingBox())!];
  expect(noise.x + noise.width <= surface.x || noise.y >= surface.y + surface.height || surface.y >= noise.y + noise.height).toBe(true);
  // The name says what it does, with an example.
  await page.mouse.move(40, 860);
  await designer.locator('[data-node="noise1"] .designer-node-head b').hover();
  await expect(hint(designer).locator(".designer-chain b")).toHaveText(["Noise", "Colour ramp", "Colour"]);
  await page.mouse.move(40, 860);
  await expect(hint(designer)).toBeHidden();

  const from = await middle(out);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(300, 700, { steps: 4 });
  await page.mouse.up();
  await expect(hint(designer).locator("[data-offer]")).toHaveCount(4);
  await hint(designer).locator('[data-offer="Bump, mm"]').click();
  await expect(nodes(designer)).toHaveCount(3);
  await expect(designer.locator("[data-gap]")).toHaveCount(0);
});

test("a number dropped on a colour gets its Colour ramp by itself, with the mouse and with the keyboard", async ({ page }) => {
  const designer = await openDesigner(page);
  await designer.locator("#designerAdd").selectOption("cells");
  const out = designer.locator('[data-node="cells1"] [data-plug="out"]'), colour = designer.locator('[data-node="surface"] [data-plug="in-colour"]');
  await page.mouse.move(40, 860);
  await page.mouse.move(...await middle(out));
  await page.mouse.down();
  await page.mouse.move(...await middle(colour), { steps: 5 });
  await expect(colour).toHaveAttribute("data-via", "+ Colour ramp");
  await page.mouse.up();
  await expect(designer.locator('[data-node="ramp1"]')).toBeVisible();
  await expect(wires(designer)).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(wires(designer)).toHaveCount(0);
  await out.focus();
  await page.keyboard.press("Enter");
  await colour.focus();
  await page.keyboard.press("Enter");
  await expect(wires(designer)).toHaveCount(2);
});

test("effects are laid one over the other, and the part takes the result", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => { if (/THREE\.WebGLProgram/.test(message.text())) errors.push(message.text()); });
  page.on("pageerror", (error) => errors.push(error.message));
  const designer = await openDesigner(page), effect = (name: string) => designer.locator(`.designer-effects [data-offer="${name}"]`);
  await designer.locator("#designerEffects").click();
  await expect(designer.locator(".designer-effects [data-offer]")).toHaveCount(20);
  await effect("Gold veins").hover();
  await expect(designer.locator(".designer-how .designer-chain b")).toHaveText(["Bend", "Noise", "Math", "Metal"]);
  await expect(designer.locator(".designer-node.is-fresh")).not.toHaveCount(0);
  await effect("Rust").click();
  await expect(designer.locator('[data-node="mix1"]')).toBeVisible();
  const rusty = await nodes(designer).count();
  await effect("Hammered").click();
  await expect(nodes(designer)).toHaveCount(rusty + 2);
  await expect(designer.locator("[data-gap]")).toHaveCount(0);
  // Everything is in view, beside the card.
  const card = (await designer.locator(".designer-effects").boundingBox())!;
  for (const one of await nodes(designer).all()) expect((await one.boundingBox())!.x).toBeGreaterThanOrEqual(card.x + card.width);
  await page.screenshot({ path: path.join(shots, "effects.png") });
  // Escape shuts the card, and only then the designer.
  await page.keyboard.press("Escape");
  await expect(designer.locator(".designer-effects")).toBeHidden();
  await designer.locator("#designerName").fill("old iron");
  await designer.locator("#designerSave").click();
  await expect(page.locator("#posePanel [data-pose-material]")).toHaveText("Old iron");
  expect(errors).toEqual([]);
});

test("Hints off is remembered, and leaves the board as it is", async ({ page }) => {
  let designer = await openDesigner(page);
  const toggle = () => designer.locator("#designerHints");
  await expect(toggle()).toHaveAttribute("aria-pressed", "true");
  await toggle().click();
  await expect(toggle()).toHaveAttribute("aria-pressed", "false");
  await expect(designer.locator("[data-gap]")).toHaveCount(0);
  await designer.locator('[data-node="surface"] [data-key="colour"] > span').hover();
  // Kept: proves an absence (no hint comes); one takes a moment to open.
  await page.waitForTimeout(600);
  await expect(hint(designer)).toBeHidden();
  await designer.locator("#designerAdd").selectOption("noise");
  await expect(nodes(designer)).toHaveCount(2);
  await expect(hint(designer)).toBeHidden();
  await page.keyboard.press("Escape");
  // Another day: the window starts anew.
  await page.reload();
  designer = await load(page, "steel");
  await expect(toggle()).toHaveAttribute("aria-pressed", "false");
  await toggle().click();
  await expect(designer.locator("[data-gap]")).not.toHaveCount(0);
});

test("the hints work with the keyboard alone", async ({ page }) => {
  const designer = await openDesigner(page);
  await designer.locator("#designerHints").focus();
  await page.keyboard.press("Tab");
  await designer.locator('[data-node="surface"] [data-plug="in-roughness"]').focus();
  await expect(hint(designer)).toContainText("0 mirrors, 1 is chalk");
  await page.keyboard.press("ArrowDown");
  await expect(hint(designer).locator('[data-offer="Noise"]')).toBeFocused();
  await expect(nodes(designer), "tried on under the keyboard too").toHaveCount(3);
  await page.keyboard.press("ArrowRight");
  await expect(hint(designer).locator('[data-offer="Rings"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(hint(designer)).toBeHidden();
  await expect(nodes(designer)).toHaveCount(1);
  await expect(designer.locator('[data-node="surface"] [data-plug="in-roughness"]')).toBeFocused();
  // An arrow brings it back, on its first offer, and Enter takes that.
  await page.keyboard.press("ArrowDown");
  await expect(hint(designer).locator('[data-offer="Noise"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(nodes(designer)).toHaveCount(3);
  await expect(hint(designer)).toBeHidden();
  await page.keyboard.press("Control+z");
  await expect(nodes(designer), "the keys still reach the designer").toHaveCount(1);
});
