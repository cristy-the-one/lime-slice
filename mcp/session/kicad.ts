/**
 * model_check {object, kicad:{footprint | pads, kind}} (docs/plan-kicad-parts.md, section 8, milestone 7): the part, or
 * its whole assembly at the poses every export writes, read against KiCad's frame and a footprint's pads, courtyard
 * and model entry. It reports and moves nothing; a mismatch it can explain names the model_place call that fixes it.
 * The checks themselves are `src/kicad-check.ts`; the footprint reader, with R8's y negation, `src/kicad-footprint.ts`.
 * A recipe's `//! kicad:` and `//! footprint:` header lines run the same check on what the run built.
 */
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

import { assemblyOf } from "../../src/assembly.ts";
import { kicadCheck, type KicadMember } from "../../src/kicad-check.ts";
import { FOOTPRINT_MAX_BYTES, readFootprint, typedPads, type FootprintKind, type KicadFootprint, type KicadPad } from "../../src/kicad-footprint.ts";
import { IDENTITY_POSE, seatLift, thenPose } from "../../src/model-space.ts";
import { partColourOf } from "../../src/part-colour.ts";
import { ProtocolError } from "../engine.ts";
import { REFUSAL_CODES, refuse, type RefusalCode } from "../refusals.ts";
import { resolveReadAsync } from "../workspace.ts";
import { ensureMeshes } from "./mesh-end.ts";
import { posedPositions, shownName, type PlateObject } from "./shared.ts";
import type { Session } from "../session.ts";

/** The fields `kicad` takes. */
const KICAD_KEYS = new Set(["footprint", "pads", "kind"]);

/** `//! kicad: smd|tht` in a recipe: the kind, a refusal sentence for any other word, or null when there is no line. */
export function kicadHeader(source: string): { kind: FootprintKind; footprint?: string } | { reason: string } | null {
  const line = /^\s*\/\/!\s*kicad:\s*(.*?)\s*$/m.exec(source);
  if (!line) return null;
  const word = (line[1] ?? "").toLowerCase();
  if (word !== "smd" && word !== "tht") return { reason: `//! kicad: takes smd or tht, not "${line[1]}".` };
  const footprint = /^\s*\/\/!\s*footprint:\s*(.*?)\s*$/m.exec(source)?.[1];
  return { kind: word, ...(footprint ? { footprint } : {}) };
}

/** A footprint file read from disk, or why it cannot be. */
async function footprintFile(path: string): Promise<{ footprint: KicadFootprint; file: string } | { reason: string }> {
  let full: string;
  try {
    full = await resolveReadAsync(path, "footprint");
  } catch (err) {
    return { reason: err instanceof ProtocolError ? err.message : String(err) };
  }
  const size = (await stat(full)).size;
  if (size > FOOTPRINT_MAX_BYTES) return readFootprint("", size) as { reason: string };
  const read = readFootprint(await readFile(full, "utf8"), size);
  return "reason" in read ? read : { footprint: read, file: basename(full) };
}

/** A part's triangles where Model, Pose and every export put it: its solid's (or its plate mesh on its seat) under its pose. */
function placedMesh(part: PlateObject): Float32Array | null {
  const solid = !!part.solid && part.solid.positions.length >= 9;
  const positions = solid ? part.solid!.positions : part.source;
  if (positions.length < 9) return null;
  return posedPositions(positions, solid ? part.modelPose : thenPose(seatLift(part.seatMm), part.modelPose));
}

/**
 * The check on `obj` (its whole assembly when it is in one) or on `parts` (a recipe's free parts, checked together).
 * `spec` is model_check's `kicad` object.
 */
