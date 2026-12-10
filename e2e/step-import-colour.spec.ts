import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * --- docs/plan-kicad-parts.md section 16, item 7 (built in section 19). The window's Add to plate gives a STEP file's
 * part its colour as mcp `mesh_import` does: its only colour, read from the text with no kernel call, or, with several,
 * the colour on the most volume from the kernel's `stepSolids`. Opening the file's solids as pieces gives each its own.
 * The engine is mocked: the mesh, and `stepSolids` with each solid's colour and volume.
 */

function box(x0: number, x1: number): number[] {
  const f = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const p = (x: number, y: number, z: number) => [x, y, z];
  return [
    ...f(p(x0, 0, 0), p(x1, 0, 0), p(x1, 20, 0), p(x0, 20, 0)),
    ...f(p(x0, 0, 20), p(x0, 20, 20), p(x1, 20, 20), p(x1, 0, 20)),
    ...f(p(x0, 0, 0), p(x0, 0, 20), p(x1, 0, 20), p(x1, 0, 0)),
    ...f(p(x1, 20, 0), p(x1, 20, 20), p(x0, 20, 20), p(x0, 20, 0)),
    ...f(p(x0, 0, 0), p(x0, 20, 0), p(x0, 20, 20), p(x0, 0, 20)),
    ...f(p(x1, 0, 0), p(x1, 0, 20), p(x1, 20, 20), p(x1, 20, 0)),
  ];
}
const SLABS = [box(0, 20), box(20, 40)];

/** A STEP text with `solids` solids, styled in `colours` (0..1 sRGB), each STYLED_ITEM on its solid. */
function stepText(colours: [number, number, number][]): Buffer {
  const rows: string[] = [];
  colours.forEach((rgb, i) => {
    rows.push(`#${10 + i}=MANIFOLD_SOLID_BREP('solid-${i}',#${100 + i});`);
    rows.push(`#${20 + i}=STYLED_ITEM('color',(#${30 + i}),#${10 + i});`);
    rows.push(`#${30 + i}=PRESENTATION_STYLE_ASSIGNMENT((#${40 + i}));`);
    rows.push(`#${40 + i}=COLOUR_RGB('',${rgb.join(",")});`);
  });
  return Buffer.from(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${rows.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`);
}

async function mockEngine(page: Page, solids: { colour: string; volumeMm3: number }[]) {
  const asked: string[] = [];
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not found" }) }));
  await page.route("**/api/mesh", async (route) => {
    const body = route.request().postDataJSON() as { dataB64: string };
    const piece = /'piece-(\d)'/.exec(Buffer.from(body.dataB64, "base64").toString("latin1"));
    await route.fulfill({ json: { positions: piece ? SLABS[Number(piece[1])]! : SLABS.flat(), seatMm: 0 } });
  });
  await page.route("**/api/model/tree", async (route) => {
    const body = route.request().postDataJSON() as { call: string; files?: boolean };
    if (body.call === "meshStep") return route.fulfill({ json: { error: "The mock meshes no STEP." } });
    asked.push(`${body.call}${body.files ? " files" : ""}`);
    if (body.call !== "stepSolids") return route.fulfill({ json: { error: `unexpected ${body.call}` } });
    const rows = solids.map((row, i) => ({ name: `part-${i + 1}`, ...row, ...(body.files ? { bytesBase64: Buffer.from(`ISO-10303-21;\nDATA;\n#10=MANIFOLD_SOLID_BREP('piece-${i}',#11);\nENDSEC;\nEND-ISO-10303-21;\n`).toString("base64") } : {}) }));
    await route.fulfill({ json: { solids: rows } });
  });
  return asked;
}

async function open(page: Page, name: string, bytes: Buffer) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name, mimeType: "model/step", buffer: bytes });
  await expect(page.locator("[data-plate-id]").first()).toBeVisible();
}

/** The plate's colours, as a project save writes them. */
async function savedColours(page: Page): Promise<(string | null)[]> {
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse((await readFile((await download.path())!)).toString("utf8")) as { objects: { color?: string }[] };
  return doc.objects.map((obj) => obj.color ?? null);
}

test("a STEP file with one colour gives the part that colour, with no kernel call", async ({ page }) => {
  const asked = await mockEngine(page, []);
  await open(page, "cap.step", stepText([[0.1, 0.2, 0.3]]));
  expect(await savedColours(page)).toEqual(["#1a334d"]);
  expect(asked, "one colour is read from the text").toEqual([]);
});

test("a STEP file of two colours gives the colour on the most volume; its pieces take each their own", async ({ page }) => {
  const asked = await mockEngine(page, [{ colour: "#202020", volumeMm3: 2000 }, { colour: "#c0c0c0", volumeMm3: 8000 }]);
  await open(page, "switch.step", stepText([[0.125, 0.125, 0.125], [0.75, 0.75, 0.75]]));
  expect(await savedColours(page)).toEqual(["#c0c0c0"]);
  expect(asked).toEqual(["stepSolids"]);
  // The file's offer: open as pieces, each with its solid's colour.
  const offer = page.locator("#toasts").getByRole("status").filter({ hasText: "This STEP file holds 2 solids." });
  await offer.getByRole("button", { name: "Open as 2 pieces" }).click();
  await expect(page.locator("[data-plate-id]")).toHaveCount(2);
  expect(await savedColours(page)).toEqual(["#202020", "#c0c0c0"]);
});
