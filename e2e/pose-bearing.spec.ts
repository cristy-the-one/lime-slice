/**
 * Bearings M4 e2e (`docs/plan-bearings.md` §4 B6, §6, M4):
 *  - Seat a 608 on a shaft in Pose's Joint tool and Make the hinge, then Ctrl+Z / Ctrl+Shift+Z restores both
 *  - Turn the shaft and verify cage angle = 0.3677 × shaft within 0.1° via `window.__limePoseBearings`
 *  - Step across ±180° and verify cage angle does not jump
 *  - Seat two bearings on one shaft and verify both turn together
 *  - Spin at 60 RPM through a coupled gear: gear turns, Stop restores shaft, nothing saved
 *  - Picking, selection look/outline, glass, and crossing check work on the seated bearing
 *  - Dark 1440×1000 screenshot of the Seat a bearing section
 */
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";
import { solveAssembly, type Member } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";
import { bearingKinematics, resolveBearing } from "../src/model-bearing.ts";

interface TestObject { id: string; name: string; modelPose?: Affine; [key: string]: unknown }
interface TestDocument {
  objects: TestObject[];
  assemblies: { id: string; name: string; members: Member[]; couplings?: unknown[] }[];
  [key: string]: unknown;
}
interface DebugBearingRow {
  id: string;
  seatId: string;
  bearing: string;
  inner: string;
  innerAngleDeg: number;
  cageAngleDeg: number;
  ballSpinDeg: number;
}

const p608 = resolveBearing({ nominal: "608" });
if ("reason" in p608) throw new Error(p608.reason);
const kin608 = bearingKinematics(p608);
const pNu204 = resolveBearing({ rolling: "roller", nominal: "NU204" });
if ("reason" in pNu204) throw new Error(pNu204.reason);
const kinNu204 = bearingKinematics(pNu204);
const shots = path.resolve("test-results/pose-bearing");

/** Drag the selected part's hinge ring a quarter turn in the top view, as a person does. */
async function dragRing(page: Page): Promise<void> {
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

function primitiveSolid(spec: PrimitiveSpec): MockSolid {
  const mesh = primitiveMesh(spec);
  const positions = [...mesh].map((value, i) => value + spec.origin[i % 3]!);
  return { volumeMm3: 1000, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 1 }], edges: [] };
}

async function settled(canvas: Locator, name: string): Promise<string> {
  let last = "";
  await expect.poll(async () => {
    const now = (await canvas.getAttribute(name)) ?? "";
    const same = now.length > 0 && now === last;
    last = now;
    return same;
  }, { message: `${name} settles` }).toBe(true);
  return last;
}

async function modelBearingRigParts(page: Page): Promise<TestDocument> {
  await page.locator("#tabModel").click();
  const makeBox = async (dx: number, dy: number, dz: number) => {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="box"]').click();
    await page.locator("#modelDx").fill(String(dx));
    await page.locator("#modelDy").fill(String(dy));
    await page.locator("#modelDz").fill(String(dz));
    await page.locator("#modelApply").click();
  };
  const makeCyl = async (r: number, h: number) => {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="cylinder"]').click();
    await page.locator("#modelRadius").fill(String(r));
    await page.locator("#modelHeight").fill(String(h));
    await page.locator("#modelApply").click();
  };
  const make608 = async () => {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="part"]').click();
    await page.locator("#modelPartKind").selectOption("bearing");
    await page.locator("#modelPartBearingSize").selectOption("608");
    await page.locator("#modelApply").click();
  };

  await makeBox(50, 40, 12); // Housing
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
  await makeCyl(3.8, 34); // Shaft (clear of 8 mm bore so no spurious chord clash before clash test)
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await make608(); // Bearing 608 A
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  await make608(); // Bearing 608 B
  await expect(page.locator("#objectList .obj")).toHaveCount(4);
  await makeBox(16, 6, 6); // Coupled arm (rectangular so rotation visibly changes its posed box)
  await expect(page.locator("#objectList .obj")).toHaveCount(5);
  await make608(); // Placeholder bearing converted to NU204 roller bearing in the fixture
  await expect(page.locator("#objectList .obj")).toHaveCount(6);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  expect(doc.objects).toHaveLength(6);
  return doc;
}

