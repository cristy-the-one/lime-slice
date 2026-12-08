import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree } from "./model-tree-mock";
import { settled } from "./settle";

const shots = path.resolve("test-results/measure-feature");
fs.mkdirSync(shots, { recursive: true });

type V = [number, number, number];

/**
 * The same 20 × 20 × 10 mm box as the Measure snap spec, with every face reported as a cylinder of radius 2 mm.
 * A click on any face then has a diameter to read. The axis is one the face's triangles actually span.
 */
function cylinderSolid() {
  const c = (x: number, y: number, z: number): V => [x * 20, y * 20, z * 10];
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
  quads.forEach((q, face) => {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const i of tri) positions.push(...q[i]!);
      triangles.push(face);
    }
  });
  const corners: V[] = [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)];
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const edges = pairs.map(([a, b], id) => {
    const pa = corners[a!]!;
    const pb = corners[b!]!;
    return { id, lengthMm: Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), points: [...pa, ...pb] };
  });
  const alongX: V = [1, 0, 0];
  const alongZ: V = [0, 0, 1];
  const faces = [
    { id: 0, areaMm2: 400, surface: "cylinder", radiusMm: 2, axis: alongX, axisPoint: [0, 10, 0] as V },
    { id: 1, areaMm2: 400, surface: "cylinder", radiusMm: 2, axis: alongX, axisPoint: [0, 10, 10] as V },
    { id: 2, areaMm2: 200, surface: "cylinder", radiusMm: 2, axis: alongZ, axisPoint: [10, 0, 0] as V },
    { id: 3, areaMm2: 200, surface: "cylinder", radiusMm: 2, axis: alongZ, axisPoint: [10, 20, 0] as V },
    { id: 4, areaMm2: 200, surface: "cylinder", radiusMm: 2, axis: alongZ, axisPoint: [0, 10, 0] as V },
    { id: 5, areaMm2: 200, surface: "cylinder", radiusMm: 2, axis: alongZ, axisPoint: [20, 10, 0] as V },
  ];
  return { volumeMm3: 4000, positions, triangles, faces, edges };
}

async function openCylinder(page: Page) {
  const solid = cylinderSolid();
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: solid.positions } }));
  await mockModelTree(page, { open: () => solid, apply: () => solid, probe: () => ({ ok: true }) });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/?perf=1");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
}

async function grip(page: Page, id: string) {
  const read = async () => {
    const text = (await page.locator("#model").getAttribute("data-handles")) ?? "";
    const found = text.split(" ").find((item) => item.startsWith(`${id}:`));
    return found ? found.split(":")[1]!.split(",").map(Number) : null;
  };
  await expect.poll(read).not.toBeNull();
  const [x, y] = (await read())!;
  const box = (await page.locator("#model").boundingBox())!;
  return { x: box.x + x!, y: box.y + y! };
}

/** Drag B along the solid's left edge until it lands, the same walk the snap spec uses. */
async function dragBOntoSolid(page: Page) {
  const box = (await page.locator("#model").boundingBox())!;
  const [sx, sy, , sh] = ((await page.locator("#model").getAttribute("data-solid-screen")) ?? "").split(",").map(Number);
  const from = await grip(page, "measure-b");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  const steps = 40;
  for (let i = 0; i <= steps; i += 1) {
    await page.mouse.move(box.x + sx! + 8, box.y + sy! + (sh! * i) / steps);
  }
  await page.mouse.up();
}

test("a click on a solid's cylinder reads the diameter, and the point distance still leads", async ({ page }) => {
  await openCylinder(page);
  await page.locator("#modelToolMeasure").click();
  await expect(page.locator("#modelNote")).toContainText("Distance");
  await dragBOntoSolid(page);
  const note = page.locator("#modelNote");
  await expect(note).toContainText(/Ø4(?!\d)/);
  const text = ((await note.textContent()) ?? "").trim();
  expect(text.startsWith("Distance"), text).toBe(true);
  await page.screenshot({ path: path.join(shots, "measure-cylinder.png") });
});

async function openMesh(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
}

test("Measure stays on the rail for a mesh", async ({ page }) => {
  await openMesh(page);
  await page.locator("#tabModel").click();
  await expect(page.locator("html")).toHaveAttribute("data-stage", "model");
  await expect(page.locator("#railModel")).toHaveAttribute("data-no-solid", "");
  await expect(page.locator("#modelToolMeasure")).toBeVisible();
  await expect(page.locator("#modelToolCheck")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "measure-mesh-rail.png") });
});

async function commit(page: Page, id: "#placeX" | "#placeY", value: number) {
  await page.locator(id).fill(String(value));
  await page.locator(id).press("Tab");
}

/** Two 20 mm cubes, the same places as the point-measure spec. */
async function twoCubes(page: Page) {
  await openMesh(page);
  await commit(page, "#placeX", 90);
  await commit(page, "#placeY", 100);
  await page.locator("#plateAddFile").setInputFiles("samples/calibration_cube_20mm.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await commit(page, "#placeX", 150);
  await commit(page, "#placeY", 100);
  await page.locator("#viewPresets button").nth(0).click();
  await settled(page);
  const box = (await page.locator("#prepare").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, 300);
  await settled(page);
}

type Rect = { x: number; y: number; w: number; h: number };

async function greyRect(page: Page, id: string): Promise<Rect> {
  const canvas = page.locator("#prepare");
  const read = async () => {
    const raw = (await canvas.getAttribute("data-plate-context-screen")) ?? "";
    const entry = raw.split(" ").find((item) => item.startsWith(`${id}:`));
    return entry ? entry.split(":")[1]!.split(",").map(Number) : null;
  };
  let last = "";
  await expect.poll(async () => {
    const now = JSON.stringify(await read());
    const same = now === last && now !== "null";
    last = now;
    return same;
  }).toBe(true);
  const [x, y, w, h] = (await read())!;
  const box = (await canvas.boundingBox())!;
  return { x: box.x + x!, y: box.y + y!, w: w!, h: h! };
}

async function clickFace(page: Page, r: Rect) {
  await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2, { steps: 4 });
  await page.mouse.down();
  await page.mouse.up();
}

test("a plate mesh reads the face and the gap, and does not invent a diameter", async ({ page }) => {
  await twoCubes(page);
  const second = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await page.locator("[data-plate-select='part']").click();
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", "part");
  const rect2 = await greyRect(page, second);
  await page.locator(`[data-plate-select='${second}']`).click();
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", second);
  const rect1 = await greyRect(page, "part");
  await page.locator("#measurePoints").click();
  await expect(page.locator("#measurePoints")).toHaveAttribute("aria-pressed", "true");

  await clickFace(page, rect1);
  const readout = page.locator("#pointMeasureReadout");
  await expect(readout).toContainText("No diameter");
  await expect(readout).not.toContainText("Ø");
  await page.screenshot({ path: path.join(shots, "measure-mesh-one.png") });

  await clickFace(page, rect2);
  await expect(readout).toContainText("Nearest gap");
  await expect(readout).not.toContainText("Ø");
  const text = ((await readout.textContent()) ?? "").trim();
  expect(text.startsWith("Distance"), text).toBe(true);
  await page.screenshot({ path: path.join(shots, "measure-mesh-gap.png") });
});
