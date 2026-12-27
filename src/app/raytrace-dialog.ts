/**
 * Raytrace Studio dialog — drives the Rust Cycles & EEVEE raytracer
 * (with RTX CUDA GPU acceleration and Rayon multi-core CPU fallback) directly
 * from the active lime-slice plate.
 */
import { base64ToBytes, bytesToBase64 } from "../base64.ts";
import { encodeStl } from "../mesh-place.ts";
import { isHidden } from "../model-hidden.ts";
import { posedPositions } from "../model-space.ts";
import { partColourOf } from "../part-colour.ts";
import type { PlateObject } from "../plate.ts";
import { isTauri } from "../platform.ts";
import { prefs } from "../prefs.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { livePlate, objectPlacement, printFileStem } from "./files.ts";
import { currentPoseCamera, currentPoseScene } from "./pose.ts";
import { saveBytes } from "./save-bytes.ts";
import { state } from "./state.ts";

interface RaytracePartPayload {
  stlB64: string;
  material: string;
  color: string;
}

interface RaytraceRequestPayload {
  parts: RaytracePartPayload[];
  engine: "cycles" | "eevee";
  device: "auto" | "gpu" | "cpu";
  width: number;
  height: number;
  samples: number;
  bounces: number;
  floor: "bed" | "studio" | "none";
  camera: string;
  eye?: [number, number, number];
  target?: [number, number, number];
  up?: [number, number, number];
  fov: number;
  exposure: number;
}

interface RaytraceReply {
  ok: boolean;
  pngB64?: string;
  width?: number;
  height?: number;
  elapsedMs?: number;
  engine?: string;
  device?: string;
  error?: string;
}

interface RaytraceInfo {
  available: boolean;
  cudaDll?: boolean;
  reason?: string;
}

const RAYTRACE_PREFS_KEY = "lime-slice-raytrace-prefs";

interface SavedRaytracePrefs {
  scene: SceneLayoutMode;
  engine: "cycles" | "eevee";
  device: "auto" | "gpu" | "cpu";
  resolution: string;
  samples: number;
  bounces: number;
  camera: string;
  floor: "bed" | "studio" | "none";
  material: string;
  fov: number;
  exposure: number;
}

const DEFAULT_PREFS: SavedRaytracePrefs = {
  scene: "pose",
  engine: "cycles",
  device: "auto",
  resolution: "960x720",
  samples: 64,
  bounces: 6,
  camera: "pose-live",
  floor: "bed",
  material: "auto",
  fov: 40,
  exposure: 1.05,
};

export function loadRaytracePrefs(): SavedRaytracePrefs {
  const parsed = prefs.getJson(RAYTRACE_PREFS_KEY) as Partial<SavedRaytracePrefs> | null;
  if (!parsed || typeof parsed !== "object") return { ...DEFAULT_PREFS };
  const number = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  return {
    scene: parsed.scene === "bed" || parsed.scene === "selected" ? parsed.scene : "pose",
    engine: parsed.engine === "eevee" ? "eevee" : "cycles",
    device: parsed.device === "gpu" || parsed.device === "cpu" ? parsed.device : "auto",
    resolution: parsed.resolution === "640x480" || parsed.resolution === "1280x720" || parsed.resolution === "1920x1080"
      ? parsed.resolution : DEFAULT_PREFS.resolution,
    samples: Math.round(number(parsed.samples, 1, 512, DEFAULT_PREFS.samples)),
    bounces: Math.round(number(parsed.bounces, 1, 16, DEFAULT_PREFS.bounces)),
    camera: typeof parsed.camera === "string" && parsed.camera ? parsed.camera : DEFAULT_PREFS.camera,
    floor: parsed.floor === "studio" || parsed.floor === "none" ? parsed.floor : "bed",
    material: typeof parsed.material === "string" && parsed.material ? parsed.material : DEFAULT_PREFS.material,
    fov: number(parsed.fov, 15, 90, DEFAULT_PREFS.fov),
    exposure: number(parsed.exposure, 0.2, 4, DEFAULT_PREFS.exposure),
  };
}

export function saveRaytracePrefs(next: SavedRaytracePrefs): void {
  prefs.setJson(RAYTRACE_PREFS_KEY, next);
}

let stylesMounted = false;

