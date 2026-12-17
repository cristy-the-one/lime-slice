import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import { mockModelTree, type MockSolid } from "./model-tree-mock";
import type { Member } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";
import { previewStill, settled } from "./settle";
import { serveSliceJob } from "./serve-job";

/**
 * The one rotation gizmo (docs/plan-rotation-gizmo.md, section 10): for each use, its letters, its ring colours by pixel,
 * its frame glyph, the readout at the grip, a 15° snap, Esc and one undo. Step R1 is Pose Turn; step R2 adds the grabs,
 * Pose Move's right-drag and Prepare's Ctrl+right-drag; step R3 adds Prepare's Turn tool and default widget, on the
 * pivot, and one ring thickness on screen at every size; step R4 adds Model's Workplane, Set origin, Boolean and Split
 * rings, on their pivots, as gimbals; step R5 adds Preview's Section, two rings in the plane; step R6 adds Turn shown
 * disabled with its reason where it cannot run.
 */

interface TestObject { id: string; name: string; modelPose?: Affine; [key: string]: unknown }
interface TestDocument { objects: TestObject[]; assemblies: { members: Member[] }[]; [key: string]: unknown }

async function downloadProject(page: Page): Promise<TestDocument> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  return JSON.parse(fs.readFileSync((await file.path())!, "utf8"));
}

/** A cube and a ledge linked in one assembly, the ledge 70 mm along X, selected in Pose. Returns the ledge's id. */
async function posed(page: Page): Promise<string> {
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
  const ledge = (await page.locator("#prepare").getAttribute("data-plate-selected"))!;
  await page.locator("[data-plate-select='part']").click();
  await linkInPose(page, ledge, "part");
  const doc = await downloadProject(page);
  const identity: Affine["m"] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  doc.objects.find((row) => row.id === ledge)!.modelPose = { m: identity, t: [70, 0, 0] };
  doc.assemblies[0]!.members = [
    { object: "part", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] },
    { object: ledge, parent: "part", offset: [70, 0, 0], turn: [0, 0, 0] },
  ];
  await page.reload();
  await page.locator("#projectFile").setInputFiles({ name: "joints.lime", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  await page.locator("#tabPose").click();
  await page.locator(`#posePanel [data-object='${ledge}']`).click();
  return ledge;
}

const panel = (page: Page) => page.locator("#posePanel");
const canvas = (page: Page) => page.locator("#pose");
const gizmo = (page: Page) => page.locator("#poseBody .rotation-gizmo");
const readout = (page: Page) => page.locator("#poseBody .ring-readout");

async function field(page: Page, label: string, value: string) {
  const input = panel(page).getByLabel(label);
  await input.fill(value);
  await input.press("Tab");
}

/** Turn on, seen from the top: a hinge's ring and a ball's Z ring face the camera there. */
async function turnFromTop(page: Page, rings: number) {
  await page.locator("[data-pose-tool='turn']").click();
  await page.locator("[data-pose-view='top']").click();
  await settled(page);
  await expect(canvas(page)).toHaveAttribute("data-turn-handles", rings === 3 ? /0:.* 1:.* 2:/ : /0:/);
}

function numbers(raw: string | null | undefined): [number, number] { const row = (raw ?? "").split(",").map(Number); return [row[0]!, row[1]!]; }
/** A point on ring `axis`, its angle-0 point turned `deg` on screen about the pivot. */
async function onRing(page: Page, axis: number, deg: number): Promise<[number, number]> {
  const handles = (await canvas(page).getAttribute("data-turn-handles"))!.split(" ");
  const h = numbers(handles.find((entry) => entry.startsWith(`${axis}:`))!.slice(2));
  const c = numbers(await canvas(page).getAttribute("data-turn-center"));
  const x = h[0] - c[0], y = h[1] - c[1], t = deg * Math.PI / 180;
  return [c[0] + x * Math.cos(t) - y * Math.sin(t), c[1] + x * Math.sin(t) + y * Math.cos(t)];
}

/** The hue (degrees) and saturation of the most vivid pixel in a 9 px square around a point of the page. */
async function vivid(page: Page, at: [number, number]): Promise<{ hue: number; sat: number }> {
  const png = await page.screenshot({ clip: { x: at[0] - 4, y: at[1] - 4, width: 9, height: 9 } });
  return page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = bitmap.width; c.height = bitmap.height;
    const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    let best = { hue: 0, sat: 0, score: -1 };
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]! / 255, gr = data[i + 1]! / 255, b = data[i + 2]! / 255;
      const max = Math.max(r, gr, b), min = Math.min(r, gr, b), d = max - min;
      if (d < 1e-6) continue;
      const hue = (max === r ? ((gr - b) / d + 6) % 6 : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4) * 60;
      const sat = d / max;
      if (sat * max > best.score) best = { hue, sat, score: sat * max };
    }
    return { hue: best.hue, sat: best.sat };
  }, [...png]);
}
const hueOf = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  return (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
};
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
/** Pixels from point `p` to the segment `a`–`b`. */
function toSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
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
const hueOfRgb = ([r, g, b]: [number, number, number]) => hueOf(`#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`);
const cssVar = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

/**
 * Each ring's colour, read off the screen and off its grip: the axis colour, or the joint colour for a hinge. The same
 * points are read again with the rings gone (the Select tool), so the colour is the ring's and not the part's under it.
 */
async function ringColours(page: Page, vars: string[]) {
  await page.mouse.move(5, 500);
  await settled(page);
  const points = (await gizmo(page).getAttribute("data-ring-points"))!.split(" ").map((entry) => numbers(entry.slice(2)));
  const badges = page.locator("#poseBody .ring-badge");
  const hexes: string[] = [];
  for (const [i, name] of vars.entries()) {
    const hex = await cssVar(page, name);
    hexes.push(hex);
    const seen = await vivid(page, points[i]!);
    expect(seen.sat, `ring ${i} is coloured`).toBeGreaterThan(0.3);
    expect(hueGap(seen.hue, hueOf(hex)), `ring ${i} is ${name} (${hex}), seen at hue ${seen.hue.toFixed(0)}`).toBeLessThan(25);
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    await expect(badges.nth(i)).toHaveCSS("color", `rgb(${r}, ${g}, ${b})`);
  }
  await page.locator("[data-pose-tool='select']").click();
  await expect(gizmo(page)).toBeHidden();
  await settled(page);
  for (const [i, hex] of hexes.entries()) {
    const bare = await vivid(page, points[i]!);
    expect(bare.sat < 0.3 || hueGap(bare.hue, hueOf(hex)) >= 25, `without the rings, point ${i} is not ${hex} (hue ${bare.hue.toFixed(0)}, saturation ${bare.sat.toFixed(2)})`).toBe(true);
  }
}

test.describe("Turn when it cannot run", () => {
  test("Pose Turn is disabled with its reason on a part with no joint and on the root, and opens once the part has one", async ({ page }) => {
    const ledge = await posed(page);
    const turn = page.locator("[data-pose-tool='turn']");
    await expect(turn).toHaveAttribute("aria-disabled", "true");
    await expect(turn).toHaveAttribute("data-tip", "Turn.\nGive it a joint: Joint (J).");
    await turn.click({ force: true });
    // The rail's Pose clicks wait for Pose's code; a view button pressed after runs after the refused Turn.
    await page.locator("[data-pose-view='top']").click();
    await settled(page);
    await expect(turn, "a disabled Turn does not open").toHaveAttribute("aria-pressed", "false");
    await expect(canvas(page), "and draws no ring").not.toHaveAttribute("data-turn-handles", /\d:/);
    await panel(page).locator("[data-object='part']").click();
    await expect(turn).toHaveAttribute("data-tip", "Turn.\nThe root is fixed. Turn it with Move (M).");
    await panel(page).locator(`[data-object='${ledge}']`).click();
    await panel(page).getByLabel("Joint kind").selectOption("hinge");
    await expect(turn).toHaveAttribute("aria-disabled", "false");
    await expect(turn).toHaveAttribute("data-tip", "Turn");
    await turn.click();
    await expect(turn).toHaveAttribute("aria-pressed", "true");
    await expect(canvas(page)).toHaveAttribute("data-turn-handles", /0:/);
  });

  test("Prepare Turn is disabled with its reason until a part is on the plate", async ({ page }) => {
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await autoSliceOff(page);
    const turn = page.locator('#toolRail [data-tool="rotate"]');
    await expect(turn).toHaveAttribute("aria-disabled", "true");
    await expect(turn).toHaveAttribute("data-tip", "Turn.\nSelect a part.");
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("#objectList .obj")).toHaveCount(1);
    await expect(turn).toHaveAttribute("aria-disabled", "false");
    await expect(turn).toHaveAttribute("data-tip", "Turn (R)");
  });
});

