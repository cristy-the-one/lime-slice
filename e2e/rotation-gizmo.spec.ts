import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOff } from "./auto-slice";
import { linkInPose } from "./link-in-pose";
import type { Member } from "../src/assembly.ts";
import type { Affine } from "../src/model-space.ts";
import { settled } from "./settle";

/**
 * The one rotation gizmo (docs/plan-rotation-gizmo.md, section 10): for each use, its letters, its ring colours by pixel,
 * its frame glyph, the readout at the grip, a 15° snap, Esc and one undo. Step R1 is Pose Turn; step R2 adds the grabs,
 * Pose Move's right-drag and Prepare's Ctrl+right-drag; later steps add rows.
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
 * A grab's ring colours, read off the screen: each ring's axis colour is there at a point on it, read while the next
 * axis's key has lit that other ring (a lit ring is drawn brightened toward white, a dimmed one keeps its hue). The same
 * points are read again once `hide` has ended the grab: the colour drops, so it was the ring's and not what lies under
 * it (a selection outline or the bed grid can carry a little of a hue).
 */
async function grabColours(page: Page, scope: string, canvasId: string, hide: () => Promise<void>) {
  const layer = page.locator(`${scope} .rotation-gizmo`);
  const badges = page.locator(`${scope} .ring-badge`);
  const read: { at: [number, number]; hex: string; axis: string; seen: number }[] = [];
  for (const [i, axis] of ["x", "y", "z"].entries()) {
    const lit = (i + 1) % 3;
    await page.keyboard.press("xyz"[lit]!);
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
    // Rotate publishes the part's middle on screen; off again, no tool is open, as a grab is used.
    const rotate = page.locator('#toolRail .tool[data-tool="rotate"]');
    await rotate.click();
    await expect.poll(() => prepare(page).getAttribute("data-part-mid")).toBeTruthy();
    await settled(page);
    const [x, y] = numbers(await prepare(page).getAttribute("data-part-mid"));
    await rotate.click();
    await expect(rotate).toHaveAttribute("aria-pressed", "false");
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
