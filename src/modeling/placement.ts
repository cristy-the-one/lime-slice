/**
 * One placement rule for a primitive tool (docs/plan-kicad-parts.md, section 5, D8).
 *
 * A primitive is placed by `centre` (the point it turns about: the middle of its box, halfway up a round kind's axis, a
 * sphere's centre) or by `corner` (the min corner of its own box before the turn), the same for every kind. The stored
 * op keeps `origin`, whose meaning differs by kind (a box's corner, a cylinder's base centre, a sphere's centre): history
 * steps, saved builds, old-API plugins and `ops::boolean` keep it forever, and a caller who types it new is refused
 * with `ORIGIN_REFUSAL`. `toolMm` is the placed tool's world box after the turn, which every boolean reply echoes.
 */
import { eulerOrient } from "../mesh-place.ts";
import { primitiveBounds, turnCentre, type PrimitiveKind, type PrimitiveSpec } from "../model-primitive.ts";

type Vec3 = [number, number, number];
export type ToolBox = { min: Vec3; max: Vec3 };

/** What a newly typed `origin` on a boolean gets: one sentence, and nothing changes. */
export const ORIGIN_REFUSAL = "origin means a box's corner but a sphere's centre, so it is no longer taken here. Give centre (the middle of the tool's box) or corner (the min corner of its box before the turn).";

/** The same, inside a recipe, with the builders that say it. */
export const ORIGIN_REFUSAL_RECIPE = `${ORIGIN_REFUSAL} In a recipe: ops::boolean_centre(op, primitive, centre) or ops::boolean_corner(op, primitive, corner).`;

/**
 * The placement table, one row per kind: what `centre` is, what `corner` is, and what a stored `origin` meant. The
 * schema, the ops guide and docs/mcp-server.md carry it.
 */
export const PLACEMENT_TABLE: readonly { kinds: string; centre: string; corner: string; origin: string }[] = [
  { kinds: "box, wedge", centre: "the middle of the box", corner: "the min corner", origin: "the min corner" },
  { kinds: "cylinder, cone, tube, polygon", centre: "halfway up the axis", corner: "the min corner of the box round it", origin: "the base centre" },
  { kinds: "gear", centre: "halfway up its thickness (a hub not counted)", corner: "the min corner of the box round its tips and hub", origin: "the base centre" },
  { kinds: "part", centre: "the point it turns about, on its axis", corner: "the min corner of its box", origin: "its axis at the base" },
  { kinds: "sphere, ellipsoid, torus", centre: "the centre", corner: "the min corner of the box round it", origin: "the centre" },
];

/** The table as one line of text, for a schema description or a guide line. */
export function placementLine(): string {
  return PLACEMENT_TABLE.map((row) => `${row.kinds}: centre is ${row.centre}, corner ${row.corner}; a stored origin was ${row.origin}`).join(". ") + ".";
}

/** The min corner of the tool's own box, from its origin, before the turn. */
function cornerOffset(spec: PrimitiveSpec): Vec3 {
  const at0 = primitiveBounds({ ...spec, origin: [0, 0, 0] });
  return [at0.min[0], at0.min[1], at0.min[2]];
}

/** The stored origin that puts the tool's own box's min corner at `corner`. */
export function originFromCorner(spec: PrimitiveSpec, corner: Vec3): Vec3 {
  const off = cornerOffset(spec);
  return [corner[0] - off[0], corner[1] - off[1], corner[2] - off[2]];
}

/** The stored origin that puts the tool's turn point at `centre`. */
export function originFromCentre(spec: PrimitiveSpec, centre: Vec3): Vec3 {
  const mid = turnCentre(spec);
  return [centre[0] - mid[0], centre[1] - mid[1], centre[2] - mid[2]];
}

/** Where a stored tool's corner is (its own box's min corner, before the turn). */
export function cornerOf(spec: PrimitiveSpec): Vec3 {
  const off = cornerOffset(spec);
  return [spec.origin[0] + off[0], spec.origin[1] + off[1], spec.origin[2] + off[2]];
}

/** Where a stored tool's centre is (the point it turns about). */
export function centreOf(spec: PrimitiveSpec): Vec3 {
  const mid = turnCentre(spec);
  return [spec.origin[0] + mid[0], spec.origin[1] + mid[1], spec.origin[2] + mid[2]];
}

const EXACT: ReadonlySet<PrimitiveKind> = new Set(["box", "wedge", "cylinder", "cone", "tube", "polygon", "sphere", "ellipsoid", "torus"]);

