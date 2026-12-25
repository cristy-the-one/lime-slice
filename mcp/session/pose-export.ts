/**
 * Pose export over MCP (docs/plan-pose-export.md, D6):
 * pose_export {assembly, format, frame?, animation?, path?, chordMm?, step?, stl?}
 * Writes STEP (AP242 assembly tree or 7.0 flat), glTF 2.0 binary (.glb, optionally animated),
 * 3MF assembly, STL (one file or ZIP per member), OBJ + MTL, or Pose sheet (.json) at the
 * current pose or at a sampled animation frame without mutating the assembly or print layout.
 */
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { assemblyOf, type Assembly } from "../../src/assembly.ts";
import { IDENTITY_POSE, posedBounds, seatLift, type Affine } from "../../src/model-space.ts";
import { exportFacts, nodeTreeOf } from "../../src/export-facts.ts";
import { placedMeshHash } from "../../src/mesh-place.ts";
import { gotoRequest } from "../../src/model-request.ts";
import { solidView } from "../../src/modeling/model-calls.ts";
import { animationRig, type AnimationPart, type AnimationResult, type FrameBearing } from "../../src/pose-anim.ts";
import {
  configLabel,
  encodePose3mf,
  encodePoseGlb,
  encodePoseObjMtl,
  encodePoseSheet,
  encodePoseStl,
  orderExportMembers,
  orderedPoseProblem,
  poseExportFileName,
  poseSheetSprings,
  SPRING_FORCE_NOTE,
  springExportLines,
  springGlbLine,
  type PoseExportConfig,
  type PoseExportFormat,
  type SpringExportRow,
  withoutHidden,
} from "../../src/pose-export.ts";
import { springParamsOfTree } from "../../src/pose-springs.ts";
import { exportBuildSteps } from "./together.ts";
import { bearingParamsOfTree, solveBearings } from "../../src/pose-bearings.ts";
import { bearingGhostMesh, type BearingParams } from "../../src/model-bearing.ts";
import { springExportReply, springExportNote } from "./history.ts";
import { springExportRowsOf, SpringSolids } from "./model.ts";
import { apiVerdict } from "../../src/recipe/api-level.ts";
import { explainNoMember, missingMember } from "../../src/anim-members.ts";
import { runAnimation } from "../animation-run.ts";
import { slugOf, type PluginHeader } from "../plugins.ts";
import { RecipeHost, recipeCrateDir } from "../recipe.ts";
import { NEXT, refuse } from "../refusals.ts";
import { openSheetRefusal } from "./sheet.ts";
import { SESSION_URL } from "../session-url.ts";
import { resolveWrite } from "../workspace.ts";
import { CHORD, posedPositions, shownName, type CallMeta, type PlateObject, type ToolHandler } from "./shared.ts";
import { paletteWarning, partColourOf, type ColourFrom } from "../../src/part-colour.ts";
import type { Session } from "../session.ts";

const VALID_FORMATS = new Set<PoseExportFormat>(["step", "glb", "3mf", "stl", "obj", "pose", "steps"]);

/** Assembly id, name, or a member handle. Empty falls back to the selection, then the only assembly. */
export function resolveTargetAssembly(session: Session, raw: unknown): Assembly | null {
  const live = session.liveAssemblies();
  if (!live.length) return null;
  if (typeof raw === "string" && raw.trim()) {
    const wanted = raw.trim();
    const byId = live.find((a) => a.id === wanted);
    if (byId) return byId;
    const byName = live.find((a) => a.name === wanted);
    if (byName) return byName;
    const lower = wanted.toLowerCase();
    const byNameCi = live.find((a) => a.name.toLowerCase() === lower);
    if (byNameCi) return byNameCi;
    const obj = session.find(wanted);
    if (obj) {
      const byMember = assemblyOf(live, obj.id);
      if (byMember) return byMember;
    }
    return null;
  }
  if (session.selected) {
    const bySelected = assemblyOf(live, session.selected);
    if (bySelected) return bySelected;
  }
  return live.length === 1 ? live[0]! : null;
}

function partKeyOf(session: Session, part: PlateObject, keyFallback: string): string {
  if (part.bytes.byteLength > 0) return session.placedHashOf(part);
  if (part.solid && part.solid.positions.length >= 9) return session.meshKeyOf(part.solid.positions);
  if (part.source.length >= 9) return placedMeshHash(session.meshKeyOf(part.source), part.seatMm);
  return keyFallback;
}

