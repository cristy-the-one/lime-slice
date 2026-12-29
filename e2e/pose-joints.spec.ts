import fs from "node:fs";
import path from "node:path";
import { partAction } from "./plate-rows";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { exportAssemblyFromPose, linkInPose } from "./link-in-pose";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { memberPose, type Member } from "../src/assembly.ts";
import { applyPose, type Affine } from "../src/model-space.ts";
import { settled } from "./settle";

interface TestObject { id: string; name: string; modelPose?: Affine; placement: unknown; [key: string]: unknown }
interface TestDocument { objects: TestObject[]; assemblies: { members: Member[] }[]; [key: string]: unknown }

const shots = process.env.LIME_SHOTS ?? path.join("test-results", "pose-joints");
async function downloadProject(page: Page): Promise<TestDocument> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await file.path())!, "utf8"));
}
async function setup(page: Page): Promise<{ knee: string; tip: string }> {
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
  const knee = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await page.locator("[data-plate-select='part']").click();
  await linkInPose(page, knee, "part");
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  const doc = await downloadProject(page);
  const source = doc.objects.find((row) => row.id === knee)!;
  const tip = "pose-tip";
  const identity: Affine["m"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  source.modelPose = { m: identity, t: [70, 0, 0] };
  doc.objects.push({ ...structuredClone(source), id: tip, name: "tip.stl", modelPose: { m: identity, t: [140, 0, 0] } });
  doc.assemblies[0]!.members = [
    { object: "part", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: knee, parent: "part", offset: [70, 0, 0], turn: [0, 0, 0] },
    { object: tip, parent: "part", offset: [140, 0, 0], turn: [0, 0, 0] },
  ];
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "joints.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  return { knee, tip };
}

function numbers(raw: string | null): [number, number] { const row = (raw ?? "").split(",").map(Number); return [row[0]!, row[1]!]; }

test("Link, type a hinge, turn its ring, undo and save the assembled pose", async ({ page }) => {
  const { knee, tip } = await setup(page);
  const panel = page.locator("#posePanel");
  await expect(panel).toBeVisible();
  await page.locator("[data-pose-tool='link']").click();
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.locator(`[data-object='${tip}']`).click();
  await expect(panel).toContainText("Parent: overhang_ledge");
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel).toContainText("Parent: calibration_cube");
  await panel.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(panel).toContainText("Parent: overhang_ledge");
  await panel.locator(`[data-object='${tip}']`).click();
  await panel.locator(`[data-object='${knee}']`).click();
  await expect(panel).toContainText("loop");
  await page.locator("[data-pose-tool='joint']").click();
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await panel.getByLabel("Pivot X mm").fill("1");
  await panel.getByLabel("Pivot X mm").press("Tab");
  await panel.getByLabel("Minimum °").fill("-20");
  await panel.getByLabel("Minimum °").press("Tab");
  await panel.getByLabel("Maximum °").fill("40");
  await panel.getByLabel("Maximum °").press("Tab");
  const before = await downloadProject(page);
  const oldKnee = before.assemblies[0]!.members.find((row) => row.object === knee)!;
  const oldTip = before.objects.find((row) => row.id === tip)!.modelPose!;
  const oldPivot = applyPose(memberPose(oldKnee), oldKnee.joint!.pivot);
  const printBefore = before.objects.map((row) => row.placement);
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='top']").click();
  // The camera changes at once; wait for the view to publish handles for the new camera.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:/);
  const handle = numbers((await canvas.getAttribute("data-turn-handles"))!.split(":")[1] ?? "");
  const centre = numbers(await canvas.getAttribute("data-turn-center"));
  const x = handle[0] - centre[0], y = handle[1] - centre[1];
  await page.mouse.move(...handle);
  await page.mouse.down();
  await page.mouse.move(centre[0] - y, centre[1] + x, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs(Number(await panel.getByLabel("Angle °").inputValue()))).toBeGreaterThan(5);
  const angle = Number(await panel.getByLabel("Angle °").inputValue());
  expect(angle).toBeGreaterThanOrEqual(-20.001);
  expect(angle).toBeLessThanOrEqual(40.001);
  const after = await downloadProject(page);
  const newKnee = after.assemblies[0]!.members.find((row) => row.object === knee)!;
  const newTip = after.objects.find((row) => row.id === tip)!.modelPose!;
  const newPivot = applyPose(memberPose(newKnee), newKnee.joint!.pivot);
  newPivot.forEach((v, i) => expect(v).toBeCloseTo(oldPivot[i]!, 6));
  expect(newTip.t).not.toEqual(oldTip.t);
  expect(after.objects.map((row) => row.placement)).toEqual(printBefore);
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "turn-joint.png") });
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel.getByLabel("Angle °")).toHaveValue("0");
  await panel.getByRole("button", { name: "Redo", exact: true }).click();
  await expect.poll(async () => Math.abs(Number(await panel.getByLabel("Angle °").inputValue()))).toBeGreaterThan(5);
  const posed = { name: "posed.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(after)) };
  const kneeListed = async () => {
    await page.locator(`#posePanel [data-object='${knee}']`).click();
    await expect(page.locator("html")).toHaveAttribute("data-stage", "pose");
    await expect.poll(async () => Math.abs(Number(await page.locator("#posePanel").getByLabel("Angle °").inputValue()))).toBeGreaterThan(5);
  };

  // Open, then Pose, while the file is still reading. adoptBytes used to switch to Prepare after
  // that click, and the knee never reached the panel (CI, main run 46140241987).
  await page.reload();
  const projectPack = /assets\/project-pack-[^/]*\.js$/;
  let releasePack = () => {};
  const packHeld = new Promise<void>((done) => { releasePack = done; });
  let packRequests = 0;
  await page.route(projectPack, async (route) => {
    packRequests += 1;
    await packHeld;
    await route.continue();
  });
  await page.locator("#projectFile").setInputFiles(posed);
  await expect.poll(() => packRequests).toBeGreaterThan(0);
  await page.locator("#tabPose").click();
  releasePack();
  await page.unroute(projectPack);
  await kneeListed();

  // Pose is already open when the same file is read.
  await page.reload();
  await page.locator("#tabPose").click();
  await page.locator("#projectFile").setInputFiles(posed);
  await kneeListed();
});


