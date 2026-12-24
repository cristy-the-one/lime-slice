import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid, type TreeMock } from "./model-tree-mock";

/**
 * Hole starts on the picked face, whether the face was picked before the tool opened or with its panel open, on a mocked
 * engine. With LIME_EDIT_API the last test drills with the real modeler.
 */
type V = [number, number, number];
type Hole = { kind: string; origin: V; axis: V };

const TOP = 1;
const FRONT = 2;
const RIGHT = 5;

/** 40 × 30 × 20, centred over the origin, on the bed. */
function boxSolid(volume = 24_000): MockSolid {
  const c = (x: number, y: number, z: number): V => [x * 40 - 20, y * 30 - 15, z * 20];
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
  return { volumeMm3: volume, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 1, normal: normals[id]! })), edges: [{ id: 0, lengthMm: 40, points: [-20, -15, 0, 20, -15, 0] }] };
}

const canvas = (page: Page) => page.locator("#model");
const readout = (page: Page) => page.locator("#modelReadout");
const note = (page: Page) => page.locator("#modelNote");
const holeButton = (page: Page) => page.locator("#modelToolHole");

async function openBox(page: Page): Promise<TreeMock> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: boxSolid().positions } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  const tree = await mockModelTree(page, { open: () => boxSolid(), apply: () => boxSolid(23_400), probe: () => ({ ok: true }) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(readout(page)).toContainText("Volume 24000 mm³");
  return tree;
}

type Spots = Map<number, { x: number; y: number }>;

/** Where the middles of the faces in view are on screen. The view says it only while no tool is open. */
async function faceSpots(page: Page): Promise<Spots> {
  await expect.poll(() => canvas(page).getAttribute("data-faces")).toBeTruthy();
  const frame = (await canvas(page).boundingBox())!;
  return new Map((await canvas(page).getAttribute("data-faces"))!.split(" ").map((item) => {
    const [id, at] = item.split(":");
    const [x, y] = at!.split(",").map(Number);
    return [Number(id), { x: frame.x + x!, y: frame.y + y! }];
  }));
}

/** Click a face, a little under its middle, where an open Hole has its dot. */
async function pickFace(page: Page, spots: Spots, face: number) {
  const { x, y } = spots.get(face)!;
  await page.mouse.click(x, y + 30);
  await expect(readout(page)).toContainText(`Face ${face + 1} `);
}

async function expectPlace(page: Page, [x, y, z]: V, why: string) {
  for (const [id, value] of [["#modelX", x], ["#modelY", y], ["#modelZ", z]] as const) await expect(page.locator(id), `${why}: ${id}`).toHaveValue(String(value));
}

async function type(page: Page, id: string, value: number) {
  await page.locator(id).fill(String(value));
  await page.locator(id).press("Tab");
}

/** Apply, and the hole that was sent. */
async function drill(page: Page, tree: TreeMock): Promise<Hole> {
  const after = tree.of("apply").length;
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  const { op } = await tree.sent("apply", after);
  await expect(page.locator("#modelPanel")).toBeHidden();
  return op as Hole;
}

/** −0 is 0 here. */
const round = (v: V): V => v.map((value) => Math.round(value * 1e6) / 1e6 + 0) as V;

test("a face picked before Hole opens is where the hole starts, and with none it is the top as before", async ({ page }) => {
  const tree = await openBox(page);
  const spots = await faceSpots(page);
  await holeButton(page).click();
  await expect(note(page)).toContainText("Straight down; click a face to drill into it.");
  await expectPlace(page, [0, 0, 20], "nothing picked");
  expect(await drill(page, tree)).toMatchObject({ kind: "hole", origin: [0, 0, 20], axis: [0, 0, -1] });

  for (const [face, origin, axis] of [[FRONT, [0, -15, 10], [0, 1, 0]], [RIGHT, [20, 0, 10], [-1, 0, 0]], [TOP, [0, 0, 20], [0, 0, -1]]] as [number, V, V][]) {
    await pickFace(page, spots, face);
    await page.keyboard.press("h");
    await expect(note(page)).toContainText("Into the picked face.");
    await expectPlace(page, origin, `face ${face}`);
    const hole = await drill(page, tree);
    expect(hole.origin, "the place is on the face, exactly").toEqual(origin);
    expect(round(hole.axis)).toEqual(axis);
  }

  // Nothing is picked any more: the hole does not go down from the middle of a side.
  await pickFace(page, spots, FRONT);
  await holeButton(page).click();
  await expectPlace(page, [0, -15, 10], "the front again");
  await page.locator("#modelCancel").click();
  await page.keyboard.press("Escape");
  await holeButton(page).click();
  await expect(note(page)).toContainText("Straight down");
  await expectPlace(page, [0, 0, 20], "no face");
});

test("with the panel open the place goes to the face clicked, until a place is typed", async ({ page }) => {
  const tree = await openBox(page);
  const spots = await faceSpots(page);
  await holeButton(page).click();
  await expectPlace(page, [0, 0, 20], "opened with nothing picked");
  await pickFace(page, spots, FRONT);
  await expectPlace(page, [0, -15, 10], "the front clicked");
  await pickFace(page, spots, RIGHT);
  await expectPlace(page, [20, 0, 10], "the right side clicked");

  // A dragged place is the user's: another face turns the drill and leaves it.
  await pickFace(page, spots, FRONT);
  const frame = (await canvas(page).boundingBox())!;
  const arrow = async () => /(?:^| )hole-move-u:([\d.-]+),([\d.-]+)/.exec((await canvas(page).getAttribute("data-handles")) ?? "");
  await expect.poll(arrow).not.toBeNull();
  const [, u, v] = (await arrow())!.map(Number);
  await page.mouse.move(frame.x + u!, frame.y + v!);
  await page.mouse.down();
  await page.mouse.move(frame.x + u! + 60, frame.y + v!, { steps: 8 });
  await page.mouse.up();
  const dragged = Number(await page.locator("#modelX").inputValue());
  expect(dragged).not.toBe(0);
  await pickFace(page, spots, RIGHT);
  await expectPlace(page, [dragged, -15, 10], "dragged, then the right side clicked");
  await page.locator("#modelCancel").click();

  // So is a typed one.
  await holeButton(page).click();
  await pickFace(page, spots, FRONT);
  await type(page, "#modelX", 5);
  await pickFace(page, spots, RIGHT);
  await expectPlace(page, [5, -15, 10], "typed, then the right side clicked");
  await pickFace(page, spots, FRONT);
  await expectPlace(page, [5, -15, 10], "and back");
  const hole = await drill(page, tree);
  expect(hole.origin).toEqual([5, -15, 10]);
  expect(round(hole.axis)).toEqual([0, 1, 0]);

  // Opened again, a typed place that is on the picked face stays, as the numbers applied last do; on another face it starts there.
  await pickFace(page, spots, FRONT);
  await holeButton(page).click();
  await expectPlace(page, [5, -15, 10], "the front again");
  await page.locator("#modelCancel").click();
  await pickFace(page, spots, RIGHT);
  await holeButton(page).click();
  await expectPlace(page, [20, 0, 10], "another face");
});

test("on a workplane the face's middle is given in U, V, W", async ({ page }) => {
  const tree = await openBox(page);
  const spots = await faceSpots(page);
  await page.locator("#modelToolWorkplane").click();
  await page.locator("#modelWpFace").click();
  await pickFace(page, spots, FRONT);
  await expect(canvas(page)).toHaveAttribute("data-workplane", /^face:0\.00,-15\.00,10\.00:/);
  await page.locator("#modelCancel").click();
  await pickFace(page, spots, RIGHT);
  await holeButton(page).click();
  // On the front's frame U is X, V is Z from the front's middle, and W comes out of the front.
  await expectPlace(page, [20, 0, -15], "the right side in the front's frame");
  const hole = await drill(page, tree);
  expect(round(hole.origin)).toEqual([20, 0, 10]);
  expect(round(hole.axis)).toEqual([-1, 0, 0]);
});

test("on a part moved and turned in Pose the hole starts on the part's own side", async ({ page }) => {
  const tree = await openBox(page);
  await page.locator("#tabPose").click();
  await page.keyboard.press("M");
  await type(page, "#poseMoveX", 30);
  await type(page, "#poseMoveRz", 30);
  await page.locator("#tabModel").click();
  await pickFace(page, await faceSpots(page), FRONT);
  await holeButton(page).click();
  await expect(page.locator("#modelZ")).toHaveValue("10");
  const hole = await drill(page, tree);
  expect(round(hole.origin)).toEqual([0, -15, 10]);
  expect(round(hole.axis)).toEqual([0, 1, 0]);
});

test("an edited hole keeps its place when a face is clicked", async ({ page }) => {
  const tree = await openBox(page);
  const spots = await faceSpots(page);
  await holeButton(page).click();
  await drill(page, tree);
  await page.keyboard.press("Shift+E");
  await expect(page.locator("#modelEditHead")).toContainText("Editing step 1");
  await expectPlace(page, [0, 0, 20], "the step as it is");
  await pickFace(page, spots, FRONT);
  await expectPlace(page, [0, 0, 20], "the front clicked");
});

test("on the real modeler a hole goes into the side picked before Hole opened, open at that side", async ({ page, request }) => {
  const api = process.env.LIME_EDIT_API;
  test.skip(!api, "set LIME_EDIT_API to a running lime-slice serve");
  test.setTimeout(180_000);
  const probe = await request.post(`${api}/api/model/tree`, { data: { call: "open", key: "hole-face-probe", primitive: { primitive: "box", origin: [0, 0, 0], size: [1, 1, 1], turn: [0, 0, 0] }, chordMm: 0.1 } });
  test.skip(typeof ((await probe.json().catch(() => ({}))) as { volumeMm3?: number }).volumeMm3 !== "number", "this engine has no OCCT modeler");
  await request.post(`${api}/api/model/tree`, { data: { call: "close", key: "hole-face-probe" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  const faces: number[] = [];
  await page.route("http://127.0.0.1:43118/**", async (route) => {
    const response = await route.fetch({ url: route.request().url().replace("http://127.0.0.1:43118", api!), timeout: 120_000 });
    if (route.request().url().endsWith("/api/model/tree") && route.request().postDataJSON()?.call === "apply") {
      faces.push(((await response.json().catch(() => ({}))) as { faces?: unknown[] }).faces?.length ?? 0);
    }
    await route.fulfill({ response });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  // 29.8 deep, its front is at −14.9, which the mesh holds as −14.8999996: a hole from there would stay closed behind a skin.
  for (const [deep, side, front] of [[30, 2, "-15"], [30, 1, "0"], [29.8, 2, "-14.9"]] as const) {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="box"]').click();
    for (const [id, value] of Object.entries({ modelDx: 40, modelDy: deep, modelDz: 20 })) await page.locator(`#${id}`).fill(String(value));
    await page.locator("#modelApply").click();
    const whole = 40 * deep * 20;
    await expect(readout(page)).toContainText(`Volume ${whole} mm³`, { timeout: 60_000 });
    // The real modeler numbers a box's right side 1, its front 2 and its top 5.
    await pickFace(page, await faceSpots(page), side);
    await holeButton(page).click();
    await expect(page.locator("#modelY")).toHaveValue(front);
    await expect(page.locator("#modelZ")).toHaveValue("10");
    await page.locator("#modelHoleR").fill("8");
    await page.locator("#modelHoleD").fill("12");
    const before = faces.length;
    await page.locator("#modelApply").click();
    await expect(readout(page)).toContainText("Hole.", { timeout: 60_000 });
    const left = Number(/Volume ([\d.]+)/.exec((await readout(page).textContent())!)![1]);
    expect(left).toBeCloseTo(whole - Math.PI * 16 * 12, 1);
    await expect.poll(() => faces.length).toBeGreaterThan(before);
    expect(faces.at(-1), "the box's six, the wall and the floor: no skin over the hole").toBe(8);
  }
});