function ensureStyles(): void {
  if (stylesMounted) return;
  stylesMounted = true;
  const style = document.createElement("style");
  style.textContent = `
    dialog.raytrace-dialog {
      width: min(1120px, 94vw);
      max-height: 92vh;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--panel);
      color: var(--text);
      box-shadow: 0 24px 72px rgba(0, 0, 0, 0.55);
      overflow: hidden;
    }
    dialog.raytrace-dialog::backdrop {
      background: rgba(8, 10, 14, 0.72);
      backdrop-filter: blur(4px);
    }
    .rt-shell {
      display: grid;
      grid-template-rows: auto 1fr auto;
      max-height: 92vh;
    }
    .rt-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      gap: 12px;
    }
    .rt-head h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .rt-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(82, 196, 90, 0.16);
      color: var(--accent-text);
      border: 1px solid rgba(82, 196, 90, 0.35);
    }
    .rt-body {
      display: grid;
      grid-template-columns: 270px minmax(0, 1fr);
      min-height: min(460px, 55vh);
      overflow: hidden;
    }
    @media (max-width: 780px) {
      .rt-body { grid-template-columns: 1fr; grid-template-rows: minmax(150px, 1fr) minmax(100px, 1fr); }
      .rt-foot { flex-wrap: wrap; }
      .rt-stage img:not([hidden]) { object-fit: contain; height: 100%; }
    }
    .rt-controls {
      padding: 14px;
      border-right: 1px solid var(--border);
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .rt-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
    }
    .rt-field label {
      color: var(--text-dim);
      font-weight: 500;
    }
    .rt-field select,
    .rt-field input {
      background: var(--surface-0);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
    }
    .rt-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .rt-stage {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0c0e12;
      padding: 14px;
      overflow: auto;
    }
    .rt-stage img:not([hidden]) {
      max-width: 100%;
      max-height: 68vh;
      border-radius: 8px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
      display: block;
    }
    .rt-placeholder {
      color: var(--text-dim);
      font-size: 13px;
      text-align: center;
      max-width: 340px;
      line-height: 1.5;
    }
    .rt-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 16px;
      border-top: 1px solid var(--border);
      gap: 12px;
      font-size: 12px;
    }
    .rt-status {
      color: var(--text-dim);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .rt-actions {
      display: flex;
      gap: 8px;
      flex-shrink: 0;
    }
  `;
  document.head.append(style);
}

async function queryInfo(): Promise<RaytraceInfo> {
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<RaytraceInfo>("raytrace_info");
    }
    const res = await fetch("/api/raytrace/info");
    if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
    return (await res.json()) as RaytraceInfo;
  } catch (e) {
    return { available: false, reason: String(e) };
  }
}

async function invokeRaytrace(payload: RaytraceRequestPayload): Promise<RaytraceReply> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<string>("raytrace_render", { payload: JSON.stringify(payload) });
    return JSON.parse(raw) as RaytraceReply;
  }
  const res = await fetch("/api/raytrace/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as RaytraceReply;
}

function resolvePartMaterial(obj: PlateObject, materialOverride: string): string {
  if (materialOverride !== "auto") return materialOverride;
  if (obj.glass) return "glass";
  if (typeof obj.material === "string") return obj.material;
  return "filament";
}

type SceneLayoutMode = "pose" | "bed" | "selected";

function buildPartPayload(
  obj: PlateObject,
  positions: Float32Array,
  index: number,
  materialOverride: string,
  animation?: string,
): RaytracePartPayload {
  const stlBuf = encodeStl(positions, obj.name || `part-${index + 1}`);
  const mat = resolvePartMaterial(obj, materialOverride);
  const { colour, from } = partColourOf({ animation, part: obj.color, index });
  const color =
    materialOverride !== "auto"
      ? ""
      : from !== "palette" || mat === "filament"
        ? colour
        : "";
  return {
    stlB64: bytesToBase64(new Uint8Array(stlBuf)),
    material: mat,
    color,
  };
}

export function collectPlateParts(materialOverride: string, layout: SceneLayoutMode): RaytracePartPayload[] {
  const objects = livePlate();
  if (layout === "bed") {
    return objects.flatMap((obj, index) => isHidden(obj.id) || obj.sourcePos.length < 9
      ? [] : [buildPartPayload(obj, objectPlacement(obj).positions, index, materialOverride)]);
  }

  const scene = currentPoseScene();
  const byId = new Map(objects.map((obj) => [obj.id, obj]));
  return scene.parts.flatMap((part, index) => {
    if (layout === "selected" && part.id !== state.plate.selectedId) return [];
    const obj = byId.get(part.id);
    if (!obj || part.positions.length < 9) return [];
    return [buildPartPayload(obj, posedPositions(part.positions, part.matrix), index, materialOverride, scene.colors?.get(part.id))];
  });
}

