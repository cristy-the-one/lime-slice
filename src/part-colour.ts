/**
 * A part's display colour (docs/plan-kicad-parts.md, section 3): one stored colour a part (`PlateObject.color`), the one
 * palette every view and every export falls back on, and the order that decides which colour a part is drawn or
 * written in (D3). Shared by the window and the MCP server. No DOM, no Node.
 */
import { nameMatcher } from "./anim-members.ts";

/**
 * Parts with no colour of their own take these, by their place in the assembly or the view. Ten muted hues that stay
 * apart under the shading and through a GIF's 3/3/2 palette; an eleventh part takes the first again. Renders, animation
 * frames, Pose's frames and every export read this one list, so an uncoloured part looks the same in a picture and in
 * the file.
 */
export const PART_PALETTE: readonly string[] = [
  "#4e79a7", "#f28e2b", "#59a14f", "#e15759", "#76b7b2",
  "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac",
];

/** The palette colour of the part at `index` (0-based). */
export function paletteColour(index: number): string {
  const n = PART_PALETTE.length;
  return PART_PALETTE[((Math.trunc(index) % n) + n) % n]!;
}

/** The refusal for anything that is not `#rrggbb`. */
export const COLOUR_REFUSAL = 'colour is a hex colour like "#1c1c1e".';

/** Strength of the light a part emits in raytraced views. Zero turns it off. */
export const MAX_GLOW = 10_000;
export const GLOW_REFUSAL = `glow must be a number from 0 to ${MAX_GLOW}. Use 0 to turn it off.`;

export function isGlow(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= MAX_GLOW;
}

/** A stored colour: `#rrggbb`, lower case. */
export function isPartColour(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/.test(value);
}

/** `#RRGGBB` (any case) as the stored form, or null when it is not a hex colour. */
export function readPartColour(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null;
}

/** `#rrggbb` as 0–255 channels. */
export function colourRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** 0–255 channels as `#rrggbb`. */
export function rgbColour(rgb: readonly [number, number, number]): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * How a part of glass (`PlateObject.glass`) is drawn: each of its faces at `opacity` over what is behind it, in its own
 * colour taken `mix` of the way to `tint`, a cool one. Pose, the renders, animation frames, build pictures and the glb
 * share these numbers.
 */
export const GLASS = { opacity: 0.28, tint: "#a8d8ff", mix: 0.3 } as const;

/** A colour as glass shows it, 0–255 channels: mixed in linear light, as three.js mixes it for Pose. */
export function glassRgb(rgb: readonly [number, number, number]): [number, number, number] {
  const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  const shown = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  const tint = colourRgb(GLASS.tint);
  return [0, 1, 2].map((k) => shown(linear(rgb[k]!) * (1 - GLASS.mix) + linear(tint[k]!) * GLASS.mix)) as [number, number, number];
}

/** The colour `share` of the way from `a` to `b`, each `#rrggbb`: channel by channel, so half way from black to white is #808080. */
export function mixColours(a: string, b: string, share: number): string {
  const from = colourRgb(a), to = colourRgb(b);
  return rgbColour([0, 1, 2].map((k) => from[k]! + (to[k]! - from[k]!) * share) as [number, number, number]);
}

/** Where a drawn or written colour came from (D3): a call's own colours, a kept animation's, the part's, the palette. */
export type ColourFrom = "call" | "animation" | "part" | "palette";

/**
 * The colour a part is drawn or written in, strongest first (D3): a call's own `partColours` or `colours`, a kept
 * animation's colour at the frame shown or exported, the part's own colour, then the palette by `index`.
 */
export function partColourOf(sources: { call?: string | null; animation?: string | null; part?: string | null; index: number }): { colour: string; from: ColourFrom } {
  const call = readPartColour(sources.call);
  if (call) return { colour: call, from: "call" };
  const animation = readPartColour(sources.animation);
  if (animation) return { colour: animation, from: "animation" };
  const part = readPartColour(sources.part);
  if (part) return { colour: part, from: "part" };
  return { colour: paletteColour(sources.index), from: "palette" };
}

/**
 * Every part's colour in the window's lists and views: its own, else the palette by its place in its assembly, as the
 * renders and exports take it, or on the plate when it is in none. One part alone has nothing to be told apart from, so
 * it only has a colour of its own.
 */
export function plateColours(objects: readonly { id: string; color?: string }[], assemblies: readonly { members: readonly { object: string }[] }[]): Map<string, string> {
  const place = new Map(assemblies.flatMap((assembly) => assembly.members.map((member, index) => [member.object, index] as const)));
  const shown = objects.length > 1 ? objects : objects.filter((obj) => obj.color);
  return new Map(shown.map((obj, index) => [obj.id, partColourOf({ part: obj.color, index: place.get(obj.id) ?? index }).colour]));
}

/** A `partColours` key that names parts by a pattern (`"Lead *"`) rather than one part. */
export function isPartPattern(key: string): boolean {
  return key.includes("*");
}

/**
 * The parts a `partColours` pattern names, matched on the part's name as `rig.group("Lead *")` matches members
 * (`nameMatcher`, src/anim-members.ts): `*` is any run of characters, the whole name must match.
 */
export function partsMatching<T extends { name: string }>(rows: readonly T[], pattern: string): T[] {
  const match = nameMatcher(pattern);
  return rows.filter((row) => match(row.name));
}

/** A `partColours` object's entries with its patterns first, so a part named on its own wins over a pattern. */
export function patternsFirst(colours: Record<string, unknown>): [string, unknown][] {
  const entries = Object.entries(colours);
  return [...entries.filter(([name]) => isPartPattern(name)), ...entries.filter(([name]) => !isPartPattern(name))];
}

/** The warning for a pattern that names no part: it is not a refusal, the call goes on. */
export function patternMissWarning(field: string, pattern: string): string {
  return `${field}."${pattern}" matches no part, so it was not drawn.`;
}

/**
 * The parts on the palette in an assembly export, named in one warning (section 3, "The reply"): "3 parts have no colour
 * and were written in palette colours: Lead 1, Lead 2, Lead 3."
 */
export function paletteWarning(names: readonly string[]): string | null {
  if (!names.length) return null;
  const head = names.length === 1 ? "1 part has no colour and was" : `${names.length} parts have no colour and were`;
  return `${head} written in palette colours: ${names.join(", ")}. model_place {object, colour} gives a part its own.`;
}
