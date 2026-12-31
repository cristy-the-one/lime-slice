/**
 * Model history as a tree, one per plate object: the ops, which branch Redo follows, the node the
 * view shows (`current`), and the node the plate holds (`committed`). The engine keeps the solids,
 * keyed by `key` and node id; this keeps what the client needs to hand them back.
 */
import { formatMm, splitLabel } from "./model-plane.ts";
import { primitiveLabel, type PrimitiveSpec } from "./model-primitive.ts";
import type { Affine } from "./model-space.ts";
import type { CutInput, Labels, Target } from "./modeling/partition.ts";
import type { SketchData } from "./sketch/model.ts";
import { ROOT, pathTo } from "./model-tree-path.ts";
import { EXPORT_PRINTERS } from "./ui/machine-library.ts";
import type { ReinforceRegion } from "./reinforcement.ts";
import type { SeamDisk } from "./seam-paint.ts";
import type { EditEntry } from "./support-edit-list.ts";
import type { PaintDisk } from "./support-paint.ts";

/** Given by the client, never reused in one tree. The root is 0. */
export type NodeId = number;
export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

/** An edge as the engine stores it, so a rebuild can find it again after its index moves. */
export interface EdgeRef {
  index: number;
  mid: Vec3;
  lengthMm: number;
  /** What the edge is, apart from where, so a rebuild that moved the part still finds it. Absent on an older step. */
  sig?: EdgeSig;
}

/**
 * An edge's curve (0 line, 1 circle, 2 other) and direction, and the faces either side: each one's surface (0 plane,
 * 1 cylinder, 2 cone, 3 sphere, 4 torus, 5 other, 9 none) and outward normal at the edge's middle. The engine writes it.
 */
export interface EdgeSig {
  curve: number;
  dir: Vec3;
  kinds: [number, number];
  normals: [Vec3, Vec3];
}

/** Which of a step's edges a pick takes. Each is sharp: an edge already smooth, or a seam, cannot be blended. */
export type EdgeFilter = "all" | "convex" | "concave";

/**
 * The edges an earlier step made or changed, still on the solid blended: `filter` ("all" when absent) keeps the sharp,
 * convex, or concave ones. The engine finds them at every build, so an edit above the step finds them again.
 */
export interface EdgeStep {
  fromNode: NodeId;
  filter?: EdgeFilter;
}

/** A blend's edge: an index into the parent's reply when fresh, a reference once stored, or an earlier step's edges. */
export type EdgePick = number | EdgeRef | EdgeStep;

export function isEdgeStep(edge: EdgePick): edge is EdgeStep {
  return typeof edge === "object" && "fromNode" in edge;
}

/** A face as the engine stores it: its centre of area and its area, so a rebuild can find it again. */
export interface FaceRef {
  index: number;
  mid: Vec3;
  areaMm2: number;
}

/**
 * The solid a join takes from another plate object: that object's id, its name when the join was applied (so a later
 * rename never renames the step), and the step of its tree it held then, by the tree's engine key.
 */
export interface JoinTool {
  object: string;
  key: string;
  node: NodeId;
  name: string;
}

export type BooleanKind = "fuse" | "cut" | "common";

/** A join between two objects' trees: this tree's solid with `tool`'s step, placed by `relative`. */
export type JoinOp = Extract<ModelOp, { kind: "join" }>;

/** Cross-section profile continuity for `fillet`. Default `"g1"` (circular arc). */
export type FilletContinuity = "g1" | "g2" | "conic";

/** One edit, in the solid's own frame. A fresh fillet or chamfer names edges by index. */
type ModelOpBase =
  /** `merge` joins the faces and edges the boolean leaves on one surface; absent on a step saved before it. */
  | ({ kind: "boolean"; op: BooleanKind; merge?: true } & PrimitiveSpec)
  | HoleOp
  | { kind: "split"; origin: Vec3; normal: Vec3 }
  | { kind: "fillet"; edges: EdgePick[]; size: number; continuity?: FilletContinuity; rho?: number; variable?: [number, number][] }
  /**
   * Equal distances, or with `size2` two: `size` along each edge's upper face and `size2` along the other. With
   * `angleDeg`, `size` along that face at that angle from it. `flip` swaps which face takes `size`.
   */
  | { kind: "chamfer"; edges: EdgePick[]; size: number; size2?: number; angleDeg?: number; flip?: true }
  | { kind: "scale"; factor: number }
  /**
   * --- docs/plan-kicad-parts.md D7. Set origin: `point`, in the solid's own frame, becomes 0, 0, 0, then the solid turns
   * by `turn` (degrees about X, then Y, then Z) about it. The shape, its volume and its face numbers stay.
   */
  | { kind: "setOrigin"; point: Vec3; turn: Vec3 }
  /** Faces and edges earlier steps left on one surface or curve become one, so a fillet or chamfer can cross the old seam. */
  | { kind: "unify" }
  /** Another object's solid at `tool`, placed by `relative`: its pose in this solid's own frame, worked out once at Apply. */
  | { kind: "join"; op: BooleanKind; tool: JoinTool; relative: Affine; keepTool: boolean }
  /** A new solid's primitive built again from other numbers, in place of the solid above: an edited root, right under the root. */
  | ({ kind: "root" } & PrimitiveSpec)
  | ExtrudeOp
  | RevolveOp
  | LoftOp
  | SweepOp
  | ShellOp
  | GroupOp
  | FaceExtrudeOp
  | MoveFacesOp
  | MoveEdgesOp
  | DeleteFacesOp
  | TurnFaceOp
  | MoveFeatureOp
  | DraftOp
  | PartitionModelOp
  | TransitionOp
  | LetteringOp
  | SheetOp
  | SewOp
  | ThickenOp
  | TrimSplitOp
  | ReplaceFaceOp
  | SplitFaceOp
  | PatchOp
  | BlendSurfaceOp
  | NurbsSurfaceOp;

/**
 * --- A6. `exprs` is the expression text for a panel field (`modelDz` → `"wallH / 2"`).
 * The op's numbers stay the evaluated values. Absent when every number was typed as a number.
 * Stripped before the engine sees the op.
 */
export type ModelOp = ModelOpBase & {
  exprs?: Record<string, string>;
  /** On a step that adds: what it adds may stand apart from the part, a body of its own in the same solid. */
  separate?: true;
};

/** The steps that add a shape of their own, which may stand apart (`separate`). */
const ADDS_SHAPE = new Set(["boolean", "join", "extrude", "revolve", "loft", "sweep"]);
export const addsShape = (op: { kind?: unknown; op?: unknown }): boolean => op.op === "fuse" && ADDS_SHAPE.has(String(op.kind));

/**
 * --- Split to print (docs/plan-split-connectors.md, D1). The solid cut along every plane at once, in its own frame. The
 * node keeps the first piece in partition order; the others root trees of their own (`pieces`). Absent fields are the
 * planner's defaults (`fillPartition`).
 */
/**
 * --- Print transitions (docs/plan-belt-transitions.md, step 2). A flat wedge in the concave corner of each straight edge
 * between two flat faces, whose new face makes `angleDeg` with the layers. `build` is the side each new layer is laid on,
 * in the solid's frame, worked out once from the pose and the printer and kept, so a later turn never changes the solid.
 * `size` is the wedge's reach along the flatter face (2 mm when absent), or "face" to its end. `beltDeg`, `orient` and `printer` are that
 * pose, stored as sent.
 */
export interface TransitionOp {
  kind: "transition";
  edges: EdgePick[];
  build: Vec3;
  angleDeg?: number;
  size?: number | "face";
  maxMm?: number;
  mode?: "auto" | "add" | "cut";
  /** Step 4: the case, when overridden; found per edge when absent. The kernel stores "lip" for a step of lips. */
  case?: "lip" | "corner";
  /** The least a lip's ramp (mode "cut") leaves at its first edge: twice the nozzle of the plate's machine. */
  floorMm?: number;
  beltDeg?: number;
  orient?: number[];
  printer?: string;
}

/**
 * --- Text with real fonts (docs/plan-text-on-curves-and-fonts.md, milestone 1). The letters of `text` in a bundled font,
 * raised from the flat face at the plane `origin` and `turn` (fuse) or cut into it (cut), `depth` along the plane's normal.
 * `height` is the capitals'. The layout is centred on `origin` (by line, for `align`) and turned `angleDeg` about it. The
 * engine stores `font` with its version (`sans@4.0`), so a rebuild reads the bytes the step was made with.
 */
