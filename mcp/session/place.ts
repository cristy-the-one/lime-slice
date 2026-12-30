/**
 * model_place: a part's pose in its assembly, assemblies, and the frame reads that go with it.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 *
 * What model_place does to the assemblies (attach, a member's offset, the root's pose, joints, turns with their train,
 * reach, root, Couple gears, declared couplings, `objects`) is host-neutral (`src/assembly-edit.ts`), shared with the
 * window's recipe runs. This file reads the session into that module's world and writes back what it returns.
 */
import { frameWhere, placeNumbers } from "../../src/modeling/placing.ts";
import { posedBounds, relativePose, seatLift, thenPose, type Affine } from "../../src/model-space.ts";
import { boundsOf } from "../../src/mesh-place.ts";
import { linkEdit, placeEdit, placeManyEdit, type AssemblyEdit, type AssemblyPart, type AssemblyRefusal, type AssemblyWorld } from "../../src/assembly-edit.ts";
import { freshRows, memberFields, readAssemblies, rootOf, samePose, solveAssembly, turnsOnPlate, withBearings, withClosures, withCouplings, withFits, withSprings, type Assembly, type Member, type MemberExprs } from "../../src/assembly.ts";
import { type PlateObject, resolvePartRef, shownName } from "./shared.ts";
import { seatedSpringLength, springParamsOfTree } from "../../src/pose-springs.ts";
import { seatedSpringMeshAt as springMeshAt } from "./model.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse, type Refusal } from "../refusals.ts";
import { roundTo } from "../../src/values.ts";

/** A plate object as an assembly edit reads it. */
function partOf(obj: PlateObject): AssemblyPart {
  return { id: obj.id, name: shownName(obj.name), modelPose: obj.modelPose, ...(obj.frame ? { frame: obj.frame } : {}), tree: obj.tree };
}

/** The session as an assembly edit reads it; `self` may be a piece off the plate. */
function assemblyWorld(this: Session, self?: PlateObject): AssemblyWorld {
  return {
    assemblies: this.liveAssemblies(),
    parts: this.objects.map(partOf),
    params: this.params,
    pluginCode: (sha) => this.projectPlugins.get(sha),
    bearingUnwrap: this.bearingUnwrap,
    box: (id, pose, springLength) => {
      const part = self && id === self.id ? self : this.find(id);
      return part ? this.assembledBox(part, pose, springLength) : null;
    },
    centre: (id) => {
      const part = this.find(id);
      if (!part) return undefined;
      const source = part.solid?.positions.length ? part.solid.positions : part.source;
      if (source.length < 3) return undefined;
      const box = boundsOf(source), seat = part.solid?.positions.length ? 0 : part.seatMm;
      return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2 + seat];
    },
  };
}

/** The edit written to the session: its undo step first, then the assemblies, frames and poses; or its refusal. */
function applyAssemblyEdit(this: Session, result: AssemblyEdit | AssemblyRefusal, self?: PlateObject): Record<string, unknown> {
  if (!result.ok) return refuse(result.code, result.reason, undefined, result.next ? NEXT[result.next] : undefined);
  if (result.undo) this.remember(result.undo);
  if (result.assemblies) this.assemblies = result.assemblies;
  const target = (id: string) => (self && id === self.id ? self : this.find(id));
  for (const [id, frame] of result.frames) {
    const part = target(id);
    if (!part) continue;
    if (frame === "part") part.frame = "part";
    else delete part.frame;
  }
  for (const [id, pose] of result.poses) {
    const part = target(id);
    if (part) part.modelPose = pose;
  }
  if (result.dirty) this.autosaveDirty = true;
  return result.reply;
}

/** Join several parts at their current poses, validating the entire assembly before changing it. */
function modelPlaceMany(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  return this.applyAssemblyEdit(placeManyEdit(this.assemblyWorld(), input));
}

/** Link `child` onto `parent` as Pose's Link does: a free parent starts an assembly named after it. */
function assemblyLink(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  return this.applyAssemblyEdit(linkEdit(this.assemblyWorld(), input));
}

