import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type Body, type Built, type MockSolid, type TreeMock } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";

/** What the engine builds from a primitive: its mesh where `origin` puts it. */
function primitiveSolid(spec: PrimitiveSpec): MockSolid {
  const mesh = primitiveMesh(spec);
  const positions = [...mesh].map((value, i) => value + spec.origin[i % 3]!);
  return { volumeMm3: 1568, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 0 }], edges: [] };
}

function built(request: Body, parent: MockSolid): Built {
  const op = request.op as (PrimitiveSpec & { kind?: string; op?: string }) | undefined;
  if (op?.kind === "boolean" && op.primitive === "part" && op.partKind === "bearing" && op.seat) {
    // Return the stepped seat cut tool geometry so the test can also inspect pocket Ø and through bore Ø.
    const tool = primitiveSolid(op);
    return { ...parent, positions: tool.positions, triangles: tool.triangles, volumeMm3: Math.max(100, parent.volumeMm3 - 500) };
  }
  return { ...parent, volumeMm3: Math.max(100, parent.volumeMm3 - 50) };
}

const readout = (page: Page) => page.locator("#modelReadout");
const rows = (page: Page) => page.locator("#modelHistoryTree [role=treeitem]");
const apply = (page: Page) => page.locator("#modelApply");

const shots = path.resolve("test-results/model-bearing");

/** An empty plate in Model mode, the engine mocked, dark theme, 1440×1000. */
async function start(page: Page): Promise<TreeMock> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  const tree = await mockModelTree(page, {
    open: (request) => (request.primitive ? primitiveSolid(request.primitive as PrimitiveSpec) : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [60, 60, 16], radius: 0, height: 0, turn: [0, 0, 0] })),
    apply: built,
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  return tree;
}

