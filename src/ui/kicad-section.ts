/**
 * The Check list's KiCad model section (docs/plan-kicad-parts.md, section 8 and section 11's KiCad check row): a
 * Footprint… picker for a `.kicad_mod`, the kind (SMD or THT, filled from the file), and a pads field for a part with
 * no footprint file. It runs the same check as `model_check {kicad}` (`src/kicad-check.ts`) on the selected part, or
 * its whole assembly, at the poses Pose shows and every export writes. It reports; it moves nothing.
 *
 * Loaded when the Check list opens, not with the app.
 */
import { session, state } from "../app/state.ts";
import { assemblyOf } from "../assembly.ts";
import { kicadCheck, type KicadMember, type KicadRow } from "../kicad-check.ts";
import { FOOTPRINT_MAX_BYTES, readFootprint, typedPads, type FootprintKind, type KicadFootprint } from "../kicad-footprint.ts";
import { applyPose, IDENTITY_POSE, posedBounds, seatLift, thenPose } from "../model-space.ts";
import { partColourOf } from "../part-colour.ts";
import { meshSeat, type PlateObject } from "../plate.ts";

/** Why the section cannot run: nothing selected. Shown in the tips of its controls, never hidden (rule 4). */
export const KICAD_NO_PART = "Select a part or an assembly.";

let footprint: KicadFootprint | null = null;
let footprintFile = "";
let readError = "";

const CHECK_LABEL: Record<KicadRow["check"], string> = { a: "(a)", b: "(b)", c: "(c)", d: "(d)", e: "(e)", f: "(f)", g: "(g)", standoff: "", pin1: "" };

/** The section's markup, appended to the Check list. */
export function mountKicadSection(host: HTMLElement): void {
  if (host.querySelector("#prepareKicad")) return;
  const section = document.createElement("section");
  section.id = "prepareKicad";
  section.className = "prepare-kicad";
  section.setAttribute("aria-label", "KiCad model");
  section.innerHTML = `
    <div class="prepare-check-head"><span>KiCad model</span></div>
    <div class="prepare-kicad-row">
      <button class="btn" id="prepareKicadPick" type="button" data-tip="Pick a KiCad footprint (.kicad_mod): its pads, courtyard and 3D model entry are read; nothing is imported.">Footprint…</button>
      <span class="prepare-kicad-file" id="prepareKicadFile">No footprint</span>
      <input id="prepareKicadInput" type="file" accept=".kicad_mod" hidden>
    </div>
    <label class="prepare-check-thin"><span>Kind</span><select id="prepareKicadKind" aria-label="KiCad part kind"><option value="smd">SMD</option><option value="tht">THT</option></select></label>
    <label class="prepare-kicad-pads"><span>Pads, with no file: one a line, number x y w h [drill], in the footprint's numbers</span><textarea id="prepareKicadPads" rows="3" spellcheck="false" placeholder="1  -3 -2  1.4 1"></textarea></label>
    <div class="prepare-kicad-row"><button class="btn" id="prepareKicadRun" type="button">Check against KiCad</button></div>
    <p class="prepare-check-note" id="prepareKicadNote" role="status"></p>
    <div class="model-check-list" id="prepareKicadList" role="list" aria-label="KiCad model checks"></div>`;
  host.append(section);
  const input = section.querySelector<HTMLInputElement>("#prepareKicadInput")!;
  section.querySelector("#prepareKicadPick")?.addEventListener("click", (ev) => {
    if ((ev.currentTarget as HTMLElement).getAttribute("aria-disabled") === "true") return;
    input.value = "";
    input.click();
  });
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) void pickFootprint(file);
  });
  section.querySelector("#prepareKicadRun")?.addEventListener("click", (ev) => {
    if ((ev.currentTarget as HTMLElement).getAttribute("aria-disabled") === "true") return;
    runKicad();
  });
  refreshKicadSection();
}

/** Read a picked footprint, fill the kind from its attr, and check. */
export async function pickFootprint(file: { name: string; size: number; text(): Promise<string> }): Promise<void> {
  footprintFile = file.name;
  const read = file.size > FOOTPRINT_MAX_BYTES ? readFootprint("", file.size) : readFootprint(await file.text(), file.size);
  if ("reason" in read) {
    footprint = null;
    readError = read.reason;
  } else {
    footprint = read;
    readError = "";
    const kind = document.querySelector<HTMLSelectElement>("#prepareKicadKind");
    if (kind) kind.value = read.kind;
  }
  const label = document.querySelector("#prepareKicadFile");
  if (label) label.textContent = footprint ? `${footprintFile} · ${footprint.pads.length} pads` : "No footprint";
  runKicad();
}

function selected(): PlateObject | null {
  return state.plate.objects.find((obj) => obj.id === state.plate.selectedId) ?? null;
}

