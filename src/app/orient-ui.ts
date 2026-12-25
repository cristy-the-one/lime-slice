/**
 * Orient, a section of Rotate. The rows are `orientRows` (`scoreTurn`, `orient_compare`'s order).
 * A click sets the print turn. Nothing here slices.
 */
import { defaultBelt } from "../belt.ts";
import { eulerOrient, type Mat3 } from "../mesh-place.ts";
import { orientMember, orientRows } from "../orient-list.ts";
import type { OrientPrinter, OrientScore, OrientTurn } from "../orient-score.ts";
import { html, setHtml } from "../ui/html.ts";
import { selection } from "../ui/machine-library.ts";
import { actionReason } from "./command-reasons.ts";
import { place } from "./files.ts";
import { noteEdit } from "./history.ts";
import { loadMachineLibrary } from "./machine-library.ts";
import { noteGroupToggle, noteSubgroupToggle } from "./settings.ts";
import { session, state } from "./state.ts";

function printerOf(): OrientPrinter {
  const picked = selection(loadMachineLibrary())?.printer;
  const belt = picked?.belt ?? defaultBelt();
  return {
    kind: picked?.kind ?? "cartesian",
    bedX: state.profile.bedX,
    bedY: state.profile.bedY,
    bedZ: state.profile.bedZ,
    maxVolumetricMm3S: state.profile.maxVolumetricMm3S,
    belt: { angleDeg: belt.angleDeg, maxLengthMm: belt.maxLengthMm },
  };
}

function sameTurn(orient: Mat3, turn: Mat3): boolean {
  return orient.length === turn.length && orient.every((value, index) => Math.abs(value - turn[index]!) <= 1e-6);
}

function fixed(value: number, digits: number): string {
  const text = (Number.isFinite(value) ? value : 0).toFixed(digits);
  return text.startsWith("-0") && Number(text) === 0 ? text.slice(1) : text;
}

function rowButton(row: OrientScore, current: boolean, reason: string | null) {
  const angles = `Turn X ${fixed(row.rotX, 0)}  Y ${fixed(row.rotY, 0)}  Z ${fixed(row.rotZ, 0)}`;
  // "≈" marks the time and the grams as estimates (docs/plan-rotation-gizmo.md, section 7): Orient does not slice.
  const scores = `${fixed(row.unheldLengthMm, 1)} mm unheld · ${fixed(row.overhangAreaMm2, 1)} mm² overhang · ≈ ${row.seconds} s · ≈ ${fixed(row.grams, 2)} g`;
  return html`<button type="button" class="${reason ? "btn orient-row is-disabled" : "btn orient-row"}" data-orient-row data-rot-x="${row.rotX}" data-rot-y="${row.rotY}" data-rot-z="${row.rotZ}" aria-pressed="${current ? "true" : "false"}" aria-label="${`Orient ${angles}`}"${reason ? html` aria-disabled="true" data-tip="${reason}"` : ""}><span class="orient-angles">${angles}</span><span class="orient-scores">${scores}</span></button>`;
}

/** The rows of the part shown last: every redraw of the panel asks for them, and only another part, printer or layer changes them. */
let scored: { positions: Float32Array; asked: string; rows: OrientScore[] } | null = null;

function rowsOf(positions: Float32Array): OrientScore[] {
  const printer = printerOf();
  const asked = JSON.stringify([state.partScale, printer, state.layerHeight, state.profile.nozzleDiameter, state.profile.filamentDensityGCm3]);
  if (scored?.positions !== positions || scored.asked !== asked) {
    scored = { positions, asked, rows: orientRows(positions, state.partScale, printer, state.layerHeight, state.profile.nozzleDiameter, state.profile.filamentDensityGCm3) };
  }
  return scored.rows;
}

/** Fill the Orient section. No host means the place panel is not on screen. */
export function paintOrient(): void {
  const host = document.querySelector<HTMLElement>("#orientSection");
  if (!host) return;
  const reason = actionReason("orient");
  if (reason) host.dataset.tip = reason;
  else delete host.dataset.tip;
  if (!state.sourcePos || !state.plate.selectedId) {
    setHtml(host, html`<div class="orient-head">Orient</div><p class="meta">${reason ?? "Select a part to orient."}</p>`);
    return;
  }
  const rows = rowsOf(state.sourcePos);
  setHtml(host, html`
    <div class="orient-head">Orient</div>
    <div class="orient-rows">${rows.map((row) => rowButton(row, sameTurn(state.orient, row.orient), reason))}</div>
  `);
}

/** One plate step: the row's turn, the way a typed Rx, Ry, Rz replaces the print turn. A member's assembly is not written. */
export function applyOrientTurn(turn: OrientTurn): void {
  if (actionReason("orient") || !state.sourcePos) return;
  const id = state.plate.selectedId;
  const selected = state.plate.objects.find((obj) => obj.id === id);
  const assembly = id ? session.assemblies.find((row) => row.members.some((member) => member.object === id)) ?? null : null;
  noteEdit();
  const written = orientMember({ orient: state.orient, modelPose: selected?.modelPose }, assembly, eulerOrient(turn.rotX, turn.rotY, turn.rotZ));
  state.orient = written.object.orient;
  place();
}

/** The palette's Orient: Turn, with this section open. Opening the list is not a step. */
export function openOrient(): void {
  noteGroupToggle("objects", true);
  noteSubgroupToggle("object-pose", true);
  const rotate = document.querySelector<HTMLButtonElement>('#toolRail [data-tool="rotate"]');
  if (rotate && rotate.getAttribute("aria-pressed") !== "true") rotate.click();
  const objects = document.querySelector<HTMLDetailsElement>('[data-group="objects"]');
  if (objects) objects.open = true;
  const pose = document.querySelector<HTMLDetailsElement>("#objPoseGroup");
  if (pose) pose.open = true;
  document.querySelector("#orientSection")?.scrollIntoView({ block: "nearest" });
}