test("Pose seats 608 bearings, Makes the hinge, unwraps across ±180°, Spins a coupled gear, and keeps picking/glass/crossings", async ({ page }) => {
  test.setTimeout(180_000);
  fs.mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, {
    open: (request) => request.primitive
      ? primitiveSolid(request.primitive as PrimitiveSpec)
      : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] }),
    apply: (_req, parent) => parent,
  });
  await page.goto("/");
  await autoSliceOff(page);

  const doc = await modelBearingRigParts(page);
  const [housingObj, shaftObj, b1Obj, b2Obj, gearObj, nu204Obj] = doc.objects as [TestObject, TestObject, TestObject, TestObject, TestObject, TestObject];
  housingObj.name = "Housing";
  shaftObj.name = "Shaft";
  b1Obj.name = "Bearing 608";
  b2Obj.name = "Bearing 608 B";
  gearObj.name = "Coupled gear";
  nu204Obj.name = "Bearing NU204";
  const nuTree = nu204Obj.modelTree as { rootPrimitive?: Record<string, unknown> } | undefined;
  if (nuTree?.rootPrimitive) {
    nuTree.rootPrimitive.rolling = "roller";
    nuTree.rootPrimitive.nominal = "NU204";
    nuTree.rootPrimitive.form = "nu";
    delete nuTree.rootPrimitive.bore;
    delete nuTree.rootPrimitive.diameter;
    delete nuTree.rootPrimitive.height;
    delete nuTree.rootPrimitive.elementCount;
    delete nuTree.rootPrimitive.elementDiameter;
    delete nuTree.rootPrimitive.shields;
  }

  // Place Housing away from bearings (at x = -40) so initially nothing clashes;
  // Bearing 608 at z = 2, Bearing 608 B at z = 20, Bearing NU204 at z = -24, Shaft coaxial at z = 0 (unjointed!), Coupled gear at x = 70.
  const members: Member[] = [
    { object: housingObj.id, parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: shaftObj.id, parent: housingObj.id, offset: [40, 0, 0], turn: [0, 0, 0] },
    { object: b1Obj.id, parent: housingObj.id, offset: [40, 0, 2], turn: [0, 0, 0] },
    { object: b2Obj.id, parent: housingObj.id, offset: [40, 0, 20], turn: [0, 0, 0] },
    {
      object: gearObj.id,
      parent: housingObj.id,
      offset: [70, 0, 5],
      turn: [0, 0, 0],
      joint: { kind: "hinge", pivot: [0, 0, 3], axis: [0, 0, 1], angle: 0 },
    },
    { object: nu204Obj.id, parent: housingObj.id, offset: [40, 0, -24], turn: [0, 0, 0] },
  ];
  const assembly = { id: "asm_1", name: "Spindle", members };
  const solved = solveAssembly(assembly, () => undefined).poses;
  for (const obj of doc.objects) obj.modelPose = solved.get(obj.id);
  doc.assemblies = [assembly];

  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "spindle-bearings.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();

  const panel = page.locator("#posePanel");
  const canvas = page.locator("#pose");
  await expect(panel).toBeVisible();

  const readBearings = () => page.evaluate(() => (window as unknown as { __limePoseBearings?: Record<string, DebugBearingRow> }).__limePoseBearings ?? {});

  // 1. Joint tool → Seat a bearing: disabled on Housing with §6 Q4 sentence
  await panel.locator(`[data-object='${housingObj.id}']`).click();
  await page.locator("[data-pose-tool='joint']").click();
  const section = panel.locator("[data-pose-bearing='seat-section']");
  await expect(section).toContainText("Seat a bearing");
  await expect(section.locator("[data-pose-bearing-hint]")).toHaveText("Housing is not a bearing: make one with New solid → Part → Ball bearing.");

  // Select Bearing 608, seat it on Shaft, and capture dark 1440×1000 screenshot of the Seat a bearing section
  await panel.locator(`[data-object='${b1Obj.id}']`).click();
  await section.locator("[data-pose-bearing-inner]").selectOption(shaftObj.id);
  await section.locator("[data-pose-action='commit-bearing-seat']").click();
  await expect(section.locator("[data-pose-bearing-readout]")).toContainText("Cage 0.37× · BPFO 2.57× · BPFI 4.43×");
  await expect(section.locator("[data-pose-action='bearing-make-hinge']")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "seat-a-bearing.png") });

  // 2. Make the hinge, then Ctrl+Z undoes Make the hinge & seat, and Ctrl+Shift+Z restores both
  await section.locator("[data-pose-action='bearing-make-hinge']").click();
  await expect(section.locator("[data-pose-action='bearing-make-hinge']")).toHaveCount(0);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(section.locator("[data-pose-action='bearing-make-hinge']")).toBeVisible();

  await page.keyboard.press("Control+z");
  await expect.poll(async () => Object.keys(await readBearings()).length).toBe(0);

  await page.keyboard.press("Control+Shift+z");
  await expect.poll(async () => Object.keys(await readBearings()).length).toBe(1);
  await page.keyboard.press("Control+Shift+z");
  await expect(section.locator("[data-pose-action='bearing-make-hinge']")).toHaveCount(0);

  // 3. Turn the shaft to 100°, check cage angle = 0.3677 × 100 within 0.1°, then step across ±180° (no jump)
  await panel.locator(`[data-object='${shaftObj.id}']`).click();
  const angleInput = panel.locator("input[data-pose-field='angle']");
  await expect(angleInput).toBeVisible();

  const setShaftAngle = async (deg: number) => {
    await angleInput.fill(String(deg));
    await angleInput.dispatchEvent("change");
  };

  await setShaftAngle(100);
  await expect.poll(async () => {
    const b = Object.values(await readBearings())[0];
    return b ? Math.abs(b.cageAngleDeg - kin608.cageRatioInner * 100) : 999;
  }).toBeLessThan(0.1);

  for (const deg of [170, 190, 370, 400]) {
    await setShaftAngle(deg);
    await expect.poll(async () => {
      const b = Object.values(await readBearings())[0];
      return b ? Math.abs(b.cageAngleDeg - kin608.cageRatioInner * deg) : 999;
    }).toBeLessThan(0.1);
  }

  // 4. Seat second bearing (Bearing 608 B) on the same shaft and verify both turn together
  await panel.locator(`[data-object='${b2Obj.id}']`).click();
  await section.locator("[data-pose-bearing-inner]").selectOption(shaftObj.id);
  await section.locator("[data-pose-action='commit-bearing-seat']").click();
  await expect.poll(async () => Object.keys(await readBearings()).length).toBe(2);

  await panel.locator(`[data-object='${shaftObj.id}']`).click();
  await setShaftAngle(200);
  await expect.poll(async () => {
    const rows = Object.values(await readBearings());
    return rows.length === 2 && rows.every((r) => Math.abs(r.cageAngleDeg - kin608.cageRatioInner * 200) < 0.1);
  }).toBe(true);

  // 5. Couple Shaft -> Coupled gear (ratio -0.5), Spin at 60 RPM, verify coupled gear turns, Stop restores shaft
  const couplings = panel.locator("[data-pose-couplings]");
  await couplings.getByLabel("Other part").selectOption({ label: "Coupled gear" });
  await couplings.getByLabel("Kind", { exact: true }).selectOption("ratio");
  await couplings.getByLabel("Ratio", { exact: true }).fill("-0.5");
  await couplings.getByRole("button", { name: "Couple", exact: true }).click();
  await expect(panel.locator("[data-pose-couple-note]")).toContainText("Coupled");

  const posedBeforeSpin = (await canvas.getAttribute("data-posed")) ?? "";
  const gearBoxOf = (posed: string) => posed.split(" ").find((row) => row.startsWith(`${gearObj.id}:`)) ?? "";
  const gearBefore = gearBoxOf(posedBeforeSpin);

  // Spin at 120 RPM (0.5 s/rev) so we cross a full loop restart quickly and verify zero jump in cageAngleDeg
  const spinRpmInput = panel.locator("[data-pose-spin-rpm]").first();
  await spinRpmInput.fill("120");
  await spinRpmInput.dispatchEvent("change");
  await panel.locator("[data-pose-action='spin']").first().click();

  // Sample __limePoseBearings across a loop restart (from 200° past 560° = 200° + 360°):
  // cageAngleDeg must advance monotonically with zero backward snap at the wrap.
  let prevCage = kin608.cageRatioInner * 200;
  let sawGearMove = false;
  await expect.poll(async () => {
    const nowPosed = (await canvas.getAttribute("data-posed")) ?? "";
    if (gearBoxOf(nowPosed) !== gearBefore) sawGearMove = true;
    const rows = Object.values(await readBearings());
    const b0 = rows[0];
    if (!b0) return false;
    expect(b0.cageAngleDeg).toBeGreaterThanOrEqual(prevCage - 1e-6);
    prevCage = b0.cageAngleDeg;
    return sawGearMove && b0.innerAngleDeg > 600;
  }, { intervals: [30], timeout: 10_000 }).toBe(true);

  // Stop spin restores the shaft back to 200° and saves nothing
  await panel.locator("[data-pose-action='spin-stop']").first().click();
  await expect.poll(async () => {
    const rows = Object.values(await readBearings());
    return rows.length === 2 && rows.every((r) => Math.abs(r.innerAngleDeg - 200) < 0.1);
  }).toBe(true);

  // 6. Glass, picking, selection look/outline, and crossing check on the seated bearing
  await panel.locator(`[data-object='${b1Obj.id}']`).click();
  await panel.locator(`[data-pose-glass='${b1Obj.id}']`).check();
  await expect(canvas).toHaveAttribute("data-glass", new RegExp(b1Obj.id));
  await panel.locator(`[data-pose-glass='${b1Obj.id}']`).uncheck();

  // Pick Bearing 608 in the 3D viewport (verifying raycast + selection look on the bearing rig)
  await page.locator("[data-pose-tool='select']").click();
  await panel.locator(`[data-object='${housingObj.id}']`).click();
  await canvas.evaluate((el, spec) => {
    delete el.dataset.cameraFrom;
    el.dataset.lookDist = "70";
    el.dataset.lookLocal = spec.point;
    el.dataset.projectLocal = spec.point;
    el.dataset.lookFrom = spec.from;
  }, { point: `${b1Obj.id}:0,11,3.5`, from: "0,1,0" });
  await expect(canvas).toHaveAttribute("data-camera-from", "0,1,0");
  const projected = await settled(canvas, "data-projected");
  const pt = projected.split(" ").find((row) => row.startsWith(`${b1Obj.id}:`))!.slice(b1Obj.id.length + 1).split(",").map(Number);
  // Hover first (exercises hover outline), then click to pick
  await page.mouse.move(pt[0]!, pt[1]!);
  await page.mouse.click(pt[0]!, pt[1]!);
  await expect(canvas).toHaveAttribute("data-picked", b1Obj.id);
  await expect(canvas).toHaveAttribute("data-selected", b1Obj.id);
  await expect(canvas).toHaveAttribute("data-looks", new RegExp(`${b1Obj.id}:selected`));

  // Move Bearing 608 B onto Bearing 608 and inspect the overlap without changing selection.
  await panel.locator(`[data-object='${b2Obj.id}']`).click();
  await page.locator("[data-pose-tool='move']").click();
  const dzInput = panel.locator("#poseMoveZ");
  await dzInput.fill("2");
  await dzInput.dispatchEvent("change");
  const collisions = panel.getByRole("group", { name: "Collisions", exact: true });
  await collisions.getByRole("button", { name: "Check" }).click();
  await collisions.getByRole("button", { name: "Review" }).click();
  const review = page.getByRole("dialog", { name: "Collision review" });
  const bearings = review.locator(`[data-collision-pair~="${b1Obj.id}"][data-collision-pair~="${b2Obj.id}"]`);
  await bearings.click();
  await expect(canvas).toHaveAttribute("data-collision-pair", new RegExp(b1Obj.id));
  await expect(canvas).toHaveAttribute("data-selected", b2Obj.id);
  await review.getByRole("button", { name: "Close" }).click();

  // 7. Cylindrical roller bearing (NU204): seat on Shaft, verify Cage 0.39× readout, and Turn drag
  await page.locator("[data-pose-tool='joint']").click();
  await panel.locator(`[data-object='${nu204Obj.id}']`).click();
  await section.locator("[data-pose-bearing-inner]").selectOption(shaftObj.id);
  await section.locator("[data-pose-action='commit-bearing-seat']").click();
  await expect(section.locator("[data-pose-bearing-readout]")).toContainText("Cage 0.39×");
  const findNu204 = async () => Object.values(await readBearings()).find((r) => r.bearing === nu204Obj.id);
  await expect.poll(async () => Boolean(await findNu204())).toBe(true);

  const nuBefore = (await findNu204())!;
  await panel.locator(`[data-object='${shaftObj.id}']`).click();
  await dragRing(page);
  await expect.poll(async () => {
    const nuAfter = await findNu204();
    if (!nuAfter) return false;
    const moved = Math.abs(nuAfter.innerAngleDeg - nuBefore.innerAngleDeg) > 5;
    const ratioOk = Math.abs(nuAfter.cageAngleDeg - kinNu204.cageRatioInner * nuAfter.innerAngleDeg) < 0.1;
    return moved && ratioOk;
  }).toBe(true);
});