/** Whether `toolBox` is exact for this kind. A gear and a part are read from the engine where it can be asked. */
export function toolBoxExact(spec: PrimitiveSpec): boolean {
  return EXACT.has(spec.primitive) && !(spec.primitive === "box" && (spec.cornerRadius ?? 0) > 0);
}

/**
 * The placed tool's world box, after its turn: exact for every kind but a gear, a part and a box with rounded corners,
 * whose box is that of their own unturned box turned (a little larger than the tool when turned off the axes). Not
 * rounded; `toolMmOf` rounds it for a reply.
 */
export function toolBox(spec: PrimitiveSpec): ToolBox {
  const rot = eulerOrient(spec.turn[0], spec.turn[1], spec.turn[2]);
  const mid = turnCentre(spec);
  const pivot: Vec3 = [spec.origin[0] + mid[0], spec.origin[1] + mid[1], spec.origin[2] + mid[2]];
  /** A point in the tool's own frame (relative to origin), turned about the pivot into the world. */
  const place = (p: Vec3): Vec3 => {
    const d: Vec3 = [spec.origin[0] + p[0] - pivot[0], spec.origin[1] + p[1] - pivot[1], spec.origin[2] + p[2] - pivot[2]];
    return [pivot[0] + rot[0] * d[0] + rot[1] * d[1] + rot[2] * d[2], pivot[1] + rot[3] * d[0] + rot[4] * d[1] + rot[5] * d[2], pivot[2] + rot[6] * d[0] + rot[7] * d[1] + rot[8] * d[2]];
  };
  const box = emptyBox();
  /** A circle of radius r about the tool's own Z axis at height z: its box is r √(1 − a_i²) each side of its centre. */
  const disk = (r: number, z: number) => {
    const c = place([0, 0, z]);
    for (let i = 0; i < 3; i += 1) {
      const a = rot[i * 3 + 2]!;
      const reach = r * Math.sqrt(Math.max(0, 1 - a * a));
      grow(box, i, c[i]! - reach);
      grow(box, i, c[i]! + reach);
    }
  };
  switch (spec.primitive) {
    case "cylinder":
    case "tube":
      disk(spec.radius, 0);
      disk(spec.radius, spec.height);
      return box;
    case "cone":
      disk(spec.radius, 0);
      disk(spec.topRadius ?? 0, spec.height);
      return box;
    case "sphere": {
      const c = place([0, 0, 0]);
      for (let i = 0; i < 3; i += 1) { grow(box, i, c[i]! - spec.radius); grow(box, i, c[i]! + spec.radius); }
      return box;
    }
    case "ellipsoid": {
      const c = place([0, 0, 0]);
      const half = [spec.size[0] / 2, spec.size[1] / 2, spec.size[2] / 2];
      for (let i = 0; i < 3; i += 1) {
        const reach = Math.hypot(rot[i * 3]! * half[0]!, rot[i * 3 + 1]! * half[1]!, rot[i * 3 + 2]! * half[2]!);
        grow(box, i, c[i]! - reach);
        grow(box, i, c[i]! + reach);
      }
      return box;
    }
    case "torus": {
      // The ring is a circle of radius R about the axis; the tube adds its radius every way.
      const tube = spec.tubeRadius ?? 0;
      const c = place([0, 0, 0]);
      for (let i = 0; i < 3; i += 1) {
        const a = rot[i * 3 + 2]!;
        const reach = spec.radius * Math.sqrt(Math.max(0, 1 - a * a)) + tube;
        grow(box, i, c[i]! - reach);
        grow(box, i, c[i]! + reach);
      }
      return box;
    }
    case "wedge": {
      const [dx, dy, dz] = spec.size;
      const top = spec.topX ?? dx / 2;
      for (const p of [[0, 0, 0], [dx, 0, 0], [0, dy, 0], [dx, dy, 0], [0, 0, dz], [top, 0, dz], [0, dy, dz], [top, dy, dz]] as Vec3[]) add(box, place(p));
      return box;
    }
    default: {
      // A box (its corners are its hull), a polygon (its corners top and bottom), and the rest by their own box.
      const local = primitiveBounds({ ...spec, origin: [0, 0, 0] });
      const corners = spec.primitive === "polygon" ? polygonCorners(spec) : null;
      if (corners) {
        for (const [x, y] of corners) for (const z of [0, spec.height]) add(box, place([x, y, z]));
        return box;
      }
      for (const x of [local.min[0], local.max[0]]) for (const y of [local.min[1], local.max[1]]) for (const z of [local.min[2], local.max[2]]) add(box, place([x, y, z]));
      return box;
    }
  }
}

