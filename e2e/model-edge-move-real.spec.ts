import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * DE2b against the real modeler, as model-push-real.spec.ts runs it: an edge dragged past where the part holds settles,
 * and on a part with a round every edge moves but the round's own. The volumes are worked out from the numbers
 * the drag names.
 */
const api = process.env.LIME_EDIT_API;

test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
test.setTimeout(180_000);

test.beforeAll(async ({ request }) => {
  const res = await request.post(`${api}/api/model/tree`, {
    data: { call: "open", key: "edge-move-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 },
  });
  const body = (await res.json().catch(() => ({}))) as { volumeMm3?: number };
  test.skip(typeof body.volumeMm3 !== "number", "this engine has no OCCT modeler");
  await request.post(`${api}/api/model/tree`, { data: { call: "close", key: "edge-move-probe" } });
});

const canvas = (page: Page) => page.locator("#model");
const readout = (page: Page) => page.locator("#modelReadout");

async function newBox(page: Page, [dx, dy, dz] = [40, 30, 20]) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("http://127.0.0.1:43118/**", async (route) => {
    const url = route.request().url().replace("http://127.0.0.1:43118", api!);
    await route.fulfill({ response: await route.fetch({ url, timeout: 120_000 }) });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  for (const [id, value] of Object.entries({ modelDx: dx, modelDy: dy, modelDz: dz })) await page.locator(`#${id}`).fill(String(value));
  await page.locator("#modelApply").click();
  await expect(readout(page)).toContainText(`Volume ${dx! * dy! * dz!} mm³`, { timeout: 60_000 });
  await expect(page.locator("#modelPanel")).toBeHidden();
  await page.locator("#modelPickEdge").click();
}

/** Walk from `from` by `step` until the pointer is on an edge's own line. */
async function onEdge(page: Page, from: { x: number; y: number }, step: { x: number; y: number }): Promise<{ x: number; y: number }> {
  for (let i = 0; i < 200; i += 1) {
    const at = { x: from.x + step.x * i, y: from.y + step.y * i };
    await page.mouse.move(at.x, at.y);
    if ((await canvas(page).evaluate((el) => (el as HTMLElement).style.cursor)) === "move") return at;
  }
  throw new Error("no edge line on that way");
}

const offsetNow = async (page: Page) => (await canvas(page).getAttribute("data-edge-move"))!.split(",").map(Number) as [number, number, number];

/** The exact volume of the step on screen, from the selection's own facts once History shows it. */
async function volume(page: Page): Promise<number> {
  await page.keyboard.press("Escape");
  await expect(readout(page)).toContainText("Volume");
  return Number(/Volume ([\d.]+) mm³/.exec((await readout(page).textContent()) ?? "")![1]);
}

test("an edge lifted tilts the faces beside it, and one pushed through the floor settles above it", async ({ page }) => {
  await newBox(page);
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number);
  const above = { x: frame.x + left! + width! * 0.75, y: frame.y + top! };
  let at = await onEdge(page, above, { x: 0, y: 3 });
  await page.keyboard.down("Shift");
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(at.x, at.y - i * 6);
  const [x, y, z] = await offsetNow(page);
  expect(x).toBe(0);
  expect(z).toBeGreaterThan(0);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(readout(page)).toHaveText(/^Moved edge [\d.]+ mm · Tab to edit$/, { timeout: 60_000 });
  // The far top edge at y = 30, z = 20 went to 30 + y, 20 + z; the outline seen from the side times the 40 mm length.
  const outline: [number, number][] = [[0, 0], [30, 0], [30 + y, 20 + z], [0, 20]];
  const shoelace = Math.abs(outline.reduce((sum, [a, b], i) => sum + a * outline[(i + 1) % 4]![1] - outline[(i + 1) % 4]![0] * b, 0)) / 2;
  expect(await volume(page)).toBeCloseTo(shoelace * 40, 0);

  await page.locator("#modelUndo").click();
  await expect(readout(page)).toContainText("Volume 24000 mm³");
  at = await onEdge(page, above, { x: 0, y: 3 });
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(at.x, at.y + i * 32);
  await expect(readout(page)).toHaveText(/The part would break there: it settles [\d.]+ mm short\.$/, { timeout: 30_000 });
  await page.mouse.up();
  await expect(readout(page)).toHaveText(/^Moved edge [\d.]+ mm · settled [\d.]+ mm short, where the part still holds · Tab to edit$/, { timeout: 60_000 });
  const settled = await volume(page);
  expect(settled, "about half of the box is left: a wedge").toBeGreaterThan(11_000);
  expect(settled).toBeLessThan(15_000);
});

test("a tilted edge keeps one end, and the part is what the numbers say", async ({ page }) => {
  await newBox(page);
  await page.locator("#modelEdgeTilt").click();
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number);
  const at = await onEdge(page, { x: frame.x + left! + width! * 0.8, y: frame.y + top! }, { x: 0, y: 3 });
  await page.keyboard.down("Shift");
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(at.x, at.y - i * 5);
  const [x, y, z] = await offsetNow(page);
  expect(x).toBe(0);
  expect(z).toBeGreaterThan(0);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(readout(page)).toHaveText(/^Tilted edge [\d.]+ mm · Tab to edit$/, { timeout: 60_000 });
  // Along the 40 mm of the edge, the top climbs from 20 to 20 + z and the wall swings from 30 to 30 + y.
  expect(await volume(page)).toBeCloseTo(40 * (600 + (20 * y + 30 * z) / 2 + (y * z) / 3), 0);
});

