import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { boundsOf, ID_MATRIX, parseStl, transformPositions } from "../src/mesh-place";
import { encodePaths } from "../src/preview-wire";
import { nextSplitAt, roundSplit, splitMidpoint } from "../src/split-at";
import { settled } from "./settle";

const out = path.resolve("artifacts/region-plane");
fs.mkdirSync(out, { recursive: true });

const bridgeFile = fs.readFileSync(path.resolve("samples/bridge_span.stl"));
const bridgePos = parseStl(bridgeFile.buffer.slice(bridgeFile.byteOffset, bridgeFile.byteOffset + bridgeFile.byteLength));
if (!bridgePos) throw new Error("bridge_span.stl did not parse");
const placed = transformPositions(bridgePos, ID_MATRIX, 1, 220, 220, true);
const placedBounds = boundsOf(placed);
const midX = roundSplit(splitMidpoint(placedBounds, "x"));
const midY = roundSplit(splitMidpoint(placedBounds, "y"));

test("split defaults to the mesh midpoint", () => {
  const bounds = { min: [95, 102, 0] as [number, number, number], max: [125, 118, 10] as [number, number, number] };
  expect(nextSplitAt("load", 10, bounds, "x", false)).toBe(110);
  expect(nextSplitAt("axis", 10, bounds, "y", true)).toBe(110);
  expect(nextSplitAt("open", 10, bounds, "x", false)).toBe(110);
  expect(nextSplitAt("open", 100, bounds, "x", true)).toBe(100);
  expect(nextSplitAt("transform", 10, bounds, "x", true)).toBe(110);
  expect(nextSplitAt("transform", 100, bounds, "x", true)).toBe(100);
  expect(splitMidpoint(placedBounds, "x")).toBeGreaterThan(placedBounds.min[0]);
  expect(splitMidpoint(placedBounds, "x")).toBeLessThan(placedBounds.max[0]);
});

test("bridge By region starts inside the mesh and the plane and gizmo move it", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/slice", (route) => route.fulfill({ json: fakeSlice() }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "Bridge" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await expect(page.locator("#prepareBody")).toBeVisible();
  await page.getByRole("button", { name: /^By region/ }).click();
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).toBeCloseTo(midX, 1);
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
  await expect(page.locator("#gizmoReadout")).toBeHidden();
  await expect(page.locator("#resolved")).toContainText("Low side");
  await expect(page.locator("#resolved")).toContainText("High side");
  await settled(page);
  await page.screenshot({ path: path.join(out, "prepare-region-plane.png") });
  await page.locator("#prepare").screenshot({ path: path.join(out, "prepare-canvas.png") });

  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await settled(page);
  await page.locator("#view3d").screenshot({ path: path.join(out, "preview-3d-before-slice.png") });
  await page.getByRole("tab", { name: "Prepare", exact: true }).click();

  const box = (await page.locator("#prepare").boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 140, cy + 8, { steps: 16 });
  await page.mouse.up();
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).not.toBeCloseTo(midX, 0);
  const dragged = Number(await page.locator("#at").inputValue());
  expect(dragged).toBeGreaterThanOrEqual(placedBounds.min[0] - 0.05);
  expect(dragged).toBeLessThanOrEqual(placedBounds.max[0] + 0.05);
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
  await page.locator("#prepare").screenshot({ path: path.join(out, "prepare-after-drag.png") });

  await page.locator("#axis").selectOption("y");
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).toBeCloseTo(midY, 1);
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
  await page.locator("#axis").selectOption("x");
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).toBeCloseTo(midX, 1);

  await page.locator("#at").fill("0");
  // A plane typed past the mesh lands on its near face; nothing is refused.
  await page.locator("#at").dispatchEvent("change");
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).toBeCloseTo(placedBounds.min[0], 1);
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");

  await page.locator("#axis").selectOption("y");
  await page.locator("#axis").selectOption("x");
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
  await expect.poll(async () => Number(await page.locator("#at").inputValue())).toBeCloseTo(midX, 1);

  await page.locator("#slice").click();
  await expect(page.locator("#estimate")).toContainText("g");
  await page.getByRole("tab", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "Split", exact: true }).click();
  await settled(page);
  await page.locator(".previews").screenshot({ path: path.join(out, "split-view-plane.png") });

  await page.getByRole("tab", { name: "Prepare", exact: true }).click();
  await expect(page.locator("#prepareBody")).toBeVisible();
  await settled(page);
  const sizeBefore = await page.locator("#objectList .obj span").innerText();
  // Turn's rings sit on the part (docs/plan-rotation-gizmo.md, D1); a drag on one turns it, and its box changes.
  await page.locator('#toolRail .tool[data-tool="rotate"]').click();
  await expect.poll(() => page.locator("#prepare").getAttribute("data-ring-grips")).toBeTruthy();
  const canvasBox = (await page.locator("#prepare").boundingBox())!;
  const ringDrags = ((await page.locator("#prepare").getAttribute("data-ring-grips")) ?? "").split(" ").map((item) => {
    const [, from, to] = item.split(":");
    const [fx, fy] = from!.split(",").map(Number);
    const [tx, ty] = to!.split(",").map(Number);
    // From the grip, three times the published 10 degrees on along the ring's tangent.
    return [canvasBox.x + fx!, canvasBox.y + fy!, canvasBox.x + fx! + (tx! - fx!) * 3, canvasBox.y + fy! + (ty! - fy!) * 3] as const;
  });
  let sizeNow = sizeBefore;
  for (const [x0, y0, x1, y1] of ringDrags) {
    await drag(page, x0, y0, x1, y1);
    sizeNow = await page.locator("#objectList .obj span").innerText();
    if (sizeNow !== sizeBefore) break;
  }
  await page.locator("#prepare").screenshot({ path: path.join(out, "prepare-gizmo.png") });
  expect(sizeNow).not.toBe(sizeBefore);
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");

  await page.locator("#rotX").click();
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
  const afterSnap = Number(await page.locator("#at").inputValue());
  expect(Number.isFinite(afterSnap)).toBe(true);
});

