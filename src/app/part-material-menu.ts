/**
 * Material (docs/plan-materials.md, M1): what the selected part is made of, chosen in Pose, where it shows. The card lies
 * over the page at the field's button and stays open while the person clicks from part to part: it always speaks of the
 * selected one. A panel drawn again under it, by an animation or a Tandem message, does not close it.
 */
import { LOOKS, lookOf, madeOf, materialWord, ownColour, withChoice, type Choice, type Look, type MadeMaterial, PRINTED } from "../looks.ts";
import { swatchPixels } from "../material-swatch.ts";
import { DENSITY_RANGE, readPartMaterial } from "../part-material.ts";
import { paletteColour } from "../part-colour.ts";
import { markProjectDirty } from "../project-dirty.ts";
import { pushToast } from "../ui/toasts.ts";
import { fx } from "./fx.ts";
import { flushEdit, noteEdit } from "./history.ts";
import { myMaterials } from "./my-materials.ts";
import { refreshObjectList } from "./settings.ts";
import { state } from "./state.ts";
import { make } from "../ui/dom.ts";

const partOf = (id: string | null) => state.plate.objects.find((obj) => obj.id === id);

/** One Undo step: what the part is made of. Its shape, its place and the slice are untouched. */
export function setPartMaterial(id: string, choice: Choice): void {
  const was = partOf(id);
  if (!was || (!was.glass && materialWord(was) === materialWord(withChoice({}, choice)))) return;
  // A move still settling is its own step.
  flushEdit();
  noteEdit();
  state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (obj.id === id ? withChoice(obj, choice) : obj)) };
  markProjectDirty();
  flushEdit();
  refreshObjectList();
  fx.syncPose?.();
}

const balls = new Map<string, string>();
/** A material's ball as a picture, drawn once for each colour it is shown in. */
export function swatch(look: Look, partColour: string, size = 40): string {
  const key = `${look.graph ? JSON.stringify(look.graph) : ""}${look.colour}|${look.roughness}|${look.metal}|${look.coat}|${look.clear}|${look.colour && !look.graph && look !== PRINTED ? "" : partColour}|${size}`;
  const held = balls.get(key);
  if (held) return held;
  const canvas = make("canvas", { width: size, height: size });
  canvas.getContext("2d")!.putImageData(new ImageData(swatchPixels(look, partColour, size), size, size), 0, 0);
  const url = canvas.toDataURL();
  if (balls.size > 400) balls.clear();
  balls.set(key, url);
  return url;
}

/** The designed materials a part of this project is made of, then the person's own. */
export function designedHere(): MadeMaterial[] {
  const here = state.plate.objects.flatMap((obj) => (typeof obj.look === "object" ? [obj.look] : []));
  return [...new Map([...myMaterials(), ...here].map((one) => [one.name, one])).values()];
}

const fieldButton = () => document.querySelector<HTMLElement>("#posePanel [data-pose-material]");
let close: ((refocus: boolean) => void) | null = null;

/** The words a search also finds a material by. */
const ALSO: Record<string, string> = { aluminium: "aluminum", "black anodised aluminium": "aluminum anodized", glass: "clear window", acrylic: "plexiglass perspex pmma", "carbon-fibre plastic": "carbon fiber cf", "silk plastic": "pla shiny", "matte plastic": "pla mat", "clear plastic": "petg translucent transparent", nothing: "show helper light beam", rubber: "tpu nitrile", wood: "timber" };

