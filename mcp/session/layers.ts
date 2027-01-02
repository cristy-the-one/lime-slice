/**
 * Seeing the result: render_view, the layer tools, and G-code reads.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { applyPose, IDENTITY_POSE, inversePose, posedBounds, seatLift, thenPose, turnDir, typedPoseOf } from "../../src/model-space.ts";
import { unionBox } from "../../src/export-facts.ts";
import { lookOf, ownColour, seeThrough } from "../../src/looks.ts";
import { linearColour } from "../../src/material-nodes.ts";
import { colourProgram } from "../../src/pattern-paint.ts";
import { visibleInRender } from "../../src/raytrace-part.ts";
import type { PathColumns } from "../../src/preview-wire.ts";
import { readsStress, type ColorMode } from "../../src/colors.ts";
import { ProtocolError } from "../engine.ts";
import { layerPaths, pathsPng, type LayerStress, pathsSvg } from "../layer-out.ts";
import { replyOffset } from "../../src/bed-offset.ts";
import { pngFromRgb, renderMesh, readAspect, readBackground, readCamera, type Camera, type CameraSpec, type RenderOptions } from "../render.ts";
import { lampsRefusal, RaytraceError, raytraceParts, raytraceRgb, type RaytraceOptions } from "../raytrace.ts";
import type { Shown } from "../../src/raytrace-part.ts";
import type { DimSpec } from "../render-dims.ts";
import { pngImage, withImages, type InlineImage } from "../inline.ts";
import { readVec3 } from "../../src/modeling/compose.ts";
import { colourRgb, isPartPattern, partsMatching, patternMissWarning, patternsFirst } from "../../src/part-colour.ts";
import { typedPoint } from "../../src/modeling/typed-view.ts";
import { nodeHandle } from "../../src/modeling/model-calls.ts";
import { assemblyOf } from "../../src/assembly.ts";
import { resolveWrite } from "../workspace.ts";
import { type Ghost, LAYER_ROWS, type PlateObject, STRESS_LAYER_NEEDS, type ToolHandler, joinedPositions, posedPositions, shownName } from "./shared.ts";
import type { CallMeta, Session } from "../session.ts";
import { springsAtLength } from "./model.ts";
import { meantName, NEXT, refuse } from "../refusals.ts";

/** renders/<file>, or renders/<stem>-2.png and so on when that name is taken. */
function freshRenderPath(file: string): string {
  const stem = file.replace(/\.png$/i, "");
  for (let n = 1; ; n += 1) {
    const path = resolveWrite(join("renders", n === 1 ? `${stem}.png` : `${stem}-${n}.png`), ".png");
    if (!existsSync(path)) return path;
  }
}

