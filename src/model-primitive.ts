/**
 * Primitive solids as data: the kinds the engine builds (`docs/step-modeler.md`), their numbers, their labels,
 * where a new solid's root sits in its own frame, and the ghost mesh the view draws while the numbers change.
 * The ghost never asks the engine: it is built here, from the sizes alone.
 */
import { formatMm } from "./model-plane.ts";
import { boreGhostOutline, gearGhostOutline, gearLabel, rackBack, rackGhostOutline, ringGhostOutline, ringRim, tipRadius, type GearFields } from "./model-gear.ts";
import { holeDiameter, isShaftFit, partLabel, resolvedPart, type PartFields, type PartSpec } from "./model-part.ts";
import { resolveSpring, springMesh } from "./model-spring.ts";
import { bearingGhostMesh, innerLandRadius, resolveBearing } from "./model-bearing.ts";

// Lives in ./model-space.ts, which loads with the app (the plate places solids with it), so it need not load this module.
export { turnCentre } from "./model-solid-op.ts";

type Vec3 = [number, number, number];

export type PrimitiveKind = "box" | "cylinder" | "sphere" | "ellipsoid" | "cone" | "torus" | "wedge" | "polygon" | "tube" | "gear" | "part";

/** Every primitive, in the order the picker lists them, with its name for a new object. */
export const PRIMITIVES: readonly { kind: PrimitiveKind; label: string }[] = [
  { kind: "box", label: "Box" },
  { kind: "cylinder", label: "Cylinder" },
  { kind: "sphere", label: "Sphere" },
  { kind: "ellipsoid", label: "Ellipsoid" },
  { kind: "cone", label: "Cone" },
  { kind: "torus", label: "Torus" },
  { kind: "wedge", label: "Wedge" },
  { kind: "polygon", label: "Polygon" },
  { kind: "tube", label: "Tube" },
  { kind: "gear", label: "Gear" },
  { kind: "part", label: "Part" },
];

export function isPrimitiveKind(value: unknown): value is PrimitiveKind {
  return PRIMITIVES.some((entry) => entry.kind === value);
}

/**
 * A primitive as the engine stores it, in millimetres, turned about its centre by `turn` degrees about X, then
 * Y, then Z. `size`, `radius`, and `height` are always there; the newer fields only on the kinds that read them.
 */
export interface PrimitiveSpec {
  primitive: PrimitiveKind;
  origin: Vec3;
  size: Vec3;
  radius: number;
  height: number;
  turn: Vec3;
  /** A cone's top radius. 0 is a point. */
  topRadius?: number;
  /** A torus's tube radius. `radius` is its ring, to the middle of the tube. */
  tubeRadius?: number;
  /** A tube's hole. `radius` is its outside. */
  innerRadius?: number;
  /** A wedge's top face, along X from `origin`. */
  topX?: number;
  /** A polygon prism's side count, 3 to 64. */
  sides?: number;
  /** A polygon prism's width across corners, or across flats with `flats`. */
  across?: number;
  flats?: boolean;
  /** A box's four edges along its own Z rounded to this radius, as a rounded pocket or boss cuts them. */
  cornerRadius?: number;
  // --- A gear (src/model-gear.ts): `height` is its thickness, `origin` its base centre. Only a gear carries these.
  teeth?: number;
  module?: number;
  pressureDeg?: number;
  backlash?: number;
  profileShift?: number;
  phaseDeg?: number;
  /** A gear's bore, a spacer's hole, or a collar's bore, mm. */
  bore?: number;
  boreShape?: GearFields["boreShape"];
  boreFlat?: number;
  hubDiameter?: number;
  hubHeight?: number;
  /** A ring gear, its teeth pointing in (docs/plan-gear-kinds.md, stage 2); `rim` its outside diameter. */
  internal?: boolean;
  rim?: number;
  /** A straight rack (stage 3) and its bar under the roots. */
  rack?: boolean;
  back?: number;
  // --- A part (src/model-part.ts). `height` 0 is a fastener's table row, or a fitting's default length.
  partKind?: PartFields["partKind"];
  nominal?: string;
  allowance?: number;
  length?: number;
  headDiameter?: number;
  headHeight?: number;
  socketDepth?: number;
  boreKind?: PartFields["boreKind"];
  diameter?: number;
  hollow?: boolean;
  fit?: PartFields["fit"];
  article?: string;
  taper?: number;
  setScrew?: number;
  holeFor?: string;
  holes?: number;
  pitchCircle?: number;
  section?: string;
  grooves?: number;
  wire?: number;
  coils?: number;
  ends?: PartFields["ends"];
  hand?: PartFields["hand"];
  freeLength?: number;
  printLength?: number;
  rate?: number;
  rolling?: PartFields["rolling"];
  form?: PartFields["form"];
  elementLength?: number;
  variant?: PartFields["variant"];
  shields?: PartFields["shields"];
  cage?: boolean;
  elementCount?: number;
  elementDiameter?: number;
  clearance?: number;
  phase?: number;
  seat?: PartFields["seat"];
}

