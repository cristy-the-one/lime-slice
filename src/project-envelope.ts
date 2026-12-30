/**
 * A `.lime` project file. Version 1 embeds one mesh so the file opens on its own.
 * Version 2 is a plate of objects. `migrations[1]` wraps a version 1 document into
 * that plate. A plate that is still one object with no per-object settings and no
 * support paint is written back as version 1 and omits `objects`. Support paint is
 * an optional field on each plate object, so a plate file without it still opens.
 * `brep` is that same kind of field: the object's solid, present only after Model has a session.
 * Version 3 is the version 2 plate whose `brep` this app writes in Open CASCADE's binary format, as the
 * engine writes it, not STEP. A `brep` is told by its first bytes (`isBrep`), not by the version: a
 * version 3 file can still carry a STEP `brep` not yet written again. `migrations[2]` takes a version 2
 * file as it is. An app before version 3 refuses a version 3 file.
 * Version 4 is the version 3 plate with its big binary records (a mesh, a solid, a root STEP) compressed: such a
 * record keeps `name`, `byteLength`, and `hash` of the original bytes, and holds the bytes as `encoding` and `data`
 * (`gzip+base64`) in place of `bytesBase64`. `src/project-codec.ts` writes and reads that form. A version 4 file
 * is always a plate, even for one plain object. `parseProject` and `serializeProject` here are the plain layer
 * under it, with every record as `bytesBase64`. A version 3 file reads as before.
 * `modelTree` is another: the object's Model history. A damaged one is left out and the part opens.
 * `modelTools` keeps the trees of tools that left the plate while a saved join names them.
 * `heldPieces` keeps the pieces a split to print for an export target holds off the plate (`HeldPiece`).
 * `assemblies` holds plate objects at poses relative to each other (`src/assembly.ts`); an older app ignores it.
 * `modelPose` and `meshSeatMm` place the object in Model's shared space; without them it sits where its file put it.
 * `workplane` is that object's local U, V, W frame, in its own frame. Without it the frame is the global one.
 * A later version adds a function to `migrations` at index `n` that rewrites version `n`
 * into version `n + 1`. `applyMigrations` is that hook.
 * `thumbnail` and `summary` are optional and do not change the version. They are written first.
 * A reader that does not know them still opens the file. See `docs/lime-explorer-preview.md`.
 *
 * This module is the envelope: it reads and writes everything but the Model sections (each object's `modelTree`,
 * `modelTools`, `heldPieces`), which it takes as they were (`ModelSections`) unless it is handed their reader. The reader
 * is `src/project-model.ts`, and `src/project.ts` joins the two for the MCP server and the tests. The app reads the
 * envelope at once and loads the reader only for a file that has such a section, so Model's tree code is not in its
 * first chunk.
 */
import { KLIPPER_NUMBERS, type PrinterProfile } from "./profiles.ts";
import type { LayerAction } from "./layer-actions.ts";
import type { PresetSettings } from "./presets.ts";
import { readPresetSettings } from "./presets.ts";
import { fanDefaults, readFan, type FanSettings } from "./fan.ts";
import { fnv1aHex } from "./slice-action.ts";
import { base64ToBytes, bytesToBase64 } from "./base64.ts";
import { parseOverrides, type OverrideDocument } from "./overrides.ts";
import { readChain, readJointLimits, readPivot } from "./chain.ts";
import { plateFileIsVersion2, readPlateSettings, settingsEmpty, type PlateFileObject } from "./plate.ts";
import { readStudy } from "./sim/study-data.ts";
import { isGlow, readPartColour } from "./part-colour.ts";
import { readLook } from "./looks.ts";
import { readPartMaterial } from "./part-material.ts";
import { isGlobalFrame, readWorkplane } from "./workplane.ts";
import { dropEmptyReinforce, readReinforcement } from "./reinforcement.ts";
import { GROW_MAX, type EditEntry } from "./support-edit-list.ts";
import type { Affine } from "./model-space.ts";
import { readSeamPaint } from "./seam-paint.ts";
import { readPaint } from "./support-paint.ts";
import type { SiteSpec } from "./support-edits.ts";
import { readSummary, readThumbnail, summaryForWire, thumbnailForWire, type ProjectSummary, type ProjectThumbnail } from "./project-thumb.ts";
import { PARAM_NAME } from "./modeling/expr.ts";
import { provenanceOf, type Provenance } from "./recipe/provenance.ts";
import type { NodeId } from "./model-tree.ts";
import { readAssemblies, type Assembly } from "./assembly.ts";
import { type Point3, dot } from "./vec.ts";
import { isNumber } from "./values.ts";

/**
 * The newest version this app reads and writes. A save writes it only when the project holds something an older app
 * would lose or misread (`projectNeedsLatest`); any other project is written as `PLAIN_PROJECT_VERSION`, byte for byte
 * what 7.1.2 wrote, so it still opens there. 7.1.2 and older refuse a newer file with "This project is version 5. This
 * app opens up to version 4." instead of opening it with History steps or fields silently dropped.
 */
export const PROJECT_VERSION = 5;

/** What a project with nothing new is written as: the version 7.1.2 reads and writes. */
export const PLAIN_PROJECT_VERSION = 4;

/**
 * The step kinds a version 4 project (7.1.2 and older) could hold: frozen history, never extended. A step of any other
 * kind (sweep with a spine, sheet, sew, thicken, trimSplit, replaceFace, splitFace, patch, blendSurface, and any kind
 * added later, such as S6's nurbsSurface) makes the project version 5 with no change here.
 */
const VERSION_4_STEP_KINDS: ReadonlySet<string> = new Set([
  "boolean", "chamfer", "draft", "extrude", "faceExtrude", "fillet", "group", "hole", "join", "lettering", "loft",
  "moveFaces", "partition", "revolve", "root", "scale", "shell", "split", "transition", "unify",
]);

/** Fields added to version 4 step kinds after 7.1.2: an older app drops them and builds another shape. */
const NEWER_STEP_FIELDS: Readonly<Record<string, readonly string[]>> = {
  fillet: ["continuity", "rho", "variable"],
  loft: ["guides", "startCondition", "endCondition", "closed", "smoothing", "maxDegree"],
};

