/**
 * A live-bridge message applied to the plate the desktop is showing.
 * Every message carries the whole plate after its tool, so a missed message
 * is repaired by the next one. A mesh travels once per desktop: the message
 * names it by hash, and carries its bytes and triangles only while the
 * desktop has not been sent them. The headless server stays right if this
 * never runs. A gesture in progress (`poseHud`) waits; the mirror does not
 * interrupt it.
 */
import { base64ToBytes } from "./base64.ts";
import { isGlow } from "./part-colour.ts";
import type { Mat3 } from "./mesh-place.ts";
import { copyPose, type Affine, type ObjectFrame } from "./model-space.ts";
import { boxesOverlapXY, parkClear, placeObject, type PlateFileObject, type PlateObject } from "./plate.ts";
import { savedToolObjects, treeBody } from "./saved-tree-body.ts";
import type { SavedTree, SavedTreeBody } from "./model-tree-file.ts";
import { fitOf, withFit, withFits, type Assembly, type FitKind } from "./assembly.ts";

/** Shown when a message names a mesh this window was never sent. The server sends it again on its next tool. */
export const BRIDGE_RESEND = "The MCP session changed a part this window has not received yet. It arrives with the session's next step.";

export interface BridgeSettings {
  layerHeight?: number;
  supports?: boolean;
  blendKind?: string;
  strategy?: string;
  toughness?: number;
}

/** One object after the tool. Poses are the result, not the arguments. */
export interface BridgePlateRow {
  object: string;
  name: string;
  scalePercent: number;
  centered: boolean;
  offset: { x: number; y: number; z: number };
  orient: Mat3;
  /** `fnv1aHex` of the object's file bytes. A key of `meshes`. */
  meshHash?: string;
  /**
   * Where the part stands in Model's shared space (its place in an assembly), as the project file keeps it. A server
   * that sends it sends it for every part, identity included; an older server sends none, and the window then keeps
   * the pose it has. The window takes it with a new part and with a new shape of a part, not with a placement alone:
   * a person's own pose in the window is not overwritten by a move on the plate.
   */
  modelPose?: Affine;
  /** `"part"` when Model numbers are typed in the part's own frame; absent is model space. Read with `modelPose`. */
  frame?: ObjectFrame;
  /** Whether Pose draws the part see-through (`model_place {glass}`). A server since the live mirror always sends it; an
   * older one sends none, and the window keeps what it has. */
  glass?: boolean;
  /** Raytrace light strength. Zero clears it. Older servers leave it out. */
  glow?: number;
  /**
   * The part's display colour (`model_place {colour}`), `#rrggbb`, or `""` for none. A server since part colours always
   * sends it; an older one sends none, and the window keeps what it has.
   */
  color?: string;
  /** "Don't print" (`object_place {dontPrint}`). Always sent by a server that knows it; from an older one the window keeps its own. */
  dontPrint?: boolean;
  /**
   * What the part is made of (`object_place {material}`): a word or a density, or `""` for the filament. Always sent by
   * a server that knows it; from an older one the window keeps its own.
   */
  material?: string | number;
  /**
   * True on the row of a part the tool just made on MCP's default spot (the bed's centre, no place given: `solid_new`,
   * `mesh_import`, `model_build`). Only such a part may the window move off the person's parts (`bridgeParkNew`); every
   * other place MCP sends stands. An older server sends none, so its parts are never moved.
   */
  placedByDefault?: boolean;
}

/** A row's `modelPose` when it is one: nine and three finite numbers. Anything else is no pose. */
export function bridgeModelPose(raw: unknown): Affine | null {
  const pose = raw as { m?: unknown; t?: unknown } | null | undefined;
  const numbers = (list: unknown, count: number): list is number[] => Array.isArray(list) && list.length === count && list.every((value) => typeof value === "number" && Number.isFinite(value));
  if (!pose || !numbers(pose.m, 9) || !numbers(pose.t, 3)) return null;
  return copyPose({ m: pose.m, t: pose.t });
}

/** A mesh as the server slices it: its file, and the triangles it read from that file. */
export interface BridgeMesh {
  fileName: string;
  bytesB64: string;
  /** Float32 xyz triangles, little-endian, in the object's source frame. */
  positionsB64: string;
  /** How far the reader lowered the triangles onto Z = 0. */
  seatMm?: number;
}

/** A commit replaced the plate mesh. The mesh itself is in `meshes`; edits are not replayed. */
export interface BridgeCommit {
  object: string;
  meshHash: string;
}

export interface BridgeMessage {
  activity?: { id: string; phase: "start" | "end"; tool?: string; object?: string };
  tool?: string;
  /** One MCP server process. A new one starts its sequence again. */
  session?: string;
  seq?: number;
  objectId?: string;
  objectName?: string;
  ok?: boolean;
  /** The settings after the tool. */
  settings?: BridgeSettings;
  /** Every object on the plate after the tool. */
  plate?: BridgePlateRow[];
  /** Meshes this desktop has not been sent, by hash. */
  meshes?: Record<string, BridgeMesh>;
  /** Set only for `model_commit`. Absent for a probe or an apply. */
  commit?: BridgeCommit;
  /**
   * Editable histories, in the project-file format: for a new part, and for every part whose mesh this message changes
   * (a commit, an undo of one), so the window takes MCP's history with MCP's shape.
   */
  modelHistories?: Record<string, { tree: NonNullable<PlateFileObject["modelTree"]>; brepB64?: string }>;
  /**
   * The histories the joins in `modelHistories` take a tool from, at any depth, on the plate or off it: a part cut with
   * another part builds again only from both. One that rides in `modelHistories` itself is not repeated here.
   */
  modelTools?: BridgeTool[];
  /** What the tool did, in a few words ("Fuse Ornament gear"), for the window's undo step. Absent when MCP cannot say. */
  change?: string;
  /**
   * MCP's assemblies after the tool (links, joints, couplings, loops, seated springs), as the project file keeps them.
   * Sent with a plate snapshot when they changed since the last one this window was sent, and with a full resend. An
   * older window ignores the field.
   */
  assemblies?: unknown[];
  /**
   * The animations MCP keeps with the project, by name, as the project file keeps them (`mcpModel.animations`). Sent
   * with any call after which they changed, and with a full resend. An older window ignores the field.
   */
  animations?: Record<string, unknown>;
  /**
   * Parts MCP changed that this snapshot does not carry (a mesh over the message's bound, a part with no shape yet):
   * the window keeps its last version of each and marks its slice stale. At most 20, text only.
   */
  leftOut?: BridgeLeftOut[];
  /** The recipe run this snapshot is a part of: all of a run's snapshots are one undo step in the window. */
  run?: string;
  /** Never sent: the snapshots the window folded into this one while they waited (`foldBridge`). Each gets its receipt. */
  folded?: number[];
}

/**
 * A part a snapshot could not carry whole, and why: `too-large` (over the message's mesh bound), `no-shape`, or, in a
 * reply only and never in a message, `no-history`: its shape arrives and its steps do not, so Model calls it a mesh.
 */
export interface BridgeLeftOut {
  object: string;
  name: string;
  why: "too-large" | "no-shape" | "no-history";
}

/** A part a join takes its tool from, with its history. */
export interface BridgeTool {
  id: string;
  name: string;
  modelTree: SentTree;
}

