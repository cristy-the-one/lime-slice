/**
 * Native deep-groove ball bearing specification, shared catalogue table
 * (`crates/lime-model-occt/data/bearings.json`), exact epicyclic rolling kinematics,
 * and fast closed procedural ghost mesh builder (`docs/plan-bearings.md` §2 B1–B4).
 *
 * Coordinate convention (matches `crates/lime-model-occt/src/tree/part.rs`):
 *   - Bearing axis is +Z, base at z = 0, top at z = width (centred in X, Y at (0, 0, width / 2)).
 *   - Pitch circle lies in z = width / 2 with radius Rm = (bore + outer) / 4.
 *   - Reference rings have groove conformity 0.52·db centred so the balls touch both grooves
 *     at r_in_bot = Rm − rb and r_out_bot = Rm + rb (zero radial clearance).
 *
 * Exact no-slip epicyclic rolling kinematics (α = 0 deep groove):
 *   γ = db / Dm
 *   ωc = ((1 − γ) / 2)·ωi + ((1 + γ) / 2)·ωo
 *   ωb_rel = (Dm / (2·db))·(1 − γ²)·(ωo − ωi)
 *   Defect orders (multiples of shaft speed, outer ring still):
 *     FTF  = (1 − γ) / 2
 *     BPFO = (N / 2)·(1 − γ)
 *     BPFI = (N / 2)·(1 + γ)
 *     BSF  = (Dm / (2·db))·(1 − γ²)
 */

import rawTable from "../crates/lime-model-occt/data/bearings.json" with { type: "json" };

export type BearingRolling = "ball" | "roller" | "needle";
/** A cylindrical roller bearing's rib layout (§13 B11). */
export type NeedleForm = "hk" | "na" | "rna";
export const NEEDLE_FORMS: readonly NeedleForm[] = ["hk", "na", "rna"];
export type BearingForm = RollerForm | NeedleForm;
export type RollerForm = "nu" | "nj" | "nup" | "n";
export const ROLLER_FORMS: readonly RollerForm[] = ["nu", "nj", "nup", "n"];
export type BearingVariant = "reference" | "print";
export type BearingShields = "none" | "both";

/** One row of the shared bearing table (`crates/lime-model-occt/data/bearings.json`). */
export interface BearingRow {
  readonly name: string;
  /** "ball" or "roller" (§13 B12). */
  readonly rolling: BearingRolling;
  /** Roller rows: the forms this size is made in. */
  readonly forms?: readonly BearingForm[];
  readonly bore: number;
  readonly outer: number;
  /** Shielded (ZZ) width, mm. */
  readonly width: number;
  /** Open width, mm, when narrower than shielded width (used when shields is "none"). */
  readonly openWidth?: number;
  readonly elementCount: number;
  readonly elementDiameter: number;
  /** Roller rows: roller length Lw, mm. */
  readonly elementLength?: number;
  /** Roller rows: which raceway diameter the catalogue prints, "F" (inner) or "E" (outer). */
  readonly raceway?: "F" | "E";
  /** Roller rows: that raceway diameter as printed, mm. */
  readonly racewayDiameter?: number;
  /** Columns the catalogue does not publish, derived as §13 B12 says. */
  readonly derived?: readonly string[];
  readonly cupWall?: number;
  readonly frequencies?: { ftf: number; bpfo: number; bpfi: number };
  readonly frequencySources?: readonly {
    designation: string; ftf: number; bpfo: number; bpfi: number;
    unsnappedDiameter: number; usedDiameter: number; snapped: boolean; url: string;
  }[];
  readonly source: string;
}

/** Every row of the shared table: ball rows, then roller rows. */
export const ALL_BEARING_ROWS: readonly BearingRow[] = rawTable as readonly BearingRow[];

/** The ball rows (the ball bearing card's sizes). */
export const BEARING_TABLE: readonly BearingRow[] = ALL_BEARING_ROWS.filter((row) => row.rolling === "ball");

/** The cylindrical roller rows (202–204), each made as NU, NJ, NUP and N. */
export const ROLLER_BEARING_TABLE: readonly BearingRow[] = ALL_BEARING_ROWS.filter((row) => row.rolling === "roller");

export const BEARING_DESIGNATIONS: readonly string[] = BEARING_TABLE.map((row) => row.name);

export const DEFAULT_BEARING_NAME = "608";

/** Look up a standard bearing row by name (case-insensitive). */
export function bearingRow(name: string | undefined): BearingRow | undefined {
  if (!name) return undefined;
  const key = name.trim().toUpperCase();
  return BEARING_TABLE.find((row) => row.name.toUpperCase() === key);
}

/** "NU204" read as nu and "204", "N204" as n and "204"; null for a name with no roller prefix. */
export function rollerDesignation(name: string | undefined): { form: RollerForm; size: string } | null {
  const trimmed = (name ?? "").trim();
  for (const [prefix, form] of [["NUP", "nup"], ["NU", "nu"], ["NJ", "nj"], ["N", "n"]] as const) {
    const rest = trimmed.slice(prefix.length);
    if (trimmed.slice(0, prefix.length).toUpperCase() === prefix && /^[0-9]+$/.test(rest)) return { form, size: rest };
  }
  return null;
}

/** A roller row by its size ("204") or its designation ("NJ204"), case-insensitive. */
export function rollerRow(name: string | undefined): BearingRow | undefined {
  if (!name) return undefined;
  const size = (rollerDesignation(name)?.size ?? name.trim()).toUpperCase();
  return ROLLER_BEARING_TABLE.find((row) => row.name.toUpperCase() === size);
}

/** Derived element diameter when a custom size or unsourced row omits `elementDiameter` (§2 B3). */
export function derivedBallDiameter(bore: number, outer: number): number {
  return Math.round(0.3 * (outer - bore) * 1000) / 1000;
}

/** Raw input fields accepted from Solid, UI, or MCP. */
export interface BearingInput {
  /** Rolling element kind: "ball" (default), "roller", or "needle" (§13 B10). */
  rolling?: string;
  /** Roller form: "nu" (default), "nj", "nup" or "n". Roller bearings only. */
  form?: string;
  /** Roller length Lw, mm. Roller bearings only. */
  elementLength?: number;
  /** Size name (e.g. "608", "625", "MR85", "6202", "NU204") or "custom". Defaults to "608" ("NU204" for rollers). */
  nominal?: string;
  /** Bore diameter d, mm. Overrides the table when positive. */
  bore?: number;
  /** Outer diameter D, mm. Overrides the table when positive. */
  diameter?: number;
  /** Axial width W, mm (`height` on Solid). 0 or absent uses table row (openWidth when shields is "none"). */
  width?: number;
  /** Variant: "reference" (default) or "print". */
  variant?: string;
  /** Shields: "none" (default) or "both". */
  shields?: string;
  /** Whether a ribbon cage is included. Default true. */
  cage?: boolean;
  /** Number of rolling elements N. Overrides the table when positive. */
  elementCount?: number;
  /** Rolling element diameter Dw, mm. Overrides the table when positive. */
  elementDiameter?: number;
  /** Radial clearance per side, mm (print variant only). */
  clearance?: number;
  /** Element/cage orbit phase in degrees (default 0). */
  phase?: number;
}

/** What `resolveBearing` reads from a part spec. */
export function bearingInput(spec: Omit<BearingInput, "width"> & { height: number }): BearingInput {
  return {
    rolling: spec.rolling,
    form: spec.form,
    elementLength: spec.elementLength,
    nominal: spec.nominal,
    bore: spec.bore,
    diameter: spec.diameter,
    width: spec.height > 0 ? spec.height : undefined,
    variant: spec.variant,
    shields: spec.shields,
    cage: spec.cage,
    elementCount: spec.elementCount,
    elementDiameter: spec.elementDiameter,
    clearance: spec.clearance,
    phase: spec.phase,
  };
}

/** Validated, fully-resolved bearing parameters. */
export interface BearingParams {
  name: string;
  rolling: BearingRolling;
  bore: number;
  outer: number;
  width: number;
  variant: BearingVariant;
  shields: BearingShields;
  cage: boolean;
  elementCount: number;
  elementDiameter: number;
  phase: number;
  source: string;
  /** Roller bearings: the rib layout. */
  form?: BearingForm;
  cupWall?: number;
  /** Roller bearings: roller length Lw, mm. */
  elementLength?: number;
  /** Columns of the row that are derived, not read from a catalogue. */
  derived?: readonly string[];
  /** Print-in-place radial clearance per side, mm (print variant only). */
  clearance?: number;
  /**
   * Roller bearings: the pitch diameter Dm, mm. A row sized from the table puts it where the catalogue's printed
   * raceway says (E − Dw or F + Dw); custom or typed-over sizes use (bore + outer) / 2. Balls leave it unset.
   */
  pitchDiameter?: number;
}

