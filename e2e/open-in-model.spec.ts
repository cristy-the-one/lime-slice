import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";

/**
 * Open in Model (docs/plan-skp-import.md, milestone 5): a mesh part's flat faces sewn as drawn, then opened as the root
 * of its Model history. The engine is mocked: `sewMesh` answers as `lime-model-occt/src/tree/sew_mesh.rs` does, and the
 * tree opens the sewn solid as a 20 mm cube. The kernel tests (`tests/sew_mesh.rs`, `skp_open_in_model.rs`) sew for real.
 */

const shots = process.env.OPEN_MESH_SHOTS ?? "";

type V = [number, number, number];

/** A 20 mm cube, as the modeler reports a solid: six faces of two triangles. */
function cube(): MockSolid {
  const c = (x: number, y: number, z: number): V => [x * 20, y * 20, z * 20];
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
  const edges = pairs.map(([a, b], id) => ({ id, lengthMm: 20, points: [...corners[a!]!, ...corners[b!]!] }));
  return { volumeMm3: 8000, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 400 })), edges };
}

/** What `sewMesh` answers for a closed part: one solid of six faces. The brep is opaque to the window. */
const SEWN = {
  solid: true,
  solids: 1,
  faces: 6,
  shells: 1,
  freeEdges: 0,
  freeLoops: 0,
  freeChains: 0,
  invalidSolid: false,
  volumeMm3: 8000,
  triangles: 12,
  degenerate: 0,
  flatFaces: 6,
  keptAsTriangles: 0,
  refusedFaces: 0,
  toleranceMm: 0.001,
  ms: { merge: 0.1, build: 1, sew: 2, close: 1, write: 0.1, total: 4 },
  brepB64: Buffer.from("LIMEBREP mock cube").toString("base64"),
};

/** The engine: the tree mock, with `sewMesh` answered here. `hold` keeps the sewing running until released. */
async function mockEngine(page: Page) {
  const sewing = { asked: [] as Record<string, unknown>[], hold: null as Promise<void> | null };
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  const tree = await mockModelTree(page, { open: () => cube() });
  // Registered after the mock, so it is asked first: `sewMesh` is answered here, every other call falls through.
  await page.route("**/api/model/tree", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.call !== "sewMesh") return route.fallback();
    sewing.asked.push(body);
    if (sewing.hold) await sewing.hold;
    return route.fulfill({ json: SEWN });
  });
  return { sewing, tree };
}

async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name) });
}

const button = (page: Page) => page.locator("#modelEmptyOpenMesh");

test("Open in Model is shown disabled with its reason until a mesh part is selected", async ({ page }) => {
  await mockEngine(page);
  await start(page);
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelEmpty")).toBeVisible();
  await expect(button(page)).toBeVisible();
  await expect(button(page)).toBeDisabled();
  await expect(button(page)).toHaveAttribute("data-tip", "Select a mesh part to open in Model.");
  await page.keyboard.press("Control+K");
  await page.locator("#paletteInput").fill("Open in Model");
  const row = page.locator('#paletteList [data-id="model-open-mesh"]');
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(row).toHaveAttribute("title", "Select a mesh part to open in Model.");
});

test("a mesh part opens in Model as a solid of its faces, and Model's Undo makes it a mesh again", async ({ page }) => {
  const { sewing, tree } = await mockEngine(page);
  await start(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelEmptyTitle")).toHaveText("This object is a mesh");
  await expect(button(page)).toBeEnabled();
  await expect(button(page)).toHaveClass(/primary/);
  await shot(page, "mesh-card.png");

  let release = () => {};
  sewing.hold = new Promise<void>((resolve) => (release = resolve));
  await button(page).click();
  await expect(page.locator("#modelReadout")).toContainText("Sewing the");
  await expect(button(page), "one sewing at a time").toBeDisabled();
  await expect(button(page)).toHaveAttribute("data-tip", /^Open in Model is sewing /);
  release();

  await expect(page.locator("#modelEmpty")).toBeHidden();
  await expect(page.locator("#modelReadout")).toContainText("is a solid of 6 faces, sewn from 12 triangles.");
  await expect(page.locator("#modelReadout")).toContainText("Pick a face or an edge.");
  expect(sewing.asked).toHaveLength(1);
  const positions = Buffer.from(String(sewing.asked[0]!.positionsB64), "base64");
  expect(positions.byteLength % 36, "whole triangles, as float32 xyz").toBe(0);
  expect(tree.of("open").length, "the sewn solid opens as the history's root").toBeGreaterThan(0);
  await shot(page, "opened.png");

  await page.keyboard.press("Control+z");
  await expect(page.locator("#modelEmptyTitle")).toHaveText("This object is a mesh");
  await expect(page.locator("#modelReadout")).toHaveText("Open in Model undone: calibration_cube_20mm.stl is a mesh again.");
  await page.keyboard.press("Control+Shift+z");
  await expect(page.locator("#modelEmpty")).toBeHidden();
});