type SentTree = NonNullable<PlateFileObject["modelTree"]>;
type DecodedTree = SavedTree<{ name: string; bytes: ArrayBuffer }>;

/** Whether a split of `tree` names the parts it cut off: those are parts of their own here, and such a tree is refused. */
export function namesPieces(tree: { nodes: Iterable<{ piece?: string | null; pins?: string | null; pieces?: readonly (string | null)[] | null }> }): boolean {
  for (const node of tree.nodes) if (node.piece || node.pins || node.pieces?.some(Boolean)) return true;
  return false;
}

function decodeTree(tree: SentTree): DecodedTree | null {
  if (namesPieces(tree)) return null;
  if (tree.rootPrimitive) return { ...treeBody(tree), rootPrimitive: tree.rootPrimitive };
  if (tree.rootFeature) return { ...treeBody(tree), rootFeature: tree.rootFeature };
  const root = tree.rootStep;
  const bytes = root?.bytesBase64 ? base64ToBytes(root.bytesBase64) : null;
  if (!root || !bytes || bytes.byteLength !== root.byteLength) return null;
  return { ...treeBody(tree), rootStep: { name: root.name, bytes: bytes.slice().buffer as ArrayBuffer } };
}

/** Decode one history. The histories its joins take a tool from come with `bridgeHistories`. */
export function decodeBridgeHistory(saved: NonNullable<BridgeMessage["modelHistories"]>[string]): { tree: DecodedTree; brep?: ArrayBuffer } | null {
  const decoded = decodeTree(saved.tree);
  if (!decoded) return null;
  if (!saved.brepB64) return { tree: decoded };
  const bytes = base64ToBytes(saved.brepB64);
  return bytes?.length ? { tree: decoded, brep: bytes.slice().buffer as ArrayBuffer } : null;
}

/**
 * The histories the joins of `tree` take a tool from, at any depth, by part. `treeOf` gives a part's history. Null when
 * one of them is not to be had: `tree` could then not be built again.
 */
export function joinedHistories<T extends SavedTreeBody>(tree: SavedTreeBody, treeOf: (id: string) => T | null | undefined): Map<string, T> | null {
  const found = new Map<string, T>();
  for (const queue = [...savedToolObjects(tree)]; queue.length > 0; ) {
    const id = queue.pop()!;
    if (found.has(id)) continue;
    const tool = treeOf(id);
    if (!tool) return null;
    found.set(id, tool);
    queue.push(...savedToolObjects(tool));
  }
  return found;
}

/**
 * The histories of the parts `ids` as a message brings them, each only with every history its joins take a tool from.
 * `tools` holds those of the tools that are not themselves among `ids`; `refused` names the parts that stay meshes, since
 * their history, or that of a tool, is damaged or did not come.
 */
export function bridgeHistories(message: BridgeMessage, ids: Iterable<string>): { trees: Map<string, { tree: DecodedTree; brep?: ArrayBuffer }>; tools: Map<string, { name: string; tree: DecodedTree }>; refused: string[] } {
  const trees = new Map<string, { tree: DecodedTree; brep?: ArrayBuffer }>();
  const refused: string[] = [];
  for (const id of ids) {
    const saved = message.modelHistories?.[id];
    if (!saved) continue;
    const decoded = decodeBridgeHistory(saved);
    if (decoded) trees.set(id, decoded);
    else refused.push(id);
  }
  const sent = new Map((message.modelTools ?? []).map((tool) => [tool.id, tool]));
  const read = new Map<string, DecodedTree | null>();
  const treeOf = (id: string): DecodedTree | null => {
    const here = trees.get(id)?.tree ?? read.get(id);
    if (here !== undefined) return here;
    const raw = message.modelHistories?.[id]?.tree ?? sent.get(id)?.modelTree;
    const decoded = raw ? decodeTree(raw) : null;
    read.set(id, decoded);
    return decoded;
  };
  const named = new Map<string, DecodedTree>();
  for (const [id, { tree }] of [...trees]) {
    const joined = joinedHistories(tree, treeOf);
    if (joined) for (const [tool, toolTree] of joined) named.set(tool, toolTree);
    else {
      trees.delete(id);
      refused.push(id);
    }
  }
  const nameOf = (id: string) => sent.get(id)?.name ?? message.plate?.find((row) => row.object === id)?.name ?? id;
  return { trees, tools: new Map([...named].filter(([id]) => !trees.has(id)).map(([id, tree]) => [id, { name: nameOf(id), tree }])), refused };
}

/** Where this window is in the server's sequence. */
export interface BridgeSeen {
  session: string;
  seq: number;
}

/**
 * One object on the desktop plate, as the mirror sees it. `extra` is whatever
 * the desktop keeps with the object; the mirror carries it over untouched
 * while the mesh stays the same.
 */
export interface MirrorObject<T = unknown> {
  id: string;
  name: string;
  scalePercent: number;
  centered: boolean;
  offset: { x: number; y: number; z: number };
  orient: Mat3;
  meshHash: string;
  /** Set when the mesh came from this mirror message. Otherwise the desktop's own mesh stays. */
  mesh?: { fileName: string; bytes: Uint8Array; source: Float32Array; seatMm?: number };
  /**
   * The server's place for the part in Model's shared space, when the server sent one (`BridgePlateRow.modelPose`).
   * It is no part of what makes two rows the same placement: the plate does not read it.
   */
  model?: { pose: Affine; frame?: ObjectFrame };
  /**
   * "Don't print". On a baseline row, absent when the server sent none. Like `model` it is no part of what makes two rows
   * the same placement: it is merged by itself (`bridgeDontPrint`), so a switch set here survives MCP moving the part.
   */
  dontPrint?: boolean;
  /** What the part is made of, `""` for the filament: carried and merged as `dontPrint` is (`bridgeMaterial`). */
  material?: string | number;
  glow?: number;
  extra: T | null;
}

export interface MirrorResult<T = unknown> {
  plate: MirrorObject<T>[];
  seen: BridgeSeen;
  /** Server objects on this plate after the message. Desktop objects outside it are never removed. */
  owned: Set<string>;
  /** Set when a row needs a mesh this window does not have. The plate is left as it was. */
  missing: string | null;
  applied: boolean;
}

/** Tools whose result is a new plate. `plate_sync` is the server's full resend. */
const PLATE_TOOLS = new Set([
  "plate_sync",
  "mesh_import",
  "solid_new",
  "object_place",
  "object_remove",
  "object_duplicate",
  "object_split_shells",
  "plate_arrange",
  "plate_undo",
  "plate_redo",
  "workplane_print_up",
  "model_commit",
  "project_open",
  "project_create",
  "tandem_pull",
]);

/**
 * Tools whose snapshot a window takes since the live mirror of uncommitted parts and assemblies (feature word
 * `tandem-live`): a Model edit's shape and history, and an assembly edit's poses and assemblies. An older window takes
 * none of them, so the server tells the agent so rather than wait for a receipt that never comes.
 */
export const LIVE_PLATE_TOOLS: ReadonlySet<string> = new Set([
  "model_apply",
  "model_apply_batch",
  "model_build",
  "model_edit",
  "model_undo",
  "model_redo",
  "model_goto",
  "model_drop",
  "model_place",
  "model_params",
  "assembly_link",
  "assembly_merge",
  "recipe_run",
  "ribs_apply",
  "mesh_close_holes",
]);

