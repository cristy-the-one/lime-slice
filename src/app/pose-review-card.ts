/** The card over the Pose view that lists what a check found; a row outlines its parts. One is open at a time. */

export interface ReviewRow {
  text: string;
  /** The parts the row outlines. */
  parts: readonly string[];
  /** The row's own marks. */
  data?: Record<string, string>;
}

export function reviewButton(label: string): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "btn";
  node.textContent = label;
  return node;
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
  /** Buttons before Close. */
  actions?: readonly HTMLElement[];
  outline(parts: readonly string[] | null): void;
  /** `restoreFocus`: Close was pressed. */
  closed(restoreFocus: boolean): void;
}): { card: HTMLElement; hint: HTMLElement; close(restoreFocus?: boolean): void } {
  shown?.close();
  const card = document.createElement("section");
  card.className = "pose-collision-review";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", about.label);
  const head = document.createElement("header");
  const title = document.createElement("strong");
  title.textContent = about.title;
  const dismiss = reviewButton("Close");
  head.append(title, ...(about.actions ?? []), dismiss);
  const hint = document.createElement("p");
  hint.textContent = about.hint;
  const list = document.createElement("div");
  list.className = "pose-collision-list";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", about.list);
  let active: HTMLButtonElement | undefined;
  for (const row of about.rows) {
    const node = reviewButton(row.text);
    Object.assign(node.dataset, row.data);
    node.setAttribute("aria-pressed", "false");
    node.onclick = () => {
      active?.setAttribute("aria-pressed", "false");
      active = active === node ? undefined : node;
      active?.setAttribute("aria-pressed", "true");
      about.outline(active ? row.parts : null);
    };
    list.append(node);
  }
  card.append(head, hint, list);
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