/** The tip fixed on the hinged knee, as a crank is on its shaft, seen from above. Where the tip's middle is on the page. */
async function crank(page: Page): Promise<{ knee: string; tip: string; at: { x: number; y: number } }> {
  const { knee, tip } = await setup(page);
  const panel = page.locator("#posePanel");
  await page.locator("[data-pose-tool='link']").click();
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.locator(`[data-object='${tip}']`).click();
  await page.locator("[data-pose-tool='joint']").click();
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await page.locator("[data-pose-view='top']").click();
  // With Move on, the view says where each part is drawn. The tip's body is the left half of its box.
  await page.locator("[data-pose-tool='move']").click();
  const canvas = page.locator("#pose");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(canvas).toHaveAttribute("data-screen", new RegExp(`${tip}:`));
  const box = (await canvas.boundingBox())!;
  const [left, top, width, height] = (await canvas.getAttribute("data-screen"))!.split(" ").find((part) => part.startsWith(`${tip}:`))!.split(":")[1]!.split(",").map(Number) as [number, number, number, number];
  const at = { x: box.x + left + width * 0.25, y: box.y + top + height / 2 };
  await page.locator("[data-pose-tool='select']").click();
  await page.mouse.click(at.x, at.y);
  await expect(canvas).toHaveAttribute("data-picked", tip);
  return { knee, tip, at };
}
const angleOf = async (page: Page, id: string) => {
  const joint = (await downloadProject(page)).assemblies[0]!.members.find((row) => row.object === id)!.joint;
  return joint?.kind === "hinge" ? joint.angle ?? 0 : Number.NaN;
};
const push = async (page: Page, at: { x: number; y: number }, by: [number, number], button: "left" | "right" = "left") => {
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button });
  await page.mouse.move(at.x + by[0], at.y + by[1], { steps: 5 });
};