test.describe("Pose Turn, hinge", () => {
  async function hinge(page: Page) {
    await posed(page);
    await panel(page).getByLabel("Joint kind").selectOption("hinge");
    await field(page, "Minimum °", "-30");
    await field(page, "Maximum °", "60");
    await turnFromTop(page, 1);
  }
  const angle = async (page: Page) => Number(await panel(page).getByLabel("Angle °").inputValue());
  /** The hinge's angle in the saved project: what the assembly holds, not what a field shows. */
  const savedAngle = async (page: Page) => {
    const joint = (await downloadProject(page)).assemblies[0]!.members.find((row) => row.parent !== null)?.joint;
    return joint?.kind === "hinge" ? joint.angle ?? 0 : NaN;
  };

  test("one H grip in the joint colour, the hinge glyph at the pivot, and no caption", async ({ page }) => {
    await hinge(page);
    await expect(page.locator("#poseBody .ring-badge:visible")).toHaveText(["H"]);
    await expect(gizmo(page)).toHaveAttribute("data-frame", "joint");
    await expect(gizmo(page).locator(".gizmo-glyph svg")).toBeVisible();
    await expect(gizmo(page).locator(".gizmo-pivot")).toBeVisible();
    await expect(page.locator(".ring-caption")).toHaveCount(0);
    // The tip is the name; the key is its cap.
    await expect(page.locator("#toolRail [data-pose-tool='turn']")).toHaveAttribute("data-tip", "Turn");
    await ringColours(page, ["--pose"]);
  });

  test("the readout rides the grip, Shift snaps the angle to 15° with ticks, and a stop turns amber", async ({ page }) => {
    await hinge(page);
    const start = await onRing(page, 0, -10);
    await page.mouse.move(...start);
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "0");
    // Hovering the ring shows its stops, and lights the field it writes.
    await expect(gizmo(page)).toHaveAttribute("data-stops", "min max");
    await expect(panel(page).locator("label.gizmo-lit")).toContainText("Angle");
    await page.keyboard.down("Shift");
    await expect(gizmo(page)).toHaveAttribute("data-ticks", "24");
    await page.mouse.down();
    // 20° on screen, clockwise from the top: -20° about Z, which Shift makes -15°.
    await page.mouse.move(...await onRing(page, 0, 10), { steps: 8 });
    await expect(readout(page)).toHaveText("H −15°");
    await expect(gizmo(page)).toHaveAttribute("data-wedge", "-15.0");
    // On past the minimum: the hinge stops at -30°, and the readout says so in amber.
    await page.mouse.move(...await onRing(page, 0, 80), { steps: 12 });
    await expect(readout(page)).toHaveText("H −30°");
    await expect(readout(page)).toHaveAttribute("data-stopped", "min");
    await expect(readout(page)).toHaveCSS("color", await page.evaluate(() => { const probe = document.createElement("span"); probe.style.color = "var(--amber)"; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; }));
    await page.mouse.move(...await onRing(page, 0, 10), { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect(readout(page)).toBeHidden();
    expect(await angle(page)).toBe(-15);
  });

  test("Esc puts a drag back and leaves no step; a drag is one undo step", async ({ page }) => {
    await hinge(page);
    await page.mouse.move(...await onRing(page, 0, -10));
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 0, 20), { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    expect(await angle(page)).toBe(-30);
    // A second drag, abandoned with Esc: the hinge goes back to -30° and the drag ends.
    await page.mouse.move(...await onRing(page, 0, 20));
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 0, -40), { steps: 8 });
    // The panel's field changes when a drag ends; the readout shows the hinge as it turns.
    await expect(readout(page)).toHaveText(/^H [23]\d(\.\d)?°$/);
    await page.keyboard.press("Escape");
    await expect(canvas(page)).not.toHaveAttribute("data-turn-active", /./);
    await expect(readout(page)).toBeHidden();
    await page.mouse.up();
    expect(await angle(page)).toBe(-30);
    expect(await savedAngle(page)).toBe(-30);
    // Esc did not close Turn, and it left no step: one undo takes back the first drag.
    await expect(page.locator("#toolRail [data-pose-tool='turn']")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Control+z");
    await expect.poll(() => angle(page)).toBe(0);
    await page.keyboard.press("Control+y");
    await expect.poll(() => angle(page)).toBe(-30);
  });

  test("digits typed during a drag set the angle, Enter keeps it; a typed Angle draws its wedge a moment", async ({ page }) => {
    await hinge(page);
    await page.mouse.move(...await onRing(page, 0, -10));
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 0, 0), { steps: 4 });
    await page.keyboard.type("45");
    await expect(readout(page)).toHaveText("H 45°");
    await expect(readout(page)).toHaveClass(/is-typing/);
    await page.keyboard.press("Enter");
    await expect(readout(page)).toBeHidden();
    await page.mouse.move(...await onRing(page, 0, 90), { steps: 4 });
    await page.mouse.up();
    expect(await angle(page)).toBe(45);
    // A minus typed first turns the other way.
    await page.mouse.move(...await onRing(page, 0, 0));
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "0");
    await page.mouse.down();
    await page.keyboard.type("-12.5");
    await expect(readout(page)).toHaveText("H −12.5°");
    await page.mouse.up();
    expect(await angle(page)).toBe(-12.5);
    // Hovering the Angle field lights its ring; a typed angle draws the change as a wedge, then it fades.
    await panel(page).getByLabel("Angle °").hover();
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "0");
    await field(page, "Angle °", "30");
    await expect(gizmo(page)).toHaveAttribute("data-flash", "42.5");
    await expect(gizmo(page)).not.toHaveAttribute("data-wedge", /./, { timeout: 3000 });
  });
});

test.describe("Pose Turn, ball", () => {
  async function ball(page: Page, cone?: number) {
    const ledge = await posed(page);
    await panel(page).getByLabel("Joint kind").selectOption("ball");
    if (cone !== undefined) await field(page, "Cone °", String(cone));
    await turnFromTop(page, 3);
    return ledge;
  }
  const poseOf = async (page: Page, id: string) => (await downloadProject(page)).objects.find((row) => row.id === id)!.modelPose;

  test("X, Y and Z grips in the axis colours, and the part's own frame glyph", async ({ page }) => {
    await ball(page);
    await expect(page.locator("#poseBody .ring-badge")).toHaveText(["X", "Y", "Z"]);
    await expect(gizmo(page)).toHaveAttribute("data-frame", "part");
    await page.locator("[data-pose-view='iso']").click();
    await settled(page);
    await ringColours(page, ["--axis-x", "--axis-y", "--axis-z"]);
  });

  test("the readout counts the drag, Shift snaps it to 15°, and the cone stops it", async ({ page }) => {
    await ball(page, 25);
    await page.mouse.move(...await onRing(page, 2, 45));
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "2");
    await expect(gizmo(page)).toHaveAttribute("data-cone", "25");
    await page.keyboard.down("Shift");
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 2, 63), { steps: 8 });
    await expect(readout(page)).toHaveText("Z −15°");
    await expect(gizmo(page)).toHaveAttribute("data-ticks", "24");
    await page.keyboard.up("Shift");
    // Far past the cone: the turn stops there, and the readout holds what the cone allowed, in amber.
    await page.mouse.move(...await onRing(page, 2, 135), { steps: 16 });
    await expect(readout(page)).toHaveAttribute("data-stopped", "limit");
    const held = Number((await readout(page).textContent())!.replace("−", "-").replace(/[^0-9.+-]/g, ""));
    expect(held).toBeLessThan(0);
    expect(held).toBeGreaterThan(-90);
    await page.mouse.up();
  });

  test("Esc puts a drag back and leaves no step; a drag is one undo step", async ({ page }) => {
    const ledge = await ball(page);
    const rest = await poseOf(page, ledge);
    await page.mouse.move(...await onRing(page, 2, 45));
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 2, 75), { steps: 8 });
    await page.mouse.up();
    const turned = await poseOf(page, ledge);
    expect(turned).not.toEqual(rest);
    await page.mouse.move(...await onRing(page, 2, 45));
    await page.mouse.down();
    await page.mouse.move(...await onRing(page, 2, 10), { steps: 8 });
    await expect(readout(page)).toHaveText(/^Z \+\d+(\.\d)?°$/);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await poseOf(page, ledge)).toEqual(turned);
    await page.keyboard.press("Control+z");
    await expect.poll(() => poseOf(page, ledge)).toEqual(rest);
  });
});

/** How many pixels in a 9 px square around a point of the page have the hue of `hex` (within 25°) and some colour. */
async function hueCount(page: Page, at: [number, number], hex: string): Promise<number> {
  const png = await page.screenshot({ clip: { x: at[0] - 4, y: at[1] - 4, width: 9, height: 9 } });
  return page.evaluate(async ({ bytes, want }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = bitmap.width; c.height = bitmap.height;
    const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
    const data = g.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]! / 255, gr = data[i + 1]! / 255, b = data[i + 2]! / 255;
      const max = Math.max(r, gr, b), min = Math.min(r, gr, b), d = max - min;
      if (d < 1e-6 || d / max < 0.2 || max < 0.15) continue;
      const hue = (max === r ? ((gr - b) / d + 6) % 6 : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4) * 60;
      if (Math.min(Math.abs(hue - want), 360 - Math.abs(hue - want)) < 25) count += 1;
    }
    return count;
  }, { bytes: [...png], want: hueOf(hex) });
}

/**
 * Three rings' colours, read off the screen: each ring's axis colour is there at a point on it, read while `light` has
 * lit the next ring (a lit ring is drawn brightened toward white, a dimmed one keeps its hue). The same points are read
 * again once `hide` has taken the rings away: the colour drops, so it was the ring's and not what lies under it (a
 * selection outline or the bed grid can carry a little of a hue).
 */
async function litColours(page: Page, scope: string, canvasId: string, light: (ring: number) => Promise<void>, hide: () => Promise<void>) {
  const layer = page.locator(`${scope} .rotation-gizmo`);
  const badges = page.locator(`${scope} .ring-badge`);
  const read: { at: [number, number]; hex: string; axis: string; seen: number }[] = [];
  for (const [i, axis] of ["x", "y", "z"].entries()) {
    const lit = (i + 1) % 3;
    await light(lit);
    await expect(page.locator(canvasId)).toHaveAttribute("data-turn-hover", String(lit));
    await settled(page);
    const at = numbers((await layer.getAttribute("data-ring-points"))!.split(" ")[i]!.slice(2));
    const hex = await cssVar(page, `--axis-${axis}`);
    const seen = await hueCount(page, at, hex);
    expect(seen, `ring ${axis} shows ${hex} on screen`).toBeGreaterThanOrEqual(3);
    const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    await expect(badges.nth(i)).toHaveCSS("color", `rgb(${r}, ${g}, ${b})`);
    read.push({ at, hex, axis, seen });
  }
  await hide();
  await expect(layer).toBeHidden();
  await settled(page);
  for (const { at, hex, axis, seen } of read) {
    expect(await hueCount(page, at, hex), `without the rings, ring ${axis}'s point has less ${hex}`).toBeLessThanOrEqual(seen - 3);
  }
}

