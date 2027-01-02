/**
 * Live RT renders one resident scene while the Pose camera or a part moves: coarse frames at once, and samples that add up
 * when it rests (crates/lime-raytrace/src/live.rs). A change of the scene goes over before the next frame: where the parts
 * stand, and only the shapes that are new.
 */
import { isTauri } from "../platform.ts";
import { askOfParts, native, served } from "./raytrace-call.ts";
import type { PoseCameraState } from "../pose-view.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { coverPose, currentPoseCamera, onPoseCameraChange } from "./pose.ts";
import { collectPlateParts, loadRaytracePrefs, openRaytraceDialog, queryInfo, releaseRaytrace, saveRaytracePrefs } from "./raytrace-dialog.ts";
import { type FramePass, framePacer, frameSize, raytraceFrames } from "./raytrace-frames.ts";
import { state } from "./state.ts";
import { make } from "../ui/dom.ts";

interface LiveView {
  pose: HTMLCanvasElement;
  canvas: HTMLCanvasElement;
  hud: HTMLDivElement;
  status: HTMLSpanElement;
  engine: HTMLSelectElement;
  denoiser: HTMLSelectElement;
  /** Another look at the same place: the size or a setting changed, or the scene did. */
  redraw: (sceneChanged?: boolean) => void;
  disconnect: () => void;
}

let live: LiveView | undefined;
/** The renderer holds one scene. Uploads wait for each other, so an old one cannot replace a newer. */
let uploads: Promise<unknown> = Promise.resolve();
let liveStylesMounted = false;

function ensureLiveStyles(): void {
  if (liveStylesMounted) return;
  liveStylesMounted = true;
  const style = make("style", { textContent: `
    canvas.rt-live-canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    /* Pose draws only its handles then, over the picture. */
    .rt-live-canvas ~ #pose { position: relative; }
    .rt-live-hud {
      position: absolute;
      bottom: 12px;
      left: 12px;
      max-width: calc(100% - 24px);
      z-index: 3;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--stage-chip);
      color: var(--on-stage);
      border: 1px solid var(--stage-chip-line);
      font-size: var(--fs-2);
      box-shadow: var(--shadow-pop);
    }
    .rt-live-hud button, .rt-live-hud select {
      width: auto;
      background: var(--stage-chip);
      color: var(--on-stage);
      border: 1px solid var(--stage-chip-line);
      border-radius: 6px;
      padding: 2px 8px;
      font-size: var(--fs-2);
      color-scheme: dark;
      cursor: pointer;
    }
    .rt-live-hud button:hover { background: var(--stage-chip-on); }
  ` });
  document.head.append(style);
}

/** Sends the scene as Pose shows it now, going on from the one of `sceneId`. Its name, or none when Live RT ended meanwhile. */
function uploadScene(view: LiveView, sceneId: string | undefined): Promise<string | undefined> {
  const coming = uploads.then(async () => {
    if (live !== view) return undefined;
    const { clay, floor, device } = loadRaytracePrefs(), parts = collectPlateParts(clay, "pose");
    if (parts.length === 0) throw new Error("No parts on the plate to raytrace.");
    const reply = await askOfParts<{ ok: boolean; sceneId?: string; error?: string }>("scene", { sceneId, floor, device, crease: 38 }, parts, (text) => { view.status.textContent = text; });
    if (!reply.ok || !reply.sceneId) throw new Error(reply.error || "Could not upload the Pose scene.");
    if (live === view) return reply.sceneId;
    await releaseRaytrace(reply.sceneId);
  });
  uploads = coming.catch(() => {});
  return coming;
}

interface Frame { rgba: Uint8ClampedArray<ArrayBuffer>; width: number; height: number; elapsedMs: number; samples: number; device: string | null; denoiser: string | null }

