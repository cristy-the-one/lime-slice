import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { pluginProject } from "./plugin-fixture";
import { plateClick } from "./plate-rows";

/**
 * The Check list's KiCad model section (docs/plan-kicad-parts.md, milestone 7): the same synthetic four-lead SMD switch
 * as mcp/kicad-check-occt.test.ts, read from an STL whose numbers are KiCad's frame, against the hand-made footprint
 * mcp/fixtures/kicad/SW_Lime_4Lead.kicad_mod picked with Footprint…. Right as built every check passes; with its leads
 * turned 90° (c) fails and (d) names the model_place call that turns it back; typed pads work without a file; with
 * nothing selected the controls say why. Nothing moves: the check reports.
 */

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "kicad-check");
const FOOTPRINT = path.join("mcp", "fixtures", "kicad", "SW_Lime_4Lead.kicad_mod");

type V = [number, number, number];

function triangles(boxes: [V, V][]): number[][] {
  const tris: number[][] = [];
  for (const [min, max] of boxes) {
    const c = (i: number): V => [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]];
    for (const [a, b, d, e] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
      tris.push([...c(a!), ...c(b!), ...c(d!)], [...c(a!), ...c(d!), ...c(e!)]);
    }
  }
  return tris;
}

/** A binary STL of boxes. */
function stl(tris: number[][]): Buffer {
  const out = Buffer.alloc(84 + tris.length * 50);
  out.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const at = 84 + i * 50;
    t.forEach((v, k) => out.writeFloatLE(v, at + 12 + k * 4));
  });
  return out;
}

/** The switch in KiCad's frame: a body 5 × 5 × 2 at a 0.1 mm standoff, a foot under each pad (model y = −footprint y). */
function switchTriangles(turn90 = false): number[][] {
  const feet: [number, number][] = [[-3, 2], [3, 2], [3, -1.5], [-3, -1.5]];
  const at = (x: number, y: number): [number, number] => (turn90 ? [-y, x] : [x, y]);
  return triangles([
    [[-2.5, -2.5, 0.1], [2.5, 2.5, 2.1]],
    ...feet.map(([x, y]) => {
      const [cx, cy] = at(x, y);
      const [hx, hy] = turn90 ? [0.4, 0.6] : [0.6, 0.4];
      return [[cx - hx, cy - hy, 0], [cx + hx, cy + hy, 0.3]] as [V, V];
    }),
  ]);
}

async function loadSwitch(page: Page, turned = false, format: "stl" | "step" = "stl") {
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  const tris = switchTriangles(turned);
  if (format === "step") {
    await page.route("**/api/mesh", route => route.fulfill({ json: { positions: tris.flat(), seatMm: 0 } }));
    await page.locator("#file").setInputFiles({ name: "SW_Lime_4Lead.step", mimeType: "application/step", buffer: Buffer.from("ISO-10303-21;") });
  } else {
    await page.locator("#file").setInputFiles({ name: "SW_Lime_4Lead.stl", mimeType: "model/stl", buffer: stl(tris) });
  }
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
}

/** Colour the part in Pose, so (e) has a colour of its own to read. */
async function colour(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("2");
  await expect(page.locator("#tabPose")).toHaveAttribute("aria-selected", "true");
  await page.locator("#posePanel [data-pose-colour]").fill("#1c1c1e");
  await expect(page.locator("#pose")).toHaveAttribute("data-part-colors", /:#1c1c1e/);
  await page.locator("#tabPrepare").click();
}

async function openCheck(page: Page) {
  await plateClick(page, "check");
  await expect(page.locator("#prepareCheck")).toBeVisible();
  await expect(page.locator("#prepareKicad")).toBeVisible();
}

test("the KiCad section reads a footprint and passes the switch built right", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await loadSwitch(page);
  await colour(page);
  await openCheck(page);
  await expect(page.locator("#prepareKicadPick")).toHaveAttribute("aria-disabled", "false");
  await page.locator("#prepareKicadInput").setInputFiles(FOOTPRINT);
  await expect(page.locator("#prepareKicadFile")).toHaveText("SW_Lime_4Lead.kicad_mod · 4 pads");
  await expect(page.locator("#prepareKicadKind")).toHaveValue("smd");
  const note = page.locator("#prepareKicadNote");
  await expect(note).toContainText("KiCad model (SMD, footprint SW_Lime_4Lead.kicad_mod): seating plane at z = 0; 4 feet on 4 pads");
  await expect(note).toContainText("origin at the anchor; every part coloured; inside the courtyard by 0.5 mm");
  await expect(page.locator("#prepareKicad")).toHaveAttribute("data-passed", "true");
  const rows = page.locator("#prepareKicadList [data-kicad-check]");
  for (const check of ["a", "b", "c", "d", "e", "f", "g", "standoff"]) await expect(page.locator(`#prepareKicadList [data-kicad-check='${check}']`)).toHaveCount(1);
  await expect(page.locator("#prepareKicadList .is-bad")).toHaveCount(0);
  await expect(rows.filter({ hasText: "(c) 4 feet on 4 pads" })).toHaveCount(1);
  await page.locator("#prepareKicad").screenshot({ path: path.join(shots, "kicad-right.png") });
  await page.screenshot({ path: path.join(shots, "kicad-right-window.png") });
});

