/**
 * Tandem in the window's own code, with the desktop bridge stubbed (the Tauri IPC only: lime-bridge events in,
 * receipts and the human context out). Found with the 6.1.0 Tandem beta on 2026-11-09, docs/plan-tandem.md:
 * - A: a Place field the person had committed and still had focused was stored again by the rebuild after an MCP
 *   snapshot, on the part the snapshot selected: a part moved by itself and was reported as the person's change.
 * - B: one part in conflict held back the whole snapshot, so nothing MCP did reached the window any more.
 * - Live shapes (wave 8, the eyeglasses session): an MCP shape commit on a part with a Model history in the window was
 *   held back and needed a reload. Now MCP's shape and history apply live, as one named undo step, every time.
 */
import { expect, test, type Page } from "@playwright/test";
import { autoSliceOnState, ORIGIN } from "../playwright.config";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fnv1aHex } from "../src/slice-action.ts";
import { mockModelTree, type MockSolid } from "./model-tree-mock";

function meshOf(file: string, name: string) {
  const stl = fs.readFileSync(path.resolve(file));
  const count = stl.readUInt32LE(80);
  const tris = new Float32Array(count * 9);
  for (let i = 0; i < count; i += 1) for (let k = 0; k < 9; k += 1) tris[i * 9 + k] = stl.readFloatLE(84 + i * 50 + 12 + k * 4);
  return { hash: fnv1aHex(new Uint8Array(stl)), count, mesh: { fileName: name, bytesB64: stl.toString("base64"), positionsB64: Buffer.from(tris.buffer).toString("base64") } };
}
const cube = meshOf("samples/calibration_cube_20mm.stl", "cube.stl");
const post = meshOf("samples/arc_post.stl", "frame.stl");
const H = cube.hash;
const meshes = { [H]: cube.mesh };
const row = (object: string, name: string, x: number, hash = H) => ({ object, name, scalePercent: 100, centered: false, offset: { x: x + 100, y: 100, z: 0 }, orient: [1, 0, 0, 0, 1, 0, 0, 0, 1], meshHash: hash });

type Receipt = { session: string; seq: number; outcome: string; held?: { object: string; name: string; kind: string }[]; replaced?: { object: string; name: string; kind: string }[]; reason?: string };
type Context = { humanChanges: { object: string }[]; conflicts: { object: string; reason: string }[] };

/** A slice the stubbed desktop engine answers with (`slice_model`), for a spec that needs a slice on screen. */
const sliceReply = fs.readFileSync(path.resolve("e2e/fixtures/cube-speed.json"), "utf8");

async function openWithBridge(page: Page, slice?: string) {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true } }));
  await page.addInitScript((reply) => {
    const w = window as unknown as Record<string, unknown>;
    const callbacks = new Map<number, (value: unknown) => void>();
    let next = 1;
    w.__receipts = [];
    w.__contexts = [];
    w.__slices = [];
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      transformCallback(callback: (value: unknown) => void) {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      convertFileSrc: (file: string) => file,
      invoke(cmd: string, args: Record<string, unknown>) {
        if (cmd === "plugin:event|listen") {
          if (args.event === "lime-bridge") w.__emitBridge = (payload: unknown) => callbacks.get(args.handler as number)?.({ event: "lime-bridge", id: 1, payload });
          // The file an MCP app_open asks the window to open, as the shell hands it over.
          if (args.event === "lime-open-file") w.__emitOpen = (payload: unknown) => callbacks.get(args.handler as number)?.({ event: "lime-open-file", id: 2, payload });
          return Promise.resolve(1);
        }
        // The Tandem light: an MCP server talked lately.
        if (cmd === "bridge_status") return Promise.resolve({ state: "connected", beta: true, port: 43129, source: "app", url: "http://127.0.0.1:43129/" });
        if (cmd === "bridge_receipt") (w.__receipts as unknown[]).push(args);
        else if (cmd === "bridge_human_context") (w.__contexts as unknown[]).push(args.context);
        else if (cmd === "take_launch_file") return Promise.resolve(null);
        else if (cmd === "slice_model" && reply) {
          (w.__slices as unknown[]).push(JSON.parse(args.payload as string));
          return Promise.resolve(reply);
        }
        else if (cmd !== "bridge_ready") return Promise.reject(new Error(`No ${cmd} in this test.`));
        return Promise.resolve(null);
      },
    };
  }, slice ?? "");
  await page.goto("/");
  await page.waitForFunction(() => typeof (window as unknown as { __emitBridge?: unknown }).__emitBridge === "function");
}

const emit = (page: Page, payload: unknown) => page.evaluate((p) => (window as unknown as { __emitBridge: (p: unknown) => void }).__emitBridge(p), payload);
/** The window's last word on `seq`: a waiting receipt is followed by the outcome under the same number. */
const receipt = (page: Page, seq: number, settled = true) => page.waitForFunction(([s, done]) => (window as unknown as { __receipts: Receipt[] }).__receipts.filter((r) => r.seq === s && (!done || r.outcome !== "waiting")).at(-1) ?? null, [seq, settled] as const).then((handle) => handle.jsonValue() as Promise<Receipt>);
const settledReceipt = (page: Page, seq: number) => page.evaluate((s) => (window as unknown as { __receipts: Receipt[] }).__receipts.some((r) => r.seq === s && r.outcome !== "waiting"), seq);
async function context(page: Page): Promise<Context> {
  // Kept: the context is published 50 ms after the last event, and only when it changed: no signal says "up to date".
  await page.waitForTimeout(250);
  return page.evaluate(() => (window as unknown as { __contexts: Context[] }).__contexts.at(-1)!);
}
async function centreX(page: Page, id: string): Promise<number> {
  await page.locator(`[data-plate-select="${id}"]`).click();
  // Selecting draws the list and the Place fields from the same handler: the pressed row means X is this part's.
  await expect(page.locator(`[data-plate-select="${id}"]`)).toHaveAttribute("aria-pressed", "true");
  return Number(await page.locator("#placeX").inputValue());
}
const tip = (page: Page, id: string) => page.locator(`[data-plate-select="${id}"]`).getAttribute("data-tip");
function tandemWarnings(page: Page): string[] {
  const said: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" && message.text().startsWith("Tandem")) said.push(message.text());
  });
  return said;
}

const requests = (page: Page) => page.evaluate(() => (window as unknown as { __slices: { pose: { translation: number[] } }[] }).__slices);
async function moveBox(page: Page, seq: number, x: number, scalePercent = 100) {
  await emit(page, { tool: seq === 1 ? "plate_sync" : "object_place", session: "s1", seq, ok: true, objectId: "obj_1",
    plate: [{ ...row("obj_1", "Box", x), scalePercent }], meshes });
  expect((await receipt(page, seq)).outcome).toBe("applied");
}