function isPlainRow(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when a stored step (or a step inside a group) is one 7.1.2 cannot read as written. */
function stepNeedsLatest(op: unknown): boolean {
  if (!isPlainRow(op) || typeof op.kind !== "string") return false;
  if (!VERSION_4_STEP_KINDS.has(op.kind)) return true;
  if ((NEWER_STEP_FIELDS[op.kind] ?? []).some((field) => op[field] !== undefined)) return true;
  // A loft's point (apex) section.
  if (op.kind === "loft" && Array.isArray(op.sections) && op.sections.some((section) => isPlainRow(section) && section.apex !== undefined)) return true;
  if (op.kind === "group" && Array.isArray(op.steps) && op.steps.some(stepNeedsLatest)) return true;
  return false;
}

/**
 * True when anything under `value` is a shape 7.1.2 misreads: a `nurbs` profile or curve segment, or a sketch spline
 * drawn by control points (mode "cv", weights, knots, multiplicities or a degree), which it reopens as through-points.
 */
function shapeNeedsLatest(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (Array.isArray(value)) return value.some((item) => shapeNeedsLatest(item, depth + 1));
  if (!isPlainRow(value)) return false;
  if (value.kind === "nurbs") return true;
  if (value.kind === "spline" && (value.mode === "cv" || value.weights !== undefined || value.knots !== undefined || value.mults !== undefined || value.degree !== undefined)) return true;
  for (const key in value) if (shapeNeedsLatest(value[key], depth + 1)) return true;
  return false;
}

/** True when one saved Model history (`modelTree`) holds a step, field or shape 7.1.2 would lose or misread. */
function treeNeedsLatest(tree: unknown): boolean {
  if (!isPlainRow(tree)) return false;
  if (stepNeedsLatest(tree.rootFeature)) return true;
  if (Array.isArray(tree.nodes) && tree.nodes.some((node) => isPlainRow(node) && stepNeedsLatest(node.op))) return true;
  return shapeNeedsLatest(tree);
}

/**
 * True when the document `projectWire` built needs `PROJECT_VERSION` (5): some object's, tool's or held piece's Model
 * history uses a step kind, a step field or a shape that 7.1.2 would drop or read differently. Every writer goes
 * through `projectWire` (window save, autosave, and the MCP server's project_save via `encodeProject`).
 */
export function projectNeedsLatest(wire: Record<string, unknown>): boolean {
  for (const list of [wire.objects, wire.modelTools, wire.heldPieces]) {
    if (!Array.isArray(list)) continue;
    // An object marked an open sheet (`PlateObject.sheet`): 7.1.2 would drop the mark and slice it as a solid.
    if (list.some((holder) => isPlainRow(holder) && (holder.sheet === true || treeNeedsLatest(holder.modelTree)))) return true;
  }
  return false;
}

export type SettingsLevel = "simple" | "advanced" | "expert";

export interface ProjectMesh {
  name: string;
  /** Original mesh bytes (STL, 3MF, or STEP), base64. Not a path. */
  bytesBase64: string;
  byteLength: number;
  /** FNV-1a 64 of those bytes. */
  hash: string;
}

export interface ProjectPlacement {
  orient: [number, number, number, number, number, number, number, number, number];
  scale: number;
  centered: boolean;
  offset: { x: number; y: number; z: number };
  stepTolerance: number;
}

/** A project's printer. One saved before fan settings has no fan, and opens with the active filament's. */
export type ProjectProfile = Omit<PrinterProfile, keyof FanSettings> & Partial<FanSettings>;

/**
 * What the app holds after a project opens. `version` is its layout, not the file's number:
 * 1 is one mesh. 2 keeps that mesh as the first object and adds `objects`, and is written as `PROJECT_VERSION`.
 * Support edits keep birth sites, not walk ids.
 */
export interface LimeProject {
  version: 1 | 2;
  mesh: ProjectMesh;
  placement: ProjectPlacement;
  settings: PresetSettings;
  /** Written as null since presets became profiles. Kept so older files still read. */
  preset: string | null;
  profile: ProjectProfile;
  level: SettingsLevel;
  supportEdits: EditEntry[];
  /** Present only when the user added a height range or a modifier volume. */
  overrides?: OverrideDocument;
  /**
   * Present only for a multi-object plate, or one object with its own settings.
   * Omitted on version 1 so an older app still opens a one-object file.
   */
  objects?: PlateFileObject[];
  /** Omitted for all-at-once, so a project saved before sequential printing still opens. */
  printOrder?: "sequential";
  /** Omitted at 0, which means the nozzle radius plus one line width. */
  sequentialClearanceMm?: number;
  sequentialGantryMm?: number;
  /** Pauses and filament changes from the layer slider. Omitted when there are none. */
  layerActions?: LayerAction[];
  /**
   * The Model trees of tools that left the plate, kept because a saved join takes its tool from them. A join names its
   * tool by `id`. Omitted when there are none.
   */
  modelTools?: ToolTree[];
  /** Omitted when no split to print for an export target holds a piece. */
  heldPieces?: HeldPiece[];
  /**
   * Plate objects held at poses relative to each other (`src/assembly.ts`). Each member's solved pose is also its
   * object's `modelPose`, so an app that ignores this key draws the same assembly. Omitted when there are none.
   */
  assemblies?: Assembly[];
  /**
   * What the MCP server builds from, kept as it wrote it: its named parameters, its stored parts, and each object's
   * model_build recipe. The app writes it back on save. History reads a recipe to show "Built by a recipe".
   * Omitted when there is none.
   */
  mcpModel?: Record<string, unknown>;
  /**
   * --- Plugin steps (docs/plan-recipe-plugins.md D7). The project's own copy of each plugin its parts' stamped steps
   * name, by the SHA-256 of the code: the whole `.rs` file. So the project rebuilds where the library lacks the plugin.
   * Omitted when there are none.
   */
  plugins?: Record<string, string>;
  /**
   * --- Text milestone 4 (docs/plan-text-on-curves-and-fonts.md D5). The project's own copy of each font of the person's that
   * its text steps use, by the SHA-256 of the file (`.n` after it for the n-th face of a collection), so the project rebuilds
   * and edits on a computer that does not have the font. A font whose licence forbids embedding holds a pack instead: the
   * outlines, advances and kerning of the letters its texts use. Omitted when no text uses a font of the person's.
   */
  fonts?: Record<string, ProjectMesh>;
  /**
   * --- A6. Named parameters, in evaluation order: a number, or an expression such as "wallH / 2".
   * Omitted when there are none. Older files keep the numbers under `mcpModel.params`; the MCP
   * still reads that, and writes this field.
   */
  parameters?: Record<string, string | number>;
  /**
   * docs/plan-kicad-parts.md D12. Where a named parameter's value came from, its tolerance, or that it was guessed, by
   * name. Omitted when none says, so an older file stays as it was; an older app ignores it.
   */
  parameterProvenance?: Record<string, Provenance>;
  /** Read only: the names of objects whose Model history was damaged and left out. */
  unreadHistory?: string[];
  /**
   * Read only: the Model sections of a file read without their reader (`parseProjectWith(text, null)`), as the file held
   * them. `readModelSections` (./project-model.ts) turns the project into the one a full read gives; a save before that
   * writes each section back as it was. Never set on a project read in full.
   */
  modelSections?: ModelSections;
  /**
   * A PNG of the plate, written first in the file so Explorer can lift it out.
   * Omitted when it is missing, damaged, or drawn from different geometry.
   */
  thumbnail?: ProjectThumbnail;
  /** Name, printer, and a few numbers for the preview card. Omitted when there is nothing to say. */
  summary?: ProjectSummary;
}

export type { ProjectSummary, ProjectThumbnail };

/** A tool's tree kept for a join after its object left the plate: the object's id and name, and its tree as an object keeps one. */
export interface ToolTree {
  id: string;
  name: string;
  modelTree: NonNullable<PlateFileObject["modelTree"]>;
}

/**
 * --- Split to print, D12. A piece of a cut for an export target, which Model holds off the plate: the part's plate object
 * (`object`), the cut's step in its tree (`node`), and the part number (`index`, from 2), or `pins: true` for the cut's pins
 * (milestone 5). It keeps its mesh as a plate object does (`mesh`, `meshSeatMm`), so a reopened project draws, explodes
 * and exports the piece as it was cut. Its solid (`brep`) was saved too up to 4.2.0; it was half the file, so it is no
 * longer written, and a reopen cuts the solid again from its part when a call needs it. A `brep` an older file holds is
 * still read, and the piece opens from it. The cut's `pieces` and `pins` still say null for it, as an app before this wrote
 * them: that app ignores `heldPieces` and cuts the pieces again on export, and a file it saved reads here with its pieces
 * to cut again (`piecesToCut`).
 */
export interface HeldPiece {
  object: string;
  node: NodeId;
  /** The part number; absent on the pins' row. */
  index?: number;
  pins?: true;
  mesh: ProjectMesh;
  brep?: ProjectMesh;
  meshSeatMm?: number;
}

export type ProjectResult = { ok: true; project: LimeProject } | { ok: false; message: string };

/** Reads a plate file's Model sections: `modelSectionReader` in ./project-model.ts. */
export interface ModelSectionReader {
  /** Sets each object's tree (from `trees`, by index) on it, and returns the kept tools' trees and the names whose history was left out. */
  readTrees(objects: PlateFileObject[], trees: readonly unknown[], tools: unknown): { modelTools: ToolTree[]; unreadHistory: string[] };
  readHeldPieces(value: unknown, objects: readonly PlateFileObject[]): HeldPiece[];
}

/** What a plate file holds besides its objects and their Model sections, read. */
export interface PlateExtras {
  /** Read against the objects once the layout is known. */
  assemblies: unknown;
  mcpModel?: Record<string, unknown>;
  plugins?: Record<string, string>;
  fonts?: Record<string, ProjectMesh>;
  parameters?: Record<string, string | number>;
  parameterProvenance?: Record<string, Provenance>;
  overrides?: OverrideDocument;
  layerActions: LayerAction[];
  printOrder?: "sequential";
  sequentialClearanceMm?: number;
  sequentialGantryMm?: number;
  thumbnail?: ProjectThumbnail;
  summary?: ProjectSummary;
}

/** A plate file's Model sections as it held them, beside the rest of it read, so a reader can finish the project later. */
export interface ModelSections {
  /** Each plate object's `modelTree`, by the object's index. */
  trees: readonly unknown[];
  /** `modelTools`. */
  tools: unknown;
  /** `heldPieces`. */
  held: unknown;
  plate: {
    settings: PresetSettings;
    profile: ProjectProfile;
    level: SettingsLevel;
    preset: string | null;
    /** Without their trees. */
    objects: readonly PlateFileObject[];
    extras: PlateExtras;
  };
}

/** `steps[n]` rewrites a version-n document into version n+1 and sets `version` to n+1. */
export type Migration = (doc: Record<string, unknown>) => Record<string, unknown>;

/**
 * Index 0 would migrate a version-0 file, which was never written.
 * Index 1 wraps a version 1 file into one object, id `part`.
 * Index 2 takes a version 2 plate as it is: only what `brep` holds changed.
 * Index 3 takes a version 3 plate as it is: only how its binary records are stored changed.
 * Index 4 takes a version 4 plate as it is (see `PROJECT_VERSION`).
 */
const migrationSteps: Migration[] = [];
migrationSteps[1] = migrateVersion1;
migrationSteps[2] = (doc) => ({ ...doc, version: 3 });
migrationSteps[3] = (doc) => ({ ...doc, version: 4 });
// Index 4 takes a version 4 plate as it is: version 5 only marks a project that holds newer steps or shapes.
migrationSteps[4] = (doc) => ({ ...doc, version: 5 });
export const migrations: readonly Migration[] = migrationSteps;

/** The fingerprint of a buffer already read. The bytes of a mesh, a solid or a font are replaced, never written into. */
const fingerprints = new WeakMap<object, string>();

export function meshRecord(name: string, bytes: Uint8Array): ProjectMesh {
  // Every autosave comes here for every part, and reading each byte again was most of its time on a big plate.
  const key = bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes;
  let hash = fingerprints.get(key);
  if (hash === undefined) fingerprints.set(key, hash = fnv1aHex(bytes));
  return { name, bytesBase64: bytesToBase64(bytes), byteLength: bytes.byteLength, hash };
}

/** The plain text of a project: every binary record whole, as `bytesBase64`. A file is written by `encodeProject`. */
export function serializeProject(project: LimeProject): string {
  return JSON.stringify(projectWire(project), null, 2);
}

/**
 * The document a save writes, as a value: always a plate at `PROJECT_VERSION`. A one-object project with nothing of
 * its own becomes the plate of its one object, id `part`, as `migrations[1]` would make it.
 */
export function projectWire(project: LimeProject): Record<string, unknown> {
  const carried = carriedSections(project);
  const plate = project.version === 2 && carried.objects && plateFileIsVersion2(carried.objects) ? carried.objects : null;
  const own: PlateFileObject = { id: "part", name: project.mesh.name, mesh: project.mesh, placement: project.placement, supportEdits: project.supportEdits };
  const objects = (plate ?? [own]).map(stripEmptySettings);
  const shared = shareRootSteps([...objects, ...(plate ? carried.tools : [])], objects);
  const wire: Record<string, unknown> = {
    // Settled below, once the objects are in: 4 unless something needs 5. The key stays first.
    version: PLAIN_PROJECT_VERSION,
    settings: project.settings,
    preset: project.preset,
    profile: project.profile,
    level: project.level,
    objects: shared.slice(0, objects.length),
  };
  if (plate && carried.tools.length) wire.modelTools = shared.slice(objects.length);
  if (plate && carried.held.length) wire.heldPieces = carried.held;
  const assemblies = plate ? readAssemblies(project.assemblies, plate) : [];
  if (assemblies.length > 0) wire.assemblies = assemblies;
  // --- A8. The MCP record rides along, including each object's recipe. ---
  if (project.mcpModel) wire.mcpModel = project.mcpModel;
  const plugins = readPlugins(project.plugins);
  if (plugins) wire.plugins = plugins;
  if (project.fonts && Object.keys(project.fonts).length > 0) wire.fonts = project.fonts;
  const parameters = parametersForWire(project.parameters);
  if (parameters) wire.parameters = parameters;
  const provenance = readParameterProvenance(project.parameterProvenance);
  if (provenance) wire.parameterProvenance = provenance;
  if (project.overrides) wire.overrides = project.overrides;
  if (project.layerActions?.length) wire.layerActions = project.layerActions;
  if (plate && project.printOrder === "sequential") {
    wire.printOrder = "sequential";
    if (project.sequentialClearanceMm !== undefined && project.sequentialClearanceMm > 0) {
      wire.sequentialClearanceMm = project.sequentialClearanceMm;
    }
    if (project.sequentialGantryMm !== undefined && project.sequentialGantryMm > 0) {
      wire.sequentialGantryMm = project.sequentialGantryMm;
    }
  }
  if (projectNeedsLatest(wire)) wire.version = PROJECT_VERSION;
  return withPreview(project, wire);
}

/**
 * The objects, kept tools and held pieces a save writes: the project's own, or, for a project read without its Model
 * sections' reader, those sections as the file held them, each tree back on its object.
 */
function carriedSections(project: LimeProject): { objects?: PlateFileObject[]; tools: ToolTree[]; held: HeldPiece[] } {
  const sections = project.modelSections;
  if (!sections) return { objects: project.objects, tools: project.modelTools ?? [], held: project.heldPieces ?? [] };
  const index = new Map(sections.plate.objects.map((obj, i) => [obj.id, i]));
  const objects = project.objects?.map((obj) => {
    const tree = sections.trees[index.get(obj.id) ?? -1];
    return obj.modelTree === undefined && tree != null ? { ...obj, modelTree: tree as PlateFileObject["modelTree"] } : obj;
  });
  const rows = (value: unknown) => (Array.isArray(value) ? value : []);
  return { objects, tools: rows(sections.tools) as ToolTree[], held: rows(sections.held) as HeldPiece[] };
}

/** `thumbnail`, then `summary`, then the keys the file already had. Absent fields stay absent. */
function withPreview(project: LimeProject, body: Record<string, unknown>): Record<string, unknown> {
  const wire: Record<string, unknown> = {};
  const thumbnail = thumbnailForWire(project);
  const summary = summaryForWire(project.summary);
  if (thumbnail) wire.thumbnail = thumbnail;
  if (summary) wire.summary = summary;
  return Object.assign(wire, body);
}

/** Version 1 becomes one object. Plate settings stay on the document. The single mesh fields move onto that object. */
function migrateVersion1(doc: Record<string, unknown>): Record<string, unknown> {
  const mesh = doc.mesh;
  let name = "part";
  if (mesh && typeof mesh === "object" && !Array.isArray(mesh)) {
    const meshName = (mesh as { name?: unknown }).name;
    if (typeof meshName === "string" && meshName.trim()) name = meshName;
  }
  const object: Record<string, unknown> = {
    id: "part",
    name,
    mesh: doc.mesh,
    placement: doc.placement,
    supportEdits: doc.supportEdits ?? [],
  };
  const next: Record<string, unknown> = { ...doc, version: 2, objects: [object] };
  delete next.mesh;
  delete next.placement;
  delete next.supportEdits;
  return next;
}

function stripEmptySettings(object: PlateFileObject): PlateFileObject {
  const nonEmptyReinforce = dropEmptyReinforce(object.reinforcement ?? []);
  const { settings, reinforcement: _reinforce, ...rest } = object;
  return {
    ...rest,
    ...(settingsEmpty(settings) ? {} : { settings }),
    ...(nonEmptyReinforce.length > 0 ? { reinforcement: nonEmptyReinforce } : {}),
  };
}

export type StepRecord = { name: string; bytesBase64?: string; byteLength: number; hash: string };

export const recordId = (record: StepRecord) => `${record.hash}:${record.byteLength}`;

/** A plate object, or a tool's tree kept for a join: what holds bytes and a tree. */
type TreeHolder = Pick<PlateFileObject, "modelTree"> & { mesh?: ProjectMesh; brep?: ProjectMesh };

/**
 * Bytes the file holds in full, by hash and length: every mesh and solid. Root STEPs written in
 * full join after them, in object order, then the kept tools' in theirs. The first of each wins,
 * on write and on read alike.
 */
export function bytesPool(objects: readonly TreeHolder[]): Map<string, string> {
  const pool = new Map<string, string>();
  for (const obj of objects) {
    for (const record of [obj.mesh, obj.brep]) if (record && !pool.has(recordId(record))) pool.set(recordId(record), record.bytesBase64);
  }
  return pool;
}

/**
 * A root STEP whose bytes the file already holds (a copy's root, or a tree on its root step) is
 * written as its name, hash, and length alone. Telo's root is 17 MB of base64. `objects` are the plate objects, whose
 * meshes and solids the pool starts from; a kept tool holds none.
 */
function shareRootSteps<T extends TreeHolder>(holders: T[], objects: readonly TreeHolder[]): T[] {
  const pool = bytesPool(objects);
  return holders.map((obj) => {
    // A section carried as the file held it may hold anything: what is not a tree with a whole root STEP is written as it is.
    const tree: unknown = obj && typeof obj === "object" ? obj.modelTree : undefined;
    const step: unknown = tree && typeof tree === "object" ? (tree as { rootStep?: unknown }).rootStep : undefined;
    const root = step && typeof step === "object" ? (step as StepRecord) : undefined;
    if (!root || typeof root.bytesBase64 !== "string" || !root.bytesBase64) return obj;
    const known = pool.get(recordId(root));
    if (known === undefined) pool.set(recordId(root), root.bytesBase64);
    if (known !== root.bytesBase64) return obj;
    return { ...obj, modelTree: { ...(tree as object), rootStep: { name: root.name, byteLength: root.byteLength, hash: root.hash } } };
  });
}

/**
 * Walk `doc.version` up to `target` by calling `steps[version]`.
 * A missing step, a step that does not advance the version, or a newer file is a failed open.
 */
export function applyMigrations(
  doc: Record<string, unknown>,
  steps: readonly Migration[] = migrations,
  target = PROJECT_VERSION,
): { ok: true; doc: Record<string, unknown> } | { ok: false; message: string } {
  if (typeof doc.version !== "number" || !Number.isInteger(doc.version)) {
    return { ok: false, message: "This project file has no version, so it cannot be opened." };
  }
  let current = doc;
  let version = doc.version;
  if (version > target) {
    return { ok: false, message: `This project is version ${version}. This app opens up to version ${target}.` };
  }
  while (version < target) {
    const step = steps[version];
    if (!step) return { ok: false, message: `This project is version ${version}, which this app cannot update.` };
    let next: Record<string, unknown>;
    try {
      next = step({ ...current });
    } catch {
      return { ok: false, message: "This project could not be updated to the current format." };
    }
    if (!next || typeof next.version !== "number" || next.version !== version + 1) {
      return { ok: false, message: "This project could not be updated to the current format." };
    }
    current = next;
    version = next.version;
  }
  return { ok: true, doc: current };
}

/**
 * The project in `text`, its Model sections read by `reader`: `modelSectionReader` (./project-model.ts) reads them all, as
 * `parseProject` in ./project.ts does; null keeps them as they were, in `modelSections`, for `readModelSections`.
 */
export function parseProjectWith(text: string, reader: ModelSectionReader | null, steps: readonly Migration[] = migrations, target = PROJECT_VERSION): ProjectResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: "This file is not a Lime Slice project." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "This file is not a Lime Slice project." };
  }
  return parseProjectDocWith(raw as Record<string, unknown>, reader, steps, target);
}