/** The controls are disabled, with the reason in their tips, when nothing is selected. */
export function refreshKicadSection(): void {
  const why = selected() ? "" : KICAD_NO_PART;
  for (const id of ["#prepareKicadPick", "#prepareKicadRun"]) {
    const button = document.querySelector<HTMLButtonElement>(id);
    if (!button) continue;
    button.dataset.tipIdle ??= button.dataset.tip ?? "";
    button.setAttribute("aria-disabled", why ? "true" : "false");
    button.classList.toggle("is-disabled", !!why);
    button.dataset.tip = why || button.dataset.tipIdle;
    if (why) button.title = why;
    else button.removeAttribute("title");
  }
}

/** The selected part changed while the list is open: the controls say so, and a check on show runs again. */
export function kicadSelectionChanged(): void {
  refreshKicadSection();
  const list = document.querySelector("#prepareKicadList");
  if (list && list.childElementCount > 0) runKicad();
}

/** A typed pads field: one pad a line, `number x y w h [drill]`. */
function padsFromText(text: string): ReturnType<typeof typedPads> | null {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const rows = lines.map((line) => line.split(/[\s,;]+/));
  if (rows.some((row) => row.length < 5 || row.slice(1).some((v) => !Number.isFinite(Number(v))))) return { reason: "Each pad line is: number x y w h, and a drill for a plated hole, in mm." };
  return typedPads(rows.map(([number, x, y, w, h, drill]) => ({ number: number!, x: Number(x), y: Number(y), w: Number(w), h: Number(h), ...(drill !== undefined ? { drill: Number(drill) } : {}) })));
}

/** The selected part, or its assembly, at its poses: what the check reads. */
function members(obj: PlateObject): { members: KicadMember[]; root: PlateObject; assembly: boolean } {
  const assembly = assemblyOf(session.assemblies, obj.id);
  const parts = assembly ? assembly.members.map((row) => state.plate.objects.find((item) => item.id === row.object)).filter((part): part is PlateObject => !!part) : [obj];
  const root = assembly ? state.plate.objects.find((item) => item.id === assembly.members.find((row) => row.parent === null)?.object) ?? obj : obj;
  const rows: KicadMember[] = [];
  parts.forEach((part, index) => {
    if (part.sourcePos.length < 9) return;
    // As Pose draws it and the Export dialog's done line reads it: the plate mesh on its seat, under its model pose.
    const pose = thenPose(seatLift(meshSeat(part.bytes) ?? 0), part.modelPose ?? IDENTITY_POSE);
    const positions = new Float32Array(part.sourcePos.length);
    for (let i = 0; i + 2 < positions.length; i += 3) positions.set(applyPose(pose, [part.sourcePos[i]!, part.sourcePos[i + 1]!, part.sourcePos[i + 2]!]), i);
    const colour = partColourOf({ part: part.color, index });
    rows.push({ object: part.id, name: part.name, positions, bboxMm: posedBounds(part.sourcePos, pose), colour: colour.colour, colourFrom: colour.from });
  });
  return { members: rows, root, assembly: !!assembly };
}

/** Run the check and list it. */
export function runKicad(): void {
  refreshKicadSection();
  const note = document.querySelector("#prepareKicadNote");
  const obj = selected();
  if (!obj) {
    render([]);
    if (note) note.textContent = KICAD_NO_PART;
    return;
  }
  if (readError) {
    render([]);
    if (note) note.textContent = readError;
    return;
  }
  const typed = footprint ? null : padsFromText(document.querySelector<HTMLTextAreaElement>("#prepareKicadPads")?.value ?? "");
  if (typed && "reason" in typed) {
    render([]);
    if (note) note.textContent = typed.reason;
    return;
  }
  const model = members(obj);
  if (!model.members.length) {
    render([]);
    if (note) note.textContent = "Nothing to check.";
    return;
  }
  const kind = (document.querySelector<HTMLSelectElement>("#prepareKicadKind")?.value ?? "smd") as FootprintKind;
  const { reply, rows } = kicadCheck({
    members: model.members,
    kind,
    footprint,
    ...(footprint ? { footprintFile } : {}),
    ...(typed ? { pads: typed } : {}),
    placeTarget: { name: model.root.name, pose: model.root.modelPose ?? IDENTITY_POSE },
  });
  render(rows);
  if (note) note.textContent = String(reply.verdict);
  const section = document.querySelector<HTMLElement>("#prepareKicad");
  if (section) section.dataset.passed = String(reply.passed);
}

function render(rows: readonly KicadRow[]): void {
  const list = document.querySelector("#prepareKicadList");
  if (!list) return;
  list.replaceChildren(...rows.map((row) => {
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const line = document.createElement("div");
    line.className = `model-check-row prepare-kicad-line${row.ok ? "" : " is-bad"}${row.warn ? " is-warn" : ""}`;
    line.dataset.kicadCheck = row.check;
    const label = CHECK_LABEL[row.check];
    line.textContent = label ? `${label} ${row.text}` : row.text;
    item.append(line);
    return item;
  }));
}