/** A grab's ring colours: its X, Y and Z keys light the rings in turn. */
async function grabColours(page: Page, scope: string, canvasId: string, hide: () => Promise<void>) {
  await litColours(page, scope, canvasId, (ring) => page.keyboard.press("xyz"[ring]!), hide);
}

/** The frame glyph is a chip large enough to read at a glance (the review of #1078: 10 px was too small). */
async function glyphReadable(page: Page, scope: string) {
  const glyph = (await page.locator(`${scope} .rotation-gizmo .gizmo-glyph svg`).boundingBox())!;
  expect(glyph.width).toBeGreaterThanOrEqual(20);
  expect(glyph.height).toBeGreaterThanOrEqual(20);
}

test.describe("Pose Move, right-drag", () => {
  /** The posed pair with Move on in `frame` (a linked part starts in its own), seen from Iso. Returns the ledge and its middle. */
  async function moving(page: Page, frame: "model" | "part" = "model") {
    const ledge = await posed(page);
    await page.locator("[data-pose-tool='move']").click();
    await expect(page.locator("#poseMoveX")).toBeVisible();
    const button = page.locator(`#poseMoveFrame [data-place-frame='${frame}']`);
    if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await page.locator("[data-pose-view='iso']").click();
    await settled(page);
    // Pulled back, so the rings (96 px at least, rule 5) stand clear of the part and their colour can be read.
    const box = (await canvas(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, 300);
    await settled(page);
    const entry = ((await canvas(page).getAttribute("data-screen")) ?? "").split(" ").find((item) => item.startsWith(`${ledge}:`))!;
    const [x, y, w, h] = entry.split(":")[1]!.split(",").map(Number);
    return { ledge, at: { x: box.x + x! + w! / 2, y: box.y + y! + h! / 2 } };
  }
  const poseOf = async (page: Page, id: string) => (await downloadProject(page)).objects.find((row) => row.id === id)!.modelPose;
  /** Press the right button on the part and move past the click slop with Shift held, so the turn snaps to nought. */
  async function grab(page: Page, at: { x: number; y: number }) {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: "right" });
    await page.keyboard.down("Shift");
    await page.mouse.move(at.x + 6, at.y, { steps: 2 });
  }

  test("the rings show only during the gesture: Z hot first, X, Y and Z in the axis colours, in model space", async ({ page }) => {
    const { ledge, at } = await moving(page);
    const rest = await poseOf(page, ledge);
    await expect(gizmo(page)).toBeHidden();
    await grab(page, at);
    await expect(gizmo(page)).toBeVisible();
    await expect(page.locator("#poseBody .ring-badge")).toHaveText(["X", "Y", "Z"]);
    await expect(gizmo(page)).toHaveAttribute("data-frame", "model");
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "2");
    await glyphReadable(page, "#poseBody");
    await grabColours(page, "#poseBody", "#pose", async () => {
      await page.keyboard.press("Escape");
      await page.keyboard.up("Shift");
      await page.mouse.up({ button: "right" });
    });
    expect(await poseOf(page, ledge)).toEqual(rest);
  });

  test("the readout counts the drag, Shift snaps it to 15°, X picks the axis from where the part stands, one undo step", async ({ page }) => {
    const { ledge, at } = await moving(page);
    const rest = await poseOf(page, ledge);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(at.x + 40, at.y, { steps: 8 });
    await expect(readout(page)).toHaveText("Z +20°");
    await expect(gizmo(page)).toHaveAttribute("data-wedge", "20.0");
    await page.keyboard.down("Shift");
    await expect(readout(page)).toHaveText("Z +15°");
    await expect(gizmo(page)).toHaveAttribute("data-ticks", "24");
    await page.keyboard.up("Shift");
    await page.keyboard.press("x");
    await expect(canvas(page)).toHaveAttribute("data-turn-hover", "0");
    await expect(readout(page)).toHaveText(/^X \+?0°$/);
    await page.mouse.move(at.x + 100, at.y, { steps: 8 });
    await expect(readout(page)).toHaveText("X +30°");
    await page.mouse.up({ button: "right" });
    await expect(gizmo(page)).toBeHidden();
    const turned = (await poseOf(page, ledge))!;
    // Z's 20° stayed when X took over: the part's X axis is turned in the ground plane, then the X turn tips it.
    expect(Math.abs(turned.m[3]!)).toBeGreaterThan(0.25);
    expect(Math.abs(turned.m[6]!)).toBeGreaterThan(0.1);
    await page.keyboard.press("Control+z");
    await expect.poll(() => poseOf(page, ledge)).toEqual(rest);
  });

  test("in the Part frame the rings are the part's own axes, and the turn keeps the part's own axis", async ({ page }) => {
    const { ledge, at } = await moving(page, "part");
    await page.locator("#poseMoveRx").fill("90");
    await page.locator("#poseMoveRx").press("Tab");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await settled(page);
    const before = (await poseOf(page, ledge))!;
    const own = [before.m[2]!, before.m[5]!, before.m[8]!];
    expect(Math.abs(own[2]!), "the part's own Z no longer points up").toBeLessThan(0.1);
    const entry = ((await canvas(page).getAttribute("data-screen")) ?? "").split(" ").find((item) => item.startsWith(`${ledge}:`))!;
    const [x, y, w, h] = entry.split(":")[1]!.split(",").map(Number);
    const box = (await canvas(page).boundingBox())!;
    const middle = { x: box.x + x! + w! / 2, y: box.y + y! + h! / 2 };
    expect(middle.x).toBeGreaterThan(at.x - 400);
    await page.mouse.move(middle.x, middle.y);
    await page.mouse.down({ button: "right" });
    await page.mouse.move(middle.x + 60, middle.y, { steps: 8 });
    await expect(gizmo(page)).toHaveAttribute("data-frame", "part");
    await glyphReadable(page, "#poseBody");
    await expect(readout(page)).toHaveText("Z +30°");
    await page.mouse.up({ button: "right" });
    const after = (await poseOf(page, ledge))!;
    expect([after.m[2]!, after.m[5]!, after.m[8]!].map((v, i) => Math.abs(v - own[i]!)).every((d) => d < 1e-6), "the axis it turned about kept its direction").toBe(true);
    expect(after.m).not.toEqual(before.m);
  });
});

test.describe("Prepare Ctrl+right-drag", () => {
  const prepare = (page: Page) => page.locator("#prepare");
  const layer = (page: Page) => page.locator("#prepareBody .rotation-gizmo");
  const ringReadout = (page: Page) => page.locator("#prepareBody .ring-readout");
  const orient = async (page: Page) => Promise.all(["#placeRx", "#placeRy", "#placeRz"].map(async (id) => Number(await page.locator(id).inputValue())));

  /** The calibration cube on the bed, dark theme, auto-slice off. Returns the part's middle on the page. */
  async function placed(page: Page) {
    await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await autoSliceOff(page);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("[data-plate-id='part']")).toBeVisible();
    // Pulled back, so the rings (96 px at least, rule 5) stand clear of the part and their colour can be read.
    const view = (await prepare(page).boundingBox())!;
    await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, 300);
    await settled(page);
    // The default widget's rings publish the part's middle on screen. Move draws none (its arrows park at the left
    // edge), so a grab's rings are the only ones then.
    await expect.poll(() => prepare(page).getAttribute("data-part-mid")).toBeTruthy();
    await settled(page);
    const [x, y] = numbers(await prepare(page).getAttribute("data-part-mid"));
    const move = page.locator('#toolRail .tool[data-tool="move"]');
    await move.click();
    await expect(move).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(5, 500);
    await settled(page);
    const box = (await prepare(page).boundingBox())!;
    return { x: box.x + x, y: box.y + y };
  }

  test("the rings show from the press: Z hot first, X, Y and Z in the axis colours, on the bed's frame", async ({ page }) => {
    const at = await placed(page);
    const rest = await orient(page);
    await expect(layer(page)).toBeHidden();
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.down({ button: "right" });
    await expect(layer(page)).toBeVisible();
    await expect(page.locator("#prepareBody .ring-badge")).toHaveText(["X", "Y", "Z"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "bed");
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "2");
    await glyphReadable(page, "#prepareBody");
    await grabColours(page, "#prepareBody", "#prepare", async () => {
      await page.keyboard.press("Escape");
      await page.mouse.up({ button: "right" });
      await page.keyboard.up("Control");
    });
    expect(await orient(page)).toEqual(rest);
  });

  test("the readout counts the drag, Shift snaps it to 15°, X picks the axis, Esc and one undo step", async ({ page }) => {
    const at = await placed(page);
    const rest = await orient(page);
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.down({ button: "right" });
    await page.mouse.move(at.x + 40, at.y, { steps: 8 });
    await expect(ringReadout(page)).toHaveText("Z +20°");
    await expect(layer(page)).toHaveAttribute("data-wedge", "20.0");
    // Shift alone snaps the turn, with no pointer move, and letting go puts the 20° back.
    await page.keyboard.down("Shift");
    await expect(ringReadout(page)).toHaveText("Z +15°");
    await expect(layer(page)).toHaveAttribute("data-ticks", "24");
    await page.keyboard.up("Shift");
    await expect(ringReadout(page)).toHaveText("Z +20°");
    await page.keyboard.press("x");
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "0");
    await page.mouse.move(at.x + 100, at.y, { steps: 8 });
    await expect(ringReadout(page)).toHaveText("X +30°");
    await page.mouse.up({ button: "right" });
    await page.keyboard.up("Control");
    await expect(layer(page)).toBeHidden();
    const turned = await orient(page);
    expect(turned).not.toEqual(rest);
    // A second grab put back with Esc leaves the first one where it was.
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down("Control");
    await page.mouse.down({ button: "right" });
    await page.mouse.move(at.x + 60, at.y, { steps: 8 });
    await expect(ringReadout(page)).toHaveText("Z +30°");
    await page.keyboard.press("Escape");
    await expect(layer(page)).toBeHidden();
    await page.mouse.up({ button: "right" });
    await page.keyboard.up("Control");
    await expect.poll(() => orient(page)).toEqual(turned);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(() => orient(page)).toEqual(rest);
  });
});

