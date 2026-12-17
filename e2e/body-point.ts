import { expect, type Page } from "@playwright/test";

/** Clearance a body press keeps from every move arrow's axis and from the hub, in pixels. */
export const BODY_CLEAR_PX = 24;

/**
 * A point on the selected part's body, clear of Prepare's move arrows, on the page. Move's arrows sit on the part
 * (docs/plan-rotation-gizmo.md, rule 5), so a press on the part's middle takes an arrow: a body drag presses here.
 *
 * `box` is the part's screen box on the page. Candidates lie in its middle half, so they are on the part even where a
 * box seen at an angle does not fill its rectangle; the one nearest the middle, `BODY_CLEAR_PX` clear of each arrow
 * from the hub to its tip, is taken.
 */
export async function bodyPoint(page: Page, box: { x: number; y: number; w: number; h: number }): Promise<{ x: number; y: number }> {
  const canvas = page.locator("#prepare");
  await expect(canvas).toHaveAttribute("data-move-grips", /^x:/);
  const frame = (await canvas.boundingBox())!;
  const arrows = ((await canvas.getAttribute("data-move-grips")) ?? "").split(" ").map((entry) => {
    const [, foot, , tip] = entry.split(":").map((p) => p.split(",").map(Number));
    // The arrows run from 0.2 to 0.78 of their unit: the hub is back along each from its foot.
    const hub = [foot![0]! - (tip![0]! - foot![0]!) * (0.2 / 0.58), foot![1]! - (tip![1]! - foot![1]!) * (0.2 / 0.58)];
    return { a: [frame.x + hub[0]!, frame.y + hub[1]!], b: [frame.x + tip![0]!, frame.y + tip![1]!] };
  });
  const clearance = (x: number, y: number) => Math.min(...arrows.map(({ a, b }) => {
    const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
    const t = Math.max(0, Math.min(1, ((x - a[0]!) * dx + (y - a[1]!) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
    return Math.hypot(x - a[0]! - t * dx, y - a[1]! - t * dy);
  }));
  const mid = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  let best: { x: number; y: number; far: number } | null = null;
  for (let fy = 0.25; fy <= 0.75; fy += 0.025) {
    for (let fx = 0.25; fx <= 0.75; fx += 0.025) {
      const x = box.x + box.w * fx, y = box.y + box.h * fy;
      if (clearance(x, y) < BODY_CLEAR_PX + 4) continue;
      const far = Math.hypot(x - mid.x, y - mid.y);
      if (!best || far < best.far) best = { x, y, far };
    }
  }
  expect(best, "a point on the part's body clear of the move arrows").not.toBeNull();
  expect(clearance(best!.x, best!.y), "the press is clear of every arrow and the hub").toBeGreaterThanOrEqual(BODY_CLEAR_PX);
  return { x: best!.x, y: best!.y };
}