/** A polygon prism's corners about its axis, as the engine builds them (counter-clockwise, one flat facing −Y). */
function polygonCorners(spec: PrimitiveSpec): [number, number][] | null {
  const sides = spec.sides ?? 0;
  const across = spec.across ?? 0;
  if (!Number.isInteger(sides) || sides < 3 || sides > 64 || !(across > 0)) return null;
  const corner = spec.flats ? across / 2 / Math.cos(Math.PI / sides) : across / 2;
  return Array.from({ length: sides }, (_, i) => {
    const angle = -Math.PI / 2 - Math.PI / sides + (2 * Math.PI * i) / sides;
    return [corner * Math.cos(angle), corner * Math.sin(angle)];
  });
}

function emptyBox(): ToolBox {
  return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

function grow(box: ToolBox, axis: number, value: number): void {
  if (value < box.min[axis]!) box.min[axis] = value;
  if (value > box.max[axis]!) box.max[axis] = value;
}

function add(box: ToolBox, p: Vec3): void {
  for (let i = 0; i < 3; i += 1) grow(box, i, p[i]!);
}

/** Rounded to a micrometre, with no −0, as a reply shows it. */
function finish(box: ToolBox): ToolBox {
  const r = (v: number) => Math.round(v * 1000) / 1000 + 0;
  return { min: box.min.map(r) as Vec3, max: box.max.map(r) as Vec3 };
}

/** `toolBox` rounded to a micrometre for a reply. */
export function toolMmOf(spec: PrimitiveSpec): ToolBox {
  return finish(toolBox(spec));
}

/** A box as the reply rounds it, for an engine's box. */
export function roundedBox(box: { min: readonly number[]; max: readonly number[] }): ToolBox {
  return finish({ min: [box.min[0]!, box.min[1]!, box.min[2]!], max: [box.max[0]!, box.max[1]!, box.max[2]!] });
}

/**
 * The op kinds whose `origin` is refused when typed new: a boolean's tool, whose origin meant a different point for each
 * kind. A gear op (`kind: "gear"`, `ops::gear`) keeps its origin, the base centre, its one meaning, and takes centre and
 * corner too; a plane's, a hole's or a split's origin is a point and stays.
 */
const PLACED_KINDS: ReadonlySet<string> = new Set(["boolean"]);

/**
 * Whether `value` (an op, an op list, or anything holding them) has an op that places a primitive by `origin`. Nested
 * ops (a pattern's or a mirror's `op`, a group's steps) are looked into.
 */
export function typesOrigin(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => typesOrigin(item, depth + 1));
  const rec = value as Record<string, unknown>;
  if (typeof rec.kind === "string" && PLACED_KINDS.has(rec.kind) && Object.prototype.hasOwnProperty.call(rec, "origin")) return true;
  for (const key of ["op", "ops"]) {
    const inner = rec[key];
    if (inner && typeof inner === "object" && typesOrigin(inner, depth + 1)) return true;
  }
  return false;
}

/** The tools whose op or ops a caller types new, and the fields that hold them. */
export const ORIGIN_CHECKED: Readonly<Record<string, readonly string[]>> = {
  model_apply: ["op"],
  model_probe: ["op"],
  model_apply_batch: ["ops"],
  model_build: ["ops"],
  model_define: ["ops"],
  model_edit: ["op"],
  render_view: ["op"],
};

/** The refusal for a call that types `origin` on a boolean, or null. */
export function newOriginRefusal(tool: string, args: unknown, sentence: string = ORIGIN_REFUSAL): string | null {
  const fields = ORIGIN_CHECKED[tool];
  if (!fields || !args || typeof args !== "object" || Array.isArray(args)) return null;
  const rec = args as Record<string, unknown>;
  return fields.some((field) => typesOrigin(rec[field])) ? sentence : null;
}

/** The recipe API that retired a newly typed `origin` (`ops::boolean_centre` and `ops::boolean_corner` came with it). */
export const ORIGIN_RETIRED_AT: readonly [number, number] = [1, 23];

/** The `//! api:` a recipe's text declares, or null. */
export function declaredApi(source: string): string | null {
  const m = /^\/\/!\s*api:\s*(\d+\.\d+)\s*$/m.exec(source);
  return m ? m[1]! : null;
}

/**
 * Whether a recipe of API `level` keeps `origin` on its booleans: one below `ORIGIN_RETIRED_AT` does, forever; one at or
 * above it, or one that declares none (a new draft), is refused a newly typed `origin`.
 */
export function keepsOrigin(level: string | null | undefined): boolean {
  const m = typeof level === "string" ? /^(\d+)\.(\d+)$/.exec(level.trim()) : null;
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major < ORIGIN_RETIRED_AT[0] || (major === ORIGIN_RETIRED_AT[0] && minor < ORIGIN_RETIRED_AT[1]);
}
