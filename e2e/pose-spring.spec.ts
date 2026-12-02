/**
 * Spring milestone 4 (docs/plan-spring.md section 10, row 4): a spring is seated between two real parts through the
 * Joint tool's "Seat a spring" picks, the retainer's slide is dragged (the spring's length follows, and it stops at its
 * solid height with the sentence), and an animation that keys the slide past that stop plays clamped. The block and the
 * retainer are boxes made in Model, the spring a Part > Spring made in Model; only the link and the slide are written
 * into the project, as Pose's Link and Joint fields would write them.
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";
import { solveAssembly, type Member } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";

interface TestObject { id: string; name: string; modelPose?: Affine; [key: string]: unknown }
interface TestDocument { objects: TestObject[]; assemblies: { id: string; name: string; members: Member[] }[]; plugins?: Record<string, string>; [key: string]: unknown }

/** A primitive's solid with one face per flat side (by its triangles' normals), so a click reads the face it hit. */
function primitiveSolid(spec: PrimitiveSpec): MockSolid {
  const mesh = primitiveMesh(spec);
  const positions = [...mesh].map((value, i) => value + spec.origin[i % 3]!);
  const faceOf = new Map<string, number>();
  const faces: MockSolid["faces"] = [];
  const triangles: number[] = [];
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.slice(i, i + 9) as number[];
    const n = [(by! - ay!) * (cz! - az!) - (bz! - az!) * (cy! - ay!), (bz! - az!) * (cx! - ax!) - (bx! - ax!) * (cz! - az!), (bx! - ax!) * (cy! - ay!) - (by! - ay!) * (cx! - ax!)];
    const length = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
    const normal = n.map((v) => Math.round((v / length) * 1000) / 1000) as [number, number, number];
    // A spring's tube is one face; a box has six.
    const key = spec.primitive === "box" ? normal.join(",") : "tube";
    let face = faceOf.get(key);
    if (face === undefined) {
      face = faces.length;
      faceOf.set(key, face);
      faces.push({ id: face, areaMm2: 1, ...(spec.primitive === "box" ? { normal } : {}) });
    }
    triangles.push(face);
  }
  return { volumeMm3: 1000, positions, triangles, faces, edges: [] };
}

