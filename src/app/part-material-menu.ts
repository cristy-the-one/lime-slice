/**
 * Material (docs/plan-build-wins.md, W3): what a part is made of, chosen from its row in Prepare's object list, next to
 * Don't print. The card lies over the list instead of inside it, as Rename's field does, because a late slice or a
 * Tandem message draws the list again at any moment, and a density being typed must not be lost with it.
 */
import { DENSITY_RANGE, MATERIALS, MATERIAL_NAMES, materialName, readPartMaterial, withMaterial, type PartMaterial } from "../part-material.ts";
import { markProjectDirty } from "../project-dirty.ts";
import { openDock } from "../ui/dock-reveal.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { flushEdit, noteEdit } from "./history.ts";
import { refreshObjectList } from "./settings.ts";
import { state } from "./state.ts";

const partOf = (id: string) => state.plate.objects.find((obj) => obj.id === id);

/** One Undo step: what the part is made of, null for the filament. Its shape, its place and the slice are untouched. */
export function setPartMaterial(id: string, material: PartMaterial | null): void {
  const was = partOf(id);
  if (!was || (was.material ?? null) === material) return;
  // A move still settling is its own step.
  flushEdit();
  noteEdit();
  state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (obj.id === id ? withMaterial(obj, material) : obj)) };
  markProjectDirty();
  flushEdit();
  refreshObjectList();
  fx.syncPose?.();
}

const buttonOf = (id: string) => document.querySelector<HTMLElement>(`#objectList [data-part-material="${CSS.escape(id)}"]`);

let close: ((refocus: boolean) => void) | null = null;
let openFor: string | null = null;

/** Open the card at the part's row, or close it when it is that part's already. */
export function openMaterialMenu(id: string | null = state.plate.selectedId): void {
  const part = id === null ? undefined : partOf(id);
  if (id === null || !part || state.stage !== "prepare") return;
  const again = openFor === id;
  close?.(again);
  if (again) return;
  const group = document.querySelector<HTMLDetailsElement>('[data-group="objects"]');
  if (group) group.open = true;
  if (!buttonOf(id)?.getClientRects().length) openDock("left");
  if (!buttonOf(id)?.getClientRects().length) {
    pushToast("Show the list of parts to set a material.", "error");
    return;
  }
  buttonOf(id)!.scrollIntoView({ block: "nearest" });

  const card = document.createElement("div");
  card.className = "obj-material-menu";
  card.id = "partMaterialMenu";
  card.setAttribute("role", "menu");
  card.setAttribute("aria-label", `Material of ${part.name}`);
  const now = part.material ?? null;
  const rows: [PartMaterial | null, string, number][] = [
    [null, "Filament", state.profile.filamentDensityGCm3],
    ...MATERIAL_NAMES.map((name): [PartMaterial, string, number] => [name, materialName(name), MATERIALS[name]]),
  ];
  for (const [material, label, density] of rows) {
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "menuitemradio");
    row.setAttribute("aria-checked", material === now ? "true" : "false");
    row.dataset.material = material === null ? "filament" : String(material);
    const name = document.createElement("span"), figure = document.createElement("span");
    name.textContent = label;
    figure.textContent = material === "nothing" ? "for show" : `${density}`;
    row.append(name, figure);
    row.addEventListener("click", () => {
      setPartMaterial(id, material);
      finish(true);
    });
    card.append(row);
  }
  const typed = document.createElement("label");
  const caption = document.createElement("span");
  caption.textContent = "Other, g/cm³";
  const input = document.createElement("input");
  input.type = "number";
  input.min = String(DENSITY_RANGE.min);
  input.max = String(DENSITY_RANGE.max);
  input.step = "any";
  input.id = "partDensity";
  if (typeof now === "number") input.value = String(now);
  typed.append(caption, input);
  card.append(typed);

  /** The typed density, when it is one and was changed. */
  const take = (): boolean => {
    if (input.value.trim() === "" || Number(input.value) === now) return true;
    const density = readPartMaterial(Number(input.value));
    if (density === null) return false;
    setPartMaterial(id, density);
    return true;
  };
  let frame = 0;
  /** The list scrolls and is drawn again under the card, so it follows the row's button. */
  const follow = () => {
    const at = state.stage === "prepare" && partOf(id) ? buttonOf(id)?.getBoundingClientRect() : undefined;
    if (!at?.width) {
      finish(false);
      return;
    }
    buttonOf(id)!.setAttribute("aria-expanded", "true");
    const size = card.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(at.right - size.width, innerWidth - size.width - 8))}px`;
    card.style.top = `${at.bottom + 4 + size.height > innerHeight ? Math.max(8, at.top - 4 - size.height) : at.bottom + 4}px`;
    frame = requestAnimationFrame(follow);
  };
  const outside = (ev: PointerEvent) => {
    const on = ev.target as HTMLElement;
    // A press on the row's own button closes the card through that button.
    if (card.contains(on) || on.closest?.(`[data-part-material="${CSS.escape(id)}"]`)) return;
    take();
    finish(false);
  };
  const finish = (refocus: boolean) => {
    if (close !== finish) return;
    close = null;
    openFor = null;
    cancelAnimationFrame(frame);
    removeEventListener("pointerdown", outside, true);
    card.remove();
    buttonOf(id)?.setAttribute("aria-expanded", "false");
    if (refocus) buttonOf(id)?.focus({ preventScroll: true });
  };
  card.addEventListener("keydown", (ev) => {
    // The app's keys are not for a press in this card.
    ev.stopPropagation();
    if (ev.isComposing) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === "Enter" && ev.target === input) {
      ev.preventDefault();
      if (!take()) {
        input.reportValidity();
        return;
      }
      finish(true);
    } else if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && ev.target !== input) {
      ev.preventDefault();
      const all = [...card.querySelectorAll<HTMLElement>("button, input")];
      const at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (ev.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]!.focus();
    }
  });
  card.addEventListener("focusout", (ev) => {
    const to = ev.relatedTarget as Element | null;
    // The row's own button takes the focus as it is pressed, and closes the card itself.
    if (to && !card.contains(to) && to !== buttonOf(id)) {
      take();
      finish(false);
    }
  });
  close = finish;
  openFor = id;
  document.body.append(card);
  addEventListener("pointerdown", outside, true);
  follow();
  (card.querySelector<HTMLElement>('[aria-checked="true"]') ?? input).focus({ preventScroll: true });
}
