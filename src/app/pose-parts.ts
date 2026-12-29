/**
 * Pose's list of parts: each assembly as a tree with a + or − before every parent, the free parts after it, and a field
 * that finds a part by name. The rules are in `src/pose-tree.ts`. The panel around it is drawn again after every edit;
 * this list stays in place through that, so it keeps its scroll, what is typed in the field, and the focus.
 */
import { Download, Ungroup, createElement } from "lucide";
import { plateColours } from "../part-colour.ts";
import { nextFound, partRows, partsAbove, type PartRow } from "../pose-tree.ts";
import { openDock } from "../ui/dock-reveal.ts";
import { liveAssemblies } from "./assemblies.ts";
import { fx } from "./fx.ts";
import { session, state } from "./state.ts";
import { make } from "../ui/dom.ts";

/** The parents that are folded, by object. A view of the list, not of the project: it is not saved. */
const folded = new Set<string>();
let words = "";
/** The selection the list last opened up for. A parent folded over the selected part stays folded until another is picked. */
let shownFor: string | null = null;
/** Set until the selected row has been scrolled to: a list that is not on screen yet does it when it is. */
let owed = false;
/** The project the folds belong to. */
let epoch = -1;
let select: (id: string) => void = () => {};

interface Parts {
  section: HTMLElement;
  deselect: HTMLButtonElement;
  field: HTMLInputElement;
  count: HTMLElement;
  tree: HTMLElement;
}
let parts: Parts | null = null;

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function button(parent: HTMLElement, text: string, action: string): HTMLButtonElement {
  const node = add(parent, "button", text, "btn");
  node.type = "button";
  node.dataset.poseAction = action;
  return node;
}

function build(): Parts {
  const section = make("div", { className: "pose-parts" });
  const head = add(section, "div", "", "pose-assembly");
  add(head, "h3", "Parts");
  const deselect = button(head, "Deselect", "deselect");
  deselect.dataset.poseDeselect = "";
  const box = add(add(section, "div", "", "find-row pose-find"), "div", "", "find-box");
  const field = add(box, "input");
  field.id = "poseFind";
  field.type = "search";
  field.placeholder = "Find a part";
  field.autocomplete = "off";
  field.spellcheck = false;
  field.setAttribute("aria-label", "Find a part");
  add(box, "kbd", "/").setAttribute("aria-hidden", "true");
  const count = add(section, "p", "", "pose-found");
  count.setAttribute("role", "status");
  const tree = add(section, "div", "", "pose-tree");
  field.addEventListener("input", () => look(field.value));
  field.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const step = event.key === "Enter" ? (event.shiftKey ? -1 : 1) : event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step && event.key !== "Escape") return;
    // Not the app's keys, nor Pose's own Escape, which puts the tool away.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { if (words) look(""); else field.blur(); return; }
    if (!words.trim()) return;
    const next = nextFound(found(), state.plate.selectedId, step as 1 | -1);
    if (next === state.plate.selectedId) scrollToSelected();
    else if (next) select(next);
  });
  tree.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-pose-fold]")?.dataset.poseFold;
    if (id === undefined) return;
    if (!folded.delete(id)) folded.add(id);
    drawTree();
  });
  // The dock can be shut, or the stage hidden, when a part is picked: its row is scrolled to once there is a list to scroll.
  new ResizeObserver(() => { if (owed) scrollToSelected(); }).observe(tree);
  return { section, deselect, field, count, tree };
}

/** The list for the panel, up to date. `onSelect` is what Enter in the field does with the part it found. */
export function posePartsList(onSelect: (id: string) => void): HTMLElement {
  select = onSelect;
  parts ??= build();
  if (epoch !== session.meshEpoch) {
    epoch = session.meshEpoch;
    folded.clear();
    words = "";
    shownFor = null;
  }
  const { deselect, field } = parts;
  const chosen = state.plate.selectedId !== null;
  deselect.disabled = !chosen;
  deselect.dataset.tip = chosen ? "Clear the current part selection." : "Nothing is selected.";
  const none = state.plate.objects.length === 0;
  field.disabled = none;
  // No tip while it can be typed in: it would lie over the list.
  if (none) field.dataset.tip = "There are no parts yet.";
  else delete field.dataset.tip;
  drawTree();
  return parts.section;
}