/** A gear spec's gear numbers, or null for any other kind. */
export function gearOf(spec: PrimitiveSpec): GearFields | null {
  if (spec.primitive !== "gear") return null;
  const { teeth = 0, module = 0, pressureDeg, backlash, profileShift, phaseDeg, bore, boreShape, boreFlat, hubDiameter, hubHeight, internal, rim, rack, back } = spec;
  return { teeth, module, pressureDeg, backlash, profileShift, phaseDeg, bore, boreShape, boreFlat, hubDiameter, hubHeight, ...(internal ? { internal: true, ...(rim !== undefined ? { rim } : {}) } : {}), ...(rack ? { rack: true, ...(back !== undefined ? { back } : {}) } : {}) };
}

/** Every number the panel offers a primitive, whichever kind reads it. */
export interface PrimitiveFields {
  size: Vec3;
  radius: number;
  height: number;
  topRadius: number;
  tubeRadius: number;
  innerRadius: number;
  topX: number;
  sides: number;
  across: number;
  flats: boolean;
  /** A gear's numbers; absent for the panel's other kinds. */
  gear?: GearFields;
  /** A fastener's numbers; absent for the panel's other kinds. `height` 0 is the table row. */
  part?: PartSpec;
}

/** The spec of `kind` from the panel's numbers: the newer fields only where that kind reads them. A sphere does not turn. */
export function primitiveSpec(kind: PrimitiveKind, fields: PrimitiveFields, origin: Vec3, turn: Vec3): PrimitiveSpec {
  const base: PrimitiveSpec = {
    primitive: kind,
    origin,
    size: fields.size,
    radius: fields.radius,
    height: fields.height,
    turn: kind === "sphere" ? [0, 0, 0] : turn,
  };
  switch (kind) {
    case "cone":
      return { ...base, topRadius: fields.topRadius };
    case "torus":
      return { ...base, tubeRadius: fields.tubeRadius };
    case "wedge":
      return { ...base, topX: fields.topX };
    case "polygon":
      return { ...base, sides: fields.sides, across: fields.across, flats: fields.flats };
    case "tube":
      return { ...base, innerRadius: fields.innerRadius };
    case "gear": {
      const gear = Object.fromEntries(Object.entries(fields.gear ?? { teeth: 20, module: 1.5 }).filter(([, value]) => value !== undefined));
      return { ...base, ...gear };
    }
    case "part": {
      const part = Object.fromEntries(Object.entries(fields.part ?? { partKind: "nut" }).filter(([, value]) => value !== undefined));
      return { ...base, ...part };
    }
    default:
      return base;
  }
}

/** Which of the three older fields each kind reads. A Boolean op keeps the others as typed, as it always has. */
const READS: Record<PrimitiveKind, { size: boolean; radius: boolean; height: boolean }> = {
  box: { size: true, radius: false, height: false },
  cylinder: { size: false, radius: true, height: true },
  sphere: { size: false, radius: true, height: false },
  ellipsoid: { size: true, radius: false, height: false },
  cone: { size: false, radius: true, height: true },
  torus: { size: false, radius: true, height: false },
  wedge: { size: true, radius: false, height: false },
  polygon: { size: false, radius: false, height: true },
  tube: { size: false, radius: true, height: true },
  gear: { size: false, radius: false, height: true },
  part: { size: false, radius: false, height: true },
};

/**
 * The primitive moved so it stands centred over the origin, its lowest point on Z = 0, untilted: a new solid's
 * root in its own frame. Model space then places it with a pose. A root is new data, so the fields its kind does
 * not read are 0 rather than whatever the panel held.
 */
export function rootSpec(spec: PrimitiveSpec): PrimitiveSpec {
  const lift = spec.primitive === "sphere" ? spec.radius : spec.primitive === "torus" ? spec.tubeRadius ?? 0 : spec.primitive === "ellipsoid" ? spec.size[2] / 2 : 0;
  const corner = spec.primitive === "box" || spec.primitive === "wedge";
  const origin: Vec3 = corner ? [-spec.size[0] / 2, -spec.size[1] / 2, 0] : [0, 0, lift];
  const reads = READS[spec.primitive];
  return {
    ...spec,
    origin,
    size: reads.size || (spec.primitive === "part" && (spec.partKind === "plate" || spec.partKind === "bracket")) ? spec.size : [0, 0, 0],
    radius: reads.radius ? spec.radius : 0,
    height: reads.height ? spec.height : 0,
    turn: [0, 0, 0],
  };
}

