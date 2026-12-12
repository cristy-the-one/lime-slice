import { expect, test, type Page } from "@playwright/test";
import { acceptSheets } from "./ask-sheet";
import fs from "node:fs";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type Body, type TreeMock } from "./model-tree-mock";
import { plateClick } from "./plate-rows";
import { unpackLime } from "./lime-file";
import { encodeSolid } from "../src/model-reply";
import { closeCracks } from "../src/mesh-check";

type V = [number, number, number];

/** A box the modeler reports as a solid, in its own CAD frame, from `z0` up. */
function boxSolid(size: V, z0 = 0) {
  const [sx, sy, sz] = size;
  const c = (x: number, y: number, z: number): V => [x * sx, y * sy, z0 + z * sz];
  const quads: V[][] = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  const positions: number[] = [];
  const triangles: number[] = [];
  quads.forEach((q, face) => {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const i of tri) positions.push(...q[i]!);
      triangles.push(face);
    }
  });
  return { volumeMm3: sx * sy * sz, positions, triangles, faces: quads.map((_, face) => ({ id: face, areaMm2: 0 })), edges: [] };
}

const SOLID = boxSolid([20, 20, 10]);
const CUT = boxSolid([20, 20, 5]);

interface Calls {
  tree: TreeMock;
  opens: Body[];
  probes: number;
  /** Each check's op, in the order the engine got them. */
  asked: Body[];
  release: (() => void) | null;
  holdProbes: boolean;
}

/** The modeler, mocked. Each export writes different STEP bytes, so a test can tell which one landed. */
async function modeler(page: Page, exportMs = 0): Promise<Calls> {
  const calls: Calls = { tree: null as unknown as TreeMock, opens: [], probes: 0, asked: [], release: null, holdProbes: false };
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  calls.tree = await mockModelTree(page, {
    open(request) {
      calls.opens.push(request);
      return SOLID;
    },
    apply(request) {
      const op = request.op as { kind: string; origin: number[] };
      if (op.kind !== "split") return CUT;
      const z = op.origin[2]!;
      return { kept: boxSolid([20, 20, z]), other: boxSolid([20, 20, 10 - z], z) };
    },
    exportMs,
    async probe(request) {
      calls.probes += 1;
      calls.asked.push(request.op as Body);
      if (calls.holdProbes) await new Promise<void>((resolve) => (calls.release = resolve));
      return { ok: true };
    },
  });
  return calls;
}

async function openModel(page: Page) {
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 4000 mm³");
}

test("Apply asks no second check, undo and redo ask the engine nothing, and a typed number asks once", async ({ page }) => {
  const calls = await modeler(page);
  await openModel(page);
  const apply = page.locator("#modelApply");
  const readout = page.locator("#modelReadout");

  calls.holdProbes = true;
  await page.locator("#modelToolBoolean").click();
  await expect.poll(() => calls.release !== null).toBe(true);
  await expect(apply).toBeDisabled();
  await expect(page.locator("#modelNote")).toContainText("Checking");
  // The note stops saying "Checking" when the answer lands. Watched in the page, Apply must already be on by then:
  // not on a later timer or frame. A wall-clock budget here measured the CI runner's load and failed on slow runs.
  await page.evaluate(() => {
    const note = document.querySelector("#modelNote")!;
    const button = document.querySelector<HTMLButtonElement>("#modelApply")!;
    (window as unknown as { applyOnLanding: Promise<boolean> }).applyOnLanding = new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        if (note.textContent?.includes("Checking")) return;
        watch.disconnect();
        resolve(!button.disabled);
      });
      watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    });
  });
  calls.holdProbes = false;
  calls.release?.();
  expect(await page.evaluate(() => (window as unknown as { applyOnLanding: Promise<boolean> }).applyOnLanding), "Apply is on as soon as the answer lands").toBe(true);
  await expect(apply).toBeEnabled();
  expect(calls.probes).toBe(1);

  await apply.click();
  await expect(readout).toContainText("Volume 2000 mm³");
  await expect(page.locator("#modelPanel"), "Apply ends the tool").toBeHidden();
  // Kept: proves an absence (no check after Apply); outlasts the typing pause so a wrong check would be sent.
  await page.waitForTimeout(700);
  expect(calls.probes, "Apply asks nothing afterwards").toBe(1);
  await page.locator("#modelToolBoolean").click();
  await expect(apply, "opened again on the numbers just applied, which cannot change the cut solid").toBeDisabled();
  await expect(page.locator("#modelNote")).not.toContainText("Checking");

  await page.locator("#modelUndo").click();
  await expect(readout).toContainText("Volume 4000 mm³");
  await expect(apply, "undo returns to a shape these numbers were checked on").toBeEnabled();
  await page.locator("#modelRedo").click();
  await expect(readout).toContainText("Volume 2000 mm³");
  await expect(apply).toBeDisabled();
  // Kept: proves an absence (undo and redo ask no check); outlasts the typing pause so a wrong check would be sent.
  await page.waitForTimeout(700);
  expect(calls.probes, "undo and redo ask nothing").toBe(1);
  expect(calls.tree.of("goto"), "both steps were just shown, so the client draws them itself").toHaveLength(0);

  await page.locator("#modelDx").selectText();
  await page.keyboard.type("12.5", { delay: 120 });
  await expect(apply).toBeEnabled();
  // Kept: proves an absence (no check per keystroke, one in all); outlasts the typing pause the test proves.
  await page.waitForTimeout(700);
  expect(calls.probes, "typing 12.5 asks once").toBe(2);
});

