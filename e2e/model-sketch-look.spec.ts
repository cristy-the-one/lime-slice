import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";

/** The sentence Look around shows, then shrinks to a chip on the sketch card. */
const HINT = "Look around: orbit the view while you sketch. O or Esc goes back to drawing.";

type V = [number, number, number];

function boxSolid(): MockSolid {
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
  const faces = quads.map((_, id) => ({ id, areaMm2: 0 }));
  return { volumeMm3: sx * sy * sz, positions, triangles, faces, edges: [] };
}

async function start(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxSolid().positions, seatMm: 0 } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: () => boxSolid(), apply: (_request, parent) => parent, probe: () => ({ ok: true }) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelEmptySketch").click();
  const canvas = page.locator("#model");
  await expect(canvas).toHaveAttribute("data-sketch", "editing");
  await expect(canvas).toHaveAttribute("data-sketch-current-tool", "line");
  await expect(canvas).toHaveAttribute("data-sketch-camera", "locked");
  await expect(page.locator(".interact-hud:not([hidden])")).toHaveCount(0);
}

test("O explains Look around, then the hint shrinks to a chip, and Esc leaves it before the line", async ({ page }) => {
  await start(page);
  const canvas = page.locator("#model");
  const line = page.locator('#sketchCards [data-sketch-tool="line"]');
  await expect(line).toHaveAttribute("aria-pressed", "true");

  // Line is the active tool and no size box is open, so O is Look around.
  await page.keyboard.press("o");
  await expect(canvas).toHaveAttribute("data-sketch-look", "1");
  const hint = page.locator("#sketchCards .sketch-foot [data-sketch-look-hint]");
  await expect(hint).toHaveAttribute("data-sketch-look-hint", "open");
  await expect(hint).toHaveText(HINT);
  await expect(page.locator("#modelReadout")).toContainText("orbit the view while you sketch");
  await expect(line).toHaveAttribute("aria-pressed", "true");
  await hint.scrollIntoViewIfNeeded();
  const open = (await hint.boundingBox())!;
  await page.screenshot({ path: "test-results/sketch-look-around/hint-open.png" });
  await page.locator("#sketchCards").screenshot({ path: "test-results/sketch-look-around/hint-open-card.png" });

  // A later paint does not dismiss it. It stays for a few seconds.
  await page.waitForTimeout(400);
  await expect(hint).toHaveAttribute("data-sketch-look-hint", "open");

  await expect(hint).toHaveAttribute("data-sketch-look-hint", "chip", { timeout: 8_000 });
  await expect(hint).toHaveText("Look around");
  await expect(hint).toHaveAttribute("data-tip", HINT);
  await page.waitForTimeout(300);
  const chip = (await hint.boundingBox())!;
  expect(chip.width).toBeLessThan(open.width * 0.75);
  expect(chip.height).toBeLessThan(open.height);
  await expect(page.locator("#modelReadout")).toContainText("Line.");
  await expect(page.locator("#modelReadout")).not.toContainText("orbit the view");
  await expect(canvas).toHaveAttribute("data-sketch-look", "1");
  await expect(page.locator("#sketchCards [data-sketch-look]")).toHaveText("Lock view");
  await hint.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/sketch-look-around/hint-chip.png" });
  await page.locator("#sketchCards").screenshot({ path: "test-results/sketch-look-around/hint-chip-card.png" });

  // Esc leaves the mode and keeps Line armed. A click then starts a line. The size box takes
  // the letter O for expressions, so Look around comes back from its button on the card.
  await page.keyboard.press("Escape");
  await expect(canvas).toHaveAttribute("data-sketch-look", "0");
  await expect(page.locator("[data-sketch-look-hint]")).toHaveCount(0);
  await expect(line).toHaveAttribute("aria-pressed", "true");
  await expect(canvas).toHaveAttribute("data-sketch", "editing");
  await expect(page.locator("#modelReadout")).not.toContainText("Esc again");

  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const hud = page.locator(".interact-hud:not([hidden])");
  await expect(hud).toBeVisible();
  await expect(line).toHaveAttribute("aria-pressed", "true");

  await page.locator("#sketchCards [data-sketch-look]").click();
  await expect(canvas).toHaveAttribute("data-sketch-look", "1");
  await expect(hud).toBeVisible();
  await expect(page.locator("#sketchCards [data-sketch-look-hint=open]")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(canvas).toHaveAttribute("data-sketch-look", "0");
  await expect(page.locator("[data-sketch-look-hint]")).toHaveCount(0);
  await expect(hud).toBeVisible();
  await expect(line).toHaveAttribute("aria-pressed", "true");
  await expect(canvas).toHaveAttribute("data-sketch", "editing");
  await expect(page.locator("#modelReadout")).not.toContainText("Esc again");

  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
  await expect(page.locator("#modelReadout")).toContainText("Esc again finishes the sketch");
  await expect(canvas).toHaveAttribute("data-sketch", "editing");
  await expect(line).toHaveAttribute("aria-pressed", "true");
});
