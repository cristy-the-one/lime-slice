/**
 * Helpers the browser specs share. Each was the same, word for word, in the specs that import it.
 */
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";
import { type Affine } from "../src/model-space.ts";
import { canvasShare } from "../src/ui/compact/viewport-share.ts";
import { autoSliceOff } from "./auto-slice";
import { type Body, type MockSolid } from "./model-tree-mock";
import { settled } from "./settle";
import { expect, type Locator, type Page } from "@playwright/test";

export interface TestObject { id: string; name: string; modelPose?: Affine; placement: unknown; [key: string]: unknown }

export type V = [number, number, number];

export const api = process.env.LIME_EDIT_API;

export const apply = (page: Page) => page.locator("#modelApply");

export const canvas = (page: Page) => page.locator("#model");

export const card = (page: Page) => page.locator("#modelPlugins");

export const field = async (page: Page, id: string) => Number(await page.locator(id).inputValue());

export const FILE = Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n");

export const labels = (page: Page) => page.locator("#modelHistoryTree .mh-label");

export const note = (page: Page) => page.locator("#modelNote");

export const objects = (page: Page) => page.locator("#objectList .obj");

export const readout = (page: Page) => page.locator("#modelReadout");

export const row = (page: Page, label: string) => page.getByRole("treeitem", { name: new RegExp(`^${label}`) });

export const rows = (page: Page) => page.locator("#modelHistoryTree [role=treeitem]");

export const shots = process.env.LIME_SHOTS;

/** A trunk through the hull center, so a tap in the middle of the 3D view hits it. */
export const skeleton = {
  id: [1, 2],
  tree: [1, 1],
  into: [0, 1],
  live: [1, 1],
  siteX: [0, 6],
  siteY: [0, 2],
  siteZ: [20, 12],
  start: [0, 2, 4],
  xs: [0, 0, 6, 3],
  ys: [0, 0, 2, 1],
  zs: [20, 0, 12, 4],
  rs: [2.4, 3, 1.2, 1.6],
};

export const SLICE_MS = 120_000;

export const STEP = Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n");

export const WIDTH = 20;

export async function blur(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

export function bounds(positions: number[]): { min: V; max: V } {
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i + axis]!;
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  return { min, max };
}

/** A 20 x 20 x 10 box, as the modeler reports a solid. */
export function box(): MockSolid {
  const c = (x: number, y: number, z: number): V => [x * 20, y * 20, z * 10];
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
  return { volumeMm3: 4000, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges: [{ id: 0, lengthMm: 20, points: [0, 0, 0, 20, 0, 0] }] };
}

/** The box a mock solid spans. */
export function boxOf(solid: MockSolid): { min: V; max: V } {
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < solid.positions.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k]!, solid.positions[i + k]!);
      max[k] = Math.max(max[k]!, solid.positions[i + k]!);
    }
  }
  return { min, max };
}

/** A box the modeler reports as a solid, from the origin. */
export function boxSolid(size: V): MockSolid {
  const [sx, sy, sz] = size;
  const c = (x: number, y: number, z: number): V => [x * sx, y * sy, z * sz];
  const { quads, positions, triangles } = boxFaces(c);
  return { volumeMm3: sx * sy * sz, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges: [] };
}

export async function choosePrinter(page: Page, id: string) {
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = true; });
  await page.locator("#machinePrinter").selectOption(id);
  await page.locator("#printerChip").evaluate((el) => { (el as HTMLDetailsElement).open = false; });
}

/** A click on the solid, `fx` and `fy` of the way across its box on screen. */
export async function click(page: Page, fx = 0.5, fy = 0.5) {
  const [x, y, w, h] = ((await page.locator("#model").getAttribute("data-solid-screen")) ?? "").split(",").map(Number);
  const box = (await page.locator("#model").boundingBox())!;
  await page.mouse.click(box.x + x! + w! * fx, box.y + y! + h! * fy);
}

/** The same quad, closed, after Thicken. */
export function closed(): MockSolid {
  const open = sheet();
  return { ...open, volumeMm3: 800, solid: true, nakedEdges: [] };
}

