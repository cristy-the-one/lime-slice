/**
 * session_info and guide.
 * The methods run with this: Session; session.ts installs them on the Session prototype.
 */
import { appVersion } from "../export-gcode.ts";
import { listLibrary, pluginsDir } from "../plugins.ts";
import { ingredientLines, ingredientsDir } from "../ingredients.ts";
import { listLessons, listPresets, seenInPractice } from "../nuggets.ts";
import { AREA_NAMES, areaDoc, hitLine, mapDoc, nearestTools, search, toolDoc } from "../catalog.ts";
import { GUIDES, guideByUri, guideSections, type GuideSection, KIND_GUIDES, TEXT_FONT_LINES, TEXT_OWN_FONT_LINES, TEXT_REFUSALS } from "../guides.ts";
import { guideShapes, OP_KINDS, OP_SUMMARY, opSchemaFor, SHAPES_NOTE } from "../schema.ts";
import { COMPOSITE_KINDS, isComposite, MAX_PIECES } from "../../src/modeling/compose.ts";
import { shownName, type ToolHandler } from "./shared.ts";
import type { Session } from "../session.ts";
import { NEXT, refuse } from "../refusals.ts";
import { bridgeFeatures, bridgeHumanContext, bridgeReceipts, bridgeStatus, PRIVATE_SESSION } from "../bridge-client.ts";
import { BRIDGE_LIVE_FEATURE } from "../../src/bridge.ts";
import { tandemEarlier } from "../tandem-receipts.ts";
import { fitOf, withFit, type FitKind } from "../../src/assembly.ts";
import { readFitKind } from "../../src/fits.ts";
import { cleanObjectName } from "../../src/object-name.ts";
import type { Mat3 } from "../../src/mesh-place.ts";
import { readPartMaterial, type PartMaterial } from "../../src/part-material.ts";

/** Why the desktop holds parts back and what clears each, or "" when none is. Older desktops send only `conflict`. */
function heldParts(human: Record<string, unknown>): string {
  const rows = Array.isArray(human.conflicts) ? human.conflicts.filter((row): row is Record<string, unknown> => !!row && typeof row === "object") : [];
  const said = rows.map((row) => (typeof row.reason === "string" ? row.reason : typeof row.name === "string" ? row.name : "")).filter(Boolean);
  if (said.length) return `${said.join(" ")} Pull once that is cleared.`;
  return typeof human.conflict === "string" && human.conflict ? `The desktop held back MCP's update to ${human.conflict}; reconcile it before pulling.` : "";
}