test("numbers settled while a check runs ask only for the newest once it answers, and a settled number asks at once", async ({ page }) => {
  const calls = await modeler(page);
  await openModel(page);
  const apply = page.locator("#modelApply");
  calls.holdProbes = true;
  await page.locator("#modelToolBoolean").click();
  await expect.poll(() => calls.release !== null).toBe(true);
  for (const [field, value] of [["#modelDx", "11"], ["#modelDy", "12"], ["#modelDz", "13"]] as const) {
    await page.locator(field).fill(value);
    await page.locator(field).press("Tab");
  }
  // Kept: proves an absence (nothing sent while a check runs); outlasts the typing pause so a wrong check would be sent.
  await page.waitForTimeout(700);
  expect(calls.probes, "nothing more is sent while the engine still runs a check").toBe(1);
  calls.holdProbes = false;
  calls.release?.();
  await expect.poll(() => calls.probes).toBe(2);
  expect((calls.asked[1] as { size: number[] }).size, "the one sent then is the newest").toEqual([11, 12, 13]);
  await expect(apply).toBeEnabled();
  // Kept: proves an absence (the numbers in between are never asked); gives a wrong check time to be sent.
  await page.waitForTimeout(700);
  expect(calls.probes, "the numbers in between are never asked").toBe(2);

  // Tab settles a number: the check goes then, not after the pause kept for typing, which a held clock would hold back.
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.locator("#modelDx").fill("14");
  await page.locator("#modelDx").press("Tab");
  await expect.poll(() => calls.probes).toBe(3);
  expect((calls.asked[2] as { size: number[] }).size).toEqual([14, 12, 13]);
});

test("Apply writes no STEP; leaving Model writes the edited solid once, and save and reopen keep it", async ({ page }) => {
  const calls = await modeler(page);
  await openModel(page);
  await page.locator("#modelToolBoolean").click();
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 2000 mm³");
  await page.locator("#modelToolBoolean").click();
  await page.locator("#modelDz").fill("4");
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelApply")).toBeDisabled();
  expect(calls.tree.of("export"), "no STEP per Apply").toHaveLength(0);

  await page.locator("#tabPrepare").click();
  await expect.poll(() => calls.tree.of("export").length, { message: "leaving Model writes the solid" }).toBe(1);
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const saved = fs.readFileSync((await download.path())!);
  const written = Buffer.from("LIMEBREP 1 mock 0 *\nEDITED-1").toString("base64");
  expect(unpackLime(saved).toString("utf8"), "the project keeps the edited solid").toContain(written);
  expect(calls.tree.of("export"), "a save after leaving writes nothing new").toHaveLength(1);

  // One part is already listed, and the readout still says Volume, so neither marks the
  // file landing or the solid it opens. The row is replaced when the file is applied.
  await page.locator("#objectList .obj").evaluate((el) => el.setAttribute("data-seen", "before"));
  await acceptSheets(page);
  await page.locator("#projectFile").setInputFiles({ name: "edited.lime", mimeType: "application/json", buffer: saved });
  await expect(page.locator("#objectList .obj[data-seen=before]")).toHaveCount(0);
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
  const opens = calls.opens.length;
  await page.locator("#tabModel").click();
  await expect.poll(() => calls.opens.length).toBe(opens + 1);
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  const reopened = calls.opens.at(-1)!;
  expect(reopened.filename).toMatch(/\.step$/);
  expect((reopened.seed as Body | undefined)?.dataB64, "Model reopens the edited solid, not the file's").toBe(written);
});