export interface LetteringOp {
  kind: "lettering";
  op: "fuse" | "cut";
  origin: Vec3;
  turn: Vec3;
  text: string;
  font: string;
  style?: "regular" | "bold" | "italic" | "bold-italic";
  height: number;
  depth: number;
  /** Added after every letter, mm. 0 when absent. */
  spacing?: number;
  /** Lines this many capital heights apart. 1.3 when absent. */
  lineSpacing?: number;
  align?: "left" | "centre" | "right";
  angleDeg?: number;
  /** A variable font's weight, 100 to 900 (milestone 4). Absent: the font's own, or 700 for a bold style. */
  weight?: number;
  /** --- Milestone 5, a pen font (`stroke`, `line`): the pen's width, mm. Absent: 0.15 of the height. */
  strokeWidth?: number;
  /**
   * --- Milestone 2, text on a cylinder or a cone. `origin` is then the point on the face the text is centred on and `turn` is
   * not read. `axis` runs the baseline up the part instead of round it; `flip` turns the text half way about its anchor.
   */
  along?: "around" | "axis" | "u" | "v";
  flip?: true;
  /** --- Milestone 3, a sphere, a torus or a freeform face: `project` pushes the layout onto the surface along its normal. */
  wrap?: "project";
}

export interface PartitionModelOp {
  kind: "partition";
  cuts: CutInput[];
  target?: Target;
  orient?: "keep" | ("keep" | "joint")[];
  arrange?: boolean;
  labels?: Labels;
  bedMarginMm?: number;
  maxPieces?: number;
  /** --- Milestone 5. The print's up in the solid's frame at Apply, which teardrop roofs and the pins follow. */
  up?: Vec3;
}

/** One edge of a loop, from the previous end (the loop's start, for the first) to `to`. */
export type ProfileSegment =
  | { kind: "line"; to: Vec2 }
  | { kind: "arc"; through: Vec2; to: Vec2 }
  | { kind: "spline"; through: Vec2[]; to: Vec2 }
  | { kind: "nurbs"; poles?: Vec2[]; weights?: number[]; degree?: number; knots?: number[]; mults?: number[]; to: Vec2 };

/** One segment of a 3D composite spine curve. */
export type Curve3DSegment =
  | { kind: "line"; to: Vec3 }
  | { kind: "arc"; through: Vec3; to: Vec3 }
  | { kind: "spline"; through: Vec3[]; to: Vec3 }
  | { kind: "nurbs"; poles?: Vec3[]; weights?: number[]; degree?: number; knots?: number[]; mults?: number[]; to: Vec3 };

/** Exact 3D spine / rail curve for real kernel sweeps and surface tools. */
export type Curve3D =
  | { kind: "polyline"; points: Vec3[]; closed?: true }
  | { kind: "spline"; through: Vec3[]; closed?: true }
  | { kind: "nurbs"; poles: Vec3[]; weights?: number[]; degree?: number; knots?: number[]; mults?: number[]; closed?: true }
  | { kind: "segments"; start: Vec3; segments: Curve3DSegment[] }
  | { kind: "edges"; edges: EdgePick[] };

/** Frame evolution law along a swept spine. */
export type SweepMode =
  | { kind: "correctedFrenet" }
  | { kind: "frenet" }
  | { kind: "fixedBinormal"; dir: Vec3 }
  | { kind: "auxSpine"; spine: Curve3D; curvilinear?: boolean; keepContact?: boolean }
  /** The wall goes through the sections as a loft's does; round and point ends are built on it. A capped tube along points is one. */
  | { kind: "through" };

/** Corner transition at C0 / sharp joints along a swept spine. */
export type SweepTransition = "round" | "right" | "transformed";

/** Exact kernel pipe-shell sweep along a 3D spine curve (`BRepOffsetAPI_MakePipeShell`). */
export interface SweepOp {
  kind: "sweep";
  op: BooleanKind;
  sections: LoftSection[];
  spine: Curve3D;
  mode?: SweepMode;
  transition?: SweepTransition;
  /** `[u, factor]` scale stations along normalized spine parameter `u` in `[0, 1]`. */
  scale?: [number, number][];
  /** Total smooth twist along the spine, in degrees. */
  twistDeg?: number;
  /** Round dome or point tip on the spine's start. Absent is flat. */
  capStart?: "flat" | "round" | "point";
  /** Round dome or point tip on the spine's end. Absent is flat. */
  capEnd?: "flat" | "round" | "point";
  /** How far that dome or tip reaches, in millimetres. Absent: about as deep as the end is wide. */
  capLength?: number;
  /** Stripped before the engine sees the op. */
  drawing?: LoftDrawing;
}

/** S4: How an open sheet is built from 3D curves. */
export type SheetMode = "extrude" | "revolve" | "loft" | "planar";

/** S4: Specification of an open B-rep surface ("Sheet"). */
export interface SheetSpec {
  mode: SheetMode;
  curves: Curve3D[];
  dir?: Vec3;
  distance?: number;
  axisOrigin?: Vec3;
  angleDeg?: number;
  ruled?: true;
  symmetric?: true;
}

/** S4: Build an open B-rep surface ("Sheet"), standalone or compounded onto an existing sheet. */
export interface SheetOp extends SheetSpec {
  kind: "sheet";
}

/** S4: Sew open faces/shells within tolerance; auto-promotes to solid when zero naked edges remain. */
export interface SewOp {
  kind: "sew";
  tolerance?: number;
  makeSolid?: boolean;
  capPlanar?: true;
}

/** S4: Direction for thickening an open sheet into a watertight solid. */
export type ThickenDirection = "normal" | "reverse" | "both";

/** S4: Thicken an open sheet/shell into a watertight solid. */
export interface ThickenOp {
  kind: "thicken";
  thickness: number;
  direction?: ThickenDirection;
  tolerance?: number;
}

/** S4: Which half `trimSplit` keeps. */
export type TrimKeep = "above" | "below" | "both";

/** S4: Split a solid or sheet cleanly using an open sculpted surface. */
export interface TrimSplitOp {
  kind: "trimSplit";
  sheet: SheetSpec;
  keep?: TrimKeep;
}

/** S4: Replace a face of a solid with a sculpted surface, extending or trimming adjacent walls cleanly. */
export interface ReplaceFaceOp {
  kind: "replaceFace";
  face: number | FaceRef;
  sheet: SheetSpec;
}

/** S4: Project and imprint a 3D curve onto selected face(s), splitting them into distinct sub-faces. */
export interface SplitFaceOp {
  kind: "splitFace";
  faces: (number | FaceRef)[];
  curve: Curve3D;
  direction?: Vec3;
}

/** How a patch or blend side meets the face beside it. Absent on an edge that touches a face means G1. */
export type SurfaceContinuity = "g0" | "g1" | "g2";

/** One side of a patch, or one side of a blend. */
export interface SurfaceBoundary {
  curve?: Curve3D;
  edges?: EdgePick[];
  face?: number | FaceRef;
  continuity?: SurfaceContinuity;
}

/** S5: Fill an opening. A sheet, so Sew, Thicken, and auto-promotion still apply. */
export interface PatchOp {
  kind: "patch";
  boundaries: SurfaceBoundary[];
  guides?: Curve3D[];
  points?: Vec3[];
  tolerance?: number;
}

/** S6: An M by N NURBS pole grid. A sheet, so Sew, Thicken and TrimSplit run on it. */
export interface NurbsSurfaceOp {
  kind: "nurbsSurface";
  poles: Vec3[][];
  weights?: number[][];
  degreeU?: number;
  degreeV?: number;
  knotsU?: number[];
  multsU?: number[];
  knotsV?: number[];
  multsV?: number[];
  periodicU?: boolean;
  periodicV?: boolean;
  /** Each pair is `[parameter, times]`. */
  insertU?: [number, number][];
  insertV?: [number, number][];
  elevateU?: number;
  elevateV?: number;
}

/** S5: Bridge two open edges or chains at G1 or G2, with a tension on each side. */
export interface BlendSurfaceOp {
  kind: "blendSurface";
  a: SurfaceBoundary;
  b: SurfaceBoundary;
  continuity?: SurfaceContinuity;
  tensionA?: number;
  tensionB?: number;
  tolerance?: number;
}

/** A closed loop on a profile's plane. A loop inside no other is an outline; one inside an outline is its hole. */
export interface ProfileLoop {
  start: Vec2;
  segments: ProfileSegment[];
}

/**
 * One history row for a composite edit. Each step is built on the shape the one before left.
 * `source` keeps the composite as typed so an edit can reopen it. Rib networks also carry their replay topology version.
 */
export interface GroupOp {
  kind: "group";
  /** The history row's name, e.g. "Pocket 10 × 10, 2 bars". */
  label: string;
  /** The composite as typed (`{kind: "pocket", ...}`). Absent on a group that was not typed as one. */
  source?: unknown;
  steps: ModelOp[];
  /** I19: every step is a tool of this one boolean, built alone and combined at once. Absent on a step-by-step group. */
  combine?: BooleanKind;
}

/**
 * A closed outline of `[u, v]` points on a plane, as a workplane is: `origin`, and `turn` about X, then Y, then Z, whose
 * columns are U, V, and W. An extrude pushes it `depth` along W (−W when negative), or centred on the plane with
 * `symmetric`; a revolve turns it about an in-plane axis. Either is then fused, cut, or intersected with the solid.
 * `loops` replaces `profile`: each loop inside no other is an outline, a loop inside one is its hole, and one inside a
 * hole is an island, up to 1,000 loops, all in one boolean.
 */