test("the Part card makes a 608 bearing, edits to 6202 and undoes, shows Prepare note, and cuts 608 and 6202 seats", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const tree = await start(page);

  // Open New solid → Part → Bearings → Ball bearing
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("bearing");
  await expect(page.locator("#modelPartKind")).toHaveValue("bearing");

  // Exact B4 row text for 608
  await expect(page.locator("#modelPartRow")).toHaveText(
    "608 · 8 × 22 × 7 · 7 balls ⌀3.969 · pitch ⌀15 · cage 0.37× shaft · BPFO 2.57× · BPFI 4.43×",
  );

  // Label is "Width", never "Length", and has no "Under the head" tip (§9)
  const widthLabel = page.locator('label:has(#modelPartBearingWidth)');
  await expect(widthLabel.locator("[data-scrub]")).toHaveText("Width");
  expect(await widthLabel.getAttribute("data-tip")).toBeNull();

  // Seat option is visible and disabled with reason in its tip when no body is selected
  const seatWrap = page.locator("#modelPartSeatWrap");
  await expect(seatWrap).toBeVisible();
  await expect(page.locator("#modelPartSeat")).toBeDisabled();
  await expect(seatWrap).toHaveAttribute("data-tip", /Select the body to cut the seat into/);

  // Shields None ↔ Both on 683 switches Width between openWidth (2) and ZZ width (3)
  await page.locator("#modelPartBearingSize").selectOption("683");
  await expect(page.locator("#modelPartBearingWidth")).toHaveValue("2");
  await page.locator("#modelPartShields").selectOption("both");
  await expect(page.locator("#modelPartBearingWidth")).toHaveValue("3");
  await page.locator("#modelPartShields").selectOption("none");
  await expect(page.locator("#modelPartBearingWidth")).toHaveValue("2");

  // Typing over a row value turns the row text's name to "custom" + " · derived"
  await page.locator("#modelPartBearingSize").selectOption("608");
  await page.locator("#modelPartDiameter").fill("24");
  await expect(page.locator("#modelPartRow")).toContainText(/^custom · /);
  await expect(page.locator("#modelPartRow")).toContainText(" · derived");

  // Pick 6202 and capture dark 1440×1000 screenshot of the card with its ghost
  await page.locator("#modelPartBearingSize").selectOption("6202");
  await expect(page.locator("#modelPartRow")).toContainText("6202 · 15 × 35 × 11 · 8 balls ⌀5.953");
  await expect(page.locator("#model")).toHaveAttribute("data-ghost", /35\.00 35\.00 11\.00$/);
  await page.screenshot({ path: path.join(shots, "card-6202.png") });

  // Switch back to 608 and commit
  await page.locator("#modelPartBearingSize").selectOption("608");
  await expect(apply(page)).toBeEnabled();
  await apply(page).click();
  await expect(readout(page)).toContainText("Part 1.");
  await expect(rows(page).first()).toContainText("Bearing 608");
  const sent608 = tree.of("open").at(-1)!.primitive as Record<string, unknown>;
  expect(sent608).toMatchObject({
    primitive: "part",
    partKind: "bearing",
    nominal: "608",
    shields: "none",
    cage: true,
  });

  // A bought part starts with Don't print on and its row says why (docs/plan-dont-print.md, D4). Switched on, it prints,
  // and the row points at the switch, as it does for a bearing from a project saved before the switch (D5).
  await page.locator("#tabPrepare").click();
  const bought = page.locator("#objectList .obj-bought");
  const printToggle = page.locator("#objectList [data-dont-print]");
  await expect(bought).toHaveText("Usually bought, so it is not printed.");
  await expect(printToggle).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: path.join(shots, "row-not-printed.png") });
  await printToggle.click();
  await expect(printToggle).toHaveAttribute("aria-pressed", "false");
  await expect(bought).toHaveText("Usually bought: set it to Don't print to leave it out of the print.");

  // Back in Model: edit 608 → 6202, Apply, then Ctrl+Z and check 608 is back
  await page.locator("#tabModel").click();
  const currentRow = page.locator('#modelHistoryTree [role=treeitem][data-state="current"]');
  await rows(page).first().locator(".mh-edit").click();
  await expect(page.locator("#modelPartKind")).toHaveValue("bearing");
  await expect(page.locator("#modelPartBearingSize")).toHaveValue("608");
  await page.locator("#modelPartBearingSize").selectOption("6202");
  await expect(page.locator("#modelPartRow")).toContainText("6202 · 15 × 35 × 11");
  await apply(page).click();
  await expect(currentRow).toContainText("Bearing 6202");
  const editedOp = tree.of("edit").at(-1)?.op as Record<string, unknown> | undefined;
  expect(editedOp).toMatchObject({ kind: "root", primitive: "part", partKind: "bearing", nominal: "6202" });

  // Editing the bearing leaves the switch as the person set it.
  await page.locator("#tabPrepare").click();
  await expect(printToggle).toHaveAttribute("aria-pressed", "false");
  await page.locator("#tabModel").click();
  await expect(currentRow).toContainText("Bearing 6202");

  await page.keyboard.press("Control+z");
  await expect(currentRow).toContainText("Bearing 608");
  await currentRow.locator(".mh-edit").click();
  await expect(page.locator("#modelPartBearingSize")).toHaveValue("608");
  await page.locator("#modelCancel").click();

  // Create a 60 × 60 × 16 plate, then cut a 608 sliding seat (allowance 0.1) and a 6202 sliding seat (30–50 mm row)
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  await page.locator("#modelDx").fill("60");
  await page.locator("#modelDy").fill("60");
  await page.locator("#modelDz").fill("16");
  await apply(page).click();

  for (const { name, wantPocketD, wantBoreD } of [
    // 608: 22 + 0.017 (18–30 mm sliding) + 0.1 = 22.117; bore = 2*6.309 + 1 = 13.618
    { name: "608", wantPocketD: 22.117, wantBoreD: 13.618 },
    // 6202: 35 + 0.0205 (30–50 mm sliding) + 0.1 = 35.1205; bore = 2*10.713 + 1 = 22.426
    { name: "6202", wantPocketD: 35.1205, wantBoreD: 22.426 },
  ]) {
    await page.locator("#modelToolBoolean").click();
    await page.locator("#modelCut").click();
    await page.locator('#modelPrim [data-kind="part"]').click();
    await page.locator("#modelPartKind").selectOption("bearing");
    await page.locator("#modelPartBearingSize").selectOption(name);
    await expect(page.locator("#modelPartSeat")).toBeEnabled();
    await page.locator("#modelPartSeat").check();
    await expect(page.locator("#modelPartSeatFit")).toHaveValue("sliding");
    await page.locator("#modelPartAllowance").fill("0.1");
    await expect(page.locator("#modelPartRow")).toContainText(`seat ⌀${wantPocketD.toFixed(2)}`);
    await expect(page.locator("#modelPartRow")).toContainText(`bore ⌀${wantBoreD.toFixed(2)}`);
    const applied = tree.of("apply").length;
    await apply(page).click();

    // Wait for this cut's request: under a loaded smoke shard it can land after the click returns.
    const cutOp = (await tree.sent("apply", applied)).op as Record<string, unknown>;
    expect(cutOp).toMatchObject({
      kind: "boolean",
      op: "cut",
      primitive: "part",
      partKind: "bearing",
      nominal: name,
      seat: "sliding",
      allowance: 0.1,
    });
  }
});


