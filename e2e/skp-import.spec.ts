import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";

/**
 * SketchUp files in the window (docs/plan-skp-import.md, milestone 2; section 9's e2e). The engine is mocked as
 * step-solids.spec.ts mocks it: `/api/skp/start`, `poll` and `cancel` answer as `lime_slice_core::skp_job_*` does, each
 * part a box's binary STL where the file places it. The Rust tests read the real files.
 */

const shots = process.env.SKP_SHOTS ?? "";
const FIXTURES = path.resolve("crates/lime-slice-core/tests/fixtures/skp");

/** Binary STL of a box from `min` to `max`, outward, or one flat face when `max[2] === min[2]`. */
function boxStl([x0, y0, z0]: number[], [x1, y1, z1]: number[]): Buffer {
  const q = (a: number[], b: number[], c: number[], d: number[]) => [[a, b, c], [a, c, d]];
  const flat = z1 === z0;
  const tris = flat
    ? q([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0])
    : [
      ...q([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]),
      ...q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
      ...q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]),
      ...q([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]),
      ...q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]),
      ...q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
    ];
  const out = Buffer.alloc(84 + tris.length * 50);
  out.writeUInt32LE(tris.length, 80);
  tris.forEach((tri, i) => tri.forEach((p, k) => p.forEach((v, a) => out.writeFloatLE(v, 84 + i * 50 + 12 + k * 12 + a * 4))));
  return out;
}

interface MockPart {
  name: string;
  min: number[];
  max: number[];
  openEdges?: number;
  turnedFaces?: number;
}

function reply(parts: MockPart[], extra: Record<string, unknown> = {}) {
  return {
    sketchup: "{21.0.339}",
    partsInFile: parts.length,
    joined: false,
    placedTriangles: 70,
    turnedFaces: parts.reduce((sum, part) => sum + (part.turnedFaces ?? 0), 0),
    leftOut: { hidden: 1, hiddenTags: 1, looseLines: 1, backSides: 72, images: 0, textures: 0 },
    materials: ["Blue", "Red"],
    unreadRootEntities: 0,
    ...extra,
    parts: parts.map((part) => {
      const stl = boxStl(part.min, part.max);
      return {
        name: part.name,
        triangles: stl.readUInt32LE(80),
        openEdges: part.openEdges ?? 0,
        turnedFaces: part.turnedFaces ?? 0,
        unturnablePieces: 0,
        enclosesNothing: part.max[2] === part.min[2],
        stlB64: stl.toString("base64"),
      };
    }),
  };
}

/** The parts file of section 9, as the engine reads it: six parts, the open box open, the reversed box turned. */
const PARTS = reply([
  { name: "Red box", min: [0, 40, 0], max: [20, 60, 20] },
  { name: "Open box", min: [40, 40, 0], max: [60, 60, 20], openEdges: 4 },
  { name: "Reversed box", min: [80, 40, 0], max: [100, 60, 20], turnedFaces: 1 },
  { name: "Cube plain", min: [0, 0, 0], max: [20, 20, 20] },
  { name: "Cube blue", min: [40, 0, 0], max: [60, 20, 20] },
  { name: "Cube mirrored", min: [160, 0, 0], max: [180, 20, 20] },
]);
const PARTS_NOTE = "parts_vff.skp: 6 parts from SketchUp 2021, 72 triangles. 1 of 6 parts has open edges: Open box (4). Close holes is in each part's panel. 1 face of Reversed box faced inward and was turned. 1 hidden item, 1 item on a hidden tag and 1 loose line were left out.";

/** The doll's-house chair and table, with the flat rug. */
const CHAIR_AND_TABLE = reply([
  { name: "Chair", min: [27, 65, 0], max: [63, 101, 82] },
  { name: "Rug", min: [-20, -15, 0], max: [110, 105, 0] },
  { name: "Table", min: [0, 0, 0], max: [90, 60, 66] },
], { sketchup: "{17.0.1}", leftOut: { hidden: 0, hiddenTags: 0, looseLines: 0, backSides: 0, images: 0, textures: 0 } });

type Steps = Array<Record<string, unknown>>;

/**
 * Answers the SketchUp routes: `polls` is what each poll gets in turn (the last one repeats). `hold` keeps every poll
 * running until released. Returns what the page asked.
 */
async function mockSkp(page: Page, polls: Steps) {
  const asked = { starts: [] as { filename: string }[], polls: 0, cancels: [] as number[], hold: false };
  await page.route("**/api/skp/start", (route) => {
    asked.starts.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 7 } });
  });
  await page.route("**/api/skp/poll", (route) => {
    const at = Math.min(asked.polls, polls.length - 1);
    asked.polls += 1;
    return route.fulfill({ json: asked.hold ? polls[0] : polls[at] });
  });
  await page.route("**/api/skp/cancel", (route) => {
    asked.cancels.push((route.request().postDataJSON() as { id: number }).id);
    return route.fulfill({ json: { ok: true } });
  });
  return asked;
}

const reading = { state: "running", progress: { step: "reading", stage: "tlv_walk", current: 3, total: 9 } };
const building = (part: number, parts: number) => ({ state: "running", progress: { step: "building", part, parts } });

async function start(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("lime-slice-theme", "dark");
    localStorage.setItem("lime-slice-closed-groups", "[]");
  });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
}