export interface ExtrudeOp {
  kind: "extrude";
  op: BooleanKind;
  origin: Vec3;
  turn: Vec3;
  profile?: Vec2[];
  depth: number;
  symmetric?: true;
  /** Splines through the points instead of straight edges, sharp at the points `corners` lists. */
  smooth?: true;
  corners?: number[];
  /** K3. The other side of the plane, above 0. Absent on a plain extrude. */
  depth2?: number;
  /** K3. Draft angle in degrees. Positive makes the section smaller as W increases. Absent when there is none. */
  draftDeg?: number;
  /** K3. Stop at this face. A fresh pick is an index; a stored op names `{index, mid, areaMm2}`. */
  upTo?: number | FaceRef;
  /** K1: closed loops in place of `profile`. Absent for a point profile. */
  loops?: ProfileLoop[];
  /**
   * I20 cells: with any of these, each outline of `loops` is one cell, clipped to `clip` (loops on the same plane),
   * left out under `minArea` mm², its corners rounded to `cornerRadius`; every cell meets the solid in one boolean.
   */
  clip?: ProfileLoop[];
  cornerRadius?: number;
  minArea?: number;
  /**
   * --- F1. The sketch this extrude was edited as. The kernel never reads it.
   * Absent on an extrude from before sketches, and on one typed without a drawing.
   */
  sketch?: SketchData;
}

/** Turned `angleDeg` (360 when absent) about the line through `axisOrigin` ([0, 0]) along `axisDir` (V, [0, 1]). */
export interface RevolveOp {
  kind: "revolve";
  op: BooleanKind;
  origin: Vec3;
  turn: Vec3;
  profile?: Vec2[];
  axisOrigin?: Vec2;
  axisDir?: Vec2;
  angleDeg?: number;
  smooth?: true;
  corners?: number[];
  /** K1: closed loops in place of `profile`. Absent for a point profile. */
  loops?: ProfileLoop[];
  /**
   * --- F2. The sketch this revolve was edited as. The kernel never reads it.
   * Absent on a revolve from before sketches, and on one typed without a drawing.
   */
  sketch?: SketchData;
}

/**
 * One cross-section of a loft, on a plane as a profile's is: a closed outline of `[u, v]` points (smooth, sharp at
 * `corners`, as a profile's), a circle of `radius` about the plane's origin (an ellipse with `radiusV` along V),
 * `loops`, or a point `apex` cap (valid as first or last loft section).
 */
export interface LoftSection {
  origin: Vec3;
  turn: Vec3;
  profile?: Vec2[];
  radius?: number;
  radiusV?: number;
  smooth?: true;
  corners?: number[];
  /** K1: closed loops in place of `profile` or `radius`. Absent otherwise. */
  loops?: ProfileLoop[];
  /** S3: degenerate point cap at the start or end of a loft. */
  apex?: Vec3;
}

/** S3: Start or end boundary tangency/curvature condition for a controlled loft. */
export type LoftBoundary =
  | { kind: "free" }
  | { kind: "normal"; tension?: number }
  | { kind: "tangent"; dir: Vec3; tension?: number }
  | { kind: "curvature"; dir?: Vec3; tension?: number };

/**
 * --- F3. A sweep remembered on the loft it became. The kernel never reads it.
 * `scale` is the MCP sweep field: one number, or one per path point. There is no twist field.
 */
export interface SweepDrawing {
  profile: SketchData;
  pathSketch?: SketchData;
  path: Vec3[];
  scale: number | number[];
  /** A number `scale` is the size at the path's end. Absent on a sweep from before 3.0.1, where it was the whole size. */
  scaleAtEnd?: true;
  /** Solid edges the path was picked from, when it was. */
  edges?: number[];
}

/**
 * --- F3. The sketches a loft was picked from. Absent on a loft from before this field.
 * `sketches` lines up with `sections`; null is a face, or a section typed without a drawing.
 */
export interface LoftDrawing {
  sketches?: (SketchData | null)[];
  sweep?: SweepDrawing;
}

/** A solid through `sections` in order, smooth or `ruled` (flat between sections), fused, cut, or intersected. */
export interface LoftOp {
  kind: "loft";
  op: BooleanKind;
  sections: LoftSection[];
  ruled?: true;
  /** S3: 3D guide rail curves shaping the loft between sections. */
  guides?: Curve3D[];
  /** S3: Start boundary condition (free, normal, tangent, curvature). */
  startCondition?: LoftBoundary;
  /** S3: End boundary condition (free, normal, tangent, curvature). */
  endCondition?: LoftBoundary;
  /** S3: Close the last section smoothly back to the first (periodic ring / torus). */
  closed?: true;
  /** S3: Enable curvature-fairing B-spline smoothing. */
  smoothing?: true;
  /** S3: Cap maximum U/V B-spline degree (default 8). */
  maxDegree?: number;
  /** --- F3. Stripped before the engine sees the op. An old loft has none. --- */
  drawing?: LoftDrawing;
}

/** The solid hollowed inward to walls `thickness` thick, with `openFaces` removed: indexes when fresh, references once stored. */
export interface ShellOp {
  kind: "shell";
  thickness: number;
  openFaces?: (number | FaceRef)[];
}

/** A face pulled along its outward normal. Positive distance adds material; negative cuts it away. */
export interface FaceExtrudeOp {
  kind: "faceExtrude";
  face: number | FaceRef;
  distance: number;
  /** Degrees. Absent when there is no draft. */
  draftDeg?: number;
  /** The face the prism stops at. Absent when the distance sets the length. */
  upTo?: number | FaceRef;
}

/** One face of a `moveFaces`, moved `distance` along its outward normal. */
export interface FaceMove {
  face: number | FaceRef;
  distance: number;
}

/**
 * Faces offset along their outward normals. The neighbours extend or trim. `settle` as for an edge move: where they cannot
 * go that far, all of them go the same share of their way.
 */
export interface MoveFacesOp {
  kind: "moveFaces";
  faces: FaceMove[];
  settle?: true;
}

/**
 * DE2a (docs/plan-direct-edit.md). Edges moved by `offset`, each parallel to itself: the flat faces beside one turn about
 * their far sides, and a round rim's wall becomes a cone. For a rim the offset is read at the edge's middle. `settle`
 * takes the nearest place that works; the engine stores the step where it went, without `settle`. With `stay` (DE2d) the end
 * of the one edge nearest to that point stays and only the other goes, so the edge tilts and each face turns about its side
 * at the end that stays.
 */
export interface MoveEdgesOp {
  kind: "moveEdges";
  edges: (number | EdgeRef)[];
  offset: Vec3;
  stay?: Vec3;
  settle?: true;
}

/**
 * DE3 (docs/plan-direct-edit.md). The flat face turned by `deg` about the line through `point` along `axis`, which lies in
 * it; the neighbours follow. Seen from outside, the side a quarter turn on from `axis` comes out for a positive angle.
 * `settle` as for an edge move.
 */
export interface TurnFaceOp {
  kind: "turnFace";
  face: number | FaceRef;
  point: Vec3;
  axis: Vec3;
  deg: number;
  settle?: true;
}

/**
 * DE3. The hole, pocket or boss `face` is part of, moved by `offset` over the faces it stands on. It keeps its size. `what`
 * is its name, which the engine fills in. `settle` as for an edge move.
 */
export interface MoveFeatureOp {
  kind: "moveFeature";
  face: number | FaceRef;
  offset: Vec3;
  what?: string;
  settle?: true;
}

/**
 * DE4 (docs/plan-direct-edit.md). Faces taken off, the ones around them closing the gap. Where that cannot be with these
 * alone, the rounds they were made with go too, else the whole hole, pocket, boss, slot or step; the engine stores the
 * step with every face that went.
 */
export interface DeleteFacesOp {
  kind: "deleteFaces";
  faces: (number | FaceRef)[];
}

/** A face of the solid, or a plane, that a draft leaves fixed. */
export type DraftNeutral = number | FaceRef | { origin: Vec3; normal: Vec3 };

/**
 * Faces tilted by `angleDeg`. A positive angle opens them toward `pull` (default +Z), so the part releases:
 * a box drafted about its bottom shrinks at the top. Absent `neutral` is the plane through the lowest point of
 * the faces along the pull.
 */
export interface DraftOp {
  kind: "draft";
  faces: (number | FaceRef)[];
  angleDeg: number;
  pull?: Vec3;
  neutral?: DraftNeutral;
}

/**
 * A hole into `axis` from `origin`. `through` cuts to wherever the part ends, worked out by the engine from the solid it
 * is cut from, so `depth` stays only for the panel. A counterbore is a wider, shallow bore at the entry: both its fields,
 * or neither. The newer fields are absent when off, so an older op, file and probe key read as before.
 */
export interface HoleOp {
  kind: "hole";
  origin: Vec3;
  axis: Vec3;
  radius: number;
  depth: number;
  through?: true;
  counterboreRadius?: number;
  counterboreDepth?: number;
}