/** `parseProjectWith` for a document already parsed from JSON, with every binary record as `bytesBase64`. */
export function parseProjectDocWith(
  raw: Record<string, unknown>,
  reader: ModelSectionReader | null,
  steps: readonly Migration[] = migrations,
  target = PROJECT_VERSION,
): ProjectResult {
  const migrated = applyMigrations(raw, steps, target);
  if (!migrated.ok) return migrated;
  return readProject(migrated.doc, reader);
}

function readProject(doc: Record<string, unknown>, reader: ModelSectionReader | null): ProjectResult {
  if (doc.version === PROJECT_VERSION) return readPlate(doc, reader);
  if (doc.version !== 1) {
    return { ok: false, message: "This project could not be updated to the current format." };
  }
  return readVersion1(doc);
}

function readVersion1(doc: Record<string, unknown>): ProjectResult {
  const mesh = readMesh(doc.mesh);
  if (typeof mesh === "string") return { ok: false, message: mesh };
  const placement = readPlacement(doc.placement);
  if (typeof placement === "string") return { ok: false, message: placement };
  const settings = readSettings(doc.settings);
  if (typeof settings === "string") return { ok: false, message: settings };
  const profile = readProfile(doc.profile);
  if (typeof profile === "string") return { ok: false, message: profile };
  const level = doc.level;
  if (level !== "simple" && level !== "advanced" && level !== "expert") {
    return { ok: false, message: "This project file is incomplete." };
  }
  const preset = doc.preset === null ? null : typeof doc.preset === "string" ? doc.preset : undefined;
  if (preset === undefined) return { ok: false, message: "This project file is incomplete." };
  const edits = readEdits(doc.supportEdits);
  if (typeof edits === "string") return { ok: false, message: edits };
  const project: LimeProject = { version: 1, mesh, placement, settings, preset, profile, level, supportEdits: edits };
  if (doc.overrides !== undefined) {
    const overrides = parseOverrides(doc.overrides);
    if (!overrides.ok) return overrides;
    project.overrides = overrides.doc;
  }
  const actions = readLayerActions(doc.layerActions);
  if (typeof actions === "string") return { ok: false, message: actions };
  if (actions.length > 0) project.layerActions = actions;
  const parameters = readParameters(doc.parameters);
  if (parameters) project.parameters = parameters;
  const provenance = readParameterProvenance(doc.parameterProvenance);
  if (provenance) project.parameterProvenance = provenance;
  takePreview(doc, project);
  return { ok: true, project };
}

