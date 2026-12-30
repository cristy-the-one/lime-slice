/** model_check {shadow}: what a lamp sees of a part (docs/plan-materials.md, M3), as an outline and a picture. */
import { castShadow, againstDrawing, type Shadow } from "../../src/shadow.ts";
import type { Vec3 } from "../../src/pivot.ts";
import { pngImage, withImages } from "../inline.ts";
import { refuse } from "../refusals.ts";
import { pngFromRgb } from "../render.ts";
import type { Session } from "../session.ts";
import { placedMesh } from "./kicad.ts";
import { type PlateObject, shownName } from "./shared.ts";

const point = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === "number" && Number.isFinite(v));
const round = (v: number, places = 2): number => Number(v.toFixed(places));

/** The shadow dark on a light wall. Against a drawing: red is missing, blue lies outside. */
function picture(shadow: Shadow, drawn?: Uint8Array): Uint8Array {
  const { bits, width, height } = shadow.grid, rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const from = y * width + x, to = ((height - 1 - y) * width + x) * 3, on = bits[from] === 1, wanted = drawn ? drawn[from] === 1 : on;
    rgb.set(on && wanted ? [30, 32, 48] : on ? [60, 140, 220] : wanted ? [210, 60, 60] : [235, 228, 210], to);
  }
  return pngFromRgb(rgb, width, height);
}

export function shadowCheck(session: Session, obj: PlateObject, asked: unknown): Record<string, unknown> {
  const spec = (asked ?? {}) as Record<string, unknown>, onto = spec.onto as Record<string, unknown> | undefined;
  if (!onto || !point(onto.point) || !point(onto.normal)) return refuse("bad-argument", "shadow.onto is {point: [x, y, z], normal: [x, y, z]}: the wall or floor the shadow falls on.");
  let lamp: Vec3;
  if (point(spec.from)) lamp = spec.from;
  else {
    const part = typeof spec.from === "string" ? session.find(spec.from) : undefined, box = part && session.assembledBox(part);
    if (!box) return refuse("bad-argument", "shadow.from is the lamp: [x, y, z], or the name of a part, whose middle it is.");
    if (part.id === obj.id) return refuse("bad-argument", "A lamp does not see itself. Name the part whose shadow you want in object.");
    lamp = box.min.map((v, k) => (v + box.max[k]!) / 2) as Vec3;
  }
  const drawing = spec.drawing as [number, number][][] | undefined;
  if (drawing !== undefined && !(Array.isArray(drawing) && drawing.length && drawing.every((loop) => Array.isArray(loop) && loop.length > 2 && loop.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))))) return refuse("bad-argument", "shadow.drawing is a list of closed loops of [u, v] points, in the plane's own axes.");
  const mesh = placedMesh(obj);
  if (!mesh) return refuse("no-mesh", `${shownName(obj.name)} has no mesh.`);
  const shadow = castShadow(mesh, lamp, { point: onto.point, normal: onto.normal }, drawing);
  if ("reason" in shadow) return refuse("bad-argument", shadow.reason);
  const against = drawing && againstDrawing(shadow, drawing);
  const body = {
    ok: true, object: obj.id, lamp: lamp.map((v) => round(v)), areaMm2: round(shadow.areaMm2, 1), sizeMm: [round(shadow.max[0] - shadow.min[0]), round(shadow.max[1] - shadow.min[1])], min: shadow.min.map((v) => round(v)), max: shadow.max.map((v) => round(v)),
    axes: { u: shadow.u.map((v) => round(v, 4)), v: shadow.v.map((v) => round(v, 4)), zero: onto.point }, holes: Math.max(0, shadow.loops.length - 1), accuracyMm: round(shadow.stepMm, 3),
    loops: shadow.loops.map((loop) => loop.map(([u, v]) => [round(u), round(v)])),
    ...(against ? { drawing: { coveredPercent: round(100 * against.coveredShare), missingMm2: round(against.missingMm2, 1), spillMm2: round(against.spillMm2, 1) } } : {}),
    note: `Where the shadow of ${shownName(obj.name)} falls, from a lamp taken as a point: a real one blurs the edge.${against ? " In the picture red is missing and blue lies outside the drawing." : ""}`,
  };
  return spec.inline === false ? body : withImages(body, [pngImage(picture(shadow, against?.drawn))]);
}
