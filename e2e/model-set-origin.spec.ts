import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import { mockModelTree, type Body, type MockSolid, type TreeMock } from "./model-tree-mock";
import { settled } from "./settle";

/**
 * Set origin and named planes in the window (docs/plan-kicad-parts.md D7 and D9, milestones 3 and 5).
 *
 * 1. Model's Set origin rail tool, beside Workplane: its card takes the new origin and the turn in the part's own frame,
 *    Apply waits for a change, the step goes to the engine as typed, History names it, and Ctrl+Z takes it back.
 * 2. On a member of an assembly the tool is off, with the reason in its tip, and a click says why.
 * 3. The Workplane card's XY, XZ and YZ put the frame on that plane, and Flip turns it over: the turn fields and the
 *    labels follow.
 */

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "model-set-origin");

type V = [number, number, number];

/** A box the modeler reports as a solid, `size` from `at`. */
function boxSolid(size: V, at: V = [0, 0, 0], volumeMm3 = size[0] * size[1] * size[2]): MockSolid {
  const [sx, sy, sz] = size;
  const c = (x: number, y: number, z: number): V => [at[0] + x * sx, at[1] + y * sy, at[2] + z * sz];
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
  return { volumeMm3, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges: [] };
}

/** The 20 × 10 × 6 switch body, and the same box after a set origin to its base's -Y edge and a quarter turn about Z. */
const BODY = boxSolid([20, 10, 6]);
const TURNED = boxSolid([10, 20, 6], [-10, -10, 0], BODY.volumeMm3);

/** What the engine builds: a set origin moves the body as the kernel would; anything else keeps it. */
function applied(request: Body, parent: MockSolid): MockSolid {
  const op = request.op as { kind?: string } | undefined;
  return op?.kind === "setOrigin" ? TURNED : parent;
}

async function commit(page: Page, id: string, value: number) {
  await page.locator(id).fill(String(value));
  await page.locator(id).press("Tab");
}

const canvas = (page: Page) => page.locator("#model");
const solidBox = async (page: Page) => (await canvas(page).getAttribute("data-solid")) ?? "";
const label = (page: Page, id: string) => page.locator(`label:has(#${id}) .scrub-label`);

async function start(page: Page, files: string[]): Promise<TreeMock> {
  const solids: Record<string, MockSolid> = { "switch.step": BODY, "board.step": boxSolid([30, 30, 2], [40, 0, 0]) };
  const named = (route: { request(): { postDataJSON(): { filename?: string } } }) => solids[route.request().postDataJSON().filename ?? ""]!;
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: named(route).positions } }));
  const tree = await mockModelTree(page, { open: (request) => solids[String(request.filename)]!, apply: applied, probe: () => ({ ok: true }) });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  const step = Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n");
  for (const [i, name] of files.entries()) {
    await (i === 0 ? page.locator("#file") : page.locator("#plateAddFile")).setInputFiles({ name, mimeType: "model/step", buffer: step });
    await expect(page.locator("#objectList .obj")).toHaveCount(i + 1);
    if (i === 0 && files.length > 1) await page.locator("#tabPrepare").click();
  }
  return tree;
}