export async function commit(page: Page, id: "#placeX" | "#placeY", value: number) {
  await page.locator(id).fill(String(value));
  await page.locator(id).press("Tab");
}

export async function commitX(page: Page, value: string) {
  const field = page.locator("#placeX");
  await field.fill(value);
  await field.press("Tab");
}

/** Drag the selected part's hinge ring a quarter turn in the top view, as a person does. */
export async function dragRing(page: Page): Promise<void> {
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='top']").click();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:/);
  const xy = (raw: string | null) => (raw ?? "").split(",").map(Number) as [number, number];
  const handle = xy((await canvas.getAttribute("data-turn-handles"))!.split(":")[1] ?? "");
  const centre = xy(await canvas.getAttribute("data-turn-center"));
  await page.mouse.move(...handle);
  await page.mouse.down();
  await page.mouse.move(centre[0] - (handle[1] - centre[1]), centre[1] + (handle[0] - centre[0]), { steps: 12 });
  await page.mouse.up();
  await page.locator("[data-pose-tool='select']").click();
}

export async function dragWith(page: Page, from: { x: number; y: number }, by: { dx: number; dy: number }, button: "left" | "right" = "left", steps = 8) {
  await page.keyboard.down("Control");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move(from.x + by.dx, from.y + by.dy, { steps });
  await page.mouse.up({ button });
  await page.keyboard.up("Control");
}

export function f32b64(values: number[]): string {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buf.writeFloatLE(value, index * 4));
  return buf.toString("base64");
}

export function face(a: number[], b: number[], c: number[], d: number[]): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

export async function facePoint(page: Page, want: (normal: number[]) => boolean): Promise<{ x: number; y: number }> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  let found: { x: number; y: number } | null = null;
  await expect.poll(async () => {
    const text = (await page.locator("#model").getAttribute("data-faces")) ?? "";
    const box = await page.locator("#model").boundingBox();
    if (!box || text === "") return "";
    for (const item of text.split(" ").filter(Boolean)) {
      const [, xy, normalText] = item.split(":");
      const normal = normalText!.split(",").map(Number);
      if (!want(normal)) continue;
      const [x, y] = xy!.split(",").map(Number);
      found = { x: box.x + x!, y: box.y + y! };
      return text;
    }
    return "";
  }).not.toBe("");
  if (!found) throw new Error("no face");
  return found;
}

/** A slice reply rebuilds the panel; retry until the box shows what was typed. */
export async function fillNumber(page: Page, id: string, value: string) {
  const input = page.locator(`#${id}`);
  await expect(async () => {
    await expect(page.locator("#slice")).toBeEnabled();
    await input.fill(value);
    await expect(input).toHaveValue(value, { timeout: 250 });
  }).toPass();
}

/** Where on the view each of `wanted` edges can be clicked: a scan in Edge mode, read from the readout ("Edge 1" is index 0). */
export async function findEdges(page: Page, wanted: number[]): Promise<Map<number, { x: number; y: number }>> {
  const box = (await page.locator("#model").boundingBox())!;
  const hits = new Map<number, { x: number; y: number }>();
  for (let row = 0; row < 24 && hits.size < wanted.length; row += 1) {
    for (let col = 0; col < 24 && hits.size < wanted.length; col += 1) {
      const x = box.x + box.width * (0.2 + col * 0.026);
      const y = box.y + box.height * (0.15 + row * 0.03);
      await page.mouse.click(x, y);
      const match = (await readout(page).innerText()).match(/^Edge (\d+) /);
      const edge = match ? Number(match[1]) - 1 : null;
      if (edge != null && wanted.includes(edge) && !hits.has(edge)) hits.set(edge, { x, y });
    }
  }
  return hits;
}

/** The ghost's world box: its centre and its size in millimetres. */
export async function ghost(page: Page): Promise<{ at: number[]; size: number[] }> {
  const numbers = ((await canvas(page).getAttribute("data-ghost")) ?? "").split(" ").map(Number);
  return { at: numbers.slice(0, 3), size: numbers.slice(3, 6) };
}