test("a save while the STEP from leaving Model is on its way waits for it instead of exporting again", async ({ page }) => {
  const calls = await modeler(page, 600);
  await openModel(page);
  await page.locator("#modelToolBoolean").click();
  await expect(page.locator("#modelApply")).toBeEnabled();
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 2000 mm³");

  await page.locator("#tabPrepare").click();
  await expect.poll(() => calls.tree.of("export").length).toBe(1);
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const saved = unpackLime(fs.readFileSync((await download.path())!)).toString("utf8");
  expect(saved, "the save carries the solid leaving Model wrote").toContain(Buffer.from("LIMEBREP 1 mock 0 *\nEDITED-1").toString("base64"));
  expect(calls.tree.of("export"), "one export for one solid").toHaveLength(1);
});

test("the piece a split adds opens as a solid of its own and splits again", async ({ page }) => {
  const calls = await modeler(page);
  await openModel(page);
  await page.locator("#modelToolSplit").click();
  await page.locator("#modelPlane").fill("4");
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await expect(page.locator("#modelReadout")).toContainText("Split. Volume 1600 mm³");

  await plateClick(page, "select", 1);
  await expect(page.locator("#modelReadout")).toContainText("Volume 2400 mm³");
  await expect(page.locator("#modelEmpty"), "the piece is no mesh").toBeHidden();
  expect(calls.opens, "the piece is a tree of its own already, with no STEP read").toHaveLength(1);

  await expect(page.locator("#modelPanel"), "Apply ended Split").toBeHidden();
  await page.locator("#modelToolSplit").click();
  await page.locator("#modelPlane").fill("7");
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  const splits = calls.tree.of("apply");
  expect(splits.map((request) => request.key)).toEqual([splits[0]!.key, splits[0]!.otherKey]);
});

/**
 * A box as a kernel can mesh it: the top is two quads, so its long borders have a corner in the middle that the side
 * faces' triangles run past. The plate mesh has cracks there until those triangles are split.
 */
function crackedBox(size: V) {
  const box = boxSolid(size);
  const [sx, sy, sz] = size;
  const top: V[][] = [
    [[0, 0, sz], [sx / 2, 0, sz], [sx / 2, sy, sz], [0, sy, sz]],
    [[sx / 2, 0, sz], [sx, 0, sz], [sx, sy, sz], [sx / 2, sy, sz]],
  ];
  // The whole top (face 1, triangles 2 and 3) makes way for the two halves.
  const positions = [...box.positions.slice(0, 18), ...box.positions.slice(36)];
  const triangles = [...box.triangles.slice(0, 2), ...box.triangles.slice(4)];
  for (const q of top) {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const i of tri) positions.push(...q[i]!);
      triangles.push(1);
    }
  }
  return { ...box, positions, triangles };
}

test("the plate gets the same mesh whether its cracks were closed ahead of leaving Model or on the way out", async ({ page }) => {
  const cut = crackedBox([20, 20, 5]);
  const closed = closeCracks(cut.positions);
  expect(closed.length, "the mock's mesh has cracks to close").toBeGreaterThan(cut.positions.length);
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  await mockModelTree(page, { open: () => SOLID, apply: () => cut, probe: () => ({ ok: true }) });
  const canvas = page.locator("#model");

  /** Apply a cut, leave Model, save: the bytes of the plate's mesh in the file. */
  const committed = async (ahead: boolean): Promise<Buffer> => {
    await openModel(page);
    await page.locator("#modelToolBoolean").click();
    await expect(page.locator("#modelApply")).toBeEnabled();
    await page.locator("#modelApply").click();
    await expect(page.locator("#modelReadout")).toContainText("Volume 2000 mm³");
    if (ahead) await expect(canvas, "the worker closed the shown solid's cracks").toHaveAttribute("data-mesh-ahead", "1");
    else {
      // Kept: proves an absence (no worker, so data-mesh-ahead never appears); gives a wrong mark time to be set.
      await page.waitForTimeout(900);
      expect(await canvas.getAttribute("data-mesh-ahead"), "no worker, so nothing was closed ahead").toBeNull();
    }
    await page.locator("#tabPrepare").click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
    const doc = JSON.parse(unpackLime(fs.readFileSync((await download.path())!)).toString("utf8")) as { objects: { mesh: { bytesBase64: string } }[] };
    return Buffer.from(doc.objects[0]!.mesh.bytesBase64, "base64");
  };

  const early = await committed(true);
  expect(early.readUInt32LE(80), "the mesh on the plate has its cracks closed").toBe(closed.length / 9);
  // The worker's script never loads: the commit closes the cracks itself, as it always did.
  await page.route("**/*close-cracks-worker*", (route) => route.abort());
  const late = await committed(false);
  expect(late.equals(early), "the same bytes either way").toBe(true);
});