test("roller and needle cards preserve forms, undo edits, and cut an HK press seat", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const tree = await start(page);
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("bearing");
  const type = page.locator("#modelPartBearingType"), size = page.locator("#modelPartBearingSize"), form = page.locator("#modelPartBearingForm");
  await expect(form).toBeHidden();
  await expect(page.locator("#modelPartElementLength")).toBeHidden();
  await type.selectOption("roller");
  await expect(size).toHaveValue("NU202");
  await expect(page.locator("#modelPartElementLength")).toBeVisible();
  await expect(size.locator('option[value="custom"]')).toHaveCount(1);
  await expect(size.locator('option[value="608"]')).toHaveCount(0);
  await size.selectOption("NU204");
  await expect(page.locator("#modelPartRow")).toContainText("12 rollers ⌀7.5");
  await expect(page.locator("#modelPartRow")).toContainText("pitch ⌀34");
  await expect(page.locator("#modelPartRow")).toContainText("derived");
  await expect(page.locator("#modelPartElements")).toHaveValue("12");
  await expect(page.locator("#modelPartElementDiameter")).toHaveValue("7.5");
  await expect(page.locator("#modelPartElementsLabel")).toHaveText("Rollers");
  await expect(page.locator("#modelPartBearingAxial")).toContainText("Floats along the shaft");
  await expect(page.locator("#modelPartShields")).toBeDisabled();
  await expect(page.locator('label:has(#modelPartShields)')).toHaveAttribute("data-tip", "Roller and needle bearings have no shields here.");
  await expect(page.locator('#modelPartVariant option[value="print"]')).toHaveJSProperty("disabled", true);
  await expect(page.locator('label:has(#modelPartVariant)')).toHaveAttribute("data-tip", "Printed roller bearings come with the fit coupon (milestone 6).");
  const length = page.locator("#modelPartElementLength"), originalLength = await length.inputValue();
  await length.fill(String(Number(originalLength) - 0.2));
  await expect(size).toHaveValue("custom");
  await expect(page.locator("#modelPartRow")).toContainText("custom");
  await expect(page.locator("#modelPartRow")).toContainText("derived");
  await size.selectOption("NU204");
  await expect(page.locator("#model")).toHaveAttribute("data-ghost", /47\.00 47\.00 14\.00$/);
  await page.screenshot({ path: path.join(shots, "card-NU204.png") });
  await apply(page).click();
  await expect(rows(page).first()).toContainText("NU204");
  expect(tree.of("open").at(-1)?.primitive).toMatchObject({ rolling: "roller", form: "nu", nominal: "NU204" });
  await rows(page).first().locator(".mh-edit").click();
  await expect(type).toHaveValue("roller");
  await expect(form).toHaveValue("nu");
  await expect(size).toHaveValue("NU204");
  await expect(length).toHaveValue(originalLength);
  await form.selectOption("nj");
  await expect(size).toHaveValue("NJ204");
  await expect(page.locator("#modelPartBearingAxial")).toHaveText("Locates the shaft one way.");
  await apply(page).click();
  await expect(rows(page).last()).toContainText("NJ204");
  expect(tree.of("edit").at(-1)?.op).toMatchObject({ rolling: "roller", form: "nj", nominal: "NJ204" });
  await page.keyboard.press("Control+z");
  const current = page.locator('#modelHistoryTree [role=treeitem][data-state="current"]');
  await expect(current).toContainText("NU204");
  await current.locator(".mh-edit").click();
  await expect(form).toHaveValue("nu");
  await page.locator("#modelCancel").click();

  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  await page.locator("#modelDx").fill("60");
  await page.locator("#modelDy").fill("60");
  await page.locator("#modelDz").fill("16");
  await apply(page).click();
  // New solids are arranged beside the roller: put this plate back at the origin for the seat.
  await page.locator("#modelPositionReset").click();
  await page.locator("#modelToolBoolean").click();
  await page.locator("#modelCut").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("bearing");
  await type.selectOption("needle");
  await expect(size).toHaveValue("HK0408");
  await size.selectOption("HK0810");
  await expect(page.locator("#modelPartElementLength")).toBeVisible();
  await expect(form.locator("option")).toHaveText(["HK"]);
  await expect(page.locator("#modelPartElementsLabel")).toHaveText("Needles");
  await page.locator("#modelPartSeat").check();
  const fit = page.locator("#modelPartSeatFit");
  await expect(fit).toHaveValue("press");
  await expect(page.locator('#modelPartVariant option[value="print"]')).toHaveJSProperty("disabled", true);
  await expect(page.locator('label:has(#modelPartVariant)')).toHaveAttribute("data-tip", "A printed needle is too thin to turn: use a cylindrical roller.");
  await size.selectOption("NA4900");
  await expect(form.locator("option")).toHaveText(["NA", "RNA"]);
  await expect(fit).toHaveValue("sliding");
  await form.selectOption("rna");
  await expect(size).toHaveValue("RNA4900");
  await expect(page.locator("#modelPartBore")).toHaveValue("14");
  await fit.selectOption("running");
  await size.selectOption("HK0810");
  await expect(fit).toHaveValue("running");
  await fit.selectOption("press");
  await page.locator("#modelPartAllowance").fill("0.1");
  await expect(page.locator("#modelPartRow")).toContainText("seat ⌀12.09");
  await expect(page.locator("#modelPartRow")).toContainText("bore ⌀9.00");
  await expect(apply(page)).toBeEnabled();
  const before = tree.of("apply").length;
  await apply(page).click();
  expect((await tree.sent("apply", before)).op).toMatchObject({ kind: "boolean", op: "cut", partKind: "bearing", rolling: "needle", form: "hk", nominal: "HK0810", seat: "press", allowance: 0.1 });
});
