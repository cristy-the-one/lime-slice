import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./auto-slice";
import { mockModelTree, type Body, type MockSolid } from "./model-tree-mock";
import { box, closed, sheet } from "./kit";

async function load(page: Page, root: MockSolid) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: root.positions } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  const tree = await mockModelTree(page, {
    open: () => root,
    apply: (request) => {
      const kind = (request.op as Body | undefined)?.kind;
      // The stand-in for a step that leaves an open sheet (a real one is a patch, a split, an unclosed sew).
      if (kind === "boolean") return sheet();
      if (kind === "thicken" || kind === "sew") return closed();
      return { error: `unexpected ${String(kind)}` };
    },
    probe: () => ({ ok: true }),
  });
  await openApp(page);
  await page.locator("#file").setInputFiles({ name: "roof.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  return tree;
}

/** A box, then a step that leaves an open sheet: the notice shows. */
async function openSheet(page: Page) {
  const tree = await load(page, box());
  await expect(page.locator("#modelReadout")).toContainText("Volume 4000 mm³");
  await page.locator("#modelToolBoolean").click();
  await page.locator("#modelCut").click();
  await page.locator("#modelDx").fill("8");
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelSheetBar")).toBeVisible();
  await expect(page.locator("#modelSheetText")).toContainText("1 open border");
  await expect(page.locator("#modelHistoryTree .mh-sheet")).toHaveText("Sheet");
  return tree;
}

test("a STEP that opens as surfaces only is no sheet: no notice, and leaving Model commits it as before", async ({ page }) => {
  await load(page, sheet());
  await expect(page.locator("#modelReadout")).toBeVisible();
  await expect(page.locator("#modelSheetBar")).toBeHidden();
  await expect(page.locator("#modelHistoryTree .mh-sheet")).toHaveCount(0);
  await page.locator("#tabPrepare").click();
  await page.locator("#tabModel").click();
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#toasts")).not.toContainText("open sheet");
});

test("a step that leaves an open sheet stays on the plate as a sheet: Prepare marks it and Slice stops with the prompt", async ({ page }) => {
  let slices = 0;
  await page.route("**/api/slice**", (route) => {
    slices += 1;
    return route.fulfill({ status: 500, json: { error: "no slicer in this spec" } });
  });
  await openSheet(page);
  await page.locator("#tabPrepare").click();
  // The part stays on the plate, and its row says it is a sheet.
  await expect(page.locator("#objectList .obj-sheet")).toHaveText("Open sheet: not printed. Thicken or Cap & Sew it in Model to make a solid.");
  await page.locator("#slice").click();
  await expect(page.locator("#banner")).toContainText("is an open sheet, not a solid. Thicken or Cap & Sew it in Model before slicing or exporting.");
  expect(slices, "nothing was sent to the slicer").toBe(0);
});

test("a sheet thickened in Model is a part again: no mark, and Slice goes ahead", async ({ page }) => {
  await openSheet(page);
  await page.locator("#modelSheetThickenMm").fill("2");
  await page.locator("#modelSheetThickenGo").click();
  await expect(page.locator("#modelSheetBar")).toBeHidden();
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#objectList .obj-sheet")).toHaveCount(0);
  await page.locator("#slice").click();
  await expect(page.locator("#banner")).not.toContainText("open sheet");
});

test("an open sheet thickens from the notice", async ({ page }) => {
  const tree = await openSheet(page);
  await expect(page.locator("#modelSheetThickenGo")).toBeVisible();
  await expect(page.locator("#modelSheetSewGo")).toBeVisible();
  await page.locator("#modelSheetThickenMm").fill("2.4");
  await page.locator("#modelSheetThickenGo").click();
  await expect.poll(() => tree.of("apply").length).toBe(2);
  expect(tree.of("apply")[1]?.op).toEqual({ kind: "thicken", thickness: 2.4 });
  await expect(page.locator("#modelSheetBar")).toBeHidden();
});

test("an open sheet caps and sews from the notice", async ({ page }) => {
  const tree = await openSheet(page);
  await page.locator("#modelSheetSewGo").click();
  await expect.poll(() => tree.of("apply").length).toBe(2);
  expect(tree.of("apply")[1]?.op).toEqual({ kind: "sew", capPlanar: true });
  await expect(page.locator("#modelSheetBar")).toBeHidden();
});

/** Click over the viewport until the readout names an edge (the sheet's one border edge). */
async function pickEdge(page: Page) {
  await page.locator("#modelPickEdge").click();
  const box = (await page.locator("#model").boundingBox())!;
  for (let r = 0; r < 13; r += 1) {
    for (let col = 0; col < 13; col += 1) {
      await page.mouse.click(box.x + box.width * (0.14 + col * 0.06), box.y + box.height * (0.14 + r * 0.06));
      if (/Edge \d+/.test(await page.locator("#modelReadout").innerText())) return;
    }
  }
  throw new Error("no edge under the scan");
}

test("a Patch edge badge is one button that a real click cycles G1 and G0, with no G2", async ({ page }) => {
  await openSheet(page);
  await pickEdge(page);
  await page.locator("#modelToolPatch").click();
  const badge = page.locator("#modelEdgeBadges button").first();
  await expect(badge).toHaveText("G1");
  // The same element across two animation frames: the badges are moved each frame, not rebuilt.
  const stable = await page.evaluate(async () => {
    const before = document.querySelector("#modelEdgeBadges button");
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const after = document.querySelector("#modelEdgeBadges button");
    return !!before && before === after && before.isConnected;
  });
  expect(stable).toBe(true);
  // A real mouse click: press and release land on the same button even when frames pass between them.
  const at = (await badge.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.mouse.up();
  // A G2 patch side is not built in this version (the kernel refuses it), so the badge never offers it.
  await expect(badge).toHaveText("G0");
  await badge.click();
  await expect(badge).toHaveText("G1");
  await badge.click();
  await expect(badge).toHaveText("G0");
  await expect(badge).toHaveAttribute("title", /G0 and G1/);
});
