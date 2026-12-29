import { Check, TriangleAlert, X, type IconNode } from "lucide";
import { icon, make } from "../ui/dom.ts";
import { html, setHtml } from "../ui/html.ts";
/** The card over the Pose view that lists what a check found; a row outlines its parts. One is open at a time. */

export interface ReviewRow {
  text: string;
  /** The parts the row outlines. */
  parts: readonly string[];
  /** The row's own marks. */
  data?: Record<string, string>;
  /** A control at the row's end. */
  aside?: HTMLElement;
}

/** What a check last found: how it stands, and a word or a number for it. */
export interface Found {
  mark: "ok" | "warn" | "bad" | "busy";
  word: string;
}
const MARKS: Record<Exclude<Found["mark"], "busy">, IconNode> = { ok: Check, warn: TriangleAlert, bad: X };

/**
 * A check's row in the panel. Its name stays; beside it a mark and a word say what was found. The whole sentence is the
 * word's tip and what a screen reader says. Only a check that failed takes a line of its own, to say why.
 */
export function checkRow(panel: HTMLElement, name: string, says: string, found: Found | null, className: string, ...controls: HTMLElement[]): HTMLElement {
  const row = make("div", { className: `pose-check ${className}`, role: "group", "aria-label": name }, make("span", { className: "pose-check-name", textContent: name, "aria-hidden": "true" }));
  if (found) {
    const word = make("span", { className: `pose-check-found is-${found.mark}`, "aria-hidden": "true", "data-tip": says });
    setHtml(word, html`${found.mark === "busy" ? "" : icon(MARKS[found.mark])}<b>${found.word}</b>`);
    row.append(word);
  }
  row.append(make("span", { className: "sr-only", role: "status", textContent: says }), ...controls);
  panel.append(row);
  if (found?.mark === "bad") panel.append(make("p", { className: "pose-check-why warn-text", textContent: says, "aria-hidden": "true" }));
  return row;
}

export function reviewButton(label: string): HTMLButtonElement {
  return make("button", { type: "button", className: "btn", textContent: label });
}

let shown: { card: HTMLElement; close(): void } | null = null;

/** Opens the card in place of any other and gives its first button the focus. `closed` runs however it goes. */
export function reviewCard(about: {
  label: string;
  title: string;
  hint: string;
  /** Names the list of rows. */
  list: string;
  rows: readonly ReviewRow[];
  /** A second list under the first, below its own title. */
  more?: { title: string; rows: readonly ReviewRow[] };
  /** Buttons before Close. */
  actions?: readonly HTMLElement[];
  outline(parts: readonly string[] | null): void;
  /** `restoreFocus`: Close was pressed. */
  closed(restoreFocus: boolean): void;
}): { card: HTMLElement; hint: HTMLElement; close(restoreFocus?: boolean): void } {
  shown?.close();
  const card = make("section", { className: "pose-collision-review", role: "dialog", "aria-label": about.label });
  const head = document.createElement("header");
  const title = make("strong", { textContent: about.title });
  const dismiss = reviewButton("Close");
  head.append(title, ...(about.actions ?? []), dismiss);
  const hint = make("p", { textContent: about.hint });
  const lists = make("div", { className: "pose-collision-list" });
  /** A list of its own: the scrolling box itself when it holds no other. */
  const listOf = (label: string, list: HTMLElement): HTMLElement => {
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", label);
    if (list !== lists) lists.append(list);
    return list;
  };
  let active: HTMLButtonElement | undefined;
  const add = (list: HTMLElement, row: ReviewRow) => {
    const node = reviewButton(row.text);
    Object.assign(node.dataset, row.data);
    node.setAttribute("aria-pressed", "false");
    node.onclick = () => {
      active?.setAttribute("aria-pressed", "false");
      active = active === node ? undefined : node;
      active?.setAttribute("aria-pressed", "true");
      about.outline(active ? row.parts : null);
    };
    if (!row.aside) {
      list.append(node);
      return;
    }
    const line = make("div", { className: "pose-review-line" }, node, row.aside);
    list.append(line);
  };
  const more = about.more?.rows.length ? about.more : undefined;
  if (about.rows.length || !more) {
    const list = listOf(about.list, more ? document.createElement("div") : lists);
    for (const row of about.rows) add(list, row);
  }
  if (more) {
    const title = make("h4", { textContent: more.title });
    lists.append(title);
    const list = listOf(more.title, document.createElement("div"));
    for (const row of more.rows) add(list, row);
  }
  card.append(head, hint, lists);
  const close = (restoreFocus = false) => {
    if (shown?.card !== card) return;
    shown = null;
    card.remove();
    about.outline(null);
    about.closed(restoreFocus);
  };
  dismiss.onclick = () => close(true);
  shown = { card, close: () => close() };
  document.getElementById("poseBody")!.append(card);
  dismiss.focus({ preventScroll: true });
  return { card, hint, close };
}