/**
 * A new solid's root: `rootSpec`, then shifted so its bounding-box centre is `centre`.
 * With no centre it stands as `rootSpec` puts it, on z = 0 and centred in X and Y.
 */
export function placedRoot(spec: PrimitiveSpec, centre?: readonly number[]): PrimitiveSpec {
  const stood = rootSpec(spec);
  if (!centre) return stood;
  const box = primitiveBounds(stood);
  const origin: Vec3 = [
    stood.origin[0] + (centre[0]! - (box.min[0] + box.max[0]) / 2),
    stood.origin[1] + (centre[1]! - (box.min[1] + box.max[1]) / 2),
    stood.origin[2] + (centre[2]! - (box.min[2] + box.max[2]) / 2),
  ];
  return { ...stood, origin };
}

/** A turn the caller sent, or null when it is missing, not three numbers, or all zero. */
export function askedTurn(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const turn: Vec3 = [Number(value[0]), Number(value[1]), Number(value[2])];
  if (turn.some((n) => !Number.isFinite(n)) || (turn[0] === 0 && turn[1] === 0 && turn[2] === 0)) return null;
  return turn;
}

/**
 * A sphere has no axis, and the kernel drops a turn on one. Any other primitive turns about its centre,
 * the same way a boolean tool does.
 */
export function sphereTurnRefusal(primitive: unknown, turn: unknown): string | null {
  if (primitive !== "sphere" || !askedTurn(turn)) return null;
  return "A sphere cannot take a turn.";
}

/**
 * The root `solid_new` sends. It stands where `placedRoot` puts it, and keeps a turn the caller asked for.
 * The panel's own root stays untilted (`placedRoot`): Model space places that one with a pose.
 */
export function solidNewRoot(spec: PrimitiveSpec, centre?: readonly number[]): PrimitiveSpec {
  const stood = placedRoot(spec, centre);
  const [x, y, z] = spec.turn;
  if (x === 0 && y === 0 && z === 0) return stood;
  return { ...stood, turn: [x, y, z] };
}

/** The untilted primitive's box, where `origin` puts it: exact, from the sizes alone. */
export function primitiveBounds(spec: PrimitiveSpec): { min: Vec3; max: Vec3 } {
  const [x, y, z] = spec.origin;
  const at = (min: Vec3, max: Vec3) => ({ min: [x + min[0], y + min[1], z + min[2]] as Vec3, max: [x + max[0], y + max[1], z + max[2]] as Vec3 });
  const round = (r: number, h: number) => at([-r, -r, 0], [r, r, h]);
  switch (spec.primitive) {
    case "box":
    case "wedge":
      return at([0, 0, 0], spec.size);
    case "cylinder":
    case "tube":
      return round(spec.radius, spec.height);
    case "gear": {
      const gear = gearOf(spec)!;
      if (gear.rack) {
        const p = Math.PI * gear.module;
        return at([-p / 2, -1.25 * gear.module - rackBack(gear), 0], [(gear.teeth - 0.5) * p, gear.module, spec.height]);
      }
      if (gear.internal) return round(ringRim(gear) / 2, spec.height);
      const hub = gear.hubDiameter && gear.hubHeight ? gear.hubHeight : 0;
      return round(Math.max(tipRadius(gear), hub > 0 ? (gear.hubDiameter ?? 0) / 2 : 0), spec.height + hub);
    }
    case "cone":
      return round(Math.max(spec.radius, spec.topRadius ?? 0), spec.height);
    case "sphere":
      return at([-spec.radius, -spec.radius, -spec.radius], [spec.radius, spec.radius, spec.radius]);
    case "ellipsoid":
      return at([-spec.size[0] / 2, -spec.size[1] / 2, -spec.size[2] / 2], [spec.size[0] / 2, spec.size[1] / 2, spec.size[2] / 2]);
    case "torus": {
      const tube = spec.tubeRadius ?? 0;
      const reach = spec.radius + tube;
      return at([-reach, -reach, -tube], [reach, reach, tube]);
    }
    case "part": {
      const part = resolvedPart(partSpec(spec));
      if (!part) return at([0, 0, 0], [0, 0, 0]);
      return at(part.min, part.max);
    }
    case "polygon": {
      const corners = polygonCorners(spec.sides ?? 0, spec.across ?? 0, spec.flats ?? false);
      if (corners.length === 0) return at([0, 0, 0], [0, 0, spec.height]);
      const xs = corners.map((corner) => corner[0]);
      const ys = corners.map((corner) => corner[1]);
      return at([Math.min(...xs), Math.min(...ys), 0], [Math.max(...xs), Math.max(...ys), spec.height]);
    }
  }
}

