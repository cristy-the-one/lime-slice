/**
 * Live RT renders one resident scene while the Pose camera moves. A scene change
 * retires the old frames and uploads new geometry before rendering again.
 */
import { base64ToBytes } from "../base64.ts";
import { isTauri } from "../platform.ts";
import type { PoseCameraState } from "../pose-view.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { currentPoseCamera, onPoseCameraChange } from "./pose.ts";
import { collectPlateParts, loadRaytracePrefs, openRaytraceDialog, saveRaytracePrefs } from "./raytrace-dialog.ts";
import { frameSize, raytraceFrames } from "./raytrace-frames.ts";
import { state } from "./state.ts";

interface LiveView {
  pose: HTMLCanvasElement;
  canvas: HTMLCanvasElement;
  hud: HTMLDivElement;
  status: HTMLSpanElement;
  engine: HTMLSelectElement;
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
  const style = document.createElement("style");
  style.textContent = `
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
  `;
  document.head.append(style);
}

async function post(path: string, body: string): Promise<Response> {
  const res = await fetch(`/api/raytrace/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: path === "release",
  }).catch(() => null);
  if (!res?.ok) {
    const reply = await res?.json().catch(() => null) as { error?: string } | null | undefined;
    throw new Error(reply?.error || "Raytracer unavailable. Start lime-raytrace-server or use the desktop app.");
  }
  return res;
}

async function uploadScene(): Promise<string> {
  const saved = loadRaytracePrefs();
  const parts = collectPlateParts(saved.material, "pose");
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

async function releaseScene(sceneId: string): Promise<void> {
  const payload = JSON.stringify({ sceneId });
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("raytrace_release_scene", { payload });
    } else {
      await post("release", payload);
    }
  } catch {
    // The local server may already have shut down.
  }
}

async function renderFrame(sceneId: string, cam: PoseCameraState, width: number, height: number, refine: boolean) {
  const saved = loadRaytracePrefs();
  const engine = refine ? saved.engine : "eevee";
  const samples = refine ? saved.samples : 1;
  const payload = JSON.stringify({
    sceneId, engine, samples, width, height,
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
    denoise: refine && saved.denoise,
    envStrength: 0.76,
  });
  const tag = refine ? `${engine} ${samples} spp` : "interactive";
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<string>("raytrace_render_frame", { payload });
    const parsed = JSON.parse(raw) as {
      ok: boolean; rgbaB64?: string; width: number; height: number; elapsedMs: number; device: string; error?: string;
    };
    const bytes = parsed.ok && parsed.rgbaB64 ? base64ToBytes(parsed.rgbaB64) : null;
    if (!bytes) throw new Error(parsed.error || "Could not decode the rendered frame.");
    return {
      rgba: new Uint8ClampedArray(bytes),
      width: parsed.width,
      height: parsed.height,
      elapsedMs: parsed.elapsedMs,
      device: parsed.device,
      tag,
    };
  }
  const res = await post("frame", payload);
  return {
    rgba: new Uint8ClampedArray(await res.arrayBuffer()),
    width: Number(res.headers.get("X-Render-Width")) || width,
    height: Number(res.headers.get("X-Render-Height")) || height,
    elapsedMs: Number(res.headers.get("X-Render-Ms")) || 0,
    device: res.headers.get("X-Render-Device"),
    tag,
  };
}

function failed(error: unknown): void {
  stopLiveRaytrace();
  pushToast(`Live RT stopped. ${error instanceof Error ? error.message : String(error)}`, "error");
}

function attachScene(view: LiveView, sceneId: string, ticket: number): void {
  const { canvas, pose, status } = view;
  let latest: PoseCameraState;
  let refining = false;
  const frames = raytraceFrames(async (camera, refine) => {
    const { width, height } = frameSize(pose.clientWidth, pose.clientHeight, refine);
    if (!width || !height) return;
    refining = refine;
    const frame = await renderFrame(sceneId, camera, width, height, refine);
    refining = false;
    if (ticket !== generation || (refine && camera !== latest)) return;
    if (canvas.width !== frame.width) canvas.width = frame.width;
    if (canvas.height !== frame.height) canvas.height = frame.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The viewport cannot display the rendered frame.");
    ctx.putImageData(new ImageData(frame.rgba, frame.width, frame.height), 0, 0);
    canvas.hidden = false;
    const dev = frame.device === "cuda-gpu" ? "CUDA GPU" : "Rust CPU";
    status.textContent = `${frame.tag} · ${frame.width}×${frame.height} · ${frame.elapsedMs} ms · ${dev}`;
  }, failed);

  function update(camera: PoseCameraState) {
    if (ticket !== generation) return;
    latest = camera;
    // Keep orbit responsive even when a slow CPU refinement is still rendering.
    if (refining) canvas.hidden = true;
    frames.update(camera);
  }
  view.redraw = () => {
    const camera = currentPoseCamera();
    if (camera) update(camera);
  };
  const observer = new ResizeObserver(view.redraw);
  view.disconnect = () => {
    observer.disconnect();
    onPoseCameraChange(null);
    frames.stop();
    void releaseScene(sceneId);
  };
  status.textContent = "Rendering preview…";
  onPoseCameraChange(update);
  // The initial resize starts a quick preview, then the same refinement as an orbit.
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
      await releaseScene(id);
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
  const canvas = document.createElement("canvas");
  canvas.className = "rt-live-canvas";
  const hud = document.createElement("div");
  hud.className = "rt-live-hud";
  hud.innerHTML = `
    <strong>Live RT</strong>
    <select id="rtLiveEngine" aria-label="Live raytrace engine">
      <option value="cycles">Cycles</option>
      <option value="eevee">EEVEE</option>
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
  hud.querySelector("#rtLiveRefresh")?.addEventListener("click", () => void refreshLiveRaytraceScene());
  hud.querySelector("#rtLiveSettings")?.addEventListener("click", () => openRaytraceDialog());
  hud.querySelector("#rtLiveExit")?.addEventListener("click", stopLiveRaytrace);
  host.append(canvas, hud);
  live = { pose, canvas, hud, status, engine };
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