/** Attach the source root to the destination root, preserving both assembly trees and all current poses. */
function assemblyMerge(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  const assemblies = this.liveAssemblies();
  const resolve = (value: unknown) => assemblies.filter((row) => row.id === value || row.name === value);
  const from = resolve(input.from);
  const into = resolve(input.into);
  if (from.length !== 1 || into.length !== 1) return refuse("bad-assembly", "Give an unambiguous source and destination assembly name or id.");
  const source = from[0]!;
  const target = into[0]!;
  if (source.id === target.id) return refuse("bad-assembly", "Choose two different assemblies.");
  const sourceRoot = rootOf(source);
  const targetRoot = rootOf(target);
  const sourcePart = sourceRoot && this.find(sourceRoot.object);
  const targetPart = targetRoot && this.find(targetRoot.object);
  if (!sourceRoot || !targetRoot || !sourcePart || !targetPart) return refuse("bad-assembly", "Both assemblies need a root on the plate.");
  const attached: Member = { object: sourceRoot.object, parent: targetRoot.object, ...memberFields(relativePose(targetPart.modelPose, sourcePart.modelPose)) };
  const joined = withCouplings({ ...target, members: [...target.members, ...source.members.map((member) => member.object === sourceRoot.object ? attached : member)] }, [...(target.couplings ?? []), ...(source.couplings ?? [])]);
  const looped = withClosures(joined, freshRows(target.closures, source.closures));
  const merged: Assembly = withFits(withBearings(withSprings(looped, freshRows(target.springs, source.springs)), freshRows(target.bearings, source.bearings)), [...(target.fits ?? []), ...(source.fits ?? [])]);
  this.assemblies = assemblies.filter((row) => row.id !== source.id).map((row) => row.id === target.id ? merged : row);
  return { ok: true, assembly: target.name, merged: source.name, objects: source.members.length, note: "Both assemblies keep their current poses and the destination assembly's name." };
}

/** Each plant object through the shared part resolver. A row that is not {object, at} is left for the plant check. */
function withPlantNames(objects: readonly { id: string; name: string }[], input: Record<string, unknown>): { input: Record<string, unknown> } | { refusal: Refusal } {
  const reach = input.reach;
  if (!reach || typeof reach !== "object" || Array.isArray(reach)) return { input };
  const listed = (reach as { plant?: unknown }).plant;
  if (!Array.isArray(listed)) return { input };
  const plant: unknown[] = [];
  for (const row of listed) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      plant.push(row);
      continue;
    }
    const named = (row as { object?: unknown }).object;
    if (typeof named !== "string" || named === "") {
      plant.push(row);
      continue;
    }
    const resolved = resolvePartRef(objects, named);
    if ("refusal" in resolved) return resolved;
    plant.push(resolved.id === named ? row : { ...(row as Record<string, unknown>), object: resolved.id });
  }
  return { input: { ...input, reach: { ...(reach as Record<string, unknown>), plant } } };
}

/**
 * --- Assemblies M4. Without `to`, the pose in model space, as before; for a member with a parent, its offset from
 * that parent. With `to`, an offset from that part's own frame, which makes this part a member: of `to`'s assembly,
 * or of a new one with `to` as its root. A number may be an expression; a member keeps its text and follows it. Joints,
 * angles, reach, root, gears and couple too: all of it in `src/assembly-edit.ts`.
 */
function modelPlace(this: Session, obj: PlateObject, input: Record<string, unknown>): Record<string, unknown> {
  const planted = withPlantNames(this.objects, input);
  if ("refusal" in planted) return planted.refusal;
  return this.applyAssemblyEdit(placeEdit(this.assemblyWorld(obj), partOf(obj), planted.input), obj);
}

/**
 * Three of model_place's numbers, each a number or an expression over the project's parameters. An absent one keeps
 * `values` and its text in `texts`; a number drops the text. `texts` is undefined when no number has one.
 */
