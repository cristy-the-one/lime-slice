import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import type { Member } from "../src/assembly.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "../src/model-space.ts";

interface TestObject { id: string; name: string; modelPose?: Affine; placement: unknown; [key: string]: unknown }
interface TestDocument { objects: TestObject[]; assemblies: { id: string; name: string; members: Member[] }[]; [key: string]: unknown }
interface PlantMark { member: string; at: [number, number, number]; world: [number, number, number] }

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "pose-plant");

async function save(page: Page): Promise<TestDocument> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await file.path())!, "utf8"));
}
function coords(raw: string | null): [number, number] {
  const values = (raw ?? "").split(",").map(Number);
  return [values[0]!, values[1]!];
}
function gap(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}
function plantsOf(raw: string | null): PlantMark[] {
  return raw ? JSON.parse(raw) as PlantMark[] : [];
}
function hinge(object: string, parent: string, x: number, angle = 0): Member {
  return { object, parent, offset: [x, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle, min: -170, max: 170 } };
}

/** A three-hinge leg. `knee` is the knee hinge angle, so a folded leg has slack and a straight one does not. */
async function openLeg(page: Page, knee: number): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  const doc = await save(page);
  const cube = doc.objects.find((part) => part.id === "part")!;
  const other = doc.objects.find((part) => part.id !== "part")!;
  const identity: Affine["m"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pose = (x: number): Affine => ({ m: identity, t: [x, 0, 0] });
  doc.objects = [
    { ...structuredClone(cube), id: "body", name: "body.stl", modelPose: pose(-50) },
    { ...structuredClone(cube), id: "hip", name: "hip.stl", modelPose: pose(0) },
    { ...structuredClone(cube), id: "knee", name: "knee.stl", modelPose: pose(30) },
    { ...structuredClone(cube), id: "tip", name: "tip.stl", modelPose: pose(60) },
    { ...structuredClone(other), id: "other", name: "other.stl", modelPose: pose(160) },
  ];
  doc.assemblies = [{ members: [
    { object: "body", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    hinge("hip", "body", 50), hinge("knee", "hip", 30, knee), hinge("tip", "knee", 30),
  ], id: "leg", name: "leg" }];
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "leg.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  await page.locator("#posePanel [data-object='knee']").click();
  await page.locator("[data-pose-view='top']").click();
  await page.locator("[data-pose-tool='reach']").click();
}

async function pointOf(page: Page, id: string): Promise<[number, number]> {
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-reach-points", new RegExp(`${id}:`));
  const entry = (await canvas.getAttribute("data-reach-points"))!.split(" ").find((row) => row.startsWith(`${id}:`))!;
  return coords(entry.slice(id.length + 1));
}

test("Plant holds the tip while the knee is dragged, and leaving Reach drops the mark", async ({ page }) => {
  await openLeg(page, -40);
  const canvas = page.locator("#pose");
  const plant = page.locator("#posePanel [data-pose-action='plant']");
  await expect(plant).toBeVisible();
  await expect(plant).not.toHaveAttribute("aria-disabled", "true");
  await plant.click();
  await expect(plant).toHaveAttribute("aria-pressed", "true");
  const tip = await pointOf(page, "tip");
  await page.mouse.move(tip[0] + 3, tip[1] + 3);
  await page.mouse.down();
  await page.mouse.up();
  await expect(plant).toHaveAttribute("aria-pressed", "false");
  await expect(canvas).toHaveAttribute("data-plants", /"member":"tip"/);
  const planted = plantsOf(await canvas.getAttribute("data-plants")).find((row) => row.member === "tip")!;
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "plant-mark.png") });
  const before = await save(page);
  const knee = await pointOf(page, "knee");
  await page.mouse.move(knee[0], knee[1]);
  await page.mouse.down();
  await expect(canvas).toHaveAttribute("data-reach-object", "knee");
  await page.mouse.move(knee[0] - 18, knee[1] + 28, { steps: 8 });
  await page.mouse.up();
  const moved = await save(page);
  const tipPose = moved.objects.find((part) => part.id === "tip")!.modelPose ?? IDENTITY_POSE;
  const held = gap(applyPose(tipPose, planted.at), planted.world);
  expect(held).toBeLessThanOrEqual(1e-4);
  expect(moved.objects.find((part) => part.id === "knee")!.modelPose).not.toEqual(before.objects.find((part) => part.id === "knee")!.modelPose);
  const still = plantsOf(await canvas.getAttribute("data-plants")).find((row) => row.member === "tip")!;
  expect(still.world).toEqual(planted.world);
  await page.screenshot({ path: path.join(shots, "plant-held.png") });
  await page.locator("#posePanel").getByRole("button", { name: "Undo", exact: true }).click();
  const undone = await save(page);
  expect(undone.objects.find((part) => part.id === "knee")!.modelPose ?? IDENTITY_POSE).toEqual(before.objects.find((part) => part.id === "knee")!.modelPose ?? IDENTITY_POSE);
  expect(undone.objects.find((part) => part.id === "tip")!.modelPose ?? IDENTITY_POSE).toEqual(before.objects.find((part) => part.id === "tip")!.modelPose ?? IDENTITY_POSE);
  expect(undone.objects.find((part) => part.id === "hip")!.modelPose ?? IDENTITY_POSE).toEqual(before.objects.find((part) => part.id === "hip")!.modelPose ?? IDENTITY_POSE);
  const kept = plantsOf(await canvas.getAttribute("data-plants")).find((row) => row.member === "tip");
  expect(kept?.world).toEqual(planted.world);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-pose-tool='select']")).toHaveAttribute("aria-pressed", "true");
  await expect(canvas).not.toHaveAttribute("data-plants");
});

test("A drag that cannot keep the plant stops short and says the chain is fully stretched", async ({ page }) => {
  await openLeg(page, 0);
  const canvas = page.locator("#pose");
  const plant = page.locator("#posePanel [data-pose-action='plant']");
  await plant.click();
  const tip = await pointOf(page, "tip");
  await page.mouse.move(tip[0] + 3, tip[1] + 3);
  await page.mouse.down();
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-plants", /"member":"tip"/);
  const planted = plantsOf(await canvas.getAttribute("data-plants")).find((row) => row.member === "tip")!;
  const knee = await pointOf(page, "knee");
  await page.mouse.move(knee[0], knee[1]);
  await page.mouse.down();
  await expect(canvas).toHaveAttribute("data-reach-object", "knee");
  await page.mouse.move(knee[0] - 30, knee[1] + 80, { steps: 10 });
  await page.mouse.up();
  const status = page.locator("#posePanel [data-pose-status]");
  await expect(status).toContainText(/The grabbed point is \d+\.\d{2} mm from the target\./);
  await expect(status).toContainText("the chain is fully stretched.");
  await expect(status).not.toContainText("dead point");
  const distance = Number(await canvas.getAttribute("data-reach-distance"));
  expect(distance).toBeGreaterThan(0.05);
  const target = JSON.parse((await canvas.getAttribute("data-reach-target"))!) as number[];
  const point = JSON.parse((await canvas.getAttribute("data-reach-point"))!) as number[];
  expect(gap(point, target)).toBeGreaterThan(0.05);
  const moved = await save(page);
  const tipPose = moved.objects.find((part) => part.id === "tip")!.modelPose ?? IDENTITY_POSE;
  expect(gap(applyPose(tipPose, planted.at), planted.world)).toBeLessThanOrEqual(0.01);
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "plant-stopped.png") });
});
