import { fakeRaytracer, openPose, rgbAt, setMaterial } from "./kit";
import { expect, test } from "@playwright/test";
import { idleEngine } from "./auto-slice";

const pngB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test.beforeEach(async ({ page }) => {
  await idleEngine(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/");
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-sample="calibration_cube_20mm.stl"]')?.click());
  await expect(page.locator("[data-plate-id='part']")).toBeVisible();
});

test("Raytrace uses the Pose camera only for the assembled scene", async ({ page }) => {
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true, cudaDll: false } }));
  const { asked, corners } = await fakeRaytracer(page, "render", { engine: "cycles", device: "rust-cpu", width: 1, height: 1, pngB64 });
  await page.locator("#tabPose").click();
  await expect(page.locator("#pose")).toHaveAttribute("data-posed", /part:/);
  await page.keyboard.press("Control+Shift+r");
  await expect(page.locator("#rtFov")).toBeDisabled();
  const render = async () => {
    const before = asked.length;
    await page.locator("#rtRun").click();
    await expect.poll(() => asked.length).toBe(before + 1);
    await expect(page.locator("#rtRun")).toBeEnabled();
    return asked.at(-1)!;
  };
  const pose = await render();
  expect(pose.fov).toBe(40);
  expect(pose.up).toHaveLength(3);
  // A 20 mm cube is centred at the camera target. Check where its corners stand.
  const stands = corners(pose.parts[0]!);
  expect(stands).toHaveLength(36);
  for (const corner of stands) for (const axis of [0, 1, 2]) expect(Math.abs(corner[axis]! - pose.target[axis]!)).toBeCloseTo(10);
  await page.locator("#rtScene").selectOption("bed");
  const bed = await render();
  expect(bed.eye).toBeUndefined();
  expect(bed.target).toBeUndefined();
  expect(bed.parts).toHaveLength(1);
  expect([pose.sent.length, bed.sent.length], "the cube goes over once").toEqual([1, 0]);
  const low = corners(bed.parts[0]!).map((corner) => corner[2]);
  expect([Math.min(...low), Math.max(...low)]).toEqual([expect.closeTo(0), expect.closeTo(20)]);
});

test("reopening Studio previews the composition without repeating an expensive GPU render", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("lime-slice-raytrace-prefs", JSON.stringify({
    resolution: "1920x1080", samples: 384, engine: "cycles",
  })));
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true, cudaDll: true } }));
  await page.route("**/api/raytrace/render", (route) => route.fulfill({ json: {
    ok: true, device: "cuda-gpu", width: 1, height: 1, engine: route.request().postDataJSON().engine,
    pngB64,
  } }));
  const first = page.waitForRequest("**/api/raytrace/render");
  await page.keyboard.press("Control+Shift+r");
  expect((await first).postDataJSON()).toMatchObject({ engine: "eevee", samples: 1, width: 640, height: 360 });
  await expect(page.locator("#rtRun")).toBeEnabled();
  await expect(page.locator("#rtSave")).toBeDisabled();
  await expect(page.locator("#rtSamples")).toHaveValue("384");
  const full = page.waitForRequest("**/api/raytrace/render");
  await page.locator("#rtRun").click();
  expect((await full).postDataJSON()).toMatchObject({ engine: "cycles", samples: 384, width: 1920, height: 1080 });
  await expect(page.locator("#rtSave")).toBeEnabled();
  await page.locator("#rtQuick").click();
  await expect(page.locator("#rtSave")).toHaveText("Save last render…");
  await expect(page.locator("#rtSave")).toBeEnabled();
});

test("a show-only part stays out of Pose and bed renders, and Clay greys the others", async ({ page }) => {
  await page.locator("#plateAddFile").setInputFiles("samples/overhang_ledge.stl");
  await expect(page.locator("#objectList .obj-row")).toHaveCount(2);
  await openPose(page);
  await page.locator("#posePanel [data-pose-action='select'][data-object='part']").click();
  await setMaterial(page, "nothing");
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true } }));
  await page.route("**/api/raytrace/render", (route) => route.fulfill({ json: {
    ok: true, device: "rust-cpu", width: 1, height: 1, engine: "cycles",
    pngB64,
  } }));
  await page.keyboard.press("Control+Shift+r");
  await page.locator("#rtClay").check();
  for (const scene of ["pose", "bed"]) {
    await page.locator("#rtScene").selectOption(scene);
    const request = page.waitForRequest("**/api/raytrace/render");
    await page.locator("#rtRun").click();
    expect((await request).postDataJSON().parts.map((p: { color: string }) => p.color)).toEqual(["#c9c5bd"]);
  }
});