test("HK0810 seats on a hinged shaft and a Turn drag drives its needle cage", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", route => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: req => primitiveSolid(req.primitive as PrimitiveSpec), apply: (_req, parent) => parent });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="box"]').click();
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("bearing");
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="cylinder"]').click();
  await page.locator("#modelRadius").fill("3.8");
  await page.locator("#modelHeight").fill("30");
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  const [housing, bearing, shaft] = doc.objects as [TestObject, TestObject, TestObject];
  housing.name = "Housing"; bearing.name = "HK0810"; shaft.name = "Shaft";
  const tree = bearing.modelTree as { rootPrimitive: PrimitiveSpec };
  tree.rootPrimitive = { primitive: "part", partKind: "bearing", rolling: "needle", form: "hk", nominal: "HK0810", origin: [0,0,0], size: [0,0,0], radius: 0, height: 0, turn: [0,0,0] };
  const assembly = { id: "asm_1", name: "Needle spindle", members: [
    { object: housing.id, parent: null, offset: [0,0,0], turn: [0,0,0] },
    { object: bearing.id, parent: housing.id, offset: [40,0,0], turn: [0,0,0] },
    { object: shaft.id, parent: housing.id, offset: [40,0,0], turn: [0,0,0], joint: { kind: "hinge", pivot: [0,0,5], axis: [0,0,1], angle: 0 } },
  ] as Member[] };
  const poses = solveAssembly(assembly, () => undefined).poses;
  for (const obj of doc.objects) obj.modelPose = poses.get(obj.id);
  doc.assemblies = [assembly];
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "needle-spindle.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  await page.locator("[data-pose-tool='joint']").click();
  await panel.locator(`[data-object='${bearing.id}']`).click();
  const section = panel.locator("[data-pose-bearing='seat-section']");
  await section.locator("[data-pose-bearing-inner]").selectOption(shaft.id);
  await section.locator("[data-pose-action='commit-bearing-seat']").click();
  await expect(section.locator("[data-pose-bearing-readout]")).toContainText("Cage 0.42×");
  const readNeedle = () => page.evaluate((id) => Object.values((window as unknown as { __limePoseBearings?: Record<string, DebugBearingRow> }).__limePoseBearings ?? {}).find(row => row.bearing === id), bearing.id);
  await expect.poll(async () => Boolean(await readNeedle())).toBe(true);
  const before = (await readNeedle())!;
  await panel.locator(`[data-object='${shaft.id}']`).click();
  await dragRing(page);
  await expect.poll(async () => {
    const after = await readNeedle();
    return !!after && Math.abs(after.innerAngleDeg-before.innerAngleDeg)>5 && Math.abs(after.cageAngleDeg-0.4211*after.innerAngleDeg)<0.1;
  }).toBe(true);
  const after = (await readNeedle())!;
  console.log(`HK0810 Turn: inner ${after.innerAngleDeg.toFixed(6)}, cage ${after.cageAngleDeg.toFixed(6)}, expected ${(0.4211*after.innerAngleDeg).toFixed(6)}, error ${Math.abs(after.cageAngleDeg-0.4211*after.innerAngleDeg).toFixed(6)} deg`);
});
