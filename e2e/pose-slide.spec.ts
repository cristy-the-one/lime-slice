import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import type { Member } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";

interface TestObject { id: string; name: string; modelPose?: Affine; placement: unknown; [key: string]: unknown }
interface TestDocument { objects: TestObject[]; assemblies: { id: string; name: string; members: Member[] }[]; plugins?: Record<string, string>; [key: string]: unknown }

const shotDir = path.join("docs", "screenshots", "l1-slides");

/** The scripted recipe runner, keying the assembly's slide from 0 to 20 mm. */
async function scriptSlide(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __limePluginLibrary: unknown }).__limePluginLibrary = {
      invoke: async (command: string) => {
        if (command === "plugin_library_list") return { dir: "test-library", files: [], presets: [], settings: null, imported: null };
        throw new Error(`Unexpected library command ${command}`);
      },
    };
    const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>();
    const emit = (event: string, payload: unknown) => setTimeout(() => { for (const handler of handlers.get(event) ?? []) handler({ payload }); }, 0);
    let run = "", step = 0;
    const say = (line: unknown) => emit("recipe-line", { run, line: JSON.stringify(line) });
    (window as unknown as { __limeRecipeRunner: unknown }).__limeRecipeRunner = {
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command === "recipe_available") return { ok: true, lust: "scripted" };
        if (command === "recipe_build") return { code: 0, stdout: "", stderr: "", exe: "/scripted/recipe", main: "/scripted/main.rs" };
        if (command === "recipe_start") { run = String(args.run); step = 0; return null; }
        if (command === "recipe_send") {
          const msg = JSON.parse(String(args.line)) as { v?: number; result?: { members?: { name: string; joint?: { kind: string } }[] } };
          if (msg.v === 1) { say({ id: 1, call: "rig", args: {}, at: { line: 2 } }); return null; }
          if (step++ === 0) {
            const name = msg.result?.members?.find((member) => member.joint?.kind === "slide")?.name ?? "missing";
            say({ id: 2, call: "animate", args: { fps: 4, keys: [{ t: 0, set: { [name]: 0 } }, { t: 1, set: { [name]: 20 } }] }, at: { line: 3 } });
            return null;
          }
          say({ done: { object: "", metrics: {} } });
          return null;
        }
        if (command === "recipe_close_input" || command === "recipe_kill") { emit("recipe-exit", { run, code: 0, reason: null, stderr: "" }); return null; }
        throw new Error(`Unexpected command ${command}`);
      },
      listen: async (event: string, handler: (event: { payload: unknown }) => void) => { const set = handlers.get(event) ?? new Set(); set.add(handler); handlers.set(event, set); return () => set.delete(handler); },
    };
  });
}

/** The press with a slide joint on `ram`; its axis runs along X through `pivot`, in model space (the ram spans 40–60, 0–20, 0–20). */
async function loadSlide(page: Page, plugin: boolean, pivot: [number, number, number] = [0, 0, 0]): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  const cube = doc.objects.find((part) => part.id === "part")!;
  const identity: Affine["m"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pose = (x: number): Affine => ({ m: identity, t: [x, 0, 0] });
  doc.objects = [
    { ...structuredClone(cube), id: "body", name: "body.stl", modelPose: pose(0) },
    { ...structuredClone(cube), id: "ram", name: "ram.stl", modelPose: pose(40) },
  ];
  doc.assemblies = [{ id: "press", name: "Press", members: [
    { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: "ram", parent: "body", offset: [40, 0, 0], turn: [0, 0, 0], joint: { kind: "slide", pivot, axis: [1, 0, 0], travel: 0, min: -40, max: 80 } },
  ] }];
  if (plugin) {
    const body = "fn main() {}\n", hash = createHash("sha256").update(body).digest("hex");
    doc.plugins = { [hash]: `//! ---\n//! plugin: slide-travel\n//! title: Slide travel\n//! kind: animation\n//! api: 1.8\n//! source-sha256: ${hash}\n//! params: []\n//! ---\n${body}` };
  }
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "slide.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  await expect(page.locator("#posePanel")).toBeVisible();
}

function axisX(raw: string | null, id: string): { min: number; max: number } {
  const row = (raw ?? "").split(" ").find((part) => part.startsWith(`${id}:`));
  if (!row) throw new Error(`no posed box for ${id}`);
  const nums = row.slice(id.length + 1).split(",").map(Number);
  return { min: nums[0]!, max: nums[3]! };
}

function numbers(raw: string | null): [number, number] {
  const row = (raw ?? "").split(",").map(Number);
  return [row[0]!, row[1]!];
}