/** The scripted recipe runner: one animation keying the Retainer's slide from 0 to 15 mm, past the spring's stop. */
async function scriptAnimation(page: Page): Promise<void> {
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
          const msg = JSON.parse(String(args.line)) as { v?: number };
          if (msg.v === 1) { say({ id: 1, call: "rig", args: {}, at: { line: 2 } }); return null; }
          if (step++ === 0) {
            say({ id: 2, call: "animate", args: { fps: 4, keys: [{ t: 0, set: { Retainer: 0 } }, { t: 1, set: { Retainer: 15 } }] }, at: { line: 3 } });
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

/** Read an attribute until two reads in a row agree: the view has stopped moving. */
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

/**
 * The valve rig's three solids made in Model, then saved: the Block (40 x 40 x 10), the Retainer (30 x 30 x 4) and the
 * valve spring (1.8 mm wire, 15 mm mean diameter, 5 coils, closed and ground, 24 mm free: solid at 9.00 mm, 9.54 mm
 * minimum). The saved project comes back for the test to link.
 */
async function modelValveParts(page: Page): Promise<TestDocument> {
  await page.locator("#tabModel").click();
  const box = async (dx: number, dy: number, dz: number) => {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="box"]').click();
    await page.locator("#modelDx").fill(String(dx));
    await page.locator("#modelDy").fill(String(dy));
    await page.locator("#modelDz").fill(String(dz));
    await page.locator("#modelApply").click();
  };
  await box(40, 40, 10);
  await expect(page.locator("#objectList .obj")).toHaveCount(1);
  await box(30, 30, 4);
  await expect(page.locator("#objectList .obj")).toHaveCount(2);
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("spring");
  await page.locator("#modelPartWire").fill("1.8");
  await page.locator("#modelPartDiameter").fill("15");
  await page.locator("#modelPartCoils").fill("5");
  await page.locator("#modelPartEnds").selectOption("closed-ground");
  await page.locator("#modelPartFreeLength").fill("24");
  await page.locator("#modelApply").click();
  await expect(page.locator("#objectList .obj")).toHaveCount(3);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  expect(doc.objects).toHaveLength(3);
  return doc;
}

test("a spring seated through the Joint tool follows the slide drag, stops at its solid height, and plays clamped", async ({ page }) => {
  test.setTimeout(180_000);
  await scriptAnimation(page);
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

  // 1. Three solids made in Model (modelValveParts).
  // 2. The Retainer linked to the Block on a slide down its Z, its underside 21 mm over the Block's top. The spring is
  // in no assembly yet, standing aside.
  const doc = await modelValveParts(page);
  const [blockObj, retainerObj, springObj] = doc.objects as [TestObject, TestObject, TestObject];
  blockObj.name = "Block";
  retainerObj.name = "Retainer";
  springObj.name = "Valve spring";
  const members: Member[] = [
    { object: blockObj.id, parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: retainerObj.id, parent: blockObj.id, offset: [0, 0, 31], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 30 } },
  ];
  const assembly = { id: "asm_1", name: "Valve train", members };
  const solved = solveAssembly(assembly, () => undefined).poses;
  blockObj.modelPose = solved.get(blockObj.id);
  retainerObj.modelPose = solved.get(retainerObj.id);
  springObj.modelPose = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [80, 0, 0] };
  doc.assemblies = [assembly];
  const body = "fn main() {}\n", hash = createHash("sha256").update(body).digest("hex");
  doc.plugins = { [hash]: `//! ---\n//! plugin: valve-cycle\n//! title: Valve cycle\n//! kind: animation\n//! api: 1.8\n//! source-sha256: ${hash}\n//! params: []\n//! ---\n${body}` };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "valve-spring.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  const canvas = page.locator("#pose");
  await expect(panel).toBeVisible();
  await expect(canvas).not.toHaveAttribute("data-spring-lengths", /./);

  // 3. Seat it in the Joint tool: the from seat on the Block's top face, the to seat on the Retainer's underside, each
  // clicked on the part where the view shows it.
  // With the Block selected, the section is there, disabled, with its reason (plan section 7, question 4).
  await panel.locator(`[data-object='${blockObj.id}']`).click();
  await page.locator("[data-pose-tool='joint']").click();
  const section = panel.locator("[data-pose-spring='seat-section']");
  const commit = section.locator("[data-pose-action='commit-spring-seat']");
  await expect(section).toContainText("Seat a spring");
  await expect(commit).toHaveAttribute("aria-disabled", "true");
  // The plate has a spring part: the reason names it (not "make one"), in the tip and in a line under the heading, as
  // Close a loop explains itself, and the spring's name there is a button that selects it.
  await expect(commit).toHaveAttribute("title", "Block is not a spring: select Valve spring to seat it.");
  await expect(section.locator("[data-pose-spring-hint]")).toHaveText("Block is not a spring: select Valve spring to seat it.");
  await section.locator("[data-pose-spring-hint] [data-pose-action='select-spring']").click();
  await expect(panel.locator(`[data-object='${springObj.id}']`)).toHaveAttribute("aria-pressed", "true");
  await expect(commit).toHaveAttribute("aria-disabled", "true");
  await expect(commit).toHaveAttribute("title", "Pick both seat points.");
  const clickLocal = async (id: string, at: readonly number[], from: readonly number[]) => {
    await canvas.evaluate((el, spec) => {
      delete el.dataset.cameraFrom;
      el.dataset.lookDist = "90";
      el.dataset.lookLocal = spec.point;
      el.dataset.projectLocal = spec.point;
      el.dataset.lookFrom = spec.from;
    }, { point: `${id}:${at.join(",")}`, from: from.join(",") });
    await expect(canvas).toHaveAttribute("data-camera-from", from.join(","));
    // The camera eases onto the new view: click once the projected point has stopped moving.
    const projected = await settled(canvas, "data-projected");
    const [x, y] = projected.split(" ").find((row) => row.startsWith(`${id}:`))!.slice(id.length + 1).split(",").map(Number);
    await page.mouse.click(x!, y!);
  };
  await section.locator("[data-pose-action='spring-end'][data-spring-end='from']").click();
  await clickLocal(blockObj.id, [0, 0, 10], [1, 0, 0.3]);
  await expect(canvas).toHaveAttribute("data-spring-seat-point", `from:${blockObj.id}`);
  await expect(section).toContainText("From Block");
  await clickLocal(retainerObj.id, [0, 0, 0], [1, 0, -0.3]);
  await expect(canvas).toHaveAttribute("data-spring-seat-point", `to:${retainerObj.id}`);
  await expect(section).toContainText("To Retainer");
  await expect(canvas).toHaveAttribute("data-spring-seat-marks", "2");
  await expect(commit).not.toHaveAttribute("aria-disabled", "true");
  await commit.click();
  await expect(panel.locator("[data-pose-status]")).toContainText("Valve spring sits between Block and Retainer at 21.00 mm, 3.00 mm compressed (30.8 N in steel).");
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":21}`);
  const line = panel.locator("[data-pose-spring-line]");
  await expect(line).toContainText("21.00 mm (3.00 mm compressed), coil gap 3.99 mm, 11.46 mm travel left (solid at 9.00 mm), 30.8 N in steel.");
  // Square seats: no lean line.
  await expect(panel.locator("[data-pose-spring-lean]")).toHaveCount(0);
  // A seated spring has no joint: the Joint select and From contact stay, disabled, with the reason in tip and title,
  // and From contact's "is a hinge or a slide" line is not shown for it.
  const jointWhy = "Valve spring follows its seats: remove its seats to give it a joint.";
  for (const control of [panel.getByLabel("Joint kind"), panel.locator("[data-pose-action='from-contact']")]) {
    await expect(control).toHaveAttribute("aria-disabled", "true");
    await expect(control).toHaveAttribute("title", jointWhy);
    await expect(control).toHaveAttribute("data-tip", /\nValve spring follows its seats: remove its seats to give it a joint\.$/);
  }
  await expect(panel.locator("[data-pose-from-contact-note]")).toHaveCount(0);
  // aria-disabled keeps it focusable; a choice made anyway is refused with the same sentence and drops nothing.
  await panel.getByLabel("Joint kind").evaluate((el: HTMLSelectElement) => { el.value = "hinge"; el.dispatchEvent(new Event("change", { bubbles: true })); });
  await expect(panel.locator("[data-pose-status]")).toContainText(jointWhy);
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":21}`);

  // 4. Drag the Retainer's slide arrow down: the spring's length follows, then stops at its solid height with the
  // sentence, and the drag is one undo step.
  await panel.locator(`[data-object='${retainerObj.id}']`).click();
  await page.locator("[data-pose-tool='turn']").click();
  await canvas.evaluate((el) => { delete el.dataset.lookLocal; delete el.dataset.projectLocal; delete el.dataset.cameraFrom; el.dataset.lookFrom = "0,-1,0"; });
  await expect(canvas).toHaveAttribute("data-camera-from", "0,-1,0");
  await expect(canvas).toHaveAttribute("data-turn-kind", "slide");
  const handles = await settled(canvas, "data-turn-handles");
  const handle = handles.split(" ").find((row) => row.startsWith("0:"))!.slice(2).split(",").map(Number);
  const centre = (await canvas.getAttribute("data-turn-center"))!.split(",").map(Number);
  const dx = handle[0]! - centre[0]!, dy = handle[1]! - centre[1]!;
  const reach = Math.hypot(dx, dy) || 1;
  const lengths = new Set<string>();
  await page.mouse.move(handle[0]!, handle[1]!);
  await page.mouse.down();
  for (let i = 1; i <= 24; i += 1) {
    await page.mouse.move(handle[0]! + (dx / reach) * 30 * i, handle[1]! + (dy / reach) * 30 * i);
    lengths.add((await canvas.getAttribute("data-spring-lengths")) ?? "");
  }
  await page.mouse.up();
  expect(lengths.size, `the length followed the drag: ${[...lengths].join(" ")}`).toBeGreaterThan(3);
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":9}`);
  await expect(panel.locator("[data-pose-status]")).toContainText("Valve spring is solid at 9.00 mm: Retainer stops at 12.00 mm.");
  await expect(panel.getByLabel("Travel mm")).toHaveValue(/^(11\.99\d*|12)$/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":21}`);

  // 5. Play an animation keying the slide to 15 mm: the frames stop at the spring's solid height, and the line says
  // where, and from which frame.
  await page.locator("[data-pose-tool='select']").click();
  await page.locator("[data-pose-animation='choice']").selectOption("valve-cycle");
  await page.locator("[data-pose-action='animation-play']").click();
  await page.locator("#pluginTrust [data-choice='run']").click();
  await expect(page.locator("[data-pose-animation-frame]")).toBeVisible();
  await expect(panel.locator("[data-pose-status]")).toContainText(/Valve spring is solid at 9\.00 mm from frame \d: Retainer stops at 12\.00 mm\./);
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":9}`);
  fs.mkdirSync("test-results/spring-m4", { recursive: true });
  await page.screenshot({ path: "test-results/spring-m4/animation-at-stop.png" });

  // 6. The rail's nudge goes through the same stop: the Retainer nudged down 13 mm stops where the spring is solid, with
  // the sentence; the spring itself is not nudged off its seats.
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-pose-animation-frame]")).toHaveCount(0);
  await panel.locator(`[data-object='${retainerObj.id}']`).click();
  await page.locator("[data-pose-tool='move']").click();
  await expect(page.locator("#gizmoNudge")).toBeVisible();
  await page.evaluate(() => {
    const down = document.querySelector<HTMLButtonElement>('#gizmoNudge button[data-axis="z"][data-sign="-1"]');
    for (let i = 0; i < 130; i += 1) down?.click();
  });
  await expect(canvas).toHaveAttribute("data-spring-lengths", `{"${springObj.id}":9}`);
  await expect(panel.locator("[data-pose-status]")).toContainText("Valve spring is solid at 9.00 mm: Retainer stops short.");
  await panel.locator(`[data-object='${springObj.id}']`).click();
  const springBox = (await canvas.getAttribute("data-posed"))?.split(" ").find((row) => row.startsWith(`${springObj.id}:`));
  await page.locator('#gizmoNudge button[data-axis="x"][data-sign="1"]').click();
  await expect(panel.locator("[data-pose-status]")).toContainText("Valve spring follows its seats");
  expect((await canvas.getAttribute("data-posed"))?.split(" ").find((row) => row.startsWith(`${springObj.id}:`))).toBe(springBox);

  // 7. Model's "Use current length" copies the seated length into the typed print length: at the stop (9.004 mm) it is
  // rounded up to 9.01 mm, the first hundredth that prints, not down to 9.00, which Apply would refuse.
  await page.locator("#tabModel").click();
  await page.locator("#modelHistoryTree [role=treeitem]").first().locator(".mh-edit").click();
  const useCurrent = page.locator("#modelPartUseCurrentLength");
  await expect(useCurrent).not.toHaveAttribute("aria-disabled", "true");
  await expect(useCurrent).toHaveAttribute("data-tip", /9\.01 mm/);
  await useCurrent.click();
  await expect(page.locator("#modelPartPrintMode")).toHaveValue("typed");
  await expect(page.locator("#modelPartPrintLength")).toHaveValue("9.01");
  await expect(page.locator("#modelApply")).toBeEnabled();
});

