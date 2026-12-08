import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { canvasShare } from "../src/ui/compact/viewport-share.ts";
import { settled } from "./settle";
import { autoSliceOff } from "./auto-slice";

const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));

async function quiet(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-closed-groups", "[]"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: undefined });
  });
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

test("filament and nozzle pick the pressure advance, and a bad file can be retried", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await expect(page.locator("#machinePrinter")).toHaveValue("lime-220");
  await expect(page.locator("#machineFilament")).toHaveValue("lime-pla");
  await expect(page.locator("#machineNozzle")).toHaveValue("0.4");
  await expect(page.locator("#machineAdvance")).toHaveValue("0");
  await expect(page.locator("#machineFlow")).toHaveValue("1");
  await expect(page.locator("#machineTemps")).toHaveText("Nozzle 200 °C · bed 60 °C");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#machineFilament").selectOption("lime-petg");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await expect(page.locator("#machineAdvance")).toHaveValue("0.05");
  await expect(page.locator("#machineTemps")).toHaveText("Nozzle 240 °C · bed 80 °C");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#machineNozzle").selectOption("0.6");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await expect(page.locator("#machineAdvance")).toHaveValue("0.06");
  await expect(page.locator("#printerChipLabel")).toHaveText("Lime 220 · PETG · 0.6 mm");

  await page.keyboard.press("Control+z");
  await expect(page.locator("#machineNozzle")).toHaveValue("0.4");
  await expect(page.locator("#machineAdvance")).toHaveValue("0.05");
  await page.keyboard.press("Control+z");
  await expect(page.locator("#machineFilament")).toHaveValue("lime-pla");
  await expect(page.locator("#machineAdvance")).toHaveValue("0");
  await expect(page.locator("#machineTemps")).toHaveText("Nozzle 200 °C · bed 60 °C");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#machineFilament").selectOption("lime-petg");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await expect(page.locator("#machineStart")).toHaveValue("");
  await expect(page.locator("#machineEnd")).toHaveValue("");
  await expect(page.locator("label", { has: page.locator("#machineStart") })).toHaveAttribute("data-tip", /inserted into Export and Send/);
  const download = page.waitForEvent("download");
  await page.locator("#machineExport").click();
  expect((await download).suggestedFilename()).toBe("Lime_220__PETG.limemachine.json");

  await page.locator("#machineFile").setInputFiles({
    name: "bad.limemachine.json",
    mimeType: "application/json",
    buffer: Buffer.from("{"),
  });
  const toast = page.locator("#toasts").getByRole("alert").filter({ hasText: "This file is not a Lime Slice machine profile." });
  await expect(toast).toBeVisible();
  const picker = page.waitForEvent("filechooser");
  await toast.getByRole("button", { name: "Retry" }).click();
  expect(await picker).toBeTruthy();

  const file = {
    version: 1,
    printer: {
      name: "Shop",
      bedX: 250,
      bedY: 210,
      bedZ: 200,
      maxVolumetricMm3S: 11,
      maxAccel: 3000,
      startGcode: "; shop",
      endGcode: "; end",
    },
    filament: {
      name: "Shop PLA",
      material: "PLA",
      diameterMm: 1.75,
      densityGCm3: 1.24,
      costPerKg: 18,
      nozzleTemp: 210,
      bedTemp: 55,
      pressureAdvance: { "0.4": 0.02 },
      linearAdvance: { "0.4": 0 },
    },
    nozzleMm: 0.4,
  };
  await page.locator("#machineFile").setInputFiles({
    name: "shop.limemachine.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(page.locator("#machinePrinter option", { hasText: "Shop" })).toHaveCount(1);
  await expect(page.locator("#bedx")).toHaveValue("250");
  await expect(page.locator("#machineAdvance")).toHaveValue("0.02");
  await expect(page.locator("#machineTemps")).toHaveText("Nozzle 210 °C · bed 55 °C");
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await expect(page.locator("#machineHost")).toHaveValue("");
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });

  await page.locator("#machinePrinter").selectOption("lime-220");

  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machineDelete").click();
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: "Built-in profiles stay in the catalog." })).toBeVisible();
  await page.locator("#machineDuplicate").click();
  await expect(page.locator("#machinePrinter option", { hasText: "Lime 220 copy" })).toHaveCount(1);
});

test("one advance control follows the printer's firmware, and only that advance is sent", async ({ page }) => {
  await quiet(page);
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/slice", async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: cube });
  });
  await page.goto("/");
  await autoSliceOff(page);
  await expect(page.locator("#secondFilament")).toHaveCount(0);
  await expect(page.locator("#pa")).toHaveCount(0);
  await expect(page.locator("#la")).toHaveCount(0);
  await expect(page.locator("#pafw")).toHaveCount(0);
  await expect(page.locator("#machineFirmware")).toHaveValue("klipper");
  await expect(page.locator("label:has(#machineAdvance)")).toContainText("Pressure advance");
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machineFilament").selectOption("lime-petg");
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#slice")).toBeEnabled();
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].printer).toMatchObject({ pressureAdvance: 0.05 });
  expect(bodies[0].printer).not.toHaveProperty("linearAdvance");

  await page.locator("#machineFirmware").selectOption("marlin");
  await expect(page.locator("label:has(#machineAdvance)")).toContainText("Linear advance K");
  await expect(page.locator("#machineAdvance")).toHaveValue("0");
  await page.locator("#machineAdvance").fill("0.8");
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].printer).toMatchObject({ linearAdvance: 0.8 });
  expect(bodies[1].printer).not.toHaveProperty("pressureAdvance");

  // The firmware is the printer's: it stays after a reload, and the value typed under it is kept.
  await page.reload();
  await expect(page.locator("#machineFirmware")).toHaveValue("marlin");
  await expect(page.locator("#machineAdvance")).toHaveValue("0.8");
});

