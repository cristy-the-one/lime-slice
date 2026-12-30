/**
 * Height ranges and modifier volumes: infill, walls, and a speed cap inside
 * a Z span or a box, cylinder, or sphere on the bed. The slice request
 * carries them as `heightRanges` and `modifierVolumes`
 * (`crates/lime-slice-core/src/slice/wire.rs`), and leaves both out when
 * empty, so a slice without them keeps its bytes and its recipe key.
 * Layer height is not an override: the request has one `layerHeight`.
 */
import { isNumber, roundTo } from "./values.ts";


export const OVERRIDE_VERSION = 1;

/** The engine refuses a wall count outside this span. */
export const MIN_WALLS = 1;
export const MAX_WALLS = 12;

export type VolumeKind = "box" | "cylinder" | "sphere";
export type AxisName = "x" | "y" | "z";

/** Absent keys mean the strategy. Fractions and counts, not layer height. */
export interface SettingOverride {
  /** Sparse infill, 0 to 1. */
  infill?: number;
  /** Perimeter count, 1 to 12. */
  walls?: number;
  /** A cap on every feature speed, millimetres per second. */
  speed?: number;
}

export interface HeightRange {
  id: string;
  zFrom: number;
  zTo: number;
  override: SettingOverride;
}

export interface ModifierVolume {
  id: string;
  kind: VolumeKind;
  /** Center in print millimetres. */
  x: number;
  y: number;
  z: number;
  /** Full size along each print axis, millimetres. */
  sx: number;
  sy: number;
  sz: number;
  override: SettingOverride;
}

export interface OverrideDocument {
  version: 1;
  ranges: HeightRange[];
  volumes: ModifierVolume[];
}

const MIN_SIZE = 0.2;

export function emptyOverrides(): OverrideDocument {
  return { version: 1, ranges: [], volumes: [] };
}

export function hasOverrides(doc: OverrideDocument): boolean {
  return doc.ranges.length > 0 || doc.volumes.length > 0;
}

/** Omit from a `.lime` file when the user has not added anything. */
export function projectOverrides(doc: OverrideDocument): OverrideDocument | undefined {
  return hasOverrides(doc) ? doc : undefined;
}

export interface HeightRangeWire extends SettingOverride {
  /** Print Z, low then high. */
  z: [number, number];
}

export interface ModifierVolumeWire extends SettingOverride {
  kind: VolumeKind;
  /** Bed millimetres. */
  center: [number, number, number];
  size: [number, number, number];
}

/** The request fields for `doc`. Each list is left out when it is empty. */
export function sliceOverrideFields(doc: OverrideDocument): {
  heightRanges?: HeightRangeWire[];
  modifierVolumes?: ModifierVolumeWire[];
} {
  const fields: { heightRanges?: HeightRangeWire[]; modifierVolumes?: ModifierVolumeWire[] } = {};
  if (doc.ranges.length > 0) {
    fields.heightRanges = doc.ranges.map((range) => {
      const ordered = orderRange(range);
      return { z: [ordered.zFrom, ordered.zTo], ...range.override };
    });
  }
  if (doc.volumes.length > 0) {
    fields.modifierVolumes = doc.volumes.map((volume) => ({
      kind: volume.kind,
      center: [volume.x, volume.y, volume.z],
      size: [volume.sx, volume.sy, volume.sz],
      ...volume.override,
    }));
  }
  return fields;
}

let seq = 0;

export function freshOverrideId(prefix: "range" | "volume"): string {
  seq += 1;
  return `${prefix}-${seq}`;
}

export function addRange(doc: OverrideDocument, range: HeightRange): OverrideDocument {
  return { ...doc, ranges: [...doc.ranges, range] };
}

export function addVolume(doc: OverrideDocument, volume: ModifierVolume): OverrideDocument {
  return { ...doc, volumes: [...doc.volumes, volume] };
}

export function defaultRange(id = freshOverrideId("range")): HeightRange {
  return { id, zFrom: 0, zTo: 4, override: { infill: 0.4, walls: 4, speed: 40 } };
}

