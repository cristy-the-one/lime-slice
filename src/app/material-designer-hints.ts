/**
 * The designer's hints: hover a plug and see what fits there, as balls of the material with it, one click away; hover a
 * node's name for what it does. Loose ends carry a mark. The Effects card lays whole patterns over what is there. What to
 * suggest is in src/material-hints.ts; this only shows it. Hints can be switched off, and stay off.
 */
import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { Look } from "../looks.ts";
import { EFFECTS, gapsOf, hintFor, type Board, type Hint, type Offer } from "../material-hints.ts";
import { compileMaterial, type Graph } from "../material-nodes.ts";
import { prefs } from "../prefs.ts";
import { make } from "../ui/dom.ts";
import { swatch } from "./part-material-menu.ts";

const PREF = "lime-slice-material-hints";
const WAIT = 220;

export interface Stage {
  root: HTMLElement;
  layer: HTMLElement;
  board: HTMLElement;
  /** The board as it is settled, without an offer that is only tried on. */
  now(): Board;
  look(graph: Graph): Look;
  /** The part's own colour. */
  colour: string;
  /** Shows an offer without taking it; null takes it off again. */
  wear(offer: Offer | null): void;
  take(offer: Offer, from: "hint" | "effect"): void;
  /** A wire is in hand, or something is dragged. */
  busy(): boolean;
}

export interface Hints {
  effects: HTMLButtonElement;
  toggle: HTMLButtonElement;
  /** Opens a plug's hint: at the plug, or where a wire was let go. */
  open(id: string, plug: string, at?: { x: number; y: number }): void;
  close(): void;
  /** Marks the loose ends, after the board was drawn. */
  mark(graph: Graph): void;
  /** The balls of the open Effects card again, after the material changed. */
  refresh(): void;
  /** Whether it took the key. */
  key(ev: KeyboardEvent): boolean;
  on(): boolean;
  /** How much of the board's left the Effects card covers, px. */
  covered(): number;
}