/** The next drawing opens the list down to the selected part, also when it was selected before. */
export function showSelectedPart(): void {
  shownFor = null;
}

/** The selected part's row on screen, whatever was folded over it: for a field that is put on its name. */
export function openToSelectedPart(): void {
  showSelectedPart();
  if (parts?.section.isConnected) drawTree();
}

/** `/` and Ctrl+F in Pose: at once, so what is typed next is in the field. */
function focusFind(): void {
  if (!parts?.section.isConnected || parts.field.disabled) return;
  if (!parts.field.getClientRects().length) openDock("left");
  parts.field.focus();
  parts.field.select();
}

fx.findPosePart = focusFind;

function look(next: string): void {
  words = next;
  // Back in the whole tree, the part that is selected is where the list should stand.
  if (!words.trim()) showSelectedPart();
  drawTree();
}

/** Every part, by assembly, then the free ones. */
function groups(): { id: string; name: string; members: { object: string; parent: string | null }[] }[] {
  const known = new Set(state.plate.objects.map((part) => part.id));
  const taken = new Set<string>();
  const out = liveAssemblies().map((assembly) => {
    for (const member of assembly.members) taken.add(member.object);
    return { id: assembly.id, name: assembly.name, members: assembly.members.map(({ object, parent }) => ({ object, parent })) };
  });
  const free = [...known].filter((id) => !taken.has(id));
  return free.length ? [...out, { id: "", name: "Free parts", members: free.map((object) => ({ object, parent: null })) }] : out;
}

function rowsOf(members: readonly { object: string; parent: string | null }[]): PartRow[] {
  const names = new Map(state.plate.objects.map((part) => [part.id, part.name]));
  return partRows(members, (id) => names.get(id), folded, words);
}

function found(): string[] {
  return groups().flatMap((group) => rowsOf(group.members)).filter((row) => row.hits.length).map((row) => row.id);
}

const ICON = { width: 15, height: 15, "aria-hidden": "true" };

/** The rows on screen, as they were written. */
let drawn = "";
let colours: ReadonlyMap<string, string> = new Map();

function drawTree(): void {
  if (!parts) return;
  const { field, count, tree } = parts;
  const all = groups();
  colours = plateColours(state.plate.objects, liveAssemblies());
  const picked = state.plate.selectedId;
  const home = picked === null ? undefined : all.find((group) => group.members.some((member) => member.object === picked));
  const above = home && picked !== null ? partsAbove(home.members, picked) : [];
  if (picked !== shownFor) {
    shownFor = picked;
    for (const id of above) folded.delete(id);
    // A part picked in the view that the words leave out: the list goes to it, not the other way round.
    if (home && picked !== null && words.trim() && !rowsOf(home.members).some((row) => row.id === picked)) words = "";
    owed = picked !== null;
  }
  if (field.value !== words) field.value = words;
  const focused = document.activeElement instanceof HTMLElement && tree.contains(document.activeElement) ? document.activeElement : null;
  const back = focused?.dataset.poseFold !== undefined ? `[data-pose-fold="${CSS.escape(focused.dataset.poseFold)}"]` : focused?.dataset.object ? `[data-object="${CSS.escape(focused.dataset.object)}"]` : null;
  const top = tree.scrollTop;
  const next = document.createDocumentFragment();
  const list = document.createElement("div");
  next.append(list);
  let hits = 0;
  for (const group of all) {
    const rows = rowsOf(group.members);
    hits += rows.filter((row) => row.hits.length).length;
    if (!rows.length && words.trim()) continue;
    if (group.id) heading(list, group.id, group.name, group.members.length);
    else add(list, "p", group.name, "pose-free");
    for (const row of rows) drawRow(list, row, picked, above);
  }
  // Rows that read the same stay: a press that began on one has to end on it to be a click.
  const rows = list.innerHTML;
  if (rows !== drawn) {
    drawn = rows;
    tree.replaceChildren(...list.childNodes);
    tree.scrollTop = top;
    if (back) tree.querySelector<HTMLElement>(back)?.focus({ preventScroll: true });
  }
  const total = state.plate.objects.length;
  count.hidden = !words.trim();
  const said = !words.trim() ? "" : hits ? `${hits} of ${total} ${total === 1 ? "part" : "parts"}. Enter goes to ${hits === 1 ? "it" : "the next"}.` : `No part is called “${words.trim()}”.`;
  if (count.textContent !== said) count.textContent = said;
  if (owed) scrollToSelected();
}