export function openRaytraceDialog(): void {
  ensureStyles();
  const existing = document.querySelector<HTMLDialogElement>("#raytraceDialog");
  if (existing?.open) return;
  existing?.remove();

  const dlg = document.createElement("dialog");
  dlg.id = "raytraceDialog";
  dlg.className = "raytrace-dialog";
  dlg.setAttribute("aria-labelledby", "rtHeading");
  dlg.innerHTML = `
    <div class="rt-shell">
      <div class="rt-head">
        <h2>
          <span id="rtHeading">Raytrace Studio</span>
          <span class="rt-badge" id="rtBadge">Rust</span>
        </h2>
        <button type="button" class="btn ghost" id="rtClose" aria-label="Close">Close</button>
      </div>
      <div class="rt-body">
        <div class="rt-controls">
          <div class="rt-field">
            <label for="rtScene">Scene</label>
            <select id="rtScene">
              <option value="pose" selected>Pose (Whole Assembled Scene)</option>
              <option value="bed">Print Bed (Prepare Layout)</option>
              <option value="selected">Selected Part Only</option>
            </select>
          </div>
          <div class="rt-field">
            <label for="rtEngine">Engine</label>
            <select id="rtEngine">
              <option value="cycles" selected>Cycles (Path Traced GI)</option>
              <option value="eevee">EEVEE (Fast PBR + AO)</option>
            </select>
          </div>
          <div class="rt-field">
            <label for="rtDevice">Compute Device</label>
            <select id="rtDevice">
              <option value="auto" selected>Auto (CUDA GPU if available)</option>
              <option value="gpu">CUDA GPU (RTX)</option>
              <option value="cpu">CPU (Rayon Multi-Core)</option>
            </select>
          </div>
          <div class="rt-field">
            <label for="rtRes">Resolution</label>
            <select id="rtRes">
              <option value="640x480">640 × 480 (Fast)</option>
              <option value="960x720" selected>960 × 720 (Studio)</option>
              <option value="1280x720">1280 × 720 (HD 720p)</option>
              <option value="1920x1080">1920 × 1080 (Full HD)</option>
            </select>
          </div>
          <div class="rt-row">
            <div class="rt-field">
              <label for="rtSamples">Samples</label>
              <input id="rtSamples" type="number" min="1" max="512" step="1" value="64" />
            </div>
            <div class="rt-field">
              <label for="rtBounces">Bounces</label>
              <input id="rtBounces" type="number" min="1" max="16" step="1" value="6" />
            </div>
          </div>
          <div class="rt-field">
            <label for="rtCamera">Camera</label>
            <select id="rtCamera">
              <option value="pose-live" selected>Current Pose View</option>
              <option value="iso">Isometric</option>
              <option value="front">Front</option>
              <option value="back">Back</option>
              <option value="left">Left</option>
              <option value="right">Right</option>
              <option value="top">Top</option>
            </select>
          </div>
          <div class="rt-field">
            <label for="rtFloor">Floor</label>
            <select id="rtFloor">
              <option value="bed" selected>Print Bed (PEI Grid)</option>
              <option value="studio">Studio Floor</option>
              <option value="none">None (Environment Only)</option>
            </select>
          </div>
          <div class="rt-field">
            <label for="rtMaterial">Material Override</label>
            <select id="rtMaterial">
              <option value="auto" selected>Use Part Materials &amp; Colours</option>
              <option value="filament">Filament (Satin PLA)</option>
              <option value="brass">Brass</option>
              <option value="steel">Steel</option>
              <option value="stainless">Stainless Steel</option>
              <option value="aluminium">Aluminium</option>
              <option value="glass">Optical Glass</option>
              <option value="wood">Beech Wood</option>
              <option value="rubber">Matte Rubber</option>
            </select>
          </div>
          <div class="rt-row">
            <div class="rt-field">
              <label for="rtFov">FOV (°)</label>
              <input id="rtFov" type="number" min="15" max="90" step="1" value="35" />
            </div>
            <div class="rt-field">
              <label for="rtExposure">Exposure</label>
              <input id="rtExposure" type="number" min="0.2" max="4" step="0.05" value="1.05" />
            </div>
          </div>
        </div>
        <div class="rt-stage" id="rtStage">
          <div class="rt-placeholder" id="rtPlaceholder">
            Ready to render the current scene with Cycles / EEVEE.
          </div>
          <img id="rtPreview" alt="Raytraced render preview" hidden />
        </div>
      </div>
      <div class="rt-foot">
        <span class="rt-status" id="rtStatus" role="status">Checking raytracer…</span>
        <div class="rt-actions">
          <button type="button" class="btn" id="rtLiveBtn" title="Keep raytracing live in Pose view as you orbit and zoom" disabled>Live RT</button>
          <button type="button" class="btn" id="rtSave" disabled>Save PNG…</button>
          <button type="button" class="btn primary" id="rtRun" disabled>Render</button>
        </div>
      </div>
    </div>
  `;

  document.body.append(dlg);
  dlg.showModal();

  const badge = dlg.querySelector<HTMLSpanElement>("#rtBadge")!;
  const statusEl = dlg.querySelector<HTMLSpanElement>("#rtStatus")!;
  const sceneSel = dlg.querySelector<HTMLSelectElement>("#rtScene")!;
  const engineSel = dlg.querySelector<HTMLSelectElement>("#rtEngine")!;
  const deviceSel = dlg.querySelector<HTMLSelectElement>("#rtDevice")!;
  const resSel = dlg.querySelector<HTMLSelectElement>("#rtRes")!;
  const samplesInput = dlg.querySelector<HTMLInputElement>("#rtSamples")!;
  const bouncesInput = dlg.querySelector<HTMLInputElement>("#rtBounces")!;
  const cameraSel = dlg.querySelector<HTMLSelectElement>("#rtCamera")!;
  const floorSel = dlg.querySelector<HTMLSelectElement>("#rtFloor")!;
  const matSel = dlg.querySelector<HTMLSelectElement>("#rtMaterial")!;
  const fovInput = dlg.querySelector<HTMLInputElement>("#rtFov")!;
  const expInput = dlg.querySelector<HTMLInputElement>("#rtExposure")!;
  const previewImg = dlg.querySelector<HTMLImageElement>("#rtPreview")!;
  const placeholder = dlg.querySelector<HTMLDivElement>("#rtPlaceholder")!;
  const runBtn = dlg.querySelector<HTMLButtonElement>("#rtRun")!;
  const saveBtn = dlg.querySelector<HTMLButtonElement>("#rtSave")!;
  const liveBtn = dlg.querySelector<HTMLButtonElement>("#rtLiveBtn")!;
  const closeBtn = dlg.querySelector<HTMLButtonElement>("#rtClose")!;

  let lastRender: { png: string; name: string } | null = null;
  let rendering = false;
  let backend: RaytraceInfo | undefined;
  const saved = loadRaytracePrefs();
  sceneSel.value = saved.scene;
  engineSel.value = saved.engine;
  deviceSel.value = saved.device;
  resSel.value = saved.resolution;
  samplesInput.value = String(saved.samples);
  bouncesInput.value = String(saved.bounces);
  cameraSel.value = saved.camera;
  floorSel.value = saved.floor;
  matSel.value = saved.material;
  fovInput.value = String(saved.fov);
  expInput.value = String(saved.exposure);

  const currentLayout = (): SceneLayoutMode => {
    const v = sceneSel.value;
    return v === "bed" || v === "selected" ? v : "pose";
  };
  const poseCamera = () => currentLayout() === "pose" && cameraSel.value === "pose-live" ? currentPoseCamera() : null;
  const canSelect = state.plate.objects.some((obj) => obj.id === state.plate.selectedId);
  sceneSel.querySelector<HTMLOptionElement>('[value="selected"]')!.disabled = !canSelect;
  if (!canSelect && currentLayout() === "selected") sceneSel.value = "pose";

  function updateControls(setStatus = true) {
    const poseOption = cameraSel.querySelector<HTMLOptionElement>('[value="pose-live"]')!;
    const hasView = currentLayout() === "pose" && currentPoseCamera() !== null;
    poseOption.textContent = hasView ? "Current Pose View" : "Fit scene (isometric)";
    const camera = poseCamera();
    fovInput.disabled = camera !== null;
    if (camera) fovInput.value = String(camera.fov);
    bouncesInput.disabled = engineSel.value === "eevee";

    const blocked = !backend ? "Checking raytracer…" : !backend.available ? backend.reason || "Renderer unavailable."
      : deviceSel.value === "gpu" && !backend.cudaDll ? "CUDA unavailable. Choose Auto or CPU."
      : !state.plate.objects.length ? "Open a project or add a part first." : "";
    runBtn.disabled = rendering || !!blocked;
    liveBtn.disabled = !!blocked;
    runBtn.title = blocked || "Render this scene";
    liveBtn.title = blocked || "Render live in Pose as you orbit and zoom";
    if (!rendering && (blocked || (!lastRender && setStatus))) statusEl.textContent = blocked || "Ready to render.";
  }

  function settings(): SavedRaytracePrefs {
    return {
      scene: currentLayout(),
      engine: engineSel.value === "eevee" ? "eevee" : "cycles",
      device: deviceSel.value === "gpu" || deviceSel.value === "cpu" ? deviceSel.value : "auto",
      resolution: resSel.value,
      samples: Math.round(Math.max(1, Math.min(512, Number(samplesInput.value) || 32))),
      bounces: Math.round(Math.max(1, Math.min(16, Number(bouncesInput.value) || 6))),
      camera: cameraSel.value,
      floor: floorSel.value === "studio" || floorSel.value === "none" ? floorSel.value : "bed",
      material: matSel.value,
      fov: Math.max(15, Math.min(90, Number(fovInput.value) || 40)),
      exposure: Math.max(0.2, Math.min(4, Number(expInput.value) || 1.05)),
    };
  }
  dlg.addEventListener("change", (event) => {
    if (event.target === engineSel) samplesInput.value = engineSel.value === "eevee" ? "4" : "64";
    updateControls();
    saveRaytracePrefs(settings());
  });
  updateControls();

  const runRender = async () => {
    if (runBtn.disabled) return;
    const prefs = settings();
    const [w, h] = prefs.resolution.split("x").map(Number);
    const width = w || 960, height = h || 720;
    const { engine, device, samples, bounces, floor, exposure } = prefs;
    const camera = poseCamera();
    const name = `${printFileStem()}-${engine}.png`;
    rendering = true;
    runBtn.disabled = true;
    runBtn.textContent = "Rendering…";
    try {
      const parts = collectPlateParts(prefs.material, prefs.scene);
      if (!parts.length) {
        statusEl.textContent = "No visible parts in this scene.";
        return;
      }
      statusEl.textContent = `Rendering ${width}×${height} (${engine}, ${samples} spp, ${parts.length} part${parts.length === 1 ? "" : "s"})…`;
      const reply = await invokeRaytrace({
        parts, engine, device, width, height, samples, bounces, floor, exposure,
        camera: prefs.camera === "pose-live" ? "iso" : prefs.camera,
        fov: prefs.fov,
        ...camera,
      });
      if (!dlg.open) return;
      if (!reply.ok || !reply.pngB64) {
        statusEl.textContent = reply.error || "Render failed.";
        pushToast(reply.error || "Raytrace failed.");
        return;
      }
      lastRender = { png: reply.pngB64, name };
      previewImg.src = `data:image/png;base64,${reply.pngB64}`;
      previewImg.hidden = false;
      placeholder.hidden = true;
      saveBtn.disabled = false;
      const devLabel = reply.device === "cuda-gpu" ? "CUDA GPU" : "Rust CPU";
      const secs = ((reply.elapsedMs ?? 0) / 1000).toFixed(2);
      statusEl.textContent = `Done in ${secs}s · ${reply.width}×${reply.height} · ${reply.engine} · ${devLabel}`;
    } catch (e) {
      if (!dlg.open) return;
      statusEl.textContent = `Error: ${String(e)}`;
      pushToast(`Raytrace error: ${String(e)}`);
    } finally {
      rendering = false;
      updateControls(false);
      runBtn.textContent = "Render";
    }
  };

  runBtn.addEventListener("click", () => void runRender());

  liveBtn.addEventListener("click", () => {
    saveRaytracePrefs(settings());
    dlg.close();
    if (fx.refreshLiveRaytraceScene) {
      void fx.refreshLiveRaytraceScene();
      return;
    }
    void import("./raytrace-live.ts").then(({ startLiveRaytrace }) => startLiveRaytrace());
  });

  saveBtn.addEventListener("click", () => {
    void (async () => {
      if (!lastRender) return;
      const { name, png } = lastRender;
      const bytes = base64ToBytes(png);
      if (!bytes) return;
      try {
        if (await saveBytes(bytes, name, "png", "image/png") !== null) pushToast(`Saved ${name}`);
      } catch (e) {
        pushToast(`Could not save PNG: ${String(e)}`, "error");
      }
    })();
  });

  closeBtn.addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => dlg.remove());

  void queryInfo().then((info) => {
    if (!dlg.open) return;
    backend = info;
    badge.textContent = !info.available ? "Unavailable" : info.cudaDll ? "CUDA GPU" : "Rust CPU";
    const gpu = deviceSel.querySelector<HTMLOptionElement>('[value="gpu"]')!;
    gpu.disabled = !info.cudaDll;
    if (gpu.disabled) gpu.textContent = "CUDA GPU (unavailable)";
    updateControls();
    // Opening Settings on a live session must not start a second render. Large CPU
    // renders can occupy every core for minutes, so wait for an explicit Render.
    if (!fx.refreshLiveRaytraceScene && info.cudaDll && deviceSel.value !== "cpu") void runRender();
  });
}