test("turned 90°, (c) fails and (d) names the call that turns it back; nothing moves", async ({ page }) => {
  fs.mkdirSync(shots, { recursive: true });
  await loadSwitch(page, true);
  await colour(page);
  await openCheck(page);
  const placed = await page.locator("#prepare").getAttribute("data-plate-selected");
  await page.locator("#prepareKicadInput").setInputFiles(FOOTPRINT);
  await expect(page.locator("#prepareKicad")).toHaveAttribute("data-passed", "false");
  await expect(page.locator("#prepareKicadList [data-kicad-check='c']")).toHaveClass(/is-bad/);
  const d = page.locator("#prepareKicadList [data-kicad-check='d']");
  await expect(d).toHaveClass(/is-bad/);
  await expect(d).toContainText("The model is turned 90° about Z: a turn of -90° about Z puts its feet on their pads. model_place {object:\"SW_Lime_4Lead.stl\", turnZ:-90} on the part fixes it.");
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-selected", placed ?? "");
  await page.locator("#prepareKicad").screenshot({ path: path.join(shots, "kicad-turned.png") });
});

test("the KiCad entry can align a stored switch without moving it", async ({ page }) => {
  await loadSwitch(page, true);
  await colour(page);
  await openCheck(page);
  const turned = fs.readFileSync(FOOTPRINT, "utf8")
    .replace("SW_Lime_4Lead.step", "Other.step")
    .replace("rotate (xyz 0 0 0)", "rotate (xyz 0 0 90)");
  const input = page.locator("#prepareKicadInput");
  const check = page.locator("#prepareKicad");
  const selection = page.locator("#prepareKicadUseEntry");
  await input.setInputFiles({ name: "SW_Lime_4Lead.kicad_mod", mimeType: "text/plain", buffer: Buffer.from(turned) });
  await expect(check).toHaveAttribute("data-passed", "false");
  await expect(check.locator("[data-kicad-check='g']")).toContainText("Other.step");
  await expect(check.locator("[data-kicad-check='asPlaced']")).toContainText("the model passed");
  await expect(selection).not.toBeChecked();
  await selection.check();
  await expect(check).toHaveAttribute("data-passed", "true");
  await expect(page.locator("#prepareKicadNote")).toContainText("As placed by KiCad");
  await expect(check.locator("[data-kicad-check='asStored']")).toContainText("As stored (no footprint transform) failed");
  await expect(check.locator("[data-kicad-check='d']")).not.toContainText("model_place");
  await input.setInputFiles(FOOTPRINT);
  await expect(check).toHaveAttribute("data-passed", "false");
  await expect(check.locator("[data-kicad-check='asStored']")).toHaveCount(0);
  await expect(selection).not.toBeChecked();
  await expect(selection).toBeHidden();
});