/** A polygon prism's corners about its axis, counter-clockwise from above with one flat facing −Y, as the engine builds them. */
function polygonCorners(sides: number, across: number, flats: boolean): [number, number][] {
  if (!Number.isInteger(sides) || sides < 3 || sides > 64 || !(across > 0)) return [];
  const corner = flats ? across / 2 / Math.cos(Math.PI / sides) : across / 2;
  return Array.from({ length: sides }, (_, i) => {
    const angle = -Math.PI / 2 - Math.PI / sides + (2 * Math.PI * i) / sides;
    return [corner * Math.cos(angle), corner * Math.sin(angle)];
  });
}

const POLYGON_NAMES: Record<number, string> = { 3: "triangle", 4: "square", 5: "pentagon", 6: "hexagon", 7: "heptagon", 8: "octagon" };

/** A short name for the primitive and its sizes: "box 10×10×10", "cone ⌀10 to ⌀4 h 10", "hexagon 10 across flats h 5". */
export function primitiveLabel(spec: PrimitiveSpec): string {
  const n = formatMm;
  switch (spec.primitive) {
    case "box":
      return `box ${n(spec.size[0])}×${n(spec.size[1])}×${n(spec.size[2])}`;
    case "cylinder":
      return `cylinder ⌀${n(spec.radius * 2)} h ${n(spec.height)}`;
    case "sphere":
      return `sphere ⌀${n(spec.radius * 2)}`;
    case "ellipsoid":
      return `ellipsoid ${n(spec.size[0])}×${n(spec.size[1])}×${n(spec.size[2])}`;
    case "cone":
      return `cone ⌀${n(spec.radius * 2)} to ⌀${n((spec.topRadius ?? 0) * 2)} h ${n(spec.height)}`;
    case "torus":
      return `torus ⌀${n(spec.radius * 2)} tube ⌀${n((spec.tubeRadius ?? 0) * 2)}`;
    case "wedge":
      return `wedge ${n(spec.size[0])}×${n(spec.size[1])}×${n(spec.size[2])} top ${n(spec.topX ?? 0)}`;
    case "polygon": {
      const sides = spec.sides ?? 0;
      return `${POLYGON_NAMES[sides] ?? `${sides}-gon`} ${n(spec.across ?? 0)} across ${spec.flats ? "flats" : "corners"} h ${n(spec.height)}`;
    }
    case "tube":
      return `tube ⌀${n(spec.radius * 2)} inside ⌀${n((spec.innerRadius ?? 0) * 2)} h ${n(spec.height)}`;
    case "gear":
      return gearLabel(gearOf(spec)!, spec.height, n);
    case "part":
      return partLabel(partSpec(spec));
  }
}

export function partSpec(spec: PrimitiveSpec): PartSpec {
  return {
    partKind: spec.partKind,
    nominal: spec.nominal,
    allowance: spec.allowance,
    length: spec.length,
    headDiameter: spec.headDiameter,
    headHeight: spec.headHeight,
    socketDepth: spec.socketDepth,
    boreKind: spec.boreKind,
    diameter: spec.diameter,
    bore: spec.bore,
    hollow: spec.hollow,
    fit: spec.fit,
    article: spec.article,
    taper: spec.taper,
    setScrew: spec.setScrew,
    teeth: spec.teeth,
    holeFor: spec.holeFor,
    holes: spec.holes,
    pitchCircle: spec.pitchCircle,
    section: spec.section,
    grooves: spec.grooves,
    wire: spec.wire,
    coils: spec.coils,
    ends: spec.ends,
    hand: spec.hand,
    freeLength: spec.freeLength,
    printLength: spec.printLength,
    rate: spec.rate,
    rolling: spec.rolling,
    form: spec.form,
    elementLength: spec.elementLength,
    variant: spec.variant,
    shields: spec.shields,
    cage: spec.cage,
    elementCount: spec.elementCount,
    elementDiameter: spec.elementDiameter,
    clearance: spec.clearance,
    phase: spec.phase,
    seat: spec.seat,
    size: spec.partKind === "plate" || spec.partKind === "bracket" ? spec.size : undefined,
    height: spec.height,
  };
}

/** The plate name of a new solid: the primitive's name and the first number no object of that kind has yet. */
export function primitiveName(names: Iterable<string>, kind: PrimitiveKind): string {
  const label = PRIMITIVES.find((entry) => entry.kind === kind)?.label ?? "Solid";
  const taken = new Set(names);
  let at = 1;
  while (taken.has(`${label} ${at}`)) at += 1;
  return `${label} ${at}`;
}

