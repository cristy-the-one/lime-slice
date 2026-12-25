import type { PosePlayback } from "../pose-playback.ts";
import "./pose-transport.css";

/** Keep the same controls through seeks and panel refreshes so focus and pointer capture survive. */
export function transport(clock: PosePlayback, motion: boolean, toggle: () => void, seek: (index: number) => void, stop: () => void, caption?: { bar: HTMLElement; update(frame: number): void }) {
  const bar = document.createElement("div");
  bar.className = "stage-chip pose-transport";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Playback");
  bar.innerHTML = `
    <button type="button" class="transport-play" aria-keyshortcuts="Space"><span></span></button>
    <button type="button" data-pose-action="animation-stop" aria-label="Stop" data-tip="Stop and restore pose (Esc)"><svg viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor"/></svg></button>
    <input type="range" min="0" step="1" data-pose-animation-frame aria-label="Animation frame">
    <span data-pose-animation-count></span>
    <select aria-label="Playback speed" data-tip="Playback speed">
      <option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="4">4×</option>
    </select>
    <button type="button" data-pose-action="animation-loop" aria-label="Loop" data-tip="Loop playback">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10V8a3 3 0 0 1 3-3h10m-3-3 3 3-3 3m4 2v2a3 3 0 0 1-3 3H4m3 3-3-3 3-3"/></svg><span>Loop</span>
    </button>`;
  const [play, end, repeat] = bar.querySelectorAll("button");
  const slider = bar.querySelector("input")!;
  const label = bar.querySelector<HTMLElement>("[data-pose-animation-count]")!;
  const speed = bar.querySelector("select")!;
  play.dataset.poseAction = motion ? "motion-play" : "animation-play";
  play.onclick = toggle;
  end.onclick = stop;
  slider.max = String(clock.frameCount - 1);
  slider.oninput = () => seek(slider.valueAsNumber);
  speed.value = String(clock.rate);
  speed.onchange = () => clock.configure(performance.now(), clock.loop, Number(speed.value));
  repeat.setAttribute("aria-pressed", String(clock.loop));
  repeat.onclick = () => {
    clock.configure(performance.now(), !clock.loop, clock.rate);
    repeat.setAttribute("aria-pressed", String(clock.loop));
  };
  if (caption) {
    bar.classList.add("with-steps");
    bar.prepend(caption.bar);
  }
  document.getElementById("poseBody")!.append(bar);
  function update(frame: number) {
    const action = clock.playing ? "Pause" : "Play";
    if (play.textContent !== action) {
      play.firstElementChild!.textContent = action;
      play.setAttribute("aria-label", action);
      play.dataset.playing = String(clock.playing);
      play.dataset.tip = action + " (Space)";
    }
    const value = `Frame ${frame + 1} / ${clock.frameCount}`;
    slider.value = String(frame);
    slider.setAttribute("aria-valuetext", value);
    label.textContent = value;
    caption?.update(frame);
  }
  return { clock, update, remove: () => bar.remove() };
}
