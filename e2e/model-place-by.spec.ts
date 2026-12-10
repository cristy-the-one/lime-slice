import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { boxSolid } from "./plugin-fixture";
import { mockModelTree } from "./model-tree-mock";

/**
 * docs/plan-kicad-parts.md D8: the Boolean card's Place by. X, Y, Z are the tool's Corner (the min corner of its box
 * before the turn, the default) or its Centre (the point it turns about), the same for every kind; switching moves
 * the numbers, never the tool, and the stored op keeps its origin.
 */
const shots = process.env.LIME_SHOTS ? path.resolve(process.env.LIME_SHOTS) : path.resolve("test-results/model-place-by");
fs.mkdirSync(shots, { recursive: true });

type V = [number, number, number];

async function openSolid(page: Page, probes: Record<string, unknown>[]) {
  const solid = boxSolid([20, 20, 10]);
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: solid.positions } }));
  await mockModelTree(page, {
    open: () => solid,
    apply: () => solid,
    probe: (request) => {
      probes.push(request.op as Record<string, unknown>);
      return { ok: true };
    },
  });
  await page.goto("/?perf=1");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  const boolean = page.locator("#modelToolBoolean");
  if (!(await boolean.isVisible())) await page.locator('.rail-group[data-group="features"] .rail-fold').click();
  await boolean.click();
}

async function type(page: Page, id: string, value: number) {
  await page.locator(`#${id}`).fill(String(value));
  await page.locator(`#${id}`).dispatchEvent("input");
}

const fields = async (page: Page): Promise<V> => [Number(await page.locator("#modelX").inputValue()), Number(await page.locator("#modelY").inputValue()), Number(await page.locator("#modelZ").inputValue())];

/** The newest probe of a tool `match` picks: its stored origin, rounded to a micrometre. An imported part's frame is model space. */
const lastOrigin = (probes: Record<string, unknown>[], match: (op: Record<string, unknown>) => boolean) => {
  const op = probes.filter(match).at(-1);
  return op ? (op.origin as number[]).map((v) => Math.round(v * 1000) / 1000 + 0) : null;
};

test("Place by: Corner is the default, Centre moves the numbers and not the tool, for a box and a cylinder", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const probes: Record<string, unknown>[] = [];
  await openSolid(page, probes);

  const placeBy = page.locator("#modelPlaceBy");
  await expect(placeBy).toBeVisible();
  await expect(placeBy.locator('[data-place-by="corner"]')).toHaveAttribute("aria-pressed", "true");
  await expect(placeBy.locator('[data-place-by="centre"]')).toHaveAttribute("aria-pressed", "false");

  // A box by its corner: the stored origin is the corner, as before.
  await type(page, "modelDx", 6);
  await type(page, "modelDy", 4);
  await type(page, "modelDz", 2);
  await type(page, "modelX", 1);
  await type(page, "modelY", 2);
  await type(page, "modelZ", 9);
  const isBox = (op: Record<string, unknown>) => op.primitive === "box" && JSON.stringify(op.size) === "[6,4,2]";
  await expect.poll(() => lastOrigin(probes, isBox), { message: "a box by its corner stores that corner" }).toEqual([1, 2, 9]);

  // Centre: the numbers become the box's middle; the tool stays.
  await placeBy.locator('[data-place-by="centre"]').click();
  await expect(placeBy.locator('[data-place-by="centre"]')).toHaveAttribute("aria-pressed", "true");
  expect(await fields(page)).toEqual([4, 4, 10]);
  await page.waitForTimeout(400);
  expect(lastOrigin(probes, isBox), "the tool did not move").toEqual([1, 2, 9]);

  // A cylinder by its centre, halfway up its axis, then by its corner.
  await page.locator('#modelPrim [data-kind="cylinder"]').click();
  await type(page, "modelRadius", 2);
  await type(page, "modelHeight", 6);
  await type(page, "modelX", 0);
  await type(page, "modelY", 0);
  await type(page, "modelZ", 8);
  const isCyl = (op: Record<string, unknown>) => op.primitive === "cylinder" && op.radius === 2 && op.height === 6;
  await expect.poll(() => lastOrigin(probes, isCyl), { message: "a cylinder by its centre stands with its base h/2 below it" }).toEqual([0, 0, 5]);
  await page.screenshot({ path: path.join(shots, "boolean-card-centre.png") });

  await placeBy.locator('[data-place-by="corner"]').click();
  expect(await fields(page), "the corner is the min corner of its box before the turn").toEqual([-2, -2, 5]);
  await type(page, "modelZ", 6);
  await expect.poll(() => lastOrigin(probes, isCyl), { message: "a cylinder by its corner stands with its axis r in from it" }).toEqual([0, 0, 6]);
  await page.screenshot({ path: path.join(shots, "boolean-card-corner.png") });
});
