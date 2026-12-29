/**
 * The one table of settings controls. The left panel renders its groups from it, the search
 * reads its labels and keywords, the tier filter reads its tiers, the modified dots read its
 * preset keys, and `onSettings` stores a value through its `set`.
 *
 * `get` and `set` take the app state; nothing here touches the document, so the table is
 * checked in a plain Node test. Controls that are not a field (object list, strategy rows,
 * machine section, tool buttons) are `custom` slots the panel fills from its own renderers.
 */
import type { state } from "../app/state.ts";
import { printedObjects } from "../plate.ts";
import type { PresetSettings } from "../presets.ts";
import type { SettingsLevel } from "../project.ts";
import type { ControlId, Rules } from "../settings-rules.ts";
import { seamOptions } from "../seam.ts";
import { ironingFlowPercent, ironingSpacingMax, readIroningFlowPercent, readIroningSpacing, readIroningSpeed } from "../ironing.ts";
import { readFuzzyPointDistance, readFuzzyThickness } from "../fuzzy-skin.ts";
import { saveAutoSlice, saveSliceAtOnce } from "../auto-slice-pref.ts";
import { SUPPORT_MODES, supportModeOf, supportModeState, type SupportMode } from "../support-source.ts";
import { interfaceLayersSent, SUPPORT_INTERFACE_LAYERS_MAX } from "../support-interface.ts";
import { BELT_ANCHOR_LIMITS, SUPPORT_BRIDGE_LIMITS } from "../support-avoidance.ts";
import { BRIDGE_LIMITS, type BridgeKey } from "../bridge-tune.ts";
import { fanLayersValue, fanPercentValue, MAX_FAN_OFF_LAYERS } from "../fan.ts";

export type Settings = typeof state;
export type Tier = SettingsLevel;
export type GroupId = "strategy" | "objects" | "quality" | "walls" | "infill" | "speed" | "temperature" | "cooling" | "supports" | "printer" | "calibrate" | "gear";

/** What a control's options or limits may depend on. */
export interface SchemaContext {
  belt: boolean;
  lineWidth: number;
}

export type Options = [string, string][];

export type ControlKind =
  | { type: "number"; min: number; max: number | ((ctx: SchemaContext) => number); step: number }
  | { type: "range"; min: number; max: number; step: number }
  | { type: "check" }
  | { type: "select"; options: Options | ((ctx: SchemaContext) => Options) }
  /** One choice of several, all in view: radios drawn as a segmented control. */
  | { type: "segmented"; options: Options }
  | { type: "custom" };

export interface ControlSpec {
  /** DOM id. The e2e specs address controls by it. */
  id: string;
  label: string;
  group: GroupId;
  tier: Tier;
  kind: ControlKind;
  /** Rendered indented under this control. */
  parent?: string;
  /** Rendered only while this holds. A parent that is off hides its children. */
  when?: (s: Settings) => boolean;
  /** Hidden when `settingsRules(...).hidden` has it. A check is shown off and locked, with the reason as its tip, when `disabled` has it. */
  rule?: ControlId;
  tip?: string;
  /** Extra search words. The label matches on its own. */
  keywords?: string;
  /** The label drags the number, the same way a placement label does. */
  scrub?: boolean;
  /** The preset key the control edits. The modified dot compares it with the factory default. */
  preset?: keyof PresetSettings;
  get?: (s: Settings) => number | boolean | string;
  set?: (s: Settings, value: number | boolean | string) => void;
  /** A number field that may be left empty: `get` returns "" and the box shows this. An emptied box sets "". */
  placeholder?: (s: Settings) => string;
  /** A change shows or hides other controls, so the panel is rendered again. */
  structural?: boolean;
}

export interface GroupSpec {
  id: GroupId;
  title: string;
  /** The group shows from this tier up. */
  tier: Tier;
  /** The `--group-*` token of the header tick. */
  accent: string;
  /** Closed until the user opens it. Collapse state is then remembered. */
  closed?: boolean;
  /** One line of the current values for the header. */
  summary: (s: Settings, ctx: SchemaContext) => string;
}

const TIER_RANK: Record<Tier, number> = { simple: 0, advanced: 1, expert: 2 };

export function shownAtLevel(tier: Tier, level: Tier): boolean {
  return TIER_RANK[tier] <= TIER_RANK[level];
}

const num = (min: number, max: number | ((ctx: SchemaContext) => number), step: number): ControlKind => ({ type: "number", min, max, step });
const check: ControlKind = { type: "check" };
const select = (options: Options | ((ctx: SchemaContext) => Options)): ControlKind => ({ type: "select", options });
const custom: ControlKind = { type: "custom" };
const segmented = (options: Options): ControlKind => ({ type: "segmented", options });

/** A control bound to one preset key of the state. */
function bound<K extends keyof PresetSettings>(key: K, spec: Omit<ControlSpec, "preset" | "get" | "set">): ControlSpec {
  return {
    ...spec,
    preset: key,
    get: (s) => s[key] as number | boolean | string,
    set: (s, value) => {
      (s as unknown as Record<string, unknown>)[key] = value;
    },
  };
}

/** A number that is Auto (`null`) until set. The box is empty and shows Auto greyed; an emptied box is Auto again. */
function autoNumber<K extends "supportZGapMm" | "supportXyGapMm" | "supportInterfaceLayers" | "supportGentleSpeedMmS" | "supportGentleAccelMmS2" | BridgeKey>(
  key: K,
  spec: Omit<ControlSpec, "preset" | "get" | "set" | "placeholder"> & { auto: (s: Settings) => string; clamp?: (value: number) => number },
): ControlSpec {
  const { auto, clamp, ...rest } = spec;
  return {
    ...rest,
    preset: key,
    get: (s) => s[key] ?? "",
    set: (s, value) => {
      (s as unknown as Record<string, number | null>)[key] = value === "" || typeof value !== "number" ? null : clamp ? clamp(value) : value;
    },
    placeholder: auto,
  };
}

/** A control bound to one number of the printer profile. */
function profile(key: "bedX" | "bedY" | "bedZ" | "maxVolumetricMm3S" | "maxAccel" | "filamentDensityGCm3" | "filamentCostPerKg" | KlipperKey, spec: Omit<ControlSpec, "get" | "set">): ControlSpec {
  return { ...spec, get: (s) => s.profile[key], set: (s, value) => { s.profile[key] = value as number; } };
}

type KlipperKey = "squareCornerVelocity" | "minimumCruiseRatio" | "extruderCornerVelocity" | "maxVelocity" | "maxZVelocity" | "maxZAccel";

const CFG_TIP = "Read it from the printer: Moonraker /printer/objects/query?configfile=settings, or printer.cfg.";

const blendOptions: Options = [["blend", "Blend default"], ["off", "Off"], ["outer", "Outer walls"], ["all", "Outer and inner"]];

