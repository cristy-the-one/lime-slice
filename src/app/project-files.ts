/** Lightweight facade for `.lime` project I/O so `project-io.ts`, `project-envelope.ts`, and `project-thumb.ts` stay out of the first chunk. */
import { confirmDiscard } from "../project-dirty.ts";
import { adoptBytes } from "./files.ts";
import { session } from "./state.ts";

let loaded: typeof import("./project-io.ts") | null = null;
function loadProjectIo(): Promise<typeof import("./project-io.ts")> {
  return loaded ? Promise.resolve(loaded) : import("./project-io.ts").then((mod) => (loaded = mod));
}

export async function saveCurrentProject(): Promise<void> {
  return (await loadProjectIo()).saveCurrentProject();
}

export function forgetSavedThumbnail(): void {
  loaded?.forgetSavedThumbnail();
}

/**
 * Open a project file. The discard question shows at once, as it did before the reader left the first chunk, and the
 * reader loads while it is asked. Asked after the load, it came up late, once the person had moved on.
 */
async function openProject(file: File): Promise<void> {
  const reader = loadProjectIo();
  // A refused open never awaits the reader: its failed load must not go unhandled.
  void reader.catch(() => undefined);
  if (!(await confirmDiscard())) return;
  await (await reader).openProjectFile(file);
}

export async function openPickedFile(file: File): Promise<void> {
  if (/\.lime$/i.test(file.name)) {
    await openProject(file);
    return;
  }
  await adoptBytes(file.name, await file.arrayBuffer());
}

export function mountProjectFiles(): void {
  document.querySelector("#projectFile")?.addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    void openProject(file);
  });
  window.addEventListener("beforeunload", (ev) => {
    if (!session.projectDirty) return;
    ev.preventDefault();
    ev.returnValue = "";
  });
}