function readPlate(doc: Record<string, unknown>, reader: ModelSectionReader | null): ProjectResult {
  const settings = readSettings(doc.settings);
  if (typeof settings === "string") return { ok: false, message: settings };
  const profile = readProfile(doc.profile);
  if (typeof profile === "string") return { ok: false, message: profile };
  const level = doc.level;
  if (level !== "simple" && level !== "advanced" && level !== "expert") {
    return { ok: false, message: "This project file is incomplete." };
  }
  const preset = doc.preset === null ? null : typeof doc.preset === "string" ? doc.preset : undefined;
  if (preset === undefined) return { ok: false, message: "This project file is incomplete." };
  const objects = readPlateObjects(doc.objects);
  if (typeof objects === "string") return { ok: false, message: objects };
  const extras = readPlateExtras(doc);
  if (typeof extras === "string") return { ok: false, message: extras };
  const sections: ModelSections = {
    trees: (doc.objects as Record<string, unknown>[]).map((row) => row.modelTree),
    tools: doc.modelTools,
    held: doc.heldPieces,
    plate: { settings, profile, level, preset, objects, extras },
  };
  if (reader) return { ok: true, project: assemblePlate(sections, reader) };
  if (!hasModelSections(sections)) return { ok: true, project: assemblePlate(sections, NO_MODEL) };
  // Kept as they were: `readModelSections` (./project-model.ts) decodes them, and a save before that writes them back.
  const project = assemblePlate(sections, NO_MODEL, true);
  project.modelSections = sections;
  return { ok: true, project };
}