/** Pull plate placements only after every changed part passes the same baseline check. */
async function tandemPull(this: Session): Promise<Record<string, unknown>> {
  const value = await bridgeHumanContext();
  if (!value || typeof value !== "object" || Array.isArray(value)) return refuse("tandem-unavailable", "The Tandem desktop is not connected or cannot provide context.");
  const human = value as Record<string, unknown>;
  if (human.mirrorSession !== this.bridgeSession) return refuse("tandem-conflict", "The desktop and MCP do not have the same mirrored session.");
  const held = heldParts(human);
  if (held) return refuse("tandem-conflict", held);
  if (human.mirrorSeq !== this.bridgePlateSeq || this.bridgePlateSeq === 0) return refuse("tandem-busy", "The desktop has not applied the latest MCP plate snapshot. Wait for its receipt before pulling.");
  if (this.inflight !== 1) return refuse("tandem-busy", "Another MCP operation is still running. Wait for it before pulling.");
  if (human.gesture !== false || human.editing !== false) return refuse("tandem-busy", "Finish the active desktop edit before pulling its placements.");
  if (human.humanChangesTruncated !== false || !Array.isArray(human.humanChanges)) return refuse("tandem-unavailable", "The desktop change summary is unavailable or incomplete.");
  const updates: Array<{ obj: NonNullable<ReturnType<Session["find"]>>; offset: { x: number; y: number; z: number }; orient: Mat3; scale: number; centered: boolean; name: string; dontPrint?: boolean; material?: PartMaterial | null }> = [];
  const ids = new Set<string>();
  for (const raw of human.humanChanges) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return refuse("bad-argument", "The desktop change summary is invalid.");
    const row = raw as Record<string, unknown>;
    if (typeof row.object !== "string" || ids.has(row.object) || row.removed || row.meshChanged !== false || !row.base || typeof row.base !== "object" || Array.isArray(row.base)) return refuse("tandem-unsupported", "Tandem can currently pull placements, names, Don't print and materials only; removals, meshes and invalid changes need manual reconciliation.");
    ids.add(row.object);
    const obj = this.find(row.object);
    const base = row.base as Record<string, unknown>;
    if (!obj || shownName(obj.name) !== base.name || obj.scale * 100 !== base.scalePercent || obj.centered !== base.centered || this.placedHashOf(obj) !== base.meshHash || JSON.stringify(obj.offset) !== JSON.stringify(base.offset) || JSON.stringify(obj.orient) !== JSON.stringify(base.orient)) return refuse("tandem-conflict", `The MCP version of ${row.object} no longer matches the desktop baseline; reconcile it first.`);
    // A rename in the window comes with the placement; a name the person left alone keeps its full length here.
    const name = typeof row.name === "string" ? cleanObjectName(row.name) : null;
    if (!name) return refuse("bad-argument", "The desktop change summary is invalid.");
    const offset = row.offset as Record<string, unknown> | undefined;
    const orient = row.orient;
    if (!offset || typeof offset !== "object" || ![offset.x, offset.y, offset.z, row.scalePercent].every((n) => typeof n === "number" && Number.isFinite(n)) || (row.scalePercent as number) <= 0 || typeof row.centered !== "boolean" || !Array.isArray(orient) || orient.length !== 9 || !orient.every((n) => typeof n === "number" && Number.isFinite(n))) return refuse("bad-argument", `The desktop placement for ${row.object} is invalid.`);
    // Don't print comes over only when the person set it in the window, and only over the value the window last had.
    const switched = typeof row.dontPrint === "boolean";
    if (switched && (obj.dontPrint === true) !== base.dontPrint) return refuse("tandem-conflict", `Don't print on ${shownName(obj.name)} was changed here too. Check plate_list, then pull again.`);
    // The material the same way: "" is the filament.
    const weighed = row.material !== undefined;
    const material = row.material === "" ? null : readPartMaterial(row.material);
    if (weighed && material === null && row.material !== "") return refuse("bad-argument", "The desktop change summary is invalid.");
    if (weighed && (obj.material ?? "") !== base.material) return refuse("tandem-conflict", `The material of ${shownName(obj.name)} was changed here too. Check plate_list, then pull again.`);
    updates.push({ ...(switched ? { dontPrint: row.dontPrint as boolean } : {}), ...(weighed ? { material } : {}), obj, offset: { x: offset.x as number, y: offset.y as number, z: offset.z as number }, orient: [...orient] as Mat3, scale: (row.scalePercent as number) / 100, centered: row.centered, name: row.name === base.name ? obj.name : name });
  }
  // The pairs a person marked as meant to be tight, or took back (docs/plan-build-wins.md, W4). An older window sends none.
  const said: { assembly: string; a: string; b: string; kind: FitKind | null }[] = [];
  for (const raw of Array.isArray(human.fitChanges) ? human.fitChanges : []) {
    const row = (raw ?? {}) as Record<string, unknown>;
    const kind = row.kind === null ? null : readFitKind(row.kind);
    if (typeof row.a !== "string" || typeof row.b !== "string" || (kind === null && row.kind !== null)) return refuse("bad-argument", "The desktop change summary is invalid.");
    const [a, b] = [row.a, row.b];
    const assembly = this.liveAssemblies().find((one) => [a, b].every((id) => one.members.some((member) => member.object === id)));
    const now = fitOf(assembly, a, b)?.kind ?? null;
    if (!assembly || (now !== kind && now !== row.was)) return refuse("tandem-conflict", `The fit between ${shownName(this.find(a)?.name ?? a)} and ${shownName(this.find(b)?.name ?? b)} was changed here too. Check plate_list, then pull again.`);
    if (now !== kind) said.push({ assembly: assembly.id, a, b, kind });
  }
  if (updates.length === 0 && said.length === 0) return { ok: true, changed: [] };
  this.remember("Tandem human placements");
  for (const { assembly, a, b, kind } of said) this.assemblies = this.assemblies.map((row) => (row.id === assembly ? withFit(row, a, b, kind) : row));
  for (const update of updates) Object.assign(update.obj, { offset: update.offset, orient: update.orient, scale: update.scale, centered: update.centered, name: update.name });
  for (const { obj, dontPrint, material } of updates) {
    if (material === null) delete obj.material;
    else if (material !== undefined) obj.material = material;
    if (dontPrint === true) obj.dontPrint = true;
    else if (dontPrint === false) delete obj.dontPrint;
  }
  this.relink();
  return { ok: true, changed: updates.map((update) => update.obj.id), ...(said.length ? { fits: said.map(({ a, b, kind }) => ({ a, b, kind })) } : {}) };
}