/** The feature word a window names in `X-Lime-Bridge-Features` when it takes `LIVE_PLATE_TOOLS` snapshots. */
export const BRIDGE_LIVE_FEATURE = "tandem-live";

/** The feature word of a window that reads `modelTools`: to an older one a part joined with another is a mesh. */
export const BRIDGE_TOOLS_FEATURE = "tandem-tools";

export function bridgeHasPlateUpdate(message: BridgeMessage): boolean {
  return message.ok !== false && !!message.tool && (PLATE_TOOLS.has(message.tool) || LIVE_PLATE_TOOLS.has(message.tool)) && !!message.plate;
}

/** Never replace or remove a desktop Model history with a mesh-only bridge snapshot. The first part it would, or null. */
export function bridgeProtectedModel<T>(current: readonly MirrorObject<T>[], message: BridgeMessage, seen: BridgeSeen, owned: ReadonlySet<string>, hasModel: (extra: T | null) => boolean): string | null {
  return bridgeHolds(current, message, seen, new Map(), owned, { protectedModel: (row) => hasModel(row.extra) }).find((hold) => hold.kind === "model-history")?.name ?? null;
}

/**
 * Why the desktop held one part of a snapshot back. Only that part waits; the rest of the snapshot applies.
 * - `model-history`: the window holds an editable Model history for it that MCP's new mesh (or removal) would discard.
 * - `both-changed`: a person changed it here and MCP changed it too since the last shared version.
 * - `removed-here`: a person removed it here and MCP changed it.
 */
export type BridgeHoldKind = "model-history" | "both-changed" | "removed-here";

export interface BridgeHold {
  object: string;
  name: string;
  kind: BridgeHoldKind;
  /** One sentence: what was held and how to clear it. */
  reason: string;
}

/**
 * What to do about a held part, in a sentence a person or an agent can act on. Since live shapes (wave 8) the window
 * applies MCP's version of every part and keeps its own as an undo step, so it holds nothing back; the sentences stay
 * for a peer that still reports holds. None of them asks for a reload.
 */
export function bridgeHoldReason(name: string, kind: BridgeHoldKind): string {
  if (kind === "model-history") return `${name} has a Model history in the window, so MCP's new shape for it was held back; the rest of the plate updated. Undo the change in MCP (plate_undo) to keep the window's, or undo the window's edit to the part to take MCP's.`;
  if (kind === "removed-here") return `${name} was removed in the window and changed by MCP, so MCP's update to it was held back; the rest of the plate updated. Undo the removal in the window to take MCP's version, or object_remove it in MCP.`;
  return `${name} was changed both in the window and by MCP, so MCP's update to it was held back; the rest of the plate updated. Undo it in the window to take MCP's version, or plate_undo in MCP and tandem_pull the window's.`;
}

/** A person's change to `id` since the shared version. Without `touched`, any difference counts, as before Tandem knew. */
function humanChanged<T>(id: string, before: MirrorObject<null>, human: MirrorObject<T> | undefined, touched?: ReadonlySet<string>): boolean {
  return (!touched || touched.has(id)) && !sameBridgeObject(before, human);
}

function incomingRows(message: BridgeMessage): Map<string, MirrorObject<null>> {
  return bridgeServerBaseline(message);
}

/**
 * The parts of this snapshot the desktop must hold back, each with its reason. Everything else applies. A part counts as
 * changed by a person only when `touched` names it (an edit the window recorded as an undo step); a pose the window
 * drifted to by itself is not a person's change, so it never holds anything back and is put right by the snapshot.
 */
export function bridgeHolds<T>(
  current: readonly MirrorObject<T>[],
  message: BridgeMessage,
  seen: BridgeSeen,
  baseline: ReadonlyMap<string, MirrorObject<null>>,
  owned: ReadonlySet<string>,
  options: { protectedModel?: (row: MirrorObject<T>) => boolean; touched?: ReadonlySet<string> } = {},
): BridgeHold[] {
  if (!bridgeIsNew(seen, message) || !bridgeHasPlateUpdate(message) || !message.plate) return [];
  const sameSession = (message.session ?? "") === seen.session;
  const incoming = incomingRows(message);
  const holds: BridgeHold[] = [];
  const hold = (object: string, name: string, kind: BridgeHoldKind) => holds.push({ object, name, kind, reason: bridgeHoldReason(name, kind) });
  for (const row of current) {
    if (!options.protectedModel?.(row)) continue;
    const next = incoming.get(row.id);
    if ((next && next.meshHash !== row.meshHash) || (!next && sameSession && owned.has(row.id))) hold(row.id, row.name, "model-history");
  }
  if (!sameSession) return holds;
  const here = new Map(current.map((row) => [row.id, row]));
  for (const [id, before] of baseline) {
    if (holds.some((row) => row.object === id)) continue;
    const human = here.get(id);
    const remote = incoming.get(id);
    if (!humanChanged(id, before, human, options.touched) || sameBridgeObject(human, remote)) continue;
    if (!human) hold(id, before.name, "removed-here");
    else if (!sameBridgeObject(before, remote)) hold(id, human.name, "both-changed");
  }
  return holds;
}

/**
 * The snapshot as this desktop applies it: a held part keeps the desktop's version (or stays removed), a person's change
 * to a part MCP left alone is carried forward, and every other row is MCP's. `diverged` says a person's change was kept.
 */
export function bridgeMerge<T>(
  current: readonly MirrorObject<T>[],
  message: BridgeMessage,
  seen: BridgeSeen,
  baseline: ReadonlyMap<string, MirrorObject<null>>,
  holds: readonly BridgeHold[],
  touched?: ReadonlySet<string>,
): { message: BridgeMessage; diverged: boolean } {
  if (!bridgeIsNew(seen, message) || !bridgeHasPlateUpdate(message) || !message.plate) return { message, diverged: false };
  const sameSession = (message.session ?? "") === seen.session;
  const here = new Map(current.map((row) => [row.id, row]));
  const incoming = incomingRows(message);
  const held = new Set(holds.map((row) => row.object));
  const asRow = (human: MirrorObject<T>, row?: BridgePlateRow): BridgePlateRow => ({ ...(row ?? {}), object: human.id, name: human.name, scalePercent: human.scalePercent, centered: human.centered, offset: { ...human.offset }, orient: [...human.orient] as Mat3, meshHash: human.meshHash });
  let diverged = false;
  const plate: BridgePlateRow[] = [];
  for (const row of message.plate) {
    const human = here.get(row.object);
    if (held.has(row.object)) {
      if (human) plate.push(asRow(human, row));
      continue;
    }
    const before = baseline.get(row.object);
    if (sameSession && before && human && humanChanged(row.object, before, human, touched) && sameBridgeObject(before, incoming.get(row.object))) {
      plate.push(asRow(human, row));
      diverged = true;
      continue;
    }
    plate.push(row);
  }
  // A held part MCP removed stays on the desktop, as the window has it.
  for (const id of held) {
    const human = here.get(id);
    if (human && !incoming.has(id)) plate.push(asRow(human));
  }
  return { message: { ...message, plate }, diverged };
}