export const GROUPS: GroupSpec[] = [
  {
    id: "strategy",
    title: "Strategy",
    tier: "simple",
    accent: "--group-strategy",
    summary: (s) => STRATEGY_ROWS.find((row) => row.id === strategyCard(s))?.name ?? "",
  },
  {
    id: "objects",
    title: "Objects",
    tier: "simple",
    accent: "--group-objects",
    summary: (s) => {
      const n = Math.max(1, s.plate.objects.length);
      const off = s.plate.objects.length - printedObjects(s.plate.objects).length;
      return s.placed ? `${n} on plate${off ? `, ${off} not printed` : ""}` : "";
    },
  },
  {
    id: "quality",
    title: "Quality",
    tier: "simple",
    accent: "--group-quality",
    summary: (s) => `${s.layerHeight.toFixed(2)} mm${s.adaptive ? " · adaptive" : ""}${s.adhesion === "brim" ? " · brim" : s.adhesion === "mouseEars" ? " · ears" : s.adhesion === "none" ? " · no skirt" : ""}${s.topSurfacePattern === "monotonic" ? " · mono" : s.topSurfacePattern === "concentric" ? " · rings" : ""}`,
  },
  {
    id: "walls",
    title: "Walls & surface",
    tier: "simple",
    accent: "--group-walls",
    closed: true,
    summary: (s) => {
      const on = [s.ironing && "ironing", s.fuzzySkin && "fuzzy"].filter(Boolean);
      return `${s.seam} seam${on.length === 1 ? ` · ${on[0]}` : on.length > 1 ? ` · +${on.length}` : ""}`;
    },
  },
  {
    id: "infill",
    title: "Infill",
    tier: "advanced",
    accent: "--group-infill",
    closed: true,
    summary: (s) => {
      const gyroid = s.gyroid3d === "on" ? "3D gyroid" : s.gyroid3d === "off" ? "2D sine" : "";
      return [gyroid, s.infillCombine ? "combined" : ""].filter(Boolean).join(" · ") || "auto";
    },
  },
  {
    id: "speed",
    title: "Speed & travel",
    tier: "simple",
    accent: "--group-speed",
    closed: true,
    summary: (s) => `${s.featureSpeeds ? "per feature" : "one speed"}${s.zHop !== "blend" && s.zHop !== "off" ? " · z-hop" : ""}`,
  },
  {
    id: "temperature",
    title: "Temperature",
    tier: "simple",
    accent: "--group-temperature",
    closed: true,
    summary: (s) => {
      const nozzle = s.profile?.nozzleTemp;
      const bed = s.profile?.bedTemp;
      if (typeof nozzle !== "number" || typeof bed !== "number") return "";
      return `${Math.round(nozzle)}° / ${Math.round(bed)}°`;
    },
  },
  {
    id: "cooling",
    title: "Cooling",
    tier: "simple",
    accent: "--group-cooling",
    closed: true,
    summary: (s) => `fan ${s.profile.fanPercent}%${s.overhangControl ? ` · overhang ${s.profile.overhangFanPercent}%` : ""}`,
  },
  {
    id: "supports",
    title: "Supports",
    tier: "simple",
    accent: "--group-supports",
    summary: (s) => ({ off: "Off", auto: "Auto", paint: "Painted" })[supportModeOf(s)],
  },
  {
    id: "printer",
    title: "Printer details",
    tier: "advanced",
    accent: "--group-printer",
    closed: true,
    summary: (s, ctx) => `${ctx.belt ? "belt" : `${s.profile.bedX} × ${s.profile.bedY}`} · ${s.profile.maxVolumetricMm3S} mm³/s`,
  },
];

/** Groups the left panel renders, in order. Calibrate and gear controls live elsewhere. */
export const PANEL_GROUPS: GroupId[] = GROUPS.map((group) => group.id);

export type StrategyCard = "speed" | "efficiency" | "toughness" | "layer" | "region";

/** `copy` fits the row at the default panel width; `tip` is the full description. */
export const STRATEGY_ROWS: { id: StrategyCard; name: string; copy: string; tip: string; command: string }[] = [
  { id: "speed", name: "Speed", copy: "2 walls · lightning", tip: "2 walls, lightning infill, fast feeds", command: "strategy-speed" },
  { id: "efficiency", name: "Efficiency", copy: "lines, then grid", tip: "A mid weight blend: lines, then grid", command: "strategy-efficiency" },
  { id: "toughness", name: "Toughness", copy: "5 walls · gyroid", tip: "5 walls, 48% 3D gyroid, scarf seam", command: "strategy-toughness" },
  { id: "layer", name: "By layer", copy: "tough base, fast top", tip: "Toughness at the bed, then speed", command: "strategy-layer" },
  { id: "region", name: "By region", copy: "tough side, fast side", tip: "Low side toughness, high side speed", command: "strategy-region" },
];

export function strategyCard(s: Pick<Settings, "blendKind" | "strategy">): StrategyCard {
  if (s.blendKind === "byLayer") return "layer";
  if (s.blendKind === "byRegion") return "region";
  if (s.blendKind === "weight") return "efficiency";
  return s.strategy === "toughness" ? "toughness" : "speed";
}

