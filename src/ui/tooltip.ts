import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import { make } from "./dom.ts";

import { COMMANDS, commandForElement, shortcutOf, shortcutShadowed, targetSelector, tipWithShortcut, type CommandSpec } from "./commands";

const SHOW_MS = 250;

function commandById(id: string | undefined): CommandSpec | undefined {
  if (!id) return undefined;
  return COMMANDS.find((command) => command.id === id);
}

/** A summary whose menu or popover is open: the tip would sit on top of what it opened. */
function opensMenu(el: HTMLElement): boolean {
  return el.tagName === "SUMMARY" && (el.parentElement as HTMLDetailsElement | null)?.open === true;
}

/** Small tooltip for elements with `data-tip` and for the buttons of keyed commands, which show their first key. */
export function mountTooltips(root: ParentNode = document) {
  // Never a canvas: Model's publishes its sketch's state in attributes some buttons are found by (`data-sketch-look`).
  const hostSelector = `[data-tip], :is(${targetSelector()}):not(canvas)`;
  const tip = make("div", { className: "lime-tip", role: "tooltip" });
  document.body.append(tip);

  let host: HTMLElement | null = null;
  let timer = 0;

  // A panel that is drawn again puts a new button in the old one's place, and no event says so: the tip goes with its button.
  const gone = new MutationObserver(() => { if (host && !host.isConnected) hide(); });
  const hide = () => {
    window.clearTimeout(timer);
    gone.disconnect();
    host = null;
    tip.dataset.open = "false";
  };

  const place = (el: HTMLElement) => {
    if (opensMenu(el)) {
      hide();
      return;
    }
    // --- P3 context bar --- a selection button names its command, since it is not the toolbar button.
    const command = commandForElement(el) ?? commandById(el.dataset.command);
    const owned = command ? shortcutOf(command) ?? "" : "";
    const shortcut = owned && !shortcutShadowed(owned) ? owned : "";
    // A stored sentence may already end with the chord. The open tip shows that chord once, as a key cap.
    // A greyed button's tip is its purpose, then the reason on a line of its own.
    const lines = (el.dataset.tip ?? command?.label ?? "")
      .split("\n")
      .map((line) => {
        const text = tipWithShortcut(line, undefined);
        return shortcut && text.endsWith(` (${shortcut})`) ? text.slice(0, -(` (${shortcut})`.length)).trim() : text;
      })
      .filter((line) => line !== "");
    if (lines.length === 0 && !shortcut) {
      hide();
      return;
    }
    tip.replaceChildren();
    if (lines.length === 1) tip.append(document.createTextNode(lines[0]!));
    else if (lines.length > 1) {
      const body = make("span", { className: "lime-tip-lines" });
      for (const line of lines) {
        const row = make("span", { textContent: line });
        body.append(row);
      }
      tip.append(body);
    }
    if (shortcut) {
      const kbd = make("kbd", { textContent: shortcut });
      tip.append(kbd);
    }
    tip.dataset.open = "true";
    gone.observe(document.body, { childList: true, subtree: true });
    const inRail = el.closest("#toolRail") != null;
    // A History row's tip sits beside it, off the rows below.
    const inHistory = el.closest("#modelHistoryTree") != null;
    void computePosition(el, tip, {
      strategy: "fixed",
      placement: inRail || inHistory ? "right" : "bottom",
      middleware: [
        offset(8),
        flip({ padding: 8, fallbackPlacements: inRail ? ["top", "bottom"] : undefined }),
        shift({ padding: 8 }),
      ],
    }).then(({ x, y }) => {
      if (host !== el) return;
      let left = x;
      const panel = document.querySelector<HTMLElement>("#modelPanel");
      // A rail tip sits to the right of its button. The tool card grew with the fillet profile,
      // so that spot covers the card. Move the tip just past the card; it stays right of the rail.
      if (inRail && panel && !panel.hidden) {
        const card = panel.getBoundingClientRect();
        const width = tip.offsetWidth;
        const height = tip.offsetHeight;
        const hitsCard = left < card.right && left + width > card.left && y < card.bottom && y + height > card.top;
        if (hitsCard) left = Math.min(card.right + 8, window.innerWidth - width - 8);
      }
      tip.style.left = `${left}px`;
      tip.style.top = `${y}px`;
    });
  };

  const schedule = (el: HTMLElement, delay: number) => {
    window.clearTimeout(timer);
    host = el;
    timer = window.setTimeout(() => place(el), delay);
  };

  root.addEventListener("mouseover", (ev) => {
    const el = (ev.target as Element | null)?.closest<HTMLElement>(hostSelector);
    if (!el || el === host) return;
    schedule(el, SHOW_MS);
  });
  root.addEventListener("mouseout", (ev) => {
    if (!host) return;
    const mouse = ev as MouseEvent;
    const next = (mouse.relatedTarget as Element | null)?.closest?.(hostSelector);
    if (next === host) return;
    const from = (mouse.target as Element | null)?.closest?.(hostSelector);
    if (from === host) hide();
  });
  // A pointer press is the answer to the tip, and the focus it gives is not a keyboard visit.
  root.addEventListener("pointerdown", hide, true);
  root.addEventListener("click", hide, true);
  root.addEventListener("toggle", hide, true);
  root.addEventListener("focusin", (ev) => {
    const el = (ev.target as Element | null)?.closest<HTMLElement>(hostSelector);
    if (el?.matches(":focus-visible")) schedule(el, 0);
  });
  root.addEventListener("focusout", (ev) => {
    const el = (ev.target as Element | null)?.closest<HTMLElement>(hostSelector);
    if (el && el === host) hide();
  });
  window.addEventListener("scroll", hide, true);
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") hide();
  });
}
