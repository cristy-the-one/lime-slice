import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { answerSheet } from "./ask-sheet";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import type { Affine } from "../src/model-space.ts";

/**
 * Pose's list of parts as a tree: a + or − before each parent, a field that finds a part by name, and the list going to
 * the part that is clicked in the view. The parts are copies of one mesh, standing apart, linked as a small machine is.
 */
interface Doc { objects: { id: string; name: string; modelPose?: Affine; [key: string]: unknown }[]; assemblies: { members: unknown[] }[] }

const shots = process.env.LIME_SHOTS;
/** Name, parent, and where it stands along X and Y, mm. The cams make the list longer than its window. */
const MACHINE: [string, string | null, number, number][] = [
  ["Frame", null, 0, 0],
  ["Shaft", "Frame", 60, 0],
  ...Array.from({ length: 16 }, (_, k): [string, string, number, number] => [`Cam ${k + 1}`, "Shaft", 40 * (k % 8), 60 + 60 * Math.floor(k / 8)]),
  ["Crank", "Shaft", 0, 180],
  ["Handle", "Crank", 60, 180],
  ["Wing left", "Frame", 120, 180],
  ["Feather 1 left", "Wing left", 180, 180],
];
const id = (name: string) => (name === "Frame" ? "part" : `m-${name.toLowerCase().replaceAll(" ", "-")}`);