/** The pitch diameter Dm: the roller row's printed one, else (bore + outer) / 2. */
export function bearingPitchDiameter(p: BearingParams): number {
  return p.pitchDiameter ?? (p.bore + p.outer) * 0.5;
}

/**
 * Friction lever-arm diameter (mm) for SKF's constant-coefficient rolling friction formula:
 * - ball and cylindrical roller bearings: bore diameter `d` (`M = 0.5 · μ · P · d`)
 * - radial needle roller bearings: diameter under rollers `Fw` (`M = 0.5 · μ · P · Fw`),
 *   which is `bore` for `hk`/`rna` and the inner-ring raceway diameter `F = Dm − Dw` for `na`.
 *
 * Source: SKF *Needle roller bearings* (PUB PSD/P1 06003/3 EN, September 2015), p. 34.
 */
export function bearingFrictionArmMm(p: BearingParams): number {
  if (p.rolling === "needle") {
    return p.form === "na" ? bearingPitchDiameter(p) - p.elementDiameter : p.bore;
  }
  return p.bore;
}

/**
 * Constant-coefficient rolling friction defaults μb by rolling element kind and cage
 * (`docs/plan-bearings.md` §4 B7, §13 B13 "Friction").
 *
 * Values: SKF's general *Rolling bearings* catalogue, table of constant coefficients of friction
 * under "Estimating the frictional moment" (unsealed bearings under normal load P ≈ 0.1 C).
 * Formula (`M = 0.5 · μ · P · d`, or `M = 0.5 · μ · P · Fw` for radial needle roller bearings):
 * SKF *Needle roller bearings* (PUB PSD/P1 06003/3 EN, September 2015), p. 34. That catalogue's
 * own Table 1 gives 0.0022 for needle roller bearings with a cage; the default keeps 0.0025.
 *   - deep-groove ball: 0.0015
 *   - cylindrical roller with a cage: 0.0011
 *   - cylindrical roller without a cage (full complement): 0.0020
 *   - needle roller: 0.0025
 */
export const BEARING_FRICTION_MU = {
  ball: 0.0015,
  rollerCaged: 0.0011,
  rollerFull: 0.0020,
  needle: 0.0025,
} as const;

export const BEARING_FRICTION_MU_MIN = 0;
export const BEARING_FRICTION_MU_MAX = 0.05;

/** Default constant-coefficient rolling friction μb for a bearing by rolling kind and cage. */
export function defaultBearingFrictionMu(p: Pick<BearingParams, "rolling" | "cage">): number {
  if (p.rolling === "ball") return BEARING_FRICTION_MU.ball;
  if (p.rolling === "roller") return p.cage ? BEARING_FRICTION_MU.rollerCaged : BEARING_FRICTION_MU.rollerFull;
  return BEARING_FRICTION_MU.needle;
}

/** Whether `value` is a valid per-seat `frictionMu` override: a finite number from 0 to 0.05. */
export function isValidBearingFrictionMu(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= BEARING_FRICTION_MU_MIN && value <= BEARING_FRICTION_MU_MAX;
}

/** Exact precomputed geometric & epicyclic kinematic ratios/orders (§2 B4). */
export interface BearingKinematics {
  /** Pitch diameter Dm, mm: (bore + outer) / 2, or a roller row's printed raceway ∓ Dw. */
  pitchDiameter: number;
  /** Pitch radius Rm = Dm / 2, mm. */
  pitchRadius: number;
  /** Element radius rb = elementDiameter / 2, mm. */
  ballRadius: number;
  /** Groove arc radius rg = 0.52 · db, mm. */
  grooveRadius: number;
  /** Inner ring groove bottom radius Rm − rb, mm (exact ball contact). */
  innerGrooveBotR: number;
  /** Outer ring groove bottom radius Rm + rb, mm (exact ball contact). */
  outerGrooveBotR: number;
  /** Inner ring shoulder radius, mm. */
  innerShoulderR: number;
  /** Outer ring shoulder radius, mm. */
  outerShoulderR: number;
  /** Dimensionless epicyclic geometry factor γ = db / Dm (α = 0). */
  gamma: number;
  /** Cage orbit ratio per unit inner-ring turn (outer fixed): (1 − γ) / 2. */
  cageRatioInner: number;
  /** Cage orbit ratio per unit outer-ring turn (inner fixed): (1 + γ) / 2. */
  cageRatioOuter: number;
  /** Ball spin ratio relative to cage per unit (ωo − ωi): (Dm / (2·db)) · (1 − γ²). */
  ballSpinRatio: number;
  /** Defect frequency orders (multiples of shaft speed, outer ring fixed). */
  ftfOrder: number;
  bpfoOrder: number;
  bpfiOrder: number;
  bsfOrder: number;
  /** Maximum balls that fit around the pitch circle: floor(π · Dm · 0.9 / db). */
  maxBalls: number;
  /** Circumferential ball-to-ball angular pitch, rad (2π / N). */
  ballPitchRad: number;
}

/** Minimum surface-to-surface gap between neighbouring elements in a print-in-place bearing (two beads), mm. */
export const PRINT_ELEMENT_GAP_MM = 0.8;
/** Minimum rolling-element diameter for print-in-place balls and rollers, mm (§4 B9, §13 B14). */
export const PRINT_MIN_ELEMENT_D_MM = 3.0;

/** Largest number of elements of diameter `elemD` on pitch diameter `pitchD` keeping at least 0.8 mm between neighbours. */
export function maxPrintElements(pitchD: number, elemD: number): number {
  const ratio = (elemD + PRINT_ELEMENT_GAP_MM) / pitchD;
  if (!Number.isFinite(ratio) || ratio >= 1) return 0;
  return Math.floor(Math.PI / Math.asin(ratio));
}

function validateBearingClearance(variant: BearingVariant, clearance: number | undefined): number | { reason: string } {
  if (variant === "reference") {
    if (clearance !== undefined) {
      return { reason: "Reference bearings have zero radial clearance; clearance is for the print variant." };
    }
    return 0;
  }
  if (clearance === undefined) {
    return { reason: "Give a clearance: the fit coupon sets the print default (milestone 6)." };
  }
  if (!Number.isFinite(clearance) || clearance < 0.05 || clearance > 0.5) {
    return { reason: "Bearing clearance must be between 0.05 and 0.5 mm." };
  }
  return clearance;
}

function minRingWall(variant: BearingVariant): number {
  return variant === "print" ? 0.35 : 0.2;
}