export async function grip(page: Page, id: string) {
  const read = async () => {
    const text = (await page.locator("#model").getAttribute("data-handles")) ?? "";
    const found = text.split(" ").find((item) => item.startsWith(`${id}:`));
    return found ? found.split(":")[1]!.split(",").map(Number) : null;
  };
  await expect.poll(read).not.toBeNull();
  const [x, y] = (await read())!;
  const box = (await page.locator("#model").boundingBox())!;
  return { x: box.x + x!, y: box.y + y! };
}

export async function grips(page: Page): Promise<Record<string, { x: number; y: number }>> {
  const text = (await page.locator("#model").getAttribute("data-handles")) ?? "";
  const box = (await page.locator("#model").boundingBox())!;
  const map: Record<string, { x: number; y: number }> = {};
  for (const item of text.split(" ").filter(Boolean)) {
    const [id, at] = item.split(":");
    const [x, y] = at!.split(",").map(Number);
    map[id!] = { x: box.x + x!, y: box.y + y! };
  }
  return map;
}

export function hueOf([r, g, b]: [number, number, number]): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min || 1;
  return ((max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60);
}

export async function loadCube(page: Page) {
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
}

export function numbers(raw: string | null): [number, number] { const row = (raw ?? "").split(",").map(Number); return [row[0]!, row[1]!]; }

export async function openCard(page: Page) {
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelMenuSplitPrint").click();
  await expect(page.locator("#modelPanel")).toBeVisible();
  await expect(page.locator("#modelPanelTitle")).toHaveText("Split to print");
}

export async function openCube(page: Page) {
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#fileMenu > summary").click();
  await page.locator("#samples > summary").click();
  await page.getByRole("button", { name: "20 mm cube" }).click();
  await expect(page.locator("#objectList .obj").first()).toBeVisible();
}

export async function openMove(page: Page) {
  await page.locator("#tabPose").click();
  await page.keyboard.press("M");
  await expect(page.locator("#poseMoveX")).toBeVisible();
}

/**
 * Open a project and show Pose. Opening a project switches the app to Prepare when its load finishes, so a click on Pose
 * made before then is undone: wait until the plate holds the project's `parts`, then click Pose until the Pose panel
 * lists `last` (a click that a late load undid is made again).
 */
