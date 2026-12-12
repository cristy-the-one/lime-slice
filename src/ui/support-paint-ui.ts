/**
 * The Preview support brush edits marks on the selected object.
 * It hits the placed mesh even before the first slice.
 */
import { createElement, Paintbrush } from "lucide";
import type { SliceView3d } from "../view3d";
import type { BrushHooks } from "../prepare-view";
import { BRUSH_R_DEFAULT_MM, BRUSH_R_MAX_MM, BRUSH_R_MIN_MM, paintCounts, tallyText, type PaintDisk, type PaintKind, type SupportBrush, type PaintTally } from "../support-paint";
import { haptic } from "./haptics";
import { pushToast } from "./toasts";
import "./support-paint.css";
import { html, setHtml } from "./html";

export interface SupportPaintHooks {
  /** The selected object's paint count, whether its supports print, and the shown result's tally. */
  view(): { disks: readonly PaintDisk[]; supportsOn: boolean; tally: PaintTally | null; hasMesh: boolean };
  /** One drag of the brush. */
  stroke(kind: SupportBrush, radius: number): BrushHooks;
  clear(): void;
  /** Show 3D Preview. */
  reveal(): void;
  /** Turn the other brush off before this one turns on. */
  yieldBrush?(): void;
}

const KIND_LABEL: Record<PaintKind, string> = { enforce: "Enforce", block: "Block" };

export function mountSupportPaint(preview: SliceView3d, hooks: SupportPaintHooks) {
  const rail = document.querySelector<HTMLElement>("#toolRail");
  const tool = document.createElement("button");
  tool.type = "button";
  tool.className = "tool";
  tool.dataset.tool = "paint";
  tool.dataset.cap = "Paint";
  tool.dataset.tip = "Paint supports in 3D Preview. Enforce or block contacts, or erase local marks. Drag empty space to orbit.";
  tool.setAttribute("aria-label", "Paint supports");
  tool.setAttribute("aria-pressed", "false");
  tool.append(createElement(Paintbrush, { width: 16, height: 16, "aria-hidden": "true", class: "ico" }));
  rail?.querySelector("#railContactPaint")?.append(tool);

  const bar = document.createElement("div");
  bar.className = "paint-bar";
  bar.id = "paintBar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Paint supports");
  bar.hidden = true;
  setHtml(bar, html`
    <div class="pb-kind" role="group" aria-label="Brush">
      <button type="button" data-kind="enforce"><span class="pb-swatch" aria-hidden="true"></span>${KIND_LABEL.enforce}</button><button type="button" data-kind="block"><span class="pb-swatch" aria-hidden="true"></span>${KIND_LABEL.block}</button>
      <button type="button" data-kind="erase" title="Remove nearby Enforce and Block marks">Erase</button>
    </div>
    <label class="pb-radius">
      <span class="scrub-label" data-scrub="field">Radius</span>
      <input id="brushRadius" data-brush-radius type="number" min="${BRUSH_R_MIN_MM}" max="${BRUSH_R_MAX_MM}" step="0.5" value="${BRUSH_R_DEFAULT_MM}" aria-label="Brush radius" />
    </label>
    <button type="button" class="btn" id="paintClear" title="Remove all support paint from this part">Clear all</button>
    <button type="button" class="btn" id="paintDone">Done</button>
    <span class="pb-status" id="paintStatus" role="status"></span>`);
  document.querySelector("#previewBody")?.append(bar);

  const radiusInput = bar.querySelector<HTMLInputElement>("#brushRadius")!;
  const status = bar.querySelector<HTMLElement>("#paintStatus")!;
  const clear = bar.querySelector<HTMLButtonElement>("#paintClear")!;
  let on = false;
  let kind: SupportBrush = "block";

  const radius = () => {
    const n = Number(radiusInput.value);
    if (!Number.isFinite(n)) return BRUSH_R_DEFAULT_MM;
    return Math.min(BRUSH_R_MAX_MM, Math.max(BRUSH_R_MIN_MM, n));
  };

  function sync() {
    const view = hooks.view();
    tool.setAttribute("aria-pressed", on ? "true" : "false");
    tool.dataset.tipIdle ??= tool.dataset.tip ?? "";
    const blocked = !view.hasMesh;
    tool.classList.toggle("is-disabled", blocked);
    tool.setAttribute("aria-disabled", blocked ? "true" : "false");
    tool.dataset.tip = blocked ? "Load a mesh to paint supports." : tool.dataset.tipIdle;
    if (blocked) tool.title = "Load a mesh to paint supports.";
    else tool.removeAttribute("title");
    bar.hidden = !on;
    document.documentElement.dataset.supportPaint = on ? "1" : "";
    for (const button of bar.querySelectorAll<HTMLButtonElement>("[data-kind]")) {
      button.setAttribute("aria-pressed", button.dataset.kind === kind ? "true" : "false");
    }
    const counts = paintCounts(view.disks);
    clear.disabled = view.disks.length === 0;
    bar.dataset.enforce = String(counts.enforce);
    bar.dataset.block = String(counts.block);
    status.dataset.warn = "";
    const line = view.tally ? tallyText(view.tally) : null;
    if (kind === "erase") {
      status.textContent = "Drag over mark centres to erase. Clear all resets this part.";
    } else if (!view.supportsOn) {
      status.textContent = "Supports are off. Enforce paint turns on Painted only.";
      status.dataset.warn = "1";
    } else if (line?.warn) {
      status.textContent = line.text;
      status.dataset.warn = "1";
    } else {
      status.textContent = view.disks.length > 0 ? `${counts.enforce} enforce, ${counts.block} block.` : "";
    }
    if (on) preview.setBrush({ kind, radius: radius() });
  }

  function setOn(next: boolean) {
    if (next && !hooks.view().hasMesh) {
      pushToast("Load a mesh to paint supports.", "info");
      return;
    }
    if (next) hooks.yieldBrush?.();
    on = next;
    if (on) hooks.reveal();
    else preview.setBrush(null);
    sync();
  }

  let current: BrushHooks | null = null;
  // A stroke's hooks are taken at its first dab, so a kind or radius change mid-drag waits for the next one.
  preview.onBrush({
    start: () => {
      current = hooks.stroke(kind, radius());
      current.start();
      haptic("tap");
    },
    hit: (point, normal) => current?.hit(point, normal),
    end: () => {
      current?.end();
      current = null;
      sync();
    },
    cancel: () => {
      current?.cancel();
      current = null;
      sync();
    },
  });

  tool.addEventListener("click", () => setOn(!on));
  bar.addEventListener("click", (ev) => {
    const button = (ev.target as Element).closest<HTMLButtonElement>("[data-kind]");
    if (button?.dataset.kind === "enforce" || button?.dataset.kind === "block" || button?.dataset.kind === "erase") {
      kind = button.dataset.kind;
      sync();
    }
  });
  radiusInput.addEventListener("input", sync);
  clear.addEventListener("click", () => {
    hooks.clear();
    sync();
  });
  bar.querySelector("#paintDone")?.addEventListener("click", () => setOn(false));

  window.addEventListener("keydown", (ev) => {
    if (document.documentElement.dataset.overlay) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.repeat) return;
    const target = ev.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || target?.isContentEditable) return;
    if (!document.querySelector("#help")?.hasAttribute("hidden")) return;
    if (on && ev.key === "Escape") {
      setOn(false);
      ev.preventDefault();
    }
  });

  sync();
  return {
    /** Repaint the bar from the app: a new mesh, a landed slice, an undo. */
    refresh: sync,
    /** Leave the brush when the stage leaves Preview. */
    stop() {
      if (on) setOn(false);
    },
  };
}
