/**
 * Blender-style real-time Rendered Viewport overlay for Pose view.
 * Uploads the assembled Pose scene once into RTX CUDA VRAM (via Rust `lime-raytrace`),
 * renders fast interactive frames while orbiting/zooming, and auto-refines to full
 * high-sample Cycles quality when the camera settles.
 */
import { base64ToBytes } from "../base64.ts";
import { isTauri } from "../platform.ts";
import { pushToast } from "../ui/toasts.ts";
import { currentPoseCamera, onPoseCameraChange } from "./pose.ts";
import { collectPlateParts, loadRaytracePrefs, openRaytraceDialog, saveRaytracePrefs } from "./raytrace-dialog.ts";
import { state } from "./state.ts";
import { setStage } from "./viewer.ts";

interface CamState {
  eye: [number, number, number];
  target: [number, number, number];
  fov: number;
}

interface UploadReply {
  ok: boolean;
  sceneId?: string;
  triCount?: number;
  partCount?: number;
  buildMs?: number;
  cudaGpu?: boolean;
  error?: string;
}

let active = false;
let sceneId: string | null = null;
let overlayCanvas: HTMLCanvasElement | null = null;
let hudEl: HTMLDivElement | null = null;
let hudStatusEl: HTMLSpanElement | null = null;
let inFlight = false;
let pendingCam: CamState | null = null;
let settleTimer: number | null = null;
let resizeObserver: ResizeObserver | null = null;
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
      z-index: 6;
      image-rendering: auto;
    }
    .rt-live-hud {
      position: absolute;
      top: 12px;
      left: 12px;
      z-index: 12;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 999px;
      background: rgba(18, 21, 26, 0.86);
      color: #e8edf2;
      border: 1px solid rgba(82, 196, 90, 0.45);
      backdrop-filter: blur(8px);
      font-size: 12px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
    }
    .rt-live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #6ce074;
      box-shadow: 0 0 8px #6ce074;
    }
    .rt-live-hud button, .rt-live-hud select {
      background: rgba(255, 255, 255, 0.08);
      color: #e8edf2;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .rt-live-hud button:hover {
      background: rgba(255, 255, 255, 0.16);
    }
  `;
  document.head.append(style);
}

async function uploadSceneToBackend(): Promise<UploadReply> {
  const saved = loadRaytracePrefs();
  const parts = collectPlateParts(saved.material, "pose");
  if (parts.length === 0) {
    return { ok: false, error: "No parts on the plate to raytrace." };
  }
  const body = JSON.stringify({
    parts,
    floor: saved.floor,
    crease: 38,
  });
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<string>("raytrace_upload_scene", { payload: body });
    return JSON.parse(raw) as UploadReply;
  }
  const res = await fetch("/api/raytrace/scene", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return (await res.json()) as UploadReply;
}

async function renderFrameFromBackend(
  cam: CamState,
  width: number,
  height: number,
  samples: number,
  engine: "cycles" | "eevee",
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number; elapsedMs: number; device: string } | null> {
  if (!sceneId) return null;
  const saved = loadRaytracePrefs();
  const body = JSON.stringify({
    sceneId,
    engine,
    device: saved.device,
    width,
    height,
    samples,
    bounces: saved.bounces,
    camera: "iso",
    eye: cam.eye,
    target: cam.target,
    fov: cam.fov,
    exposure: saved.exposure,
    envStrength: 0.76,
  });

  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<string>("raytrace_render_frame", { payload: body });
    const parsed = JSON.parse(raw) as {
      ok: boolean;
      rgbaB64?: string;
      width?: number;
      height?: number;
      elapsedMs?: number;
      device?: string;
    };
    if (!parsed.ok || !parsed.rgbaB64) return null;
    const bytes = base64ToBytes(parsed.rgbaB64);
    if (!bytes) return null;
    return {
      rgba: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      width: parsed.width ?? width,
      height: parsed.height ?? height,
      elapsedMs: parsed.elapsedMs ?? 0,
      device: parsed.device ?? "cpu",
    };
  }

  const res = await fetch("/api/raytrace/frame", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  const rw = Number(res.headers.get("X-Render-Width")) || width;
  const rh = Number(res.headers.get("X-Render-Height")) || height;
  const elapsedMs = Number(res.headers.get("X-Render-Ms")) || 0;
  const device = res.headers.get("X-Render-Device") || "cpu";
  return { rgba: new Uint8ClampedArray(buf), width: rw, height: rh, elapsedMs, device };
}

function viewportDimensions(scale: number): { width: number; height: number } {
  const poseCanvas = document.querySelector<HTMLCanvasElement>("#pose");
  const rect = poseCanvas?.getBoundingClientRect();
  const baseW = Math.max(320, Math.round((rect?.width || 960) * scale));
  const baseH = Math.max(200, Math.round((rect?.height || 640) * scale));
  return {
    width: Math.min(1600, baseW),
    height: Math.min(1000, baseH),
  };
}

function drawRgba(rgba: Uint8ClampedArray, w: number, h: number): void {
  if (!overlayCanvas) return;
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }
  const ctx = overlayCanvas.getContext("2d");
  if (!ctx) return;
  const img = new ImageData(new Uint8ClampedArray(rgba), w, h);
  ctx.putImageData(img, 0, 0);
}

async function pumpRender(cam: CamState, refine: boolean): Promise<void> {
  if (!active || !sceneId) return;
  if (inFlight) {
    pendingCam = cam;
    return;
  }
  inFlight = true;
  const saved = loadRaytracePrefs();
  const engine: "cycles" | "eevee" = refine ? saved.engine : saved.engine === "eevee" ? "eevee" : "eevee";
  const scale = refine ? 0.95 : 0.5;
  const { width, height } = viewportDimensions(scale);
  const samples = refine ? saved.samples : 1;

  try {
    const frame = await renderFrameFromBackend(cam, width, height, samples, engine);
    if (frame && active) {
      drawRgba(frame.rgba, frame.width, frame.height);
      if (hudStatusEl) {
        const tag = refine ? `${saved.engine} ${samples} spp` : "interactive";
        const dev = frame.device === "cuda-gpu" ? "RTX GPU" : "Rust CPU";
        hudStatusEl.textContent = `${tag} · ${frame.width}×${frame.height} · ${frame.elapsedMs} ms · ${dev}`;
      }
    }
  } finally {
    inFlight = false;
    const next = pendingCam;
    pendingCam = null;
    if (next && active) {
      void pumpRender(next, false);
    }
  }
}

function scheduleCameraUpdate(cam: CamState): void {
  if (!active) return;
  if (settleTimer !== null) window.clearTimeout(settleTimer);
  void pumpRender(cam, false);
  settleTimer = window.setTimeout(() => {
    settleTimer = null;
    const latest = currentPoseCamera() ?? cam;
    void pumpRender(latest, true);
  }, 160);
}

function syncToggleButton(): void {
  const btn = document.querySelector<HTMLButtonElement>("#liveRaytraceBtn");
  if (!btn) return;
  btn.setAttribute("aria-pressed", active ? "true" : "false");
  btn.classList.toggle("primary", active);
}

export function isLiveRaytraceActive(): boolean {
  return active;
}

export function stopLiveRaytrace(): void {
  active = false;
  if (settleTimer !== null) {
    window.clearTimeout(settleTimer);
    settleTimer = null;
  }
  pendingCam = null;
  onPoseCameraChange(null);
  resizeObserver?.disconnect();
  resizeObserver = null;
  overlayCanvas?.remove();
  overlayCanvas = null;
  hudEl?.remove();
  hudEl = null;
  hudStatusEl = null;
  syncToggleButton();
}

export async function refreshLiveRaytraceScene(): Promise<void> {
  if (!active) return;
  if (hudStatusEl) hudStatusEl.textContent = "Uploading Pose scene to GPU…";
  const up = await uploadSceneToBackend();
  if (!up.ok || !up.sceneId) {
    pushToast(up.error || "Failed to upload scene to raytracer.");
    stopLiveRaytrace();
    return;
  }
  sceneId = up.sceneId;
  const cam = currentPoseCamera();
  if (cam) {
    void pumpRender(cam, true);
  }
}

export async function startLiveRaytrace(): Promise<void> {
  if (active) return;
  ensureLiveStyles();

  if (state.stage !== "pose") {
    setStage("pose");
    // Give Pose view one frame to mount and position its camera
    await new Promise((r) => window.requestAnimationFrame(() => r(null)));
  }

  const poseCanvas = document.querySelector<HTMLCanvasElement>("#pose");
  const host = poseCanvas?.parentElement;
  if (!poseCanvas || !host) {
    pushToast("Pose viewport is not available.");
    return;
  }

  active = true;
  syncToggleButton();

  overlayCanvas = document.createElement("canvas");
  overlayCanvas.className = "rt-live-canvas";
  host.append(overlayCanvas);

  const saved = loadRaytracePrefs();
  hudEl = document.createElement("div");
  hudEl.className = "rt-live-hud";
  hudEl.innerHTML = `
    <span class="rt-live-dot"></span>
    <strong>Live RT</strong>
    <select id="rtLiveEngine" aria-label="Live raytrace engine">
      <option value="cycles" ${saved.engine === "cycles" ? "selected" : ""}>Cycles</option>
      <option value="eevee" ${saved.engine === "eevee" ? "selected" : ""}>EEVEE</option>
    </select>
    <span id="rtLiveStatus">Building BVH &amp; uploading to GPU…</span>
    <button type="button" id="rtLiveRefresh" title="Re-sync modified parts to GPU">Sync</button>
    <button type="button" id="rtLiveSettings" title="Open Raytrace Studio settings">Settings…</button>
    <button type="button" id="rtLiveExit" title="Exit Live Raytrace">Exit</button>
  `;
  host.append(hudEl);
  hudStatusEl = hudEl.querySelector<HTMLSpanElement>("#rtLiveStatus");

  const engSel = hudEl.querySelector<HTMLSelectElement>("#rtLiveEngine")!;
  engSel.addEventListener("change", () => {
    const cur = loadRaytracePrefs();
    const nextEng = engSel.value === "eevee" ? "eevee" : "cycles";
    saveRaytracePrefs({ ...cur, engine: nextEng });
    const cam = currentPoseCamera();
    if (cam) void pumpRender(cam, true);
  });
  hudEl.querySelector("#rtLiveRefresh")?.addEventListener("click", () => void refreshLiveRaytraceScene());
  hudEl.querySelector("#rtLiveSettings")?.addEventListener("click", () => openRaytraceDialog());
  hudEl.querySelector("#rtLiveExit")?.addEventListener("click", () => stopLiveRaytrace());

  const up = await uploadSceneToBackend();
  if (!active) return;
  if (!up.ok || !up.sceneId) {
    pushToast(up.error || "Could not start live raytrace.");
    stopLiveRaytrace();
    return;
  }
  sceneId = up.sceneId;
  if (hudStatusEl) {
    hudStatusEl.textContent = `Uploaded ${up.triCount ?? 0} tris in ${up.buildMs ?? 0} ms (${up.cudaGpu ? "RTX GPU" : "Rust CPU"})`;
  }

  onPoseCameraChange((cam) => scheduleCameraUpdate(cam));
  resizeObserver = new ResizeObserver(() => {
    const cam = currentPoseCamera();
    if (cam && active) scheduleCameraUpdate(cam);
  });
  resizeObserver.observe(poseCanvas);

  const initialCam = currentPoseCamera();
  if (initialCam) {
    void pumpRender(initialCam, true);
  }
}

export function toggleLiveRaytrace(): void {
  if (active) {
    stopLiveRaytrace();
  } else {
    void startLiveRaytrace();
  }
}
