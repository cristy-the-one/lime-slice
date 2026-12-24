import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type Body, type MockSolid } from "./model-tree-mock";

/**
 * DE3 (docs/plan-direct-edit.md): with Turn or Move chosen beside Face, a dragged face turns about the side across from
 * it, and a hole, a pocket or a boss goes over the part. On a mocked engine; with LIME_EDIT_API the last tests run
 * against the real modeler.
 */
type V = [number, number, number];
type Op = { kind?: string; face?: number; point?: V; axis?: V; deg?: number; offset?: V; settle?: boolean };

/** A 40 × 30 × 20 box, face 1 its top and face 5 the side at x = 40. */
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
const NO_FEATURE = "This face is not part of a hole, a pocket or a boss that stands clear of the part's sides.";

async function openBox(page: Page, probe: (op: Op) => Body = () => ({ ok: true })) {
  const applied: Op[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxSolid().positions } }));
  await mockModelTree(page, {
    open: () => boxSolid(),
    apply: (request) => {
      applied.push(request.op as Op);
      return boxSolid(23_000 - applied.length);
    },
    probe: (request) => probe(request.op as Op),
    preview: () => boxSolid(23_500),
  });
  // The top is a boss that goes both ways; no other face is part of anything.
  await page.route("**/api/model/tree", async (route) => {
    const asked = route.request().postDataJSON() as { call?: string; face?: number };
    if (asked.call !== "faceFeature") await route.fallback();
    else await route.fulfill({ json: asked.face === 1 ? { what: "boss", faces: [1], along: [[1, 0, 0], [0, 1, 0]] } : { error: NO_FEATURE } });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(readout(page)).toContainText("Volume");
  return applied;
}

/** Where the middle of a face in view is on the page. */
async function middle(page: Page, face: number) {
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  const row = (await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => item.split(":")).find(([id]) => id === String(face))!;
  const [x, y] = row[1]!.split(",").map(Number);
  return { x: frame.x + x!, y: frame.y + y! };
}

async function drag(page: Page, from: { x: number; y: number }, [dx, dy]: [number, number]) {
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(from.x + (dx * i) / 8, from.y + (dy * i) / 8);
}

const cursor = (page: Page) => canvas(page).evaluate((el) => (el as HTMLElement).style.cursor);

test("Pull, Turn and Move are beside Face, the lit one is what a drag does, and a command turns Face on", async ({ page }) => {
  await openBox(page);
  await expect(page.locator("#modelFacePull")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#modelPickEdge").click();
  await expect(page.locator("#modelFaceDrag")).toBeHidden();
  await expect(page.locator("#modelEdgeDrag")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Face drag: Turn");
  await page.keyboard.press("Enter");
  await expect(page.locator("#modelPickFace")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#modelFaceTurn")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#modelFacePull")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#modelEdgeDrag")).toBeHidden();
  await expect(readout(page)).toHaveText("Drag a face near one side to turn it: that side goes, the one across stays.");
  const top = await middle(page, 1);
  await page.mouse.move(top.x, top.y);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
  await expect(canvas(page), "no arrow of a pull").not.toHaveAttribute("data-handles", /pull:/);
  await page.locator("#modelFacePull").click();
  await page.mouse.move(top.x + 2, top.y);
  await expect(canvas(page)).toHaveAttribute("data-handles", /pull:/);
  await expect(canvas(page)).not.toHaveAttribute("data-face-drag", /./);
});

test("a dragged face turns about the marked line across from it, and Tab opens the angle", async ({ page }) => {
  const applied = await openBox(page);
  await page.locator("#modelFaceTurn").click();
  const top = await middle(page, 1);
  // Which line is marked follows the pointer: the one across from it.
  const lines = new Set<string>();
  for (const [dx, dy] of [[60, 20], [-60, -20], [60, -20], [-60, 20]] as const) {
    await page.mouse.move(top.x + dx, top.y + dy);
    await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
    lines.add((await canvas(page).getAttribute("data-hinge"))!);
  }
  expect(lines.size).toBe(4);
  expect(await cursor(page)).toBe("move");
  await expect(readout(page)).toHaveText("Drag to turn this face: this side goes, the marked line stays. Or type the angle");
  const line = (await canvas(page).getAttribute("data-hinge"))!.split(" ").map((end) => end.split(",").map(Number));
  await drag(page, { x: top.x - 60, y: top.y + 20 }, [0, -40]);
  const deg = Number(await canvas(page).getAttribute("data-face-move"));
  expect(deg, "up is out of the top").toBeGreaterThan(0);
  expect(deg * 2, "half degrees").toBe(Math.round(deg * 2));
  await expect(box(page).locator("input")).toHaveCount(1);
  await expect(canvas(page), "the kernel's shape once the pointer rests").toHaveAttribute("data-preview", "23500.00");
  await page.mouse.up();
  await expect.poll(() => applied.length).toBe(1);
  const { point, axis, ...rest } = applied[0]!;
  expect(rest).toEqual({ kind: "turnFace", face: 1, deg });
  expect(point!.map((v, i) => Math.round(v - (line[0]![i]! + line[1]![i]!) / 2)), "about the marked line").toEqual([0, 0, 0]);
  expect(Math.abs(axis![2])).toBeLessThan(1e-6);
  await expect(readout(page)).toHaveText(`Turned face ${deg}° · Tab to edit`);
  await expect(page.locator("#modelHistoryTree")).toContainText(`Turn face ${deg}°`);

  await page.keyboard.press("Tab");
  await expect(box(page).locator("input")).toHaveValue(String(deg));
  await page.keyboard.press("Control+A");
  await page.keyboard.type("-7.5");
  await page.keyboard.press("Enter");
  await expect.poll(() => applied.at(-1)?.deg).toBe(-7.5);
  expect(applied.at(-1)).toMatchObject({ kind: "turnFace", face: 1, point, axis });
  await expect(box(page)).toHaveCount(0);
});

test("a dragged boss goes over the part and settles, and a plain face says why it cannot", async ({ page }) => {
  const applied = await openBox(page, (op) => (op.settle ? { ok: true, settled: { offset: [4, 0, 0], shortMm: 2.5 } } : { ok: false, error: "This boss cannot go there: it would run out of the face it stands on, or into something.", nearest: [4, 0, 0] }));
  await page.locator("#modelFaceMove").click();
  await expect(readout(page)).toHaveText("Drag a hole, a pocket or a boss to move it over the part.");
  const side = await middle(page, 5);
  await page.mouse.move(side.x, side.y);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "held");
  expect(await cursor(page)).toBe("not-allowed");
  await expect(readout(page)).toHaveText(NO_FEATURE);
  await drag(page, side, [30, 0]);
  await expect(page.locator(".pointer-note:not([hidden])")).toHaveText(NO_FEATURE);
  await page.mouse.up();
  expect(applied).toHaveLength(0);

  const top = await middle(page, 1);
  await page.mouse.move(top.x, top.y);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
  await expect(readout(page)).toHaveText("Drag to move this boss, or type how far");
  await drag(page, top, [50, 10]);
  await expect(box(page).locator("input")).toHaveCount(2);
  await expect(box(page)).toContainText("X");
  await expect(box(page)).toContainText("Y");
  await expect(canvas(page)).toHaveAttribute("data-face-move-short", "2.5");
  await expect(readout(page)).toContainText("The part would break there: it settles 2.5 mm short.");
  await page.mouse.up();
  await expect.poll(() => applied.length).toBe(1);
  expect(applied[0]).toEqual({ kind: "moveFeature", face: 1, offset: [4, 0, 0] });
  await expect(readout(page)).toHaveText("Moved boss 4 mm · settled 2.5 mm short, where the part still holds · Tab to edit");

  // A typed place is refused with the nearest one, and the box stays for another number.
  await page.mouse.move(side.x, side.y);
  await page.mouse.move(top.x, top.y);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
  await page.keyboard.press("9");
  await expect(box(page).locator("input").first()).toHaveValue("9");
  await page.keyboard.press("Enter");
  await expect(readout(page)).toContainText("The nearest place that works is X 4, Y 0.");
  await expect(box(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  expect(applied).toHaveLength(1);
});

test("nothing is left behind: Esc in a drag, another choice, and Prepare put the box and the marks away", async ({ page }) => {
  const applied = await openBox(page);
  await page.locator("#modelFaceTurn").click();
  const top = await middle(page, 1);
  await page.mouse.move(top.x + 60, top.y + 20);
  await drag(page, { x: top.x + 60, y: top.y + 20 }, [0, -40]);
  await expect(box(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(canvas(page)).not.toHaveAttribute("data-face-move", /./);
  await page.mouse.move(top.x + 61, top.y + 20);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
  await page.keyboard.press("5");
  await expect(box(page).locator("input")).toHaveValue("5");
  await page.locator("#modelFaceMove").click();
  await expect(box(page)).toHaveCount(0);
  await expect(canvas(page)).not.toHaveAttribute("data-hinge", /./);
  await page.mouse.move(top.x, top.y);
  await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
  await page.keyboard.press("5");
  await expect(box(page)).toBeVisible();
  await page.locator("#tabPrepare").click();
  await expect(box(page)).toHaveCount(0);
  expect(applied).toHaveLength(0);
});

test.describe("on the real modeler", () => {
  const api = process.env.LIME_EDIT_API;
  test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
  test.setTimeout(120_000);

  const volume = async (page: Page) => Number(/Volume ([\d.]+) mm³/.exec((await readout(page).textContent()) ?? "")?.[1] ?? Number.NaN);

  /** A box of 40 × 30 × 20 of this app. The kernel numbers its front 2 and its top 5. */
  async function newBox(page: Page) {
    const probe = await page.request.post(`${api}/api/model/tree`, { data: { call: "open", key: "face-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 } });
    test.skip(typeof ((await probe.json().catch(() => ({}))) as { volumeMm3?: number }).volumeMm3 !== "number", "this engine has no OCCT modeler");
    await page.request.post(`${api}/api/model/tree`, { data: { call: "close", key: "face-probe" } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route("http://127.0.0.1:43118/**", async (route) => {
      await route.fulfill({ response: await route.fetch({ url: route.request().url().replace("http://127.0.0.1:43118", api!), timeout: 120_000 }) });
    });
    await page.goto("/");
    await autoSliceOff(page);
    await page.locator("#tabModel").click();
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="box"]').click();
    for (const [id, value] of Object.entries({ modelDx: 40, modelDy: 30, modelDz: 20 })) await page.locator(`#${id}`).fill(String(value));
    await page.locator("#modelApply").click();
    await expect(readout(page)).toContainText("Volume 24000 mm³", { timeout: 60_000 });
  }

  /** The exact volume of the step on screen: Esc puts the plain readout back. */
  async function volumeNow(page: Page) {
    await page.keyboard.press("Escape");
    await expect(readout(page)).toContainText("Volume");
    return volume(page);
  }

  test("a side turns by the angle it says, and stops before the part breaks", async ({ page }) => {
    await newBox(page);
    await page.locator("#modelFaceTurn").click();
    const front = await middle(page, 2);
    // Near its top: its lower side is marked, and stays.
    await page.mouse.move(front.x, front.y - 50);
    await expect(canvas(page)).toHaveAttribute("data-hinge", /,0 .*,0$/);
    await drag(page, { x: front.x, y: front.y - 50 }, [-60, 40]);
    const deg = Number(await canvas(page).getAttribute("data-face-move"));
    expect(deg).toBeGreaterThan(5);
    await page.mouse.up();
    await expect(readout(page)).toContainText("Tab to edit", { timeout: 20_000 });
    // A wedge of 40 mm over the 20 mm the side is high.
    expect(await volumeNow(page)).toBeCloseTo(24_000 + 40 * 200 * Math.tan((deg * Math.PI) / 180), 0);
    // Pushed in as far as it goes, the top would be gone at atan(30 / 20).
    await page.locator("#modelUndo").click();
    await expect(readout(page)).toContainText("Volume 24000 mm³");
    await page.mouse.move(front.x + 1, front.y - 50);
    await expect(canvas(page)).toHaveAttribute("data-face-drag", "hover");
    await page.keyboard.press("-");
    await page.keyboard.type("80");
    await page.keyboard.press("Enter");
    await expect(readout(page)).toContainText("This face cannot turn that far: the part would break or cross itself. The nearest place that works is Angle -56.", { timeout: 20_000 });
  });

  test("a hole goes where it is dragged, stops before the side, and keeps its size", async ({ page }) => {
    await newBox(page);
    const top = await middle(page, 5);
    await page.mouse.click(top.x, top.y);
    await expect(readout(page)).toContainText("Face ");
    await page.locator("#modelToolHole").click();
    await page.locator("#modelHoleR").fill("16");
    await page.locator("#modelApply").click();
    await expect(readout(page)).toContainText("Hole.", { timeout: 60_000 });
    const drilled = await volume(page);
    expect(drilled).toBeCloseTo(24_000 - Math.PI * 64 * 12, 1);
    await page.locator("#modelFaceMove").click();
    // Its far wall is in view through the opening.
    const wall = { x: top.x, y: top.y - 12 };
    await page.mouse.move(wall.x, wall.y);
    await expect(readout(page)).toHaveText("Drag to move this hole, or type how far");
    await drag(page, wall, [250, 80]);
    await expect(canvas(page)).toHaveAttribute("data-face-move-short", /\d/, { timeout: 20_000 });
    await page.mouse.up();
    await expect(readout(page)).toContainText("Moved hole", { timeout: 20_000 });
    await expect(readout(page)).toContainText("short, where the part still holds");
    expect(await volumeNow(page)).toBeCloseTo(drilled, 1);
    await expect(page.locator("#modelHistoryTree")).toContainText("Move hole");
    await page.locator("#modelUndo").click();
    await page.mouse.move(wall.x + 1, wall.y);
    await expect(readout(page)).toHaveText("Drag to move this hole, or type how far");
    await page.keyboard.press("5");
    await page.keyboard.press("Enter");
    await expect(readout(page)).toHaveText("Moved hole 5 mm · Tab to edit", { timeout: 20_000 });
  });
});
