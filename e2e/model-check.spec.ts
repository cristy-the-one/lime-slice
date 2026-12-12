import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree } from "./model-tree-mock";
import { plateClick } from "./plate-rows";

type V = [number, number, number];

/** A 20 × 20 × 10 mm box, as the modeler reports a solid. */
function boxSolid() {
  const [sx, sy, sz] = [20, 20, 10];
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
  return { volumeMm3: sx * sy * sz, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges };
}

async function openModel(page: Page, probe: () => { ok: boolean; error?: string; voids?: { min: number[]; max: number[] }[] }) {
  const solid = boxSolid();
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: solid.positions } }));
  await mockModelTree(page, { open: () => solid, probe });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 4000 mm³");
}

test("a refused probe with voids draws a red box and Show where frames it", async ({ page }) => {
  await openModel(page, () => ({ ok: false, error: "This would seal off a hollow inside the part.", voids: [{ min: [2, 2, 2], max: [8, 8, 6] }] }));
  await page.locator("#modelToolBoolean").click();
  await expect(page.locator("#modelNote")).toContainText("This would seal off a hollow inside the part.");
  await expect(page.locator("#model")).toHaveAttribute("data-located", /red:2\.00,2\.00,2\.00,8\.00,8\.00,6\.00/);
  const show = page.locator("#modelShowWhere");
  await expect(show).toBeVisible();
  await expect(show).toHaveText("Show where");
  const before = await page.locator("#model").getAttribute("data-camera");
  await show.click();
  await expect(page.locator("#model")).not.toHaveAttribute("data-camera", before ?? "");
});