/** The shared version after a snapshot: MCP's rows, except that a held part keeps the version both last agreed on. */
export function bridgeNextBaseline(message: BridgeMessage, previous: ReadonlyMap<string, MirrorObject<null>>, holds: readonly BridgeHold[]): Map<string, MirrorObject<null>> {
  const next = bridgeServerBaseline(message);
  for (const { object } of holds) {
    const before = previous.get(object);
    if (before) next.set(object, before);
    else next.delete(object);
  }
  return next;
}

/**
 * What MCP's version of a part replaced in the window, for the receipt, so the agent can tell the person:
 * - `human-edits`: a person changed the part here (an undo step did) and MCP changed it too;
 * - `removed-here`: a person removed it here and MCP changed it, so it is back;
 * - `model-history`: the window held a Model history for it that MCP's is not built on (not the same steps, nor those
 *   steps and more), such as an older copy of the project. A history MCP's continues is not reported: that is a
 *   fast-forward, and nothing of the window's is lost. Nor is one MCP itself sent, which it now draws anew.
 * The window's version is one Ctrl+Z away in every case.
 */
export type BridgeReplacedKind = "human-edits" | "removed-here" | "model-history";

export interface BridgeReplaced {
  object: string;
  name: string;
  kind: BridgeReplacedKind;
}

/** The parts whose shape this snapshot changes on the desktop: a new mesh, or MCP removed a part it had sent. */
export function bridgeShapeChanges<T>(current: readonly MirrorObject<T>[], message: BridgeMessage, seen: BridgeSeen, owned: ReadonlySet<string>): string[] {
  if (!bridgeIsNew(seen, message) || !bridgeHasPlateUpdate(message) || !message.plate) return [];
  const sameSession = (message.session ?? "") === seen.session;
  const incoming = new Map(message.plate.map((row) => [row.object, row]));
  return current.filter((row) => {
    const next = incoming.get(row.id);
    return next ? (next.meshHash ?? "") !== row.meshHash : sameSession && owned.has(row.id);
  }).map((row) => row.id);
}

/**
 * MCP's snapshot always applies (the owner's Tandem rule: a change made through MCP shows in the window live, every
 * time). What it overwrites in the window becomes one undo step there instead of a hold:
 * - `swaps`: every part whose window version is replaced and must come back with Ctrl+Z: a part with a Model history
 *   here whose shape MCP changed or removed, and a part a person changed here that MCP changed too (or a person removed).
 * - `replaced`: the ones to report, with why (see `BridgeReplacedKind`). `historyBehind(id)` says whether the window's
 *   history for a part is the same as MCP's incoming one or an ancestor of it; null when it cannot tell.
 */
export function bridgeOverrides<T>(
  current: readonly MirrorObject<T>[],
  message: BridgeMessage,
  seen: BridgeSeen,
  baseline: ReadonlyMap<string, MirrorObject<null>>,
  owned: ReadonlySet<string>,
  options: { hasModel?: (row: MirrorObject<T>) => boolean; touched?: ReadonlySet<string>; historyBehind?: (id: string) => boolean | null } = {},
): { swaps: string[]; replaced: BridgeReplaced[] } {
  const found = bridgeHolds(current, message, seen, baseline, owned, { protectedModel: options.hasModel, touched: options.touched });
  const here = new Map(current.map((row) => [row.id, row]));
  const replaced: BridgeReplaced[] = [];
  for (const hold of found) {
    if (hold.kind === "both-changed") replaced.push({ object: hold.object, name: hold.name, kind: "human-edits" });
    else if (hold.kind === "removed-here") replaced.push({ object: hold.object, name: hold.name, kind: "removed-here" });
    else if (options.touched?.has(hold.object) && (!baseline.has(hold.object) || !sameBridgeObject(baseline.get(hold.object), here.get(hold.object)))) replaced.push({ object: hold.object, name: hold.name, kind: "human-edits" });
    else if (message.plate?.some((row) => row.object === hold.object) && options.historyBehind?.(hold.object) !== true) replaced.push({ object: hold.object, name: hold.name, kind: "model-history" });
  }
  return { swaps: found.map((hold) => hold.object), replaced };
}

/** A Model history as the bridge compares it: the root, and the steps from the root to the plate's step. */
export interface BridgeHistoryShape {
  /** Any text that is the same exactly when the root is: a primitive's or a feature's JSON, a STEP's size and hash. */
  root: string;
  nodes: readonly { id: number; parent: number | null; op: unknown }[];
  committed: number;
}

/** The same JSON whatever the key order, so an op read from a file and one built in memory compare equal. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as Record<string, unknown>).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

function historyPath(shape: BridgeHistoryShape): string[] | null {
  const byId = new Map(shape.nodes.map((node) => [node.id, node]));
  const path: string[] = [];
  let at: number | null = shape.committed;
  for (let guard = 0; at !== null; guard += 1) {
    const node = byId.get(at);
    if (!node || guard > byId.size) return null;
    if (node.parent !== null) path.push(stableJson(node.op));
    at = node.parent;
  }
  return path.reverse();
}

/**
 * How the window's history for a part stands to MCP's: `same`, `behind` (MCP's is the window's steps and more: a
 * fast-forward, the common case when the window opened a project MCP saved), `kept` (MCP's plate step is elsewhere,
 * after an undo say, but its tree still holds all the window's steps), or `diverged`. Null when either is unknown.
 */
export function bridgeHistoryRelation(here: BridgeHistoryShape | null, incoming: BridgeHistoryShape | null): "same" | "behind" | "kept" | "diverged" | null {
  if (!here || !incoming) return null;
  if (here.root !== incoming.root) return "diverged";
  const mine = historyPath(here);
  const theirs = historyPath(incoming);
  if (!mine || !theirs) return null;
  if (mine.length <= theirs.length && mine.every((op, at) => op === theirs[at])) return mine.length === theirs.length ? "same" : "behind";
  // MCP went back (an undo, a step on another branch) but its tree still holds every step of the window's: `kept`.
  return holdsPath(incoming, mine) ? "kept" : "diverged";
}

/**
 * Whether replacing the window's history `here` with MCP's `incoming` loses nothing of the person's: MCP's holds it, or
 * it is still the one MCP `sent` for this part, as when a recipe runs again and draws the part anew. Null when unknown.
 */
export function bridgeHistoryKept(here: BridgeHistoryShape | null, incoming: BridgeHistoryShape | null, sent: BridgeHistoryShape | null): boolean | null {
  if (bridgeHistoryRelation(here, sent) === "same") return true;
  const relation = bridgeHistoryRelation(here, incoming);
  return relation === null ? null : relation !== "diverged";
}

/** Whether `path`'s steps lead down from the root of `tree`, on any branch. */
function holdsPath(tree: BridgeHistoryShape, path: readonly string[]): boolean {
  const root = tree.nodes.find((node) => node.parent === null);
  let at: number[] = root ? [root.id] : [];
  for (const op of path) {
    at = tree.nodes.filter((node) => node.parent !== null && at.includes(node.parent) && stableJson(node.op) === op).map((node) => node.id);
    if (at.length === 0) return false;
  }
  return true;
}

/** The root text of a history as a project file (and the bridge) carries it. */
export function bridgeSavedRoot(tree: { rootPrimitive?: unknown; rootFeature?: unknown; rootStep?: { byteLength?: number; hash?: string } | null }): string {
  if (tree.rootPrimitive) return `primitive:${stableJson(tree.rootPrimitive)}`;
  if (tree.rootFeature) return `feature:${stableJson(tree.rootFeature)}`;
  return `step:${tree.rootStep?.byteLength ?? 0}:${tree.rootStep?.hash ?? ""}`;
}

