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

  // 1. Three solids made in Model: the Block (40 x 40 x 10), the Retainer (30 x 30 x 4) and the valve spring
  // (1.8 mm wire, 15 mm mean diameter, 5 coils, closed and ground, 24 mm free: solid at 9.00 mm, 9.54 mm minimum).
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

  // 2. The Retainer linked to the Block on a slide down its Z, its underside 21 mm over the Block's top. The spring is
  // in no assembly yet, standing aside.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  expect(doc.objects).toHaveLength(3);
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
  await expect(commit).toHaveAttribute("title", "Block is not a spring: make one with New solid → Part → Spring.");
  await panel.locator(`[data-object='${springObj.id}']`).click();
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
