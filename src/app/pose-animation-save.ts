/** Off-screen Pose animation export, loaded only when Save is opened. */
import { applyPose, type Affine } from "../model-space.ts";
import { PosePlayback } from "../pose-playback.ts";
import type { PoseView } from "../pose-view.ts";
import { colourRgb } from "../part-colour.ts";
import type { AnimationFrame } from "../pose-anim.ts";
import { themeColors } from "../theme.ts";
import type { PoseAnimationState } from "./pose.ts";

interface SaveContext {
  current: PoseAnimationState;
  view: PoseView;
  shift: Affine;
  active(): PoseAnimationState | null;
  isPose(): boolean;
  sync(): void;
  render(): void;
}

export function showAnimationSave(context: SaveContext): void {
  const current = context.current;
  const view = context.view;
  const sceneShift = context.shift;
  current.clock.pause(performance.now());
  const dialog = document.createElement("dialog"); dialog.className = "pose-animation-save"; dialog.setAttribute("aria-label", "Save animation");
  const title = document.createElement("h2"); title.textContent = "Save animation"; dialog.append(title);
  const field = (label: string, control: HTMLElement) => { const wrap = document.createElement("label"); wrap.textContent = label; wrap.append(control); dialog.append(wrap); };
  const format = document.createElement("select"); format.setAttribute("aria-label", "Animation format");
  for (const [value, text] of [["gif", "GIF"], ["apng", "Animated PNG (lossless)"], ["png", "PNG frames"]]) { const option = document.createElement("option"); option.value = value!; option.textContent = text!; format.append(option); }
  field("Format", format);
  const size = document.createElement("input"); size.type = "number"; size.min = "320"; size.max = "1920"; size.step = "1"; size.value = "640"; size.setAttribute("aria-label", "Animation size"); field("Long edge (px)", size);
  const fps = document.createElement("input"); fps.type = "number"; fps.min = "4"; fps.max = "30"; fps.step = "1"; fps.value = String(current.result.fps); fps.setAttribute("aria-label", "Animation FPS"); field("Frames per second", fps);
  const camera = document.createElement("select"); camera.setAttribute("aria-label", "Animation camera");
  for (const [value, text] of [["view", "This view"], ["script", "Script camera"]]) { const option = document.createElement("option"); option.value = value!; option.textContent = text!; option.disabled = value === "script" && !current.camera; camera.append(option); }
  camera.value = current.camera ? "script" : "view"; field("Camera", camera);
  // The view follows the swatch, so Play shows what Save writes. Leaving without saving puts the colour back.
  const background = document.createElement("input"); background.type = "color"; background.setAttribute("aria-label", "Animation background");
  const startBackground = current.background, changing = startBackground === undefined && current.result.frames.some((frame) => frame.background);
  // What a frame is drawn on: the colour picked, else its own, else the stage's.
  const stage = themeColors().stage, shownBehind = (frame: AnimationFrame | undefined) => current.background ?? frame?.background ?? stage;
  background.value = shownBehind(current.result.frames[0]); field("Background", background);
  if (changing) {
    const note = document.createElement("p"); note.className = "pose-animation-note";
    note.textContent = "The animation changes its background as it plays. Pick a colour here to keep one all through."; dialog.append(note);
  }
  const showBackground = (color: string | undefined) => { current.background = color; if (context.active() === current && context.isPose()) context.sync(); };
  background.addEventListener("input", () => showBackground(background.value));
  let saved = false;
  const swatchesOn = document.createElement("input"); swatchesOn.type = "checkbox"; swatchesOn.setAttribute("aria-label", "Use member colours"); field("Use member colours", swatchesOn);
  const swatches = new Map<string, HTMLInputElement>();
  for (const part of current.parts) {
    const input = document.createElement("input"); input.type = "color"; input.value = current.result.frames[0]?.colors.get(part.object) ?? "#a0a0a0"; input.setAttribute("aria-label", `${part.name} colour`); swatches.set(part.object, input); field(part.name, input);
  }
  const status = document.createElement("p"); status.setAttribute("role", "status"); dialog.append(status);
  const actions = document.createElement("div"); actions.className = "pose-buttons"; dialog.append(actions);
  const save = document.createElement("button"); save.type = "button"; save.className = "btn"; save.textContent = "Save"; actions.append(save);
  const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "btn"; cancel.textContent = "Cancel"; actions.append(cancel);
  let cancelled = false;
  cancel.addEventListener("click", () => { cancelled = true; if (!save.disabled) dialog.close(); });
  dialog.addEventListener("cancel", (event) => { if (save.disabled) { event.preventDefault(); cancelled = true; } });
  dialog.addEventListener("close", () => { dialog.remove(); if (!saved) showBackground(startBackground); }, { once: true });
  save.addEventListener("click", () => {
    void (async () => {
      const px = Number(size.value), rate = Number(fps.value);
      if (!Number.isInteger(px) || px < 320 || px > 1920 || !Number.isInteger(rate) || rate < 4 || rate > 30) { status.textContent = "Choose a size from 320 to 1920 and an FPS from 4 to 30."; return; }
      if (context.active() !== current || !view || !sceneShift) { status.textContent = "The animation is no longer active."; return; }
      const kind = format.value;
      const controls = [save, background, format, size, fps, camera, swatchesOn, ...swatches.values()];
      for (const control of controls) control.disabled = true;
      cancelled = false;
      const oldResult = current.result, oldClock = current.clock, oldSwatches = current.swatches;
      let capture: ReturnType<PoseView["beginCapture"]> | null = null;
      try {
        const { endsWhereItStarts, sampleAnimation } = await import("../pose-anim.ts");
        // The script was checked for crossing parts when it ran. At its own frame rate the frames are the ones on
        // screen; at another rate only the poses are worked out again, and the warnings stay the script's.
        const again = rate === oldResult.fps ? oldResult : sampleAnimation({ ...current.spec, fps: rate }, current.original, (id) => current.poses.get(id), current.parts, { interference: false });
        const sampled = "issues" in again || again === oldResult ? again : { ...again, warnings: oldResult.warnings, interferenceChecked: oldResult.interferenceChecked };
        if ("issues" in sampled) throw new Error(sampled.issues.map((issue) => `${issue.line ? `line ${issue.line}: ` : ""}${issue.reason}`).join("; "));
        current.result = sampled; current.clock = new PosePlayback(sampled.frames.length, sampled.fps);
        current.swatches = swatchesOn.checked ? new Map([...swatches].map(([id, input]) => [id, input.value])) : undefined;
        const raw = current.camera as { direction?: unknown; up?: unknown } | undefined;
        const vector = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
        let preset: Parameters<PoseView["beginCapture"]>[1];
        if (camera.value === "script") {
          if (!sampled.bounds || !vector(raw?.direction) || (raw.up !== undefined && !vector(raw.up))) throw new Error("The animation camera is invalid.");
          preset = { bounds: { min: applyPose(sceneShift, sampled.bounds.min), max: applyPose(sceneShift, sampled.bounds.max) }, direction: raw.direction, ...(raw.up ? { up: raw.up as [number, number, number] } : {}) };
        }
        capture = view.beginCapture(px, preset);
        const pngFrames: { name: string; bytes: Uint8Array }[] = [];
        const chunks: Uint8Array[] = [];
        // Cap retained encoded bytes, independent of the number of raw captures.
        let bytes = 0;
        const retain = (data: Uint8Array) => {
          bytes += data.length;
          if (bytes > 256 * 1024 * 1024) throw new Error("This export exceeds 256 MiB. Lower its size, duration or FPS.");
          if (kind !== "png") chunks.push(data);
        };
        const frames = current.background === undefined ? sampled.frames : sampled.frames.map(({ background: _own, ...frame }) => frame);
        const count = kind !== "png" && endsWhereItStarts(frames) ? frames.length - 1 : frames.length;
        const gif = kind === "gif" ? await import("../animation-gif.ts") : null;
        const behind = frames.map((frame) => colourRgb(shownBehind(frame)));
        const encodeGif = gif?.gifFrames(px, px, behind[0]);
        if (gif) retain(gif.gifHead(px, px, behind[0]));
        const encodePng = kind === "apng" ? (await import("../animation-png.ts")).apngFrames(px, px, count, rate) : null;
        const checkActive = () => {
          if (cancelled || context.active() !== current || !context.isPose()) throw new Error("Animation export cancelled.");
        };
        let lastYield = performance.now();
        for (let i = 0; i < count; i++) {
          checkActive();
          current.clock.seek(i); context.sync();
          const frame = await capture.frame(kind === "png" ? "png" : "rgb");
          if (encodeGif) retain(encodeGif({ rgb: frame, background: behind[i]!, delayCs: Math.round((i + 1) * 100 / rate) - Math.round(i * 100 / rate) }));
          else if (encodePng) {
            for (const part of await encodePng(frame)) retain(part);
          } else {
            retain(frame);
            pngFrames.push({ name: `frame-${String(i + 1).padStart(3, "0")}.png`, bytes: frame });
          }
          status.textContent = `Rendering frame ${i + 1} / ${count} · ${(bytes / 1048576).toFixed(1)} MiB`;
          // GIF capture resolves synchronously. Let the browser paint progress and deliver Cancel.
          if (performance.now() - lastYield >= 32) {
            await new Promise(resolve => setTimeout(resolve, 0));
            lastYield = performance.now();
          }
        }
        const { saveBytes, saveBytesToFolder } = await import("./save-bytes.ts");
        checkActive();
        if (kind !== "png") {
          if (gif) retain(gif.GIF_END);
          const data = new Uint8Array(bytes);
          let offset = 0;
          for (const part of chunks) { data.set(part, offset); offset += part.length; }
          chunks.length = 0;
          const extension = gif ? "gif" : "png";
          await saveBytes(data, `animation.${extension}`, extension, gif ? "image/gif" : "image/apng");
        } else if ((await import("../platform.ts")).isDesktopShell()) {
          await saveBytesToFolder(pngFrames, "image/png");
        } else {
          const { zipSync } = await import("fflate");
          await saveBytes(zipSync(Object.fromEntries(pngFrames.map((frame) => [frame.name, frame.bytes])), { level: 0 }), "animation-frames.zip", "zip", "application/zip");
        }
        saved = true; dialog.close();
      } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
      finally {
        capture?.dispose(); current.result = oldResult; current.clock = oldClock; current.swatches = oldSwatches;
        if (context.active() === current && context.isPose()) { context.sync(); context.render(); }
        for (const control of controls) control.disabled = false;
        if (cancelled && dialog.open) dialog.close();
      }
    })();
  });
  document.body.append(dialog); dialog.showModal();
}
