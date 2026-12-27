/**
 * Raytrace Studio dialog — drives the Blood-lang Cycles & EEVEE raytracer
 * (with RTX CUDA GPU acceleration and Blood PoolTasks CPU fallback) directly
 * from the active lime-slice plate.
 */
import { base64ToBytes, bytesToBase64 } from "../base64.ts";
import { plateAssembled } from "../export-scope.ts";
import { encodeStl } from "../mesh-place.ts";
import { isHidden } from "../model-hidden.ts";
import { applyPose, IDENTITY_POSE, type Affine } from "../model-space.ts";
import { partColourOf } from "../part-colour.ts";
import { meshSeat, modelPoseOf, plateObjectPositions, type PlateObject } from "../plate.ts";
import { isTauri } from "../platform.ts";
import { pushToast } from "../ui/toasts.ts";
import { liveAssemblies } from "./assemblies.ts";
import { livePlate, printFileStem } from "./files.ts";
import { currentPoseCamera } from "./pose.ts";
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
  log?: string;
  error?: string;
}

interface RaytraceInfo {
  available: boolean;
  binary?: string;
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
  try {
    const raw = window.localStorage.getItem(RAYTRACE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<SavedRaytracePrefs>;
    return {
      scene: parsed.scene === "bed" || parsed.scene === "selected" ? parsed.scene : "pose",
      engine: parsed.engine === "eevee" ? "eevee" : "cycles",
      device: parsed.device === "gpu" || parsed.device === "cpu" ? parsed.device : "auto",
      resolution: typeof parsed.resolution === "string" && parsed.resolution.includes("x") ? parsed.resolution : "960x720",
      samples: typeof parsed.samples === "number" && Number.isFinite(parsed.samples) ? Math.max(1, Math.min(512, parsed.samples)) : 64,
      bounces: typeof parsed.bounces === "number" && Number.isFinite(parsed.bounces) ? Math.max(1, Math.min(16, parsed.bounces)) : 6,
      camera: typeof parsed.camera === "string" && parsed.camera ? parsed.camera : "pose-live",
      floor: parsed.floor === "studio" || parsed.floor === "none" ? parsed.floor : "bed",
      material: typeof parsed.material === "string" && parsed.material ? parsed.material : "auto",
      fov: typeof parsed.fov === "number" && Number.isFinite(parsed.fov) ? Math.max(15, Math.min(90, parsed.fov)) : 40,
      exposure: typeof parsed.exposure === "number" && Number.isFinite(parsed.exposure) ? Math.max(0.2, Math.min(4, parsed.exposure)) : 1.05,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveRaytracePrefs(next: SavedRaytracePrefs): void {
  try {
    window.localStorage.setItem(RAYTRACE_PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

let stylesMounted = false;
let lastPngB64: string | null = null;
let rendering = false;

function ensureStyles(): void {
  if (stylesMounted) return;
  stylesMounted = true;
  const style = document.createElement("style");
  style.textContent = `
    dialog.raytrace-dialog {
      width: min(1120px, 94vw);
      max-height: 92vh;
      padding: 0;
      border: 1px solid var(--line, #2f353d);
      border-radius: 12px;
      background: var(--surface, #171a1f);
      color: var(--ink, #e8edf2);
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
      border-bottom: 1px solid var(--line, #2f353d);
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
      color: #6ce074;
      border: 1px solid rgba(82, 196, 90, 0.35);
    }
    .rt-body {
      display: grid;
      grid-template-columns: 270px 1fr;
      min-height: 460px;
      overflow: hidden;
    }
    @media (max-width: 780px) {
      .rt-body { grid-template-columns: 1fr; }
    }
    .rt-controls {
      padding: 14px;
      border-right: 1px solid var(--line, #2f353d);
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
      color: var(--muted, #9aa4b2);
      font-weight: 500;
    }
    .rt-field select,
    .rt-field input {
      background: var(--bg, #101216);
      color: var(--ink, #e8edf2);
      border: 1px solid var(--line, #2f353d);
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
    .rt-stage img {
      max-width: 100%;
      max-height: 68vh;
      border-radius: 8px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
      display: block;
    }
    .rt-placeholder {
      color: var(--muted, #9aa4b2);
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
      border-top: 1px solid var(--line, #2f353d);
      gap: 12px;
      font-size: 12px;
    }
    .rt-status {
      color: var(--muted, #9aa4b2);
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

function transformPositions(sourcePos: Float32Array, seat: number, pose: Affine): Float32Array {
  const out = new Float32Array(sourcePos.length);
  for (let i = 0; i + 2 < sourcePos.length; i += 3) {
    const pt = applyPose(pose, [sourcePos[i]!, sourcePos[i + 1]!, sourcePos[i + 2]! + seat]);
    out[i] = pt[0];
    out[i + 1] = pt[1];
    out[i + 2] = pt[2];
  }
  return out;
}

function buildPartPayload(
  obj: PlateObject,
  positions: Float32Array,
  index: number,
  materialOverride: string,
): RaytracePartPayload {
  const stlBuf = encodeStl(positions, obj.name || `part-${index + 1}`);
  const mat = resolvePartMaterial(obj, materialOverride);
  const { colour, from } = partColourOf({ part: obj.color, index });
  const color =
    materialOverride !== "auto"
      ? ""
      : from === "part" || mat === "filament"
        ? colour
        : "";
  return {
    stlB64: bytesToBase64(new Uint8Array(stlBuf)),
    material: mat,
    color,
  };
}

export function collectPlateParts(materialOverride: string, layout: SceneLayoutMode): RaytracePartPayload[] {
  const allObjects = livePlate();
  const visible = allObjects.filter((o) => !isHidden(o.id));
  const objects =
    layout === "selected"
      ? visible.filter((o) => o.id === state.plate.selectedId)
      : visible;

  if (objects.length > 0) {
    if (layout === "bed") {
      const placed = plateObjectPositions(objects, state.profile.bedX, state.profile.bedY);
      return objects.map((obj, index) => buildPartPayload(obj, placed[index]!, index, materialOverride));
    }

    // Pose (assembled design-space scene): matches Pose view and multi-part assemblies.
    const byId = new Map(objects.map((o) => [o.id, o]));
    const built = plateAssembled(
      objects.map((obj) => ({ id: obj.id, modelPose: modelPoseOf(obj) })),
      liveAssemblies(),
    );
    const parts: RaytracePartPayload[] = [];
    const seen = new Set<string>();
    built.assembly.members.forEach((member, index) => {
      const obj = byId.get(member.object);
      if (!obj || seen.has(obj.id)) return;
      seen.add(obj.id);
      const pose = built.poses.get(member.object) ?? modelPoseOf(obj) ?? IDENTITY_POSE;
      const seat = meshSeat(obj.bytes) ?? 0;
      const posed = transformPositions(obj.sourcePos, seat, pose);
      if (posed.length >= 9) {
        parts.push(buildPartPayload(obj, posed, index, materialOverride));
      }
    });
    // Include any visible object not referenced in built.assembly.members
    objects.forEach((obj, index) => {
      if (seen.has(obj.id)) return;
      const pose = modelPoseOf(obj) ?? IDENTITY_POSE;
      const seat = meshSeat(obj.bytes) ?? 0;
      const posed = transformPositions(obj.sourcePos, seat, pose);
      if (posed.length >= 9) {
        parts.push(buildPartPayload(obj, posed, index, materialOverride));
      }
    });
    if (parts.length > 0) return parts;
  }

  if (state.placed?.positions && state.placed.positions.length > 0) {
    const stlBuf = encodeStl(state.placed.positions, printFileStem());
    return [
      {
        stlB64: bytesToBase64(new Uint8Array(stlBuf)),
        material: materialOverride === "auto" ? "filament" : materialOverride,
        color: "",
      },
    ];
  }
  return [];
}

export function openRaytraceDialog(): void {
  ensureStyles();
  const existing = document.querySelector<HTMLDialogElement>("#raytraceDialog");
  if (existing) {
    existing.remove();
  }

  const dlg = document.createElement("dialog");
  dlg.id = "raytraceDialog";
  dlg.className = "raytrace-dialog";
  dlg.innerHTML = `
    <div class="rt-shell">
      <div class="rt-head">
        <h2>
          Raytrace Studio
          <span class="rt-badge" id="rtBadge">Blood-lang</span>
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
              <option value="cpu">CPU (Blood PoolTasks)</option>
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
              <input id="rtSamples" type="number" min="1" max="512" step="4" value="64" />
            </div>
            <div class="rt-field">
              <label for="rtBounces">Bounces</label>
              <input id="rtBounces" type="number" min="1" max="16" step="1" value="6" />
            </div>
          </div>
          <div class="rt-field">
            <label for="rtCamera">Camera</label>
            <select id="rtCamera">
              <option value="pose-live" selected>Current Pose View (Angle &amp; Distance)</option>
              <option value="iso">Isometric (3/4 Hero)</option>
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
              <option value="studio">Studio Cyclorama</option>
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
            Ready to render the current plate with Blood-lang Cycles / EEVEE.
          </div>
          <img id="rtPreview" alt="Raytraced render preview" hidden />
        </div>
      </div>
      <div class="rt-foot">
        <span class="rt-status" id="rtStatus">Checking Blood raytracer…</span>
        <div class="rt-actions">
          <button type="button" class="btn" id="rtLiveBtn" title="Keep raytracing live in Pose view as you orbit and zoom">Live Viewport</button>
          <button type="button" class="btn" id="rtSave" disabled>Save PNG…</button>
          <button type="button" class="btn primary" id="rtRun">Render</button>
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

  const persistCurrent = () => {
    saveRaytracePrefs({
      scene: currentLayout(),
      engine: engineSel.value === "eevee" ? "eevee" : "cycles",
      device: deviceSel.value === "gpu" || deviceSel.value === "cpu" ? deviceSel.value : "auto",
      resolution: resSel.value,
      samples: Math.max(1, Math.min(512, Number(samplesInput.value) || 32)),
      bounces: Math.max(1, Math.min(16, Number(bouncesInput.value) || 6)),
      camera: cameraSel.value,
      floor: floorSel.value === "studio" || floorSel.value === "none" ? floorSel.value : "bed",
      material: matSel.value,
      fov: Math.max(15, Math.min(90, Number(fovInput.value) || 40)),
      exposure: Math.max(0.2, Math.min(4, Number(expInput.value) || 1.05)),
    });
  };

  for (const el of [sceneSel, deviceSel, resSel, samplesInput, bouncesInput, floorSel, matSel, fovInput, expInput]) {
    el.addEventListener("change", persistCurrent);
  }

  engineSel.addEventListener("change", () => {
    samplesInput.value = engineSel.value === "eevee" ? "4" : "64";
    persistCurrent();
  });

  cameraSel.addEventListener("change", () => {
    if (cameraSel.value === "pose-live") {
      const live = currentPoseCamera();
      if (live) fovInput.value = String(Math.round(live.fov));
    }
    persistCurrent();
  });

  const currentLayout = (): SceneLayoutMode => {
    const v = sceneSel.value;
    return v === "bed" || v === "selected" ? v : "pose";
  };

  const runRender = async () => {
    if (rendering) return;
    const parts = collectPlateParts(matSel.value, currentLayout());
    if (parts.length === 0) {
      statusEl.textContent = "No parts on the plate. Open a sample or mesh first.";
      pushToast("No parts on the plate to raytrace.");
      return;
    }

    const [wStr, hStr] = resSel.value.split("x");
    const width = Number(wStr) || 960;
    const height = Number(hStr) || 720;
    const engine = engineSel.value === "eevee" ? "eevee" : "cycles";
    const device = (deviceSel.value === "gpu" || deviceSel.value === "cpu" ? deviceSel.value : "auto") as
      | "auto"
      | "gpu"
      | "cpu";
    const samples = Math.max(1, Math.min(512, Number(samplesInput.value) || 32));
    const bounces = Math.max(1, Math.min(16, Number(bouncesInput.value) || 6));
    const floor = (floorSel.value === "studio" || floorSel.value === "none" ? floorSel.value : "bed") as
      | "bed"
      | "studio"
      | "none";

    rendering = true;
    runBtn.disabled = true;
    runBtn.textContent = "Rendering…";
    statusEl.textContent = `Rendering ${width}×${height} (${engine}, ${samples} spp, ${parts.length} part${parts.length === 1 ? "" : "s"})…`;

    const useLivePoseCam = cameraSel.value === "pose-live";
    const liveCam = useLivePoseCam ? currentPoseCamera() : null;
    const cameraPreset = useLivePoseCam ? "iso" : cameraSel.value;
    const fov = liveCam ? Number(fovInput.value) || liveCam.fov : Number(fovInput.value) || 35;

    try {
      const reply = await invokeRaytrace({
        parts,
        engine,
        device,
        width,
        height,
        samples,
        bounces,
        floor,
        camera: cameraPreset,
        ...(liveCam ? { eye: liveCam.eye, target: liveCam.target } : {}),
        fov,
        exposure: Number(expInput.value) || 1.05,
      });
      if (!reply.ok || !reply.pngB64) {
        statusEl.textContent = reply.error || "Render failed.";
        pushToast(reply.error || "Raytrace failed.");
        return;
      }
      lastPngB64 = reply.pngB64;
      previewImg.src = `data:image/png;base64,${reply.pngB64}`;
      previewImg.hidden = false;
      placeholder.hidden = true;
      saveBtn.disabled = false;
      const devLabel = reply.device === "cuda-gpu" ? "CUDA GPU" : "Rust CPU";
      const secs = ((reply.elapsedMs ?? 0) / 1000).toFixed(2);
      statusEl.textContent = `Done in ${secs}s · ${reply.width}×${reply.height} · ${reply.engine} · ${devLabel}`;
    } catch (e) {
      statusEl.textContent = `Error: ${String(e)}`;
      pushToast(`Raytrace error: ${String(e)}`);
    } finally {
      rendering = false;
      runBtn.disabled = false;
      runBtn.textContent = "Render";
    }
  };

  runBtn.addEventListener("click", () => void runRender());

  liveBtn.addEventListener("click", () => {
    persistCurrent();
    dlg.close();
    void import("./raytrace-live.ts").then(({ startLiveRaytrace }) => startLiveRaytrace());
  });

  saveBtn.addEventListener("click", () => {
    void (async () => {
      if (!lastPngB64) return;
      const bytes = base64ToBytes(lastPngB64);
      if (!bytes) return;
      const name = `${printFileStem()}-${engineSel.value}.png`;
      await saveBytes(bytes, name, "png", "image/png");
      pushToast(`Saved ${name}`);
    })();
  });

  closeBtn.addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => dlg.remove());

  void queryInfo().then((info) => {
    if (info.available) {
      badge.textContent = info.cudaDll ? "Rust + CUDA GPU" : "Rust CPU";
      statusEl.textContent = info.cudaDll
        ? "Ready (Rust + RTX CUDA GPU detected)."
        : "Ready (Rust multi-core CPU renderer).";
      if (collectPlateParts(matSel.value, currentLayout()).length > 0) {
        void runRender();
      }
    } else {
      badge.textContent = "Binary missing";
      statusEl.textContent = info.reason || "Blood raytracer binary not found.";
    }
  });
}