test("Move pushes a part fixed on a hinged one: the hinge turns, and the part stays on it", async ({ page }) => {
  const { knee, tip, at } = await crank(page);
  const panel = page.locator("#posePanel");
  // Turn says what to do instead of turning nothing in silence.
  await expect(page.locator("#toolRail [data-pose-tool='turn']")).toHaveAttribute("data-tip", "Turn.\ntip.stl is fixed on overhang_ledge.stl: push it with Move (M), or pick overhang_ledge.stl.");
  await expect(panel.locator("[data-pose-mover]")).toHaveText("Fixed on overhang_ledge.stl, which turns.");
  await page.locator("[data-pose-tool='move']").click();
  await expect(panel.locator("[data-pose-move-by='push']")).toHaveAttribute("aria-pressed", "true");
  const before = await downloadProject(page);
  const row = (doc: TestDocument, id: string) => doc.assemblies[0]!.members.find((member) => member.object === id)!;
  await push(page, at, [0, -90]);
  await page.mouse.up();
  const after = await downloadProject(page);
  const turned = await angleOf(page, knee);
  expect(Math.abs(turned), "the push has turned the hinge").toBeGreaterThan(5);
  expect(row(after, tip), "and the tip is fixed on it as before").toEqual(row(before, tip));
  expect(after.objects.find((part) => part.id === tip)!.modelPose!.m).not.toEqual(before.objects.find((part) => part.id === tip)!.modelPose!.m);
  expect(after.objects.map((part) => part.placement), "the print layout stays").toEqual(before.objects.map((part) => part.placement));
  await expect(panel.locator("[data-pose-status]"), "a hand off the part is no news").toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect.poll(() => angleOf(page, knee), { message: "one step" }).toBe(0);
  // Undo frames the parts anew: look from above again.
  const again = async () => {
    await page.locator("[data-pose-view='top']").click();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  await again();

  // Esc in a push takes it back and stays in Move; the right button pushes too, so nothing leaves its joint by accident.
  await push(page, at, [0, -90]);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await again();
  expect(await angleOf(page, knee)).toBe(0);
  await expect(page.locator("#toolRail [data-pose-tool='move']")).toHaveAttribute("aria-pressed", "true");
  await push(page, at, [0, 90], "right");
  await page.mouse.up({ button: "right" });
  expect(Math.sign(await angleOf(page, knee)), "the other way").toBe(-Math.sign(turned));
  expect(row(await downloadProject(page), tip)).toEqual(row(before, tip));
});

test("Place beside Push takes a jointed part to another place, and its hinge stands still", async ({ page }) => {
  const { knee, tip, at } = await crank(page);
  const panel = page.locator("#posePanel");
  await page.locator("[data-pose-tool='move']").click();
  const row = (doc: TestDocument, id: string) => doc.assemblies[0]!.members.find((member) => member.object === id)!;
  const before = await downloadProject(page);
  await panel.locator("[data-pose-move-by='place']").click();
  await expect(panel.locator("[data-pose-move-by='place']")).toHaveAttribute("aria-pressed", "true");
  await push(page, at, [0, -60]);
  await page.mouse.up();
  const placed = await downloadProject(page);
  expect(await angleOf(page, knee)).toBe(0);
  expect(row(placed, tip).offset).not.toEqual(row(before, tip).offset);
  // The root is held by no joint: no choice, and a drag places it.
  await panel.locator("[data-object='part']").click();
  await expect(panel.locator("[data-pose-move-by]")).toHaveCount(0);
});

test("Reach starts at the joint that carries the grabbed part", async ({ page }) => {
  const { knee, tip, at } = await crank(page);
  await page.locator("[data-pose-tool='reach']").click();
  await push(page, at, [0, -90]);
  await page.mouse.up();
  expect(Math.abs(await angleOf(page, knee))).toBeGreaterThan(5);
  // Turn stays on when a part is picked that it cannot turn, and says so.
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${knee}']`).click();
  await page.locator("[data-pose-tool='turn']").click();
  await panel.locator(`[data-object='${tip}']`).click();
  await expect(panel.locator("[data-pose-status]")).toHaveText("Turn: tip.stl is fixed on overhang_ledge.stl: push it with Move (M), or pick overhang_ledge.stl.");
});

test("Make rest preserves the pose and shifts limits; ball joints offer three rings", async ({ page }) => {
  const { knee } = await setup(page);
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${knee}']`).click();
  await page.locator("[data-pose-tool='joint']").click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await panel.getByLabel("Minimum °").fill("-50"); await panel.getByLabel("Minimum °").press("Tab");
  await panel.getByLabel("Maximum °").fill("60"); await panel.getByLabel("Maximum °").press("Tab");
  await panel.getByLabel("Angle °").fill("30"); await panel.getByLabel("Angle °").press("Tab");
  const before = await downloadProject(page);
  await panel.getByRole("button", { name: "Make rest" }).click();
  await expect(panel.getByLabel("Angle °")).toHaveValue("0");
  await expect(panel.getByLabel("Minimum °")).toHaveValue("-80");
  await expect(panel.getByLabel("Maximum °")).toHaveValue("30");
  const after = await downloadProject(page);
  expect(after.objects.find((row) => row.id === knee)!.modelPose).toEqual(before.objects.find((row) => row.id === knee)!.modelPose);
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel.getByLabel("Angle °")).toHaveValue("30");
  await panel.getByRole("button", { name: "Rest", exact: true }).click();
  await expect(panel.getByLabel("Angle °")).toHaveValue("0");
  await panel.getByLabel("Joint kind").selectOption("ball");
  await panel.getByLabel("Cone °").fill("45"); await panel.getByLabel("Cone °").press("Tab");
  await page.locator("[data-pose-tool='turn']").click();
  await expect(page.locator("#pose")).toHaveAttribute("data-turn-handles", /0:.* 1:.* 2:/);
});