export interface Fingerprint {
  volumeMm3: number;
  faces: number;
  edges: number;
}

/** The Prepare state that names one shape's surface. Saved when the plate leaves a node, put back when it returns. */
export interface PrepareKeep {
  supportEdits: EditEntry[];
  supportPaint: readonly PaintDisk[];
  seamPaint: readonly SeamDisk[];
  reinforcement: readonly ReinforceRegion[];
  partScale: number;
}

/** The plate's mesh for a node the plate has held. The buffers are shared, never copied. */
export interface PlateMesh {
  name: string;
  bytes: ArrayBuffer;
  sourcePos: Float32Array;
  /** `meshTokenOf(bytes)`. */
  token: string;
  /** The node's STEP, once written. The plate object carries it as `brep` while it holds this node. */
  step?: ArrayBuffer;
  /**
   * --- Organic surfaces S4: the kernel's verdict on this mesh (`sheetVerdict` in src/model-sheet.ts), set where a
   * mesh is made from a Model reply. Absent: unknown (a part's own imported file), which leaves the object's mark alone.
   */
  sheet?: boolean;
}

export interface ModelNode {
  id: NodeId;
  parent: NodeId | null;
  /** Null on the root. */
  op: ModelOp | null;
  label: string;
  /** The user's name for the step, shown instead of `label`. */
  name?: string;
  fingerprint: Fingerprint | null;
  /** Why the engine could not rebuild this node. Nothing under it rebuilds either. */
  broken?: string;
  /** It rebuilt with another result than the file had, and that result stands (`changedResult`). For this session: the file gets the new one. */
  changed?: string;
  /** A split: the key of the tree its other piece roots. */
  piece?: string;
  /**
   * A split to print: the keys of the trees its pieces 2, 3, … root, in partition order. Null for a piece no tree here
   * holds, so the list still counts the parts.
   */
  pieces?: (string | null)[];
  /** A split to print with dowels: the key of the tree its pins root (plan section 11). */
  pins?: string | null;
  keep?: PrepareKeep;
  mesh?: PlateMesh;
  /** --- Plugin steps (docs/plan-recipe-plugins.md D8). On a recipe run's first node: what ran, with what. */
  plugin?: PluginStamp;
  /** On every node of a recipe run: the run's id, this node's place in it (1-based) and its length. */
  run?: RunMark;
  /**
   * --- docs/plan-native-recipes.md 7.1. A recipe's queued step, built in one boolean with the steps from this node on
   * to the last that carries the same mark; only that last one held a solid when it was built. Absent on a step built on
   * its own. An app that does not know the mark reads it as an ordinary step.
   */
  builtWith?: NodeId;
  /**
   * --- Organic surfaces S4: the kernel's sheet verdict on this node's last reply (`sheetVerdict`), for its History
   * badge. Not saved: the plate object's mark (`PlateObject.sheet`) is what Slice and Export read.
   */
  sheet?: boolean;
}

/**
 * The recipe a run of steps came from. A library plugin's run names the plugin and its version; a draft (a run kept only
 * with the project) names the recipe and has version 0. The engine never sees it.
 */
/** A plugin step's value: a number, toggle, choice or text, or a picked face or outline as a JSON object (API 1.2). */
export type PluginValue = number | boolean | string | { [key: string]: unknown };

export interface PluginStamp {
  /** The plugin's id, or the recipe's name for a draft. */
  plugin: string;
  /** Counts up from 1; 0 for a draft. */
  version: number;
  /** SHA-256 of the body that ran: the key of the project's copy. */
  sha256: string;
  /** The recipe API level it was built against, as "1.1". */
  api: string;
  /** A picked face or outline (API 1.2) is a JSON object: `src/recipe/picks.ts`. */
  params: Record<string, PluginValue>;
  /** A number typed as an expression of project parameters. */
  exprs?: Record<string, string>;
  /** What the run read of the printer. */
  context: { bedMm: [number, number, number]; nozzleMm: number };
  /** The run's last node's, so a rebuild with the same values can say when it drifted. */
  fingerprint: Fingerprint | null;
  /**
   * --- Recipe API 1.16 (docs/plan-plugin-recipes.md). The plugins the run ran from inside it (`run_plugin`), each pinned
   * to the version and the code that ran, by id: a rebuild runs the same code, which the project keeps a copy of.
   */
  uses?: PluginPins;
  /**
   * --- Recipe API 1.27. The footprint files the run read (`footprint`), by the path it named, with their hash and size:
   * a rebuild warns when one changed since (`src/recipe/footprint.ts`).
   */
  footprints?: Record<string, { sha256: string; bytes: number }>;
}

/** A plugin a recipe ran from inside it, pinned: its version and the hash of the code that ran. */
export interface PluginPin {
  version: number;
  sha256: string;
}

/** The plugins one run ran from inside it, by plugin id (API 1.16). */
export type PluginPins = Record<string, PluginPin>;

export interface RunMark {
  id: string;
  k: number;
  n: number;
}

/** An extrude, a revolve, a loft, a sweep, an open sheet, or a NURBS surface that can start a part on its own (K2 / S2 / S4 / S6). */
export type FeatureOp = ExtrudeOp | RevolveOp | LoftOp | SweepOp | SheetOp | NurbsSurfaceOp;

export function isFeatureOp(op: ModelOp): op is FeatureOp {
  return op.kind === "extrude" || op.kind === "revolve" || op.kind === "loft" || op.kind === "sweep" || op.kind === "sheet" || op.kind === "nurbsSurface";
}

/**
 * Where the root solid comes from: STEP bytes, a primitive built from its numbers, a feature built against nothing, or the
 * piece a split cut off in another tree. A split to print's piece names its part number, `index` (2, 3, …).
 */
export type ModelRoot =
  | { kind: "step"; name: string; bytes: ArrayBuffer }
  | { kind: "primitive"; solid: PrimitiveSpec; exprs?: Record<string, string> }
  | { kind: "feature"; op: FeatureOp }
  | { kind: "piece"; tree: string; node: NodeId; index?: number; pins?: true };

export interface ModelTree {
  key: string;
  root: ModelRoot;
  nodes: ReadonlyMap<NodeId, ModelNode>;
  nextId: NodeId;
  current: NodeId;
  committed: NodeId;
  /** The child Redo goes to from each node: the newest one applied or jumped through. */
  lastChild: ReadonlyMap<NodeId, NodeId>;
  /**
   * The root was replaced and every node rebuilt under its own id (`withoutBuilds`): the plate's node, even when it is
   * the one shown, has a new solid to take. Kept until a commit gives that node its mesh again.
   */
  rebuilt?: true;
}

/** Kept in `model-tree-path.ts`, so the first chunk reads them without this module and every primitive it labels. */
export { ROOT, pathTo };

export function newTree(key: string, root: ModelRoot, label: string, fingerprint: Fingerprint | null, description?: unknown): ModelTree {
  // A recipe's part description is a saved root caption, separate from the pad-matching object name.
  const name = typeof description === "string" ? description.trim().slice(0, 80) : "";
  return {
    key,
    root,
    nodes: new Map([[ROOT, { id: ROOT, parent: null, op: null, label, fingerprint, ...(name ? { name } : {}) }]]),
    nextId: ROOT + 1,
    current: ROOT,
    committed: ROOT,
    lastChild: new Map(),
  };
}

/** A fresh id for the next Apply. Taken even if the Apply fails, so the engine never sees one id twice. */
export function reserveId(tree: ModelTree): [ModelTree, NodeId] {
  return [{ ...tree, nextId: tree.nextId + 1 }, tree.nextId];
}

export function childrenOf(tree: ModelTree, id: NodeId): NodeId[] {
  return [...tree.nodes.values()].filter((node) => node.parent === id).map((node) => node.id).sort((a, b) => a - b);
}

/**
 * The result of an Apply on `parent`, now current. From a node that already has children this
 * starts a new branch; the old ones stay, and Redo from `parent` follows the new one.
 */
export function withChild(tree: ModelTree, parent: NodeId, child: Omit<ModelNode, "parent">): ModelTree {
  const nodes = new Map(tree.nodes);
  nodes.set(child.id, { ...child, parent });
  const lastChild = new Map(tree.lastChild);
  lastChild.set(parent, child.id);
  return { ...tree, nodes, lastChild, nextId: Math.max(tree.nextId, child.id + 1), current: child.id };
}

/**
 * --- docs/plan-native-recipes.md 7.1. The steps `gone` (a recipe's queued booleans, built as groups under `from`)
 * replaced by `chain`, one step per op as the recipe sent them, each the child of the one before. The last is shown.
 */