export async function openOnPose(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }, parts: number, last: string): Promise<void> {
  await page.locator("#projectFile").setInputFiles(file);
  await expect(page.locator("[data-plate-select]")).toHaveCount(parts, { timeout: 30_000 });
  await expect(async () => {
    if ((await page.locator("#tabPose").getAttribute("aria-selected")) !== "true") await page.locator("#tabPose").click();
    await expect(page.locator(`#posePanel [data-object='${last}']`)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

export async function openPalette(page: Page, query: string) {
  await page.keyboard.press("Control+K");
  const input = page.locator("#paletteInput");
  await expect(input).toBeVisible();
  await input.fill(query);
}

export async function openPanel(page: Page) {
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelMenuPlugins").click();
  await expect(page.locator("#modelPanelTitle")).toHaveText("Plugins");
  await expect(card(page)).toBeVisible();
}

export async function openPose(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("2");
  await expect(page.locator("#tabPose")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#pose")).toHaveAttribute("data-opaque", /true|false/);
}

/** Makes the part selected in Pose of a material, through its card. */
export async function setMaterial(page: Page, material: string) {
  await page.locator("#posePanel [data-pose-material]").click();
  await page.locator(`#partMaterialMenu [data-material="${material}"]`).click();
  await page.locator("#partMaterialMenu [data-material-close]").click();
  await expect(page.locator("#partMaterialMenu")).toHaveCount(0);
}

export async function openText(page: Page) {
  await page.locator("#modelFeatureMore").click();
  await page.locator("#modelFeatureMenu [data-tool=text]").click();
  await expect(page.locator("#modelToolFeatures")).toHaveAttribute("data-tool", "text");
  await pickFace(page);
  await expect(page.locator("#modelApply")).toBeEnabled();
}

export function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Pick one edge so Fillet can open. A step then replaces that pick. */
export async function pickEdge(page: Page) {
  await page.locator("#modelPickEdge").click();
  const box = (await page.locator("#model").boundingBox())!;
  for (let r = 0; r < 9; r += 1) {
    for (let col = 0; col < 9; col += 1) {
      await page.mouse.click(box.x + box.width * (0.18 + col * 0.08), box.y + box.height * (0.18 + r * 0.08));
      if (/Edge \d+/.test(await page.locator("#modelReadout").innerText())) return;
    }
  }
  throw new Error("no edge under the scan");
}

export async function pickFace(page: Page) {
  const [x, y, w, h] = ((await page.locator("#model").getAttribute("data-solid-screen")) ?? "").split(",").map(Number);
  const box = (await page.locator("#model").boundingBox())!;
  await page.mouse.click(box.x + x! + w! * 0.5, box.y + y! + h! * 0.5);
}

/** What the engine builds from a primitive: its mesh where `origin` puts it. */
export function primitiveSolid(spec: PrimitiveSpec): MockSolid {
  const mesh = primitiveMesh(spec);
  const positions = [...mesh].map((value, i) => value + spec.origin[i % 3]!);
  return { volumeMm3: 1000, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 0 }], edges: [] };
}

export function quad(positions: number[], triangles: number[], face: number, corners: V[], normal: V) {
  const [a, b, c] = corners;
  const u = [b![0] - a![0], b![1] - a![1], b![2] - a![2]];
  const v = [c![0] - a![0], c![1] - a![1], c![2] - a![2]];
  const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const ordered = n[0]! * normal[0] + n[1]! * normal[1] + n[2]! * normal[2] >= 0 ? corners : [...corners].reverse();
  for (const tri of [[0, 1, 2], [0, 2, 3]]) {
    for (const i of tri) positions.push(...ordered[i]!);
    triangles.push(face);
  }
}

export async function quietEngine(page: Page) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
}

/** The camera once it has stopped gliding. */
export async function restingCamera(page: Page): Promise<string> {
  // About 0.6 s of unchanged camera, as four still 150 ms samples were; bounded as the 60 samples were.
  await settled(page, { frames: 36, timeout: 9_000 });
  return (await canvas(page).getAttribute("data-camera")) ?? "";
}

/** One pixel of the page, as red, green and blue. */
export async function rgbAt(page: Page, at: [number, number]): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x: Math.round(at[0]), y: Math.round(at[1]), width: 1, height: 1 } });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = 1; c.height = 1;
    const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, [...png]);
}

export async function setField(page: Page, id: string, text: string) {
  await page.locator(`#${id}`).fill(text);
  await page.locator(`#${id}`).dispatchEvent("input");
}

/** Read an attribute until two reads in a row agree: the view has stopped moving. */
export async function attributeSettled(canvas: Locator, name: string): Promise<string> {
  let last = "";
  await expect.poll(async () => {
    const now = (await canvas.getAttribute(name)) ?? "";
    const same = now.length > 0 && now === last;
    last = now;
    return same;
  }, { message: `${name} settles` }).toBe(true);
  return last;
}

export async function share(page: Page, selector: string) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height, viewW: window.innerWidth, viewH: window.innerHeight };
  }, selector);
  expect(box, selector).not.toBeNull();
  return canvasShare({ width: box!.width, height: box!.height }, { width: box!.viewW, height: box!.viewH });
}

/** One open quad: a sheet the modeler reports as not a solid, with one naked edge. */
export function sheet(): MockSolid {
  const corners: V[] = [[0, 0, 0], [20, 0, 0], [20, 20, 0], [0, 20, 0]];
  const positions = [...corners[0]!, ...corners[1]!, ...corners[2]!, ...corners[0]!, ...corners[2]!, ...corners[3]!];
  return {
    volumeMm3: 0,
    positions,
    triangles: [0, 0],
    faces: [{ id: 0, areaMm2: 400 }],
    edges: [{ id: 0, lengthMm: 20, points: [...corners[0]!, ...corners[1]!] }],
    solid: false,
    nakedEdges: [0],
  };
}

export async function sliced(page: Page) {
  await expect(page.locator("#slice")).toBeEnabled({ timeout: SLICE_MS });
  await expect(page.locator("#cancel")).toBeHidden();
}

