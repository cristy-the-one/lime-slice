import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { canvasShare } from "../src/ui/compact/viewport-share.ts";
import { autoSliceOff } from "./auto-slice";
import { expectSupports, setSupports } from "./supports";
import { settled } from "./settle";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
// The engine's reply for the same cube on a 45° belt: layer z is the belt
// position, 40 mm at the top. Regenerate with the ignored test in
// crates/lime-slice-core/tests/suite/e2e_fixtures.rs.
const beltCube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-belt.json"), "utf8"));

async function quiet(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-closed-groups", "[]"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
}

async function share(page: Page, selector: string) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height, viewW: window.innerWidth, viewH: window.innerHeight };
  }, selector);
  expect(box, selector).not.toBeNull();
  return canvasShare({ width: box!.width, height: box!.height }, { width: box!.viewW, height: box!.viewH });
}

test("a belt printer sends belt settings and a cartesian printer does not", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: body.belt ? beltCube : cube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "1");
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt-plane", "1");
  await expect(page.locator("#beltAngle")).toHaveValue("45");
  await expect(page.locator("#beltFields")).toBeVisible();
  await expect(page.locator("#beltSeam")).toHaveCount(0);
  await expect(page.locator("#beltFloor")).toHaveCount(0);
  await expect(page.locator("#beltRaft")).not.toBeChecked();
  // Sub-fields of an unticked box are not on the page, rather than disabled.
  await expect(page.locator("#beltRaftLayers")).toHaveCount(0);
  await expect(page.locator("#beltLength")).toHaveCount(0);
  // Before any slice, so a toggle back to a sliced recipe cannot refresh it by itself.
  await setSupports(page, "auto");
  await expect(page.locator("#beltRaft")).toBeEnabled();
  await setSupports(page, "off");
  await expect(page.getByText("Mock only")).toHaveCount(0);
  await page.locator("#beltCopies").fill("3");
  await page.locator("#beltCopies").blur();
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt-copies", "3");

  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  const belt = bodies[0].belt as Record<string, unknown>;
  expect(belt.angleDeg).toBe(45);
  expect(belt.axis).toBe("z");
  expect(belt.direction).toBe(1);
  expect(belt.copies).toBe(3);
  expect(belt).not.toHaveProperty("maxLengthMm");
  expect(belt).not.toHaveProperty("seamOnEdge");
  expect(belt).not.toHaveProperty("raftLayers");
  expect(belt).not.toHaveProperty("floorSupports");
  expect(bodies[0].printer).not.toHaveProperty("belt");
  await expect(page.locator("#banner")).not.toContainText("Mock");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await expect(page.locator("#sendPrinter")).toBeHidden();
  await page.locator("#tabPreview").click();
  await expect(page.locator("#beltMockTag")).toHaveCount(0);
  await expect(page.locator("#readHigh")).toHaveText(`Z ${beltCube.layers.at(-1).z.toFixed(2)}`);
  await expect(page.locator("#readHigh")).toHaveText("Z 40.00");

  await page.locator("#tabPrepare").click();
  await setSupports(page, "auto");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect((bodies[1].belt as Record<string, unknown>).floorSupports).toBe(true);
  await setSupports(page, "off");
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2].belt).not.toHaveProperty("floorSupports");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#beltRaft").check();
  await expectSupports(page, "off");
  await expect(page.locator("#beltRaftLayers")).toBeVisible();
  await page.locator("#beltRaftLayers").fill("2");
  await page.locator("#beltRaftLayers").blur();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(4);
  const rafted = bodies[3].belt as Record<string, unknown>;
  expect(rafted.raftLayers).toBe(2);
  expect(rafted).not.toHaveProperty("floorSupports");
  await page.locator("#machineKind").selectOption("cartesian");
  await expect(page.locator("#beltFields")).toBeHidden();
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "0");
  await expect(page.locator("#supportMode-auto")).toBeEnabled();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(5);
  expect(bodies[4]).not.toHaveProperty("belt");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
});