test("Live RT follows a part that is dragged, under its handles, and sends its shape once", async ({ page }) => {
  const { asked, corners } = await fakeRaytracer(page, "scene", { sceneId: "one" }), released: string[] = [];
  const violet = [140, 40, 200] as const;
  await page.route("**/api/raytrace/frame", (route) => route.fulfill({
    body: Buffer.from([...violet, 255]), headers: { "X-Render-Width": "1", "X-Render-Height": "1" },
  }));
  await page.route("**/api/raytrace/release", (route) => {
    released.push(route.request().postDataJSON().sceneId);
    return route.fulfill({ json: { ok: true } });
  });
  await openPose(page);
  await page.locator("#posePanel [data-pose-action='select'][data-object='part']").click();
  await page.keyboard.press("m");
  await page.locator("#liveRaytraceBtn").click();
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  expect([asked.length, asked[0]!.sceneId, asked[0]!.sent.length]).toEqual([1, undefined, 1]);

  // The picture stands in for the parts, and the handles are drawn over it.
  const box = (await page.locator("#pose").boundingBox())!;
  const near = (rgb: readonly number[]) => Math.max(...rgb.map((v, i) => Math.abs(v - violet[i]!))) < 12;
  const arrow = (await page.locator("#pose").getAttribute("data-move-handles"))!.split(" ").find((row) => row.startsWith("arrow-x:"))!.split(":")[1]!.split(",").map(Number) as [number, number];
  await expect.poll(async () => near(await rgbAt(page, [box.x + box.width * 0.3, box.y + box.height * 0.2]))).toBe(true);
  expect(near(await rgbAt(page, arrow)), "the arrow shows").toBe(false);

  await expect(page.locator("#liveRaytraceBtn"), "the button shows that it is on, also without the mouse").not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  const left = () => Math.min(...corners(asked.at(-1)!.parts[0]!).map((corner) => corner[0]));
  const from = left();
  await page.mouse.move(...arrow);
  await page.mouse.down();
  await page.mouse.move(arrow[0] + 60, arrow[1] + 18, { steps: 6 });
  await expect.poll(left).toBeGreaterThan(from + 2);
  await expect(page.locator(".rt-live-canvas"), "the picture follows while the button is down").toBeVisible();
  expect(near(await rgbAt(page, [box.x + box.width * 0.3, box.y + box.height * 0.2]))).toBe(true);
  await page.mouse.up();
  const there = left();
  await page.keyboard.press("Control+z");
  await expect.poll(left).toBeCloseTo(from);
  expect(there).toBeGreaterThan(from + 2);

  await setMaterial(page, "glass");
  await expect.poll(() => asked.at(-1)!.parts[0]!.look.clear).toBeGreaterThan(0.5);
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  expect(asked.slice(1).every((ask) => ask.sceneId === "one" && !ask.sent.length), "the same scene goes on, and no shape again").toBe(true);
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#liveRaytraceBtn")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".rt-live-canvas")).toHaveCount(0);
  await expect.poll(() => released).toEqual(["one"]);
});

