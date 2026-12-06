import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import { primitiveMesh, type PrimitiveSpec } from "../src/model-primitive";
import { solveAssembly, type Assembly } from "../src/assembly.ts";
import { IDENTITY_POSE, type Affine } from "../src/model-space.ts";
import { resolveBearing } from "../src/model-bearing.ts";
import { solveBearings } from "../src/pose-bearings.ts";

interface ProjectObject {
  id: string;
  name: string;
  modelPose?: Affine;
  modelTree?: { rootPrimitive?: PrimitiveSpec };
}
interface Project { objects: ProjectObject[]; assemblies: Assembly[] }

function solid(spec: PrimitiveSpec): MockSolid {
  const positions = [...primitiveMesh(spec)].map((v, i) => v + spec.origin[i % 3]!);
  return { volumeMm3: 1000, positions, triangles: positions.filter((_, i) => i % 9 === 0).map(() => 0), faces: [{ id: 0, areaMm2: 1 }], edges: [] };
}
async function saved(page: Page): Promise<Project> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await file.path())!, "utf8"));
}

// M4's animated rig is a separate milestone. This exercises the real Pose hinge UI,
// saved needle seat and shared solver on the actual poses saved by the browser.
test("a seated HK0810 survives reopen and Pose turns with cage order (1-gamma)/2", async ({ page }) => {
  await page.route("**/api/health", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", route => route.fulfill({ status: 404, json: { error: "not found" } }));
  await mockModelTree(page, { open: req => solid(req.primitive as PrimitiveSpec), apply: (_req, parent) => parent });
  await page.goto("/");
  await autoSliceOff(page);
  await page.locator("#tabModel").click();
  // Create three real Model objects; replace the bearing's saved root with HK0810.
  for (let i = 0; i < 3; i++) {
    await page.locator("#modelToolNew").click();
    await page.locator('#modelPrim [data-kind="box"]').click();
    await page.locator("#modelApply").click();
    await expect(page.locator("#objectList .obj")).toHaveCount(i + 1);
  }
  const doc = await saved(page);
  const [housing, bearing, shaft] = doc.objects;
  housing!.name = "Housing";
  bearing!.name = "HK0810";
  shaft!.name = "Shaft";
  const root: PrimitiveSpec = { primitive: "part", partKind: "bearing", rolling: "needle", form: "hk", nominal: "HK0810", origin: [0, 0, 0], size: [0, 0, 0], radius: 0, height: 0, turn: [0, 0, 0] };
  bearing!.modelTree!.rootPrimitive = root;
  const asm: Assembly = {
    id: "asm_1", name: "Needle spindle",
    members: [
      { object: housing!.id, parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
      { object: bearing!.id, parent: housing!.id, offset: [40, 0, 0], turn: [0, 0, 0] },
      { object: shaft!.id, parent: housing!.id, offset: [40, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 5], axis: [0, 0, 1], angle: 0 } },
    ],
    bearings: [{ id: "brg_1", bearing: bearing!.id, inner: shaft!.id }],
  };
  const poses = solveAssembly(asm, () => IDENTITY_POSE).poses;
  for (const obj of doc.objects) obj.modelPose = poses.get(obj.id);
  doc.assemblies = [asm];
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "needle-spindle.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  const panel = page.locator("#posePanel");
  await panel.locator(`[data-object='${shaft!.id}']`).click();
  await page.locator("[data-pose-tool='joint']").click();
  for (const angle of [90, 190, 370]) {
    await panel.getByLabel("Angle °").fill(String(angle));
    await panel.getByLabel("Angle °").press("Tab");
    const after = await saved(page);
    expect(after.assemblies[0]!.bearings).toEqual(asm.bearings);
    const stored = after.objects.find(obj => obj.id === bearing!.id)!.modelTree!.rootPrimitive!;
    expect(stored).toMatchObject({ rolling: "needle", form: "hk", nominal: "HK0810" });
    const params = resolveBearing({ rolling: stored.rolling, form: stored.form, nominal: stored.nominal });
    if ("reason" in params) throw new Error(params.reason);
    const poseOf = (id: string) => after.objects.find(obj => obj.id === id)?.modelPose;
    const solved = solveBearings(after.assemblies[0]!, poseOf, id => id === bearing!.id ? params : null, id => id);
    expect(solved).toHaveLength(1);
    expect(solved[0]!.innerAngleDeg).toBeCloseTo(angle, 6);
    expect(Math.abs(solved[0]!.cageAngleDeg - (1 - 1.5 / 9.5) / 2 * angle)).toBeLessThan(0.1);
  }
});