test("a belt raft and supports replace each other, one undo step each", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#machineKind").selectOption("belt");
  await page.locator("#beltRaft").check();
  await expect(page.locator("#supportMode-auto")).toBeEnabled();
  // Kept: settings edits within 280 ms join one undo step (noteEdit in src/app/history.ts, no DOM signal when it lands); the test proves raft and supports are one step each.
  await page.waitForTimeout(400);
  await setSupports(page, "auto");
  await expect(page.locator("#beltRaft")).not.toBeChecked();
  await expect(page.locator("#beltRaftLayers")).toHaveCount(0);
  // Undo and redo land a settling edit first, so no pause is needed around them.
  await page.keyboard.press("Control+z");
  await expectSupports(page, "off");
  await expect(page.locator("#beltRaft")).toBeChecked();
  await page.keyboard.press("Control+Shift+Z");
  await expectSupports(page, "auto");
  await expect(page.locator("#beltRaft")).not.toBeChecked();
  await page.locator("#beltRaft").check();
  await expectSupports(page, "off");
  await page.keyboard.press("Control+z");
  await expectSupports(page, "auto");
  await expect(page.locator("#beltRaft")).not.toBeChecked();
});

test("a belt hides the settings it forces off or cannot use, and sends none of them", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: body.belt ? beltCube : cube });
  });
  // Settings and results both stay docked from about 1900 px; Compare lives in the results, which open on demand.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#timing").click();
  // On a flat printer every one of them is on the page.
  await expect(page.locator("#zhop")).toBeVisible();
  await expect(page.locator("#scarf")).toBeVisible();
  await expect(page.locator("#adaptive")).toBeVisible();
  await expect(page.locator("#paretoBtn")).toBeVisible();
  await expect(page.locator("#seam option[value=blend]")).toHaveText("Blend (strategy)");
  await page.locator("#adaptive").check();
  await page.locator("#zhop").selectOption("smart");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#plateDuplicate").click();
  await expect(page.locator("#printOrder")).toBeVisible();
  await page.locator("#printOrder").selectOption("sequential");

  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#zhop")).toHaveCount(0);
  await expect(page.locator("#zhopht")).toHaveCount(0);
  await expect(page.locator("#scarf")).toHaveCount(0);
  await expect(page.locator("#scarflen")).toHaveCount(0);
  await expect(page.locator("#paretoBtn")).toBeVisible();
  await expect(page.locator("#printOrder")).toHaveCount(0);
  await expect(page.locator("#seam option[value=blend]")).toHaveText("Belt edge");

  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  for (const key of ["zHop", "zHopHeight", "zHopMinTravel", "scarfSeam", "scarfLength", "scarfSteps", "scarfStartHeight", "scarfStartFlow", "printOrder", "sequentialClearanceMm", "seam"]) {
    expect(bodies[0], key).not.toHaveProperty(key);
  }
  expect(bodies[0].adaptive).toBe(true);

  // A raft needs a fixed layer height: Adaptive goes, and is not sent.
  await page.locator("#beltRaft").check();
  await expect(page.locator("#adaptive")).toHaveCount(0);
  await expect(page.locator("#amin")).toHaveCount(0);
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  for (const key of ["adaptive", "adaptiveMin", "adaptiveMax"]) expect(bodies[1], key).not.toHaveProperty(key);
  await page.locator("#beltRaft").uncheck();
  await expect(page.locator("#adaptive")).toBeChecked();

  // Back on a flat printer, the settings return with what they held.
  await page.locator("#machineKind").selectOption("cartesian");
  await expect(page.locator("#zhop")).toHaveValue("smart");
  await expect(page.locator("#paretoBtn")).toBeVisible();
  await expect(page.locator("#printOrder")).toHaveValue("sequential");
});

test("a belt hides elephant's foot and keeps the support brim, and a flat printer sends both again", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: body.belt ? beltCube : cube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#levelPick").selectOption("advanced");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  await page.locator("#efoot").fill("0.3");
  await page.locator("#stbrim").fill("4");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].elephantsFootCompensationMm).toBe(0.3);
  expect(bodies[0].supportTreeBrimMm).toBe(4);

  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#efoot")).toHaveCount(0);
  await expect(page.locator("#stbrim")).toHaveValue("4");
  await expect(page.locator("#xyhole")).toBeVisible();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].belt).toBeTruthy();
  expect(bodies[1]).not.toHaveProperty("elephantsFootCompensationMm");
  expect(bodies[1].supportTreeBrimMm).toBe(4);

  await page.locator("#machineKind").selectOption("cartesian");
  await expect(page.locator("#efoot")).toHaveValue("0.3");
  await expect(page.locator("#stbrim")).toHaveValue("4");
  await page.locator("#slice").click();
  // Back on the first recipe, a quiet refresh may land before the click and send its own request.
  await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(3);
  const flat = bodies[bodies.length - 1];
  expect(flat.belt).toBeFalsy();
  expect(flat.elephantsFootCompensationMm).toBe(0.3);
  expect(flat.supportTreeBrimMm).toBe(4);
});

