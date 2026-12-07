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
  return { volumeMm3: 578, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 0 }], edges: [] };
}

function built(_request: Body, parent: MockSolid): Built {
  return { ...parent, volumeMm3: parent.volumeMm3 - 50 };
}

const readout = (page: Page) => page.locator("#modelReadout");
const rows = (page: Page) => page.locator("#modelHistoryTree [role=treeitem]");
const apply = (page: Page) => page.locator("#modelApply");

const shots = path.resolve("test-results/model-spring");

/** An empty plate in Model mode, the engine mocked, dark theme, 1440×1000. */
async function start(page: Page): Promise<TreeMock> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  const tree = await mockModelTree(page, {
    open: (request) => (request.primitive ? primitiveSolid(request.primitive as PrimitiveSpec) : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] })),
    apply: built,
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  return tree;
}

test("the Part card makes a compression spring, previews live sizing and print length, edits its coils, and undoes", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  const tree = await start(page);

  // No duplicate DOM ids
  const dupes = await page.evaluate(() => {
    const seen = new Map<string, number>();
    for (const id of [...document.querySelectorAll("[id]")].map((el) => el.id).filter(Boolean)) seen.set(id, (seen.get(id) ?? 0) + 1);
    return [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  });
  expect(dupes, "an element id is used twice").toEqual([]);

  // Open New solid → Part → Spring
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("spring");
  await expect(page.locator("#modelPartKind")).toHaveValue("spring");
  await expect(page.locator("#modelPartDiameterLabel")).toHaveText("Mean ⌀");

  // Default sizing line, wording, and keyboard-focusable disabled "Use current length" button with reason in tip
  await expect(page.locator('#modelPartEnds option[value="closed-ground"]')).toHaveText("Closed, ground");
  await expect(page.locator("#modelPartRow")).toContainText("4 active coils");
  await expect(page.locator("#modelPartRow")).toContainText("solid 6.00 mm");
  await expect(page.locator("#modelPartRow")).toContainText("A printed spring is a model of the spring, not a working one.");
  const useCurrent = page.locator("#modelPartUseCurrentLength");
  await expect(useCurrent).toBeVisible();
  await expect(useCurrent).toHaveAttribute("aria-disabled", "true");
  expect(await useCurrent.evaluate((el) => (el as HTMLButtonElement).disabled)).toBe(false);
  await useCurrent.focus();
  await expect(useCurrent).toBeFocused();
  await expect(useCurrent).toHaveAttribute("data-tip", /Seat this spring in Pose/);

  // Dynamic default freeLength: changing coils to 16 while untouched recomputes freeLength above solid height
  await page.locator("#modelPartCoils").fill("16");
  await expect(page.locator("#modelPartFreeLength")).toHaveValue("48.67");
  await expect(apply(page)).toBeEnabled();

  // Dragging the +Z free-length knob on an untouched spring marks it touched and grows the ghost
  await page.locator("#modelPartCoils").fill("6");
  await expect(page.locator("#modelPartFreeLength")).toHaveValue("15.33");

  // Dragging the Coils knob outward re-derives the untouched free length from the new coil count, as typing does
  await expect(page.locator("#model")).toHaveAttribute("data-handle-seat", /part-coils:/);
  const coilsDrag = await page.evaluate(() => {
    const model = document.querySelector("#model")!;
    const box = model.getBoundingClientRect();
    const entry = (model.getAttribute("data-handle-seat") ?? "").split(" ").find((item) => item.startsWith("part-coils:"));
    const [gx, gy, gw, gh] = (model.getAttribute("data-ghost-screen") ?? "").split(",").map(Number);
    if (!entry || !Number.isFinite(gx)) return null;
    const [x, y] = entry.split(":")[1]!.split(",").map(Number);
    const out = [x! - (gx! + gw! / 2), y! - (gy! + gh! / 2)];
    const len = Math.hypot(out[0]!, out[1]!) || 1;
    return { x: box.x + x!, y: box.y + y!, ux: out[0]! / len, uy: out[1]! / len };
  });
  expect(coilsDrag).not.toBeNull();
  await page.mouse.move(coilsDrag!.x, coilsDrag!.y);
  await page.mouse.down();
  await page.mouse.move(coilsDrag!.x + coilsDrag!.ux * 80, coilsDrag!.y + coilsDrag!.uy * 80, { steps: 8 });
  await page.mouse.up();
  const draggedCoils = Number(await page.locator("#modelPartCoils").inputValue());
  expect(draggedCoils).toBeGreaterThan(6);
  const derivedFree = Math.round(((draggedCoils - 2) * (10 / 3) + 2) * 100) / 100;
  await expect(page.locator("#modelPartFreeLength")).toHaveValue(String(derivedFree));
  const coilsGhostHeight = Number(((await page.locator("#model").getAttribute("data-ghost")) ?? "").split(" ")[5]);
  expect(Math.abs(coilsGhostHeight - derivedFree)).toBeLessThan(0.02);
  await page.locator("#modelPartCoils").fill("6");
  await expect(page.locator("#modelPartFreeLength")).toHaveValue("15.33");
  await expect(page.locator("#model")).toHaveAttribute("data-handle-seat", /part-free-length:/);
  const knobPos = await page.evaluate(() => {
    const model = document.querySelector("#model")!;
    const box = model.getBoundingClientRect();
    const raw = model.getAttribute("data-handle-seat") ?? "";
    const entry = raw.split(" ").find((item) => item.startsWith("part-free-length:"));
    if (!entry) return null;
    const [x, y] = entry.split(":")[1]!.split(",").map(Number);
    return { x: box.x + x!, y: box.y + y! };
  });
  expect(knobPos).not.toBeNull();
  await page.mouse.move(knobPos!.x, knobPos!.y);
  await page.mouse.down();
  await page.mouse.move(knobPos!.x, knobPos!.y - 50, { steps: 6 });
  await page.mouse.up();
  const draggedLen = Number(await page.locator("#modelPartFreeLength").inputValue());
  expect(draggedLen).toBeGreaterThan(16);
  const ghostHeight = Number(((await page.locator("#model").getAttribute("data-ghost")) ?? "").split(" ")[5]);
  expect(Math.abs(ghostHeight - draggedLen)).toBeLessThan(0.2);

  // Enter the worked valve spring (docs/plan-spring.md §8)
  await page.locator("#modelPartWire").fill("1.8");
  await page.locator("#modelPartDiameter").fill("15");
  await page.locator("#modelPartCoils").fill("5");
  await page.locator("#modelPartFreeLength").fill("24");
  await expect(page.locator("#modelPartRow")).toContainText("3 active coils");
  await expect(page.locator("#modelPartRow")).toContainText("solid 9.00 mm");
  await expect(page.locator("#modelPartRow")).toContainText("min 9.54 mm");
  await expect(page.locator("#modelPartRow")).toContainText("10.28 N/mm (steel)");
  await expect(page.locator("#model")).toHaveAttribute("data-ghost", "0.00 0.00 12.00 16.80 16.80 24.00");
  await expect(apply(page)).toBeEnabled();
  await page.screenshot({ path: path.join(shots, "add-dialog.png") });

  // Refusal: freeLength at solid height disables Create with exact sentence
  await page.locator("#modelPartFreeLength").fill("9");
  await expect(page.locator("#modelNote")).toContainText("5 coils of 1.8 mm wire with closed, ground ends are solid at 9.00 mm");
  await expect(apply(page)).toBeDisabled();
  await page.locator("#modelPartFreeLength").fill("24");
  await expect(apply(page)).toBeEnabled();

  // Negative rate under More is refused rather than silently falling back to steel
  await page.locator("#modelPartMore summary").click();
  await page.locator("#modelPartRate").fill("-1");
  await expect(page.locator("#modelNote")).toContainText("The spring rate must be above 0 N/mm.");
  await expect(apply(page)).toBeDisabled();
  await page.locator("#modelPartRate").fill("0");
  await expect(apply(page)).toBeEnabled();
  await page.locator("#modelPartMore summary").click();

  // Print length: Typed vs Free updates the live ghost height and sizing line
  await page.locator("#modelPartPrintMode").selectOption("typed");
  await expect(page.locator("#modelPartPrintLength")).toBeVisible();
  // The select is "Print length"; the number beside it is "Typed length", one visible word each.
  await expect(page.getByLabel("Typed print length, mm")).toBeVisible();
  await expect(page.locator('label:has(#modelPartPrintLength) [data-scrub]')).toHaveText("Typed length");
  await page.locator("#modelPartPrintLength").fill("21");
  await expect(page.locator("#modelPartRow")).toContainText("print 21.00 mm");
  await expect(page.locator("#model")).toHaveAttribute("data-ghost", "0.00 0.00 10.50 16.80 16.80 21.00");
  await page.locator("#modelPartPrintMode").selectOption("free");
  await expect(page.locator("#modelPartPrintLength")).toBeHidden();
  await expect(page.locator("#model")).toHaveAttribute("data-ghost", "0.00 0.00 12.00 16.80 16.80 24.00");

  // Create the spring: defaulted rate and printLength are absent from the sent op
  await apply(page).click();
  await expect(readout(page)).toContainText("Part 1.");
  await expect(rows(page).first()).toContainText("Spring ⌀15 × 24");
  const sent = tree.of("open").at(-1)!.primitive as Record<string, unknown>;
  expect(sent).toMatchObject({
    primitive: "part",
    partKind: "spring",
    wire: 1.8,
    diameter: 15,
    coils: 5,
    ends: "closed-ground",
    hand: "right",
    freeLength: 24,
  });
  expect(sent.printLength).toBeUndefined();
  expect(sent.rate).toBeUndefined();

  // A spring is usually bought: it starts with Don't print on (docs/plan-dont-print.md, D4).
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#objectList [data-dont-print]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#objectList .obj-bought")).toHaveText("Usually bought, so it is not printed.");
  await page.locator("#tabModel").click();

  // Edit step: change coils, ends, hand, exact fractional freeLength/printLength (20.004), and typed rate
  const currentRow = page.locator('#modelHistoryTree [role=treeitem][data-state="current"]');
  await rows(page).first().locator(".mh-edit").click();
  await expect(page.locator("#modelPartKind")).toHaveValue("spring");
  await expect(page.locator("#modelPartCoils")).toHaveValue("5");
  await page.locator("#modelPartCoils").fill("8");
  await page.locator("#modelPartEnds").selectOption("open");
  await page.locator("#modelPartHand").selectOption("left");
  await page.locator("#modelPartFreeLength").fill("20.004");
  await page.locator("#modelPartPrintMode").selectOption("typed");
  await page.locator("#modelPartPrintLength").fill("20.004");
  await page.locator("#modelPartMore summary").click();
  await page.locator("#modelPartRate").fill("12.5");
  await expect(page.locator("#modelPartRow")).toContainText("8 active coils");
  await expect(page.locator("#modelPartRow")).toContainText("12.50 N/mm");
  await expect(page.locator("#modelPartRow")).toContainText("print 20.00 mm");
  await expect(apply(page)).toBeEnabled();
  await apply(page).click();
  await expect(currentRow).toContainText("Spring ⌀15 × 20");
  const editedOp = tree.of("edit").at(-1)?.op as Record<string, unknown> | undefined;
  expect(editedOp).toMatchObject({
    kind: "root",
    primitive: "part",
    partKind: "spring",
    coils: 8,
    ends: "open",
    hand: "left",
    freeLength: 20.004,
    printLength: 20.004,
    rate: 12.5,
  });
  await page.screenshot({ path: path.join(shots, "after-edit.png") });

  // Undo (Ctrl+Z) takes the edit back and restores coils to 5
  await page.keyboard.press("Control+z");
  await expect(currentRow).toContainText("Spring ⌀15 × 24");
  await currentRow.locator(".mh-edit").click();
  await expect(page.locator("#modelPartCoils")).toHaveValue("5");
  await expect(page.locator("#modelPartEnds")).toHaveValue("closed-ground");
  await expect(page.locator("#modelPartHand")).toHaveValue("right");
  await expect(page.locator("#modelPartFreeLength")).toHaveValue("24");
});