test("ball ring turns in its cone and Shift snaps a hinge", async ({ page }) => {
  const { knee } = await setup(page);
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='top']").click();
  // The camera changes at once; wait for the view to publish handles for the new camera.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:/);
  let handle = numbers((await canvas.getAttribute("data-turn-handles"))!.split(":")[1] ?? "");
  let centre = numbers(await canvas.getAttribute("data-turn-center"));
  let x = handle[0] - centre[0], y = handle[1] - centre[1];
  const theta = Math.PI / 10;
  await page.mouse.move(...handle); await page.mouse.down(); await page.keyboard.down("Shift");
  await page.mouse.move(centre[0] + x * Math.cos(theta) - y * Math.sin(theta), centre[1] + x * Math.sin(theta) + y * Math.cos(theta), { steps: 8 });
  await page.mouse.up(); await page.keyboard.up("Shift");
  const angle = Number(await panel.getByLabel("Angle °").inputValue());
  expect(Math.abs(angle)).toBeGreaterThan(5);
  // Shift snaps the hinge's angle itself to 15° (docs/plan-rotation-gizmo.md, decision D2).
  expect(angle / 15).toBeCloseTo(Math.round(angle / 15), 6);
  await panel.getByLabel("Joint kind").selectOption("ball");
  await panel.getByLabel("Cone °").fill("25"); await panel.getByLabel("Cone °").press("Tab");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:.* 1:.* 2:/);
  const badges = page.locator("#poseBody .ring-badge");
  await expect(badges).toHaveText(["X", "Y", "Z"]);
  // The frame is drawn, not written: the part's own cube glyph at the pivot, and no caption.
  const gizmo = page.locator("#poseBody .rotation-gizmo");
  await expect(gizmo).toHaveAttribute("data-frame", "part");
  await expect(page.locator(".ring-caption")).toHaveCount(0);
  const handles = (await canvas.getAttribute("data-turn-handles"))!.split(" ");
  handle = numbers(handles.find((entry) => entry.startsWith("2:"))!.slice(2));
  centre = numbers(await canvas.getAttribute("data-turn-center"));
  x = handle[0] - centre[0]; y = handle[1] - centre[1];
  // Start away from the crossings with the other two rings.
  const qx = (x - y) / Math.sqrt(2), qy = (x + y) / Math.sqrt(2);
  await page.mouse.move(centre[0] + qx, centre[1] + qy);
  await expect(canvas).toHaveAttribute("data-turn-hover", "2");
  const before = await downloadProject(page);
  await page.mouse.move(centre[0] + qx, centre[1] + qy); await page.mouse.down();
  await page.mouse.move(centre[0] - qy, centre[1] + qx, { steps: 12 }); await page.mouse.up();
  const after = await downloadProject(page);
  expect(after.objects.find((row) => row.id === knee)!.modelPose).not.toEqual(before.objects.find((row) => row.id === knee)!.modelPose);
  const joint = after.assemblies[0]!.members.find((row) => row.object === knee)?.joint;
  expect(joint?.kind).toBe("ball");
  expect(joint?.kind === "ball" ? joint.cone : undefined).toBe(25);
  // From Top the X ring is edge-on. Its labelled grip is still draggable.
  const grip = await badges.first().boundingBox();
  if (!grip) throw new Error("Missing X grip");
  const cx = grip.x + grip.width / 2, cy = grip.y + grip.height / 2;
  await page.mouse.move(cx, cy);
  await expect(canvas).toHaveAttribute("data-turn-hover", "0");
  await page.mouse.down();
  await expect(canvas).toHaveAttribute("data-turn-active", "0");
  await page.mouse.move(cx + 18, cy + 18, { steps: 4 });
  await page.mouse.up();
  const tilted = await downloadProject(page);
  expect(tilted.objects.find((row) => row.id === knee)!.modelPose).not.toEqual(after.objects.find((row) => row.id === knee)!.modelPose);
  await page.locator("[data-pose-view='iso']").click();
  await settled(page);
  const yGrip = await badges.nth(1).boundingBox();
  if (!yGrip) throw new Error("Missing Y grip");
  await page.mouse.move(yGrip.x + yGrip.width / 2, yGrip.y + yGrip.height / 2);
  await expect(canvas).toHaveAttribute("data-turn-hover", "1");
  await expect(page.locator("#poseBody .ring-axis")).toBeVisible();
  await page.locator("[data-pose-tool='select']").click();
  await expect(gizmo).toBeHidden();
});