/** Open the card at Pose's Material field, or close it when it is open. */
export function openMaterialMenu(): void {
  if (close) return close(true);
  if (state.stage !== "pose" || !partOf(state.plate.selectedId)) return;
  if (!fieldButton()) return pushToast("Show Pose's panel to set a material.", "error");

  const card = make("div", { className: "material-card", id: "partMaterialMenu", role: "dialog", "aria-label": "Material" });
  const head = make("div", { className: "material-card-head" });
  const search = make("input", { type: "search", placeholder: "Find a material", "aria-label": "Find a material", id: "materialSearch" });
  const shut = make("button", { type: "button", className: "btn", textContent: "Close", "data-material-close": "" });
  head.append(search, shut);
  const list = make("div", { className: "material-card-list", role: "listbox", "aria-label": "Materials" });
  const foot = make("div", { className: "material-card-foot" });
  const typed = make("label", {}, make("span", { textContent: "Other, g/cm³" }));
  const density = make("input", { type: "number", min: String(DENSITY_RANGE.min), max: String(DENSITY_RANGE.max), step: "any", id: "partDensity" });
  typed.append(density);
  const design = make("button", { type: "button", className: "btn", id: "materialDesign", textContent: "Material designer…" });
  design.dataset.tip = "Build a material of your own from nodes, starting from this one.";
  foot.append(typed, design);
  card.append(head, list, foot);

  const choices = new Map<string, Choice>();
  const draw = () => {
    const part = partOf(state.plate.selectedId), own = part?.color ?? paletteColour(Math.max(0, state.plate.objects.findIndex((obj) => obj.id === part?.id)));
    const now = part ? (part.glass ? "glass" : typeof part.look === "object" ? part.look.name : String(materialWord(part))) : null;
    const wanted = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows: [string, string, Look, Choice][] = [
      ["Printed", "Filament", lookOf({}).look, null],
      ...designedHere().map((one): [string, string, Look, Choice] => ["Yours", one.name, one, one]),
      ...[...LOOKS].map(([name, look]): [string, string, Look, Choice] => [look.group, name[0]!.toUpperCase() + name.slice(1), look, name]),
    ];
    // Drawn again under the keyboard, the list keeps it: on the same material.
    const held = list.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset.material ?? "") : null;
    choices.clear();
    list.replaceChildren();
    const groups = new Map<string, HTMLElement>();
    for (const [group, label, look, choice] of rows) {
      const key = choice === null ? "" : typeof choice === "object" ? choice.name : String(choice);
      const words = `${label} ${group} ${typeof choice === "string" ? (ALSO[choice] ?? "") : ""}`.toLowerCase();
      if (!wanted.every((word) => words.includes(word))) continue;
      choices.set(key, choice);
      let box = groups.get(group);
      if (!box) {
        box = make("div", { className: "material-card-group", role: "group", "aria-label": group });
        groups.set(group, box);
        list.append(make("h4", { textContent: group }), box);
      }
      const weight = choice === "nothing" ? "for show" : look.density === undefined ? "as the filament" : `${look.density} g/cm³`;
      const one = make("button", { type: "button", role: "option", "aria-selected": key === now ? "true" : "false", "data-material": key || "filament", "data-tip": `${label}, ${weight}`, disabled: !part });
      one.append(make("img", { src: swatch(look, own), alt: "", width: 40, height: 40 }), make("span", { textContent: label }));
      box.append(one);
    }
    if (!groups.size) list.append(make("p", { textContent: "No material by that name. Material designer… makes one." }));
    if (held !== null) (list.querySelector<HTMLElement>(`[data-material="${CSS.escape(held)}"]`) ?? search).focus({ preventScroll: true });
    if (document.activeElement !== density) density.value = typeof part?.material === "number" && part.look === undefined ? String(part.material) : "";
    density.disabled = !part;
    design.disabled = !part;
  };
  list.addEventListener("click", (ev) => {
    const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-material]")?.dataset.material;
    if (key === undefined || !state.plate.selectedId) return;
    setPartMaterial(state.plate.selectedId, choices.get(key === "filament" ? "" : key) ?? null);
    draw();
  });
  search.addEventListener("input", draw);
  /** The typed density, when it is one and was changed. */
  const take = (): boolean => {
    const part = partOf(state.plate.selectedId);
    if (!part || density.value.trim() === "" || (Number(density.value) === part.material && part.look === undefined)) return true;
    const read = readPartMaterial(Number(density.value));
    if (typeof read !== "number") return false;
    setPartMaterial(part.id, read);
    return true;
  };
  density.addEventListener("change", () => { if (take()) draw(); else density.reportValidity(); });
  shut.addEventListener("click", () => finish(true));
  design.addEventListener("click", () => {
    finish(false);
    void import("./material-designer.ts").then(({ openMaterialDesigner }) => openMaterialDesigner());
  });

  let frame = 0, spoken = "";
  const says = () => { const part = partOf(state.plate.selectedId); return part ? `${part.id}|${materialWord(part)}|${part.color ?? ""}|${part.glass ?? ""}` : ""; };
  /** The panel is drawn again under the card, and another part may be the selected one. */
  const follow = () => {
    if (state.stage !== "pose") return finish(false);
    const now = says(), picked = now.split("|")[0] !== spoken.split("|")[0];
    if (now !== spoken) {
      spoken = now;
      draw();
    }
    const at = fieldButton()?.getBoundingClientRect(), panel = document.querySelector("#posePanel")?.getBoundingClientRect();
    if (at?.width && panel) {
      // Beside the panel, so its list of parts stays in reach.
      const size = card.getBoundingClientRect(), right = panel.left > innerWidth / 2;
      card.style.left = `${Math.max(8, right ? panel.left - size.width - 12 : Math.min(panel.right + 12, innerWidth - size.width - 8))}px`;
      card.style.top = `${Math.max(8, Math.min(at.top - 40, innerHeight - size.height - 8))}px`;
      // The part it speaks of is seen beside it, not behind it.
      if (picked && state.plate.selectedId) fx.revealPose?.(state.plate.selectedId, card.getBoundingClientRect().right + 8);
    }
    frame = requestAnimationFrame(follow);
  };
  const finish = (refocus: boolean) => {
    if (close !== finish) return;
    close = null;
    cancelAnimationFrame(frame);
    card.remove();
    fieldButton()?.setAttribute("aria-expanded", "false");
    if (refocus) fieldButton()?.focus({ preventScroll: true });
  };
  card.addEventListener("keydown", (ev) => {
    // A plain key is the card's. Save, Undo and the like are the app's, unless a field is being typed in.
    if (!(ev.ctrlKey || ev.metaKey) || (ev.target instanceof HTMLInputElement && ev.key.toLowerCase() !== "s")) ev.stopPropagation();
    if (ev.isComposing) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[ev.key];
    if (ev.key === "Escape") {
      ev.preventDefault();
      finish(true);
    } else if (step && !(ev.target === density) && !(ev.target === search && Math.abs(step) === 1)) {
      ev.preventDefault();
      const all = [...list.querySelectorAll<HTMLElement>("button")], at = all.indexOf(document.activeElement as HTMLElement);
      all[Math.max(0, Math.min(all.length - 1, at < 0 ? 0 : at + step))]?.focus();
    }
  });
  close = finish;
  document.body.append(card);
  fieldButton()!.setAttribute("aria-expanded", "true");
  follow();
  (list.querySelector<HTMLElement>('[aria-selected="true"]') ?? search).focus({ preventScroll: true });
  list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "center" });
}

/** Pose's Material field: a ball and the name, which opens the card. */
export function materialField(): HTMLElement {
  const part = partOf(state.plate.selectedId), row = make("div", { className: "pose-field pose-material" }, make("span", { textContent: "Material" }));
  const name = part ? (part.glass ? "Glass" : (madeOf(part) ?? "Filament")) : "Filament";
  const open = make("button", { type: "button", className: "btn", "data-pose-material": part?.id ?? "", "aria-haspopup": "dialog", "aria-expanded": close ? "true" : "false", disabled: !part, "aria-label": part ? `Material of ${part.name}: ${name}` : "Material" });
  const own = (part && ownColour(part)) ?? paletteColour(Math.max(0, state.plate.objects.findIndex((obj) => obj.id === part?.id)));
  // The part's own colour wins over the material's here as it does on the part. A pattern keeps its colours.
  const { look } = lookOf(part), shown = part?.color && !look.graph ? { ...look, colour: part.color } : look;
  open.append(make("img", { src: swatch(shown, own, 32), alt: "", width: 18, height: 18 }), make("span", { textContent: name }));
  row.dataset.tip = part ? "What this part is made of: how it looks here and in renders, and what it weighs. The print is not changed." : "Select a part.";
  row.append(open);
  return row;
}