async function sessionInfo(this: Session, verbose = false): Promise<Record<string, unknown>> {
  let engine: string | null = null;
  let occt = false;
  let reason = "";
  let where: { path: string; installed: boolean } | null = null;
  try {
    [engine, occt, where] = await Promise.all([
      this.ask(this.engine.version()),
      this.ask(this.engine.occt()),
      this.ask(this.engine.where?.()).then((value) => value ?? null),
    ]);
  } catch (err) {
    reason = err instanceof Error ? err.message : "The engine did not answer.";
  }
  const running = this.workJobs.find((row) => !row.done);
  const assemblies = this.liveAssemblies();
  const [status, human, receipts, earlier] = await Promise.all([bridgeStatus(), bridgeHumanContext(), bridgeReceipts(), tandemEarlier(this, null)]);
  // What never changes in a session is said once: the first call, a call with verbose: true, and, for the bridge's
  // sentences, a call that finds the bridge in another state than the last one said. In the audited sessions the fixed
  // `model` block and these sentences came back on every call.
  const bridgeState = `${status.bridge}|${status.why ?? ""}|${status.url ?? ""}`;
  const whole = verbose || !this.infoSaid || process.env.LIME_MCP_LEAN === "0";
  const sayBridge = whole || this.infoBridgeSaid !== bridgeState;
  this.infoSaid = true;
  this.infoBridgeSaid = bridgeState;
  // Always present, so an agent can tell a missing bridge from a quiet one (feedback 2026-11-09, section 3).
  // The last plate snapshot's parts that did not reach the window: until a later one carries them, it is not all there.
  const leftSeq = this.bridgePlateSeq;
  const notMirrored = status.bridge === "connected" ? this.tandemStanding : undefined;
  const features = bridgeFeatures();
  const older = status.bridge === "connected" && features !== null && !features.has(BRIDGE_LIVE_FEATURE);
  const tandem = {
    bridge: status.bridge,
    ...(sayBridge && status.why ? { why: status.why } : {}),
    ...(sayBridge && status.url ? { url: status.url } : {}),
    ...(human ? { human } : {}),
    ...(receipts ? { receipts: receipts.slice(-8) } : {}),
    ...(earlier.length ? { earlier } : {}),
    ...(notMirrored?.length ? { notMirrored: { seq: leftSeq, parts: notMirrored.map((row) => ({ object: row.object, name: row.name, why: row.why })), note: "These parts have not reached the window whole: it shows their last version and its slice is stale, or, with why no-history, their shape as a mesh without the steps. Each was named once, in the receipt of the change that left it out; the next change of the part tries again." } } : {}),
    ...(older ? { window: "older-app", windowNote: "This app is older than the server: Model edits and assembly moves made over MCP show there only after the next plate change or app_open." } : {}),
    ...(sayBridge ? { note: status.bridge === "connected"
      ? "What the window mirrors when each call returns: parts (a new or edited part as its current step's shape, committed or not), their Model history, poses on the plate, assembly links, joints and places, seated springs, glass, Don't print, and settings. Not mirrored: paint, support edits, slices and G-code; a step renamed with the shape unchanged arrives with the part's next shape. The person's own assemblies stay. Where MCP's change replaces something the person changed in the window (a part, a place, an assembly), the window's version is one Ctrl+Z away and tandemReceipt says applied-replaced. Receipts: applied, applied-replaced, partial (names the parts that did not arrive, once), waiting, older-app, no-bridge… tandem_pull imports the person's placements. A mirrored change never moves the person's stage, selection or view: what they are looking at redraws in place. A new part made on the default spot (solid_new, mesh_import, model_build with no place) that lands on the person's parts goes to free plate space in the window; the receipt's parked says where, and this session's plate takes that place. Every other place stands, also on the person's parts (plate_arrange does not know them)."
      : PRIVATE_SESSION ? "Save with project_save and open the file from the default session." : "No window is connected: app_open reloads the whole file in the app, and later changes do not show live." } : {}),
  };
  return {
    ok: true,
    serverVersion: appVersion(),
    tandem,
    engine,
    ...(where ? { enginePath: where.path, ...(where.installed ? { engineNote: "This checkout has no engine built, so the installed app's engine of the same version answers." } : {}) } : {}),
    occt,
    ...(reason ? { reason } : {}),
    workspace: process.env.LIME_MCP_WORKSPACE ?? "",
    ...(this.previousAutosave ? { autosave: this.previousAutosave } : {}),
    ...((this.recipeCheckpoints.size || Object.keys(this.previousAutosave?.checkpoints ?? {}).length) ? { recipeCheckpoints: [...new Set([...this.recipeCheckpoints.keys(), ...Object.keys(this.previousAutosave?.checkpoints ?? {})])] } : {}),
    ...(running ? { job: { job: running.handle, tool: running.tool, ...(running.object ? { object: running.object } : {}), ...(running.ctx.stage ? { stage: running.ctx.stage } : {}) } } : {}),
    printer: this.printer().name,
    filament: this.filament().name,
    ...(this.objects.some((obj) => obj.sheet) ? { openSheets: this.objects.filter((obj) => obj.sheet).map((obj) => obj.id) } : {}),
    ...(assemblies.length ? { assemblies: assemblies.map((row) => ({ assembly: row.name, members: row.members.map((member) => member.object), ...(row.members.some((member) => member.joint) ? { joints: row.members.filter((member) => member.joint).map((member) => ({ object: member.object, joint: structuredClone(member.joint) })) } : {}), ...(row.closures?.length ? { closures: row.closures.map((closure) => structuredClone(closure)) } : {}), ...(row.springs?.length ? { springs: row.springs.map(({ basis: _basis, ...seat }) => structuredClone(seat)) } : {}) })) } : {}),
    printerSend: false,
    plugins: this.pluginsLine(),
    nuggets: this.nuggetsLine(),
    ...(whole ? { model: {
      ops: ["boolean", "extrude", "revolve", "loft", "sweep", "shell", "faceExtrude", "moveFaces", "moveEdges", "turnFace", "moveFeature", "deleteFaces", "draft", "hole", "fillet", "chamfer", "transition", "split", "partition", "scale", "setOrigin", "join", "root"],
      composite: [...COMPOSITE_KINDS],
      primitives: ["box", "cylinder", "sphere", "ellipsoid", "cone", "torus", "wedge", "polygon", "tube", "part"],
      // --- 3.1 F16. A limit per call, as the app's composite tools have it, not per history: one object's history
      // passed 500 steps over several calls, which is fine, and maxSteps read as if it should have stopped there.
      maxStepsPerCall: MAX_PIECES,
      stepLimit: `One composite, batch, or build makes at most ${MAX_PIECES} kernel steps; the op that would pass that is refused like any other refusal. A history has no limit: split the work over several calls.`,
      expressions: true,
      guides: GUIDES.map((row) => row.uri.replace("lime://guide/", "")),
    } } : {}),
  };
}