/** Resolve and validate bearing parameters, matching `crates/lime-model-occt/src/tree/part.rs` exactly. */
export function resolveBearing(input: BearingInput = {}): BearingParams | { reason: string } {
  const rollingStr = (input.rolling ?? "").trim() || "ball";
  if (rollingStr === "roller") return resolveRoller(input);
  if (rollingStr === "needle") return resolveNeedle(input);
  if (rollingStr !== "ball") {
    return { reason: "Bearing rolling element is ball, roller, or needle." };
  }
  if ((input.form ?? "").trim().length > 0) return { reason: "form is for roller and needle bearings." };
  if (input.elementLength !== undefined) return { reason: "elementLength is for roller and needle bearings." };
  const variantStr = (input.variant ?? "").trim() || "reference";
  if (variantStr !== "reference" && variantStr !== "print") {
    return { reason: "Bearing variant is reference or print." };
  }
  const variant: BearingVariant = variantStr;
  const isPrint = variant === "print";
  const clearanceRes = validateBearingClearance(variant, input.clearance);
  if (typeof clearanceRes !== "number") return clearanceRes;
  const clearance = clearanceRes;
  const shieldsStr = (input.shields ?? "").trim() || "none";
  if (shieldsStr !== "none" && shieldsStr !== "both") {
    return { reason: "Bearing shields are none or both." };
  }
  if (isPrint && shieldsStr !== "none") {
    return { reason: "Shields are not printed on print-in-place bearings." };
  }
  if (isPrint && input.cage === true) {
    return { reason: "Cages are not printed on print-in-place bearings." };
  }
  const shields: BearingShields = shieldsStr;
  const cage = isPrint ? false : (input.cage ?? true);
  const phase = input.phase ?? 0;
  if (!Number.isFinite(phase)) {
    return { reason: "Bearing phase must be a finite angle in degrees." };
  }

  const rawNom = (input.nominal ?? "").trim() || DEFAULT_BEARING_NAME;
  const isCustom = rawNom.toLowerCase() === "custom";
  const row = isCustom ? BEARING_TABLE[0]! : bearingRow(rawNom);
  if (!row) {
    if (rollerDesignation(rawNom)) return { reason: `${rawNom} is a cylindrical roller bearing: use rolling: roller.` };
    return { reason: `Unknown bearing size "${rawNom}". Pick a standard size (such as 608, 625, MR85, 6202) or custom.` };
  }

  const bore = input.bore !== undefined && input.bore > 0 ? input.bore : row.bore;
  const outer = input.diameter !== undefined && input.diameter > 0 ? input.diameter : row.outer;
  const defaultWidth = shields === "none" ? (row.openWidth ?? row.width) : row.width;
  const width = input.width !== undefined && input.width > 0 ? input.width : defaultWidth;

  if (!Number.isFinite(bore) || bore < 1 || bore > 300) {
    return { reason: "Bearing bore must be between 1 and 300 mm." };
  }
  if (!Number.isFinite(outer) || outer < bore + 2 - 1e-9 || outer > 500) {
    return { reason: `Bearing outer diameter must be at least ${(bore + 2).toFixed(1)} mm and at most 500 mm.` };
  }
  if (!Number.isFinite(width) || width < 1.5 || width > 200) {
    return { reason: "Bearing width must be between 1.5 and 200 mm." };
  }

  const radialSpan = (outer - bore) * 0.5;
  const hasCustomElemD = input.elementDiameter !== undefined && input.elementDiameter > 0;
  const elementDiameter = hasCustomElemD
    ? input.elementDiameter!
    : !isCustom && input.bore === undefined && input.diameter === undefined
      ? row.elementDiameter
      : derivedBallDiameter(bore, outer);

  if (!Number.isFinite(elementDiameter) || elementDiameter < 0.5) {
    return { reason: "Ball diameter must be at least 0.5 mm." };
  }
  if (isPrint && elementDiameter < PRINT_MIN_ELEMENT_D_MM - 1e-9) {
    return { reason: "Printed balls need a 3 mm element at least." };
  }
  const minWall = minRingWall(variant);
  if ((radialSpan - elementDiameter) * 0.5 - clearance < minWall - 1e-6) {
    const maxBall = Math.floor((radialSpan - 2 * (minWall + clearance)) * 1000) / 1000;
    return { reason: `Balls of ${elementDiameter.toFixed(3)} mm leave less than ${minWall} mm of ring wall: use at most ${maxBall.toFixed(3)} mm.` };
  }
  if (elementDiameter > width - 0.3 + 1e-6) {
    const maxBallW = Math.floor((width - 0.3) * 1000) / 1000;
    return { reason: `Balls of ${elementDiameter.toFixed(3)} mm exceed the ${width.toFixed(1)} mm width: use at most ${maxBallW.toFixed(3)} mm.` };
  }

  const pitchDiameter = (bore + outer) * 0.5;
  const maxElements = isPrint
    ? maxPrintElements(pitchDiameter, elementDiameter)
    : Math.max(3, Math.floor((Math.PI * pitchDiameter * 0.9) / elementDiameter));
  if (isPrint && maxElements < 3) {
    return { reason: `Fewer than 3 printed balls of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle with ${PRINT_ELEMENT_GAP_MM} mm spacing.` };
  }
  const rawCount =
    input.elementCount !== undefined && input.elementCount > 0
      ? input.elementCount
      : !isCustom && input.bore === undefined && input.diameter === undefined && !hasCustomElemD
        ? isPrint ? Math.min(row.elementCount, maxElements) : row.elementCount
        : isPrint
          ? maxElements
          : Math.max(6, Math.min(maxElements, Math.floor((maxElements * 2) / 3)));

  if (!Number.isFinite(rawCount) || Math.abs(rawCount - Math.round(rawCount)) > 1e-9) {
    return { reason: "Bearing ball count must be a whole number." };
  }
  const elementCount = Math.round(rawCount);
  if (elementCount < 3) {
    return { reason: "A ball bearing needs at least 3 balls." };
  }
  if (elementCount > maxElements) {
    if (isPrint) {
      return { reason: `At most ${maxElements} printed balls of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle with ${PRINT_ELEMENT_GAP_MM} mm spacing.` };
    }
    return { reason: `At most ${maxElements} balls of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle.` };
  }
  if (isPrint) {
    const rg = elementDiameter * 0.5 + clearance;
    const lipInset = 0.15 * elementDiameter;
    const halfW = width * 0.5;
    const rInSh = pitchDiameter * 0.5 - lipInset;
    const rOutSh = pitchDiameter * 0.5 + lipInset;
    const chamfer = Math.min(
      Math.max(0.1, Math.min(0.3, 0.04 * width)),
      (rInSh - bore * 0.5) * 0.2,
      (outer * 0.5 - rOutSh) * 0.2,
      width * 0.12,
    );
    const dz = Math.sqrt(Math.max(0.01, rg * rg - lipInset * lipInset));
    if (dz > halfW - chamfer - 0.08) {
      return { reason: `Printed balls of ${elementDiameter.toFixed(3)} mm with ${clearance.toFixed(2)} mm clearance leave no capturing lip in ${width.toFixed(1)} mm width.` };
    }
  }

  const matchesRow =
    !isCustom &&
    Math.abs(bore - row.bore) <= 1e-6 &&
    Math.abs(outer - row.outer) <= 1e-6 &&
    Math.abs(width - defaultWidth) <= 1e-6 &&
    elementCount === row.elementCount &&
    Math.abs(elementDiameter - row.elementDiameter) <= 1e-6;

  return {
    name: matchesRow ? row.name : "custom",
    rolling: "ball",
    bore,
    outer,
    width,
    variant,
    shields,
    cage,
    elementCount,
    elementDiameter,
    phase,
    source: matchesRow ? row.source : "derived",
    ...(isPrint ? { clearance } : {}),
  };
}

/** End play between a roller's end and each rib, mm (§13 B11). */
export const ROLLER_END_PLAY = 0.05;
/** The window cage's clearance around each roller, mm. */
export const ROLLER_CAGE_CLEARANCE = 0.05;

/** The thinnest rib a ring keeps beside the rollers, along the axis, mm. */
function rollerRibMin(rollerD: number): number {
  return Math.max(0.3, 0.1 * rollerD);
}

function isRollerForm(value: string): value is RollerForm {
  return (ROLLER_FORMS as readonly string[]).includes(value);
}