async function renderView(this: Session, input: Record<string, unknown>, meta?: CallMeta): Promise<Record<string, unknown>> {
  const raytrace = input.raytrace as RaytraceOptions | undefined;
  if (raytrace && (input.dims || input.highlight !== undefined || input.op !== undefined || input.section !== undefined || (!input.view && input.colours !== undefined))) {
    return refuse("bad-view", "Raytracing supports whole parts. Use partColours for tints, or omit raytrace for dims, highlight, op, section or individual step colours.");
  }
  const fit = input.fit as { min: [number, number, number]; max: [number, number, number] } | undefined;
  if (fit && (Object.keys(fit).some((key) => key !== "min" && key !== "max") || ![fit.min, fit.max].every((v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))) || fit.min.some((v, i) => v > fit.max[i]!) || fit.min.every((v, i) => v === fit.max[i]))) return refuse("bad-view", "fit needs a finite nonempty box with min no greater than max.");
  const background = input.background === undefined ? undefined : readBackground(input.background);
  if (background && "reason" in background) return refuse("bad-view", background.reason);
  const obj = this.find(typeof input.object === "string" ? input.object : this.selected) ?? this.objects[0];
  if (!obj) return refuse("no-mesh", "Load a mesh first.", undefined, NEXT.mesh);
  const committed = await this.commitObject(obj);
  if (committed) return refuse("commit-failed", committed);
  // --- Assemblies M5. view draws several parts: the object's assembly as assembled, or the whole bed as it prints.
  if (input.view !== undefined) {
    if (input.view !== "assembly" && input.view !== "print") return refuse("bad-view", 'view is "assembly" or "print".');
    if (input.op !== undefined || input.section !== undefined || input.highlight !== undefined) return refuse("bad-view", "view draws several parts; op, section and highlight are for one part.");
  }
  const turntable = typeof input.turntable === "number" ? Math.round(input.turntable) : 0;
  const many = Array.isArray(input.views) || turntable > 1;
  // --- docs/plan-kicad-parts.md D13: dimensions are drawn in one camera's plane.
  const dimsAsked = input.dims !== undefined && input.dims !== false;
  if (dimsAsked && many) return refuse("bad-view", "dims needs one view.");
  // A turntable: views all round the part, a little from above, the first from the front.
  const around = Array.from({ length: turntable }, (_, k) => {
    const a = (k / turntable) * 2 * Math.PI;
    return { direction: [Math.round(-Math.sin(a) * 1e4) / 1e4, Math.round(-Math.cos(a) * 1e4) / 1e4, 0.45] };
  });
  const asked = turntable > 1 ? around : many ? input.views as unknown[] : [{ camera: input.camera, direction: input.direction, up: input.up }];
  const cameras: { label: string; camera: Camera | CameraSpec }[] = [];
  for (const raw of asked) {
    const read = readCamera(raw);
    if ("reason" in read) return refuse("bad-view", read.reason);
    cameras.push(read);
  }
  let ghost: Ghost | null = null;
  if (input.op !== undefined) {
    const made = await this.ghostMesh(obj, input.op);
    if ("reason" in made) return refuse("bad-view", made.reason);
    ghost = made;
  }
  // --- 3.1 F12. A section, a highlight or colours need the solid: a STEP import is opened for them here, as
  // model_describe would open it, instead of being refused until something else had.
  const looksAsked = input.section !== undefined || input.highlight !== undefined || input.colours !== undefined;
  if (looksAsked && !(obj.solid && obj.solid.positions.length >= 9) && !this.meshBlock(obj)) {
    try {
      const opened = await this.opened(obj);
      if ("reason" in opened) return refuse("model-unavailable", opened.reason);
    } catch (err) {
      if (err instanceof ProtocolError) return refuse("bad-view", err.message);
      throw err;
    }
  }
  const solidMesh = !!obj.solid && obj.solid.positions.length >= 9;
  const parts = input.view === "assembly" || input.view === "print" ? viewParts(this, obj, input.view) : null;
  const spans = parts && !raytrace ? viewSpans(parts) : null;
  const multi = input.view === "assembly" || input.view === "print";
  const rows = multi ? viewRows(this, obj, input.view as "assembly" | "print") : [obj];
  const shown = parts ?? [fit ? asModelled(obj) : solidMesh ? viewPart(obj.id, { mesh: obj.solid!.positions, pose: IDENTITY_POSE }) : onBed(this, obj)];
  // The raytracer needs separate materials. Avoid copying the entire assembly into another triangle buffer.
  const mesh = raytrace ? null : parts ? joinedPositions(parts.map((part) => part.positions)) : shown[0]!.positions;
  const looks = this.renderLooks(obj, multi ? { ...input, colours: undefined } : input, solidMesh);
  if ("reason" in looks) return refuse("bad-view", looks.reason);
  // A seated spring at its length is a smooth tube: no edge lines along its wire's facets.
  const smoothSpans = (spans ?? []).filter((span) => span.spring).map(({ start, end }) => ({ start, end }));
  if (smoothSpans.length) looks.options.smoothSpans = smoothSpans;
  // A part of glass is see-through, as Pose draws it. The bed as it prints is drawn solid, as Prepare draws it.
  if (mesh && input.view !== "print") {
    const glass = (spans ?? [{ id: obj.id, start: 0, end: mesh.length / 9 }]).filter((span) => span.end > span.start && seeThrough(this.find(span.id)));
    if (glass.length) looks.options.glass = glass.map(({ start, end }) => ({ start, end }));
  }
  const warnings = [...looks.warnings];
  const chosen = new Map<string, [number, number, number]>();
  // What each partColours pattern matched, for the reply: a pattern names parts the caller did not list.
  const patternRows: { pattern: string; parts: string[] }[] = [];
  if (multi && input.colours !== undefined) {
    if (!input.colours || typeof input.colours !== "object" || Array.isArray(input.colours)) return refuse("bad-view", "colours maps step labels to colours.");
    for (const [label, raw] of Object.entries(input.colours as Record<string, unknown>)) {
      const rgb = readHex(raw, `colours.${label}`);
      if ("reason" in rgb) return refuse("bad-view", rgb.reason);
      const owners = rows.filter((row) => this.labelBox(row, label, true));
      if (owners.length !== 1) {
        warnings.push({ reason: owners.length ? `colours.${label} is on more than one part; name the part in partColours.` : `No step is labelled "${label}", so colours.${label} was not drawn.` });
        continue;
      }
      chosen.set(owners[0]!.id, rgb);
      looks.legend.push({ label, rgb: `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}` });
    }
  }
  if (input.partColours !== undefined) {
    if (!input.partColours || typeof input.partColours !== "object" || Array.isArray(input.partColours)) return refuse("bad-view", "partColours maps part names or handles to colours.");
    for (const [name, raw] of patternsFirst(input.partColours as Record<string, unknown>)) {
      const rgb = readHex(raw, `partColours.${name}`);
      if ("reason" in rgb) return refuse("bad-view", rgb.reason);
      // A pattern ("Lead *") colours every part in this view whose name it matches; one that matches nothing is a warning.
      if (isPartPattern(name)) {
        const hits = partsMatching(rows.map((row) => ({ id: row.id, name: shownName(row.name) })), name);
        if (!hits.length) warnings.push({ reason: patternMissWarning("partColours", name) });
        else patternRows.push({ pattern: name, parts: hits.map((hit) => hit.name) });
        for (const hit of hits) chosen.set(hit.id, rgb);
        continue;
      }
      const matches = rows.filter((row) => row.id === name || row.name === name);
      if (matches.length !== 1) {
        if (matches.length > 1) return refuse("bad-view", `Part name "${name}" is ambiguous; use its handle.`);
        const meant = meantName(name, rows.flatMap((row) => [row.name, row.id]));
        return refuse("bad-view", meant ? `No part named "${name}" is in this view; did you mean ${meant}?` : `No part named "${name}" is in this view.`);
      }
      chosen.set(matches[0]!.id, rgb);
    }
  }
  // docs/plan-kicad-parts.md D3: the call's colours first, then each part's own colour (PlateObject.color), which yields
  // to a label's colour or a highlight on its faces. A part with neither keeps the render's own look.
  const own = new Map(rows.filter((row) => ownColour(row) && !chosen.has(row.id)).map((row) => [row.id, colourRgb(ownColour(row)!)] as const));
  /** A part's pattern where the picture has the part. */
  const patternOf = (id: string) => {
    const at = rows.findIndex((row) => row.id === id), row = rows[at]!, program = colourProgram(lookOf(row).look), one = shown[at];
    if (!program || !one || one.spring) return {};
    return { pattern: { program, own: linearColour(ownColour(row) ?? "#b8c0cc"), toPart: inversePose(thenPose(seatLift(-(one.seat ?? 0)), one.pose)) } };
  };
  if (mesh && (chosen.size > 0 || own.size > 0)) {
    looks.options.partTints = [];
    // Each part's span in the joined mesh as it was joined: a seated spring's at its length, not its print solid's.
    for (const span of spans ?? [{ id: obj.id, start: 0, end: mesh.length / 9, spring: false }]) {
      const rgb = chosen.get(span.id);
      if (rgb) looks.options.partTints.push({ start: span.start, end: span.end, rgb });
      const mine = own.get(span.id);
      if (mine) looks.options.partTints.push({ start: span.start, end: span.end, rgb: mine, under: true, ...patternOf(span.id) });
    }
  }
  // A single solid is normally drawn in its own frame; fixed boxes are in model space.
  if (fit && !input.view && solidMesh) {
    if (looks.options.section) looks.options.section = { point: applyPose(obj.modelPose, looks.options.section.point), normal: turnDir(obj.modelPose, looks.options.section.normal) };
    if (looks.options.tints?.length) looks.options.tintFrame = inversePose(obj.modelPose);
    if (ghost) ghost = { ...ghost, mesh: posedPositions(ghost.mesh, obj.modelPose) };
  }
  // --- docs/plan-kicad-parts.md D13. Point pairs are typed in the frame ops are typed in (model space in view
  // assembly) and drawn in the mesh's own frame: the solid's, or model space when fit or a view joins parts.
  let dimSpec: DimSpec | undefined;
  const typedPairs = Array.isArray(input.dims) ? (input.dims as { from: [number, number, number]; to: [number, number, number]; label?: string }[]) : [];
  if (dimsAsked) {
    let toMesh: ((p: [number, number, number]) => [number, number, number]) | null = null;
    if (input.view === "assembly") toMesh = (p) => p;
    else if (!parts && solidMesh) {
      const back = inversePose(typedPoseOf(obj));
      toMesh = fit ? (p) => applyPose(obj.modelPose, applyPose(back, p)) as [number, number, number] : (p) => applyPose(back, p) as [number, number, number];
    }
    if (typedPairs.length && !toMesh) return refuse("bad-view", "dims points need a solid part, or view \"assembly\": the print layout and a mesh part have no frame to read them in. dims: true draws the box extents.");
    dimSpec = { box: true, pairs: typedPairs.map((pair) => ({ from: toMesh!(pair.from), to: toMesh!(pair.to), ...(pair.label ? { label: pair.label } : {}) })) };
    looks.options.dims = dimSpec;
  }
  const stem = typeof input.name === "string" ? input.name.replace(/\.png$/i, "") : obj.name;
  const edge = typeof input.longEdge === "number" ? input.longEdge : 768, aspect = input.aspect === undefined ? undefined : readAspect(input.aspect);
  if (typeof aspect === "object") return refuse("bad-argument", aspect.reason);
  if (aspect !== undefined) looks.options.aspect = aspect;
  const views: { camera: string; path: string; width: number; height: number }[] = [];
  const pictures: InlineImage[] = [];
  let dimRows: Record<string, unknown>[] | undefined;
  const tracedParts = raytrace && raytraceParts(rows, shown, looks.options.smooth === false ? [] : await this.shownSolids(rows), chosen);
  if (tracedParts?.length === 0) return refuse("no-mesh", "There are no visible parts to raytrace.");
  const dark = lampsRefusal(rows, raytrace);
  if (dark) return refuse("bad-view", dark);
  const traceFit = raytrace && (fit ?? unionBox(shown.map(({ mesh, pose }, i) => visibleInRender(rows[i]!) && mesh.length >= 9 ? posedBounds(mesh, pose) : null)));
  const pending: { path: string; png: Uint8Array }[] = [];
  for (const [index, { label, camera }] of cameras.entries()) {
    let drawn: ReturnType<typeof renderMesh>;
    let actual: { engine: string; device: string } | undefined;
    if (raytrace && tracedParts && traceFit) {
      this.noteStage(`Raytracing view ${index + 1}/${cameras.length}`, index / cameras.length);
      try {
        const result = await raytraceRgb(this.engine, tracedParts, { camera, fit: traceFit, edge, ...(aspect === undefined ? {} : { aspect }), smooth: looks.options.smooth }, { backdrop: input.background as string | undefined, ...raytrace }, index + 1 < cameras.length, (text) => this.noteStage(text, index / cameras.length), meta?.signal);
        actual = result.raytrace;
        const { rgb, width, height } = result;
        drawn = { png: pngFromRgb(rgb, width, height), width, height };
      } catch (error) {
        if (meta?.signal?.aborted) return refuse("cancelled", "Raytracing was cancelled. No file was written.");
        if (error instanceof RaytraceError) return refuse("bad-view", error.message);
        throw error;
      }
    } else {
      drawn = renderMesh(mesh!, camera, edge, ghost?.mesh, { ...looks.options, ...(fit ? { fit } : { crop: true }), ...(background ? { background: background.rgb } : {}) });
    }
    // The reply gives each pair as it was typed, with its distance.
    if (drawn.dims) {
      let pair = 0;
      dimRows = drawn.dims.map((row) => (row.kind === "distance" ? { ...row, from: typedPairs[pair]!.from, to: typedPairs[pair++]!.to } : row));
    }
    const file = many ? `${stem}-${label}${cameras.filter((row) => row.label === label).length > 1 ? `-${index + 1}` : ""}.png` : typeof input.name === "string" ? input.name : `${obj.name}-${label}.png`;
    // No name: the file goes to renders/ and never replaces an earlier one. A name is the caller's: it goes where it says.
    const path = typeof input.name === "string" ? resolveWrite(file, ".png") : freshRenderPath(file);
    // Keep multi-view raytracing cancellable without leaving a partial set on disk.
    if (raytrace) pending.push({ path, png: drawn.png });
    else writeFileSync(path, drawn.png);
    views.push({ camera: label, path, width: drawn.width, height: drawn.height, ...(actual ? { raytrace: actual } : {}) });
    // A large picture is for the file: in the conversation it would cost a lot and be shown smaller.
    if (input.inline !== false && Math.max(drawn.width, drawn.height) <= 1024) pictures.push(pngImage(drawn.png));
  }
  for (const { path, png } of pending) writeFileSync(path, png);
  // --- 3.1 F5. Faces too small to see draw their edges as specks. They are the solid's own: a back cover's lattice
  // ribs broke through its rounded outer edge by 0.2 mm at every rib end, which read as a drawing fault.
  const tiny = solidMesh ? obj.solid!.faces.filter((face) => face.areaMm2 < 0.1) : [];
  // docs/plan-kicad-parts.md section 9 (5.4): the kernel names the step that made each face (stepFaces), so the note
  // names the steps that made the specks, the most first.
  const made = tiny.length ? sliverSteps(obj, tiny.map((face) => face.index)) : [];
  const madeBy = made.length ? ` ${made.map((row) => `${row.faces} made by "${row.step}"`).join(", ")}.` : "";
  const slivers = tiny.length
    ? { slivers: { count: tiny.length, frame: obj.frame ?? "model", at: tiny.slice(0, 3).map((face) => typedPoint(typedPoseOf(obj), face.centre).map((v) => Math.round(v * 100) / 100)), ...(made.length ? { steps: made } : {}), note: `${tiny.length} face${tiny.length === 1 ? " is" : "s are"} under 0.1 mm², drawn as specks: the solid has them, often where a step breaks through a thin wall.${madeBy} faces_find {nearPoint} at one names it.` } }
    : {};
  const dimsFrame = input.view === "assembly" || input.view === "print" ? input.view : fit ? "model" : solidMesh ? "part" : "print";
  const note = { ...(dimRows ? { dims: dimRows, dimsFrame } : {}), ...(ghost ? { ghost: { colour: "orange", touchesSolid: ghost.touches } } : {}), ...(looks.legend.length ? { colours: looks.legend } : {}), ...(patternRows.length ? { patterns: patternRows } : {}), ...slivers };
  const body = many ? { ok: true, views, ...note, ...(warnings.length ? { warnings } : {}) } : { ok: true, ...views[0]!, ...note, ...(warnings.length ? { warnings } : {}) };
  return pictures.length ? withImages(body, pictures) : body;
}