test.describe("Prepare Turn", () => {
  const prepare = (page: Page) => page.locator("#prepare");
  const layer = (page: Page) => page.locator("#prepareBody .rotation-gizmo");
  const ringReadout = (page: Page) => page.locator("#prepareBody .ring-readout");
  const turnTool = (page: Page) => page.locator('#toolRail .tool[data-tool="rotate"]');
  const orient = async (page: Page) => Promise.all(["#placeRx", "#placeRy", "#placeRz"].map(async (id) => Number(await page.locator(id).inputValue())));
  const shown = async (page: Page) => Number((await ringReadout(page).textContent())!.replace("−", "-").replace(/[^0-9.+-]/g, ""));

  /** The calibration cube on the bed, dark theme, the Turn fields open; seen from `view`, pulled back so the 96 px rings clear it. */
  async function placed(page: Page, view: "iso" | "top" = "iso") {
    await page.addInitScript(() => {
      localStorage.setItem("lime-slice-theme", "dark");
      localStorage.setItem("lime-slice-open-subgroups", '["object-pose"]');
    });
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await autoSliceOff(page);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("[data-plate-id='part']")).toBeVisible();
    if (view === "top") await page.locator("#viewPresets button", { hasText: "Top" }).click();
    await settled(page);
    const box = (await prepare(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, 300);
    await page.mouse.move(5, 500);
    await settled(page);
  }

  /** The rings' hub and ring `axis`'s grip with the point 10° on round it (a positive turn), on the page. */
  async function grip(page: Page, axis: "x" | "y" | "z") {
    await expect.poll(() => prepare(page).getAttribute("data-ring-grips")).toBeTruthy();
    const box = (await prepare(page).boundingBox())!;
    const page2 = (p: [number, number]): [number, number] => [box.x + p[0], box.y + p[1]];
    const hub = page2(numbers(await prepare(page).getAttribute("data-ring-hub")));
    const item = (await prepare(page).getAttribute("data-ring-grips"))!.split(" ").find((entry) => entry.startsWith(`${axis}:`))!.split(":");
    return { hub, from: page2(numbers(item[1])), to: page2(numbers(item[2])) };
  }

  /** Seen from the top the Z ring is a circle: its grip turned `deg` round the hub on screen, positive as a turn is. */
  async function onZ(page: Page, deg: number): Promise<[number, number]> {
    const { hub, from, to } = await grip(page, "z");
    const a = [from[0] - hub[0], from[1] - hub[1]], b = [to[0] - hub[0], to[1] - hub[1]];
    const sign = Math.sign(a[0]! * b[1]! - a[1]! * b[0]!);
    const t = sign * deg * Math.PI / 180;
    return [hub[0] + a[0]! * Math.cos(t) - a[1]! * Math.sin(t), hub[1] + a[0]! * Math.sin(t) + a[1]! * Math.cos(t)];
  }

  /**
   * How wide the Z ring is drawn, in pixels across it at its grip: the run of its axis colour along the line from the
   * hub. Seen from the top the ring faces the camera, so the line crosses the tube square on.
   */
  async function tubeAcross(page: Page): Promise<{ width: number; radius: number }> {
    await page.mouse.move(5, 500);
    await settled(page);
    const { hub, from } = await grip(page, "z");
    const radius = Math.hypot(from[0] - hub[0], from[1] - hub[1]);
    const dir: [number, number] = [(from[0] - hub[0]) / radius, (from[1] - hub[1]) / radius];
    const clip = { x: Math.round(from[0]) - 20, y: Math.round(from[1]) - 20, width: 41, height: 41 };
    const png = await page.screenshot({ clip });
    const width = await page.evaluate(async ({ bytes, want, at, dir }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: "image/png" }));
      const c = document.createElement("canvas"); c.width = bitmap.width; c.height = bitmap.height;
      const g = c.getContext("2d")!; g.drawImage(bitmap, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height).data;
      let hits = 0;
      for (let t = -14; t <= 14; t += 0.25) {
        const x = Math.round(at[0] + dir[0] * t), y = Math.round(at[1] + dir[1] * t);
        const i = (y * c.width + x) * 4;
        const r = data[i]! / 255, gr = data[i + 1]! / 255, b = data[i + 2]! / 255;
        const max = Math.max(r, gr, b), min = Math.min(r, gr, b), d = max - min;
        if (d < 1e-6 || d / max < 0.25 || max < 0.2) continue;
        const hue = (max === r ? ((gr - b) / d + 6) % 6 : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4) * 60;
        if (Math.min(Math.abs(hue - want), 360 - Math.abs(hue - want)) < 25) hits += 1;
      }
      return hits * 0.25;
    }, { bytes: [...png], want: hueOf(await cssVar(page, "--axis-z")), at: [from[0] - clip.x, from[1] - clip.y], dir });
    return { width, radius };
  }

  test("the default widget and Turn put three rings on the pivot, X, Y and Z in the axis colours, on the bed's frame", async ({ page }) => {
    await placed(page);
    // No tool chosen: the default widget, its rings on the part (decision D1).
    await expect(layer(page)).toBeVisible();
    await expect(page.locator("#prepareBody .ring-badge")).toHaveText(["X", "Y", "Z"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "bed");
    await expect(prepare(page)).toHaveAttribute("data-gizmo-at", "part");
    await glyphReadable(page, "#prepareBody");
    const onPart = async () => {
      const hub = numbers(await prepare(page).getAttribute("data-ring-hub"));
      const mid = numbers(await prepare(page).getAttribute("data-part-mid"));
      return Math.hypot(hub[0] - mid[0], hub[1] - mid[1]);
    };
    expect(await onPart(), "the hub sits on the part's middle").toBeLessThan(4);
    // A ring under the pointer is lit; the colours are read with the next ring lit, and again with Move on (no rings).
    const points = async () => (await layer(page).getAttribute("data-ring-points"))!.split(" ").map((entry) => numbers(entry.slice(2)));
    const at = await points();
    await litColours(page, "#prepareBody", "#prepare", async (ring) => {
      await page.mouse.move(...at[ring]!);
    }, async () => {
      await page.mouse.move(5, 500);
      await page.locator('#toolRail .tool[data-tool="move"]').click();
    });
    // Turn draws the same rings on the same pivot, and no arrows.
    await turnTool(page).click();
    await expect(turnTool(page)).toHaveAttribute("aria-label", "Turn");
    await expect(turnTool(page)).toHaveAttribute("data-tip", "Turn (R)");
    await expect(layer(page)).toBeVisible();
    await expect(page.locator("#prepareBody .ring-badge")).toHaveText(["X", "Y", "Z"]);
    expect(await onPart()).toBeLessThan(4);
  });

  test("on the pivot an arrow over an edge-on ring moves along its axis, and Ctrl+drag moves the part freely", async ({ page }) => {
    await placed(page, "top");
    const at = async () => Promise.all(["#placeX", "#placeY"].map(async (id) => Number(await page.locator(id).inputValue())));
    const [x0, y0] = await at();
    // From the top the Y ring is seen edge-on, a line along print X; the X arrow lies on it, on one side of the hub.
    // There the arrow, the smaller target, takes the pointer. The arrow keeps one size, whatever the rings' (rule 5):
    // its head is read from where Prepare draws it.
    const { hub, from } = await grip(page, "y");
    const r = Math.hypot(from[0] - hub[0], from[1] - hub[1]);
    const u = [(from[0] - hub[0]) / r, (from[1] - hub[1]) / r];
    const box = (await prepare(page).boundingBox())!;
    const xArrow = ((await prepare(page).getAttribute("data-move-grips")) ?? "").split(" ").find((entry) => entry.startsWith("x:"))!.split(":");
    const head = numbers(xArrow[2]);
    const onRing = Math.abs((box.x + head[0] - hub[0]) * u[1]! - (box.y + head[1] - hub[1]) * u[0]!);
    expect(onRing, "the X arrow lies along the edge-on Y ring").toBeLessThan(4);
    let press: [number, number] | null = [box.x + head[0], box.y + head[1]];
    await page.mouse.move(...press);
    const ring = await prepare(page).getAttribute("data-turn-hover");
    const cursor = await prepare(page).evaluate((el) => (el as HTMLElement).style.cursor);
    if (ring !== null || cursor !== "grab") press = null;
    expect(press, "the X arrow on the edge-on Y ring takes the pointer").not.toBeNull();
    await page.mouse.move(...press!);
    await page.mouse.down();
    await page.mouse.move(press![0] + u[0]! * 60, press![1] + u[1]! * 60, { steps: 10 });
    await page.mouse.up();
    await settled(page);
    const [x1, y1] = await at();
    expect(Math.abs(x1! - x0!)).toBeGreaterThan(1);
    expect(y1).toBe(y0);
    expect(await orient(page)).toEqual([0, 0, 0]);
    // Ctrl+drag on the part's middle, under the arrows and the rings, moves it on the bed both ways.
    const middle = (await grip(page, "z")).hub;
    await page.keyboard.down("Control");
    await page.mouse.move(...middle);
    await page.mouse.down();
    // Across both print axes on screen: along X's direction and square to it.
    await page.mouse.move(middle[0] + (u[0]! - u[1]!) * 40, middle[1] + (u[1]! + u[0]!) * 40, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up("Control");
    await settled(page);
    const [x2, y2] = await at();
    expect(Math.abs(x2! - x1!)).toBeGreaterThan(1);
    expect(Math.abs(y2! - y1!)).toBeGreaterThan(1);
    expect(await orient(page)).toEqual([0, 0, 0]);
  });

  test("a typed Turn value and a 90° button draw their wedge on the rings a moment", async ({ page }) => {
    await placed(page);
    await page.locator("#placeRz").fill("30");
    await page.locator("#placeRz").press("Tab");
    await expect(layer(page)).toHaveAttribute("data-flash", "30.0");
    // The typed field's rings go once the wedge has faded; the default widget's rings take the 90° turn.
    await expect.poll(() => prepare(page).getAttribute("data-ring-grips")).toBeTruthy();
    await page.locator("#rotX").click();
    await expect(layer(page)).toHaveAttribute("data-flash", "90.0");
  });

  test("a drag reads out at the grip with the contact under it, Shift snaps it to 15°, Esc puts it back, one undo step", async ({ page }) => {
    await placed(page, "top");
    await turnTool(page).click();
    await settled(page);
    const rest = await orient(page);
    const [start, near, far] = [await onZ(page, 0), await onZ(page, 17), await onZ(page, 40)];
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...near, { steps: 8 });
    await expect(ringReadout(page)).toHaveText(/^Z \+\d+(\.\d)?°$/);
    expect(Math.abs(await shown(page) - 17)).toBeLessThan(1.5);
    await expect(page.locator("#prepareBody .ring-note")).toHaveText("Contact 400 mm²");
    // No corner chip: the angle is at the grip (decision D4).
    await expect(page.locator("#gizmoReadout")).toBeHidden();
    await expect(page.locator("#contactReadout")).toHaveCount(0);
    // Shift alone snaps the turn, with no pointer move, and shows the ticks.
    await page.keyboard.down("Shift");
    await expect(ringReadout(page)).toHaveText("Z +15°");
    await expect(layer(page)).toHaveAttribute("data-ticks", "24");
    await expect.poll(async () => (await orient(page))[2]).toBe(15);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect(ringReadout(page)).toBeHidden();
    await expect(page.locator("#prepareBody .ring-note")).toBeHidden();
    const turned = await orient(page);
    expect(turned).toEqual([0, 0, 15]);
    // A second drag put back with Esc leaves the first one where it was, and no step.
    const [again, further] = [await onZ(page, 0), await onZ(page, 40)];
    await page.mouse.move(...again);
    await page.mouse.down();
    await page.mouse.move(...further, { steps: 8 });
    expect(Math.abs((await orient(page))[2] - 55)).toBeLessThan(2);
    await page.keyboard.press("Escape");
    await expect(ringReadout(page)).toBeHidden();
    await expect.poll(() => orient(page)).toEqual(turned);
    // The button is still down after Esc: moving on does not orbit the camera.
    const cam = await prepare(page).getAttribute("data-cam");
    await page.mouse.move(far[0] + 60, far[1] + 60, { steps: 4 });
    await page.mouse.up();
    await settled(page);
    expect(await prepare(page).getAttribute("data-cam")).toBe(cam);
    expect(await orient(page)).toEqual(turned);
    // The kept drag is one step.
    await page.keyboard.press("Control+z");
    await expect.poll(() => orient(page)).toEqual(rest);
  });

  test("digits typed during a drag set the angle exactly, and Enter keeps it", async ({ page }) => {
    await placed(page, "top");
    await turnTool(page).click();
    await settled(page);
    const [start, near] = [await onZ(page, 0), await onZ(page, 12)];
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...near, { steps: 6 });
    await page.keyboard.press("4");
    await page.keyboard.press("5");
    await expect(ringReadout(page)).toHaveText("Z +45°");
    await page.keyboard.press("Enter");
    await expect(ringReadout(page)).toBeHidden();
    await page.mouse.up();
    await expect.poll(() => orient(page)).toEqual([0, 0, 45]);
  });

  test("a wheel on a ring seen open turns it a degree a notch; over the part's middle, across the edge-on rings, it zooms", async ({ page }) => {
    await placed(page, "top");
    // The pull-back above scrolled over the hub, where X and Y are seen edge-on: the part did not turn.
    expect(await orient(page)).toEqual([0, 0, 0]);
    await turnTool(page).click();
    await settled(page);
    await page.mouse.move(...await onZ(page, 0));
    await page.mouse.wheel(0, -100);
    await page.mouse.wheel(0, -100);
    await expect(ringReadout(page)).toHaveText(/^Z [+−]2°$/);
    await expect.poll(async () => Math.abs((await orient(page))[2])).toBe(2);
    await expect(ringReadout(page)).toBeHidden();
    expect((await orient(page)).slice(0, 2)).toEqual([0, 0]);
  });

  test("the hot ring lights every Turn field its turn changes", async ({ page }) => {
    await placed(page);
    await page.locator("#placeRz").fill("30");
    await page.locator("#placeRz").press("Tab");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await turnTool(page).click();
    await settled(page);
    const lit = page.locator("#placeRot label.gizmo-lit");
    // Turned about Z, a turn about print X moves all three angles; one about Z moves Turn Z alone.
    await page.mouse.move(...(await grip(page, "x")).from);
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "0");
    await expect(lit).toHaveCount(3);
    await page.mouse.move(...(await grip(page, "z")).from);
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "2");
    await expect(lit).toHaveCount(1);
    await expect(lit.locator("#placeRz")).toHaveCount(1);
    await expect(lit.locator(".scrub-label")).toHaveText("Turn Z °");
    // At Z 90 a turn about print X is a change of Turn Y alone: Turn X stays dark.
    await page.locator("#placeRz").fill("90");
    await page.locator("#placeRz").press("Tab");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(5, 500);
    await page.mouse.move(...(await grip(page, "x")).from);
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "0");
    await expect(lit).toHaveCount(1);
    await expect(lit.locator(".scrub-label")).toHaveText("Turn Y °");
  });

  test("a Turn field's scrub lights its ring and draws its wedge, with no corner chip", async ({ page }) => {
    await placed(page);
    // With Move chosen there are no rings: the scrub brings them for as long as it lasts.
    await page.locator('#toolRail .tool[data-tool="move"]').click();
    await expect(layer(page)).toBeHidden();
    const label = page.locator('[data-scrub="ry"]');
    await expect(label).toHaveText("Turn Y °");
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2, { steps: 16 });
    await expect(prepare(page)).toHaveAttribute("data-turn-hover", "1");
    await expect(ringReadout(page)).toHaveText(/^Y \+\d+(\.\d)?°$/);
    await expect(layer(page)).toHaveAttribute("data-wedge", /^[1-9]/);
    await expect(page.locator("#gizmoReadout")).toBeHidden();
    await page.mouse.up();
    await expect(ringReadout(page)).toBeHidden();
    await expect(layer(page)).toBeHidden();
    expect((await orient(page))[1]).toBeGreaterThan(1);
  });

  test("a Turn field's scrub draws its ring where that field turns the part: at Z 90, Turn X turns about print Y", async ({ page }) => {
    await placed(page);
    await page.locator("#placeRz").fill("90");
    await page.locator("#placeRz").press("Tab");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect.poll(() => prepare(page).getAttribute("data-ring-grips")).toBeTruthy();
    const axes = async () => (await layer(page).getAttribute("data-ring-axes"))!.split(" ").map((entry) => entry.split(",").map(Number));
    // The default widget's rings are the print axes; print Y is the scene's -Z.
    expect((await axes())[0]).toEqual([1, 0, 0]);
    const label = page.locator('[data-scrub="rx"]');
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 12 });
    await expect(ringReadout(page)).toHaveText(/^X \+\d+(\.\d)?°$/);
    const during = (await axes())[0]!;
    expect(Math.abs(during[0]!)).toBeLessThan(0.01);
    expect(Math.abs(during[1]!)).toBeLessThan(0.01);
    expect(Math.abs(Math.abs(during[2]!) - 1)).toBeLessThan(0.01);
    await page.mouse.up();
  });

  test("a ring is as thick on screen at its 230 px cap as at 96 px (rule 1)", async ({ page }) => {
    await placed(page, "top");
    await turnTool(page).click();
    // The grips are measured past, never through: a badge's rim is in the axis colour too.
    await page.addStyleTag({ content: "#prepareBody .ring-badge { visibility: hidden !important; }" });
    const small = await tubeAcross(page);
    expect(small.radius).toBeLessThan(100);
    // Closer in, the rings grow with the part until the cap.
    let big = small;
    for (let i = 0; i < 24 && big.radius < 229; i += 1) {
      const { hub } = await grip(page, "z");
      await page.mouse.move(...hub);
      await page.mouse.wheel(0, -300);
      big = await tubeAcross(page);
    }
    expect(big.radius).toBeGreaterThan(228);
    expect(small.width).toBeGreaterThan(1.5);
    // At the cap the part is wider than the rings: they are drawn over it, not lost inside it.
    expect(big.width).toBeGreaterThan(1.5);
    expect(Math.abs(big.width - small.width), `${small.width} px across at ${small.radius.toFixed(0)} px, ${big.width} px at ${big.radius.toFixed(0)} px`).toBeLessThanOrEqual(1.5);
  });
});