/** Segments around a round primitive. A multiple of 4, so the ghost's box is the solid's own. */
const ROUND = 32;
/** Facets in one rounded corner of a box ghost: 11.25 degrees each, under the ghost's crease angle. */
const CORNER_STEPS = 8;

/**
 * The primitive's ghost as a triangle soup, wound outward, in its own frame: from `origin` = 0, untilted. The
 * view moves and turns it, so only a size change builds it again. Empty when a size could not build.
 * `preview` is for the live ghost only: a spring of more than 30 coils is drawn with fewer steps a turn there.
 */
export function primitiveMesh(spec: PrimitiveSpec, options: { preview?: boolean } = {}): Float32Array {
  const out: number[] = [];
  const tri = (a: Vec3, b: Vec3, c: Vec3) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const area = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
    if (area > 1e-12) out.push(...a, ...b, ...c);
  };
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => {
    tri(a, b, c);
    tri(a, c, d);
  };
  const ok = (...values: number[]) => values.every((value) => Number.isFinite(value) && value > 0);
  switch (spec.primitive) {
    case "box":
    case "wedge": {
      const [dx, dy, dz] = spec.size;
      const top = spec.primitive === "wedge" ? spec.topX ?? 0 : dx;
      if (!ok(dx, dy, dz) || !(top >= 0 && top <= dx)) break;
      const round = spec.primitive === "box" ? Math.min(spec.cornerRadius ?? 0, dx / 2, dy / 2) : 0;
      if (round > 1e-9) roundedBlock(quad, dx, dy, dz, round);
      else block(quad, dx, dy, dz, top);
      break;
    }
    case "cylinder":
      if (ok(spec.radius, spec.height)) lathe(quad, ROUND, 0, spec.radius, spec.radius, spec.height, 0);
      break;
    case "cone": {
      const top = spec.topRadius ?? 0;
      if (ok(spec.height) && spec.radius >= 0 && top >= 0 && (spec.radius > 0 || top > 0)) lathe(quad, ROUND, 0, spec.radius, top, spec.height, 0);
      break;
    }
    case "tube": {
      const inner = spec.innerRadius ?? 0;
      if (ok(spec.radius, spec.height) && inner >= 0 && inner < spec.radius) lathe(quad, ROUND, 0, spec.radius, spec.radius, spec.height, inner);
      break;
    }
    case "polygon": {
      const sides = spec.sides ?? 0;
      const across = spec.across ?? 0;
      if (!Number.isInteger(sides) || sides < 3 || sides > 64 || !ok(across, spec.height)) break;
      const corner = spec.flats ? across / 2 / Math.cos(Math.PI / sides) : across / 2;
      // One flat faces −Y, as the engine builds it.
      lathe(quad, sides, -Math.PI / 2 - Math.PI / sides, corner, corner, spec.height, 0);
      break;
    }
    case "part": {
      if (spec.partKind === "bearing") {
        const res = resolveBearing({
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
        });
        if ("reason" in res) break;
        const seatFit = spec.seat?.trim();
        if (seatFit && isShaftFit(seatFit)) {
          const pocketD = holeDiameter(res.outer, seatFit, spec.allowance ?? 0);
          if (pocketD !== null) {
            const boreD = Math.min(2 * innerLandRadius(res) + 1, res.outer - 1);
            const stub = Math.max(res.width * 0.5, 3);
            const shift = (dz: number): Quad => {
              const up = (p: Vec3): Vec3 => [p[0], p[1], p[2] + dz];
              return (a, b, c, d) => quad(up(a), up(b), up(c), up(d));
            };
            lathe(shift(0), ROUND, 0, pocketD / 2, pocketD / 2, res.width, 0);
            lathe(shift(-stub), ROUND, 0, boreD / 2, boreD / 2, res.width + 2 * stub, 0);
            break;
          }
        }
        const mesh = bearingGhostMesh(res, options.preview ?? true);
        for (let i = 0; i < mesh.length; i += 9) {
          tri(
            [mesh[i]!, mesh[i + 1]!, mesh[i + 2]!],
            [mesh[i + 3]!, mesh[i + 4]!, mesh[i + 5]!],
            [mesh[i + 6]!, mesh[i + 7]!, mesh[i + 8]!],
          );
        }
        break;
      }
      if (spec.partKind === "spring") {
        const res = resolveSpring(partSpec(spec));
        if ("reason" in res) break;
        const p = res.params;
        const perTurn = options.preview && p.coils > 30 ? Math.max(12, Math.round(1440 / p.coils)) : 48;
        let mesh: Float32Array;
        try {
          mesh = springMesh(p, p.printLength, { perTurn });
        } catch {
          break;
        }
        for (let i = 0; i < mesh.length; i += 9) {
          tri(
            [mesh[i]!, mesh[i + 1]!, mesh[i + 2]!],
            [mesh[i + 3]!, mesh[i + 4]!, mesh[i + 5]!],
            [mesh[i + 6]!, mesh[i + 7]!, mesh[i + 8]!],
          );
        }
        break;
      }
      const part = resolvedPart(partSpec(spec));
      if (!part) break;
      if (part.boxes) {
        for (const box of part.boxes) {
          const move = (p: Vec3): Vec3 => [p[0] + box.x, p[1] + box.y, p[2] + box.z];
          block((a, b, c, d) => quad(move(a), move(b), move(c), move(d)), box.dx, box.dy, box.dz, box.dx);
        }
        break;
      }
      const shift = (dz: number): Quad => {
        const up = (p: Vec3): Vec3 => [p[0], p[1], p[2] + dz];
        return (a, b, c, d) => quad(up(a), up(b), up(c), up(d));
      };
      if (part.hex && part.hex.z1 > part.hex.z0) {
        const corner = part.hex.across / 2 / Math.cos(Math.PI / 6);
        lathe(shift(part.hex.z0), 6, -Math.PI / 2 - Math.PI / 6, corner, corner, part.hex.z1 - part.hex.z0, part.hex.hole);
      }
      for (const round of part.rounds) {
        const top = round.top ?? round.radius;
        if (round.z1 > round.z0 && (round.radius > 0 || top > 0) && round.hole < Math.min(round.radius || top, top || round.radius)) {
          lathe(shift(round.z0), ROUND, 0, round.radius, top, round.z1 - round.z0, round.hole);
        }
      }
      break;
    }
    case "gear": {
      const gear = gearOf(spec)!;
      if (!Number.isInteger(gear.teeth) || gear.teeth < 3 || gear.teeth > 400 || !ok(gear.module, spec.height)) break;
      if (gear.rack) rackPrism(tri, quad, gear, spec.height);
      else if (gear.internal) ringPrism(tri, quad, gear, spec.height);
      else gearPrism(tri, quad, gear, spec.height);
      break;
    }
    case "sphere":
      if (ok(spec.radius)) ring(quad, ROUND, ROUND / 2, (u, v) => {
        const lat = -Math.PI / 2 + v * Math.PI;
        return [spec.radius * Math.cos(lat) * Math.cos(u), spec.radius * Math.cos(lat) * Math.sin(u), spec.radius * Math.sin(lat)];
      });
      break;
    case "ellipsoid": {
      const [a, b, c] = spec.size.map((v) => v / 2) as Vec3;
      if (ok(a, b, c)) ring(quad, ROUND, ROUND / 2, (u, v) => {
        const lat = -Math.PI / 2 + v * Math.PI;
        return [a * Math.cos(lat) * Math.cos(u), b * Math.cos(lat) * Math.sin(u), c * Math.sin(lat)];
      });
      break;
    }
    case "torus": {
      const tube = spec.tubeRadius ?? 0;
      if (ok(spec.radius, tube) && tube < spec.radius) ring(quad, ROUND, ROUND / 2, (u, v) => {
        const around = v * 2 * Math.PI;
        const reach = spec.radius + tube * Math.cos(around);
        return [reach * Math.cos(u), reach * Math.sin(u), tube * Math.sin(around)];
      });
      break;
    }
  }
  return new Float32Array(out);
}

type Quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) => void;
type Tri = (a: Vec3, b: Vec3, c: Vec3) => void;

type Loop = readonly [number, number][];

/**
 * The gear's ghost: its toothed outline pushed up its thickness, the bore through it, and the hub on top. The caps are
 * triangulated so the view's edge pass finds only real edges: each tooth fanned from its own root corner, and the ring
 * of root corners fanned from the axis, or zipped to the bore. A fan from the axis alone would meet each tooth's radial
 * root line edge-on and draw it as a spoke.
 */
function gearPrism(tri: Tri, quad: Quad, gear: GearFields, height: number) {
  const outline = gearGhostOutline(gear);
  const per = outline.length / gear.teeth;
  const roots: [number, number][] = [];
  walls(quad, outline, 0, height, true);
  for (let k = 0; k < gear.teeth; k += 1) {
    const tooth = outline.slice(k * per, (k + 1) * per);
    const a = tooth[0]!;
    for (let j = 1; j + 1 < tooth.length; j += 1) {
      const [b, c] = [tooth[j]!, tooth[j + 1]!];
      tri([a[0], a[1], 0], [c[0], c[1], 0], [b[0], b[1], 0]);
      tri([a[0], a[1], height], [b[0], b[1], height], [c[0], c[1], height]);
    }
    roots.push(a, tooth[per - 1]!);
  }
  const bore = boreGhostOutline(gear);
  const rootBore = fitsInside(bore, roots) ? bore : [];
  ringCap(tri, rootBore, roots, 0, false);
  ringCap(tri, rootBore, roots, height, true);
  walls(quad, rootBore, 0, height, false);
  if (!(gear.hubDiameter && gear.hubHeight && gear.hubDiameter > 0 && gear.hubHeight > 0)) return;
  const r = gear.hubDiameter / 2;
  const hub: [number, number][] = Array.from({ length: ROUND }, (_, i) => [r * Math.cos((2 * Math.PI * i) / ROUND), r * Math.sin((2 * Math.PI * i) / ROUND)]);
  const hubBore = fitsInside(bore, hub) ? bore : [];
  const top = height + gear.hubHeight;
  walls(quad, hub, height, top, true);
  ringCap(tri, hubBore, hub, top, true);
  walls(quad, hubBore, height, top, false);
}