test("a hinge ring keeps one screen size as the camera zooms out and in, as a ball's rings do", async ({ page }) => {
  const { knee } = await setup(page);
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await page.locator("[data-pose-tool='turn']").click();
  // From Top the hinge's Z ring faces the camera, so its handle's distance from the centre is its radius on screen.
  await page.locator("[data-pose-view='top']").click();
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-turn-handles", /0:/);
  const box = (await canvas.boundingBox())!;
  const limit = Math.min(230, Math.min(box.width, box.height) * 0.34);
  const least = Math.min(96, limit);
  const radius = async () => {
    const handle = numbers((await canvas.getAttribute("data-turn-handles"))!.split(":")[1] ?? "");
    const centre = numbers(await canvas.getAttribute("data-turn-center"));
    return Math.hypot(handle[0] - centre[0], handle[1] - centre[1]);
  };
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 400);
  await settled(page);
  await expect.poll(radius, { message: "zoomed out, the ring stays big enough to grab" }).toBeGreaterThan(least - 1);
  for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -400);
  await settled(page);
  await expect.poll(radius, { message: "zoomed in, the ring stays inside the view" }).toBeLessThan(limit + 1);
});


test("posing and undo leave a current slice current", async ({ page }) => {
  const { knee } = await setup(page);
  await page.locator(`#posePanel [data-object='${knee}']`).click();
  await page.locator("#tabPrepare").click();
  const cube = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8"));
  await page.route("**/api/slice", (route) => route.fulfill({ json: cube }));
  await page.locator("#slice").click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  await panel.getByLabel("Joint kind").selectOption("hinge");
  await panel.getByLabel("Angle °").fill("30"); await panel.getByLabel("Angle °").press("Tab");
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
});

test("Joint Shift-click snaps a mesh pivot and undo restores its joint", async ({ page }) => {
  const { knee } = await setup(page);
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${knee}']`).click();
  await page.locator("[data-pose-tool='reach']").click();
  const canvas = page.locator("#pose");
  await expect(canvas).toHaveAttribute("data-reach-points", new RegExp(`${knee}:`));
  const entry = (await canvas.getAttribute("data-reach-points"))!.split(" ").find((row) => row.startsWith(`${knee}:`))!;
  const [x, y] = entry.split(":")[1]!.split(",").map(Number);
  await page.locator("[data-pose-tool='joint']").click();
  await page.keyboard.down("Shift");
  await page.mouse.click(x!, y!);
  await page.keyboard.up("Shift");
  await expect(panel).toContainText("Pivot snapped");
  await expect(panel.getByLabel("Joint kind")).toHaveValue("hinge");
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel.getByLabel("Joint kind")).toHaveValue("none");
});


