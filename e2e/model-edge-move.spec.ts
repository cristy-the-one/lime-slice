import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type Body, type MockSolid } from "./model-tree-mock";

/**
 * DE2b (docs/plan-direct-edit.md): with Edge and Move chosen, a dragged edge moves, on a mocked engine. The same against the real
 * kernel, with exact volumes, is in model-edge-move-real.spec.ts.
 */
type V = [number, number, number];
type Op = { kind?: string; edges?: (number | { index: number })[]; offset?: V; settle?: boolean; stay?: V; faces?: unknown[] };

/** A 40 × 30 × 20 box with the kernel's normals. Edge 6 is the far top one, along X at y = 30. */
function boxSolid(volume = 24_000): MockSolid {
  const c = (x: number, y: number, z: number): V => [x * 40, y * 30, z * 20];
  const quads: V[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const normals: V[] = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]];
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
    const [p, q] = [corners[a!]!, corners[b!]!];
    return { id, lengthMm: Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), points: [...p, ...q] };
  });
  return { volumeMm3: volume, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 1, normal: normals[id]! })), edges };
}

const canvas = (page: Page) => page.locator("#model");
const readout = (page: Page) => page.locator("#modelReadout");
const box = (page: Page) => page.locator(".interact-hud:not([hidden])");

async function openBox(page: Page, probe: (op: Op) => Body = () => ({ ok: true }), edges = true, refused = "") {
  const applied: Op[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxSolid().positions } }));
  const tree = await mockModelTree(page, {
    open: () => boxSolid(),
    apply: (request) => {
      if (refused) return { error: refused };
      applied.push(request.op as Op);
      return boxSolid(23_000 - applied.length);
    },
    probe: (request) => probe(request.op as Op),
    preview: () => boxSolid(23_500),
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(readout(page)).toContainText("Volume");
  if (edges) {
    await page.locator("#modelPickEdge").click();
    // Move is what a drag of an edge does until something else is chosen.
    await expect(page.locator("#modelEdgeMove")).toHaveAttribute("aria-pressed", "true");
  }
  return { applied, tree };
}

const cursor = (page: Page) => canvas(page).evaluate((el) => (el as HTMLElement).style.cursor);

/** On the far top edge's own line, at `part` of the part's width: down from above it until the pointer says it moves something. */
async function onFarEdge(page: Page, part = 0.75): Promise<{ x: number; y: number }> {
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const [left, top, width, height] = (await canvas(page).getAttribute("data-solid-screen"))!.split(",").map(Number);
  const x = frame.x + left! + width! * part;
  for (let y = frame.y + top!; y < frame.y + top! + height!; y += 3) {
    await page.mouse.move(x, y);
    if ((await cursor(page)) === "move") return { x, y };
  }
  throw new Error("no edge line under the pointer");
}

async function pull(page: Page, at: { x: number; y: number }, up: number) {
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(at.x, at.y - (up * i) / 8);
}

test("a dragged edge moves, and Tab opens the two numbers", async ({ page }) => {
  const { applied } = await openBox(page);
  const at = await onFarEdge(page);
  await expect(readout(page)).toHaveText("Drag to move this edge, or type how far");
  await expect(canvas(page), "the face under it offers no push").not.toHaveAttribute("data-handles", /pull:/);
  await page.keyboard.down("Shift");
  await pull(page, at, 48);
  // Shift counts whole millimetres, and straight up stays in the far wall's own plane or beside it.
  const offset = (await canvas(page).getAttribute("data-edge-move"))!.split(",").map(Number) as V;
  expect(offset[0], "not along itself").toBe(0);
  expect(offset[2]).toBeGreaterThan(0);
  expect(offset.every(Number.isInteger), String(offset)).toBe(true);
  await expect(box(page)).toContainText("Y");
  await expect(box(page)).toContainText("Z");
  await expect(canvas(page), "the kernel's shape once the pointer rests").toHaveAttribute("data-preview", "23500.00");
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(() => applied.length).toBe(1);
  expect(applied[0]).toEqual({ kind: "moveEdges", edges: [6], offset });
  await expect(readout(page)).toHaveText(/^Moved edge [\d.]+ mm · Tab to edit$/);
  await expect(page.locator("#modelHistoryTree")).toContainText("Move edge");

  await page.keyboard.press("Tab");
  const numbers = box(page).locator("input");
  await expect(numbers).toHaveCount(2);
  await expect(numbers.nth(0)).toHaveValue(String(offset[1]));
  await expect(numbers.nth(1)).toHaveValue(String(offset[2]));
  await numbers.nth(1).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("6");
  await page.keyboard.press("Enter");
  await expect.poll(() => applied.at(-1)?.offset?.[2]).toBe(6);
  expect(applied.at(-1)?.offset?.[1]).toBe(offset[1]);
});

test("with Tilt chosen the end nearer the pointer goes, a dot marks the one that stays, and Tab opens the numbers", async ({ page }) => {
  const { applied } = await openBox(page);
  await page.locator("#modelEdgeTilt").click();
  await expect(page.locator("#modelEdgeTilt")).toHaveAttribute("aria-pressed", "true");
  const at = await onFarEdge(page, 0.8);
  await expect(readout(page)).toHaveText("Drag to tilt this edge: this end goes, the end with the dot stays. Or type how far");
  const pin = (await canvas(page).getAttribute("data-pin"))!;
  expect(["0,30,20", "40,30,20"], "the dot is on an end of the far top edge").toContain(pin);
  const other = await onFarEdge(page, 0.55);
  expect(other.x).toBeLessThan(at.x);
  await page.mouse.move(at.x, at.y);
  await expect(canvas(page)).toHaveAttribute("data-pin", pin);

  await page.keyboard.down("Shift");
  await pull(page, at, 48);
  const offset = (await canvas(page).getAttribute("data-edge-move"))!.split(",").map(Number) as V;
  expect(offset[0]).toBe(0);
  expect(offset[2]).toBeGreaterThan(0);
  await expect(readout(page)).toHaveText(/^Tilt edge [\d.]+ mm\.$/);
  await expect(canvas(page), "the dot stays while the edge is pulled").toHaveAttribute("data-pin", pin);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect.poll(() => applied.length).toBe(1);
  const stay = pin.split(",").map(Number) as V;
  expect(applied[0]).toEqual({ kind: "moveEdges", edges: [6], offset, stay });
  await expect(readout(page)).toHaveText(/^Tilted edge [\d.]+ mm · Tab to edit$/);
  await expect(page.locator("#modelHistoryTree")).toContainText("Tilt edge");
  await expect(canvas(page), "and goes with the drag").not.toHaveAttribute("data-pin", /./);

  await page.keyboard.press("Tab");
  const numbers = box(page).locator("input");
  await expect(numbers).toHaveCount(2);
  await expect(numbers.nth(1)).toHaveValue(String(offset[2]));
  await expect(canvas(page)).toHaveAttribute("data-pin", pin);
  await numbers.nth(1).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("6");
  await page.keyboard.press("Enter");
  await expect.poll(() => applied.at(-1)?.offset?.[2]).toBe(6);
  expect(applied.at(-1)?.stay, "still about the same end").toEqual(stay);
});

test("numbers typed the second time are the ones typed", async ({ page }) => {
  const { applied } = await openBox(page);
  for (const [n, far] of [3, 4].entries()) {
    await onFarEdge(page);
    await page.keyboard.press(String(far));
    await page.keyboard.press("Enter");
    await expect.poll(() => applied.length).toBe(n + 1);
    expect(Math.hypot(...applied[n]!.offset!)).toBeCloseTo(far, 6);
  }
});

test("the dot changes ends where the pointer passes the middle of the edge", async ({ page }) => {
  await openBox(page);
  await page.locator("#modelEdgeTilt").click();
  const from = await onFarEdge(page, 0.8);
  const near = (await canvas(page).getAttribute("data-pin"))!;
  // Along the same edge to the other half of it: down from above again, further left each time, while it is this edge.
  const seen = new Set([near]);
  for (let part = 0.75; part >= 0.4; part -= 0.05) {
    await onFarEdge(page, part);
    if ((await canvas(page).getAttribute("data-edge-edges")) !== "6") break;
    seen.add((await canvas(page).getAttribute("data-pin"))!);
  }
  expect([...seen].sort()).toEqual(["0,30,20", "40,30,20"]);
  expect(from.x).toBeGreaterThan(0);
});

test("the edge's cursor goes when the pointer leaves the edge", async ({ page }) => {
  await openBox(page);
  const at = await onFarEdge(page);
  const frame = (await canvas(page).boundingBox())!;
  for (const [name, x, y] of [["empty space", frame.x + frame.width - 40, frame.y + frame.height / 2], ["the face beside it", at.x, at.y + 60]] as const) {
    await page.mouse.move(at.x, at.y);
    await expect.poll(() => cursor(page)).toBe("move");
    await page.mouse.move(x, y);
    await expect.poll(() => cursor(page), name).not.toBe("move");
  }
});

test("past the limit the drag says where it settles, and the release applies that place", async ({ page }) => {
  const { applied } = await openBox(page, (op) => (op.kind === "moveEdges" ? { ok: true, settled: { offset: [0, 0, 2.5], shortMm: 3.25 } } : { ok: true }));
  const at = await onFarEdge(page);
  await pull(page, at, 60);
  await expect(readout(page)).toHaveText(/^Move edge [\d.]+ mm\. The part would break there: it settles 3\.25 mm short\.$/);
  await expect(canvas(page)).toHaveAttribute("data-edge-move-short", "3.25");
  await page.mouse.up();
  await expect(readout(page)).toHaveText("Moved edge 2.5 mm · settled 3.25 mm short, where the part still holds · Tab to edit");
  expect(applied).toEqual([{ kind: "moveEdges", edges: [6], offset: [0, 0, 2.5] }]);
});

// An edge of a bevel that runs round corners only goes along one face: what the pointer asks for beside that is no shortfall.
test("an edge that only goes along its face says how far it goes, and calls nothing short", async ({ page }) => {
  const { applied } = await openBox(page, (op) => (op.kind === "moveEdges" ? { ok: true, settled: { offset: [0, 0, 2.5], shortMm: 0, along: true } } : { ok: true }));
  const at = await onFarEdge(page);
  await pull(page, at, 60);
  await expect(readout(page)).toHaveText("Move edge 2.5 mm.");
  await expect(canvas(page)).not.toHaveAttribute("data-edge-move-short", /./);
  await expect.poll(async () => (await box(page).locator("input").evaluateAll((all) => all.map((one) => Number((one as HTMLInputElement).value)))).sort(), "and the box shows that").toEqual([0, 2.5]);
  await page.mouse.up();
  await expect(readout(page)).toHaveText("Moved edge 2.5 mm · Tab to edit");
  expect(applied).toEqual([{ kind: "moveEdges", edges: [6], offset: [0, 0, 2.5] }]);
});

test("a move the kernel refuses leaves the part alone, and Esc drops one", async ({ page }) => {
  const why = "This edge has nowhere to go that way: the part would break or cross itself.";
  const { applied } = await openBox(page, () => ({ ok: false, error: why }));
  const at = await onFarEdge(page);
  await pull(page, at, 60);
  await page.mouse.up();
  await expect(readout(page)).toHaveText(why);
  await expect(page.locator(".pointer-note:not([hidden])"), "and where the eyes are").toHaveText(why);
  await expect(box(page), "nothing stays behind").toHaveCount(0);
  await expect(canvas(page)).not.toHaveAttribute("data-edge-move", /./);

  await onFarEdge(page);
  await pull(page, at, 40);
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await page.mouse.up();
  // Kept: proves an absence (neither drag applies a step); an apply needs time to reach the mock.
  await page.waitForTimeout(400);
  expect(applied).toEqual([]);
});

test("Move edge on the picked edge types the numbers, and a place that breaks the part is refused with the nearest one", async ({ page }) => {
  const { applied } = await openBox(page, (op) => ((op.offset?.[2] ?? 0) < -19 && !op.settle ? { ok: false, error: "This edge cannot go there: the part would break or cross itself.", nearest: [0, 0, -19.95] } : { ok: true }));
  const at = await onFarEdge(page);
  await page.mouse.click(at.x, at.y);
  await page.locator('#modelContextBar [data-action="move-edge"]').click();
  const numbers = box(page).locator("input");
  await expect(numbers).toHaveCount(2);
  await numbers.nth(1).click();
  await page.keyboard.type("-30");
  await page.keyboard.press("Enter");
  await expect(readout(page)).toHaveText("This edge cannot go there: the part would break or cross itself. The nearest place that works is Y 0, Z -19.95.");
  await expect(box(page), "the box stays open for another number, and says why itself").toContainText("The nearest place that works is Y 0, Z -19.95.");
  expect(applied, "a typed place is never changed behind your back").toEqual([]);
  await page.keyboard.press("Control+A");
  await page.keyboard.type("-4");
  await page.keyboard.press("Enter");
  await expect(readout(page)).toHaveText("Moved edge 4 mm · Tab to edit");
  expect(applied).toEqual([{ kind: "moveEdges", edges: [6], offset: [0, 0, -4] }]);

  // History opens the same box, once Tab's few seconds are over too.
  const row = page.getByRole("treeitem", { name: /^Move edge 4 mm/ });
  await row.hover();
  await row.locator(".mh-edit").click();
  await expect(numbers.nth(1)).toHaveValue("-4");
  // A drag while the step is edited goes on from where the step is.
  await page.keyboard.down("Shift");
  await page.mouse.move(at.x, at.y);
  await pull(page, at, 12);
  const [, , z] = (await canvas(page).getAttribute("data-edge-move"))!.split(",").map(Number) as V;
  expect(z).toBeGreaterThan(-4);
  expect(z).toBeLessThan(2);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(row).toHaveAttribute("aria-selected", "true");
});

test("with Face chosen an edge does nothing: a drag on its line pushes the face under it", async ({ page }) => {
  const { applied } = await openBox(page, undefined, false);
  await expect(page.locator("#modelEdgeDrag"), "the choice belongs to Edge").toBeHidden();
  await expect.poll(() => canvas(page).getAttribute("data-solid-screen")).toBeTruthy();
  const at = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>("#model")!;
    const rect = node.getBoundingClientRect();
    const [left, top, width, height] = node.dataset.solidScreen!.split(",").map(Number) as [number, number, number, number];
    // From above, down the same line onFarEdge takes: the first place on the part is right at the far top edge.
    for (let y = top - 4; y < top + height; y += 1) {
      const [x, clientY] = [rect.left + left + width * 0.75, rect.top + y];
      node.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY, bubbles: true, pointerId: 1, pointerType: "mouse" }));
      if (node.dataset.edgeDrag) return { x, y: clientY, edge: node.dataset.edgeEdges };
      if ((node.dataset.handles ?? "").includes("pull:")) return { x, y: clientY, edge: null };
    }
    return null;
  });
  expect(at, "the face answers first, never an edge").toMatchObject({ edge: null });
  await page.mouse.move(at!.x, at!.y + 1);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(at!.x, at!.y + 1 - i * 8);
  await page.mouse.up();
  await expect.poll(() => applied.at(-1)?.kind).toBe("moveFaces");
});