/** Resolve a cylindrical roller bearing, matching `build_roller_bearing` in `crates/lime-model-occt/src/tree/part.rs`. */
function resolveRoller(input: BearingInput): BearingParams | { reason: string } {
  const variantStr = (input.variant ?? "").trim() || "reference";
  if (variantStr !== "reference" && variantStr !== "print") return { reason: "Bearing variant is reference or print." };
  const variant: BearingVariant = variantStr;
  const isPrint = variant === "print";
  const clearanceRes = validateBearingClearance(variant, input.clearance);
  if (typeof clearanceRes !== "number") return clearanceRes;
  const clearance = clearanceRes;
  const shieldsStr = (input.shields ?? "").trim();
  if (shieldsStr.length > 0 && shieldsStr !== "none") {
    return { reason: isPrint ? "Shields are not printed on print-in-place bearings." : "Roller bearings have no shields here." };
  }
  if (isPrint && input.cage === true) return { reason: "Cages are not printed on print-in-place bearings." };
  const cage = isPrint ? false : (input.cage ?? true);
  const phase = input.phase ?? 0;
  if (!Number.isFinite(phase)) return { reason: "Bearing phase must be a finite angle in degrees." };
  const formText = (input.form ?? "").trim().toLowerCase();
  if (formText.length > 0 && !isRollerForm(formText)) return { reason: "A roller bearing's form is nu, nj, nup, or n." };
  const typedForm = formText.length > 0 ? (formText as RollerForm) : null;

  const rawNom = (input.nominal ?? "").trim() || "NU204";
  const isCustom = rawNom.toLowerCase() === "custom";
  const named = isCustom ? null : rollerDesignation(rawNom);
  const row = isCustom ? ROLLER_BEARING_TABLE[ROLLER_BEARING_TABLE.length - 1] : rollerRow(rawNom);
  if (!row) {
    return { reason: `Unknown roller bearing size "${rawNom}". Pick NU202, NU203 or NU204 (or their NJ, NUP and N forms) or custom.` };
  }
  if (named && typedForm && named.form !== typedForm) return { reason: `${rawNom} is form ${named.form}; form says ${typedForm}.` };
  const form: RollerForm = named?.form ?? typedForm ?? "nu";
  if (isPrint && form !== "nu") return { reason: "Only form nu prints: its V-grooves hold the rollers." };

  const bore = input.bore !== undefined && input.bore > 0 ? input.bore : row.bore;
  const outer = input.diameter !== undefined && input.diameter > 0 ? input.diameter : row.outer;
  const width = input.width !== undefined && input.width > 0 ? input.width : row.width;
  if (!Number.isFinite(bore) || bore < 1 || bore > 300) return { reason: "Bearing bore must be between 1 and 300 mm." };
  if (!Number.isFinite(outer) || outer < bore + 2 - 1e-9 || outer > 500) {
    return { reason: `Bearing outer diameter must be at least ${(bore + 2).toFixed(1)} mm and at most 500 mm.` };
  }
  if (!Number.isFinite(width) || width < 1.5 || width > 200) return { reason: "Bearing width must be between 1.5 and 200 mm." };

  const sizedByRow = !isCustom && input.bore === undefined && input.diameter === undefined;
  const typedD = input.elementDiameter !== undefined && input.elementDiameter > 0;
  const elementDiameter = typedD ? input.elementDiameter! : sizedByRow ? row.elementDiameter : Math.round(0.25 * (outer - bore) * 1000) / 1000;
  if (!Number.isFinite(elementDiameter) || elementDiameter < 0.5) return { reason: "Roller diameter must be at least 0.5 mm." };
  if (isPrint && elementDiameter < PRINT_MIN_ELEMENT_D_MM - 1e-9) {
    return { reason: "Printed rollers need a 3 mm element at least." };
  }
  // The pitch circle: where the catalogue's printed raceway puts it for a row sized from the table (the rollers touch
  // that raceway), else midway between bore and outer diameter.
  const printed = sizedByRow && !typedD && row.racewayDiameter !== undefined && (row.raceway === "E" || row.raceway === "F");
  const pitchDiameter = printed
    ? row.raceway === "E" ? row.racewayDiameter! - elementDiameter : row.racewayDiameter! + elementDiameter
    : (bore + outer) * 0.5;
  const minWall = minRingWall(variant);
  const wall = Math.min((pitchDiameter - elementDiameter - bore) * 0.5 - clearance, (outer - pitchDiameter - elementDiameter) * 0.5 - clearance);
  if (wall < minWall - 1e-6) {
    const maxD = Math.floor((Math.min(pitchDiameter - bore, outer - pitchDiameter) - 2 * (minWall + clearance)) * 1000) / 1000;
    return { reason: `Rollers of ${elementDiameter.toFixed(3)} mm leave less than ${minWall} mm of ring wall: use at most ${maxD.toFixed(3)} mm.` };
  }
  const elementLength = input.elementLength !== undefined
    ? input.elementLength
    : isPrint
      ? width
      : sizedByRow && !typedD ? (row.elementLength ?? row.elementDiameter) : elementDiameter;
  if (!Number.isFinite(elementLength) || elementLength < 0.5) return { reason: "Roller length must be at least 0.5 mm." };
  if (elementLength > 2.5 * elementDiameter + 1e-9) {
    return { reason: "A roller longer than 2.5 × its diameter is a needle: use rolling: needle." };
  }
  if (isPrint) {
    if (elementLength > width + 1e-9) {
      return { reason: `Printed rollers of ${elementLength.toFixed(3)} mm exceed the ${width.toFixed(1)} mm bearing width.` };
    }
  } else {
    const maxL = width - 2 * (rollerRibMin(elementDiameter) + ROLLER_END_PLAY);
    if (elementLength > maxL + 1e-9) {
      return { reason: `Rollers of ${elementLength.toFixed(3)} mm do not fit the ${width.toFixed(1)} mm width less its ribs and end play: use at most ${(Math.floor(maxL * 1000) / 1000).toFixed(3)} mm.` };
    }
  }

  const maxCount = isPrint
    ? maxPrintElements(pitchDiameter, elementDiameter)
    : cage
      ? Math.floor((Math.PI * pitchDiameter * 0.9) / elementDiameter)
      : Math.floor((Math.PI * pitchDiameter) / (elementDiameter + 0.02));
  if (isPrint && maxCount < 3) {
    return { reason: `Fewer than 3 printed rollers of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle with ${PRINT_ELEMENT_GAP_MM} mm spacing.` };
  }
  const rawCount = input.elementCount !== undefined && input.elementCount > 0
    ? input.elementCount
    : isPrint
      ? sizedByRow && !typedD ? Math.min(row.elementCount, maxCount) : maxCount
      : sizedByRow && !typedD
        ? row.elementCount
        : Math.min(Math.max(Math.floor((Math.PI * pitchDiameter * 0.8) / elementDiameter), 3), Math.max(maxCount, 3));
  if (!Number.isFinite(rawCount) || Math.abs(rawCount - Math.round(rawCount)) > 1e-9) {
    return { reason: "Bearing roller count must be a whole number." };
  }
  const elementCount = Math.round(rawCount);
  if (elementCount < 3) return { reason: "A roller bearing needs at least 3 rollers." };
  if (elementCount > maxCount) {
    if (isPrint) {
      return { reason: `At most ${maxCount} printed rollers of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle with ${PRINT_ELEMENT_GAP_MM} mm spacing.` };
    }
    return { reason: `At most ${maxCount} rollers of ${elementDiameter.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle ${cage ? "with a cage" : "without a cage"}.` };
  }
  if (isPrint) {
    const rollerR = elementDiameter * 0.5;
    const halfW = width * 0.5;
    const halfL = elementLength * 0.5;
    const minCone = Math.SQRT2 * clearance + 0.35;
    const maxCone = Math.min(0.65 * rollerR, halfL - 0.35);
    if (minCone > maxCone) {
      return { reason: `Printed rollers of ${elementDiameter.toFixed(3)} × ${elementLength.toFixed(3)} mm cannot form a capturing 45° V-groove at ${clearance.toFixed(2)} mm clearance.` };
    }
    const coneH = Math.max(minCone, Math.min(maxCone, 0.3 * elementDiameter));
    const halfCyl = halfL - coneH;
    const zGroove = halfCyl + (Math.SQRT2 - 1) * clearance;
    if (zGroove >= halfW - 0.1) {
      return { reason: `Printed rollers of ${elementDiameter.toFixed(3)} × ${elementLength.toFixed(3)} mm leave no V-groove lip in ${width.toFixed(1)} mm width.` };
    }
    const lipRun = halfW - zGroove;
    const rInLip = pitchDiameter * 0.5 - rollerR - clearance + lipRun;
    const rOutLip = pitchDiameter * 0.5 + rollerR + clearance - lipRun;
    if (rOutLip - rInLip < 0.4) {
      return { reason: "Print-in-place roller ring lips come too close together." };
    }
  }

  const matchesRow =
    !isCustom &&
    Math.abs(bore - row.bore) <= 1e-6 &&
    Math.abs(outer - row.outer) <= 1e-6 &&
    Math.abs(width - row.width) <= 1e-6 &&
    elementCount === row.elementCount &&
    Math.abs(elementDiameter - row.elementDiameter) <= 1e-6 &&
    Math.abs(elementLength - (row.elementLength ?? row.elementDiameter)) <= 1e-6;
  return {
    name: matchesRow ? `${form.toUpperCase()}${row.name}` : "custom",
    rolling: "roller",
    bore,
    outer,
    width,
    variant,
    shields: "none",
    cage,
    elementCount,
    elementDiameter,
    phase,
    source: matchesRow ? row.source : "derived",
    form,
    elementLength,
    pitchDiameter,
    ...(isPrint ? { clearance } : {}),
    ...(matchesRow && row.derived && row.derived.length > 0 ? { derived: row.derived } : {}),
  };
}

/** What a roller bearing's form does to the shaft along its axis (§13 B13); null for a ball bearing. */
export function bearingAxialLine(p: BearingParams): string | null {
  if (p.rolling === "ball") return null;
  if (p.form === "nj") return "Locates the shaft one way.";
  if (p.form === "nup") return "Locates the shaft both ways.";
  return "Floats along the shaft: locate the shaft with a ball bearing or a shoulder.";
}

/** The inner ring's largest radius (its land), which a seat's through bore clears: min(2·land + 1, D − 1). */
export function innerLandRadius(p: BearingParams): number {
  return p.rolling === "needle" ? needleLayout(p).innerLandR : p.rolling === "roller" ? rollerLayout(p).innerLandR : ringLayout(p).rInSh;
}

/** Exact ring profile dimensions matching `build_bearing` in `crates/lime-model-occt/src/tree/part.rs`. */
export interface RingLayout {
  rBore: number;
  rOut: number;
  pitchR: number;
  ballR: number;
  rg: number;
  rInBot: number;
  rOutBot: number;
  rGIn: number;
  rGOut: number;
  rInSh: number;
  rOutSh: number;
  dzIn: number;
  dzOut: number;
  chamfer: number;
  halfW: number;
}

export function ringLayout(p: BearingParams): RingLayout {
  const rBore = p.bore * 0.5;
  const rOut = p.outer * 0.5;
  const pitchR = (p.bore + p.outer) * 0.25;
  const ballR = p.elementDiameter * 0.5;
  const rg = 0.52 * p.elementDiameter;
  const rInBot = pitchR - ballR;
  const rOutBot = pitchR + ballR;
  const rGIn = rInBot + rg;
  const rGOut = rOutBot - rg;

  let rInSh = Math.min(rInBot + 0.2 * p.elementDiameter, pitchR - 0.15 * p.elementDiameter);
  let rOutSh = Math.max(rOutBot - 0.2 * p.elementDiameter, pitchR + 0.15 * p.elementDiameter);
  const halfW = p.width * 0.5;
  const chamfer = Math.min(
    Math.max(0.1, Math.min(0.3, 0.04 * p.width)),
    (rInSh - rBore) * 0.2,
    (rOut - rOutSh) * 0.2,
    p.width * 0.12,
  );
  const maxDz = Math.max(0.15, halfW - chamfer - 0.08);
  const drIn = Math.max(0, rGIn - rInSh);
  const dzIn = Math.min(maxDz, Math.sqrt(Math.max(0.01, rg * rg - drIn * drIn)));
  rInSh = rGIn - Math.sqrt(Math.max(0, rg * rg - dzIn * dzIn));

  const drOut = Math.max(0, rOutSh - rGOut);
  const dzOut = Math.min(maxDz, Math.sqrt(Math.max(0.01, rg * rg - drOut * drOut)));
  rOutSh = rGOut + Math.sqrt(Math.max(0, rg * rg - dzOut * dzOut));

  return { rBore, rOut, pitchR, ballR, rg, rInBot, rOutBot, rGIn, rGOut, rInSh, rOutSh, dzIn, dzOut, chamfer, halfW };
}

