import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";

const shots = path.resolve("test-results/measure-callouts");
fs.mkdirSync(shots, { recursive: true });

type V = [number, number, number];

/** A ring of `n` points, closed, on the circle of radius `r` about `c` in a plane of constant Z. */
function ring(c: V, r: number, n = 24): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i += 1) {
    const a = (2 * Math.PI * i) / n;
    out.push(c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), c[2]);
  }
  return out;
}

/**
 * A 20 × 20 × 10 mm box with one Ø8 hole along Z. The plate mesh is the box. The solid also carries the hole face and
 * two rim circles, so Prepare has one diameter to show, not a stack.
 */
function holedBox(): MockSolid {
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
  // Inward normal (toward the axis at x = 10): the same winding as a hole of radius 2 in the feature tests.
  positions.push(14, 9.8, 0, 14, 10, 10, 14, 10.2, 0);
  triangles.push(6);
  const edges = [0, 10].map((z, id) => {
    const points = ring([10, 10, z], 4);
    return { id, lengthMm: 2 * Math.PI * 4, points };
  });
  return {
    volumeMm3: 4000,
    positions,
    triangles,
    faces: [
      { id: 0, areaMm2: 400 },
      { id: 1, areaMm2: 400 },
      { id: 2, areaMm2: 200 },
      { id: 3, areaMm2: 200 },
      { id: 4, areaMm2: 200 },
      { id: 5, areaMm2: 200 },
      { id: 6, areaMm2: 80, surface: "cylinder", radiusMm: 4, axis: [0, 0, 1], axisPoint: [10, 10, 0] },
    ],
    edges,
  };
}

async function openHoledPart(page: Page) {
  const solid = holedBox();
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  // The plate is the box. The hole face and its rims stay on the solid, so the callout is the solid's diameter.
  const boxPositions = solid.positions.slice(0, solid.positions.length - 9);
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxPositions } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: () => solid, apply: () => solid, probe: () => ({ ok: true }) });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await page.locator("#tabPrepare").click();
  await expect(page.locator("html")).toHaveAttribute("data-stage", "prepare");
}

const features = (page: Page) => page.locator("#prepareBody .measure text.m-feature");

test("one hole shows one diameter, and Measure hides it", async ({ page }) => {
  await openHoledPart(page);
  const stage = page.locator("#prepareBody");
  await expect(stage.locator(".measure text.m-dim")).toHaveCount(3);
  await expect(features(page)).toHaveCount(1);
  await expect(features(page)).toHaveAttribute("data-feature", "hole");
  await expect(features(page)).toContainText("Ø8");
  await expect(features(page)).toHaveCount(1);
  await page.screenshot({ path: path.join(shots, "prepare-hole-dark.png") });

  await page.locator("#measureField").click();
  await expect(page.locator("#measureField")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#prepareBody .measure svg")).toHaveCount(0);
  await expect(features(page)).toHaveCount(0);
});