/** A file without Model sections reads the same through this as through the real reader. */
const NO_MODEL: ModelSectionReader = {
  readTrees: () => ({ modelTools: [], unreadHistory: [] }),
  readHeldPieces: () => [],
};

function hasModelSections({ trees, tools, held }: ModelSections): boolean {
  return trees.some((tree) => tree != null) || (Array.isArray(tools) && tools.length > 0) || (Array.isArray(held) && held.length > 0);
}

/** What a plate file holds besides its objects and their Model sections. A damaged range or layer action refuses the file. */
function readPlateExtras(doc: Record<string, unknown>): PlateExtras | string {
  const extras: PlateExtras = { assemblies: doc.assemblies, layerActions: [] };
  if (doc.mcpModel && typeof doc.mcpModel === "object" && !Array.isArray(doc.mcpModel)) extras.mcpModel = doc.mcpModel as Record<string, unknown>;
  const plugins = readPlugins(doc.plugins);
  if (plugins) extras.plugins = plugins;
  const fonts = readFonts(doc.fonts);
  if (fonts) extras.fonts = fonts;
  const parameters = readParameters(doc.parameters);
  if (parameters) extras.parameters = parameters;
  const provenance = readParameterProvenance(doc.parameterProvenance);
  if (provenance) extras.parameterProvenance = provenance;
  if (doc.overrides !== undefined) {
    const overrides = parseOverrides(doc.overrides);
    if (!overrides.ok) return overrides.message;
    extras.overrides = overrides.doc;
  }
  const actions = readLayerActions(doc.layerActions);
  if (typeof actions === "string") return actions;
  extras.layerActions = actions;
  if (doc.printOrder === "sequential") {
    extras.printOrder = "sequential";
    if (isNumber(doc.sequentialClearanceMm) && (doc.sequentialClearanceMm as number) > 0 && (doc.sequentialClearanceMm as number) <= 100) {
      extras.sequentialClearanceMm = doc.sequentialClearanceMm as number;
    }
    if (isNumber(doc.sequentialGantryMm) && (doc.sequentialGantryMm as number) > 0 && (doc.sequentialGantryMm as number) <= 500) {
      extras.sequentialGantryMm = doc.sequentialGantryMm as number;
    }
  }
  const thumbnail = readThumbnail(doc.thumbnail);
  if (thumbnail) extras.thumbnail = thumbnail;
  const summary = readSummary(doc.summary);
  if (summary) extras.summary = summary;
  return extras;
}