/** Precompute all exact geometric & epicyclic kinematic ratios/orders (§2 B4). */
export function bearingKinematics(p: BearingParams): BearingKinematics {
  const lay = ringLayout(p);
  const pitchDiameter = bearingPitchDiameter(p);
  const gamma = p.elementDiameter / pitchDiameter;
  const cageRatioInner = (1 - gamma) * 0.5;
  const cageRatioOuter = (1 + gamma) * 0.5;
  const ballSpinRatio = (pitchDiameter / (2 * p.elementDiameter)) * (1 - gamma * gamma);
  const maxBalls = Math.max(3, Math.floor((Math.PI * pitchDiameter * 0.9) / p.elementDiameter));

  return {
    pitchDiameter,
    pitchRadius: pitchDiameter * 0.5,
    ballRadius: lay.ballR,
    grooveRadius: lay.rg,
    innerGrooveBotR: lay.rInBot,
    outerGrooveBotR: lay.rOutBot,
    innerShoulderR: lay.rInSh,
    outerShoulderR: lay.rOutSh,
    gamma,
    cageRatioInner,
    cageRatioOuter,
    ballSpinRatio,
    ftfOrder: cageRatioInner,
    bpfoOrder: (p.elementCount * (1 - gamma)) * 0.5,
    bpfiOrder: (p.elementCount * (1 + gamma)) * 0.5,
    bsfOrder: ballSpinRatio,
    maxBalls,
    ballPitchRad: (2 * Math.PI) / p.elementCount,
  };
}

/** Characteristic bearing defect / pass frequencies (Hz) at given inner & outer angular speeds (rad/s). */
export interface BearingFrequencies {
  ftfHz: number;
  bpfoHz: number;
  bpfiHz: number;
  bsfHz: number;
  cageOmega: number;
  ballSpinOmega: number;
}

export function bearingFrequencies(
  params: BearingParams,
  kin: BearingKinematics,
  innerOmegaRadS: number,
  outerOmegaRadS: number,
): BearingFrequencies {
  const cageOmega = kin.cageRatioInner * innerOmegaRadS + kin.cageRatioOuter * outerOmegaRadS;
  const ballSpinOmega = kin.ballSpinRatio * (outerOmegaRadS - innerOmegaRadS);
  const inv2Pi = 1 / (2 * Math.PI);
  return {
    ftfHz: Math.abs(cageOmega) * inv2Pi,
    bpfoHz: params.elementCount * Math.abs(cageOmega - outerOmegaRadS) * inv2Pi,
    bpfiHz: params.elementCount * Math.abs(innerOmegaRadS - cageOmega) * inv2Pi,
    bsfHz: Math.abs(ballSpinOmega) * inv2Pi,
    cageOmega,
    ballSpinOmega,
  };
}

/**
 * Exact revolved-ring procedural mesh builder (closed, outward-facing triangles).
 * Profile is a closed CCW loop of (r, z) points in the (r, z) half-plane.
 */
function buildRevolvedMesh(profile: readonly [number, number][], radialSegments: number): Float32Array {
  const m = profile.length;
  const out = new Float32Array(m * radialSegments * 18);
  const cos = new Float64Array(radialSegments + 1);
  const sin = new Float64Array(radialSegments + 1);
  for (let i = 0; i <= radialSegments; i++) {
    const a = (i / radialSegments) * Math.PI * 2;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  let ptr = 0;
  for (let i = 0; i < radialSegments; i++) {
    const c0 = cos[i]!, s0 = sin[i]!;
    const c1 = cos[i + 1]!, s1 = sin[i + 1]!;
    for (let j = 0; j < m; j++) {
      const [r0, z0] = profile[j]!;
      const [r1, z1] = profile[(j + 1) % m]!;
      const x00 = r0 * c0, y00 = r0 * s0;
      const x01 = r0 * c1, y01 = r0 * s1;
      const x10 = r1 * c0, y10 = r1 * s0;
      const x11 = r1 * c1, y11 = r1 * s1;
      out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z0;
      out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z0;
      out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z1;
      out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z0;
      out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z1;
      out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z1;
    }
  }
  return out;
}

function innerRaceProfile(p: BearingParams, lay: RingLayout, grooveSteps = 10): [number, number][] {
  const zMid = lay.halfW;
  const aMax = Math.asin(Math.min(1, lay.dzIn / lay.rg));
  const pts: [number, number][] = [
    [lay.rBore + lay.chamfer, 0],
    [lay.rInSh - lay.chamfer, 0],
    [lay.rInSh, lay.chamfer],
  ];
  for (let i = 0; i <= grooveSteps; i++) {
    const a = -aMax + (2 * aMax * i) / grooveSteps;
    pts.push([lay.rGIn - lay.rg * Math.cos(a), zMid + lay.rg * Math.sin(a)]);
  }
  pts.push(
    [lay.rInSh, p.width - lay.chamfer],
    [lay.rInSh - lay.chamfer, p.width],
    [lay.rBore + lay.chamfer, p.width],
    [lay.rBore, p.width - lay.chamfer],
    [lay.rBore, lay.chamfer],
  );
  return pts;
}

function outerRaceProfile(p: BearingParams, lay: RingLayout, grooveSteps = 10): [number, number][] {
  const zMid = lay.halfW;
  const aMax = Math.asin(Math.min(1, lay.dzOut / lay.rg));
  const pts: [number, number][] = [
    [lay.rOutSh + lay.chamfer, 0],
    [lay.rOut - lay.chamfer, 0],
    [lay.rOut, lay.chamfer],
    [lay.rOut, p.width - lay.chamfer],
    [lay.rOut - lay.chamfer, p.width],
    [lay.rOutSh + lay.chamfer, p.width],
    [lay.rOutSh, p.width - lay.chamfer],
  ];
  for (let i = 0; i <= grooveSteps; i++) {
    const a = aMax - (2 * aMax * i) / grooveSteps;
    pts.push([lay.rGOut + lay.rg * Math.cos(a), zMid + lay.rg * Math.sin(a)]);
  }
  pts.push([lay.rOutSh, lay.chamfer]);
  return pts;
}

function buildSphereMesh(r: number, lonSegs = 20, latSegs = 12): Float32Array {
  const out = new Float32Array(lonSegs * (latSegs - 1) * 18);
  let ptr = 0;
  for (let lat = 0; lat < latSegs; lat++) {
    const theta0 = (lat / latSegs) * Math.PI;
    const theta1 = ((lat + 1) / latSegs) * Math.PI;
    const sin0 = Math.sin(theta0), cos0 = Math.cos(theta0);
    const sin1 = Math.sin(theta1), cos1 = Math.cos(theta1);
    for (let lon = 0; lon < lonSegs; lon++) {
      const phi0 = (lon / lonSegs) * Math.PI * 2;
      const phi1 = ((lon + 1) / lonSegs) * Math.PI * 2;
      const c0 = Math.cos(phi0), s0 = Math.sin(phi0);
      const c1 = Math.cos(phi1), s1 = Math.sin(phi1);
      const x00 = r * sin0 * c0, y00 = r * sin0 * s0, z00 = r * cos0;
      const x01 = r * sin0 * c1, y01 = r * sin0 * s1, z01 = r * cos0;
      const x10 = r * sin1 * c0, y10 = r * sin1 * s0, z10 = r * cos1;
      const x11 = r * sin1 * c1, y11 = r * sin1 * s1, z11 = r * cos1;
      if (lat > 0) {
        out[ptr++] = x00; out[ptr++] = y00; out[ptr++] = z00;
        out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z10;
        out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z01;
      }
      if (lat < latSegs - 1) {
        out[ptr++] = x01; out[ptr++] = y01; out[ptr++] = z01;
        out[ptr++] = x10; out[ptr++] = y10; out[ptr++] = z10;
        out[ptr++] = x11; out[ptr++] = y11; out[ptr++] = z11;
      }
    }
  }
  return out.subarray(0, ptr);
}

/** Exact crown cage dimensions matching `bearing_cage_layout` in `crates/lime-model-occt/src/tree/part.rs`. */
export interface CageLayout {
  rIn: number;
  rOut: number;
  zLo: number;
  zHi: number;
  pocketR: number;
}

export function cageLayout(p: BearingParams, lay: RingLayout = ringLayout(p)): CageLayout | null {
  if (lay.rOutSh - lay.rInSh <= 0.3) return null;
  const shieldT = Math.max(0.2, Math.min(0.5, 0.06 * p.width));
  const cageT = Math.min(Math.max(0.18, Math.min(0.7, 0.16 * p.elementDiameter)), (lay.rOutSh - lay.rInSh) * 0.45);
  const pocketR = lay.ballR + 0.05;
  const hasShields = p.shields === "both";
  const maxZ = lay.halfW - (hasShields ? shieldT + 0.08 : 0.08);
  const crownExtra = Math.max(0.2, Math.min(0.45, 0.08 * p.elementDiameter));
  const zHi = Math.min(pocketR + crownExtra, maxZ);
  const zLo = Math.max(-0.3 * p.elementDiameter, -maxZ);
  if (zHi > pocketR + 0.08 && cageT > 0.15) {
    return {
      rIn: lay.pitchR - cageT * 0.5,
      rOut: lay.pitchR + cageT * 0.5,
      zLo,
      zHi,
      pocketR,
    };
  }
  return null;
}

function buildCrownCageMesh(p: BearingParams, lay: RingLayout, cl: CageLayout, ringSegs: number): Float32Array {
  const zMid = lay.halfW;
  // 1. Unbroken crown ring above the ball pockets (zMid + pocketR .. zMid + zHi)
  const crown = buildRevolvedMesh(
    [
      [cl.rIn, zMid + cl.pocketR],
      [cl.rOut, zMid + cl.pocketR],
      [cl.rOut, zMid + cl.zHi],
      [cl.rIn, zMid + cl.zHi],
    ],
    ringSegs,
  );
  // 2. N prongs between adjacent ball pockets (zMid + zLo .. zMid + pocketR)
  const phaseRad = (p.phase * Math.PI) / 180;
  const pitchRad = (2 * Math.PI) / p.elementCount;
  const halfPocketAngle = Math.asin(Math.min(0.95, cl.pocketR / lay.pitchR));
  const prongSpan = pitchRad - 2 * halfPocketAngle;
  if (prongSpan <= 0.02) return crown;

  const subSegs = 3;
  const z0 = zMid + cl.zLo;
  const z1 = zMid + cl.pocketR;
  const tris: number[] = [];
  const pushQuad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number]) => {
    tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    tris.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  };
  const pt = (r: number, ang: number, z: number): [number, number, number] => [r * Math.cos(ang), r * Math.sin(ang), z];

  for (let i = 0; i < p.elementCount; i++) {
    const aStart = phaseRad + i * pitchRad + halfPocketAngle;
    const aEnd = phaseRad + (i + 1) * pitchRad - halfPocketAngle;
    for (let s = 0; s < subSegs; s++) {
      const t0 = aStart + (prongSpan * s) / subSegs;
      const t1 = aStart + (prongSpan * (s + 1)) / subSegs;
      // Outer cylindrical wall
      pushQuad(pt(cl.rOut, t0, z0), pt(cl.rOut, t1, z0), pt(cl.rOut, t1, z1), pt(cl.rOut, t0, z1));
      // Inner cylindrical wall
      pushQuad(pt(cl.rIn, t1, z0), pt(cl.rIn, t0, z0), pt(cl.rIn, t0, z1), pt(cl.rIn, t1, z1));
      // Bottom face
      pushQuad(pt(cl.rIn, t0, z0), pt(cl.rIn, t1, z0), pt(cl.rOut, t1, z0), pt(cl.rOut, t0, z0));
    }
    // Two pocket-side end walls
    pushQuad(pt(cl.rIn, aStart, z0), pt(cl.rOut, aStart, z0), pt(cl.rOut, aStart, z1), pt(cl.rIn, aStart, z1));
    pushQuad(pt(cl.rOut, aEnd, z0), pt(cl.rIn, aEnd, z0), pt(cl.rIn, aEnd, z1), pt(cl.rOut, aEnd, z1));
  }
  const out = new Float32Array(crown.length + tris.length);
  out.set(crown, 0);
  out.set(tris, crown.length);
  return out;
}

