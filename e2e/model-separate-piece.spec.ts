import { expect, test } from "@playwright/test";
import { idleEngine, openApp } from "./auto-slice";
import { mockModelTree, type Body } from "./model-tree-mock";
import { type PrimitiveSpec } from "../src/model-primitive";
import { apply, primitiveSolid, rows } from "./kit";

/** Separate piece: a fuse whose shape misses the part is refused, the note names the box to tick, and ticked it goes through. */
test("a second leg stands apart once Separate piece is ticked", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await idleEngine(page);
  const tree = await mockModelTree(page, { open: (request: Body) => primitiveSolid(request.primitive as PrimitiveSpec), apply: (_request, parent) => ({ ...parent, volumeMm3: parent.volumeMm3 + 100 }) });
  await openApp(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await apply(page).click();
  await page.locator("#modelToolBoolean").click();
  const separate = page.locator("#modelSeparate"), note = page.locator("#modelNote");
  await page.locator("#modelCut").click();
  await expect(separate, "a cut leaves nothing to stand apart").toBeHidden();
  await page.locator("#modelFuse").click();
  await expect(separate).toBeVisible();
  await expect(separate).not.toBeChecked();
  await page.locator("#modelX").fill("80");
  await page.locator("#modelX").press("Tab");
  await expect(note).toHaveText("This would add a separate body; place it touching the part. Or tick Separate piece.");
  await expect(apply(page)).toBeDisabled();
  await separate.check();
  await expect(note).toHaveText("This boolean changes the solid.");
  await apply(page).click();
  await expect.poll(() => tree.of("apply").length).toBe(1);
  expect(tree.of("apply")[0]!.op).toMatchObject({ kind: "boolean", op: "fuse", separate: true });
  // Asked again for the next one, and an edit opens on what the step has.
  await page.locator("#modelToolBoolean").click();
  await expect(separate).not.toBeChecked();
  await page.keyboard.press("Escape");
  await rows(page).last().getByRole("button", { name: /Edit step/ }).click();
  await expect(separate).toBeChecked();
});