test("belt anchor lines are on for a belt with supports, set by their spacing, and never sent by a flat printer", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: body.belt ? beltCube : cube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  // A flat printer neither shows nor sends them.
  await expect(page.locator("#anchorlines")).toHaveCount(0);
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).not.toHaveProperty("supportBeltAnchorMm");

  // A belt shows the switch, on, and sends 10 mm.
  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#anchorlines")).toBeChecked();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].belt).toBeTruthy();
  expect(bodies[1].supportBeltAnchorMm).toBe(10);

  // The spacing is an advanced setting.
  await page.locator("#levelPick").selectOption("advanced");
  await page.locator("#anchorspacing").fill("15");
  await page.locator("#anchorspacing").press("Tab");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.at(-1)?.supportBeltAnchorMm).toBe(15);

  await page.locator("#anchorlines").uncheck();
  await expect(page.locator("#anchorspacing")).toHaveCount(0);
  const before = bodies.length;
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBeGreaterThan(before);
  expect(bodies.at(-1)).not.toHaveProperty("supportBeltAnchorMm");
});

test("Max length shows only for a capped belt", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#beltUnlimited")).toBeChecked();
  await expect(page.locator("#beltLength")).toHaveCount(0);
  await page.locator("#beltUnlimited").uncheck();
  await expect(page.locator("#beltLength")).toBeVisible();
  await expect(page.locator("#beltLength")).toHaveValue("200");
  await page.locator("#beltUnlimited").check();
  await expect(page.locator("#beltLength")).toHaveCount(0);
});

test("a belt too short for the part offers the length that fits", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    const cap = (body.belt as { maxLengthMm?: number } | undefined)?.maxLengthMm;
    if (cap !== undefined && cap < 57) {
      return route.fulfill({ status: 400, json: { error: `belt.maxLengthMm ${cap} is shorter than the belt run of 56.57 mm` } });
    }
    await route.fulfill({ json: beltCube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await page.locator("#beltUnlimited").uncheck();
  await page.locator("#beltLength").fill("30");
  await page.locator("#beltLength").blur();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  const toast = page.locator("#toasts").getByRole("alert").filter({ hasText: "shorter than this run of 56.57 mm" });
  await expect(toast).toBeVisible();
  await expect(toast.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(toast.getByRole("button", { name: "Unlimited" })).toBeVisible();
  await settled(page);
  await toast.getByRole("button", { name: "Set max length to 57 mm" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect((bodies[1].belt as Record<string, unknown>).maxLengthMm).toBe(57);
  await expect(page.locator("#beltLength")).toHaveValue("57");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.keyboard.press("Control+z");
  await expect(page.locator("#beltLength")).toHaveValue("30");
});

test("the generic belt printer is one pick in the printer list", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: body.belt ? beltCube : cube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await expect(page.locator("#beltFields")).toBeHidden();
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machinePrinter").selectOption({ label: "Generic belt 45°" });
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await expect(page.locator("#machineKind")).toHaveValue("belt");
  await expect(page.locator("#beltFields")).toBeVisible();
  await expect(page.locator("#beltAngle")).toHaveValue("45");
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "1");

  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect((bodies[0].belt as Record<string, unknown>).angleDeg).toBe(45);

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#machinePrinter").selectOption("lime-220");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await expect(page.locator("#beltFields")).toBeHidden();
  await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "0");
});

test("a belt edit is one undo step", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#machineKind").selectOption("belt");
  await expect(page.locator("#beltAngle")).toHaveValue("45");
  await page.locator("#beltAngle").fill("35");
  await page.locator("#beltAngle").blur();
  await page.keyboard.press("Control+z");
  await expect(page.locator("#beltAngle")).toHaveValue("45");
  await page.keyboard.press("Control+Shift+Z");
  await expect(page.locator("#beltAngle")).toHaveValue("35");
});