/** Component triangle soups matching `build_bearing` in the OCCT kernel within chord tolerance. */
export interface BearingComponentMeshes {
  innerRace: Float32Array;
  outerRace: Float32Array;
  ball: Float32Array;
  shields: Float32Array | null;
  cage: Float32Array | null;
  /** The nup roller bearing's loose rib washer. */
  washer?: Float32Array | null;
}

export function bearingComponentMeshes(p: BearingParams, coarse = false): BearingComponentMeshes {
  if (p.rolling !== "ball") return rollerComponentMeshes(p, coarse);
  const lay = ringLayout(p);
  const ringSegs = coarse ? 36 : 64;
  const grooveSegs = coarse ? 6 : 10;
  const innerRace = buildRevolvedMesh(innerRaceProfile(p, lay, grooveSegs), ringSegs);
  const outerRace = buildRevolvedMesh(outerRaceProfile(p, lay, grooveSegs), ringSegs);
  const ball = buildSphereMesh(lay.ballR, coarse ? 14 : 22, coarse ? 10 : 14);
  let shields: Float32Array | null = null;
  if (p.shields === "both" && lay.rOutSh - lay.rInSh > 0.25) {
    const shieldT = Math.max(0.2, Math.min(0.5, 0.06 * p.width));
    const rIn = lay.rInSh + 0.05;
    const rOut = lay.rOutSh - 0.05;
    const s0 = buildRevolvedMesh([[rIn, 0], [rOut, 0], [rOut, shieldT], [rIn, shieldT]], ringSegs);
    const s1 = buildRevolvedMesh([[rIn, p.width - shieldT], [rOut, p.width - shieldT], [rOut, p.width], [rIn, p.width]], ringSegs);
    shields = new Float32Array(s0.length + s1.length);
    shields.set(s0, 0);
    shields.set(s1, s0.length);
  }
  const cl = p.cage ? cageLayout(p, lay) : null;
  const cage = cl ? buildCrownCageMesh(p, lay, cl, ringSegs) : null;
  return { innerRace, outerRace, ball, shields, cage };
}

/** Combined triangle soup for the Model ghost preview (never asks the engine). */
export function bearingGhostMesh(p: BearingParams, coarse = false): Float32Array {
  const lay = p.rolling === "needle" ? needleLayout(p) : p.rolling === "roller" ? rollerLayout(p) : ringLayout(p);
  const comps = bearingComponentMeshes(p, coarse);
  const totalLen =
    comps.innerRace.length +
    comps.outerRace.length +
    comps.ball.length * p.elementCount +
    (comps.shields ? comps.shields.length : 0) +
    (comps.washer ? comps.washer.length : 0) +
    (comps.cage ? comps.cage.length : 0);
  const out = new Float32Array(totalLen);
  let off = 0;
  out.set(comps.innerRace, off);
  off += comps.innerRace.length;
  out.set(comps.outerRace, off);
  off += comps.outerRace.length;
  if (comps.shields) {
    out.set(comps.shields, off);
    off += comps.shields.length;
  }
  if (comps.washer) {
    out.set(comps.washer, off);
    off += comps.washer.length;
  }
  if (comps.cage) {
    out.set(comps.cage, off);
    off += comps.cage.length;
  }
  const phaseRad = (p.phase * Math.PI) / 180;
  const pitchRad = (2 * Math.PI) / p.elementCount;
  const zMid = lay.halfW;
  for (let i = 0; i < p.elementCount; i++) {
    const phi = phaseRad + i * pitchRad;
    const cx = lay.pitchR * Math.cos(phi);
    const cy = lay.pitchR * Math.sin(phi);
    const b = comps.ball;
    for (let k = 0; k < b.length; k += 3) {
      out[off++] = b[k]! + cx;
      out[off++] = b[k + 1]! + cy;
      out[off++] = b[k + 2]! + zMid;
    }
  }
  return out;
}

/** Exact roller ring, rib and roller layout matching `roller_layout` in `crates/lime-model-occt/src/tree/part.rs`. */
export interface RollerLayout {
  rBore: number;
  rOut: number;
  pitchR: number;
  rollerR: number;
  halfL: number;
  corner: number;
  /** Inner raceway radius F/2 = (Dm − Dw)/2. */
  raceIn: number;
  /** Outer raceway radius E/2 = (Dm + Dw)/2. */
  raceOut: number;
  ribH: number;
  /** Where the ribs start, from the mid-plane: Lw/2 plus the end play. */
  zRace: number;
  chamfer: number;
  halfW: number;
  outerRibs: number;
  innerRibs: number;
  washer: boolean;
  innerLandR: number;
}

