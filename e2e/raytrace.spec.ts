import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/jobs**", (route) => route.fulfill({ status: 404, json: { error: "not found" } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
});

test("Raytrace uses the Pose camera only for the assembled scene", async ({ page }) => {
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true, cudaDll: false } }));
  await page.route("**/api/raytrace/render", (route) => route.fulfill({ json: {
    ok: true, engine: "cycles", device: "rust-cpu", width: 1, height: 1,
    pngB64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  } }));
  await page.locator("#tabPose").click();
  await expect(page.locator("#pose")).toHaveAttribute("data-posed", /part:/);
  await page.keyboard.press("Control+Shift+r");
  await expect(page.locator("#rtFov")).toBeDisabled();
  const render = async () => {
    const request = page.waitForRequest("**/api/raytrace/render");
    await page.locator("#rtRun").click();
    const body = (await request).postDataJSON();
    await expect(page.locator("#rtRun")).toBeEnabled();
    return body;
  };
  const pose = await render();
  expect(pose.fov).toBe(40);
  expect(pose.up).toHaveLength(3);
  // A 20 mm cube is centred at the camera target. Check the actual serialized vertices.
  const mesh = Buffer.from(pose.parts[0].stlB64, "base64");
  for (const axis of [0, 1, 2]) {
    expect(Math.abs(mesh.readFloatLE(96 + axis * 4) - pose.target[axis])).toBeCloseTo(10);
  }
  await page.locator("#rtScene").selectOption("bed");
  const bed = await render();
  expect(bed.eye).toBeUndefined();
  expect(bed.target).toBeUndefined();
  expect(bed.parts).toHaveLength(1);
});

test("Live RT uploads geometry changes and releases each scene when done", async ({ page }) => {
  const materials: string[] = [], released: string[] = [];
  await page.route("**/api/raytrace/scene", (route) => {
    materials.push(route.request().postDataJSON().parts[0].material);
    return route.fulfill({ json: { ok: true, sceneId: String(materials.length) } });
  });
  await page.route("**/api/raytrace/frame", (route) => route.fulfill({
    body: Buffer.alloc(4), headers: { "X-Render-Width": "1", "X-Render-Height": "1" },
  }));
  await page.route("**/api/raytrace/release", (route) => {
    released.push(route.request().postDataJSON().sceneId);
    return route.fulfill({ json: { ok: true } });
  });
  await page.locator("#liveRaytraceBtn").click();
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  await page.locator("[data-pose-glass]").check();
  await expect.poll(() => materials).toEqual(["filament", "glass"]);
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#liveRaytraceBtn")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".rt-live-canvas")).toHaveCount(0);
  await expect.poll(() => released).toEqual(["1", "2"]);
});

test("A missing renderer leaves Pose usable", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/raytrace/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.locator("#raytraceBtn").click();
  await expect(page.locator("#rtBadge")).toHaveText("Unavailable");
  await expect(page.locator("#rtRun")).toBeDisabled();
  await expect(page.locator("#rtLiveBtn")).toBeDisabled();
  await page.locator("#rtClose").click();
  const request = page.waitForResponse("**/api/raytrace/scene", { timeout: 10000 });
  await page.locator("#liveRaytraceBtn").click();
  await request;
  await expect(page.locator("#liveRaytraceBtn")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".rt-live-canvas")).toHaveCount(0);
  expect(errors).toEqual([]);
});
