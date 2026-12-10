/**
 * SketchUp files in the window (docs/plan-skp-import.md, milestone 2). Loaded with the first `.skp` opened, so the
 * app's first chunk does not carry it.
 *
 * The engine reads the file on a thread of its own (`lime_slice_core::skp_job_*`): the desktop app through its
 * `skp_import_*` commands, a browser through `serve`'s `/api/skp/*`. Neither runs the reader in the page, so a damaged
 * file can at worst end its own job, which answers as a refusal. The toast shows each step with Cancel; the parts land
 * as one object each, where SketchUp placed them (D5), a flat one with Don't print set (D6), and one note says what
 * came in.
 */
import { emptyPlate, resetHeldGeometry } from "../plate";
import { addedParts } from "../plate-parts";
import { base64ToBytes, bytesToBase64 } from "../base64";
import { skpNote, skpProgressText, type SkpImportReply, type SkpNotePart, type SkpStep } from "../skp-note";
import { mountToasts, pushToast } from "../ui/toasts";
import { authHeaders, engineDownMessage } from "../ui/api-base";
import { clearForOpen, isTauri, openMeshPicker, pickAddedMesh, place, stlPositions } from "./files";
import { fx } from "./fx";
import { flushEdit, noteEdit } from "./history";
import { applySelectedToState, syncPlateFromState } from "./plate-sync";
import { apiBase, apiToken, markEngineDown, renderChrome } from "./settings";
import { session, state } from "./state";

/** How often the window asks how the read is going. */
const POLL_MS = 80;

/**
 * A toast line that stays while the file is read, as the toast rail draws any line, with Cancel: Cancel closes it and
 * runs `cancel`. `set` changes the line, `close` takes it away.
 */
function pushProgressToast(message: string, cancel: () => void) {
  mountToasts();
  const toast = document.createElement("div");
  toast.className = "toast toast-info";
  toast.dataset.progress = "";
  toast.setAttribute("role", "status");
  const text = document.createElement("span");
  text.className = "toast-text";
  text.textContent = message;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toast-action";
  button.textContent = "Cancel";
  button.addEventListener("click", () => {
    toast.remove();
    cancel();
  });
  toast.append(text, button);
  document.querySelector("#toasts")?.prepend(toast);
  return {
    set: (line: string) => { if (text.textContent !== line) text.textContent = line; },
    close: () => toast.remove(),
  };
}

type Reply =
  | { state: "running"; progress?: SkpStep | null }
  | { state: "done"; import: SkpImportReply }
  | { state: "error"; code?: string; error?: string };

async function engine(call: "start" | "poll" | "cancel", body: string): Promise<Reply & { id?: number; ok?: boolean }> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const args = call === "start" ? { payload: body } : { id: (JSON.parse(body) as { id: number }).id };
    return JSON.parse(await invoke<string>(`skp_import_${call}`, args));
  }
  const res = await fetch(`${apiBase()}/api/skp/${call}`, { method: "POST", headers: authHeaders(apiToken(), { "Content-Type": "application/json" }), body });
  const reply = await res.json();
  if (!res.ok) return { state: "error", error: typeof reply?.error === "string" ? reply.error : `The engine answered ${res.status}.` };
  return reply;
}

/** A part ready for the plate: its STL, its points on Z = 0 (the seat kept for model space), and its counts. */
interface ReadPart {
  name: string;
  fileName: string;
  bytes: ArrayBuffer;
  sourcePos: Float32Array;
  dontPrint: boolean;
  counts: Omit<SkpNotePart, "name" | "dontPrint">;
}

/**
 * Read `name` in the engine with the progress toast up, or null when it was refused (said in an error toast with
 * Retry), cancelled, or no longer wanted (`wanted` false: a newer Open took over).
 */