async function sampleNamedAnimation(
  session: Session,
  assembly: Assembly,
  animName: string,
  meta?: CallMeta,
): Promise<{ sampled: AnimationResult; title: string } | Record<string, unknown>> {
  const slug = slugOf(animName);
  const kept = session.animations.get(animName) ?? (slug ? session.animations.get(slug) : undefined);
  let source = "";
  let savedParams: Record<string, unknown> = {};
  let api: string | undefined;
  let header: PluginHeader | undefined;
  let title = animName;
  if (kept) {
    source = kept.source;
    savedParams = { ...kept.params };
    api = kept.api;
    header = session.animationHeader(kept.plugin ?? animName, kept.source);
    if (kept.assembly !== assembly.id) {
      for (const member of header?.["member-params"] ?? []) delete savedParams[member];
    }
  } else {
    const plugin = await session.pluginFile(animName);
    if ("reason" in plugin) {
      const available = [...session.animations.keys()].slice(0, 20);
      const hint = available.length ? ` Kept animations: ${available.join(", ")}.` : "";
      return refuse("no-draft", `No kept animation or animation plugin named "${animName}".${hint}`);
    }
    if (plugin.file.header.kind !== "animation") {
      return refuse("bad-argument", `"${animName}" is a recipe plugin, not an animation.`);
    }
    source = plugin.file.body;
    api = plugin.file.header.api;
    header = plugin.file.header;
    title = plugin.file.header.title || animName;
  }
  if (api) {
    const verdict = apiVerdict(api, session.crateLevels());
    if (!verdict.ok) return refuse(verdict.code, verdict.reason);
  }
  if (!session.recipeHost) {
    session.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  }
  const parts: AnimationPart[] = [];
  for (const member of assembly.members) {
    const row = session.find(member.object);
    if (!row) return refuse("bad-assembly", `Assembly member ${member.object} is missing.`);
    const solid = row.solid && row.solid.positions.length >= 9;
    const spring = springParamsOfTree(row.tree);
    const bearing = bearingParamsOfTree(row.tree);
    parts.push({
      object: row.id,
      name: row.name,
      positions: solid ? row.solid!.positions : posedPositions(row.source, seatLift(row.seatMm)),
      ...(solid ? { chordMm: Math.max(CHORD, row.stepTolerance || CHORD) } : {}),
      ...(spring ? { spring } : {}),
      ...(bearing ? { bearing } : {}),
    });
  }
  const rig = animationRig(assembly, parts);
  if (header) {
    const missing = missingMember(rig, header["member-params"], header["member-names"], header.params, savedParams);
    if (missing) return refuse("animation-refused", missing);
  }
  const result = await runAnimation(
    session.recipeHost,
    source,
    savedParams,
    assembly,
    (id) => session.find(id)?.modelPose,
    parts,
    {
      ...(header?.["member-optional"] ? { optional: header["member-optional"] } : {}),
      signal: meta?.signal,
      progress: (fraction, msg) => session.noteStage(msg || "animation", fraction),
    },
  );
  if (!result.ok) {
    return refuse("animation-refused", explainNoMember(result.reason, savedParams, rig));
  }
  return { sampled: result.result, title };
}

async function positionsForPart(session: Session, part: PlateObject, chordMm: number): Promise<Float32Array> {
  const hasSolid = !!(part.solid && part.solid.positions.length >= 9);
  const currentChord = part.stepTolerance || CHORD;
  if ((hasSolid || part.tree) && Math.abs(chordMm - currentChord) > 1e-6) {
    const tree = await session.opened(part);
    if (!("reason" in tree)) {
      const reply = await session.treeCall(gotoRequest(tree.key, tree.current, chordMm), "export");
      const view = solidView(reply);
      if (view && view.positions.length >= 9) return view.positions;
    }
  }
  if (hasSolid) return part.solid!.positions;
  return posedPositions(part.source, seatLift(part.seatMm));
}

async function poseExport(this: Session, input: Record<string, unknown>, meta?: CallMeta): Promise<Record<string, unknown>> {
  const assembly = resolveTargetAssembly(this, input.assembly);
  if (!assembly) {
    return refuse(
      "no-assembly",
      typeof input.assembly === "string"
        ? `No assembly matching "${input.assembly}" is on the plate.`
        : "Choose an assembly to export, or create one with model_place {to}.",
      undefined,
      NEXT.assembly,
    );
  }
  return writePoseAssembly.call(this, assembly, input, meta);
}