async function renderFrame(sceneId: string, cam: PoseCameraState, width: number, height: number, pass: FramePass, optix: boolean): Promise<Frame> {
  const saved = loadRaytracePrefs();
  // One path a pixel says too little without OptiX: a moving camera is followed in EEVEE, which has no grain.
  const plain = pass.moving && !optix;
  const payload = JSON.stringify({
    sceneId, engine: plain ? "eevee" : saved.engine, samples: pass.samples, width, height,
    device: saved.device,
    bounces: saved.bounces,
    camera: "iso",
    eye: cam.eye,
    target: cam.target,
    up: cam.up,
    fov: cam.fov,
    exposure: saved.exposure,
    lighting: saved.lighting,
    backdrop: saved.backdrop,
    // Live is always cleaned: its first samples say little. The settings say how strongly.
    denoise: plain ? 0 : saved.denoise ? saved.denoiseStrength : 50,
    envStrength: 0.76,
    live: { moving: pass.moving, start: pass.start, quiet: pass.quiet, optix },
  });
  if (isTauri()) {
    // Six numbers, then the pixels (src-tauri/src/raytrace.rs).
    const raw = await native<ArrayBuffer>("frame", payload);
    const [w, h, ms, samples, gpu, by] = new Uint32Array(raw, 0, 6) as unknown as [number, number, number, number, number, number];
    return { rgba: new Uint8ClampedArray(raw, 24), width: w, height: h, elapsedMs: ms, samples, device: gpu ? "cuda-gpu" : "rust-cpu", denoiser: ["none", "lime", "optix"][by] ?? null };
  }
  const res = await served("frame", payload);
  const told = (name: string, plain: number) => Number(res.headers.get(`X-Render-${name}`)) || plain;
  return {
    rgba: new Uint8ClampedArray(await res.arrayBuffer()),
    width: told("Width", width),
    height: told("Height", height),
    elapsedMs: told("Ms", 0),
    samples: told("Samples", pass.samples),
    device: res.headers.get("X-Render-Device"),
    denoiser: res.headers.get("X-Render-Denoiser"),
  };
}

function failed(error: unknown): void {
  stopLiveRaytrace();
  pushToast(`Live RT stopped. ${error instanceof Error ? error.message : String(error)}`, "error");
}

/** Draws what Pose shows, from now until `disconnect`. */
function follow(view: LiveView): void {
  const { canvas, pose, status } = view;
  const pace = framePacer();
  const goal = () => loadRaytracePrefs().samples;
  let sceneId: string | undefined, stale = true;
  const frames = raytraceFrames(async (camera, pass) => {
    if (stale) {
      stale = false;
      if (!sceneId) status.textContent = "Building Pose scene…";
      sceneId = await uploadScene(view, sceneId);
    }
    const saved = loadRaytracePrefs(), optix = view.denoiser.value === "optix" && saved.device !== "cpu";
    const { width, height } = frameSize(pose.clientWidth, pose.clientHeight, pass.moving ? pace.scale : 0.95);
    if (!sceneId || !width || !height) return 0;
    const began = performance.now();
    const frame = await renderFrame(sceneId, camera, width, height, pass, optix);
    const took = performance.now() - began;
    if (pass.moving) pace.took(frame.elapsedMs);
    if (live !== view || pass.quiet) return took;
    if (canvas.width !== frame.width) canvas.width = frame.width;
    if (canvas.height !== frame.height) canvas.height = frame.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The viewport cannot display the rendered frame.");
    ctx.putImageData(new ImageData(frame.rgba, frame.width, frame.height), 0, 0);
    canvas.hidden = false;
    coverPose(true);
    const how = pass.moving ? "moving" : `${frame.samples}/${goal()} spp`;
    status.textContent = `${pass.moving && !optix ? "eevee" : saved.engine} ${how} · ${frame.width}×${frame.height} · ${frame.elapsedMs} ms · ${frame.device === "cuda-gpu" ? "CUDA GPU" : "Rust CPU"}${frame.denoiser === "optix" ? " · OptiX" : ""}`;
    return took;
  }, failed, goal);

  view.redraw = (sceneChanged = false) => {
    stale ||= sceneChanged;
    const camera = currentPoseCamera();
    if (camera) frames.update({ ...camera });
  };
  const observer = new ResizeObserver(() => view.redraw());
  view.disconnect = () => {
    observer.disconnect();
    onPoseCameraChange(null);
    frames.stop();
    if (sceneId) void releaseRaytrace(sceneId);
  };
  onPoseCameraChange((camera) => frames.update(camera));
  // The initial resize draws a coarse frame, then samples add up, as after an orbit.
  observer.observe(pose);
}

function syncToggleButton(): void {
  const btn = document.querySelector<HTMLButtonElement>("#liveRaytraceBtn");
  if (!btn) return;
  btn.setAttribute("aria-pressed", live ? "true" : "false");
  btn.classList.toggle("primary", !!live);
}