/**
 * The project of a plate file, its Model sections read by `reader`. `pending` reads none of them and counts an object's
 * tree as there for the layout, as a save that carries it back writes it.
 */
export function assemblePlate(sections: ModelSections, reader: ModelSectionReader, pending = false): LimeProject {
  const { settings, profile, level, preset, extras } = sections.plate;
  // The reader sets each object's tree on a copy, so the objects a pending project keeps stay as they were read.
  const objects = sections.plate.objects.map((obj) => ({ ...obj }));
  const { modelTools, unreadHistory } = reader.readTrees(objects, sections.trees, sections.tools);
  const primary = objects[0]!;
  const layout = pending ? objects.map((obj, i) => (sections.trees[i] != null ? { ...obj, modelTree: sections.trees[i] } : obj)) : objects;
  const project: LimeProject = {
    version: plateFileIsVersion2(layout) ? 2 : 1,
    mesh: primary.mesh,
    placement: primary.placement,
    settings,
    preset,
    profile,
    level,
    supportEdits: primary.supportEdits,
  };
  if (project.version === 2) project.objects = objects;
  if (modelTools.length > 0) project.modelTools = modelTools;
  const held = project.version === 2 ? reader.readHeldPieces(sections.held, objects) : [];
  if (held.length > 0) project.heldPieces = held;
  const assemblies = project.version === 2 ? readAssemblies(extras.assemblies, objects) : [];
  if (assemblies.length > 0) project.assemblies = assemblies;
  if (unreadHistory.length > 0) project.unreadHistory = unreadHistory;
  if (extras.mcpModel) project.mcpModel = extras.mcpModel;
  if (extras.plugins) project.plugins = extras.plugins;
  if (extras.fonts) project.fonts = extras.fonts;
  if (extras.parameters) project.parameters = extras.parameters;
  if (extras.parameterProvenance) project.parameterProvenance = extras.parameterProvenance;
  if (extras.overrides) project.overrides = extras.overrides;
  if (extras.layerActions.length > 0) project.layerActions = extras.layerActions;
  if (project.version === 2 && extras.printOrder === "sequential") {
    project.printOrder = "sequential";
    if (extras.sequentialClearanceMm !== undefined) project.sequentialClearanceMm = extras.sequentialClearanceMm;
    if (extras.sequentialGantryMm !== undefined) project.sequentialGantryMm = extras.sequentialGantryMm;
  }
  if (extras.thumbnail) project.thumbnail = extras.thumbnail;
  if (extras.summary) project.summary = extras.summary;
  return project;
}

/** Named parameters worth writing. An empty table is omitted, so an older file stays as it was. */
function parametersForWire(table: Record<string, string | number> | undefined): Record<string, string | number> | undefined {
  const read = readParameters(table);
  return read && Object.keys(read).length > 0 ? read : undefined;
}

/**
 * A parameter table as the file keeps it. A number is a plain value. A string is an expression.
 * A bad name or value is left out, and a missing or damaged field does not refuse the file.
 */
export function readParameters(value: unknown): Record<string, string | number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string | number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!PARAM_NAME.test(key)) continue;
    if (typeof raw === "number" && Number.isFinite(raw)) out[key] = raw;
    else if (typeof raw === "string" && raw.trim()) out[key] = raw;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The provenance table as the file keeps it: each name's readable fields; a bad name or an empty row is left out. */
export function readParameterProvenance(value: unknown): Record<string, Provenance> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, Provenance> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!PARAM_NAME.test(key) || !raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = provenanceOf(raw as Record<string, unknown>);
    // A source and estimated at once cannot stand; the file keeps the source.
    if (row) out[key] = row.source && row.estimated ? { source: row.source, ...(row.tolerance ? { tolerance: row.tolerance } : {}) } : row;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function takePreview(doc: Record<string, unknown>, project: LimeProject) {
  const thumbnail = readThumbnail(doc.thumbnail);
  if (thumbnail) project.thumbnail = thumbnail;
  const summary = readSummary(doc.summary);
  if (summary) project.summary = summary;
}

function readPlateObjects(value: unknown): PlateFileObject[] | string {
  if (!Array.isArray(value) || value.length === 0) return "This project file is incomplete.";
  const out: PlateFileObject[] = [];
  const seen = new Set<string>();
  const verified = new Map<string, ProjectMesh>();
  for (const item of value) {
    const read = readPlateObject(item, verified);
    if (typeof read === "string") return read;
    if (seen.has(read.id)) return "This project file is incomplete.";
    seen.add(read.id);
    out.push(read);
  }
  return out;
}

/** A root STEP: whole, or its name, hash, and length alone when the file holds those bytes elsewhere. */
export function readRootStep(value: unknown): StepRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.bytesBase64 !== undefined) {
    const whole = readMesh(row);
    return typeof whole === "string" ? null : whole;
  }
  if (typeof row.name !== "string" || !row.name.trim() || typeof row.hash !== "string" || !Number.isInteger(row.byteLength)) return null;
  return { name: row.name, byteLength: row.byteLength as number, hash: row.hash };
}