/** The pose writers, given an assembly that is already resolved. `poseOverride` replaces each member's modelPose. */
export async function writePoseAssembly(
  this: Session,
  assembly: Assembly,
  input: Record<string, unknown>,
  meta?: CallMeta,
  poseOverride?: ReadonlyMap<string, Affine>,
): Promise<Record<string, unknown>> {
  const format = typeof input.format === "string" ? (input.format as PoseExportFormat) : ("" as PoseExportFormat);
  if (!VALID_FORMATS.has(format)) {
    return refuse("bad-argument", "format must be one of step, glb, 3mf, stl, obj, pose, steps.");
  }
  // The build steps are of an assembly as it stands, not of a frame.
  if (format === "steps") {
    if (input.frame !== undefined || input.animation !== undefined) return refuse("bad-argument", "steps is the assembly as it stands: leave out frame and animation.");
    return exportBuildSteps(this, assembly, typeof input.path === "string" && input.path.trim() ? input.path.trim() : poseExportFileName(assembly.name, format, { kind: "now" }));
  }

  const stepMode = input.step === "flat" ? "flat" : "tree";
  const stlMode = input.stl === "each" ? "each" : "one";
  const chordMm = typeof input.chordMm === "number" ? input.chordMm : CHORD;
  if (!Number.isFinite(chordMm) || chordMm < 0.01 || chordMm > 1) {
    return refuse("bad-argument", "chordMm must be between 0.01 and 1 mm.");
  }

  // Optional frame: {animation, t}
  let exportAssembly: Assembly = assembly;
  let config: PoseExportConfig = { kind: "now" };
  let poseMap: ReadonlyMap<string, Affine> | undefined;
  let colorMap: ReadonlyMap<string, string> | undefined;
  let frameBearings: ReadonlyMap<string, FrameBearing> | undefined;
  let sampledCache: { name: string; sampled: AnimationResult; title: string } | null = null;

  if (input.frame !== undefined) {
    const rawFrame = input.frame as { animation?: unknown; t?: unknown } | null;
    if (!rawFrame || typeof rawFrame !== "object" || typeof rawFrame.animation !== "string" || typeof rawFrame.t !== "number" || !Number.isFinite(rawFrame.t)) {
      return refuse("bad-argument", "frame needs {animation, t} with a finite time t in seconds.");
    }
    if (rawFrame.t < 0) return refuse("bad-argument", "frame.t must be at least 0 seconds.");
    const ran = await sampleNamedAnimation(this, assembly, rawFrame.animation, meta);
    if ("ok" in ran) return ran;
    const { sampled, title } = ran as { sampled: AnimationResult; title: string };
    sampledCache = { name: rawFrame.animation, sampled, title };
    if (!sampled.frames.length) return refuse("animation-refused", "That animation produced no frames.");
    const maxT = sampled.durationS + 1 / sampled.fps;
    if (rawFrame.t > maxT + 1e-6) {
      return refuse("bad-argument", `frame.t (${rawFrame.t} s) is past the animation's duration (${sampled.durationS} s).`);
    }
    const idx = Math.min(sampled.frames.length - 1, Math.max(0, Math.round(rawFrame.t * sampled.fps)));
    const picked = sampled.frames[idx]!;
    exportAssembly = withoutHidden(picked.assembly, picked.hidden);
    poseMap = picked.poses;
    colorMap = picked.colors;
    frameBearings = picked.bearings;
    config = { kind: "frame", animation: title, frameIndex: idx, timeS: picked.time };
  }

  const poses = new Map<string, Affine>();
  const colors = new Map<string, string>();
  const colourFrom = new Map<string, ColourFrom>();
  for (let i = 0; i < exportAssembly.members.length; i += 1) {
    const member = exportAssembly.members[i]!;
    const part = this.find(member.object);
    if (!part) return refuse("bad-assembly", `Assembly member ${member.object} is missing.`);
    poses.set(member.object, poseOverride?.get(member.object) ?? poseMap?.get(member.object) ?? part.modelPose ?? IDENTITY_POSE);
    // docs/plan-kicad-parts.md D3: the exported frame's colour, then the part's own, then the palette by its place.
    const chosen = partColourOf({ animation: colorMap?.get(member.object), part: part.color, index: i });
    colors.set(member.object, chosen.colour);
    colourFrom.set(member.object, chosen.from);
  }
  // The parts on the palette, named once (section 3). Each part's colour and where it came from is in its `parts` row.
  const onPalette = input.scope === "part"
    ? []
    : exportAssembly.members.filter((member) => colourFrom.get(member.object) === "palette").map((member) => shownName(this.find(member.object)?.name ?? member.object));
  const colourWarning = paletteWarning(onPalette);
  const colourWarnings = colourWarning ? [{ reason: colourWarning }] : [];
  const withWarnings = (reply: Record<string, unknown>) => {
    const all = [...colourWarnings, ...(Array.isArray(reply.warnings) ? (reply.warnings as { reason: string }[]) : [])];
    return all.length ? { ...reply, warnings: all } : reply;
  };

  // --- Organic surfaces S4. A mesh export of an assembly with an open sheet stops on it, as the app's pose export does
  // (its MESH_FORMATS); STEP and the pose file carry the sheet as it is.
  if (format === "glb" || format === "3mf" || format === "stl" || format === "obj") {
    const members = new Set(exportAssembly.members.map((member) => member.object));
    const sheet = openSheetRefusal(this.objects.filter((obj) => members.has(obj.id)), `exported as ${format.toUpperCase()}`);
    if (sheet) return sheet;
  }
  const label = configLabel(config);
  const frameReply = config.kind === "frame" ? { frame: config.frameIndex + 1, timeS: config.timeS } : {};
  const defaultName = poseExportFileName(assembly.name, format, config, stlMode);
  const ext = format === "step" ? ".step"
    : format === "glb" ? ".glb"
    : format === "3mf" ? ".3mf"
    : format === "stl" ? (stlMode === "each" ? ".zip" : ".stl")
    : format === "obj" ? ".obj"
    : ".json";
  const targetName = typeof input.path === "string" && input.path.trim() ? input.path.trim() : defaultName;

  if (format === "step") {
    const rootMember = exportAssembly.members.find((m) => m.parent === null) ?? exportAssembly.members[0];
    const rootObj = rootMember ? this.find(rootMember.object) : undefined;
    if (!rootObj) return refuse("no-assembly", "This assembly has no part on the plate.", undefined, NEXT.assembly);
    const res = await this.exportAssemblyStep(rootObj, targetName, stepMode === "flat", {
      assembly: exportAssembly,
      poses,
      colors,
      colourFrom,
      sampled: input.frame !== undefined,
      ...(frameBearings ? { bearings: frameBearings } : {}),
    });
    if (res.ok !== true) return res;
    const distinctParts = typeof res.distinctParts === "number" ? res.distinctParts : exportAssembly.members.length;
    const membersCount = typeof res.solids === "number" ? res.solids : exportAssembly.members.length;
    const bytes = Number(res.bytes ?? 0);
    // Each part as written; a part export (one part in its own frame) shows no tree.
    const stepParts = (res.parts as Record<string, unknown>[]).map(({ object, name, colour, colourFrom: from, solids, bboxMm, lengthMm }) => ({
      object, name, colour, colourFrom: from, ...(solids !== undefined ? { solids } : {}), bboxMm, ...(lengthMm !== undefined ? { lengthMm } : {}),
    }));
    return withWarnings({
      ok: true,
      path: res.path,
      format: "step",
      step: stepMode,
      bytes,
      assembly: assembly.name,
      configuration: label,
      ...frameReply,
      members: membersCount,
      distinctParts,
      units: res.units,
      bboxMm: res.bboxMm,
      minZMm: res.minZMm,
      onMinZ: res.onMinZ,
      parts: stepParts,
      ...(input.scope === "part" ? {} : { tree: res.tree }),
      colours: res.colours,
      ...(res.uncolouredSolids !== undefined ? { uncolouredSolids: res.uncolouredSolids } : {}),
      ...(res.overridingStyles !== undefined ? { overridingStyles: res.overridingStyles } : {}),
      ...(Array.isArray(res.warnings) ? { warnings: res.warnings } : {}),
      ...(Array.isArray(res.springs) ? { springs: res.springs } : {}),
      ...(Array.isArray(res.bearings) ? { bearings: res.bearings } : {}),
      note: `Wrote ${assembly.name} (${label}) as STEP (${stepMode === "flat" ? "flat" : "AP242 assembly tree"}): ${membersCount} members, ${distinctParts} ${distinctParts === 1 ? "part" : "parts"} (${bytes} bytes).${Array.isArray(res.springs) ? springExportNote(this, springExportRowsOf(this, exportAssembly, (id) => poses.get(id))) : ""}`,
    });
  }

  const outPath = resolveWrite(targetName, ext);

  // Seated springs at the length their seats give them in this configuration (docs/plan-spring.md S5). An animated glTF
  // holds each at its "now" length in every frame: glTF moves parts rigidly.
  const animatedGlb = format === "glb" && typeof input.animation === "string" && input.animation.trim() !== "";
  const springRows = animatedGlb
    ? springExportRowsOf(this, assembly, (id) => this.find(id)?.modelPose ?? IDENTITY_POSE)
    : springExportRowsOf(this, exportAssembly, (id) => poses.get(id));
  if (!animatedGlb) {
    for (const row of springRows.values()) poses.set(row.solved.spring, row.solved.worldPose);
  }
  const springs = new SpringSolids(this, new Map());
  try {
    const written = await writePoseFile.call(this, {
      assembly, exportAssembly, input, meta, format, stlMode, chordMm, config, label, frameReply, outPath, poses, colors, colourFrom, sampledCache, springRows, springs, frameBearings,
    });
    // The formats that carry colour (glb, 3mf, obj) name the parts on the palette; stl and the pose sheet hold none.
    return written.ok === true && (format === "glb" || format === "3mf" || format === "obj") ? withWarnings(written) : written;
  } finally {
    await springs.close();
  }
}