/** The box of a binary STL's vertices. */
function stlBox(bytes: Uint8Array): { min: number[]; max: number[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t += 1) {
    for (let v = 0; v < 3; v += 1) {
      for (let a = 0; a < 3; a += 1) {
        const value = view.getFloat32(84 + t * 50 + 12 + v * 12 + a * 4, true);
        min[a] = Math.min(min[a]!, value);
        max[a] = Math.max(max[a]!, value);
      }
    }
  }
  return { min, max };
}

/**
 * Spring milestone 5 in the window (M5 review, item 1): the Export dialog writes an assembly with a seated spring. The
 * STEP builds the spring from its numbers at its seated length in a history of its own, hands that history to the
 * export and closes it after; a mesh export takes that build's mesh where the spring stands; a spring whose seats a
 * project left closer than its stop is written at its stop, with the sentence; a spring that does not build stops the
 * export with a sentence and its history is closed. The engine is the tree mock: it answers each spring build with the
 * spring mesher's mesh at the length asked, and its STEP is a stand-in. What the real kernel's solid and STEP hold is
 * proven in mcp/pose-export.test.ts (section 10) on Open CASCADE.
 */
test("the Export dialog writes a seated spring at its length, a blocked one at its stop, and closes its builds", async ({ page }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  let refuseSprings = false;
  const tree = await mockModelTree(page, {
    open: (request) => {
      const primitive = request.primitive as (PrimitiveSpec & { partKind?: string }) | undefined;
      if (refuseSprings && primitive?.partKind === "spring") return { error: "The sweep failed." };
      return primitive ? primitiveSolid(primitive) : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] });
    },
    apply: (_req, parent) => parent,
  });
  await page.goto("/");
  await autoSliceOff(page);
  const doc = await modelValveParts(page);
  const [blockObj, retainerObj, springObj] = doc.objects as [TestObject, TestObject, TestObject];
  blockObj.name = "Block";
  retainerObj.name = "Retainer";
  springObj.name = "Valve spring";

  /** The rig with the Retainer's underside `gap` mm over the Block's top, the spring seated between the two. */
  const load = async (gap: number) => {
    const members: Member[] = [
      { object: blockObj.id, parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: retainerObj.id, parent: blockObj.id, offset: [0, 0, 10 + gap], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 30 } },
      { object: springObj.id, parent: blockObj.id, offset: [0, 0, 10], turn: [0, 0, 0] },
    ];
    const assembly = { id: "asm_1", name: "Valve train", members, springs: [{ id: "spr_1", spring: springObj.id, from: { member: blockObj.id, at: [0, 0, 10] }, to: { member: retainerObj.id, at: [0, 0, 0] } }] };
    const solved = solveAssembly(assembly, () => undefined).poses;
    for (const obj of [blockObj, retainerObj, springObj]) obj.modelPose = solved.get(obj.id);
    doc.assemblies = [assembly];
    await page.reload();
    await page.locator("#projectFile").setInputFiles({ name: "valve-export.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
    await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
    await page.locator(`#objectList [data-plate-select='${blockObj.id}']`).click();
  };
  const exportAs = async (format: "step" | "stl") => {
    await page.keyboard.press("Control+Shift+E");
    const dlg = page.locator("[data-export-dialog]");
    await expect(dlg).toBeVisible();
    await expect(dlg.locator("[data-export='scope']")).toHaveValue("assembly");
    await dlg.locator("[data-pose-export='format']").selectOption(format);
    if (format === "stl") await dlg.locator("[data-pose-export='stl']").selectOption("each");
    return dlg;
  };
  const springOpens = () => tree.of("open").filter((request) => (request.primitive as { partKind?: string } | undefined)?.partKind === "spring" && /^pose-spring-at-/.test(String(request.key)));
  // The app numbers its spring histories from 1 again after a reload, so a close counts only after the export began.
  let callsBefore = 0;
  const closed = (key: string) => tree.calls.slice(callsBefore).some((request) => request.call === "close" && request.key === key);
  const toasts = page.locator("#toasts");
  const seatedLine = "Seated springs are written at the length their seats give them here; a part export and the print layout keep the print length.";

  // 1. Seated at 21 mm: the STEP builds the spring at 21 mm, hands that history to the export, and closes it.
  await load(21);
  let opensBefore = springOpens().length;
  let exportsBefore = tree.of("export").length;
  callsBefore = tree.calls.length;
  let dlg = await exportAs("step");
  const [step] = await Promise.all([page.waitForEvent("download"), dlg.locator("[data-pose-export-action='submit']").click()]);
  expect(step.suggestedFilename().endsWith(".step")).toBe(true);
  await expect(toasts).toContainText(seatedLine);
  const built = springOpens().slice(opensBefore);
  expect(built).toHaveLength(1);
  expect((built[0]!.primitive as { printLength?: number }).printLength).toBe(21);
  const sentStep = await tree.sent("export", exportsBefore);
  expect(JSON.stringify(sentStep)).toContain(String(built[0]!.key));
  await expect.poll(() => closed(String(built[0]!.key)), { message: "the spring's export history is closed" }).toBe(true);

  // 2. An STL for each member: the spring is that build's mesh, 21 mm tall, standing on the Block's top at its centre.
  opensBefore = springOpens().length;
  callsBefore = tree.calls.length;
  dlg = await exportAs("stl");
  const [zip] = await Promise.all([page.waitForEvent("download"), dlg.locator("[data-pose-export-action='submit']").click()]);
  await expect(toasts).toContainText(seatedLine);
  const files = unzipSync(new Uint8Array(fs.readFileSync((await zip.path())!)));
  const fileOf = (name: string) => files[Object.keys(files).find((key) => key.includes(name))!]!;
  const spring = stlBox(fileOf("Valve spring"));
  const block = stlBox(fileOf("Block"));
  expect(spring.max[2]! - spring.min[2]!).toBeCloseTo(21, 1);
  expect(spring.min[2]!).toBeCloseTo(block.max[2]!, 1);
  expect((spring.min[0]! + spring.max[0]!) / 2).toBeCloseTo((block.min[0]! + block.max[0]!) / 2, 1);
  expect((spring.min[1]! + spring.max[1]!) / 2).toBeCloseTo((block.min[1]! + block.max[1]!) / 2, 1);
  const meshBuilt = springOpens().slice(opensBefore);
  expect(meshBuilt).toHaveLength(1);
  await expect.poll(() => closed(String(meshBuilt[0]!.key))).toBe(true);

  // 3. A project whose Retainer stands 6 mm over the Block's top: the spring is written at its 9.00 mm stop, with the
  // sentence, in the STEP and in the STL.
  await load(6);
  const blockedLine = "Valve spring is solid at 9.00 mm: its seats stand 6.00 mm apart here, so it is exported at 9.00 mm and runs 3.00 mm into its seats.";
  opensBefore = springOpens().length;
  dlg = await exportAs("step");
  await Promise.all([page.waitForEvent("download"), dlg.locator("[data-pose-export-action='submit']").click()]);
  await expect(toasts).toContainText(blockedLine);
  const atStop = springOpens().slice(opensBefore);
  expect(atStop).toHaveLength(1);
  expect(Number((atStop[0]!.primitive as { printLength?: number }).printLength)).toBeCloseTo(9.004, 3);
  dlg = await exportAs("stl");
  const [blockedZip] = await Promise.all([page.waitForEvent("download"), dlg.locator("[data-pose-export-action='submit']").click()]);
  await expect(toasts).toContainText(blockedLine);
  const blockedFiles = unzipSync(new Uint8Array(fs.readFileSync((await blockedZip.path())!)));
  const blockedSpring = stlBox(blockedFiles[Object.keys(blockedFiles).find((key) => key.includes("Valve spring"))!]!);
  expect(blockedSpring.max[2]! - blockedSpring.min[2]!).toBeCloseTo(9, 1);

  // 4. A spring the engine cannot build stops the export with a sentence that names it, and its history is closed.
  await load(21);
  refuseSprings = true;
  opensBefore = springOpens().length;
  exportsBefore = tree.of("export").length;
  callsBefore = tree.calls.length;
  dlg = await exportAs("step");
  await dlg.locator("[data-pose-export-action='submit']").click();
  await expect(page.locator("#toasts .toast-error").last()).toContainText("Valve spring at 21.00 mm did not build");
  const refused = springOpens().slice(opensBefore);
  expect(refused).toHaveLength(1);
  await expect.poll(() => closed(String(refused[0]!.key)), { message: "the refused build's history is closed" }).toBe(true);
  expect(tree.of("export").length).toBe(exportsBefore);
});