async function withCube(page: Page) {
  await start(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
}

function skpFile(name: string) {
  return { name, mimeType: "application/octet-stream", buffer: fs.readFileSync(path.join(FIXTURES, name)) };
}

const rows = (page: Page) => page.locator("#objectList .obj-row");
const note = (page: Page, text: string) => page.locator("#toasts .toast").filter({ hasText: text });

async function shot(page: Page, name: string) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, name) });
}

test("Add to plate brings in each part by name with one note, and one Ctrl+Z takes them all out", async ({ page }) => {
  const asked = await mockSkp(page, [reading, building(2, 6), { state: "done", import: PARTS }]);
  await withCube(page);
  await page.locator("#plateAddFile").setInputFiles(skpFile("parts_vff.skp"));
  await expect(rows(page)).toHaveCount(7);
  for (const name of ["Red box", "Open box", "Reversed box", "Cube plain", "Cube blue", "Cube mirrored"]) {
    await expect(page.locator("#objectList").getByText(name, { exact: true })).toBeVisible();
  }
  expect(asked.starts.map((body) => body.filename)).toEqual(["parts_vff.skp"]);
  const said = note(page, "parts_vff.skp: 6 parts");
  await expect(said).toHaveText(PARTS_NOTE);
  await expect(said, "something is open, so it warns").toHaveClass(/toast-warn/);
  await expect(page.locator("#toasts [data-progress]"), "the progress line is gone").toHaveCount(0);
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");
  await shot(page, "added.png");
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(rows(page)).toHaveCount(7);
});

test("the toast shows each step, and Cancel stops the read and leaves the plate", async ({ page }) => {
  // The last answer repeats: the read never ends by itself.
  const asked = await mockSkp(page, [reading, building(3, 6)]);
  await withCube(page);
  asked.hold = true;
  await page.locator("#plateAddFile").setInputFiles(skpFile("parts_vff.skp"));
  const progress = page.locator("#toasts [data-progress]");
  await expect(progress).toContainText("Reading parts_vff.skp…");
  await shot(page, "reading.png");
  asked.hold = false;
  await expect(progress).toContainText("Building part 3 of 6…");
  await progress.getByRole("button", { name: "Cancel" }).click();
  await expect(progress).toHaveCount(0);
  await expect.poll(() => asked.cancels).toEqual([7]);
  const polled = asked.polls;
  await page.waitForTimeout(400);
  expect(asked.polls, "no poll after Cancel").toBe(polled);
  await expect(rows(page)).toHaveCount(1);
  await expect(note(page, "parts_vff.skp: 6 parts")).toHaveCount(0);
});

test("Open puts the parts in Prepare, named, a flat one set to Don't print", async ({ page }) => {
  await mockSkp(page, [reading, building(1, 3), { state: "done", import: CHAIR_AND_TABLE }]);
  await start(page);
  await page.locator("#file").setInputFiles(skpFile("chair_and_table.skp"));
  await expect(rows(page)).toHaveCount(3);
  await expect(page.locator("#projectTitle")).toHaveText("chair_and_table.skp");
  await expect(note(page, "chair_and_table.skp")).toHaveText(
    "chair_and_table.skp: 3 parts from SketchUp 2017, 26 triangles. Rug encloses nothing, so it is set to Don't print.",
  );
  const ids = await page.locator("#objectList [data-plate-id]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.plateId!));
  expect(ids[0], "Open's first part is the primary one").toBe("part");
  const names = await page.locator("#objectList [data-plate-id]").allInnerTexts();
  expect(names.map((text) => text.split("\n")[0]!.trim())).toEqual(["Chair", "Rug", "Table"]);
  await expect(page.locator(`#objectList [data-dont-print='${ids[1]}']`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(`#objectList [data-dont-print='${ids[0]}']`)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#tabPrepare")).toHaveAttribute("aria-selected", "true");
  // One part per object, laid out apart in Prepare; Ctrl+Z after an Open has nothing to take back.
  await page.keyboard.press("Control+z");
  await expect(rows(page)).toHaveCount(3);
});

test("a refused file changes nothing and offers Retry", async ({ page }) => {
  const message = "house.skp places 8,388,608 triangles; 5,368,707 is the most. Hide tags in SketchUp, or export the parts you want to print.";
  await mockSkp(page, [reading, { state: "error", code: "too-many-triangles", error: message }]);
  await withCube(page);
  await page.locator("#plateAddFile").setInputFiles({ ...skpFile("parts_vff.skp"), name: "house.skp" });
  const refused = page.locator("#toasts .toast-error").filter({ hasText: message });
  await expect(refused).toBeVisible();
  await expect(refused.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(rows(page)).toHaveCount(1);
  await page.locator("#file").setInputFiles({ ...skpFile("parts_vff.skp"), name: "house.skp" });
  await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
  await expect(page.locator("#toasts .toast-error").filter({ hasText: message })).toHaveCount(2);
  await expect(page.locator("[data-plate-id='part']"), "Open's refusal keeps the plate too").toBeVisible();
  await expect(rows(page)).toHaveCount(1);
});

test("the pickers take .skp, and the palette finds Open and Add to plate by sketchup", async ({ page }) => {
  await start(page);
  await expect(page.locator("#file")).toHaveAttribute("accept", /\.skp\b/);
  await expect(page.locator("#plateAddFile")).toHaveAttribute("accept", /\.skp\b/);
  await page.keyboard.press("Control+K");
  await page.locator("#paletteInput").fill("sketchup");
  await expect(page.locator('#paletteList [data-id="open"]')).toBeVisible();
  await expect(page.locator('#paletteList [data-id="add-to-plate"]')).toBeVisible();
});
