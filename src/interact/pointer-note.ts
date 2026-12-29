import { make } from "../ui/dom.ts";
/**
 * A sentence at the pointer: why a drag that was just let go did nothing. The readout at the bottom has it too, but the
 * eyes are here. It goes with the next press or key, or by itself after a while.
 */

/** Long enough to read two lines. */
const STAYS_MS = 6000;

export interface PointerNote {
  say(text: string, at: { x: number; y: number }): void;
  clear(): void;
}

/** `at` is in the parent's coordinates, as the number box's is. */
export function mountPointerNote(parent: HTMLElement): PointerNote {
  const element = make("p", { className: "pointer-note" });
  // The readout is a live region and says the same.
  element.setAttribute("aria-hidden", "true");
  element.hidden = true;
  parent.append(element);
  let timer = 0;

  function clear() {
    window.clearTimeout(timer);
    element.hidden = true;
    window.removeEventListener("pointerdown", clear, true);
    window.removeEventListener("keydown", clear, true);
  }

  return {
    say(text, at) {
      clear();
      if (!text) return;
      element.textContent = text;
      element.hidden = false;
      // Beside the pointer, and inside the view.
      const room = 8;
      const left = Math.max(room, Math.min(at.x + 14, parent.clientWidth - element.offsetWidth - room));
      const top = Math.max(room, Math.min(at.y + 14, parent.clientHeight - element.offsetHeight - room));
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      timer = window.setTimeout(clear, STAYS_MS);
      window.addEventListener("pointerdown", clear, true);
      window.addEventListener("keydown", clear, true);
    },
    clear,
  };
}