export function rechained(tree: ModelTree, from: NodeId, gone: readonly NodeId[], chain: readonly Omit<ModelNode, "parent">[]): ModelTree {
  const drop = new Set(gone);
  const nodes = new Map([...tree.nodes].filter(([id]) => !drop.has(id)));
  const lastChild = new Map([...tree.lastChild].filter(([id]) => !drop.has(id)));
  let parent = from;
  for (const node of chain) {
    nodes.set(node.id, { ...node, parent });
    lastChild.set(parent, node.id);
    parent = node.id;
  }
  return { ...tree, nodes, lastChild, current: parent, nextId: Math.max(tree.nextId, parent + 1) };
}

/** Show `id`. Redo from each node above it now leads back down to it. */
export function jumped(tree: ModelTree, id: NodeId): ModelTree {
  const path = pathTo(tree, id);
  if (path.length === 0) return tree;
  const lastChild = new Map(tree.lastChild);
  for (let i = 1; i < path.length; i += 1) lastChild.set(path[i - 1]!, path[i]!);
  return { ...tree, lastChild, current: id };
}

/** Where Undo goes: the parent. Null at the root. */
export function undoTarget(tree: ModelTree): NodeId | null {
  return tree.nodes.get(tree.current)?.parent ?? null;
}

/** Where Redo goes: the child last applied or jumped through. */
export function redoTarget(tree: ModelTree): NodeId | null {
  const next = tree.lastChild.get(tree.current);
  return next != null && tree.nodes.has(next) ? next : null;
}

export function withNode(tree: ModelTree, id: NodeId, patch: Partial<Omit<ModelNode, "id" | "parent">>): ModelTree {
  const node = tree.nodes.get(id);
  if (!node) return tree;
  const nodes = new Map(tree.nodes);
  nodes.set(id, { ...node, ...patch });
  return { ...tree, nodes };
}

/** `id` and every node under it. */
export function subtree(tree: ModelTree, id: NodeId): Set<NodeId> {
  const found = new Set<NodeId>(tree.nodes.has(id) ? [id] : []);
  for (const node of [...tree.nodes.values()].sort((a, b) => a.id - b.id)) {
    if (node.parent !== null && found.has(node.parent)) found.add(node.id);
  }
  return found;
}

/**
 * The tree without `id` and everything under it. Null for the root, or for a branch that holds the
 * node the view shows or the plate holds, a node the plate held (a Prepare undo can put its mesh
 * back), or a split whose piece roots a tree of its own. Redo from the parent falls back to its
 * newest other child.
 */
export function dropped(tree: ModelTree, id: NodeId): ModelTree | null {
  const node = tree.nodes.get(id);
  if (!node || node.parent === null) return null;
  const gone = subtree(tree, id);
  if (gone.has(tree.current) || gone.has(tree.committed)) return null;
  if ([...gone].some((at) => tree.nodes.get(at)?.mesh || makesParts(tree.nodes.get(at)))) return null;
  const nodes = new Map([...tree.nodes].filter(([key]) => !gone.has(key)));
  const lastChild = new Map([...tree.lastChild].filter(([from]) => !gone.has(from)));
  if (gone.has(lastChild.get(node.parent) ?? -1)) {
    const rest = [...nodes.values()].filter((other) => other.parent === node.parent).map((other) => other.id);
    if (rest.length > 0) lastChild.set(node.parent, Math.max(...rest));
    else lastChild.delete(node.parent);
  }
  return { ...tree, nodes, lastChild };
}

/** Whether a split or a split to print at `node` made a part that a tree of its own roots. */
export function makesParts(node: ModelNode | undefined): boolean {
  return !!node?.piece || (node?.pieces ?? []).some((key) => key != null) || !!node?.pins;
}

/**
 * --- D9. The steps a split to print's piece had after its root, which a rebuild of that piece replays, oldest first: those
 * on the way to the step shown, then a branch kept broken under it by an earlier rebuild (its newest), so a step that did
 * not build once is tried again rather than lost.
 */
export function keptSteps(tree: ModelTree): NodeId[] {
  const steps = pathTo(tree, tree.current).slice(1);
  let at = tree.current;
  let broken = false;
  for (;;) {
    const below = childrenOf(tree, at).filter((id) => broken || tree.nodes.get(id)?.broken);
    const next = below.at(-1);
    if (next === undefined) break;
    broken = true;
    steps.push(next);
    at = next;
  }
  return steps.filter((id) => tree.nodes.get(id)?.op);
}

/** How many parts a split to print made, read from its node's `pieces`. Undefined for any other step. */
export function partsOf(node: Pick<ModelNode, "op" | "pieces">): number | undefined {
  return node.op?.kind === "partition" && node.pieces ? node.pieces.length + 1 : undefined;
}

/**
 * The child of `parent` that `op` already built, so an Apply of the same numbers jumps to it instead
 * of building it again. A stored edge matches a fresh pick by index.
 */
export function childWithOp(tree: ModelTree, parent: NodeId, op: ModelOp): NodeId | null {
  return childrenWithOp(tree, parent, op)[0] ?? null;
}

/** Every child of `parent` that `op` built, oldest first, none broken. */
export function childrenWithOp(tree: ModelTree, parent: NodeId, op: ModelOp): NodeId[] {
  const want = canonical(op);
  return childrenOf(tree, parent).filter((id) => {
    const node = tree.nodes.get(id);
    return !!node?.op && !node.broken && canonical(node.op) === want;
  });
}