async function kicadModelCheck(this: Session, obj: PlateObject, spec: unknown, parts?: readonly PlateObject[]): Promise<Record<string, unknown>> {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return refuse("bad-argument", "kicad is {footprint} (a .kicad_mod path), or {pads, kind}, or {} for the checks that need no footprint.");
  const raw = spec as Record<string, unknown>;
  const extra = Object.keys(raw).filter((key) => !KICAD_KEYS.has(key));
  if (extra.length) return refuse("bad-argument", `kicad takes footprint, pads and kind, not ${extra.join(", ")}.`);
  if (raw.kind !== undefined && raw.kind !== "smd" && raw.kind !== "tht") return refuse("bad-argument", "kind is smd or tht.");
  if (raw.footprint !== undefined && raw.pads !== undefined) return refuse("conflicting-arguments", "Give footprint or pads, not both: a footprint's own pads are read from its file.");
  let footprint: KicadFootprint | null = null;
  let file: string | undefined;
  let pads: KicadPad[] | undefined;
  if (raw.footprint !== undefined) {
    if (typeof raw.footprint !== "string" || !raw.footprint.trim()) return refuse("bad-argument", "footprint is the path of a .kicad_mod file.");
    const read = await footprintFile(raw.footprint.trim());
    if ("reason" in read) return refuse("unreadable", read.reason);
    footprint = read.footprint;
    file = read.file;
  } else if (raw.pads !== undefined) {
    const typed = typedPads(raw.pads);
    if ("reason" in typed) return refuse("bad-argument", typed.reason);
    pads = typed;
  }

  // The model: the assembly at its poses (as interference and every export read it), or the parts given, or the part.
  const assembly = parts ? undefined : assemblyOf(this.liveAssemblies(), obj.id);
  const held = parts ?? (assembly ? assembly.members.map((row) => this.find(row.object)).filter((part): part is PlateObject => !!part) : [obj]);
  if (held.some((part) => this.meshPending.has(part.id))) {
    const why = await ensureMeshes(this);
    if (why) return refuse("model-unavailable", why);
  }
  const members: KicadMember[] = [];
  for (const [index, part] of held.entries()) {
    const positions = placedMesh(part);
    if (!positions) continue;
    const colour = partColourOf({ part: part.color, index });
    members.push({ object: part.id, name: shownName(part.name), positions, bboxMm: this.assembledBox(part), colour: colour.colour, colourFrom: colour.from });
  }
  if (!members.length) return refuse("solid-unreadable", "This part has no mesh to check.");
  const root = assembly ? this.find(assembly.members.find((row) => row.parent === null)?.object ?? "") : held.length === 1 ? held[0] : undefined;
  const { reply } = kicadCheck({
    members,
    kind: (raw.kind as FootprintKind | undefined) ?? null,
    footprint,
    ...(file ? { footprintFile: file } : {}),
    ...(pads ? { pads } : {}),
    placeTarget: root ? { name: shownName(root.name), pose: root.modelPose ?? IDENTITY_POSE } : null,
  });
  const notes: string[] = [];
  if (!assembly && held.length === 1 && root && root.modelPose && !isPlainPose(root.modelPose)) notes.push("This part is checked where it stands in design space (its model pose), as export {scope:\"assembly\"} and plate-assembled write it; export {scope:\"part\"} writes it in its own frame instead, which a setOrigin step moves.");
  if (assembly) notes.push(`Checked: the assembly ${assembly.name}, every member at its assembled pose, the frame its STEP is written in.`);
  notes.push("The check reports; nothing was moved.");
  return { ok: true, object: obj.id, ...(assembly ? { assembly: assembly.name } : {}), ...(parts && parts.length > 1 ? { parts: parts.map((part) => part.id) } : {}), ...reply, note: [typeof reply.note === "string" ? reply.note : "", ...notes].filter(Boolean).join(" ") };
}

function isPlainPose(pose: { m: readonly number[]; t: readonly number[] }): boolean {
  return pose.t.every((v) => v === 0) && pose.m.every((v, i) => v === (i % 4 === 0 ? 1 : 0));
}

/**
 * After a recipe run, the check its `//! kicad:` header asks for, on what the run built: the assembly of `object` when
 * it is in one, else every part the run made. Pads come from `//! footprint:`, else from a param named `pads`.
 * Null when the source has no `//! kicad:` line.
 */
async function recipeKicad(this: Session, source: string, object: string | undefined, made: readonly string[], params: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const header = kicadHeader(source);
  if (!header) return null;
  if ("reason" in header) return refuse("bad-argument", header.reason);
  const obj = object ? this.find(object) : undefined;
  if (!obj) return refuse("no-object", "The run built no part to check.");
  const spec: Record<string, unknown> = { kind: header.kind };
  if (header.footprint) spec.footprint = header.footprint;
  else if (params.pads !== undefined) {
    let pads = params.pads;
    if (typeof pads === "string") {
      try {
        pads = JSON.parse(pads);
      } catch {
        return refuse("bad-argument", "The param pads is not a list of pads: [{number, x, y, w, h}], in the footprint's own numbers.");
      }
    }
    spec.pads = pads;
  }
  const inAssembly = !!assemblyOf(this.liveAssemblies(), obj.id);
  const madeParts = made.map((id) => this.find(id)).filter((part): part is PlateObject => !!part);
  const checked = await kicadModelCheck.call(this, obj, spec, inAssembly || madeParts.length <= 1 ? undefined : madeParts);
  if (checked.ok === false) {
    // The check's own refusal, code and all: a footprint that cannot be read is said in the run's reply.
    const code = typeof checked.code === "string" && Object.hasOwn(REFUSAL_CODES, checked.code) ? (checked.code as RefusalCode) : "bad-argument";
    return refuse(code, String(checked.reason ?? "The KiCad check could not run."));
  }
  const { ok: _ok, ...rest } = checked;
  return rest;
}

export const kicadMethods = { kicadModelCheck, recipeKicad };