function readPlateObject(value: unknown, verified: Map<string, ProjectMesh>): PlateFileObject | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id) return "This project file is incomplete.";
  if (typeof row.name !== "string" || !row.name.trim()) return "This project file is incomplete.";
  const mesh = readMeshChecked(row.mesh, verified);
  if (typeof mesh === "string") return mesh;
  const placement = readPlacement(row.placement);
  if (typeof placement === "string") return placement;
  const edits = row.supportEdits === undefined ? [] : readEdits(row.supportEdits);
  if (typeof edits === "string") return edits;
  const settings = readPlateSettings(row.settings);
  if (typeof settings === "string") return settings;
  const paint = readPaint(row.supportPaint);
  if (typeof paint === "string") return paint;
  const seam = readSeamPaint(row.seamPaint);
  if (typeof seam === "string") return seam;
  const reinforcement = readReinforcement(row.reinforcement);
  if (typeof reinforcement === "string") return reinforcement;
  const object: PlateFileObject = { id: row.id, name: row.name, mesh, placement, supportEdits: edits };
  if (settings) object.settings = settings;
  if (paint.length > 0) object.supportPaint = paint;
  if (seam.length > 0) object.seamPaint = seam;
  if (reinforcement.length > 0) object.reinforcement = reinforcement;
  if (row.modelPose !== undefined) {
    const pose = readPose(row.modelPose);
    if (!pose) return "This project's model space position is damaged.";
    object.modelPose = pose;
  }
  if (row.frame === "part") object.frame = "part";
  if (row.workplane !== undefined) {
    const plane = readWorkplane(row.workplane);
    if (!plane) return "This project's workplane is damaged.";
    if (!isGlobalFrame(plane)) object.workplane = plane;
  }
  if (row.meshSeatMm !== undefined) {
    if (!isNumber(row.meshSeatMm)) return "This project's model space position is damaged.";
    object.meshSeatMm = row.meshSeatMm;
  }
  // A damaged study is left out, the way a damaged history is. The rest of the file still opens.
  if (row.sim !== undefined) {
    const sim = readStudy(row.sim);
    if (sim) object.sim = sim;
  }
  const pivot = readPivot(row.pivot);
  if (pivot) object.pivot = pivot;
  const chain = readChain(row.chain);
  if (chain) object.chain = chain;
  const jointLimits = readJointLimits(row.jointLimits);
  if (jointLimits) object.jointLimits = jointLimits;
  if (row.sheet === true) object.sheet = true;
  // A glass part: drawn see-through in Pose. An older file has no field and reads as opaque. The version stays.
  if (row.glass === true) object.glass = true;
  if (isGlow(row.glow) && row.glow > 0) object.glow = row.glow;
  // A part's display colour (docs/plan-kicad-parts.md D1). An older file has none and takes the palette; one that is not
  // #rrggbb is left out, as a damaged study is. The version stays.
  const color = readPartColour(row.color);
  if (color) object.color = color;
  // "Don't print". An older file has no field and prints every part. The version stays.
  if (row.dontPrint === true) object.dontPrint = true;
  // What the part is made of. An older file has no field and weighs every part as filament; an unknown word does too.
  const material = readPartMaterial(row.material);
  if (material !== null) object.material = material;
  // What it looks like, when the material's name does not say so. One this version does not know reads as the filament.
  const look = readLook(row.look);
  if (look) object.look = look;
  if (row.brep !== undefined && row.brep !== null) {
    const brep = readMeshChecked(row.brep, verified);
    if (typeof brep === "string") {
      return brep.includes("missing") ? "This project is missing its solid." : "The solid in this project is damaged.";
    }
    object.brep = brep;
  }
  return object;
}

/** `{m, t}`: a turn, times at most one uniform scale, and a move. A shear, a mirror, or a collapse is damage. */
function readPose(value: unknown): Affine | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { m, t } = value as Record<string, unknown>;
  if (!Array.isArray(m) || m.length !== 9 || !m.every(isNumber)) return null;
  if (!Array.isArray(t) || t.length !== 3 || !t.every(isNumber)) return null;
  const col = (c: number): Point3 => [m[c] as number, m[c + 3] as number, m[c + 6] as number];
  const [x, y, z] = [col(0), col(1), col(2)];
  const s2 = dot(x, x);
  const tol = 1e-6 * Math.max(s2, 1e-12);
  if (!(s2 > 1e-12) || Math.abs(dot(y, y) - s2) > tol || Math.abs(dot(z, z) - s2) > tol) return null;
  if (Math.abs(dot(x, y)) > tol || Math.abs(dot(y, z)) > tol || Math.abs(dot(x, z)) > tol) return null;
  const det = x[0]! * (y[1]! * z[2]! - y[2]! * z[1]!) - y[0]! * (x[1]! * z[2]! - x[2]! * z[1]!) + z[0]! * (x[1]! * y[2]! - x[2]! * y[1]!);
  if (!(det > 0)) return null;
  return { m: [...m] as Affine["m"], t: [t[0], t[1], t[2]] };
}

export function readMesh(value: unknown): ProjectMesh | string {
  return readMeshChecked(value);
}

function readMeshChecked(value: unknown, verified?: Map<string, ProjectMesh>): ProjectMesh | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project is missing its mesh.";
  const mesh = value as Record<string, unknown>;
  if (typeof mesh.name !== "string" || !mesh.name.trim()) return "This project is missing its mesh.";
  if (typeof mesh.bytesBase64 !== "string" || typeof mesh.byteLength !== "number" || typeof mesh.hash !== "string") {
    return "The mesh in this project is damaged.";
  }
  // Only reuse a check within this plate. A matching hash alone cannot establish equality.
  const prior = verified?.get(mesh.hash);
  if (prior && prior.byteLength === mesh.byteLength && prior.bytesBase64 === mesh.bytesBase64) {
    return { ...prior, name: mesh.name };
  }
  const bytes = base64ToBytes(mesh.bytesBase64);
  if (!bytes || bytes.byteLength !== mesh.byteLength || fnv1aHex(bytes) !== mesh.hash) {
    return "The mesh in this project is damaged.";
  }
  const result = { name: mesh.name, bytesBase64: mesh.bytesBase64, byteLength: mesh.byteLength, hash: mesh.hash };
  verified?.set(mesh.hash, result);
  return result;
}

function readPlacement(value: unknown): ProjectPlacement | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  const orient = row.orient;
  if (!Array.isArray(orient) || orient.length !== 9 || orient.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    return "This project file is incomplete.";
  }
  const offset = row.offset;
  if (!offset || typeof offset !== "object" || Array.isArray(offset)) return "This project file is incomplete.";
  const shift = offset as Record<string, unknown>;
  const scale = row.scale;
  const stepTolerance = row.stepTolerance;
  if (typeof row.centered !== "boolean" || !isNumber(scale) || !isNumber(shift.x) || !isNumber(shift.y) || !isNumber(shift.z) || !isNumber(stepTolerance)) {
    return "This project file is incomplete.";
  }
  return {
    orient: orient as ProjectPlacement["orient"],
    scale,
    centered: row.centered,
    offset: { x: shift.x as number, y: shift.y as number, z: shift.z as number },
    stepTolerance,
  };
}

function readSettings(value: unknown): PresetSettings | string {
  return readPresetSettings(value) ?? "This project file is incomplete.";
}

const PROFILE_NUMBERS = [
  "nozzleDiameter",
  "filamentDiameter",
  "nozzleTemp",
  "bedTemp",
  "bedX",
  "bedY",
  "bedZ",
  "maxVolumetricMm3S",
  "maxAccel",
  "filamentDensityGCm3",
  "filamentCostPerKg",
  "pressureAdvance",
  "linearAdvance",
] as const;

