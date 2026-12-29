/** Small DOM helpers every panel shares: read and set a control by its id, write a line or a list, build an element. No DOM is touched before a call. */
import type { IconNode } from "lucide";
import { html, joinHtml, raw, setHtml, type Html } from "./html.ts";

export const kebab = (name: string) => name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);

export const el = <T extends HTMLElement = HTMLInputElement>(id: string): T | null => document.querySelector<T>(`#${id}`);

/** A button shown pressed or not. */
export function press(button: Element | null | undefined, on: boolean) {
  button?.setAttribute("aria-pressed", String(on));
  button?.classList.toggle("on", on);
}

/** The `data-<attr>` of the pressed button in a group, or undefined with none (or no page). */
export function pressedIn(group: string, attr: string): string | undefined {
  return typeof document === "undefined" ? undefined : document.querySelector<HTMLElement>(`#${group} [aria-pressed="true"]`)?.dataset[attr];
}

export function pressIn(group: string, attr: string, value: string) {
  document.querySelectorAll<HTMLElement>(`#${group} [data-${kebab(attr)}]`).forEach((button) => press(button, button.dataset[attr] === value));
}

export const ticked = (id: string): boolean => (typeof document === "undefined" ? false : el(id)?.checked ?? false);
export function tick(id: string, on: boolean) {
  const box = el(id);
  if (box) box.checked = on;
}

/** A list's value; "" while it has none. */
export const picked = (id: string): string => el<HTMLSelectElement>(id)?.value ?? "";
/** Put a value into a field, a box of text or a list. */
export function put(id: string, value: string | number) {
  const control = el(id);
  if (control) control.value = String(value);
}

export function setText(id: string, text: string) {
  const node = el<HTMLElement>(id);
  if (node && node.textContent !== text) node.textContent = text;
}

export function hide(id: string, hidden: boolean) {
  const node = el<HTMLElement>(id);
  if (node) node.hidden = hidden;
}
export function disable(id: string, off: boolean) {
  const control = el(id);
  if (control) control.disabled = off;
}
/** A line that is on screen only while it says something. */
export function say(id: string, text: string) {
  setText(id, text);
  hide(id, text === "");
}

/** A tip on a control and on the row that carries it. */
export function setTip(id: string, tip: string) {
  const control = el<HTMLElement>(id);
  for (const node of [control, control?.closest<HTMLElement>("label")]) if (node) node.dataset.tip = tip;
}

/** A plain list, one line a row; `warn` marks the rows to worry about, and an empty list is off screen. */
export function rows(id: string, lines: readonly string[], warn?: (text: string, at: number) => boolean) {
  const list = el<HTMLElement>(id);
  if (!list) return;
  setHtml(list, joinHtml(lines.map((text, at) => (warn?.(text, at) ? html`<li class="is-warn">${text}</li>` : html`<li>${text}</li>`))));
  list.hidden = lines.length === 0;
}

/** A lucide icon as markup, as `createElement` draws it. */
export function icon(node: IconNode, size = 12): Html {
  const attributes = (values: Record<string, unknown>) => raw(Object.entries(values).map(([name, value]) => ` ${name}="${String(value)}"`).join(""));
  return html`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ico">${node.map(([tag, values]) => html`<${raw(tag)}${attributes(values)}></${raw(tag)}>`)}</svg>`;
}

type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], "role" | "children">> & { role?: string; [attribute: `${string}-${string}`]: string | number | boolean };

/** An element with its properties, its `role`, `aria-` and `data-` attributes, and what goes in it. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === "role" || name.includes("-")) node.setAttribute(name, String(value));
    else (node as unknown as Record<string, unknown>)[name] = value;
  }
  node.append(...children);
  return node;
}