export const CONTROLS: ControlSpec[] = [
  // Strategy: the rows are a custom slot; the blend parameters are fields under them.
  { id: "strategyRows", label: "Strategy", group: "strategy", tier: "simple", kind: custom },
  {
    id: "weight",
    label: "Toughness weight %",
    group: "strategy",
    tier: "simple",
    kind: { type: "range", min: 0, max: 100, step: 1 },
    when: (s) => s.blendKind === "weight",
    preset: "toughness",
    get: (s) => Math.round(s.toughness * 100),
    set: (s, value) => { s.toughness = (value as number) / 100; },
    keywords: "blend efficiency mix",
  },
  { ...bound("bottomMm", { id: "bottom", label: "Toughness from the bed mm", group: "strategy", tier: "simple", kind: num(0, 200, 0.2), when: (s) => s.blendKind === "byLayer", keywords: "blend layer band" }) },
  { ...bound("transitionMm", { id: "trans", label: "Transition into speed mm", group: "strategy", tier: "simple", kind: num(0, 200, 0.2), when: (s) => s.blendKind === "byLayer", keywords: "blend layer" }) },
  { ...bound("axis", { id: "axis", label: "Split axis", group: "strategy", tier: "simple", kind: select([["x", "X"], ["y", "Y"]]), when: (s) => s.blendKind === "byRegion", keywords: "blend region plane" }) },
  {
    id: "at",
    label: "Split at mm",
    group: "strategy",
    tier: "simple",
    kind: num(-500, 500, 0.1),
    when: (s) => s.blendKind === "byRegion",
    preset: "atMm",
    get: (s) => Number(s.atMm.toFixed(1)),
    set: (s, value) => { s.atMm = value as number; },
    keywords: "blend region plane",
  },

  // Objects
  { id: "objectTools", label: "Objects", group: "objects", tier: "simple", kind: custom },
  { id: "objectList", label: "Object list", group: "objects", tier: "simple", kind: custom },
  { id: "objectPlace", label: "Position and scale", group: "objects", tier: "simple", kind: custom },
  { id: "objectOverrides", label: "Object settings", group: "objects", tier: "advanced", kind: custom },
  { id: "printOrderFields", label: "Print order", group: "objects", tier: "advanced", kind: custom },
  { id: "modifiers", label: "Modifiers", group: "objects", tier: "advanced", kind: custom },

  // Quality
  bound("layerHeight", { id: "lh", label: "Layer height mm", group: "quality", tier: "simple", kind: num(0.08, 0.4, 0.02), keywords: "quality resolution thickness" }),
  bound("adhesion", {
    id: "adhesion",
    label: "Bed adhesion",
    group: "quality",
    tier: "advanced",
    kind: select([["skirt", "Skirt"], ["brim", "Brim"], ["mouseEars", "Mouse ears"], ["none", "None"]]),
    rule: "adhesion",
    structural: true,
    tip: "Skirt stays off the part. A brim is concentric loops around the first layer, and inside holes. Mouse ears are discs on sharp corners. None prints neither. The engine default is a skirt.",
    keywords: "brim mouse ears skirt adhesion warp",
  }),
  bound("brimWidthMm", {
    id: "brimwidth",
    label: "Brim width mm",
    group: "quality",
    tier: "advanced",
    kind: num(0.4, 30, 0.5),
    parent: "adhesion",
    when: (s) => s.adhesion === "brim" || s.adhesion === "mouseEars",
    rule: "adhesion",
    tip: "How far a brim reaches past the part. For mouse ears this is the disc radius.",
    keywords: "brim ears radius",
  }),
  bound("brimGapMm", {
    id: "brimgap",
    label: "Brim gap mm",
    group: "quality",
    tier: "advanced",
    kind: num(0, 2, 0.05),
    parent: "adhesion",
    when: (s) => s.adhesion === "brim" || s.adhesion === "mouseEars",
    rule: "adhesion",
    tip: "Space between the part and the brim or ears, so they peel off. 0 welds them to the wall.",
    keywords: "brim gap peel",
  }),
  bound("topSurfacePattern", {
    id: "toppattern",
    label: "Top surface",
    group: "quality",
    tier: "advanced",
    kind: select([
      ["auto", "Auto"],
      ["rectilinear", "Rectilinear"],
      ["monotonic", "Monotonic"],
      ["concentric", "Concentric"],
    ]),
    structural: true,
    tip: "Auto uses monotonic lines on the Toughness strategy and rectilinear lines otherwise. Rectilinear is the engine default, so a default slice stays byte-identical. Monotonic lays every top bead the same way, which hides the scar a hole leaves. Concentric fills the top with inset rings.",
    keywords: "monotonic concentric top skin pattern surface",
  }),
  bound("xyHoleCompensationMm", {
    id: "xyhole",
    label: "XY hole mm",
    group: "quality",
    tier: "advanced",
    kind: num(-2, 2, 0.05),
    tip: "Positive widens vertical holes so a printed bore matches the model. 0 leaves the hole where the mesh put it.",
    keywords: "hole compensation clearance bore dimensional",
  }),
  bound("xyContourCompensationMm", {
    id: "xycontour",
    label: "XY contour mm",
    group: "quality",
    tier: "advanced",
    kind: num(-2, 2, 0.05),
    tip: "Positive grows the outer contour. Negative shrinks it. 0 is the engine default.",
    keywords: "contour compensation xy size dimensional",
  }),
  bound("elephantsFootCompensationMm", {
    id: "efoot",
    label: "Elephant's foot mm",
    group: "quality",
    tier: "advanced",
    kind: num(0, 2, 0.05),
    rule: "elephantsFoot",
    tip: "Insets the first layer's outer contour so a squished brim does not flare past the wall. 0 leaves layer 0 alone.",
    keywords: "elephants foot first layer compensation",
  }),
  bound("skirtLoops", {
    id: "skirtloops",
    label: "Skirt loops",
    group: "quality",
    tier: "advanced",
    kind: num(0, 20, 1),
    parent: "adhesion",
    when: (s) => s.adhesion === "skirt",
    rule: "adhesion",
    tip: "0 keeps the strategy: 1 loop on speed, 2 on toughness. A number replaces that.",
    keywords: "skirt loops prime",
  }),
  bound("adaptive", { id: "adaptive", label: "Adaptive layers", group: "quality", tier: "advanced", kind: check, rule: "adaptive", structural: true, keywords: "variable layer height" }),
  bound("adaptiveMin", { id: "amin", label: "Min mm", group: "quality", tier: "advanced", kind: num(0.04, 0.28, 0.02), parent: "adaptive", when: (s) => s.adaptive, rule: "adaptive", keywords: "variable layer adaptive" }),
  bound("adaptiveMax", { id: "amax", label: "Max mm", group: "quality", tier: "advanced", kind: num(0.08, 0.4, 0.02), parent: "adaptive", when: (s) => s.adaptive, rule: "adaptive", keywords: "variable layer adaptive" }),
  bound("simplify", { id: "simplify", label: "Simplify outlines", group: "quality", tier: "advanced", kind: check, structural: true, keywords: "mesh vertices tolerance" }),
  {
    ...bound("simplifyError", {
      id: "simperr",
      label: "Outline tolerance mm",
      group: "quality",
      tier: "expert",
      kind: num(0, 0.2, 0.005),
      parent: "simplify",
      when: (s) => s.simplify,
      tip: "0 is auto. Every triangle is cut. Each layer's outline then drops vertices closer than this to the line through their neighbors. Auto is a sixteenth of the nozzle, 0.025 mm for 0.4 mm, so a gap the nozzle can print never closes.",
      keywords: "simplify auto",
    }),
    set: (s, value) => { s.simplifyError = Math.max(0, value as number); },
  },

  // Walls & surface
  bound("variableWidth", { id: "vwidth", label: "Variable walls", group: "walls", tier: "simple", kind: check, keywords: "line width thin" }),
  bound("seam", { id: "seam", label: "Seam position", group: "walls", tier: "advanced", kind: select((ctx) => seamOptions(ctx.belt)), keywords: "rear aligned nearest start belt edge" }),
  { id: "seamTools", label: "Paint seam", group: "walls", tier: "advanced", kind: custom },
  bound("scarfSeam", { id: "scarf", label: "Scarf seam", group: "walls", tier: "advanced", kind: select(blendOptions), rule: "scarf", structural: true, keywords: "seam joint" }),
  bound("scarfLength", { id: "scarflen", label: "Scarf length mm", group: "walls", tier: "expert", kind: num(1, 30, 1), parent: "scarf", when: (s) => s.scarfSeam !== "off", rule: "scarf", keywords: "seam" }),
  bound("scarfSteps", { id: "scarfsteps", label: "Scarf steps", group: "walls", tier: "expert", kind: num(2, 32, 1), parent: "scarf", when: (s) => s.scarfSeam !== "off", rule: "scarf", keywords: "seam" }),
  bound("ironing", {
    id: "ironing",
    label: "Ironing",
    group: "walls",
    tier: "advanced",
    kind: check,
    structural: true,
    tip: "A second pass over each top surface at low flow, inset half a line from the outline. Spacing stays below the line width. Defaults are 10% flow, 20 mm/s, and 0.1 mm spacing.",
    keywords: "top skin flow speed spacing",
  }),
  {
    id: "ironflow",
    label: "Ironing flow %",
    group: "walls",
    tier: "advanced",
    kind: num(1, 100, 1),
    parent: "ironing",
    when: (s) => s.ironing,
    preset: "ironingFlow",
    get: (s) => ironingFlowPercent(s.ironingFlow),
    set: (s, value) => { s.ironingFlow = readIroningFlowPercent(String(value)); },
    keywords: "ironing percent",
  },
  {
    id: "ironspeed",
    label: "Ironing speed mm/s",
    group: "walls",
    tier: "advanced",
    kind: num(1, 200, 1),
    parent: "ironing",
    when: (s) => s.ironing,
    preset: "ironingSpeed",
    get: (s) => s.ironingSpeed,
    set: (s, value) => { s.ironingSpeed = readIroningSpeed(String(value)); },
    keywords: "ironing",
  },
  {
    id: "ironspace",
    label: "Ironing spacing mm",
    group: "walls",
    tier: "advanced",
    kind: num(0.05, (ctx) => ironingSpacingMax(ctx.lineWidth), 0.01),
    parent: "ironing",
    when: (s) => s.ironing,
    preset: "ironingSpacing",
    get: (s) => s.ironingSpacing,
    set: (s, value) => { s.ironingSpacing = readIroningSpacing(String(value), ironingSpacingMax(Math.min(1.2, Math.max(0.2, s.profile.nozzleDiameter * 1.125)))); },
    keywords: "ironing line gap",
  },
  bound("fuzzySkin", {
    id: "fuzzy",
    label: "Fuzzy skin",
    group: "walls",
    tier: "advanced",
    kind: check,
    structural: true,
    tip: "A stable sideways noise on the outer walls. Endpoints stay put, so a loop still meets. Defaults are 0.3 mm thickness and 0.8 mm between points.",
    keywords: "outer wall noise texture",
  }),
  {
    id: "fuzzythick",
    label: "Fuzzy thickness mm",
    group: "walls",
    tier: "advanced",
    kind: num(0.05, 1, 0.05),
    parent: "fuzzy",
    when: (s) => s.fuzzySkin,
    preset: "fuzzyThickness",
    get: (s) => s.fuzzyThickness,
    set: (s, value) => { s.fuzzyThickness = readFuzzyThickness(String(value)); },
    keywords: "fuzzy skin",
  },
  {
    id: "fuzzydist",
    label: "Fuzzy point spacing mm",
    group: "walls",
    tier: "advanced",
    kind: num(0.1, 5, 0.1),
    parent: "fuzzy",
    when: (s) => s.fuzzySkin,
    preset: "fuzzyPointDistance",
    get: (s) => s.fuzzyPointDistance,
    set: (s, value) => { s.fuzzyPointDistance = readFuzzyPointDistance(String(value)); },
    keywords: "fuzzy skin spacing",
  },

  // Infill
  { id: "reinforceTools", label: "Reinforce", group: "infill", tier: "advanced", kind: custom },
  bound("infillCombine", { id: "combine", label: "Combine sparse infill", group: "infill", tier: "advanced", kind: check, keywords: "sparse thick layers" }),
  bound("shallowSkins", {
    id: "shallowskin",
    label: "Skin on shallow slopes",
    group: "infill",
    tier: "advanced",
    kind: check,
    rule: "shallowSkins",
    tip: "Fills a roof or floor that is nearly flat against the layers with solid skin. Without it, such a slab prints as two thin walls with nothing between them. More solid infill and a longer print. Off prints today's skin. A belt printer always has it on.",
    keywords: "solid skin slope ramp hollow roof top bottom belt",
  }),
  bound("solidUnderWalls", {
    id: "underwalls",
    label: "Solid under walls on infill",
    group: "infill",
    tier: "advanced",
    kind: check,
    tip: "Prints solid skin under a wall that starts over the infill of the layer before, as on a lip or a comb that begins in the air. Without it, that wall lands on sparse infill, or on nothing. More solid infill and a longer print. Off prints today's skin.",
    keywords: "solid skin lip comb wall hollow infill overhang belt",
  }),
  bound("gyroid3d", { id: "gyroid3d", label: "3D gyroid", group: "infill", tier: "expert", kind: select([["blend", "Blend default"], ["off", "2D sine"], ["on", "Force 3D"]]), structural: true, keywords: "infill lattice" }),

  // Speed & travel
  bound("featureSpeeds", { id: "feeds", label: "Per-feature speeds", group: "speed", tier: "simple", kind: check, keywords: "speed feature" }),
  bound("overhangControl", { id: "overhang", label: "Overhang and bridges", group: "speed", tier: "simple", kind: check, structural: true, keywords: "slow bridge fan" }),
  autoNumber("bridgeFlowRatio", {
    id: "bflow",
    label: "Bridge flow",
    group: "speed",
    tier: "advanced",
    kind: num(BRIDGE_LIMITS.bridgeFlowRatio.min, BRIDGE_LIMITS.bridgeFlowRatio.max, 0.05),
    parent: "overhang",
    when: (s) => s.overhangControl,
    tip: "A ratio of normal flow on bridges: 1 is normal, 0.9 is 10% less. Empty is Auto: 1. Bridges usually print well at 0.8–1.0; a little under 1 stretches the bead so a long span sags less. Takes 0.2–2.",
    keywords: "bridge flow sag ratio auto",
    auto: () => "Auto",
  }),
  autoNumber("bridgeSpeedMmS", {
    id: "bspeed",
    label: "Bridge speed mm/s",
    group: "speed",
    tier: "advanced",
    kind: num(BRIDGE_LIMITS.bridgeSpeedMmS.min, BRIDGE_LIMITS.bridgeSpeedMmS.max, 1),
    parent: "overhang",
    when: (s) => s.overhangControl,
    tip: "Empty is Auto: bridges slow to 18–36 mm/s. A set speed, 5–200 mm/s, replaces that slowdown.",
    keywords: "bridge speed auto",
    auto: () => "Auto",
  }),
  autoNumber("bridgeFanPercent", {
    id: "bfan",
    label: "Bridge fan %",
    group: "speed",
    tier: "advanced",
    kind: num(BRIDGE_LIMITS.bridgeFanPercent.min, BRIDGE_LIMITS.bridgeFanPercent.max, 1),
    parent: "overhang",
    when: (s) => s.overhangControl,
    tip: "Empty is Auto: bridges take Overhang fan %. A set percent, 1–100, holds that fan on the bridge, even on a layer whose fan is off, then the next path restores the layer fan.",
    keywords: "bridge fan cooling auto",
    auto: () => "Auto",
  }),
  bound("arcFit", { id: "arcs", label: "Arc fit (G2/G3)", group: "speed", tier: "advanced", kind: check, rule: "arcFit", keywords: "curves gcode arcs g2 g3" }),
  bound("travelOpt", { id: "travelopt", label: "Travel and seam", group: "speed", tier: "advanced", kind: check, keywords: "order route" }),
  bound("combing", { id: "combing", label: "Hole-aware combing", group: "speed", tier: "advanced", kind: check, keywords: "travel inside walls" }),
  bound("zHop", { id: "zhop", label: "Z-hop", group: "speed", tier: "advanced", kind: select([["blend", "Blend default"], ["off", "Off"], ["smart", "Smart"], ["always", "Always"]]), rule: "zHop", structural: true, keywords: "travel lift" }),
  bound("zHopHeight", { id: "zhopht", label: "Hop height mm", group: "speed", tier: "expert", kind: num(0.1, 2, 0.1), parent: "zhop", when: (s) => s.zHop !== "off", rule: "zHop", keywords: "z-hop lift" }),
  bound("zHopMinTravel", { id: "zhopmin", label: "Hop above travel mm", group: "speed", tier: "expert", kind: num(0.5, 20, 0.5), parent: "zhop", when: (s) => s.zHop !== "off", rule: "zHop", keywords: "z-hop lift" }),
  bound("minLayerTimeS", {
    id: "minlayer",
    label: "Minimum layer time s",
    group: "speed",
    tier: "advanced",
    kind: num(0, 120, 1),
    structural: true,
    tip: "A layer that would print faster than this is slowed down so the plastic can cool before the next one lands on it. Small parts and belt slices have the shortest layers, and on a long part every slowed layer adds up, so it is off (0) until you set it; 3 to 8 s is typical. On a belt printer a layer of supports alone takes at least 1.2 s even at 0.",
    keywords: "cooling slow small layer",
  }),
  bound("minLayerSpeedMmS", {
    id: "minlayerspd",
    label: "Slowest speed mm/s",
    group: "speed",
    tier: "expert",
    kind: num(5, 100, 1),
    parent: "minlayer",
    when: (s) => s.minLayerTimeS > 0,
    tip: "The slowest a slowed layer prints. A layer that cannot reach the minimum time at this speed prints as slowly as this and no slower. A feature already planned slower keeps its speed.",
    keywords: "cooling slow small layer",
  }),
  bound("retractOn", {
    id: "retractset",
    label: "Custom retraction",
    group: "speed",
    tier: "expert",
    kind: check,
    structural: true,
    tip: "Off, a slice keeps the strategy length: 0.35 mm on speed, 0.9 mm on toughness, at 30 mm/s.",
    keywords: "retract filament pull",
  }),
  bound("retractLength", { id: "retractlen", label: "Retract length mm", group: "speed", tier: "expert", kind: num(0, 5, 0.05), parent: "retractset", when: (s) => s.retractOn, keywords: "retraction" }),
  bound("retractSpeed", { id: "retractspd", label: "Retract speed mm/s", group: "speed", tier: "expert", kind: num(5, 80, 1), parent: "retractset", when: (s) => s.retractOn, keywords: "retraction" }),

  // Temperature: the filament's nozzle and bed, edited per print the way its fan is.
  // The box shows the temperature that is sent (after the printer's limit). The value stored is the ask.
  {
    id: "nozzlec",
    label: "Nozzle °C",
    group: "temperature",
    tier: "simple",
    kind: num(150, 320, 1),
    scrub: true,
    tip: "The nozzle temperature for this filament. A change here is saved to the filament. When the printer's limit is lower, the box shows that limit and the note under Printer details says what the filament asked for.",
    keywords: "temperature hotend m104 m109",
    get: (s) => s.profile.nozzleTemp,
    set: (s, value) => { s.profile.nozzleTemp = value as number; },
  },
  {
    id: "bedc",
    label: "Bed °C",
    group: "temperature",
    tier: "simple",
    kind: num(0, 200, 1),
    scrub: true,
    tip: "The bed temperature for this filament. A change here is saved to the filament. When the printer's limit is lower, the box shows that limit. Raise the limit from Edit printer.",
    keywords: "temperature heated m140 m190",
    get: (s) => s.profile.bedTemp,
    set: (s, value) => { s.profile.bedTemp = value as number; },
  },

  // Cooling: the filament's fan, edited per print the way its temperature is.
  {
    id: "fanpct",
    label: "Fan %",
    group: "cooling",
    tier: "simple",
    kind: num(0, 100, 1),
    tip: "The part-cooling fan from the first layer it is on. On the IR3 V2 belt printer M106 drives both side blowers, which blow across the fresh bead on the belt. PETG wants little air; PLA takes full fan. Each filament keeps its own value, and a change here is saved to the filament.",
    keywords: "cooling part fan m106 blower",
    get: (s) => s.profile.fanPercent,
    set: (s, value) => { s.profile.fanPercent = fanPercentValue(value as number); },
  },
  {
    id: "ovfanpct",
    label: "Overhang fan %",
    group: "cooling",
    tier: "simple",
    kind: num(0, 100, 1),
    when: (s) => s.overhangControl,
    tip: "The fan on overhanging walls and on bridges, so they set before they sag. On a belt printer most of a part's layers lean, so this runs wherever a wall hangs past the one below it. Bridge fan %, when set, still wins on bridges. Support paths never get it.",
    keywords: "cooling overhang bridge fan",
    get: (s) => s.profile.overhangFanPercent,
    set: (s, value) => { s.profile.overhangFanPercent = fanPercentValue(value as number); },
  },
  {
    id: "supfanpct",
    label: "Support fan %",
    group: "cooling",
    tier: "simple",
    kind: num(0, 100, 1),
    when: (s) => s.supports,
    tip: "The fan on supports: tree branches, tips, and interface. Empty follows Fan %, whose value shows greyed in the box. Strong air on a belt printer can push thin tree branches over before they bond, so lower this for fragile trees.",
    keywords: "cooling support tree fan fragile",
    get: (s) => s.profile.supportFanPercent ?? "",
    set: (s, value) => {
      if (value === "") delete s.profile.supportFanPercent;
      else s.profile.supportFanPercent = fanPercentValue(value as number);
    },
    placeholder: (s) => String(s.profile.fanPercent),
  },
  {
    id: "fanoff",
    label: "Fan off for first layers",
    group: "cooling",
    tier: "advanced",
    kind: num(0, MAX_FAN_OFF_LAYERS, 1),
    tip: "Layers printed with the fan off, so they stay warm and stick. On a belt printer these are the first layers laid on the belt, the ones that hold the part in place.",
    keywords: "cooling first layer fan off adhesion",
    get: (s) => s.profile.fanOffLayers,
    set: (s, value) => { s.profile.fanOffLayers = fanLayersValue(value as number); },
  },

  // Supports
  {
    id: "supportMode",
    label: "Supports",
    group: "supports",
    tier: "simple",
    kind: segmented(SUPPORT_MODES),
    structural: true,
    tip: "Automatic grows supports under every overhang. Painted only grows them where you paint with Enforce, and nowhere else.",
    keywords: "smart overhang brace tree paint painted automatic off",
    preset: "supports",
    get: supportModeOf,
    set: (s, value) => Object.assign(s, supportModeState(value as SupportMode)),
  },
  { id: "supportPaintTools", label: "Paint supports", group: "supports", tier: "simple", kind: custom, when: (s) => supportModeOf(s) === "paint" },
  bound("supportStyle", { id: "sstyle", label: "Style", group: "supports", tier: "advanced", kind: select([["grid", "Sparse grid"], ["tree", "Organic tree"]]), parent: "supportMode", when: (s) => s.supports, structural: true, tip: "Sparse grid stands a column under every face. Organic tree grows branches that share a few trunks. On a belt printer Organic tree grows them only under small faces, and stands one 8 mm or longer on a column.", keywords: "tree grid organic" }),
  bound("supportAvoidance", { id: "pockets", label: "Avoid pockets", group: "supports", tier: "advanced", kind: check, parent: "sstyle", when: (s) => s.supports && s.supportStyle === "tree", tip: "Keeps a thickening branch out of a gap it cannot leave. Off prints today's trees.", keywords: "pocket avoidance tree" }),
  bound("supportStrictStacking", {
    id: "rowtips",
    label: "Tip under every row",
    group: "supports",
    tier: "advanced",
    kind: check,
    parent: "sstyle",
    when: (s) => s.supports && s.supportStyle === "tree",
    rule: "supportStrictStacking",
    tip: "Gives every row under a small sloped face its own tips on the belt, which adds branches. A face 8 mm or longer already stands on a column under all its rows, so this changes nothing there.",
    keywords: "strict stacking tip row slope roof belt tree",
  }),
  bound("supportPaintJoin", {
    id: "paintjoin",
    label: "Fill between paint dabs",
    group: "supports",
    tier: "advanced",
    kind: check,
    parent: "supportMode",
    when: (s) => s.supports,
    tip: "Enforce paint also holds the part between your dabs, up to 6 mm apart, where it faces down. Dabs along a face nearly level with the layers leave gaps, and the part's beads hang over each one. Off holds only what each dab covers.",
    keywords: "paint enforce dab brush gap join fill between painted",
  }),
  bound("supportSlowFragile", {
    id: "fragile",
    label: "Print supports gently",
    group: "supports",
    tier: "advanced",
    kind: check,
    parent: "supportMode",
    when: (s) => s.supports,
    structural: true,
    tip: "For supports the nozzle knocks over or tears strings from. Every support, grid or tree, prints slower (40 mm/s, the interface 30 mm/s) and with a softer acceleration (2000 mm/s²), and the nozzle retracts whenever it leaves a support, so it leaves no thin threads between them to catch on later layers. A longer print. Off prints supports at today's speed.",
    keywords: "gentle fragile slow support speed acceleration accel tip branch grid interface knocked over string spider web retract",
  }),
  autoNumber("supportGentleSpeedMmS", {
    id: "gentlespeed",
    label: "Gentle speed mm/s",
    group: "supports",
    tier: "expert",
    kind: num(5, 200, 1),
    parent: "fragile",
    when: (s) => s.supports && s.supportSlowFragile,
    tip: "Empty is Auto: 40 mm/s. The fastest any support prints while Print supports gently is on; the interface stays at 30 mm/s or this, whichever is slower.",
    keywords: "gentle support speed slow feed",
    auto: () => "40",
  }),
  autoNumber("supportGentleAccelMmS2", {
    id: "gentleaccel",
    label: "Gentle accel mm/s²",
    group: "supports",
    tier: "expert",
    kind: num(100, 20000, 100),
    parent: "fragile",
    when: (s) => s.supports && s.supportSlowFragile,
    tip: "Empty is Auto: 2000 mm/s². The acceleration supports print at while Print supports gently is on, set with M204 before each support and restored after it. The printer's Max accel still caps it.",
    keywords: "gentle support acceleration accel m204 jerk shake",
    auto: () => "2000",
  }),
  bound("supportAngle", { id: "sangle", label: "Overhang angle °", group: "supports", tier: "advanced", kind: num(20, 70, 5), parent: "supportMode", when: (s) => s.supports, rule: "supportAngle", keywords: "overhang" }),
  bound("supportBridgeMm", {
    id: "sbridge",
    label: "Free bridges mm",
    group: "supports",
    tier: "advanced",
    kind: num(SUPPORT_BRIDGE_LIMITS.min, SUPPORT_BRIDGE_LIMITS.max, 0.5),
    parent: "supportMode",
    when: (s) => s.supports,
    tip: "Spans held at both ends and no longer than this get no support, which saves support and print time. 0 supports every span.",
    keywords: "bridge without support up to span short unsupported gap both ends save time",
  }),
  bound("supportBeltHoldThin", {
    id: "thinedges",
    label: "Support thin belt edges",
    group: "supports",
    tier: "advanced",
    kind: check,
    parent: "supportMode",
    when: (s) => s.supports,
    rule: "supportBeltHoldThin",
    tip: "Also holds the thin first strip of a flat underside where its free edge is shorter than 18 mm. Longer edges are always held. Most parts print the same; one with many short edges can take about 12 % longer.",
    keywords: "belt thin hairline edge ledge strip column grid hold first",
  }),
  bound("supportBeltNeedles", {
    id: "needlecontacts",
    label: "Belt needle contacts",
    group: "supports",
    tier: "advanced",
    kind: check,
    parent: "supportMode",
    when: (s) => s.supports,
    rule: "supportBeltHoldThin",
    tip: "Experimental. Requires a 45° belt, Z gap 0 and at least two interface layers. Holds thin edges and breaks backed contact lines into short tips for easier removal. Other interfaces stay continuous and may bond at zero gap.",
    keywords: "tree grid straight breakaway needle contact strip ledge",
  }),
  bound("supportHeightMult", { id: "shmult", label: "Shaft height ×", group: "supports", tier: "advanced", kind: num(1, 4, 1), parent: "supportMode", when: (s) => s.supports, keywords: "support column" }),
  bound("branchAngle", { id: "bangle", label: "Branch angle °", group: "supports", tier: "expert", kind: num(15, 60, 5), parent: "sstyle", when: (s) => s.supports && s.supportStyle === "tree", tip: "How far a branch may lean from upright. On a belt printer a branch leans 24° at most, so each layer of it rests on the one before.", keywords: "tree" }),
  bound("tipDiameter", { id: "tipd", label: "Tip diameter mm", group: "supports", tier: "expert", kind: num(0.4, 2, 0.1), parent: "sstyle", when: (s) => s.supports && s.supportStyle === "tree", keywords: "tree" }),
  bound("trunkDiameter", { id: "trunkd", label: "Trunk diameter mm", group: "supports", tier: "expert", kind: num(1.5, 12, 0.2), parent: "sstyle", when: (s) => s.supports && s.supportStyle === "tree", keywords: "tree" }),
  { id: "supportTools", label: "Paint and edit supports", group: "supports", tier: "simple", kind: custom },
  autoNumber("supportZGapMm", {
    id: "szgap",
    label: "Z gap mm",
    group: "supports",
    tier: "advanced",
    kind: num(0, 1, 0.05),
    parent: "supportTools",
    when: (s) => s.supports,
    tip: "Empty is Auto: the layer height, at least 0.12 mm. Type a gap to set it, and 0 for none: the support touches the part, as for a soluble interface. Raise it when supports weld to the part.",
    keywords: "support z gap interface detach auto",
    auto: () => "Auto",
  }),
  autoNumber("supportXyGapMm", {
    id: "sxygap",
    label: "XY gap mm",
    group: "supports",
    tier: "advanced",
    kind: num(0, 2, 0.05),
    parent: "supportTools",
    when: (s) => s.supports,
    tip: "Empty is Auto: 0.55 mm between the support and the wall. Type a gap to set it, and 0 for none.",
    keywords: "support xy gap clearance auto",
    auto: () => "Auto",
  }),
  autoNumber("supportInterfaceLayers", {
    id: "sifacel",
    label: "Interface layers",
    group: "supports",
    tier: "advanced",
    kind: num(0, SUPPORT_INTERFACE_LAYERS_MAX, 1),
    parent: "supportTools",
    when: (s) => s.supports,
    tip: "Empty is Auto: 3 dense layers under the part. Type a count to set it. 0 shows as 1, the fewest the engine prints.",
    keywords: "support interface roof dense auto",
    auto: () => "Auto",
    clamp: (value) => interfaceLayersSent(value) ?? value,
  }),
  bound("supportTreeBrimMm", {
    id: "stbrim",
    label: "Support brim mm",
    group: "supports",
    tier: "advanced",
    kind: num(0, 12, 0.5),
    parent: "supportTools",
    when: (s) => s.supports,
    tip: "A brim under every support, grid or tree, where it stands on the bed or the belt, so a tall thin support has a wider foot and stays standing. 0 prints none; 3 mm is a good start. On a belt the brim lies on the belt around each support's foot, along the belt and across it. It keeps the XY gap from the part.",
    keywords: "support brim foot adhesion tree grid trunk bed belt knocked over",
  }),
  bound("supportBeltAnchors", {
    id: "anchorlines",
    label: "Belt anchor lines",
    group: "supports",
    tier: "simple",
    kind: check,
    parent: "supportTools",
    when: (s) => s.supports,
    rule: "supportBeltAnchors",
    structural: true,
    tip: "Lays a support line across the belt at the first and last support standing on it and every Anchor spacing between them, 5 mm past the outer supports and clear of the part, so supports hold to the belt instead of being knocked off.",
    keywords: "belt anchor line adhesion support foot purge knocked over dragged spider web",
  }),
  bound("supportBeltAnchorMm", {
    id: "anchorspacing",
    label: "Anchor spacing mm",
    group: "supports",
    tier: "advanced",
    kind: num(BELT_ANCHOR_LIMITS.min, BELT_ANCHOR_LIMITS.max, 1),
    parent: "anchorlines",
    when: (s) => s.supports && s.supportBeltAnchors,
    rule: "supportBeltAnchors",
    tip: "Millimetres along the belt between two anchor lines. 10 mm by default.",
    keywords: "belt anchor spacing distance every",
  }),

  // Printer details
  { id: "machine", label: "Printer", group: "printer", tier: "advanced", kind: custom },
  profile("bedX", { id: "bedx", label: "Bed X mm", group: "printer", tier: "advanced", kind: num(50, 1000, 1), keywords: "printer volume size" }),
  profile("bedY", { id: "bedy", label: "Bed Y mm", group: "printer", tier: "advanced", kind: num(50, 1000, 1), keywords: "printer volume size" }),
  profile("bedZ", { id: "bedz", label: "Bed Z mm", group: "printer", tier: "advanced", kind: num(20, 1000, 1), keywords: "printer volume height" }),
  profile("maxVolumetricMm3S", { id: "vol", label: "Max flow mm³/s", group: "printer", tier: "advanced", kind: num(1, 60, 0.5), keywords: "volumetric hotend" }),
  profile("maxAccel", { id: "accel", label: "Max accel mm/s²", group: "printer", tier: "advanced", kind: num(100, 20000, 100), keywords: "acceleration" }),
  profile("maxVelocity", { id: "vmax", label: "Max velocity mm/s", group: "printer", tier: "expert", kind: num(0, 1000, 10), rule: "klipperLimits", tip: `printer.cfg [printer] max_velocity. 0 leaves the feeds uncapped. ${CFG_TIP}`, keywords: "klipper speed limit" }),
  profile("squareCornerVelocity", { id: "scv", label: "Square corner velocity mm/s", group: "printer", tier: "expert", kind: num(0, 50, 0.5), rule: "klipperLimits", tip: `printer.cfg [printer] square_corner_velocity. A 90° corner is taken at this speed, which sets the print time estimate. ${CFG_TIP}`, keywords: "klipper junction deviation corner" }),
  profile("minimumCruiseRatio", { id: "mcr", label: "Minimum cruise ratio", group: "printer", tier: "expert", kind: num(0, 0.95, 0.05), rule: "klipperLimits", tip: `printer.cfg [printer] minimum_cruise_ratio. The share of a short move that must cruise; it caps the peak speed of short moves. ${CFG_TIP}`, keywords: "klipper accel to decel" }),
  profile("extruderCornerVelocity", { id: "ecv", label: "Extruder corner velocity mm/s", group: "printer", tier: "expert", kind: num(0, 20, 0.1), rule: "klipperLimits", tip: `printer.cfg [extruder] instantaneous_corner_velocity. Limits a corner where the filament per millimetre changes, such as an extrusion meeting a travel. ${CFG_TIP}`, keywords: "klipper instantaneous" }),
  profile("maxZVelocity", { id: "zvmax", label: "Max Z / belt speed mm/s", group: "printer", tier: "expert", kind: num(0, 500, 1), rule: "klipperLimits", tip: `printer.cfg [printer] max_z_velocity. On a belt printer this is the belt. 0 adds no limit. ${CFG_TIP}`, keywords: "klipper belt layer change" }),
  profile("maxZAccel", { id: "zamax", label: "Max Z / belt accel mm/s²", group: "printer", tier: "expert", kind: num(0, 20000, 50), rule: "klipperLimits", tip: `printer.cfg [printer] max_z_accel. On a belt printer this is the belt. 0 adds no limit. ${CFG_TIP}`, keywords: "klipper belt layer change" }),
  profile("filamentDensityGCm3", { id: "density", label: "Density g/cm³", group: "printer", tier: "advanced", kind: num(0.8, 2.5, 0.01), keywords: "filament weight grams" }),
  profile("filamentCostPerKg", { id: "cost", label: "Filament €/kg", group: "printer", tier: "advanced", kind: num(0, 200, 1), keywords: "price estimate" }),

  // Calibrate sheet. Towers are not part of the recipe, so none has a preset key.
  { id: "pastart", label: "K start", group: "calibrate", tier: "expert", kind: num(0, 1, 0.005), get: (s) => s.paStart, set: (s, v) => { s.paStart = v as number; } },
  { id: "paend", label: "K end", group: "calibrate", tier: "expert", kind: num(0, 1, 0.005), get: (s) => s.paEnd, set: (s, v) => { s.paEnd = v as number; } },
  { id: "pastep", label: "K step", group: "calibrate", tier: "expert", kind: num(0.001, 0.2, 0.005), get: (s) => s.paStep, set: (s, v) => { s.paStep = v as number; } },
  { id: "flowstart", label: "Flow start", group: "calibrate", tier: "expert", kind: num(0.5, 1.5, 0.01), get: (s) => s.flowStart, set: (s, v) => { s.flowStart = v as number; } },
  { id: "flowend", label: "Flow end", group: "calibrate", tier: "expert", kind: num(0.5, 1.5, 0.01), get: (s) => s.flowEnd, set: (s, v) => { s.flowEnd = v as number; } },
  { id: "flowstep", label: "Flow step", group: "calibrate", tier: "expert", kind: num(0.01, 0.2, 0.01), get: (s) => s.flowStep, set: (s, v) => { s.flowStep = v as number; } },
  { id: "tempstart", label: "°C start", group: "calibrate", tier: "expert", kind: num(150, 320, 1), get: (s) => s.tempStart, set: (s, v) => { s.tempStart = v as number; } },
  { id: "tempend", label: "°C end", group: "calibrate", tier: "expert", kind: num(150, 320, 1), get: (s) => s.tempEnd, set: (s, v) => { s.tempEnd = v as number; } },
  { id: "tempstep", label: "°C step", group: "calibrate", tier: "expert", kind: num(1, 50, 1), get: (s) => s.tempStep, set: (s, v) => { s.tempStep = v as number; } },
  { id: "retractstart", label: "Tower start mm", group: "calibrate", tier: "expert", kind: num(0, 5, 0.05), get: (s) => s.retractStart, set: (s, v) => { s.retractStart = v as number; } },
  { id: "retractend", label: "Tower end mm", group: "calibrate", tier: "expert", kind: num(0, 5, 0.05), get: (s) => s.retractEnd, set: (s, v) => { s.retractEnd = v as number; } },
  { id: "retractstep", label: "Tower step mm", group: "calibrate", tier: "expert", kind: num(0.05, 1, 0.05), get: (s) => s.retractStep, set: (s, v) => { s.retractStep = v as number; } },

  // Gear panel
  {
    id: "autoslice",
    label: "Auto-slice when a slice takes under 20 s",
    group: "gear",
    tier: "simple",
    kind: check,
    keywords: "automatic",
    get: (s) => s.autoSlice,
    set: (s, v) => {
      s.autoSlice = v as boolean;
      saveAutoSlice(s.autoSlice);
    },
  },
  {
    id: "sliceAtOnce",
    label: "Slice at once after each change",
    group: "gear",
    tier: "simple",
    kind: check,
    keywords: "automatic fast quick live supports paint feedback",
    get: (s) => s.sliceAtOnce,
    set: (s, v) => {
      s.sliceAtOnce = v as boolean;
      saveSliceAtOnce(s.sliceAtOnce);
    },
  },
];

