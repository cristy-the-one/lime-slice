import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { plateClick } from "./plate-rows";

type V = [number, number, number];

/** A box the modeler reports as a solid, in its own CAD frame. */
function boxSolid(size: V): MockSolid {
  const [sx, sy, sz] = size;
  const c = (x: number, y: number, z: number): V => [x * sx, y * sy, z * sz];
  const quads: V[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const positions: number[] = [];
  const triangles: number[] = [];
  quads.forEach((quad, face) => {
    for (const tri of [
      [0, 1, 2],
      [0, 2, 3],
    ]) {
      for (const index of tri) positions.push(...quad[index]!);
      triangles.push(face);
    }
  });
  return {
    volumeMm3: sx * sy * sz,
    positions,
    triangles,
    faces: quads.map((_, id) => ({ id, areaMm2: 0 })),
    edges: [],
    stepFaces: [0, 0, 0, 0, 0, 0],
  };
}

/** The box, plus one triangle the fuse made, so two steps own faces. */
function fused(root: MockSolid): MockSolid {
  return {
    volumeMm3: root.volumeMm3 + 1,
    positions: [...root.positions, 2, 2, 10, 4, 2, 10, 3, 4, 10],
    triangles: [...root.triangles, 6],
    faces: [...root.faces, { id: 6, areaMm2: 1 }],
    edges: [],
    stepFaces: [0, 0, 0, 0, 0, 0, 1],
  };
}

const root = boxSolid([20, 20, 10]);

async function openModel(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: root.positions } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: () => root, apply: () => fused(root) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 4000 mm³");
}

test("colour by step shows two colours, and a section offset is typed or dragged", async ({ page }) => {
  await openModel(page);
  await page.locator("#modelToolBoolean").click();
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 4001 mm³");

  await page.locator("#modelLookOpen").click();
  await page.locator("#modelColourSteps").check();
  const swatches = page.locator(".mh-swatch");
  await expect(swatches).toHaveCount(2);
  const colours = await swatches.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
  expect(colours[0]).not.toBe(colours[1]);
  const painted = await page.locator("#model").getAttribute("data-face-colors");
  expect(painted?.split(" ").filter(Boolean)).toHaveLength(2);

  await page.locator("#modelHistoryTree [role=treeitem]").nth(1).hover();
  await expect(page.locator("#model")).toHaveAttribute("data-highlight", "1");

  await page.locator("#modelSection").check();
  await page.locator("#modelSectionOffset").fill("3");
  await expect(page.locator("#model")).toHaveAttribute("data-section", "10.00 10.00 8.00 0.00 0.00 1.00");

  await expect(page.locator("#model")).toHaveAttribute("data-section-handle", /^\d+ \d+$/);
  const handle = await page.locator("#model").getAttribute("data-section-handle");
  const box = await page.locator("#model").boundingBox();
  expect(box).toBeTruthy();
  const [x, y] = handle!.split(" ").map(Number);
  await page.mouse.move(box!.x + x!, box!.y + y!);
  await page.mouse.down();
  await page.mouse.move(box!.x + x! + 30, box!.y + y! + 20);
  await page.mouse.up();
  await expect(page.locator("#model")).not.toHaveAttribute("data-section", "10.00 10.00 8.00 0.00 0.00 1.00");
});

/** One pixel of the page, as red, green and blue. */
async function rgbAt(page: Page, at: [number, number]): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x: Math.round(at[0]), y: Math.round(at[1]), width: 1, height: 1 } });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = 1; c.height = 1;
    const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, [...png]);
}

function hueOf([r, g, b]: [number, number, number]): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min || 1;
  return ((max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60);
}

test("the section arrow keeps one size on screen and keeps its colour, lighter, when hot", async ({ page }) => {
  await openModel(page);
  await page.locator("#modelLookOpen").click();
  await page.locator("#modelSection").check();
  await page.locator("#modelSectionOffset").fill("3");
  const model = page.locator("#model");
  await expect(model).toHaveAttribute("data-section-arrow", /:/);
  const box = (await model.boundingBox())!;
  /** The arrow's foot and tip on the page, its length, and its head's middle, once the view is still. */
  const arrow = async () => {
    let last = "";
    await expect.poll(async () => {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const now = (await model.getAttribute("data-section-arrow")) ?? "";
      const still = now === last && now.includes(":");
      last = now;
      return still;
    }).toBe(true);
    const [foot, tip] = last.split(":").map((p) => p.split(",").map(Number) as [number, number]);
    const [hx, hy] = ((await model.getAttribute("data-section-handle")) ?? "").split(" ").map(Number);
    return {
      length: Math.hypot(tip![0] - foot![0], tip![1] - foot![1]),
      head: [box.x + hx!, box.y + hy!] as [number, number],
    };
  };
  await page.mouse.move(box.x + 8, box.y + box.height - 8);
  const rest = await arrow();
  // The standard arrow: its tip 0.78 of the 96 px unit from the plane, foreshortened as it leans.
  expect(rest.length).toBeLessThan(0.78 * 96 + 4);
  expect(rest.length).toBeGreaterThan(20);
  // In the inside colour, lighter while hot, never white (docs/plan-rotation-gizmo.md, rule 2).
  const want = hueOf([0xcd, 0x46, 0x3c]);
  const gap = (a: number) => Math.min(Math.abs(a - want), 360 - Math.abs(a - want));
  const cold = await rgbAt(page, rest.head);
  expect(gap(hueOf(cold)), `the arrow is drawn in the inside colour (${cold})`).toBeLessThan(14);
  await page.mouse.move(...rest.head);
  await expect(model).toHaveAttribute("data-section-hot", "1");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const hot = await rgbAt(page, rest.head);
  expect(gap(hueOf(hot)), `the hot arrow keeps its hue (${hot})`).toBeLessThan(14);
  expect(Math.min(...hot), `the hot arrow is not white (${hot})`).toBeLessThan(200);
  expect(hot[0] + hot[1] + hot[2], `the hot arrow is lighter (${cold} to ${hot})`).toBeGreaterThan(cold[0] + cold[1] + cold[2] + 15);
  // Zoomed in, the part grows on screen and the arrow keeps its length.
  // The wheel zooms at the pointer: over the solid, so the arrow keeps its place by the middle of the view.
  const [sx, sy, sw, sh] = ((await model.getAttribute("data-solid-screen")) ?? "").split(",").map(Number);
  await page.mouse.move(box.x + sx! + sw! / 2, box.y + sy! + sh! * 0.7);
  for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, -200);
  await page.mouse.move(box.x + 8, box.y + box.height - 8);
  await expect(model).toHaveAttribute("data-section-hot", "");
  const near = await arrow();
  expect(Math.abs(near.length - rest.length), `${rest.length} px, then ${near.length} px zoomed in`).toBeLessThan(3);
});