test("the list of faces a test clicks by is written under a driver, and not in a person's browser", async ({ page }) => {
  await modeler(page);
  const canvas = page.locator("#model");
  /** The pointer over the middle of the solid: a face under it shows the grab cursor, so pushing a face is on. */
  const overSolid = async () => {
    await expect(canvas).toHaveAttribute("data-solid-screen", /\d/);
    const screen = (await canvas.getAttribute("data-solid-screen"))!.split(",").map(Number);
    const rect = (await canvas.boundingBox())!;
    await page.mouse.move(rect.x + screen[0]! + screen[2]! / 2 - 3, rect.y + screen[1]! + screen[3]! / 2);
    await page.mouse.move(rect.x + screen[0]! + screen[2]! / 2, rect.y + screen[1]! + screen[3]! / 2);
    await expect.poll(() => canvas.evaluate((el) => (el as HTMLElement).style.cursor)).toBe("grab");
  };

  await openModel(page);
  await overSolid();
  await expect.poll(async () => ((await canvas.getAttribute("data-faces")) ?? "").split(" ").filter(Boolean).length, "Playwright drives the page: each face is listed").toBe(6);

  // The same page as a person opens it. The list is a 50–300 kB string on every frame of an orbit of a big part.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
  await openModel(page);
  expect(await page.evaluate(() => navigator.webdriver)).toBe(false);
  await overSolid();
  // Kept: proves an absence (the face list is not written in a person's browser); gives a wrong write a frame or more.
  await page.waitForTimeout(300);
  expect(await canvas.getAttribute("data-faces"), "nothing reads the list, so it is not written").toBeNull();
});

/**
 * A slab whose top is `cols` × `rows` faces, each cut into `split` × `split` quads, as a big STEP part's
 * tessellation is: thousands of faces and over a hundred thousand triangles.
 */
function tiledSlab(cols: number, rows: number, split: number) {
  const positions: number[] = [];
  const triangles: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], face: number) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    triangles.push(face, face);
  };
  const cell = 1;
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < cols; i += 1) {
      const face = j * cols + i;
      const step = cell / split;
      for (let v = 0; v < split; v += 1) {
        for (let u = 0; u < split; u += 1) {
          const x = i * cell + u * step;
          const y = j * cell + v * step;
          quad([x, y, 5], [x + step, y, 5], [x + step, y + step, 5], [x, y + step, 5], face);
        }
      }
    }
  }
  const w = cols * cell;
  const h = rows * cell;
  const base = cols * rows;
  quad([0, 0, 0], [0, h, 0], [w, h, 0], [w, 0, 0], base);
  quad([0, 0, 0], [w, 0, 0], [w, 0, 5], [0, 0, 5], base + 1);
  quad([0, h, 0], [0, h, 5], [w, h, 5], [w, h, 0], base + 2);
  quad([0, 0, 0], [0, 0, 5], [0, h, 5], [0, h, 0], base + 3);
  quad([w, 0, 0], [w, h, 0], [w, h, 5], [w, 0, 5], base + 4);
  const faces = Array.from({ length: base + 5 }, (_, id) => ({ id, areaMm2: 1 }));
  return { volumeMm3: w * h * 5, positions, triangles, faces, edges: [] };
}