test.describe("automatic slicing with Tandem", () => {
  test.use({ storageState: autoSliceOnState(ORIGIN) });

  test("Preview waits for all MCP calls and the last edit, then slices the final placement once", async ({ page }) => {
    await openWithBridge(page, sliceReply);
    await moveBox(page, 1, 0);
    // The page's own clock, moved by hand: on a slow machine a real 1.1 s wait can outlast the 2 s of quiet it is under.
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
    const activity = (id: string, phase: string) => emit(page, { activity: { id, phase, tool: "model_build" } });
    await activity("first", "start");
    await page.locator("#tabPreview").click();
    await activity("second", "start");
    await moveBox(page, 2, 4, 110);
    await activity("first", "end");
    // Longer than the idle delay. One MCP call is still active.
    await page.clock.runFor(2300);
    expect(await requests(page)).toHaveLength(0);
    await activity("second", "end");
    await page.clock.runFor(1100);
    await moveBox(page, 3, 10);
    await page.clock.runFor(1100);
    expect(await requests(page)).toHaveLength(0);
    await moveBox(page, 4, 15);
    // A read between edits is still MCP activity, even without a plate snapshot.
    await page.clock.runFor(1100);
    await emit(page, { tool: "plate_list", session: "s1", seq: 5, ok: true });
    // Two seconds of quiet, counted from that read: not a moment before.
    await page.clock.runFor(1900);
    expect(await requests(page)).toHaveLength(0);
    await page.clock.resume();
    await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
    const calls = await requests(page);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveProperty("warmCache", false);
    expect(calls[0]!.pose.translation[0]).toBeCloseTo(125);
  });

  test("a quiet timer alone cannot slice and new MCP activity cancels the pending idle callback", async ({ page }) => {
    await openWithBridge(page, sliceReply);
    await moveBox(page, 1, 0);
    await page.locator("#tabPreview").click();
    // Withhold browser idle time until another tool takes over. Allow timed prefetch callbacks through.
    await page.evaluate(() => {
      const request = window.requestIdleCallback;
      const cancel = window.cancelIdleCallback;
      window.requestIdleCallback = (callback, options) => {
        if (options?.timeout !== undefined) return request.call(window, callback, options);
        document.body.dataset.waitingForIdle = "yes";
        return -1;
      };
      window.cancelIdleCallback = (handle) => {
        if (handle !== -1) return cancel.call(window, handle);
        window.requestIdleCallback = request;
        window.cancelIdleCallback = cancel;
        document.body.dataset.waitingForIdle = "cancelled";
      };
    });
    await expect(page.locator("body")).toHaveAttribute("data-waiting-for-idle", "yes");
    expect(await requests(page)).toHaveLength(0);
    await emit(page, { activity: { id: "moving", phase: "start", tool: "object_place" } });
    await expect(page.locator("body")).toHaveAttribute("data-waiting-for-idle", "cancelled");
    await moveBox(page, 2, 9);
    await emit(page, { activity: { id: "moving", phase: "end", tool: "object_place" } });
    await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
    const calls = await requests(page);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.pose.translation[0]).toBeCloseTo(119);
  });

  test("a hidden Preview defers work and an explicit Slice consumes the pending refresh", async ({ page }) => {
    await openWithBridge(page, sliceReply);
    await moveBox(page, 1, 0);
    await page.locator("#tabPreview").click();
    const hide = (hidden: boolean) => page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await hide(true);
    await moveBox(page, 2, 7);
    await page.waitForTimeout(2300);
    expect(await requests(page)).toHaveLength(0);
    await hide(false);
    await page.locator("#slice").click();
    await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
    await page.waitForTimeout(2300);
    expect(await requests(page)).toHaveLength(1);
  });
});

test("Auto-slice off also defers MCP placement changes in Preview", async ({ page }) => {
  await openWithBridge(page, sliceReply);
  await moveBox(page, 1, 0);
  await page.locator("#slice").click();
  await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
  await page.locator("#tabPreview").click();
  await moveBox(page, 2, 12);
  await expect(page.locator("#staleChip")).toContainText("Out of date");
  await page.waitForTimeout(2300);
  expect(await requests(page)).toHaveLength(1);
});

test("a 66-part LQFP reaches the window with every Tandem receipt applied", async ({ page }) => {
  const packets = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "e2e/tandem-lqfp.ts"], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  })) as { seq: number; tool: string; leftOut?: unknown[] }[];
  await openWithBridge(page);
  for (const packet of packets) {
    expect(packet.leftOut ?? []).toEqual([]);
    await emit(page, packet);
    expect((await receipt(page, packet.seq)).outcome, `${packet.seq} ${packet.tool}`).toBe("applied");
  }
  await expect(page.locator("[data-plate-select]")).toHaveCount(66);
});

test("a committed Place field still focused does not move the part MCP adds", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Sphere 1", -50), row("obj_3", "Box", 50)], meshes });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const sphere = await centreX(page, "obj_1");
  await page.locator("#placeX").fill(String(sphere - 7));
  await page.locator("#placeX").press("Enter");
  // Kept: the typed X lands as a step after the 280 ms edit settle; no signal tells a landed step from an open gesture.
  await page.waitForTimeout(400);
  await emit(page, { tool: "solid_new", session: "s1", seq: 2, ok: true, objectId: "obj_30", plate: [row("obj_1", "Sphere 1", -50), row("obj_3", "Box", 50), row("obj_30", "Duck", 80)], meshes });
  expect((await receipt(page, 2)).outcome).toBe("diverged");
  // Before the fix the Duck took the person's typed X and was reported as theirs.
  expect((await context(page)).humanChanges.map((change) => change.object)).toEqual(["obj_1"]);
  expect(await centreX(page, "obj_30")).toBeCloseTo(sphere + 130, 1);
  expect(await centreX(page, "obj_1")).toBeCloseTo(sphere - 7, 1);
  expect(warnings).toEqual([]);
});

test("a part both sides changed takes MCP's version live while the rest applies; Undo puts the person's back", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Sphere 1", -50), row("obj_3", "Box", 50)], meshes });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const box = await centreX(page, "obj_3");
  const sphere = await centreX(page, "obj_1");

  // Half-typed: the snapshot waits for the field, as it waits for a drag, and the receipt says so.
  await page.locator("#placeX").fill(String(sphere - 7));
  await emit(page, { tool: "object_duplicate", session: "s1", seq: 2, ok: true, objectId: "obj_22", plate: [row("obj_1", "Sphere 1", -30), row("obj_3", "Box", 70), row("obj_22", "Sphere 1 copy", 0)], meshes });
  const waiting = await receipt(page, 2, false);
  expect(waiting.outcome).toBe("waiting");
  expect(waiting.reason).toBe("typing");
  // Kept: proves an absence (no outcome while the field is half-typed); gives a wrong one time to be sent.
  await page.waitForTimeout(400);
  expect(await settledReceipt(page, 2)).toBe(false);
  await page.locator("#placeX").press("Enter");

  // Both moved Sphere 1: MCP's move shows (never held back), and the receipt names the person's edit it replaced.
  const second = await receipt(page, 2);
  expect(second.outcome).toBe("applied");
  expect(second.held).toBeUndefined();
  expect(second.replaced).toEqual([{ object: "obj_1", name: "Sphere 1", kind: "human-edits" }]);
  await expect(page.locator(".toast", { hasText: "Assistant: object duplicate on Sphere 1" })).toBeVisible();
  expect((await context(page)).conflicts).toEqual([]);
  expect(await centreX(page, "obj_3")).toBeCloseTo(box + 20, 1);
  expect(await centreX(page, "obj_22")).toBeCloseTo(sphere + 50, 1);
  expect(await centreX(page, "obj_1")).toBeCloseTo(sphere + 20, 1);

  // Undo in the window puts the person's X back; MCP's other changes stay (selections are steps too).
  await page.locator("#placeX").blur();
  expect((await context(page)).humanChanges).toEqual([]);
  for (let i = 0; i < 8 && (await context(page)).humanChanges.length === 0; i += 1) await page.keyboard.press("Control+z");
  await expect(page.locator(".toast", { hasText: "Undid Assistant: object duplicate on Sphere 1" })).toBeVisible();
  expect(await centreX(page, "obj_1")).toBeCloseTo(sphere - 7, 1);
  expect(await centreX(page, "obj_3")).toBeCloseTo(box + 20, 1);
  await expect(page.locator('[data-plate-select="obj_22"]')).toBeVisible();
  expect((await context(page)).humanChanges.map((change) => change.object)).toEqual(["obj_1"]);

  // MCP's next move of Sphere 1 applies live again.
  await emit(page, { tool: "object_place", session: "s1", seq: 3, ok: true, objectId: "obj_1", plate: [row("obj_1", "Sphere 1", -10), row("obj_3", "Box", 70), row("obj_22", "Sphere 1 copy", 0)] });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  expect(await centreX(page, "obj_1")).toBeCloseTo(sphere + 40, 1);
  expect(warnings).toEqual([]);
});