test("Joint reads a cylindrical hole from a solid and keeps its print placement", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  const positions: number[] = [], triangles: number[] = [];
  const add = (face: number, a: number[], b: number[], c: number[]) => { positions.push(...a, ...b, ...c); triangles.push(face); };
  const n = 32;
  for (let i = 0; i < n; i++) {
    const a = 2 * Math.PI * i / n, b = 2 * Math.PI * (i + 1) / n;
    const v = (r: number, t: number, z: number) => [r * Math.cos(t), r * Math.sin(t), z];
    const ia = v(5, a, 0), ib = v(5, b, 0), it = v(5, a, 50), jt = v(5, b, 50);
    const oa = v(10, a, 0), ob = v(10, b, 0), ot = v(10, a, 50), pt = v(10, b, 50);
    add(0, ia, it, jt); add(0, ia, jt, ib);
    add(1, oa, ob, pt); add(1, oa, pt, ot);
    add(2, it, ot, pt); add(2, it, pt, jt);
    add(2, ia, ob, oa); add(2, ia, ib, ob);
  }
  const solid: MockSolid = { volumeMm3: 11780, positions, triangles, faces: [
    { id: 0, areaMm2: 1570, surface: "cylinder", radiusMm: 5, axisPoint: [0, 0, 0], axis: [0, 0, 1] },
    { id: 1, areaMm2: 3140, surface: "cylinder", radiusMm: 10, axisPoint: [0, 0, 0], axis: [0, 0, 1] },
    { id: 2, areaMm2: 471 },
  ], edges: [] };
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions, seatMm: 0 } }));
  await mockModelTree(page, { open: () => solid });
  await page.route("**/api/model/tree", async (route) => {
    // Kept: test data, a slow engine's answer to open, not a wait on the page.
    if (route.request().postDataJSON()?.call === "open") await new Promise((resolve) => setTimeout(resolve, 350));
    await route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/"); await autoSliceOff(page);
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
  await page.locator("#plateAddFile").setInputFiles({ name: "bore.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;") });
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  const child = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await page.locator("[data-plate-select='part']").click();
  await linkInPose(page, child, "part");
  const before = await downloadProject(page);
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel"), canvas = page.locator("#pose");
  await panel.locator(`[data-object='${child}']`).click();
  await page.locator("[data-pose-tool='reach']").click();
  await expect(canvas).toHaveAttribute("data-reach-points", new RegExp(`${child}:`));
  const entry = (await canvas.getAttribute("data-reach-points"))!.split(" ").find((row) => row.startsWith(`${child}:`))!;
  const [x, y] = entry.split(":")[1]!.split(",").map(Number);
  await page.locator("[data-pose-tool='joint']").click();
  await page.screenshot({ path: "test-results/pose-cylinder.png" });
  let found = false;
  for (const dy of [-160, -170, -180, -190, -200]) {
    for (const dx of [0, -10, 10, -20, 20]) {
      await panel.locator(`[data-object='${child}']`).click();
      await canvas.evaluate((el) => { delete el.dataset.jointFace; delete el.dataset.picked; });
      await page.mouse.click(x! + dx, y! + dy);
      const picked = await canvas.getAttribute("data-picked");
      if (picked !== child) continue;
      await expect.poll(() => canvas.getAttribute("data-joint-face"), { message: "wait for the modeler to identify the picked face" }).not.toBeNull();
      const face = await canvas.getAttribute("data-joint-face");
      if (face === "0") { found = true; break; }
      if (face === "1") await panel.getByRole("button", { name: "Undo", exact: true }).click();
    }
    if (found) break;
  }
  expect(found, "the visible bore wall is picked").toBe(true);
  await expect(panel).toContainText("Joint placed on the cylindrical face.");
  await expect(panel.getByLabel("Pivot Z mm")).toHaveValue("25");
  await expect(panel.getByLabel("Axis Z")).toHaveValue("1");
  const after = await downloadProject(page);
  expect(after.objects.map((row) => row.placement)).toEqual(before.objects.map((row) => row.placement));
  await panel.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(panel.getByLabel("Joint kind")).toHaveValue("none");
});