export function rollerLayout(p: BearingParams): RollerLayout {
  const form = p.form ?? "nu";
  const rBore = p.bore * 0.5;
  const rOut = p.outer * 0.5;
  const pitchR = bearingPitchDiameter(p) * 0.5;
  const rollerR = p.elementDiameter * 0.5;
  const raceIn = pitchR - rollerR;
  const raceOut = pitchR + rollerR;
  const halfW = p.width * 0.5;
  const halfL = (p.elementLength ?? p.elementDiameter) * 0.5;
  const zRace = halfL + ROLLER_END_PLAY;
  const chamfer = Math.min(
    Math.max(0.1, Math.min(0.3, 0.04 * p.width)),
    (raceIn - rBore) * 0.2,
    (rOut - raceOut) * 0.2,
    (halfW - zRace) * 0.5,
  );
  const ribH = 0.25 * p.elementDiameter;
  const outerRibs = form === "n" ? 0 : 2;
  const innerRibs = form === "nu" ? 0 : form === "n" ? 2 : 1;
  const washer = form === "nup";
  const innerLandR = innerRibs > 0 || washer ? raceIn + ribH : raceIn;
  return { rBore, rOut, pitchR, rollerR, halfL, corner: 0.1 * p.elementDiameter, raceIn, raceOut, ribH, zRace, chamfer, halfW, outerRibs, innerRibs, washer, innerLandR };
}

/** The window cage matching `roller_cage_layout`: a tube 0.3·Dw thick on the pitch circle, one window per roller. */
export interface RollerCageLayout {
  rIn: number;
  rOut: number;
  zHalf: number;
  windowR: number;
  windowHalfL: number;
}

export function rollerCageLayout(lay: RollerLayout): RollerCageLayout {
  const t = 0.3 * 2 * lay.rollerR;
  const windowHalfL = lay.halfL + ROLLER_CAGE_CLEARANCE;
  const sideRoom = lay.halfW - windowHalfL;
  return {
    rIn: lay.pitchR - t * 0.5,
    rOut: lay.pitchR + t * 0.5,
    zHalf: lay.halfW - Math.min(0.1, sideRoom / 3),
    windowR: lay.rollerR + ROLLER_CAGE_CLEARANCE,
    windowHalfL,
  };
}

/** The outer ring's (r, z) profile, z from the base (z = 0), as `roller_outer_profile`. */
export function rollerOuterProfile(lay: RollerLayout): [number, number][] {
  const { halfW: hw, chamfer: c } = lay;
  const pts: [number, number][] = lay.outerRibs === 2
    ? [
        [lay.raceOut - lay.ribH, -hw], [lay.rOut - c, -hw], [lay.rOut, -hw + c], [lay.rOut, hw - c], [lay.rOut - c, hw],
        [lay.raceOut - lay.ribH, hw], [lay.raceOut - lay.ribH, lay.zRace], [lay.raceOut, lay.zRace], [lay.raceOut, -lay.zRace],
        [lay.raceOut - lay.ribH, -lay.zRace],
      ]
    : [[lay.raceOut, -hw], [lay.rOut - c, -hw], [lay.rOut, -hw + c], [lay.rOut, hw - c], [lay.rOut - c, hw], [lay.raceOut, hw]];
  return pts.map(([r, z]) => [r, z + hw]);
}

/** The inner ring's (r, z) profile, z from the base, as `roller_inner_profile`. */
export function rollerInnerProfile(lay: RollerLayout): [number, number][] {
  const { halfW: hw, chamfer: c } = lay;
  const rib = lay.raceIn + lay.ribH;
  const top = lay.washer ? lay.zRace : hw;
  const pts: [number, number][] = [[lay.rBore + c, -hw]];
  if (lay.innerRibs >= 1) pts.push([rib, -hw], [rib, -lay.zRace], [lay.raceIn, -lay.zRace]);
  else pts.push([lay.raceIn, -hw]);
  if (lay.innerRibs === 2) pts.push([lay.raceIn, lay.zRace], [rib, lay.zRace], [rib, hw]);
  else pts.push([lay.raceIn, top]);
  pts.push([lay.rBore + c, top], [lay.rBore, top - c], [lay.rBore, -hw + c]);
  return pts.map(([r, z]) => [r, z + hw]);
}

/** The nup loose rib washer's (r, z) profile, z from the base, as `roller_washer_profile`. */
export function rollerWasherProfile(lay: RollerLayout): [number, number][] {
  const c = lay.chamfer;
  const rib = lay.raceIn + lay.ribH;
  const pts: [number, number][] = [[lay.rBore, lay.zRace], [rib, lay.zRace], [rib, lay.halfW], [lay.rBore + c, lay.halfW], [lay.rBore, lay.halfW - c]];
  return pts.map(([r, z]) => [r, z + lay.halfW]);
}

/** One roller about its own axis, centred on z = 0, with the corner radius at both ends. */
function rollerProfile(lay: RollerLayout, arcSteps: number): [number, number][] {
  const { rollerR: rr, halfL: hl, corner: rho } = lay;
  const pts: [number, number][] = [[0, -hl], [rr - rho, -hl]];
  for (let i = 1; i < arcSteps; i++) {
    const a = -Math.PI / 2 + (Math.PI / 2) * (i / arcSteps);
    pts.push([rr - rho + rho * Math.cos(a), -hl + rho + rho * Math.sin(a)]);
  }
  pts.push([rr, -hl + rho], [rr, hl - rho]);
  for (let i = 1; i < arcSteps; i++) {
    const a = (Math.PI / 2) * (i / arcSteps);
    pts.push([rr - rho + rho * Math.cos(a), hl - rho + rho * Math.sin(a)]);
  }
  pts.push([rr - rho, hl], [0, hl]);
  return pts;
}

/** Angle from a window's centre to where its grown circle crosses radius r (law of cosines). */
function windowHalfAngle(r: number, pitchR: number, windowR: number): number {
  const c = (r * r + pitchR * pitchR - windowR * windowR) / (2 * r * pitchR);
  return Math.acos(Math.max(-1, Math.min(1, c)));
}

