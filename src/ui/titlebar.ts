import { createElement, Minus, Settings, Square, X, type IconNode } from "lucide";
import { paintProjectTitle } from "../app/project-title";
import { isDesktopShell, isTauri } from "../platform";
import "./topbar.css";
import { prefs } from "../prefs.ts";
import { make } from "./dom.ts";

const CHROME_KEY = "lime-slice-chrome";

function svgIcon(node: IconNode, size = 16) {
  return createElement(node, {
    width: size,
    height: size,
    "aria-hidden": "true",
    class: "ico",
  });
}

/** Custom titlebar controls, centered workspace tabs, and the theme gear. Browser stays on the native frame. */
export function mountTitlebar() {
  const top = document.querySelector<HTMLElement>(".top");
  if (!top || top.dataset.ready === "1") return;
  top.dataset.ready = "1";
  paintProjectTitle();
  top.classList.add("titlebar");
  top.setAttribute("data-tauri-drag-region", "");
  document.documentElement.dataset.chrome = "native";

  const action = top.querySelector(".action-row");

  const gear = make("details", { id: "gear", className: "menu gear-menu" });
  const summary = make("summary", { className: "btn", "aria-label": "Theme and connection", "data-tip": "Theme and connection" }, svgIcon(Settings));
  const panel = make("div", { className: "gear-panel" });
  const items = document.querySelector(".gear-items");
  if (items) panel.append(...items.children);
  items?.remove();
  const native = make("label", { className: "check tauri-only" });
  native.innerHTML = `<input id="nativeFrame" type="checkbox" /> System title bar`;
  panel.append(native);
  gear.append(summary, panel);
  action?.after(gear);

  const wins = make("div", { className: "win-controls" }, winButton("winMin", "Minimize", Minus), winButton("winMax", "Maximize", Square), winButton("winClose", "Close", X, "win-close"));
  top.append(wins);

  void bindWindow(gear);
}

function winButton(id: string, label: string, icon: IconNode, extra = "") {
  return make("button", { id, type: "button", className: `btn ${extra}`.trim(), "aria-label": label }, svgIcon(icon, 14));
}

async function bindWindow(gear: HTMLDetailsElement) {
  if (!isTauri()) return;
  document.documentElement.dataset.tauri = "1";
  if (!isDesktopShell()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  const stored = prefs.get(CHROME_KEY);
  if (stored === "native" || stored === "custom") {
    await win.setDecorations(stored === "native");
  }
  const decorated = await win.isDecorated();
  applyChrome(decorated);
  const box = document.querySelector<HTMLInputElement>("#nativeFrame");
  if (box) {
    box.checked = decorated;
    box.addEventListener("change", () => {
      const native = box.checked;
      prefs.set(CHROME_KEY, native ? "native" : "custom");
      applyChrome(native);
      void win.setDecorations(native);
      gear.open = false;
    });
  }
  document.querySelector("#winMin")?.addEventListener("click", () => void win.minimize());
  document.querySelector("#winMax")?.addEventListener("click", () => void win.toggleMaximize());
  document.querySelector("#winClose")?.addEventListener("click", () => void win.close());
}

function applyChrome(decorated: boolean) {
  document.documentElement.dataset.chrome = decorated ? "native" : "custom";
}
