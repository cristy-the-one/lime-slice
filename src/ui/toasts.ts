import { X, createElement } from "lucide";
import { make } from "./dom.ts";

export type ToastTone = "info" | "warn" | "error";

export interface ToastAction {
  label: string;
  run: () => void;
}

const HOLD_MS = 6000;
let host: HTMLElement | null = null;
let seq = 0;

export function mountToasts() {
  if (document.querySelector("#toasts")) return;
  host = document.createElement("div");
  host.id = "toasts";
  host.className = "toasts";
  host.setAttribute("aria-live", "polite");
  host.setAttribute("aria-relevant", "additions");
  document.body.append(host);
}

/** Transient status. Blocking problems stay in the banner rail. `action` is a button such as Retry, or several. */
export function pushToast(message: string, tone: ToastTone = "info", action?: ToastAction | readonly ToastAction[]) {
  if (!host) mountToasts();
  const rail = host!;
  const toast = document.createElement("div");
  const id = ++seq;
  toast.className = `toast toast-${tone}`;
  toast.dataset.toast = String(id);
  toast.setAttribute("role", tone === "error" || tone === "warn" ? "alert" : "status");
  const text = make("span", { className: "toast-text", textContent: message });
  toast.append(text);
  for (const entry of action === undefined ? [] : "label" in action ? [action] : action) {
    const button = make("button", { type: "button", className: "toast-action", textContent: entry.label });
    button.addEventListener("click", () => {
      toast.remove();
      entry.run();
    });
    toast.append(button);
  }
  const close = make("button", { type: "button", className: "toast-close", "aria-label": "Dismiss" }, createElement(X, { width: 14, height: 14, "aria-hidden": "true", class: "ico" }));
  close.addEventListener("click", () => toast.remove());
  toast.append(close);
  rail.prepend(toast);
  while (rail.children.length > 4) rail.lastElementChild?.remove();
  let timer: number | undefined;
  let hovering = false;
  const pause = () => { window.clearTimeout(timer); timer = undefined; };
  const resume = () => {
    if (hovering || toast.contains(document.activeElement)) return;
    pause();
    timer = window.setTimeout(() => toast.remove(), HOLD_MS);
  };
  toast.addEventListener("mouseenter", () => { hovering = true; pause(); });
  toast.addEventListener("mouseleave", () => { hovering = false; resume(); });
  toast.addEventListener("focusin", pause);
  toast.addEventListener("focusout", () => queueMicrotask(resume));
  resume();
}