/** A 20 × 20 × 10 mm box as the modeler sends it: one face id per triangle, twelve straight edges. */
function modelBox(size: [number, number, number] = [20, 20, 10]): MockSolid {
  const [sx, sy, sz] = size;
  const c = (x: number, y: number, z: number): [number, number, number] => [x * sx, y * sy, z * sz];
  const quads = [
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
  const corners = [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0), c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)];
  const pairs = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const edges = pairs.map(([a, b], id) => ({ id, lengthMm: Math.hypot(...corners[a!]!.map((v, k) => v - corners[b!]![k]!)), points: [...corners[a!]!, ...corners[b!]!] }));
  return { volumeMm3: sx * sy * sz, positions, triangles, faces: quads.map((_, id) => ({ id, areaMm2: 0 })), edges };
}

test.describe("Prepare arrows and rings on any part size", () => {
  const prepare = (page: Page) => page.locator("#prepare");
  const layer = (page: Page) => page.locator("#prepareBody .rotation-gizmo");

  /** The calibration cube in Prepare, dark theme. */
  async function cube(page: Page) {
    await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.route("**/api/slice", (route) => route.fulfill({ status: 404, json: { error: "off" } }));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await autoSliceOff(page);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("#partScale")).toHaveValue("100");
    await page.locator("#tabPrepare").click();
  }
  /** The part at `percent`, the camera left where it is: the part grows on screen, the arrows must not. */
  async function scaled(page: Page, percent: string) {
    await page.locator("#partScale").fill(percent);
    await page.locator("#partScale").press("Tab");
    await expect(page.locator("#partScale")).toHaveValue(percent);
    await page.mouse.move(5, 500);
    await settled(page);
  }
  /** Each arrow's foot, head middle and tip on the page, from where Prepare draws them. */
  async function arrows(page: Page): Promise<Record<string, { foot: [number, number]; head: [number, number]; tip: [number, number] }>> {
    await expect(prepare(page)).toHaveAttribute("data-move-grips", /^x:/);
    const box = (await prepare(page).boundingBox())!;
    const on = (raw: string | undefined): [number, number] => { const [x, y] = numbers(raw); return [box.x + x, box.y + y]; };
    return Object.fromEntries(((await prepare(page).getAttribute("data-move-grips")) ?? "").split(" ").map((entry) => {
      const [axis, foot, head, tip] = entry.split(":");
      return [axis!, { foot: on(foot), head: on(head), tip: on(tip) }];
    }));
  }
  /** The hub's glyph is clear of every arrow, by its own radius and an arrow head's. */
  async function glyphClear(page: Page) {
    const box = (await prepare(page).boundingBox())!;
    const [cx, cy, cr] = ((await layer(page).getAttribute("data-chip")) ?? "").split(",").map(Number);
    for (const [axis, at] of Object.entries(await arrows(page))) {
      expect(toSegment([box.x + cx!, box.y + cy!], at.foot, at.tip), `the glyph is clear of the ${axis} arrow`).toBeGreaterThan(cr! + 9);
    }
  }

  test("arrows keep one size on a small and a big part; over the big one the rings read whole; a hot arrow keeps its colour", async ({ page }) => {
    await cube(page);
    await scaled(page, "35");
    await expect(prepare(page)).toHaveAttribute("data-gizmo-at", "part");
    const small = await arrows(page);
    const unit = await prepare(page).getAttribute("data-gizmo-px");
    await glyphClear(page);
    await scaled(page, "150");
    const big = await arrows(page);
    await glyphClear(page);
    // The same camera: the part grew on screen, the arrows kept their length (rule 5). The unit is the same; what is
    // left is perspective, the seat having risen with the part (the old arrows grew four times over).
    await expect(prepare(page)).toHaveAttribute("data-gizmo-px", unit!);
    for (const axis of ["x", "y", "z"]) {
      const length = (at: { foot: [number, number]; tip: [number, number] }) => Math.hypot(at.tip[0] - at.foot[0], at.tip[1] - at.foot[1]);
      expect(length(big[axis]!) / length(small[axis]!), `the ${axis} arrow is one size`).toBeGreaterThan(0.9);
      expect(length(big[axis]!) / length(small[axis]!), `the ${axis} arrow is one size`).toBeLessThan(1.1);
    }
    // The part is bigger than the rings: each ring's far arc still shows over it, clearly unlike the part beside it.
    await expect(layer(page)).toHaveAttribute("data-ring-far", /0:\d/);
    // Its points are on the page, as the layer's other points are.
    for (const entry of ((await layer(page).getAttribute("data-ring-far")) ?? "").split(" ")) {
      const [x, y, out] = entry.slice(2).split(",").map(Number);
      expect(out, `ring ${entry[0]} has a far arc on the canvas`).not.toBeUndefined();
      const ring = await rgbAt(page, [x!, y!]);
      const beside = await rgbAt(page, [x! - Math.cos(out!) * 9, y! - Math.sin(out!) * 9]);
      const gap = Math.hypot(ring[0] - beside[0], ring[1] - beside[1], ring[2] - beside[2]);
      expect(gap, `ring ${entry[0]}'s far arc ${ring} over the part ${beside}`).toBeGreaterThan(20);
    }
    // Move and Scale sit on the part too.
    await page.locator('#toolRail .tool[data-tool="scale"]').click();
    await expect(prepare(page)).toHaveAttribute("data-gizmo-at", "part");
    await page.locator('#toolRail .tool[data-tool="move"]').click();
    await expect(prepare(page)).toHaveAttribute("data-gizmo-at", "part");
    await settled(page);
    // A hot arrow keeps its axis colour, a little lighter, and never turns white (rule 2).
    const y = (await arrows(page)).y!;
    const cold = await rgbAt(page, y.head);
    const want = hueOf(await cssVar(page, "--axis-y"));
    expect(hueGap(hueOfRgb(cold), want), `the Y arrow is drawn in its colour (${cold})`).toBeLessThan(12);
    await page.mouse.move(...y.head);
    await expect(prepare(page)).toHaveAttribute("data-handle-hot", "move:y");
    await settled(page);
    const hot = await rgbAt(page, y.head);
    expect(hueGap(hueOfRgb(hot), want), `the hot Y arrow keeps its hue (${hot})`).toBeLessThan(12);
    expect(Math.min(...hot), `the hot Y arrow is not white (${hot})`).toBeLessThan(200);
    expect(hot[0] + hot[1] + hot[2], `the hot Y arrow is lighter (${cold} to ${hot})`).toBeGreaterThan(cold[0] + cold[1] + cold[2] + 15);
  });
});