async function readSkp(name: string, bytes: ArrayBuffer, wanted: () => boolean, retry: () => void): Promise<{ read: SkpImportReply; parts: ReadPart[] } | null> {
  let cancelled = false;
  let id: number | undefined;
  let cancelSent = false;
  // Cancel's click and the poll loop both call this: the engine is asked to cancel the job once, not once each.
  const stop = () => {
    cancelled = true;
    if (id === undefined || cancelSent) return;
    cancelSent = true;
    void engine("cancel", JSON.stringify({ id })).catch(() => undefined);
  };
  const toast = pushProgressToast(skpProgressText(name, null), stop);
  try {
    const started = await engine("start", JSON.stringify({ filename: name, dataB64: bytesToBase64(new Uint8Array(bytes)) }));
    if (typeof started.id !== "number") return refuse(started.state === "error" ? started.error : undefined, retry);
    id = started.id;
    for (;;) {
      if (cancelled || !wanted()) {
        stop();
        return null;
      }
      await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
      if (cancelled || !wanted()) {
        stop();
        return null;
      }
      const reply = await engine("poll", JSON.stringify({ id }));
      if (reply.state === "running") {
        toast.set(skpProgressText(name, reply.progress));
        continue;
      }
      if (cancelled || !wanted()) return null;
      if (reply.state === "error") {
        if (reply.code === "cancelled") return null;
        return refuse(reply.error, retry);
      }
      const parts = landed(reply.import);
      return parts ? { read: reply.import, parts } : refuse(`${name} could not be read: a part came back empty.`, retry);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : typeof err === "string" && err ? err : "";
    if (message === "Failed to fetch") {
      markEngineDown(engineDownMessage(apiBase()));
      return refuse(`SketchUp files need the slicer engine at ${apiBase()}. Start it with cargo run -p lime-slice --release -- serve.`, retry);
    }
    return refuse(message, retry);
  } finally {
    toast.close();
  }
}

function refuse(message: string | undefined, retry: () => void): null {
  state.error = message || "This SketchUp file could not be read.";
  pushToast(state.error, "error", { label: "Retry", run: retry });
  renderChrome();
  return null;
}

/** Each part's STL read as an STL file is, or null when one is not a mesh. */
function landed(read: SkpImportReply): ReadPart[] | null {
  const parts: ReadPart[] = [];
  for (const part of read.parts) {
    const raw = base64ToBytes(part.stlB64);
    if (!raw) return null;
    const bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    // Points on Z = 0 with the seat kept, so Pose puts the part back where SketchUp placed it (D5).
    const sourcePos = stlPositions(bytes);
    if (!sourcePos || sourcePos.length < 9) return null;
    parts.push({
      name: part.name,
      fileName: `${part.name}.stl`,
      bytes,
      sourcePos,
      dontPrint: part.enclosesNothing,
      counts: { triangles: part.triangles, openEdges: part.openEdges, turnedFaces: part.turnedFaces, unturnablePieces: part.unturnablePieces },
    });
  }
  return parts.length > 0 ? parts : null;
}

function meshes(parts: readonly ReadPart[]) {
  return parts.map((part) => ({ name: part.name, fileName: part.fileName, bytes: part.bytes, sourcePos: part.sourcePos, stepTolerance: state.stepTolerance, dontPrint: part.dontPrint }));
}

/** The note, with each part's name as the plate has it: the new objects follow the ones that were there, in order. */
function sayWhatLanded(file: string, read: SkpImportReply, parts: readonly ReadPart[], before: number) {
  const added = state.plate.objects.slice(before);
  const rows: SkpNotePart[] = parts.map((part, index) => ({ name: added[index]?.name ?? part.name, dontPrint: part.dontPrint, ...part.counts }));
  const note = skpNote(file, read, rows);
  pushToast(note.text, note.tone);
}

/** File > Open of a SketchUp file: its parts replace the plate. A refusal or Cancel leaves the plate as it was. */
export async function openSkp(name: string, bytes: ArrayBuffer) {
  session.meshEpoch += 1;
  const epoch = session.meshEpoch;
  const got = await readSkp(name, bytes, () => session.meshEpoch === epoch, openMeshPicker);
  if (!got || session.meshEpoch !== epoch) return;
  clearForOpen(name);
  resetHeldGeometry();
  const plate = addedParts(emptyPlate(), meshes(got.parts), state.profile.bedX, state.profile.bedY, "part");
  if (!plate) return;
  state.plate = plate;
  applySelectedToState(state.plate);
  place("load");
  fx.setStage("prepare");
  // An Add that started during this read was aimed at the plate it replaced.
  session.meshEpoch += 1;
  sayWhatLanded(name, got.read, got.parts, 0);
}

/** File > Add to plate, or Shift+drop, of a SketchUp file: its parts join the plate as one undo step. */
export async function addSkp(name: string, bytes: ArrayBuffer, quiet: boolean) {
  const epoch = session.meshEpoch;
  const got = await readSkp(name, bytes, () => session.meshEpoch === epoch, pickAddedMesh);
  if (!got || session.meshEpoch !== epoch || !state.mesh || state.plate.objects.length === 0) return;
  // Close anything still open so this add is its own undo step.
  fx.commitModel?.();
  flushEdit();
  noteEdit();
  syncPlateFromState();
  const kept = state.plate.selectedId;
  const before = state.plate.objects.length;
  const next = addedParts(state.plate, meshes(got.parts), state.profile.bedX, state.profile.bedY);
  if (!next) {
    flushEdit();
    return;
  }
  state.error = "";
  state.plate = quiet && kept ? { ...next, selectedId: kept } : next;
  applySelectedToState(state.plate);
  place();
  flushEdit();
  if (!quiet) fx.followSelection?.();
  sayWhatLanded(name, got.read, got.parts, before);
}