test.describe("belt fields stay in the sheet", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a belt printer keeps the prepare canvas", async ({ page }) => {
    await quiet(page);
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.goto("/?layout=compact");
    await expect(page.locator("html")).toHaveClass(/layout-compact/);
    const before = await share(page, "#prepare");
    expect(before).toBeGreaterThanOrEqual(0.7);

    await page.locator("#compactTabs [data-tab=settings]").click();
    await page.locator("#machineKind").selectOption("belt");
    await expect(page.locator("#beltFields")).toBeVisible();
    await page.locator("#compactTabs [data-tab=prepare]").click();
    await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
    await settled(page);
    await expect(page.locator("#prepare")).toHaveAttribute("data-belt", "1");
    await expect(page.locator("#prepare")).toHaveAttribute("data-belt-plane", "1");
    const after = await share(page, "#prepare");
    expect(after, `prepare share ${after}`).toBeGreaterThanOrEqual(0.7);
  });
});

// overhang_ledge on a 45° belt with floor supports. The skeleton is in the reply frame and
// `ls` names the preview layer each knot prints on; site ids stay in the slice frame.
const beltLedge = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/ledge-belt-skeleton.json"), "utf8"));

test("a belt printer's supports can be picked and pruned", async ({ page }) => {
  await quiet(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: beltLedge });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="overhang_ledge.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect((bodies[0].belt as Record<string, unknown>).floorSupports).toBe(true);
  expect(bodies[0].includeSkeleton).toBe(true);
  await page.locator("#tabPreview").click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(page.locator("#readHigh")).toHaveText(`Z ${beltLedge.layers.at(-1).z.toFixed(2)}`);

  await page.keyboard.press("e");
  const readout = page.locator("#supportReadout");
  await expect(readout).toHaveText("");
  await page.locator('#supportEditbar [data-scope="tree"]').click();
  await expect(page.locator("#pane3d")).toHaveAttribute("data-gaps", "0");
  await expect(page.locator("#supportEdits")).not.toContainText("isn't available on a belt printer");

  // Hide everything below belt z 12. Limb 1's top knot prints on layer 14.99 but sits at lab height 11.35,
  // so only a test of the knot's layer keeps it in view.
  const low = beltLedge.layers.findIndex((layer: { z: number }) => layer.z >= 12);
  await page.locator("#rangeLow").evaluate((el: HTMLInputElement, value: number) => {
    el.value = String(value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, low);

  // Sweep the view with pointer moves until the one-tip tree (limb 1) is under the pointer.
  const at = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>("#view3d")!;
    const label = document.querySelector("#supportReadout")!;
    const box = canvas.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 4) {
      for (let x = box.left + 2; x < box.right; x += 4) {
        canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, buttons: 0, bubbles: true }));
        if (label.textContent === "Tree · 1 tip") return { x, y };
      }
    }
    return null;
  });
  expect(at, "a support under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(at!.x, at!.y);
  await expect(readout).toHaveText("Tree · 1 tip");
  await expect(page.getByRole("button", { name: "Delete tree" })).toBeEnabled();

  await page.getByRole("button", { name: "Delete tree" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  const s = beltLedge.skeleton;
  expect(bodies[1].supportEdits).toEqual([{ kind: "prune", sites: [{ xy: [s.siteX[0], s.siteY[0]], z: s.siteZ[0] }] }]);
  await expect(page.locator("#supportEdits li[data-edit]")).toHaveCount(1);
});

// The same ledge after a prune of its largest tree, which leaves a gap. `z`, `min`, `max`, and `outline` are in the
// slice frame, where a regrow runs; `tilted` is where the preview draws it. Regenerate with the ignored test in
// crates/lime-slice-core/tests/suite/e2e_fixtures.rs.
const beltLedgePruned = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/ledge-belt-pruned.json"), "utf8"));

test("a belt printer draws the gap a prune left and regrows it by the slice-frame region", async ({ page }) => {
  await quiet(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const gap = beltLedgePruned.supportEdits[0].floating[0];
  expect(gap.tilted, "the fixture's gap says where the preview draws it").toBeTruthy();
  // The tree the fixture pruned: the one with the most tips.
  const s = beltLedge.skeleton;
  const live = (root: number) => s.tree.filter((t: number, k: number) => t === root && s.live[k] === 1).length;
  const root = [...s.tree].sort((a: number, b: number) => live(b) - live(a))[0];
  const tips = live(root);
  expect(tips).toBeGreaterThan(1);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    const edits = (body.supportEdits ?? []) as { kind: string }[];
    if (edits.some((edit) => edit.kind === "regrow")) {
      const held = { status: "applied", changedLayers: 3, newlyFloatingMm2: -gap.areaMm2, floating: [] };
      return route.fulfill({ json: { ...beltLedgePruned, coverage: [], supportEdits: [beltLedgePruned.supportEdits[0], held] } });
    }
    await route.fulfill({ json: edits.length ? beltLedgePruned : beltLedge });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="overhang_ledge.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  await page.locator("#tabPreview").click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(page.locator("#readHigh")).toHaveText(`Z ${beltLedge.layers.at(-1).z.toFixed(2)}`);

  await page.keyboard.press("e");
  await page.locator('#supportEditbar [data-scope="tree"]').click();
  await expect(page.locator("#pane3d")).toHaveAttribute("data-gaps", "0");
  const readout = page.locator("#supportReadout");
  // The sweep moves the pointer over the view until the readout names what is under it.
  const sweep = (label: string) =>
    page.evaluate((want) => {
      const canvas = document.querySelector<HTMLCanvasElement>("#view3d")!;
      const text = document.querySelector("#supportReadout")!;
      const box = canvas.getBoundingClientRect();
      for (let y = box.top + 2; y < box.bottom; y += 3) {
        for (let x = box.left + 2; x < box.right; x += 3) {
          canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, buttons: 0, bubbles: true }));
          if (text.textContent?.startsWith(want)) return { x, y };
        }
      }
      return null;
    }, label);
  const tree = await sweep(`Tree · ${tips} tips`);
  expect(tree, "the largest tree under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(tree!.x, tree!.y);
  await page.getByRole("button", { name: "Delete tree" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].supportEdits).toHaveLength(1);

  // The gap is listed by its layers' belt positions, which the layer slider shows, not by the nozzle plane's height.
  await expect(page.locator("#pane3d")).toHaveAttribute("data-gaps", "1");
  const row = page.locator("#supportEdits li.se-gap");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`Z ${gap.tilted.ls[0].toFixed(2)}–${gap.tilted.ls[1].toFixed(2)}`);
  await expect(page.locator("#supportEdits")).not.toContainText("isn't available on a belt printer");
  await expect(row.getByRole("button", { name: "Regrow" })).toBeEnabled();

  // Above the gap's top layer the slider hides it, and nothing is under the pointer.
  const above = beltLedgePruned.layers.findIndex((layer: { z: number }) => layer.z > gap.tilted.ls[1] + 0.01);
  await page.locator("#rangeLow").evaluate((el: HTMLInputElement, value: number) => {
    el.value = String(value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, above);
  expect(await sweep("Unheld"), "a gap whose top layer is under the slider").toBeNull();
  await page.locator("#rangeLow").evaluate((el: HTMLInputElement) => {
    el.value = "0";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

  // It is drawn on the tilted layer: the pointer finds it where the preview shows it.
  const found = await sweep("Unheld");
  expect(found, "the gap under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(found!.x, found!.y);
  await expect(readout).toHaveText(new RegExp(`^Unheld · ${gap.areaMm2.toFixed(1)} mm² · Z ${gap.tilted.ls[0].toFixed(2)}`));

  // Regrow sends the slice-frame region and z, as they came, after the prune.
  await page.getByRole("button", { name: "Regrow here" }).click();
  await expect.poll(() => bodies.length).toBe(3);
  const edits = bodies[2].supportEdits as Record<string, unknown>[];
  expect(edits).toHaveLength(2);
  expect(edits[0].kind).toBe("prune");
  const [x0, y0] = gap.min;
  const [x1, y1] = gap.max;
  expect(edits[1]).toEqual({ kind: "regrow", region: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]], z: gap.z });
  expect(Math.abs(gap.z[1] - gap.tilted.ls[1])).toBeGreaterThan(1);
  await expect(page.locator("#pane3d")).toHaveAttribute("data-gaps", "0");
  await expect(page.locator("#supportEdits li[data-edit]")).toHaveCount(2);
  await expect(page.locator("#supportEdits li[data-edit]").nth(1)).toContainText(`Regrow · ${gap.areaMm2.toFixed(1)} mm²`);
});

// The same ledge printed twice, back to back. The skeleton and the gaps are the first copy's planned part, and
// `beltCopies` says how far the second copy sits along the belt, in y and in belt position. Regenerate with the ignored
// tests in crates/lime-slice-core/tests/suite/e2e_fixtures.rs.
const beltCopies = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/ledge-belt-copies.json"), "utf8"));
const beltCopiesPruned = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/ledge-belt-copies-pruned.json"), "utf8"));

/** Moves the pointer over the 3D view until the support readout starts with `label`. */
function sweep(page: Page, label: string) {
  return page.evaluate((want) => {
    const canvas = document.querySelector<HTMLCanvasElement>("#view3d")!;
    const text = document.querySelector("#supportReadout")!;
    const box = canvas.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 3) {
      for (let x = box.left + 2; x < box.right; x += 3) {
        canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, buttons: 0, bubbles: true }));
        if (text.textContent?.startsWith(want)) return { x, y };
      }
    }
    return null;
  }, label);
}