export async function sliceOnce(page: Page, bodies: unknown[]) {
  const sent = bodies.length;
  await page.locator("#slice").click();
  await expect.poll(() => bodies.length).toBe(sent + 1);
  await expect(page.locator("#slice")).toBeEnabled();
  return bodies[sent] as Record<string, unknown>;
}

/** Where the middle of the solid's top face is on screen: the Hole tool's origin dot starts there. */
export async function topMiddle(page: Page) {
  await page.locator("#modelToolHole").click();
  await expect.poll(async () => (await grips(page))["hole-origin"]).toBeTruthy();
  const at = (await grips(page))["hole-origin"]!;
  await page.locator("#modelCancel").click();
  return at;
}

/** Type into the text box, replacing what is there. */
export async function typeText(page: Page, text: string) {
  await page.locator("#modelFeatText").fill(text);
  await page.locator("#modelFeatText").dispatchEvent("input");
}

export function volumeOf(request: Body): number {
  const primitive = request.primitive as { size?: number[] } | undefined;
  const op = request.op as { kind?: string; size?: number[] } | undefined;
  const size = primitive?.size ?? (op?.kind === "root" ? op.size : undefined);
  if (size && size.length >= 3) return (size[0] ?? 0) * (size[1] ?? 0) * (size[2] ?? 0);
  return 4000;
}

/** A box's six faces, each a quad seen from outside, as the modeler reports a solid. `c` puts a corner of the unit cube. */
export function boxFaces(c: (x: number, y: number, z: number) => V) {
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
  return { quads, positions, triangles };
}

/** The box's twelve edges: the bottom's four, the top's, then the uprights. */
export function boxEdges(c: (x: number, y: number, z: number) => V) {
  const corners: V[] = [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)];
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  return pairs.map(([a, b], id) => {
    const [pa, pb] = [corners[a!]!, corners[b!]!];
    return { id, lengthMm: Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), points: [...pa, ...pb] };
  });
}

/** What the raytracer is asked for: a part is its shape's name and its pose, and `sent` names the shapes that came along. */
export interface RaytraceAsk { sceneId?: string; target: V; parts: { shape: string; pose: number[]; look: { clear: number; frame?: number[] } }[]; sent: string[]; [key: string]: unknown }

/** A raytracer that holds the shapes it was sent, as the real one does, and draws nothing. */
export async function fakeRaytracer(page: Page, action: "scene" | "render", reply: object): Promise<{ asked: RaytraceAsk[]; corners: (part: RaytraceAsk["parts"][number]) => V[] }> {
  const asked: RaytraceAsk[] = [], held = new Map<string, Float32Array>();
  await page.route(`**/api/raytrace/${action}`, (route) => {
    const body = route.request().postDataBuffer()!, bytes = route.request().headers()["content-type"] === "application/octet-stream";
    // Its JSON, after four bytes that say how long it is, and then the numbers of its shapes.
    const from = bytes ? 4 : 0, to = bytes ? 4 + body.readUInt32LE(0) : body.length, ask = JSON.parse(body.toString("utf8", from, to));
    let at = to;
    for (const { name, floats, solid = 0 } of ask.shapes) { held.set(name, new Float32Array(Uint8Array.from(body.subarray(at, at + floats * 4)).buffer)); at += floats * 4 + solid; }
    const missing = [...new Set<string>(ask.parts.map((part: { shape: string }) => part.shape))].filter((name) => !held.has(name));
    if (missing.length) return route.fulfill({ json: { ok: false, missing } });
    asked.push({ ...ask, sent: ask.shapes.map((shape: { name: string }) => shape.name) });
    return route.fulfill({ json: { ok: true, ...reply } });
  });
  /** Where the corners of a part stand in the scene. */
  const corners = ({ shape, pose }: RaytraceAsk["parts"][number]) => {
    const mesh = held.get(shape)!;
    return Array.from({ length: mesh.length / 3 }, (_, i) => [0, 4, 8].map((row) => pose[row]! * mesh[i * 3]! + pose[row + 1]! * mesh[i * 3 + 1]! + pose[row + 2]! * mesh[i * 3 + 2]! + pose[row + 3]!) as V);
  };
  return { asked, corners };
}