/**
 * The name of the window's undo step for MCP's change: "Assistant: Fuse Ornament gear on Glasses frame". The product
 * names no vendor, since any MCP client can drive it; the step says what was done, from MCP's `change` or the tool.
 */
export function bridgeSwapLabel(message: BridgeMessage, names: readonly string[]): string {
  // A run changes hundreds of parts one after another: its step says so, and not where it began.
  if (message.run) return "Assistant: recipe run";
  const what = (message.change?.trim() || (message.tool ?? "change").replaceAll("_", " ")).slice(0, 80);
  const parts = names.length === 0 ? "" : names.length <= 2 ? names.join(" and ") : `${names[0]} and ${names.length - 1} more parts`;
  return `Assistant: ${what}${parts ? ` on ${parts}` : ""}`;
}

export { bridgeTouched, type BridgeTouchRow } from "./bridge-touch.ts";

/** Mirrored parts whose pose on the desktop is no longer the pose the mirror just wrote: the window moved them by itself. */
export function bridgeDrifted<T>(written: readonly MirrorObject<T>[], now: readonly MirrorObject<T>[], owned: ReadonlySet<string>): string[] {
  const here = new Map(now.map((row) => [row.id, row]));
  return written.filter((row) => owned.has(row.id) && here.has(row.id) && !sameBridgeObject({ ...row, meshHash: "" }, { ...here.get(row.id)!, meshHash: "" })).map((row) => row.id);
}

/** A detached copy of the last plate state actually accepted by this desktop. */
export function bridgeBaseline<T>(plate: readonly MirrorObject<T>[], owned: ReadonlySet<string>): Map<string, MirrorObject<null>> {
  return new Map(plate.filter((row) => owned.has(row.id)).map((row) => [row.id, {
    id: row.id, name: row.name, scalePercent: row.scalePercent, centered: row.centered,
    offset: { ...row.offset }, orient: [...row.orient] as Mat3, meshHash: row.meshHash, extra: null,
  }]));
}

/** Remember what the server sent, even when the desktop keeps its own independent edit. */
export function bridgeServerBaseline(message: BridgeMessage): Map<string, MirrorObject<null>> {
  return new Map((message.plate ?? []).map((row) => {
    const pose = bridgeModelPose(row.modelPose);
    return [row.object, {
      id: row.object, name: row.name, scalePercent: row.scalePercent, centered: row.centered,
      offset: { ...row.offset }, orient: [...row.orient] as Mat3, meshHash: row.meshHash ?? "",
      ...(pose ? { model: { pose, ...(row.frame === "part" ? { frame: "part" as const } : {}) } } : {}),
      ...(typeof row.dontPrint === "boolean" ? { dontPrint: row.dontPrint } : {}),
      ...(isMaterialWord(row.material) ? { material: row.material } : {}),
      ...(isGlow(row.glow) ? { glow: row.glow } : {}),
      extra: null,
    }];
  }));
}

/**
 * The parts whose place in Model's shared space MCP changed with this snapshot (an assembly edit: a link, a joint, a
 * travel, a seated spring's length): their incoming `modelPose` is not the one MCP sent last (`baseline`). The window
 * takes MCP's place for these, as it takes MCP's pose on the plate; a place MCP did not change stays the window's, so a
 * person's own pose there is not overwritten by MCP's unrelated work. A part MCP never sent a place for is not listed.
 */
export function bridgeModelPoseChanges(message: BridgeMessage, baseline: ReadonlyMap<string, MirrorObject<null>>): string[] {
  if (!bridgeHasPlateUpdate(message) || !message.plate) return [];
  const out: string[] = [];
  for (const row of message.plate) {
    const pose = bridgeModelPose(row.modelPose);
    const before = baseline.get(row.object)?.model;
    if (!pose || !before) continue;
    const frame = row.frame === "part" ? "part" : undefined;
    if (before.frame !== frame || pose.m.some((value, at) => value !== before.pose.m[at]) || pose.t.some((value, at) => value !== before.pose.t[at])) out.push(row.object);
  }
  return out;
}

/**
 * "Don't print" for the parts this snapshot changes it on. MCP's word is taken where MCP changed it since it last sent it
 * (`baseline`, or null for a server that has sent nothing yet); a switch only the person set stays theirs, because
 * otherwise the next call of any kind would print a part they had just switched off.
 */
export function bridgeDontPrint<T>(message: BridgeMessage, current: readonly MirrorObject<T>[], baseline: ReadonlyMap<string, MirrorObject<null>> | null): Map<string, boolean> {
  return changedByMcp(message, current, baseline, (row) => (typeof row.dontPrint === "boolean" ? row.dontPrint : undefined), false);
}

/** A part's material for the parts this snapshot changes it on, by the same rule. `""` is the filament. */
export function bridgeMaterial<T>(message: BridgeMessage, current: readonly MirrorObject<T>[], baseline: ReadonlyMap<string, MirrorObject<null>> | null): Map<string, string | number> {
  return changedByMcp(message, current, baseline, (row) => (isMaterialWord(row.material) ? row.material : undefined), "");
}

/** Only explicit changes from MCP replace the strength set in the window. Zero turns it off. */
export function bridgeGlow<T>(message: BridgeMessage, current: readonly MirrorObject<T>[], baseline: ReadonlyMap<string, MirrorObject<null>> | null): Map<string, number> {
  return changedByMcp(message, current, baseline, (row) => isGlow(row.glow) ? row.glow : undefined, 0);
}