/**
 * Preset keys no single field edits: the strategy rows set `blendKind` and `strategy`,
 * the Supports control sets `supports` and `supportSource` together, the machine section's one
 * advance field writes the key the firmware uses, and `pricePerKg` stays in files from before
 * the filament carried its own price.
 */
export const UNFIELDED_PRESET_KEYS: ReadonlySet<keyof PresetSettings> = new Set(["blendKind", "strategy", "supportSource", "supportGapsAuto", "pressureAdvance", "linearAdvance", "flow", "pricePerKg"]);

const BY_ID = new Map(CONTROLS.map((spec) => [spec.id, spec]));

export function controlById(id: string): ControlSpec | undefined {
  return BY_ID.get(id);
}

export function controlsOf(group: GroupId): ControlSpec[] {
  return CONTROLS.filter((spec) => spec.group === group);
}

export function groupById(id: GroupId): GroupSpec {
  return GROUPS.find((group) => group.id === id)!;
}

/** Search words of a control: the extra keywords, with the id looked up for rows the panel renders itself. */
export function keywordsOf(id: string): string {
  return BY_ID.get(id)?.keywords ?? "";
}

/** Fields of a group that render as rows (not custom slots). */
export function fieldControls(): ControlSpec[] {
  return CONTROLS.filter((spec) => spec.kind.type !== "custom");
}

/** Why a shown check is locked off right now, or undefined when it can be edited. Only checks are locked (`LOCKABLE`). */
export function lockedReason(spec: ControlSpec, rules: Pick<Rules, "disabled">): string | undefined {
  return spec.rule ? rules.disabled.get(spec.rule) : undefined;
}

/** Controls whose change rebuilds the panel. */
export function isStructural(id: string): boolean {
  return BY_ID.get(id)?.structural === true;
}

export function resolveMax(kind: ControlKind, ctx: SchemaContext): number | undefined {
  if (kind.type !== "number" && kind.type !== "range") return undefined;
  return typeof kind.max === "function" ? kind.max(ctx) : kind.max;
}

export function resolveOptions(kind: ControlKind, ctx: SchemaContext): Options {
  if (kind.type !== "select") return [];
  return typeof kind.options === "function" ? kind.options(ctx) : kind.options;
}