/** A box with no steps, and the same box with one cut: the history MCP's commit continues. */
const boxRoot = { primitive: "box", origin: [0, 0, 0], size: [20, 20, 20], radius: 5, height: 10, turn: [0, 0, 0] };
const rootNode = { id: 0, parent: null, op: null, fingerprint: null };
const cutNode = { id: 1, parent: 0, op: { kind: "boolean", op: "cut", primitive: "cylinder", origin: [10, 10, 0], size: [1, 1, 1], radius: 3, height: 20, turn: [0, 0, 0] }, fingerprint: null };
const before = { tree: { nodes: [rootNode], current: 0, committed: 0, nextId: 1, rootPrimitive: boxRoot } };
const after = { tree: { nodes: [rootNode, cutNode], current: 1, committed: 1, nextId: 2, rootPrimitive: boxRoot } };

test("an MCP shape commit on a part with a Model history in the window shows live, and Ctrl+Z puts the window's back", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  await expect(page.locator("#tandemBridge")).toBeVisible();
  await expect(page.locator("#tandemBridgeText")).toHaveText("Tandem: connected");
  // The window holds the frame's Model history, as after opening the project MCP saved (another MCP process then).
  await emit(page, { tool: "plate_sync", session: "s0", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Glasses frame", 0)], meshes, modelHistories: { obj_1: before } });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${cube.count} triangles`);

  // MCP fuses onto it and commits: shape and history replace the window's, live. A fast-forward: nothing reported lost.
  await emit(page, { tool: "model_commit", session: "s1", seq: 5, ok: true, objectId: "obj_1", change: "Fuse Ornament gear", commit: { object: "obj_1", meshHash: post.hash }, plate: [row("obj_1", "Glasses frame", 0, post.hash)], meshes: { [post.hash]: post.mesh }, modelHistories: { obj_1: after } });
  const committed = await receipt(page, 5);
  expect(committed.outcome).toBe("applied");
  expect(committed.replaced).toBeUndefined();
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  await expect(page.locator(".toast", { hasText: "Assistant: Fuse Ornament gear on Glasses frame" })).toBeVisible();

  // One Ctrl+Z: the window's shape is back, said by name.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${cube.count} triangles`);
  await expect(page.locator(".toast", { hasText: "Undid Assistant: Fuse Ornament gear on Glasses frame" })).toBeVisible();
  // Redo takes MCP's again.
  await page.keyboard.press("Control+y");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  expect(warnings).toEqual([]);
});

// Found with 8.11.0 on 2026-12-24 (a crane of 97 parts built by a recipe): run again with a change, the recipe draws its
// parts anew, and the receipt named each as the person's own history. The window only held what MCP had sent.
test("a part a recipe draws anew is not reported as the person's, and Ctrl+Z still brings the last one back", async ({ page }) => {
  await openWithBridge(page);
  await expect(page.locator("#tandemBridgeText")).toHaveText("Tandem: connected");
  await emit(page, { tool: "recipe_run", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Mast", 0)], meshes, modelHistories: { obj_1: before } });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const anew = { tree: { ...after.tree, rootPrimitive: { ...boxRoot, size: [30, 30, 30] } } };
  await emit(page, { tool: "recipe_run", session: "s1", seq: 2, ok: true, objectId: "obj_1", plate: [row("obj_1", "Mast", 0, post.hash)], meshes: { [post.hash]: post.mesh }, modelHistories: { obj_1: anew } });
  const drawn = await receipt(page, 2);
  expect(drawn.outcome).toBe("applied");
  expect(drawn.replaced).toBeUndefined();
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${cube.count} triangles`);
});

// Found with 9.3.0 on 2026-12-26 (a theatre of 181 parts): each part cut with another part came as a mesh, "This object
// is a mesh", since a history that names another part was refused.
test("a part cut with another part comes with its steps, whether that part is new, on the plate already or gone", async ({ page }) => {
  // The modeler answers a cube for a box and a smaller one for a cut, and a join only once its tool's history is open.
  const solid = (size: number): MockSolid => {
    const at = (x: number, y: number, z: number) => [x * size, y * size, z * size];
    const face = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
    const [o, x, y, xy, z, xz, yz, xyz] = [at(0, 0, 0), at(1, 0, 0), at(0, 1, 0), at(1, 1, 0), at(0, 0, 1), at(1, 0, 1), at(0, 1, 1), at(1, 1, 1)];
    return { volumeMm3: size ** 3, positions: [face(o!, y!, xy!, x!), face(z!, xz!, xyz!, yz!), face(o!, x!, xz!, z!), face(y!, yz!, xyz!, xy!), face(o!, z!, yz!, y!), face(x!, xy!, xyz!, xz!)].flat(), triangles: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5], faces: Array.from({ length: 6 }, (_, id) => ({ id, areaMm2: size * size })), edges: [{ id: 0, lengthMm: size, points: [...o!, ...x!] }] };
  };
  await mockModelTree(page, { open: () => solid(20), apply: (request, _parent, tool) => ((request.op as { kind?: string }).kind === "join" && !tool ? { error: "The join came without its tool." } : solid(10)) });
  await openWithBridge(page);
  await page.evaluate(() => {
    const shell = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: { payload: string }) => Promise<unknown> } }).__TAURI_INTERNALS__;
    const rest = shell.invoke;
    shell.invoke = (cmd, args) => (cmd === "model_tree" ? fetch("/api/model/tree", { method: "POST", headers: { "content-type": "application/json" }, body: args.payload }).then((reply) => reply.text()) : rest(cmd, args));
  });
  await expect(page.locator("#tandemBridgeText")).toHaveText("Tandem: connected");
  const joinNode = { id: 1, parent: 0, op: { kind: "join", op: "cut", tool: { object: "obj_2", node: 0, name: "Slot tool" }, relative: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, keepTool: true }, fingerprint: null };
  const joined = { tree: { nodes: [rootNode, joinNode], current: 1, committed: 1, nextId: 2, rootPrimitive: boxRoot } };
  const toolRoot = { ...boxRoot, size: [4, 30, 4] };
  const tool = { tree: { ...before.tree, rootPrimitive: toolRoot } };
  const steps = async (id: string) => {
    await page.locator("#tabPrepare").click();
    await page.locator(`[data-plate-select="${id}"]`).click();
    await page.locator("#tabModel").click();
    await expect(page.locator("#modelHistory")).toContainText("Cut Slot tool");
    await expect(page.locator("#modelHistory")).toContainText("Box 4×30×4");
    await expect(page.locator("#modelReadout"), "and builds from both").toContainText("Volume 1000 mm³");
    await expect(page.getByText("This object is a mesh")).toBeHidden();
  };
  const noToast = () => expect(page.locator(".toast", { hasText: "as a mesh" })).toHaveCount(0);

  // Both new, in one message.
  await emit(page, { tool: "recipe_run", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Wave", 0), row("obj_2", "Slot tool", 40, post.hash)], meshes: { ...meshes, [post.hash]: post.mesh }, modelHistories: { obj_1: joined, obj_2: tool } });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await steps("obj_1");
  // A new part cut with the one that stands here already: its history rides beside.
  await emit(page, { tool: "model_apply", session: "s1", seq: 2, ok: true, objectId: "obj_3", plate: [row("obj_1", "Wave", 0), row("obj_2", "Slot tool", 40, post.hash), row("obj_3", "Second wave", -40)], meshes, modelHistories: { obj_3: joined }, modelTools: [{ id: "obj_2", name: "Slot tool", modelTree: tool.tree }] });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await steps("obj_3");
  // The tool part is gone from the plate, and a third is cut with it.
  await emit(page, { tool: "model_apply", session: "s1", seq: 3, ok: true, objectId: "obj_4", plate: [row("obj_1", "Wave", 0), row("obj_3", "Second wave", -40), row("obj_4", "Back wave", 0)], meshes, modelHistories: { obj_4: joined }, modelTools: [{ id: "obj_2", name: "Slot tool", modelTree: tool.tree }] });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  await steps("obj_4");
  await steps("obj_1");
  await noToast();
  // One whose tool did not come is a mesh, and the window says so.
  await emit(page, { tool: "model_apply", session: "s1", seq: 4, ok: true, objectId: "obj_5", plate: [row("obj_1", "Wave", 0), row("obj_3", "Second wave", -40), row("obj_4", "Back wave", 0), row("obj_5", "Lost wave", 80)], meshes, modelHistories: { obj_5: joined } });
  expect((await receipt(page, 4)).outcome).toBe("applied");
  await expect(page.locator(".toast", { hasText: "Tandem showed Lost wave as a mesh" })).toBeVisible();
});

// Found with 6.3.0 on 2026-11-10 (a crab built over MCP): a helmet fused onto the carapace and committed showed in
// Prepare, but in Pose the carapace stood below the crab. The window dropped the part's place in Model's shared space
// when its new mesh arrived, and a part with none reads as standing at the origin.
test("a part MCP gives a new shape keeps its place in the assembly", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const at = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  const part = (object: string, name: string, x: number, z: number, hash = H) => ({ ...row(object, name, x, hash), modelPose: at(z) });
  const lift = async () => {
    const raw = await page.locator("#pose").getAttribute("data-posed");
    const box = Object.fromEntries((raw ?? "").split(" ").filter(Boolean).map((entry) => [entry.split(":")[0]!, entry.split(":")[1]!.split(",").map(Number)]));
    return box.obj_2 && box.obj_1 ? box.obj_2[2]! - box.obj_1[2]! : NaN;
  };
  // The legs at the origin and the carapace 28 mm up, as model_place left them.
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_2", plate: [part("obj_1", "Legs", -40, 0), part("obj_2", "Carapace", 40, 28)], meshes });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect.poll(lift, "a new part stands where MCP placed it").toBeCloseTo(28, 1);

  // A commit from a server that sends no place (6.3.0 and older): the window keeps the one it has.
  await emit(page, { tool: "model_commit", session: "s1", seq: 2, ok: true, objectId: "obj_2", change: "Fuse Helmet", commit: { object: "obj_2", meshHash: post.hash }, plate: [part("obj_1", "Legs", -40, 0), row("obj_2", "Carapace", 40, post.hash)], meshes: { [post.hash]: post.mesh } });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect(page.locator("#pose")).toHaveAttribute("data-posed", /obj_2:/);
  await expect.poll(lift, "the edited part stays in its assembly").toBeCloseTo(28, 1);

  // A commit that carries a place: the new shape comes with the server's place for it.
  await emit(page, { tool: "model_commit", session: "s1", seq: 3, ok: true, objectId: "obj_2", change: "Raise Carapace", commit: { object: "obj_2", meshHash: H }, plate: [part("obj_1", "Legs", -40, 0), part("obj_2", "Carapace", 40, 40)], meshes });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect.poll(lift, "a new shape takes MCP's place for it").toBeCloseTo(40, 1);

  // A placement alone, MCP's place unchanged, leaves the window's place as it is: a move on the plate is not a move in
  // the assembly. (Until 2026-12-02 this step sent a changed place with object_place and pinned that the window ignored
  // it; since the live mirror, a place MCP changed is MCP's assembly edit and applies, as below.)
  await emit(page, { tool: "object_place", session: "s1", seq: 4, ok: true, objectId: "obj_2", plate: [part("obj_1", "Legs", -40, 0), part("obj_2", "Carapace", 55, 40)], meshes });
  expect((await receipt(page, 4)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect.poll(lift, "a move on the plate does not change the place in the assembly").toBeCloseTo(40, 1);
  expect(warnings).toEqual([]);
});

// Found 2026-12-02 on 7.10.0 with the bridge connected: model_place (link, joint, spring seats, travel) got no receipt
// and never reached the window; a part made or edited in Model showed only after model_commit.
test("an assembly edit from MCP reaches Pose live: the place it set and its assemblies, with a receipt", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const at = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  const part = (object: string, name: string, x: number, z: number) => ({ ...row(object, name, x), modelPose: at(z) });
  const lift = async () => {
    const raw = await page.locator("#pose").getAttribute("data-posed");
    const box = Object.fromEntries((raw ?? "").split(" ").filter(Boolean).map((entry) => [entry.split(":")[0]!, entry.split(":")[1]!.split(",").map(Number)]));
    return box.obj_2 && box.obj_1 ? box.obj_2[2]! - box.obj_1[2]! : NaN;
  };
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [part("obj_1", "Block", -40, 0), part("obj_2", "Retainer", 40, 0)], meshes, assemblies: [] });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  // model_place {object: Retainer, to: Block, z: 30}: the link and the place.
  const linked = [{ id: "asm_1", name: "Valve", members: [{ object: "obj_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "obj_2", parent: "obj_1", offset: [0, 0, 30], turn: [0, 0, 0], joint: { kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20 } }] }];
  await emit(page, { tool: "model_place", session: "s1", seq: 2, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", -40, 0), { ...part("obj_2", "Retainer", 40, 30), frame: "part" }], assemblies: linked });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect.poll(lift, "the place model_place set shows in Pose").toBeCloseTo(30, 1);
  await expect(page.locator('[data-pose-assembly="asm_1"]')).toContainText("Valve");
  await expect(page.locator('[data-pose-assembly="asm_1"]')).toContainText("2 parts");
  // model_place {object: Retainer, travel: 5}: the slide moves it; the assemblies stay as they were and are not resent.
  await emit(page, { tool: "model_place", session: "s1", seq: 3, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", -40, 0), { ...part("obj_2", "Retainer", 40, 25), frame: "part" }] });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect.poll(lift, "the travel shows in Pose").toBeCloseTo(25, 1);
  await expect(page.locator('[data-pose-assembly="asm_1"]')).toBeVisible();
  // model_place {object: Retainer, glass: true}: Pose draws it see-through.
  await emit(page, { tool: "model_place", session: "s1", seq: 4, ok: true, objectId: "obj_2", plate: [{ ...part("obj_1", "Block", -40, 0), glass: false }, { ...part("obj_2", "Retainer", 40, 25), frame: "part", glass: true }] });
  expect((await receipt(page, 4)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await page.locator('#posePanel [data-object="obj_2"]').click();
  await expect(page.locator('[data-pose-glass="obj_2"]')).toBeChecked();
  expect(warnings).toEqual([]);
});

test("a part made or edited in Model over MCP shows before any commit; one MCP could not send is said", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  // solid_new: the kernel's mesh of the new solid, with its history at that step.
  await emit(page, { tool: "solid_new", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Block", 0)], meshes, modelHistories: { obj_1: before } });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${cube.count} triangles`);
  // model_apply, not committed: the new shape and the history at the new step.
  await emit(page, { tool: "model_apply", session: "s1", seq: 2, ok: true, objectId: "obj_1", plate: [row("obj_1", "Block", 0, post.hash)], meshes: { [post.hash]: post.mesh }, modelHistories: { obj_1: after } });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  // A part MCP made that did not fit in the message: the window says so, keeps what it has, and the slice is stale.
  await emit(page, { tool: "solid_new", session: "s1", seq: 3, ok: true, objectId: "obj_2", plate: [row("obj_1", "Block", 0, post.hash)], leftOut: [{ object: "obj_2", name: "Dome", why: "too-large" }] });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  await expect(page.locator(".toast", { hasText: "Dome from MCP did not arrive" })).toBeVisible();
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  expect(warnings).toEqual([]);
});

// Found 2026-12-02 (F): the window asked "Discard unsaved changes?" when MCP's app_open opened the project MCP had just
// saved, right after the person had started a new project. What made it dirty was MCP's own parts arriving (every
// applied snapshot that changes the plate ran the window's place, which marks the project dirty), not the person.
// Found 2027-01-01: the list was filled only on entering Pose, and an animation made over MCP never came.
test("Pose lists an animation MCP makes while it is in front, by the name it was given, and keeps it with the project", async ({ page }) => {
  await openWithBridge(page);
  const plate = [row("obj_1", "Base", 0), row("obj_2", "Arm", 40)], me = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  const assemblies = [{ id: "asm_1", name: "Machine", members: [{ object: "obj_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "obj_2", parent: "obj_1", offset: [40, 0, 0], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle: 0 } }] }];
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, plate: plate.map((one) => ({ ...one, modelPose: me })), meshes, assemblies });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await expect(page.locator("[data-assembly-head]")).toHaveCount(1);
  const choice = page.locator("[data-pose-animation='choice']");
  await expect(choice).toHaveCount(0);
  const source = "//! api: 1.34\nfn main() {}\n";
  await emit(page, { tool: "pose_animate", session: "s1", seq: 2, ok: true, plate, animations: { "serval-stands-up": { source, title: "Serval stands up", api: "1.34", params: {}, assembly: "asm_1" } } });
  await expect(choice.locator("option")).toHaveText(["Serval stands up"]);
  await emit(page, { tool: "pose_animate", session: "s1", seq: 3, ok: true, plate, animations: { "serval-stands-up": { source, title: "Serval stands up", api: "1.34", params: {}, assembly: "asm_1" }, walk: { source, params: {}, assembly: "asm_1" } } });
  await expect(choice.locator("option")).toHaveText(["Serval stands up", "walk"]);
});

test("a file MCP opens through the bridge does not ask to discard MCP's own mirrored parts; the person's edits still ask", async ({ page }) => {
  await openWithBridge(page);
  await page.waitForFunction(() => typeof (window as unknown as { __emitOpen?: unknown }).__emitOpen === "function");
  const open = () => page.evaluate(() => (window as unknown as { __emitOpen: (p: unknown) => void }).__emitOpen({ name: "saved.lime", bytesB64: btoa("not a project") }));
  await emit(page, { tool: "project_create", session: "s1", seq: 1, ok: true, plate: [] });
  await emit(page, { tool: "solid_new", session: "s1", seq: 2, ok: true, objectId: "obj_1", plate: [row("obj_1", "Block", 0)], meshes });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await open();
  // No question: the file is read (this one is not a project, so it says so, with Retry).
  await expect(page.locator(".toast", { hasText: "Retry" })).toBeVisible();
  await expect(page.getByText("Discard unsaved changes?")).toHaveCount(0);
  // The person's own edit is unsaved work: now the open asks.
  await page.locator('[data-plate-select="obj_1"]').click();
  await page.locator("#placeX").fill("60");
  await page.locator("#placeX").press("Enter");
  await page.locator("#placeX").blur();
  await open();
  await expect(page.getByText("Discard unsaved changes?")).toBeVisible();
});

/** The Pose view's assembled boxes, by part: `[minX, minY, minZ, maxX, maxY, maxZ]`. */
async function posedBoxes(page: Page): Promise<Record<string, number[]>> {
  await page.locator("#tabPose").click();
  await expect.poll(async () => (await page.locator("#pose").getAttribute("data-posed")) ?? "").not.toBe("");
  const raw = (await page.locator("#pose").getAttribute("data-posed")) ?? "";
  return Object.fromEntries(raw.split(" ").filter(Boolean).map((entry) => [entry.split(":")[0]!, entry.split(":")[1]!.split(",").map(Number)]));
}

/** Where the window shows a part on the plate: the centre its Place fields give (selecting it, as a person would). */
async function plateCentre(page: Page, id: string): Promise<[number, number]> {
  if ((await page.locator("#tabPrepare").getAttribute("aria-selected")) !== "true") await page.locator("#tabPrepare").click();
  await page.locator(`[data-plate-select="${id}"]`).click();
  await expect(page.locator(`[data-plate-id="${id}"]`)).toHaveAttribute("data-selected", "true");
  return [Number(await page.locator("#placeX").inputValue()), Number(await page.locator("#placeY").inputValue())];
}
const turnZ = (degrees: number, t: [number, number, number]) => {
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  return { m: [c, -s, 0, s, c, 0, 0, 0, 1], t };
};

/**
 * The person's two boxes (an earlier server's parts are the window's own), and MCP's base and arm on a hinge in its
 * session. Box 1 stands on the bed's centre, where MCP drops a new solid.
 */
async function personAndMcp(page: Page) {
  const at = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  await emit(page, { tool: "plate_sync", session: "earlier", seq: 1, ok: true, objectId: "p_1", plate: [{ ...row("p_1", "Box 1", 0), centered: true, modelPose: at(0) }, { ...row("p_2", "Box 2", -60), modelPose: at(0) }], meshes });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const arm = (angle: number) => [{ id: "asm_1", name: "Crane", members: [{ object: "obj_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "obj_2", parent: "obj_1", offset: [0, 0, 30], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 0, 1], angle } }] }];
  const base = { ...row("obj_1", "MCP base", 60), modelPose: at(0), glass: false };
  const armRow = (angle: number) => ({ ...row("obj_2", "MCP arm", 90), modelPose: turnZ(angle, [0, 0, 30]), frame: "part", glass: false });
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_2", plate: [base, armRow(0)], meshes, assemblies: arm(0) });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  return { base, armRow, arm };
}

/**
 * The window's own word on where the person is: the stage and selected part it reports (`session_info.tandem.human`),
 * once the context published after `seq`'s receipt says so (the window publishes it after each applied snapshot).
 */
async function expectWhere(page: Page, want: { stage: string; selected: string | null }, message = "") {
  await expect.poll(() => page.evaluate(() => {
    const last = (window as unknown as { __contexts: { stage: string; selected: string | null }[] }).__contexts.at(-1);
    return last ? { stage: last.stage, selected: last.selected } : null;
  }), message).toEqual(want);
}

// Found 2026-12-02 on 7.10.1 (three times, confirmed by the owner): the window was on Pose, one MCP call was mirrored
// (solid_new, or model_place {angle} on a part already mirrored), and the window was on Prepare with MCP's part selected.
// The mirror went through the window's own Add path, which goes to Prepare, selects the new part and frames the camera.
for (const stage of ["model", "pose", "prepare", "preview", "gcode"] as const) {
  test(`a mirrored solid_new and model_place {angle} leave a person on ${stage} with their selection; the view shows the change`, async ({ page }) => {
    const warnings = tandemWarnings(page);
    const sliced = stage === "preview" || stage === "gcode";
    await openWithBridge(page, sliced ? sliceReply : undefined);
    const { base, armRow, arm } = await personAndMcp(page);
    // The person selects their Box 2 and goes to the stage they work in; on Preview and G-code with a slice made.
    await page.locator("#tabPrepare").click();
    await page.locator('[data-plate-select="p_2"]').click();
    if (sliced) {
      await page.locator("#slice").click();
      await expect(page.locator("#export")).toHaveAttribute("data-slice", "current");
    }
    const tab = { model: "#tabModel", pose: "#tabPose", prepare: "#tabPrepare", preview: "#tabPreview", gcode: "#tabGcode" }[stage];
    await page.locator(tab).click();
    await expect(page.locator(tab)).toHaveAttribute("aria-selected", "true");
    await expectWhere(page, { stage, selected: "Box 2" });
    const armBefore = stage === "pose" ? (await posedBoxes(page)).obj_2! : [];
    const plate = page.locator("#prepare");
    await expect(plate).toHaveAttribute("data-plate-objects", "4");

    // solid_new: a new part, at the bed's centre as MCP places one.
    const post = { ...row("obj_3", "MCP post", 0), centered: true, modelPose: { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] }, placedByDefault: true };
    await emit(page, { tool: "solid_new", session: "s1", seq: 2, ok: true, objectId: "obj_3", plate: [base, armRow(0), post], meshes, modelHistories: { obj_3: before } });
    expect((await receipt(page, 2)).outcome).toBe("applied");
    await expect(page.locator(tab)).toHaveAttribute("aria-selected", "true");
    await expectWhere(page, { stage, selected: "Box 2" }, "after solid_new");
    await expect(plate).toHaveAttribute("data-plate-objects", "5");

    // model_place {object: MCP arm, angle: 30}: the arm turns on its hinge.
    await emit(page, { tool: "model_place", session: "s1", seq: 3, ok: true, objectId: "obj_2", plate: [base, armRow(30), post], assemblies: arm(30) });
    expect((await receipt(page, 3)).outcome).toBe("applied");
    await expect(page.locator(tab)).toHaveAttribute("aria-selected", "true");
    await expectWhere(page, { stage, selected: "Box 2" }, "after model_place");

    // The view the person is in shows the change.
    if (stage === "pose") {
      // The turned arm's box grows by the turn (a 20 mm cube turned 30 degrees is 27.3 mm across).
      await expect.poll(async () => { const box = (await posedBoxes(page)).obj_2!; return Math.round(box[3]! - box[0]!) - Math.round(armBefore[3]! - armBefore[0]!); }).toBeGreaterThan(5);
      await expect(page.locator("#posePanel")).toBeVisible();
    } else if (stage === "prepare") {
      await expect(page.locator('[data-plate-select="obj_3"]')).toBeVisible();
      await expect(page.locator('[data-plate-id="p_2"]')).toHaveAttribute("data-selected", "true");
    } else if (stage === "model") {
      await expect(page.locator("#modelBody")).toBeVisible();
    } else {
      // Preview and G-code: the slice on screen is marked out of date, nothing else.
      await expect(page.locator(stage === "preview" ? "#previewBody" : "#tabGcode")).toBeVisible();
      await expect(page.locator("#export")).toHaveAttribute("data-slice", "first");
      await expect(page.locator("#staleChip")).toBeVisible();
    }
    expect((await context(page)).humanChanges).toEqual([]);
    expect(warnings).toEqual([]);
  });
}

// Found 2026-12-02 on 7.10.1: with the owner's two boxes on the plate, MCP's new parts arrived on the bed's centre, on
// the boxes ("Box 1 overlaps MCP post; Box 1 overlaps MCP arm"). The window puts a new part MCP dropped on the person's
// parts where its own Add would, says where in the receipt, and keeps the person's parts and MCP's own moves.
test("new MCP parts dropped on the person's parts take free plate space; the person's stay; MCP's own place stands", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const { base, armRow } = await personAndMcp(page);
  const box1 = await plateCentre(page, "p_1");
  const box2 = await plateCentre(page, "p_2");
  const ident = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  const post = { ...row("obj_3", "MCP post", 0), centered: true, modelPose: ident };
  const beam = { ...row("obj_4", "MCP beam", 0), centered: true, modelPose: ident };
  // solid_new marks the part it made on its default spot; only such a part is parked.
  const made = <T extends object>(part: T) => ({ ...part, placedByDefault: true });
  await emit(page, { tool: "solid_new", session: "s1", seq: 2, ok: true, objectId: "obj_3", plate: [base, armRow(0), made(post)], meshes });
  const first = await receipt(page, 2) as Receipt & { parked?: { object: string; name: string; offset: { x: number; y: number; z: number } }[] };
  expect(first.outcome).toBe("applied");
  expect(first.parked?.map((row) => [row.object, row.name])).toEqual([["obj_3", "MCP post"]]);
  await emit(page, { tool: "solid_new", session: "s1", seq: 3, ok: true, objectId: "obj_4", plate: [base, armRow(0), post, made(beam)], meshes });
  const second = await receipt(page, 3) as typeof first;
  expect(second.parked?.map((row) => row.object)).toEqual(["obj_4"]);

  // No part of the person's overlaps one of MCP's; the person's have not moved.
  await page.locator("#tabPrepare").click();
  await expect(page.locator("#plateOverlap")).toHaveCount(0);
  await expect(page.locator("#prepare")).toHaveAttribute("data-plate-overlap", "0");
  expect(await plateCentre(page, "p_1")).toEqual(box1);
  expect(await plateCentre(page, "p_2")).toEqual(box2);
  expect((await context(page)).humanChanges).toEqual([]);

  // MCP takes the window's places (its plate_list then shows them, mcp/tandem-park.test.ts) and sends them: nothing moves.
  const postAt = await plateCentre(page, "obj_3");
  const settled = (id: string, receipt: typeof first) => ({ centered: false, offset: { ...receipt.parked!.find((row) => row.object === id)!.offset } });
  await emit(page, { tool: "object_place", session: "s1", seq: 4, ok: true, objectId: "obj_1", plate: [base, armRow(0), { ...post, ...settled("obj_3", first) }, { ...beam, ...settled("obj_4", second) }] });
  const agreed = await receipt(page, 4) as typeof first;
  expect(agreed.outcome).toBe("applied");
  expect(agreed.parked).toBeUndefined();
  expect(await plateCentre(page, "obj_3")).toEqual(postAt);
  expect((await context(page)).humanChanges).toEqual([]);

  // A part MCP places itself (object_place) keeps MCP's place, here back on the person's Box 1: MCP's explicit choice.
  await emit(page, { tool: "object_place", session: "s1", seq: 5, ok: true, objectId: "obj_3", plate: [base, armRow(0), post, { ...beam, ...settled("obj_4", second) }] });
  const moved = await receipt(page, 5) as typeof first;
  expect(moved.parked).toBeUndefined();
  expect(await plateCentre(page, "obj_3")).toEqual(box1);
  await expect(page.locator("#plateOverlap")).toContainText("Box 1 overlaps MCP post");
  expect(warnings).toEqual([]);
});

// Review of #983: the window parked any part it had not seen that landed on the person's, so a saved project's layout
// was rewritten because a box of the person's stood there. Only a part a tool just made on MCP's default spot moves.
test("a saved layout MCP opens, and a duplicate, keep MCP's places over the person's parts; the overlap is said", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const { base, armRow } = await personAndMcp(page);
  const box1 = await plateCentre(page, "p_1");
  const ident = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  // project_open: a saved part stands on the bed's centre, where the person's Box 1 is. It keeps its saved place.
  const saved = { ...row("obj_5", "Saved lid", 0), centered: true, modelPose: ident };
  await emit(page, { tool: "project_open", session: "s1", seq: 2, ok: true, objectId: "obj_5", plate: [base, armRow(0), saved], meshes });
  const opened = await receipt(page, 2) as Receipt & { parked?: unknown[] };
  expect(opened.outcome).toBe("applied");
  expect(opened.parked).toBeUndefined();
  expect(await plateCentre(page, "obj_5")).toEqual(box1);
  // object_duplicate: the copy stands where the original does (the window's own duplicate keeps the pose too).
  await emit(page, { tool: "object_duplicate", session: "s1", seq: 3, ok: true, objectId: "obj_6", plate: [base, armRow(0), saved, { ...saved, object: "obj_6", name: "Saved lid 2" }], meshes });
  const copied = await receipt(page, 3) as typeof opened;
  expect(copied.outcome).toBe("applied");
  expect(copied.parked).toBeUndefined();
  expect(await plateCentre(page, "obj_6")).toEqual(box1);
  // A new part from an older server, which does not mark its default spot, is not moved either.
  await emit(page, { tool: "solid_new", session: "s1", seq: 4, ok: true, objectId: "obj_7", plate: [base, armRow(0), saved, { ...saved, object: "obj_6", name: "Saved lid 2" }, { ...row("obj_7", "Old post", 0), centered: true, modelPose: ident }], meshes });
  expect(((await receipt(page, 4)) as typeof opened).parked).toBeUndefined();
  await expect(page.locator("#plateOverlap")).toContainText("4 parts overlap");
  expect(warnings).toEqual([]);
});

// Glass MCP sends takes the same path as a place: over the person's own glass flag on that part it applies, the receipt
// names what it replaced, and one Ctrl+Z puts the person's back. Only a part that has the flag shows the switch: the
// material glass says it for the others.
test("MCP's glass over the person's own glass flag applies, is reported, and Ctrl+Z puts the person's back", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const { base, armRow, arm } = await personAndMcp(page);
  const send = (seq: number) => emit(page, { tool: "model_place", session: "s1", seq, ok: true, objectId: "obj_2", plate: [base, { ...armRow(0), glass: true }], assemblies: arm(0) });
  await send(2);
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await page.locator("#tabPose").click();
  await page.locator('#posePanel [data-object="obj_2"]').click();
  const glass = page.locator('[data-pose-glass="obj_2"]');
  await expect(glass).toBeChecked();
  // The person makes the arm solid.
  await glass.click();
  await expect(glass).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // MCP sets glass on the arm again (model_place {glass: true}) after a step of its own: MCP's word applies.
  await send(3);
  const glassed = await receipt(page, 3);
  expect(glassed.outcome).toBe("applied");
  expect(glassed.replaced).toEqual([{ object: "obj_2", name: "MCP arm", kind: "human-edits" }]);
  await page.locator("#tabPose").click();
  await page.locator('#posePanel [data-object="obj_2"]').click();
  await expect(glass).toBeChecked();
  // One Ctrl+Z: the arm is solid again, as the person had it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await page.locator('#posePanel [data-object="obj_2"]').click();
  await expect(glass).toHaveCount(0);
  expect(warnings).toEqual([]);
});

// Review of #981 (must fix): MCP's first snapshot replaced the window's whole list of assemblies, so a person's own
// links and joints were gone as soon as an assistant started a project. The person's assembly here is the one a window
// keeps from an earlier server process (its parts are the desktop's now), as after opening a file.
test("a window's own assembly, joint and place stay when MCP starts a project and links its own parts", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const at = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  const part = (object: string, name: string, x: number, z: number) => ({ ...row(object, name, x), modelPose: at(z) });
  const arm = [{ id: "asm_1", name: "Arm", members: [{ object: "p_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "p_2", parent: "p_1", offset: [0, 0, 40], turn: [0, 0, 0], joint: { kind: "hinge", pivot: [0, 0, 0], axis: [0, 1, 0], angle: 0 } }] }];
  await emit(page, { tool: "plate_sync", session: "earlier", seq: 1, ok: true, objectId: "p_1", plate: [part("p_1", "Base", -60, 0), { ...part("p_2", "Arm", -30, 40), frame: "part" }], meshes, assemblies: arm });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const armLift = async () => { const box = await posedBoxes(page); return box.p_2![2]! - box.p_1![2]!; };
  await expect.poll(armLift).toBeCloseTo(40, 1);
  await expect(page.locator('[data-pose-assembly="asm_1"]')).toContainText("Arm");

  // A new MCP server: project_create, as a server before the fix sent it (an empty list of assemblies), then a part.
  await emit(page, { tool: "project_create", session: "s1", seq: 1, ok: true, plate: [], assemblies: [] });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  await emit(page, { tool: "solid_new", session: "s1", seq: 2, ok: true, objectId: "obj_1", plate: [part("obj_1", "Block", 30, 0)], meshes, assemblies: [] });
  expect((await receipt(page, 2)).outcome).toBe("applied");
  await emit(page, { tool: "solid_new", session: "s1", seq: 3, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", 30, 0), part("obj_2", "Lid", 60, 0)], meshes });
  expect((await receipt(page, 3)).outcome).toBe("applied");
  // MCP links its own parts: its assembly is called asm_1 too.
  const valve = [{ id: "asm_1", name: "Valve", members: [{ object: "obj_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "obj_2", parent: "obj_1", offset: [0, 0, 25], turn: [0, 0, 0] }] }];
  await emit(page, { tool: "model_place", session: "s1", seq: 4, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", 30, 0), { ...part("obj_2", "Lid", 60, 25), frame: "part" }], assemblies: valve });
  const linked = await receipt(page, 4);
  expect(linked.outcome).toBe("applied");
  expect(linked.replaced).toBeUndefined();

  // Both assemblies are there: MCP's, and the person's with its parts, joint and place.
  await page.locator("#tabPose").click();
  await expect(page.locator("[data-pose-assembly]")).toHaveCount(2);
  await expect(page.locator("#posePanel .pose-assembly", { hasText: "Arm" })).toContainText("2 parts");
  await expect(page.locator("#posePanel .pose-assembly", { hasText: "Valve" })).toContainText("2 parts");
  await expect.poll(armLift).toBeCloseTo(40, 1);
  await page.locator('#posePanel [data-object="p_2"]').click();
  await page.locator("[data-pose-tool='joint']").click();
  await expect(page.locator("#posePanel [data-pose-field='kind']")).toHaveValue("hinge");
  expect(warnings).toEqual([]);
});

// Review of #981: the window tests fed hand-built messages. These are the messages a real MCP session sent
// (mcp/tandem-fixture.test.ts records them, and fails when the session's output drifts from the file), fed to the
// window's own code: what the window then holds is checked, not only that it answered.
// Found with 8.13.0 on 2026-12-25 (a carousel of 260 parts built by a recipe): the window worked through a snapshot for each
// of the recipe's calls, one by one, answered nothing for minutes, and kept every shape until it ran out of memory. Each
// was an undo step too, so the person's own 40 were gone.
test("a run of hundreds of snapshots leaves the window to the person: it answers, takes them as one undo step, and their own steps stay", async ({ page }) => {
  await openWithBridge(page);
  await emit(page, { tool: "solid_new", session: "s1", seq: 1, ok: true, objectId: "obj_1", plate: [row("obj_1", "Mast", 0)], meshes, modelHistories: { obj_1: before } });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  // The person's own step: the Mast at X 60.
  await page.locator('[data-plate-select="obj_1"]').click();
  await page.locator("#placeX").fill("60");
  await page.locator("#placeX").press("Enter");
  await expect.poll(async () => (await context(page)).humanChanges.length).toBe(1);

  // A message fades after some seconds, which a slow machine needs to draw 120 parts: each is noted as it comes.
  await page.evaluate(() => {
    const said: string[] = ((window as unknown as { __said: string[] }).__said = []);
    new MutationObserver((changes) => {
      for (const node of changes.flatMap((change) => [...change.addedNodes])) if (node instanceof HTMLElement) for (const toast of node.matches(".toast") ? [node] : node.querySelectorAll(".toast")) said.push(toast.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true });
  });

  // The run: 400 snapshots at once, each with one more change, up to 120 parts, the Mast redrawn along the way.
  const COUNT = 400;
  await page.evaluate(({ count, cube, post, meshes, history, first }) => {
    const w = window as unknown as { __emitBridge: (p: unknown) => void; __arrived: number };
    const line = new MessageChannel();
    w.__arrived = 0;
    // Each arrives as an event of its own, as the desktop app hands them over.
    line.port1.onmessage = (event) => { w.__arrived += 1; w.__emitBridge(JSON.parse(event.data as string)); };
    for (let n = 1; n <= count; n += 1) {
      const parts = Math.min(120, n);
      const plate = Array.from({ length: parts }, (_, at) => at === 0
        ? { ...first, meshHash: n >= 50 ? post : cube }
        : { ...first, object: `new_${at}`, name: `Row ${at}`, offset: { x: 10 + (at % 12) * 22 + (n > 200 ? 3 : 0), y: 10 + Math.floor(at / 12) * 22, z: 0 }, meshHash: cube });
      line.port2.postMessage(JSON.stringify({ tool: n === count ? "recipe_run" : "model_apply", run: "run-1", session: "s1", seq: 1 + n, ok: true, objectId: "obj_1", plate, ...(n === 50 ? { meshes, modelHistories: { obj_1: history } } : n < 121 ? { meshes } : {}) }));
    }
  }, { count: COUNT, cube: H, post: post.hash, meshes: { ...meshes, [post.hash]: post.mesh }, history: after, first: row("obj_1", "Mast", 0) });

  // While they come, the window answers and goes where it is told.
  const asked = Date.now();
  await page.locator("#tabPose").click();
  await expect(page.locator("#tabPose")).toHaveAttribute("aria-selected", "true");
  expect(Date.now() - asked, "ms until Pose was open").toBeLessThan(5000);
  expect((await receipt(page, 1 + COUNT)).outcome).toBe("applied");
  // Every snapshot has its answer, folded or not: MCP waits for each by its number.
  const answered = await page.evaluate(() => new Set((window as unknown as { __receipts: Receipt[] }).__receipts.filter((r) => r.outcome === "applied" || r.outcome === "diverged").map((r) => r.seq)).size);
  expect(answered).toBe(1 + COUNT);
  await page.locator("#tabPrepare").click();
  await expect(page.locator("[data-plate-select]")).toHaveCount(120);
  await expect.poll(() => tip(page, "obj_1")).toContain(`${post.count} triangles`);
  // One message for the whole run, whether it is still on screen or not.
  const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter((text) => text.includes("Assistant:")));
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("Assistant: recipe run");

  // One Ctrl+Z takes the run off the Mast; the parts it made stay. The next is the person's own move.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => tip(page, "obj_1")).toContain(`${cube.count} triangles`);
  await expect(page.locator("[data-plate-select]")).toHaveCount(120);
  await expect(page.locator("#placeX")).toHaveValue("60.0");
  await page.keyboard.press("Control+z");
  await expect(page.locator("#placeX")).toHaveValue("110.0");
});

test("a real MCP session's messages build the same valve in the window: parts, link, slide, seated spring, travel, glass", async ({ page }) => {
  const warnings = tandemWarnings(page);
  const recorded = JSON.parse(fs.readFileSync(path.resolve("e2e/fixtures/tandem-session.json"), "utf8")) as { parts: { block: string; retainer: string; spring: string }; messages: { seq: number }[] };
  const { block, retainer, spring } = recorded.parts;
  await openWithBridge(page);
  for (const message of recorded.messages) {
    await emit(page, message);
    expect((await receipt(page, message.seq)).outcome, `message ${message.seq}`).toBe("applied");
  }
  await expect(page.locator("[data-plate-select]")).toHaveCount(3);
  // The link and the slide: one assembly of three (the spring is a member), the Retainer on a slide.
  await page.locator("#tabPose").click();
  await expect(page.locator("[data-pose-assembly]")).toHaveCount(1);
  await expect(page.locator("[data-pose-assembly]")).toContainText("Valve");
  await expect(page.locator("[data-pose-assembly]")).toContainText("3 parts");
  // The travel: the Retainer 25 mm over the Block (30, travelled 5 down its slide).
  const box = await posedBoxes(page);
  expect(box[retainer]![2]! - box[block]![2]!).toBeCloseTo(25, 1);
  // The seated spring: Pose solves its length between its seats.
  await expect(page.locator("#pose")).toHaveAttribute("data-spring-lengths", new RegExp(`"${spring}"`));
  // MCP's work does not mark the window's project unsaved: opening MCP's file does not ask to discard it. Checked before
  // the person selects a part below: a selection is the person's own step (until 2026-12-02 each snapshot selected MCP's
  // part, so the click below changed nothing and could come first).
  await page.waitForFunction(() => typeof (window as unknown as { __emitOpen?: unknown }).__emitOpen === "function");
  await page.evaluate(() => (window as unknown as { __emitOpen: (p: unknown) => void }).__emitOpen({ name: "valve.lime", bytesB64: btoa("not a project") }));
  await expect(page.locator(".toast", { hasText: "Retry" })).toBeVisible();
  await expect(page.getByText("Discard unsaved changes?")).toHaveCount(0);
  await page.locator("#tabPose").click();
  await page.locator(`#posePanel [data-object="${retainer}"]`).click();
  await expect(page.locator(`[data-pose-glass="${retainer}"]`)).toBeChecked();
  await expect(page.locator(`[data-pose-glow="${retainer}"]`)).toHaveValue("3.5");
  await page.locator("[data-pose-tool='joint']").click();
  await expect(page.locator("#posePanel [data-pose-field='kind']")).toHaveValue("slide");
  expect(warnings).toEqual([]);
});

// Review of #981: a place MCP changed was written into every undo step, the person's open one included, so the
// person's own move of that part was lost with no Ctrl+Z and nothing reported. Now MCP's place applies, the person's is
// one undo step, and the receipt names what it replaced.
test("an MCP travel over the person's own travel of the same part applies, is reported, and Ctrl+Z puts the person's back", async ({ page }) => {
  const warnings = tandemWarnings(page);
  await openWithBridge(page);
  const at = (z: number) => ({ m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, z] });
  const part = (object: string, name: string, x: number, z: number) => ({ ...row(object, name, x), modelPose: at(z) });
  const slide = (travel: number) => ({ kind: "slide", pivot: [0, 0, 0], axis: [0, 0, -1], min: -10, max: 20, travel });
  const valve = (travel: number) => [{ id: "asm_1", name: "Valve", members: [{ object: "obj_1", parent: null, offset: [0, 0, 0], turn: [0, 0, 0] }, { object: "obj_2", parent: "obj_1", offset: [0, 0, 30], turn: [0, 0, 0], joint: slide(travel) }] }];
  await emit(page, { tool: "plate_sync", session: "s1", seq: 1, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", -40, 0), { ...part("obj_2", "Retainer", 40, 30), frame: "part" }], meshes, assemblies: valve(0) });
  expect((await receipt(page, 1)).outcome).toBe("applied");
  const lift = async () => { const box = await posedBoxes(page); return box.obj_2![2]! - box.obj_1![2]!; };
  await expect.poll(lift).toBeCloseTo(30, 1);
  // The person slides the Retainer 3 mm in the Joint tool.
  await page.locator('#posePanel [data-object="obj_2"]').click();
  await page.locator("[data-pose-tool='joint']").click();
  await page.locator("#posePanel [data-pose-field='travel']").fill("3");
  await page.locator("#posePanel [data-pose-field='travel']").press("Enter");
  await page.locator("#posePanel [data-pose-field='travel']").blur();
  await expect.poll(lift).toBeCloseTo(27, 1);
  // The field has the focus again, with nothing typed in it: it shows what MCP sets, and keeps the focus.
  const travel = page.locator("#posePanel [data-pose-field='travel']");
  await travel.click();
  // MCP slides it 5 mm: MCP's applies, and the receipt says what of the person's it replaced.
  await emit(page, { tool: "model_place", session: "s1", seq: 2, ok: true, objectId: "obj_2", plate: [part("obj_1", "Block", -40, 0), { ...part("obj_2", "Retainer", 40, 25), frame: "part" }], assemblies: valve(5) });
  const travelled = await receipt(page, 2);
  await expect(travel).toHaveValue("5");
  await expect(travel).toBeFocused();
  expect(travelled.outcome).toBe("applied");
  expect(travelled.replaced?.map((row) => row.kind)).toEqual(expect.arrayContaining(["human-edits"]));
  expect(travelled.replaced?.map((row) => row.object)).toEqual(expect.arrayContaining(["obj_2"]));
  await expect.poll(lift).toBeCloseTo(25, 1);
  // One Ctrl+Z: the person's 3 mm is back.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(lift).toBeCloseTo(27, 1);
  expect(warnings).toEqual([]);
});
