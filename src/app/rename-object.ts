/**
 * Rename object (docs/plan-dont-print.md section 5): the name in Prepare's object list, or Pose's list of parts, becomes
 * a text field. The field lies over the name instead of inside the list, because a late slice, a library read or a
 * Tandem message draws those lists again at any moment, and that must not lose what is being typed.
 */
import { animationsNaming, animationsNamingLine, cleanObjectName, OBJECT_NAME_LIMIT } from "../object-name.ts";
import { markProjectDirty } from "../project-dirty.ts";
import { openDock } from "../ui/dock-reveal.ts";
import { pushToast } from "../ui/toasts.ts";
import { liveAssemblies } from "./assemblies.ts";
import { fx } from "./fx.ts";
import { flushEdit, noteEdit } from "./history.ts";
import { openToSelectedPart } from "./pose-parts.ts";
import { refreshObjectList } from "./settings.ts";
import { session, state } from "./state.ts";

const nameOf = (id: string) => state.plate.objects.find((obj) => obj.id === id)?.name;

/** Which saved animations will miss the part called `next`, as one line. */
function animationLine(id: string, next: string): string | null {
  const found = animationsNaming(session.mcpModel?.animations, liveAssemblies(), nameOf, id, next);
  return animationsNamingLine(found, nameOf(id) ?? "this part");
}

/** One Undo step: the object's name. Its file, its shape and the slice are untouched. False when nothing changed. */
export function renamePlateObject(id: string, typed: string): boolean {
  const name = cleanObjectName(typed);
  const was = nameOf(id);
  if (!name || was === undefined || name === was) return false;
  const line = animationLine(id, name);
  // A move still settling is its own step, not part of the rename.
  flushEdit();
  noteEdit();
  state.plate = { ...state.plate, objects: state.plate.objects.map((obj) => (obj.id === id ? { ...obj, name } : obj)) };
  markProjectDirty();
  flushEdit();
  refreshObjectList();
  fx.syncPose?.();
  if (line) pushToast(line, "warn");
  return true;
}

/** The name on screen that the field covers, and the button that takes the focus back. */
function nameOnScreen(id: string): { name: HTMLElement; button: HTMLElement } | null {
  const key = CSS.escape(id);
  const button = document.querySelector<HTMLElement>(state.stage === "pose" ? `#posePanel .pose-tree [data-object="${key}"]` : `#objectList [data-plate-select="${key}"]`);
  const name = button && state.stage !== "pose" ? button.querySelector<HTMLElement>("b") : button;
  return button && name && name.getClientRects().length > 0 ? { name, button } : null;
}

let close: ((save: boolean) => void) | null = null;

/** Open the field on an object's name: F2, the command, or a double-click on the name. */
export function startRenameObject(id: string | null = state.plate.selectedId) {
  const was = id === null ? undefined : nameOf(id);
  if (id === null || was === undefined || (state.stage !== "prepare" && state.stage !== "pose")) return;
  close?.(true);
  if (state.stage === "prepare") {
    const group = document.querySelector<HTMLDetailsElement>('[data-group="objects"]');
    if (group) group.open = true;
  }
  // Pose's list may have the part's parent folded over it.
  if (state.stage === "pose" && id === state.plate.selectedId) openToSelectedPart();
  if (!nameOnScreen(id)) openDock("left");
  const shown = nameOnScreen(id);
  if (!shown) {
    pushToast("Show the list of parts to rename one.", "error");
    return;
  }
  shown.name.scrollIntoView({ block: "nearest" });

  const box = document.createElement("div");
  box.className = "obj-rename";
  const input = document.createElement("input");
  input.type = "text";
  input.value = was;
  input.maxLength = OBJECT_NAME_LIMIT;
  input.setAttribute("aria-label", "Object name");
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  box.append(input, note);

  const stage = state.stage;
  let frame = 0;
  /** The list scrolls and is drawn again under the field, so it follows the name. */
  const follow = () => {
    if (state.stage !== stage || nameOf(id) === undefined) {
      finish(false);
      return;
    }
    const at = nameOnScreen(id);
    if (at) {
      const name = at.name.getBoundingClientRect();
      const button = at.button.getBoundingClientRect();
      const left = Math.max(button.left, name.left - 6);
      box.style.left = `${left}px`;
      box.style.top = `${name.top + name.height / 2}px`;
      box.style.width = `${Math.max(120, button.right - left)}px`;
    }
    frame = requestAnimationFrame(follow);
  };
  const finish = (save: boolean, refocus = false) => {
    if (close !== finish) return;
    close = null;
    cancelAnimationFrame(frame);
    const typed = input.value;
    box.remove();
    if (save) renamePlateObject(id, typed);
    if (refocus) nameOnScreen(id)?.button.focus({ preventScroll: true });
  };
  input.addEventListener("input", () => {
    const next = cleanObjectName(input.value);
    note.textContent = (next && next !== nameOf(id) && animationLine(id, next)) || "";
  });
  input.addEventListener("keydown", (ev) => {
    // The app's keys, and Pose's own Escape, are not for a press in this field.
    ev.stopPropagation();
    if (ev.isComposing || (ev.key !== "Enter" && ev.key !== "Escape")) return;
    ev.preventDefault();
    finish(ev.key === "Enter", true);
  });
  input.addEventListener("blur", () => finish(true));
  close = finish;
  document.body.append(box);
  follow();
  input.focus({ preventScroll: true });
  input.select();
}