/** A rack's ghost: its outline pushed up its thickness, the caps the bar's rectangle and each tooth's trapezoid. */
function rackPrism(tri: Tri, quad: Quad, gear: GearFields, height: number) {
  const outline = rackGhostOutline(gear);
  walls(quad, outline, 0, height, true);
  const cap = (a: [number, number], b: [number, number], c: [number, number]) => {
    tri([a[0], a[1], 0], [c[0], c[1], 0], [b[0], b[1], 0]);
    tri([a[0], a[1], height], [b[0], b[1], height], [c[0], c[1], height]);
  };
  const [b0, b1, b2] = [outline[0]!, outline[1]!, outline[2]!];
  const b3 = outline[outline.length - 1]!;
  cap(b0, b1, b2);
  cap(b0, b2, b3);
  for (let k = 0; k < gear.teeth; k += 1) {
    const [r1, t1, t2, r2] = outline.slice(3 + 4 * k, 7 + 4 * k) as [number, number][];
    cap(r2, r1, t1);
    cap(r2, t1, t2);
  }
}

/** A ring gear's ghost: the rim's disc with the toothed hole through it. */
function ringPrism(tri: Tri, quad: Quad, gear: GearFields, height: number) {
  const hole = ringGhostOutline(gear);
  if (!hole.length) return;
  const r = ringRim(gear) / 2;
  const rim: [number, number][] = Array.from({ length: 4 * ROUND }, (_, i) => [r * Math.cos((2 * Math.PI * i) / (4 * ROUND)), r * Math.sin((2 * Math.PI * i) / (4 * ROUND))]);
  walls(quad, rim, 0, height, true);
  walls(quad, hole, 0, height, false);
  ringCap(tri, hole, rim, 0, false);
  ringCap(tri, hole, rim, height, true);
}

/** Whether `inner` lies inside `outer`, both about the origin, with a little to spare. */
function fitsInside(inner: Loop, outer: Loop): boolean {
  if (inner.length === 0) return false;
  const reach = Math.max(...inner.map(([x, y]) => Math.hypot(x, y)));
  const floor = Math.min(...outer.map(([x, y]) => Math.hypot(x, y)));
  return reach < floor * 0.98;
}

/** A loop's walls from `z0` to `z1`, facing out from the axis, or in toward it for a bore. */
function walls(quad: Quad, loop: Loop, z0: number, z1: number, outward: boolean) {
  const n = loop.length;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = loop[i]!;
    const [x1, y1] = loop[(i + 1) % n]!;
    if (outward) quad([x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1]);
    else quad([x1, y1, z0], [x0, y0, z0], [x0, y0, z1], [x1, y1, z1]);
  }
}

/**
 * A flat cap at `z` between two counter-clockwise loops that each meet every ray from the axis once: fanned from the
 * axis without an inner loop, else zipped between the two by angle. Faces up for `up`, else down.
 */