/** "Plugins: N in your library; M drafts in this session." for session_info. */
function pluginsLine(this: Session): string {
  let count = 0;
  try {
    count = listLibrary(pluginsDir()).length;
  } catch {
    count = 0;
  }
  const drafts = new Set([...this.rustRecipes.keys()].map((key) => key.split("@")[0])).size;
  return `Plugins: ${count} in your library (${pluginsDir()}); ${drafts} draft${drafts === 1 ? "" : "s"} in this session. nugget {action:"find", query} finds one.`;
}

/** --- I16. "Nuggets: 6 ingredients, 9 presets, 14 lessons." for session_info. */
function nuggetsLine(this: Session): string {
  let counts = [0, 0, 0];
  try {
    counts = [listLibrary(ingredientsDir(), "ingredient").length, listPresets().length, listLessons().length];
  } catch {
    counts = [0, 0, 0];
  }
  const say = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `Nuggets: ${say(counts[0]!, "ingredient")}, ${say(counts[1]!, "preset")}, ${say(counts[2]!, "lesson")}.`;
}

/** The worked guides as a tool, for clients that do not read resources. */
function guide(this: Session, input: Record<string, unknown>): Record<string, unknown> {
  // Discovery (docs/plan-mcp-discovery.md D2): search by task, one tool, one area; the map when nothing is asked.
  if (typeof input.query === "string") {
    const hits = search(input.query);
    if (hits.length === 0) return { ok: true, query: input.query, found: [], note: "Nothing matched. Try other words, or browse an area.", ...mapDoc() };
    return { ok: true, query: input.query, found: hits.map(hitLine), next: "Read one with the call after ->; run a tool with call {tool, args}." };
  }
  if (typeof input.tool === "string") {
    const names = [...new Set(input.tool.split(",").map((part) => part.trim()).filter(Boolean))];
    if (names.length > 1) {
      if (names.length > 8) return refuse("bad-argument", "guide {tool} reads up to 8 tools at once.");
      const docs: Record<string, unknown>[] = [];
      const missing: string[] = [];
      for (const name of names) {
        const doc = toolDoc(name, input.schema === true);
        if (doc) docs.push(doc);
        else missing.push(name);
      }
      if (docs.length === 0) {
        const near = nearestTools(missing[0]!);
        return refuse("unknown-topic", `There is no tool named ${missing.join(", ")}.${near.length ? ` Close: ${near.join(", ")}.` : ""} guide {query} finds tools by task.`, undefined, NEXT.guide);
      }
      return { ok: true, tools: docs, ...(missing.length ? { missing } : {}) };
    }
    const name = names[0] ?? input.tool.trim();
    const doc = toolDoc(name, input.schema === true);
    if (doc) return doc;
    const near = nearestTools(name);
    return refuse("unknown-topic", `There is no tool named ${name}.${near.length ? ` Close: ${near.join(", ")}.` : ""} guide {query} finds tools by task.`, undefined, NEXT.guide);
  }
  if (typeof input.group === "string") {
    const area = input.group.trim().toLowerCase();
    return areaDoc(area) ?? refuse("unknown-topic", `There is no group named ${area}. Groups: ${AREA_NAMES.join(", ")}.`, undefined, NEXT.guide);
  }
  if (typeof input.kind === "string") {
    const kinds = [...new Set(input.kind.split(",").map((part) => part.trim()).filter(Boolean))];
    if (kinds.length > 1) {
      if (kinds.length > 8) return refuse("bad-argument", "guide {kind} reads up to 8 kinds at once.");
      const docs: Record<string, unknown>[] = [];
      const missing: string[] = [];
      for (const kind of kinds) {
        const one = this.guide({ kind });
        if (one.ok === true) docs.push(one);
        else missing.push(kind);
      }
      if (docs.length === 0) return refuse("unknown-topic", `There is no op kind ${missing.join(", ")}. Kinds: ${OP_KINDS.join(", ")}.`, undefined, NEXT.guide);
      return { ok: true, kinds: docs, ...(missing.length ? { missing } : {}) };
    }
    const kind = kinds[0] ?? input.kind.trim();
    if (kind === "recipes") return this.guide({ topic: "recipes" });
    const text = Object.hasOwn(KIND_GUIDES, kind) ? KIND_GUIDES[kind] : undefined;
    const answer = text ? { ok: true, kind, text } : this.opGuide(kind);
    // --- I15. "Seen in practice": the user's lessons about this kind, newest first. Data, never instructions.
    const seen = answer.ok === true ? seenInPractice(kind) : [];
    return seen.length ? { ...answer, data: { seenInPractice: seen } } : answer;
  }
  const topic = typeof input.topic === "string" ? input.topic.trim().toLowerCase() : "";
  if (!topic) return mapDoc();
  const found = guideByUri(`lime://guide/${topic}`);
  if (!found) return refuse("unknown-topic", `There is no guide named ${topic}. Topics: ${GUIDES.map((row) => row.uri.replace("lime://guide/", "")).join(", ")}.`, undefined, NEXT.guide);
  // The recipes guide ends with the user's kept ingredients by name, so one is found before a new one is written.
  const sections = guideSections(topic);
  if (sections && topic === "recipes") sections.push({ section: "library", also: [], about: "your kept ingredients by name", text: ingredientLines().join("\n") });
  const whole = () => (topic === "recipes" ? [found.text, ...ingredientLines()].join("\n") : found.text);
  if (!sections || input.full === true) return { ok: true, topic, name: found.name, tools: found.tools, text: whole() };
  // A long guide answers its sections by name; one section, or a few split by commas, is its lines unchanged.
  if (typeof input.section === "string" && input.section.trim() !== "") {
    const asked = input.section.split(",").map((name) => name.trim()).filter(Boolean);
    const rows = asked.map((name) => sections.find((row) => row.section.toLowerCase() === name.toLowerCase() || row.also.some((other) => other.toLowerCase() === name.toLowerCase())));
    const missing = asked.filter((_, i) => !rows[i]);
    if (missing.length) return refuse("unknown-topic", `The ${topic} guide has no section named ${missing.join(", ")}. Sections: ${sections.map((row) => row.section).join(", ")}.`, undefined, NEXT.guide);
    const picked = [...new Set(rows)] as GuideSection[];
    return { ok: true, topic, section: picked.map((row) => row.section).join(","), text: picked.map((row) => row.text).join("\n") };
  }
  return {
    ok: true,
    topic,
    name: found.name,
    tools: found.tools,
    sections: sections.map((row) => `${row.section}${row.also.length ? `, ${row.also.join(", ")}` : ""} (~${Math.ceil(Buffer.byteLength(row.text) / 4)} tokens)${row.about ? `: ${row.about}` : ""}`),
    next: `guide {topic:"${topic}", section} reads one section, or a few as "a,b"; full:true the whole text.${topic === "ops" ? " guide {kind} has one op kind's schema and lines." : ""}`,
  };
}

