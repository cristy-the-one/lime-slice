/**
 * Raytrace Studio dialog — drives the Rust Cycles & EEVEE raytracer
 * (with RTX CUDA GPU acceleration and Rayon multi-core CPU fallback) directly
 * from the active lime-slice plate.
 */
import { base64ToBytes, bytesToBase64 } from "../base64.ts";
import { encodeStl } from "../mesh-place.ts";
import { isHidden } from "../model-hidden.ts";
import { posedPositions, seatLift, thenPose } from "../model-space.ts";
import { anyLamp, ownPose, raytraceAppearance, visibleInRender, type Appearance } from "../raytrace-part.ts";
import type { Affine } from "../model-space.ts";
import { meshSeat, type PlateObject } from "../plate.ts";
import { isTauri } from "../platform.ts";
import { prefs } from "../prefs.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { livePlate, objectPlacement, printFileStem } from "./files.ts";
import { currentPoseCamera, currentPoseScene } from "./pose.ts";
import { saveBytes } from "./save-bytes.ts";
import { state } from "./state.ts";
import { make } from "../ui/dom.ts";

type RaytracePartPayload = Appearance & { stlB64: string };

interface Lighting {
  lighting: "day" | "evening" | "night" | "lamps";
  backdrop?: string;
}

interface RaytraceRequestPayload extends Lighting {
  denoise: number;
  retainForDenoise: boolean;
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
  denoiseId?: string;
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
  /** An RTX card whose driver brings OptiX. */
  optix?: boolean;
  reason?: string;
}

const RAYTRACE_PREFS_KEY = "lime-slice-raytrace-prefs";

interface SavedRaytracePrefs extends Lighting {
  denoise: boolean;
  denoiseStrength: number;
  scene: SceneLayoutMode;
  engine: "cycles" | "eevee";
  device: "auto" | "gpu" | "cpu";
  resolution: string;
  samples: number;
  bounces: number;
  camera: string;
  floor: "bed" | "studio" | "none";
  /** Every part in one plain grey. */
  clay: boolean;
  fov: number;
  exposure: number;
  /** What cleans Live's frames: our own filter, or OptiX on an RTX card. */
  liveDenoiser: "lime" | "optix";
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
  clay: false,
  fov: 40,
  exposure: 1.05,
  lighting: "day",
  denoise: false,
  denoiseStrength: 50,
  liveDenoiser: "lime",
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
    resolution: parsed.resolution && RESOLUTIONS.has(parsed.resolution) ? parsed.resolution : DEFAULT_PREFS.resolution,
    samples: Math.round(number(parsed.samples, 1, 512, DEFAULT_PREFS.samples)),
    bounces: Math.round(number(parsed.bounces, 1, 16, DEFAULT_PREFS.bounces)),
    camera: typeof parsed.camera === "string" && parsed.camera ? parsed.camera : DEFAULT_PREFS.camera,
    floor: parsed.floor === "studio" || parsed.floor === "none" ? parsed.floor : "bed",
    clay: parsed.clay === true,
    fov: number(parsed.fov, 15, 90, DEFAULT_PREFS.fov),
    exposure: number(parsed.exposure, 0.2, 64, DEFAULT_PREFS.exposure),
    lighting: lightingOf(parsed.lighting),
    backdrop: typeof parsed.backdrop === "string" && /^#[\da-f]{6}$/i.test(parsed.backdrop) ? parsed.backdrop : undefined,
    denoise: parsed.denoise === true,
    denoiseStrength: Math.round(number(parsed.denoiseStrength, 1, 100, 50)),
    liveDenoiser: parsed.liveDenoiser === "optix" ? "optix" : "lime",
  };
}

/** Only lamps needs one: without it the choice falls back to Night, and says why it is shut. */
function lightingOf(value: unknown): Lighting["lighting"] {
  if (value === "lamps") return anyLamp(state.plate.objects) ? value : "night";
  return value === "night" || value === "evening" ? value : "day";
}