function canonical(op: ModelOp): string {
  return JSON.stringify(canonicalValue(op), (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value,
  );
}

/** The op as `childWithOp` compares it, including the rib topology version, as the kernel's `same_request`. */
function canonicalValue(op: ModelOp): unknown {
  // A stored reference matches a fresh index pick; an earlier step's edges match as they are.
  const index = (pick: EdgePick | FaceRef) => (typeof pick === "number" ? pick : "index" in pick ? pick.index : pick);
  if (op.kind === "fillet" || op.kind === "chamfer" || op.kind === "moveEdges") return { ...op, edges: op.edges.map(index) };
  if (op.kind === "shell" && op.openFaces) return { ...op, openFaces: op.openFaces.map(index) };
  if (op.kind === "extrude" && op.upTo !== undefined) return { ...op, upTo: index(op.upTo) };
  if (op.kind === "faceExtrude") return { ...op, face: index(op.face), ...(op.upTo !== undefined ? { upTo: index(op.upTo) } : {}) };
  if (op.kind === "replaceFace") return { ...op, face: index(op.face) };
  if (op.kind === "splitFace") return { ...op, faces: op.faces.map(index) };
  if (op.kind === "moveFaces") return { ...op, faces: op.faces.map((row) => ({ ...row, face: index(row.face) })) };
  if (op.kind === "deleteFaces") return { ...op, faces: op.faces.map(index) };
  if (op.kind === "turnFace") return { ...op, face: index(op.face) };
  if (op.kind === "moveFeature") return { ...op, face: index(op.face), what: undefined };
  if (op.kind === "draft") {
    const face = (pick: number | FaceRef) => (typeof pick === "number" ? pick : pick.index);
    const neutral = op.neutral;
    return {
      ...op,
      faces: op.faces.map(face),
      ...(neutral === undefined ? {} : { neutral: typeof neutral === "number" || "index" in neutral ? face(neutral) : neutral }),
    };
  }
  if (op.kind === "group") {
    const { source: _source, label: _label, steps, ...rest } = op;
    const source = _source as {kind?:unknown;ribTools?:unknown} | null | undefined;
    const compactRibs = source?.kind === "ribNet" && source.ribTools === 1;
    return { ...rest, steps: steps.map(canonicalValue), ...(compactRibs ? {ribTools:1} : {}) };
  }
  return op;
}

/**
 * `op` with each step its blend takes edges from renamed by `ids`: an edit replays a step under new ids, so a blend
 * that took edges from a replayed step takes them from its new id. `op` itself when nothing is renamed.
 */
export function renumberedSteps(op: ModelOp, ids: ReadonlyMap<NodeId, NodeId>): ModelOp {
  // --- A1 group: a blend inside a group takes edges from the replayed step's new id. ---
  if (op.kind === "group") {
    const steps = op.steps.map((step) => renumberedSteps(step, ids));
    // A pattern or mirror names its source steps; a replayed source step has a new id.
    const of = (op.source as { of?: unknown } | undefined)?.of;
    const renamed = Array.isArray(of) && of.some((id) => ids.has(id)) ? of.map((id) => ids.get(id) ?? id) : null;
    if (!renamed && steps.every((step, i) => step === op.steps[i])) return op;
    return { ...op, steps, ...(renamed ? { source: { ...(op.source as Record<string, unknown>), of: renamed } } : {}) };
  }
  // Every field that can hold an earlier step's edges: blend and transition edges, a curve made of edges (a sweep's
  // spine or auxiliary spine, a loft's guides, a sheet's curves, a split line), and a patch's or blend's sides.
  const picks = (edges: EdgePick[]): EdgePick[] =>
    edges.some((edge) => isEdgeStep(edge) && ids.has(edge.fromNode))
      ? edges.map((edge) => (isEdgeStep(edge) && ids.has(edge.fromNode) ? { ...edge, fromNode: ids.get(edge.fromNode)! } : edge))
      : edges;
  const curve = (c: Curve3D): Curve3D => {
    if (c.kind !== "edges") return c;
    const edges = picks(c.edges);
    return edges === c.edges ? c : { ...c, edges };
  };
  const curves = (list: Curve3D[]): Curve3D[] => {
    const next = list.map(curve);
    return next.every((c, i) => c === list[i]) ? list : next;
  };
  const side = (b: SurfaceBoundary): SurfaceBoundary => {
    const edges = b.edges ? picks(b.edges) : undefined;
    const c = b.curve ? curve(b.curve) : undefined;
    return edges === b.edges && c === b.curve ? b : { ...b, ...(edges ? { edges } : {}), ...(c ? { curve: c } : {}) };
  };
  const sheet = (spec: SheetSpec): SheetSpec => {
    const next = curves(spec.curves);
    return next === spec.curves ? spec : { ...spec, curves: next };
  };
  switch (op.kind) {
    case "fillet":
    case "chamfer":
    case "transition": {
      const edges = picks(op.edges);
      return edges === op.edges ? op : { ...op, edges };
    }
    case "sweep": {
      const spine = curve(op.spine);
      const aux = op.mode?.kind === "auxSpine" ? curve(op.mode.spine) : null;
      if (spine === op.spine && (!aux || (op.mode?.kind === "auxSpine" && aux === op.mode.spine))) return op;
      return { ...op, spine, ...(aux && op.mode?.kind === "auxSpine" ? { mode: { ...op.mode, spine: aux } } : {}) };
    }
    case "loft": {
      if (!op.guides) return op;
      const guides = curves(op.guides);
      return guides === op.guides ? op : { ...op, guides };
    }
    case "sheet": {
      const next = curves(op.curves);
      return next === op.curves ? op : { ...op, curves: next };
    }
    case "trimSplit":
    case "replaceFace": {
      const next = sheet(op.sheet);
      return next === op.sheet ? op : { ...op, sheet: next };
    }
    case "splitFace": {
      const next = curve(op.curve);
      return next === op.curve ? op : { ...op, curve: next };
    }
    case "patch": {
      const boundaries = op.boundaries.map(side);
      const guides = op.guides ? curves(op.guides) : undefined;
      if (boundaries.every((b, i) => b === op.boundaries[i]) && guides === op.guides) return op;
      return { ...op, boundaries, ...(guides ? { guides } : {}) };
    }
    case "blendSurface": {
      const a = side(op.a);
      const b = side(op.b);
      return a === op.a && b === op.b ? op : { ...op, a, b };
    }
    default:
      return op;
  }
}

/** The engine's own tolerance for "the same solid" (`Fingerprint::matches`, crates/lime-model-occt/src/tree.rs). */
const sameSolid = (a: Fingerprint, b: Fingerprint) => a.faces === b.faces && a.edges === b.edges && Math.abs(a.volumeMm3 - b.volumeMm3) <= 1e-6 * Math.max(1, Math.abs(a.volumeMm3));

/**
 * What to say when a saved step comes back as another solid. The engine stops every such step but one: a pull beside a
 * round, which moved other faces too before 8.8, and the steps built on it (docs/plan-direct-edit.md, D5).
 */
export function changedResult(saved: Fingerprint | null, now: Fingerprint | null): string | null {
  if (!saved || !now || sameSolid(saved, now)) return null;
  const mm3 = (value: number) => `${Math.round(value * 10) / 10} mm³`;
  return `This result changed: ${mm3(now.volumeMm3)}, it was ${mm3(saved.volumeMm3)}. A push or pull beside a rounded edge used to move other faces too, and now it moves only the one you picked. Check the part's size`;
}

/**
 * `tree` with everything a build left on its nodes dropped: fingerprints and plate meshes. A root edit
 * rebuilds every node under the same ids, so a node's old plate mesh must not go back to the plate (`commitModel` takes
 * a node's stored mesh first). The Prepare state (`keep`) stays.
 */
export function withoutBuilds(tree: ModelTree): ModelTree {
  const nodes = new Map(tree.nodes);
  for (const [id, node] of nodes) {
    const { mesh: _mesh, ...rest } = node;
    nodes.set(id, { ...rest, fingerprint: null });
  }
  return { ...tree, nodes, rebuilt: true };
}

/** The node whose plate mesh is `token`: how a plate restored by Prepare undo finds its place in the tree. */
export function nodeWithMesh(tree: ModelTree, token: string): NodeId | null {
  for (const node of tree.nodes.values()) if (node.mesh?.token === token) return node.id;
  return null;
}

/** A plate object as the plate or a Prepare step holds it: its id, its tree's key if it has one, and its mesh. */
export interface TreeRef {
  id: string;
  key?: string;
  token?: string;
}

/**
 * The trees still in use, found as Model finds them: the tree an object names; a tree of that object
 * with a step whose plate mesh it holds (after a Prepare undo to before it had a key); for an object
 * that names no tree, any tree with its mesh (a copy finding the step it copies); and from each, the
 * tree its piece was split from, the trees of the pieces its splits made, and the trees its joins take a tool from,
 * which stay as long as a join names them, on the plate or not.
 */
export function reachableTrees(trees: ReadonlyMap<string, ModelTree>, refs: Iterable<TreeRef>): Set<string> {
  const queue: string[] = [];
  // Every undo step names every part, so the trees that hold a mesh are looked up, not searched for: with 260 parts and a
  // full undo list the search took over a second at each click (2026-12-25).
  const holding = new Map<string, string[]>();
  for (const tree of trees.values()) {
    for (const token of new Set([...tree.nodes.values()].flatMap((node) => (node.mesh ? [node.mesh.token] : [])))) {
      const held = holding.get(token);
      if (held) held.push(tree.key);
      else holding.set(token, [tree.key]);
    }
  }
  const asked = new Set<string>();
  for (const ref of refs) {
    const name = `${ref.id}\n${ref.key ?? ""}\n${ref.token ?? ""}`;
    if (asked.has(name)) continue;
    asked.add(name);
    if (ref.key) queue.push(ref.key);
    if (!ref.token) continue;
    for (const key of holding.get(ref.token) ?? []) if (!ref.key || key.startsWith(`${ref.id}#`)) queue.push(key);
  }
  const keep = new Set<string>();
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    const tree = trees.get(key);
    if (!tree || keep.has(key)) continue;
    keep.add(key);
    if (tree.root.kind === "piece") queue.push(tree.root.tree);
    for (const node of tree.nodes.values()) {
      if (node.piece) queue.push(node.piece);
      for (const piece of node.pieces ?? []) if (piece) queue.push(piece);
      if (node.pins) queue.push(node.pins);
      if (node.op?.kind === "join") queue.push(node.op.tool.key);
    }
  }
  return keep;
}

/** The trees the joins of `tree` take a tool from. */
export function toolKeys(tree: ModelTree): Set<string> {
  const keys = new Set<string>();
  for (const node of tree.nodes.values()) if (node.op?.kind === "join") keys.add(node.op.tool.key);
  return keys;
}

/**
 * Whether tree `from`, or a tree its joins take a tool from, at any depth, is tree `key`. Such a tool would tie two
 * histories that each name the other, so neither could ever be closed, nor its join's branch deleted: it is refused.
 */
export function usesTree(trees: ReadonlyMap<string, ModelTree>, from: string, key: string): boolean {
  const queue = [from];
  const seen = new Set<string>();
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (at === key) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    const tree = trees.get(at);
    if (tree) queue.push(...toolKeys(tree));
  }
  return false;
}

/** A join in another tree that takes its tool from one of `nodes` of tree `key`, or null. */
export function toolUser(trees: ReadonlyMap<string, ModelTree>, key: string, nodes: ReadonlySet<NodeId>): ModelNode | null {
  for (const tree of trees.values()) {
    if (tree.key === key) continue;
    for (const node of tree.nodes.values()) if (node.op?.kind === "join" && node.op.tool.key === key && nodes.has(node.op.tool.node)) return node;
  }
  return null;
}

/** `keys` in an order the engine closes them all in: each tree before the trees its joins take a tool from. */
export function closeOrder(trees: ReadonlyMap<string, ModelTree>, keys: Iterable<string>): string[] {
  const closing = new Set(keys);
  const order: string[] = [];
  const visit = (key: string) => {
    if (!closing.delete(key)) return;
    for (const tree of trees.values()) if (closing.has(tree.key) && toolKeys(tree).has(key)) visit(tree.key);
    order.push(key);
  };
  for (const key of [...closing]) visit(key);
  return order;
}

/** Every node but the root, parents first, as the engine's `open` registers them. */
export function savedNodes(tree: ModelTree): { id: NodeId; parent: NodeId; op: ModelOp; fingerprint: Fingerprint | null }[] {
  return [...tree.nodes.values()]
    .filter((node): node is ModelNode & { parent: NodeId; op: ModelOp } => node.parent !== null && node.op !== null)
    .sort((a, b) => a.id - b.id)
    .map((node) => ({ id: node.id, parent: node.parent, op: node.op, fingerprint: node.fingerprint }));
}