function ringCap(tri: Tri, inner: Loop, outer: Loop, z: number, up: boolean) {
  const face = (a: readonly number[], b: readonly number[], c: readonly number[]) =>
    up ? tri([a[0]!, a[1]!, z], [b[0]!, b[1]!, z], [c[0]!, c[1]!, z]) : tri([a[0]!, a[1]!, z], [c[0]!, c[1]!, z], [b[0]!, b[1]!, z]);
  if (inner.length === 0) {
    for (let i = 0; i < outer.length; i += 1) face([0, 0], outer[i]!, outer[(i + 1) % outer.length]!);
    return;
  }
  const sweep = (loop: Loop) => {
    const turn = (p: readonly number[]) => (Math.atan2(p[1]!, p[0]!) + 2 * Math.PI) % (2 * Math.PI);
    let start = 0;
    loop.forEach((p, i) => {
      if (turn(p) < turn(loop[start]!)) start = i;
    });
    const points = [...loop.slice(start), ...loop.slice(0, start)];
    const angles = points.map(turn);
    // The first point again, a full turn on, closes the loop.
    return { points: [...points, points[0]!], angles: [...angles, angles[0]! + 2 * Math.PI] };
  };
  const a = sweep(inner);
  const b = sweep(outer);
  let i = 0;
  let j = 0;
  while (i < inner.length || j < outer.length) {
    const nextInner = i < inner.length ? a.angles[i + 1]! : Infinity;
    const nextOuter = j < outer.length ? b.angles[j + 1]! : Infinity;
    if (nextInner <= nextOuter) {
      face(a.points[i]!, b.points[j]!, a.points[i + 1]!);
      i += 1;
    } else {
      face(b.points[j]!, b.points[j + 1]!, a.points[i]!);
      j += 1;
    }
  }
}

/** A box, or a wedge whose top runs from X 0 to `top`. */
function block(quad: Quad, dx: number, dy: number, dz: number, top: number) {
  const p = (x: number, y: number, z: number): Vec3 => [x, y, z];
  quad(p(0, 0, 0), p(0, dy, 0), p(dx, dy, 0), p(dx, 0, 0));
  quad(p(0, 0, dz), p(top, 0, dz), p(top, dy, dz), p(0, dy, dz));
  quad(p(0, 0, 0), p(dx, 0, 0), p(top, 0, dz), p(0, 0, dz));
  quad(p(0, dy, 0), p(0, dy, dz), p(top, dy, dz), p(dx, dy, 0));
  quad(p(0, 0, 0), p(0, 0, dz), p(0, dy, dz), p(0, dy, 0));
  quad(p(dx, 0, 0), p(dx, dy, 0), p(top, dy, dz), p(top, 0, dz));
}

/** A box whose four edges along Z are rounded to `r`, each corner an arc of `CORNER_STEPS` facets. */
function roundedBlock(quad: Quad, dx: number, dy: number, dz: number, r: number) {
  const outline: [number, number][] = [];
  const corners: [number, number, number][] = [[dx - r, r, -90], [dx - r, dy - r, 0], [r, dy - r, 90], [r, r, 180]];
  for (const [cx, cy, from] of corners) {
    for (let i = 0; i <= CORNER_STEPS; i += 1) {
      const angle = ((from + (90 * i) / CORNER_STEPS) * Math.PI) / 180;
      outline.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
  }
  const low: Vec3 = [dx / 2, dy / 2, 0];
  const high: Vec3 = [dx / 2, dy / 2, dz];
  for (let i = 0; i < outline.length; i += 1) {
    const [x0, y0] = outline[i]!;
    const [x1, y1] = outline[(i + 1) % outline.length]!;
    quad([x0, y0, 0], [x1, y1, 0], [x1, y1, dz], [x0, y0, dz]);
    quad(low, [x1, y1, 0], [x0, y0, 0], [x0, y0, 0]);
    quad(high, [x0, y0, dz], [x1, y1, dz], [x1, y1, dz]);
  }
}

/**
 * A solid of `count` sides about Z, from radius `bottom` at Z 0 to `top` at `height`, the first corner at `phase`,
 * with a round hole of radius `inner` when it is above 0.
 */
function lathe(quad: Quad, count: number, phase: number, bottom: number, top: number, height: number, inner: number) {
  const at = (i: number, r: number, z: number): Vec3 => {
    const angle = phase + (2 * Math.PI * i) / count;
    return [r * Math.cos(angle), r * Math.sin(angle), z];
  };
  for (let i = 0; i < count; i += 1) {
    const j = i + 1;
    quad(at(i, bottom, 0), at(j, bottom, 0), at(j, top, height), at(i, top, height));
    quad(at(i, top, height), at(j, top, height), at(j, inner, height), at(i, inner, height));
    quad(at(i, inner, 0), at(j, inner, 0), at(j, bottom, 0), at(i, bottom, 0));
    if (inner > 0) quad(at(i, inner, height), at(j, inner, height), at(j, inner, 0), at(i, inner, 0));
  }
}

/** A closed surface over a grid: `u` once around Z, `v` from 0 to 1 along the other way. */
function ring(quad: Quad, around: number, along: number, point: (u: number, v: number) => Vec3) {
  for (let i = 0; i < around; i += 1) {
    for (let k = 0; k < along; k += 1) {
      const u0 = (2 * Math.PI * i) / around;
      const u1 = (2 * Math.PI * (i + 1)) / around;
      quad(point(u0, k / along), point(u1, k / along), point(u1, (k + 1) / along), point(u0, (k + 1) / along));
    }
  }
}