function placeNumbersMethod(this: Session, input: Record<string, unknown>, keys: [string, string, string], values: [number, number, number], texts?: MemberExprs["offset"]): { values: [number, number, number]; texts?: [string | null, string | null, string | null] } | { reason: string } {
  return placeNumbers(input, keys, values, this.params, texts);
}

/** Each member of `assembly` at its solved pose. Returns the members other than `except` that moved, with their boxes. */
function writeSolved(this: Session, assembly: Assembly, except: string, includeMoved = true): { moved?: Record<string, unknown>[] } {
  const solved = solveAssembly(assembly, (id) => this.find(id)?.modelPose, this.params);
  const changed: PlateObject[] = [];
  for (const row of assembly.members) {
    const obj = this.find(row.object);
    const pose = solved.poses.get(row.object);
    // A fixed root stands where it was put; a hinged root turns on the plate and is written with the others.
    if (!obj || !pose || (row.parent === null && !turnsOnPlate(row))) continue;
    if (!samePose(pose, obj.modelPose) && row.object !== except) changed.push(obj);
    obj.modelPose = pose;
  }
  if (!includeMoved) return {};
  // The boxes after every pose is written: a seated spring's box depends on where both its seat parts stand.
  const moved = changed.map((obj) => {
    const box = this.assembledBox(obj);
    return { object: obj.id, name: shownName(obj.name), ...(box ? { assembledMm: box } : {}) };
  });
  return moved.length ? { moved } : {};
}

/** The session's assemblies against the objects on the plate: a removed member is dropped and its children re-seated (D10). */
function liveAssemblies(this: Session): Assembly[] {
  this.assemblies = readAssemblies(this.assemblies, this.objects);
  return this.assemblies;
}

function newAssemblyId(this: Session): string {
  for (let n = 1; ; n += 1) if (!this.assemblies.some((row) => row.id === `asm_${n}`)) return `asm_${n}`;
}

/**
 * --- Assemblies M4. A refusal of a part away from model space's origin says which frame its numbers were read in,
 * the frame the reads answer in too (`src/modeling/placing.ts`, shared with the app's recipe calls).
 */
function frameWhereMethod(this: Session, obj: PlateObject): string {
  return frameWhere(obj.modelPose, obj.frame);
}

/**
 * The part's box in model space, where Model draws it: its solid (or else its plate mesh) under `pose` (its model pose
 * when none is given), to 0.01 mm. A seated spring's box is its mesh at the length it stands at (between its seats, at
 * its stop when blocked, at its free length when free), the length drawings, checks and exports use, not its
 * print-length solid's: `springLength` gives that length (null: not a seated spring), else it is read from the session's
 * assemblies where the parts stand now. plate_list, model_place's rows and model_params' moved rows all read it here.
 */
function assembledBox(this: Session, obj: PlateObject, pose: Affine = obj.modelPose, springLength?: number | null): { min: number[]; max: number[] } | null {
  const length = springLength !== undefined
    ? springLength
    : seatedSpringLength(this.assemblies, obj.id, (id) => this.find(id)?.modelPose, (id) => springParamsOfTree(this.find(id)?.tree));
  const spring = length !== null ? springMeshAt(obj.tree, length) : null;
  const box = spring
    ? posedBounds(spring, pose)
    : obj.solid && obj.solid.positions.length >= 9
    ? posedBounds(obj.solid.positions, pose)
    : posedBounds(obj.source, thenPose(seatLift(obj.seatMm), pose));
  if (!box) return null;
  return { min: box.min.map((v: number) => roundTo(v, 2)), max: box.max.map((v: number) => roundTo(v, 2)) };
}

/** The methods this module adds to Session. */
export const placeMethods = {
  assemblyLink,
  assemblyMerge,
  assemblyWorld,
  applyAssemblyEdit,
  modelPlaceMany,
  modelPlace,
  placeNumbers: placeNumbersMethod,
  writeSolved,
  liveAssemblies,
  newAssemblyId,
  frameWhere: frameWhereMethod,
  assembledBox,
};
