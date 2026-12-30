/**
 * Who a key belongs to. A click leaves the focus on what was clicked, and a key pressed next is still meant for the work,
 * not for that control: after New solid was clicked, Enter creates the solid and does not press New solid again. A control
 * reached with the keyboard keeps its keys. `:focus-visible` cannot tell the two apart here: the key that is pressed
 * already turns it on. So the last click is remembered, until the focus goes elsewhere.
 */
const CONTROL = "button, a[href], summary, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=tab]";

const controlOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>(CONTROL) : null);
let clicked: HTMLElement | null = null;

/** Starts remembering what was clicked. */
export function mountKeyFocus(): void {
  window.addEventListener("pointerdown", (ev) => { clicked = controlOf(ev.target); }, true);
  window.addEventListener("focusin", (ev) => { if (controlOf(ev.target) !== clicked) clicked = null; }, true);
}

/** The button, link or menu item that Enter presses: the one in focus, unless a click put the focus there. */
export function controlInUse(target: EventTarget | null): HTMLElement | null {
  const control = controlOf(target);
  return control === clicked ? null : control;
}

const MOVES = /^(Arrow|Home$|End$|Page)/;

/** Whether a field takes this key for itself. One that takes no text, a tick box or a slider, keeps only the keys that move it. */
export function fieldTakes(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "SELECT" || target.tagName === "TEXTAREA") return true;
  if (!(target instanceof HTMLInputElement)) return false;
  switch (target.type) {
    case "checkbox": return key === " ";
    case "radio":
    case "range": return key === " " || MOVES.test(key);
    case "color":
    case "file":
    case "button": return key === " " || key === "Enter";
    default: return true;
  }
}
