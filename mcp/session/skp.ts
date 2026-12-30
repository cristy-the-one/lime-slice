/**
 * SketchUp files over MCP (docs/plan-skp-import.md, milestone 3, D10): `mesh_import {path: "x.skp"}`.
 *
 * The engine reads the file as a job on a thread of its own (`lime_slice_core::skp_job_*`), the same job the window's
 * File > Add to plate runs, so the parts, their names, the Don't print flags and the counts are the window's. Each part
 * lands as an STL object, as in the window: named as the engine names it (made unique against the plate), in the first
 * clear shelf slot (`parkClear`, the window's `addedParts`), a part that encloses nothing with Don't print set. The
 * whole add is one plate step, so `plate_undo` takes every part back. The Tandem mirror carries the parts to an open
 * window as it carries any STL object.
 *
 * The read follows the call's cancel (a client's cancel, or `slice_cancel` on the job a long read became): the engine's
 * walk stops at its next definition and nothing lands.
 */
import { base64ToBytes } from "../../src/base64.ts";
import { ID_MATRIX } from "../../src/mesh-place.ts";
import { parkClear, unusedName } from "../../src/plate.ts";
import { skpNote, skpProgressText, type SkpImportReply, type SkpNotePart, type SkpStep } from "../../src/skp-note.ts";
import { NO_SKP_READER, ProtocolError } from "../engine.ts";
import { refuse } from "../refusals.ts";
import type { Session } from "../session.ts";
import { type PlateObject, STEP, shownName } from "./shared.ts";

/** How often the read is asked how it is going. */
const POLL_MS = 40;

/** What the engine's job answers. */
type Poll =
  | { state: "running"; progress?: SkpStep | null }
  | { state: "done"; import: SkpImportReply }
  | { state: "error"; code?: string; error?: string; placed?: number; limit?: number; looseLines?: number };

export interface SkpImportOptions {
  /** One object per top-level group or component; false gives one object. Absent is true. */
  pieces?: boolean;
  /** Bring in items on hidden tags too. */
  hiddenTags?: boolean;
}

/** How far a step is, for the job's wait: reading is the first half, building parts the rest. */
function fraction(step: SkpStep | null | undefined): number {
  if (!step) return 0.02;
  if (step.step === "reading") return 0.02 + 0.48 * (step.total > 0 ? Math.min(1, step.current / step.total) : 0);
  return 0.5 + 0.45 * (step.parts > 0 ? Math.min(1, step.part / step.parts) : 0);
}

/** The engine's refusal as the MCP's: its code, its sentence, and its numbers. */
function refusal(reply: Extract<Poll, { state: "error" }>, file: string): Record<string, unknown> {
  const reason = reply.error || `${file} could not be read.`;
  switch (reply.code) {
    case "too-many-triangles":
      return refuse("too-many-triangles", reason, { placed: reply.placed, limit: reply.limit });
    case "no-faces":
      return refuse("no-faces", reason, { looseLines: reply.looseLines ?? 0 });
    case "cancelled":
      return refuse("cancelled", "Reading the SketchUp file was cancelled. Nothing was added.");
    case "unreadable":
    case "bad-request":
      return refuse("unreadable", reason);
    case "engine-old":
      throw new ProtocolError(NO_SKP_READER);
    default:
      return refuse("job-failed", reason);
  }
}