test("A missing renderer leaves Pose usable", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/raytrace/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.keyboard.press("Control+Shift+r");
  await expect(page.locator("#rtBadge")).toHaveText("Unavailable");
  await expect(page.locator("#rtRun")).toBeDisabled();
  await expect(page.locator("#rtLiveBtn")).toBeDisabled();
  await page.locator("#rtClose").click();
  const request = page.waitForResponse("**/api/raytrace/scene", { timeout: 10000 });
  await page.locator("#tabPose").click();
  await page.locator("#liveRaytraceBtn").click();
  await request;
  await expect(page.locator("#liveRaytraceBtn")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".rt-live-canvas")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Only lamps waits for a part that glows, and falls back to Night without one", async ({ page }) => {
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true } }));
  await page.route("**/api/raytrace/render", (route) => route.fulfill({ json: { ok: true, device: "rust-cpu", engine: "cycles", pngB64 } }));
  await page.locator("#tabPose").click();
  const only = page.locator('#rtLighting option[value="lamps"]'), lamp = page.locator('[data-pose-glow="part"]');
  await page.keyboard.press("Control+Shift+r");
  await expect(only).toBeDisabled();
  await expect(only).toHaveAttribute("title", /Turn up a part's Glow/);
  await page.locator("#rtClose").click();
  await lamp.fill("2500");
  await lamp.press("Tab");
  await page.keyboard.press("Control+Shift+r");
  await page.locator("#rtLighting").selectOption("lamps");
  const lit = page.waitForRequest("**/api/raytrace/render");
  await page.locator("#rtRun").click();
  expect((await lit).postDataJSON()).toMatchObject({ lighting: "lamps", parts: [{ glow: 2500 }] });
  await expect(page.locator("#rtRun")).toBeEnabled();
  await page.locator("#rtClose").click();
  await lamp.fill("0");
  await lamp.press("Tab");
  await page.keyboard.press("Control+Shift+r");
  await expect(page.locator("#rtLighting")).toHaveValue("night");
});

test("lights, a square finish and denoising follow the saved camera into Live RT", async ({ page }) => {
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true } }));
  await page.route("**/api/raytrace/render", (route) => route.fulfill({ json: {
    ok: true, device: "rust-cpu", engine: "cycles",
    pngB64,
  } }));
  await page.route("**/api/raytrace/scene", (route) => route.fulfill({ json: { ok: true, sceneId: "lit" } }));
  const frames: { engine: string; samples: number; denoise: number; lighting: string; backdrop: string; live: { moving: boolean; start: boolean; optix: boolean } }[] = [];
  await page.route("**/api/raytrace/frame", (route) => {
    frames.push(route.request().postDataJSON());
    return route.fulfill({ body: Buffer.alloc(4), headers: { "X-Render-Width": "1", "X-Render-Height": "1" } });
  });
  await page.route("**/api/raytrace/release", (route) => route.fulfill({ json: { ok: true } }));
  await page.locator("#tabPose").click();
  const lamp = page.locator('[data-pose-glow="part"]');
  await lamp.fill("8");
  await lamp.press("Tab");
  await expect(lamp).toHaveValue("8");
  await page.keyboard.press("Control+Shift+r");
  await page.locator("#rtLighting").selectOption("night");
  await page.locator("#rtUseBackdrop").check();
  await page.locator("#rtBackdrop").fill("#121b32");
  await page.locator("#rtDenoise").check();
  await expect(page.locator("#rtAmount")).toHaveText("50%");
  await page.locator("#rtStrength").fill("72");
  await page.locator("#rtRes").selectOption("2048x2048");
  const still = page.waitForRequest("**/api/raytrace/render");
  await page.locator("#rtRun").click();
  expect((await still).postDataJSON()).toMatchObject({
    width: 2048, height: 2048, lighting: "night", backdrop: "#121b32", denoise: 72, parts: [{ glow: 8 }],
  });
  await page.locator("#rtClose").click();
  await page.keyboard.press("Control+Shift+r");
  await expect(page.locator("#rtRes")).toHaveValue("2048x2048");
  await expect(page.locator("#rtAmount")).toHaveText("72%");
  await page.locator("#rtRes").selectOption("3840x2160");
  const full = page.waitForRequest("**/api/raytrace/render");
  await page.locator("#rtRun").click();
  expect((await full).postDataJSON()).toMatchObject({ width: 3840, height: 2160 });
  await page.locator("#rtLiveBtn").click();
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  expect(frames[0]).toMatchObject({ lighting: "night", backdrop: "#121b32", engine: "eevee", denoise: 0, samples: 1, live: { moving: true, optix: false } });
  // At rest samples add up to the saved count.
  const rest = () => frames.slice(frames.map((frame) => frame.live.start).lastIndexOf(true)).reduce((sum, frame) => sum + frame.samples, 0);
  await expect.poll(rest).toBe(64);
  expect(frames.at(-1)).toMatchObject({ lighting: "night", denoise: 72, live: { moving: false } });
  await page.locator("#rtLiveSettings").click();
  await page.locator("#rtEngine").selectOption("eevee");
  await page.locator("#rtLighting").selectOption("evening");
  await page.keyboard.press("Escape");
  await expect(page.locator("#rtLiveEngine")).toHaveValue("eevee");
  await expect(page.locator("#rtLiveStatus")).toContainText("eevee");
  await expect.poll(rest).toBe(4);
  expect(frames.at(-1)).toMatchObject({ lighting: "evening" });
  await expect(page.locator("#rtLiveDenoiser option[value=optix]")).toBeDisabled();
  await page.locator("#rtLiveExit").click();
  await page.keyboard.press("Control+z");
  await expect(lamp).toHaveValue("0");
  await page.keyboard.press("Control+Shift+z");
  await expect(lamp).toHaveValue("8");
});