test("hovering and dragging a face of a part with thousands of faces keeps the view drawing @perf", async ({ page }) => {
  const slab = tiledSlab(60, 50, 6);
  expect(slab.faces.length).toBeGreaterThan(3000);
  expect(slab.triangles.length).toBeGreaterThan(200_000);
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  await mockModelTree(page, { open: () => slab, probe: () => ({ ok: true }) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume 15000 mm³");
  const canvas = page.locator("#model");
  await expect.poll(async () => ((await canvas.getAttribute("data-faces")) ?? "").split(" ").length).toBe(slab.faces.length);
  const screen = (await canvas.getAttribute("data-solid-screen"))!.split(",").map(Number);
  const rect = (await canvas.boundingBox())!;
  const cx = rect.x + screen[0]! + screen[2]! / 2;
  const cy = rect.y + screen[1]! + screen[3]! / 2;
  await page.evaluate(() => {
    const w = window as unknown as { frameGaps: number[] };
    w.frameGaps = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      w.frameGaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 20; i += 1) await page.mouse.move(cx - 40 + i * 4, cy + (i % 3));
  await page.mouse.down();
  for (let i = 0; i < 20; i += 1) await page.mouse.move(cx + 40, cy - 8 - i * 3);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  const gaps = await page.evaluate(() => (window as unknown as { frameGaps: number[] }).frameGaps.slice(3));
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)]!;
  // Each face's normal was read by walking every triangle, every frame: seconds a frame on this part. Headless
  // Chromium draws 200,000 triangles on the CPU: 50 to 130 ms a frame on a busy desktop, but 310 to 335 ms median
  // on a GitHub runner. The bound sits well above that and well below the multi-second frames of the old code.
  expect(median, `frame gaps ${gaps.map(Math.round).join(" ")}`).toBeLessThan(1000);
});

function medianOf(times: number[]): number {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

test.use({ launchOptions: { args: ["--js-flags=--expose-gc", "--enable-precise-memory-info"] } });

test("a two second knob drag on a 3,000 face part stays with the orbit @perf", async ({ page }) => {
  const slab = tiledSlab(60, 50, 1);
  expect(slab.faces.length).toBeGreaterThan(3000);
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  await mockModelTree(page, { open: () => slab, probe: () => ({ ok: true }) });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
  await page.locator("#tabModel").click();
  await expect(page.locator("#modelReadout")).toContainText("Volume");
  await page.locator("#modelToolBoolean").click();
  await expect(page.locator("#model")).toHaveAttribute("data-handles", /size-1:/);
  const canvas = page.locator("#model");
  const box = (await canvas.boundingBox())!;
  const handles = (await canvas.getAttribute("data-handles")) ?? "";
  const at = handles.split(" ").find((item) => item.startsWith("size-1:"))!.split(":")[1]!.split(",").map(Number);
  const x = box.x + at[0]!;
  const y = box.y + at[1]!;
  const renderer = await page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>("#model")?.getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    if (!gl || !ext) return "unknown";
    const name = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    return typeof name === "string" ? name : "unknown";
  });
  const software = /SwiftShader|llvmpipe|Software/i.test(renderer);
  const serialBefore = await canvas.getAttribute("data-ghost-serial");
  await page.evaluate(() => {
    const w = window as unknown as { frameGaps: number[] };
    w.frameGaps = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      w.frameGaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const takeGaps = () => page.evaluate(() => {
    const gaps = ((window as unknown as { frameGaps?: number[] }).frameGaps ?? []).slice(3);
    (window as unknown as { frameGaps: number[] }).frameGaps = [];
    return gaps;
  });
  // Orbit on empty canvas: the same frame loop, before the knob, on this machine.
  const emptyX = box.x + 24;
  const emptyY = box.y + 24;
  await page.mouse.move(emptyX, emptyY);
  await page.mouse.down();
  const orbitStarted = Date.now();
  let orbitStep = 0;
  while (Date.now() - orbitStarted < 2000) {
    orbitStep += 1;
    await page.mouse.move(emptyX + (orbitStep % 24), emptyY + (orbitStep % 16));
  }
  await page.mouse.up();
  const orbitTimes = await takeGaps();
  expect(orbitTimes.length).toBeGreaterThan(10);
  const orbitMedian = medianOf(orbitTimes);
  const heap = () => page.evaluate(async () => {
    // The renderer drops a disposed buffer on the next frame. Read the heap after that, then GC.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(0)));
    (window as unknown as { gc?: () => void }).gc?.();
    return (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
  });
  const before = await heap();
  await page.mouse.move(x, y);
  await page.mouse.down();
  const started = Date.now();
  let step = 0;
  // SwiftShader handles each move slowly, so a fixed 2 s can stop short of 50 values. Keep going until both.
  while (Date.now() - started < 2000 || step < 50) {
    step += 1;
    await page.mouse.move(x + (step % 12) - 6, y - (step % 5));
  }
  await page.mouse.up();
  const after = await heap();
  const dragTimes = await takeGaps();
  expect(dragTimes.length).toBeGreaterThan(10);
  const dragMedian = medianOf(dragTimes);
  const serialAfter = await canvas.getAttribute("data-ghost-serial");
    const detail = `${renderer}: orbit ${orbitMedian.toFixed(1)} ms from ${orbitTimes.length} frames, drag ${dragMedian.toFixed(1)} ms from ${dragTimes.length} frames`;
    console.log(`${detail}; heap ${((after - before) / (1024 * 1024)).toFixed(2)} MB; ghost serial ${serialBefore}`);
  // A software renderer (SwiftShader on CI) draws on the runner's CPU. With no change to the drag, four runs measured
  // 27, 36, 36, and 42 ms against a 16.7 ms orbit, so a tight bound there only measures the runner. It checks for a
  // stall instead: 100 ms is 10 frames a second, far above that noise and far below the multi-second frames of a real
  // regression. A GPU keeps the tight relative bound and 17 ms. Heap growth and the ghost serial below always run.
  if (software) {
    expect(dragMedian, detail).toBeLessThanOrEqual(100);
    test.info().annotations.push({ type: "skip-absolute", description: renderer });
  } else {
    expect(dragMedian, detail).toBeLessThanOrEqual(orbitMedian * 1.5 + 4);
    expect(dragMedian, detail).toBeLessThanOrEqual(17);
  }
  expect(before, "heap is readable after gc").toBeGreaterThan(0);
  expect(after - before, `heap growth ${detail}`).toBeLessThan(5 * 1024 * 1024);
  expect(serialBefore, "the ghost was built").toMatch(/^\d+$/);
  expect(serialAfter, "a size drag does not rebuild the ghost").toBe(serialBefore);
  expect(step, "the drag moved through many values").toBeGreaterThanOrEqual(50);
});

/** S6: an open sheet over a NURBS grid's corners, as the kernel answers a NURBS root. */
function sheetOver(poles: V[][]) {
  const a = poles[0]![0]!;
  const b = poles.at(-1)![0]!;
  const c = poles.at(-1)!.at(-1)!;
  const d = poles[0]!.at(-1)!;
  const edge = (id: number, p: V, q: V) => ({ id, lengthMm: Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), points: [...p, ...q] });
  return { volumeMm3: 0, positions: [...a, ...b, ...c, ...a, ...c, ...d], triangles: [0, 0], faces: [{ id: 0, areaMm2: 4900 }], edges: [edge(0, a, b), edge(1, b, c), edge(2, c, d), edge(3, d, a)], solid: false, nakedEdges: [0, 1, 2, 3] };
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))] ?? Number.POSITIVE_INFINITY;
}

