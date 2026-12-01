import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";
import { solveAssembly, type Member, type SpringSeats } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";

interface TestObject {
  id: string;
  name: string;
  modelPose?: Affine;
  modelTree?: string;
  placement: unknown;
  [key: string]: unknown;
}
interface TestDocument {
  objects: TestObject[];
  assemblies: { id: string; name: string; members: Member[]; springs?: SpringSeats[] }[];
  [key: string]: unknown;
}

function primitiveSolid(spec: PrimitiveSpec): MockSolid {
  const mesh = primitiveMesh(spec);
  const positions = [...mesh].map((value, i) => value + spec.origin[i % 3]!);
  return {
    volumeMm3: 578,
    positions,
    triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0),
    faces: [{ id: 0, areaMm2: 0 }],
    edges: [],
  };
}

async function setup(page: Page) {
  await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, {
    open: (request) =>
      request.primitive
        ? primitiveSolid(request.primitive as PrimitiveSpec)
        : primitiveSolid({ primitive: "box", origin: [0, 0, 0], size: [20, 20, 10], radius: 0, height: 0, turn: [0, 0, 0] }),
    apply: (_req, parent) => parent,
  });
  await page.goto("/");
  await autoSliceOff(page);
}

test("seated spring updates length in Pose, warns below min, stops at solid height, undoes, and feeds Model Use current length", async ({ page }) => {
  await setup(page);

  // 1. Create a 5-coil valve spring in Model (wire 1.8, mean 15, closed-ground, free 24 mm -> solid 9.00, min 9.54)
  await page.locator("#tabModel").click();
  await page.locator("#modelToolNew").click();
  await page.locator('#modelPrim [data-kind="part"]').click();
  await page.locator("#modelPartKind").selectOption("spring");
  await page.locator("#modelPartWire").fill("1.8");
  await page.locator("#modelPartDiameter").fill("15");
  await page.locator("#modelPartCoils").fill("5");
  await page.locator("#modelPartEnds").selectOption("closed-ground");
  await page.locator("#modelPartFreeLength").fill("24");
  await page.locator("#modelApply").click();
  await expect(page.locator("#modelHistoryTree [role=treeitem]")).toHaveCount(1);

  // 2. Save project, add Block + sliding Retainer + seated spring into one assembly, reload it
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  const doc = JSON.parse(fs.readFileSync((await file.path())!, "utf8")) as TestDocument;
  const springObj = doc.objects[0]!;
  springObj.id = "spring";
  springObj.name = "Valve spring";

  const makeBoxObj = (id: string, name: string): TestObject => {
    const copy = structuredClone(springObj);
    copy.id = id;
    copy.name = name;
    delete copy.modelTree;
    return copy;
  };

  const members: Member[] = [
    { object: "block", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    {
      object: "retainer",
      parent: "block",
      offset: [0, 0, 31],
      turn: [0, 0, 0],
      joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], travel: 0, min: -10, max: 30 },
    },
    { object: "spring", parent: "block", offset: [0, 0, 10], turn: [0, 0, 0] },
  ];
  const springs: SpringSeats[] = [
    {
      id: "spr_1",
      spring: "spring",
      from: { member: "block", at: [0, 0, 10] },
      to: { member: "retainer", at: [0, 0, 0] },
      basis: { axis: [0, 0, 1], x: [1, 0, 0] },
    },
  ];
  const assembly = { id: "asm_1", name: "Valve train", members, springs };
  const solved = solveAssembly(assembly, () => undefined).poses;
  const blockObj = makeBoxObj("block", "Block");
  const retainerObj = makeBoxObj("retainer", "Retainer");
  blockObj.modelPose = solved.get("block");
  retainerObj.modelPose = solved.get("retainer");
  springObj.modelPose = solved.get("spring");
  doc.objects = [blockObj, retainerObj, springObj];
  doc.assemblies = [assembly];

  await page.reload();
  await autoSliceOff(page);
  await page.locator("#projectFile").setInputFiles({
    name: "valve-spring.lime",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);

  // 3. Enter Pose: spring is drawn at 21.00 mm (3.00 mm compressed)
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  const canvas = page.locator("#pose");
  await expect(panel).toBeVisible();
  await expect(canvas).toHaveAttribute("data-spring-lengths", '{"spring":21}');

  // Select spring and verify Pose panel status line
  await panel.locator("[data-object='spring']").click();
  const statusLine = panel.locator("[data-pose-spring-line]");
  await expect(statusLine).toContainText("21.00 mm (3.00 mm compressed)");
  await expect(statusLine).toContainText("coil gap 3.99 mm");
  await expect(statusLine).toContainText("11.46 mm travel left");
  await expect(statusLine).toContainText("30.8 N in steel");
  await expect(statusLine).not.toHaveClass(/warn-text/);

  // 4. Move Retainer slide to 11.7 mm -> spring closes to 9.30 mm (below min 9.54 mm -> amber warning)
  await panel.locator("[data-object='retainer']").click();
  const travelInput = panel.getByLabel("Travel mm");
  await travelInput.fill("11.7");
  await travelInput.press("Enter");
  await expect(canvas).toHaveAttribute("data-spring-lengths", '{"spring":9.3}');

  await panel.locator("[data-object='spring']").click();
  await expect(statusLine).toContainText("9.30 mm");
  await expect(statusLine).toContainText("below minimum working length 9.54 mm");
  await expect(statusLine).toHaveClass(/warn-text/);

  // 5. Move Retainer past solid height (15 mm) -> stops at 12.00 mm with plain sentence
  await panel.locator("[data-object='retainer']").click();
  await travelInput.fill("15");
  await travelInput.press("Enter");
  await expect(panel.locator("[data-pose-status]")).toContainText("Valve spring is solid at 9.00 mm: Retainer stops at 12.00 mm.");
  await expect(canvas).toHaveAttribute("data-spring-lengths", '{"spring":9}');

  // 6. Ctrl+Z restores the previous 9.30 mm pose
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect(canvas).toHaveAttribute("data-spring-lengths", '{"spring":9.3}');

  // 7. Remove seats and undo via Ctrl+Z
  await panel.locator("[data-object='spring']").click();
  await panel.locator('[data-pose-action="remove-spring-seats"]').click();
  await expect(canvas).not.toHaveAttribute("data-spring-lengths");
  await expect(panel.locator('[data-pose-spring="status"]')).toContainText("Not seated.");
  await page.keyboard.press("Control+z");
  await expect(canvas).toHaveAttribute("data-spring-lengths", '{"spring":9.3}');

  // 8. Switch to Model, edit the seated spring -> "Use current length" is enabled and copies 9.30 mm into Typed print length
  await panel.locator("[data-object='spring']").click();
  await page.locator("#tabModel").click();
  await page.locator("#modelHistoryTree [role=treeitem]").first().locator(".mh-edit").click();
  const useCurrent = page.locator("#modelPartUseCurrentLength");
  await expect(useCurrent).toBeVisible();
  await expect(useCurrent).not.toHaveAttribute("aria-disabled", "true");
  await expect(useCurrent).toHaveAttribute("data-tip", /9\.30 mm/);
  await useCurrent.click();
  await expect(page.locator("#modelPartPrintMode")).toHaveValue("typed");
  await expect(page.locator("#modelPartPrintLength")).toHaveValue("9.3");
});