function isMaterialWord(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

/** One field of the parts, where MCP changed it since it last sent it. `none` is the value of a part that has none. */
function changedByMcp<T, V>(message: BridgeMessage, current: readonly MirrorObject<T>[], baseline: ReadonlyMap<string, MirrorObject<null>> | null, read: (row: Pick<BridgePlateRow, "dontPrint" | "material" | "glow">) => V | undefined, none: V): Map<string, V> {
  const here = new Map(current.map((row) => [row.id, read(row) ?? none]));
  const out = new Map<string, V>();
  for (const row of message.plate ?? []) {
    const sent = read(row), before = baseline?.get(row.object);
    if (sent === undefined || (here.get(row.object) ?? none) === sent) continue;
    if (here.has(row.object) && before && read(before) === sent) continue;
    out.set(row.object, sent);
  }
  return out;
}

/** The window's switch is not the one MCP last sent. False for a server that sends none. */
export function bridgeDontPrintDiffers(row: MirrorObject<unknown> | undefined, before: MirrorObject<unknown>): boolean {
  return !!row && before.dontPrint !== undefined && (row.dontPrint === true) !== before.dontPrint;
}

/** The window's material is not the one MCP last sent. False for a server that sends none. */
export function bridgeMaterialDiffers(row: MirrorObject<unknown> | undefined, before: MirrorObject<unknown>): boolean {
  return !!row && before.material !== undefined && (row.material ?? "") !== before.material;
}

function sameBridgeObject(a: MirrorObject<unknown> | undefined, b: MirrorObject<unknown> | undefined): boolean {
  if (!a || !b) return a === b;
  return a.name === b.name && a.scalePercent === b.scalePercent && a.centered === b.centered && a.meshHash === b.meshHash
    && a.offset.x === b.offset.x && a.offset.y === b.offset.y && a.offset.z === b.offset.z
    && a.orient.every((value, index) => value === b.orient[index]);
}

/**
 * A small description of a person's edits to previously mirrored parts, without transferring meshes. With `touched`,
 * only the parts a person edited count: a difference the window made by itself is not reported as theirs.
 */
export function bridgeHumanChanges<T>(current: readonly MirrorObject<T>[], baseline: ReadonlyMap<string, MirrorObject<null>>, touched?: ReadonlySet<string>): Array<Record<string, unknown>> {
  const here = new Map(current.map((row) => [row.id, row]));
  const changed: Array<Record<string, unknown>> = [];
  for (const [id, before] of baseline) {
    const row = here.get(id);
    const switched = (!touched || touched.has(id)) && bridgeDontPrintDiffers(row, before);
    const weighed = (!touched || touched.has(id)) && bridgeMaterialDiffers(row, before);
    if (!switched && !weighed && !humanChanged(id, before, row, touched)) continue;
    if (!row) changed.push({ object: id, name: before.name, removed: true });
    else changed.push({ object: id, name: row.name, scalePercent: row.scalePercent, centered: row.centered, offset: { ...row.offset }, orient: [...row.orient], meshChanged: row.meshHash !== before.meshHash, ...(switched ? { dontPrint: row.dontPrint === true } : {}), ...(weighed ? { material: row.material ?? "" } : {}), base: { name: before.name, scalePercent: before.scalePercent, centered: before.centered, offset: { ...before.offset }, orient: [...before.orient], meshHash: before.meshHash, ...(switched ? { dontPrint: before.dontPrint } : {}), ...(weighed ? { material: before.material } : {}) } });
  }
  return changed;
}

/** The first part a snapshot would overwrite after a desktop edit since the last accepted snapshot, or null. */
export function bridgeConflict<T>(current: readonly MirrorObject<T>[], message: BridgeMessage, seen: BridgeSeen, baseline: ReadonlyMap<string, MirrorObject<null>>, touched?: ReadonlySet<string>): string | null {
  return bridgeHolds(current, message, seen, baseline, new Set(), { touched })[0]?.name ?? null;
}

/** Carry a desktop-only change forward when the incoming server row still equals the shared baseline. */
export function bridgePreserveHuman<T>(current: readonly MirrorObject<T>[], message: BridgeMessage, seen: BridgeSeen, baseline: ReadonlyMap<string, MirrorObject<null>>, touched?: ReadonlySet<string>): BridgeMessage {
  return bridgeMerge(current, message, seen, baseline, [], touched).message;
}

/** True when this message is newer than what the window has, or comes from a new server process. */
export function bridgeIsNew(seen: BridgeSeen, message: BridgeMessage): boolean {
  if (typeof message.seq !== "number") return true;
  if ((message.session ?? "") !== seen.session) return true;
  return message.seq > seen.seq;
}

function nextSeen(seen: BridgeSeen, message: BridgeMessage): BridgeSeen {
  if (typeof message.seq !== "number") return seen;
  return { session: message.session ?? "", seq: message.seq };
}

/** The settings a message sets, or null. */
export function bridgeSettings(message: BridgeMessage): BridgeSettings | null {
  if (message.ok === false) return null;
  if (message.tool !== "settings_apply" && message.tool !== "settings_set") return null;
  return message.settings ?? null;
}

/**
 * Apply one mirror to the desktop plate.
 * Rows replace the pose of the object with the same id, and its mesh when the hash moved.
 * A new id is added. An id the server sent before and no longer lists is removed.
 * Objects the server never named stay where they are.
 * An older message, a failed tool, or one that does not change the plate leaves the plate alone.
 */
export function mirrorPlate<T>(
  current: readonly MirrorObject<T>[],
  message: BridgeMessage,
  seen: BridgeSeen,
  owned: ReadonlySet<string> = new Set(),
): MirrorResult<T> {
  const unchanged = (applied: boolean, missing: string | null = null): MirrorResult<T> => ({
    plate: [...current],
    seen: applied ? nextSeen(seen, message) : seen,
    owned: new Set(owned),
    missing,
    applied,
  });
  if (!bridgeIsNew(seen, message)) return unchanged(false);
  // A new server process numbers its objects again: what the old one sent is the desktop's now.
  const stillOwned = (message.session ?? "") === seen.session ? owned : new Set<string>();
  if (!bridgeHasPlateUpdate(message) || !message.plate) {
    return { ...unchanged(true), owned: new Set(stillOwned) };
  }
  const rows = message.plate;
  const byId = new Map(current.map((obj) => [obj.id, obj]));
  const decoded = new Map<string, NonNullable<MirrorObject["mesh"]>>();
  for (const row of rows) {
    const old = byId.get(row.object);
    const hash = row.meshHash ?? "";
    if (old && old.meshHash === hash) continue;
    const sent = decoded.get(hash) ?? decodeMesh(message.meshes?.[hash]);
    if (!sent) return unchanged(false, BRIDGE_RESEND);
    decoded.set(hash, sent);
  }
  const listed = new Set(rows.map((row) => row.object));
  const plate: MirrorObject<T>[] = [];
  for (const obj of current) {
    if (listed.has(obj.id)) continue;
    if (stillOwned.has(obj.id)) continue;
    plate.push(obj);
  }
  // Server objects keep the server's order, after the desktop's own.
  for (const row of rows) {
    const old = byId.get(row.object);
    const hash = row.meshHash ?? "";
    const mesh = old && old.meshHash === hash ? undefined : decoded.get(hash);
    const modelPose = bridgeModelPose(row.modelPose);
    plate.push({
      id: row.object,
      name: row.name,
      scalePercent: row.scalePercent,
      centered: row.centered,
      offset: { ...row.offset },
      orient: [...row.orient] as Mat3,
      meshHash: hash,
      ...(mesh ? { mesh } : {}),
      ...(modelPose ? { model: { pose: modelPose, ...(row.frame === "part" ? { frame: "part" as const } : {}) } } : {}),
      extra: old ? old.extra : null,
    });
  }
  // The window's selection is the person's: a snapshot never selects the part MCP's tool named (docs/plan-tandem.md).
  return { plate, seen: nextSeen(seen, message), owned: listed, missing: null, applied: true };
}

/** A part on the window's plate as laying out reads it: its triangles and its place on the bed. */
export interface BridgeBedPart {
  id: string;
  sourcePos: Float32Array;
  orient: Mat3;
  partScale: number;
  centered: boolean;
  offset: { x: number; y: number; z: number };
}

/** How far past the bed's edge a parked part may reach: float rounding, never a real overhang. */
const OFF_BED_SLACK_MM = 0.05;

/** Where the window put a part new to it, on free plate space: its plate offset (`centered` false). */
export type BridgeParked = { x: number; y: number; z: number };

/**
 * Where the window puts the parts of a snapshot that are new to it (`fresh`: MCP made them on its default spot, rows
 * marked `placedByDefault`) and that MCP dropped on a part MCP does not own (`theirs`: the person's): each in the first
 * clear shelf slot, as the window's own Add places a part (`parkClear`), and only when that slot is on the bed.
 * Only those move, one after the other in plate order, each clear of every other part, those laid out before it
 * included. A new part clear of the person's keeps MCP's place, also when it overlaps another of MCP's (MCP's own layout,
 * as without a window). Only the print layout changes: the place in Model's shared space is not read or written.
 * The offsets by part, for the parts that moved; MCP takes them from the receipt (`parked`).
 */
export function bridgeParkNew(parts: readonly BridgeBedPart[], fresh: ReadonlySet<string>, theirs: ReadonlySet<string>, bedX: number, bedY: number): Map<string, BridgeParked> {
  const laid = parts.map((part) => ({ ...part }));
  const parked = new Map<string, BridgeParked>();
  if (fresh.size === 0 || theirs.size === 0) return parked;
  const asObject = (part: BridgeBedPart) => part as unknown as PlateObject;
  const box = (part: BridgeBedPart) => placeObject(asObject(part), bedX, bedY).bounds;
  for (const [at, part] of laid.entries()) {
    if (!fresh.has(part.id) || theirs.has(part.id)) continue;
    const here = box(part);
    if (!laid.some((other) => other.id !== part.id && theirs.has(other.id) && boxesOverlapXY(here, box(other)))) continue;
    const moved = parkClear(asObject(part), laid.filter((other) => other.id !== part.id).map(asObject), bedX, bedY);
    // No free spot on the bed (a full plate, a part larger than the bed): the part stays at MCP's place, overlapping,
    // and Prepare's overlap note says so. A place off the bed would move MCP's own slice off it too.
    const there = box({ ...part, centered: false, offset: moved.offset });
    if (there.min[0] < -OFF_BED_SLACK_MM || there.min[1] < -OFF_BED_SLACK_MM || there.max[0] > bedX + OFF_BED_SLACK_MM || there.max[1] > bedY + OFF_BED_SLACK_MM) continue;
    laid[at] = { ...part, centered: false, offset: { ...moved.offset } };
    parked.set(part.id, { ...moved.offset });
  }
  return parked;
}

/**
 * `message` with the plate places in `places` written over its rows (`centered` false and that offset): the window's
 * own places for MCP's new parts, so the mirror compares and keeps them as if MCP had sent them, which it does once
 * it has taken them from the receipt. Rows not named are as they were.
 */
export function bridgeWithPlaces(message: BridgeMessage, places: ReadonlyMap<string, BridgeParked>): BridgeMessage {
  if (places.size === 0 || !message.plate) return message;
  return { ...message, plate: message.plate.map((row) => {
    const offset = places.get(row.object);
    return offset ? { ...row, centered: false, offset: { ...offset } } : row;
  }) };
}

/** A row's place on the plate as one string, to tell whether MCP still sends the place the window parked a part from. */
export function bridgePlateKey(row: { centered: boolean; offset: { x: number; y: number; z: number }; orient: readonly number[]; scalePercent: number }): string {
  return JSON.stringify([row.centered, row.offset.x, row.offset.y, row.offset.z, ...row.orient, row.scalePercent]);
}

function decodeMesh(mesh: BridgeMesh | undefined): MirrorObject["mesh"] | null {
  if (!mesh) return null;
  const bytes = base64ToBytes(mesh.bytesB64);
  const raw = base64ToBytes(mesh.positionsB64);
  if (!bytes || bytes.byteLength === 0 || !raw || raw.byteLength < 36 || raw.byteLength % 36 !== 0) return null;
  // A copy so the floats start on a 4-byte boundary.
  const aligned = new Uint8Array(raw.byteLength);
  aligned.set(raw);
  return {
    fileName: mesh.fileName,
    bytes,
    source: new Float32Array(aligned.buffer),
    ...(typeof mesh.seatMm === "number" && Number.isFinite(mesh.seatMm) ? { seatMm: mesh.seatMm } : {}),
  };
}

/**
 * Two waiting snapshots of one server as one, or null when they must stay two. Each snapshot lists the whole plate, so the
 * newer one says how everything stands; from the older one it needs only what was sent once and is still wanted: meshes,
 * histories, the assemblies, and which parts MCP dropped on its default spot. A big recipe sends hundreds of snapshots
 * faster than a window can show them (found 2026-12-25 with 260 parts: the window worked through 1,148 of them one by
 * one and answered nothing for minutes). A snapshot with settings stays by itself: settings are changes, not a state.
 */
export function foldBridge(older: BridgeMessage, newer: BridgeMessage): BridgeMessage | null {
  if (older.activity || newer.activity || bridgeSettings(older) || bridgeSettings(newer)) return null;
  if (typeof older.seq !== "number" || typeof newer.seq !== "number") return null;
  if ((older.session ?? "") !== (newer.session ?? "") || newer.seq <= older.seq) return null;
  // A read, or a call that failed, changes nothing here but the animations it may carry.
  if (!bridgeHasPlateUpdate(newer)) return newer.animations ? { ...older, animations: newer.animations } : older;
  const animations = newer.animations ?? older.animations;
  if (!bridgeHasPlateUpdate(older)) return animations === newer.animations ? newer : { ...newer, animations };
  // A run is one undo step from its first snapshot on, so its first must not swallow the end of what came before.
  if ((older.run ?? "") !== (newer.run ?? "")) return null;
  const before = new Map(older.plate!.map((row) => [row.object, row]));
  const meshes: Record<string, BridgeMesh> = {};
  const histories: NonNullable<BridgeMessage["modelHistories"]> = {};
  const plate = newer.plate!.map((row) => {
    const was = before.get(row.object), hash = row.meshHash ?? "";
    const mesh = newer.meshes?.[hash] ?? older.meshes?.[hash];
    if (mesh) meshes[hash] = mesh;
    // A history belongs to the shape it came with: an older one is not kept for a newer shape.
    const history = newer.modelHistories?.[row.object] ?? (was && (was.meshHash ?? "") === hash ? older.modelHistories?.[row.object] : undefined);
    if (history) histories[row.object] = history;
    return was?.placedByDefault && !row.placedByDefault && bridgePlateKey(was) === bridgePlateKey(row) ? { ...row, placedByDefault: true } : row;
  });
  // The tools those histories join with, in the newer message's version of each where it has one.
  const toolTrees = new Map([...(older.modelTools ?? []), ...(newer.modelTools ?? [])].map((tool) => [tool.id, tool]));
  const tools = new Map<string, BridgeTool>();
  for (const queue = Object.values(histories).flatMap(({ tree }) => [...savedToolObjects(tree)]); queue.length > 0; ) {
    const id = queue.pop()!;
    if (tools.has(id) || histories[id]) continue;
    const tree = newer.modelHistories?.[id]?.tree ?? newer.modelTools?.find((tool) => tool.id === id)?.modelTree ?? older.modelHistories?.[id]?.tree ?? toolTrees.get(id)?.modelTree;
    if (!tree) continue;
    tools.set(id, { id, name: toolTrees.get(id)?.name ?? before.get(id)?.name ?? id, modelTree: tree });
    queue.push(...savedToolObjects(tree));
  }
  const standing = new Map(newer.plate!.map((row) => [row.object, row.meshHash ?? ""]));
  const leftOut = [
    // Named once by the server: still left out while the part has the shape it had then.
    ...(older.leftOut ?? []).filter((row) => standing.get(row.object) === (before.get(row.object)?.meshHash ?? "") && !newer.leftOut?.some((item) => item.object === row.object)),
    ...(newer.leftOut ?? []),
  ];
  const { meshes: _meshes, modelHistories: _histories, modelTools: _tools, leftOut: _left, assemblies: _assemblies, ...rest } = newer;
  const assemblies = newer.assemblies ?? older.assemblies;
  return {
    ...rest,
    plate,
    ...(Object.keys(meshes).length ? { meshes } : {}),
    ...(Object.keys(histories).length ? { modelHistories: histories } : {}),
    ...(tools.size ? { modelTools: [...tools.values()] } : {}),
    ...(assemblies ? { assemblies } : {}),
    ...(animations ? { animations } : {}),
    ...(leftOut.length ? { leftOut } : {}),
    folded: [...(older.folded ?? []), older.seq, ...(newer.folded ?? [])],
  };
}

/** Keep a mirror until the window can take it, folded into the one that waits already. Nothing is dropped for being old. */
export function parkBridge(queue: BridgeMessage[], message: BridgeMessage): BridgeMessage[] {
  const last = queue.at(-1), one = last && foldBridge(last, message);
  return one ? [...queue.slice(0, -1), one] : [...queue, message];
}

/**
 * How long the window rests after a snapshot that took `ms` to show: longer than that, so whatever MCP does, more than
 * half of the window's time is the person's.
 */
export function bridgeRest(ms: number): number {
  return ms < 16 ? 0 : Math.min(5000, Math.max(100, ms * 1.5));
}

/** New arrays, never `queue` itself: the caller empties its queue in place and must not empty `ready` with it. */
export function releaseBridge(queue: readonly BridgeMessage[], poseHud: string): { ready: BridgeMessage[]; waiting: BridgeMessage[] } {
  if (poseHud) return { ready: [], waiting: [...queue] };
  return { ready: [...queue], waiting: [] };
}

export interface BridgeFitChange {
  a: string;
  b: string;
  /** The fit in the window now, and the one MCP last sent: null for none. */
  kind: FitKind | null;
  was: FitKind | null;
}

/** The fits a person set, changed or took off since MCP's list `base`, between parts that share an assembly in both. */
export function bridgeFitChanges(here: readonly Assembly[], base: ReadonlyMap<string, string>): BridgeFitChange[] {
  const out: BridgeFitChange[] = [];
  for (const text of base.values()) {
    const sent = JSON.parse(text) as Assembly, parts = new Set(sent.members.map((member) => member.object));
    for (const row of here) {
      const both = new Set(row.members.map((member) => member.object).filter((id) => parts.has(id)));
      for (const fit of row.fits ?? []) {
        const was = fitOf(sent, fit.a, fit.b)?.kind ?? null;
        if (both.has(fit.a) && both.has(fit.b) && was !== fit.kind) out.push({ a: fit.a, b: fit.b, kind: fit.kind, was });
      }
      for (const fit of sent.fits ?? []) if (both.has(fit.a) && both.has(fit.b) && !fitOf(row, fit.a, fit.b)) out.push({ a: fit.a, b: fit.b, kind: null, was: fit.kind });
    }
  }
  return out;
}

/**
 * The window's assemblies after MCP's (2026-12-02 review of the live mirror: MCP's first snapshot wiped the person's
 * own). Both lists are read as a project file's are (`readAssemblies`) before they come here. `base` is MCP's list as the
 * window last took it, by id (empty before any); `owned` the parts MCP sent. The rule, per docs/plan-tandem.md D3 and
 * wave 8 (MCP's change applies live, the window's version is one Ctrl+Z away and reported, never silently lost):
 * - Only the assemblies MCP changed since `base` (new, changed, or removed) touch the window. A list MCP sends again
 *   unchanged, or an empty list from a server that never sent one, changes nothing.
 * - A window assembly with no part MCP sent is the person's: always kept (given a fresh id if MCP's uses its id).
 * - A window assembly that shares a part with an assembly MCP changed, or has the id of one, is replaced by MCP's (or
 *   dropped when MCP removed it). When it was not exactly MCP's last version (the person linked their part to MCP's, or
 *   edited it), it is reported in `replaced` (`human-edits`), and the caller keeps the window's list as the undo step.
 * - Any other window assembly holding MCP's parts stays as the window has it (a person's edit MCP did not touch).
 * - The pairs a person marked as meant to be tight, or took back, stay so in MCP's version too (`bridgeFitChanges`), where
 *   MCP has not said something else about the pair since. An assembly that differed in those only is not reported.
 * MCP's assemblies come first, so a part claimed by two is MCP's (`readAssemblies` keeps the first).
 */
export function bridgeMergeAssemblies(here: readonly Assembly[], incoming: readonly Assembly[], base: ReadonlyMap<string, string>, owned: ReadonlySet<string>): { assemblies: Assembly[]; changed: boolean; replaced: BridgeReplaced[] } {
  const json = (row: Assembly) => JSON.stringify(row);
  const theirs = new Map(incoming.map((row) => [row.id, row]));
  const changedIds = new Set<string>();
  for (const row of incoming) if (base.get(row.id) !== json(row)) changedIds.add(row.id);
  for (const id of base.keys()) if (!theirs.has(id)) changedIds.add(id);
  if (changedIds.size === 0) return { assemblies: [...here], changed: false, replaced: [] };
  const membersOf = (row: Assembly | undefined) => (row?.members ?? []).map((member) => member.object);
  const touchedParts = new Set<string>();
  for (const id of changedIds) {
    for (const part of membersOf(theirs.get(id))) touchedParts.add(part);
    const was = base.get(id);
    if (was) for (const part of membersOf(JSON.parse(was) as Assembly)) touchedParts.add(part);
  }
  const replaced: BridgeReplaced[] = [];
  const kept: Assembly[] = [];
  for (const row of here) {
    const mine = !row.members.some((member) => owned.has(member.object));
    if (mine) {
      kept.push(row);
      continue;
    }
    const affected = changedIds.has(row.id) || row.members.some((member) => touchedParts.has(member.object));
    if (!affected) {
      kept.push(row);
      continue;
    }
    const sent = base.get(row.id);
    if (sent === undefined || json(withFits(JSON.parse(sent) as Assembly, undefined)) !== json(withFits(row, undefined))) replaced.push({ object: row.id, name: `${row.name} (assembly)`, kind: "human-edits" });
  }
  // A kept window assembly wins over MCP's unchanged one of the same id (the person's edit MCP did not touch).
  const keptIds = new Set(kept.filter((row) => row.members.some((member) => owned.has(member.object))).map((row) => row.id));
  const fromMcp = incoming.filter((row) => !keptIds.has(row.id) || changedIds.has(row.id));
  const taken = new Set(fromMcp.map((row) => row.id));
  const said = bridgeFitChanges(here, base);
  const out = fromMcp.map((row) => said.reduce((all, fit) => {
    const both = [fit.a, fit.b].every((id) => all.members.some((member) => member.object === id));
    return both && (fitOf(all, fit.a, fit.b)?.kind ?? null) === fit.was ? withFit(all, fit.a, fit.b, fit.kind) : all;
  }, row));
  for (const row of kept) {
    if (keptIds.has(row.id) && taken.has(row.id)) continue;
    let id = row.id;
    for (let n = 1; taken.has(id); n += 1) id = `asm_${n}`;
    taken.add(id);
    out.push(id === row.id ? row : { ...row, id });
  }
  return { assemblies: out, changed: JSON.stringify(out) !== JSON.stringify(here), replaced };
}