test("over the middle of a face the hidden edge behind it is left alone, with Face and with Edge chosen", async ({ page }) => {
  const { applied } = await openBox(page, undefined, false);
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const faces = (await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => item.split(":"));
  const top = faces.find(([id]) => id === "1")![1]!.split(",").map(Number);
  const wall = faces.find(([id]) => id === "5")![1]!.split(",").map(Number);
  for (const mode of ["Edge", "Face"]) {
    await page.locator(`#modelPick${mode}`).click();
    for (const [x, y] of [top, wall] as [number, number][]) {
      for (const [dx, dy] of [[0, 0], [-14, 8], [14, -8], [0, 18], [0, -18]] as const) {
        await page.mouse.move(frame.x + x + dx, frame.y + y + dy);
        if (mode === "Face") await expect(canvas(page), `at ${x + dx},${y + dy}`).toHaveAttribute("data-handles", /pull:/);
        await expect(canvas(page), `${mode} at ${x + dx},${y + dy}`).not.toHaveAttribute("data-edge-drag", /./);
      }
    }
  }
  await page.mouse.move(frame.x + wall[0]!, frame.y + wall[1]!);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(frame.x + wall[0]! + i * 8, frame.y + wall[1]! + i * 4);
  await page.mouse.up();
  await expect.poll(() => applied.at(-1)?.kind).toBe("moveFaces");
});