function readProfile(value: unknown): ProjectProfile | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if (typeof row.name !== "string" || !row.name.trim()) return "This project file is incomplete.";
  const profile = { name: row.name } as ProjectProfile;
  for (const key of PROFILE_NUMBERS) {
    if (!isNumber(row[key])) return "This project file is incomplete.";
    profile[key] = row[key] as number;
  }
  // Projects saved before the Klipper limits existed have none; a stored 0 is a real value.
  for (const key of Object.keys(KLIPPER_NUMBERS) as (keyof typeof KLIPPER_NUMBERS)[]) {
    profile[key] = isNumber(row[key]) && (row[key] as number) >= 0 ? (row[key] as number) : KLIPPER_NUMBERS[key];
  }
  // A project that saved a fan saved all of it; a support fan it left out follows the fan.
  if (isNumber(row.fanPercent)) Object.assign(profile, readFan(row, fanDefaults("")));
  return profile;
}

function readEdits(value: unknown): EditEntry[] | string {
  if (!Array.isArray(value)) return "This project file is incomplete.";
  const out: EditEntry[] = [];
  for (const entry of value) {
    const read = readEdit(entry);
    if (typeof read === "string") return read;
    out.push(read);
  }
  return out;
}

/** A prune keeps sites (xy plus contact height). A regrow keeps its region and z range. A grow keeps its tree's sites and count. Walk ids are not read. */
function readEdit(value: unknown): EditEntry | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "number" || !Number.isInteger(row.id) || row.id < 1) return "This project file is incomplete.";
  const edit = row.edit;
  if (!edit || typeof edit !== "object" || Array.isArray(edit)) return "This project file is incomplete.";
  const body = edit as Record<string, unknown>;
  if (body.kind === "prune") {
    if (row.scope !== "branch" && row.scope !== "tree") return "This project file is incomplete.";
    const sites = readSites(body.sites);
    if (typeof sites === "string") return sites;
    return { id: row.id, scope: row.scope, edit: { kind: "prune", sites } };
  }
  if (body.kind === "regrow") {
    if (!isNumber(row.areaMm2)) return "This project file is incomplete.";
    const region = readRegion(body.region);
    const z = readPair(body.z);
    if (typeof region === "string") return region;
    if (!z) return "This project file is incomplete.";
    return { id: row.id, areaMm2: row.areaMm2 as number, edit: { kind: "regrow", region, z } };
  }
  if (body.kind === "grow") {
    const count = body.count;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > GROW_MAX) return "This project file is incomplete.";
    if (typeof row.tips !== "number" || !Number.isInteger(row.tips) || row.tips < 0) return "This project file is incomplete.";
    if (body.spacing !== undefined && (!isNumber(body.spacing) || (body.spacing as number) < 0)) return "This project file is incomplete.";
    const sites = readSites(body.sites);
    if (typeof sites === "string") return sites;
    const spacing = body.spacing === undefined ? {} : { spacing: body.spacing as number };
    return { id: row.id, tips: row.tips, edit: { kind: "grow", sites, count, ...spacing } };
  }
  return "This project file is incomplete.";
}

function readSites(value: unknown): SiteSpec[] | string {
  if (!Array.isArray(value) || value.length === 0) return "This project file is incomplete.";
  const sites: SiteSpec[] = [];
  for (const site of value) {
    if (!site || typeof site !== "object" || Array.isArray(site)) return "This project file is incomplete.";
    const row = site as Record<string, unknown>;
    const xy = readPair(row.xy);
    if (!xy || !isNumber(row.z)) return "This project file is incomplete.";
    sites.push({ xy, z: row.z as number });
  }
  return sites;
}

function readRegion(value: unknown): [number, number][][] | string {
  if (!Array.isArray(value) || value.length === 0) return "This project file is incomplete.";
  const loops: [number, number][][] = [];
  for (const loop of value) {
    if (!Array.isArray(loop) || loop.length < 3) return "This project file is incomplete.";
    const points: [number, number][] = [];
    for (const point of loop) {
      const xy = readPair(point);
      if (!xy) return "This project file is incomplete.";
      points.push(xy);
    }
    loops.push(points);
  }
  return loops;
}

function readLayerActions(value: unknown): LayerAction[] | string {
  if (value === undefined) return [];
  const damaged = "The pauses and filament changes in this project are damaged.";
  if (!Array.isArray(value)) return damaged;
  const out: LayerAction[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return damaged;
    const row = item as Record<string, unknown>;
    if (!isNumber(row.zMm) || row.zMm < 0) return damaged;
    if (row.note !== undefined && typeof row.note !== "string") return damaged;
    if (row.kind === "customGcode") {
      if (typeof row.gcode !== "string" || row.gcode.trim() === "") return damaged;
      out.push({ zMm: row.zMm, kind: "customGcode", gcode: row.gcode, ...(row.note ? { note: row.note } : {}) });
      continue;
    }
    if (row.kind !== "pause" && row.kind !== "filamentChange") return damaged;
    out.push({ zMm: row.zMm, kind: row.kind, ...(row.note ? { note: row.note } : {}) });
  }
  return out;
}

function readPair(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2 || !isNumber(value[0]) || !isNumber(value[1])) return null;
  return [value[0], value[1]];
}

/** The largest font record a project carries, bytes: a font file or a pack of its letters. */
const FONT_RECORD_MAX = 48 << 20;

/**
 * --- Text milestone 4. A project's font records, checked: a key (a SHA-256, `.n` for a collection's face) to a record with
 * its bytes and their hash. A damaged record is left out, so the project still opens; the steps that used it then say the
 * font is not on this computer. Undefined when none is left.
 */
export function readFonts(value: unknown): Record<string, ProjectMesh> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, ProjectMesh> = {};
  for (const [key, record] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[0-9a-f]{64}(\.\d{1,3})?$/.test(key)) continue;
    const mesh = readMesh(record);
    if (typeof mesh === "string" || mesh.byteLength > FONT_RECORD_MAX) continue;
    out[key] = mesh;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The largest plugin file a project carries: a recipe is one `main.rs`, so this is generous. */
const PLUGIN_FILE_MAX = 1 << 20;

/**
 * --- Plugin steps (D7). A project's plugin copies, checked: a SHA-256 to the file's text. A damaged entry is left out,
 * so the project still opens; its steps then say their code is missing. Undefined when none is left.
 */
export function readPlugins(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [sha, text] of Object.entries(value as Record<string, unknown>)) {
    if (/^[0-9a-f]{64}$/.test(sha) && typeof text === "string" && text.length > 0 && text.length <= PLUGIN_FILE_MAX) out[sha] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