/**
 * The steps that made faces `faces` of `obj`'s solid, as the kernel's `stepFaces` names them: each step's label and
 * handle, and how many of the faces it made, the most first. Empty when the kernel did not say (a mesh, an older reply).
 */
function sliverSteps(obj: PlateObject, faces: readonly number[]): { step: string; node: string; faces: number }[] {
  const owners = (obj.solid as { stepFaces?: readonly (number | null)[] } | null)?.stepFaces;
  const tree = obj.tree;
  if (!owners || !tree) return [];
  const counts = new Map<number, number>();
  for (const face of faces) {
    const id = owners[face];
    if (id != null && tree.nodes.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ step: tree.nodes.get(id)!.name || tree.nodes.get(id)!.label || nodeHandle(id), node: nodeHandle(id), faces: n }));
}

/**
 * render_view's highlight, colours, section, and smooth, as the renderer takes them: label boxes and the section
 * plane in the solid's frame, where its mesh is.
 */
function readHex(raw: unknown, field: string): [number, number, number] | { reason: string } {
  const colour = typeof raw === "string" ? /^#?([0-9a-f]{6})$/i.exec(raw) : null;
  if (!colour) return { reason: `${field} is a colour like "#c86450".` };
  const n = parseInt(colour[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function renderLooks(this: Session, obj: PlateObject, input: Record<string, unknown>, solidMesh: boolean): { options: RenderOptions; legend: Record<string, unknown>[]; warnings: { reason: string }[] } | { reason: string } {
  // The solid's faces also let an edge line show only where its own faces are in front (--- 3.1 F5).
  const options: RenderOptions = { smooth: input.smooth !== false, ...(solidMesh ? { faces: obj.solid!.triangles } : {}) };
  const legend: Record<string, unknown>[] = [];
  const warnings: { reason: string }[] = [];
  const wanted: { label: string; rgb: [number, number, number]; colour: boolean }[] = [];
  const highlight = typeof input.highlight === "string" ? [input.highlight] : Array.isArray(input.highlight) ? input.highlight.map(String) : [];
  for (const label of highlight) wanted.push({ label, rgb: [255, 135, 30], colour: false });
  for (const [label, hex] of Object.entries((input.colours ?? {}) as Record<string, unknown>)) {
    const rgb = readHex(hex, `colours.${label}`);
    if ("reason" in rgb) return rgb;
    wanted.push({ label, rgb, colour: true });
  }
  if ((wanted.length || input.section !== undefined) && !solidMesh) return { reason: "highlight, colours, and section need a solid, and this part is a mesh (STL, OBJ or 3MF), which has none. Import its STEP file, or make the part with solid_new or model_build." };
  if (wanted.length) {
    options.tints = [];
    for (const { label, rgb, colour } of wanted) {
      const box = this.labelBox(obj, label, true);
      if (!box) {
        if (colour) {
          warnings.push({ reason: `No step is labelled "${label}", so colours.${label} was not drawn. model_anchors lists the labels.` });
          continue;
        }
        return { reason: `No step is labelled "${label}" with a tool to measure. model_anchors lists the labels.` };
      }
      options.tints.push({ min: box.min, max: box.max, rgb });
      legend.push({ label, rgb: `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}` });
    }
    if (options.tints.length === 0) delete options.tints;
  }
  if (input.section !== undefined) {
    const spec = input.section as { normal?: unknown; point?: unknown };
    const back = inversePose(typedPoseOf(obj));
    const bounds = obj.solid!.bounds;
    const centre = [0, 1, 2].map((i) => (bounds.min[i]! + bounds.max[i]!) / 2) as [number, number, number];
    const normal = readVec3(spec.normal, [0, -1, 0]);
    if (Math.hypot(...normal) < 1e-9) return { reason: "section.normal needs a direction." };
    options.section = {
      point: spec.point === undefined ? centre : applyPose(back, readVec3(spec.point, [0, 0, 0])),
      normal: turnDir(back, normal),
    };
  }
  return { options, legend, warnings };
}

/**
 * One triangle soup of several parts. "assembly": the members of `obj`'s assembly (every object, when it is in none) at
 * their poses in model space. "print": every object where it prints on the bed.
 */
function viewMesh(this: Session, obj: PlateObject, view: "assembly" | "print"): Float32Array {
  return joinedPositions(viewParts(this, obj, view).map((part) => part.positions));
}

/**
 * A part of a view: its mesh and where that stands, its triangles there, and whether it is a seated spring drawn at its
 * length (its own mesh, which part tints count and the renderer draws smooth, `RenderOptions.smoothSpans`).
 */
interface ViewPart extends Shown { id: string; readonly positions: Float32Array; spring: boolean }

function viewPart(id: string, shown: Shown, spring = false): ViewPart {
  let positions: Float32Array | undefined;
  return { id, ...shown, spring, get positions() { return positions ??= shown.pose === IDENTITY_POSE ? shown.mesh : posedPositions(shown.mesh, shown.pose); } };
}

function onBed(session: Session, row: PlateObject): ViewPart {
  const placed = session.placed(row);
  return { id: row.id, ...placed.shown, spring: false, get positions() { return placed.positions; } };
}

/** A part at its pose in model space. */
function asModelled(row: PlateObject): ViewPart {
  const solid = row.solid && row.solid.positions.length >= 9;
  return viewPart(row.id, solid ? { mesh: row.solid!.positions, pose: row.modelPose } : { mesh: row.source, pose: thenPose(seatLift(row.seatMm), row.modelPose), seat: row.seatMm });
}

/** Each part of a view's joined mesh, in its order. */
function viewParts(session: Session, obj: PlateObject, view: "assembly" | "print"): ViewPart[] {
  const shown = viewRows(session, obj, view);
  if (view === "print") return shown.map((row) => onBed(session, row));
  // A seated spring is drawn at the length its seats give it there, not at its print length (docs/plan-spring.md §4).
  const springs = springsAtLength(session, assemblyOf(session.liveAssemblies(), obj.id));
  return shown.map((row) => {
    const spring = springs.get(row.id);
    return spring?.mesh ? viewPart(row.id, { mesh: spring.mesh, pose: spring.solved.worldPose }, true) : asModelled(row);
  });
}

/** Triangle spans of a joined view mesh, one per part in order, with whether each is a spring drawn at its length. */
function viewSpans(parts: readonly ViewPart[]): { id: string; start: number; end: number; spring: boolean }[] {
  let start = 0;
  return parts.map((part) => {
    const end = start + part.positions.length / 9;
    const span = { id: part.id, start, end, spring: part.spring };
    start = end;
    return span;
  });
}

function viewRows(session: Session, obj: PlateObject, view: "assembly" | "print"): PlateObject[] {
  if (view === "print") return session.objects;
  const members = assemblyOf(session.liveAssemblies(), obj.id)?.members.map((row) => row.object);
  return members ? session.objects.filter((row) => members.includes(row.id)) : session.objects;
}

function layerColumns(this: Session, input: Record<string, unknown>): { paths: PathColumns; z: number; index: number; offsets: [number, number][] } | { reason: string } {
  const job = this.finished(typeof input.job === "string" ? input.job : undefined);
  if (!job?.wire) return { reason: "Slice first." };
  const stale = this.staleReason(job);
  if (stale) return { reason: stale };
  const layers = Array.isArray(job.wire.layers) ? job.wire.layers as { z?: number; paths?: PathColumns }[] : [];
  const index = typeof input.layer === "number" ? input.layer : 0;
  const layer = layers[index];
  if (!layer?.paths || !Array.isArray(layer.paths.xy)) return { reason: "That layer has no paths." };
  const objects = job.wire.objects as { offset?: [number, number] }[] | undefined;
  const offsets = Array.isArray(objects) ? objects.map((obj) => replyOffset(obj.offset)) : [replyOffset(job.wire.offset as [number, number] | undefined)];
  return { paths: layer.paths, z: layer.z ?? 0, index, offsets };
}

function layerDetail(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  const job = this.finished(typeof input.job === "string" ? input.job : undefined);
  if (!job?.wire) return refuse("not-sliced", "Slice first.", undefined, NEXT.slice);
  const stale = this.staleReason(job);
  if (stale) return refuse("stale-slice", stale, undefined, NEXT.slice);
  const layers = Array.isArray(job.wire.layers) ? job.wire.layers as { z?: number; seconds?: number; index?: number }[] : [];
  const span = Array.isArray(input.layers) ? input.layers : [0, Math.max(0, layers.length - 1)];
  const from = typeof span[0] === "number" ? span[0] : 0;
  const to = Math.min(typeof span[1] === "number" ? span[1] : from, layers.length - 1);
  // A page is every layer of an ordinary part; a long one comes in pages, with the cursor where the next starts.
  const at = typeof input.cursor === "string" ? Number(input.cursor) : from;
  const start = Number.isInteger(at) && at > from ? at : from;
  const end = Math.min(to, start + LAYER_ROWS - 1);
  const rows = layers.slice(start, end + 1).map((layer, offset) => ({
    index: layer.index ?? start + offset,
    z: layer.z ?? 0,
    ...(typeof layer.seconds === "number" ? { seconds: layer.seconds } : {}),
  }));
  return end < to ? { ok: true, rows, total: layers.length, nextCursor: String(end + 1) } : { ok: true, rows };
}

function layerPathsFile(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  const layer = this.layerColumns(input);
  if ("reason" in layer) return refuse("layer-missing", layer.reason);
  const paths = layerPaths(layer.paths, layer.z, typeof input.simplifyMm === "number" ? input.simplifyMm : 0.05, layer.offsets);
  const text = pathsSvg(paths);
  const path = resolveWrite(typeof input.name === "string" ? input.name : `layer-${layer.index}.svg`, ".svg");
  writeFileSync(path, text);
  return { ok: true, path, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), paths: paths.length };
}

function layerImage(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  const layer = this.layerColumns(input);
  if ("reason" in layer) return refuse("layer-missing", layer.reason);
  const colourBy: ColorMode = input.colourBy === "speed" || input.colourBy === "weight" || input.colourBy === "stress" || input.colourBy === "safety" ? input.colourBy : "feature";
  let stress: LayerStress | undefined;
  if (readsStress(colourBy)) {
    const cells = this.stressCells;
    if (!cells) return refuse("not-sliced", STRESS_LAYER_NEEDS, undefined, NEXT.slice);
    const objects = this.finished(typeof input.job === "string" ? input.job : undefined)?.wire?.objects;
    const ids = Array.isArray(objects) ? objects.map((o) => (o && typeof o === "object" ? (o as { id?: unknown }).id : undefined)) : null;
    // A plate reply names its objects; a one-object reply is the studied object's.
    const studied = (object: number) => !ids || cells.objectId === null || ids[object] === cells.objectId;
    stress = { cells, studied, layerZ: layer.z };
  }
  const paths = layerPaths(layer.paths, layer.z, 0.05, layer.offsets);
  const png = pathsPng(paths, typeof input.longEdge === "number" ? input.longEdge : 256, colourBy, stress);
  const path = resolveWrite(typeof input.name === "string" ? input.name : `layer-${layer.index}.png`, ".png");
  writeFileSync(path, png);
  const body = { ok: true, path, bytes: png.byteLength, sha256: createHash("sha256").update(png).digest("hex") };
  return input.inline === false ? body : withImages(body, [pngImage(png)]);
}

async function gcodeRead(this: Session, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const job = this.finished(typeof input.job === "string" ? input.job : undefined);
  if (!job?.wire) return refuse("not-sliced", "Slice first.", undefined, NEXT.slice);
  const gcode = await this.ensureGcode(job);
  if ("refusal" in gcode) return gcode.refusal;
  const stale = this.staleReason(job);
  if (stale) return refuse("stale-slice", stale, undefined, NEXT.slice);
  const lines = gcode.gcode.split("\n");
  const start = typeof input.fromLine === "number" ? Math.max(1, Math.round(input.fromLine)) : 1;
  const count = typeof input.count === "number" ? Math.min(500, Math.max(1, Math.round(input.count))) : 40;
  const grep = typeof input.grep === "string" ? input.grep : "";
  const rows: { line: number; text: string }[] = [];
  for (let index = start - 1; index < lines.length && rows.length < count; index += 1) {
    const text = lines[index] ?? "";
    if (grep && !text.includes(grep)) continue;
    rows.push({ line: index + 1, text });
  }
  return { ok: true, lines: rows, ...(rows.length === count ? { nextLine: (rows[rows.length - 1]?.line ?? start) + 1 } : {}) };
}

/** The methods this module adds to Session. */
export const layersMethods = {
  renderView,
  renderLooks,
  viewMesh,
  layerColumns,
  layerDetail,
  layerPathsFile,
  layerImage,
  gcodeRead,
};

export const layersHandlers: Record<string, ToolHandler> = {
  render_view: (s, input, meta) => s.renderView(input, meta),
  layer_detail: (s, input) => s.layerDetail(input),
  layer_paths: (s, input) => s.layerPathsFile(input),
  layer_image: (s, input) => s.layerImage(input),
  gcode_read: (s, input) => s.gcodeRead(input),
};
