import type { VelocityCap } from "../estimate";
import type { SlicedBed } from "../bed-offset";
import { emptyOverrides } from "../overrides";
import { emptyPlate, type PlateState } from "../plate";
import { ID_MATRIX, type Mat3, type MeshShift, type PlacedPart } from "../mesh-place";
import { loadProfile } from "../profiles";
import type { ColorMode } from "../colors";
import type { PathColumns } from "../preview-wire";
import type { PreviewPatch } from "../preview-patch";
import type { Vec3 } from "../section-plane";
import type { PreviewGeometry } from "../preview-geom";
import type { BeltCopies, CoverageGap, EditOutcome, SupportSkeleton } from "../support-edits";
import type { EditEntry } from "../support-edit-list";
import type { ReinforceRegion } from "../reinforcement";
import type { SeamDisk } from "../seam-paint";
import type { PaintDisk, PaintTally } from "../support-paint";
import { loadAutoSlice } from "../auto-slice-pref";
import type { LayerAction } from "../layer-actions";
import type { Assembly } from "../assembly";
import type { Provenance } from "../recipe/provenance";
import type { SliceHold } from "../model-transition";

export type { CoverageGap, EditOutcome, SupportSkeleton };

export type StrategyId = "speed" | "toughness";
export type BlendMode = "single" | "weight" | "byLayer" | "byRegion";
export type CardId = "speed" | "efficiency" | "toughness" | "layer" | "region";

export interface PreviewLayer {
  index: number;
  z: number;
  height: number;
  note: string;
  seconds?: number;
  /** What the engine scaled this layer's feeds by to reach the minimum layer time. Absent when it kept them. */
  slow?: number;
  speedWalls: number;
  toughnessWalls: number;
  supportPaths: number;
  paths: PathColumns;
}
export interface FeatureRow {
  kind: string;
  seconds: number;
  filamentMm: number;
  filamentG: number;
}
/** One plain-language notice. `mesh-repair` is the only code the results pill reads. */
export interface MeshWarning {
  code: string;
  repairedLayers?: number;
  bridgedMm?: number;
  droppedChains?: number;
}

export interface SliceResponse {
  coreMs: number;
  baselineMs: number;
  blend: string;
  /** Set when the engine loaded this slice from its cache instead of planning it. */
  fromCache?: boolean;
  slicedAtMs?: number;
  mesh: {
    triangles: number;
    sourceTriangles?: number;
    /** Each layer's outline stays within this of the true cut. `0` when off. */
    outlineToleranceMm?: number;
    min: number[];
    max: number[];
    /** Layers whose contour closed a mesh gap. Missing on an older reply. */
    repairedLayers?: number;
    /** Open chains the cut could not close. Missing on an older reply. */
    droppedChains?: number;
  };
  /** Mesh repair the cut already performed. Absent on a clean mesh and on an older reply. */
  warnings?: MeshWarning[];
  sanity: { ok: boolean; notes: string[]; layers: number; finalE: number; extrusionLengthMm: number };
  /** Largest first. Missing from replies an older engine cached. */
  coverage?: CoverageGap[];
  /** With supports off, what prints over air. Missing with supports on. */
  inAir?: { islands: number; overhangs: number };
  stages?: {
    contourMs: number;
    supportMs: number;
    toolpathMs: number;
    /** Serial travel order: island tour, seams, and scarf. */
    orderMs: number;
    /** Parallel combing and z-hop after the order is set. */
    combMs: number;
    emitMs: number;
    indexMs?: number;
    /** Sum of per-layer cut time. Parallel, so it can exceed contourMs. */
    cutCpuMs?: number;
    /** Sum of per-layer outline simplify time. */
    simplifyCpuMs?: number;
    roofMs?: number;
    /** Sum of per-layer wall time inside toolpathMs. */
    wallCpuMs?: number;
    /** Sum of per-layer infill time inside toolpathMs. */
    infillCpuMs?: number;
    /** Stages taken from memory, their clocks reading zero: contours, toolpaths, order, comb, supports, supportPaths. */
    reused?: string[];
    /** Leading support edits whose result was already in memory. */
    editsReused?: number;
    editApplyMs?: number;
    editRefreshMs?: number;
  };
  estimate?: {
    seconds: number;
    filamentMm: number;
    filamentG: number;
    arcMoves: number;
    travelMm?: number;
    retracts?: number;
    scarfedLoops?: number;
    byFeature?: FeatureRow[];
    /** The printer's Max velocity below feeds the slice writes. */
    velocityCap?: VelocityCap;
  };
  compare?: { label: string; seconds: number; filamentG: number }[];
  gcode: string;
  gcodeToken?: string;
  layers: PreviewLayer[];
  score?: { toughness: number };
  /** One per requested support edit, in request order. Absent when none were sent. */
  supportEdits?: EditOutcome[];
  /** How the request's support paint landed. Absent when none was sent. */
  supportPaint?: PaintTally;
  /** The grown trees after every edit. Only when the request set `includeSkeleton`. */
  skeleton?: SupportSkeleton;
  /** Belt only, with more than one copy: how far the later copies sit from the first, which the skeleton and the gaps describe. */
  beltCopies?: BeltCopies;
  /** Names this preview. Sent back as `previewBase` so the next reply can be a patch on it. */
  previewToken?: string;
  /** Set instead of `layers` when the request's `previewBase` was what the engine last drew. */
  previewPatch?: PreviewPatch;
  /**
   * Bed offset in mm. Paths, patches, gaps, the skeleton, and in-air marks stay
   * in the reply frame; draw them at this offset. Absent on today's engine.
   */
  offset?: [number, number];
  /** Present when the request sent `objects`: each object's results in its own part frame, drawn at its `offset`. */
  objects?: ReplyObject[];
  /** Objects whose boxes overlap on the bed. Present when the request sent `objects`. */
  collisions?: { a: string; b: string; overlap: [number, number, number, number] }[];
  /** The engine's id for the request's own mesh, sent back as `meshRef`. */
  meshId?: string;
  /** Each object's mesh id, by object id. */
  meshIds?: Record<string, string>;
  error?: string;
}