/** Puts the layer slider's low end on layer `index`. */
function lowLayer(page: Page, index: number) {
  return page.locator("#rangeLow").evaluate((el: HTMLInputElement, value: number) => {
    el.value = String(value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, index);
}

async function openTwoCopies(page: Page, replies: (edits: { kind: string }[]) => unknown) {
  await quiet(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    bodies.push(body);
    await route.fulfill({ json: replies((body.supportEdits ?? []) as { kind: string }[]) });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await page.locator("#beltCopies").fill("2");
  await page.locator("#beltCopies").blur();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="overhang_ledge.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect((bodies[0].belt as Record<string, unknown>).copies).toBe(2);
  await page.locator("#tabPreview").click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await expect(page.locator("#readHigh")).toHaveText(`Z ${beltCopies.layers.at(-1).z.toFixed(2)}`);
  await page.keyboard.press("e");
  await page.locator('#supportEditbar [data-scope="tree"]').click();
  return bodies;
}

test("a belt printer's second copy has its supports drawn and picked like the first", async ({ page }) => {
  const bodies = await openTwoCopies(page, () => beltCopies);
  const s = beltCopies.skeleton;
  expect(beltCopies.beltCopies.count).toBe(2);
  expect(beltCopies.layers.length % 2).toBe(0);
  const second = beltCopies.layers.length / 2;
  // Copy 1 prints on the same layers, a whole shift further along the belt.
  expect(beltCopies.layers[second].z - beltCopies.layers[0].z).toBeCloseTo(beltCopies.beltCopies.shiftMm, 6);
  const pane = page.locator("#pane3d");
  await expect(pane).toHaveAttribute("data-copies", "2");

  // Hide the first copy by the layer slider, so what the pointer finds is on the second.
  await lowLayer(page, second);
  const at = await sweep(page, "Tree · 1 tip");
  expect(at, "a support of the second copy under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(at!.x, at!.y);
  const readout = page.locator("#supportReadout");
  await expect(readout).toHaveText("Tree · 1 tip");
  await expect(page.getByRole("button", { name: "Delete tree" })).toBeEnabled();

  // The selection is drawn on every copy in view. Limb 1 is the one-tip tree: its knot pairs are its capsules.
  const pairs = s.start[1] - s.start[0] - 1;
  await expect(pane).toHaveAttribute("data-capsules", String(pairs));
  await lowLayer(page, 0);
  await expect(pane).toHaveAttribute("data-capsules", String(2 * pairs));

  // The edit is the planned part's: the first copy's sites, so every copy changes together.
  await page.getByRole("button", { name: "Delete tree" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].supportEdits).toEqual([{ kind: "prune", sites: [{ xy: [s.siteX[0], s.siteY[0]], z: s.siteZ[0] }] }]);
});

test("a belt printer's second copy shows the gap a prune left and regrows it", async ({ page }) => {
  const gap = beltCopiesPruned.supportEdits[0].floating[0];
  const bodies = await openTwoCopies(page, (edits) => (edits.length ? beltCopiesPruned : beltCopies));
  const pane = page.locator("#pane3d");
  const second = beltCopies.layers.length / 2;
  // Prune the largest tree, with both copies in view.
  const tree = await sweep(page, "Tree · 2 tips");
  expect(tree, "the two-tip tree under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(tree!.x, tree!.y);
  await page.getByRole("button", { name: "Delete tree" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  await expect(pane).toHaveAttribute("data-gaps", "1");
  await expect(pane).toHaveAttribute("data-gaps-drawn", "2");

  // The first copy's layers are hidden, so a gap under the pointer is the second copy's.
  await lowLayer(page, second);
  await expect(pane).toHaveAttribute("data-gaps-drawn", "1");
  const found = await sweep(page, "Unheld");
  expect(found, "the second copy's gap under the pointer somewhere in the view").not.toBeNull();
  await page.mouse.click(found!.x, found!.y);
  await expect(page.locator("#supportReadout")).toHaveText(new RegExp(`^Unheld · ${gap.areaMm2.toFixed(1)} mm²`));

  // Regrow sends the slice-frame region and z of the one planned gap.
  await page.getByRole("button", { name: "Regrow here" }).click();
  await expect.poll(() => bodies.length).toBe(3);
  const edits = bodies[2].supportEdits as Record<string, unknown>[];
  const [x0, y0] = gap.min;
  const [x1, y1] = gap.max;
  expect(edits[1]).toEqual({ kind: "regrow", region: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]], z: gap.z });
});

test("regrow of a patch no tree can reach is one stale edit and the button stays off", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await quiet(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const gap = beltLedgePruned.supportEdits[0].floating[0];
  const stale = {
    status: "stale",
    missed: 1,
    changedLayers: 0,
    newlyFloatingMm2: 0,
    floating: [gap],
  };
  const open = { ...beltLedgePruned, coverage: [gap], supportEdits: [] };
  const requests: { kind: string }[][] = [];
  await page.route("**/api/slice", async (route) => {
    const edits = (route.request().postDataJSON()?.supportEdits ?? []) as { kind: string }[];
    requests.push(edits);
    const body = edits.some((edit) => edit.kind === "regrow")
      ? { ...open, coverage: [gap], supportEdits: edits.map(() => stale) }
      : open;
    await route.fulfill({ json: body });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#machineKind").selectOption("belt");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="overhang_ledge.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await setSupports(page, "auto");
  await page.locator("#slice").click();
  await expect.poll(() => requests.length).toBe(1);
  await page.locator("#tabPreview").click();
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.keyboard.press("e");

  const row = page.locator("#supportEdits li.se-gap");
  await expect(row).toHaveCount(1);
  const regrow = row.getByRole("button", { name: "Regrow" });
  await expect(regrow).toBeEnabled();
  await regrow.click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toHaveLength(1);
  expect(requests[1][0].kind).toBe("regrow");

  const edit = page.locator("#supportEdits li[data-edit]");
  await expect(edit).toHaveCount(1);
  await expect(edit).toContainText("No support can reach this patch.");
  await expect(page.locator("#toasts")).toContainText("No support can reach this patch.");
  await expect(edit.locator(".se-badge")).toHaveAttribute("data-badge", "stale");
  await expect(regrow).toBeDisabled();
  await expect(regrow).toHaveAttribute("title", "Already in the edits");

  await regrow.click({ force: true });
  await expect.poll(() => requests.length).toBe(2);
  await expect(edit).toHaveCount(1);

  const found = await sweep(page, "Unheld");
  expect(found, "the patch under the pointer").not.toBeNull();
  await page.mouse.click(found!.x, found!.y);
  const here = page.getByRole("button", { name: "Regrow here" });
  await expect(here).toBeDisabled();
  await expect(here).toHaveAttribute("title", "Already in the edits");
  await here.click({ force: true });
  await expect.poll(() => requests.length).toBe(2);
  await expect(edit).toHaveCount(1);

  fs.mkdirSync("/opt/cursor/artifacts/regrow-stale", { recursive: true });
  await page.locator("#supportEdits").screenshot({ path: "/opt/cursor/artifacts/regrow-stale/stale-regrow.png" });

  await edit.locator('[data-action="remove"]').click();
  await expect(regrow).toBeEnabled();
  await expect(regrow).not.toHaveAttribute("title");
});