/**
 * S6 acceptance (docs/plan-organic-surfaces.md): dragging poles on an 8×8 bicubic surface runs at 60 fps with live
 * Zebra, and commits in under 100 ms at the median. Frames are real: requestAnimationFrame to requestAnimationFrame in the page, with
 * the whole Model scene drawn (the box part beside the surface, Zebra shading on), while a scripted drag moves a pole
 * every frame. The commit is pointer-up to the app having taken the kernel's answer, against the mocked engine: it
 * proves the app's own share (request, decode, history, view), not OCCT's build time.
 */
test("@perf an 8×8 pole drag with Zebra on draws at 60 fps and commits fast", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  const tree = await mockModelTree(page, {
    open(request) {
      const feature = request.feature as { kind?: string; poles?: V[][] } | undefined;
      return feature?.kind === "nurbsSurface" ? sheetOver(feature.poles!) : SOLID;
    },
    apply: () => CUT,
  });
  await openModel(page);
  const view = page.locator("#modelLookOpen");
  if (!(await view.isVisible())) await page.getByRole("button", { name: "Inspect tools" }).click();
  await view.click();
  await page.locator("#modelShading [data-shading=zebra]").click();
  await expect(page.locator("#model")).toHaveAttribute("data-shading", "zebra");
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelFeatureMenu [data-tool=sculpt]").click();
  await page.locator("#modelNurbsNew").click();
  await expect(page.locator("#modelNurbsOverlay [data-nurbs-iu]")).toHaveCount(64);
  await page.locator('#modelNurbsOverlay [data-nurbs-iu="3"][data-nurbs-iv="3"]').click();
  const axis = page.locator("#modelNurbsOverlay [data-cv-axis=z]");
  await expect(axis).toBeVisible();
  const box = (await axis.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // The mock sheet only uses the four corners. Moving an interior pole leaves its
  // encoded reply unchanged. Serve it in-page so two Playwright route round trips
  // per release don't charge the browser for the test runner's scheduling delay.
  const initial = tree.of("open").map((r) => r.feature as { kind: string; poles: V[][] } | undefined)
    .find((f) => f?.kind === "nurbsSurface")!.poles;
  const sheet = sheetOver(initial);
  const reply = { id: 0, ...encodeSolid(sheet), fingerprint: { volumeMm3: 0, faces: 1, edges: 4 } };
  await page.evaluate(({ initial, reply }) => {
    const original = window.fetch;
    const corners = (p: V[][]) => JSON.stringify([p[0]![0], p[0]![7], p[7]![0], p[7]![7]]);
    let last = JSON.stringify(initial);
    const canvas = document.querySelector<HTMLCanvasElement>("#model")!;
    let opens = 0;
    window.fetch = async (url, init) => {
      if (String(url).endsWith("/api/model/tree") && typeof init?.body === "string") {
        const request = JSON.parse(init.body);
        if (request.call === "close") return Response.json({ ok: true });
        if (request.call === "open" && request.feature?.kind === "nurbsSurface") {
          const poles: V[][] = request.feature.poles;
          const next = JSON.stringify(poles);
          if (next !== last && corners(poles) === corners(initial)) canvas.dataset.editCount = String(++opens);
          last = next;
          return Response.json(reply);
        }
      }
      return original(url, init);
    };
  }, { initial, reply });
  // Record every frame from here on, and the preview updates among them.
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __recording: boolean; __updates: number };
    w.__frames = [];
    w.__recording = true;
    const canvas = document.querySelector<HTMLCanvasElement>("#model")!;
    const first = Number(canvas.dataset.nurbsSerial ?? 0);
    let last = 0;
    const tick = (t: number) => {
      if (last) w.__frames.push(t - last);
      last = t;
      w.__updates = Number(canvas.dataset.nurbsSerial ?? 0) - first;
      if (w.__recording) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  const moves = 90;
  for (let i = 1; i <= moves; i += 1) {
    await page.mouse.move(x + Math.sin(i / 6) * 4, y - i * 1.5);
    // Kept: @perf measurement window, a paced drag whose frame gaps are sampled.
    await page.waitForTimeout(8);
  }
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __recording: boolean; __updates: number };
    w.__recording = false;
    return { frames: w.__frames, updates: w.__updates };
  });
  // Read while the drag is still on: the preview shows only until the kernel's answer is taken.
  const density = await page.locator("#model").getAttribute("data-nurbs-density");
  // The first sample is the full drag above. Measure four more real edits on the same axis,
  // alternating direction to keep the handle on screen.
  const commits: number[] = [];
  for (let i = 0; i < 5; i++) {
    if (i > 0) {
      const handle = (await axis.boundingBox())!;
      const cx = handle.x + handle.width / 2;
      const cy = handle.y + handle.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      // Match the first drag's input cadence. A burst of unpaced moves queues
      // software-rendered frames ahead of pointerup on shared runners.
      for (let step = 1; step <= 16; step++) {
        await page.mouse.move(cx, cy + (i % 2 ? 1.5 : -1.5) * step);
        await page.waitForTimeout(8);
      }
    }
    // Release only after the final preview has had a chance to paint, for all five samples.
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("#model")!;
      const before = Number(canvas.dataset.nurbsBuilt ?? 0);
      const w = window as unknown as { __commitMs?: number };
      delete w.__commitMs;
      document.addEventListener("pointerup", () => {
        const up = performance.now();
        new MutationObserver((_, observer) => {
          if (Number(canvas.dataset.nurbsBuilt ?? 0) > before) {
            w.__commitMs = performance.now() - up;
            observer.disconnect();
          }
        }).observe(canvas, { attributes: true, attributeFilter: ["data-nurbs-built"] });
      }, { once: true, capture: true });
    });
    await page.mouse.up();
    const sample = await page.waitForFunction(() => (window as unknown as { __commitMs?: number }).__commitMs ?? 0, undefined, { timeout: 5000 });
    commits.push(await sample.jsonValue());
    expect(await page.locator("#model").getAttribute("data-edit-count"), "each release moved an interior pole").toBe(String(i + 1));
  }
  const commitMs = medianOf(commits);
  const sorted = [...frames.frames].sort((a, b) => a - b);
  const median = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  console.log(`NURBS_FRAMES medianMs=${median.toFixed(2)} p95Ms=${p95.toFixed(2)} fps=${(1000 / median).toFixed(1)} frames=${sorted.length} previewUpdates=${frames.updates} density=${density} zebra=on`);
  console.log(`NURBS_COMMIT pointerUpToAppliedMedianMs=${commitMs.toFixed(1)} samplesMs=${commits.map((ms) => ms.toFixed(1)).join(",")} engine=mock`);
  expect(density, "default preview density").toBe("4");
  expect(frames.updates, "the preview followed the drag").toBeGreaterThanOrEqual(30);
  expect(sorted.length, "frames were drawn all through the drag").toBeGreaterThanOrEqual(30);
  // 60 fps: the median frame is one vsync (16.7 ms), with a little room for the timer's jitter.
  expect(median, `median frame ${median} ms`).toBeLessThanOrEqual(18);
  // At most the odd dropped frame.
  expect(p95, `p95 frame ${p95} ms`).toBeLessThanOrEqual(34);
  expect(commitMs, `median pointer-up to applied ${commitMs} ms`).toBeLessThan(100);
  // A quarter-second stall matters even if it happens only on the first release.
  expect(Math.max(...commits), "slowest pointer-up to applied (ms)").toBeLessThan(250);
});