test("Check lists the solid and frames the row that was clicked", async ({ page }) => {
  await openModel(page, () => ({ ok: true }));
  await expect(page.locator("#objectList [data-plate-check]")).toHaveText("Check");
  await page.locator("#modelToolCheck").click();
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#prepareCheck")).toBeVisible();
  await expect(page.locator("#modelBar")).not.toHaveAttribute("data-tool", "check");
  await expect(page.locator("#prepareThin")).toHaveValue("0.8");
  const row = page.locator("#prepareCheckList [data-check-row]").first();
  await expect(row).toBeVisible();
  await expect(row).toContainText("Fits the build volume");
  await expect(row).toContainText("mm");
  await expect(page.locator("#prepareCheckList [data-check-fix]")).toHaveCount(0);
  await expect(page.locator("#prepareCheckNote")).toContainText("Nothing in this check needs a change.");
  const canvas = page.locator("#prepare");
  const framed = await canvas.getAttribute("data-cam");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("prepare canvas has no box");
  await page.mouse.move(box.x + box.width - 40, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await expect(canvas).not.toHaveAttribute("data-cam", framed ?? "");
  const zoomed = await canvas.getAttribute("data-cam");
  await row.click();
  await expect(canvas).toHaveAttribute("data-check-box", /.+/);
  await expect(canvas).not.toHaveAttribute("data-cam", zoomed ?? "");
});

test("Enter on a focused Model button presses that button, not Apply", async ({ page }) => {
  await openModel(page, () => ({ ok: true }));
  await page.locator("#modelToolMeasure").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#modelBar")).toHaveAttribute("data-tool", "measure");
  await page.locator("#modelFeatureMore").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#modelFeatureMenu")).toBeVisible();
});

test("Check says why a thin wall cannot be used, and lists its rows as items", async ({ page }) => {
  await openModel(page, () => ({ ok: true }));
  await page.locator("#modelToolCheck").click();
  const rows = page.locator("#prepareCheckList [data-check-row]");
  await expect(rows.first()).toBeVisible();
  await expect(page.locator("#prepareCheckList > [role=listitem] > button[data-check-row]").first()).toBeVisible();
  const thin = page.locator("#prepareThin");
  for (const [typed, said] of [["0", "Thin wall is at least 0.05 mm."], ["-1", "Thin wall is at least 0.05 mm."], ["", "Type a thin wall in millimetres."], ["25", "Thin wall is at most 20 mm."]] as const) {
    await thin.selectText();
    if (typed) await page.keyboard.type(typed);
    else await page.keyboard.press("Delete");
    await page.keyboard.press("Tab");
    await expect(page.locator("#prepareCheckNote"), `thin wall "${typed}"`).toHaveText(said);
    await expect(rows).toHaveCount(0);
    await expect(thin).toHaveAttribute("aria-invalid", "true");
  }
  await thin.selectText();
  await page.keyboard.type("0.8");
  await page.keyboard.press("Tab");
  await expect(rows.first()).toBeVisible();
  await expect(thin).not.toHaveAttribute("aria-invalid", /.*/);
});

test("Check says so when its worker fails", async ({ page }) => {
  await page.route("**/*model-check-worker*", (route) => route.fulfill({ contentType: "text/javascript", body: "throw new Error('boom');" }));
  await openModel(page, () => ({ ok: true }));
  await page.locator("#modelToolCheck").click();
  await expect(page.locator("#prepareCheckNote")).toContainText("The check stopped:");
  await expect(page.locator("#prepareCheckList [data-check-row]")).toHaveCount(0);
});

test("a Check from a Prepare row stays in Prepare", async ({ page }) => {
  await openModel(page, () => ({ ok: true }));
  await page.locator("#tabPrepare").click();
  await plateClick(page, "check");
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#prepareCheck")).toBeVisible();
  await expect(page.locator("#prepareCheckList [data-check-row]").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await expect(page.locator("#modelBar")).not.toHaveAttribute("data-tool", "check");
});

/** A 330 × 80 × 0.3 mm sheet plus a slanted lip: too long for a 220 mm bed, thinner than 0.8 mm, and one overhang. */
function proofPositions(): number[] {
  const [sx, sy, sz] = [330, 80, 0.3];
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
  for (const q of quads) {
    for (const tri of [[0, 1, 2], [0, 2, 3]] as const) {
      for (const i of tri) positions.push(...q[i]!);
    }
  }
  positions.push(20, 10, 8, 20, 30, 4, 60, 10, 8, 60, 10, 8, 20, 30, 4, 60, 30, 4);
  return positions;
}

async function openProof(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: proofPositions() } }));
  await mockModelTree(page, { open: () => boxSolid(), probe: () => ({ ok: true }) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
}

test("a bad row opens its tool and leaves the mesh as it was", async ({ page }) => {
  await openProof(page);
  await plateClick(page, "check");
  const paint = page.locator('#prepareCheckList [data-check-command="paint-supports"]');
  const scale = page.locator('#prepareCheckList [data-check-command="tool-scale"]');
  const split = page.locator('#prepareCheckList [data-check-command="model-split-print"]');
  await expect(paint.first()).toBeVisible();
  await expect(scale).toHaveCount(1);
  await expect(split.first()).toBeVisible();
  await expect(page.locator("#prepareCheckList [data-check-row]").filter({ hasText: "Larger than the build volume along X" })).toBeVisible();
  const size = page.locator("#objectList .obj span").first();
  const before = (await size.textContent()) ?? "";
  const canvas = page.locator("#prepare");
  const cam = await canvas.getAttribute("data-cam");
  await page.locator("#prepareCheckList [data-check-row]").filter({ hasText: "Overhang" }).first().click();
  await expect(canvas).toHaveAttribute("data-check-box", /.+/);
  await expect(canvas).not.toHaveAttribute("data-cam", cam ?? "");
  await page.screenshot({ path: "test-results/assist-a4-check.png" });
  await paint.first().click();
  await expect(page.locator("#paintBar")).toBeVisible();
  await expect(page.locator('#toolRail button.tool[data-tool="paint"]')).toHaveAttribute("aria-pressed", "true");
  await expect(size).toHaveText(before);
  await page.locator("#tabPrepare").click();
  await scale.click();
  await expect(page.locator('#toolRail button.tool[data-tool="scale"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#partScale")).toHaveValue("66.666667");
  await expect(size).toHaveText(before);
  await split.first().click();
  await expect(page.locator("#tabModel")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#modelSplitPrint")).toBeVisible();
  await expect(size).toHaveText(before);
});
