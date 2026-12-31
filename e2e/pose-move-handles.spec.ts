import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { openPose } from "./kit";

/** Move's handles in Pose, and the guides that say what a part lines up with (the owner, 2026-12-31). */
const shots = "test-results/pose-move-handles";
type XY = [number, number];

/** The cube selected in Move at x, y, z; the ledge stands from -15 to 50 in x, its thin end from 10 to 20 in z. */
async function open(page: Page, at: [number, number, number]): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await idleEngine(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
  await openPose(page);
  await page.locator("#posePanel [data-pose-action='select'][data-object='part']").click();
  await page.keyboard.press("m");
  for (const [k, value] of at.entries()) {
    const field = page.locator(`#poseMove${"XYZ"[k]}`);
    await field.fill(String(value));
    await field.press("Enter");
    await expect(field).toHaveValue(String(value));
  }
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}
const pose = (page: Page) => page.locator("#pose");
const drawn = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function handle(page: Page, name: string): Promise<XY> {
  await expect(pose(page)).toHaveAttribute("data-move-handles", new RegExp(`(^| )${name}:`));
  await drawn(page);
  return (await pose(page).getAttribute("data-move-handles"))!.split(" ").find((row) => row.startsWith(`${name}:`))!.split(":")[1]!.split(",").map(Number) as XY;
}
const place = async (page: Page) => Promise.all(["X", "Y", "Z", "Rx", "Ry", "Rz"].map(async (key) => Number(await page.locator(`#poseMove${key}`).inputValue())));
async function drag(page: Page, from: XY, by: XY, keep = true): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 6 });
  if (keep) await page.mouse.up();
}

test("an arrow moves the part along its axis alone, in one undo step; Escape puts it back; a number is the way", async ({ page }) => {
  await open(page, [70, 40, 0]);
  const x = await handle(page, "arrow-x"), z = await handle(page, "arrow-z");
  await drag(page, z, [0, -80]);
  const up = await place(page);
  expect(up[2]).toBeGreaterThan(3);
  expect([up[0], up[1], up[3], up[4], up[5]]).toEqual([70, 40, 0, 0, 0]);
  await page.keyboard.press("Control+z");
  await expect(page.locator("#poseMoveZ")).toHaveValue("0");

  await drag(page, x, [70, 20], false);
  await expect(page.locator(".move-readout")).toHaveText(/^X \+\d+\.\d\d mm$/);
  expect((await place(page))[0]).toBeGreaterThan(72);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await place(page)).toEqual([70, 40, 0, 0, 0, 0]);
  await expect(page.locator(".move-readout")).toBeHidden();

  await page.mouse.move(...x);
  await page.mouse.down();
  await page.keyboard.type("-12.5");
  await expect(page.locator(".move-readout")).toHaveText("X -12.5 mm");
  await page.keyboard.press("Enter");
  await page.mouse.up();
  expect(await place(page)).toEqual([57.5, 40, 0, 0, 0, 0]);
});

test("a square moves it in its plane, an arc turns it, and Shift goes in whole steps", async ({ page }) => {
  await open(page, [70, 40, 0]);
  await drag(page, await handle(page, "plane-z"), [60, 30]);
  const flat = await place(page);
  expect(flat[2]).toBe(0);
  expect(Math.hypot(flat[0]! - 70, flat[1]! - 40)).toBeGreaterThan(5);

  const arc = await handle(page, "arc-z");
  await page.keyboard.down("Shift");
  await drag(page, arc, [70, -25], false);
  await expect(page.locator(".ring-readout:visible"), "the whole ring stands in while it turns").toHaveText(/^Z [+\u2212-]\d+°$/);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const turned = await place(page);
  expect(Math.abs(turned[5]!)).toBeGreaterThanOrEqual(15);
  expect(turned[5]! % 15).toBeCloseTo(0, 6);
  expect(turned.slice(0, 3).map((v, k) => Math.abs(v - flat[k]!) < 0.02)).toEqual([true, true, true]);
  // The handles are back where they were.
  await handle(page, "arc-z");
});

test("the guides say what is in the way and how far off, and what the part stands in", async ({ page }) => {
  await open(page, [66, 6, 4]);
  await expect(page.locator(".move-guides span"), "calm until a handle is pointed at").toHaveCount(0);
  await page.mouse.move(...await handle(page, "arrow-x"));
  // The cube reaches from 56, and the ledge to 38.
  await expect(pose(page)).toHaveAttribute("data-guides", /^-x \S+ 18\.00$/);
  await expect(page.locator(".move-guides span")).toHaveText("18.0 mm");
  await page.screenshot({ path: path.join(shots, "guides.png") });
  await page.mouse.move(700, 850);
  await expect(page.locator(".move-guides span")).toHaveCount(0);
  // Into it: outlined and named, and no way to it is claimed.
  await page.mouse.move(...await handle(page, "arrow-x"));
  await page.mouse.down();
  await page.keyboard.type("-40");
  await expect(pose(page)).toHaveAttribute("data-runs-into", /\S/);
  await expect(page.locator(".move-guides .is-into")).toHaveText("in overhang_ledge.stl");
  await page.screenshot({ path: path.join(shots, "runs-into.png") });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(pose(page)).not.toHaveAttribute("data-runs-into", /./);
  // Another tool has none of it.
  await page.keyboard.press("Escape");
  await expect(pose(page)).not.toHaveAttribute("data-move-handles", /./);
  await expect(page.locator(".move-guides span")).toHaveCount(0);
});

test("from any side the arcs and squares stand in the corner that faces the camera", async ({ page }) => {
  await open(page, [70, 40, 0]);
  const middle = async () => { const all = await Promise.all(["arc-x", "arc-y", "arc-z"].map((name) => handle(page, name))); return Math.min(...[[0, 1], [1, 2], [0, 2]].map(([a, b]) => Math.hypot(all[a!]![0] - all[b!]![0], all[a!]![1] - all[b!]![1]))); };
  for (const from of ["1,-1.15,0.72", "-1,-1,0.8", "-1,1,0.8", "1,1,0.8"]) {
    await pose(page).evaluate((canvas, side) => { (canvas as HTMLCanvasElement).dataset.lookFrom = side; }, from);
    await expect(pose(page)).toHaveAttribute("data-camera-from", from);
    await drawn(page);
    expect(await middle(), `seen from ${from}, the three are apart`).toBeGreaterThan(60);
  }
  // From straight above, the arrow that points at the eye is gone, and so is what lies edge-on.
  await pose(page).evaluate((canvas) => { (canvas as HTMLCanvasElement).dataset.lookFrom = "0,-0.02,1"; });
  await expect(pose(page)).toHaveAttribute("data-camera-from", "0,-0.02,1");
  await expect(pose(page)).not.toHaveAttribute("data-move-handles", /arrow-z/);
  await handle(page, "arrow-x");
});