/**
 * What the plate does when it takes the shown node: null when it already holds it. `keep` is the
 * Prepare state saved for that node, or null when it has none, so its paint starts empty. Without a
 * saved state, a scale between the two nodes sets placement scale back to 100%, as Apply of a scale did.
 */
export interface VisitStep {
  from: NodeId;
  to: NodeId;
  keep: PrepareKeep | null;
  resetScale: boolean;
}

export function visitStep(tree: ModelTree): VisitStep | null {
  // A root replaced in place (a sketch root or a NURBS grid edited) leaves the plate's node without its mesh: it commits
  // again though it is the node shown, so the plate takes the new solid.
  if (tree.current === tree.committed && !(tree.rebuilt && !tree.nodes.get(tree.committed)?.mesh)) return null;
  const keep = tree.nodes.get(tree.current)?.keep ?? null;
  return { from: tree.committed, to: tree.current, keep, resetScale: keep === null && scaleBetween(tree, tree.committed, tree.current) };
}

/** Whether a scale op lies on the way from `a` to `b`, through the node both descend from. */
export function scaleBetween(tree: ModelTree, a: NodeId, b: NodeId): boolean {
  const up = new Set(pathTo(tree, a));
  const down = pathTo(tree, b);
  const common = [...down].reverse().find((id) => up.has(id)) ?? ROOT;
  const below = (path: NodeId[]) => path.slice(path.indexOf(common) + 1);
  return [...below(pathTo(tree, a)), ...below(down)].some((id) => tree.nodes.get(id)?.op?.kind === "scale");
}

const BOOLEAN_VERB = { fuse: "Fuse", cut: "Cut", common: "Intersect" } as const;

/** The root's name in the history list: the file's, the primitive a new solid started as ("Box 20×20×20"), or the feature it started as. */
export function rootLabel(root: ModelRoot, fileLabel: string): string {
  if (root.kind === "primitive") return primitiveTitle(root.solid);
  if (root.kind === "feature") return opLabel(root.op);
  return fileLabel;
}

