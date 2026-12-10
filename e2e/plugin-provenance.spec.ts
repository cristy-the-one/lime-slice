import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { pluginProject } from "./plugin-fixture";
import { scriptedLibrary, scriptedRunner } from "./plugins-scripted";

/**
 * --- Provenance (docs/plan-kicad-parts.md D12, milestone 9). A plugin whose params say where their values came from:
 * the Plugins panel marks the estimated field "est." and gives the source and tolerance in each field's tip; the
 * Parameters panel marks a project variable set as estimated the same way, from the project file.
 */

const shots = process.env.LIME_SHOTS ?? "test-results/plugin-provenance";
const sha = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");
const BODY = "use lime_recipe::{ops, Session};\nfn main() {\n    let mut s = Session::start();\n    let h = s.number(\"baseH\", 3.5).unit(\"mm\").source(\"catalogue p2\").tolerance(-0.1, 0.1).get();\n    let g = s.number(\"standoff\", 0.1).unit(\"mm\").estimated().get();\n    let p = s.solid_new(ops::cuboid(6.0, 6.0, h + g)).unwrap();\n    s.done(&p);\n}\n";
const PARAMS = [
  { name: "baseH", kind: "number", default: 3.5, unit: "mm", label: "Body height", source: "catalogue p2", tolerance: [-0.1, 0.1] },
  { name: "standoff", kind: "number", default: 0.1, unit: "mm", label: "Standoff", estimated: true },
];
const FILE_SWITCH = ["//! ---", "//! plugin: switch-body", "//! title: Switch body", "//! version: 1", "//! description: A tactile switch body from its datasheet.", "//! author: Marius", "//! api: 1.26", `//! source-sha256: ${sha(BODY)}`, "//! target: new", `//! params: ${JSON.stringify(PARAMS)}`, "//! ---", BODY].join("\n");

const card = (page: Page) => page.locator("#modelPlugins");

test("an estimated param is marked, and each field's tip gives its source and tolerance", async ({ page }) => {
  mkdirSync(shots, { recursive: true });
  await pluginProject(page, {
    before: async (p) => {
      await scriptedLibrary(p, false, { "switch-body.rs": FILE_SWITCH });
      await scriptedRunner(p);
    },
    edit: (doc) => {
      doc.parameters = { leadT: 0.25, pitch: 2.54 };
      doc.parameterProvenance = { leadT: { estimated: true }, pitch: { source: "drawing B", tolerance: [-0.05, 0.05] } };
    },
  });
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelMenuPlugins").click();
  await expect(card(page)).toBeVisible();
  await card(page).locator("#modelPluginsSearch").fill("switch");
  await card(page).locator("#modelPluginsSearch").press("Enter");
  await expect(card(page).locator("#modelPluginsTitle")).toContainText("Switch body");

  const standoff = card(page).locator(".mh-plugin-field").filter({ has: page.locator('[data-name="standoff"]') });
  const baseH = card(page).locator(".mh-plugin-field").filter({ has: page.locator('[data-name="baseH"]') });
  await expect(standoff.locator(".mh-plugin-estimated")).toHaveText("est.");
  await expect(standoff).toHaveAttribute("data-tip", "Estimated: not read from a source.");
  await expect(baseH.locator(".mh-plugin-estimated")).toHaveCount(0);
  await expect(baseH).toHaveAttribute("data-tip", "Source: catalogue p2. Tolerance −0.1 / +0.1 mm.");
  await baseH.locator(".mh-plugin-name").hover();
  await expect(page.locator(".lime-tip")).toContainText("Source: catalogue p2");
  await page.screenshot({ path: `${shots}/plugin-field-tip.png` });
  await standoff.locator(".mh-plugin-name").hover();
  await expect(page.locator(".lime-tip")).toContainText("Estimated: not read from a source.");
  await page.screenshot({ path: `${shots}/plugin-field-estimated.png` });

  // The Parameters panel: the project's variables, one estimated and one sourced.
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelMenuParameters").click();
  await expect(page.locator("#modelParamsMain")).toBeVisible();
  const leadT = page.locator("#modelParamsBody tr").filter({ has: page.locator('[data-param-name]') }).nth(0);
  const pitch = page.locator("#modelParamsBody tr").filter({ has: page.locator('[data-param-name]') }).nth(1);
  await expect(leadT.locator(".model-param-estimated")).toHaveText("est.");
  await expect(leadT).toHaveAttribute("data-tip", "Estimated: not read from a source.");
  await expect(pitch.locator(".model-param-estimated")).toHaveCount(0);
  await expect(pitch).toHaveAttribute("data-tip", "Source: drawing B. Tolerance −0.05 / +0.05.");
  await page.screenshot({ path: `${shots}/parameters-estimated.png` });
});