export interface ReplyObject {
  id: string;
  min: number[];
  max: number[];
  triangles: number;
  offset: [number, number];
  coverage: CoverageGap[];
  inAir?: { islands: number; overhangs: number };
  skeleton?: SupportSkeleton;
  supportEdits?: EditOutcome[];
  supportPaint?: PaintTally;
  reused: string[];
}

export interface ParetoPoint {
  label: string;
  toughness: number;
  seconds: number;
  filamentG: number;
  score: number;
}

/** Largest gap, mm, between a STEP surface and the triangles that stand in for it. */
export const STEP_TOLERANCE_DEFAULT = 0.05;

export const state = {
  mesh: null as { name: string; bytes: ArrayBuffer } | null,
  result: null as SliceResponse | null,
  slicedHash: "",
  layer: 0,
  rangeLow: 0,
  showTravel: false,
  hidden: new Set<string>(),
  colorMode: "feature" as ColorMode,
  busy: false,
  progress: 0,
  error: "",
  notice: "",
  engine: "",
  blendKind: "single" as BlendMode,
  strategy: "speed" as StrategyId,
  toughness: 0.5,
  bottomMm: 4,
  transitionMm: 6,
  axis: "x" as "x" | "y",
  atMm: 10,
  layerHeight: 0.2,
  adhesion: "skirt" as "skirt" | "brim" | "mouseEars" | "none",
  brimWidthMm: 5,
  brimGapMm: 0.1,
  skirtLoops: 0,
  topSurfacePattern: "auto" as "auto" | "rectilinear" | "monotonic" | "concentric",
  xyHoleCompensationMm: 0,
  xyContourCompensationMm: 0,
  elephantsFootCompensationMm: 0,
  adaptive: false,
  adaptiveMin: 0.08,
  adaptiveMax: 0.2,
  supports: false,
  supportAngle: 45,
  supportStyle: "tree" as "grid" | "tree",
  supportSource: "auto" as "auto" | "paint",
  branchAngle: 40,
  tipDiameter: 0.8,
  trunkDiameter: 4.2,
  supportAvoidance: false,
  supportStrictStacking: false,
  supportPaintJoin: true,
  supportSlowFragile: false,
  supportGentleSpeedMmS: null as number | null,
  supportGentleAccelMmS2: null as number | null,
  supportHeightMult: 1,
  supportZGapMm: null as number | null,
  supportXyGapMm: null as number | null,
  supportInterfaceLayers: null as number | null,
  supportGapsAuto: true as const,
  supportTreeBrimMm: 0,
  supportBeltAnchors: true,
  supportBeltAnchorMm: 10,
  supportBeltHoldThin: false,
  supportBeltNeedles: false,
  supportBridgeMm: 0,
  infillCombine: true,
  shallowSkins: false,
  solidUnderWalls: false,
  combing: true,
  featureSpeeds: true,
  pressureAdvance: 0,
  linearAdvance: 0,
  variableWidth: true,
  arcFit: true,
  travelOpt: true,
  overhangControl: true,
  bridgeFlowRatio: null as number | null,
  bridgeSpeedMmS: null as number | null,
  bridgeFanPercent: null as number | null,
  layerActions: [] as LayerAction[],
  seam: "blend" as "blend" | "nearest" | "aligned" | "rear",
  ironing: false,
  ironingFlow: 0.1,
  ironingSpeed: 20,
  ironingSpacing: 0.1,
  fuzzySkin: false,
  fuzzyThickness: 0.3,
  fuzzyPointDistance: 0.8,
  scarfSeam: "blend" as "blend" | "off" | "outer" | "all",
  scarfLength: 10,
  scarfSteps: 8,
  gyroid3d: "blend" as "blend" | "off" | "on",
  zHop: "blend" as "off" | "blend" | "always" | "smart",
  zHopHeight: 0.4,
  zHopMinTravel: 2,
  minLayerTimeS: 0,
  minLayerSpeedMmS: 15,
  paStart: 0,
  paEnd: 0.08,
  paStep: 0.005,
  paBands: [] as { index: number; k: number; z0: number; z1: number }[],
  paGcode: "",
  flow: 1,
  flowStart: 0.9,
  flowEnd: 1.1,
  flowStep: 0.05,
  flowBands: [] as { index: number; flow: number; z0: number; z1: number }[],
  flowGcode: "",
  tempStart: 190,
  tempEnd: 230,
  tempStep: 5,
  tempBands: [] as { index: number; temp: number; z0: number; z1: number }[],
  tempGcode: "",
  retractOn: false,
  retractLength: 0.4,
  retractSpeed: 30,
  /** Omitted from the request until the plate has two objects and this is sequential. */
  printOrder: "all-at-once" as "all-at-once" | "sequential",
  /** 0 means the nozzle radius plus one line width. Sent only with sequential. */
  sequentialClearance: 0,
  sequentialGantry: 0,
  retractStart: 0.2,
  retractEnd: 1.2,
  retractStep: 0.2,
  retractBands: [] as { index: number; length: number; z0: number; z1: number }[],
  retractGcode: "",
  pricePerKg: 20,
  autoSlice: loadAutoSlice(),
  simplify: true,
  simplifyError: 0,
  viewMode: "solid" as "flat" | "split" | "solid",
  query: "",
  move: 0,
  // The markup starts on Preview. A first run with no mesh is moved to Prepare at boot (`startStage`, main.ts).
  stage: "preview" as "prepare" | "preview" | "gcode" | "model" | "pose",
  playing: false,
  profile: loadProfile(),
  sourcePos: null as Float32Array | null,
  placed: null as PlacedPart | null,
  orient: ID_MATRIX as Mat3,
  partScale: 1,
  stepTolerance: STEP_TOLERANCE_DEFAULT,
  centered: true,
  offset: { x: 0, y: 0, z: 0 } as MeshShift,
  pareto: [] as ParetoPoint[],
  help: false,
  splitCustom: false,
  poseHud: "",
  /** 0 hides the build plate, 1 is the solid plate. Preview only. */
  bedOpacity: 0.4,
  sectionOn: false,
  sectionNormal: [0, 0, 1] as Vec3,
  sectionOffset: 0,
  sectionHud: "",
  /** Kept across setting and pose changes; the engine replays them and flags the ones that no longer match. */
  supportEdits: [] as EditEntry[],
  /** The selected object's enforce and block disks, in its source frame. Sent with every slice. */
  supportPaint: [] as readonly PaintDisk[],
  seamPaint: [] as readonly SeamDisk[],
  reinforcement: [] as readonly ReinforceRegion[],
  /** Height ranges and modifier volumes. Sent on the slice request when the lists are not empty. */
  overrides: emptyOverrides(),
  selectedVolumeId: null as string | null,
  modifierTool: "move" as "move" | "scale",
  /**
   * Plate list. The selected object's pose is also `orient` / `offset` so the
   * existing gizmo edits that object. One object with no settings of its own
   * sends today's single-mesh body. Any other plate sends `objects`.
   */
  plate: emptyPlate() as PlateState,
};