function primitiveTitle(spec: PrimitiveSpec): string {
  const text = primitiveLabel(spec);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const FEATURE_NAMES = { extrude: "Extrude", revolve: "Revolve", loft: "Loft", sweep: "Sweep", sheet: "Sheet", nurbsSurface: "NURBS" } as const;

/**
 * --- F1/E1. A group of extrudes that came from one sketch: no composite `source`, so it is not a pocket,
 * a pattern, or a mirror. Edit reopens that sketch. Any other group stays what it was.
 */
export function isSketchExtrudeGroup(op: ModelOp): op is GroupOp {
  return op.kind === "group" && op.source == null && op.steps.length > 0 && op.steps.every((step) => step.kind === "extrude");
}

/** --- F2. A group of revolves from one sketch. Edit reopens that sketch. Any other group stays what it was. */
export function isSketchRevolveGroup(op: ModelOp): op is GroupOp {
  return op.kind === "group" && op.source == null && op.steps.length > 0 && op.steps.every((step) => step.kind === "revolve");
}

/** The plate name of a solid that started from a sketch: "Extrude 1", and the first number no object of that kind has yet. */
export function featureObjectName(names: Iterable<string>, kind: FeatureOp["kind"]): string {
  const label = FEATURE_NAMES[kind];
  const taken = new Set(names);
  let at = 1;
  while (taken.has(`${label} ${at}`)) at += 1;
  return `${label} ${at}`;
}

/** --- F3. A sweep is a loft op. The plate still calls the object a sweep. --- */
export function sweepObjectName(names: Iterable<string>): string {
  const taken = new Set(names);
  let at = 1;
  while (taken.has(`Sweep ${at}`)) at += 1;
  return `Sweep ${at}`;
}

/**
 * The same tree, now rooted in `op`. Node 0 keeps its id; its label becomes the feature's. A sketch edit
 * (E1) calls this when the root feature's numbers change.
 */
export function withFeatureRoot(tree: ModelTree, op: FeatureOp): ModelTree {
  const root = { kind: "feature" as const, op };
  const nodes = new Map(tree.nodes);
  const node = nodes.get(ROOT);
  if (node) nodes.set(ROOT, { ...node, label: rootLabel(root, node.label) });
  return { ...tree, root, nodes };
}

/** A short name for the step, for the history list. `parts` is how many pieces a split to print made, when known. */
export function opLabel(op: ModelOp, parts?: number): string {
  const n = formatMm;
  switch (op.kind) {
    case "boolean":
      return `${BOOLEAN_VERB[op.op]} ${primitiveLabel(op)}`;
    case "hole": {
      const bore = op.counterboreRadius != null && op.counterboreDepth != null ? `, counterbore ⌀${n(op.counterboreRadius * 2)} × ${n(op.counterboreDepth)}` : "";
      return `Hole ⌀${n(op.radius * 2)} ${op.through ? "through" : `depth ${n(op.depth)}`}${bore}`;
    }
    case "split":
      return splitLabel(op.origin, op.normal);
    case "fillet":
    case "chamfer": {
      const picked = op.edges.filter((edge) => !isEdgeStep(edge)).length;
      const steps = op.edges.filter(isEdgeStep).map((edge) => `${edge.filter && edge.filter !== "all" ? `${edge.filter} ` : ""}edges of node ${edge.fromNode}`);
      const count = [...(picked > 0 || steps.length === 0 ? [picked === 1 ? "1 edge" : `${picked} edges`] : []), ...steps].join(" + ");
      if (op.kind === "fillet") {
        const profile = op.continuity === "g2" ? ", G2" : op.continuity === "conic" ? `, conic ρ=${n(op.rho ?? 0.5)}` : "";
        const radii = op.variable && op.variable.length >= 2
          ? ` r ${n(op.variable[0]![1])}→${n(op.variable[op.variable.length - 1]![1])}`
          : ` r ${n(op.size)}`;
        return `Fillet ${count}${radii}${profile}`;
      }
      const second = op.size2 !== undefined ? ` × ${n(op.size2)}` : op.angleDeg !== undefined ? ` at ${n(op.angleDeg)}°` : "";
      return `Chamfer ${count} ${n(op.size)}${second}${second && op.flip ? ", flipped" : ""}`;
    }
    case "scale":
      return `Scale ${n(op.factor * 100)} %`;
    case "setOrigin": {
      const turned = op.turn.some((value) => value !== 0) ? `, turn ${op.turn.map(n).join(", ")}°` : "";
      return `Set origin to ${op.point.map(n).join(", ")}${turned}`;
    }
    case "unify":
      return "Merge flush faces";
    case "join":
      return `${BOOLEAN_VERB[op.op]} ${op.tool.name}`;
    case "root":
      return primitiveTitle(op);
    case "extrude": {
      const verb = op.op === "fuse" ? "Extrude" : `${BOOLEAN_VERB[op.op]} extrude`;
      const outline = op.loops?.length ? `${op.loops.length}-loop profile` : `${op.profile?.length ?? 0}-point profile`;
      // The depth keeps its sign, which says the side, and its unit, as every other row does.
      const reach = op.upTo != null
        ? "up to a face"
        : `${n(op.depth)}${op.depth2 != null ? ` and ${n(op.depth2)}` : ""} mm${op.depth2 == null && op.symmetric ? " both ways" : ""}`;
      const draft = op.draftDeg != null && op.draftDeg !== 0 ? `, draft ${n(op.draftDeg)}°` : "";
      return `${verb} ${outline} ${reach}${draft}`;
    }
    case "revolve": {
      const verb = op.op === "fuse" ? "Revolve" : `${BOOLEAN_VERB[op.op]} revolve`;
      const outline = op.loops?.length ? `${op.loops.length}-loop profile` : `${op.profile?.length ?? 0}-point profile`;
      return `${verb} ${outline} ${n(op.angleDeg ?? 360)}°`;
    }
    case "loft": {
      // --- F3. A sweep is stored as a loft. The row names the path. ---
      if (op.drawing?.sweep) {
        const verb = op.op === "fuse" ? "Sweep" : `${BOOLEAN_VERB[op.op]} sweep`;
        return `${verb} along ${op.drawing.sweep.path.length} points`;
      }
      const verb = op.op === "fuse" ? "Loft" : `${BOOLEAN_VERB[op.op]} loft`;
      const flags = [op.ruled ? "ruled" : "", op.closed ? "closed" : "", op.guides?.length ? `${op.guides.length} guide${op.guides.length === 1 ? "" : "s"}` : ""].filter(Boolean);
      return `${verb} through ${op.sections.length} sections${flags.length ? `, ${flags.join(", ")}` : ""}`;
    }
    case "sweep": {
      const verb = op.op === "fuse" ? "Sweep" : `${BOOLEAN_VERB[op.op]} sweep`;
      const via = op.spine.kind === "nurbs" ? "NURBS spine" : op.spine.kind === "edges" ? `${op.spine.edges.length} edge${op.spine.edges.length === 1 ? "" : "s"}` : op.spine.kind === "segments" ? `${op.spine.segments.length}-segment spine` : `${op.spine.kind === "polyline" ? op.spine.points.length : op.spine.through.length}-point spine`;
      const twist = op.twistDeg ? `, twist ${n(op.twistDeg)}°` : "";
      return `${verb} along ${via}${twist}`;
    }
    case "shell": {
      const open = op.openFaces?.length ?? 0;
      return `Shell ${n(op.thickness)}, ${open === 0 ? "closed" : open === 1 ? "1 face open" : `${open} faces open`}`;
    }
    // --- A1 group: the row is the composite's name, not a list of its steps. ---
    case "group":
      return op.label;
    // A prism on one face adds or cuts material; it does not move the face, so it is not called a pull.
    case "faceExtrude": {
      const verb = op.distance < 0 ? "Cut" : "Extrude";
      const draft = op.draftDeg ? `, draft ${n(op.draftDeg)}°` : "";
      const until = op.upTo !== undefined ? ", up to a face" : "";
      return `${verb} face ${n(Math.abs(op.distance))} mm${draft}${until}`;
    }
    // --- Split to print (plan section 11). Profiles, connectors and an export target join the label in later milestones.
    case "partition": {
      // --- 3b. An export target names its printer (plan section 11).
      const printer = op.target?.process === "resin" ? (EXPORT_PRINTERS.find((row) => row.id === op.target!.printer)?.name ?? op.target.printer) : null;
      // --- Milestone 10. A sketched cut names itself: "Split to print, sketch, 2 parts".
      const sketched = op.cuts.some((cut) => cut.profile?.kind === "sketch");
      const head = `${printer ? `Split to print for ${printer}` : "Split to print"}${sketched ? ", sketch" : ""}`;
      const joined = parts != null ? jointWord(op) : null;
      return parts != null ? `${head}, ${parts} parts${joined ? `, ${joined}` : ""}` : head;
    }
    // --- Print transitions.
    case "transition": {
      // A lip's gusset runs to the part and its ramp to the first edge, so no size is named.
      if (op.case === "lip" || op.mode === "cut") {
        const lips = op.edges.length === 1 ? "1 lip" : `${op.edges.length} lips`;
        return `Print transition (${lips})${op.mode === "cut" ? ", cut" : ""}, ${n(op.angleDeg ?? 45)}°`;
      }
      const count = op.edges.length === 1 ? "1 edge" : `${op.edges.length} edges`;
      const size = op.size === "face" ? "to the face's end" : `${n(op.size ?? 2)} mm`;
      return `Print transition (${count}), ${n(op.angleDeg ?? 45)}°, ${size}`;
    }
    // --- Text with real fonts: a step of a text group; the group's own label is the row.
    case "lettering": {
      const shown = [...op.text.replace(/\s+/g, " ").trim()].slice(0, 24).join("");
      return `${op.op === "cut" ? "Engrave" : "Raise"} ${shown ? `“${shown}”` : "text"}`;
    }
    case "moveFaces": {
      const count = op.faces.length;
      const distance = op.faces[0]?.distance;
      const shared = distance !== undefined && op.faces.every((row) => row.distance === distance);
      if (count <= 1 && distance !== undefined) return `${distance < 0 ? "Push" : "Pull"} face ${n(Math.abs(distance))} mm`;
      return shared ? `Move ${count} faces ${n(distance)} mm` : `Move ${count} faces`;
    }
    case "moveEdges": {
      const far = n(Math.hypot(...op.offset));
      return op.stay ? `Tilt edge ${far} mm` : op.edges.length === 1 ? `Move edge ${far} mm` : `Move ${op.edges.length} edges ${far} mm`;
    }
    case "turnFace":
      return `Turn face ${n(Math.abs(op.deg))}°`;
    case "moveFeature":
      return `Move ${op.what ?? "feature"} ${n(Math.hypot(...op.offset))} mm`;
    case "deleteFaces":
      return op.faces.length === 1 ? "Delete face" : `Delete ${op.faces.length} faces`;
    case "draft": {
      const walls = op.faces.length === 1 ? "1 wall" : `${op.faces.length} walls`;
      return `Draft ${walls} ${n(op.angleDeg)}°`;
    }
    case "sheet": {
      const mode = op.mode === "extrude" ? "extruded" : op.mode === "revolve" ? "revolved" : op.mode === "loft" ? "lofted" : "planar";
      return `Sheet (${mode})`;
    }
    case "sew":
      return op.capPlanar ? "Cap & sew to solid" : "Sew surfaces";
    case "thicken": {
      const side = op.direction === "both" ? " symmetric" : op.direction === "reverse" ? " inward" : "";
      return `Thicken ${n(op.thickness)} mm${side}`;
    }
    case "trimSplit":
      return op.keep === "both" ? "Split by surface (both)" : `Trim by surface (${op.keep ?? "above"})`;
    case "replaceFace":
      return "Replace face with surface";
    case "splitFace": {
      const count = op.faces.length === 1 ? "1 face" : `${op.faces.length} faces`;
      return `Split ${count} by curve`;
    }
    case "patch":
      return `Patch ${op.boundaries.length} sides`;
    case "blendSurface":
      return `Blend ${op.continuity === "g2" ? "G2" : "G1"}`;
    case "nurbsSurface":
      return `NURBS ${op.poles.length}×${op.poles[0]?.length ?? 0}`;
  }
}

/**
 * --- Split to print (plan section 11). What a split to print's built connectors are called on its row: "dowels", "plugs",
 * "holes" (hardware), or the first of them and "connectors" when a cut mixes types. Null with none built.
 */
function jointWord(op: PartitionModelOp): string | null {
  const types = new Set(op.cuts.flatMap((cut) => (cut.connectors?.on ? (cut.connectors.placed ?? []).map((row) => row.type) : [])));
  if (types.size === 0) return null;
  if (types.size > 1) return "connectors";
  const [only] = types;
  return only === "hardware" ? "holes" : `${only}s`;
}

/** The sketch card's name, or "Sketch N" when the drawing was stored without one. */
function sketchTitle(sketch: SketchData | null | undefined, index: number): string {
  const name = sketch?.name?.trim();
  return name || `Sketch ${index}`;
}

function featureMode(op: BooleanKind): string {
  if (op === "cut") return ", cut";
  if (op === "common") return ", intersect";
  return "";
}

/**
 * The history row for a sketch feature. `fallback` is the stored label (`opLabel`), used for MCP-made
 * steps and for anything that was not drawn from a sketch.
 */
export type StepEffect = "add" | "cut" | "round" | "repeat";

/** What a step does to the material, for its colour in History. Null for one that only moves, cleans or splits. */
export function stepEffect(op: ModelOp | null): StepEffect | null {
  if (!op) return null;
  const composite = op.kind === "group" ? (op.source as { kind?: unknown } | undefined)?.kind : undefined;
  if (composite === "pattern" || composite === "mirror") return "repeat";
  if (op.kind === "group") return op.combine ? effectOf(op.combine) : stepEffect(op.steps.at(-1) ?? null);
  if (op.kind === "fillet" || op.kind === "chamfer") return "round";
  if (op.kind === "hole" || op.kind === "shell") return "cut";
  return "op" in op && typeof op.op === "string" ? effectOf(op.op) : op.kind === "root" ? "add" : null;
}

const effectOf = (kind: string): StepEffect => (kind === "fuse" ? "add" : "cut");

export function historyCaption(op: ModelOp | null, fallback: string): string {
  const n = formatMm;
  if (!op) return fallback;
  if (op.kind === "extrude" && op.sketch) {
    const reach = op.upTo != null ? "up to a face" : `${n(Math.abs(op.depth))} mm`;
    return `Extrude ${sketchTitle(op.sketch, 1)}, ${reach}${featureMode(op.op)}`;
  }
  if (op.kind === "revolve" && op.sketch) {
    return `Revolve ${sketchTitle(op.sketch, 1)}, ${n(op.angleDeg ?? 360)}°${featureMode(op.op)}`;
  }
  if (op.kind === "loft" && op.drawing?.sweep) {
    return `Sweep ${sketchTitle(op.drawing.sweep.profile, 1)}${featureMode(op.op)}`;
  }
  if (op.kind === "sweep" && op.drawing?.sweep) {
    return `Sweep ${sketchTitle(op.drawing.sweep.profile, 1)}${featureMode(op.op)}`;
  }
  if (op.kind === "loft" && op.drawing?.sketches && op.drawing.sketches.length >= 2) {
    const sketches = op.drawing.sketches;
    const from = sketchTitle(sketches[0], 1);
    const to = sketchTitle(sketches[sketches.length - 1], sketches.length);
    return `Loft ${from} → ${to}${op.ruled ? ", ruled" : ""}${featureMode(op.op)}`;
  }
  return fallback;
}