/**
 * S6: orbiting with the NURBS tool open on a big grid. Each camera move repaints the handles: one projection of the
 * shown poles with one layout read, transforms only. Frames are rAF to rAF while the camera is dragged round.
 */
test("@perf orbiting with the NURBS tool open on a 32 × 32 and a 64 × 64 grid stays at 60 fps", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: SOLID.positions } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, {
    open(request) {
      const feature = request.feature as { kind?: string; poles?: V[][] } | undefined;
      return feature?.kind === "nurbsSurface" ? sheetOver(feature.poles!) : SOLID;
    },
    apply: () => CUT,
  });
  await openModel(page);
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelFeatureMenu [data-tool=sculpt]").click();
  await page.locator("#modelNurbsNew").click();
  await expect(page.locator("#modelNurbsOverlay [data-nurbs-iu]")).toHaveCount(64);
  await page.locator("#tabPrepare").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(unpackLime(fs.readFileSync((await download.path())!)).toString("utf8")) as { objects: { modelTree?: { rootFeature?: { kind?: string; poles?: V[][] } } }[] };
  const holder = doc.objects.find((obj) => obj.modelTree?.rootFeature?.kind === "nurbsSurface")!.modelTree!.rootFeature!;
  const results: string[] = [];
  for (const n of [32, 64]) {
    holder.poles = Array.from({ length: n }, (_, iu) => Array.from({ length: n }, (_, iv) => [(iu - (n - 1) / 2) * (70 / n), (iv - (n - 1) / 2) * (70 / n), 4 * Math.sin(iu / 5) * Math.cos(iv / 7)] as V));
    await page.reload();
    await page.locator("#projectFile").setInputFiles({ name: "big.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await expect(page.locator("#objectList .obj")).toHaveCount(2);
    await page.locator("#objectList .obj").nth(1).click();
    await page.locator("#tabModel").click();
    // This project opens a sheet. Wait for sheet mode instead of sampling the solid
    // toolbar while the model loads and waiting on a Features button that disappears.
    await page.locator("#modelToolNurbs").click();
    await expect(page.locator("#model")).toHaveAttribute("data-nurbs-grid", `${n}x${n}`);
    const handles = await page.locator("#modelNurbsOverlay [data-nurbs-iu]").count();
    const view = (await page.locator("#model").boundingBox())!;
    // An empty corner of the view, away from the handles.
    const x = view.x + view.width * 0.9;
    const y = view.y + view.height * 0.85;
    await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __recording: boolean };
      w.__frames = [];
      w.__recording = true;
      let last = 0;
      const tick = (t: number) => {
        if (last) w.__frames.push(t - last);
        last = t;
        if (w.__recording) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const before = await page.locator("#model").getAttribute("data-camera");
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 60; i += 1) {
      await page.mouse.move(x - i * 4, y - Math.sin(i / 8) * 20);
      // Kept: @perf measurement window, a paced orbit whose frame gaps are sampled.
      await page.waitForTimeout(8);
    }
    await page.mouse.up();
    const frames = await page.evaluate(() => {
      const w = window as unknown as { __frames: number[]; __recording: boolean };
      w.__recording = false;
      return w.__frames;
    });
    const after = await page.locator("#model").getAttribute("data-camera");
    const sorted = [...frames].sort((a, b) => a - b);
    const median = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    results.push(`${n}x${n}: medianMs=${median.toFixed(2)} p95Ms=${p95.toFixed(2)} frames=${sorted.length} handles=${handles}`);
    console.log(`NURBS_ORBIT ${n}x${n} medianMs=${median.toFixed(2)} p95Ms=${p95.toFixed(2)} fps=${(1000 / median).toFixed(1)} frames=${sorted.length} handles=${handles}`);
    expect(after, "the camera moved").not.toBe(before);
    expect(handles, "a window of handles on a big grid").toBeLessThanOrEqual(256);
    expect(sorted.length).toBeGreaterThanOrEqual(30);
    expect(median, `${n}×${n} median frame ${median} ms`).toBeLessThanOrEqual(18);
  }
  console.log(`NURBS_ORBIT ${results.join(" | ")}`);
});