const RESOLUTIONS = new Map([
  ["640x480", "640 × 480 · Fast"],
  ["960x720", "960 × 720 · Studio"],
  ["1280x720", "1280 × 720 · HD"],
  ["1920x1080", "1920 × 1080 · Full HD"],
  ["2560x1440", "2560 × 1440 · QHD"],
  ["3840x2160", "3840 × 2160 · 4K"],
  ["1080x1080", "1080 × 1080 · Square"],
  ["2048x2048", "2048 × 2048 · Square"],
]);

export function saveRaytracePrefs(next: SavedRaytracePrefs): void {
  prefs.setJson(RAYTRACE_PREFS_KEY, next);
}

let stylesMounted = false;

function ensureStyles(): void {
  if (stylesMounted) return;
  stylesMounted = true;
  const style = make("style", { textContent: `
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
      grid-template-columns: 288px minmax(0, 1fr);
      min-height: min(460px, 55vh);
      overflow: hidden;
    }
    @media (max-width: 780px) {
      .rt-body { grid-template-columns: 1fr; grid-template-rows: minmax(150px, 1fr) minmax(100px, 1fr); }
      .rt-foot { flex-wrap: wrap; }
      .rt-stage img:not([hidden]) { object-fit: contain; height: 100%; }
    }
    .rt-controls {
      min-width: 0;
      margin: 0;
      border: 0;
      padding: 14px;
      border-right: 1px solid var(--border);
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .rt-field {
      min-width: 0;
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
    .rt-field input:not([type="checkbox"]) {
      min-width: 0;
      background: var(--surface-0);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
    }
    .rt-row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .rt-options, .rt-options label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
    }
    .rt-options { justify-content: space-between; }
    .rt-options input[type="checkbox"] { margin: 0; accent-color: var(--accent); }
    .rt-options input[type="color"] {
      width: 34px;
      height: 24px;
      padding: 1px 3px;
      background: var(--surface-0);
      border: 1px solid var(--border);
      border-radius: 5px;
    }
    .rt-options input[type="color"]:disabled { opacity: 0.4; }
    .rt-denoise input[type="range"] {
      min-width: 40px;
      flex: 1;
      padding: 0;
      accent-color: var(--accent);
    }
    .rt-denoise output { min-width: 4ch; text-align: right; font-variant-numeric: tabular-nums; }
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
  ` });
  document.head.append(style);
}

export async function queryInfo(): Promise<RaytraceInfo> {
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

export async function releaseRaytraceScene(sceneId: string): Promise<void> {
  const payload = JSON.stringify({ sceneId });
  try {
    if (isTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("raytrace_release_scene", { payload });
    } else {
      await fetch("/api/raytrace/release", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: payload, keepalive: true,
      });
    }
  } catch {
    // The local server may already have shut down.
  }
}

async function invokeRaytrace(payload: RaytraceRequestPayload | { denoiseId: string; denoise: number }): Promise<RaytraceReply> {
  const action = "denoiseId" in payload ? "finish" : "render";
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<string>("raytrace_" + action, { payload: JSON.stringify(payload) });
    return JSON.parse(raw) as RaytraceReply;
  }
  const res = await fetch("/api/raytrace/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as RaytraceReply;
}

type SceneLayoutMode = "pose" | "bed" | "selected";

function buildPartPayload(
  obj: PlateObject,
  positions: Float32Array,
  index: number,
  clay: boolean,
  pose?: Affine,
  animation?: string,
): RaytracePartPayload {
  const stlBuf = encodeStl(positions, obj.name || `part-${index + 1}`);
  return {
    stlB64: bytesToBase64(new Uint8Array(stlBuf)),
    ...raytraceAppearance(obj, index, { animation, clay, pose }),
  };
}