test("pose_animate keys a slide in millimetres and a frame shows that travel", async ({ page }) => {
  await scriptSlide(page);
  await loadSlide(page, true);
  await page.locator("#posePanel [data-object='ram']").click();
  await page.locator("[data-pose-animation='choice']").selectOption("slide-travel");
  await page.locator("[data-pose-action='animation-play']").click();
  await page.locator("#pluginTrust [data-choice='run']").click();
  const frame = page.locator("[data-pose-animation-frame]");
  await expect(frame).toBeVisible();
  // The five frames play once (1.25 s) and stop: the button then reads Play again. A click here to pause raced the end
  // on a slow runner (a click after it starts playback again), so the test waits for the state the app shows.
  await expect(page.locator("[data-pose-action='animation-play']")).toHaveText("Play");
  const pose = page.locator("#pose");
  const seek = async (index: string) => {
    await frame.evaluate((el: HTMLInputElement, value) => { el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); }, index);
    await expect(frame).toHaveValue(index);
  };
  await seek("0");
  const start = axisX(await pose.getAttribute("data-posed"), "ram");
  await seek("2");
  await expect.poll(async () => axisX(await pose.getAttribute("data-posed"), "ram").min - start.min).toBeCloseTo(10, 1);
  const mid = axisX(await pose.getAttribute("data-posed"), "ram");
  expect(mid.max - start.max).toBeCloseTo(10, 1);
  await seek("4");
  await expect.poll(async () => axisX(await pose.getAttribute("data-posed"), "ram").min - start.min).toBeCloseTo(20, 1);
});

test("a seek or a pause during playback keeps the frame slider on the page", async ({ page }) => {
  await scriptSlide(page);
  await loadSlide(page, true);
  await page.locator("#posePanel [data-object='ram']").click();
  await page.locator("[data-pose-animation='choice']").selectOption("slide-travel");
  await page.locator("[data-pose-action='animation-play']").click();
  await page.locator("#pluginTrust [data-choice='run']").click();
  const frame = page.locator("[data-pose-animation-frame]");
  await expect(frame).toBeVisible();
  const frames = (n: number) => page.evaluate((count) => new Promise<void>((done) => { const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : done()); step(count); }), n);
  // A seek while it plays: the slider the pointer is on stays, at the frame it was moved to, and playback stops.
  const seeked = await frame.evaluate((el: HTMLInputElement) => {
    el.dataset.mark = "seek";
    el.value = "2";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return el.isConnected;
  });
  expect(seeked).toBe(true);
  await frames(4);
  expect(await page.evaluate(() => { const el = document.querySelector<HTMLInputElement>("[data-pose-animation-frame]"); return [el?.dataset.mark, el?.value]; })).toEqual(["seek", "2"]);
  await expect(page.locator("[data-pose-action='animation-play']")).toHaveText("Play");
  const bar = page.locator("#poseBody .pose-transport");
  await expect(bar).toBeVisible();
  const loop = bar.getByRole("button", { name: "Loop" });
  await expect(loop).toHaveAttribute("aria-pressed", "false");
  await loop.click();
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await bar.getByLabel("Playback speed").selectOption("2");
  await expect(frame).toHaveValue("2");
  // Loop keeps the short clip playing until Pause, even on a slow runner.
  await bar.getByRole("button", { name: "Play" }).click();
  await bar.getByRole("button", { name: "Pause" }).click();
  await expect(bar.getByRole("button", { name: "Play" })).toBeVisible();
  await frames(4);
  expect(await frame.getAttribute("data-mark")).toBe("seek");
  // Compact mode leaves Pose. Exercise a narrow viewport within the desktop workspace.
  await page.locator("#poseBody").evaluate(el => { el.style.width = "350px"; });
  await expect(bar).toBeVisible();
  await expect.poll(() => bar.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await bar.getByRole("button", { name: "Stop" }).click();
  await expect(bar).toHaveCount(0);
});

test("dragging the slide arrow moves travel, and Ctrl+Z restores it", async ({ page }) => {
  await loadSlide(page, false);
  const panel = page.locator("#posePanel");
  await panel.locator("[data-object='ram']").click();
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='top']").click();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-kind", "slide");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:/);
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: path.join(shotDir, "slide-arrow.png") });
  const handle = numbers((await canvas.getAttribute("data-turn-handles"))!.split(":")[1] ?? "");
  const centre = numbers(await canvas.getAttribute("data-turn-center"));
  const dx = handle[0] - centre[0], dy = handle[1] - centre[1];
  const length = Math.hypot(dx, dy) || 1;
  await expect(panel.getByLabel("Travel mm")).toHaveValue("0");
  await page.mouse.move(handle[0], handle[1]);
  await page.mouse.down();
  await page.mouse.move(handle[0] + (dx / length) * 90, handle[1] + (dy / length) * 90, { steps: 12 });
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.screenshot({ path: path.join(shotDir, "slide-arrow-drag.png") });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(Number(await panel.getByLabel("Travel mm").inputValue()))).toBeGreaterThan(1);
  const travel = Number(await panel.getByLabel("Travel mm").inputValue());
  expect(travel).toBeGreaterThanOrEqual(-40.001);
  expect(travel).toBeLessThanOrEqual(80.001);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(panel.getByLabel("Travel mm")).toHaveValue("0");
});