function heading(list: HTMLElement, id: string, name: string, size: number): void {
  const head = add(list, "div", "", "pose-assembly");
  head.dataset.poseAssembly = id;
  const title = add(head, "div", "", "pose-assembly-name");
  add(title, "strong", name);
  add(title, "span", `${size} parts`);
  const actions = add(head, "div", "", "pose-assembly-actions");
  const ungroup = button(actions, "", "ungroup");
  ungroup.append(createElement(Ungroup, ICON));
  ungroup.dataset.poseUngroup = id;
  ungroup.dataset.assembly = id;
  ungroup.setAttribute("aria-label", `Ungroup ${name}`);
  ungroup.dataset.tip = "Ungroup: every part keeps where it is.";
  const exp = button(actions, "", "pose-export");
  exp.append(createElement(Download, ICON));
  exp.dataset.assembly = id;
  exp.setAttribute("aria-label", `Export ${name}`);
  exp.dataset.tip = "Export the posed assembly (or the stopped animation frame) as STEP, glTF, 3MF, STL, OBJ, a pose sheet, or build steps to print.";
}

function drawRow(list: HTMLElement, row: PartRow, picked: string | null, above: readonly string[]): void {
  const line = add(list, "div", "", "pose-part");
  line.style.setProperty("--depth", String(row.depth));
  // While a name is looked for the tree is only as open as the found parts need, so there is nothing to fold.
  if (row.under && !words.trim()) {
    const fold = add(line, "button", "", "pose-fold");
    fold.type = "button";
    fold.dataset.poseFold = row.id;
    fold.setAttribute("aria-expanded", String(!row.folded));
    const what = `${row.under} ${row.under === 1 ? "part" : "parts"} on ${row.name}`;
    fold.setAttribute("aria-label", what);
    fold.dataset.tip = `${row.folded ? "Show" : "Hide"} the ${what}`;
  } else add(line, "span", "", "pose-fold");
  const entry = button(line, "", "select");
  entry.dataset.object = row.id;
  entry.dataset.tip = `${row.name} · Double-click to rename (F2)`;
  entry.setAttribute("aria-pressed", String(row.id === picked));
  add(entry, "i", "", "part-dot").style.setProperty("--part", colours.get(row.id) ?? "var(--context)");
  let at = 0;
  for (const [from, to] of row.hits) {
    entry.append(row.name.slice(at, from));
    add(entry, "mark", row.name.slice(from, to));
    at = to;
  }
  entry.append(row.name.slice(at));
  // Shown for the found part under it, so it steps back.
  if (words.trim() && !row.hits.length) line.dataset.onTheWay = "";
  // A folded parent with the selected part under it says so.
  if (row.folded && above.includes(row.id)) line.dataset.holdsSelected = "";
}

/** The selected row into the list's own window. The panel around it stays put: its fields may be in use. */
function scrollToSelected(): void {
  if (!parts) return;
  const { tree } = parts;
  const row = tree.querySelector<HTMLElement>('[data-object][aria-pressed="true"]')?.parentElement;
  if (!row || !tree.clientHeight) return;
  owed = false;
  const box = tree.getBoundingClientRect(), at = row.getBoundingClientRect();
  if (at.top >= box.top && at.bottom <= box.bottom) return;
  tree.scrollTop += (at.top + at.bottom - box.top - box.bottom) / 2;
}