const layFlat = (obj: PlateObject, index: number, clay: boolean): RaytracePartPayload => {
  const { positions } = objectPlacement(obj);
  return buildPartPayload(obj, positions, index, clay, ownPose(obj.sourcePos, meshSeat(obj.bytes) ?? 0, positions));
};

export function collectPlateParts(clay: boolean, layout: SceneLayoutMode): RaytracePartPayload[] {
  const objects = livePlate();
  if (layout === "bed") {
    return objects.flatMap((obj, index) => isHidden(obj.id) || !visibleInRender(obj) || obj.sourcePos.length < 9
      ? [] : [layFlat(obj, index, clay)]);
  }

  const scene = currentPoseScene();
  const byId = new Map(objects.map((obj) => [obj.id, obj]));
  return scene.parts.flatMap((part, index) => {
    if (layout === "selected" && part.id !== state.plate.selectedId) return [];
    const obj = byId.get(part.id);
    if (!obj || !visibleInRender(obj) || part.positions.length < 9) return [];
    return [buildPartPayload(obj, posedPositions(part.positions, part.matrix), index, clay, thenPose(seatLift(-(part.seat ?? 0)), part.matrix), scene.colors?.get(part.id))];
  });
}

export function openRaytraceDialog(): void {
  ensureStyles();
  const existing = document.querySelector<HTMLDialogElement>("#raytraceDialog");
  if (existing?.open) return;
  existing?.remove();

  const dlg = make("dialog", { id: "raytraceDialog", className: "raytrace-dialog", "aria-labelledby": "rtHeading" });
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
        <fieldset class="rt-controls" aria-label="Render settings">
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
            <select id="rtRes"></select>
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
          <div class="rt-row">
            <div class="rt-field">
              <label for="rtLighting">Lighting</label>
              <select id="rtLighting">
                <option value="day">Day</option>
                <option value="evening">Evening</option>
                <option value="night">Night</option>
                <option value="lamps">Only lamps</option>
              </select>
            </div>
            <div class="rt-field">
              <label for="rtFloor">Floor</label>
              <select id="rtFloor">
                <option value="bed" selected>Print bed</option>
                <option value="studio">Studio</option>
                <option value="none">None</option>
              </select>
            </div>
          </div>
          <div class="rt-options">
            <label><input id="rtUseBackdrop" type="checkbox" />Backdrop</label>
            <input id="rtBackdrop" type="color" value="#172038" aria-label="Backdrop colour" />
          </div>
          <div class="rt-options rt-denoise" title="Takes out the grain and keeps edges sharp, without tracing again. Lower leaves some grain, higher also smooths faint detail. Toggle to compare with the original.">
            <label><input id="rtDenoise" type="checkbox" />Denoise</label>
            <input id="rtStrength" type="range" min="0" max="100" step="1" aria-label="Denoise strength" />
            <output id="rtAmount" for="rtStrength"></output>
          </div>
          <div class="rt-options" title="Every part in one plain grey, to look at the shapes alone. Glass and lamps stay.">
            <label><input id="rtClay" type="checkbox" />Clay</label>
          </div>
          <div class="rt-row">
            <div class="rt-field">
              <label for="rtFov">FOV (°)</label>
              <input id="rtFov" type="number" min="15" max="90" step="1" value="35" />
            </div>
            <div class="rt-field">
              <label for="rtExposure">Exposure</label>
              <input id="rtExposure" type="number" min="0.2" max="64" step="0.05" value="1.05" />
            </div>
          </div>
        </fieldset>
        <div class="rt-stage" id="rtStage">
          <div class="rt-placeholder" id="rtPlaceholder">
            Preview the lighting or render at the selected resolution.
          </div>
          <img id="rtPreview" alt="Raytraced render preview" hidden />
        </div>
      </div>
      <div class="rt-foot">
        <span class="rt-status" id="rtStatus" role="status">Checking raytracer…</span>
        <div class="rt-actions">
          <button type="button" class="btn" id="rtLiveBtn" title="Keep raytracing live in Pose view as you orbit and zoom" disabled>Live RT</button>
          <button type="button" class="btn" id="rtQuick" title="Check framing and lighting with a one-sample EEVEE preview" disabled>Preview</button>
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
  for (const [value, label] of RESOLUTIONS) resSel.add(new Option(label, value));
  const lightingSel = dlg.querySelector<HTMLSelectElement>("#rtLighting")!;
  const useBackdrop = dlg.querySelector<HTMLInputElement>("#rtUseBackdrop")!;
  const backdropInput = dlg.querySelector<HTMLInputElement>("#rtBackdrop")!;
  const denoiseInput = dlg.querySelector<HTMLInputElement>("#rtDenoise")!;
  const strength = dlg.querySelector<HTMLInputElement>("#rtStrength")!;
  const amount = dlg.querySelector<HTMLOutputElement>("#rtAmount")!;
  const samplesInput = dlg.querySelector<HTMLInputElement>("#rtSamples")!;
  const bouncesInput = dlg.querySelector<HTMLInputElement>("#rtBounces")!;
  const cameraSel = dlg.querySelector<HTMLSelectElement>("#rtCamera")!;
  const floorSel = dlg.querySelector<HTMLSelectElement>("#rtFloor")!;
  const clayInput = dlg.querySelector<HTMLInputElement>("#rtClay")!;
  const fovInput = dlg.querySelector<HTMLInputElement>("#rtFov")!;
  const expInput = dlg.querySelector<HTMLInputElement>("#rtExposure")!;
  const previewImg = dlg.querySelector<HTMLImageElement>("#rtPreview")!;
  const placeholder = dlg.querySelector<HTMLDivElement>("#rtPlaceholder")!;
  const runBtn = dlg.querySelector<HTMLButtonElement>("#rtRun")!;
  const quickBtn = dlg.querySelector<HTMLButtonElement>("#rtQuick")!;
  const saveBtn = dlg.querySelector<HTMLButtonElement>("#rtSave")!;
  const liveBtn = dlg.querySelector<HTMLButtonElement>("#rtLiveBtn")!;
  const closeBtn = dlg.querySelector<HTMLButtonElement>("#rtClose")!;

  let lastRender: { png: string; name: string; denoiseId?: string; applied: number } | null = null;
  let previewing = false;
  let finishing = false;
  const controls = dlg.querySelector<HTMLFieldSetElement>(".rt-controls")!;
  let rendering = false;
  let backend: RaytraceInfo | undefined;
  const saved = loadRaytracePrefs();
  sceneSel.value = saved.scene;
  engineSel.value = saved.engine;
  deviceSel.value = saved.device;
  resSel.value = saved.resolution;
  lightingSel.value = saved.lighting;
  useBackdrop.checked = !!saved.backdrop;
  if (saved.backdrop) backdropInput.value = saved.backdrop;
  let preferredStrength = saved.denoiseStrength;
  function showStrength(value: number) {
    if (value) preferredStrength = value;
    denoiseInput.checked = value > 0;
    strength.valueAsNumber = value;
    amount.value = value ? value + "%" : "Off";
    strength.setAttribute("aria-valuetext", amount.value);
  }
  showStrength(saved.denoise ? preferredStrength : 0);
  denoiseInput.addEventListener("input", () => showStrength(denoiseInput.checked ? preferredStrength : 0));
  strength.addEventListener("input", () => showStrength(strength.valueAsNumber));
  samplesInput.value = String(saved.samples);
  bouncesInput.value = String(saved.bounces);
  cameraSel.value = saved.camera;
  floorSel.value = saved.floor;
  clayInput.checked = saved.clay;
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
    const lamps = lightingSel.querySelector<HTMLOptionElement>('[value="lamps"]')!;
    lamps.disabled = !anyLamp(state.plate.objects);
    lamps.title = lamps.disabled ? "No part glows. Turn up a part's Glow in Pose first." : "Only what glows gives light: no studio lights, no sky.";
    lightingSel.value = lightingOf(lightingSel.value);
    bouncesInput.disabled = engineSel.value === "eevee";
    backdropInput.disabled = !useBackdrop.checked;

    const blocked = !backend ? "Checking raytracer…" : !backend.available ? backend.reason || "Renderer unavailable."
      : deviceSel.value === "gpu" && !backend.cudaDll ? "CUDA unavailable. Choose Auto or CPU."
      : !state.plate.objects.length ? "Open a project or add a part first." : "";
    runBtn.disabled = quickBtn.disabled = liveBtn.disabled = rendering || finishing || !!blocked;
    controls.disabled = rendering;
    saveBtn.disabled = rendering || finishing || !lastRender;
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
      lighting: lightingOf(lightingSel.value),
      backdrop: useBackdrop.checked ? backdropInput.value : undefined,
      denoise: denoiseInput.checked,
      denoiseStrength: preferredStrength,
      samples: Math.round(Math.max(1, Math.min(512, Number(samplesInput.value) || 32))),
      bounces: Math.round(Math.max(1, Math.min(16, Number(bouncesInput.value) || 6))),
      camera: cameraSel.value,
      floor: floorSel.value === "studio" || floorSel.value === "none" ? floorSel.value : "bed",
      clay: clayInput.checked,
      fov: Math.max(15, Math.min(90, Number(fovInput.value) || 40)),
      exposure: Math.max(0.2, Math.min(64, Number(expInput.value) || 1.05)),
      liveDenoiser: loadRaytracePrefs().liveDenoiser,
    };
  }
  // Only process a full still. Coalesce edits while the backend filters the original pixels.
  async function applyDenoise() {
    const still = lastRender;
    if (!still?.denoiseId || previewing || rendering || finishing) return;
    finishing = true;
    updateControls(false);
    try {
      while (dlg.open && still.applied !== strength.valueAsNumber) {
        const denoise = strength.valueAsNumber;
        statusEl.textContent = denoise ? "Reducing grain…" : "Restoring original…";
        const reply = await invokeRaytrace({ denoiseId: still.denoiseId, denoise });
        if (!dlg.open) return;
        if (!reply.ok || !reply.pngB64) throw new Error(reply.error || "Could not update the image.");
        if (denoise !== strength.valueAsNumber) continue;
        still.png = reply.pngB64;
        still.applied = denoise;
        previewImg.src = "data:image/png;base64," + still.png;
      }
      statusEl.textContent = still.applied ? "Denoise " + still.applied + "% · Ready to save." : "Original · Ready to save.";
    } catch (error) {
      if (!dlg.open) return;
      showStrength(still.applied);
      saveRaytracePrefs(settings());
      statusEl.textContent = String(error);
    } finally {
      finishing = false;
      updateControls(false);
    }
  }

  dlg.addEventListener("change", (event) => {
    if (event.target === engineSel) samplesInput.value = engineSel.value === "eevee" ? "4" : "64";
    updateControls();
    saveRaytracePrefs(settings());
    if (event.target === strength || event.target === denoiseInput) void applyDenoise();
  });
  updateControls();

  const runRender = async (quick = false) => {
    if (runBtn.disabled) return;
    const prefs = settings();
    const [w, h] = prefs.resolution.split("x").map(Number);
    const scale = quick ? Math.min(640 / w, 480 / h, 1) : 1;
    const width = Math.round(w * scale), height = Math.round(h * scale);
    const engine = quick ? "eevee" : prefs.engine;
    const samples = quick ? 1 : prefs.samples;
    const { device, bounces, floor, exposure, lighting, backdrop } = prefs;
    const camera = poseCamera();
    const name = `${printFileStem()}-${engine}.png`;
    rendering = true;
    updateControls();
    const active = quick ? quickBtn : runBtn;
    active.textContent = quick ? "Previewing…" : "Rendering…";
    try {
      const parts = collectPlateParts(prefs.clay, prefs.scene);
      if (!parts.length) {
        statusEl.textContent = "No visible parts in this scene.";
        return;
      }
      statusEl.textContent = `Rendering ${width}×${height} (${engine}, ${samples} spp, ${parts.length} part${parts.length === 1 ? "" : "s"})…`;
      const reply = await invokeRaytrace({
        parts, engine, device, width, height, samples, bounces, floor, exposure,
        lighting, backdrop, denoise: quick || !prefs.denoise ? 0 : prefs.denoiseStrength,
        retainForDenoise: !quick,
        camera: prefs.camera === "pose-live" ? "iso" : prefs.camera,
        fov: prefs.fov,
        ...camera,
      });
      if (!dlg.open) {
        if (reply.denoiseId) void releaseRaytraceScene(reply.denoiseId);
        return;
      }
      if (!reply.ok || !reply.pngB64) {
        statusEl.textContent = reply.error || "Render failed.";
        pushToast(reply.error || "Raytrace failed.");
        return;
      }
      previewing = quick;
      if (!quick) lastRender = { png: reply.pngB64, name, denoiseId: reply.denoiseId, applied: prefs.denoise ? prefs.denoiseStrength : 0 };
      saveBtn.textContent = quick && lastRender ? "Save last render…" : "Save PNG…";
      previewImg.src = `data:image/png;base64,${reply.pngB64}`;
      previewImg.hidden = false;
      placeholder.hidden = true;
      const devLabel = reply.device === "cuda-gpu" ? "CUDA GPU" : "Rust CPU";
      const secs = ((reply.elapsedMs ?? 0) / 1000).toFixed(2);
      statusEl.textContent = quick
        ? `Preview · ${reply.width}×${reply.height} · ${devLabel} · Render to save a PNG`
        : `Done in ${secs}s · ${reply.width}×${reply.height} · ${reply.engine} · ${devLabel}`;
    } catch (e) {
      if (!dlg.open) return;
      statusEl.textContent = `Error: ${String(e)}`;
      pushToast(`Raytrace error: ${String(e)}`);
    } finally {
      rendering = false;
      updateControls(false);
      active.textContent = quick ? "Preview" : "Render";
    }
  };

  runBtn.addEventListener("click", () => void runRender());
  quickBtn.addEventListener("click", () => void runRender(true));

  liveBtn.addEventListener("click", () => {
    saveRaytracePrefs(settings());
    dlg.close("live");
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
  dlg.addEventListener("close", () => {
    if (lastRender?.denoiseId) void releaseRaytraceScene(lastRender.denoiseId);
    dlg.remove();
    // Live RT keeps a resident scene. Apply all edits together, including on Escape.
    if (fx.refreshLiveRaytraceScene) {
      const current = loadRaytracePrefs();
      const liveFields = ["engine", "device", "samples", "bounces", "floor", "clay", "exposure", "lighting", "backdrop", "denoise", "denoiseStrength"] as const;
      if (liveFields.some(key => saved[key] !== current[key])) void fx.refreshLiveRaytraceScene();
    } else if (dlg.returnValue === "live") {
      void import("./raytrace-live.ts").then(({ startLiveRaytrace }) => startLiveRaytrace());
    }
  });

  void queryInfo().then((info) => {
    if (!dlg.open) return;
    backend = info;
    badge.textContent = !info.available ? "Unavailable" : info.cudaDll ? "CUDA GPU" : "Rust CPU";
    const gpu = deviceSel.querySelector<HTMLOptionElement>('[value="gpu"]')!;
    gpu.disabled = !info.cudaDll;
    if (gpu.disabled) gpu.textContent = "CUDA GPU (unavailable)";
    updateControls();
    // Never replay a costly saved render on open. Preview only on an idle GPU.
    if (!fx.refreshLiveRaytraceScene && info.cudaDll && deviceSel.value !== "cpu") void runRender(true);
  });
}