/** Read `fileName`'s bytes in the engine and land its parts, or refuse and change nothing. */
export async function skpImport(session: Session, fileName: string, bytes: Uint8Array, options: SkpImportOptions): Promise<Record<string, unknown>> {
  const engine = session.engine;
  if (!engine.skpStart || !engine.skpPoll || !engine.skpCancel) throw new ProtocolError(NO_SKP_READER);
  const signal = session.callContext.getStore()?.signal;
  session.noteStage(skpProgressText(fileName, null), fraction(null));
  const body = { filename: fileName, ...(options.pieces === false ? { pieces: false } : {}), ...(options.hiddenTags ? { hiddenTags: true } : {}) };
  const started = JSON.parse(await session.ask(engine.skpStart(JSON.stringify(body), bytes))) as { id?: number } & Partial<Extract<Poll, { state: "error" }>>;
  if (typeof started.id !== "number") return refusal({ state: "error", code: started.code ?? "unreadable", error: started.error }, fileName);
  const id = String(started.id);
  let cancelSent = false;
  let read: SkpImportReply | null = null;
  for (;;) {
    if (signal?.aborted && !cancelSent) {
      cancelSent = true;
      await session.ask(engine.skpCancel(id));
    }
    const reply = JSON.parse(await session.ask(engine.skpPoll(id))) as Poll;
    if (reply.state === "error") return refusal(reply, fileName);
    if (reply.state === "done") {
      read = reply.import;
      break;
    }
    session.noteStage(skpProgressText(fileName, reply.progress), fraction(reply.progress));
    await session.pause(POLL_MS);
  }
  // A read that ended as the cancel arrived lands nothing either.
  if (signal?.aborted) return refusal({ state: "error", code: "cancelled" }, fileName);

  session.noteStage("Placing the parts", 0.96);
  const parts: { part: SkpImportReply["parts"][number]; bytes: Uint8Array; source: Float32Array; triangles: number; seatMm: number }[] = [];
  for (const part of read.parts) {
    const stl = base64ToBytes(part.stlB64);
    if (!stl) return refuse("unreadable", `${fileName} could not be read: a part came back empty.`);
    // Each part is read as an STL file is, as in the window: its points keep X and Y, and its seat on Z = 0 is kept
    // for model space, so Pose shows the parts where SketchUp placed them (D5).
    parts.push({ part, bytes: stl, ...(await session.preview(`${part.name}.stl`, stl, STEP)) });
  }
  if (parts.length === 0) return refuse("no-faces", "This SketchUp file has no faces to print.", { looseLines: read.leftOut.looseLines });
  if (signal?.aborted) return refusal({ state: "error", code: "cancelled" }, fileName);

  session.remember("Add SketchUp file");
  const printer = session.printer();
  const taken = new Set(session.objects.map((obj) => obj.name));
  const made: PlateObject[] = [];
  for (const { part, bytes: stl, source, triangles, seatMm } of parts) {
    const name = taken.has(part.name) ? unusedName(taken, part.name, 2) : part.name;
    taken.add(name);
    const obj = session.addObject({
      name,
      fileName: `${part.name}.stl`,
      bytes: stl,
      source,
      triangles,
      orient: [...ID_MATRIX],
      scale: 1,
      centered: true,
      offset: { x: 0, y: 0, z: 0 },
      seatMm,
      ...(part.enclosesNothing ? { dontPrint: true as const } : {}),
      ...(part.color ? { color: part.color } : {}),
    });
    // The first clear shelf slot after the objects before it, as the window's Add to plate puts them.
    const others = session.objects.filter((other) => other.id !== obj.id);
    const spot = parkClear(session.asBed(obj), others.map((other) => session.asBed(other)), printer.bedX, printer.bedY);
    obj.centered = spot.centered;
    obj.offset = { ...spot.offset };
    made.push(obj);
  }
  session.selected = made[0]!.id;

  const rows: SkpNotePart[] = made.map((obj, at) => {
    const part = parts[at]!.part;
    return { name: shownName(obj.name), triangles: part.triangles, openEdges: part.openEdges, turnedFaces: part.turnedFaces, unturnablePieces: part.unturnablePieces, dontPrint: obj.dontPrint === true };
  });
  const note = skpNote(fileName, read, rows, "mcp");
  const left = read.leftOut;
  return {
    ok: true,
    object: made[0]!.id,
    file: fileName,
    sketchup: read.sketchup,
    ...(read.units ? { units: read.units } : {}),
    objects: made.map((obj, at) => {
      const part = parts[at]!.part;
      const box = session.placed(obj).bounds;
      return {
        object: obj.id,
        name: shownName(obj.name),
        triangles: obj.triangles,
        openEdges: part.openEdges,
        ...(part.turnedFaces > 0 ? { turnedFaces: part.turnedFaces } : {}),
        ...(part.unturnablePieces > 0 ? { unturnablePieces: part.unturnablePieces } : {}),
        ...(obj.dontPrint ? { dontPrint: true } : {}),
        ...(obj.color ? { color: obj.color } : {}),
        bboxMm: { min: box.min, max: box.max },
      };
    }),
    partsInFile: read.partsInFile,
    joined: read.joined,
    placedTriangles: read.placedTriangles,
    turnedFaces: read.turnedFaces,
    dontPrint: rows.filter((row) => row.dontPrint).map((row) => row.name),
    leftOut: { hidden: left.hidden, hiddenTags: left.hiddenTags, looseLines: left.looseLines, backSides: left.backSides, images: left.images, textures: left.textures },
    materials: read.materials,
    ...(read.unreadRootEntities > 0 ? { unreadRootEntities: read.unreadRootEntities } : {}),
    label: "Add SketchUp file",
    note: note.text,
  };
}