test.describe("compact machine library", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: true,
  });

  test("the prepare canvas stays in front at the peek", async ({ page }) => {
    await quiet(page);
    await page.goto("/?layout=compact");
    await expect(page.locator("html")).toHaveClass(/layout-compact/);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
    const prepare = await share(page, "#prepare");
    expect(prepare, `prepare viewport share ${prepare}`).toBeGreaterThanOrEqual(0.7);
    await page.locator("#compactTabs [data-tab=device]").click();
    await expect(page.locator("#compactDevice #machinePrinter")).toBeVisible();
    await expect(page.locator("#compactDevice #machineFilament")).toBeVisible();
    await page.locator("#compactTabs [data-tab=settings]").click();
    await expect(page.locator("#machineAdvance")).toBeVisible();
    await page.locator("#compactTabs [data-tab=prepare]").click();
    await expect(page.locator("#compactSheet")).toHaveAttribute("data-detent", "peek");
    await settled(page);
    const peeked = await share(page, "#prepare");
    expect(peeked, `peek viewport share ${peeked}`).toBeGreaterThanOrEqual(0.7);
  });
});

test("New printer… makes a printer from the chip, selects it, and opens Edit printer", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#printerChip > summary").click();
  await expect(page.locator("#newPrinterName")).toBeHidden();
  await page.locator("#newPrinter").click();
  await page.locator("#newPrinterName").fill("Elegoo Centauri");
  await page.locator("#newPrinterCreate").click();
  await expect(page.locator("#printerChipLabel")).toContainText("Elegoo Centauri");
  await expect(page.locator("#printerChip")).toHaveJSProperty("open", false);
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: 'Created the printer "Elegoo Centauri" and selected it.' })).toBeVisible();
  await expect(page.locator('#left .group[data-group="printer"]')).toHaveJSProperty("open", true);
  await expect(page.locator("#machineCaption")).toContainText("Elegoo Centauri");
  await expect(page.locator("#machinePrinter option[value='lime-220']")).toHaveCount(1);
  await expect(page.locator("#machinePrinter")).not.toHaveValue("lime-220");
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machineDelete").click();
  await expect(page.locator("#machinePrinter option", { hasText: "Elegoo Centauri" })).toHaveCount(0);
});

test("New printer… from a belt printer starts from a flat-bed one and says so", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#printerChip > summary").click();
  await page.locator("#machinePrinter").selectOption("generic-belt-45");
  await page.locator("#newPrinter").click();
  await page.locator("#newPrinterName").fill("Flat one");
  await page.locator("#newPrinterName").press("Enter");
  await expect(page.locator("#printerChipLabel")).toContainText("Flat one");
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: 'started from the flat-bed "Lime 220"' })).toBeVisible();
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: "Set its bed size, firmware and G-code in Edit printer." })).toBeVisible();
});

test("an empty name for a new printer is refused with a note", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#printerChip > summary").click();
  await page.locator("#newPrinter").click();
  await page.locator("#newPrinterCreate").click();
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: "Name the printer first." })).toBeVisible();
  await expect(page.locator("#printerChipLabel")).toContainText("Lime 220");
});

test("printer Duplicate uses the typed name, and without one makes a copy", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machineName").fill("Elegoo Centauri");
  await page.locator("#machineDuplicate").click();
  await expect(page.locator("#machinePrinter option", { hasText: "Elegoo Centauri" })).toHaveCount(1);
  await expect(page.locator("#machinePrinter option", { hasText: "Lime 220 copy" })).toHaveCount(0);
  await expect(page.locator("#toasts").getByRole("status").filter({ hasText: 'Copied the printer as "Elegoo Centauri" and selected it.' })).toBeVisible();
  await page.locator("#machineMore").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machineName").fill("");
  await page.locator("#machineDuplicate").click();
  await expect(page.locator("#machinePrinter option", { hasText: "Elegoo Centauri copy" })).toHaveCount(1);
});

test("the profile menu and the printer menu are labelled apart", async ({ page }) => {
  await quiet(page);
  await page.goto("/");
  await expect(page.locator("#profileSave")).toHaveText("Save");
  await expect(page.locator("#profileSave")).toHaveAttribute("aria-label", "Save settings profile");
  await expect(page.locator("#profileMore > summary")).toHaveText("Profile…");
  await expect(page.locator("#profileMore > summary")).toHaveAttribute("aria-label", "Settings profile actions");
  await expect(page.locator("#machineSave")).toHaveText("Save printer");
  await expect(page.locator("#machineMore > summary")).toHaveText("Printer…");
  await expect(page.locator("#machineMore > summary")).toHaveAttribute("aria-label", "Printer actions");
  await expect(page.locator("#machineCaption")).toContainText("Printer: Lime 220");
});