test("a parameter that moves a seat past the spring's stop says so in the window, as model_params does over MCP", async ({ page }) => {
  test.setTimeout(120_000);
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, {
    open: (request) => {
      const primitive = request.primitive as PrimitiveSpec | undefined;
      return primitive ? primitiveSolid(primitive) : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] });
    },
    apply: (_req, parent) => parent,
  });
  await page.goto("/");
  await autoSliceOff(page);
  const doc = await modelValveParts(page);
  const [blockObj, retainerObj, springObj] = doc.objects as [TestObject, TestObject, TestObject];
  blockObj.name = "Block";
  retainerObj.name = "Retainer";
  springObj.name = "Valve spring";
  // The Retainer's height over the Block reads the parameter seat: 31 mm puts its underside 21 mm over the Block's top.
  const members: Member[] = [
    { object: blockObj.id, parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: retainerObj.id, parent: blockObj.id, offset: [0, 0, 31], turn: [0, 0, 0], exprs: { offset: [null, null, "seat"] } } as Member,
    { object: springObj.id, parent: blockObj.id, offset: [0, 0, 10], turn: [0, 0, 0] },
  ];
  const assembly = { id: "asm_1", name: "Valve train", members, springs: [{ id: "spr_1", spring: springObj.id, from: { member: blockObj.id, at: [0, 0, 10] }, to: { member: retainerObj.id, at: [0, 0, 0] } }] };
  const solved = solveAssembly(assembly, () => undefined).poses;
  for (const obj of [blockObj, retainerObj, springObj]) obj.modelPose = solved.get(obj.id);
  doc.assemblies = [assembly];
  doc.parameters = { seat: 31 };
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "valve-param.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1, { timeout: 15_000 });
  await page.locator(`#objectList [data-plate-select='${blockObj.id}']`).click();
  await page.locator("#tabModel").click();
  await page.keyboard.press("Control+Alt+p");
  await expect(page.locator("#modelParamsMain")).toBeVisible();
  const value = page.locator("#modelParams [data-param-value]").first();
  // seat 16: the Retainer's underside 6 mm over the Block's top, closer than the spring's 9 mm stop. The number is the
  // person's, so it stands, and the readout says what it did.
  await value.fill("16");
  await value.blur();
  await expect(page.locator("#modelReadout")).toContainText("Valve spring is solid at 9.00 mm: its seats now stand 6.00 mm apart.");
});