test("each Pose tool has its own icon and key, and the assembly exports as one STEP", async ({ page }) => {
  await setup(page);
  const rail = page.locator("#toolRail");
  const icon = (tool: string) => rail.locator(`[data-pose-tool='${tool}'] svg`).innerHTML();
  const icons = await Promise.all(["select", "turn", "reach", "joint", "link"].map(icon));
  expect(new Set(icons).size, "Select and Reach no longer share an icon").toBe(5);

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const [key, tool] of [["g", "reach"], ["j", "joint"], ["l", "link"], ["v", "select"]] as const) {
    await page.keyboard.press(key);
    await expect(rail.locator(`[data-pose-tool='${tool}']`), `${key} picks ${tool}`).toHaveAttribute("aria-pressed", "true");
  }
  // R picks Turn only for a part with a joint to turn; here it stays shut and its tip says why (docs/plan-rotation-gizmo.md R6).
  await page.keyboard.press("r");
  await expect(rail.locator("[data-pose-tool='turn']"), "r leaves Turn shut on a part with no joint").toHaveAttribute("aria-pressed", "false");
  await expect(rail.locator("[data-pose-tool='turn']")).toHaveAttribute("data-tip", /^Turn\.\n\S/);
  await expect(rail.locator("[data-pose-tool='select']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#posePanel")).not.toContainText("Choose the parent");

  // The parts here are meshes, so the export answers that a STEP assembly holds solids only: the button reached it.
  await exportAssemblyFromPose(page);
  const dialog = page.locator("dialog[open]");
  await dialog.locator("[data-pose-export='format']").selectOption("step");
  await dialog.locator("[data-pose-export-action='submit']").click();
  await expect(page.locator("body")).toContainText("a STEP assembly holds solids only");
  await settled(page);
  await page.screenshot({ path: path.join(shots, "pose-tools-step.png") });
});

test("Mass: the selected member's body, centre of gravity and hinge period, read-only", async ({ page }) => {
  const { knee } = await setup(page);
  const panel = page.locator("#posePanel");
  const mass = panel.locator("[data-pose-mass]");
  await panel.locator("[data-object='part']").click();
  // The root and both parts seated on it without a joint are one body: one mass, no hinge.
  await expect(mass).toContainText(/Body: calibration_cube_20mm\.stl, overhang_ledge[^,]*, tip\.stl/);
  await expect(mass).toContainText("solid at 1.24 g/cm³. A print with infill weighs less.");
  await expect(mass).toContainText("Centre of gravity (model):");
  await expect(mass).not.toContainText("Period");
  await page.locator("[data-pose-tool='joint']").click();
  await panel.locator(`[data-object='${knee}']`).click();
  await panel.getByLabel("Joint kind").selectOption("hinge");
  for (const [label, value] of [["Pivot Z mm", "60"], ["Axis X", "1"], ["Axis Z", "0"]] as const) {
    await panel.getByLabel(label).fill(value);
    await panel.getByLabel(label).press("Tab");
  }
  // On its own hinge the part is its own body, with its inertia, lever arm and period about the hinge.
  await expect(mass).not.toContainText("Body:");
  await expect(mass).toContainText(/About the hinge: [\d,]+ g·mm², lever [\d.]+ mm/);
  await expect(mass).toContainText(/Period [\d.]+ s for small swings \(simple pendulum [\d.]+ mm\), gravity along −Z/);
  // A vertical hinge has no period, and says why.
  await panel.getByLabel("Axis Z").fill("1");
  await panel.getByLabel("Axis Z").press("Tab");
  await panel.getByLabel("Axis X").fill("0");
  await panel.getByLabel("Axis X").press("Tab");
  await expect(mass).toContainText("The axis is vertical, so gravity does not swing the part about it: there is no period.");
  await panel.locator("[data-object='part']").click();
  await expect(mass).toContainText("Body: calibration_cube_20mm.stl, tip.stl");
  await panel.screenshot({ path: path.join(shots, "pose-mass.png") });
  // A part of steel weighs as steel, and Mass says which part that is (docs/plan-build-wins.md, W3).
  const grams = async () => Number(/([\d.,]+) g, /.exec((await mass.textContent()) ?? "")?.[1]?.replace(",", ""));
  const printed = await grams();
  await page.locator("#tabPrepare").click();
  await (await partAction(page, "part", "material")).click();
  await page.locator("#partMaterialMenu [data-material='steel']").click();
  await page.locator("#tabPose").click();
  await expect(mass).toContainText("solid: calibration_cube_20mm.stl of steel (7.85 g/cm³); the rest of the filament (1.24 g/cm³). What is printed with infill weighs less.");
  // The 20 mm cube is 8 cm³, less its marks.
  expect((await grams()) - printed).toBeCloseTo(8 * (7.85 - 1.24), 0);
});