export function mountHints(stage: Stage): Hints {
  let on = prefs.getBool(PREF), shown: { id: string; plug: string } | null = null, timer = 0, trying = 0, justTaken = "", quiet = false;
  const bubble = make("div", { className: "designer-hint", role: "group", hidden: true }), card = make("div", { className: "designer-effects", role: "group", "aria-label": "Effects", hidden: true });
  const toggle = make("button", { type: "button", className: "btn", id: "designerHints", textContent: "Hints" });
  const effects = make("button", { type: "button", className: "btn", id: "designerEffects", textContent: "Effects", "aria-expanded": "false", "data-tip": "Rust, veins, bricks and more, laid over what is there." });
  stage.root.append(bubble, card);

  const wear = (offer: Offer | null) => { clearTimeout(trying); trying = window.setTimeout(() => stage.wear(offer), offer ? 70 : 30); };
  const undress = () => { clearTimeout(trying); stage.wear(null); };
  /** A ball of the material with the offer, tried on while the pointer or the keyboard is on it. */
  const chip = (offer: Offer, size: number, take: () => void): HTMLButtonElement => {
    const built = compileMaterial(offer.board.graph), full = "reason" in built ? built.reason : "";
    const one = make("button", { type: "button", className: "designer-offer", "data-offer": offer.name, disabled: !!full, ...(full ? { "data-tip": full } : {}) }, make("img", { alt: "", width: size, height: size }), make("span", { textContent: offer.name }));
    if (full) return one;
    // The tile that was clicked is drawn again under the same pointer: it is not tried on once more until that comes back.
    one.addEventListener("pointerenter", () => { if (offer.name !== justTaken) wear(offer); });
    one.addEventListener("pointerleave", () => { justTaken = ""; wear(null); });
    one.addEventListener("focus", () => { if (one.matches(":focus-visible")) wear(offer); });
    one.addEventListener("blur", () => wear(null));
    one.addEventListener("click", take);
    return one;
  };
  const chain = (steps: readonly string[]) => make("span", { className: "designer-chain" }, ...steps.flatMap((step, i) => [...(i ? [make("i", { textContent: "→" })] : []), make("b", { textContent: step })]));
  /** The balls are drawn one a frame, so that nothing waits for them. */
  const paint = (rows: readonly [HTMLElement, Offer][], size: number) => {
    const queue = [...rows], next = () => {
      const row = queue.shift();
      if (!row || !row[0].isConnected) return;
      if (!(row[0] as HTMLButtonElement).disabled) row[0].querySelector("img")!.src = swatch(stage.look(row[1].board.graph), stage.colour, size);
      requestAnimationFrame(next);
    };
    next();
  };

  // --- The bubble at a plug or a name.
  const nodeAt = (id: string): HTMLElement | null => stage.layer.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
  const close = () => {
    clearTimeout(timer);
    if (!shown) return;
    shown = null;
    bubble.hidden = true;
    undress();
  };
  const fill = (hint: Hint) => {
    const rows = hint.offers.map((offer): [HTMLElement, Offer] => [chip(offer, 38, () => { close(); stage.take(offer, "hint"); }), offer]);
    bubble.setAttribute("aria-label", hint.title);
    bubble.replaceChildren(
      make("p", {}, make("b", { textContent: hint.title }), document.createTextNode(` ${hint.says}`)),
      ...(hint.example ? [make("p", { className: "designer-example" }, chain(hint.example.chain), document.createTextNode(hint.example.makes))] : []),
      ...(rows.length ? [make("div", { className: "designer-offers" }, ...rows.map(([one]) => one))] : []),
    );
    return rows;
  };
  const open: Hints["open"] = (id, plug, at) => {
    clearTimeout(timer);
    const anchor = at ? { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) } : nodeAt(id), hint = hintFor(stage.now(), id, plug);
    if (!anchor || (!hint.says && !hint.offers.length)) return close();
    undress();
    shown = { id, plug };
    const rows = fill(hint);
    bubble.hidden = false;
    // Above the node: what an offer puts in comes to its left or right, and has to be seen.
    void computePosition(anchor, bubble, { strategy: "fixed", placement: at ? "right-start" : "top", middleware: [offset(at ? 4 : 10), flip(), shift({ padding: 8 })] }).then(({ x, y }) => {
      bubble.style.left = `${x}px`;
      bubble.style.top = `${y}px`;
    });
    paint(rows, 38);
  };
  const later = (then: () => void) => { clearTimeout(timer); timer = window.setTimeout(then, WAIT); };
  /** The plug or the name under the pointer. A row speaks for its plug. */
  const spot = (target: EventTarget | null): { id: string; plug: string } | null => {
    const el = target as HTMLElement, id = el.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (!id || el.closest("input, select, .designer-away")) return null;
    const plug = el.closest<HTMLElement>("[data-plug]")?.dataset.plug, key = el.closest<HTMLElement>("[data-key]")?.dataset.key;
    return plug ? { id, plug } : key ? { id, plug: `in-${key}` } : el.closest(".designer-node-head") ? { id, plug: "head" } : null;
  };
  // Where the pointer rests, not where it passes: on its way to the bubble it crosses other plugs.
  stage.board.addEventListener("pointermove", (ev) => {
    if (!on || ev.buttons || stage.busy()) return;
    const at = spot(ev.target);
    if (at && shown?.id === at.id && shown.plug === at.plug) return clearTimeout(timer);
    if (!at && !shown) return clearTimeout(timer);
    later(() => { if (!at) close(); else if (!stage.busy()) open(at.id, at.plug); });
  });
  stage.board.addEventListener("pointerleave", () => { if (!bubble.contains(document.activeElement)) later(close); });
  stage.root.addEventListener("pointerdown", (ev) => { if (!bubble.contains(ev.target as Node)) close(); }, true);
  stage.board.addEventListener("wheel", close, { passive: true });
  bubble.addEventListener("pointerenter", () => clearTimeout(timer));
  bubble.addEventListener("pointerleave", () => later(close));
  stage.board.addEventListener("focusin", (ev) => {
    const at = spot(ev.target);
    if (on && !quiet && at && at.plug !== "head" && (ev.target as HTMLElement).matches(":focus-visible") && !stage.busy()) open(at.id, at.plug);
  });

  // --- Effects: a card that stays open, so that one can be laid over another.
  const foot = make("div", { className: "designer-how" });
  const drawCard = () => {
    const board = stage.now(), held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".designer-effects [data-offer]")?.dataset.offer;
    const rows = EFFECTS.map((one): [HTMLElement, Offer] => {
      const offer = one.lay(board), tile = chip(offer, 56, () => { clearTimeout(trying); justTaken = offer.name; stage.take(offer, "effect"); });
      const tell = () => foot.replaceChildren(chain(one.chain), make("p", { textContent: one.how }));
      tile.addEventListener("pointerenter", tell);
      tile.addEventListener("focus", tell);
      return [tile, offer];
    });
    card.replaceChildren(make("div", { className: "designer-tiles" }, ...rows.map(([tile]) => tile)), foot);
    if (held) card.querySelector<HTMLElement>(`[data-offer="${held}"]`)?.focus();
    paint(rows, 56);
  };
  const showCard = (yes: boolean) => {
    card.hidden = !yes;
    effects.setAttribute("aria-expanded", String(yes));
    if (!yes) return undress();
    close();
    foot.replaceChildren(make("p", { textContent: "Point at one to try it on. A click lays it over what is there, and the next one over that." }));
    drawCard();
  };
  effects.addEventListener("click", () => showCard(!!card.hidden));

  const say = () => {
    toggle.setAttribute("aria-pressed", String(on));
    toggle.dataset.tip = on ? "Hide what shows up when you point at a plug or a name." : "Show what fits where when you point at a plug or a name.";
    stage.root.dataset.hints = String(on);
  };
  toggle.addEventListener("click", () => { on = !on; prefs.setBool(PREF, on); close(); say(); hints.mark(stage.now().graph); });
  say();

  const hints: Hints = {
    effects, toggle, open, close,
    on: () => on,
    covered: () => (card.hidden ? 0 : card.offsetWidth + 12),
    mark(graph) {
      const gaps = on ? gapsOf(graph) : new Set<string>();
      for (const plug of stage.layer.querySelectorAll<HTMLElement>("[data-plug]")) plug.toggleAttribute("data-gap", gaps.has(`${plug.dataset.of}:${plug.dataset.plug}`));
    },
    refresh() { if (!card.hidden) drawCard(); },
    key(ev) {
      const el = ev.target as HTMLElement, box = el.closest<HTMLElement>(".designer-hint, .designer-effects"), step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
      if (ev.key === "Escape" && box) {
        const from = shown;
        quiet = true;
        if (box === card) showCard(false); else close();
        (box === card ? effects : from && nodeAt(from.id)?.querySelector<HTMLElement>(`[data-plug="${from.plug}"]`))?.focus();
        quiet = false;
        return true;
      }
      if (ev.key === "Escape" && !card.hidden) { showCard(false); return true; }
      if (!step) return false;
      // Shut with Escape, the hint of the plug in focus comes back with an arrow.
      const at = !box && !shown && on && el.dataset.plug ? spot(el) : null;
      if (at) open(at.id, at.plug);
      const all = [...(box ?? bubble).querySelectorAll<HTMLButtonElement>("[data-offer]:not(:disabled)")];
      if (box) all[(all.indexOf(el as HTMLButtonElement) + step + all.length) % all.length]?.focus();
      else if (shown && el.dataset.plug && all.length) all[0]!.focus();
      else return false;
      return true;
    },
  };
  return hints;
}