async function machine(page: Page): Promise<Doc> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/calibration_cube_20mm.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  const second = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await linkInPose(page, second, "part");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as Doc;
  const copy = doc.objects.find((row) => row.id === second)!;
  const at = (x: number, y: number): Affine => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [x, y, 0] });
  const place = new Map(MACHINE.map(([name, , x, y]) => [name, [x, y] as const]));
  doc.objects = MACHINE.map(([name, , x, y]) => ({ ...structuredClone(name === "Frame" ? doc.objects.find((row) => row.id === "part")! : copy), id: id(name), name, modelPose: at(x, y) }));
  doc.assemblies[0]!.members = MACHINE.map(([name, parent, x, y]) => {
    const [px, py] = parent ? place.get(parent)! : [0, 0];
    return { object: id(name), parent: parent && id(parent), offset: parent ? [x - px, y - py, 0] : [0, 0, 0], turn: [0, 0, 0] };
  });
  await open(page, doc);
  return doc;
}
async function open(page: Page, doc: Doc, edited = false): Promise<void> {
  await page.locator("#projectFile").setInputFiles({ name: "machine.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  if (edited) await answerSheet(page, "Discard unsaved changes?");
  // The last part's name tells this project from the one before, which may have as many parts.
  await expect(page.locator("#objectList .obj").last()).toContainText(doc.objects.at(-1)!.name);
  await page.locator("#tabPose").click();
  // The same name again in Pose: its list still holds the parts from before until the stage is drawn.
  await expect(tree(page).locator("[data-object]").last()).toHaveText(doc.objects.at(-1)!.name);
}

const tree = (page: Page) => page.locator("#posePanel .pose-tree");
const row = (page: Page, name: string) => tree(page).locator(`[data-object='${id(name)}']`);
const fold = (page: Page, name: string) => tree(page).locator(`[data-pose-fold='${id(name)}']`);
const rows = (page: Page) => tree(page).locator("[data-object]").allTextContents();
/** The row stands inside the list's own window, not scrolled out of it. */
const inWindow = (page: Page, name: string) => row(page, name).evaluate((node) => {
  const box = node.closest(".pose-tree")!.getBoundingClientRect(), at = node.getBoundingClientRect();
  return at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
});
/** A click on the part where the view draws it. */
async function clickInView(page: Page, name: string): Promise<void> {
  const canvas = page.locator("#pose");
  await page.locator("[data-pose-tool='move']").click();
  await expect.poll(async () => (await canvas.getAttribute("data-screen")) ?? "").toContain(`${id(name)}:`);
  const found = (await canvas.getAttribute("data-screen"))!.split(" ").find((part) => part.startsWith(`${id(name)}:`))!;
  await page.locator("[data-pose-tool='select']").click();
  const [x, y, width, height] = found.slice(id(name).length + 1).split(",").map(Number);
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + x! + width! / 2, box.y + y! + height! / 2);
  await expect(canvas).toHaveAttribute("data-selected", id(name));
}

test("a parent folds with − and opens with +, and stays as it was left", async ({ page }) => {
  const doc = await machine(page);
  expect(await rows(page)).toEqual(MACHINE.map(([name]) => name));
  // A part with nothing on it has nothing to fold.
  await expect(tree(page).locator("[data-pose-fold]")).toHaveCount(4);
  await expect(fold(page, "Shaft")).toHaveAttribute("aria-expanded", "true");
  await expect(fold(page, "Shaft")).toHaveAttribute("data-tip", "Hide the 18 parts on Shaft");

  await fold(page, "Crank").click();
  await fold(page, "Shaft").click();
  await expect(fold(page, "Shaft")).toHaveAttribute("aria-expanded", "false");
  await expect(fold(page, "Shaft")).toHaveAttribute("data-tip", "Show the 18 parts on Shaft");
  expect(await rows(page)).toEqual(["Frame", "Shaft", "Wing left", "Feather 1 left"]);
  if (shots) await page.locator("#posePanel").screenshot({ path: path.join(shots, "pose-tree-folded.png") });
  // The control keeps the focus, so Space opens it again; the crank under it is still folded.
  await expect(fold(page, "Shaft")).toBeFocused();
  await page.keyboard.press("Space");
  expect(await rows(page)).toEqual(MACHINE.map(([name]) => name).filter((name) => name !== "Handle"));

  // Picking another part, and an edit, draw the panel again. The folds hold.
  await row(page, "Wing left").click();
  await page.locator("[data-pose-glass]").click();
  await expect(fold(page, "Crank")).toHaveAttribute("aria-expanded", "false");
  // A parent can be folded over the part that is selected, and shows that it holds it.
  await row(page, "Feather 1 left").click();
  await fold(page, "Wing left").click();
  await expect(row(page, "Feather 1 left")).toHaveCount(0);
  await expect(fold(page, "Wing left").locator("..")).toHaveAttribute("data-holds-selected", "");
  // F2 opens the list down to the part it renames.
  await page.keyboard.press("F2");
  await expect(page.locator(".obj-rename input")).toBeFocused();
  await expect(row(page, "Feather 1 left")).toBeVisible();
  await page.keyboard.press("Escape");

  // Another project starts with everything open.
  await page.locator("#tabPrepare").click();
  doc.objects.at(-1)!.name = "Feather 2 left";
  await open(page, doc, true);
  expect(await rows(page)).toEqual([...MACHINE.slice(0, -1).map(([name]) => name), "Feather 2 left"]);
});

test("a part is found by name, with what it stands on", async ({ page }) => {
  await machine(page);
  const field = page.locator("#poseFind");
  const count = page.locator("#posePanel .pose-found");
  await fold(page, "Shaft").click();
  await expect(count).toBeHidden();
  // The key takes the focus at once: what is typed after it is in the field.
  await page.keyboard.press("/");
  await page.keyboard.type("CAM 1");
  await expect(field).toHaveValue("CAM 1");
  expect(await rows(page)).toEqual(["Frame", "Shaft", "Cam 1", "Cam 10", "Cam 11", "Cam 12", "Cam 13", "Cam 14", "Cam 15", "Cam 16"]);
  await expect(count).toHaveText("8 of 22 parts. Enter goes to the next.");
  await expect(row(page, "Cam 12").locator("mark")).toHaveText(["Cam 1"]);
  await expect(row(page, "Shaft").locator("mark")).toHaveCount(0);
  await expect(row(page, "Shaft").locator("..")).toHaveAttribute("data-on-the-way", "");
  if (shots) await page.locator("#posePanel").screenshot({ path: path.join(shots, "pose-tree-find.png") });
  // Enter goes from one to the next, Shift+Enter back, and round the end. The field keeps the focus.
  const canvas = page.locator("#pose");
  await page.keyboard.press("Enter");
  await expect(canvas).toHaveAttribute("data-selected", id("Cam 1"));
  await page.keyboard.press("Enter");
  await expect(canvas).toHaveAttribute("data-selected", id("Cam 10"));
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await expect(canvas).toHaveAttribute("data-selected", id("Cam 16"));
  await expect(field).toBeFocused();
  // Escape brings the whole list back, open at the part that was found.
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("");
  await expect(row(page, "Cam 16")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => inWindow(page, "Cam 16")).toBe(true);
  await expect(row(page, "Cam 5")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(field).not.toBeFocused();

  await page.keyboard.press("Control+f");
  await page.keyboard.type("rudder");
  await expect(count).toHaveText("No part is called “rudder”.");
  expect(await rows(page)).toEqual([]);
  // Finding only selects: with Link on, Enter links nothing.
  await field.fill("handle");
  await page.locator("[data-pose-tool='link']").click();
  await field.press("Enter");
  await expect(canvas).toHaveAttribute("data-selected", id("Handle"));
  await expect(page.locator("#posePanel")).toContainText("Parent: Crank");
  await expect(page.locator("#posePanel")).not.toContainText("Now choose the child.");
});

test("the list goes to the part that is clicked in the view", async ({ page }) => {
  await machine(page);
  await fold(page, "Shaft").click();
  await fold(page, "Frame").click();
  expect(await rows(page)).toEqual(["Frame"]);
  await clickInView(page, "Cam 14");
  await expect(row(page, "Cam 14")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => inWindow(page, "Cam 14")).toBe(true);
  // Folded over again and clicked again, though it is still the selected part.
  await fold(page, "Shaft").click();
  await expect(row(page, "Cam 14")).toHaveCount(0);
  await clickInView(page, "Cam 14");
  await expect.poll(() => inWindow(page, "Cam 14")).toBe(true);
  // A part whose row is on screen moves nothing, and a new drawing keeps the list where it is.
  const top = () => tree(page).evaluate((node) => node.scrollTop);
  const before = await top();
  expect(before).toBeGreaterThan(0);
  await row(page, "Cam 13").click();
  expect(await top()).toBe(before);
  // Looking for something else gives way to the click.
  await page.locator("#poseFind").fill("wing");
  await expect(row(page, "Cam 3")).toHaveCount(0);
  await clickInView(page, "Cam 3");
  await expect(page.locator("#poseFind")).toHaveValue("");
  await expect.poll(() => inWindow(page, "Cam 3")).toBe(true);
});