export function defaultVolume(kind: VolumeKind, bedX: number, bedY: number, id = freshOverrideId("volume")): ModifierVolume {
  const size = kind === "sphere" ? 24 : kind === "cylinder" ? 24 : 30;
  const sz = kind === "box" ? 20 : size;
  return {
    id,
    kind,
    x: Math.round(bedX / 2),
    y: Math.round(bedY / 2),
    z: sz / 2,
    sx: size,
    sy: size,
    sz,
    override: { infill: 0.6, walls: 3 },
  };
}

export function removeRange(doc: OverrideDocument, id: string): OverrideDocument {
  return { ...doc, ranges: doc.ranges.filter((range) => range.id !== id) };
}

export function removeVolume(doc: OverrideDocument, id: string): OverrideDocument {
  return { ...doc, volumes: doc.volumes.filter((volume) => volume.id !== id) };
}

export function replaceRange(doc: OverrideDocument, range: HeightRange): OverrideDocument {
  return { ...doc, ranges: doc.ranges.map((item) => item.id === range.id ? range : item) };
}

export function replaceVolume(doc: OverrideDocument, volume: ModifierVolume): OverrideDocument {
  return { ...doc, volumes: doc.volumes.map((item) => item.id === volume.id ? volume : item) };
}

export function moveVolume(volume: ModifierVolume, axis: AxisName, deltaMm: number): ModifierVolume {
  const next = { ...volume };
  if (axis === "x") next.x = roundTo(volume.x + deltaMm, 3);
  else if (axis === "y") next.y = roundTo(volume.y + deltaMm, 3);
  else next.z = roundTo(volume.z + deltaMm, 3);
  return next;
}

export type VolumeSizeField = "sx" | "sy" | "sz";

/**
 * The name of one size, and whether the field shows a radius.
 * A box's three sizes are full extents. A cylinder's X and Y are radii (half the stored size) and Z is the height.
 * A sphere's three sizes are radii. The stored `size` array stays the full extent either way.
 */
export function volumeSizeAxis(kind: VolumeKind, field: VolumeSizeField): { label: string; radius: boolean } {
  if (kind === "box") {
    if (field === "sx") return { label: "Width X", radius: false };
    if (field === "sy") return { label: "Depth Y", radius: false };
    return { label: "Height Z", radius: false };
  }
  if (kind === "cylinder") {
    if (field === "sz") return { label: "Height Z", radius: false };
    return { label: field === "sx" ? "Radius X" : "Radius Y", radius: true };
  }
  if (field === "sx") return { label: "Radius X", radius: true };
  if (field === "sy") return { label: "Radius Y", radius: true };
  return { label: "Radius Z", radius: true };
}

/** The number the field shows. A radius field shows half the stored extent. */
export function volumeSizeShown(kind: VolumeKind, field: VolumeSizeField, stored: number): number {
  return roundTo(volumeSizeAxis(kind, field).radius ? stored / 2 : stored, 3);
}

/** The extent to store. A typed radius is doubled, and the engine floor stays 0.2 mm of full size. */
export function volumeSizeStored(kind: VolumeKind, field: VolumeSizeField, typed: number): number {
  const full = volumeSizeAxis(kind, field).radius ? typed * 2 : typed;
  return roundTo(Math.max(MIN_SIZE, full), 3);
}

/** `deltaMm` is the change in full size. The center stays put. */
export function scaleVolume(volume: ModifierVolume, axis: AxisName, deltaMm: number): ModifierVolume {
  const next = { ...volume };
  if (axis === "x") next.sx = roundTo(Math.max(MIN_SIZE, volume.sx + deltaMm), 3);
  else if (axis === "y") next.sy = roundTo(Math.max(MIN_SIZE, volume.sy + deltaMm), 3);
  else next.sz = roundTo(Math.max(MIN_SIZE, volume.sz + deltaMm), 3);
  return next;
}

export function orderRange(range: HeightRange): HeightRange {
  if (range.zFrom <= range.zTo) return range;
  return { ...range, zFrom: range.zTo, zTo: range.zFrom };
}

