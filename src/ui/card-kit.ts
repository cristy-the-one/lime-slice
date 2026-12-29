/** What Model's cards add to the shared DOM helpers: the table's choices by group, picked faces as chips, and a step's mark. */
import { Check, X } from "lucide";
import { el, icon, pressIn, pressedIn } from "./dom.ts";
import { html, joinHtml, raw, setHtml, type Html } from "./html.ts";
import { MODES, modeDefault, type ModeId, type ModeValue } from "./model-cards.ts";

/** What a group of the table is on; its default while none of its own options is pressed. */
export function choice<K extends ModeId>(id: K): ModeValue<K> {
  const on = pressedIn(id, MODES[id].attr);
  return (on !== undefined && on in MODES[id].options ? on : modeDefault(id)) as ModeValue<K>;
}

export function choose<K extends ModeId>(id: K, value: ModeValue<K> | "") {
  pressIn(id, MODES[id].attr, value);
}

/** Picked faces as chips, each a button that lets its face go. `at` is the load case they belong to, when there are several. */
export function faceChips(faces: readonly number[], which: string, at?: number): Html {
  return joinHtml(faces.map((face) => html`<li><button type="button" class="stress-chip" data-face="${face}" data-chip="${which}"${raw(at === undefined ? "" : ` data-case="${at}"`)} aria-label="Remove face ${face + 1}${at === undefined ? "" : ` from case ${at + 1}`}">Face ${face + 1}${icon(X)}</button></li>`));
}

/** A step's mark: its number, or a tick once it is done. */
export function stepMark(id: string, number: string, done: boolean) {
  const step = el<HTMLElement>(id);
  const mark = step?.querySelector<HTMLElement>("[data-step-mark]");
  if (!step || !mark || (mark.dataset.painted && step.hasAttribute("data-done") === done)) return;
  mark.dataset.painted = "1";
  step.toggleAttribute("data-done", done);
  setHtml(mark, done ? icon(Check) : html`${number}`);
  for (const [name, value] of [["role", "img"], ["aria-label", "Done"]] as const) if (done) mark.setAttribute(name, value); else mark.removeAttribute(name);
}