// Pose's code is a chunk of its own, fetched when the tab first opens. On a slow machine a press landed before it and
// was lost (CI, 2026-11-15: "g picks reach" twice, and a first Link click). The chunk is held back here to open that gap.
for (const [how, press] of [
  ["the G key", (page: Page) => page.keyboard.press("g")],
  ["a click on Reach", (page: Page) => page.locator("#toolRail [data-pose-tool='reach']").click()],
] as const) {
  test(`${how} picks the tool even before the Pose code has arrived`, async ({ page }) => {
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route(/assets\/pose-[^/]*\.js$/, async (route) => { await held; await route.continue(); });
    await page.goto("/");
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("[data-plate-id='part']")).toBeVisible();
    await page.locator("#tabPose").click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await press(page);
    await page.keyboard.press("t");
    await expect(page.locator("#pose"), "the Pose code is still on its way").not.toHaveAttribute("data-engine");
    release();
    await expect(page.locator("#toolRail [data-pose-tool='reach']")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#pose"), "T, pressed in the same gap, gives the top view").toHaveAttribute("data-camera-preset", "top");
    await expect(page.locator("#posePanel")).toContainText("Drag a point on a jointed part.");
  });
}

// Pose builds its panel again whenever something changes, also by itself: a late library read, an assistant's part. The
// Glass tick stands for those here: it is changed without touching the focus.
test("a number being typed in the panel stays through a redraw, and only what is entered is applied", async ({ page }) => {
  const { knee, tip } = await setup(page);
  await page.locator(`#posePanel [data-object="${knee}"]`).click();
  await page.locator("[data-pose-field='kind']").selectOption("slide");
  const travel = page.locator("[data-pose-field='travel']");
  await expect(travel).toHaveValue("0");
  const redraw = async () => {
    expect(await page.evaluate(() => {
      const before = document.querySelector("#posePanel [data-pose-action='rest']"), glass = document.querySelector<HTMLInputElement>("[data-pose-glass]")!;
      glass.checked = !glass.checked;
      glass.dispatchEvent(new Event("change", { bubbles: true }));
      return before !== document.querySelector("#posePanel [data-pose-action='rest']");
    }), "the panel was built again").toBe(true);
  };
  // Between the click and the first key.
  await travel.click();
  await redraw();
  await expect(travel).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("7");
  // And in the middle of the number: the 7 is not applied, and the rest still lands in the field.
  const stood = await page.locator("#pose").getAttribute("data-posed");
  await redraw();
  await expect(travel).toHaveValue("7");
  expect(await page.locator("#pose").getAttribute("data-posed"), "half a number moves nothing").toBe(stood);
  await page.keyboard.type(".5");
  await page.keyboard.press("Enter");
  await expect(travel).toHaveValue("7.5");
  await expect.poll(() => page.locator("#pose").getAttribute("data-posed")).not.toBe(stood);
  await expect(page.locator("[data-pose-field='travel']"), "one field, not two").toHaveCount(1);
  // A field deeper in the panel, in a box of its own.
  await page.locator("[data-pose-field='kind']").selectOption("hinge");
  const rpm = page.locator("[data-pose-spin-rpm]");
  await rpm.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("12");
  await redraw();
  await page.keyboard.type("0");
  await expect(rpm).toHaveValue("120");
  // A click on another part enters the number for this one, and picks the other: neither gets lost, nor mixed up.
  await page.locator(`#posePanel [data-object="${tip}"]`).click();
  await page.locator("[data-pose-field='kind']").selectOption("hinge");
  await page.locator(`#posePanel [data-object="${knee}"]`).click();
  const angle = page.locator("[data-pose-field='angle']");
  await angle.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("33");
  await page.locator(`#posePanel [data-object="${tip}"]`).click();
  await expect(page.locator("#pose")).toHaveAttribute("data-selected", tip);
  await expect(angle).toHaveValue("0");
  await page.locator(`#posePanel [data-object="${knee}"]`).click();
  await expect(angle).toHaveValue("33");
});