/** The window cage's ghost: two side rings and a bar between each pair of windows. */
function buildWindowCageMesh(p: BearingParams, lay: RollerLayout, cl: RollerCageLayout, ringSegs: number): Float32Array {
  const zMid = lay.halfW;
  const low = buildRevolvedMesh([[cl.rIn, zMid - cl.zHalf], [cl.rOut, zMid - cl.zHalf], [cl.rOut, zMid - cl.windowHalfL], [cl.rIn, zMid - cl.windowHalfL]], ringSegs);
  const high = buildRevolvedMesh([[cl.rIn, zMid + cl.windowHalfL], [cl.rOut, zMid + cl.windowHalfL], [cl.rOut, zMid + cl.zHalf], [cl.rIn, zMid + cl.zHalf]], ringSegs);
  const tris: number[] = [];
  const pushQuad = (a: number[], b: number[], c: number[], d: number[]) => {
    tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  const pt = (r: number, ang: number, z: number) => [r * Math.cos(ang), r * Math.sin(ang), z];
  const z0 = zMid - cl.windowHalfL;
  const z1 = zMid + cl.windowHalfL;
  const phaseRad = (p.phase * Math.PI) / 180;
  const pitchRad = (2 * Math.PI) / p.elementCount;
  const aIn = windowHalfAngle(cl.rIn, lay.pitchR, cl.windowR);
  const aOut = windowHalfAngle(cl.rOut, lay.pitchR, cl.windowR);
  const subSegs = 3;
  for (let i = 0; i < p.elementCount; i++) {
    const base = phaseRad + i * pitchRad;
    const inS = base + aIn, inE = base + pitchRad - aIn;
    const outS = base + aOut, outE = base + pitchRad - aOut;
    if (inE - inS <= 1e-4 || outE - outS <= 1e-4) continue;
    for (let s = 0; s < subSegs; s++) {
      const i0 = inS + ((inE - inS) * s) / subSegs, i1 = inS + ((inE - inS) * (s + 1)) / subSegs;
      const o0 = outS + ((outE - outS) * s) / subSegs, o1 = outS + ((outE - outS) * (s + 1)) / subSegs;
      pushQuad(pt(cl.rOut, o0, z0), pt(cl.rOut, o1, z0), pt(cl.rOut, o1, z1), pt(cl.rOut, o0, z1));
      pushQuad(pt(cl.rIn, i1, z0), pt(cl.rIn, i0, z0), pt(cl.rIn, i0, z1), pt(cl.rIn, i1, z1));
    }
    pushQuad(pt(cl.rIn, inS, z0), pt(cl.rOut, outS, z0), pt(cl.rOut, outS, z1), pt(cl.rIn, inS, z1));
    pushQuad(pt(cl.rOut, outE, z0), pt(cl.rIn, inE, z0), pt(cl.rIn, inE, z1), pt(cl.rOut, outE, z1));
  }
  const out = new Float32Array(low.length + high.length + tris.length);
  out.set(low, 0);
  out.set(high, low.length);
  out.set(tris, low.length + high.length);
  return out;
}

function rollerComponentMeshes(p: BearingParams, coarse: boolean): BearingComponentMeshes {
  const lay = p.rolling === "needle" ? needleLayout(p) : rollerLayout(p);
  const ringSegs = coarse ? 36 : 64;
  const innerRace = p.rolling === "needle" && p.form !== "na" ? new Float32Array() : buildRevolvedMesh(rollerInnerProfile(lay), ringSegs);
  const outerRace = buildRevolvedMesh(rollerOuterProfile(lay), ringSegs);
  const washer = lay.washer ? buildRevolvedMesh(rollerWasherProfile(lay), ringSegs) : null;
  const ball = buildRevolvedMesh(rollerProfile(lay, coarse ? 2 : 4), coarse ? 16 : 24);
  const cage = p.cage ? buildWindowCageMesh(p, lay, rollerCageLayout(lay), ringSegs) : null;
  return { innerRace, outerRace, ball, shields: null, cage, washer };
}



/** Needle rows share one NA row between its NA and RNA designations. */
export const NEEDLE_BEARING_TABLE: readonly BearingRow[] = ALL_BEARING_ROWS.filter(row => row.rolling === "needle");
export function needleDesignation(name: string | undefined): { form: NeedleForm; size: string } | null {
  const match = /^(HK|RNA|NA)([0-9]+)$/i.exec((name ?? "").trim());
  return match ? { form: match[1]!.toLowerCase() as NeedleForm, size: match[2]! } : null;
}
export function needleRow(name: string | undefined): BearingRow | undefined {
  const named = needleDesignation(name);
  const key = named ? `${named.form === "hk" ? "HK" : "NA"}${named.size}` : (name ?? "").trim().toUpperCase();
  return NEEDLE_BEARING_TABLE.find(row => row.name === key);
}
/** ISO 3096:2018 table 2 preferred diameters, mm. */
export function derivedNeedleDiameter(available: number): number {
  return [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6].filter(d => d <= available + 1e-9).at(-1) ?? 0;
}
export function defaultBearingSeatFit(p: Pick<BearingParams, "rolling" | "form">): "press" | "sliding" {
  return p.rolling === "needle" && p.form === "hk" ? "press" : "sliding";
}
function resolveNeedle(input: BearingInput): BearingParams | { reason: string } {
  const fail = (reason: string) => ({ reason });
  const variant = (input.variant ?? "").trim() || "reference";
  if (variant === "print") return fail("A printed needle is too thin to turn: use rolling: roller with variant: print.");
  if (variant !== "reference") return fail("Bearing variant is reference or print.");
  if (input.clearance !== undefined) return fail("Reference bearings have zero radial clearance; clearance is for the print variant.");
  if ((input.shields ?? "none").trim() && input.shields !== undefined && input.shields.trim() !== "none") return fail("Needle bearings have no shields here.");
  const typed = (input.form ?? "").trim().toLowerCase();
  if (typed && !(NEEDLE_FORMS as readonly string[]).includes(typed)) return fail("A needle bearing's form is hk, na, or rna.");
  const nominal = (input.nominal ?? "").trim() || (typed === "na" ? "NA4900" : typed === "rna" ? "RNA4900" : "HK0810");
  const custom = nominal.toLowerCase() === "custom";
  const named = custom ? null : needleDesignation(nominal);
  const row = custom ? needleRow(typed === "na" || typed === "rna" ? "NA4900" : "HK0810")! : needleRow(nominal);
  if (!row) return fail(`Unknown needle bearing size "${nominal}". Pick HK0810, NA4900, RNA4900 or custom.`);
  if (named && typed && named.form !== typed) return fail(`${nominal} is form ${named.form}; form says ${typed}.`);
  const form = ((named?.form ?? typed) || "hk") as NeedleForm;
  const bore = input.bore !== undefined && input.bore > 0 ? input.bore : form === "rna" ? row.racewayDiameter! : row.bore;
  const outer = input.diameter !== undefined && input.diameter > 0 ? input.diameter : row.outer;
  const width = input.width !== undefined && input.width > 0 ? input.width : row.width;
  const phase = input.phase ?? 0;
  if (!Number.isFinite(phase)) return fail("Bearing phase must be a finite angle in degrees.");
  if (!Number.isFinite(bore) || bore < 1 || bore > 300) return fail("Bearing bore must be between 1 and 300 mm.");
  if (!Number.isFinite(outer) || outer < bore + 2 - 1e-9 || outer > 500) return fail(`Bearing outer diameter must be at least ${(bore + 2).toFixed(1)} mm and at most 500 mm.`);
  if (!Number.isFinite(width) || width < 1.5 || width > 200) return fail("Bearing width must be between 1.5 and 200 mm.");
  const fromRow = !custom && input.bore === undefined && input.diameter === undefined;
  const fw = form !== "na" ? bore : fromRow ? row.racewayDiameter! : bore + row.racewayDiameter! - row.bore;
  const t = form === "hk" ? row.cupWall! : 1;
  const typedD = input.elementDiameter !== undefined && input.elementDiameter > 0;
  const dw = typedD ? input.elementDiameter! : fromRow ? row.elementDiameter : derivedNeedleDiameter((outer - fw) / 2 - t);
  if (!Number.isFinite(dw) || dw < 0.5) return fail("Needle diameter must be at least 0.5 mm.");
  const pitchDiameter = form === "na" && fromRow && row.raceway === "E" ? row.racewayDiameter! - dw : fw + dw;
  const wall = (outer - pitchDiameter - dw) / 2;
  if (form === "hk" && wall < 0.3 - 1e-6) return fail("A drawn cup needs at least 0.3 mm of cup wall.");
  if (wall < 0.2 - 1e-6 || (form === "na" && (pitchDiameter - dw - bore) / 2 < 0.2 - 1e-6)) return fail("A needle bearing needs at least 0.2 mm of ring wall.");
  const lw = input.elementLength ?? (fromRow && !typedD ? row.elementLength! : Math.floor((width - 2.4 * t + 1e-9) * 5) / 5);
  if (!Number.isFinite(lw) || lw < 2.5 * dw - 1e-9) return fail("A needle shorter than 2.5 × its diameter is a roller: use rolling: roller.");
  const maxL = width - 2 * (rollerRibMin(dw) + ROLLER_END_PLAY);
  if (lw > maxL + 1e-9) return fail(`Needles of ${lw.toFixed(3)} mm do not fit the ${width.toFixed(1)} mm width less its ribs and end play: use at most ${(Math.floor(maxL * 1000) / 1000).toFixed(3)} mm.`);
  const cage = input.cage ?? true;
  // Circumference is B11's upper bound. The chord also keeps adjacent full-complement
  // needles apart when a custom shaft is small compared with Dw.
  const maxFull = Math.min(Math.floor(Math.PI * pitchDiameter / (dw + 0.02)), Math.floor(Math.PI / Math.asin(Math.min(1, (dw + 0.02) / pitchDiameter))));
  const maxCount = cage ? Math.floor(Math.PI * pitchDiameter * 0.9 / dw) : maxFull;
  const count = input.elementCount ?? (!cage ? maxCount : fromRow && !typedD ? row.elementCount : Math.floor(Math.PI * pitchDiameter * 0.64 / dw));
  if (!Number.isFinite(count) || count !== Math.round(count)) return fail("Bearing needle count must be a whole number.");
  if (count < 3) return fail("A needle bearing needs at least 3 needles.");
  if (count > maxCount) return fail(`At most ${maxCount} needles of ${dw.toFixed(3)} mm fit on a ${pitchDiameter.toFixed(1)} mm pitch circle ${cage ? "with a cage" : "without a cage"}.`);
  const matches = !custom && fromRow && width === row.width && dw === row.elementDiameter && lw === row.elementLength && count === row.elementCount;
  return { name: matches ? form === "hk" ? row.name : `${form.toUpperCase()}${row.name.slice(2)}` : "custom", rolling: "needle", form,
    bore, outer, width, phase, cage, variant: "reference", shields: "none", elementCount: count, elementDiameter: dw, elementLength: lw,
    pitchDiameter, ...(form === "hk" ? { cupWall: wall } : {}), source: matches ? row.source : "derived", derived: matches ? row.derived : undefined };
}
/** Needle cup/machined ring and plain NA inner sleeve; shared window cage and rounded element. */
export function needleLayout(p: BearingParams): RollerLayout {
  const lay = rollerLayout({ ...p, form: "nu" });
  const outerWall = lay.rOut - lay.raceOut;
  lay.chamfer = Math.min(Math.max(0.1, Math.min(0.3, 0.04 * p.width)), outerWall * 0.2,
    p.form === "na" ? (lay.raceIn - lay.rBore) * 0.2 : outerWall * 0.2, (lay.halfW - lay.zRace) * 0.5);
  lay.innerLandR = lay.raceIn;
  return lay;
}