test("Denoise adjusts the original still, remembers the strength and never retraces", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("lime-slice-raytrace-prefs", JSON.stringify({ denoise: true })));
  await page.route("**/api/raytrace/info", route => route.fulfill({ json: { available: true } }));
  let renders = 0;
  await page.route("**/api/raytrace/render", route => {
    renders++;
    expect(route.request().postDataJSON()).toMatchObject({ denoise: 50, retainForDenoise: true });
    return route.fulfill({ json: { ok: true, pngB64, denoiseId: "still-1" } });
  });
  const amounts: number[] = [];
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/raytrace/finish", async route => {
    const { denoiseId, denoise } = route.request().postDataJSON();
    expect(denoiseId).toBe("still-1");
    amounts.push(denoise);
    if (denoise === 35) await paused;
    await route.fulfill({ json: { ok: true, pngB64 } });
  });
  await page.route("**/api/raytrace/release", route => route.fulfill({ json: { ok: true } }));
  await page.keyboard.press("Control+Shift+r");
  await page.locator("#rtRun").click();
  const save = page.locator("#rtSave");
  await expect(save).toBeEnabled();
  const slider = page.getByRole("slider", { name: "Denoise strength" });
  await slider.fill("35");
  await expect.poll(() => amounts).toEqual([35]);
  await expect(save).toBeDisabled();
  await slider.fill("60");
  await slider.fill("85");
  resume();
  await expect(page.locator("#rtStatus")).toContainText("85%");
  await expect(save).toBeEnabled();
  await page.locator("#rtDenoise").uncheck();
  await expect(page.locator("#rtStatus")).toContainText("Original");
  await page.locator("#rtDenoise").check();
  await expect(slider).toHaveValue("85");
  await expect(save).toBeEnabled();
  expect(amounts).toEqual([35, 85, 0, 85]);
  expect(renders).toBe(1);
  const release = page.waitForRequest("**/api/raytrace/release");
  await page.locator("#rtClose").click();
  expect((await release).postDataJSON()).toEqual({ sceneId: "still-1" });
});

test("OptiX is offered in Live RT on an RTX card, used once chosen, and remembered", async ({ page }) => {
  await page.route("**/api/raytrace/info", (route) => route.fulfill({ json: { available: true, cudaDll: true, optix: true } }));
  await page.route("**/api/raytrace/scene", (route) => route.fulfill({ json: { ok: true, sceneId: "rtx" } }));
  await page.route("**/api/raytrace/release", (route) => route.fulfill({ json: { ok: true } }));
  const asked: boolean[] = [];
  await page.route("**/api/raytrace/frame", (route) => {
    const { live } = route.request().postDataJSON();
    asked.push(live.optix);
    return route.fulfill({ body: Buffer.alloc(4), headers: { "X-Render-Width": "1", "X-Render-Height": "1", "X-Render-Device": "cuda-gpu", "X-Render-Denoiser": live.optix ? "optix" : "lime" } });
  });
  await page.locator("#tabPose").click();
  await page.locator("#liveRaytraceBtn").click();
  const denoiser = page.locator("#rtLiveDenoiser");
  await expect(page.locator("#rtLiveStatus")).toContainText("64 spp");
  await expect(denoiser).toHaveValue("lime");
  expect(asked).not.toContain(true);
  await denoiser.selectOption("optix");
  await expect(page.locator("#rtLiveStatus")).toContainText("OptiX");
  await page.locator("#rtLiveExit").click();
  await page.locator("#liveRaytraceBtn").click();
  await expect(denoiser).toHaveValue("optix");
  await expect(page.locator("#rtLiveStatus")).toContainText("OptiX");
});
