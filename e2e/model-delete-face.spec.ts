import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";

/**
 * DE4 (docs/plan-direct-edit.md): Delete on a picked face, from the selection bar, the Delete key and the palette, on a
 * mocked engine. With LIME_EDIT_API the last test runs it against the real modeler.
 */
type V = [number, number, number];
type Op = { kind?: string; faces?: (number | { index: number })[] };

function boxSolid(volume = 24_000): MockSolid {
  const c = (x: number, y: number, z: number): V => [x * 40, y * 30, z * 20];
  const quads: V[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const normals: V[] = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]];
  const positions: number[] = [];
  const triangles: number[] = [];
  quads.forEach((q, face) => {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const i of tri) positions.push(...q[i]!);
      triangles.push(face);
    }
  });
  return { volumeMm3: volume, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 1, normal: normals[id]! })), edges: [{ id: 0, lengthMm: 40, points: [0, 0, 0, 40, 0, 0] }] };
}

const canvas = (page: Page) => page.locator("#model");
const readout = (page: Page) => page.locator("#modelReadout");
const bar = (page: Page) => page.locator("#modelContextBar");

async function openBox(page: Page, refused = "") {
  const applied: Op[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxSolid().positions } }));
  await mockModelTree(page, {
    open: () => boxSolid(),
    apply: (request) => {
      if (refused) return { error: refused };
      applied.push(request.op as Op);
      return boxSolid(24_500);
    },
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(readout(page)).toContainText("Volume");
  return applied;
}

/** Click the middle of a face that is in view. */
async function pickFace(page: Page, face: number) {
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const row = (await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => item.split(":")).find(([id]) => id === String(face))!;
  const [x, y] = row[1]!.split(",").map(Number);
  await page.mouse.click(frame.x + x!, frame.y + y!);
}

test("Delete takes the picked face off: from the bar, the key and the palette", async ({ page }) => {
  const applied = await openBox(page);
  await pickFace(page, 5);
  await bar(page).locator('[data-action="delete-face"]').click();
  await expect.poll(() => applied.length).toBe(1);
  expect(applied[0]).toEqual({ kind: "deleteFaces", faces: [5] });
  await expect(readout(page)).toHaveText(/^Face deleted\. .*Volume 24500 mm³/);
  await expect(page.locator("#modelHistoryTree")).toContainText("Delete face");

  await page.locator("#modelUndo").click();
  await expect(readout(page)).toContainText("Volume 24000");
  await pickFace(page, 1);
  await page.keyboard.press("Delete");
  await expect.poll(() => applied.length).toBe(2);
  expect(applied[1]!.faces).toEqual([1]);

  await page.locator("#modelUndo").click();
  await expect(readout(page)).toContainText("Volume 24000");
  await pickFace(page, 5);
  await page.keyboard.down("Shift");
  await pickFace(page, 1);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("Delete face");
  await page.keyboard.press("Enter");
  await expect.poll(() => applied.length).toBe(3);
  expect([...applied[2]!.faces!].sort()).toEqual([1, 5]);
  await expect(readout(page)).toHaveText(/^Deleted 2 faces\./);
});

test("with nothing picked it says so, and a face that cannot go stays with the reason", async ({ page }) => {
  const why = "The faces around this one cannot meet to close the gap, so nothing was deleted.";
  const applied = await openBox(page, why);
  await page.keyboard.press("Delete");
  await expect(page.locator(".toast, #modelReadout").filter({ hasText: "Pick a face to delete." }).first()).toBeVisible();
  await pickFace(page, 5);
  await page.keyboard.press("Delete");
  await expect(readout(page)).toContainText(why);
  expect(applied).toEqual([]);
  await expect(page.locator("#modelHistoryTree")).not.toContainText("Delete");
});

test("on the real modeler a hole's wall fills the hole, and Undo has it back", async ({ page, request }) => {
  const api = process.env.LIME_EDIT_API;
  test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
  test.setTimeout(120_000);
  const probe = await request.post(`${api}/api/model/tree`, { data: { call: "open", key: "delete-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 } });
  test.skip(typeof ((await probe.json().catch(() => ({}))) as { volumeMm3?: number }).volumeMm3 !== "number", "this engine has no OCCT modeler");
  await request.post(`${api}/api/model/tree`, { data: { call: "close", key: "delete-probe" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("http://127.0.0.1:43118/**", async (route) => {
    await route.fulfill({ response: await route.fetch({ url: route.request().url().replace("http://127.0.0.1:43118", api!), timeout: 120_000 }) });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  for (const [id, value] of Object.entries({ modelDx: 40, modelDy: 30, modelDz: 20 })) await page.locator(`#${id}`).fill(String(value));
  await page.locator("#modelApply").click();
  await expect(readout(page)).toContainText("Volume 24000 mm³", { timeout: 60_000 });
  // A hole in the top, big enough to click its wall, by the tool a person uses. The real modeler's face 5 is the top;
  // its place is read before the hole, which numbers the faces anew.
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const top = (await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => item.split(":")).find(([id]) => id === "5")![1]!.split(",").map(Number);
  await pickFace(page, 5);
  const faces = async () => (await canvas(page).getAttribute("data-faces"))!.split(" ").length;
  const before = await faces();
  await page.locator("#modelToolHole").click();
  await page.locator("#modelHoleR").fill("16");
  await page.locator("#modelApply").click();
  await expect(readout(page)).toContainText("Hole.", { timeout: 60_000 });
  const drilled = Number(/Volume ([\d.]+)/.exec((await readout(page).textContent())!)![1]);
  expect(drilled).toBeCloseTo(24_000 - Math.PI * 64 * 12, 1);
  expect(await faces()).toBeGreaterThan(before);
  // Into the hole, line by line: past its near rim the far wall is in view.
  let kind: string | null = null;
  for (let up = 40; up >= -40 && kind !== "cylinder"; up -= 8) {
    await page.mouse.click(frame.x + top[0]!, frame.y + top[1]! - up);
    // The row follows a pick on the next frame.
    await page.waitForTimeout(100);
    kind = await bar(page).getAttribute("data-kind");
  }
  expect(kind, "a click into the hole picks its wall").toBe("cylinder");
  await page.keyboard.press("Delete");
  await expect(readout(page)).toContainText("Volume 24000 mm³", { timeout: 60_000 });
  await expect(page.locator("#modelHistoryTree")).toContainText("Delete");
  await page.locator("#modelUndo").click();
  await expect(readout(page)).toContainText(`Volume ${drilled}`, { timeout: 60_000 });
});