test.describe("Model rings", () => {
  const model = (page: Page) => page.locator("#model");
  const layer = (page: Page) => page.locator("#modelBody .rotation-gizmo");
  const ringReadout = (page: Page) => page.locator("#modelBody .ring-readout");
  const badges = (page: Page) => page.locator("#modelBody .ring-badge:visible");
  const value = async (page: Page, id: string) => Number(await page.locator(`#${id}`).inputValue());
  const amber = (page: Page) => page.evaluate(() => { const probe = document.createElement("span"); probe.style.color = "var(--amber)"; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; });

  /** The box open in Model, dark theme, every Apply and dry-run kept. */
  async function opened(page: Page) {
    const applied: Record<string, unknown>[] = [];
    const probes: Record<string, unknown>[] = [];
    await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
    await page.route("**/api/mesh", (route) => route.fulfill({ json: { positions: modelBox().positions } }));
    await mockModelTree(page, {
      open: () => modelBox(),
      apply: (request) => { applied.push(request.op as Record<string, unknown>); return modelBox(); },
      probe: (request) => { probes.push(request.op as Record<string, unknown>); return { ok: true }; },
    });
    await page.goto("/");
    await autoSliceOff(page);
    await page.locator("#file").setInputFiles({ name: "plate.step", mimeType: "model/step", buffer: Buffer.from("ISO-10303-21;\nEND-ISO-10303-21;\n") });
    await expect(page.locator("#objectList .obj").first()).toBeVisible();
    await page.locator("#tabModel").click();
    await expect(page.locator("#modelReadout")).toContainText("Volume");
    return { applied, probes };
  }

  /** Each handle's grip, or with `seat` its seat, in page pixels, by handle id. */
  async function points(page: Page, seat = false): Promise<Record<string, [number, number]>> {
    const box = (await model(page).boundingBox())!;
    const text = (await model(page).getAttribute(seat ? "data-handle-seat" : "data-handles")) ?? "";
    const out: Record<string, [number, number]> = {};
    for (const item of text.split(" ").filter(Boolean)) {
      const [id, at] = item.split(":");
      const [x, y] = numbers(at);
      out[id!] = [box.x + x, box.y + y];
    }
    return out;
  }
  async function gripOf(page: Page, id: string): Promise<[number, number]> {
    await expect.poll(async () => Object.keys(await points(page))).toContain(id);
    return (await points(page))[id]!;
  }
  async function hub(page: Page): Promise<[number, number]> {
    await expect(model(page)).toHaveAttribute("data-ring-hub", /\d/);
    const box = (await model(page).boundingBox())!;
    const [x, y] = numbers(await model(page).getAttribute("data-ring-hub"));
    return [box.x + x, box.y + y];
  }
  /** Ring `index`'s point 9 steps of 96 on from its grip: a turn of +33.75° right-handed about the ring's axis. */
  async function along(page: Page, index: number): Promise<[number, number]> {
    return numbers((await layer(page).getAttribute("data-ring-points"))!.split(" ")[index]!.slice(2));
  }
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /** Press ring `id`'s grip (index `index`) and drag to its point 33.75° on; `keys` are held from before the press. */
  async function turn(page: Page, id: string, index: number, keys: string[] = []) {
    await settled(page);
    const from = await gripOf(page, id);
    const to = await along(page, index);
    for (const key of keys) await page.keyboard.down(key);
    await page.mouse.move(...from);
    await expect(model(page)).toHaveAttribute("data-turn-hover", String(index));
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    return { from, to };
  }

  test("Workplane: X, Y and Z on the frame's origin in the axis colours, under the model glyph, its arrows inside them", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolWorkplane").click();
    await page.locator("#modelWpBed").click();
    await expect(model(page)).toHaveAttribute("data-workplane", /^bed:/);
    await expect(layer(page)).toBeVisible();
    await expect(badges(page)).toHaveText(["X", "Y", "Z"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "model");
    await glyphReadable(page, "#modelBody");
    // The hub is the frame's origin (D1), where the move arrows sit too; no part of the tool is docked.
    const centre = await hub(page);
    const seats = await points(page, true);
    for (const id of ["wp-u", "wp-v", "wp-w", "turn-modelWpRx", "turn-modelWpRy", "turn-modelWpRz"]) expect(near(seats[id]!, centre), `${id} sits on the origin`).toBeLessThan(2);
    await expect(model(page)).not.toHaveAttribute("data-gizmo-at", /.+/);
    // The arrows keep Prepare's one size, inside the rings' smallest radius: their heads within 0.63 of 96 px.
    const grips = await points(page);
    for (const id of ["wp-u", "wp-v", "wp-w"]) expect(near(grips[id]!, centre), `${id} is inside the rings`).toBeLessThan(96 * 0.63 + 2);
    // Each arrow on screen, its foot to its tip (0.2 to 0.78 of a unit; the grip is the head's middle, 0.63).
    const arrow = (id: string) => {
      const along = (t: number): [number, number] => [centre[0] + (grips[id]![0] - centre[0]) * t / 0.63, centre[1] + (grips[id]![1] - centre[1]) * t / 0.63];
      return { a: along(0.2), b: along(0.78) };
    };
    // The hub's glyph stays off every arrow.
    const canvasBox = (await model(page).boundingBox())!;
    const [cx, cy, cr] = ((await layer(page).getAttribute("data-chip")) ?? "").split(",").map(Number);
    for (const id of ["wp-u", "wp-v", "wp-w"]) {
      const { a, b } = arrow(id);
      expect(toSegment([canvasBox.x + cx!, canvasBox.y + cy!], a, b), `the glyph is clear of ${id}`).toBeGreaterThan(cr! + 6);
    }
    // A hot arrow's label steps off it: the arrow stays in sight.
    await page.mouse.move(...grips["wp-v"]!);
    await expect(model(page)).toHaveAttribute("data-handle-hot", "wp-v");
    await settled(page);
    const label = (await page.locator(".model-aspect-label:visible, .model-drag-tip:visible").first().boundingBox())!;
    const { a, b } = arrow("wp-v");
    for (let t = 0; t <= 1; t += 0.1) {
      const [x, y] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const inside = x > label.x - 3 && x < label.x + label.width + 3 && y > label.y - 3 && y < label.y + label.height + 3;
      expect(inside, `the label is off the hot V arrow at ${t.toFixed(1)} of its length`).toBe(false);
    }
    await page.mouse.move(5, 500);
    const at = (await layer(page).getAttribute("data-ring-points"))!.split(" ").map((entry) => numbers(entry.slice(2)));
    await litColours(page, "#modelBody", "#model", async (ring) => {
      await page.mouse.move(...at[ring]!);
    }, async () => {
      await page.mouse.move(5, 500);
      await page.locator("#modelCancel").click();
    });
  });

  test("Workplane: the readout rides the grip, Shift snaps to 15° with ticks, Ctrl is fine, Esc puts it back, one step a drag", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolWorkplane").click();
    await expect(page.locator("#modelUndo")).toBeDisabled();
    await turn(page, "turn-modelWpRz", 2);
    // An absolute readout at the grip: the field's own value, as it turns.
    await expect(ringReadout(page)).toHaveText(/^Z 3[2-5](\.\d)?°$/);
    await expect.poll(() => value(page, "modelWpRz")).toBeGreaterThan(31);
    const coarse = await value(page, "modelWpRz");
    // Shift alone snaps the value to whole 15° steps, with the ticks.
    await page.keyboard.down("Shift");
    await expect(ringReadout(page)).toHaveText("Z 30°");
    await expect(layer(page)).toHaveAttribute("data-ticks", "24");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect(ringReadout(page)).toBeHidden();
    await expect.poll(() => value(page, "modelWpRz")).toBe(30);
    await expect(model(page)).toHaveAttribute("data-workplane", /:0\.00,0\.00,30\.00$/);
    await expect(page.locator("#modelUndo"), "a kept drag is a step").toBeEnabled();
    // A second drag put back with Esc: the frame is where the first one left it, the tool stays, and no step.
    await turn(page, "turn-modelWpRz", 2);
    await expect.poll(() => value(page, "modelWpRz")).toBeGreaterThan(55);
    await page.keyboard.press("Escape");
    await expect(ringReadout(page)).toBeHidden();
    await expect(model(page)).not.toHaveAttribute("data-turn-active", /./);
    await expect.poll(() => value(page, "modelWpRz")).toBe(30);
    await page.mouse.up();
    await expect(page.locator("#modelBar")).toHaveAttribute("data-tool", "workplane");
    await expect(model(page)).toHaveAttribute("data-workplane", /:0\.00,0\.00,30\.00$/);
    // Ctrl turns it a tenth as far.
    await turn(page, "turn-modelWpRz", 2, ["Control"]);
    await page.mouse.up();
    await page.keyboard.up("Control");
    const fine = (await value(page, "modelWpRz")) - 30;
    expect(fine).toBeGreaterThan(0);
    expect(fine).toBeLessThan(coarse / 3);
    // One undo takes back the Ctrl drag, the next the first drag: Esc left none.
    await page.locator("#modelUndo").click();
    await expect.poll(() => value(page, "modelWpRz")).toBe(30);
    await page.locator("#modelUndo").click();
    await expect.poll(() => value(page, "modelWpRz")).toBe(0);
  });

  test("Workplane: the readout wraps past 180 as the field does, and digits typed during a drag set it, Enter keeps it", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolWorkplane").click();
    await page.locator("#modelWpRz").fill("170");
    await page.locator("#modelWpRz").dispatchEvent("input");
    await expect(model(page)).toHaveAttribute("data-workplane", /:0\.00,0\.00,170\.00$/);
    // A typed value draws its change on its ring a moment.
    await expect(layer(page)).toHaveAttribute("data-flash", "170.0");
    await turn(page, "turn-modelWpRz", 2);
    await expect(ringReadout(page)).toHaveText(/^Z −15[5-8](\.\d)?°$/);
    await page.mouse.up();
    await expect.poll(() => value(page, "modelWpRz")).toBeLessThan(-150);
    await turn(page, "turn-modelWpRx", 0);
    await page.keyboard.type("-200");
    await expect(ringReadout(page)).toHaveText("X −200°");
    await expect(ringReadout(page)).toHaveClass(/is-typing/);
    await page.keyboard.press("Enter");
    await expect(ringReadout(page)).toBeHidden();
    await page.mouse.up();
    await expect.poll(() => value(page, "modelWpRx")).toBe(160);
  });

  test("Workplane: a grip pressed and let go without a move changes nothing; digits typed with Shift held reach the ring", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolWorkplane").click();
    // A turn off the field's hundredths, as a face's frame has: once Redo writes the field back it shows it rounded.
    await page.locator("#modelWpRz").fill("35.2644");
    await page.locator("#modelWpRz").dispatchEvent("input");
    await expect(page.locator("#modelUndo")).toBeEnabled();
    await page.locator("#modelUndo").click();
    await expect(model(page)).toHaveAttribute("data-workplane", /:0\.00,0\.00,0\.00$/);
    await page.locator("#modelRedo").click();
    await expect.poll(() => page.locator("#modelWpRz").inputValue()).toBe("35.26");
    // A still click on Z's grip writes nothing back from the rounded field, so it is no step: one Undo goes to 0.
    await settled(page);
    await page.mouse.move(...(await gripOf(page, "turn-modelWpRz")));
    await expect(model(page)).toHaveAttribute("data-turn-hover", "2");
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.move(5, 500);
    await page.locator("#modelUndo").click();
    await expect(model(page)).toHaveAttribute("data-workplane", /:0\.00,0\.00,0\.00$/);
    // Shift held for the snap turns "-", "4" and "5" into "_", "$" and "%": the ring reads them from their keys.
    await turn(page, "turn-modelWpRx", 0, ["Shift"]);
    for (const code of ["Minus", "Digit4", "Digit5"]) await page.keyboard.press(code);
    await expect(ringReadout(page)).toHaveText("X −45°");
    await page.keyboard.press("Enter");
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect.poll(() => value(page, "modelWpRx")).toBe(-45);
  });

  test("Set origin: X, Y and Z on the new origin, in the part's own frame", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolOrigin").click();
    await expect(badges(page)).toHaveText(["X", "Y", "Z"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "part");
    const centre = await hub(page);
    expect(near((await points(page, true))["origin-point"]!, centre), "the hub is the new origin's dot").toBeLessThan(2);
    await turn(page, "turn-modelOriginRz", 2, ["Shift"]);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect.poll(() => value(page, "modelOriginRz")).toBe(30);
    await expect(page.locator("#modelUndo"), "the turn is a step on Apply, not before").toBeDisabled();
  });

  test("Boolean: X, Y and Z on the primitive's turn centre; U, V and W on a moved workplane; a step on Apply", async ({ page }) => {
    const { applied } = await opened(page);
    await page.locator("#modelToolBoolean").click();
    await expect(badges(page)).toHaveText(["X", "Y", "Z"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "model");
    // A box turns about its middle: the hub is the ghost's middle, where its move arrows sit, not the solid's.
    await expect.poll(async () => Object.keys(await points(page, true))).toContain("move-x");
    const seats = await points(page, true);
    expect(near(await hub(page), seats["move-x"]!), "the hub is the box's turn centre").toBeLessThan(2);
    expect(near(seats["turn-modelRx"]!, seats["move-x"]!)).toBeLessThan(2);
    await turn(page, "turn-modelRy", 1, ["Shift"]);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect.poll(() => value(page, "modelRy")).toBe(30);
    await expect(page.locator("#modelUndo")).toBeDisabled();
    await page.locator("#modelApply").click();
    await expect.poll(() => (applied.at(-1)?.turn as number[] | undefined)?.[1]).toBe(30);
    await expect(page.locator("#modelUndo")).toBeEnabled();
    // On a workplane moved to the bed, the Boolean is typed in U, V, W, and its rings say so.
    await page.locator("#modelToolWorkplane").click();
    await page.locator("#modelWpBed").click();
    await page.locator("#modelToolBoolean").click();
    await expect(badges(page)).toHaveText(["U", "V", "W"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "workplane");
  });

  test("Split: A and B on the plane's pivot in the colours of the axes they start on; ±85° stops in amber; Esc puts it back", async ({ page }) => {
    await opened(page);
    await page.locator("#modelToolSplit").click();
    await expect(badges(page)).toHaveText(["A", "B"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "model");
    const centre = await hub(page);
    expect(near((await points(page, true))["plane"]!, centre), "the hub is the plane's pivot, where its arrow sits").toBeLessThan(2);
    // A Z plane tilts about X (A) and Y (B): each ring in that axis's colour, on screen and on its grip.
    for (const [i, axis] of ["x", "y"].entries()) {
      const hex = await cssVar(page, `--axis-${axis}`);
      const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
      await expect(badges(page).nth(i)).toHaveCSS("color", `rgb(${r}, ${g}, ${b})`);
      await page.mouse.move(...await along(page, 1 - i));
      await settled(page);
      expect(await hueCount(page, await along(page, i), hex), `ring ${"AB"[i]} shows ${hex}`).toBeGreaterThanOrEqual(3);
    }
    // Hovering a ring shows its stops; typed past 85 it stops there, in amber.
    await turn(page, "tilt-b", 1);
    await expect(layer(page)).toHaveAttribute("data-stops", "min max");
    await page.keyboard.type("90");
    await expect(ringReadout(page)).toHaveAttribute("data-stopped", "max");
    await expect(ringReadout(page)).toHaveCSS("color", await amber(page));
    await expect.poll(() => value(page, "modelTiltB")).toBe(85);
    // Esc puts the tilt back where the press found it.
    await page.keyboard.press("Escape");
    await expect(ringReadout(page)).toBeHidden();
    await page.mouse.up();
    await expect.poll(() => value(page, "modelTiltB")).toBe(0);
    await expect(page.locator("#modelBar")).toHaveAttribute("data-tool", "split");
    // A kept tilt waits for Apply.
    await turn(page, "tilt-a", 0, ["Shift"]);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await expect.poll(() => value(page, "modelTiltA")).toBe(30);
    await expect(page.locator("#modelUndo")).toBeDisabled();
  });
});

test.describe("Preview Section", () => {
  const view = (page: Page) => page.locator("#view3d");
  const layer = (page: Page) => page.locator("#pane3d .rotation-gizmo").first();
  const readout = (page: Page) => layer(page).locator(".ring-readout");
  const badges = (page: Page) => layer(page).locator(".ring-badge:visible");
  const sliced = JSON.parse(fs.readFileSync("e2e/fixtures/cube-speed.json", "utf8"));

  /** The sliced cube in Preview's 3D view, dark theme, with Section on: a plane through its centre, square to Z. */
  async function opened(page: Page) {
    await page.addInitScript(() => localStorage.setItem("lime-slice-theme", "dark"));
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
    await serveSliceJob(page, sliced);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/");
    await autoSliceOff(page);
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
    await expect(page.locator("#objectList .obj").first()).toBeVisible();
    await page.locator("#slice").click();
    await expect(page.locator("#estimate")).toContainText("g");
    await page.getByRole("tab", { name: "Preview", exact: true }).click();
    await page.getByRole("button", { name: "3D", exact: true }).click();
    await expect(view(page)).toHaveAttribute("data-preview-token", "");
    await page.locator('#toolRail [data-tool="section"]').click();
    await expect(page.locator("#sectionAxis")).toHaveValue("z");
    await page.mouse.move(1430, 990);
    await previewStill(page);
  }
  /** Ring `index`'s grip, in page pixels. */
  async function grip(page: Page, index: number): Promise<[number, number]> {
    await expect(view(page)).toHaveAttribute("data-ring-grips", new RegExp(`(^| )${index}:`));
    const box = (await view(page).boundingBox())!;
    const entry = ((await view(page).getAttribute("data-ring-grips")) ?? "").split(" ").find((one) => one.startsWith(`${index}:`))!;
    const [x, y] = numbers(entry.slice(entry.indexOf(":") + 1));
    return [box.x + x, box.y + y];
  }
  /** Ring `index`'s point 33.75° on from its grip, in page pixels. */
  async function along(page: Page, index: number): Promise<[number, number]> {
    return numbers((await layer(page).getAttribute("data-ring-points"))!.split(" ")[index]!.slice(2));
  }
  /** Press ring `index`'s grip and drag to its point 33.75° on. */
  async function turn(page: Page, index: number) {
    const from = await grip(page, index);
    const to = await along(page, index);
    await page.mouse.move(...from);
    await expect(view(page)).toHaveAttribute("data-turn-hover", String(index));
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8);
  }
  const normal = async (page: Page) => page.locator("#sectionAxis").inputValue();

  test("two rings on the part centre about the plane's own axes: X and Y for a plane square to Z, in their colours, under the bed glyph", async ({ page }) => {
    await opened(page);
    await expect(badges(page)).toHaveText(["X", "Y"]);
    await expect(layer(page)).toHaveAttribute("data-frame", "bed");
    await glyphReadable(page, "#pane3d");
    // The plane passes through the part centre, so the arrow springs from the hub.
    const box = (await view(page).boundingBox())!;
    const hub = numbers(await view(page).getAttribute("data-ring-hub"));
    const foot = numbers(((await view(page).getAttribute("data-section-arrow")) ?? "").split(":")[0]);
    expect(Math.hypot(hub[0] - foot[0], hub[1] - foot[1])).toBeLessThan(3);
    expect(hub[0] / box.width, "on the part, not parked at the left edge").toBeGreaterThan(0.34);
    // Each ring in its axis's colour, by pixel: there with Section on, and not with it off (the outer wall's orange is
    // near X's red), and no corner chip.
    const points = (await layer(page).getAttribute("data-ring-points"))!.split(" ").map((entry) => numbers(entry.slice(2)));
    const hexes = [await cssVar(page, "--axis-x"), await cssVar(page, "--axis-y")];
    const seen = [await hueCount(page, points[0]!, hexes[0]!), await hueCount(page, points[1]!, hexes[1]!)];
    await page.locator('#toolRail [data-tool="section"]').click();
    await expect(page.locator("#sectionOn")).not.toBeChecked();
    await previewStill(page);
    for (const [i, axis] of ["x", "y"].entries()) {
      const without = await hueCount(page, points[i]!, hexes[i]!);
      expect(seen[i]!, `ring ${axis} shows ${hexes[i]}`).toBeGreaterThanOrEqual(3);
      expect(seen[i]! - without, `and the colour is the ring's, not the part's under it`).toBeGreaterThanOrEqual(3);
    }
    await expect(page.locator("#sectionReadout")).toHaveCount(0);
  });

  test("a drag reads out at the grip, Shift snaps it to 15° with ticks, and Esc puts the plane back", async ({ page }) => {
    await opened(page);
    await turn(page, 0);
    await expect(readout(page)).toHaveText(/^X \+3[2-5](\.\d)?°$/);
    await expect.poll(() => normal(page), { message: "the plane tilts with the drag" }).toBe("custom");
    await page.keyboard.down("Shift");
    await expect(readout(page)).toHaveText("X +30°");
    await expect(layer(page)).toHaveAttribute("data-ticks", "24");
    // Esc puts the plane back square to Z, with the button still down: the camera does not orbit.
    await page.keyboard.press("Escape");
    await expect(readout(page)).toBeHidden();
    await expect.poll(() => normal(page)).toBe("z");
    await previewStill(page);
    const hub = await view(page).getAttribute("data-ring-hub");
    const box = (await view(page).boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await previewStill(page);
    await expect(view(page), "an orbit would move the hub on screen").toHaveAttribute("data-ring-hub", hub!);
    expect(await normal(page), "nor did the moves after Esc turn the plane").toBe("z");
  });

  test("digits typed during a drag set the turn and Enter keeps it; the tilted plane's other ring is its own V, in the joint colour", async ({ page }) => {
    await opened(page);
    await turn(page, 0);
    await page.keyboard.type("30");
    await expect(readout(page)).toHaveText("X +30°");
    await expect(readout(page)).toHaveClass(/is-typing/);
    await page.keyboard.press("Enter");
    await expect(readout(page)).toBeHidden();
    await page.mouse.up();
    await expect.poll(() => normal(page)).toBe("custom");
    // Turned about X, X is still in the plane; the other ring lies on no bed axis.
    await page.mouse.move(1430, 990);
    await previewStill(page);
    await expect(badges(page)).toHaveText(["X", "V"]);
    const pose = await page.evaluate(() => { const probe = document.createElement("span"); probe.style.color = "var(--pose)"; document.body.append(probe); const c = getComputedStyle(probe).color; probe.remove(); return c; });
    await expect(badges(page).nth(1)).toHaveCSS("color", pose);
    // The Axis select squares it again, and the rings follow.
    await page.locator("#sectionAxis").selectOption("z");
    await expect(badges(page)).toHaveText(["X", "Y"]);
  });
});
