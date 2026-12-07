import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";

/** Rename object (docs/plan-dont-print.md section 5): F2, the command or a double-click on the name, in Prepare and Pose. */

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
const shots = process.env.LIME_SHOTS ?? path.join("test-results", "rename-object");

/** The cube ("part") and the ledge, the ledge selected. Returns the ledge's id. */
async function cubeAndLedge(page: Page): Promise<string> {
  fs.mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", (route) => route.fulfill({ json: cube }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  return (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
}

const field = (page: Page) => page.getByRole("textbox", { name: "Object name" });
const nameIn = (page: Page, id: string) => page.locator(`#objectList [data-plate-select='${id}'] b`);
const poseRow = (page: Page, id: string) => page.locator(`#posePanel .pose-tree [data-object='${id}']`);

async function saved(page: Page) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await download.path())!, "utf8"));
}

test("F2 renames the selected part everywhere, the slice stays current, and Ctrl+Z takes it back", async ({ page }) => {
  const ledge = await cubeAndLedge(page);
  const was = (await nameIn(page, ledge).textContent())!;
  const sliced = page.waitForResponse("**/api/slice");
  await page.locator("#slice").click();
  await sliced;
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.keyboard.press("3");
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("F2");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue(was);
  await page.screenshot({ path: path.join(shots, "prepare.png") });
  await page.keyboard.type("  Front hook ");
  // A redraw of the list while the name is typed does not lose it.
  await page.evaluate(() => document.querySelector('[data-slot="objectList"]')!.replaceChildren(...document.querySelector('[data-slot="objectList"]')!.cloneNode(true).childNodes));
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveCount(0);
  await expect(nameIn(page, ledge)).toHaveText("Front hook");
  await expect(page.locator("#export"), "a name changes no toolpath").toHaveAttribute("data-slice", "current");

  // Escape and an empty name change nothing.
  await page.keyboard.press("F2");
  await field(page).fill("Nope");
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveCount(0);
  await page.keyboard.press("F2");
  await field(page).fill("   ");
  await page.keyboard.press("Enter");
  await expect(nameIn(page, ledge)).toHaveText("Front hook");

  const doc = await saved(page);
  expect(doc.objects.find((row: { id: string }) => row.id === ledge).name).toBe("Front hook");

  await page.keyboard.press("2");
  await expect(poseRow(page, ledge)).toHaveText("Front hook");
  await page.keyboard.press("3");
  await page.keyboard.press("Control+z");
  await expect(nameIn(page, ledge)).toHaveText(was);
  await page.keyboard.press("Control+Shift+z");
  await expect(nameIn(page, ledge)).toHaveText("Front hook");
});

test("a double-click on a name renames that part, and leaving the field keeps the name", async ({ page }) => {
  const ledge = await cubeAndLedge(page);
  // The cube is not selected: the first click selects it, which draws the list again.
  await nameIn(page, "part").dblclick();
  await expect(field(page)).toBeFocused();
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", "part");
  await field(page).fill("<b>Cube</b>");
  await nameIn(page, ledge).click();
  await expect(field(page)).toHaveCount(0);
  await expect(nameIn(page, "part"), "a name is text, never markup").toHaveText("<b>Cube</b>");
});

test("in Pose a rename keeps the joint, and says which saved animation names the part", async ({ page }) => {
  const ledge = await cubeAndLedge(page);
  const was = (await nameIn(page, ledge).textContent())!;
  await page.locator("[data-plate-select='part']").click();
  await linkInPose(page, ledge, "part");
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  const doc = await saved(page);
  const member = doc.assemblies[0].members.find((row: { object: string }) => row.object === ledge);
  member.joint = { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 };
  doc.mcpModel = { ...(doc.mcpModel ?? {}), animations: { coast: { source: `fn main() { a.key(1.0, Pose::new().set(${JSON.stringify(was)}, 60.0)); }`, params: {}, assembly: doc.assemblies[0].id } } };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "coast.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await page.keyboard.press("2");

  // The other part first: no animation names it.
  await poseRow(page, "part").dblclick();
  await field(page).fill("Base");
  await expect(page.locator(".obj-rename p")).toBeEmpty();
  await page.keyboard.press("Enter");
  await expect(poseRow(page, "part")).toHaveText("Base");
  await expect(page.locator("#toasts")).not.toContainText("The animation");

  await poseRow(page, ledge).click();
  await page.keyboard.press("F2");
  await field(page).fill("Axle");
  const line = `The animation coast names ${was}: change it there too.`;
  await expect(page.locator(".obj-rename p")).toHaveText(line);
  await page.screenshot({ path: path.join(shots, "pose.png") });
  await page.keyboard.press("Enter");
  await expect(poseRow(page, ledge)).toHaveText("Axle");
  await expect(page.locator("#toasts")).toContainText(line);

  const after = await saved(page);
  expect(after.assemblies[0].members).toEqual(doc.assemblies[0].members);
  expect(after.objects.map((row: { name: string }) => row.name).sort()).toEqual(["Axle", "Base"]);
});

test("the command is listed, with its reason outside Prepare and Pose", async ({ page }) => {
  await cubeAndLedge(page);
  await page.keyboard.press("1");
  await expect(page.locator("#tabModel")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("rename object");
  const row = page.locator('#paletteList [data-id="plate-rename"]');
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toHaveAttribute("title", "Rename object is in Prepare and Pose.");
  await page.keyboard.press("Escape");
  await expect(page.locator("#palette")).toBeHidden();
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("rename object");
  await row.click();
  await expect(field(page)).toBeFocused();
});