export function stopLiveRaytrace(): void {
  const view = live;
  if (!view) return;
  live = undefined;
  view.disconnect();
  coverPose(false);
  view.canvas.remove();
  view.hud.remove();
  fx.refreshLiveRaytraceScene = undefined;
  window.removeEventListener("pagehide", stopLiveRaytrace);
  syncToggleButton();
}

/** The scene or a setting changed. */
function refreshLiveRaytraceScene(): void {
  if (!live) return;
  live.engine.value = loadRaytracePrefs().engine;
  live.redraw(true);
}

export async function startLiveRaytrace(): Promise<void> {
  if (live) return refreshLiveRaytraceScene();
  ensureLiveStyles();
  if (state.stage !== "pose") fx.setStage("pose");
  const pose = document.querySelector<HTMLCanvasElement>("#pose");
  const host = pose?.parentElement;
  if (!pose || !host) {
    pushToast("Pose viewport is unavailable.", "error");
    return;
  }
  const canvas = make("canvas", { className: "rt-live-canvas", hidden: true });
  const hud = make("div", { className: "rt-live-hud" });
  hud.innerHTML = `
    <strong>Live RT</strong>
    <select id="rtLiveEngine" aria-label="Live raytrace engine">
      <option value="cycles">Cycles</option>
      <option value="eevee">EEVEE</option>
    </select>
    <select id="rtLiveDenoiser" aria-label="Live raytrace denoiser" title="What cleans the first samples">
      <option value="lime">Lime denoise</option>
      <option value="optix">OptiX AI (RTX)</option>
    </select>
    <span id="rtLiveStatus">Preparing Pose…</span>
    <button type="button" id="rtLiveRefresh" title="Reload the Pose scene">Sync</button>
    <button type="button" id="rtLiveSettings" title="Open Raytrace Studio settings">Settings…</button>
    <button type="button" id="rtLiveExit" title="Exit Live Raytrace">Exit</button>
  `;
  const status = hud.querySelector<HTMLSpanElement>("#rtLiveStatus")!;
  const engine = hud.querySelector<HTMLSelectElement>("#rtLiveEngine")!;
  engine.value = loadRaytracePrefs().engine;
  engine.addEventListener("change", () => {
    saveRaytracePrefs({ ...loadRaytracePrefs(), engine: engine.value === "eevee" ? "eevee" : "cycles" });
    live?.redraw();
  });
  const denoiser = hud.querySelector<HTMLSelectElement>("#rtLiveDenoiser")!;
  // Opt in: OptiX is offered where the card and its driver have it, and only used when chosen.
  void queryInfo().then(({ optix }) => {
    const option = denoiser.options[1]!;
    option.disabled = !optix;
    if (!optix) denoiser.title = "OptiX needs an NVIDIA RTX card with a current driver.";
    denoiser.value = optix ? loadRaytracePrefs().liveDenoiser : "lime";
    live?.redraw();
  });
  denoiser.addEventListener("change", () => {
    saveRaytracePrefs({ ...loadRaytracePrefs(), liveDenoiser: denoiser.value === "optix" ? "optix" : "lime" });
    live?.redraw();
  });
  hud.querySelector("#rtLiveRefresh")?.addEventListener("click", refreshLiveRaytraceScene);
  hud.querySelector("#rtLiveSettings")?.addEventListener("click", () => openRaytraceDialog());
  hud.querySelector("#rtLiveExit")?.addEventListener("click", stopLiveRaytrace);
  pose.before(canvas);
  host.append(hud);
  const view: LiveView = live = { pose, canvas, hud, status, engine, denoiser, redraw() {}, disconnect() {} };
  syncToggleButton();
  window.addEventListener("pagehide", stopLiveRaytrace);
  // The Pose chunk may finish loading after the first animation frame.
  try {
    await fx.poseReady;
  } catch (error) {
    if (live === view) failed(error);
    return;
  }
  if (live !== view) return;
  if (!currentPoseCamera()) return failed("Pose camera is unavailable.");
  fx.refreshLiveRaytraceScene = refreshLiveRaytraceScene;
  follow(view);
}

export function toggleLiveRaytrace(): void {
  if (live) stopLiveRaytrace();
  else void startLiveRaytrace();
}

fx.stopLiveRaytrace = stopLiveRaytrace;