/** One pixel of the page, as red, green and blue. */
async function rgbAt(page: Page, at: [number, number]): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x: Math.round(at[0]), y: Math.round(at[1]), width: 1, height: 1 } });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = 1; c.height = 1;
    const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, [...png]);
}

function hueOf([r, g, b]: [number, number, number]): number {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min || 1;
  return ((max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60);
}

test("the slide arrow keeps one size on screen, both ways from its seat, and keeps the joint colour when hot", async ({ page }) => {
  // The axis through the ram's middle, so the arrow lies across the part and not along its outlined edge.
  await loadSlide(page, false, [0, 10, 10]);
  await page.locator("#posePanel [data-object='ram']").click();
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='iso']").click();
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-kind", "slide");
  await page.mouse.move(5, 500);
  /** The seat and both tips on the page, once the view has stopped moving. */
  const arrow = async () => {
    let last = "";
    await expect.poll(async () => {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const now = (await canvas.getAttribute("data-slide-arrow")) ?? "";
      const still = now === last && now.includes(":");
      last = now;
      return still;
    }).toBe(true);
    const [seat, plus, minus] = last.split(":").map((p) => numbers(p));
    const reach = (tip: [number, number]) => Math.hypot(tip[0] - seat![0], tip[1] - seat![1]);
    return { seat: seat!, plus: plus!, minus: minus!, length: reach(plus!) + reach(minus!), plusReach: reach(plus!), minusReach: reach(minus!) };
  };
  const fit = await arrow();
  // Double-headed: the same arrow both ways from its seat, a Move arrow's reach each way (0.78 of 96 px, foreshortened).
  expect(Math.abs(fit.plusReach - fit.minusReach) / fit.plusReach).toBeLessThan(0.15);
  expect(fit.plusReach).toBeLessThan(0.78 * 96 + 4);
  expect(fit.plusReach).toBeGreaterThan(30);
  const box = (await canvas.boundingBox())!;
  // The wheel zooms at the pointer: in the middle of the view, so the camera comes in along its line of sight.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -200);
  await page.mouse.move(5, 500);
  const near = await arrow();
  // Zoomed in, the part grows on screen; the arrow keeps its length (it used to grow with the part's box).
  expect(near.length / fit.length, `${fit.length} px at fit, ${near.length} px zoomed in`).toBeGreaterThan(0.9);
  expect(near.length / fit.length).toBeLessThan(1.1);
  // A hot slide keeps the joint colour, lighter, and never turns white.
  const head: [number, number] = [near.seat[0] + (near.plus[0] - near.seat[0]) * (0.63 / 0.78), near.seat[1] + (near.plus[1] - near.seat[1]) * (0.63 / 0.78)];
  const want = hueOf((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--pose").trim())).match(/[0-9a-f]{2}/gi)!.map((h) => parseInt(h, 16)) as [number, number, number]);
  const cold = await rgbAt(page, head);
  await page.mouse.move(...head);
  await expect(canvas).toHaveAttribute("data-handle-hot", "slide");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const hot = await rgbAt(page, head);
  const gap = (a: number) => Math.min(Math.abs(a - want), 360 - Math.abs(a - want));
  expect(gap(hueOf(cold)), `the slide is drawn in the joint colour (${cold})`).toBeLessThan(14);
  expect(gap(hueOf(hot)), `the hot slide keeps its hue (${hot})`).toBeLessThan(14);
  expect(Math.min(...hot), `the hot slide is not white (${hot})`).toBeLessThan(200);
  expect(hot[0] + hot[1] + hot[2], `the hot slide is lighter (${cold} to ${hot})`).toBeGreaterThan(cold[0] + cold[1] + cold[2] + 15);
});

test("a slide arrow along the part's outlined edge stays over the selection outline", async ({ page }) => {
  // The axis runs along the ram's bottom edge, which the cyan selection outline traces: the arrow lies on it.
  await loadSlide(page, false);
  await page.locator("#posePanel [data-object='ram']").click();
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='iso']").click();
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-slide-arrow", /:/);
  await page.mouse.move(5, 500);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const [seat, plus, minus] = ((await canvas.getAttribute("data-slide-arrow")) ?? "").split(":").map((p) => numbers(p));
  const want = hueOf((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--pose").trim())).match(/[0-9a-f]{2}/gi)!.map((h) => parseInt(h, 16)) as [number, number, number]);
  const gap = (a: number) => Math.min(Math.abs(a - want), 360 - Math.abs(a - want));
  // Points on the shaft each way from the seat, where the outline runs under it: the joint colour, not cyan.
  for (const [tip, t] of [[plus!, 0.3], [minus!, 0.3], [plus!, 0.45]] as const) {
    const at: [number, number] = [seat![0] + (tip[0] - seat![0]) * t, seat![1] + (tip[1] - seat![1]) * t];
    const rgb = await rgbAt(page, at);
    expect(gap(hueOf(rgb)), `the shaft at ${at.map(Math.round)} reads the joint colour (${rgb}), not the outline's cyan`).toBeLessThan(14);
  }
});