test("two objects share one By region plane across the plate", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "Bridge" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#plateDuplicate").click();
  await expect(page.locator("[data-plate-id]")).toHaveCount(2);
  await page.locator("#placeX").fill("150");
  await page.locator("#placeX").dispatchEvent("change");
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-objects", "2");
  await page.getByRole("button", { name: /^By region/ }).click();

  // The objects span X 95-125 and 135-165, so 130 is in the gap: a plate cut, not one object's.
  await page.locator("#at").fill("130");
  await page.locator("#at").dispatchEvent("input");
  await expect(page.locator("#prepare")).toHaveAttribute("data-split-bounds", "95.0,102.0,165.0,118.0");
  await expect(page.locator("#at")).toHaveValue("130");
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");

  await page.locator("[data-plate-select]").first().click();
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", "part");
  await expect(page.locator("#at")).toHaveValue("130");
  await expect(page.locator("#prepare")).toHaveAttribute("data-split-bounds", "95.0,102.0,165.0,118.0");
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");

  await page.locator("#at").fill("0");
  await page.locator("#at").dispatchEvent("change");
  await expect(page.locator("#at")).toHaveValue("95.0");
  await expect(page.locator("#banner")).not.toContainText("outside the mesh");
});

function fakeSlice() {
  const min = [...placedBounds.min];
  const max = [...placedBounds.max];
  const paths = encodePaths([{
    kind: "outer",
    strategy: "toughness",
    pts: [
      [min[0] + 1, min[1] + 1],
      [max[0] - 1, min[1] + 1],
      [max[0] - 1, max[1] - 1],
      [min[0] + 1, max[1] - 1],
      [min[0] + 1, min[1] + 1],
    ],
    width: 0.45,
    speed: 40,
    effectiveSpeed: 40,
    toughness: 1,
    beadHeight: 0.2,
  }]);
  return {
    coreMs: 1,
    baselineMs: 0,
    blend: "by region",
    mesh: { triangles: 36, min, max },
    sanity: { ok: true, notes: [], layers: 1, finalE: 1, extrusionLengthMm: 10 },
    estimate: { seconds: 12, filamentMm: 100, filamentG: 0.31, arcMoves: 0, byFeature: [] },
    gcode: "; preview\n",
    layers: [{
      index: 0,
      z: 0.2,
      height: 0.2,
      note: "region low=toughness high=speed",
      seconds: 12,
      speedWalls: 0,
      toughnessWalls: 1,
      supportPaths: 0,
      paths,
    }],
  };
}

/** Page point of the prepare rotate gizmo, plus its horizontal fraction of the canvas. */
async function drag(page: Page, x0: number, y0: number, x1: number, y1: number) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 14 });
  await page.mouse.up();
  // A drag that missed the ring orbits instead: the next one starts from a still view.
  await settled(page);
}