test("a section face is taken only right after Face, and another object starts the View menu over", async ({ page }) => {
  await openModel(page);
  await page.locator("#modelLookOpen").click();
  await page.locator("#modelSection").check();
  await page.locator("#modelSectionAxis [data-axis=face]").click();
  await expect(page.locator("#modelSectionNote")).toHaveText("Pick a flat face.");
  const [x, y, w, h] = ((await page.locator("#model").getAttribute("data-solid-screen")) ?? "").split(",").map(Number);
  const box = (await page.locator("#model").boundingBox())!;
  await page.mouse.click(box.x + x! + w! * 0.5, box.y + y! + h! * 0.5);
  const plane = await page.locator("#model").getAttribute("data-section");
  expect(plane, "the picked face is the plane").toBeTruthy();
  await expect(page.locator("#modelSectionNote")).toBeHidden();

  // A later face pick is for another tool: the plane stays.
  // The top face, clear of the View panel and the History card.
  const other = { x: box.x + x! + w! * 0.5, y: box.y + y! + h! * 0.12 };
  await page.mouse.click(other.x, other.y);
  await expect(page.locator("#model")).toHaveAttribute("data-section", plane!);
  // Face again arms the pick: the same click now moves the plane, so it was another face.
  if (await page.locator("#modelLookPanel").isHidden()) await page.locator("#modelLookOpen").click();
  await page.locator("#modelSectionAxis [data-axis=face]").click();
  await page.mouse.click(other.x, other.y);
  await expect(page.locator("#model")).not.toHaveAttribute("data-section", plane!);

  if (await page.locator("#modelLookPanel").isHidden()) await page.locator("#modelLookOpen").click();
  await page.locator("#modelColourSteps").check();
  await page.locator("#tabPrepare").click();
  await page.locator("#plateAddFile").setInputFiles({ name: "other.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await plateClick(page, "select", 1);
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await expect(page.locator("#modelSection"), "section is off on another object").not.toBeChecked();
  await expect(page.locator("#modelColourSteps")).not.toBeChecked();
  await expect(page.locator("#model")).not.toHaveAttribute("data-section", /./);
  await expect(page.locator("#modelSectionAxis [data-axis=z]")).toHaveAttribute("aria-pressed", "true");
});

test("View menu switches Normal, Step, Zebra, Curvature, and Surface grid (Isoparms)", async ({ page }) => {
  await openModel(page);
  await page.locator("#modelLookOpen").click();

  await expect(page.locator("#modelShading [data-shading=normal]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#modelZebraRow")).toBeHidden();
  await expect(page.locator("#modelCurvatureRow")).toBeHidden();

  // Zebra mode shows stripe & axis controls and updates canvas state.
  await page.locator("#modelShading [data-shading=zebra]").click();
  await expect(page.locator("#model")).toHaveAttribute("data-shading", "zebra");
  await expect(page.locator("#modelZebraRow")).toBeVisible();
  await expect(page.locator("#modelCurvatureRow")).toBeHidden();
  await expect(page.locator("#modelColourSteps")).not.toBeChecked();

  // Curvature mode defaults to Bend tightness (Radius) with warning threshold visible.
  await page.locator("#modelShading [data-shading=curvature]").click();
  await expect(page.locator("#model")).toHaveAttribute("data-shading", "curvature");
  await expect(page.locator("#modelCurvatureRow")).toBeVisible();
  await expect(page.locator("#modelCurvatureMode [data-curvature-mode=radius]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#modelCurvatureWarnRow")).toBeVisible();
  await page.locator("#modelCurvatureMode [data-curvature-mode=gaussian]").click();
  await expect(page.locator("#modelCurvatureWarnRow")).toBeHidden();

  // Independent Surface grid (Isoparms) toggle and Colour-by-step sync.
  await page.locator("#modelIsoparms").check();
  await expect(page.locator("#model")).toHaveAttribute("data-isoparms", "1");
  await page.locator("#modelColourSteps").check();
  await expect(page.locator("#modelShading [data-shading=step]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#model")).toHaveAttribute("data-shading", "step");
  await expect(page.locator("#model")).toHaveAttribute("data-isoparms", "1");

  // Hotkeys toggle Zebra (Alt+Z) and Isoparms (Alt+I) directly.
  await page.locator("#modelLookOpen").click();
  await page.keyboard.press("Alt+z");
  await expect(page.locator("#model")).toHaveAttribute("data-shading", "zebra");
  await page.keyboard.press("Alt+i");
  await expect(page.locator("#model")).toHaveAttribute("data-isoparms", "0");
});
