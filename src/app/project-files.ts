/** Lightweight facade for `.lime` project I/O so `project-io.ts`, `project-envelope.ts`, and `project-thumb.ts` stay out of the first chunk. */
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

export async function openPickedFile(file: File): Promise<void> {
  if (/\.lime$/i.test(file.name)) {
    await (await loadProjectIo()).openProjectFile(file);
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
    void loadProjectIo().then((mod) => mod.openProjectFile(file));
  });
  window.addEventListener("beforeunload", (ev) => {
    if (!session.projectDirty) return;
    ev.preventDefault();
    ev.returnValue = "";
  });
}
