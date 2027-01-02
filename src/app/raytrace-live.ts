/**
 * Live RT renders one resident scene while the Pose camera moves: coarse frames at once, and samples that add up when it
 * rests (crates/lime-raytrace/src/live.rs). A scene change retires the old frames and uploads new geometry first.
 */
import { isTauri } from "../platform.ts";
import type { PoseCameraState } from "../pose-view.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { coverPose, currentPoseCamera, onPoseCameraChange } from "./pose.ts";
import { collectPlateParts, loadRaytracePrefs, openRaytraceDialog, queryInfo, releaseRaytraceScene, saveRaytracePrefs } from "./raytrace-dialog.ts";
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
  disconnect?: () => void;
  redraw?: () => void;
}

let live: LiveView | undefined;
let generation = 0;
let uploads = Promise.resolve();
let resync: number | undefined;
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
      z-index: 1;
    }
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

async function post(path: string, body: string): Promise<Response> {
  const res = await fetch(`/api/raytrace/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  }).catch(() => null);
  if (!res?.ok) {
    const reply = await res?.json().catch(() => null) as { error?: string } | null | undefined;
    throw new Error(reply?.error || "Raytracer unavailable. Start lime-raytrace-server or use the desktop app.");
  }
  return res;
}

async function uploadScene(): Promise<string> {
  const saved = loadRaytracePrefs();
  const parts = collectPlateParts(saved.clay, "pose");
  if (parts.length === 0) throw new Error("No parts on the plate to raytrace.");
  const payload = JSON.stringify({ parts, floor: saved.floor, device: saved.device, crease: 38 });
  let reply: { ok: boolean; sceneId?: string; error?: string };
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    reply = JSON.parse(await invoke<string>("raytrace_upload_scene", { payload }));
  } else {
    reply = await (await post("scene", payload)).json();
  }
  if (!reply.ok || !reply.sceneId) throw new Error(reply.error || "Could not upload the Pose scene.");
  return reply.sceneId;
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
    const { invoke } = await import("@tauri-apps/api/core");
    // Six numbers, then the pixels (src-tauri/src/raytrace.rs).
    const raw = await invoke<ArrayBuffer>("raytrace_render_frame", { payload });
    const [w, h, ms, samples, gpu, by] = new Uint32Array(raw, 0, 6) as unknown as [number, number, number, number, number, number];
    return { rgba: new Uint8ClampedArray(raw, 24), width: w, height: h, elapsedMs: ms, samples, device: gpu ? "cuda-gpu" : "rust-cpu", denoiser: ["none", "lime", "optix"][by] ?? null };
  }
  const res = await post("frame", payload);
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

function attachScene(view: LiveView, sceneId: string, ticket: number): void {
  const { canvas, pose, status } = view;
  const pace = framePacer();
  const goal = () => loadRaytracePrefs().samples;
  const frames = raytraceFrames(async (camera, pass) => {
    const saved = loadRaytracePrefs(), optix = view.denoiser.value === "optix" && saved.device !== "cpu";
    const { width, height } = frameSize(pose.clientWidth, pose.clientHeight, pass.moving ? pace.scale : 0.95);
    if (!width || !height) return 0;
    const began = performance.now();
    const frame = await renderFrame(sceneId, camera, width, height, pass, optix);
    const took = performance.now() - began;
    if (pass.moving) pace.took(frame.elapsedMs);
    if (ticket !== generation || pass.quiet) return took;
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

  function update(camera: PoseCameraState) {
    if (ticket !== generation) return;
    frames.update(camera);
  }
  view.redraw = () => {
    const camera = currentPoseCamera();
    // Another look at the same place: the size or a setting changed.
    if (camera) update({ ...camera });
  };
  const observer = new ResizeObserver(view.redraw);
  view.disconnect = () => {
    observer.disconnect();
    onPoseCameraChange(null);
    frames.stop();
    void releaseRaytraceScene(sceneId);
  };
  status.textContent = "Rendering…";
  onPoseCameraChange(update);
  // The initial resize draws a coarse frame, then samples add up, as after an orbit.
  observer.observe(pose);
}

function syncToggleButton(): void {
  const btn = document.querySelector<HTMLButtonElement>("#liveRaytraceBtn");
  if (!btn) return;
  btn.setAttribute("aria-pressed", live ? "true" : "false");
  btn.classList.toggle("primary", !!live);
}

function retireScene(view: LiveView): void {
  window.clearTimeout(resync);
  generation++;
  view.disconnect?.();
  view.disconnect = undefined;
  view.redraw = undefined;
  view.canvas.hidden = true;
  coverPose(false);
}

/** Show Pose itself during a drag or animation. Upload only when the geometry settles. */
function invalidateLiveRaytraceScene(): void {
  if (!live) return;
  retireScene(live);
  live.status.textContent = "Waiting for Pose to settle…";
  resync = window.setTimeout(() => void refreshLiveRaytraceScene(), 180);
}

export function stopLiveRaytrace(): void {
  if (!live) return;
  retireScene(live);
  live.canvas.remove();
  live.hud.remove();
  live = undefined;
  fx.invalidateLiveRaytraceScene = undefined;
  fx.refreshLiveRaytraceScene = undefined;
  window.removeEventListener("pagehide", stopLiveRaytrace);
  syncToggleButton();
}

export function refreshLiveRaytraceScene(): Promise<void> {
  const view = live;
  if (!view) return Promise.resolve();
  retireScene(view);
  const ticket = generation;
  view.engine.value = loadRaytracePrefs().engine;
  view.status.textContent = "Building Pose scene…";

  // The backend holds one scene. Serialize uploads so an old one cannot replace a newer scene.
  uploads = uploads.then(async () => {
    if (ticket !== generation) return;
    const id = await uploadScene();
    if (ticket !== generation) {
      await releaseRaytraceScene(id);
      return;
    }
    attachScene(view, id, ticket);
  }).catch((error: unknown) => {
    if (ticket === generation) failed(error);
  });
  return uploads;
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
  const canvas = make("canvas", { className: "rt-live-canvas" });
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
    live?.redraw?.();
  });
  const denoiser = hud.querySelector<HTMLSelectElement>("#rtLiveDenoiser")!;
  // Opt in: OptiX is offered where the card and its driver have it, and only used when chosen.
  void queryInfo().then(({ optix }) => {
    const option = denoiser.options[1]!;
    option.disabled = !optix;
    if (!optix) denoiser.title = "OptiX needs an NVIDIA RTX card with a current driver.";
    denoiser.value = optix ? loadRaytracePrefs().liveDenoiser : "lime";
    live?.redraw?.();
  });
  denoiser.addEventListener("change", () => {
    saveRaytracePrefs({ ...loadRaytracePrefs(), liveDenoiser: denoiser.value === "optix" ? "optix" : "lime" });
    live?.redraw?.();
  });
  hud.querySelector("#rtLiveRefresh")?.addEventListener("click", () => void refreshLiveRaytraceScene());
  hud.querySelector("#rtLiveSettings")?.addEventListener("click", () => openRaytraceDialog());
  hud.querySelector("#rtLiveExit")?.addEventListener("click", stopLiveRaytrace);
  host.append(canvas, hud);
  live = { pose, canvas, hud, status, engine, denoiser };
  syncToggleButton();
  window.addEventListener("pagehide", stopLiveRaytrace);
  const ticket = generation;
  // The Pose chunk may finish loading after the first animation frame.
  try {
    await fx.poseReady;
  } catch (error) {
    if (ticket === generation) failed(error);
    return;
  }
  if (ticket !== generation) return;
  if (!currentPoseCamera()) return failed("Pose camera is unavailable.");
  fx.invalidateLiveRaytraceScene = invalidateLiveRaytraceScene;
  fx.refreshLiveRaytraceScene = refreshLiveRaytraceScene;
  await refreshLiveRaytraceScene();
}

export function toggleLiveRaytrace(): void {
  if (live) stopLiveRaytrace();
  else void startLiveRaytrace();
}

fx.stopLiveRaytrace = stopLiveRaytrace;
