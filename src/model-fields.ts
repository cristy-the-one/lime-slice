/**
 * Which field of the tool card holds which number of a primitive, a gear or a part, and what it opens on. The card fills
 * a fresh kind from these rows, reads the op it sends through them, and an edited step comes back the same way.
 */
import type { PartKind } from "./model-part.ts";
import type { PrimitiveKind, PrimitiveSpec } from "./model-primitive.ts";

/** A number of the spec (an index is into `size`), its field, and what it opens on. With no third entry a new kind leaves the field alone. */
export type FieldRow = readonly [key: keyof PrimitiveSpec | 0 | 1 | 2, id: string, opens?: number];

const HEIGHT: FieldRow = ["height", "modelHeight"];
const RADIUS: FieldRow = ["radius", "modelRadius"];
const BOX: readonly FieldRow[] = [[0, "modelDx"], [1, "modelDy"], [2, "modelDz"]];

/** The gear's numbers under the ones every gear has. A gear sends one only when it is not what the engine assumes. */
export const GEAR_ROWS = {
  pressureDeg: ["pressureDeg", "modelGearPressure", 20],
  backlash: ["backlash", "modelGearBacklash", 0.1],
  profileShift: ["profileShift", "modelGearShift", 0],
  phaseDeg: ["phaseDeg", "modelGearPhase", 0],
  bore: ["bore", "modelGearBore", 0],
  boreFlat: ["boreFlat", "modelGearBoreFlat", 0],
  hubDiameter: ["hubDiameter", "modelGearHub", 0],
  hubHeight: ["hubHeight", "modelGearHubH", 0],
  rim: ["rim", "modelGearRim", 0],
  back: ["back", "modelGearBack", 0],
} as const satisfies Record<string, FieldRow>;

/** The size fields of each primitive, and only those, so a field another kind reads keeps its number. */
export const PRIMITIVE_ROWS: Record<Exclude<PrimitiveKind, "part">, readonly FieldRow[]> = {
  box: BOX,
  ellipsoid: BOX,
  wedge: [...BOX, ["topX", "modelTopX"]],
  cylinder: [RADIUS, HEIGHT],
  sphere: [RADIUS],
  cone: [RADIUS, ["topRadius", "modelTopR"], HEIGHT],
  torus: [RADIUS, ["tubeRadius", "modelTube"]],
  tube: [RADIUS, ["innerRadius", "modelInnerR"], HEIGHT],
  polygon: [["sides", "modelSides"], ["across", "modelAcross"], HEIGHT],
  gear: [HEIGHT, ["teeth", "modelGearTeeth"], ["module", "modelGearModule"], ...Object.values(GEAR_ROWS)],
};

const DIAMETER = "modelPartDiameter", LENGTH = "modelPartLength", BORE = "modelPartBore", ALLOWANCE = "modelPartAllowance";

/** The numbers of each part kind. A bearing's come from its catalogue row, a boss's and a V pulley's diameter from theirs. */
export const PART_ROWS: Record<PartKind, readonly FieldRow[]> = {
  nut: [["allowance", ALLOWANCE], ["height", "modelPartThick"]],
  washer: [["allowance", ALLOWANCE], ["height", "modelPartThick"]],
  socket: [["length", LENGTH, 25], ["headDiameter", "modelPartHeadD"], ["headHeight", "modelPartHeadH"], ["socketDepth", "modelPartSocket"]],
  hex: [["length", LENGTH, 20], ["height", "modelPartThick"]],
  spacer: [["diameter", DIAMETER, 10], ["bore", BORE, 4.2], ["height", LENGTH, 12]],
  shaft: [["diameter", DIAMETER, 8], ["height", LENGTH, 40], ["allowance", ALLOWANCE, 0.1]],
  collar: [["diameter", DIAMETER, 14], ["bore", BORE, 8], ["height", LENGTH, 6], ["setScrew", "modelPartScrew", 3]],
  gt2: [["teeth", "modelPartTeeth", 20], ["height", LENGTH, 6], ["bore", BORE, 5]],
  v: [["diameter", DIAMETER], ["grooves", "modelPartGrooves", 1], ["bore", BORE, 8]],
  spring: [["wire", "modelPartWire", 1], ["diameter", DIAMETER, 10], ["coils", "modelPartCoils", 6], ["rate", "modelPartRate", 0]],
  "heat-set": [["diameter", DIAMETER], ["height", LENGTH], ["taper", "modelPartTaper", 0], ["allowance", ALLOWANCE, 0]],
  plate: [[0, "modelPartWidth", 80], [1, "modelPartDepth", 60], [2, "modelPartGauge", 4], ["holes", "modelPartHoles", 4], ["pitchCircle", "modelPartPitch", 0], ["allowance", ALLOWANCE, 0.2]],
  bracket: [[0, "modelPartWidth", 40], [1, "modelPartDepth", 30], [2, "modelPartGauge", 3], ["holes", "modelPartHoles", 2], ["allowance", ALLOWANCE, 0.2]],
  bearing: [["allowance", ALLOWANCE, 0.1]],
};

/** `spec`'s numbers as field values. A size or a height of 0 is one the table gives, so it shows what the kind opens on. */
export function fieldsFrom(rows: readonly FieldRow[], spec: PrimitiveSpec): Record<string, number> {
  return Object.fromEntries(rows.map(([key, id, opens]) => {
    const stored = typeof key === "number" ? spec.size[key] : (spec[key] as number | undefined);
    const given = typeof key === "number" || key === "height" ? stored! > 0 || opens === undefined : stored !== undefined;
    return [id, given ? stored! : opens ?? 0];
  }));
}

/** A choice of the spec, its list on the card, and what it opens on. With no third entry a new kind leaves the list alone. */
export type ListRow = readonly [key: "nominal" | "fit" | "article" | "holeFor" | "section" | "ends" | "hand" | "rolling" | "variant" | "shields", id: string, opens?: string];

const NOMINAL: readonly ListRow[] = [["nominal", "modelPartNominal"]];
const HOLE_FOR: readonly ListRow[] = [["holeFor", "modelPartHoleFor", "M4"]];

/** The lists of each part kind. */
export const PART_LISTS: Partial<Record<PartKind, readonly ListRow[]>> = {
  nut: NOMINAL, socket: NOMINAL, hex: NOMINAL, washer: NOMINAL,
  shaft: [["fit", "modelShaftFit", "sliding"]],
  "heat-set": [["article", "modelPartArticle"]],
  plate: HOLE_FOR, bracket: HOLE_FOR,
  v: [["section", "modelPartSection", "SPZ"]],
  spring: [["ends", "modelPartEnds", "closed-ground"], ["hand", "modelPartHand", "right"]],
  bearing: [["rolling", "modelPartBearingType", "ball"], ["variant", "modelPartVariant", "reference"], ["shields", "modelPartShields", "none"]],
};