test("the imported STEP name selects the matching entry automatically", async ({ page }) => {
  await loadSwitch(page, true, "step");
  await colour(page);
  await openCheck(page);
  const turned = fs.readFileSync(FOOTPRINT, "utf8").replace("rotate (xyz 0 0 0)", "rotate (xyz 0 0 90)");
  await page.locator("#prepareKicadInput").setInputFiles({ name: "SW_Lime_4Lead.kicad_mod", mimeType: "text/plain", buffer: Buffer.from(turned) });
  await expect(page.locator("#prepareKicad")).toHaveAttribute("data-passed", "true");
  await expect(page.locator("#prepareKicadNote")).toContainText("As placed by KiCad");
  await expect(page.locator("#prepareKicadUseEntry")).toBeHidden();
});

test("typed pads stand in for a file, and with nothing selected the controls say why", async ({ page }) => {
  // The KiCad controls are already mounted when a slow first Check loads
  // the separate thin-wall module. Typing before it arrives must be safe.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/assets\/model-check-(?!worker-)[^/]*\.js$/, async route => {
    await held;
    await route.continue();
  });
  const pads = page.locator("#prepareKicadPads");
  const text = "1 -3 -2 1.4 1\n2 3 -2 1.4 1\n3 3 1.5 1.4 1\n4 -3 1.5 1.4 1";
  try {
    await loadSwitch(page);
    await openCheck(page);
    await pads.fill(text);
  } finally {
    release();
  }
  await expect(page.locator("#prepareCheckNote")).not.toBeEmpty();
  await expect(pads).toHaveValue(text);
  await page.locator("#prepareKicadRun").click();
  const note = page.locator("#prepareKicadNote");
  await expect(note).toContainText("KiCad model (SMD, 4 typed pads): seating plane at z = 0; 4 feet on 4 pads");
  // The part has no colour of its own here: (e) says so.
  await expect(page.locator("#prepareKicadList [data-kicad-check='e']")).toHaveClass(/is-bad/);
  await page.locator("#prepareKicadPads").fill("1 -3 -2 1.4");
  await page.locator("#prepareKicadRun").click();
  await expect(note).toHaveText("Each pad line is: number x y w h, and a drill for a plated hole, in mm.");
  // Nothing selected: disabled, with the reason in the tip.
  // A click on an empty spot of the objects list clears the selection.
  await page.locator("#objectList").dispatchEvent("click");
  await expect(page.locator("#prepareKicadRun")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("#prepareKicadRun")).toHaveAttribute("data-tip", "Select a part or an assembly.");
  await expect(page.locator("#prepareKicadPick")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("#prepareKicadList [data-kicad-check]")).toHaveCount(0);
});

test("a reopened project checks its saved footprint, supports comparisons and recovers after a bad file", async ({ page }) => {
  const snapshot = "kicad_mod:\n" + fs.readFileSync(FOOTPRINT, "utf8");
  await pluginProject(page, { after: [2], edit(doc) {
    const node = doc.objects[0]!.modelTree.nodes.find(row => row.plugin)!;
    (node.plugin as { params: Record<string, string> }).params.footprint = snapshot;
  } });
  await page.locator("#tabPrepare").click();
  await openCheck(page);
  const label = page.locator("#prepareKicadFile");
  const reset = page.locator("#prepareKicadReset");
  const note = page.locator("#prepareKicadNote");
  await expect(label).toContainText("Saved");
  await expect(note).toContainText("SW_Lime_4Lead");
  await expect(page.locator("#prepareKicadPads")).toBeDisabled();
  // This fixture is a box, so the four lands must not receive a passing verdict.
  await expect(page.locator("#prepareKicad")).toHaveAttribute("data-passed", "false");
  await page.locator("#prepareKicadInput").setInputFiles("mcp/fixtures/kicad/R_Lime_0603.kicad_mod");
  await expect(label).toContainText("R_Lime_0603");
  await page.locator("#prepareKicadInput").setInputFiles({ name: "broken.kicad_mod", mimeType: "text/plain", buffer: Buffer.from("broken") });
  await expect(note).toContainText("not a KiCad footprint");
  await expect(page.locator("#prepareKicad")).not.toHaveAttribute("data-passed");
  await reset.click();
  await expect(note).toContainText("SW_Lime_4Lead");
  await reset.click();
  await expect(page.locator("#prepareKicadPads")).toBeEnabled();
  await reset.click();
  await expect(label).toContainText("Saved");
});
