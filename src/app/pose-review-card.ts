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
  /** A second list under the first, below its own title. */
  more?: { title: string; rows: readonly ReviewRow[] };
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
  const lists = document.createElement("div");
  lists.className = "pose-collision-list";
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
    const line = document.createElement("div");
    line.className = "pose-review-line";
    line.append(node, row.aside);
    list.append(line);
  };
  const more = about.more?.rows.length ? about.more : undefined;
  if (about.rows.length || !more) {
    const list = listOf(about.list, more ? document.createElement("div") : lists);
    for (const row of about.rows) add(list, row);
  }
  if (more) {
    const title = document.createElement("h4");
    title.textContent = more.title;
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