export const session = {
  job: 0,
  autoTimer: 0,
  /** A change was made in the Model tab, where automatic slices wait for the user to leave. */
  autoDeferred: false,
  /** Prepare should ask for another slice after a Model visit changed the plate. */
  askSlice: false,
  stepTimer: 0,
  /** Slice currently drawn. Geometry buffers carry the same id as `resultJob`. */
  shown: null as SliceResponse | null,
  /** Slice job that produced state.result; geometry buffers carry the same id. */
  resultJob: 0,
  /** Counts loaded meshes. The preview camera reframes only for another mesh or scale. */
  meshEpoch: 0,
  /** `meshEpoch` and scale that state.result was sliced from. */
  resultFrame: "",
  /** Heights the layer sliders were last moved to, kept across results of one mesh. */
  chosenZ: null as { high: number; low: number } | null,
  /** Set when the user picks 2D, Split, or 3D. A fresh preview stays perspective until then. */
  previewViewChosen: null as null | "flat" | "split" | "solid",
  /** Recipe key of `state.result`, once a slice has landed. */
  shownRecipe: null as string | null,
  /** `partFrameKey` of the request behind `state.result`. */
  slicedFrame: null as string | null,
  /** `settingsHash` a quiet refresh last ran for, so a failed or cancelled one does not retry until the next change. */
  quietTried: "",
  /** Support edits the request behind `state.result` carried. */
  slicedEdits: [] as readonly EditEntry[],
  /** The selected object's paint the request behind `state.result` carried. */
  slicedPaint: [] as readonly PaintDisk[],
  paintUi: null as { refresh(): void; stop(): void; bind(): void } | null,
  seamUi: null as { refresh(): void; stop(): void } | null,
  reinforceUi: null as { refresh(): void; stop(): void } | null,
  /** Pose and reply offset the buffers on screen were built from. */
  slicedBed: null as SlicedBed | null,
  slicedSolids: [] as (import("../preview-contours").SlicedSolid | null)[],
  /** For a plate: each object's sent pose and reply offset, by id. */
  slicedObjects: null as { id: string; bed: SlicedBed }[] | null,
  /**
   * --- Print transitions, step 6b. Ask each slice for the part beads that stand on nothing (`partHold`), from the first
   * Find in this session on, so Find can mark the edges that hang in the slice too. Off until then: the request, and its
   * cache key, stay as they were.
   */
  partHold: false,
  /** The last slice's patches of part beads on nothing, with each sliced object's pose, for Find's cross-check. */
  sliceHold: null as SliceHold | null,
  supportUi: null as {
    refresh(): void;
    landed(ok: boolean): void;
    reset(): void;
  } | null,
  fingerSource: null as ArrayBuffer | Float32Array | null,
  fingerScale: Number.NaN,
  finger: "",
  engineChecked: false,
  announcedDown: "",
  busySince: 0,
  busyPhase: "",
  /**
   * HTTP slices report a real fraction, or none. The mock curve stays on for the
   * invoke path, which still has no job stream.
   */
  liveProgress: false,
  /** The slice job whose early preview (toolpaths before the tour) is on screen, or 0. */
  earlyShown: 0,
  /** True while the in-flight request will plan, false while it loads a saved slice. */
  busyRecompute: true,
  lastToastText: "",
  lastToastAt: 0,
  /** True after a mesh, pose, setting, or support edit that is not in the saved project. */
  projectDirty: false,
  /** File name in the title bar. Null is an untitled project. */
  projectTitle: null as string | null,
  /** Bumped when New replaces the document, so an open still in flight does not write the old file back. */
  docEpoch: 0,
  /** Set while a project file is being applied, so those writes do not count as new edits. */
  projectRestoring: false,
  /**
   * --- A8. The MCP record the open project carried (`mcpModel`). History reads a recipe from it, and a save writes
   * it back. A mesh that replaces the plate, or File > New, clears it.
   */
  mcpModel: undefined as Record<string, unknown> | undefined,
  /**
   * --- Plugin steps (D7). The project's own copy of each plugin its parts' steps name, by hash, as the file carried it.
   * History reads it for the steps' titles, values and code; a save writes it back. Cleared with `mcpModel`.
   */
  plugins: undefined as Record<string, string> | undefined,
  /**
   * --- Text milestone 4. The open project's own copies of the fonts its texts use, as the file carried them (a font file, or
   * the pack of a restricted font's letters), by SHA-256. A save keeps one a pack-only computer cannot make again.
   * Cleared with `mcpModel`.
   */
  fonts: undefined as Record<string, { name: string; bytesBase64: string; byteLength: number; hash: string }> | undefined,
  /**
   * --- A6. The open project's parameters, name → number or expression, in evaluation order.
   * Empty when the project has none. File > New and a mesh that replaces the plate clear it.
   */
  parameters: {} as Record<string, string | number>,
  /** docs/plan-kicad-parts.md D12. Each parameter's provenance, as `model_params {about}` set it. Cleared with `parameters`. */
  parameterProvenance: {} as Record<string, Provenance>,
  /** Plate objects held at poses relative to each other (`src/assembly.ts`), as the project file keeps them. Cleared with `parameters`. */
  assemblies: [] as Assembly[],
  /** The chain whose header is selected, so move, rotate, scale, duplicate and delete treat it as one. Not saved. */
  chainRoot: null as string | null,
  playTimer: 0,
  drag2d: false,
  geomReady: null as { id: number; geom: PreviewGeometry } | null,
};

/** Recipes finished this session. A configured SliceCache stores each one. */
export const cachedRecipes = new Set<string>();

export const worker = new Worker(new URL("../slice-worker.ts", import.meta.url), { type: "module" });
export const geomWorker = new Worker(new URL("../geom-worker.ts", import.meta.url), { type: "module" });
const geomChannel = new MessageChannel();
worker.postMessage({ geomPort: geomChannel.port1 }, [geomChannel.port1]);
geomWorker.postMessage({ slicePort: geomChannel.port2 }, [geomChannel.port2]);