interface PoseFileJob {
  assembly: Assembly;
  exportAssembly: Assembly;
  input: Record<string, unknown>;
  meta: CallMeta | undefined;
  format: PoseExportFormat;
  stlMode: "one" | "each";
  chordMm: number;
  config: PoseExportConfig;
  label: string;
  frameReply: Record<string, unknown>;
  outPath: string;
  poses: Map<string, Affine>;
  colors: Map<string, string>;
  colourFrom: Map<string, ColourFrom>;
  sampledCache: { name: string; sampled: AnimationResult; title: string } | null;
  springRows: ReadonlyMap<string, SpringExportRow>;
  springs: SpringSolids;
  frameBearings?: ReadonlyMap<string, FrameBearing>;
}

/** The mesh writers and the pose sheet, with the call's spring solids open (closed by the caller). */
async function writePoseFile(this: Session, job: PoseFileJob): Promise<Record<string, unknown>> {
  const { assembly, exportAssembly, input, meta, format, stlMode, chordMm, config, label, frameReply, outPath, poses, colors, sampledCache, springRows, springs, frameBearings } = job;
  const names = (id: string) => shownName(this.find(id)?.name ?? id);
  const springReply = springExportReply(this, springRows);
  const springNote = springExportNote(this, springRows);
  const bearingOf = (id: string) => bearingParamsOfTree(this.find(id)?.tree);
  const bearingRows = new Map<string, { params: BearingParams; phase: number; cageAngleDeg: number }>();
  if (exportAssembly.bearings?.length) {
    if (frameBearings?.size) {
      for (const seat of exportAssembly.bearings) {
        const fb = frameBearings.get(seat.bearing);
        const params = bearingOf(seat.bearing);
        if (fb && params) bearingRows.set(seat.bearing, { params, phase: params.phase + fb.cageAngleDeg, cageAngleDeg: fb.cageAngleDeg });
      }
    } else {
      for (const sb of solveBearings(exportAssembly, (id) => poses.get(id), bearingOf, names, new Map(this.bearingUnwrap))) {
        bearingRows.set(sb.bearing, { params: sb.params, phase: sb.params.phase + sb.cageAngleDeg, cageAngleDeg: sb.cageAngleDeg });
      }
    }
  }
  const bearingReply = bearingRows.size
    ? { bearings: [...bearingRows].map(([object, b]) => ({ object, name: names(object), phase: Math.round(b.phase * 1000) / 1000, cageAngleDeg: Math.round(b.cageAngleDeg * 1000) / 1000 })) }
    : {};

  const keyFor = (id: string): string => {
    const spring = springRows.get(id);
    if (spring) return spring.key;
    const brg = bearingRows.get(id);
    if (brg) return `bearing:${id}:${brg.phase.toFixed(3)}`;
    const part = this.find(id);
    return part ? partKeyOf(this, part, part.id) : id;
  };

  const meshByKey = new Map<string, Float32Array>();
  if (format !== "pose") {
    for (const member of exportAssembly.members) {
      const part = this.find(member.object)!;
      const key = keyFor(part.id);
      if (meshByKey.has(key)) continue;
      // "The mesh formats use the kernel mesh of that build" (plan section 5): a refusal stops the export with its reason.
      const spring = springRows.get(part.id);
      if (spring) {
        const built = await springs.exported(spring, chordMm, shownName(part.name));
        if ("reason" in built) return refuse("kernel-refused", built.reason);
        meshByKey.set(key, built.positions);
        continue;
      }
      const brg = bearingRows.get(part.id);
      if (brg) {
        meshByKey.set(key, bearingGhostMesh({ ...brg.params, phase: brg.phase }));
        continue;
      }
      const positions = await positionsForPart(this, part, chordMm);
      if (positions.length < 9) {
        return refuse("bad-assembly", `${shownName(part.name)} has no triangles to export.`);
      }
      meshByKey.set(key, positions);
    }
  }

  const ordered = orderExportMembers(
    exportAssembly,
    (id) => this.find(id)?.name ?? id,
    keyFor,
    (id) => meshByKey.get(keyFor(id)) ?? new Float32Array(0),
    (id) => poses.get(id),
    (id) => colors.get(id),
    (id) => this.find(id)?.glass === true,
  );
  if (!ordered.members.length) return refuse("no-assembly", "This assembly has no part on the plate.", undefined, NEXT.assembly);

  const poseProblem = orderedPoseProblem(ordered);
  if (poseProblem) return refuse("bad-placement", poseProblem);

  // What the mesh file holds (docs/plan-kicad-parts.md, section 4): each member's box from the triangles written, at
  // its pose, in millimetres with Z up (a glb's root node then scales to metres and turns to Y up), and its colour
  // where the format carries one. A part export is one part in its own frame: no tree to show.
  const colouredFormat = format === "glb" || format === "3mf" || format === "obj";
  const facts = exportFacts(ordered.members.map((row) => {
    const box = posedBounds(ordered.parts[row.partIndex]?.positions ?? new Float32Array(0), row.pose);
    return {
      object: row.object,
      name: row.name,
      ...(colouredFormat && row.color ? { colour: row.color, colourFrom: job.colourFrom.get(row.object) ?? ("call" as const) } : {}),
      bboxMm: box ? { min: [...box.min] as [number, number, number], max: [...box.max] as [number, number, number] } : null,
    };
  }), format === "glb" ? "m" : "mm");
  const factsReply = {
    units: facts.units,
    bboxMm: facts.bboxMm,
    minZMm: facts.minZMm,
    onMinZ: facts.onMinZ,
    parts: facts.parts,
    ...(format === "glb" && input.scope !== "part" ? { tree: nodeTreeOf(ordered.assemblyName, ordered.members) } : {}),
    ...(format === "glb" ? { axes: "The numbers are millimetres with Z up; the file's root node scales them to metres and turns Z up to Y up." } : {}),
  };

  if (format === "pose") {
    const sheetSprings = springRows.size ? poseSheetSprings(springRows.values(), names) : undefined;
    const bytes = encodePoseSheet(ordered, config, sheetSprings, springExportLines(springRows.values(), names));
    writeFileSync(outPath, bytes);
    return {
      ok: true,
      path: outPath,
      format: "pose",
      bytes: bytes.byteLength,
      assembly: assembly.name,
      configuration: label,
      ...frameReply,
      members: ordered.members.length,
      distinctParts: ordered.parts.length,
      ...springReply,
      ...bearingReply,
      note: `Wrote ${assembly.name} (${label}) pose sheet: ${ordered.members.length} members (${bytes.byteLength} bytes).${springNote}${springRows.size ? ` ${SPRING_FORCE_NOTE}` : ""}`,
    };
  }

  if (format === "glb") {
    let glbAnimSpec: { name: string; sampled: AnimationResult } | undefined;
    if (typeof input.animation === "string" && input.animation.trim()) {
      const animName = input.animation.trim();
      if (sampledCache && sampledCache.name === animName) {
        glbAnimSpec = { name: sampledCache.title, sampled: sampledCache.sampled };
      } else {
        const ran = await sampleNamedAnimation(this, assembly, animName, meta);
        if ("ok" in ran) return ran;
        const { sampled, title } = ran as { sampled: AnimationResult; title: string };
        glbAnimSpec = { name: title, sampled };
      }
    }
    if (glbAnimSpec) {
      const animPoseProblem = orderedPoseProblem(ordered, glbAnimSpec);
      if (animPoseProblem) return refuse("bad-placement", animPoseProblem);
    }
    const bytes = encodePoseGlb(ordered, glbAnimSpec);
    writeFileSync(outPath, bytes);
    const animInfo = glbAnimSpec ? { name: glbAnimSpec.name, frames: glbAnimSpec.sampled.frames.length, durationS: glbAnimSpec.sampled.durationS, fps: glbAnimSpec.sampled.fps } : undefined;
    const animNote = animInfo ? `, animated (${animInfo.frames} frames)` : "";
    const springGlbNote = animInfo && springRows.size > 0
      ? [springGlbLine(springRows.values(), names), ...springExportLines(springRows.values(), names)].map((line) => ` ${line}`).join("")
      : springNote;
    return {
      ok: true,
      path: outPath,
      format: "glb",
      bytes: bytes.byteLength,
      assembly: assembly.name,
      configuration: label,
      ...frameReply,
      members: ordered.members.length,
      distinctParts: ordered.parts.length,
      ...factsReply,
      ...(animInfo ? { animation: animInfo } : {}),
      ...springReply,
      ...bearingReply,
      note: `Wrote ${assembly.name} (${label}) as glTF binary: ${ordered.members.length} members, ${ordered.parts.length} ${ordered.parts.length === 1 ? "part" : "parts"}${animNote} (${bytes.byteLength} bytes).${springGlbNote}`,
    };
  }

  if (format === "3mf") {
    const bytes = encodePose3mf(ordered);
    writeFileSync(outPath, bytes);
    return {
      ok: true,
      path: outPath,
      format: "3mf",
      bytes: bytes.byteLength,
      assembly: assembly.name,
      configuration: label,
      ...frameReply,
      members: ordered.members.length,
      distinctParts: ordered.parts.length,
      ...factsReply,
      ...springReply,
      ...bearingReply,
      note: `Wrote ${assembly.name} (${label}) as 3MF assembly: ${ordered.members.length} members, ${ordered.parts.length} ${ordered.parts.length === 1 ? "part" : "parts"} (${bytes.byteLength} bytes).${springNote}`,
    };
  }

  if (format === "stl") {
    const bytes = encodePoseStl(ordered, stlMode);
    writeFileSync(outPath, bytes);
    const triangles = ordered.members.reduce((sum, row) => sum + ((ordered.parts[row.partIndex]?.positions.length ?? 0) / 9), 0);
    return {
      ok: true,
      path: outPath,
      format: "stl",
      stl: stlMode,
      bytes: bytes.byteLength,
      assembly: assembly.name,
      configuration: label,
      ...frameReply,
      members: ordered.members.length,
      distinctParts: ordered.parts.length,
      ...factsReply,
      triangles,
      ...springReply,
      ...bearingReply,
      note: `Wrote ${assembly.name} (${label}) as ${stlMode === "each" ? "STL ZIP (one per member)" : "STL"}: ${ordered.members.length} members, ${triangles} triangles (${bytes.byteLength} bytes).${springNote}`,
    };
  }

  // OBJ + MTL
  const mtlName = basename(outPath).replace(/\.obj$/i, ".mtl");
  const out = encodePoseObjMtl(ordered, mtlName);
  const mtlPath = resolveWrite(join(dirname(outPath), mtlName), ".mtl");
  writeFileSync(outPath, out.obj);
  writeFileSync(mtlPath, out.mtl);
  const totalBytes = out.obj.byteLength + out.mtl.byteLength;
  return {
    ok: true,
    path: outPath,
    mtlPath,
    format: "obj",
    bytes: totalBytes,
    assembly: assembly.name,
    configuration: label,
    ...frameReply,
    members: ordered.members.length,
    distinctParts: ordered.parts.length,
    ...factsReply,
    triangles: out.triangles,
    ...springReply,
    note: `Wrote ${assembly.name} (${label}) as OBJ + MTL: ${ordered.members.length} members, ${out.triangles} triangles (${totalBytes} bytes).${springNote}`,
  };
}

export const poseExportMethods = { poseExport };
export const poseExportHandlers: Record<string, ToolHandler> = {
  pose_export: (session, input, meta) => session.poseExport(input, meta),
};