/** Fraction down the slider. High Z is the top. */
export function bandFractions(zFrom: number, zTo: number, z0: number, z1: number): { top: number; height: number } {
  const low = Math.min(zFrom, zTo);
  const high = Math.max(zFrom, zTo);
  const span = Math.max(1e-6, z1 - z0);
  const top = 1 - clamp01((high - z0) / span);
  const bot = 1 - clamp01((low - z0) / span);
  return { top, height: Math.max(0.02, bot - top) };
}

export function parseOverrides(value: unknown): { ok: true; doc: OverrideDocument } | { ok: false; message: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, message: "This project file is incomplete." };
  }
  const row = value as Record<string, unknown>;
  if (row.version !== OVERRIDE_VERSION) {
    if (typeof row.version === "number" && row.version > OVERRIDE_VERSION) {
      return { ok: false, message: `This project's overrides are version ${row.version}. This app opens overrides version ${OVERRIDE_VERSION}.` };
    }
    return { ok: false, message: "This project file is incomplete." };
  }
  if (!Array.isArray(row.ranges) || !Array.isArray(row.volumes)) {
    return { ok: false, message: "This project file is incomplete." };
  }
  const ranges: HeightRange[] = [];
  const seen = new Set<string>();
  for (const item of row.ranges) {
    const range = readRange(item);
    if (typeof range === "string") return { ok: false, message: range };
    if (seen.has(range.id)) return { ok: false, message: "This project file is incomplete." };
    seen.add(range.id);
    ranges.push(range);
  }
  const volumes: ModifierVolume[] = [];
  for (const item of row.volumes) {
    const volume = readVolume(item);
    if (typeof volume === "string") return { ok: false, message: volume };
    if (seen.has(volume.id)) return { ok: false, message: "This project file is incomplete." };
    seen.add(volume.id);
    volumes.push(volume);
  }
  return { ok: true, doc: { version: 1, ranges, volumes } };
}

function readRange(value: unknown): HeightRange | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id) return "This project file is incomplete.";
  if (!isNumber(row.zFrom) || !isNumber(row.zTo)) return "This project file is incomplete.";
  const override = readOverride(row.override);
  if (typeof override === "string") return override;
  return { id: row.id, zFrom: row.zFrom, zTo: row.zTo, override };
}

function readVolume(value: unknown): ModifierVolume | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id) return "This project file is incomplete.";
  if (row.kind !== "box" && row.kind !== "cylinder" && row.kind !== "sphere") return "This project file is incomplete.";
  if (!isNumber(row.x) || !isNumber(row.y) || !isNumber(row.z)) return "This project file is incomplete.";
  if (!isNumber(row.sx) || !isNumber(row.sy) || !isNumber(row.sz) || row.sx < MIN_SIZE || row.sy < MIN_SIZE || row.sz < MIN_SIZE) {
    return "This project file is incomplete.";
  }
  const override = readOverride(row.override);
  if (typeof override === "string") return override;
  return { id: row.id, kind: row.kind, x: row.x, y: row.y, z: row.z, sx: row.sx, sy: row.sy, sz: row.sz, override };
}

function readOverride(value: unknown): SettingOverride | string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "This project file is incomplete.";
  const row = value as Record<string, unknown>;
  if ("layerHeight" in row) return "Layer height is not an override. The slice has one layer height.";
  const override: SettingOverride = {};
  if (row.infill !== undefined) {
    if (!isNumber(row.infill) || row.infill < 0 || row.infill > 1) return "This project file is incomplete.";
    override.infill = row.infill;
  }
  if (row.walls !== undefined) {
    if (!isNumber(row.walls) || row.walls < 0 || row.walls > 20 || !Number.isInteger(row.walls)) return "This project file is incomplete.";
    // Files saved before the engine read walls allowed 0 to 20.
    override.walls = clampWalls(row.walls);
  }
  if (row.speed !== undefined) {
    if (!isNumber(row.speed) || row.speed <= 0 || row.speed > 1000) return "This project file is incomplete.";
    override.speed = row.speed;
  }
  return override;
}

export function clampWalls(value: number): number {
  return Math.min(MAX_WALLS, Math.max(MIN_WALLS, Math.round(value)));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
