/** Model with parts on the plate and none open: the parts stay in front, one click opens one, and a mesh says what it needs. */
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { openApp } from "./auto-slice";
import { mockModelTree } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";

const shots = path.join(process.cwd(), "output", "playwright");
const canvas = (page: Page) => page.locator("#model");
const card = (page: Page) => page.locator("#modelEmpty");
const says = (page: Page) => page.locator(".model-says");
const selected = (page: Page) => page.locator("#prepare").getAttribute("data-plate-selected");
const cursor = (page: Page) => canvas(page).evaluate((node) => (node as HTMLElement).style.cursor);

function solidOf(spec: PrimitiveSpec) {
  const positions = [...primitiveMesh(spec)].map((v, i) => v + spec.origin[i % 3]!);
  return { volumeMm3: 1000, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 0 }], edges: [] };
}

/** Two boxes made in Model and an STL beside them, which is left selected. */
async function threeParts(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: {} }));
  await mockModelTree(page, { open: (request) => solidOf(request.primitive as PrimitiveSpec), apply: (_request, solid) => solid });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await page.locator("#tabModel").click();
  for (const count of [1, 2]) {
    await page.locator("#modelToolNew").click();
    await page.locator("#modelApply").click();
    await expect(page.locator("#objectList .obj")).toHaveCount(count);
  }
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  await expect(page.locator("#modelEmptyTitle")).toHaveText("This object is a mesh");
}

async function nothingSelected(page: Page) {
  await page.locator("#tabPose").click();
  await page.locator("[data-pose-action='deselect']").click();
  await page.locator("#tabModel").click();
  await expect.poll(() => selected(page)).toBe("");
}

/** Move the pointer over the view until it is on the part whose id passes, and leave it there. */
async function pointAt(page: Page, wanted: (id: string) => boolean) {
  await expect(async () => {
    const box = (await canvas(page).boundingBox())!;
    const [x0, y0, w, h] = ((await canvas(page).getAttribute("data-context-screen")) ?? "").split(",").map(Number) as [number, number, number, number];
    const low = box.y + Math.min(y0 + h, box.height - 150);
    for (let y = box.y + Math.max(y0, 60) + 8; y < low; y += Math.max(12, h / 9)) {
      for (let x = box.x + Math.max(x0, 0) + 8; x < box.x + Math.min(x0 + w, box.width); x += Math.max(12, w / 14)) {
        await page.mouse.move(x, y);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const id = await canvas(page).getAttribute("data-hover-object");
        if (id && wanted(id)) return;
      }
    }
    throw new Error("no such part under the pointer");
  }).toPass({ timeout: 60_000 });
}

test("with nothing selected the parts stay in front, the card stands below them, and a click opens one", async ({ page }) => {
  await threeParts(page);
  const mesh = (await selected(page))!;
  await nothingSelected(page);
  await expect(canvas(page), "all three stand in front, in their colours").toHaveAttribute("data-context-front", "3");
  await expect(page.locator("#modelEmptyTitle")).toHaveText("Click a part to edit it");
  await expect(card(page)).not.toContainText("Start a solid");
  const view = (await canvas(page).boundingBox())!;
  const at = (await card(page).boundingBox())!;
  expect(at.y, "the card leaves the middle of the view free").toBeGreaterThan(view.y + view.height * 0.7);

  await pointAt(page, (id) => id !== mesh);
  expect(await cursor(page)).toBe("pointer");
  await expect(says(page)).toBeHidden();
  await expect(page.locator('.lime-tip[data-open="true"]'), "no button's tip over the view").toHaveCount(0);
  const id = (await canvas(page).getAttribute("data-hover-object"))!;
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => selected(page)).toBe(id);
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await expect(card(page)).toBeHidden();
  await expect(canvas(page), "the others step back behind the open one").toHaveAttribute("data-context-front", "0");
  await expect(canvas(page)).toHaveAttribute("data-context-count", "2");
});

test("over a mesh the pointer says no and a line says what helps, with nothing open and beside an open solid", async ({ page }) => {
  await threeParts(page);
  const mesh = (await selected(page))!;
  await expect(canvas(page), "the selected mesh stands in front of the others").toHaveAttribute("data-context-front", "1");
  await nothingSelected(page);
  await pointAt(page, (id) => id === mesh);
  expect(await cursor(page)).toBe("not-allowed");
  await expect(says(page)).toHaveText("overhang_ledge.stl is a mesh. Click it for Open in Model.");
  fs.mkdirSync(shots, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, "model-over-a-mesh.png") });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => selected(page)).toBe(mesh);
  await expect(page.locator("#modelEmptyTitle")).toHaveText("This object is a mesh");
  await expect(page.locator("#modelEmptyOpenMesh")).toHaveClass(/primary/);
  await expect(says(page), "the card says the rest").toBeHidden();

  // Another part opens with one click from here too; then the mesh is behind an open solid.
  await pointAt(page, (id) => id !== mesh);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await pointAt(page, (id) => id === mesh);
  expect(await cursor(page)).toBe("not-allowed");
  await expect(says(page)).toHaveText("overhang_ledge.stl is a mesh. Ctrl-click it for Open in Model.");
  await page.mouse.move(700, 10);
  await expect(says(page)).toBeHidden();
  expect(await cursor(page)).toBe("");
});

test("Boolean with an object refuses a mesh under the pointer, and says why", async ({ page }) => {
  await threeParts(page);
  const mesh = (await selected(page))!;
  await nothingSelected(page);
  await pointAt(page, (id) => id !== mesh);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await page.locator("#modelToolBoolean").click();
  await page.locator('#modelPrim [data-kind="object"]').click();
  await expect(canvas(page)).toHaveAttribute("data-object-picking", "1");
  await pointAt(page, (id) => id === mesh);
  expect(await cursor(page)).toBe("not-allowed");
  await expect(says(page)).toHaveText("overhang_ledge.stl is a mesh, so it cannot be a tool. Open it in Model first.");
});
