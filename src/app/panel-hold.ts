/**
 * A field being typed in, while the panel around it is built again. Pose builds its panel anew whenever something changes,
 * also by itself: a late library read, an assistant's part arriving. The field, its text and the focus stay; everything
 * around it is the new panel's. The field itself must stay in the page: a browser takes a field's removal as the end of
 * the typing, so half a number would be applied and the rest of the keys would go to the page.
 */
export interface HeldField {
  field: HTMLInputElement;
  /** The panel's own child that holds it. */
  branch: HTMLElement;
}

/** The field with text the person typed and has not entered yet. */
let typed: HTMLInputElement | null = null;

/** Notes what is typed in `panel`, and when it is entered. */
export function watchTyping(panel: HTMLElement): void {
  panel.addEventListener("input", (event) => { typed = event.target instanceof HTMLInputElement ? event.target : null; }, true);
  panel.addEventListener("change", (event) => { if (event.target === typed) typed = null; }, true);
}

/** The number or text field in `panel` that has the focus, or null. */
export function heldField(panel: HTMLElement): HeldField | null {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement) || (field.type !== "number" && field.type !== "text") || !panel.contains(field)) return null;
  let branch: HTMLElement = field;
  while (branch.parentElement !== panel) branch = branch.parentElement!;
  return { field, branch };
}

/** What a field is for: its id and its data, which every rebuild gives it again. */
const purpose = (field: HTMLInputElement) => JSON.stringify([field.id, field.type, Object.entries(field.dataset).filter(([key]) => key !== "tip").sort()]);

/** From `node` up to the child of `panel` it is in, that child first. */
function branchOf(node: HTMLElement, panel: HTMLElement): HTMLElement[] {
  const out = [node];
  while (out[0]!.parentElement !== panel) out.unshift(out[0]!.parentElement!);
  return out;
}

/**
 * After `panel` was filled again around `held`: the new panel, with the held field in the place of its new twin. A field
 * nobody typed in shows the twin's value. A panel with no such field any more lets it go.
 */
export function putBack(panel: HTMLElement, held: HeldField): void {
  const { field, branch } = held, key = purpose(field);
  const twin = [...panel.querySelectorAll("input")].find((node) => node !== field && purpose(node) === key);
  const was = branchOf(field, panel), now = twin ? branchOf(twin, panel) : [];
  if (!twin || was.length !== now.length || was.some((node, i) => node.tagName !== now[i]!.tagName)) {
    branch.remove();
    return;
  }
  if (typed !== field && field.value !== twin.value) field.value = twin.value;
  // Everything moves round the field's own branch, which stays where it is: moving it would take the focus.
  const fresh = now[0]!;
  while (branch.nextSibling && branch.nextSibling !== fresh) branch.before(branch.nextSibling);
  for (const [i, node] of was.entries()) {
    const like = now[i]!;
    for (const { name } of [...node.attributes]) if (!like.hasAttribute(name)) node.removeAttribute(name);
    for (const { name, value } of [...like.attributes]) if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    const inner = was[i + 1], twinInner = now[i + 1];
    if (!inner || !twinInner) continue;
    for (const child of [...node.childNodes]) if (child !== inner) child.remove();
    while (like.firstChild && like.firstChild !== twinInner) inner.before(like.firstChild);
    while (like.lastChild && like.lastChild !== twinInner) inner.after(like.lastChild);
  }
  fresh.remove();
}
