/** MCP animation execution and export; sampling is always performed on a copy of the rig. */
import { closeSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { assemblyOf } from "../../src/assembly.ts";
import { boxUnder, seatLift } from "../../src/model-space.ts";
import { boundsOf, type Bounds } from "../../src/mesh-place.ts";
import { forShow } from "../../src/part-material.ts";
import { animationRig, endsWhereItStarts, frameTiming, readIgnore, type AnimationFrame, type AnimationPart, type AnimationResult, type RigMember } from "../../src/pose-anim.ts";
import { apiVerdict } from "../../src/recipe/api-level.ts";
import { eventLoopTurn, runAnimation } from "../animation-run.ts";
import { apngFrames } from "../../src/animation-png.ts";
import { GIF_END, gifFrames, gifHead } from "../animation-gif.ts";
import { BACKGROUND, partPaletteColour, readBackground, readCamera, renderMesh, renderRgb } from "../render.ts";
import { listExtra, parsePlugin, pluginsDir, readPlugin, slugOf, type PluginHeader } from "../plugins.ts";
import { explainNoMember, missingMember } from "../../src/anim-members.ts";
import { RecipeHost, recipeCrateDir, recipeSourceFile } from "../recipe.ts";
import { resolveWrite } from "../workspace.ts";
import { meantName, NEXT, refuse } from "../refusals.ts";
import { SESSION_URL } from "../session-url.ts";
import { CHORD, joinedPositions, posedPositions, resolvePartRef, shownName, type CallMeta, type ToolHandler } from "./shared.ts";
import { buildStepsScript } from "./together.ts";
import { springParamsOfTree } from "../../src/pose-springs.ts";
import { bearingParamsOfTree } from "../../src/pose-bearings.ts";
import { bearingGhostMesh } from "../../src/model-bearing.ts";
import { buildSpinAnimation, resolveSpinTarget, spinFollowers } from "../../src/pose-spin.ts";
import { springMeshAt } from "./model.ts";
import { isPartPattern, partsMatching, patternMissWarning, patternsFirst } from "../../src/part-colour.ts";
import type { Session } from "../session.ts";

async function poseAnimate(this: Session, input: Record<string, unknown>, meta?: CallMeta): Promise<Record<string, unknown>> {
  let requested = typeof input.object === "string" ? input.object : "";
  if (requested !== "") {
    const resolved = resolvePartRef(this.objects, requested);
    if ("refusal" in resolved) return resolved.refusal;
    requested = resolved.id;
  }
  const obj = this.find(requested !== "" ? requested : this.selected);
  if (!obj) return refuse("no-mesh", "Choose an assembly member first.", undefined, NEXT.mesh);
  const assembly = assemblyOf(this.liveAssemblies(), obj.id);
  if (!assembly) return refuse("bad-assembly", "That part does not belong to an assembly.");
  const asked = input.background === undefined ? undefined : readBackground(input.background);
  if (asked && "reason" in asked) return refuse("bad-argument", asked.reason);
  const choices = [input.source, input.path, input.plugin].filter((value) => typeof value === "string").length + (input.buildSteps === true ? 1 : 0);
  if (choices !== 1) return refuse("conflicting-arguments", "Pass exactly one of source, path, plugin or buildSteps.");
  let source = typeof input.source === "string" ? input.source : "";
  let defaultName = typeof input.plugin === "string" ? input.plugin : input.buildSteps === true ? "build-steps" : "animation";
  let pluginCopy: { sha256: string; text: string } | undefined;
  let savedParams: Record<string, unknown> = {};
  let api: string | undefined;
  // The header of the plugin run (or of a source that carries one): its parameters and the members it needs.
  let header: PluginHeader | undefined;
  if (typeof input.path === "string") {
    const file = recipeSourceFile(input.path);
    if ("reason" in file) return refuse("recipe-source", file.reason);
    source = file.text; defaultName = file.stem;
  }
  if (input.buildSteps === true) {
    // The order "Can it go together?" finds, as a script like any other: checked, drawn and kept the same way.
    const script = await buildStepsScript(this, assembly);
    if ("refused" in script) return script.refused;
    source = script.source;
    if (input.out !== undefined) input = { ...input, fit: input.fit ?? script.fit };
  }
  if (typeof input.plugin === "string") {
    const kept = this.animations.get(input.plugin);
    if (kept) { source = kept.source; savedParams = kept.params; api = kept.api; header = this.animationHeader(kept.plugin ?? input.plugin, kept.source); }
    else {
      const plugin = await this.pluginFile(input.plugin);
      if ("reason" in plugin) return refuse("recipe-source", plugin.reason);
      if (plugin.file.header.kind !== "animation") return refuse("bad-argument", `"${input.plugin}" is a recipe plugin. Use recipe_run for it.`);
      source = plugin.file.body; api = plugin.file.header.api; pluginCopy = { sha256: plugin.file.sha256, text: plugin.file.text }; header = plugin.file.header;
    }
  } else {
    const framed = source.startsWith("//! ---") ? parsePlugin(source) : null;
    if (framed && !("reason" in framed) && framed.header.kind === "animation") header = framed.header;
  }
  const keep = input.keep === undefined ? undefined : (input.keep && typeof input.keep === "object" ? input.keep : {}) as { title?: unknown; description?: unknown; members?: unknown; name?: unknown };
  const name = slugOf(typeof input.name === "string" ? input.name : defaultName);
  if (!name) return refuse("bad-argument", "Give the animation a name with letters or digits.");
  if (api) {
    const verdict = apiVerdict(api, this.crateLevels());
    if (!verdict.ok) return refuse(verdict.code, verdict.reason);
  }
  if (!this.recipeHost) this.recipeHost = new RecipeHost({ crateDir: recipeCrateDir(SESSION_URL), moduleUrl: SESSION_URL });
  const parts: AnimationPart[] = [];
  for (const member of assembly.members) {
    const row = this.find(member.object);
    if (!row) return refuse("bad-assembly", `Assembly member ${member.object} is missing.`);
    const solid = row.solid && row.solid.positions.length >= 9;
    const spring = springParamsOfTree(row.tree);
    const bearing = bearingParamsOfTree(row.tree);
    parts.push({ object: row.id, name: row.name, positions: solid ? row.solid!.positions : posedPositions(row.source, seatLift(row.seatMm)), ...(solid ? { chordMm: Math.max(CHORD, row.stepTolerance || CHORD) } : {}), ...(spring ? { spring } : {}), ...(bearing ? { bearing } : {}), ...(row.color ? { colour: row.color } : {}), ...(row.glass ? { glass: true as const } : {}), ...(forShow(row) ? { show: true as const } : {}) });
  }
  // Member names kept with the project's animation are for the assembly it played on; another assembly starts from the defaults.
  const keptOn = typeof input.plugin === "string" ? this.animations.get(input.plugin)?.assembly : undefined;
  if (keptOn !== undefined && keptOn !== assembly.id) for (const member of header?.["member-params"] ?? []) delete savedParams[member];
  const params = { ...savedParams, ...(input.params ?? {}) as Record<string, unknown> };
  // --- docs/plan-animation-plugins.md A3. A member the plugin needs and this assembly lacks: refused before the build.
  const rig = animationRig(assembly, parts);
  if (header) {
    const missing = missingMember(rig, header["member-params"], header["member-names"], header.params, params);
    if (missing) return refuse("animation-refused", missing);
  }
  // Read before the script builds, so a wrong name costs nothing: the sampler reads the same pairs the same way.
  const ignore = readIgnore(rig, input.ignore);
  if ("reason" in ignore) return refuse("bad-argument", ignore.reason);
  const planned = poseColourPlan.call(this, parts, input);
  if ("reason" in planned) return refuse("bad-view", planned.reason);
  const colourInput = { ...input };
  delete colourInput.colours;
  delete colourInput.partColours;
  const looks = readFrameLooks(parts, rig, colourInput, input.out !== undefined);
  if ("reason" in looks) return refuse("bad-view", looks.reason);
  if (planned.partColours.size > 0) looks.partColours = planned.partColours;
  const result = await runAnimation(this.recipeHost, source, params, assembly, (id) => this.find(id)?.modelPose, parts, { fps: typeof input.fps === "number" ? input.fps : undefined, ...(header?.["member-optional"] ? { optional: header["member-optional"] } : {}), ...(ignore.pairs.length ? { ignore: ignore.pairs } : {}), signal: meta?.signal, progress: (fraction, message) => this.noteStage(message || "animation", fraction) });
  if (!result.ok) return { ok: false, code: "animation-refused", reason: explainNoMember(result.reason, params, rig), ...(planned.warnings.length ? { warnings: planned.warnings } : {}), ...(result.issues ? { issues: result.issues.map((issue) => ({ ...issue, reason: explainNoMember(issue.reason, params, rig) })) } : {}), ...(result.diagnostics ? { diagnostics: result.diagnostics } : {}) };
  const sampled = result.result;
  // Crossings come one warning a pair already (the sampler's crossing check, src/pose-anim.ts), with the frames they
  // hold and the check that made them. A warning a key repeats (a colour set twice) is said once.
  const seen = new Set<string>();
  const warnings = [...planned.warnings, ...result.skipped.map((reason) => ({ reason })), ...sampled.warnings].filter((warning) => !seen.has(warning.reason) && !!seen.add(warning.reason));
  const timing = frameTiming(sampled);
  const out = input.out as { gif?: string; apng?: string; frames?: string } | undefined;
  // Checked already: the tool's by readBackground above, the script's by sampleAnimation.
  const scripted = result.background ? readBackground(result.background) : undefined;
  // The call's background is every frame's, over any the keys set.
  if (asked) for (const frame of sampled.frames) delete frame.background;
  const background = asked && "rgb" in asked ? asked.rgb : scripted && "rgb" in scripted ? scripted.rgb : BACKGROUND;
  const summary = { ok: true, frames: sampled.frames.length, durationS: sampled.durationS, fps: sampled.fps, keys: sampled.keys, ...(sampled.springs?.length ? { springs: sampled.springs } : {}), ...(warnings.length ? { warnings } : {}), ...(timing ? { frameTiming: timing } : {}), ...(sampled.ignored ? { ignored: sampled.ignored } : {}), ...(sampled.fitsLeftOut ? { fitsLeftOut: sampled.fitsLeftOut } : {}), ...(sampled.apartLeftOut ? { apartLeftOut: sampled.apartLeftOut } : {}), ...(result.notes.length ? { notes: result.notes } : {}) };
  // reply:"summary" is taken from this same reply. slip is read off the sample so it is not added to the default reply until a run reports it.
  const slip = (sampled as { slip?: unknown }).slip;
  const finish = (full: Record<string, unknown>) => input.reply === "summary" && full.ok !== false ? animationSummary(full, slip) : full;
  // --- docs/plan-animation-plugins.md A1. keep: this run is the check; the plugin records the members it used. It is
  // kept only once the run has done all it was asked: after sampling for a dry run, after the last frame is written for
  // an export (which may have become a job; its slice_wait result then carries kept). A cancel or a failure keeps nothing.
  const keepNow = async (): Promise<Record<string, unknown>> => {
    if (!keep) return {};
    if (meta?.signal?.aborted) return { keepRefused: "The run was cancelled, so the animation was not kept." };
    return this.keepAnimation(keep, source, typeof input.plugin === "string" ? input.plugin : typeof input.name === "string" ? slugOf(input.name) : undefined, result.used, params, typeof input.name === "string" && input.fromProject !== true ? input.name : undefined, result.colourOnly);
  };
  if (!out) return finish({ ...summary, ...(await keepNow()), rig: rig.map(({ name, parent, joint, aligned }) => ({ name, parent, joint, ...(aligned === undefined ? {} : { aligned }) })) });
  const written = await this.writeAnimationFrames(sampled, parts, { out, camera: input.camera ?? result.camera, longEdge: input.longEdge, background, ...looks }, meta);
  if ("ok" in written) return written;
  const kept = await keepNow();
  const keptAs = "kept" in kept ? kept.kept as { id: string } : undefined;
  this.animations.set(name, { source, assembly: assembly.id, params, ...(api ? { api } : {}), ...(keptAs ? { plugin: keptAs.id } : typeof input.plugin === "string" ? { plugin: input.plugin } : {}) });
  if (pluginCopy) this.projectPlugins.set(pluginCopy.sha256, pluginCopy.text);
  if (keptAs) {
    const file = readPlugin(keptAs.id, pluginsDir());
    if (file && !("reason" in file)) this.projectPlugins.set(file.sha256, file.text);
  }
  this.autosaveDirty = true;
  return finish({ ...summary, ...kept, files: written.files });
}

/**
 * reply:"summary": the warnings, the goals a reach did not meet, the keys a seated spring held back (`clamped`), each
 * spring's shortest length (`springs`), and slip once a run reports it. No other keys, no rig.
 */
export function animationSummary(full: Record<string, unknown>, slip?: unknown): Record<string, unknown> {
  const keys = Array.isArray(full.keys) ? full.keys as Record<string, unknown>[] : [];
  const unreached = keys.filter((key) => key !== null && typeof key === "object" && key.reached === false);
  const springNames = new Set((Array.isArray(full.springs) ? full.springs as { name?: unknown }[] : []).map((row) => String(row.name)));
  const springHeld = keys.filter((key) => key !== null && typeof key === "object" && Array.isArray(key.clamped) && (key.clamped as unknown[]).some((name) => springNames.has(String(name))));
  const reported = slip !== undefined ? slip : full.slip;
  const out: Record<string, unknown> = { ok: true };
  if (full.warnings !== undefined) out.warnings = full.warnings;
  if (unreached.length > 0) out.unreached = unreached;
  if (full.springs !== undefined) out.springs = full.springs;
  if (springHeld.length > 0) out.clamped = springHeld;
  if (reported !== undefined) out.slip = reported;
  return out;
}

/**
 * Sampled frames drawn and written as pose_animate writes them (docs/plan-mcp-reliability.md): a GIF and/or numbered PNG
 * frames, each file under a .partial name until the last frame is done, a frame encoded and written as it is drawn, a
 * turn of the event loop before each frame so slice_cancel is heard, and every file removed on a cancel or a failure.
 * Shared by pose_animate and motion_run. `background` is that of a frame with none of its own.
 */
async function writeAnimationFrames(this: Session, sampled: AnimationResult, parts: readonly AnimationPart[], options: { out: { gif?: string; apng?: string; frames?: string }; camera?: unknown; longEdge?: unknown; background: [number, number, number] } & FrameLooks, meta?: CallMeta): Promise<{ files: Record<string, unknown> } | Record<string, unknown>> {
  const out = options.out;
  const backgroundOf = (frame: AnimationFrame) => (frame.background ? hexRgb(frame.background) : options.background);
  if (!out.gif && !out.apng && !out.frames) return refuse("missing-argument", "out needs gif, apng or frames.");
  if (!sampled.bounds) return refuse("no-mesh", "The assembly has no renderable geometry.");
  const read = readCamera(options.camera ?? "iso");
  if ("reason" in read) return refuse("bad-view", read.reason);
  const edge = typeof options.longEdge === "number" ? options.longEdge : 640;
  const fit = Array.isArray(options.fit) ? partsBox(sampled, parts, options.fit) : options.fit ?? sampled.bounds;
  if (!fit) return refuse("no-mesh", "The parts fit names have no renderable geometry.");
  const apngPath = out.apng ? resolveWrite(out.apng, out.apng.toLowerCase().endsWith(".apng") ? ".apng" : ".png") : undefined;
  const gifPath = out.gif ? resolveWrite(out.gif, ".gif") : undefined;
  const files: string[] = [];
  if (out.frames) for (let i = 0; i < sampled.frames.length; i++) files.push(resolveWrite(join(out.frames, `frame-${String(i + 1).padStart(3, "0")}.png`), ".png"));
  if (apngPath && files.includes(apngPath)) return refuse("bad-argument", "Choose an Animated PNG path distinct from the numbered frames.");
  // Every file is written under a .partial name and takes its own name only when the last frame is done: a cancel, a
  // failure or a restart part way leaves no half-written GIF or a short run of frames under the names asked for. One
  // frame is held at a time: the GIF's palette is fixed (3/3/2 with that frame's background exact), so each frame is encoded and
  // written as it is drawn, and memory does not grow with the frame count.
  const partial = (path: string) => `${path}.partial`;
  // GIF and Animated PNG loop: a last frame that shows the first one's poses and colours is left out of it, so the loop does not
  // hold that pose twice (endsWhereItStarts). The PNG frames keep every frame.
  const loopCount = (gifPath || apngPath) && endsWhereItStarts(sampled.frames) ? sampled.frames.length - 1 : sampled.frames.length;
  const encodePng = apngPath ? apngFrames(edge, edge, loopCount, sampled.fps) : undefined;
  // The palette in the GIF's head holds the first frame's background exactly; a frame with another brings its own.
  const headBackground = backgroundOf(sampled.frames[0]!);
  const encodeGif = gifFrames(edge, edge, headBackground);
  const drawCount = files.length ? sampled.frames.length : loopCount;
  const written: string[] = [];
  let apng: number | undefined;
  let gif: number | undefined;
  const clean = () => {
    if (apng !== undefined) { try { closeSync(apng); } catch { /* already closed */ } apng = undefined; }
    if (gif !== undefined) { try { closeSync(gif); } catch { /* already closed */ } gif = undefined; }
    for (const path of written) rmSync(path, { force: true });
  };
  try {
    if (apngPath) { apng = openSync(partial(apngPath), "w"); written.push(partial(apngPath)); }
    if (gifPath) { gif = openSync(partial(gifPath), "w"); written.push(partial(gifPath)); writeSync(gif, gifHead(edge, edge, headBackground)); }
    for (let i = 0; i < drawCount; i++) {
      // A turn of the event loop before each frame: the server answers other calls and hears slice_cancel meanwhile.
      await eventLoopTurn();
      if (meta?.signal?.aborted) { clean(); return refuse("cancelled", `The animation was cancelled at frame ${i + 1} of ${drawCount}; no file was written.`); }
      const { meshes, tints, smoothSpans, glass } = framePieces(parts, sampled.frames[i]!, options.partColours);
      const inGif = gif !== undefined && i < loopCount;
      const inPng = apng !== undefined && i < loopCount;
      const positions = joinedPositions(meshes), background = backgroundOf(sampled.frames[i]!);
      const renderOptions = { fit, partTints: tints, background, ...(smoothSpans.length ? { smoothSpans } : {}), ...(glass.length ? { glass } : {}) };
      let rgb: Uint8Array | undefined;
      if (files[i]) {
        const drawn = renderMesh(positions, read.camera, edge, undefined, { ...renderOptions, pixels: inGif || inPng });
        writeFileSync(partial(files[i]!), drawn.png);
        written.push(partial(files[i]!));
        rgb = drawn.rgb;
      } else {
        rgb = renderRgb(positions, read.camera, edge, renderOptions);
      }
      // Frame i shows from i/fps to (i+1)/fps, in the GIF's whole hundredths: the delays add up to the frames' times.
      if (inGif) writeSync(gif!, encodeGif({ rgb: rgb!, background, delayCs: Math.round((i + 1) * 100 / sampled.fps) - Math.round(i * 100 / sampled.fps) }));
      if (inPng && encodePng) for (const chunk of await encodePng(rgb!)) writeSync(apng!, chunk);
      this.noteStage(`Rendering frame ${i + 1}/${drawCount}`, (i + 1) / drawCount);
    }
    if (meta?.signal?.aborted) { clean(); return refuse("cancelled", "The animation was cancelled. No file was written."); }
    if (apng !== undefined) { closeSync(apng); apng = undefined; }
    if (gif !== undefined) { writeSync(gif, GIF_END); closeSync(gif); gif = undefined; }
    for (const path of written) renameSync(path, path.slice(0, -".partial".length));
  } catch (err) {
    clean();
    throw err;
  }
  return { files: { ...(gifPath ? { gif: gifPath } : {}), ...(gifPath && loopCount !== sampled.frames.length ? { gifFrames: loopCount } : {}), ...(apngPath ? { apng: apngPath, apngFrames: loopCount } : {}), ...(out.frames ? { frames: out.frames, count: files.length } : {}) } };
}
const hexRgb = (hex: string): [number, number, number] => { const n = parseInt(hex.replace(/^#/, ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

/**
 * One frame's meshes in part order, each part's triangle span with its colour (the caller's partColours, else the
 * script's colour for this frame, else the part's palette colour), and the spans of the seated springs drawn at their
 * length there, which the renderer draws smooth (`RenderOptions.smoothSpans`), as render_view and Pose do: no facet
 * stripes along the wire (PR #980 review). `glass` is the spans of the parts of glass, drawn see-through.
 */
export function framePieces(parts: readonly AnimationPart[], frame: AnimationFrame, partColours?: ReadonlyMap<string, [number, number, number]>): { meshes: Float32Array[]; tints: { start: number; end: number; rgb: [number, number, number] }[]; smoothSpans: { start: number; end: number }[]; glass: { start: number; end: number }[] } {
  let start = 0;
  const tints: { start: number; end: number; rgb: [number, number, number] }[] = [];
  const smoothSpans: { start: number; end: number }[] = [];
  const glass: { start: number; end: number }[] = [];
  const meshes = parts.map((part, at) => {
    // A seated spring holds only its length on the frame: its mesh is made here, as the frame is drawn.
    const length = frame.springs?.get(part.object)?.length;
    const spring = part.spring && length !== undefined ? springMeshAt(part.spring, length) : null;
    const frameBearing = frame.bearings?.get(part.object);
    const bearingMesh = part.bearing && frameBearing ? bearingGhostMesh({ ...part.bearing, phase: part.bearing.phase + frameBearing.cageAngleDeg }) : null;
    const positions = spring ?? bearingMesh ?? part.positions!, pose = frame.poses.get(part.object);
    const mesh = frame.hidden?.has(part.object) ? new Float32Array(0) : pose ? posedPositions(positions, pose) : positions;
    const end = start + mesh.length / 9;
    // docs/plan-kicad-parts.md D3: the call's partColours, the script's colour at this frame, the part's own, the palette.
    const color = frame.colors.get(part.object) ?? part.colour;
    tints.push({ start, end, rgb: partColours?.get(part.object) ?? (color ? hexRgb(color) : partPaletteColour(at)) });
    if (spring) smoothSpans.push({ start, end });
    if (part.glass && end > start) glass.push({ start, end });
    start = end;
    return mesh;
  });
  return { meshes, tints, smoothSpans, glass };
}

/**
 * How frames are drawn, beyond the camera: `partColours` by member handle, over the script's colours and the palette;
 * `fit` a model-space box, or the handles of the parts whose box over every frame the picture frames.
 */
export interface FrameLooks { partColours?: Map<string, [number, number, number]>; fit?: Bounds | string[]; warnings?: { reason: string }[] }

/**
 * pose_animate's and motion_run's partColours and fit, as render_view reads them (a part by handle or unique name, a
 * colour #rrggbb, a box {min, max}), plus fit as a list of parts; or why they are refused, the field named. They say how
 * frames are drawn, so without out they are refused rather than left unused.
 */
/**
 * pose_animate's colours (a step label, tinting the part that owns it) and partColours. A colour that is not a hex is
 * refused. A part name that matches no part is a typo and is refused, naming a close part when one is. A colour
 * that is there but cannot be drawn — no out, or a step label this call cannot use — is a warning, and the call goes on.
 */
function poseColourPlan(this: Session, parts: readonly AnimationPart[], input: Record<string, unknown>): { partColours: Map<string, [number, number, number]>; warnings: { reason: string }[] } | { reason: string } {
  const warnings: { reason: string }[] = [];
  const partColours = new Map<string, [number, number, number]>();
  const hasColours = input.colours !== undefined;
  const hasParts = input.partColours !== undefined;
  if (!hasColours && !hasParts) return { partColours, warnings };
  const read = (raw: unknown, field: string): [number, number, number] | { reason: string } => {
    const colour = typeof raw === "string" ? /^#?([0-9a-f]{6})$/i.exec(raw) : null;
    if (!colour) return { reason: `${field} is a colour like "#c86450".` };
    const n = parseInt(colour[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  if (hasColours && (!input.colours || typeof input.colours !== "object" || Array.isArray(input.colours))) return { reason: "colours maps step labels to colours." };
  if (hasParts && (!input.partColours || typeof input.partColours !== "object" || Array.isArray(input.partColours))) return { reason: "partColours maps part names or handles to colours." };
  const asked: [string, [number, number, number]][] = [];
  if (hasParts) {
    // A pattern ("Lead *") colours every part whose name it matches, as rig.group does; one that matches nothing is a
    // warning. Patterns go first, so a part named on its own takes its own colour.
    for (const [name, raw] of patternsFirst(input.partColours as Record<string, unknown>)) {
      const rgb = read(raw, `partColours.${name}`);
      if ("reason" in rgb) return rgb;
      if (isPartPattern(name)) {
        const hits = partsMatching(parts, name);
        if (!hits.length) warnings.push({ reason: patternMissWarning("partColours", name) });
        for (const hit of hits) asked.push([hit.object, rgb]);
        continue;
      }
      const byHandle = parts.find((row) => row.object === name);
      const byName = parts.filter((row) => row.name === name);
      const id = byHandle?.object ?? (byName.length === 1 ? byName[0]!.object : undefined);
      if (!id) {
        if (byName.length > 1) return { reason: `partColours: part name "${name}" is ambiguous; use its handle.` };
        const meant = meantName(name, parts.flatMap((row) => [row.name, row.object]));
        return { reason: meant ? `partColours: no part named "${name}" is in this assembly; did you mean ${meant}?` : `partColours: no part named "${name}" is in this assembly.` };
      }
      asked.push([id, rgb]);
    }
  }
  if (input.out === undefined) {
    warnings.push({ reason: "colours and partColours colour the drawn frames, and this call has no out, so they were not drawn." });
    return { partColours, warnings };
  }
  for (const [id, rgb] of asked) partColours.set(id, rgb);
  if (hasColours) {
    for (const [label, raw] of Object.entries(input.colours as Record<string, unknown>)) {
      const rgb = read(raw, `colours.${label}`);
      if ("reason" in rgb) return rgb;
      const owners = parts.filter((part) => {
        const row = this.find(part.object);
        return !!row && !!this.labelBox(row, label, true);
      });
      if (owners.length !== 1) {
        warnings.push({ reason: owners.length ? `colours.${label} is on more than one part; name the part in partColours.` : `No step is labelled "${label}", so colours.${label} was not drawn.` });
        continue;
      }
      partColours.set(owners[0]!.object, rgb);
    }
  }
  return { partColours, warnings };
}

export function readFrameLooks(parts: readonly AnimationPart[], rig: readonly RigMember[], input: Record<string, unknown>, drawing: boolean): FrameLooks | { reason: string } {
  const looks: FrameLooks = {};
  if (input.partColours === undefined && input.fit === undefined) return looks;
  if (!drawing) return { reason: "partColours and fit say how frames are drawn: give out {gif}, {apng} or {frames} with them." };
  const part = (name: string, field: string): string | { reason: string } => {
    const byHandle = parts.find((row) => row.object === name);
    if (byHandle) return byHandle.object;
    const byRig = rig.find((row) => row.name === name);
    if (byRig) return byRig.object;
    const byName = parts.filter((row) => row.name === name);
    if (byName.length === 1) return byName[0]!.object;
    return { reason: byName.length ? `${field}: part name "${name}" is ambiguous; use its handle.` : `${field}: no part named "${name}" is in this assembly.` };
  };
  if (input.partColours !== undefined) {
    if (!input.partColours || typeof input.partColours !== "object" || Array.isArray(input.partColours)) return { reason: "partColours maps part names or handles to colours." };
    looks.partColours = new Map();
    for (const [name, raw] of patternsFirst(input.partColours as Record<string, unknown>)) {
      const colour = typeof raw === "string" ? /^#?([0-9a-f]{6})$/i.exec(raw) : null;
      if (!colour) return { reason: `partColours.${name} is a colour like "#c86450".` };
      // A pattern ("Lead *") colours every part whose name it matches; one that matches nothing is a warning.
      if (isPartPattern(name)) {
        const hits = partsMatching(rig, name);
        if (!hits.length) (looks.warnings ??= []).push({ reason: patternMissWarning("partColours", name) });
        for (const hit of hits) looks.partColours.set(hit.object, hexRgb(colour[1]!));
        continue;
      }
      const id = part(name, "partColours");
      if (typeof id !== "string") return id;
      looks.partColours.set(id, hexRgb(colour[1]!));
    }
  }
  if (input.fit !== undefined) {
    const shape = "fit is a finite nonempty box {min, max} with min no greater than max, or a list of part names or handles.";
    if (Array.isArray(input.fit)) {
      if (!input.fit.length || !input.fit.every((name) => typeof name === "string")) return { reason: shape };
      const ids: string[] = [];
      for (const name of input.fit as string[]) {
        const id = part(name, "fit");
        if (typeof id !== "string") return id;
        if (!ids.includes(id)) ids.push(id);
      }
      looks.fit = ids;
    } else {
      const box = input.fit as { min: [number, number, number]; max: [number, number, number] } | null;
      if (!box || typeof box !== "object" || Object.keys(box).some((key) => key !== "min" && key !== "max") || ![box.min, box.max].every((v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))) || box.min.some((v, i) => v > box.max[i]!) || box.min.every((v, i) => v === box.max[i])) return { reason: shape };
      looks.fit = { min: [...box.min], max: [...box.max] };
    }
  }
  return looks;
}

/** The model-space box the parts `ids` take over every frame, or null when none of them has geometry. */
function partsBox(sampled: AnimationResult, parts: readonly AnimationPart[], ids: readonly string[]): Bounds | null {
  let box: Bounds | null = null;
  for (const id of ids) {
    const positions = parts.find((row) => row.object === id)?.positions;
    if (!positions || positions.length < 9) continue;
    const own = boundsOf(positions);
    for (const frame of sampled.frames) {
      if (frame.hidden?.has(id)) continue;
      const pose = frame.poses.get(id);
      const one = pose ? boxUnder(own, pose) : own;
      box = box ? { min: box.min.map((v, i) => Math.min(v, one.min[i]!)) as Bounds["min"], max: box.max.map((v, i) => Math.max(v, one.max[i]!)) as Bounds["max"] } : one;
    }
  }
  return box;
}

/**
 * --- docs/plan-animation-plugins.md A1. pose_animate {keep} and nugget save: the script kept as a `kind: animation`
 * plugin by `pluginSave` (its versions, its title clash note), with the member names the run used. A refused keep is a
 * sentence in the reply; the run stands.
 */
async function keepAnimation(this: Session, keep: { title?: unknown; description?: unknown; members?: unknown; name?: unknown }, source: string, name: string | undefined, used: readonly string[] | undefined, values: Record<string, unknown>, idAsked?: string, colourOnly?: readonly string[]): Promise<Record<string, unknown>> {
  // keep.name is the plugin to add a version to, as the call's own name is.
  const named = typeof keep.name === "string" && slugOf(keep.name) ? slugOf(keep.name) : undefined;
  const saved = await this.pluginSave({ source, title: keep.title, description: keep.description, ...((named ?? name) ? { name: named ?? name } : {}), ...((named ?? idAsked) ? { idAsked: named ?? idAsked } : {}), animation: { ...(used ? { used } : {}), ...(colourOnly ? { colourOnly } : {}), values, ...(keep.members !== undefined ? { members: keep.members } : {}) } });
  return "reason" in saved ? { keepRefused: saved.reason } : { kept: saved };
}

/**
 * nugget {action: "save", kind: "animation", from}: an animation this project keeps, by the name pose_animate gave it.
 * When its assembly is still here, it runs once more (a dry run) so the plugin records the members it uses; else it is
 * kept from its code and values alone.
 */
async function animationSaveFrom(this: Session, from: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const key = this.animations.has(from) ? from : slugOf(from);
  const row = this.animations.get(key);
  if (!row) return refuse("no-draft", `No animation named ${from} is kept with this project.${this.animations.size ? ` It keeps: ${[...this.animations.keys()].slice(0, 20).join(", ")}.` : " pose_animate {object, source, name, out} keeps one with the project, or keep it in the library at once with pose_animate {keep}."}`);
  const keep = { title: input.title, description: input.description, ...(input.members !== undefined ? { members: input.members } : {}) };
  const member = this.liveAssemblies().find((assembly) => assembly.id === row.assembly)?.members.find((m) => this.find(m.object));
  if (member) {
    const ran = await this.poseAnimate({ object: member.object, source: row.source, params: row.params, name: row.plugin ?? key, fromProject: true, keep });
    if (ran.ok !== true) return refuse("plugin-invalid", `The animation did not run on its assembly, so it was not kept: ${String(ran.reason ?? "it failed.")}`);
    if (typeof ran.keepRefused === "string") return refuse("plugin-invalid", ran.keepRefused);
    const kept = ran.kept as { id: string };
    return { ok: true, ...(ran.kept as Record<string, unknown>), path: join(pluginsDir(), `${kept.id}.rs`) };
  }
  const saved = await this.pluginSave({ source: row.source, title: keep.title, description: keep.description, name: row.plugin ?? key, animation: { values: row.params, ...(keep.members !== undefined ? { members: keep.members } : {}) } });
  if ("reason" in saved) return refuse("plugin-invalid", saved.reason);
  return { ok: true, ...saved, note: "Its assembly is not on the plate, so the members it uses were not read from a run: name its member parameters with members.", path: join(pluginsDir(), `${saved.id}.rs`) };
}

/**
 * The header of an animation plugin by id, from the library, this project's copies or a read-only library; or of
 * `source` when it carries one. Never a describe run.
 */
function animationHeader(this: Session, id: string, source?: string): PluginHeader | undefined {
  const framed = source?.startsWith("//! ---") ? parsePlugin(source) : null;
  if (framed && !("reason" in framed) && framed.header.kind === "animation") return framed.header;
  const own = readPlugin(id, pluginsDir());
  if (own && !("reason" in own) && own.header.kind === "animation") return own.header;
  for (const text of this.projectPlugins.values()) {
    const file = parsePlugin(text);
    if (!("reason" in file) && file.header.plugin === id && file.header.kind === "animation") return file.header;
  }
  return listExtra().find((file) => file.header.plugin === id && file.header.kind === "animation")?.header;
}

/** Spin any hinge (or a seated bearing's shaft) continuously at RPM without saving (`docs/plan-bearings.md` §4 B6, §7). */
async function poseSpin(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (input.stop === true) {
    if (input.member !== undefined || input.rpm !== undefined) {
      return refuse("conflicting-arguments", "Give stop: true alone to stop spinning, or member and rpm to spin.");
    }
    const prev = this.activeSpin;
    this.activeSpin = null;
    const prevName = prev ? shownName(this.find(prev.member)?.name ?? prev.member) : "";
    return {
      ok: true,
      stopped: true,
      ...(prev ? { assembly: prev.assembly, member: prev.member, name: prevName } : {}),
      note: prev ? `Stopped spinning ${prevName}. The assembly is unchanged.` : "No spin was running.",
    };
  }
  if (typeof input.member !== "string" || !input.member.trim()) {
    return refuse("bad-argument", "pose_spin needs member and rpm, or stop: true.");
  }
  if (typeof input.rpm !== "number" || !Number.isFinite(input.rpm) || Math.abs(input.rpm) < 1e-6) {
    return refuse("bad-argument", "pose_spin needs a finite non-zero rpm.");
  }
  const obj = this.find(input.member);
  if (!obj) return refuse("no-object", `member: ${input.member} is not on the plate.`, undefined, NEXT.plate);
  const names = (id: string) => shownName(this.find(id)?.name ?? id);
  const target = resolveSpinTarget(this.liveAssemblies(), obj.id, names);
  if ("reason" in target) return refuse("bad-placement", target.reason);
  const parts: AnimationPart[] = target.assembly.members.flatMap((m) => {
    const row = this.find(m.object);
    if (!row) return [];
    const bearing = bearingParamsOfTree(row.tree);
    return [{ object: row.id, name: row.name, ...(bearing ? { bearing } : {}) }];
  });
  const spec = buildSpinAnimation(target.assembly, target.member, input.rpm, parts);
  if ("reason" in spec) return refuse("bad-argument", spec.reason);
  const followers = spinFollowers(target.assembly, target.member, names);
  this.activeSpin = { assembly: target.assembly.name, member: target.member, rpm: input.rpm, turnsWith: followers.all };
  const withText = followers.all.length ? ` Turning with it: ${followers.all.join(", ")}.` : "";
  return {
    ok: true,
    spinning: true,
    assembly: target.assembly.name,
    member: target.member,
    name: names(target.member),
    rpm: input.rpm,
    turnsWith: followers.all,
    coupled: followers.coupled,
    bearings: followers.bearings,
    note: `Spinning ${names(target.member)} at ${input.rpm} RPM.${withText} Nothing is saved; pose_spin {stop:true} stops it.`,
  };
}

export const animationMethods = { poseAnimate, poseSpin, keepAnimation, animationSaveFrom, animationHeader, writeAnimationFrames };
export const animationHandlers: Record<string, ToolHandler> = {
  pose_animate: (session, input, meta) => session.poseAnimate(input, meta),
  pose_spin: (session, input) => session.poseSpin(input),
};