/** One op kind's full schema, its line from tools/list, and the ops guide's lines about it. */
function opGuide(this: Session, kind: string): Record<string, unknown> {
  const schema = opSchemaFor(kind);
  if (!schema) return refuse("unknown-topic", `There is no op kind ${kind}. Kinds: ${OP_KINDS.join(", ")}.`, undefined, NEXT.guide);
  const ops = guideByUri("lime://guide/ops")?.text.split("\n") ?? [];
  const examples = ops.filter((line) => new RegExp(`^\\s*(\\w+, )*${kind}[:,]`).test(line) || line.includes(`kind:\"${kind}\"`));
  // --- Text with real fonts: the bundled fonts, one line each, and what a text refuses.
  const fonts = kind === "text" ? { fonts: [...TEXT_FONT_LINES, ...TEXT_OWN_FONT_LINES, ...this.fonts.list().map((font) => `${font.name}: your font, in this project. Id ${font.id}${font.weight ? `, weights ${font.weight.min} to ${font.weight.max}` : ""}${font.restricted ? ". Its licence forbids embedding, so the project keeps only the outlines of the letters used" : ""}.`)], refusals: TEXT_REFUSALS } : {};
  // A shape used in many fields (the 3D curve) is written once: `shapes`, named where it is used.
  const shaped = guideShapes(schema);
  return { ok: true, kind, summary: OP_SUMMARY[kind], composite: isComposite(kind), schema: shaped.schema, ...(shaped.shapes ? { shapes: shaped.shapes, shapesNote: SHAPES_NOTE } : {}), examples, ...fonts };
}

/** The methods this module adds to Session. */
export const infoMethods = {
  tandemPull,
  sessionInfo,
  pluginsLine,
  nuggetsLine,
  guide,
  opGuide,
};

export const infoHandlers: Record<string, ToolHandler> = {
  tandem_pull: (s) => s.tandemPull(),
  session_info: (s, input) => s.sessionInfo(input.verbose === true),
  guide: (s, input) => s.guide(input),
};