test("what a drag of an edge does stays as chosen, and the commands choose it from Face too", async ({ page }) => {
  await openBox(page, undefined, false);
  const pressed = () => page.locator('#modelEdgeDrag [aria-pressed="true"]');
  await page.keyboard.press("Control+k");
  await page.locator("#paletteInput").fill("Edge drag: Chamfer");
  await page.keyboard.press("Enter");
  await expect(page.locator("#modelPickEdge"), "the command turns Edge on").toHaveAttribute("aria-pressed", "true");
  await expect(pressed()).toHaveText("Chamfer");
  await expect(readout(page)).toHaveText("Drag an edge to chamfer it.");
  await page.locator("#modelPickFace").click();
  await expect(page.locator("#modelEdgeDrag")).toBeHidden();
  await page.locator("#modelPickEdge").click();
  await expect(pressed()).toHaveText("Chamfer");
  await page.reload();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelEdgeChamfer"), "and the next session").toHaveAttribute("aria-pressed", "true");
});

test("a face push the kernel refuses leaves no box, and says why at the pointer", async ({ page }) => {
  const why = "This face cannot go there.";
  const { applied } = await openBox(page, () => ({ ok: false, error: why }), false, why);
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const wall = (await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => item.split(":")).find(([id]) => id === "5")![1]!.split(",").map(Number);
  await page.mouse.move(frame.x + wall[0]!, frame.y + wall[1]!);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(frame.x + wall[0]! + i * 8, frame.y + wall[1]! + i * 4);
  await expect(box(page)).toBeVisible();
  await page.mouse.up();
  await expect(box(page), "nothing stays behind").toHaveCount(0);
  await expect(readout(page)).toContainText(why);
  await expect(page.locator(".pointer-note:not([hidden])")).toContainText(why);
  expect(applied).toEqual([]);
});