test("Set origin moves the part's own frame as one Model step, and Ctrl+Z takes it back", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const tree = await start(page, ["switch.step"]);
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 1200");
  expect(await solidBox(page)).toBe("0.00,0.00,0.00,20.00,10.00,6.00");

  // The tool is on the Frame group, beside Workplane, and its card says what it does.
  const tool = page.locator("#modelToolOrigin");
  await expect(page.locator('.rail-group[data-group="frame"] #modelToolOrigin')).toBeVisible();
  await expect(tool).toHaveAttribute("aria-disabled", "false");
  await tool.click();
  await expect(tool).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#modelNote")).toContainText("Workplane sets where you type numbers; Set origin moves the solid.");
  await expect(label(page, "modelOriginX")).toHaveText("X");
  await expect(label(page, "modelOriginRz")).toHaveText("Turn Z");
  // Nothing typed is nothing to apply.
  await expect(page.locator("#modelApply")).toBeDisabled();

  // The middle of the base's -Y edge becomes 0, 0, 0, and the part turns a quarter about Z.
  await commit(page, "#modelOriginX", 10);
  await commit(page, "#modelOriginY", 0);
  await commit(page, "#modelOriginRz", 90);
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settled(page);
  await page.screenshot({ path: path.join(shots, "set-origin-card.png") });
  const before = tree.of("apply").length;
  await page.locator("#modelApply").click();
  const sent = await tree.sent("apply", before);
  expect(sent.op, "the step goes to the engine as typed, in the part's own frame").toEqual({ kind: "setOrigin", point: [10, 0, 0], turn: [0, 0, 90] });
  await expect.poll(() => solidBox(page)).toBe("-10.00,-10.00,0.00,0.00,10.00,6.00");
  await expect(page.locator("#modelReadout")).toContainText("Volume 1200");
  await expect(page.locator("#modelHistory")).toContainText("Set origin to 10, 0, 0, turn 0, 0, 90°");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settled(page);
  await page.screenshot({ path: path.join(shots, "set-origin-applied.png") });

  // Ctrl+Z in Model takes the step back: the part stands where it was.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => solidBox(page)).toBe("0.00,0.00,0.00,20.00,10.00,6.00");
  await page.keyboard.press("Control+y");
  await expect.poll(() => solidBox(page)).toBe("-10.00,-10.00,0.00,0.00,10.00,6.00");

  // The print layout does not move: Prepare takes the turned solid with its turn taken back, a quarter turn about Z.
  await page.locator("#tabPrepare").click();
  await expect.poll(async () => Promise.all(["#placeRx", "#placeRy", "#placeRz"].map(async (id) => Number(await page.locator(id).inputValue())))).toEqual([0, 0, -90]);
});

test("on a member of an assembly Set origin is off, and says to turn the assembly in Pose", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await start(page, ["board.step", "switch.step"]);
  const part = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  const board = (await page.locator("[data-plate-select]").first().getAttribute("data-plate-select"))!;
  await page.locator(`[data-plate-select='${board}']`).click();
  await linkInPose(page, part, board);
  await page.locator(`[data-plate-select='${part}']`).click();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 1200");
  const tool = page.locator("#modelToolOrigin");
  const why = "Set origin moves a part's own frame; in an assembly, turn the assembly in Pose instead.";
  await expect(tool).toHaveAttribute("aria-disabled", "true");
  await expect(tool).toHaveAttribute("data-tip", why);
  // A click on the off tool opens nothing and says why (Playwright will not click an aria-disabled button itself).
  await tool.dispatchEvent("click");
  await expect(tool).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".toast").filter({ hasText: why }).first()).toBeVisible();
  await tool.hover();
  await settled(page);
  await page.screenshot({ path: path.join(shots, "set-origin-member.png") });
});

test("the Workplane card puts the frame on XY, XZ or YZ, and Flip turns it over", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await start(page, ["switch.step"]);
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 1200");
  await page.locator("#modelToolWorkplane").click();
  const turn = async () => Promise.all(["#modelWpRx", "#modelWpRy", "#modelWpRz"].map(async (id) => Number(await page.locator(id).inputValue())));
  const pressed = (name: string) => page.locator(`#modelWpPlanes [data-wp-plane='${name}']`);
  const flip = page.locator("#modelWpFlip");

  await pressed("XZ").click();
  await expect.poll(turn).toEqual([90, 0, 0]);
  await expect(pressed("XZ")).toHaveAttribute("aria-pressed", "true");
  await expect(flip).toHaveAttribute("aria-pressed", "false");
  await flip.click();
  await expect.poll(turn).toEqual([90, 0, 180]);
  await expect(flip).toHaveAttribute("aria-pressed", "true");
  await expect(pressed("XZ")).toHaveAttribute("aria-pressed", "true");

  // Flip stays on for the next plane: YZ flipped.
  await pressed("YZ").click();
  await expect.poll(turn).toEqual([90, 0, -90]);
  await expect(pressed("YZ")).toHaveAttribute("aria-pressed", "true");
  await flip.click();
  await expect.poll(turn).toEqual([90, 0, 90]);
  await expect(flip).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settled(page);
  await page.screenshot({ path: path.join(shots, "workplane-yz.png") });

  // XY is the model's own axes again, and a typed turn that is no named plane presses none.
  await pressed("XY").click();
  await expect.poll(turn).toEqual([0, 0, 0]);
  await commit(page, "#modelWpRx", 30);
  await expect(pressed("XY")).toHaveAttribute("aria-pressed", "false");
  await expect(pressed("XZ")).toHaveAttribute("aria-pressed", "false");
});