/** Every edge that lights, with a place on it from the middle of where it does, and what the pointer says there. */
async function litEdges(page: Page) {
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width, height] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number) as [number, number, number, number];
  const seen: Record<string, { x: number; y: number }[]> = {};
  for (let y = top; y <= top + height; y += 14) {
    for (let x = left; x <= left + width; x += 14) {
      await page.mouse.move(frame.x + x, frame.y + y);
      const edge = await canvas(page).getAttribute("data-edge-edges");
      if (edge) (seen[edge] ??= []).push({ x: frame.x + x, y: frame.y + y });
    }
  }
  return Object.entries(seen).map(([edge, places]) => ({ edge, at: places[Math.floor(places.length / 2)]! }));
}

test("on a cube with one round, Fillet rounds an edge anywhere on it, and Move moves every edge but the round's own", async ({ page }) => {
  await newBox(page, [10, 10, 10]);
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const note = page.locator(".pointer-note:not([hidden])");
  const box = page.locator(".interact-hud:not([hidden])");
  const drag = async (at: { x: number; y: number }) => {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(at.x + i * 4, at.y - i * 5);
    await page.mouse.up();
  };

  await page.locator("#modelEdgeFillet").click();
  // The far top edge: from above, the first one on the part.
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number);
  let at = { x: frame.x + left! + width! * 0.7, y: frame.y + top! - 4 };
  while ((await canvas(page).getAttribute("data-edge-drag")) !== "hover") {
    at = { x: at.x, y: at.y + 2 };
    await page.mouse.move(at.x, at.y);
    expect(at.y).toBeLessThan(frame.y + frame.height);
  }
  await drag(at);
  await expect(readout(page)).toHaveText(/^Fillet [\d.]+ mm · Tab to edit$/, { timeout: 60_000 });
  const radius = Number(/^Fillet ([\d.]+)/.exec((await readout(page).textContent())!)![1]);
  expect(await volume(page)).toBeCloseTo(1000 - (1 - Math.PI / 4) * radius * radius * 10, 1);

  await page.locator("#modelEdgeMove").click();
  const edges = await litEdges(page);
  const moves = page.locator("#modelHistoryTree").getByRole("treeitem", { name: /^Move edge/ });
  let moved = 0;
  const reasons = new Set<string>();
  for (const { edge, at: place } of edges) {
    await page.mouse.move(place.x, place.y);
    const cannot = (await canvas(page).getAttribute("data-edge-drag")) === "held";
    const before = await moves.count();
    await drag(place);
    if (cannot) {
      await expect(note, `edge ${edge} says why at the pointer`).toHaveText(/^(This edge is smooth: there is no corner here to move or round\.|This edge is the end of a round\. Change the round in its own step\.)$/);
      reasons.add((await note.textContent())!);
      // Undo keeps a step in History, so what counts is that none is added.
      await expect(moves, "and nothing is done").toHaveCount(before);
    } else {
      // Promised at the pointer, so it must be kept: a move, never a refusal.
      await expect(readout(page), `edge ${edge} moves`).toHaveText(/^Moved edge [\d.]+ mm/, { timeout: 60_000 });
      moved += 1;
      await page.locator("#modelUndo").click();
      await expect(page.locator("#modelHistoryTree").getByRole("treeitem", { name: /^Fillet/ })).toHaveAttribute("aria-selected", "true");
    }
    await expect(box, `edge ${edge} leaves no box`).toHaveCount(0);
  }
  expect(moved, "every edge in view but the round's own, those beside it too").toBeGreaterThanOrEqual(6);
  expect(reasons.size, "the round's own edges, along it and at its ends, say why not").toBe(2);
});
